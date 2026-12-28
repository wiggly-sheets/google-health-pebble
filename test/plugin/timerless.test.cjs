const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PLUGIN_SOURCE = fs.readFileSync(path.join(__dirname, '../../src/plugin/index.js'), 'utf8');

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

/** Load the plugin in a sandbox like the Pebble app's engine: timers throw on access. */
function loadTimerlessPlugin() {
  const items = new Map();
  const local = fakeStorage();
  const calls = { authorize: [] };
  let configHandler = null;
  const sandbox = {
    Pebble: {
      secureStorage: {
        getItem: async (key) => (items.has(key) ? items.get(key) : null),
        setItem: async (key, value) => { items.set(key, String(value)); },
        removeItem: async (key) => { items.delete(key); },
      },
      readSource: async () => ({ values: {} }),
      registerSourceHandler: () => {},
      registerActionHandler: () => {},
      registerConfigHandler: (fn) => { configHandler = fn; },
      refreshSources: () => {},
      sendConfigMessage: () => Promise.resolve(),
      getActiveWatchInfo: () => ({ platform: 'flint' }),
      oauth: {
        authorize: async (slug) => {
          calls.authorize.push(slug);
          return { access_token: 'new-token', broker_refresh: 'new-broker', expires_in: 3600 };
        },
        refresh: async () => ({ access_token: 'refreshed', expires_in: 3600 }),
      },
    },
    localStorage: local,
    fetch: async (url) => {
      const href = String(url);
      if (href.indexOf('/v4/users/me/identity') >= 0) {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (href.indexOf('userinfo') >= 0) {
        return { ok: true, status: 200, json: async () => ({ email: 'user@example.com' }) };
      }
      return { ok: false, status: 0, json: async () => null };
    },
    console,
    module: { exports: {} },
    exports: {},
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(`
    ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'].forEach(function (key) {
      Object.defineProperty(globalThis, key, {
        get: function () { throw new Error(key + ' is not available to plugins'); },
        configurable: true,
      });
    });
  `, context);
  vm.runInContext(PLUGIN_SOURCE, context, { filename: 'src/plugin/index.js' });
  return { health: sandbox.module.exports, config: configHandler, items, calls };
}

test('timerless plugin engine: withTimeout returns the underlying promise', async () => {
  const { health } = loadTimerlessPlugin();
  assert.strictEqual(await health.withTimeout(Promise.resolve('ok'), 5), 'ok');
  let settle;
  const pending = new Promise((resolve) => { settle = resolve; });
  const wrapped = health.withTimeout(pending, 5);
  settle('later');
  assert.strictEqual(await wrapped, 'later');
});

test('timerless plugin engine: connect completes after authorize instead of failing', async () => {
  const { health, config, items, calls } = loadTimerlessPlugin();
  assert.strictEqual(typeof config, 'function');
  let reply = null;
  await config({ type: 'connect' }, (value) => { reply = value; });
  assert.deepStrictEqual(calls.authorize, ['google-health']);
  assert.strictEqual(reply && reply.connected, true);
  assert.strictEqual(reply && reply.error, undefined);
  const stored = JSON.parse(items.get('gh.tokens.v1.' + health.accountEpoch()));
  assert.strictEqual(stored.accessToken, 'new-token');
  assert.strictEqual(stored.brokerRefresh, 'new-broker');
});
