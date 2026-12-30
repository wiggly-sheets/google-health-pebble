# Pebble Health Connect

A Pebble watchapp that shows a health summary from Google Health for any device or app that syncs there. Homepage and privacy policy: <https://wiggly-sheets.github.io/google-health-pebble/>. The watch never talks to Google directly. It shows a cached summary, refreshes through the phone, and keeps the last good data when the phone or network is unavailable.

Architecture, glossary, and extension recipes are in [docs/architecture.md](docs/architecture.md), [docs/glossary.md](docs/glossary.md), and [docs/extending.md](docs/extending.md).

## What it shows

Seven pages: Overview always first, then Today, Sleep, Heart, Body, Battery, and Workouts can each be turned on or off and reordered. Classic Pebble has six pages: the same set without Battery.

- **Overview** — configurable rows, up to ten on every watch except Classic Pebble (six there): Steps (with distance when distance is enabled), Sleep, Heart, Active minutes, Active hours, Floors, Total calories, Active zone minutes, Exercise days, Workouts (7 days), Distance, Overnight blood oxygen, Respiratory rate, Skin temp delta, Resting heart rate, HRV, Weight, VO2 max, and Tracker battery. Choose which rows appear and in what order in settings; a reading's row only draws while its metric is enabled, and the watch shows what fits at the current text size. The progress bar follows the Steps row only (distance and the bar are not on Classic Pebble).
- **Today** — steps against your goal with a progress bar, plus distance, floors, active hours, active minutes, total daily calories, and active zone minutes (total plus fat-burn, cardio and peak; no progress bar on Classic Pebble).
- **Sleep** — duration and efficiency, a stacked stage bar with a legend, awake minutes, respiratory rate, overnight blood oxygen, skin temperature, and skin temperature delta.
- **Heart** — latest heart rate as one line, such as `72 bpm`, plus a line of today's hourly average heart rate. Hours with no reading leave a gap. Resting heart rate and heart-rate variability sit below when enabled.
- **Body** — weight and VO2 max, with an optional main reading picker on non-Classic-Pebble watches. Classic Pebble shows both readings in the grid.
- **Workouts** — this week's total workout time, workout count and active days, plus the latest session with its type, length, distance, and calories. Select opens the full session list, and Select again opens one session's time, distance, calories, and average heart rate. Hold Select on any page for the weekly overview: aligned steps, active time, and average heart rate columns per day, newest at the bottom. Active time is minutes under an hour and hours+minutes otherwise (for example `55m`, `1h20m`). On color watches, Select on a day opens its detail page (steps, active time, average heart rate, workout count and time, distance, and calories), and Select again opens that day's sessions. On Aplite the overview stays compact and Select opens that day's sessions directly. If the week has no forecast data yet, the overlay shows that message instead of doing nothing.
- **Battery** — the paired tracker's name, charge percent, a High, Medium, Low or Empty status, and the last sync time. On colour watches the fill is red at 20% or below, orange at 50% or below, and green above 50%. When the Google account has not granted the settings scope the page shows a reconnect hint instead of a stale level.

Skin temperature is the nightly value relative to your own baseline, so the delta matters more than the absolute number. Blood oxygen is a nightly sleep average, and respiratory rate comes from the overnight sleep summary. Calories are total daily calories, active labels are minutes/hours of activity, and exercise days count days this week with a workout. On non-Classic-Pebble watches the Workouts Exercise days checkbox controls both the Overview E row and the Workouts active-days line; Classic Pebble hides the toggle and always shows active days on Workouts. The watch app does not read any sensor itself.

Data is labelled as coming from Google Health, not from a watch sensor. Fitbit trackers, Wear OS watches via Health Connect, and apps that write to Google Health all count.

## Settings

The settings page (Pebble app → Pebble Health Connect) controls:

- **Pages** — Overview is always the first page. Turn Today, Sleep, Heart, Body, Battery, and Workouts on or off, and drag or use the up/down buttons to order the enabled pages. Changing pages slides the new page in, like the stock menu; Aplite jumps straight to it.
- **Overview rows** — choose from the Overview catalogue above and order the rows. Every watch except Classic Pebble keeps up to ten; Classic Pebble keeps six and shows the original six letters. One row always stays on, and enabling an optional row also enables its metric.
- **Display** — page dots, header clock, and header battery, each independent. The header battery is a display toggle.
- **Display and style** — MIP-aware Light, Dark, and Auto themes (Auto uses light by day and dark at night), a High contrast toggle (pure ink, heavier bars and lines, accent only on key readings), and Style presets Minimal, Classic, and Bold that set pages, text size, and readings while leaving appearance choices alone. The accent picker hides on monochrome watches (diorite and flint).
- **Look details** — the active page marker takes the heart-rate accent, units are smaller and muted beside figures, the step bar is rounded with a goal tick and a 7-day step strip, the Today line shows steps to go or Goal hit, empty pages show placeholder bars while syncing, sleep stages use rounded colored segments with legend dots, the heart graph has a soft fill, 2px line, and last-point dot, workout rows and details have type icons, and the battery uses rounded fill with a sync clock. On Aplite the Theme setting still works; the other appearance settings and these color/narrow-screen decorations are compiled out, so it keeps the simpler layout.
- **Heartbeat animation** — on by default. Turn it off to keep the heart icon still.
- **Units** — Auto (follows the phone's region), Metric, or Imperial. Distance, weight, skin temperature, and skin temperature delta convert; steps, sleep, and heart rate do not.
- **Stats** — pick one main reading for Today, Sleep, Heart, and Body from a fixed per-page list (default: Steps, Sleep length, Latest heart rate, Weight); Sleep also offers skin temp delta. Choosing an optional reading turns its checkbox on; unchecking the chosen reading returns that page to its default. The extra metrics stay on the checkboxes below each page. Exercise days sits in the Workouts stats group, weight and VO2 max are under Body, and resting heart rate and HRV are under Heart. On a new install the first successful refresh enables the metrics your account actually returned, plus any whose first fetch failed transiently or was refused (403) and is still pending; after that your choice is kept. *Use detected values* restores that detected set.
- **Text size** — Compact fits more on screen (small watches), Regular is the default, Large and Extra large are easier to read and show less. Huge is the largest: it keeps the page's main reading and key line, then shows secondary metrics as full-width label/value rows where they fit (one row on a 144x168 screen, more on taller screens, compact type on tight round screens). It hides Sleep stages, the Heart graph, and limits Overview to three rows without its progress bar.
- **Figure font** — Bitham (default), LECO, or Roboto for the big headline numbers. Text size controls body text; headline figures shrink only with Compact on Bitham and LECO (Roboto stays one size).
- **Theme** — Auto (light 07:00-18:59 local time, dark otherwise), Always dark, or Always light.
- **Heart-rate accent** — colour of the heart BPM figure: Auto, white, green, orange, blue, or pink. Monochrome watches draw it as ink.
- **Swipe to change page** — Horizontal (default), Vertical, or Both. A swipe up or left goes to the next page, down or right to the previous one.
- **Tap to refresh** — Bottom quarter (default), Anywhere on screen, or Off. Buttons always work; touch is only on Round 2 and Time 2.
- **Heart-rate device** — Any device, or one device seen in recent heart-rate data. The filter applies to latest and resting heart rate; no matching reading shows as no reading, never zero.
- **Daily step goal** — also used to colour the progress bar: red under 34%, orange under 67%, green at or above, on colour watches.
- **Hourly activity goal** — hours today with 250+ steps to reach, 1 to 24, 9 by default.

Settings are one JSON object in `gh.settings`. The watch stores the encoded values in its summary record, so they survive a restart, and the phone sends them again as soon as the watch app starts. A change to the heart-rate device, the first metrics detection, or what the plugin fetches (fetch-gated metrics only; sleep stages, sleep awake and exercise days are always fetched) drops the cached summary; display-only changes only refresh the watch.

## Screenshots

Flint (144×168), Chalk (180×180), Emery (200×228), and Gabbro (260×260). All seven platforms are in [docs/screenshots](docs/screenshots).

| Platform | Overview | Today | Sleep | Heart | Body | Battery | Workouts |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Flint | ![](docs/screenshots/flint-overview.png) | ![](docs/screenshots/flint-today.png) | ![](docs/screenshots/flint-sleep.png) | ![](docs/screenshots/flint-heart.png) | ![](docs/screenshots/flint-body.png) | ![](docs/screenshots/flint-battery.png) | ![](docs/screenshots/flint-workouts.png) |
| Chalk | ![](docs/screenshots/chalk-overview.png) | ![](docs/screenshots/chalk-today.png) | ![](docs/screenshots/chalk-sleep.png) | ![](docs/screenshots/chalk-heart.png) | ![](docs/screenshots/chalk-body.png) | ![](docs/screenshots/chalk-battery.png) | ![](docs/screenshots/chalk-workouts.png) |
| Emery | ![](docs/screenshots/emery-overview.png) | ![](docs/screenshots/emery-today.png) | ![](docs/screenshots/emery-sleep.png) | ![](docs/screenshots/emery-heart.png) | ![](docs/screenshots/emery-body.png) | ![](docs/screenshots/emery-battery.png) | ![](docs/screenshots/emery-workouts.png) |
| Gabbro | ![](docs/screenshots/gabbro-overview.png) | ![](docs/screenshots/gabbro-today.png) | ![](docs/screenshots/gabbro-sleep.png) | ![](docs/screenshots/gabbro-heart.png) | ![](docs/screenshots/gabbro-body.png) | ![](docs/screenshots/gabbro-battery.png) | ![](docs/screenshots/gabbro-workouts.png) |

## Architecture

One PBW with four parts:

1. **C watchapp** (`src/c`) renders the enabled pages, stores the last summary in persistent storage, and sends AppMessages.
2. **Pebble plugin** (`src/plugin/index.js`) owns OAuth tokens, calls the Google Health API, caches results, and publishes the `googlehealth/summary` source and a `refresh` action.
3. **PebbleKit JS** (`src/pkjs/index.js`) subscribes to that source and maps it to AppMessages.
4. **Config page** (`src/config/index.html`) handles connect, disconnect, page order, overview rows, display, heartbeat, gestures, heart device, goals, and stats. It never hosts Google's consent screen; sign-in happens through the plugin OAuth broker in your browser.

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
2. Configure the OAuth consent screen. Add these six scopes:
   - `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
   - `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
   - `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`
   - `https://www.googleapis.com/auth/googlehealth.settings.readonly`
   - `openid`
   - `email`
3. Create an OAuth client of type **Web application** with this redirect URI:
   `https://appstore-api.repebble.com/api/oauth/broker/callback`
4. Register the client secret with the Pebble OAuth connector:

   ```sh
   pebble oauth-connector set --slug google-health
   ```

   The plugin manifest already declares `"oauth": {"google-health": {}}`. The secret never ships in the PBW. In the Developer Dashboard connector settings, set the authorization parameters to `access_type=offline` and `prompt=consent`. Google only issues a refresh token when the request asks for offline access; without these parameters managed sessions expire after about an hour.
5. While the consent screen is in **Testing**, only listed test users can sign in, and broker refresh tokens expire after 7 days. Publish the app to keep refresh tokens valid.

The `settings.readonly` scope is what reads the paired tracker's battery. A user who connected before 1.0.0 must reconnect once to grant it; until then the Battery page shows the reconnect hint.

### Custom OAuth client

If you would rather not use the shared Pebble broker, the app can use your own Google Cloud
OAuth client. Custom mode refreshes tokens directly against Google and has no shared user cap.
It needs a project, one OAuth client, and a refresh token. The full walkthrough, with console
screenshots and troubleshooting, is in [docs/byo-oauth.md](docs/byo-oauth.md); the token helper
is `tools/byo-token.mjs`.

## Watchface complications

Pebble OS watchfaces that support Pebble Plugins can show readings from this app without opening it. The plugin source is `googlehealth/summary`; users pick readings in the Pebble app under Settings -> Plugins -> Complications (up to five). The app asks for the `HealthData` read permission. Visible readings include steps, step goal, active minutes and hours, active-zone minutes, sleep, heart rate, resting heart rate, HRV, SpO2, skin temperature, distance, floors, calories, respiratory rate, weight, VO2 max, exercise-day count, battery level, 7-day workout minutes and count, latest workout type and duration, and the source name. Internal fields such as status, source names, timestamps, units and the hourly heart series stay in shared storage for the watchapp and are not shown in the complications picker. The source refresh interval is 300 s, matching the phone cache TTL; the watchapp can still refresh manually.

## Refresh and offline behaviour

- One summary blob is cached on the phone for 5 minutes, keyed by local date and heart-rate device. There is no per-metric cache.
- Opening the app syncs automatically when stored data is missing or at least 5 minutes old; inside the TTL it uses the cache. Subscribing to the source uses the cache when it is inside the TTL. A manual refresh ignores the cache and always fetches.
- The watch shows stored data immediately on launch and marks it stale after 15 minutes.
- Select (on the Workouts page it opens the session list and inside session detail returns to it; an empty Workouts page refreshes instead; inside the weekly overview it opens the selected day's detail on color watches, then that day's sessions; on Aplite it opens that day's session list directly; inside the overlay it otherwise picks the highlighted row) or a tap (touch on, not in the overlay; bottom quarter of the screen, or anywhere when tap is set to anywhere) requests a fresh summary.
- On failure the watch keeps the last good summary and shows `Offline`, `Reconnect in settings`, or `Error`.
- Missing readings show `--` or `No recent reading`, never `0`.
- A failure in an optional request outside the core five never discards a core reading or marks the summary stale. Active zone minutes and resting heart rate are part of the core summary; turning either off stops its request.
- The phone sends every reading it has, so enabling a metric the watch has never shown appears after the next refresh or from the cached summary.

## Live API check

After obtaining an access token, `GOOGLE_HEALTH_TOKEN=... node tools/spike.mjs` calls the
endpoints and prints only field paths and status codes, so its output is safe to share.

## Tests

```sh
npm test
```

428 unit tests cover the plugin's pure parsing, settings validation and encoding, device filtering, cache keys, overview rows, page order, battery parsing, workout and forecast parsing, the watch blob layout, token-expiry decisions, and sign-in error handling against recorded fixtures. They never call the live API.

## Status

Version 1.3.1 is published on the RePebble store listing (app ID febd31ab5138472c91c3f186). The build is green.

Known limits:

- The Google app is now In production, unverified, for personal use. The 100-user cap and the "unverified app" warning remain, and a public listing still needs OAuth verification plus a CASA security assessment. Refresh tokens no longer expire after seven days.
- Battery needs the settings.readonly scope, so a user who connected before 1.0.0 must reconnect once; until then the Battery page shows a reconnect hint.
- Aplite (classic Pebble) has one 24 KiB code+heap segment. It gets Overview rows, Body page, the session browser with average heart rate, the compact weekly overview (Select opens that day's sessions; no footer hint) and Theme (Auto/Light/Dark); the weekly day-detail screen, other appearance settings, Battery page and heartbeat animation stay compiled out to keep runtime heap.
- Maintainer is awaiting a Pebble Round 2 to test both color and touch functionality on actual hardware. 
