#pragma once

#include <stdbool.h>

#include <pebble.h>

#include "ui.h"

// The Workouts page: week summary on every platform; on platforms with CAP_WORKOUT_OVERLAY a
// full-screen browser (session list, session detail, weekly forecast) over it. ui.c owns the
// window and routes keys; this module owns the overlay state and draws.
//
// Button routing returns true when the overlay consumed the press, so the caller can fall back
// to its page behaviour (page change, refresh, back pop).

/** Draws the Workouts page content. */
void workouts_draw(GContext *ctx, Layout layout);

/** True while the browser covers the page. */
bool overlay_is_open(void);

/** Draws the browser; only meaningful while overlay_is_open(). */
void overlay_draw(GContext *ctx, Layout layout);

/** True while the weekly forecast covers the page. */
bool overlay_is_forecast(void);

/** Draws the weekly forecast directly (page_update bypasses overlay_draw for it). */
void forecast_draw(GContext *ctx, Layout layout);

/** Rebuilds the cached forecast rows when the blob or the day changed. Redraw context only. */
void workout_forecast_refresh(void);

/** Clears the browser state without redrawing (page change). */
void overlay_reset(void);

/** Moves the browser selection by delta, clamped. */
void overlay_move(int delta);

/** Routes one button press; on_workouts_page gates opening the browser from the page. */
bool overlay_handle_key(ButtonId button, bool on_workouts_page);

/** Opens the weekly forecast; false when there is no forecast to show. */
bool overlay_handle_long_select(void);
