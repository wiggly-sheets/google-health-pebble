#pragma once

#include <pebble.h>

// Owns the window, the drawing layer, page navigation, touch and click config.
void ui_init(void);
void ui_deinit(void);
void ui_redraw(void);

// Screen geometry shared by every page draw: the inner box plus the text metrics for this size.
typedef struct {
  GRect inner;
  int inset;
  bool big;
  bool tight;
  int line_small;
  int line_body;
} Layout;

// Text helpers shared with the workouts module.
void text_box(GContext *ctx, const char *text, GFont font, GRect box, GColor color);
GFont small_font(bool big);
GFont body_font(bool big, bool tight);
GFont ui_fit_small_font(const char *text, bool big, int max_w, int height);
GFont ui_fit_body_font(const char *text, bool big, bool tight, int max_w, int height);
int header_h(Layout layout);
void format_distance(char *out, size_t size, int metres, bool big);
GColor accent_reading(void);

// Theme colours as the draw code reads them.
GColor ui_ink(void);
GColor ui_muted(void);
GColor ui_background_color(void);

// Status line shared with the workouts page footer slot.
bool ui_status_is_alert(void);
bool ui_high_contrast(void);
const char *ui_status_line_text(Layout layout);
void ui_draw_alert_line(GContext *ctx, Layout layout, GRect box, const char *text);
