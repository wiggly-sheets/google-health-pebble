#pragma once

#include <pebble.h>

/**
 * Aplite fits code plus heap in one 24 KiB segment. Only the appearance settings compile
 * out there; Overview rows, the heartbeat animation, the Battery page and the workout
 * session browser fit (LTO on Aplite made the room), the browser in a lean form: plain
 * rows instead of detail cards, and no forecast view. The segment is nearly full.
 * The phone settings page reads the same gates from the
 * watch model so it hides the controls that would do nothing.
 */
#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
#define CAP_BATTERY 1
#define CAP_LOOK 0
#define CAP_OVERVIEW_ROWS 1
#define CAP_WORKOUT_OVERLAY 1
#define CAP_HEARTBEAT 1
#else
#define CAP_BATTERY 1
#define CAP_LOOK 1
#define CAP_OVERVIEW_ROWS 1
#define CAP_WORKOUT_OVERLAY 1
#define CAP_HEARTBEAT 1
#endif

// The page order a watch starts with, before it has a stored one.
#if CAP_BATTERY
#define CAP_PAGE_ORDER STORE_DEFAULT_ORDER
#else
#define CAP_PAGE_ORDER "OTSHW"
#endif
