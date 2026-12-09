#include <pebble.h>

#include "ui.h"
#include "health.h"
#include "icons.h"
#include "caps.h"

// Six pages, wrap-around. Every coordinate below comes from the layer bounds: the same code has
// to work from 144x168 up to 260x260, round or square.
#define PAGE_COUNT 6

// Aplite has no heap for a second page layer, so it jumps straight to the next page.
#if defined(PBL_PLATFORM_APLITE)
#define PAGE_ANIMATION 0
#else
#define PAGE_ANIMATION 1
#endif

typedef enum {
  PAGE_OVERVIEW,
  PAGE_TODAY,
  PAGE_SLEEP,
  PAGE_HEART,
  PAGE_BATTERY,
  PAGE_WORKOUTS,
} PageType;

static Window *s_window;
static Layer *s_canvas;
static int s_page;

// Page transitions slide the whole page, like the stock menu. Aplite has no heap to spare, so it
// jumps straight to the next page instead.
#if PAGE_ANIMATION
// One-shot, 240 ms total, only when the user changes page.
#define TRANSITION_STEP_MS 30
static AppTimer *s_transition_timer;
static Layer *s_next_layer;
static GRect s_transition_bounds;
static bool s_transition_active;
static int s_transition_axis;  // 0 vertical, 1 horizontal
static int s_transition_dir;   // +1 next, -1 previous
static int s_transition_frame;
#endif

// Heart icon pulse: one short frame per beat, timed from the displayed BPM. Only runs while the
// Heart page is visible.
#define BEAT_FRAME_MS 110
static bool s_beat_big;
static bool s_in_beat_callback;
static int s_beat_bpm;
static AppTimer *s_beat_timer;

// Colours are derived at draw time from the stored theme and accent, so a settings change only
// needs a redraw.
static GColor s_ink = GColorWhite;
static GColor s_muted = GColorWhite;
// 0 compact, 1 regular, 2 large; set from the stored setting on every draw.
static uint8_t s_text = 1;
static uint8_t s_font = 0;
static GColor s_accent = GColorWhite;
static GColor s_background = GColorBlack;
static GColor s_background_applied;
static bool s_background_set;

// Aplite compiles the appearance settings out, so the draw code reads fixed defaults there.
#if CAP_LOOK
#define LOOK_THEME (health_summary()->theme)
#define LOOK_TEXT (health_summary()->text_size)
#define LOOK_ACCENT (health_summary()->accent)
#else
#define LOOK_THEME 0
#define LOOK_TEXT 1
#define LOOK_ACCENT 0
#endif

static bool theme_is_light(void) {
  return LOOK_THEME == 2;
}

static GColor accent_color(uint8_t accent) {
#if CAP_LOOK && defined(PBL_COLOR)
  switch (accent) {
    case 1:
      return GColorWhite;
    case 2:
      return GColorGreen;
    case 3:
      return GColorOrange;
    case 4:
      return GColorBlue;
    case 5:
      return GColorShockingPink;
    default:
      return GColorGreen;
  }
#else
  (void)accent;
  return s_ink;
#endif
}

static void theme_colors(void) {
  bool light = theme_is_light();
#if CAP_LOOK
  s_text = health_summary()->text_size <= 2 ? health_summary()->text_size : 1;
  s_font = health_summary()->font <= 2 ? health_summary()->font : 0;
#else
  s_text = 1;
#endif
  s_background = light ? GColorWhite : GColorBlack;
  s_ink = light ? GColorBlack : GColorWhite;
#if defined(PBL_COLOR)
  s_muted = light ? GColorDarkGray : GColorLightGray;
#else
  s_muted = s_ink;
#endif
  s_accent = accent_color(LOOK_ACCENT);
}

/** The accent a reading can be drawn in: the white one would vanish on the light theme. */
static GColor accent_reading(void) {
  return (LOOK_ACCENT == 1 && theme_is_light()) ? s_ink : s_accent;
}

/** Step goal intensity: red under a third, orange under two thirds, green at or above. */
static GColor progress_color(int percent) {
#if defined(PBL_COLOR)
  if (percent < 34) return GColorRed;
  if (percent < 67) return GColorOrange;
  return GColorGreen;
#else
  (void)percent;
  return s_ink;
#endif
}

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
static bool show_heartbeat(void) {
  return (health_summary()->flags & 8) != 0;
}

// ---------------------------------------------------------------- text helpers

static void text_box(GContext *ctx, const char *text, GFont font, GRect box, GColor color) {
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

static GFont small_font(bool big) {
  if (s_text == 0) return fonts_get_system_font(FONT_KEY_GOTHIC_14);
  if (s_text == 2) return fonts_get_system_font(FONT_KEY_GOTHIC_18);
  return fonts_get_system_font(big ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14);
}

static GFont body_font(bool big, bool tight) {
  if (s_text == 0) {
    return fonts_get_system_font(big ? FONT_KEY_GOTHIC_18_BOLD : FONT_KEY_GOTHIC_14_BOLD);
  }
  if (s_text == 2) {
    if (big) return fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD);
    if (tight) return fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
    return fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  }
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

/** LECO figures shrink by one step for five digits, so 10000 steps still fit 144x168. */
/** Icons sit beside the headline, but never under it on narrow 5-digit layouts. */
/** Headline digits. Each family keeps roughly the same apparent size across text settings. */
static Figure number_figure(int digits, bool big) {
  (void)big;  // the text size setting drives the size, so families stay comparable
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
  if (digits >= 5) {
    return (Figure){fonts_get_system_font(FONT_KEY_LECO_36_BOLD_NUMBERS), 46};
  }
  return (Figure){fonts_get_system_font(FONT_KEY_LECO_42_NUMBERS), 52};
}

/** "7h 32m" contains letters, so it needs a proportional face; LECO is digits only. */
static Figure duration_figure(bool big, bool tight) {
  // Bitham has a proportional subset that suits "7h 32m"; Gothic bold is the fallback pair.
  if (s_font == 1) {
    // Bitham's proportional subset has no letters for "7h 32m"; Gothic bold keeps them legible.
    return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD), big ? 34 : 32};
  }
  if (s_font == 2) {
    // Roboto's subset has digits but no letters, and "7h 32m" needs them.
    return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD), 34};
  }
  (void)tight;
  if (s_text == 0) {
    return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD), 28};
  }
  return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD), 34};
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

typedef struct {
  GRect inner;
  int inset;
  bool big;
  bool tight;
  int line_small;
  int line_body;
} Layout;

static Layout layout_for(GRect bounds) {
  // A round screen loses its corners, so the content box is inset rather than clipped.
  int inset = PBL_IF_ROUND_ELSE(bounds.size.w * 15 / 100, 2);
  GRect inner = GRect(bounds.origin.x + inset, bounds.origin.y + inset,
                      bounds.size.w - inset * 2, bounds.size.h - inset * 2);
  bool big = bounds.size.h >= 200;
  bool tight = inner.size.h < 140;
  // The text size setting shifts every text line, so rows and boxes follow the same step.
  uint8_t text = LOOK_TEXT;
  if (text > 2) text = 1;
  int small = big ? 22 : 18;
  int body = big ? 28 : (tight ? 18 : 22);
  if (text == 0) {
    small -= 4;
    body -= 4;
  } else if (text == 2) {
    small += 4;
    body += 4;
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
static int header_h(Layout layout) {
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
  GFont font = small_font(layout.big);
  GSize size = graphics_text_layout_get_content_size(
      text, font, GRect(0, 0, 2000, box.size.h), GTextOverflowModeTrailingEllipsis,
      GTextAlignmentCenter);
  int icon = layout.big ? 18 : 16;
  int gap = 4;
  int pad = layout.big ? 8 : 6;
  int total = pad * 2 + icon + gap + size.w;
  if (total > box.size.w) {
    pad = 3;
    total = pad * 2 + icon + gap + size.w;
  }
  if (total > box.size.w) total = box.size.w;
  int x = box.origin.x + (box.size.w - total) / 2;
  int top = box.origin.y + (box.size.h > 2 ? 1 : 0);
  int height = box.size.h > 2 ? box.size.h - 2 : box.size.h;
  graphics_context_set_fill_color(ctx, s_ink);
  graphics_fill_rect(ctx, GRect(x, top, total, height), 4, GCornersAll);
  icons_draw_warning(ctx, GPoint(x + pad, box.origin.y + (box.size.h - icon) / 2), icon,
                     s_background, s_ink);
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

/** Fills one footer line when it fits; otherwise the caller stacks the two halves. */
static bool footer_line_text(Layout layout, char *out, size_t size) {
  char updated[32];
  format_updated(updated, sizeof(updated));
  if (status_is_alert()) return false;  // drawn as a highlighted bar with the age above
  GFont font = small_font(layout.big);
  GRect measure = GRect(0, 0, 2000, layout.line_small);
  snprintf(out, size, "%s \xC2\xB7 %s", updated, status_line_text(layout));
  GSize fit = graphics_text_layout_get_content_size(
      out, font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter);
  if (fit.w <= layout.inner.size.w) return true;
  // A second line costs a grid row, so the age is the first thing to go on narrow screens.
  format_updated_ex(updated, sizeof(updated), false);
  snprintf(out, size, "%s \xC2\xB7 %s", updated, status_line_text(layout));
  fit = graphics_text_layout_get_content_size(out, font, measure, GTextOverflowModeTrailingEllipsis,
                                              GTextAlignmentCenter);
  if (fit.w <= layout.inner.size.w) return true;
  // Still too wide: drop the word, keep the clock and the status.
  snprintf(out, size, "%s \xC2\xB7 %s", updated + 8, status_line_text(layout));
  fit = graphics_text_layout_get_content_size(out, font, measure, GTextOverflowModeTrailingEllipsis,
                                              GTextAlignmentCenter);
  return fit.w <= layout.inner.size.w;
}

static void draw_header(GContext *ctx, Layout layout) {
  int height = header_h(layout);
  if (height == 0) return;

  GRect inner = layout.inner;
  GFont font = small_font(layout.big);
  if (show_time()) {
    char clock[8];
    time_t now = time(NULL);
    struct tm *local = localtime(&now);
    if (local) {
      strftime(clock, sizeof(clock), clock_is_24h_style() ? "%H:%M" : "%I:%M", local);
    } else {
      snprintf(clock, sizeof(clock), "--:--");
    }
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

static void draw_footer(GContext *ctx, Layout layout, bool with_updated) {
  GRect inner = layout.inner;
  int height = footer_line_h(layout);
  GFont font = small_font(layout.big);
  int status_top = inner.origin.y + inner.size.h - height;
  GRect status = GRect(inner.origin.x, status_top, inner.size.w, height);

  if (status_is_alert()) {
    // An alert takes the whole line, with the age above it.
    draw_status_alert(ctx, layout, status, status_line_text(layout));
    if (with_updated) {
      char updated[32];
      format_updated(updated, sizeof(updated));
      text_box(ctx, updated, font, GRect(inner.origin.x, status_top - height, inner.size.w, height),
               s_muted);
    }
    return;
  }

  if (with_updated) {
    char line[64];
    if (footer_line_text(layout, line, sizeof(line))) {
      text_box(ctx, line, font, status, s_ink);
      return;
    }
  }
  text_box(ctx, status_line_text(layout), font, status, s_ink);
  if (with_updated) {
    char text[32];
    format_updated(text, sizeof(text));
    text_box(ctx, text, font, GRect(inner.origin.x, status_top - height, inner.size.w, height),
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
      graphics_fill_circle(ctx, dot, radius);
    } else {
      graphics_draw_circle(ctx, dot, radius);
    }
  }
}

static void draw_progress(GContext *ctx, GRect bar, int percent) {
  graphics_context_set_stroke_color(ctx, s_ink);
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_rect(ctx, bar);
  if (bar.size.h < 4 || bar.size.w < 4 || percent <= 0) return;
  // Clamp here, not at the call site: an over-goal day must not spill past the outline, and
  // the multiply stays inside an int.
  if (percent > 100) percent = 100;
  // The tight 4 px bar cannot spare a 2 px inset on every side, or the fill disappears.
  int inset = bar.size.h >= 6 ? 2 : 1;
  int filled = (bar.size.w - inset * 2) * percent / 100;
  if (filled <= 0) return;
  graphics_context_set_fill_color(ctx, progress_color(percent));
  graphics_fill_rect(
      ctx, GRect(bar.origin.x + inset, bar.origin.y + inset, filled, bar.size.h - inset * 2), 0,
      GCornerNone);
}

// ---------------------------------------------------------------- pages

// ---------------------------------------------------------------- metric grid

#define CELL_MAX 10

typedef struct {
  const char *label;
  char value[16];
} MetricCell;

// Static, not stack: the app stack is too small for one full grid array per draw.
static MetricCell s_cells[CELL_MAX];

static bool metric_on(int bit) {
  return (health_summary()->enabled_mask & (1u << bit)) != 0;
}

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
  const char *separator = strchr(locale, '_');
  if (!separator) separator = strchr(locale, '-');
  if (!separator || !separator[1] || !separator[2]) return false;
  char region_a = separator[1];
  char region_b = separator[2];
  return ((region_a == 'U' || region_a == 'u') && (region_b == 'S' || region_b == 's'))
      || ((region_a == 'L' || region_a == 'l') && (region_b == 'R' || region_b == 'r'));
}

static void format_distance(char *out, size_t size, int metres, bool big) {
  if (metres < 0) {
    snprintf(out, size, "--");
    return;
  }
  char number[16];
  if (imperial_units()) {
    format_tenths(number, sizeof(number), (metres * 10 + 805) / 1609);
    if (big) snprintf(out, size, "%s mi", number);
    else snprintf(out, size, "%s", number);
  } else {
    format_tenths(number, sizeof(number), (metres + 50) / 100);
    if (big) snprintf(out, size, "%s km", number);
    else snprintf(out, size, "%s", number);
  }
}

static void format_weight(char *out, size_t size, int grams, bool big) {
  if (grams < 0) {
    snprintf(out, size, "--");
    return;
  }
  char number[16];
  if (imperial_units()) {
    format_tenths(number, sizeof(number), (grams * 100 + 2268) / 4536);
    if (big) snprintf(out, size, "%s lb", number);
    else snprintf(out, size, "%s", number);
  } else {
    format_tenths(number, sizeof(number), (grams + 50) / 100);
    if (big) snprintf(out, size, "%s kg", number);
    else snprintf(out, size, "%s", number);
  }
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

/** Two label/value columns. The last slot becomes "+N" when the rest cannot fit. */
static void draw_grid(GContext *ctx, Layout layout, int x, int w, int top, int bottom,
                      const MetricCell *cells, int count) {
  if (count <= 0 || bottom <= top) return;
  int base = layout.big ? 24 : 18;
  // GOTHIC_14 needs about 20 px, so compact rows stop there and take space from the figures.
  if (s_text == 0) base = layout.big ? 22 : 20;
  if (s_text == 2) base = layout.big ? 28 : 22;
  // Fit every cell when the space allows it: rows shrink and then the font steps down before
  // a stat is hidden behind +N.
  int need = (count + 1) / 2;
  int fit = need > 0 ? (bottom - top) / need : base;
  // The row height picks the size and nothing below steps it back up, so a cramped row never
  // widens a value that already fits small.
  int size = (s_text == 2 || layout.big) ? 18 : 14;
  int row_min = 16;
  if (fit < 16) {
    size = 14;
    row_min = 14;
  }
  if (fit < 14) {
    size = 9;
    row_min = 10;
  }
  GFont font = fonts_get_system_font(size == 9 ? FONT_KEY_GOTHIC_09
                                     : size == 14 ? FONT_KEY_GOTHIC_14
                                                  : FONT_KEY_GOTHIC_18);
  int row_h = fit;
  if (row_h > base) row_h = base;
  if (row_h < row_min) row_h = row_min;
  int rows = (bottom - top) / row_h;
  if (rows <= 0) return;
  int capacity = rows * 2;
  int shown = count <= capacity ? count : capacity - 1;
  // Keep the right gutter clear when page dots are on, or values collide with them.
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
    int label_size = size;
    int value_size = size;
    GSize label = graphics_text_layout_get_content_size(
        cells[i].label, label_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft);
    GSize value = graphics_text_layout_get_content_size(
        cells[i].value, value_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentRight);
    // Shrink before dropping the label: a value alone loses the context. The size only steps
    // down from the row's, so neither half widens what it already measured.
    if (label.w + value.w + 4 > cell_w && label_size > 14) {
      label_size = 14;
      label_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
      label = graphics_text_layout_get_content_size(
          cells[i].label, label_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft);
    }
    if (label.w + value.w + 4 > cell_w && value_size > 14) {
      value_size = 14;
      value_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
      value = graphics_text_layout_get_content_size(
          cells[i].value, value_font, measure, GTextOverflowModeTrailingEllipsis,
          GTextAlignmentRight);
    }
    if (label.w + value.w + 4 <= cell_w) {
      graphics_context_set_text_color(ctx, s_muted);
      graphics_draw_text(ctx, cells[i].label, label_font, box, GTextOverflowModeTrailingEllipsis,
                         GTextAlignmentLeft, NULL);
    }
    graphics_context_set_text_color(ctx, s_ink);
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

/** Today's secondary metrics, in the mask order. */
static int today_cells(MetricCell *cells, bool big) {
  const Summary *summary = health_summary();
  int count = 0;
  char value[24];

  if (metric_on(METRIC_DISTANCE)) {
    // Keep the unit even in the small grid: "3.2" alone does not say miles or kilometres.
    format_distance(value, sizeof(value), (int)summary->distance_m, true);
    count = add_cell(cells, count, "Dist", value);
  }
  if (metric_on(METRIC_FLOORS)) {
    if (summary->floors >= 0) snprintf(value, sizeof(value), "%d", summary->floors);
    else snprintf(value, sizeof(value), "--");
    count = add_cell(cells, count, "Floors", value);
  }
  if (metric_on(METRIC_ACTIVE_MINUTES)) {
    cell_minutes(value, sizeof(value), summary->active_minutes, big);
    count = add_cell(cells, count, "Active", value);
  }
  if (metric_on(METRIC_CALORIES)) {
    if (summary->calories >= 0) {
      snprintf(value, sizeof(value), "%d", (int)summary->calories);
    } else {
      snprintf(value, sizeof(value), "--");
    }
    count = add_cell(cells, count, "Cal", value);
  }
  if (metric_on(METRIC_ACTIVE_ZONE_MINUTES)) {
    if (summary->active_zone_minutes >= 0) {
      snprintf(value, sizeof(value), "%d", summary->active_zone_minutes);
    } else {
      snprintf(value, sizeof(value), "--");
    }
    count = add_cell(cells, count, "AZM", value);

    // The weighted total hides the split, and the split is the part you can act on.
    int16_t zones[3] = {summary->zone_fat_burn, summary->zone_cardio, summary->zone_peak};
    const char *names[3] = {"Fat", "Card", "Peak"};
    for (int i = 0; i < 3; i++) {
      if (zones[i] >= 0) {
        snprintf(value, sizeof(value), "%d", zones[i]);
      } else {
        snprintf(value, sizeof(value), "--");
      }
      count = add_cell(cells, count, names[i], value);
    }
  }
  if (metric_on(METRIC_ACTIVE_HOURS)) {
    if (summary->active_hours >= 0) {
      if (summary->active_hours_goal > 0) {
        snprintf(value, sizeof(value), "%d/%d", summary->active_hours,
                 summary->active_hours_goal);
      } else {
        snprintf(value, sizeof(value), "%d", summary->active_hours);
      }
    } else {
      snprintf(value, sizeof(value), "--");
    }
    count = add_cell(cells, count, "Hours", value);
  }
  return count;
}

/** Sleep's secondary metrics. The stages themselves are the bar, not a cell. */
static int sleep_cells(MetricCell *cells, bool big) {
  const Summary *summary = health_summary();
  int count = 0;
  char value[24];
  char number[16];

  if (metric_on(METRIC_SLEEP_AWAKE)) {
    if (summary->sleep_awake < 0) {
      snprintf(value, sizeof(value), "--");
    } else if (big) {
      snprintf(value, sizeof(value), "%d min", summary->sleep_awake);
    } else {
      // Minutes are implied; the "m" would push the label out of a narrow cell.
      snprintf(value, sizeof(value), "%d", summary->sleep_awake);
    }
    count = add_cell(cells, count, "Awake", value);
  }
  if (metric_on(METRIC_RESPIRATORY_RATE)) {
    if (summary->respiratory_rate >= 0) {
      format_tenths(number, sizeof(number), summary->respiratory_rate);
      // The label says what it is; a unit here would not fit beside it.
      snprintf(value, sizeof(value), "%s", number);
    } else {
      snprintf(value, sizeof(value), "--");
    }
    count = add_cell(cells, count, "Resp", value);
  }
  if (metric_on(METRIC_SPO2)) {
    if (summary->spo2 >= 0) {
      format_tenths(number, sizeof(number), summary->spo2);
      snprintf(value, sizeof(value), "%s%%", number);
    } else {
      snprintf(value, sizeof(value), "--");
    }
    count = add_cell(cells, count, "O2", value);
  }
  if (metric_on(METRIC_SKIN_TEMP)) {
    // -1 is the unknown sentinel; the rest of -400..600 is a real reading.
    if (summary->skin_temp != -1) {
      int temp = summary->skin_temp;
      if (imperial_units()) temp = temp * 9 / 5 + 320;
      format_tenths(number, sizeof(number), temp);
      // Units stay with the value even in a narrow cell; the grid may step down a font
      // before it drops the label.
      snprintf(value, sizeof(value), "%s%s", number, imperial_units() ? "°F" : "°C");
    } else {
      snprintf(value, sizeof(value), "--");
    }
    count = add_cell(cells, count, "Skin", value);

    if (summary->skin_temp_delta != INT16_MIN) {
      int delta = summary->skin_temp_delta;
      if (imperial_units()) delta = delta * 9 / 5;
      format_tenths(number, sizeof(number), delta);
      snprintf(value, sizeof(value), "%s%s", delta > 0 ? "+" : "", number);
      count = add_cell(cells, count, "Diff", value);
    }
  }
  return count;
}

/** Heart's secondary metrics: resting rate moved here from its own row. */
static int heart_cells(MetricCell *cells, bool big) {
  const Summary *summary = health_summary();
  int count = 0;
  char value[24];
  char number[16];

  if (metric_on(METRIC_RESTING_HEART_RATE)) {
    if (summary->resting_heart_rate >= 0) {
      snprintf(value, sizeof(value), "%d", summary->resting_heart_rate);
    } else {
      snprintf(value, sizeof(value), "--");
    }
    count = add_cell(cells, count, "Rest", value);
  }
  if (metric_on(METRIC_HRV)) {
    if (summary->hrv >= 0) {
      if (big) snprintf(value, sizeof(value), "%d ms", summary->hrv);
      else snprintf(value, sizeof(value), "%d", summary->hrv);
    } else {
      snprintf(value, sizeof(value), "--");
    }
    count = add_cell(cells, count, "HRV", value);
  }
  if (metric_on(METRIC_WEIGHT)) {
    format_weight(value, sizeof(value), (int)summary->weight_g, true);
    count = add_cell(cells, count, "Wt", value);
  }
  if (metric_on(METRIC_VO2_MAX)) {
    if (summary->vo2_max >= 0) {
      format_tenths(number, sizeof(number), summary->vo2_max);
      snprintf(value, sizeof(value), "%s", number);
    } else {
      snprintf(value, sizeof(value), "--");
    }
    count = add_cell(cells, count, "VO2", value);
  }
  return count;
}

/** One overview row: muted label left, value right, shrunk a step before anything is dropped. */
/** Icon types for an overview row: none, footprint, moon, or heart. */
#define ROW_ICON_NONE 0
#define ROW_ICON_STEPS 1
#define ROW_ICON_SLEEP 2
#define ROW_ICON_HEART 3
#define ROW_ICON_ACTIVE 4
#define ROW_ICON_CLOCK 5

static int overview_row(GContext *ctx, Layout layout, int x, int w, int y, const char *label,
                        const char *value, const char *compact, int icon, int row_h) {
  // Names lead with the page icon so the rows read at a glance, not as a table of numbers.
  int icon_size = 16;
  int icon_gap = icon == ROW_ICON_NONE ? 0 : icon_size + 4;
  if (icon_gap) {
    GPoint at = GPoint(x, y + (row_h - icon_size) / 2);
    if (icon == ROW_ICON_STEPS) {
      icons_draw_steps(ctx, at, icon_size, s_muted, s_background);
    } else if (icon == ROW_ICON_SLEEP) {
      icons_draw_sleep(ctx, at, icon_size, s_muted, s_background);
    } else if (icon == ROW_ICON_ACTIVE) {
      icons_draw_active(ctx, at, icon_size, s_muted, s_background);
    } else if (icon == ROW_ICON_CLOCK) {
      icons_draw_clock(ctx, at, icon_size, s_muted, s_background);
    } else {
      icons_draw_heart(ctx, at, icon_size, s_muted, s_background);
    }
  }
  x += icon_gap;
  w -= icon_gap;
  GRect measure = GRect(0, 0, 2000, row_h);
  // A short row cannot hold the large font, so the row height picks the type size.
  GFont label_font = row_h >= 24 ? small_font(layout.big) : fonts_get_system_font(FONT_KEY_GOTHIC_14);
  GFont value_font = body_font(layout.big, layout.tight);
  if (row_h < 20) {
    value_font = fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
  } else if (row_h < 26) {
    value_font = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
  }
  GSize name = graphics_text_layout_get_content_size(
      label, label_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft);
  GSize number = graphics_text_layout_get_content_size(
      value, value_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentRight);
  // Drop the secondary half of a value before the label, which carries the meaning.
  if (name.w + number.w + 8 > w && compact) {
    value = compact;
    number = graphics_text_layout_get_content_size(
        value, value_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentRight);
  }
  if (name.w + number.w + 8 > w) {
    value_font = fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
    number = graphics_text_layout_get_content_size(
        value, value_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentRight);
  }
  if (name.w + number.w + 8 > w) {
    label_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
    name = graphics_text_layout_get_content_size(
        label, label_font, measure, GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft);
  }
  if (name.w + number.w + 8 <= w) {
    graphics_context_set_text_color(ctx, s_muted);
    graphics_draw_text(ctx, label, label_font, GRect(x, y, w - number.w - 4, row_h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  }
  graphics_context_set_text_color(ctx, s_ink);
  graphics_draw_text(ctx, value, value_font, GRect(x, y, w, row_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  return y + row_h;
}

/** Overview letters that draw, in the configured order; A, U and F follow their metric bit. */
static int overview_rows_on(char *out) {
  const char *rows = health_summary()->overview_rows;
  int count = 0;
  for (int i = 0; rows[i] && count < 6; i++) {
    bool on = rows[i] == 'A'   ? metric_on(METRIC_ACTIVE_MINUTES)
              : rows[i] == 'U' ? metric_on(METRIC_ACTIVE_HOURS)
              : rows[i] == 'F' ? metric_on(METRIC_FLOORS)
                               : true;
    if (on) out[count++] = rows[i];
  }
  // Steps is the page's own reading, so a set whose letters are all gated off still has a row.
  if (count == 0) out[count++] = 'S';
  return count;
}

/** Page one: the day so far, one row per detail page behind it. */
static void draw_overview(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) + inner.size.h / (layout.tight ? 22 : 14);
  // Keep clear of the page dots, which sit in the right gutter.
  if (show_dots()) w -= layout.big ? 14 : 10;
  char value[56];
  char compact[40];

  char rows[6];
  int want = overview_rows_on(rows);
  bool have_bar = summary->step_goal > 0 && summary->steps >= 0;
  int bar_h = layout.big ? 6 : (layout.inner.size.h < 140 ? 3 : 4);
  int bar_gap = layout.big ? 8 : 4;
  // Compact text needs a 20 px row, so every fit test uses the same floor the row itself
  // needs. A fixed 16 let the rows run past the footer.
  int row_min = s_text == 0 ? 20 : 14;

  // Rows share what the footer and the bar leave, so a sixth row cannot push the footer off.
  char footer_probe[64];
  int footer_lines = footer_line_text(layout, footer_probe, sizeof(footer_probe)) ? 1 : 2;
  int bottom = inner.origin.y + inner.size.h - footer_line_h(layout) * footer_lines;
  int available = bottom - y;
  if (available < 1) {
    draw_footer(ctx, layout, true);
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
  if (s_text == 0) row_cap = layout.big ? 24 : 20;
  if (s_text == 2) row_cap = layout.big ? 34 : 28;
  if (row_h > row_cap) row_h = row_cap;

  for (int i = 0; i < want; i++) {
    switch (rows[i]) {
      case 'S': {
        char steps[16];
        if (summary->steps >= 0) {
          format_number(steps, sizeof(steps), summary->steps, summary->steps >= 10000);
        } else {
          snprintf(steps, sizeof(steps), "--");
        }
        char goal[16] = "";
        if (summary->step_goal > 0) {
          format_number(goal, sizeof(goal), summary->step_goal, summary->step_goal >= 10000);
        }
        if (goal[0]) {
          snprintf(value, sizeof(value), "%s / %s", steps, goal);
        } else {
          snprintf(value, sizeof(value), "%s", steps);
        }
        snprintf(compact, sizeof(compact), "%s", steps);
        if (metric_on(METRIC_DISTANCE) && summary->distance_m >= 0) {
          char distance[16];
          // The unit stays even on small screens: "8234 · 3.2" does not say the unit.
          format_distance(distance, sizeof(distance), (int)summary->distance_m, true);
          snprintf(compact, sizeof(compact), "%s \xC2\xB7 %s", steps, distance);
          if (goal[0]) {
            snprintf(value, sizeof(value), "%s / %s \xC2\xB7 %s", steps, goal, distance);
          } else {
            snprintf(value, sizeof(value), "%s", compact);
          }
        }
        y = overview_row(ctx, layout, x, w, y, "Steps", value, compact, ROW_ICON_STEPS, row_h);
        if (have_bar) {
          draw_progress(ctx, GRect(x, y + 2, w, bar_h),
                        (int)(summary->steps * 100 / summary->step_goal));
          y += bar_h + bar_gap;
        }
        break;
      }
      case 'L': {
        char sleep[16];
        if (summary->sleep_minutes >= 0) {
          format_duration(sleep, sizeof(sleep), summary->sleep_minutes);
        } else {
          snprintf(sleep, sizeof(sleep), "--");
        }
        if (summary->sleep_efficiency >= 0) {
          snprintf(value, sizeof(value), "%s \xC2\xB7 %d%%", sleep, summary->sleep_efficiency);
        } else {
          snprintf(value, sizeof(value), "%s", sleep);
        }
        y = overview_row(ctx, layout, x, w, y, "Sleep", value, sleep, ROW_ICON_SLEEP, row_h);
        break;
      }
      case 'H': {
        char heart[16];
        if (summary->latest_heart_rate > 0) {
          snprintf(heart, sizeof(heart), "%d bpm", summary->latest_heart_rate);
          if (summary->resting_heart_rate > 0) {
            snprintf(value, sizeof(value), "%s \xC2\xB7 %d rest", heart,
                     summary->resting_heart_rate);
          } else {
            snprintf(value, sizeof(value), "%s", heart);
          }
        } else {
          snprintf(heart, sizeof(heart), "--");
          snprintf(value, sizeof(value), "%s", heart);
        }
        y = overview_row(ctx, layout, x, w, y, "Heart", value, heart, ROW_ICON_HEART, row_h);
        break;
      }
      case 'A': {
        // Plain active minutes read without a glossary; the zone split lives on Today.
        cell_minutes(value, sizeof(value), summary->active_minutes, layout.big);
        y = overview_row(ctx, layout, x, w, y, "Active", value, value, ROW_ICON_ACTIVE, row_h);
        break;
      }
      case 'U': {
        char hours[8];
        snprintf(hours, sizeof(hours), "%d", (int)summary->active_hours);
        if (summary->active_hours >= 0 && summary->active_hours_goal > 0) {
          snprintf(value, sizeof(value), "%d / %d", (int)summary->active_hours,
                   (int)summary->active_hours_goal);
          snprintf(compact, sizeof(compact), "%d/%d", (int)summary->active_hours,
                   (int)summary->active_hours_goal);
        } else if (summary->active_hours >= 0) {
          snprintf(value, sizeof(value), "%s", hours);
          snprintf(compact, sizeof(compact), "%s", hours);
        } else {
          snprintf(value, sizeof(value), "--");
          snprintf(compact, sizeof(compact), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "Active hrs", value, compact, ROW_ICON_CLOCK,
                         row_h);
        break;
      }
      default: {
        // Floors has no cheap glyph of its own, so the label carries it alone.
        char floors[8];
        if (summary->floors >= 0) {
          snprintf(floors, sizeof(floors), "%d", summary->floors);
        } else {
          snprintf(floors, sizeof(floors), "--");
        }
        y = overview_row(ctx, layout, x, w, y, "Floors", floors, floors, ROW_ICON_NONE, row_h);
        break;
      }
    }
  }

  draw_footer(ctx, layout, true);
}

#define HR_SERIES_HOURS 24
#define HR_LABEL_H 14

/** Today's hourly average bpm as a line; returns the height it used, 0 when it drew nothing. */
static int draw_heart_graph(GContext *ctx, Layout layout, GRect box) {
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
  (void)layout;
  return plot.size.h + HR_LABEL_H;
}

/** Mon-Sun strip: filled dot for a day with exercise, a ring for today, hollow otherwise. */
static void draw_exercise_strip(GContext *ctx, Layout layout, int x, int w, int y) {
  static const char LETTERS[] = "MTWTFSS";
  int mask = health_summary()->exercise_days;
  time_t now = time(NULL);
  struct tm *local = localtime(&now);
  int today = local ? (local->tm_wday + 6) % 7 : -1;
  // The strip keeps fixed sizes: text-size changes already move everything around it.
  GFont font = fonts_get_system_font(layout.big ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14);
  int letter_h = layout.big ? 18 : 14;
  int radius = layout.big ? 3 : 2;
  int cell = w / 7;

  for (int i = 0; i < 7; i++) {
    char letter[2] = {LETTERS[i], 0};
    GPoint dot = GPoint(x + cell * i + cell / 2, y + letter_h + radius + 1);
    graphics_context_set_text_color(ctx, i == today ? s_ink : s_muted);
    graphics_draw_text(ctx, letter, font, GRect(x + cell * i, y, cell, letter_h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
    if (i > today) continue;
    if (mask & (1 << i)) {
      graphics_context_set_fill_color(ctx, s_ink);
      graphics_fill_circle(ctx, dot, radius);
    } else {
      graphics_context_set_stroke_color(ctx, s_muted);
      graphics_context_set_stroke_width(ctx, 1);
      graphics_draw_circle(ctx, dot, radius);
    }
    if (i == today) {
      graphics_context_set_stroke_color(ctx, accent_reading());
      graphics_context_set_stroke_width(ctx, 1);
      graphics_draw_circle(ctx, dot, radius + 2);
    }
  }
}

static void draw_today(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) +
          (layout.big ? 0 : inner.size.h / (layout.tight ? 24 : 16));
  int goal_h = layout.line_small;
  int bar_h = layout.big ? 8 : (layout.tight ? 4 : 6);
  bool have_goal = summary->step_goal > 0 && summary->steps >= 0;

  char number[16];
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
  GPoint icon_at;
  GRect steps_box = figure_layout(number, steps, GRect(x, y, w, steps.height), icon_w, icon_h,
                                  icon_gap, &icon_at);
  icons_draw_steps(ctx, icon_at, icon_h, s_muted, s_background);
  text_box(ctx, number, steps.font, steps_box, s_ink);
  y += steps.height;

  char goal[32];
  if (summary->step_goal > 0) {
    char goal_number[16];
    format_number(goal_number, sizeof(goal_number), summary->step_goal, summary->step_goal >= 10000);
    snprintf(goal, sizeof(goal), "of %s steps", goal_number);
  } else {
    snprintf(goal, sizeof(goal), "goal unknown");
  }

  MetricCell *cells = s_cells;
  int count = today_cells(cells, layout.big);
  int need_rows = (count + 1) / 2;

  // Status plus the Updated line stay reserved, so the grid never reaches them. The compact
  // footer normally collapses them onto one line, including on 180x180.
  char footer_probe[64];
  int footer_lines = footer_line_text(layout, footer_probe, sizeof(footer_probe)) ? 1 : 2;
  int bottom = inner.origin.y + inner.size.h - footer_line_h(layout) * footer_lines;

  // The week strip sits on the footer's shoulder, but only when the stats still fit above it.
  const int row_min = 16;
  int strip_h = layout.big ? 28 : 22;
  if (metric_on(METRIC_EXERCISE_DAYS) && summary->exercise_days >= 0 &&
      bottom - y - (strip_h + 2) >= need_rows * row_min + goal_h) {
    draw_exercise_strip(ctx, layout, x, w, bottom - strip_h);
    bottom -= strip_h + 2;
  }

  // Drop the bar, then the goal line, before letting the grid hide a stat behind +N.
  bool show_bar = have_goal;
  int grid_top = y + goal_h + (show_bar ? bar_h + (layout.big ? 4 : 6) : 0);
  if (bottom - grid_top < need_rows * row_min) {
    show_bar = false;
    grid_top = y + goal_h;
  }
  bool show_goal = true;
  if (bottom - grid_top < need_rows * row_min) {
    show_goal = false;
    grid_top = y;
  }

  if (show_goal) {
    text_box(ctx, goal, small_font(layout.big), GRect(x, y, w, goal_h), s_muted);
  }
  if (show_bar) {
    int percent = (int)(summary->steps * 100 / summary->step_goal);
    if (percent > 100) percent = 100;
    if (percent < 0) percent = 0;
    draw_progress(ctx, GRect(x + w / 6, y + goal_h + 2, w - w / 3, bar_h), percent);
  }

  draw_grid(ctx, layout, x, w, grid_top, bottom, cells, count);

  draw_footer(ctx, layout, true);
}
/** Alternating 1 px columns, so a hatch reads as "different" on a black-and-white screen. */
static void fill_hatch(GContext *ctx, GRect box) {
  graphics_context_set_fill_color(ctx, s_ink);
  for (int px = box.origin.x; px < box.origin.x + box.size.w; px += 2) {
    graphics_fill_rect(ctx, GRect(px, box.origin.y, 1, box.size.h), 0, GCornerNone);
  }
}

/** Proportional stage bar and its legend; returns the y it used up. */
static int draw_sleep_stages(GContext *ctx, Layout layout, int x, int w, int y, int bottom) {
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
      case 1:  // DEEP: hatched
        fill_hatch(ctx, segment);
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
  if (summary->sleep_light >= 0) {
    at += snprintf(legend + at, sizeof(legend) - (size_t)at, "L%d ", summary->sleep_light);
  }
  if (summary->sleep_deep >= 0 && at < (int)sizeof(legend)) {
    at += snprintf(legend + at, sizeof(legend) - (size_t)at, "D%d ", summary->sleep_deep);
  }
  if (summary->sleep_rem >= 0 && at < (int)sizeof(legend)) {
    at += snprintf(legend + at, sizeof(legend) - (size_t)at, "R%d ", summary->sleep_rem);
  }
  if (summary->sleep_awake >= 0 && at < (int)sizeof(legend)) {
    at += snprintf(legend + at, sizeof(legend) - (size_t)at, "A%d ", summary->sleep_awake);
  }
  if (at > 0 && at < (int)sizeof(legend)) legend[at - 1] = '\0';
  if (legend[0]) text_box(ctx, legend, small_font(layout.big), GRect(x, y, w, layout.line_small),
                          s_muted);
  return y + layout.line_small;
}

static void draw_sleep(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) + inner.size.h / 16;
  int bottom = inner.origin.y + inner.size.h - footer_line_h(layout);

  // The moon icon and page dot identify this page; no label row, so big round screens keep
  // enough height for the metric grid.

  char text[24];
  if (summary->sleep_minutes >= 0) {
    format_duration(text, sizeof(text), summary->sleep_minutes);
  } else {
    snprintf(text, sizeof(text), "--");
  }
  Figure duration = duration_figure(layout.big, layout.tight);
  int icon = layout.big ? 24 : 18;
  int icon_gap = layout.big ? 6 : 4;
  GPoint icon_at;
  GRect duration_box = figure_layout(text, duration, GRect(x, y, w, duration.height), icon, icon,
                                     icon_gap, &icon_at);
  icons_draw_sleep(ctx, icon_at, icon, s_muted, s_background);
  text_box(ctx, text, duration.font, duration_box, s_ink);
  y += duration.height;

  if (summary->sleep_efficiency >= 0) {
    snprintf(text, sizeof(text), "Efficiency %d%%", summary->sleep_efficiency);
  } else {
    snprintf(text, sizeof(text), "Efficiency --");
  }
  text_box(ctx, text, body_font(layout.big, layout.tight), GRect(x, y, w, layout.line_body), s_ink);
  y += layout.line_body;

  if (metric_on(METRIC_SLEEP_STAGES)) {
    y = draw_sleep_stages(ctx, layout, x, w, y, bottom);
  }

  MetricCell *cells = s_cells;
  int count = sleep_cells(cells, layout.big);
  draw_grid(ctx, layout, x, w, y, bottom, cells, count);

  draw_footer(ctx, layout, false);
}

#if CAP_BATTERY

// ---------------------------------------------------------------- battery page

// The stored code is the index, so the words live in one table the page and its fallbacks share.
static const char *const BATTERY_WORDS[] = {"",     "High",  "Medium", "Low",
                                            "Empty", "Reconnect"};

static const char *battery_status_text(uint8_t status) {
  return BATTERY_WORDS[status <= BATTERY_STATUS_RECONNECT ? status : 0];
}

static void draw_battery(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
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

  int figure_h = layout.big ? 40 : 32;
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
      text_box(ctx, summary->battery_name, small, GRect(x, y, w, layout.line_small), s_muted);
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
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_rect(ctx, body);
  graphics_context_set_fill_color(ctx, s_ink);
  graphics_fill_rect(ctx, GRect(body.origin.x + body_w, body.origin.y + body_h / 3, 3,
                                body_h / 3),
                     0, GCornerNone);
  if (level > 0) {
    if (level > 100) level = 100;
    int filled = (body_w - 4) * level / 100;
#if defined(PBL_COLOR)
    // Colour watches grade the fill; a mono screen lets its length speak instead.
    graphics_context_set_fill_color(
        ctx, level <= 20 ? GColorRed : level <= 50 ? GColorOrange : GColorGreen);
#else
    graphics_context_set_fill_color(ctx, s_ink);
#endif
    if (filled > 0) {
      graphics_fill_rect(ctx, GRect(body.origin.x + 2, body.origin.y + 2, filled, body_h - 4), 0,
                         GCornerNone);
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
  text_box(ctx, status, small, GRect(x, y, w, layout.line_small), s_ink);
  y += layout.line_small;
  if (y + layout.line_small > bottom) return;

  if (show_sync) {
    char sync[24];
    time_t when = (time_t)summary->battery_sync;
    struct tm *local = when > 0 ? localtime(&when) : NULL;
    if (!local) {
      snprintf(sync, sizeof(sync), "Not synced yet");
    } else {
      snprintf(sync, sizeof(sync), "Synced ");
      // An older day's hour alone would read as today, so only today gets the clock.
      if (storage_day_index(when) == storage_day_index(time(NULL))) {
        format_clock(sync + 7, sizeof(sync) - 7, when);
      } else {
        strftime(sync + 7, sizeof(sync) - 7, "%Y-%m-%d", local);
      }
    }
    text_box(ctx, sync, small, GRect(x, y, w, layout.line_small), s_muted);
  }
}

#endif

static void draw_heart(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) + inner.size.h / 16;

  if (summary->latest_heart_rate > 0) {
    char number[8];
    format_number(number, sizeof(number), summary->latest_heart_rate, false);
    Figure value = number_figure(3, layout.big);
    GFont unit_font = small_font(layout.big);
    int icon = (layout.big ? 24 : 18) + (s_beat_big ? (layout.big ? 6 : 5) : 0);
    int icon_gap = layout.big ? 6 : 4;
    int unit_gap = 4;
    // The figure and its unit are one group, centred as a whole, with the heart beside it.
    GSize figure_size = measure_text(number, value.font, value.height);
    GSize unit_size = measure_text("bpm", unit_font, layout.line_small);
    int group_w = figure_size.w + unit_gap + unit_size.w;
    int group_x = x + (w - group_w) / 2;
    GPoint icon_at;
    icon_at.y = y + (value.height - icon) / 2;
    if (group_x - icon - icon_gap >= x + 2) {
      icon_at.x = group_x - icon - icon_gap;
    } else {
      // A wide figure needs the whole line, so the group centres in what the icon leaves.
      icon_at.x = x + 2;
      group_x = x + icon + icon_gap + (w - icon - icon_gap - group_w) / 2;
    }
    icons_draw_heart(ctx, icon_at, icon, s_muted, s_background);
    // The accent belongs to the BPM figure alone; the unit and every other line stay muted.
    graphics_context_set_text_color(ctx, accent_reading());
    graphics_draw_text(ctx, number, value.font, GRect(group_x, y, group_w, value.height),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    graphics_context_set_text_color(ctx, s_muted);
    graphics_draw_text(ctx, "bpm", unit_font,
                       GRect(group_x + figure_size.w + unit_gap,
                             y + (value.height - layout.line_small) / 2, unit_size.w + 4,
                             layout.line_small),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    y += value.height;

    // The unit now rides with the figure, so this line carries when the reading arrived.
    char updated[32];
    format_updated_ex(updated, sizeof(updated), false);
    GFont line_font = small_font(layout.big);
    const char *stamp = updated;
    char tagged[48];
    if (health_status() == HEALTH_STALE) {
      // A partial fetch keeps the old curve, so the fetch time alone would read as fresh.
      snprintf(tagged, sizeof(tagged), "%s \xC2\xB7 Stale", updated);
      // Drop "Updated" before the tag: the tag is the part that carries the warning.
      if (measure_text(tagged, line_font, layout.line_small).w > w) {
        snprintf(tagged, sizeof(tagged), "%s \xC2\xB7 Stale", updated + 8);
      }
      stamp = tagged;
    }
    text_box(ctx, stamp, line_font, GRect(x, y, w, layout.line_small), s_muted);
    y += layout.line_small;
  } else {
    text_wrapped(ctx, "No recent reading", body_font(layout.big, layout.tight),
                 GRect(x, y, w, layout.line_body * 2), s_ink);
    y += layout.line_body * 2;
  }

  // Provenance keeps one line unless heart and resting came from different devices; the grid
  // fills what is left. An alert bar or the refresh hint takes one line, so split sources cannot
  // make it tall or leave a blank row behind the hint.
  HealthStatus status = health_status();
  bool split_sources = summary->source[0] && summary->resting_source[0] &&
                       strcmp(summary->source, summary->resting_source) != 0;
  bool updating = health_is_updating();
  int provenance_lines = (!status_is_alert() && !updating && split_sources) ? 2 : 1;
  int provenance_h = layout.line_small * provenance_lines;
  int grid_bottom = inner.origin.y + inner.size.h - provenance_h;

  // The day's shape sits above the grid, which keeps at least half the leftover height.
  // The axis labels live inside the graph box, so ask for their row on top of the plot, and
  // keep clear of the page dots on the right.
  int graph_w = w - (show_dots() ? (layout.big ? 14 : 10) : 0);
  int graph_h = (layout.big ? 46 : (layout.tight ? 26 : 32)) + HR_LABEL_H;
  int free = grid_bottom - y;
  if (free < graph_h * 2) graph_h = free / 2;
  int graph_used = graph_h >= HR_LABEL_H + 10
                       ? draw_heart_graph(ctx, layout, GRect(x, y, graph_w, graph_h))
                       : 0;
  // Only the height actually drawn is taken from the grid.
  if (graph_used > 0) y += graph_used + (layout.big ? 6 : 4);

  MetricCell *cells = s_cells;
  int count = heart_cells(cells, layout.big);
  draw_grid(ctx, layout, x, w, y, grid_bottom, cells, count);

  // Provenance names the device that actually sent the readings, or the state this page has
  // no footer for. Auth, offline and error outrank the refresh hint, as in the footer.
  GFont small = small_font(layout.big);
  if (status == HEALTH_AUTH || status == HEALTH_OFFLINE || status == HEALTH_ERROR) {
    draw_status_alert(ctx, layout, GRect(x, grid_bottom, w, provenance_h),
                      status_line_text(layout));
  } else if (updating) {
    text_box(ctx, "Updating...", small, GRect(x, grid_bottom, w, layout.line_small), s_muted);
  } else if (split_sources) {
    char from[36];
    snprintf(from, sizeof(from), "Heart from %s", summary->source);
    text_box(ctx, from, small, GRect(x, grid_bottom, w, layout.line_small), s_muted);
    snprintf(from, sizeof(from), "Resting from %s", summary->resting_source);
    text_box(ctx, from, small,
             GRect(x, grid_bottom + layout.line_small, w, layout.line_small), s_muted);
  } else {
    char from[36];
    const char *source = summary->source[0] ? summary->source : summary->resting_source;
    if (source[0]) {
      snprintf(from, sizeof(from), "From %s", source);
      text_box(ctx, from, small, GRect(x, grid_bottom, w, layout.line_small), s_muted);
    } else {
      text_box(ctx, "Via Google Health", small, GRect(x, grid_bottom, w, layout.line_small), s_muted);
    }
  }
}

static void draw_empty(GContext *ctx, Layout layout) {
  GRect inner = layout.inner;
  int w = inner.size.w;
  int x = inner.origin.x;
  int y = inner.origin.y + header_h(layout) + inner.size.h / 4;

  text_box(ctx, "No data", body_font(layout.big, layout.tight),
           GRect(x, y, w, layout.line_body + 6), s_ink);
  y += layout.line_body + 10;

  // An alert outranks the refresh hint, as it does in the footer.
  if (status_is_alert()) {
    draw_status_alert(ctx, layout, GRect(x, y, w, layout.line_small), status_line_text(layout));
    return;
  }
  // Select works on this screen, so it has to show that it did something.
  if (health_is_updating()) {
    text_box(ctx, "Updating", small_font(layout.big), GRect(x, y, w, layout.line_small), s_muted);
    return;
  }
  text_wrapped(ctx, "Open Pebble settings to connect", small_font(layout.big),
               GRect(x, y, w, 54), s_muted);
}

// ---------------------------------------------------------------- workouts
//
// The phone packs one blob: a count, eight bytes per session, then seven daily rows. The page
// is a week summary; Select opens the session list and a long Select opens the forecast from any
// page. Overlays draw into the same layer, so a held key costs no heap.

#define WORKOUT_ROW_BYTES 8
#define FORECAST_ROW_BYTES 4

typedef enum {
  OVERLAY_NONE,
  OVERLAY_LIST,
  OVERLAY_DETAIL,
  OVERLAY_FORECAST,
} OverlayKind;

static OverlayKind s_overlay;
static int s_sel;
static int s_filter_day;  // -1 all sessions, else a day offset

static const char *WORKOUT_NAMES[] = {
    "", "Walk", "Run", "Bike", "Swim", "Hike", "Weights", "Yoga", "Workout",
};

static uint8_t session_type(const uint8_t *record) {
  return record[0] <= 8 ? record[0] : 8;
}

static const char *session_name(const uint8_t *record) {
  return WORKOUT_NAMES[session_type(record)];
}

static int session_day(const uint8_t *record) {
  return record[1] < WORKOUT_DAYS ? record[1] : 0;
}

static int session_start(const uint8_t *record) {
  return record[2] | (record[3] << 8);
}

static int session_minutes(const uint8_t *record) {
  return record[4];
}

static int session_metres(const uint8_t *record) {
  return record[5] * 100;
}

static int session_calories(const uint8_t *record) {
  return record[6];
}

static int session_hr(const uint8_t *record) {
  return record[7];
}

/** One forecast row, oldest first: steps, active minutes, average BPM. */
static const uint8_t *forecast_row(int day) {
  const uint8_t *rows = workout_forecast();
  return rows ? rows + day * FORECAST_ROW_BYTES : NULL;
}

static void day_label(int offset, char *out, size_t size) {
  if (offset <= 0) {
    snprintf(out, size, "Today");
    return;
  }
  if (offset == 1) {
    snprintf(out, size, "Yesterday");
    return;
  }
  time_t at = time(NULL) - (time_t)offset * 86400;
  struct tm *local = localtime(&at);
  if (local) {
    strftime(out, size, "%a %d", local);
  } else {
    snprintf(out, size, "%d days ago", offset);
  }
}

static void short_day_label(int offset, char *out, size_t size) {
  if (offset <= 0) {
    snprintf(out, size, "Today");
    return;
  }
  time_t at = time(NULL) - (time_t)offset * 86400;
  struct tm *local = localtime(&at);
  if (local) {
    strftime(out, size, "%a", local);
  } else {
    snprintf(out, size, "-%d", offset);
  }
}

static void session_length(int minutes, char *out, size_t size) {
  if (minutes < 60) {
    snprintf(out, size, "%dm", minutes);
  } else {
    snprintf(out, size, "%dh%02d", minutes / 60, minutes % 60);
  }
}

static void session_clock(int minutes_of_day, char *out, size_t size) {
  snprintf(out, size, "%02d:%02d", minutes_of_day / 60, minutes_of_day % 60);
}

/** Sessions that belong to the current filter, newest first. */
static int visible_count(void) {
  int total = 0;
  for (uint8_t i = 0; i < workout_count(); i++) {
    if (s_filter_day < 0 || session_day(workout_record(i)) == s_filter_day) total++;
  }
  return total;
}

static const uint8_t *visible_session(int position) {
  int seen = 0;
  for (uint8_t i = 0; i < workout_count(); i++) {
    const uint8_t *record = workout_record(i);
    if (s_filter_day >= 0 && session_day(record) != s_filter_day) continue;
    if (seen++ == position) return record;
  }
  return NULL;
}

static void draw_workouts(GContext *ctx, Layout layout) {
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout);
  GFont small = small_font(layout.big);

  uint8_t count = workout_count();
  int total = 0;
  for (uint8_t i = 0; i < count; i++) total += session_minutes(workout_record(i));

  char line[32];
  if (!count) {
    text_box(ctx, "No workouts", body_font(layout.big, layout.tight),
             GRect(x, y + inner.size.h / 4, w, layout.line_body + 6), s_ink);
    text_box(ctx, "in the last 7 days", small,
             GRect(x, y + inner.size.h / 4 + layout.line_body + 8, w, layout.line_small), s_muted);
    return;
  }

  session_length(total, line, sizeof(line));
  text_box(ctx, line, body_font(layout.big, layout.tight),
           GRect(x, y, w, layout.line_body + 6), accent_reading());
  y += layout.line_body + 8;

  snprintf(line, sizeof(line), "%d workout%s this week", count, count == 1 ? "" : "s");
  text_box(ctx, line, small, GRect(x, y, w, layout.line_small), s_muted);
  y += layout.line_small + 2;

  const uint8_t *latest = workout_record(0);
  char length[12];
  session_length(session_minutes(latest), length, sizeof(length));
  snprintf(line, sizeof(line), "%s %s", session_name(latest), length);
  text_box(ctx, line, small, GRect(x, y, w, layout.line_small), s_ink);
  y += layout.line_small + 2;

  if (session_metres(latest) > 0) {
    char distance[16];
    format_distance(distance, sizeof(distance), session_metres(latest), true);
    snprintf(line, sizeof(line), "%s \xC2\xB7 %d kcal", distance, session_calories(latest));
    text_box(ctx, line, small, GRect(x, y, w, layout.line_small), s_muted);
    y += layout.line_small;
  }

#if CAP_WORKOUT_OVERLAY
  int hint_top = inner.origin.y + inner.size.h - layout.line_small;
  if (y < hint_top) {
    text_box(ctx, "Hold Select for the week", small,
             GRect(x, hint_top, w, layout.line_small), s_muted);
  }
#endif
}

/** One list row: inverted while selected. */
#if CAP_WORKOUT_OVERLAY

static void draw_row(GContext *ctx, GRect row, const char *text, GFont font, bool selected) {
  if (selected) {
    graphics_context_set_fill_color(ctx, s_ink);
    graphics_fill_rect(ctx, row, 3, GCornersAll);
  }
  graphics_context_set_text_color(ctx, selected ? s_background : s_ink);
  graphics_draw_text(ctx, text, font,
                     GRect(row.origin.x + 4, row.origin.y, row.size.w - 8, row.size.h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

static void draw_list(GContext *ctx, Layout layout) {
  GRect inner = layout.inner;
  if (s_sel >= visible_count()) s_sel = visible_count() - 1;
  if (s_sel < 0) s_sel = 0;
  if (!visible_count()) {
    text_box(ctx, "No workouts", body_font(layout.big, layout.tight), inner, s_muted);
    return;
  }

  int row_h = layout.line_body;
  int rows = inner.size.h / row_h;
  if (rows < 1) rows = 1;
  int first = s_sel - rows / 2;
  if (first < 0) first = 0;
  if (first > visible_count() - rows) first = visible_count() - rows;
  if (first < 0) first = 0;

  for (int position = first; position < visible_count() && position < first + rows; position++) {
    const uint8_t *record = visible_session(position);
    if (!record) break;
    char length[12];
    char text[40];
    session_length(session_minutes(record), length, sizeof(length));
    snprintf(text, sizeof(text), "%s %s", session_name(record), length);
    GRect row = GRect(inner.origin.x, inner.origin.y + position * row_h - first * row_h,
                      inner.size.w, row_h);
    draw_row(ctx, row, text, body_font(layout.big, layout.tight), position == s_sel);
  }
}

static void draw_detail(GContext *ctx, Layout layout) {
  const uint8_t *record = visible_session(s_sel);
  if (!record) {
    text_box(ctx, "No workouts", body_font(layout.big, layout.tight), layout.inner, s_muted);
    return;
  }
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y;
  GFont small = small_font(layout.big);

  text_box(ctx, session_name(record), body_font(layout.big, layout.tight),
           GRect(x, y, w, layout.line_body + 6), s_ink);
  y += layout.line_body + 8;

  char day[16];
  char clock[8];
  day_label(session_day(record), day, sizeof(day));
  session_clock(session_start(record), clock, sizeof(clock));
  char line[32];
  snprintf(line, sizeof(line), "%s \xC2\xB7 %s", day, clock);
  text_box(ctx, line, small, GRect(x, y, w, layout.line_small), s_muted);
  y += layout.line_small + 4;

  char length[12];
  session_length(session_minutes(record), length, sizeof(length));
  snprintf(line, sizeof(line), "Time %s", length);
  text_box(ctx, line, small, GRect(x, y, w, layout.line_small), s_ink);
  y += layout.line_small;

  if (session_metres(record) > 0) {
    char distance[16];
    format_distance(distance, sizeof(distance), session_metres(record), true);
    snprintf(line, sizeof(line), "Distance %s", distance);
    text_box(ctx, line, small, GRect(x, y, w, layout.line_small), s_ink);
    y += layout.line_small;
  }
  if (session_calories(record) > 0) {
    snprintf(line, sizeof(line), "Calories %d", session_calories(record));
    text_box(ctx, line, small, GRect(x, y, w, layout.line_small), s_ink);
    y += layout.line_small;
  }
  if (session_hr(record) > 0) {
    snprintf(line, sizeof(line), "Avg HR %d bpm", session_hr(record));
    text_box(ctx, line, small, GRect(x, y, w, layout.line_small), s_ink);
  }
}

static void draw_forecast(GContext *ctx, Layout layout) {
  if (!workout_forecast()) return;
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  GFont small = small_font(layout.big);

  int title_h = layout.line_small;
  text_box(ctx, "Steps \xC2\xB7 min \xC2\xB7 bpm", small,
           GRect(x, inner.origin.y, w, title_h), s_muted);
  int y = inner.origin.y + title_h;
  int row_h = (inner.size.h - title_h) / WORKOUT_DAYS;
  if (row_h > layout.line_small + 6) row_h = layout.line_small + 6;

  for (int day = 0; day < WORKOUT_DAYS; day++) {
    const uint8_t *row = forecast_row(day);
    if (!row) break;
    int steps = row[0] | (row[1] << 8);
    int offset = WORKOUT_DAYS - 1 - day;
    char label[16];
    char text[32];
    short_day_label(offset, label, sizeof(label));
    snprintf(text, sizeof(text), "%s  %d  %dm  %d", label, steps, row[2], row[3]);
    GRect box = GRect(x, y + day * row_h, w, row_h);
    draw_row(ctx, box, text, small, day == s_sel);
  }
}

static void draw_overlay(GContext *ctx, Layout layout) {
  switch (s_overlay) {
    case OVERLAY_LIST:
      draw_list(ctx, layout);
      break;
    case OVERLAY_DETAIL:
      draw_detail(ctx, layout);
      break;
    case OVERLAY_FORECAST:
      draw_forecast(ctx, layout);
      break;
    default:
      break;
  }
}

static void overlay_open_list(int day) {
  s_overlay = OVERLAY_LIST;
  s_filter_day = day;
  s_sel = 0;
  ui_redraw();
}

static void overlay_open_detail(void) {
  s_overlay = OVERLAY_DETAIL;
  ui_redraw();
}

static void overlay_close(void) {
  s_overlay = OVERLAY_NONE;
  s_filter_day = -1;
  s_sel = 0;
  ui_redraw();
}

static bool overlay_needs_data(void) {
  return s_overlay == OVERLAY_LIST || s_overlay == OVERLAY_DETAIL;
}

#else

// Aplite's 24 KB flash cannot hold the browser; the page still shows the week and latest session.
static void draw_overlay(GContext *ctx, Layout layout) {
  (void)ctx;
  (void)layout;
}

static void overlay_close(void) {
  s_overlay = OVERLAY_NONE;
}

#endif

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
    case PAGE_WORKOUTS:
      draw_workouts(ctx, layout);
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
  if (s_overlay != OVERLAY_NONE) {
    draw_overlay(ctx, layout);
    return;
  }
  draw_header(ctx, layout);
  draw_page_content(ctx, layout, page);
  if (health_has_data()) draw_page_dots(ctx, layout, bounds, page);
}

#if PAGE_ANIMATION
static Layer *page_layer_create(GRect bounds, int page) {
  Layer *layer = layer_create_with_data(bounds, sizeof(int));
  if (!layer) return NULL;
  *(int *)layer_get_data(layer) = page;
  layer_set_update_proc(layer, page_update);
  return layer;
}

/** Ease out with a small settle past the edge, so the page lands rather than stops. */
static const uint16_t TRANSITION_CURVE[9] = {
    0, 300, 560, 760, 900, 990, 1040, 1030, 1024,
};

static void transition_advance(void *data) {
  (void)data;
  s_transition_timer = NULL;
  if (!s_transition_active || !s_next_layer) return;
  s_transition_frame++;
  if (s_transition_frame >= 8) {
    layer_destroy(s_canvas);
    s_canvas = s_next_layer;
    s_next_layer = NULL;
    layer_set_frame(s_canvas, s_transition_bounds);
    s_transition_active = false;
    layer_mark_dirty(s_canvas);
    return;
  }

  int travel = s_transition_axis ? s_transition_bounds.size.w : s_transition_bounds.size.h;
  int progress = TRANSITION_CURVE[s_transition_frame] * 65535 / 1024;
  int moved = progress * travel / 65535;
  GRect current = s_transition_bounds;
  GRect next = s_transition_bounds;
  if (s_transition_axis) {
    current.origin.x = s_transition_dir > 0 ? -moved : moved;
    next.origin.x = s_transition_dir > 0 ? travel - moved : moved - travel;
  } else {
    current.origin.y = s_transition_dir > 0 ? -moved : moved;
    next.origin.y = s_transition_dir > 0 ? travel - moved : moved - travel;
  }
  layer_set_frame(s_canvas, current);
  layer_set_frame(s_next_layer, next);
  s_transition_timer = app_timer_register(TRANSITION_STEP_MS, transition_advance, NULL);
}

static bool transition_start(int axis, int dir) {
  s_transition_bounds = layer_get_unobstructed_bounds(window_get_root_layer(s_window));
  s_next_layer = page_layer_create(s_transition_bounds, s_page);
  if (!s_next_layer) return false;
  layer_add_child(window_get_root_layer(s_window), s_next_layer);
  GRect off = s_transition_bounds;
  if (axis) {
    off.origin.x += dir > 0 ? s_transition_bounds.size.w : -s_transition_bounds.size.w;
  } else {
    off.origin.y += dir > 0 ? s_transition_bounds.size.h : -s_transition_bounds.size.h;
  }
  layer_set_frame(s_next_layer, off);
  s_transition_axis = axis;
  s_transition_dir = dir;
  s_transition_frame = 0;
  s_transition_active = true;
  s_transition_timer = app_timer_register(TRANSITION_STEP_MS, transition_advance, NULL);
  return true;
}

static void transition_stop(void) {
  if (s_transition_timer) {
    app_timer_cancel(s_transition_timer);
    s_transition_timer = NULL;
  }
  s_transition_active = false;
}
#endif

// ---------------------------------------------------------------- input

static bool heart_beat_active(void) {
  return s_canvas && health_has_data() && show_heartbeat() &&
         page_type_at(s_page) == PAGE_HEART && health_summary()->latest_heart_rate > 0;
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
  s_in_beat_callback = false;
}

static void beat_sync(void) {
  int bpm = health_summary()->latest_heart_rate;
  if (!heart_beat_active()) {
    beat_stop();
    return;
  }
  if (bpm > 200) bpm = 200;
  if (s_beat_bpm != bpm) {
    if (s_beat_timer) {
      app_timer_cancel(s_beat_timer);
      s_beat_timer = NULL;
    }
    s_beat_bpm = bpm;
    s_beat_big = true;
    beat_schedule(BEAT_FRAME_MS);
  }
}

void ui_redraw(void) {
  theme_colors();
  if (!s_in_beat_callback) beat_sync();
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

#if CAP_WORKOUT_OVERLAY
/** Up/Down inside an overlay moves the selection; the page never changes there. */
static void overlay_move(int delta) {
  int count = s_overlay == OVERLAY_FORECAST ? WORKOUT_DAYS : visible_count();
  if (count <= 0) return;
  s_sel += delta;
  if (s_sel < 0) s_sel = 0;
  if (s_sel >= count) s_sel = count - 1;
  ui_redraw();
}
#endif

static void change_page(int delta, int axis) {
  int count = page_count();
  if (count <= 1) return;
  s_overlay = OVERLAY_NONE;
  s_filter_day = -1;
  s_sel = 0;
#if PAGE_ANIMATION
  // Finish the current slide before starting another; a queued stack of slides feels broken.
  if (s_transition_active) return;
#endif
  int to = (s_page + delta) % count;
  if (to < 0) to += count;
  s_page = to;
#if PAGE_ANIMATION
  if (health_has_data() && transition_start(axis, delta > 0 ? 1 : -1)) {
    ui_redraw();
    return;
  }
#endif
  if (s_canvas) *(int *)layer_get_data(s_canvas) = s_page;
  ui_redraw();
}

static void up_click(ClickRecognizerRef recognizer, void *context) {
#if CAP_WORKOUT_OVERLAY
  if (s_overlay != OVERLAY_NONE) {
    overlay_move(-1);
    return;
  }
#endif
  change_page(-1, 0);
}

static void down_click(ClickRecognizerRef recognizer, void *context) {
#if CAP_WORKOUT_OVERLAY
  if (s_overlay != OVERLAY_NONE) {
    overlay_move(1);
    return;
  }
#endif
  change_page(1, 0);
}

static void select_click(ClickRecognizerRef recognizer, void *context) {
#if CAP_WORKOUT_OVERLAY
  if (s_overlay == OVERLAY_LIST) {
    if (visible_count() > 0) overlay_open_detail();
    return;
  }
  if (s_overlay == OVERLAY_DETAIL) {
    s_overlay = OVERLAY_LIST;
    ui_redraw();
    return;
  }
  if (s_overlay == OVERLAY_FORECAST) {
    overlay_open_list(WORKOUT_DAYS - 1 - s_sel);
    return;
  }
#endif
#if CAP_WORKOUT_OVERLAY
  if (page_type_at(s_page) == PAGE_WORKOUTS && workout_count() > 0) {
    overlay_open_list(-1);
    return;
  }
#endif
  health_refresh();
}

#if CAP_WORKOUT_OVERLAY
static void select_long_click(ClickRecognizerRef recognizer, void *context) {
  if (!workout_forecast()) return;
  s_overlay = OVERLAY_FORECAST;
  s_sel = WORKOUT_DAYS - 1;
  ui_redraw();
}
#endif

static void back_click(ClickRecognizerRef recognizer, void *context) {
  if (s_overlay == OVERLAY_DETAIL) {
    s_overlay = OVERLAY_LIST;
    ui_redraw();
    return;
  }
  if (s_overlay != OVERLAY_NONE) {
    overlay_close();
    return;
  }
  window_stack_pop(true);
}

static void battery_handler(BatteryChargeState state) {
  ui_redraw();
}

static void tick_handler(struct tm *tick_time, TimeUnits units) {
  ui_redraw();
}

static void click_config(void *context) {
  window_single_click_subscribe(BUTTON_ID_UP, up_click);
  window_single_click_subscribe(BUTTON_ID_DOWN, down_click);
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
  window_single_click_subscribe(BUTTON_ID_BACK, back_click);
#if CAP_WORKOUT_OVERLAY
  window_long_click_subscribe(BUTTON_ID_SELECT, 400, select_long_click, NULL);
#endif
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

  if (adx > ady && adx >= 30 && horizontal) {
    change_page(dx < 0 ? 1 : -1, 1);
    return;
  }
  // A swipe up is a negative dy; it lands on the next page, like Down.
  if (ady > adx && ady >= 30 && vertical) {
    change_page(dy < 0 ? 1 : -1, 0);
    return;
  }
  // Anything that moved is not a tap, so a rejected swipe never refreshes.
  if (adx >= 20 || ady >= 20) return;
  if (summary->tap == 2) return;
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
  s_canvas = layer_create_with_data(bounds, sizeof(int));
  *(int *)layer_get_data(s_canvas) = s_page;
  layer_set_update_proc(s_canvas, page_update);
  layer_add_child(root, s_canvas);
}

static void window_unload(Window *window) {
  layer_destroy(s_canvas);
  s_canvas = NULL;
#if PAGE_ANIMATION
  if (s_next_layer) {
    layer_destroy(s_next_layer);
    s_next_layer = NULL;
  }
#endif
}

void ui_init(void) {
  theme_colors();
  s_window = window_create();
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
  beat_stop();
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
