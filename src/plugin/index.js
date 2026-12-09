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
var DEVICES_KEY = 'gh.devices';
var CACHE_PREFIX = 'gh.summary:';

var PAGE_IDS = ['today', 'sleep', 'heart'];
var PAGE_LETTER = { today: 'T', sleep: 'S', heart: 'H' };
var THEMES = ['auto', 'dark', 'light'];
var ACCENTS = ['auto', 'white', 'green', 'orange', 'blue', 'pink'];
var SWIPES = ['horizontal', 'vertical', 'both'];
var TAPS = ['bottom', 'anywhere', 'off'];
var DEVICE_MAX = 40;

var DAY_MS = 24 * 60 * 60 * 1000;
var CACHE_TTL_MS = 5 * 60 * 1000;
var STALE_MS = 15 * 60 * 1000;
var REFRESH_MARGIN_MS = 60 * 1000;
var DEFAULT_GOAL = 10000;
var MIN_GOAL = 1000;
var MAX_GOAL = 100000;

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
    heartDevice: typeof source.heartDevice === 'string'
      ? source.heartDevice.trim().slice(0, DEVICE_MAX)
      : '',
    swipe: SWIPES.indexOf(source.swipe) >= 0 ? source.swipe : 'horizontal',
    tap: TAPS.indexOf(source.tap) >= 0 ? source.tap : 'bottom',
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

function swipeValue(settings) {
  var index = SWIPES.indexOf(settings.swipe);
  return index >= 0 ? index : 0;
}

function tapValue(settings) {
  var index = TAPS.indexOf(settings.tap);
  return index >= 0 ? index : 0;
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
  if (status === 401 || status === 403) return 'AUTH_REQUIRED';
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

function restingHeartRateQuery(now) {
  var filter = 'daily_resting_heart_rate.date >= "' + localDate(now - 6 * DAY_MS) + '"';
  return '/v4/users/me/dataTypes/daily-resting-heart-rate/dataPoints?filter=' +
    encodeURIComponent(filter) + '&pageSize=7';
}

// ---------------------------------------------------------------- parsing

/** Today's step total from the daily rollup. */
function parseSteps(body) {
  var point = body && Array.isArray(body.rollupDataPoints) && body.rollupDataPoints[0];
  return point && point.steps ? safeParse(point.steps.countSum) : null;
}

/** The three active-zone sums added up; any missing zone counts as none, all missing is no reading. */
function parseActiveZoneMinutes(body) {
  var point = body && Array.isArray(body.rollupDataPoints) && body.rollupDataPoints[0];
  var zones = point && point.activeZoneMinutes;
  if (!zones) return null;
  var total = 0;
  var found = false;
  ['sumInFatBurnHeartZone', 'sumInCardioHeartZone', 'sumInPeakHeartZone'].forEach(function (name) {
    var minutes = safeParse(zones[name]);
    if (minutes !== null) {
      total += minutes;
      found = true;
    }
  });
  return found ? total : null;
}

/** Minutes asleep and efficiency from the most recent reconciled sleep. */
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
  if (!latest) return { minutes: null, efficiency: null };
  var summary = latest.summary || {};
  var minutes = safeParse(summary.minutesAsleep);
  var period = safeParse(summary.minutesInSleepPeriod);
  var efficiency = null;
  if (minutes !== null && period !== null && period > 0) {
    efficiency = Math.min(100, Math.max(0, Math.round(minutes / period * 100)));
  }
  return { minutes: minutes, efficiency: efficiency };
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
  var results = await Promise.allSettled([
    apiRequest(token, 'POST', '/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp', rollup),
    apiRequest(token, 'POST', '/v4/users/me/dataTypes/active-zone-minutes/dataPoints:dailyRollUp', rollup),
    apiRequest(token, 'GET', sleepQuery(now)),
    apiRequest(token, 'GET', heartRateQuery(now)),
    apiRequest(token, 'GET', restingHeartRateQuery(now)),
  ]);

  var answered = 0;
  var failed = false;
  var auth = false;
  var status = 0;
  var bodies = results.map(function (result) {
    if (result.status !== 'fulfilled') {
      failed = true;
      return null;
    }
    if (result.value.ok) {
      answered += 1;
      return result.value.json;
    }
    failed = true;
    if (result.value.status === 401 || result.value.status === 403) auth = true;
    else if (result.value.status === 429 || !status) status = result.value.status;
    return null;
  });

  if (auth) throw { code: 'AUTH_REQUIRED' };
  if (!answered) throw { code: errorCodeFor(status) };

  // A failed heart-rate request must not erase the devices the settings page already offers.
  if (bodies[3]) saveDevices(collectDevices(bodies[3]));

  var sleep = parseSleep(bodies[2]);
  return {
    stale: failed,
    values: {
      steps: parseSteps(bodies[0]),
      activeZoneMinutes: parseActiveZoneMinutes(bodies[1]),
      sleepMinutes: sleep.minutes,
      sleepEfficiency: sleep.efficiency,
      latestHeartRate: parseLatestHeartRate(bodies[3], device),
      restingHeartRate: parseRestingHeartRate(bodies[4], device),
      heartSource: parseHeartSource(bodies[3], device),
      restingSource: parseRestingSource(bodies[4], device),
    },
  };
}

function numericProperty(value, unit, text) {
  return { numericValue: { value: value, unit: unit }, shortText: { text: text } };
}

/** The user's configured goal, never a Google value. */
function buildProperties(values, goal, status, updatedAtMs) {
  var properties = {};
  if (values.steps !== null) {
    properties.steps = numericProperty(values.steps, 'steps', thousands(values.steps));
  }
  properties.step_goal = numericProperty(goal, 'steps', thousands(goal));
  if (values.activeZoneMinutes !== null) {
    properties.active_zone_minutes = numericProperty(
      values.activeZoneMinutes, 'minutes', values.activeZoneMinutes + ' min');
  }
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
  if (values.latestHeartRate !== null) {
    properties.latest_heart_rate = numericProperty(
      values.latestHeartRate, 'bpm', values.latestHeartRate + ' bpm');
  }
  if (values.restingHeartRate !== null) {
    properties.resting_heart_rate = numericProperty(
      values.restingHeartRate, 'bpm', values.restingHeartRate + ' bpm');
  }
  if (values.heartSource) properties.source = { shortText: { text: values.heartSource } };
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
      // The goal is rebuilt from its current setting; the readings are as cached.
      var age = now - cached.updatedAtMs;
      var cachedStatus = age > STALE_MS ? 'stale' : 'ok';
      respond.data(envelope(buildProperties(cached.values, stepGoal(), cachedStatus, cached.updatedAtMs)));
      return;
    }

    try {
      var summary = await loadSummary(token, now, settings);
      var properties = buildProperties(summary.values, stepGoal(), summary.stale ? 'stale' : 'ok', now);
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
    return {
      connected: connected,
      expiresAt: isFinite(expiresAt) && expiresAt > 0 ? expiresAt : null,
      stepGoal: stepGoal(),
      settings: readSettings(),
      devices: readDevices(),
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
    accentValue: accentValue,
    swipeValue: swipeValue,
    tapValue: tapValue,
    readDevices: readDevices,
    saveDevices: saveDevices,
    collectDevices: collectDevices,
    cacheKey: cacheKey,
    getCached: getCached,
    cacheWrite: cacheWrite,
    errorCodeFor: errorCodeFor,
    heartRateQuery: heartRateQuery,
    restingHeartRateQuery: restingHeartRateQuery,
    parseSteps: parseSteps,
    parseActiveZoneMinutes: parseActiveZoneMinutes,
    parseSleep: parseSleep,
    parseLatestHeartRate: parseLatestHeartRate,
    parseRestingHeartRate: parseRestingHeartRate,
    parseHeartSource: parseHeartSource,
    parseRestingSource: parseRestingSource,
    buildProperties: buildProperties,
    envelope: envelope,
  };
}
