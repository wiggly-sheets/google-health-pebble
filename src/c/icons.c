#include "icons.h"

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
static GPoint at(GPoint origin, int size, int x, int y) {
  return GPoint(origin.x + size * x / 100, origin.y + size * y / 100);
}
#endif

// Masks are 14 px wide, one bit per pixel, so a glyph costs 2 bytes a row instead of 15. The
// leftmost column is the top bit; the comment on each row is the art it encodes.
#define ICON_WIDTH 14

/** One mask renderer shared by the pixel-art glyphs. */
static void draw_mask(GContext *ctx, GPoint origin, int size, const uint16_t *rows, int rows_count,
                      int scale) {
  int ox = origin.x;
  int oy = origin.y + (size - rows_count * scale) / 2;
  for (int y = 0; y < rows_count; y++) {
    int x = 0;
    while (x < ICON_WIDTH) {
      if ((rows[y] >> (ICON_WIDTH - 1 - x)) & 1u) {
        int run = 1;
        while (x + run < ICON_WIDTH && ((rows[y] >> (ICON_WIDTH - 1 - x - run)) & 1u)) run++;
        graphics_fill_rect(ctx, GRect(ox + x * scale, oy + y * scale, run * scale, scale), 0,
                           GCornerNone);
        x += run;
      } else {
        x++;
      }
    }
  }
}

// Pixel art, because scaled circles and rects turn into beans or a mushroom at watch
// sizes. Rows: four toes, wide ball, arch on the inner edge, round heel.
static const uint16_t FOOT_ROWS[] = {
    0x199b,  // .XX..XX..XX.XX
    0x199b,  // .XX..XX..XX.XX
    0x199b,  // .XX..XX..XX.XX
    0x0ffc,  // ..XXXXXXXXXX..
    0x1ffe,  // .XXXXXXXXXXXX.
    0x1ffe,  // .XXXXXXXXXXXX.
    0x1ffe,  // .XXXXXXXXXXXX.
    0x0ffc,  // ..XXXXXXXXXX..
    0x07f8,  // ...XXXXXXXX...
    0x03f8,  // ....XXXXXXX...
    0x07f8,  // ...XXXXXXXX...
    0x0ffc,  // ..XXXXXXXXXX..
    0x0ffc,  // ..XXXXXXXXXX..
    0x07f8,  // ...XXXXXXXX...
    0x07f8,  // ...XXXXXXXX...
    0x03f0,  // ....XXXXXX....
};

/** One footprint. size is the glyph height; the mask scales by whole pixels only. */
void icons_draw_steps(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(FOOT_ROWS) / sizeof(FOOT_ROWS[0]);
  draw_mask(ctx, origin, size, FOOT_ROWS, rows, size >= rows * 2 ? 2 : 1);
}

static const uint16_t CLOCK_ROWS[] = {
    0x03f0,  // ....XXXXXX....
    0x0c0c,  // ..XX......XX..
    0x1002,  // .X..........X.
    0x2041,  // X......X.....X
    0x2041,  // X......X.....X
    0x2071,  // X......XXX...X
    0x2001,  // X............X
    0x2001,  // X............X
    0x1002,  // .X..........X.
    0x0c0c,  // ..XX......XX..
    0x03f0,  // ....XXXXXX....
};

void icons_draw_clock(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(CLOCK_ROWS) / sizeof(CLOCK_ROWS[0]);
  int scale = size >= rows * 2 ? 2 : 1;
  draw_mask(ctx, origin, size, CLOCK_ROWS, rows, scale);
}

// Four ascending steps read as floors at 16 px without needing a figure or an arrow.
static const uint16_t FLOOR_ROWS[] = {
    0x000e,  // ..........XXX.
    0x000e,  // ..........XXX.
    0x000e,  // ..........XXX.
    0x007e,  // .......XXXXXX.
    0x007e,  // .......XXXXXX.
    0x007e,  // .......XXXXXX.
    0x03fe,  // ....XXXXXXXXX.
    0x03fe,  // ....XXXXXXXXX.
    0x03fe,  // ....XXXXXXXXX.
    0x1ffe,  // .XXXXXXXXXXXX.
    0x1ffe,  // .XXXXXXXXXXXX.
    0x1ffe,  // .XXXXXXXXXXXX.
};

void icons_draw_floors(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(FLOOR_ROWS) / sizeof(FLOOR_ROWS[0]);
  draw_mask(ctx, origin, size, FLOOR_ROWS, rows, size >= rows * 2 ? 2 : 1);
}

static const uint16_t WARNING_ROWS[] = {
    0x0000,  // ..............
    0x00c0,  // ......XX......
    0x01e0,  // .....XXXX.....
    0x01e0,  // .....XXXX.....
    0x03f0,  // ....XXXXXX....
    0x03f0,  // ....XXXXXX....
    0x07f8,  // ...XXXXXXXX...
    0x07f8,  // ...XXXXXXXX...
    0x0ffc,  // ..XXXXXXXXXX..
    0x0ffc,  // ..XXXXXXXXXX..
    0x1ffe,  // .XXXXXXXXXXXX.
    0x0000,  // ..............
};

/** Solid triangle with the exclamation cut out in the background colour. On Aplite the cut-out
 * rectangles (and their branches) stay compiled out; the solid triangle carries the warning. */
void icons_draw_warning(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(WARNING_ROWS) / sizeof(WARNING_ROWS[0]);
  int scale = size >= rows * 2 ? 2 : 1;
  draw_mask(ctx, origin, size, WARNING_ROWS, rows, scale);
#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  int oy = origin.y + (size - rows * scale) / 2;
  graphics_context_set_fill_color(ctx, background);
  graphics_fill_rect(ctx, GRect(origin.x + 6 * scale, oy + 2 * scale, 2 * scale, 4 * scale), 0,
                     GCornerNone);
  graphics_fill_rect(ctx, GRect(origin.x + 6 * scale, oy + 7 * scale, 2 * scale, scale), 0,
                     GCornerNone);
#else
  (void)background;
#endif
}

// A barbell reads as activity at 16 px where a walking figure turns to mush: two plates, a bar.
static const uint16_t BARBELL_ROWS[] = {
    0x0000,  // ..............
    0x1c0e,  // .XXX......XXX.
    0x1c0e,  // .XXX......XXX.
    0x3fff,  // XXXXXXXXXXXXXX
    0x3fff,  // XXXXXXXXXXXXXX
    0x1c0e,  // .XXX......XXX.
    0x1c0e,  // .XXX......XXX.
    0x0000,  // ..............
};

void icons_draw_active(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(BARBELL_ROWS) / sizeof(BARBELL_ROWS[0]);
  draw_mask(ctx, origin, size, BARBELL_ROWS, rows, size >= rows * 2 + 8 ? 2 : 1);
}

#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
// Aplite draws the moon and stars as one mask; the shared mask renderer is already linked for
// the footprint, so this costs the segment a few dozen bytes instead of four circle calls.
static const uint16_t MOON_ROWS[] = {
    0x03ec,  // ....XXXXX.XX..
    0x0ffc,  // ..XXXXXXXXXX..
    0x1ffc,  // .XXXXXXXXXXX..
    0x1be0,  // .XX.XXXXX.....
    0x1e00,  // .XXXX.........
    0x1e00,  // .XXXX.........
    0x1be4,  // .XX.XXXXX..X..
    0x1ffc,  // .XXXXXXXXXXX..
    0x0ffc,  // ..XXXXXXXXXX..
    0x03e0,  // ....XXXXX.....
};
#endif

void icons_draw_sleep(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(MOON_ROWS) / sizeof(MOON_ROWS[0]);
  draw_mask(ctx, origin, size, MOON_ROWS, rows, size >= rows * 2 ? 2 : 1);
#else
  graphics_context_set_fill_color(ctx, colour);
  graphics_fill_circle(ctx, at(origin, size, 44, 46), size * 38 / 100);
  graphics_context_set_fill_color(ctx, background);
  graphics_fill_circle(ctx, at(origin, size, 62, 34), size * 34 / 100);
  graphics_context_set_fill_color(ctx, colour);
  graphics_fill_circle(ctx, at(origin, size, 78, 68), size / 14);
  graphics_fill_circle(ctx, at(origin, size, 88, 50), size / 18);
#endif
}

#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
// The same trade as the moon: one mask through the shared renderer instead of circle and
// scanline code the segment cannot spare.
static const uint16_t HEART_ROWS[] = {
    0x0c0c,  // ..XX......XX..
    0x1ffe,  // .XXXXXXXXXXXX.
    0x1ffe,  // .XXXXXXXXXXXX.
    0x1ffe,  // .XXXXXXXXXXXX.
    0x0ff0,  // ..XXXXXXXX....
    0x07e0,  // ...XXXXXX.....
    0x03c0,  // ....XXXX......
    0x0180,  // .....XX.......
    0x0080,  // ......X.......
};
#endif

void icons_draw_heart(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(HEART_ROWS) / sizeof(HEART_ROWS[0]);
  // Centre the glyph in the caller's slot: the big pulse slot passes a nominal size of
  // 23+ but the glyph draws at 28px, so centre as 28 there; smaller slots centre in
  // ICON_WIDTH (size 17-22) or their own size.
  draw_mask(ctx, origin, size >= 23 ? 28 : (size > 16 ? ICON_WIDTH : size), HEART_ROWS, rows,
            size >= 23 ? 2 : 1);
  (void)background;
#else
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  int lobe = size * 21 / 100;
  graphics_fill_circle(ctx, at(origin, size, 32, 36), lobe);
  graphics_fill_circle(ctx, at(origin, size, 63, 36), lobe);
  int top = size * 44 / 100;
  int bottom = size * 84 / 100;
  for (int y = top; y < bottom; y++) {
    int t = (y - top) * 100 / (bottom - top);
    int half = size * 30 / 100 - size * 30 / 100 * t / 100;
    if (half < 0) half = 0;
    graphics_fill_rect(ctx, GRect(origin.x + size / 2 - half, origin.y + y, half * 2, 1), 0,
                       GCornerNone);
  }
#endif
}
