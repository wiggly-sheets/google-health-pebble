// Google Health summary for Pebble watches: steps, active zone minutes, sleep and heart rate from
// the Google Health API, behind one source: googlehealth/summary.
//
// Several plugin instances can run side by side (one per request), so tokens live in
// Pebble.secureStorage behind per-epoch bundle locks and the last summary lives in localStorage.
// Never log tokens or API responses.

var PLUGIN_UUID = '35824d8f-34cc-4aec-baba-dbda9c043abc';
var OAUTH_SLUG = 'google-health';
var SOURCE = 'googlehealth/summary';
var API_BASE = 'https://health.googleapis.com';
var TOKEN_BASE = 'https://oauth2.googleapis.com';

// One secure-storage key per account epoch holds the whole token bundle: two plugin
// instances write the epoch they captured, so a late write cannot touch the current account.
// Accepted limits: secureStorage can outlive a reinstall, so epoch 0 may find old tokens, and
// two instances on the same epoch still last-write-wins inside that epoch. Epoch keys remove
// cross-account collisions, not those two.
var TOKEN_BUNDLE_PREFIX = 'gh.tokens.v1.';
// Single keys of older versions. They are migrated into the current epoch's bundle once,
// then removed; only the migration and the removal ever name them.
var LEGACY_TOKEN_KEY = 'gh.accessToken';
var LEGACY_RETIRED_KEY = 'gh.legacyRetired';
var LEGACY_BROKER_KEY = 'gh.brokerRefresh';
var LEGACY_EXPIRES_KEY = 'gh.expiresAt';
// Google access tokens normally last an hour; a response without expires_in must not
// force a refresh on every request.
var DEFAULT_TOKEN_TTL_MS = 3600 * 1000;
var GOAL_KEY = 'gh.stepGoal';
var SETTINGS_KEY = 'gh.settings';
var DETECTED_KEY = 'gh.detected';
var DEVICES_KEY = 'gh.devices';
var CACHE_PREFIX = 'gh.summary:';
var ACCOUNT_KEY = 'gh.accountEpoch';
// PKJS caches its last AppMessage payload under this key. localStorage is shared with PKJS,
// so the plugin clears it too: a lost config-side clear would leave old readings.
var LAST_MESSAGE_KEY = 'gh.lastAppMessage';
// The packed workout bytes PKJS forwards; written by each fetch, cleared with the account.
var WATCH_BLOB_KEY = 'gh.watchBlob';
var WATCH_BLOB_DATES_KEY = 'gh.watchBlobDates';
// Source properties PKJS needs but watchface complications should not offer.
var WATCH_INTERNAL_KEY = 'gh.watchInternal';
var SOURCE_VISIBLE_PROPERTIES = [
  'name', 'steps', 'step_goal', 'active_zone_minutes', 'zone_fat_burn', 'zone_cardio', 'zone_peak',
  'sleep_minutes', 'sleep_efficiency', 'sleep_light', 'sleep_deep', 'sleep_rem', 'sleep_awake',
  'latest_heart_rate', 'resting_heart_rate', 'spo2', 'skin_temp', 'skin_temp_delta',
  'distance', 'floors', 'active_minutes', 'calories', 'respiratory_rate', 'hrv', 'weight',
  'vo2_max', 'active_hours', 'active_hours_goal', 'exercise_day_count', 'workout_minutes',
  'workout_count', 'latest_workout_type', 'latest_workout_minutes', 'battery_level',
];

var PAGE_IDS = ['overview', 'today', 'sleep', 'heart', 'body', 'battery', 'workouts'];
// A stored order saved before the Battery page existed, or one naming an unknown page.
var LEGACY_PAGE_IDS = ['overview', 'today', 'sleep', 'heart'];
// Overview rows: the original six plus the colour-watch catalogue; colour watches keep ten.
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
var CONNECTIONS = ['managed', 'custom'];
// gh.settings.metrics keys, in EnabledMask bit order. Everything else is always shown.
var METRIC_KEYS = [
  'distance', 'floors', 'active_minutes', 'calories', 'active_zone_minutes',
  'sleep_stages', 'sleep_awake', 'respiratory_rate', 'spo2', 'skin_temp',
  'resting_heart_rate', 'hrv', 'weight', 'vo2_max',
  'active_hours', 'exercise_days',
];
var PAGE_STATS = {
  today: ['steps', 'distance', 'floors', 'active_minutes', 'calories', 'active_zone_minutes', 'active_hours'],
  sleep: ['sleep', 'efficiency', 'sleep_awake', 'respiratory_rate', 'spo2', 'skin_temp', 'skin_temp_delta'],
  heart: ['bpm', 'resting_heart_rate', 'hrv'],
  body: ['weight', 'vo2_max'],
};
var PAGE_STAT_DEFAULTS = { today: 'steps', sleep: 'sleep', heart: 'bpm', body: 'weight' };
var PAGE_STAT_KEYS = ['today', 'sleep', 'heart', 'body'];
var DEVICE_MAX = 64;
var DEVICE_DISPLAY_MAX = 20;
var DEVICES_MAX = 32;
var BATTERY_NAME_MAX = 20;
var BATTERY_STATUSES = ['High', 'Medium', 'Low', 'Empty'];

// The five summary requests in loadSummary(); everything after them is optional.
var CORE = 5;
// The paired-devices request is optional too, and never decides the summary's state.
var BATTERY_INDEX = 18;
// Today's heart samples are paginated so early hours still reach the chart.
var HEART_SERIES_INDEX = 15;
var HEART_MAX_PAGES = 10;
// One exercise response feeds both the week mask and the workouts page.
var EXERCISE_INDEX = 17;
// The three forecast rollups (steps, active minutes, heart rate) run at FORECAST_INDEX..+2.
var FORECAST_INDEX = 19;
// Request index -> the gh.settings.metrics keys it produces. An empty list always runs: the
// hourly heart line feeds the Heart page, which always draws. Indices 17 (exercise), 18
// (battery) and 19-21 (forecast) are also always-run: the watch blob needs all of them.
// Exception: on Aplite the phone skips 18 (the Battery page is compiled out there);
// the forecast runs on every model.
var REQUEST_METRICS = [
  [],
  ['active_zone_minutes'],
  ['sleep_stages', 'sleep_awake'],
  [],
  ['resting_heart_rate'],
  ['spo2'],
  ['skin_temp'],
  ['distance'],
  ['floors'],
  ['active_minutes'],
  ['calories'],
  ['respiratory_rate'],
  ['hrv'],
  ['weight'],
  ['vo2_max'],
  [],
  ['active_hours'],
  ['exercise_days'],
  [],
  [],
  [],
  [],
];
// Only these metrics change what the plugin fetches. The core-backed ones change nothing but
// the EnabledMask, so a change to them must not throw the cache away.
var REQUEST_GATING = [];
// Active-zone minutes and resting heart rate are core requests, but optional readings:
// turning either off skips its request, so its toggle must drop the cached summary.
var GATED_CORE = [1, 4];
REQUEST_METRICS.forEach(function (keys, index) {
  if (index < CORE && GATED_CORE.indexOf(index) < 0) return;
  keys.forEach(function (key) {
    // exercise_days derives from the always-run exercise request, so its toggle changes no fetch.
    if (key !== 'exercise_days' && REQUEST_GATING.indexOf(key) < 0) REQUEST_GATING.push(key);
  });
});

var DAY_MS = 24 * 60 * 60 * 1000;
var CACHE_TTL_MS = 5 * 60 * 1000;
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

/** Civil YYYY-MM-DD offset by whole local days; absolute-millisecond offsets land on the wrong civil date across DST. */
function civilDateString(ms, offsetDays) {
  var date = new Date(ms);
  date.setDate(date.getDate() + (offsetDays || 0));
  return localDate(date.getTime());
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

var SANE_SINCE_MS = Date.UTC(2000, 0, 1);

/** A physical timestamp inside a plausible range, or null. */
function saneTime(text) {
  if (typeof text !== 'string') return null;
  var at = Date.parse(text);
  if (!isFinite(at) || at < SANE_SINCE_MS || at > Date.now() + DAY_MS) return null;
  return at;
}

/** A civil date inside a plausible range as UTC ms, or null. */
function saneDate(year, month, day) {
  if (year === null || month === null || day === null) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  var at = Date.UTC(year, month - 1, day);
  var date = new Date(at);
  // Date.UTC rolls 31 February into March, so the parts must round-trip.
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day) return null;
  if (at < SANE_SINCE_MS || at > Date.now() + DAY_MS) return null;
  return at;
}

// ---------------------------------------------------------------- settings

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
  var rows = '';
  for (var i = 0; i < raw.length && rows.length < OVERVIEW_MAX; i += 1) {
    var letter = raw.charAt(i).toUpperCase();
    if (OVERVIEW_ROWS.indexOf(letter) < 0 || rows.indexOf(letter) >= 0) continue;
    rows += letter;
  }
  return rows || OVERVIEW_DEFAULT;
}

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

/** Every field falls back on its own, so one bad value never resets the rest. */
function normalizeSettings(raw) {
  var source = raw && typeof raw === 'object' ? raw : {};
  return {
    pages: pageList(source.pages),
    dots: typeof source.dots === 'boolean' ? source.dots : true,
    time: typeof source.time === 'boolean' ? source.time : true,
    battery: typeof source.battery === 'boolean' ? source.battery : true,
    heartbeat: typeof source.heartbeat === 'boolean' ? source.heartbeat : true,
    theme: THEMES.indexOf(source.theme) >= 0 ? source.theme : 'auto',
    accent: ACCENTS.indexOf(source.accent) >= 0 ? source.accent : 'auto',
    textSize: TEXTS.indexOf(source.textSize) >= 0 ? source.textSize : 'regular',
    font: FONTS.indexOf(source.font) >= 0 ? source.font : 'bitham',
    connection: CONNECTIONS.indexOf(source.connection) >= 0 ? source.connection : 'managed',
    heartDevice: typeof source.heartDevice === 'string'
      ? source.heartDevice.trim().slice(0, DEVICE_MAX)
      : '',
    swipe: SWIPES.indexOf(source.swipe) >= 0 ? source.swipe : 'horizontal',
    tap: TAPS.indexOf(source.tap) >= 0 ? source.tap : 'bottom',
    units: UNITS.indexOf(source.units) >= 0 ? source.units : 'auto',
    activeHoursGoal: wholeInRange(source.activeHoursGoal,
      MIN_ACTIVE_HOURS, MAX_ACTIVE_HOURS, DEFAULT_ACTIVE_HOURS_GOAL),
    overviewRows: overviewRowsText(source.overviewRows),
    hiddenPages: hiddenPageList(source.hiddenPages),
    metrics: normalizeMetrics(source.metrics),
    pageStats: normalizePageStats(source.pageStats),
    highContrast: typeof source.highContrast === 'boolean' ? source.highContrast : false,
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

/** The watch model, so a page the watch cannot draw is never sent to it. */
function watchPlatform() {
  try {
    var watch = Pebble.getActiveWatchInfo ? Pebble.getActiveWatchInfo() : null;
    return watch && watch.platform ? watch.platform : '';
  } catch (e) {
    return '';
  }
}

function unitsValue(settings) {
  var index = UNITS.indexOf(settings && settings.units);
  return index >= 0 ? index : 0;
}

/** {category:'preferences',item:'units'} reply -> 1 metric, 2 imperial, 0 unknown. */
function unitsFromPreference(envelope) {
  var instance = ((envelope && envelope.instances) || [])[0];
  var properties = (instance && instance.properties) || {};
  var text = (properties.distance || {}).shortText || {};
  var unit = String(text.text || '').trim().toLowerCase();
  if (unit === 'mi') return 2;
  if (unit === 'km') return 1;
  return 0;
}

/** 0 auto, 1 metric, 2 imperial: an explicit setting wins, else the watch's own locale. */
async function resolveUnits(settings) {
  var chosen = unitsValue(settings);
  if (chosen) return chosen;
  try {
    if (typeof Pebble === 'undefined' || typeof Pebble.readSource !== 'function') return 0;
    return unitsFromPreference(await withTimeout(Pebble.readSource({
      category: 'preferences',
      item: 'units',
    }), UNITS_TIMEOUT_MS));
  } catch (e) {
    return 0;
  }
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

/** A mask over only the metrics that gate a request, in REQUEST_GATING order. */
function requestMask(metrics) {
  var mask = 0;
  if (!metrics || typeof metrics !== 'object') return mask;
  REQUEST_GATING.forEach(function (key, index) {
    if (metrics[key] === true) mask |= 1 << index;
  });
  return mask;
}

/** True when a settings change alters what the plugin fetches, so the cache is stale. */
function needsRefetch(before, after) {
  if (!before || !after) return true;
  if (before.heartDevice !== after.heartDevice) return true;
  if ((before.metrics === undefined) !== (after.metrics === undefined)) return true;
  return requestMask(before.metrics) !== requestMask(after.metrics);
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

/** Merge with the known list: a page that saw no device must never shrink it. */
function saveDevices(names) {
  var known = readDevices();
  (names || []).forEach(function (name) {
    var trimmed = typeof name === 'string' ? name.trim().slice(0, DEVICE_MAX) : '';
    if (trimmed && known.indexOf(trimmed) < 0) known.push(trimmed);
  });
  known.sort();
  try {
    localStorage.setItem(DEVICES_KEY, JSON.stringify(known.slice(0, DEVICES_MAX)));
  } catch (e) {}
}

// ---------------------------------------------------------------- cache

/** Keyed by date and heart device so a payload filtered for another device is never served. */
function cacheKey(ms, heartDevice) {
  return CACHE_PREFIX + localDate(ms) + (heartDevice ? ':' + heartDevice : '');
}

/**
 * The cached summary for [key] unless it is older than the TTL; a forced fetch ignores it.
 * Resolves to { value, stale }: a partial fetch is cached and stays marked stale.
 */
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
  if (now - entry.savedAt >= CACHE_TTL_MS) return null;
  return { value: value, stale: entry.stale === true };
}

function cacheWrite(key, value, now, stale) {
  try {
    for (var i = localStorage.length - 1; i >= 0; i -= 1) {
      var old = localStorage.key(i);
      if (old && old.indexOf(CACHE_PREFIX) === 0 && old !== key) localStorage.removeItem(old);
    }
    localStorage.setItem(key,
      JSON.stringify({ savedAt: now, stale: stale === true, value: value }));
  } catch (e) {}
}

var SETTINGS_REV_KEY = 'gh.settingsRev';
var settingsRevLocal = 0;  // same-instance fence when the stored write is refused

/** Settings generation shared across plugin instances: a save in any instance fences
 *  fetches another instance started under the old settings. */
function settingsRevNow() {
  try {
    var rev = parseInt(localStorage.getItem(SETTINGS_REV_KEY), 10);
    return Math.max(rev > 0 ? rev : 0, settingsRevLocal);
  } catch (e) {
    return settingsRevLocal;
  }
}

/** Advances the settings revision so fetches captured earlier cannot cache or respond
 *  with their readings. Returns false when the stored write was refused (the local
 *  fence still applies). */
function settingsRevBump() {
  var revNow = settingsRevNow();
  try { localStorage.setItem(SETTINGS_REV_KEY, String(revNow + 1)); return true; }
  catch (e) { settingsRevLocal = revNow + 1; return false; }
}

function cacheWriteUnlessNewer(key, value, now, stale, rev) {
  if (rev !== undefined && rev !== settingsRevNow()) return 'rev';
  try {
    var existing = JSON.parse(localStorage.getItem(key));
    if (existing && existing.value && typeof existing.value.updatedAtMs === 'number' &&
        existing.value.updatedAtMs > now) {
      return 'newer';
    }
  } catch (e) { /* no usable cache entry; write ours */ }
  cacheWrite(key, value, now, stale);
  return true;
}

function clearCache() {
  try {
    for (var i = localStorage.length - 1; i >= 0; i -= 1) {
      var key = localStorage.key(i);
      if (key && key.indexOf(CACHE_PREFIX) === 0) localStorage.removeItem(key);
    }
  } catch (e) {}
}

/**
 * Everything scoped to the signed-in account; display preferences and goals survive.
 * Each step is guarded so one storage failure cannot leave the account half-wiped.
 */
function clearAccountState() {
  settingsRevBump();  // fence fetches captured before the switch
  try { clearCache(); } catch (e) {}
  try { localStorage.removeItem(LAST_MESSAGE_KEY); } catch (e) {}
  try { localStorage.removeItem(WATCH_BLOB_KEY);
    localStorage.removeItem(WATCH_BLOB_DATES_KEY);
    localStorage.removeItem(WATCH_INTERNAL_KEY); } catch (e) {}
  try { localStorage.removeItem(DEVICES_KEY); } catch (e) {}
  try { localStorage.removeItem(DETECTED_KEY); } catch (e) {}
  try {
    var settings = readSettings();
    settings.metrics = undefined;
    settings.heartDevice = '';
    // Clear before the rewrite: a failed write must not leave the old account's metrics or
    // heart device behind, so the watched values go first and only preferences come back.
    localStorage.removeItem(SETTINGS_KEY);
    writeSettings(settings);
  } catch (e) {}
}

/** The current account epoch. It only moves forward, on connect and on disconnect. */
function accountEpoch() {
  try {
    var epoch = Number(localStorage.getItem(ACCOUNT_KEY));
    return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * Move to the next epoch. The value is never written back to an earlier one: an epoch that
 * someone already moved past can never become current again, so an old writer cannot land on
 * the account that is signed in now.
 */
function bumpAccountEpoch() {
  // A storage failure must never cost the user the connect or disconnect reply.
  for (var attempt = 0; attempt < 2; attempt += 1) {
    try { localStorage.setItem(ACCOUNT_KEY, String(accountEpoch() + 1)); return true; } catch (e) {}
  }
  return false;
}

/** True when the epoch moved since [epoch], so the caller's data belongs to someone else. */
function accountChanged(epoch) {
  return epoch !== undefined && accountEpoch() !== epoch;
}

// ---------------------------------------------------------------- tokens

async function secureItem(key) {
  return String((await withTimeout(Pebble.secureStorage.getItem(key), 5000)) || '').trim();
}

/** Token and lock deletes settle before continuing: an abandoned delete could land
 * after a restore and remove its bundle. */
async function secureRemove(key) {
  return Pebble.secureStorage.removeItem(key);
}

function shouldRefresh(expiresAt, now) {
  var at = Number(expiresAt);
  if (!expiresAt || !isFinite(at) || at <= 0) return true;
  return now >= at - REFRESH_MARGIN_MS;
}

function tokenKey(epoch) {
  return TOKEN_BUNDLE_PREFIX + epoch;
}

function emptyBundle() {
  return { accessToken: '', brokerRefresh: '', expiresAt: 0 };
}

/** Any credential that can name a session, including a refresh-only bundle. */
function hasTokenCredential(bundle) {
  return !!(bundle && (bundle.accessToken || bundle.brokerRefresh || bundle.customRefreshToken));
}

/** A credential that can renew an expired or rejected access token. */
function hasRefreshCredential(bundle) {
  return !!(bundle && (bundle.brokerRefresh || bundle.customRefreshToken));
}

/** The stored shape, guarded: anything unreadable is an empty bundle, never a throw. */
function parseBundle(raw) {
  var parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return emptyBundle();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyBundle();
  var expiresAt = Number(parsed.expiresAt);
  function text(key) {
    return typeof parsed[key] === 'string' ? parsed[key].trim() : '';
  }
  var bundle = {
    accessToken: text('accessToken'),
    brokerRefresh: text('brokerRefresh'),
    expiresAt: isFinite(expiresAt) && expiresAt > 0 ? expiresAt : 0,
  };
  // Custom credentials are optional, so a managed bundle keeps exactly the shape older
  // tests and readers already expect.
  ['customClientId', 'customClientSecret', 'customRefreshToken', 'accountEmail'].forEach(function (key) {
    var value = text(key);
    if (value) bundle[key] = value;
  });
  return bundle;
}

async function readStoredBundleRaw(epoch) {
  return parseBundle(await withTimeout(Pebble.secureStorage.getItem(tokenKey(epoch)), 5000));
}

async function readStoredBundle(epoch) {
  try {
    return await readStoredBundleRaw(epoch);
  } catch (e) {
    return emptyBundle();
  }
}

/**
 * True when another instance replaced the stored bundle since [bundle] was read. Plugin
 * instances share storage but no in-process lock, so a refresh can land here while this one
 * waits on the network: the stored bundle is then newer, and ours must neither overwrite nor
 * delete it — overwriting with a superseded broker can get a healthy sign-in revoked on the
 * next refresh. The bundle lock serializes this check-and-write across instances, and
 * ownership is re-checked before the write, so a lost lock aborts instead of overwriting.
 * An empty stored bundle moved nothing: no other tokens exist to keep.
 */
function bundleMoved(current, bundle) {
  if (!current.accessToken && !current.brokerRefresh && !current.customRefreshToken) return false;
  return current.accessToken !== bundle.accessToken ||
    current.brokerRefresh !== bundle.brokerRefresh ||
    (current.customRefreshToken || '') !== (bundle.customRefreshToken || '') ||
    (current.expiresAt || 0) !== (bundle.expiresAt || 0) ||
    (current.customClientId || '') !== (bundle.customClientId || '') ||
    (current.customClientSecret || '') !== (bundle.customClientSecret || '') ||
    (current.accountEmail || '') !== (bundle.accountEmail || '');
}

/** Same credentials (email is cosmetic), used to spot a failed attempt's stale bundle. */
function sameBundle(a, b) {
  if (!a || !b || !hasTokenCredential(a) || !hasTokenCredential(b)) return false;
  return a.accessToken === b.accessToken &&
    a.brokerRefresh === b.brokerRefresh &&
    (a.customRefreshToken || '') === (b.customRefreshToken || '') &&
    (a.expiresAt || 0) === (b.expiresAt || 0) &&
    (a.customClientId || '') === (b.customClientId || '') &&
    (a.customClientSecret || '') === (b.customClientSecret || '');
}

/** One key, one write: a failure leaves the previous bundle exactly as it was. */
async function writeTokenBundle(epoch, bundle) {
  var stored = {
    accessToken: bundle.accessToken,
    brokerRefresh: bundle.brokerRefresh,
    expiresAt: bundle.expiresAt,
  };
  // A managed bundle keeps the older shape; custom fields appear only when they exist.
  ['customClientId', 'customClientSecret', 'customRefreshToken', 'accountEmail'].forEach(function (key) {
    if (bundle[key]) stored[key] = bundle[key];
  });
  // Await settlement: a timed-out write could otherwise land after a restore.
  await Pebble.secureStorage.setItem(tokenKey(epoch), JSON.stringify(stored));
}

/** One epoch's bundle, never another's: a late writer stays on the key it captured. */
async function removeTokenBundle(epoch) {
  try { await secureRemove(tokenKey(epoch)); return true; } catch (e) { return false; }
}

function legacyRetired() {
  try { return localStorage.getItem(LEGACY_RETIRED_KEY) === '1'; } catch (e) { return false; }
}

function retireLegacyTokens() {
  try { localStorage.setItem(LEGACY_RETIRED_KEY, '1'); } catch (e) {}
}

async function removeLegacyTokens() {
  retireLegacyTokens();
  try { await secureRemove(LEGACY_BROKER_KEY); } catch (e) {}
  try { await secureRemove(LEGACY_TOKEN_KEY); } catch (e) {}
  try { localStorage.removeItem(LEGACY_EXPIRES_KEY); } catch (e) {}
}

/**
 * The bundle for [epoch], migrating the legacy single keys once. Only the current account
 * migrates: a stale epoch must not adopt tokens that belong to whoever is signed in now.
 */
async function readTokenBundle(epoch, strict) {
  var stored = strict ? await readStoredBundleRaw(epoch) : await readStoredBundle(epoch);
  if (hasTokenCredential(stored)) {
    // The stored bundle wins; legacy keys left behind by a non-migration writer go now,
    // but only once the stored bundle is complete: a partial bundle (a migration whose
    // other read failed) may leave the legacy keys holding the only other credential.
    if (stored.customRefreshToken || (stored.accessToken && stored.brokerRefresh)) {
      try { await removeLegacyTokens(); } catch (e) {}
      return stored;
    }
    // Partial stored bundle: fill the missing credential from the legacy keys once,
    // even after legacy retirement (a complete bundle can set the flag while cleanup
    // failed to remove the other half). The stored half must match its legacy twin so
    // both credentials belong to the same account.
    if (accountEpoch() !== epoch) return stored;
    var legacyAccess = '';
    var legacyBroker = '';
    var accessOk2 = false;
    var brokerOk2 = false;
    try { legacyAccess = await secureItem(LEGACY_TOKEN_KEY); accessOk2 = true; } catch (e) { if (strict) throw e; }
    try { legacyBroker = await secureItem(LEGACY_BROKER_KEY); brokerOk2 = true; } catch (e) { if (strict) throw e; }
    var fillAccess = !stored.accessToken && !!stored.brokerRefresh &&
      !!legacyAccess && legacyBroker === stored.brokerRefresh;
    var fillBroker = !stored.brokerRefresh && !!stored.accessToken &&
      !!legacyBroker && legacyAccess === stored.accessToken;
    if (!fillAccess && !fillBroker) return stored;
    var merged = Object.assign({}, stored, {
      accessToken: stored.accessToken || legacyAccess,
      brokerRefresh: stored.brokerRefresh || legacyBroker,
    });
    if (!merged.accessToken || !merged.brokerRefresh) return stored;
    return await withBundleLock(epoch, async function (owner) {
      var current;
      try { current = await readStoredBundleRaw(epoch); } catch (e) { return stored; }
      if (current.customRefreshToken || (current.accessToken && current.brokerRefresh)) {
        try { await removeLegacyTokens(); } catch (e) {}
        return current;
      }
      if (!owner || accountChanged(epoch) || !(await lockStillHeld(epoch, owner))) return merged;
      var mergeOk = false;
      try { await writeTokenBundle(epoch, merged); mergeOk = true; } catch (e) {}
      if (accessOk2 && brokerOk2 && mergeOk) {
        try { await removeLegacyTokens(); } catch (e) {}
      }
      return merged;
    });
  }
  if (accountEpoch() !== epoch || legacyRetired()) return stored;
  var legacy = emptyBundle();
  var accessOk = false;
  var brokerOk = false;
  try { legacy.accessToken = await secureItem(LEGACY_TOKEN_KEY); accessOk = true; } catch (e) { if (strict) throw e; }
  try { legacy.brokerRefresh = await secureItem(LEGACY_BROKER_KEY); brokerOk = true; } catch (e) { if (strict) throw e; }
  var legacyExpires = 0;
  try { legacyExpires = Number(localStorage.getItem(LEGACY_EXPIRES_KEY) || 0); } catch (e) {}
  if (isFinite(legacyExpires) && legacyExpires > 0) legacy.expiresAt = legacyExpires;
  if (!legacy.accessToken && !legacy.brokerRefresh) return stored;
  // One-time migration, fenced like every other bundle write: another instance may
  // migrate the same legacy keys and rotate the bundle while this read stalls, and
  // landing the superseded legacy broker over that rotation would revoke the sign-in.
  // The re-read uses readStoredBundle, which never migrates, so no lock recursion.
  var migrated = await withBundleLock(epoch, async function (owner) {
    var current;
    try { current = await readStoredBundleRaw(epoch); } catch (e) { return stored; }
    if (hasTokenCredential(current)) return current;
    // Fenced out: legacy keys stay intact for the next attempt, bundle still returned.
    if (!owner || accountChanged(epoch) || !(await lockStillHeld(epoch, owner))) {
      return legacy;
    }
    var writeOk = false;
    try { await writeTokenBundle(epoch, legacy); writeOk = true; } catch (e) {}
    // Both reads must have succeeded and the write must have landed: after a partial
    // read the legacy keys may still hold the only copy of the other credential, and
    // after a failed write they are the only copy, so they stay for the next attempt.
    if (accessOk && brokerOk && writeOk) {
      try { await removeLegacyTokens(); } catch (e) {}
    }
    return legacy;
  });
  return migrated;
}

/** Put [bundle] at [epoch], or clear that key when it holds no credential.
 *  Resolves true only when the write (or clear) completed. */
async function holdTokenBundle(epoch, bundle, skipIfMoved) {
  try {
    if (hasTokenCredential(bundle)) {
      var current = await readStoredBundleRaw(epoch);  // throw aborts: a failed read must not look empty and be overwritten
      if (skipIfMoved && bundleMoved(current, bundle)) return false;
      await writeTokenBundle(epoch, bundle);
    } else {
      if (skipIfMoved) {
        var currentEmpty = await readStoredBundleRaw(epoch);
        if (bundleMoved(currentEmpty, bundle)) return false;
      }
      return await removeTokenBundle(epoch);
    }
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * An OAuth response as a stored bundle. A refresh response may omit broker_refresh, so the
 * stored broker survives it; an authorize on connect replaces it, or the old account's broker
 * would outlive the switch.
 */
function bundleFromResponse(response, prior, options) {
  var accessToken = String((response && response.access_token) || '').trim();
  if (!accessToken) throw { code: 'NO_ACCESS_TOKEN' };
  var brokerRefresh = String((response && response.broker_refresh) || '').trim();
  var replaceBroker = !!(options && options.replaceBroker);
  if (!brokerRefresh) {
    brokerRefresh = replaceBroker ? '' : (prior && prior.brokerRefresh) || '';
  }
  var expiresIn = Number((response && response.expires_in) || 0);
  var expiresAt = isFinite(expiresIn) && expiresIn > 0
    ? Date.now() + expiresIn * 1000
    : Date.now() + DEFAULT_TOKEN_TTL_MS;
  var bundle = {
    accessToken: accessToken,
    brokerRefresh: brokerRefresh,
    expiresAt: expiresAt,
  };
  // A refresh must not drop the account line connect stored; connect passes no prior.
  // Like the custom fields, the key appears only when there is an email to carry.
  if (!replaceBroker && prior && prior.accountEmail) bundle.accountEmail = prior.accountEmail;
  return bundle;
}

/**
 * A custom OAuth client refreshes straight against Google, because the shared broker cannot
 * hold one user's client secret. Resolves to {bundle} or {revoked}; a network failure gives
 * neither, so the caller keeps the token it already had.
 */
async function refreshCustomToken(bundle) {
  var form = 'client_id=' + encodeURIComponent(bundle.customClientId) +
    '&client_secret=' + encodeURIComponent(bundle.customClientSecret) +
    '&refresh_token=' + encodeURIComponent(bundle.customRefreshToken) +
    '&grant_type=refresh_token';
  var response;
  try {
    response = await fetch(TOKEN_BASE + '/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
  } catch (e) {
    if (e && (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError')) {
      return { permissionDenied: true };
    }
    return {};
  }
  if (response.status === 400 || response.status === 401) {
    // Google puts the machine code (for example invalid_grant) in the JSON body.
    var oauthCode = '';
    try {
      var body = await withTimeout(response.json(), ERROR_BODY_TIMEOUT_MS);
      if (body && typeof body.error === 'string') oauthCode = body.error.trim();
    } catch (e) {}
    return oauthCode ? { revoked: true, code: oauthCode } : { revoked: true };
  }
  if (!response.ok) return {};
  var json;
  try { json = await response.json(); } catch (e) { return {}; }
  var accessToken = String((json && json.access_token) || '').trim();
  if (!accessToken) return {};
  var expiresIn = Number((json && json.expires_in) || 0);
  var result = {
    bundle: {
      accessToken: accessToken,
      brokerRefresh: '',
      expiresAt: isFinite(expiresIn) && expiresIn > 0
        ? Date.now() + expiresIn * 1000
        : Date.now() + DEFAULT_TOKEN_TTL_MS,
      customClientId: bundle.customClientId,
      customClientSecret: bundle.customClientSecret,
      customRefreshToken: bundle.customRefreshToken,
    },
  };
  // A refresh must not drop the account line (mirror bundleFromResponse).
  if (bundle.accountEmail) result.bundle.accountEmail = bundle.accountEmail;
  return result;
}

// One writer at a time inside this module instance only; another instance never queues
// here. Cross-instance serialization is the bundle lock below, on top of the epoch key.
var tokenLock = Promise.resolve();

function withTokenLock(task) {
  var result = tokenLock.then(function () { return task(); });
  tokenLock = result.then(function () {}, function () {});
  return result;
}

// Cross-instance complement to [tokenLock]: one epoch's bundle check-and-write runs under a
// lock key in shared secureStorage. The lock serializes instances normally; ownership is
// re-checked immediately before each fenced write/delete, so a stolen or lost lock aborts
// the write instead of overwriting a newer bundle. Exceptions: the disconnect sweep
// deletes dead epochs anyway, restore cleanup removes dead copies, and connect writes a
// brand-new epoch key. The network refresh stays outside the lock; only the CAS read and
// its write/delete are inside. The residual window is the single storage op between the
// fencing read and the write landing. When no lock is acquired, the fenced write/delete
// is skipped entirely and the stored token is handed back as-is.
var BUNDLE_LOCK_TTL_MS = 30000;
var BUNDLE_LOCK_WAIT_MS = 5000;
var NO_TIMER_LOCK_RETRIES = 80;
var bundleLockCounter = 0;

// The Pebble app's plugin JS engine exposes no timers (setTimeout throws), so waiting
// cannot be scheduled there. Host request timeouts bound those calls instead.
var HAS_TIMERS = false;
try {
  HAS_TIMERS = typeof setTimeout === 'function' && typeof clearTimeout === 'function';
} catch (e) {}

function bundleLockKey(epoch) {
  return tokenKey(epoch) + '.lock';
}

function bundleLockOwner() {
  bundleLockCounter += 1;
  return Date.now().toString(36) + '.' + bundleLockCounter + '.' +
    Math.random().toString(36).slice(2);
}

function lockDelay(ms) {
  if (!HAS_TIMERS) return Promise.resolve();
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

/** The lock at [epoch] as {owner, expiresAt}, or null when absent or unreadable. */
async function readBundleLock(epoch) {
  var raw;
  raw = await withTimeout(Pebble.secureStorage.getItem(bundleLockKey(epoch)), 5000);
  if (!raw) return null;
  var parsed = null;
  try { parsed = JSON.parse(raw); } catch (e) { return null; }
  if (!parsed || typeof parsed.owner !== 'string' || !parsed.owner) return null;
  var expiresAt = Number(parsed.expiresAt);
  return { owner: parsed.owner, expiresAt: isFinite(expiresAt) ? expiresAt : 0 };
}

/** Owner string when the lock is held by this call, else null (caller must not write). */
async function acquireBundleLock(epoch) {
  var owner = bundleLockOwner();
  var deadline = Date.now() + BUNDLE_LOCK_WAIT_MS;
  var attempts = 0;
  try {
    while (Date.now() < deadline) {
      attempts += 1;
      var held = await readBundleLock(epoch);
      if (!held || held.expiresAt <= Date.now()) {
        await Pebble.secureStorage.setItem(bundleLockKey(epoch),
          JSON.stringify({ owner: owner, expiresAt: Date.now() + BUNDLE_LOCK_TTL_MS }));
        var confirm = await readBundleLock(epoch);
        if (confirm && confirm.owner === owner && confirm.expiresAt > Date.now()) return owner;
      }
      // No timers on device: yield through the host bridge for a bounded number of
      // retries so a brief concurrent holder can release its lock.
      if (!HAS_TIMERS) {
        if (attempts >= NO_TIMER_LOCK_RETRIES) return null;
        await Promise.resolve();
        continue;
      }
      await lockDelay(25);
    }
    return null;
  } catch (e) {
    return null;
  }
}

async function releaseBundleLock(epoch, owner) {
  if (!owner) return;
  try {
    var held = await readBundleLock(epoch);
    if (held && held.owner === owner) {
      var again = await readBundleLock(epoch);
      if (again && again.owner === owner && again.expiresAt === held.expiresAt) {
        await secureRemove(bundleLockKey(epoch));
      }
    }
  } catch (e) {}
}

/** Rewrites [owner]'s lock at [epoch] with a fresh TTL; true only when it still held it. */
async function refreshBundleLock(epoch, owner) {
  if (!owner) return false;
  try {
    var held = await readBundleLock(epoch);
    if (!held || held.owner !== owner) return false;
    await Pebble.secureStorage.setItem(bundleLockKey(epoch),
      JSON.stringify({ owner: owner, expiresAt: Date.now() + BUNDLE_LOCK_TTL_MS }));
    var confirm = await readBundleLock(epoch);
    return !!(confirm && confirm.owner === owner && confirm.expiresAt > Date.now());
  } catch (e) { return false; }
}

/** True only while the lock at [epoch] still names [owner] unexpired. Failure reads lost. */
async function lockStillHeld(epoch, owner) {
  if (!owner) return false;
  try {
    var held = await readBundleLock(epoch);
    return !!(held && held.owner === owner && held.expiresAt > Date.now());
  } catch (e) {
    return false;
  }
}

async function withBundleLock(epoch, task) {
  var owner = await acquireBundleLock(epoch);
  try {
    return await task(owner);
  } finally {
    await releaseBundleLock(epoch, owner);
  }
}

/**
 * Hand a rotation off to the live epoch when the captured epoch went stale mid-refresh:
 * [nextBundle] lands at the live epoch only when its stored bundle is this same account's
 * [baseBundle] pre-rotation copy, so a cancelled connect's restore (already finished, or
 * finished while this refresh was out) cannot resurrect the superseded bundle. A different
 * account's live bundle or an empty post-disconnect epoch never receives the write. The
 * caller holds the captured-epoch lock, so this nested locks ascend in epoch order.
 */
async function adoptRotationAtLiveEpoch(capturedEpoch, baseBundle, nextBundle) {
  var liveEpoch = accountEpoch();
  if (liveEpoch <= capturedEpoch) return;
  await withBundleLock(liveEpoch, async function (liveOwner) {
    var liveStored;
    try { liveStored = await readStoredBundleRaw(liveEpoch); } catch (e) { return; }
    var hasCreds = !!(liveStored.accessToken || liveStored.brokerRefresh ||
      liveStored.customRefreshToken);
    if (!hasCreds || bundleMoved(liveStored, baseBundle) || !liveOwner ||
      !(await lockStillHeld(liveEpoch, liveOwner))) return;
    try { await writeTokenBundle(liveEpoch, nextBundle); } catch (e) {}
  });
}

// A broker refresh that never resolves must not hold the lock: disconnect would wait for it
// for ever. The abandoned call is ignored; nothing writes its result.
// The Pebble app abandons source and action requests at 20 seconds; every wait inside
// them has to finish earlier. On device the plugin engine has no timers, so these only
// bound emulator and test runs; the host timeout is the real limit there.
var REFRESH_TIMEOUT_MS = 8000;
var API_TIMEOUT_MS = 6000;
var ERROR_BODY_TIMEOUT_MS = 1500;
var UNITS_TIMEOUT_MS = 3000;
var REQUEST_BUDGET_MS = 18000;
// Sign-in has to answer inside the Pebble app's 5-minute config-request timeout. The
// total budgets sit under the config page's own 270 s and 180 s waits even when the
// plugin engine has no timers to enforce the per-step timeouts.
var CONNECT_AUTHORIZE_TIMEOUT_MS = 180000;
var CONNECT_TOTAL_TIMEOUT_MS = 240000;
var CONNECT_LOOKUP_TIMEOUT_MS = 8000;
var CONNECT_EMAIL_TIMEOUT_MS = 4000;
var CUSTOM_CONNECT_TOTAL_TIMEOUT_MS = 150000;

/** [promise] unless it takes longer than [ms]; the timer never outlives the race. */
function withTimeout(promise, ms) {
  if (!HAS_TIMERS) return Promise.resolve(promise);
  var timer = null;
  var timeout = new Promise(function (resolve, reject) {
    timer = setTimeout(function () { reject({ code: 'REFRESH_TIMEOUT' }); }, ms);
  });
  function done() { clearTimeout(timer); }
  return Promise.race([promise, timeout]).then(function (value) {
    done();
    return value;
  }, function (error) {
    done();
    throw error;
  });
}

/**
 * A usable access token for the account this call started on, refreshed through the broker
 * when it is near expiry. The bundle is read and written under that epoch, so a concurrent
 * switch writes a different key: a late write lands on the old epoch and stays unread, and
 * the caller gets '' rather than a token that belongs to someone else.
 */
async function ensureAccessToken(options) {
  var force = !!(options && options.force);
  var expectedEpoch = options && options.epoch;
  var state = options && options.state;
  var deadline = options && options.deadline;
  var epoch = accountEpoch();
  if (expectedEpoch !== undefined && epoch !== expectedEpoch) return '';
  var bundle = await readTokenBundle(epoch);
  var token = bundle.accessToken;
  if (!force && token && !shouldRefresh(bundle.expiresAt, Date.now())) {
    return accountChanged(epoch) ? '' : token;
  }
  if (!HAS_TIMERS && deadline && Date.now() >= deadline) return accountChanged(epoch) ? '' : token;
  if (bundle.customRefreshToken) {
    var custom = null;
    try {
      custom = await withTimeout(refreshCustomToken(bundle), REFRESH_TIMEOUT_MS);
    } catch (e) {
      return accountChanged(epoch) ? '' : token;
    }
    if (custom.revoked) {
      var revokedCustom = await withTokenLock(async function () {
        return await withBundleLock(epoch, async function (owner) {
          var currentCustom;
          try { currentCustom = await readStoredBundleRaw(epoch); } catch (e) { return token; }
          if (bundleMoved(currentCustom, bundle)) return currentCustom.accessToken;
          if (state) state.revoked = true;
          // Fenced out (no lock, lost lock, or dead epoch): never delete, hand back stored.
          if (!owner || accountChanged(epoch) || !(await lockStillHeld(epoch, owner))) {
            var storedNow = null;
            try { storedNow = await readStoredBundleRaw(epoch); } catch (e) { return token; }
            return hasTokenCredential(storedNow) ? storedNow.accessToken : '';
          }
          await removeTokenBundle(epoch);
          return '';
        });
      });
      return accountChanged(epoch) ? '' : revokedCustom;
    }
    // Success path enters the lock (and live adoption) even after a switch; the {}
    // network-failure outcome keeps the account gate.
    if (!custom.bundle) return accountChanged(epoch) ? '' : token;
    var refreshedCustom = await withTokenLock(async function () {
      return await withBundleLock(epoch, async function (owner) {
        var currentCustomWrite;
        try { currentCustomWrite = await readStoredBundleRaw(epoch); } catch (e) { return token; }
        if (bundleMoved(currentCustomWrite, bundle)) return currentCustomWrite.accessToken;
        // Handoff: write at the captured epoch even if it just stopped being live. A
        // cancelled connect's restore adopts this rotation; the outer gate below still
        // returns '' on a switch. If no lock is available, keep the fresh token for this
        // call; a lock that was held and then lost must not reuse a stale result.
        if (!owner) return custom.bundle.accessToken;
        if (!(await lockStillHeld(epoch, owner))) {
          var lostStored = null;
          try { lostStored = await readStoredBundleRaw(epoch); } catch (e) { return token; }
          return hasTokenCredential(lostStored) ? lostStored.accessToken : '';
        }
        if (accountChanged(epoch)) {
          await adoptRotationAtLiveEpoch(epoch, bundle, custom.bundle);
        }
        // Adoption may have waited out this lock's TTL: re-fence before the captured write.
        if (!(await lockStillHeld(epoch, owner))) {
          var lostStored2 = null;
          try { lostStored2 = await readStoredBundleRaw(epoch); } catch (e) { return token; }
          return hasTokenCredential(lostStored2) ? lostStored2.accessToken : '';
        }
        if (accountChanged(epoch) && !(currentCustomWrite && (currentCustomWrite.accessToken || currentCustomWrite.brokerRefresh || currentCustomWrite.customRefreshToken))) return token;
        try {
          await writeTokenBundle(epoch, custom.bundle);
        } catch (e) {
          return token;
        }
        return custom.bundle.accessToken;
      });
    });
    return accountChanged(epoch) ? '' : refreshedCustom;
  }
  if (!bundle.brokerRefresh) return accountChanged(epoch) ? '' : token;

  var response = null;
  try {
    response = await withTimeout(Pebble.oauth.refresh(OAUTH_SLUG, bundle.brokerRefresh),
      REFRESH_TIMEOUT_MS);
  } catch (error) {
    // A switched account gets nothing back, and its tokens are not ours to clear.
    if (accountChanged(epoch)) return '';
    if (error && error.code === 'REFRESH_REVOKED') {
      var revokedBroker = await withTokenLock(async function () {
        return await withBundleLock(epoch, async function (owner) {
          var currentBroker;
          try { currentBroker = await readStoredBundleRaw(epoch); } catch (e) { return token; }
          if (bundleMoved(currentBroker, bundle)) return currentBroker.accessToken;
          if (state) state.revoked = true;
          // Fenced out (no lock, lost lock, or dead epoch): never delete, hand back stored.
          if (!owner || accountChanged(epoch) || !(await lockStillHeld(epoch, owner))) {
            var storedNow = null;
            try { storedNow = await readStoredBundleRaw(epoch); } catch (e) { return token; }
            return hasTokenCredential(storedNow) ? storedNow.accessToken : '';
          }
          // Only this epoch's bundle: another account's tokens are another key.
          await removeTokenBundle(epoch);
          await removeLegacyTokens();
          return '';
        });
      });
      return accountChanged(epoch) ? '' : revokedBroker;
    }
    return token;
  }
  var next = null;
  try {
    next = bundleFromResponse(response, bundle, { replaceBroker: false });
  } catch (e) {
    if (accountChanged(epoch)) return '';
    // A malformed refresh response leaves the stored token in place like a network fault.
    return token;
  }
  var refreshedBroker = await withTokenLock(async function () {
    return await withBundleLock(epoch, async function (owner) {
      var currentBrokerWrite;
      try { currentBrokerWrite = await readStoredBundleRaw(epoch); } catch (e) { return token; }
      if (bundleMoved(currentBrokerWrite, bundle)) return currentBrokerWrite.accessToken;
      // Handoff: write at the captured epoch even if it just stopped being live. A
      // cancelled connect's restore adopts this rotation; the outer gate below still
      // returns '' on a switch. If no lock is available, keep the fresh token for this
      // call; a lock that was held and then lost must not reuse a stale result.
      if (!owner) return next.accessToken;
      if (!(await lockStillHeld(epoch, owner))) {
        var lostStoredBroker = null;
        try { lostStoredBroker = await readStoredBundleRaw(epoch); } catch (e) { return token; }
        return hasTokenCredential(lostStoredBroker) ? lostStoredBroker.accessToken : '';
      }
      if (accountChanged(epoch)) {
        await adoptRotationAtLiveEpoch(epoch, bundle, next);
      }
      // Adoption may have waited out this lock's TTL: re-fence before the captured write.
      if (!(await lockStillHeld(epoch, owner))) {
        var lostStoredBroker2 = null;
        try { lostStoredBroker2 = await readStoredBundleRaw(epoch); } catch (e) { return token; }
        return hasTokenCredential(lostStoredBroker2) ? lostStoredBroker2.accessToken : '';
      }
      if (accountChanged(epoch) && !(currentBrokerWrite && (currentBrokerWrite.accessToken || currentBrokerWrite.brokerRefresh || currentBrokerWrite.customRefreshToken))) return token;
      try {
        await writeTokenBundle(epoch, next);
      } catch (e) {
        // One key, one write: the stored bundle is untouched, so its token still works.
        return token;
      }
      return next.accessToken;
    });
  });
  // A write that lost the account landed on the old epoch's key, which nothing reads.
  return accountChanged(epoch) ? '' : refreshedBroker;
}

// ---------------------------------------------------------------- API

/** The known Google Health error code from a failed JSON response, or ''. */
async function googleFailureCode(response) {
  try {
    if (!response || typeof response.json !== 'function') return '';
    var body = await withTimeout(response.json(), ERROR_BODY_TIMEOUT_MS);
    var err = body && body.error;
    if (!err || typeof err !== 'object') return '';
    var reasons = [];
    if (Array.isArray(err.details)) {
      err.details.forEach(function (d) {
        if (d && typeof d.reason === 'string') reasons.push(d.reason);
      });
    }
    if (Array.isArray(err.errors)) {
      err.errors.forEach(function (d) {
        if (d && typeof d.reason === 'string') reasons.push(d.reason);
      });
    }
    if (typeof err.reason === 'string') reasons.push(err.reason);
    var text = reasons.join(' ') + ' ' + String(err.status || '') + ' ' + String(err.message || '');
    if (/ACCOUNT_NOT_LINKED/i.test(text) || /not linked to Google Health/i.test(text)) return 'NOT_LINKED';
    if (/ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(text)) return 'SCOPE_INSUFFICIENT';
    if (/SERVICE_DISABLED/i.test(text) || /accessNotConfigured/i.test(text) ||
      /API[^.]*not enabled/i.test(text) || /has not been used in project/i.test(text)) {
      return 'SERVICE_DISABLED';
    }
  } catch (e) {}
  return '';
}

/** Resolves to { ok, status, json }; never rejects and never exposes the body in logs. */
async function apiRequest(token, method, path, body) {
  var headers = { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  try {
    var response = await withTimeout(fetch(API_BASE + path, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }), API_TIMEOUT_MS);
    if (!response.ok) {
      var failed = { ok: false, status: response.status, json: null };
      if (response.status === 400 || response.status === 403) {
        var failure = await googleFailureCode(response);
        if (failure) failed.code = failure;
      }
      return failed;
    }
    return { ok: true, status: response.status, json: await withTimeout(response.json(), API_TIMEOUT_MS) };
  } catch (e) {
    // A blocked fetch rejects with NotAllowedError; that is a permission, not a network fault.
    if (e && (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError')) {
      return { ok: false, status: 0, code: 'PERMISSION_DENIED', json: null };
    }
    return { ok: false, status: 0, json: null };
  }
}

/** All of today's heart samples, following nextPageToken across pages. */
async function loadHeartSeries(token, now, deadline) {
  var base = heartSeriesQuery(now);
  var all = [];
  var next = '';
  var seen = {};
  var first = null;
  for (var page = 0; page < HEART_MAX_PAGES; page += 1) {
    // Keep the pages already fetched instead of starting a page that would outlast the handler.
    if (page > 0 && deadline && Date.now() + API_TIMEOUT_MS > deadline) break;
    var path = base + (next ? '&pageToken=' + encodeURIComponent(next) : '');
    var result = await apiRequest(token, 'GET', path);
    if (!result.ok) {
      if (!first) return result;
      break;
    }
    if (!result.json || !Array.isArray(result.json.dataPoints)) {
      if (!first) return result;
      break;
    }
    if (!first) first = result;
    Array.prototype.push.apply(all, result.json.dataPoints);
    next = typeof result.json.nextPageToken === 'string' ? result.json.nextPageToken : '';
    if (!next || seen[next]) break;
    seen[next] = true;
  }
  return { ok: true, status: first.status, json: { dataPoints: all } };
}

function errorCodeFor(status) {
  // Only 401 revokes the grant. A 403 is a refused metric, not an auth abort.
  if (status === 'PERMISSION_DENIED') return 'PERMISSION_DENIED';
  if (status === 401) return 'AUTH_REQUIRED';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 0) return 'OFFLINE';
  return 'UNKNOWN';
}

/**
 * A Google account without a Health profile returns 400 from /identity. The grant can be
 * valid and still have nowhere to read from, so connect warns before the first fetch fails.
 */
async function checkLinkedAccount(token) {
  try {
    var response = await withTimeout(fetch(API_BASE + '/v4/users/me/identity', {
      headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' },
    }), CONNECT_LOOKUP_TIMEOUT_MS);
    if (response.ok) return { ok: true };
    if (response.status === 401) return { ok: false, code: 'AUTH_REQUIRED' };
    if (response.status === 400) {
      var reason400 = await googleFailureCode(response);
      return { ok: false, code: reason400 || 'NOT_LINKED' };
    }
    if (response.status === 403) {
      var reason403 = await googleFailureCode(response);
      return { ok: false, code: reason403 || 'UNKNOWN' };
    }
    return { ok: false, code: 'UNKNOWN' };
  } catch (e) {
    if (e && (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError')) {
      return { ok: false, code: 'PERMISSION_DENIED' };
    }
    return { ok: false, code: 'UNKNOWN' };
  }
}

/**
 * The signed-in account's email, for the settings page only. The identity endpoint carries
 * Google IDs but no email, so this asks the OIDC userinfo endpoint; it answers only when the
 * grant includes the email scope, and anything else is '' so the page simply omits the line.
 */
async function fetchAccountEmail(token) {
  try {
    var response = await withTimeout(fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' },
    }), CONNECT_EMAIL_TIMEOUT_MS);
    if (!response.ok) return '';
    var json = await withTimeout(response.json(), CONNECT_EMAIL_TIMEOUT_MS);
    var email = json && typeof json.email === 'string' ? json.email.trim() : '';
    return email.length <= 254 && email.indexOf('@') > 0 ? email : '';
  } catch (e) {
    return '';
  }
}

/** A custom client is usable only when all three parts are present and not absurdly long. */
function customTokenBundle(message) {
  function text(value) {
    return typeof value === 'string' ? value.trim() : '';
  }
  var bundle = {
    accessToken: '',
    brokerRefresh: '',
    expiresAt: 0,
    customClientId: text(message && message.clientId),
    customClientSecret: text(message && message.clientSecret),
    customRefreshToken: text(message && message.refreshToken),
  };
  if (!bundle.customClientId || !bundle.customClientSecret || !bundle.customRefreshToken) {
    return null;
  }
  if (bundle.customClientId.length > 512 || bundle.customClientSecret.length > 512 ||
    bundle.customRefreshToken.length > 2048) return null;
  return bundle;
}

function sleepQuery(now) {
  var filter = 'sleep.interval.civil_end_time >= "' + civilDateString(now, -6) +
    '" AND sleep.interval.civil_end_time < "' + civilDateString(now, 1) + '"';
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
    encodeURIComponent(filter) + '&pageSize=10000';
}

function restingHeartRateQuery(now) {
  var filter = 'daily_resting_heart_rate.date >= "' + civilDateString(now, -6) + '"';
  return '/v4/users/me/dataTypes/daily-resting-heart-rate/dataPoints?filter=' +
    encodeURIComponent(filter) + '&pageSize=7';
}

function spo2Query(now) {
  var filter = 'daily_oxygen_saturation.date >= "' + civilDateString(now, -6) + '"';
  return '/v4/users/me/dataTypes/daily-oxygen-saturation/dataPoints?filter=' +
    encodeURIComponent(filter) + '&pageSize=1';
}

function sleepTemperatureQuery(now) {
  var filter = 'daily_sleep_temperature_derivations.date >= "' +
    civilDateString(now, -6) + '"';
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

/** Seven daily buckets ending today, for the forecast overlay. */
function forecastQuery(now) {
  var body = {
    range: { start: { date: civilDate(now, -6) }, end: { date: civilDate(now, 1) } },
    windowSizeDays: 1,
    pageSize: 7,
  };
  return [
    ['POST', rollupPath('steps'), body],
    ['POST', rollupPath('active-minutes'), body],
    ['POST', rollupPath('heart-rate'), body],
  ];
}

/** Exercise sessions from the last seven local days, newest first. */
function workoutsQuery(now) {
  var at = now instanceof Date ? now : new Date(now);
  var start = new Date(at.getFullYear(), at.getMonth(), at.getDate() - 6);
  var filter = 'exercise.interval.civil_start_time >= "' + localDate(start.getTime()) + '"';
  return '/v4/users/me/dataTypes/exercise/dataPoints?filter=' +
    encodeURIComponent(filter) + '&pageSize=25';
}

/** The paired wearables; the only reading that carries their battery. */
function pairedDevicesQuery() {
  return '/v4/users/me/pairedDevices';
}

// ---------------------------------------------------------------- parsing

/** Today's step total from the daily rollup. */
function parseSteps(body) {
  var point = body && Array.isArray(body.rollupDataPoints) && body.rollupDataPoints[0];
  return point && point.steps ? safeParse(point.steps.countSum) : null;
}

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

/** Interval end (or start) used to order sleep sessions. */
function sleepKey(sleep) {
  var interval = (sleep && sleep.interval) || {};
  return interval.endTime || interval.civilEndTime || interval.startTime ||
    interval.civilStartTime || '';
}

/** Length of a session in minutes, preferring the sleep period over time asleep. */
function sleepLength(sleep) {
  var summary = (sleep && sleep.summary) || {};
  var period = safeParse(summary.minutesInSleepPeriod);
  return period !== null ? period : safeParse(summary.minutesAsleep);
}

/**
 * Minutes asleep, efficiency and stage minutes from the night. A nap is often the latest
 * session, so the main sleep wins; without that flag the longest session wins.
 */
function parseSleep(body) {
  var points = (body && body.dataPoints) || [];
  var main = null;
  var mainKey = '';
  var longest = null;
  var longestLength = -1;
  points.forEach(function (point) {
    var sleep = point && point.sleep;
    if (!sleep) return;
    if (sleep.metadata && sleep.metadata.mainSleep === true) {
      var key = sleepKey(sleep);
      if (!main || key > mainKey) {
        main = sleep;
        mainKey = key;
      }
    }
    var length = sleepLength(sleep);
    if (length !== null && (longest === null || length > longestLength)) {
      longest = sleep;
      longestLength = length;
    }
  });
  var chosen = main || longest;
  var summary = (chosen && chosen.summary) || {};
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

/**
 * 24 hourly average bpm for today in local hours; 0 means no reading in that hour.
 * Null means the request itself failed, which is different from an empty day.
 */
function parseHeartSeries(body, now, device) {
  if (!body || !Array.isArray(body.dataPoints)) return null;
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

/** Whole bpm inside one byte, rounded once so hex and numeric share the same values. */
function heartSeriesValues(series) {
  return series.map(function (bpm) {
    return Math.max(0, Math.min(255, Math.round(bpm) || 0));
  });
}

/** Two hex characters per hour, so the bridge can hand the watch a byte array. */
function seriesHex(series) {
  return heartSeriesValues(series).map(function (bpm) {
    return (bpm < 16 ? '0' : '') + bpm.toString(16);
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

/** Seconds from a google-duration string such as "900s". */
function durationSeconds(value) {
  if (typeof value === 'number' && isFinite(value)) return Math.max(0, Math.round(value));
  if (typeof value !== 'string') return 0;
  var match = /^([0-9]+(?:\.[0-9]+)?)s$/.exec(value);
  return match ? Math.round(parseFloat(match[1])) : 0;
}

/** Recent exercise sessions with the summary metrics the settings page can show. */
function parseWorkouts(body) {
  if (!body || !Array.isArray(body.dataPoints)) return null;
  var out = [];
  body.dataPoints.forEach(function (point) {
    var exercise = point && point.exercise;
    var interval = exercise && exercise.interval;
    if (!interval || typeof interval.startTime !== 'string') return;
    var start = Date.parse(interval.startTime);
    if (!isFinite(start)) return;
    var end = Date.parse(interval.endTime);
    var duration = durationSeconds(exercise.activeDuration);
    if (!duration && isFinite(end) && end > start) duration = Math.round((end - start) / 1000);
    var metrics = exercise.metricsSummary || {};
    var zones = metrics.heartRateZoneDurations || {};
    var pace = metrics.averagePaceSecondsPerMeter;
    if (typeof pace !== 'number' || !isFinite(pace) || pace <= 0) {
      var speed = metrics.averageSpeedMillimetersPerSecond;
      pace = typeof speed === 'number' && speed > 0 ? 1000 / speed : 0;
    }
    out.push({
      type: exercise.exerciseType || '',
      name: exercise.displayName || exercise.exerciseType || 'Workout',
      start: Math.round(start / 1000),
      date: localDate(start),
      durationMin: Math.round(duration / 60),
      calories: typeof metrics.caloriesKcal === 'number' ? Math.round(metrics.caloriesKcal) : null,
      distanceM: typeof metrics.distanceMillimeters === 'number'
        ? Math.round(metrics.distanceMillimeters / 1000) : null,
      steps: safeParse(metrics.steps),
      avgHr: safeParse(metrics.averageHeartRateBeatsPerMinute),
      paceSecPerKm: pace > 0 ? Math.round(pace * 1000) : null,
      zoneLight: durationSeconds(zones.lightTime),
      zoneModerate: durationSeconds(zones.moderateTime),
      zoneVigorous: durationSeconds(zones.vigorousTime),
      zonePeak: durationSeconds(zones.peakTime),
      splits: Array.isArray(exercise.splitSummaries) ? exercise.splitSummaries.length : 0,
      notes: typeof exercise.notes === 'string' ? truncateUtf8Bytes(exercise.notes, 240) : '',
    });
  });
  out.sort(function (a, b) { return b.start - a.start; });
  return out.slice(0, 25);
}

/** YYYY-MM-DD from a google.type.Date. */
function civilKey(date) {
  if (!date || typeof date.year !== 'number') return '';
  function two(n) { return (n < 10 ? '0' : '') + n; }
  return date.year + '-' + two(date.month) + '-' + two(date.day);
}

/** Seven day rows, oldest first, from the three rollups forecastQuery asks for. */
function parseForecast(bodies, now) {
  var at = now instanceof Date ? now : new Date(now);
  var days = [];
  var index = {};
  for (var back = WATCH_FORECAST_DAYS - 1; back >= 0; back -= 1) {
    var day = new Date(at.getFullYear(), at.getMonth(), at.getDate() - back);
    var row = { date: localDate(day.getTime()), steps: null, activeMinutes: null, avgHr: null };
    days.push(row);
    index[row.date] = row;
  }
  function each(body, apply) {
    var points = (body && body.rollupDataPoints) || [];
    points.forEach(function (point) {
      var row = index[civilKey(point && point.civilStartTime && point.civilStartTime.date)];
      if (row) apply(row, point);
    });
  }
  each(bodies[0], function (row, point) {
    row.steps = point.steps ? safeParse(point.steps.countSum) : null;
  });
  each(bodies[1], function (row, point) {
    var levels = point.activeMinutes && point.activeMinutes.activeMinutesRollupByActivityLevel;
    if (!Array.isArray(levels)) return;
    var total = 0;
    var found = false;
    levels.forEach(function (level) {
      var minutes = safeParse(level && level.activeMinutesSum);
      if (minutes === null) return;
      total += minutes;
      found = true;
    });
    if (found) row.activeMinutes = total;
  });
  each(bodies[2], function (row, point) {
    var avg = point.heartRate && point.heartRate.beatsPerMinuteAvg;
    if (typeof avg === 'number' && isFinite(avg) && avg > 0) row.avgHr = Math.round(avg);
  });
  return days;
}

// Blob layout constants, mirroring WORKOUT_* in src/c/storage.h (the phone cannot include it).
var WATCH_BLOB_VERSION = 4;
var WATCH_HEADER_BYTES = 2;
var WATCH_RECORD_BYTES = 10;
var WATCH_SESSION_MAX = 19;
var WATCH_FORECAST_DAYS = 7;

/** Watch type ids: 1..8, with 8 the fallback the watch names "Workout". */
var WATCH_TYPES = [
  ['WALK', 1], ['RUN', 2], ['BIK', 3], ['CYCL', 3],
  ['SWIM', 4], ['HIK', 5], ['WEIGHT', 6], ['YOGA', 7],  // API types are gerunds: HIKING, not HIKE
];

/** One byte of workout kind for the watch's small name table. */
function watchTypeId(type) {
  var name = String(type || '').toUpperCase();
  for (var i = 0; i < WATCH_TYPES.length; i += 1) {
    if (name.indexOf(WATCH_TYPES[i][0]) >= 0) return WATCH_TYPES[i][1];
  }
  return 8;
}

function clampByte(value) {
  if (typeof value !== 'number' || !isFinite(value) || value <= 0) return 0;
  return Math.min(255, Math.round(value));
}

/**
 * Compacts the seven day forecast and recent sessions into the bytes the watch stores.
 * Layout: version, count, count * 10 session bytes, 7 * 6 forecast bytes.
 */
/** CRC16-CCITT (poly 0x1021, init 0xFFFF) over blob bytes; appended little-endian so a
 * torn persist write fails validation on the watch instead of displaying wrong. */
function blobCrc16(bytes) {
  var crc = 0xFFFF;
  for (var i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] << 8;
    for (var bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
  }
  return crc;
}

function blobToHex(bytes) {
  var hex = '';
  bytes.forEach(function (byte) {
    hex += (byte < 16 ? '0' : '') + byte.toString(16);
  });
  return hex;
}

function appendForecastRows(bytes, forecast) {
  (forecast || []).forEach(function (row) {
    var steps = Math.min(65535, Math.max(0, Math.round(row.steps || 0)));
    var active = Math.min(65535, Math.max(0, Math.round(row.activeMinutes || 0)));
    bytes.push(steps & 0xff, (steps >> 8) & 0xff);
    bytes.push(active & 0xff, (active >> 8) & 0xff);
    bytes.push(clampByte(row.avgHr));
    bytes.push(0);
  });
}

function hasForecastData(forecast) {
  return (forecast || []).some(function (row) {
    return row && (row.steps > 0 || row.activeMinutes > 0 || row.avgHr > 0);
  });
}

function cachedBlobDates() {
  try {
    var dates = JSON.parse(localStorage.getItem(WATCH_BLOB_DATES_KEY));
    return Array.isArray(dates) && dates.length === WATCH_FORECAST_DAYS ? dates : null;
  } catch (e) {
    return null;
  }
}

function dateMidnight(dateText) {
  if (typeof dateText !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateText)) return null;
  var date = new Date(dateText + 'T12:00:00');
  if (isNaN(date.getTime()) || localDate(date.getTime()) !== dateText) return null;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function cachedBlobBytes() {
  var raw = null;
  try { raw = localStorage.getItem(WATCH_BLOB_KEY); } catch (e) { return null; }
  if (typeof raw !== 'string' || raw.length < 4 || raw.length % 2 !== 0) return null;
  if (!/^[0-9a-fA-F]+$/.test(raw)) return null;
  var bytes = [];
  for (var i = 0; i < raw.length; i += 2) bytes.push(parseInt(raw.substr(i, 2), 16));
  if (bytes[0] !== WATCH_BLOB_VERSION || bytes[1] > WATCH_SESSION_MAX) return null;
  if (bytes.length !== WATCH_HEADER_BYTES + bytes[1] * WATCH_RECORD_BYTES +
      WATCH_FORECAST_DAYS * 6 + 2) return null;
  var storedCrc = bytes[bytes.length - 2] | (bytes[bytes.length - 1] << 8);
  if (blobCrc16(bytes.slice(0, -2)) !== storedCrc) return null;
  return bytes;
}

function packWatchBlob(workouts, forecast, now) {
  var at = now instanceof Date ? now : new Date(now);
  var midnight = new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
  var list = (workouts || []).slice(0, WATCH_SESSION_MAX);
  var bytes = [WATCH_BLOB_VERSION, list.length];
  list.forEach(function (workout) {
    var start = new Date(workout.start * 1000);
    var startMidnight = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
    var dayOffset = Math.round((midnight - startMidnight) / DAY_MS);
    if (dayOffset < 0 || dayOffset > WATCH_FORECAST_DAYS - 1) return;
    var minutes = start.getHours() * 60 + start.getMinutes();
    // Ten bytes keep a long session honest: five-minute units, ten-metre units, and
    // 16-bit distance and calories (a 42 km run is 42 km, not 25.5).
    var metres = Math.min(65535, Math.max(0, Math.round((workout.distanceM || 0) / 10)));
    var calories = Math.min(65535, Math.max(0, Math.round(workout.calories || 0)));
    bytes.push(watchTypeId(workout.type));
    bytes.push(dayOffset);
    bytes.push(minutes & 0xff, (minutes >> 8) & 0xff);
    bytes.push(clampByte(Math.round((workout.durationMin || 0) / 5)));
    bytes.push(metres & 0xff, (metres >> 8) & 0xff);
    bytes.push(calories & 0xff, (calories >> 8) & 0xff);
    bytes.push(clampByte(workout.avgHr));
  });
  bytes[1] = (bytes.length - WATCH_HEADER_BYTES) / WATCH_RECORD_BYTES;
  appendForecastRows(bytes, forecast);
  var crc = blobCrc16(bytes);
  bytes.push(crc & 0xff, (crc >> 8) & 0xff);
  return blobToHex(bytes);
}

/** A paired device's battery level 0..100, or null when it reports none. */
function batteryLevel(device) {
  var level = roundValue(device && device.batteryLevel);
  if (level === null) return null;
  return Math.max(0, Math.min(100, level));
}

/** The device the battery comes from: a tracker first, then anything with a level. */
function batteryDevice(body) {
  var devices = body && Array.isArray(body.pairedDevices) ? body.pairedDevices : [];
  var usable = devices.filter(function (device) { return batteryLevel(device) !== null; });
  for (var i = 0; i < usable.length; i += 1) {
    if (usable[i].deviceType === 'TRACKER') return usable[i];
  }
  return usable[0] || null;
}

/** Truncate to a byte budget without splitting a UTF-8 sequence (the watch caps bytes). */
function truncateUtf8Bytes(text, maxBytes) {
  var bytes = 0;
  var out = '';
  for (var i = 0; i < text.length; i += 1) {
    var code = text.charCodeAt(i);
    var width = code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      width = 4;  // a surrogate pair encodes as one 4-byte sequence
      if (bytes + width > maxBytes) break;
      bytes += width;
      out += text[i] + text[i + 1];
      i += 1;
      continue;
    }
    if (bytes + width > maxBytes) break;
    bytes += width;
    out += text[i];
  }
  return out;
}

/** Battery level, status, last sync in epoch seconds and model name from the reply. */
function parsePairedDevices(body) {
  var device = batteryDevice(body);
  if (!device) return { level: -1, status: '', sync: 0, name: '' };
  var status = BATTERY_STATUSES.indexOf(device.batteryStatus) >= 0 ? device.batteryStatus : '';
  var at = typeof device.lastSyncTime === 'string' ? Date.parse(device.lastSyncTime) : NaN;
  var sync = isFinite(at) && at > 0 ? Math.floor(at / 1000) : 0;
  var name = truncateUtf8Bytes(
    typeof device.deviceVersion === 'string' ? device.deviceVersion.trim() : '',
    BATTERY_NAME_MAX);
  return { level: batteryLevel(device), status: status, sync: sync, name: name };
}

/**
 * Battery from one settled request. A 403 means the user has not granted the new
 * settings.readonly scope, so the watch Battery page shows the reconnect hint; any other
 * failure and an empty list read as no battery. Neither marks the summary stale.
 */
function parseBatteryResult(result) {
  var value = result && result.status === 'fulfilled' ? result.value : null;
  if (value && value.status === 403) return { level: -1, status: 'Reconnect', sync: 0, name: '' };
  if (!value || !value.ok) return { level: -1, status: '', sync: 0, name: '' };
  return parsePairedDevices(value.json);
}

/** Full device name, trimmed; empty when the point names no device. */
function pointDevice(point) {
  var device = point && point.dataSource && point.dataSource.device;
  var name = (device && device.displayName) || '';
  // The stored filter value is capped the same way, so a long name can still match.
  return String(name).trim().slice(0, DEVICE_MAX);
}

/** Device behind a data point, trimmed for the watch's small string fields. */
function deviceName(point) {
  return truncateUtf8Bytes(pointDevice(point), DEVICE_DISPLAY_MAX);
}

/** True when the point came from the chosen device, or when any device is accepted. */
function matchesDevice(point, device) {
  return !device || pointDevice(point) === device;
}

/** Newest sample from [device]; a point with no reading and no usable time cannot win. */
function latestHeartPoint(body, device) {
  var points = (body && body.dataPoints) || [];
  var latest = null;
  var latestTime = -1;
  points.forEach(function (point) {
    var heartRate = point && point.heartRate;
    if (!heartRate || !matchesDevice(point, device)) return;
    var bpm = safeParse(heartRate.beatsPerMinute);
    if (bpm === null || bpm <= 0) return;
    var at = saneTime(heartRate.sampleTime && heartRate.sampleTime.physicalTime);
    if (at === null || at <= latestTime) return;
    latest = point;
    latestTime = at;
  });
  return latest;
}

/** Newest dated resting value from [device]; a point with no reading and no sane date loses. */
function latestRestingPoint(body, device) {
  var points = (body && body.dataPoints) || [];
  var latest = null;
  var latestDate = -1;
  points.forEach(function (point) {
    var resting = point && point.dailyRestingHeartRate;
    var date = resting && resting.date;
    if (!date || !matchesDevice(point, device)) return;
    var bpm = safeParse(resting.beatsPerMinute);
    if (bpm === null || bpm <= 0) return;
    var at = saneDate(safeParse(date.year), safeParse(date.month), safeParse(date.day));
    if (at === null || at <= latestDate) return;
    latest = point;
    latestDate = at;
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

/**
 * Every metric at once; a failed metric is null and leaves the rest usable. [epoch] is the
 * account the caller started on: a switch mid-fetch owns none of this result.
 */
async function loadSummary(token, now, settings, epoch, deadline) {
  var device = settings && settings.heartDevice ? settings.heartDevice : '';
  var rollup = {
    range: { start: { date: civilDate(now) }, end: { date: civilDate(now, 1) } },
    windowSizeDays: 1,
    pageSize: 1,
  };
  var hourly = hourlyStepsQuery(now);
  // Request order is fixed: the first CORE are the summary, the rest are optional.
  var plan = [
    ['POST', '/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp', rollup],
    ['POST', '/v4/users/me/dataTypes/active-zone-minutes/dataPoints:dailyRollUp', rollup],
    ['GET', sleepQuery(now)],
    ['GET', heartRateQuery(now)],
    ['GET', restingHeartRateQuery(now)],
    ['GET', spo2Query(now)],
    ['GET', sleepTemperatureQuery(now)],
    ['POST', rollupPath('distance'), rollup],
    ['POST', rollupPath('floors'), rollup],
    ['POST', rollupPath('active-minutes'), rollup],
    ['POST', rollupPath('total-calories'), rollup],
    ['GET', latestPath('respiratory-rate-sleep-summary')],
    ['GET', latestPath('daily-heart-rate-variability')],
    ['GET', latestPath('weight')],
    ['GET', latestPath('vo2-max')],
    ['GET', heartSeriesQuery(now)],
    ['POST', hourly.path, hourly.body],
    ['GET', workoutsQuery(now)],
    ['GET', pairedDevicesQuery()],
  ];
  plan = plan.concat(forecastQuery(now));
  // Once availability is known, a metric the user turned off is not requested at all. An
  // undefined metrics object is the first run, which fetches everything so detection works.
  var metrics = settings && settings.metrics ? settings.metrics : null;
  // Aplite compiles out the Battery page, so its request buys nothing there; the battery
  // fields fall back to their empty values and the watch ignores them. The forecast runs
  // on every model: the blob needs its seven rows, and the session browser fits on Aplite.
  var aplite = watchPlatform() === 'aplite';
  var wanted = [];
  plan.forEach(function (request, index) {
    var gates = REQUEST_METRICS[index];
    var gated = index >= CORE || GATED_CORE.indexOf(index) >= 0;
    if (aplite && index === BATTERY_INDEX) return;
    // The Workouts page needs the exercise response even when the overview row is off.
    if (index === EXERCISE_INDEX) {
      wanted.push(index);
      return;
    }
    if (gated && gates.length && metrics &&
      !gates.some(function (key) { return metrics[key] === true; })) return;
    wanted.push(index);
  });
  // shortcut: the timerless plugin engine cannot time out one optional request; host
  // 20 s request timeout bounds the whole handler instead. Upgrade if host exposes timers/cancel.
  var settled = await Promise.allSettled(wanted.map(function (index) {
    if (index === HEART_SERIES_INDEX) return loadHeartSeries(token, now, deadline);
    return apiRequest(token, plan[index][0], plan[index][1], plan[index][2]);
  }));
  var results = plan.map(function () { return { status: 'skipped' }; });
  wanted.forEach(function (index, at) { results[index] = settled[at]; });

  // A 403 is a refused metric: unavailable here, never an auth abort and never a stale
  // summary. An optional 401 is the same for that metric: only a core 401 revokes the grant.
  // Network failures, timeouts and 5xx do leave the numbers partial.
  var answered = 0;
  var failed = false;
  // False when a core request answered without a body: a refusal or a failure.
  var coreOk = true;
  var refusedCore = 0;
  var ranCore = 0;
  // Metrics whose request failed for a transient reason prove nothing about availability.
  var pending = {};
  var auth = false;
  var fatal = '';
  var code = '';
  var status = 0;
  var bodies = results.map(function (result, index) {
    // The battery request never decides the summary's state: no staleness, no auth abort.
    if (index === BATTERY_INDEX) return null;
    if (!result || result.status === 'skipped') {
      return null;
    }
    if (index < CORE) ranCore += 1;
    var value = result.status === 'fulfilled' ? result.value : null;
    var failure = value && !value.ok ? value.code : '';
    // A missing required permission, disabled API or unlinked account is not a refused
    // metric: the core summary must surface it instead of looking merely unavailable.
    if (index < CORE && (failure === 'SCOPE_INSUFFICIENT' ||
      failure === 'SERVICE_DISABLED' || failure === 'NOT_LINKED')) {
      coreOk = false;
      failed = true;
      REQUEST_METRICS[index].forEach(function (key) { pending[key] = true; });
      if (!fatal) fatal = failure;
      return null;
    }
    // A refusal is final for that reading: unavailable here, never an auth abort, never stale.
    // An optional 401 is a refusal of that metric too, so the core summary still answers.
    if (value && !value.ok &&
      (value.status === 403 || (index >= CORE && value.status === 401))) {
      if (index < CORE) {
        coreOk = false;
        refusedCore += 1;
        // A core request always runs, so a refusal there is no proof the account lacks the
        // data. Recording false would hide the metric for ever with nothing left to retry it.
        REQUEST_METRICS[index].forEach(function (key) { pending[key] = true; });
      }
      return null;
    }
    if (!value || !value.ok) {
      // Only a core failure makes the published summary stale. A missing optional metric
      // leaves the rest of the summary current and is retried on the next refresh.
      if (index < CORE) failed = true;
      if (index < CORE) coreOk = false;
      // A network failure or timeout proves nothing about the metric, so it stays unknown.
      REQUEST_METRICS[index].forEach(function (key) { pending[key] = true; });
      if (value) {
        // Only a core request may revoke the grant; an optional failure never aborts.
        if (index < CORE && value.status === 401) auth = true;
        if (index < CORE && value.code && !code) code = value.code;
        // Code and status are each first-win independently: a 5xx and a 4xx are
        // UNKNOWN, a dead network is OFFLINE. Without this a 500 read as offline.
        if (index < CORE && value.status && !status) status = value.status;
      }
      return null;
    }
    // Only a real body counts as a summary answer: a refusal is never cached as "ok".
    if (index < CORE) answered += 1;
    return value.json;
  });

  if (auth) throw { code: 'AUTH_REQUIRED' };
  if (fatal) throw { code: fatal };
  if (!answered) {
    // A refused core is the server saying no, which is not the blocked-fetch permission
    // error: only that one asks the user to allow Internet for the app.
    throw { code: ranCore > 0 && refusedCore >= ranCore ? 'UNKNOWN' : (code || errorCodeFor(status)) };
  }

  // Device names are a union of what the watch has seen. An empty heart result refreshes
  // nothing, so it must not wipe the list the settings page already offers.
  var devices = bodies[3] ? collectDevices(bodies[3]) : [];
  // Not written for a switched account: the caller drops the rest of this result.
  if (devices.length && !accountChanged(epoch)) saveDevices(devices);

  var zones = parseActiveZoneParts(bodies[1]);
  var sleep = parseSleep(bodies[2]);
  var battery = parseBatteryResult(results[BATTERY_INDEX]);
  var temperature = parseSleepTemperature(bodies[6]);
  var spo2 = parseDailySpo2(bodies[5]);
  var exercise = parseExerciseDays(bodies[EXERCISE_INDEX], now);
  var workouts = parseWorkouts(bodies[EXERCISE_INDEX]);
  var forecastBodies = [bodies[FORECAST_INDEX], bodies[FORECAST_INDEX + 1], bodies[FORECAST_INDEX + 2]];
  var forecast = parseForecast(forecastBodies, now);
  if (!forecastBodies[0] || !forecastBodies[1] || !forecastBodies[2]) {
    // A failed rollup must not zero a good forecast already on the watch: reuse its rows.
    forecast = cachedForecastRows() || forecast;
  }
  // A parsed exercise response replaces the stored sessions; a skipped or failed one keeps
  // them from the cached blob. Forecast rows still reach the watch either way.
  if (!accountChanged(epoch) &&
      (workouts || hasForecastData(forecast) || cachedBlobOutdated(now))) {
    saveWatchBlob(workouts, forecast, now);
  }
  // Fallback provenance follows the reading that is actually shown, never a device on a
  // point that carried no value. It is a display string, so it takes the 20-character cap.
  var vitalsSource = '';
  if (spo2 !== null) {
    vitalsSource = deviceName((bodies[5] || {}).dataPoints && bodies[5].dataPoints[0]);
  } else if (temperature.nightly !== null) {
    vitalsSource = deviceName((bodies[6] || {}).dataPoints && bodies[6].dataPoints[0]);
  }
  return {
    // Every core request came back with a body. A 403 is a refusal, not a reading.
    coreOk: coreOk,
    stale: failed,
    // One real core answer is enough to detect; a refused core metric only makes its own
    // metric unavailable instead of blocking every other one.
    detectionReady: answered > 0,
    // Metrics a transient failure left unknown: detection keeps them enabled and retries.
    pendingMetrics: pending,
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
      vitalsSource: vitalsSource,
      spo2: spo2,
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
      workouts: workouts,
      forecast: forecast,
      // Always present, so PKJS can show the reconnect hint when the scope is missing.
      batteryLevel: battery.level,
      batteryStatus: battery.status,
      batterySync: battery.sync,
      batteryName: battery.name,
    },
  };
}

/**
 * Which metrics the last successful fetch actually produced, in METRIC_KEYS shape. A metric
 * listed in [pending] failed transiently, so it stays enabled rather than recording absence.
 */
function detectMetrics(values, pending) {
  var detected = {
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
  if (pending) {
    Object.keys(pending).forEach(function (key) {
      if (key in detected) detected[key] = true;
    });
  }
  return detected;
}

/** Forecast rows from the stored blob (its last 42 bytes), or null when none is usable. */
function cachedForecastRows() {
  var raw = null;
  try {
    raw = localStorage.getItem(WATCH_BLOB_KEY);
  } catch (e) {
    return null;
  }
  var datesRaw = null;
  try { datesRaw = localStorage.getItem(WATCH_BLOB_DATES_KEY); } catch (e) {}
  var dates = null;
  try { dates = JSON.parse(datesRaw); } catch (e) {}
  if (!Array.isArray(dates) || dates.length !== 7 || dates[6] !== localDate(Date.now())) return null;
  var lastDate = new Date(dates[6] + 'T12:00:00');
  for (var di = 0; di < 7; di += 1) {
    var want = new Date(lastDate.getFullYear(), lastDate.getMonth(), lastDate.getDate() - (6 - di));
    if (dates[di] !== localDate(want.getTime())) return null;
  }
  if (typeof raw !== 'string' || raw.length < 92 || raw.length % 2 !== 0) return null;
  if (parseInt(raw.slice(0, 2), 16) !== WATCH_BLOB_VERSION) return null;
  var body = [];
  for (var b = 0; b + 1 < raw.length; b += 2) body.push(parseInt(raw.slice(b, b + 2), 16));
  var storedCrc = body[body.length - 2] | (body[body.length - 1] << 8);
  if (blobCrc16(body.slice(0, -2)) !== storedCrc) return null;
  if (body[1] > 19 || body.length !== 2 + body[1] * 10 + 44) return null;
  var tail = raw.slice(-88, -4);
  if (!/^[0-9a-fA-F]+$/.test(tail)) return null;
  var rows = [];
  for (var i = 0; i < 7; i += 1) {
    var at = i * 12;
    rows.push({
      steps: parseInt(tail.slice(at, at + 2), 16) | (parseInt(tail.slice(at + 2, at + 4), 16) << 8),
      activeMinutes: parseInt(tail.slice(at + 4, at + 6), 16) | (parseInt(tail.slice(at + 6, at + 8), 16) << 8),
      avgHr: parseInt(tail.slice(at + 8, at + 10), 16),
    });
  }
  rows.forEach(function (row, i) { row.date = dates[i]; });
  return rows;
}

/** A cached blob whose pack day is not now must rebase or drop its relative session days. */
function cachedBlobOutdated(now) {
  if (!cachedBlobBytes()) return false;
  var dates = cachedBlobDates();
  var at = now instanceof Date ? now : new Date(now);
  return !dates || dates[6] !== localDate(at.getTime());
}

/** Reuses cached session records at their new day offsets, dropping any past the 7-day window. */
function rebaseCachedSessions(prior, now) {
  var dates = cachedBlobDates();
  var at = now instanceof Date ? now : new Date(now);
  var today = new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
  var priorDay = dates ? dateMidnight(dates[6]) : null;
  var shift = priorDay === null ? -1 : Math.round((today - priorDay) / DAY_MS);
  var bytes = [WATCH_BLOB_VERSION, 0];
  if (shift < 0) return bytes;
  for (var i = 0; i < prior[1]; i += 1) {
    var offset = WATCH_HEADER_BYTES + i * WATCH_RECORD_BYTES;
    var dayOffset = prior[offset + 1] + shift;
    if (dayOffset < 0 || dayOffset > WATCH_FORECAST_DAYS - 1) continue;
    var record = prior.slice(offset, offset + WATCH_RECORD_BYTES);
    record[1] = dayOffset;
    Array.prototype.push.apply(bytes, record);
  }
  bytes[1] = (bytes.length - WATCH_HEADER_BYTES) / WATCH_RECORD_BYTES;
  return bytes;
}

function saveWatchBlob(workouts, forecast, now) {
  try {
    var blob = null;
    if (workouts) {
      blob = packWatchBlob(workouts, forecast, now);
    } else {
      var prior = cachedBlobBytes();
      if (prior) {
        var bytes = rebaseCachedSessions(prior, now);
        appendForecastRows(bytes, forecast);
        var crc = blobCrc16(bytes);
        bytes.push(crc & 0xff, (crc >> 8) & 0xff);
        blob = blobToHex(bytes);
      } else {
        blob = packWatchBlob([], forecast, now);
      }
    }
    localStorage.setItem(WATCH_BLOB_KEY, blob);
    try { localStorage.setItem(WATCH_BLOB_DATES_KEY, JSON.stringify((forecast || []).map(function (row) { return row.date; }))); } catch (e) {}
  } catch (e) {}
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
function ensureMetrics(settings, values, pending) {
  if (settings.metrics !== undefined) return settings;
  settings.metrics = detectMetrics(values, pending);
  // Merged into a fresh read: a settings save that landed during the fetch must not be
  // reverted to the snapshot taken before it, and an explicit metrics choice wins.
  var fresh = readSettings();
  if (fresh.metrics === undefined) {
    fresh.metrics = settings.metrics;
    try { writeSettings(fresh); } catch (e) { /* best-effort: readings must still answer */ }
  }
  return settings;
}

/** First-run availability detection, gated on at least one real core answer. */
function detectOnCore(settings, summary) {
  if (!summary.detectionReady) return settings;
  ensureMetrics(settings, summary.values, summary.pendingMetrics);
  var detected = detectMetrics(summary.values, summary.pendingMetrics);
  var prior = readDetected();
  var metrics = settings.metrics || {};
  Object.keys(detected).forEach(function (key) {
    if (metrics[key] === false && prior[key] === true) detected[key] = true;
  });
  saveDetected(detected);
  return settings;
}

function numericProperty(value, unit, text) {
  return { numericValue: { value: value, unit: unit }, shortText: { text: text } };
}

/** Epoch seconds at local midnight: the first hour of the heart line. */
function heartSeriesStart(ms) {
  var date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return Math.floor(date.getTime() / 1000);
}

var WORKOUT_SHORT_NAMES = ['', 'Walk', 'Run', 'Bike', 'Swim', 'Hike', 'Weights', 'Yoga', 'Workout'];

/** A short display number without a trailing .0 and over-long unit padding. */
function compactDecimal(value, digits, unit) {
  var text = value.toFixed(digits);
  if (digits > 0 && text.indexOf('.') >= 0) text = text.replace(/\.0+$/, '');
  return text + (unit || '');
}

function compactMinutes(minutes) {
  var value = Math.max(0, Math.round(minutes || 0));
  if (value < 60) return value + 'm';
  var h = Math.floor(value / 60);
  var m = value % 60;
  return h + 'h' + (m ? m + 'm' : '');
}

/** 0 auto, 1 metric, 2 imperial, as the watch's Units setting and the settings page expect. */
function unitsProperty(resolved) {
  var value = wholeInRange(resolved, 0, 2, 0);
  return {
    numericValue: { value: value, max: 2 },
    shortText: { text: value === 1 ? 'metric' : value === 2 ? 'imperial' : 'auto' },
  };
}

function known(value) {
  return value !== null && value !== undefined;
}

/** The user's configured goal, never a Google value. */
function buildProperties(values, goal, status, updatedAtMs, hoursGoal, units) {
  var hoursToReach = hoursGoal || DEFAULT_ACTIVE_HOURS_GOAL;
  var properties = {};
  properties.name = { shortText: { text: 'Google Health' } };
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
      shortText: { text: compactDecimal(km, km >= 100 ? 0 : 1, 'km') },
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
    properties.calories = numericProperty(values.calories, 'kilocalories',
      values.calories >= 1000 ? compactDecimal(values.calories / 1000, 1, 'k') : values.calories + 'kcal');
  }
  if (known(values.respiratoryRate)) {
    properties.respiratory_rate = {
      numericValue: { value: values.respiratoryRate / 10, unit: 'breaths_per_minute' },
      shortText: { text: compactDecimal(values.respiratoryRate / 10, 1, '/m') },
    };
  }
  if (Array.isArray(values.heartSeries)) {
    // A successful series request always emits the line, even an all-zero day; only a
    // failed request is null and omitted.
    var hourly = heartSeriesValues(values.heartSeries);
    properties.heart_series = {
      longText: { text: seriesHex(hourly) },
      series: {
        start: heartSeriesStart(updatedAtMs),
        stepSec: 3600,
        numericValue: { values: hourly, unit: 'bpm' },
      },
    };
  }
  if (known(values.hrv)) {
    properties.hrv = numericProperty(values.hrv, 'milliseconds', values.hrv + ' ms');
  }
  if (known(values.weightG)) {
    properties.weight = {
      numericValue: { value: values.weightG / 1000, unit: 'kilograms' },
      shortText: { text: compactDecimal(values.weightG / 1000, values.weightG >= 100000 ? 0 : 1, 'kg') },
    };
  }
  if (known(values.activeHours)) {
    properties.active_hours = {
      numericValue: { value: values.activeHours, unit: 'hours', min: 0, max: MAX_ACTIVE_HOURS },
      shortText: { text: values.activeHours + '/' + hoursToReach },
    };
    properties.active_hours_goal = {
      numericValue: { value: hoursToReach, unit: 'hours', max: MAX_ACTIVE_HOURS },
      shortText: { text: hoursToReach + 'h' },
    };
  }
  if (known(values.exerciseDays)) {
    var exerciseCount = popcount(values.exerciseDays);
    properties.exercise_days = {
      numericValue: { value: values.exerciseDays, unit: 'days', min: 0, max: 127 },
      shortText: { text: exerciseCount + '/7' },
    };
    properties.exercise_day_count = {
      numericValue: { value: exerciseCount, unit: 'days', min: 0, max: 7 },
      shortText: { text: exerciseCount + '/7' },
    };
  }
  if (Array.isArray(values.workouts)) {
    var totalWorkoutMinutes = 0;
    values.workouts.forEach(function (workout) {
      var minutes = Number(workout && workout.durationMin);
      if (isFinite(minutes) && minutes > 0) totalWorkoutMinutes += Math.round(minutes);
    });
    properties.workout_minutes = {
      numericValue: { value: totalWorkoutMinutes, unit: 'minutes', min: 0 },
      shortText: { text: compactMinutes(totalWorkoutMinutes) },
    };
    properties.workout_count = {
      numericValue: { value: values.workouts.length, unit: 'workouts', min: 0, max: 25 },
      shortText: { text: values.workouts.length + '/7d' },
    };
    if (values.workouts.length) {
      var latestWorkout = values.workouts[0] || {};
      var latestMinutes = Math.max(0, Math.round(Number(latestWorkout.durationMin) || 0));
      properties.latest_workout_type = {
        shortText: { text: WORKOUT_SHORT_NAMES[watchTypeId(latestWorkout.type)] || 'Workout' },
      };
      properties.latest_workout_minutes = {
        numericValue: { value: latestMinutes, unit: 'minutes', min: 0 },
        shortText: { text: compactMinutes(latestMinutes) },
      };
    }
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
  // Always emitted, so PKJS reads an unavailable battery and a missing scope distinctly.
  var batteryLevel = known(values.batteryLevel) ? values.batteryLevel : -1;
  var batterySync = known(values.batterySync) ? values.batterySync : 0;
  properties.battery_level = {
    numericValue: { value: batteryLevel, unit: 'percent', min: -1, max: 100 },
    shortText: { text: batteryLevel >= 0 ? batteryLevel + '%' : '' },
  };
  properties.battery_status = { shortText: { text: values.batteryStatus || '' } };
  properties.battery_sync = {
    timestamp: { value: batterySync },
    shortText: { text: batterySync > 0 ? localTime(batterySync * 1000) : '' },
  };
  properties.battery_name = { shortText: { text: values.batteryName || '' } };
  properties.updated_at = {
    timestamp: { value: Math.floor(updatedAtMs / 1000) },
    shortText: { text: localTime(updatedAtMs) },
  };
  properties.status = { shortText: { text: status } };
  // Resolved once per fetch: a preference the bridge can read, or auto for the locale.
  properties.units = unitsProperty(units);
  return properties;
}

function sourceVisible(full) {
  var visible = {};
  SOURCE_VISIBLE_PROPERTIES.forEach(function (name) {
    if (full[name]) visible[name] = full[name];
  });
  // PKJS shares this storage and merges the watch-only fields back in.
  try { localStorage.setItem(WATCH_INTERNAL_KEY, JSON.stringify(full)); } catch (e) {}
  return visible;
}

function respondSource(respond, full) {
  respond.data(envelope(sourceVisible(full)));
}

function envelope(properties) {
  return {
    pluginUuid: PLUGIN_UUID,
    validUntilMs: Date.now() + CACHE_TTL_MS,
    instances: [{ instanceId: 'current', properties: properties }],
  };
}

function stepGoal() {
  try {
    var goal = Number(localStorage.getItem(GOAL_KEY));
    return Number.isSafeInteger(goal) && goal >= MIN_GOAL && goal <= MAX_GOAL ? goal : DEFAULT_GOAL;
  } catch (e) {
    return DEFAULT_GOAL;
  }
}

function summaryText(values) {
  if (values.steps === null) return 'Refreshed Google Health data.';
  return 'Refreshed: ' + thousands(values.steps) + ' steps today.';
}

// ---------------------------------------------------------------- handlers

/** The reply for a request whose account switched while it was in flight. */
function switchedReply(respond) {
  respond.error('AUTH_REQUIRED', 'Account changed.');
}

/** User-facing text for a failed managed connect; unknown broker codes stay visible. */
function connectFailureMessage(error, stillConnected) {
  var code = error && typeof error.code === 'string' ? error.code : '';
  if (code === 'NOT_LINKED') return 'No Google Health account for this sign-in. Create one in the Google Health app (formerly Fitbit), then connect again.';
  if (code === 'AUTH_REQUIRED') {
    return stillConnected
      ? 'Google rejected this sign-in. Disconnect, then connect again.'
      : 'Google rejected this sign-in. Connect again.';
  }
  if (code === 'CANCELLED') return 'Sign-in was cancelled.';
  if (code === 'AUTHORIZE_FAILED') return 'Google sign-in failed. Try again.';
  if (code === 'TIMEOUT' || code === 'REFRESH_TIMEOUT') return 'Sign-in timed out. Try again.';
  if (code === 'ACCOUNT_CHANGED') return 'The account changed while connecting. Try again.';
  if (code === 'INVALID_CODE' || code === 'INVALID_REQUEST' || code === 'INVALID_ARGS') {
    return 'Google sign-in expired before it finished. Try again.';
  }
  if (code === 'PLUGIN_UNAVAILABLE') return 'Google sign-in is not available in this Pebble app version. Update the Pebble app and try again.';
  if (code === 'PERMISSION_DENIED') return 'Google sign-in was refused. Check the Pebble app Internet permission and try again.';
  if (code === 'RATE_LIMITED') return 'Google sign-in is busy right now. Wait a moment and try again.';
  if (code === 'STORAGE_FAILED') return 'Could not save the sign-in on this phone. Try again.';
  if (code === 'NO_ACCESS_TOKEN') return 'Google did not return a sign-in token. Try again.';
  if (code === 'SCOPE_INSUFFICIENT') return 'Google did not grant all the Health permissions. Connect again and allow every permission.';
  if (code === 'SERVICE_DISABLED') return 'Google Health API is not enabled for this app. Try again later.';
  var label = code && /^[A-Za-z0-9_]{1,24}$/.test(code) ? ' (' + code.toUpperCase() + ')' : '';
  return 'Could not connect Google Health' + label + '.';
}

/** User-facing text for a failed custom-client connect. */
function customFailureMessage(error) {
  var code = error && typeof error.code === 'string' ? error.code : '';
  if (code === 'NOT_LINKED') return 'No Google Health account for this sign-in. Create one in the Google Health app (formerly Fitbit), then connect again.';
  if (code === 'ACCOUNT_CHANGED') return 'The account changed while connecting. Try again.';
  if (code === 'CUSTOM_UNAVAILABLE') return 'Could not reach Google to check the credentials. Check your connection and try again.';
  if (code === 'STORAGE_FAILED') return 'Could not save the sign-in on this phone. Try again.';
  if (code === 'SCOPE_INSUFFICIENT') return 'Google did not grant all the Health permissions. Connect again and allow every permission.';
  if (code === 'SERVICE_DISABLED') return 'Google Health API is not enabled for this app. Try again later.';
  if (code === 'TIMEOUT' || code === 'REFRESH_TIMEOUT') return 'Sign-in timed out. Try again.';
  if (code === 'PERMISSION_DENIED') return 'Google sign-in was refused. Check the Pebble app Internet permission and try again.';
  if (code === 'CUSTOM_DENIED') return 'Google rejected these credentials.';
  var label = code && /^[A-Za-z0-9_]{1,24}$/.test(code) ? ' (' + code.toUpperCase() + ')' : '';
  return 'Google rejected these credentials' + label + '.';
}

/**
 * A summary load that retries once with a forced refresh after Google rejects the access
 * token. A temporary refresh failure keeps the stored session and reports offline instead
 * of asking the user to sign in again.
 */
async function loadSummaryWithRefresh(token, now, settings, startEpoch, deadline) {
  try {
    return await loadSummary(token, now, settings, startEpoch, deadline);
  } catch (error) {
    if (!error || error.code !== 'AUTH_REQUIRED' || accountChanged(startEpoch)) throw error;
    if (!HAS_TIMERS && deadline && Date.now() >= deadline - REFRESH_TIMEOUT_MS) throw error;
    var bundle = await readTokenBundle(startEpoch);
    if (!hasRefreshCredential(bundle)) throw error;
    var refreshState = {};
    var next = '';
    try {
      next = await ensureAccessToken({
        force: true, epoch: startEpoch, state: refreshState, deadline: deadline,
      });
    } catch (e) {
      next = '';
    }
    if (accountChanged(startEpoch)) throw error;
    if (refreshState.revoked) throw error;
    if (!next || next === token) {
      var current = await readTokenBundle(startEpoch);
      if (hasTokenCredential(current)) throw { code: 'OFFLINE' };
      throw error;
    }
    if (!HAS_TIMERS && deadline && Date.now() >= deadline) throw { code: 'TIMEOUT' };
    return await loadSummary(next, now, settings, startEpoch, deadline);
  }
}

if (typeof Pebble !== 'undefined') {
  Pebble.registerSourceHandler(async function (request, respond) {
    // Everything below may write account state; the account must still be this one then.
    var startEpoch = accountEpoch();
    var deadline = Date.now() + REQUEST_BUDGET_MS;
    var revAtStart = 0;
    var token = '';
    try {
      token = await ensureAccessToken({ deadline: deadline });
    } catch (e) {
      token = '';
    }
    if (!token) {
      var stay = emptyBundle();
      try { stay = await readTokenBundle(startEpoch); } catch (e) {}
      if (!accountChanged(startEpoch) && hasTokenCredential(stay)) {
        respond.error('OFFLINE');
        return;
      }
      respond.error('AUTH_REQUIRED');
      return;
    }

    var now = Date.now();
    var settings = readSettings();
    revAtStart = settingsRevNow();
    var units = await resolveUnits(settings);
    if (settingsRevNow() !== revAtStart) {
      settings = readSettings();
      var revBeforeUnits2 = settingsRevNow();
      units = await resolveUnits(settings);
      if (settingsRevNow() !== revBeforeUnits2) {
        if (accountChanged(startEpoch)) { switchedReply(respond); return; }
        respond.error('SETTINGS_CHANGED', 'Settings changed, try again.');
        return;
      }
      revAtStart = revBeforeUnits2;
    }
    if (!HAS_TIMERS && Date.now() >= deadline) {
      respond.error('TIMEOUT');
      return;
    }
    if (accountChanged(startEpoch)) {
      switchedReply(respond);
      return;
    }
    var key = cacheKey(now, settings.heartDevice);
    var cached = getCached(key, now, false);
    if (cached && settingsRevNow() === revAtStart) {
      // The goal and units are rebuilt from their current settings; the readings are cached.
      var cachedStatus = cached.stale ? 'stale' : 'ok';
      respondSource(respond, buildProperties(cached.value.values, stepGoal(), cachedStatus,
        cached.value.updatedAtMs, settings.activeHoursGoal, units));
      return;
    }

    try {
      var summary = await loadSummaryWithRefresh(token, now, settings, startEpoch, deadline);
      // A switch during the fetch owns none of these readings: no detection, no cache, no
      // reply built from the old account.
      if (accountChanged(startEpoch)) {
        switchedReply(respond);
        return;
      }
      // Detection needs only the core requests, so one missing optional metric cannot keep
      // settings.metrics undefined for ever.
      if (settingsRevNow() === revAtStart) detectOnCore(settings, summary);
      var properties = buildProperties(summary.values, stepGoal(), summary.stale ? 'stale' : 'ok',
        now, settings.activeHoursGoal, units);
      // Partial summaries are cached too, so a manual refresh is not repeated per cycle.
      var wrote = cacheWriteUnlessNewer(key, { values: summary.values, updatedAtMs: now }, now, summary.stale, revAtStart);
      if (wrote === 'rev') {
        respond.error('SETTINGS_CHANGED', 'Settings changed, try again.');
        return;
      }
      if (wrote === 'newer') {
        var cached = getCached(key, now, false);
        if (cached) {
          respondSource(respond, buildProperties(cached.value.values, stepGoal(),
            cached.stale ? 'stale' : 'ok', cached.value.updatedAtMs, settings.activeHoursGoal, units));
          return;
        }
      }
      respondSource(respond, properties);
    } catch (error) {
      respond.error((error && error.code) || 'UNKNOWN');
    }
  });

  Pebble.registerActionHandler(async function (request, respond) {
    if (request.action !== 'refresh') {
      respond.error('INVALID_REQUEST', 'Unsupported Google Health action.');
      return;
    }
    var startEpoch = accountEpoch();
    var deadline = Date.now() + REQUEST_BUDGET_MS;
    var revAtStart = 0;
    var token = '';
    try {
      token = await ensureAccessToken({ deadline: deadline });
    } catch (e) {
      token = '';
    }
    if (!token) {
      var stay = emptyBundle();
      try { stay = await readTokenBundle(startEpoch); } catch (e) {}
      if (!accountChanged(startEpoch) && hasTokenCredential(stay)) {
        respond.error('OFFLINE', 'Google Health refresh failed.');
        return;
      }
      respond.error('AUTH_REQUIRED', 'Connect Google Health in settings.');
      return;
    }
    if (accountChanged(startEpoch)) {
      switchedReply(respond);
      return;
    }

    var now = Date.now();
    var settings = readSettings();
    revAtStart = settingsRevNow();
    var units = await resolveUnits(settings);
    if (settingsRevNow() !== revAtStart) {
      settings = readSettings();
      var revBeforeUnits2 = settingsRevNow();
      units = await resolveUnits(settings);
      if (settingsRevNow() !== revBeforeUnits2) {
        if (accountChanged(startEpoch)) { switchedReply(respond); return; }
        respond.error('SETTINGS_CHANGED', 'Settings changed, try again.');
        return;
      }
      revAtStart = revBeforeUnits2;
    }
    if (!HAS_TIMERS && Date.now() >= deadline) {
      respond.error('TIMEOUT', 'Google Health refresh timed out.');
      return;
    }
    if (accountChanged(startEpoch)) {
      switchedReply(respond);
      return;
    }
    try {
      var summary = await loadSummaryWithRefresh(token, now, settings, startEpoch, deadline);
      if (accountChanged(startEpoch)) {
        switchedReply(respond);
        return;
      }
      if (settingsRevNow() === revAtStart) detectOnCore(settings, summary);
      var wroteAction = cacheWriteUnlessNewer(cacheKey(now, settings.heartDevice),
        { values: summary.values, updatedAtMs: now }, now, summary.stale, revAtStart);
      if (wroteAction === 'rev') {
        respond.error('SETTINGS_CHANGED', 'Settings changed, try again.');
        return;
      }
      var answerValues = summary.values;
      if (wroteAction === 'newer') {
        var cachedAction = getCached(cacheKey(now, settings.heartDevice), now, false);
        if (cachedAction) answerValues = cachedAction.value.values;
      }
      // Subscribers get the new readings now rather than at their next interval.
      Pebble.refreshSources([SOURCE]);
      respond.ok({ text: summaryText(answerValues), refreshed: [SOURCE] });
    } catch (error) {
      respond.error((error && error.code) || 'UNKNOWN', 'Google Health refresh failed.');
    }
  });

  async function statusReply() {
    var epoch = accountEpoch();
    var bundle = await readTokenBundle(epoch);
    var token = '';
    var refreshState = {};
    if (hasRefreshCredential(bundle) && (!bundle.accessToken || shouldRefresh(bundle.expiresAt, Date.now()))) {
      try { token = await ensureAccessToken({ state: refreshState }); } catch (e) { token = ''; }
      if (refreshState.revoked) token = '';
    } else {
      token = bundle.accessToken || '';
    }
    // Settings can be opened before the first refresh, leaving the device list empty.
    // One heart sample list fills it; the result is remembered for next time.
    if (token && !readDevices().length) {
      try {
        var result = await apiRequest(token, 'GET', heartRateQuery(Date.now()));
        var names = result.ok ? collectDevices(result.json) : [];
        // A switch during the request makes these names the old account's.
        if (names.length && !accountChanged(epoch)) saveDevices(names);
      } catch (e) {}
    }
    // Read the connection state last: an overlapping connect or disconnect may have landed
    // while the devices loaded, and the reply must describe the account that is current now.
    var current = await readTokenBundle(accountEpoch());
    var watch = null;
    try {
      watch = Pebble.getActiveWatchInfo ? Pebble.getActiveWatchInfo() : null;
    } catch (e) {}
    var revoked = refreshState.revoked && !accountChanged(epoch);
    return {
      connected: !revoked && hasTokenCredential(current),
      refreshable: !revoked && hasRefreshCredential(current),
      account: current.accountEmail || '',
      expiresAt: current.expiresAt > 0 ? current.expiresAt : null,
      connection: readSettings().connection,
      stepGoal: stepGoal(),
      settings: readSettings(),
      devices: readDevices(),
      detected: readDetected(),
      // The settings page hides the controls this watch model cannot use.
      platform: watch && watch.platform ? watch.platform : '',
    };
  }

  function pushStatus() {
    if (typeof Pebble === 'undefined' || typeof Pebble.sendConfigMessage !== 'function') return;
    statusReply().then(function (reply) {
      // The config page can be gone by the time the reply is ready, and a failed send must
      // not become an unhandled rejection.
      if (typeof Pebble === 'undefined' || typeof Pebble.sendConfigMessage !== 'function') return;
      try {
        var sent = Pebble.sendConfigMessage(reply);
        if (sent && typeof sent.catch === 'function') sent.catch(function () {});
      } catch (e) {}
    }, function () {});
  }

  Pebble.registerConfigHandler(async function (message, respond) {
    switch (message && message.type) {
      case 'connect': {
        // The prior account's bundle, read before anything moves, so the account the user
        // started on stays readable while they decide. The read also migrates legacy keys.
        var priorEpoch = accountEpoch();
        var priorBundle = emptyBundle();
        try { priorBundle = await readTokenBundle(priorEpoch); } catch (e) {}
        var priorConnection = 'managed';
        try { var priorSettings = readSettings(); if (CONNECTIONS.indexOf(priorSettings.connection) >= 0) priorConnection = priorSettings.connection; } catch (e) {}
        // The claim epoch is where that bundle is held over during the authorize, and it tells
        // every request that the account is in the middle of changing. A failed bump is
        // tolerated: bundleMoved gates keep old work from overwriting the new bundle.
        bumpAccountEpoch();
        var claimedEpoch = accountEpoch();
        await withBundleLock(claimedEpoch, async function (owner) {
          if (!owner) return;
          await holdTokenBundle(claimedEpoch, priorBundle, true);
        });
        var switchEpoch = 0;
        var nextBundle = null;
        var wroteNewBundle = false;
        var connectStart = Date.now();
        try {
          if (typeof Pebble.oauth === 'undefined' || !Pebble.oauth ||
            typeof Pebble.oauth.authorize !== 'function') {
            throw { code: 'PLUGIN_UNAVAILABLE' };
          }
          // The authorize waits on the user, so it runs outside the lock (bounded below the
          // Pebble app's 5-minute config-request timeout): a disconnect must never queue
          // behind it. Nothing is replaced until the lock is held.
          var authorized = null;
          try {
            authorized = await withTimeout(Pebble.oauth.authorize(OAUTH_SLUG),
              CONNECT_AUTHORIZE_TIMEOUT_MS);
          } catch (e) {
            if (e && typeof e.code === 'string' && e.code) throw e;
            throw { code: 'AUTHORIZE_FAILED' };
          }
          if (Date.now() - connectStart > CONNECT_TOTAL_TIMEOUT_MS) throw { code: 'TIMEOUT' };
          await withTokenLock(async function () {
            // Another instance may have connected or disconnected while the user decided.
            if (accountEpoch() !== claimedEpoch) throw { code: 'ACCOUNT_CHANGED' };
            // The bundle must sit under the epoch readers use, so the bump comes first. If
            // this bump fails, switchEpoch stays equal to claimedEpoch, and the cleanup below
            // must not remove the bundle that is about to be the new account's only copy. A
            // failed bump is tolerated for the same bundleMoved reason as the claim bump.
            bumpAccountEpoch();
            switchEpoch = accountEpoch();
            // Replace, never merge: an authorize belongs to exactly one account.
            nextBundle = bundleFromResponse(authorized, null, { replaceBroker: true });
            if (Date.now() - connectStart > CONNECT_TOTAL_TIMEOUT_MS) throw { code: 'TIMEOUT' };
            await withBundleLock(switchEpoch, async function (owner) {
              if (accountEpoch() !== switchEpoch) throw { code: 'ACCOUNT_CHANGED' };
              if (!owner || !(await lockStillHeld(switchEpoch, owner))) throw { code: 'STORAGE_FAILED' };
              try { await writeTokenBundle(switchEpoch, nextBundle); }
              catch (e) {
                try {
                  if (sameBundle(await readStoredBundleRaw(switchEpoch), nextBundle)) wroteNewBundle = true;
                } catch (e2) {}
                throw { code: 'STORAGE_FAILED' };
              }
              wroteNewBundle = true;
              // A switch during the write left this bundle on a key nothing reads.
              if (accountEpoch() !== switchEpoch) {
                try {
                  if (sameBundle(await readStoredBundleRaw(switchEpoch), nextBundle)) await removeTokenBundle(switchEpoch);
                } catch (e2) {}
                throw { code: 'ACCOUNT_CHANGED' };
              }
            });
            // No Health profile means every reading would fail; say so now, not as a blank
            // watch after a successful sign-in.
            var link = await checkLinkedAccount(nextBundle.accessToken);
            // An unreachable identity endpoint is not proof of a bad account; a rejected
            // token or a profile without Health data is.
            if (!link.ok && link.code !== 'UNKNOWN') {
              await removeTokenBundle(switchEpoch);
              throw { code: link.code };
            }
            if (Date.now() - connectStart > CONNECT_TOTAL_TIMEOUT_MS) throw { code: 'TIMEOUT' };
            var accountEmail = await fetchAccountEmail(nextBundle.accessToken);
            if (accountEpoch() !== switchEpoch) throw { code: 'ACCOUNT_CHANGED' };
            if (Date.now() - connectStart > CONNECT_TOTAL_TIMEOUT_MS) throw { code: 'TIMEOUT' };
            if (accountEmail) {
              await withBundleLock(switchEpoch, async function (owner) {
                if (!owner || !(await lockStillHeld(switchEpoch, owner))) return;
                var curEmail;
                try { curEmail = await readStoredBundleRaw(switchEpoch); } catch (e) { return; }
                if (!sameBundle(curEmail, nextBundle)) return;
                nextBundle.accountEmail = accountEmail;
                // Storing the email is cosmetic: a failed write must not discard the sign-in.
                try { await writeTokenBundle(switchEpoch, nextBundle); } catch (e) {}
              });
              if (accountEpoch() !== switchEpoch) throw { code: 'ACCOUNT_CHANGED' };
            }
            // A new account owns none of the old account's readings, devices or detection.
            // A storage failure here must not cost the user the reply.
            try { clearAccountState(); } catch (e) {}
            try {
              var managed = readSettings();
              managed.connection = 'managed';
              writeSettings(managed);
              settingsRevBump();
            } catch (e) {}
            // Superseded epochs and legacy keys are best-effort cleanup once the new account is saved.
            retireLegacyTokens();
            try {
              if (priorEpoch !== switchEpoch) {
                await withBundleLock(priorEpoch, async function (owner) {
                  var curPrior = await readStoredBundleRaw(priorEpoch);
                  if (owner && await lockStillHeld(priorEpoch, owner) && !bundleMoved(curPrior, priorBundle)) await removeTokenBundle(priorEpoch);
                });
              }
            } catch (e) {}
            try {
              if (claimedEpoch !== switchEpoch) {
                await withBundleLock(claimedEpoch, async function (owner) {
                  var curClaimed = await readStoredBundleRaw(claimedEpoch);
                  if (owner && await lockStillHeld(claimedEpoch, owner) && !bundleMoved(curClaimed, priorBundle)) await removeTokenBundle(claimedEpoch);
                });
              }
            } catch (e) {}
            try { await removeLegacyTokens(); } catch (e) {}
          });
        } catch (error) {
          // No epoch rewind: the prior account goes back under the epoch that is current, and
          // only while this connect still owns it. Another switch keeps the epoch it took.
          var restoreEpoch = accountEpoch();
          if (restoreEpoch === claimedEpoch || restoreEpoch === switchEpoch) {
            var restoreTask = async function (owner) {
              // At the claim epoch the stored bundle is this account's own credentials: a
              // concurrent refresh may have rotated it while the authorize was out, and
              // bundleMoved against [priorBundle] then means newer credentials sit there.
              // Restoring the stale copy would resurrect the superseded broker, so skip
              // the write and keep the rotation. At the switch epoch the stored bundle is
              // this attempt's own new-account bundle, which a failed attempt replaces
              // with the prior account exactly as before.
              var restoreReadOk = true;
              var rawForRestore = async function (restoreReadEpoch) {
                try { return await readStoredBundleRaw(restoreReadEpoch); }
                catch (e) { restoreReadOk = false; return emptyBundle(); }
              };
              var currentRestore = await rawForRestore(restoreEpoch);
              // Adopt a rotation a source instance handed off at the prior epoch while
              // this authorize was out: [priorBundle] was read before that write landed.
              var priorCurrent = await rawForRestore(priorEpoch);
              var restoreBundle = bundleMoved(priorCurrent, priorBundle) ?
                priorCurrent : priorBundle;
              // Switch-path adoption: a source may have captured at the claim epoch and
              // rotated there while authorize was out; that write never reaches the prior
              // epoch. The claimed lock is held (ascending order below), so a rotation landing
              // at the claimed epoch during the authorize serializes with this re-read
              // and with the adopted-bundle delete at the end of restoreTask.
              var currentIsAttempt = !!(nextBundle && sameBundle(currentRestore, nextBundle));
              if (claimedEpoch !== restoreEpoch) {
                var claimedCurrent = await rawForRestore(claimedEpoch);
                if (!(nextBundle && sameBundle(claimedCurrent, nextBundle)) &&
                  bundleMoved(claimedCurrent, priorBundle)) {
                  restoreBundle = claimedCurrent;
                }
              }
              var rotatedAtClaim = restoreEpoch === claimedEpoch && !currentIsAttempt &&
                bundleMoved(currentRestore, priorBundle);
              // Fencing: no restore write under a lost or never-taken lock. If no lock is
              // held at all (timerless contention or a dead owner), restore directly so the
              // prior session is not stranded.
              var restoreHeld = false;
              if (owner) {
                restoreHeld = await lockStillHeld(restoreEpoch, owner);
              } else {
                var restoreLock = null;
                try { restoreLock = await readBundleLock(restoreEpoch); } catch (e) {}
                restoreHeld = !restoreLock || restoreLock.expiresAt <= Date.now();
              }
              var exposedAttempt = wroteNewBundle || currentIsAttempt;
              var liveOk = rotatedAtClaim && restoreReadOk;
              if (!rotatedAtClaim && restoreReadOk && restoreHeld) {
                // Overwrite this attempt's own bundle or an empty key, but never a newer
                // rotation that landed here after the lock check: a rotation differs from
                // both the restored bundle and this attempt's bundle.
                var curNow = null;
                try { curNow = await readStoredBundleRaw(restoreEpoch); } catch (e) { curNow = null; }
                if (curNow && nextBundle && sameBundle(curNow, nextBundle)) exposedAttempt = true;
                if (curNow && bundleMoved(curNow, restoreBundle) &&
                  nextBundle && !sameBundle(curNow, nextBundle)) {
                  liveOk = false;
                } else {
                  liveOk = await holdTokenBundle(restoreEpoch, restoreBundle);
                }
                // Only a bundle that reached storage could have exposed the attempted account
                // to another fetch. A cancelled authorize or failed write touched no live
                // account, so leave the prior account's cache, devices and settings intact.
                if (liveOk && exposedAttempt && accountEpoch() === restoreEpoch) {
                  // Fence fetches captured at restoreEpoch during the failed attempt:
                  // their cache writes carry the pre-restore settings revision, so the
                  // bump refuses them and the cache drops the attempted account rows.
                  settingsRevBump();
                  clearCache();
                  try { localStorage.removeItem(WATCH_BLOB_KEY); } catch (e) {}
                  try { localStorage.removeItem(WATCH_BLOB_DATES_KEY); } catch (e) {}
                  try { localStorage.removeItem(LAST_MESSAGE_KEY); } catch (e) {}
                  try { localStorage.removeItem(DEVICES_KEY); } catch (e) {}
                  try { localStorage.removeItem(DETECTED_KEY); } catch (e) {}
                  try { localStorage.removeItem(WATCH_INTERNAL_KEY); } catch (e) {}
                  try {
                    var restoreSettings = readSettings();
                    restoreSettings.metrics = undefined;
                    restoreSettings.heartDevice = '';
                    restoreSettings.connection = priorConnection;
                    localStorage.removeItem(SETTINGS_KEY);
                    writeSettings(restoreSettings);
                  } catch (e) {}
                }
              }
              for (var li = 0; li < lockEpochs.length; li++) {
                await refreshBundleLock(lockEpochs[li], restoreOwners[lockEpochs[li]]);
              }
              // The live epoch now holds the restored bundle (or its newer rotation). The
              // old key is a dead copy of the same credentials, so remove it instead of
              // leaving one more encrypted bundle behind on every cancelled connect.
              if (liveOk && restoreReadOk && priorEpoch !== restoreEpoch && restoreOwners[priorEpoch] &&
                await lockStillHeld(priorEpoch, restoreOwners[priorEpoch])) {
                await removeTokenBundle(priorEpoch);
              }
              if (liveOk && restoreReadOk && claimedEpoch !== restoreEpoch) {
                // Same moved guard: a bundle rotated at the claim epoch during the
                // authorize is newer credentials, not a dead copy, so it stays.
                var currentClaimed = await rawForRestore(claimedEpoch);
                if (restoreReadOk && !bundleMoved(currentClaimed, priorBundle) && restoreOwners[claimedEpoch] &&
                  await lockStillHeld(claimedEpoch, restoreOwners[claimedEpoch])) {
                  await removeTokenBundle(claimedEpoch);
                }
              }
            };
            // Ascending lock order over every epoch this restore touches, matching the
            // captured->live order refresh adoption takes, so a restore cannot deadlock
            // against a rotation handoff. Owners are recorded so the deletes above only
            // touch storage while their lock is verifiably still held.
            var lockEpochs = [priorEpoch, claimedEpoch, restoreEpoch]
              .filter(function (epoch, index, all) { return all.indexOf(epoch) === index; })
              .sort(function (a, b) { return a - b; });
            var restoreOwners = {};
            var runRestoreLocked = async function (index) {
              if (index >= lockEpochs.length) {
                if (accountEpoch() !== restoreEpoch) return;
                await restoreTask(restoreOwners[restoreEpoch]);
                return;
              }
              var lockEpoch = lockEpochs[index];
              await withBundleLock(lockEpoch, async function (owner) {
                restoreOwners[lockEpoch] = owner;
                await runRestoreLocked(index + 1);
              });
            };
            await runRestoreLocked(0);
          } else {
            var abandoned = [claimedEpoch, switchEpoch]
              .filter(function (epoch, index, all) { return epoch > 0 && all.indexOf(epoch) === index; });
            for (var ai = 0; ai < abandoned.length; ai++) {
              var abandonedEpoch = abandoned[ai];
              await withBundleLock(abandonedEpoch, async function (owner) {
                if (!owner || !(await lockStillHeld(abandonedEpoch, owner))) return;
                var dead;
                try { dead = await readStoredBundleRaw(abandonedEpoch); } catch (e) { return; }
                if (nextBundle && sameBundle(dead, nextBundle)) await removeTokenBundle(abandonedEpoch);
              });
            }
          }
          var stillConnected = false;
          try { stillConnected = hasTokenCredential(await readTokenBundle(accountEpoch())); } catch (e) {}
          // The truth about the account, not a bare failure: a cancelled authorize leaves the
          // account it started on connected.
          respond({
            connected: stillConnected,
            error: connectFailureMessage(error, stillConnected),
          });
          pushStatus();
          return;
        }
        Pebble.refreshSources([SOURCE]);
        respond({ connected: true, refreshable: hasRefreshCredential(nextBundle), stepGoal: stepGoal() });
        pushStatus();
        return;
      }

      case 'connectCustom': {
        var custom = customTokenBundle(message);
        if (!custom) {
          respond({ connected: false, error: 'Enter the client ID, client secret, and refresh token.' });
          return;
        }
        var existing = emptyBundle();
        try {
          existing = await readTokenBundle(accountEpoch(), true);
        } catch (e) {
          respond({ connected: false, error: 'Could not read the stored sign-in on this phone. Try again.' });
          return;
        }
        if (hasTokenCredential(existing)) {
          respond({ connected: true, error: 'Disconnect before switching accounts.' });
          return;
        }
        var priorConnection = 'managed';
        try {
          var priorCustomSettings = readSettings();
          if (CONNECTIONS.indexOf(priorCustomSettings.connection) >= 0) priorConnection = priorCustomSettings.connection;
        } catch (e) {}
        var claimedEpoch = accountEpoch();
        var customEpoch = claimedEpoch;
        var customStart = Date.now();
        var wroteCustomBundle = false;
        try {
          var exchanged = await withTimeout(refreshCustomToken(custom), REFRESH_TIMEOUT_MS);
          if (!exchanged.bundle) {
            throw { code: exchanged.permissionDenied ? 'PERMISSION_DENIED' :
              (exchanged.revoked ? (exchanged.code || 'CUSTOM_DENIED') : 'CUSTOM_UNAVAILABLE') };
          }
          if (Date.now() - customStart > CUSTOM_CONNECT_TOTAL_TIMEOUT_MS) throw { code: 'TIMEOUT' };
          custom = exchanged.bundle;
          var customLink = await checkLinkedAccount(custom.accessToken);
          if (!customLink.ok && customLink.code !== 'UNKNOWN') {
            throw { code: customLink.code };
          }
          if (Date.now() - customStart > CUSTOM_CONNECT_TOTAL_TIMEOUT_MS) throw { code: 'TIMEOUT' };
          var customEmail = await fetchAccountEmail(custom.accessToken);
          if (Date.now() - customStart > CUSTOM_CONNECT_TOTAL_TIMEOUT_MS) throw { code: 'TIMEOUT' };
          if (customEmail) custom.accountEmail = customEmail;
          // Claimed under the lock like the managed connect: a disconnect that landed
          // during the exchange bumped the epoch, and this connect must not undo it.
          await withTokenLock(async function () {
            if (accountEpoch() !== claimedEpoch) throw { code: 'ACCOUNT_CHANGED' };
            bumpAccountEpoch();
            customEpoch = accountEpoch();
            if (Date.now() - customStart > CUSTOM_CONNECT_TOTAL_TIMEOUT_MS) throw { code: 'TIMEOUT' };
            await withBundleLock(customEpoch, async function (owner) {
              if (accountEpoch() !== customEpoch) throw { code: 'ACCOUNT_CHANGED' };
              if (!owner || !(await lockStillHeld(customEpoch, owner))) throw { code: 'STORAGE_FAILED' };
              try { await writeTokenBundle(customEpoch, custom); }
              catch (e) {
                try {
                  if (sameBundle(await readStoredBundleRaw(customEpoch), custom)) wroteCustomBundle = true;
                } catch (e2) {}
                throw { code: 'STORAGE_FAILED' };
              }
              wroteCustomBundle = true;
              if (accountEpoch() !== customEpoch) {
                try {
                  if (sameBundle(await readStoredBundleRaw(customEpoch), custom)) await removeTokenBundle(customEpoch);
                } catch (e2) {}
                throw { code: 'ACCOUNT_CHANGED' };
              }
            });
            if (accountEpoch() !== customEpoch) throw { code: 'ACCOUNT_CHANGED' };
            try { clearAccountState(); } catch (e) {}
            try {
              var saved = readSettings();
              saved.connection = 'custom';
              writeSettings(saved);
              settingsRevBump();
            } catch (e) {}
            retireLegacyTokens();
            try {
              if (claimedEpoch !== customEpoch) {
                await withBundleLock(claimedEpoch, async function (owner) {
                  var curCustom = await readStoredBundleRaw(claimedEpoch);
                  if (owner && await lockStillHeld(claimedEpoch, owner) && !bundleMoved(curCustom, existing)) await removeTokenBundle(claimedEpoch);
                });
              }
            } catch (e) {}
            try { await removeLegacyTokens(); } catch (e) {}
          });
        } catch (error) {
          // A failure after the new bundle landed (cleanup verify, storage timeout) must
          // not leave it live while the reply says the credentials were rejected: put the
          // prior (empty) account back under the bundle lock, unless a newer rotation
          // has already replaced what this attempt wrote.
          var restoreEpoch = accountEpoch();
          if (restoreEpoch === claimedEpoch || restoreEpoch === customEpoch) {
            try {
              await withBundleLock(restoreEpoch, async function (owner) {
                var customRestoreHeld = false;
                if (owner) {
                  customRestoreHeld = await lockStillHeld(restoreEpoch, owner);
                } else {
                  var customLock = null;
                  try { customLock = await readBundleLock(restoreEpoch); } catch (e) {}
                  customRestoreHeld = !customLock || customLock.expiresAt <= Date.now();
                }
                if (!customRestoreHeld || accountEpoch() !== restoreEpoch) return;
                var curRestore;
                try { curRestore = await readStoredBundleRaw(restoreEpoch); } catch (e) { return; }
                if (!curRestore.accessToken && !curRestore.brokerRefresh && !curRestore.customRefreshToken) return;
                var customExposed = wroteCustomBundle || sameBundle(curRestore, custom);
                if (bundleMoved(curRestore, existing) && !sameBundle(curRestore, custom)) return;
                var liveOk = await holdTokenBundle(restoreEpoch, existing);
                if (!liveOk || accountEpoch() !== restoreEpoch) return;
                // A failed exchange or write touched no live account: leave its state intact.
                if (!customExposed) return;
                settingsRevBump();
                try { clearCache(); } catch (e) {}
                try { localStorage.removeItem(WATCH_BLOB_KEY); localStorage.removeItem(WATCH_BLOB_DATES_KEY); } catch (e) {}
                try { localStorage.removeItem(LAST_MESSAGE_KEY); } catch (e) {}
                try { localStorage.removeItem(DEVICES_KEY); } catch (e) {}
                try { localStorage.removeItem(DETECTED_KEY); } catch (e) {}
                try { localStorage.removeItem(WATCH_INTERNAL_KEY); } catch (e) {}
                try {
                  var rs = readSettings();
                  rs.metrics = undefined;
                  rs.heartDevice = '';
                  rs.connection = priorConnection;
                  localStorage.removeItem(SETTINGS_KEY);
                  writeSettings(rs);
                } catch (e) {}
              });
            } catch (e) {}
          } else {
            var customAbandoned = [claimedEpoch, customEpoch]
              .filter(function (epoch, index, all) { return epoch > 0 && all.indexOf(epoch) === index; });
            for (var ci = 0; ci < customAbandoned.length; ci++) {
              var customAbandonedEpoch = customAbandoned[ci];
              await withBundleLock(customAbandonedEpoch, async function (owner) {
                if (!owner || !(await lockStillHeld(customAbandonedEpoch, owner))) return;
                var deadCustom;
                try { deadCustom = await readStoredBundleRaw(customAbandonedEpoch); } catch (e) { return; }
                if (sameBundle(deadCustom, custom)) await removeTokenBundle(customAbandonedEpoch);
              });
            }
          }
          var stillConnected = false;
          try { stillConnected = hasTokenCredential(await readTokenBundle(accountEpoch())); } catch (e) {}
          respond({
            connected: stillConnected,
            error: customFailureMessage(error),
          });
          pushStatus();
          return;
        }
        Pebble.refreshSources([SOURCE]);
        respond({ connected: true, connection: 'custom', refreshable: hasRefreshCredential(custom), stepGoal: stepGoal() });
        pushStatus();
        return;
      }

      case 'disconnect': {
        retireLegacyTokens();
        // Account-scoped state goes first, and neither step may silence the reply. The epoch
        // moves before the lock so an in-flight refresh aborts rather than signing back in.
        var bumpedFirst = bumpAccountEpoch();
        var switchedEpoch = accountEpoch();
        try { clearAccountState(); } catch (e) {}
        var bumpedSecond = false;
        var sweepIncomplete = false;
        try {
          await withTokenLock(async function () {
            // Every epoch up to the switch is dead once the disconnect lands: the epoch only
            // moves forward, so no reader can name those keys again. Bundles left behind by
            // cancelled connects sit at epochs below it and must not survive either. Each
            // deletion runs under that epoch's bundle lock while verifiably owned (a
            // lost lock skips the delete; the dead epoch is unread), so a refresh gated
            // mid-write lands first and is then swept, while
            // a refresh that has not fenced in yet aborts instead of resurrecting it.
            var sweepEpoch = async function (sweepEpochNo) {
              try {
                var bundle = await readStoredBundleRaw(sweepEpochNo);
                if (!bundle.accessToken && !bundle.brokerRefresh && !bundle.customRefreshToken) {
                  var emptyLock = null;
                  var emptyLockUnreadable = false;
                  try { emptyLock = await readBundleLock(sweepEpochNo); } catch (e) { emptyLockUnreadable = true; }
                  if (emptyLockUnreadable) sweepIncomplete = true;
                  if (!emptyLockUnreadable && (!emptyLock || !(emptyLock.expiresAt > Date.now()))) {
                    var againLock = null;
                    var againUnreadable = false;
                    try { againLock = await readBundleLock(sweepEpochNo); } catch (e) { againUnreadable = true; }
                    var sameLock = !againUnreadable && ((!againLock && !emptyLock) ||
                      (againLock && emptyLock && againLock.owner === emptyLock.owner && againLock.expiresAt === emptyLock.expiresAt));
                    if (sameLock) {
                      try { await secureRemove(bundleLockKey(sweepEpochNo)); } catch (e) { sweepIncomplete = true; }
                    } else sweepIncomplete = true;
                  }
                  // An active lock means a live writer or restore may still write credentials
                  // at this dead epoch after our empty read: fail honestly so a retry sweeps it.
                  if (!emptyLockUnreadable && emptyLock && emptyLock.expiresAt > Date.now()) sweepIncomplete = true;
                  return;
                }
                await withBundleLock(sweepEpochNo, async function (owner) {
                  // Re-read under the lock and delete only while it is still ours: a
                  // rotation that fenced in before us has landed by now and is swept;
                  // one that takes over after we lose ownership fences out on its own.
                  var current = await readStoredBundleRaw(sweepEpochNo);
                  if (!current.accessToken && !current.brokerRefresh && !current.customRefreshToken) return;
                  if (!owner || !(await lockStillHeld(sweepEpochNo, owner))) { sweepIncomplete = true; return; }
                  await removeTokenBundle(sweepEpochNo);
                  var after = await readStoredBundleRaw(sweepEpochNo);
                  if (after.accessToken || after.brokerRefresh || after.customRefreshToken) sweepIncomplete = true;
                  if (owner && await lockStillHeld(sweepEpochNo, owner)) {
                    try { await secureRemove(bundleLockKey(sweepEpochNo)); } catch (e) { sweepIncomplete = true; }
                  }
                });
              } catch (e) { sweepIncomplete = true; }
            };
            var firstSweepBound = switchedEpoch;
            for (var epoch = 0; epoch <= firstSweepBound; epoch += 1) await sweepEpoch(epoch);
            try {
              await removeLegacyTokens();
              var legacyLeft = await secureItem(LEGACY_TOKEN_KEY);
              var legacyBrokerLeft = await secureItem(LEGACY_BROKER_KEY);
              if (legacyLeft || legacyBrokerLeft) sweepIncomplete = true;
            } catch (e) {
              sweepIncomplete = true;
            }
            // Same second bump as connect: a request that started while the switch was in
            // flight must fail its final check, not answer the old account's readings.
            bumpedSecond = bumpAccountEpoch();
            var extraBound = accountEpoch() - 1;
            for (var extra = switchedEpoch + 1; extra <= extraBound; extra += 1) await sweepEpoch(extra);
          });
        } catch (e) {}
        if ((!bumpedFirst && !bumpedSecond) || sweepIncomplete) {
          respond({ connected: false, stepGoal: stepGoal(), error: 'Disconnect incomplete. Try again.' });
          pushStatus();
          return;
        }
        Pebble.refreshSources([SOURCE]);
        respond({ connected: false, stepGoal: stepGoal() });
        pushStatus();
        return;
      }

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
        try {
          localStorage.setItem(GOAL_KEY, String(goal));
        } catch (error) {
          respond({
            connected: (await statusReply()).connected,
            stepGoal: stepGoal(),
            error: 'Could not save the step goal.',
          });
          return;
        }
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
        var before = readSettings();
        var saved;
        try {
          saved = normalizeSettings(message.settings);
          writeSettings(saved);
        } catch (error) {
          respond({ ok: false, error: 'Could not save settings.' });
          return;
        }
        // Only a change to what the plugin fetches needs the cache dropped; a display-only
        // setting must not cost a fresh API round.
        if (needsRefetch(before, saved)) clearCache();
        if (!settingsRevBump()) clearCache();
        // Display-only changes still have to reach the watch now, not in 300 seconds.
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
    customTokenBundle: customTokenBundle,
    refreshCustomToken: refreshCustomToken,
    readSettings: readSettings,
    writeSettings: writeSettings,
    hiddenPageList: hiddenPageList,
    overviewRowsText: overviewRowsText,
    unitsValue: unitsValue,
    METRIC_KEYS: METRIC_KEYS,
    normalizeMetrics: normalizeMetrics,
    normalizePageStats: normalizePageStats,
    pageStatsValue: pageStatsValue,
    PAGE_STATS: PAGE_STATS,
    needsRefetch: needsRefetch,
    readDevices: readDevices,
    saveDevices: saveDevices,
    collectDevices: collectDevices,
    resolveUnits: resolveUnits,
    unitsFromPreference: unitsFromPreference,
    cacheKey: cacheKey,
    getCached: getCached,
    cacheWrite: cacheWrite,
    clearAccountState: clearAccountState,
    accountEpoch: accountEpoch,
    bumpAccountEpoch: bumpAccountEpoch,
    withTimeout: withTimeout,
    sourceVisible: sourceVisible,
    saneTime: saneTime,
    saneDate: saneDate,
    tokenKey: tokenKey,
    readTokenBundle: readTokenBundle,
    writeTokenBundle: writeTokenBundle,
    removeTokenBundle: removeTokenBundle,
    removeLegacyTokens: removeLegacyTokens,
    bundleFromResponse: bundleFromResponse,
    ensureAccessToken: ensureAccessToken,
    apiRequest: apiRequest,
    errorCodeFor: errorCodeFor,
    heartRateQuery: heartRateQuery,
    heartSeriesQuery: heartSeriesQuery,
    restingHeartRateQuery: restingHeartRateQuery,
    spo2Query: spo2Query,
    sleepTemperatureQuery: sleepTemperatureQuery,
    parseSteps: parseSteps,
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
    parseWorkouts: parseWorkouts,
    workoutsQuery: workoutsQuery,
    parseForecast: parseForecast,
    packWatchBlob: packWatchBlob,
    watchTypeId: watchTypeId,
    forecastQuery: forecastQuery,
    hourlyStepsQuery: hourlyStepsQuery,
    pairedDevicesQuery: pairedDevicesQuery,
    parsePairedDevices: parsePairedDevices,
    parseBatteryResult: parseBatteryResult,
    detectMetrics: detectMetrics,
    detectOnCore: detectOnCore,
    ensureMetrics: ensureMetrics,
    loadSummary: loadSummary,
    heartSeriesStart: heartSeriesStart,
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
