# Extending

Recipes for changing this project. Each one lists the files in the order that keeps the build and
the tests honest, then the pitfalls that have already cost time here. Read
`src/plugin/index.js`, `src/pkjs/index.js` and `src/c/ui.c` before editing; the layers repeat a
few contracts on purpose.

Check an API against the docs before coding:
`https://developer.repebble.com/llms.txt` indexes every page (fetch the `.md`),
`https://developer.repebble.com/api-index.json` lists every C and PebbleKit JS symbol, and
`.opencode/skills/pebble-watchface/` has the drawing, animation and watchapp references plus the
project templates.

## Add a metric end to end

Files, in order:

1. `src/plugin/index.js` — add the query builder, the parser, one entry in the
   `Promise.allSettled` list in `loadSummary()` with its parallel `REQUEST_METRICS` row, one value in the returned `values`, one
   property in `buildProperties()`, one key in `detectMetrics()`, and export the parser.
   Inserting into the request plan renumbers the hardcoded `BATTERY_INDEX`, `EXERCISE_INDEX`
   and `FORECAST_INDEX` constants in `src/plugin/index.js` — update them in the same change.
   Decide whether a failure is core or optional. Only the five core requests mark the summary
   stale; a failure of an optional request, including a 401, leaves the rest of the summary
   usable. A 403 on a core request is a refused metric, and a core 401 aborts the grant. Requests are entries in the plan literal in `loadSummary()` (src/plugin/index.js): add the new request as a plan entry where its result fields belong; the bodies array is built at runtime from the settled results (`results.map(...)`), so its indices follow plan order — inserting mid-plan renumbers later indices. `GATED_CORE = [1, 4]` gates plan entries 1 (active-zone minutes) and 4 (resting heart), which run only when their metric toggle is on.
2. `package.json` — append the message key to the END of `messageKeys`, and add the property to
   `plugin.sources[0].properties` with the shapes PKJS reads (`numericValue` + `shortText`, or
   `longText` for a hex series). Append the matching `MESSAGE_KEY_*` define to
   `test/c/stub/pebble.h` at the same position (the manifest test enforces the order).
3. `src/pkjs/index.js` — map the property to the key in `NUMERIC`, `TENTHS` or
   `THOUSANDTHS`, and add the property name to the `subscribe()` property list. A property missing
   from that list never arrives.
4. `src/c/storage.h` — add the field, add a `METRIC_*` bit if the reading is optional (and
   bump `METRIC_COUNT` (`health.c` masks the incoming EnabledMask to METRIC_COUNT bits; `enabled_mask` itself is a fixed `uint16_t`, so a 17th metric also needs the field widened or its bit truncates away)), and
   bump `STORE_VERSION`. Then add the field to the `FIELDS[]` table in `src/c/storage.c`
   (the table `checksum_of()` iterates), or the new field is stored but never validated.
   A numeric field also needs a clamp in `storage_sanitize()`: int16 fields get a row in the `CLAMP16_FIELDS` table (a static const array in storage.c, not a macro), except `calories` (int16_t, clamped directly via `clamped()`) and `skin_temp`/`skin_temp_delta`, which clamp manually with their sentinel rules; int32 fields (`steps`, `step_goal`, `updated_at`, `distance_m`, `weight_g`, `battery_sync`) go through `clamped()` directly (`series_day` is int32 too but clamps manually against the day range); int8 fields use the `CLAMP8` macro (`sleep_efficiency`, `active_hours`), except `battery_level` (direct `clamped()` cast) and `active_hours_goal` (manual 1..24 range check falling back to the default). EnabledMask holds the metric bits in a fixed `uint16_t` masked to `METRIC_COUNT` bits. And
   the storage harness `EXPECTED` list and count must gain the field.
5. `src/c/health.c` — set the sentinel in `reset_summary()`, and add an `inbox_received()`
   branch that accepts only its valid range and leaves the stored value alone otherwise.
6. `src/c/ui.c` — add a cell in `today_cells()`, `sleep_cells()` or `heart_cells()` behind
   `metric_on()`, or a new `overview_row()` if it belongs on Overview.
7. Settings surfaces if the reading is optional — keep the bit order identical in all four
   places: `storage.h` `METRIC_*`, `src/plugin/index.js` `METRIC_KEYS`, `src/pkjs/index.js`
   `METRIC_KEYS`, and `src/config/index.html` `METRIC_KEYS` plus `METRIC_LABELS` and
   `METRIC_GROUPS`.
8. Tests — parsing, detection and validation in `test/plugin/google-health.test.cjs`; add a
   fixture under `test/fixtures/` when the shape is new.

Pitfalls:

- Message key IDs are assigned in list order from 10000 and written to `build/appinfo.json`. A
  key inserted in the middle renumbers every key after it, so all keys are appended.
- A new metric needs a value at every layer. A missing `NUMERIC` entry yields no key, a missing
  subscribe property yields no value, and a missing `inbox_received()` branch yields no
  storage.
- Optional metrics run through `EnabledMask`. Steps, sleep length and efficiency, and the
  heart figure are always drawn and need no bit.
- The plugin publishes real units as floats. PKJS scales them to the watch's integers through
  `TENTHS` and `THOUSANDTHS`. A float where the watch reads an int truncates silently.

## Add a page

The pages are Overview, Today, Sleep, Heart, Body, Battery and Workouts. Overview is always first; the other
six can be turned off, so `PageOrder` is `O` plus the enabled letters (for example `OTSHYBW` or
`OB`). Steps, in order:

1. `src/plugin/index.js` — add the id to `PAGE_IDS` (`pageList()` follows automatically), and to `LEGACY_PAGE_IDS` only if
   the old order should still upgrade.
2. `src/pkjs/index.js` — the same `PAGE_IDS`, plus the page's letter in the single
   `PAGE_LETTER` map, because PKJS encodes `PageOrder` itself.
3. `src/c/storage.c` — `storage_valid_page_order()` accepts `O` plus 0 to 6 unique letters
   (total length 1 to 7) from `T`, `S`, `H`, `Y`, `B`, `W`. Add the new letter to the allowed
   set, bump `PAGE_ORDER_MAX`, and add the letter to both `PAGE_LETTERS` strings (the
   Aplite string omits `B`), or the whole order is
   silently rejected and the default is drawn instead.
4. `src/c/storage.h` — `page_order` is `char[9]` for one `O` plus six optional letters,
   the terminator, and one deterministic zero pad byte. A larger page count needs a bigger array and a `STORE_VERSION` bump (20 today). The default order is `STORE_DEFAULT_ORDER` "OTSHYBW" in `storage.h`. `caps.h` hardcodes the Aplite default as "OTSHYW" (no Battery page): update that literal too when the page set changes, or the new page is missing from the Aplite default order.
5. `src/c/ui.c` — add the `PageType` enum value, the case in `page_type_at()`, the draw
   function, and the case in `draw_page_content()`. Bump `PAGE_COUNT` to the new page
   total. `PAGE_COUNT` is the maximum; `page_count()`
   reads the enabled length from `Summary.page_order`, and the dots and wrap-around use it.
6. `src/config/index.html` — `PAGE_IDS` and `PAGE_LABELS` (the letters come from PKJS), and the page toggle in
   `renderPageList()`. Overview's toggle is locked on and it cannot be dragged or moved.
7. Tests — the settings tests assert the exact seven-id list, so they fail until they are updated.

Pitfalls:

- Three independent `PAGE_IDS` lists exist (plugin, PKJS, config) and must agree, or the
  watch draws the default order. `PAGE_LETTER` exists once, in PKJS, which encodes
  `PageOrder`; the C side accepts the letters in `storage_valid_page_order()`. A full order is
  `OTSHYBW`; a reduced one still starts with `O`.
- A page persists in `Summary.page_order`, so forgetting the version bump reads old letters.
- Overview is not a page you add: it is the first `PAGE_IDS` entry and draws the row string in
  `Summary.overview_rows`, which is `SLHAUF` by default. Its rows are a separate setting.

## Add a setting

1. `src/plugin/index.js` — add the default and validation in `normalizeSettings()`, an encoder
   next to `unitsValue()` if the watch needs an index or a bit, and the name in
   `module.exports`.
2. `src/pkjs/index.js` — add the same fallback in `readSettings()` and the encoded key in
   `settingsPayload()`, so a restart restores it.
3. `src/config/index.html` — add the field to `DEFAULT_SETTINGS`, `cloneSettings()`,
   `normalise()`, one element plus markup, a line in `renderSettings()`, and a listener that
   queues `setSettings`.
4. `src/c/storage.h` — add the field and bump `STORE_VERSION`.
5. `src/c/health.c` — clamp the incoming value in `inbox_received()` and set the default in
   `reset_summary()`.
6. `src/c/ui.c` — read it where it applies; colours and fonts are recomputed on every draw, so
   a new visual setting only needs a redraw.
7. Tests — `test/plugin/settings.test.cjs` has a `DEFAULTS` object and per-field fallback
   cases; both need the new key.

Pitfalls:

- The normaliser is written three times, once per JavaScript part. Update all three, or the value
  is accepted by one layer and silently dropped by the next.
- A setting that changes what the plugin fetches (the heart-device filter) must clear the
  phone cache. The `setSettings` handler already does, and PKJS re-reads settings on every
  send.
- `gh.settings` is shared through `localStorage`, so the plugin, PKJS and config normalisers are the contract,
  not copies.
- Overview rows are a setting of their own: a letter string such as `SLHAUF`, normalised in the
  plugin and the config page and validated by `storage_valid_overview_rows()` in storage.c
  (called from sanitize and health.c); `overview_rows_on()` only filters gated letters when
  drawing. Non-Aplite watches accept up to 10 letters from the full catalogue; Aplite accepts
  only the original six `SLHAUF`, up to 6. The battery page and the overview rows both ship in
  1.0.0, so a new install gets `OTSHYBW` and `SLHAUF` without a migration.

## Add a procedural icon

1. `src/c/icons.h` — declare `icons_draw_<name>(GContext *, GPoint origin, int size, GColor
   colour, GColor background)`.
2. `src/c/icons.c` — add the mask rows as `static const uint16_t` bit rows (16 bits,
   leftmost column is the top bit, like `MOON_ROWS`) and call `draw_mask()`, which centres
   the rows in `size` and scales by whole pixels only (`scale` 2 when `size >= rows * 2`).
   Glyphs that need cut-outs, like the warning triangle, draw the second colour after the
   mask.
3. `src/c/ui.c` — call it from the site that needs it: a new `ROW_ICON_*` value in
   `overview_row()`, the icon spot returned by `figure_layout()`, or the provenance line.

Pitfalls:

- Masks are 16 bits wide (`ICON_WIDTH`). Bits beyond the glyph in a row are just empty
  columns; the run detection reads bits, not characters.
- Scaled circles and rectangles look wrong at 16 px; that is why these are pixel masks.
- The icon is drawn in `s_muted` beside a figure, so pass the theme's background when a glyph
  needs to punch a hole.

## Change the watch layout safely

- Derive everything from `layer_get_bounds()` or the window root bounds. `PBL_DISPLAY_WIDTH`,
  `PBL_DISPLAY_HEIGHT` and `PBL_PLATFORM_*` are not allowed in a flexible app.
  `PBL_IF_ROUND_ELSE` and `PBL_IF_COLOR_ELSE` are fine.
- Reserve the footer before laying out rows: probe `footer_line_text()` to learn whether the
  status fits on one line or two, then subtract `footer_line_h() * lines` from the bottom
  before sizing anything above it.
- Give icons their space through `figure_layout()`, which tucks the icon against the figure and
  widens the text box only when the figure would collide.
- In `draw_grid()`, capacity is `rows * 2` and one slot becomes "+N" when the cells do not fit.
  `CELL_MAX` is 10 and `s_cells` is static because the app stack cannot hold it per draw.
  On Huge, `draw_grid()` delegates to `draw_grid_huge()`, which draws full-width
  `overview_row()` rows. `draw_heart()` also keeps its custom headline, default reading and
  provenance in separate noinline helpers, and `heart_cells()`/`draw_heart_graph()` are noinline;
  keeping the frame small is what stops Flint from faulting on Huge.
- Large and Extra large text drop features per page, not in one fixed cross-page order: Overview gives
  up the progress bar, then truncates rows from the end; Today gives up the progress bar,
  then the goal line; the hourly graph lives only on Heart (`draw_heart()`), before a stat
  is hidden behind +N anywhere. Huge keeps the page's main reading and key line, then shows
  secondary metrics as full-width rows where they fit: Overview shows at most three rows and no
  progress bar; Today drops the progress bar and seven-day step strip, and gives the
  goal line up to a secondary row when space is tight; Sleep drops the stages bar but keeps
  efficiency and as many secondary rows as fit, reserving room on custom headlines so the
  duration/efficiency line stays when present; Heart drops the graph and second provenance line
  and shows secondary rows when they fit. The per-page main reading lives in `Summary.page_stats`
  (three nibbles: Today, Sleep, Heart; zero is the default Steps/Sleep/BPM). On Aplite appearance is
  fixed regular, the main-stat picker and Huge are compiled out, and `page_stats` resets to zero.
- Main-stat options live in `PAGE_STATS` in the plugin, PKJS, and config page, with a fixed
  order per page; a selected optional metric is skipped from the secondary grid so it is not
  drawn twice.
- Render and check 144x168 (flint, aplite, basalt, diorite), 180x180 (chalk), 200x228 (emery) and
  260x260 (gabbro).

## Storage record

`STORE_VERSION` is 20. `Summary` lives under key `0x4748`, is capped at 200 bytes by the
`_Static_assert` in `src/c/storage.c`, and ends with `checksum` and `version`. Any change to
the struct bumps `STORE_VERSION`, which discards old records instead of reading them. Persist
ceilings: one value holds at most 256 bytes (`PERSIST_DATA_MAX_LENGTH`), and the store total is
`persist_get_max_size()` — 4 KiB on Aplite, Basalt, Chalk and Diorite, 1 MiB elsewhere. The
record (200 bytes on non-Aplite watches, 196 on Aplite) plus the ≤240-byte workout blob fit under
the per-value ceiling with little headroom; a longer record needs a second key.

`checksum_of()` runs the 16-bit FNV-1a hash over every named field in declaration order. The
table lists what must stay covered:

| Group | Fields |
| --- | --- |
| Counts and time | `version`, `steps`, `step_goal`, `updated_at`, `series_day` |
| Readings | sleep minutes, stages, sleep efficiency, active zone minutes, fat-burn/cardio/peak zones, heart rates, SpO2, skin temperature and delta, floors, active minutes, calories, respiratory rate, HRV, VO2 max, weight, distance, exercise days, active hours and goal |
| Battery | `battery_level`, `battery_status`, `battery_sync`, `battery_name` |
| Layout | `page_order`, `overview_rows`, `heart_series`, `enabled_mask` |
| Display | `flags`, `theme`, `accent`, `text_size`, `font`, `swipe`, `tap`, `units` |
| Page stats | `page_stats` |
| Provenance | `source`, `resting_source` |

A field added to the struct but not to the table is stored but never validated, so a torn
record can keep a corrupt value. Add `F(field)` in the same commit.

## Verification and release checklist

1. `npm test` — Node test runner over `test/plugin/*.test.cjs` (`--test-force-exit` keeps
   timer handles from holding the runner open). Fixtures only; never the live API. The
   host-compiled storage harness in `test/c/` runs after the JS tests, in normal and Aplite
   variants.
2. `pebble build` — all seven platforms. The PBW lands in `build/`.
3. `pebble doctor` — manifest and resource checks. Flexible-binary advisories are expected
   for every platform-conditional in the C code: 75 `PBL_PLATFORM_APLITE` sites (40 carry
   `pebble-doctor: ignore` — one each in `src/c/caps.h` and `src/c/health.c`, four in
   `src/c/icons.c`, fourteen in `src/c/ui.c`, and twenty in `src/c/workouts.c`; the 35 without
   an ignore are 26 in `src/c/ui.c`, six in `src/c/storage.c`, two in `src/c/workouts.c`, and
   one in `src/c/storage.h`), plus 10 `PBL_COLOR`/`PBL_TOUCH` sites in `src/c/ui.c`.
   Do not chase them: this app ships one binary per platform, not a flexible binary. The `package.json` manifest is legacy v1 (no
   `manifestVersion`) while the build already emits manifestVersion 2 in `build/appinfo.json`;
   before committing a manifest change, run `pebble convert-manifest` in a scratch copy and
   diff `build/appinfo.json` first.
4. Emulator: `pebble install --emulator flint`, wait about 12 seconds for the app to start,
   then inject. Key IDs are in `build/appinfo.json`; `Request` is 10000 and `Refresh` is
   10001.
   Send all integers in ONE `--int` flag as space-separated pairs
   (`pebble send-app-message --emulator flint --int 10002=8234 10003=10000`), and all strings
   in ONE `--string` flag (`--string 10010=ok "10012=Fitbit Air"`). Repeating the same flag
   silently drops all but the last group, and an empty string value drops the whole string send.
   `HeartSeries` needs `--bytes 10014=<48 hex characters>`, and `PageOrder` is a string of `O`
   plus the enabled letters (`--string 10015=OTSHYBW`), not an int.
5. `pebble screenshot --no-open` for each platform, then compare against `docs/screenshots`.
6. Bump the version in all three places: `package.json` `version`, `package.json`
   `pebble.version`, and the version string in `src/config/index.html`.
7. Publish:
   `pebble publish --pbw build/google-health-pebble.pbw --replace-screenshots`. Add
   `--release-notes` for the listing, and `--is-published` when the release should be visible
   immediately (the app is publicly listed). Before releasing managed OAuth, check that the
   `google-health` connector has `access_type=offline` and `prompt=consent` in its authorization
   parameters; without them Google returns access-only tokens that expire after about an hour.

## Known SDK limits

- Font inventory is fixed. `FONT_KEY_ROBOTO_BOLD_SUBSET_49` is digits only, so text with
  letters ("7h 32m") falls back to a Gothic bold face. `FONT_KEY_GOTHIC_09` is defined in
  every platform header even though the font guide omits it; verify any font in the
  platform `pebble_fonts.h` header before use (`api-index.json` carries no `FONT_KEY`
  entries).
- There is one bold Roboto size; a five-digit figure in that font is wide enough to push the
  footprint icon off the line, so it falls back to Gothic bold.
- LECO is digits only for the same reason; small figures step down for five digits.
- Touch cannot be injected in the emulator, so swipes are verified on hardware only; buttons
  can be injected with `pebble emu-button` and run the same handlers, so they are the tested path. The app reads raw `touch_event` swipes rather
  than the SDK 4.33 recognizers: with `non_navigational` events ignored, a swipe delivered that way is dropped. Migrating is optional while buttons cover touch watches.
- `dark_mode_service` exists only on SDK 0.1.19 with firmware 4.48.1, and using it is unsafe
  for one PBW that also serves legacy watches, so theme Auto uses local time instead: light
  from 07:00 through 18:59, dark otherwise. SDK 4.44 has no appearance API.
- `Pebble.getVersionCode()` is unavailable; do not build logic on it.
- PKJS message pitfalls: keys not declared in `package.json` `messageKeys` are dropped
  silently, nested objects abort the whole send, fractional numbers are truncated, and a
  nack arrives after 10 seconds. Keep payloads flat (ints and strings) and declare every key.
