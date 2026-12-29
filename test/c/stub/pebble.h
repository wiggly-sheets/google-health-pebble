#pragma once

/* Host stub for the Pebble SDK header: only what the C harnesses touch. */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <time.h>

bool persist_exists(uint32_t key);
int persist_get_size(uint32_t key);
int persist_read_data(uint32_t key, void *buffer, size_t buffer_size);
int persist_write_data(uint32_t key, const void *data, size_t data_size);

/* Graphics types ui.h needs (values never inspected by host tests). */
typedef struct { int16_t x; int16_t y; } GPoint;
typedef struct { int16_t w; int16_t h; } GSize;
typedef struct { GPoint origin; GSize size; } GRect;
typedef struct { uint8_t argb; } GColor;
typedef void *GFont;
typedef struct GContext GContext;

#define GPoint(x, y) ((GPoint){(x), (y)})
#define GRect(x, y, w, h) ((GRect){(GPoint){(x), (y)}, (GSize){(w), (h)}})

typedef enum { BUTTON_ID_UP, BUTTON_ID_DOWN, BUTTON_ID_SELECT, BUTTON_ID_BACK } ButtonId;
typedef enum { GTextOverflowModeTrailingEllipsis = 0 } GTextOverflowMode;
typedef enum { GTextAlignmentLeft = 0, GTextAlignmentRight = 1 } GTextAlignment;
typedef int GCornerMask;
#define GCornerNone 0
#define GCornersAll 0x0f

#define FONT_KEY_GOTHIC_14 "GOTHIC_14"
#define FONT_KEY_GOTHIC_14_BOLD "GOTHIC_14_BOLD"
#define FONT_KEY_GOTHIC_18 "GOTHIC_18"
#define FONT_KEY_GOTHIC_18_BOLD "GOTHIC_18_BOLD"
#define FONT_KEY_GOTHIC_24_BOLD "GOTHIC_24_BOLD"

GFont fonts_get_system_font(const char *font_key);
void graphics_context_set_fill_color(GContext *ctx, GColor color);
void graphics_context_set_stroke_color(GContext *ctx, GColor color);
void graphics_context_set_stroke_width(GContext *ctx, uint8_t width);
void graphics_context_set_text_color(GContext *ctx, GColor color);
void graphics_draw_text(GContext *ctx, const char *text, GFont font, GRect box,
                        GTextOverflowMode overflow_mode, GTextAlignment alignment, void *box_out);
void graphics_fill_rect(GContext *ctx, GRect rect, uint8_t radius, GCornerMask corners);
void graphics_fill_circle(GContext *ctx, GPoint center, uint16_t radius);
void graphics_draw_circle(GContext *ctx, GPoint center, uint16_t radius);
void graphics_draw_line(GContext *ctx, GPoint p1, GPoint p2);

/* AppMessage tuples. */
typedef enum { TUPLE_INT, TUPLE_UINT, TUPLE_CSTRING, TUPLE_BYTE_ARRAY } TupleType;
typedef union {
  int32_t int32;
  uint32_t uint32;
  char *cstring;
  uint8_t *data;
} TupleValue;
typedef struct {
  uint32_t key;
  TupleType type;
  uint16_t length;
  TupleValue *value;
} Tuple;
typedef struct {
  Tuple *tuples;
  uint16_t count;
  uint16_t index;
} DictionaryIterator;

Tuple *dict_find(const DictionaryIterator *iter, uint32_t key);
bool dict_write_int(DictionaryIterator *iter, uint32_t key, const void *value, uint8_t size, bool truncate);

typedef enum { APP_MSG_OK, APP_MSG_BUSY, APP_MSG_BUFFER_OVERFLOW } AppMessageResult;
typedef void (*AppMessageInboxReceivedCallback)(DictionaryIterator *iterator, void *context);
typedef void (*AppMessageOutboxFailedCallback)(DictionaryIterator *iterator, AppMessageResult reason, void *context);

AppMessageResult app_message_open(uint32_t inbound_size, uint32_t outbound_size);
void app_message_close(void);
void app_message_register_inbox_received(AppMessageInboxReceivedCallback callback);
void app_message_register_outbox_failed(AppMessageOutboxFailedCallback callback);
typedef void (*AppMessageInboxDroppedCallback)(AppMessageResult reason, void *context);
void app_message_register_inbox_dropped(AppMessageInboxDroppedCallback callback);
void app_message_deregister_callbacks(void);
AppMessageResult app_message_outbox_begin(DictionaryIterator **iterator);
AppMessageResult app_message_outbox_send(void);

typedef struct AppTimer AppTimer;
typedef void (*AppTimerCallback)(void *context);
AppTimer *app_timer_register(uint32_t timeout_ms, AppTimerCallback callback, void *context);
void app_timer_cancel(AppTimer *timer);

#define APP_LOG_LEVEL_INFO 1
#define APP_LOG(...) do { } while (0)

/* Message keys: values match appinfo.json messageKeys. */
#define MESSAGE_KEY_Request 10000
#define MESSAGE_KEY_Refresh 10001
#define MESSAGE_KEY_Steps 10002
#define MESSAGE_KEY_StepGoal 10003
#define MESSAGE_KEY_ActiveZoneMinutes 10004
#define MESSAGE_KEY_SleepMinutes 10005
#define MESSAGE_KEY_SleepEfficiency 10006
#define MESSAGE_KEY_LatestHeartRate 10007
#define MESSAGE_KEY_RestingHeartRate 10008
#define MESSAGE_KEY_UpdatedAt 10009
#define MESSAGE_KEY_Status 10010
#define MESSAGE_KEY_StatusDetail 10011
#define MESSAGE_KEY_Source 10012
#define MESSAGE_KEY_RestingSource 10013
#define MESSAGE_KEY_HeartSeries 10014
#define MESSAGE_KEY_PageOrder 10015
#define MESSAGE_KEY_Flags 10016
#define MESSAGE_KEY_Theme 10017
#define MESSAGE_KEY_Accent 10018
#define MESSAGE_KEY_Swipe 10019
#define MESSAGE_KEY_Tap 10020
#define MESSAGE_KEY_EnabledMask 10021
#define MESSAGE_KEY_DistanceM 10022
#define MESSAGE_KEY_Floors 10023
#define MESSAGE_KEY_ActiveMinutes 10024
#define MESSAGE_KEY_Calories 10025
#define MESSAGE_KEY_Respiratory 10026
#define MESSAGE_KEY_Hrv 10027
#define MESSAGE_KEY_WeightG 10028
#define MESSAGE_KEY_Vo2Max 10029
#define MESSAGE_KEY_SleepLight 10030
#define MESSAGE_KEY_SleepDeep 10031
#define MESSAGE_KEY_SleepRem 10032
#define MESSAGE_KEY_SleepAwake 10033
#define MESSAGE_KEY_Spo2 10034
#define MESSAGE_KEY_SkinTemp 10035
#define MESSAGE_KEY_SkinTempDelta 10036
#define MESSAGE_KEY_Units 10037
#define MESSAGE_KEY_ZoneFatBurn 10038
#define MESSAGE_KEY_ZoneCardio 10039
#define MESSAGE_KEY_ZonePeak 10040
#define MESSAGE_KEY_ActiveHours 10041
#define MESSAGE_KEY_ActiveHoursGoal 10042
#define MESSAGE_KEY_ExerciseDays 10043
#define MESSAGE_KEY_TextSize 10044
#define MESSAGE_KEY_Font 10045
#define MESSAGE_KEY_BatteryLevel 10046
#define MESSAGE_KEY_BatteryStatus 10047
#define MESSAGE_KEY_BatterySync 10048
#define MESSAGE_KEY_BatteryName 10049
#define MESSAGE_KEY_OverviewRows 10050
#define MESSAGE_KEY_WatchBlob 10051
#define MESSAGE_KEY_PageStats 10052
