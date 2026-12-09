#pragma once

#include <pebble.h>

// One compact summary record: everything the watch shows and its settings, nothing else.
#define STORE_KEY 0x4748
#define STORE_VERSION 4

// Settings defaults, also used when an old-version record is discarded.
#define STORE_DEFAULT_ORDER "TSH"
#define STORE_DEFAULT_FLAGS 0x7

typedef struct {
  int32_t steps;
  int32_t step_goal;
  int32_t updated_at;
  int16_t active_zone_minutes;
  int16_t sleep_minutes;
  int16_t sleep_efficiency;
  int16_t latest_heart_rate;
  int16_t resting_heart_rate;
  char source[20];
  char resting_source[20];
  char page_order[4];  // 'T', 'S', 'H' in the chosen order, always all three
  uint8_t flags;       // bit 1 dots, bit 2 time, bit 4 battery
  uint8_t theme;       // 0 auto, 1 dark, 2 light
  uint8_t accent;      // 0 auto, 1 white, 2 green, 3 orange, 4 blue, 5 pink
  uint8_t swipe;       // 0 horizontal, 1 vertical, 2 both
  uint8_t tap;         // 0 bottom quarter, 1 anywhere, 2 off
  uint8_t version;
} Summary;

// Returns false when absent, wrong size, or from an older record version.
bool storage_load(Summary *out);
void storage_save(const Summary *summary);
void storage_clear(void);
