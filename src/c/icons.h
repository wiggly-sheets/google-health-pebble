#pragma once

#include <pebble.h>

// Small page cues drawn beside the headline figure. Colour comes from the theme.
void icons_draw_steps(GContext *ctx, GPoint origin, int size, GColor colour, GColor background);
void icons_draw_active(GContext *ctx, GPoint origin, int size, GColor colour, GColor background);
void icons_draw_clock(GContext *ctx, GPoint origin, int size, GColor colour, GColor background);
void icons_draw_floors(GContext *ctx, GPoint origin, int size, GColor colour, GColor background);
void icons_draw_warning(GContext *ctx, GPoint origin, int size, GColor colour, GColor background);
void icons_draw_sleep(GContext *ctx, GPoint origin, int size, GColor colour, GColor background);
void icons_draw_heart(GContext *ctx, GPoint origin, int size, GColor colour, GColor background);
