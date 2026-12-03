#!/usr/bin/env node
/**
 * test/codex-auth-refresh-retry.mjs
 *
 * A Codex token the backend rejects is refreshed once and retried, and a seat
 * that still cannot serve is reported unavailable instead of handing the
 * client a 401.
 *
 * 2026-09-17: the fleet's only fallback seat answered 401 to every request for
 * six hours. Its stored token was valid for another day, so the clock-based
 * `getFreshCodexAccount` never refreshed it; 401 was not in the "unavailable"
 * set, so the seat was never cooled and never failed over; and each request
 * relayed `Upstream Codex backend error` to Claude Code, which reads as an
 * outage.
 *
 * Covers:
 *   - isCodexAuthFailure: 401/403 yes, 429/500/200 no
 *   - 401 → forced refresh → retry with the NEW token → served
 *   - 401 twice (refresh worked, upstream still refuses) → declined, not relayed
 *   - a seat with no refresh token → no token call, declined once
 *   - a refresh that returns the same token → no pointless retry
 *   - deferOnUnavailable: an auth-dead seat returns false so the chain moves on
 *   - the SAME retry on /v1/responses (forwardResponsesToCodex), which is the
 *     path Codex CLI actually uses — covered separately because the two
 *     forwarders each carry their own copy of the retry
 *
 * Hermetic: HOME in a mkdtemp dir (the account store), the token endpoint on
 * loopback, the upstream a function. No network, no proxy, no OAuth.
 */
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-codex-authretry-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;

// The token endpoint. `mint` decides what the next exchange returns.
let tokenCalls = 0;
let mint = () => ({ access_token: 'tok-new', refresh_token: 'ref-new', expires_in: 3600, id_token: 'id-new' });
const tokenServer = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    tokenCalls++;
    const out = mint();
    if (!out) { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"error":"invalid_grant"}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out));
  });
});
await new Promise((r) => tokenServer.listen(0, '127.0.0.1', r));
process.env.DARIO_CODEX_TOKEN_URL = `http://127.0.0.1:${tokenServer.address().port}/token`;

const { forwardToCodex, forwardResponsesToCodex, isCodexAuthFailure, codexLoginOf, codexGrantKey, codexAccountKey } = await import('../dist/codex-backend.js');
const usage = await import('../dist/codex-usage.js');
const { saveCodexAccount } = await import('../dist/codex-accounts.js');

function fakeRes() {
  return {
    statusCode: null, headers: null, chunks: [], ended: false, headersSent: false, listeners: {},
    writeHead(code, hdrs) { this.statusCode = code; this.headers = hdrs; this.headersSent = true; },
    write(s) { this.chunks.push(s); return true; },
    end(s) { if (s !== undefined) this.chunks.push(s); this.ended = true; },
    on(ev, fn) { (this.listeners[ev] ||= []).push(fn); return this; },
    removeListener(ev, fn) { this.listeners[ev] = (this.listeners[ev] || []).filter((f) => f !== fn); return this; },
    get body() { return this.chunks.join(''); },
  };
}

const BODY = Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }] }));
const idTokenFor = (accountId) => `h.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } })).toString('base64url')}.s`;
const creds = (alias, over = {}) => ({
  alias,
  accessToken: 'tok-old',
  refreshToken: 'ref-old',
  expiresAt: Date.now() + 24 * 3600_000,   // the clock says fine — only upstream disagrees
  idToken: undefined,
  ...over,
});

/** A seat as the proxy finds one, on disk: a refresh is not written back to a file that has gone. */
const seat = async (alias, over = {}) => {
  const stored = creds(alias, over);
  await saveCodexAccount(stored);
  return stored;
};

/** An upstream that answers from `statuses` in order and records each Authorization header. */
function upstreamSeq(statuses, seenAuth) {
  let i = 0;
  return async (_url, init) => {
    seenAuth.push(init.headers.Authorization ?? init.headers.authorization ?? null);
    const status = statuses[Math.min(i++, statuses.length - 1)];
    if (status === 200) {
      return {
        ok: true, status: 200,
        headers: { get: () => null },
        body: null,           // no stream body: the forward returns after the error/no-body branch
        text: async () => '',
      };
    }
    return { ok: false, status, headers: { get: () => null }, text: async () => `refused ${status}` };
  };
}

header('isCodexAuthFailure');
{
  check('401 is an auth failure', isCodexAuthFailure(401) === true);
  check('403 is an auth failure', isCodexAuthFailure(403) === true);
  check('429 is not', isCodexAuthFailure(429) === false);
  check('500 is not', isCodexAuthFailure(500) === false);
  check('200 is not', isCodexAuthFailure(200) === false);
}

header('401 on a clock-fresh token: refresh once, retry with the new token');
{
  tokenCalls = 0;
  mint = () => ({ access_token: 'tok-fresh-a', refresh_token: 'ref-a', expires_in: 3600 });
  const seen = [];
  const declines = [];
  const res = fakeRes();
  await forwardToCodex({}, res, BODY, await seat('seat-a'), '*', {}, 5000, false, 'anthropic',
    upstreamSeq([401, 200], seen), false, undefined, (d) => declines.push(d));
  check('the token endpoint was called exactly once', tokenCalls === 1, `calls=${tokenCalls}`);
  check('the upstream was asked twice', seen.length === 2, `calls=${seen.length}`);
  check('the first attempt carried the stored token', seen[0] === 'Bearer tok-old', String(seen[0]));
  check('the retry carried the refreshed token', seen[1] === 'Bearer tok-fresh-a', String(seen[1]));
  check('nothing was declined — the seat served', declines.length === 0, JSON.stringify(declines));
  check('no 401 reached the client', res.statusCode !== 401, String(res.statusCode));
}

header('still refused after the refresh: declined and cooled, not relayed');
{
  tokenCalls = 0;
  mint = () => ({ access_token: 'tok-fresh-b', refresh_token: 'ref-b', expires_in: 3600 });
  const seen = [];
  const declines = [];
  const res = fakeRes();
  const served = await forwardToCodex({}, res, BODY, await seat('seat-b'), '*', {}, 5000, false, 'anthropic',
    upstreamSeq([401, 401], seen), true, undefined, (d) => declines.push(d));
  check('one refresh, one retry', tokenCalls === 1 && seen.length === 2, `tokens=${tokenCalls} calls=${seen.length}`);
  check('the seat was declined with its status', declines.length === 1 && declines[0].status === 401 && declines[0].alias === 'seat-b', JSON.stringify(declines));
  check('deferOnUnavailable returns false so the chain moves on', served === false);
  check('nothing was written to the client', res.ended === false && res.statusCode === null, `status=${res.statusCode}`);
}

header('no refresh token: no token call, one decline');
{
  tokenCalls = 0;
  const seen = [];
  const declines = [];
  const res = fakeRes();
  await forwardToCodex({}, res, BODY, await seat('seat-c', { refreshToken: undefined }), '*', {}, 5000, false, 'anthropic',
    upstreamSeq([401], seen), false, undefined, (d) => declines.push(d));
  check('the token endpoint was never called', tokenCalls === 0, `calls=${tokenCalls}`);
  check('the upstream was asked once', seen.length === 1, `calls=${seen.length}`);
  check('the seat was still declined, so selection cools it', declines.length === 1 && declines[0].status === 401, JSON.stringify(declines));
  check('with no peer to defer to the client learns the status', res.statusCode === 401);
}

header('a refresh that changes nothing does not buy a retry');
{
  tokenCalls = 0;
  mint = () => ({ access_token: 'tok-old', refresh_token: 'ref-old', expires_in: 3600 });
  const seen = [];
  const res = fakeRes();
  await forwardToCodex({}, res, BODY, await seat('seat-d'), '*', {}, 5000, false, 'anthropic',
    upstreamSeq([401, 200], seen), false, undefined, () => {});
  check('the refresh was attempted', tokenCalls === 1, `calls=${tokenCalls}`);
  check('the upstream was asked once — the same token would only 401 again', seen.length === 1, `calls=${seen.length}`);
}

header('a refresh that fails leaves the seat declined, once');
{
  tokenCalls = 0;
  mint = () => null;   // the token endpoint refuses: a dead refresh token
  const seen = [];
  const declines = [];
  const res = fakeRes();
  const served = await forwardToCodex({}, res, BODY, await seat('seat-e'), '*', {}, 5000, false, 'anthropic',
    upstreamSeq([401], seen), true, undefined, (d) => declines.push(d));
  check('one refresh attempt', tokenCalls === 1, `calls=${tokenCalls}`);
  check('no retry — there is no new token to try', seen.length === 1, `calls=${seen.length}`);
  check('declined so the chain moves on', served === false && declines.length === 1 && declines[0].status === 401, JSON.stringify(declines));
}

header('429 still behaves exactly as before');
{
  tokenCalls = 0;
  const seen = [];
  const declines = [];
  const res = fakeRes();
  await forwardToCodex({}, res, BODY, await seat('seat-f'), '*', {}, 5000, false, 'anthropic',
    upstreamSeq([429], seen), false, undefined, (d) => declines.push(d));
  check('no refresh on a rate limit', tokenCalls === 0 && seen.length === 1);
  check('declined with 429 and relayed', declines[0]?.status === 429 && res.statusCode === 429);
}

/** An SSE body the Responses path can stream: one terminal frame, then EOF. */
function sseBody(frames) {
  let i = 0;
  const enc = new TextEncoder();
  return {
    getReader() {
      return {
        read: async () => (i < frames.length
          ? { done: false, value: enc.encode(frames[i++]) }
          : { done: true, value: undefined }),
        releaseLock() {},
        cancel: async () => {},
      };
    },
  };
}

const COMPLETED = 'data: {"type":"response.completed","response":{"usage":{"input_tokens":3,"output_tokens":4}}}\n\n';

/** Like upstreamSeq, for the Responses path: a 200 must carry a readable body. */
function upstreamRespSeq(statuses, seenAuth) {
  let i = 0;
  return async (_url, init) => {
    seenAuth.push(init.headers.Authorization ?? init.headers.authorization ?? null);
    const status = statuses[Math.min(i++, statuses.length - 1)];
    if (status === 200) {
      return { ok: true, status: 200, headers: { get: () => null }, body: sseBody([COMPLETED]), text: async () => '' };
    }
    return { ok: false, status, headers: { get: () => null }, body: null, text: async () => `refused ${status}` };
  };
}

const RESP_BODY = { model: 'gpt-5.6-sol', stream: true, input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }] };

header('/v1/responses: 401 refreshes once and retries with the new token');
{
  tokenCalls = 0;
  mint = () => ({ access_token: 'tok-resp-a', refresh_token: 'ref-resp-a', expires_in: 3600 });
  const seen = [];
  const declines = [];
  const res = fakeRes();
  const served = await forwardResponsesToCodex(res, RESP_BODY, await seat('seat-r1'), '*', {}, 5000, false,
    upstreamRespSeq([401, 200], seen), undefined, (d) => declines.push(d), false);
  check('the token endpoint was called exactly once', tokenCalls === 1, `calls=${tokenCalls}`);
  check('the upstream was asked twice', seen.length === 2, `calls=${seen.length}`);
  check('the first attempt carried the stored token', seen[0] === 'Bearer tok-old', String(seen[0]));
  check('the retry carried the refreshed token', seen[1] === 'Bearer tok-resp-a', String(seen[1]));
  check('the stream was served, not the 401', res.statusCode === 200, String(res.statusCode));
  check('nothing was declined', declines.length === 0, JSON.stringify(declines));
  check('the forward reports it served', served === true);
}

header('/v1/responses: still 401 after the refresh is deferred, not relayed');
{
  tokenCalls = 0;
  mint = () => ({ access_token: 'tok-resp-b', refresh_token: 'ref-resp-b', expires_in: 3600 });
  const seen = [];
  const declines = [];
  const res = fakeRes();
  const served = await forwardResponsesToCodex(res, RESP_BODY, await seat('seat-r2'), '*', {}, 5000, false,
    upstreamRespSeq([401, 401], seen), undefined, (d) => declines.push(d), true);
  check('one refresh, one retry', tokenCalls === 1 && seen.length === 2, `tokens=${tokenCalls} calls=${seen.length}`);
  check('the retry used the new token', seen[1] === 'Bearer tok-resp-b', String(seen[1]));
  check('the seat was declined with its status', declines.length === 1 && declines[0].status === 401 && declines[0].alias === 'seat-r2', JSON.stringify(declines));
  check('deferOnUnavailable returns false so the chain moves on', served === false);
  check('nothing was written to the client', res.ended === false && res.statusCode === null, `status=${res.statusCode}`);
}

header('/v1/responses: with no peer to defer to, the 401 reaches the client');
{
  tokenCalls = 0;
  mint = () => null;   // a dead refresh token: no retry is possible
  const seen = [];
  const declines = [];
  const res = fakeRes();
  const served = await forwardResponsesToCodex(res, RESP_BODY, await seat('seat-r3'), '*', {}, 5000, false,
    upstreamRespSeq([401], seen), undefined, (d) => declines.push(d), false);
  check('one refresh attempt, no retry', tokenCalls === 1 && seen.length === 1, `tokens=${tokenCalls} calls=${seen.length}`);
  check('the seat was still declined, so selection cools it', declines.length === 1 && declines[0].status === 401, JSON.stringify(declines));
  check('the client learns the status', res.statusCode === 401 && served === true, String(res.statusCode));
}

header('/v1/responses: 429 does not trigger a refresh');
{
  tokenCalls = 0;
  const seen = [];
  const declines = [];
  const res = fakeRes();
  await forwardResponsesToCodex(res, RESP_BODY, await seat('seat-r4'), '*', {}, 5000, false,
    upstreamRespSeq([429], seen), undefined, (d) => declines.push(d), false);
  check('no refresh on a rate limit', tokenCalls === 0 && seen.length === 1, `tokens=${tokenCalls} calls=${seen.length}`);
  check('declined with 429 and relayed', declines[0]?.status === 429 && res.statusCode === 429, String(res.statusCode));
}

header('translated path: a seat holding a different login is refused before any request');
{
  tokenCalls = 0;
  const seen = [];
  const res = fakeRes();
  const stored = await seat('seat-l1', { idToken: idTokenFor('acct-now'), grantedAt: 1 });
  const required = codexLoginOf({ ...stored, idToken: idTokenFor('acct-before') });
  const served = await forwardToCodex({}, res, BODY, stored, '*', {}, 5000, false, 'anthropic',
    upstreamSeq([200], seen), true, undefined, () => {}, undefined, undefined, undefined, required);
  check('the upstream was never asked', seen.length === 0, `calls=${seen.length}`);
  check('answered 400 naming the login change', served === true && res.statusCode === 400 && res.body.includes('different ChatGPT login'), `${res.statusCode} ${res.body}`);
}

header('translated path: a login replaced during the forced refresh never receives the request');
{
  tokenCalls = 0;
  mint = () => ({ access_token: 'tok-swapped', refresh_token: 'ref-swapped', expires_in: 3600, id_token: idTokenFor('acct-other') });
  const seen = [];
  const declines = [];
  const res = fakeRes();
  const stored = await seat('seat-l2', { idToken: idTokenFor('acct-mine'), grantedAt: 1 });
  const served = await forwardToCodex({}, res, BODY, stored, '*', {}, 5000, false, 'anthropic',
    upstreamSeq([401, 200], seen), true, undefined, (d) => declines.push(d), undefined, undefined, undefined, codexLoginOf(stored));
  check('one refresh, no retry with the replacement token', tokenCalls === 1 && seen.length === 1 && !seen.includes('Bearer tok-swapped'), `tokens=${tokenCalls} calls=${JSON.stringify(seen)}`);
  check('answered 400 without failover', served === true && res.statusCode === 400 && res.body.includes('different ChatGPT login') && declines.length === 0, `${res.statusCode} ${JSON.stringify(declines)}`);
}

header('translated path: a refresh on the same login still retries');
{
  tokenCalls = 0;
  mint = () => ({ access_token: 'tok-same-login', refresh_token: 'ref-same', expires_in: 3600, id_token: idTokenFor('acct-mine') });
  const seen = [];
  const res = fakeRes();
  const stored = await seat('seat-l3', { idToken: idTokenFor('acct-mine'), grantedAt: 1 });
  await forwardToCodex({}, res, BODY, stored, '*', {}, 5000, false, 'anthropic',
    upstreamSeq([401, 200], seen), false, undefined, () => {}, undefined, undefined, undefined, codexLoginOf(stored));
  check('the retry carried the refreshed token', seen.length === 2 && seen[1] === 'Bearer tok-same-login', JSON.stringify(seen));
  check('not refused', res.statusCode !== 400, String(res.statusCode));
}

header('a refresh that omits id_token keeps the login it refreshed');
{
  tokenCalls = 0;
  mint = () => ({ access_token: 'tok-no-id', refresh_token: 'ref-no-id', expires_in: 3600 });
  const seen = [];
  const res = fakeRes();
  const stored = await seat('seat-l4', { idToken: idTokenFor('acct-mine'), grantedAt: 1 });
  await forwardToCodex({}, res, BODY, stored, '*', {}, 5000, false, 'anthropic',
    upstreamSeq([401, 200], seen), false, undefined, () => {}, undefined, undefined, undefined, codexLoginOf(stored));
  check('the retry carried the refreshed token', seen.length === 2 && seen[1] === 'Bearer tok-no-id', JSON.stringify(seen));
  check('not refused', res.statusCode !== 400, String(res.statusCode));
}

header('a seat with no verifiable login never serves a stateful turn');
{
  tokenCalls = 0;
  const seen = [];
  const res = fakeRes();
  const stored = await seat('seat-l5', {});
  const served = await forwardToCodex({}, res, BODY, stored, '*', {}, 5000, false, 'anthropic',
    upstreamSeq([200], seen), true, undefined, () => {}, undefined, undefined, undefined, codexLoginOf(stored));
  check('the upstream was never asked', seen.length === 0, `calls=${seen.length}`);
  check('answered 400 naming the unverifiable login', served === true && res.statusCode === 400 && res.body.includes('no ChatGPT login dario can verify'), `${res.statusCode} ${res.body}`);
}

header('a 401, the seat replaced during the refresh: the retry\'s reading and room are the replacement\'s');
{
  const idOf = (acct) => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: acct } })).toString('base64url')}.sig`;
  const old = await seat('seat-swap', { idToken: idOf('acct-old') });
  const replacement = { alias: 'seat-swap', accessToken: 'tok-repl', refreshToken: 'ref-repl', expiresAt: Date.now() + 3600_000, grantedAt: 77, idToken: idOf('acct-repl') };
  // The refresh answers, and by then another process has replaced the seat: the refresh hands back the replacement.
  mint = () => {
    writeFileSync(join(tmpHome, '.dario', 'codex-accounts', 'seat-swap.json'), JSON.stringify(replacement));
    return { access_token: 'tok-fresh-old', refresh_token: 'ref-fresh-old', expires_in: 3600 };
  };
  const seen = [];
  let call = 0;
  const upstream = async (_url, init) => {
    seen.push(init.headers.Authorization ?? init.headers.authorization ?? null);
    if (call++ === 0) return { ok: false, status: 401, headers: { get: () => null }, text: async () => 'refused 401' };
    const h = { 'x-codex-primary-used-percent': '30', 'x-codex-primary-window-minutes': '10080' };
    return { ok: true, status: 200, headers: { get: (k) => h[k] ?? null }, body: null, text: async () => '' };
  };
  await forwardToCodex({}, fakeRes(), BODY, old, '*', {}, 5000, false, 'anthropic', upstream, false, undefined, () => {});
  const oldGrant = codexGrantKey(old), newGrant = codexGrantKey(replacement);
  check('the retry went out as the replacement', seen.length === 2 && seen[1] === 'Bearer tok-repl', JSON.stringify(seen));
  check('its reading is recorded for the replacement, not for the first login', usage.codexUsageFor('seat-swap', newGrant)?.primary?.usedPercent === 30 && usage.codexUsageFor('seat-swap', oldGrant) === null,
    JSON.stringify({ repl: usage.codexUsageFor('seat-swap', newGrant), old: usage.codexUsageFor('seat-swap', oldGrant) }));
  check('its room is the replacement\'s account\'s, not the first login\'s', usage.codexRoomSeenSince(codexAccountKey(replacement), 'primary:10080', 0) && !usage.codexRoomSeenSince(codexAccountKey(old), 'primary:10080', 0));
}

tokenServer.close();
await rm(tmpHome, { recursive: true, force: true }).catch(() => {});
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
