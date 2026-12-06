#!/usr/bin/env node
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync, execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

const sandbox = await mkdtemp(join(tmpdir(), 'dario-codex-reset-credits-'));
process.env.HOME = sandbox;
process.env.USERPROFILE = sandbox;
delete process.env.DARIO_CODEX_ACCOUNT;
delete process.env.DARIO_CODEX_USAGE_URL;
delete process.env.DARIO_CODEX_RESET_CREDITS_URL;
const STUB_PORT = await freePort();
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${STUB_PORT}/backend-api/codex`;
process.env.DARIO_CODEX_TOKEN_URL = `http://127.0.0.1:${STUB_PORT}/oauth/token`;
const accountsDir = join(sandbox, '.dario', 'codex-accounts');
await mkdir(accountsDir, { recursive: true });

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);

const usage = await import('../dist/codex-usage.js');
const accounts = await import('../dist/codex-accounts.js');
const backend = await import('../dist/codex-backend.js');
const { handleAdminRequest } = await import('../dist/admin-api.js');

const jwt = (alias) => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ sub: alias })).toString('base64url')}.sig`;
const idOf = (acct) => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: acct } })).toString('base64url')}.sig`;
async function seat(alias, expiresAt = Date.now() + 3_600_000) {
  // Every seat's id token names its ChatGPT account, as a real login's does; a reset is used on none without one.
  await writeFile(join(accountsDir, `${alias}.json`), JSON.stringify({ alias, accessToken: jwt(alias), refreshToken: `rt-${alias}`, expiresAt, idToken: idOf(`acct-${alias}`) }));
}
await seat('alpha');
await seat('bravo');
await seat('stale', Date.now() - 60_000);

const state = {
  weekly: 51,
  limitReached: false,
  usable: 0,
  held: 1,
  withCounts: true,
  usageStatus: 200,
  credits: [],
  consume: 'ok',
  // Faults for the hardening cases.
  usageRaw: null,          // a raw usage body (string) in place of the JSON reading
  usageResetPast: false,   // the weekly window's reset time has already passed
  noWindows: false,        // a usage reading with the limit flag and no window
  listRaw: null,           // a raw reset-list body in place of the list
  failUsageAfterConsume: false,
  consumed: false,
  consumeDelayMs: 0,
  usageDelayMs: 0,
  usageRawJson: null,     // a JSON usage body in place of the reading
  listAfterRaw: null,     // the reset list's answer once a consume has been posted
  posted: false,
  consumeStatus: 0,       // an HTTP status for the consume, with nothing committed (5xx tests)
  expireOnConsume: false, // the consume is refused and the credit then lists as expired
  usageLags: false,       // a used reset leaves usage at 100% (the list moves first)
  resetAtSec: Math.floor(Date.now() / 1000) + 86400,
  usageSeq: null,         // usage bodies answered one per read, ahead of everything else
  gates: {},              // usage | list | consume: the next such request waits here until the test opens it
  usageDelayBody: null,   // the body the delayed usage answer gives
  usageDelayRoom: false,  // the delayed usage answer shows room (40%)
  listDelayMs: 0,         // the next reset list answers this late
};
const hits = [];
/** A gate: `reached` resolves when the stub holds a request at it, `open()` lets that request go on. */
const makeGate = () => { let arrive, open; const reached = new Promise((r) => { arrive = r; }); const opened = new Promise((r) => { open = r; }); return { reached, opened, arrive, open }; };
const stub = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    hits.push({ url: req.url, method: req.method, body, auth: req.headers['authorization'] || '', ctype: req.headers['content-type'] || null });
    const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    // Matched on the path: a reset endpoint override may carry a query or a trailing slash.
    const path = req.url.split('?')[0].replace(/\/+$/, '');
    const kind = path === '/backend-api/wham/usage' ? 'usage' : path === '/backend-api/wham/rate-limit-reset-credits' ? 'list' : path === '/backend-api/wham/rate-limit-reset-credits/consume' ? 'consume' : null;
    if (kind && state.gates[kind]) { const g = state.gates[kind]; state.gates[kind] = null; if (kind === 'consume') state.posted = true; g.arrive(); await g.opened; }
    // A token refresh that answers without an id token (it is optional on a refresh).
    if (path === '/oauth/token' && req.method === 'POST') { json(200, { access_token: jwt('alpha-refreshed'), refresh_token: 'rt-alpha-refreshed', expires_in: 3600 }); return; }
    if (path === '/backend-api/wham/usage' && req.method === 'GET') {
      if (state.usageSeq && state.usageSeq.length) { json(200, state.usageSeq.shift()); return; }
      if (state.usageStatus !== 200 || (state.failUsageAfterConsume && state.consumed)) { json(state.usageStatus !== 200 ? state.usageStatus : 500, { error: 'nope' }); return; }
      if (state.usageRaw !== null) { res.writeHead(200, { 'content-type': 'text/html' }); res.end(state.usageRaw); return; }
      if (state.usageRawJson !== null) { json(200, state.usageRawJson); return; }
      if (state.usageDelayMs) { const d = state.usageDelayMs; state.usageDelayMs = 0; setTimeout(() => { const o = state.usageDelayBody ?? { rate_limit: { limit_reached: false, primary_window: { used_percent: state.usageDelayRoom ? 40 : 100, limit_window_seconds: 604800, reset_at: state.resetAtSec } } }; json(200, o); }, d); return; }
      const resetAt = state.usageResetPast ? Math.floor(Date.now() / 1000) - 60 : state.resetAtSec;
      const out = state.noWindows
        ? { rate_limit: { limit_reached: state.limitReached } }
        : { rate_limit: { limit_reached: state.limitReached, primary_window: { used_percent: state.weekly, limit_window_seconds: 604800, reset_at: resetAt } } };
      if (state.withCounts) out.rate_limit_reset_credits = { available_count: state.held, applicable_available_count: state.usable };
      json(200, out);
      return;
    }
    if (path === '/backend-api/wham/rate-limit-reset-credits' && req.method === 'GET') {
      if (state.listRaw !== null) { json(200, state.listRaw); return; }
      if (state.posted && state.listAfterRaw !== null) { json(200, state.listAfterRaw); return; }
      if (state.listDelayMs) { const d = state.listDelayMs; state.listDelayMs = 0; setTimeout(() => json(200, { credits: state.credits, available_count: state.credits.length }), d); return; }
      json(200, { credits: state.credits, available_count: state.credits.length });
      return;
    }
    if (path === '/backend-api/wham/rate-limit-reset-credits/consume' && req.method === 'POST') {
      state.posted = true;
      if (state.consumeStatus) { json(state.consumeStatus, { detail: 'gateway' }); return; }
      if (state.expireOnConsume) { state.credits = state.credits.map((c) => ({ ...c, status: 'expired' })); json(400, { detail: 'credit expired' }); return; }
      if (state.consume === 'drop') { req.socket.destroy(); return; }
      if (state.consume === 'refuse') { json(400, { detail: 'credit already redeemed' }); return; }
      if (state.consume === 'refuse-drop') { res.writeHead(400, { 'content-type': 'application/json' }); res.write('{"detail":'); setTimeout(() => req.socket.destroy(), 20); return; }
      if (state.consume === 'ack-missing') { json(200, { detail: 'accepted' }); return; }
      // A used credit stays in the list as redeemed, the way the account's own list reports it.
      const commit = () => {
        const id = JSON.parse(body).credit_id;
        state.credits = state.credits.map((c) => (c.id === id ? { ...c, status: 'redeemed' } : c));
        state.held = state.credits.filter((c) => c.status === 'available').length; state.usable = 0; state.consumed = true;
        if (!state.usageLags) { state.weekly = 1; state.limitReached = false; }
      };
      if (state.consume === 'drop-body') { commit(); res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"status":'); setTimeout(() => req.socket.destroy(), 20); return; }
      if (state.consumeDelayMs) { setTimeout(() => { commit(); json(200, { status: 'redeemed', windows_reset: 1 }); }, state.consumeDelayMs); return; }
      commit();
      json(200, { status: 'redeemed', windows_reset: 1 });
      return;
    }
    res.writeHead(404).end();
  });
});
await new Promise((r) => stub.listen(STUB_PORT, '127.0.0.1', r));

const TOKEN = 'reset-credit-admin-token';
function mockReq(method, url, headers = { authorization: `Bearer ${TOKEN}` }) {
  const r = new EventEmitter();
  r.method = method; r.url = url; r.headers = headers; r.destroy = () => {};
  r.socket = { remoteAddress: '127.0.0.1' };
  setImmediate(() => r.emit('end'));
  return r;
}
function mockRes() {
  return {
    statusCode: 0, body: '',
    writeHead(s) { this.statusCode = s; return this; },
    end(b) { this.body = b || ''; return this; },
  };
}
const audit = [];
const deps = { adminTokenBuf: Buffer.from(TOKEN), audit: (e) => audit.push(e) };
async function admin(method, path, headers) {
  const res = mockRes();
  const owned = await handleAdminRequest(mockReq(method, path, headers), res, path, deps);
  return { owned, status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
const upstreamCalls = (suffix) => hits.filter((h) => h.url.endsWith(suffix));

// ---------------------------------------------------------------------------
header('parse: rate_limit_reset_credits off a /wham/usage body');
// ---------------------------------------------------------------------------
{
  const NOW = Date.parse('2026-11-29T10:00:00Z');
  const read = usage.parseCodexResetCredits({ rate_limit_reset_credits: { available_count: 2, applicable_available_count: '1' } }, NOW);
  check('both counts read, numeric strings too', read?.availableCount === 2 && read.applicableAvailableCount === 1 && read.observedAt === NOW, JSON.stringify(read));
  check('a body without the field reads as null', usage.parseCodexResetCredits({ rate_limit: {} }) === null);
  check('a field with no count reads as null', usage.parseCodexResetCredits({ rate_limit_reset_credits: { available_count: null } }) === null);
  check('one count alone is kept', usage.parseCodexResetCredits({ rate_limit_reset_credits: { available_count: 3 } })?.applicableAvailableCount === null);
}

// ---------------------------------------------------------------------------
header('seed: counts land in the account view and survive header readings');
// ---------------------------------------------------------------------------
{
  usage._resetCodexUsageForTest();
  const all = await accounts.loadAllCodexAccounts();
  const alpha = all.find((a) => a.alias === 'alpha');
  check('no counts before the endpoint is read', usage.codexUsageView('alpha') === null);
  state.held = 1; state.usable = 0; state.withCounts = true;
  await backend.seedCodexUsage(alpha);
  const view = usage.codexUsageView('alpha');
  check('the view carries held and usable counts', view?.resetCredits?.availableCount === 1 && view.resetCredits.applicableAvailableCount === 0, JSON.stringify(view?.resetCredits));
  usage.noteCodexUsageHeaders('alpha', { get: (k) => ({ 'x-codex-primary-used-percent': '60', 'x-codex-primary-window-minutes': '10080' })[k] ?? null });
  const after = usage.codexUsageView('alpha');
  check('an answer\'s headers replace the windows but keep the counts', after.source === 'headers' && after.windows[0].usedPercent === 60 && after.resetCredits?.availableCount === 1, JSON.stringify(after));
  state.withCounts = false;
  await backend.seedCodexUsage(alpha);
  check('a read that no longer reports counts forgets them', usage.codexUsageView('alpha').resetCredits === null);
  state.withCounts = true;

  usage._resetCodexUsageForTest();
  usage.recordCodexUsage('alpha', { primary: { usedPercent: 1, windowMinutes: 10080, resetAt: null }, secondary: null, limitReached: null, observedAt: Date.now(), source: 'headers' });
  usage.recordCodexResetCredits('bravo', { availableCount: 1, applicableAvailableCount: 0, observedAt: Date.now() - 31 * 60_000 });
  usage.recordCodexUsage('bravo', { primary: { usedPercent: 1, windowMinutes: 10080, resetAt: null }, secondary: null, limitReached: null, observedAt: Date.now(), source: 'headers' });
  const read = await backend.seedStaleCodexUsage(all.filter((a) => a.alias !== 'stale'), 30 * 60_000);
  check('serving seats without fresh counts are read: none yet, and older than the poll', read.sort().join(',') === 'alpha,bravo', read.join(','));
  check('the poll is a read: it never lists or consumes a reset', upstreamCalls('/rate-limit-reset-credits').length === 0 && upstreamCalls('/consume').length === 0);
}

// ---------------------------------------------------------------------------
header('POST /admin/codex/accounts/<alias>/reset-credit');
// ---------------------------------------------------------------------------
{
  usage._resetCodexUsageForTest();
  state.held = 1; state.usable = 1; state.weekly = 51; state.limitReached = false;
  state.credits = [{ id: 'RateLimitResetCredit_one', status: 'available', is_supported_by_plan: true, granted_at: '2026-11-20T00:00:00Z', expires_at: '2026-12-20T00:00:00Z' }];
  hits.length = 0;
  const notNow = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('refused with 409 below the limit, even when OpenAI counts a reset as usable', notNow.owned && notNow.status === 409, JSON.stringify(notNow));
  check('a refusal never lists or consumes', upstreamCalls('/rate-limit-reset-credits').length === 0 && upstreamCalls('/consume').length === 0);
  check('the refusal answers with the seat\'s usage and counts as just read', notNow.body.usage?.resetCredits?.availableCount === 1 && notNow.body.usage.resetCredits.applicableAvailableCount === 1 && notNow.body.usage.windows[0].usedPercent === 51, JSON.stringify(notNow.body.usage));

  state.weekly = 60; state.limitReached = true; state.usable = 0;
  hits.length = 0;
  const flagged = await admin('POST', '/admin/codex/accounts/bravo/reset-credit');
  check('limit_reached alone allows the reset, whatever the usable count', flagged.status === 200 && upstreamCalls('/consume').length === 1, JSON.stringify(flagged.body));
  state.credits = [{ id: 'RateLimitResetCredit_one', status: 'available', is_supported_by_plan: true, granted_at: '2026-11-20T00:00:00Z', expires_at: '2026-12-20T00:00:00Z' }];
  state.held = 1;

  state.usable = 0; state.weekly = 100; state.limitReached = false;
  state.credits = [{ id: 'RateLimitResetCredit_unsupported', status: 'available', is_supported_by_plan: false }, ...state.credits];
  accounts.noteCodexDecline('alpha', 10 * 60_000);
  check('alpha is cooling before the reset', accounts.codexCooldownRemainingMs('alpha') > 0);
  hits.length = 0;
  const used = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('200 with the credit it used', used.status === 200 && used.body.ok === true && used.body.creditId === 'RateLimitResetCredit_one' && used.body.expiresAt === '2026-12-20T00:00:00Z', JSON.stringify(used.body));
  const consume = upstreamCalls('/consume');
  const sent = consume[0] ? JSON.parse(consume[0].body) : {};
  check('one consume call, a POST with the seat\'s bearer and a JSON body', consume.length === 1 && consume[0].method === 'POST' && consume[0].auth === `Bearer ${jwt('alpha')}` && consume[0].ctype === 'application/json', JSON.stringify(consume[0]));
  check('it names the first supported available credit and a fresh redeem_request_id', sent.credit_id === 'RateLimitResetCredit_one' && /^[0-9a-f-]{36}$/.test(sent.redeem_request_id) && sent.redeem_request_id === used.body.redeemRequestId, JSON.stringify(sent));
  check('usage is re-read after the consume: the week back to 1%, the unsupported credit still held', used.body.usage?.resetCredits?.availableCount === 1 && used.body.usage.windows[0].usedPercent === 1, JSON.stringify(used.body.usage));
  check('the seat\'s cooldown is cleared', accounts.codexCooldownRemainingMs('alpha') === 0);
  check('the use is audited', audit.some((e) => e.action === 'reset_credit_consume' && e.ok && e.alias === 'alpha' && e.engine === 'codex' && e.detail === 'RateLimitResetCredit_one'));

  state.weekly = 100;
  state.credits = [];
  hits.length = 0;
  backend._resetCodexResetStateForTest();
  const none = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('409 at the limit when the seat lists no available credit', none.status === 409 && upstreamCalls('/consume').length === 0, JSON.stringify(none));

  state.credits = [{ id: 'RateLimitResetCredit_two', status: 'available' }];
  state.consume = 'refuse';
  const refused = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('502 with the credit and ChatGPT\'s answer when the consume is refused', refused.status === 502 && refused.body.creditId === 'RateLimitResetCredit_two' && refused.body.upstream.includes('already redeemed'), JSON.stringify(refused.body));

  state.consume = 'drop';
  state.weekly = 100;
  const unknown = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a consume lost in transit is 502 "outcome unknown" with its redeem_request_id', unknown.status === 502 && /outcome unknown/.test(unknown.body.error) && unknown.body.creditId === 'RateLimitResetCredit_two' && /^[0-9a-f-]{36}$/.test(unknown.body.redeemRequestId), JSON.stringify(unknown.body));
  state.consume = 'ok';
  state.weekly = 100;

  state.usageStatus = 500;
  hits.length = 0;
  const unread = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('502 when usage cannot be read, and nothing is consumed', unread.status === 502 && upstreamCalls('/consume').length === 0, JSON.stringify(unread));
  state.usageStatus = 200;
}

// ---------------------------------------------------------------------------
header('reset-credit hardening: one reset per limit, an acknowledged use, honest reads');
// ---------------------------------------------------------------------------
{
  const credit = (id) => ({ id, status: 'available', is_supported_by_plan: true, expires_at: '2026-12-20T00:00:00Z' });
  const reset = () => {
    usage._resetCodexUsageForTest();
    backend._resetCodexResetStateForTest();
    Object.assign(state, { weekly: 100, limitReached: false, usable: 2, held: 2, withCounts: true, usageStatus: 200, consume: 'ok', usageRaw: null, usageResetPast: false, noWindows: false, listRaw: null, failUsageAfterConsume: false, consumed: false, consumeDelayMs: 0, usageDelayMs: 0, usageRawJson: null, listAfterRaw: null, posted: false, consumeStatus: 0, expireOnConsume: false, usageLags: false });
    state.credits = [credit('RateLimitResetCredit_a'), credit('RateLimitResetCredit_b')];
    state.usageSeq = null; state.usageDelayRoom = false; state.listDelayMs = 0; state.gates = {}; state.usageDelayBody = null;
    hits.length = 0;
  };

  reset();
  state.consumeDelayMs = 50;
  const [one, two] = await Promise.all([admin('POST', '/admin/codex/accounts/alpha/reset-credit'), admin('POST', '/admin/codex/accounts/alpha/reset-credit')]);
  const statuses = [one.status, two.status].sort().join(',');
  check('two overlapping calls for one seat spend one reset: one 200, one 409', statuses === '200,409' && upstreamCalls('/consume').length === 1, `${statuses} consumes=${upstreamCalls('/consume').length}`);
  check('...the second saw the seat come off its limit', [one, two].some((r) => r.status === 409 && /off its limit|not at its limit/.test(r.body.error)), JSON.stringify([one.body.error, two.body.error]));

  reset();
  state.consume = 'ack-missing';
  accounts.noteCodexDecline('alpha', 10 * 60_000);
  const unacked = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a 2xx the list does not bear out is outcome unknown, with its ids', unacked.status === 502 && unacked.body.outcome === 'unknown' && /lists the reset as available/.test(unacked.body.error) && unacked.body.creditId === 'RateLimitResetCredit_a' && /^[0-9a-f-]{36}$/.test(unacked.body.redeemRequestId), JSON.stringify(unacked.body));
  check('...the seat stays cooling', accounts.codexCooldownRemainingMs('alpha') > 0);
  check('...and its cached usage is forgotten, not shown as current', unacked.body.usage === null, JSON.stringify(unacked.body.usage));
  accounts.clearCodexDecline?.('alpha');

  reset();
  state.consume = 'drop-body';
  const lostBody = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a committed consume whose answer is lost is confirmed by the list: 200', lostBody.status === 200 && lostBody.body.ok === true && lostBody.body.creditId === 'RateLimitResetCredit_a', JSON.stringify(lostBody.body));

  reset();
  state.failUsageAfterConsume = true;
  const stale = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a reset used, then usage that cannot be read: 200 with usageFresh false', stale.status === 200 && stale.body.usageFresh === false, JSON.stringify(stale.body));
  check('...and no pre-reset 100% reading is shown', stale.body.usage === null && usage.codexHeadroom('alpha') === null, JSON.stringify(stale.body.usage));

  reset();
  state.noWindows = true; state.limitReached = true;
  const flagOnly = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('the limit flag with no window is at the limit', flagOnly.status === 200 && upstreamCalls('/consume').length === 1, JSON.stringify(flagOnly.body));

  reset();
  state.usageResetPast = true;
  const rolled = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a 100% window whose reset time has passed is not at the limit: 409, nothing listed or used', rolled.status === 409 && upstreamCalls('/rate-limit-reset-credits').length === 0 && upstreamCalls('/consume').length === 0, JSON.stringify(rolled.body));
  check('backend agrees with the headroom rule', backend.codexUsageAtLimit({ rate_limit: { limit_reached: true, primary_window: { used_percent: 100, reset_at: Math.floor(Date.now() / 1000) - 5 } } }) === false
    && backend.codexUsageAtLimit({ rate_limit: { limit_reached: true } }) === true
    && backend.codexUsageAtLimit({ nope: 1 }) === null);

  reset();
  state.usageRaw = '<html>sign in</html>';
  const html = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a usage answer that is not JSON is 502, not a 400 or 409', html.status === 502 && html.body.outcome === 'not_spent' && upstreamCalls('/consume').length === 0, JSON.stringify(html.body));

  reset();
  state.listRaw = { error: { message: 'forbidden' } };
  const badList = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a reset list that is not a list is 502, not "no available reset"', badList.status === 502 && /not a list of resets/.test(badList.body.error) && upstreamCalls('/consume').length === 0, JSON.stringify(badList.body));

  // Counts belong to the login they were read with.
  reset();
  usage.recordCodexResetCredits('alpha', { availableCount: 3, applicableAvailableCount: 1, observedAt: Date.now() }, 'acct-old@1');
  usage.recordCodexUsage('alpha', { primary: { usedPercent: 10, windowMinutes: 10080, resetAt: Date.now() + 86400000 }, secondary: null, limitReached: null, observedAt: Date.now(), source: 'headers' });
  check('a seat re-added under the alias does not show the old account\'s counts', usage.codexUsageView('alpha', Date.now(), 'acct-new@2').resetCredits === null
    && usage.codexUsageView('alpha', Date.now(), 'acct-old@1').resetCredits?.availableCount === 3);
  check('the grant key names the login: alias and grant time without an id token', backend.codexGrantKey({ alias: 'alpha', grantedAt: 5 }) === 'alias:alpha@5');

  reset();
  hits.length = 0;
  // The proxy routes on the path and leaves the query on req.url.
  const refreshRes = mockRes();
  await handleAdminRequest(mockReq('GET', '/admin/codex/accounts?refresh=1'), refreshRes, '/admin/codex/accounts', deps);
  const refreshed = { status: refreshRes.statusCode, body: refreshRes.body ? JSON.parse(refreshRes.body) : null };
  const rf = refreshed.body?.refresh ?? {};
  check('GET /admin/codex/accounts?refresh=1 reads every eligible seat, says so per seat, and uses nothing',
    refreshed.status === 200 && rf.alpha === 'read' && rf.bravo === 'read' && /^skipped/.test(rf.stale ?? '') && upstreamCalls('/wham/usage').length === 2 && upstreamCalls('/consume').length === 0, JSON.stringify({ rf, usage: upstreamCalls('/wham/usage').length }));
  hits.length = 0;
  const cached = await admin('GET', '/admin/codex/accounts');
  check('without it the route reads only what is cached', cached.status === 200 && hits.length === 0);

  const urlOf = (env) => {
    const e = { ...process.env, ...env };
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete e[k];
    return execFileSync(process.execPath, ['--input-type=module', '-e', "const b = await import(process.argv[1]); console.log(b.CODEX_RESET_CREDITS_URL);", new URL('../dist/codex-backend.js', import.meta.url).href], { env: e, encoding: 'utf8' }).trim();
  };
  const out = urlOf({ DARIO_CODEX_USAGE_URL: 'http://127.0.0.1:1/custom/usage-here?x=1', DARIO_CODEX_RESET_CREDITS_URL: undefined });
  check('the reset endpoint does not follow a usage URL override', out === `http://127.0.0.1:${STUB_PORT}/backend-api/wham/rate-limit-reset-credits`, out);
  check('...and has its own override', urlOf({ DARIO_CODEX_RESET_CREDITS_URL: 'http://127.0.0.1:2/resets' }) === 'http://127.0.0.1:2/resets');

  // #1: the reset list moves before usage does. The first reset is confirmed; usage still reports the
  // same limit, so a second call spends nothing.
  reset();
  state.usageLags = true;
  const firstUse = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  const secondUse = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a reset used, usage not caught up: the next call is 409 and spends nothing', firstUse.status === 200 && secondUse.status === 409 && /already used on this limit/.test(secondUse.body.error) && /until usage shows/.test(secondUse.body.error) && upstreamCalls('/consume').length === 1, JSON.stringify([firstUse.status, secondUse.body.error, upstreamCalls('/consume').length]));

  // #2: only a redeemed status is a reset used.
  reset();
  state.expireOnConsume = true;
  const expired = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a refusal after which the credit lists as expired is unknown, not 200', expired.status === 502 && expired.body.outcome === 'unknown' && /expired/.test(expired.body.error), JSON.stringify(expired.body));
  reset();
  state.consume = 'ack-missing'; state.listAfterRaw = { credits: [{}] };
  const malformed = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a list of entries without id and status after the consume is unknown', malformed.status === 502 && malformed.body.outcome === 'unknown', JSON.stringify(malformed.body));
  reset();
  state.consumeStatus = 502;
  const gateway = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a 5xx with the credit still listed available is unknown, not not_spent', gateway.status === 502 && gateway.body.outcome === 'unknown' && gateway.body.redeemRequestId, JSON.stringify(gateway.body));
  const blocked = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('...and while that spend is unresolved on this limit, the next call spends nothing', blocked.status === 409 && /unresolved/.test(blocked.body.error), JSON.stringify(blocked.body));

  // #3: JSON that is not a reading is 502.
  reset();
  state.usageRawJson = { rate_limit: [] };
  const arr = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('{"rate_limit":[]} is not a usage reading: 502', arr.status === 502 && arr.body.outcome === 'not_spent', JSON.stringify(arr.body));

  // #4: a flag-only reading is a reading, and routing sees it.
  reset();
  state.usageRawJson = { rate_limit: { limit_reached: true } };
  hits.length = 0;
  await backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'r', expiresAt: Date.now() + 3_600_000 });
  check('a flag-only reading is kept, and routing reads no headroom from it', usage.codexHeadroom('alpha') === 0 && usage.codexUsageView('alpha')?.limitReached === 'limit_reached', JSON.stringify(usage.codexUsageView('alpha')));

  // #5: a read that started before the seat was forgotten is not recorded.
  reset();
  const lateGate = (state.gates.usage = makeGate());
  const late = backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'r', expiresAt: Date.now() + 3_600_000 });
  await lateGate.reached;
  usage.forgetCodexUsage('alpha');
  lateGate.open();
  const lateResult = await late;
  check('a read out while the seat is forgotten does not put its numbers back', lateResult === false && usage.codexUsageView('alpha') === null, JSON.stringify({ lateResult, view: usage.codexUsageView('alpha') }));

  // #6: a seat replaced while its call waits for the account's lock spends nothing.
  reset();
  const queuedGate = (state.gates.consume = makeGate());
  // Both calls are made with the login as it is now, in order, so the second queues on the account's lock
  // behind the first before the seat is replaced.
  const queuedLogin = (await accounts.loadAllCodexAccounts()).find((a) => a.alias === 'alpha');
  const p1 = backend.consumeCodexResetCredit(queuedLogin);
  const p2 = backend.consumeCodexResetCredit(queuedLogin);
  await queuedGate.reached;
  await writeFile(join(accountsDir, 'alpha.json'), JSON.stringify({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, grantedAt: 5 }));
  queuedGate.open();
  const [r1, r2] = await Promise.all([p1, p2]);
  check('a call queued behind another, whose seat was replaced meanwhile, is 409 and spends nothing', r1.ok === true && r2.ok === false && r2.status === 409 && /removed or replaced/.test(r2.error) && upstreamCalls('/consume').length === 1, JSON.stringify([r1.ok, r2.status, r2.error]));
  // The hold is the limit, by what stays the same while it lasts, for the whole account.
  await seat('alpha');
  const week = (pct, extra = {}) => ({ used_percent: pct, limit_window_seconds: 604800, reset_at: state.resetAtSec, ...extra });
  const reading = (rl) => ({ rate_limit: { limit_reached: false, ...rl } });
  reset();
  state.usageLags = true;
  const held1 = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  state.limitReached = true;
  const flagged2 = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a flag added to a held limit does not let a second reset through', held1.status === 200 && flagged2.status === 409 && /already used on this limit/.test(flagged2.body.error) && upstreamCalls('/consume').length === 1, JSON.stringify([held1.status, flagged2.body.error]));

  reset();
  state.usageLags = true;
  state.usageRawJson = reading({ primary_window: { used_percent: 100, limit_window_seconds: 604800, reset_after_seconds: 7000 } });
  const rel1 = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  state.usageRawJson = reading({ primary_window: { used_percent: 100, limit_window_seconds: 604800, reset_after_seconds: 6900 } });
  const rel2 = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a reset time worked out from reset_after_seconds does not make a held limit new', rel1.status === 200 && rel2.status === 409 && /already used on this limit/.test(rel2.body.error) && upstreamCalls('/consume').length === 1, JSON.stringify([rel1.status, rel2.body.error]));

  reset();
  for (const a of ['alpha', 'bravo']) await writeFile(join(accountsDir, `${a}.json`), JSON.stringify({ alias: a, accessToken: jwt(a), refreshToken: `rt-${a}`, expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-shared') }));
  state.usageLags = true;
  const viaAlpha = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  const viaBravo = await admin('POST', '/admin/codex/accounts/bravo/reset-credit');
  check('another login of the same ChatGPT account is held too', viaAlpha.status === 200 && viaBravo.status === 409 && /already used on this limit/.test(viaBravo.body.error) && upstreamCalls('/consume').length === 1, JSON.stringify([viaAlpha.status, viaBravo.body.error]));
  await seat('alpha');
  await seat('bravo');

  reset();
  state.usageLags = true;
  const before = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  await new Promise((r) => setTimeout(r, 5));
  state.weekly = 40;
  await backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') });
  state.weekly = 100;
  const after = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a reading with room after the spend releases the hold: the limit reached again takes the next reset', before.status === 200 && after.status === 200 && upstreamCalls('/consume').length === 2, JSON.stringify([before.status, after.status, after.body.error]));

  reset();
  state.usageSeq = [reading({ primary_window: week(100) }), reading({ primary_window: week(100), secondary_window: { used_percent: 100, limit_window_seconds: 18000, reset_at: state.resetAtSec - 3600 } })];
  const moved = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a limit that changes between the two reads is 409 and spends nothing', moved.status === 409 && /limit changed while this call ran/.test(moved.body.error) && upstreamCalls('/consume').length === 0, JSON.stringify(moved.body));

  reset();
  state.usageSeq = [reading({ primary_window: week(100) }), reading({ limit_reached: true, primary_window: week(100) })];
  const sameLimit = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('...but a flag added between them is the same limit: the reset is used', sameLimit.status === 200 && upstreamCalls('/consume').length === 1, JSON.stringify(sameLimit.body));

  // usage writes are fenced by the login and the generation.
  reset();
  const gen = usage.codexUsageGeneration('alpha');
  usage.forgetCodexUsage('alpha');
  usage.noteCodexUsageHeaders('alpha', { get: (k) => ({ 'x-codex-primary-used-percent': '100', 'x-codex-primary-window-minutes': '10080' })[k] ?? null }, Date.now(), gen);
  check('a model answer to a request sent before the seat was forgotten records nothing', usage.codexUsageView('alpha') === null, JSON.stringify(usage.codexUsageView('alpha')));

  reset();
  const replaceGate = (state.gates.consume = makeGate());
  const pending = admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  await replaceGate.reached;
  await writeFile(join(accountsDir, 'alpha.json'), JSON.stringify({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, grantedAt: 7 }));
  usage.forgetCodexUsage('alpha');
  usage.recordCodexUsage('alpha', { primary: { usedPercent: 40, windowMinutes: 10080, resetAt: Date.now() + 86_400_000 }, secondary: null, limitReached: null, observedAt: Date.now(), source: 'usage-endpoint' }, usage.codexUsageGeneration('alpha'), backend.codexGrantKey({ alias: 'alpha', grantedAt: 7 }));
  const usageReadsBefore = upstreamCalls('/wham/usage').length;
  replaceGate.open();
  const replacedMeanwhile = await pending;
  check('a reset confirmed after its seat was replaced leaves the new login\'s usage as it was, and answers with no stale reading of the old one', replacedMeanwhile.status === 200 && usage.codexUsageView('alpha')?.windows?.[0]?.usedPercent === 40 && replacedMeanwhile.body.usage === null && upstreamCalls('/wham/usage').length === usageReadsBefore,
    JSON.stringify({ status: replacedMeanwhile.status, view: usage.codexUsageView('alpha'), reads: upstreamCalls('/wham/usage').length - usageReadsBefore }));
  await seat('alpha');

  // The read-back's own login lookup: a seat replaced after the outcome is classified, before the read-back,
  // is not read with the old login.
  reset();
  let readsAtReplace = -1;
  backend._setCodexBeforeReadBackForTest(async () => {
    await writeFile(join(accountsDir, 'alpha.json'), JSON.stringify({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, grantedAt: 9 }));
    readsAtReplace = upstreamCalls('/wham/usage').length;
  });
  const replacedLate = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  backend._setCodexBeforeReadBackForTest(null);
  check('a seat replaced after the reset is classified, before the read-back, is not read with the old login', replacedLate.status === 200 && readsAtReplace >= 0 && upstreamCalls('/wham/usage').length === readsAtReplace && replacedLate.body.usageFresh === false,
    JSON.stringify({ status: replacedLate.status, readsAtReplace, reads: upstreamCalls('/wham/usage').length, usageFresh: replacedLate.body.usageFresh }));
  await seat('alpha');

  // usage fields are JSON numbers, and times a Date can hold.
  for (const [name, bad] of [['a used_percent of [100]', { used_percent: [100] }], ['a used_percent object', { used_percent: { toString: 1 } }], ['a reset_at no Date can hold', { reset_at: 1e300 }]]) {
    reset();
    state.usageRawJson = reading({ primary_window: week(100, bad) });
    const r = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
    check(`${name} is not a reading: 502, nothing used`, r.status === 502 && r.body.outcome === 'not_spent' && upstreamCalls('/consume').length === 0, JSON.stringify(r.body));
  }
  reset();
  state.usageSeq = [reading({ primary_window: week(100) }), reading({ primary_window: week(100) })];
  state.usageRawJson = reading({ primary_window: week(1, { reset_at: 1e300 }) });
  const badReadback = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a reading no Date can hold after a reset used: 200 with usageFresh false, not a 400', badReadback.status === 200 && badReadback.body.usageFresh === false, JSON.stringify(badReadback.body));

  // a list names each reset once, with an id and a status; the consume's status stands alone.
  reset();
  state.credits = [credit('RateLimitResetCredit_a'), { ...credit('RateLimitResetCredit_a'), status: 'redeemed' }];
  const dup = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a list that names one id twice is 502 and nothing is used', dup.status === 502 && /more than once/.test(dup.body.error) && upstreamCalls('/consume').length === 0, JSON.stringify(dup.body));
  reset();
  state.credits = [credit('')];
  const empty = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('an empty id is 502 and nothing is posted', empty.status === 502 && upstreamCalls('/consume').length === 0, JSON.stringify(empty.body));
  reset();
  state.consume = 'refuse-drop';
  const refusedDrop = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a 400 whose body breaks off, the reset still available: not_spent, with the status', refusedDrop.status === 502 && refusedDrop.body.outcome === 'not_spent' && /upstream HTTP 400/.test(refusedDrop.body.error), JSON.stringify(refusedDrop.body));

  // refresh statuses belong to the login that was read.
  reset();
  const refreshGate = (state.gates.usage = makeGate());
  const refreshing = (async () => { const res = mockRes(); await handleAdminRequest(mockReq('GET', '/admin/codex/accounts?refresh=1'), res, '/admin/codex/accounts', deps); return JSON.parse(res.body); })();
  await refreshGate.reached;
  await writeFile(join(accountsDir, 'alpha.json'), JSON.stringify({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, grantedAt: 9 }));
  await seat('charlie');
  refreshGate.open();
  const mid = await refreshing;
  check('a seat replaced or added while the reads are out is marked not read, and listed', /^not read/.test(mid.refresh?.alpha ?? '') && /^not read/.test(mid.refresh?.charlie ?? '') && mid.refresh?.bravo === 'read'
    && mid.accounts.some((a) => a.alias === 'charlie') && Object.keys(mid.refresh).sort().join(',') === mid.accounts.map((a) => a.alias).sort().join(','), JSON.stringify(mid.refresh));
  await rm(join(accountsDir, 'charlie.json'));
  await seat('alpha');

  // the consume endpoint is built on the configured list URL's path, its query kept.
  check('consume URL: /consume on the path, the query kept', backend.consumeUrlOf('https://gateway.example/resets?route=codex') === 'https://gateway.example/resets/consume?route=codex');
  check('...a trailing slash makes no double slash', backend.consumeUrlOf('https://gateway.example/resets/') === 'https://gateway.example/resets/consume');
  check('...and a setting that is no URL is none', backend.consumeUrlOf('not a url') === null);
  reset();
  const run = (args, env) => new Promise((resolve) => execFile(process.execPath, args, { env, encoding: 'utf8' }, (err, out) => resolve(err ? `ERR ${err.message}` : out.trim())));
  const viaOverride = await run(['--input-type=module', '-e',
    "const a = await import(process.argv[1]); const b = await import(process.argv[2]); const s = (await a.loadAllCodexAccounts()).find((x) => x.alias === 'alpha'); const o = await b.consumeCodexResetCredit(s); console.log(JSON.stringify({ ok: o.ok, error: o.error }));",
    new URL('../dist/codex-accounts.js', import.meta.url).href, new URL('../dist/codex-backend.js', import.meta.url).href],
    { ...process.env, DARIO_CODEX_RESET_CREDITS_URL: `http://127.0.0.1:${STUB_PORT}/backend-api/wham/rate-limit-reset-credits/?route=codex` });
  check('through an override with a query and a trailing slash, the list and the consume reach their paths, the query kept',
    /"ok":true/.test(viaOverride) && hits.some((h) => h.method === 'POST' && h.url === '/backend-api/wham/rate-limit-reset-credits/consume?route=codex')
      && hits.some((h) => h.method === 'GET' && h.url === '/backend-api/wham/rate-limit-reset-credits/?route=codex'), JSON.stringify({ viaOverride, hits: hits.map((h) => `${h.method} ${h.url}`) }));
  // a held limit is released only by a read begun after the spend that showed it with room.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  reset();
  state.usageLags = true; state.noWindows = true; state.limitReached = true;
  const flagHold = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  state.noWindows = false; state.weekly = 100;
  const windowAfterFlag = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a hold on a flag-only limit stands when the next reading shows a window at 100% instead', flagHold.status === 200 && windowAfterFlag.status === 409 && /already used on this limit/.test(windowAfterFlag.body.error) && upstreamCalls('/consume').length === 1, JSON.stringify([flagHold.status, windowAfterFlag.body.error]));
  reset();
  state.usageLags = true;
  const windowHold = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  state.noWindows = true; state.limitReached = true;
  const flagAfterWindow = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('...and so does a hold on a window when the next reading shows only the flag', windowHold.status === 200 && flagAfterWindow.status === 409 && /already used on this limit/.test(flagAfterWindow.body.error) && upstreamCalls('/consume').length === 1, JSON.stringify([windowHold.status, flagAfterWindow.body.error]));

  reset();
  for (const a of ['alpha', 'bravo']) await writeFile(join(accountsDir, `${a}.json`), JSON.stringify({ alias: a, accessToken: jwt(a), refreshToken: `rt-${a}`, expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-sibling') }));
  state.usageLags = true;
  const spentViaAlpha = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  await sleep(5);
  state.weekly = 40;
  const bravoSeat = (await accounts.loadAllCodexAccounts()).find((a) => a.alias === 'bravo');
  await backend.seedCodexUsage(bravoSeat);
  state.weekly = 100;
  const viaBravoAfterRoom = await admin('POST', '/admin/codex/accounts/bravo/reset-credit');
  check('room seen through another login of the account releases the hold: the limit reached again takes the next reset', spentViaAlpha.status === 200 && viaBravoAfterRoom.status === 200 && upstreamCalls('/consume').length === 2, JSON.stringify([spentViaAlpha.status, viaBravoAfterRoom.status, viaBravoAfterRoom.body.error]));
  await seat('alpha');
  await seat('bravo');

  reset();
  state.usageLags = true;
  const earlyGate = (state.gates.usage = makeGate());
  const early = backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') });
  await earlyGate.reached;
  const spentWhileOut = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  // The held read answers now, after the spend, with room.
  state.weekly = 40;
  earlyGate.open();
  await early;
  state.weekly = 100;
  const afterEarly = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('room shown by a read that began before the spend does not release it, though it ended after', spentWhileOut.status === 200 && afterEarly.status === 409 && /already used on this limit/.test(afterEarly.body.error) && upstreamCalls('/consume').length === 1, JSON.stringify([spentWhileOut.status, afterEarly.body.error]));

  // readings belong to the login that read them.
  reset();
  const listGate = (state.gates.list = makeGate());
  const duringList = admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  await listGate.reached;
  await writeFile(join(accountsDir, 'alpha.json'), JSON.stringify({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, grantedAt: 11 }));
  const newGrant = backend.codexGrantKey({ alias: 'alpha', grantedAt: 11 });
  usage.recordCodexUsage('alpha', { primary: { usedPercent: 40, windowMinutes: 10080, resetAt: Date.now() + 86_400_000 }, secondary: null, limitReached: null, observedAt: Date.now(), source: 'usage-endpoint' }, usage.codexUsageGeneration('alpha'), newGrant);
  listGate.open();
  const listReplaced = await duringList;
  check('a seat replaced while the reset list is read keeps its own usage: the old login\'s read is not its', listReplaced.status === 409 && /removed or replaced/.test(listReplaced.body.error)
    && usage.codexUsageView('alpha', Date.now(), newGrant)?.windows?.[0]?.usedPercent === 40 && usage.codexHeadroom('alpha', Date.now(), newGrant) === 0.6 && upstreamCalls('/consume').length === 0,
    JSON.stringify({ status: listReplaced.status, error: listReplaced.body.error, view: usage.codexUsageView('alpha', Date.now(), newGrant) }));
  await seat('alpha');

  // the counts in an answer are read as strictly as its windows, and a bad answer changes nothing.
  for (const [name, counts] of [['an available_count object', { available_count: { toString: 1 } }], ['an available_count of [2]', { available_count: [2] }], ['counts that are a list', [1, 2]]]) {
    reset();
    state.usageRawJson = { ...reading({ primary_window: week(100) }), rate_limit_reset_credits: counts };
    const r = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
    check(`${name} makes the answer no reading: 502, nothing used`, r.status === 502 && r.body.outcome === 'not_spent' && upstreamCalls('/consume').length === 0, JSON.stringify(r.body));
  }
  reset();
  state.weekly = 30; state.held = 3; state.usable = 1;
  const alphaSeat = { alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') };
  const firstRead = await backend.seedCodexUsage(alphaSeat);
  state.usageRawJson = { rate_limit: [] };
  const badRead = await backend.seedCodexUsage(alphaSeat);
  state.usageRawJson = { ...reading({ primary_window: week(30) }), rate_limit_reset_credits: { available_count: [9] } };
  const badCounts = await backend.seedCodexUsage(alphaSeat);
  const kept = usage.codexUsageView('alpha', Date.now(), backend.codexGrantKey(alphaSeat));
  check('a refresh whose answer is not a reading, or whose counts are not counts, keeps both the windows and the counts it had', firstRead === true && badRead === false && badCounts === false && kept?.windows?.[0]?.usedPercent === 30 && kept?.resetCredits?.availableCount === 3, JSON.stringify(kept));
  check('counts as strings of digits are still read', usage.readCodexResetCredits({ rate_limit_reset_credits: { available_count: ' 2 ' } }).credits?.availableCount === 2);
  // A reading that does not allow a reset is a 409, and leaves the hold as it was.
  for (const [name, notAtLimit] of [['a shorter window at 40%', reading({ primary_window: { used_percent: 40, limit_window_seconds: 18000, reset_at: state.resetAtSec - 3600 } })], ['the flag false with no window', { rate_limit: { limit_reached: false } }]]) {
    reset();
    state.usageLags = true;
    const spent = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
    state.usageRawJson = notAtLimit;
    const between = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
    state.usageRawJson = null;
    const weekBack = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
    check(`a held week survives ${name} in between: 200, 409, 409, one reset used`, spent.status === 200 && between.status === 409 && weekBack.status === 409 && /already used on this limit/.test(weekBack.body.error) && upstreamCalls('/consume').length === 1,
      JSON.stringify([spent.status, between.status, between.body.error, weekBack.status, weekBack.body.error]));
  }

  // Counts belong to the login that read them: an old login's late read leaves the new one's.
  reset();
  const lateOldGate = (state.gates.usage = makeGate());
  const oldLogin = { alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') };
  const lateOld = backend.seedCodexUsage(oldLogin);
  await lateOldGate.reached;
  const newLogin = { ...oldLogin, grantedAt: 13 };
  await writeFile(join(accountsDir, 'alpha.json'), JSON.stringify(newLogin));
  state.weekly = 20; state.held = 3; state.usable = 1;
  const newRead = await backend.seedCodexUsage(newLogin);
  // The old login's read answers last, with other numbers and no counts.
  state.weekly = 90; state.withCounts = false;
  lateOldGate.open();
  await lateOld;
  const newView = usage.codexUsageView('alpha', Date.now(), backend.codexGrantKey(newLogin));
  check('a replacement\'s counts and windows survive the old login\'s read that ends after them', newRead === true && newView?.resetCredits?.availableCount === 3 && newView?.windows?.[0]?.usedPercent === 20, JSON.stringify(newView));
  await seat('alpha');

  // A token refresh that returns no id token keeps the login's identity, and so its hold.
  reset();
  await writeFile(join(accountsDir, 'alpha.json'), JSON.stringify({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-refresh') }));
  state.usageLags = true;
  const beforeRefresh = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  const loaded = (await accounts.loadAllCodexAccounts()).find((a) => a.alias === 'alpha');
  const tokenRefreshed = await accounts.refreshCodexAccount(loaded);
  const afterRefresh = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a refresh with no id token keeps the one the login had', tokenRefreshed.idToken === loaded.idToken && tokenRefreshed.accessToken === jwt('alpha-refreshed') && backend.codexAccountKey(tokenRefreshed) === 'acct:acct-refresh', JSON.stringify({ id: tokenRefreshed.idToken === loaded.idToken, key: backend.codexAccountKey(tokenRefreshed) }));
  check('...so a limit held before it is still held after it: one reset used', beforeRefresh.status === 200 && afterRefresh.status === 409 && /already used on this limit/.test(afterRefresh.body.error) && upstreamCalls('/consume').length === 1, JSON.stringify([beforeRefresh.status, afterRefresh.status, afterRefresh.body.error]));
  await seat('alpha');

  // Every time a window carries is checked, and a count that is not finite is no count.
  reset();
  state.usageRawJson = reading({ primary_window: week(100), secondary_window: { reset_at: 1e300 } });
  const farTime = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a window with only a reset time no Date can hold makes the answer no reading: 502, nothing used', farTime.status === 502 && upstreamCalls('/consume').length === 0, JSON.stringify(farTime.body));
  check('a count string too long to be a finite number is not a count', usage.readCodexResetCredits({ rate_limit_reset_credits: { available_count: '9'.repeat(400) } }).ok === false);
  // A poll that starts and returns while the consume is pending is not evidence, though it shows room.
  reset();
  state.usageLags = true;
  const pendingGate = (state.gates.consume = makeGate());
  const pendingUse = admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  // The stub holds the consume until the poll has returned: the poll starts and ends while it is pending.
  await pendingGate.reached;
  check('...the consume is out when the poll starts', state.posted === true && state.consumed === false);
  state.weekly = 40;
  const midPoll = await backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') });
  state.weekly = 100;
  pendingGate.open();
  const usedWhilePolled = await pendingUse;
  const afterMidPoll = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('room from a poll that started and returned while the consume was pending does not release the hold', midPoll === true && usedWhilePolled.status === 200 && afterMidPoll.status === 409 && /already used on this limit/.test(afterMidPoll.body.error) && upstreamCalls('/consume').length === 1,
    JSON.stringify([midPoll, usedWhilePolled.status, afterMidPoll.status, afterMidPoll.body.error]));

  // A login whose token names no ChatGPT account uses no reset: a hold on it could not be shared.
  reset();
  await writeFile(join(accountsDir, 'alpha.json'), JSON.stringify({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000 }));
  const noAccount = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a login whose token names no ChatGPT account is 409, with nothing read or used', noAccount.status === 409 && /names no ChatGPT account/.test(noAccount.body.error) && upstreamCalls('/consume').length === 0 && upstreamCalls('/wham/usage').length === 0, JSON.stringify(noAccount.body));
  check('...the key is the account the id token names, and none without one', backend.codexAccountKey({ alias: 'alpha' }) === null && backend.codexAccountKey({ idToken: idOf('acct-x') }) === 'acct:acct-x');
  await seat('alpha');

  // A read the old login had out when that login was forgotten records nothing; the replacement's stands.
  reset();
  const forgetGate = (state.gates.usage = makeGate());
  const forgottenLogin = { alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') };
  const lateOldLogin = backend.seedCodexUsage(forgottenLogin);
  await forgetGate.reached;
  const forgottenGrant = backend.codexGrantKey(forgottenLogin);
  const nextGrant = backend.codexGrantKey({ ...forgottenLogin, grantedAt: 21 });
  usage.forgetCodexLogin('alpha', forgottenGrant);
  usage.recordCodexUsage('alpha', { primary: { usedPercent: 40, windowMinutes: 10080, resetAt: Date.now() + 86_400_000 }, secondary: null, limitReached: null, observedAt: Date.now(), source: 'usage-endpoint' }, usage.codexUsageGeneration('alpha', nextGrant), nextGrant);
  forgetGate.open();
  const lateOldResult = await lateOldLogin;
  check('a read the forgotten login had out does not put its reading back, and the replacement\'s stands', lateOldResult === false && usage.codexUsageFor('alpha', forgottenGrant) === null && usage.codexUsageFor('alpha', nextGrant)?.primary?.usedPercent === 40,
    JSON.stringify({ lateOldResult, old: usage.codexUsageFor('alpha', forgottenGrant), next: usage.codexUsageFor('alpha', nextGrant) }));
  // The limit that authorized the consume is checked against the clock once more, after the last await.
  reset();
  const soon = Math.floor(Date.now() / 1000) + 60;
  state.usageSeq = [reading({ primary_window: week(100, { reset_at: soon }) }), reading({ primary_window: week(100, { reset_at: soon }) })];
  backend._setCodexResetClockForTest(() => soon * 1000 + 1);
  const rolledAtDispatch = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  backend._setCodexResetClockForTest(null);
  check('a window whose reset time passes after the last usage check uses nothing: 409', rolledAtDispatch.status === 409 && /rolled over or changed just before/.test(rolledAtDispatch.body.error) && upstreamCalls('/consume').length === 0, JSON.stringify(rolledAtDispatch.body));

  reset();
  const firstDeadline = Math.floor(Date.now() / 1000) + 60;
  state.usageSeq = [reading({ primary_window: { used_percent: 100, limit_window_seconds: 18000, reset_at: firstDeadline } }), reading({ primary_window: { used_percent: 100, limit_window_seconds: 18000, reset_at: firstDeadline + 18000 } })];
  backend._setCodexResetClockForTest(() => firstDeadline * 1000 + 1);
  const refilled = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  backend._setCodexResetClockForTest(null);
  check('a window the first check saw roll over, then filled again by the second, uses nothing: 409', refilled.status === 409 && /rolled over or changed just before/.test(refilled.body.error) && upstreamCalls('/consume').length === 0, JSON.stringify(refilled.body));

  // A malformed id token is no token: it authorizes nothing, and the rest of the pool still lists and routes.
  reset();
  await writeFile(join(accountsDir, 'bravo.json'), JSON.stringify({ alias: 'bravo', accessToken: jwt('bravo'), refreshToken: 'rt-bravo', expiresAt: Date.now() + 3_600_000, idToken: 123 }));
  const badId = await admin('POST', '/admin/codex/accounts/bravo/reset-credit');
  const listed = await admin('GET', '/admin/codex/accounts');
  let ordered = null;
  try { ordered = accounts.orderCodexSeats(await accounts.loadAllCodexAccounts()).map((s) => s.alias); } catch (e) { ordered = String(e); }
  check('a seat whose id token is not a string uses no reset', badId.status === 409 && /names no ChatGPT account/.test(badId.body.error) && upstreamCalls('/consume').length === 0, JSON.stringify(badId.body));
  check('...and the pool still lists and orders every seat with it in', listed.status === 200 && listed.body.accounts.some((a) => a.alias === 'alpha') && Array.isArray(ordered) && ordered.includes('alpha') && ordered.includes('bravo'), JSON.stringify({ status: listed.status, ordered }));
  check('the account id of a token that is not a string is none', backend.extractChatGPTAccountId(123) === null && backend.extractChatGPTAccountId({}) === null);
  await seat('bravo');
  // Room a read of the account finds while the last login check runs refuses the consume.
  reset();
  backend._setCodexBeforeDispatchForTest(async () => {
    state.weekly = 40;
    await backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') });
    state.weekly = 100;
  });
  const roomAtDispatch = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  backend._setCodexBeforeDispatchForTest(null);
  check('room seen by a read during the last login check refuses the consume: 409, nothing used', roomAtDispatch.status === 409 && /shows the seat with room/.test(roomAtDispatch.body.error) && upstreamCalls('/consume').length === 0, JSON.stringify(roomAtDispatch.body));

  // Room on another window, read during the last login check, is not room on the full week.
  reset();
  backend._setCodexBeforeDispatchForTest(async () => {
    state.usageRawJson = reading({ primary_window: { used_percent: 40, limit_window_seconds: 18000, reset_at: state.resetAtSec - 3600 } });
    await backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') });
    state.usageRawJson = null;
  });
  const otherWindowRoom = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  backend._setCodexBeforeDispatchForTest(null);
  check('...while room on another window then does not refuse a reset on the full week', otherWindowRoom.status === 200 && upstreamCalls('/consume').length === 1, JSON.stringify(otherWindowRoom.body));

  // A slow poll during the last login check whose answer shows the authorizing week rolled refuses the consume.
  reset();
  backend._setCodexBeforeDispatchForTest(async () => {
    state.usageRawJson = reading({ primary_window: { used_percent: 100, limit_window_seconds: 604800, reset_after_seconds: 1 } });
    const g = (state.gates.usage = makeGate());
    const poll = backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') });
    await g.reached;
    await sleep(1300);
    g.open();
    await poll;
    state.usageRawJson = null;
  });
  const rolledInFlight = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  backend._setCodexBeforeDispatchForTest(null);
  check('...and so does a slow poll then whose answer lands after the week it reports has rolled', rolledInFlight.status === 409 && /shows the seat with room/.test(rolledInFlight.body.error) && upstreamCalls('/consume').length === 0, JSON.stringify(rolledInFlight.body));

  // A newer poll's deadline that passes between its arrival and the POST refuses the consume.
  reset();
  const farSec = Math.floor(Date.now() / 1000) + 3600;
  const nearSec = Math.floor(Date.now() / 1000) + 60;
  state.usageSeq = [reading({ primary_window: week(100, { reset_at: farSec }) }), reading({ primary_window: week(100, { reset_at: farSec }) })];
  backend._setCodexBeforeDispatchForTest(async () => {
    state.usageRawJson = reading({ primary_window: week(100, { reset_at: nearSec }) });
    await backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') });
    state.usageRawJson = null;
    backend._setCodexResetClockForTest(() => nearSec * 1000 + 1);
  });
  const newerDeadline = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  backend._setCodexBeforeDispatchForTest(null);
  backend._setCodexResetClockForTest(null);
  check('...and so does a newer poll whose deadline for the week passes before the POST', newerDeadline.status === 409 && upstreamCalls('/consume').length === 0, JSON.stringify(newerDeadline.body));

  // The same for a limit the flag stands for: a newer poll whose windows have all rolled by the POST refuses it.
  reset();
  const flagFar = Math.floor(Date.now() / 1000) + 3600;
  const flagNear = Math.floor(Date.now() / 1000) + 60;
  state.usageSeq = [reading({ limit_reached: true, primary_window: week(80, { reset_at: flagFar }) }), reading({ limit_reached: true, primary_window: week(80, { reset_at: flagFar }) })];
  backend._setCodexBeforeDispatchForTest(async () => {
    state.usageRawJson = reading({ limit_reached: true, primary_window: week(80, { reset_at: flagNear }) });
    await backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') });
    state.usageRawJson = null;
    backend._setCodexResetClockForTest(() => flagNear * 1000 + 1);
  });
  const flagRolled = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  backend._setCodexBeforeDispatchForTest(null);
  backend._setCodexResetClockForTest(null);
  check('...and a flag-only limit whose newer poll shows every window rolled by the POST', flagRolled.status === 409 && upstreamCalls('/consume').length === 0, JSON.stringify(flagRolled.body));

  // A flag-only limit, and a newer poll with one full window, no flag and a deadline that passes by the POST.
  reset();
  const noFlagNear = Math.floor(Date.now() / 1000) + 60;
  state.usageSeq = [{ rate_limit: { limit_reached: true } }, { rate_limit: { limit_reached: true } }];
  backend._setCodexBeforeDispatchForTest(async () => {
    state.usageRawJson = reading({ primary_window: week(100, { reset_at: noFlagNear }) });
    await backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') });
    state.usageRawJson = null;
    backend._setCodexResetClockForTest(() => noFlagNear * 1000 + 1);
  });
  const noFlagPoll = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  backend._setCodexBeforeDispatchForTest(null);
  backend._setCodexResetClockForTest(null);
  check('...and a flag-only limit whose newer poll, with no flag, has room by the POST', noFlagPoll.status === 409 && upstreamCalls('/consume').length === 0, JSON.stringify(noFlagPoll.body));

  // A nearer deadline superseded by a newer poll with the week still live does not refuse the reset.
  reset();
  const supFar = Math.floor(Date.now() / 1000) + 3600;
  const supNear = Math.floor(Date.now() / 1000) + 60;
  state.usageSeq = [reading({ primary_window: week(100, { reset_at: supFar }) }), reading({ primary_window: week(100, { reset_at: supFar }) })];
  backend._setCodexBeforeDispatchForTest(async () => {
    const poller = { alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') };
    state.usageRawJson = reading({ primary_window: week(100, { reset_at: supNear }) });
    await backend.seedCodexUsage(poller);
    state.usageRawJson = reading({ primary_window: week(100, { reset_at: supFar }) });
    await backend.seedCodexUsage(poller);
    state.usageRawJson = null;
    backend._setCodexResetClockForTest(() => supNear * 1000 + 1);
  });
  const superseded = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  backend._setCodexBeforeDispatchForTest(null);
  backend._setCodexResetClockForTest(null);
  check('a nearer deadline superseded by a newer poll that still shows the week full and live: the reset is used', superseded.status === 200 && upstreamCalls('/consume').length === 1, JSON.stringify(superseded.body));
  check('...and no call is left watching once the calls are done', usage._codexReadingWatchCountForTest() === 0);

  // A reset changes the account's usage for every login of it: a sibling's cached and in-flight readings go.
  reset();
  const sibId = idOf('acct-sib-reset');
  for (const a of ['alpha', 'bravo']) await writeFile(join(accountsDir, `${a}.json`), JSON.stringify({ alias: a, accessToken: jwt(a), refreshToken: `rt-${a}`, expiresAt: Date.now() + 3_600_000, idToken: sibId }));
  const bravoLogin = (await accounts.loadAllCodexAccounts()).find((a) => a.alias === 'bravo');
  const bravoGrant = backend.codexGrantKey(bravoLogin);
  usage.recordCodexUsage('bravo', { primary: { usedPercent: 100, windowMinutes: 10080, resetAt: Date.now() + 86_400_000 }, secondary: null, limitReached: null, observedAt: Date.now(), source: 'usage-endpoint' }, usage.codexUsageGeneration('bravo', bravoGrant, 'acct:acct-sib-reset'), bravoGrant, undefined, 'acct:acct-sib-reset');
  const sibConsume = (state.gates.consume = makeGate());
  const sibUse = admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  await sibConsume.reached;
  const sibPollGate = (state.gates.usage = makeGate());
  const sibPoll = backend.seedCodexUsage(bravoLogin);
  await sibPollGate.reached;
  sibConsume.open();
  const sibUsed = await sibUse;
  check('a reset used through one login forgets the cached reading of another login of the account', sibUsed.status === 200 && usage.codexUsageFor('bravo', bravoGrant) === null, JSON.stringify({ status: sibUsed.status, bravo: usage.codexUsageFor('bravo', bravoGrant) }));
  state.weekly = 100;
  sibPollGate.open();
  const sibPolled = await sibPoll;
  check('...and a poll that login had out across the reset records nothing', sibPolled === false && usage.codexUsageFor('bravo', bravoGrant) === null, JSON.stringify({ sibPolled, bravo: usage.codexUsageFor('bravo', bravoGrant) }));
  check('the reset answer does not carry the internal login key', !('grant' in sibUsed.body), JSON.stringify(Object.keys(sibUsed.body)));
  await seat('alpha');
  await seat('bravo');

  // A same-account replacement during the consume: its cached reading and its poll out are the account's.
  reset();
  const sameAcctGate = (state.gates.consume = makeGate());
  const sameAcctUse = admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  await sameAcctGate.reached;
  const sameAcctNew = { alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha'), grantedAt: 31 };
  await writeFile(join(accountsDir, 'alpha.json'), JSON.stringify(sameAcctNew));
  const sameAcctGrant = backend.codexGrantKey(sameAcctNew);
  usage.recordCodexUsage('alpha', { primary: { usedPercent: 100, windowMinutes: 10080, resetAt: Date.now() + 86_400_000 }, secondary: null, limitReached: null, observedAt: Date.now(), source: 'usage-endpoint' }, usage.codexUsageGeneration('alpha', sameAcctGrant, 'acct:acct-alpha'), sameAcctGrant, undefined, 'acct:acct-alpha');
  const sameAcctPollGate = (state.gates.usage = makeGate());
  const sameAcctPoll = backend.seedCodexUsage(sameAcctNew);
  await sameAcctPollGate.reached;
  sameAcctGate.open();
  const sameAcctUsed = await sameAcctUse;
  check('a reset used while its seat was replaced by another login of the same account forgets the new login\'s pre-reset reading', sameAcctUsed.status === 200 && usage.codexUsageFor('alpha', sameAcctGrant) === null, JSON.stringify({ status: sameAcctUsed.status, now: usage.codexUsageFor('alpha', sameAcctGrant) }));
  state.weekly = 100;
  sameAcctPollGate.open();
  const sameAcctPolled = await sameAcctPoll;
  check('...and fences the poll it had out', sameAcctPolled === false && usage.codexUsageFor('alpha', sameAcctGrant) === null, JSON.stringify({ sameAcctPolled }));
  await seat('alpha');

  // A different-account replacement during the consume keeps its reading, and nothing is read with the old login.
  reset();
  const otherAcctGate = (state.gates.consume = makeGate());
  const otherAcctUse = admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  await otherAcctGate.reached;
  const otherAcctNew = { alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-other'), grantedAt: 41 };
  await writeFile(join(accountsDir, 'alpha.json'), JSON.stringify(otherAcctNew));
  const otherAcctGrant = backend.codexGrantKey(otherAcctNew);
  usage.recordCodexUsage('alpha', { primary: { usedPercent: 35, windowMinutes: 10080, resetAt: Date.now() + 86_400_000 }, secondary: null, limitReached: null, observedAt: Date.now(), source: 'usage-endpoint' }, usage.codexUsageGeneration('alpha', otherAcctGrant, 'acct:acct-other'), otherAcctGrant, undefined, 'acct:acct-other');
  const readsBeforeOther = upstreamCalls('/wham/usage').length;
  otherAcctGate.open();
  const otherAcctUsed = await otherAcctUse;
  check('a reset used while its seat moved to another account leaves that account\'s reading, and reads nothing back with the old login', otherAcctUsed.status === 200 && usage.codexUsageFor('alpha', otherAcctGrant)?.primary?.usedPercent === 35 && upstreamCalls('/wham/usage').length === readsBeforeOther,
    JSON.stringify({ status: otherAcctUsed.status, kept: usage.codexUsageFor('alpha', otherAcctGrant), reads: upstreamCalls('/wham/usage').length - readsBeforeOther }));
  await seat('alpha');

  // Percentages outside 0-100 are no reading: they neither authorize a reset nor release a hold.
  reset();
  state.usageRawJson = { rate_limit: { limit_reached: false, primary_window: { used_percent: 101, limit_window_seconds: 604800 } } };
  const over = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a used_percent of 101 is not a reading: 502, nothing used', over.status === 502 && upstreamCalls('/consume').length === 0, JSON.stringify(over.body));
  reset();
  state.usageLags = true;
  const heldWeek = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  state.usageRawJson = reading({ primary_window: week(-5) });
  await backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') });
  state.usageRawJson = null;
  const afterNegative = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('...and a negative used_percent read between two calls does not release a held week', heldWeek.status === 200 && afterNegative.status === 409 && /already used on this limit/.test(afterNegative.body.error) && upstreamCalls('/consume').length === 1, JSON.stringify([heldWeek.status, afterNegative.status, afterNegative.body.error]));
  check('...nor does one in a model answer', usage.parseCodexUsageHeaders({ get: (k) => ({ 'x-codex-primary-used-percent': '-5', 'x-codex-primary-window-minutes': '10080' })[k] ?? null }) === null);

  // A relative reset time is counted from when the read started, so a slow answer cannot extend a window.
  reset();
  const slowGate = (state.gates.usage = makeGate());
  state.usageSeq = [reading({ primary_window: { used_percent: 100, limit_window_seconds: 604800, reset_after_seconds: 1 } }), reading({ primary_window: week(100) })];
  const slowCall = admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  await slowGate.reached;
  await sleep(1300);
  slowGate.open();
  const slowResult = await slowCall;
  check('a window whose relative reset time ran out while its answer was in flight is not at the limit: 409, nothing used', slowResult.status === 409 && upstreamCalls('/consume').length === 0, JSON.stringify(slowResult.body));

  reset();
  const slowSeedGate = (state.gates.usage = makeGate());
  state.usageRawJson = reading({ primary_window: { used_percent: 100, limit_window_seconds: 604800, reset_after_seconds: 1 } });
  const slowSeed = backend.seedCodexUsage({ alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') });
  await slowSeedGate.reached;
  await sleep(1300);
  slowSeedGate.open();
  await slowSeed;
  check('...and a poll counts it from when it started too: the window is already rolled when the answer lands', usage.codexHeadroom('alpha') === 1, JSON.stringify(usage.codexUsageView('alpha')));

  // Counts follow read order per login, setting or clearing alike, whatever order the answers land in.
  reset();
  const c = (n) => ({ availableCount: n, applicableAvailableCount: n, observedAt: Date.now() });
  usage.recordCodexResetCredits('alpha', c(2), 'g', undefined, 20);
  usage.recordCodexResetCredits('alpha', c(5), 'g', undefined, 10);
  check('an older count read that answers after a newer one changes nothing', usage.codexResetCreditsFor('alpha', 'g')?.availableCount === 2);
  usage.recordCodexResetCredits('alpha', c(3), 'h', undefined, 20);
  usage.recordCodexResetCredits('alpha', null, 'h', undefined, 10);
  check('...an older read without counts does not erase newer counts', usage.codexResetCreditsFor('alpha', 'h')?.availableCount === 3);
  usage.recordCodexResetCredits('alpha', null, 'k', undefined, 20);
  usage.recordCodexResetCredits('alpha', c(7), 'k', undefined, 10);
  check('...and a newer read without counts is not undone by an older one with them', usage.codexResetCreditsFor('alpha', 'k') === null);
  reset();
  const countLogin = { alias: 'alpha', accessToken: jwt('alpha'), refreshToken: 'rt-alpha', expiresAt: Date.now() + 3_600_000, idToken: idOf('acct-alpha') };
  const olderGate = (state.gates.usage = makeGate());
  state.withCounts = false;
  const olderRead = backend.seedCodexUsage(countLogin);
  await olderGate.reached;
  state.withCounts = true; state.held = 4;
  await backend.seedCodexUsage(countLogin);
  state.withCounts = false;
  olderGate.open();
  await olderRead;
  check('...end to end: a poll without counts that lands after a newer refresh with them leaves them', usage.codexResetCreditsFor('alpha', backend.codexGrantKey(countLogin))?.availableCount === 4, JSON.stringify(usage.codexResetCreditsFor('alpha', backend.codexGrantKey(countLogin))));

  // A blank reached-type names no limit: it never overrides an explicit limit_reached false.
  reset();
  state.usageRawJson = { rate_limit: { limit_reached: false }, rate_limit_reached_type: ' ' };
  const blankType = await admin('POST', '/admin/codex/accounts/alpha/reset-credit');
  check('a blank rate_limit_reached_type with no window is not a limit: 409, nothing listed or used', blankType.status === 409 && upstreamCalls('/rate-limit-reset-credits').length === 0 && upstreamCalls('/consume').length === 0, JSON.stringify(blankType.body));

  // Windows follow read order per login too, so equal timestamps cannot pair newer counts with older windows.
  reset();
  const W = (pct) => ({ primary: { usedPercent: pct, windowMinutes: 10080, resetAt: Date.now() + 86_400_000 }, secondary: null, limitReached: null, observedAt: 5000, source: 'usage-endpoint' });
  usage.recordCodexUsage('alpha', W(20), undefined, 'g', 20);
  usage.recordCodexUsage('alpha', W(90), undefined, 'g', 10);
  check('an older read of windows with the same timestamp that answers later changes nothing', usage.codexUsageFor('alpha', 'g')?.primary?.usedPercent === 20);
  usage.forgetCodexUsage('alpha');
  usage.recordCodexUsage('alpha', W(55), undefined, 'g', 1);
  check('...and forgetting the seat clears its read order, so a new read is taken', usage.codexUsageFor('alpha', 'g')?.primary?.usedPercent === 55);

  // A model answer that carries only the limit flag is a reading; one with neither windows nor the flag is not.
  reset();
  const H = (o) => ({ get: (k) => o[k] ?? null });
  usage.noteCodexUsageHeaders('alpha', H({ 'x-codex-primary-used-percent': '30', 'x-codex-primary-window-minutes': '10080' }));
  const roomBefore = usage.codexHeadroom('alpha');
  usage.noteCodexUsageHeaders('alpha', H({ 'x-codex-rate-limit-reached-type': 'usage_limit_reached' }));
  const flaggedHeadroom = usage.codexHeadroom('alpha');
  usage.noteCodexUsageHeaders('alpha', H({}));
  check('a model answer with only the limit flag replaces a reading with room, and one with neither changes nothing', roomBefore === 0.7 && flaggedHeadroom === 0 && usage.codexHeadroom('alpha') === 0 && usage.codexUsageView('alpha')?.limitReached === 'usage_limit_reached',
    JSON.stringify({ roomBefore, flaggedHeadroom, after: usage.codexUsageView('alpha') }));
  await seat('alpha');
  reset();
}

// ---------------------------------------------------------------------------
header('reset-credit route: methods, aliases, auth');
// ---------------------------------------------------------------------------
{
  state.weekly = 100;
  state.credits = [{ id: 'RateLimitResetCredit_three', status: 'available' }];
  hits.length = 0;
  const get = await admin('GET', '/admin/codex/accounts/alpha/reset-credit');
  check('GET is 405', get.status === 405);
  const del = await admin('DELETE', '/admin/codex/accounts/alpha/reset-credit');
  check('DELETE on the route is 405 and removes no seat', del.status === 405 && (await accounts.listCodexAccountAliases()).includes('alpha'));
  const missing = await admin('POST', '/admin/codex/accounts/nobody/reset-credit');
  check('an unknown alias is 404', missing.status === 404);
  const stale = await admin('POST', '/admin/codex/accounts/stale/reset-credit');
  check('a seat whose token needs a refresh is 409, with the documented body', stale.status === 409 && stale.body.ok === false && stale.body.outcome === 'not_spent', JSON.stringify(stale.body));
  const anon = await admin('POST', '/admin/codex/accounts/alpha/reset-credit', {});
  check('no admin token is 401', anon.status === 401);
  check('none of these reached ChatGPT', hits.length === 0, JSON.stringify(hits));
  const bare = await admin('POST', '/admin/codex/accounts//reset-credit');
  check('an empty alias is not this route', bare.status !== 200 && upstreamCalls('/consume').length === 0);
}

await new Promise((r) => stub.close(r));
await rm(sandbox, { recursive: true, force: true });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
