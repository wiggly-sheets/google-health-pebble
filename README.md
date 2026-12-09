# Google Health for Pebble

A Pebble watchapp that shows a health summary from Google Health for any device or app that syncs there. The watch never talks to Google directly. It shows a cached summary, refreshes through the phone, and keeps the last good data when the phone or network is unavailable.

## What it shows

- Steps today and your step goal (progress bar)
- Active zone minutes today
- Sleep duration and efficiency for the last sleep
- Latest heart rate and resting heart rate

Data is labelled as coming from Google Health, not from a watch sensor. Fitbit trackers, Wear OS watches via Health Connect, and apps that write to Google Health all count.

## Settings

The settings page (Pebble app → Google Health) controls:

- **Pages** — order of Today, Sleep, and Heart, by drag or the up/down buttons. All three stay on.
- **Display** — page dots, header clock, and header battery, each independent.
- **Theme** — Auto (the dark look), Always dark, or Always light.
- **Heart-rate accent** — colour of the heart BPM figure: Auto, white, green, orange, blue, or pink. Monochrome watches draw it as ink.
- **Swipe to change page** — Horizontal (default), Vertical, or Both. A swipe up or left goes to the next page, down or right to the previous one.
- **Tap to refresh** — Bottom quarter (default), Anywhere on screen, or Off. Buttons always work; touch is only on Round 2 and Time 2.
- **Heart-rate device** — Any device, or one device seen in recent heart-rate data. The filter applies to latest and resting heart rate; no matching reading shows as no reading, never zero.
- **Daily step goal** — also used to colour the progress bar: red under 34%, orange under 67%, green at or above, on colour watches.

Settings are one JSON object in `gh.settings`. The watch stores the encoded values in its summary record, so they survive a restart, and the phone sends them again as soon as the watch app starts. A settings change drops the cached summary so the new device filter applies immediately.

## Architecture

One PBW with four parts:

1. **C watchapp** (`src/c`) renders three pages, stores the last summary in persistent storage, and sends AppMessages.
2. **Pebble plugin** (`src/plugin/index.js`) owns OAuth tokens, calls the Google Health API, caches results, and publishes the `googlehealth/summary` source and a `refresh` action.
3. **PebbleKit JS** (`src/pkjs/index.js`) subscribes to that source and maps it to AppMessages.
4. **Config page** (`src/config/index.html`) handles connect, disconnect, the step goal, and the display and heart-device settings. It never hosts Google's consent screen; sign-in happens through the plugin OAuth broker in your browser.

Tokens live in `Pebble.secureStorage` inside the plugin. PKJS and the watch cannot read them.

## Build

```sh
pebble build
pebble install --emulator flint
pebble install --emulator gabbro
pebble install --emulator emery
```

`flint` (Pebble 2 Duo), `gabbro` (Round 2), and `emery` (Time 2) are the committed targets. `aplite`, `basalt`, `chalk`, and `diorite` build on a best-effort basis.

## Google Cloud setup

1. Create a project in Google Cloud and enable the **Google Health API**.
2. Configure the OAuth consent screen. Add these read-only scopes:
   - `https://www.googleapis.com/auth/googlehealth.activity_and_fitness`
   - `https://www.googleapis.com/auth/googlehealth.sleep`
   - `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements`
3. Create an OAuth client of type **Web application** with this redirect URI:
   `https://appstore-api.rebble.com/api/oauth/broker/callback`
4. Register the client secret with the Pebble OAuth connector:

   ```sh
   pebble oauth-connector set --slug google-health
   ```

   The plugin manifest already declares `"oauth": {"google-health": {}}`. The secret never ships in the PBW.
5. While the consent screen is in **Testing**, only listed test users can sign in, and broker refresh tokens expire after 7 days. Publish the app to keep refresh tokens valid.

## Refresh and offline behaviour

- The phone caches each metric for 5 minutes, keyed by date and heart-rate device; opening or refreshing bypasses the cache.
- The watch shows stored data immediately on launch and marks it stale after 15 minutes.
- Select (or a tap on the status line) requests a fresh summary.
- On failure the watch keeps the last good summary and shows `Offline`, `Reconnect in settings`, or `Error`.
- Missing heart-rate readings show `No recent reading`, never `0`.

## Live API check

After obtaining an access token, `GOOGLE_HEALTH_TOKEN=... node tools/spike.mjs` calls the five
endpoints and prints only field paths and status codes, so its output is safe to share.

## Tests

```sh
npm test
```

Unit tests cover the plugin's pure parsing, settings validation and encoding, device filtering, cache keys, and token-expiry decisions against recorded fixtures. They never call the live API.

## Status

Early prototype. The plugin manifest and OAuth flow follow the current Pebble plugin documentation (SDK 4.44). Verify the broker supports restricted Google Health scopes before relying on it outside your own test users.
