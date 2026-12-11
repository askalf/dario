#!/usr/bin/env node
/**
 * test/codex-reauth.mjs
 *
 * Signing a stored ChatGPT seat in again in place (#2019): `dario codex add
 * <alias> --force-reauth`, and `"reauth": true` on the admin API's codex login.
 * Before, the refresh-failure log told the operator to run `dario codex add
 * <alias>`, which refuses an alias that exists, so the only way back was a
 * remove and an add.
 *
 * The rule under test: the stored credentials are replaced only by a completed
 * sign-in, only while the seat is still stored, and only by the same ChatGPT
 * account (the account id in the two id tokens). Anything else leaves the file
 * byte for byte as it was.
 *
 * Hermetic: HOME is a mkdtemp'd dir, the token endpoint is a local stub, the
 * CLI runs as a child process against the same stub. Nothing leaves the machine.
 */
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  OK ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); }
};
const header = (n) => console.log(`\n=== ${n} ===`);

// --- isolation: store + token endpoint, before the modules load ---------------
const tmpHome = await mkdtemp(join(tmpdir(), 'dario-codex-reauth-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
const seatsDir = join(tmpHome, '.dario', 'codex-accounts');
// Whether this volume opens another capitalization of a name as the same file (macOS and Windows do by default).
await writeFile(join(tmpHome, 'case-probe'), '');
const foldsCase = await readFile(join(tmpHome, 'CASE-PROBE')).then(() => true, () => false);

/**
 * An id token shaped as OpenAI's (header.payload.signature) whose auth claim names `account` and whose
 * `sub` names the user: by default the one user of that account (acct-A -> user-A). Null leaves either out.
 */
const idToken = (account, sub = account ? `user-${account.slice(5)}` : null) => {
  const payload = {
    ...(sub ? { sub } : {}),
    ...(account ? { 'https://api.openai.com/auth': { chatgpt_account_id: account } } : {}),
  };
  return `e30.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
};
// What each code signs in as: an account and a user, A2 a second member of workspace A, nosub a token
// without a subject, none an answer without an id token.
const SIGN_INS = {
  A: idToken('acct-A'),
  B: idToken('acct-B'),
  A2: idToken('acct-A', 'user-A2'),
  nosub: idToken('acct-A', null),
  none: undefined,
};

// The code names the sign-in (SIGN_INS): code-A, code-B, code-A2, code-nosub, code-none. Anything else is refused.
let exchanges = 0;
let refreshes = 0;
let refreshStatus = 401;
const stub = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const form = new URLSearchParams(body);
    if (form.get('grant_type') === 'refresh_token') {
      refreshes++;
      if (refreshStatus === 200) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ access_token: `at-refreshed-${refreshes}`, refresh_token: `rt-refreshed-${refreshes}`, expires_in: 3600 }));
        return;
      }
      res.writeHead(refreshStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'refresh_token_invalidated', message: 'Your session has ended.' } }));
      return;
    }
    exchanges++;
    if (form.get('code') === 'code-huge') {
      // A 200 whose lifetime ends past the last Date.
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ access_token: `at-huge-${exchanges}`, refresh_token: `rt-huge-${exchanges}`, expires_in: 1e308, id_token: SIGN_INS.A }));
      return;
    }
    if (form.get('code') === 'code-partial') {
      // A 200 that lacks the refresh token.
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ access_token: `at-partial-${exchanges}`, expires_in: 3600, id_token: SIGN_INS.A }));
      return;
    }
    const m = /^code-(A|B|A2|nosub|none)$/.exec(form.get('code') ?? '');
    if (!m) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_grant' }));
      return;
    }
    const who = m[1];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      access_token: `at-new-${who}-${exchanges}`,
      refresh_token: `rt-new-${who}-${exchanges}`,
      expires_in: 3600,
      ...(SIGN_INS[who] ? { id_token: SIGN_INS[who] } : {}),
    }));
  });
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const TOKEN_URL = `http://127.0.0.1:${stub.address().port}/token`;
process.env.DARIO_CODEX_TOKEN_URL = TOKEN_URL;

const {
  completeAddCodexAccount, loadCodexAccount, compareCodexIdentity, getFreshCodexAccount, getCodexRefreshFailure, refreshCodexAccount,
  CodexReauthAccountMismatchError, CodexReauthSeatMissingError, CodexReauthUnconfirmedError, _resetCodexRefreshFailuresForTest,
} = await import('../dist/codex-accounts.js');
const { handleAdminRequest, _resetAdminStateForTest } = await import('../dist/admin-api.js');

const seatPath = (alias) => join(seatsDir, `${alias}.json`);
const readRaw = (alias) => readFile(seatPath(alias), 'utf-8').catch(() => null);
/** A stored seat as `dario codex add` writes one: an expired token, so a refresh would be asked for. */
async function storeSeat(alias, account, extra = {}) {
  await mkdir(seatsDir, { recursive: true });
  const creds = {
    alias,
    accessToken: `at-old-${alias}`,
    refreshToken: `rt-old-${alias}`,
    expiresAt: Date.now() - 60_000,
    ...(account === undefined ? {} : { idToken: idToken(account) }),
    grantedAt: Date.now() - 86_400_000,
    ...extra,
  };
  await writeFile(seatPath(alias), JSON.stringify(creds, null, 2));
  return creds;
}
const rejects = async (p) => { try { await p; return null; } catch (err) { return err; } };

header('compareCodexIdentity: the account and the user, and nothing the stored token knows may go');
{
  check('same account and user', compareCodexIdentity(idToken('acct-A'), idToken('acct-A')) === 'same');
  check('two accounts', compareCodexIdentity(idToken('acct-A'), idToken('acct-B')) === 'mismatch');
  check('two members of one workspace', compareCodexIdentity(idToken('acct-A'), idToken('acct-A', 'user-A2')) === 'mismatch');
  check('a stored token with only the account still compares it', compareCodexIdentity(idToken('acct-A', null), idToken('acct-A')) === 'same');
  check('a new token without the subject the stored one has is unconfirmed', compareCodexIdentity(idToken('acct-A'), idToken('acct-A', null)) === 'unconfirmed');
  check('no new token is unconfirmed', compareCodexIdentity(idToken('acct-A'), undefined) === 'unconfirmed');
  check('a malformed new token is unconfirmed', compareCodexIdentity(idToken('acct-A'), 'not-a-jwt') === 'unconfirmed');
  check('a difference wins over a missing value', compareCodexIdentity(idToken('acct-A'), idToken('acct-B', null)) === 'mismatch');
  check('no stored token cannot be compared', compareCodexIdentity(undefined, idToken('acct-A')) === 'uncompared');
  check('a stored token naming neither cannot be compared', compareCodexIdentity(idToken(null, null), idToken('acct-B')) === 'uncompared');
}

header('store: the same account replaces the seat and clears its refresh failure');
{
  _resetCodexRefreshFailuresForTest();
  const old = await storeSeat('work', 'acct-A');
  // The proxy tried to refresh the dead token and remembered the failure (the 401 in #2019).
  const err = await rejects(getFreshCodexAccount(old));
  check('a dead refresh token is remembered against the seat', err && getCodexRefreshFailure('work')?.status === 401, err?.message);
  const before = Date.now();
  const creds = await completeAddCodexAccount('work', 'code-A', 'verifier', { reauth: true });
  const disk = await loadCodexAccount('work');
  check('the new tokens are on disk', disk?.accessToken === creds.accessToken && /^at-new-A-/.test(disk.accessToken) && /^rt-new-A-/.test(disk.refreshToken), JSON.stringify(disk));
  check('under the same alias', disk?.alias === 'work');
  check('as a new grant', disk?.grantedAt >= before && disk.grantedAt > old.grantedAt);
  check('with the new id token', disk?.idToken === idToken('acct-A'));
  check('the remembered refresh failure is gone', getCodexRefreshFailure('work') === null);
}

header('store: a sign-in again takes the name the seat is listed under');
{
  // Where the file system folds case, `caseseat` opens the seat listed as CaseSeat, and writing it as
  // `caseseat` can rename its file. Where it keeps case apart, `caseseat` opens no seat. Either way
  // the sign-in is refused and the seat is left as stored, under its listed name.
  await storeSeat('CaseSeat', 'acct-A');
  const raw = await readRaw('CaseSeat');
  const err = await rejects(completeAddCodexAccount('caseseat', 'code-A', 'verifier', { reauth: true }));
  check('a sign-in again under another spelling is refused', err?.name === 'CodexReauthSeatMissingError', err?.message);
  if (foldsCase) check('and names the spelling the seat is listed under', err?.message.includes('listed as "CaseSeat"'), err?.message);
  check('the seat is byte for byte as stored and still listed as CaseSeat', (await readRaw('CaseSeat')) === raw && (await readdir(seatsDir)).includes('CaseSeat.json'));
  await rm(seatPath('CaseSeat'));
}

header('store: a seat whose name holds .json is signed in again under that name');
{
  await storeSeat('work.json-prod', 'acct-A');
  const creds = await completeAddCodexAccount('work.json-prod', 'code-A', 'verifier', { reauth: true });
  const disk = await loadCodexAccount('work.json-prod');
  check('the sign-in again is taken under the stored name', creds.alias === 'work.json-prod' && disk?.accessToken === creds.accessToken && /^at-new-A-/.test(disk.accessToken), JSON.stringify(disk));
  await rm(seatPath('work.json-prod'));
}

header('store: another account is refused and nothing changes');
{
  await storeSeat('work', 'acct-A');
  const raw = await readRaw('work');
  const err = await rejects(completeAddCodexAccount('work', 'code-B', 'verifier', { reauth: true }));
  check('a mismatch error naming the alias', err instanceof CodexReauthAccountMismatchError && err.alias === 'work', String(err));
  check('the message says the seat was left alone', /another ChatGPT account.*left as they were/.test(err?.message ?? ''));
  check('the file is byte for byte as it was', (await readRaw('work')) === raw);
}

header('store: another member of the workspace, or a sign-in that names less, is refused');
{
  await storeSeat('work', 'acct-A');
  const raw = await readRaw('work');
  const mate = await rejects(completeAddCodexAccount('work', 'code-A2', 'verifier', { reauth: true }));
  check('a second member of the same workspace is a mismatch', mate instanceof CodexReauthAccountMismatchError, String(mate));
  const none = await rejects(completeAddCodexAccount('work', 'code-none', 'verifier', { reauth: true }));
  check('an answer without an id token is unconfirmed', none instanceof CodexReauthUnconfirmedError && none.alias === 'work', String(none));
  const nosub = await rejects(completeAddCodexAccount('work', 'code-nosub', 'verifier', { reauth: true }));
  check('a token without the stored subject is unconfirmed', nosub instanceof CodexReauthUnconfirmedError, String(nosub));
  check('the file is byte for byte as it was after all three', (await readRaw('work')) === raw);
}

header('store: only a seat stored without an id token takes a sign-in unchecked');
{
  await storeSeat('legacy', undefined);
  const creds = await completeAddCodexAccount('legacy', 'code-B', 'verifier', { reauth: true });
  check('a seat stored without an id token takes the sign-in', (await loadCodexAccount('legacy'))?.accessToken === creds.accessToken);
}

header('store: a failed exchange or a missing seat writes nothing');
{
  await storeSeat('work', 'acct-A');
  const raw = await readRaw('work');
  const bad = await rejects(completeAddCodexAccount('work', 'code-wrong', 'verifier', { reauth: true }));
  check('a refused exchange throws', /exchange failed/.test(bad?.message ?? ''), bad?.message);
  check('and the seat is as it was', (await readRaw('work')) === raw);
  const partial = await rejects(completeAddCodexAccount('work', 'code-partial', 'verifier', { reauth: true }));
  check('a 200 without a refresh token throws, naming fields only', /missing required fields/.test(partial?.message ?? '') && !/at-partial/.test(partial?.message ?? ''), partial?.message);
  check('and the seat is byte for byte as it was', (await readRaw('work')) === raw);
  const huge = await rejects(completeAddCodexAccount('work', 'code-huge', 'verifier', { reauth: true }));
  check('a lifetime that ends past the last date throws, naming fields only', /missing required fields/.test(huge?.message ?? '') && !/at-huge/.test(huge?.message ?? ''), huge?.message);
  check('and leaves the seat byte for byte', (await readRaw('work')) === raw);
  const gone = await rejects(completeAddCodexAccount('ghost', 'code-A', 'verifier', { reauth: true }));
  check('no seat under the alias is a missing-seat error', gone instanceof CodexReauthSeatMissingError && gone.alias === 'ghost', String(gone));
  check('and no seat is created', (await readRaw('ghost')) === null);
}

header('store: another process holding the seat file\'s lock is waited for');
{
  // Another dario process (`dario codex remove`, or a refresh) holds <seat>.json.lock and removes the
  // seat while the sign-in waits on it: the sign-in must find no seat, not recreate it.
  await storeSeat('work', 'acct-A');
  const lock = `${seatPath('work')}.lock`;
  await writeFile(lock, '');
  const pending = rejects(completeAddCodexAccount('work', 'code-A', 'verifier', { reauth: true }));
  await new Promise((r) => setTimeout(r, 300));
  await rm(seatPath('work'));
  await rm(lock);
  const gone = await pending;
  check('a sign-in that waited out a removal in another process finds no seat', gone instanceof CodexReauthSeatMissingError, String(gone));
  check('and does not bring the seat back', (await readRaw('work')) === null);

  // A refresh of the old sign-in waits on the lock before its token request, so a lock that stays held
  // stops it before a token is rotated; when another process signed the seat in again meanwhile, the
  // refresh's result does not replace the new sign-in.
  const old = await storeSeat('work', 'acct-A');
  refreshStatus = 200;
  await writeFile(lock, '');
  const before = refreshes;
  const refreshing = refreshCodexAccount(old);
  await new Promise((r) => setTimeout(r, 300));
  check('no token request while the lock is held', refreshes === before);
  const relogin = { ...old, accessToken: 'at-other-process', refreshToken: 'rt-other-process', expiresAt: Date.now() + 3_600_000, grantedAt: Date.now() };
  await writeFile(seatPath('work'), JSON.stringify(relogin, null, 2));
  await rm(lock);
  const kept = await refreshing;
  refreshStatus = 401;
  check('the refresh answers with the new sign-in', kept.accessToken === 'at-other-process', JSON.stringify(kept));
  check('and the file still holds it', (await loadCodexAccount('work'))?.refreshToken === 'rt-other-process');
}

header('store: without reauth an add is still a plain add');
{
  const creds = await completeAddCodexAccount('fresh', 'code-B', 'verifier');
  check('a new alias is stored', (await loadCodexAccount('fresh'))?.accessToken === creds.accessToken);
}

// --- admin API --------------------------------------------------------------------
const TOKEN = 's3cret-admin-token';
function mockReq(method, url, headers = {}, bodyObj = undefined) {
  const r = new EventEmitter();
  r.method = method; r.url = url; r.headers = headers; r.destroy = () => {};
  r.socket = { remoteAddress: '127.0.0.1' };
  setImmediate(() => {
    if (bodyObj !== undefined) r.emit('data', Buffer.from(JSON.stringify(bodyObj)));
    r.emit('end');
  });
  return r;
}
function mockRes() {
  return {
    statusCode: 0, headers: null, body: '', ended: false,
    writeHead(s, h) { this.statusCode = s; this.headers = h; return this; },
    end(b) { this.body = b || ''; this.ended = true; return this; },
  };
}
const audit = [];
let codexChanged = 0;
const deps = {
  adminTokenBuf: Buffer.from(TOKEN),
  audit: (e) => audit.push(e),
  onCodexAccountsChanged: async () => { codexChanged++; },
};
async function call(method, url, body) {
  const req = mockReq(method, url, { authorization: `Bearer ${TOKEN}` }, body);
  const res = mockRes();
  await handleAdminRequest(req, res, url, deps);
  let json = null;
  try { json = JSON.parse(res.body); } catch { /* not json */ }
  return { status: res.statusCode, json };
}

header('admin: start');
{
  _resetAdminStateForTest();
  await storeSeat('work', 'acct-A');
  const plain = await call('POST', '/admin/codex/login/start', { alias: 'work' });
  check('a start for a stored seat without reauth is still 409', plain.status === 409, JSON.stringify(plain.json));
  check('and the 409 names reauth', /"reauth": true/.test(plain.json?.error ?? ''), plain.json?.error);
  const noAlias = await call('POST', '/admin/codex/login/start', { reauth: true });
  check('reauth without an alias is 400', noAlias.status === 400 && /alias/.test(noAlias.json?.error ?? ''), JSON.stringify(noAlias.json));
  const missing = await call('POST', '/admin/codex/login/start', { alias: 'ghost', reauth: true });
  check('reauth for an alias with no seat is 404', missing.status === 404, JSON.stringify(missing.json));
  const ok = await call('POST', '/admin/codex/login/start', { alias: 'work', reauth: true });
  check('reauth for a stored seat starts a login', ok.status === 200 && ok.json?.alias === 'work' && /^https:\/\//.test(ok.json?.authorize_url ?? ''), JSON.stringify(ok.json));
  check('its instructions do not ask the complete call to repeat the flag', !/reauth/.test(ok.json?.instructions ?? ''), ok.json?.instructions);
}

header('admin: complete takes the operation from the pending login');
{
  const raw = await readRaw('work');
  const contra = await call('POST', '/admin/codex/login/complete', { alias: 'work', code: 'code-A', reauth: false });
  check('a complete that names the other operation is 409', contra.status === 409 && /signs the stored seat in again/.test(contra.json?.error ?? ''), JSON.stringify(contra.json));
  check('and leaves the seat alone', (await readRaw('work')) === raw);
  const mismatch = await call('POST', '/admin/codex/login/complete', { alias: 'work', code: 'code-B' });
  check('that 409 left the login pending: a sign-in for another account then answers 409 of its own', mismatch.status === 409 && /another ChatGPT account/.test(mismatch.json?.error ?? ''), JSON.stringify(mismatch.json));
  check('and leaves the seat alone', (await readRaw('work')) === raw);
  check('the refusal is audited with its status', audit.some((e) => e.action === 'login_complete' && e.ok === false && e.status === 409 && e.engine === 'codex'));
  check('the pending login was spent by the attempt', (await call('POST', '/admin/codex/login/complete', { alias: 'work', code: 'code-A' })).status === 410);

  await call('POST', '/admin/codex/login/start', { alias: 'work', reauth: true });
  const unconfirmed = await call('POST', '/admin/codex/login/complete', { alias: 'work', code: 'code-none' });
  check('a sign-in that cannot confirm the seat is 409 too', unconfirmed.status === 409 && /could not be confirmed/.test(unconfirmed.json?.error ?? ''), JSON.stringify(unconfirmed.json));
  check('and leaves the seat alone', (await readRaw('work')) === raw);

  await call('POST', '/admin/codex/login/start', { alias: 'work', reauth: true });
  const changedBefore = codexChanged;
  const ok = await call('POST', '/admin/codex/login/complete', { alias: 'work', code: 'code-A' });
  check('the same account signs the seat in again, the complete naming no operation', ok.status === 200 && ok.json?.status === 'reauthenticated' && ok.json?.alias === 'work', JSON.stringify(ok.json));
  check('the new tokens are on disk', /^at-new-A-/.test((await loadCodexAccount('work'))?.accessToken ?? ''));
  check('the proxy was told', codexChanged === changedBefore + 1);

  // The seat goes between start and complete (a `dario codex remove`, or a removal synced from a peer),
  // and the complete repeats no flag: it must not turn into an add.
  await call('POST', '/admin/codex/login/start', { alias: 'work', reauth: true });
  await rm(seatPath('work'));
  const vanished = await call('POST', '/admin/codex/login/complete', { alias: 'work', code: 'code-A' });
  check('a seat removed before a complete with no flag is 404', vanished.status === 404 && /no codex account "work"/.test(vanished.json?.error ?? ''), JSON.stringify(vanished.json));
  check('and nothing is written under the alias', (await readRaw('work')) === null);
  await storeSeat('work', 'acct-A');
  const after = await call('POST', '/admin/codex/login/complete', { alias: 'work', code: 'code-A' });
  check('the 404 did not use up the pending login', after.status === 200 && after.json?.status === 'reauthenticated', JSON.stringify(after.json));

  // An add login stays an add.
  const add = await call('POST', '/admin/codex/login/start', { alias: 'newseat' });
  check('a plain start for a free alias', add.status === 200, JSON.stringify(add.json));
  const asReauth = await call('POST', '/admin/codex/login/complete', { alias: 'newseat', code: 'code-B', reauth: true });
  check('a complete that asks an add login for a sign-in again is 409', asReauth.status === 409 && /adds a codex account/.test(asReauth.json?.error ?? ''), JSON.stringify(asReauth.json));
  check('and writes nothing', (await readRaw('newseat')) === null);
  const added = await call('POST', '/admin/codex/login/complete', { alias: 'newseat', code: 'code-B' });
  check('the login, still pending, completes as an add', added.status === 200 && added.json?.status === 'added', JSON.stringify(added.json));
}

header('admin: a sign-in again takes the listed name, as the CLI does');
{
  _resetAdminStateForTest();
  // The admin API judges a sign-in again by the stored names, as `dario codex add --force-reauth` does:
  // `caseseat` is refused for the seat listed as CaseSeat on both kinds of volume, and CaseSeat starts.
  await storeSeat('CaseSeat', 'acct-A');
  const raw = await readRaw('CaseSeat');
  const other = await call('POST', '/admin/codex/login/start', { alias: 'caseseat', reauth: true });
  check('a start under another spelling is refused', other.status === 404, JSON.stringify(other.json));
  if (foldsCase) check('and names the spelling the seat is listed under', String(other.json?.error).includes('listed as "CaseSeat"'), JSON.stringify(other.json));
  const start = await call('POST', '/admin/codex/login/start', { alias: 'CaseSeat', reauth: true });
  check('a start under the listed name is taken', start.status === 200, JSON.stringify(start.json));
  const done = await call('POST', '/admin/codex/login/complete', { alias: 'CaseSeat', code: 'code-A' });
  check('and completes as a sign-in again of that seat', done.status === 200 && done.json?.status === 'reauthenticated' && done.json?.alias === 'CaseSeat', JSON.stringify(done.json));
  check('its file keeps its listed name', (await readdir(seatsDir)).includes('CaseSeat.json') && (await readRaw('CaseSeat')) !== raw);
  await rm(seatPath('CaseSeat'));
  _resetAdminStateForTest();
}

header('admin: a sign-in again is never published to the shared service');
{
  _resetAdminStateForTest();
  const puts = [];
  deps.sharedLogins = {
    put: async (engine, alias, login) => { puts.push({ engine, alias, fields: Object.keys(login) }); return 'stored'; },
    get: async () => null,
    remove: async () => true,
    aliases: async () => [],
  };
  await storeSeat('work', 'acct-A');
  const r = await call('POST', '/admin/codex/login/start', { alias: 'work', reauth: true });
  check('a sign-in again starts', r.status === 200, JSON.stringify(r.json));
  check('and is not published', puts.length === 0, JSON.stringify(puts));
  check('its instructions say to complete it on this instance', /on this instance/.test(r.json?.instructions ?? ''), r.json?.instructions);
  const done = await call('POST', '/admin/codex/login/complete', { alias: 'work', code: 'code-A' });
  check('it completes here as a sign-in again while the service holds none', done.status === 200 && done.json?.status === 'reauthenticated', JSON.stringify(done.json));
  const plain = await call('POST', '/admin/codex/login/start', { alias: 'other' });
  check('an add is still published', plain.status === 200 && puts.length === 1 && puts[0].alias === 'other', JSON.stringify(puts));

  // An add for the alias is still pending on the service (started before the seat existed); the sign-in
  // again started here is the one its redirect completes.
  deps.sharedLogins.get = async () => ({ codeVerifier: 'add-verifier', state: 'add-state', expiresAt: Date.now() + 600_000 });
  const again = await call('POST', '/admin/codex/login/start', { alias: 'work', reauth: true });
  const state = new URL(again.json?.authorize_url ?? 'http://x/').searchParams.get('state');
  const redirect = `http://localhost:1455/auth/callback?code=code-A&state=${state}`;
  const local = await call('POST', '/admin/codex/login/complete', { alias: 'work', code: redirect });
  check('a pending add on the service does not hide the sign-in again started here', local.status === 200 && local.json?.status === 'reauthenticated', JSON.stringify(local.json));
  delete deps.sharedLogins;
  _resetAdminStateForTest();
}

// --- the CLI --------------------------------------------------------------------
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
/** Run the CLI as a child (async, so the stub in this process can answer it), feeding `input` to the prompt. */
function runCli(argv, input = '') {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...argv], {
      env: { PATH: process.env.PATH ?? '', HOME: tmpHome, USERPROFILE: tmpHome, DARIO_CODEX_TOKEN_URL: TOKEN_URL, NO_COLOR: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.end(input);
  });
}

header('cli: the dead end from #2019 now names the flag');
{
  await storeSeat('work', 'acct-A');
  const r = await runCli(['codex', 'add', 'work'], '');
  check('codex add on a stored alias still exits 1', r.code === 1, r.stderr);
  check('and says how to sign it in again', r.stderr.includes('dario codex add work --force-reauth'), r.stderr);
  const none = await runCli(['codex', 'add', 'ghost', '--force-reauth'], '');
  check('--force-reauth for an alias with no seat exits 1', none.code === 1 && /No Codex account "ghost" to sign in again/.test(none.stderr), none.stderr);
  check('and creates nothing', (await readRaw('ghost')) === null);
}

header('cli: --force-reauth signs the seat in again');
{
  await storeSeat('work', 'acct-A');
  const r = await runCli(['codex', 'add', '--force-reauth', 'work'], 'code-A\n');
  check('exits 0 with the flag before the name', r.code === 0, r.stderr + r.stdout);
  check('says it signed the seat in again', /Signed Codex account "work" in again/.test(r.stdout), r.stdout);
  check('without the cannot-compare note', !/could not be compared/.test(r.stdout));
  check('the new tokens are on disk', /^at-new-A-/.test((await loadCodexAccount('work'))?.accessToken ?? ''));

  const raw = await readRaw('work');
  const bad = await runCli(['codex', 'add', 'work', '--force-reauth'], 'code-B\n');
  check('another account exits 1', bad.code === 1, bad.stdout);
  check('and says what was refused and the way to swap accounts', /another ChatGPT account/.test(bad.stderr) && bad.stderr.includes('dario codex remove work') && bad.stderr.includes('dario codex add work'), bad.stderr);
  check('and leaves the seat alone', (await readRaw('work')) === raw);

  await storeSeat('legacy', undefined);
  const legacy = await runCli(['codex', 'add', 'legacy', '--force-reauth'], 'code-A\n');
  check('a seat stored without an id token is signed in and says it could not compare', legacy.code === 0 && /could not be compared/.test(legacy.stdout), legacy.stdout + legacy.stderr);
}

header('cli: dario add altman --force-reauth takes the default name');
{
  await storeSeat('altman', 'acct-B');
  const r = await runCli(['add', 'altman', '--force-reauth'], 'code-B\n');
  check('the flag is not read as the name', r.code === 0 && /Signed Codex account "altman" in again/.test(r.stdout), r.stdout + r.stderr);
  check('the altman seat holds the new tokens', /^at-new-B-/.test((await loadCodexAccount('altman'))?.accessToken ?? ''));
  check('no seat was made under the flag', (await readRaw('--force-reauth')) === null);
}

stub.close();
await rm(tmpHome, { recursive: true, force: true }).catch(() => {});
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
