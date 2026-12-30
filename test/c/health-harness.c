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
  uint8_t data[512];  // test headroom: production values stay <=240 bytes (WORKOUT_MAX)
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
  return slot && slot->exists ? slot->size : -1;
}

static bool g_fail_read_short;
int persist_read_data(const uint32_t key, void *buffer, const size_t buffer_size) {
  Slot *slot = slot_for(key);
  if (!slot || !slot->exists || buffer_size < (size_t)slot->size) return -1;
  if (g_fail_read_short) return slot->size - 1;
  memcpy(buffer, slot->data, (size_t)slot->size);
  return slot->size;
}

static bool g_fail_store_write;
static bool g_fail_workout_write;
static int g_store_writes;
int persist_write_data(const uint32_t key, const void *data, const size_t data_size) {
  Slot *slot = slot_for(key);
  if (!slot || data_size > sizeof(slot->data)) return -1;
  if (g_fail_store_write && key == STORE_KEY) return -1;
  if (g_fail_workout_write && key == WORKOUT_KEY) return -1;
  if (key == STORE_KEY) g_store_writes += 1;
  memcpy(slot->data, data, data_size);
  slot->size = (int)data_size;
  slot->exists = true;
  return (int)data_size;
}

/* AppMessage fakes against test/c/stub/pebble.h. */
static AppMessageInboxReceivedCallback g_inbox;
static void *g_inbox_context;
static AppMessageOutboxFailedCallback g_outbox_failed;
static uint32_t g_open_inbound;
static uint32_t g_open_outbound;
static uint32_t g_written_key;
static uint8_t g_written[4];
static uint8_t g_written_size;
static AppTimerCallback g_timer_callback;
static void *g_timer_context;

static bool g_fail_open;
AppMessageResult app_message_open(const uint32_t inbound_size, const uint32_t outbound_size) {
  if (g_fail_open) return APP_MSG_BUSY;
  g_open_inbound = inbound_size;
  g_open_outbound = outbound_size;
  return APP_MSG_OK;
}

void app_message_close(void) {}

void app_message_register_inbox_received(AppMessageInboxReceivedCallback callback) {
  g_inbox = callback;
  g_inbox_context = NULL;
}

void app_message_register_outbox_failed(AppMessageOutboxFailedCallback callback) {
  g_outbox_failed = callback;
}

static AppMessageInboxDroppedCallback g_inbox_dropped;
void app_message_deregister_callbacks(void) {
  g_inbox = NULL;
  g_outbox_failed = NULL;
  g_inbox_dropped = NULL;
}

static bool g_fail_outbox_begin;
static bool g_fail_outbox_send;
AppMessageResult app_message_outbox_begin(DictionaryIterator **iterator) {
  static DictionaryIterator outbox;
  if (g_fail_outbox_begin) return APP_MSG_BUSY;
  *iterator = &outbox;
  return APP_MSG_OK;
}

AppMessageResult app_message_outbox_send(void) {
  return g_fail_outbox_send ? APP_MSG_BUSY : APP_MSG_OK;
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
  (void)truncate;
  g_written_key = key;
  g_written_size = size;
  memcpy(g_written, value, size < sizeof(g_written) ? size : sizeof(g_written));
  return true;
}

static bool g_fail_timer;
static uint32_t g_timer_timeout;
static int g_timer_registers;
static int g_timer_cancels;
AppTimer *app_timer_register(const uint32_t timeout_ms, AppTimerCallback callback, void *context) {
  if (g_fail_timer) return NULL;
  static int token;
  g_timer_timeout = timeout_ms;
  g_timer_registers += 1;
  g_timer_callback = callback;
  g_timer_context = context;
  return (AppTimer *)&token;
}

void app_timer_cancel(AppTimer *timer) {
  g_timer_cancels += 1;
  (void)timer;
}

static int g_redraws;
void ui_redraw(void) { g_redraws += 1; }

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
  if (tuple_count >= 8) { CHECK(0); return; }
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
  if (tuple_count >= 8) { CHECK(0); return; }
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
  if (tuple_count >= 8) { CHECK(0); return; }
  Tuple *tuple = &tuples[tuple_count];
  TupleValue *val = &values[tuple_count];
  val->data = data;
  tuple->key = key;
  tuple->type = TUPLE_BYTE_ARRAY;
  tuple->length = length;
  tuple->value = val;
  tuple_count++;
}

static void fm_uint(const uint32_t key, const uint32_t value) {
  if (tuple_count >= 8) { CHECK(0); return; }
  Tuple *tuple = &tuples[tuple_count];
  TupleValue *val = &values[tuple_count];
  val->uint32 = value;
  tuple->key = key;
  tuple->type = TUPLE_UINT;
  tuple->length = 4;
  tuple->value = val;
  tuple_count++;
}

static void fm_raw(const uint32_t key, const TupleType type, const uint16_t length, const int32_t value) {
  if (tuple_count >= 8) { CHECK(0); return; }
  Tuple *tuple = &tuples[tuple_count];
  TupleValue *val = &values[tuple_count];
  val->int32 = value;
  tuple->key = key;
  tuple->type = type;
  tuple->length = length;
  tuple->value = val;
  tuple_count++;
}

static void fm_str_raw(const uint32_t key, char *value, const uint16_t length) {
  if (tuple_count >= 8) { CHECK(0); return; }
  Tuple *tuple = &tuples[tuple_count];
  TupleValue *val = &values[tuple_count];
  val->cstring = value;
  tuple->key = key;
  tuple->type = TUPLE_CSTRING;
  tuple->length = length;
  tuple->value = val;
  tuple_count++;
}

void app_message_register_inbox_dropped(AppMessageInboxDroppedCallback callback) {
  g_inbox_dropped = callback;
}

static void deliver(void) {
  if (!g_inbox) return;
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

static uint16_t test_crc16(const uint8_t *bytes, uint16_t length) {
  uint16_t crc = 0xFFFF;
  for (uint16_t i = 0; i < length; i++) {
    crc ^= (uint16_t)bytes[i] << 8;
    for (int bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
    }
  }
  return crc;
}

int main(void) {
  uint8_t curve[24];
  uint8_t zeros[24] = {0};
  for (int i = 0; i < 24; i++) curve[i] = (uint8_t)(58 + i * 2);
  const time_t day1 = noon_2026_01(5);
  const time_t day2 = noon_2026_01(6);

  health_init();
  CHECK(!health_has_data());
  {
    Summary seed = *health_summary();
    seed.steps = 7777;
    seed.series_day = 3;
    seed.updated_at = 1733700000;
    storage_save(&seed);
    health_init();
    CHECK(health_summary()->steps == 7777);
    CHECK(s_summary.series_day == 3);
  }
  {  // a short persist read must not load the stored summary
    Summary seed = *health_summary();
    seed.steps = 5000;
    storage_save(&seed);
    g_fail_read_short = true;
    health_init();
    CHECK(health_summary()->steps == -1);
    g_fail_read_short = false;
    slots[0].exists = false;
    health_init();
  }
  CHECK(g_inbox != NULL);
  CHECK(g_outbox_failed != NULL);

  /* M2: buffer sizes, outbound keys and the updating timer. */
  health_open_messages();
#if defined(PBL_PLATFORM_APLITE)
  CHECK(g_open_inbound == 256 && g_open_outbound == 32);
#else
  CHECK(g_open_inbound == 1024 && g_open_outbound == 128);
#endif
  // No stored data yet: opening auto-refreshes instead of replaying an empty cache.
  health_request();
  CHECK(g_written_key == MESSAGE_KEY_Refresh && g_written_size == 4 && g_written[0] == 1);
  CHECK(health_is_updating());
  CHECK(g_timer_callback != NULL);
  if (g_timer_callback) g_timer_callback(g_timer_context);
  CHECK(!health_is_updating());
  health_refresh();
  CHECK(g_written_key == MESSAGE_KEY_Refresh && health_is_updating());
  CHECK(g_timer_callback != NULL);
  if (g_timer_callback) g_timer_callback(g_timer_context);
  CHECK(!health_is_updating());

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
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)(day2 + 86400));
  fm_str(MESSAGE_KEY_Status, "stale");
  deliver();
  CHECK(health_summary()->heart_series[0] == curve[0]);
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

  /* S8: the manual inbox branches the field table does not cover. */
  fm_reset();
  fm_int(MESSAGE_KEY_SkinTempDelta, 100);
  deliver();
  CHECK(health_summary()->skin_temp_delta == 100);
  fm_reset();
  fm_int(MESSAGE_KEY_SkinTempDelta, -201);
  deliver();
  CHECK(health_summary()->skin_temp_delta == 100);
  fm_reset();
  fm_int(MESSAGE_KEY_SkinTempDelta, INT16_MIN);
  deliver();
  CHECK(health_summary()->skin_temp_delta == INT16_MIN);
  fm_reset();
  fm_int(MESSAGE_KEY_SkinTempDelta, 200);
  deliver();
  CHECK(health_summary()->skin_temp_delta == 200);
  fm_reset();
  fm_int(MESSAGE_KEY_SkinTempDelta, 201);
  deliver();
  CHECK(health_summary()->skin_temp_delta == 200);
  fm_reset();
  fm_int(MESSAGE_KEY_SkinTemp, -400);
  deliver();
  CHECK(health_summary()->skin_temp == -400);
  fm_reset();
  fm_int(MESSAGE_KEY_SkinTemp, -401);
  deliver();
  CHECK(health_summary()->skin_temp == -400);

  fm_reset();
  fm_int(MESSAGE_KEY_EnabledMask, 0x1FFFF);
  deliver();
  CHECK(health_summary()->enabled_mask == (uint32_t)((1u << METRIC_COUNT) - 1u));

  fm_reset();
  fm_int(MESSAGE_KEY_TextSize, 2);
  deliver();
  CHECK(health_summary()->text_size == (CAP_LOOK ? 2 : 1));
  fm_reset();
  fm_int(MESSAGE_KEY_TextSize, 3);
  deliver();
  CHECK(health_summary()->text_size == (CAP_LOOK ? 3 : 1));
  fm_reset();
  fm_int(MESSAGE_KEY_TextSize, 4);
  deliver();
  CHECK(health_summary()->text_size == (CAP_LOOK ? 4 : 1));
  fm_reset();
  fm_int(MESSAGE_KEY_TextSize, 5);
  deliver();
  CHECK(health_summary()->text_size == (CAP_LOOK ? 4 : 1));
  fm_reset();
  fm_int(MESSAGE_KEY_PageStats, 0x456);
  deliver();
  CHECK(health_summary()->page_stats == (CAP_LOOK ? 0x456 : 0));
  fm_reset();
  fm_int(MESSAGE_KEY_PageStats, 0x0F59);
  deliver();
  CHECK(health_summary()->page_stats == (CAP_LOOK ? 0x050 : 0));
  fm_reset();
  fm_int(MESSAGE_KEY_PageStats, 0xF659);
  deliver();
  CHECK(health_summary()->page_stats == (CAP_LOOK ? 0x050 : 0));
  fm_reset();
  fm_int(MESSAGE_KEY_Font, 2);
  deliver();
  CHECK(health_summary()->font == (CAP_LOOK ? 2 : 1));
  fm_reset();
  fm_int(MESSAGE_KEY_Font, 3);
  deliver();
  CHECK(health_summary()->font == (CAP_LOOK ? 2 : 1));
  fm_reset();
  fm_int(MESSAGE_KEY_Theme, 2);
  deliver();
  CHECK(health_summary()->theme == 2);
  fm_reset();
  fm_int(MESSAGE_KEY_Theme, 3);
  deliver();
  CHECK(health_summary()->theme == 2);
  fm_reset();
  fm_int(MESSAGE_KEY_Accent, 5);
  deliver();
  CHECK(health_summary()->accent == (CAP_LOOK ? 5 : 0));
  fm_reset();
  fm_int(MESSAGE_KEY_Accent, 6);
  deliver();
  CHECK(health_summary()->accent == (CAP_LOOK ? 5 : 0));

  fm_reset();
  fm_int(MESSAGE_KEY_Flags, 5);
  deliver();
  CHECK(health_summary()->flags == 5);
  fm_reset();
  fm_int(MESSAGE_KEY_Flags, 0x1F);
  deliver();
  CHECK(health_summary()->flags == 0x1F);
  fm_reset();
  fm_int(MESSAGE_KEY_Flags, 0x3F);
  deliver();
  CHECK(health_summary()->flags == 0x1F);
  fm_reset();
  fm_int(MESSAGE_KEY_Swipe, 1);
  fm_int(MESSAGE_KEY_Tap, 2);
  fm_int(MESSAGE_KEY_Units, 1);
  deliver();
  CHECK(health_summary()->swipe == 1 && health_summary()->tap == 2 && health_summary()->units == 1);
  fm_reset();
  fm_int(MESSAGE_KEY_Swipe, 3);
  fm_int(MESSAGE_KEY_Tap, 3);
  fm_int(MESSAGE_KEY_Units, 3);
  deliver();
  CHECK(health_summary()->swipe == 1 && health_summary()->tap == 2 && health_summary()->units == 1);

  fm_reset();
  fm_str(MESSAGE_KEY_OverviewRows, "SL");
  deliver();
  CHECK(strcmp(health_summary()->overview_rows, "SL") == 0);
  fm_reset();
  fm_str(MESSAGE_KEY_OverviewRows, "SS");
  deliver();
  CHECK(strcmp(health_summary()->overview_rows, "SL") == 0);
  fm_reset();
  fm_str(MESSAGE_KEY_OverviewRows, "SLHAUFXX");
  deliver();
  CHECK(strcmp(health_summary()->overview_rows, "SL") == 0);
  fm_reset();
  fm_str(MESSAGE_KEY_OverviewRows, "SLHAUFCZEW");
  deliver();
  CHECK(strcmp(health_summary()->overview_rows, CAP_LOOK ? "SLHAUFCZEW" : "SL") == 0);
  fm_reset();
  fm_str(MESSAGE_KEY_PageOrder, "OT");
  deliver();
  CHECK(strcmp(health_summary()->page_order, "OT") == 0);
  fm_reset();
  fm_str(MESSAGE_KEY_PageOrder, "OX");
  deliver();
  CHECK(strcmp(health_summary()->page_order, "OT") == 0);

  {
    uint8_t blob[56] = {4, 1, 1, 0, 30, 0, 6, 10, 1, 118, 0, 107, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 173, 32};
    uint8_t garbage[3] = {9, 9, 9};
    fm_reset();
    fm_bytes(MESSAGE_KEY_WatchBlob, blob, sizeof(blob));
    deliver();
    CHECK(workout_count() == 1);
    fm_reset();
    fm_bytes(MESSAGE_KEY_WatchBlob, garbage, sizeof(garbage));
    deliver();
    CHECK(workout_count() == 1);
  }

  fm_reset();
  fm_str(MESSAGE_KEY_Source, "Fitbit Air");
  fm_str(MESSAGE_KEY_RestingSource, "Band");
  deliver();
  CHECK(strcmp(health_summary()->source, "Fitbit Air") == 0);
  CHECK(strcmp(health_summary()->resting_source, "Band") == 0);

#if CAP_BATTERY
  fm_reset();
  fm_str(MESSAGE_KEY_BatteryStatus, "Medium");
  deliver();
  CHECK(health_summary()->battery_status == BATTERY_STATUS_MEDIUM);
  fm_reset();
  fm_str(MESSAGE_KEY_BatteryStatus, "Reconnect");
  deliver();
  CHECK(health_summary()->battery_status == BATTERY_STATUS_RECONNECT);
  fm_reset();
  fm_str(MESSAGE_KEY_BatteryStatus, "Low");
  deliver();
  CHECK(health_summary()->battery_status == BATTERY_STATUS_LOW);
  fm_reset();
  fm_str(MESSAGE_KEY_BatteryStatus, "Empty");
  deliver();
  CHECK(health_summary()->battery_status == BATTERY_STATUS_EMPTY);
  fm_reset();
  fm_str(MESSAGE_KEY_BatteryStatus, "Low");
  deliver();
  CHECK(health_summary()->battery_status == BATTERY_STATUS_LOW);
  fm_reset();
  fm_str(MESSAGE_KEY_BatteryStatus, "Empty");
  deliver();
  CHECK(health_summary()->battery_status == BATTERY_STATUS_EMPTY);
  fm_reset();
  fm_str(MESSAGE_KEY_BatteryName, "12345678901234567890");
  deliver();
  CHECK(strcmp(health_summary()->battery_name, "12345678901234567890") == 0);
  fm_reset();
  fm_str(MESSAGE_KEY_BatteryName, "123456789012345678901");
  deliver();
  CHECK(strcmp(health_summary()->battery_name, "12345678901234567890") == 0);
#endif

  /* M3: a bare error status carries no detail from the previous error. */
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
  fm_str(MESSAGE_KEY_Status, "error");
  fm_str(MESSAGE_KEY_StatusDetail, "Boom");
  deliver();
  CHECK(strcmp(health_status_text(), "Error Boom") == 0);
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
  fm_str(MESSAGE_KEY_Status, "error");
  deliver();
  CHECK(strcmp(health_status_text(), "Error") == 0);

  /* Outbox failure paths: begin/send refusal clears updating. */
  g_fail_outbox_begin = true;
  health_refresh();
  CHECK(!health_is_updating());
  g_fail_outbox_begin = false;
  g_fail_outbox_send = true;
  health_refresh();
  CHECK(!health_is_updating());
  g_fail_outbox_send = false;
  health_refresh();
  CHECK(health_is_updating());
  if (g_outbox_failed) g_outbox_failed(NULL, APP_MSG_OK, NULL);
  CHECK(!health_is_updating());

  /* Tuple type/length gates on numeric fields. */
  fm_reset();
  fm_uint(MESSAGE_KEY_Steps, 777);
  deliver();
  CHECK(s_summary.steps == 777);
  fm_reset();
  fm_raw(MESSAGE_KEY_Steps, TUPLE_INT, 2, 555);
  deliver();
  CHECK(s_summary.steps == 777);
  fm_reset();
  fm_raw(MESSAGE_KEY_Steps, TUPLE_CSTRING, 4, 555);
  deliver();
  CHECK(s_summary.steps == 777);

  /* Unterminated cstring rejected; partial UTF-8 char dropped. */
  fm_reset();
  fm_str(MESSAGE_KEY_Source, "Fitbit");
  deliver();
  char garbage[9] = {'G', 'a', 'r', 'b', 'a', 'g', 'e', '!', 'X'};
  fm_reset();
  fm_str_raw(MESSAGE_KEY_Source, garbage, 8);
  deliver();
  CHECK(strcmp(s_summary.source, "Fitbit") == 0);
  char long_source[23];
  memset(long_source, 'A', 19);
  long_source[19] = (char)0xC3;
  long_source[20] = (char)0xA9;
  long_source[21] = 'B';
  long_source[22] = '\0';
  fm_reset();
  fm_str(MESSAGE_KEY_Source, long_source);
  deliver();
  CHECK(strlen(s_summary.source) == 19);

  /* HeartSeries longer than the buffer keeps the first 24 bytes. */
  uint8_t series30[30];
  for (int i = 0; i < 30; i++) series30[i] = (uint8_t)(100 + i);
  fm_reset();
  int day_before_series = s_summary.series_day;
  fm_bytes(MESSAGE_KEY_HeartSeries, series30, 30);
  deliver();
  CHECK(s_summary.heart_series[0] == 100 && s_summary.heart_series[23] == 123);
  CHECK(s_summary.series_day == day_before_series);

  /* Stale by age, then fresh again. Opening auto-refreshes only when stale. */
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)(time(NULL) - 3600));
  fm_str(MESSAGE_KEY_Status, "ok");
  deliver();
  CHECK(health_status() == HEALTH_STALE);
  health_request();
  CHECK(g_written_key == MESSAGE_KEY_Refresh && health_is_updating());
  if (g_timer_callback) g_timer_callback(g_timer_context);
  CHECK(!health_is_updating());
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
  fm_str(MESSAGE_KEY_Status, "ok");
  deliver();
  CHECK(health_status() == HEALTH_OK);
  health_request();
  CHECK(g_written_key == MESSAGE_KEY_Request && g_written_size == 4 && g_written[0] == 1);

  /* Persistence: look/overview fields save through the snapshot compare. */
  fm_reset();
#if CAP_LOOK
  fm_int(MESSAGE_KEY_TextSize, 2);
  fm_int(MESSAGE_KEY_Font, 0);
  fm_int(MESSAGE_KEY_Accent, 2);
#endif
  fm_int(MESSAGE_KEY_Theme, 1);
  fm_str(MESSAGE_KEY_OverviewRows, "SH");
  deliver();
  {
    Summary stored;
    CHECK(storage_load(&stored));
#if CAP_LOOK
    CHECK(stored.text_size == 2);
    CHECK(stored.font == 0);
    CHECK(stored.accent == 2);
#endif
    CHECK(stored.theme == 1);
    CHECK(strcmp(stored.overview_rows, "SH") == 0);
  }
  /* Unknown status words fall back to HEALTH_OK. */
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
  fm_str(MESSAGE_KEY_Status, "weird");
  deliver();
  CHECK(health_status() == HEALTH_OK);
  /* Updating must not mask an error detail. */
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
  fm_str(MESSAGE_KEY_Status, "error");
  fm_str(MESSAGE_KEY_StatusDetail, "Boom");
  deliver();
  health_refresh();
  CHECK(strcmp(health_status_text(), "Error Boom") == 0);
#if !CAP_BATTERY
  /* Aplite compiles the battery fields out entirely. */
  fm_reset();
  fm_int(MESSAGE_KEY_BatteryLevel, 55);
  fm_str(MESSAGE_KEY_BatteryStatus, "High");
  fm_str(MESSAGE_KEY_BatteryName, "Watch");
  deliver();
  CHECK(health_summary()->battery_level == -1);
  CHECK(health_summary()->battery_status == BATTERY_STATUS_UNKNOWN);
  CHECK(health_summary()->battery_name[0] == '\0');
#endif
  /* An out-of-range UpdatedAt is dropped, never adopted. */
  {
    const int32_t before = health_summary()->updated_at;
    fm_reset();
    fm_int(MESSAGE_KEY_UpdatedAt, LIMIT_UPDATED_AT + 1);
    fm_str(MESSAGE_KEY_Status, "ok");
    deliver();
    CHECK(health_summary()->updated_at == before);
  }
  CHECK(health_has_data());

  /* Stub outcomes are observable: untouched messages neither save nor redraw. */
  {
    int writes_before = g_store_writes;
    int redraws_before = g_redraws;
    fm_reset();
    deliver();
    CHECK(g_store_writes == writes_before);
    CHECK(g_redraws == redraws_before);
    fm_reset();
    fm_int(MESSAGE_KEY_Steps, 4242);
    deliver();
    CHECK(g_store_writes == writes_before + 1);
    CHECK(g_redraws == redraws_before);
    if (g_timer_callback) g_timer_callback(g_timer_context);
    CHECK(g_redraws == redraws_before + 1);
  g_timer_timeout = 0;
  g_timer_registers = 0;
  g_timer_cancels = 0;
    health_refresh();
    CHECK(g_timer_timeout == 30000);
    CHECK(g_timer_registers >= 1);
    g_fail_timer = true;
    g_timer_callback = NULL;
    int cancels_at_fail = g_timer_cancels;
    health_refresh();
    CHECK(!health_is_updating());
    CHECK(g_timer_callback == NULL);  /* failed register stored nothing */
    CHECK(g_timer_cancels == cancels_at_fail);  /* previous timer not cancelled either */
    g_fail_timer = false;
    int cancels_before = g_timer_cancels;
    fm_reset();
    fm_int(MESSAGE_KEY_Steps, 4243);
    deliver();
    CHECK(g_timer_cancels > cancels_before);
    uint8_t wblob[46];
    memset(wblob, 0, sizeof(wblob));
    wblob[0] = WORKOUT_VERSION;
    wblob[44] = 233; wblob[45] = 149;  // CRC16 over the 44 preceding bytes
    fm_reset();
    fm_bytes(MESSAGE_KEY_WatchBlob, wblob, sizeof(wblob));
    redraws_before = g_redraws;
    int blob_writes_before = g_store_writes;
    deliver();
    CHECK(g_redraws == redraws_before);
    if (g_timer_callback) g_timer_callback(g_timer_context);
    CHECK(g_redraws == redraws_before + 1);
    CHECK(g_store_writes == blob_writes_before);
    g_fail_open = true;
    health_open_messages();
    CHECK(health_status() == HEALTH_ERROR);
    g_fail_open = false;
  }

  /* The status words the watch shows for each state. */
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
  fm_str(MESSAGE_KEY_Status, "ok");
  deliver();
  CHECK(strcmp(health_status_text(), "Up to date") == 0);
  health_refresh();
  CHECK(strcmp(health_status_text(), "Updating") == 0);
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
  fm_str(MESSAGE_KEY_Status, "stale");
  deliver();
  CHECK(strcmp(health_status_text(), "Stale") == 0);
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
  fm_str(MESSAGE_KEY_Status, "auth");
  deliver();
  CHECK(strcmp(health_status_text(), "Reconnect in settings") == 0);
  fm_reset();
  fm_int(MESSAGE_KEY_UpdatedAt, (int32_t)time(NULL));
  fm_str(MESSAGE_KEY_Status, "offline");
  deliver();
  CHECK(strcmp(health_status_text(), "Offline") == 0);

  /* A refused persist is retried when the updating timer expires, not lost. */
  {
    g_fail_store_write = true;
    g_timer_callback = NULL;
    const int registers_before = g_timer_registers;
    const int writes_before = g_store_writes;
    fm_reset();
    fm_int(MESSAGE_KEY_Steps, 4321);
    deliver();
    CHECK(g_store_writes == writes_before);
    g_fail_store_write = false;
    CHECK(g_timer_registers > registers_before);
    CHECK(g_timer_callback != NULL);
    if (g_timer_callback) g_timer_callback(g_timer_context);
    Summary stored;
    CHECK(storage_load(&stored));
    CHECK(stored.steps == 4321);
  }
  /* Inbox-top retry: a blob-only message persists the pending summary without
   * saving itself and without the timer firing. */
  {
    uint8_t empty_blob[46] = {4, 0};
    uint16_t ecrc = test_crc16(empty_blob, 44);
    empty_blob[44] = (uint8_t)(ecrc & 0xff);
    empty_blob[45] = (uint8_t)(ecrc >> 8);
    g_fail_store_write = true;
    fm_reset();
    fm_int(MESSAGE_KEY_Steps, 4322);
    deliver();
    Summary before;
    CHECK(storage_load(&before));
    CHECK(before.steps == 4321);
    g_fail_store_write = false;
    g_timer_callback = NULL;
    int redraws_before = g_redraws;
    fm_reset();
    fm_bytes(MESSAGE_KEY_WatchBlob, empty_blob, sizeof(empty_blob));
    deliver();
    CHECK(g_timer_callback != NULL);
    if (g_timer_callback) g_timer_callback(g_timer_context);
    CHECK(g_redraws == redraws_before + 1);
    Summary stored2;
    CHECK(storage_load(&stored2));
    CHECK(stored2.steps == 4322);
  }
  /* A dropped inbox message surfaces as an error, never silently. */
  CHECK(g_inbox_dropped != NULL);
  g_inbox_dropped(APP_MSG_BUFFER_OVERFLOW, NULL);
  CHECK(strcmp(health_status_text(), "Error Update too big") == 0);
  CHECK(health_status() == HEALTH_ERROR);

  /* Dropped-error latch clears on the next data-bearing inbox without Status. */
  fm_reset();
  fm_str(MESSAGE_KEY_Status, "ok");
  deliver();
  CHECK(health_status() == HEALTH_OK);
  g_inbox_dropped(APP_MSG_BUFFER_OVERFLOW, NULL);
  CHECK(strcmp(health_status_text(), "Error Update too big") == 0);
  fm_reset();
  fm_int(MESSAGE_KEY_Steps, 5000);
  deliver();
  CHECK(health_status() == HEALTH_OK);
  /* Phone-sent status survives a drop: restored, not forced OK, by the next data. */
  fm_reset();
  fm_str(MESSAGE_KEY_Status, "auth");
  fm_str(MESSAGE_KEY_StatusDetail, "Reconnect soon");
  deliver();
  CHECK(health_status() == HEALTH_AUTH);
  g_inbox_dropped(APP_MSG_BUFFER_OVERFLOW, NULL);
  fm_reset();
  fm_int(MESSAGE_KEY_Steps, 6000);
  deliver();
  CHECK(health_status() == HEALTH_AUTH);
  /* Fresh detail with no Status is not wiped by the latch clear. */
  g_inbox_dropped(APP_MSG_BUFFER_OVERFLOW, NULL);
  fm_reset();
  fm_str(MESSAGE_KEY_StatusDetail, "fresh words");
  deliver();
  CHECK(strcmp(s_detail, "fresh words") == 0);
  /* Tick wrapper persists a dirty workout blob (health_retry_save path). */
  {
    uint8_t tick_blob[56] = {4, 1};
    uint16_t tcrc = test_crc16(tick_blob, 54);
    tick_blob[54] = (uint8_t)(tcrc & 0xff);
    tick_blob[55] = (uint8_t)(tcrc >> 8);
    g_fail_workout_write = true;
    fm_reset();
    fm_bytes(MESSAGE_KEY_WatchBlob, tick_blob, sizeof(tick_blob));
    deliver();
    CHECK(workout_count() == 1);
    g_fail_workout_write = false;
    health_retry_save();
    CHECK(!s_blob_dirty);
    storage_scratch();
    workout_load();
    CHECK(workout_count() == 1);
  }
  health_deinit();
  CHECK(g_inbox == NULL && g_outbox_failed == NULL && g_inbox_dropped == NULL);
  /* After deregistration a delivered message must not land. */
  {
    const int32_t before_steps = health_summary()->steps;
    fm_reset();
    fm_int(MESSAGE_KEY_Steps, 4242);
    deliver();
    CHECK(health_summary()->steps == before_steps);
  }
  {
    const uint8_t before0 = s_summary.heart_series[0];
    uint8_t series[24];
    memset(series, 200, sizeof(series));
    fm_reset();
    fm_bytes(MESSAGE_KEY_HeartSeries, series, sizeof(series));
    deliver();
    CHECK(s_summary.heart_series[0] == before0);
  }

  {
    uint8_t curve0 = s_summary.heart_series[0];
    int day0 = s_summary.series_day;
    fm_reset();
    fm_int(MESSAGE_KEY_HeartSeries, 777);
    deliver();
    CHECK(s_summary.heart_series[0] == curve0);
    CHECK(s_summary.series_day == day0);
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
