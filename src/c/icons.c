#include "icons.h"

static GPoint at(GPoint origin, int size, int x, int y) {
  return GPoint(origin.x + size * x / 100, origin.y + size * y / 100);
}

static void draw_foot(GContext *ctx, GPoint origin, int size, int cx, int cy, bool left) {
  int w = size * 16 / 100;
  int h = size * 26 / 100;
  if (w < 2) w = 2;
  if (h < 3) h = 3;
  graphics_fill_rect(ctx, GRect(origin.x + size * cx / 100 - w / 2,
                                origin.y + size * cy / 100 - h / 2, w, h),
                     w / 2, GCornersAll);
  if (size >= 16) {
    int toe = size / 16;
    graphics_fill_circle(ctx, at(origin, size, cx + (left ? 6 : -6), cy - 15), toe);
  }
}

void icons_draw_steps(GContext *ctx, GPoint origin, int size, GColor colour, GColor background) {
  (void)background;
  graphics_context_set_fill_color(ctx, colour);
  draw_foot(ctx, origin, size, 20, 76, true);
  draw_foot(ctx, origin, size, 50, 50, false);
  draw_foot(ctx, origin, size, 80, 24, true);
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
