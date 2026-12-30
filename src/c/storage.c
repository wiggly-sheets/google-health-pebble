#include "storage.h"

#include "caps.h"

#include <stddef.h>
#include <string.h>

_Static_assert(sizeof(Summary) <= 200, "the summary record must stay small");

static void hash_bytes(uint32_t *hash, const void *data, size_t length) {
  const uint8_t *bytes = data;
  for (size_t i = 0; i < length; i++) {
    *hash = (*hash ^ bytes[i]) * 16777619u;
  }
}

// Summary stays under 200 bytes (asserted above) and no field reaches 255, so one byte each suffices.
typedef struct {
  uint8_t offset;
  uint8_t size;
} FieldSpan;

#define F(member) {(uint8_t)offsetof(Summary, member), (uint8_t)sizeof(((Summary *)0)->member)},

/** Every stored field in declaration order: the checksum walks this list. */
static const FieldSpan FIELDS[] = {
    F(steps)
    F(step_goal)
    F(updated_at)
    F(series_day)
    F(distance_m)
    F(weight_g)
    F(battery_sync)
    F(active_zone_minutes)
    F(zone_fat_burn)
    F(zone_cardio)
    F(zone_peak)
    F(sleep_minutes)
    F(latest_heart_rate)
    F(resting_heart_rate)
    F(sleep_light)
    F(sleep_deep)
    F(sleep_rem)
    F(sleep_awake)
    F(spo2)
    F(skin_temp)
    F(skin_temp_delta)
    F(floors)
    F(active_minutes)
    F(respiratory_rate)
    F(hrv)
    F(vo2_max)
    F(exercise_days)
    F(calories)
    F(source)
    F(resting_source)
    F(battery_name)
    F(battery_status)
    F(overview_rows)
    F(page_order)
    F(heart_series)
    F(enabled_mask)
    F(sleep_efficiency)
    F(active_hours)
    F(active_hours_goal)
    F(flags)
    F(theme)
    F(text_size)
    F(font)
    F(accent)
    F(swipe)
    F(tap)
    F(units)
    F(battery_level)
    F(page_stats)
    F(version)
};

#undef F

/**
 * FNV-1a over each named field in declaration order, never the struct's bytes: padding has an
 * undefined value, so a whole-record hash could reject its own save after a build change.
 * 16 bits, so a torn record slips through about once in 65536 rather than once in 256.
 */
static uint16_t checksum_of(const Summary *record) {
  uint32_t hash = 2166136261u;
  const uint8_t *base = (const uint8_t *)record;
  for (size_t i = 0; i < sizeof(FIELDS) / sizeof(FIELDS[0]); i++) {
    hash_bytes(&hash, base + FIELDS[i].offset, FIELDS[i].size);
  }
  return (uint16_t)((hash >> 16) ^ hash);
}

int32_t storage_day_index(time_t when) {
  if (when <= 0) return -1;
  struct tm *local = localtime(&when);
  if (!local) return -1;
  return (int32_t)local->tm_year * 366 + local->tm_yday;
}

/** Each of the count letters appears once in allowed; a repeat or a stranger is not a set. */
static bool distinct_letters(const char *text, size_t count, const char *allowed) {
  // The Overview catalogue has 19 letters; 24 slots leave room for the page sets too.
  bool seen[24] = {false};
  for (size_t i = 0; i < count; i++) {
    const char *found = NULL;
    if (text[i]) {
      for (const char *p = allowed; *p; p++) {
        if (*p == text[i]) { found = p; break; }
      }
    }
    if (!found || seen[found - allowed]) return false;
    seen[found - allowed] = true;
  }
  return true;
}

#if CAP_BATTERY
#define PAGE_LETTERS "OTSHYBW"
#else
#define PAGE_LETTERS "OTSHYW"
#endif
#define PAGE_ORDER_MAX 7

bool storage_valid_page_order(const char *text) {
  if (!text) return false;
  size_t length = strlen(text);
  return length >= 1 && length <= PAGE_ORDER_MAX && text[0] == 'O' &&
         distinct_letters(text, length, PAGE_LETTERS);
}

bool storage_valid_overview_rows(const char *text) {
  if (!text) return false;
  size_t length = strlen(text);
#if defined(PBL_PLATFORM_APLITE)
  const char *letters = "SLHAUF";
#else
  const char *letters = "SLHAUFCZEWDORTMVGYB";
#endif
  return length >= 1 && length <= OVERVIEW_ROWS_MAX && distinct_letters(text, length, letters);
}

static int32_t clamped(int32_t value, int32_t low, int32_t high) {
  if (value < low) return low;
  if (value > high) return high;
  return value;
}

/** Every 16-bit reading with the -1 sentinel clamps the same way, so one table and one loop
 * cover them all; a row here must name a real Summary member or the loop writes nowhere. */
static const struct {
  uint8_t offset;
  int16_t high;
} CLAMP16_FIELDS[] = {
    {offsetof(Summary, active_zone_minutes), LIMIT_MINUTES},
    {offsetof(Summary, zone_fat_burn), LIMIT_MINUTES},
    {offsetof(Summary, zone_cardio), LIMIT_MINUTES},
    {offsetof(Summary, zone_peak), LIMIT_MINUTES},
    {offsetof(Summary, sleep_minutes), LIMIT_MINUTES},
    {offsetof(Summary, latest_heart_rate), LIMIT_HEART_RATE},
    {offsetof(Summary, resting_heart_rate), LIMIT_HEART_RATE},
    {offsetof(Summary, sleep_light), LIMIT_MINUTES},
    {offsetof(Summary, sleep_deep), LIMIT_MINUTES},
    {offsetof(Summary, sleep_rem), LIMIT_MINUTES},
    {offsetof(Summary, sleep_awake), LIMIT_MINUTES},
    {offsetof(Summary, spo2), LIMIT_TENTHS},
    {offsetof(Summary, floors), LIMIT_FLOORS},
    {offsetof(Summary, active_minutes), LIMIT_MINUTES},
    {offsetof(Summary, respiratory_rate), LIMIT_TENTHS},
    {offsetof(Summary, hrv), LIMIT_TENTHS},
    {offsetof(Summary, vo2_max), LIMIT_TENTHS},
    {offsetof(Summary, exercise_days), LIMIT_EXERCISE_MASK},
};
/* The table stores offsets in uint8_t; the last clamped member bounds every row. */
_Static_assert(offsetof(Summary, exercise_days) < 256, "clamp offsets must fit uint8_t");
#define CLAMP8(member, high) record->member = (int8_t)clamped(record->member, -1, (high))

/**
 * A record can be torn by a reset mid-write or come from a different build, so every value the
 * UI does arithmetic on is narrowed into its range before it is used.
 */
void storage_sanitize(Summary *record) {
  record->steps = clamped(record->steps, -1, LIMIT_STEPS);
  record->step_goal = clamped(record->step_goal, -1, LIMIT_STEPS);
  record->updated_at = clamped(record->updated_at, 0, LIMIT_UPDATED_AT);
  // An out-of-range day cannot be one the watch accepted, so it reads as "no curve" and the
  // next ok payload is free to clear whatever curve survived.
  if (record->series_day < -1 || record->series_day > LIMIT_SERIES_DAY) record->series_day = -1;
  record->distance_m = clamped(record->distance_m, -1, LIMIT_DISTANCE_M);
  record->calories = (int16_t)clamped(record->calories, -1, LIMIT_CALORIES);
  record->weight_g = clamped(record->weight_g, -1, LIMIT_WEIGHT_G);
  for (size_t i = 0; i < sizeof(CLAMP16_FIELDS) / sizeof(CLAMP16_FIELDS[0]); i++) {
    int16_t *field = (int16_t *)((char *)record + CLAMP16_FIELDS[i].offset);
    *field = (int16_t)clamped(*field, -1, CLAMP16_FIELDS[i].high);
  }
  CLAMP8(sleep_efficiency, LIMIT_PERCENT);
  // Below the range is not a reading at all, so it reads as unknown; a high value only clamps.
  if (record->skin_temp < LIMIT_SKIN_TEMP_LOW) record->skin_temp = -1;
  else if (record->skin_temp > LIMIT_SKIN_TEMP) record->skin_temp = LIMIT_SKIN_TEMP;
  CLAMP8(active_hours, LIMIT_ACTIVE_HOURS);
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
  record->enabled_mask &= (uint16_t)((1u << METRIC_COUNT) - 1u);
  record->flags &= 0x1F;
  record->battery_level = (int8_t)clamped(record->battery_level, -1, LIMIT_BATTERY_LEVEL);
  record->battery_sync = clamped(record->battery_sync, 0, LIMIT_BATTERY_SYNC);
  // A status code past the last word would sit on the Battery page as if it meant something.
  if (record->battery_status > BATTERY_STATUS_RECONNECT) {
    record->battery_status = BATTERY_STATUS_UNKNOWN;
  }
  // An empty or repeating row set would blank the Overview, so a bad one falls back.
  if (!storage_valid_overview_rows(record->overview_rows)) {
    memcpy(record->overview_rows, STORE_DEFAULT_OVERVIEW, sizeof(STORE_DEFAULT_OVERVIEW));
  }
  if (record->theme > 2) record->theme = 0;
#if CAP_LOOK
  if (record->text_size > 4) record->text_size = 1;
  if ((record->page_stats & 0x000Fu) > 6) record->page_stats &= (uint16_t)~0x000Fu;
  if (((record->page_stats >> 4) & 0x0Fu) > 6) record->page_stats &= (uint16_t)~0x00F0u;
  if (((record->page_stats >> 8) & 0x0Fu) > 2) record->page_stats &= (uint16_t)~0x0F00u;
  if (((record->page_stats >> 12) & 0x0Fu) > 1) record->page_stats &= (uint16_t)~0xF000u;
  if (record->font > 2) record->font = 1;
  if (record->accent > 5) record->accent = 0;
#else
  record->text_size = 1;
  record->page_stats = 0;
  record->font = 1;
  record->accent = 0;
#endif
  if (record->swipe > 2) record->swipe = 0;
  if (record->tap > 2) record->tap = 0;
  if (record->units > 2) record->units = 0;
  // An invalid stored order falls back to the default order.
  if (!storage_valid_page_order(record->page_order)) {
    memset(record->page_order, 0, sizeof(record->page_order));
    memcpy(record->page_order, CAP_PAGE_ORDER, sizeof(CAP_PAGE_ORDER) - 1);
  }
  record->page_order[sizeof(record->page_order) - 1] = '\0';
}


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
  if (!memchr(record.battery_name, '\0', sizeof(record.battery_name))) return false;
  if (!memchr(record.overview_rows, '\0', sizeof(record.overview_rows))) return false;
  storage_sanitize(&record);
  *out = record;
  return true;
}

bool storage_save(const Summary *summary) {
  Summary record = *summary;
  record.version = STORE_VERSION;
  record.checksum = checksum_of(&record);
  // A failed write keeps the RAM copy authoritative; the next touched message saves again.
  return persist_write_data(STORE_KEY, &record, sizeof(record)) == (int)sizeof(record);
}

// ------------------------------------------------------------------ workouts

static union {
  uint8_t blob[WORKOUT_MAX];
  uint8_t scratch[WORKOUT_SCRATCH_BYTES];  // MetricCell grid (ui.c); same size as 10 cells.
  uint32_t align;  // keeps the union pointer-aligned for MetricCell casts
} s_store;
#define s_blob s_store.blob
static uint16_t s_blob_len = 0;

// The grid cells share the blob's bytes, so drawing a grid page clobbers the in-RAM
// blob. The blob is persisted on every apply, so the next workout read reloads it.
static bool s_blob_loaded = false;
static bool s_blob_dirty;
// A dirty blob parked here when the grid takes the union before its retry lands:
// reads restore it, the tick retry persists it from here.
#if !defined(PBL_PLATFORM_APLITE)
static uint8_t s_blob_shadow[WORKOUT_MAX];
static uint16_t s_shadow_len;
static bool s_blob_shadowed;
#endif

/** Header, session records, then the forecast rows: the smallest blob that can be valid. */
static uint16_t blob_minimum(void) {
  return WORKOUT_HEADER_BYTES + WORKOUT_FORECAST_BYTES + WORKOUT_CHECKSUM_BYTES;
}

/** One layout check for both the live message and the stored copy. */
static bool blob_valid(const uint8_t *bytes, uint16_t length) {
  if (!bytes || length < blob_minimum() || length > WORKOUT_MAX ||
      bytes[0] != WORKOUT_VERSION ||
      WORKOUT_HEADER_BYTES + (uint16_t)bytes[1] * WORKOUT_RECORD_BYTES +
                  WORKOUT_FORECAST_BYTES + WORKOUT_CHECKSUM_BYTES !=
              length) {
    return false;
  }
  // Trailing CRC16-CCITT over every preceding byte: a torn persist write that
  // lands wrong anywhere (records or forecast) fails here, not just structurally.
  {
    uint16_t needed = (uint16_t)(WORKOUT_HEADER_BYTES +
                                 (uint16_t)bytes[1] * WORKOUT_RECORD_BYTES +
                                 WORKOUT_FORECAST_BYTES);
    uint16_t crc = 0xFFFF;
    for (uint16_t i = 0; i < needed; i++) {
      crc ^= (uint16_t)bytes[i] << 8;
      for (int bit = 0; bit < 8; bit++) {
        crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
      }
    }
    if (crc != (uint16_t)(bytes[needed] | (bytes[needed + 1] << 8))) return false;
  }
  // A torn write can pass the structural checks with a garbage day byte or a start
  // minute no clock shows; reject the whole blob rather than show it wrong.
  for (uint8_t i = 0; i < bytes[1]; i++) {
    const uint8_t *record = bytes + WORKOUT_HEADER_BYTES + (uint16_t)i * WORKOUT_RECORD_BYTES;
    if (record[1] >= WORKOUT_DAYS) return false;
    if ((uint16_t)(record[2] | (record[3] << 8)) > 1439) return false;
  }
  return true;
}

static void blob_ensure(void) {
#if !defined(PBL_PLATFORM_APLITE)
  if (s_blob_shadowed) {
    memcpy(s_blob, s_blob_shadow, s_shadow_len);
    s_blob_len = s_shadow_len;
    s_blob_loaded = true;
    s_blob_shadowed = false;
  }
#endif
  if (s_blob_loaded) return;
  s_blob_loaded = true;
  s_blob_len = 0;
  if (!persist_exists(WORKOUT_KEY)) return;
  int size = persist_get_size(WORKOUT_KEY);
  if (size < 0 || size > WORKOUT_MAX) return;
  if (persist_read_data(WORKOUT_KEY, s_blob, size) != size) return;
  if (!blob_valid(s_blob, (uint16_t)size)) return;
  s_blob_len = (uint16_t)size;
}

uint8_t workout_count(void) {
  blob_ensure();
  return s_blob_len >= blob_minimum() ? s_blob[1] : 0;
}

const uint8_t *workout_record(uint8_t index) {
  if (index >= workout_count()) return NULL;
  return s_blob + WORKOUT_HEADER_BYTES + (uint16_t)index * WORKOUT_RECORD_BYTES;
}

bool workout_decode_record(const uint8_t *record, WorkoutSession *out) {
  if (!record || !out) return false;
  out->type = record[0];
  out->dayOffset = record[1] < WORKOUT_DAYS ? record[1] : 0;
  {
    uint16_t start_min = (uint16_t)(record[2] | (record[3] << 8));
    out->startMin = start_min <= 1439 ? start_min : 0;  // blob_valid rejects >1439 today;
                                                       // clamp anyway so 24:00 cannot print
  }
  out->durationMin = (uint16_t)(record[4] * 5);
  out->metres = (record[5] | (record[6] << 8)) * 10;
  out->kcal = (uint16_t)(record[7] | (record[8] << 8));
  out->avgHr = record[9];
  return true;
}

bool workout_session_decode(uint8_t index, WorkoutSession *out) {
  const uint8_t *record = workout_record(index);
  return record && workout_decode_record(record, out);
}

bool workout_forecast_row(uint8_t day, uint16_t *steps, uint16_t *activeMinutes, uint8_t *avgHr) {
  const uint8_t *rows = workout_forecast();
  if (!rows || day >= WORKOUT_DAYS || !steps || !activeMinutes || !avgHr) return false;
  const uint8_t *row = rows + day * WORKOUT_FORECAST_ROW_BYTES;
  *steps = (uint16_t)(row[0] | (row[1] << 8));
  *activeMinutes = (uint16_t)(row[2] | (row[3] << 8));
  *avgHr = row[4];
  return true;
}

const uint8_t *workout_forecast(void) {
  blob_ensure();
  if (s_blob_len < blob_minimum()) return NULL;
  return s_blob + WORKOUT_HEADER_BYTES + (uint16_t)s_blob[1] * WORKOUT_RECORD_BYTES;
}

uint8_t *storage_scratch(void) {
  // Handing out the shared union would destroy a RAM copy whose persist failed:
  // retry the write first (clears dirty on success). Colour and mono watches park a
  // still dirty copy in the shadow buffer so reads and the tick retry keep it.
  // shortcut: Aplite has no shadow buffer (its 240 bytes of BSS are needed for the
  // AppMessage heap), so a failed persist write there is dropped when the grid draws;
  // upgrade if Aplite workout writes become unreliable.
  if (s_blob_dirty) workout_retry_save();
#if !defined(PBL_PLATFORM_APLITE)
  if (s_blob_dirty && s_blob_loaded) {
    memcpy(s_blob_shadow, s_blob, s_blob_len);
    s_shadow_len = s_blob_len;
    s_blob_shadowed = true;
  }
#endif
  s_blob_len = 0;
  s_blob_loaded = false;
  return s_store.scratch;
}

bool workout_apply(const uint8_t *bytes, uint16_t length) {
  if (!blob_valid(bytes, length)) return false;
  memcpy(s_blob, bytes, length);
  s_blob_len = length;
  s_blob_loaded = true;
#if !defined(PBL_PLATFORM_APLITE)
  s_blob_shadowed = false;
#endif
  if (persist_write_data(WORKOUT_KEY, s_blob, s_blob_len) != (int)s_blob_len) {
    // Keep the RAM copy and retry the write on the minute tick (health_retry_save):
    // dropping it here would lose the new workouts until the phone resends the blob.
    s_blob_dirty = true;
    return true;  // valid and copied: the watch redraws now, the tick retries the write
  }
  s_blob_dirty = false;
  return true;
}

void workout_load(void) { blob_ensure(); }

void workout_retry_save(void) {
#if !defined(PBL_PLATFORM_APLITE)
  if (s_blob_shadowed) {
    if (persist_write_data(WORKOUT_KEY, s_blob_shadow, s_shadow_len) == (int)s_shadow_len) {
      s_blob_shadowed = false;
      s_blob_dirty = false;
    }
    return;
  }
#endif
  if (!s_blob_dirty || !s_blob_loaded) return;
  if (persist_write_data(WORKOUT_KEY, s_blob, s_blob_len) == (int)s_blob_len) s_blob_dirty = false;
}
