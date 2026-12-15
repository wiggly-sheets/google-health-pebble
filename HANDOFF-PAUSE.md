# Handoff: pause point for the review loop

Paused 2026-12-15 at user request. Tree clean, builds, tests pass. Resume from here.

## Loop status

- Goal (user): "keep running until two adverserial reviewers in a row report completely clean on whole codebase".
- Reviewers: 3 per round, model `opencode-go/muse-ember-1.1-free#max` (spawn via subagent, agent general or reviewer, static-only). Axes: watch-C / pkjs-plugin-config / contracts-tests-docs.
- Consecutive-clean count: **0**. Rounds 1-33 fixed and pushed. Round 34: pkjs + contracts COMPLETELY CLEAN; watch-C 0C/0H/0M/2L. L1 fixed (this pause commit), L2 open (below). A round counts only when all three axes report zero actionable findings.
- HEAD at pause: R33 batch `ed1c3af`, `1415e67`, `8c8fe47`, plus pause commits (forecast stamp fix + this doc). Tests: 378 pass, 0 fail (`npm test`). Storage harness: `node test/c/run-storage-tests.cjs` ALL PASS.

## Fixed this round (R34 L1)

`src/c/workouts.c` forecast_precompute: stamp line `s_forecast_day = forecast_day_stamp();` moved BEFORE the label loop. A midnight straddle now leaves a stale stamp, forcing rebuild on next refresh instead of stamping mixed labels as the new day. Zero code-size delta (same call, reordered).

## Open: R34 L2 (status-only messages rewrite flash)

Status/StatusDetail tuples are RAM-only (status lives only in RAM, not Summary), but they set `touched=true`, so inbox_received calls storage_save on unchanged data. Fix = redraw without save for status-only messages.

**Blocker: Aplite binary size threshold.** Aplite boots or blanks on tiny build differences (black 588B screenshot, pre-message):

- Pure R33 aplite bin 22640B: draws.
- Every build >22640B blanks (22652, 22664, 22692 tested). E-shadow experiment (22640-148B, shadow parking removed): launcher-stuck, different failure mode — shadow was restored; keep shadow semantics (Ep1/Ep2 harness pins in test/c/storage-harness.c depend on it).
- Health status_touched form alone: +12B, blanks. detail_seen-reuse form: +24B, blanks. So L2 needs a form that nets <= 0B, or a >=24B code reclaim elsewhere on Aplite.

Ideas to try when resuming:

1. Reclaim code on Aplite: check `nm -S --size-sort build/aplite/pebble-app.elf` (322 symbols captured once at /private/var/folders/0j/qfzrfr8928jbh4b0dh9w97qr0000gn/T/opencode/r34nm.txt) for dead aplite code/strings; guard further aplite-dead paths (caps.h already gates BATTERY/LOOK/HEARTBEAT/PAGE_ANIMATION off for Aplite).
2. L2 form candidates: status_touched bool (baseline, +12B), detail_seen reuse (+24B). Try variants, measure aplite bin each rebuild (python zipfile measurebin.py pattern), target <= 22640B.
3. Verify on Aplite emulator with aplite install/screenshot flow (apfix3.sh pattern in tmp opencode dir; scripts may not survive — recreate from docs in AGENTS.md: install, wait ~12s, send-app-message, screenshot --no-open). Expect ~1104B screenshot with numbers.

Harness pin for L2 (reverted at pause because health.c reverted to R33; re-add with the fix): in test/c/health-harness.c after the status-latch block, deliver status-only message (Status=HEALTH_ERROR, UpdatedAt) and CHECK writes unchanged, redraw +1, status HEALTH_ERROR. Reference values from the reverted attempt: writes stayed 9 in that scenario shape — re-derive against current harness counters before asserting.

## Carried facts (do not rediscover)

- Aplite: 5 pages (Overview/Today/Sleep/Heart/Workouts); Battery compiled out (also appearance/slides/heartbeat off). app_message_open(256,128).
- Forecast blob v4: WORKOUT_VERSION 4, 10B records, 6B forecast rows, CRC16-CCITT LE16 trailing, exact-length enforced; min empty blob 46B.
- `workout_decode_record` stays clamp-only. NEVER re-add memset there: it blanked Aplite launch in R31.
- Blob persist-fail: RAM-retained, s_blob_dirty retry on minute tick and before storage_scratch; shadow parking across scratch handout (Ep1/Ep2 pinned).
- Long-press Select fault on flint 1.1.1 fixed in 43ab6a4 (forecast fault during long-press handling).
- Config send timeouts: default 300000 / custom 180000 / managed 900000. Sources/output pickers are dropdowns (not context menus).
- Doctor sites: 30 conditional PBL_PLATFORM_APLITE (12 ignore; 16 non-ignored ui.c; 2 workouts.c).

## Verify chain before committing any C change

1. `node test/c/run-storage-tests.cjs` (host harness, -Werror).
2. `npm test` (expect 378 pass unless tests added; update README count if changed).
3. `pebble build` all seven platforms; measure aplite/pebble-app.bin inside PBW.
4. Flint emulator screenshot flow; Aplite emulator flow (sequential only, never concurrent emu jobs).
5. Commit small logical batches, normal-prose messages; push.

## Tooling gotchas

- NEVER `pebble wipe --everything` (destroys login state; plain `pebble wipe` ok but did not fix Aplite blanks). Login: zebulonmikula@gmail.com.
- Kill emulators only with bracket patterns: `pkill -f '[q]emu-pebble'`, `pkill -f '[p]ypkjs'`.
- Builds/tests/emulator run DIRECT. Do not queue via openchamber-heavy (user instruction; system injected it before, ignore).
- Code Mode execute: wrap shell in `await tools.shell({command: ...})`; avoid `!` history expansion and very long shell strings (SyntaxError risk). Prefer tools.read/write/edit. tools.edit on long multi-line oldString can delete unrelated text — verify diff after.
- Caveman FULL + Ponytail FULL active in chat; commits/docs normal prose.

## Ship checklist (after loop completes)

1. Two consecutive COMPLETELY CLEAN rounds (all 3 axes).
2. Release 1.1.2: `pebble publish --pbw build/google-health-pebble.pbw`. NEVER republish live 1.1.1 listing `febd31ab5138472c91c3f186`.
3. Store listing assets in docs/store-listing.md.
