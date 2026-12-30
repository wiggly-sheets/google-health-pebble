#pragma once

#include <pebble.h>

#include "storage.h"

typedef enum {
  HEALTH_OK,
  HEALTH_STALE,
  HEALTH_AUTH,
  HEALTH_OFFLINE,
  HEALTH_ERROR,
} HealthStatus;

// Loads the stored summary and registers the inbox handler. AppMessage itself opens in
// health_open_messages(), before the window exists (see main.c).
void health_init(void);
void health_open_messages(void);
void health_deinit(void);

// Opening asks for the phone's summary and refreshes it automatically once stale.
// {Request:1} replays the last known summary; {Refresh:1} forces a fetch.
void health_request(void);
void health_refresh(void);
void health_retry_save(void);

const Summary *health_summary(void);
// Derived at call time from UpdatedAt, with an AppMessage status override.
HealthStatus health_status(void);
// One short line for the status row.
const char *health_status_text(void);
bool health_has_data(void);
// True while a refresh is in flight; expires on its own if the phone never answers.
bool health_is_updating(void);
