# Store listing and privacy text

Store listing copy for the RePebble app store submission. Screenshots for every page are in
`docs/screenshots/`: Overview, Today, Sleep, Heart, Body, Battery and Workouts on each platform,
plus Overview, Today, Sleep, Heart, Body and Workouts on Aplite (which has no Battery page). The
store set uses all 48 platform-sized captures.

## Name and tagline

Pebble Health Connect — your health summary on your wrist

## Short description

Steps, sleep, heart rate, workouts, and your tracker's battery from your Google Health
account, read through Google Health. The watch keeps the last summary, so the numbers stay
readable without a connection.

## Full description

Pebble Health Connect brings the readings your devices and apps save to Google Health onto your Pebble.
Seven pages: Overview first, the rest reorderable: Overview with the rows you choose, Today's steps and goal plus total calories and active zone minutes, last night's sleep and efficiency, your latest and resting heart rate, weight and VO2 max on Body, the paired tracker's battery level and last sync, and a Workouts page with the week's total time, count, active days, and latest session. Overview starts with the original six rows in order: Steps, Sleep, Heart, Active minutes, Active hours, and Floors. Other readings are optional: Total calories, Active zone minutes, Exercise days, Workouts (7 days), Distance, Overnight blood oxygen, Respiratory rate, Skin temp delta, Resting heart rate, HRV, Weight, VO2 max, and Tracker battery. Every watch except Classic Pebble can keep up to ten Overview rows; Classic Pebble keeps the original six. Opening the app syncs when the cached summary is missing or over five minutes old, and replays the cached copy otherwise; the heart graph fills in the day's earlier hours. Sleep offers skin temp delta as a main reading, and blood oxygen, respiratory rate, and skin temperature sit under Sleep. Select opens the session browser, and holding Select shows a seven-day forecast of steps, active time, and average heart rate. Active time shows minutes under an hour and hours+minutes otherwise. Classic Pebble has six pages: the same set without Battery. Display settings cover Minimal, Classic and Bold presets, Huge text size, MIP-aware Light, Dark and Auto themes, high contrast, units, overview rows, and metric toggles. The phone does the talking: it signs in to Google Health once, fetches the data, and sends a small summary to the watch.

Readings refresh while the app is open and when you press Select on most pages (on Workouts it opens the session list). Older readings stay on
screen with their timestamp when the phone is offline or the token expires, and the status
line says what is wrong. Nothing is measured by the watch itself.

Setup: install the app, open its settings in the Pebble phone app, and connect your Google
account. Grant all four read-only permissions, including settings, so the battery page can read
your paired tracker. A connection made before 1.0.0 must reconnect once to grant it. The step
goal defaults to 10,000 and can be changed there.

Requires data flowing into Google Health from a Fitbit tracker, Wear OS watch, or another supported app, and the Google Health API enabled
for the app.

Runs on Pebble Classic, Pebble Time, Pebble Time Round, Pebble 2, Pebble 2 Duo, Pebble Time 2,
and Pebble Round 2. Touch gestures are used on Pebble Time 2 and Pebble Round 2; every watch
works on buttons alone.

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
