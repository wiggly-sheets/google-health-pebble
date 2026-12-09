#include "health.h"

#include "ui.h"

#define STALE_SECONDS (15 * 60)
#define UPDATING_SECONDS 30
#define TEXT_MAX 40

static Summary s_summary;
static HealthStatus s_status = HEALTH_OK;
static bool s_updating;
static time_t s_updating_at;
static char s_detail[TEXT_MAX];
static char s_status_line[TEXT_MAX + 8];

static void reset_summary(void) {
  s_summary = (Summary){
      .steps = -1,
      .step_goal = -1,
      .updated_at = 0,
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
      .active_hours_goal = 9,
      .exercise_days = -1,
      .page_order = STORE_DEFAULT_ORDER,
      .enabled_mask = 0,
      .flags = STORE_DEFAULT_FLAGS,
      .theme = 0,
      .text_size = 1,
      .font = 0,
      .accent = 0,
      .swipe = 0,
      .tap = 0,
  };
}

/** PageOrder must be all four letters, each exactly once; anything else keeps the old order. */
static bool valid_page_order(const char *text) {
  if (!text || strlen(text) != 4) return false;
  bool seen[4] = {false, false, false, false};
  for (int i = 0; i < 4; i++) {
    int index = text[i] == 'O' ? 0 : (text[i] == 'T' ? 1 : (text[i] == 'S' ? 2 :
                (text[i] == 'H' ? 3 : -1)));
    if (index < 0 || seen[index]) return false;
    seen[index] = true;
  }
  return true;
}

static void send_flag(uint32_t key) {
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) != APP_MSG_OK) return;
  int32_t one = 1;
  dict_write_int(out, key, &one, sizeof(one), true);
  if (app_message_outbox_send() != APP_MSG_OK) {
    s_updating = false;
    ui_redraw();
  }
}

static HealthStatus status_from_text(const char *text) {
  if (text) {
    if (strcmp(text, "auth") == 0) return HEALTH_AUTH;
    if (strcmp(text, "offline") == 0) return HEALTH_OFFLINE;
    if (strcmp(text, "error") == 0) return HEALTH_ERROR;
    if (strcmp(text, "stale") == 0) return HEALTH_STALE;
  }
  return HEALTH_OK;
}

static void inbox_received(DictionaryIterator *iter, void *context) {
  bool touched = false;
  Tuple *tuple;

  if ((tuple = dict_find(iter, MESSAGE_KEY_Steps))) {
    s_summary.steps = tuple->value->int32;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_StepGoal))) {
    s_summary.step_goal = tuple->value->int32;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_ActiveZoneMinutes))) {
    s_summary.active_zone_minutes = (int16_t)tuple->value->int32;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_ZoneFatBurn))) {
    s_summary.zone_fat_burn = (int16_t)tuple->value->int32;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_ZoneCardio))) {
    s_summary.zone_cardio = (int16_t)tuple->value->int32;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_ZonePeak))) {
    s_summary.zone_peak = (int16_t)tuple->value->int32;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_TextSize))) {
    int32_t size = tuple->value->int32;
    s_summary.text_size = (uint8_t)(size >= 0 && size <= 2 ? size : 1);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Font))) {
    int32_t font = tuple->value->int32;
    s_summary.font = (uint8_t)(font >= 0 && font <= 2 ? font : 0);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_ActiveHours))) {
    s_summary.active_hours = (int16_t)tuple->value->int32;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_ActiveHoursGoal))) {
    int32_t goal = tuple->value->int32;
    s_summary.active_hours_goal = (int16_t)(goal > 0 && goal <= 24 ? goal : 9);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_ExerciseDays))) {
    int32_t mask = tuple->value->int32;
    s_summary.exercise_days = (int16_t)(mask >= 0 && mask <= 127 ? mask : -1);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_SleepMinutes))) {
    s_summary.sleep_minutes = (int16_t)tuple->value->int32;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_SleepEfficiency))) {
    s_summary.sleep_efficiency = (int16_t)tuple->value->int32;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_LatestHeartRate))) {
    s_summary.latest_heart_rate = (int16_t)tuple->value->int32;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_RestingHeartRate))) {
    s_summary.resting_heart_rate = (int16_t)tuple->value->int32;
    touched = true;
  }
  // Every metric value uses a sentinel for "no reading": -1, or INT16_MIN for the signed
  // temperature delta. A value outside its range is dropped and the stored one survives.
  if ((tuple = dict_find(iter, MESSAGE_KEY_DistanceM))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 1000000)) {
      s_summary.distance_m = value;
      touched = true;
    }
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Floors))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 10000)) {
      s_summary.floors = (int16_t)value;
      touched = true;
    }
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_ActiveMinutes))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 1440)) {
      s_summary.active_minutes = (int16_t)value;
      touched = true;
    }
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Calories))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 20000)) {
      s_summary.calories = value;
      touched = true;
    }
  }
  // Sleep stage minutes: -1 unknown, otherwise 0..1440.
  if ((tuple = dict_find(iter, MESSAGE_KEY_SleepLight))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 1440)) {
      s_summary.sleep_light = (int16_t)value;
      touched = true;
    }
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_SleepDeep))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 1440)) {
      s_summary.sleep_deep = (int16_t)value;
      touched = true;
    }
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_SleepRem))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 1440)) {
      s_summary.sleep_rem = (int16_t)value;
      touched = true;
    }
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_SleepAwake))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 1440)) {
      s_summary.sleep_awake = (int16_t)value;
      touched = true;
    }
  }
  // Breaths per minute in tenths: -1 unknown, otherwise 0..1000.
  if ((tuple = dict_find(iter, MESSAGE_KEY_Respiratory))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 1000)) {
      s_summary.respiratory_rate = (int16_t)value;
      touched = true;
    }
  }
  // Oxygen saturation in tenths of a percent: -1 unknown, otherwise 0..1000.
  if ((tuple = dict_find(iter, MESSAGE_KEY_Spo2))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 1000)) {
      s_summary.spo2 = (int16_t)value;
      touched = true;
    }
  }
  // Skin temperature in tenths of a degree Celsius: -1 unknown, otherwise -400..600.
  if ((tuple = dict_find(iter, MESSAGE_KEY_SkinTemp))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= -400 && value <= 600)) {
      s_summary.skin_temp = (int16_t)value;
      touched = true;
    }
  }
  // Signed delta from baseline: INT16_MIN unknown, otherwise -200..200.
  if ((tuple = dict_find(iter, MESSAGE_KEY_SkinTempDelta))) {
    int32_t value = tuple->value->int32;
    if (value == INT16_MIN || (value >= -200 && value <= 200)) {
      s_summary.skin_temp_delta = (int16_t)value;
      touched = true;
    }
  }
  // Heart-rate variability in milliseconds: -1 unknown, otherwise 0..1000.
  if ((tuple = dict_find(iter, MESSAGE_KEY_Hrv))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 1000)) {
      s_summary.hrv = (int16_t)value;
      touched = true;
    }
  }
  // Body weight in grams: -1 unknown, otherwise 0..500000.
  if ((tuple = dict_find(iter, MESSAGE_KEY_WeightG))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 500000)) {
      s_summary.weight_g = value;
      touched = true;
    }
  }
  // VO2 max in tenths of ml/kg/min: -1 unknown, otherwise 0..1000.
  if ((tuple = dict_find(iter, MESSAGE_KEY_Vo2Max))) {
    int32_t value = tuple->value->int32;
    if (value == -1 || (value >= 0 && value <= 1000)) {
      s_summary.vo2_max = (int16_t)value;
      touched = true;
    }
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_EnabledMask))) {
    s_summary.enabled_mask =
        (uint32_t)tuple->value->int32 & ((1u << METRIC_COUNT) - 1u);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_UpdatedAt))) {
    s_summary.updated_at = tuple->value->int32;
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Status)) && tuple->type == TUPLE_CSTRING) {
    s_status = status_from_text(tuple->value->cstring);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_StatusDetail)) && tuple->type == TUPLE_CSTRING) {
    snprintf(s_detail, sizeof(s_detail), "%s", tuple->value->cstring);
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Source)) && tuple->type == TUPLE_CSTRING) {
    snprintf(s_summary.source, sizeof(s_summary.source), "%s", tuple->value->cstring);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_RestingSource)) && tuple->type == TUPLE_CSTRING) {
    snprintf(s_summary.resting_source, sizeof(s_summary.resting_source), "%s",
             tuple->value->cstring);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_HeartSeries)) && tuple->type == TUPLE_BYTE_ARRAY) {
    uint16_t length = tuple->length;
    if (length > sizeof(s_summary.heart_series)) length = sizeof(s_summary.heart_series);
    memset(s_summary.heart_series, 0, sizeof(s_summary.heart_series));
    memcpy(s_summary.heart_series, tuple->value->data, length);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_PageOrder)) && tuple->type == TUPLE_CSTRING &&
      valid_page_order(tuple->value->cstring)) {
    snprintf(s_summary.page_order, sizeof(s_summary.page_order), "%s", tuple->value->cstring);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Flags))) {
    s_summary.flags = (uint8_t)(tuple->value->int32 & 0x7);
    touched = true;
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Theme))) {
    int32_t theme = tuple->value->int32;
    if (theme >= 0 && theme <= 2) {
      s_summary.theme = (uint8_t)theme;
      touched = true;
    }
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Accent))) {
    int32_t accent = tuple->value->int32;
    if (accent >= 0 && accent <= 5) {
      s_summary.accent = (uint8_t)accent;
      touched = true;
    }
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Swipe))) {
    int32_t swipe = tuple->value->int32;
    if (swipe >= 0 && swipe <= 2) {
      s_summary.swipe = (uint8_t)swipe;
      touched = true;
    }
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Tap))) {
    int32_t tap = tuple->value->int32;
    if (tap >= 0 && tap <= 2) {
      s_summary.tap = (uint8_t)tap;
      touched = true;
    }
  }
  if ((tuple = dict_find(iter, MESSAGE_KEY_Units))) {
    int32_t units = tuple->value->int32;
    if (units >= 0 && units <= 2) {
      s_summary.units = (uint8_t)units;
      touched = true;
    }
  }
  if (!touched) return;

  s_updating = false;
  storage_save(&s_summary);
  ui_redraw();
}

static void outbox_failed(DictionaryIterator *iter, AppMessageResult reason, void *context) {
  s_updating = false;
  ui_redraw();
}

void health_init(void) {
  reset_summary();
  storage_load(&s_summary);
  app_message_register_inbox_received(inbox_received);
  app_message_register_outbox_failed(outbox_failed);
  // 36 keys ride together: the old 512-byte inbox was close to the limit once the metric
  // values and their status text were added.
  app_message_open(1024, 128);
}

void health_deinit(void) {
  // app_message_close() is not part of the public SDK 4.44 API; the OS frees the buffers at exit.
  app_message_deregister_callbacks();
}

void health_request(void) {
  send_flag(MESSAGE_KEY_Request);
}

void health_refresh(void) {
  s_updating = true;
  s_updating_at = time(NULL);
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
  if (s_status == HEALTH_AUTH || s_status == HEALTH_OFFLINE || s_status == HEALTH_ERROR) {
    return s_status;
  }
  if (s_summary.updated_at == 0) return HEALTH_STALE;
  if (time(NULL) - s_summary.updated_at > STALE_SECONDS) return HEALTH_STALE;
  return HEALTH_OK;
}

const char *health_status_text(void) {
  if (health_is_updating()) return "Updating";
  switch (health_status()) {
    case HEALTH_OK:
      return "Up to date";
    case HEALTH_STALE:
      return health_has_data() ? "Stale" : "No data";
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
