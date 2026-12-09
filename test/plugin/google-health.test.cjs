const test = require('node:test');
const assert = require('node:assert');

const health = require('../../src/plugin/index.js');
const stepsFixture = require('../fixtures/steps.json');
const zoneFixture = require('../fixtures/active-zone-minutes.json');
const sleepFixture = require('../fixtures/sleep.json');
const heartRateFixture = require('../fixtures/heart-rate.json');
const restingFixture = require('../fixtures/resting-heart-rate.json');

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

test('steps: the daily rollup count parses from an int64 string', () => {
  assert.strictEqual(health.parseSteps(stepsFixture), 8234);
});

test('steps: an empty or missing rollup is no reading', () => {
  assert.strictEqual(health.parseSteps({ rollupDataPoints: [] }), null);
  assert.strictEqual(health.parseSteps({}), null);
  assert.strictEqual(health.parseSteps(null), null);
  assert.strictEqual(health.parseSteps({ rollupDataPoints: [{ civilEndTime: {} }] }), null);
});

test('steps: an int64 beyond the safe integer range is no reading', () => {
  const huge = { rollupDataPoints: [{ steps: { countSum: '9007199254740993' } }] };
  assert.strictEqual(health.parseSteps(huge), null);
});

test('active zone minutes: the three zones add up', () => {
  assert.strictEqual(health.parseActiveZoneMinutes(zoneFixture), 42);
});

test('active zone minutes: missing zones count as zero', () => {
  const partial = { rollupDataPoints: [{ activeZoneMinutes: { sumInCardioHeartZone: '10' } }] };
  assert.strictEqual(health.parseActiveZoneMinutes(partial), 10);
});

test('active zone minutes: no zones at all is no reading', () => {
  assert.strictEqual(health.parseActiveZoneMinutes({ rollupDataPoints: [{}] }), null);
  assert.strictEqual(health.parseActiveZoneMinutes({ rollupDataPoints: [] }), null);
});

test('sleep: the most recent sleep gives minutes asleep and a rounded efficiency', () => {
  assert.deepStrictEqual(health.parseSleep(sleepFixture), { minutes: 412, efficiency: 91 });
});

test('sleep: without minutesInSleepPeriod the minutes still parse and efficiency is omitted', () => {
  const body = { dataPoints: [{ sleep: { summary: { minutesAsleep: '400' } } }] };
  assert.deepStrictEqual(health.parseSleep(body), { minutes: 400, efficiency: null });
});

test('sleep: efficiency is clamped to a percentage', () => {
  const body = {
    dataPoints: [{
      sleep: { interval: { startTime: '2026-12-07T23:00:00Z' }, summary: { minutesAsleep: '500', minutesInSleepPeriod: '400' } },
    }],
  };
  assert.deepStrictEqual(health.parseSleep(body), { minutes: 500, efficiency: 100 });
});

test('sleep: a zero or negative sleep period gives no efficiency', () => {
  const zero = { dataPoints: [{ sleep: { summary: { minutesAsleep: '400', minutesInSleepPeriod: '0' } } }] };
  const negative = { dataPoints: [{ sleep: { summary: { minutesAsleep: '400', minutesInSleepPeriod: '-10' } } }] };
  assert.deepStrictEqual(health.parseSleep(zero), { minutes: 400, efficiency: null });
  assert.deepStrictEqual(health.parseSleep(negative), { minutes: 400, efficiency: null });
});

test('sleep: the latest sleep wins even when the list is oldest first', () => {
  const body = {
    dataPoints: [
      { sleep: { interval: { startTime: '2026-12-06T23:00:00Z', endTime: '2026-12-07T07:00:00Z' }, summary: { minutesAsleep: '400' } } },
      { sleep: { interval: { startTime: '2026-12-07T23:00:00Z', endTime: '2026-12-08T07:00:00Z' }, summary: { minutesAsleep: '450' } } },
    ],
  };
  assert.deepStrictEqual(health.parseSleep(body), { minutes: 450, efficiency: null });
});

test('sleep: a later nap does not displace the night before it', () => {
  const body = {
    dataPoints: [
      { sleep: { interval: { startTime: '2026-12-07T23:00:00Z', endTime: '2026-12-08T07:00:00Z' }, summary: { minutesAsleep: '450' } } },
      { sleep: { interval: { startTime: '2026-12-08T13:00:00Z', endTime: '2026-12-08T13:30:00Z' }, summary: { minutesAsleep: '25' } } },
    ],
  };
  assert.deepStrictEqual(health.parseSleep(body), { minutes: 25, efficiency: null });
});

test('sleep: no reconciled sleep is no reading', () => {
  assert.deepStrictEqual(health.parseSleep({ dataPoints: [] }), { minutes: null, efficiency: null });
  assert.deepStrictEqual(health.parseSleep(null), { minutes: null, efficiency: null });
});

test('heart rate: the latest sample parses', () => {
  assert.strictEqual(health.parseLatestHeartRate(heartRateFixture), 68);
});

test('heart rate: an empty result is null, never zero', () => {
  assert.strictEqual(health.parseLatestHeartRate({ dataPoints: [] }), null);
  assert.strictEqual(health.parseLatestHeartRate({}), null);
  const bad = { dataPoints: [{ heartRate: { beatsPerMinute: 'n/a' } }] };
  assert.strictEqual(health.parseLatestHeartRate(bad), null);
});

test('heart rate: the latest sample wins even when the list is oldest first', () => {
  const body = {
    dataPoints: [
      { heartRate: { sampleTime: { physicalTime: '2026-12-07T10:00:00Z' }, beatsPerMinute: '61' } },
      { heartRate: { sampleTime: { physicalTime: '2026-12-08T10:00:00Z' }, beatsPerMinute: '72' } },
    ],
  };
  assert.strictEqual(health.parseLatestHeartRate(body), 72);
});

test('resting heart rate: the most recent date wins', () => {
  assert.strictEqual(health.parseRestingHeartRate(restingFixture), 57);
  assert.strictEqual(health.parseRestingHeartRate({ dataPoints: [] }), null);
});

test('shouldRefresh: a token within 60 seconds of expiry is refreshed', () => {
  const now = 1000000;
  assert.strictEqual(health.shouldRefresh(now + 60000, now), true);
  assert.strictEqual(health.shouldRefresh(now + 30000, now), true);
  assert.strictEqual(health.shouldRefresh(now - 1, now), true);
});

test('shouldRefresh: a token well before expiry is kept', () => {
  const now = 1000000;
  assert.strictEqual(health.shouldRefresh(now + 60001, now), false);
  assert.strictEqual(health.shouldRefresh(now + 3600000, now), false);
});

test('shouldRefresh: without an expiry the token is refreshed', () => {
  assert.strictEqual(health.shouldRefresh(null, 1000000), true);
  assert.strictEqual(health.shouldRefresh(0, 1000000), true);
  assert.strictEqual(health.shouldRefresh(undefined, 1000000), true);
});

test('cache: a fresh entry is returned', () => {
  global.localStorage = fakeStorage();
  try {
    const now = 10000000;
    const value = { values: { steps: 1 }, updatedAtMs: now };
    health.cacheWrite('gh.summary:2026-12-08', value, now);
    assert.deepStrictEqual(health.getCached('gh.summary:2026-12-08', now + 300000 - 1, false), value);
  } finally {
    delete global.localStorage;
  }
});

test('cache: an expired or missing entry is null', () => {
  global.localStorage = fakeStorage();
  try {
    const now = 10000000;
    health.cacheWrite('gh.summary:2026-12-08', { values: { steps: 1 }, updatedAtMs: now }, now);
    assert.strictEqual(health.getCached('gh.summary:2026-12-08', now + 300001, false), null);
    assert.strictEqual(health.getCached('gh.summary:2026-12-09', now, false), null);
  } finally {
    delete global.localStorage;
  }
});

test('cache: a forced fetch ignores a fresh entry', () => {
  global.localStorage = fakeStorage();
  try {
    const now = 10000000;
    health.cacheWrite('gh.summary:2026-12-08', { values: { steps: 1 }, updatedAtMs: now }, now);
    assert.strictEqual(health.getCached('gh.summary:2026-12-08', now, true), null);
  } finally {
    delete global.localStorage;
  }
});

test('errors: HTTP status maps to the plugin error code', () => {
  assert.strictEqual(health.errorCodeFor(401), 'AUTH_REQUIRED');
  assert.strictEqual(health.errorCodeFor(403), 'AUTH_REQUIRED');
  assert.strictEqual(health.errorCodeFor(429), 'RATE_LIMITED');
  assert.strictEqual(health.errorCodeFor(500), 'UNKNOWN');
  assert.strictEqual(health.errorCodeFor(0), 'OFFLINE');
});

test('properties: every metric uses the contract unit and a short text', () => {
  const values = {
    steps: 8234,
    activeZoneMinutes: 42,
    sleepMinutes: 412,
    sleepEfficiency: 91,
    latestHeartRate: 68,
    restingHeartRate: 57,
  };
  const properties = health.buildProperties(values, 10000, 'ok', Date.UTC(2026, 11, 8, 14, 32));

  assert.deepStrictEqual(properties.steps.numericValue, { value: 8234, unit: 'steps' });
  assert.strictEqual(properties.steps.shortText.text, '8,234');
  assert.deepStrictEqual(properties.step_goal.numericValue, { value: 10000, unit: 'steps' });
  assert.deepStrictEqual(properties.active_zone_minutes.numericValue, { value: 42, unit: 'minutes' });
  assert.deepStrictEqual(properties.sleep_minutes.numericValue, { value: 412, unit: 'minutes' });
  assert.strictEqual(properties.sleep_minutes.shortText.text, '6h 52m');
  assert.deepStrictEqual(properties.sleep_efficiency.numericValue,
    { value: 91, unit: 'percent', min: 0, max: 100 });
  assert.deepStrictEqual(properties.latest_heart_rate.numericValue, { value: 68, unit: 'bpm' });
  assert.deepStrictEqual(properties.resting_heart_rate.numericValue, { value: 57, unit: 'bpm' });
  assert.deepStrictEqual(properties.updated_at.timestamp, { value: Date.UTC(2026, 11, 8, 14, 32) / 1000 });
  assert.deepStrictEqual(properties.status, { shortText: { text: 'ok' } });
});

test('properties: a missing heart rate is omitted, not zero', () => {
  const values = {
    steps: 0,
    activeZoneMinutes: null,
    sleepMinutes: null,
    sleepEfficiency: null,
    latestHeartRate: null,
    restingHeartRate: null,
  };
  const properties = health.buildProperties(values, 10000, 'stale', Date.now());

  assert.strictEqual(properties.latest_heart_rate, undefined);
  assert.strictEqual(properties.resting_heart_rate, undefined);
  assert.strictEqual(properties.active_zone_minutes, undefined);
  assert.strictEqual(properties.sleep_efficiency, undefined);
  assert.strictEqual(properties.steps.numericValue.value, 0);
  assert.deepStrictEqual(properties.status, { shortText: { text: 'stale' } });
});

test('cache key: prefixed with the data type and changes at local midnight', () => {
  const late = new Date(2026, 11, 8, 23, 59, 0).getTime();
  const early = new Date(2026, 11, 9, 0, 1, 0).getTime();
  assert.ok(health.cacheKey(late).indexOf('gh.summary:') === 0);
  assert.notStrictEqual(health.cacheKey(late), health.cacheKey(early));
});

test('envelope: one current instance under the app UUID', () => {
  const properties = health.buildProperties(
    { steps: 1, activeZoneMinutes: null, sleepMinutes: null, sleepEfficiency: null, latestHeartRate: null, restingHeartRate: null },
    10000, 'ok', Date.now());
  const envelope = health.envelope(properties);
  assert.strictEqual(envelope.pluginUuid, '35824d8f-34cc-4aec-baba-dbda9c043abc');
  const before = Date.now();
  const envelope2 = health.envelope(properties);
  assert.ok(envelope2.validUntilMs >= before + 299000);
  assert.ok(envelope2.validUntilMs <= Date.now() + 300000);
  assert.strictEqual(envelope.instances.length, 1);
  assert.strictEqual(envelope.instances[0].instanceId, 'current');
  assert.strictEqual(envelope.instances[0].properties, properties);
});

test('heart rate: the source is the device behind the latest sample', () => {
  const body = {
    dataPoints: [
      {
        dataSource: { device: { displayName: 'Fitbit Air' } },
        heartRate: { sampleTime: { physicalTime: '2026-12-08T14:31:00Z' }, beatsPerMinute: '82' },
      },
      {
        dataSource: { device: { displayName: 'Older Band' } },
        heartRate: { sampleTime: { physicalTime: '2026-12-08T14:26:00Z' }, beatsPerMinute: '78' },
      },
    ],
  };
  assert.strictEqual(health.parseHeartSource(body), 'Fitbit Air');
  assert.strictEqual(health.parseHeartSource({ dataPoints: [] }), '');
  assert.strictEqual(health.parseHeartSource({ dataPoints: [{ heartRate: {} }] }), '');
});

test('resting heart rate: the source follows the most recent date', () => {
  const body = {
    dataPoints: [
      {
        dataSource: { device: { displayName: 'Fitbit Air' } },
        dailyRestingHeartRate: { date: { year: 2026, month: 12, day: 8 }, beatsPerMinute: '65' },
      },
      {
        dataSource: { platform: 'HEALTH_KIT' },
        dailyRestingHeartRate: { date: { year: 2026, month: 12, day: 7 }, beatsPerMinute: '63' },
      },
    ],
  };
  assert.strictEqual(health.parseRestingSource(body), 'Fitbit Air');
  assert.strictEqual(health.parseRestingSource({}), '');
});

test('query filters use snake_case data type names', () => {
  const now = Date.now();
  assert.match(decodeURIComponent(health.heartRateQuery(now)), /heart_rate\.sample_time\.physical_time/);
  assert.match(decodeURIComponent(health.restingHeartRateQuery(now)), /daily_resting_heart_rate\.date/);
  assert.doesNotMatch(decodeURIComponent(health.heartRateQuery(now)), /heart-rate\./);
});
