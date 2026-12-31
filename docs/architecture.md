# Architecture

One PBW holds a C watchapp and its JavaScript. A separate phone plugin, same UUID, does all
network work. This page is the system view: what runs where, how a reading reaches the screen,
and which platform constraints shaped the code.

## Four parts

| Part | File | Runs on |
| --- | --- | --- |
| C watchapp | `src/c/main.c`, `ui.c`, `health.c`, `storage.c`, `workouts.c`, `icons.c` | The watch |
| PKJS bridge | `src/pkjs/index.js` | PebbleKit JS, inside the Pebble phone app, with the watchapp |
| Phone plugin | `src/plugin/index.js` | Plugin sandbox in the Pebble phone app, started per request |
| Config page | `src/config/index.html` | Settings WebView in the Pebble phone app |

The watchapp never talks to Google. It draws a stored summary and exchanges AppMessages with
PKJS. It draws Overview first, then the enabled pages from Today, Sleep, Heart, Body, Battery and Workouts,
in the order stored in `Summary.page_order`. One canvas layer is restamped for the shown page; a page change slides a transient second layer over it on every model except Aplite (on Aplite, and before the first data arrives on any model, the change falls back to drawing the new page immediately). PKJS owns no network code and no tokens. The plugin owns OAuth, the
Google Health calls and the phone cache. The config page sends config messages to the
plugin and status or cache-clear messages to PKJS.

PKJS and the plugin share one app UUID, `35824d8f-34cc-4aec-baba-dbda9c043abc`. PKJS passes
it as the `plugin` field so the watchapp forces its own plugin rather than another plugin that
happens to publish the same source.

## Data flow

1. `main()` runs `health_init()`, `health_open_messages()`, then `ui_init()`, subscribes a minute tick in `ui.c`, and calls
   `health_request()`.
2. `health_init()` resets the summary, loads the stored record, and registers the inbox,
   inbox-dropped and outbox-failed handlers; `health_open_messages()` then opens AppMessage (1024-byte inbox,
   128-byte outbox; 256/32 on Aplite) before the window is created.
3. `health_request()` sends `{Refresh: 1}` when the stored summary is missing or at least
   five minutes old, and otherwise sends `{Request: 1}`. Opening the app therefore syncs by
   itself once stale, while a quick reopen still replays the phone's cached copy.
4. PKJS on `ready` sends its last payload and subscribes to source `googlehealth/summary` for
   the app's own plugin UUID, listing every property it wants.
5. `Request` does not reach the plugin. PKJS answers from its own cached payload
   (`gh.lastAppMessage`) plus the current settings, so a watch restart is cheap.
6. A subscription request reaches the plugin's source handler. The handler gets a token, checks
   the phone cache, and either answers from it or calls Google Health.
7. The plugin answers with an envelope (below). PKJS maps properties to AppMessage keys, adds
   the settings keys, and sends.
8. `inbox_received()` validates each value and applies it; a summary change calls
   `storage_save()` (a blob-only message skips the summary save; a message carrying no touched field saves nothing, but Source/PageOrder/Flags-only messages still save, and replaying identical readings still saves), then `ui_redraw()`. Out-of-range numbers are dropped,
   so the stored value survives a bad message.

While the watchapp runs, the subscription also refreshes at
`suggestedRefreshIntervalSec` (300 s in `package.json`), matching `CACHE_TTL_MS`. Fresh data
runs the same PKJS to watch path.

The heart-series request asks for today from local midnight with the maximum list page size
(10,000) and follows `nextPageToken` across up to ten pages, so dense heart samples still fill
the early hours of the chart.

The plugin source schema in `package.json` lists only face-friendly complication readings.
`buildProperties()` still builds the full internal record; `sourceVisible()` stores that full
record in shared `localStorage` under `gh.watchInternal` and returns only declared properties in
the plugin envelope. PKJS merges the hidden record with the visible envelope before mapping
AppMessage keys, so the watch keeps status, timestamps, source names, units, the exercise-day
bitmask and the hourly heart series without exposing them in the complication picker. Clearing
account state removes `gh.watchInternal`. The plugin defines a read permission named
`HealthData`; `googlehealth/summary` and the `refresh` action require it, and the app declares
it as a required permission. Hidden internal fields are not available to watchfaces.

### Manual refresh

Select outside the Workouts overlay (the Workouts page opens the session list, session detail returns to the list, an empty Workouts page refreshes, the weekly overview opens the selected day's detail on color watches and that day's sessions from there, or opens that day's sessions directly on Aplite, and inside the overlay Select otherwise picks the highlighted row), or a tap when touch is on and enabled (never inside the overlay, and only in the bottom quarter unless tap is set to anywhere), calls `health_refresh()`: it sets the updating
flag, sends `{Refresh: 1}`, and redraws. PKJS `refresh()` invokes the plugin action
`refresh` and ignores repeat presses while one is pending. The action handler always fetches (a manual refresh ignores the cache); it writes through `cacheWriteUnlessNewer()` (a partial fetch is stored with its stale flag; on a revision mismatch or a newer stored entry it answers from the stored cache instead), and calls
`Pebble.refreshSources([SOURCE])` so subscribers get the new readings immediately. The watch
shows "Updating" until a message arrives; the flag expires on its own after 30 seconds.

A refresh failure sends the last good numbers again with a status, so the watch keeps showing
them.

### Custom OAuth client

`gh.settings.connection` is `managed` (the Pebble broker) or `custom`. A custom bundle
also stores the user's OAuth client ID, client secret and refresh token in the same
`secureStorage` key. `ensureAccessToken()` then refreshes directly against
`https://oauth2.googleapis.com/token` instead of calling `Pebble.oauth.refresh()`, so no
broker is involved. The manifest therefore declares `health.googleapis.com`,
`oauth2.googleapis.com`, and `openidconnect.googleapis.com` (the userinfo lookup that
names the connected account in settings). `connectCustom` first exchanges the refresh token, then runs the
same `/v4/users/me/identity` check as managed connect; it refuses to switch while another
account is connected. See `docs/byo-oauth.md`.

## Lifecycle constraints that shape the code

- The plugin starts fresh for each request. No module state survives. Tokens go to
  `Pebble.secureStorage`, everything else to `localStorage`.
- `secureStorage` is asynchronous and plugin-private: PKJS and the watch cannot read a token.
- The Pebble app's plugin JS engine exposes no timers: accessing `setTimeout`/`setInterval` throws. Waiting must not depend on timers; host request timeouts bound calls (20 s actions/sources, 5 min config).
- `localStorage` is shared between the plugin and PKJS in the same app, which is why both read
  settings from `gh.settings` and PKJS can send settings without calling the plugin.
- iOS suspends the Pebble app. No timer or background fetch is trustworthy, so every path has to
  work from a cold start and from cache.
- The plugin is not a background service. There is no sync while the watchapp is closed.
- The phone cache lives 5 minutes; the watch auto-refreshes on open once its stored data is 5
  minutes old, and treats data older than 15 minutes as stale.
- The watch keeps the last summary in persistent storage, so it has something to draw with no
  phone.
- On-watch `HealthService` is deliberately unused: it excludes Aplite, and Google Health is
  the only data source, so the plugin fetch covers every watch.
- Page changes use a custom 240 ms slide transition that moves the next page layer's
  frame on a timer; `window_unload` stops the transition and heartbeat timers.

## AppMessage contract

Keys are declared in `package.json` `messageKeys`. The build assigns IDs in list order and
writes them to `build/appinfo.json`; the C code uses `MESSAGE_KEY_<Name>`.

| Kind | Keys |
| --- | --- |
| Watch to phone | `Request`, `Refresh` (int, value 1) |
| Metric ints | `Steps`, `StepGoal`, `ActiveZoneMinutes`, `ZoneFatBurn`, `ZoneCardio`, `ZonePeak`, `SleepMinutes`, `SleepEfficiency`, `SleepLight`, `SleepDeep`, `SleepRem`, `SleepAwake`, `LatestHeartRate`, `RestingHeartRate`, `DistanceM`, `Floors`, `ActiveMinutes`, `Calories`, `Respiratory`, `Hrv`, `WeightG`, `Vo2Max`, `Spo2`, `SkinTemp`, `SkinTempDelta`, `ActiveHours`, `ActiveHoursGoal`, `ExerciseDays` |
| Time and status | `UpdatedAt` (int seconds), `Status`, `StatusDetail` (string) |
| Provenance | `Source`, `RestingSource` (string) |
| Series | `HeartSeries` (24 bytes, today's average bpm per local hour) |
| Watch blob | `WatchBlob` (≤240 bytes, recent sessions plus the 7-day forecast; forecast rows still save when the exercise fetch fails, preserving cached sessions) |
| Settings | `PageOrder` (`O` plus enabled letters), `OverviewRows` (row letters), `Flags`, `Theme`, `Accent`, `TextSize`, `Font`, `Swipe`, `Tap`, `Units`, `EnabledMask`, `PageStats` |
| Battery | `BatteryLevel`, `BatteryStatus`, `BatterySync`, `BatteryName` |

Rules:

- `-1` means unavailable. `0` is a real measurement, so a missing reading never goes out as
  zero.
- `skin_temp_delta` is the exception: `-1` is a real delta, so `INT16_MIN` (-32768) is the
  unavailable sentinel in both PKJS and `storage.h`.
- `UpdatedAt = 0` means no data has ever arrived. `health_has_data()` tests exactly that, and
  the UI shows the empty state.
- `Status` is one of `ok`, `stale`, `auth`, `offline`, `error`. `health.c` maps unknown
  strings to `HEALTH_OK`; PKJS only ever sends `ok` or `stale` from the plugin, and the other
  three from its own error mapping.
- Settings keys ride with every payload, so a watch restart restores the layout before any
  reading arrives. PKJS sends them alone when it has no cached data.
- Size budget: `health_open_messages()` opens AppMessage before the window is created
  (opening after the window push hangs on Aplite). Other watches ask for a 1024-byte inbox
  and 128-byte outbox; Aplite asks for a 256-byte inbox and 32-byte outbox (the SDK guarantees a 124-byte inbox
  and 636-byte outbox; the watch sends only one-int flags, so 32 bytes suffice and leave heap headroom for the inbox), and PKJS splits Aplite payloads into quarters plus the `WatchBlob` as
  its own message (a plugin test asserts every part fits 256 bytes). The open result is checked and an `inbox_dropped` handler marks the status so a too-big update never fails silently. The worst single payload (53 declared keys; ~51 in
  the worst inbound message, plus a 236-byte `WatchBlob`) is about 920 bytes on the error-replay
  path (about 875 bytes on the data path), inside the 1024 ask.
- `PageOrder` is `O` plus the enabled page letters, for example `OTSHYBW` or `OB`. Aplite compiles the Battery page out, so `B` is dropped for it. `Flags` packs the display
  choices: bit 1 dots, bit 2 clock, bit 4 header battery, bit 8 heartbeat animation, bit 16
  high contrast.
- `TextSize` is 0 Compact through 4 Huge. `PageStats` packs the four per-page main-stat
  choices into four nibbles (Today bits 0-3, Sleep bits 4-7, Heart bits 8-11, Body bits 12-15;
  defaults all 0). Sleep's choice 6 is skin temp delta; exercise days is not a Today main stat.
  Aplite ignores `PageStats` and resets it to 0.
- `BatteryLevel` is -1 when unknown, `BatterySync` is 0 when there is no sync time, and an
  empty `BatteryStatus` means no word. The plugin's `Reconnect` status is how a missing
  `settings.readonly` scope reaches the watch.
- The Battery page colours its fill by level on colour watches: red at 20% or below, orange at
  50% or below, green above 50%. Monochrome watches draw the same bar in ink. High contrast uses
  ink fill and a heavier outline.

## Storage on the watch

`src/c/storage.h` defines one `Summary` struct: the readings, the source names, the 24-hour
heart series, and the settings the UI decodes. Key `0x4748`, `STORE_VERSION` 20. The workout
records live in their own key `0x5757` as a byte array, so watches that never show one pay no
RAM for it in the summary record.

- `storage_load()` returns false when the record is absent, the wrong size, written by a
  different `STORE_VERSION`, or failing its integrity check. The caller then keeps defaults from
  `reset_summary()`.
- `storage_save()` writes a 16-bit FNV-1a checksum over every named field in declaration order,
  never over the struct's bytes: padding has an undefined value, so a byte-range hash could
  reject its own save. A torn record slips through about once in 65536.
- A new `Summary` field goes into the `FIELDS[]` table as well as the struct, or it is
  stored but never validated.
- Any layout change to `Summary` means bumping `STORE_VERSION`, which discards old records
  instead of reading garbage.
- `series_day` holds the local day (`storage_day_index()`) whose heart curve was accepted. A
  non-empty series advances it whatever the status, but only when its payload also carried
  `UpdatedAt`. A zero series clears the curve and the day, and an `ok` payload with no series
  for a newer day clears them too, so stored bytes are not always kept for the phone. The Heart
  page draws the curve only when the accepted day is today, so yesterday's line never appears
  under today's hour labels.
- `storage_load()` sanitizes every field: readings clamp into their ranges, a below-range skin
  temperature reads as unknown, an invalid `overview_rows` falls back to `SLHAUF`, and an
  invalid `page_order` falls back to the platform default (`OTSHYBW`, or `OTSHYW` on Aplite), because a corrupt order would strand every other
  page. A valid order is 1 to 6 letters, starts with `O`, and repeats no page. A valid
  overview row string is 1 to 10 distinct catalogue letters on non-Aplite watches, or 1 to 6
  original letters on Aplite.
- `src/c/storage.c` holds `_Static_assert(sizeof(Summary) <= 200, ...)`, which fails the build
  when the record outgrows the small persistent slot.
- The workout blob is `[version, count]`, then ten bytes per session (type, day offset,
  start minutes, duration in 5-minute units, distance in 10-metre units, calories, average heart rate), then six bytes
  per day for seven days (steps and active minutes as LE16, average heart rate, one pad byte), then a trailing CRC16-CCITT (2 bytes, little-endian) over every preceding byte. `workout_apply()`
  validates the length before it writes.
- `src/c/caps.h` compiles features out on Aplite, which has one 24 KiB code+heap segment (code, data, BSS and heap pool share it; `heap_bytes_free()` reports what is left).
  Aplite keeps Theme (Auto/Light/Dark), Overview rows, the Body page, the session browser with average heart
  rate and the compact weekly overview (no footer hint); those fit beside the rest (LTO on
  Aplite made the room). Other appearance settings, the Battery page, sliding page transitions,
  the heartbeat animation, the Huge tier and per-page main-stat choice, and the weekly
  day-detail screen compile out there. The Workouts page and its data stay. Every other platform
  has the full set. The settings page reads the watch model from the status reply and hides the
  controls that model cannot use.
- `overview_rows` is a short letter string, `SLHAUF` by default, holding only the rows the user
  kept and in their order. The catalogue is `S` steps, `L` sleep, `H` heart, `A` active
  minutes, `U` active hours, `F` floors, `C` total calories, `Z` active zone minutes,
  `E` exercise days, `W` workouts (7 days), `D` distance, `O` overnight blood oxygen,
  `R` respiratory rate, `T` skin temp delta, `M` resting heart rate, `V` HRV, `G` weight,
  `Y` VO2 max, and `B` tracker battery. Non-Aplite watches store up to 10 rows; Aplite stores up
  to 6 and accepts only `SLHAUF`. Optional letters draw only while their metric is enabled;
  `W`, `B`, and the original letters remain available. The Battery page adds `battery_level`,
  `battery_status`, `battery_sync` and a 21-byte `battery_name` to the same record.
- Settings fields are stored as the encoded values the watch uses (letters, small integers),
  not as the config page's strings.

## Build

`wscript` follows the combined plugin pattern: for every entry in `ctx.env.TARGET_PLATFORMS` it
loads that platform environment, builds `src/c/**/*.c` into an app ELF, then bundles all
binaries once with `pbl_bundle`, passing the glob `src/pkjs/**/*.js` plus
`src/pkjs/**/*.json`, with `src/pkjs/index.js` as the entry point.

Consequences:

- The plugin's script is not part of that glob. It is read from `package.json`
  `plugin.script`, which is `src/plugin/index.js`, so plugin code has to stay in one file.
- PKJS files may be split; every `src/pkjs/**/*.js` file is bundled.
- `package.json` also declares the message keys, the one source with its per-property shapes,
  the `refresh` action, the `google-health` OAuth connector, and the Internet permissions for `health.googleapis.com`,
  `oauth2.googleapis.com` and `openidconnect.googleapis.com`.

## Status and error mapping

`apiRequest()` never rejects; it returns `{ok, status, json}` with status 0 when `fetch`
threw. A 400 or 403 response body is inspected for Google error reasons: missing Health scope
(`ACCESS_TOKEN_SCOPE_INSUFFICIENT`) becomes `SCOPE_INSUFFICIENT`, a disabled API
(`SERVICE_DISABLED`) becomes `SERVICE_DISABLED`, and an unlinked account (`ACCOUNT_NOT_LINKED`)
becomes `NOT_LINKED`; other bodies keep the status-only shape. `errorCodeFor()` maps 401 to
`AUTH_REQUIRED`, 429 to `RATE_LIMITED`, 0 to `OFFLINE`, `PERMISSION_DENIED` passes through
unchanged, and anything else to `UNKNOWN`. Requests use a 6 s API timeout, 1.5 s
error-body timeout, 3 s units timeout, 8 s refresh timeout, and an 18 s source/action budget so
they stay inside the host's 20 s limit when timers exist; connect total budgets are 240 s managed
and 150 s custom, under the config page's 270 s and 180 s waits. The plugin engine on devices has
no timers, so the host's own limits (20 s source/action, 5 min config) still bound calls there,
and the wall-clock budgets guard late completion. Token writes, deletes, and bundle locks await
settlement rather than timing out, and timerless lock contention retries a bounded number of
times. A single optional request that never settles can still hold the summary until the host's
20 s timeout because the plugin engine offers no per-request cancellation.

`ensureAccessToken()` keeps a session alive without a new sign-in. A transient refresh failure
(network error, timeout, malformed broker response, or an incomplete custom token response)
leaves the stored bundle in place. Only `REFRESH_REVOKED` or a 400/401 from the custom token
endpoint clears the bundle. When a response omits `expires_in`, the bundle gets a one-hour
default TTL instead of expiring immediately. A partial stored bundle may fill one missing half
from the legacy keys even after legacy retirement, but only when the stored half matches the
matching legacy credential. Custom connect separates rejected credentials from transient
network/5xx failures, shows Google's OAuth error code (for example `INVALID_GRANT`) in the
credential rejection message, restores the prior connection mode and state when a later step
fails, and does not clear account state before a new bundle was written. When a summary request still fails
on a rejected access token, `loadSummaryWithRefresh()` forces one refresh and retries; it
reports `OFFLINE` while usable credentials remain, so a temporary fault never asks the user to
sign in again. `statusReply()` refreshes an expiring refreshable session and reports `connected`
when the bundle holds an access token, broker refresh token, or custom refresh token, and returns
a `refreshable` flag. Settings shows `Connected` for a refreshable session until the credentials
are actually gone or revoked, not when the one-hour access token expires. An access-only session
with no refresh credential shows `Connected (won't renew)` right after connect, then
`Sign-in expired` after its access token expires, and suggests removing access at
`myaccount.google.com/connections` before connecting again.

In `loadSummary()`, five requests form the core summary: steps, active-zone minutes, sleep,
heart rate, and resting heart rate. Active-zone minutes and resting heart rate are skipped when
their metric toggle is off. A failure in a core request that ran marks the result stale (a plain
403 refusal does not). Any 401 among them raises `AUTH_REQUIRED` for the whole request; a 403
body with `ACCESS_TOKEN_SCOPE_INSUFFICIENT` also raises `AUTH_REQUIRED`, while
`SERVICE_DISABLED` and `NOT_LINKED` surface their own code. If none of them answered, the
request fails with that mapped code. A plain 403 is a refused metric, not an auth abort: on a
core request it leaves the other core readings usable and its own metric unavailable. The
remaining requests are optional: a failure there, including a 401, never marks the summary
stale and never revokes the grant. The paired-devices request is optional too: a 403 there
means the `settings.readonly` scope was not granted, so the plugin sends the `Reconnect` status
and the Battery page shows its hint, never a stale level.

PKJS maps the code to the watch vocabulary: `AUTH_REQUIRED`, `DISCONNECTED`,
`NOT_LINKED` and `SCOPE_INSUFFICIENT` become `auth`; a code matching `NETWORK`, `OFFLINE` or
`CONNECTION` becomes `offline`; everything else, including `PERMISSION_DENIED` and
`RATE_LIMITED`, becomes `error`. `PERMISSION_DENIED` gets 'Allow access in Pebble app',
`AUTH_REQUIRED` gets 'Reconnect Google Health in Pebble app', `NOT_LINKED` gets 'Set up Google
Health, then connect', `SCOPE_INSUFFICIENT` gets 'Reconnect to allow all Health data',
`SERVICE_DISABLED` gets 'Google Health is unavailable', other codes use the code as detail, and
`PLUGIN_UNAVAILABLE` gets a readable detail line. `UNSUPPORTED` gets the same update-the-app
detail, `DISCONNECTED` gets 'Connect Google Health in the Pebble app', and `TIMEOUT` gets
'Refresh timed out, try again'. PKJS waits 25 s for a refresh action, just above the host's 20 s
limit.

The watch then derives its own status: a phone-sent `auth`, `offline`, `stale` or `error`
status wins outright (a partial core fetch is stale even with a fresh timestamp); otherwise
a missing or older-than-15-minute `UpdatedAt` reads as stale, and only a recent timestamp
reads as up to date.

## Known limits

- One refresh can issue up to 22 Google Health requests through `Promise.allSettled`: 5 core, 10 optional gated metrics, 4 always-on requests (heart series, hourly steps, exercise, and paired devices/battery; battery except on Aplite) and 3 forecast calls = 22; disabled gated metrics are skipped,
  except the exercise, heart-series, hourly-steps and battery requests, which always run
  (battery except on Aplite). Heart-series pagination adds up to nine further pages. Partial results are
  kept; nothing is retried automatically.
- No background sync. Data moves only while the watchapp is open or refreshes itself on open
  when stale.
- Watchface complications use the plugin source `googlehealth/summary` and require the plugin-defined `HealthData` read permission. The phone settings page remains the only place to sign in.
- The Google app is In production, unverified, for personal use. The 100-user cap and the
  unverified warning remain, and broker refresh tokens no longer expire after 7 days. A public
  listing still needs OAuth verification and a CASA security assessment. The managed
  `google-health` connector requests `access_type=offline` and `prompt=consent`; without those
  parameters Google returns access-only tokens that expire after about an hour.
- Theme "auto" draws light during local day hours (07:00-18:59) and dark at night; theme 1 is
  always dark and theme 2 always light. SDK 4.44 has no appearance API to ask the system.
  High contrast (Flags bit 16) removes muted gray, thickens bars and lines, and keeps the accent
  on key readings. Monochrome watches (diorite, flint) hide the accent picker. Style presets
  Minimal, Classic and Bold are config-only shortcuts that fill existing page, stat and text
  settings. Aplite keeps the Theme selector (Auto/Light/Dark); high contrast, text size/font, accent and presets' other appearance choices compile out.
- The watch reads no sensor of its own. All readings come from Google Health, and the Heart page
  says so.
