#!/usr/bin/env node
/**
 * test/codex-seat-status.mjs
 *
 * A Codex seat reports what the proxy will do with it, not what the clock says
 * (dario#1343). expiresAt alone called a seat healthy for six hours while the
 * backend rejected every request made with it.
 *
 * Hermetic: HOME in a mkdtemp dir, the admin handler driven with mock req/res
 * (as test/admin-api.mjs does), the token endpoint on loopback so a refusal can
 * be produced without OAuth, and the CLI formatter exercised as a pure function.
 */
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-codex-seat-status-'));
process.env.HOME = tmpHome; process.env.USERPROFILE = tmpHome;

// A token endpoint that refuses: the shape of a dead refresh_token. It counts what it is asked.
let tokenPosts = 0;
const tokenServer = createServer((req, res) => {
  tokenPosts += 1;
  req.on('data', () => {});
  req.on('end', () => { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"error":"invalid_grant"}'); });
});
await new Promise((r) => tokenServer.listen(0, '127.0.0.1', r));
process.env.DARIO_CODEX_TOKEN_URL = `http://127.0.0.1:${tokenServer.address().port}/token`;

const {
  saveCodexAccount, codexSeatStatus, getCodexRefreshFailure, noteCodexDecline, clearCodexDecline,
  forceRefreshCodexAccount, getFreshCodexAccount, noteCodexSeatServed,
  _resetCodexRefreshFailuresForTest, _resetCodexPoolForTest,
} = await import('../dist/codex-accounts.js');
const { handleAdminRequest, _resetAdminStateForTest } = await import('../dist/admin-api.js');
const { formatLiveCodexListing } = await import('../dist/cli.js');
const { forwardResponsesToCodex } = await import('../dist/codex-backend.js');

function fakeRes() {
  return {
    statusCode: null, headers: null, chunks: [], ended: false, headersSent: false, listeners: {},
    writeHead(code, hdrs) { this.statusCode = code; this.headers = hdrs; this.headersSent = true; },
    write(s) { this.chunks.push(s); return true; },
    end(s) { if (s !== undefined) this.chunks.push(s); this.ended = true; },
    on(ev, fn) { (this.listeners[ev] ||= []).push(fn); return this; },
    removeListener(ev, fn) { this.listeners[ev] = (this.listeners[ev] || []).filter((f) => f !== fn); return this; },
  };
}

// ── admin handler harness, as test/admin-api.mjs drives it ──
const TOKEN = 't0ken';
const TOKEN_BUF = Buffer.from(TOKEN);
function mockReq(method, url) {
  const r = new EventEmitter();
  r.method = method; r.url = url; r.headers = { authorization: `Bearer ${TOKEN}` }; r.destroy = () => {};
  setImmediate(() => r.emit('end'));
  return r;
}
function mockRes() {
  return { statusCode: 0, body: '', writeHead(s) { this.statusCode = s; return this; }, end(b) { this.body = b || ''; return this; } };
}
async function listSeats() {
  const req = mockReq('GET', '/admin/codex/accounts');
  const res = mockRes();
  await handleAdminRequest(req, res, '/admin/codex/accounts', { adminTokenBuf: TOKEN_BUF });
  return { status: res.statusCode, seats: JSON.parse(res.body).accounts };
}

const seat = { alias: 'fleet', accessToken: 'at-must-not-leak-4c1d', refreshToken: 'rt-must-not-leak-9f3a', expiresAt: Date.now() + 24 * 3600_000 };
await saveCodexAccount(seat);
_resetAdminStateForTest?.();

header('a seat nothing is known against reads ok');
{
  const s = codexSeatStatus('fleet');
  check('status ok', s.status === 'ok', JSON.stringify(s));
  check('no cooldown, no refresh error', s.cooldownRemainingMs === 0 && s.lastRefreshError === null);
  const { status, seats } = await listSeats();
  check('admin listing answers 200 with the seat', status === 200 && seats.length === 1 && seats[0].alias === 'fleet', JSON.stringify(seats));
  check('admin record carries status/cooldown/lastRefreshError', seats[0].status === 'ok' && seats[0].cooldownRemainingMs === 0 && seats[0].lastRefreshError === null, JSON.stringify(seats[0]));
  check('the clock field is still there', typeof seats[0].needsRefresh === 'boolean' && typeof seats[0].expiresAt === 'number');
}

header('the backend declined the seat: cooling, with the countdown');
{
  noteCodexDecline('fleet', 30_000);
  const s = codexSeatStatus('fleet');
  check('status cooling', s.status === 'cooling', JSON.stringify(s));
  check('cooldownRemainingMs is the remaining window', s.cooldownRemainingMs > 0 && s.cooldownRemainingMs <= 30_000, String(s.cooldownRemainingMs));
  const { seats } = await listSeats();
  check('admin listing shows cooling', seats[0].status === 'cooling' && seats[0].cooldownRemainingMs > 0, JSON.stringify(seats[0]));
  clearCodexDecline('fleet');
  check('cleared → ok again', codexSeatStatus('fleet').status === 'ok');
}

header('the token endpoint refused a refresh: refresh-failed, and it outranks cooling');
{
  await forceRefreshCodexAccount(seat).catch(() => {});
  const s = codexSeatStatus('fleet');
  check('status refresh-failed', s.status === 'refresh-failed', JSON.stringify(s));
  check('lastRefreshError carries the endpoint status and no credential', s.lastRefreshError?.status === 400 && !JSON.stringify(s).includes('must-not-leak'), JSON.stringify(s));
  noteCodexDecline('fleet', 30_000);
  check('a refresh refusal outranks a cool-down — the actionable fact wins', codexSeatStatus('fleet').status === 'refresh-failed');
  const { seats } = await listSeats();
  check('admin listing agrees, and carries no credential either', seats[0].status === 'refresh-failed' && seats[0].lastRefreshError?.status === 400 && !JSON.stringify(seats).includes('must-not-leak'), JSON.stringify(seats[0]));
  _resetCodexRefreshFailuresForTest();
  check('failure forgotten → the cool-down shows through', codexSeatStatus('fleet').status === 'cooling');
  clearCodexDecline('fleet');
}

// dario#2034. The end of the retry wait lets the next request try again. It is
// not a sign that the seat works: the failure used to be dropped there, and a
// seat whose sign-in was dead read `ok` between attempts.
header('a refresh failure stays after the retry wait ends');
{
  await forceRefreshCodexAccount(seat).catch(() => {});
  const recordedAt = Date.now();
  const inside = codexSeatStatus('fleet', recordedAt + 1_000);
  check('inside the wait it is refresh-failed, with the wait that is left', inside.status === 'refresh-failed' && inside.refreshRetryInMs > 0 && inside.refreshRetryInMs <= 60_000, JSON.stringify(inside));
  const past = codexSeatStatus('fleet', recordedAt + 61_000);   // REFRESH_FAILURE_TTL_MS is 60 s
  check('past the wait it is still refresh-failed, with the error', past.status === 'refresh-failed' && past.lastRefreshError?.status === 400, JSON.stringify(past));
  check('and nothing is left of the wait: the next request tries again', past.refreshRetryInMs === 0, String(past.refreshRetryInMs));
  check('a read past the wait dropped nothing', getCodexRefreshFailure('fleet')?.status === 400 && codexSeatStatus('fleet').status === 'refresh-failed');
  // The refresh itself reads the clock too: past the wait it asks the token endpoint again.
  const realNow = Date.now;
  const posts = tokenPosts;
  try {
    await forceRefreshCodexAccount(seat).catch(() => {});
    check('inside the wait a forced refresh does not ask the token endpoint', tokenPosts === posts, String(tokenPosts - posts));
    Date.now = () => realNow() + 61_000;
    await forceRefreshCodexAccount(seat).catch(() => {});
  } finally {
    Date.now = realNow;
  }
  check('past the wait a forced refresh asks it once', tokenPosts === posts + 1, String(tokenPosts - posts));
  noteCodexDecline('fleet', 30_000);
  check('past the wait with a cool-down running, the refusal is still what shows', codexSeatStatus('fleet', Date.now() + 61_000).status === 'refresh-failed');
  clearCodexDecline('fleet');
  const { seats } = await listSeats();
  check('the admin listing carries the wait', seats[0].status === 'refresh-failed' && seats[0].refreshRetryInMs > 0, JSON.stringify(seats[0]));
  _resetCodexRefreshFailuresForTest();
  check('a seat nothing is remembered against has no wait', codexSeatStatus('fleet').refreshRetryInMs === 0);
}

// The stored token of `seat` is a day from its expiry. Before, the next request
// took that for "the credentials are fresh again", forgot the failure and logged
// a recovery, and the forced refresh that followed asked the token endpoint
// again: one call per request, with a `recovered` / `failed` pair in the log.
header('an unexpired token is not a recovery');
{
  const logged = [];
  const realLog = console.log;
  const realError = console.error;
  console.log = (...a) => { logged.push(a.join(' ')); };
  console.error = (...a) => { logged.push(a.join(' ')); };
  const thrown = [];
  const before = tokenPosts;
  try {
    await forceRefreshCodexAccount(seat).catch(() => {});
    for (let i = 0; i < 3; i++) {
      thrown.push(await getFreshCodexAccount(seat).then((c) => (c === seat ? 'returned' : 'other'), (e) => `threw ${e}`));
      await forceRefreshCodexAccount(seat).catch(() => {});
    }
  } finally {
    console.log = realLog;
    console.error = realError;
  }
  check('each request still gets the stored credentials (the backend decides)', thrown.join(',') === 'returned,returned,returned', thrown.join(','));
  check('the token endpoint was asked once for the four forced refreshes inside the wait', tokenPosts - before === 1, String(tokenPosts - before));
  check('the seat stayed refresh-failed throughout', codexSeatStatus('fleet').status === 'refresh-failed');
  check('one line for the outage, and no recovery line', logged.filter((l) => l.includes('token refresh failed')).length === 1 && !logged.some((l) => l.includes('recovered')), JSON.stringify(logged));
  _resetCodexRefreshFailuresForTest();
}

header('what does end a refresh failure');
{
  await forceRefreshCodexAccount(seat).catch(() => {});
  check('the same stored seat: still refresh-failed', codexSeatStatus('fleet', Date.now(), seat).status === 'refresh-failed');
  check('an older copy of the seat: still refresh-failed', codexSeatStatus('fleet', Date.now(), { expiresAt: seat.expiresAt - 60_000 }).status === 'refresh-failed');
  check('a seat stored with a later expiry (signed in again, or refreshed elsewhere): ok', codexSeatStatus('fleet', Date.now(), { expiresAt: seat.expiresAt + 60_000 }).status === 'ok');

  const signedIn = Date.now() - 60_000;
  await forceRefreshCodexAccount({ ...seat, grantedAt: signedIn }).catch(() => {});
  check('a later sign-in with the same expiry: ok', codexSeatStatus('fleet', Date.now(), { expiresAt: seat.expiresAt, grantedAt: signedIn + 1 }).status === 'ok');

  await forceRefreshCodexAccount(seat).catch(() => {});
  const newer = { ...seat, accessToken: 'at-newer-must-not-leak', expiresAt: seat.expiresAt + 60_000 };
  const got = await getFreshCodexAccount(newer).catch((e) => e);
  check('a request that finds newer credentials on disk uses them, inside the wait', got === newer && codexSeatStatus('fleet').status === 'ok', String(got));

  await forceRefreshCodexAccount(seat).catch(() => {});
  const at = getCodexRefreshFailure('fleet').at;
  noteCodexSeatServed('fleet', { expiresAt: seat.expiresAt, at: at - 1 });
  check('the failed credentials, accepted on a request sent before the failure: still refresh-failed', codexSeatStatus('fleet').status === 'refresh-failed');
  noteCodexSeatServed('fleet', { expiresAt: seat.expiresAt, at });
  check('sent in the same millisecond as the failure: still refresh-failed (it may have gone out first)', codexSeatStatus('fleet').status === 'refresh-failed');
  noteCodexSeatServed('fleet', { expiresAt: seat.expiresAt, at: at + 1 });
  check('the failed credentials, accepted on a request sent after it: ok', codexSeatStatus('fleet').status === 'ok' && getCodexRefreshFailure('fleet') === null);
  noteCodexSeatServed('fleet', { expiresAt: seat.expiresAt, at: Date.now() });
  check('a served seat with nothing remembered stays ok', codexSeatStatus('fleet').status === 'ok');
}

// A new sign-in under the same alias, and a refresh on it refused, while a
// request made with the older login is still out. The older login's token can
// expire later than the new one's; neither its expiry nor its answer is news
// about the new login.
header('an older login does not end a newer login\'s failure');
{
  const now = Date.now();
  const oldLogin = { alias: 'fleet2', accessToken: 'at-old-must-not-leak', refreshToken: 'rt-old-must-not-leak', expiresAt: now + 24 * 3600_000, grantedAt: now - 2 * 3600_000 };
  const newLogin = { alias: 'fleet2', accessToken: 'at-new-must-not-leak', refreshToken: 'rt-new-must-not-leak', expiresAt: now + 3600_000, grantedAt: now - 60_000 };
  await saveCodexAccount(newLogin);

  await forceRefreshCodexAccount(newLogin).catch(() => {});
  check('a snapshot of the older login, later expiry and all: still refresh-failed', codexSeatStatus('fleet2', Date.now(), oldLogin).status === 'refresh-failed');
  check('a request holding it leaves the failure in place', (await getFreshCodexAccount(oldLogin)) === oldLogin && getCodexRefreshFailure('fleet2') !== null);
  noteCodexSeatServed('fleet2', { expiresAt: oldLogin.expiresAt, grantedAt: oldLogin.grantedAt, at: Date.now() });
  check('the older login accepted after the failure: still refresh-failed', codexSeatStatus('fleet2').status === 'refresh-failed');
  _resetCodexRefreshFailuresForTest();

  // The same, through the forwarder: the request goes out with the older login,
  // the refresh on the newer one is refused while it waits, then it is served.
  let outcome = null;
  const delayedOk = async () => {
    await forceRefreshCodexAccount(newLogin).catch(() => {});
    const sse = 'data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n';
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const res = fakeRes();
  const served = await forwardResponsesToCodex(res, { model: 'gpt-5.6-sol', stream: true, input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }] },
    oldLogin, '*', {}, 5000, false, delayedOk,
    (o) => { outcome = o; if (o.status >= 200 && o.status < 300 && o.sentWith) noteCodexSeatServed(o.alias, o.sentWith); });
  check('the delayed request was served', served === true && res.statusCode === 200, String(res.statusCode));
  check('its outcome names the login it went out with', outcome?.sentWith?.grantedAt === oldLogin.grantedAt && outcome?.sentWith?.expiresAt === oldLogin.expiresAt, JSON.stringify(outcome?.sentWith));
  check('and its answer did not end the newer login\'s failure', codexSeatStatus('fleet2').status === 'refresh-failed' && getCodexRefreshFailure('fleet2') !== null);
  _resetCodexRefreshFailuresForTest();
}

header('formatLiveCodexListing — one line of state per seat, the clock on the next');
{
  const lines = formatLiveCodexListing([
    { alias: 'a', expiresInMs: 90 * 60_000, requestCount: 3, status: 'ok', cooldownRemainingMs: 0, lastRefreshError: null },
    { alias: 'b', expiresInMs: 0, requestCount: 1, status: 'cooling', cooldownRemainingMs: 12_400, lastRefreshError: null },
    { alias: 'c', expiresInMs: 5 * 60_000, requestCount: 0, status: 'refresh-failed', cooldownRemainingMs: 0, lastRefreshError: { at: 1, status: 400, message: 'invalid_grant' } },
  ], 3456).join('\n');
  check('names the proxy it read from', lines.includes('http://127.0.0.1:3456/codex'));
  check('ok seat', /a\s+ok\n\s+token expires in 90m, 3 requests served/.test(lines), lines);
  check('cooling seat shows the countdown and why', /b\s+cooling 13s — the backend declined it/.test(lines) && lines.includes('expired, 1 request served'), lines);
  check('refresh-failed seat shows the endpoint answer and the remedy', lines.includes('c') && lines.includes('refresh-failed (400: invalid_grant) — sign it in again: dario codex add c --force-reauth'), lines);
  const empty = formatLiveCodexListing([], 1).join('\n');
  const waiting = formatLiveCodexListing([{ alias: 'c', expiresInMs: 5 * 60_000, requestCount: 0, status: 'refresh-failed', cooldownRemainingMs: 0, lastRefreshError: { at: 1, status: 401, message: 'session ended' }, refreshRetryInMs: 41_200 }], 3456).join('\n');
  check('a refresh-failed seat inside its wait says when the next try is', waiting.includes('refresh-failed (401: session ended, next try in 42s)'), waiting);
  const due = formatLiveCodexListing([{ alias: 'c', expiresInMs: 5 * 60_000, requestCount: 0, status: 'refresh-failed', cooldownRemainingMs: 0, lastRefreshError: { at: 1, status: 401, message: 'session ended' }, refreshRetryInMs: 0 }], 3456).join('\n');
  check('past its wait it says it may try again', due.includes('refresh-failed (401: session ended, may try again now)'), due);
  check('empty pool says so', empty.includes('No Codex accounts.'));
}

tokenServer.close();
_resetCodexPoolForTest?.();
await rm(tmpHome, { recursive: true, force: true }).catch(() => {});
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
