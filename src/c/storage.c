#include "storage.h"

#include <string.h>

_Static_assert(sizeof(Summary) <= 192, "the summary record must stay small");

static void hash_bytes(uint32_t *hash, const void *data, size_t length) {
  const uint8_t *bytes = data;
  for (size_t i = 0; i < length; i++) {
    *hash = (*hash ^ bytes[i]) * 16777619u;
  }
}

/**
 * FNV-1a over each named field in declaration order, never the struct's bytes: padding has an
 * undefined value, so a whole-record hash could reject its own save after a build change.
 * 16 bits, so a torn record slips through about once in 65536 rather than once in 256.
 */
static uint16_t checksum_of(const Summary *record) {
  uint32_t hash = 2166136261u;
#define H(member) hash_bytes(&hash, &record->member, sizeof(record->member))
  H(steps);
  H(step_goal);
  H(updated_at);
  H(series_day);
  H(distance_m);
  H(calories);
  H(weight_g);
  H(active_zone_minutes);
  H(zone_fat_burn);
  H(zone_cardio);
  H(zone_peak);
  H(sleep_minutes);
  H(sleep_efficiency);
  H(latest_heart_rate);
  H(resting_heart_rate);
  H(sleep_light);
  H(sleep_deep);
  H(sleep_rem);
  H(sleep_awake);
  H(spo2);
  H(skin_temp);
  H(skin_temp_delta);
  H(floors);
  H(active_minutes);
  H(respiratory_rate);
  H(hrv);
  H(vo2_max);
  H(active_hours);
  H(active_hours_goal);
  H(exercise_days);
  H(source);
  H(resting_source);
  H(heart_series);
  H(page_order);
  H(enabled_mask);
  H(flags);
  H(theme);
  H(text_size);
  H(font);
  H(accent);
  H(swipe);
  H(tap);
  H(units);
  H(version);
#undef H
  return (uint16_t)((hash >> 16) ^ hash);
}

int32_t storage_day_index(time_t when) {
  if (when <= 0) return -1;
  struct tm *local = localtime(&when);
  if (!local) return -1;
  return (int32_t)local->tm_year * 366 + local->tm_yday;
}

bool storage_valid_page_order(const char *text) {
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

static int32_t clamped(int32_t value, int32_t low, int32_t high) {
  if (value < low) return low;
  if (value > high) return high;
  return value;
}

/** Every reading with the -1 sentinel clamps the same way, so the list stays one line each. */
#define CLAMP16(member, high) record->member = (int16_t)clamped(record->member, -1, (high))

/**
 * A record can be torn by a reset mid-write or come from a different build, so every value the
 * UI does arithmetic on is narrowed into its range before it is used.
 */
static void sanitize(Summary *record) {
  record->steps = clamped(record->steps, -1, LIMIT_STEPS);
  record->step_goal = clamped(record->step_goal, -1, LIMIT_STEPS);
  record->updated_at = clamped(record->updated_at, 0, LIMIT_UPDATED_AT);
  // An out-of-range day cannot be one the watch accepted, so it reads as "no curve" and the
  // next ok payload is free to clear whatever curve survived.
  if (record->series_day < -1 || record->series_day > LIMIT_SERIES_DAY) record->series_day = -1;
  record->distance_m = clamped(record->distance_m, -1, LIMIT_DISTANCE_M);
  record->calories = clamped(record->calories, -1, LIMIT_CALORIES);
  record->weight_g = clamped(record->weight_g, -1, LIMIT_WEIGHT_G);
  CLAMP16(active_zone_minutes, LIMIT_MINUTES);
  CLAMP16(zone_fat_burn, LIMIT_MINUTES);
  CLAMP16(zone_cardio, LIMIT_MINUTES);
  CLAMP16(zone_peak, LIMIT_MINUTES);
  CLAMP16(sleep_minutes, LIMIT_MINUTES);
  CLAMP16(sleep_efficiency, LIMIT_PERCENT);
  CLAMP16(latest_heart_rate, LIMIT_HEART_RATE);
  CLAMP16(resting_heart_rate, LIMIT_HEART_RATE);
  CLAMP16(sleep_light, LIMIT_MINUTES);
  CLAMP16(sleep_deep, LIMIT_MINUTES);
  CLAMP16(sleep_rem, LIMIT_MINUTES);
  CLAMP16(sleep_awake, LIMIT_MINUTES);
  CLAMP16(spo2, LIMIT_TENTHS);
  // Below the range is not a reading at all, so it reads as unknown; a high value only clamps.
  if (record->skin_temp < LIMIT_SKIN_TEMP_LOW) record->skin_temp = -1;
  else if (record->skin_temp > LIMIT_SKIN_TEMP) record->skin_temp = LIMIT_SKIN_TEMP;
  CLAMP16(floors, LIMIT_FLOORS);
  CLAMP16(active_minutes, LIMIT_MINUTES);
  CLAMP16(respiratory_rate, LIMIT_TENTHS);
  CLAMP16(hrv, LIMIT_TENTHS);
  CLAMP16(vo2_max, LIMIT_TENTHS);
  CLAMP16(active_hours, LIMIT_ACTIVE_HOURS);
  CLAMP16(exercise_days, LIMIT_EXERCISE_MASK);
  // A goal outside 1..24 is not a real hour goal, so a bad stored one falls back to the default.
  if (record->active_hours_goal < 1 || record->active_hours_goal > LIMIT_ACTIVE_HOURS) {
    record->active_hours_goal = STORE_DEFAULT_ACTIVE_HOURS_GOAL;
  }
  // The delta uses INT16_MIN as its unknown sentinel; -1 is a real reading there.
  if (record->skin_temp_delta != INT16_MIN &&
      (record->skin_temp_delta < -LIMIT_SKIN_DELTA ||
       record->skin_temp_delta > LIMIT_SKIN_DELTA)) {
    record->skin_temp_delta = INT16_MIN;
  }
  record->enabled_mask &= (1u << METRIC_COUNT) - 1u;
  record->flags &= 0x7;
  if (record->theme > 2) record->theme = 0;
  if (record->text_size > 2) record->text_size = 1;
  if (record->font > 2) record->font = 1;
  if (record->accent > 5) record->accent = 0;
  if (record->swipe > 2) record->swipe = 0;
  if (record->tap > 2) record->tap = 0;
  if (record->units > 2) record->units = 0;
  // Four Overview pages would strand every other page, so a corrupt order falls back to default.
  if (!storage_valid_page_order(record->page_order)) {
    memcpy(record->page_order, STORE_DEFAULT_ORDER, sizeof(record->page_order));
  }
}

#undef CLAMP16

bool storage_load(Summary *out) {
  if (!persist_exists(STORE_KEY)) return false;
  if (persist_get_size(STORE_KEY) != (int)sizeof(Summary)) return false;
  Summary record;
  if (persist_read_data(STORE_KEY, &record, sizeof(record)) != (int)sizeof(record)) return false;
  if (record.version != STORE_VERSION) return false;
  if (record.checksum != checksum_of(&record)) return false;
  // The UI prints the source names with %s, so a record without a terminator is torn.
  if (!memchr(record.source, '\0', sizeof(record.source))) return false;
  if (!memchr(record.resting_source, '\0', sizeof(record.resting_source))) return false;
  if (!memchr(record.page_order, '\0', sizeof(record.page_order))) return false;
  sanitize(&record);
  *out = record;
  return true;
}

void storage_save(const Summary *summary) {
  Summary record = *summary;
  record.version = STORE_VERSION;
  record.checksum = checksum_of(&record);
  persist_write_data(STORE_KEY, &record, sizeof(record));
}
