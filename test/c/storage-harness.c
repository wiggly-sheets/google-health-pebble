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
  uint8_t data[512];  // test headroom: production values stay <=240 bytes (WORKOUT_MAX)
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

static bool g_fail_read;
static bool g_fail_read_short;

int persist_read_data(uint32_t key, void *buffer, size_t buffer_size) {
  if (g_fail_read) return -1;
  Slot *slot = slot_for(key);
  if (!slot || !slot->exists || buffer_size < (size_t)slot->size) return -1;
  if (g_fail_read_short) return slot->size - 1;
  memcpy(buffer, slot->data, (size_t)slot->size);
  return slot->size;
}

static bool g_fail_workout_write;
static int g_workout_write_attempts;

int persist_write_data(uint32_t key, const void *data, size_t data_size) {
  if (key == WORKOUT_KEY) g_workout_write_attempts += 1;
  if (g_fail_workout_write && key == WORKOUT_KEY) return -1;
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
  record.page_stats = 0;
  return record;
}

/* The fields the checksum must cover, in declaration order. The tiling proof in
 * check_fields_cover_summary pins these spans to the struct itself: full coverage
 * before the checksum, checksum immediately before version. A field hidden after
 * version inside tail padding stays invisible to layout checks; put new fields
 * before the checksum. */
#define E(member)   {offsetof(Summary, member), sizeof(((Summary *)0)->member)},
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
    E(battery_level) E(page_stats) E(version)
};
#undef E

static void check_fields_cover_summary(void) {
  const size_t expected = sizeof(EXPECTED) / sizeof(EXPECTED[0]);
  const size_t listed = sizeof(FIELDS) / sizeof(FIELDS[0]);
  CHECK(expected == 50);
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

  if (listed == expected) {
    for (size_t i = 0; i < listed; i++) {
      CHECK(FIELDS[i].offset == EXPECTED[i].offset && FIELDS[i].size == EXPECTED[i].size);
    }
  }

  // Struct-driven proof: FIELDS spans may not overlap, every byte before the
  // checksum is covered exactly once, the checksum sits immediately before
  // version, and version ends the record within tail padding.
  uint8_t covered[sizeof(Summary)];
  memset(covered, 0, sizeof(covered));
  for (size_t i = 0; i < listed; i++) {
    if (FIELDS[i].offset + FIELDS[i].size > sizeof(Summary)) {
      printf("FAIL: FIELDS[%zu] span runs past sizeof(Summary)\n", i);
      failures++;
      continue;
    }
    for (size_t b = 0; b < FIELDS[i].size; b++) covered[FIELDS[i].offset + b]++;
  }
  for (size_t b = 0; b < sizeof(Summary); b++) {
    if (covered[b] > 1) {
      printf("FAIL: FIELDS spans overlap at byte %zu\n", b);
      failures++;
    }
  }
  for (size_t b = offsetof(Summary, checksum); b < offsetof(Summary, version); b++) {
    if (covered[b] != 0) {
      printf("FAIL: checksum byte %zu is covered by FIELDS\n", b);
      failures++;
    }
  }
  CHECK(offsetof(Summary, version) - offsetof(Summary, checksum) ==
        sizeof(((Summary *)0)->checksum));
  for (size_t b = 0; b < offsetof(Summary, checksum); b++) {
    if (covered[b] != 1) {
      printf("FAIL: Summary byte %zu before checksum is not covered exactly once\n", b);
      failures++;
    }
  }
  const size_t version_end = offsetof(Summary, version) + sizeof(((Summary *)0)->version);
  CHECK(version_end <= sizeof(Summary));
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
    for (size_t b = 0; b < FIELDS[i].size; b++) {
      memcpy(slots[0].data, good, sizeof(good));
      slots[0].data[FIELDS[i].offset + b] ^= 0xFF;
      if (storage_load(&out)) {
        printf("FAIL: flipped byte at offset %u loaded anyway\n", FIELDS[i].offset + (unsigned)b);
        failures++;
      }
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
  record.active_hours_goal = LIMIT_ACTIVE_HOURS + 1;
  storage_sanitize(&record);
  CHECK(record.active_hours_goal == STORE_DEFAULT_ACTIVE_HOURS_GOAL);
  record = base_record();
  record.flags = 0xFF;
  storage_sanitize(&record);
  CHECK(record.flags == 0x1F);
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

  // Sentinels survive: -1 means "no reading yet" for these fields.
  record = base_record();
  record.sleep_efficiency = -1;
  record.active_hours = -1;
  record.zone_cardio = -1;
  record.resting_heart_rate = -1;
  storage_sanitize(&record);
  CHECK(record.sleep_efficiency == -1 && record.active_hours == -1);
  CHECK(record.zone_cardio == -1 && record.resting_heart_rate == -1);

  // The wide clamp: a value past its limit lands exactly on the limit.
  record = base_record();
  record.step_goal = LIMIT_STEPS + 1;
  record.distance_m = LIMIT_DISTANCE_M + 1;
  record.weight_g = LIMIT_WEIGHT_G + 1;
  record.battery_sync = LIMIT_BATTERY_SYNC + 1;
  record.calories = LIMIT_CALORIES + 1;
  storage_sanitize(&record);
  CHECK(record.step_goal == LIMIT_STEPS && record.distance_m == LIMIT_DISTANCE_M);
  CHECK(record.weight_g == LIMIT_WEIGHT_G && record.battery_sync == LIMIT_BATTERY_SYNC);
  CHECK(record.calories == LIMIT_CALORIES);

  record = base_record();
  record.step_goal = -5;
  record.battery_sync = -1;
  storage_sanitize(&record);
  CHECK(record.step_goal == -1 && record.battery_sync == 0);

  // The 16-bit readings share three limits: minutes, tenths, and their own.
  record = base_record();
  record.active_zone_minutes = LIMIT_MINUTES + 1;
  record.sleep_minutes = LIMIT_MINUTES + 1;
  record.active_minutes = LIMIT_MINUTES + 1;
  record.latest_heart_rate = LIMIT_HEART_RATE + 1;
  record.spo2 = LIMIT_TENTHS + 1;
  record.respiratory_rate = LIMIT_TENTHS + 1;
  record.hrv = LIMIT_TENTHS + 1;
  record.vo2_max = LIMIT_TENTHS + 1;
  record.floors = LIMIT_FLOORS + 1;
  record.exercise_days = LIMIT_EXERCISE_MASK + 1;
  record.zone_peak = -5;
  storage_sanitize(&record);
  CHECK(record.active_zone_minutes == LIMIT_MINUTES && record.sleep_minutes == LIMIT_MINUTES);
  CHECK(record.active_minutes == LIMIT_MINUTES && record.latest_heart_rate == LIMIT_HEART_RATE);
  CHECK(record.spo2 == LIMIT_TENTHS && record.respiratory_rate == LIMIT_TENTHS);
  CHECK(record.hrv == LIMIT_TENTHS && record.vo2_max == LIMIT_TENTHS);
  CHECK(record.floors == LIMIT_FLOORS && record.exercise_days == LIMIT_EXERCISE_MASK);
  CHECK(record.zone_peak == -1);
  record = base_record();
  record.zone_fat_burn = LIMIT_MINUTES + 1;
  record.zone_cardio = LIMIT_MINUTES + 1;
  record.sleep_light = LIMIT_MINUTES + 1;
  record.sleep_deep = LIMIT_MINUTES + 1;
  record.sleep_rem = LIMIT_MINUTES + 1;
  record.sleep_awake = LIMIT_MINUTES + 1;
  record.resting_heart_rate = LIMIT_HEART_RATE + 1;
  storage_sanitize(&record);
  CHECK(record.zone_fat_burn == LIMIT_MINUTES && record.zone_cardio == LIMIT_MINUTES);
  CHECK(record.sleep_light == LIMIT_MINUTES && record.sleep_deep == LIMIT_MINUTES);
  CHECK(record.sleep_rem == LIMIT_MINUTES && record.sleep_awake == LIMIT_MINUTES);
  CHECK(record.resting_heart_rate == LIMIT_HEART_RATE);

  record = base_record();
  record.sleep_efficiency = LIMIT_PERCENT + 1;
  record.active_hours = LIMIT_ACTIVE_HOURS + 1;
  record.enabled_mask = 0xFFFF;
  storage_sanitize(&record);
  CHECK(record.sleep_efficiency == LIMIT_PERCENT && record.active_hours == LIMIT_ACTIVE_HOURS);
  CHECK(((1u << METRIC_COUNT) - 1u) == 0xFFFFu);  // mask the field width already enforces

#if CAP_LOOK
  record = base_record();
  record.theme = 2;
  record.text_size = 4;
  record.font = 2;
  record.accent = 5;
  record.page_stats = 0x256;
  storage_sanitize(&record);
  CHECK(record.theme == 2 && record.text_size == 4 && record.font == 2 && record.accent == 5);
  CHECK(record.page_stats == 0x256);
  record = base_record();
  record.page_stats = 0x066;
  storage_sanitize(&record);
  CHECK(record.page_stats == 0x066);
  record = base_record();
  record.page_stats = 0x076;
  storage_sanitize(&record);
  CHECK(record.page_stats == 0x006);
  record = base_record();
  record.theme = 9;
  record.text_size = 9;
  record.font = 9;
  record.accent = 9;
  record.page_stats = 0xF659;
  storage_sanitize(&record);
  CHECK(record.theme == 0 && record.text_size == 1 && record.font == 1 && record.accent == 0);
  CHECK(record.page_stats == 0x050);
#else
  // Aplite keeps the theme; every other look choice reads back as the default.
  record = base_record();
  record.theme = 2;
  record.text_size = 2;
  record.font = 2;
  record.accent = 5;
  record.page_stats = 0x321;
  storage_sanitize(&record);
  CHECK(record.theme == 2 && record.text_size == 1 && record.font == 1 && record.accent == 0);
  CHECK(record.page_stats == 0);
  record = base_record();
  record.theme = 9;
  storage_sanitize(&record);
  CHECK(record.theme == 0);
#endif

  record = base_record();
  strcpy(record.overview_rows, "SL");
  storage_sanitize(&record);
  CHECK(strcmp(record.overview_rows, "SL") == 0);
  record = base_record();
  strcpy(record.overview_rows, "SS");
  storage_sanitize(&record);
  CHECK(strcmp(record.overview_rows, STORE_DEFAULT_OVERVIEW) == 0);
  {
    Summary rec = base_record();
    rec.series_day = -5;
    storage_sanitize(&rec);
    CHECK(rec.series_day == -1);
    rec = base_record();
    rec.series_day = LIMIT_SERIES_DAY + 1;
    storage_sanitize(&rec);
    CHECK(rec.series_day == -1);
    rec = base_record();
    rec.skin_temp_delta = -201;
    storage_sanitize(&rec);
    CHECK(rec.skin_temp_delta == INT16_MIN);
  }
}

static void check_validators(void) {
  CHECK(storage_valid_page_order("O"));
  CHECK(storage_valid_page_order("OTSHW"));
  CHECK(storage_valid_page_order("OTSHYW"));
#if CAP_BATTERY
  CHECK(storage_valid_page_order("OTSHBW"));
  CHECK(storage_valid_page_order("OTSHYBW"));
#else
  CHECK(!storage_valid_page_order("OTSHBW"));
  CHECK(!storage_valid_page_order("OTSHYBW"));
#endif
  CHECK(!storage_valid_page_order("OTSHYBWW"));
  CHECK(!storage_valid_page_order("OTSHYBZW"));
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
#if CAP_LOOK
  CHECK(storage_valid_overview_rows("SLHAUFCZEW"));
  CHECK(storage_valid_overview_rows("CZEWDORTMV"));
  CHECK(!storage_valid_overview_rows("SLHAUFCZEWD"));
  CHECK(!storage_valid_overview_rows("SLHAUFCZEWS"));
#else
  CHECK(!storage_valid_overview_rows("SLHAUFZ"));
  CHECK(!storage_valid_overview_rows("CZEWDO"));
#endif

  CHECK(storage_day_index(0) == -1);
  CHECK(storage_day_index(1765000000) > 0);
}

static void check_blob(void) {
  uint8_t blob[WORKOUT_HEADER_BYTES + 2 * WORKOUT_RECORD_BYTES + WORKOUT_FORECAST_BYTES +
                  WORKOUT_CHECKSUM_BYTES];
  memset(blob, 0, sizeof(blob));
  blob[0] = WORKOUT_VERSION;
  blob[1] = 2;
  blob[2] = 2;   // first session record: type, day offset, start minutes LE16,
  blob[3] = 2;   // day offset 2
  blob[4] = 30; blob[5] = 2;   // start 542 LE16
  blob[7] = 100;  // metres low byte
  blob[9] = 200; blob[10] = 1;  // kcal 456 LE16
  blob[11] = 152;  // average heart rate
  blob[58] = 0x34; blob[59] = 0x12;  // forecast row 6: 4660 steps LE16
  blob[60] = 40; blob[61] = 1;  // forecast row 6: 296 active minutes LE16
  blob[62] = 61;  // forecast row 6: 61 bpm
  blob[6] = 30;  // record byte 4 (duration in 5-minute units (x5 minutes, x10 metres); decode asserted in check_blob)
  blob[8] = 45;  // record byte 6 (metres high byte (x5 minutes, x10 metres); decode asserted in check_blob)
  blob[64] = 221; blob[65] = 174;  // CRC16-CCITT over the 64 preceding bytes, little-endian
  blob[22] = 0xD2;  // first forecast row (header 2 + 2 records x 10 bytes): 1234 steps LE16
  blob[23] = 0x04;

  CHECK(workout_apply(blob, (uint16_t)sizeof(blob)));
  CHECK(workout_count() == 2);
  {
    uint8_t torn[sizeof(blob)];
    memcpy(torn, blob, sizeof(blob));
    torn[WORKOUT_HEADER_BYTES + 1] = WORKOUT_DAYS;
    CHECK(!workout_apply(torn, (uint16_t)sizeof(torn)));
    memcpy(torn, blob, sizeof(blob));
    torn[WORKOUT_HEADER_BYTES + 2] = 0xFF;
    torn[WORKOUT_HEADER_BYTES + 3] = 0xFF;
    CHECK(!workout_apply(torn, (uint16_t)sizeof(torn)));
    CHECK(workout_count() == 2);
  }
  {
    // CRC-isolating cases: recompute the trailer after mutating a covered byte,
    // so only the day/start guards (not the CRC) can reject these.
    uint8_t torn[sizeof(blob)];
    uint16_t crc;
    memcpy(torn, blob, sizeof(blob));
    torn[sizeof(torn) - 1] ^= 0xFF;
    CHECK(!workout_apply(torn, (uint16_t)sizeof(torn)));  // flipped CRC byte
    {
      uint8_t padded[67];
      memcpy(padded, blob, 66);
      padded[66] = 0;
      CHECK(!workout_apply(padded, (uint16_t)sizeof(padded)));  // trailing byte past the CRC
    }
    memcpy(torn, blob, sizeof(blob));
    torn[WORKOUT_HEADER_BYTES + 1] = WORKOUT_DAYS;
    crc = 0xFFFF;
    for (uint16_t i = 0; i + 2 < sizeof(torn); i++) {
      crc ^= (uint16_t)torn[i] << 8;
      for (int bit = 0; bit < 8; bit++) {
        crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
      }
    }
    torn[sizeof(torn) - 2] = (uint8_t)(crc & 0xFF);
    torn[sizeof(torn) - 1] = (uint8_t)(crc >> 8);
    CHECK(!workout_apply(torn, (uint16_t)sizeof(torn)));  // day guard alone rejects
    memcpy(torn, blob, sizeof(blob));
    torn[WORKOUT_HEADER_BYTES + 2] = 0xFF;
    torn[WORKOUT_HEADER_BYTES + 3] = 0xFF;
    crc = 0xFFFF;
    for (uint16_t i = 0; i + 2 < sizeof(torn); i++) {
      crc ^= (uint16_t)torn[i] << 8;
      for (int bit = 0; bit < 8; bit++) {
        crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
      }
    }
    torn[sizeof(torn) - 2] = (uint8_t)(crc & 0xFF);
    torn[sizeof(torn) - 1] = (uint8_t)(crc >> 8);
    CHECK(!workout_apply(torn, (uint16_t)sizeof(torn)));  // start guard alone rejects
    CHECK(workout_count() == 2);
  }
  {
    WorkoutSession decoded;
    CHECK(workout_session_decode(0, &decoded));
    CHECK(decoded.type == 2);
    CHECK(decoded.dayOffset == 2);
    CHECK(decoded.startMin == 542);
    CHECK(decoded.durationMin == 150);
    CHECK(decoded.metres == 116200);
    CHECK(decoded.kcal == 456);
    CHECK(decoded.avgHr == 152);
    CHECK(!workout_session_decode(9, &decoded));
    uint16_t steps, active;
    uint8_t hr;
    CHECK(workout_forecast_row(0, &steps, &active, &hr));
    CHECK(steps == 1234 && active == 0 && hr == 0);
    CHECK(workout_forecast_row(6, &steps, &active, &hr));
    CHECK(steps == 4660 && active == 296 && hr == 61);
    CHECK(!workout_forecast_row(7, &steps, &active, &hr));
  CHECK(!workout_session_decode(0, NULL));
  CHECK(!workout_session_decode(99, &decoded));
  {
    uint8_t raw_record[10] = {1, 9, 0xDC, 0x05, 3, 1, 0, 42, 0, 88};  // day 9, startMin 1500
    WorkoutSession clamped;
    CHECK(workout_decode_record(raw_record, &clamped));
    CHECK(clamped.dayOffset == 0);
    CHECK(clamped.startMin == 0);
    WorkoutSession sentinel;
    memset(&sentinel, 0xA5, sizeof(sentinel));
    CHECK(!workout_decode_record(NULL, &sentinel));
    CHECK(sentinel.type == 0xA5 && sentinel.startMin == 0xA5A5);  // untouched: no memset in decode
  }
  blob[3] = 9;  // out-of-week day byte: the whole blob is rejected at apply
  CHECK(!workout_apply(blob, (uint16_t)sizeof(blob)));
  CHECK(workout_session_decode(0, &decoded));
  CHECK(decoded.dayOffset == 2);
  blob[3] = 2;
  CHECK(workout_apply(blob, (uint16_t)sizeof(blob)));
    {
      uint8_t maxb[236];
      memset(maxb, 0, sizeof(maxb));
      maxb[0] = WORKOUT_VERSION;
      maxb[1] = 19;
      maxb[234] = 168; maxb[235] = 253;  // CRC16 over the 234 preceding bytes
      CHECK(workout_apply(maxb, (uint16_t)sizeof(maxb)));
      CHECK(workout_count() == 19);
      CHECK(workout_forecast_row(6, &steps, &active, &hr));
      CHECK(workout_apply(blob, (uint16_t)sizeof(blob)));
      CHECK(workout_count() == 2);
    }
  }
  // The grid cells share the blob's bytes: clobbering must not lose it.
  storage_scratch()[0] = 0xFF;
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
  {  // honest CRC after the version bump, so only the version clause rejects
    uint16_t crc = 0xFFFF;
    for (size_t i = 0; i + 2 < sizeof(bad); i += 1) {
      crc ^= (uint16_t)bad[i] << 8;
      for (int bit = 0; bit < 8; bit += 1) {
        crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
      }
    }
    bad[sizeof(bad) - 2] = (uint8_t)(crc & 0xff);
    bad[sizeof(bad) - 1] = (uint8_t)(crc >> 8);
  }
  CHECK(!workout_apply(bad, (uint16_t)sizeof(bad)));
  memcpy(bad, blob, sizeof(bad));
  bad[1] = 30;  // claims more sessions than the length holds
  CHECK(!workout_apply(bad, (uint16_t)sizeof(bad)));
  storage_scratch();  // force the reload below to come from persist, not RAM
  g_fail_read_short = true;
  workout_load();
  CHECK(workout_count() == 0);
  g_fail_read_short = false;
  storage_scratch();
  workout_load();
  CHECK(workout_count() == 2);
  CHECK(!workout_apply(blob, WORKOUT_HEADER_BYTES + 10));  // truncated
  uint8_t big[WORKOUT_MAX + 1];
  memset(big, 0, sizeof(big));
  big[0] = WORKOUT_VERSION;
  CHECK(!workout_apply(big, (uint16_t)sizeof(big)));
  CHECK(workout_count() == 2);  // rejected blobs leave the stored one alone

  // Exactly the 46-byte minimum, but one session needs 56: the count clause alone.
  uint8_t short_blob[WORKOUT_HEADER_BYTES + WORKOUT_FORECAST_BYTES + 2];
  memset(short_blob, 0, sizeof(short_blob));
  short_blob[0] = WORKOUT_VERSION;
  short_blob[1] = 1;  // one session needs 2 + 10 + 42 + 2 CRC = 56 bytes
  {
    uint16_t crc = 0xFFFF;
    for (size_t i = 0; i + 2 < sizeof(short_blob); i += 1) {
      crc ^= (uint16_t)short_blob[i] << 8;
      for (int bit = 0; bit < 8; bit += 1) {
        crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
      }
    }
    short_blob[sizeof(short_blob) - 2] = (uint8_t)(crc & 0xff);
    short_blob[sizeof(short_blob) - 1] = (uint8_t)(crc >> 8);
  }
  CHECK(!workout_apply(short_blob, (uint16_t)sizeof(short_blob)));
  CHECK(!workout_apply(NULL, 0));
  CHECK(!workout_apply(blob, 0));
  CHECK(workout_count() == 2);
  storage_scratch();  // force the reload below to come from persist, not RAM
  workout_load();  // rejects above were not persisted either
  CHECK(workout_count() == 2);

  // Trailing bytes past the counted layout are rejected: the CRC covers the
  // counted layout only, so a padded tail would slip past it unchecked.
  uint8_t padded[sizeof(blob) + 5];
  memcpy(padded, blob, sizeof(blob));
  memset(padded + sizeof(blob), 0xAB, 5);
  CHECK(!workout_apply(padded, (uint16_t)sizeof(padded)));
  CHECK(workout_count() == 2);

  // Corrupt persisted bytes are dropped on load, not half-read. Taking the
  // scratch is what marks the in-RAM blob stale, so do that first.
  slots[1].data[0] = WORKOUT_VERSION + 1;
  storage_scratch();
  workout_load();
  CHECK(workout_count() == 0);
  CHECK(workout_forecast() == NULL);

  // The disconnect clear: version, zero sessions, zeroed forecast rows.
  uint8_t empty[WORKOUT_HEADER_BYTES + WORKOUT_FORECAST_BYTES + WORKOUT_CHECKSUM_BYTES];
  memset(empty, 0, sizeof(empty));
  empty[0] = WORKOUT_VERSION;
  empty[44] = 233; empty[45] = 149;  // CRC16 over the 44 preceding bytes
  CHECK(workout_apply(empty, (uint16_t)sizeof(empty)));
  CHECK(workout_count() == 0);
  CHECK(workout_forecast() != NULL);
  storage_scratch();
  workout_load();
  CHECK(workout_count() == 0);

  /* Persist-write failure: apply reports true (valid, copied) but the RAM copy
   * is kept dirty and retried; the retry path persists it. */
  g_fail_workout_write = true;
  CHECK(workout_apply(blob, (uint16_t)sizeof(blob)));
  CHECK(workout_count() == 2);
  g_fail_workout_write = false;
  {
    int attempts_before = g_workout_write_attempts;
    (void)storage_scratch();
    CHECK(g_workout_write_attempts > attempts_before);
    CHECK(!s_blob_dirty);
  }
  storage_scratch();
  workout_load();
  CHECK(workout_count() == 2);
#if !defined(PBL_PLATFORM_APLITE)
  /* Shadow path: a distinct count-1 blob parked under failing persist while persist
   * still holds the count-2 blob, so count==1 can only come from the shadow copy. */
  {
    uint8_t blob1[56];
    memset(blob1, 0, sizeof(blob1));
    blob1[0] = WORKOUT_VERSION;
    blob1[1] = 1;
    memcpy(blob1 + WORKOUT_HEADER_BYTES, blob + WORKOUT_HEADER_BYTES, WORKOUT_RECORD_BYTES);
    uint16_t crc1 = 0xFFFF;
    for (size_t i = 0; i + 2 < sizeof(blob1); i += 1) {
      crc1 ^= (uint16_t)blob1[i] << 8;
      for (int bit = 0; bit < 8; bit += 1) {
        crc1 = (crc1 & 0x8000) ? (uint16_t)((crc1 << 1) ^ 0x1021) : (uint16_t)(crc1 << 1);
      }
    }
    blob1[sizeof(blob1) - 2] = (uint8_t)(crc1 & 0xff);
    blob1[sizeof(blob1) - 1] = (uint8_t)(crc1 >> 8);
    g_fail_workout_write = true;
    CHECK(workout_apply(blob1, (uint16_t)sizeof(blob1)));
    (void)storage_scratch();
    CHECK(s_blob_shadowed);
    CHECK(workout_count() == 1);  /* blob_ensure restores the shadow copy */
    g_fail_workout_write = false;
    workout_retry_save();  /* dirty/load path: shadow already restored into the union */
    CHECK(!s_blob_shadowed && !s_blob_dirty);
    CHECK(workout_count() == 1);
    storage_scratch();
    workout_load();
    CHECK(workout_count() == 1);
    /* Episode 2: retry straight from the parked shadow (no read first) persists it;
     * deleting the shadow branch of workout_retry_save leaves dirty set and fails. */
    g_fail_workout_write = true;
    CHECK(workout_apply(blob1, (uint16_t)sizeof(blob1)));
    (void)storage_scratch();
    CHECK(s_blob_shadowed);
    CHECK(s_blob_dirty);
    g_fail_workout_write = false;
    workout_retry_save();
    CHECK(!s_blob_shadowed && !s_blob_dirty);
    storage_scratch();
    workout_load();
    CHECK(workout_count() == 1);
  }
#endif

  g_fail_read = true;
  storage_scratch();
  workout_load();
  CHECK(workout_count() == 0);
  g_fail_read = false;
}

static void check_rejections(void) {
  Summary out;
  Summary raw = base_record();
  storage_save(&raw);

  /* Wrong stored size. */
  slots[0].size = (int)sizeof(Summary) - 1;
  CHECK(!storage_load(&out));

  /* Wrong version with an honest checksum. */
  raw = base_record();
  raw.version = STORE_VERSION + 1;
  raw.checksum = checksum_of(&raw);
  memcpy(slots[0].data, &raw, sizeof(raw));
  slots[0].size = (int)sizeof(raw);
  slots[0].exists = true;
  CHECK(!storage_load(&out));

  /* Corrupted checksum field. */
  raw = base_record();
  storage_save(&raw);
  slots[0].data[offsetof(Summary, checksum)] ^= 0xFF;
  CHECK(!storage_load(&out));

  /* Unterminated strings, one per guarded field. */
  raw = base_record();
  raw.version = STORE_VERSION;
  memset(raw.source, 'A', sizeof(raw.source));
  raw.checksum = checksum_of(&raw);
  memcpy(slots[0].data, &raw, sizeof(raw));
  slots[0].size = (int)sizeof(raw);
  slots[0].exists = true;
  CHECK(!storage_load(&out));

  raw = base_record();
  raw.version = STORE_VERSION;
  memset(raw.resting_source, 'A', sizeof(raw.resting_source));
  raw.checksum = checksum_of(&raw);
  memcpy(slots[0].data, &raw, sizeof(raw));
  CHECK(!storage_load(&out));

  raw = base_record();
  raw.version = STORE_VERSION;
  memset(raw.page_order, 'A', sizeof(raw.page_order));
  raw.checksum = checksum_of(&raw);
  memcpy(slots[0].data, &raw, sizeof(raw));
  CHECK(!storage_load(&out));

  raw = base_record();
  raw.version = STORE_VERSION;
  memset(raw.battery_name, 'A', sizeof(raw.battery_name));
  raw.checksum = checksum_of(&raw);
  memcpy(slots[0].data, &raw, sizeof(raw));
  CHECK(!storage_load(&out));

  raw = base_record();
  raw.version = STORE_VERSION;
  memset(raw.overview_rows, 'A', sizeof(raw.overview_rows));
  raw.checksum = checksum_of(&raw);
  memcpy(slots[0].data, &raw, sizeof(raw));
  CHECK(!storage_load(&out));

  raw = base_record();
  storage_save(&raw);  g_fail_read = true;
  CHECK(!storage_load(&out));
  g_fail_read = false;
  g_fail_read_short = true;
  CHECK(!storage_load(&out));
  g_fail_read_short = false;
  slots[1].exists = true;
  slots[1].size = 280;
  memset(slots[1].data, 0, sizeof(slots[1].data));
  slots[1].data[0] = WORKOUT_VERSION;
  slots[1].data[1] = 2;
  storage_scratch();
  workout_load();
  CHECK(workout_count() == 0);
  slots[1].exists = false;

}

int main(void) {
  check_fields_cover_summary();
  check_load_and_checksum();
  check_sanitize();
  check_validators();
  check_blob();
  check_rejections();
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
