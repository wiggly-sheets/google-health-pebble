# Store listing and privacy text

Draft copy for the RePebble app store submission. Screenshots live outside the repository;
take them from the emulator or a phone after a real sign-in.

## Name and tagline

Google Health — your health summary on your wrist

## Short description

Steps, active zone minutes, sleep, and heart rate from your Google Health account, read through Google
Health. The watch keeps the last summary, so the numbers stay readable without a connection.

## Full description

Google Health brings the readings your devices and apps save to Google Health onto your Pebble. Open the app to see today's steps
and goal, active zone minutes, last night's sleep and efficiency, and your latest and resting
heart rate. The phone does the talking: it signs in to Google Health once, fetches the data,
and sends a small summary to the watch.

Readings refresh while the app is open and whenever you press Select. Older readings stay on
screen with their timestamp when the phone is offline or the token expires, and the status
line says what is wrong. Nothing is measured by the watch itself.

Setup: install the app, open its settings in the Pebble phone app, and connect your Google
account. The step goal defaults to 10,000 and can be changed there.

Requires data flowing into Google Health from a Fitbit tracker, Wear OS watch, or another supported app, and the Google Health API enabled
for the app.

Runs on Pebble Classic, Pebble Time, Pebble Time Round, Pebble 2, Pebble 2 Duo, Pebble Time 2,
and Pebble Round 2. Touch gestures are used on Pebble Time 2 and Pebble Round 2; every watch
works on buttons alone.

## Privacy policy

Google Health is a client for the Google Health API. It reads only the data you authorise:
activity and fitness, sleep, and health metrics and measurements, all with read-only scopes.

- OAuth tokens are stored in the Pebble phone app's secure storage and never leave the phone
  except to Google's token endpoint.
- The latest summary is cached on the phone and on the watch so it can be shown offline.
  Older cached days are removed automatically.
- No server is operated by this app, and no data is sent anywhere except Google Health.
- Removing the app deletes its tokens and its cached summary.
- To revoke access, remove the app and remove its access at myaccount.google.com/permissions.

Contact: open an issue at https://github.com/wiggly-sheets/google-health-pebble/issues.

## Permissions

Internet, limited to health.googleapis.com. Used to fetch readings from Google Health and to
refresh the OAuth token through the Pebble OAuth broker.
