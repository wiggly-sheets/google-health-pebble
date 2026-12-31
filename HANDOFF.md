# Google Health on Pebble — Project Handoff

## 1. Snapshot

Build a Pebble watchapp that shows Google Health data from a Fitbit Air on Pebble watches. Data is not real-time. The watchapp reads a cached summary, refreshes while it is open, and can request a fresh fetch on demand.

Target devices are the modern PebbleOS watches first, with all seven known Pebble platforms supported if the build and plugin path allow it:

| Tier | Platform ID | Device | Display | Input | Health sensor |
|---|---|---|---|---|---|
| Committed | `flint` | Pebble 2 Duo | 144x168, black and white, rectangular | Buttons | No heart-rate sensor |
| Committed | `gabbro` | Pebble Round 2 | 260x260, 64-colour, round | Buttons and touch | No heart-rate sensor |
| Committed | `emery` | Pebble Time 2 | 200x228, 64-colour, rectangular | Buttons and touch | Heart-rate sensor |
| Best effort | `aplite` | Original Pebble / Pebble Steel | 144x168, black and white, rectangular | Buttons | No heart-rate sensor |
| Best effort | `basalt` | Pebble Time / Pebble Time Steel | 144x168, 64-colour, rectangular | Buttons | No heart-rate sensor |
| Best effort | `chalk` | Pebble Time Round | 180x180, 64-colour, round | Buttons | No heart-rate sensor |
| Best effort | `diorite` | Pebble 2 | 144x168, black and white, rectangular | Buttons | Heart-rate sensor (Pebble 2 SE has none) |

The current SDK packages seven platforms (flint, gabbro, emery, diorite, basalt, chalk, aplite); the four older ones no longer receive new firmware.

The watchapp must not depend on the watch having a heart-rate sensor. Fitbit Air is the data source. A watch with its own heart-rate sensor may expose a separate local value, but that is not the primary path and should not be mixed into Google Health data without a clear label.

## 2. Approved Product Decisions

- Support iPhone and Android through the official Pebble mobile app.
- Publish the Pebble plugin to the app store if that is required to use the OAuth broker.
- Ship the modern three platforms as the committed target. Add all seven platforms if the implementation remains maintainable.
- Show this metric set:
  - Steps today.
  - Step goal.
  - Active zone minutes today.
  - Sleep duration for the last sleep.
  - Sleep efficiency for the last sleep.
  - Latest heart rate.
  - Resting heart rate.
  - Last-updated time and a short status.
- Fetch periodically while the watchapp is open. Also fetch on demand from the watch.
- Do not promise background sync when the watchapp is closed. Pebble plugins run only when a source is requested, an action is invoked, or a settings page is open. The plugin does not stay resident.

## 3. Architecture

Use one PBW containing four parts:

1. **C watchapp** — renders the UI, stores the last summary, handles buttons and optional touch, and talks to the phone over AppMessage.
2. **Pebble plugin (phone JavaScript)** — owns Google OAuth, calls the Google Health API, caches results, and exposes one source named `googlehealth/summary`.
3. **PKJS bridge** — runs with the watchapp, subscribes to the plugin source, converts the response into a compact AppMessage, and sends it to the watch.
4. **Configuration page** — shows connection state, starts Google sign-in through the plugin, and explains permissions. It does not host Google's sign-in page directly.

The watchapp and its plugin ship in the same PBW. The watchapp forces its own plugin by passing the app UUID as the `plugin` field. The plugin also remains available to other apps and watchfaces that subscribe to the same source.

### Why this shape

- Pebble plugins are the current supported place for network access, OAuth, and reusable data.
- The C watchapp keeps the UI fast, small, and compatible with all seven display variants.
- PKJS is the only bridge that can receive plugin source data and send AppMessage values to the watchapp.
- Google blocks OAuth inside embedded WebViews, so the configuration page must hand sign-in to the system browser or to the app-store OAuth broker. The plugin path avoids embedding Google's consent page.

### Data flow

1. User opens the watchapp.
2. PKJS subscribes to `googlehealth/summary` with the app's own plugin UUID.
3. The plugin checks secure storage for an access token.
4. If no token exists, the plugin returns `AUTH_REQUIRED`. The watch shows "Reconnect in settings". The user opens the configuration page, taps Connect, and completes Google sign-in through the broker.
5. If a token exists, the plugin checks the cache. A cache hit within its TTL returns immediately. Otherwise the plugin calls the Google Health API.
6. The plugin responds with a data envelope containing one instance and the approved metrics.
7. PKJS maps the envelope to AppMessage keys and sends it to the watch.
8. The watchapp stores the summary in persistent storage and redraws.
9. While the watchapp remains open, PKJS keeps the subscription active and the plugin refreshes at the suggested interval. The watchapp also exposes a manual refresh action.
10. If a refresh fails, the watch keeps the last good summary and shows a stale or error indicator.

### Important lifecycle limits

- A plugin is started fresh for each request. Do not keep important state in module variables. Use `Pebble.secureStorage` for tokens and `localStorage` for non-secret cached values.
- A Pebble plugin is not a background service. It does not poll while the watchapp is closed.
- On iOS, the Pebble phone app can be suspended in the background. Do not rely on JavaScript timers or background XHR while suspended.
- PKJS starts when the watchapp starts and stops when the watchapp exits. Its state must also be persisted if it needs to survive a restart.
- The current plugin API refreshes a subscribed source every `suggestedRefreshIntervalSec` (the documented example is 60 seconds). A later release adds `request.first` for a fast first response followed by slower refresh. Design for the current behavior and treat `request.first` as an optional improvement.

## 4. Repository Layout

```text
google-health-pebble/
  HANDOFF.md
  package.json
  wscript
  src/
    c/
      main.c
      ui.c
      ui.h
      storage.c
      storage.h
      health.c
      health.h
      icons.c
      icons.h
      workouts.c
      workouts.h
      caps.h
    pkjs/
      index.js
    plugin/
      index.js
    config/
      index.html
  resources/
    icons/
      icon.png
      icon-large-144.png
      icon-small-80.png
      logo.svg
  test/
    plugin/  (*.test.cjs)
    c/       (host harnesses: storage-harness.c, health-harness.c, run-storage-tests.cjs, stub/pebble.h)
    fixtures/ (*.json)
  tools/      (byo-token.mjs, spike.mjs)
  docs/       (architecture.md, extending.md, glossary.md, byo-oauth.md, store-listing.md,
               index.html, privacy.html, screenshots/, images/, assets/)
  README.md
```

This is a starting layout, not a hard rule. Keep the C watchapp, PKJS, plugin, and configuration page separated so each can be tested on its own.

## 5. Watchapp Design

### Screens

Use Overview plus five optional pages with wrap-around navigation: Today, Sleep, Heart, Battery, and Workouts. Overview is always the first page; the others can be turned off and ordered. Every watch must work with buttons alone. Touch is an optional shortcut on Round 2 and Time 2.

**Today**

- Steps as the primary number.
- Step goal as a secondary value, with a simple progress indicator.
- Active zone minutes.
- Last-updated time.
- Status line for stale, offline, auth required, or error.

**Sleep**

- Sleep duration as hours and minutes.
- Sleep efficiency as a percentage.
- Optional sleep-stage summary if the API response is reliable and the screen has room.
- The date of the sleep period so a stale value is obvious.

**Heart**

- Latest heart rate with a timestamp.
- Resting heart rate.
- A clear "from Fitbit Air via Google Health" label, not "measured by this watch".
- If the API has no heart-rate value, show "No recent reading" rather than zero.

Page switching: Up and Down move between pages. Select refreshes (on the Workouts page it opens the session list, inside the list it opens session detail and returns from detail to the list, an empty Workouts page refreshes, and on the weekly overview it opens the selected day's detail on color watches, then that day's session list, or goes straight to that day's sessions on Aplite, unless the forecast has no data yet and shows its no-data hint). Back walks back to the previous overlay or exits. On touch devices, a swipe changes page and a tap refreshes (bottom quarter by default, configurable).

### Layout rules

Use bounds-based layout, not compile-time display constants. A flexible app cannot use `PBL_DISPLAY_WIDTH`, `PBL_DISPLAY_HEIGHT`, or `PBL_PLATFORM_<NAME>` to choose a layout. Derive positions and sizes from the root layer or window bounds. `PBL_IF_ROUND_ELSE`, `PBL_IF_COLOR_ELSE`, `PBL_ROUND`, and `PBL_COLOR` remain usable.

- Keep a safe margin from round display edges.
- Use larger type on 200x228 and 260x260 displays.
- Use short labels on 144x168 displays. For example, "AZM" may be necessary, with a legend or a second line explaining it.
- Test every page at 144x168, 180x180, 200x228, and 260x260.
- Do not place critical text in the corners of a round display.
- Preserve contrast on black-and-white displays. Do not rely on colour alone to distinguish states.

### Persistent storage

Store the last good summary and its fetch timestamp in persistent storage. This gives the watch something useful when the phone is unavailable. Store only the compact summary, not raw API responses. Version the stored record so a future schema change can discard old data safely.

## 6. Plugin Design

### Manifest shape

The combined app and plugin `package.json` should follow the current `plugin-test` and `complication-face` examples:

```json
{
  "name": "Google Health",
  "author": "TODO",
  "version": "0.1.0",
  "manifestVersion": 2,
  "targetPlatforms": ["aplite", "basalt", "chalk", "diorite", "emery", "flint", "gabbro"],
  "watchapp": { "watchface": false },
  "enableMultiJS": true,
  "messageKeys": [
    "Steps",
    "StepGoal",
    "ActiveZoneMinutes",
    "SleepMinutes",
    "SleepEfficiency",
    "LatestHeartRate",
    "RestingHeartRate",
    "UpdatedAt",
    "Status",
    "StatusDetail"
  ],
  "configPage": "src/config/index.html",
  "plugin": {
    "uuid": "TODO-APP-UUID",
    "name": "Google Health",
    "description": "Google Health data from Fitbit Air",
    "script": "src/plugin/index.js",
    "sources": [],
    "actions": [],
    "oauth": {
      "google-health": {}
    }
  },
  "usesPermissions": [
    {
      "name": "Internet",
      "parameters": {
        "domains": ["health.googleapis.com", "oauth2.googleapis.com", "openidconnect.googleapis.com"]
      },
      "reason": "Fetch steps, sleep, and heart-rate data from Google Health.",
      "required": true
    }
  ]
}
```

Fill in the real UUID and source/action declarations. The plugin must declare every source and action, including the caller permissions that other apps need. Use manifest version 2 and the current plugin permission model.

### Source contract

Expose one source:

- Category: `googlehealth`
- Item: `summary`
- Properties: the approved metrics
- `supportsMultiple`: false
- `suggestedRefreshIntervalSec`: 300 while the app is open, unless testing shows that a shorter interval is safe for battery and rate limits

Use `numericValue` for numbers and `shortText` for display strings:

```js
{
  steps: {
    numericValue: { value: 8234, unit: "count", min: 0, max: 100000 },
    shortText: { text: "8,234" }
  },
  step_goal: {
    numericValue: { value: 10000, unit: "count", min: 0, max: 100000 },
    shortText: { text: "10,000" }
  },
  active_zone_minutes: {
    numericValue: { value: 42, unit: "min", min: 0, max: 1440 },
    shortText: { text: "42 min" }
  },
  sleep_minutes: {
    numericValue: { value: 412, unit: "min", min: 0, max: 1440 },
    shortText: { text: "6h 52m" }
  },
  sleep_efficiency: {
    numericValue: { value: 91, unit: "percent", min: 0, max: 100 },
    shortText: { text: "91%" }
  },
  latest_heart_rate: {
    numericValue: { value: 68, unit: "bpm", min: 0, max: 300 },
    shortText: { text: "68 bpm" }
  },
  resting_heart_rate: {
    numericValue: { value: 57, unit: "bpm", min: 0, max: 300 },
    shortText: { text: "57 bpm" }
  },
  updated_at: {
    numericValue: { value: 1760000000, unit: "epoch_seconds", min: 0, max: 4102444800 },
    shortText: { text: "14:32" }
  },
  status: {
    shortText: { text: "ok" }
  }
}
```

Use `instanceId` `"current"`. Omit a property when the value is unknown. Do not send zero for a missing heart-rate reading.

The data envelope:

```js
{
  pluginUuid: APP_UUID,
  validUntilMs: Date.now() + 5 * 60 * 1000,
  instances: [
    {
      instanceId: "current",
      properties: {
        // property objects above
      }
    }
  ]
}
```

### Source handler behavior

```js
Pebble.registerSourceHandler(async (request, respond) => {
  const tokens = await loadTokens();
  if (!tokens) {
    respond.error("AUTH_REQUIRED");
    return;
  }

  try {
    const summary = await getSummary(tokens);
    respond.data({
      validUntilMs: Date.now() + 5 * 60 * 1000,
      instances: [{ instanceId: "current", properties: toProperties(summary) }]
    });
  } catch (error) {
    if (error.code === "AUTH_REQUIRED") {
      respond.error("AUTH_REQUIRED");
    } else if (error.code === "RATE_LIMITED") {
      respond.error("RATE_LIMITED");
    } else {
      respond.error("UNKNOWN");
    }
  }
});
```

Handle the documented error codes: `PLUGIN_UNAVAILABLE`, `PERMISSION_DENIED`, `RATE_LIMITED`, `TIMEOUT`, `INVALID_REQUEST`, `UNKNOWN`, `AUTH_REQUIRED`, and `INVALID_ARGS`.

### Actions

Expose one action:

- Action: `refresh`
- Purpose: force a fresh Google Health fetch and invalidate the cache
- Caller permission: the same Internet permission and source access needed to read the summary

After the fetch, call `Pebble.refreshSources([SOURCE])` so subscribers receive the updated data. Return a small result with the status and timestamp.

### Token storage

- Store the access token and broker refresh token in `Pebble.secureStorage`.
- Store the expiry timestamp in `localStorage` or secure storage. Do not put secrets in a plain file.
- Refresh when the token is within 60 seconds of expiry. On a transient refresh failure (network error, timeout, malformed response), keep the stored bundle, report `OFFLINE` while credentials remain, and retry later. Only `REFRESH_REVOKED` (or a 400/401 custom token response) clears the bundle.
- Retry a core API 401 once with a forced refresh before returning `AUTH_REQUIRED`; a revoked grant clears the bundle, while a transient refresh failure reports `OFFLINE`.
- On `REFRESH_REVOKED`, clear both tokens, return `AUTH_REQUIRED`, and show "Reconnect in settings" on the watch.
- Settings reports `Connected` while a refreshable session has any access or refresh credential. Do not label a valid refreshable session as "Sign-in expired" from the access-token expiry alone; an access-only session with no refresh credential still shows "Sign-in expired" after expiry.
- Never log tokens, authorization codes, or full API responses that may contain identifiers.

## 7. PKJS Bridge

PKJS is the only component that can subscribe to the plugin and send AppMessage values to the C watchapp.

Pattern:

```js
const APP_UUID = "TODO-APP-UUID";

function subscribe() {
  Pebble.subscribeToSource({
    category: "googlehealth",
    item: "summary",
    plugin: APP_UUID,
    properties: [
      "steps",
      "step_goal",
      "active_zone_minutes",
      "sleep_minutes",
      "sleep_efficiency",
      "latest_heart_rate",
      "resting_heart_rate",
      "updated_at",
      "status"
    ],
    onData: (envelope) => {
      const instance = envelope.instances && envelope.instances[0];
      if (!instance) return;
      Pebble.sendAppMessage(toAppMessage(instance.properties));
    },
    onError: (error) => {
      Pebble.sendAppMessage({ Status: "error", StatusDetail: String(error.code || error) });
    }
  });
}

Pebble.addEventListener("ready", subscribe);
```

Notes:

- The app UUID must match `package.json`.
- Use `Pebble.enumeratePlugins()` during development to confirm that the plugin is installed and to inspect the source list.
- Do not rely on `Pebble.getVersionCode()`; it is unavailable in the current environment.
- `Pebble.sendAppMessage` keys must be declared in `messageKeys`. Values are strings, integers, booleans, or number arrays.
- The accept timeout is 5 seconds and the acknowledgement timeout is 10 seconds. Keep messages small.
- If the app sends a message before the watch is ready, queue or retry instead of dropping the update.

### AppMessage schema

Use short keys and integer values where possible. Strings are acceptable for the status line. A compact first version:

| Key | Type | Meaning |
|---|---|---|
| `Steps` | int | Steps today |
| `StepGoal` | int | Daily step goal |
| `ActiveZoneMinutes` | int | Active zone minutes today |
| `SleepMinutes` | int | Minutes asleep in the last sleep |
| `SleepEfficiency` | int | Sleep efficiency percentage |
| `LatestHeartRate` | int | Latest heart rate in bpm, or -1 when unavailable |
| `RestingHeartRate` | int | Resting heart rate in bpm, or -1 when unavailable |
| `UpdatedAt` | int | Epoch seconds of the last successful fetch |
| `Status` | string | `ok`, `stale`, `auth`, `offline`, or `error` |
| `StatusDetail` | string | Short human-readable detail |

Use -1 for missing numeric values so zero remains a valid measurement. The watchapp must treat -1 as "not available", not as a reading.

## 8. Google Cloud and OAuth Setup

### Google Cloud project

1. Create a Google Cloud project.
2. Enable the Google Health API.
3. Configure the OAuth consent screen.
4. Add the four read-only scopes:
   - `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
   - `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
   - `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`
   - `https://www.googleapis.com/auth/googlehealth.settings.readonly`
5. Create an OAuth client of type **Web server**.
6. Set the authorized redirect URI to the app-store broker callback:
   `https://appstore-api.repebble.com/api/oauth/broker/callback`
7. Add test users while the app is in Testing.
8. Move the app to In production when ready. Testing-mode refresh tokens expire after seven days, which would force weekly reconnection.

The client secret belongs in the Pebble app-store OAuth connector configuration, not in the PBW.

### App-store OAuth connector

Declare the connector in the plugin manifest:

```json
"oauth": {
  "google-health": {}
}
```

Register the provider with the Pebble tooling:

```text
pebble oauth-connector set --slug google-health
```

Provide the Google authorization URL, token URL, scopes, client ID, and client secret when prompted. The app store stores the secret and performs the token exchange.

The plugin then uses:

```js
const tokens = await Pebble.oauth.authorize("google-health");
// tokens.access_token
// tokens.broker_refresh, when the provider issues a refresh token
// tokens.expires_in
```

Refresh:

```js
const refreshed = await Pebble.oauth.refresh("google-health", brokerRefresh);
```

The documented broker callback is `https://appstore-api.repebble.com/api/oauth/broker/callback`. Confirm the exact connector setup against the current Pebble documentation before publishing; this area is new and may change.

### OAuth constraints

- Google blocks OAuth in embedded WebViews with `403 disallowed_useragent`. Do not load Google's consent page inside the Pebble configuration WebView.
- The configuration page should call the plugin's `connect` action, which starts `Pebble.oauth.authorize`. The broker opens the system browser.
- A manual authorization-code copy flow is possible but poor UX and should be a development fallback only.
- The device authorization grant exists for limited-input devices, but it is not confirmed to allow restricted Google Health scopes. Treat it as unverified.

## 9. Google Health API Contract

Base URL: `https://health.googleapis.com`

All requests use a bearer token and `Accept: application/json`.

### Steps

Daily total via civil-time rollup:

```http
POST /v4/users/me/dataTypes/steps/dataPoints:dailyRollUp
Authorization: Bearer ACCESS_TOKEN
Content-Type: application/json

{
  "range": {
    "start": { "date": { "year": 2026, "month": 12, "day": 8 } },
    "end": { "date": { "year": 2026, "month": 12, "day": 9 } }
  },
  "windowSizeDays": 1,
  "pageSize": 1
}
```

Read `rollupDataPoints[0].steps.countSum`. Values are int64 serialized as strings.

For a step goal, the API does not provide a user goal in the metric endpoints described here. Store a configurable goal in plugin settings, defaulting to 10,000, or read a goal from another Google Health endpoint only after confirming that such an endpoint exists. Do not present a hard-coded goal as the user's actual Google goal.

### Active zone minutes

Use the same daily rollup shape with data type `active-zone-minutes`. Read the active-zone rollup fields:

- `sumInFatBurnHeartZone`
- `sumInCardioHeartZone`
- `sumInPeakHeartZone`

Sum the three for a single total, or display the breakdown if the screen has room.

### Sleep

Sleep requires the reconcile endpoint rather than the list endpoint. A typical request:

```http
GET /v4/users/me/dataTypes/sleep/dataPoints:reconcile?filter=sleep.interval.civil_end_time >= "2026-12-01" AND sleep.interval.civil_end_time < "2026-12-09"&pageSize=25
Authorization: Bearer ACCESS_TOKEN
Accept: application/json
```

Read the most recent sleep data point and its `sleep.summary` object. The summary includes:

- `minutesInSleepPeriod`
- `minutesAsleep`
- `minutesAwake`
- `stagesSummary`
- efficiency fields, when present

Calculate efficiency as `minutesAsleep / minutesInSleepPeriod * 100` and round to an integer. If the API supplies a different efficiency value, prefer the API value and document the choice.

### Heart rate

Latest sample:

```http
GET /v4/users/me/dataTypes/heart-rate/dataPoints?filter=heart_rate.sample_time.physical_time >= "2026-12-08T00:00:00Z"&pageSize=1
Authorization: Bearer ACCESS_TOKEN
Accept: application/json
```

Read `heartRate.sampleTime.physicalTime` and `heartRate.beatsPerMinute`. Values are int64 serialized as strings.

### Resting heart rate

Daily resting heart rate:

```http
GET /v4/users/me/dataTypes/daily-resting-heart-rate/dataPoints?filter=daily-resting-heart-rate.date >= "2026-12-01"&pageSize=7
Authorization: Bearer ACCESS_TOKEN
Accept: application/json
```

Read the most recent date and `beatsPerMinute`.

### API details to preserve

- List page size defaults to 1440 and maxes at 10,000. Sleep and exercise default and max at 25.
- Daily rollup page size defaults to 90 and maxes at 90. For `calories-in-heart-rate-zone`, `heart-rate`, `active-minutes`, and `total-calories`, the default and maximum page size is 14.
- Daily rollup range maxes at 14 days for those same four data types and at 90 days for all other data types.
- Data points are returned descending by interval start.
- `dataSourceFamily` can select `all-sources`, `google-wearables`, `google-sources`, or `self-sources`. Sleep does not support this on the list endpoint; use reconcile.
- Filters use AIP-160 syntax. Quote timestamps and dates correctly.
- 64-bit integers are strings in JSON. Parse them deliberately and guard against values outside JavaScript's safe integer range.
- The API may return empty results for a metric even when the Fitbit Air has data. Treat empty as "no reading", not as zero.

### CORS

The Google token endpoint and Health API reflect the request origin in CORS headers. Direct browser/PKJS requests are technically possible. Prefer the app-store broker for token exchange so the client secret never ships in the PBW.

## 10. Refresh, Cache, and Offline Behavior

Use two cache layers:

1. **Phone plugin cache** — short-lived, keyed by local date and heart device. Default TTL is five minutes. A manual refresh bypasses the TTL.
2. **Watch persistent cache** — last good summary, with its fetch timestamp. This is what the watch shows when the phone is unreachable or the plugin is not ready.

Behavior:

- On watchapp open, render the stored summary immediately, marked stale if older than 15 minutes.
- Subscribe to the plugin. When fresh data arrives, replace the summary and clear the stale marker.
- While the app stays open, accept periodic updates from the subscription.
- On Select (Workouts page/detail/forecast routing aside), invoke the `refresh` action, show a small spinner or "Updating" label, and keep the old data visible until the new response arrives.
- If the watchapp has never received data, show an empty state with "Open settings to connect".
- If the plugin returns `AUTH_REQUIRED`, show "Reconnect in settings" and do not retry in a tight loop.
- If the network is offline, keep the last summary and show "Offline" with the last-updated time.
- If the API returns partial data, render the metrics that exist and mark missing metrics as unavailable.

Do not store raw Google API responses on the watch. Keep the watch record small and stable.

## 11. Configuration Page

The configuration page is a normal HTML page loaded in the Pebble app's WebView. It must not host Google's consent page.

Contents:

- Connection state: connected, not connected, or error.
- Connect button. Sends a `connect` message to the plugin, which starts the broker authorization.
- Disconnect button. Clears tokens in secure storage and refreshes sources.
- Step goal input. Defaults to 10,000 and is stored in plugin settings.
- Short explanation of which Google scopes are requested and why.
- Link to a privacy note. State that data is fetched from Google Health and cached on the phone and watch.
- Build/version and a short diagnostic line for support.

Message routing:

- Configuration page to plugin: `Pebble.sendMessage("plugin", { type: "connect" })`.
- Configuration page to PKJS: `Pebble.sendMessage("pkjs", { type: "status" })`.
- Plugin to configuration page: use the plugin config handler and the documented message path. Confirm the exact callback shape in the current SDK before relying on it.

The page should work at phone widths and not depend on a system browser. Avoid external scripts and styles so it loads reliably inside the WebView.

## 12. Build and Tooling

Use the current PebbleOS SDK and the standard Pebble build tooling. The project should build with:

```bash
pebble build
pebble install --emulator flint
pebble install --emulator gabbro
pebble install --emulator emery
```

For the older platforms, install only after confirming that the current SDK still packages them. If the SDK refuses a platform that is listed in `targetPlatforms`, remove it from the committed build and document the limitation rather than shipping a broken binary.

The wscript must:

- Iterate over `ctx.env.TARGET_PLATFORMS`.
- Load each platform environment.
- Build the C sources into an app ELF for each platform.
- Bundle the watch binaries with PKJS and the plugin.

Follow the combined `plugin-test` wscript pattern. A plugin-only PBW uses `pbl_bundle(binaries=[])`; this project needs both watch binaries and plugin JavaScript, so use the combined form.

Flexible app notes:

- Set `"flexible": true` only if the build system supports the combined plugin layout with it. Otherwise list the target platforms explicitly.
- Flexible binaries cannot use display-size macros or platform-name macros for layout. Derive everything from bounds.
- `platform_has_feature(PlatformFeatureHealth)` is the runtime check for health features in flexible apps. Do not assume a watch has a heart-rate sensor.
- `pebble doctor` should be part of the pre-submit check for layout and platform fit.

## 13. Milestones and Gates

### Milestone 0 — Google Health access spike

Status: complete. Real Fitbit Air data returned for all approved metrics (steps, active zone minutes, sleep, heart rate, resting heart rate); exact field paths and units recorded in tools/spike.mjs and docs/architecture.md.

Goal: prove that a Google Cloud project can read the approved metrics for the Fitbit Air account.

- Create the project and OAuth client.
- Complete consent with the four scopes, including `googlehealth.settings.readonly`.
- Fetch steps, sleep, heart rate, and resting heart rate with curl.
- Save sanitized fixtures.
- Confirm the exact JSON field paths and units.

Gate: all approved metrics return real data, or the missing metrics are documented with a fallback.

### Milestone 1 — OAuth broker spike

Status: complete on iPhone. The connector `google-health` is live; the broker's redirect URI moved to `https://appstore-api.repebble.com/api/oauth/broker/callback` with the RePebble migration, and that URI is registered on the Google OAuth client. Live tests confirmed manual refresh, automatic refresh on reopen, Disconnect, and reconnect. Android still untested.

Goal: prove that the Pebble app-store broker can complete Google sign-in and refresh a token.

- Publish a minimal plugin with the Google connector.
- Confirm the redirect URI is accepted.
- Complete sign-in on iPhone and Android.
- Confirm access token, broker refresh token, and refresh behavior.
- Confirm what happens when the user revokes access.

Gate: sign-in and refresh work on both phone platforms. If the broker cannot support Google Health scopes, stop and choose a fallback before building the full app.

### Milestone 2 — Watchapp skeleton

Status: complete for code and emulators. Steps and status render on flint, gabbro, and emery.

Goal: one metric end to end.

- Build the flexible C watchapp.
- Subscribe to the plugin from PKJS.
- Send steps over AppMessage.
- Render steps and a status line.
- Test on flint, gabbro, and emery emulators.

Gate: steps appear on all three committed platforms with correct layout.

### Milestone 3 — Full metric set and states

Status: complete in code and emulator-verified on seven platforms; live error states remain to be exercised against a signed-in account.

- Add sleep, active zone minutes, heart rate, and resting heart rate.
- Add the three pages and navigation.
- Add persistent cache and stale/offline/auth states.
- Add the manual refresh action.
- Add the configuration page and step-goal setting.

Gate: all approved metrics render correctly, and every error state is reachable in a test build.

### Milestone 3.5 — Complications and watchface source

Status: 1.2.7 cleaned the source for watchface complications. Sign-in works; on-phone verification of the permission prompt and upstream demo remains.

Goal: let a plugin-aware watchface show the readings a user picks, without opening this app.

- 1.2.7: expose a compact 34-property source (`name`, steps, activity, sleep, heart, body, battery level, exercise-day count, 7-day workout minutes/count, latest workout type/minutes) while keeping status, timestamps, source and device names, units, the exercise-day bitmask and hourly heart series in shared storage for the watchapp.
- 1.2.7: declare a plugin-defined `HealthData` read permission and require it for `googlehealth/summary` and the `refresh` action; the app declares it as required.
- Test against the upstream `complication-face` demo on a phone with a signed-in account.
- Confirm a reading still updates while our watchapp is closed, and that values refresh on the plugin refresh interval.

Gate: a stock complication face shows at least steps and latest heart rate without our watchapp running. A first-time user still needs one sign-in through our settings page; document that `AUTH_REQUIRED` until then.

### Milestone 4 — Hardware and battery

Status: not started.

- Install on real Pebble 2 Duo, Round 2, and Time 2 if available.
- Check readability outdoors and on the black-and-white display.
- Measure battery impact of the open-app refresh interval.
- Confirm touch behavior on Round 2 and Time 2 and button-only behavior on Pebble 2 Duo.
- Test phone offline, phone locked, watch out of range, and expired token.

Gate: no crashes, no runaway battery drain, and all controls usable without touch.

### Milestone 5 — Legacy platforms and release

Status: 1.4.1 is published on the RePebble store listing (app ID febd31ab5138472c91c3f186), recovered under zebulonmikula@gmail.com after the local login and mapping were wiped by pebble wipe --everything during development. The listing already has 1.0.0, 1.1.0, 1.1.1, 1.1.2, 1.1.3 and 1.2.0 releases; 1.1.1 went live 2026-12-13; 1.1.2 went live 2026-12-21 with an Extra large text size option (one basalt screenshot rejected for wrong dimensions, 148x172 vs 144x168; other six platforms uploaded); 1.1.3 went live 2026-12-27 with hardened Google Health token refresh and session status; 1.2.0 went live 2026-12-28 with Huge text size, per-page main stats, style presets, MIP-aware themes, high contrast, the Floors icon, full per-page store screenshots, and flint/Aplite fixes; 1.2.1 went live 2026-12-28 with specific managed sign-in errors, prior-state preservation on failed connect, sign-in timeouts under the Pebble app's config limit, and the live connector requesting offline access with openid/email scopes; 1.2.2 went live 2026-12-28 fixing sign-in in the timerless plugin engine (setTimeout is blocked, so the authorize wait failed immediately with AUTHORIZE_FAILED); 1.2.3 went live 2026-12-28 with Google error-body parsing for scope, API and account-link failures, host-aligned timeouts, default token TTL when expires_in is absent, legacy partial-bundle recovery, and custom-connect failure handling that keeps the prior connection mode and state; 1.2.4 went live 2026-12-28 with reviewer hardening: locked/CAS token writes and dead-epoch cleanup, timerless lock retries and fresh-token fallback, safer connect restore and deadlines, sticky config timeout clearing, scope-specific fatal errors, blocked-permission propagation, and tighter request budgets; 1.2.5 went live 2026-12-28 fixing the weekly forecast on watches whose exercise fetch fails (forecast rows still save to the watch blob while cached sessions are preserved) and showing a no-data hint instead of a silent long-Select no-op; 1.2.6 went live 2026-12-28 removing the phone settings workout list while keeping the watch Workouts page and session list; 1.2.7 went live 2026-12-28 cleaning the watchface complication source (visible readings only, hidden internal payload for the watch, compact labels, workout/day-count/name readings, and the plugin-defined HealthData read permission); 1.2.8 went live 2026-12-28 with a cleaner weekly overview (aligned day/steps/min/HR columns, selected-row card, responsive round/small layouts) and per-day detail on color watches (steps, active minutes, average heart rate, workout count/time, distance, calories, and drill-down to that day's sessions); Aplite keeps the compact aligned week list and opens a day's sessions directly because the day-detail screen does not fit its 24 KiB segment; 1.2.9 went live 2026-12-28 adding average heart rate to Aplite session detail and enabling Theme (Auto/Light/Dark) on Aplite, dropping the compact week footer hint on Aplite to stay within runtime heap; 1.2.10 went live 2026-12-29 with Huge text secondary metric rows on Today, Sleep, and Heart, hours+minutes active and workout times, Flint Huge stack fixes, and responsive workout overlay fixes; 1.2.11 went live 2026-12-29 removing the Workouts activity dots and rebalancing the page spacing to use screen height better; 1.3.0 went live 2026-12-29 adding the expanded optional Overview rows (up to ten on non-Aplite watches, with Aplite keeping the original six), auto-sync on app open, full-day heart backfill across up to ten pages, the Sleep Awake duplicate fix, skin temperature delta as a Sleep main reading, clearer active/calorie/oxygen labels, the redrawn moon icon, and adversarial-review hardening (settings dependency and row pruning, platform-aware status normalisation, connect-attempt generation guards, heart pagination budget cutoffs, stale workout day-offset rebasing, neutral settings-race responses, failed-connect rollback cleanup, strict custom credential reads, and Awake/legend and stale headline fixes); 1.3.1 went live 2026-12-29 adding weekly active days to the Workouts page on every watch including Classic Pebble, giving Today's zone minutes a clear Zone label with its unit, refreshing the release copy and store screenshots for the expanded Overview and auto-sync behavior, and re-uploading the full 41-screenshot set. 1.4.0 went live 2026-12-29 adding the Body page with weight and VO2 max on every watch including Classic Pebble, splitting Heart (resting heart rate and HRV) from Body in settings, clarifying Today grid units for calories, zone minutes, and hours, gating the Workouts active-days line on the Exercise days checkbox for non-Classic-Pebble watches (Classic Pebble always shows it), and re-uploading the full 48-screenshot set; 1.4.1 went live 2026-12-30 warning immediately when a managed sign-in has no refresh token and showing Google OAuth error codes in custom credential failures. Recovery facts: the app UUID is 35824d8f-34cc-4aec-baba-dbda9c043abc, and the oauth_firebase folder under ~/Library/Application Support/Pebble SDK/ holds the login token plus the uuids mapping (app UUID to store app ID) — back that folder up privately, never commit it, and never run pebble wipe --everything. 1.1.0 adds last-7-day workout history in settings, with workout type, duration, distance, calories, steps, average heart rate, pace, heart-rate zones, splits, and notes, grouped by day, plus a Workouts watch page, a session list and detail browser, and a seven-day forecast on hold Select. The app has seven pages with Overview fixed first and Today, Sleep, Heart, Body, Battery, and Workouts individually toggleable and reorderable, configurable Overview rows, a heartbeat animation toggle, the Heart BPM figure and its unit on one line, a unit audit across every page, and stock-style sliding page changes. Storage was at version 17 in 1.1.3; 1.2.0 uses version 18, adding page_stats for per-page main stats, Huge text size, style presets, MIP-aware themes, and high contrast; 1.3.0 uses version 19 with the expanded Overview catalogue, ten stored Overview rows on non-Aplite watches, and the Sleep skin-temp delta choice. Version 19 discards old watch summaries, so each watch resyncs once after updating; 1.3.1 keeps version 19; 1.4.0 uses version 20 with the Body page and seven-letter page order, which discards version 19 summaries once so each watch resyncs after updating. The workout records are in their own key. Aplite ships the Workouts and Body pages with the session browser including average heart rate, compact weekly forecast and day session list (the weekly day-detail screen is compiled out), and Theme (Auto/Light/Dark); the Battery page, heartbeat animation and other appearance settings are compiled out there. The app is renamed Pebble Health Connect, has a linked-profile check and in-app disclosure, and supports a custom Google OAuth client with a token helper and guide. The public homepage and privacy policy are live at https://wiggly-sheets.github.io/google-health-pebble/ with the same URLs in Google Cloud branding. The Google app is In production (unverified personal use): the 100-user cap and unverified warning remain, but weekly refresh-token expiry is gone.

- Add aplite, basalt, chalk, and diorite only if the build and plugin path work.
- Run layout checks at 144x168 and 180x180.
- Confirm the app-store listing, screenshots, privacy text, and support contact.
- Publish the PBW and the plugin.

Gate: all shipped platforms install and render. Unsupported platforms are documented, not silently broken.

## 14. Testing

### Plugin unit tests

Test pure functions with fixtures:

- Steps rollup parsing, including int64 strings.
- Active zone minute summation.
- Sleep efficiency calculation and missing-field handling.
- Heart-rate and resting heart-rate parsing.
- Token expiry and refresh decision.
- Cache hit, cache miss, and forced refresh.
- Error mapping to `AUTH_REQUIRED`, `RATE_LIMITED`, and `UNKNOWN`.

Do not call the live Google API in unit tests. Use recorded, sanitized fixtures.

### Integration checks

- Real Google account with a Fitbit Air.
- Second Google account: Disconnect in the app clears the plugin token bundles and cached account readings; the browser Google session remains. Connect then silently signs back in as the first account: with one browser session and consent already granted, the broker flow redirects instantly without showing an account picker. To test the second account, first sign out of all Google accounts in the default browser (accounts.google.com → Sign out), or revoke the app's grant at myaccount.google.com/permissions. Then Connect stops at the sign-in screen; enter the second account's email and password there. Verify the watch then shows the second account's data, and Disconnect clears it. If Connect fails saying no Google Health account exists for that sign-in, create and link one first: open the Google Health app (formerly Fitbit), sign in with that Google account, finish setup, then Connect again.  The watch shows Reconnect in settings until that connect succeeds. Settings also names the signed-in account under Connected when the grant includes the email scope; an existing sign-in shows it after the next Disconnect + Connect.
- iPhone and Android.
- Token refresh after expiry.
- Revoked access.
- No network.
- Empty metric responses.
- Very large step counts and missing heart-rate samples.

### Android emulator test (no physical Android device)

Pairing a phone to an emulator watch is not the `pebble install --emulator flint` flow: that emulator is attached to the host `pebble` tool and cannot be used from a phone app. Per the official testing-with-the-mobile-app guide, the phone route needs PebbleOS built from source (`qemu_flint`, `qemu_gabbro`, or `qemu_emery`, TCP 12344 on the host), with the port forwarded from the phone emulator (`adb reverse`) and an `ADD_QEMU_WATCH` broadcast sent to the app's debug QEMU setup receiver.

That receiver exists in debug builds, so a stock Play Store build may need a debug variant — confirm before starting. Use BlueStacks or an Android Studio AVD sized for this. The watchapp and plugin code contain no iOS/Android branches; every phone-side call uses cross-platform PebbleKit APIs, so this test exercises the Pebble Android app's WebView, browser handoff, and plugin runtime rather than app code paths.

Run in order:

- [ ] Preflight: confirm the app build under test actually exposes the debug QEMU setup receiver (a stock Play Store build may lack it) before starting.
- [ ] Config page opens in the Android WebView and renders without layout breakage (header, Connect button, page list, appearance and overview-row controls).
- [ ] Connect opens the broker sign-in in the system browser, not a WebView.
- [ ] Google sign-in and consent complete; the return path lands back in the Pebble app with a connected status.
- [ ] A manual refresh fetches live Google Health data and the watch emulator shows values on Overview.
- [ ] Changing a setting in the config page (step goal, page order, a page toggle) round-trips: save, watch update, reopen config shows the saved values.
- [ ] Aplite config behavior cannot be reached this way: the QEMU boards are flint/gabbro/emery only, so the config page always sees a non-Aplite platform. Aplite control hiding (no Battery page row, Theme shown, other appearance hidden, overview rows present) is covered by config-static tests at source level and needs an Aplite watch to see live.
- [ ] Disconnect clears the connected status and the watch shows the disconnected state; reconnect works.
- [ ] Token refresh after expiry: advance the Android emulator clock past the stored token's expiry (`expiresAt`), then refresh and confirm recovery without re-sign-in. Cutting networking mid-refresh tests failure handling, not expiry.
- [ ] Settings stays Connected after access-token expiry (set stored `expiresAt` into the past), refreshes the session, and keeps showing Connected.

Not covered by an emulator, needs a real Android phone: BLE pairing reliability and the Android 12+ nearby-devices permission prompt, background execution limits and battery-optimization behavior (OEM battery savers killing plugin fetches), and real-watch rendering. A used Pixel-class phone is the fallback if emulator pairing fails.

Record the emulator used (BlueStacks build or AVD API level, Pebble app version) and the date next to the Milestone 1 status line when this passes.

### Watch tests

- All pages at every supported resolution.
- Button navigation on every platform.
- Touch navigation on Round 2 and Time 2.
- App restart with a stored summary.
- App restart with no stored summary.
- Phone disconnected.
- Plugin missing or disabled.
- AppMessage accept and acknowledgement timeouts.

## 15. Risks and Unknowns

**Restricted-scope verification.** Google Health scopes are restricted. An unverified app is limited to a small test-user audience. Public distribution may require verification and a security assessment. A community report describes personal-use projects being blocked by restricted-scope prompts even with an External app in Production. Resolve this in Milestone 0, not after building the UI.

**App-store broker dependency.** The broker is the cleanest way to keep the client secret out of the PBW, but it requires publishing the plugin and registering the connector. Confirm that Google accepts the broker redirect URI and that the broker requests offline access correctly.

**Refresh-token lifetime.** Testing-mode Google OAuth refresh tokens expire after seven days. The app must be in Production for a usable refresh experience, even if it remains unverified.

**No background sync.** The watchapp only refreshes while open or when the user asks. The product copy must not imply continuous syncing.

**Data lag.** Fitbit Air data reaches Google Health through Google's cloud. The latest sample may be minutes old. Show the timestamp and do not present the data as real-time.

**iOS suspension.** The Pebble app may be suspended in the background. Timers and background requests are unreliable. The design must work from a cold start and from cached data.

**Plugin lifecycle.** The plugin is restarted for each request. Persistent state belongs in secure storage or localStorage. Do not assume module state survives.

**Legacy platform support.** The current SDK packages flint, gabbro, emery, diorite, basalt, chalk and aplite. Older platforms may build but are not guaranteed. Plugin support on legacy watches is unverified. Treat all seven as best effort until tested.

**OAuth in WebView.** Google blocks embedded WebViews. Any design that opens Google's consent page inside the Pebble configuration page will fail.

**API field drift.** The Google Health API is new. Field names, rollup behavior, and scope requirements may change. Keep the API layer isolated and fixture-tested.

**Rate limits.** A five-minute refresh while the app is open is likely safe, but confirm against Google quotas. A manual refresh must not create a tight retry loop.

## 16. Open Questions

- Does the app-store broker support Google's restricted Health scopes for this use case?
- Does Google accept the Pebble broker redirect URI for a Web Server OAuth client?
- Does the broker request offline access and return a refresh token for Google?
- Which Google Health endpoint, if any, exposes the user's step goal?
- How fresh is Fitbit Air data in Google Health in practice?
- Does the plugin system work on the four legacy platforms, or only the modern three?
- What is the real battery cost of a five-minute refresh while the watchapp is open?
- Should the app show a sleep-stage breakdown, or keep sleep to duration and efficiency in v1?
- Does the user want a configurable step goal in the config page, or a fixed default?

## 17. Acceptance Criteria

The project is ready for a first release when:

- A user can install the PBW on at least flint, gabbro, and emery.
- The configuration page can connect and disconnect a Google account.
- The watch shows steps, step goal, active zone minutes, sleep duration, sleep efficiency, latest heart rate, and resting heart rate.
- Each value has a last-updated timestamp and a clear status.
- The watch keeps the last good summary after an app restart.
- The watch shows a useful message when the phone is offline, the token is expired, or the plugin is missing.
- Manual refresh works from the watch.
- The app does not crash on a missing metric or an empty API response.
- The app respects Google scopes and stores tokens only in secure storage.
- The app-store listing and privacy text explain that data comes from Google Health and is cached on the phone and watch.
- Layout passes `pebble doctor` for the shipped platforms.

## 18. References

- PebbleOS: https://github.com/coredevices/pebbleos
- Pebble developer documentation: https://developer.repebble.com
- Plugin guide: https://developer.repebble.com/guides/plugins/preview/
- PebbleKit JS communication: https://developer.repebble.com/guides/communication/using-pebblekit-js/
- Flexible apps: https://developer.repebble.com/docs/sdk/flexible_apps/
- Pebble mobile app: https://github.com/coredevices/mobileapp
- Pebble plugins examples: https://github.com/coredevices/pebble-plugins
- Google Health API: https://developers.google.com/health
- Google Health API setup: https://developers.google.com/health/setup
- Google Health API discovery document: https://health.googleapis.com/$discovery/rest?version=v4
- Google OAuth 2.0 for web server apps: https://developers.google.com/identity/protocols/oauth2/web-server
- Prior art, Fitbit Air data reader: https://github.com/AyushSagar16/fitbit-air
- Prior art, health data in Pebble Alloy: https://cr0ybot.com/2026/05/reading-health-data-in-pebble-alloy/

## 19. First Actions

1. Create the Google Cloud project and confirm the four scopes against a real Fitbit Air account.
2. Record sanitized fixtures for steps, active zone minutes, sleep, heart rate, and resting heart rate.
3. Build a plugin-only spike with the Google OAuth connector. Do not build the watch UI yet.
4. If the broker passes, scaffold the combined watchapp and plugin project from the `plugin-test` template.
5. Implement the steps path end to end, then add the remaining metrics and states.
