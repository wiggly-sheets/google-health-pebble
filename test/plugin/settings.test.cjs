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

// Token bundles live in one secure-storage key per account epoch: gh.tokens.v1.<epoch>.
function seedTokens(items, bundle, epoch) {
  const key = 'gh.tokens.v1.' + (epoch === undefined ? health.accountEpoch() : epoch);
  items.set(key, JSON.stringify({ accessToken: '', brokerRefresh: '', expiresAt: 0, ...bundle }));
}

function storedTokens(items, epoch) {
  const key = 'gh.tokens.v1.' + (epoch === undefined ? health.accountEpoch() : epoch);
  return items.has(key) ? JSON.parse(items.get(key)) : null;
}

/** Every cached summary key currently stored, whichever date or device it names. */
function cacheKeys() {
  const keys = [];
  for (let i = 0; i < global.localStorage.length; i += 1) {
    const key = global.localStorage.key(i);
    if (key && key.indexOf('gh.summary:') === 0) keys.push(key);
  }
  return keys;
}

/** Every access token held somewhere in the store, whichever epoch it sits under. */
function tokenValues(items) {
  return [...items.values()]
    .map((raw) => {
      try {
        return JSON.parse(raw).accessToken;
      } catch (e) {
        return '';
      }
    })
    .filter(Boolean);
}

const DEFAULTS = {
  pages: ['overview', 'today', 'sleep', 'heart', 'body', 'battery', 'workouts'],
  hiddenPages: [],
  dots: true,
  time: true,
  battery: true,
  heartbeat: true,
  theme: 'auto',
  accent: 'auto',
  textSize: 'regular',
  font: 'bitham',
  connection: 'managed',
  heartDevice: '',
  swipe: 'horizontal',
  tap: 'bottom',
  units: 'auto',
  activeHoursGoal: 9,
  overviewRows: 'SLHAUF',
  metrics: undefined,
  pageStats: { today: 'steps', sleep: 'sleep', heart: 'bpm', body: 'weight' },
  highContrast: false,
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
    heartbeat: 'yes',
    overviewRows: ['S'],
    theme: 'sepia',
    accent: 'blue',
    heartDevice: '  Fitbit Air  ',
  });
  assert.deepStrictEqual(settings.pages, ['overview', 'heart', 'sleep', 'today', 'body', 'battery', 'workouts']);
  assert.strictEqual(settings.dots, false);
  assert.strictEqual(settings.time, true);
  assert.strictEqual(settings.battery, true);
  assert.strictEqual(settings.heartbeat, true);
  assert.strictEqual(settings.overviewRows, 'SLHAUF');
  assert.strictEqual(settings.theme, 'auto');
  assert.strictEqual(settings.accent, 'blue');
  assert.strictEqual(settings.heartDevice, 'Fitbit Air');
});

test('settings: pages must be exactly the seven ids, each once', () => {
  assert.deepStrictEqual(health.normalizeSettings({}).pages, DEFAULTS.pages);
  assert.deepStrictEqual(
    health.normalizeSettings({ pages: ['battery', 'heart', 'today', 'overview', 'sleep', 'workouts'] }).pages,
    ['overview', 'body', 'battery', 'heart', 'today', 'sleep', 'workouts']);

  for (const pages of [
    ['overview', 'today', 'sleep'],
    ['overview', 'today', 'sleep', 'heart', 'overview'],
    ['overview', 'today', 'sleep', 'heart', 'sleep'],
    ['overview', 'today', 'sleep', 'steps'],
    ['overview', 'today', 'sleep', 'heart', 'battery', 'battery', 'workouts'],
    ['overview', 'today', 'sleep', 'steps', 'battery', 'workouts'],
    'OTSHBW',
  ]) {
    assert.deepStrictEqual(health.normalizeSettings({ pages }).pages, DEFAULTS.pages);
  }
});

test('settings: a four-page order saved before the Battery page upgrades in place', () => {
  // Appended, never reset: the user's own arrangement survives.
  assert.deepStrictEqual(
    health.normalizeSettings({ pages: ['sleep', 'heart', 'overview', 'today'] }).pages,
    ['overview', 'sleep', 'heart', 'today', 'body', 'battery', 'workouts']);
  assert.deepStrictEqual(health.normalizeSettings({ pages: ['today', 'overview', 'sleep', 'heart'] }).pages,
    ['overview', 'today', 'sleep', 'heart', 'body', 'battery', 'workouts']);
  // Four ids that are not the legacy set are not an old order, so the fallback wins.
  for (const pages of [
    ['overview', 'today', 'sleep', 'battery', 'workouts', 'bogus'],
    ['overview', 'today', 'sleep', 'sleep'],
    ['overview', 'today', 'sleep', 'steps'],
  ]) {
    assert.deepStrictEqual(health.normalizeSettings({ pages }).pages, DEFAULTS.pages, pages.join());
  }
});

test('settings: hidden pages shorten the order but never hide Overview', () => {
  const settings = health.normalizeSettings({
    hiddenPages: ['sleep', 'overview', 'battery', 'sleep', 'bogus', 'workouts'],
  });
  assert.deepStrictEqual(settings.hiddenPages, ['sleep', 'battery', 'workouts']);

  for (const hiddenPages of ['sleep', 1, null, {}, true]) {
    assert.deepStrictEqual(health.normalizeSettings({ hiddenPages }).hiddenPages, []);
  }
});

test('settings: read and write share the gh.settings key', () => {
  global.localStorage = fakeStorage();
  try {
    health.writeSettings({ pages: ['sleep', 'heart', 'overview', 'today'], dots: false });
    assert.match(global.localStorage.getItem('gh.settings'),
      /"overview","sleep","heart","today","body","battery"/);
    assert.deepStrictEqual(health.readSettings(), {
      ...DEFAULTS,
      pages: ['overview', 'sleep', 'heart', 'today', 'body', 'battery', 'workouts'],
      dots: false,
    });
    global.localStorage.setItem('gh.settings', '{not json');
    assert.deepStrictEqual(health.readSettings(), DEFAULTS);
  } finally {
    delete global.localStorage;
  }
});

test('settings: text size accepts only the five named sizes', () => {
  assert.strictEqual(health.normalizeSettings({ textSize: 'compact' }).textSize, 'compact');
  assert.strictEqual(health.normalizeSettings({ textSize: 'large' }).textSize, 'large');
  assert.strictEqual(health.normalizeSettings({ textSize: 'xlarge' }).textSize, 'xlarge');
  assert.strictEqual(health.normalizeSettings({ textSize: 'huge' }).textSize, 'huge');
  for (const textSize of ['Compact', 'big', '', 0, null, ['large'], {}]) {
    assert.strictEqual(health.normalizeSettings({ textSize }).textSize, 'regular');
  }
});

test('settings: each page headline stat validates on its own and packs to nibbles', () => {
  assert.deepStrictEqual(health.normalizeSettings({}).pageStats,
    { today: 'steps', sleep: 'sleep', heart: 'bpm', body: 'weight' });
  assert.deepStrictEqual(health.normalizeSettings({
    pageStats: { today: 'calories', sleep: 'efficiency', heart: 'hrv', body: 'vo2_max' },
  }).pageStats, { today: 'calories', sleep: 'efficiency', heart: 'hrv', body: 'vo2_max' });
  assert.deepStrictEqual(health.normalizeSettings({
    pageStats: { today: 'bogus', sleep: 'spo2', heart: 7, body: 'bogus' },
  }).pageStats, { today: 'steps', sleep: 'spo2', heart: 'bpm', body: 'weight' });
  assert.deepStrictEqual(health.normalizeSettings({ pageStats: 'steps' }).pageStats,
    { today: 'steps', sleep: 'sleep', heart: 'bpm', body: 'weight' });
  assert.strictEqual(health.pageStatsValue({}), 0);
  assert.strictEqual(health.pageStatsValue({ today: 'calories', sleep: 'efficiency', heart: 'hrv', body: 'vo2_max' }),
    4 | (1 << 4) | (2 << 8) | (1 << 12));
  assert.strictEqual(health.pageStatsValue({ today: 'nope', sleep: 'spo2', heart: 'weight', body: 'vo2_max' }),
    0 | (4 << 4) | (1 << 12));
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
      pages: ['overview', 'sleep', 'today', 'heart', 'body', 'battery', 'workouts'],
      dots: false,
      theme: 'light',
      accent: 'green',
      heartDevice: 'Fitbit Air',
    });
  } finally {
    delete global.localStorage;
  }
});

test('settings: heartbeat defaults on and sets bit 8', () => {
  assert.strictEqual(health.normalizeSettings({}).heartbeat, true);
  assert.strictEqual(health.normalizeSettings({ heartbeat: false }).heartbeat, false);
  for (const heartbeat of ['no', 0, 1, null, {}, []]) {
    assert.strictEqual(health.normalizeSettings({ heartbeat }).heartbeat, true, String(heartbeat));
  }
});

test('settings: overview rows keep the known letters once, in the order given', () => {
  assert.strictEqual(health.normalizeSettings({}).overviewRows, 'SLHAUF');
  assert.strictEqual(health.normalizeSettings({ overviewRows: 'FUALHS' }).overviewRows, 'FUALHS');
  assert.strictEqual(health.normalizeSettings({ overviewRows: 'SH' }).overviewRows, 'SH');
  assert.strictEqual(health.normalizeSettings({ overviewRows: 'SSHH' }).overviewRows, 'SH');
  assert.strictEqual(health.normalizeSettings({ overviewRows: 'SHX' }).overviewRows, 'SH');
  assert.strictEqual(health.normalizeSettings({ overviewRows: 'sh' }).overviewRows, 'SH');
  assert.strictEqual(health.normalizeSettings({ overviewRows: 'CZEWDO' }).overviewRows, 'CZEWDO');
  assert.strictEqual(health.normalizeSettings({ overviewRows: 'SLHAUFCZEW' }).overviewRows,
    'SLHAUFCZEW');
  assert.strictEqual(health.normalizeSettings({ overviewRows: 'SLHAUFCZEWD' }).overviewRows,
    'SLHAUFCZEW', 'ten-row cap');
  assert.strictEqual(health.normalizeSettings({ overviewRows: 'XYZ' }).overviewRows, 'YZ');

  for (const overviewRows of ['', 'QX', 0, null, true, ['S'], {}]) {
    assert.strictEqual(health.normalizeSettings({ overviewRows }).overviewRows, 'SLHAUF',
      String(overviewRows));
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
    assert.deepStrictEqual(health.getCached(health.cacheKey(now, 'Fitbit Air'), now, false),
      { value: value, stale: false });
    assert.strictEqual(health.getCached(health.cacheKey(now, 'Older Band'), now, false), null);
  } finally {
    delete global.localStorage;
  }
});

test('devices: a page with no device never shrinks the stored list', () => {
  global.localStorage = fakeStorage();
  try {
    health.saveDevices(['Fitbit Air']);
    health.saveDevices([]);
    assert.deepStrictEqual(health.readDevices(), ['Fitbit Air']);
    health.saveDevices(['Older Band', 'Fitbit Air']);
    assert.deepStrictEqual(health.readDevices(), ['Fitbit Air', 'Older Band']);
  } finally {
    delete global.localStorage;
  }
});

test('devices: the stored list caps at 32 names', () => {
  global.localStorage = fakeStorage();
  try {
    const names = [];
    for (let i = 0; i < 40; i += 1) names.push('Band ' + String(i).padStart(2, '0'));
    health.saveDevices(names);
    assert.strictEqual(health.readDevices().length, 32);
  } finally {
    delete global.localStorage;
  }
});

test('settings: the heart device keeps its full name; the watch string is shortened', () => {
  const name = 'Fitbit Charge 7 Super Long Device Name Edition';
  assert.ok(name.length > 40);
  const settings = health.normalizeSettings({ heartDevice: '  ' + name + '  ' });
  assert.strictEqual(settings.heartDevice, name.slice(0, 64));

  const body = heartBody([sample(name, '2026-12-08T14:31:00Z', 82)]);
  assert.strictEqual(health.parseHeartSource(body, name), name.slice(0, 20));
});

test('cache: a partial summary is cached and stays stale on the next read', () => {
  global.localStorage = fakeStorage();
  try {
    const now = Date.now();
    const value = { values: { steps: 5 }, updatedAtMs: now };
    health.cacheWrite(health.cacheKey(now), value, now, true);
    assert.deepStrictEqual(health.getCached(health.cacheKey(now), now + 1000, false),
      { value: value, stale: true });
  } finally {
    delete global.localStorage;
  }
});

test('settings: only a fetch-affecting change needs the cached summary dropped', () => {
  const base = health.normalizeSettings({});
  assert.strictEqual(health.needsRefetch(base, base), false);

  const display = {
    ...base,
    pages: ['sleep', 'today', 'heart', 'overview'],
    theme: 'light',
    units: 'metric',
    textSize: 'large',
    swipe: 'both',
    tap: 'off',
    activeHoursGoal: 5,
  };
  assert.strictEqual(health.needsRefetch(base, display), false);

  assert.strictEqual(health.needsRefetch(base, { ...base, heartDevice: 'Fitbit Air' }), true);

  const known = health.normalizeSettings({ metrics: { spo2: true } });
  assert.strictEqual(health.needsRefetch(known, { ...known, theme: 'light' }), false);
  assert.strictEqual(health.needsRefetch(base, known), true);
  assert.strictEqual(health.needsRefetch(known, health.normalizeSettings({})), true);

  const off = health.normalizeSettings({ metrics: {} });
  // Sleep stages come with the sleep request, so their bit alone must not drop the cache.
  // exercise_days derives from the always-run exercise request, so its bit alone must not drop the cache either.
  for (const key of ['sleep_stages', 'sleep_awake', 'exercise_days']) {
    const on = health.normalizeSettings({ metrics: { [key]: true } });
    assert.strictEqual(health.needsRefetch(off, on), false, key);
  }
  // These gate a request, so a change must refetch.
  for (const key of ['active_zone_minutes', 'resting_heart_rate', 'distance', 'floors',
    'active_minutes', 'calories', 'respiratory_rate', 'hrv', 'spo2', 'skin_temp', 'weight',
    'vo2_max', 'active_hours']) {
    const on = health.normalizeSettings({ metrics: { [key]: true } });
    assert.strictEqual(health.needsRefetch(off, on), true, key);
  }
});

test('settings: an account switch clears account state and keeps display preferences', () => {
  global.localStorage = fakeStorage();
  try {
    health.writeSettings({
      theme: 'light', activeHoursGoal: 7, heartDevice: 'Fitbit Air', metrics: { spo2: true },
    });
    global.localStorage.setItem('gh.devices', JSON.stringify(['Fitbit Air']));
    global.localStorage.setItem('gh.detected', JSON.stringify({ spo2: true }));
    const now = Date.now();
    health.cacheWrite(health.cacheKey(now), { values: { steps: 5 }, updatedAtMs: now }, now, false);

    health.clearAccountState();

    const settings = health.readSettings();
    assert.strictEqual(settings.theme, 'light');
    assert.strictEqual(settings.activeHoursGoal, 7);
    assert.strictEqual(settings.heartDevice, '');
    assert.strictEqual(settings.metrics, undefined);
    assert.deepStrictEqual(health.readDevices(), []);
    assert.strictEqual(global.localStorage.getItem('gh.detected'), null);
    assert.deepStrictEqual(cacheKeys(), [], 'every cached summary is gone');
  } finally {
    delete global.localStorage;
  }
});

test('tokens: a refresh response without broker_refresh keeps the stored broker', async () => {
  const items = new Map();
  global.Pebble = tokenPebble(items);
  global.localStorage = fakeStorage();
  try {
    const epoch = health.accountEpoch();
    seedTokens(items, { accessToken: 'old', brokerRefresh: 'keep-me', expiresAt: 4321, accountEmail: 'first@example.com' });

    const before = Date.now();
    const kept = health.bundleFromResponse({ access_token: 'fresh' }, storedTokens(items));
    assert.deepStrictEqual({ ...kept, expiresAt: undefined },
      { accessToken: 'fresh', brokerRefresh: 'keep-me', expiresAt: undefined, accountEmail: 'first@example.com' });
    assert.ok(kept.expiresAt >= before + 3600000 && kept.expiresAt <= Date.now() + 3600000,
      'a response without expires_in gets the default one-hour expiry');

    const rotated = health.bundleFromResponse(
      { access_token: 'fresh2', broker_refresh: 'rotated', expires_in: 3600 },
      storedTokens(items));
    assert.strictEqual(rotated.brokerRefresh, 'rotated');
    assert.strictEqual(rotated.accountEmail, 'first@example.com', 'a refresh response keeps the account line');
    assert.ok(rotated.expiresAt > Date.now(), 'the expiry travels inside the bundle');

    await health.writeTokenBundle(epoch, rotated);
    assert.deepStrictEqual(await health.readTokenBundle(epoch), rotated);
    assert.strictEqual(items.size, 1, 'a bundle is one key, however many fields it holds');
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('units: the preference text maps only mi and km', () => {
  const reply = (text) => ({
    instances: [{ properties: { distance: { shortText: { text } } } }],
  });
  assert.strictEqual(health.unitsFromPreference(reply('km')), 1);
  assert.strictEqual(health.unitsFromPreference(reply('mi')), 2);
  assert.strictEqual(health.unitsFromPreference(reply('KM')), 1);
  assert.strictEqual(health.unitsFromPreference(reply('furlongs')), 0);
  assert.strictEqual(health.unitsFromPreference({}), 0);
  assert.strictEqual(health.unitsFromPreference(null), 0);
});

test('units: an explicit setting wins and auto reads the watch preference', async () => {
  assert.strictEqual(await health.resolveUnits({ units: 'metric' }), 1);
  assert.strictEqual(await health.resolveUnits({ units: 'imperial' }), 2);
  assert.strictEqual(await health.resolveUnits(health.normalizeSettings({})), 0);

  global.Pebble = {
    readSource: async () => ({
      instances: [{ properties: { distance: { shortText: { text: 'mi' } } } }],
    }),
  };
  try {
    assert.strictEqual(await health.resolveUnits({ units: 'auto' }), 2);
    global.Pebble.readSource = async () => {
      throw { code: 'UNSUPPORTED' };
    };
    assert.strictEqual(await health.resolveUnits({ units: 'auto' }), 0);
  } finally {
    delete global.Pebble;
  }
});

test('properties: units encode as 0 auto, 1 metric, 2 imperial', () => {
  const auto = health.buildProperties({ steps: 1 }, 10000, 'ok', Date.now(), 9, 0);
  assert.deepStrictEqual(auto.units.numericValue, { value: 0, max: 2 });
  assert.strictEqual(auto.units.shortText.text, 'auto');

  const metric = health.buildProperties({ steps: 1 }, 10000, 'ok', Date.now(), 9, 1);
  assert.strictEqual(metric.units.shortText.text, 'metric');

  const imperial = health.buildProperties({ steps: 1 }, 10000, 'ok', Date.now(), 9, 2);
  assert.strictEqual(imperial.units.shortText.text, 'imperial');
});

/** Load a fresh plugin instance behind a fake Pebble so its registered handlers are callable. */
function loadPlugin(handlers) {
  const file = require.resolve('../../src/plugin/index.js');
  delete require.cache[file];
  handlers.oauthCalls = [];
  const oauthStub = handlers.oauth || {};
  global.Pebble = {
    secureStorage: handlers.storage || {
      getItem: async (key) => (handlers.items.has(key) ? handlers.items.get(key) : null),
      setItem: async (key, value) => { handlers.items.set(key, String(value)); },
      removeItem: async (key) => { handlers.items.delete(key); },
    },
    readSource: handlers.readSource,
    registerSourceHandler: (fn) => { handlers.source = fn; },
    registerActionHandler: (fn) => { handlers.action = fn; },
    registerConfigHandler: (fn) => { handlers.config = fn; },
    refreshSources: (sources) => { handlers.refreshes += 1; (handlers.refreshSourcesArgs = handlers.refreshSourcesArgs || []).push(sources); },
    sendConfigMessage: () => {},
    oauth: {
      authorize: function () { var args = Array.prototype.slice.call(arguments); handlers.oauthCalls.push(['authorize'].concat(args)); return oauthStub.authorize ? oauthStub.authorize.apply(null, args) : Promise.resolve({}); },
      refresh: function () { var args = Array.prototype.slice.call(arguments); handlers.oauthCalls.push(['refresh'].concat(args)); return oauthStub.refresh ? oauthStub.refresh.apply(null, args) : Promise.resolve({}); },
    },
  };
  require('../../src/plugin/index.js');
  delete require.cache[file];
}

test('devices: a name longer than 64 characters is capped where it is stored and matched', () => {
  global.localStorage = fakeStorage();
  const name = 'Band ' + 'X'.repeat(70);
  const capped = name.slice(0, 64);
  const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
  try {
    health.saveDevices([name]);
    assert.deepStrictEqual(health.readDevices(), [capped]);
    assert.strictEqual(health.normalizeSettings({ heartDevice: name }).heartDevice, capped);

    const body = heartBody([sample(name, '2026-12-08T14:31:00Z', 82)]);
    assert.strictEqual(health.parseLatestHeartRate(body, capped), 82);
    assert.strictEqual(health.parseHeartSource(body, capped), capped.slice(0, 20));

    const restingBody = heartBody([resting(name, 2026, 12, 8, 57)]);
    assert.strictEqual(health.parseRestingHeartRate(restingBody, capped), 57);
    assert.strictEqual(health.parseRestingSource(restingBody, capped), capped.slice(0, 20));

    const series = {
      dataPoints: [sample(name, new Date(2026, 11, 8, 9, 0, 0).toISOString(), 70)],
    };
    assert.strictEqual(health.parseHeartSeries(series, now, capped).reduce((a, b) => a + b, 0), 70);
  } finally {
    delete global.localStorage;
  }
});

test('settings: turning one defined metric off needs a refetch', () => {
  const before = health.normalizeSettings({ metrics: { spo2: true } });
  const after = health.normalizeSettings({ metrics: { spo2: false } });
  assert.strictEqual(health.needsRefetch(before, after), true);
  assert.strictEqual(health.needsRefetch(after, before), true);
});

test('cache: writing one summary drops the previous one', () => {
  global.localStorage = fakeStorage();
  try {
    const now = Date.now();
    health.cacheWrite('gh.summary:2026-12-07', { values: { steps: 1 }, updatedAtMs: now }, now, false);
    health.cacheWrite('gh.summary:2026-12-08', { values: { steps: 2 }, updatedAtMs: now }, now, false);
    assert.strictEqual(global.localStorage.getItem('gh.summary:2026-12-07'), null);
    assert.notStrictEqual(global.localStorage.getItem('gh.summary:2026-12-08'), null);
  } finally {
    delete global.localStorage;
  }
});

test('tokens: an authorize without broker_refresh replaces the old broker', async () => {
  const items = new Map();
  global.Pebble = tokenPebble(items);
  global.localStorage = fakeStorage();
  try {
    const epoch = health.accountEpoch();
    seedTokens(items, { accessToken: 'old', brokerRefresh: 'old-account', accountEmail: 'old@example.com' });

    // An authorize replaces the broker, or the old account would outlive the switch.
    const before = Date.now();
    const bundle = health.bundleFromResponse({ access_token: 'new-token' }, storedTokens(items),
      { replaceBroker: true });
    assert.deepStrictEqual({ ...bundle, expiresAt: undefined },
      { accessToken: 'new-token', brokerRefresh: '', expiresAt: undefined });
    assert.ok(bundle.expiresAt >= before + 3600000 && bundle.expiresAt <= Date.now() + 3600000,
      'a missing expires_in falls back to one hour');
    assert.strictEqual('accountEmail' in bundle, false, 'an authorize never inherits the prior account line');

    // Same rule when the response itself rotates the broker: still no inheritance.
    const rotated = health.bundleFromResponse(
      { access_token: 'new-token-2', broker_refresh: 'rotated-broker' }, storedTokens(items),
      { replaceBroker: true });
    assert.strictEqual(rotated.brokerRefresh, 'rotated-broker');
    assert.strictEqual('accountEmail' in rotated, false, 'a rotated authorize never inherits either');

    await health.writeTokenBundle(epoch, bundle);
    assert.deepStrictEqual(await health.readTokenBundle(epoch), bundle);

    // A refresh response keeps the stored broker instead, so a rotation is never lost.
    const refreshed = health.bundleFromResponse({ access_token: 'refreshed' },
      { accessToken: 'new-token', brokerRefresh: 'from-refresh', expiresAt: 0, accountEmail: 'new@example.com' });
    assert.strictEqual(refreshed.brokerRefresh, 'from-refresh');
    assert.strictEqual(refreshed.accountEmail, 'new@example.com', 'and the account line rides along');
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a revoked refresh clears only its own epoch bundle', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  try {
    // A real account is never on epoch 0, so the test runs where the keys differ.
    health.bumpAccountEpoch();
    const epoch = health.accountEpoch();
    seedTokens(items, { accessToken: 'access', brokerRefresh: 'broker' }, epoch);
    seedTokens(items, { accessToken: 'newer', brokerRefresh: 'newer-broker' }, epoch + 1);
    // Legacy leftovers prove the REVOKED branch itself ran: nothing else clears them here.
    items.set('gh.accessToken', 'legacy');
    global.localStorage.setItem('gh.expiresAt', '1111');
    global.Pebble = tokenPebble(items, {
      refresh: async (slug, refreshToken) => {
        // The epoch does not move, so the call reaches the REVOKED branch, not the switch guard.
        assert.strictEqual(slug, 'google-health');
        assert.strictEqual(refreshToken, 'broker');
        assert.strictEqual(health.accountEpoch(), epoch);
        throw { code: 'REFRESH_REVOKED' };
      },
    });

    assert.strictEqual(await health.ensureAccessToken(), '');
    assert.strictEqual(storedTokens(items, epoch), null, 'its own bundle is gone');
    assert.strictEqual(storedTokens(items, epoch + 1).accessToken, 'newer',
      'another epoch bundle is never touched');
    assert.strictEqual(items.has('gh.accessToken'), false, 'the legacy keys are cleared too');
    assert.strictEqual(global.localStorage.getItem('gh.expiresAt'), null);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: the legacy single keys migrate into one epoch bundle', async () => {
  const items = new Map([
    ['gh.accessToken', 'legacy-token'],
    ['gh.brokerRefresh', 'legacy-broker'],
  ]);
  global.localStorage = fakeStorage();
  try {
    const epoch = health.accountEpoch();
    global.localStorage.setItem('gh.expiresAt', '1234');
    global.Pebble = tokenPebble(items);

    const bundle = await health.readTokenBundle(epoch);
    assert.deepStrictEqual(bundle,
      { accessToken: 'legacy-token', brokerRefresh: 'legacy-broker', expiresAt: 1234 });
    assert.deepStrictEqual(storedTokens(items, epoch), bundle, 'one key holds the bundle');
    assert.strictEqual(items.has('gh.accessToken'), false, 'the legacy keys are gone');
    assert.strictEqual(items.has('gh.brokerRefresh'), false);
    assert.strictEqual(global.localStorage.getItem('gh.expiresAt'), null);

    // After the migration the bundle is the only thing read.
    assert.deepStrictEqual(await health.readTokenBundle(epoch), bundle);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a partial stored bundle fills only a matching legacy half after retirement', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  global.localStorage.setItem('gh.legacyRetired', '1');
  try {
    seedTokens(items, { accessToken: 'stored-access', brokerRefresh: '' }, epoch);
    items.set('gh.accessToken', 'stored-access');
    items.set('gh.brokerRefresh', 'legacy-broker');
    global.Pebble = tokenPebble(items);
    const filled = await health.readTokenBundle(epoch);
    assert.strictEqual(filled.accessToken, 'stored-access');
    assert.strictEqual(filled.brokerRefresh, 'legacy-broker');
    assert.strictEqual(storedTokens(items, epoch).brokerRefresh, 'legacy-broker');

    seedTokens(items, { accessToken: 'stored-access', brokerRefresh: '' }, epoch);
    items.set('gh.accessToken', 'other-access');
    items.set('gh.brokerRefresh', 'other-broker');
    const kept = await health.readTokenBundle(epoch);
    assert.strictEqual(kept.brokerRefresh, '', 'a mismatched legacy half is never merged');
    assert.strictEqual(items.get('gh.brokerRefresh'), 'other-broker');
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a failed migration keeps the legacy keys', async () => {
  const items = new Map([
    ['gh.accessToken', 'legacy-token'],
    ['gh.brokerRefresh', 'legacy-broker'],
  ]);
  global.localStorage = fakeStorage();
  try {
    const epoch = health.accountEpoch();
    global.Pebble = {
      secureStorage: {
        getItem: async (key) => (items.has(key) ? items.get(key) : null),
        setItem: async () => { throw new Error('keychain locked'); },
        removeItem: async (key) => { items.delete(key); },
      },
    };

    assert.strictEqual((await health.readTokenBundle(epoch)).accessToken, 'legacy-token',
      'this request still gets a token');
    assert.strictEqual(items.get('gh.accessToken'), 'legacy-token',
      'a failed write never drops the legacy keys');
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a fenced-out legacy migration cannot overwrite a rotated bundle', async () => {
  const items = new Map([
    ['gh.accessToken', 'legacy-token'],
    ['gh.brokerRefresh', 'legacy-broker'],
  ]);
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  global.localStorage.setItem('gh.expiresAt', '1234');
  const bundleKey = health.tokenKey(epoch);
  const lockKey = bundleKey + '.lock';
  let releaseFence;
  const fenceGate = new Promise((resolve) => { releaseFence = resolve; });
  let fenceStartedResolve;
  const fenceStarted = new Promise((resolve) => { fenceStartedResolve = resolve; });
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  let refreshStartedResolve;
  const refreshStarted = new Promise((resolve) => { refreshStartedResolve = resolve; });
  let lockReads = 0;
  let gated = false;
  const storage = {
    getItem: async (key) => {
      if (key === lockKey) {
        lockReads += 1;
        // A: read 1 is the acquire probe, 2 the confirm, 3 the migration fencing recheck.
        if (lockReads === 3 && !gated) {
          gated = true;
          fenceStartedResolve();
          await fenceGate;
        }
      }
      return items.has(key) ? items.get(key) : null;
    },
    setItem: async (key, value) => { items.set(key, String(value)); },
    removeItem: async (key) => { items.delete(key); },
  };
  global.Pebble = {
    secureStorage: storage,
    oauth: { refresh: async () => {
      refreshStartedResolve();
      await refreshGate;
      return { access_token: 'a-stale-token' };
    } },
    registerSourceHandler: () => {},
    registerActionHandler: () => {},
    registerConfigHandler: () => {},
    refreshSources: () => {},
    sendConfigMessage: () => {},
  };
  // A second instance over the same storage: a fresh module, exports kept like the seam test.
  const file = require.resolve('../../src/plugin/index.js');
  delete require.cache[file];
  const other = require('../../src/plugin/index.js');
  delete require.cache[file];
  try {
    const pendingA = health.ensureAccessToken();
    await fenceStarted;

    // A's migration lock expires while A sits at the fencing recheck: the migration
    // write must abort with the legacy keys untouched, and A proceeds in-memory only.
    const held = JSON.parse(items.get(lockKey));
    items.set(lockKey, JSON.stringify({ owner: held.owner,
      expiresAt: Date.now() - 1000 }));
    releaseFence();
    await refreshStarted;
    assert.strictEqual(storedTokens(items, epoch), null,
      'A was fenced out of the migration write');
    assert.strictEqual(items.get('gh.accessToken'), 'legacy-token',
      'the legacy keys stay intact for the next attempt');

    // B migrates the same legacy keys for real and rotates the bundle.
    global.Pebble.oauth = { refresh: async () => ({ access_token: 'rotated-b',
      broker_refresh: 'rotated-broker', expires_in: 3600 }) };
    assert.strictEqual(await other.ensureAccessToken(), 'rotated-b');

    // A's stale refresh lands after B: its CAS sees the rotation and hands it back.
    releaseRefresh();
    assert.strictEqual(await pendingA, 'rotated-b');
    const stored = storedTokens(items, epoch);
    assert.strictEqual(stored.accessToken, 'rotated-b', 'the rotated bundle survives');
    assert.strictEqual(stored.brokerRefresh, 'rotated-broker',
      'the superseded legacy broker never lands back');
    assert.strictEqual(items.has('gh.accessToken'), false);
    assert.strictEqual(items.has('gh.brokerRefresh'), false);
  } finally {
    releaseFence();
    releaseRefresh();
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a stale epoch never adopts the legacy keys', async () => {
  const items = new Map([['gh.accessToken', 'legacy-token']]);
  global.localStorage = fakeStorage();
  try {
    health.bumpAccountEpoch();
    global.Pebble = tokenPebble(items);

    // A request that started before the switch reads its own epoch, which has no bundle.
    assert.deepStrictEqual(await health.readTokenBundle(health.accountEpoch() - 1),
      { accessToken: '', brokerRefresh: '', expiresAt: 0 });
    assert.strictEqual(items.get('gh.accessToken'), 'legacy-token', 'the legacy key is untouched');
    // The current epoch is the one that adopts them.
    assert.strictEqual((await health.readTokenBundle(health.accountEpoch())).accessToken,
      'legacy-token');
    assert.strictEqual(items.has('gh.accessToken'), false);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: a display-only save refreshes subscribers but keeps the cache', async () => {
  global.localStorage = fakeStorage();
  const handlers = { items: new Map([['gh.accessToken', 'token']]), refreshes: 0 };
  try {
    health.writeSettings({ theme: 'auto' });
    const now = Date.now();
    health.cacheWrite(health.cacheKey(now), { values: { steps: 3 }, updatedAtMs: now }, now, false);
    loadPlugin(handlers);

    let reply = null;
    await handlers.config(
      { type: 'setSettings', settings: { ...health.readSettings(), theme: 'light' } },
      (value) => { reply = value; });

    assert.strictEqual(reply.ok, true);
    assert.strictEqual(handlers.refreshes, 1);
    assert.deepStrictEqual(handlers.refreshSourcesArgs, [['googlehealth/summary']]);
    assert.notStrictEqual(health.getCached(health.cacheKey(now), now, false), null);
    assert.strictEqual(health.readSettings().theme, 'light');
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: a heart-device change clears the cache and refreshes', async () => {
  global.localStorage = fakeStorage();
  const handlers = { items: new Map([['gh.accessToken', 'token']]), refreshes: 0 };
  try {
    health.writeSettings({ theme: 'auto' });
    const now = Date.now();
    health.cacheWrite(health.cacheKey(now), { values: { steps: 3 }, updatedAtMs: now }, now, false);
    loadPlugin(handlers);

    await handlers.config(
      { type: 'setSettings', settings: { ...health.readSettings(), heartDevice: 'Fitbit Air' } },
      () => {});

    assert.strictEqual(handlers.refreshes, 1);
    assert.strictEqual(health.getCached(health.cacheKey(now), now, false), null);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('cache: a served summary does not add its truncated source to the device list', async () => {
  global.localStorage = fakeStorage();
  const handlers = { items: new Map([['gh.accessToken', 'token']]), refreshes: 0 };
  try {
    const now = Date.now();
    const longName = 'Band ' + 'X'.repeat(70);
    assert.ok(longName.length > 64);
    health.cacheWrite(health.cacheKey(now), {
      values: { steps: 4, heartSource: longName.slice(0, 20),
        restingSource: ('Resting ' + 'Y'.repeat(70)).slice(0, 20) },
      updatedAtMs: now,
    }, now, true);
    loadPlugin(handlers);

    let envelope = null;
    await handlers.source({}, {
      data: (value) => { envelope = value; },
      error: (code) => { throw new Error(code); },
    });

    assert.ok(envelope);
    assert.deepStrictEqual(health.readDevices(), []);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

/** secureStorage fake over a Map, plus the oauth stub the caller passes in. */
function tokenPebble(items, oauth) {
  return {
    secureStorage: {
      getItem: async (key) => (items.has(key) ? items.get(key) : null),
      setItem: async (key, value) => items.set(key, String(value)),
      removeItem: async (key) => items.delete(key),
    },
    oauth: oauth || {},
  };
}

test('tokens: a refresh write that lands after a connect is unreachable', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  let releaseWrite;
  const gate = new Promise((resolve) => { releaseWrite = resolve; });
  let writeStarted;
  const started = new Promise((resolve) => { writeStarted = resolve; });
  global.Pebble = tokenPebble(items, {
    refresh: async () => ({ access_token: 'rotated', broker_refresh: 'rotated-broker' }),
  });
  global.Pebble.secureStorage = {
    getItem: async (key) => (items.has(key) ? items.get(key) : null),
    setItem: async (key, value) => {
      // The refresh is inside its one-key write when the other instance connects.
      if (key === health.tokenKey(epoch)) {
        writeStarted();
        await gate;
      }
      items.set(key, String(value));
    },
    removeItem: async (key) => { items.delete(key); },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    const pending = health.ensureAccessToken();
    await started;

    health.bumpAccountEpoch();
    const connectEpoch = health.accountEpoch();
    seedTokens(items, { accessToken: 'new-token' }, connectEpoch);
    releaseWrite();

    assert.strictEqual(await pending, '', 'the late write is not handed back');
    assert.strictEqual((await health.readTokenBundle(connectEpoch)).accessToken, 'new-token',
      'the new account stays readable');
    assert.strictEqual(storedTokens(items, epoch).accessToken, 'rotated',
      'the old write only ever touched its own epoch');
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a disconnect then a late refresh cannot resurrect a readable token', async () => {
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const items = new Map();
  let releaseWrite;
  const gate = new Promise((resolve) => { releaseWrite = resolve; });
  let writeStarted;
  const started = new Promise((resolve) => { writeStarted = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    storage: {
      getItem: async (key) => (items.has(key) ? items.get(key) : null),
      setItem: async (key, value) => {
        if (key === health.tokenKey(epoch)) {
          writeStarted();
          await gate;
        }
        items.set(key, String(value));
      },
      removeItem: async (key) => { items.delete(key); },
    },
    oauth: { refresh: async () => ({ access_token: 'late-token' }) },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    loadPlugin(handlers);
    // The refresh runs on another instance, so the disconnect is not queued behind it.
    const refresh = health.ensureAccessToken();
    await started;

    let reply = null;
    // Disconnect bumps the epoch at once, then sweeps dead epochs under their bundle
    // locks: it waits for the gated refresh to land its write and release the lock.
    const disconnecting = handlers.config({ type: 'disconnect' },
      (value) => { reply = value; });
    releaseWrite();
    await disconnecting;

    assert.strictEqual(await refresh, '');
    assert.strictEqual(reply.connected, false);
    assert.strictEqual(storedTokens(items, epoch), null, 'the dead epoch bundle is swept');
    assert.strictEqual(storedTokens(items, health.accountEpoch()), null,
      'the current epoch holds no bundle');

    let status = null;
    await handlers.config({ type: 'status' }, (value) => { status = value; });
    assert.strictEqual(status.connected, false, 'no token is reported connected');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: REFRESH_REVOKED after a connect does not clear the new account tokens', async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'old-token'], ['gh.brokerRefresh', 'old-broker']]);
  global.Pebble = tokenPebble(items, {
    refresh: async () => {
      // The authorize lands mid-refresh: it moves the epoch and replaces the tokens.
      health.bumpAccountEpoch();
      items.set('gh.accessToken', 'new-token');
      items.delete('gh.brokerRefresh');
      throw { code: 'REFRESH_REVOKED' };
    },
  });
  try {
    assert.strictEqual(await health.ensureAccessToken(), '');
    assert.strictEqual(items.get('gh.accessToken'), 'new-token');
    assert.strictEqual(items.has('gh.brokerRefresh'), false);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a stale instance revoked on refresh keeps the newer stored bundle', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  global.Pebble = tokenPebble(items, {
    refresh: async () => {
      // Another instance refreshed first and stored its rotated bundle.
      seedTokens(items, { accessToken: 'new-token', brokerRefresh: 'new-broker',
        expiresAt: Date.now() + 3600000 }, epoch);
      throw { code: 'REFRESH_REVOKED' };
    },
  });
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    assert.strictEqual(await health.ensureAccessToken(), 'new-token',
      'the newer token is handed back, not deleted with the stale one');
    assert.strictEqual(storedTokens(items, epoch).accessToken, 'new-token');
    assert.strictEqual(storedTokens(items, epoch).brokerRefresh, 'new-broker');
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a stale instance success does not overwrite the newer stored bundle', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  global.Pebble = tokenPebble(items, {
    refresh: async () => {
      // Another instance refreshed first; this reply still carries the old broker.
      seedTokens(items, { accessToken: 'new-token', brokerRefresh: 'new-broker',
        expiresAt: Date.now() + 3600000 }, epoch);
      return { access_token: 'stale-fresh' };
    },
  });
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    assert.strictEqual(await health.ensureAccessToken(), 'new-token');
    assert.strictEqual(storedTokens(items, epoch).brokerRefresh, 'new-broker',
      'the superseded broker never lands back in storage');
    assert.strictEqual(storedTokens(items, epoch).accessToken, 'new-token');
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: bundle lock holds a stale instance off a newer write until it lands', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const bundleKey = health.tokenKey(epoch);
  const lockKey = bundleKey + '.lock';
  let releaseWrite;
  const gate = new Promise((resolve) => { releaseWrite = resolve; });
  let writeStarted;
  const started = new Promise((resolve) => { writeStarted = resolve; });
  let gated = false;
  const storage = {
    getItem: async (key) => (items.has(key) ? items.get(key) : null),
    setItem: async (key, value) => {
      // Instance A pauses inside its bundle write, holding the bundle lock.
      if (key === bundleKey && !gated) {
        gated = true;
        writeStarted();
        await gate;
      }
      items.set(key, String(value));
    },
    removeItem: async (key) => { items.delete(key); },
  };
  global.Pebble = {
    secureStorage: storage,
    oauth: { refresh: async () => ({ access_token: 'rotated-a', broker_refresh: 'broker-a',
      expires_in: 3600 }) },
    registerSourceHandler: () => {},
    registerActionHandler: () => {},
    registerConfigHandler: () => {},
    refreshSources: () => {},
    sendConfigMessage: () => {},
  };
  // A second plugin instance: a fresh module (own in-process lock and counter) over the same
  // storage and globals. loadPlugin discards the exports, so require directly and keep them.
  const file = require.resolve('../../src/plugin/index.js');
  delete require.cache[file];
  const other = require('../../src/plugin/index.js');
  delete require.cache[file];
  let bRefreshed = false;
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    const pendingA = health.ensureAccessToken();
    await started;
    const held = JSON.parse(items.get(lockKey));
    assert.ok(held.owner && held.expiresAt > Date.now(), 'instance A holds the bundle lock');

    global.Pebble.oauth = { refresh: async () => {
      bRefreshed = true;
      return { access_token: 'stale-b', expires_in: 3600 };
    } };
    const pendingB = other.ensureAccessToken();
    // B refreshes outside the lock, then must wait for it: give it time to reach the wait.
    for (let i = 0; i < 200 && !bRefreshed; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 5); });
    }
    assert.ok(bRefreshed, 'instance B refreshed while A was paused');
    await new Promise((resolve) => { setTimeout(resolve, 75); });
    assert.strictEqual(storedTokens(items, epoch).accessToken, 'old-token',
      'B cannot overwrite while A holds the lock');

    releaseWrite();
    assert.strictEqual(await pendingA, 'rotated-a');
    assert.strictEqual(await pendingB, 'rotated-a',
      'B re-reads under the lock and returns the newer token');
    assert.strictEqual(storedTokens(items, epoch).accessToken, 'rotated-a');
    assert.strictEqual(storedTokens(items, epoch).brokerRefresh, 'broker-a',
      'the stale write never lands');
    assert.strictEqual(items.has(lockKey), false, 'the lock is released');
  } finally {
    releaseWrite();
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: an epoch change during the locked CAS read discards the moved token', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  const bundleKey = health.tokenKey(epoch);
  let armed = false;
  global.Pebble = {
    secureStorage: {
      getItem: async (key) => {
        // The CAS re-read inside the lock is the first bundle read after the refresh.
        if (armed && key === bundleKey) {
          armed = false;
          health.bumpAccountEpoch();
        }
        return items.has(key) ? items.get(key) : null;
      },
      setItem: async (key, value) => items.set(key, String(value)),
      removeItem: async (key) => { items.delete(key); },
    },
    oauth: { refresh: async () => {
      // Another instance refreshed first; this reply still carries the old broker.
      seedTokens(items, { accessToken: 'new-token', brokerRefresh: 'new-broker',
        expiresAt: Date.now() + 3600000 }, epoch);
      armed = true;
      return { access_token: 'stale-fresh' };
    } },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    assert.strictEqual(await health.ensureAccessToken(), '',
      'a moved token from a dead epoch is never handed back');
    assert.strictEqual(storedTokens(items, epoch).accessToken, 'new-token',
      'the newer bundle is untouched');
    assert.strictEqual(storedTokens(items, epoch).brokerRefresh, 'new-broker');
    assert.strictEqual(storedTokens(items, health.accountEpoch()), null);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a stolen bundle lock fences the stale writer out of its write', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const bundleKey = health.tokenKey(epoch);
  const lockKey = bundleKey + '.lock';
  let releaseFence;
  const gate = new Promise((resolve) => { releaseFence = resolve; });
  let fenceStarted;
  const started = new Promise((resolve) => { fenceStarted = resolve; });
  let lockReads = 0;
  let gated = false;
  let bundleWrites = 0;
  const removed = [];
  global.Pebble = {
    secureStorage: {
      getItem: async (key) => {
        if (key === lockKey) {
          lockReads += 1;
          // Read 1 is the acquire probe, 2 the confirm, 3 the fencing recheck after CAS.
          if (lockReads === 3 && !gated) {
            gated = true;
            fenceStarted();
            await gate;
          }
        }
        return items.has(key) ? items.get(key) : null;
      },
      setItem: async (key, value) => {
        if (key === bundleKey) bundleWrites += 1;
        items.set(key, String(value));
      },
      removeItem: async (key) => { removed.push(key); items.delete(key); },
    },
    oauth: { refresh: async () => ({ access_token: 'a-token', broker_refresh: 'a-broker',
      expires_in: 3600 }) },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    const pending = health.ensureAccessToken();
    await started;

    // The lock is stolen and the stealer's bundle lands while A sits after its CAS read.
    items.set(lockKey, JSON.stringify({ owner: 'stealer',
      expiresAt: Date.now() + 10000 }));
    seedTokens(items, { accessToken: 'stealer-token', brokerRefresh: 'stealer-broker',
      expiresAt: Date.now() + 3600000 }, epoch);
    releaseFence();

    assert.strictEqual(await pending, 'stealer-token',
      'the fenced writer hands back the stored token instead of its own');
    assert.strictEqual(bundleWrites, 0, 'no bundle write landed after the steal');
    assert.strictEqual(removed.includes(bundleKey), false, 'no bundle delete landed');
    assert.strictEqual(storedTokens(items, epoch).accessToken, 'stealer-token');
    assert.strictEqual(storedTokens(items, epoch).brokerRefresh, 'stealer-broker');
    assert.strictEqual(JSON.parse(items.get(lockKey)).owner, 'stealer',
      'release does not delete a successor lock');
  } finally {
    releaseFence();
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: an expired own bundle lock fences the writer out of its write', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const bundleKey = health.tokenKey(epoch);
  const lockKey = bundleKey + '.lock';
  let releaseFence;
  const gate = new Promise((resolve) => { releaseFence = resolve; });
  let fenceStarted;
  const started = new Promise((resolve) => { fenceStarted = resolve; });
  let lockReads = 0;
  let gated = false;
  let bundleWrites = 0;
  const removed = [];
  global.Pebble = {
    secureStorage: {
      getItem: async (key) => {
        if (key === lockKey) {
          lockReads += 1;
          // Read 1 is the acquire probe, 2 the confirm, 3 the fencing recheck after CAS.
          if (lockReads === 3 && !gated) {
            gated = true;
            fenceStarted();
            await gate;
          }
        }
        return items.has(key) ? items.get(key) : null;
      },
      setItem: async (key, value) => {
        if (key === bundleKey) bundleWrites += 1;
        items.set(key, String(value));
      },
      removeItem: async (key) => { removed.push(key); items.delete(key); },
    },
    oauth: { refresh: async () => ({ access_token: 'a-token', broker_refresh: 'a-broker',
      expires_in: 3600 }) },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    const pending = health.ensureAccessToken();
    await started;

    // Same owner, but its expiry is in the past while A sits at the fencing read.
    const held = JSON.parse(items.get(lockKey));
    items.set(lockKey, JSON.stringify({ owner: held.owner,
      expiresAt: Date.now() - 1000 }));
    releaseFence();

    assert.strictEqual(await pending, 'old-token',
      'the expired writer hands back the stored token instead of its own');
    assert.strictEqual(bundleWrites, 0, 'no bundle write landed under an expired lock');
    assert.strictEqual(removed.includes(bundleKey), false, 'no bundle delete landed');
    assert.deepStrictEqual(storedTokens(items, epoch),
      { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 0 },
      'the stored bundle is unchanged');
    assert.strictEqual(items.has(lockKey), false, 'release removes the own expired lock');
  } finally {
    releaseFence();
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: without a bundle lock a revoked refresh leaves the stored bundle untouched', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  const lockKey = health.tokenKey(epoch) + '.lock';
  const removed = [];
  global.Pebble = {
    secureStorage: {
      getItem: async (key) => {
        if (key === lockKey) throw new Error('lock storage down');
        return items.has(key) ? items.get(key) : null;
      },
      setItem: async (key, value) => { items.set(key, String(value)); },
      removeItem: async (key) => { removed.push(key); items.delete(key); },
    },
    oauth: { refresh: async () => { throw { code: 'REFRESH_REVOKED' }; } },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    assert.strictEqual(await health.ensureAccessToken(), 'old-token',
      'the stored token is handed back when no lock could be taken');
    assert.deepStrictEqual(storedTokens(items, epoch),
      { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 0 },
      'the revoked path deletes nothing without the lock');
    assert.strictEqual(removed.includes(health.tokenKey(epoch)), false);
    assert.strictEqual(items.has(lockKey), false);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a cancelled authorize holds the prior bundle and never rewinds the epoch', async () => {
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        throw new Error('user cancelled');
      },
    },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });

    assert.strictEqual(reply.connected, true, 'the account it started on is still connected');
    assert.strictEqual(typeof reply.error, 'string');
    assert.strictEqual(health.accountEpoch(), epoch + 1, 'the epoch only moves forward');
    assert.deepStrictEqual(await health.readTokenBundle(epoch + 1),
      { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 0 },
      'the prior bundle sits at the claim epoch, readable');
    assert.strictEqual(handlers.refreshes, 0);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: repeated cancelled connects leave only one encrypted bundle', async () => {
  global.localStorage = fakeStorage();
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        throw new Error('user cancelled');
      },
    },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, health.accountEpoch());
    loadPlugin(handlers);
    await handlers.config({ type: 'connect' }, () => {});
    await handlers.config({ type: 'connect' }, () => {});

    assert.strictEqual(health.accountEpoch(), 2, 'each attempt still moves the epoch forward');
    assert.strictEqual(items.size, 1, 'the dead prior and claim copies are gone');
    assert.deepStrictEqual(await health.readTokenBundle(health.accountEpoch()),
      { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 0 },
      'the account it started on is still readable');
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a cancelled authorize keeps a bundle rotated at the claim epoch', async () => {
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  const claimedEpoch = epoch + 1;
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        // A concurrent refresh rotates the prior account at the claim epoch while the
        // user decides; cancelling must not restore the stale copy over the rotation.
        seedTokens(items, { accessToken: 'rotated-token', brokerRefresh: 'rotated-broker',
          expiresAt: Date.now() + 3600000 }, claimedEpoch);
        throw new Error('user cancelled');
      },
    },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });

    assert.strictEqual(reply.connected, true, 'the rotated prior account stays connected');
    assert.strictEqual(typeof reply.error, 'string');
    assert.strictEqual(health.accountEpoch(), claimedEpoch);
    const kept = storedTokens(items, claimedEpoch);
    assert.strictEqual(kept.accessToken, 'rotated-token',
      'the newer rotation survives the cancelled restore');
    assert.strictEqual(kept.brokerRefresh, 'rotated-broker');
    assert.strictEqual(tokenValues(items).includes('old-token'), false,
      'the stale prior copy is not restored over the rotation');
    assert.strictEqual(storedTokens(items, epoch), null, 'the dead prior key is cleaned up');
    assert.strictEqual(handlers.refreshes, 0);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: a storage failure while clearing account state still replies and stores the new token', async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'old'], ['gh.brokerRefresh', 'old-broker']]);
  const handlers = {
    items,
    refreshes: 0,
    oauth: { authorize: async () => ({ access_token: 'new-token' }) },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    health.writeSettings({ theme: 'light', heartDevice: 'Old Band', metrics: { spo2: true } });
    // The settings write is the step that fails; everything else still has to finish.
    const realSetItem = global.localStorage.setItem;
    global.localStorage.setItem = (key, value) => {
      if (key === 'gh.settings') throw new Error('storage full');
      realSetItem(key, value);
    };
    global.localStorage.setItem('gh.devices', JSON.stringify(['Old Band']));
    loadPlugin(handlers);
    // Drain floating work from earlier tests so its oauth calls cannot land here.
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    handlers.oauthCalls.length = 0;

    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    assert.strictEqual(reply.connected, true);
    assert.strictEqual(storedTokens(items).accessToken, 'new-token');
    assert.strictEqual(handlers.refreshes, 1);
    assert.deepStrictEqual(handlers.oauthCalls, [['authorize', 'google-health']]);
    assert.deepStrictEqual(health.readDevices(), [], 'devices are cleared before the bad write');
    const settings = health.readSettings();
    assert.strictEqual(settings.metrics, undefined, 'a failed write cannot keep old metrics');
    assert.strictEqual(settings.heartDevice, '', 'a failed write cannot keep the old device');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: a connect with no linked Health profile keeps the prior account', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async (url) => String(url).indexOf('/v4/users/me/identity') >= 0
    ? { ok: false, status: 400, json: async () => null }
    : { ok: false, status: 0, json: async () => null };
  const priorEpoch = health.accountEpoch();
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    oauth: { authorize: async () => ({ access_token: 'new-token' }) },
  };
  try {
    seedTokens(items, { accessToken: 'old', brokerRefresh: 'old-broker' }, priorEpoch);
    loadPlugin(handlers);

    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });

    assert.strictEqual(reply.connected, true, 'the prior account is still usable');
    assert.match(reply.error, /No Google Health account for this sign-in/);
    assert.strictEqual(storedTokens(items).accessToken, 'old');
    assert.strictEqual(storedTokens(items).brokerRefresh, 'old-broker');
    assert.strictEqual(handlers.refreshes, 0, 'a rejected switch does not refresh sources');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: a first connect with no linked Health profile reports not connected', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async (url) => String(url).indexOf('/v4/users/me/identity') >= 0
    ? { ok: false, status: 400, json: async () => null }
    : { ok: false, status: 0, json: async () => null };
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    oauth: { authorize: async () => ({ access_token: 'new-token' }) },
  };
  try {
    loadPlugin(handlers);

    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });

    assert.strictEqual(reply.connected, false, 'no prior account to fall back on');
    assert.match(reply.error, /No Google Health account for this sign-in/);
    assert.strictEqual(storedTokens(items), null, 'no bundle is kept for an unlinked sign-in');
    assert.strictEqual(handlers.refreshes, 0, 'a rejected sign-in does not refresh sources');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: a successful connect stores the account email and status replies carry it', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.indexOf('/v4/users/me/identity') >= 0) return { ok: true, status: 200, json: async () => ({}) };
    if (u.indexOf('openidconnect.googleapis.com') >= 0) {
      return { ok: true, status: 200, json: async () => ({ email: 'second@example.com' }) };
    }
    return { ok: false, status: 0, json: async () => null };
  };
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => ({ access_token: 'new-token', broker_refresh: 'new-broker', expires_in: 3600 }),
    },
  };
  try {
    loadPlugin(handlers);

    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });

    assert.strictEqual(reply.connected, true);
    assert.strictEqual(storedTokens(items).accountEmail, 'second@example.com');
    let status = null;
    await handlers.config({ type: 'status' }, (value) => { status = value; });
    assert.strictEqual(status.account, 'second@example.com');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: a rejected identity token does not replace the prior account', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async (url) => String(url).indexOf('/v4/users/me/identity') >= 0
    ? { ok: false, status: 401, json: async () => null }
    : { ok: false, status: 0, json: async () => null };
  const priorEpoch = health.accountEpoch();
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    oauth: { authorize: async () => ({ access_token: 'bad-token' }) },
  };
  try {
    seedTokens(items, { accessToken: 'old', brokerRefresh: 'old-broker' }, priorEpoch);
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });

    assert.strictEqual(reply.connected, true);
    assert.match(reply.error, /Google rejected this sign-in\. Disconnect, then connect again\./);
    assert.strictEqual(storedTokens(items).accessToken, 'old');
    assert.strictEqual(handlers.refreshes, 0);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: a config connect replaces the account broker and clears old state', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  const priorEpoch = health.accountEpoch();
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    oauth: { authorize: async () => ({ access_token: 'new-token' }) },
  };
  try {
    seedTokens(items, { accessToken: 'old', brokerRefresh: 'old-broker' }, priorEpoch);
    health.writeSettings({ theme: 'light', heartDevice: 'Old Band', metrics: { spo2: true } });
    global.localStorage.setItem('gh.devices', JSON.stringify(['Old Band']));
    loadPlugin(handlers);

    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });
    // pushStatus runs after the reply; let its promise chain settle before cleanup.
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    assert.strictEqual(reply.connected, true);
    assert.strictEqual(storedTokens(items).accessToken, 'new-token');
    assert.strictEqual(storedTokens(items).brokerRefresh, '');
    assert.strictEqual(items.has(health.tokenKey(priorEpoch)), false,
      'the prior account bundle is removed');
    assert.strictEqual(items.has('gh.accessToken'), false, 'the legacy keys are gone');
    assert.strictEqual(items.has('gh.brokerRefresh'), false);
    assert.strictEqual(handlers.refreshes, 1);
    const settings = health.readSettings();
    assert.strictEqual(settings.theme, 'light');
    assert.strictEqual(settings.heartDevice, '');
    assert.strictEqual(settings.metrics, undefined);
    assert.deepStrictEqual(health.readDevices(), []);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

/** A respond fake: data, error, detail and ok land in one record. */
function responder() {
  const result = { data: null, error: null, detail: null, ok: null };
  return {
    result,
    handlers: {
      data: (value) => { result.data = value; },
      error: (code, detail) => { result.error = code; result.detail = detail || null; },
      ok: (value) => { result.ok = value; },
    },
  };
}

test('tokens: an epoch change alone discards the returned refresh but hands it off', async () => {
  // The bundle itself does not move here, so only the epoch check can discard the result.
  // The rotation is handed off at the captured epoch (now dead) so a cancelled connect's
  // restore can adopt it; the caller still gets '' and the live epoch holds nothing.
  const items = new Map();
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  global.Pebble = tokenPebble(items, {
    refresh: async () => {
      health.bumpAccountEpoch();
      return { access_token: 'rotated', broker_refresh: 'rotated-broker', expires_in: 3600 };
    },
  });
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    assert.strictEqual(await health.ensureAccessToken(), '');
    const handedOff = storedTokens(items, epoch);
    assert.strictEqual(handedOff.accessToken, 'rotated',
      'the rotation persists at the captured epoch only');
    assert.strictEqual(handedOff.brokerRefresh, 'rotated-broker');
    assert.strictEqual(storedTokens(items, health.accountEpoch()), null,
      'the moved epoch has no bundle to read');
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a refresh handed off after a connect bump is adopted by a cancelled restore', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const claimedEpoch = epoch + 1;
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  let refreshStartedResolve;
  const refreshStarted = new Promise((resolve) => { refreshStartedResolve = resolve; });
  let releaseAuthorize;
  const authorizeGate = new Promise((resolve) => { releaseAuthorize = resolve; });
  let authorizeStartedResolve;
  const authorizeStarted = new Promise((resolve) => { authorizeStartedResolve = resolve; });
  global.Pebble = tokenPebble(items, {
    refresh: async () => {
      refreshStartedResolve();
      await refreshGate;
      return { access_token: 'rotated-token', broker_refresh: 'rotated-broker',
        expires_in: 3600 };
    },
  });
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        authorizeStartedResolve();
        await authorizeGate;
        throw new Error('user cancelled');
      },
    },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker',
      expiresAt: 1 }, epoch);
    // The source instance captures epoch and bundle, then waits on the broker.
    const pendingSource = health.ensureAccessToken();
    await refreshStarted;

    // The connect instance reads the prior bundle, bumps, claim-holds it, and waits on
    // the user. The source refresh is still in flight, on another instance.
    loadPlugin(handlers);
    let reply = null;
    const connecting = handlers.config({ type: 'connect' },
      (value) => { reply = value; });
    await authorizeStarted;
    assert.strictEqual(health.accountEpoch(), claimedEpoch);

    // The source refresh lands after the bump: discarded for the caller, handed off at
    // the captured epoch so the rotation is not lost.
    releaseRefresh();
    assert.strictEqual(await pendingSource, '', 'a switched caller gets no token back');
    const handedOff = storedTokens(items, epoch);
    assert.strictEqual(handedOff.accessToken, 'rotated-token',
      'the rotation persists at the captured epoch');
    assert.strictEqual(handedOff.brokerRefresh, 'rotated-broker');

    // The user cancels: the restore adopts the handed-off rotation at the claim epoch
    // instead of resurrecting the superseded broker read before the bump.
    releaseAuthorize();
    await connecting;
    assert.strictEqual(reply.connected, true, 'the prior account stays connected');
    const live = storedTokens(items, claimedEpoch);
    assert.strictEqual(live.accessToken, 'rotated-token',
      'the live bundle is the handed-off rotation');
    assert.strictEqual(live.brokerRefresh, 'rotated-broker');
    assert.strictEqual(storedTokens(items, epoch), null, 'the dead epoch copy is gone');
    assert.strictEqual(tokenValues(items).includes('old-token'), false,
      'the superseded bundle is nowhere live');
    assert.strictEqual(handlers.refreshes, 0);
  } finally {
    releaseRefresh();
    releaseAuthorize();
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a refresh landing after a disconnect sweep does not resurrect the dead epoch', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  let refreshStartedResolve;
  const refreshStarted = new Promise((resolve) => { refreshStartedResolve = resolve; });
  global.Pebble = tokenPebble(items, {
    refresh: async () => {
      refreshStartedResolve();
      await refreshGate;
      return { access_token: 'rotated-token', broker_refresh: 'rotated-broker',
        expires_in: 3600 };
    },
  });
  const handlers = { items, refreshes: 0, oauth: {} };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker',
      expiresAt: 1 }, epoch);
    const pendingSource = health.ensureAccessToken();
    await refreshStarted;

    // The disconnect instance bumps and sweeps while the source waits on the network
    // (no bundle lock held yet), so the sweep completes before the refresh lands.
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'disconnect' }, (value) => { reply = value; });
    assert.strictEqual(reply.connected, false);
    assert.strictEqual(storedTokens(items, epoch), null, 'the sweep removed the old bundle');

    // After disconnect+sweep the rotation must not resurrect a bundle at the dead
    // epoch: the sweep promised the tokens are gone. The caller still gets ''.
    releaseRefresh();
    assert.strictEqual(await pendingSource, '', 'a switched caller gets no token back');
    assert.strictEqual(storedTokens(items, epoch), null,
      'no bundle is resurrected on the dead epoch');
    assert.strictEqual(storedTokens(items, health.accountEpoch()), null,
      'no bundle is readable under the live epoch');

    // A second disconnect sweeps every dead epoch again, litter included.
    await handlers.config({ type: 'disconnect' }, (value) => { reply = value; });
    assert.strictEqual(reply.connected, false);
    assert.strictEqual(storedTokens(items, epoch), null,
      'the second sweep cleans the dead-epoch litter');
    assert.strictEqual(storedTokens(items, health.accountEpoch()), null,
      'still nothing readable under the live epoch');
  } finally {
    releaseRefresh();
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a bundle write failure leaves the previous bundle readable', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  global.Pebble = {
    secureStorage: {
      getItem: async (key) => (items.has(key) ? items.get(key) : null),
      setItem: async (key, value) => {
        if (key === health.tokenKey(epoch)) throw new Error('keychain locked');
        items.set(key, String(value));
      },
      removeItem: async (key) => { items.delete(key); },
    },
    oauth: {
      refresh: async () => ({
        access_token: 'new-token', broker_refresh: 'new-broker', expires_in: 3600,
      }),
    },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 1111 },
      epoch);
    // One key, one write: the stored bundle is never half updated, so its token still works.
    assert.strictEqual(await health.ensureAccessToken(), 'old-token');
    assert.deepStrictEqual(storedTokens(items, epoch),
      { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 1111 });
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a refresh landing after a cancelled restore adopts at the live epoch', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const claimedEpoch = epoch + 1;
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  let refreshStartedResolve;
  const refreshStarted = new Promise((resolve) => { refreshStartedResolve = resolve; });
  let releaseAuthorize;
  const authorizeGate = new Promise((resolve) => { releaseAuthorize = resolve; });
  let authorizeStartedResolve;
  const authorizeStarted = new Promise((resolve) => { authorizeStartedResolve = resolve; });
  global.Pebble = tokenPebble(items, {
    refresh: async () => {
      refreshStartedResolve();
      await refreshGate;
      return { access_token: 'rotated-token', broker_refresh: 'rotated-broker',
        expires_in: 3600 };
    },
  });
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        authorizeStartedResolve();
        await authorizeGate;
        throw new Error('user cancelled');
      },
    },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker',
      expiresAt: 1 }, epoch);
    const pendingSource = health.ensureAccessToken();
    await refreshStarted;

    loadPlugin(handlers);
    let reply = null;
    const connecting = handlers.config({ type: 'connect' },
      (value) => { reply = value; });
    await authorizeStarted;
    assert.strictEqual(health.accountEpoch(), claimedEpoch);

    // Cancel first: the restore runs to completion (live B0 restored, prior deleted)
    // while the source refresh is still in flight, on another instance.
    releaseAuthorize();
    await connecting;
    assert.strictEqual(reply.connected, true);
    assert.strictEqual(storedTokens(items, claimedEpoch).accessToken, 'old-token',
      'the restore landed the pre-rotation bundle live');
    assert.strictEqual(storedTokens(items, epoch), null, 'the prior epoch is deleted');

    // The source lands after the restore finished: the rotation is adopted at the live
    // epoch because the live bundle is still this account's pre-rotation copy.
    releaseRefresh();
    assert.strictEqual(await pendingSource, '', 'a switched caller gets no token back');
    const live = storedTokens(items, claimedEpoch);
    assert.strictEqual(live.accessToken, 'rotated-token',
      'the rotation lands at the live epoch after the restore');
    assert.strictEqual(live.brokerRefresh, 'rotated-broker');
    assert.strictEqual(storedTokens(items, epoch), null,
      'no bundle is written back to the dead epoch');
  } finally {
    releaseRefresh();
    releaseAuthorize();
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a refresh landing mid-restore still lands live via adoption', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const claimedEpoch = epoch + 1;
  const lockKeyClaimed = health.tokenKey(claimedEpoch) + '.lock';
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  let refreshStartedResolve;
  const refreshStarted = new Promise((resolve) => { refreshStartedResolve = resolve; });
  let releaseFence;
  const fenceGate = new Promise((resolve) => { releaseFence = resolve; });
  let fenceStartedResolve;
  const fenceStarted = new Promise((resolve) => { fenceStartedResolve = resolve; });
  let claimedLockReads = 0;
  let gated = false;
  const storage = {
    getItem: async (key) => {
      if (key === lockKeyClaimed) {
        claimedLockReads += 1;
        // Restore under both locks: claimed-lock read 1 is the acquire probe, 2 the
        // confirm, 3 the fencing recheck (after the prior-epoch re-read and decision).
        if (claimedLockReads === 3 && !gated) {
          gated = true;
          fenceStartedResolve();
          await fenceGate;
        }
      }
      return items.has(key) ? items.get(key) : null;
    },
    setItem: async (key, value) => { items.set(key, String(value)); },
    removeItem: async (key) => { items.delete(key); },
  };
  global.Pebble = {
    secureStorage: storage,
    oauth: { refresh: async () => {
      refreshStartedResolve();
      await refreshGate;
      return { access_token: 'rotated-token', broker_refresh: 'rotated-broker',
        expires_in: 3600 };
    } },
  };
  const handlers = {
    items,
    refreshes: 0,
    storage,
    oauth: {
      authorize: async () => { throw new Error('user cancelled'); },
    },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker',
      expiresAt: 1 }, epoch);
    const pendingSource = health.ensureAccessToken();
    await refreshStarted;

    loadPlugin(handlers);
    let reply = null;
    const connecting = handlers.config({ type: 'connect' },
      (value) => { reply = value; });
    await fenceStarted;

    // The source refresh completes mid-restore: its handoff queues behind the restore's
    // prior-epoch lock instead of landing where the restore cannot see it.
    releaseRefresh();
    await new Promise((resolve) => { setTimeout(resolve, 75); });
    assert.strictEqual(storedTokens(items, epoch).accessToken, 'old-token',
      'the handoff cannot land at the prior epoch while restore holds its lock');
    assert.strictEqual(storedTokens(items, claimedEpoch).accessToken, 'old-token',
      'the claim bundle is untouched while restore is paused');

    releaseFence();
    await connecting;
    assert.strictEqual(reply.connected, true);
    assert.strictEqual(await pendingSource, '', 'a switched caller gets no token back');
    const live = storedTokens(items, claimedEpoch);
    assert.strictEqual(live.accessToken, 'rotated-token',
      'the rotation is adopted live after the restore releases its locks');
    assert.strictEqual(live.brokerRefresh, 'rotated-broker');
    assert.strictEqual(storedTokens(items, epoch), null,
      'no bundle is written back to the dead epoch');
  } finally {
    releaseFence();
    releaseRefresh();
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a rotation captured at the claim epoch survives a failed switch', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const claimedEpoch = epoch + 1;
  const switchEpoch = epoch + 2;
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  let refreshStartedResolve;
  const refreshStarted = new Promise((resolve) => { refreshStartedResolve = resolve; });
  let releaseAuthorize;
  const authorizeGate = new Promise((resolve) => { releaseAuthorize = resolve; });
  let authorizeStartedResolve;
  const authorizeStarted = new Promise((resolve) => { authorizeStartedResolve = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        authorizeStartedResolve();
        await authorizeGate;
        return { access_token: 'new-token' };
      },
      refresh: async () => {
        refreshStartedResolve();
        await refreshGate;
        return { access_token: 'rotated-token', broker_refresh: 'rotated-broker',
          expires_in: 3600 };
      },
    },
  };
  const realFetch = global.fetch;
  global.fetch = async (url) => String(url).indexOf('/v4/users/me/identity') >= 0
    ? { ok: false, status: 400, json: async () => null }
    : { ok: false, status: 0, json: async () => null };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker',
      expiresAt: 1 }, epoch);
    loadPlugin(handlers);
    let reply = null;
    const connecting = handlers.config({ type: 'connect' },
      (value) => { reply = value; });
    await authorizeStarted;
    assert.strictEqual(health.accountEpoch(), claimedEpoch);

    // A source instance captures at the claim epoch and completes its rotation there
    // while the authorize is still out: a normal write at the then-live epoch.
    const pendingSource = health.ensureAccessToken();
    await refreshStarted;
    releaseRefresh();
    assert.strictEqual(await pendingSource, 'rotated-token');
    assert.strictEqual(storedTokens(items, claimedEpoch).brokerRefresh, 'rotated-broker',
      'the rotation landed at the claim epoch');

    // The authorize succeeds for a new account, the switch writes its bundle, then the
    // identity check rejects it: the restore must resurrect the claimed rotation, not
    // the superseded prior bundle.
    releaseAuthorize();
    await connecting;
    assert.strictEqual(reply.connected, true, 'the prior account stays connected');
    assert.match(reply.error, /No Google Health account for this sign-in/);
    assert.strictEqual(health.accountEpoch(), switchEpoch);
    const live = storedTokens(items, switchEpoch);
    assert.strictEqual(live.accessToken, 'rotated-token',
      'the live bundle is the claimed-epoch rotation, not the stale prior bundle');
    assert.strictEqual(live.brokerRefresh, 'rotated-broker');
    assert.strictEqual(tokenValues(items).includes('new-token'), false,
      'the failed new-account token survives nowhere');
    assert.strictEqual(storedTokens(items, epoch), null, 'the prior epoch is deleted');
    assert.strictEqual(storedTokens(items, claimedEpoch).accessToken, 'rotated-token',
      'the claimed copy stays as dead-epoch litter per existing keep semantics');
  } finally {
    releaseRefresh();
    releaseAuthorize();
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a rotation landing after the switch bump is adopted by the failed-switch restore', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const claimedEpoch = epoch + 1;
  const switchEpoch = epoch + 2;
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => { releaseRefresh = resolve; });
  let refreshStartedResolve;
  const refreshStarted = new Promise((resolve) => { refreshStartedResolve = resolve; });
  let releaseAuthorize;
  const authorizeGate = new Promise((resolve) => { releaseAuthorize = resolve; });
  let authorizeStartedResolve;
  const authorizeStarted = new Promise((resolve) => { authorizeStartedResolve = resolve; });
  let releaseIdentity;
  const identityGate = new Promise((resolve) => { releaseIdentity = resolve; });
  let identityStartedResolve;
  const identityStarted = new Promise((resolve) => { identityStartedResolve = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        authorizeStartedResolve();
        await authorizeGate;
        return { access_token: 'new-token' };
      },
      refresh: async () => {
        refreshStartedResolve();
        await refreshGate;
        return { access_token: 'rotated-token', broker_refresh: 'rotated-broker',
          expires_in: 3600 };
      },
    },
  };
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).indexOf('/v4/users/me/identity') >= 0) {
      identityStartedResolve();
      await identityGate;
      return { ok: false, status: 400, json: async () => null };
    }
    return { ok: false, status: 0, json: async () => null };
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker',
      expiresAt: 1 }, epoch);
    loadPlugin(handlers);
    let reply = null;
    const connecting = handlers.config({ type: 'connect' },
      (value) => { reply = value; });
    await authorizeStarted;

    const pendingSource = health.ensureAccessToken();
    await refreshStarted;

    // The authorize lands first: switch epoch bumped, new bundle written, identity
    // check still out. The source rotation lands now: live adoption sees a different
    // account's bundle and skips, but the captured write lands at the claimed epoch.
    releaseAuthorize();
    await identityStarted;
    assert.strictEqual(health.accountEpoch(), switchEpoch);
    releaseRefresh();
    assert.strictEqual(await pendingSource, '', 'a switched caller gets no token back');
    assert.strictEqual(storedTokens(items, claimedEpoch).accessToken, 'rotated-token',
      'the rotation landed at the claimed epoch after the bump');
    assert.strictEqual(storedTokens(items, switchEpoch).accessToken, 'new-token',
      'adoption did not touch the new-account bundle');

    // The identity check rejects the switch: the restore reads the claimed rotation
    // and resurrects it at the live epoch instead of the superseded prior bundle.
    releaseIdentity();
    await connecting;
    assert.strictEqual(reply.connected, true, 'the prior account stays connected');
    const live = storedTokens(items, switchEpoch);
    assert.strictEqual(live.accessToken, 'rotated-token',
      'the live bundle is the claimed-epoch rotation');
    assert.strictEqual(live.brokerRefresh, 'rotated-broker');
    assert.strictEqual(tokenValues(items).includes('new-token'), false);
    assert.strictEqual(storedTokens(items, epoch), null, 'the prior epoch is deleted');
  } finally {
    releaseRefresh();
    releaseAuthorize();
    releaseIdentity();
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a connect during a refresh wins and the old bundle is discarded', async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'old-token'], ['gh.brokerRefresh', 'old-broker']]);
  let releaseRefresh;
  const gate = new Promise((resolve) => { releaseRefresh = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      refresh: async () => {
        await gate;
        return { access_token: 'old-account-rotated', broker_refresh: 'old-broker-rotated' };
      },
      authorize: async () => ({ access_token: 'new-token' }),
    },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    loadPlugin(handlers);
    const source = responder();
    const pending = handlers.source({}, source.handlers);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    let reply = null;
    const connecting = handlers.config({ type: 'connect' }, (value) => { reply = value; });
    releaseRefresh();
    await pending;
    await connecting;
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    assert.strictEqual(source.result.error, 'AUTH_REQUIRED');
    assert.strictEqual(source.result.data, null, 'the old account answers nothing');
    assert.strictEqual(reply.connected, true);
    assert.strictEqual(storedTokens(items).accessToken, 'new-token', 'the connect wins');
    assert.strictEqual(storedTokens(items).brokerRefresh, '');
    assert.notStrictEqual(storedTokens(items).accessToken, 'old-account-rotated',
      'the live epoch never holds the old rotation (dead-epoch litter is allowed)');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a disconnect during a refresh leaves no token behind', async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'old-token'], ['gh.brokerRefresh', 'old-broker']]);
  let releaseRefresh;
  const gate = new Promise((resolve) => { releaseRefresh = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      refresh: async () => {
        await gate;
        return { access_token: 'old-account-rotated', broker_refresh: 'old-broker-rotated' };
      },
    },
  };
  try {
    loadPlugin(handlers);
    const source = responder();
    const pending = handlers.source({}, source.handlers);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    let reply = null;
    const disconnecting = handlers.config({ type: 'disconnect' }, (value) => { reply = value; });
    releaseRefresh();
    await pending;
    await disconnecting;

    assert.strictEqual(source.result.error, 'AUTH_REQUIRED');
    assert.strictEqual(reply.connected, false);
    assert.strictEqual(items.has('gh.accessToken'), false);
    assert.strictEqual(items.has('gh.brokerRefresh'), false);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('config: a connect whose bundle write lands but fails restores the prior bundle', async () => {
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  const switchEpoch = epoch + 2;
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    storage: {
      getItem: async (key) => (items.has(key) ? items.get(key) : null),
      setItem: async (key, value) => {
        // The new account's write reaches the keychain and then reports failure.
        items.set(key, String(value));
        if (key === health.tokenKey(switchEpoch)) throw new Error('keychain locked');
      },
      removeItem: async (key) => { items.delete(key); },
    },
    oauth: { authorize: async () => ({ access_token: 'new-token' }) },
  };
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 1111 },
      epoch);
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });

    assert.strictEqual(reply.connected, true, 'the prior account is still connected');
    assert.strictEqual(typeof reply.error, 'string');
    assert.strictEqual(health.accountEpoch(), switchEpoch, 'no rewind');
    assert.deepStrictEqual(await health.readTokenBundle(switchEpoch),
      { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 1111 },
      'the failure restore overwrote the half-written bundle with the prior one');
    assert.strictEqual(tokenValues(items).includes('new-token'), false,
      'the new account token does not survive the failure');
    assert.strictEqual(handlers.refreshes, 0);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('config: disconnect clears the tokens, the account state and bumps the epoch', async () => {
  global.localStorage = fakeStorage();
  const items = new Map();
  const handlers = { items, refreshes: 0 };
  try {
    const before = health.accountEpoch();
    seedTokens(items, { accessToken: 'token', brokerRefresh: 'broker' }, before);
    // A bundle under a key this disconnect never owns must survive it untouched.
    seedTokens(items, { accessToken: 'other-account' }, before + 5);
    health.writeSettings({ theme: 'light', heartDevice: 'Old Band', metrics: { spo2: true } });
    health.saveDevices(['Old Band']);
    loadPlugin(handlers);

    let reply = null;
    await handlers.config({ type: 'disconnect' }, (value) => { reply = value; });
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    assert.strictEqual(reply.connected, false);
    assert.strictEqual(storedTokens(items, before), null, 'this account bundle is gone');
    assert.strictEqual(storedTokens(items, before + 5).accessToken, 'other-account',
      'another key is never touched');
    // One bump before the tokens are cleared, one after: anything that started mid-switch
    // sees a different epoch at its final check.
    assert.strictEqual(health.accountEpoch(), before + 2);
    assert.deepStrictEqual(health.readDevices(), []);
    const settings = health.readSettings();
    assert.strictEqual(settings.theme, 'light', 'display preferences survive');
    assert.strictEqual(settings.metrics, undefined);
    assert.strictEqual(settings.heartDevice, '');
    assert.strictEqual(handlers.refreshes, 1);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('handlers: a source request without a token replies AUTH_REQUIRED', async () => {
  global.localStorage = fakeStorage();
  const handlers = { items: new Map(), refreshes: 0 };
  try {
    loadPlugin(handlers);
    const source = responder();
    await handlers.source({}, source.handlers);

    assert.strictEqual(source.result.error, 'AUTH_REQUIRED');
    assert.strictEqual(source.result.data, null);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a switch during a fetch writes and answers nothing from the old account', async () => {
  global.localStorage = fakeStorage();
  const handlers = { items: new Map([['gh.accessToken', 'old-token']]), refreshes: 0 };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realFetch = global.fetch;
  global.fetch = async () => {
    await gate;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        rollupDataPoints: [{ steps: { countSum: '111' } }],
        dataPoints: [sample('Old Band', '2026-12-08T10:00:00Z', 70)],
      }),
    };
  };
  try {
    const now = Date.now();
    health.writeSettings({ heartDevice: 'Old Band' });
    health.saveDevices(['Old Band']);
    loadPlugin(handlers);

    const source = responder();
    const pending = handlers.source({}, source.handlers);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    // Exactly what the disconnect handler does while the fetch is in flight.
    health.bumpAccountEpoch();
    health.clearAccountState();
    release();
    await pending;

    assert.strictEqual(source.result.error, 'AUTH_REQUIRED');
    assert.strictEqual(source.result.data, null, 'no old-account reading is answered');
    assert.deepStrictEqual(health.readDevices(), [], 'no old device is re-added');
    assert.deepStrictEqual(cacheKeys(), [],
      'no old-account cache is written, under any date or device key');
    assert.strictEqual(health.readSettings().metrics, undefined,
      'no detection from the old account');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a switch before a cached reply answers no old data', async () => {
  global.localStorage = fakeStorage();
  const handlers = {
    items: new Map([['gh.accessToken', 'token']]),
    refreshes: 0,
    readSource: async () => {
      // The account switches while the handler resolves the watch's units.
      health.bumpAccountEpoch();
      health.clearAccountState();
      return { instances: [{ properties: { distance: { shortText: { text: 'km' } } } }] };
    },
  };
  const realFetch = global.fetch;
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    return { ok: false, status: 0, json: async () => null };
  };
  try {
    health.writeSettings({ units: 'auto' });
    const now = Date.now();
    health.cacheWrite(health.cacheKey(now), { values: { steps: 5 }, updatedAtMs: now }, now, false);
    loadPlugin(handlers);

    const source = responder();
    await handlers.source({}, source.handlers);

    assert.strictEqual(source.result.error, 'AUTH_REQUIRED');
    assert.strictEqual(source.result.data, null, 'the cached old reading is not answered');
    assert.deepStrictEqual(calls, [], 'nothing is fetched for a switched account');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a refresh action after a switch answers no old data and caches nothing', async () => {
  global.localStorage = fakeStorage();
  const handlers = { items: new Map([['gh.accessToken', 'old-token']]), refreshes: 0 };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realFetch = global.fetch;
  global.fetch = async () => {
    await gate;
    return {
      ok: true,
      status: 200,
      json: async () => ({ rollupDataPoints: [{ steps: { countSum: '222' } }] }),
    };
  };
  try {
    loadPlugin(handlers);
    const action = responder();
    const pending = handlers.action({ action: 'refresh' }, action.handlers);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    health.bumpAccountEpoch();
    health.clearAccountState();
    release();
    await pending;

    assert.strictEqual(action.result.error, 'AUTH_REQUIRED');
    assert.strictEqual(action.result.ok, null);
    assert.strictEqual(handlers.refreshes, 0, 'subscribers are not told about old data');
    assert.deepStrictEqual(cacheKeys(), [], 'nothing is cached under any key');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a switch while the status devices load leaves no old device', async () => {
  global.localStorage = fakeStorage();
  const handlers = { items: new Map([['gh.accessToken', 'token']]), refreshes: 0 };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realFetch = global.fetch;
  global.fetch = async () => {
    await gate;
    return {
      ok: true,
      status: 200,
      json: async () => ({ dataPoints: [sample('Old Band', '2026-12-08T10:00:00Z', 70)] }),
    };
  };
  try {
    loadPlugin(handlers);
    let reply = null;
    const pending = handlers.config({ type: 'status' }, (value) => { reply = value; });
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    health.bumpAccountEpoch();
    health.clearAccountState();
    release();
    await pending;

    assert.deepStrictEqual(reply.devices, []);
    assert.deepStrictEqual(health.readDevices(), [], 'the old account device is not saved');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('config: a failed epoch write still replies to connect and disconnect', async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'old-token']]);
  const handlers = { items, refreshes: 0, oauth: { authorize: async () => ({ access_token: 'new' }) } };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    const realSetItem = global.localStorage.setItem;
    global.localStorage.setItem = (key, value) => {
      if (key === 'gh.accountEpoch') throw new Error('storage full');
      realSetItem(key, value);
    };
    loadPlugin(handlers);

    let connected = null;
    await handlers.config({ type: 'connect' }, (value) => { connected = value; });
    assert.strictEqual(connected.connected, true);

    let disconnected = null;
    await handlers.config({ type: 'disconnect' }, (value) => { disconnected = value; });
    assert.strictEqual(disconnected.connected, false);
    assert.strictEqual(items.has('gh.accessToken'), false);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('handlers: a failed epoch read still replies to a source request', async () => {
  global.localStorage = fakeStorage();
  const handlers = { items: new Map(), refreshes: 0 };
  try {
    const realGetItem = global.localStorage.getItem;
    global.localStorage.getItem = (key) => {
      if (key === 'gh.accountEpoch') throw new Error('storage unreadable');
      return realGetItem(key);
    };
    loadPlugin(handlers);
    const source = responder();
    await handlers.source({}, source.handlers);

    assert.strictEqual(source.result.error, 'AUTH_REQUIRED');
    assert.strictEqual(source.result.data, null);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a request that spans a connect answers nothing from the old account', async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'old-token']]);
  let releaseAuthorize;
  const gate = new Promise((resolve) => { releaseAuthorize = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        await gate;
        return { access_token: 'new-token' };
      },
    },
  };
  // The fetch is held open, so the request is still in flight when the connect finishes.
  let releaseFetch;
  const fetchGate = new Promise((resolve) => { releaseFetch = resolve; });
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    // The linked-account check runs inside connect; only the readings fetch is held open.
    if (String(url).indexOf('/v4/users/me/identity') >= 0) {
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (String(url).indexOf('openidconnect') >= 0) {
      return { ok: false, status: 401, json: async () => ({}) };
    }
    await fetchGate;
    return {
      ok: true,
      status: 200,
      json: async () => ({ rollupDataPoints: [{ steps: { countSum: '111' } }] }),
    };
  };
  try {
    loadPlugin(handlers);
    let reply = null;
    const connecting = handlers.config({ type: 'connect' }, (value) => { reply = value; });
    // The connect has already bumped the epoch once and is inside the authorize.
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    const source = responder();
    const pending = handlers.source({}, source.handlers);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    releaseAuthorize();
    await connecting;
    releaseFetch();
    await pending;

    assert.strictEqual(reply.connected, true);
    // A request that *starts and finishes* during the authorize uses the prior account; one
    // that finishes after the switch landed captured an epoch that is no longer current.
    assert.strictEqual(source.result.error, 'AUTH_REQUIRED',
      'the request captured the epoch of the switch in progress');
    assert.strictEqual(source.result.data, null);
    assert.deepStrictEqual(cacheKeys(), [],
      'nothing is cached for the account that just changed');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a request that starts during a disconnect answers no old reading', async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'old-token'], ['gh.brokerRefresh', 'old-broker']]);
  let releaseRemove;
  const gate = new Promise((resolve) => { releaseRemove = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    storage: {
      getItem: async (key) => (items.has(key) ? items.get(key) : null),
      setItem: async (key, value) => { items.set(key, String(value)); },
      removeItem: async (key) => {
        if (key === 'gh.brokerRefresh') await gate;
        items.delete(key);
      },
    },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ rollupDataPoints: [{ steps: { countSum: '111' } }] }),
  });
  try {
    health.writeSettings({ heartDevice: 'Old Band' });
    health.saveDevices(['Old Band']);
    const now = Date.now();
    health.cacheWrite(health.cacheKey(now, 'Old Band'),
      { values: { steps: 9 }, updatedAtMs: now }, now, false);
    const before = health.accountEpoch();
    loadPlugin(handlers);

    let reply = null;
    const disconnecting = handlers.config({ type: 'disconnect' }, (value) => { reply = value; });
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    const source = responder();
    const pending = handlers.source({}, source.handlers);
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    releaseRemove();
    await disconnecting;
    await pending;

    assert.strictEqual(reply.connected, false);
    assert.strictEqual(health.accountEpoch(), before + 2,
      'the epoch moves again after the tokens are cleared');
    assert.strictEqual(source.result.error, 'AUTH_REQUIRED');
    assert.strictEqual(source.result.data, null);
    assert.deepStrictEqual(cacheKeys(), [], 'nothing is cached under any key');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a failed connect restores the prior account', async () => {
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        throw new Error('user cancelled');
      },
    },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    seedTokens(items,
      { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 9999999999999 }, epoch);
    health.writeSettings({ theme: 'light' });
    loadPlugin(handlers);

    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });

    assert.strictEqual(reply.connected, true, 'the prior account is still connected');
    assert.strictEqual(health.accountEpoch(), epoch + 1, 'the claim epoch stays: no rewind');
    assert.deepStrictEqual(await health.readTokenBundle(epoch + 1),
      { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 9999999999999 },
      'the prior bundle is readable at the current epoch');
    assert.strictEqual(health.readSettings().theme, 'light', 'no account state was cleared');

    let status = null;
    await handlers.config({ type: 'status' }, (value) => { status = value; });
    assert.strictEqual(status.connected, true, 'status still reports the old account');
    assert.strictEqual(status.expiresAt, 9999999999999);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a disconnect during the status device load reports the account state now', async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'token']]);
  const handlers = { items, refreshes: 0 };
  let releaseFetch;
  const gate = new Promise((resolve) => { releaseFetch = resolve; });
  const realFetch = global.fetch;
  global.fetch = async () => {
    await gate;
    return {
      ok: true,
      status: 200,
      json: async () => ({ dataPoints: [sample('Old Band', '2026-12-08T10:00:00Z', 70)] }),
    };
  };
  try {
    global.localStorage.setItem('gh.expiresAt', String(Date.now() + 3600000));
    loadPlugin(handlers);

    let reply = null;
    const pending = handlers.config({ type: 'status' }, (value) => { reply = value; });
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    await handlers.config({ type: 'disconnect' }, () => {});
    releaseFetch();
    await pending;

    assert.strictEqual(reply.connected, false,
      'the reply describes the account that is current, not the one that was');
    assert.strictEqual(reply.expiresAt, null);
    assert.deepStrictEqual(reply.devices, []);
    assert.deepStrictEqual(health.readDevices(), [], 'no old device is saved');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a refresh that never resolves is abandoned instead of holding the lock', async () => {
  const hung = new Promise(() => {});
  await assert.rejects(health.withTimeout(hung, 5),
    (error) => error.code === 'REFRESH_TIMEOUT');
  assert.strictEqual(await health.withTimeout(Promise.resolve('ok'), 50), 'ok');
});

test('account: connect bumps the epoch before the authorize resolves', async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'old-token']]);
  let releaseAuthorize;
  const gate = new Promise((resolve) => { releaseAuthorize = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        await gate;
        return { access_token: 'new-token' };
      },
    },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    const before = health.accountEpoch();
    loadPlugin(handlers);
    const connecting = handlers.config({ type: 'connect' }, () => {});
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    // Still inside the authorize. Without this bump an in-flight request would not know the
    // account is changing, and its final check would pass with the old account's readings.
    assert.strictEqual(health.accountEpoch(), before + 1, 'the epoch moves on connect entry');

    releaseAuthorize();
    await connecting;
    assert.strictEqual(health.accountEpoch(), before + 2, 'and again once the tokens land');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('config: a hung authorize does not block a disconnect', { timeout: 3000 }, async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'old-token'], ['gh.brokerRefresh', 'old-broker']]);
  const handlers = {
    items,
    refreshes: 0,
    oauth: { authorize: () => new Promise(() => {}) },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    loadPlugin(handlers);
    // A connect parked in the authorize, which is where a user can leave it for ever.
    handlers.config({ type: 'connect' }, () => {});
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    let reply = null;
    await handlers.config({ type: 'disconnect' }, (value) => { reply = value; });

    assert.strictEqual(reply.connected, false, 'the disconnect is answered regardless');
    assert.strictEqual(items.has('gh.accessToken'), false);
    assert.strictEqual(items.has('gh.brokerRefresh'), false);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a connect whose authorize lands after a disconnect saves nothing', async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'old-token'], ['gh.brokerRefresh', 'old-broker']]);
  let releaseAuthorize;
  const gate = new Promise((resolve) => { releaseAuthorize = resolve; });
  let authorizeEntered;
  const entered = new Promise((resolve) => { authorizeEntered = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        authorizeEntered();
        await gate;
        return { access_token: 'abandoned-token' };
      },
    },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    loadPlugin(handlers);
    let connected = null;
    const connecting = handlers.config({ type: 'connect' }, (value) => { connected = value; });
    // Wait until the connect has claimed its epoch and reached the authorize gate:
    // a fixed tick can fire first under load, letting the disconnect land before the
    // claim, after which the late connect legitimately claims the live epoch.
    await entered;

    let disconnected = null;
    await handlers.config({ type: 'disconnect' }, (value) => { disconnected = value; });
    assert.strictEqual(disconnected.connected, false);

    const afterDisconnect = health.accountEpoch();

    // The abandoned authorize resolves late: its bundle must not come back.
    releaseAuthorize();
    await connecting;

    assert.strictEqual(connected.connected, false, 'the abandoned connect is not a success');
    assert.ok(health.accountEpoch() >= afterDisconnect,
      'the epoch never goes backwards: an old epoch cannot become current again');
    assert.strictEqual(storedTokens(items, health.accountEpoch()), null,
      'no bundle is readable at the current epoch');
    assert.strictEqual(tokenValues(items).includes('abandoned-token'), false);
    assert.strictEqual(items.has('gh.accessToken'), false);
    assert.strictEqual(items.has('gh.brokerRefresh'), false);
    assert.strictEqual(handlers.refreshes, 1, 'only the disconnect refreshes subscribers');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a failed connect does not rewind an epoch another switch moved', async () => {
  global.localStorage = fakeStorage();
  const items = new Map([['gh.accessToken', 'old-token']]);
  let releaseAuthorize;
  const gate = new Promise((resolve) => { releaseAuthorize = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        await gate;
        throw new Error('user cancelled');
      },
    },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    const before = health.accountEpoch();
    loadPlugin(handlers);
    // Drain floating work from earlier tests so its token writes cannot land here.
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    let reply = null;
    const connecting = handlers.config({ type: 'connect' }, (value) => { reply = value; });
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    // Two other switches land while the user is still deciding.
    health.bumpAccountEpoch();
    health.bumpAccountEpoch();
    releaseAuthorize();
    await connecting;

    assert.strictEqual(reply.connected, false, 'the epoch the other switch took holds no bundle');
    assert.strictEqual(health.accountEpoch(), before + 3, 'the other switches keep their epoch');
    assert.strictEqual(storedTokens(items, before + 1).accessToken, 'old-token',
      'the holdover is still there, unread');
    assert.strictEqual(items.has('gh.accessToken'), false, 'the legacy key was migrated');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: both epoch bumps failing still leaves the new account readable', async () => {
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    oauth: { authorize: async () => ({ access_token: 'new-token' }) },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker' }, epoch);
    const realSetItem = global.localStorage.setItem;
    global.localStorage.setItem = (key, value) => {
      if (key === 'gh.accountEpoch') throw new Error('storage full');
      realSetItem(key, value);
    };
    loadPlugin(handlers);

    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });

    assert.strictEqual(reply.connected, true);
    assert.strictEqual(health.accountEpoch(), epoch, 'no bump could be stored');
    // Both bumps failed, so the claim epoch is the current epoch and its bundle is the new
    // account's only copy: the cleanup must never remove what it just wrote.
    assert.strictEqual(storedTokens(items, epoch).accessToken, 'new-token');

    let status = null;
    await handlers.config({ type: 'status' }, (value) => { status = value; });
    assert.strictEqual(status.connected, true, 'status reads the bundle it just wrote');
    assert.ok(status.expiresAt > Date.now(), 'the fallback expiry is reported');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a hung authorize keeps the prior account readable and usable', async () => {
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  const items = new Map();
  const handlers = {
    items,
    refreshes: 0,
    oauth: { authorize: () => new Promise(() => {}) },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ rollupDataPoints: [{ steps: { countSum: '7' } }] }),
  });
  try {
    seedTokens(items, {
      accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: Date.now() + 3600000,
    }, epoch);
    loadPlugin(handlers);

    handlers.config({ type: 'connect' }, () => {});
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    assert.strictEqual(health.accountEpoch(), epoch + 1, 'the claim epoch is current');
    assert.strictEqual(storedTokens(items, epoch + 1).accessToken, 'old-token',
      'the holdover is readable while the user decides');

    let status = null;
    await handlers.config({ type: 'status' }, (value) => { status = value; });
    assert.strictEqual(status.connected, true, 'the prior account is still connected');

    // A request that starts and finishes during the authorize uses the prior account.
    const source = responder();
    await handlers.source({}, source.handlers);
    assert.strictEqual(source.result.error, null, 'the request is not blocked');
    assert.ok(source.result.data, 'the prior account answers it');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('tokens: a cancelled connect migrates the legacy keys and keeps them readable', async () => {
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  const items = new Map([
    ['gh.accessToken', 'legacy-token'],
    ['gh.brokerRefresh', 'legacy-broker'],
  ]);
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        throw new Error('user cancelled');
      },
    },
  };
  try {
    global.localStorage.setItem('gh.expiresAt', '4444');
    loadPlugin(handlers);

    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });

    assert.strictEqual(reply.connected, true);
    assert.deepStrictEqual(await health.readTokenBundle(epoch + 1),
      { accessToken: 'legacy-token', brokerRefresh: 'legacy-broker', expiresAt: 4444 },
      'the migrated bundle is readable at the claim epoch');
    assert.strictEqual(items.has('gh.accessToken'), false,
      'the legacy keys go only after the bundle write');
    assert.strictEqual(global.localStorage.getItem('gh.expiresAt'), null);
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a failed bump cannot make a failed connect rewind another switch', async () => {
  global.localStorage = fakeStorage();
  const epoch = health.accountEpoch();
  const items = new Map();
  let releaseAuthorize;
  const gate = new Promise((resolve) => { releaseAuthorize = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        await gate;
        throw new Error('user cancelled');
      },
    },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    seedTokens(items, { accessToken: 'old-token' }, epoch);
    const realSetItem = global.localStorage.setItem;
    // The entry bump cannot be stored, so this connect claims no epoch of its own.
    global.localStorage.setItem = (key, value) => {
      if (key === 'gh.accountEpoch') throw new Error('storage full');
      realSetItem(key, value);
    };
    loadPlugin(handlers);

    let reply = null;
    const connecting = handlers.config({ type: 'connect' }, (value) => { reply = value; });
    await new Promise((resolve) => { setTimeout(resolve, 0); });

    // Another instance switches the account while the user is still deciding.
    global.localStorage.setItem = realSetItem;
    health.bumpAccountEpoch();
    const switched = health.accountEpoch();
    releaseAuthorize();
    await connecting;

    assert.strictEqual(reply.connected, false);
    assert.strictEqual(health.accountEpoch(), switched,
      'the other switch keeps the epoch it took');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('errors: a server refusal answers UNKNOWN, not a permission complaint', async () => {
  global.localStorage = fakeStorage();
  const handlers = { items: new Map([['gh.accessToken', 'token']]), refreshes: 0 };
  const core = ['/steps/dataPoints:dailyRollUp', '/active-zone-minutes/', '/sleep/',
    'heart-rate/dataPoints', 'daily-resting-heart-rate'];
  const realFetch = global.fetch;
  global.fetch = async (url) => (core.some((part) => String(url).includes(part))
    ? { ok: false, status: 403, json: async () => null }
    : { ok: true, status: 200, json: async () => ({}) });
  try {
    global.localStorage.setItem('gh.expiresAt', String(Date.now() + 3600000));
    loadPlugin(handlers);
    const source = responder();
    await handlers.source({}, source.handlers);

    assert.strictEqual(source.result.error, 'UNKNOWN');
    assert.strictEqual(source.result.data, null);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('errors: a blocked fetch still reports PERMISSION_DENIED end to end', async () => {
  global.localStorage = fakeStorage();
  const handlers = { items: new Map([['gh.accessToken', 'token']]), refreshes: 0 };
  const realFetch = global.fetch;
  global.fetch = async () => {
    const error = new Error('blocked');
    error.name = 'NotAllowedError';
    throw error;
  };
  try {
    global.localStorage.setItem('gh.expiresAt', String(Date.now() + 3600000));
    loadPlugin(handlers);
    const source = responder();
    await handlers.source({}, source.handlers);

    assert.strictEqual(source.result.error, 'PERMISSION_DENIED',
      'a blocked permission is the one that asks the user to allow Internet');
    assert.strictEqual(source.result.data, null);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('account: a connect write that lands after another switch is unreadable', async () => {
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const items = new Map();
  // The connect stores its bundle under the epoch it claims: two bumps on from here.
  const switchEpoch = epoch + 2;
  let releaseWrite;
  const writeGate = new Promise((resolve) => { releaseWrite = resolve; });
  let writeStarted;
  const started = new Promise((resolve) => { writeStarted = resolve; });
  const handlers = {
    items,
    refreshes: 0,
    storage: {
      getItem: async (key) => (items.has(key) ? items.get(key) : null),
      setItem: async (key, value) => {
        if (key === health.tokenKey(switchEpoch)) {
          writeStarted();
          await writeGate;
        }
        items.set(key, String(value));
      },
      removeItem: async (key) => { items.delete(key); },
    },
    oauth: { authorize: async () => ({ access_token: 'connect-token' }) },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    seedTokens(items, { accessToken: 'old-token' }, epoch);
    loadPlugin(handlers);
    let reply = null;
    const connecting = handlers.config({ type: 'connect' }, (value) => { reply = value; });
    await started;

    // Another instance switches the account while that write is still in the air.
    health.bumpAccountEpoch();
    releaseWrite();
    await connecting;

    assert.strictEqual(reply.connected, false, 'the connect cannot claim the account');
    assert.strictEqual(storedTokens(items, health.accountEpoch()), null,
      'no bundle is readable under the epoch that is now current');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: connection mode defaults to managed and accepts only custom', () => {
  assert.strictEqual(health.normalizeSettings({}).connection, 'managed');
  assert.strictEqual(health.normalizeSettings({ connection: 'custom' }).connection, 'custom');
  for (const connection of ['Custom', 'byo', '', 0, null, ['custom'], {}]) {
    assert.strictEqual(health.normalizeSettings({ connection }).connection, 'managed');
  }
});

test('custom token: all three parts are required and bounded', () => {
  assert.strictEqual(health.customTokenBundle(null), null);
  assert.strictEqual(health.customTokenBundle({}), null);
  assert.strictEqual(health.customTokenBundle({ clientId: 'id', clientSecret: 'secret' }), null);
  assert.strictEqual(health.customTokenBundle(
    { clientId: 'id', clientSecret: 'secret', refreshToken: 'token' }).customClientId, 'id');
  assert.strictEqual(health.customTokenBundle(
    { clientId: 'id', clientSecret: 'secret', refreshToken: 'x'.repeat(2049) }), null);
  assert.strictEqual(health.customTokenBundle(
    { clientId: 'id', clientSecret: 'x'.repeat(513), refreshToken: 'token' }), null);
});

test('custom token: refresh exchanges the refresh token and keeps the custom fields', async () => {
  const realFetch = global.fetch;
  let seen = null;
  global.fetch = async (url, options) => {
    seen = { url: url, options: options };
    return { ok: true, status: 200,
      json: async () => ({ access_token: 'fresh', expires_in: 3600 }) };
  };
  try {
    const result = await health.refreshCustomToken({
      customClientId: 'client', customClientSecret: 'secret', customRefreshToken: 'refresh',
      accountEmail: 'custom@example.com',
    });
    assert.match(seen.url, /^https:\/\/oauth2\.googleapis\.com\/token$/);
    assert.match(seen.options.body, /grant_type=refresh_token/);
    assert.match(seen.options.body, /refresh_token=refresh/);
    assert.strictEqual(result.bundle.accountEmail, 'custom@example.com', 'a refresh keeps the account line');
    assert.strictEqual(result.bundle.accessToken, 'fresh');
    assert.strictEqual(result.bundle.customRefreshToken, 'refresh');
    assert.ok(result.bundle.expiresAt > Date.now());
  } finally {
    global.fetch = realFetch;
  }
});

test('custom token: a rejected refresh is revoked but a network failure is not', async () => {
  const realFetch = global.fetch;
  try {
    global.fetch = async () => ({ ok: false, status: 400, json: async () => null });
    assert.deepStrictEqual(await health.refreshCustomToken(
      { customClientId: 'c', customClientSecret: 's', customRefreshToken: 'r' }),
      { revoked: true });
    global.fetch = async () => ({ ok: false, status: 500, json: async () => null });
    assert.deepStrictEqual(await health.refreshCustomToken(
      { customClientId: 'c', customClientSecret: 's', customRefreshToken: 'r' }), {});
    global.fetch = async () => { throw new Error('offline'); };
    assert.deepStrictEqual(await health.refreshCustomToken(
      { customClientId: 'c', customClientSecret: 's', customRefreshToken: 'r' }), {});
  } finally {
    global.fetch = realFetch;
  }
});

test('custom token: an expired access token refreshes straight against Google', async () => {
  const items = new Map();
  const realFetch = global.fetch;
  global.Pebble = tokenPebble(items);
  global.localStorage = fakeStorage();
  global.fetch = async () => ({ ok: true, status: 200,
    json: async () => ({ access_token: 'fresh', expires_in: 3600 }) });
  try {
    const epoch = health.accountEpoch();
    await health.writeTokenBundle(epoch, {
      accessToken: '', brokerRefresh: '', expiresAt: 1,
      customClientId: 'client', customClientSecret: 'secret', customRefreshToken: 'refresh',
    });
    assert.strictEqual(await health.ensureAccessToken(), 'fresh');
    const stored = await health.readTokenBundle(epoch);
    assert.strictEqual(stored.accessToken, 'fresh');
    assert.strictEqual(stored.customRefreshToken, 'refresh');
    assert.strictEqual(items.size, 1);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('config: the status reply carries the seven pages, heartbeat and overview rows', async () => {
  global.localStorage = fakeStorage();
  const handlers = { items: new Map([['gh.accessToken', 'token']]), refreshes: 0 };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    // A four-page order saved before the Battery page existed.
    global.localStorage.setItem('gh.settings', JSON.stringify({
      pages: ['sleep', 'heart', 'overview', 'today'],
      heartbeat: false,
      overviewRows: 'HS',
    }));
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'status' }, (value) => { reply = value; });

    assert.deepStrictEqual(reply.settings.pages,
      ['overview', 'sleep', 'heart', 'today', 'body', 'battery', 'workouts']);
    assert.strictEqual(reply.settings.heartbeat, false);
    assert.strictEqual(reply.settings.overviewRows, 'HS');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: a stored five-page order gains body and workouts at the end', () => {
  const saved = health.normalizeSettings({ pages: ['overview', 'today', 'sleep', 'heart', 'battery'] });
  assert.deepStrictEqual(saved.pages, ['overview', 'today', 'sleep', 'heart', 'body', 'battery', 'workouts']);
});

test('tokens: a malformed broker refresh response keeps the old token', async () => {
  const items = new Map();
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 1 }, epoch);
  global.Pebble = tokenPebble(items, { refresh: async () => ({}) });
  try {
    assert.strictEqual(await health.ensureAccessToken(), 'old-token');
    assert.deepStrictEqual(storedTokens(items, epoch),
      { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 1 });
  } finally {
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('custom token: a 200 without an access token is transient, not revoked', async () => {
  const realFetch = global.fetch;
  try {
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ token_type: 'Bearer' }) });
    assert.deepStrictEqual(await health.refreshCustomToken(
      { customClientId: 'c', customClientSecret: 's', customRefreshToken: 'r' }), {});
  } finally {
    global.fetch = realFetch;
  }
});

test('status: a refreshable session refreshes and reports connected', async () => {
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const items = new Map();
  seedTokens(items, { accessToken: '', brokerRefresh: 'old-broker', expiresAt: Date.now() + 3600000 }, epoch);
  const handlers = {
    items, refreshes: 0,
    oauth: {
      refresh: async (slug, broker) => {
        assert.strictEqual(slug, 'google-health');
        assert.strictEqual(broker, 'old-broker');
        return { access_token: 'fresh-token', broker_refresh: 'new-broker', expires_in: 3600 };
      },
    },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'status' }, (value) => { reply = value; });
    assert.strictEqual(reply.connected, true);
    assert.strictEqual(reply.refreshable, true);
    assert.ok(reply.expiresAt > Date.now());
    const stored = storedTokens(items, epoch);
    assert.strictEqual(stored.accessToken, 'fresh-token');
    assert.strictEqual(stored.brokerRefresh, 'new-broker');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('errors: a failed refresh on a refreshable session reports OFFLINE', async () => {
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const items = new Map();
  seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 1 }, epoch);
  const handlers = {
    items, refreshes: 0,
    oauth: { refresh: async () => { throw new Error('offline'); } },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 401, json: async () => null });
  try {
    loadPlugin(handlers);
    const source = responder();
    await handlers.source({}, source.handlers);
    assert.strictEqual(source.result.error, 'OFFLINE');
    assert.strictEqual(source.result.data, null);
    assert.strictEqual(storedTokens(items, epoch).brokerRefresh, 'old-broker');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('handlers: a 401 on an unexpired token forces a refresh and retries', async () => {
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const items = new Map();
  seedTokens(items, {
    accessToken: 'stale-token', brokerRefresh: 'old-broker', expiresAt: Date.now() + 3600000,
  }, epoch);
  const handlers = {
    items, refreshes: 0,
    oauth: {
      refresh: async (slug, broker) => {
        assert.strictEqual(broker, 'old-broker');
        return { access_token: 'fresh-token', expires_in: 3600 };
      },
    },
  };
  const realFetch = global.fetch;
  const auths = [];
  global.fetch = async (url, init) => {
    const auth = (init && init.headers && init.headers.Authorization) || '';
    auths.push(auth);
    if (auth.indexOf('stale-token') !== -1) return { ok: false, status: 401, json: async () => null };
    return { ok: true, status: 200, json: async () => ({ rollupDataPoints: [{ steps: { countSum: '7' } }], dataPoints: [] }) };
  };
  try {
    loadPlugin(handlers);
    const source = responder();
    await handlers.source({}, source.handlers);
    assert.strictEqual(source.result.error, null);
    assert.ok(source.result.data);
    assert.strictEqual(storedTokens(items, epoch).accessToken, 'fresh-token');
    assert.ok(auths.some((a) => a.indexOf('Bearer stale-token') !== -1));
    assert.ok(auths.some((a) => a.indexOf('Bearer fresh-token') !== -1));
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('status: an expired access-only session reports not refreshable', async () => {
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const items = new Map();
  const past = Date.now() - 1000;
  seedTokens(items, { accessToken: 'old-token', brokerRefresh: '', expiresAt: past }, epoch);
  const handlers = { items, refreshes: 0 };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'status' }, (value) => { reply = value; });
    assert.strictEqual(reply.connected, true);
    assert.strictEqual(reply.refreshable, false);
    assert.strictEqual(reply.expiresAt, past);
    assert.strictEqual(handlers.oauthCalls.length, 0);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('handlers: a 401 after the expiry margin still forces one refresh', async () => {
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const items = new Map();
  const realNow = Date.now;
  const base = realNow();
  let skew = 0;
  Date.now = () => base + skew;
  seedTokens(items, { accessToken: 'stale-token', brokerRefresh: 'old-broker', expiresAt: base + 61000 }, epoch);
  const handlers = {
    items, refreshes: 0,
    oauth: { refresh: async () => ({ access_token: 'fresh-token', expires_in: 3600 }) },
  };
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    const auth = (init && init.headers && init.headers.Authorization) || '';
    if (auth.indexOf('stale-token') !== -1) {
      skew = 120000;
      return { ok: false, status: 401, json: async () => null };
    }
    return { ok: true, status: 200, json: async () => ({ rollupDataPoints: [{ steps: { countSum: '7' } }], dataPoints: [] }) };
  };
  try {
    loadPlugin(handlers);
    const source = responder();
    await handlers.source({}, source.handlers);
    assert.strictEqual(source.result.error, null);
    assert.ok(source.result.data);
    assert.strictEqual(storedTokens(items, epoch).accessToken, 'fresh-token');
    assert.ok(handlers.oauthCalls.some((call) => call[0] === 'refresh'));
  } finally {
    Date.now = realNow;
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('handlers: a 401 retry never refreshes an account that switched in between', async () => {
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const nextEpoch = epoch + 1;
  const items = new Map();
  const future = Date.now() + 3600000;
  seedTokens(items, { accessToken: 'stale-token', brokerRefresh: 'old-broker', expiresAt: future }, epoch);
  seedTokens(items, { accessToken: 'new-token', brokerRefresh: 'new-broker', expiresAt: future }, nextEpoch);
  let tokenReads = 0;
  let switched = false;
  const brokers = [];
  const handlers = {
    items, refreshes: 0,
    storage: {
      getItem: async (key) => {
        if (key === health.tokenKey(epoch) && ++tokenReads === 2 && !switched) {
          switched = true;
          global.localStorage.setItem('gh.accountEpoch', String(nextEpoch));
        }
        return items.has(key) ? items.get(key) : null;
      },
      setItem: async (key, value) => { items.set(key, String(value)); },
      removeItem: async (key) => { items.delete(key); },
    },
    oauth: {
      refresh: async (slug, broker) => {
        brokers.push(broker);
        return { access_token: 'unexpected', expires_in: 3600 };
      },
    },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 401, json: async () => null });
  try {
    loadPlugin(handlers);
    const source = responder();
    await handlers.source({}, source.handlers);
    assert.strictEqual(source.result.error, 'AUTH_REQUIRED');
    assert.deepStrictEqual(brokers, []);
    assert.deepStrictEqual(storedTokens(items, nextEpoch), {
      accessToken: 'new-token', brokerRefresh: 'new-broker', expiresAt: future,
    });
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('errors: a fenced revoked refresh still reports AUTH_REQUIRED', async () => {
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const items = new Map();
  const lockKey = health.tokenKey(epoch) + '.lock';
  const seed = { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 1 };
  seedTokens(items, seed, epoch);
  const handlers = {
    items, refreshes: 0,
    storage: {
      getItem: async (key) => {
        if (key === lockKey) throw new Error('lock storage down');
        return items.has(key) ? items.get(key) : null;
      },
      setItem: async (key, value) => { items.set(key, String(value)); },
      removeItem: async (key) => { items.delete(key); },
    },
    oauth: { refresh: async () => { throw { code: 'REFRESH_REVOKED' }; } },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 401, json: async () => null });
  try {
    loadPlugin(handlers);
    const source = responder();
    await handlers.source({}, source.handlers);
    assert.strictEqual(source.result.error, 'AUTH_REQUIRED');
    assert.deepStrictEqual(storedTokens(items, epoch), seed);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('handlers: a stale revoked refresh uses the newer rotated token', async () => {
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const items = new Map();
  const future = Date.now() + 3600000;
  seedTokens(items, { accessToken: 'stale-token', brokerRefresh: 'old-broker', expiresAt: future }, epoch);
  let freshCalls = 0;
  const handlers = {
    items, refreshes: 0,
    oauth: {
      refresh: async () => {
        seedTokens(items, { accessToken: 'new-token', brokerRefresh: 'new-broker', expiresAt: future }, epoch);
        throw { code: 'REFRESH_REVOKED' };
      },
    },
  };
  const realFetch = global.fetch;
  global.fetch = async (url, init) => {
    const auth = (init && init.headers && init.headers.Authorization) || '';
    if (auth.indexOf('new-token') !== -1) {
      freshCalls += 1;
      return { ok: true, status: 200, json: async () => ({ rollupDataPoints: [{ steps: { countSum: '7' } }], dataPoints: [] }) };
    }
    return { ok: false, status: 401, json: async () => null };
  };
  try {
    loadPlugin(handlers);
    const source = responder();
    await handlers.source({}, source.handlers);
    assert.strictEqual(source.result.error, null);
    assert.ok(source.result.data);
    assert.ok(freshCalls > 0);
    assert.deepStrictEqual(storedTokens(items, epoch), {
      accessToken: 'new-token', brokerRefresh: 'new-broker', expiresAt: future,
    });
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('status: a fenced revoked refresh is not connected', async () => {
  global.localStorage = fakeStorage();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const items = new Map();
  const lockKey = health.tokenKey(epoch) + '.lock';
  const seed = { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 1 };
  seedTokens(items, seed, epoch);
  const handlers = {
    items, refreshes: 0,
    storage: {
      getItem: async (key) => {
        if (key === lockKey) throw new Error('lock storage down');
        return items.has(key) ? items.get(key) : null;
      },
      setItem: async (key, value) => { items.set(key, String(value)); },
      removeItem: async (key) => { items.delete(key); },
    },
    oauth: { refresh: async () => { throw { code: 'REFRESH_REVOKED' }; } },
  };
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  try {
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'status' }, (value) => { reply = value; });
    assert.strictEqual(reply.connected, false);
    assert.strictEqual(reply.refreshable, false);
    assert.deepStrictEqual(storedTokens(items, epoch), seed);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});


test('settings: high contrast is a boolean', () => {
  assert.strictEqual(health.normalizeSettings({ highContrast: true }).highContrast, true);
  assert.strictEqual(health.normalizeSettings({ highContrast: false }).highContrast, false);
  for (const highContrast of [1, 'true', null, {}, []]) {
    assert.strictEqual(health.normalizeSettings({ highContrast }).highContrast, false);
  }
});

test('settings: connect succeeds when old credential cleanup fails', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.indexOf('/v4/users/me/identity') >= 0) return { ok: true, status: 200, json: async () => ({}) };
    if (u.indexOf('openidconnect.googleapis.com') >= 0) {
      return { ok: true, status: 200, json: async () => ({ email: 'new@example.com' }) };
    }
    return { ok: false, status: 0, json: async () => null };
  };
  const items = new Map();
  health.bumpAccountEpoch();
  const oldEpoch = health.accountEpoch();
  seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 1 }, oldEpoch);
  items.set('gh.accessToken', 'legacy');
  items.set('gh.brokerRefresh', 'legacy-broker');
  const attempts = [];
  const storage = {
    async getItem(key) { return items.has(key) ? items.get(key) : null; },
    async setItem(key, value) { items.set(key, String(value)); },
    async removeItem(key) {
      attempts.push(key);
      if (key === 'gh.accessToken' || key === 'gh.brokerRefresh' ||
          key === 'gh.tokens.v1.' + oldEpoch) {
        throw new Error('delete failed');
      }
      items.delete(key);
    }
  };
  const handlers = {
    items,
    storage,
    refreshes: 0,
    oauth: {
      authorize: async () => ({ access_token: 'new-token', expires_in: 3600 })
    }
  };
  try {
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });
    assert.strictEqual(reply.connected, true);
    assert.ok(!reply.error);
    const epoch = health.accountEpoch();
    const bundle = await health.readTokenBundle(epoch);
    assert.strictEqual(bundle.accessToken, 'new-token');
    assert.strictEqual(bundle.brokerRefresh, '');
    assert.strictEqual(global.localStorage.getItem('gh.legacyRetired'), '1');
    assert.ok(attempts.indexOf('gh.accessToken') >= 0);
    assert.ok(attempts.indexOf('gh.brokerRefresh') >= 0);
    assert.ok(attempts.indexOf('gh.tokens.v1.' + oldEpoch) >= 0);
    items.delete('gh.tokens.v1.' + epoch);
    const empty = await health.readTokenBundle(epoch);
    assert.strictEqual(empty.accessToken, '');
    assert.strictEqual(empty.brokerRefresh, '');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: one cleanup failure still attempts the other cleanup targets', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.indexOf('/v4/users/me/identity') >= 0) return { ok: true, status: 200, json: async () => ({}) };
    if (u.indexOf('openidconnect.googleapis.com') >= 0) {
      return { ok: true, status: 200, json: async () => ({ email: 'new@example.com' }) };
    }
    return { ok: false, status: 0, json: async () => null };
  };
  const items = new Map();
  health.bumpAccountEpoch();
  const oldEpoch = health.accountEpoch();
  seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 1 }, oldEpoch);
  items.set('gh.accessToken', 'legacy');
  items.set('gh.brokerRefresh', 'legacy-broker');
  const attempts = [];
  let failPrior = false;
  const storage = {
    async getItem(key) {
      if (failPrior && key === 'gh.tokens.v1.' + oldEpoch) throw new Error('read failed');
      return items.has(key) ? items.get(key) : null;
    },
    async setItem(key, value) { items.set(key, String(value)); },
    async removeItem(key) { attempts.push(key); items.delete(key); }
  };
  const handlers = {
    items,
    storage,
    refreshes: 0,
    oauth: {
      authorize: async () => {
        failPrior = true;
        return { access_token: 'new-token', broker_refresh: 'new-broker', expires_in: 3600 };
      }
    }
  };
  try {
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });
    assert.strictEqual(reply.connected, true);
    assert.ok(!reply.error);
    assert.strictEqual(storedTokens(items).accessToken, 'new-token');
    assert.ok(attempts.indexOf('gh.accessToken') >= 0);
    assert.ok(attempts.indexOf('gh.brokerRefresh') >= 0);
    assert.ok(!items.has('gh.accessToken'));
    assert.ok(!items.has('gh.brokerRefresh'));
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: custom connect succeeds when cleanup fails', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.indexOf('/v4/users/me/identity') >= 0) return { ok: true, status: 200, json: async () => ({}) };
    if (u.indexOf('oauth2.googleapis.com/token') >= 0) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'custom-token', expires_in: 3600 }) };
    }
    if (u.indexOf('openidconnect.googleapis.com') >= 0) {
      return { ok: true, status: 200, json: async () => ({ email: 'new@example.com' }) };
    }
    return { ok: false, status: 0, json: async () => null };
  };
  const items = new Map();
  const attempts = [];
  const storage = {
    async getItem(key) { return items.has(key) ? items.get(key) : null; },
    async setItem(key, value) { items.set(key, String(value)); },
    async removeItem(key) {
      attempts.push(key);
      if (key.indexOf('gh.tokens.v1.') === 0 && !/\.lock$/.test(key)) throw new Error('delete failed');
      items.delete(key);
    }
  };
  const handlers = { items, storage, refreshes: 0 };
  try {
    loadPlugin(handlers);
    let reply = null;
    await handlers.config(
      { type: 'connectCustom', clientId: 'cid', clientSecret: 'secret', refreshToken: 'refresh-token' },
      (value) => { reply = value; });
    assert.strictEqual(reply.connected, true);
    assert.ok(!reply.error);
    const bundle = await health.readTokenBundle(health.accountEpoch());
    assert.strictEqual(bundle.accessToken, 'custom-token');
    assert.strictEqual(bundle.customRefreshToken, 'refresh-token');
    assert.ok(attempts.indexOf('gh.accessToken') >= 0);
    assert.ok(attempts.indexOf('gh.brokerRefresh') >= 0);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: custom connect separates transient failures from rejected credentials', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  const items = new Map();
  health.writeSettings({ connection: 'custom' });
  health.cacheWrite('gh.summary:2026-12-28', { values: { steps: 99 }, updatedAtMs: Date.now() }, Date.now(), false);
  global.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const handlers = { items, refreshes: 0 };
  try {
    loadPlugin(handlers);
    let reply = null;
    await handlers.config(
      { type: 'connectCustom', clientId: 'cid', clientSecret: 'secret', refreshToken: 'refresh-token' },
      (value) => { reply = value; });
    assert.strictEqual(reply.connected, false);
    assert.match(reply.error, /Could not reach Google to check the credentials/);
    assert.strictEqual(health.readSettings().connection, 'custom', 'failed custom attempt keeps its mode');
    assert.deepStrictEqual(cacheKeys(), ['gh.summary:2026-12-28'], 'failed attempt keeps the cache');

    global.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) });
    await handlers.config(
      { type: 'connectCustom', clientId: 'cid', clientSecret: 'secret', refreshToken: 'refresh-token' },
      (value) => { reply = value; });
    assert.strictEqual(reply.connected, false);
    assert.match(reply.error, /Google rejected these credentials \(INVALID_GRANT\)\./);

    global.fetch = async () => ({ ok: false, status: 400, json: async () => ({}) });
    await handlers.config(
      { type: 'connectCustom', clientId: 'cid', clientSecret: 'secret', refreshToken: 'refresh-token' },
      (value) => { reply = value; });
    assert.strictEqual(reply.connected, false);
    assert.strictEqual(reply.error, 'Google rejected these credentials.');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: custom connect reports a blocked Pebble Internet permission', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('oauth2.googleapis.com/token')) {
      const error = new Error('blocked');
      error.name = 'NotAllowedError';
      throw error;
    }
    return { ok: false, status: 0, json: async () => null };
  };
  const items = new Map();
  const handlers = { items, refreshes: 0 };
  try {
    loadPlugin(handlers);
    let reply = null;
    await handlers.config(
      { type: 'connectCustom', clientId: 'cid', clientSecret: 'secret', refreshToken: 'refresh-token' },
      (value) => { reply = value; });
    assert.strictEqual(reply.connected, false);
    assert.match(reply.error, /Internet permission/);
    assert.strictEqual(items.size, 0);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: custom connect reports a missing Health scope from identity', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com/token')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'custom-token', expires_in: 3600 }) };
    }
    if (u.includes('/v4/users/me/identity')) {
      return { ok: false, status: 403, json: async () => ({
        error: { status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] },
      }) };
    }
    return { ok: false, status: 0, json: async () => null };
  };
  const items = new Map();
  const handlers = { items, refreshes: 0 };
  try {
    loadPlugin(handlers);
    let reply = null;
    await handlers.config(
      { type: 'connectCustom', clientId: 'cid', clientSecret: 'secret', refreshToken: 'refresh-token' },
      (value) => { reply = value; });
    assert.strictEqual(reply.connected, false);
    assert.match(reply.error, /did not grant all the Health permissions/);
    assert.strictEqual(items.size, 0, 'no bundle is stored');
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: failed connects report the real reason and keep the prior account state', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  const items = new Map();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 9999999999999 }, epoch);
  health.cacheWrite('gh.summary:2026-12-28', { values: { steps: 1234 }, updatedAtMs: Date.now() }, Date.now(), false);
  health.saveDevices(['Fitbit Air']);
  health.writeSettings({ heartDevice: 'Fitbit Air', metrics: { spo2: true } });
  const handlers = { items, refreshes: 0, oauth: { authorize: async () => { throw {}; } } };
  try {
    loadPlugin(handlers);
    const cases = [
      ['CANCELLED', /Sign-in was cancelled/],
      ['REFRESH_TIMEOUT', /Sign-in timed out/],
      ['INVALID_CODE', /expired before it finished/],
      ['RATE_LIMITED', /busy right now/],
      ['PERMISSION_DENIED', /Internet permission/],
      ['PLUGIN_UNAVAILABLE', /Update the Pebble app/],
      ['ACCOUNT_CHANGED', /account changed/i],
      ['SCOPE_INSUFFICIENT', /allow every permission/],
      ['SERVICE_DISABLED', /not enabled/],
      ['WEIRD_CODE', /\(WEIRD_CODE\)/],
    ];
    for (const [code, pattern] of cases) {
      handlers.oauth.authorize = async () => { throw { code }; };
      let reply = null;
      await handlers.config({ type: 'connect' }, (value) => { reply = value; });
      assert.strictEqual(reply.connected, true, code + ' leaves the prior account connected');
      assert.match(reply.error, pattern, code + ' has its own message');
      assert.strictEqual(storedTokens(items).accessToken, 'old-token', code + ' keeps the prior token');
      assert.deepStrictEqual(health.readDevices(), ['Fitbit Air'], code + ' keeps the device list');
      assert.strictEqual(health.readSettings().heartDevice, 'Fitbit Air', code + ' keeps settings');
      assert.strictEqual(health.readSettings().metrics.spo2, true, code + ' keeps metrics');
      assert.deepStrictEqual(cacheKeys(), ['gh.summary:2026-12-28'], code + ' keeps the cache');
    }
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: an authorize with no token reports that instead of a generic failure', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  const items = new Map();
  const handlers = { items, refreshes: 0, oauth: { authorize: async () => ({}) } };
  try {
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });
    assert.strictEqual(reply.connected, false);
    assert.match(reply.error, /Google did not return a sign-in token/);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});

test('settings: a secure-storage write failure on connect reports storage and restores the prior account', async () => {
  global.localStorage = fakeStorage();
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 0, json: async () => null });
  const items = new Map();
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  const failKey = health.tokenKey(epoch + 2);
  let failed = false;
  seedTokens(items, { accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 9999999999999 }, epoch);
  health.cacheWrite('gh.summary:2026-12-28', { values: { steps: 1234 }, updatedAtMs: Date.now() }, Date.now(), false);
  const storage = {
    getItem: async (key) => (items.has(key) ? items.get(key) : null),
    setItem: async (key, value) => {
      if (key === failKey && !failed) { failed = true; throw new Error('disk full'); }
      items.set(key, String(value));
    },
    removeItem: async (key) => { items.delete(key); },
  };
  const handlers = {
    items,
    storage,
    refreshes: 0,
    oauth: {
      authorize: async () => ({ access_token: 'new-token', broker_refresh: 'new-broker', expires_in: 3600 }),
    },
  };
  try {
    loadPlugin(handlers);
    let reply = null;
    await handlers.config({ type: 'connect' }, (value) => { reply = value; });
    assert.strictEqual(reply.connected, true);
    assert.match(reply.error, /Could not save the sign-in on this phone/);
    assert.strictEqual(storedTokens(items, epoch + 2).accessToken, 'old-token');
    assert.deepStrictEqual(cacheKeys(), ['gh.summary:2026-12-28']);
  } finally {
    global.fetch = realFetch;
    delete global.Pebble;
    delete global.localStorage;
  }
});
