#include "icons.h"

#if !defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
static GPoint at(GPoint origin, int size, int x, int y) {
  return GPoint(origin.x + size * x / 100, origin.y + size * y / 100);
}
#endif

// Masks are 16 px wide, one bit per pixel, so a glyph costs 2 bytes a row instead of 16. The
// leftmost column is the top bit; the comment on each row is the art it encodes.
#define ICON_WIDTH 16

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
    0x666c,  // .XX..XX..XX.XX
    0x666c,  // .XX..XX..XX.XX
    0x666c,  // .XX..XX..XX.XX
    0x3ff0,  // ..XXXXXXXXXX..
    0x7ff8,  // .XXXXXXXXXXXX.
    0x7ff8,  // .XXXXXXXXXXXX.
    0x7ff8,  // .XXXXXXXXXXXX.
    0x3ff0,  // ..XXXXXXXXXX..
    0x1fe0,  // ...XXXXXXXX...
    0x0fe0,  // ....XXXXXXX...
    0x1fe0,  // ...XXXXXXXX...
    0x3ff0,  // ..XXXXXXXXXX..
    0x3ff0,  // ..XXXXXXXXXX..
    0x1fe0,  // ...XXXXXXXX...
    0x1fe0,  // ...XXXXXXXX...
    0x0fc0,  // ....XXXXXX....
};

/** One footprint. size is the glyph height; the mask scales by whole pixels only. */
void icons_draw_steps(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(FOOT_ROWS) / sizeof(FOOT_ROWS[0]);
  draw_mask(ctx, origin, size, FOOT_ROWS, rows, size >= rows * 2 ? 2 : 1);
}

static const uint16_t CLOCK_ROWS[] = {
    0x0fc0,  // ....XXXXXX....
    0x3030,  // ..XX......XX..
    0x4008,  // .X..........X.
    0x8104,  // X......X.....X
    0x8104,  // X......X.....X
    0x81c4,  // X......XXX...X
    0x8004,  // X............X
    0x8004,  // X............X
    0x4008,  // .X..........X.
    0x3030,  // ..XX......XX..
    0x0fc0,  // ....XXXXXX....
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
    0x0038,  // ..........XXX.
    0x0038,  // ..........XXX.
    0x0038,  // ..........XXX.
    0x01f8,  // .......XXXXXX.
    0x01f8,  // .......XXXXXX.
    0x01f8,  // .......XXXXXX.
    0x0ff8,  // ....XXXXXXXXX.
    0x0ff8,  // ....XXXXXXXXX.
    0x0ff8,  // ....XXXXXXXXX.
    0x7ff8,  // .XXXXXXXXXXXX.
    0x7ff8,  // .XXXXXXXXXXXX.
    0x7ff8,  // .XXXXXXXXXXXX.
};

void icons_draw_floors(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(FLOOR_ROWS) / sizeof(FLOOR_ROWS[0]);
  draw_mask(ctx, origin, size, FLOOR_ROWS, rows, size >= rows * 2 ? 2 : 1);
}

static const uint16_t WARNING_ROWS[] = {
    0x0000,  // ..............
    0x0300,  // ......XX......
    0x0780,  // .....XXXX.....
    0x0780,  // .....XXXX.....
    0x0fc0,  // ....XXXXXX....
    0x0fc0,  // ....XXXXXX....
    0x1fe0,  // ...XXXXXXXX...
    0x1fe0,  // ...XXXXXXXX...
    0x3ff0,  // ..XXXXXXXXXX..
    0x3ff0,  // ..XXXXXXXXXX..
    0x7ff8,  // .XXXXXXXXXXXX.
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
    0x7038,  // .XXX......XXX.
    0x7038,  // .XXX......XXX.
    0xfffc,  // XXXXXXXXXXXXXX
    0xfffc,  // XXXXXXXXXXXXXX
    0x7038,  // .XXX......XXX.
    0x7038,  // .XXX......XXX.
    0x0000,  // ..............
};

void icons_draw_active(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(BARBELL_ROWS) / sizeof(BARBELL_ROWS[0]);
  draw_mask(ctx, origin, size, BARBELL_ROWS, rows, size >= rows * 2 + 8 ? 2 : 1);
}

// Shared pixel moon used on every platform.
static const uint16_t MOON_ROWS[] = {
    0x0c00,  // ....XX..........
    0x1808,  // ...XX.......X...
    0x301c,  // ..XX.......XXX..
    0x7008,  // .XXX........X...
    0xf000,  // XXXX............
    0xf000,  // XXXX............
    0xf002,  // XXXX..........X.
    0xf807,  // XXXXX........XXX
    0xfc02,  // XXXXXX........X.
    0x7e04,  // .XXXXXX......X..
    0x3f8e,  // ..XXXXXXX...XXX.
    0x1fe4,  // ...XXXXXXXX..X..
    0x0fc0,  // ....XXXXXX......
};

void icons_draw_sleep(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(MOON_ROWS) / sizeof(MOON_ROWS[0]);
  origin.x += size >= 24 ? 4 : 1;
  draw_mask(ctx, origin, size, MOON_ROWS, rows, 1);
}

#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
// The same trade as the moon: one mask through the shared renderer instead of circle and
// scanline code the segment cannot spare.
static const uint16_t HEART_ROWS[] = {
    0x3030,  // ..XX......XX..
    0x7ff8,  // .XXXXXXXXXXXX.
    0x7ff8,  // .XXXXXXXXXXXX.
    0x7ff8,  // .XXXXXXXXXXXX.
    0x3fc0,  // ..XXXXXXXX....
    0x1f80,  // ...XXXXXX.....
    0x0f00,  // ....XXXX......
    0x0600,  // .....XX.......
    0x0200,  // ......X.......
};
#endif

void icons_draw_heart(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
#if defined(PBL_PLATFORM_APLITE)  // pebble-doctor: ignore
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(HEART_ROWS) / sizeof(HEART_ROWS[0]);
  // Centre the glyph in the caller's slot: the big pulse slot passes a nominal size of
  // 23+ but the glyph draws at 28px, so centre as 28 there; smaller slots centre in
  // ICON_WIDTH (size 17-22) or their own size.
  draw_mask(ctx, origin, size >= 23 ? 28 : (size > 16 ? 14 : size), HEART_ROWS, rows,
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
