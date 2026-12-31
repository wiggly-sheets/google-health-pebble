const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const pkg = require('../../package.json');
const PKJS = fs.readFileSync(path.join(__dirname, '../../src/pkjs/index.js'), 'utf8');
const PLUGIN = fs.readFileSync(path.join(__dirname, '../../src/plugin/index.js'), 'utf8');
const PAGE = fs.readFileSync(path.join(__dirname, '../../src/config/index.html'), 'utf8');
const SCRIPT = PAGE.match(/<script>([\s\S]*?)<\/script>/)[1];

function arrayIn(source, name) {
  const match = source.match(new RegExp('var ' + name + ' = \\[([^\\]]*)\\]'));
  assert.ok(match, name + ' list is missing');
  return match[1]
    .split(',')
    .map((part) => part.trim().replace(/^'|'$/g, ''))
    .filter(Boolean);
}

function helperSource(name) {
  const match = SCRIPT.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n  \\}'));
  assert.ok(match, name + ' is missing from the config script');
  return match[0];
}

/** Load page helpers into Node's realm so their behaviour can be exercised without a DOM. */
function loadHelpers(...names) {
  const source = names.map(helperSource).join('\n');
  return new Function(source + '; return { ' + names.join(', ') + ' };')();
}

/**
 * The clear path with a stubbed wire, so overlapping clears can be played out under Node. The
 * helpers come from the page script; only the page state and the socket are supplied here.
 */
function makeClearHarness(wire) {
  assert.match(SCRIPT, /var clearGen = 0;/, 'the harness starts from the page default');
  assert.match(SCRIPT, /var clearSeq = 0;/);
  const source = [
    'var clearGen = 0;',
    'var clearSeq = 0;',
    'function showClearMsg(text) { wire.shown.push(text); }',
    'function sendTo(target, message, timeoutMs) { return wire.send(message); }',
    helperSource('confirmClear'),
    helperSource('clearPkjsCache'),
    helperSource('runClear'),
    helperSource('clearMessage'),
    helperSource('clearResultText'),
    helperSource('adoptClearSeq'),
    helperSource('requestCacheClear'),
    'return { requestCacheClear: requestCacheClear,',
    '  state: function () { return { clearGen: clearGen, clearSeq: clearSeq }; } };',
  ].join('\n');
  return new Function('wire', source)(wire);
}

/** A wire that holds every message until the test resolves or rejects it. */
function heldWire() {
  const wire = { messages: [], shown: [], pending: [] };
  wire.send = (message) => {
    wire.messages.push(message);
    return new Promise((resolve, reject) => { wire.pending.push({ resolve, reject }); });
  };
  return wire;
}

function optionValues(id) {
  const match = PAGE.match(new RegExp('<select id="' + id + '"[^>]*>([\\s\\S]*?)</select>'));
  assert.ok(match, 'select #' + id + ' is missing');
  return Array.from(match[1].matchAll(/<option value="([^"]*)"/g), (m) => m[1]);
}

test('config: the page version matches package.json', () => {
  const version = SCRIPT.match(/var VERSION = '([^']+)'/)[1];
  assert.strictEqual(version, pkg.version);
  assert.strictEqual(version, pkg.pebble.version);
});

test('config: the page says its version is bumped by hand', () => {
  assert.match(PAGE, /VERSION in the script below is not injected by the build/);
});

test('config: the page ids and labels agree with PKJS', () => {
  assert.deepStrictEqual(arrayIn(SCRIPT, 'PAGE_IDS'), arrayIn(PKJS, 'PAGE_IDS'));
  // The config page keeps labels where PKJS keeps the watch letters, so the labels are the
  // only extra check here.
  const labels = SCRIPT.match(/var PAGE_LABELS = \{([\s\S]*?)\};/);
  assert.ok(labels, 'PAGE_LABELS is missing from the config script');
  for (const id of arrayIn(SCRIPT, 'PAGE_IDS')) {
    assert.ok(labels[1].includes(id + ':'), 'PAGE_LABELS covers ' + id);
  }
});

test('config: every metric bit has a label and exactly one group', () => {
  const keys = arrayIn(SCRIPT, 'METRIC_KEYS');
  assert.deepStrictEqual(keys, arrayIn(PKJS, 'METRIC_KEYS'));

  const labels = SCRIPT.match(/var METRIC_LABELS = \{([\s\S]*?)\n  \};/);
  assert.ok(labels, 'METRIC_LABELS is missing from the config script');
  const groups = SCRIPT.match(/var METRIC_GROUPS = \[([\s\S]*?)\n  \];/);
  assert.ok(groups, 'METRIC_GROUPS is missing from the config script');

  for (const key of keys) {
    assert.match(labels[1], new RegExp('\\b' + key + ':'), 'METRIC_LABELS has ' + key);
    const inGroups = groups[1].split("'" + key + "'").length - 1;
    assert.strictEqual(inGroups, 1, key + ' belongs to exactly one stats group');
  }
});

test('config: the metric bits match the plugin as well as PKJS', () => {
  const PLUGIN = fs.readFileSync(path.join(__dirname, '../../src/plugin/index.js'), 'utf8');
  assert.deepStrictEqual(arrayIn(SCRIPT, 'METRIC_KEYS'), arrayIn(PLUGIN, 'METRIC_KEYS'));
});

function objectIn(source, name) {
  const start = source.indexOf('var ' + name + ' = ');
  assert.ok(start >= 0, name + ' is missing');
  const open = source.indexOf('{', start);
  let depth = 0;
  let quote = '';
  let end = -1;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) { end = i + 1; break; }
  }
  assert.ok(end > open, name + ' is malformed');
  return new Function('return ' + source.slice(open, end))();
}

test('config: per-page main stat options agree across config, PKJS and plugin', () => {
  const configStats = objectIn(SCRIPT, 'PAGE_STATS');
  const defaults = objectIn(SCRIPT, 'PAGE_STAT_DEFAULTS');
  assert.deepStrictEqual(configStats, objectIn(PKJS, 'PAGE_STATS'));
  assert.deepStrictEqual(configStats, objectIn(PLUGIN, 'PAGE_STATS'));
  assert.deepStrictEqual(defaults, objectIn(PKJS, 'PAGE_STAT_DEFAULTS'));
  assert.deepStrictEqual(defaults, objectIn(PLUGIN, 'PAGE_STAT_DEFAULTS'));
  assert.deepStrictEqual(arrayIn(SCRIPT, 'PAGE_STAT_KEYS'), arrayIn(PKJS, 'PAGE_STAT_KEYS'));
  assert.deepStrictEqual(arrayIn(SCRIPT, 'TEXTS'), arrayIn(PKJS, 'TEXTS'));
  for (const page of Object.keys(configStats)) {
    assert.ok(configStats[page].includes(defaults[page]), page + ' default is selectable');
    assert.strictEqual(new Set(configStats[page]).size, configStats[page].length,
      page + ' options are distinct');
  }
});

test('config: an invalid main stat falls back on its own', () => {
  const prelude = 'var PAGE_STAT_KEYS = ' + JSON.stringify(arrayIn(SCRIPT, 'PAGE_STAT_KEYS')) + ';\n' +
    'var PAGE_STAT_DEFAULTS = ' + JSON.stringify(objectIn(SCRIPT, 'PAGE_STAT_DEFAULTS')) + ';\n' +
    'var PAGE_STATS = ' + JSON.stringify(objectIn(SCRIPT, 'PAGE_STATS')) + ';\n';
  const { normalisePageStats } = loadWith(prelude, 'normalisePageStats');
  const defaults = objectIn(SCRIPT, 'PAGE_STAT_DEFAULTS');
  assert.deepStrictEqual(normalisePageStats(undefined), defaults);
  assert.deepStrictEqual(normalisePageStats({ today: 'calories', sleep: 'skin_temp', heart: 'hrv', body: 'vo2_max' }),
    { today: 'calories', sleep: 'skin_temp', heart: 'hrv', body: 'vo2_max' });
  assert.deepStrictEqual(normalisePageStats({ today: 'bogus', sleep: 'spo2', heart: 7, body: 'bogus' }),
    { today: 'steps', sleep: 'spo2', heart: 'bpm', body: 'weight' });
  assert.deepStrictEqual(normalisePageStats({ today: 'steps', sleep: 'efficiency', heart: 'hrv', body: 'bogus' }),
    { today: 'steps', sleep: 'efficiency', heart: 'hrv', body: 'weight' });
});

test('config: choosing a main stat enables its reading and unchecking resets it', () => {
  const render = SCRIPT.match(/function renderStats\(\)\s*\{[\s\S]*?\n  \}/)[0];
  assert.match(render, /statRow\.className = 'row look-only'/);
  assert.match(render, /select\.id = group\.statId/);
  assert.match(render, /select\.dataset\.pageStat = group\.page/);
  assert.match(render, /PAGE_STATS\[group\.page\]/);
  assert.match(render, /PAGE_STAT_LABELS\[value\]/);

  const change = SCRIPT.match(/statsEl\.addEventListener\('change',[\s\S]*?\n  \}\);/)[0];
  assert.match(change, /settings\.pageStats\[page\] = input\.value/);
  assert.match(change, /var backing = pageStatMetric\(page, input\.value\)/);
  assert.match(change, /settings\.metrics\[backing\] = true/);
  assert.match(change, /pageStatMetric\(pageKey, choice\) === metric/);
  assert.match(change, /settings\.pageStats\[pageKey\] = PAGE_STAT_DEFAULTS\[pageKey\]/);
  assert.match(change, /pruneOverviewRows\(settings\.overviewRows, settings\.metrics,\s*overviewRowLimit\(\)\)/);

  const detected = SCRIPT.match(/useDetectedBtn\.addEventListener\('click',[\s\S]*?\n  \}\);/)[0];
  assert.match(detected, /var backing = pageStatMetric\(pageKey, choice\)/);
  assert.match(detected, /metrics\[backing\] !== true/);
  assert.match(detected, /pruneOverviewRows\(settings\.overviewRows, settings\.metrics, overviewRowLimit\(\)\)/);
});

test('config: skin temp delta depends on skin temperature and Overview rows prune safely', () => {
  const map = SCRIPT.match(/var OVERVIEW_METRICS = \{([\s\S]*?)\n  \};/)[1];
  const overviewMetrics = {};
  for (const item of map.matchAll(/(\w): '([^']+)'/g)) overviewMetrics[item[1]] = item[2];
  const { pageStatMetric, pruneOverviewRows } = loadWith(
    'var METRIC_KEYS = ' + JSON.stringify(arrayIn(SCRIPT, 'METRIC_KEYS')) + ';\n' +
      'var OVERVIEW_METRICS = ' + JSON.stringify(overviewMetrics) + ';\n',
    'pageStatMetric', 'pruneOverviewRows');

  assert.strictEqual(pageStatMetric('sleep', 'skin_temp_delta'), 'skin_temp');
  assert.strictEqual(pageStatMetric('sleep', 'skin_temp'), 'skin_temp');
  assert.strictEqual(pageStatMetric('today', 'calories'), 'calories');
  assert.strictEqual(pageStatMetric('today', 'steps'), '', 'steps has no optional metric bit');

  assert.strictEqual(pruneOverviewRows('SLHAUFCE', {
    active_minutes: true, active_hours: true, floors: true,
    calories: false, exercise_days: false,
  }, 10), 'SLHAUF');
  assert.strictEqual(pruneOverviewRows('C', { calories: false }, 10), 'S',
    'an empty result falls back to Steps');
  assert.strictEqual(pruneOverviewRows('CZE', { calories: true, exercise_days: true }, 10), 'CE',
    'only rows with enabled metrics stay');
  assert.strictEqual(pruneOverviewRows('SLHAUFCZ', {
    active_minutes: true, active_hours: true, floors: true, calories: true, active_zone_minutes: true,
  }, 4), 'SLHA', 'the row cap still applies');
});

test('config: the PKJS status path applies the watch platform before normalising', () => {
  const handler = SCRIPT.match(/function requestPkjsStatus\(\)[\s\S]*?\n  \}/)[0];
  const platformAt = handler.indexOf('platform = reply.platform');
  const normaliseAt = handler.indexOf('normalise(reply.settings)');
  assert.ok(platformAt >= 0 && normaliseAt > platformAt,
    'Aplite saves must be normalised with the six-row catalogue');
});

test('config: Aplite hides the Workouts stats group and connect attempts can be invalidated', () => {
  assert.match(PAGE, /<h3 class="group" id="statsWorkoutsTitle">Workouts<\/h3>/);
  assert.match(SCRIPT, /var statsWorkoutsTitleEl = \$\('statsWorkoutsTitle'\);/);
  assert.match(SCRIPT, /var statsWorkoutsEl = \$\('statsWorkouts'\);/);
  assert.match(SCRIPT, /statsWorkoutsTitleEl\.hidden = limited;/);
  assert.match(SCRIPT, /statsWorkoutsEl\.hidden = limited;/);

  assert.match(SCRIPT, /var connectGen = 0;/);
  assert.match(SCRIPT, /connectGen \+= 1;/);
  assert.match(SCRIPT, /if \(gen !== connectGen\) return;/);
  const disconnect = SCRIPT.match(
    /disconnectBtn\.addEventListener\('click', function \(\) \{[\s\S]*?\n  \}\);/)[0];
  assert.match(disconnect, /connectGen \+= 1;/);
  assert.match(disconnect, /connecting = false;/);
  assert.match(disconnect, /finishConnect\(\);/);
  assert.match(disconnect, /finishCustomConnect\(\);/);
});

test('config: every select offers exactly the values the script knows', () => {
  const pairs = [
    ['theme', 'THEMES'],
    ['accent', 'ACCENTS'],
    ['textSize', 'TEXTS'],
    ['font', 'FONTS'],
    ['units', 'UNITS'],
    ['swipe', 'SWIPES'],
    ['tap', 'TAPS'],
  ];
  for (const [id, name] of pairs) {
    assert.deepStrictEqual(optionValues(id), arrayIn(SCRIPT, name), name);
  }
});

test('config: the script parses', () => {
  assert.doesNotThrow(() => new Function(SCRIPT));
});

test('config: a queued edit invalidates any save reply still in flight', () => {
  const queue = SCRIPT.match(/function queueSettingsSave\(\)\s*\{[\s\S]*?\n  \}/)[0];
  assert.match(queue, /saveSeq \+= 1/);

  const push = SCRIPT.match(/function pushSettings\(\)\s*\{[\s\S]*?\n  \}/)[0];
  assert.doesNotMatch(push, /saveSeq \+= 1/, 'only an edit moves the generation');
  assert.match(push, /var seq = saveSeq;/);
  assert.strictEqual(push.split('if (seq !== saveSeq) return;').length - 1, 2,
    'both the reply and the rejection are guarded');
});

test('config: a status reply cannot overwrite an unsaved edit', () => {
  const queue = SCRIPT.match(/function queueSettingsSave\(\)\s*\{[\s\S]*?\n  \}/)[0];
  assert.match(queue, /settingsDirty = true/);

  const push = SCRIPT.match(/function pushSettings\(\)\s*\{[\s\S]*?\n  \}/)[0];
  assert.strictEqual(push.split('settingsDirty = false').length - 1, 3,
    'the early return and both settle paths clear it');

  assert.match(SCRIPT,
    /if \(mayApplySettings\(data, settingsDirty, settingsTimer\)\) \{\n      settings = normalise\(data\.settings\);/,
    'a status reply only applies through the pending-edit guard');
  assert.match(SCRIPT, /if \(settingsReady \|\| settingsDirty \|\| settingsTimer\) return;/,
    'the PKJS status fallback respects the same guard');
});

test('config: a status fills the form only when it carries settings and nothing is pending', () => {
  const { mayApplySettings, replyIsReady } = loadHelpers('mayApplySettings', 'replyIsReady');

  assert.strictEqual(replyIsReady({ settings: {} }), true, 'settings-only reply');
  assert.strictEqual(replyIsReady({ devices: ['Watch'] }), false, 'devices-only reply');
  assert.strictEqual(replyIsReady({ detected: { spo2: true } }), false, 'detected only');
  assert.strictEqual(replyIsReady({ connected: false }), false, 'no form data at all');
  assert.strictEqual(replyIsReady(null), false);

  const reply = { settings: {} };
  assert.strictEqual(mayApplySettings(reply, false, 0), true);
  assert.strictEqual(mayApplySettings(reply, true, 0), false, 'an edit is pending');
  assert.strictEqual(mayApplySettings(reply, false, 1), false, 'a save is still queued');
  assert.strictEqual(mayApplySettings({ devices: [] }, false, 0), false, 'nothing to apply');
  assert.strictEqual(mayApplySettings(null, false, 0), false);
});

test('config: the dirty flag only clears after the generation guard', () => {
  const push = SCRIPT.match(/function pushSettings\(\)\s*\{[\s\S]*?\n  \}/)[0];
  const replyBody = push.match(/\.then\(function \(reply\) \{[\s\S]*?\n    \}/)[0];
  const guard = replyBody.indexOf('if (seq !== saveSeq) return;');
  const clear = replyBody.indexOf('settingsDirty = false');
  assert.ok(guard >= 0, 'the generation guard is missing');
  assert.ok(clear > guard, 'a stale reply must not clear settingsDirty');
});

test('config: a stale rejection cannot clear the dirty flag', () => {
  const push = SCRIPT.match(/function pushSettings\(\)\s*\{[\s\S]*?\n  \}/)[0];
  const rejectBody = push.match(/\}, function \(error\) \{[\s\S]*?\n    \}\);/)[0];
  const guard = rejectBody.indexOf('if (seq !== saveSeq) return;');
  const clear = rejectBody.indexOf('settingsDirty = false');
  assert.ok(guard >= 0, 'the rejection path is generation-guarded');
  assert.ok(clear > guard, 'a stale rejection must not clear settingsDirty');
});

test('config: a save that never starts releases the pending flag', () => {
  const push = SCRIPT.match(/function pushSettings\(\)\s*\{[\s\S]*?\n  \}/)[0];
  const early = push.match(/if \(!settingsReady\) \{([\s\S]*?)\n    \}/);
  assert.ok(early, 'the early return is missing');
  assert.match(early[1], /settingsDirty = false/);
});

test('config: a devices-only reply does not make the form editable', () => {
  const { replyIsReady, mayApplySettings } = loadHelpers('mayApplySettings', 'replyIsReady');
  assert.strictEqual(replyIsReady({ devices: ['Watch'] }), false);
  assert.strictEqual(mayApplySettings({ devices: ['Watch'] }, false, 0), false);
  assert.match(SCRIPT, /if \(replyIsReady\(data\)\) settingsReady = true;/);
  assert.match(SCRIPT,
    /saveBtn\.disabled = settingsSaveDisabled\(settingsReady, settingsDirty, settingsTimer\);/,
    'Save uses the shared gate');
});

test('config: the detected-values button waits for the form to be ready', () => {
  assert.match(SCRIPT, /useDetectedBtn\.disabled = !hasPebble \|\| !settingsReady \|\| !hasDetected\(\);/);
  assert.match(SCRIPT, /input\.disabled = !settingsReady;/, 'recreated metric inputs stay gated');
});

test('config: a clear is only done when the bridge confirms it', async () => {
  const { clearPkjsCache } = loadHelpers('confirmClear', 'clearPkjsCache');

  let calls = 0;
  const confirmed = () => { calls += 1; return Promise.resolve({ ok: true, applied: true }); };
  assert.strictEqual(await clearPkjsCache(confirmed), true);
  assert.strictEqual(calls, 1, 'one attempt is enough when it works');

  calls = 0;
  const statusShaped = () => { calls += 1; return Promise.resolve({ ok: true, settings: {} }); };
  assert.strictEqual(await clearPkjsCache(statusShaped), false,
    'an unrelated {ok:true, settings} is not a clear');
  assert.strictEqual(calls, 2, 'and it is retried');

  calls = 0;
  const superseded = () => { calls += 1; return Promise.resolve({ ok: true, applied: false, seq: 9 }); };
  assert.strictEqual(await clearPkjsCache(superseded), false);
  assert.strictEqual(calls, 2, 'a clear PKJS did not apply is retried');

  calls = 0;
  const applied = () => { calls += 1; return Promise.resolve({ ok: true, applied: true, seq: 4 }); };
  assert.strictEqual(await clearPkjsCache(applied), true);

  calls = 0;
  const notOk = () => { calls += 1; return Promise.resolve({ ok: false }); };
  assert.strictEqual(await clearPkjsCache(notOk), false);
  assert.strictEqual(calls, 2, 'ok:false is a failure and is retried');

  calls = 0;
  const empty = () => { calls += 1; return Promise.resolve({}); };
  assert.strictEqual(await clearPkjsCache(empty), false);
  assert.strictEqual(calls, 2, 'an empty reply is not a confirmation');

  calls = 0;
  const missingTarget = () => { calls += 1; return Promise.resolve({ error: 'no target' }); };
  assert.strictEqual(await clearPkjsCache(missingTarget), false);
  assert.strictEqual(calls, 2, 'a resolved {error} is retried once');

  calls = 0;
  const recovers = () => {
    calls += 1;
    return Promise.resolve(calls === 1 ? { error: 'not ready' } : { ok: true, applied: true });
  };
  assert.strictEqual(await clearPkjsCache(recovers), true);
  assert.strictEqual(calls, 2, 'the retry can succeed');

  calls = 0;
  const unreachable = () => { calls += 1; return Promise.reject(new Error('no reply')); };
  assert.strictEqual(await clearPkjsCache(unreachable), false);
  assert.strictEqual(calls, 2);

  calls = 0;
  const throwingBridge = () => { calls += 1; throw new Error('no bridge'); };
  assert.strictEqual(await clearPkjsCache(throwingBridge), false);
  assert.strictEqual(calls, 2, 'a synchronous throw is retried too');
});

test('config: the clear message names the mode, and only a connect clear carries a start', () => {
  const { clearMessage, clearResultText } = loadHelpers('clearMessage', 'clearResultText');

  assert.deepStrictEqual(clearMessage('connect', 3, 1000),
    { type: 'clearCache', mode: 'connect', seq: 3, before: 1000 });
  assert.deepStrictEqual(clearMessage('disconnect', 4),
    { type: 'clearCache', mode: 'disconnect', seq: 4 });

  // A result from an older clear must not overwrite the message of a newer one.
  assert.strictEqual(clearResultText(3, 4, false), null);
  assert.strictEqual(clearResultText(4, 4, false), 'Could not clear cached readings. Try again.');
  assert.strictEqual(clearResultText(4, 4, true), '');
});

test('config: a page behind PKJS adopts its number and retries above it', () => {
  const { adoptClearSeq } = loadHelpers('adoptClearSeq');

  assert.strictEqual(adoptClearSeq(1, { ok: true, applied: false, seq: 5 }), 5,
    'a page reloaded after a clock step back takes PKJS up on its number');
  assert.strictEqual(adoptClearSeq(6, { ok: true, applied: false, seq: 5 }), 6,
    'a number already above PKJS is kept');
  assert.strictEqual(adoptClearSeq(3, { ok: true, applied: true, seq: 3 }), 3,
    'a success does not move the number');
  assert.strictEqual(adoptClearSeq(3, { ok: true }), 3);
  assert.strictEqual(adoptClearSeq(3, null), 3);

  // A mark the page cannot trust is not adopted, so the attempt fails instead of escalating.
  assert.strictEqual(adoptClearSeq(3, { ok: true, applied: false, seq: 2 ** 53 }), 3,
    'an unsafe integer is not a sequence');
  assert.strictEqual(adoptClearSeq(3, { ok: true, applied: false, seq: 6.5 }), 3);
  assert.strictEqual(adoptClearSeq(3, { ok: true, applied: false, seq: 0 }), 3);
  assert.strictEqual(adoptClearSeq(3, { ok: true, applied: false, seq: '9' }), 3);
  assert.strictEqual(adoptClearSeq(3, { ok: true, applied: false, seq: true }), 3);
  assert.strictEqual(adoptClearSeq(3, { ok: true, applied: false }), 3);

  assert.match(SCRIPT, /clearSeq \+= 1;/, 'the wire number only counts up');
  assert.doesNotMatch(SCRIPT, /clearSeq = Math\.max\(clearSeq \+ 1, Date\.now\(\)\);/,
    'it does not depend on the wall clock');
});

test('config: connectStart is captured before the sign-in is sent', () => {
  const handler = SCRIPT.match(/connectBtn\.addEventListener\('click', function \(\) \{[\s\S]*?\n  \}\);/)[0];
  const start = handler.indexOf('var connectStart = Date.now();');
  const sent = handler.indexOf("send({ type: 'connect' }, 270000)");
  assert.ok(start >= 0, 'the sign-in start is captured');
  assert.ok(sent > start, 'and captured before the request goes out');

  const clear = handler.indexOf("requestCacheClear('connect', connectStart)");
  assert.ok(clear > sent, 'the clear runs on the reply, not before');

  const timeout = handler.indexOf('Sign-in failed.');
  assert.ok(timeout > clear, 'the success path owns the clear');
  assert.strictEqual(handler.slice(timeout).includes('requestCacheClear'), false,
    'a timed-out or failed sign-in clears nothing and claims nothing');
});

test('config: both a connect and a disconnect ask the bridge to clear', () => {
  assert.match(SCRIPT, /requestCacheClear\('connect', connectStart\)/);
  assert.match(SCRIPT, /requestCacheClear\('disconnect'\)/);
  assert.match(SCRIPT, /var connectStart = Date\.now\(\);/, 'the sign-in start is captured');
  assert.match(SCRIPT, /sendTo\('pkjs', clearMessage\(mode, clearSeq, before\), 5000\)/,
    'the clear gives up after five seconds');
  assert.match(SCRIPT, /var text = clearResultText\(gen, clearGen, ok\);/,
    'the message is reported through the generation guard');
});

test('config: a clear abandoned by a newer one never retries', async () => {
  const wire = heldWire();
  const clears = makeClearHarness(wire);

  const older = clears.requestCacheClear('connect', 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(wire.messages.map((message) => message.seq), [1]);

  const newer = clears.requestCacheClear('disconnect');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(wire.messages.map((message) => message.seq), [1, 2]);

  // The older clear times out. Its retry must send nothing: a newer clear owns the wire.
  wire.pending[0].reject(new Error('No reply from the plugin.'));
  assert.strictEqual(await older, false);
  assert.strictEqual(wire.messages.length, 2, 'the stale retry was abandoned');
  assert.deepStrictEqual(wire.shown, [], 'the older clear reports nothing');
  assert.deepStrictEqual(clears.state(), { clearGen: 2, clearSeq: 2 });

  wire.pending[1].resolve({ ok: true, applied: true, seq: 2 });
  assert.strictEqual(await newer, true);
});

test('config: a stale clear reply cannot adopt a number into the newer clear', async () => {
  const wire = heldWire();
  const clears = makeClearHarness(wire);

  const older = clears.requestCacheClear('disconnect');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(wire.messages.map((message) => message.seq), [1]);

  const newer = clears.requestCacheClear('connect', 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(wire.messages.map((message) => message.seq), [1, 2]);

  // PKJS answers the older one late and claims to be ahead. Nothing may escalate.
  wire.pending[0].resolve({ ok: true, applied: false, seq: 9 });
  assert.strictEqual(await older, false);
  assert.deepStrictEqual(clears.state(), { clearGen: 2, clearSeq: 2 },
    'the older reply moved no number');
  assert.strictEqual(wire.messages.length, 2, 'no escalated resend');

  wire.pending[1].resolve({ ok: true, applied: true, seq: 2 });
  assert.strictEqual(await newer, true);
  assert.deepStrictEqual(wire.shown, [''], 'only the newer success touches the message line');
});

test('config: an adoption on the retry still gets its own send', async () => {
  const wire = heldWire();
  const clears = makeClearHarness(wire);

  const pending = clears.requestCacheClear('disconnect');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(wire.messages.map((message) => message.seq), [1]);

  // Attempt 1 is lost, so the retry is the send that discovers PKJS's higher number.
  wire.pending[0].reject(new Error('No reply from the plugin.'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(wire.messages.map((message) => message.seq), [1, 2]);

  wire.pending[1].resolve({ ok: true, applied: false, seq: 9 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(wire.messages.map((message) => message.seq), [1, 2, 10],
    'the adopted number still gets sent');

  wire.pending[2].resolve({ ok: true, applied: true, seq: 10 });
  assert.strictEqual(await pending, true);
  assert.deepStrictEqual(wire.shown, [''], 'the clear is reported as done');
});

test('config: adoption never runs past three sends', async () => {
  const wire = heldWire();
  const clears = makeClearHarness(wire);

  const pending = clears.requestCacheClear('disconnect');
  await new Promise((resolve) => setImmediate(resolve));
  wire.pending[0].reject(new Error('No reply from the plugin.'));
  await new Promise((resolve) => setImmediate(resolve));
  wire.pending[1].resolve({ ok: true, applied: false, seq: 9 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(wire.messages.length, 3);

  // The third send is refused too: the clear stops and reports instead of looping.
  wire.pending[2].resolve({ ok: true, applied: false, seq: 30 });
  assert.strictEqual(await pending, false);
  assert.strictEqual(wire.messages.length, 3, 'no fourth send');
  assert.deepStrictEqual(wire.shown, ['Could not clear cached readings. Try again.']);
});

test('config: an adopted send waits while a newer clear owns the line', async () => {
  const wire = heldWire();
  const clears = makeClearHarness(wire);

  const older = clears.requestCacheClear('disconnect');
  await new Promise((resolve) => setImmediate(resolve));
  const newer = clears.requestCacheClear('connect', 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(wire.messages.length, 2);

  // The older clear was lost and its retry adopted PKJS's number, but a newer clear owns the
  // line now, so the extra send must not happen.
  wire.pending[0].reject(new Error('No reply from the plugin.'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(await older, false);
  assert.strictEqual(wire.messages.length, 2, 'no extra send for an abandoned clear');

  wire.pending[1].resolve({ ok: true, applied: true, seq: 2 });
  assert.strictEqual(await newer, true);
});

test('config: a disconnect clears whatever the reply shape', () => {
  const { disconnectNeedsClear } = loadHelpers('disconnectNeedsClear');

  assert.strictEqual(disconnectNeedsClear({}), true, 'a bare reply still clears');
  assert.strictEqual(disconnectNeedsClear(null), true, 'a null reply still clears');
  assert.strictEqual(disconnectNeedsClear(undefined), true);
  assert.strictEqual(disconnectNeedsClear({ connected: true }), true);
  assert.strictEqual(disconnectNeedsClear({ connected: false }), true);
  assert.strictEqual(disconnectNeedsClear({ stepGoal: 9000 }), true);
  assert.strictEqual(disconnectNeedsClear({ error: 'nope' }), false, 'only an error holds it back');

  const handler = SCRIPT.match(
    /disconnectBtn\.addEventListener\('click', function \(\) \{[\s\S]*?\n  \}\);/)[0];
  assert.match(handler, /if \(disconnectNeedsClear\(reply\)\) requestCacheClear\('disconnect'\);/,
    'the handler asks that predicate, not the connected flag');
});

test('config: a sign-in reply decides whether the phone copy is dropped', () => {
  const { connectSucceeded } = loadHelpers('looksLikeStatus', 'connectSucceeded');

  assert.strictEqual(connectSucceeded({ connected: true }), true);
  assert.strictEqual(connectSucceeded({ connected: false }), false, 'not connected, no clear');
  assert.strictEqual(connectSucceeded({ connected: true, error: 'nope' }), false, 'an error wins');
  assert.strictEqual(connectSucceeded({ error: 'nope' }), false);
  assert.strictEqual(connectSucceeded({ connected: false, stepGoal: 9000 }), false);
  assert.strictEqual(connectSucceeded({}), false);
  assert.strictEqual(connectSucceeded(null), false);
});

test('config: only a confirmed sign-in clears the cache', () => {
  const handler = SCRIPT.match(/connectBtn\.addEventListener\('click', function \(\) \{[\s\S]*?\n  \}\);/)[0];
  assert.match(handler,
    /if \(connectSucceeded\(reply\)\) requestCacheClear\('connect', connectStart\);/,
    'the clear is gated on the bridge reporting a connected account');
  assert.match(handler,
    /if \(reply\.connected !== true\) \{ connectError = 'Sign-in did not complete\.';/);

  const rejected = handler.slice(handler.indexOf("}, function (error) {"));
  assert.strictEqual(rejected.includes('requestCacheClear'), false,
    'a failed sign-in keeps whatever cache is already there');
});

test('config: the connected state names the signed-in account', () => {
  assert.match(SCRIPT, /var account = typeof data\.account === 'string' \? data\.account : '';/);
  assert.match(SCRIPT, /'Signed in as ' \+ account/);
});

test('config: a connected session with no refresh credential warns at once', () => {
  assert.match(SCRIPT, /var warning = connectionWarning\(data, Date\.now\(\)\);/);
  assert.match(SCRIPT, /label = "Connected \(won't renew\)";/);
  assert.match(SCRIPT, /Remove access at myaccount\.google\.com\/connections, then connect again\./);
  assert.match(PAGE, /href="https:\/\/myaccount\.google\.com\/connections"/);
});

test('config: the connection warning ignores a status without a refreshable flag', () => {
  const { connectionWarning } = loadHelpers('connectionWarning');
  const now = 10000;
  assert.strictEqual(connectionWarning({ connected: true }, now), '', 'missing flag is not a warning');
  assert.strictEqual(connectionWarning({ connected: true, refreshable: true }, now), '');
  assert.strictEqual(connectionWarning({ connected: true, refreshable: false, expiresAt: now + 1000 }, now), 'noRenew');
  assert.strictEqual(connectionWarning({ connected: true, refreshable: false, expiresAt: now }, now), 'expired');
  assert.strictEqual(connectionWarning({ connected: true, refreshable: false }, now), 'noRenew');
  assert.strictEqual(connectionWarning({ connected: false, refreshable: false }, now), '');
});

test('config: a failed connect error survives the status push that follows it', () => {
  // The plugin pushes a bare status right after the error reply; render must keep showing
  // the reason (for example, no Google Health account linked yet) instead of Not connected.
  assert.match(SCRIPT, /var connectError = '';/);
  assert.match(SCRIPT, /var connectPending = false;/);
  assert.match(SCRIPT, /var connectOk = false;/);
  assert.match(SCRIPT, /var connectTimedOut = false;/);
  assert.match(SCRIPT, /if \(wasPending\) \{\n\s*connectError = short\(reply\.error\);/);
  assert.match(SCRIPT, /if \(wasPendingCustom\) \{\n\s*connectError = short\(reply\.error\);/);
  assert.match(SCRIPT, /connectOk = wasPending && reply\.connected === true;/);
  assert.match(SCRIPT, /connectOk = wasPendingCustom && reply\.connected === true;/);
  // A late reply or rejection after Disconnect must not overwrite the Not connected render:
  // every connect-result setState runs only while the connect is still pending.
  assert.match(SCRIPT, /if \(wasPending\) \{ connectTimedOut = true; connectError = 'Sign-in failed\. ' \+ reason\(error\);/);
  assert.match(SCRIPT, /if \(wasPendingCustom\) \{ connectTimedOut = true; connectError = 'Custom connect failed\. ' \+ reason\(error\);/);
  // Only an expired session with no refresh credential is called expired.
  assert.match(SCRIPT, /var warning = connectionWarning\(data, Date\.now\(\)\);/);
  assert.match(SCRIPT, /var expired = warning === 'expired';/);
  // The sticky reason outranks Connected while a prior account stays signed in.
  assert.match(SCRIPT, /if \(connectError\) \{\n\s*label = expired \? 'Sign-in expired' : 'Error';/);
  assert.match(SCRIPT, /if \(connectOk \|\| connectTimedOut\) \{ connectError = ''; connectOk = false; connectTimedOut = false; \}/);
  assert.doesNotMatch(SCRIPT, /if \(connected\) \{\n\s*connectError = '';/);
  assert.match(SCRIPT, /connectError = short\(reply\.error\);/);
  assert.match(SCRIPT, /else if \(error \|\| connectError\)/);
  assert.match(SCRIPT, /if \(error\) connectError = error;/);
  assert.match(SCRIPT, /setState\(label, error \|\| connectError\);/);
  // Every failure shape sticks its reason, not just reply.error.
  assert.match(SCRIPT, /connectError = 'Sign-in did not complete\.'; lastDetail = connectError; setState\('Error', connectError\);/);
  assert.match(SCRIPT, /connectError = 'Custom connect did not complete\.'; lastDetail = connectError; setState\('Error', connectError\);/);
  assert.match(SCRIPT, /connectError = 'Sign-in failed\. ' \+ reason\(error\);/);
  assert.match(SCRIPT, /connectError = 'Custom connect failed\. ' \+ reason\(error\);/);
  // The success side effects run only for the attempt still pending: a reply that lands
  // after Disconnect must not render, fetch workouts, or clear the watch cache.
  assert.match(SCRIPT, /if \(wasPending\) \{\n\s*render\(reply\);/);
  assert.match(SCRIPT, /if \(connectSucceeded\(reply\)\) requestCacheClear\('connect', connectStart\);/);
  assert.match(SCRIPT, /if \(wasPendingCustom\) \{\n\s*render\(reply\);/);
  assert.match(SCRIPT, /if \(connectSucceeded\(reply\)\) requestCacheClear\('connect', Date\.now\(\)\);/);
});

test('config: the clear result has a visible line', () => {
  assert.match(PAGE, /<p id="clearMsg" class="msg" role="status" aria-live="polite" hidden><\/p>/);
  assert.match(SCRIPT, /var clearMsg = \$\('clearMsg'\);/);
  assert.match(SCRIPT, /clearMsg\.textContent = text;/);
  assert.match(SCRIPT, /clearMsg\.hidden = !text;/);
});

test('config: Save is off whenever the form is not settled', () => {
  const { settingsSaveDisabled } = loadHelpers('settingsSaveDisabled');
  assert.strictEqual(settingsSaveDisabled(true, false, 0), false);
  assert.strictEqual(settingsSaveDisabled(false, false, 0), true, 'form not ready');
  assert.strictEqual(settingsSaveDisabled(true, true, 0), true, 'edit queued');
  assert.strictEqual(settingsSaveDisabled(true, false, 5), true, 'save in flight');
  // The goal handler uses the same gate, so a reply cannot re-enable Save mid-save.
  const goalBody = SCRIPT.match(/saveBtn\.addEventListener\('click', function \(\) \{[\s\S]*?\n  \}\);/)[0];
  assert.strictEqual(goalBody.split('settingsSaveDisabled(').length - 1, 2,
    'both the reply and the rejection re-apply the gate');
});

test('config: a reply after the timeout leaves the failure in place', async () => {
  const { sendTo } = loadHelpers('sendTo');
  let release;
  try {
    globalThis.Pebble = {
      sendMessage() {
        return new Promise((resolve) => { release = resolve; });
      },
    };
    const pending = sendTo('pkjs', {}, 20);
    assert.strictEqual(await pending.then(() => 'ok', () => 'failed'), 'failed');
    release({ ok: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(await pending.then(() => 'ok', () => 'failed'), 'failed',
      'a late reply cannot turn the failure into success');
  } finally {
    delete globalThis.Pebble;
  }
});

test('config: sendTo rejects when the bridge never answers', async () => {
  const { sendTo } = loadHelpers('sendTo');
  try {
    globalThis.Pebble = { sendMessage() { return new Promise(() => {}); } };
    await assert.rejects(sendTo('pkjs', {}, 20), /No reply from the plugin/);
  } finally {
    delete globalThis.Pebble;
  }
});

test('config: an openUrl rejection falls back to the hint', async () => {
  const { openThroughPhone } = loadHelpers('openThroughPhone');
  const hints = [];
  const hint = (href) => hints.push(href);
  const url = 'https://myaccount.google.com/permissions';

  openThroughPhone(url, () => Promise.resolve(true), hint);
  await Promise.resolve();
  assert.deepStrictEqual(hints, [], 'a resolved open shows no hint');

  openThroughPhone(url, () => Promise.reject(new Error('blocked')), hint);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(hints, [url], 'a rejected open shows the hint');

  openThroughPhone(url, () => { throw new Error('no opener'); }, hint);
  assert.deepStrictEqual(hints, [url, url], 'a throwing opener shows the hint');
});

test('config: the link handler is installed before the no-bridge return', () => {
  const handler = SCRIPT.indexOf("document.addEventListener('click'");
  const bail = SCRIPT.indexOf('if (!hasPebble) {');
  assert.ok(handler >= 0 && bail >= 0, 'both are present');
  assert.ok(handler < bail, 'a page without the bridge still gets the URL hint');
});

test('config: a sync throw from sendMessage becomes a rejection', () => {
  assert.match(SCRIPT, /pending = Pebble\.sendMessage\(target, message\);[\s\S]*?\} catch \(error\) \{[\s\S]*?return Promise\.reject\(error\);/);
});

test('config: an hourly-goal edit survives a re-render', () => {
  assert.match(SCRIPT, /if \(document\.activeElement !== hoursGoalEl\) \{/);
});

test('config: nothing can be edited, saved or dragged before the first status reply', () => {
  assert.match(PAGE, /<input id="goal" class="settings-input"/);
  assert.match(SCRIPT,
    /saveBtn\.disabled = settingsSaveDisabled\(settingsReady, settingsDirty, settingsTimer\);/);
  assert.match(SCRIPT, /item\.draggable = settingsReady && id !== 'overview';/);
  assert.match(SCRIPT, /if \(!item \|\| !settingsReady \|\| item\.dataset\.page === 'overview'\) \{\n      dragIndex = -1;/);
});

test('config: an invalid hourly goal is put back, not saved as 9', () => {
  const handler = SCRIPT.match(
    /hoursGoalEl\.addEventListener\('change', function \(\) \{[\s\S]*?\n  \}\);/)[0];
  assert.match(handler, /wholeInRange\(hoursGoalEl\.value, 1, 24, NaN\)/);
  assert.match(handler, /hoursGoalEl\.value = String\(settings\.activeHoursGoal\)/);
  assert.match(handler, /showGoalMsg\('Enter an hourly goal between 1 and 24\.'\)/);
  assert.doesNotMatch(handler, /wholeInRange\(hoursGoalEl\.value, 1, 24, 9\)/);
});

/**
 * The page cannot run under Node, so openableUrl is lifted out of the script and exercised on
 * its own. Everything else about the click handler stays untested here.
 */
test('config: only the two Google account pages are openable URLs', () => {
  const { openableUrl } = loadHelpers('openableUrl');

  assert.strictEqual(openableUrl('https://myaccount.google.com/permissions'), true);
  assert.strictEqual(openableUrl('https://accounts.google.com/signin/v2'), true);
  assert.strictEqual(openableUrl('http://myaccount.google.com/permissions'), false);
  assert.strictEqual(openableUrl('https://myaccount.google.com.evil.test/'), false);
  assert.strictEqual(openableUrl('https://accounts.google.com@evil.test/'), false);
  assert.strictEqual(openableUrl('https://evil.test/?next=myaccount.google.com'), false);
  assert.strictEqual(openableUrl('javascript:open("https://myaccount.google.com")'), false);
  assert.strictEqual(openableUrl(''), false);
  assert.strictEqual(openableUrl(undefined), false);
});

test('config: a link click opens through the phone app only when it can', () => {
  const { linkAction } = loadHelpers('openableUrl', 'openUrlAvailable', 'linkAction');
  const allowed = 'https://myaccount.google.com/permissions';

  try {
    globalThis.Pebble = { openUrl() {} };
    assert.strictEqual(linkAction(allowed, true), 'open', 'allowed URL with a bridge');
    assert.strictEqual(linkAction('https://evil.test/', true), 'hint', 'blocked URL');
    assert.strictEqual(linkAction('https://accounts.google.com@evil.test/', true), 'hint',
      'blocked URL that starts with an allowed host');
  } finally {
    delete globalThis.Pebble;
  }

  assert.strictEqual(linkAction(allowed, true), 'hint', 'a phone app without openUrl');
  assert.strictEqual(linkAction(allowed, false), 'hint', 'no Pebble bridge in the page');
});

/** Like loadHelpers, plus constants the page helpers close over. */
function loadWith(prelude, ...names) {
  const source = prelude + names.map(helperSource).join('\n');
  return new Function(source + '; return { ' + names.join(', ') + ' };')();
}

function defaultOverviewRows() {
  const match = SCRIPT.match(/var OVERVIEW_ROW_DEFAULT = '([^']+)'/);
  assert.ok(match, 'OVERVIEW_ROW_DEFAULT is missing from the config script');
  return match[1];
}

function overviewPrelude(platform) {
  return "var platform = '" + (platform || '') + "';\n" +
    'var OVERVIEW_LETTERS = ' + JSON.stringify(arrayIn(SCRIPT, 'OVERVIEW_LETTERS')) + ';\n' +
    "var OVERVIEW_ROW_DEFAULT = '" + defaultOverviewRows() + "';\n";
}

function letterMap(source) {
  const match = source.match(/var PAGE_LETTER = \{([\s\S]*?)\};/);
  assert.ok(match, 'PAGE_LETTER is missing');
  const map = {};
  for (const item of match[1].matchAll(/(\w+): '([A-Z])'/g)) map[item[1]] = item[2];
  return map;
}

test('config: seven pages with Body before Battery, and old page orders upgrade', () => {
  const ids = arrayIn(SCRIPT, 'PAGE_IDS');
  assert.deepStrictEqual(ids, ['overview', 'today', 'sleep', 'heart', 'body', 'battery', 'workouts']);
  assert.match(SCRIPT, /pages: PAGE_IDS\.slice\(\), hiddenPages: \[\], dots: true, time: true, battery: true,/,
    'the default order is the full page list');
  assert.match(PAGE, /Overview is always first\. Turn the other pages on or off/);

  const { normalisePages } = loadWith(
    'var PAGE_IDS = ' + JSON.stringify(ids) + ';\n', 'validPages', 'normalisePages');

  assert.deepStrictEqual(normalisePages(['heart', 'sleep', 'today', 'overview']),
    ['overview', 'heart', 'sleep', 'today', 'body', 'battery', 'workouts'],
    'a legacy four-page order gains Body, Battery and Workouts and Overview leads');
  assert.deepStrictEqual(normalisePages(['overview', 'today', 'sleep', 'heart', 'battery', 'workouts']),
    ['overview', 'today', 'sleep', 'heart', 'body', 'battery', 'workouts'], 'an old full order gains Body before Battery');
  assert.deepStrictEqual(normalisePages(['battery', 'overview', 'today', 'sleep', 'heart', 'workouts']),
    ['overview', 'body', 'battery', 'today', 'sleep', 'heart', 'workouts'], 'a stored order is re-anchored with Body inserted');

  assert.deepStrictEqual(normalisePages(['heart', 'heart', 'today', 'overview', 'battery', 'workouts']), ids,
    'a duplicate falls back to the default');
  assert.deepStrictEqual(normalisePages(['heart', 'sleep', 'today', 'overview', 'battery', 'x', 'workouts']),
    ids, 'an over-long list falls back to the default');
  assert.deepStrictEqual(normalisePages(['bogus']), ids);
  assert.deepStrictEqual(normalisePages(undefined), ids);
  assert.deepStrictEqual(normalisePages('overview'), ids);
});

test('config: each page has a toggle and Overview is locked first', () => {
  assert.match(PAGE, /Overview is always first\. Turn the other pages on or off/);
  assert.match(SCRIPT, /box\.dataset\.pageToggle = id;/);
  assert.match(SCRIPT, /box\.checked = id === 'overview' \|\| !off;/);
  assert.match(SCRIPT, /box\.disabled = !settingsReady \|\| id === 'overview';/);
  assert.match(SCRIPT, /if \(from === 0 \|\| to <= 0 \|\| from === to/);

  const { normaliseHiddenPages } = loadWith(
    'var PAGE_IDS = ' + JSON.stringify(arrayIn(SCRIPT, 'PAGE_IDS')) + ';\n',
    'normaliseHiddenPages');
  assert.deepStrictEqual(normaliseHiddenPages(['sleep', 'overview', 'battery', 'sleep', 'x', 'workouts']),
    ['sleep', 'battery', 'workouts']);
  assert.deepStrictEqual(normaliseHiddenPages(undefined), []);
});

test('config: a settings save keeps the custom OAuth mode', () => {
  // The page re-sends normalise()'s object; dropping connection here reset a custom
  // client to managed on the next save.
  assert.match(SCRIPT,
    /connection: source\.connection === 'custom' \? 'custom' : 'managed'/);
  assert.match(SCRIPT, /type: 'setSettings'/);
});

test('config: the default page order is OTSHYBW', () => {
  const letters = arrayIn(SCRIPT, 'PAGE_IDS').map((id) => letterMap(PKJS)[id]);
  assert.deepStrictEqual(letters, ['O', 'T', 'S', 'H', 'Y', 'B', 'W']);
  assert.strictEqual(letters.join(''), 'OTSHYBW', 'the default PageOrder is seven letters');
  assert.strictEqual(arrayIn(SCRIPT, 'PAGE_IDS').length, 7);
});

test('config: the page letters and labels agree with PKJS', () => {
  const ids = arrayIn(SCRIPT, 'PAGE_IDS');
  assert.deepStrictEqual(letterMap(PKJS),
    { overview: 'O', today: 'T', sleep: 'S', heart: 'H', body: 'Y', battery: 'B', workouts: 'W' },
    'PKJS letters match the stored PageOrder alphabet');

  const labels = SCRIPT.match(/var PAGE_LABELS = \{([\s\S]*?)\n  \};/);
  assert.ok(labels, 'PAGE_LABELS is missing from the config script');
  const keys = Array.from(labels[1].matchAll(/(\w+): '/g), (match) => match[1]);
  assert.deepStrictEqual(keys, ids, 'PAGE_LABELS covers every page and nothing else');
});

test('config: overview rows default to the catalogue in draw order', () => {
  assert.deepStrictEqual(arrayIn(SCRIPT, 'OVERVIEW_LETTERS'), [
    'S', 'L', 'H', 'A', 'U', 'F', 'C', 'Z', 'E', 'W', 'D', 'O', 'R', 'T', 'M', 'V', 'G', 'Y', 'B',
  ]);
  assert.strictEqual(defaultOverviewRows(), 'SLHAUF');

  const labels = SCRIPT.match(/var OVERVIEW_LABELS = \{([\s\S]*?)\n  \};/);
  assert.ok(labels, 'OVERVIEW_LABELS is missing from the config script');
  const parsed = {};
  for (const item of labels[1].matchAll(/(\w): '([^']+)'/g)) parsed[item[1]] = item[2];
  assert.deepStrictEqual(parsed, {
    S: 'Steps', L: 'Sleep', H: 'Heart', A: 'Active minutes', U: 'Active hours', F: 'Floors',
    C: 'Total calories', Z: 'Active zone minutes', E: 'Exercise days',
    W: 'Workouts (7 days)', D: 'Distance', O: 'Overnight blood oxygen',
    R: 'Respiratory rate', T: 'Skin temp delta', M: 'Resting heart rate', V: 'HRV',
    G: 'Weight', Y: 'VO2 max', B: 'Tracker battery',
  });

  const { normaliseOverviewRows } = loadWith(
    overviewPrelude(), 'overviewLetters', 'normaliseOverviewRows');
  assert.strictEqual(normaliseOverviewRows('SLHAUF'), 'SLHAUF');
  assert.strictEqual(normaliseOverviewRows('SLHAUFCZEW'), 'SLHAUFCZEW');
  assert.strictEqual(normaliseOverviewRows('SLHAUFCZEWD'), 'SLHAUFCZEW', 'ten-row cap');
  assert.strictEqual(normaliseOverviewRows('HLS'), 'HLS', 'a saved order is kept as written');
  assert.strictEqual(normaliseOverviewRows('SSLLHH'), 'SLH', 'a letter counts once');
  assert.strictEqual(normaliseOverviewRows('SLHAUFL'), 'SLHAUF');
  assert.strictEqual(normaliseOverviewRows(''), 'SLHAUF', 'an empty string is not a choice');
  assert.strictEqual(normaliseOverviewRows('XYZ'), 'YZ', 'new letters are valid');
  assert.strictEqual(normaliseOverviewRows('QX'), 'SLHAUF', 'unknown letters are dropped');
  assert.strictEqual(normaliseOverviewRows('slhauf'), 'SLHAUF', 'letters are case-insensitive');
  assert.strictEqual(normaliseOverviewRows('sLhAuf'), 'SLHAUF');
  assert.strictEqual(normaliseOverviewRows(undefined), 'SLHAUF');
  assert.strictEqual(normaliseOverviewRows(['S', 'L']), 'SLHAUF');

  const classic = loadWith(overviewPrelude('aplite'), 'overviewLetters', 'normaliseOverviewRows');
  assert.strictEqual(classic.normaliseOverviewRows('SLHAUF'), 'SLHAUF');
  assert.strictEqual(classic.normaliseOverviewRows('HLSZ'), 'HLS', 'classic drops rows it cannot draw');
  assert.strictEqual(classic.normaliseOverviewRows('SLHAUFCZEWD', 6), 'SLHAUF', 'classic caps at six');
  assert.strictEqual(classic.normaliseOverviewRows('Z'), 'SLHAUF', 'classic falls back when nothing fits');

  assert.match(SCRIPT, /overviewRows: normaliseOverviewRows\(source\.overviewRows, overviewRowLimit\(\)\),/,
    'the normaliser owns the setting');
  assert.match(SCRIPT, /function overviewRowLimit\(\) \{ return platform === 'aplite' \? 6 : 10; \}/);
});

test('config: an overview row can be reordered and the last one cannot be removed', () => {
  const { overviewRowsWith, moveOverviewRow } = loadWith(
    overviewPrelude(), 'overviewLetters', 'overviewRowsWith', 'moveOverviewRow');

  assert.strictEqual(overviewRowsWith('SLHAUF', 'F', true), 'SLHAUF', 'already on');
  assert.strictEqual(overviewRowsWith('SLH', 'F', true), 'SLHF', 'a new row joins last');
  assert.strictEqual(overviewRowsWith('SLHAUF', 'S', false), 'LHAUF');
  assert.strictEqual(overviewRowsWith('SLHAUF', 'Z', true), 'SLHAUFZ', 'new letter joins');
  assert.strictEqual(overviewRowsWith('SLHAUF', 'Q', true), 'SLHAUF', 'unknown letter ignored');
  assert.strictEqual(overviewRowsWith('SLHAUFCZEW', 'D', true), 'SLHAUFCZEW', 'ten-row cap');
  assert.strictEqual(overviewRowsWith('SLHAUF', 'Z', true, 6), 'SLHAUF', 'six-row cap');
  assert.strictEqual(overviewRowsWith('S', 'S', false), 'S', 'the last row stays on');

  const classic = loadWith(overviewPrelude('aplite'), 'overviewLetters', 'overviewRowsWith');
  assert.strictEqual(classic.overviewRowsWith('SLHAUF', 'Z', true, 6), 'SLHAUF',
    'classic cannot add a row it cannot draw');

  assert.strictEqual(moveOverviewRow('SLHAUF', 'S', 1), 'LSHAUF');
  assert.strictEqual(moveOverviewRow('SLHAUF', 'S', -1), 'SLHAUF', 'the first row stays first');
  assert.strictEqual(moveOverviewRow('SLHAUF', 'F', 1), 'SLHAUF', 'the last row stays last');
  assert.strictEqual(moveOverviewRow('SLHAUF', 'F', -1), 'SLHAFU');

  const click = SCRIPT.match(/overviewRowsEl\.addEventListener\('click'[\s\S]*?\n  \}\);/)[0];
  assert.match(click, /moveOverviewRow\(settings\.overviewRows/);
  assert.match(click, /queueSettingsSave\(\);/);

  const change = SCRIPT.match(/overviewRowsEl\.addEventListener\('change'[\s\S]*?\n  \}\);/)[0];
  assert.match(change, /overviewRowsWith\(settings\.overviewRows/);
  assert.match(change, /box\.checked = settings\.overviewRows\.indexOf\(box\.dataset\.row\) >= 0;/,
    'the refused uncheck is put back');
  assert.match(change, /queueSettingsSave\(\);/);
});

test('config: the overview rows editor waits for the form and saves through the queue', () => {
  assert.match(PAGE, /<div id="overviewRows"><\/div>/);
  assert.match(SCRIPT, /var overviewRowsEl = \$\('overviewRows'\);/);
  assert.match(SCRIPT, /renderPageList\(\);\n    renderOverviewRows\(\);/);
  assert.match(SCRIPT, /box\.disabled = !settingsReady;/);
  assert.match(SCRIPT, /button\.disabled = !settingsReady \|\| !on \|\| index === edge;/);
});

test('config: heartbeat animation is on by default', () => {
  assert.match(SCRIPT, /battery: true, heartbeat: true,/);
  assert.match(SCRIPT, /heartbeat: typeof source\.heartbeat === 'boolean' \? source\.heartbeat : true,/);
  assert.match(SCRIPT, /var DEFAULT_SETTINGS = \{[\s\S]*?heartbeat: true/);
});


test('config: a custom OAuth client has its own mode and fields', () => {
  assert.match(PAGE, /<button id="connectionBtn" class="dropdown-btn settings-input"[^>]*aria-haspopup="listbox"/);
  assert.match(PAGE, /<div id="connectionPanel" class="dropdown-panel" role="listbox" hidden>/);
  assert.match(PAGE, /<select id="connection" class="native-select-hidden"/);
  assert.match(PAGE, /<option value="custom">Custom OAuth client<\/option>/);
  assert.match(PAGE, /<div id="customFields" hidden>/);
  assert.match(PAGE, /<input id="clientId" type="text"/);
  assert.match(PAGE, /<input id="clientSecret" type="password"/);
  assert.match(PAGE, /<input id="refreshToken" type="password"/);
  assert.match(PAGE, /<button id="connectCustom"/);
  assert.match(SCRIPT, /function renderConnectionMode\(mode\)/);
  assert.match(SCRIPT, /customFields\.hidden = connectionMode !== 'custom';/);
  assert.match(SCRIPT, /connectBtn\.hidden = connectionMode !== 'managed';/);
});

test('config: connection and device pickers are in-page dropdowns over hidden selects', () => {
  assert.match(PAGE, /<button id="heartDeviceBtn" class="dropdown-btn settings-input"/);
  assert.match(PAGE, /<div id="heartDevicePanel" class="dropdown-panel" role="listbox" hidden>/);
  assert.match(PAGE, /<select id="heartDevice" class="native-select-hidden"/);
  assert.match(SCRIPT, /function wireDropdown\(selectEl, btnEl, panelEl, labelEl\)/);
  assert.match(SCRIPT, /syncDropdown\(connectionEl, connectionPanel, connectionLabel\);/);
  assert.match(SCRIPT, /syncDropdown\(heartDeviceEl, heartDevicePanel, heartDeviceLabel\);/);
  assert.doesNotMatch(PAGE, /var\(--card\)/);
  assert.match(PAGE, /\.dropdown-panel \{[^}]*var\(--surface\)/);
  assert.match(PAGE, /id="connectionBtn" class="dropdown-btn settings-input"/);
  assert.match(PAGE, /id="heartDeviceBtn" class="dropdown-btn settings-input"/);
  assert.match(SCRIPT, /wireDropdown\(connectionEl, connectionBtn, connectionPanel, connectionLabel\)/);
  assert.match(SCRIPT, /wireDropdown\(heartDeviceEl, heartDeviceBtn, heartDevicePanel, heartDeviceLabel\)/);
  assert.match(SCRIPT, /selectEl\.dispatchEvent\(new Event\('change'\)\)/);
  assert.match(SCRIPT, /connectionEl\.addEventListener\('change'/);
  assert.match(SCRIPT, /heartDeviceEl\.addEventListener\('change'/);
  assert.match(SCRIPT, /dispatchEvent\(new Event\('change'\)\)/);
  assert.match(SCRIPT, /Escape/);
  assert.match(SCRIPT, /aria-expanded/);
  const valueSetAt = SCRIPT.indexOf('selectEl.value = option.value;');
  const dispatchAt = SCRIPT.indexOf("dispatchEvent(new Event('change'))");
  assert.ok(valueSetAt >= 0 && dispatchAt > valueSetAt,
    'choosing an option sets the select value before dispatching change');
});

test('config: custom connect sends the three credentials and clears the secrets', () => {
  const handler = SCRIPT.match(
    /connectCustomBtn\.addEventListener\('click', function \(\) \{[\s\S]*?\n  \}\);/)[0];
  assert.match(handler, /type: 'connectCustom', clientId: clientId, clientSecret: clientSecret,/);
  assert.match(handler, /refreshToken: refreshToken/);
  assert.match(handler, /clientSecretEl\.value = '';/);
  assert.match(handler, /refreshTokenEl\.value = '';/);
  assert.match(handler, /if \(connectSucceeded\(reply\)\) requestCacheClear\('connect', Date\.now\(\)\);/);
  const defaults = SCRIPT.match(/var DEFAULT_SETTINGS = \{[\s\S]*?\n  \};/)[0];
  assert.doesNotMatch(defaults, /clientSecret|refreshToken|clientId/,
    'secrets never become settings');
});

test('config: an Aplite watch shows only Theme and hides the other appearance settings and Battery row', () => {
  assert.match(PAGE, /<section class="card" id="overviewCard"/);
  const lookAt = PAGE.indexOf('<div id="lookFields">');
  const themeAt = PAGE.indexOf('<select id="theme"');
  assert.ok(lookAt >= 0 && themeAt >= 0 && themeAt < lookAt,
    'Theme stays visible on Aplite while lookFields is hidden');
  assert.match(SCRIPT, /function applyCaps\(\)/);
  assert.match(SCRIPT, /platform === 'aplite'/);
  assert.match(SCRIPT, /var limited = platform === 'aplite';/);
  assert.match(SCRIPT, /platform === 'aplite' && id === 'battery'\) return;/);
  assert.match(SCRIPT, /lookFields.hidden = limited;/);
  assert.match(PAGE, /<p class="hint" id="presetsHint">Presets set pages, text size and readings\. Fine-tune anything below\.<\/p>/);
  assert.match(SCRIPT, /var presetsHint = \$\('presetsHint'\);/);
  assert.match(SCRIPT, /presetsHint\.textContent = limited/);
  assert.match(SCRIPT, /Presets set pages and readings\. Fine-tune the rest below\./);
  assert.match(PAGE, /\[hidden\] \{ display: none; \}/);
  assert.match(SCRIPT, /heartbeatRow\.hidden = limited;/);
  assert.match(SCRIPT, /gesturesCard\.hidden = limited;/);
  assert.match(SCRIPT, /statRow\.hidden = platform === 'aplite';/);
  assert.ok((SCRIPT.match(/applyCaps\(\)/g) || []).length >= 3,
    'applyCaps runs on load and again on every status reply');
  assert.doesNotMatch(SCRIPT, /overviewCard.hidden/);
});

test('config: the phone settings page has no workout list', () => {
  assert.doesNotMatch(PAGE, /workoutsList|workoutsTitle/);
  assert.doesNotMatch(SCRIPT, /requestWorkouts|renderWorkouts|type: 'workouts'/);
  assert.doesNotMatch(SCRIPT, /workoutDistance|workoutPace|workoutZones/);
});

test('config: the heartbeat checkbox is rendered and saved', () => {
  assert.match(PAGE, /<label for="heartbeat">Heartbeat animation<\/label>/);
  assert.match(PAGE, /<input id="heartbeat" class="settings-input" type="checkbox">/);
  assert.match(SCRIPT, /var heartbeatEl = \$\('heartbeat'\);/);
  assert.match(SCRIPT, /heartbeatEl\.checked = settings\.heartbeat;/);

  const handler = SCRIPT.match(/heartbeatEl\.addEventListener\('change'[\s\S]*?\n  \}\);/)[0];
  assert.match(handler, /settings\.heartbeat = heartbeatEl\.checked;/);
  assert.match(handler, /queueSettingsSave\(\);/);
});

test('config: connection options match the plugin CONNECTIONS', () => {
  const select = PAGE.match(/<select id="connection"[^>]*>([\s\S]*?)<\/select>/)[1];
  const values = [...select.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepStrictEqual(values, arrayIn(PLUGIN, 'CONNECTIONS'));
  assert.deepStrictEqual(values, ['managed', 'custom']);
});

test('config: every id the script queries exists in the page', () => {
  const queried = [...SCRIPT.matchAll(/\$\('([A-Za-z]+)'\)/g)].map((m) => m[1]);
  assert.ok(queried.length >= 40, 'script queries plenty of ids: ' + queried.length);
  for (const id of [...new Set(queried)]) {
    assert.ok(PAGE.includes('id="' + id + '"'), '#' + id + ' present in page');
  }
});


test('config: MIP themes and high contrast are wired in the page', () => {
  assert.match(PAGE, /<option value="auto">Auto \(light day, dark night\)<\/option>/);
  assert.match(PAGE, /<div id="accentRow">/);
  assert.match(PAGE, /<div class="row look-only" id="highContrastRow">/);
  assert.match(PAGE, /<input id="highContrast" type="checkbox" class="settings-input">/);
  const defaults = SCRIPT.match(/var DEFAULT_SETTINGS = \{[\s\S]*?\n  \};/)[0];
  assert.match(defaults, /highContrast: false/);
  assert.match(SCRIPT, /highContrast: source\.highContrast === true/);
  assert.match(SCRIPT, /highContrastEl\.checked = settings\.highContrast === true;/);
  assert.match(SCRIPT, /settings\.highContrast = highContrastEl\.checked === true;/);
  assert.match(SCRIPT, /accentRow\.hidden = limited \|\| platform === 'diorite' \|\| platform === 'flint';/);
});

test('config: style presets apply pages, text and readings', () => {
  assert.match(PAGE, /id="stylePresets"/);
  for (const [name, label] of [['minimal', 'Minimal'], ['classic', 'Classic'], ['bold', 'Bold']]) {
    assert.match(PAGE, new RegExp('data-preset="' + name + '">' + label + '<\\/button>'));
  }
  const presets = SCRIPT.match(/var STYLE_PRESETS = \{[\s\S]*?\n  \};/)[0];
  assert.match(presets, /minimal:/);
  assert.match(presets, /classic:/);
  assert.match(presets, /bold:/);
  assert.match(SCRIPT, /function applyPreset\(name\)/);
  assert.match(SCRIPT, /var next = cloneSettings\(settings\);/);
  assert.match(SCRIPT, /next\.hiddenPages = preset\.hiddenPages\.slice\(\);/);
  assert.match(SCRIPT, /next\.overviewRows = preset\.overviewRows;/);
  assert.match(SCRIPT, /next\.textSize = preset\.textSize;/);
  assert.match(SCRIPT, /next\.metrics = metrics;/);
  assert.match(SCRIPT, /applyPreset\(btn\.dataset\.preset\)/);
});

test('config: presets keep the connection mode and gate matching overview rows', () => {
  assert.match(SCRIPT, /connection: value\.connection/);
  const presets = SCRIPT.match(/var STYLE_PRESETS = \{[\s\S]*?\n  \};/)[0];
  const gated = { A: 'active_minutes', U: 'active_hours', F: 'floors' };
  for (const name of ['minimal', 'classic', 'bold']) {
    const block = presets.match(new RegExp(name + ": \\{[\\s\\S]*?pageStats"))[0];
    const rows = block.match(/overviewRows: '([^']*)'/)[1];
    for (const letter of rows) {
      if (gated[letter]) assert.match(block, new RegExp("'" + gated[letter] + "'"));
    }
  }
});

test('config: connect timeouts fit inside the Pebble app 5-minute config window', () => {
  assert.match(PLUGIN, /var CONNECT_AUTHORIZE_TIMEOUT_MS = 180000;/);
  assert.match(PLUGIN, /var CONNECT_TOTAL_TIMEOUT_MS = 240000;/);
  assert.match(PLUGIN, /var CUSTOM_CONNECT_TOTAL_TIMEOUT_MS = 150000;/);
  assert.match(SCRIPT, /send\(\{ type: 'connect' \}, 270000\)/);
  assert.match(SCRIPT, /send\(\{ type: 'connectCustom',[\s\S]*?\}, 180000\)/);
});

test('config: source and action waits finish inside the Pebble app 20-second timeout', () => {
  assert.match(PLUGIN, /var REFRESH_TIMEOUT_MS = 8000;/);
  assert.match(PLUGIN, /var API_TIMEOUT_MS = 6000;/);
  assert.match(PLUGIN, /var UNITS_TIMEOUT_MS = 3000;/);
  assert.match(PLUGIN, /var REQUEST_BUDGET_MS = 18000;/);
  assert.match(PKJS, /var ACTION_TIMEOUT_MS = 25000;/);
});
