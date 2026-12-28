#include <pebble.h>

#include <string.h>

#include "workouts.h"

#include "caps.h"
#include "storage.h"

// ---------------------------------------------------------------- workouts
//
// The phone packs one blob: a version byte, a count, ten bytes per session, then seven daily rows. The page
// is a week summary; Select opens the session list and a long Select opens the forecast from any
// page. Overlays draw into the same layer, so a held key costs no heap.

typedef enum {
  OVERLAY_NONE,
  OVERLAY_LIST,
  OVERLAY_DETAIL,
  OVERLAY_FORECAST,
} OverlayKind;

static OverlayKind s_overlay;
static int s_sel;
static int s_filter_day;  // -1 all sessions, else a day offset
static char s_forecast_texts[WORKOUT_DAYS][24];  // Own buffer, outside the storage blob/scratch union.
static bool s_forecast_empty;
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
static uint8_t s_forecast_cache[WORKOUT_FORECAST_BYTES];
static int s_forecast_day = -1;
#endif

static bool forecast_has_data(void);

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
  WorkoutSession decoded;
  workout_decode_record(record, &decoded);
  return decoded.dayOffset;
}

static int session_start(const uint8_t *record) {
  WorkoutSession decoded;
  workout_decode_record(record, &decoded);
  return decoded.startMin;
}

static int session_minutes(const uint8_t *record) {
  WorkoutSession decoded;
  workout_decode_record(record, &decoded);
  return decoded.durationMin;
}

static int session_metres(const uint8_t *record) {
  WorkoutSession decoded;
  workout_decode_record(record, &decoded);
  return decoded.metres;
}

static int session_calories(const uint8_t *record) {
  WorkoutSession decoded;
  workout_decode_record(record, &decoded);
  return decoded.kcal;
}

#if !PBL_PLATFORM_APLITE
static int session_hr(const uint8_t *record) {
  WorkoutSession decoded;
  workout_decode_record(record, &decoded);
  return decoded.avgHr;
}
#endif

static void offset_label(int offset, bool short_form, char *out, size_t size) {
  if (offset <= 0) {
    snprintf(out, size, "Today");
    return;
  }
  if (!short_form && offset == 1) {
    snprintf(out, size, "Yesterday");
    return;
  }
  time_t now = time(NULL);
  struct tm *local = localtime(&now);
  if (short_form && local) {
    // Weekday by table: no mktime/strftime needed for the short form (DST cannot change a weekday count).
    static const char *const days[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
    snprintf(out, size, "%s", days[(local->tm_wday - offset + 7) % 7]);
    return;
  }
  if (local) {
    struct tm day = *local;
    day.tm_mday -= offset;
    day.tm_isdst = -1;  // let mktime pick the DST rule for the target date
    time_t shifted = mktime(&day);
    struct tm *then = shifted != (time_t)-1 ? localtime(&shifted) : NULL;
    if (then) {
      strftime(out, size, short_form ? "%a" : "%a %d", then);
      return;
    }
  }
  if (short_form) {
    snprintf(out, size, "-%d", offset);
  } else {
    snprintf(out, size, "%d days ago", offset);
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

void workouts_draw(GContext *ctx, Layout layout) {
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout);
  GFont small = small_font(layout.big);

  uint8_t count = workout_count();
  int total = 0;
  for (uint8_t i = 0; i < count; i++) total += session_minutes(workout_record(i));

  char line[32];
#if CAP_LOOK
  int text_w = w - (layout.big ? 14 : 10);
#endif
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  uint8_t active_days = 0;
  for (int day = 0; day < 7; day++) {
    uint16_t fsteps = 0;
    uint16_t factive = 0;
    uint8_t fhr = 0;
    if (workout_forecast_row((uint8_t)day, &fsteps, &factive, &fhr) &&
        (fsteps > 0 || factive > 0)) {
      active_days |= (uint8_t)(1u << day);
    }
  }
#endif
  if (!count) {
    const char *none = "No workouts";
    const char *span = "in the last 7 days";
#if CAP_LOOK
    int base_y = y + inner.size.h / 4;
    int hint_top = inner.origin.y + inner.size.h - layout.line_small;
    int span_y = base_y + layout.line_body + 8;
    text_box(ctx, none, ui_fit_body_font(none, layout.big, layout.tight, text_w, layout.line_body + 6),
             GRect(x, base_y, w, layout.line_body + 6), ui_ink());
    if (!ui_status_is_alert() || span_y + layout.line_small <= hint_top) {
      text_box(ctx, span, ui_fit_small_font(span, layout.big, text_w, layout.line_small),
               GRect(x, span_y, w, layout.line_small), ui_muted());
    }
    if (ui_status_is_alert()) {
      const char *alert = ui_status_line_text(layout);
      text_box(ctx, alert, ui_fit_small_font(alert, layout.big, text_w, layout.line_small),
               GRect(x, hint_top, w, layout.line_small), ui_ink());
    }
#else
    text_box(ctx, none, body_font(layout.big, layout.tight),
             GRect(x, y + inner.size.h / 4, w, layout.line_body + 6), ui_ink());
    text_box(ctx, span, small,
             GRect(x, y + inner.size.h / 4 + layout.line_body + 8, w, layout.line_small), ui_muted());
    if (ui_status_is_alert()) {
      int hint_top = inner.origin.y + inner.size.h - layout.line_small;
      text_box(ctx, ui_status_line_text(layout), small,
               GRect(x, hint_top, w, layout.line_small), ui_ink());
    }
#endif
    return;
  }

#if CAP_LOOK
  int hint_top = inner.origin.y + inner.size.h - layout.line_small;
  int content_bottom = (ui_status_is_alert() || forecast_has_data()) ? hint_top
                                                                   : inner.origin.y + inner.size.h;
#endif

#if CAP_LOOK
  if (y + layout.line_body + 6 <= content_bottom)
#endif
  {
    session_length(total, line, sizeof(line));
    text_box(ctx, line, body_font(layout.big, layout.tight),
             GRect(x, y, w, layout.line_body + 6),
#if CAP_LOOK
             ui_high_contrast() ? ui_ink() : accent_reading());
#else
             accent_reading());
#endif
    y += layout.line_body + 8;
  }

#if CAP_LOOK
  if (y + layout.line_small + 2 <= content_bottom)
#endif
  {
    snprintf(line, sizeof(line), "%d workout%s this week", count, count == 1 ? "" : "s");
#if CAP_LOOK
    text_box(ctx, line, ui_fit_small_font(line, layout.big, text_w, layout.line_small),
             GRect(x, y, w, layout.line_small), ui_muted());
#else
    text_box(ctx, line, small, GRect(x, y, w, layout.line_small), ui_muted());
#endif
    y += layout.line_small + 2;
  }

  const uint8_t *latest = workout_record(0);
  char length[12];
  session_length(session_minutes(latest), length, sizeof(length));
  snprintf(line, sizeof(line), "%s %s", session_name(latest), length);
#if CAP_LOOK
  if (y + layout.line_small + 2 <= content_bottom) {
    text_box(ctx, line, ui_fit_small_font(line, layout.big, text_w, layout.line_small),
             GRect(x, y, w, layout.line_small), ui_ink());
    y += layout.line_small + 2;
  }
#else
  text_box(ctx, line, small, GRect(x, y, w, layout.line_small), ui_ink());
  y += layout.line_small + 2;
#endif

#if CAP_LOOK
  if (session_metres(latest) > 0 && y + layout.line_small <= content_bottom) {
    char distance[16];
    format_distance(distance, sizeof(distance), session_metres(latest), true);
    snprintf(line, sizeof(line), "%s \xC2\xB7 %d kcal", distance, session_calories(latest));
    text_box(ctx, line, ui_fit_small_font(line, layout.big, text_w, layout.line_small),
             GRect(x, y, w, layout.line_small), ui_muted());
    y += layout.line_small;
  }
#else
  if (session_metres(latest) > 0) {
    char distance[16];
    format_distance(distance, sizeof(distance), session_metres(latest), true);
    snprintf(line, sizeof(line), "%s \xC2\xB7 %d kcal", distance, session_calories(latest));
    text_box(ctx, line, small, GRect(x, y, w, layout.line_small), ui_muted());
    y += layout.line_small;
  }
  int hint_top = inner.origin.y + inner.size.h - layout.line_small;
#endif

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  if (active_days && y + layout.line_small + 4 <= content_bottom) {
    int dot_r = layout.big ? 3 : 2;
    int dot_gap = layout.big ? 12 : 9;
    int dots_w = 6 * dot_gap + dot_r * 2;
    int dot_x = x + w - dots_w - (layout.big ? 14 : 10);
    if (dot_x < x) dot_x = x;
    int dot_cy = y + layout.line_small / 2;
    for (int day = 0; day < 7; day++) {
      GPoint center = GPoint(dot_x + day * dot_gap + dot_r, dot_cy);
      if (active_days & (1u << day)) {
        graphics_context_set_fill_color(ctx, day == 6 ? accent_reading() : ui_ink());
        graphics_fill_circle(ctx, center, dot_r);
      } else {
        graphics_context_set_stroke_color(ctx, ui_muted());
        graphics_draw_circle(ctx, center, dot_r);
      }
    }
    y += layout.line_small + 2;
  }
#endif

#if CAP_LOOK
  if (hint_top >= inner.origin.y) {
    if (ui_status_is_alert()) {
      const char *alert = ui_status_line_text(layout);
      text_box(ctx, alert, ui_fit_small_font(alert, layout.big, text_w, layout.line_small),
               GRect(x, hint_top, w, layout.line_small), ui_ink());
    } else if (forecast_has_data()) {
      const char *hint = "Hold Select for the week";
      text_box(ctx, hint, ui_fit_small_font(hint, layout.big, text_w, layout.line_small),
               GRect(x, hint_top, w, layout.line_small), ui_muted());
    }
  }
#else
  if (y < hint_top) {
    if (ui_status_is_alert()) {
      text_box(ctx, ui_status_line_text(layout), small,
               GRect(x, hint_top, w, layout.line_small), ui_ink());
    } else if (forecast_has_data()) {
      text_box(ctx, "Hold Select for the week", small,
               GRect(x, hint_top, w, layout.line_small), ui_muted());
    }
  }
#endif
}

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
static void draw_workout_icon(GContext *ctx, GPoint center, int size, uint8_t type, GColor ink,
                              GColor bg) {
  int r = size / 2;
  graphics_context_set_stroke_color(ctx, ink);
  graphics_context_set_fill_color(ctx, ink);
  graphics_context_set_stroke_width(ctx, 1);
  switch (type) {
    case 2:
      graphics_fill_circle(ctx, GPoint(center.x + 1, center.y - r + 2), 2);
      graphics_draw_line(ctx, GPoint(center.x - r + 2, center.y + r - 2),
                         GPoint(center.x + 1, center.y + 1));
      graphics_draw_line(ctx, GPoint(center.x + 1, center.y + 1),
                         GPoint(center.x + r - 2, center.y + r - 2));
      graphics_draw_line(ctx, GPoint(center.x + 1, center.y), GPoint(center.x + r - 2, center.y - 2));
      graphics_draw_line(ctx, GPoint(center.x, center.y), GPoint(center.x - r + 1, center.y - 1));
      break;
    case 1:
      graphics_fill_circle(ctx, GPoint(center.x, center.y - r + 2), 2);
      graphics_draw_line(ctx, GPoint(center.x, center.y - r + 4), GPoint(center.x, center.y + 1));
      graphics_draw_line(ctx, GPoint(center.x, center.y + 1), GPoint(center.x - 2, center.y + r - 1));
      graphics_draw_line(ctx, GPoint(center.x, center.y + 1), GPoint(center.x + 2, center.y + r - 1));
      graphics_draw_line(ctx, GPoint(center.x, center.y - r + 5), GPoint(center.x - 3, center.y));
      graphics_draw_line(ctx, GPoint(center.x, center.y - r + 5), GPoint(center.x + 3, center.y));
      break;
    case 3:
      graphics_draw_circle(ctx, GPoint(center.x - r + 3, center.y + 2), r - 3);
      graphics_draw_circle(ctx, GPoint(center.x + r - 3, center.y + 2), r - 3);
      graphics_draw_line(ctx, GPoint(center.x - r + 3, center.y + 2), GPoint(center.x, center.y - 2));
      graphics_draw_line(ctx, GPoint(center.x, center.y - 2), GPoint(center.x + r - 4, center.y));
      graphics_draw_line(ctx, GPoint(center.x, center.y - 2), GPoint(center.x + 1, center.y + 2));
      graphics_draw_line(ctx, GPoint(center.x - 3, center.y + 2), GPoint(center.x + 1, center.y + 2));
      break;
    case 4:
      graphics_draw_line(ctx, GPoint(center.x - r + 1, center.y), GPoint(center.x, center.y - 2));
      graphics_draw_line(ctx, GPoint(center.x, center.y - 2), GPoint(center.x + r - 1, center.y));
      graphics_draw_line(ctx, GPoint(center.x - r + 1, center.y + 3), GPoint(center.x, center.y + 1));
      graphics_draw_line(ctx, GPoint(center.x, center.y + 1), GPoint(center.x + r - 1, center.y + 3));
      break;
    case 5:
      graphics_draw_line(ctx, GPoint(center.x - r + 1, center.y + r - 2),
                         GPoint(center.x - 1, center.y - r + 1));
      graphics_draw_line(ctx, GPoint(center.x - 1, center.y - r + 1),
                         GPoint(center.x + r - 1, center.y + r - 2));
      graphics_draw_line(ctx, GPoint(center.x - r + 1, center.y + r - 2),
                         GPoint(center.x + r - 1, center.y + r - 2));
      graphics_draw_line(ctx, GPoint(center.x + 1, center.y + r - 2), GPoint(center.x + r - 2, center.y));
      break;
    case 6:
      graphics_draw_line(ctx, GPoint(center.x - r + 2, center.y), GPoint(center.x + r - 2, center.y));
      graphics_fill_rect(ctx, GRect(center.x - r + 1, center.y - r + 3, 3, size - 6), 1, GCornersAll);
      graphics_fill_rect(ctx, GRect(center.x + r - 4, center.y - r + 3, 3, size - 6), 1, GCornersAll);
      graphics_fill_rect(ctx, GRect(center.x - r + 4, center.y - r + 4, 2, size - 8), 0, GCornerNone);
      graphics_fill_rect(ctx, GRect(center.x + r - 6, center.y - r + 4, 2, size - 8), 0, GCornerNone);
      break;
    case 7:
      graphics_fill_circle(ctx, GPoint(center.x, center.y - r + 3), 2);
      graphics_draw_line(ctx, GPoint(center.x, center.y - r + 5), GPoint(center.x, center.y + 1));
      graphics_draw_line(ctx, GPoint(center.x - r + 2, center.y + 3), GPoint(center.x + r - 2, center.y + 3));
      graphics_draw_line(ctx, GPoint(center.x - r + 2, center.y + 3),
                         GPoint(center.x - 2, center.y + r - 2));
      graphics_draw_line(ctx, GPoint(center.x + r - 2, center.y + 3),
                         GPoint(center.x + 2, center.y + r - 2));
      break;
    default:
      graphics_fill_circle(ctx, center, r - 2);
      break;
  }
  (void)bg;
}
#endif

/** One list row: inverted while selected. */
static void draw_row(GContext *ctx, GRect row, const char *text, GFont font, bool selected) {
  if (selected) {
    graphics_context_set_fill_color(ctx, ui_ink());
    graphics_fill_rect(ctx, row, 3, GCornersAll);
  }
  graphics_context_set_text_color(ctx, selected ? ui_background_color() : ui_ink());
  graphics_draw_text(ctx, text, font,
                     GRect(row.origin.x + 4, row.origin.y, row.size.w - 8, row.size.h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

static void draw_list(GContext *ctx, Layout layout) {
  GRect inner = layout.inner;
  int count = visible_count();
  if (s_sel >= count) s_sel = count - 1;
  if (s_sel < 0) s_sel = 0;
  if (!count) {
    text_box(ctx, "No workouts", body_font(layout.big, layout.tight), inner, ui_muted());
    return;
  }

  int row_h = layout.line_body;
  int rows = inner.size.h / row_h;
  if (rows < 1) rows = 1;
  int first = s_sel - rows / 2;
  if (first < 0) first = 0;
  if (first > count - rows) first = count - rows;
  if (first < 0) first = 0;

  for (int position = first; position < count && position < first + rows; position++) {
    const uint8_t *record = visible_session(position);
    if (!record) break;
    char length[12];
    char text[40];
    session_length(session_minutes(record), length, sizeof(length));
    snprintf(text, sizeof(text), "%s %s", session_name(record), length);
    GRect row = GRect(inner.origin.x, inner.origin.y + position * row_h - first * row_h,
                      inner.size.w, row_h);
#if defined(PBL_PLATFORM_APLITE)
    draw_row(ctx, row, text, body_font(layout.big, layout.tight), position == s_sel);
#else
    bool selected = position == s_sel;
    if (selected) {
      graphics_context_set_fill_color(ctx, ui_ink());
      graphics_fill_rect(ctx, row, 3, GCornersAll);
    }
    int icon_size = row_h - 4;
    if (icon_size > 14) icon_size = 14;
    if (icon_size < 10) icon_size = 10;
    GPoint icon_center = GPoint(row.origin.x + 4 + icon_size / 2,
                                row.origin.y + (row_h - icon_size) / 2 + icon_size / 2);
    draw_workout_icon(ctx, icon_center, icon_size, session_type(record),
                      selected ? ui_background_color() : ui_ink(),
                      selected ? ui_ink() : ui_background_color());
    graphics_context_set_text_color(ctx, selected ? ui_background_color() : ui_ink());
    graphics_draw_text(ctx, text, body_font(layout.big, layout.tight),
                       GRect(row.origin.x + 4 + icon_size + 3, row.origin.y,
                             row.size.w - 8 - icon_size - 3, row.size.h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
#endif
  }
}

/** One "Label value" detail line; returns the next y. */
static int kv_line(GContext *ctx, Layout layout, int x, int y, int w, GFont font,
                   const char *label, const char *value) {
  char line[32];
  snprintf(line, sizeof(line), "%s %s", label, value);
  text_box(ctx, line, font, GRect(x, y, w, layout.line_small), ui_ink());
  return y + layout.line_small;
}

static void draw_detail(GContext *ctx, Layout layout) {
  int count = visible_count();
  if (s_sel >= count) s_sel = count - 1;
  if (s_sel < 0) s_sel = 0;
  const uint8_t *record = visible_session(s_sel);
  if (!record) {
    text_box(ctx, "No workouts", body_font(layout.big, layout.tight), layout.inner, ui_muted());
    return;
  }
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y;
  GFont small = small_font(layout.big);

#if defined(PBL_PLATFORM_APLITE)
  text_box(ctx, session_name(record), body_font(layout.big, layout.tight),
           GRect(x, y, w, layout.line_body + 6), ui_ink());
#else
  int icon_size = layout.line_body + 6;
  if (icon_size > 16) icon_size = 16;
  if (icon_size < 12) icon_size = 12;
  draw_workout_icon(ctx, GPoint(x + icon_size / 2, y + icon_size / 2), icon_size,
                    session_type(record), ui_ink(), ui_background_color());
  text_box(ctx, session_name(record), body_font(layout.big, layout.tight),
           GRect(x + icon_size + 4, y, w - icon_size - 4, layout.line_body + 6), ui_ink());
#endif
  y += layout.line_body + 8;

  char day[16];
  char clock[8];
  offset_label(session_day(record), false, day, sizeof(day));
  session_clock(session_start(record), clock, sizeof(clock));
  char line[32];
  snprintf(line, sizeof(line), "%s \xC2\xB7 %s", day, clock);
  text_box(ctx, line, small, GRect(x, y, w, layout.line_small), ui_muted());
  y += layout.line_small + 4;

  char length[12];
  session_length(session_minutes(record), length, sizeof(length));
  y = kv_line(ctx, layout, x, y, w, small, "Time", length);

  int hint_top = inner.origin.y + inner.size.h - layout.line_small;
  if (session_metres(record) > 0 && y < hint_top) {
    char distance[16];
    format_distance(distance, sizeof(distance), session_metres(record), true);
    y = kv_line(ctx, layout, x, y, w, small, "Distance", distance);
  }
  if (session_calories(record) > 0 && y < hint_top) {
    char kcal[12];
    snprintf(kcal, sizeof(kcal), "%d", session_calories(record));
    y = kv_line(ctx, layout, x, y, w, small, "Calories", kcal);
  }
#if !PBL_PLATFORM_APLITE
  if (session_hr(record) > 0 && y < hint_top) {
    char hr[16];
    snprintf(hr, sizeof(hr), "%d bpm", session_hr(record));
    kv_line(ctx, layout, x, y, w, small, "Avg HR", hr);
  }
#endif
}



void forecast_draw(GContext *ctx, Layout layout) {
  GRect inner = layout.inner;
  if (s_forecast_empty) {
    text_box(ctx, "No weekly data yet", small_font(layout.big), inner, ui_muted());
    return;
  }
  if (!workout_forecast()) return;
  int x = inner.origin.x;
  int w = inner.size.w;
  GFont small = small_font(layout.big);
#if CAP_LOOK
  GFont title_font = small;
  GFont row_font = small;
  int title_h = layout.line_small;
  // Seven rows cannot carry huge type; the forecast falls back to compact face rows.
  if (layout.line_small >= 32) {
    title_font = fonts_get_system_font(FONT_KEY_GOTHIC_18);
    row_font = title_font;
    title_h = 22;
    if ((inner.size.h - title_h) / WORKOUT_DAYS < 22) {
      title_font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
      row_font = title_font;
      title_h = 16;
    }
  }
  text_box(ctx, "Steps \xC2\xB7 min \xC2\xB7 bpm", title_font,
           GRect(x, inner.origin.y, w, title_h), ui_muted());
  int y = inner.origin.y + title_h;
  int row_h = (inner.size.h - title_h) / WORKOUT_DAYS;
  int max_row = (layout.line_small >= 32) ? title_h + 6 : layout.line_small + 6;
  if (row_h > max_row) row_h = max_row;
  for (int day = 0; day < WORKOUT_DAYS; day++) {
    GRect box = GRect(x, y + day * row_h, w, row_h);
    if (day == s_sel) {
      graphics_context_set_fill_color(ctx, ui_ink());
      graphics_fill_rect(ctx, box, 3, GCornersAll);
      graphics_context_set_text_color(ctx, ui_background_color());
    } else {
      graphics_context_set_text_color(ctx, ui_ink());
    }
    graphics_draw_text(ctx, s_forecast_texts[day], row_font,
                       GRect(box.origin.x + 4, box.origin.y, box.size.w - 8, box.size.h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  }
#else
  int title_h = layout.line_small;
  text_box(ctx, "Steps \xC2\xB7 min \xC2\xB7 bpm", small,
           GRect(x, inner.origin.y, w, title_h), ui_muted());
  int y = inner.origin.y + title_h;
  int row_h = (inner.size.h - title_h) / WORKOUT_DAYS;
  if (row_h > layout.line_small + 6) row_h = layout.line_small + 6;
  for (int day = 0; day < WORKOUT_DAYS; day++) {
    GRect box = GRect(x, y + day * row_h, w, row_h);
    if (day == s_sel) {
      graphics_context_set_fill_color(ctx, ui_ink());
      graphics_fill_rect(ctx, box, 3, GCornersAll);
      graphics_context_set_text_color(ctx, ui_background_color());
    } else {
      graphics_context_set_text_color(ctx, ui_ink());
    }
    graphics_draw_text(ctx, s_forecast_texts[day], small,
                       GRect(box.origin.x + 4, box.origin.y, box.size.w - 8, box.size.h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  }
#endif
}

void overlay_draw(GContext *ctx, Layout layout) {
  switch (s_overlay) {
    case OVERLAY_LIST:
      draw_list(ctx, layout);
      break;
    case OVERLAY_DETAIL:
      draw_detail(ctx, layout);
      break;
    default:
      break;
  }
}

bool overlay_is_forecast(void) {
  return s_overlay == OVERLAY_FORECAST;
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
  s_forecast_empty = false;
  ui_redraw();
}

void overlay_reset(void) {
  s_overlay = OVERLAY_NONE;
  s_filter_day = -1;
  s_sel = 0;
  s_forecast_empty = false;
}

bool overlay_is_open(void) {
  return s_overlay != OVERLAY_NONE;
}

/** Up/Down inside the browser moves the selection; the page never changes there. */
void overlay_move(int delta) {
  int count = s_overlay == OVERLAY_FORECAST ? WORKOUT_DAYS : visible_count();
  if (count <= 0) return;
  s_sel += delta;
  if (s_sel < 0) s_sel = 0;
  if (s_sel >= count) s_sel = count - 1;
  ui_redraw();
}

static void overlay_back_to_list(void) {
  s_overlay = OVERLAY_LIST;
  ui_redraw();
}

bool overlay_handle_key(ButtonId button, bool on_workouts_page) {
  switch (button) {
    case BUTTON_ID_UP:
      if (!overlay_is_open()) return false;
      overlay_move(-1);
      return true;
    case BUTTON_ID_DOWN:
      if (!overlay_is_open()) return false;
      overlay_move(1);
      return true;
    case BUTTON_ID_SELECT:
      if (s_overlay == OVERLAY_LIST) {
        if (visible_count() > 0) overlay_open_detail();
        return true;
      }
      if (s_overlay == OVERLAY_DETAIL) {
        overlay_back_to_list();
        return true;
      }
      if (s_overlay == OVERLAY_FORECAST) {
        if (!s_forecast_empty) overlay_open_list(WORKOUT_DAYS - 1 - s_sel);
        return true;
      }
      if (on_workouts_page && workout_count() > 0) {
        overlay_open_list(-1);
        return true;
      }
      return false;
    case BUTTON_ID_BACK:
      if (s_overlay == OVERLAY_DETAIL) {
        overlay_back_to_list();
        return true;
      }
      if (overlay_is_open()) {
        overlay_close();
        return true;
      }
      return false;
    default:
      return false;
  }
}

static bool forecast_has_data(void) {
  const uint8_t *forecast = workout_forecast();
  if (!forecast) return false;
  for (size_t i = 0; i < WORKOUT_FORECAST_BYTES; i++) {
    // Byte 5 of each row is pad, never decoded: it must not count as data.
    if (i % WORKOUT_FORECAST_ROW_BYTES == WORKOUT_FORECAST_ROW_BYTES - 1) continue;
    if (forecast[i]) return true;
  }
  return false;
}

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
static int forecast_day_stamp(void) {
  time_t now = time(NULL);
  struct tm *local = localtime(&now);
  // Local calendar day (year*372 + yday stays monotonic), so labels rebuild at local
  // midnight, not UTC midnight. Equality-only comparison.
  return local ? local->tm_year * 372 + local->tm_yday : (int)(now / 86400);
}
#endif

static void forecast_precompute(void) {
  const uint8_t *rows = workout_forecast();
  if (!rows) return;
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  // Stamp before the loop: a midnight straddle leaves a stale stamp, so the next refresh rebuilds.
  s_forecast_day = forecast_day_stamp();
#endif
  for (int day = 0; day < WORKOUT_DAYS; day++) {
    uint16_t steps, active;
    uint8_t avgHr;
    char label[16];
    if (!workout_forecast_row((uint8_t)day, &steps, &active, &avgHr)) continue;
    offset_label(WORKOUT_DAYS - 1 - day, true, label, sizeof(label));
    snprintf(s_forecast_texts[day], sizeof(s_forecast_texts[day]), "%s %d %dm %d",
             label, steps, active, avgHr);
  }
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  memcpy(s_forecast_cache, rows, WORKOUT_FORECAST_BYTES);
#endif
}

// A blob arriving while the forecast is open must refresh the rows: the strings are only
// rebuilt here, in redraw context, never inside the draw call itself.
void workout_forecast_refresh(void) {
  if (s_overlay != OVERLAY_FORECAST) return;
  const uint8_t *rows = workout_forecast();
  if (!rows || !forecast_has_data()) {
    s_forecast_empty = true;
    return;
  }
  s_forecast_empty = false;
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  if (s_forecast_day == forecast_day_stamp() &&
      memcmp(rows, s_forecast_cache, WORKOUT_FORECAST_BYTES) == 0) {
    return;
  }
#endif
  forecast_precompute();
}

bool overlay_handle_long_select(void) {
  // Zero forecast rows (after disconnect, or a blob with sessions only) still open the
  // overlay with a hint, so a long Select never looks ignored.
  s_forecast_empty = !forecast_has_data();
  if (!s_forecast_empty) forecast_precompute();
  s_overlay = OVERLAY_FORECAST;
  s_sel = WORKOUT_DAYS - 1;
  ui_redraw();
  return true;
}

