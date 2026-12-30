/* Host checks for the Workouts overlay state machine, day totals, forecast
 * formatting and rendering. storage.c and workouts.c are included whole so the
 * tests can reach module state; SDK drawing and UI helpers are faked below.
 * Built twice (plain + Aplite) by run-storage-tests.cjs. */
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

#include "../../src/c/storage.h"

typedef struct {
  bool exists;
  int size;
  uint8_t data[512];
} Slot;

static Slot slots[2];

static Slot *slot_for(uint32_t key) {
  if (key == STORE_KEY) return &slots[0];
  if (key == WORKOUT_KEY) return &slots[1];
  return NULL;
}

bool persist_exists(const uint32_t key) {
  Slot *slot = slot_for(key);
  return slot && slot->exists;
}

int persist_get_size(const uint32_t key) {
  Slot *slot = slot_for(key);
  return slot && slot->exists ? slot->size : -1;
}

int persist_read_data(const uint32_t key, void *buffer, const size_t buffer_size) {
  Slot *slot = slot_for(key);
  if (!slot || !slot->exists || buffer_size < (size_t)slot->size) return -1;
  memcpy(buffer, slot->data, (size_t)slot->size);
  return slot->size;
}

int persist_write_data(const uint32_t key, const void *data, const size_t data_size) {
  Slot *slot = slot_for(key);
  if (!slot || data_size > sizeof(slot->data)) return -1;
  memcpy(slot->data, data, data_size);
  slot->size = (int)data_size;
  slot->exists = true;
  return (int)data_size;
}

/* The module under test. */
#include "../../src/c/storage.c"
#include "../../src/c/workouts.c"

static Summary test_summary;

const Summary *health_summary(void) {
  return &test_summary;
}

struct GContext {
  int unused;
};

static char g_text[4096];
static size_t g_text_len;
static int g_redraws;

static void clear_text(void) {
  g_text[0] = '\0';
  g_text_len = 0;
}

static void record_text(const char *text) {
  if (!text) return;
  if (g_text_len > 0 && g_text_len + 1 < sizeof(g_text)) {
    g_text[g_text_len++] = '|';
    g_text[g_text_len] = '\0';
  }
  size_t n = strlen(text);
  if (g_text_len + n >= sizeof(g_text)) n = sizeof(g_text) - 1 - g_text_len;
  memcpy(g_text + g_text_len, text, n);
  g_text_len += n;
  g_text[g_text_len] = '\0';
}

void ui_redraw(void) {
  g_redraws++;
}

void text_box(GContext *ctx, const char *text, GFont font, GRect box, GColor color) {
  (void)ctx;
  (void)font;
  (void)box;
  (void)color;
  record_text(text);
}

GFont small_font(bool big) {
  (void)big;
  return (GFont)0;
}

GFont body_font(bool big, bool tight) {
  (void)big;
  (void)tight;
  return (GFont)0;
}

GFont ui_fit_small_font(const char *text, bool big, int max_w, int height) {
  (void)text;
  (void)big;
  (void)max_w;
  (void)height;
  return (GFont)0;
}

GFont ui_fit_body_font(const char *text, bool big, bool tight, int max_w, int height) {
  (void)text;
  (void)big;
  (void)tight;
  (void)max_w;
  (void)height;
  return (GFont)0;
}

int header_h(Layout layout) {
  (void)layout;
  return 20;
}

void format_distance(char *out, size_t size, int metres, bool big) {
  (void)big;
  snprintf(out, size, "%dm", metres);
}

GColor accent_reading(void) {
  return (GColor){0};
}

GColor ui_ink(void) {
  return (GColor){0};
}

GColor ui_muted(void) {
  return (GColor){0};
}

GColor ui_background_color(void) {
  return (GColor){0};
}

bool ui_status_is_alert(void) {
  return false;
}

bool ui_high_contrast(void) {
  return false;
}

const char *ui_status_line_text(Layout layout) {
  (void)layout;
  return "Updating";
}

void ui_draw_alert_line(GContext *ctx, Layout layout, GRect box, const char *text) {
  (void)ctx;
  (void)layout;
  (void)box;
  record_text(text);
}

GFont fonts_get_system_font(const char *font_key) {
  (void)font_key;
  return (GFont)0;
}

void graphics_context_set_fill_color(GContext *ctx, GColor color) {
  (void)ctx;
  (void)color;
}

void graphics_context_set_stroke_color(GContext *ctx, GColor color) {
  (void)ctx;
  (void)color;
}

void graphics_context_set_stroke_width(GContext *ctx, uint8_t width) {
  (void)ctx;
  (void)width;
}

void graphics_context_set_text_color(GContext *ctx, GColor color) {
  (void)ctx;
  (void)color;
}

void graphics_draw_text(GContext *ctx, const char *text, GFont font, GRect box,
                        GTextOverflowMode overflow_mode, GTextAlignment alignment, void *box_out) {
  (void)ctx;
  (void)font;
  (void)box;
  (void)overflow_mode;
  (void)alignment;
  (void)box_out;
  record_text(text);
}

void graphics_fill_rect(GContext *ctx, GRect rect, uint8_t radius, GCornerMask corners) {
  (void)ctx;
  (void)rect;
  (void)radius;
  (void)corners;
}

void graphics_fill_circle(GContext *ctx, GPoint center, uint16_t radius) {
  (void)ctx;
  (void)center;
  (void)radius;
}

void graphics_draw_circle(GContext *ctx, GPoint center, uint16_t radius) {
  (void)ctx;
  (void)center;
  (void)radius;
}

void graphics_draw_line(GContext *ctx, GPoint p1, GPoint p2) {
  (void)ctx;
  (void)p1;
  (void)p2;
}

static int failures;

#define CHECK(cond)                                                          \
  do {                                                                       \
    if (!(cond)) {                                                           \
      fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);       \
      failures++;                                                            \
    }                                                                        \
  } while (0)

static void put16(uint8_t *p, uint16_t value) {
  p[0] = (uint8_t)(value & 0xffu);
  p[1] = (uint8_t)(value >> 8);
}

static uint16_t crc16_ccitt(const uint8_t *data, size_t len) {
  uint16_t crc = 0xFFFF;
  for (size_t i = 0; i < len; i++) {
    crc ^= (uint16_t)((uint16_t)data[i] << 8);
    for (int bit = 0; bit < 8; bit++) {
      if (crc & 0x8000u) crc = (uint16_t)((crc << 1) ^ 0x1021u);
      else crc = (uint16_t)(crc << 1);
    }
  }
  return crc;
}

static void put_session(uint8_t *dst, uint8_t type, uint8_t day, uint16_t start_min,
                        uint16_t minutes, uint16_t metres, uint16_t kcal, uint8_t avg_hr) {
  dst[0] = type;
  dst[1] = day;
  put16(dst + 2, start_min);
  dst[4] = (uint8_t)(minutes / 5);
  put16(dst + 5, (uint16_t)(metres / 10));
  put16(dst + 7, kcal);
  dst[9] = avg_hr;
}

static void put_forecast_row(uint8_t *row, uint16_t steps, uint16_t active_min,
                             uint8_t avg_hr, uint8_t pad) {
  put16(row, steps);
  put16(row + 2, active_min);
  row[4] = avg_hr;
  row[5] = pad;
}

static size_t build_base_blob(uint8_t *blob) {
  uint8_t rows[WORKOUT_FORECAST_BYTES];
  memset(rows, 0, sizeof(rows));
  /* Today (offset 0, index 6), two days ago (offset 2, index 4) and one empty day (index 5). */
  put_forecast_row(rows + 6 * WORKOUT_FORECAST_ROW_BYTES, 4321, 55, 120, 0xaa);
  put_forecast_row(rows + 4 * WORKOUT_FORECAST_ROW_BYTES, 8000, 80, 0, 0x55);
  rows[5 * WORKOUT_FORECAST_ROW_BYTES + 5] = 0xaa;  // pad-only row still counts as empty

  size_t needed = (size_t)WORKOUT_HEADER_BYTES + 3 * WORKOUT_RECORD_BYTES + WORKOUT_FORECAST_BYTES;
  blob[0] = WORKOUT_VERSION;
  blob[1] = 3;
  put_session(blob + 2, 2, 0, 0, 30, 5000, 320, 150);
  put_session(blob + 12, 1, 0, 60, 15, 1000, 60, 110);
  put_session(blob + 22, 3, 2, 120, 45, 15000, 500, 140);
  memcpy(blob + needed - WORKOUT_FORECAST_BYTES, rows, WORKOUT_FORECAST_BYTES);
  uint16_t crc = crc16_ccitt(blob, needed);
  put16(blob + needed, crc);
  return needed + 2;
}

static size_t build_empty_blob(uint8_t *blob) {
  size_t needed = (size_t)WORKOUT_HEADER_BYTES + WORKOUT_FORECAST_BYTES;
  blob[0] = WORKOUT_VERSION;
  blob[1] = 0;
  memset(blob + WORKOUT_HEADER_BYTES, 0, WORKOUT_FORECAST_BYTES);
  blob[WORKOUT_HEADER_BYTES + WORKOUT_FORECAST_BYTES - 1] = 0xaa;
  uint16_t crc = crc16_ccitt(blob, needed);
  put16(blob + needed, crc);
  return needed + 2;
}

static Layout base_layout(void) {
  Layout layout = {0};
  layout.inner = GRect(0, 0, 144, 168);
  layout.line_small = 18;
  layout.line_body = 22;
  return layout;
}

int main(void) {
  GContext ctx = {0};
  Layout layout = base_layout();
  uint8_t blob[WORKOUT_MAX];
  {
    char buf[16];
    session_length(59, buf, sizeof(buf));
    CHECK(strcmp(buf, "59m") == 0);
    session_length(60, buf, sizeof(buf));
    CHECK(strcmp(buf, "1h00m") == 0);
    session_length(80, buf, sizeof(buf));
    CHECK(strcmp(buf, "1h20m") == 0);
    session_length(1440, buf, sizeof(buf));
    CHECK(strcmp(buf, "24h00m") == 0);
  }
#if !defined(PBL_PLATFORM_APLITE)
  s_overlay = OVERLAY_DAY;
  s_day_offset = 1;
  clear_text();
  overlay_draw(&ctx, layout);
  CHECK(strstr(g_text, "No data") != NULL);
  overlay_reset();
#endif
  size_t len = build_base_blob(blob);
  CHECK(len == 76);
  CHECK(workout_apply(blob, (uint16_t)len));
  CHECK(workout_count() == 3);

  memset(&test_summary, 0, sizeof(test_summary));
  CHECK(active_day_count(0x55) == 4);
  test_summary.enabled_mask = (uint16_t)(1u << METRIC_EXERCISE_DAYS);
  test_summary.exercise_days = 0x55;
  clear_text();
  workouts_draw(&ctx, layout);
  CHECK(strstr(g_text, "3 workouts this week") != NULL);
  CHECK(strstr(g_text, "4/7 active days") != NULL);
  test_summary.enabled_mask = 0;
  clear_text();
  workouts_draw(&ctx, layout);
#if CAP_LOOK
  CHECK(strstr(g_text, "active days") == NULL);
#else
  CHECK(strstr(g_text, "4/7 active days") != NULL);
#endif
  test_summary.enabled_mask = (uint16_t)(1u << METRIC_EXERCISE_DAYS);
  test_summary.exercise_days = -1;
  clear_text();
  workouts_draw(&ctx, layout);
  CHECK(strstr(g_text, "active days") == NULL);

#if !defined(PBL_PLATFORM_APLITE)
  {
    int minutes = -1;
    uint32_t metres = 0, kcal = 0;
    int count = day_session_totals(0, &minutes, &metres, &kcal);
    CHECK(count == 2 && minutes == 45 && metres == 6000 && kcal == 380);
    count = day_session_totals(2, &minutes, &metres, &kcal);
    CHECK(count == 1 && minutes == 45 && metres == 15000 && kcal == 500);
    count = day_session_totals(1, &minutes, &metres, &kcal);
    CHECK(count == 0 && minutes == 0 && metres == 0 && kcal == 0);

    CHECK(overlay_handle_long_select());
    CHECK(overlay_is_forecast() && s_overlay == OVERLAY_FORECAST);
    CHECK(s_sel == WORKOUT_DAYS - 1 && s_filter_day == -1 && !s_forecast_empty);
    CHECK(strcmp(s_forecast_label[6], "Today") == 0);
    CHECK(strcmp(s_forecast_steps[6], "4321") == 0);
    CHECK(strcmp(s_forecast_active[6], "55m") == 0);
    CHECK(strcmp(s_forecast_hr[6], "120") == 0);
    CHECK(strcmp(s_forecast_steps[4], "8000") == 0);
    CHECK(strcmp(s_forecast_active[4], "1h20m") == 0);
    CHECK(strcmp(s_forecast_hr[4], "--") == 0);

    clear_text();
    forecast_draw(&ctx, layout);
    CHECK(strstr(g_text, "Today") != NULL);
    CHECK(strstr(g_text, "4321") != NULL);
    CHECK(strstr(g_text, "55m") != NULL);
    CHECK(strstr(g_text, "1h20m") != NULL);
    CHECK(strstr(g_text, "120") != NULL);
    CHECK(strstr(g_text, "Select for details") != NULL);
    CHECK(strstr(g_text, "Select for workouts") == NULL);

    CHECK(overlay_handle_key(BUTTON_ID_SELECT, false));
    CHECK(s_overlay == OVERLAY_DAY && s_day_offset == 0);
    clear_text();
    overlay_draw(&ctx, layout);
    CHECK(strstr(g_text, "Steps") != NULL);
    CHECK(strstr(g_text, "Active") != NULL);
    CHECK(strstr(g_text, "Avg HR") != NULL);
    CHECK(strstr(g_text, "Workouts") != NULL);
    CHECK(strstr(g_text, "4321") != NULL);
    CHECK(strstr(g_text, "55m") != NULL);
    CHECK(strstr(g_text, "120 bpm") != NULL);
    CHECK(strstr(g_text, "2 \xC2\xB7 45m") != NULL);
    CHECK(strstr(g_text, "Distance") != NULL);
    CHECK(strstr(g_text, "6000m") != NULL);
    CHECK(strstr(g_text, "Calories") != NULL);
    CHECK(strstr(g_text, "380") != NULL);
    CHECK(strstr(g_text, "Select for workouts") != NULL);

    overlay_move(-2);
    CHECK(s_overlay == OVERLAY_DAY && s_day_offset == 2);
    clear_text();
    overlay_draw(&ctx, layout);
    CHECK(strstr(g_text, "8000") != NULL);
    CHECK(strstr(g_text, "1h20m") != NULL);
    CHECK(strstr(g_text, "--") != NULL);

    CHECK(overlay_handle_key(BUTTON_ID_SELECT, false));
    CHECK(s_overlay == OVERLAY_LIST && s_filter_day == 2);
    CHECK(visible_count() == 1);
    CHECK(overlay_handle_key(BUTTON_ID_BACK, false));
    CHECK(s_overlay == OVERLAY_DAY);
    CHECK(overlay_handle_key(BUTTON_ID_BACK, false));
    CHECK(s_overlay == OVERLAY_FORECAST && s_sel == 4);

    overlay_move(10);
    CHECK(s_sel == WORKOUT_DAYS - 1);
    overlay_move(-20);
    CHECK(s_sel == 0);
    overlay_move(5);
    CHECK(s_sel == 5);
    CHECK(overlay_handle_key(BUTTON_ID_SELECT, false));
    CHECK(s_overlay == OVERLAY_DAY && s_day_offset == 1);
    CHECK(day_session_totals(1, NULL, NULL, NULL) == 0);
    CHECK(overlay_handle_key(BUTTON_ID_SELECT, false));
    CHECK(s_overlay == OVERLAY_DAY);
    CHECK(overlay_handle_key(BUTTON_ID_BACK, false));
    CHECK(s_overlay == OVERLAY_FORECAST && s_sel == 5);
    CHECK(overlay_handle_key(BUTTON_ID_BACK, false));
    CHECK(!overlay_is_open());
  }
#else
  {
    CHECK(overlay_handle_long_select());
    CHECK(overlay_is_forecast() && s_overlay == OVERLAY_FORECAST);
    CHECK(s_sel == WORKOUT_DAYS - 1 && s_filter_day == -1 && !s_forecast_empty);
    CHECK(strcmp(s_forecast_texts[6], "Today  4321   55m 120") == 0);
    CHECK(strstr(s_forecast_texts[4], "8000") != NULL);
    CHECK(strstr(s_forecast_texts[4], "1h20m") != NULL);
    CHECK(s_forecast_texts[4][strlen(s_forecast_texts[4]) - 1] == '0');
    CHECK(strstr(s_forecast_texts[5], "0m") != NULL);

    clear_text();
    forecast_draw(&ctx, layout);
    CHECK(strstr(g_text, "  Day Steps  Time  HR") != NULL);
    CHECK(strstr(g_text, "Today  4321   55m 120") != NULL);
    CHECK(strstr(g_text, "Select for workouts") == NULL);

    CHECK(overlay_handle_key(BUTTON_ID_SELECT, false));
    CHECK(s_overlay == OVERLAY_LIST && s_filter_day == 0 && s_sel == 0);
    CHECK(!overlay_is_forecast());
    CHECK(visible_count() == 2);
    CHECK(overlay_handle_key(BUTTON_ID_SELECT, false));
    CHECK(s_overlay == OVERLAY_DETAIL);
    clear_text();
    overlay_draw(&ctx, layout);
    CHECK(strstr(g_text, "Avg HR") != NULL);
    CHECK(strstr(g_text, "150 bpm") != NULL);
    CHECK(overlay_handle_key(BUTTON_ID_BACK, false));
    CHECK(s_overlay == OVERLAY_LIST && s_filter_day == 0);
    CHECK(overlay_handle_key(BUTTON_ID_BACK, false));
    CHECK(!overlay_is_open());
  }
#endif

  overlay_reset();
  len = build_empty_blob(blob);
  CHECK(len == 46);
  CHECK(workout_apply(blob, (uint16_t)len));
  CHECK(workout_count() == 0);
  test_summary.exercise_days = 0x55;
  clear_text();
  workouts_draw(&ctx, layout);
  CHECK(strstr(g_text, "No workouts") != NULL);
  CHECK(strstr(g_text, "4/7 active days") != NULL);
  test_summary.exercise_days = 0x0c;
  clear_text();
  workouts_draw(&ctx, layout);
  CHECK(strstr(g_text, "2/7 active days") != NULL);
  test_summary.exercise_days = -1;
  CHECK(overlay_handle_long_select());
  CHECK(s_overlay == OVERLAY_FORECAST && s_forecast_empty);
  clear_text();
  forecast_draw(&ctx, layout);
  CHECK(strstr(g_text, "No weekly data yet") != NULL);
  CHECK(overlay_handle_key(BUTTON_ID_SELECT, false));
  CHECK(s_overlay == OVERLAY_FORECAST);
  CHECK(overlay_handle_key(BUTTON_ID_BACK, false));
  CHECK(!overlay_is_open());

  if (failures) {
    fprintf(stderr, "%d check(s) failed\n", failures);
    return 1;
  }
  printf("workouts harness: all checks passed\n");
  return 0;
}
