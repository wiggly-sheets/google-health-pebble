#!/usr/bin/env node
// Milestone 0 spike: confirm the Google Health v4 endpoints and field paths against a real
// account. Get a short-lived access token from the OAuth playground or your own client, then:
//
//   GOOGLE_HEALTH_TOKEN=ya29... node tools/spike.mjs
//
// The script prints counts and field paths only. It never prints the token or raw payloads,
// so its output is safe to paste into an issue.

const token = process.env.GOOGLE_HEALTH_TOKEN;
if (!token) {
  console.error('Set GOOGLE_HEALTH_TOKEN to an access token with the read-only health scopes.');
  process.exit(2);
}

const BASE = 'https://health.googleapis.com';
const today = new Date();
const date = { year: today.getFullYear(), month: today.getMonth() + 1, day: today.getDate() };
const tomorrowDate = new Date(today.getTime() + 86400000);
const tomorrow = { year: tomorrowDate.getFullYear(), month: tomorrowDate.getMonth() + 1, day: tomorrowDate.getDate() };
const ymd = (d) => d.toISOString().slice(0, 10);
const since = new Date(today.getTime() - 7 * 86400000);

async function call(label, path, init) {
  const response = await fetch(BASE + path, {
    ...init,
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      ...(init && init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch (e) {}
  console.log(label, response.status, body ? 'json' : text.slice(0, 80));
  if (!response.ok) return null;
  return body;
}

const rollup = (dataType) => call(
  dataType,
  '/v4/users/me/dataTypes/' + dataType + '/dataPoints:dailyRollUp',
  {
    method: 'POST',
    body: JSON.stringify({
      range: { start: { date }, end: { date: tomorrow } },
      windowSizeDays: 1,
      pageSize: 1,
    }),
  }
);

const steps = await rollup('steps');
console.log('  steps.countSum =', steps && steps.rollupDataPoints && steps.rollupDataPoints[0] && steps.rollupDataPoints[0].steps && steps.rollupDataPoints[0].steps.countSum);

const azm = await rollup('active-zone-minutes');
const azmPoint = azm && azm.rollupDataPoints && azm.rollupDataPoints[0];
console.log('  activeZoneMinutes =', azmPoint && azmPoint.activeZoneMinutes);

const sleep = await call(
  'sleep',
  '/v4/users/me/dataTypes/sleep/dataPoints:reconcile?pageSize=3&filter=' +
    encodeURIComponent('sleep.interval.civil_end_time >= "' + ymd(since) + '"')
);
const sleepPoint = sleep && sleep.dataPoints && sleep.dataPoints[0];
console.log('  sleep.summary keys =', sleepPoint && sleepPoint.sleep && sleepPoint.sleep.summary && Object.keys(sleepPoint.sleep.summary));
const sleepInterval = sleepPoint && sleepPoint.sleep && sleepPoint.sleep.interval;
console.log('  sleep.interval =', sleepInterval && { startTime: sleepInterval.startTime, endTime: sleepInterval.endTime });
console.log('  sleep.summary.minutesAsleep =', sleepPoint && sleepPoint.sleep && sleepPoint.sleep.summary && sleepPoint.sleep.summary.minutesAsleep);

const heart = await call(
  'heart-rate',
  '/v4/users/me/dataTypes/heart-rate/dataPoints?pageSize=1&filter=' +
    encodeURIComponent('heart_rate.sample_time.physical_time >= "' + ymd(since) + 'T00:00:00Z"')
);
const heartPoint = heart && heart.dataPoints && heart.dataPoints[0];
console.log('  heartRate =', heartPoint && heartPoint.heartRate);

const resting = await call(
  'daily-resting-heart-rate',
  '/v4/users/me/dataTypes/daily-resting-heart-rate/dataPoints?pageSize=7&filter=' +
    encodeURIComponent('daily_resting_heart_rate.date >= "' + ymd(since) + '"')
);
const restingPoint = resting && resting.dataPoints && resting.dataPoints[0];
console.log('  dailyRestingHeartRate =', restingPoint && restingPoint.dailyRestingHeartRate);
