// PKJS bridge: subscribes to the Google Health plugin source and forwards one compact
// summary to the C watchapp over AppMessage. No network calls and no token access here —
// the plugin owns both.

var APP_UUID = '35824d8f-34cc-4aec-baba-dbda9c043abc';
var CACHE_KEY = 'gh.lastAppMessage';
var DETAIL_MAX = 60;
var RETRY_MS = 3000;

// Property name -> AppMessage key. A value that is missing or not a finite number goes out
// as -1, so zero stays a real measurement.
var NUMERIC = {
  steps: 'Steps',
  step_goal: 'StepGoal',
  active_zone_minutes: 'ActiveZoneMinutes',
  sleep_minutes: 'SleepMinutes',
  sleep_efficiency: 'SleepEfficiency',
  latest_heart_rate: 'LatestHeartRate',
  resting_heart_rate: 'RestingHeartRate',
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

function dataPayload(properties) {
  var payload = {};
  Object.keys(NUMERIC).forEach(function (name) {
    payload[NUMERIC[name]] = reading(properties, name);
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
  return payload;
}

function statusFor(code) {
  if (code === 'AUTH_REQUIRED' || code === 'PERMISSION_DENIED') return 'auth';
  if (/NETWORK|OFFLINE|CONNECTION/i.test(code)) return 'offline';
  return 'error';
}

function detailFor(code) {
  if (code === 'PLUGIN_UNAVAILABLE') return 'Install the Google Health plugin';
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
  Object.keys(STRINGS).forEach(function (name) {
    payload[STRINGS[name]] = cached[STRINGS[name]] || '';
  });
  return payload;
}

function deliver(payload, ticket, retry) {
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

function onData(envelope) {
  var instance = instanceOf(envelope);
  if (!instance) return;
  persist(dataPayload(instance.properties || {}));
  send(last);
}

function onError(err) {
  persist(errorPayload(err));
  send(last);
}

function subscribe() {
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
      'sleep_minutes',
      'sleep_efficiency',
      'latest_heart_rate',
      'resting_heart_rate',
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
    send(last);
    return;
  }
  pending.then(
    function (result) {
      refreshing = false;
      if (result && result.ok === false) {
        persist(errorPayload(result.code || 'UNKNOWN'));
        send(last);
      }
    },
    function (err) {
      refreshing = false;
      persist(errorPayload(err));
      send(last);
    }
  );
}

Pebble.addEventListener('ready', function () {
  if (last) send(last);
  subscribe();
});

Pebble.addEventListener('appmessage', function (e) {
  var payload = e.payload || {};
  if (payload.Request === 1) {
    if (last) send(last);
    return;
  }
  if (payload.Refresh === 1) refresh();
});
