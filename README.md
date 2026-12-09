# Google Health for Pebble

A Pebble watchapp that shows a health summary from Google Health for any device or app that syncs there. The watch never talks to Google directly. It shows a cached summary, refreshes through the phone, and keeps the last good data when the phone or network is unavailable.

Architecture, glossary, and extension recipes are in [docs/architecture.md](docs/architecture.md), [docs/glossary.md](docs/glossary.md), and [docs/extending.md](docs/extending.md).

## What it shows

Always shown:

- **Overview** (first page by default) — steps against your goal with a progress bar, sleep duration and efficiency, latest and resting heart rate, active minutes, and the last-updated line
- Steps today and your step goal (progress bar), with a footprint beside the count
- Sleep duration and efficiency for the last sleep
- Latest heart rate

Chosen in the Stats settings, drawn as a compact two-column grid on each page:

- **Today** — distance, floors, active minutes, calories, active zone minutes broken into the total plus fat-burn, cardio and peak, hourly activity (hours today with 250+ steps against a goal), and exercise days (days this week with a workout)
- **Sleep** — a stacked stage bar with a legend, awake minutes, respiratory rate, blood oxygen, skin temperature
- **Heart** — resting heart rate, heart-rate variability, weight, VO2 max

The Heart page also draws a line of today's hourly average heart rate, taken from the same Google Health account. Hours with no reading leave a gap.

Skin temperature is the nightly value relative to your own baseline, so the delta matters more than the absolute number. Blood oxygen is a sleep average, and respiratory rate is measured while asleep. The watch app does not read any sensor itself.

Data is labelled as coming from Google Health, not from a watch sensor. Fitbit trackers, Wear OS watches via Health Connect, and apps that write to Google Health all count.

## Settings

The settings page (Pebble app → Google Health) controls:

- **Pages** — order of Overview, Today, Sleep, and Heart, by drag or the up/down buttons. All four stay on.
- **Display** — page dots, header clock, and header battery, each independent.
- **Units** — Auto (follows the phone's region), Metric, or Imperial. Distance, weight, and skin temperature convert; steps, sleep, and heart rate do not.
- **Stats** — one checkbox per optional metric, grouped Today, Sleep, and Heart. On a new install the first successful refresh enables only the metrics your account actually returned; after that your choice is kept. *Use detected values* restores that detected set.
- **Text size** — Compact fits more on screen (small watches), Regular is the default, Large is easier to read and shows less.
- **Figure font** — Bitham (default), LECO, or Roboto for the big headline numbers. Text size still controls how large they are.
- **Theme** — Auto (the dark look), Always dark, or Always light.
- **Heart-rate accent** — colour of the heart BPM figure: Auto, white, green, orange, blue, or pink. Monochrome watches draw it as ink.
- **Swipe to change page** — Horizontal (default), Vertical, or Both. A swipe up or left goes to the next page, down or right to the previous one.
- **Tap to refresh** — Bottom quarter (default), Anywhere on screen, or Off. Buttons always work; touch is only on Round 2 and Time 2.
- **Heart-rate device** — Any device, or one device seen in recent heart-rate data. The filter applies to latest and resting heart rate; no matching reading shows as no reading, never zero.
- **Daily step goal** — also used to colour the progress bar: red under 34%, orange under 67%, green at or above, on colour watches.
- **Hourly activity goal** — hours today with 250+ steps to reach, 1 to 24, 9 by default.

Settings are one JSON object in `gh.settings`. The watch stores the encoded values in its summary record, so they survive a restart, and the phone sends them again as soon as the watch app starts. A settings change drops the cached summary so the new device filter applies immediately.

## Screenshots

Flint (144×168), Chalk (180×180), Emery (200×228), and Gabbro (260×260). All seven platforms are in [docs/screenshots](docs/screenshots).

| Platform | Today | Sleep | Heart |
| --- | --- | --- | --- |
| Flint | ![](docs/screenshots/flint-today.png) | ![](docs/screenshots/flint-sleep.png) | ![](docs/screenshots/flint-heart.png) |
| Chalk | ![](docs/screenshots/chalk-today.png) | ![](docs/screenshots/chalk-sleep.png) | ![](docs/screenshots/chalk-heart.png) |
| Emery | ![](docs/screenshots/emery-today.png) | ![](docs/screenshots/emery-sleep.png) | ![](docs/screenshots/emery-heart.png) |
| Gabbro | ![](docs/screenshots/gabbro-today.png) | ![](docs/screenshots/gabbro-sleep.png) | ![](docs/screenshots/gabbro-heart.png) |

## Architecture

One PBW with four parts:

1. **C watchapp** (`src/c`) renders four pages, stores the last summary in persistent storage, and sends AppMessages.
2. **Pebble plugin** (`src/plugin/index.js`) owns OAuth tokens, calls the Google Health API, caches results, and publishes the `googlehealth/summary` source and a `refresh` action.
3. **PebbleKit JS** (`src/pkjs/index.js`) subscribes to that source and maps it to AppMessages.
4. **Config page** (`src/config/index.html`) handles connect, disconnect, the step goal, and the display and heart-device settings. It never hosts Google's consent screen; sign-in happens through the plugin OAuth broker in your browser.

Tokens live in `Pebble.secureStorage` inside the plugin. PKJS and the watch cannot read them.

## Platforms

Pebble SDKs name watches by codename. This is what each one is.

| Codename | Watch | Screen | Input | Support |
| --- | --- | --- | --- | --- |
| `flint` | Pebble 2 Duo | 144×168, black and white | buttons | Committed target |
| `gabbro` | Pebble Round 2 | 260×260 round, colour | touch and buttons | Committed target |
| `emery` | Pebble Time 2 | 200×228, colour | touch and buttons | Committed target |
| `aplite` | Pebble Classic | 144×168, black and white | buttons | Best effort |
| `basalt` | Pebble Time | 144×168, colour | buttons | Best effort |
| `chalk` | Pebble Time Round | 180×180 round, colour | buttons | Best effort |
| `diorite` | Pebble 2 | 144×168, black and white | buttons | Best effort |

Touch is used for page swipes and tap-to-refresh, and every watch also works on buttons alone. The watch's own heart-rate sensor is never read; readings come from Google Health.

## Build

```sh
pebble build
pebble install --emulator flint
pebble install --emulator gabbro
pebble install --emulator emery
```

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
- Missing readings show `--` or `No recent reading`, never `0`.
- An optional metric that fails or returns nothing is dropped on its own; it never discards the rest of the summary.
- The phone sends every reading it has, so enabling a metric the watch has never shown appears after the next refresh or from the cached summary.

## Live API check

After obtaining an access token, `GOOGLE_HEALTH_TOKEN=... node tools/spike.mjs` calls the five
endpoints and prints only field paths and status codes, so its output is safe to share.

## Tests

```sh
npm test
```

Unit tests cover the plugin's pure parsing, settings validation and encoding, device filtering, cache keys, and token-expiry decisions against recorded fixtures. They never call the live API.

## Status

0.7.0 is published unlisted on all seven platforms. Sign-in through the Pebble OAuth broker is verified on iPhone. Google's app remains in Testing with one test user, so refresh tokens expire after seven days until the OAuth app is moved to Production.
