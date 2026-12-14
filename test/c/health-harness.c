/* Host checks for health.c inbox handling: the HeartSeries/UpdatedAt coupling,
 * StatusDetail clearing and the ActiveHoursGoal reset. storage.c is included
 * whole (persist stubs copied from storage-harness.c); health.c is included
 * whole against fake AppMessage/timer/dict symbols from test/c/stub/pebble.h.
 * Built twice (plain + Aplite) by run-storage-tests.cjs. */
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#include "../../src/c/storage.h"

typedef struct {
  bool exists;
  int size;
  uint8_t data[512];
} Slot;

static Slot slots[2];

static Slot *slot_for(uint32_t key) {
  if (key == STORE_KEY) return &slots[0];
  if (key == WORKOUT_KEY) return &slots[1];
  return NULL;
}

bool persist_exists(const uint32_t key) {
  Slot *slot = slot_for(key);
  return slot && slot->exists;
}

int persist_get_size(const uint32_t key) {
  Slot *slot = slot_for(key);
  return slot && slot->exists ? slot->size : 0;
}

int persist_read_data(const uint32_t key, void *buffer, const size_t buffer_size) {
  Slot *slot = slot_for(key);
  if (!slot || !slot->exists || buffer_size < (size_t)slot->size) return -1;
  memcpy(buffer, slot->data, (size_t)slot->size);
  return slot->size;
}

int persist_write_data(const uint32_t key, const void *data, const size_t data_size) {
  Slot *slot = slot_for(key);
  if (!slot || data_size > sizeof(slot->data)) return -1;
  memcpy(slot->data, data, data_size);
  slot->size = (int)data_size;
  slot->exists = true;
  return (int)data_size;
}

/* AppMessage fakes against test/c/stub/pebble.h. */
static AppMessageInboxReceivedCallback g_inbox;
static void *g_inbox_context;

AppMessageResult app_message_open(const uint32_t inbound_size, const uint32_t outbound_size) {
  (void)inbound_size;
  (void)outbound_size;
  return APP_MSG_OK;
}

void app_message_close(void) {}

void app_message_register_inbox_received(AppMessageInboxReceivedCallback callback) {
  g_inbox = callback;
  g_inbox_context = NULL;
}

void app_message_register_outbox_failed(AppMessageOutboxFailedCallback callback) {
  (void)callback;
}

void app_message_deregister_callbacks(void) {}

AppMessageResult app_message_outbox_begin(DictionaryIterator **iterator) {
  static DictionaryIterator outbox;
  *iterator = &outbox;
  return APP_MSG_OK;
}

AppMessageResult app_message_outbox_send(void) {
  return APP_MSG_OK;
}

Tuple *dict_find(const DictionaryIterator *iter, const uint32_t key) {
  if (!iter) return NULL;
  for (uint16_t i = 0; i < iter->count; i++) {
    if (iter->tuples[i].key == key) return &iter->tuples[i];
  }
  return NULL;
}

bool dict_write_int(DictionaryIterator *iter, const uint32_t key, const void *value,
                    const uint8_t size, const bool truncate) {
  (void)iter;
  (void)key;
  (void)value;
  (void)size;
  (void)truncate;
  return true;
}

AppTimer *app_timer_register(const uint32_t timeout_ms, AppTimerCallback callback, void *context) {
  static int token;
  (void)timeout_ms;
  (void)callback;
  (void)context;
  return (AppTimer *)&token;
}

void app_timer_cancel(AppTimer *timer) {
  (void)timer;
}

void ui_redraw(void) {}

#include "../../src/c/storage.c"
#include "../../src/c/health.c"

static int failures;

#define CHECK(condition)                                                       \
  do {                                                                         \
    if (!(condition)) {                                                        \
      printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #condition);       \
      failures++;                                                              \
    }                                                                          \
  } while (0)

static Tuple tuples[8];
static TupleValue values[8];
static int tuple_count;

static void fm_reset(void) {
  tuple_count = 0;
  memset(tuples, 0, sizeof(tuples));
  memset(values, 0, sizeof(values));
}

static void fm_int(const uint32_t key, const int32_t value) {
  Tuple *tuple = &tuples[tuple_count];
  TupleValue *val = &values[tuple_count];
  val->int32 = value;
  tuple->key = key;
  tuple->type = TUPLE_INT;
  tuple->length = 4;
  tuple->value = val;
  tuple_count++;
}

static void fm_str(const uint32_t key, const char *value) {
  Tuple *tuple = &tuples[tuple_count];
  TupleValue *val = &values[tuple_count];
  val->cstring = (char *)value;
  tuple->key = key;
  tuple->type = TUPLE_CSTRING;
  tuple->length = (uint16_t)(strlen(value) + 1);
  tuple->value = val;
  tuple_count++;
}

static void fm_bytes(const uint32_t key, uint8_t *data, const uint16_t length) {
  Tuple *tuple = &tuples[tuple_count];
  TupleValue *val = &values[tuple_count];
  val->data = data;
  tuple->key = key;
  tuple->type = TUPLE_BYTE_ARRAY;
  tuple->length = length;
  tuple->value = val;
  tuple_count++;
}

static void deliver(void) {
  DictionaryIterator iter = {tuples, (uint16_t)tuple_count, 0};
  g_inbox(&iter, g_inbox_context);
}

static time_t noon_2026_01(const int day) {
  struct tm when = {0};
  when.tm_year = 126;
  when.tm_mon = 0;
  when.tm_mday = day;
  when.tm_hour = 12;
  when.tm_isdst = -1;
  return mktime(&when);
}

int main(void) {
  uint8_t curve[24];
  uint8_t zeros[24] = {0};
  for (int i = 0; i < 24; i++) curve[i] = (uint8_t)(58 + i * 2);
  const time_t day1 = noon_2026_01(5);
  const time_t day2 = noon_2026_01(6);

  health_init();
  CHECK(g_inbox != NULL);

  /* S1: fresh curve stamped with its own day. */
  fm_reset();
  fm_bytes(MESSAGE_KEY_HeartSeries, curve, sizeof(curve));
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)day1);
  fm_str(MESSAGE_KEY_Status, "ok");
  deliver();
  CHECK(health_summary()->heart_series[0] == curve[0]);
  CHECK(health_summary()->series_day == storage_day_index(day1));

  /* S2: a same-day status part without a curve keeps the curve. */
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)day1);
  fm_str(MESSAGE_KEY_Status, "ok");
  deliver();
  CHECK(health_summary()->heart_series[0] == curve[0]);
  CHECK(health_summary()->series_day == storage_day_index(day1));

  /* S3: a next-day status part without a curve clears it. */
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)day2);
  fm_str(MESSAGE_KEY_Status, "ok");
  deliver();
  CHECK(health_summary()->heart_series[0] == 0);
  CHECK(health_summary()->series_day == -1);

  /* S4: a fresh curve lands on the new day; a zero curve unstamps it. */
  fm_reset();
  fm_bytes(MESSAGE_KEY_HeartSeries, curve, sizeof(curve));
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)day2);
  fm_str(MESSAGE_KEY_Status, "ok");
  deliver();
  CHECK(health_summary()->series_day == storage_day_index(day2));
  fm_reset();
  fm_bytes(MESSAGE_KEY_HeartSeries, zeros, sizeof(zeros));
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)day2);
  fm_str(MESSAGE_KEY_Status, "ok");
  deliver();
  CHECK(health_summary()->series_day == -1);

  /* S5: error detail shows, then a healthy status clears it. */
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
  fm_str(MESSAGE_KEY_Status, "error");
  fm_str(MESSAGE_KEY_StatusDetail, "Boom");
  deliver();
  CHECK(strcmp(health_status_text(), "Error Boom") == 0);
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
  fm_str(MESSAGE_KEY_Status, "ok");
  deliver();
  CHECK(strstr(health_status_text(), "Boom") == NULL);

  /* S6: a present-but-invalid ActiveHoursGoal resets to the default. */
  fm_reset();
  fm_int(MESSAGE_KEY_ActiveHoursGoal, 12);
  deliver();
  CHECK(health_summary()->active_hours_goal == 12);
  fm_reset();
  fm_int(MESSAGE_KEY_ActiveHoursGoal, -1);
  deliver();
  CHECK(health_summary()->active_hours_goal == STORE_DEFAULT_ACTIVE_HOURS_GOAL);

  /* S7: the inbox field table. Every row accepts its good value, rejects high+1,
   * and (where allow_unknown) accepts the -1 sentinel. */
  {
    static const struct { uint32_t key; size_t off; uint8_t width; int32_t good; int32_t high; bool unknown; } rows[] = {
      {MESSAGE_KEY_Steps, offsetof(Summary, steps), sizeof(s_summary.steps), 1, LIMIT_STEPS, true},
      {MESSAGE_KEY_StepGoal, offsetof(Summary, step_goal), sizeof(s_summary.step_goal), 1, LIMIT_STEPS, true},
      {MESSAGE_KEY_ActiveZoneMinutes, offsetof(Summary, active_zone_minutes), sizeof(s_summary.active_zone_minutes), 1, LIMIT_MINUTES, true},
      {MESSAGE_KEY_ZoneFatBurn, offsetof(Summary, zone_fat_burn), sizeof(s_summary.zone_fat_burn), 1, LIMIT_MINUTES, true},
      {MESSAGE_KEY_ZoneCardio, offsetof(Summary, zone_cardio), sizeof(s_summary.zone_cardio), 1, LIMIT_MINUTES, true},
      {MESSAGE_KEY_ZonePeak, offsetof(Summary, zone_peak), sizeof(s_summary.zone_peak), 1, LIMIT_MINUTES, true},
      {MESSAGE_KEY_ActiveHours, offsetof(Summary, active_hours), sizeof(s_summary.active_hours), 1, LIMIT_ACTIVE_HOURS, true},
      {MESSAGE_KEY_ExerciseDays, offsetof(Summary, exercise_days), sizeof(s_summary.exercise_days), 1, LIMIT_EXERCISE_MASK, true},
      {MESSAGE_KEY_SleepMinutes, offsetof(Summary, sleep_minutes), sizeof(s_summary.sleep_minutes), 1, LIMIT_MINUTES, true},
      {MESSAGE_KEY_SleepEfficiency, offsetof(Summary, sleep_efficiency), sizeof(s_summary.sleep_efficiency), 1, LIMIT_PERCENT, true},
      {MESSAGE_KEY_LatestHeartRate, offsetof(Summary, latest_heart_rate), sizeof(s_summary.latest_heart_rate), 1, LIMIT_HEART_RATE, true},
      {MESSAGE_KEY_RestingHeartRate, offsetof(Summary, resting_heart_rate), sizeof(s_summary.resting_heart_rate), 1, LIMIT_HEART_RATE, true},
      {MESSAGE_KEY_DistanceM, offsetof(Summary, distance_m), sizeof(s_summary.distance_m), 1, LIMIT_DISTANCE_M, true},
      {MESSAGE_KEY_Floors, offsetof(Summary, floors), sizeof(s_summary.floors), 1, LIMIT_FLOORS, true},
      {MESSAGE_KEY_ActiveMinutes, offsetof(Summary, active_minutes), sizeof(s_summary.active_minutes), 1, LIMIT_MINUTES, true},
      {MESSAGE_KEY_Calories, offsetof(Summary, calories), sizeof(s_summary.calories), 1, LIMIT_CALORIES, true},
      {MESSAGE_KEY_SleepLight, offsetof(Summary, sleep_light), sizeof(s_summary.sleep_light), 1, LIMIT_MINUTES, true},
      {MESSAGE_KEY_SleepDeep, offsetof(Summary, sleep_deep), sizeof(s_summary.sleep_deep), 1, LIMIT_MINUTES, true},
      {MESSAGE_KEY_SleepRem, offsetof(Summary, sleep_rem), sizeof(s_summary.sleep_rem), 1, LIMIT_MINUTES, true},
      {MESSAGE_KEY_SleepAwake, offsetof(Summary, sleep_awake), sizeof(s_summary.sleep_awake), 1, LIMIT_MINUTES, true},
      {MESSAGE_KEY_Respiratory, offsetof(Summary, respiratory_rate), sizeof(s_summary.respiratory_rate), 1, LIMIT_TENTHS, true},
      {MESSAGE_KEY_Spo2, offsetof(Summary, spo2), sizeof(s_summary.spo2), 1, LIMIT_TENTHS, true},
      {MESSAGE_KEY_SkinTemp, offsetof(Summary, skin_temp), sizeof(s_summary.skin_temp), 0, LIMIT_SKIN_TEMP, true},
      {MESSAGE_KEY_Hrv, offsetof(Summary, hrv), sizeof(s_summary.hrv), 1, LIMIT_TENTHS, true},
      {MESSAGE_KEY_WeightG, offsetof(Summary, weight_g), sizeof(s_summary.weight_g), 1, LIMIT_WEIGHT_G, true},
      {MESSAGE_KEY_Vo2Max, offsetof(Summary, vo2_max), sizeof(s_summary.vo2_max), 1, LIMIT_TENTHS, true},
#if CAP_BATTERY
      {MESSAGE_KEY_BatteryLevel, offsetof(Summary, battery_level), sizeof(s_summary.battery_level), 50, LIMIT_BATTERY_LEVEL, true},
      {MESSAGE_KEY_BatterySync, offsetof(Summary, battery_sync), sizeof(s_summary.battery_sync), 1733700000, LIMIT_BATTERY_SYNC, false},
#endif
    };
    for (size_t i = 0; i < sizeof(rows) / sizeof(rows[0]); i++) {
      int32_t got = 0;
      fm_reset();
      fm_int(rows[i].key, rows[i].good);
      deliver();
      memcpy(&got, (const uint8_t *)health_summary() + rows[i].off,
             rows[i].width < sizeof(got) ? rows[i].width : sizeof(got));
      CHECK(got == rows[i].good);
      fm_reset();
      fm_int(rows[i].key, rows[i].high + 1);
      deliver();
      {
        int32_t after = 0;
        memcpy(&after, (const uint8_t *)health_summary() + rows[i].off,
               rows[i].width < sizeof(after) ? rows[i].width : sizeof(after));
        CHECK(after == rows[i].good);
      }
      if (rows[i].unknown) {
        fm_reset();
        fm_int(rows[i].key, -1);
        deliver();
        {
          int32_t after = -1;  // pre-fill: sign-extends narrow all-ones sentinel reads
          memcpy(&after, (const uint8_t *)health_summary() + rows[i].off,
                 rows[i].width < sizeof(after) ? rows[i].width : sizeof(after));
          CHECK(after == -1);
        }
      }
    }
  }
#if CAP_BATTERY
  /* Battery words: a known word maps, an unknown word is dropped, empty is unknown. */
  fm_reset();
  fm_str(MESSAGE_KEY_BatteryStatus, "High");
  deliver();
  CHECK(health_summary()->battery_status == BATTERY_STATUS_HIGH);
  fm_reset();
  fm_str(MESSAGE_KEY_BatteryStatus, "Purple");
  deliver();
  CHECK(health_summary()->battery_status == BATTERY_STATUS_HIGH);
  fm_reset();
  fm_str(MESSAGE_KEY_BatteryStatus, "");
  deliver();
  CHECK(health_summary()->battery_status == BATTERY_STATUS_UNKNOWN);
#endif
  /* Status words map onto the health_status enum. */
  {
    static const struct { const char *word; HealthStatus want; } words[] = {
      {"auth", HEALTH_AUTH}, {"offline", HEALTH_OFFLINE}, {"error", HEALTH_ERROR},
      {"stale", HEALTH_STALE}, {"ok", HEALTH_OK},
    };
    for (size_t i = 0; i < sizeof(words) / sizeof(words[0]); i++) {
      fm_reset();
      fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
      fm_str(MESSAGE_KEY_Status, words[i].word);
      deliver();
      CHECK(health_status() == words[i].want);
    }
  }

  if (failures) {
    printf("health harness: %d failure(s)\n", failures);
    return 1;
  }
#if defined(PBL_PLATFORM_APLITE)
  printf("health harness (aplite): all checks passed\n");
#else
  printf("health harness (all platforms): all checks passed\n");
#endif
  return 0;
}
