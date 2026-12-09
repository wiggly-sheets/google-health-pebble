// Google Health summary for Pebble watches: steps, active zone minutes, sleep and heart rate from
// the Google Health API, behind one source: googlehealth/summary.
//
// The plugin is restarted for each request, so tokens live in Pebble.secureStorage and the last
// summary lives in localStorage. Never log tokens or API responses.

var PLUGIN_UUID = '35824d8f-34cc-4aec-baba-dbda9c043abc';
var OAUTH_SLUG = 'google-health';
var SOURCE = 'googlehealth/summary';
var API_BASE = 'https://health.googleapis.com';

var TOKEN_KEY = 'gh.accessToken';
var BROKER_KEY = 'gh.brokerRefresh';
var EXPIRES_KEY = 'gh.expiresAt';
var GOAL_KEY = 'gh.stepGoal';
var SETTINGS_KEY = 'gh.settings';
var DETECTED_KEY = 'gh.detected';
var DEVICES_KEY = 'gh.devices';
var CACHE_PREFIX = 'gh.summary:';

var PAGE_IDS = ['overview', 'today', 'sleep', 'heart'];
var PAGE_LETTER = { overview: 'O', today: 'T', sleep: 'S', heart: 'H' };
var THEMES = ['auto', 'dark', 'light'];
var ACCENTS = ['auto', 'white', 'green', 'orange', 'blue', 'pink'];
var SWIPES = ['horizontal', 'vertical', 'both'];
var TAPS = ['bottom', 'anywhere', 'off'];
var UNITS = ['auto', 'metric', 'imperial'];
var TEXTS = ['compact', 'regular', 'large'];
var FONTS = ['leco', 'bitham', 'roboto'];
// gh.settings.metrics keys, in EnabledMask bit order. Everything else is always shown.
var METRIC_KEYS = [
  'distance', 'floors', 'active_minutes', 'calories', 'active_zone_minutes',
  'sleep_stages', 'sleep_awake', 'respiratory_rate', 'spo2', 'skin_temp',
  'resting_heart_rate', 'hrv', 'weight', 'vo2_max',
  'active_hours', 'exercise_days',
];
var DEVICE_MAX = 40;

var DAY_MS = 24 * 60 * 60 * 1000;
var CACHE_TTL_MS = 5 * 60 * 1000;
var STALE_MS = 15 * 60 * 1000;
var REFRESH_MARGIN_MS = 60 * 1000;
var DEFAULT_GOAL = 10000;
var MIN_GOAL = 1000;
var MAX_GOAL = 100000;
var DEFAULT_ACTIVE_HOURS_GOAL = 9;
var MIN_ACTIVE_HOURS = 1;
var MAX_ACTIVE_HOURS = 24;

// ---------------------------------------------------------------- numbers and dates

/** int64 arrives as a string; anything not a safe integer is no reading. */
function safeParse(value) {
  if (value === null || value === undefined || value === '') return null;
  var number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function pad2(number) {
  return (number < 10 ? '0' : '') + number;
}

/** Local device date, YYYY-MM-DD. */
function localDate(ms) {
  var date = new Date(ms);
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

/** Civil date for a daily rollup range, offset by whole local days. */
function civilDate(ms, offsetDays) {
  var date = new Date(ms);
  date.setDate(date.getDate() + (offsetDays || 0));
  return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
}

/** A whole number inside [min, max], or the fallback. */
function wholeInRange(value, min, max, fallback) {
  var number = Number(value);
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : fallback;
}

/** Local midnight of the Monday that starts the current Mon..Sun week. */
function startOfLocalWeek(ms) {
  var date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  // getDay() is Sunday-first; shift so Monday is day 0.
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date;
}

/** ISO 8601 with whole seconds; the API rejects a millisecond fraction. */
function isoZ(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function localTime(ms) {
  var date = new Date(ms);
  return pad2(date.getHours()) + ':' + pad2(date.getMinutes());
}

function thousands(number) {
  return String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function durationText(minutes) {
  return Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
}

// ---------------------------------------------------------------- settings

function validPages(pages) {
  if (!Array.isArray(pages) || pages.length !== PAGE_IDS.length) return false;
  var seen = {};
  for (var i = 0; i < pages.length; i += 1) {
    if (PAGE_IDS.indexOf(pages[i]) < 0 || seen[pages[i]]) return false;
    seen[pages[i]] = true;
  }
  return true;
}

/** Every field falls back on its own, so one bad value never resets the rest. */
function normalizeSettings(raw) {
  var source = raw && typeof raw === 'object' ? raw : {};
  return {
    pages: validPages(source.pages) ? source.pages.slice() : PAGE_IDS.slice(),
    dots: typeof source.dots === 'boolean' ? source.dots : true,
    time: typeof source.time === 'boolean' ? source.time : true,
    battery: typeof source.battery === 'boolean' ? source.battery : true,
    theme: THEMES.indexOf(source.theme) >= 0 ? source.theme : 'auto',
    accent: ACCENTS.indexOf(source.accent) >= 0 ? source.accent : 'auto',
    textSize: TEXTS.indexOf(source.textSize) >= 0 ? source.textSize : 'regular',
    font: FONTS.indexOf(source.font) >= 0 ? source.font : 'bitham',
    heartDevice: typeof source.heartDevice === 'string'
      ? source.heartDevice.trim().slice(0, DEVICE_MAX)
      : '',
    swipe: SWIPES.indexOf(source.swipe) >= 0 ? source.swipe : 'horizontal',
    tap: TAPS.indexOf(source.tap) >= 0 ? source.tap : 'bottom',
    units: UNITS.indexOf(source.units) >= 0 ? source.units : 'auto',
    activeHoursGoal: wholeInRange(source.activeHoursGoal,
      MIN_ACTIVE_HOURS, MAX_ACTIVE_HOURS, DEFAULT_ACTIVE_HOURS_GOAL),
    metrics: normalizeMetrics(source.metrics),
  };
}

function readSettings() {
  var raw = null;
  try {
    raw = JSON.parse(localStorage.getItem(SETTINGS_KEY));
  } catch (e) {
    raw = null;
  }
  return normalizeSettings(raw);
}

function writeSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings)));
}

/** "TSH" for the chosen order; always all three letters. */
function pageOrderText(settings) {
  var pages = validPages(settings.pages) ? settings.pages : PAGE_IDS;
  return pages.map(function (id) { return PAGE_LETTER[id]; }).join('');
}

/** Bit 1 dots, bit 2 time, bit 4 battery. */
function flagsValue(settings) {
  var flags = 0;
  if (settings.dots) flags |= 1;
  if (settings.time) flags |= 2;
  if (settings.battery) flags |= 4;
  return flags;
}

function themeValue(settings) {
  var index = THEMES.indexOf(settings.theme);
  return index >= 0 ? index : 0;
}

function accentValue(settings) {
  var index = ACCENTS.indexOf(settings.accent);
  return index >= 0 ? index : 0;
}

function textSizeValue(settings) {
  var index = TEXTS.indexOf(settings && settings.textSize);
  return index >= 0 ? index : 1;
}

function fontValue(settings) {
  var index = FONTS.indexOf(settings && settings.font);
  return index >= 0 ? index : 1;
}

function swipeValue(settings) {
  var index = SWIPES.indexOf(settings.swipe);
  return index >= 0 ? index : 0;
}

function tapValue(settings) {
  var index = TAPS.indexOf(settings.tap);
  return index >= 0 ? index : 0;
}

function unitsValue(settings) {
  var index = UNITS.indexOf(settings.units);
  return index >= 0 ? index : 0;
}

/**
 * Undefined means "not chosen yet", so the first successful refresh can detect availability.
 * Once it is an object, every known key is a boolean and unknown keys are dropped.
 */
function normalizeMetrics(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  var metrics = {};
  METRIC_KEYS.forEach(function (key) {
    metrics[key] = raw[key] === true;
  });
  return metrics;
}

/** A 32-bit mask whose bit order is METRIC_KEYS. */
function metricsMask(metrics) {
  var mask = 0;
  if (!metrics || typeof metrics !== 'object') return 0;
  METRIC_KEYS.forEach(function (key, index) {
    if (metrics[key] === true) mask |= 1 << index;
  });
  return mask;
}

function readDevices() {
  var raw = null;
  try {
    raw = JSON.parse(localStorage.getItem(DEVICES_KEY));
  } catch (e) {
    raw = null;
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter(function (name) { return typeof name === 'string' && name; });
}

function saveDevices(names) {
  try {
    localStorage.setItem(DEVICES_KEY, JSON.stringify(names));
  } catch (e) {}
}

/** Remember a device name seen in a reading, so settings can offer it. */
function addDevice(name) {
  if (!name) return;
  var names = readDevices();
  if (names.indexOf(name) >= 0) return;
  names.push(name);
  names.sort();
  saveDevices(names);
}

// ---------------------------------------------------------------- cache

/** Keyed by date and heart device so a payload filtered for another device is never served. */
function cacheKey(ms, heartDevice) {
  return CACHE_PREFIX + localDate(ms) + (heartDevice ? ':' + heartDevice : '');
}

/** The cached summary for [key] unless it is older than the TTL; a forced fetch ignores it. */
function getCached(key, now, force) {
  if (force) return null;
  var entry = null;
  try {
    entry = JSON.parse(localStorage.getItem(key));
  } catch (e) {
    return null;
  }
  if (!entry || typeof entry.savedAt !== 'number' || !entry.value) return null;
  var value = entry.value;
  if (typeof value.updatedAtMs !== 'number' || !value.values || typeof value.values !== 'object') {
    return null;
  }
  return now - entry.savedAt < CACHE_TTL_MS ? value : null;
}

function cacheWrite(key, value, now) {
  try {
    for (var i = localStorage.length - 1; i >= 0; i -= 1) {
      var old = localStorage.key(i);
      if (old && old.indexOf(CACHE_PREFIX) === 0 && old !== key) localStorage.removeItem(old);
    }
    localStorage.setItem(key, JSON.stringify({ savedAt: now, value: value }));
  } catch (e) {}
}

function clearCache() {
  try {
    for (var i = localStorage.length - 1; i >= 0; i -= 1) {
      var key = localStorage.key(i);
      if (key && key.indexOf(CACHE_PREFIX) === 0) localStorage.removeItem(key);
    }
  } catch (e) {}
}

// ---------------------------------------------------------------- tokens

async function secureItem(key) {
  return String((await Pebble.secureStorage.getItem(key)) || '').trim();
}

function shouldRefresh(expiresAt, now) {
  var at = Number(expiresAt);
  if (!expiresAt || !isFinite(at) || at <= 0) return true;
  return now >= at - REFRESH_MARGIN_MS;
}

async function saveTokenBundle(bundle) {
  var token = String((bundle && bundle.access_token) || '').trim();
  if (!token) throw new Error('No access token returned.');
  await Pebble.secureStorage.setItem(TOKEN_KEY, token);
  var brokerRefresh = String((bundle && bundle.broker_refresh) || '').trim();
  if (brokerRefresh) await Pebble.secureStorage.setItem(BROKER_KEY, brokerRefresh);
  else await Pebble.secureStorage.removeItem(BROKER_KEY);
  var expiresIn = Number((bundle && bundle.expires_in) || 0);
  if (isFinite(expiresIn) && expiresIn > 0) {
    localStorage.setItem(EXPIRES_KEY, String(Date.now() + expiresIn * 1000));
  } else {
    localStorage.removeItem(EXPIRES_KEY);
  }
}

async function clearTokens() {
  await Pebble.secureStorage.removeItem(TOKEN_KEY);
  await Pebble.secureStorage.removeItem(BROKER_KEY);
  localStorage.removeItem(EXPIRES_KEY);
}

/** A usable access token, refreshed through the broker when it is near expiry. */
async function ensureAccessToken() {
  var token = await secureItem(TOKEN_KEY);
  var expiresAt = Number(localStorage.getItem(EXPIRES_KEY) || 0);
  if (token && !shouldRefresh(expiresAt, Date.now())) return token;
  var brokerRefresh = await secureItem(BROKER_KEY);
  if (!brokerRefresh) return token;
  var bundle = null;
  try {
    bundle = await Pebble.oauth.refresh(OAUTH_SLUG, brokerRefresh);
  } catch (error) {
    // Another request may have refreshed already; never erase its fresh token.
    var current = await secureItem(BROKER_KEY);
    if (current && current !== brokerRefresh) return (await secureItem(TOKEN_KEY)) || token;
    if (error && error.code === 'REFRESH_REVOKED') {
      await clearTokens();
      return '';
    }
    return token;
  }
  var after = await secureItem(BROKER_KEY);
  if (after && after !== brokerRefresh) return (await secureItem(TOKEN_KEY)) || token;
  await saveTokenBundle(bundle);
  return secureItem(TOKEN_KEY);
}

// ---------------------------------------------------------------- API

/** Resolves to { ok, status, json }; never rejects and never exposes the body in logs. */
async function apiRequest(token, method, path, body) {
  var headers = { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  try {
    var response = await fetch(API_BASE + path, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) return { ok: false, status: response.status, json: null };
    return { ok: true, status: response.status, json: await response.json() };
  } catch (e) {
    return { ok: false, status: 0, json: null };
  }
}

function errorCodeFor(status) {
  // Only 401 revokes the grant. A 403 is a refused metric, not an auth abort.
  if (status === 401) return 'AUTH_REQUIRED';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 0) return 'OFFLINE';
  return 'UNKNOWN';
}

function sleepQuery(now) {
  var filter = 'sleep.interval.civil_end_time >= "' + localDate(now - 6 * DAY_MS) +
    '" AND sleep.interval.civil_end_time < "' + localDate(now + DAY_MS) + '"';
  return '/v4/users/me/dataTypes/sleep/dataPoints:reconcile?filter=' +
    encodeURIComponent(filter) + '&pageSize=25';
}

function heartRateQuery(now) {
  // Filters use the snake_case data type name, not the URL slug.
  var filter = 'heart_rate.sample_time.physical_time >= "' +
    new Date(now - DAY_MS).toISOString().replace(/\.\d{3}Z$/, 'Z') + '"';
  return '/v4/users/me/dataTypes/heart-rate/dataPoints?filter=' +
    encodeURIComponent(filter) + '&pageSize=25';
}

/** Today's heart samples in one list, fine-grained enough for an hour-by-hour line. */
function heartSeriesQuery(now) {
  var start = new Date(now);
  start.setHours(0, 0, 0, 0);
  var filter = 'heart_rate.sample_time.physical_time >= "' +
    start.toISOString().replace(/\.\d{3}Z$/, 'Z') + '"';
  return '/v4/users/me/dataTypes/heart-rate/dataPoints?filter=' +
    encodeURIComponent(filter) + '&pageSize=1000';
}

function restingHeartRateQuery(now) {
  var filter = 'daily_resting_heart_rate.date >= "' + localDate(now - 6 * DAY_MS) + '"';
  return '/v4/users/me/dataTypes/daily-resting-heart-rate/dataPoints?filter=' +
    encodeURIComponent(filter) + '&pageSize=7';
}

function spo2Query(now) {
  var filter = 'daily_oxygen_saturation.date >= "' + localDate(now - 6 * DAY_MS) + '"';
  return '/v4/users/me/dataTypes/daily-oxygen-saturation/dataPoints?filter=' +
    encodeURIComponent(filter) + '&pageSize=1';
}

function sleepTemperatureQuery(now) {
  var filter = 'daily_sleep_temperature_derivations.date >= "' +
    localDate(now - 6 * DAY_MS) + '"';
  return '/v4/users/me/dataTypes/daily-sleep-temperature-derivations/dataPoints?filter=' +
    encodeURIComponent(filter) + '&pageSize=1';
}

/** Daily rollup path for one data type; the body is the shared rollup request. */
function rollupPath(dataType) {
  return '/v4/users/me/dataTypes/' + dataType + '/dataPoints:dailyRollUp';
}

/** Newest point of a daily type that takes no filter. */
function latestPath(dataType) {
  return '/v4/users/me/dataTypes/' + dataType + '/dataPoints?pageSize=1';
}

/** Today's steps in one-hour rollup buckets. */
function hourlyStepsQuery(now) {
  var start = new Date(now);
  start.setHours(0, 0, 0, 0);
  var end = new Date(start.getTime());
  end.setDate(end.getDate() + 1);
  return {
    path: '/v4/users/me/dataTypes/steps/dataPoints:rollUp',
    body: {
      range: { startTime: isoZ(start), endTime: isoZ(end) },
      windowSize: '3600s',
      pageSize: 100,
    },
  };
}

/** Exercise sessions since Monday; the civil filter takes no time zone suffix. */
function exerciseDaysQuery(now) {
  var filter = 'exercise.interval.civil_start_time >= "' +
    localDate(startOfLocalWeek(now).getTime()) + 'T00:00:00"';
  return '/v4/users/me/dataTypes/exercise/dataPoints?filter=' +
    encodeURIComponent(filter) + '&pageSize=100';
}

// ---------------------------------------------------------------- parsing

/** Today's step total from the daily rollup. */
function parseSteps(body) {
  var point = body && Array.isArray(body.rollupDataPoints) && body.rollupDataPoints[0];
  return point && point.steps ? safeParse(point.steps.countSum) : null;
}

/** The three active-zone sums added up; any missing zone counts as none, all missing is no reading. */
/** Zone points per intensity, or null when the rollup has no active-zone reading at all. */
function parseActiveZoneParts(body) {
  var point = body && Array.isArray(body.rollupDataPoints) && body.rollupDataPoints[0];
  var zones = point && point.activeZoneMinutes;
  if (!zones) return null;
  var parts = { total: 0, fatBurn: 0, cardio: 0, peak: 0, found: false };
  var names = {
    fatBurn: 'sumInFatBurnHeartZone',
    cardio: 'sumInCardioHeartZone',
    peak: 'sumInPeakHeartZone',
  };
  Object.keys(names).forEach(function (key) {
    var minutes = safeParse(zones[names[key]]);
    if (minutes === null) return;
    parts[key] = minutes;
    parts.total += minutes;
    parts.found = true;
  });
  return parts.found ? parts : null;
}

function parseActiveZoneMinutes(body) {
  var parts = parseActiveZoneParts(body);
  return parts ? parts.total : null;
}

/** Minutes for one stage type in stagesSummary, or null when the type is absent. */
function stageMinutes(summary, type) {
  var stages = summary.stagesSummary;
  if (!Array.isArray(stages)) return null;
  for (var i = 0; i < stages.length; i += 1) {
    var stage = stages[i];
    if (stage && typeof stage.type === 'string' && stage.type.toUpperCase() === type) {
      return safeParse(stage.minutes);
    }
  }
  return null;
}

/** Minutes asleep, efficiency and stage minutes from the most recent reconciled sleep. */
function parseSleep(body) {
  var points = (body && body.dataPoints) || [];
  var latest = null;
  var latestKey = '';
  points.forEach(function (point) {
    var sleep = point && point.sleep;
    if (!sleep) return;
    var interval = sleep.interval || {};
    var key = interval.endTime || interval.civilEndTime || interval.startTime || interval.civilStartTime || '';
    if (!latest || key > latestKey) {
      latest = sleep;
      latestKey = key;
    }
  });
  var summary = (latest && latest.summary) || {};
  var minutes = safeParse(summary.minutesAsleep);
  var period = safeParse(summary.minutesInSleepPeriod);
  var efficiency = null;
  if (minutes !== null && period !== null && period > 0) {
    efficiency = Math.min(100, Math.max(0, Math.round(minutes / period * 100)));
  }
  var stages = {
    deep: stageMinutes(summary, 'DEEP'),
    light: stageMinutes(summary, 'LIGHT'),
    rem: stageMinutes(summary, 'REM'),
    awake: stageMinutes(summary, 'AWAKE'),
  };
  var awake = safeParse(summary.minutesAwake);
  if (awake === null) awake = stages.awake;
  return { minutes: minutes, efficiency: efficiency, stages: stages, minutesAwake: awake };
}

/** 24 hourly average bpm for today in local hours; 0 means no reading in that hour. */
function parseHeartSeries(body, now, device) {
  var sums = [];
  var counts = [];
  for (var hour = 0; hour < 24; hour += 1) {
    sums.push(0);
    counts.push(0);
  }
  var today = localDate(now);
  var points = (body && body.dataPoints) || [];
  points.forEach(function (point) {
    var heart = point && point.heartRate;
    if (!heart) return;
    if (device && pointDevice(point) !== device) return;
    var bpm = safeParse(heart.beatsPerMinute);
    var time = heart.sampleTime && heart.sampleTime.physicalTime;
    if (bpm === null || bpm <= 0 || typeof time !== 'string') return;
    var at = Date.parse(time);
    if (!isFinite(at) || localDate(at) !== today) return;
    var localHour = new Date(at).getHours();
    sums[localHour] += bpm;
    counts[localHour] += 1;
  });
  return sums.map(function (sum, hour) {
    return counts[hour] ? Math.round(sum / counts[hour]) : 0;
  });
}

/** Two hex characters per hour, so the bridge can hand the watch a byte array. */
function seriesHex(series) {
  return series.map(function (bpm) {
    var value = Math.max(0, Math.min(255, Math.round(bpm) || 0));
    return (value < 16 ? '0' : '') + value.toString(16);
  }).join('');
}

/** A value in tenths of a unit, or null when the field is absent. */
function tenths(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  var number = Number(value);
  return isFinite(number) ? Math.round(number * 10) : null;
}

/** Daily oxygen saturation as tenths of a percent, from the newest point. */
function parseDailySpo2(body) {
  var point = body && Array.isArray(body.dataPoints) && body.dataPoints[0];
  var average = point && point.dailyOxygenSaturation
    ? point.dailyOxygenSaturation.averagePercentage
    : null;
  return tenths(average);
}

/** Nightly skin temperature and its delta from baseline, both in tenths of a Celsius. */
function parseSleepTemperature(body) {
  var point = body && Array.isArray(body.dataPoints) && body.dataPoints[0];
  var daily = point && point.dailySleepTemperatureDerivations;
  var nightly = tenths(daily && daily.nightlyTemperatureCelsius);
  var baseline = tenths(daily && daily.baselineTemperatureCelsius);
  var delta = nightly !== null && baseline !== null ? nightly - baseline : null;
  return { nightly: nightly, baseline: baseline, delta: delta };
}

/** A finite number rounded to an integer, or null; strings and booleans are guarded. */
function roundValue(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  var number = Number(value);
  return isFinite(number) ? Math.round(number) : null;
}

function rollupPoint(body, name) {
  var point = body && Array.isArray(body.rollupDataPoints) && body.rollupDataPoints[0];
  return point && point[name] ? point[name] : null;
}

/** Distance today in metres; the API reports millimetres as int64. */
function parseDistanceMetres(body) {
  var distance = rollupPoint(body, 'distance');
  var millimetres = distance ? safeParse(distance.millimetersSum) : null;
  return millimetres === null ? null : Math.round(millimetres / 1000);
}

/** Floors climbed today. */
function parseFloors(body) {
  var floors = rollupPoint(body, 'floors');
  return floors ? safeParse(floors.countSum) : null;
}

/** Active minutes today, summed over every activity level the rollup returns. */
function parseActiveMinutes(body) {
  var active = rollupPoint(body, 'activeMinutes');
  var levels = active && active.activeMinutesRollupByActivityLevel;
  if (!Array.isArray(levels)) return null;
  var total = 0;
  var found = false;
  levels.forEach(function (level) {
    var minutes = safeParse(level && level.activeMinutesSum);
    if (minutes !== null) {
      total += minutes;
      found = true;
    }
  });
  return found ? total : null;
}

/** Total calories today, rounded to whole kcal. */
function parseCalories(body) {
  var calories = rollupPoint(body, 'totalCalories');
  return calories ? roundValue(calories.kcalSum) : null;
}

/** Breaths per minute while asleep, in tenths; full sleep stats first, light sleep as fallback. */
function parseRespiratoryRate(body) {
  var point = body && Array.isArray(body.dataPoints) && body.dataPoints[0];
  var summary = point && point.respiratoryRateSleepSummary;
  var value = summary && summary.fullSleepStats
    ? summary.fullSleepStats.breathsPerMinute
    : null;
  if (value === null || value === undefined) {
    value = summary && summary.lightSleepStats
      ? summary.lightSleepStats.breathsPerMinute
      : null;
  }
  return tenths(value);
}

/** Heart-rate variability in whole milliseconds. */
function parseHrv(body) {
  var point = body && Array.isArray(body.dataPoints) && body.dataPoints[0];
  var daily = point && point.dailyHeartRateVariability;
  return daily ? roundValue(daily.averageHeartRateVariabilityMilliseconds) : null;
}

/** Body weight in grams. */
function parseWeightGrams(body) {
  var point = body && Array.isArray(body.dataPoints) && body.dataPoints[0];
  var weight = point && point.weight;
  return weight ? safeParse(weight.weightGrams) : null;
}

/** VO2 max in tenths of ml/kg/min. */
function parseVo2Max(body) {
  var point = body && Array.isArray(body.dataPoints) && body.dataPoints[0];
  var vo2 = point && point.vo2Max;
  return vo2 ? tenths(vo2.vo2Max) : null;
}

/** Hours today with at least 250 steps: one per hourly bucket, 24 at most. */
function parseHourlySteps(body, now) {
  if (!body || !Array.isArray(body.rollupDataPoints)) return null;
  var today = localDate(now);
  var count = 0;
  body.rollupDataPoints.forEach(function (point) {
    var time = point && point.startTime;
    if (typeof time !== 'string') return;
    var at = Date.parse(time);
    if (!isFinite(at) || localDate(at) !== today) return;
    var steps = point.steps ? safeParse(point.steps.countSum) : null;
    if (steps === null || steps < 250) return;
    count += 1;
  });
  return Math.min(count, 24);
}

function popcount(mask) {
  var count = 0;
  for (var bits = mask; bits; bits >>= 1) count += bits & 1;
  return count;
}

/** Mon-first bitmask of days this local week that have an exercise session. */
function parseExerciseDays(body, now) {
  if (!body || !Array.isArray(body.dataPoints)) return null;
  var monday = startOfLocalWeek(now);
  var mask = 0;
  body.dataPoints.forEach(function (point) {
    var interval = point && point.exercise && point.exercise.interval;
    var time = interval && interval.startTime;
    if (typeof time !== 'string') return;
    var at = Date.parse(time);
    if (!isFinite(at)) return;
    var day = new Date(at);
    day.setHours(0, 0, 0, 0);
    // Rounded days, so a daylight-saving week still lands on whole indices.
    var index = Math.round((day.getTime() - monday.getTime()) / DAY_MS);
    if (index < 0 || index > 6) return;
    mask |= 1 << index;
  });
  return { mask: mask, count: popcount(mask) };
}

/** Full device name, trimmed; empty when the point names no device. */
function pointDevice(point) {
  var device = point && point.dataSource && point.dataSource.device;
  var name = (device && device.displayName) || '';
  return String(name).trim();
}

/** Device behind a data point, trimmed for the watch's small string fields. */
function deviceName(point) {
  return pointDevice(point).slice(0, 20);
}

/** True when the point came from the chosen device, or when any device is accepted. */
function matchesDevice(point, device) {
  return !device || pointDevice(point) === device;
}

function latestHeartPoint(body, device) {
  var points = (body && body.dataPoints) || [];
  var latest = null;
  var latestTime = '';
  points.forEach(function (point) {
    var heartRate = point && point.heartRate;
    if (!heartRate || !matchesDevice(point, device)) return;
    var time = (heartRate.sampleTime && heartRate.sampleTime.physicalTime) || '';
    if (!latest || time > latestTime) {
      latest = point;
      latestTime = time;
    }
  });
  return latest;
}

function latestRestingPoint(body, device) {
  var points = (body && body.dataPoints) || [];
  var latest = null;
  var latestDate = -1;
  points.forEach(function (point) {
    var resting = point && point.dailyRestingHeartRate;
    var date = resting && resting.date;
    if (!date || !matchesDevice(point, device)) return;
    var value = date.year * 10000 + date.month * 100 + date.day;
    if (!latest || value > latestDate) {
      latest = point;
      latestDate = value;
    }
  });
  return latest;
}

/** Newest sample from [device]; no matching sample is no reading, never zero. */
function parseLatestHeartRate(body, device) {
  var latest = latestHeartPoint(body, device);
  return latest ? safeParse(latest.heartRate.beatsPerMinute) : null;
}

/** Device that supplied the newest matching heart-rate sample. */
function parseHeartSource(body, device) {
  var latest = latestHeartPoint(body, device);
  return latest ? deviceName(latest) : '';
}

/** The resting heart rate on the most recent matching date. */
function parseRestingHeartRate(body, device) {
  var latest = latestRestingPoint(body, device);
  return latest ? safeParse(latest.dailyRestingHeartRate.beatsPerMinute) : null;
}

/** Device that supplied the most recent matching resting value. */
function parseRestingSource(body, device) {
  var latest = latestRestingPoint(body, device);
  return latest ? deviceName(latest) : '';
}

/** Every distinct device name seen in the points, sorted for a stable settings list. */
function collectDevices(body) {
  var points = (body && body.dataPoints) || [];
  var seen = {};
  var names = [];
  points.forEach(function (point) {
    var name = pointDevice(point);
    if (!name || seen[name]) return;
    seen[name] = true;
    names.push(name);
  });
  return names.sort();
}

// ---------------------------------------------------------------- summary

/** Every metric at once; a failed metric is null and leaves the rest usable. */
async function loadSummary(token, now, settings) {
  var device = settings && settings.heartDevice ? settings.heartDevice : '';
  var rollup = {
    range: { start: { date: civilDate(now) }, end: { date: civilDate(now, 1) } },
    windowSizeDays: 1,
    pageSize: 1,
  };
  var hourly = hourlyStepsQuery(now);
  var results = await Promise.allSettled([
    apiRequest(token, 'POST', '/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp', rollup),
    apiRequest(token, 'POST', '/v4/users/me/dataTypes/active-zone-minutes/dataPoints:dailyRollUp', rollup),
    apiRequest(token, 'GET', sleepQuery(now)),
    apiRequest(token, 'GET', heartRateQuery(now)),
    apiRequest(token, 'GET', restingHeartRateQuery(now)),
    apiRequest(token, 'GET', spo2Query(now)),
    apiRequest(token, 'GET', sleepTemperatureQuery(now)),
    apiRequest(token, 'POST', rollupPath('distance'), rollup),
    apiRequest(token, 'POST', rollupPath('floors'), rollup),
    apiRequest(token, 'POST', rollupPath('active-minutes'), rollup),
    apiRequest(token, 'POST', rollupPath('total-calories'), rollup),
    apiRequest(token, 'GET', latestPath('respiratory-rate-sleep-summary')),
    apiRequest(token, 'GET', latestPath('daily-heart-rate-variability')),
    apiRequest(token, 'GET', latestPath('weight')),
    apiRequest(token, 'GET', latestPath('vo2-max')),
    apiRequest(token, 'GET', heartSeriesQuery(now)),
    apiRequest(token, 'POST', hourly.path, hourly.body),
    apiRequest(token, 'GET', exerciseDaysQuery(now)),
  ]);

  // The first five requests are the summary. SpO2 and skin temperature are extras: one of
  // them failing leaves the rest usable and does not mark the whole refresh stale.
  var CORE = 5;
  var answered = 0;
  var failed = false;
  var complete = true;
  var auth = false;
  var status = 0;
  var bodies = results.map(function (result, index) {
    var ok = result.status === 'fulfilled' && result.value.ok;
    if (!ok) complete = false;
    if (index >= CORE) return ok ? result.value.json : null;
    if (result.status !== 'fulfilled') {
      failed = true;
      return null;
    }
    if (ok) {
      answered += 1;
      return result.value.json;
    }
    failed = true;
    if (result.value.status === 401) auth = true;
    else if (result.value.status === 429 || !status) status = result.value.status;
    return null;
  });

  if (auth) throw { code: 'AUTH_REQUIRED' };
  if (!answered) throw { code: errorCodeFor(status) };

  // Device names are a union of what the watch has seen. An empty heart result refreshes
  // nothing, so it must not wipe the list the settings page already offers.
  var devices = bodies[3] ? collectDevices(bodies[3]) : [];
  if (devices.length) saveDevices(devices);

  var zones = parseActiveZoneParts(bodies[1]);
  var sleep = parseSleep(bodies[2]);
  var temperature = parseSleepTemperature(bodies[6]);
  var exercise = parseExerciseDays(bodies[17], now);
  var spo2Device = pointDevice((bodies[5] || {}).dataPoints && bodies[5].dataPoints[0]);
  var temperatureDevice = pointDevice(
    (bodies[6] || {}).dataPoints && bodies[6].dataPoints[0]);
  return {
    stale: failed,
    // Every request, core and optional, succeeded. Only then is detection trustworthy.
    complete: complete,
    values: {
      steps: parseSteps(bodies[0]),
      activeZoneMinutes: zones ? zones.total : null,
      zoneFatBurn: zones ? zones.fatBurn : null,
      zoneCardio: zones ? zones.cardio : null,
      zonePeak: zones ? zones.peak : null,
      sleepMinutes: sleep.minutes,
      sleepEfficiency: sleep.efficiency,
      sleepLight: sleep.stages.light,
      sleepDeep: sleep.stages.deep,
      sleepRem: sleep.stages.rem,
      sleepAwake: sleep.minutesAwake,
      latestHeartRate: parseLatestHeartRate(bodies[3], device),
      restingHeartRate: parseRestingHeartRate(bodies[4], device),
      heartSource: parseHeartSource(bodies[3], device),
      restingSource: parseRestingSource(bodies[4], device),
      // Only a fallback name for the provenance line; heart sources always win.
      vitalsSource: spo2Device || temperatureDevice,
      spo2: parseDailySpo2(bodies[5]),
      skinTemp: temperature.nightly,
      skinTempDelta: temperature.delta,
      distanceM: parseDistanceMetres(bodies[7]),
      floors: parseFloors(bodies[8]),
      activeMinutes: parseActiveMinutes(bodies[9]),
      calories: parseCalories(bodies[10]),
      respiratoryRate: parseRespiratoryRate(bodies[11]),
      hrv: parseHrv(bodies[12]),
      weightG: parseWeightGrams(bodies[13]),
      vo2Max: parseVo2Max(bodies[14]),
      heartSeries: parseHeartSeries(bodies[15], now, device),
      // Extras: a missing reading is null and never fails the summary.
      activeHours: parseHourlySteps(bodies[16], now),
      exerciseDays: exercise ? exercise.mask : null,
    },
  };
}

/** Which metrics the last successful fetch actually produced, in METRIC_KEYS shape. */
function detectMetrics(values) {
  return {
    distance: values.distanceM !== null && values.distanceM !== undefined,
    floors: values.floors !== null && values.floors !== undefined,
    active_minutes: values.activeMinutes !== null && values.activeMinutes !== undefined,
    calories: values.calories !== null && values.calories !== undefined,
    active_zone_minutes: values.activeZoneMinutes !== null &&
      values.activeZoneMinutes !== undefined,
    // Awake minutes alone is classic sleep, not a staged night.
    sleep_stages: known(values.sleepLight) || known(values.sleepDeep) ||
      known(values.sleepRem),
    sleep_awake: values.sleepAwake !== null && values.sleepAwake !== undefined,
    respiratory_rate: values.respiratoryRate !== null &&
      values.respiratoryRate !== undefined,
    spo2: values.spo2 !== null && values.spo2 !== undefined,
    skin_temp: values.skinTemp !== null && values.skinTemp !== undefined,
    resting_heart_rate: values.restingHeartRate !== null &&
      values.restingHeartRate !== undefined,
    hrv: values.hrv !== null && values.hrv !== undefined,
    weight: values.weightG !== null && values.weightG !== undefined,
    vo2_max: values.vo2Max !== null && values.vo2Max !== undefined,
    active_hours: values.activeHours !== null && values.activeHours !== undefined,
    exercise_days: values.exerciseDays !== null && values.exerciseDays !== undefined,
  };
}

function saveDetected(metrics) {
  try {
    localStorage.setItem(DETECTED_KEY, JSON.stringify(metrics));
  } catch (e) {}
}

/** Availability from the last parsed summary; empty until one has been stored. */
function readDetected() {
  var raw = null;
  try {
    raw = JSON.parse(localStorage.getItem(DETECTED_KEY));
  } catch (e) {
    raw = null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return normalizeMetrics(raw) || {};
}

/**
 * A first install has no metrics setting, so the first successful fetch fills it from what the
 * account actually returned. After that the object exists and the user's choice is never
 * touched again.
 */
function ensureMetrics(settings, values) {
  if (settings.metrics !== undefined) return settings;
  settings.metrics = detectMetrics(values);
  writeSettings(settings);
  return settings;
}

function numericProperty(value, unit, text) {
  return { numericValue: { value: value, unit: unit }, shortText: { text: text } };
}

function known(value) {
  return value !== null && value !== undefined;
}

/** The user's configured goal, never a Google value. */
function buildProperties(values, goal, status, updatedAtMs, hoursGoal) {
  var hoursToReach = hoursGoal || DEFAULT_ACTIVE_HOURS_GOAL;
  var properties = {};
  if (values.steps !== null) {
    properties.steps = numericProperty(values.steps, 'steps', thousands(values.steps));
  }
  properties.step_goal = numericProperty(goal, 'steps', thousands(goal));
  if (values.activeZoneMinutes !== null) {
    properties.active_zone_minutes = numericProperty(
      values.activeZoneMinutes, 'minutes', values.activeZoneMinutes + ' min');
  }
  // The split is what Fitbit actually counts: each zone's own minutes, not the weighted total.
  [['zone_fat_burn', 'zoneFatBurn'], ['zone_cardio', 'zoneCardio'],
    ['zone_peak', 'zonePeak']].forEach(function (pair) {
    var minutes = values[pair[1]];
    if (minutes !== null && minutes !== undefined) {
      properties[pair[0]] = numericProperty(minutes, 'minutes', minutes + 'm');
    }
  });
  if (values.sleepMinutes !== null) {
    properties.sleep_minutes = numericProperty(
      values.sleepMinutes, 'minutes', durationText(values.sleepMinutes));
  }
  if (values.sleepEfficiency !== null) {
    properties.sleep_efficiency = {
      numericValue: { value: values.sleepEfficiency, unit: 'percent', min: 0, max: 100 },
      shortText: { text: values.sleepEfficiency + '%' },
    };
  }
  ['sleep_light', 'sleep_deep', 'sleep_rem', 'sleep_awake'].forEach(function (name) {
    var key = name === 'sleep_light' ? 'sleepLight'
      : name === 'sleep_deep' ? 'sleepDeep'
      : name === 'sleep_rem' ? 'sleepRem' : 'sleepAwake';
    var minutes = values[key];
    if (minutes !== null && minutes !== undefined) {
      properties[name] = numericProperty(minutes, 'minutes', minutes + 'm');
    }
  });
  if (values.latestHeartRate !== null) {
    properties.latest_heart_rate = numericProperty(
      values.latestHeartRate, 'bpm', values.latestHeartRate + ' bpm');
  }
  if (values.restingHeartRate !== null) {
    properties.resting_heart_rate = numericProperty(
      values.restingHeartRate, 'bpm', values.restingHeartRate + ' bpm');
  }
  if (known(values.distanceM)) {
    var km = values.distanceM / 1000;
    properties.distance = {
      numericValue: { value: km, unit: 'kilometers' },
      shortText: { text: km.toFixed(1) + ' km' },
    };
  }
  if (known(values.floors)) {
    properties.floors = numericProperty(values.floors, 'floors', String(values.floors));
  }
  if (known(values.activeMinutes)) {
    properties.active_minutes = numericProperty(
      values.activeMinutes, 'minutes', values.activeMinutes + ' min');
  }
  if (known(values.calories)) {
    properties.calories = numericProperty(values.calories, 'kilocalories', values.calories + ' kcal');
  }
  if (known(values.respiratoryRate)) {
    properties.respiratory_rate = {
      numericValue: { value: values.respiratoryRate / 10, unit: 'breaths_per_minute' },
      shortText: { text: (values.respiratoryRate / 10).toFixed(1) + '/min' },
    };
  }
  if (Array.isArray(values.heartSeries) && values.heartSeries.some(function (bpm) { return bpm > 0; })) {
    properties.heart_series = { longText: { text: seriesHex(values.heartSeries) } };
  }
  if (known(values.hrv)) {
    properties.hrv = numericProperty(values.hrv, 'milliseconds', values.hrv + ' ms');
  }
  if (known(values.weightG)) {
    properties.weight = {
      numericValue: { value: values.weightG / 1000, unit: 'kilograms' },
      shortText: { text: (values.weightG / 1000).toFixed(1) + ' kg' },
    };
  }
  if (known(values.activeHours)) {
    properties.active_hours = {
      numericValue: { value: values.activeHours, unit: 'hours', min: 0, max: MAX_ACTIVE_HOURS },
      shortText: { text: values.activeHours + '/' + hoursToReach },
    };
    properties.active_hours_goal = {
      numericValue: { value: hoursToReach, unit: 'hours', max: MAX_ACTIVE_HOURS },
    };
  }
  if (known(values.exerciseDays)) {
    properties.exercise_days = {
      numericValue: { value: values.exerciseDays, unit: 'days', min: 0, max: 127 },
      shortText: { text: popcount(values.exerciseDays) + '/7' },
    };
  }
  if (known(values.vo2Max)) {
    properties.vo2_max = {
      numericValue: { value: values.vo2Max / 10, unit: 'ml/kg/min' },
      shortText: { text: (values.vo2Max / 10).toFixed(1) },
    };
  }
  if (values.spo2 !== null && values.spo2 !== undefined) {
    properties.spo2 = {
      numericValue: { value: values.spo2 / 10, unit: 'percent', min: 0, max: 100 },
      shortText: { text: (values.spo2 / 10).toFixed(1) + '%' },
    };
  }
  if (values.skinTemp !== null && values.skinTemp !== undefined) {
    properties.skin_temp = {
      numericValue: { value: values.skinTemp / 10, unit: 'celsius' },
      shortText: { text: (values.skinTemp / 10).toFixed(1) + '°C' },
    };
  }
  if (values.skinTempDelta !== null && values.skinTempDelta !== undefined) {
    properties.skin_temp_delta = {
      numericValue: { value: values.skinTempDelta / 10, unit: 'celsius' },
      shortText: {
        text: (values.skinTempDelta > 0 ? '+' : '') +
          (values.skinTempDelta / 10).toFixed(1) + '°',
      },
    };
  }
  if (values.heartSource) {
    properties.source = { shortText: { text: values.heartSource } };
  } else if (!values.restingSource && values.vitalsSource) {
    properties.source = { shortText: { text: values.vitalsSource } };
  }
  if (values.restingSource) {
    properties.resting_source = { shortText: { text: values.restingSource } };
  }
  properties.updated_at = {
    timestamp: { value: Math.floor(updatedAtMs / 1000) },
    shortText: { text: localTime(updatedAtMs) },
  };
  properties.status = { shortText: { text: status } };
  return properties;
}

function envelope(properties) {
  return {
    pluginUuid: PLUGIN_UUID,
    validUntilMs: Date.now() + CACHE_TTL_MS,
    instances: [{ instanceId: 'current', properties: properties }],
  };
}

function stepGoal() {
  var goal = Number(localStorage.getItem(GOAL_KEY));
  return Number.isSafeInteger(goal) && goal >= MIN_GOAL && goal <= MAX_GOAL ? goal : DEFAULT_GOAL;
}

function summaryText(values) {
  if (values.steps === null) return 'Refreshed Google Health data.';
  return 'Refreshed: ' + thousands(values.steps) + ' steps today.';
}

// ---------------------------------------------------------------- handlers

if (typeof Pebble !== 'undefined') {
  Pebble.registerSourceHandler(async function (request, respond) {
    var token = '';
    try {
      token = await ensureAccessToken();
    } catch (e) {
      token = '';
    }
    if (!token) {
      respond.error('AUTH_REQUIRED');
      return;
    }

    var now = Date.now();
    var settings = readSettings();
    var key = cacheKey(now, settings.heartDevice);
    var cached = getCached(key, now, false);
    if (cached) {
      // Cached readings skip the API, so remember the devices they came from here.
      addDevice(cached.values.heartSource);
      addDevice(cached.values.restingSource);
      // The goal is rebuilt from its current setting; the readings are as cached.
      var age = now - cached.updatedAtMs;
      var cachedStatus = age > STALE_MS ? 'stale' : 'ok';
      respond.data(envelope(buildProperties(cached.values, stepGoal(), cachedStatus,
        cached.updatedAtMs, settings.activeHoursGoal)));
      return;
    }

    try {
      var summary = await loadSummary(token, now, settings);
      // Detection runs on a fresh, fully answered fetch only. Anything less leaves metrics
      // undefined so the next refresh retries.
      if (summary.complete) {
        ensureMetrics(settings, summary.values);
        saveDetected(detectMetrics(summary.values));
      }
      var properties = buildProperties(summary.values, stepGoal(), summary.stale ? 'stale' : 'ok',
        now, settings.activeHoursGoal);
      if (!summary.stale) cacheWrite(key, { values: summary.values, updatedAtMs: now }, now);
      respond.data(envelope(properties));
    } catch (error) {
      respond.error((error && error.code) || 'UNKNOWN');
    }
  });

  Pebble.registerActionHandler(async function (request, respond) {
    if (request.action !== 'refresh') {
      respond.error('INVALID_REQUEST', 'Unsupported Google Health action.');
      return;
    }
    var token = '';
    try {
      token = await ensureAccessToken();
    } catch (e) {
      token = '';
    }
    if (!token) {
      respond.error('AUTH_REQUIRED', 'Connect Google Health in settings.');
      return;
    }

    var now = Date.now();
    var settings = readSettings();
    try {
      var summary = await loadSummary(token, now, settings);
      if (summary.complete) {
        ensureMetrics(settings, summary.values);
        saveDetected(detectMetrics(summary.values));
      }
      if (!summary.stale) {
        cacheWrite(cacheKey(now, settings.heartDevice), { values: summary.values, updatedAtMs: now }, now);
      }
      // Subscribers get the new readings now rather than at their next interval.
      Pebble.refreshSources([SOURCE]);
      respond.ok({ text: summaryText(summary.values), refreshed: [SOURCE] });
    } catch (error) {
      respond.error((error && error.code) || 'UNKNOWN', 'Google Health refresh failed.');
    }
  });

  async function statusReply() {
    var connected = false;
    try {
      connected = (await secureItem(TOKEN_KEY)).length > 0;
    } catch (e) {}
    var expiresAt = Number(localStorage.getItem(EXPIRES_KEY));
    // Settings can be opened before the first refresh, leaving the device list empty.
    // One heart sample list fills it; the result is remembered for next time.
    if (connected && !readDevices().length) {
      try {
        var token = await ensureAccessToken();
        if (token) {
          var result = await apiRequest(token, 'GET', heartRateQuery(Date.now()));
          var names = result.ok ? collectDevices(result.json) : [];
          if (names.length) saveDevices(names);
        }
      } catch (e) {}
    }
    return {
      connected: connected,
      expiresAt: isFinite(expiresAt) && expiresAt > 0 ? expiresAt : null,
      stepGoal: stepGoal(),
      settings: readSettings(),
      devices: readDevices(),
      detected: readDetected(),
    };
  }

  function pushStatus() {
    if (typeof Pebble.sendConfigMessage !== 'function') return;
    statusReply().then(function (reply) { Pebble.sendConfigMessage(reply); }, function () {});
  }

  Pebble.registerConfigHandler(async function (message, respond) {
    switch (message && message.type) {
      case 'connect': {
        var bundle;
        try {
          bundle = await Pebble.oauth.authorize(OAUTH_SLUG);
        } catch (error) {
          respond({ connected: false, error: 'Could not connect Google Health.' });
          return;
        }
        try {
          await saveTokenBundle(bundle);
        } catch (error) {
          respond({ connected: false, error: 'Google returned no access token.' });
          return;
        }
        clearCache();
        Pebble.refreshSources([SOURCE]);
        respond({ connected: true, stepGoal: stepGoal() });
        pushStatus();
        return;
      }

      case 'disconnect':
        await clearTokens();
        clearCache();
        Pebble.refreshSources([SOURCE]);
        respond({ connected: false, stepGoal: stepGoal() });
        pushStatus();
        return;

      case 'setGoal': {
        var goal = Number(message.value);
        if (!Number.isSafeInteger(goal) || goal < MIN_GOAL || goal > MAX_GOAL) {
          respond({
            connected: (await statusReply()).connected,
            stepGoal: stepGoal(),
            error: 'Step goal must be a whole number between 1000 and 100000.',
          });
          return;
        }
        localStorage.setItem(GOAL_KEY, String(goal));
        Pebble.refreshSources([SOURCE]);
        respond({ connected: (await statusReply()).connected, stepGoal: goal });
        pushStatus();
        return;
      }

      case 'setSettings': {
        if (!message.settings || typeof message.settings !== 'object') {
          respond({ ok: false, error: 'Invalid settings.' });
          return;
        }
        var saved;
        try {
          saved = normalizeSettings(message.settings);
          writeSettings(saved);
        } catch (error) {
          respond({ ok: false, error: 'Could not save settings.' });
          return;
        }
        // A cached summary belongs to the old filter; drop it and refetch now.
        clearCache();
        Pebble.refreshSources([SOURCE]);
        respond({ ok: true, settings: saved });
        return;
      }

      case 'status':
      default:
        respond(await statusReply());
    }
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    PLUGIN_UUID: PLUGIN_UUID,
    SOURCE: SOURCE,
    safeParse: safeParse,
    localDate: localDate,
    shouldRefresh: shouldRefresh,
    normalizeSettings: normalizeSettings,
    readSettings: readSettings,
    writeSettings: writeSettings,
    pageOrderText: pageOrderText,
    flagsValue: flagsValue,
    themeValue: themeValue,
    textSizeValue: textSizeValue,
    fontValue: fontValue,
    accentValue: accentValue,
    swipeValue: swipeValue,
    tapValue: tapValue,
    unitsValue: unitsValue,
    METRIC_KEYS: METRIC_KEYS,
    normalizeMetrics: normalizeMetrics,
    metricsMask: metricsMask,
    readDevices: readDevices,
    saveDevices: saveDevices,
    collectDevices: collectDevices,
    cacheKey: cacheKey,
    getCached: getCached,
    cacheWrite: cacheWrite,
    errorCodeFor: errorCodeFor,
    heartRateQuery: heartRateQuery,
    heartSeriesQuery: heartSeriesQuery,
    restingHeartRateQuery: restingHeartRateQuery,
    spo2Query: spo2Query,
    sleepTemperatureQuery: sleepTemperatureQuery,
    parseSteps: parseSteps,
    parseActiveZoneMinutes: parseActiveZoneMinutes,
    parseActiveZoneParts: parseActiveZoneParts,
    parseSleep: parseSleep,
    parseDailySpo2: parseDailySpo2,
    parseSleepTemperature: parseSleepTemperature,
    parseDistanceMetres: parseDistanceMetres,
    parseFloors: parseFloors,
    parseActiveMinutes: parseActiveMinutes,
    parseCalories: parseCalories,
    parseRespiratoryRate: parseRespiratoryRate,
    parseHrv: parseHrv,
    parseWeightGrams: parseWeightGrams,
    parseVo2Max: parseVo2Max,
    parseHourlySteps: parseHourlySteps,
    parseExerciseDays: parseExerciseDays,
    hourlyStepsQuery: hourlyStepsQuery,
    exerciseDaysQuery: exerciseDaysQuery,
    detectMetrics: detectMetrics,
    parseLatestHeartRate: parseLatestHeartRate,
    parseRestingHeartRate: parseRestingHeartRate,
    parseHeartSeries: parseHeartSeries,
    seriesHex: seriesHex,
    parseHeartSource: parseHeartSource,
    parseRestingSource: parseRestingSource,
    buildProperties: buildProperties,
    envelope: envelope,
  };
}
