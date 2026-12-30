#include <pebble.h>

#include "ui.h"
#include "health.h"
#include "storage.h"
#include "icons.h"
#include "caps.h"
#include "workouts.h"

#if CAP_LOOK
// Page draws stay separate functions on colour platforms so the page_update frame stays small.
#define PAGE_DRAW_NOINLINE __attribute__((noinline))
#else
#define PAGE_DRAW_NOINLINE
#endif

#if CAP_LOOK
#define CELLS_SKIP_ARG , int skip
#define CELLS_SKIP(m) (skip == (m))
#define CELLS_SKIP_CALL(v) , v
#else
#define CELLS_SKIP_ARG
#define CELLS_SKIP(m) 0
#define CELLS_SKIP_CALL(v)
#endif

// Seven pages, wrap-around. Every coordinate below comes from the layer bounds: the same code has
// to work from 144x168 up to 260x260, round or square.
#define PAGE_COUNT 7

// Every platform except Aplite slides page changes; the segment has no room for the
// second layer there, so Aplite jumps directly (PAGE_ANIMATION in caps.h). On the
// sliding platforms a failed layer or timer allocation falls back to a direct jump.

typedef enum {
  PAGE_OVERVIEW,
  PAGE_TODAY,
  PAGE_SLEEP,
  PAGE_HEART,
  PAGE_BODY,
  PAGE_BATTERY,
  PAGE_WORKOUTS,
} PageType;

static Window *s_window;
static Layer *s_canvas;
static int s_page;
#if CAP_LOOK
// Heart draw scratch: the app stack is too small to carry these strings alongside the page draw.
static char s_heart_line[48];
static char s_heart_updated[32];
static char s_heart_label[24];
static char s_heart_value[24];
static char s_heart_number[16];
#endif

// Page transitions slide the whole page, like the stock menu, on every platform except
// Aplite, which has no room for the second layer and draws the new page at once.
// One-shot, 240 ms total, only when the user changes page.
#if CAP_LOOK
// The flint app stack is too small for full page scratch buffers beside the draw call chain.
#define UI_DRAW_BUF static
#else
#define UI_DRAW_BUF
#endif

#if PAGE_ANIMATION
#define TRANSITION_STEP_MS 30
static AppTimer *s_transition_timer;
static Layer *s_next_layer;
static GRect s_transition_bounds;
static bool s_transition_active;
static bool s_transition_horizontal;
static int s_transition_dir;  // +1 next, -1 previous
static int s_transition_frame;
#endif

// Heart icon pulse: one short frame per beat, timed from the displayed BPM. Only runs while the
// Heart page is visible.
#if CAP_HEARTBEAT
#define BEAT_FRAME_MS 110
static bool s_beat_big;
static bool s_in_beat_callback;
static int s_beat_bpm;
static AppTimer *s_beat_timer;
#endif

// Colours are derived at draw time from the stored theme and accent, so a settings change only
// needs a redraw.
static GColor s_ink = GColorWhite;
static GColor s_muted = GColorWhite;
// 0 compact, 1 regular, 2 large, 3 extra large, 4 huge; set from the stored setting on every draw.
static uint8_t s_text = 1;
static uint8_t s_font = 0;
static GColor s_accent = GColorWhite;
static GColor s_background = GColorBlack;
static GColor s_background_applied;
static bool s_background_set;

// Aplite keeps the theme; its other appearance settings read fixed defaults.
#if CAP_LOOK
#define LOOK_THEME (health_summary()->theme)
#define LOOK_TEXT (health_summary()->text_size)
#define LOOK_ACCENT (health_summary()->accent)
#else
#define LOOK_THEME (health_summary()->theme)
#define LOOK_TEXT 1
#define LOOK_ACCENT 0
#endif

static bool theme_is_light(void) {
  if (LOOK_THEME == 2) return true;
  if (LOOK_THEME == 1) return false;
  time_t now = time(NULL);
  struct tm *local = localtime(&now);
  int hour = local ? local->tm_hour : 8;
  return hour >= 7 && hour < 19;
}

bool ui_high_contrast(void) {
#if CAP_LOOK
  return (health_summary()->flags & 0x10) != 0;
#else
  return false;
#endif
}

static GColor accent_color(uint8_t accent) {
#if CAP_LOOK && defined(PBL_COLOR)
  bool light = theme_is_light();
  switch (accent) {
    case 1: return light ? s_ink : GColorWhite;
    case 2: return light ? GColorDarkGreen : GColorGreen;
    case 3: return light ? GColorDarkCandyAppleRed : GColorOrange;
    case 4: return light ? GColorCobaltBlue : GColorBlue;
    case 5: return light ? GColorBulgarianRose : GColorShockingPink;
    default: return light ? GColorDarkGreen : GColorGreen;
  }
#else
  (void)accent;
  return s_ink;
#endif
}

static void theme_colors(void) {
  bool light = theme_is_light();
#if CAP_LOOK
  s_text = health_summary()->text_size <= 4 ? health_summary()->text_size : 1;
  s_font = health_summary()->font <= 2 ? health_summary()->font : 1;
#else
  s_text = 1;
  s_font = 1;
#endif
  s_background = light ? GColorWhite : GColorBlack;
  s_ink = light ? GColorBlack : GColorWhite;
#if defined(PBL_COLOR)
  s_muted = light ? GColorDarkGray : GColorLightGray;
#else
  s_muted = s_ink;
#endif
#if CAP_LOOK
  if (ui_high_contrast()) s_muted = s_ink;
#endif
  s_accent = accent_color(LOOK_ACCENT);
}

/** The accent a reading can be drawn in: the white one would vanish on the light theme. */
GColor accent_reading(void) {
  return (LOOK_ACCENT == 1 && theme_is_light()) ? s_ink : s_accent;
}

GColor ui_ink(void) {
  return s_ink;
}

GColor ui_muted(void) {
  return s_muted;
}

GColor ui_background_color(void) {
  return s_background;
}

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
/** Step goal intensity: red under a third, orange under two thirds, green at or above. */
static GColor progress_color(int percent) {
#if CAP_LOOK
  if (ui_high_contrast()) return s_ink;
#endif
#if defined(PBL_COLOR)
  if (percent < 34) return GColorRed;
  if (percent < 67) return GColorOrange;
  return GColorGreen;
#else
  (void)percent;
  return s_ink;
#endif
}
#endif  // !PBL_PLATFORM_APLITE

/** How many pages the user turned on. Overview is always one of them. */
static int page_count(void) {
  size_t length = strlen(health_summary()->page_order);
  return length >= 1 && length <= PAGE_COUNT ? (int)length : PAGE_COUNT;
}

/** Page drawn at a position in the configured order; bad letters fall back to Overview. */
static PageType page_type_at(int index) {
  if (index < 0 || index >= page_count()) return PAGE_OVERVIEW;
  switch (health_summary()->page_order[index]) {
    case 'T':
      return PAGE_TODAY;
    case 'S':
      return PAGE_SLEEP;
    case 'H':
      return PAGE_HEART;
    case 'Y':
      return PAGE_BODY;
#if CAP_BATTERY
    case 'B':
      return PAGE_BATTERY;
#endif
    case 'W':
      return PAGE_WORKOUTS;
    default:
      return PAGE_OVERVIEW;
  }
}

static bool show_dots(void) {
  return (health_summary()->flags & 1) != 0;
}

static bool show_time(void) {
  return (health_summary()->flags & 2) != 0;
}

static bool show_battery(void) {
  return (health_summary()->flags & 4) != 0;
}

/** The heart pulse animates only when the setting is on; the static icon always draws. */
#if CAP_HEARTBEAT
static bool show_heartbeat(void) {
  return (health_summary()->flags & 8) != 0;
}
#endif

// ---------------------------------------------------------------- text helpers

void text_box(GContext *ctx, const char *text, GFont font, GRect box, GColor color) {
  graphics_context_set_text_color(ctx, color);
  graphics_draw_text(ctx, text, font, box, GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter,
                     NULL);
}

static void text_wrapped(GContext *ctx, const char *text, GFont font, GRect box, GColor color) {
  graphics_context_set_text_color(ctx, color);
  graphics_draw_text(ctx, text, font, box, GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
}

/** Content size of one line, so a caller can centre a compound headline before drawing it. */
static GSize measure_text(const char *text, GFont font, int height) {
  return graphics_text_layout_get_content_size(text, font, GRect(0, 0, 2000, height),
                                               GTextOverflowModeTrailingEllipsis,
                                               GTextAlignmentCenter);
}

#if CAP_LOOK
// Huge keeps its lines readable by stepping down only when the line would run under the dots.
GFont ui_fit_small_font(const char *text, bool big, int max_w, int height) {
#if CAP_LOOK
  GFont font = small_font(big);
  if (measure_text(text, font, height).w <= max_w) return font;
  int base = s_text == 4 ? 28 : s_text == 3 ? 24 : s_text == 2 ? 18 : 14;
  if (base > 24) {
    GFont next = fonts_get_system_font(FONT_KEY_GOTHIC_24);
    if (measure_text(text, next, height).w <= max_w) return next;
  }
  if (base > 18) {
    GFont next = fonts_get_system_font(FONT_KEY_GOTHIC_18);
    if (measure_text(text, next, height).w <= max_w) return next;
  }
  if (base > 14) {
    GFont next = fonts_get_system_font(FONT_KEY_GOTHIC_14);
    if (measure_text(text, next, height).w <= max_w) return next;
  }
  if (base > 14) return fonts_get_system_font(FONT_KEY_GOTHIC_14);
  return font;
#else
  return small_font(big);
#endif
}

GFont ui_fit_body_font(const char *text, bool big, bool tight, int max_w, int height) {
#if CAP_LOOK
  GFont font = body_font(big, tight);
  if (measure_text(text, font, height).w <= max_w) return font;
  int base = s_text == 0 ? (big ? 18 : 14)
           : s_text == 1 ? (big ? 24 : (tight ? 14 : 18))
           : s_text == 2 ? (big ? 28 : (tight ? 18 : 24))
           : s_text == 3 ? (tight ? 24 : 28)
           : 28;
  if (base > 24) {
    GFont next = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
    if (measure_text(text, next, height).w <= max_w) return next;
  }
  if (base > 18) {
    GFont next = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
    if (measure_text(text, next, height).w <= max_w) return next;
  }
  if (base > 14) {
    GFont next = fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
    if (measure_text(text, next, height).w <= max_w) return next;
  }
  if (base > 14) return fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
  return font;
#else
  return body_font(big, tight);
#endif
}
#endif

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
/** Splits a trailing unit from a value so the unit can draw muted and smaller. */
static const char *split_unit_suffix(const char *value, char *main, size_t main_size) {
  if (!value || !value[0] || strstr(value, " \xC2\xB7 ")) return NULL;
  const char *suffix = NULL;
  const char *percent = strchr(value, '%');
  if (percent && percent != value && percent[1] == '\0') {
    suffix = percent;
  } else {
    const char *degree = strstr(value, "\xC2\xB0");
    if (degree && degree != value && (degree[2] == 'C' || degree[2] == 'F') && degree[3] == '\0') {
      suffix = degree;
    }
  }
  if (!suffix) {
    const char *space = strrchr(value, ' ');
    if (!space || space == value || space[1] == '\0') return NULL;
    static const char *const units[] = {"min", "ms", "km", "mi", "kg", "lb", "kcal", "bpm"};
    bool known = false;
    for (size_t i = 0; i < sizeof(units) / sizeof(units[0]); i++) {
      if (strcmp(space + 1, units[i]) == 0) {
        known = true;
        break;
      }
    }
    if (!known) return NULL;
    suffix = space + 1;
  }
  size_t len = (size_t)(suffix - value);
  while (len > 0 && value[len - 1] == ' ') len--;
  if (len == 0 || len >= main_size) return NULL;
  memcpy(main, value, len);
  main[len] = '\0';
  return suffix;
}
#endif

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
static GColor value_color(const char *value) {
  if (value && strcmp(value, "--") == 0) return s_muted;
  return s_ink;
}
#endif

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
static void draw_week_bars(GContext *ctx, int x, int w, int y, int h, const uint16_t *steps) {
  uint16_t max_steps = 0;
  for (int i = 0; i < 7; i++) {
    if (steps[i] > max_steps) max_steps = steps[i];
  }
  if (!max_steps) return;
  int area_x = x + w / 6;
  int area_w = w - w / 3;
  int cell = area_w / 7;
  int bar_w = cell > 2 ? cell - 2 : 1;
  for (int i = 0; i < 7; i++) {
    if (steps[i] == 0) continue;
    int bh = (int)steps[i] * h / max_steps;
    if (bh < 1) bh = 1;
    if (bh > h) bh = h;
    int bx = area_x + i * cell + (cell - bar_w) / 2;
    graphics_context_set_fill_color(ctx, i == 6 ? accent_reading() : s_muted);
    graphics_fill_rect(ctx, GRect(bx, y + h - bh, bar_w, bh), bar_w >= 3 ? 1 : 0,
                       bar_w >= 3 ? GCornersAll : GCornerNone);
  }
}
#endif

GFont small_font(bool big) {
#if CAP_LOOK
  if (s_text == 0) return fonts_get_system_font(FONT_KEY_GOTHIC_14);
  if (s_text == 2) return fonts_get_system_font(FONT_KEY_GOTHIC_18);
  if (s_text == 3) return fonts_get_system_font(FONT_KEY_GOTHIC_24);
  if (s_text == 4) return fonts_get_system_font(FONT_KEY_GOTHIC_28);
#endif
  return fonts_get_system_font(big ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14);
}

GFont body_font(bool big, bool tight) {
#if CAP_LOOK
  if (s_text == 0) {
    return fonts_get_system_font(big ? FONT_KEY_GOTHIC_18_BOLD : FONT_KEY_GOTHIC_14_BOLD);
  }
  if (s_text == 2) {
    if (big) return fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD);
    if (tight) return fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
    return fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  }
  if (s_text == 3) {
    if (tight) return fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
    return fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD);
  }
  if (s_text == 4) return fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD);
#endif
  if (big) return fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  if (tight) return fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
  return fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
}

typedef struct {
  GFont font;
  int height;
} Figure;

// Centres the figure, then tucks the icon against its left edge. When the figure is too wide
// for that, the icon takes the left edge and the figure centres in what remains.
static GRect figure_layout(const char *text, Figure figure, GRect box, int icon_w, int icon_h,
                           int gap, GPoint *icon_at) {
  GSize size = graphics_text_layout_get_content_size(
      text, figure.font, GRect(0, 0, 2000, figure.height), GTextOverflowModeTrailingEllipsis,
      GTextAlignmentCenter);
  int text_x = box.origin.x + (box.size.w - size.w) / 2;
  icon_at->y = box.origin.y + (box.size.h - icon_h) / 2;
  if (text_x - icon_w - gap >= box.origin.x + 2) {
    icon_at->x = text_x - icon_w - gap;
    return box;
  }
  icon_at->x = box.origin.x + 2;
  return GRect(box.origin.x + icon_w + gap, box.origin.y, box.size.w - icon_w - gap, box.size.h);
}

/** Headline digits. Each family keeps roughly the same apparent size across text settings. */
static Figure number_figure(int digits, bool big) {
  (void)big;  // the text size setting drives the size, so families stay comparable
#if CAP_LOOK
  if (s_font == 1) {
    if (s_text == 0) {
      return (Figure){fonts_get_system_font(FONT_KEY_BITHAM_34_MEDIUM_NUMBERS), 40};
    }
    return (Figure){fonts_get_system_font(FONT_KEY_BITHAM_42_MEDIUM_NUMBERS), 48};
  }
  if (s_font == 2) {
    // Roboto has one bold numeric size in the SDK and it is wide, so a five-digit day falls
    // back to Gothic bold rather than pushing the footprint icon off the line.
    if (digits >= 5) return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD), 34};
    return (Figure){fonts_get_system_font(FONT_KEY_ROBOTO_BOLD_SUBSET_49), 56};
  }
  if (s_text == 0) {
    return (Figure){fonts_get_system_font(FONT_KEY_LECO_32_BOLD_NUMBERS), 40};
  }
  // LECO figures shrink by one step for five digits, so 10000 steps still fit 144x168.
  if (digits >= 5) {
    return (Figure){fonts_get_system_font(FONT_KEY_LECO_36_BOLD_NUMBERS), 46};
  }
  return (Figure){fonts_get_system_font(FONT_KEY_LECO_42_NUMBERS), 52};
#else
  (void)digits;
  return (Figure){fonts_get_system_font(FONT_KEY_BITHAM_42_MEDIUM_NUMBERS), 48};
#endif
}

/** "7h 32m" contains letters, so it needs a proportional face; LECO is digits only. */
static Figure duration_figure(bool big) {
#if CAP_LOOK
  // The Bitham and Roboto subsets have no letters for "7h 32m"; Gothic bold is the fallback.
  if (s_font == 1) {
    // Bitham's proportional subset has no letters for "7h 32m"; Gothic bold keeps them legible.
    return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD), big ? 34 : 32};
  }
  if (s_font == 2) {
    // Roboto's subset has digits but no letters, and "7h 32m" needs them.
    return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD), 34};
  }
  if (s_text == 0) {
    return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD), 28};
  }
  return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD), 34};
#else
  return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD), big ? 34 : 32};
#endif
}

// ---------------------------------------------------------------- formatting

/** Writes value into out, grouping thousands when asked. Returns the digit count. */
static int format_number(char *out, size_t size, int32_t value, bool group) {
  char reversed[12];
  int count = 0;
  int written = 0;
  int digits = 0;
  uint32_t magnitude = value < 0 ? (uint32_t)(-(int64_t)value) : (uint32_t)value;

  do {
    reversed[count++] = (char)('0' + magnitude % 10);
    magnitude /= 10;
    digits++;
  } while (magnitude > 0 && count < (int)sizeof(reversed));

  if (value < 0 && written < (int)size - 1) out[written++] = '-';
  while (count > 0 && written < (int)size - 1) {
    out[written++] = reversed[--count];
    if (group && count > 0 && count % 3 == 0 && written < (int)size - 2) out[written++] = ',';
  }
  out[written] = '\0';
  return digits;
}

static void format_duration(char *out, size_t size, int minutes) {
  int hours = minutes / 60;
  int rest = minutes % 60;
  if (hours > 0) {
    snprintf(out, size, "%dh %dm", hours, rest);
  } else {
    snprintf(out, size, "%dm", rest);
  }
}

static void format_clock(char *out, size_t size, time_t when) {
  struct tm *local = when > 0 ? localtime(&when) : NULL;
  if (!local) {
    snprintf(out, size, "--:--");
    return;
  }
  strftime(out, size, clock_is_24h_style() ? "%H:%M" : "%I:%M", local);
}

static void format_updated_ex(char *out, size_t size, bool with_age) {
  const Summary *summary = health_summary();
  if (summary->updated_at == 0) {
    snprintf(out, size, "Updated --");
    return;
  }
  char clock[8];
  format_clock(clock, sizeof(clock), (time_t)summary->updated_at);
  long age = (long)(time(NULL) - summary->updated_at);
  int minutes = age > 0 ? (int)(age / 60) : 0;
  if (!with_age) {
    snprintf(out, size, "Updated %s", clock);
  } else if (minutes >= 60) {
    // Past an hour, plain minutes get long enough to read as a number rather than an age.
    snprintf(out, size, "Updated %s \xC2\xB7 %dh%02dm", clock, minutes / 60, minutes % 60);
  } else if (minutes >= 1) {
    snprintf(out, size, "Updated %s \xC2\xB7 %dm", clock, minutes);
  } else {
    snprintf(out, size, "Updated %s", clock);
  }
}

static void format_updated(char *out, size_t size) { format_updated_ex(out, size, true); }

// ---------------------------------------------------------------- layout


static Layout layout_for(GRect bounds) {
  // A round screen loses its corners, so the content box is inset rather than clipped.
  int inset = PBL_IF_ROUND_ELSE(bounds.size.w * 15 / 100, 2);
  GRect inner = GRect(bounds.origin.x + inset, bounds.origin.y + inset,
                      bounds.size.w - inset * 2, bounds.size.h - inset * 2);
  bool big = bounds.size.h >= 200;
  bool tight = inner.size.h < 140;
  // The text size setting shifts every text line, so rows and boxes follow the same step.
  uint8_t text = LOOK_TEXT;
  if (text > 4) text = 1;
  int small = big ? 22 : 18;
  int body = big ? 28 : (tight ? 18 : 22);
  if (text == 0) {
    small -= 4;
    body -= 4;
  } else if (text == 2) {
    small += 4;
    body += 4;
  } else if (text == 3) {
    small += 8;
    body += tight ? 12 : 8;
  } else if (text == 4) {
    small += 14;
    body += tight ? 18 : 16;
  }
  return (Layout){
      .inner = inner,
      .inset = inset,
      .big = big,
      .tight = tight,
      .line_small = small,
      .line_body = body,
  };
}

/** Header keeps the time and battery off the data pages; hidden rows and 180x180 reserve none. */
int header_h(Layout layout) {
#if CAP_LOOK
  if (s_text == 4) return 0;
#endif
  if (layout.inner.size.h < 150) return 0;
  if (!show_time() && !show_battery()) return 0;
  return layout.line_small;
}

static int footer_line_h(Layout layout) {
  return layout.line_small;
}

static bool status_is_alert(void) {
  HealthStatus status = health_status();
  return status == HEALTH_AUTH || status == HEALTH_OFFLINE || status == HEALTH_ERROR;
}

/** Inverted bar with a warning glyph: the one footer form that must catch the eye. */
static void draw_status_alert(GContext *ctx, Layout layout, GRect box, const char *text) {
#if CAP_LOOK
  int icon = layout.big ? 18 : 16;
  int gap = 4;
  int pad = layout.big ? 8 : 6;
  int avail = box.size.w - pad * 2 - icon - gap;
  if (avail < 8) avail = 8;
  GFont font = ui_fit_small_font(text, layout.big, avail, box.size.h);
  if (strcmp(text, "Reconnect in settings") == 0 &&
      measure_text(text, font, box.size.h).w > avail) {
    text = "Reconnect";
    font = ui_fit_small_font(text, layout.big, avail, box.size.h);
  }
  GSize size = measure_text(text, font, box.size.h);
#else
  GFont font = small_font(layout.big);
  GSize size = graphics_text_layout_get_content_size(
      text, font, GRect(0, 0, 2000, box.size.h), GTextOverflowModeTrailingEllipsis,
      GTextAlignmentCenter);
#if PBL_PLATFORM_APLITE
  int icon = 0;
  int gap = 0;
#else
  int icon = layout.big ? 18 : 16;
  int gap = 4;
#endif
  int pad = layout.big ? 8 : 6;
#endif
  int total = pad * 2 + icon + gap + size.w;
  if (total > box.size.w) pad = 3;
  total = pad * 2 + icon + gap + size.w;
  if (total > box.size.w) total = box.size.w;
  int x = box.origin.x + (box.size.w - total) / 2;
  int top = box.origin.y + (box.size.h > 2 ? 1 : 0);
  int height = box.size.h > 2 ? box.size.h - 2 : box.size.h;
  graphics_context_set_fill_color(ctx, s_ink);
  graphics_fill_rect(ctx, GRect(x, top, total, height), 4, GCornersAll);
#if !PBL_PLATFORM_APLITE
  icons_draw_warning(ctx, GPoint(x + pad, box.origin.y + (box.size.h - icon) / 2), icon,
                     s_background, s_ink);
#endif
  graphics_context_set_text_color(ctx, s_background);
  graphics_draw_text(ctx, text, font,
                     GRect(x + pad + icon + gap, box.origin.y, total - pad - icon - gap, box.size.h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

static const char *status_line_text(Layout layout) {
  const char *text = health_status_text();
  // Only the narrowest round screen cannot hold the full sentence on one line.
  if (layout.inner.size.w < 130 && strcmp(text, "Reconnect in settings") == 0) return "Reconnect";
  return text;
}

bool ui_status_is_alert(void) { return status_is_alert(); }

const char *ui_status_line_text(Layout layout) { return status_line_text(layout); }

void ui_draw_alert_line(GContext *ctx, Layout layout, GRect box, const char *text) {
  draw_status_alert(ctx, layout, box, text);
}

/** "a<sep>b" written to dst, or just "a" when b is empty (a reading with no second half). */
static void join2(char *dst, size_t size, const char *a, const char *sep, const char *b) {
  if (b && b[0]) {
    snprintf(dst, size, "%s%s%s", a, sep, b);
  } else {
    snprintf(dst, size, "%s", a);
  }
}

#if !PBL_PLATFORM_APLITE
/** Fills one footer line when it fits; otherwise the caller stacks the two halves. */
static bool footer_try_line(Layout layout, char *out, size_t size, const char *updated) {
  GFont font = small_font(layout.big);
  GRect measure = GRect(0, 0, 2000, layout.line_small);
  snprintf(out, size, "%s \xC2\xB7 %s", updated, status_line_text(layout));
  GSize fit = graphics_text_layout_get_content_size(
      out, font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter);
  return fit.w <= layout.inner.size.w;
}
#endif

static bool footer_line_text(Layout layout, char *out, size_t size) {
#if CAP_LOOK
  if (s_text == 4) {
    if (status_is_alert()) return false;
    snprintf(out, size, "%s", status_line_text(layout));
    return true;
  }
#endif
  char updated[32];
  format_updated(updated, sizeof(updated));
  if (status_is_alert()) return false;  // drawn as a highlighted bar with the age above
#if PBL_PLATFORM_APLITE
  // No measuring on Aplite: the draw peak does not fit next to the message
  // buffers. The single line ellipsizes in its box when it is too wide.
  snprintf(out, size, "%s \xC2\xB7 %s", updated, status_line_text(layout));
  return true;
#else
  if (footer_try_line(layout, out, size, updated)) return true;
  // A second line costs a grid row, so the age is the first thing to go on narrow screens.
  format_updated_ex(updated, sizeof(updated), false);
  if (footer_try_line(layout, out, size, updated)) return true;
  // Still too wide: drop the word, keep the clock and the status.
  return footer_try_line(layout, out, size, updated + 8);
#endif
}

static void draw_header(GContext *ctx, Layout layout) {
  int height = header_h(layout);
  if (height == 0) return;

  GRect inner = layout.inner;
  GFont font = small_font(layout.big);
  if (show_time()) {
    char clock[8];
    format_clock(clock, sizeof(clock), time(NULL));
    graphics_context_set_text_color(ctx, s_ink);
    graphics_draw_text(ctx, clock, font, GRect(inner.origin.x, inner.origin.y, inner.size.w / 2, height),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  }

  if (show_battery()) {
    char battery[8];
    snprintf(battery, sizeof(battery), "%d%%", battery_state_service_peek().charge_percent);
    graphics_context_set_text_color(ctx, s_ink);
    graphics_draw_text(ctx, battery, font,
                       GRect(inner.origin.x + inner.size.w / 2, inner.origin.y, inner.size.w / 2, height),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  }
}

static void draw_footer(GContext *ctx, Layout layout, bool with_updated, const char *one_line) {
  GRect inner = layout.inner;
  int height = footer_line_h(layout);
#if !CAP_LOOK
  GFont font = small_font(layout.big);
#endif
  int status_top = inner.origin.y + inner.size.h - height;
  GRect status = GRect(inner.origin.x, status_top, inner.size.w, height);

  if (status_is_alert()) {
    // An alert takes the whole line, with the age above it.
    draw_status_alert(ctx, layout, status, status_line_text(layout));
    if (with_updated) {
      UI_DRAW_BUF char updated[32];
      format_updated(updated, sizeof(updated));
#if CAP_LOOK
      GFont uf = ui_fit_small_font(updated, layout.big, inner.size.w, height);
#else
      GFont uf = font;
#endif
      text_box(ctx, updated, uf, GRect(inner.origin.x, status_top - height, inner.size.w, height),
               s_muted);
    }
    return;
  }

  if (with_updated) {
    // Pages that probed the footer line for their layout hand the result over, so the
    // format-and-measure pass runs once per frame instead of twice.
    if (one_line) {
#if CAP_LOOK
      GFont uf = ui_fit_small_font(one_line, layout.big, inner.size.w, height);
#else
      GFont uf = font;
#endif
      text_box(ctx, one_line, uf, status, s_ink);
      return;
    }
    UI_DRAW_BUF char line[64];
    if (footer_line_text(layout, line, sizeof(line))) {
#if CAP_LOOK
      GFont uf = ui_fit_small_font(line, layout.big, inner.size.w, height);
#else
      GFont uf = font;
#endif
      text_box(ctx, line, uf, status, s_ink);
      return;
    }
  }
  {
    const char *st = status_line_text(layout);
#if CAP_LOOK
    GFont uf = ui_fit_small_font(st, layout.big, inner.size.w, height);
#else
    GFont uf = font;
#endif
    text_box(ctx, st, uf, status, s_ink);
  }
  if (with_updated) {
    UI_DRAW_BUF char text[32];
    format_updated(text, sizeof(text));
#if CAP_LOOK
    GFont uf = ui_fit_small_font(text, layout.big, inner.size.w, height);
#else
    GFont uf = font;
#endif
    text_box(ctx, text, uf, GRect(inner.origin.x, status_top - height, inner.size.w, height),
             s_muted);
  }
}

/** One dot per page down the right gutter, so the page reads without stealing text width. */
static void draw_page_dots(GContext *ctx, Layout layout, GRect bounds, int page) {
  if (!show_dots()) return;
  int radius = layout.big ? 3 : 2;
  int gap = radius * 4;
  int cx = bounds.origin.x + bounds.size.w - PBL_IF_ROUND_ELSE(layout.inset / 2, radius + 2);
  int cy = bounds.origin.y + bounds.size.h / 2;
  int count = page_count();
  graphics_context_set_stroke_color(ctx, s_muted);
  graphics_context_set_fill_color(ctx, s_ink);
  graphics_context_set_stroke_width(ctx, 1);
  for (int i = 0; i < count; i++) {
    GPoint dot = GPoint(cx, cy + (i - count / 2) * gap);
    if (i == page) {
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
      graphics_context_set_fill_color(ctx, ui_high_contrast() ? s_ink : accent_reading());
      graphics_fill_rect(ctx, GRect(cx - radius, dot.y - radius - radius / 2, radius * 2,
                                    radius * 3), radius, GCornersAll);
#else
      graphics_fill_circle(ctx, dot, radius);
#endif
    } else {
      graphics_draw_circle(ctx, dot, radius);
    }
  }
}

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
static void draw_progress(GContext *ctx, GRect bar, int percent) {
  int radius = bar.size.h >= 6 ? bar.size.h / 2 : 2;
  graphics_context_set_stroke_color(ctx, s_ink);
  graphics_context_set_stroke_width(ctx, ui_high_contrast() ? 2 : 1);
  graphics_draw_round_rect(ctx, bar, radius);
  if (percent > 100) percent = 100;
  if (percent < 0) percent = 0;
  if (bar.size.h >= 4 && bar.size.w >= 4 && percent > 0) {
    // The tight 4 px bar cannot spare a 2 px inset on every side, or the fill disappears.
    int inset = bar.size.h >= 6 ? 2 : 1;
    int track_h = bar.size.h - inset * 2;
    int filled = (bar.size.w - inset * 2) * percent / 100;
    if (filled > 0) {
      graphics_context_set_fill_color(ctx, progress_color(percent));
      graphics_fill_rect(ctx, GRect(bar.origin.x + inset, bar.origin.y + inset, filled, track_h),
                         track_h >= 3 ? track_h / 2 : 0, GCornersAll);
    }
  }
  // Goal marker at the full end of the track.
  graphics_context_set_stroke_color(ctx, ui_high_contrast() ? s_ink : accent_reading());
  graphics_context_set_stroke_width(ctx, ui_high_contrast() ? 3 : 2);
  int end_x = bar.origin.x + bar.size.w;
  graphics_draw_line(ctx, GPoint(end_x, bar.origin.y - 2), GPoint(end_x, bar.origin.y + bar.size.h + 2));
}
#endif
#endif

// ---------------------------------------------------------------- pages

// ---------------------------------------------------------------- metric grid

#define CELL_MAX 10

typedef struct {
  const char *label;
  char value[12];  // Longest cell value is a formatted distance or temperature, 9 bytes plus NUL.
} MetricCell;

// Not stack: the app stack is too small for one full grid array per draw. The cells share the
// workout blob's storage (storage_scratch); taking them marks the blob stale in RAM and the
// next workout read reloads it from persist.
_Static_assert(CELL_MAX * sizeof(MetricCell) <= WORKOUT_SCRATCH_BYTES,
               "grid cells must fit the shared blob storage");
static MetricCell *s_cells(void) { return (MetricCell *)storage_scratch(); }

static bool metric_on(int bit) {
  return (health_summary()->enabled_mask & (1u << bit)) != 0;
}
#if CAP_LOOK
static int page_stat_choice(uint16_t shift, int count) {
  int value = (health_summary()->page_stats >> shift) & 0x0F;
  return value < count ? value : 0;
}

static int today_stat_metric(int choice) {
  static const int metrics[] = {-1, METRIC_DISTANCE, METRIC_FLOORS, METRIC_ACTIVE_MINUTES,
                                METRIC_CALORIES, METRIC_ACTIVE_ZONE_MINUTES,
                                METRIC_ACTIVE_HOURS};
  return choice > 0 && choice < (int)(sizeof(metrics) / sizeof(metrics[0])) ? metrics[choice] : -1;
}

static int sleep_stat_metric(int choice) {
  static const int metrics[] = {-1, -1, METRIC_SLEEP_AWAKE, METRIC_RESPIRATORY_RATE,
                                METRIC_SPO2, METRIC_SKIN_TEMP, METRIC_SKIN_TEMP};
  return choice > 1 && choice < (int)(sizeof(metrics) / sizeof(metrics[0])) ? metrics[choice] : -1;
}

static int heart_stat_metric(int choice) {
  static const int metrics[] = {-1, METRIC_RESTING_HEART_RATE, METRIC_HRV};
  return choice > 0 && choice < (int)(sizeof(metrics) / sizeof(metrics[0])) ? metrics[choice] : -1;
}

static int body_stat_metric(int choice) {
  if (choice == 3) return METRIC_WEIGHT;
  if (choice == 4) return METRIC_VO2_MAX;
  return -1;
}

static int today_headline(void) {
  int choice = page_stat_choice(0, 7);
  if (choice > 0 && !metric_on(today_stat_metric(choice))) choice = 0;
  return choice;
}

static int sleep_headline(void) {
  int choice = page_stat_choice(4, 7);
  int bit = sleep_stat_metric(choice);
  if (choice > 1 && (bit < 0 || !metric_on(bit))) choice = 0;
  return choice;
}
#endif

#if CAP_LOOK
static int heart_headline(void) {
  int choice = page_stat_choice(8, 3);
  int bit = heart_stat_metric(choice);
  if (choice > 0 && (bit < 0 || !metric_on(bit))) choice = 0;
  return choice;
}

static int body_headline(void) {
  int choice = page_stat_choice(12, 2) == 1 ? 4 : 3;
  if (metric_on(body_stat_metric(choice))) return choice;
  int alt = choice == 3 ? 4 : 3;
  return metric_on(body_stat_metric(alt)) ? alt : 0;
}
#endif

static int grid_need_rows(int count) {
#if CAP_LOOK
  // Huge is one cell per row; callers only ask whether at least one row can sit below.
  if (s_text == 4) return count > 0 ? 1 : 0;
#endif
  return (count + 1) / 2;
}

#if CAP_LOOK
/** One Huge text row; its height matches the single-column grid. */
static int huge_grid_row(Layout layout) { return layout.tight ? 28 : 32; }

static int huge_grid_reserve(Layout layout, int count) {
  return s_text == 4 && count > 0 ? huge_grid_row(layout) : 0;
}
#endif

#if CAP_LOOK
static int draw_labeled_hero(GContext *ctx, Layout layout, int x, int y, int w,
                             const char *label, const char *value, int bottom) {
  int max_w = w - (show_dots() ? (layout.big ? 14 : 10) : 0);
  int avail = bottom - y;
  GFont label_font = small_font(layout.big);
  int label_h = layout.line_small;
  if (measure_text(label, label_font, label_h).w > max_w) {
    label_font = fonts_get_system_font(FONT_KEY_GOTHIC_24);
  }
  if (measure_text(label, label_font, label_h).w > max_w) {
    label_font = fonts_get_system_font(FONT_KEY_GOTHIC_18);
  }
  if (measure_text(label, label_font, label_h).w > max_w) {
    label_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
  }
  Figure figure = duration_figure(layout.big);
  if (measure_text(value, figure.font, figure.height).w > max_w) {
    figure.font = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
    figure.height = layout.tight ? 28 : 30;
  }
  if (measure_text(value, figure.font, figure.height).w > max_w) {
    figure.font = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
    figure.height = 24;
  }
  // Tight screens with an alert footer get compact type rather than overlapping text.
  if (label_h + figure.height > avail) {
    label_font = fonts_get_system_font(FONT_KEY_GOTHIC_18);
    label_h = 22;
    figure.font = fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD);
    figure.height = layout.tight ? 26 : 28;
    if (measure_text(label, label_font, label_h).w > max_w) {
      label_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
      label_h = 16;
    }
    if (measure_text(value, figure.font, figure.height).w > max_w) {
      figure.font = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
      figure.height = 24;
    }
    if (measure_text(value, figure.font, figure.height).w > max_w) {
      figure.font = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
      figure.height = 22;
    }
  }
  if (label_h + figure.height > avail) {
    label_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
    label_h = 16;
    figure.font = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
    figure.height = 22;
  }
  if (label_h + figure.height > avail) return y;
  text_box(ctx, label, label_font, GRect(x, y, max_w, label_h), s_muted);
  y += label_h;
  char main_value[24];
  const char *unit = split_unit_suffix(value, main_value, sizeof(main_value));
  if (unit) {
    GSize main_size = measure_text(main_value, figure.font, figure.height);
    GFont unit_font = fonts_get_system_font(figure.height >= 26 ? (figure.height >= 30 ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14) : FONT_KEY_GOTHIC_14);
    int unit_h = figure.height >= 30 ? 18 : 14;
    GSize unit_size = measure_text(unit, unit_font, unit_h);
    if (main_size.w + 3 + unit_size.w <= max_w) {
      int unit_y = y + main_size.h - unit_size.h;
      if (unit_y < y) unit_y = y;
      int group_w = main_size.w + 3 + unit_size.w;
      int start_x = x + (max_w - group_w) / 2;
      if (start_x < x) start_x = x;
      graphics_context_set_text_color(ctx, s_ink);
      graphics_draw_text(ctx, main_value, figure.font,
                         GRect(start_x, y, main_size.w + 4, figure.height),
                         GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
      graphics_context_set_text_color(ctx, s_muted);
      graphics_draw_text(ctx, unit, unit_font,
                         GRect(start_x + main_size.w + 3, unit_y, unit_size.w + 4, unit_h),
                         GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
      return y + figure.height;
    }
  }
  text_box(ctx, value, figure.font, GRect(x, y, w, figure.height), s_ink);
  return y + figure.height;
}
#endif


/** One decimal from a tenths value, keeping the sign. */
static void format_tenths(char *out, size_t size, int value) {
  int magnitude = value < 0 ? -value : value;
  snprintf(out, size, "%s%d.%d", value < 0 ? "-" : "", magnitude / 10, magnitude % 10);
}

/** Auto follows the phone locale; US and Liberia are the imperial holdouts. */
static bool imperial_units(void) {
  const Summary *summary = health_summary();
  if (summary->units == 1) return false;
  if (summary->units == 2) return true;
  const char *locale = i18n_get_system_locale();
  if (!locale) return false;
  const char *separator = NULL;
  for (int pass = 0; pass < 2 && !separator; pass++) {
    const char wanted = pass == 0 ? '_' : '-';
    for (const char *p = locale; *p; p++) {
      if (*p == wanted) { separator = p; break; }
    }
  }
  if (!separator || !separator[1] || !separator[2]) return false;
  char region_a = separator[1];
  char region_b = separator[2];
  return ((region_a == 'U' || region_a == 'u') && (region_b == 'S' || region_b == 's'))
      || ((region_a == 'L' || region_a == 'l') && (region_b == 'R' || region_b == 'r'));
}

/** Scaled tenth value with an optional big-format unit suffix (space included). */
static void format_scaled(char *out, size_t size, int value, int mul, int add, int div,
                          const char *big_suffix, bool big) {
  if (value < 0) {
    snprintf(out, size, "--");
    return;
  }
  char number[16];
  format_tenths(number, sizeof(number), (value * mul + add) / div);
  if (big) snprintf(out, size, "%s%s", number, big_suffix);
  else snprintf(out, size, "%s", number);
}

void format_distance(char *out, size_t size, int metres, bool big) {
  if (imperial_units()) format_scaled(out, size, metres, 10, 805, 1609, " mi", big);
  else format_scaled(out, size, metres, 1, 50, 100, " km", big);
}

static void format_weight(char *out, size_t size, int grams, bool big) {
  if (imperial_units()) format_scaled(out, size, grams, 100, 2268, 4536, " lb", big);
  else format_scaled(out, size, grams, 1, 50, 100, " kg", big);
}

static int add_cell(MetricCell *cells, int count, const char *label, const char *value);

/** Integer cell with a unit suffix (space included), or "--" for the sentinel. */
static int add_unit_cell(MetricCell *cells, int count, const char *label, int value,
                         const char *suffix) {
  char text[16];
  if (value >= 0) snprintf(text, sizeof(text), "%d%s", value, suffix);
  else snprintf(text, sizeof(text), "--");
  return add_cell(cells, count, label, text);
}

/** Tenths cell with an optional unit suffix and explicit-plus sign; "--" when absent. */
static int add_tenths_cell(MetricCell *cells, int count, const char *label, bool present,
                           int tenths, const char *suffix, bool plus_sign) {
  char text[24];
  if (present) {
    char number[16];
    format_tenths(number, sizeof(number), tenths);
    snprintf(text, sizeof(text), "%s%s%s", plus_sign && tenths > 0 ? "+" : "", number, suffix);
  } else {
    snprintf(text, sizeof(text), "--");
  }
  return add_cell(cells, count, label, text);
}

/** Plain integer cell, or "--" for the -1 unknown sentinel. */
static int add_num_cell(MetricCell *cells, int count, const char *label, int value) {
  char text[16];
  if (value >= 0) snprintf(text, sizeof(text), "%d", value);
  else snprintf(text, sizeof(text), "--");
  return add_cell(cells, count, label, text);
}

static int add_cell(MetricCell *cells, int count, const char *label, const char *value) {
  if (count >= CELL_MAX) return count;
  cells[count].label = label;
  snprintf(cells[count].value, sizeof(cells[count].value), "%.*s",
           (int)sizeof(cells[count].value) - 1, value);
  return count + 1;
}

/** Minutes, or "--" when the watch has no reading for it. */
static void cell_minutes(char *out, size_t size, int minutes, bool big) {
  if (minutes < 0) {
    snprintf(out, size, "--");
  } else if (big) {
    snprintf(out, size, "%d min", minutes);
  } else {
    snprintf(out, size, "%dm", minutes);
  }
}

static int overview_row(GContext *ctx, Layout layout, int x, int w, int y, const char *label,
                        const char *value, const char *compact, int icon, int row_h);

#if CAP_LOOK
/** Huge keeps full-width rows like Overview instead of squeezing two tiny columns. */
static PAGE_DRAW_NOINLINE void draw_grid_huge(GContext *ctx, Layout layout, int x, int w, int top,
                                              int bottom, const MetricCell *cells, int count) {
  if (count <= 0 || bottom <= top) return;
  int row_min = huge_grid_row(layout);
  int fits = (bottom - top) / row_min;
  if (fits <= 0) return;
  int want = count < fits ? count : fits;
  int row_h = (bottom - top) / want;
  int row_cap = layout.big ? 44 : 38;
  if (row_h > row_cap) row_h = row_cap;
  if (show_dots()) w -= layout.big ? 14 : 10;
  for (int i = 0; i < want; i++) {
    top = overview_row(ctx, layout, x, w, top, cells[i].label, cells[i].value, NULL, 0, row_h);
  }
}
#endif

/** Two label/value columns. The last slot becomes "+N" when the rest cannot fit. */
static PAGE_DRAW_NOINLINE void draw_grid_columns(GContext *ctx, Layout layout, int x, int w,
                                                 int top, int bottom, const MetricCell *cells,
                                                 int count) {
  if (count <= 0 || bottom <= top) return;
  int base = layout.big ? 24 : 18;
#if CAP_LOOK
  if (s_text == 0) base = layout.big ? 22 : 20;
  if (s_text == 2) base = layout.big ? 28 : 22;
  if (s_text == 3) base = layout.big ? 38 : 32;
#endif
  int need = grid_need_rows(count);
  int fit = need > 0 ? (bottom - top) / need : base;
#if CAP_LOOK
  int size = s_text == 3 ? 24 : (s_text == 2 || layout.big) ? 18 : 14;
#else
  int size = layout.big ? 18 : 14;
#endif
  int row_min = 16;
#if CAP_LOOK
  if (s_text == 3) {
    size = 24;
    row_min = 28;
    if (fit < row_min) {
      size = 18;
      row_min = 16;
    }
  }
#endif
  if (fit < 16) {
    size = 14;
    row_min = 14;
  }
  if (fit < 14) {
    size = 9;
    row_min = 10;
  }
#if CAP_LOOK
  GFont font = fonts_get_system_font(size == 9    ? FONT_KEY_GOTHIC_09
                                     : size == 14 ? FONT_KEY_GOTHIC_14
                                     : size == 18 ? FONT_KEY_GOTHIC_18
                                     : size == 24 ? FONT_KEY_GOTHIC_24
                                                  : FONT_KEY_GOTHIC_28);
#else
  GFont font = fonts_get_system_font(size == 9    ? FONT_KEY_GOTHIC_09
                                     : size == 14 ? FONT_KEY_GOTHIC_14
                                                  : FONT_KEY_GOTHIC_18);
#endif
  int row_h = fit;
  if (row_h > base) row_h = base;
  if (row_h < row_min) row_h = row_min;
  int rows = (bottom - top) / row_h;
  if (rows <= 0) return;
  int capacity = rows * 2;
  int shown = count <= capacity ? count : capacity - 1;
  if (show_dots()) w -= layout.big ? 14 : 10;
  int gap = layout.big ? 14 : 8;
  int cell_w = (w - gap) / 2;

  for (int i = 0; i < shown; i++) {
    int cx = x + (i % 2) * (cell_w + gap);
    int cy = top + (i / 2) * row_h;
    GRect box = GRect(cx, cy, cell_w, row_h);
    GRect measure = GRect(0, 0, 2000, row_h);
    GFont label_font = font;
    GFont value_font = font;
#if !PBL_PLATFORM_APLITE
    int label_size = size;
    int value_size = size;
#endif
    GSize label = graphics_text_layout_get_content_size(
        cells[i].label, label_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft);
    GSize value = graphics_text_layout_get_content_size(
        cells[i].value, value_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentRight);
#if !PBL_PLATFORM_APLITE
    if (label.w + value.w + 4 > cell_w && label_size > 18) {
      label_size = 18;
      label_font = fonts_get_system_font(FONT_KEY_GOTHIC_18);
      label = graphics_text_layout_get_content_size(
          cells[i].label, label_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft);
    }
    if (label.w + value.w + 4 > cell_w && label_size > 14) {
      label_size = 14;
      label_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
      label = graphics_text_layout_get_content_size(
          cells[i].label, label_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft);
    }
    if (label.w + value.w + 4 > cell_w && value_size > 18) {
      value_size = 18;
      value_font = fonts_get_system_font(FONT_KEY_GOTHIC_18);
      value = graphics_text_layout_get_content_size(
          cells[i].value, value_font, measure, GTextOverflowModeTrailingEllipsis,
          GTextAlignmentRight);
    }
    if (label.w + value.w + 4 > cell_w && value_size > 14) {
      value_size = 14;
      value_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
      value = graphics_text_layout_get_content_size(
          cells[i].value, value_font, measure, GTextOverflowModeTrailingEllipsis,
          GTextAlignmentRight);
    }
#endif
    if (label.w + value.w + 4 <= cell_w) {
      graphics_context_set_text_color(ctx, s_muted);
      graphics_draw_text(ctx, cells[i].label, label_font, box, GTextOverflowModeTrailingEllipsis,
                         GTextAlignmentLeft, NULL);
    }
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
    char main_value[12];
    const char *unit = split_unit_suffix(cells[i].value, main_value, sizeof(main_value));
    if (unit) {
      GFont unit_font = fonts_get_system_font(
          value_size >= 24 ? FONT_KEY_GOTHIC_18
                           : value_size >= 18 ? FONT_KEY_GOTHIC_14 : FONT_KEY_GOTHIC_09);
      int unit_h = value_size >= 24 ? 18 : value_size >= 18 ? 14 : 10;
      GSize unit_size = graphics_text_layout_get_content_size(
          unit, unit_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentRight);
      int unit_y = box.origin.y + value.h - unit_size.h;
      if (unit_y < box.origin.y) unit_y = box.origin.y;
#if defined(PBL_PLATFORM_APLITE)
      graphics_context_set_text_color(ctx, s_ink);
#else
      graphics_context_set_text_color(ctx, value_color(cells[i].value));
#endif
      graphics_draw_text(ctx, main_value, value_font,
                         GRect(box.origin.x, box.origin.y, box.size.w - unit_size.w - 2,
                               box.size.h),
                         GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
      graphics_context_set_text_color(ctx, s_muted);
      graphics_draw_text(ctx, unit, unit_font,
                         GRect(box.origin.x, unit_y, box.size.w, unit_h),
                         GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
      continue;
    }
#endif
#if defined(PBL_PLATFORM_APLITE)
    graphics_context_set_text_color(ctx, s_ink);
#else
    graphics_context_set_text_color(ctx, value_color(cells[i].value));
#endif
    graphics_draw_text(ctx, cells[i].value, value_font, box, GTextOverflowModeTrailingEllipsis,
                       GTextAlignmentRight, NULL);
  }

  int hidden = count - shown;
  if (hidden > 0) {
    char more[12];
    snprintf(more, sizeof(more), "+%d", hidden);
    int cx = x + (shown % 2) * (cell_w + gap);
    int cy = top + (shown / 2) * row_h;
    graphics_context_set_text_color(ctx, s_muted);
    graphics_draw_text(ctx, more, font, GRect(cx, cy, cell_w, row_h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  }
}

#if CAP_LOOK
static void draw_grid(GContext *ctx, Layout layout, int x, int w, int top, int bottom,
                      const MetricCell *cells, int count) {
  if (s_text == 4) {
    draw_grid_huge(ctx, layout, x, w, top, bottom, cells, count);
    return;
  }
  draw_grid_columns(ctx, layout, x, w, top, bottom, cells, count);
}
#else
#define draw_grid draw_grid_columns
#endif

/** Today's secondary metrics, in the mask order. */
static int today_cells(MetricCell *cells, bool big CELLS_SKIP_ARG) {
  const Summary *summary = health_summary();
  int count = 0;
  char value[24];

  if (metric_on(METRIC_DISTANCE) && !CELLS_SKIP(METRIC_DISTANCE)) {
    format_distance(value, sizeof(value), (int)summary->distance_m, true);
    count = add_cell(cells, count, "Dist", value);
  }
  if (metric_on(METRIC_FLOORS) && !CELLS_SKIP(METRIC_FLOORS)) {
    count = add_num_cell(cells, count, "Floors", summary->floors);
  }
  if (metric_on(METRIC_ACTIVE_MINUTES) && !CELLS_SKIP(METRIC_ACTIVE_MINUTES)) {
    cell_minutes(value, sizeof(value), summary->active_minutes, big);
    count = add_cell(cells, count, "Active", value);
  }
  if (metric_on(METRIC_CALORIES) && !CELLS_SKIP(METRIC_CALORIES)) {
    // kcal as the label keeps the unit visible beside the number in the narrow two-column grid.
    count = add_num_cell(cells, count, "kcal", summary->calories);
  }
  if (metric_on(METRIC_ACTIVE_ZONE_MINUTES)) {
    if (!CELLS_SKIP(METRIC_ACTIVE_ZONE_MINUTES)) {
      cell_minutes(value, sizeof(value), summary->active_zone_minutes, big);
      count = add_cell(cells, count, "Zone", value);
    }
    const int16_t zones[3] = {summary->zone_fat_burn, summary->zone_cardio, summary->zone_peak};
    const char *names[3] = {"Fat", "Card", "Peak"};
    for (int i = 0; i < 3; i++) {
      cell_minutes(value, sizeof(value), zones[i], big);
      count = add_cell(cells, count, names[i], value);
    }
  }
  if (metric_on(METRIC_ACTIVE_HOURS) && !CELLS_SKIP(METRIC_ACTIVE_HOURS)) {
    if (summary->active_hours >= 0) {
      if (summary->active_hours_goal > 0) {
        snprintf(value, sizeof(value), "%d/%dh", (int)summary->active_hours,
                 (int)summary->active_hours_goal);
      } else {
        snprintf(value, sizeof(value), "%dh", (int)summary->active_hours);
      }
    } else {
      snprintf(value, sizeof(value), "--");
    }
    count = add_cell(cells, count, "Hours", value);
  }
  return count;
}

/** Sleep's secondary metrics. The stages themselves are the bar, not a cell. */
static int sleep_cells(MetricCell *cells, bool big, bool awake_in_legend CELLS_SKIP_ARG) {
  const Summary *summary = health_summary();
  int count = 0;
#if CAP_LOOK
  bool skip_delta = skip == -2;
#else
  (void)awake_in_legend;
  bool skip_delta = false;
#endif
#if CAP_LOOK
  // Only suppress Awake when the stages legend actually drew it.
  if (!awake_in_legend && metric_on(METRIC_SLEEP_AWAKE) && !CELLS_SKIP(METRIC_SLEEP_AWAKE)) {
#else
  if (metric_on(METRIC_SLEEP_AWAKE)) {
#endif
    count = add_unit_cell(cells, count, "Awake", summary->sleep_awake, big ? " min" : "");
  }
  if (metric_on(METRIC_RESPIRATORY_RATE) && !CELLS_SKIP(METRIC_RESPIRATORY_RATE)) {
    count = add_tenths_cell(cells, count, "Resp", summary->respiratory_rate >= 0,
                            summary->respiratory_rate, "", false);
  }
  if (metric_on(METRIC_SPO2) && !CELLS_SKIP(METRIC_SPO2)) {
    count = add_tenths_cell(cells, count, "O2", summary->spo2 >= 0, summary->spo2, "%", false);
  }
  if (metric_on(METRIC_SKIN_TEMP)) {
    int temp = summary->skin_temp;
    const char *suffix = imperial_units() ? "\xC2\xB0" "F" : "\xC2\xB0" "C";
    if (imperial_units()) {
      temp = temp >= 0 ? (temp * 9 + 2) / 5 + 320 : -((-temp * 9 + 2) / 5) + 320;
    }
    if (!CELLS_SKIP(METRIC_SKIN_TEMP)) {
      count = add_tenths_cell(cells, count, "Skin", summary->skin_temp != -1, temp, suffix, false);
    }
    int delta = summary->skin_temp_delta;
    if (imperial_units()) {
      delta = delta >= 0 ? (delta * 9 + 2) / 5 : -((-delta * 9 + 2) / 5);
    }
    if (!skip_delta) {
      count = add_tenths_cell(cells, count, "Diff", summary->skin_temp_delta != INT16_MIN, delta,
                              suffix, true);
    }
  }
  return count;
}

/** Heart's secondary metrics: resting rate moved here from its own row. */
static PAGE_DRAW_NOINLINE int heart_cells(MetricCell *cells, bool big CELLS_SKIP_ARG) {
  const Summary *summary = health_summary();
  int count = 0;
  if (metric_on(METRIC_RESTING_HEART_RATE) && !CELLS_SKIP(METRIC_RESTING_HEART_RATE)) {
    count = add_num_cell(cells, count, "Rest", summary->resting_heart_rate);
  }
  if (metric_on(METRIC_HRV) && !CELLS_SKIP(METRIC_HRV)) {
    count = add_unit_cell(cells, count, "HRV", summary->hrv, big ? " ms" : "");
  }
  return count;
}

/** Body's secondary metrics: weight and VO2 max moved here from Heart. */
static PAGE_DRAW_NOINLINE int body_cells(MetricCell *cells, bool big CELLS_SKIP_ARG) {
  const Summary *summary = health_summary();
  int count = 0;
  char value[24];
  if (metric_on(METRIC_WEIGHT) && !CELLS_SKIP(METRIC_WEIGHT)) {
    format_weight(value, sizeof(value), (int)summary->weight_g, true);
    count = add_cell(cells, count, "Wt", value);
  }
  if (metric_on(METRIC_VO2_MAX) && !CELLS_SKIP(METRIC_VO2_MAX)) {
    count = add_tenths_cell(cells, count, "VO2", summary->vo2_max >= 0, summary->vo2_max, "",
                            false);
  }
  return count;
}

/** Icon types for an overview row: none, footprint, moon, heart, barbell, clock, or stairs. */
typedef void (*IconFn)(GContext *ctx, GPoint origin, int size, GColor colour, GColor background);
#define ROW_ICON_NONE 0
#define ROW_ICON_STEPS 1
#define ROW_ICON_SLEEP 2
#define ROW_ICON_HEART 3
#define ROW_ICON_ACTIVE 4
#define ROW_ICON_CLOCK 5
#define ROW_ICON_FLOORS 6

/** One overview row: muted label left, value right, shrunk a step before anything is dropped. */
static int overview_row(GContext *ctx, Layout layout, int x, int w, int y, const char *label,
                        const char *value, const char *compact, int icon, int row_h) {
  // Names lead with the page icon so the rows read at a glance, not as a table of numbers.
  int icon_size = 16;
  int icon_gap = icon == ROW_ICON_NONE ? 0 : icon_size + 4;
  if (icon_gap) {
    static const IconFn icons[] = {icons_draw_steps, icons_draw_sleep, icons_draw_heart,
                                   icons_draw_active, icons_draw_clock, icons_draw_floors};
    icons[icon - 1](ctx, GPoint(x, y + (row_h - icon_size) / 2), icon_size, s_muted,
                    s_background);
  }
  x += icon_gap;
  w -= icon_gap;
  GRect measure = GRect(0, 0, 2000, row_h);
  // A short row cannot hold the large font, so the row height picks the type size.
  GFont label_font = row_h >= 24 ? small_font(layout.big) : fonts_get_system_font(FONT_KEY_GOTHIC_14);
#if CAP_LOOK
  if (s_text == 3 && row_h < 30) {
    label_font = fonts_get_system_font(row_h >= 22 ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14);
  }
#endif
  GFont value_font = body_font(layout.big, layout.tight);
#if !PBL_PLATFORM_APLITE
  if (row_h < 20) {
    value_font = fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
  } else if (row_h < 26) {
    value_font = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
  }
#if CAP_LOOK
  else if (s_text == 3 && row_h < 32) {
    value_font = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  }
#endif
#endif
  GSize name = graphics_text_layout_get_content_size(
      label, label_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft);
  GSize number = graphics_text_layout_get_content_size(
      value, value_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentRight);
  // Drop the secondary half of a value before the label, which carries the meaning.
  // Aplite keeps the full value and drops the label instead (the size guards below stay out too).
#if !PBL_PLATFORM_APLITE
  if (name.w + number.w + 8 > w && compact) {
    value = compact;
    number = graphics_text_layout_get_content_size(
        value, value_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentRight);
  }
#endif
#if !PBL_PLATFORM_APLITE
#if CAP_LOOK
  if (name.w + number.w + 8 > w && s_text == 4) {
    value_font = fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
    number = graphics_text_layout_get_content_size(
        value, value_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentRight);
  }
#endif
  if (name.w + number.w + 8 > w) {
    value_font = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
    number = graphics_text_layout_get_content_size(
        value, value_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentRight);
  }
#if CAP_LOOK
  if (name.w + number.w + 8 > w && s_text == 4) {
    label_font = fonts_get_system_font(FONT_KEY_GOTHIC_24);
    name = graphics_text_layout_get_content_size(
        label, label_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft);
  }
#endif
  if (name.w + number.w + 8 > w) {
    label_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
    name = graphics_text_layout_get_content_size(
        label, label_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft);
  }
#endif
  if (name.w + number.w + 8 <= w) {
    graphics_context_set_text_color(ctx, s_muted);
    graphics_draw_text(ctx, label, label_font, GRect(x, y, w - number.w - 4, row_h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  }
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  char main_value[20];
  const char *unit = split_unit_suffix(value, main_value, sizeof(main_value));
  if (unit) {
    GFont unit_font = fonts_get_system_font(row_h >= 28 ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14);
    int unit_h = row_h >= 28 ? 18 : 14;
    GSize unit_size = graphics_text_layout_get_content_size(
        unit, unit_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentRight);
    int unit_y = y + number.h - unit_size.h;
    if (unit_y < y) unit_y = y;
    graphics_context_set_text_color(ctx, s_ink);
    graphics_draw_text(ctx, main_value, value_font,
                       GRect(x, y, w - unit_size.w - 2, row_h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
    graphics_context_set_text_color(ctx, s_muted);
    graphics_draw_text(ctx, unit, unit_font,
                       GRect(x, unit_y, w, unit_h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
    return y + row_h;
  }
#endif
  graphics_context_set_text_color(ctx, s_ink);
  graphics_draw_text(ctx, value, value_font, GRect(x, y, w, row_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  return y + row_h;
}

#if CAP_LOOK
/** Optional Overview rows only draw while their reading is enabled. */
static bool overview_row_metric_on(char letter) {
  switch (letter) {
    case 'C': return metric_on(METRIC_CALORIES);
    case 'Z': return metric_on(METRIC_ACTIVE_ZONE_MINUTES);
    case 'E': return metric_on(METRIC_EXERCISE_DAYS);
    case 'D': return metric_on(METRIC_DISTANCE);
    case 'O': return metric_on(METRIC_SPO2);
    case 'R': return metric_on(METRIC_RESPIRATORY_RATE);
    case 'T': return metric_on(METRIC_SKIN_TEMP);
    case 'M': return metric_on(METRIC_RESTING_HEART_RATE);
    case 'V': return metric_on(METRIC_HRV);
    case 'G': return metric_on(METRIC_WEIGHT);
    case 'Y': return metric_on(METRIC_VO2_MAX);
    default: return true;
  }
}

static int overview_day_count(int mask) {
  int days = 0;
  for (int i = 0; i < 7; i++) {
    if (mask & (1 << i)) days++;
  }
  return days;
}

static int overview_workout_minutes(void) {
  int total = 0;
  uint8_t count = workout_count();
  for (uint8_t i = 0; i < count; i++) {
    WorkoutSession session;
    if (workout_decode_record(workout_record(i), &session)) total += session.durationMin;
  }
  return total;
}
#endif

/** Overview letters that draw, in the configured order; optional rows follow their metric bit. */
static int overview_rows_on(char *out) {
  const char *rows = health_summary()->overview_rows;
  int count = 0;
  for (int i = 0; rows[i] && count < OVERVIEW_ROWS_MAX; i++) {
    bool on = rows[i] == 'A'   ? metric_on(METRIC_ACTIVE_MINUTES)
              : rows[i] == 'U' ? metric_on(METRIC_ACTIVE_HOURS)
              : rows[i] == 'F' ? metric_on(METRIC_FLOORS)
                               : true;
#if CAP_LOOK
    if (on) on = overview_row_metric_on(rows[i]);
#endif
    if (on) out[count++] = rows[i];
  }
  // Steps is the page's own reading, so a set whose letters are all gated off still has a row.
  if (count == 0) out[count++] = 'S';
  return count;
}

/** Page one: the day so far, one row per detail page behind it. */
static PAGE_DRAW_NOINLINE void draw_overview(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) + inner.size.h / (layout.tight ? 22 : 14);
  // Keep clear of the page dots, which sit in the right gutter.
  if (show_dots()) w -= layout.big ? 14 : 10;
  UI_DRAW_BUF char value[32];
  UI_DRAW_BUF char compact[24];
#if CAP_LOOK
  UI_DRAW_BUF char number[16];
#endif

  UI_DRAW_BUF char rows[OVERVIEW_ROWS_MAX];
  int want = overview_rows_on(rows);
#if CAP_LOOK
  if (s_text == 4 && want > 3) want = 3;
#endif
  bool have_bar = summary->step_goal > 0 && summary->steps >= 0;
#if defined(PBL_PLATFORM_APLITE)
  have_bar = false;  // The bar compiles out on Aplite, so no space is reserved for it.
#else
  // The bar hangs off the Steps row, so only reserve its space when that row is on.
  bool have_steps_row = false;
  for (int i = 0; i < want; i++) have_steps_row = have_steps_row || rows[i] == 'S';
  have_bar = have_bar && have_steps_row;
#if CAP_LOOK
  if (s_text == 4) have_bar = false;
#endif
#endif
  int bar_h = layout.big ? 6 : (layout.inner.size.h < 140 ? 3 : 4);
  int bar_gap = layout.big ? 8 : 4;
  // Compact text needs a 20 px row, so every fit test uses the same floor the row itself
  // needs. A fixed 16 let the rows run past the footer.
#if CAP_LOOK
  int row_min = s_text == 0 ? 20 : s_text == 4 ? 38 : s_text == 3 ? 28 : 14;
#else
  int row_min = 14;  // Aplite text size is fixed regular.
#endif

  // Rows share what the footer and the bar leave, so a sixth row cannot push the footer off.
  UI_DRAW_BUF char footer_probe[48];
  int footer_lines = footer_line_text(layout, footer_probe, sizeof(footer_probe)) ? 1 : 2;
  int bottom = inner.origin.y + inner.size.h - footer_line_h(layout) * footer_lines;
  int available = bottom - y;
  if (available < 1) {
    draw_footer(ctx, layout, true, footer_lines == 1 ? footer_probe : NULL);
    return;
  }
  int reserve = have_bar ? bar_h + bar_gap : 0;
  // Large text on a short screen: give up the bar, then whole rows from the end, before
  // squashing every row past its minimum.
  if (have_bar && available - reserve < want * row_min) {
    have_bar = false;
    reserve = 0;
  }
  int room = available - reserve;
  int fits = room / row_min;
  if (want > fits) want = fits;
  if (want <= 0) {
    // Not even one full row fits. A single clipped Steps row beats a blank page, and its box
    // is exactly the room that is left, so it stops at the footer.
    rows[0] = 'S';
    want = 1;
  }
  int row_h = room / want;
  int row_cap = layout.big ? 30 : (layout.inner.size.h < 140 ? 20 : 22);
#if CAP_LOOK
  if (s_text == 0) row_cap = layout.big ? 24 : 20;
  if (s_text == 2) row_cap = layout.big ? 34 : 28;
  if (s_text == 3) row_cap = layout.big ? 38 : 32;
  if (s_text == 4) row_cap = layout.big ? 44 : 38;
#endif
  if (row_h > row_cap) row_h = row_cap;

  for (int i = 0; i < want; i++) {
    switch (rows[i]) {
      case 'S': {
        UI_DRAW_BUF char steps[16];
        if (summary->steps >= 0) {
          format_number(steps, sizeof(steps), summary->steps, summary->steps >= 10000);
        } else {
          snprintf(steps, sizeof(steps), "--");
        }
        UI_DRAW_BUF char goal[16]; goal[0] = '\0';
        if (summary->step_goal > 0) {
          format_number(goal, sizeof(goal), summary->step_goal, summary->step_goal >= 10000);
        }
        join2(value, sizeof(value), steps, " / ", goal);
        snprintf(compact, sizeof(compact), "%s", steps);
#if !PBL_PLATFORM_APLITE
        if (metric_on(METRIC_DISTANCE) && summary->distance_m >= 0) {
          UI_DRAW_BUF char distance[16];
          // The unit stays even on small screens: "8234 · 3.2" does not say the unit.
          format_distance(distance, sizeof(distance), (int)summary->distance_m, true);
          if (goal[0]) {
            UI_DRAW_BUF char joined[40];
            join2(joined, sizeof(joined), steps, " / ", goal);
            join2(value, sizeof(value), joined, " \xC2\xB7 ", distance);
          } else {
            snprintf(value, sizeof(value), "%s", steps);
          }
        }
#endif
        y = overview_row(ctx, layout, x, w, y, "Steps", value, compact, ROW_ICON_STEPS, row_h);
#if !PBL_PLATFORM_APLITE
        if (have_bar) {
          draw_progress(ctx, GRect(x, y + 2, w, bar_h),
                        (int)(summary->steps * 100 / summary->step_goal));
          y += bar_h + bar_gap;
        }
#endif
        break;
      }
      case 'L': {
        UI_DRAW_BUF char sleep[16];
        if (summary->sleep_minutes >= 0) {
          format_duration(sleep, sizeof(sleep), summary->sleep_minutes);
        } else {
          snprintf(sleep, sizeof(sleep), "--");
        }
        UI_DRAW_BUF char efficiency[8]; efficiency[0] = '\0';
        if (summary->sleep_efficiency >= 0) {
          snprintf(efficiency, sizeof(efficiency), "%d%%", summary->sleep_efficiency);
        }
        join2(value, sizeof(value), sleep, " \xC2\xB7 ", efficiency);
        y = overview_row(ctx, layout, x, w, y, "Sleep", value, sleep, ROW_ICON_SLEEP, row_h);
        break;
      }
      case 'H': {
        UI_DRAW_BUF char heart[16];
        UI_DRAW_BUF char resting[16]; resting[0] = '\0';
        if (summary->latest_heart_rate > 0) {
          snprintf(heart, sizeof(heart), "%d bpm", summary->latest_heart_rate);
          if (summary->resting_heart_rate > 0) {
            snprintf(resting, sizeof(resting), "%d rest", summary->resting_heart_rate);
          }
        } else {
          snprintf(heart, sizeof(heart), "--");
        }
        join2(value, sizeof(value), heart, " \xC2\xB7 ", resting);
        y = overview_row(ctx, layout, x, w, y, "Heart", value, heart, ROW_ICON_HEART, row_h);
        break;
      }
      case 'A': {
        // Plain active minutes read without a glossary; the zone split lives on Today.
        cell_minutes(value, sizeof(value), summary->active_minutes, layout.big);
        y = overview_row(ctx, layout, x, w, y, "Active min", value, value, ROW_ICON_ACTIVE, row_h);
        break;
      }
      case 'U': {
        UI_DRAW_BUF char hours[8];
        UI_DRAW_BUF char goal[8]; goal[0] = '\0';
        if (summary->active_hours >= 0) {
          snprintf(hours, sizeof(hours), "%d", (int)summary->active_hours);
          if (summary->active_hours_goal > 0) {
            snprintf(goal, sizeof(goal), "%d", (int)summary->active_hours_goal);
          }
        } else {
          snprintf(hours, sizeof(hours), "--");
        }
        join2(value, sizeof(value), hours, " / ", goal);
        join2(compact, sizeof(compact), hours, "/", goal);
        y = overview_row(ctx, layout, x, w, y, "Active hrs", value, compact, ROW_ICON_CLOCK,
                         row_h);
        break;
      }
#if CAP_LOOK
      case 'C': {
        UI_DRAW_BUF char cal[16];
        if (summary->calories >= 0) {
          format_number(cal, sizeof(cal), summary->calories, summary->calories >= 1000);
          snprintf(value, sizeof(value), "%s kcal", cal);
          snprintf(compact, sizeof(compact), "%s", cal);
        } else {
          snprintf(value, sizeof(value), "--");
          snprintf(compact, sizeof(compact), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "Calories", value, compact, ROW_ICON_ACTIVE, row_h);
        break;
      }
      case 'Z': {
        cell_minutes(value, sizeof(value), summary->active_zone_minutes, layout.big);
        y = overview_row(ctx, layout, x, w, y, "Zone min", value, value, ROW_ICON_ACTIVE, row_h);
        break;
      }
      case 'E': {
        if (summary->exercise_days >= 0) {
          snprintf(value, sizeof(value), "%d/7", overview_day_count(summary->exercise_days));
        } else {
          snprintf(value, sizeof(value), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "Exercise", value, value, ROW_ICON_ACTIVE, row_h);
        break;
      }
      case 'W': {
        if (workout_count() == 0) {
          snprintf(value, sizeof(value), "--");
        } else {
          cell_minutes(value, sizeof(value), overview_workout_minutes(), layout.big);
        }
        y = overview_row(ctx, layout, x, w, y, "Workouts", value, value, ROW_ICON_ACTIVE, row_h);
        break;
      }
      case 'D': {
        if (summary->distance_m >= 0) {
          format_distance(value, sizeof(value), (int)summary->distance_m, true);
        } else {
          snprintf(value, sizeof(value), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "Distance", value, value, ROW_ICON_STEPS, row_h);
        break;
      }
      case 'O': {
        if (summary->spo2 >= 0) {
          format_tenths(number, sizeof(number), summary->spo2);
          snprintf(value, sizeof(value), "%s%%", number);
        } else {
          snprintf(value, sizeof(value), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "O2", value, value, ROW_ICON_SLEEP, row_h);
        break;
      }
      case 'R': {
        if (summary->respiratory_rate >= 0) {
          format_tenths(number, sizeof(number), summary->respiratory_rate);
          snprintf(value, sizeof(value), "%s/m", number);
        } else {
          snprintf(value, sizeof(value), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "Resp", value, value, ROW_ICON_SLEEP, row_h);
        break;
      }
      case 'T': {
        if (summary->skin_temp_delta != INT16_MIN) {
          int delta = summary->skin_temp_delta;
          bool imperial = imperial_units();
          const char *suffix = imperial ? "\xC2\xB0" "F" : "\xC2\xB0" "C";
          if (imperial) delta = delta >= 0 ? (delta * 9 + 2) / 5 : -((-delta * 9 + 2) / 5);
          format_tenths(number, sizeof(number), delta);
          snprintf(value, sizeof(value), "%s%s%s", delta > 0 ? "+" : "", number, suffix);
        } else {
          snprintf(value, sizeof(value), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "Skin delta", value, value, ROW_ICON_SLEEP, row_h);
        break;
      }
      case 'M': {
        if (summary->resting_heart_rate > 0) {
          snprintf(value, sizeof(value), "%d bpm", summary->resting_heart_rate);
          snprintf(compact, sizeof(compact), "%d", summary->resting_heart_rate);
        } else {
          snprintf(value, sizeof(value), "--");
          snprintf(compact, sizeof(compact), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "Resting", value, compact, ROW_ICON_HEART, row_h);
        break;
      }
      case 'V': {
        if (summary->hrv >= 0) {
          snprintf(value, sizeof(value), "%d ms", summary->hrv);
          snprintf(compact, sizeof(compact), "%d", summary->hrv);
        } else {
          snprintf(value, sizeof(value), "--");
          snprintf(compact, sizeof(compact), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "HRV", value, compact, ROW_ICON_HEART, row_h);
        break;
      }
      case 'G': {
        if (summary->weight_g >= 0) {
          format_weight(value, sizeof(value), (int)summary->weight_g, true);
        } else {
          snprintf(value, sizeof(value), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "Weight", value, value, ROW_ICON_NONE, row_h);
        break;
      }
      case 'Y': {
        if (summary->vo2_max >= 0) {
          format_tenths(value, sizeof(value), summary->vo2_max);
        } else {
          snprintf(value, sizeof(value), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "VO2", value, value, ROW_ICON_HEART, row_h);
        break;
      }
      case 'B': {
        if (summary->battery_level >= 0) {
          snprintf(value, sizeof(value), "%d%%", (int)summary->battery_level);
        } else {
          snprintf(value, sizeof(value), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "Tracker", value, value, ROW_ICON_NONE, row_h);
        break;
      }
#endif
      default: {
        // Floors uses the stairs glyph.
        UI_DRAW_BUF char floors[8];
        if (summary->floors >= 0) {
          snprintf(floors, sizeof(floors), "%d", summary->floors);
        } else {
          snprintf(floors, sizeof(floors), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "Floors", floors, floors, ROW_ICON_FLOORS, row_h);
        break;
      }
    }
  }

  draw_footer(ctx, layout, true, footer_lines == 1 ? footer_probe : NULL);
}

#define HR_SERIES_HOURS 24
#define HR_LABEL_H 14

/** Today's hourly average bpm as a line; returns the height it used, 0 when it drew nothing. */
static PAGE_DRAW_NOINLINE int draw_heart_graph(GContext *ctx, GRect box) {
  const Summary *summary = health_summary();
  // The curve belongs to the day it was accepted on. An older day would draw yesterday's line
  // under today's hour labels, so the bytes stay stored for the phone but are not drawn.
  if (summary->series_day != storage_day_index(time(NULL))) return 0;
  int low = 0;
  int high = 0;
  bool any = false;
  for (int i = 0; i < HR_SERIES_HOURS; i++) {
    int bpm = summary->heart_series[i];
    if (bpm <= 0) continue;
    if (!any || bpm < low) low = bpm;
    if (bpm > high) high = bpm;
    any = true;
  }
  // The hour labels belong to the graph, so a box too short for them draws nothing and the
  // grid gets its rows back.
  int plot_h = box.size.h - HR_LABEL_H;
  if (!any || plot_h < 10) return 0;

  // A little padding keeps a flat day from sitting on the top or bottom edge.
  int lo = low - 4;
  int hi = high + 4;
  if (hi - lo < 10) hi = lo + 10;
  // The printed low never goes below zero: a heart rate cannot, and "-3" would be a lie.
  if (lo < 0) lo = 0;

  // Axis labels: bpm in a left gutter, hours under the baseline. Without them the line has no
  // scale, so the plot gives up the space rather than the labels. The gutter is sized for the
  // padded labels that are actually printed, so padding cannot clip a three-digit bpm.
  int gutter = hi >= 100 ? 24 : 18;
  GRect plot = GRect(box.origin.x + gutter, box.origin.y, box.size.w - gutter, plot_h);
  if (plot.size.w < 40) return 0;
  int pad = 2;
  int span = plot.size.h - pad * 2;
  if (span < 6) return 0;
  int steps = HR_SERIES_HOURS - 1;

  graphics_context_set_fill_color(ctx, s_muted);
  graphics_fill_rect(ctx, GRect(plot.origin.x, plot.origin.y + plot.size.h - 1, plot.size.w, 1),
                     0, GCornerNone);

  GFont label = fonts_get_system_font(FONT_KEY_GOTHIC_14);
  char text[8];
  graphics_context_set_text_color(ctx, s_muted);
  // Both bpm labels fit only in a plot two label rows tall; below that they would stack on
  // each other, and the top one would reach into the line above.
  if (plot.size.h >= HR_LABEL_H * 2) {
    snprintf(text, sizeof(text), "%d", hi);
    graphics_draw_text(ctx, text, label,
                       GRect(box.origin.x, plot.origin.y, gutter - 2, HR_LABEL_H),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
    snprintf(text, sizeof(text), "%d", lo);
    graphics_draw_text(ctx, text, label,
                       GRect(box.origin.x, plot.origin.y + plot.size.h - HR_LABEL_H, gutter - 2,
                             HR_LABEL_H),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  }
  int label_y = plot.origin.y + plot.size.h;
  graphics_draw_text(ctx, "00", label, GRect(plot.origin.x, label_y, 20, HR_LABEL_H),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  graphics_draw_text(ctx, "12", label,
                     GRect(plot.origin.x + plot.size.w / 2 - 10, label_y, 20, HR_LABEL_H),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  graphics_draw_text(ctx, "23", label,
                     GRect(plot.origin.x + plot.size.w - 20, label_y, 20, HR_LABEL_H),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);

#if defined(PBL_PLATFORM_APLITE)
  graphics_context_set_stroke_color(ctx, accent_reading());
  graphics_context_set_stroke_width(ctx, 1);
  GPoint previous = GPointZero;
  bool have_previous = false;
  for (int i = 0; i < HR_SERIES_HOURS; i++) {
    int bpm = summary->heart_series[i];
    if (bpm <= 0) {
      have_previous = false;
      continue;
    }
    GPoint point;
    point.x = plot.origin.x + i * (plot.size.w - 1) / steps;
    point.y = plot.origin.y + pad + (hi - bpm) * span / (hi - lo);
    if (have_previous) {
      graphics_draw_line(ctx, previous, point);
    } else {
      graphics_fill_circle(ctx, point, 1);
    }
    previous = point;
    have_previous = true;
  }
#else
  GPoint previous = GPointZero;
  bool have_previous = false;
  for (int i = 0; i < HR_SERIES_HOURS; i++) {
    int bpm = summary->heart_series[i];
    if (bpm <= 0) {
      have_previous = false;
      continue;
    }
    GPoint point;
    point.x = plot.origin.x + i * (plot.size.w - 1) / steps;
    point.y = plot.origin.y + pad + (hi - bpm) * span / (hi - lo);
#if defined(PBL_COLOR)
    if (have_previous && !ui_high_contrast()) {
      int top = previous.y < point.y ? previous.y : point.y;
      graphics_context_set_fill_color(ctx, theme_is_light() ? GColorLightGray : GColorDarkGray);
      graphics_fill_rect(ctx, GRect(previous.x, top, point.x - previous.x + 1,
                                    plot.origin.y + plot.size.h - 1 - top), 0, GCornerNone);
    }
#endif
    previous = point;
    have_previous = true;
  }
  graphics_context_set_stroke_color(ctx, accent_reading());
  graphics_context_set_fill_color(ctx, accent_reading());
  graphics_context_set_stroke_width(ctx, ui_high_contrast() ? 3 : 2);
  previous = GPointZero;
  have_previous = false;
  GPoint last_point = GPointZero;
  bool have_last = false;
  for (int i = 0; i < HR_SERIES_HOURS; i++) {
    int bpm = summary->heart_series[i];
    if (bpm <= 0) {
      have_previous = false;
      continue;
    }
    GPoint point;
    point.x = plot.origin.x + i * (plot.size.w - 1) / steps;
    point.y = plot.origin.y + pad + (hi - bpm) * span / (hi - lo);
    if (have_previous) {
      graphics_draw_line(ctx, previous, point);
    } else {
      graphics_fill_circle(ctx, point, 1);
    }
    previous = point;
    have_previous = true;
    last_point = point;
    have_last = true;
  }
  if (have_last) graphics_fill_circle(ctx, last_point, 2);
#endif
  return plot.size.h + HR_LABEL_H;
}

static PAGE_DRAW_NOINLINE void draw_today(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) +
          (layout.big ? 0 : inner.size.h / (layout.tight ? 24 : 16));
#if CAP_LOOK
  int choice = today_headline();
  if (choice != 0) {
    int skip = today_stat_metric(choice);
    UI_DRAW_BUF char label[24];
    UI_DRAW_BUF char value[24];
    if (choice == 1) {
      snprintf(label, sizeof(label), "Distance");
      if (summary->distance_m >= 0) format_distance(value, sizeof(value), (int)summary->distance_m, true);
      else snprintf(value, sizeof(value), "--");
    } else if (choice == 2) {
      snprintf(label, sizeof(label), "Floors");
      if (summary->floors >= 0) snprintf(value, sizeof(value), "%d", summary->floors);
      else snprintf(value, sizeof(value), "--");
    } else if (choice == 3) {
      snprintf(label, sizeof(label), "Active minutes");
      cell_minutes(value, sizeof(value), summary->active_minutes, true);
    } else if (choice == 4) {
      snprintf(label, sizeof(label), "Total calories");
      if (summary->calories >= 0) snprintf(value, sizeof(value), "%d", summary->calories);
      else snprintf(value, sizeof(value), "--");
    } else if (choice == 5) {
      snprintf(label, sizeof(label), "Active zone");
      cell_minutes(value, sizeof(value), summary->active_zone_minutes, true);
    } else {
      snprintf(label, sizeof(label), "Active hours");
      if (summary->active_hours >= 0) {
        if (summary->active_hours_goal > 0) {
          snprintf(value, sizeof(value), "%d/%d", (int)summary->active_hours,
                   (int)summary->active_hours_goal);
        } else {
          snprintf(value, sizeof(value), "%d", (int)summary->active_hours);
        }
      } else {
        snprintf(value, sizeof(value), "--");
      }
    }
    UI_DRAW_BUF char footer_probe[64];
    int footer_lines = footer_line_text(layout, footer_probe, sizeof(footer_probe)) ? 1 : 2;
    int bottom = inner.origin.y + inner.size.h - footer_line_h(layout) * footer_lines;
    MetricCell *branch_cells = s_cells();
    int branch_count = today_cells(branch_cells, layout.big CELLS_SKIP_CALL(skip));
    y = draw_labeled_hero(ctx, layout, x, y, w, label, value,
                          bottom - huge_grid_reserve(layout, branch_count));
    draw_grid(ctx, layout, x, w, y, bottom, branch_cells, branch_count);
    draw_footer(ctx, layout, true, footer_lines == 1 ? footer_probe : NULL);
    return;
  }
#endif
  int goal_h = layout.line_small;
  int bar_h = layout.big ? 8 : (layout.tight ? 4 : 6);
  bool have_goal = summary->step_goal > 0 && summary->steps >= 0;

  UI_DRAW_BUF char number[16];
  int digits = 0;
  if (summary->steps >= 0) {
    digits = format_number(number, sizeof(number), summary->steps, summary->steps >= 10000);
  } else {
    snprintf(number, sizeof(number), "--");
  }
  Figure steps = number_figure(digits, layout.big);
  // The footprint keeps its space: it tucks against the figure, or the figure centres in what
  // is left when a wide font needs the room.
  int icon_h = layout.big ? 32 : 16;
  int icon_w = layout.big ? 28 : 14;
  int icon_gap = layout.big ? 6 : 4;
#if CAP_LOOK
  int steps_w = w - icon_w - icon_gap - 2;
  if (measure_text(number, steps.font, steps.height).w > steps_w) {
    steps = (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD), 34};
    if (measure_text(number, steps.font, steps.height).w > steps_w) {
      steps = (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD), 30};
      if (measure_text(number, steps.font, steps.height).w > steps_w) {
        steps = (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD), 24};
      }
    }
  }
#endif
  GPoint icon_at;
  GRect steps_box = figure_layout(number, steps, GRect(x, y, w, steps.height), icon_w, icon_h,
                                  icon_gap, &icon_at);
  icons_draw_steps(ctx, icon_at, icon_h, s_muted, s_background);
  text_box(ctx, number, steps.font, steps_box, s_ink);
  y += steps.height;

  UI_DRAW_BUF char goal[32];
#if CAP_LOOK
  if (summary->step_goal > 0 && summary->steps >= 0) {
    if (summary->steps >= summary->step_goal) {
      snprintf(goal, sizeof(goal), "Goal hit");
    } else {
      UI_DRAW_BUF char remaining[16];
      int left = summary->step_goal - summary->steps;
      format_number(remaining, sizeof(remaining), left, left >= 10000);
      snprintf(goal, sizeof(goal), "%s to go", remaining);
    }
  } else if (summary->step_goal > 0) {
    UI_DRAW_BUF char goal_number[16];
    format_number(goal_number, sizeof(goal_number), summary->step_goal, summary->step_goal >= 10000);
    snprintf(goal, sizeof(goal), "of %s steps", goal_number);
  } else {
    snprintf(goal, sizeof(goal), "goal unknown");
  }
#else
  if (summary->step_goal > 0) {
    UI_DRAW_BUF char goal_number[16];
    format_number(goal_number, sizeof(goal_number), summary->step_goal, summary->step_goal >= 10000);
    snprintf(goal, sizeof(goal), "of %s steps", goal_number);
  } else {
    snprintf(goal, sizeof(goal), "goal unknown");
  }
#endif

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  UI_DRAW_BUF uint16_t week_steps[7];
  bool has_week = false;
  for (int wi = 0; wi < 7; wi++) {
    uint16_t active_minutes = 0;
    uint8_t avg_hr = 0;
    week_steps[wi] = 0;
    if (workout_forecast_row((uint8_t)wi, &week_steps[wi], &active_minutes, &avg_hr) &&
        week_steps[wi] > 0) {
      has_week = true;
    }
  }
#endif

  MetricCell *cells = s_cells();
  int count = today_cells(cells, layout.big CELLS_SKIP_CALL(-1));

  // Status plus the Updated line stay reserved, so the grid never reaches them. The compact
  // footer normally collapses them onto one line, including on 180x180.
  UI_DRAW_BUF char footer_probe[64];
  int footer_lines = footer_line_text(layout, footer_probe, sizeof(footer_probe)) ? 1 : 2;
  int bottom = inner.origin.y + inner.size.h - footer_line_h(layout) * footer_lines;

  // Prefer the week bars over the progress bar when space is tight, and drop the goal line
  // last, before letting the grid hide a stat behind +N.
  bool show_bar = have_goal && !(CAP_LOOK && s_text == 4);
#if defined(PBL_PLATFORM_APLITE)
  show_bar = false;
#endif
  int grid_top = y + goal_h + (show_bar ? bar_h + (layout.big ? 4 : 6) : 0);
  int need_rows = grid_need_rows(count);
#if CAP_LOOK
  const int row_min = s_text == 4 ? huge_grid_row(layout) : s_text == 3 ? 28 : 16;
#else
  const int row_min = 16;
#endif
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  int mini_h = layout.big ? 12 : 10;
  int mini_gap = 2;
  bool show_week = has_week && !(CAP_LOOK && s_text == 4);
  int bar_gap = layout.big ? 4 : 6;
  int top_both = y + goal_h + bar_h + bar_gap + mini_h + mini_gap;
  int top_week = y + goal_h + mini_h + mini_gap;
  int top_bar = y + goal_h + bar_h + bar_gap;
  if (show_week && show_bar) {
    if (bottom - top_both >= need_rows * row_min) {
      grid_top = top_both;
    } else if (bottom - top_week >= need_rows * row_min) {
      show_bar = false;
      grid_top = top_week;
    } else if (bottom - top_bar >= need_rows * row_min) {
      show_week = false;
      grid_top = top_bar;
    } else {
      show_week = false;
      show_bar = false;
      grid_top = y + goal_h;
    }
  } else if (show_week) {
    if (bottom - top_week >= need_rows * row_min) {
      grid_top = top_week;
    } else {
      show_week = false;
      grid_top = y + goal_h;
    }
  } else if (show_bar) {
    if (bottom - top_bar >= need_rows * row_min) {
      grid_top = top_bar;
    } else {
      show_bar = false;
      grid_top = y + goal_h;
    }
  } else {
    grid_top = y + goal_h;
  }
#else
  if (bottom - grid_top < need_rows * row_min) {
    show_bar = false;
    grid_top = y + goal_h;
  }
#endif
  bool show_goal = true;
  if (bottom - grid_top < need_rows * row_min) {
    show_goal = false;
#if !defined(PBL_PLATFORM_APLITE)
    show_week = false;
#endif
    show_bar = false;
    grid_top = y;
  }

  if (show_goal) {
#if CAP_LOOK
    int text_w = w - (show_dots() ? (layout.big ? 14 : 10) : 0);
    text_box(ctx, goal, ui_fit_small_font(goal, layout.big, text_w, goal_h),
             GRect(x, y, text_w, goal_h), s_muted);
#else
    text_box(ctx, goal, small_font(layout.big), GRect(x, y, w, goal_h), s_muted);
#endif
  }
  if (show_bar) {
    int percent = (int)(summary->steps * 100 / summary->step_goal);
    if (percent > 100) percent = 100;
    if (percent < 0) percent = 0;
#if !PBL_PLATFORM_APLITE
    draw_progress(ctx, GRect(x + w / 6, y + goal_h + 2, w - w / 3, bar_h), percent);
#endif
  }
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  if (show_week) {
    int week_y = y + goal_h + (show_bar ? bar_h + (layout.big ? 4 : 6) : 0);
    draw_week_bars(ctx, x, w, week_y, mini_h, week_steps);
  }
#endif

  draw_grid(ctx, layout, x, w, grid_top, bottom, cells, count);

  draw_footer(ctx, layout, true, footer_lines == 1 ? footer_probe : NULL);
}
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
/** Alternating 1 px columns, so a hatch reads as "different" on a black-and-white screen. */
static void fill_hatch(GContext *ctx, GRect box) {
  graphics_context_set_fill_color(ctx, s_ink);
  for (int px = box.origin.x; px < box.origin.x + box.size.w; px += 2) {
    graphics_fill_rect(ctx, GRect(px, box.origin.y, 1, box.size.h), 0, GCornerNone);
  }
}
#endif

/** Proportional stage bar and its legend; returns the y it used up. */
static int draw_sleep_stages(GContext *ctx, Layout layout, int x, int w, int y, int bottom,
                             bool *awake_legended) {
#if defined(PBL_PLATFORM_APLITE)
  (void)awake_legended;
  const Summary *summary = health_summary();
  int stages[4];
  stages[0] = summary->sleep_light >= 0 ? summary->sleep_light : 0;
  stages[1] = summary->sleep_deep >= 0 ? summary->sleep_deep : 0;
  stages[2] = summary->sleep_rem >= 0 ? summary->sleep_rem : 0;
  stages[3] = summary->sleep_awake >= 0 ? summary->sleep_awake : 0;
  int total = stages[0] + stages[1] + stages[2] + stages[3];
  if (total <= 0) return y;

  int bar_h = layout.tight ? 5 : 6;
  if (y + bar_h > bottom) return y;
  GRect bar = GRect(x + w / 12, y + 1, w - w / 6, bar_h);
  graphics_context_set_stroke_color(ctx, s_ink);
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_rect(ctx, bar);

  int inner_x = bar.origin.x + 1;
  int inner_w = bar.size.w - 2;
  int used = 0;
  for (int i = 0; i < 4; i++) {
    int width = inner_w * stages[i] / total;
    GRect segment = GRect(inner_x + used, bar.origin.y + 1, width, bar.size.h - 2);
    used += width;
    if (width <= 0) continue;
    switch (i) {
      case 0:  // LIGHT: filled
        graphics_context_set_fill_color(ctx, s_ink);
        graphics_fill_rect(ctx, segment, 0, GCornerNone);
        break;
      case 1:  // DEEP: hatched (solid on Aplite, legend letters carry the label)
#if PBL_PLATFORM_APLITE
        graphics_context_set_fill_color(ctx, s_ink);
        graphics_fill_rect(ctx, segment, 0, GCornerNone);
#else
        fill_hatch(ctx, segment);
#endif
        break;
      case 2:  // REM: outlined
        graphics_draw_rect(ctx, segment);
        break;
      default:  // AWAKE: left empty
        break;
    }
  }
  y += bar_h + 2;

  // The legend yields to the grid and footer below it.
  if (y + layout.line_small > bottom) return y;
  char legend[48];
  int at = 0;
  legend[0] = '\0';
  const int stage_values[4] = {summary->sleep_light, summary->sleep_deep,
                                   summary->sleep_rem, summary->sleep_awake};
  const char stage_letters[4] = {'L', 'D', 'R', 'A'};
  for (int i = 0; i < 3 && at < (int)sizeof(legend); i++) {
    if (stage_values[i] >= 0) {
      char duration[16];
      format_duration(duration, sizeof(duration), stage_values[i]);
      at += snprintf(legend + at, sizeof(legend) - (size_t)at, "%c%s ", stage_letters[i],
                     duration);
    }
  }
  if (at > 0 && at < (int)sizeof(legend)) legend[at - 1] = '\0';
  if (legend[0]) text_box(ctx, legend, small_font(layout.big), GRect(x, y, w, layout.line_small),
                          s_muted);
  return y + layout.line_small;
#else
  const Summary *summary = health_summary();
  *awake_legended = false;
  int stages[4] = {
      summary->sleep_light >= 0 ? summary->sleep_light : 0,
      summary->sleep_deep >= 0 ? summary->sleep_deep : 0,
      summary->sleep_rem >= 0 ? summary->sleep_rem : 0,
      summary->sleep_awake >= 0 ? summary->sleep_awake : 0,
  };
  int total = stages[0] + stages[1] + stages[2] + stages[3];
  if (total <= 0) return y;
  int bar_h = layout.tight ? 5 : 6;
  if (y + bar_h > bottom) return y;
  GRect bar = GRect(x + w / 12, y + 1, w - w / 6, bar_h);
  graphics_context_set_stroke_color(ctx, s_ink);
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_round_rect(ctx, bar, bar_h / 2);
  int inner_x = bar.origin.x + 1;
  int inner_w = bar.size.w - 2;
  int used = 0;
  for (int i = 0; i < 4; i++) {
    int width = inner_w * stages[i] / total;
    GRect segment = GRect(inner_x + used, bar.origin.y + 1, width, bar.size.h - 2);
    used += width;
    if (width <= 0) continue;
#if defined(PBL_COLOR)
    if (!ui_high_contrast()) {
    GColor color = i == 0 ? GColorCeleste : i == 1 ? GColorVividCerulean
                  : i == 2 ? GColorLavenderIndigo : GColorOrange;
    if (i == 3) {
      graphics_context_set_stroke_color(ctx, color);
      graphics_draw_round_rect(ctx, segment, 1);
    } else {
      graphics_context_set_fill_color(ctx, color);
      graphics_fill_rect(ctx, segment, 1, GCornersAll);
    }
    } else
#endif
    {
    if (i == 0) {
      graphics_context_set_fill_color(ctx, s_ink);
      graphics_fill_rect(ctx, segment, 1, GCornersAll);
    } else if (i == 1) {
      fill_hatch(ctx, segment);
    } else if (i == 2) {
      graphics_context_set_stroke_color(ctx, s_ink);
      graphics_draw_round_rect(ctx, segment, 1);
    } else if (i == 3) {
      graphics_context_set_stroke_color(ctx, s_ink);
      graphics_draw_rect(ctx, GRect(segment.origin.x, segment.origin.y, segment.size.w, segment.size.h));
    }
    }
  }
  y += bar_h + 2;
  if (y + layout.line_small > bottom) return y;
  GFont legend_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
  const int stage_values[4] = {summary->sleep_light, summary->sleep_deep,
                               summary->sleep_rem, summary->sleep_awake};
  const char stage_letters[4] = {'L', 'D', 'R', 'A'};
  int dot = 5;
  int gap = 4;
  int legend_w = w - (show_dots() ? (layout.big ? 14 : 10) : 0);
  int item_x = x;
  for (int i = 0; i < 4; i++) {
    if (stage_values[i] < 0) continue;
    char duration[16];
    char item[20];
    format_duration(duration, sizeof(duration), stage_values[i]);
    snprintf(item, sizeof(item), "%c%s", stage_letters[i], duration);
    int tw = measure_text(item, legend_font, layout.line_small).w;
    int item_w = dot + 3 + tw;
    if (item_x > x && item_x + item_w > x + legend_w) {
      if (y + layout.line_small * 2 > bottom) break;
      y += layout.line_small;
      item_x = x;
    }
    GPoint center = GPoint(item_x + dot / 2, y + layout.line_small / 2);
#if defined(PBL_COLOR)
    if (!ui_high_contrast()) {
    GColor color = i == 0 ? GColorCeleste : i == 1 ? GColorVividCerulean
                  : i == 2 ? GColorLavenderIndigo : GColorOrange;
    if (i == 3) {
      graphics_context_set_stroke_color(ctx, color);
      graphics_draw_circle(ctx, center, dot / 2);
    } else {
      graphics_context_set_fill_color(ctx, color);
      graphics_fill_circle(ctx, center, dot / 2);
    }
    } else
#endif
    {
    if (i == 0) {
      graphics_context_set_fill_color(ctx, s_ink);
      graphics_fill_circle(ctx, center, dot / 2);
    } else if (i == 1) {
      graphics_context_set_fill_color(ctx, s_ink);
      graphics_fill_rect(ctx, GRect(center.x - 2, center.y - 2, 4, 4), 0, GCornerNone);
    } else if (i == 2) {
      graphics_context_set_stroke_color(ctx, s_ink);
      graphics_draw_circle(ctx, center, dot / 2);
    } else {
      graphics_context_set_stroke_color(ctx, s_ink);
      graphics_draw_rect(ctx, GRect(center.x - 2, center.y - 2, 4, 4));
    }
    }
    graphics_context_set_text_color(ctx, s_muted);
    graphics_draw_text(ctx, item, legend_font,
                       GRect(item_x + dot + 3, y, tw + 4, layout.line_small),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    if (i == 3) *awake_legended = true;
    item_x += item_w + gap;
  }
  return y + layout.line_small;
#endif
}

static PAGE_DRAW_NOINLINE void draw_sleep(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) +
          ((CAP_LOOK && s_text == 4) ? 0 : inner.size.h / 16);
  int bottom = inner.origin.y + inner.size.h - footer_line_h(layout);
  UI_DRAW_BUF char text[24];
#if CAP_LOOK
  UI_DRAW_BUF char label[24], value[24], dur_buf[16], sub[48], number[16];
  int text_w = w - (show_dots() ? (layout.big ? 14 : 10) : 0);
  int choice = sleep_headline();
  if (choice != 0) {
    int skip = choice >= 2 ? sleep_stat_metric(choice) : -1;
    if (choice == 6) skip = -2;  // Skip the delta cell instead of absolute skin temperature.
    if (summary->sleep_minutes >= 0) format_duration(dur_buf, sizeof(dur_buf), summary->sleep_minutes);
    else snprintf(dur_buf, sizeof(dur_buf), "--");
    if (choice == 1) {
      snprintf(label, sizeof(label), "Efficiency");
      if (summary->sleep_efficiency >= 0) snprintf(value, sizeof(value), "%d%%", summary->sleep_efficiency);
      else snprintf(value, sizeof(value), "--");
    } else if (choice == 2) {
      snprintf(label, sizeof(label), "Awake");
      if (summary->sleep_awake >= 0) snprintf(value, sizeof(value), "%d min", summary->sleep_awake);
      else snprintf(value, sizeof(value), "--");
    } else if (choice == 3) {
      snprintf(label, sizeof(label), "Respiratory rate");
      if (summary->respiratory_rate >= 0) format_tenths(value, sizeof(value), summary->respiratory_rate);
      else snprintf(value, sizeof(value), "--");
    } else if (choice == 4) {
      snprintf(label, sizeof(label), "Blood oxygen");
      if (summary->spo2 >= 0) {
        format_tenths(number, sizeof(number), summary->spo2);
        snprintf(value, sizeof(value), "%s%%", number);
      } else snprintf(value, sizeof(value), "--");
    } else if (choice == 5) {
      snprintf(label, sizeof(label), "Skin temperature");
      if (summary->skin_temp != -1) {
        int temp = summary->skin_temp;
        bool imperial = imperial_units();
        const char *suffix = imperial ? "\xC2\xB0" "F" : "\xC2\xB0" "C";
        if (imperial) temp = temp >= 0 ? (temp * 9 + 2) / 5 + 320 : -((-temp * 9 + 2) / 5) + 320;
        format_tenths(number, sizeof(number), temp);
        snprintf(value, sizeof(value), "%s%s", number, suffix);
      } else snprintf(value, sizeof(value), "--");
    } else {
      snprintf(label, sizeof(label), "Skin temp delta");
      if (summary->skin_temp_delta != INT16_MIN) {
        int delta = summary->skin_temp_delta;
        bool imperial = imperial_units();
        const char *suffix = imperial ? "\xC2\xB0" "F" : "\xC2\xB0" "C";
        if (imperial) delta = delta >= 0 ? (delta * 9 + 2) / 5 : -((-delta * 9 + 2) / 5);
        format_tenths(number, sizeof(number), delta);
        snprintf(value, sizeof(value), "%s%s%s", delta > 0 ? "+" : "", number, suffix);
      } else snprintf(value, sizeof(value), "--");
    }
    MetricCell *branch_cells = s_cells();
    int branch_count = 0;
    int row_reserve = 0;
    if (s_text == 4) {
      branch_count = sleep_cells(branch_cells, layout.big, false CELLS_SKIP_CALL(skip));
      row_reserve = huge_grid_reserve(layout, branch_count);
    }
    int hero_y =
        draw_labeled_hero(ctx, layout, x, y, w, label, value,
                          bottom - row_reserve - layout.line_small);
    if (hero_y == y) {
      hero_y = draw_labeled_hero(ctx, layout, x, y, w, label, value, bottom - row_reserve);
    }
    if (hero_y != y) y = hero_y;
    if (choice == 1) snprintf(sub, sizeof(sub), "%s sleep", dur_buf);
    else if (summary->sleep_efficiency >= 0)
      snprintf(sub, sizeof(sub), "%s \xC2\xB7 %d%%", dur_buf, summary->sleep_efficiency);
    else snprintf(sub, sizeof(sub), "%s", dur_buf);
    GFont sub_font = small_font(layout.big);
    if (measure_text(sub, sub_font, layout.line_small).w > text_w) {
      sub_font = fonts_get_system_font(FONT_KEY_GOTHIC_24);
    }
    if (measure_text(sub, sub_font, layout.line_small).w > text_w) {
      sub_font = fonts_get_system_font(FONT_KEY_GOTHIC_18);
    }
    if (measure_text(sub, sub_font, layout.line_small).w > text_w) {
      sub_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
    }
    if (measure_text(sub, sub_font, layout.line_small).w <= text_w &&
        y + layout.line_small + row_reserve <= bottom) {
      text_box(ctx, sub, sub_font, GRect(x, y, w, layout.line_small), s_muted);
      y += layout.line_small;
    }
    bool awake_legended = false;
    if (metric_on(METRIC_SLEEP_STAGES) && s_text != 4) {
      y = draw_sleep_stages(ctx, layout, x, w, y, bottom, &awake_legended);
    }
    if (s_text != 4) {
      branch_count = sleep_cells(branch_cells, layout.big, awake_legended CELLS_SKIP_CALL(skip));
    }
    draw_grid(ctx, layout, x, w, y, bottom, branch_cells, branch_count);
    draw_footer(ctx, layout, false, NULL);
    return;
  }
#endif
  // The moon icon and page dot identify this page; no label row, so big round screens keep
  // enough height for the metric grid.

  if (summary->sleep_minutes >= 0) {
    format_duration(text, sizeof(text), summary->sleep_minutes);
  } else {
    snprintf(text, sizeof(text), "--");
  }
  Figure duration = duration_figure(layout.big);
  int icon = layout.big ? 24 : 18;
  int icon_gap = layout.big ? 6 : 4;
  GPoint icon_at;
  GRect duration_box = figure_layout(text, duration, GRect(x, y, w, duration.height), icon, icon,
                                     icon_gap, &icon_at);
  icons_draw_sleep(ctx, icon_at, icon, s_muted, s_background);
  text_box(ctx, text, duration.font, duration_box, s_ink);
  y += duration.height;

#if CAP_LOOK
  MetricCell *cells = s_cells();
  int count = 0;
  if (s_text == 4) count = sleep_cells(cells, layout.big, false CELLS_SKIP_CALL(-1));
  int reserve = huge_grid_reserve(layout, count);
  int line_h = (s_text == 4 && layout.tight) ? 28 : layout.line_body;
  if (!reserve || y + line_h + reserve <= bottom) {
    if (summary->sleep_efficiency >= 0) {
      snprintf(text, sizeof(text), "Efficiency %d%%", summary->sleep_efficiency);
    } else {
      snprintf(text, sizeof(text), "Efficiency --");
    }
    text_box(ctx, text, ui_fit_body_font(text, layout.big, layout.tight, text_w, line_h),
             GRect(x, y, w, line_h), s_ink);
    y += line_h;
  }

  bool awake_legended = false;
  if (metric_on(METRIC_SLEEP_STAGES) && s_text != 4) {
    y = draw_sleep_stages(ctx, layout, x, w, y, bottom, &awake_legended);
  }
  if (s_text != 4) {
    count = sleep_cells(cells, layout.big, awake_legended CELLS_SKIP_CALL(-1));
  }

  draw_grid(ctx, layout, x, w, y, bottom, cells, count);
#else
  if (summary->sleep_efficiency >= 0) {
    snprintf(text, sizeof(text), "Efficiency %d%%", summary->sleep_efficiency);
  } else {
    snprintf(text, sizeof(text), "Efficiency --");
  }
  text_box(ctx, text, body_font(layout.big, layout.tight), GRect(x, y, w, layout.line_body), s_ink);
  y += layout.line_body;

  bool awake_legended = false;
  if (metric_on(METRIC_SLEEP_STAGES)) {
    y = draw_sleep_stages(ctx, layout, x, w, y, bottom, &awake_legended);
  }

  MetricCell *cells = s_cells();
  int count = sleep_cells(cells, layout.big, false CELLS_SKIP_CALL(-1));
  draw_grid(ctx, layout, x, w, y, bottom, cells, count);
#endif

  draw_footer(ctx, layout, false, NULL);
}

#if CAP_BATTERY

// ---------------------------------------------------------------- battery page

// The stored code is the index, so the words live in one table the page and its fallbacks share.
static const char *const BATTERY_WORDS[] = {"",     "High",  "Medium", "Low",
                                            "Empty", "Reconnect"};

static const char *battery_status_text(uint8_t status) {
  return BATTERY_WORDS[status <= BATTERY_STATUS_RECONNECT ? status : 0];
}

static PAGE_DRAW_NOINLINE void draw_battery(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
#if CAP_LOOK
  int text_w = w - (show_dots() ? (layout.big ? 14 : 10) : 0);
#endif
  int y = inner.origin.y + header_h(layout) + inner.size.h / 16;
  GFont small = small_font(layout.big);
  int level = summary->battery_level;
  char text[32];

  // This page carries its own status and sync lines, so only a real alert keeps a footer.
  // That is also what frees the line a round screen needs for the device name.
  bool alert = status_is_alert();
  if (alert) {
    int height = footer_line_h(layout);
    draw_status_alert(ctx, layout,
                      GRect(x, inner.origin.y + inner.size.h - height, w, height),
                      status_line_text(layout));
  }
  int bottom = inner.origin.y + inner.size.h - (alert ? footer_line_h(layout) : 0);

  int figure_h = (layout.big || s_text >= 3) ? 40 : 32;
  int body_h = layout.big ? 26 : 18;
  int gap = layout.big ? 10 : 6;
  bool show_sync = true;
  // Everything below the figure must land above the footer, so the tail is measured before
  // anything is drawn: drop the sync line, then close the gaps, before the name takes a line.
  int tail_h = figure_h + body_h + gap + layout.line_small * 2;
  if (bottom - y < tail_h) {
    show_sync = false;
    tail_h = figure_h + body_h + gap + layout.line_small;
  }
  if (summary->battery_name[0]) {
    // A short window (a touch watch subtracts its timeline peek) leaves the tail one line
    // short of the name, so close the gap fully before giving the name up.
    if (bottom - y - tail_h < layout.line_small && gap > 0) {
      gap = 0;
      tail_h = figure_h + body_h + gap + layout.line_small * (show_sync ? 2 : 1);
    }
    if (bottom - y - tail_h >= layout.line_small) {
#if CAP_LOOK
      GFont name_font = ui_fit_small_font(summary->battery_name, layout.big, text_w, layout.line_small);
#else
      GFont name_font = small;
#endif
      text_box(ctx, summary->battery_name, name_font,
               GRect(x, y, w, layout.line_small), s_muted);
      y += layout.line_small;
    }
  }

  if (level >= 0) {
    int digits = format_number(text, sizeof(text) - 1, level, false);
    text[digits] = '%';
    text[digits + 1] = '\0';
  } else {
    text[0] = '-';
    text[1] = '-';
    text[2] = '\0';
  }
  text_box(ctx, text, body_font(layout.big, layout.tight), GRect(x, y, w, figure_h), s_ink);
  y += figure_h;

  // Outline and terminal first, so the body reads as a battery even with no level.
  int body_w = layout.big ? 120 : 84;
  if (body_w > w - 6) body_w = w - 6;
  GRect body = GRect(x + (w - body_w - 3) / 2, y, body_w, body_h);
  graphics_context_set_stroke_color(ctx, s_ink);
#if CAP_LOOK
  graphics_context_set_stroke_width(ctx, ui_high_contrast() ? 2 : 1);
#else
  graphics_context_set_stroke_width(ctx, 1);
#endif
#if defined(PBL_PLATFORM_APLITE)
  graphics_draw_rect(ctx, body);
  graphics_context_set_fill_color(ctx, s_ink);
  graphics_fill_rect(ctx, GRect(body.origin.x + body_w, body.origin.y + body_h / 3, 3,
                                body_h / 3),
                     0, GCornerNone);
#else
  graphics_draw_round_rect(ctx, body, 4);
  graphics_context_set_fill_color(ctx, s_ink);
  graphics_fill_rect(ctx, GRect(body.origin.x + body_w - 2, body.origin.y + body_h / 4, 3,
                                body_h / 2),
                     1, GCornersAll);
#endif
  if (level > 0) {
    if (level > 100) level = 100;
    int filled = (body_w - 4) * level / 100;
#if defined(PBL_COLOR)
    // Colour watches grade the fill; a mono screen lets its length speak instead.
#if CAP_LOOK
    if (ui_high_contrast()) {
      graphics_context_set_fill_color(ctx, s_ink);
    } else {
      graphics_context_set_fill_color(
          ctx, level <= 20 ? GColorRed : level <= 50 ? GColorOrange : GColorGreen);
    }
#else
    graphics_context_set_fill_color(
        ctx, level <= 20 ? GColorRed : level <= 50 ? GColorOrange : GColorGreen);
#endif
#else
    graphics_context_set_fill_color(ctx, s_ink);
#endif
    if (filled > 0) {
#if defined(PBL_PLATFORM_APLITE)
      graphics_fill_rect(ctx, GRect(body.origin.x + 2, body.origin.y + 2, filled, body_h - 4), 0,
                         GCornerNone);
#else
      int radius = (body_h - 4) >= 6 ? 2 : 1;
      graphics_fill_rect(ctx, GRect(body.origin.x + 2, body.origin.y + 2, filled, body_h - 4),
                         radius, GCornersAll);
#endif
    }
  }
  y += body_h + gap;

  // Only the plugin's own word means the device has to be reconnected. A missing level alone
  // is just no data, and saying "Reconnect" there would send the user to a needless repair.
  if (summary->battery_status == BATTERY_STATUS_RECONNECT) {
    // Without the sync line there is only one row left, so shorten the hint rather than
    // clip it on a 180 or 260 round screen.
    const char *hint = show_sync ? "Reconnect for battery" : "Reconnect";
    int icon = layout.big ? 18 : 16;
    // The glyph needs its own room beside the words, or it would sit on top of them. Narrow
    // screens drop it and wrap the hint instead, which keeps every word readable.
    if (w - icon - 6 < 130) {
      text_wrapped(ctx, hint, small,
                   GRect(x, y, w, layout.line_small * (show_sync ? 2 : 1)), s_ink);
    } else {
      icons_draw_warning(ctx, GPoint(x + 2, y + (layout.line_small - icon) / 2), icon, s_ink,
                         s_background);
      text_box(ctx, hint, small, GRect(x + icon + 6, y, w - icon - 6, layout.line_small), s_ink);
    }
    return;
  }

  // A missing level has no word of its own, so the page says so rather than keeping a stale
  // High or Low beside a dash.
  const char *status =
      level < 0 ? "No battery data" : battery_status_text(summary->battery_status);
  if (!status[0]) {
    status = battery_status_text(level > 50   ? BATTERY_STATUS_HIGH
                                 : level > 20 ? BATTERY_STATUS_MEDIUM
                                 : level > 0  ? BATTERY_STATUS_LOW
                                              : BATTERY_STATUS_EMPTY);
  }
  if (y + layout.line_small > bottom) return;
#if CAP_LOOK
  GFont status_font = ui_fit_small_font(status, layout.big, text_w, layout.line_small);
#else
  GFont status_font = small;
#endif
  text_box(ctx, status, status_font, GRect(x, y, w, layout.line_small), s_ink);
  y += layout.line_small;
  if (y + layout.line_small > bottom) return;

  if (show_sync) {
    char sync[24];
    time_t when = (time_t)summary->battery_sync;
    struct tm *local = when > 0 ? localtime(&when) : NULL;
    if (!local) {
      snprintf(sync, sizeof(sync), "Not synced yet");
    } else {
      struct tm local_copy = *local;  // storage_day_index calls localtime too; keep our copy
      snprintf(sync, sizeof(sync), "Synced ");
      // An older day's hour alone would read as today, so only today gets the clock.
      if (storage_day_index(when) == storage_day_index(time(NULL))) {
        format_clock(sync + 7, sizeof(sync) - 7, when);
      } else {
        strftime(sync + 7, sizeof(sync) - 7, "%Y-%m-%d", &local_copy);
      }
    }
#if defined(PBL_PLATFORM_APLITE)
#if CAP_LOOK
    GFont sync_font = ui_fit_small_font(sync, layout.big, text_w, layout.line_small);
#else
    GFont sync_font = small;
#endif
    text_box(ctx, sync, sync_font, GRect(x, y, w, layout.line_small), s_muted);
#else
    int icon_size = layout.big ? 14 : 12;
    int icon_w = 14;
    int icon_h = 11;
    icons_draw_clock(ctx, GPoint(x, y + (layout.line_small - icon_h) / 2), icon_size, s_muted,
                     s_background);
    int sync_x = x + icon_w + 3;
#if CAP_LOOK
    GFont sync_font =
        ui_fit_small_font(sync, layout.big, text_w - icon_w - 3, layout.line_small);
#else
    GFont sync_font = small;
#endif
    text_box(ctx, sync, sync_font,
             GRect(sync_x, y, w - icon_w - 3, layout.line_small), s_muted);
#endif
  }
}

#endif

#if CAP_LOOK
static PAGE_DRAW_NOINLINE int draw_heart_custom(GContext *ctx, Layout layout, int x, int y, int w,
                                                int grid_bottom, int reserve, int text_w, int choice,
                                                const Summary *summary) {
  char *label = s_heart_label;
  char *value = s_heart_value;
  if (choice == 1) {
    snprintf(label, sizeof s_heart_label, "Resting HR");
    if (summary->resting_heart_rate >= 0) {
      snprintf(value, sizeof s_heart_value, "%d bpm", summary->resting_heart_rate);
    } else {
      snprintf(value, sizeof s_heart_value, "--");
    }
  } else if (choice == 2) {
    snprintf(label, sizeof s_heart_label, "HRV");
    if (summary->hrv >= 0) snprintf(value, sizeof s_heart_value, "%d ms", summary->hrv);
    else snprintf(value, sizeof s_heart_value, "--");
  } else if (choice == 3) {
    snprintf(label, sizeof s_heart_label, "Weight");
    if (summary->weight_g >= 0) format_weight(value, sizeof s_heart_value, (int)summary->weight_g, true);
    else snprintf(value, sizeof s_heart_value, "--");
  } else {
    snprintf(label, sizeof s_heart_label, "VO2 max");
    if (summary->vo2_max >= 0) {
      char *number = s_heart_number;
      format_tenths(number, sizeof s_heart_number, summary->vo2_max);
      snprintf(value, sizeof s_heart_value, "%s", number);
    } else {
      snprintf(value, sizeof s_heart_value, "--");
    }
  }
  y = draw_labeled_hero(ctx, layout, x, y, w, label, value, grid_bottom - reserve);
  if (y + layout.line_small + reserve <= grid_bottom) {
    char *updated = s_heart_updated;
    format_updated_ex(updated, sizeof s_heart_updated, false);
    GFont line_font = small_font(layout.big);
    const char *stamp = updated;
    char *tagged = s_heart_line;
    if (health_status() == HEALTH_STALE) {
      snprintf(tagged, sizeof s_heart_line, "%s \xC2\xB7 Stale", updated);
      if (measure_text(tagged, line_font, layout.line_small).w > text_w) {
        snprintf(tagged, sizeof s_heart_line, "%s \xC2\xB7 Stale", updated + 8);
      }
      stamp = tagged;
    }
    GFont stamp_font = ui_fit_small_font(stamp, layout.big, text_w, layout.line_small);
    text_box(ctx, stamp, stamp_font, GRect(x, y, w, layout.line_small), s_muted);
    y += layout.line_small;
  }
  return y;
}
#endif

static PAGE_DRAW_NOINLINE int draw_heart_reading(GContext *ctx, Layout layout, int x, int y, int w,
                                                 int grid_bottom, int reserve, int text_w,
                                                 const Summary *summary) {
#if CAP_LOOK
  char *number = s_heart_number;
  char *updated = s_heart_updated;
  char *tagged = s_heart_line;
  const size_t number_size = sizeof s_heart_number;
  const size_t updated_size = sizeof s_heart_updated;
  const size_t tagged_size = sizeof s_heart_line;
#else
  char number_buf[16];
  char updated_buf[32];
  char tagged_buf[48];
  char *number = number_buf;
  char *updated = updated_buf;
  char *tagged = tagged_buf;
  const size_t number_size = sizeof number_buf;
  const size_t updated_size = sizeof updated_buf;
  const size_t tagged_size = sizeof tagged_buf;
#endif

  if (summary->latest_heart_rate > 0) {
    format_number(number, number_size, summary->latest_heart_rate, false);
    Figure value = number_figure(3, layout.big);
    GFont unit_font = small_font(layout.big);
    int icon_base = layout.big ? 24 : 18;
#if CAP_HEARTBEAT
    int icon_grow = layout.big ? 6 : 5;
#endif
    int icon = icon_base;
#if CAP_HEARTBEAT
    icon += s_beat_big ? icon_grow : 0;
#endif
    // Layout reserves the full-grown icon width always; the pulse animates inside
    // that fixed slot, so the figure and unit never shift with the beat.
#if PBL_PLATFORM_APLITE
    // The mask glyph draws 14 px (size < 23) or 28 px (scale 2), not the nominal
    // size; layout reserves and centres the drawn width (see icons.c).
    int icon_drawn = icon >= 23 ? 28 : 14;
    int icon_max = 28;
#else
    int icon_drawn = icon;
    int icon_max = icon_base + icon_grow;
#endif
    int icon_gap = layout.big ? 6 : 4;
    int unit_gap = 4;
    // The figure and its unit are one group, centred as a whole, with the heart beside it.
    GSize figure_size = measure_text(number, value.font, value.height);
    GSize unit_size = measure_text("bpm", unit_font, layout.line_small);
    int group_w = figure_size.w + unit_gap + unit_size.w;
    int group_x = x + (w - group_w) / 2;
    GPoint icon_at;
    icon_at.y = y + (value.height - icon_drawn) / 2;
    if (group_x - icon_max - icon_gap >= x + 2) {
      icon_at.x = group_x - icon_max - icon_gap + (icon_max - icon_drawn) / 2;
    } else {
      // A wide figure needs the whole line, so the group centres in what the icon leaves.
      icon_at.x = x + 2 + (icon_max - icon_drawn) / 2;
      group_x = x + icon_max + icon_gap + (w - icon_max - icon_gap - group_w) / 2;
    }
    icons_draw_heart(ctx, icon_at, icon, s_muted, s_background);
    // The accent belongs to the BPM figure alone; the unit and every other line stay muted.
    graphics_context_set_text_color(ctx, accent_reading());
    graphics_draw_text(ctx, number, value.font, GRect(group_x, y, group_w, value.height),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    graphics_context_set_text_color(ctx, s_muted);
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
    int unit_y = y + value.height - layout.line_small;
#else
    int unit_y = y + (value.height - layout.line_small) / 2;
#endif
    graphics_draw_text(ctx, "bpm", unit_font,
                       GRect(group_x + figure_size.w + unit_gap, unit_y, unit_size.w + 4,
                             layout.line_small),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    y += value.height;

    // The unit now rides with the figure, so this line carries when the reading arrived.
#if CAP_LOOK
    if (y + layout.line_small + reserve <= grid_bottom) {
#endif
      format_updated_ex(updated, updated_size, false);
      GFont line_font = small_font(layout.big);
      const char *stamp = updated;
      if (health_status() == HEALTH_STALE) {
        // A partial fetch keeps the old curve, so the fetch time alone would read as fresh.
        snprintf(tagged, tagged_size, "%s \xC2\xB7 Stale", updated);
        // Drop "Updated" before the tag: the tag is the part that carries the warning.
#if CAP_LOOK
        if (measure_text(tagged, line_font, layout.line_small).w > text_w) {
#else
        if (measure_text(tagged, line_font, layout.line_small).w > w) {
#endif
          snprintf(tagged, tagged_size, "%s \xC2\xB7 Stale", updated + 8);
        }
        stamp = tagged;
      }
#if CAP_LOOK
      text_box(ctx, stamp, ui_fit_small_font(stamp, layout.big, text_w, layout.line_small),
               GRect(x, y, w, layout.line_small), s_muted);
#else
      text_box(ctx, stamp, line_font, GRect(x, y, w, layout.line_small), s_muted);
#endif
      y += layout.line_small;
#if CAP_LOOK
    }
#endif
  } else {
#if CAP_LOOK
    if (y + layout.line_body * 2 + reserve <= grid_bottom) {
#endif
      text_wrapped(ctx, "No recent reading", body_font(layout.big, layout.tight),
                   GRect(x, y, w, layout.line_body * 2), s_ink);
      y += layout.line_body * 2;
#if CAP_LOOK
    }
#endif
  }
  return y;
}

static PAGE_DRAW_NOINLINE void draw_heart_footer(GContext *ctx, Layout layout,
                                                  const Summary *summary, int x, int w,
                                                  int grid_bottom, int provenance_h, int text_w,
                                                  HealthStatus status, bool updating,
                                                  bool split_sources, int choice) {
#if CAP_LOOK
  char *from_buf = s_heart_line;
#else
  char from_buf[48];
  GFont small = small_font(layout.big);
#endif
  char *from = from_buf;
  if (status == HEALTH_AUTH || status == HEALTH_OFFLINE || status == HEALTH_ERROR) {
    draw_status_alert(ctx, layout, GRect(x, grid_bottom, w, provenance_h),
                      status_line_text(layout));
  } else if (updating) {
#if CAP_LOOK
    GFont up_font = ui_fit_small_font("Updating...", layout.big, text_w, layout.line_small);
#else
    GFont up_font = small;
#endif
    text_box(ctx, "Updating...", up_font, GRect(x, grid_bottom, w, layout.line_small), s_muted);
  } else if (split_sources) {
    snprintf(from, 48, "Heart from %s", summary->source);
#if CAP_LOOK
    GFont prov_font = ui_fit_small_font(from, layout.big, text_w, layout.line_small);
#else
    GFont prov_font = small;
#endif
    text_box(ctx, from, prov_font, GRect(x, grid_bottom, w, layout.line_small), s_muted);
    snprintf(from, 48, "Resting from %s", summary->resting_source);
#if CAP_LOOK
    prov_font = ui_fit_small_font(from, layout.big, text_w, layout.line_small);
#endif
    text_box(ctx, from, prov_font,
             GRect(x, grid_bottom + layout.line_small, w, layout.line_small), s_muted);
  } else {
    const char *source = summary->source[0] ? summary->source : summary->resting_source;
#if CAP_LOOK
    if (choice == 1 && summary->resting_source[0]) source = summary->resting_source;
#endif
    if (source[0]) {
      snprintf(from, 48, "From %s", source);
#if CAP_LOOK
      GFont prov_font = ui_fit_small_font(from, layout.big, text_w, layout.line_small);
#else
      GFont prov_font = small;
#endif
      text_box(ctx, from, prov_font, GRect(x, grid_bottom, w, layout.line_small), s_muted);
    } else {
      const char *via = "Via Google Health";
#if CAP_LOOK
      GFont via_font = ui_fit_small_font(via, layout.big, text_w, layout.line_small);
#else
      GFont via_font = small;
#endif
      text_box(ctx, via, via_font, GRect(x, grid_bottom, w, layout.line_small), s_muted);
    }
  }
}

static PAGE_DRAW_NOINLINE void draw_heart(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) +
          ((CAP_LOOK && s_text == 4) ? 0 : inner.size.h / 16);
  HealthStatus status = health_status();
  bool split_sources = summary->source[0] && summary->resting_source[0] &&
                       strcmp(summary->source, summary->resting_source) != 0;
  bool updating = health_is_updating();
#if CAP_LOOK
  int text_w = w - (show_dots() ? (layout.big ? 14 : 10) : 0);
  int choice = heart_headline();
  int skip = heart_stat_metric(choice);
  // Huge keeps one provenance line; the second device name is not worth the overlap.
  if (s_text == 4) split_sources = false;
#endif
  int provenance_lines = (!status_is_alert() && !updating && split_sources) ? 2 : 1;
  int provenance_h = layout.line_small * provenance_lines;
  int grid_bottom = inner.origin.y + inner.size.h - provenance_h;
#if CAP_LOOK
  MetricCell *cells = s_cells();
  int count = heart_cells(cells, layout.big CELLS_SKIP_CALL(skip));
  int reserve = huge_grid_reserve(layout, count);
#endif

#if CAP_LOOK
  y = choice != 0
          ? draw_heart_custom(ctx, layout, x, y, w, grid_bottom, reserve, text_w, choice, summary)
          : draw_heart_reading(ctx, layout, x, y, w, grid_bottom, reserve, text_w, summary);
#else
  y = draw_heart_reading(ctx, layout, x, y, w, grid_bottom, 0, 0, summary);
#endif
  // Provenance keeps one line unless heart and resting came from different devices; the grid
  // fills what is left. An alert bar or the refresh hint takes one line, so split sources cannot
  // make it tall or leave a blank row behind the hint.

  // The day's shape sits above the grid, which keeps at least half the leftover height.
  // The axis labels live inside the graph box, so ask for their row on top of the plot, and
  // keep clear of the page dots on the right.
  int graph_used = 0;
#if CAP_LOOK
  if (s_text != 4)
#endif
  {
    int graph_w = w - (show_dots() ? (layout.big ? 14 : 10) : 0);
    int graph_h = (layout.big ? 46 : (layout.tight ? 26 : 32)) + HR_LABEL_H;
    int free = grid_bottom - y;
    if (free < graph_h * 2) graph_h = free / 2;
    if (graph_h >= HR_LABEL_H + 10) {
      graph_used = draw_heart_graph(ctx, GRect(x, y, graph_w, graph_h));
    }
  }
  // Only the height actually drawn is taken from the grid.
  if (graph_used > 0) y += graph_used + (layout.big ? 6 : 4);

#if !CAP_LOOK
  MetricCell *cells = s_cells();
  int count = heart_cells(cells, layout.big CELLS_SKIP_CALL(skip));
#endif
  draw_grid(ctx, layout, x, w, y, grid_bottom, cells, count);

  // Provenance names the device that actually sent the readings, or the state this page has
  // no footer for. Auth, offline and error outrank the refresh hint, as in the footer.
#if CAP_LOOK
  draw_heart_footer(ctx, layout, summary, x, w, grid_bottom, provenance_h, text_w, status,
                    updating, split_sources, choice);
#else
  draw_heart_footer(ctx, layout, summary, x, w, grid_bottom, provenance_h, 0, status, updating,
                    split_sources, 0);
#endif
}

static PAGE_DRAW_NOINLINE void draw_body(GContext *ctx, Layout layout) {
#if CAP_LOOK
  const Summary *summary = health_summary();
#endif
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) +
          ((CAP_LOOK && s_text == 4) ? 0 : inner.size.h / 16);
  int provenance_h = layout.line_small;
  int grid_bottom = inner.origin.y + inner.size.h - provenance_h;
#if CAP_LOOK
  int text_w = w - (show_dots() ? (layout.big ? 14 : 10) : 0);
  int choice = body_headline();
  int skip = body_stat_metric(choice);
  MetricCell *cells = s_cells();
  int count = body_cells(cells, layout.big CELLS_SKIP_CALL(skip));
  int reserve = huge_grid_reserve(layout, count);
  if (choice != 0) {
    y = draw_heart_custom(ctx, layout, x, y, w, grid_bottom, reserve, text_w, choice, summary);
  }
  draw_grid(ctx, layout, x, w, y, grid_bottom, cells, count);
#else
  MetricCell *cells = s_cells();
  int count = body_cells(cells, layout.big CELLS_SKIP_CALL(0));
  draw_grid(ctx, layout, x, w, y, grid_bottom, cells, count);
#endif
  draw_footer(ctx, layout, true, NULL);
}

static PAGE_DRAW_NOINLINE void draw_empty(GContext *ctx, Layout layout) {
  GRect inner = layout.inner;
  int w = inner.size.w;
  int x = inner.origin.x;
  int y = inner.origin.y + header_h(layout);
#if defined(PBL_PLATFORM_APLITE)
  y += inner.size.h / 4;
#else
  y += inner.size.h / 8;
#endif
#if defined(PBL_PLATFORM_APLITE)
  text_box(ctx, "No data", body_font(layout.big, layout.tight),
           GRect(x, y, w, layout.line_body + 6), s_ink);
  y += layout.line_body + 10;
  if (status_is_alert()) {
    draw_status_alert(ctx, layout, GRect(x, y, w, layout.line_small), status_line_text(layout));
    return;
  }
  if (health_is_updating()) {
    text_box(ctx, "Updating", small_font(layout.big), GRect(x, y, w, layout.line_small), s_muted);
    return;
  }
  text_wrapped(ctx, "Open Pebble settings to connect", small_font(layout.big),
               GRect(x, y, w, 54), s_muted);
#else
  bool syncing = health_is_updating();
  text_box(ctx, syncing ? "Syncing..." : "No data", body_font(layout.big, layout.tight),
           GRect(x, y, w, layout.line_body + 6), s_ink);
  y += layout.line_body + 10;

  // An alert outranks the refresh hint, as it does in the footer.
  if (status_is_alert()) {
    draw_status_alert(ctx, layout, GRect(x, y, w, layout.line_small), status_line_text(layout));
    return;
  }
  int hint_h = (CAP_LOOK && s_text >= 3) ? 36 : layout.line_small * 2 + 8;
  int hint_top = inner.origin.y + inner.size.h - hint_h;
  int bar_h = 8;
  int bar_gap = layout.big ? 5 : 4;
  int bar_x = x + w / 8;
  int bar_w = w - (w / 8) * 2;
  const int widths[3] = {64, 82, 48};
  int limit = syncing ? inner.origin.y + inner.size.h : hint_top;
  for (int i = 0; i < 3; i++) {
    if (y + bar_h > limit) break;
    int width = bar_w * widths[i] / 100;
    GRect bar = GRect(bar_x, y, width, bar_h);
    graphics_context_set_fill_color(ctx, s_muted);
    graphics_fill_rect(ctx, bar, bar_h / 2, GCornersAll);
    y += bar_h + bar_gap;
  }
  if (syncing) return;
#if CAP_LOOK
  if (s_text >= 3) {
    text_wrapped(ctx, "Open Pebble settings to connect", fonts_get_system_font(FONT_KEY_GOTHIC_14),
                 GRect(x, hint_top, w, hint_h), s_muted);
    return;
  }
#endif
  text_wrapped(ctx, "Open Pebble settings to connect", small_font(layout.big),
               GRect(x, hint_top, w, hint_h), s_muted);
#endif
}

static void draw_page_content(GContext *ctx, Layout layout, int page) {
  if (!health_has_data()) {
    draw_empty(ctx, layout);
    return;
  }
  switch (page_type_at(page)) {
    case PAGE_OVERVIEW:
      draw_overview(ctx, layout);
      break;
    case PAGE_TODAY:
      draw_today(ctx, layout);
      break;
    case PAGE_BODY:
      draw_body(ctx, layout);
      break;
    case PAGE_WORKOUTS:
      workouts_draw(ctx, layout);
      break;
    case PAGE_SLEEP:
      draw_sleep(ctx, layout);
      break;
#if CAP_BATTERY
    case PAGE_BATTERY:
      draw_battery(ctx, layout);
      break;
#endif
    default:
      draw_heart(ctx, layout);
      break;
  }
}

static void page_update(Layer *layer, GContext *ctx) {
  theme_colors();
  int page = *(int *)layer_get_data(layer);
  if (page >= page_count()) page = 0;
  GRect bounds = layer_get_bounds(layer);
  Layout layout = layout_for(bounds);
  // An overlay owns the whole screen; the page keeps its header and dots for later.
  if (overlay_is_forecast()) {
    forecast_draw(ctx, layout);
    return;
  }
  if (overlay_is_open()) {
    overlay_draw(ctx, layout);
    return;
  }
  draw_header(ctx, layout);
  draw_page_content(ctx, layout, page);
  if (health_has_data()) draw_page_dots(ctx, layout, bounds, page);
}

static Layer *page_layer_create(GRect bounds, int page) {
  Layer *layer = layer_create_with_data(bounds, sizeof(int));
  if (!layer) return NULL;
  *(int *)layer_get_data(layer) = page;
  layer_set_update_proc(layer, page_update);
  return layer;
}

#if PAGE_ANIMATION
/** Ease out with a small settle past the edge, so the page lands rather than stops. */
static const uint16_t TRANSITION_CURVE[9] = {
    0, 300, 560, 760, 900, 990, 1040, 1030, 1024,
};

static void transition_stop(void) {
  if (s_transition_timer) {
    app_timer_cancel(s_transition_timer);
    s_transition_timer = NULL;
  }
  s_transition_active = false;
}

static void transition_discard_next(void) {
  if (s_next_layer) {
    layer_destroy(s_next_layer);
    s_next_layer = NULL;
  }
}

/** Promotes the incoming layer to the canvas. The timer handle is already NULL here. */
static void transition_finish(void) {
  Layer *done = s_next_layer;
  s_next_layer = NULL;
  s_transition_active = false;
  layer_destroy(s_canvas);
  s_canvas = done;
  // s_page may have been clamped by a mid-slide page-order shrink; layer data still names the pre-shrink destination.
  *(int *)layer_get_data(s_canvas) = s_page;
  layer_set_frame(s_canvas, s_transition_bounds);
  layer_mark_dirty(s_canvas);
}

static void transition_advance(void *data) {
  (void)data;
  s_transition_timer = NULL;
  if (!s_transition_active || !s_next_layer) return;
  s_transition_frame++;
  if (s_transition_frame >= 8) {
    transition_finish();
    return;
  }

  int travel = s_transition_horizontal ? s_transition_bounds.size.w : s_transition_bounds.size.h;
  int progress = TRANSITION_CURVE[s_transition_frame] * 65535 / 1024;
  int moved = progress * travel / 65535;
  GRect current = s_transition_bounds;
  GRect next = s_transition_bounds;
  if (s_transition_horizontal) {
    current.origin.x = s_transition_dir > 0 ? -moved : moved;
    next.origin.x = s_transition_dir > 0 ? travel - moved : moved - travel;
  } else {
    current.origin.y = s_transition_dir > 0 ? -moved : moved;
    next.origin.y = s_transition_dir > 0 ? travel - moved : moved - travel;
  }
  layer_set_frame(s_canvas, current);
  layer_set_frame(s_next_layer, next);
  s_transition_timer = app_timer_register(TRANSITION_STEP_MS, transition_advance, NULL);
  // Heap pressure: finish the slide now instead of stranding it.
  if (!s_transition_timer) transition_finish();
}
#endif

#if PAGE_ANIMATION
static bool transition_start(bool horizontal, int delta) {
  int dir = delta > 0 ? 1 : -1;
  if (!s_canvas) return false;  // canvas alloc failed at load; advance would deref NULL
  s_transition_bounds = layer_get_unobstructed_bounds(window_get_root_layer(s_window));
  s_next_layer = page_layer_create(s_transition_bounds, s_page);
  if (!s_next_layer) return false;
  layer_add_child(window_get_root_layer(s_window), s_next_layer);
  GRect off = s_transition_bounds;
  if (horizontal) {
    off.origin.x += dir > 0 ? s_transition_bounds.size.w : -s_transition_bounds.size.w;
  } else {
    off.origin.y += dir > 0 ? s_transition_bounds.size.h : -s_transition_bounds.size.h;
  }
  layer_set_frame(s_next_layer, off);
  s_transition_horizontal = horizontal;
  s_transition_dir = dir;
  s_transition_frame = 0;
  s_transition_timer = app_timer_register(TRANSITION_STEP_MS, transition_advance, NULL);
  if (!s_transition_timer) {
    // No timer, no slide: drop the incoming layer and let change_page jump directly,
    // instead of leaving s_transition_active set with nothing to clear it.
    transition_discard_next();
    return false;
  }
  s_transition_active = true;
  return true;
}
#endif

// ---------------------------------------------------------------- input

#if CAP_HEARTBEAT
static bool heart_beat_active(void) {
  return s_canvas && health_has_data() && show_heartbeat() && !overlay_is_open() &&
         page_type_at(s_page) == PAGE_HEART &&
#if CAP_LOOK
         heart_headline() == 0 &&
#endif
         health_summary()->latest_heart_rate > 0;
}

static void beat_stop(void) {
  if (s_beat_timer) {
    app_timer_cancel(s_beat_timer);
    s_beat_timer = NULL;
  }
  s_beat_bpm = 0;
  s_beat_big = false;
}

static void beat_phase(void *data);

static void beat_schedule(uint32_t ms) {
  s_beat_timer = app_timer_register(ms, beat_phase, NULL);
}

static void beat_phase(void *data) {
  (void)data;
  s_beat_timer = NULL;
  if (!heart_beat_active()) {
    s_beat_bpm = 0;
    s_beat_big = false;
    return;
  }
#if PAGE_ANIMATION
  if (s_transition_active) {
    beat_schedule(BEAT_FRAME_MS);
    return;
  }
#endif
  int interval = 60000 / s_beat_bpm;
  if (interval < BEAT_FRAME_MS * 2) interval = BEAT_FRAME_MS * 2;
  s_in_beat_callback = true;
  if (s_beat_big) {
    s_beat_big = false;
    ui_redraw();
    beat_schedule(interval - BEAT_FRAME_MS);
  } else {
    s_beat_big = true;
    ui_redraw();
    beat_schedule(BEAT_FRAME_MS);
  }
  if (!s_beat_timer) s_beat_bpm = 0;  // register failed; next redraw retries
  s_in_beat_callback = false;
}

static void beat_sync(void) {
  int bpm = health_summary()->latest_heart_rate;
  if (!heart_beat_active()) {
    beat_stop();
    return;
  }
  if (bpm > 200) bpm = 200;
#if CAP_HEARTBEAT
  // The beat redraws the whole page twice per heartbeat.
  if (s_beat_bpm != bpm) {
    if (s_beat_timer) {
      app_timer_cancel(s_beat_timer);
      s_beat_timer = NULL;
    }
    s_beat_bpm = bpm;
    s_beat_big = true;
    beat_schedule(BEAT_FRAME_MS);
    if (!s_beat_timer) s_beat_bpm = 0;  // register failed; next redraw retries
  }
#endif
}
#endif

void ui_redraw(void) {
  theme_colors();
  if (overlay_is_forecast()) workout_forecast_refresh();
  // Settings can shrink the page order under s_page; reset before beat_sync reads it. Stamp the idle canvas too, or a later regrow would draw its stale index.
  if (s_page >= page_count()) {
    s_page = 0;
#if PAGE_ANIMATION
    if (s_canvas && !s_transition_active) *(int *)layer_get_data(s_canvas) = s_page;
#else
    if (s_canvas) *(int *)layer_get_data(s_canvas) = s_page;
#endif
  }
#if CAP_HEARTBEAT
  if (!s_in_beat_callback) beat_sync();
#endif
  if (s_window && (!s_background_set || !gcolor_equal(s_background, s_background_applied))) {
    window_set_background_color(s_window, s_background);
    s_background_applied = s_background;
    s_background_set = true;
  }
  if (s_canvas) layer_mark_dirty(s_canvas);
#if PAGE_ANIMATION
  if (s_next_layer) layer_mark_dirty(s_next_layer);
#endif
}

static void change_page(int delta, bool horizontal) {
  int count = page_count();
  if (count <= 1) return;
  overlay_reset();
  // Finish the current slide before starting another; a queued stack of slides feels broken.
#if PAGE_ANIMATION
  if (s_transition_active) return;
#endif
  int to = (s_page + delta) % count;
  if (to < 0) to += count;
  s_page = to;
#if PAGE_ANIMATION
  if (health_has_data() && transition_start(horizontal, delta)) {
    ui_redraw();
    return;
  }
#endif
  if (s_canvas) *(int *)layer_get_data(s_canvas) = s_page;
  ui_redraw();
}

static void up_click(ClickRecognizerRef recognizer, void *context) {
  if (overlay_handle_key(BUTTON_ID_UP, page_type_at(s_page) == PAGE_WORKOUTS)) return;
  change_page(-1, false);
}

static void down_click(ClickRecognizerRef recognizer, void *context) {
  if (overlay_handle_key(BUTTON_ID_DOWN, page_type_at(s_page) == PAGE_WORKOUTS)) return;
  change_page(1, false);
}

static void select_click(ClickRecognizerRef recognizer, void *context) {
  if (overlay_handle_key(BUTTON_ID_SELECT, page_type_at(s_page) == PAGE_WORKOUTS)) return;
  health_refresh();
}

static void select_long_click(ClickRecognizerRef recognizer, void *context) {
  (void)overlay_handle_long_select();
}

static void back_click(ClickRecognizerRef recognizer, void *context) {
  if (overlay_handle_key(BUTTON_ID_BACK, false)) return;
  window_stack_pop(true);
}

static void battery_handler(BatteryChargeState state) {
  ui_redraw();
}

static void tick_handler(struct tm *tick_time, TimeUnits units) {
  health_retry_save();
  ui_redraw();
}

static void click_config(void *context) {
  window_single_click_subscribe(BUTTON_ID_UP, up_click);
  window_single_click_subscribe(BUTTON_ID_DOWN, down_click);
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
  window_single_click_subscribe(BUTTON_ID_BACK, back_click);
  window_long_click_subscribe(BUTTON_ID_SELECT, 400, select_long_click, NULL);
}

#if defined(PBL_TOUCH)
void touch_event(const TouchEvent *event, void *context) {
  static int16_t start_x, start_y;
  static bool tracking;

  if (event->non_navigational) return;
  if (event->type == TouchEvent_Touchdown) {
    start_x = event->x;
    start_y = event->y;
    tracking = true;
    return;
  }
  if (event->type != TouchEvent_Liftoff || !tracking) return;
  tracking = false;

  int dx = event->x - start_x;
  int dy = event->y - start_y;
  int adx = abs(dx);
  int ady = abs(dy);
  const Summary *summary = health_summary();
  bool horizontal = summary->swipe == 0 || summary->swipe == 2;
  bool vertical = summary->swipe == 1 || summary->swipe == 2;

  // An open overlay owns the screen: only a vertical swipe moves its selection.
  if (overlay_is_open()) {
    if (ady > adx && ady >= 30 && vertical) overlay_move(dy < 0 ? 1 : -1);
    return;
  }

  if (adx > ady && adx >= 30 && horizontal) {
    change_page(dx < 0 ? 1 : -1, true);
    return;
  }
  // A swipe up is a negative dy; it lands on the next page, like Down.
  if (ady > adx && ady >= 30 && vertical) {
    change_page(dy < 0 ? 1 : -1, false);
    return;
  }
  // Anything that moved is not a tap, so a rejected swipe never refreshes.
  if (adx >= 20 || ady >= 20) return;
  if (summary->tap == 2) return;
  if (!s_canvas) return;
  GRect bounds = layer_get_bounds(s_canvas);
  if (summary->tap == 1 || start_y >= bounds.size.h * 3 / 4) {
    health_refresh();
  }
}

#endif

// ---------------------------------------------------------------- app

static void window_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_unobstructed_bounds(root);
  s_canvas = page_layer_create(bounds, s_page);
  if (!s_canvas) return;
  layer_add_child(root, s_canvas);
}

static void window_unload(Window *window) {
#if PAGE_ANIMATION
  transition_stop();
#endif
#if CAP_HEARTBEAT
  beat_stop();
#endif
  layer_destroy(s_canvas);
  s_canvas = NULL;
#if PAGE_ANIMATION
  transition_discard_next();
#endif
}

void ui_init(void) {
  theme_colors();
  s_window = window_create();
  if (!s_window) return;
  window_set_background_color(s_window, s_background);
  s_background_applied = s_background;
  s_background_set = true;
  window_set_window_handlers(s_window, (WindowHandlers){
                                          .load = window_load,
                                          .unload = window_unload,
                                      });
  window_set_click_config_provider(s_window, click_config);
  battery_state_service_subscribe(battery_handler);
  tick_timer_service_subscribe(MINUTE_UNIT, tick_handler);
#if defined(PBL_TOUCH)
  (void)touch_service_subscribe(touch_event, NULL);
#endif
  window_stack_push(s_window, true);
}

void ui_deinit(void) {
#if CAP_HEARTBEAT
  beat_stop();
#endif
#if PAGE_ANIMATION
  transition_stop();
#endif
  tick_timer_service_unsubscribe();
  battery_state_service_unsubscribe();
#if defined(PBL_TOUCH)
  (void)touch_service_unsubscribe();
#endif
  window_destroy(s_window);
  s_window = NULL;
}
