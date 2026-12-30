#pragma once

#include <pebble.h>

// One compact summary record: everything the watch shows and its settings, nothing else.
#define STORE_KEY 0x4748
#define STORE_VERSION 20

// Accepted ranges for the numeric readings. health.c drops an AppMessage value outside its
// range; storage_load() clamps a stored one into the same range, so both layers agree.
#define LIMIT_STEPS 1000000
#define LIMIT_DISTANCE_M 1000000
#define LIMIT_CALORIES 20000
#define LIMIT_WEIGHT_G 500000
#define LIMIT_FLOORS 10000
#define LIMIT_MINUTES 1440   // a day of minutes: zones, sleep stages, active minutes
#define LIMIT_TENTHS 1000    // SpO2, VO2 max, respiratory: tenths of a unit (HRV is whole milliseconds)
#define LIMIT_SKIN_TEMP 600
#define LIMIT_SKIN_TEMP_LOW (-400)  // tenths of a degree Celsius; the -1 sentinel sits inside
#define LIMIT_SKIN_DELTA 200
#define LIMIT_HEART_RATE 300
#define LIMIT_ACTIVE_HOURS 24
#define LIMIT_PERCENT 100
#define LIMIT_EXERCISE_MASK 127
#define LIMIT_UPDATED_AT 2000000000  // 2033; a later stamp is a torn record, not a reading
#define LIMIT_SERIES_DAY 50000  // day_index() of LIMIT_UPDATED_AT stays under this
#define LIMIT_BATTERY_LEVEL 100
#define LIMIT_BATTERY_SYNC LIMIT_UPDATED_AT  // an epoch stamp, so the same window applies

// Settings defaults, also used when an old-version record is discarded.
#define STORE_DEFAULT_ORDER "OTSHYBW"
#define STORE_DEFAULT_FLAGS 0x0F
#define STORE_DEFAULT_OVERVIEW "SLHAUF"
#define STORE_DEFAULT_ACTIVE_HOURS_GOAL 9

// EnabledMask bits, in the same order as the keys of gh.settings.metrics.
#define METRIC_DISTANCE 0
#define METRIC_FLOORS 1
#define METRIC_ACTIVE_MINUTES 2
#define METRIC_CALORIES 3
#define METRIC_ACTIVE_ZONE_MINUTES 4
#define METRIC_SLEEP_STAGES 5
#define METRIC_SLEEP_AWAKE 6
#define METRIC_RESPIRATORY_RATE 7
#define METRIC_SPO2 8
#define METRIC_SKIN_TEMP 9
#define METRIC_RESTING_HEART_RATE 10
#define METRIC_HRV 11
#define METRIC_WEIGHT 12
#define METRIC_VO2_MAX 13
#define METRIC_ACTIVE_HOURS 14
#define METRIC_EXERCISE_DAYS 15
#define METRIC_COUNT 16

// Battery state as the phone words it. The stored form is this code, so a corrupt record can be
// narrowed to "unknown" and the UI turns a code back into the word it draws.
#define BATTERY_STATUS_UNKNOWN 0
#define BATTERY_STATUS_HIGH 1
#define BATTERY_STATUS_MEDIUM 2
#define BATTERY_STATUS_LOW 3
#define BATTERY_STATUS_EMPTY 4
#define BATTERY_STATUS_RECONNECT 5

// How many Overview rows a watch stores. Classic Pebble keeps the original six; colour
// watches can keep ten so bigger screens and compact type can show more of the catalogue.
#if defined(PBL_PLATFORM_APLITE)
#define OVERVIEW_ROWS_MAX 6
#else
#define OVERVIEW_ROWS_MAX 10
#endif

// Unknown values are -1, except skin_temp_delta: -1 is a real reading there, so it uses
// INT16_MIN instead. Same convention as the AppMessage payload.
typedef struct {
  int32_t steps;
  int32_t step_goal;
  int32_t updated_at;
  int32_t series_day;       // day_index() of the accepted heart curve, -1 when there is none
  int32_t distance_m;       // metres today, -1 when unknown
  int32_t weight_g;         // grams, -1 when unknown
  int32_t battery_sync;     // epoch seconds of the last device sync, 0 when unknown
  int16_t active_zone_minutes;
  int16_t zone_fat_burn;   // active-zone minutes per intensity, -1 when unknown
  int16_t zone_cardio;
  int16_t zone_peak;
  int16_t sleep_minutes;
  int16_t latest_heart_rate;
  int16_t resting_heart_rate;
  int16_t sleep_light;     // sleep stage minutes, -1 when unknown
  int16_t sleep_deep;
  int16_t sleep_rem;
  int16_t sleep_awake;
  int16_t spo2;            // tenths of a percent, e.g. 955; -1 unknown
  int16_t skin_temp;       // tenths of a degree Celsius, e.g. 324; -1 unknown
  int16_t skin_temp_delta; // tenths of a degree Celsius, signed, e.g. -3; INT16_MIN unknown
  int16_t floors;
  int16_t active_minutes;
  int16_t respiratory_rate; // tenths of a breath per minute, e.g. 145; -1 unknown
  int16_t hrv;              // milliseconds, -1 unknown
  int16_t vo2_max;          // tenths of ml/kg/min, e.g. 442; -1 unknown
  int16_t exercise_days;    // Mon-first bitmask of days with exercise this week, -1 unknown
  int16_t calories;         // kcal today, -1 when unknown
  char source[21];        // 20 characters plus the terminator
  char resting_source[21];
  char battery_name[21];   // 20 characters plus the terminator, as the plugin sends it
  uint8_t battery_status;  // BATTERY_STATUS_* code, 0 when unknown
  char overview_rows[OVERVIEW_ROWS_MAX + 1];  // Overview row letters plus the terminator
  char page_order[9];  // enabled pages in order, always starting with Overview ('O'); trailing pad keeps fields aligned
  uint8_t heart_series[24];  // today's average bpm per local hour, 0 = no reading that hour
  uint16_t enabled_mask;  // METRIC_* bits from gh.settings.metrics, one per bit
  int8_t sleep_efficiency;  // percent, -1 when unknown
  int8_t active_hours;      // local hours today with 250+ steps, -1 unknown
  int8_t active_hours_goal;  // hours to reach, 9 by default
  uint8_t flags;       // bit 1 dots, bit 2 time, bit 4 battery, bit 8 heartbeat, bit 16 high contrast
  uint8_t theme;       // 0 auto, 1 dark, 2 light
  uint8_t text_size;  // 0 compact, 1 regular, 2 large, 3 extra large, 4 huge
  uint8_t font;        // 0 LECO, 1 Bitham, 2 Roboto
  uint8_t accent;      // 0 auto, 1 white, 2 green, 3 orange, 4 blue, 5 pink
  uint8_t swipe;       // 0 horizontal, 1 vertical, 2 both
  uint8_t tap;         // 0 bottom quarter, 1 anywhere, 2 off
  uint8_t units;       // 0 auto (system locale), 1 metric, 2 imperial
  int8_t battery_level;
  uint16_t page_stats;  // nibbles: Today bits 0-3, Sleep bits 4-7, Heart bits 8-11, Body bits 12-15
  uint16_t checksum;   // integrity hash over every other field, written by storage_save()
  uint8_t version;
} Summary;

/** PageOrder starts with O, then 0..6 unique letters of T, S, H, Y, B, W (B is invalid on Aplite, where CAP_BATTERY is 0); anything else is invalid. */
bool storage_valid_page_order(const char *text);

/**
 * OverviewRows must be 1..OVERVIEW_ROWS_MAX distinct letters from the catalogue: a row that
 * repeats or names nothing would draw the page twice or not at all.
 */
bool storage_valid_overview_rows(const char *text);

/** Local calendar day as a comparable number, -1 when the stamp is missing. */
int32_t storage_day_index(time_t when);

// The workout records ride along in the same message stream but live in their own key, so a
// page that never shows one costs no RAM in the summary record.
#define WORKOUT_KEY 0x5757
#define WORKOUT_VERSION 4
#define WORKOUT_MAX 240
#define WORKOUT_DAYS 7
#define WORKOUT_HEADER_BYTES 2
#define WORKOUT_RECORD_BYTES 10
#define WORKOUT_FORECAST_ROW_BYTES 6
#define WORKOUT_FORECAST_BYTES (WORKOUT_DAYS * WORKOUT_FORECAST_ROW_BYTES)
#define WORKOUT_CHECKSUM_BYTES 2

/** Sessions in the stored blob, 0 when none arrived yet. */
uint8_t workout_count(void);

/** Ten bytes for session index, or NULL when the index is out of range. */
const uint8_t *workout_record(uint8_t index);

/** One decoded session record; multipliers applied (duration x5, distance x10). */
typedef struct {
  uint8_t type;
  uint8_t dayOffset;
  uint16_t startMin;
  uint16_t durationMin;
  uint32_t metres;
  uint16_t kcal;
  uint8_t avgHr;
} WorkoutSession;
bool workout_decode_record(const uint8_t *record, WorkoutSession *out);
bool workout_session_decode(uint8_t index, WorkoutSession *out);
bool workout_forecast_row(uint8_t day, uint16_t *steps, uint16_t *activeMinutes, uint8_t *avgHr);

/** Seven six-byte rows, oldest first; NULL until a blob arrived. */
const uint8_t *workout_forecast(void);

/** Scratch bytes sharing the blob's storage, for the metric grid cells. Taking the scratch
 *  marks the in-RAM blob stale; the next workout read reloads it from persist. */
#define WORKOUT_SCRATCH_BYTES 160

uint8_t *storage_scratch(void);

/** Stores a blob from the phone; false when it is malformed or too big. */
bool workout_apply(const uint8_t *bytes, uint16_t length);

/** Loads the stored blob at startup. */
void workout_load(void);
void workout_retry_save(void);

/** Narrows every field into its valid range; the one normalization point at the storage
 * boundary, so the in-memory record is valid however it was filled. */
void storage_sanitize(Summary *record);

// Returns false when absent, the wrong size, from an older record version, or when the
// record fails its integrity check.
bool storage_load(Summary *out);
bool storage_save(const Summary *summary);
