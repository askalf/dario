#!/usr/bin/env node
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

const sandbox = await mkdtemp(join(tmpdir(), 'dario-codex-reset-credits-'));
process.env.HOME = sandbox;
process.env.USERPROFILE = sandbox;
delete process.env.DARIO_CODEX_ACCOUNT;
delete process.env.DARIO_CODEX_USAGE_URL;
const STUB_PORT = await freePort();
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${STUB_PORT}/backend-api/codex`;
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
async function seat(alias, expiresAt = Date.now() + 3_600_000) {
  await writeFile(join(accountsDir, `${alias}.json`), JSON.stringify({ alias, accessToken: jwt(alias), refreshToken: `rt-${alias}`, expiresAt }));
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
};
const hits = [];
const stub = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    hits.push({ url: req.url, method: req.method, body, auth: req.headers['authorization'] || '', ctype: req.headers['content-type'] || null });
    const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/backend-api/wham/usage' && req.method === 'GET') {
      if (state.usageStatus !== 200 || (state.failUsageAfterConsume && state.consumed)) { json(state.usageStatus !== 200 ? state.usageStatus : 500, { error: 'nope' }); return; }
      if (state.usageRaw !== null) { res.writeHead(200, { 'content-type': 'text/html' }); res.end(state.usageRaw); return; }
      const resetAt = Math.floor(Date.now() / 1000) + (state.usageResetPast ? -60 : 86400);
      const out = state.noWindows
        ? { rate_limit: { limit_reached: state.limitReached } }
        : { rate_limit: { limit_reached: state.limitReached, primary_window: { used_percent: state.weekly, limit_window_seconds: 604800, reset_at: resetAt } } };
      if (state.withCounts) out.rate_limit_reset_credits = { available_count: state.held, applicable_available_count: state.usable };
      json(200, out);
      return;
    }
    if (req.url === '/backend-api/wham/rate-limit-reset-credits' && req.method === 'GET') {
      if (state.listRaw !== null) { json(200, state.listRaw); return; }
      json(200, { credits: state.credits, available_count: state.credits.length });
      return;
    }
    if (req.url === '/backend-api/wham/rate-limit-reset-credits/consume' && req.method === 'POST') {
      if (state.consume === 'drop') { req.socket.destroy(); return; }
      if (state.consume === 'refuse') { json(400, { detail: 'credit already redeemed' }); return; }
      if (state.consume === 'ack-missing') { json(200, { detail: 'accepted' }); return; }
      const commit = () => {
        state.credits = state.credits.filter((c) => c.id !== JSON.parse(body).credit_id);
        state.held = state.credits.length; state.usable = 0; state.weekly = 1; state.limitReached = false; state.consumed = true;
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
    Object.assign(state, { weekly: 100, limitReached: false, usable: 2, held: 2, withCounts: true, usageStatus: 200, consume: 'ok', usageRaw: null, usageResetPast: false, noWindows: false, listRaw: null, failUsageAfterConsume: false, consumed: false, consumeDelayMs: 0 });
    state.credits = [credit('RateLimitResetCredit_a'), credit('RateLimitResetCredit_b')];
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
  check('a 2xx the list does not bear out is outcome unknown, with its ids', unacked.status === 502 && unacked.body.outcome === 'unknown' && /still lists the reset as available/.test(unacked.body.error) && unacked.body.creditId === 'RateLimitResetCredit_a' && /^[0-9a-f-]{36}$/.test(unacked.body.redeemRequestId), JSON.stringify(unacked.body));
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
  const refreshed = { status: refreshRes.statusCode };
  check('GET /admin/codex/accounts?refresh=1 reads each seat from ChatGPT first, and uses nothing', refreshed.status === 200 && upstreamCalls('/wham/usage').length >= 1 && upstreamCalls('/consume').length === 0, JSON.stringify({ status: refreshed.status, usage: upstreamCalls('/wham/usage').length }));
  hits.length = 0;
  const cached = await admin('GET', '/admin/codex/accounts');
  check('without it the route reads only what is cached', cached.status === 200 && hits.length === 0);

  const out = execFileSync(process.execPath, ['--input-type=module', '-e', "const b = await import(process.argv[1]); console.log(b.CODEX_RESET_CREDITS_URL);", new URL('../dist/codex-backend.js', import.meta.url).href],
    { env: { ...process.env, DARIO_CODEX_USAGE_URL: 'http://127.0.0.1:1/custom/usage-here?x=1' }, encoding: 'utf8' }).trim();
  check('the reset endpoint does not follow a usage URL override', out === `http://127.0.0.1:${STUB_PORT}/backend-api/wham/rate-limit-reset-credits`, out);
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
  check('a seat whose token needs a refresh is 409', stale.status === 409);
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
