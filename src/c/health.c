#include "health.h"

#include "ui.h"
#include "caps.h"

#include <stddef.h>

#define STALE_SECONDS (15 * 60)
#define AUTO_REFRESH_SECONDS (5 * 60)
#define UPDATING_SECONDS 30
#define TEXT_MAX 40

static Summary s_summary;
static HealthStatus s_status = HEALTH_OK;
static bool s_dropped_error;
static HealthStatus s_status_before_drop;
static bool s_has_status_before_drop;  // inbox_dropped latch: cleared by the next data-bearing inbox
// Local day whose heart series was last accepted from a payload carrying its own UpdatedAt.
// Stored with the record, so a failed payload that advances UpdatedAt cannot re-base the curve
// after a restart.
static long s_series_day = -1;
static bool s_updating;
static bool s_save_pending;
static time_t s_updating_at;
static AppTimer *s_updating_timer;
static char s_detail[TEXT_MAX];
static char s_status_line[TEXT_MAX + 8];

static void reset_summary(void) {
  s_summary = (Summary){
      .steps = -1,
      .step_goal = -1,
      .updated_at = 0,
      .series_day = -1,
      .active_zone_minutes = -1,
      .zone_fat_burn = -1,
      .zone_cardio = -1,
      .zone_peak = -1,
      .sleep_minutes = -1,
      .sleep_efficiency = -1,
      .latest_heart_rate = -1,
      .resting_heart_rate = -1,
      .distance_m = -1,
      .calories = -1,
      .weight_g = -1,
      .sleep_light = -1,
      .sleep_deep = -1,
      .sleep_rem = -1,
      .sleep_awake = -1,
      .spo2 = -1,
      .skin_temp = -1,
      .skin_temp_delta = INT16_MIN,
      .floors = -1,
      .active_minutes = -1,
      .respiratory_rate = -1,
      .hrv = -1,
      .vo2_max = -1,
      .active_hours = -1,
      .active_hours_goal = STORE_DEFAULT_ACTIVE_HOURS_GOAL,
      .exercise_days = -1,
      .battery_level = -1,
      .battery_sync = 0,
      .battery_status = BATTERY_STATUS_UNKNOWN,
      .battery_name = "",
      .overview_rows = STORE_DEFAULT_OVERVIEW,
      .page_order = CAP_PAGE_ORDER,
      .enabled_mask = 0,
      .flags = STORE_DEFAULT_FLAGS,
      .theme = 0,
      .text_size = 1,
      .font = 1,
      .accent = 0,
      .swipe = 0,
      .tap = 0,
  };
}

/** Drops the "Updating" flag and its expiry timer without a redraw. */
static void updating_clear(void) {
  // Keep the timer armed while a save is pending: its expiry retries the save once.
  if (s_updating_timer && !s_save_pending) {
    app_timer_cancel(s_updating_timer);
    s_updating_timer = NULL;
  }
  s_updating = false;
}

static void updating_arm(void);

/** The flag expires on its own, so a lost answer cannot leave "Updating" on screen. */
static void updating_expired(void *data) {
  (void)data;
  s_updating_timer = NULL;
  s_updating = false;
  if (s_save_pending) {
    // One retry per expiry: a persistently failing save waits for the next message
    // (inbox_received retries at its top) instead of re-arming forever.
    s_save_pending = !storage_save(&s_summary);
  }
  ui_redraw();
}

static void updating_arm(void) {
  AppTimer *timer = app_timer_register(UPDATING_SECONDS * 1000, updating_expired, NULL);
  if (timer) {
    if (s_updating_timer) app_timer_cancel(s_updating_timer);
    s_updating_timer = timer;
  } else {
    // No expiry scheduled: clear the flag now instead of leaving "Updating" stuck.
    // Any previous timer stays armed, so its expiry still retries a pending save.
    s_updating = false;
    ui_redraw();
  }
}

void health_retry_save(void) {
  if (s_save_pending) s_save_pending = !storage_save(&s_summary);
  workout_retry_save();
}

static void send_flag(uint32_t key) {
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) != APP_MSG_OK) {
    // No outbox means no refresh: without this the flag would ride until its timer expired.
    updating_clear();
    return;
  }
  int32_t one = 1;
  dict_write_int(out, key, &one, sizeof(one), true);
  if (app_message_outbox_send() != APP_MSG_OK) {
    updating_clear();
    ui_redraw();
  }
}

/**
 * One numeric tuple inside [low, high]. -1 is the "no reading" sentinel and is accepted when
 * allow_unknown is set; anything out of range is dropped so the stored value survives.
 * PebbleKit JS sends numbers as signed four-byte ints; an unsigned tuple is read the same way
 * rather than dropped on the raw type.
 */
static bool read_number(DictionaryIterator *iter, uint32_t key, int32_t low, int32_t high,
                        bool allow_unknown, int32_t *out) {
  Tuple *tuple = dict_find(iter, key);
  if (!tuple || tuple->length != 4) return false;
  if (tuple->type != TUPLE_INT && tuple->type != TUPLE_UINT) return false;
  int32_t value = tuple->value->int32;
  if (allow_unknown && value == -1) {
    *out = value;
    return true;
  }
  if (value < low || value > high) return false;
  *out = value;
  return true;
}

/** read_number into a Summary field of any width; the range check guarantees the fit, and
 *  the -1 sentinel copies as all-ones bytes at every width. */
static bool read_field(DictionaryIterator *iter, uint32_t key, int32_t low, int32_t high,
                       bool allow_unknown, void *dst, size_t width) {
  int32_t value;
  if (!read_number(iter, key, low, high, allow_unknown, &value)) return false;
  memcpy(dst, &value, width);
  return true;
}

#define READ_FIELD(iter, key, low, high, allow_unknown, field) \
  read_field(iter, key, low, high, allow_unknown, &(field), sizeof(field))

static bool cstring_ok(const Tuple *tuple);

/** One cstring tuple into a fixed buffer; max_len 0 means no length gate beyond the buffer. */
static bool read_text(DictionaryIterator *iter, uint32_t key, char *dst, size_t size,
                      size_t max_len) {
  Tuple *tuple = dict_find(iter, key);
  if (!tuple || !cstring_ok(tuple)) return false;
  if (max_len && strlen(tuple->value->cstring) > max_len) return false;
  snprintf(dst, size, "%s", tuple->value->cstring);
  // A name longer than the buffer can end mid-character; drop the partial character so the
  // stored bytes stay valid UTF-8.
  size_t len = strlen(dst);
  size_t lead = len;
  while (lead > 0 && ((uint8_t)dst[lead - 1] & 0xC0) == 0x80) lead--;
  if (lead > 0) {
    uint8_t first = (uint8_t)dst[lead - 1];
    size_t need = first >= 0xF0 ? 4 : first >= 0xE0 ? 3 : first >= 0xC0 ? 2 : 1;
    if (need > len - (lead - 1)) len = lead - 1;
  }
  dst[len] = '\0';
  return true;
}

#if CAP_BATTERY
/** The phone's word as the stored code; an unrecognised non-empty word gives -1, empty gives UNKNOWN. */
static int battery_status_code(const char *text) {
  if (!text || !text[0]) return BATTERY_STATUS_UNKNOWN;
  const struct { const char *word; int code; } words[] = {
    {"High", BATTERY_STATUS_HIGH}, {"Medium", BATTERY_STATUS_MEDIUM},
    {"Low", BATTERY_STATUS_LOW}, {"Empty", BATTERY_STATUS_EMPTY},
    {"Reconnect", BATTERY_STATUS_RECONNECT},
  };
  for (size_t i = 0; i < sizeof(words) / sizeof(words[0]); i++) {
    if (strcmp(text, words[i].word) == 0) return words[i].code;
  }
  return -1;
}
#endif

static HealthStatus status_from_text(const char *text) {
  if (!text) return HEALTH_OK;
  static const struct { const char *word; HealthStatus status; } words[] = {
    {"auth", HEALTH_AUTH}, {"offline", HEALTH_OFFLINE},
    {"error", HEALTH_ERROR}, {"stale", HEALTH_STALE},
  };
  for (size_t i = 0; i < sizeof(words) / sizeof(words[0]); i++) {
    if (strcmp(text, words[i].word) == 0) return words[i].status;
  }
  return HEALTH_OK;
}

/** A cstring tuple whose terminator sits inside its own length; %s and strcmp read past it otherwise. Length counts the NUL, so the last byte decides. */
static bool cstring_ok(const Tuple *tuple) {
  return tuple->type == TUPLE_CSTRING && tuple->length > 0 &&
         ((const char *)tuple->value->cstring)[tuple->length - 1] == '\0';
}

/** Row-order strings differ byte by byte; both are NUL-terminated inside the field. */
static bool overview_changed(const char *before, const char *after) {
  while (*before && *before == *after) {
    before++;
    after++;
  }
  return *before != *after;
}

static void redraw_timer(void *data) {
  (void)data;
  ui_redraw();
}

/** AppMessage callbacks carry a large parser frame; defer drawing so it runs on a fresh stack. */
static void request_redraw(void) {
  if (!app_timer_register(1, redraw_timer, NULL)) ui_redraw();
}

static void inbox_received(DictionaryIterator *iter, void *context) {
  if (s_save_pending) s_save_pending = !storage_save(&s_summary);
  (void)context;
  int32_t value;
  bool touched = false;
  bool blob_touched = false;
  bool detail_seen = false;
  bool series_seen = false;
  bool updated_seen = false;
  bool status_ok = false;
  Tuple *tuple;

  // Look/overview values are normalized below and compared with this snapshot, so a message
  // that only restates them (or that Aplite resets in sanitize) does not rewrite storage.
  uint8_t look_before[4];  // theme, accent, text size, font
#if CAP_LOOK
  uint16_t page_stats_before = s_summary.page_stats;
#endif
  char overview_before[sizeof(s_summary.overview_rows)];
  look_before[0] = s_summary.theme;
  look_before[1] = s_summary.accent;
  look_before[2] = s_summary.text_size;
  look_before[3] = s_summary.font;
  memcpy(overview_before, s_summary.overview_rows, sizeof(overview_before));

  // Look and overview-row settings parse unguarded on every platform; storage_sanitize()
  // below resets them where the platform compiles the feature out, so Aplite behavior matches.
  // Every metric value uses a sentinel for "no reading": -1, or INT16_MIN for the signed
  // temperature delta. A value outside its range is dropped and the stored one survives.
  // The plain metric readings share one parse shape: a key, low/high bounds, the -1 sentinel,
  // and the field it lands in. The few readings with their own rules stay manual below.
  const struct {
    uint32_t key;
    int32_t low, high;
    uint8_t off, width;
    bool allow_unknown;
  } fields[] = {
    {MESSAGE_KEY_Steps, 0, LIMIT_STEPS, offsetof(Summary, steps), sizeof(s_summary.steps), true},
    {MESSAGE_KEY_StepGoal, 0, LIMIT_STEPS, offsetof(Summary, step_goal), sizeof(s_summary.step_goal), true},
    {MESSAGE_KEY_ActiveZoneMinutes, 0, LIMIT_MINUTES, offsetof(Summary, active_zone_minutes), sizeof(s_summary.active_zone_minutes), true},
    {MESSAGE_KEY_ZoneFatBurn, 0, LIMIT_MINUTES, offsetof(Summary, zone_fat_burn), sizeof(s_summary.zone_fat_burn), true},
    {MESSAGE_KEY_ZoneCardio, 0, LIMIT_MINUTES, offsetof(Summary, zone_cardio), sizeof(s_summary.zone_cardio), true},
    {MESSAGE_KEY_ZonePeak, 0, LIMIT_MINUTES, offsetof(Summary, zone_peak), sizeof(s_summary.zone_peak), true},
    {MESSAGE_KEY_ActiveHours, 0, LIMIT_ACTIVE_HOURS, offsetof(Summary, active_hours), sizeof(s_summary.active_hours), true},
    {MESSAGE_KEY_ExerciseDays, 0, LIMIT_EXERCISE_MASK, offsetof(Summary, exercise_days), sizeof(s_summary.exercise_days), true},
    {MESSAGE_KEY_SleepMinutes, 0, LIMIT_MINUTES, offsetof(Summary, sleep_minutes), sizeof(s_summary.sleep_minutes), true},
    {MESSAGE_KEY_SleepEfficiency, 0, LIMIT_PERCENT, offsetof(Summary, sleep_efficiency), sizeof(s_summary.sleep_efficiency), true},
    {MESSAGE_KEY_LatestHeartRate, 0, LIMIT_HEART_RATE, offsetof(Summary, latest_heart_rate), sizeof(s_summary.latest_heart_rate), true},
    {MESSAGE_KEY_RestingHeartRate, 0, LIMIT_HEART_RATE, offsetof(Summary, resting_heart_rate), sizeof(s_summary.resting_heart_rate), true},
    {MESSAGE_KEY_DistanceM, 0, LIMIT_DISTANCE_M, offsetof(Summary, distance_m), sizeof(s_summary.distance_m), true},
    {MESSAGE_KEY_Floors, 0, LIMIT_FLOORS, offsetof(Summary, floors), sizeof(s_summary.floors), true},
    {MESSAGE_KEY_ActiveMinutes, 0, LIMIT_MINUTES, offsetof(Summary, active_minutes), sizeof(s_summary.active_minutes), true},
    {MESSAGE_KEY_Calories, 0, LIMIT_CALORIES, offsetof(Summary, calories), sizeof(s_summary.calories), true},
    {MESSAGE_KEY_SleepLight, 0, LIMIT_MINUTES, offsetof(Summary, sleep_light), sizeof(s_summary.sleep_light), true},
    {MESSAGE_KEY_SleepDeep, 0, LIMIT_MINUTES, offsetof(Summary, sleep_deep), sizeof(s_summary.sleep_deep), true},
    {MESSAGE_KEY_SleepRem, 0, LIMIT_MINUTES, offsetof(Summary, sleep_rem), sizeof(s_summary.sleep_rem), true},
    {MESSAGE_KEY_SleepAwake, 0, LIMIT_MINUTES, offsetof(Summary, sleep_awake), sizeof(s_summary.sleep_awake), true},
    {MESSAGE_KEY_Respiratory, 0, LIMIT_TENTHS, offsetof(Summary, respiratory_rate), sizeof(s_summary.respiratory_rate), true},
    {MESSAGE_KEY_Spo2, 0, LIMIT_TENTHS, offsetof(Summary, spo2), sizeof(s_summary.spo2), true},
    // Skin temperature in tenths of a degree Celsius, -400..600; -1 is the unknown sentinel.
    {MESSAGE_KEY_SkinTemp, LIMIT_SKIN_TEMP_LOW, LIMIT_SKIN_TEMP, offsetof(Summary, skin_temp), sizeof(s_summary.skin_temp), true},
    {MESSAGE_KEY_Hrv, 0, LIMIT_TENTHS, offsetof(Summary, hrv), sizeof(s_summary.hrv), true},
    {MESSAGE_KEY_WeightG, 0, LIMIT_WEIGHT_G, offsetof(Summary, weight_g), sizeof(s_summary.weight_g), true},
    {MESSAGE_KEY_Vo2Max, 0, LIMIT_TENTHS, offsetof(Summary, vo2_max), sizeof(s_summary.vo2_max), true},
#if CAP_BATTERY
    {MESSAGE_KEY_BatteryLevel, 0, LIMIT_BATTERY_LEVEL, offsetof(Summary, battery_level), sizeof(s_summary.battery_level), true},
    // 0 means the device never synced; the store and this check share one epoch window.
    {MESSAGE_KEY_BatterySync, 0, LIMIT_BATTERY_SYNC, offsetof(Summary, battery_sync), sizeof(s_summary.battery_sync), false},
#endif
  };
  for (size_t i = 0; i < sizeof(fields) / sizeof(fields[0]); i++) {
    if (read_field(iter, fields[i].key, fields[i].low, fields[i].high, fields[i].allow_unknown,
                   (uint8_t *)&s_summary + fields[i].off, fields[i].width)) {
      touched = true;
    }
  }
  READ_FIELD(iter, MESSAGE_KEY_TextSize, 0, 4, false, s_summary.text_size);
  READ_FIELD(iter, MESSAGE_KEY_Font, 0, 2, false, s_summary.font);
  // Only a real 1..24 is a goal; a value outside it falls back to the default, as storage does.
  if (read_number(iter, MESSAGE_KEY_ActiveHoursGoal, 1, LIMIT_ACTIVE_HOURS, false, &value)) {
    s_summary.active_hours_goal = (int8_t)value;
    touched = true;
  } else if (dict_find(iter, MESSAGE_KEY_ActiveHoursGoal)) {
    s_summary.active_hours_goal = STORE_DEFAULT_ACTIVE_HOURS_GOAL;
    touched = true;
  }
  // Signed delta from baseline: INT16_MIN unknown, otherwise -200..200, and -1 is a reading.
  if (read_number(iter, MESSAGE_KEY_SkinTempDelta, INT16_MIN, LIMIT_SKIN_DELTA, false, &value) &&
      (value == INT16_MIN || value >= -LIMIT_SKIN_DELTA)) {
    s_summary.skin_temp_delta = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_EnabledMask, 0, 0x7FFFFFFF, false, &value)) {
    s_summary.enabled_mask = (uint32_t)value & ((1u << METRIC_COUNT) - 1u);
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_UpdatedAt, 0, LIMIT_UPDATED_AT, false, &value)) {
    s_summary.updated_at = value;
    updated_seen = true;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Status)) && cstring_ok(tuple)) {
    s_status = status_from_text(tuple->value->cstring);
    s_dropped_error = false;
    s_has_status_before_drop = false;
    status_ok = s_status == HEALTH_OK;
    // A status without a detail must not keep showing the previous error's string.
    s_detail[0] = '\0';
    touched = true;
  }
  if (read_text(iter, MESSAGE_KEY_StatusDetail, s_detail, sizeof(s_detail), 0)) {
    detail_seen = true;
    touched = true;
  }
  if (read_text(iter, MESSAGE_KEY_Source, s_summary.source, sizeof(s_summary.source), 0)) {
    touched = true;
  }
  if (read_text(iter, MESSAGE_KEY_RestingSource, s_summary.resting_source,
               sizeof(s_summary.resting_source), 0)) {
    touched = true;
  }
#if CAP_BATTERY
  // A word outside the six the plugin sends is not a battery state, so it is dropped.
  if ((tuple = dict_find(iter, MESSAGE_KEY_BatteryStatus)) && cstring_ok(tuple)) {
    int code = battery_status_code(tuple->value->cstring);
    if (code >= 0) {
      s_summary.battery_status = (uint8_t)code;
      touched = true;
    }
  }
  if (read_text(iter, MESSAGE_KEY_BatteryName, s_summary.battery_name,
                 sizeof(s_summary.battery_name), 20)) {
    touched = true;
  }
#endif
  if ((tuple = dict_find(iter, MESSAGE_KEY_OverviewRows)) && cstring_ok(tuple) &&
      strlen(tuple->value->cstring) <= OVERVIEW_ROWS_MAX &&
      storage_valid_overview_rows(tuple->value->cstring)) {
    snprintf(s_summary.overview_rows, sizeof(s_summary.overview_rows), "%s",
             tuple->value->cstring);
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_WatchBlob)) && tuple->type == TUPLE_BYTE_ARRAY) {
    if (workout_apply(tuple->value->data, tuple->length)) blob_touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_HeartSeries)) && tuple->type == TUPLE_BYTE_ARRAY) {
    uint16_t length = tuple->length;
    if (length > sizeof(s_summary.heart_series)) length = sizeof(s_summary.heart_series);
    memset(s_summary.heart_series, 0, sizeof(s_summary.heart_series));
    memcpy(s_summary.heart_series, tuple->value->data, length);
    series_seen = true;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_PageOrder)) && cstring_ok(tuple) &&
      storage_valid_page_order(tuple->value->cstring)) {
    snprintf(s_summary.page_order, sizeof(s_summary.page_order), "%s", tuple->value->cstring);
    touched = true;
  }
  {
    const struct { uint32_t key; int32_t high; uint8_t off; } tail[] = {
      {MESSAGE_KEY_Flags, 0x1F, offsetof(Summary, flags)},
      {MESSAGE_KEY_Swipe, 2, offsetof(Summary, swipe)},
      {MESSAGE_KEY_Tap, 2, offsetof(Summary, tap)},
      {MESSAGE_KEY_Units, 2, offsetof(Summary, units)},
    };
    for (size_t i = 0; i < sizeof(tail) / sizeof(tail[0]); i++) {
      if (read_field(iter, tail[i].key, 0, tail[i].high, false, (uint8_t *)&s_summary + tail[i].off, 1)) {
        touched = true;
      }
    }
#if CAP_LOOK
    read_field(iter, MESSAGE_KEY_PageStats, 0, 0x0FFF, false,
             (uint8_t *)&s_summary.page_stats, 2);
#endif
    const struct { uint32_t key; int32_t high; uint8_t off; } look[] = {
      {MESSAGE_KEY_Theme, 2, offsetof(Summary, theme)},
      {MESSAGE_KEY_Accent, 5, offsetof(Summary, accent)},
    };
    for (size_t i = 0; i < sizeof(look) / sizeof(look[0]); i++) {
      read_field(iter, look[i].key, 0, look[i].high, false, (uint8_t *)&s_summary + look[i].off, 1);
    }
  }
  // Normalize once at the boundary, before the early return: the look/overview fields are
  // the only ones compared afterwards, so a set sanitize that merely resets an unsupported
  // field or restates a value does not count as a change and skips the persist below.
  storage_sanitize(&s_summary);
  if (!touched &&
      (s_summary.theme != look_before[0] || s_summary.accent != look_before[1] ||
       s_summary.text_size != look_before[2] || s_summary.font != look_before[3] ||
#if CAP_LOOK
       s_summary.page_stats != page_stats_before ||
#endif
       overview_changed(overview_before, s_summary.overview_rows))) {
    touched = true;
  }
  if (s_dropped_error && (touched || blob_touched) && !detail_seen) {
    // A completed resync supersedes the dropped-message error once real data lands:
    // restore the phone-sent status the drop overwrote, and leave a fresh detail
    // carried by this very message alone (detail_seen) instead of wiping it.
    s_dropped_error = false;
    s_status = s_has_status_before_drop ? s_status_before_drop : HEALTH_OK;
    s_has_status_before_drop = false;
    s_detail[0] = '\0';
  }
  if (!touched && !blob_touched) return;

  // A blob-only message (a fresh workout set with no summary change) redraws below without
  // the persist here: workout_apply already wrote the blob, so saving would rewrite the
  // unchanged summary record to stable storage for nothing.
  if (touched) {
    // The series carries the day it belongs to, so the accepted day is stored beside the bytes.
    // Any status advances it when a non-empty series arrives with its own UpdatedAt; without
    // UpdatedAt the series is stored but no day is claimed for it. Only an ok payload with no
    // series, its own newer UpdatedAt and no zero series clears the curve and the day.
    bool series_empty = true;
    for (int i = 0; i < (int)sizeof(s_summary.heart_series); i++) {
      if (s_summary.heart_series[i] != 0) {
        series_empty = false;
        break;
      }
    }
    long updated_day = storage_day_index((time_t)s_summary.updated_at);
    if (series_seen && !series_empty && updated_seen && updated_day >= 0) {
      s_series_day = updated_day;
    } else if (status_ok && !series_seen && updated_seen && updated_day > s_series_day) {
      memset(s_summary.heart_series, 0, sizeof(s_summary.heart_series));
      s_series_day = -1;
    }
    // A zero series is the clear message: it drops the curve and its day on any status.
    // Contract: a HeartSeries-only message of 24 zeros clears the curve and its day, so PKJS can
    // reset the watch after an account switch without sending any other key.
    if (series_seen && series_empty) s_series_day = -1;
    s_summary.series_day = (int32_t)s_series_day;

    updating_clear();
    s_save_pending = !storage_save(&s_summary);
    request_redraw();
    if (s_save_pending) updating_arm();
  } else {
    updating_clear();
    request_redraw();
  }
}

static void outbox_failed(DictionaryIterator *iter, AppMessageResult reason, void *context) {
  (void)iter;
  (void)reason;
  (void)context;
  updating_clear();
  request_redraw();
}

static void inbox_dropped(AppMessageResult reason, void *context) {
  (void)context;
  if (!s_dropped_error) {
    s_status_before_drop = s_status;
    s_has_status_before_drop = true;
  }
  s_dropped_error = true;
  s_status = HEALTH_ERROR;
  snprintf(s_detail, sizeof(s_detail), "%s",
           reason == APP_MSG_BUFFER_OVERFLOW ? "Update too big" : "Messages unavailable");
  ui_redraw();
}

void health_init(void) {
  reset_summary();
  storage_load(&s_summary);
  workout_load();
  // The accepted day is stored, not re-derived from updated_at: a failed payload can advance
  // the stamp without replacing the curve.
  s_series_day = s_summary.series_day;
  app_message_register_inbox_received(inbox_received);
  app_message_register_outbox_failed(outbox_failed);
  app_message_register_inbox_dropped(inbox_dropped);
}

// The full payload is 53 keys plus the 240-byte workout blob, ~920 bytes worst case on
// the error-replay path. Aplite cannot spare a 1024-byte heap buffer next to its 24 KiB
// segment, so there the phone splits the payload across messages (quarters, then the blob)
// and this inbox only has to hold one quarter; the outbox is 32 bytes there to keep heap
// headroom for the inbox, while other platforms keep 128 bytes because the watch sends only
// tiny Request/Refresh flags. Opening runs before ui_init (see main.c): after the window
// exists the open never returns on the Aplite emulator.
void health_open_messages(void) {
#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  AppMessageResult rc = app_message_open(256, 32);
#else
  AppMessageResult rc = app_message_open(1024, 128);
#endif
  if (rc != APP_MSG_OK) inbox_dropped(rc, NULL);
}

void health_deinit(void) {
  updating_clear();
  // app_message_close() is not part of the public SDK 4.44 API; the OS frees the buffers at exit.
  app_message_deregister_callbacks();
}

void health_request(void) {
  // Opening the app syncs by itself once the stored summary is old enough to be stale on the
  // phone; a quick reopen still asks for the cached copy.
  if (time(NULL) - s_summary.updated_at >= AUTO_REFRESH_SECONDS) {
    health_refresh();
    return;
  }
  send_flag(MESSAGE_KEY_Request);
}

void health_refresh(void) {
  s_updating = true;
  s_updating_at = time(NULL);
  // The expiry runs on its own timer: waiting for the minute tick left the flag up too long.
  updating_arm();
  send_flag(MESSAGE_KEY_Refresh);
  ui_redraw();
}

const Summary *health_summary(void) {
  return &s_summary;
}

bool health_has_data(void) {
  return s_summary.updated_at != 0;
}

bool health_is_updating(void) {
  return s_updating && (time(NULL) - s_updating_at) <= UPDATING_SECONDS;
}

HealthStatus health_status(void) {
  // A status the phone sent wins outright: a partial core fetch is stale even when its
  // timestamp is fresh.
  if (s_status != HEALTH_OK) return s_status;
  if (s_summary.updated_at == 0) return HEALTH_STALE;
  if (time(NULL) - s_summary.updated_at > STALE_SECONDS) return HEALTH_STALE;
  return HEALTH_OK;
}

const char *health_status_text(void) {
  HealthStatus status = health_status();
  // Only a healthy or stale state may say "Updating": a real alert must stay on screen while a
  // refresh is in flight, or pressing Select would hide Reconnect, Offline or an error.
  if (health_is_updating() && (status == HEALTH_OK || status == HEALTH_STALE)) return "Updating";
  if (status == HEALTH_ERROR && s_detail[0]) {
    snprintf(s_status_line, sizeof(s_status_line), "Error %s", s_detail);
    return s_status_line;
  }
  // The empty state draws its own hint, so "Stale" is only ever read with data.
  static const char *const words[] = {"Up to date", "Stale", "Reconnect in settings", "Offline", "Error"};
  return words[status <= HEALTH_ERROR ? status : HEALTH_ERROR];
}
