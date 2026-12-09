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
  assert.strictEqual(health.parseActiveZoneMinutes({ rollupDataPoints: [{}] }), null);
  assert.strictEqual(health.parseActiveZoneMinutes({ rollupDataPoints: [] }), null);
});

test('sleep: the most recent sleep gives minutes asleep and a rounded efficiency', () => {
  assert.deepStrictEqual(health.parseSleep(sleepFixture), {
    minutes: 412,
    efficiency: 91,
    stages: { deep: 88, light: 196, rem: 104, awake: 40 },
    minutesAwake: 40,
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

test('sleep: the latest sleep wins even when the list is oldest first', () => {
  const body = {
    dataPoints: [
      { sleep: { interval: { startTime: '2026-12-06T23:00:00Z', endTime: '2026-12-07T07:00:00Z' }, summary: { minutesAsleep: '400' } } },
      { sleep: { interval: { startTime: '2026-12-07T23:00:00Z', endTime: '2026-12-08T07:00:00Z' }, summary: { minutesAsleep: '450' } } },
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
      { sleep: { interval: { startTime: '2026-12-07T23:00:00Z', endTime: '2026-12-08T07:00:00Z' }, summary: { minutesAsleep: '450' } } },
      { sleep: { interval: { startTime: '2026-12-08T13:00:00Z', endTime: '2026-12-08T13:30:00Z' }, summary: { minutesAsleep: '25' } } },
    ],
  };
  assert.deepStrictEqual(health.parseSleep(body), {
    minutes: 25,
    efficiency: null,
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

test('sleep stages: stages come from the latest sleep only', () => {
  const body = {
    dataPoints: [
      {
        sleep: {
          interval: { endTime: '2026-12-08T07:00:00Z' },
          summary: {
            minutesAsleep: '450',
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
          interval: { endTime: '2026-12-07T07:00:00Z' },
          summary: {
            minutesAsleep: '400',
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
  assert.strictEqual(properties.distance.shortText.text, '5.2 km');
  assert.deepStrictEqual(properties.floors.numericValue, { value: 12, unit: 'floors' });
  assert.deepStrictEqual(properties.active_minutes.numericValue, { value: 45, unit: 'minutes' });
  assert.deepStrictEqual(properties.calories.numericValue, { value: 512, unit: 'kilocalories' });
  assert.deepStrictEqual(properties.respiratory_rate.numericValue,
    { value: 14.5, unit: 'breaths_per_minute' });
  assert.deepStrictEqual(properties.hrv.numericValue, { value: 42, unit: 'milliseconds' });
  assert.strictEqual(properties.weight.shortText.text, '72.4 kg');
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
  const now = new Date(2026, 11, 8, 15, 30, 0).getTime();
  const body = {
    dataPoints: [
      { heartRate: { sampleTime: { physicalTime: '2026-12-08T09:00:00Z' }, beatsPerMinute: '60' } },
      { heartRate: { sampleTime: { physicalTime: '2026-12-08T09:30:00Z' }, beatsPerMinute: '70' } },
      { heartRate: { sampleTime: { physicalTime: '2026-12-07T09:00:00Z' }, beatsPerMinute: '99' } },
      { heartRate: { sampleTime: { physicalTime: '2026-12-08T10:00:00Z' }, beatsPerMinute: 'not a number' } },
      { heartRate: {} },
      {},
    ],
  };

  const series = health.parseHeartSeries(body, now);
  assert.strictEqual(series.length, 24);
  const hour = new Date('2026-12-08T09:00:00Z').getHours();
  assert.strictEqual(series[hour], 65);
  assert.strictEqual(series.filter((bpm) => bpm > 0).length, 1);
  assert.strictEqual(health.parseHeartSeries({}, now).every((bpm) => bpm === 0), true);
});

test('heart series: the device filter applies to the line as well', () => {
  const now = new Date(2026, 11, 8, 12, 0, 0).getTime();
  const body = {
    dataPoints: [
      { heartRate: { sampleTime: { physicalTime: '2026-12-08T08:00:00Z' }, beatsPerMinute: '70' },
        dataSource: { device: { displayName: 'Fitbit Air' } } },
      { heartRate: { sampleTime: { physicalTime: '2026-12-08T08:00:00Z' }, beatsPerMinute: '120' },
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

test('queries: the heart series asks for today only, at list page size', () => {
  const now = new Date(2026, 11, 8, 15, 30, 0).getTime();
  const query = decodeURIComponent(health.heartSeriesQuery(now));
  assert.match(query, /heart_rate\.sample_time\.physical_time >= "2026-12-08T/);
  assert.match(query, /pageSize=1000/);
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

test('queries: exercise asks for civil start times since Monday, with no zone', () => {
  const now = new Date(2026, 11, 10, 12, 0, 0).getTime();
  const query = decodeURIComponent(health.exerciseDaysQuery(now));

  assert.match(query, /\/dataTypes\/exercise\/dataPoints\?filter=/);
  assert.match(query, /exercise\.interval\.civil_start_time >= "2026-12-07T00:00:00"/);
  assert.doesNotMatch(query, /T00:00:00Z/);
  assert.match(query, /pageSize=100/);
});

