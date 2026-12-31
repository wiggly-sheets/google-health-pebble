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
function loadTimerlessPlugin(options) {
  options = options || {};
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
      readSource: options.readSource || (async () => ({ values: {} })),
      registerSourceHandler: (fn) => { calls.sourceHandler = fn; },
      registerActionHandler: (fn) => { calls.actionHandler = fn; },
      registerConfigHandler: (fn) => { configHandler = fn; },
      refreshSources: () => {},
      sendConfigMessage: () => Promise.resolve(),
      getActiveWatchInfo: () => ({ platform: 'flint' }),
      oauth: {
        authorize: options.authorize || (async (slug) => {
          calls.authorize.push(slug);
          return { access_token: 'new-token', broker_refresh: 'new-broker', expires_in: 3600 };
        }),
        refresh: options.refresh || (async () => ({ access_token: 'refreshed', expires_in: 3600 })),
      },
    },
    localStorage: local,
    fetch: options.fetch || (async (url) => {
      const href = String(url);
      if (href.indexOf('/v4/users/me/identity') >= 0) {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      if (href.indexOf('userinfo') >= 0) {
        return { ok: true, status: 200, json: async () => ({ email: 'user@example.com' }) };
      }
      return { ok: false, status: 0, json: async () => null };
    }),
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
  assert.strictEqual(reply && reply.refreshable, true);
  assert.strictEqual(reply && reply.error, undefined);
  const stored = JSON.parse(items.get('gh.tokens.v1.' + health.accountEpoch()));
  assert.strictEqual(stored.accessToken, 'new-token');
  assert.strictEqual(stored.brokerRefresh, 'new-broker');
});

test('timerless plugin engine: connect reports an access-only sign-in as not refreshable', async () => {
  const { config } = loadTimerlessPlugin({
    authorize: async () => ({ access_token: 'only-token', expires_in: 3600 }),
  });
  let reply = null;
  await config({ type: 'connect' }, (value) => { reply = value; });
  assert.strictEqual(reply && reply.connected, true);
  assert.strictEqual(reply && reply.refreshable, false);
});

test('timerless plugin engine: a contended lock still returns the refreshed token', async () => {
  const { health, items } = loadTimerlessPlugin({
    refresh: async () => ({ access_token: 'fresh-token', expires_in: 3600 }),
  });
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  items.set('gh.tokens.v1.' + epoch, JSON.stringify({
    accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 0,
  }));
  items.set('gh.tokens.v1.' + epoch + '.lock', JSON.stringify({
    owner: 'another-instance', expiresAt: Date.now() + 60000,
  }));
  assert.strictEqual(await health.ensureAccessToken({ force: true }), 'fresh-token');
});

test('timerless plugin engine: a failed connect restores the prior sign-in', async () => {
  const { health, config, items } = loadTimerlessPlugin({
    fetch: async (url) => {
      if (String(url).includes('/v4/users/me/identity')) {
        return { ok: false, status: 403, json: async () => ({
          error: { status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] },
        }) };
      }
      return { ok: false, status: 0, json: async () => null };
    },
  });
  health.bumpAccountEpoch();
  const epoch = health.accountEpoch();
  items.set('gh.tokens.v1.' + epoch, JSON.stringify({
    accessToken: 'old-token', brokerRefresh: 'old-broker', expiresAt: 9999999999999,
  }));
  let reply = null;
  await config({ type: 'connect' }, (value) => { reply = value; });
  assert.strictEqual(reply.connected, true, 'the prior account stays connected');
  assert.match(reply.error, /did not grant all the Health permissions/);
  const restored = JSON.parse(items.get('gh.tokens.v1.' + health.accountEpoch()));
  assert.strictEqual(restored.accessToken, 'old-token');
  assert.strictEqual(restored.brokerRefresh, 'old-broker');
  for (const [key, value] of items) {
    if (key.startsWith('gh.tokens.v1.') && !key.endsWith('.lock')) {
      assert.strictEqual(JSON.parse(value).accessToken.includes('new-token'), false, key + ' kept no attempted token');
    }
  }
});
