#include <pebble.h>

#include "health.h"
#include "ui.h"

// The app is a viewer for the phone's cached summary: the UI owns the window, health owns the
// message channel, and this file wires them together and keeps "Updated x min ago" current.
static void tick_handler(struct tm *tick_time, TimeUnits units_changed) {
  ui_redraw();
}

int main(void) {
  health_init();
  ui_init();
  tick_timer_service_subscribe(MINUTE_UNIT, tick_handler);
  health_request();

  app_event_loop();

  tick_timer_service_unsubscribe();
  ui_deinit();
  health_deinit();
  return 0;
}
