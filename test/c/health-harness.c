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
