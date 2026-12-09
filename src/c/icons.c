#include "icons.h"

static GPoint at(GPoint origin, int size, int x, int y) {
  return GPoint(origin.x + size * x / 100, origin.y + size * y / 100);
}

// Pixel art, because scaled circles and rects turn into beans or a mushroom at watch
// sizes. Rows: four toes, wide ball, arch on the inner edge, round heel.
static const char *const FOOT_ROWS[] = {
    ".XX..XX..XX.XX",
    ".XX..XX..XX.XX",
    ".XX..XX..XX.XX",
    "..XXXXXXXXXX..",
    ".XXXXXXXXXXXX.",
    ".XXXXXXXXXXXX.",
    ".XXXXXXXXXXXX.",
    "..XXXXXXXXXX..",
    "...XXXXXXXX...",
    "....XXXXXXX...",
    "...XXXXXXXX...",
    "..XXXXXXXXXX..",
    "..XXXXXXXXXX..",
    "...XXXXXXXX...",
    "...XXXXXXXX...",
    "....XXXXXX....",
};

/** One footprint. size is the glyph height; the mask scales by whole pixels only. */
void icons_draw_steps(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);

  int rows = sizeof(FOOT_ROWS) / sizeof(FOOT_ROWS[0]);
  int scale = size >= rows * 2 ? 2 : 1;
  int ox = origin.x;
  int oy = origin.y + (size - rows * scale) / 2;
  for (int y = 0; y < rows; y++) {
    const char *row = FOOT_ROWS[y];
    int x = 0;
    while (row[x]) {
      if (row[x] == 'X') {
        int run = 1;
        while (row[x + run] == 'X') run++;
        graphics_fill_rect(ctx, GRect(ox + x * scale, oy + y * scale, run * scale, scale), 0,
                           GCornerNone);
        x += run;
      } else {
        x++;
      }
    }
  }
}

// A barbell reads as activity at 16 px where a walking figure turns to mush: two plates, a bar.
static const char *const CLOCK_ROWS[] = {
    "....XXXXXX....",
    "..XX......XX..",
    ".X..........X.",
    "X......X.....X",
    "X......X.....X",
    "X......XXX...X",
    "X............X",
    "X............X",
    ".X..........X.",
    "..XX......XX..",
    "....XXXXXX....",
};

/** One mask renderer shared by the pixel-art glyphs. */
static void draw_mask(GContext *ctx, GPoint origin, int size, const char *const *rows, int rows_count,
                      int scale) {
  int ox = origin.x;
  int oy = origin.y + (size - rows_count * scale) / 2;
  for (int y = 0; y < rows_count; y++) {
    const char *row = rows[y];
    int x = 0;
    while (row[x]) {
      if (row[x] == 'X') {
        int run = 1;
        while (row[x + run] == 'X') run++;
        graphics_fill_rect(ctx, GRect(ox + x * scale, oy + y * scale, run * scale, scale), 0,
                           GCornerNone);
        x += run;
      } else {
        x++;
      }
    }
  }
}

void icons_draw_clock(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(CLOCK_ROWS) / sizeof(CLOCK_ROWS[0]);
  int scale = size >= rows * 2 ? 2 : 1;
  draw_mask(ctx, origin, size, CLOCK_ROWS, rows, scale);
}

static const char *const WARNING_ROWS[] = {
    "..............",
    "......XX......",
    ".....XXXX.....",
    ".....XXXX.....",
    "....XXXXXX....",
    "....XXXXXX....",
    "...XXXXXXXX...",
    "...XXXXXXXX...",
    "..XXXXXXXXXX..",
    "..XXXXXXXXXX..",
    ".XXXXXXXXXXXX.",
    "..............",
};

/** Solid triangle with the exclamation cut out in the background colour. */
void icons_draw_warning(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  graphics_context_set_fill_color(ctx, colour);
  int rows = sizeof(WARNING_ROWS) / sizeof(WARNING_ROWS[0]);
  int scale = size >= rows * 2 ? 2 : 1;
  draw_mask(ctx, origin, size, WARNING_ROWS, rows, scale);
  int oy = origin.y + (size - rows * scale) / 2;
  graphics_context_set_fill_color(ctx, background);
  graphics_fill_rect(ctx, GRect(origin.x + 6 * scale, oy + 2 * scale, 2 * scale, 4 * scale), 0,
                     GCornerNone);
  graphics_fill_rect(ctx, GRect(origin.x + 6 * scale, oy + 7 * scale, 2 * scale, scale), 0,
                     GCornerNone);
}

static const char *const BARBELL_ROWS[] = {
    "..............",
    ".XXX......XXX.",
    ".XXX......XXX.",
    "XXXXXXXXXXXXXX",
    "XXXXXXXXXXXXXX",
    ".XXX......XXX.",
    ".XXX......XXX.",
    "..............",
};

void icons_draw_active(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);

  int rows = sizeof(BARBELL_ROWS) / sizeof(BARBELL_ROWS[0]);
  int scale = size >= rows * 2 + 8 ? 2 : 1;
  int ox = origin.x;
  int oy = origin.y + (size - rows * scale) / 2;
  for (int y = 0; y < rows; y++) {
    const char *row = BARBELL_ROWS[y];
    int x = 0;
    while (row[x]) {
      if (row[x] == 'X') {
        int run = 1;
        while (row[x + run] == 'X') run++;
        graphics_fill_rect(ctx, GRect(ox + x * scale, oy + y * scale, run * scale, scale), 0,
                           GCornerNone);
        x += run;
      } else {
        x++;
      }
    }
  }
}

void icons_draw_sleep(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  graphics_context_set_fill_color(ctx, colour);
  graphics_fill_circle(ctx, at(origin, size, 44, 46), size * 38 / 100);
  graphics_context_set_fill_color(ctx, background);
  graphics_fill_circle(ctx, at(origin, size, 62, 34), size * 34 / 100);
  graphics_context_set_fill_color(ctx, colour);
  graphics_fill_circle(ctx, at(origin, size, 78, 68), size / 14);
  graphics_fill_circle(ctx, at(origin, size, 88, 50), size / 18);
}

void icons_draw_heart(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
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
}
