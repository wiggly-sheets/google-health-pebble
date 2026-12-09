/* Host-compiled checks for src/c/storage.c: sanitize ranges, the FIELDS checksum
 * list, page/order validators, and the workout blob layout. The production file is
 * included whole so its statics (FIELDS, checksum_of) are visible here. Built twice
 * by run-storage-tests.cjs: once plain, once with -DPBL_PLATFORM_APLITE. */
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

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

bool persist_exists(uint32_t key) {
  Slot *slot = slot_for(key);
  return slot && slot->exists;
}

int persist_get_size(uint32_t key) {
  Slot *slot = slot_for(key);
  return slot && slot->exists ? slot->size : -1;
}

int persist_read_data(uint32_t key, void *buffer, size_t buffer_size) {
  Slot *slot = slot_for(key);
  if (!slot || !slot->exists || buffer_size < (size_t)slot->size) return -1;
  memcpy(buffer, slot->data, (size_t)slot->size);
  return slot->size;
}

int persist_write_data(uint32_t key, const void *data, size_t data_size) {
  Slot *slot = slot_for(key);
  if (!slot || data_size > sizeof(slot->data)) return -1;
  memcpy(slot->data, data, data_size);
  slot->size = (int)data_size;
  slot->exists = true;
  return (int)data_size;
}

#include "../../src/c/storage.c"

static int failures = 0;

#define CHECK(cond)                                                                  \
  do {                                                                               \
    if (!(cond)) {                                                                   \
      printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);                        \
      failures++;                                                                    \
    }                                                                                \
  } while (0)

/* A record that is valid on every platform: sanitize must leave it alone. */
static Summary base_record(void) {
  Summary record;
  memset(&record, 0, sizeof(record));
  record.steps = 5000;
  record.step_goal = 10000;
  record.updated_at = 1765000000;
  record.series_day = -1;
  record.distance_m = -1;
  record.weight_g = -1;
  record.sleep_efficiency = -1;
  record.active_hours = -1;
  record.active_hours_goal = STORE_DEFAULT_ACTIVE_HOURS_GOAL;
  record.skin_temp_delta = INT16_MIN;
  record.battery_level = -1;
  record.text_size = 1;
  record.font = 1;
  record.flags = STORE_DEFAULT_FLAGS;
  strcpy(record.source, "Phone");
  strcpy(record.battery_name, "Watch");
  strcpy(record.overview_rows, "SLHAUF");
  strcpy(record.page_order, CAP_PAGE_ORDER);
  return record;
}

/* The fields the checksum must cover, in declaration order. Adding a Summary field
 * without extending both this list and FIELDS fails here. */
#define E(member) {offsetof(Summary, member), sizeof(((Summary *)0)->member)},
static const struct {
  size_t offset;
  size_t size;
} EXPECTED[] = {
    E(steps) E(step_goal) E(updated_at) E(series_day) E(distance_m) E(weight_g)
    E(battery_sync) E(active_zone_minutes) E(zone_fat_burn) E(zone_cardio)
    E(zone_peak) E(sleep_minutes) E(latest_heart_rate) E(resting_heart_rate)
    E(sleep_light) E(sleep_deep) E(sleep_rem) E(sleep_awake) E(spo2) E(skin_temp)
    E(skin_temp_delta) E(floors) E(active_minutes) E(respiratory_rate) E(hrv)
    E(vo2_max) E(exercise_days) E(calories) E(source) E(resting_source)
    E(battery_name) E(battery_status) E(overview_rows) E(page_order) E(heart_series)
    E(enabled_mask) E(sleep_efficiency) E(active_hours) E(active_hours_goal)
    E(flags) E(theme) E(text_size) E(font) E(accent) E(swipe) E(tap) E(units)
    E(battery_level) E(version)
};
#undef E

static void check_fields_cover_summary(void) {
  const size_t expected = sizeof(EXPECTED) / sizeof(EXPECTED[0]);
  const size_t listed = sizeof(FIELDS) / sizeof(FIELDS[0]);
  CHECK(expected == 49);
  CHECK(listed == expected);
  for (size_t i = 0; i < listed; i++) {
    bool found = false;
    for (size_t j = 0; j < expected; j++) {
      if (FIELDS[i].offset == EXPECTED[j].offset && FIELDS[i].size == EXPECTED[j].size) {
        found = true;
      }
    }
    if (!found) {
      printf("FAIL: FIELDS entry %zu (offset %u) is not a Summary field\n", i, FIELDS[i].offset);
      failures++;
    }
  }
  for (size_t j = 0; j < expected; j++) {
    bool found = false;
    for (size_t i = 0; i < listed; i++) {
      if (FIELDS[i].offset == EXPECTED[j].offset && FIELDS[i].size == EXPECTED[j].size) {
        found = true;
      }
    }
    if (!found) {
      printf("FAIL: Summary field at offset %zu is missing from FIELDS\n", EXPECTED[j].offset);
      failures++;
    }
  }
}

static void check_load_and_checksum(void) {
  Summary out;
  CHECK(!storage_load(&out));  // nothing stored yet

  Summary base = base_record();
  storage_save(&base);
  CHECK(storage_load(&out));
  CHECK(out.steps == 5000);
  CHECK(strcmp(out.page_order, CAP_PAGE_ORDER) == 0);

  uint8_t good[sizeof(Summary)];
  memcpy(good, slots[0].data, sizeof(good));

  // Flipping any covered byte must fail the checksum: the torn-record guard.
  for (size_t i = 0; i < sizeof(FIELDS) / sizeof(FIELDS[0]); i++) {
    memcpy(slots[0].data, good, sizeof(good));
    slots[0].data[FIELDS[i].offset] ^= 0xFF;
    if (storage_load(&out)) {
      printf("FAIL: flipped field at offset %u loaded anyway\n", FIELDS[i].offset);
      failures++;
    }
  }
  memcpy(slots[0].data, good, sizeof(good));
  CHECK(storage_load(&out));

  // A stored out-of-range value loads clamped, once its checksum is honest.
  Summary raw = base;
  raw.steps = LIMIT_STEPS + 1;
  raw.version = STORE_VERSION;
  raw.checksum = checksum_of(&raw);
  memcpy(slots[0].data, &raw, sizeof(raw));
  CHECK(storage_load(&out));
  CHECK(out.steps == LIMIT_STEPS);

  raw = base;
  strcpy(raw.page_order, "OX");
  raw.version = STORE_VERSION;
  raw.checksum = checksum_of(&raw);
  memcpy(slots[0].data, &raw, sizeof(raw));
  CHECK(storage_load(&out));
  CHECK(strcmp(out.page_order, CAP_PAGE_ORDER) == 0);

  raw = base;
  strcpy(raw.page_order, "OT");
  raw.version = STORE_VERSION;
  raw.checksum = checksum_of(&raw);
  memcpy(slots[0].data, &raw, sizeof(raw));
  CHECK(storage_load(&out));
  CHECK(strcmp(out.page_order, "OT") == 0);
}

static void check_sanitize(void) {
  Summary record = base_record();
  storage_sanitize(&record);
  CHECK(record.steps == 5000);
  CHECK(record.active_hours_goal == STORE_DEFAULT_ACTIVE_HOURS_GOAL);
  CHECK(strcmp(record.overview_rows, "SLHAUF") == 0);
  CHECK(strcmp(record.page_order, CAP_PAGE_ORDER) == 0);

  record = base_record();
  record.steps = -5;
  storage_sanitize(&record);
  CHECK(record.steps == -1);
  record = base_record();
  record.steps = LIMIT_STEPS + 1;
  storage_sanitize(&record);
  CHECK(record.steps == LIMIT_STEPS);
  record = base_record();
  record.updated_at = -1;
  storage_sanitize(&record);
  CHECK(record.updated_at == 0);
  record = base_record();
  record.series_day = LIMIT_SERIES_DAY + 1;
  storage_sanitize(&record);
  CHECK(record.series_day == -1);
  record = base_record();
  record.skin_temp = LIMIT_SKIN_TEMP_LOW - 1;
  storage_sanitize(&record);
  CHECK(record.skin_temp == -1);
  record = base_record();
  record.skin_temp = LIMIT_SKIN_TEMP + 100;
  storage_sanitize(&record);
  CHECK(record.skin_temp == LIMIT_SKIN_TEMP);
  record = base_record();
  record.skin_temp_delta = LIMIT_SKIN_DELTA + 1;
  storage_sanitize(&record);
  CHECK(record.skin_temp_delta == INT16_MIN);
  record = base_record();
  record.skin_temp_delta = -LIMIT_SKIN_DELTA;
  storage_sanitize(&record);
  CHECK(record.skin_temp_delta == -LIMIT_SKIN_DELTA);
  record = base_record();
  record.active_hours_goal = 0;
  storage_sanitize(&record);
  CHECK(record.active_hours_goal == STORE_DEFAULT_ACTIVE_HOURS_GOAL);
  record = base_record();
  record.active_hours_goal = LIMIT_ACTIVE_HOURS;
  storage_sanitize(&record);
  CHECK(record.active_hours_goal == LIMIT_ACTIVE_HOURS);
  record = base_record();
  record.flags = 0xFF;
  storage_sanitize(&record);
  CHECK(record.flags == 0x0F);
  record = base_record();
  record.battery_status = BATTERY_STATUS_RECONNECT + 4;
  storage_sanitize(&record);
  CHECK(record.battery_status == BATTERY_STATUS_UNKNOWN);
  record = base_record();
  record.battery_level = LIMIT_BATTERY_LEVEL + 20;
  storage_sanitize(&record);
  CHECK(record.battery_level == LIMIT_BATTERY_LEVEL);
  record = base_record();
  record.battery_level = -5;
  storage_sanitize(&record);
  CHECK(record.battery_level == -1);
  record = base_record();
  record.swipe = 9;
  record.tap = 9;
  record.units = 9;
  storage_sanitize(&record);
  CHECK(record.swipe == 0 && record.tap == 0 && record.units == 0);
  record = base_record();
  strcpy(record.page_order, "XXXX");
  storage_sanitize(&record);
  CHECK(strcmp(record.page_order, CAP_PAGE_ORDER) == 0);

#if CAP_LOOK
  record = base_record();
  record.theme = 2;
  record.text_size = 2;
  record.font = 2;
  record.accent = 5;
  storage_sanitize(&record);
  CHECK(record.theme == 2 && record.text_size == 2 && record.font == 2 && record.accent == 5);
  record = base_record();
  record.theme = 9;
  record.text_size = 9;
  record.font = 9;
  record.accent = 9;
  storage_sanitize(&record);
  CHECK(record.theme == 0 && record.text_size == 1 && record.font == 1 && record.accent == 0);
#else
  // Aplite has no look settings: every stored choice reads back as the defaults.
  record = base_record();
  record.theme = 2;
  record.text_size = 2;
  record.font = 2;
  record.accent = 5;
  storage_sanitize(&record);
  CHECK(record.theme == 0 && record.text_size == 1 && record.font == 1 && record.accent == 0);
#endif

#if CAP_OVERVIEW_ROWS
  record = base_record();
  strcpy(record.overview_rows, "SL");
  storage_sanitize(&record);
  CHECK(strcmp(record.overview_rows, "SL") == 0);
  record = base_record();
  strcpy(record.overview_rows, "SS");
  storage_sanitize(&record);
  CHECK(strcmp(record.overview_rows, STORE_DEFAULT_OVERVIEW) == 0);
#else
  record = base_record();
  strcpy(record.overview_rows, "SL");
  storage_sanitize(&record);
  CHECK(strcmp(record.overview_rows, STORE_DEFAULT_OVERVIEW) == 0);
#endif
}

static void check_validators(void) {
  CHECK(storage_valid_page_order("O"));
  CHECK(storage_valid_page_order("OTSHW"));
#if CAP_BATTERY
  CHECK(storage_valid_page_order("OTSHBW"));
#else
  CHECK(!storage_valid_page_order("OTSHBW"));
#endif
  CHECK(!storage_valid_page_order("TO"));
  CHECK(!storage_valid_page_order("OO"));
  CHECK(!storage_valid_page_order("OX"));
  CHECK(!storage_valid_page_order(""));
  CHECK(!storage_valid_page_order(NULL));
  CHECK(!storage_valid_page_order("OTSHBWW"));

  CHECK(storage_valid_overview_rows("SLHAUF"));
  CHECK(storage_valid_overview_rows("S"));
  CHECK(!storage_valid_overview_rows("SS"));
  CHECK(!storage_valid_overview_rows("SX"));
  CHECK(!storage_valid_overview_rows(""));
  CHECK(!storage_valid_overview_rows(NULL));
  CHECK(!storage_valid_overview_rows("SLHAUFS"));

  CHECK(storage_day_index(0) == -1);
  CHECK(storage_day_index(1765000000) > 0);
}

static void check_blob(void) {
  uint8_t blob[WORKOUT_HEADER_BYTES + 2 * WORKOUT_RECORD_BYTES + WORKOUT_FORECAST_BYTES];
  memset(blob, 0, sizeof(blob));
  blob[0] = WORKOUT_VERSION;
  blob[1] = 2;
  blob[2] = 2;   // first session record: type, day offset, start minutes LE16,
  blob[6] = 30;  // duration minutes (record byte 4)
  blob[8] = 45;  // calories (record byte 6)
  blob[18] = 0xD2;  // first forecast row: 1234 steps LE16
  blob[19] = 0x04;

  CHECK(workout_apply(blob, (uint16_t)sizeof(blob)));
  CHECK(workout_count() == 2);
  const uint8_t *record = workout_record(0);
  CHECK(record && record[0] == 2 && record[4] == 30 && record[6] == 45);
  CHECK(workout_record(2) == NULL);
  const uint8_t *forecast = workout_forecast();
  CHECK(forecast && forecast[0] == 0xD2 && forecast[1] == 0x04);

  workout_load();
  CHECK(workout_count() == 2);

  uint8_t bad[sizeof(blob)];
  memcpy(bad, blob, sizeof(bad));
  bad[0] = WORKOUT_VERSION + 1;
  CHECK(!workout_apply(bad, (uint16_t)sizeof(bad)));
  memcpy(bad, blob, sizeof(bad));
  bad[1] = 30;  // claims more sessions than the length holds
  CHECK(!workout_apply(bad, (uint16_t)sizeof(bad)));
  CHECK(!workout_apply(blob, WORKOUT_HEADER_BYTES + 10));  // truncated
  uint8_t big[WORKOUT_MAX + 1];
  memset(big, 0, sizeof(big));
  big[0] = WORKOUT_VERSION;
  CHECK(!workout_apply(big, (uint16_t)sizeof(big)));
  CHECK(workout_count() == 2);  // rejected blobs leave the stored one alone

  // The disconnect clear: version, zero sessions, zeroed forecast rows.
  uint8_t empty[WORKOUT_HEADER_BYTES + WORKOUT_FORECAST_BYTES];
  memset(empty, 0, sizeof(empty));
  empty[0] = WORKOUT_VERSION;
  CHECK(workout_apply(empty, (uint16_t)sizeof(empty)));
  CHECK(workout_count() == 0);
  CHECK(workout_forecast() != NULL);
  workout_load();
  CHECK(workout_count() == 0);
}

int main(void) {
  check_fields_cover_summary();
  check_load_and_checksum();
  check_sanitize();
  check_validators();
  check_blob();
  if (failures) {
    printf("storage harness: %d failure(s)\n", failures);
    return 1;
  }
#if defined(PBL_PLATFORM_APLITE)
  printf("storage harness (aplite): all checks passed\n");
#else
  printf("storage harness (all platforms): all checks passed\n");
#endif
  return 0;
}
