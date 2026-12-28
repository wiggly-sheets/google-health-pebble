// Manifest contract: the source schema, what the plugin emits and what PKJS subscribes to
// must name the same properties. A property missing from package.json never reaches the watch.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const health = require('../../src/plugin/index.js');
const manifest = require('../../package.json');

const source = manifest.pebble.plugin.sources[0];
const declared = Object.keys(source.properties).sort();

// Every reading at once, so buildProperties emits its full property set.
const FULL_VALUES = {
  steps: 8234,
  activeZoneMinutes: 42,
  zoneFatBurn: 18,
  zoneCardio: 16,
  zonePeak: 8,
  sleepMinutes: 412,
  sleepEfficiency: 91,
  sleepLight: 196,
  sleepDeep: 88,
  sleepRem: 104,
  sleepAwake: 40,
  latestHeartRate: 68,
  restingHeartRate: 57,
  distanceM: 5235,
  floors: 12,
  activeMinutes: 45,
  calories: 512,
  respiratoryRate: 145,
  hrv: 42,
  weightG: 72400,
  vo2Max: 443,
  spo2: 955,
  skinTemp: 324,
  skinTempDelta: 8,
  activeHours: 5,
  exerciseDays: 69,
  heartSeries: new Array(24).fill(0),
  heartSource: 'Fitbit Air',
  restingSource: 'Fitbit Air',
};

test('manifest: every emitted property is declared in the source schema', () => {
  const properties = health.buildProperties(
    FULL_VALUES, 10000, 'ok', Date.UTC(2026, 11, 8, 14, 32), 9, 2);
  // Exact equality both ways, and the count pinned so a dropped or extra key is visible.
  assert.strictEqual(declared.length, 38);
  assert.strictEqual(Object.keys(properties).length, 38);
  assert.deepStrictEqual(Object.keys(properties).sort(), declared);
});

test('manifest: the battery and overview properties are declared', () => {
  for (const name of ['battery_level', 'battery_status', 'battery_sync', 'battery_name']) {
    assert.ok(source.properties[name], name + ' is missing from the source schema');
  }
  assert.deepStrictEqual(source.properties.battery_level, ['numericValue', 'shortText']);
  assert.deepStrictEqual(source.properties.battery_status, ['shortText']);
  assert.deepStrictEqual(source.properties.battery_sync, ['timestamp', 'shortText']);
  assert.deepStrictEqual(source.properties.battery_name, ['shortText']);
});

test('manifest: the PKJS subscription matches the declared properties exactly', () => {
  const code = fs.readFileSync(path.join(__dirname, '../../src/pkjs/index.js'), 'utf8');
  const block = code.match(/properties:\s*\[([\s\S]*?)\]/);
  assert.ok(block, 'the subscription property list is missing');
  const subscribed = [...block[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.ok(subscribed.length > 0, 'the subscription property list is empty');

  // Exact equality both ways: a declared property nobody subscribes to never reaches the watch.
  assert.deepStrictEqual(subscribed.slice().sort(), declared);
});

test('manifest: the declared shapes cover what the plugin emits', () => {
  const properties = health.buildProperties(
    FULL_VALUES, 10000, 'ok', Date.UTC(2026, 11, 8, 14, 32), 9, 2);

  assert.deepStrictEqual(source.properties.heart_series, ['longText', 'series.numericValue']);
  assert.ok(properties.heart_series.longText, 'heart_series.longText is emitted');
  assert.ok(properties.heart_series.series.numericValue, 'heart_series.series.numericValue is emitted');

  assert.ok(source.properties.units.includes('numericValue'), 'units declares numericValue');
  assert.ok(properties.units.numericValue, 'units.numericValue is emitted');

  for (const name of declared) {
    const shapes = source.properties[name];
    assert.ok(Array.isArray(shapes) && shapes.length > 0, name + ' declares no shape');
    assert.ok(properties[name], name + ' is emitted for a full sample');
    // Every declared shape path has to exist in what the plugin actually emits.
    for (const shape of shapes) {
      let value = properties[name];
      for (const part of shape.split('.')) value = value && value[part];
      assert.ok(value, name + ' declares ' + shape + ' but the plugin emits none');
    }
  }
});

test('manifest: every AppMessage key PKJS sends is declared in messageKeys', () => {
  const code = fs.readFileSync(path.join(__dirname, '../../src/pkjs/index.js'), 'utf8');
  const keys = manifest.pebble.messageKeys;
  assert.strictEqual(new Set(keys).size, keys.length, 'messageKeys repeats a name');
  for (const key of keys) {
    assert.strictEqual(typeof key, 'string');
    assert.ok(key.length > 0);
  }

  const used = [];
  for (const match of code.matchAll(/var (NUMERIC|TENTHS|THOUSANDTHS|STRINGS) = \{([\s\S]*?)\};/g)) {
    for (const pair of match[2].matchAll(/(\w+):\s*'(\w+)'/g)) used.push(pair[2]);
  }
  assert.ok(used.length > 0, 'the property to key maps are missing');

  const declaredKeys = new Set(keys);
  const missing = used.filter((key) => !declaredKeys.has(key));
  assert.deepStrictEqual(missing, [], 'sent but undeclared: ' + missing.join(', '));

  // Keys PKJS sends outside the numeric maps: the settings envelope and the status line.
  // A watch app key missing here is dropped by the build, so every one is named.
  const sent = ['PageOrder', 'Flags', 'Theme', 'Accent', 'Swipe', 'Tap', 'TextSize', 'Font',
    'Status', 'StatusDetail', 'UpdatedAt', 'BatterySync', 'OverviewRows'];
  for (const name of sent) {
    assert.ok(declaredKeys.has(name), name + ' is missing from messageKeys');
    assert.match(code, new RegExp('\\b' + name + ':'), name + ' is never sent by PKJS');
  }
  for (const name of ['Request', 'Refresh', 'HeartSeries', 'Units', 'EnabledMask',
    'BatteryLevel', 'BatteryStatus', 'BatteryName', 'WatchBlob']) {
    assert.ok(declaredKeys.has(name), name + ' is missing from messageKeys');
  }
  assert.match(code, /payload\.WatchBlob\s*=/, 'WatchBlob is assigned by PKJS');
});

test('manifest: message key IDs stay where the watch expects them', () => {
  // The build assigns IDs in list order, so a key inserted before these renumbers them and
  // silently corrupts the wire contract. Pin the ones the app depends on positionally.
  const keys = manifest.pebble.messageKeys;
  assert.strictEqual(keys[15], 'PageOrder');
  assert.deepStrictEqual(keys.slice(46, 51),
    ['BatteryLevel', 'BatteryStatus', 'BatterySync', 'BatteryName', 'OverviewRows']);
  assert.strictEqual(keys[51], 'WatchBlob');
  assert.strictEqual(keys[52], 'PageStats');
  assert.strictEqual(keys.length, 53);
  // The host-harness stub must carry the same IDs, or health.c host tests drift silently.
  const stub = fs.readFileSync(path.join(__dirname, '../c/stub/pebble.h'), 'utf8');
  keys.forEach((name, index) => {
    const m = stub.match(new RegExp('#define MESSAGE_KEY_' + name + '\\s+(\\d+)'));
    assert.ok(m, 'stub defines MESSAGE_KEY_' + name);
    assert.strictEqual(Number(m[1]), 10000 + index, 'stub MESSAGE_KEY_' + name + ' == 10000 + index');
  });
  assert.strictEqual((stub.match(/#define MESSAGE_KEY_/g) || []).length, 53,
    'stub defines no extra message keys');
});
test('manifest: routing identity agrees across package, plugin and PKJS', () => {
  const uuid = '35824d8f-34cc-4aec-baba-dbda9c043abc';
  assert.strictEqual(manifest.pebble.uuid, uuid);
  assert.strictEqual(manifest.pebble.plugin.uuid, uuid);
  const plugin = fs.readFileSync(path.join(__dirname, '../../src/plugin/index.js'), 'utf8');
  const pkjs = fs.readFileSync(path.join(__dirname, '../../src/pkjs/index.js'), 'utf8');
  assert.match(plugin, new RegExp("PLUGIN_UUID = '" + uuid + "'"));
  assert.match(pkjs, new RegExp("APP_UUID = '" + uuid + "'"));
  assert.strictEqual(source.category, 'googlehealth');
  assert.deepStrictEqual(source.items, ['summary']);
  assert.match(pkjs, /category: 'googlehealth'/);
  assert.match(pkjs, /item: 'summary'/);
  assert.match(plugin, /SOURCE = 'googlehealth\/summary'/);
  const action = manifest.pebble.plugin.actions[0];
  assert.strictEqual(action.name, 'refresh');
  assert.deepStrictEqual(action.targets, ['googlehealth/summary']);
  assert.match(pkjs, /invokeAction\(\{ plugin: APP_UUID, action: 'refresh'/);
  assert.deepStrictEqual(Object.keys(manifest.pebble.plugin.oauth), ['google-health']);
  assert.match(plugin, /OAUTH_SLUG = 'google-health'/);
});
