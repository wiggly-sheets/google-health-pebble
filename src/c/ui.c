#include <pebble.h>

#include "ui.h"
#include "health.h"

// Three pages, wrap-around. Every coordinate below comes from the layer bounds: the same code has
// to work from 144x168 up to 260x260, round or square.
#define PAGE_COUNT 3

typedef enum {
  PAGE_TODAY,
  PAGE_SLEEP,
  PAGE_HEART,
} PageType;

static Window *s_window;
static Layer *s_canvas;
static int s_page;

// Colours are derived at draw time from the stored theme and accent, so a settings change only
// needs a redraw.
static GColor s_ink = GColorWhite;
static GColor s_muted = GColorWhite;
static GColor s_accent = GColorWhite;
static GColor s_background = GColorBlack;
static GColor s_background_applied;
static bool s_background_set;

static bool theme_is_light(void) {
  return health_summary()->theme == 2;
}

static GColor accent_color(uint8_t accent) {
#if defined(PBL_COLOR)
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
  s_background = light ? GColorWhite : GColorBlack;
  s_ink = light ? GColorBlack : GColorWhite;
#if defined(PBL_COLOR)
  s_muted = light ? GColorDarkGray : GColorLightGray;
#else
  s_muted = s_ink;
#endif
  s_accent = accent_color(health_summary()->accent);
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

/** Page drawn at a position in the configured order; bad letters fall back to Today. */
static PageType page_type_at(int index) {
  switch (health_summary()->page_order[index]) {
    case 'S':
      return PAGE_SLEEP;
    case 'H':
      return PAGE_HEART;
    default:
      return PAGE_TODAY;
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

static GFont small_font(bool big) {
  return fonts_get_system_font(big ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14);
}

static GFont body_font(bool big, bool tight) {
  if (big) return fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD);
  if (tight) return fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD);
  return fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD);
}

typedef struct {
  GFont font;
  int height;
} Figure;

/** LECO figures shrink by one step for five digits, so 10000 steps still fit 144x168. */
static Figure number_figure(int digits, bool big) {
  if (big) {
    if (digits >= 5) {
      return (Figure){fonts_get_system_font(FONT_KEY_LECO_36_BOLD_NUMBERS), 46};
    }
    return (Figure){fonts_get_system_font(FONT_KEY_LECO_42_NUMBERS), 52};
  }
  if (digits >= 5) {
    return (Figure){fonts_get_system_font(FONT_KEY_LECO_32_BOLD_NUMBERS), 40};
  }
  return (Figure){fonts_get_system_font(FONT_KEY_LECO_36_BOLD_NUMBERS), 46};
}

/** "7h 32m" contains letters, so it needs a proportional face; LECO is digits only. */
static Figure duration_figure(bool big, bool tight) {
  (void)tight;
  if (big) return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_28_BOLD), 34};
  return (Figure){fonts_get_system_font(FONT_KEY_GOTHIC_24_BOLD), 28};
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

static void format_updated(char *out, size_t size) {
  const Summary *summary = health_summary();
  if (summary->updated_at == 0) {
    snprintf(out, size, "Updated --");
    return;
  }
  char clock[8];
  format_clock(clock, sizeof(clock), (time_t)summary->updated_at);
  long age = (long)(time(NULL) - summary->updated_at);
  int minutes = age > 0 ? (int)(age / 60) : 0;
  if (minutes >= 1) {
    snprintf(out, size, "Updated %s %dm", clock, minutes);
  } else {
    snprintf(out, size, "Updated %s", clock);
  }
}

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
  return (Layout){
      .inner = inner,
      .inset = inset,
      .big = big,
      .tight = tight,
      .line_small = big ? 22 : 18,
      .line_body = big ? 28 : (tight ? 18 : 22),
  };
}

/** Header keeps the time and battery off the data pages; hidden rows and 180x180 reserve none. */
static int header_h(Layout layout) {
  if (layout.inner.size.h < 150) return 0;
  if (!show_time() && !show_battery()) return 0;
  return layout.big ? 22 : 16;
}

static int footer_line_h(Layout layout) {
  return layout.big ? 22 : layout.line_small;
}

static const char *status_line_text(Layout layout) {
  const char *text = health_status_text();
  // Only the narrowest round screen cannot hold the full sentence on one line.
  if (layout.inner.size.w < 130 && strcmp(text, "Reconnect in settings") == 0) return "Reconnect";
  return text;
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

  text_box(ctx, status_line_text(layout), font, status, s_ink);
  if (with_updated) {
    char text[32];
    format_updated(text, sizeof(text));
    text_box(ctx, text, font, GRect(inner.origin.x, status_top - height, inner.size.w, height),
             s_muted);
  }
}

/** Three dots down the right gutter show the page without stealing width from the text. */
static void draw_page_dots(GContext *ctx, Layout layout, GRect bounds) {
  if (!show_dots()) return;
  int radius = layout.big ? 3 : 2;
  int gap = radius * 4;
  int cx = bounds.size.w - PBL_IF_ROUND_ELSE(layout.inset / 2, radius + 2);
  int cy = bounds.size.h / 2;
  graphics_context_set_stroke_color(ctx, s_muted);
  graphics_context_set_fill_color(ctx, s_ink);
  graphics_context_set_stroke_width(ctx, 1);
  for (int i = 0; i < PAGE_COUNT; i++) {
    GPoint dot = GPoint(cx, cy + (i - PAGE_COUNT / 2) * gap);
    if (i == s_page) {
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

static void draw_today(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) + inner.size.h / (layout.tight ? 24 : 16);
  int goal_h = layout.big ? 22 : 18;
  int bar_h = layout.big ? 8 : (layout.tight ? 4 : 6);
  int azm_h = layout.line_body;

  char number[16];
  int digits = 0;
  if (summary->steps >= 0) {
    digits = format_number(number, sizeof(number), summary->steps, summary->steps >= 10000);
  } else {
    snprintf(number, sizeof(number), "--");
  }
  Figure steps = number_figure(digits, layout.big);
  text_box(ctx, number, steps.font, GRect(x, y, w, steps.height), s_ink);
  y += steps.height;

  char goal[32];
  if (summary->step_goal > 0) {
    char goal_number[16];
    format_number(goal_number, sizeof(goal_number), summary->step_goal, summary->step_goal >= 10000);
    snprintf(goal, sizeof(goal), "of %s steps", goal_number);
  } else {
    snprintf(goal, sizeof(goal), "goal unknown");
  }
  text_box(ctx, goal, small_font(layout.big), GRect(x, y, w, goal_h), s_muted);
  y += goal_h;

  if (summary->step_goal > 0 && summary->steps >= 0) {
    int percent = (int)(summary->steps * 100 / summary->step_goal);
    if (percent > 100) percent = 100;
    if (percent < 0) percent = 0;
    GRect bar = GRect(x + w / 6, y + 2, w - w / 3, bar_h);
    draw_progress(ctx, bar, percent);
    y += bar_h + (layout.big ? 10 : 6);
  }

  char azm[24];
  if (summary->active_zone_minutes < 0) {
    snprintf(azm, sizeof(azm), "AZM --");
  } else if (layout.big) {
    snprintf(azm, sizeof(azm), "Active zone %d min", summary->active_zone_minutes);
  } else {
    snprintf(azm, sizeof(azm), "AZM %d", summary->active_zone_minutes);
  }
  text_box(ctx, azm, body_font(layout.big, layout.tight), GRect(x, y, w, azm_h), s_ink);

  draw_footer(ctx, layout, true);
}

static void draw_sleep(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) + inner.size.h / 16;

  text_box(ctx, "Last sleep", small_font(layout.big), GRect(x, y, w, layout.line_small), s_muted);
  y += layout.line_small;

  char text[24];
  if (summary->sleep_minutes >= 0) {
    format_duration(text, sizeof(text), summary->sleep_minutes);
  } else {
    snprintf(text, sizeof(text), "--");
  }
  Figure duration = duration_figure(layout.big, layout.tight);
  text_box(ctx, text, duration.font, GRect(x, y, w, duration.height), s_ink);
  y += duration.height;

  if (summary->sleep_efficiency >= 0) {
    snprintf(text, sizeof(text), "Efficiency %d%%", summary->sleep_efficiency);
  } else {
    snprintf(text, sizeof(text), "Efficiency --");
  }
  text_box(ctx, text, body_font(layout.big, layout.tight), GRect(x, y, w, layout.line_body), s_ink);

  draw_footer(ctx, layout, false);
}

static void draw_heart(GContext *ctx, Layout layout) {
  const Summary *summary = health_summary();
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout) + inner.size.h / 16;
  char text[24];

  if (summary->latest_heart_rate > 0) {
    char number[8];
    format_number(number, sizeof(number), summary->latest_heart_rate, false);
    Figure value = number_figure(3, layout.big);
    // The accent belongs to the BPM figure alone; every other line stays ink.
    text_box(ctx, number, value.font, GRect(x, y, w, value.height), s_accent);
    y += value.height;

    char clock[8];
    format_clock(clock, sizeof(clock), (time_t)summary->updated_at);
    snprintf(text, sizeof(text), "bpm, updated %s", clock);
    text_box(ctx, text, small_font(layout.big), GRect(x, y, w, layout.line_small), s_muted);
    y += layout.line_small;
  } else {
    text_wrapped(ctx, "No recent reading", body_font(layout.big, layout.tight),
                 GRect(x, y, w, layout.line_body * 2), s_ink);
    y += layout.line_body * 2;
  }

  if (summary->resting_heart_rate > 0) {
    snprintf(text, sizeof(text), "Resting %d", summary->resting_heart_rate);
  } else {
    snprintf(text, sizeof(text), "Resting --");
  }
  text_box(ctx, text, body_font(layout.big, layout.tight), GRect(x, y, w, layout.line_body), s_ink);
  y += layout.line_body;

  // Provenance names the device that actually sent the heart readings, or the state the
  // footer cannot show on this page.
  HealthStatus status = health_status();
  GFont small = small_font(layout.big);
  GRect line = GRect(x, y + (layout.tight ? 0 : 2), w, layout.line_small * 2);
  if (health_is_updating()) {
    text_box(ctx, "Updating...", small, line, s_muted);
  } else if (status == HEALTH_AUTH || status == HEALTH_OFFLINE || status == HEALTH_ERROR) {
    text_wrapped(ctx, health_status_text(), small, line, s_ink);
  } else if (summary->source[0] && summary->resting_source[0] &&
             strcmp(summary->source, summary->resting_source) != 0) {
    char text[36];
    snprintf(text, sizeof(text), "Heart from %s", summary->source);
    text_box(ctx, text, small, GRect(x, y, w, layout.line_small), s_muted);
    snprintf(text, sizeof(text), "Resting from %s", summary->resting_source);
    text_box(ctx, text, small, GRect(x, y + layout.line_small, w, layout.line_small), s_muted);
  } else {
    char text[36];
    const char *source = summary->source[0] ? summary->source : summary->resting_source;
    if (source[0]) {
      snprintf(text, sizeof(text), "From %s", source);
      text_wrapped(ctx, text, small, line, s_muted);
    } else {
      text_box(ctx, "Via Google Health", small, line, s_muted);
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

  const char *hint = health_status() == HEALTH_OFFLINE ? "Phone not connected"
                                                       : "Open Pebble settings to connect";
  text_wrapped(ctx, hint, small_font(layout.big), GRect(x, y, w, 54), s_muted);
}

static void canvas_update(Layer *layer, GContext *ctx) {
  theme_colors();
  Layout layout = layout_for(layer_get_bounds(layer));
  draw_header(ctx, layout);

  if (!health_has_data()) {
    draw_empty(ctx, layout);
    return;
  }
  switch (page_type_at(s_page)) {
    case PAGE_TODAY:
      draw_today(ctx, layout);
      break;
    case PAGE_SLEEP:
      draw_sleep(ctx, layout);
      break;
    default:
      draw_heart(ctx, layout);
      break;
  }
  draw_page_dots(ctx, layout, layer_get_bounds(layer));
}

// ---------------------------------------------------------------- input

void ui_redraw(void) {
  theme_colors();
  if (s_window && (!s_background_set || !gcolor_equal(s_background, s_background_applied))) {
    window_set_background_color(s_window, s_background);
    s_background_applied = s_background;
    s_background_set = true;
  }
  if (s_canvas) layer_mark_dirty(s_canvas);
}

static void set_page(int page) {
  s_page = (page + PAGE_COUNT) % PAGE_COUNT;
  ui_redraw();
}

static void up_click(ClickRecognizerRef recognizer, void *context) {
  set_page(s_page - 1);
}

static void down_click(ClickRecognizerRef recognizer, void *context) {
  set_page(s_page + 1);
}

static void select_click(ClickRecognizerRef recognizer, void *context) {
  health_refresh();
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
}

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
    set_page(dx < 0 ? s_page + 1 : s_page - 1);
    return;
  }
  // A swipe up is a negative dy; it lands on the next page, like Down.
  if (ady > adx && ady >= 30 && vertical) {
    set_page(dy < 0 ? s_page + 1 : s_page - 1);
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

// Some platforms compile touch_service_subscribe down to (0).

// ---------------------------------------------------------------- app

static void window_load(Window *window) {
  Layer *root = window_get_root_layer(window);
  s_canvas = layer_create(layer_get_bounds(root));
  layer_set_update_proc(s_canvas, canvas_update);
  layer_add_child(root, s_canvas);
}

static void window_unload(Window *window) {
  layer_destroy(s_canvas);
  s_canvas = NULL;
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
  (void)touch_service_subscribe(touch_event, NULL);
  window_stack_push(s_window, true);
}

void ui_deinit(void) {
  tick_timer_service_unsubscribe();
  battery_state_service_unsubscribe();
  (void)touch_service_unsubscribe();
  window_destroy(s_window);
  s_window = NULL;
}
