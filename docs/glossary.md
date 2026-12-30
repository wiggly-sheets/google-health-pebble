# Glossary

Terms used by this repository and by the Google Health API. Alphabetical, one or two lines each.

**action** — A plugin entry point other code can invoke by name. This plugin declares one,
`refresh`, and handles it in `Pebble.registerActionHandler`.

**active hours** — Local hours today in which the wearer took at least 250 steps. Shown against
a goal, 9 by default.

**active zone minutes (AZM)** — Minutes of activity weighted by heart-rate zone. The plugin sums
the three zone fields into a total and also publishes the split.

**AppMessage** — The watch-to-phone message channel. Both sides use declared keys, not JSON.

**battery page** — The watch page for the paired tracker: paired tracker name, charge percent, a High, Medium,
Low, Empty or Reconnect word, the last sync time, and a fill coloured red at 20% or below,
orange at 50% or below, green above. It reads `GET /v4/users/me/pairedDevices`, an optional
request that never marks the summary stale.

**cache TTL** — 5 minutes. The phone cache key `gh.summary:<local date>[:<device>]` is served
only inside that window; a manual refresh ignores it.

**category / item** — The two halves of a source name. Here `googlehealth` and `summary`.

**civil time** — A local date or date-time without a zone suffix, used by the sleep and exercise
filters, for example `sleep.interval.civil_end_time >= "2026-12-03"`.

**config handler** — The plugin's settings-page entry point, `Pebble.registerConfigHandler`. It
answers `connect`, `connectCustom`, `disconnect`, `setGoal`, `setSettings`, `status` and
`workouts`.

**config page** — `src/config/index.html`, the Pebble app settings WebView. It sends config
messages to the plugin and never loads Google's consent page.

**data point** — One record from the API: a sample, a daily value, or a sleep session. Points
carry `dataSource` and, depending on type, a nested object such as `heartRate`.

**data type slug vs snake_case filter prefix** — The URL path uses the kebab slug
(`daily-resting-heart-rate`) while AIP-160 filters use snake_case (`daily_resting_heart_rate.date`).
Mixing them returns an error or nothing.

**dailyRollUp** — `POST .../dataPoints:dailyRollUp` with a civil date range and
`windowSizeDays: 1`. Used for today's steps, active zone minutes, distance, floors, active
minutes and calories; the answer is `rollupDataPoints[0]`.

**dataSource / device displayName** — `point.dataSource.device.displayName` names the device
behind a reading. The Heart page shows it as provenance, and the settings page offers it as a
heart-rate filter.

**envelope** — The source response: `{pluginUuid, validUntilMs, instances}`. `validUntilMs` is
now plus the 5-minute cache TTL.

**exercise days** — Mon-first bitmask of days this local week with an exercise session.
Non-Aplite watches show it as the Workouts page `N/7 active days` line and can also show the
Overview `E` row; the Workouts stats group checkbox controls both. Aplite always shows the
Workouts line and hides the toggle.

**fat burn / cardio / peak** — The three active-zone intensities, read from
`sumInFatBurnHeartZone`, `sumInCardioHeartZone` and `sumInPeakHeartZone`.

**flexible binary** — One binary that adapts to several platforms at launch (colour, touch).
This app ships one binary per platform instead, so `pebble doctor` flexible-binary advisories
are expected; 40 of the 75 `PBL_PLATFORM_APLITE` sites carry `pebble-doctor: ignore` (one in
`caps.h`, one in `health.c`, four in `icons.c`, fourteen in `ui.c` and twenty in
`workouts.c`), and the 35 without an ignore are in `ui.c` (26), `storage.c` (6), `workouts.c`
(2) and `storage.h` (1). The 10 `PBL_COLOR`/`PBL_TOUCH` sites are all in `ui.c`.

**heartbeat flag** — Bit 8 of `Flags`. Set when the heartbeat animation is on, which is the
default; the settings page exposes it as one checkbox.

**HRV** — Heart-rate variability, the daily average in whole milliseconds.

**instance** — One entry in `instances`. This plugin sends a single one with `instanceId`
`"current"`, which PKJS prefers over the first entry.

**int64-as-string** — The API serialises 64-bit integers as JSON strings (`countSum`,
`beatsPerMinute`, `millimetersSum`). `safeParse()` converts them and rejects anything outside
the safe integer range.

**longText** — A property shape carrying a string too long for `shortText`. Used once, for
`heart_series`, which holds 48 hex characters.

**manifestVersion** — `package.json` field selecting the manifest format. This app's
`package.json` is legacy v1 with no `manifestVersion`; the build already emits v2 in
`build/appinfo.json`. Convert with `pebble convert-manifest` in a scratch copy and diff
`appinfo.json` before committing a manifest change.

**message key** — A name in `package.json` `messageKeys`. The build assigns IDs in list order,
so new keys are appended, never inserted.

**numericValue** — A property shape: `{value, unit, min, max}`. PKJS reads `value` and rounds
it; `unit` and the bounds are metadata.

**overview rows** — The readings Overview can show, as a letter string in the order chosen.
The original six are `S` steps, `L` sleep, `H` heart, `A` active minutes, `U` active hours,
and `F` floors; non-Aplite watches add `C` total calories, `Z` active zone minutes, `E` exercise
days, `W` workouts (7 days), `D` distance, `O` overnight blood oxygen, `R` respiratory rate,
`T` skin temp delta, `M` resting heart rate, `V` HRV, `G` weight, `Y` VO2 max, and `B` tracker
battery. Default `SLHAUF`; non-Aplite watches store up to 10 rows and Aplite keeps the original
six letters only. The Steps row also carries the progress bar.

**PBW** — The Pebble app package: watch binaries for every target platform, PKJS, plugin code and
the config page.

**PebbleKit JS / PKJS** — JavaScript bundled with the watchapp and run by the Pebble phone app.
`src/pkjs/index.js` bridges the plugin source to AppMessage.

**plugin** — JavaScript run by the Pebble phone app in a sandbox, started per request, with
network access, OAuth and `secureStorage`. Here `src/plugin/index.js`.

**plugin UUID** — The UUID that identifies the plugin. It equals the app UUID,
`35824d8f-34cc-4aec-baba-dbda9c043abc`, so the watchapp forces its own plugin.

**reconcile** — `GET .../dataPoints:reconcile`, used for sleep only. It merges overlapping
sleep records from several sources into one consistent set.

**rollUp** — `POST .../dataPoints:rollUp` with `startTime`, `endTime` and a `windowSize`. One
call with `3600s` buckets gives the hourly steps that produce active hours.

**secureStorage** — `Pebble.secureStorage`, plugin-private and asynchronous. Holds the
token bundle under one key per account epoch, `gh.tokens.v1.<epoch>`: the access token, the
broker refresh token and the expiry of that account, written in a single atomic write. A custom
OAuth bundle also holds the user's client ID, client secret and refresh token. Only the
key of the current epoch is read, so a plugin instance that captured an older epoch writes a key
nobody reads and cannot overwrite the account that is signed in now. Older versions used the
separate `gh.accessToken`, `gh.brokerRefresh` and `gh.expiresAt` keys; on first read for the
current epoch those values are migrated into that epoch's bundle and the legacy keys are
removed. Nothing outside the plugin can read any of it.

**segment** — The Aplite app segment: one 24 KiB region holding code, data, BSS and the
heap pool together, so flash and RAM headroom are the same budget. `heap_bytes_free()`
reports the pool left inside it; the current Aplite build uses 22,920 bytes, leaving 1,656
bytes (about 1.6 KiB).

**settings.readonly** — `https://www.googleapis.com/auth/googlehealth.settings.readonly`.
The scope that lets the plugin read paired devices and their battery. Missing it makes the
paired-devices request return 403, which the plugin reports as `Reconnect`.

**shortText** — A property shape: `{text}`. The display string the watch generally uses.

**skin temperature delta** — Nightly skin temperature minus the wearer's baseline, in tenths of
a degree Celsius. The delta is the useful value, so the watch shows both.

**sleep stages** — LIGHT, DEEP, REM and AWAKE minutes from `sleep.summary.stagesSummary`. The
watch draws them as filled, hatched (solid on Classic Pebble), outlined and empty segments.

**source** — A named data feed a plugin publishes: category, item, declared properties, and a
refresh interval. Here `googlehealth/summary`, refresh 300 s.

**source handler** — `Pebble.registerSourceHandler`. It answers a subscriber with an envelope or
an error code, and this is where the cache and the API calls live.

**SpO2** — Blood oxygen, a nightly average percentage. Stored and sent as tenths, for example
955 for 95.5%.

**stale** — The plugin sends `status: stale` when a core metric failed (a 403 refusal alone
does not set it; a 401 throws auth instead). The watch also derives stale itself: a missing or
older-than-15-minutes `UpdatedAt` reads stale, and a phone-sent status wins over the timestamp.

**timestamp** — A property shape: `{value}` in epoch seconds. Used by `updated_at` and
`battery_sync`.

**touch bridge** — The system layer that maps taps and swipes to button events so
`MenuLayer`/`ScrollLayer` navigation works from touches. Recognizers
(`window_attach_recognizer`, SDK 4.33) are a separate app-attached API, and a window using
its own must call `window_set_touch_bridge_disabled(window, true)` itself or the system
consumes touches first; pan is not bridge-mapped. This app does neither: it reads raw
`touch_event` swipes via `touch_service_subscribe` and ignores non-navigational events, so
a swipe delivered as a non-navigational event is dropped; buttons run the same handlers, so migration is
optional.

**VO2 max** — Cardio fitness estimate in tenths of ml/kg/min, for example 442 for 44.2.

**wakeup** — The wakeup API schedules a future launch (`APP_LAUNCH_WAKEUP`): at most 8 per
app, none within 30 seconds of the current time, fired within ±60 seconds of the requested
time. Unused here; a background-freshness feature could use it behind a setting.

**WatchInfo** — `Pebble.getActiveWatchInfo()` in PKJS: platform, model, language, firmware.
No touch or colour fields, and the platform may be absent; `watchPlatform()` then returns
`''`, which the app treats as a non-Aplite watch.

## Platform codenames

| Codename | Watch | Difference |
| --- | --- | --- |
| `aplite` | Pebble Classic, Pebble Steel | 144x168 black and white, buttons only |
| `basalt` | Pebble Time, Time Steel | 144x168 colour, buttons only |
| `chalk` | Pebble Time Round | 180x180 round, colour, buttons only |
| `diorite` | Pebble 2 | 144x168 black and white, buttons, heart-rate sensor |
| `emery` | Pebble Time 2 | 200x228 colour, touch and buttons |
| `flint` | Pebble 2 Duo | 144x168 black and white, buttons only, no heart-rate sensor |
| `gabbro` | Pebble Round 2 | 260x260 round, colour, touch and buttons |
