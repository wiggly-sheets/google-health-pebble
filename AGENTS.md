# Agent notes

Project: Pebble watchapp and phone plugin showing Google Health data. See README.md for features and HANDOFF.md for the delivery plan and milestone status.

## Repo docs

- `docs/architecture.md` — the four parts, the data path from Google Health to the watch, AppMessage and storage contracts, build consequences, known limits.
- `docs/glossary.md` — plugin, source, AppMessage, Google Health API terms, and the platform codenames.
- `docs/extending.md` — step-by-step recipes for adding a metric, page, setting, or icon; safe layout rules; test, emulator, and release checklist; SDK limits.
- `docs/byo-oauth.md` — bring-your-own Google OAuth client: human walkthrough with console screenshots, agent checklist, helper command, troubleshooting.

## Build and test

- `pebble build` builds all seven platforms. The PBW lands in `build/`.
- `npm test` runs the plugin unit tests with the Node test runner.
- `pebble doctor` checks the project manifest and resources.
- Emulator flow: `pebble install --emulator flint`, wait about 12 seconds, inject data with `pebble send-app-message`, then `pebble screenshot --no-open`. Message key IDs are in `build/appinfo.json`.
- Publishing: `pebble publish --pbw build/google-health-pebble.pbw ...`. The app is on the RePebble store and released unlisted.

## Pebble documentation for agents

- `https://developer.repebble.com/llms.txt` indexes every documentation page. Fetch the `.md` version of a page before using an API.
- `https://developer.repebble.com/api-index.json` lists every C and PebbleKit JS symbol with its signature and supported platforms.
- The project ships the Core Devices agent skill in `.opencode/skills/pebble-watchface/`. Load it for new Pebble UI or build work.
