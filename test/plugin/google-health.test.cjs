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

test('active zone minutes: the split keeps each intensity, not the weighted total', () => {
  assert.deepStrictEqual(health.parseActiveZoneParts(zoneFixture), {
    total: 42, fatBurn: 18, cardio: 16, peak: 8, found: true,
  });
  const partial = { rollupDataPoints: [{ activeZoneMinutes: { sumInCardioHeartZone: '10' } }] };
  assert.deepStrictEqual(health.parseActiveZoneParts(partial), {
    total: 10, fatBurn: 0, cardio: 10, peak: 0, found: true,
  });
  assert.strictEqual(health.parseActiveZoneParts({ rollupDataPoints: [{}] }), null);
});

test('active zone minutes: no zones at all is no reading', () => {
  assert.strictEqual(health.parseActiveZoneParts({ rollupDataPoints: [{}] }), null);
  assert.strictEqual(health.parseActiveZoneParts({ rollupDataPoints: [] }), null);
});

test('sleep: without a main sleep flag the longest period gives the reading', () => {
  // The fixture carries no metadata.mainSleep, so the longer period night wins even though it
  // is the older one. Real reconciled data always marks the main sleep.
  assert.deepStrictEqual(health.parseSleep(sleepFixture), {
    minutes: 401,
    efficiency: 86,
    stages: { deep: 80, light: 190, rem: 99, awake: 65 },
    minutesAwake: 65,
  });
});

test('sleep: without minutesInSleepPeriod the minutes still parse and efficiency is omitted', () => {
  const body = { dataPoints: [{ sleep: { summary: { minutesAsleep: '400' } } }] };
  assert.deepStrictEqual(health.parseSleep(body), {
    minutes: 400,
    efficiency: null,
    stages: { deep: null, light: null, rem: null, awake: null },
    minutesAwake: null,
  });
});

test('sleep: efficiency is clamped to a percentage', () => {
  const body = {
    dataPoints: [{
      sleep: { interval: { startTime: '2026-12-07T23:00:00Z' }, summary: { minutesAsleep: '500', minutesInSleepPeriod: '400' } },
    }],
  };
  assert.deepStrictEqual(health.parseSleep(body), {
    minutes: 500,
    efficiency: 100,
    stages: { deep: null, light: null, rem: null, awake: null },
    minutesAwake: null,
  });
});

test('sleep: a zero or negative sleep period gives no efficiency', () => {
  const zero = { dataPoints: [{ sleep: { summary: { minutesAsleep: '400', minutesInSleepPeriod: '0' } } }] };
  const negative = { dataPoints: [{ sleep: { summary: { minutesAsleep: '400', minutesInSleepPeriod: '-10' } } }] };
  for (const body of [zero, negative]) {
    assert.deepStrictEqual(health.parseSleep(body), {
      minutes: 400,
      efficiency: null,
      stages: { deep: null, light: null, rem: null, awake: null },
      minutesAwake: null,
    });
  }
});

test('sleep: the longest session wins, whatever the list order', () => {
  // The older night is the longer one, so "latest wins" and "longest wins" disagree here.
  const body = {
    dataPoints: [
      { sleep: { interval: { startTime: '2026-12-06T23:00:00Z', endTime: '2026-12-07T07:00:00Z' }, summary: { minutesAsleep: '450' } } },
      { sleep: { interval: { startTime: '2026-12-07T23:00:00Z', endTime: '2026-12-08T06:00:00Z' }, summary: { minutesAsleep: '400' } } },
    ],
  };
  assert.deepStrictEqual(health.parseSleep(body), {
    minutes: 450,
    efficiency: null,
    stages: { deep: null, light: null, rem: null, awake: null },
    minutesAwake: null,
  });
});

test('sleep: a later nap does not displace the night before it', () => {
  const body = {
    dataPoints: [
      { sleep: { metadata: { mainSleep: true }, interval: { startTime: '2026-12-07T23:00:00Z', endTime: '2026-12-08T07:00:00Z' }, summary: { minutesAsleep: '450' } } },
      { sleep: { interval: { startTime: '2026-12-08T13:00:00Z', endTime: '2026-12-08T13:30:00Z' }, summary: { minutesAsleep: '25' } } },
    ],
  };
  assert.deepStrictEqual(health.parseSleep(body), {
    minutes: 450,
    efficiency: null,
    stages: { deep: null, light: null, rem: null, awake: null },
    minutesAwake: null,
  });
});

test('sleep: a nap never wins, even when it is the longer session', () => {
  const body = {
    dataPoints: [
      { sleep: { metadata: { mainSleep: true }, interval: { endTime: '2026-12-08T07:00:00Z' }, summary: { minutesAsleep: '410', minutesInSleepPeriod: '470' } } },
      { sleep: { interval: { endTime: '2026-12-08T15:00:00Z' }, summary: { minutesAsleep: '95', minutesInSleepPeriod: '700' } } },
    ],
  };
  assert.deepStrictEqual(health.parseSleep(body), {
    minutes: 410,
    efficiency: 87,
    stages: { deep: null, light: null, rem: null, awake: null },
    minutesAwake: null,
  });
});

test('sleep: without a main sleep the longest session wins, not the latest', () => {
  const body = {
    dataPoints: [
      { sleep: { interval: { endTime: '2026-12-08T07:00:00Z' }, summary: { minutesAsleep: '450', minutesInSleepPeriod: '500' } } },
      { sleep: { interval: { endTime: '2026-12-08T14:00:00Z' }, summary: { minutesAsleep: '30' } } },
    ],
  };
  assert.deepStrictEqual(health.parseSleep(body), {
    minutes: 450,
    efficiency: 90,
    stages: { deep: null, light: null, rem: null, awake: null },
    minutesAwake: null,
  });
});

test('sleep: no reconciled sleep is no reading', () => {
  const empty = {
    minutes: null,
    efficiency: null,
    stages: { deep: null, light: null, rem: null, awake: null },
    minutesAwake: null,
  };
  assert.deepStrictEqual(health.parseSleep({ dataPoints: [] }), empty);
  assert.deepStrictEqual(health.parseSleep(null), empty);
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

test('heart rate: junk times, a zero or a negative bpm, or an implausible year never wins', () => {
  const body = {
    dataPoints: [
      { heartRate: { sampleTime: { physicalTime: '2026-12-08T10:00:00Z' }, beatsPerMinute: '61' } },
      // Sorts after the good time as a string, which is what made it win before.
      { heartRate: { sampleTime: { physicalTime: 'zzz' }, beatsPerMinute: '150' } },
      { heartRate: { sampleTime: { physicalTime: '2026-12-08T11:00:00Z' }, beatsPerMinute: '0' } },
      { heartRate: { sampleTime: { physicalTime: '2026-12-08T12:00:00Z' }, beatsPerMinute: '-4' } },
      { heartRate: { sampleTime: { physicalTime: '1999-12-08T10:00:00Z' }, beatsPerMinute: '140' } },
      { heartRate: { sampleTime: { physicalTime: '9999-12-31T00:00:00Z' }, beatsPerMinute: '160' } },
    ],
  };
  assert.strictEqual(health.parseLatestHeartRate(body), 61);
  assert.strictEqual(health.parseHeartSource(body), '');
});

test('resting heart rate: an implausible date or bpm never wins', () => {
  const point = (year, month, day, bpm, device) => ({
    dataSource: { device: { displayName: device } },
    dailyRestingHeartRate: { date: { year, month, day }, beatsPerMinute: String(bpm) },
  });
  const body = {
    dataPoints: [
      point(2026, 12, 7, 57, 'Fitbit Air'),
      point(2026, 13, 7, 80, 'Bad Month'),
      point(2026, 2, 31, 81, 'Bad Day'),
      point(1999, 12, 8, 82, 'Too Old'),
      point(2999, 1, 1, 83, 'Too New'),
      point(2026, 12, 8, 0, 'Zero'),
      point(2026, 12, 8, -3, 'Negative'),
    ],
  };
  assert.strictEqual(health.parseRestingHeartRate(body), 57);
  assert.strictEqual(health.parseRestingSource(body), 'Fitbit Air');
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
    assert.deepStrictEqual(health.getCached('gh.summary:2026-12-08', now + 300000 - 1, false),
      { value: value, stale: false });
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
  // A 403 is a refused metric, not a revoked grant.
  assert.strictEqual(health.errorCodeFor(403), 'UNKNOWN');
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

test('sleep stages: absent stages are null and minutesAwake falls back to AWAKE', () => {
  const absent = { dataPoints: [{ sleep: { summary: { minutesAsleep: '400' } } }] };
  assert.deepStrictEqual(health.parseSleep(absent).stages,
    { deep: null, light: null, rem: null, awake: null });

  const fallback = {
    dataPoints: [{
      sleep: {
        summary: {
          minutesAsleep: '400',
          stagesSummary: [{ type: 'AWAKE', minutes: '40' }],
        },
      },
    }],
  };
  assert.strictEqual(health.parseSleep(fallback).minutesAwake, 40);
  assert.strictEqual(health.parseSleep(fallback).stages.light, null);
});

test('sleep stages: stages come from the chosen session, not the newest one', () => {
  const body = {
    dataPoints: [
      {
        sleep: {
          interval: { endTime: '2026-12-07T07:00:00Z' },
          summary: {
            minutesAsleep: '450',
            minutesInSleepPeriod: '470',
            stagesSummary: [
              { type: 'LIGHT', minutes: '200' },
              { type: 'DEEP', minutes: '90' },
              { type: 'REM', minutes: '100' },
              { type: 'AWAKE', minutes: '30' },
            ],
          },
        },
      },
      {
        sleep: {
          interval: { endTime: '2026-12-08T07:00:00Z' },
          summary: {
            minutesAsleep: '400',
            minutesInSleepPeriod: '410',
            stagesSummary: [{ type: 'LIGHT', minutes: '999', count: 1 }],
          },
        },
      },
    ],
  };
  assert.deepStrictEqual(health.parseSleep(body).stages,
    { deep: 90, light: 200, rem: 100, awake: 30 });
});

test('spo2: the daily average is tenths of a percent, rounded once', () => {
  const body = { dataPoints: [{ dailyOxygenSaturation: { averagePercentage: 95.4 } }] };
  assert.strictEqual(health.parseDailySpo2(body), 954);

  const half = { dataPoints: [{ dailyOxygenSaturation: { averagePercentage: 95.46 } }] };
  assert.strictEqual(health.parseDailySpo2(half), 955);

  const typed = { dataPoints: [{ dailyOxygenSaturation: { averagePercentage: '95.5' } }] };
  assert.strictEqual(health.parseDailySpo2(typed), 955);
});

test('spo2: an empty result is null, never zero', () => {
  assert.strictEqual(health.parseDailySpo2({ dataPoints: [] }), null);
  assert.strictEqual(health.parseDailySpo2({}), null);
  assert.strictEqual(health.parseDailySpo2(null), null);
  assert.strictEqual(health.parseDailySpo2({ dataPoints: [{ dailyOxygenSaturation: {} }] }), null);
});

test('skin temperature: nightly and baseline are tenths of a degree and the delta keeps its sign', () => {
  const body = {
    dataPoints: [{
      dailySleepTemperatureDerivations: {
        nightlyTemperatureCelsius: 32.44,
        baselineTemperatureCelsius: 31.59,
      },
    }],
  };
  assert.deepStrictEqual(health.parseSleepTemperature(body),
    { nightly: 324, baseline: 316, delta: 8 });

  const colder = {
    dataPoints: [{
      dailySleepTemperatureDerivations: {
        nightlyTemperatureCelsius: 31.3,
        baselineTemperatureCelsius: 31.6,
      },
    }],
  };
  assert.deepStrictEqual(health.parseSleepTemperature(colder),
    { nightly: 313, baseline: 316, delta: -3 });
});

test('skin temperature: an empty result is null, never zero', () => {
  const empty = { nightly: null, baseline: null, delta: null };
  assert.deepStrictEqual(health.parseSleepTemperature({ dataPoints: [] }), empty);
  assert.deepStrictEqual(health.parseSleepTemperature({}), empty);
  assert.deepStrictEqual(health.parseSleepTemperature(null), empty);
});

test('properties: sleep stages, spo2 and skin temperature use the contract units and text', () => {
  const values = {
    steps: 8234,
    activeZoneMinutes: 42,
    sleepMinutes: 412,
    sleepEfficiency: 91,
    sleepLight: 196,
    sleepDeep: 88,
    sleepRem: 104,
    sleepAwake: 40,
    latestHeartRate: 68,
    restingHeartRate: 57,
    spo2: 955,
    skinTemp: 324,
    skinTempDelta: 8,
  };
  const properties = health.buildProperties(values, 10000, 'ok', Date.UTC(2026, 11, 8, 14, 32));

  assert.deepStrictEqual(properties.sleep_light.numericValue, { value: 196, unit: 'minutes' });
  assert.strictEqual(properties.sleep_light.shortText.text, '196m');
  assert.deepStrictEqual(properties.sleep_deep.numericValue, { value: 88, unit: 'minutes' });
  assert.deepStrictEqual(properties.sleep_rem.numericValue, { value: 104, unit: 'minutes' });
  assert.deepStrictEqual(properties.sleep_awake.numericValue, { value: 40, unit: 'minutes' });

  assert.deepStrictEqual(properties.spo2.numericValue, { value: 95.5, unit: 'percent', min: 0, max: 100 });
  assert.strictEqual(properties.spo2.shortText.text, '95.5%');
  assert.deepStrictEqual(properties.skin_temp.numericValue, { value: 32.4, unit: 'celsius' });
  assert.strictEqual(properties.skin_temp.shortText.text, '32.4°C');
  assert.deepStrictEqual(properties.skin_temp_delta.numericValue, { value: 0.8, unit: 'celsius' });
  assert.strictEqual(properties.skin_temp_delta.shortText.text, '+0.8°');
});

test('properties: a negative skin temperature delta keeps its sign and missing values are omitted', () => {
  const values = {
    steps: 0,
    activeZoneMinutes: null,
    sleepMinutes: null,
    sleepEfficiency: null,
    sleepLight: null,
    sleepDeep: null,
    sleepRem: null,
    sleepAwake: null,
    latestHeartRate: null,
    restingHeartRate: null,
    spo2: null,
    skinTemp: 313,
    skinTempDelta: -3,
  };
  const properties = health.buildProperties(values, 10000, 'stale', Date.now());

  assert.strictEqual(properties.skin_temp_delta.shortText.text, '-0.3°');
  assert.deepStrictEqual(properties.skin_temp_delta.numericValue, { value: -0.3, unit: 'celsius' });
  for (const name of ['sleep_light', 'sleep_deep', 'sleep_rem', 'sleep_awake', 'spo2']) {
    assert.strictEqual(properties[name], undefined);
  }
});

test('spO2 and skin temperature queries use snake_case data type filters', () => {
  const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
  const spo2 = decodeURIComponent(health.spo2Query(now));
  assert.match(spo2, /\/dataTypes\/daily-oxygen-saturation\/dataPoints\?/);
  assert.match(spo2, /daily_oxygen_saturation\.date >= "2026-12-02"/);
  assert.match(spo2, /pageSize=1/);

  const temp = decodeURIComponent(health.sleepTemperatureQuery(now));
  assert.match(temp, /\/dataTypes\/daily-sleep-temperature-derivations\/dataPoints\?/);
  assert.match(temp, /daily_sleep_temperature_derivations\.date >= "2026-12-02"/);
  assert.match(temp, /pageSize=1/);
});

test('distance: millimetres become whole metres, and empty is null', () => {
  const body = { rollupDataPoints: [{ distance: { millimetersSum: '5234600' } }] };
  assert.strictEqual(health.parseDistanceMetres(body), 5235);
  assert.strictEqual(health.parseDistanceMetres({ rollupDataPoints: [{}] }), null);
  assert.strictEqual(health.parseDistanceMetres({ rollupDataPoints: [] }), null);
  assert.strictEqual(health.parseDistanceMetres(null), null);
});

test('floors: the daily rollup count parses and empty stays null', () => {
  const body = { rollupDataPoints: [{ floors: { countSum: '12' } }] };
  assert.strictEqual(health.parseFloors(body), 12);
  assert.strictEqual(health.parseFloors({ rollupDataPoints: [{}] }), null);
  assert.strictEqual(health.parseFloors({}), null);
});

test('active minutes: every activity level adds up, missing levels count as none', () => {
  const body = {
    rollupDataPoints: [{
      activeMinutes: {
        activeMinutesRollupByActivityLevel: [
          { activityLevel: 'LIGHT', activeMinutesSum: '20' },
          { activityLevel: 'MODERATE', activeMinutesSum: '15' },
          { activityLevel: 'VIGOROUS', activeMinutesSum: '7' },
        ],
      },
    }],
  };
  assert.strictEqual(health.parseActiveMinutes(body), 42);

  const partial = {
    rollupDataPoints: [{
      activeMinutes: { activeMinutesRollupByActivityLevel: [{ activeMinutesSum: '9' }] },
    }],
  };
  assert.strictEqual(health.parseActiveMinutes(partial), 9);
  assert.strictEqual(health.parseActiveMinutes({ rollupDataPoints: [{}] }), null);
  assert.strictEqual(health.parseActiveMinutes({ rollupDataPoints: [{ activeMinutes: {} }] }), null);
});

test('calories: the rounded kcal sum parses and empty is null', () => {
  const body = { rollupDataPoints: [{ totalCalories: { kcalSum: 512.6 } }] };
  assert.strictEqual(health.parseCalories(body), 513);
  assert.strictEqual(health.parseCalories({ rollupDataPoints: [{ totalCalories: {} }] }), null);
  assert.strictEqual(health.parseCalories({ rollupDataPoints: [] }), null);
});

test('respiratory rate: full sleep stats win, light sleep is the fallback', () => {
  const full = {
    dataPoints: [{
      respiratoryRateSleepSummary: {
        fullSleepStats: { breathsPerMinute: 14.54 },
        lightSleepStats: { breathsPerMinute: 15.9 },
      },
    }],
  };
  assert.strictEqual(health.parseRespiratoryRate(full), 145);

  const light = {
    dataPoints: [{
      respiratoryRateSleepSummary: { lightSleepStats: { breathsPerMinute: 13.7 } },
    }],
  };
  assert.strictEqual(health.parseRespiratoryRate(light), 137);

  assert.strictEqual(health.parseRespiratoryRate({ dataPoints: [] }), null);
  assert.strictEqual(health.parseRespiratoryRate({}), null);
});

test('hrv: the daily average parses as whole milliseconds', () => {
  const body = {
    dataPoints: [{ dailyHeartRateVariability: { averageHeartRateVariabilityMilliseconds: 41.6 } }],
  };
  assert.strictEqual(health.parseHrv(body), 42);
  assert.strictEqual(health.parseHrv({ dataPoints: [{ dailyHeartRateVariability: {} }] }), null);
  assert.strictEqual(health.parseHrv({ dataPoints: [] }), null);
});

test('weight: grams parse from an int64 string or a number', () => {
  assert.strictEqual(health.parseWeightGrams({ dataPoints: [{ weight: { weightGrams: '72400' } }] }), 72400);
  assert.strictEqual(health.parseWeightGrams({ dataPoints: [{ weight: { weightGrams: 68000 } }] }), 68000);
  assert.strictEqual(health.parseWeightGrams({ dataPoints: [{}] }), null);
  assert.strictEqual(health.parseWeightGrams({ dataPoints: [] }), null);
});

test('vo2 max: the value parses as tenths and empty is null', () => {
  const body = { dataPoints: [{ vo2Max: { vo2Max: 44.26 } }] };
  assert.strictEqual(health.parseVo2Max(body), 443);
  assert.strictEqual(health.parseVo2Max({ dataPoints: [{ vo2Max: {} }] }), null);
  assert.strictEqual(health.parseVo2Max({ dataPoints: [] }), null);
});

test('availability: only metrics with a real reading are detected', () => {
  const values = {
    distanceM: 5235,
    floors: null,
    activeMinutes: 42,
    calories: 512,
    activeZoneMinutes: 42,
    sleepLight: 196,
    sleepDeep: null,
    sleepRem: null,
    sleepAwake: 40,
    respiratoryRate: null,
    spo2: 955,
    skinTemp: 324,
    restingHeartRate: 57,
    hrv: null,
    weightG: 72400,
    vo2Max: null,
  };
  assert.deepStrictEqual(health.detectMetrics(values), {
    distance: true,
    floors: false,
    active_minutes: true,
    calories: true,
    active_zone_minutes: true,
    sleep_stages: true,
    sleep_awake: true,
    respiratory_rate: false,
    spo2: true,
    skin_temp: true,
    resting_heart_rate: true,
    hrv: false,
    weight: true,
    vo2_max: false,
    active_hours: false,
    exercise_days: false,
  });

  const none = health.detectMetrics({});
  for (const key of health.METRIC_KEYS) assert.strictEqual(none[key], false);
});

test('availability: awake minutes alone do not enable the sleep stages bar', () => {
  const classic = health.detectMetrics({
    sleepLight: null, sleepDeep: null, sleepRem: null, sleepAwake: 40,
  });
  assert.strictEqual(classic.sleep_stages, false);
  assert.strictEqual(classic.sleep_awake, true);

  for (const stage of ['sleepLight', 'sleepDeep', 'sleepRem']) {
    const values = { sleepLight: null, sleepDeep: null, sleepRem: null, sleepAwake: null };
    values[stage] = 30;
    assert.strictEqual(health.detectMetrics(values).sleep_stages, true, stage);
  }
});

test('properties: the newer metrics use their contract units and text', () => {
  const values = {
    steps: 8234,
    step_goal: 10000,
    activeZoneMinutes: 42,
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
    spo2: 955,
    skinTemp: 324,
    skinTempDelta: 8,
    hrv: 42,
    weightG: 72400,
    vo2Max: 443,
  };
  const properties = health.buildProperties(values, 10000, 'ok', Date.UTC(2026, 11, 8, 14, 32));

  assert.deepStrictEqual(properties.distance.numericValue, { value: 5.235, unit: 'kilometers' });
  assert.strictEqual(properties.distance.shortText.text, '5.2km');
  assert.deepStrictEqual(properties.floors.numericValue, { value: 12, unit: 'floors' });
  assert.deepStrictEqual(properties.active_minutes.numericValue, { value: 45, unit: 'minutes' });
  assert.deepStrictEqual(properties.calories.numericValue, { value: 512, unit: 'kilocalories' });
  assert.deepStrictEqual(properties.respiratory_rate.numericValue,
    { value: 14.5, unit: 'breaths_per_minute' });
  assert.deepStrictEqual(properties.hrv.numericValue, { value: 42, unit: 'milliseconds' });
  assert.strictEqual(properties.weight.shortText.text, '72.4kg');
  assert.deepStrictEqual(properties.vo2_max.numericValue, { value: 44.3, unit: 'ml/kg/min' });
});

test('properties: newer metrics with no reading are omitted, not zero', () => {
  const properties = health.buildProperties(
    { steps: 0, distanceM: null, floors: null, activeMinutes: null, calories: null,
      respiratoryRate: null, hrv: null, weightG: null, vo2Max: null },
    10000, 'stale', Date.now());

  for (const name of ['distance', 'floors', 'active_minutes', 'calories',
    'respiratory_rate', 'hrv', 'weight', 'vo2_max']) {
    assert.strictEqual(properties[name], undefined, name);
  }
});

test('queries: the newer daily types use pageSize=1 and no filter where specified', () => {
  assert.match(decodeURIComponent(health.spo2Query(Date.now())),
    /daily_oxygen_saturation\.date/);
  const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
  assert.match(decodeURIComponent(health.sleepTemperatureQuery(now)),
    /daily_sleep_temperature_derivations\.date >= "2026-12-02"/);
});
test('heart series: today buckets by local hour, other days and blanks ignored', () => {
  // Local wall-clock times, so the test holds in every time zone.
  const now = new Date(2026, 11, 8, 15, 30, 0).getTime();
  const at = (day, hour, minute) => new Date(2026, 11, day, hour, minute, 0).toISOString();
  const body = {
    dataPoints: [
      { heartRate: { sampleTime: { physicalTime: at(8, 9, 0) }, beatsPerMinute: '60' } },
      { heartRate: { sampleTime: { physicalTime: at(8, 9, 30) }, beatsPerMinute: '70' } },
      { heartRate: { sampleTime: { physicalTime: at(7, 9, 0) }, beatsPerMinute: '99' } },
      { heartRate: { sampleTime: { physicalTime: at(8, 10, 0) }, beatsPerMinute: 'not a number' } },
      { heartRate: {} },
      {},
    ],
  };

  const series = health.parseHeartSeries(body, now);
  assert.strictEqual(series.length, 24);
  assert.strictEqual(series[9], 65);
  assert.strictEqual(series.filter((bpm) => bpm > 0).length, 1);
  // A missing body is a failed request, an empty list is a real all-zero day.
  assert.strictEqual(health.parseHeartSeries({}, now), null);
  assert.strictEqual(health.parseHeartSeries(null, now), null);
  assert.deepStrictEqual(health.parseHeartSeries({ dataPoints: [] }, now), new Array(24).fill(0));
});

test('heart series: the device filter applies to the line as well', () => {
  const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
  const thisMorning = new Date(2026, 11, 8, 8, 0, 0).toISOString();
  const body = {
    dataPoints: [
      { heartRate: { sampleTime: { physicalTime: thisMorning }, beatsPerMinute: '70' },
        dataSource: { device: { displayName: 'Fitbit Air' } } },
      { heartRate: { sampleTime: { physicalTime: thisMorning }, beatsPerMinute: '120' },
        dataSource: { device: { displayName: 'Watch' } } },
    ],
  };

  const filtered = health.parseHeartSeries(body, now, 'Watch');
  assert.strictEqual(filtered.filter((bpm) => bpm === 120).length, 1);
  assert.strictEqual(filtered.indexOf(70), -1);
});

test('heart series: encodes as 24 hex bytes and only ships when a reading exists', () => {
  const series = new Array(24).fill(0);
  series[4] = 72;
  assert.strictEqual(health.seriesHex(series).length, 48);
  assert.strictEqual(health.seriesHex(series).slice(8, 10), '48');

  const properties = health.buildProperties({}, 10000, 'ok', Date.now());
  assert.strictEqual(properties.heart_series, undefined);

  const withSeries = health.buildProperties({ heartSeries: series }, 10000, 'ok', Date.now());
  assert.strictEqual(withSeries.heart_series.longText.text, health.seriesHex(series));
});

test('heart series: a successful empty day still emits 24 zero hours', () => {
  const series = new Array(24).fill(0);
  const properties = health.buildProperties({ heartSeries: series }, 10000, 'ok', Date.now());
  assert.deepStrictEqual(properties.heart_series.numericValue, undefined);
  assert.deepStrictEqual(properties.heart_series.series.numericValue,
    { values: series, unit: 'bpm' });
  assert.strictEqual(properties.heart_series.longText.text, '0'.repeat(48));
  assert.strictEqual(properties.heart_series.series.numericValue.values.length, 24);
});

test('heart series: an empty successful day ships an all-zero line, not an omission', () => {
  const now = new Date(2026, 11, 8, 15, 30, 0).getTime();
  const series = health.parseHeartSeries({ dataPoints: [] }, now);
  assert.deepStrictEqual(series, new Array(24).fill(0));
  const properties = health.buildProperties({ heartSeries: series }, 10000, 'ok', now);
  assert.strictEqual(properties.heart_series.longText.text, '0'.repeat(48));
  assert.deepStrictEqual(properties.heart_series.series.numericValue.values,
    new Array(24).fill(0));
});

test('heart series: the series starts at local midnight with one-hour steps', () => {
  const series = new Array(24).fill(0);
  series[9] = 71;
  const when = new Date(2026, 11, 8, 15, 30, 0).getTime();
  const properties = health.buildProperties({ heartSeries: series }, 10000, 'ok', when);
  const startOfDay = new Date(2026, 11, 8, 0, 0, 0).getTime();

  assert.strictEqual(health.heartSeriesStart(when), Math.floor(startOfDay / 1000));
  assert.deepStrictEqual(properties.heart_series.series, {
    start: Math.floor(startOfDay / 1000),
    stepSec: 3600,
    numericValue: { values: series, unit: 'bpm' },
  });
});

test('queries: the heart series asks for today only, at max list page size', () => {
  const now = new Date(2026, 11, 8, 15, 30, 0).getTime();
  // Local midnight, whatever UTC moment that is in this time zone.
  const midnight = new Date(2026, 11, 8, 0, 0, 0).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const query = decodeURIComponent(health.heartSeriesQuery(now));
  assert.ok(query.indexOf('heart_rate.sample_time.physical_time >= "' + midnight + '"') > 0,
    'the window starts at local midnight: ' + query);
  assert.match(query, /pageSize=10000/);
});

test('heart series: pagination backfills every hour of today', async () => {
  global.localStorage = fakeStorage();
  const now = new Date(2026, 11, 8, 15, 30, 0).getTime();
  const at = (hour) => new Date(2026, 11, 8, hour, 0, 0).toISOString();
  const urls = [];
  global.fetch = async (url) => {
    const u = String(url);
    urls.push(u);
    if (u.includes('heart-rate/dataPoints') && u.includes('pageSize=10000')) {
      if (u.includes('pageToken=older')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            dataPoints: [{ heartRate: { sampleTime: { physicalTime: at(2) }, beatsPerMinute: '60' } }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          dataPoints: [{ heartRate: { sampleTime: { physicalTime: at(14) }, beatsPerMinute: '80' } }],
          nextPageToken: 'older',
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ dataPoints: [] }) };
  };
  try {
    const summary = await health.loadSummary('token', now, health.normalizeSettings({}));
    assert.strictEqual(summary.values.heartSeries[2], 60);
    assert.strictEqual(summary.values.heartSeries[14], 80);
    assert.strictEqual(urls.filter((u) => u.includes('pageSize=10000')).length, 2);
    assert.ok(urls.some((u) => u.includes('pageToken=older')));
  } finally {
    clearApi();
  }
});

test('heart series: pagination stops before the deadline and keeps pages already fetched', async () => {
  global.localStorage = fakeStorage();
  const now = new Date(2026, 11, 8, 15, 30, 0).getTime();
  const at = (hour) => new Date(2026, 11, 8, hour, 0, 0).toISOString();
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => now + skew;
  const urls = [];
  global.fetch = async (url) => {
    const u = String(url);
    urls.push(u);
    if (u.includes('heart-rate/dataPoints') && u.includes('pageSize=10000')) {
      if (u.includes('pageToken=older')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            dataPoints: [{ heartRate: { sampleTime: { physicalTime: at(2) }, beatsPerMinute: '60' } }],
          }),
        };
      }
      skew = 13000;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          dataPoints: [{ heartRate: { sampleTime: { physicalTime: at(14) }, beatsPerMinute: '80' } }],
          nextPageToken: 'older',
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ dataPoints: [] }) };
  };
  try {
    const summary = await health.loadSummary('token', now, health.normalizeSettings({}),
      undefined, now + 18000);
    assert.strictEqual(summary.values.heartSeries[14], 80);
    assert.strictEqual(urls.filter((u) => u.includes('pageSize=10000')).length, 1,
      'no second page starts when there is not enough budget for it');
  } finally {
    Date.now = realNow;
    clearApi();
  }
});

test('heart series: a later page failure keeps the earlier pages', async () => {
  global.localStorage = fakeStorage();
  const now = new Date(2026, 11, 8, 15, 30, 0).getTime();
  const at = (hour) => new Date(2026, 11, 8, hour, 0, 0).toISOString();
  const urls = [];
  global.fetch = async (url) => {
    const u = String(url);
    urls.push(u);
    if (u.includes('heart-rate/dataPoints') && u.includes('pageSize=10000')) {
      if (u.includes('pageToken=older')) {
        return { ok: false, status: 500, json: async () => null };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          dataPoints: [{ heartRate: { sampleTime: { physicalTime: at(14) }, beatsPerMinute: '80' } }],
          nextPageToken: 'older',
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ dataPoints: [] }) };
  };
  try {
    const summary = await health.loadSummary('token', now, health.normalizeSettings({}));
    assert.strictEqual(summary.values.heartSeries[14], 80);
    assert.strictEqual(urls.filter((u) => u.includes('pageSize=10000')).length, 2,
      'the failed later page stops pagination');
  } finally {
    clearApi();
  }
});

test('hourly activity: today only, one hour per 250+ steps bucket', () => {
  const now = new Date(2026, 11, 9, 15, 30, 0).getTime();
  const at = (day, hour) => new Date(2026, 11, day, hour, 0, 0).toISOString();
  const body = {
    rollupDataPoints: [
      { startTime: at(9, 10), endTime: at(9, 11), steps: { countSum: '250' } },
      { startTime: at(9, 11), endTime: at(9, 12), steps: { countSum: '249' } },
      { startTime: at(9, 12), endTime: at(9, 13), steps: { countSum: '1200' } },
      { startTime: at(8, 13), endTime: at(8, 14), steps: { countSum: '900' } },
      { startTime: 'not a time', steps: { countSum: '900' } },
      { steps: { countSum: '900' } },
    ],
  };
  assert.strictEqual(health.parseHourlySteps(body, now), 2);
});

test('hourly activity: a full day caps at 24 hours', () => {
  const now = new Date(2026, 11, 9, 23, 30, 0).getTime();
  const points = [];
  for (let hour = 0; hour < 30; hour += 1) {
    points.push({
      startTime: new Date(2026, 11, 9, hour % 24, 0, 0).toISOString(),
      steps: { countSum: '300' },
    });
  }
  assert.strictEqual(health.parseHourlySteps({ rollupDataPoints: points }, now), 24);
});

test('hourly activity: an unusable body is null, an empty result is zero', () => {
  const now = Date.now();
  assert.strictEqual(health.parseHourlySteps(null, now), null);
  assert.strictEqual(health.parseHourlySteps({}, now), null);
  assert.strictEqual(health.parseHourlySteps({ rollupDataPoints: 'none' }, now), null);
  assert.strictEqual(health.parseHourlySteps({ rollupDataPoints: [] }, now), 0);
});

test('exercise days: a Mon-first mask covers this local week only', () => {
  const now = new Date(2026, 11, 10, 12, 0, 0).getTime();
  const session = (day, hour) => ({
    exercise: {
      exerciseType: 'RUNNING',
      displayName: 'Run',
      interval: {
        startTime: new Date(2026, 11, day, hour, 0, 0).toISOString(),
        endTime: new Date(2026, 11, day, hour + 1, 0, 0).toISOString(),
      },
    },
  });
  const body = {
    dataPoints: [
      session(7, 7),
      session(9, 18),
      session(13, 9),
      session(6, 9),
      session(14, 9),
    ],
  };
  assert.deepStrictEqual(health.parseExerciseDays(body, now), { mask: 1 + 4 + 64, count: 3 });
});

test('exercise days: an unusable body is null, an empty result is zero', () => {
  const now = Date.now();
  assert.strictEqual(health.parseExerciseDays(null, now), null);
  assert.strictEqual(health.parseExerciseDays({}, now), null);
  assert.deepStrictEqual(health.parseExerciseDays({ dataPoints: [] }, now), { mask: 0, count: 0 });
});

test('exercise days: sessions without a usable interval are ignored', () => {
  const now = new Date(2026, 11, 10, 12, 0, 0).getTime();
  const body = {
    dataPoints: [
      { exercise: {} },
      { exercise: { interval: { startTime: 'nope' } } },
      {},
    ],
  };
  assert.deepStrictEqual(health.parseExerciseDays(body, now), { mask: 0, count: 0 });
});

test('forecast: three daily rollups over seven local days ending tomorrow', () => {
  const now = new Date(2026, 11, 10, 12, 0, 0);
  const plan = health.forecastQuery(now);
  assert.strictEqual(plan.length, 3);
  assert.deepStrictEqual(plan.map((step) => step[0]), ['POST', 'POST', 'POST']);
  assert.deepStrictEqual(plan.map((step) => step[1]), [
    '/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp',
    '/v4/users/me/dataTypes/active-minutes/dataPoints:dailyRollUp',
    '/v4/users/me/dataTypes/heart-rate/dataPoints:dailyRollUp',
  ]);
  const body = plan[0][2];
  assert.deepStrictEqual(body.range.start.date, { year: 2026, month: 12, day: 4 });
  assert.deepStrictEqual(body.range.end.date, { year: 2026, month: 12, day: 11 });
  assert.strictEqual(body.windowSizeDays, 1);
  assert.strictEqual(body.pageSize, 7);
});

test('forecast: seven rows oldest first, merged by civil date', () => {
  const now = new Date(2026, 11, 10, 12, 0, 0);
  const day = (d) => ({ year: 2026, month: 12, day: d });
  const steps = { rollupDataPoints: [{ civilStartTime: { date: day(9) }, steps: { countSum: '8123' } }] };
  const active = {
    rollupDataPoints: [{
      civilStartTime: { date: day(9) },
      activeMinutes: { activeMinutesRollupByActivityLevel: [{ activeMinutesSum: '31' }, { activeMinutesSum: '9' }] },
    }],
  };
  const heart = { rollupDataPoints: [{ civilStartTime: { date: day(9) }, heartRate: { beatsPerMinuteAvg: 71.6 } }] };
  const rows = health.parseForecast([steps, active, heart], now);

  assert.strictEqual(rows.length, 7);
  assert.strictEqual(rows[0].date, '2026-12-04');
  assert.strictEqual(rows[6].date, '2026-12-10');
  const ninth = rows.find((row) => row.date === '2026-12-09');
  assert.strictEqual(ninth.steps, 8123);
  assert.strictEqual(ninth.activeMinutes, 40);
  assert.strictEqual(ninth.avgHr, 72);
  assert.strictEqual(rows[0].steps, null);
  assert.strictEqual(health.parseForecast([null, null, null], now).length, 7);
});

test('watch blob: header, session bytes, and seven forecast rows', () => {
  const now = new Date(2026, 11, 10, 12, 0, 0);
  const start = new Date(2026, 11, 9, 18, 30, 0);
  const workouts = [{
    type: 'WALKING', start: Math.round(start.getTime() / 1000), durationMin: 45,
    distanceM: 5063, calories: 118, avgHr: 107,
  }];
  const forecast = health.parseForecast([null, null, null], now);
  forecast[6].steps = 5000;
  forecast[6].activeMinutes = 20;
  forecast[6].avgHr = 64;

  const blob = health.packWatchBlob(workouts, forecast, now);
  const bytes = blob.match(/../g).map((pair) => parseInt(pair, 16));
  assert.strictEqual(bytes[0], 4); // WORKOUT_VERSION in src/c/storage.h
  assert.strictEqual(bytes[1], 1);
  assert.deepStrictEqual(bytes.slice(2, 12),
    [1, 1, 1110 & 0xff, 1110 >> 8, 9, 506 & 0xff, 506 >> 8, 118 & 0xff, 118 >> 8, 107]);
  assert.strictEqual(bytes.length, 2 + 10 + 7 * 6 + 2);
  assert.deepStrictEqual(bytes.slice(-8, -2), [5000 & 0xff, 5000 >> 8, 20, 0, 64, 0]);
  const crcOf = (arr) => {
    let crc = 0xFFFF;
    for (const b of arr) {
      crc ^= b << 8;
      for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
    return crc;
  };
  assert.strictEqual(bytes[bytes.length - 2] | (bytes[bytes.length - 1] << 8),
    crcOf(bytes.slice(0, -2)), 'trailing CRC16-CCITT covers every preceding byte');
  const emptyBlob = health.packWatchBlob([], health.parseForecast([null, null, null], now), now).match(/../g).map((pair) => parseInt(pair, 16));
  assert.deepStrictEqual(emptyBlob.slice(-2), [233, 149], 'empty-blob CRC matches the C golden bytes');
});

test('watch blob: sessions cap at 19 and fill 236 of the 240-byte maximum', () => {
  const now = new Date(2026, 11, 10, 12, 0, 0);
  const workouts = Array.from({ length: 25 }, (_, i) => ({
    type: 'WALKING',
    start: Math.round(new Date(2026, 11, 10 - (i % 7), 8, 0, 0).getTime() / 1000),
    durationMin: 30, distanceM: 5000, calories: 100, avgHr: 100,
  }));
  const forecast = health.parseForecast([null, null, null], now);
  const bytes = health.packWatchBlob(workouts, forecast, now).match(/../g)
    .map((pair) => parseInt(pair, 16));
  assert.strictEqual(bytes.length, 236);
  assert.strictEqual(bytes[1], 19);
});

test('watch blob: a failed exercise fetch keeps the stored sessions', async () => {
  global.localStorage = fakeStorage();
  const before = '0300' + '00'.repeat(42);
  global.localStorage.setItem('gh.watchBlob', before);
  mockApi(false, null);
  const inner = global.fetch;
  global.fetch = async (url, opts) => String(url).includes('/exercise/dataPoints') ?
    { ok: false, status: 500, json: async () => null } : inner(url, opts);
  try {
    // Core requests succeed, only the exercise fetch fails, so the summary resolves
    // and the blob guard (sessions saved only when workouts parsed) is exercised.
    await health.loadSummary('token', Date.now(), health.normalizeSettings({}));
    assert.strictEqual(global.localStorage.getItem('gh.watchBlob'), before);
  } finally {
    clearApi();
  }
});

test('watch blob: a failed exercise fetch still saves forecast rows and keeps cached sessions', async () => {
  global.localStorage = fakeStorage();
  const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
  const session = {
    type: 'RUNNING', start: Math.round(new Date(2026, 11, 8, 8, 0, 0).getTime() / 1000),
    durationMin: 30, distanceM: 5000, calories: 300, avgHr: 150,
  };
  const oldForecast = health.parseForecast([null, null, null], now);
  const prior = health.packWatchBlob([session], oldForecast, now);
  global.localStorage.setItem('gh.watchBlob', prior);
  global.localStorage.setItem('gh.watchBlobDates', JSON.stringify(oldForecast.map((row) => row.date)));
  const date = { year: 2026, month: 12, day: 8 };
  const point = {
    civilStartTime: { date },
    steps: { countSum: '4321' },
    activeMinutes: { activeMinutesRollupByActivityLevel: [{ activeMinutesSum: '25' }] },
    heartRate: { beatsPerMinuteAvg: 61 },
  };
  global.fetch = async (url) => {
    if (String(url).includes('/exercise/dataPoints')) {
      return { ok: false, status: 500, json: async () => null };
    }
    if (String(url).includes('dailyRollUp')) {
      return { ok: true, status: 200, json: async () => ({ rollupDataPoints: [point] }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try {
    await health.loadSummary('token', now, health.normalizeSettings({}));
    const before = Buffer.from(prior, 'hex');
    const after = Buffer.from(global.localStorage.getItem('gh.watchBlob'), 'hex');
    assert.strictEqual(after[1], 1, 'cached session survives a failed exercise fetch');
    assert.deepStrictEqual(after.slice(2, 12), before.slice(2, 12), 'session bytes are unchanged');
    const at = 2 + 10 + 6 * 6;
    assert.strictEqual(after.readUInt16LE(at), 4321, 'today forecast steps reach the blob');
    assert.strictEqual(after[at + 2], 25, 'today active minutes reach the blob');
    assert.strictEqual(after[at + 4], 61, 'today average heart rate reaches the blob');
    assert.notStrictEqual(global.localStorage.getItem('gh.watchBlob'), prior, 'forecast rows updated');
  } finally {
    clearApi();
  }
});

test('watch blob: a failed exercise fetch rebases cached sessions to the new day and drops old ones', async () => {
  global.localStorage = fakeStorage();
  const priorNow = new Date(2026, 11, 8, 12, 0, 0).getTime();
  const now = new Date(2026, 11, 9, 12, 0, 0).getTime();
  const sessionOn = (day) => ({
    type: 'RUNNING', start: Math.round(new Date(2026, 11, day, 8, 0, 0).getTime() / 1000),
    durationMin: 30, distanceM: 5000, calories: 300, avgHr: 150,
  });
  const oldForecast = health.parseForecast([null, null, null], priorNow);
  const prior = health.packWatchBlob([sessionOn(8), sessionOn(2)], oldForecast, priorNow);
  global.localStorage.setItem('gh.watchBlob', prior);
  global.localStorage.setItem('gh.watchBlobDates', JSON.stringify(oldForecast.map((row) => row.date)));
  global.fetch = async (url) => {
    if (String(url).includes('/exercise/dataPoints')) {
      return { ok: false, status: 500, json: async () => null };
    }
    return { ok: true, status: 200, json: async () => ({ rollupDataPoints: [], dataPoints: [] }) };
  };
  try {
    await health.loadSummary('token', now, health.normalizeSettings({}));
    const after = Buffer.from(global.localStorage.getItem('gh.watchBlob'), 'hex');
    assert.strictEqual(after[1], 1, 'a session older than the seven-day window is dropped');
    assert.strictEqual(after[3], 1, 'the kept session day offset advances with the new day');
  } finally {
    clearApi();
  }
});

test('watch blob: sessions outside the window are dropped and counted honestly', () => {
  const now = new Date(2026, 11, 10, 12, 0, 0);
  const session = (day) => ({
    type: 'RUNNING', start: Math.round(new Date(2026, 11, day, 8, 0, 0).getTime() / 1000),
    durationMin: 30, distanceM: 5000, calories: 300, avgHr: 150,
  });
  const blob = health.packWatchBlob([session(10), session(1)], health.parseForecast([null, null, null], now), now);
  const bytes = blob.match(/../g).map((pair) => parseInt(pair, 16));
  assert.strictEqual(bytes[1], 1);
  assert.strictEqual(bytes.length, 2 + 10 + 42 + 2);
});

test('watch types: common kinds map to the watch table, the rest to Workout', () => {
  assert.strictEqual(health.watchTypeId('WALKING'), 1);
  assert.strictEqual(health.watchTypeId('RUNNING'), 2);
  assert.strictEqual(health.watchTypeId('CYCLING'), 3);
  assert.strictEqual(health.watchTypeId('BIKING'), 3);
  assert.strictEqual(health.watchTypeId('SWIMMING'), 4);
  assert.strictEqual(health.watchTypeId('HIKING'), 5);
  assert.strictEqual(health.watchTypeId('WEIGHTLIFTING'), 6);
  assert.strictEqual(health.watchTypeId('YOGA'), 7);
  assert.strictEqual(health.watchTypeId('PILATES'), 8);
  assert.strictEqual(health.watchTypeId(''), 8);
});

test('forecast: the week rollup fills values.forecast and the watch blob', async () => {
  global.localStorage = fakeStorage();
  const date = { year: 2026, month: 12, day: 8 };
  const points = {
    steps: { civilStartTime: { date }, steps: { countSum: '1234' } },
    'active-minutes': { civilStartTime: { date },
      activeMinutes: { activeMinutesRollupByActivityLevel: [{ activeMinutesSum: '30' }] } },
    'heart-rate': { civilStartTime: { date }, heartRate: { beatsPerMinuteAvg: 55 } },
  };
  global.fetch = async (url, opts) => {
    let body = {};
    const payload = opts && opts.body ? JSON.parse(opts.body) : null;
    if (payload && payload.range && payload.range.start.date.day === 2) {
      const dataType = String(url).match(/dataTypes\/([^/]+)\//)[1];
      body = { rollupDataPoints: [points[dataType]] };
    }
    if (String(url).includes('/exercise/dataPoints')) body = { dataPoints: [] };
    return { ok: true, status: 200, json: async () => body };
  };
  try {
    const now = new Date(2026, 11, 8, 12).getTime();
    const settings = health.normalizeSettings({});
    const summary = await health.loadSummary('token', now, settings);
    assert.strictEqual(summary.values.forecast.length, 7);
    const today = summary.values.forecast[6];
    assert.strictEqual(today.steps, 1234);
    assert.strictEqual(today.activeMinutes, 30);
    assert.strictEqual(today.avgHr, 55);

    const bytes = Buffer.from(global.localStorage.getItem('gh.watchBlob'), 'hex');
    assert.strictEqual(bytes[0], 4); // WORKOUT_VERSION in src/c/storage.h
    assert.strictEqual(bytes[1], 0);  // the mock returns no workouts this fetch
    const at = 38;  // header 2 + zero sessions + forecast row 6 at +36
    assert.strictEqual(bytes.readUInt16LE(at), 1234);
    assert.strictEqual(bytes[at + 2], 30);
    assert.strictEqual(bytes[at + 4], 55);
    const crcOf = (arr) => {
      let crc = 0xFFFF;
      for (const b of arr) {
        crc ^= b << 8;
        for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
      }
      return crc;
    };
    assert.strictEqual(bytes[bytes.length - 2] | (bytes[bytes.length - 1] << 8),
      crcOf(bytes.slice(0, -2)), 'stored blob carries a valid trailing CRC');
  } finally {
    clearApi();
  }
});

test('watch blob: a failed forecast fetch reuses the stored forecast rows', async () => {
  global.localStorage = fakeStorage();
  const now = new Date();
  const seeded = health.parseForecast([null, null, null], now);
  seeded[6].steps = 4321;
  seeded[6].activeMinutes = 33;
  seeded[6].avgHr = 58;
  global.localStorage.setItem('gh.watchBlob', health.packWatchBlob([], seeded, now));
  global.localStorage.setItem('gh.watchBlobDates', JSON.stringify(seeded.map((row) => row.date)));
  mockApi((url) => String(url).includes('dailyRollUp') ? 500 : 0, null);
  try {
    const summary = await health.loadSummary('token', now.getTime(), health.normalizeSettings({}));
    const got = summary.values.forecast.map((r) =>
      ({ steps: r.steps, activeMinutes: r.activeMinutes, avgHr: r.avgHr }));
    const want = seeded.map((r) => ({
      steps: r.steps == null ? 0 : r.steps,
      activeMinutes: r.activeMinutes == null ? 0 : r.activeMinutes,
      avgHr: r.avgHr == null ? 0 : r.avgHr,
    }));
    assert.deepStrictEqual(got, want);
  } finally {
    clearApi();
  }
});

test('watch blob: corrupted stored forecasts are not reused', async () => {
  const storage = fakeStorage();
  global.localStorage = storage;
  const now = new Date();
  const seeded = health.parseForecast([null, null, null], now);
  seeded[6].steps = 4321;
  seeded[6].activeMinutes = 33;
  seeded[6].avgHr = 58;
  const good = health.packWatchBlob([], seeded, now);
  const dates = seeded.map((row) => row.date);
  const zeros = seeded.map(() => ({ steps: 0, activeMinutes: 0, avgHr: 0 }));
  const run = async () => {
    mockApi((url) => String(url).includes('dailyRollUp') ? 500 : 0, null);
    try {
      const summary = await health.loadSummary('token', now.getTime(), health.normalizeSettings({}));
      return summary.values.forecast.map((r) =>
        ({ steps: r.steps || 0, activeMinutes: r.activeMinutes || 0, avgHr: r.avgHr || 0 }));
    } finally {
      clearApi();
    }
  };
  const gap = dates.slice();
  gap[3] = gap[4];
  storage.setItem('gh.watchBlob', good);
  storage.setItem('gh.watchBlobDates', JSON.stringify(gap));
  assert.deepStrictEqual(await run(), zeros, 'gapped dates are not reused');
  global.localStorage = storage;
  storage.setItem('gh.watchBlobDates', JSON.stringify(dates));
  const badCrc = good.slice(0, -2) + (good.slice(-2) === 'ff' ? '00' : 'ff');
  storage.setItem('gh.watchBlob', badCrc);
  assert.deepStrictEqual(await run(), zeros, 'bad CRC is not reused');
  const crcOf = (arr) => {
    let crc = 0xFFFF;
    for (const b of arr) {
      crc ^= b << 8;
      for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
    return crc;
  };
  const body = [4, 20, ...new Array(200).fill(0), ...new Array(42).fill(0)];
  const c = crcOf(body);
  global.localStorage = storage;
  storage.setItem('gh.watchBlob',
    Buffer.from([...body, c & 0xff, (c >> 8) & 0xff]).toString('hex'));
  assert.deepStrictEqual(await run(), zeros, 'count 20 is not reused');
  const v3body = [3, 0, ...new Array(42).fill(0)];
  const c3 = crcOf(v3body);
  global.localStorage = storage;
  storage.setItem('gh.watchBlob',
    Buffer.from([...v3body, c3 & 0xff, (c3 >> 8) & 0xff]).toString('hex'));
  assert.deepStrictEqual(await run(), zeros, 'version 3 is not reused');
});

test('loadSummary: on Aplite the battery request is skipped and the forecast still runs', async () => {
  const urls = [];
  global.localStorage = fakeStorage();
  global.Pebble = { getActiveWatchInfo: () => ({ platform: 'aplite' }) };
  mockApi(false, null);
  const innerFetch = global.fetch;
  global.fetch = async (url, opts) => { urls.push(String(url)); return innerFetch(url, opts); };
  try {
    const now = new Date(2026, 11, 8, 12).getTime();
    const summary = await health.loadSummary('token', now, health.normalizeSettings({}));
    assert.strictEqual(summary.values.forecast.length, 7);
    assert.ok(!urls.some((u) => u.includes('pairedDevices')));
    assert.ok(urls.some((u) => u.includes('dailyRollUp')));
  } finally {
    delete global.Pebble;
    clearApi();
  }
});

test('workouts: exercise sessions keep type, duration, and summary metrics', () => {
  const start = new Date(2026, 11, 8, 21, 40, 59);
  const body = {
    dataPoints: [{
      exercise: {
        exerciseType: 'WALKING',
        displayName: 'Walk',
        interval: {
          startTime: start.toISOString(),
          endTime: new Date(start.getTime() + 900000).toISOString(),
        },
        activeDuration: '900s',
        metricsSummary: {
          caloriesKcal: 118.4,
          distanceMillimeters: 506300,
          steps: '669',
          averageHeartRateBeatsPerMinute: '107',
          averagePaceSecondsPerMeter: 1.7776,
          heartRateZoneDurations: {
            lightTime: '900s',
            moderateTime: '0s',
            vigorousTime: '0s',
            peakTime: '0s',
          },
        },
        splitSummaries: [{}, {}],
        notes: 'Evening walk',
      },
    }],
  };
  const workouts = health.parseWorkouts(body);
  assert.strictEqual(workouts.length, 1);
  assert.strictEqual(workouts[0].type, 'WALKING');
  assert.strictEqual(workouts[0].name, 'Walk');
  assert.strictEqual(workouts[0].durationMin, 15);
  assert.strictEqual(workouts[0].calories, 118);
  assert.strictEqual(workouts[0].distanceM, 506);
  assert.strictEqual(workouts[0].steps, 669);
  assert.strictEqual(workouts[0].avgHr, 107);
  assert.strictEqual(workouts[0].paceSecPerKm, 1778);
  assert.strictEqual(workouts[0].zoneLight, 900);
  assert.strictEqual(workouts[0].splits, 2);
  assert.strictEqual(workouts[0].notes, 'Evening walk');
  assert.strictEqual(workouts[0].date, health.localDate(start.getTime()));
});

test('workouts: newest first, broken points skipped, bad body null', () => {
  const point = (day, hour) => ({
    exercise: {
      exerciseType: 'RUNNING',
      displayName: 'Run',
      interval: {
        startTime: new Date(2026, 11, day, hour, 0, 0).toISOString(),
        endTime: new Date(2026, 11, day, hour, 1, 0).toISOString(),
      },
      metricsSummary: {},
    },
  });
  const body = { dataPoints: [point(7, 7), { exercise: {} }, point(9, 18), {}] };
  const workouts = health.parseWorkouts(body);
  assert.deepStrictEqual(workouts.map((w) => w.start), [
    new Date(2026, 11, 9, 18, 0, 0).getTime() / 1000,
    new Date(2026, 11, 7, 7, 0, 0).getTime() / 1000,
  ]);
  assert.strictEqual(health.parseWorkouts(null), null);
  assert.strictEqual(health.parseWorkouts({}), null);
});

test('queries: workouts ask for seven local days with the exercise page cap', () => {
  const now = new Date(2026, 11, 10, 12, 0, 0).getTime();
  const query = decodeURIComponent(health.workoutsQuery(now));

  assert.match(query, /\/dataTypes\/exercise\/dataPoints\?filter=/);
  assert.match(query, /exercise\.interval\.civil_start_time >= "2026-12-04"/);
  assert.doesNotMatch(query, /T00:00:00Z/);
  assert.match(query, /pageSize=25/);
});

test('availability: active hours and exercise days follow their readings', () => {
  assert.strictEqual(health.detectMetrics({ activeHours: 0 }).active_hours, true);
  assert.strictEqual(health.detectMetrics({ activeHours: null }).active_hours, false);
  assert.strictEqual(health.detectMetrics({ exerciseDays: 0 }).exercise_days, true);
  assert.strictEqual(health.detectMetrics({ exerciseDays: null }).exercise_days, false);
});

test('properties: active hours and exercise days use the contract text', () => {
  const values = { steps: 0, activeHours: 5, exerciseDays: 69 };
  const properties = health.buildProperties(values, 10000, 'ok', Date.UTC(2026, 11, 8, 14, 32), 9);

  assert.deepStrictEqual(properties.active_hours.numericValue,
    { value: 5, unit: 'hours', min: 0, max: 24 });
  assert.strictEqual(properties.active_hours.shortText.text, '5/9');
  assert.deepStrictEqual(properties.active_hours_goal.numericValue,
    { value: 9, unit: 'hours', max: 24 });
  assert.deepStrictEqual(properties.exercise_days.numericValue,
    { value: 69, unit: 'days', min: 0, max: 127 });
  assert.strictEqual(properties.exercise_days.shortText.text, '3/7');
  assert.deepStrictEqual(properties.exercise_day_count.numericValue,
    { value: 3, unit: 'days', min: 0, max: 7 });
  assert.strictEqual(properties.exercise_day_count.shortText.text, '3/7');
  assert.strictEqual(properties.active_hours_goal.shortText.text, '9h');
});

test('properties: workouts expose 7-day totals and latest session', () => {
  const properties = health.buildProperties({
    steps: 0,
    workouts: [
      { type: 'RUNNING', durationMin: 42 },
      { type: 'WALKING', durationMin: 30 },
    ],
  }, 10000, 'ok', Date.UTC(2026, 11, 8, 14, 32));
  assert.deepStrictEqual(properties.workout_minutes.numericValue, { value: 72, unit: 'minutes', min: 0 });
  assert.strictEqual(properties.workout_minutes.shortText.text, '1h12m');
  assert.deepStrictEqual(properties.workout_count.numericValue, { value: 2, unit: 'workouts', min: 0, max: 25 });
  assert.strictEqual(properties.workout_count.shortText.text, '2/7d');
  assert.strictEqual(properties.latest_workout_type.shortText.text, 'Run');
  assert.deepStrictEqual(properties.latest_workout_minutes.numericValue, { value: 42, unit: 'minutes', min: 0 });
  assert.strictEqual(properties.latest_workout_minutes.shortText.text, '42m');
  const empty = health.buildProperties({ steps: 0, workouts: [] }, 10000, 'ok', Date.now());
  assert.strictEqual(empty.workout_minutes.shortText.text, '0m');
  assert.strictEqual(empty.workout_count.shortText.text, '0/7d');
  assert.strictEqual(empty.latest_workout_type, undefined);
  const failed = health.buildProperties({ steps: 0, workouts: null }, 10000, 'ok', Date.now());
  assert.strictEqual(failed.workout_minutes, undefined);
});

test('properties: short texts stay compact for complications', () => {
  const properties = health.buildProperties({
    steps: 0, distanceM: 12345, calories: 1234, respiratoryRate: 145, weightG: 72400,
  }, 10000, 'ok', Date.now());
  assert.strictEqual(properties.name.shortText.text, 'Google Health');
  assert.strictEqual(properties.distance.shortText.text, '12.3km');
  assert.strictEqual(properties.calories.shortText.text, '1.2k');
  assert.strictEqual(properties.respiratory_rate.shortText.text, '14.5/m');
  assert.strictEqual(properties.weight.shortText.text, '72.4kg');
});

test('properties: no hourly or exercise reading omits the property and its goal', () => {
  const properties = health.buildProperties(
    { steps: 0, activeHours: null, exerciseDays: null }, 10000, 'ok', Date.now(), 9);
  assert.strictEqual(properties.active_hours, undefined);
  assert.strictEqual(properties.active_hours_goal, undefined);
  assert.strictEqual(properties.exercise_days, undefined);
});

test('properties: the hourly goal defaults to 9 when none is passed', () => {
  const properties = health.buildProperties({ activeHours: 5 }, 10000, 'ok', Date.now());
  assert.strictEqual(properties.active_hours.shortText.text, '5/9');
  assert.strictEqual(properties.active_hours_goal.numericValue.value, 9);
});

test('queries: hourly steps roll up in one-hour windows with second-precision ISO', () => {
  const now = new Date(2026, 11, 9, 15, 30, 0).getTime();
  const query = health.hourlyStepsQuery(now);

  assert.match(query.path, /\/dataTypes\/steps\/dataPoints:rollUp$/);
  assert.strictEqual(query.body.windowSize, '3600s');
  assert.strictEqual(query.body.pageSize, 100);
  assert.strictEqual(query.body.range.startTime,
    new Date(2026, 11, 9, 0, 0, 0).toISOString().replace(/\.\d{3}Z$/, 'Z'));
  assert.strictEqual(query.body.range.endTime,
    new Date(2026, 11, 10, 0, 0, 0).toISOString().replace(/\.\d{3}Z$/, 'Z'));
  assert.doesNotMatch(query.body.range.startTime, /\.\d{3}Z$/);
});

// ------------------------------------------------------------------ network and detection

const originalFetch = global.fetch;

/** fetch stub: fail(url) returns a status to fail with, body(url) returns JSON. */
function mockApi(fail, body) {
  const calls = [];
  global.fetch = async (url) => {
    calls.push(String(url));
    const status = fail ? fail(String(url)) || 0 : 0;
    if (status) return { ok: false, status, json: async () => null };
    return { ok: true, status: 200, json: async () => (body ? body(String(url)) : {}) };
  };
  return calls;
}

function clearApi() {
  global.fetch = originalFetch;
  delete global.localStorage;
}

test('errors: apiRequest maps known Google failure bodies and leaves empty bodies unchanged', async () => {
  const respond = (status, json) => async () => ({ ok: false, status, json });
  try {
    global.fetch = respond(403, async () => ({
      error: { code: 403, status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] },
    }));
    assert.deepStrictEqual(await health.apiRequest('token', 'GET', '/v4/test'),
      { ok: false, status: 403, code: 'SCOPE_INSUFFICIENT', json: null });

    global.fetch = respond(403, async () => ({
      error: { code: 403, status: 'PERMISSION_DENIED', errors: [{ reason: 'SERVICE_DISABLED' }] },
    }));
    assert.strictEqual((await health.apiRequest('token', 'GET', '/v4/test')).code, 'SERVICE_DISABLED');

    global.fetch = respond(403, async () => ({
      error: { code: 403, errors: [{ reason: 'accessNotConfigured', message: 'Google Health API has not been used in project before' }] },
    }));
    assert.strictEqual((await health.apiRequest('token', 'GET', '/v4/test')).code, 'SERVICE_DISABLED');

    global.fetch = respond(400, async () => ({
      error: { code: 400, status: 'FAILED_PRECONDITION', message: 'The account is not linked to Google Health.' },
    }));
    assert.strictEqual((await health.apiRequest('token', 'GET', '/v4/test')).code, 'NOT_LINKED');

    global.fetch = respond(403, async () => null);
    assert.deepStrictEqual(await health.apiRequest('token', 'GET', '/v4/test'),
      { ok: false, status: 403, json: null });
  } finally {
    global.fetch = originalFetch;
  }
});

test('errors: a blocked fetch reports PERMISSION_DENIED, not offline', async () => {
  global.fetch = async () => {
    const error = new Error('blocked');
    error.name = 'NotAllowedError';
    throw error;
  };
  try {
    assert.deepStrictEqual(await health.apiRequest('token', 'GET', '/v4/test'),
      { ok: false, status: 0, code: 'PERMISSION_DENIED', json: null });
    assert.strictEqual(health.errorCodeFor('PERMISSION_DENIED'), 'PERMISSION_DENIED');

    global.fetch = async () => {
      const error = new Error('denied');
      error.name = 'PermissionDeniedError';
      throw error;
    };
    assert.strictEqual((await health.apiRequest('token', 'GET', '/v4/test')).code,
      'PERMISSION_DENIED');
  } finally {
    global.fetch = originalFetch;
  }
});

test('detection: a refused optional metric is recorded as unavailable', async () => {
  global.localStorage = fakeStorage();
  mockApi((url) => (url.includes('daily-oxygen-saturation') ? 403 : 0));
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const settings = health.normalizeSettings({});
    const summary = await health.loadSummary('token', now, settings);

    assert.strictEqual(summary.coreOk, true);
    assert.strictEqual(summary.detectionReady, true);
    assert.strictEqual(summary.stale, false);
    health.detectOnCore(settings, summary);
    assert.deepStrictEqual(health.readSettings().metrics, health.detectMetrics(summary.values));
    assert.strictEqual(health.readSettings().metrics.spo2, false);
  } finally {
    clearApi();
  }
});

test('detection: a settings save during the first fetch is not reverted', async () => {
  global.localStorage = fakeStorage();
  // The user saves display settings while the first detection fetch is still running.
  mockApi(null, () => {
    health.writeSettings({ theme: 'light', activeHoursGoal: 5 });
    return { rollupDataPoints: [{ steps: { countSum: '42' } }] };
  });
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    // Read before the fetch, the way the source handler does.
    const settings = health.normalizeSettings({});
    const summary = await health.loadSummary('token', now, settings);
    health.detectOnCore(settings, summary);

    const saved = health.readSettings();
    assert.strictEqual(saved.theme, 'light', 'the newer save survives detection');
    assert.strictEqual(saved.activeHoursGoal, 5);
    assert.notStrictEqual(saved.metrics, undefined, 'detection still lands');
  } finally {
    clearApi();
  }
});

test('detection: an explicit metrics choice during the fetch survives detection', async () => {
  global.localStorage = fakeStorage();
  // The user turns metrics on by hand while the first detection fetch is still running.
  mockApi(null, () => {
    health.writeSettings({ metrics: { spo2: true, weight: true } });
    return { rollupDataPoints: [{ steps: { countSum: '42' } }] };
  });
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    // Read before the fetch, the way the source handler does: metrics still undefined.
    const settings = health.normalizeSettings({});
    assert.strictEqual(settings.metrics, undefined);
    const summary = await health.loadSummary('token', now, settings);
    health.detectOnCore(settings, summary);

    const saved = health.readSettings();
    assert.strictEqual(saved.metrics.spo2, true, 'the explicit choice wins over detection');
    assert.strictEqual(saved.metrics.weight, true);
    assert.strictEqual(saved.metrics.distance, false, 'detection did not overwrite the object');
  } finally {
    clearApi();
  }
});

test('detection: a transient optional failure stays pending, the rest still detect', async () => {
  global.localStorage = fakeStorage();
  mockApi((url) => (url.includes('daily-oxygen-saturation') ? 500 : 0));
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const settings = health.normalizeSettings({});
    const summary = await health.loadSummary('token', now, settings);

    assert.strictEqual(summary.detectionReady, true);
    assert.strictEqual(summary.pendingMetrics.spo2, true);
    assert.strictEqual(summary.stale, false, 'an optional failure never makes the summary stale');
    health.detectOnCore(settings, summary);

    const metrics = health.readSettings().metrics;
    assert.strictEqual(metrics.spo2, true, 'a failed request is pending, never absent');
    assert.strictEqual(metrics.distance, false, 'a verified-empty metric stays off');
  } finally {
    clearApi();
  }
});

test('detection: a persistent optional failure does not stop the core metrics detecting', async () => {
  global.localStorage = fakeStorage();
  mockApi(
    (url) => (url.includes('daily-oxygen-saturation') ? 500 : 0),
    (url) => {
      if (url.includes('/active-zone-minutes/')) {
        return { rollupDataPoints: [{ activeZoneMinutes: { sumInCardioHeartZone: '12' } }] };
      }
      if (url.includes('daily-resting-heart-rate')) {
        return {
          dataPoints: [{
            dailyRestingHeartRate: { date: { year: 2026, month: 12, day: 8 }, beatsPerMinute: '55' },
          }],
        };
      }
      return {};
    });
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const settings = health.normalizeSettings({});
    const summary = await health.loadSummary('token', now, settings);
    health.detectOnCore(settings, summary);

    const metrics = health.readSettings().metrics;
    assert.strictEqual(metrics.active_zone_minutes, true);
    assert.strictEqual(metrics.resting_heart_rate, true);
    assert.strictEqual(metrics.spo2, true, 'the failed optional stays pending');
  } finally {
    clearApi();
  }
});

test('detection: a failed core request leaves only its own metric pending', async () => {
  global.localStorage = fakeStorage();
  mockApi((url) => (url.includes('/active-zone-minutes/') ? 500 : 0));
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const settings = health.normalizeSettings({});
    const summary = await health.loadSummary('token', now, settings);

    assert.strictEqual(summary.coreOk, false);
    assert.strictEqual(summary.detectionReady, true);
    health.detectOnCore(settings, summary);

    const metrics = health.readSettings().metrics;
    assert.strictEqual(metrics.active_zone_minutes, true, 'unknown, kept enabled');
    assert.strictEqual(metrics.distance, false, 'verified-empty');
  } finally {
    clearApi();
  }
});

test('detection: a refused core metric stays enabled, never hidden for good', async () => {
  global.localStorage = fakeStorage();
  mockApi(
    (url) => (url.includes('/active-zone-minutes/') ? 403 : 0),
    (url) => {
      if (url.includes('daily-resting-heart-rate')) {
        return {
          dataPoints: [{
            dailyRestingHeartRate: { date: { year: 2026, month: 12, day: 8 }, beatsPerMinute: '55' },
          }],
        };
      }
      return {};
    });
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const settings = health.normalizeSettings({});
    const summary = await health.loadSummary('token', now, settings);

    assert.strictEqual(summary.detectionReady, true);
    // A core request always runs, so a refusal there proves nothing about the account.
    assert.strictEqual(summary.pendingMetrics.active_zone_minutes, true);
    health.detectOnCore(settings, summary);

    const metrics = health.readSettings().metrics;
    assert.strictEqual(metrics.active_zone_minutes, true, 'kept enabled, never hidden for ever');
    assert.strictEqual(metrics.resting_heart_rate, true, 'other metrics still detect');
  } finally {
    clearApi();
  }
});

test('errors: a 403 on a core request is unavailable, not auth and not stale', async () => {
  global.localStorage = fakeStorage();
  mockApi((url) => (url.includes('/steps/dataPoints:dailyRollUp') ? 403 : 0));
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const settings = health.normalizeSettings({});
    const summary = await health.loadSummary('token', now, settings);

    assert.strictEqual(summary.stale, false);
    assert.strictEqual(summary.values.steps, null);
    // A refusal is not a summary answer, but one refused core does not sink the rest.
    assert.strictEqual(summary.coreOk, false);
    assert.strictEqual(summary.detectionReady, true);
    health.detectOnCore(settings, summary);
    const metrics = health.readSettings().metrics;
    assert.notStrictEqual(metrics, undefined);
    assert.strictEqual('steps' in metrics, false, 'steps is drawn from core, never a toggle');
  } finally {
    clearApi();
  }
});

test('errors: a core scope, API or account failure surfaces its own code', async () => {
  global.localStorage = fakeStorage();
  const cases = [
    [403, { error: { status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } }, 'SCOPE_INSUFFICIENT'],
    [403, { error: { status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] } }, 'SERVICE_DISABLED'],
    [400, { error: { status: 'FAILED_PRECONDITION', details: [{ reason: 'ACCOUNT_NOT_LINKED' }] } }, 'NOT_LINKED'],
  ];
  try {
    for (const [status, body, expected] of cases) {
      global.fetch = async (url) => {
        if (String(url).includes('/steps/dataPoints:dailyRollUp')) {
          return { ok: false, status, json: async () => body };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      };
      const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
      await assert.rejects(
        health.loadSummary('token', now, health.normalizeSettings({})),
        (error) => error.code === expected,
        expected);
    }
  } finally {
    clearApi();
  }
});

test('errors: a 401 on a core request aborts the whole refresh', async () => {
  global.localStorage = fakeStorage();
  mockApi((url) => (url.includes('daily-resting-heart-rate') ? 401 : 0));
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    await assert.rejects(
      health.loadSummary('token', now, health.normalizeSettings({})),
      (error) => error.code === 'AUTH_REQUIRED');
  } finally {
    clearApi();
  }
});

test('errors: a 401 on an optional metric is unavailable, the core summary still answers', async () => {
  global.localStorage = fakeStorage();
  mockApi(
    (url) => (url.includes('daily-oxygen-saturation') ? 401 : 0),
    (url) => (url.includes('/steps/dataPoints:dailyRollUp')
      ? { rollupDataPoints: [{ steps: { countSum: '42' } }] }
      : {}));
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const settings = health.normalizeSettings({});
    const summary = await health.loadSummary('token', now, settings);

    assert.strictEqual(summary.values.steps, 42, 'the core summary survives an optional 401');
    assert.strictEqual(summary.values.spo2, null);
    assert.strictEqual(summary.coreOk, true);
    assert.strictEqual(summary.stale, false, 'a refusal is not a transient failure');
    health.detectOnCore(settings, summary);
    const metrics = health.readSettings().metrics;
    assert.strictEqual(metrics.spo2, false, 'a refused optional metric is unavailable');
    assert.strictEqual(metrics.active_zone_minutes, false, 'the rest still detects');
  } finally {
    clearApi();
  }
});

test('requests: a disabled optional metric is not requested once availability is known', async () => {
  global.localStorage = fakeStorage();
  const calls = mockApi();
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const settings = health.normalizeSettings({ metrics: { spo2: true } });
    await health.loadSummary('token', now, settings);

    // The core requests run, except active-zone minutes and resting heart rate when off. The
    // seven-day forecast adds one more steps rollup and an active-minutes one of its own.
    assert.strictEqual(calls.filter((url) => url.includes('/steps/dataPoints:dailyRollUp')).length, 2);
    assert.strictEqual(calls.filter((url) => url.includes('/active-zone-minutes/')).length, 0);
    assert.strictEqual(calls.filter((url) => url.includes('/active-minutes/dataPoints:dailyRollUp')).length, 1);
    assert.strictEqual(calls.filter((url) => url.includes('/sleep/')).length, 1);
    assert.strictEqual(calls.filter((url) => url.includes('daily_resting_heart_rate')).length, 0);
    assert.strictEqual(calls.filter((url) => url.includes('daily-oxygen-saturation')).length, 1);
    assert.strictEqual(calls.filter((url) => url.includes('pageSize=10000')).length, 1);
    // The battery request is optional too, and is not gated by a metric.
    assert.strictEqual(calls.filter((url) => url.includes('/pairedDevices')).length, 1);

    for (const part of ['/distance/', '/floors/', '/total-calories/',
      '/respiratory-rate-sleep-summary', '/daily-heart-rate-variability', '/weight/',
      '/vo2-max/']) {
      assert.strictEqual(calls.filter((url) => url.includes(part)).length, 0, part);
    }
    // Exercise is always fetched: the watch workout list needs it even when gated off.
    assert.strictEqual(calls.length, 10);
  } finally {
    clearApi();
  }
});

test('heart series: values clamp to one byte for both hex and numeric', () => {
  const series = new Array(24).fill(0);
  series[0] = 300;
  series[1] = -5;
  series[2] = 12.6;
  const properties = health.buildProperties({ heartSeries: series }, 10000, 'ok', Date.now());

  assert.strictEqual(properties.heart_series.series.numericValue.values[0], 255);
  assert.strictEqual(properties.heart_series.series.numericValue.values[1], 0);
  assert.strictEqual(properties.heart_series.series.numericValue.values[2], 13);
  assert.strictEqual(properties.heart_series.longText.text.slice(0, 6), 'ff000d');
  assert.strictEqual(properties.heart_series.longText.text.length, 48);
});

test('provenance: a vitals fallback source takes the display cap', async () => {
  global.localStorage = fakeStorage();
  const longName = 'Scale With A Very Long Name';
  mockApi(null, (url) => (url.includes('daily-oxygen-saturation')
    ? {
      dataPoints: [{
        dataSource: { device: { displayName: longName } },
        dailyOxygenSaturation: { averagePercentage: 97.9 },
      }],
    }
    : {}));
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const summary = await health.loadSummary('token', now, health.normalizeSettings({}));

    assert.strictEqual(summary.values.heartSource, '');
    assert.strictEqual(summary.values.vitalsSource, longName.slice(0, 20));
    const properties = health.buildProperties(summary.values, 10000, 'ok', now, 9, 1);
    assert.strictEqual(properties.source.shortText.text, longName.slice(0, 20));
  } finally {
    clearApi();
  }
});

test('requests: every summary body reaches its own parser', async () => {
  global.localStorage = fakeStorage();
  const at = (hour) => new Date(2026, 11, 8, hour, 0, 0).toISOString().replace(/\.\d{3}Z$/, 'Z');
  mockApi(null, (url) => {
    if (url.includes('/steps/dataPoints:dailyRollUp')) {
      return { rollupDataPoints: [{ steps: { countSum: '111' } }] };
    }
    if (url.includes('/active-zone-minutes/')) {
      return { rollupDataPoints: [{ activeZoneMinutes: { sumInCardioHeartZone: '12' } }] };
    }
    if (url.includes('/sleep/')) {
      return {
        dataPoints: [{
          sleep: {
            metadata: { mainSleep: true },
            interval: { endTime: '2026-12-08T07:00:00Z' },
            summary: { minutesAsleep: '400' },
          },
        }],
      };
    }
    // Checked before the heart-rate paths: this URL also contains "heart-rate/dataPoints".
    if (url.includes('daily-resting-heart-rate')) {
      return {
        dataPoints: [{
          dailyRestingHeartRate: { date: { year: 2026, month: 12, day: 8 }, beatsPerMinute: '55' },
        }],
      };
    }
    if (url.includes('heart-rate/dataPoints') && url.includes('pageSize=10000')) {
      return { dataPoints: [{ heartRate: { sampleTime: { physicalTime: at(9) }, beatsPerMinute: '71' } }] };
    }
    if (url.includes('heart-rate/dataPoints')) {
      return { dataPoints: [{ heartRate: { sampleTime: { physicalTime: at(10) }, beatsPerMinute: '61' } }] };
    }
    if (url.includes('daily-oxygen-saturation')) {
      return { dataPoints: [{ dailyOxygenSaturation: { averagePercentage: 97.9 } }] };
    }
    if (url.includes('daily-sleep-temperature-derivations')) {
      return {
        dataPoints: [{
          dailySleepTemperatureDerivations: {
            nightlyTemperatureCelsius: 32.5,
            baselineTemperatureCelsius: 31.5,
          },
        }],
      };
    }
    if (url.includes('/distance/')) {
      return { rollupDataPoints: [{ distance: { millimetersSum: '1500' } }] };
    }
    if (url.includes('/floors/')) {
      return { rollupDataPoints: [{ floors: { countSum: '3' } }] };
    }
    if (url.includes('/active-minutes/')) {
      return {
        rollupDataPoints: [{
          activeMinutes: { activeMinutesRollupByActivityLevel: [{ activeMinutesSum: '17' }] },
        }],
      };
    }
    if (url.includes('/total-calories/')) {
      return { rollupDataPoints: [{ totalCalories: { kcalSum: 321 } }] };
    }
    if (url.includes('respiratory-rate-sleep-summary')) {
      return { dataPoints: [{ respiratoryRateSleepSummary: { fullSleepStats: { breathsPerMinute: 14.2 } } }] };
    }
    if (url.includes('daily-heart-rate-variability')) {
      return { dataPoints: [{ dailyHeartRateVariability: { averageHeartRateVariabilityMilliseconds: 41 } }] };
    }
    if (url.includes('/weight/')) {
      return { dataPoints: [{ weight: { weightGrams: '70000' } }] };
    }
    if (url.includes('/vo2-max/')) {
      return { dataPoints: [{ vo2Max: { vo2Max: 44.2 } }] };
    }
    if (url.includes('/steps/dataPoints:rollUp')) {
      return { rollupDataPoints: [{ startTime: at(9), steps: { countSum: '300' } }] };
    }
    if (url.includes('/exercise/')) {
      return { dataPoints: [{ exercise: { interval: { startTime: at(8) } } }] };
    }
    if (url.includes('/pairedDevices')) {
      return {
        pairedDevices: [{
          deviceType: 'TRACKER',
          batteryLevel: 63,
          batteryStatus: 'Medium',
          lastSyncTime: '2026-12-08T11:30:00Z',
          deviceVersion: 'Fitbit Air',
        }],
      };
    }
    return {};
  });
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const summary = await health.loadSummary('token', now, health.normalizeSettings({}));
    const values = summary.values;

    assert.strictEqual(values.steps, 111);
    assert.strictEqual(values.activeZoneMinutes, 12);
    assert.strictEqual(values.sleepMinutes, 400);
    assert.strictEqual(values.latestHeartRate, 61);
    assert.strictEqual(values.restingHeartRate, 55);
    assert.strictEqual(values.distanceM, 2);
    assert.strictEqual(values.floors, 3);
    assert.strictEqual(values.activeMinutes, 17);
    assert.strictEqual(values.calories, 321);
    assert.strictEqual(values.respiratoryRate, 142);
    assert.strictEqual(values.hrv, 41);
    assert.strictEqual(values.weightG, 70000);
    assert.strictEqual(values.vo2Max, 442);
    assert.strictEqual(values.spo2, 979);
    assert.strictEqual(values.skinTemp, 325);
    assert.strictEqual(values.activeHours, 1);
    assert.ok(values.heartSeries.some((bpm) => bpm === 71));
    assert.ok(values.exerciseDays > 0);
    assert.strictEqual(values.batteryLevel, 63);
    assert.strictEqual(values.batteryStatus, 'Medium');
    assert.strictEqual(values.batterySync, Date.parse('2026-12-08T11:30:00Z') / 1000);
    assert.strictEqual(values.batteryName, 'Fitbit Air');
  } finally {
    clearApi();
  }
});

test('provenance: a later point without a reading loses to an earlier valid one', () => {
  // The newest heart point carries no bpm; the earlier one still holds the reading.
  const heartBody = {
    dataPoints: [
      {
        dataSource: { device: { displayName: 'Fitbit Air' } },
        heartRate: { sampleTime: { physicalTime: '2026-12-08T14:20:00Z' }, beatsPerMinute: '82' },
      },
      {
        dataSource: { device: { displayName: 'Pulse Oximeter' } },
        heartRate: { sampleTime: { physicalTime: '2026-12-08T14:35:00Z' } },
      },
    ],
  };
  assert.strictEqual(health.parseLatestHeartRate(heartBody), 82);
  assert.strictEqual(health.parseHeartSource(heartBody), 'Fitbit Air');

  const restingBody = {
    dataPoints: [
      {
        dataSource: { device: { displayName: 'Fitbit Air' } },
        dailyRestingHeartRate: { date: { year: 2026, month: 12, day: 7 }, beatsPerMinute: '57' },
      },
      {
        dataSource: { device: { displayName: 'Pulse Oximeter' } },
        dailyRestingHeartRate: { date: { year: 2026, month: 12, day: 8 } },
      },
    ],
  };
  assert.strictEqual(health.parseRestingHeartRate(restingBody), 57);
  assert.strictEqual(health.parseRestingSource(restingBody), 'Fitbit Air');
});

test('provenance: a spo2 device without a value loses to a real skin-temp reading', async () => {
  global.localStorage = fakeStorage();
  mockApi(null, (url) => {
    if (url.includes('daily-oxygen-saturation')) {
      return {
        dataPoints: [{
          dataSource: { device: { displayName: 'Pulse Oximeter' } },
          dailyOxygenSaturation: {},
        }],
      };
    }
    if (url.includes('daily-sleep-temperature-derivations')) {
      return {
        dataPoints: [{
          dataSource: { device: { displayName: 'Sleep Pod' } },
          dailySleepTemperatureDerivations: {
            nightlyTemperatureCelsius: 32.5,
            baselineTemperatureCelsius: 31.5,
          },
        }],
      };
    }
    return {};
  });
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const summary = await health.loadSummary('token', now, health.normalizeSettings({}));

    assert.strictEqual(summary.values.spo2, null);
    assert.strictEqual(summary.values.skinTemp, 325);
    assert.strictEqual(summary.values.vitalsSource, 'Sleep Pod');
  } finally {
    clearApi();
  }
});

test('errors: one refused core plus four network failures is a failure, not an empty ok', async () => {
  global.localStorage = fakeStorage();
  global.fetch = async (url) => {
    if (url.includes('/active-zone-minutes/')) {
      return { ok: false, status: 403, json: async () => null };
    }
    throw new Error('network down');
  };
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    await assert.rejects(
      health.loadSummary('token', now, health.normalizeSettings({})),
      (error) => error.code === 'OFFLINE');
  } finally {
    global.fetch = originalFetch;
    delete global.localStorage;
  }
});

test('errors: a core 5xx is UNKNOWN, never a silent offline', async () => {
  global.localStorage = fakeStorage();
  const core = ['/steps/dataPoints:dailyRollUp', '/active-zone-minutes/', '/sleep/',
    'heart-rate/dataPoints', 'daily-resting-heart-rate'];
  global.fetch = async (url) => {
    if (core.some((part) => url.includes(part))) {
      return { ok: false, status: 500, json: async () => null };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    await assert.rejects(
      health.loadSummary('token', now, health.normalizeSettings({})),
      (error) => error.code === 'UNKNOWN');
  } finally {
    global.fetch = originalFetch;
    delete global.localStorage;
  }
});

test('errors: a core 4xx other than 401 or 403 is UNKNOWN, not offline', async () => {
  global.localStorage = fakeStorage();
  const core = ['/steps/dataPoints:dailyRollUp', '/active-zone-minutes/', '/sleep/',
    'heart-rate/dataPoints', 'daily-resting-heart-rate'];
  global.fetch = async (url) => {
    if (core.some((part) => url.includes(part))) {
      return { ok: false, status: 400, json: async () => null };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    await assert.rejects(
      health.loadSummary('token', now, health.normalizeSettings({})),
      (error) => error.code === 'UNKNOWN');
  } finally {
    global.fetch = originalFetch;
    delete global.localStorage;
  }
});

test('errors: gated-off core metrics refused is UNKNOWN, never OFFLINE', async () => {
  global.localStorage = fakeStorage();
  global.fetch = async (url) => {
    const core = ['/steps/dataPoints:dailyRollUp', '/active-zone-minutes/', '/sleep/',
      'heart-rate/dataPoints', 'daily-resting-heart-rate'];
    if (core.some((part) => url.includes(part))) {
      return { ok: false, status: 403, json: async () => null };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const settings = health.normalizeSettings({
      metrics: { active_zone_minutes: false, resting_heart_rate: false },
    });
    await assert.rejects(
      health.loadSummary('token', now, settings),
      (error) => error.code === 'UNKNOWN');
  } finally {
    global.fetch = originalFetch;
    delete global.localStorage;
  }
});

test('errors: all five core requests refused is UNKNOWN, never an ok empty summary', async () => {
  global.localStorage = fakeStorage();
  global.fetch = async (url) => {
    const core = ['/steps/dataPoints:dailyRollUp', '/active-zone-minutes/', '/sleep/',
      'heart-rate/dataPoints', 'daily-resting-heart-rate'];
    if (core.some((part) => url.includes(part))) {
      return { ok: false, status: 403, json: async () => null };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    // The server said no. PKJS renders PERMISSION_DENIED as "allow Internet for the app",
    // which is the wrong advice for a refusal that came back over the network.
    await assert.rejects(
      health.loadSummary('token', now, health.normalizeSettings({})),
      (error) => error.code === 'UNKNOWN');

    // Nothing was detected and nothing was cached: the last good payload survives.
    assert.strictEqual(health.readSettings().metrics, undefined);
    assert.strictEqual(global.localStorage.getItem(health.cacheKey(now)), null);
  } finally {
    global.fetch = originalFetch;
    delete global.localStorage;
  }
});

test('heart series: NaN and undefined hours become zero in both forms', () => {
  const series = new Array(24).fill(NaN);
  series[1] = undefined;
  const properties = health.buildProperties({ heartSeries: series }, 10000, 'ok', Date.now());

  assert.ok(properties.heart_series.series.numericValue.values.every((value) => value === 0));
  assert.strictEqual(properties.heart_series.longText.text, '0'.repeat(48));
});

// ------------------------------------------------------------------ battery

const NO_BATTERY = { level: -1, status: '', sync: 0, name: '' };

test('battery: the query is the v4 paired-devices endpoint', () => {
  assert.strictEqual(health.pairedDevicesQuery(), '/v4/users/me/pairedDevices');
});

test('battery: a tracker with a level wins over another paired device', () => {
  const body = {
    pairedDevices: [
      {
        deviceType: 'SCALE',
        batteryLevel: 80,
        batteryStatus: 'High',
        lastSyncTime: '2026-12-08T10:00:00Z',
        deviceVersion: 'Aria 2',
      },
      {
        deviceType: 'TRACKER',
        batteryLevel: 63,
        batteryStatus: 'Medium',
        lastSyncTime: '2026-12-08T11:30:00Z',
        deviceVersion: '  Fitbit Air  ',
      },
    ],
  };
  assert.deepStrictEqual(health.parsePairedDevices(body), {
    level: 63,
    status: 'Medium',
    sync: Math.floor(Date.parse('2026-12-08T11:30:00Z') / 1000),
    name: 'Fitbit Air',
  });
});

test('battery: without a tracker the first device with a level wins', () => {
  const body = {
    pairedDevices: [
      { deviceType: 'SCALE', deviceVersion: 'Aria 2' },
      { deviceType: 'WATCH', batteryLevel: '41', batteryStatus: 'Low', deviceVersion: 'Watch' },
      { deviceType: 'PHONE', batteryLevel: 99, batteryStatus: 'High', deviceVersion: 'Phone' },
    ],
  };
  const parsed = health.parsePairedDevices(body);
  assert.strictEqual(parsed.level, 41);
  assert.strictEqual(parsed.status, 'Low');
  assert.strictEqual(parsed.name, 'Watch');
});

test('battery: the level clamps to 0..100 and an unknown status is blank', () => {
  assert.strictEqual(
    health.parsePairedDevices({ pairedDevices: [{ batteryLevel: 140, batteryStatus: 'Dead' }] }).level,
    100);
  assert.strictEqual(
    health.parsePairedDevices({ pairedDevices: [{ batteryLevel: -5 }] }).level, 0);
  assert.strictEqual(
    health.parsePairedDevices({ pairedDevices: [{ batteryLevel: 55.6 }] }).level, 56);
  assert.strictEqual(
    health.parsePairedDevices({ pairedDevices: [{ batteryLevel: 55, batteryStatus: 'dead' }] }).status,
    '');
});

test('battery: sync is epoch seconds and the name takes a 20-character cap', () => {
  const name = 'Fitbit Charge 7 Super Long Device Model';
  const parsed = health.parsePairedDevices({
    pairedDevices: [{
      batteryLevel: 55,
      lastSyncTime: '2026-12-08T09:20:00Z',
      deviceVersion: name,
    }],
  });
  assert.strictEqual(parsed.sync, Math.floor(Date.parse('2026-12-08T09:20:00Z') / 1000));
  assert.strictEqual(parsed.name, name.slice(0, 20));

  const badTime = health.parsePairedDevices({
    pairedDevices: [{ batteryLevel: 55, lastSyncTime: 'not a time' }],
  });
  assert.strictEqual(badTime.sync, 0);
  assert.strictEqual(health.parsePairedDevices({
    pairedDevices: [{ batteryLevel: 55 }],
  }).name, '');
});

test('battery: an empty list, a bad body and a missing body are no battery', () => {
  for (const body of [
    null,
    {},
    { pairedDevices: [] },
    { pairedDevices: 'nope' },
    { pairedDevices: [{ deviceType: 'TRACKER' }] },
  ]) {
    assert.deepStrictEqual(health.parsePairedDevices(body), NO_BATTERY, JSON.stringify(body));
  }
});

test('battery: a 403 asks for a reconnect, other failures read as no battery', () => {
  assert.deepStrictEqual(
    health.parseBatteryResult({ status: 'fulfilled', value: { ok: false, status: 403 } }),
    { level: -1, status: 'Reconnect', sync: 0, name: '' });
  for (const result of [
    { status: 'fulfilled', value: { ok: false, status: 500 } },
    { status: 'fulfilled', value: { ok: false, status: 0 } },
    { status: 'rejected', reason: new Error('timed out') },
    { status: 'skipped' },
    null,
  ]) {
    assert.deepStrictEqual(health.parseBatteryResult(result), NO_BATTERY);
  }
  assert.deepStrictEqual(
    health.parseBatteryResult({
      status: 'fulfilled',
      value: { ok: true, status: 200, json: { pairedDevices: [] } },
    }),
    NO_BATTERY);
});

test('battery: a failed request never marks the summary stale or blocks the metrics', async () => {
  global.localStorage = fakeStorage();
  mockApi((url) => (url.includes('/pairedDevices') ? 500 : 0));
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const summary = await health.loadSummary('token', now, health.normalizeSettings({}));

    assert.strictEqual(summary.stale, false, 'a battery failure is not a partial summary');
    assert.strictEqual(summary.coreOk, true);
    assert.strictEqual(summary.detectionReady, true);
    assert.deepStrictEqual({
      level: summary.values.batteryLevel,
      status: summary.values.batteryStatus,
      sync: summary.values.batterySync,
      name: summary.values.batteryName,
    }, NO_BATTERY);
  } finally {
    clearApi();
  }
});

test('battery: a 403 scope refusal also leaves the summary stale-free and says Reconnect', async () => {
  global.localStorage = fakeStorage();
  mockApi((url) => (url.includes('/pairedDevices') ? 403 : 0),
    (url) => (url.includes('/steps/dataPoints:dailyRollUp')
      ? { rollupDataPoints: [{ steps: { countSum: '111' } }] }
      : {}));
  try {
    const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
    const summary = await health.loadSummary('token', now, health.normalizeSettings({}));

    assert.strictEqual(summary.values.steps, 111);
    assert.strictEqual(summary.values.batteryLevel, -1);
    assert.strictEqual(summary.values.batteryStatus, 'Reconnect');
    assert.strictEqual(summary.stale, false);
    const properties = health.buildProperties(summary.values, 10000, 'ok', now, 9, 0);
    assert.strictEqual(properties.battery_status.shortText.text, 'Reconnect');
  } finally {
    clearApi();
  }
});

test('battery: the four properties emit from the summary values', () => {
  const properties = health.buildProperties({
    batteryLevel: 63,
    batteryStatus: 'Medium',
    batterySync: 1765193400,
    batteryName: 'Fitbit Air',
  }, 10000, 'ok', Date.now());
  assert.strictEqual(properties.battery_level.numericValue.value, 63);
  assert.strictEqual(properties.battery_level.shortText.text, '63%');
  assert.strictEqual(properties.battery_status.shortText.text, 'Medium');
  assert.strictEqual(properties.battery_sync.timestamp.value, 1765193400);
  const at = new Date(1765193400 * 1000);
  assert.strictEqual(properties.battery_sync.shortText.text,
    String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0'));
  assert.strictEqual(properties.battery_name.shortText.text, 'Fitbit Air');
});

test('battery: the properties emit with no battery reading at all', () => {
  const properties = health.buildProperties({}, 10000, 'ok', Date.now());
  assert.strictEqual(properties.battery_level.numericValue.value, -1);
  assert.strictEqual(properties.battery_level.shortText.text, '');
  assert.strictEqual(properties.battery_status.shortText.text, '');
  assert.strictEqual(properties.battery_sync.timestamp.value, 0);
  assert.strictEqual(properties.battery_sync.shortText.text, '');
  assert.strictEqual(properties.battery_name.shortText.text, '');
});

test('battery: the cached summary keeps the battery reading', () => {
  global.localStorage = fakeStorage();
  try {
    const now = Date.now();
    const values = {
      steps: 5,
      batteryLevel: 77,
      batteryStatus: 'High',
      batterySync: 1765193400,
      batteryName: 'Fitbit Air',
    };
    health.cacheWrite(health.cacheKey(now), { values, updatedAtMs: now }, now, false);
    const cached = health.getCached(health.cacheKey(now), now + 1000, false);
    assert.deepStrictEqual(cached.value.values, values);
    const properties = health.buildProperties(cached.value.values, 10000, 'ok',
      cached.value.updatedAtMs);
    assert.strictEqual(properties.battery_level.numericValue.value, 77);
    assert.strictEqual(properties.battery_name.shortText.text, 'Fitbit Air');
  } finally {
    delete global.localStorage;
  }
});


test('battery: a multibyte device name truncates on a byte boundary', () => {
  const parsed = health.parsePairedDevices({
    pairedDevices: [{ batteryLevel: 55, deviceVersion: 'é'.repeat(30) }],
  });
  assert.strictEqual(Buffer.byteLength(parsed.name, 'utf8'), 20);
  assert.strictEqual(parsed.name, 'é'.repeat(10));
  assert.strictEqual(Buffer.from(parsed.name, 'utf8').toString('utf8'), parsed.name);
});
