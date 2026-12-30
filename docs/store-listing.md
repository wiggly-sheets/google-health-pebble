# Store listing and privacy text

Store listing copy for the RePebble app store submission. The RePebble listing has one
`description` field: the opening paragraph below doubles as the short description for list
cards and page metadata (keep it near 160 characters), and the sections after it show on the
app page.

Screenshots for every page are in
`docs/screenshots/`: Overview, Today, Sleep, Heart, Body, Battery and Workouts on each platform,
plus Overview, Today, Sleep, Heart, Body and Workouts on Aplite (which has no Battery page). The
store set uses all 48 platform-sized captures.

## Name and tagline

Pebble Health Connect — your health summary on your wrist

## Short description

Steps, sleep, heart rate, workouts, weight, VO2 max, and tracker battery from Google Health on your Pebble. Seven configurable pages, cached offline. Fast sync.

## Full description

Steps, sleep, heart rate, workouts, weight, VO2 max, and tracker battery from Google Health on your Pebble. Seven configurable pages, cached offline. Fast sync.

Pebble Health Connect turns the readings saved in Google Health into a fast, glanceable health summary on your wrist. It works with data from a Fitbit tracker, a Wear OS watch using Health Connect, or any other app that writes to Google Health. The watch does not measure anything itself: your phone signs in once, fetches the latest data, and sends a small summary to the watch.

PAGES
Overview is always first; turn the other pages on or off and reorder them in settings.

- Overview — your chosen rows. Start with Steps, Sleep, Heart, Active minutes, Active hours, and Floors, then add Total calories, Active zone minutes, Exercise days, 7-day Workouts, Distance, Overnight blood oxygen, Respiratory rate, Skin temp delta, Resting heart rate, HRV, Weight, VO2 max, or Tracker battery. Every watch except Pebble Classic can keep up to ten rows; Pebble Classic keeps the original six.
- Today — steps against your daily goal with a progress bar, plus optional readings such as distance, floors, active minutes, active hours, total daily calories, and active-zone minutes with fat-burn, cardio, and peak breakdowns.
- Sleep — last night's sleep duration and efficiency, a sleep-stage bar, awake minutes, overnight blood oxygen, respiratory rate, skin temperature, and skin temp delta.
- Heart — latest heart rate and a graph of today's hourly average heart rate, with resting heart rate and heart-rate variability below when enabled.
- Body — weight and VO2 max, with a main-reading picker on every watch except Pebble Classic, which shows both in the grid.
- Workouts — this week's total workout time, workout count, active days, and latest session. Press Select to browse sessions and open each workout's type, duration, distance, calories, and average heart rate. Hold Select for a seven-day overview of steps, active time, and average heart rate; colour watches can open each day's detail.
- Battery — your paired tracker's name, charge percentage, High/Medium/Low/Empty status, and last sync time, with a colour-coded charge bar on colour watches. Not available on Pebble Classic.

OFFLINE AND REFRESHING
The watch keeps the latest summary, so your readings stay visible without a connection. Opening the app syncs when the cache is missing or more than five minutes old, otherwise it reuses the cached copy. Press Select on most pages, or tap on touch watches, to refresh. If the phone is offline or your token expires, the last readings remain with their timestamp and a status line explains what happened. Older cached days are removed automatically.

Compatible watchfaces can also show up to five readings from the app as complications, chosen in the Pebble app under Settings > Plugins > Complications.

MAKE IT YOURS
Choose Minimal, Classic, or Bold presets; Light, Dark, or Auto theme; high contrast; text sizes from Compact to Huge; Bitham, LECO, or Roboto figure fonts; Auto, Metric, or Imperial units; page order and visible metrics; the main reading for Today, Sleep, Heart, and Body; daily step and hourly activity goals; heart-rate device filter; heartbeat animation; and touch gesture settings.

Pebble Classic keeps the main pages and themes, but leaves out the Battery page, some appearance settings, the weekly day-detail screen, and the heartbeat animation to fit its smaller memory.

SETUP
Install the watchapp, open its settings in the Pebble phone app, and connect your Google account. Grant the four read-only Google Health permissions: activity and fitness, sleep, health metrics and measurements, and paired-device settings. The settings permission lets the Battery page read your tracker's charge; if you connected before version 1.0.0, reconnect once to grant it. The step goal defaults to 10,000 and can be changed in settings. Your readings must already be saved in Google Health from a supported tracker, watch, or app.

The app uses the shared Pebble OAuth broker, or you can connect your own Google OAuth client for custom setups.

COMPATIBILITY
Runs on Pebble Classic, Pebble Time, Pebble Time Round, Pebble 2, Pebble 2 Duo, Pebble Time 2, and Pebble Round 2. Touch gestures are used on Pebble Time 2 and Pebble Round 2; every watch works with buttons alone.

PRIVACY
Pebble Health Connect is a read-only client for the Google Health API. It reads only the data you authorize. OAuth tokens stay in the Pebble phone app's secure storage. Health readings go directly between your phone and Google Health; in managed mode, the Pebble OAuth broker is used only for sign-in, and in custom mode no broker is used. No health data is sent anywhere else. Disconnecting in settings clears the tokens and cached summary; you can also revoke access at myaccount.google.com/permissions. Network access is limited to health.googleapis.com, oauth2.googleapis.com, and openidconnect.googleapis.com.

Questions or issues? Open an issue at https://github.com/wiggly-sheets/google-health-pebble/issues.

## Privacy policy

Pebble Health Connect is a client for the Google Health API. It reads only the data you authorise:
activity and fitness, sleep, health metrics and measurements, and settings for paired devices,
all with read-only scopes.

- OAuth tokens are stored in the Pebble phone app's secure storage. The Pebble OAuth broker at
  appstore-api.repebble.com exchanges them with Google; health readings go directly to
  health.googleapis.com. In custom mode, token refreshes go directly to oauth2.googleapis.com
  and no broker is used. At connect time, one lookup to openidconnect.googleapis.com reads
  the signed-in account's email address (shown in settings).
- The latest summary is cached on the phone and on the watch so it can be shown offline.
  Older cached days are removed automatically.
- In managed mode the only third party involved is the Pebble OAuth broker, used for sign-in;
  in custom mode there is no broker. No health data is sent anywhere else.
- Disconnecting in settings clears the tokens and the cached summary. Secure storage can outlive
  an app reinstall, so also remove access at myaccount.google.com/permissions.
- To revoke access, disconnect in settings and remove access at myaccount.google.com/permissions.

Contact: open an issue at https://github.com/wiggly-sheets/google-health-pebble/issues.

## Permissions

Internet, limited to health.googleapis.com, oauth2.googleapis.com and openidconnect.googleapis.com.
Used to fetch readings from Google Health, to refresh OAuth tokens, and to look up the signed-in account email, through the broker or directly for a custom client.
