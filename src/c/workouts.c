#include <pebble.h>

#include <string.h>

#include "workouts.h"

#include "caps.h"
#include "health.h"
#include "storage.h"

// ---------------------------------------------------------------- workouts
//
// The phone packs one blob: a version byte, a count, ten bytes per session, then seven daily rows. The page
// is a week summary; Select opens the session list and a long Select opens the weekly overview from
// any page. Select on a week day opens its detail. Overlays draw into the same layer, so a held key
// costs no heap.

typedef enum {
  OVERLAY_NONE,
  OVERLAY_LIST,
  OVERLAY_DETAIL,
  OVERLAY_FORECAST,
  OVERLAY_DAY,
} OverlayKind;

static OverlayKind s_overlay;
static int s_sel;
static int s_filter_day;  // -1 all sessions, else a day offset
// Own buffers, outside the storage blob/scratch union.
#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
static char s_forecast_texts[WORKOUT_DAYS][24];
#else
static uint8_t s_day_offset;
static char s_forecast_label[WORKOUT_DAYS][6];
static char s_forecast_steps[WORKOUT_DAYS][6];
static char s_forecast_active[WORKOUT_DAYS][7];
static char s_forecast_hr[WORKOUT_DAYS][4];
#endif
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

static int session_hr(const uint8_t *record) {
  WorkoutSession decoded;
  workout_decode_record(record, &decoded);
  return decoded.avgHr;
}

static int active_day_count(int mask) {
  int days = 0;
  for (int i = 0; i < 7; i++) {
    if (mask & (1 << i)) days++;
  }
  return days;
}

static void offset_label(int offset, bool short_form, char *out, size_t size) {
  if (offset <= 0) {
    strcpy(out, "Today");
    return;
  }
  if (!short_form && offset == 1) {
    strcpy(out, "Yesterday");
    return;
  }
  time_t now = time(NULL);
  struct tm *local = localtime(&now);
  if (short_form && local) {
    // Weekday by table: no mktime/strftime needed for the short form (DST cannot change a weekday count).
    static const char *const days[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
    strcpy(out, days[(local->tm_wday - offset + 7) % 7]);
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
    snprintf(out, size, "%dh%02dm", minutes / 60, minutes % 60);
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

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
/** Sessions on one day offset, with their totals. */
static int day_session_totals(int day_offset, int *minutes, uint32_t *metres, uint32_t *kcal) {
  int count = 0;
  int total_minutes = 0;
  uint32_t total_metres = 0;
  uint32_t total_kcal = 0;
  for (uint8_t i = 0; i < workout_count(); i++) {
    WorkoutSession session;
    if (!workout_session_decode(i, &session) || session.dayOffset != day_offset) continue;
    count++;
    total_minutes += session.durationMin;
    total_metres += session.metres;
    total_kcal += session.kcal;
  }
  if (minutes) *minutes = total_minutes;
  if (metres) *metres = total_metres;
  if (kcal) *kcal = total_kcal;
  return count;
}
#endif

void workouts_draw(GContext *ctx, Layout layout) {
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int y = inner.origin.y + header_h(layout);
#if !CAP_LOOK
  GFont small = small_font(layout.big);
#endif

  uint8_t count = workout_count();
  int total = 0;
  for (uint8_t i = 0; i < count; i++) total += session_minutes(workout_record(i));
  const Summary *summary = health_summary();
#if CAP_LOOK
  bool have_active_days = summary && summary->exercise_days >= 0 &&
                          (summary->enabled_mask & (1u << METRIC_EXERCISE_DAYS)) != 0;
#else
  bool have_active_days = summary && summary->exercise_days >= 0;
#endif
  int hint_top = inner.origin.y + inner.size.h - layout.line_small;

  char line[32];
#if CAP_LOOK
  int text_w = w - (layout.big ? 14 : 10);
#endif
  if (!count) {
    const char *none = "No workouts";
    const char *span = "in the last 7 days";
#if CAP_LOOK
    int base_y = y + inner.size.h / 4;
    int span_y = base_y + layout.line_body + 8;
    int days_y = span_y + layout.line_small + 2;
    text_box(ctx, none, ui_fit_body_font(none, layout.big, layout.tight, text_w, layout.line_body + 6),
             GRect(x, base_y, w, layout.line_body + 6), ui_ink());
    if (!ui_status_is_alert() || span_y + layout.line_small <= hint_top) {
      text_box(ctx, span, ui_fit_small_font(span, layout.big, text_w, layout.line_small),
               GRect(x, span_y, w, layout.line_small), ui_muted());
    }
    if (have_active_days && (!ui_status_is_alert() || days_y + layout.line_small <= hint_top)) {
      snprintf(line, sizeof(line), "%d/7 active days", active_day_count(summary->exercise_days));
      text_box(ctx, line, ui_fit_small_font(line, layout.big, text_w, layout.line_small),
               GRect(x, days_y, w, layout.line_small), ui_muted());
    }
    if (ui_status_is_alert()) {
      ui_draw_alert_line(ctx, layout, GRect(x, hint_top, w, layout.line_small),
                         ui_status_line_text(layout));
    }
#else
    int base_y = y + inner.size.h / 4;
    int span_y = base_y + layout.line_body + 8;
    int days_y = span_y + layout.line_small + 2;
    text_box(ctx, none, body_font(layout.big, layout.tight),
             GRect(x, base_y, w, layout.line_body + 6), ui_ink());
    text_box(ctx, span, small, GRect(x, span_y, w, layout.line_small), ui_muted());
    if (have_active_days) {
      snprintf(line, sizeof(line), "%d/7 active days", active_day_count(summary->exercise_days));
      text_box(ctx, line, small, GRect(x, days_y, w, layout.line_small), ui_muted());
    }
    if (ui_status_is_alert()) {
      ui_draw_alert_line(ctx, layout, GRect(x, hint_top, w, layout.line_small),
                         ui_status_line_text(layout));
    }
#endif
    return;
  }

#if CAP_LOOK
  int content_bottom = (ui_status_is_alert() || forecast_has_data()) ? hint_top
                                                                   : inner.origin.y + inner.size.h;
#endif

  const uint8_t *latest = workout_record(0);
#if CAP_LOOK
  // With the old activity dots gone, spread the summary and latest session into the spare height.
  int full_h = (layout.line_body + 8) + (layout.line_small + 2) + (layout.line_small + 2) +
               (have_active_days ? layout.line_small + 2 : 0) +
               (session_metres(latest) > 0 ? layout.line_small : 0);
  int mid_gap = 0;
  if (y + full_h <= content_bottom) {
    int extra = content_bottom - y - full_h;
    int pad = extra / 3;
    y += pad;
    mid_gap = extra - pad * 2;
  }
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
  if (have_active_days) {
    snprintf(line, sizeof(line), "%d/7 active days", active_day_count(summary->exercise_days));
#if CAP_LOOK
    if (y + layout.line_small + 2 <= content_bottom) {
      text_box(ctx, line, ui_fit_small_font(line, layout.big, text_w, layout.line_small),
               GRect(x, y, w, layout.line_small), ui_muted());
      y += layout.line_small + 2;
    }
#else
    if (y + layout.line_small + 2 <= hint_top) {
      text_box(ctx, line, small, GRect(x, y, w, layout.line_small), ui_muted());
      y += layout.line_small + 2;
    }
#endif
  }
#if CAP_LOOK
  y += mid_gap;
#endif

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
#endif

#if CAP_LOOK
  if (hint_top >= inner.origin.y) {
    if (ui_status_is_alert()) {
      ui_draw_alert_line(ctx, layout, GRect(x, hint_top, w, layout.line_small),
                         ui_status_line_text(layout));
    } else if (forecast_has_data()) {
      const char *hint = "Hold Select for the week";
      text_box(ctx, hint, ui_fit_small_font(hint, layout.big, text_w, layout.line_small),
               GRect(x, hint_top, w, layout.line_small), ui_muted());
    }
  }
#else
  if (y < hint_top) {
    if (ui_status_is_alert()) {
      ui_draw_alert_line(ctx, layout, GRect(x, hint_top, w, layout.line_small),
                         ui_status_line_text(layout));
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

#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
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
#endif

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
#if CAP_LOOK
  // Compact on a round screen would make the pill shorter than the letters it holds.
  if (row_h < 18) row_h = 18;
#endif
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
    int text_w = row.size.w - 8 - icon_size - 3;
    GFont row_font = body_font(layout.big, layout.tight);
#if CAP_LOOK
    row_font = ui_fit_body_font(text, layout.big, layout.tight, text_w, row_h);
#endif
    GPoint icon_center = GPoint(row.origin.x + 4 + icon_size / 2,
                                row.origin.y + (row_h - icon_size) / 2 + icon_size / 2);
    draw_workout_icon(ctx, icon_center, icon_size, session_type(record),
                      selected ? ui_background_color() : ui_ink(),
                      selected ? ui_ink() : ui_background_color());
    graphics_context_set_text_color(ctx, selected ? ui_background_color() : ui_ink());
    graphics_draw_text(ctx, text, row_font,
                       GRect(row.origin.x + 4 + icon_size + 3, row.origin.y,
                             text_w, row.size.h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
#endif
  }
}

/** One "Label value" detail line; returns the next y. */
static int kv_line(GContext *ctx, int x, int y, int w, GFont font, int line_h,
                   const char *label, const char *value) {
  char line[32];
  snprintf(line, sizeof(line), "%s %s", label, value);
  text_box(ctx, line, font, GRect(x, y, w, line_h), ui_ink());
  return y + line_h;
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
  bool has_distance = session_metres(record) > 0;
  bool has_calories = session_calories(record) > 0;
  bool has_hr = session_hr(record) > 0;
  int kv_count = 1 + (has_distance ? 1 : 0) + (has_calories ? 1 : 0) + (has_hr ? 1 : 0);

  GFont name_font = body_font(layout.big, layout.tight);
  GFont small = small_font(layout.big);
  int name_box = layout.line_body + 6;
  int name_adv = layout.line_body + 8;
  int date_box = layout.line_small;
  int date_adv = layout.line_small + 4;
  int kv_h = layout.line_small;
  int total = name_adv + date_adv + kv_count * kv_h;
  if (total > inner.size.h) {
    // First drop the breathing gaps, then step the whole detail down a font tier.
    name_box = layout.line_body;
    name_adv = layout.line_body;
    date_box = layout.line_small;
    date_adv = layout.line_small;
    total = name_adv + date_adv + kv_count * kv_h;
  }
#if CAP_LOOK
  if (total > inner.size.h) {
    int h = (kv_count + 2) * 22 <= inner.size.h ? 22 : 18;
    name_font = fonts_get_system_font(h == 22 ? FONT_KEY_GOTHIC_18_BOLD : FONT_KEY_GOTHIC_14_BOLD);
    small = fonts_get_system_font(h == 22 ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14);
    name_box = h;
    name_adv = h;
    date_box = h;
    date_adv = h;
    kv_h = h;
  }
#endif

#if defined(PBL_PLATFORM_APLITE)
  text_box(ctx, session_name(record), name_font, GRect(x, y, w, name_box), ui_ink());
#else
  int icon_size = layout.line_body + 6;
  if (icon_size > 16) icon_size = 16;
  if (icon_size < 12) icon_size = 12;
  draw_workout_icon(ctx, GPoint(x + icon_size / 2, y + icon_size / 2), icon_size,
                    session_type(record), ui_ink(), ui_background_color());
  text_box(ctx, session_name(record), name_font,
           GRect(x + icon_size + 4, y, w - icon_size - 4, name_box), ui_ink());
#endif
  y += name_adv;

  char day[16];
  char clock[8];
  offset_label(session_day(record), false, day, sizeof(day));
  session_clock(session_start(record), clock, sizeof(clock));
  char line[32];
  snprintf(line, sizeof(line), "%s \xC2\xB7 %s", day, clock);
  text_box(ctx, line, small, GRect(x, y, w, date_box), ui_muted());
  y += date_adv;

  char length[12];
  session_length(session_minutes(record), length, sizeof(length));
  y = kv_line(ctx, x, y, w, small, kv_h, "Time", length);

  if (has_distance) {
    char distance[16];
    format_distance(distance, sizeof(distance), session_metres(record), true);
    y = kv_line(ctx, x, y, w, small, kv_h, "Distance", distance);
  }
  if (has_calories) {
    char kcal[12];
    snprintf(kcal, sizeof(kcal), "%d", session_calories(record));
    y = kv_line(ctx, x, y, w, small, kv_h, "Calories", kcal);
  }
  if (has_hr) {
    char hr[16];
    snprintf(hr, sizeof(hr), "%d bpm", session_hr(record));
    kv_line(ctx, x, y, w, small, kv_h, "Avg HR", hr);
  }
}



#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
/** One left-label, right-value row on the day detail. */
static void day_metric_row(GContext *ctx, int x, int w, int y, int h,
                           GFont label_font, GFont value_font,
                           const char *label, const char *value) {
  int label_w = w * 46 / 100;
  graphics_context_set_text_color(ctx, ui_muted());
  graphics_draw_text(ctx, label, label_font, GRect(x, y, label_w, h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  graphics_context_set_text_color(ctx, ui_ink());
  graphics_draw_text(ctx, value, value_font, GRect(x + label_w + 2, y, w - label_w - 2, h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
}

static void draw_day_detail(GContext *ctx, Layout layout) {
  GRect inner = layout.inner;
  int x = inner.origin.x;
  int w = inner.size.w;
  int offset = s_day_offset < WORKOUT_DAYS ? s_day_offset : 0;
  int day_index = WORKOUT_DAYS - 1 - offset;
  uint16_t steps = 0;
  uint16_t active = 0;
  uint8_t avg_hr = 0;
  bool have_row = workout_forecast_row((uint8_t)day_index, &steps, &active, &avg_hr);
  int minutes = 0;
  uint32_t metres = 0;
  uint32_t kcal = 0;
  int sessions = day_session_totals(offset, &minutes, &metres, &kcal);
  if (!have_row && sessions == 0) {
    text_box(ctx, "No data", body_font(layout.big, layout.tight), inner, ui_muted());
    return;
  }

  bool big = layout.big;
  bool tight = layout.tight;
  int title_h = big ? 30 : (tight ? 18 : 24);
  int gap = tight ? 0 : 4;
  int hint_h = sessions > 0 ? (tight ? 0 : (big ? 22 : 18)) : 0;
  int row_count = 4 + (metres > 0 ? 1 : 0) + (kcal > 0 ? 1 : 0);
  int min_row = big ? 22 : 18;
  if (hint_h > 0 && inner.size.h - title_h - gap - hint_h < row_count * min_row) {
    hint_h = 0;
  }
  int row_h = (inner.size.h - title_h - gap - hint_h) / row_count;
  int max_row = big ? 28 : 22;
  if (row_h > max_row) row_h = max_row;
  int block_h = title_h + gap + row_h * row_count + hint_h;
  int top = inner.origin.y;
  if (block_h < inner.size.h) top += (inner.size.h - block_h) / 2;

  char day[16];
  offset_label(offset, false, day, sizeof(day));
  GFont title_font = fonts_get_system_font(
      tight ? FONT_KEY_GOTHIC_14_BOLD :
      big ? FONT_KEY_GOTHIC_24_BOLD : FONT_KEY_GOTHIC_18_BOLD);
  text_box(ctx, day, title_font, GRect(x, top, w, title_h), ui_ink());
  graphics_context_set_stroke_color(ctx, ui_muted());
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_line(ctx, GPoint(x, top + title_h - 1), GPoint(x + w, top + title_h - 1));

  GFont label_font = fonts_get_system_font(row_h >= 24 ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14);
  GFont value_font = fonts_get_system_font(
      row_h >= 26 ? FONT_KEY_GOTHIC_24_BOLD :
      row_h >= 22 ? FONT_KEY_GOTHIC_18_BOLD : FONT_KEY_GOTHIC_14_BOLD);
  GFont hint_font = fonts_get_system_font(big ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14);
  int y = top + title_h + gap;
  char value[32];

  if (have_row) snprintf(value, sizeof(value), "%u", (unsigned)steps);
  else snprintf(value, sizeof(value), "--");
  day_metric_row(ctx, x, w, y, row_h, label_font, value_font, "Steps", value);
  y += row_h;

  if (have_row) session_length((int)active, value, sizeof(value));
  else snprintf(value, sizeof(value), "--");
  day_metric_row(ctx, x, w, y, row_h, label_font, value_font, "Active", value);
  y += row_h;

  if (avg_hr > 0) snprintf(value, sizeof(value), "%u bpm", (unsigned)avg_hr);
  else snprintf(value, sizeof(value), "--");
  day_metric_row(ctx, x, w, y, row_h, label_font, value_font, "Avg HR", value);
  y += row_h;

  if (sessions > 0) {
    char length[12];
    session_length(minutes, length, sizeof(length));
    snprintf(value, sizeof(value), "%d \xC2\xB7 %s", sessions, length);
  } else {
    snprintf(value, sizeof(value), "None");
  }
  day_metric_row(ctx, x, w, y, row_h, label_font, value_font, "Workouts", value);
  y += row_h;

  if (metres > 0) {
    format_distance(value, sizeof(value), (int)metres, true);
    day_metric_row(ctx, x, w, y, row_h, label_font, value_font, "Distance", value);
    y += row_h;
  }
  if (kcal > 0) {
    snprintf(value, sizeof(value), "%u", (unsigned)kcal);
    day_metric_row(ctx, x, w, y, row_h, label_font, value_font, "Calories", value);
  }
  if (hint_h > 0) {
    text_box(ctx, "Select for workouts", hint_font,
             GRect(x, top + block_h - hint_h, w, hint_h), ui_muted());
  }
}
#endif

void forecast_draw(GContext *ctx, Layout layout) {
  GRect inner = layout.inner;
  if (s_forecast_empty) {
    text_box(ctx, "No weekly data yet", small_font(layout.big), inner, ui_muted());
    return;
  }
  if (!workout_forecast()) return;
  int x = inner.origin.x;
  int w = inner.size.w;
#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  GFont font = fonts_get_system_font(FONT_KEY_GOTHIC_14);
  int header_h = 18;
  int row_h = (inner.size.h - header_h) / WORKOUT_DAYS;
  graphics_context_set_text_color(ctx, ui_muted());
  graphics_draw_text(ctx, "  Day Steps  Time  HR", font,
                     GRect(x + 4, inner.origin.y, w - 8, header_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  for (int day = 0; day < WORKOUT_DAYS; day++) {
    GRect row = GRect(x, inner.origin.y + header_h + day * row_h, w, row_h);
    draw_row(ctx, row, s_forecast_texts[day], font, day == s_sel);
  }
#else
  GFont font = fonts_get_system_font(
      layout.big ? FONT_KEY_GOTHIC_18 : FONT_KEY_GOTHIC_14);
  int header_h = 18;
  int hint_h = 18;
  bool big = layout.big;
  int font_h = big ? 22 : 18;
  if (big) header_h = 22;
  if (big) hint_h = 22;
  if (inner.size.h - header_h - hint_h < WORKOUT_DAYS * font_h) hint_h = 0;
  int row_h = (inner.size.h - header_h - hint_h) / WORKOUT_DAYS;
  int day_w = w * 26 / 100;
  int steps_right = x + w * 52 / 100;
  int active_right = x + w * 80 / 100;
  int steps_x = x + day_w + 1;
  int active_x = steps_right + 1;
  int hr_x = active_right + 1;

  graphics_context_set_text_color(ctx, ui_muted());
  graphics_draw_text(ctx, "Day", font, GRect(x + 1, inner.origin.y, day_w - 1, header_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  graphics_draw_text(ctx, "Steps", font,
                     GRect(steps_x, inner.origin.y, steps_right - steps_x, header_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  graphics_draw_text(ctx, "Active", font,
                     GRect(active_x, inner.origin.y, active_right - active_x, header_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  graphics_draw_text(ctx, "HR", font,
                     GRect(hr_x, inner.origin.y, x + w - hr_x, header_h),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  graphics_context_set_stroke_color(ctx, ui_muted());
  graphics_context_set_stroke_width(ctx, 1);
  graphics_draw_line(ctx, GPoint(x, inner.origin.y + header_h - 1),
                     GPoint(x + w, inner.origin.y + header_h - 1));

  int grid_y = inner.origin.y + header_h;
  for (int day = 0; day < WORKOUT_DAYS; day++) {
    int y = grid_y + day * row_h;
    GRect box = GRect(x, y, w, row_h);
    bool selected = day == s_sel;
    if (selected) {
      graphics_context_set_fill_color(ctx, ui_ink());
      graphics_fill_rect(ctx, box, 4, GCornersAll);
    }
    graphics_context_set_text_color(ctx, selected ? ui_background_color() : ui_muted());
    graphics_draw_text(ctx, s_forecast_label[day], font,
                       GRect(x + 1, y, day_w - 1, row_h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    graphics_context_set_text_color(ctx, selected ? ui_background_color() : accent_reading());
    graphics_draw_text(ctx, s_forecast_steps[day], font,
                       GRect(steps_x, y, steps_right - steps_x, row_h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
    graphics_context_set_text_color(ctx, selected ? ui_background_color() : ui_ink());
    graphics_draw_text(ctx, s_forecast_active[day], font,
                       GRect(active_x, y, active_right - active_x, row_h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
    graphics_draw_text(ctx, s_forecast_hr[day], font,
                       GRect(hr_x, y, x + w - hr_x, row_h),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentRight, NULL);
  }
  if (hint_h > 0) {
    text_box(ctx, "Select for details", font,
             GRect(x, inner.origin.y + inner.size.h - hint_h, w, hint_h), ui_muted());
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
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
    case OVERLAY_DAY:
      draw_day_detail(ctx, layout);
      break;
#endif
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

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
static void overlay_open_day(int day) {
  if (day < 0) day = 0;
  if (day >= WORKOUT_DAYS) day = WORKOUT_DAYS - 1;
  s_day_offset = (uint8_t)(WORKOUT_DAYS - 1 - day);
  s_filter_day = -1;
  s_overlay = OVERLAY_DAY;
  ui_redraw();
}
#endif

static void overlay_close(void) {
  s_overlay = OVERLAY_NONE;
  s_filter_day = -1;
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  s_day_offset = 0;
#endif
  s_sel = 0;
  s_forecast_empty = false;
  ui_redraw();
}

void overlay_reset(void) {
  s_overlay = OVERLAY_NONE;
  s_filter_day = -1;
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  s_day_offset = 0;
#endif
  s_sel = 0;
  s_forecast_empty = false;
}

bool overlay_is_open(void) {
  return s_overlay != OVERLAY_NONE;
}

/** Up/Down inside the browser moves the selection; the page never changes there. */
void overlay_move(int delta) {
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  if (s_overlay == OVERLAY_DAY) {
    int day = WORKOUT_DAYS - 1 - (int)s_day_offset + delta;
    if (day < 0) day = 0;
    if (day >= WORKOUT_DAYS) day = WORKOUT_DAYS - 1;
    s_day_offset = (uint8_t)(WORKOUT_DAYS - 1 - day);
    ui_redraw();
    return;
  }
#endif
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
        if (!s_forecast_empty) {
#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
          overlay_open_list(WORKOUT_DAYS - 1 - s_sel);
#else
          overlay_open_day(s_sel);
#endif
        }
        return true;
      }
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
      if (s_overlay == OVERLAY_DAY) {
        if (day_session_totals((int)s_day_offset, NULL, NULL, NULL) > 0) {
          overlay_open_list((int)s_day_offset);
        }
        return true;
      }
#endif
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
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
      if (s_overlay == OVERLAY_DAY) {
        s_overlay = OVERLAY_FORECAST;
        s_sel = WORKOUT_DAYS - 1 - (int)s_day_offset;
        ui_redraw();
        return true;
      }
      if (s_overlay == OVERLAY_LIST && s_filter_day >= 0) {
        s_overlay = OVERLAY_DAY;
        ui_redraw();
        return true;
      }
#endif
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
    const uint8_t *row = rows + day * WORKOUT_FORECAST_ROW_BYTES;
    uint16_t steps = (uint16_t)(row[0] | (row[1] << 8));
    uint16_t active = (uint16_t)(row[2] | (row[3] << 8));
    uint8_t avgHr = row[4];
#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
    char label[8];
    char active_text[8];
    offset_label(WORKOUT_DAYS - 1 - day, true, label, sizeof(label));
    session_length((int)active, active_text, sizeof(active_text));
    snprintf(s_forecast_texts[day], sizeof(s_forecast_texts[day]), "%5s %5u %5s %3u",
             label, (unsigned)steps, active_text, (unsigned)avgHr);
#else
    offset_label(WORKOUT_DAYS - 1 - day, true,
                 s_forecast_label[day], sizeof(s_forecast_label[day]));
    snprintf(s_forecast_steps[day], sizeof(s_forecast_steps[day]), "%u", (unsigned)steps);
    session_length((int)active, s_forecast_active[day], sizeof(s_forecast_active[day]));
    if (avgHr > 0) snprintf(s_forecast_hr[day], sizeof(s_forecast_hr[day]), "%u", (unsigned)avgHr);
    else snprintf(s_forecast_hr[day], sizeof(s_forecast_hr[day]), "--");
#endif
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
  s_filter_day = -1;
  s_overlay = OVERLAY_FORECAST;
  s_sel = WORKOUT_DAYS - 1;
  ui_redraw();
  return true;
}

