# Bring your own Google OAuth client

Pebble Health Connect normally signs in through the Pebble OAuth broker. In custom mode the
watchapp talks to Google with **your own** Google Cloud project instead. The app then has no
shared user cap and no shared verification status: your project, your quota, your consent
screen.

Custom mode is for personal use. It needs about ten minutes and one terminal command. Treat
the client secret and refresh token like a password.

> Screenshots live in `docs/images/byo/`. They are captured from a personal Google Cloud
> project; labels may move when Google updates the console.

## Which mode should I use?

| | Managed (default) | Custom |
| --- | --- | --- |
| Setup | Tap Connect | Create a Google Cloud project and paste three values |
| Who can use it | Up to 100 test users while the developer app is unverified | You, in your own project |
| Token refresh | Through the Pebble broker | Directly against Google |
| Google consent | Shows "Pebble Health Connect" | Shows your project name |
| Best for | Trying the app | Personal long-term use without the shared cap |

Both modes read the same Google Health data. The watch UI and settings are identical.

## Human guide

### 1. Create a Google Cloud project

1. Open <https://console.cloud.google.com/projectcreate>.
2. Name it something you will recognise, for example `Pebble Health`.
3. Create it and make sure the project picker at the top shows that project.

![New project](images/byo/01-project.png)

### 2. Enable the Google Health API

1. Open <https://console.cloud.google.com/apis/library/health.googleapis.com>.
2. Check the project name, then click **Enable**.

![Enable the Health API](images/byo/02-enable-api.png)

### 3. Configure the OAuth consent screen

1. Open <https://console.cloud.google.com/auth/overview>.
2. If asked, choose **Get started** and fill in:
   - App name: anything, for example `Pebble Health`.
   - User support email: your address.
   - Audience: **External**.
   - Contact email: your address.
   - Accept the Google API Services User Data Policy.
3. Open **Data Access** (<https://console.cloud.google.com/auth/scopes>).
4. Click **Add or remove scopes**, choose **Manually paste scopes**, and add exactly these six (the four Health scopes plus `openid` and `email`, which let the settings page name the connected account):

```text
https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly
https://www.googleapis.com/auth/googlehealth.sleep.readonly
https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly
https://www.googleapis.com/auth/googlehealth.settings.readonly
openid
email
```

5. Click **Update**, then **Save**.

![Consent scopes](images/byo/03-scopes.png)

### 4. Create the OAuth client

1. Open <https://console.cloud.google.com/auth/clients>.
2. Click **Create client**.
3. Application type: **Web application**.
4. Name: `Pebble Health Connect` (or anything).
5. Under **Authorized redirect URIs**, add exactly:

```text
http://127.0.0.1:8765/callback
```

6. Click **Create** and copy the **Client ID** and **Client secret**.

![Create the OAuth client](images/byo/04-client.png)

### 5. Avoid the seven-day refresh-token expiry

A consent screen left in **Testing** gives refresh tokens that expire after seven days.
For personal use, publish the app without verification:

1. Open <https://console.cloud.google.com/auth/audience>.
2. Under **Publishing status**, click **Publish app** and confirm.
3. The status becomes **In production**. Google will show an "unverified app" warning during
   sign-in. That is expected for personal use.
4. Do **not** add strangers as users. Unverified apps have a 100-user cap and must not be
   offered publicly without Google verification and a security assessment.

![Publish the app](images/byo/05-publish.png)

### 6. Get a refresh token

On a computer with Node.js 18 or newer, from this repository:

```bash
GOOGLE_CLIENT_ID=YOUR_CLIENT_ID GOOGLE_CLIENT_SECRET=YOUR_CLIENT_SECRET node tools/byo-token.mjs
```

Environment variables keep the secret out of the process list, where `--client-id`/
`--client-secret` flags would show it; note an inline `GOOGLE_CLIENT_SECRET=...` typed
interactively still lands in your shell history, so on a shared machine set it from a
file or password manager instead. The helper opens Google in your browser. Sign in, accept the unverified-app warning, and
approve the four read-only permissions. The terminal then prints:

```json
{
  "clientId": "...",
  "clientSecret": "...",
  "refreshToken": "...",
  "scope": "...",
  "note": "Paste these into Pebble Health Connect settings. Treat them like a password."
}
```

Keep this output private. To save it to a file with owner-only permissions instead:

```bash
GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... node tools/byo-token.mjs --out ~/pebble-health-oauth.json
```

### 7. Paste it into the app

1. Open the Pebble app, then **Pebble Health Connect settings**.
2. Set **Connection mode** to **Custom OAuth client**.
3. Paste the client ID, client secret, and refresh token.
4. Tap **Connect with custom client**.
5. If you were already connected, tap **Disconnect** first; the app refuses to switch
   accounts while another one is active.

The fields clear after connecting. Secrets are stored in the Pebble app's secure storage on
the phone, not in the settings JSON and not in the watch.

![Custom mode in settings, shown in a desktop browser preview](images/byo/07-settings.png)

### 8. Check it on the watch

Open the app and press Select to refresh. The Overview should show your steps, sleep, heart
rate, and the other enabled readings. If the watch says **Reconnect**, open settings and
reconnect once so the new permissions are granted.

## Agent guide

Use this when a user asks an agent to set up custom mode for them. Do not ask the user to
paste a client secret into chat. Ask them to run the helper locally and paste the values
directly into the settings page, or use a secret card if the agent tool provides one.

1. Confirm the user has a Google account with Google Health data and the Google Health app
   installed and signed in.
2. Open the four console pages above in the user's browser. The console is per-project, so
   verify the project name in the top bar before changing anything.
3. The only writable objects are one project, one consent screen, and one OAuth client. Do
   not enable unrelated APIs, add test users, or create API keys.
4. Add exactly the six scopes (four Health plus `openid` and `email`). Extra Health
   scopes trigger more consent text and may require verification.
5. The redirect URI must be exactly `http://127.0.0.1:8765/callback`. Google compares it
   literally; a trailing slash is a different URI.
6. Publish the consent screen to **In production** for personal use, or warn the user that
   Testing-mode refresh tokens expire weekly.
7. Have the user run the helper with `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` in the
   environment (see step 6). Never run it with the user's secret in a shared shell history;
   prefer their own terminal.
8. In the app settings, choose **Custom OAuth client**, fill the three fields, and connect.
   The plugin first exchanges the refresh token, then checks `/v4/users/me/identity`.
9. Verify live data with `node tools/spike.mjs` only if a token is available. Never print
   tokens, codes, or full responses.
10. If the user later wants managed mode, disconnect, switch to **Managed**, and connect
    through the broker.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `invalid_grant` when connecting | Refresh token expired, revoked, or from another client | Run the helper again with the same client ID and paste the new token |
| `redirect_uri_mismatch` during the helper | The redirect URI is missing or has a typo | Add exactly `http://127.0.0.1:8765/callback` to the OAuth client |
| Google says the app is not verified | Normal for a personal project that is In production | Continue through the warning; do not share the app publicly |
| `ACCESS_TOKEN_SCOPE_INSUFFICIENT` or **Reconnect** on Battery | The `settings.readonly` scope was not granted | Re-run the helper, approve all six scopes, reconnect |
| `Google rejected these credentials` | Wrong client ID/secret pair, or API not enabled | Check the values, enable the Health API, try again |
| `Open the Google Health app and sign in` | The Google account has no Health profile | Install Google Health, sign in, then reconnect |
| Watch still shows old data | The watch keeps its last summary while offline | Press Select; check the phone has network |
| Refresh token stops after seven days | Consent screen is still in Testing | Publish to In production, then get a new refresh token |

## What leaves the phone

Readings are fetched from `https://health.googleapis.com` with your access token. Token
refreshes go to `https://oauth2.googleapis.com/token`. At connect time only, one lookup to
`https://openidconnect.googleapis.com/v1/userinfo` reads your signed-in account's email
address for the settings display. The Pebble OAuth broker is **not**
used in custom mode. Health data is written only to the phone cache and the watch summary;
nothing is sent to this project, the app developer, or any analytics service.

To revoke access, remove the app at <https://myaccount.google.com/permissions> or tap
**Disconnect** in settings. Disconnecting clears the token and cached readings from the phone.
