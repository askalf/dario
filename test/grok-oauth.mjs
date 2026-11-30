#!/usr/bin/env node
/**
 * test/grok-oauth.mjs
 *
 * The Grok sign-in primitives (dario#1959): the device flow, the refresh
 * exchange and the expiry rules. Every call takes an injected fetch, so no
 * request leaves the process. Whether xAI accepts dario's `referrer` and which
 * plans it admits are live questions this file cannot answer.
 */
import {
  requestGrokDeviceCode,
  pollGrokDeviceToken,
  waitForGrokDeviceToken,
  refreshGrokAccessToken,
  tokenExpiresAt,
  jwtExpiryMs,
  GrokOAuthError,
  GROK_CLIENT_ID,
  GROK_DEVICE_CODE_URL,
  GROK_TOKEN_URL,
  GROK_SCOPE,
  GROK_DEVICE_GRANT,
} from '../dist/grok-oauth.js';

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { console.log(`  ✅ ${label}`); pass++; }
  else { console.log(`  ❌ ${label}${detail !== undefined ? `: ${detail}` : ''}`); fail++; }
}
function header(label) {
  console.log(`\n${'='.repeat(70)}\n  ${label}\n${'='.repeat(70)}`);
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const jwt = (payload) => `${Buffer.from('{"alg":"ES256"}').toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
/** A fetch that answers from a queue and records each request's URL, headers and form. */
function scripted(answers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, form: Object.fromEntries(new URLSearchParams(String(init.body))) });
    const next = answers.shift();
    if (!next) throw new Error('no scripted answer left');
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetchImpl, calls };
}

header('constants come from Grok Build\'s public client');
check('issuer endpoints are auth.x.ai', GROK_DEVICE_CODE_URL === 'https://auth.x.ai/oauth2/device/code' && GROK_TOKEN_URL === 'https://auth.x.ai/oauth2/token');
check('the public client id', GROK_CLIENT_ID === 'b1a00492-073a-47ea-816f-4c329264a828');
check('scopes include offline_access and api:access', GROK_SCOPE.split(' ').includes('offline_access') && GROK_SCOPE.split(' ').includes('api:access'));
check('no CLI-only scopes are asked for', !GROK_SCOPE.includes('conversations:') && !GROK_SCOPE.includes('workspaces:'));

header('requestGrokDeviceCode');
{
  const { fetchImpl, calls } = scripted([json(200, {
    device_code: 'dev-1', user_code: 'ABCD-EFGH', verification_uri: 'https://accounts.x.ai/device',
    verification_uri_complete: 'https://accounts.x.ai/device?code=ABCD-EFGH', expires_in: 600, interval: 7,
  })]);
  const code = await requestGrokDeviceCode(fetchImpl, () => 1_000);
  check('POSTs the device endpoint', calls[0].url === GROK_DEVICE_CODE_URL);
  check('sends client_id, scope and referrer=dario',
    calls[0].form.client_id === GROK_CLIENT_ID && calls[0].form.scope === GROK_SCOPE && calls[0].form.referrer === 'dario');
  check('names itself dario in the User-Agent', /^dario\//.test(calls[0].headers['User-Agent']));
  check('sends no Grok CLI identity headers', !Object.keys(calls[0].headers).some((h) => /^x-grok-/i.test(h)));
  check('parses the code', code.deviceCode === 'dev-1' && code.userCode === 'ABCD-EFGH' && code.verificationUriComplete.endsWith('ABCD-EFGH'));
  check('expiry and interval from the server', code.expiresAt === 601_000 && code.intervalMs === 7_000);
}
{
  const { fetchImpl } = scripted([json(200, { device_code: 'd', user_code: 'U', verification_uri: 'https://x' })]);
  const code = await requestGrokDeviceCode(fetchImpl, () => 0);
  check('defaults: 5 s interval, 10 min expiry, no complete URI', code.intervalMs === 5_000 && code.expiresAt === 600_000 && code.verificationUriComplete === null);
}
{
  const { fetchImpl } = scripted([new Response('not found', { status: 404 })]);
  let err;
  try { await requestGrokDeviceCode(fetchImpl); } catch (e) { err = e; }
  check('a 404 says the issuer offers no device flow', err instanceof GrokOAuthError && err.status === 404 && /not offered/.test(err.message));
}
{
  const { fetchImpl } = scripted([new TypeError('fetch failed')]);
  let err;
  try { await requestGrokDeviceCode(fetchImpl); } catch (e) { err = e; }
  check('a transport failure is a GrokOAuthError with status 0', err instanceof GrokOAuthError && err.status === 0);
}

header('pollGrokDeviceToken');
{
  const { fetchImpl, calls } = scripted([json(400, { error: 'authorization_pending' })]);
  const r = await pollGrokDeviceToken('dev-1', fetchImpl);
  check('authorization_pending is an answer, not an error', r.kind === 'pending');
  check('polls with the device grant', calls[0].url === GROK_TOKEN_URL && calls[0].form.grant_type === GROK_DEVICE_GRANT && calls[0].form.device_code === 'dev-1' && calls[0].form.client_id === GROK_CLIENT_ID);
}
{
  const { fetchImpl } = scripted([json(400, { error: 'slow_down' })]);
  check('slow_down is an answer', (await pollGrokDeviceToken('d', fetchImpl)).kind === 'slow_down');
}
for (const code of ['access_denied', 'expired_token']) {
  const { fetchImpl } = scripted([json(400, { error: code })]);
  let err;
  try { await pollGrokDeviceToken('d', fetchImpl); } catch (e) { err = e; }
  check(`${code} throws with its code`, err instanceof GrokOAuthError && err.code === code && !err.terminal);
}
{
  const { fetchImpl } = scripted([json(200, { access_token: 'at', refresh_token: 'rt', expires_in: 21600 })]);
  const r = await pollGrokDeviceToken('d', fetchImpl, () => 0);
  check('approval returns the tokens', r.kind === 'tokens' && r.tokens.accessToken === 'at' && r.tokens.refreshToken === 'rt' && r.tokens.expiresAt === 21_600_000);
}
{
  const { fetchImpl } = scripted([json(200, { access_token: 'at', expires_in: 60 })]);
  let err;
  try { await pollGrokDeviceToken('d', fetchImpl); } catch (e) { err = e; }
  check('a sign-in without a refresh token is refused, naming offline_access', err instanceof Error && /offline_access/.test(err.message));
}

header('waitForGrokDeviceToken');
{
  let t = 0;
  const slept = [];
  const { fetchImpl, calls } = scripted([
    json(400, { error: 'authorization_pending' }),
    json(400, { error: 'slow_down' }),
    json(400, { error: 'authorization_pending' }),
    json(200, { access_token: 'at', refresh_token: 'rt', expires_in: 100 }),
  ]);
  const tokens = await waitForGrokDeviceToken(
    { deviceCode: 'd', userCode: 'U', verificationUri: 'x', verificationUriComplete: null, expiresAt: 60_000, intervalMs: 5_000 },
    { fetchImpl, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; } },
  );
  check('polls until approved', tokens.accessToken === 'at' && calls.length === 4);
  check('slow_down adds five seconds for good', JSON.stringify(slept) === JSON.stringify([5000, 5000, 10000, 10000]), JSON.stringify(slept));
}
{
  let t = 0;
  const { fetchImpl } = scripted([json(400, { error: 'authorization_pending' }), json(400, { error: 'authorization_pending' })]);
  let err;
  try {
    await waitForGrokDeviceToken(
      { deviceCode: 'd', userCode: 'U', verificationUri: 'x', verificationUriComplete: null, expiresAt: 12_000, intervalMs: 5_000 },
      { fetchImpl, now: () => t, sleep: async (ms) => { t += ms; } },
    );
  } catch (e) { err = e; }
  check('stops at the code\'s expiry instead of polling a dead code', err instanceof GrokOAuthError && err.code === 'expired_token');
}

header('refreshGrokAccessToken');
{
  const { fetchImpl, calls } = scripted([json(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 21600 })]);
  const t = await refreshGrokAccessToken('rt1', fetchImpl, () => 0);
  check('form: refresh grant, the token, the client id, no secret',
    calls[0].form.grant_type === 'refresh_token' && calls[0].form.refresh_token === 'rt1' && calls[0].form.client_id === GROK_CLIENT_ID && !('client_secret' in calls[0].form));
  check('returns the rotated pair', t.accessToken === 'at2' && t.refreshToken === 'rt2');
}
{
  const { fetchImpl } = scripted([json(200, { access_token: 'at2', expires_in: 10 })]);
  const t = await refreshGrokAccessToken('rt1', fetchImpl);
  check('an answer without a new refresh token keeps the old one', t.refreshToken === 'rt1');
}
{
  const { fetchImpl } = scripted([json(400, { error: 'invalid_grant', error_description: 'Invalid or unknown refresh token' })]);
  let err;
  try { await refreshGrokAccessToken('rt1', fetchImpl); } catch (e) { err = e; }
  check('invalid_grant is terminal', err instanceof GrokOAuthError && err.terminal && err.status === 400);
}
{
  const { fetchImpl } = scripted([json(401, { error: 'invalid_client' })]);
  let err;
  try { await refreshGrokAccessToken('rt1', fetchImpl); } catch (e) { err = e; }
  check('invalid_client is terminal', err instanceof GrokOAuthError && err.terminal);
}
{
  const { fetchImpl } = scripted([new Response('bad gateway', { status: 502 })]);
  let err;
  try { await refreshGrokAccessToken('rt1', fetchImpl); } catch (e) { err = e; }
  check('a 5xx is not terminal', err instanceof GrokOAuthError && !err.terminal && err.status === 502);
}

header('expiry');
check('expires_in wins', tokenExpiresAt(3600, 'opaque', 1_000) === 3_601_000);
check('then the JWT exp claim', tokenExpiresAt(undefined, jwt({ exp: 2_000 }), 0) === 2_000_000);
check('then one hour', tokenExpiresAt(undefined, 'opaque', 0) === 3_600_000);
check('jwtExpiryMs reads only a three-part token', jwtExpiryMs('a.b') === null && jwtExpiryMs(jwt({})) === null);

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
