// PKJS bridge: subscribes to the Google Health plugin source and forwards one compact
// summary to the C watchapp over AppMessage. No network calls and no token access here —
// the plugin owns both.

var APP_UUID = '35824d8f-34cc-4aec-baba-dbda9c043abc';
var CACHE_KEY = 'gh.lastAppMessage';
var SETTINGS_KEY = 'gh.settings';
var WATCH_INTERNAL_KEY = 'gh.watchInternal';
// The watch keeps StatusDetail in a 40-byte buffer: 39 characters plus the terminator.
var DETAIL_MAX = 39;
var RETRY_MS = 3000;
var DEDUPE_MS = 2000;
// The Pebble app abandons a plugin action at 20 seconds; wait slightly longer so its
// own timeout reply arrives first.
var ACTION_TIMEOUT_MS = 25000;

// Mirrors the plugin's settings contract, which lives under the same localStorage key.
var PAGE_IDS = ['overview', 'today', 'sleep', 'heart', 'body', 'battery', 'workouts'];
var PAGE_LETTER = { overview: 'O', today: 'T', sleep: 'S', heart: 'H', body: 'Y', battery: 'B', workouts: 'W' };
var LEGACY_PAGE_IDS = ['overview', 'today', 'sleep', 'heart'];
var OVERVIEW_DEFAULT = 'SLHAUF';
var OVERVIEW_ROWS = 'SLHAUFCZEWDORTMVGYB';
var OVERVIEW_MAX = 10;
var THEMES = ['auto', 'dark', 'light'];
var ACCENTS = ['auto', 'white', 'green', 'orange', 'blue', 'pink'];
var SWIPES = ['horizontal', 'vertical', 'both'];
var TAPS = ['bottom', 'anywhere', 'off'];
var UNITS = ['auto', 'metric', 'imperial'];
var TEXTS = ['compact', 'regular', 'large', 'xlarge', 'huge'];
var FONTS = ['leco', 'bitham', 'roboto'];
// gh.settings.metrics keys, in EnabledMask bit order (must match the plugin and storage.h).
var METRIC_KEYS = [
  'distance', 'floors', 'active_minutes', 'calories', 'active_zone_minutes',
  'sleep_stages', 'sleep_awake', 'respiratory_rate', 'spo2', 'skin_temp',
  'resting_heart_rate', 'hrv', 'weight', 'vo2_max',
  'active_hours', 'exercise_days',
];

// Per-page headline stats; the watch stores packed nibble values.
var PAGE_STATS = {
  today: ['steps', 'distance', 'floors', 'active_minutes', 'calories', 'active_zone_minutes', 'active_hours'],
  sleep: ['sleep', 'efficiency', 'sleep_awake', 'respiratory_rate', 'spo2', 'skin_temp', 'skin_temp_delta'],
  heart: ['bpm', 'resting_heart_rate', 'hrv'],
  body: ['weight', 'vo2_max'],
};
var PAGE_STAT_DEFAULTS = { today: 'steps', sleep: 'sleep', heart: 'bpm', body: 'weight' };
var PAGE_STAT_KEYS = ['today', 'sleep', 'heart', 'body'];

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
  battery_level: 'BatteryLevel',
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
  battery_status: 'BatteryStatus',
  battery_name: 'BatteryName',
};

var last = load();
// True once the shared cache is believed to hold [last]: loaded from there, or a write
// storage accepted. A refused write leaves the flag as it was, so a payload memory alone
// holds is never dropped by the absence check, while a plugin-side removal of a cache
// that did hold the payload still is.
var cacheHoldsLast = last !== null;
var subscription = null;
var seq = 0;
var refreshing = false;
// Dedupe state: lastSent holds the payload that actually reached the watch, pendingSend the one
// in flight. A failed delivery leaves neither behind, so the next send goes out again.
var lastSent = { key: '', at: 0 };
var pendingSend = '';
// The settings page numbers its clears, so a retried older one cannot undo a newer one.
var clearSeq = 0;
var clearedAtMs = 0;
try {
  var storedClearSeq = parseInt(localStorage.getItem('gh.clearSeq'), 10);
  if (storedClearSeq > 0) clearSeq = storedClearSeq;
  var storedClearedAt = parseInt(localStorage.getItem('gh.clearedAtMs'), 10);
  if (storedClearedAt > 0) clearedAtMs = storedClearedAt;
} catch (e) {}

function load() {
  try {
    var raw = localStorage.getItem(CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

/** Writes the shared cache; false when storage refused it. */
function writeCache(payload) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * True while the persisted key still exists, so a clear by another part is noticed. A read that
 * throws answers true (fail open): a refused read says nothing about the cache, and dropping the
 * only copy of a good reading is worse than resending one a later reply corrects.
 */
function cachePresent() {
  try {
    return localStorage.getItem(CACHE_KEY) !== null;
  } catch (e) {
    return true;
  }
}

/** Keeps the payload in memory and mirrors it to the shared cache. */
function persist(payload) {
  last = payload;
  if (writeCache(payload)) cacheHoldsLast = true;
}

/** Error payloads merge the cached metrics; with no cache they would be all-missing and
 * blank the watch's stored numbers, so skip persisting and let sendLast send settings only. */
function persistError(err) {
  forgetRemovedCache();
  if (!last) return;
  persist(errorPayload(err));
}

function isNumber(value) {
  return typeof value === 'number' && isFinite(value);
}

/** An order saved before Battery or Workouts existed gets the new pages appended. */
function upgradePages(pages) {
  if (!Array.isArray(pages)) return pages;
  var seen = {};
  for (var i = 0; i < pages.length; i += 1) {
    if (PAGE_IDS.indexOf(pages[i]) < 0 || seen[pages[i]]) return pages;
    seen[pages[i]] = true;
  }
  var list = pages.slice();
  for (var j = 0; j < PAGE_IDS.length; j += 1) {
    var id = PAGE_IDS[j];
    if (list.indexOf(id) >= 0) continue;
    var at = -1;
    for (var k = j + 1; k < PAGE_IDS.length; k += 1) {
      var pos = list.indexOf(PAGE_IDS[k]);
      if (pos >= 0) { at = pos; break; }
    }
    if (at < 0) list.push(id); else list.splice(at, 0, id);
  }
  return list;
}

/** The stored page order upgraded and forced to start at Overview, or the default. */
function pageList(pages) {
  var upgraded = upgradePages(pages);
  if (!Array.isArray(upgraded) || upgraded.length !== PAGE_IDS.length) return PAGE_IDS.slice();
  var seen = {};
  for (var i = 0; i < upgraded.length; i += 1) {
    if (PAGE_IDS.indexOf(upgraded[i]) < 0 || seen[upgraded[i]]) return PAGE_IDS.slice();
    seen[upgraded[i]] = true;
  }
  var list = upgraded.slice();
  var overview = list.indexOf('overview');
  if (overview > 0) {
    list.splice(overview, 1);
    list.unshift('overview');
  }
  return list;
}

/** Page ids the user turned off. Overview is mandatory, so it is never hidden. */
function hiddenPageList(raw) {
  if (!Array.isArray(raw)) return [];
  var hidden = [];
  for (var i = 0; i < raw.length; i += 1) {
    var id = raw[i];
    if (id === 'overview' || PAGE_IDS.indexOf(id) < 0 || hidden.indexOf(id) >= 0) continue;
    hidden.push(id);
  }
  return hidden;
}

/** Unique Overview-row letters in the order given; unknown or empty input takes the default. */
function overviewRowsText(raw) {
  if (typeof raw !== 'string') return OVERVIEW_DEFAULT;
  var classic = watchPlatform() === 'aplite';
  var allowed = classic ? OVERVIEW_DEFAULT : OVERVIEW_ROWS;
  var limit = classic ? 6 : OVERVIEW_MAX;
  var rows = '';
  for (var i = 0; i < raw.length && rows.length < limit; i += 1) {
    var letter = raw.charAt(i).toUpperCase();
    if (allowed.indexOf(letter) < 0 || rows.indexOf(letter) >= 0) continue;
    rows += letter;
  }
  return rows || OVERVIEW_DEFAULT;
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
    pages: pageList(raw.pages),
    dots: typeof raw.dots === 'boolean' ? raw.dots : true,
    time: typeof raw.time === 'boolean' ? raw.time : true,
    battery: typeof raw.battery === 'boolean' ? raw.battery : true,
    heartbeat: typeof raw.heartbeat === 'boolean' ? raw.heartbeat : true,
    theme: THEMES.indexOf(raw.theme) >= 0 ? raw.theme : 'auto',
    accent: ACCENTS.indexOf(raw.accent) >= 0 ? raw.accent : 'auto',
    textSize: TEXTS.indexOf(raw.textSize) >= 0 ? raw.textSize : 'regular',
    font: FONTS.indexOf(raw.font) >= 0 ? raw.font : 'bitham',
    swipe: SWIPES.indexOf(raw.swipe) >= 0 ? raw.swipe : 'horizontal',
    tap: TAPS.indexOf(raw.tap) >= 0 ? raw.tap : 'bottom',
    units: UNITS.indexOf(raw.units) >= 0 ? raw.units : 'auto',
    overviewRows: overviewRowsText(raw.overviewRows),
    hiddenPages: hiddenPageList(raw.hiddenPages),
    metrics: normalizeMetrics(raw.metrics),
    pageStats: normalizePageStats(raw.pageStats),
    highContrast: typeof raw.highContrast === 'boolean' ? raw.highContrast : false,
  };
}

/** Every page falls back on its own. */
function normalizePageStats(raw) {
  var source = raw && typeof raw === 'object' ? raw : {};
  var out = {};
  PAGE_STAT_KEYS.forEach(function (key) {
    out[key] = PAGE_STATS[key].indexOf(source[key]) >= 0 ? source[key] : PAGE_STAT_DEFAULTS[key];
  });
  return out;
}

function pageStatsValue(raw) {
  var stats = normalizePageStats(raw);
  return PAGE_STATS.today.indexOf(stats.today) |
    (PAGE_STATS.sleep.indexOf(stats.sleep) << 4) |
    (PAGE_STATS.heart.indexOf(stats.heart) << 8) | (PAGE_STATS.body.indexOf(stats.body) << 12);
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

/** The watch model, so a page the watch cannot draw is never sent to it. */
function watchPlatform() {
  try {
    var watch = Pebble.getActiveWatchInfo ? Pebble.getActiveWatchInfo() : null;
    return watch && watch.platform ? watch.platform : '';
  } catch (e) {
    return '';
  }
}

/** Aplite has no Battery page (CAP_BATTERY 0), so its battery keys never ride along. */
function omitBatteryKeys(payload) {
  if (watchPlatform() === 'aplite') {
    delete payload.BatteryLevel;
    delete payload.BatteryStatus;
    delete payload.BatteryName;
    delete payload.BatterySync;
  }
  return payload;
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

/** PageOrder, Flags, Theme, Accent, Swipe, Tap, TextSize, Font, Units, OverviewRows,
 *  PageStats and EnabledMask go with every message, so a restart restores them. */
function settingsPayload() {
  var settings = readSettings();
  var order = 'O';
  for (var i = 0; i < settings.pages.length; i += 1) {
    var id = settings.pages[i];
    if (id === 'overview' || settings.hiddenPages.indexOf(id) >= 0) continue;
    if (id === 'battery' && watchPlatform() === 'aplite') continue;
    order += PAGE_LETTER[id];
  }
  var payload = {
    PageOrder: order,
    Flags: (settings.dots ? 1 : 0) | (settings.time ? 2 : 0) | (settings.battery ? 4 : 0) |
      (settings.heartbeat ? 8 : 0) | (settings.highContrast ? 16 : 0),
    Theme: THEMES.indexOf(settings.theme),
    Accent: ACCENTS.indexOf(settings.accent),
    TextSize: TEXTS.indexOf(settings.textSize),
    Font: FONTS.indexOf(settings.font),
    Swipe: SWIPES.indexOf(settings.swipe),
    Tap: TAPS.indexOf(settings.tap),
    Units: UNITS.indexOf(settings.units),
    OverviewRows: settings.overviewRows,
    PageStats: pageStatsValue(settings.pageStats),
  };
  // An unknown metrics choice must not read as "no optional rows": leaving the key out keeps
  // the mask the watch already stored.
  if (settings.metrics) payload.EnabledMask = metricsMask(settings.metrics);
  return payload;
}

/** A copy, because the cached payload must keep the units the source resolved. */
function withSettings(payload) {
  var settings = settingsPayload();
  var merged = {};
  Object.keys(payload).forEach(function (key) {
    merged[key] = payload[key];
  });
  Object.keys(settings).forEach(function (key) {
    // A units value the plugin resolved from the phone preference beats the local copy,
    // unless the local copy is the user's explicit choice (a non-auto setting).
    if (key === 'Units' && isNumber(merged.Units) && settings.Units === 0) return;
    merged[key] = settings[key];
  });
  return merged;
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

var HEX_SERIES = /^[0-9a-fA-F]{48}$/;

function hexSeries(long) {
  var hex = long && typeof long.text === 'string' ? long.text : '';
  if (!HEX_SERIES.test(hex)) return null;
  var bytes = [];
  for (var i = 0; i < SERIES_HOURS; i += 1) {
    var value = parseInt(hex.substr(i * 2, 2), 16);
    if (!isFinite(value)) return null;
    bytes.push(value);
  }
  return bytes;
}

/** A payload that carries only series.numericValue still yields 24 bytes. */
function numberSeries(series) {
  var numeric = (series || {}).numericValue;
  var values = numeric && numeric.values;
  if (!Array.isArray(values) || values.length !== SERIES_HOURS) return null;
  var bytes = [];
  for (var i = 0; i < SERIES_HOURS; i += 1) {
    if (!isNumber(values[i])) return null;
    bytes.push(Math.max(0, Math.min(255, Math.round(values[i]))));
  }
  return bytes;
}

/** An all-zero day is a real series, so only a payload with neither shape omits it. */
function seriesBytes(properties) {
  var property = properties.heart_series || {};
  return hexSeries(property.longText) || numberSeries(property.series);
}

// The plugin writes the packed workout bytes here on each fetch; the watch gets them as-is.
var BLOB_KEY = 'gh.watchBlob';
var BLOB_MAX = 240;

function watchBlobBytes() {
  var hex = '';
  try {
    hex = localStorage.getItem(BLOB_KEY) || '';
  } catch (e) {
    return null;
  }
  if (hex.length < 4 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  if (hex.length / 2 > BLOB_MAX) return null;
  var bytes = [];
  for (var i = 0; i < hex.length; i += 2) bytes.push(parseInt(hex.substr(i, 2), 16));
  // WORKOUT_VERSION 4 (src/c/storage.h): [version, count] header, 10-byte records,
  // 42 forecast bytes, 2 CRC bytes. The watch verifies the CRC; a malformed layout
  // is dropped here instead of being silently rejected there.
  if (bytes[0] !== 4 || bytes[1] > 19 || bytes.length !== 2 + bytes[1] * 10 + 44) return null;
  return bytes;
}

/** 0 auto, 1 metric, 2 imperial, resolved on the phone; null when the payload has none. */
function unitsFromProperties(properties) {
  var numeric = (properties.units || {}).numericValue;
  var value = numeric && numeric.value;
  return isNumber(value) && value >= 0 && value <= 2 ? Math.round(value) : null;
}

/** Merge watch-only fields the plugin saved beside the visible complication properties. */
function mergeSourceProperties(properties) {
  var merged = {};
  var stored = null;
  try {
    var raw = localStorage.getItem(WATCH_INTERNAL_KEY);
    stored = raw ? JSON.parse(raw) : null;
  } catch (e) {
    stored = null;
  }
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    Object.keys(stored).forEach(function (name) { merged[name] = stored[name]; });
  }
  if (properties && typeof properties === 'object') {
    Object.keys(properties).forEach(function (name) { merged[name] = properties[name]; });
  }
  return merged;
}

function dataPayload(properties) {
  var payload = {};
  Object.keys(NUMERIC).forEach(function (name) {
    payload[NUMERIC[name]] = reading(properties, name);
  });
  // A missing goal must stay missing: the watch treats a present-invalid value as a reset to 9.
  if (payload.ActiveHoursGoal < 0) delete payload.ActiveHoursGoal;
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
  // A timestamp, not a numeric reading: 0 means the device never reported a sync.
  var sync = (properties.battery_sync || {}).timestamp;
  payload.BatterySync = sync && isNumber(sync.value) ? Math.round(sync.value) : 0;
  var status = (properties.status || {}).shortText;
  var text = status && status.text;
  payload.Status = text === 'ok' || text === 'stale' ? text : 'stale';
  var units = unitsFromProperties(properties);
  if (units !== null) payload.Units = units;
  var series = seriesBytes(properties);
  if (series) payload.HeartSeries = series;
  var blob = watchBlobBytes();
  if (blob) payload.WatchBlob = blob;
  return omitBatteryKeys(payload);
}

function statusFor(code) {
  if (code === 'AUTH_REQUIRED' || code === 'DISCONNECTED' ||
    code === 'NOT_LINKED' || code === 'SCOPE_INSUFFICIENT') return 'auth';
  if (/NETWORK|OFFLINE|CONNECTION/i.test(code)) return 'offline';
  // A refused permission is not an offline watch: the app needs Internet allowed, not a signal.
  return 'error';
}

function detailFor(code) {
  if (code === 'PERMISSION_DENIED') return 'Allow access in Pebble app';
  if (code === 'PLUGIN_UNAVAILABLE') return 'Update the Pebble app';
  if (code === 'UNSUPPORTED') return 'Update the Pebble app';
  if (code === 'AUTH_REQUIRED') return 'Reconnect Google Health in Pebble app';
  if (code === 'DISCONNECTED') return 'Connect Google Health in the Pebble app';
  if (code === 'NOT_LINKED') return 'Set up Google Health, then connect';
  if (code === 'SCOPE_INSUFFICIENT') return 'Reconnect to allow all Health data';
  if (code === 'SERVICE_DISABLED') return 'Google Health is unavailable';
  if (code === 'TIMEOUT') return 'Refresh timed out, try again';
  if (code === 'SETTINGS_CHANGED') return 'Settings changed, try again';
  // The watch buffer is 40 bytes: cut by UTF-8 bytes without splitting a character.
  var bytes = 0;
  var end = 0;
  for (var i = 0; i < code.length; i++) {
    var cp = code.codePointAt(i);
    var width = cp > 0xffff ? 4 : cp > 0x7ff ? 3 : cp > 0x7f ? 2 : 1;
    if (bytes + width > DETAIL_MAX) break;
    bytes += width;
    end = i + (cp > 0xffff ? 2 : 1);
  }
  return code.slice(0, end);
}

/**
 * An error keeps the numbers from the last payload so the watch goes on showing the last good
 * summary, and takes the timestamp with it. Nothing is invented: with no cache it is all -1.
 */
function errorPayload(err) {
  // A plugin-side account switch removes the shared key, and an error can arrive before the
  // settings page clears. persistError forgets first and sends nothing when the copy is gone
  // (sendLast then sends settings only, so the watch keeps its numbers); a refused local write
  // is not a removal, so that copy still goes out as the error state below.
  forgetRemovedCache();
  var code = String((err && err.code) || err || 'UNKNOWN');
  var cached = last || {};
  var payload = {
    UpdatedAt: cached.UpdatedAt || 0,
    BatterySync: isNumber(cached.BatterySync) ? cached.BatterySync : 0,
    Status: statusFor(code),
    StatusDetail: detailFor(code),
  };
  // The last workout bytes belong to the previous fetch, so they go out unchanged.
  if (Array.isArray(cached.WatchBlob) && cached.WatchBlob.length <= BLOB_MAX &&
    cached.WatchBlob[0] === 4 && cached.WatchBlob[1] <= 19 &&
    cached.WatchBlob.length === 2 + cached.WatchBlob[1] * 10 + 44) {
    payload.WatchBlob = cached.WatchBlob;
  }
  Object.keys(NUMERIC).forEach(function (name) {
    var value = cached[NUMERIC[name]];
    payload[NUMERIC[name]] = isNumber(value) ? value : -1;
  });
  // A missing cached goal goes out as -1, which the watch reads as a reset; omit it instead.
  if (payload.ActiveHoursGoal < 0) delete payload.ActiveHoursGoal;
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
  // The resolved units survive an error too, or the local setting would replace the answer the
  // source already gave for this reading.
  if (isNumber(cached.Units)) payload.Units = cached.Units;
  // The hourly line survives an error, so the Heart page keeps its shape. Copy into plain bytes:
  // the cache round-trips through JSON, but a payload built this session may hold a typed array.
  var series = cached.HeartSeries;
  if (series && series.length === SERIES_HOURS) {
    payload.HeartSeries = Array.prototype.slice.call(series);
  }
  return omitBatteryKeys(payload);
}

/** Drops a retry the watch may still be owed, without blocking the next send. */
function invalidatePendingSend() {
  seq += 1;
  pendingSend = '';
}

/** Only the newest send owns the dedupe state; a late answer for an older one is ignored. */
function settle(ticket, key, ok) {
  if (ticket !== seq) return;
  pendingSend = '';
  if (ok) {
    lastSent.key = key;
    lastSent.at = Date.now();
  }
}

function deliver(payload, ticket, retry, key, after) {
  try {
    Pebble.sendAppMessage(payload, function () {
      // Follow-ups (the Aplite payload parts and workout blob) go only once the previous part landed.
      // The dedupe state settles only after the final part lands: recording the full payload
      // after an early part would count a half-delivered update as sent.
      if (after && after.length && ticket === seq) {
        deliver(after.shift(), ticket, true, key, after);
        return;
      }
      settle(ticket, key, true);
    }, function () {
      // The watch is often still starting up on launch. One retry covers that; a fixed number
      // of attempts keeps a dead watch from turning into a retry loop.
      if (!retry) {
        settle(ticket, key, false);
        return;
      }
      setTimeout(function () {
        if (ticket === seq) deliver(payload, ticket, false, key, after);
      }, RETRY_MS);
    });
  } catch (error) {
    // A bridge that throws instead of failing would otherwise leave this send pending forever.
    settle(ticket, key, false);
  }
}

/**
 * One copy of an identical payload inside the window is enough: the ready send and the first
 * subscription reply are usually the same bytes, and each repeat is a flash write on the watch.
 * A Request forces the send, because a watch restart can happen inside the window and the
 * message it lost has to be answered. The dedupe timestamp only moves once delivery succeeds.
 */
function send(payload, force) {
  omitBatteryKeys(payload);
  // HeartSeries stays a plain array: AppMessage reads a byte array as a JSON array, and a typed
  // array serializes as an object instead.
  var key = JSON.stringify(payload);
  if (!force && (key === pendingSend ||
      (key === lastSent.key && Date.now() - lastSent.at < DEDUPE_MS))) {
    return;
  }
  pendingSend = key;
  seq += 1;
  // Aplite's inbox is small: the payload rides as four alternating quarters, then the
  // workout blob alone. The watch applies each part as it arrives.
  var after = null;
  if (watchPlatform() === 'aplite' && Object.keys(payload).length > 12) {
    var keys = Object.keys(payload);
    var parts = [{}, {}, {}, {}];
    // The watch couples HeartSeries with UpdatedAt (a newer day with no series clears the
    // curve) and Status with StatusDetail (a status clears the detail), per message. Keep
    // each coupled set in one part so no part can apply half a pair.
    var pinned = { HeartSeries: true, UpdatedAt: true, Status: true, StatusDetail: true };
    var slot = 0;
    keys.forEach(function (name) {
      if (name === 'WatchBlob') return;
      if (pinned[name]) parts[0][name] = payload[name];
      else parts[slot++ % 4][name] = payload[name];
    });
    var first = parts[0];
    after = [parts[1], parts[2], parts[3]];
    if (Array.isArray(payload.WatchBlob)) after.push({ WatchBlob: payload.WatchBlob });
    payload = first;
  } else if (watchPlatform() === 'aplite' && Array.isArray(payload.WatchBlob)) {
    after = [{ WatchBlob: payload.WatchBlob }];
    payload = Object.assign({}, payload);
    delete payload.WatchBlob;
  }
  deliver(payload, seq, true, key, after);
}

/** Drops the in-memory copy when the shared cache no longer holds it. */
function forgetRemovedCache() {
  if (last && cacheHoldsLast && !cachePresent()) {
    last = null;
    cacheHoldsLast = false;
  }
}

function sendLast(force) {
  // The plugin can drop the shared cache behind this bridge's back; replaying the in-memory
  // copy would bring back readings it meant to remove.
  forgetRemovedCache();
  if (last) {
    send(withSettings(last), force);
    return;
  }
  // After a connect clear there is no cached summary, so settings travel alone: the watch keeps
  // drawing what it already has instead of being told its readings are empty.
  send(settingsPayload(), force);
}

function onData(envelope) {
  forgetRemovedCache();
  var instance = instanceOf(envelope);
  if (!instance) return;
  var payload = dataPayload(mergeSourceProperties(instance.properties || {}));
  // An envelope generated before a disconnect/connect clear must not resurrect the cleared
  // readings: after a clear, drops payloads fetched before the clear landed (UpdatedAt is
  // fetch time in seconds; the disconnect clear payload itself carries 0 and never lands here).
  if (clearedAtMs && payload.UpdatedAt && payload.UpdatedAt * 1000 < clearedAtMs - 999) return;
  // A late older fetch must not overwrite fresher readings already sent.
  if (last && payload.UpdatedAt && last.UpdatedAt && payload.UpdatedAt < last.UpdatedAt) return;
  persist(payload);
  sendLast();
}

function onError(err) {
  persistError(err);
  sendLast();
}

function subscribe() {
  // The plugin API needs a current Pebble mobile app. Older apps lack it, and calling
  // subscribeToSource there would throw and kill the JS app, so report instead.
  if (typeof Pebble.subscribeToSource !== 'function') {
    persistError('UNSUPPORTED');
    sendLast();
    return;
  }
  if (subscription) {
    try {
      subscription.unsubscribe();
    } catch (e) {}
    subscription = null;
  }
  try {
    subscription = Pebble.subscribeToSource({
    category: 'googlehealth',
    item: 'summary',
    plugin: APP_UUID,
    properties: [
      'name',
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
      'weight',
      'vo2_max',
      'active_hours',
      'active_hours_goal',
      'exercise_day_count',
      'workout_minutes',
      'workout_count',
      'latest_workout_type',
      'latest_workout_minutes',
      'battery_level',
    ],
      onData: onData,
      onError: onError,
    });
  } catch (e) {
    persistError('UNSUPPORTED');
    sendLast();
  }
}

/** The subscription carries the fresh data after a successful refresh, so only a failure
 *  needs a message of its own. */
function refresh() {
  if (refreshing) return;
  refreshing = true;
  // Up to 22 requests can outlast the caller's patience, and an older phone app may answer
  // synchronously, so the timeout is ours and the result is always wrapped.
  var done = false;
  var timer = setTimeout(function () {
    if (done) return;
    done = true;
    refreshing = false;
    persistError('TIMEOUT');
    sendLast();
  }, ACTION_TIMEOUT_MS);
  var pending;
  try {
    pending = Promise.resolve(Pebble.invokeAction({ plugin: APP_UUID, action: 'refresh', args: {} }));
  } catch (err) {
    done = true;
    clearTimeout(timer);
    refreshing = false;
    persistError(err);
    sendLast();
    return;
  }
  pending.then(
    function (result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      refreshing = false;
      if (result && result.ok === false) {
        persistError(result.code || 'UNKNOWN');
        sendLast();
      }
    },
    function (err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      refreshing = false;
      persistError(err);
      sendLast();
    }
  );
}

Pebble.addEventListener('ready', function () {
  try {
    sendLast();
  } catch (e) {
    /* a failed cached send must not stop the subscription */
  }
  subscribe();
});

Pebble.addEventListener('appmessage', function (e) {
  var payload = e.payload || {};
  if (payload.Request === 1) {
    sendLast(true);
    return;
  }
  if (payload.Refresh === 1) refresh();
});

/** Every reading unavailable, empty strings and a zero series: the shape that clears the watch. */
function emptyPayload() {
  var payload = { UpdatedAt: 0, BatterySync: 0 };
  Object.keys(NUMERIC).forEach(function (name) {
    payload[NUMERIC[name]] = -1;
  });
  delete payload.ActiveHoursGoal;
  Object.keys(TENTHS).forEach(function (name) {
    payload[TENTHS[name]] = name === 'skin_temp_delta' ? INT16_MIN : -1;
  });
  Object.keys(THOUSANDTHS).forEach(function (name) {
    payload[THOUSANDTHS[name]] = -1;
  });
  Object.keys(STRINGS).forEach(function (name) {
    payload[STRINGS[name]] = '';
  });
  payload.HeartSeries = [];
  for (var i = 0; i < SERIES_HOURS; i += 1) payload.HeartSeries.push(0);
  return omitBatteryKeys(payload);
}

/** The cached state after a disconnect: it repeats the clear and shows the connect state. */
function clearPayload() {
  var payload = emptyPayload();
  payload.Status = 'auth';
  payload.StatusDetail = detailFor('DISCONNECTED');
  // Disconnect clears the watch's workout copy too: an empty (count 0) blob — version and
  // count bytes plus 7 forecast rows of 6 zero bytes (WORKOUT_VERSION / WORKOUT_FORECAST_BYTES
  // in src/c/storage.h; the sizes must match or the watch rejects it as truncated).
  payload.WatchBlob = [4, 0]; // WORKOUT_VERSION in src/c/storage.h
  for (var i = 0; i < 42; i += 1) payload.WatchBlob.push(0);
  var crc = 0xFFFF;
  for (var j = 0; j < payload.WatchBlob.length; j += 1) {
    crc ^= payload.WatchBlob[j] << 8;
    for (var bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
  }
  payload.WatchBlob.push(crc & 0xff, (crc >> 8) & 0xff);
  return payload;
}

/** Drops the persisted summary; false when storage refused. */
function forgetCache() {
  try {
    localStorage.removeItem(CACHE_KEY);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Applies one clear from the settings page. A connect clear drops the phone copy only, and sends
 * nothing to the watch: a watch told its readings are gone would blank a screen that a
 * same-account reconnect refills. A disconnect clear sends the empty auth state, zeros included,
 * so the old numbers and the hourly line leave the watch.
 */
function clearCache(message) {
  var mode = message.mode;
  // Fail closed: an unknown mode must not wipe the watch and must not move the sequence.
  if (mode !== 'connect' && mode !== 'disconnect') {
    return { ok: false, error: 'Unknown clear mode.' };
  }
  // Fail closed: a clear with no usable number cannot be ordered against the others, so it must
  // not touch the cache at all. wireSeq is named apart from the module send ticket above.
  // A numeric string or a boolean is a caller bug, not a number: refuse it untouched.
  var wireSeq = message.seq;
  if (typeof wireSeq !== 'number' || !Number.isSafeInteger(wireSeq) || wireSeq < 1) {
    return { ok: false, error: 'This clear carries no valid sequence number.' };
  }
  // An equal number is a redelivery of a clear already applied, and a smaller one is older:
  // a reading that arrived since must survive both.
  if (wireSeq <= clearSeq) return { ok: true, applied: false, seq: clearSeq };
  try { localStorage.removeItem(WATCH_INTERNAL_KEY); } catch (e) {}
  var commitClearSeq = function () {
    clearSeq = wireSeq;
    clearedAtMs = Date.now();
    try { localStorage.setItem('gh.clearSeq', String(clearSeq)); } catch (e) {}
    try { localStorage.setItem('gh.clearedAtMs', String(clearedAtMs)); } catch (e) {}
  };
  if (mode === 'connect') {
    // The cached UpdatedAt is fetch time, not account identity: an old token can answer after
    // the sign-in started, so its payload is dropped like any other. message.before is
    // diagnostic only, never a reason to keep a reading. Residual race: a payload the new
    // account wrote before this clear lands is dropped too, so the phone copy stays empty until
    // the source answers again. The watch keeps its last numbers, so only the copy is lost.
    if (!forgetCache()) return { ok: false, error: 'Could not clear cached readings.' };
    commitClearSeq();
    last = null;
    cacheHoldsLast = false;
    // The watch may still be owed a retry of an old-account payload: kill the ticket so that
    // payload cannot land after this clear.
    invalidatePendingSend();
    return { ok: true, applied: true, seq: clearSeq };
  }
  var payload = clearPayload();
  // Storage first: a refused write must not leave memory claiming a clear that never landed.
  if (!writeCache(payload)) return { ok: false, error: 'Could not clear cached readings.' };
  commitClearSeq();
  last = payload;
  cacheHoldsLast = true;
  sendLast(true);
  return { ok: true, applied: true, seq: clearSeq };
}

/** Raw gh.settings, so the settings page can populate itself with no plugin running. */
function storedSettings() {
  try {
    var raw = JSON.parse(localStorage.getItem(SETTINGS_KEY));
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) {
    return {};
  }
}

/**
 * The settings page answers through e.respond. A clear drops the cached summary, so the old
 * readings cannot come back on the watch, and a status request fills the form when the plugin
 * itself is unavailable.
 */
Pebble.addEventListener('configmessage', function (event) {
  var message = (event && (event.data || event.message)) || {};
  var respond = event && typeof event.respond === 'function' ? event.respond : function () {};
  if (message.type === 'clearCache') {
    respond(clearCache(message));
    return;
  }
  respond({ ok: true, settings: storedSettings(), platform: watchPlatform() });
});
