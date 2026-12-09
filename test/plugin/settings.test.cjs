const test = require('node:test');
const assert = require('node:assert');

const health = require('../../src/plugin/index.js');

function fakeStorage() {
  const items = new Map();
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
    key: (index) => Array.from(items.keys())[index] || null,
    get length() {
      return items.size;
    },
  };
}

const DEFAULTS = {
  pages: ['overview', 'today', 'sleep', 'heart'],
  dots: true,
  time: true,
  battery: true,
  theme: 'auto',
  accent: 'auto',
  textSize: 'regular',
  font: 'bitham',
  heartDevice: '',
  swipe: 'horizontal',
  tap: 'bottom',
  units: 'auto',
  activeHoursGoal: 9,
  metrics: undefined,
};

function heartBody(points) {
  return { dataPoints: points };
}

function sample(device, time, bpm) {
  const point = {
    heartRate: { sampleTime: { physicalTime: time }, beatsPerMinute: String(bpm) },
  };
  if (device) point.dataSource = { device: { displayName: device } };
  return point;
}

function resting(device, year, month, day, bpm) {
  const point = {
    dailyRestingHeartRate: { date: { year, month, day }, beatsPerMinute: String(bpm) },
  };
  if (device) point.dataSource = { device: { displayName: device } };
  return point;
}

test('settings: a missing object becomes the defaults', () => {
  assert.deepStrictEqual(health.normalizeSettings(undefined), DEFAULTS);
  assert.deepStrictEqual(health.normalizeSettings(null), DEFAULTS);
  assert.deepStrictEqual(health.normalizeSettings('nonsense'), DEFAULTS);
});

test('settings: each invalid field falls back without resetting the others', () => {
  const settings = health.normalizeSettings({
    pages: ['heart', 'sleep', 'today', 'overview'],
    dots: false,
    time: 'yes',
    battery: null,
    theme: 'sepia',
    accent: 'blue',
    heartDevice: '  Fitbit Air  ',
  });
  assert.deepStrictEqual(settings.pages, ['heart', 'sleep', 'today', 'overview']);
  assert.strictEqual(settings.dots, false);
  assert.strictEqual(settings.time, true);
  assert.strictEqual(settings.battery, true);
  assert.strictEqual(settings.theme, 'auto');
  assert.strictEqual(settings.accent, 'blue');
  assert.strictEqual(settings.heartDevice, 'Fitbit Air');
});

test('settings: pages must be exactly the four ids, each once', () => {
  for (const pages of [
    ['overview', 'today', 'sleep'],
    ['overview', 'today', 'sleep', 'heart', 'overview'],
    ['overview', 'today', 'sleep', 'sleep'],
    ['overview', 'today', 'sleep', 'steps'],
    'OTSH',
  ]) {
    assert.deepStrictEqual(health.normalizeSettings({ pages }).pages, DEFAULTS.pages);
  }
});

test('settings: read and write share the gh.settings key', () => {
  global.localStorage = fakeStorage();
  try {
    health.writeSettings({ pages: ['sleep', 'heart', 'overview', 'today'], dots: false });
    assert.match(global.localStorage.getItem('gh.settings'), /"sleep","heart","overview","today"/);
    assert.deepStrictEqual(health.readSettings(), {
      ...DEFAULTS,
      pages: ['sleep', 'heart', 'overview', 'today'],
      dots: false,
    });
    global.localStorage.setItem('gh.settings', '{not json');
    assert.deepStrictEqual(health.readSettings(), DEFAULTS);
  } finally {
    delete global.localStorage;
  }
});

test('settings: page order, flags, theme and accent encode for AppMessage', () => {
  const settings = {
    pages: ['heart', 'overview', 'today', 'sleep'],
    dots: true,
    time: false,
    battery: true,
    theme: 'light',
    accent: 'pink',
  };
  assert.strictEqual(health.pageOrderText(settings), 'HOTS');
  assert.strictEqual(health.flagsValue(settings), 5);
  assert.strictEqual(health.themeValue(settings), 2);
  assert.strictEqual(health.accentValue(settings), 5);

  assert.strictEqual(health.pageOrderText(DEFAULTS), 'OTSH');
  assert.strictEqual(health.flagsValue(DEFAULTS), 7);
  assert.strictEqual(health.flagsValue({ dots: false, time: false, battery: false }), 0);
  assert.strictEqual(health.themeValue(DEFAULTS), 0);
  assert.strictEqual(health.accentValue(DEFAULTS), 0);
  assert.strictEqual(health.accentValue({ accent: 'green' }), 2);
  assert.strictEqual(health.accentValue({ accent: 'unknown' }), 0);
  assert.strictEqual(health.textSizeValue(DEFAULTS), 1);
  assert.strictEqual(health.textSizeValue({ textSize: 'compact' }), 0);
  assert.strictEqual(health.textSizeValue({ textSize: 'large' }), 2);
  assert.strictEqual(health.textSizeValue({ textSize: 'huge' }), 1);
  assert.strictEqual(health.textSizeValue(null), 1);
  assert.strictEqual(health.fontValue(DEFAULTS), 1);
  assert.strictEqual(health.fontValue({ font: 'bitham' }), 1);
  assert.strictEqual(health.fontValue({ font: 'roboto' }), 2);
  assert.strictEqual(health.fontValue({ font: 'comic' }), 1);
  assert.strictEqual(health.fontValue(null), 1);
});

test('settings: text size accepts only the three named sizes', () => {
  assert.strictEqual(health.normalizeSettings({ textSize: 'compact' }).textSize, 'compact');
  assert.strictEqual(health.normalizeSettings({ textSize: 'large' }).textSize, 'large');
  for (const textSize of ['Compact', 'big', '', 0, null, ['large'], {}]) {
    assert.strictEqual(health.normalizeSettings({ textSize }).textSize, 'regular');
  }
});

test('settings: font accepts only the three named families', () => {
  assert.strictEqual(health.normalizeSettings({ font: 'bitham' }).font, 'bitham');
  assert.strictEqual(health.normalizeSettings({ font: 'roboto' }).font, 'roboto');
  for (const font of ['LECO', 'serif', '', 0, null, ['bitham'], {}]) {
    assert.strictEqual(health.normalizeSettings({ font }).font, 'bitham');
  }
});

test('settings: swipe and tap take valid values and reject anything else', () => {
  assert.strictEqual(health.normalizeSettings({ swipe: 'vertical' }).swipe, 'vertical');
  assert.strictEqual(health.normalizeSettings({ swipe: 'both', tap: 'off' }).tap, 'off');
  assert.strictEqual(health.normalizeSettings({ tap: 'anywhere' }).tap, 'anywhere');

  for (const swipe of ['Vertical', 'diagonal', '', 1, null, ['both'], {}]) {
    assert.strictEqual(health.normalizeSettings({ swipe }).swipe, 'horizontal');
  }
  for (const tap of ['BOTTOM', 'top', '', 0, null, false, {}]) {
    assert.strictEqual(health.normalizeSettings({ tap }).tap, 'bottom');
  }
});

test('settings: stored settings without swipe or tap keep the defaults', () => {
  global.localStorage = fakeStorage();
  try {
    global.localStorage.setItem('gh.settings', JSON.stringify({
      pages: ['sleep', 'today', 'heart', 'overview'], dots: false, time: true, battery: true,
      theme: 'light', accent: 'green', heartDevice: 'Fitbit Air',
    }));
    assert.deepStrictEqual(health.readSettings(), {
      ...DEFAULTS,
      pages: ['sleep', 'today', 'heart', 'overview'],
      dots: false,
      theme: 'light',
      accent: 'green',
      heartDevice: 'Fitbit Air',
    });
  } finally {
    delete global.localStorage;
  }
});

test('settings: units default to auto and encode for AppMessage', () => {
  assert.strictEqual(health.normalizeSettings({}).units, 'auto');
  assert.strictEqual(health.normalizeSettings({ units: 'metric' }).units, 'metric');
  assert.strictEqual(health.normalizeSettings({ units: 'imperial' }).units, 'imperial');
  assert.strictEqual(health.normalizeSettings({ units: 'nautical' }).units, 'auto');
  assert.strictEqual(health.unitsValue({ units: 'auto' }), 0);
  assert.strictEqual(health.unitsValue({ units: 'metric' }), 1);
  assert.strictEqual(health.unitsValue({ units: 'imperial' }), 2);
  assert.strictEqual(health.unitsValue(DEFAULTS), 0);
});

test('settings: swipe and tap encode as 0-based ints for AppMessage', () => {
  assert.strictEqual(health.swipeValue({ swipe: 'horizontal' }), 0);
  assert.strictEqual(health.swipeValue({ swipe: 'vertical' }), 1);
  assert.strictEqual(health.swipeValue({ swipe: 'both' }), 2);
  assert.strictEqual(health.tapValue({ tap: 'bottom' }), 0);
  assert.strictEqual(health.tapValue({ tap: 'anywhere' }), 1);
  assert.strictEqual(health.tapValue({ tap: 'off' }), 2);

  assert.strictEqual(health.swipeValue(DEFAULTS), 0);
  assert.strictEqual(health.tapValue(DEFAULTS), 0);
  assert.strictEqual(health.swipeValue({ swipe: 'diagonal' }), 0);
  assert.strictEqual(health.tapValue({ tap: 'nowhere' }), 0);
});

test('settings: metrics stays undefined until the first successful fetch', () => {
  assert.strictEqual(health.normalizeSettings(undefined).metrics, undefined);
  assert.strictEqual(health.normalizeSettings({}).metrics, undefined);
  assert.strictEqual(health.normalizeSettings({ metrics: null }).metrics, undefined);
  assert.strictEqual(health.normalizeSettings({ metrics: 'all' }).metrics, undefined);
  assert.strictEqual(health.normalizeSettings({ metrics: [] }).metrics, undefined);
});

test('settings: an existing metrics object is honoured and missing keys become false', () => {
  const metrics = health.normalizeSettings({
    metrics: { distance: true, spo2: true, hrv: 'yes', weight: 1, unknown_key: true },
  }).metrics;
  assert.deepStrictEqual(metrics, {
    distance: true,
    floors: false,
    active_minutes: false,
    calories: false,
    active_zone_minutes: false,
    sleep_stages: false,
    sleep_awake: false,
    respiratory_rate: false,
    spo2: true,
    skin_temp: false,
    resting_heart_rate: false,
    hrv: false,
    weight: false,
    vo2_max: false,
    active_hours: false,
    exercise_days: false,
  });
  assert.strictEqual('unknown_key' in metrics, false);

  const empty = health.normalizeSettings({ metrics: {} }).metrics;
  assert.deepStrictEqual(Object.keys(empty).length, health.METRIC_KEYS.length);
  for (const key of health.METRIC_KEYS) assert.strictEqual(empty[key], false);
});

test('settings: the hourly activity goal defaults to 9 and rejects out-of-range values', () => {
  assert.strictEqual(health.normalizeSettings(undefined).activeHoursGoal, 9);
  assert.strictEqual(health.normalizeSettings({ activeHoursGoal: 0 }).activeHoursGoal, 9);
  assert.strictEqual(health.normalizeSettings({ activeHoursGoal: 99 }).activeHoursGoal, 9);
  assert.strictEqual(health.normalizeSettings({ activeHoursGoal: 1 }).activeHoursGoal, 1);
  assert.strictEqual(health.normalizeSettings({ activeHoursGoal: 24 }).activeHoursGoal, 24);
  assert.strictEqual(health.normalizeSettings({ activeHoursGoal: 5 }).activeHoursGoal, 5);
  assert.strictEqual(health.normalizeSettings({ activeHoursGoal: '7' }).activeHoursGoal, 7);
  assert.strictEqual(health.normalizeSettings({ activeHoursGoal: 8.5 }).activeHoursGoal, 9);
});

test('settings: the EnabledMask bit order follows METRIC_KEYS', () => {
  assert.strictEqual(health.metricsMask(undefined), 0);
  assert.strictEqual(health.metricsMask({}), 0);

  assert.strictEqual(health.metricsMask({ distance: true }), 1);
  assert.strictEqual(health.metricsMask({ floors: true }), 2);
  assert.strictEqual(health.metricsMask({ active_zone_minutes: true }), 1 << 4);
  assert.strictEqual(health.metricsMask({ spo2: true }), 1 << 8);
  assert.strictEqual(health.metricsMask({ hrv: true }), 1 << 11);
  assert.strictEqual(health.metricsMask({ vo2_max: true }), 1 << 13);
  assert.strictEqual(health.metricsMask({ active_hours: true }), 1 << 14);
  assert.strictEqual(health.metricsMask({ exercise_days: true }), 1 << 15);

  const mask = health.metricsMask({
    distance: true, spo2: true, vo2_max: true, floors: false,
  });
  assert.strictEqual(mask, 1 + (1 << 8) + (1 << 13));
});

test('heart filter: the newest sample from the chosen device wins', () => {
  const body = heartBody([
    sample('Fitbit Air', '2026-12-08T14:20:00Z', 70),
    sample('Fitbit Air', '2026-12-08T14:31:00Z', 82),
    sample('Older Band', '2026-12-08T14:35:00Z', 95),
  ]);
  assert.strictEqual(health.parseLatestHeartRate(body, 'Fitbit Air'), 82);
  assert.strictEqual(health.parseHeartSource(body, 'Fitbit Air'), 'Fitbit Air');
  assert.strictEqual(health.parseLatestHeartRate(body, 'Older Band'), 95);
});

test('heart filter: no matching sample is no reading, never zero', () => {
  const body = heartBody([sample('Older Band', '2026-12-08T14:35:00Z', 95)]);
  assert.strictEqual(health.parseLatestHeartRate(body, 'Fitbit Air'), null);
  assert.strictEqual(health.parseHeartSource(body, 'Fitbit Air'), '');
});

test('heart filter: an empty device accepts any sample', () => {
  const body = heartBody([
    sample('Fitbit Air', '2026-12-08T14:31:00Z', 82),
    sample('Older Band', '2026-12-08T14:35:00Z', 95),
  ]);
  assert.strictEqual(health.parseLatestHeartRate(body, ''), 95);
});

test('resting filter: the newest matching date wins and its source follows', () => {
  const body = heartBody([
    resting('Fitbit Air', 2026, 12, 7, 61),
    resting('Fitbit Air', 2026, 12, 8, 57),
    resting('Older Band', 2026, 12, 9, 66),
  ]);
  assert.strictEqual(health.parseRestingHeartRate(body, 'Fitbit Air'), 57);
  assert.strictEqual(health.parseRestingSource(body, 'Fitbit Air'), 'Fitbit Air');
  assert.strictEqual(health.parseRestingHeartRate(body, 'Missing'), null);
  assert.strictEqual(health.parseRestingSource(body, 'Missing'), '');
});

test('devices: names are trimmed, deduplicated, sorted and blanks ignored', () => {
  const body = heartBody([
    sample('Fitbit Air', '2026-12-08T14:31:00Z', 82),
    sample('  Fitbit Air  ', '2026-12-08T14:30:00Z', 80),
    sample('Older Band', '2026-12-08T14:29:00Z', 78),
    sample('', '2026-12-08T14:28:00Z', 76),
    { heartRate: { beatsPerMinute: '70' } },
  ]);
  assert.deepStrictEqual(health.collectDevices(body), ['Fitbit Air', 'Older Band']);
  assert.deepStrictEqual(health.collectDevices({ dataPoints: [] }), []);
  assert.deepStrictEqual(health.collectDevices(null), []);
});

test('devices: the seen list round-trips through localStorage', () => {
  global.localStorage = fakeStorage();
  try {
    health.saveDevices(['Fitbit Air', 'Older Band']);
    assert.deepStrictEqual(health.readDevices(), ['Fitbit Air', 'Older Band']);
    global.localStorage.setItem('gh.devices', '{"not":"an array"}');
    assert.deepStrictEqual(health.readDevices(), []);
    global.localStorage.setItem('gh.devices', '["Fitbit Air", "", 3]');
    assert.deepStrictEqual(health.readDevices(), ['Fitbit Air']);
  } finally {
    delete global.localStorage;
  }
});

test('cache key: the heart device changes the key within one day', () => {
  const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
  assert.strictEqual(health.cacheKey(now), 'gh.summary:2026-12-08');
  assert.strictEqual(health.cacheKey(now, ''), 'gh.summary:2026-12-08');
  assert.strictEqual(health.cacheKey(now, 'Fitbit Air'), 'gh.summary:2026-12-08:Fitbit Air');
  assert.notStrictEqual(health.cacheKey(now, 'Fitbit Air'), health.cacheKey(now, 'Older Band'));
});

test('cache: a payload saved for one device is not served for another', () => {
  global.localStorage = fakeStorage();
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const value = { values: { latestHeartRate: 82 }, updatedAtMs: now };
    health.cacheWrite(health.cacheKey(now, 'Fitbit Air'), value, now);
    assert.deepStrictEqual(health.getCached(health.cacheKey(now, 'Fitbit Air'), now, false), value);
    assert.strictEqual(health.getCached(health.cacheKey(now, 'Older Band'), now, false), null);
  } finally {
    delete global.localStorage;
  }
});
