#pragma once

#include <pebble.h>

// One compact summary record: everything the watch shows and its settings, nothing else.
#define STORE_KEY 0x4748
#define STORE_VERSION 11

// Settings defaults, also used when an old-version record is discarded.
#define STORE_DEFAULT_ORDER "OTSH"
#define STORE_DEFAULT_FLAGS 0x7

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

// Unknown values are -1, except skin_temp_delta: -1 is a real reading there, so it uses
// INT16_MIN instead. Same convention as the AppMessage payload.
typedef struct {
  int32_t steps;
  int32_t step_goal;
  int32_t updated_at;
  int32_t distance_m;       // metres today, -1 when unknown
  int32_t calories;         // kcal today, -1 when unknown
  int32_t weight_g;         // grams, -1 when unknown
  int16_t active_zone_minutes;
  int16_t zone_fat_burn;   // active-zone minutes per intensity, -1 when unknown
  int16_t zone_cardio;
  int16_t zone_peak;
  int16_t sleep_minutes;
  int16_t sleep_efficiency;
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
  int16_t active_hours;     // local hours today with 250+ steps, -1 unknown
  int16_t active_hours_goal;  // hours to reach, 9 by default
  int16_t exercise_days;    // Mon-first bitmask of days with exercise this week, -1 unknown
  char source[20];
  char resting_source[20];
  uint8_t heart_series[24];  // today's average bpm per local hour, 0 = no reading that hour
  char page_order[5];  // 'O', 'T', 'S', 'H' in the chosen order, always all four
  uint32_t enabled_mask;  // METRIC_* bits from gh.settings.metrics
  uint8_t flags;       // bit 1 dots, bit 2 time, bit 4 battery
  uint8_t theme;       // 0 auto, 1 dark, 2 light
  uint8_t text_size;   // 0 compact, 1 regular, 2 large
  uint8_t font;        // 0 LECO, 1 Bitham, 2 Gothic
  uint8_t accent;      // 0 auto, 1 white, 2 green, 3 orange, 4 blue, 5 pink
  uint8_t swipe;       // 0 horizontal, 1 vertical, 2 both
  uint8_t tap;         // 0 bottom quarter, 1 anywhere, 2 off
  uint8_t units;       // 0 auto (system locale), 1 metric, 2 imperial
  uint8_t version;
} Summary;

// Returns false when absent, wrong size, or from an older record version.
bool storage_load(Summary *out);
void storage_save(const Summary *summary);
void storage_clear(void);
