// PKJS bridge: subscribes to the Google Health plugin source and forwards one compact
// summary to the C watchapp over AppMessage. No network calls and no token access here —
// the plugin owns both.

var APP_UUID = '35824d8f-34cc-4aec-baba-dbda9c043abc';
var CACHE_KEY = 'gh.lastAppMessage';
var SETTINGS_KEY = 'gh.settings';
var DETAIL_MAX = 60;
var RETRY_MS = 3000;

// Mirrors the plugin's settings contract, which lives under the same localStorage key.
var PAGE_IDS = ['overview', 'today', 'sleep', 'heart'];
var PAGE_LETTER = { overview: 'O', today: 'T', sleep: 'S', heart: 'H' };
var THEMES = ['auto', 'dark', 'light'];
var ACCENTS = ['auto', 'white', 'green', 'orange', 'blue', 'pink'];
var SWIPES = ['horizontal', 'vertical', 'both'];
var TAPS = ['bottom', 'anywhere', 'off'];
var UNITS = ['auto', 'metric', 'imperial'];
var TEXTS = ['compact', 'regular', 'large'];
var FONTS = ['leco', 'bitham', 'roboto'];
// gh.settings.metrics keys, in EnabledMask bit order (must match the plugin and storage.h).
var METRIC_KEYS = [
  'distance', 'floors', 'active_minutes', 'calories', 'active_zone_minutes',
  'sleep_stages', 'sleep_awake', 'respiratory_rate', 'spo2', 'skin_temp',
  'resting_heart_rate', 'hrv', 'weight', 'vo2_max',
  'active_hours', 'exercise_days',
];

// The watch stores these as tenths of a unit, and -1 means unknown. A tenths field that is
// missing goes out as -1 too, except the temperature delta where -1 is a real reading.
var INT16_MIN = -32768;

// Property name -> AppMessage key. A value that is missing or not a finite number goes out
// as -1, so zero stays a real measurement.
var NUMERIC = {
  steps: 'Steps',
  step_goal: 'StepGoal',
  active_zone_minutes: 'ActiveZoneMinutes',
  zone_fat_burn: 'ZoneFatBurn',
  zone_cardio: 'ZoneCardio',
  zone_peak: 'ZonePeak',
  sleep_minutes: 'SleepMinutes',
  sleep_efficiency: 'SleepEfficiency',
  latest_heart_rate: 'LatestHeartRate',
  resting_heart_rate: 'RestingHeartRate',
  sleep_light: 'SleepLight',
  sleep_deep: 'SleepDeep',
  sleep_rem: 'SleepRem',
  sleep_awake: 'SleepAwake',
  floors: 'Floors',
  active_minutes: 'ActiveMinutes',
  calories: 'Calories',
  hrv: 'Hrv',
  active_hours: 'ActiveHours',
  active_hours_goal: 'ActiveHoursGoal',
  exercise_days: 'ExerciseDays',
};

// Property name -> AppMessage key for a value the watch wants in tenths.
var TENTHS = {
  spo2: 'Spo2',
  skin_temp: 'SkinTemp',
  skin_temp_delta: 'SkinTempDelta',
  respiratory_rate: 'Respiratory',
  vo2_max: 'Vo2Max',
};

// Property name -> AppMessage key for a value the watch wants in thousandths.
var THOUSANDTHS = {
  distance: 'DistanceM',
  weight: 'WeightG',
};

var STRINGS = {
  source: 'Source',
  resting_source: 'RestingSource',
};

var last = load();
var subscription = null;
var seq = 0;
var refreshing = false;

function load() {
  try {
    var raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function persist(payload) {
  last = payload;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
  } catch (e) {}
}

function isNumber(value) {
  return typeof value === 'number' && isFinite(value);
}

function validPages(pages) {
  if (!Array.isArray(pages) || pages.length !== PAGE_IDS.length) return false;
  var seen = {};
  for (var i = 0; i < pages.length; i += 1) {
    if (PAGE_IDS.indexOf(pages[i]) < 0 || seen[pages[i]]) return false;
    seen[pages[i]] = true;
  }
  return true;
}

function readSettings() {
  var raw = null;
  try {
    raw = JSON.parse(localStorage.getItem(SETTINGS_KEY));
  } catch (e) {
    raw = null;
  }
  if (!raw || typeof raw !== 'object') raw = {};
  return {
    pages: validPages(raw.pages) ? raw.pages : PAGE_IDS,
    dots: typeof raw.dots === 'boolean' ? raw.dots : true,
    time: typeof raw.time === 'boolean' ? raw.time : true,
    battery: typeof raw.battery === 'boolean' ? raw.battery : true,
    theme: THEMES.indexOf(raw.theme) >= 0 ? raw.theme : 'auto',
    accent: ACCENTS.indexOf(raw.accent) >= 0 ? raw.accent : 'auto',
    textSize: TEXTS.indexOf(raw.textSize) >= 0 ? raw.textSize : 'regular',
    font: FONTS.indexOf(raw.font) >= 0 ? raw.font : 'bitham',
    swipe: SWIPES.indexOf(raw.swipe) >= 0 ? raw.swipe : 'horizontal',
    tap: TAPS.indexOf(raw.tap) >= 0 ? raw.tap : 'bottom',
    units: UNITS.indexOf(raw.units) >= 0 ? raw.units : 'auto',
    metrics: normalizeMetrics(raw.metrics),
  };
}

/** Undefined stays undefined so the plugin's first-fetch detection still applies. */
function normalizeMetrics(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  var metrics = {};
  METRIC_KEYS.forEach(function (key) {
    metrics[key] = raw[key] === true;
  });
  return metrics;
}

/** EnabledMask bit order follows METRIC_KEYS. */
function metricsMask(metrics) {
  var mask = 0;
  if (!metrics || typeof metrics !== 'object') return 0;
  METRIC_KEYS.forEach(function (key, index) {
    if (metrics[key] === true) mask |= 1 << index;
  });
  return mask;
}

/** PageOrder, Flags, Theme, Accent, Swipe and Tap go with every message, so a restart
 *  restores them. */
function settingsPayload() {
  var settings = readSettings();
  var order = '';
  for (var i = 0; i < settings.pages.length; i += 1) order += PAGE_LETTER[settings.pages[i]];
  return {
    PageOrder: order,
    Flags: (settings.dots ? 1 : 0) | (settings.time ? 2 : 0) | (settings.battery ? 4 : 0),
    Theme: THEMES.indexOf(settings.theme),
    Accent: ACCENTS.indexOf(settings.accent),
    TextSize: TEXTS.indexOf(settings.textSize),
    Font: FONTS.indexOf(settings.font),
    Swipe: SWIPES.indexOf(settings.swipe),
    Tap: TAPS.indexOf(settings.tap),
    Units: UNITS.indexOf(settings.units),
    EnabledMask: metricsMask(settings.metrics),
  };
}

function withSettings(payload) {
  var settings = settingsPayload();
  Object.keys(settings).forEach(function (key) {
    payload[key] = settings[key];
  });
  return payload;
}

/** Prefer the instance the plugin names "current"; fall back to the first one it sent. */
function instanceOf(envelope) {
  var instances = (envelope && envelope.instances) || [];
  for (var i = 0; i < instances.length; i++) {
    if (instances[i].instanceId === 'current') return instances[i];
  }
  return instances[0] || null;
}

function reading(properties, name) {
  var numeric = (properties[name] || {}).numericValue;
  return numeric && isNumber(numeric.value) ? Math.round(numeric.value) : -1;
}

/** The same reading scaled, or [missing] when the property is absent. */
function readingScaled(properties, name, scale, missing) {
  var numeric = (properties[name] || {}).numericValue;
  return numeric && isNumber(numeric.value) ? Math.round(numeric.value * scale) : missing;
}

// The plugin sends today's hourly averages as 48 hex characters; the watch takes a byte array.
var SERIES_HOURS = 24;

function seriesBytes(properties) {
  var long = (properties.heart_series || {}).longText;
  var hex = long && typeof long.text === 'string' ? long.text : '';
  if (hex.length !== SERIES_HOURS * 2) return null;
  var bytes = [];
  for (var i = 0; i < SERIES_HOURS; i += 1) {
    var value = parseInt(hex.substr(i * 2, 2), 16);
    if (!isFinite(value)) return null;
    bytes.push(value);
  }
  return bytes;
}

function dataPayload(properties) {
  var payload = {};
  Object.keys(NUMERIC).forEach(function (name) {
    payload[NUMERIC[name]] = reading(properties, name);
  });
  Object.keys(TENTHS).forEach(function (name) {
    payload[TENTHS[name]] = readingScaled(
      properties, name, 10, name === 'skin_temp_delta' ? INT16_MIN : -1);
  });
  Object.keys(THOUSANDTHS).forEach(function (name) {
    payload[THOUSANDTHS[name]] = readingScaled(properties, name, 1000, -1);
  });
  var updated = (properties.updated_at || {}).timestamp;
  payload.UpdatedAt = updated && isNumber(updated.value)
    ? Math.round(updated.value)
    : (last && last.UpdatedAt) || 0;
  Object.keys(STRINGS).forEach(function (name) {
    var short = (properties[name] || {}).shortText;
    payload[STRINGS[name]] = short && typeof short.text === 'string' ? short.text : '';
  });
  var status = (properties.status || {}).shortText;
  var text = status && status.text;
  payload.Status = text === 'ok' || text === 'stale' ? text : 'stale';
  var series = seriesBytes(properties);
  if (series) payload.HeartSeries = series;
  return payload;
}

function statusFor(code) {
  if (code === 'AUTH_REQUIRED' || code === 'PERMISSION_DENIED') return 'auth';
  if (/NETWORK|OFFLINE|CONNECTION/i.test(code)) return 'offline';
  return 'error';
}

function detailFor(code) {
  if (code === 'PLUGIN_UNAVAILABLE') return 'Install the Google Health plugin';
  if (code === 'UNSUPPORTED') return 'Update the Pebble app';
  return code.slice(0, DETAIL_MAX);
}

/**
 * An error keeps the numbers from the last payload so the watch goes on showing the last good
 * summary, and takes the timestamp with it. Nothing is invented: with no cache it is all -1.
 */
function errorPayload(err) {
  var code = String((err && err.code) || err || 'UNKNOWN');
  var cached = last || {};
  var payload = {
    UpdatedAt: cached.UpdatedAt || 0,
    Status: statusFor(code),
    StatusDetail: detailFor(code),
  };
  Object.keys(NUMERIC).forEach(function (name) {
    var value = cached[NUMERIC[name]];
    payload[NUMERIC[name]] = isNumber(value) ? value : -1;
  });
  Object.keys(TENTHS).forEach(function (name) {
    var value = cached[TENTHS[name]];
    payload[TENTHS[name]] = isNumber(value)
      ? value
      : (name === 'skin_temp_delta' ? INT16_MIN : -1);
  });
  Object.keys(THOUSANDTHS).forEach(function (name) {
    var value = cached[THOUSANDTHS[name]];
    payload[THOUSANDTHS[name]] = isNumber(value) ? value : -1;
  });
  Object.keys(STRINGS).forEach(function (name) {
    payload[STRINGS[name]] = cached[STRINGS[name]] || '';
  });
  return payload;
}

function deliver(payload, ticket, retry) {
  // Cached payloads come back from JSON as plain arrays; AppMessage wants typed bytes.
  if (Array.isArray(payload.HeartSeries)) payload.HeartSeries = new Uint8Array(payload.HeartSeries);
  Pebble.sendAppMessage(payload, function () {}, function () {
    // The watch is often still starting up on launch. One retry covers that; a fixed number
    // of attempts keeps a dead watch from turning into a retry loop.
    if (!retry || ticket !== seq) return;
    setTimeout(function () {
      if (ticket === seq) deliver(payload, ticket, false);
    }, RETRY_MS);
  });
}

function send(payload) {
  seq += 1;
  deliver(payload, seq, true);
}

/** Settings ride along with every payload; with no cached data they still reach the watch. */
function sendLast() {
  if (last) {
    send(withSettings(last));
    return;
  }
  send(settingsPayload());
}

function onData(envelope) {
  var instance = instanceOf(envelope);
  if (!instance) return;
  persist(dataPayload(instance.properties || {}));
  sendLast();
}

function onError(err) {
  persist(errorPayload(err));
  sendLast();
}

function subscribe() {
  // The plugin API needs a current Pebble mobile app. Older apps lack it, and calling
  // subscribeToSource there would throw and kill the JS app, so report instead.
  if (typeof Pebble.subscribeToSource !== 'function') {
    persist(errorPayload('UNSUPPORTED'));
    sendLast();
    return;
  }
  if (subscription) {
    try {
      subscription.unsubscribe();
    } catch (e) {}
    subscription = null;
  }
  subscription = Pebble.subscribeToSource({
    category: 'googlehealth',
    item: 'summary',
    plugin: APP_UUID,
    properties: [
      'steps',
      'step_goal',
      'active_zone_minutes',
      'zone_fat_burn',
      'zone_cardio',
      'zone_peak',
      'sleep_minutes',
      'sleep_efficiency',
      'sleep_light',
      'sleep_deep',
      'sleep_rem',
      'sleep_awake',
      'latest_heart_rate',
      'resting_heart_rate',
      'spo2',
      'skin_temp',
      'skin_temp_delta',
      'distance',
      'floors',
      'active_minutes',
      'calories',
      'respiratory_rate',
      'hrv',
      'heart_series',
      'weight',
      'vo2_max',
      'active_hours',
      'active_hours_goal',
      'exercise_days',
      'updated_at',
      'status',
      'source',
      'resting_source',
    ],
    onData: onData,
    onError: onError,
  });
}

/** The subscription carries the fresh data after a successful refresh, so only a failure
 *  needs a message of its own. */
function refresh() {
  if (refreshing) return;
  refreshing = true;
  var pending;
  try {
    pending = Pebble.invokeAction({ plugin: APP_UUID, action: 'refresh', args: {} });
  } catch (err) {
    refreshing = false;
    persist(errorPayload(err));
    sendLast();
    return;
  }
  pending.then(
    function (result) {
      refreshing = false;
      if (result && result.ok === false) {
        persist(errorPayload(result.code || 'UNKNOWN'));
        sendLast();
      }
    },
    function (err) {
      refreshing = false;
      persist(errorPayload(err));
      sendLast();
    }
  );
}

Pebble.addEventListener('ready', function () {
  sendLast();
  subscribe();
});

Pebble.addEventListener('appmessage', function (e) {
  var payload = e.payload || {};
  if (payload.Request === 1) {
    sendLast();
    return;
  }
  if (payload.Refresh === 1) refresh();
});
