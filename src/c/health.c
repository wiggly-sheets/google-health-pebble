#include "health.h"

#include "ui.h"
#include "caps.h"

#define STALE_SECONDS (15 * 60)
#define UPDATING_SECONDS 30
#define TEXT_MAX 40

static Summary s_summary;
static HealthStatus s_status = HEALTH_OK;
// Local day whose heart series was last accepted from a payload carrying its own UpdatedAt.
// Stored with the record, so a failed payload that advances UpdatedAt cannot re-base the curve
// after a restart.
static long s_series_day = -1;
static bool s_updating;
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
  if (s_updating_timer) {
    app_timer_cancel(s_updating_timer);
    s_updating_timer = NULL;
  }
  s_updating = false;
}

/** The flag expires on its own, so a lost answer cannot leave "Updating" on screen. */
static void updating_expired(void *data) {
  (void)data;
  s_updating_timer = NULL;
  s_updating = false;
  ui_redraw();
}

static void updating_arm(void) {
  if (s_updating_timer) app_timer_cancel(s_updating_timer);
  s_updating_timer = app_timer_register(UPDATING_SECONDS * 1000, updating_expired, NULL);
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

#if CAP_BATTERY
/** The phone's word as the stored code, or -1 when it is not one of the six. */
static int battery_status_code(const char *text) {
  if (!text || !text[0]) return BATTERY_STATUS_UNKNOWN;
  if (strcmp(text, "High") == 0) return BATTERY_STATUS_HIGH;
  if (strcmp(text, "Medium") == 0) return BATTERY_STATUS_MEDIUM;
  if (strcmp(text, "Low") == 0) return BATTERY_STATUS_LOW;
  if (strcmp(text, "Empty") == 0) return BATTERY_STATUS_EMPTY;
  if (strcmp(text, "Reconnect") == 0) return BATTERY_STATUS_RECONNECT;
  return -1;
}
#endif

static HealthStatus status_from_text(const char *text) {
  if (text) {
    if (strcmp(text, "auth") == 0) return HEALTH_AUTH;
    if (strcmp(text, "offline") == 0) return HEALTH_OFFLINE;
    if (strcmp(text, "error") == 0) return HEALTH_ERROR;
    if (strcmp(text, "stale") == 0) return HEALTH_STALE;
  }
  return HEALTH_OK;
}

/** A cstring tuple whose terminator sits inside its own length; %s and strcmp read past it otherwise. Length counts the NUL, so the last byte decides. */
static bool cstring_ok(const Tuple *tuple) {
  return tuple->type == TUPLE_CSTRING && tuple->length > 0 &&
         ((const char *)tuple->value->cstring)[tuple->length - 1] == '\0';
}

static void inbox_received(DictionaryIterator *iter, void *context) {
  int32_t value;
  bool touched = false;
  bool blob_touched = false;
  bool series_seen = false;
  bool updated_seen = false;
  bool status_ok = false;
  Tuple *tuple;

  // Look/overview values are normalized below and compared with this snapshot, so a message
  // that only restates them (or that Aplite resets in sanitize) does not rewrite storage.
  uint8_t look_before[4];  // theme, accent, text size, font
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
  if (read_number(iter, MESSAGE_KEY_Steps, 0, LIMIT_STEPS, true, &value)) {
    s_summary.steps = value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_StepGoal, 0, LIMIT_STEPS, true, &value)) {
    s_summary.step_goal = value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_ActiveZoneMinutes, 0, LIMIT_MINUTES, true, &value)) {
    s_summary.active_zone_minutes = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_ZoneFatBurn, 0, LIMIT_MINUTES, true, &value)) {
    s_summary.zone_fat_burn = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_ZoneCardio, 0, LIMIT_MINUTES, true, &value)) {
    s_summary.zone_cardio = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_ZonePeak, 0, LIMIT_MINUTES, true, &value)) {
    s_summary.zone_peak = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_TextSize, 0, 2, false, &value)) {
    s_summary.text_size = (uint8_t)value;
  }
  if (read_number(iter, MESSAGE_KEY_Font, 0, 2, false, &value)) {
    s_summary.font = (uint8_t)value;
  }
  if (read_number(iter, MESSAGE_KEY_ActiveHours, 0, LIMIT_ACTIVE_HOURS, true, &value)) {
    s_summary.active_hours = (int8_t)value;
    touched = true;
  }
  // Only a real 1..24 is a goal; a value outside it falls back to the default, as storage does.
  if (read_number(iter, MESSAGE_KEY_ActiveHoursGoal, 1, LIMIT_ACTIVE_HOURS, false, &value)) {
    s_summary.active_hours_goal = (int8_t)value;
    touched = true;
  } else if (dict_find(iter, MESSAGE_KEY_ActiveHoursGoal)) {
    s_summary.active_hours_goal = STORE_DEFAULT_ACTIVE_HOURS_GOAL;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_ExerciseDays, 0, LIMIT_EXERCISE_MASK, true, &value)) {
    s_summary.exercise_days = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_SleepMinutes, 0, LIMIT_MINUTES, true, &value)) {
    s_summary.sleep_minutes = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_SleepEfficiency, 0, LIMIT_PERCENT, true, &value)) {
    s_summary.sleep_efficiency = (int8_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_LatestHeartRate, 0, LIMIT_HEART_RATE, true, &value)) {
    s_summary.latest_heart_rate = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_RestingHeartRate, 0, LIMIT_HEART_RATE, true, &value)) {
    s_summary.resting_heart_rate = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_DistanceM, 0, LIMIT_DISTANCE_M, true, &value)) {
    s_summary.distance_m = value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_Floors, 0, LIMIT_FLOORS, true, &value)) {
    s_summary.floors = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_ActiveMinutes, 0, LIMIT_MINUTES, true, &value)) {
    s_summary.active_minutes = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_Calories, 0, LIMIT_CALORIES, true, &value)) {
    s_summary.calories = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_SleepLight, 0, LIMIT_MINUTES, true, &value)) {
    s_summary.sleep_light = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_SleepDeep, 0, LIMIT_MINUTES, true, &value)) {
    s_summary.sleep_deep = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_SleepRem, 0, LIMIT_MINUTES, true, &value)) {
    s_summary.sleep_rem = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_SleepAwake, 0, LIMIT_MINUTES, true, &value)) {
    s_summary.sleep_awake = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_Respiratory, 0, LIMIT_TENTHS, true, &value)) {
    s_summary.respiratory_rate = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_Spo2, 0, LIMIT_TENTHS, true, &value)) {
    s_summary.spo2 = (int16_t)value;
    touched = true;
  }
  // Skin temperature in tenths of a degree Celsius, -400..600; -1 is the unknown sentinel.
  if (read_number(iter, MESSAGE_KEY_SkinTemp, LIMIT_SKIN_TEMP_LOW, LIMIT_SKIN_TEMP, true,
                  &value)) {
    s_summary.skin_temp = (int16_t)value;
    touched = true;
  }
  // Signed delta from baseline: INT16_MIN unknown, otherwise -200..200, and -1 is a reading.
  if (read_number(iter, MESSAGE_KEY_SkinTempDelta, INT16_MIN, LIMIT_SKIN_DELTA, false, &value) &&
      (value == INT16_MIN || value >= -LIMIT_SKIN_DELTA)) {
    s_summary.skin_temp_delta = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_Hrv, 0, LIMIT_TENTHS, true, &value)) {
    s_summary.hrv = (int16_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_WeightG, 0, LIMIT_WEIGHT_G, true, &value)) {
    s_summary.weight_g = value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_Vo2Max, 0, LIMIT_TENTHS, true, &value)) {
    s_summary.vo2_max = (int16_t)value;
    touched = true;
  }
#if CAP_BATTERY
  if (read_number(iter, MESSAGE_KEY_BatteryLevel, 0, LIMIT_BATTERY_LEVEL, true, &value)) {
    s_summary.battery_level = (int8_t)value;
    touched = true;
  }
  // 0 means the device never synced; the store and this check share one epoch window.
  if (read_number(iter, MESSAGE_KEY_BatterySync, 0, LIMIT_BATTERY_SYNC, false, &value)) {
    s_summary.battery_sync = value;
    touched = true;
  }
#endif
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
    status_ok = s_status == HEALTH_OK;
    // A status without a detail must not keep showing the previous error's string.
    s_detail[0] = '\0';
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_StatusDetail)) && cstring_ok(tuple)) {
    snprintf(s_detail, sizeof(s_detail), "%s", tuple->value->cstring);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Source)) && cstring_ok(tuple)) {
    snprintf(s_summary.source, sizeof(s_summary.source), "%s", tuple->value->cstring);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_RestingSource)) && cstring_ok(tuple)) {
    snprintf(s_summary.resting_source, sizeof(s_summary.resting_source), "%s",
             tuple->value->cstring);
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
  if ((tuple = dict_find(iter, MESSAGE_KEY_BatteryName)) && cstring_ok(tuple) &&
      strlen(tuple->value->cstring) <= 20) {
    snprintf(s_summary.battery_name, sizeof(s_summary.battery_name), "%s",
             tuple->value->cstring);
    touched = true;
  }
#endif
  if ((tuple = dict_find(iter, MESSAGE_KEY_OverviewRows)) && cstring_ok(tuple) &&
      strlen(tuple->value->cstring) <= 7 && storage_valid_overview_rows(tuple->value->cstring)) {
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
  if (read_number(iter, MESSAGE_KEY_Flags, 0, 0x0F, false, &value)) {
    s_summary.flags = (uint8_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_Theme, 0, 2, false, &value)) {
    s_summary.theme = (uint8_t)value;
  }
  if (read_number(iter, MESSAGE_KEY_Accent, 0, 5, false, &value)) {
    s_summary.accent = (uint8_t)value;
  }
  if (read_number(iter, MESSAGE_KEY_Swipe, 0, 2, false, &value)) {
    s_summary.swipe = (uint8_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_Tap, 0, 2, false, &value)) {
    s_summary.tap = (uint8_t)value;
    touched = true;
  }
  if (read_number(iter, MESSAGE_KEY_Units, 0, 2, false, &value)) {
    s_summary.units = (uint8_t)value;
    touched = true;
  }
  // Normalize once at the boundary, before the early return: the look/overview fields are
  // the only ones compared afterwards, so a set sanitize merely resets (Aplite) or restates
  // does not count as a change and skips the persist below.
  storage_sanitize(&s_summary);
  if (!touched &&
      (s_summary.theme != look_before[0] || s_summary.accent != look_before[1] ||
       s_summary.text_size != look_before[2] || s_summary.font != look_before[3] ||
       memcmp(overview_before, s_summary.overview_rows, sizeof(overview_before)) != 0)) {
    touched = true;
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
    storage_save(&s_summary);
  } else {
    updating_clear();
  }
  ui_redraw();
}

static void outbox_failed(DictionaryIterator *iter, AppMessageResult reason, void *context) {
  updating_clear();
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
  // 51 keys ride together: the old 512-byte inbox was close to the limit once the metric
  // values and their status text were added.
  app_message_open(1024, 128);
}

void health_deinit(void) {
  updating_clear();
  // app_message_close() is not part of the public SDK 4.44 API; the OS frees the buffers at exit.
  app_message_deregister_callbacks();
}

void health_request(void) {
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
  switch (status) {
    case HEALTH_OK:
      return "Up to date";
    case HEALTH_STALE:
      // The empty state draws its own hint, so this line is only ever read with data.
      return "Stale";
    case HEALTH_AUTH:
      return "Reconnect in settings";
    case HEALTH_OFFLINE:
      return "Offline";
    case HEALTH_ERROR:
    default:
      if (s_detail[0]) {
        snprintf(s_status_line, sizeof(s_status_line), "Error %s", s_detail);
        return s_status_line;
      }
      return "Error";
  }
}
