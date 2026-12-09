#pragma once

#include <pebble.h>

// One compact summary record: everything the watch shows, nothing else.
#define STORE_KEY 0x4748
#define STORE_VERSION 2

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
  uint8_t version;
} Summary;

// Returns false when absent, wrong size, or from an older record version.
bool storage_load(Summary *out);
void storage_save(const Summary *summary);
void storage_clear(void);
