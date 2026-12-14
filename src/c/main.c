#include <pebble.h>

#include "health.h"
#include "ui.h"

// The app is a viewer for the phone's cached summary: the UI owns the window and the minute
// tick that keeps "Updated x min ago" current, health owns the message channel, and this file
// wires them together.
int main(void) {
  health_init();
  health_open_messages();
  ui_init();
  health_request();

  app_event_loop();

  ui_deinit();
  health_deinit();
  return 0;
}
