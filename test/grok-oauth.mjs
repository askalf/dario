// Unit tests for the Grok subscription sign-in (grok-oauth.ts): the device-code
// request, the token poll and the refresh. Global fetch is replaced; no network.

import {
  requestGrokDeviceCode,
  pollGrokDeviceToken,
  refreshGrokAccessToken,
  GrokRefreshError,
  GROK_CLIENT_ID,
  GROK_DEVICE_CODE_URL,
  GROK_TOKEN_URL,
  GROK_SCOPE,
} from '../dist/grok-oauth.js';

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { console.log(`  OK ${label}`); pass++; }
  else { console.log(`  FAIL ${label}${detail !== undefined ? ' :: ' + String(detail).slice(0, 400) : ''}`); fail++; }
}
const header = (n) => console.log(`\n=== ${n} ===`);

const originalFetch = globalThis.fetch;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** Replace fetch with a queue of answers; returns the calls it saw. */
function script(answers) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, redirect: init.redirect, form: Object.fromEntries(new URLSearchParams(String(init.body))) });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return calls;
}
const device = { deviceCode: 'dev-1', userCode: 'ABCD-EFGH', verificationUrl: 'https://example.test/device', intervalSeconds: 5, expiresInSeconds: 600 };
/** A clock the injected sleep advances, so a poll loop never waits. */
function clock() {
  let t = 1_000_000;
  const slept = [];
  return { now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; }, slept };
}

header('requestGrokDeviceCode');
{
  const calls = script([json(200, {
    device_code: 'dev-1', user_code: 'ABCD-EFGH', verification_uri: 'https://example.test/device',
    verification_uri_complete: 'https://example.test/device?user_code=ABCD-EFGH', interval: 7, expires_in: 900,
  })]);
  const d = await requestGrokDeviceCode();
  check('posts to the device-code endpoint', calls.length === 1 && calls[0].url === GROK_DEVICE_CODE_URL, calls[0]?.url);
  check('sends the client id, the scope and dario as referrer',
    calls[0].form.client_id === GROK_CLIENT_ID && calls[0].form.scope === GROK_SCOPE && calls[0].form.referrer === 'dario', JSON.stringify(calls[0].form));
  check('refuses a redirect', calls[0].redirect === 'error', calls[0].redirect);
  check('names dario in the User-Agent', /^dario\//.test(calls[0].headers['User-Agent']), calls[0].headers['User-Agent']);
  check('returns the codes, the complete URL, and xAI\'s interval and lifetime',
    d.deviceCode === 'dev-1' && d.userCode === 'ABCD-EFGH' && d.verificationUrl.endsWith('user_code=ABCD-EFGH') && d.intervalSeconds === 7 && d.expiresInSeconds === 900,
    JSON.stringify(d));

  script([json(200, { device_code: 'dev-2', user_code: 'WXYZ', verification_uri: 'https://example.test/device', interval: 'NaN' })]);
  const plain = await requestGrokDeviceCode();
  check('falls back to the plain URL, a 5 s interval and a 300 s lifetime',
    plain.verificationUrl === 'https://example.test/device' && plain.intervalSeconds === 5 && plain.expiresInSeconds === 300, JSON.stringify(plain));

  script([json(200, { user_code: 'WXYZ', verification_uri: 'https://example.test/device' })]);
  check('a response with no device code is an error', await requestGrokDeviceCode().then(() => false, (e) => /missing/.test(e.message)));

  script([json(403, { error: 'forbidden' })]);
  check('a refused request is an error that carries the status, and not an error value OAuth does not name',
    await requestGrokDeviceCode().then(() => false, (e) => /\(403\)/.test(e.message) && !e.message.includes('forbidden')));
}

header('pollGrokDeviceToken');
{
  const c = clock();
  const calls = script([
    json(400, { error: 'authorization_pending' }),
    json(400, { error: 'slow_down' }),
    json(200, { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 21600 }),
  ]);
  const before = Date.now();
  const tokens = await pollGrokDeviceToken(device, c);
  check('polls the token endpoint with the device grant',
    calls.length === 3 && calls.every((x) => x.url === GROK_TOKEN_URL && x.form.device_code === 'dev-1' && x.form.client_id === GROK_CLIENT_ID
      && x.form.grant_type === 'urn:ietf:params:oauth:grant-type:device_code'), JSON.stringify(calls.map((x) => x.form)));
  check('refuses a redirect on every poll', calls.every((x) => x.redirect === 'error'));
  check('waits the interval before each poll, 5 s longer after slow_down', JSON.stringify(c.slept) === '[5000,5000,10000]', JSON.stringify(c.slept));
  check('returns the tokens with an expiry from expires_in',
    tokens.accessToken === 'at-1' && tokens.refreshToken === 'rt-1' && Math.abs(tokens.expiresAt - before - 21_600_000) < 5000, JSON.stringify(tokens));

  for (const error of ['access_denied', 'authorization_denied']) {
    script([json(400, { error })]);
    check(`${error} ends the poll as refused`, await pollGrokDeviceToken(device, clock()).then(() => false, (e) => /refused/.test(e.message)));
  }
  script([json(400, { error: 'expired_token' })]);
  check('expired_token ends the poll as expired', await pollGrokDeviceToken(device, clock()).then(() => false, (e) => /expired/.test(e.message)));

  const pending = script(Array.from({ length: 200 }, () => json(400, { error: 'authorization_pending' })));
  check('a code nobody approves stops at its lifetime', await pollGrokDeviceToken(device, clock()).then(() => false, (e) => /expired/.test(e.message)));
  check('and polled at the interval, with no poll at or after the lifetime', pending.length === 119, pending.length);
  const short = clock();
  const none = script([json(200, { access_token: 'late', refresh_token: 'late' })]);
  check('a lifetime shorter than the interval ends with no poll, after waiting only the lifetime',
    await pollGrokDeviceToken({ ...device, expiresInSeconds: 3 }, short).then(() => false, (e) => /expired/.test(e.message)) && none.length === 0 && JSON.stringify(short.slept) === '[3000]',
    `${none.length} ${JSON.stringify(short.slept)}`);

  script([json(500, { error: 'server_error' })]);
  check('any other error ends the poll with the status and the error code', await pollGrokDeviceToken(device, clock()).then(() => false, (e) => /\(500, server_error\)/.test(e.message)));

  // An answer that echoes what was submitted: the code is quoted, the rest of the body is not.
  script([json(400, { error: 'invalid_request', error_description: 'device_code=SECRET-DEVICE-CODE was not recognised' })]);
  const echoed = await pollGrokDeviceToken(device, clock()).then(() => '', (e) => e.message);
  // A value that is spelled like a code and is not one: the device code itself, echoed as the error.
  script([json(400, { error: 'secretdevicecode' })]);
  const echoedInCode = await pollGrokDeviceToken(device, clock()).then(() => '', (e) => e.message);
  check('an error body that echoes the submitted form is not quoted: the status and a well-formed error code only',
    /\(400, invalid_request\)/.test(echoed) && !echoed.includes('SECRET') && /\(400\)/.test(echoedInCode) && !echoedInCode.includes('secretdevicecode'), echoed + ' | ' + echoedInCode);

  script([json(200, { access_token: 'at-1' })]);
  check('a success with no refresh token is an error that quotes nothing of the answer',
    await pollGrokDeviceToken(device, clock()).then(() => false, (e) => e.message === 'The xAI token endpoint answered without a usable access token and a refresh token'));

  const unsendable = [];
  for (const token of ['at-1\nTOKEN-MARK', 'at-1 TOKEN-MARK', 'at-1\u00e9TOKEN-MARK', '']) {
    script([json(200, { access_token: token, refresh_token: 'rt-1' })]);
    unsendable.push(await pollGrokDeviceToken(device, clock()).then(() => 'taken', (e) => e.message));
  }
  check('an access token with a line break, a space or a character outside ASCII is not taken, and the error quotes nothing of it',
    unsendable.every((m) => m === 'The xAI token endpoint answered without a usable access token and a refresh token'), JSON.stringify(unsendable));
}

header('refreshGrokAccessToken');
{
  const calls = script([json(200, { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 })]);
  const rotated = await refreshGrokAccessToken('rt-1');
  check('posts the refresh grant with the client id, refusing a redirect',
    calls[0].redirect === 'error' && calls[0].url === GROK_TOKEN_URL && calls[0].form.grant_type === 'refresh_token' && calls[0].form.refresh_token === 'rt-1' && calls[0].form.client_id === GROK_CLIENT_ID,
    JSON.stringify(calls[0].form));
  check('returns the new pair', rotated.accessToken === 'at-2' && rotated.refreshToken === 'rt-2');

  script([json(200, { access_token: 'at-3' })]);
  const kept = await refreshGrokAccessToken('rt-1');
  const before = Date.now();
  check('an answer with no refresh token keeps the one that was sent', kept.accessToken === 'at-3' && kept.refreshToken === 'rt-1');
  check('an answer with no expires_in is taken to last an hour', Math.abs(kept.expiresAt - before - 3_600_000) < 5000, kept.expiresAt - before);
  // A lifetime that is not a JSON number, is not positive, or whose milliseconds are not a finite number:
  // none is converted or taken, and the token pair that came with it is. `{"toString":1}` is one `Number()`
  // throws on.
  const lifetimes = [];
  for (const expires_in of [1e308, true, [1], { toString: 1 }, '60', -5, 0, null]) {
    script([json(200, { access_token: 'at-4', expires_in })]);
    const got = await refreshGrokAccessToken('rt-1').then((t) => t, (e) => e);
    lifetimes.push(got?.accessToken === 'at-4' && got.refreshToken === 'rt-1' ? Math.round((got.expiresAt - Date.now()) / 1000) : String(got?.message ?? got));
  }
  check('an expires_in that is not a JSON number, is not positive, or is too large to give a finite time is taken as an hour, and the tokens with it are kept',
    lifetimes.every((s) => typeof s === 'number' && Math.abs(s - 3600) <= 5), JSON.stringify(lifetimes));
  script([json(200, { access_token: 'at-5', expires_in: 2_592_000 })]);
  const month = await refreshGrokAccessToken('rt-1');
  check('a 30-day lifetime, longer than one timer keeps, is taken as sent: an expiry is compared, not waited on', Math.abs(month.expiresAt - Date.now() - 2_592_000_000) < 5000, String(month.expiresAt));
  script([json(200, { device_code: 'dev-3', user_code: 'WXYZ', verification_uri: 'https://example.test/device', interval: true, expires_in: [900] })]);
  const odd = await requestGrokDeviceCode();
  check('a poll interval and a device code lifetime that are not JSON numbers fall back to 5 s and 300 s',
    odd.intervalSeconds === 5 && odd.expiresInSeconds === 300, JSON.stringify(odd));

  // Through the poll, with the real AbortSignal.timeout, which throws on a delay that is not a whole number.
  const frac = clock();
  const fracCalls = script([json(400, { error: 'authorization_pending' }), json(400, { error: 'authorization_pending' }), json(200, { access_token: 'late', refresh_token: 'late' })]);
  const fracEnd = await pollGrokDeviceToken({ ...device, intervalSeconds: 4.0005, expiresInSeconds: 10.0005 }, frac).then(() => 'taken', (e) => e.message);
  check('a fractional interval and lifetime reach the timers as whole milliseconds: the interval rounded up, the lifetime down, and the poll made',
    /expired/.test(fracEnd) && fracCalls.length === 2 && JSON.stringify(frac.slept) === '[4001,4001,1998]', `${fracEnd} ${fracCalls.length} ${JSON.stringify(frac.slept)}`);
  const long = clock();
  const longCalls = script([json(200, { access_token: 'at-6', refresh_token: 'rt-6' })]);
  const longEnd = await pollGrokDeviceToken({ ...device, intervalSeconds: 3_000_000, expiresInSeconds: 4_000_000 }, long).then((t) => t.accessToken, (e) => e.message);
  check('an interval longer than one timer keeps is slept in several waits, none longer than a timer keeps, and the poll comes after all of it',
    longEnd === 'at-6' && longCalls.length === 1 && JSON.stringify(long.slept) === '[2147483647,852516353]', `${longEnd} ${JSON.stringify(long.slept)}`);

  script([json(400, { error: 'invalid_grant' })]);
  check('a rejected refresh throws GrokRefreshError with the status',
    await refreshGrokAccessToken('rt-1').then(() => false, (e) => e instanceof GrokRefreshError && e.status === 400));
  script([new Error('socket hang up')]);
  check('no response throws GrokRefreshError with status 0',
    await refreshGrokAccessToken('rt-1').then(() => false, (e) => e instanceof GrokRefreshError && e.status === 0));
}

globalThis.fetch = originalFetch;
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
