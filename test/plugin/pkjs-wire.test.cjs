const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../src/pkjs/index.js'), 'utf8');
const CACHE_KEY = 'gh.lastAppMessage';
const SETTINGS_KEY = 'gh.settings';
const INT16_MIN = -32768;

/** The series as the watch receives it; a typed array would fail here on purpose. */
function series(payload) {
  assert.ok(Array.isArray(payload.HeartSeries), 'HeartSeries must reach AppMessage as an array');
  return Array.from(payload.HeartSeries);
}

function numeric(value) {
  return { numericValue: { value }, shortText: { text: String(value) } };
}

function harness(options = {}) {
  const sent = [];
  const delivered = [];
  const thrown = [];
  const held = [];
  const listeners = {};
  const store = new Map();
  if (options.seedStore) for (const [key, value] of Object.entries(options.seedStore)) store.set(key, value);
  const timers = new Map();
  let clock = 100000;
  let timerId = 0;
  let subscription = null;
  const invokes = [];

  function advance(ms) {
    const target = clock + ms;
    for (;;) {
      let next = null;
      for (const [id, timer] of timers) {
        if (timer.at <= target && (!next || timer.at < next.at)) next = { id, ...timer };
      }
      if (!next) break;
      clock = Math.max(clock, next.at);
      timers.delete(next.id);
      next.fn();
    }
    clock = target;
  }

  class FakeDate extends Date {
    static now() {
      return clock;
    }
  }

  const api = {
    fail: false,
    hold: false,
    explode: false,
    breakStorage: false,
    breakRead: false,
    invokeAction: options.invokeAction || (() => Promise.resolve({ ok: true })),
    subscribeToSource: options.subscribeToSource || ((config) => {
      subscription = config;
      return { unsubscribe() {} };
    }),
  };

  const pebble = {
    addEventListener(name, listener) {
      listeners[name] = listener;
    },
    sendAppMessage(payload, onSuccess, onError) {
      if (api.explode) {
        thrown.push(payload);
        throw new Error('bridge threw');
      }
      sent.push(payload);
      if (api.fail) {
        if (onError) onError();
        return;
      }
      if (api.hold) {
        held.push({ ok: onSuccess, fail: onError });
        return;
      }
      delivered.push(payload);
      if (onSuccess) onSuccess();
    },
    invokeAction(config) {
      invokes.push(config);
      return api.invokeAction(config);
    },
    getActiveWatchInfo() {
      return options.watchPlatform ? { platform: options.watchPlatform } : {};
    },
  };
  if (!options.noSubscribe) pebble.subscribeToSource = (config) => api.subscribeToSource(config);

  const context = vm.createContext({
    Pebble: pebble,
    localStorage: {
      getItem: (key) => {
        if (api.breakRead) throw new Error('storage unreadable');
        return store.has(key) ? store.get(key) : null;
      },
      setItem: (key, value) => {
        if (api.breakStorage) throw new Error('storage full');
        store.set(key, String(value));
      },
      removeItem: (key) => {
        if (api.breakStorage) throw new Error('storage denied');
        store.delete(key);
      },
    },
    setTimeout: (fn, ms) => {
      timerId += 1;
      timers.set(timerId, { at: clock + (ms || 0), fn });
      return timerId;
    },
    clearTimeout: (id) => timers.delete(id),
    Date: FakeDate,
    console,
  });
  vm.runInContext(SOURCE, context, { filename: 'pkjs/index.js' });

  const h = {
    get subscription() { return subscription; },
    invokes,
    api,
    sent,
    delivered,
    thrown,
    held,
    store,
    advance,
    /** Run the ack at [index] out of order, as a late answer from the phone app. */
    release(index) {
      const ack = held.splice(index, 1)[0];
      if (ack && ack.ok) ack.ok();
      return h;
    },
    lastSent: () => sent[sent.length - 1],
    ready() {
      listeners.ready({});
      return h;
    },
    request() {
      listeners.appmessage({ payload: { Request: 1 } });
      return h;
    },
    refresh() {
      listeners.appmessage({ payload: { Refresh: 1 } });
      return h;
    },
    data(properties) {
      subscription.onData({ instances: [{ instanceId: 'current', properties }] });
      return h;
    },
    error(err) {
      subscription.onError(err);
      return h;
    },
    config(message) {
      let reply = null;
      listeners.configmessage({ data: message, respond: (value) => { reply = value; } });
      return reply;
    },
  };
  /** Start the bridge, then forget the messages the start itself sent. */
  h.start = () => {
    h.ready();
    sent.length = 0;
    return h;
  };
  return h;
}

function settings(values) {
  return {
    pages: ['overview', 'today', 'sleep', 'heart', 'battery', 'workouts'],
    hiddenPages: [],
    dots: true, time: true, battery: true, heartbeat: true,
    overviewRows: 'SLHAUF',
    theme: 'auto', accent: 'auto', textSize: 'regular', font: 'bitham',
    swipe: 'horizontal', tap: 'bottom', units: 'auto',
    metrics: {},
    ...values,
  };
}

const FULL = {
  steps: numeric(8234),
  step_goal: numeric(10000),
  active_zone_minutes: numeric(37),
  zone_fat_burn: numeric(12),
  zone_cardio: numeric(18),
  zone_peak: numeric(7),
  sleep_minutes: numeric(452),
  sleep_efficiency: numeric(92),
  sleep_light: numeric(210),
  sleep_deep: numeric(95),
  sleep_rem: numeric(120),
  sleep_awake: numeric(27),
  latest_heart_rate: numeric(61),
  resting_heart_rate: numeric(58),
  floors: numeric(12),
  active_minutes: numeric(44),
  calories: numeric(512),
  hrv: numeric(42),
  active_hours: numeric(11),
  active_hours_goal: numeric(9),
  exercise_days: numeric(3),
  spo2: numeric(97.4),
  skin_temp: numeric(33.5),
  skin_temp_delta: numeric(-1.2),
  respiratory_rate: numeric(14.2),
  vo2_max: numeric(41.8),
  distance: numeric(5.432),
  weight: numeric(72.4),
  updated_at: { timestamp: { value: 1733700000 }, shortText: { text: '9:20' } },
  status: { shortText: { text: 'ok' } },
  source: { shortText: { text: 'Fitbit Air' } },
  resting_source: { shortText: { text: 'Fitbit Air' } },
  heart_series: { longText: { text: 'aa'.repeat(24) } },
};

test('pkjs: hidden internal properties are read from shared storage', () => {
  const h = harness();
  const hidden = {
    ...FULL,
    units: { numericValue: { value: 1 }, shortText: { text: 'metric' } },
  };
  h.store.set('gh.watchInternal', JSON.stringify(hidden));
  h.start().data({
    steps: numeric(100),
    latest_heart_rate: FULL.latest_heart_rate,
  });
  const payload = h.lastSent();
  assert.strictEqual(payload.Steps, 100, 'visible property wins over the hidden copy');
  assert.strictEqual(payload.LatestHeartRate, 61);
  assert.strictEqual(payload.UpdatedAt, 1733700000);
  assert.strictEqual(payload.Status, 'ok');
  assert.strictEqual(payload.Units, 1);
  assert.strictEqual(payload.Source, 'Fitbit Air');
  assert.deepStrictEqual(series(payload), new Array(24).fill(170));
});

test('pkjs: one AppMessage key per source property', () => {
  const h = harness();
  h.start().data(FULL);
  const payload = h.lastSent();

  const expected = {
    Steps: 8234,
    StepGoal: 10000,
    ActiveZoneMinutes: 37,
    ZoneFatBurn: 12,
    ZoneCardio: 18,
    ZonePeak: 7,
    SleepMinutes: 452,
    SleepEfficiency: 92,
    SleepLight: 210,
    SleepDeep: 95,
    SleepRem: 120,
    SleepAwake: 27,
    LatestHeartRate: 61,
    RestingHeartRate: 58,
    Floors: 12,
    ActiveMinutes: 44,
    Calories: 512,
    Hrv: 42,
    ActiveHours: 11,
    ActiveHoursGoal: 9,
    ExerciseDays: 3,
    Spo2: 974,
    SkinTemp: 335,
    SkinTempDelta: -12,
    Respiratory: 142,
    Vo2Max: 418,
    DistanceM: 5432,
    WeightG: 72400,
    UpdatedAt: 1733700000,
    Status: 'ok',
    Source: 'Fitbit Air',
    RestingSource: 'Fitbit Air',
  };
  for (const [key, value] of Object.entries(expected)) {
    assert.strictEqual(payload[key], value, key);
  }
  assert.deepStrictEqual(series(payload), new Array(24).fill(170));
});

test('pkjs: tenths and thousandths round, and a miss goes out as a sentinel', () => {
  const h = harness();
  h.start().data({
    spo2: numeric(97.45),
    skin_temp_delta: numeric(-1.2),
    distance: numeric(0.0015),
    weight: numeric(1.0005),
    updated_at: { timestamp: { value: 10 } },
    status: { shortText: { text: 'ok' } },
  });
  const payload = h.lastSent();
  assert.strictEqual(payload.Spo2, 975);
  assert.strictEqual(payload.SkinTempDelta, -12);
  assert.strictEqual(payload.DistanceM, 2);
  assert.strictEqual(payload.WeightG, 1001);
  // Absent readings are unavailable, never zero.
  assert.strictEqual(payload.Steps, -1);
  assert.strictEqual(payload.SkinTemp, -1);
  assert.strictEqual(payload.HeartSeries, undefined);
});

test('pkjs: -1 and INT16_MIN are the two unavailable sentinels', () => {
  const h = harness();
  h.start().data({
    steps: numeric(0),
    skin_temp_delta: numeric(-1),
    updated_at: { timestamp: { value: 10 } },
    status: { shortText: { text: 'ok' } },
  });
  const payload = h.lastSent();
  assert.strictEqual(payload.Steps, 0, 'zero steps is a real reading');
  assert.strictEqual(payload.SkinTempDelta, -10, 'a real -1.0 delta survives');
  assert.strictEqual(payload.Spo2, -1);

  const empty = harness();
  empty.start().data({ updated_at: { timestamp: { value: 10 } }, status: { shortText: { text: 'ok' } } });
  const blank = empty.lastSent();
  assert.strictEqual(blank.SkinTempDelta, INT16_MIN);
  assert.strictEqual(blank.Spo2, -1);
});

test('pkjs: status text maps to ok, stale, and stale for anything unknown', () => {
  const h = harness();
  h.start();
  for (const [text, expected] of [['ok', 'ok'], ['stale', 'stale'], ['weird', 'stale']]) {
    h.data({ updated_at: { timestamp: { value: 10 } }, status: { shortText: { text } } });
    assert.strictEqual(h.lastSent().Status, expected, text);
  }
});

test('pkjs: settings ride with every payload', () => {
  const h = harness();
  h.store.set(SETTINGS_KEY, JSON.stringify(settings({
    pages: ['heart', 'sleep', 'today', 'overview'],
    dots: false, time: true, battery: false,
    theme: 'light', accent: 'blue', textSize: 'huge', font: 'roboto',
    swipe: 'both', tap: 'off', units: 'imperial',
    metrics: { distance: true, spo2: true },
    pageStats: { today: 'calories', sleep: 'efficiency', heart: 'hrv', body: 'vo2_max' },
  })));
  h.start().data({ updated_at: { timestamp: { value: 10 } }, status: { shortText: { text: 'ok' } } });
  const payload = h.lastSent();
  assert.strictEqual(payload.PageOrder, 'OHSTYBW');
  assert.strictEqual(payload.Flags, 10);
  assert.strictEqual(payload.OverviewRows, 'SLHAUF');
  assert.strictEqual(payload.Theme, 2);
  assert.strictEqual(payload.Accent, 4);
  assert.strictEqual(payload.TextSize, 4);
  assert.strictEqual(payload.PageStats, 4 | (1 << 4) | (2 << 8) | (1 << 12));
  assert.strictEqual(payload.Font, 2);
  assert.strictEqual(payload.Swipe, 2);
  assert.strictEqual(payload.Tap, 2);
  assert.strictEqual(payload.Units, 2);
  assert.strictEqual(payload.EnabledMask, (1 << 0) | (1 << 8));
});

test('pkjs: the resolved units property wins over the local setting', () => {
  const legacy = harness();
  legacy.start().data({ units: numeric(1), status: { shortText: { text: 'ok' } } });
  assert.strictEqual(legacy.lastSent().Units, 1, 'the property wins');

  const fallback = harness();
  fallback.store.set(SETTINGS_KEY, JSON.stringify(settings({ units: 'imperial' })));
  fallback.start().data({ status: { shortText: { text: 'ok' } } });
  assert.strictEqual(fallback.lastSent().Units, 2, 'local setting when the property is absent');

  const rejected = harness();
  rejected.store.set(SETTINGS_KEY, JSON.stringify(settings({ units: 'metric' })));
  rejected.start().data({ units: numeric(7), status: { shortText: { text: 'ok' } } });
  assert.strictEqual(rejected.lastSent().Units, 1, 'an out-of-range property falls back');
});

test('pkjs: an error keeps the units the source resolved', () => {
  const h = harness();
  h.store.set(SETTINGS_KEY, JSON.stringify(settings({ units: 'metric' })));
  h.start().data({ units: numeric(1), status: { shortText: { text: 'ok' } } });
  assert.strictEqual(h.lastSent().Units, 1);

  // The cache keeps the source answer, not the copy the settings were merged into.
  const cached = JSON.parse(h.store.get(CACHE_KEY));
  assert.strictEqual(cached.Units, 1);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(cached, 'PageOrder'), false);

  // The user flips the local setting to imperial with no new source payload. An explicit
  // (non-auto) setting beats the cached resolved value, so the change lands at once.
  h.store.set(SETTINGS_KEY, JSON.stringify(settings({ units: 'imperial' })));
  h.error({ code: 'NETWORK_DOWN' });
  assert.strictEqual(h.lastSent().Units, 2, 'the error sends the explicit setting');

  h.advance(2100);
  h.request();
  assert.strictEqual(h.lastSent().Units, 2, 'so does a resend of the cache');

  // The next successful payload carries the source answer again.
  h.data({ units: numeric(2), status: { shortText: { text: 'ok' } } });
  assert.strictEqual(h.lastSent().Units, 2);
});

test('pkjs: a 48-hex series and an all-zero series both reach the watch', () => {
  const h = harness();
  h.start().data({ heart_series: { longText: { text: '00'.repeat(24) } } });
  assert.deepStrictEqual(series(h.lastSent()), new Array(24).fill(0));

  h.data({ heart_series: { longText: { text: Array.from({ length: 24 }, (_, i) => (i + 1)).map((n) => (n < 16 ? '0' : '') + n.toString(16)).join('') } } });
  assert.deepStrictEqual(series(h.lastSent()), Array.from({ length: 24 }, (_, i) => i + 1));

});

test('pkjs: series hex must be exactly 48 hex characters', () => {
  const cases = [
    ['1z'.repeat(24), 'non-hex letters'],
    ['-1'.repeat(24), 'signs'],
    ['  '.repeat(24), 'whitespace'],
    [' '.repeat(48), 'only whitespace'],
    ['0x' + '00'.repeat(23), 'a prefix instead of hex'],
    ['ab'.repeat(23) + 'a', 'an odd length'],
    ['ab'.repeat(24) + 'a', 'too long'],
  ];
  for (const [text, why] of cases) {
    const h = harness();
    h.start().data({ heart_series: { longText: { text } } });
    assert.strictEqual(h.lastSent().HeartSeries, undefined, why);
  }

  const ok = harness();
  ok.start().data({ heart_series: { longText: { text: 'Ab'.repeat(24) } } });
  assert.deepStrictEqual(series(ok.lastSent()), new Array(24).fill(0xab));
});

test('pkjs: a series that arrives only as numericValue still builds 24 bytes', () => {
  const h = harness();
  const values = Array.from({ length: 24 }, (_, i) => i * 4);
  values[0] = 300;
  values[1] = -5;
  h.start().data({ heart_series: { series: { numericValue: { values } } } });
  const bytes = series(h.lastSent());
  assert.strictEqual(bytes.length, 24);
  assert.strictEqual(bytes[0], 255);
  assert.strictEqual(bytes[1], 0);
  assert.strictEqual(bytes[5], 20);

  // Each bad payload serializes to the same message as the one before it, so the clock has to
  // move or the dedupe would swallow it and the assertion would read a stale payload.
  h.advance(2100);
  let before = h.sent.length;
  h.data({ heart_series: { series: { numericValue: { values: [1, 2, 3] } } } });
  assert.strictEqual(h.sent.length, before + 1, 'the short-values payload reached the wire');
  assert.strictEqual(h.lastSent().HeartSeries, undefined, 'short values omit the line');

  h.advance(2100);
  before = h.sent.length;
  h.data({ heart_series: { series: { numericValue: { values: new Array(25).fill(10) } } } });
  assert.strictEqual(h.sent.length, before + 1, 'the 25-value payload reached the wire');
  assert.strictEqual(h.lastSent().HeartSeries, undefined, '25 values is not a day');

  const withText = Array.from({ length: 24 }, () => 10);
  withText[7] = 'x';
  h.advance(2100);
  before = h.sent.length;
  h.data({ heart_series: { series: { numericValue: { values: withText } } } });
  assert.strictEqual(h.sent.length, before + 1, 'the non-number payload reached the wire');
  assert.strictEqual(h.lastSent().HeartSeries, undefined, 'a non-number is not a reading');
});

test('pkjs: a throwing sendAppMessage leaves nothing pending', () => {
  const h = harness();
  h.api.explode = true;
  assert.doesNotThrow(() => h.ready());
  assert.strictEqual(h.thrown.length, 1, 'the send was attempted');

  h.api.explode = false;
  h.ready();
  assert.strictEqual(h.sent.length, 1, 'the same payload goes out once the bridge works');
});

test('pkjs: a throwing sendAppMessage does not skip the subscription', () => {
  const h = harness();
  h.api.explode = true;
  assert.doesNotThrow(() => h.ready());
  h.api.explode = false;

  assert.doesNotThrow(() => h.data(FULL), 'ready still subscribed');
  assert.strictEqual(h.delivered.length, 1);
});

test('pkjs: an error payload keeps the cached series and the last numbers', () => {
  const h = harness();
  h.start().data(FULL);
  h.error({ code: 'OFFLINE' });
  const payload = h.lastSent();
  assert.strictEqual(payload.Status, 'offline');
  assert.strictEqual(payload.Steps, 8234);
  assert.strictEqual(payload.UpdatedAt, 1733700000);
  assert.deepStrictEqual(series(payload), new Array(24).fill(170));
});

test('pkjs: a refused permission is an error, not an offline watch', () => {
  const h = harness();
  h.start().data(FULL);
  h.error({ code: 'PERMISSION_DENIED' });
  const payload = h.lastSent();
  assert.strictEqual(payload.Status, 'error');
  assert.strictEqual(payload.StatusDetail, 'Allow access in Pebble app');
  assert.ok(payload.StatusDetail.length <= 39, 'the watch keeps 39 characters plus a NUL');
});

test('pkjs: every status detail fits the watch buffer', () => {
  const cases = [
    [{ code: 'AUTH_REQUIRED' }, 'auth', 'Reconnect Google Health in Pebble app'],
    [{ code: 'NETWORK_DOWN' }, 'offline', 'NETWORK_DOWN'],
    [{ code: 'RATE_LIMITED' }, 'error', 'RATE_LIMITED'],
    [{ code: 'PERMISSION_DENIED' }, 'error', 'Allow access in Pebble app'],
    [{ code: 'PLUGIN_UNAVAILABLE' }, 'error', 'Update the Pebble app'],
    [{ code: 'NOT_LINKED' }, 'auth', 'Set up Google Health, then connect'],
    [{ code: 'SCOPE_INSUFFICIENT' }, 'auth', 'Reconnect to allow all Health data'],
    [{ code: 'SERVICE_DISABLED' }, 'error', 'Google Health is unavailable'],
  ];
  for (const [err, status, detail] of cases) {
    const h = harness();
    h.start().data(FULL);
    h.error(err);
    const payload = h.lastSent();
    assert.strictEqual(payload.Status, status, err.code);
    assert.strictEqual(payload.StatusDetail, detail, err.code);
    assert.ok(payload.StatusDetail.length <= 39, err.code + ' fits 39 characters');
  }
});

test('pkjs: an older phone app reports UNSUPPORTED rather than throwing', () => {
  const h = harness({ noSubscribe: true, seedStore: { [CACHE_KEY]: JSON.stringify({ Steps: 500, UpdatedAt: 10, Status: 'ok' }) } });
  h.ready();
  const payload = h.lastSent();
  assert.strictEqual(payload.Status, 'error');
  assert.strictEqual(payload.StatusDetail, 'Update the Pebble app');
});

test('pkjs: an identical subscription payload inside two seconds is sent once', () => {
  const h = harness();
  h.start().data(FULL);
  h.sent.length = 0;

  // The same bytes again from ready and from the subscription: one flash write is enough.
  h.ready();
  h.data(FULL);
  assert.strictEqual(h.sent.length, 0, 'the same bytes are not written twice');

  h.advance(2100);
  h.data(FULL);
  assert.strictEqual(h.sent.length, 1, 'a later reply goes out again');
});

test('pkjs: a Request is never deduped, because a lost message has to be answered', () => {
  const h = harness();
  h.start().data(FULL);
  h.sent.length = 0;

  h.request();
  h.request();
  assert.strictEqual(h.sent.length, 2, 'every Request reaches the watch');
});

test('pkjs: a failed send leaves nothing behind to dedupe against', () => {
  const h = harness();
  h.start();
  h.sent.length = 0;
  h.delivered.length = 0;

  h.api.fail = true;
  h.data(FULL);
  h.advance(3000);
  assert.strictEqual(h.sent.length, 2, 'the send and its one retry both failed');
  assert.strictEqual(h.delivered.length, 0);

  h.api.fail = false;
  h.data(FULL);
  assert.strictEqual(h.delivered.length, 1, 'the same payload goes out again');

  h.sent.length = 0;
  h.request();
  assert.strictEqual(h.sent.length, 1, 'and a Request still reaches the watch');
});

test('pkjs: a series leaves as a plain array, never a typed one', () => {
  const h = harness();
  h.start().data({ heart_series: { longText: { text: '00'.repeat(24) } } });
  const allZero = h.lastSent();
  assert.ok(Array.isArray(allZero.HeartSeries));
  assert.match(JSON.stringify(allZero), /"HeartSeries":\[/);
  assert.doesNotMatch(JSON.stringify(allZero), /"HeartSeries":\{/);

  h.config({ type: 'clearCache', mode: 'disconnect', seq: 1 });
  const cleared = h.lastSent();
  assert.ok(Array.isArray(cleared.HeartSeries));
  assert.match(JSON.stringify(cleared), /"HeartSeries":\[/);
  assert.doesNotMatch(JSON.stringify(cleared), /"HeartSeries":\{/);
});

test('pkjs: a stale ack cannot clear a newer pending send', () => {
  const h = harness();
  h.start().data(FULL);
  h.advance(2100);
  h.sent.length = 0;

  h.api.hold = true;
  h.data({ ...FULL, steps: numeric(1) });
  h.data({ ...FULL, steps: numeric(2) });
  assert.strictEqual(h.sent.length, 2);

  h.release(0); // the older ack arrives after the newer send started
  h.api.hold = false;

  const before = h.sent.length;
  h.data({ ...FULL, steps: numeric(2) });
  assert.strictEqual(h.sent.length, before, 'the newer send still owns the dedupe state');

  h.data({ ...FULL, steps: numeric(1) });
  assert.strictEqual(h.sent.length, before + 1, 'the stale ack recorded nothing');
});

test('pkjs: a disconnect detail and the fallback slice fit the watch buffer', () => {
  const h = harness();
  h.start();
  h.config({ type: 'clearCache', mode: 'disconnect', seq: 1 });
  assert.strictEqual(h.lastSent().Status, 'auth');
  assert.strictEqual(h.lastSent().StatusDetail, 'Connect Google Health in the Pebble app');
  assert.strictEqual(h.lastSent().StatusDetail.length, 39);

  const long = harness();
  long.start().data(FULL);
  long.error({ code: 'X'.repeat(80) });
  assert.strictEqual(long.lastSent().StatusDetail.length, 39, 'the fallback slice is 39');
});

test('pkjs: a different timestamp or status is never deduped', () => {
  const h = harness();
  h.start().data(FULL);
  h.sent.length = 0;

  h.data({ ...FULL, updated_at: { timestamp: { value: 1733700001 } } });
  assert.strictEqual(h.sent.length, 1, 'new UpdatedAt');

  h.data({ ...FULL, updated_at: { timestamp: { value: 1733700001 } }, status: { shortText: { text: 'stale' } } });
  assert.strictEqual(h.sent.length, 2, 'new Status');
});

test('pkjs: a disconnect clear caches the zero-series auth state', () => {
  const h = harness();
  h.start().data(FULL);
  assert.ok(h.store.get(CACHE_KEY).includes('8234'));
  h.sent.length = 0;

  const reply = h.config({ type: 'clearCache', mode: 'disconnect', seq: 1 });
  assert.strictEqual(reply.ok, true);
  assert.strictEqual(h.sent.length, 1, 'one forced message carries the whole clear');

  const cleared = h.lastSent();
  assert.strictEqual(cleared.Status, 'auth');
  assert.strictEqual(cleared.StatusDetail, 'Connect Google Health in the Pebble app');
  assert.strictEqual(cleared.UpdatedAt, 0);
  assert.strictEqual(cleared.Steps, -1);
  assert.strictEqual(cleared.SkinTempDelta, INT16_MIN);
  assert.strictEqual(cleared.Source, '');
  assert.deepStrictEqual(series(cleared), new Array(24).fill(0));

  // The persisted state repeats the clear, so a Request can repair a lost message.
  const cached = JSON.parse(h.store.get(CACHE_KEY));
  assert.strictEqual(cached.UpdatedAt, 0);
  assert.strictEqual(cached.Steps, -1);
  assert.deepStrictEqual(cached.HeartSeries, new Array(24).fill(0));
  assert.ok(!h.store.get(CACHE_KEY).includes('8234'));

  h.advance(2100);
  h.request();
  const payload = h.lastSent();
  assert.strictEqual(payload.Steps, -1, 'the old readings do not come back');
  assert.deepStrictEqual(series(payload), new Array(24).fill(0));
});

test('pkjs: on Aplite the PageOrder sent never carries Battery', () => {
  const h = harness({ watchPlatform: 'aplite' });
  h.start();
  h.data(FULL);
  assert.ok(h.sent.length >= 2, 'the payload splits into several messages on Aplite');
  const merged = Object.assign({}, ...h.sent);
  assert.strictEqual(merged.PageOrder, 'OTSHYW');
  for (const part of h.sent) {
    assert.ok(!String(part.PageOrder || '').includes('B'), 'no part carries Battery');
  }
});

test('pkjs: on Aplite coupled keys share one part and the blob rides last alone', () => {
  const h = harness({ watchPlatform: 'aplite' });
  h.store.set('gh.watchBlob', blobHex(withCrc([4, 1, 2, 0, 30, 0, 9, 250, 1, 118, 0, 107, ...new Array(42).fill(0)])));
  h.start();
  h.data(FULL);
  assert.ok(h.sent.length >= 3, 'the payload splits on Aplite');
  const heart = h.sent.findIndex((part) => 'HeartSeries' in part);
  assert.ok(heart >= 0, 'one part carries the curve');
  for (const name of ['UpdatedAt', 'Status']) {
    assert.ok(name in h.sent[heart], name + ' shares the HeartSeries part');
  }
  const blobAt = h.sent.findIndex((part) => 'WatchBlob' in part);
  assert.strictEqual(blobAt, h.sent.length - 1, 'the blob rides last');
  assert.deepStrictEqual(Object.keys(h.sent[blobAt]), ['WatchBlob'], 'the blob rides alone');
  // The error payload carries StatusDetail: it must share the Status part, or the watch
  // clears the detail when the status lands without it.
  h.sent.length = 0;
  h.config({ type: 'clearCache', mode: 'disconnect', seq: 1 });
  const errPart = h.sent.findIndex((part) => 'Status' in part);
  assert.ok(errPart >= 0 && 'StatusDetail' in h.sent[errPart], 'the error detail shares the status part');
});

/** Modeled AppMessage wire size: per tuple, a 7-byte header (key, type, length) plus the value. */
function wireBytes(part) {
  let total = 1;  // dictionary header byte
  for (const value of Object.values(part)) {
    total += 7;
    if (typeof value === 'number') total += 4;
    else if (typeof value === 'string') total += Buffer.byteLength(value) + 1;
    else total += value.length; // byte arrays
  }
  return total;
}

test('pkjs: every Aplite part fits the 256-byte inbox (data and error payloads)', () => {
  const h = harness({ watchPlatform: 'aplite' });
  h.store.set('gh.watchBlob', blobHex(withCrc([4, 19, ...new Array(190).fill(0), ...new Array(42).fill(0)])));
  h.start();
  h.data(FULL);
  assert.ok(h.sent.length >= 4, 'the payload splits into quarters plus the blob');
  for (const part of h.sent) assert.ok(wireBytes(part) <= 256, 'data part fits: ' + wireBytes(part));
  h.sent.length = 0;
  h.config({ type: 'clearCache', mode: 'disconnect', seq: 1 });
  assert.ok(h.sent.length >= 2, 'the error payload splits on Aplite');
  for (const part of h.sent) assert.ok(wireBytes(part) <= 256, 'error part fits: ' + wireBytes(part));
});

test('pkjs: Aplite parts fit with longest names and a full-size blob', () => {
  const h = harness({ watchPlatform: 'aplite' });
  h.store.set('gh.watchBlob', blobHex(withCrc([4, 19, ...new Array(190).fill(0), ...new Array(42).fill(0)])));
  h.start();
  h.data({ ...FULL, source: { shortText: { text: 'x'.repeat(20) } }, resting_source: { shortText: { text: 'y'.repeat(20) } } });
  assert.ok(h.sent.length >= 4, 'the payload splits into quarters plus the blob');
  const blobPart = h.sent[h.sent.length - 1];
  assert.deepStrictEqual(Object.keys(blobPart), ['WatchBlob']);
  assert.strictEqual(wireBytes(blobPart), 1 + 7 + 236, 'blob part carries the full 236 bytes');
  for (const part of h.sent) assert.ok(wireBytes(part) <= 256, 'part fits: ' + wireBytes(part));
});

test('pkjs: an Aplite send stays pending until its last part lands', () => {
  const h = harness({ watchPlatform: 'aplite' });
  h.api.hold = true;
  h.start();
  h.data(FULL);
  assert.strictEqual(h.sent.length, 1, 'only the first part is in flight');
  h.data(FULL);
  assert.strictEqual(h.sent.length, 1, 'a repeat while parts are in flight is deduped as pending');
  while (h.held.length) h.release(0);
  assert.ok(h.sent.length >= 3, 'every part went out');
  const landed = h.sent.length;
  h.data(FULL);
  assert.strictEqual(h.sent.length, landed, 'a repeat inside the window is deduped as sent');
  h.advance(2001);
  h.data(FULL);
  assert.ok(h.sent.length > landed, 'the same payload goes out again once the window passes');
});

test('pkjs: a lost clear message is repaired by the next Request', () => {
  const h = harness();
  h.start().data(FULL);
  h.delivered.length = 0;
  h.api.fail = true;
  h.config({ type: 'clearCache', mode: 'disconnect', seq: 1 });
  h.advance(3000);
  assert.strictEqual(h.delivered.length, 0, 'the clear never reached the watch');

  h.api.fail = false;
  h.sent.length = 0;
  h.request();
  const payload = h.lastSent();
  assert.strictEqual(payload.Status, 'auth');
  assert.strictEqual(payload.Steps, -1);
  assert.strictEqual(payload.UpdatedAt, 0);
  assert.deepStrictEqual(series(payload), new Array(24).fill(0), 'the old curve is gone');
});

test('pkjs: a connect clear drops only the phone copy and tells the watch nothing', () => {
  const h = harness();
  h.start().data({
    steps: numeric(500),
    updated_at: { timestamp: { value: 10 } },
    status: { shortText: { text: 'ok' } },
  });
  const sentBefore = h.sent.length;

  const reply = h.config({ type: 'clearCache', mode: 'connect', seq: 1, before: 20000 });
  assert.strictEqual(reply.ok, true);
  assert.strictEqual(h.sent.length, sentBefore, 'the watch is not told it is disconnected');
  assert.strictEqual(h.store.has(CACHE_KEY), false);

  // A Request before fresh data carries settings only, never the old readings.
  h.request();
  const payload = h.lastSent();
  assert.strictEqual(payload.Steps, undefined);
  assert.strictEqual(payload.Status, undefined);
  assert.strictEqual(payload.PageOrder, 'OTSHYBW');

  // With no cache at all the clear is still a success, so the page shows no warning.
  assert.strictEqual(
    h.config({ type: 'clearCache', mode: 'connect', seq: 2, before: 40000 }).ok, true);
});
test('storage.h metric order matches the PKJS metric keys', () => {
  const header = fs.readFileSync(path.join(__dirname, '../../src/c/storage.h'), 'utf8');
  const nameByKey = {
    DISTANCE: 'distance', FLOORS: 'floors', ACTIVE_MINUTES: 'active_minutes', CALORIES: 'calories',
    ACTIVE_ZONE_MINUTES: 'active_zone_minutes', SLEEP_STAGES: 'sleep_stages', SLEEP_AWAKE: 'sleep_awake',
    RESPIRATORY_RATE: 'respiratory_rate', SPO2: 'spo2', SKIN_TEMP: 'skin_temp',
    RESTING_HEART_RATE: 'resting_heart_rate', HRV: 'hrv', WEIGHT: 'weight', VO2_MAX: 'vo2_max',
    ACTIVE_HOURS: 'active_hours', EXERCISE_DAYS: 'exercise_days',
  };
  const rawDefines = [...header.matchAll(/#define\s+METRIC_([A-Z0-9_]+)\s+(\d+)/g)]
    .filter((m) => nameByKey[m[1]]);
  const metricCount = Number(header.match(/#define\s+METRIC_COUNT\s+(\d+)/)[1]);
  assert.strictEqual(rawDefines.length, metricCount, 'every METRIC_* define is a known metric');
  const allNames = [...header.matchAll(/#define\s+METRIC_([A-Z0-9_]+)\s+\d+/g)]
    .map((m) => m[1]).filter((n) => n !== 'COUNT');
  assert.strictEqual(allNames.length, metricCount, 'no unknown METRIC_* defines');
  for (const name of allNames) assert.ok(nameByKey[name], 'unknown metric define ' + name);
  assert.deepStrictEqual(rawDefines.map((m) => Number(m[2])).sort((a, b) => a - b),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    'METRIC_* values are a permutation of 0..15');
  const defines = rawDefines
    .sort((a, b) => Number(a[2]) - Number(b[2]))
    .map((m) => nameByKey[m[1]]);
  const keysLiteral = SOURCE.match(/METRIC_KEYS\s*=\s*\[([^\]]+)\]/)[1];
  const keys = [...keysLiteral.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepStrictEqual(keys, defines);
  const version = Number(header.match(/#define\s+WORKOUT_VERSION\s+(\d+)/)[1]);
  assert.strictEqual(version, 4);
  assert.ok(/bytes\[0\] !== 4/.test(SOURCE), 'PKJS watchBlobBytes version pin');
  assert.ok(/cached\.WatchBlob\[0\] === 4/.test(SOURCE), 'PKJS error-replay version pin');
  assert.ok(new RegExp('\\[\\s*' + version + '\\s*,\\s*0\\s*\\]').test(SOURCE), 'PKJS blob header version matches storage.h');
});

test('enum arrays and the app UUID match across plugin, PKJS, config and package.json', () => {
  const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');
  const plugin = read('../../src/plugin/index.js');
  const config = read('../../src/config/index.html');
  const pkg = JSON.parse(read('../../package.json'));
  const oneLineArray = (text, name) => {
    const m = text.match(new RegExp('var\\s+' + name + '\\s*=\\s*\\[([^\\]]+)\\]'));
    assert.ok(m, name + ' declared');
    return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  };
  for (const name of ['THEMES', 'ACCENTS', 'SWIPES', 'TAPS', 'UNITS', 'TEXTS', 'FONTS']) {
    assert.deepStrictEqual(oneLineArray(SOURCE, name), oneLineArray(plugin, name), name + ' PKJS == plugin');
    assert.deepStrictEqual(oneLineArray(config, name), oneLineArray(plugin, name), name + ' config == plugin');
  }
  const metricKeys = (text) => [...text.match(/METRIC_KEYS\s*=\s*\[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepStrictEqual(metricKeys(plugin), metricKeys(SOURCE), 'METRIC_KEYS plugin == PKJS');
  const uuidOf = (text, name) => text.match(new RegExp(name + "\\s*=\\s*'([^']+)'"))[1];
  const uuid = uuidOf(SOURCE, 'APP_UUID');
  assert.strictEqual(uuidOf(plugin, 'PLUGIN_UUID'), uuid, 'plugin UUID matches PKJS');
  assert.strictEqual(pkg.pebble && pkg.pebble.uuid, uuid, 'package.json pebble.uuid matches');
});

function withCrc(bytes) {
  var crc = 0xFFFF;
  for (var i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] << 8;
    for (var bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
  }
  return bytes.concat([crc & 0xff, (crc >> 8) & 0xff]);
}

function blobHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

test('pkjs: the watch blob from the plugin cache rides along on data', () => {
  const h = harness();
  const blob = withCrc([4, 1, 2, 0, 30, 0, 9, 250, 1, 118, 0, 107, ...new Array(42).fill(0)]); // v4: 10-byte record + CRC16
  h.store.set('gh.watchBlob', blobHex(blob));
  h.start().data(FULL);
  assert.deepStrictEqual(Array.from(h.lastSent().WatchBlob), blob);
});

test('pkjs: an error reply replays the cached watch blob', () => {
  const h = harness();
  const blob = withCrc([4, 1, 2, 0, 30, 0, 9, 250, 1, 118, 0, 107, ...new Array(42).fill(0)]); // v4: 10-byte record + CRC16
  h.store.set('gh.watchBlob', blobHex(blob));
  h.start().data(FULL);
  // The cache, not a fresh localStorage read, answers the error path.
  h.store.set('gh.watchBlob', blobHex(withCrc([4, 0, ...new Array(42).fill(0)])));
  h.error({ code: 'NETWORK' });
  assert.deepStrictEqual(Array.from(h.lastSent().WatchBlob), blob);
});

test('pkjs: disconnect replaces the watch blob with an empty one', () => {
  const h = harness();
  const real = withCrc([4, 1, 2, 0, 30, 0, 9, 250, 1, 118, 0, 107, ...new Array(42).fill(0)]); // v4: 10-byte record + CRC16
  const empty = withCrc([4, 0, ...new Array(42).fill(0)]); // WORKOUT_VERSION in src/c/storage.h
  h.store.set('gh.watchBlob', blobHex(real));
  h.start().data(FULL);
  assert.deepStrictEqual(Array.from(h.lastSent().WatchBlob), real);

  h.sent.length = 0;
  assert.strictEqual(h.config({ type: 'clearCache', mode: 'disconnect', seq: 1 }).ok, true);
  assert.deepStrictEqual(Array.from(h.lastSent().WatchBlob), empty);
  assert.deepStrictEqual(JSON.parse(h.store.get(CACHE_KEY)).WatchBlob, empty);

  h.advance(2100);
  h.request();
  assert.deepStrictEqual(Array.from(h.lastSent().WatchBlob), empty);
});

test('pkjs: a malformed cached watch blob is dropped, not sent', () => {
  const bad_values = [
    'not-hex',
    'abc',  // odd-length hex
    '01',  // under the 4-char minimum parse
    blobHex(new Array(241).fill(0)),  // over the 240-byte watch limit
    blobHex([3, 1, ...new Array(10).fill(0), ...new Array(42).fill(0), 0, 0]),  // version 3: valid shape, wrong version
  ];
  for (const bad of bad_values) {
    const h = harness();
    h.store.set('gh.watchBlob', bad);
    h.start().data(FULL);
    assert.strictEqual(h.lastSent().WatchBlob, undefined, bad.slice(0, 12));
  }
});

test('pkjs: a connect clear drops readings even when they arrived after the sign-in', () => {
  const h = harness();
  h.start().data({
    steps: numeric(500),
    updated_at: { timestamp: { value: 2000 } },
    status: { shortText: { text: 'ok' } },
  });

  // Fetch time is not account identity: an old token can stamp a payload after connectStart.
  const reply = h.config({ type: 'clearCache', mode: 'connect', seq: 1, before: 1000000 });
  assert.strictEqual(reply.ok, true);
  assert.strictEqual(h.store.has(CACHE_KEY), false, 'the phone copy is gone');
  h.request();
  assert.strictEqual(h.lastSent().Steps, undefined);
  assert.strictEqual(h.lastSent().Status, undefined);
});

test('pkjs: an older clear cannot undo a newer one', () => {
  const h = harness();
  const fresh = 200;  // harness clock starts at 100000ms; clears stamp that as clearedAtMs
  h.start();
  h.data({
    steps: numeric(500),
    updated_at: { timestamp: { value: fresh } },
    status: { shortText: { text: 'ok' } },
  });

  assert.strictEqual(h.config({ type: 'clearCache', mode: 'disconnect', seq: 5 }).ok, true);
  assert.strictEqual(h.store.get(CACHE_KEY).includes('500'), false);

  // A payload generated before the clear is dropped, not resurrected.
  h.data({
    steps: numeric(999),
    updated_at: { timestamp: { value: 50 } },
    status: { shortText: { text: 'ok' } },
  });
  assert.strictEqual(h.store.get(CACHE_KEY).includes('999'), false, 'stale payload dropped');

  h.data({
    steps: numeric(600),
    updated_at: { timestamp: { value: fresh } },
    status: { shortText: { text: 'ok' } },
  });
  const sentBefore = h.sent.length;

  const stale = h.config({ type: 'clearCache', mode: 'disconnect', seq: 4 });
  assert.strictEqual(stale.ok, true, 'a superseded clear is not an error');
  assert.strictEqual(stale.applied, false, 'but the page must not claim it happened');
  assert.strictEqual(stale.seq, 5, 'PKJS reports the number it kept');

  assert.strictEqual(h.store.get(CACHE_KEY).includes('600'), true, 'the newer readings stay');
  assert.strictEqual(h.sent.length, sentBefore, 'and nothing goes to the watch');
});

test('pkjs: a clear reports applied and the sequence it kept', () => {
  const h = harness();
  h.start();

  const disconnect = h.config({ type: 'clearCache', mode: 'disconnect', seq: 4 });
  assert.strictEqual(disconnect.ok, true);
  assert.strictEqual(disconnect.applied, true);
  assert.strictEqual(disconnect.seq, 4);

  const connect = h.config({ type: 'clearCache', mode: 'connect', seq: 7 });
  assert.strictEqual(connect.ok, true);
  assert.strictEqual(connect.applied, true);
  assert.strictEqual(connect.seq, 7);

  const older = h.config({ type: 'clearCache', mode: 'connect', seq: 6 });
  assert.strictEqual(older.ok, true);
  assert.strictEqual(older.applied, false);
  assert.strictEqual(older.seq, 7, 'PKJS reports the number it kept');
});

test('pkjs: a redelivered clear with an equal sequence changes nothing', () => {
  const h = harness();
  h.start();
  const first = h.config({ type: 'clearCache', mode: 'disconnect', seq: 3 });
  assert.strictEqual(first.applied, true);

  // A reading persisted after the first delivery must survive the redelivery.
  h.data({
    steps: numeric(700),
    updated_at: { timestamp: { value: 200 } },
    status: { shortText: { text: 'ok' } },
  });
  const cached = h.store.get(CACHE_KEY);
  const sent = h.sent.length;

  const again = h.config({ type: 'clearCache', mode: 'disconnect', seq: 3 });
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.applied, false, 'an equal number is not applied twice');
  assert.strictEqual(again.seq, 3);
  assert.strictEqual(h.store.get(CACHE_KEY), cached, 'the cache is untouched');
  assert.strictEqual(h.sent.length, sent, 'nothing goes to the watch');

  h.advance(2100);
  h.request();
  assert.strictEqual(h.lastSent().Steps, 700, 'the reading arrived since still stands');

  // The same guard covers the connect clear, which deletes the cache outright.
  const connect = h.config({ type: 'clearCache', mode: 'connect', seq: 9 });
  assert.strictEqual(connect.applied, true);
  h.data({
    steps: numeric(800),
    updated_at: { timestamp: { value: 200 } },
    status: { shortText: { text: 'ok' } },
  });
  const kept = h.store.get(CACHE_KEY);
  const redelivered = h.config({ type: 'clearCache', mode: 'connect', seq: 9 });
  assert.strictEqual(redelivered.applied, false);
  assert.strictEqual(h.store.get(CACHE_KEY), kept, 'the newer reading keeps its cache entry');
});

test('pkjs: a clear with no valid sequence number is refused untouched', () => {
  const h = harness();
  h.start().data({
    steps: numeric(500),
    updated_at: { timestamp: { value: 10 } },
    status: { shortText: { text: 'ok' } },
  });
  const cached = h.store.get(CACHE_KEY);
  const sent = h.sent.length;

  for (const bad of [undefined, null, 0, -1, 1.5, 'abc', '5', true, NaN, Infinity, 2 ** 53]) {
    for (const mode of ['disconnect', 'connect']) {
      const reply = h.config({ type: 'clearCache', mode, seq: bad });
      assert.strictEqual(reply.ok, false, mode + ' with ' + String(bad));
      assert.ok(reply.error, 'the page gets a reason');
    }
  }
  assert.strictEqual(h.store.get(CACHE_KEY), cached, 'the cache is untouched');
  assert.strictEqual(h.sent.length, sent, 'nothing goes to the watch');

  // The refused numbers did not move the high-water mark, so a numbered clear still applies.
  const ok = h.config({ type: 'clearCache', mode: 'disconnect', seq: 1 });
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.applied, true);
  assert.strictEqual(ok.seq, 1);
});

test('pkjs: a storage read failure keeps the readings it holds', () => {
  const h = harness();
  h.start().data(FULL);
  h.advance(2100);
  h.sent.length = 0;

  // cachePresent answers true on a throw, so a refused read is not read as a clear.
  h.api.breakRead = true;
  h.request();
  assert.strictEqual(h.lastSent().Steps, 8234, 'a read throw is not evidence of a clear');

  h.api.breakRead = false;
  h.store.delete(CACHE_KEY);
  h.advance(2100);
  h.sent.length = 0;
  h.request();
  assert.strictEqual(h.lastSent().Steps, undefined, 'a real removal still drops the reading');
});

test('pkjs: a payload storage refused to write still reaches the watch', () => {
  const h = harness();
  h.start();
  h.sent.length = 0;
  h.delivered.length = 0;
  h.api.breakStorage = true;

  h.data({
    steps: numeric(500),
    updated_at: { timestamp: { value: 10 } },
    status: { shortText: { text: 'ok' } },
  });

  assert.strictEqual(h.delivered.length, 1, 'the watch is not starved by a full device');
  assert.strictEqual(h.lastSent().Steps, 500);
});

test('pkjs: a connect clear kills a retry armed for the old payload', () => {
  const h = harness();
  h.start();
  h.api.fail = true;
  h.data({
    steps: numeric(500),
    updated_at: { timestamp: { value: 10 } },
    status: { shortText: { text: 'ok' } },
  });
  assert.strictEqual(h.sent.length, 1, 'the send failed and its retry is armed');

  h.api.fail = false;
  assert.strictEqual(
    h.config({ type: 'clearCache', mode: 'connect', seq: 1 }).ok, true);
  h.sent.length = 0;

  h.advance(3000);
  assert.strictEqual(h.sent.length, 0, 'the armed retry never lands after the clear');

  // A later genuine send is not suppressed.
  h.data({
    steps: numeric(600),
    updated_at: { timestamp: { value: 200 } },
    status: { shortText: { text: 'ok' } },
  });
  assert.strictEqual(h.sent.length, 1);
  assert.strictEqual(h.lastSent().Steps, 600);
});

test('pkjs: an unknown clear mode changes nothing and fails', () => {
  const h = harness();
  h.start().data({
    steps: numeric(500),
    updated_at: { timestamp: { value: 10 } },
    status: { shortText: { text: 'ok' } },
  });
  const cached = h.store.get(CACHE_KEY);
  const sent = h.sent.length;

  const reply = h.config({ type: 'clearCache', seq: 7 });
  assert.strictEqual(reply.ok, false);
  assert.strictEqual(h.store.get(CACHE_KEY), cached, 'the cache is untouched');
  assert.strictEqual(h.sent.length, sent, 'nothing goes to the watch');
  assert.strictEqual(h.config({ type: 'clearCache', mode: 'confirm', seq: 8 }).ok, false);

  // The refused mode did not move the sequence, so a real clear still applies.
  assert.strictEqual(h.config({ type: 'clearCache', mode: 'connect', seq: 6 }).ok, true);
});

test('pkjs: a storage failure makes the clear report failure', () => {
  const h = harness();
  h.start().data({
    steps: numeric(500),
    updated_at: { timestamp: { value: 10 } },
    status: { shortText: { text: 'ok' } },
  });
  h.sent.length = 0;
  h.api.breakStorage = true;

  const disconnect = h.config({ type: 'clearCache', mode: 'disconnect', seq: 1 });
  assert.strictEqual(disconnect.ok, false);
  assert.strictEqual(h.sent.length, 0, 'no success payload without a cached clear');

  const connect = h.config({ type: 'clearCache', mode: 'connect', seq: 2, before: 20000 });
  assert.strictEqual(connect.ok, false);
  // Nothing was cleared anywhere, so a Request still sends the readings memory kept.
  assert.ok(h.store.get(CACHE_KEY).includes('500'), 'the persisted record is intact');
  h.request();
  assert.strictEqual(h.lastSent().Steps, 500);
});

test('pkjs: a failed sign-in after a connect clear does not revive the old numbers', () => {
  const h = harness();
  h.start().data({
    steps: numeric(500),
    updated_at: { timestamp: { value: 10 } },
    status: { shortText: { text: 'ok' } },
  });
  h.config({ type: 'clearCache', mode: 'connect', seq: 1, before: 20000 });

  h.error({ code: 'AUTH_REQUIRED' });
  const payload = h.lastSent();
  assert.strictEqual(payload.Status, undefined, 'no invented payload: the watch keeps its stored numbers');
  assert.strictEqual(payload.Steps, undefined);
});

test('pkjs: the gap payload keeps the layout and the stored mask', () => {
  const h = harness();
  h.store.set(SETTINGS_KEY, JSON.stringify(settings({
    pages: ['heart', 'sleep', 'today', 'overview'],
    dots: false, time: true, battery: false,
    metrics: { spo2: true },
  })));
  h.start().data(FULL);
  h.config({ type: 'clearCache', mode: 'connect', seq: 1 });
  h.sent.length = 0;

  h.request();
  const payload = h.lastSent();
  assert.strictEqual(payload.PageOrder, 'OHSTYBW');
  assert.strictEqual(payload.Flags, 10);
  assert.strictEqual(payload.EnabledMask, 1 << 8, 'the optional rows are not zeroed');
  assert.strictEqual(payload.Steps, undefined);

  // With no stored choice the key stays out, so the watch keeps the mask it already has.
  const bare = harness();
  bare.start().data(FULL);
  bare.config({ type: 'clearCache', mode: 'connect', seq: 1 });
  bare.sent.length = 0;
  bare.request();
  assert.strictEqual('EnabledMask' in bare.lastSent(), false);
  assert.strictEqual(bare.lastSent().PageOrder, 'OTSHYBW');
});

test('pkjs: a Request never replays a cache the plugin removed', () => {
  const h = harness();
  h.start().data(FULL);
  h.advance(2100);

  // The plugin cleared the shared key behind this bridge's back.
  h.store.delete(CACHE_KEY);
  h.sent.length = 0;
  h.request();

  const payload = h.lastSent();
  assert.strictEqual(payload.Steps, undefined, 'the removed readings stay removed');
  assert.strictEqual(payload.Status, undefined);
  assert.strictEqual(payload.PageOrder, 'OTSHYBW');
});

test('pkjs: an error after the plugin removed the key does not revive old readings', () => {
  const h = harness();
  h.start().data(FULL);
  h.advance(2100);

  // A plugin account switch removes the shared key before the page's clear arrives.
  h.store.delete(CACHE_KEY);
  h.error({ code: 'NETWORK_DOWN' });

  const payload = h.lastSent();
  assert.strictEqual(payload.Status, undefined, 'settings only: nothing revives the removed readings');
  assert.strictEqual(payload.Steps, undefined);
  assert.strictEqual(payload.UpdatedAt, undefined);
  assert.strictEqual(h.store.get(CACHE_KEY), undefined, 'and nothing is persisted again');

  h.advance(2100);
  h.request();
  assert.strictEqual(h.lastSent().Steps, undefined, 'a later Request still sends settings only');
  assert.strictEqual(h.lastSent().UpdatedAt, undefined);
});

test('pkjs: a refused local write is not a plugin removal', () => {
  const h = harness();
  h.start();
  h.api.breakStorage = true;
  h.data(FULL);
  h.advance(2100);

  // The key was never written, so memory is the only copy and the error must still carry it.
  h.error({ code: 'NETWORK_DOWN' });
  const payload = h.lastSent();
  assert.strictEqual(payload.Status, 'offline');
  assert.strictEqual(payload.Steps, 8234);
  assert.strictEqual(payload.UpdatedAt, 1733700000);
});

test('pkjs: a status request answers with the stored settings', () => {
  const h = harness();
  h.store.set(SETTINGS_KEY, JSON.stringify(settings({ pages: ['sleep', 'heart', 'overview', 'today'] })));
  const reply = h.config({ type: 'status' });
  assert.strictEqual(reply.ok, true);
  assert.strictEqual(String(reply.settings.pages.join(',')), 'sleep,heart,overview,today');
  assert.strictEqual(reply.settings.hiddenPages.length, 0);
});

test('pkjs: a synchronously answered refresh does not throw', async () => {
  let calls = 0;
  const h = harness();
  h.api.invokeAction = () => {
    calls += 1;
    return { ok: true };
  };
  h.start();
  h.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(calls, 1);
  assert.strictEqual(h.invokes.length, 1);
  assert.strictEqual(h.invokes[0].plugin, '35824d8f-34cc-4aec-baba-dbda9c043abc');
  assert.strictEqual(h.invokes[0].action, 'refresh');
  assert.strictEqual(Object.keys(h.invokes[0].args).length, 0);
  h.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(calls, 2, 'the in-flight flag was cleared');
  assert.strictEqual(h.sent.length, 0, 'a successful refresh sends nothing itself');
});

test('pkjs: a synchronous throw from invokeAction becomes an error payload', () => {
  const h = harness();
  h.api.invokeAction = () => {
    throw new Error('no plugin');
  };
  h.start().data(FULL);
  h.sent.length = 0;
  h.refresh();
  assert.strictEqual(h.invokes.length, 1);
  assert.strictEqual(h.invokes[0].plugin, '35824d8f-34cc-4aec-baba-dbda9c043abc');
  assert.strictEqual(h.invokes[0].action, 'refresh');
  assert.strictEqual(Object.keys(h.invokes[0].args).length, 0);
  const payload = h.lastSent();
  assert.strictEqual(payload.Status, 'error');
  assert.ok(payload.StatusDetail.includes('no plugin'));
});

test('pkjs: a resolved {ok:false} invokeAction becomes an error payload', async () => {
  const h = harness();
  h.api.invokeAction = () => Promise.resolve({ ok: false });
  h.start().data(FULL);
  h.sent.length = 0;
  h.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  const payload = h.lastSent();
  assert.strictEqual(payload.Status, 'error');
});

test('pkjs: a rejected invokeAction promise becomes an error payload', async () => {
  const h = harness();
  h.api.invokeAction = () => Promise.reject(new Error('plugin gone'));
  h.start().data(FULL);
  h.sent.length = 0;
  h.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  const payload = h.lastSent();
  assert.strictEqual(payload.Status, 'error');
  assert.ok(payload.StatusDetail.includes('plugin gone'));
});

test('pkjs: a refresh that never answers times out after 25 seconds', () => {
  let calls = 0;
  const h = harness();
  h.api.invokeAction = () => {
    calls += 1;
    return new Promise(() => {});
  };
  h.start().data(FULL);
  h.sent.length = 0;
  h.refresh();
  assert.strictEqual(h.invokes.length, 1);
  assert.strictEqual(h.invokes[0].plugin, '35824d8f-34cc-4aec-baba-dbda9c043abc');
  assert.strictEqual(h.invokes[0].action, 'refresh');
  assert.strictEqual(Object.keys(h.invokes[0].args).length, 0);
  h.advance(24999);
  assert.strictEqual(h.sent.length, 0);

  h.advance(1);
  const payload = h.lastSent();
  assert.strictEqual(payload.Status, 'error');
  assert.strictEqual(payload.StatusDetail, 'Refresh timed out, try again');

  h.refresh();
  assert.strictEqual(calls, 2, 'the stuck refresh was cleared, so a new one can start');
});

// ------------------------------------------------------------------ pages and heartbeat

test('pkjs: seven page letters reach the watch, and old orders upgrade', () => {
  const legacy = harness();
  legacy.store.set(SETTINGS_KEY, JSON.stringify(settings({
    pages: ['sleep', 'heart', 'overview', 'today'],
    heartbeat: false,
  })));
  legacy.start().data({ status: { shortText: { text: 'ok' } } });
  assert.strictEqual(legacy.lastSent().PageOrder, 'OSHTYBW', 'body, battery and workouts are appended and Overview leads');
  assert.strictEqual(legacy.lastSent().Flags, 7, 'dots, time and battery stay on, heartbeat off');

  const full = harness();
  full.start().data({ status: { shortText: { text: 'ok' } } });
  assert.strictEqual(full.lastSent().PageOrder, 'OTSHYBW');
  assert.strictEqual(full.lastSent().Flags, 15, 'dots 1, time 2, battery 4, heartbeat 8');
});

test('pkjs: hidden pages shorten PageOrder and Overview stays first', () => {
  const h = harness();
  h.store.set(SETTINGS_KEY, JSON.stringify(settings({
    pages: ['battery', 'overview', 'sleep', 'today', 'heart', 'workouts'],
    hiddenPages: ['sleep', 'heart'],
  })));
  h.start().data({ status: { shortText: { text: 'ok' } } });
  assert.strictEqual(h.lastSent().PageOrder, 'OYBTW');

  const only = harness();
  only.store.set(SETTINGS_KEY, JSON.stringify(settings({
    hiddenPages: ['today', 'sleep', 'heart', 'battery', 'workouts'],
  })));
  only.start().data({ status: { shortText: { text: 'ok' } } });
  assert.strictEqual(only.lastSent().PageOrder, 'OY');
});

test('pkjs: heartbeat defaults on and rides in Flags bit 8', () => {
  const bare = harness();
  bare.start().data({ status: { shortText: { text: 'ok' } } });
  assert.strictEqual(bare.lastSent().Flags & 8, 8, 'default on');

  const off = harness();
  off.store.set(SETTINGS_KEY, JSON.stringify(settings({ heartbeat: false })));
  off.start().data({ status: { shortText: { text: 'ok' } } });
  assert.strictEqual(off.lastSent().Flags & 8, 0);
  assert.strictEqual(off.lastSent().Flags, 7, 'the other three bits are untouched');
});

// ------------------------------------------------------------------ overview rows

test('pkjs: OverviewRows is validated, deduped and defaults when unusable', () => {
  const cases = [
    ['SLHAUF', 'SLHAUF'],
    ['FUALHS', 'FUALHS'],
    ['SSHH', 'SH'],
    ['sh', 'SH'],
    ['SHX', 'SH'],
    ['SLHAUFQ', 'SLHAUF'],
    ['XYZ', 'YZ'],
    ['SLHAUFCZEWD', 'SLHAUFCZEW'],
    ['', 'SLHAUF'],
    [undefined, 'SLHAUF'],
  ];
  for (const [value, expected] of cases) {
    const h = harness();
    h.store.set(SETTINGS_KEY, JSON.stringify(settings({ overviewRows: value })));
    h.start().data({ status: { shortText: { text: 'ok' } } });
    assert.strictEqual(h.lastSent().OverviewRows, expected, String(value));
  }
  for (const [value, expected] of [
    ['SLHAUFCZ', 'SLHAUF'],
    ['XYZ', 'SLHAUF'],
    ['FUALHS', 'FUALHS'],
    ['SLHAUFCZEWD', 'SLHAUF'],
  ]) {
    const h = harness({ watchPlatform: 'aplite' });
    h.store.set(SETTINGS_KEY, JSON.stringify(settings({ overviewRows: value })));
    h.start().data({ status: { shortText: { text: 'ok' } } });
    const payload = h.sent.reduce((all, part) => Object.assign(all, part), {});
    assert.strictEqual(payload.OverviewRows, expected, 'aplite ' + String(value));
  }
});

test('pkjs: a settings-only payload carries OverviewRows and the page order', () => {
  const h = harness();
  h.store.set(SETTINGS_KEY, JSON.stringify(settings({
    pages: ['today', 'overview', 'sleep', 'heart', 'battery', 'workouts'],
    overviewRows: 'HUS',
    heartbeat: false,
  })));
  // No cached summary at all, so the settings travel alone.
  h.start().request();
  const payload = h.lastSent();
  assert.strictEqual(payload.PageOrder, 'OTSHYBW');
  assert.strictEqual(payload.OverviewRows, 'HUS');
  assert.strictEqual(payload.Flags, 7);
  assert.strictEqual(payload.Steps, undefined);
});

// ------------------------------------------------------------------ battery

const BATTERY_PROPERTIES = {
  battery_level: { numericValue: { value: 63 }, shortText: { text: '63%' } },
  battery_status: { shortText: { text: 'Medium' } },
  battery_sync: { timestamp: { value: 1733700600 }, shortText: { text: '11:30' } },
  battery_name: { shortText: { text: 'Fitbit Air' } },
};

test('pkjs: the four battery properties reach their AppMessage keys', () => {
  const h = harness();
  h.start().data({
    ...BATTERY_PROPERTIES,
    updated_at: { timestamp: { value: 1733700000 } },
    status: { shortText: { text: 'ok' } },
  });
  const payload = h.lastSent();
  assert.strictEqual(payload.BatteryLevel, 63);
  assert.strictEqual(payload.BatteryStatus, 'Medium');
  assert.strictEqual(payload.BatterySync, 1733700600);
  assert.strictEqual(payload.BatteryName, 'Fitbit Air');

  // The cache keeps them too, so a resend carries the same battery.
  const cached = JSON.parse(h.store.get(CACHE_KEY));
  assert.strictEqual(cached.BatteryLevel, 63);
  assert.strictEqual(cached.BatteryStatus, 'Medium');
  assert.strictEqual(cached.BatterySync, 1733700600);
  assert.strictEqual(cached.BatteryName, 'Fitbit Air');
});

test('pkjs: a missing battery property reads as unavailable, never zero', () => {
  const h = harness();
  h.start().data({
    battery_level: { numericValue: { value: 0 } },
    battery_sync: { timestamp: { value: 0 } },
    status: { shortText: { text: 'ok' } },
  });
  const payload = h.lastSent();
  assert.strictEqual(payload.BatteryLevel, 0, 'an empty battery is a real level');
  assert.strictEqual(payload.BatterySync, 0);
  assert.strictEqual(payload.BatteryStatus, '');
  assert.strictEqual(payload.BatteryName, '');

  const blank = harness();
  blank.start().data({ status: { shortText: { text: 'ok' } } });
  assert.strictEqual(blank.lastSent().BatteryLevel, -1);
  assert.strictEqual(blank.lastSent().BatterySync, 0);
});

test('pkjs: the reconnect hint survives an error payload', () => {
  const h = harness();
  h.start().data({
    ...BATTERY_PROPERTIES,
    battery_level: { numericValue: { value: -1 }, shortText: { text: '' } },
    battery_status: { shortText: { text: 'Reconnect' } },
    battery_name: { shortText: { text: '' } },
    status: { shortText: { text: 'ok' } },
  });
  assert.strictEqual(h.lastSent().BatteryStatus, 'Reconnect');

  h.error({ code: 'OFFLINE' });
  const payload = h.lastSent();
  assert.strictEqual(payload.Status, 'offline');
  assert.strictEqual(payload.BatteryLevel, -1);
  assert.strictEqual(payload.BatteryStatus, 'Reconnect', 'the hint outlives a failed fetch');
  assert.strictEqual(payload.BatterySync, 1733700600);
  assert.strictEqual(payload.BatteryName, '', 'a reconnect has no model name yet');
});

test('pkjs: a disconnect clear zeroes the battery keys', () => {
  const h = harness();
  h.start().data({
    ...BATTERY_PROPERTIES,
    updated_at: { timestamp: { value: 10 } },
    status: { shortText: { text: 'ok' } },
  });
  assert.strictEqual(h.config({ type: 'clearCache', mode: 'disconnect', seq: 1 }).ok, true);
  const payload = h.lastSent();
  assert.strictEqual(payload.BatteryLevel, -1);
  assert.strictEqual(payload.BatteryStatus, '');
  assert.strictEqual(payload.BatterySync, 0);
  assert.strictEqual(payload.BatteryName, '');
  assert.strictEqual(payload.Status, 'auth');
});

test('pkjs: a battery-only payload leaves the other readings unavailable', () => {
  const h = harness();
  h.start().data({
    ...BATTERY_PROPERTIES,
    status: { shortText: { text: 'ok' } },
  });
  const payload = h.lastSent();
  assert.strictEqual(payload.BatteryLevel, 63);
  assert.strictEqual(payload.Steps, -1);
  assert.strictEqual(payload.UpdatedAt, 0);
});

test('pkjs: subscribes to googlehealth/summary on the plugin UUID', () => {
  const h = harness();
  h.ready();
  assert.strictEqual(h.subscription.category, 'googlehealth');
  assert.strictEqual(h.subscription.item, 'summary');
  assert.strictEqual(h.subscription.plugin, '35824d8f-34cc-4aec-baba-dbda9c043abc');
});

test('pkjs-wire: C defaults agree with the JS literals', () => {
  const storageH = fs.readFileSync(path.join(__dirname, '../../src/c/storage.h'), 'utf8');
  const capsH = fs.readFileSync(path.join(__dirname, '../../src/c/caps.h'), 'utf8');
  const num = (name, source) => {
    const m = source.match(new RegExp('#define\\s+' + name + '\\s+(0x[0-9A-Fa-f]+|\\d+)'));
    assert.ok(m, name);
    return parseInt(m[1], 0);
  };
  const str = (name, source) => {
    const m = source.match(new RegExp('#define\\s+' + name + '\\s+"([^"]+)"'));
    assert.ok(m, name);
    return m[1];
  };
  assert.strictEqual(str('STORE_DEFAULT_ORDER', storageH), 'OTSHYBW');
  assert.strictEqual(num('STORE_DEFAULT_FLAGS', storageH), 15);
  assert.strictEqual(str('STORE_DEFAULT_OVERVIEW', storageH), 'SLHAUF');
  assert.strictEqual(num('STORE_DEFAULT_ACTIVE_HOURS_GOAL', storageH), 9);
  assert.strictEqual(num('STORE_VERSION', storageH), 20);
  assert.strictEqual(num('WORKOUT_MAX', storageH), 240);
  assert.strictEqual(num('WORKOUT_DAYS', storageH), 7);
  assert.strictEqual(num('WORKOUT_RECORD_BYTES', storageH), 10);
  assert.strictEqual(num('WORKOUT_FORECAST_ROW_BYTES', storageH), 6);
  const healthC = fs.readFileSync(path.join(__dirname, '../../src/c/health.c'), 'utf8');
  assert.match(healthC, /\.theme = 0/);
  assert.match(healthC, /\.text_size = 1/);
  assert.match(healthC, /\.font = 1/);
  assert.match(healthC, /\.accent = 0/);
  assert.match(healthC, /\.swipe = 0/);
  assert.match(healthC, /\.tap = 0/);
  // units defaults to 0 by zero-initialisation; the reset block never assigns it
  assert.doesNotMatch(healthC, /\.units\s*=/);
  const capsOrder = capsH.match(/#define CAP_PAGE_ORDER "([^"]+)"/);
  assert.ok(capsOrder, 'CAP_PAGE_ORDER aplite literal');
  assert.strictEqual(capsOrder[1], 'OTSHYW');
});

test('aplite payloads omit the battery keys the watch compiles out', () => {
  const h = harness({ watchPlatform: 'aplite' });
  h.start();
  h.data(FULL);
  assert.ok(h.sent.length > 0);
  for (const part of h.sent) {
    for (const key of ['BatteryLevel', 'BatteryStatus', 'BatteryName', 'BatterySync']) {
      assert.ok(!(key in part), key + ' must not be sent to Aplite');
    }
  }
});

test('enums: plugin index arrays match the C meaning order', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/plugin/index.js'), 'utf8');
  const grab = (name) => {
    const line = src.split('\n').find((l) => l.startsWith('var ' + name + ' = ['));
    assert.ok(line, name + ' is defined');
    return [...line.matchAll(/'([^']+)'/g)].map((x) => x[1]);
  };
  assert.deepStrictEqual(grab('THEMES'), ['auto', 'dark', 'light']);
  assert.deepStrictEqual(grab('ACCENTS'), ['auto', 'white', 'green', 'orange', 'blue', 'pink']);
  assert.deepStrictEqual(grab('SWIPES'), ['horizontal', 'vertical', 'both']);
  assert.deepStrictEqual(grab('TAPS'), ['bottom', 'anywhere', 'off']);
  assert.deepStrictEqual(grab('TEXTS'), ['compact', 'regular', 'large', 'xlarge', 'huge']);
  assert.deepStrictEqual(grab('FONTS'), ['leco', 'bitham', 'roboto']);
  assert.deepStrictEqual(grab('UNITS'), ['auto', 'metric', 'imperial']);
  const storageH = fs.readFileSync(path.join(__dirname, '../../src/c/storage.h'), 'utf8');
  for (const token of [
    '0 auto, 1 dark, 2 light',
    '0 compact, 1 regular, 2 large, 3 extra large, 4 huge',
    '0 LECO, 1 Bitham, 2 Roboto',
    '0 auto, 1 white, 2 green, 3 orange, 4 blue, 5 pink',
    '0 horizontal, 1 vertical, 2 both',
    '0 bottom quarter, 1 anywhere, 2 off',
    '0 auto (system locale), 1 metric, 2 imperial',
  ]) {
    assert.ok(storageH.includes(token), 'C meaning order: ' + token);
  }
  const uiC = fs.readFileSync(path.join(__dirname, '../../src/c/ui.c'), 'utf8');
  for (const token of [
    'LOOK_THEME == 2',
    'GColorWhite',
    'GColorGreen',
    'GColorOrange',
    'GColorBlue',
    'GColorShockingPink',
    'summary->units == 1',
    'summary->units == 2',
    'summary->swipe == 0 || summary->swipe == 2',
    'summary->swipe == 1 || summary->swipe == 2',
    'summary->tap == 1 || start_y >= bounds.size.h * 3 / 4',
    'summary->tap == 2',
    's_font == 1',
    's_font == 2',
    's_text == 0',
  ]) {
    assert.ok(uiC.includes(token), 'C dispatch meaning: ' + token);
  }
});

test('wire: the whole payload fits the 1024-byte inbox on other watches', () => {
  const h = harness({ watchPlatform: 'flint' });
  h.store.set('gh.watchBlob', blobHex(withCrc([4, 19, ...new Array(190).fill(0), ...new Array(42).fill(0)])));
  h.start();
  h.data(FULL);
  assert.strictEqual(h.sent.length, 1);
  assert.ok('WatchBlob' in h.sent[0] && 'Steps' in h.sent[0]);
  assert.ok(wireBytes(h.sent[0]) <= 1024, 'single message fits: ' + wireBytes(h.sent[0]));
});

test('pkjs: a stored five-page order gains body and workouts', () => {
  const h = harness();
  h.store.set('gh.settings', JSON.stringify({
    pages: ['overview', 'today', 'sleep', 'heart', 'battery'],
  }));
  h.ready();
  assert.strictEqual(h.lastSent().PageOrder, 'OTSHYBW');
});

test('pkjs: bare settings payload carries the C defaults', () => {
  const h = harness();
  h.ready();
  const sent = h.lastSent();
  assert.strictEqual(sent.Theme, 0);
  assert.strictEqual(sent.Accent, 0);
  assert.strictEqual(sent.TextSize, 1);
  assert.strictEqual(sent.Font, 1);
  assert.strictEqual(sent.Swipe, 0);
  assert.strictEqual(sent.Tap, 0);
  assert.strictEqual(sent.Units, 0);
  assert.strictEqual(sent.Flags, 15);
  assert.strictEqual(sent.PageOrder, 'OTSHYBW');
  assert.strictEqual(sent.PageStats, 0);
});

test('pkjs: C dispatch binds enum indices to their meanings', () => {
  const root = path.join(__dirname, '..', '..');
  const ui = fs.readFileSync(path.join(root, 'src/c/ui.c'), 'utf8');
  assert.match(ui, /LOOK_THEME == 2/);
  assert.match(ui, /case 1:\s*return light \? s_ink : GColorWhite;/);
  assert.match(ui, /case 2:\s*return light \? GColorDarkGreen : GColorGreen;/);
  assert.match(ui, /case 3:\s*return light \? GColorDarkCandyAppleRed : GColorOrange;/);
  assert.match(ui, /case 4:\s*return light \? GColorCobaltBlue : GColorBlue;/);
  assert.match(ui, /case 5:\s*return light \? GColorBulgarianRose : GColorShockingPink;/);
  assert.match(ui, /duration_figure[\s\S]{0,700}s_font == 1[\s\S]{0,260}FONT_KEY_GOTHIC_28_BOLD/);
  assert.match(ui, /duration_figure[\s\S]{0,1100}s_font == 2[\s\S]{0,260}FONT_KEY_GOTHIC_28_BOLD/);
  assert.match(ui, /duration_figure[\s\S]{0,1400}s_text == 0[\s\S]{0,200}FONT_KEY_GOTHIC_24_BOLD/);
  assert.match(ui, /body_font[\s\S]{0,900}#endif\s*if \(big\) return fonts_get_system_font\(FONT_KEY_GOTHIC_24_BOLD\);[\s\S]{0,220}FONT_KEY_GOTHIC_18_BOLD/);
  assert.match(ui, /LOOK_ACCENT == 1 && theme_is_light\(\)\) \? s_ink : s_accent/);
  assert.match(ui, /s_background = light \? GColorWhite : GColorBlack;/);
  assert.match(ui, /summary->units == 1\) return false;/);
  assert.match(ui, /summary->units == 2\) return true;/);
  assert.match(ui, /summary->swipe == 0 \|\| summary->swipe == 2/);
  assert.match(ui, /summary->swipe == 1 \|\| summary->swipe == 2/);
  assert.match(ui, /summary->tap == 2\) return;/);
  assert.match(ui, /summary->tap == 1 \|\| start_y >= bounds\.size\.h \* 3 \/ 4/);
  const font1 = ui.indexOf('s_font == 1');
  const font2 = ui.indexOf('s_font == 2');
  const leco = ui.indexOf('FONT_KEY_LECO_32');
  assert.ok(font1 >= 0 && font1 < font2 && font2 < leco, 'font dispatch order 1 Bitham, 2 Roboto, fallthrough LECO (0)');
  assert.match(ui, /s_font == 1[\s\S]{0,400}FONT_KEY_BITHAM_42_MEDIUM_NUMBERS/);
  assert.match(ui, /if \(s_text == 0\) return fonts_get_system_font\(FONT_KEY_GOTHIC_14\)/);
  assert.match(ui, /if \(s_text == 2\) return fonts_get_system_font\(FONT_KEY_GOTHIC_18\)/);
  assert.match(ui, /if \(digits >= 5\) return \(Figure\)\{fonts_get_system_font\(FONT_KEY_GOTHIC_28_BOLD\)/);
  assert.match(ui, /digits >= 5\) \{[\s\S]{0,80}FONT_KEY_LECO_36_BOLD_NUMBERS/);
  assert.match(ui, /s_font == 2[\s\S]{0,400}FONT_KEY_ROBOTO_BOLD_SUBSET_49/);
  assert.match(ui, /s_text == 0/);
  assert.match(ui, /s_text == 2/);
  assert.match(ui, /body_font[\s\S]{0,200}s_text == 0[\s\S]{0,200}FONT_KEY_GOTHIC_18_BOLD/);
  assert.match(ui, /body_font[\s\S]{0,200}s_text == 2[\s\S]{0,200}FONT_KEY_GOTHIC_28_BOLD/);
  assert.match(ui, /FONT_KEY_BITHAM_42_MEDIUM_NUMBERS/);
  assert.match(ui, /FONT_KEY_ROBOTO_BOLD_SUBSET_49/);
  assert.match(ui, /FONT_KEY_LECO_42_NUMBERS/);
  assert.match(ui, /bool horizontal = summary->swipe == 0 \|\| summary->swipe == 2;/);
  assert.match(ui, /bool vertical = summary->swipe == 1 \|\| summary->swipe == 2;/);
  assert.match(ui, /static PAGE_DRAW_NOINLINE void draw_grid_huge/);
  assert.match(ui, /if \(s_text == 4\) \{\s*draw_grid_huge\(/);
  assert.match(ui, /huge_grid_reserve\(/);
});

test('pkjs: the non-Aplite error replay fits the 1024-byte inbox', () => {
  const h = harness();
  h.start();
  h.data({ ...FULL,
    battery_level: numeric(73),
    battery_status: { shortText: { text: 'Reconnect' } },
    battery_name: { shortText: { text: 'x'.repeat(20) } },
    battery_sync: numeric(1733700000),
  });
  h.sent.length = 0;
  h.config({ type: 'clearCache', mode: 'disconnect', seq: 1 });
  assert.strictEqual(h.sent.length, 1);
  assert.ok('BatteryName' in h.sent[0], 'battery name rides the error replay');
  assert.ok(wireBytes(h.sent[0]) <= 1024, 'non-Aplite error payload fits: ' + wireBytes(h.sent[0]));
});

test('pkjs: floors, zone fat burn and sources map to distinct keys', () => {
  const h = harness();
  h.start();
  h.data({ ...FULL, floors: numeric(17), zone_fat_burn: numeric(33),
    source: { shortText: { text: 'SrcAlpha' } }, resting_source: { shortText: { text: 'SrcBeta' } } });
  const sent = h.lastSent();
  assert.strictEqual(sent.Floors, 17);
  assert.strictEqual(sent.ZoneFatBurn, 33);
  assert.strictEqual(sent.Source, 'SrcAlpha');
  assert.strictEqual(sent.RestingSource, 'SrcBeta');
});

test('pkjs: the worst-case error replay fits both inboxes', () => {
  const blob = blobHex(withCrc([4, 19, ...new Array(190).fill(1), ...new Array(42).fill(2)]));
  const payloadData = { ...FULL,
    source: { shortText: { text: 's'.repeat(20) } },
    resting_source: { shortText: { text: 'r'.repeat(20) } },
    battery_level: numeric(73),
    battery_status: { shortText: { text: 'Reconnect' } },
    battery_name: { shortText: { text: 'x'.repeat(20) } },
    battery_sync: numeric(1733700000),
  };
  const plain = harness();
  plain.store.set('gh.watchBlob', blob);
  plain.store.set('gh.settings', JSON.stringify({ metrics: { steps: true } }));
  plain.start();
  plain.data(payloadData);
  plain.sent.length = 0;
  plain.api.invokeAction = () => { throw { code: 'e'.repeat(50) }; };
  plain.refresh();
  assert.strictEqual(plain.sent.length, 1);
  assert.ok('WatchBlob' in plain.sent[0] && 'BatteryName' in plain.sent[0] && 'EnabledMask' in plain.sent[0]);
  assert.strictEqual(plain.sent[0].BatteryStatus, 'Reconnect');
  assert.ok(wireBytes(plain.sent[0]) <= 1024, 'worst-case error payload fits: ' + wireBytes(plain.sent[0]));

  const classic = harness({ watchPlatform: 'aplite' });
  classic.store.set('gh.watchBlob', blob);
  classic.store.set('gh.settings', JSON.stringify({ metrics: { steps: true } }));
  classic.start();
  classic.data(payloadData);
  classic.sent.length = 0;
  classic.api.invokeAction = () => { throw { code: 'e'.repeat(50) }; };
  classic.refresh();
  assert.ok(classic.sent.length >= 4, 'aplite error payload split into parts');
  for (const part of classic.sent) {
    assert.ok(wireBytes(part) <= 256, 'aplite error part fits: ' + wireBytes(part));
  }
});

test('pkjs: a multibyte error detail truncates on a byte boundary', async () => {
  const h = harness();
  h.start().data(FULL);
  h.sent.length = 0;
  h.api.invokeAction = () => {
    throw { code: 'é'.repeat(40) };
  };
  h.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  const payload = h.lastSent();
  assert.ok(Buffer.byteLength(payload.StatusDetail, 'utf8') <= 39);
  assert.strictEqual(Buffer.from(payload.StatusDetail, 'utf8').toString('utf8'), payload.StatusDetail);
});

test('watch C maps page letters, row letters and battery words in the pinned order', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'c', 'ui.c'), 'utf8');
  const pairs = [['T', 'PAGE_TODAY'], ['S', 'PAGE_SLEEP'], ['H', 'PAGE_HEART'], ['B', 'PAGE_BATTERY'], ['W', 'PAGE_WORKOUTS']];
  for (const [letter, page] of pairs) {
    assert.match(ui, new RegExp("case '" + letter + "':\\s*return " + page + ';'));
  }
  assert.match(ui, /default: \{\s*\/\/ Floors/);
  const words = ui.match(/BATTERY_WORDS\[\] = \{([^}]*)\}/)[1];
  assert.deepStrictEqual(words.split(',').map((s) => s.trim()).filter(Boolean), ['""', '"High"', '"Medium"', '"Low"', '"Empty"', '"Reconnect"']);
  const rowCases = [...ui.matchAll(/case '([A-Z])': \{/g)].map((m) => m[1]);
  assert.deepStrictEqual(rowCases, [
    'S', 'L', 'H', 'A', 'U', 'C', 'Z', 'E', 'W', 'D', 'O', 'R', 'T', 'M', 'V', 'G', 'Y', 'B',
  ]);
  assert.match(ui, /static void tick_handler[\s\S]{0,120}health_retry_save\(\);[\s\S]{0,120}ui_redraw\(\)/);
  assert.match(ui, /tick_timer_service_subscribe\(MINUTE_UNIT, tick_handler\);/);
  // Row bodies: each case reads its own summary field, so swapping bodies fails here.
  const rowFields = {
    S: 'summary->steps', L: 'summary->sleep_minutes', H: 'summary->latest_heart_rate',
    A: 'summary->active_minutes', U: 'summary->active_hours', C: 'summary->calories',
    Z: 'summary->active_zone_minutes', E: 'summary->exercise_days',
    D: 'summary->distance_m', O: 'summary->spo2', R: 'summary->respiratory_rate',
    T: 'summary->skin_temp_delta', M: 'summary->resting_heart_rate', V: 'summary->hrv',
    G: 'summary->weight_g', Y: 'summary->vo2_max', B: 'summary->battery_level',
  };
  for (const letter of Object.keys(rowFields)) {
    const at = ui.indexOf("case '" + letter + "': {");
    assert.ok(at >= 0 && ui.slice(at, at + 1600).includes(rowFields[letter]), 'row ' + letter + ' reads ' + rowFields[letter]);
  }
  const floorsAt = ui.indexOf('default: {');
  assert.ok(ui.slice(floorsAt, floorsAt + 400).includes('summary->floors'));
  // Overview letters follow their metric bits in overview_rows_on.
  assert.match(ui, /rows\[i\] == 'A'\s*\? metric_on\(METRIC_ACTIVE_MINUTES\)/);
  assert.match(ui, /rows\[i\] == 'U' \? metric_on\(METRIC_ACTIVE_HOURS\)/);
  assert.match(ui, /rows\[i\] == 'F' \? metric_on\(METRIC_FLOORS\)/);
  // Battery status codes are wire-stable numerics, not just names.
  const storageH = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'c', 'storage.h'), 'utf8');
  const batteryCodes = { UNKNOWN: 0, HIGH: 1, MEDIUM: 2, LOW: 3, EMPTY: 4, RECONNECT: 5 };
  for (const name of Object.keys(batteryCodes)) {
    assert.match(storageH, new RegExp('#define BATTERY_STATUS_' + name + '\\s+' + batteryCodes[name] + '\\b'));
  }
  // Accent auto (0) defaults to green in dark, dark green in light, in ui.c.
  assert.match(ui, /default:\s*return light \? GColorDarkGreen : GColorGreen;/);
  // Workout type labels match the plugin id order.
  const workoutsC = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'c', 'workouts.c'), 'utf8');
  const namesBlock = workoutsC.match(/WORKOUT_NAMES\[\] = \{([^}]*)\}/)[1];
  assert.deepStrictEqual(namesBlock.split(',').map((s) => s.trim()).filter(Boolean),
    ['""', '"Walk"', '"Run"', '"Bike"', '"Swim"', '"Hike"', '"Weights"', '"Yoga"', '"Workout"']);
});



test('pkjs: high contrast rides in Flags bit 16', () => {
  const bare = harness();
  bare.start().data({ status: { shortText: { text: 'ok' } } });
  assert.strictEqual(bare.lastSent().Flags & 16, 0);

  const on = harness();
  on.store.set(SETTINGS_KEY, JSON.stringify(settings({ highContrast: true })));
  on.start().data({ status: { shortText: { text: 'ok' } } });
  assert.strictEqual(on.lastSent().Flags & 16, 16);
  assert.strictEqual(on.lastSent().Flags, 15 | 16);
});
