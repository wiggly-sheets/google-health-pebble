#!/usr/bin/env node
// Gets a personal Google OAuth refresh token for Pebble Health Connect's custom mode.
// Run it on a computer, finish the Google consent page, and paste the printed values into
// the app's settings page. Nothing is sent anywhere except Google. No dependencies.
//
//   GOOGLE_CLIENT_ID=<id> GOOGLE_CLIENT_SECRET=<secret> node tools/byo-token.mjs
// (--client-id/--client-secret flags also work, but argv is visible in process lists;
// the environment avoids that, though an inline assignment still lands in shell history.)
//
// Optional: --out <file> writes the three values as JSON with mode 600 instead of printing,
// --port <n> changes the loopback port, --no-open prints the URL without opening a browser.

import { createServer } from 'node:http';
import { closeSync, constants, fchmodSync, openSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const SCOPES = [
  'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly',
  'https://www.googleapis.com/auth/googlehealth.sleep.readonly',
  'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly',
  'https://www.googleapis.com/auth/googlehealth.settings.readonly',
  // The settings page names the signed-in account from the OIDC userinfo endpoint;
  // without these scopes it can only show Connected, never which account.
  'openid',
  'email',
];

function arg(name, fallback) {
  const at = process.argv.indexOf('--' + name);
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}

const clientId = arg('client-id', process.env.GOOGLE_CLIENT_ID || '');
const clientSecret = arg('client-secret', process.env.GOOGLE_CLIENT_SECRET || '');
const port = Number(arg('port', '8765'));
const out = arg('out', '');
if (!clientId || !clientSecret) {
  console.error('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or pass --client-id and --client-secret.');
  process.exit(1);
}

const redirectUri = 'http://127.0.0.1:' + port + '/callback';
const state = randomBytes(16).toString('hex');
const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: clientId,
  redirect_uri: redirectUri,
  response_type: 'code',
  scope: SCOPES.join(' '),
  access_type: 'offline',
  prompt: 'consent',
  state,
});

function finish(code, error) {
  if (error) {
    console.error('Google returned: ' + error);
    process.exit(1);
  }
  fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }),
  }).then(async (response) => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.refresh_token) {
      console.error('Token exchange failed: ' + (body.error_description || body.error || response.status));
      process.exit(1);
    }
    const result = {
      clientId,
      clientSecret,
      refreshToken: body.refresh_token,
      scope: body.scope || SCOPES.join(' '),
      note: 'Paste these into Pebble Health Connect settings. Treat them like a password.',
    };
    if (out) {
      let fd;
      try {
        // O_NOFOLLOW refuses a symlink instead of writing the token through it; the
        // fchmod tightens a pre-existing file before any bytes land.
        fd = openSync(out, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
      } catch (e) {
        console.error('Could not open ' + out + ' for writing: ' + e.message);
        process.exit(1);
      }
      try {
        fchmodSync(fd, 0o600);
        writeFileSync(fd, JSON.stringify(result, null, 2) + '\n');
      } finally {
        closeSync(fd);
      }
      console.log('Wrote ' + out + '. Keep it private; delete it after pasting.');
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
    server.close();
    process.exit(0);
  });
}

const server = createServer((request, response) => {
  const url = new URL(request.url, redirectUri);
  if (url.pathname !== '/callback') {
    response.writeHead(404).end('Not found');
    return;
  }
  if (url.searchParams.get('state') !== state) {
    response.writeHead(400).end('State mismatch. Start again.');
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/plain' });
  response.end('Signed in. You can close this tab and return to the terminal.');
  finish(url.searchParams.get('code'), url.searchParams.get('error'));
});

server.listen(port, '127.0.0.1', () => {
  console.log('Open this URL in your browser:\n' + authUrl + '\n');
  if (process.argv.includes('--no-open')) return;
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  try { spawn(opener, [authUrl], { stdio: 'ignore', detached: true }).unref(); } catch (e) {}
});
