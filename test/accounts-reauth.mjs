#!/usr/bin/env node
/**
 * test/accounts-reauth.mjs
 *
 * Signing a stored Claude seat in again in place (#2019): `dario accounts add
 * <alias> --force-reauth`. `dario accounts add` refused an alias that exists,
 * and `dario doctor` told the operator to re-grant with it all the same.
 *
 * The rule under test: the stored credentials are replaced only by a completed
 * sign-in, only while the seat is still stored, and only by the same Claude
 * account (the OAuth profile's account uuid) when both sides know it. The seat
 * keeps its client identity. Anything refused leaves the file byte for byte.
 *
 * The grant path (completeAddAccount) runs in this process with fetch stubbed;
 * the CLI's own checks run as a child process and stop before any request.
 * Nothing leaves the machine.
 */
import { spawn } from 'node:child_process';
import { scryptSync } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  OK ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); }
};
const header = (n) => console.log(`\n=== ${n} ===`);

// The temp home must be in place before accounts and oauth are imported.
const home = await mkdtemp(join(tmpdir(), 'dario-accounts-reauth-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
// The login mirror reads the stored credentials: dario's own file only, never Claude Code's or the OS keychain,
// which belong to the user and not to the temp home.
process.env.DARIO_IGNORE_CC_CREDENTIALS = '1';
const accountsDir = join(home, '.dario', 'accounts');
await mkdir(accountsDir, { recursive: true });

// The code names the account the sign-in is for (code-A, code-B); anything else is refused. The profile
// lookup answers for the access token the exchange gave out, or 404 when `profileDown` is set.
const ACCOUNTS = {
  A: { uuid: 'uuid-A', email: 'alice@example.com' },
  B: { uuid: 'uuid-B', email: 'bob@example.com' },
};
let exchanges = 0;
let refreshes = 0;
let refreshOk = false;
let profileDown = false;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, init) => {
  const u = String(url);
  const body = typeof init?.body === 'string' ? init.body : '';
  if (body.includes('grant_type=refresh_token') || body.includes('"grant_type":"refresh_token"')) {
    refreshes++;
    if (refreshOk) return json(200, { access_token: `at-refreshed-${refreshes}`, refresh_token: `rt-refreshed-${refreshes}`, expires_in: 8 * 3600 });
    return json(400, { error: 'invalid_grant' });
  }
  if (body.includes('authorization_code')) {
    exchanges++;
    // code-partial: a 200 that lacks the refresh token.
    if (body.includes('"code":"code-partial"')) return json(200, { access_token: `at-partial-${exchanges}`, expires_in: 8 * 3600 });
    // code-huge: a 200 whose lifetime ends past the last Date.
    if (body.includes('"code":"code-huge"')) return json(200, { access_token: `at-huge-${exchanges}`, refresh_token: `rt-huge-${exchanges}`, expires_in: 1e308 });
    const who = /"code":"code-(A|B)"/.exec(body)?.[1];
    if (!who) return json(400, { error: 'invalid_grant' });
    return json(200, { access_token: `at-new-${who}-${exchanges}`, refresh_token: `rt-new-${who}-${exchanges}`, expires_in: 8 * 3600, scope: 'user:inference user:profile' });
  }
  if (u.endsWith('/api/oauth/profile')) {
    const who = /^Bearer at-new-(A|B)-/.exec(init?.headers?.Authorization ?? '')?.[1];
    if (profileDown || !who) return json(404, {});
    return json(200, { account: { uuid: ACCOUNTS[who].uuid, email: ACCOUNTS[who].email }, organization: { uuid: `org-${who}` } });
  }
  return json(404, {});
};

const { completeAddAccount, loadAccount, refreshAccountToken, flushSeatTokens, backfillIdentity, AccountReauthMismatchError, AccountReauthSeatMissingError, AccountReauthUnconfirmedError } = await import('../dist/accounts.js');
const { _clearCredentialsCacheForTest } = await import('../dist/oauth.js');
const { _setAccountWriteHookForTest } = await import('../dist/accounts.js');
const { resyncLoginFromCredentialsIfStale, mirrorLoginToCredentials } = await import('../dist/accounts.js');

const seatPath = (alias) => join(accountsDir, `${alias}.json`);
const readRaw = (alias) => readFile(seatPath(alias), 'utf-8').catch(() => null);
/** A stored seat whose refresh token died: an expired token, an identity of its own, and (unless null) its account. */
async function storeSeat(alias, who) {
  const creds = {
    alias,
    accessToken: `at-old-${alias}`,
    refreshToken: `rt-old-${alias}`,
    expiresAt: Date.now() - 60_000,
    scopes: ['user:inference'],
    deviceId: `device-${alias}`,
    accountUuid: `client-${alias}`,
    identityFrom: 'generated',
    grantedAt: Date.now() - 20 * 86_400_000,
    organizationId: 'org-old',
    ...(who ? { accountId: ACCOUNTS[who].uuid, accountEmail: ACCOUNTS[who].email } : {}),
  };
  await writeFile(seatPath(alias), JSON.stringify(creds, null, 2));
  return creds;
}
const reauth = (alias, code) => completeAddAccount(alias, code, 'verifier', 'state', { reauth: true });
const sha = (s) => scryptSync(s, 'dario replaced refresh token', 32).toString('hex');
const rejects = async (p) => { try { await p; return null; } catch (err) { return err; } };

header('the same account replaces the credentials and keeps the seat\'s identity');
{
  const old = await storeSeat('work', 'A');
  const before = Date.now();
  const creds = await reauth('work', 'code-A');
  const disk = await loadAccount('work');
  check('the new tokens are on disk', disk?.accessToken === creds.accessToken && /^at-new-A-/.test(disk.accessToken) && /^rt-new-A-/.test(disk.refreshToken), JSON.stringify(disk));
  check('the client identity is the seat\'s own', disk?.deviceId === old.deviceId && disk.accountUuid === old.accountUuid && disk.identityFrom === 'generated');
  check('a new grant restarts the clock', disk?.grantedAt >= before && disk.grantedAt > old.grantedAt);
  check('the account and organization are the new profile\'s', disk?.accountId === 'uuid-A' && disk.accountEmail === 'alice@example.com' && disk.organizationId === 'org-A');
  check('the granted scopes are stored', disk?.scopes?.join(' ') === 'user:inference user:profile');
}

header('another account is refused and nothing changes');
{
  await storeSeat('work', 'A');
  const raw = await readRaw('work');
  const err = await rejects(reauth('work', 'code-B'));
  check('a mismatch error naming the alias', err instanceof AccountReauthMismatchError && err.alias === 'work', String(err));
  check('carrying both emails for the CLI to mask', err?.heldEmail === 'alice@example.com' && err?.signedInEmail === 'bob@example.com');
  check('the file is byte for byte as it was', (await readRaw('work')) === raw);
}

header('only a seat stored before its account was recorded takes a sign-in unchecked');
{
  await storeSeat('legacy', null);
  const creds = await reauth('legacy', 'code-B');
  check('a seat stored before its account was recorded takes the sign-in', (await loadAccount('legacy'))?.accessToken === creds.accessToken);

  await storeSeat('work', 'A');
  const raw = await readRaw('work');
  profileDown = true;
  const blind = await rejects(reauth('work', 'code-A'));
  profileDown = false;
  check('a profile that could not be read is refused for a seat that records its account', blind instanceof AccountReauthUnconfirmedError && blind.alias === 'work' && blind.heldEmail === 'alice@example.com', String(blind));
  check('and the file is byte for byte as it was', (await readRaw('work')) === raw);
  const again = await reauth('work', 'code-A');
  check('the same sign-in goes through once the profile answers', (await loadAccount('work'))?.accessToken === again.accessToken);
}

header('a failed exchange or a missing seat writes nothing');
{
  await storeSeat('work', 'A');
  const raw = await readRaw('work');
  const bad = await rejects(reauth('work', 'code-wrong'));
  check('a refused exchange throws', /Token exchange failed \(400\)/.test(bad?.message ?? ''), bad?.message);
  check('and the seat is as it was', (await readRaw('work')) === raw);
  const partial = await rejects(reauth('work', 'code-partial'));
  check('a 200 without a refresh token throws, naming fields only', /without a usable token pair/.test(partial?.message ?? '') && !/at-partial/.test(partial?.message ?? ''), partial?.message);
  check('and the seat is byte for byte as it was', (await readRaw('work')) === raw);
  const huge = await rejects(reauth('work', 'code-huge'));
  check('a lifetime that ends past the last date throws, naming fields only', /without a usable token pair/.test(huge?.message ?? '') && !/at-huge/.test(huge?.message ?? ''), huge?.message);
  check('and leaves the seat byte for byte', (await readRaw('work')) === raw);
  const gone = await rejects(reauth('ghost', 'code-A'));
  check('no seat under the alias is a missing-seat error', gone instanceof AccountReauthSeatMissingError && gone.alias === 'ghost', String(gone));
  check('and no seat is created', (await readRaw('ghost')) === null);
}

header('another process holding the account file\'s lock is waited for');
{
  // Another dario process holds <alias>.json.lock and removes the seat while the sign-in waits on it.
  await storeSeat('work', 'A');
  const lock = `${seatPath('work')}.lock`;
  await writeFile(lock, '');
  const pending = rejects(reauth('work', 'code-A'));
  await new Promise((r) => setTimeout(r, 300));
  await rm(seatPath('work'));
  await rm(lock);
  const gone = await pending;
  check('a sign-in that waited out a removal in another process finds no seat', gone instanceof AccountReauthSeatMissingError, String(gone));
  check('and does not bring the seat back', (await readRaw('work')) === null);

  // A refresh of the old grant waits on the lock before its token request, so a lock that stays held
  // stops it before a token is rotated; when another process signed the seat in again meanwhile, the
  // refreshed old grant does not replace the new one.
  const old = await storeSeat('work', 'A');
  refreshOk = true;
  await writeFile(lock, '');
  const before = refreshes;
  const refreshing = refreshAccountToken(old);
  await new Promise((r) => setTimeout(r, 300));
  check('no token request while the lock is held', refreshes === before);
  const regrant = { ...old, accessToken: 'at-other-process', refreshToken: 'rt-other-process', expiresAt: Date.now() + 8 * 3_600_000, grantedAt: Date.now() };
  await writeFile(seatPath('work'), JSON.stringify(regrant, null, 2));
  await rm(lock);
  const kept = await refreshing;
  refreshOk = false;
  check('the refresh answers with the new grant', kept.accessToken === 'at-other-process', JSON.stringify(kept));
  check('and the file still holds it', (await loadAccount('work'))?.refreshToken === 'rt-other-process');


  // The same grant on the file takes the refresh, as before.
  const same = await storeSeat('work', 'A');
  refreshOk = true;
  const refreshed = await refreshAccountToken(same);
  refreshOk = false;
  check('a refresh of the grant on file is stored', (await loadAccount('work'))?.refreshToken === refreshed.refreshToken && /^rt-refreshed-/.test(refreshed.refreshToken), JSON.stringify(refreshed));

  // A removal in another process during the token request is not undone by the refresh.
  const doomed = await storeSeat('work', 'A');
  refreshOk = true;
  const gate = globalThis.fetch;
  let release, entered;
  const held = new Promise((r) => { release = r; });
  const atRequest = new Promise((r) => { entered = r; });
  globalThis.fetch = async (url, init) => {
    if (String(init?.body ?? '').includes('refresh_token')) { entered(); await held; }
    return gate(url, init);
  };
  const refreshing2 = refreshAccountToken(doomed);
  // The removal lands while the token request is out, after the refresh saw the seat stored.
  await atRequest;
  await writeFile(lock, '');
  await rm(seatPath('work'));
  await rm(lock);
  release();
  const fresh = await refreshing2;
  globalThis.fetch = gate;
  refreshOk = false;
  check('a refresh whose seat was removed during its token request still answers', /^at-refreshed-/.test(fresh.accessToken), JSON.stringify(fresh));
  check('and does not bring the seat back', (await readRaw('work')) === null);
}

header('the login seat signed in again survives a restart, over an undated grant that expires later');
{
  // A login seat from before grant times, and credentials.json holding the same old tokens, expiring after the new sign-in will.
  const legacy = await storeSeat('login', null);
  delete legacy.grantedAt;
  legacy.expiresAt = Date.now() + 20 * 3_600_000;
  await writeFile(seatPath('login'), JSON.stringify(legacy, null, 2));
  const credsPath = join(home, '.dario', 'credentials.json');
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: legacy.accessToken, refreshToken: legacy.refreshToken, expiresAt: legacy.expiresAt, scopes: legacy.scopes } }, null, 2));
  _clearCredentialsCacheForTest();
  const fresh = await reauth('login', 'code-A');
  _clearCredentialsCacheForTest();
  const mirrored = JSON.parse(await readFile(credsPath, 'utf-8')).claudeAiOauth;
  check('the sign-in again is mirrored to credentials.json', mirrored.refreshToken === fresh.refreshToken);
  const resync = await resyncLoginFromCredentialsIfStale();
  const after = await loadAccount('login');
  check('the restart keeps the sign-in again and its account', resync !== 'resynced' && after?.refreshToken === fresh.refreshToken && after?.accountId === 'uuid-A', String(resync));
  // The source still holds the old grant's token, expiring later, as Claude Code's own store
  // (read by expiry) or a mirror the freshness check kept can. dario's file stands in for it,
  // so the test never reads this machine's Claude Code file or keychain.
  const oldGrant = { claudeAiOauth: { accessToken: legacy.accessToken, refreshToken: legacy.refreshToken, expiresAt: legacy.expiresAt, scopes: legacy.scopes } };
  await writeFile(credsPath, JSON.stringify(oldGrant, null, 2));
  _clearCredentialsCacheForTest();
  const withOld = await resyncLoginFromCredentialsIfStale();
  const afterOld = await loadAccount('login');
  check('a restart reading the old grant\'s later-expiring token keeps the sign-in again', withOld === 'creds-stale' && afterOld?.refreshToken === fresh.refreshToken && afterOld?.accountId === 'uuid-A', String(withOld));
  // A day later both access tokens have expired: the seat's refresh token is the one kept.
  await writeFile(seatPath('login'), JSON.stringify({ ...afterOld, expiresAt: Date.now() - 2 * 3_600_000 }, null, 2));
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { ...oldGrant.claudeAiOauth, expiresAt: Date.now() - 60_000 } }, null, 2));
  _clearCredentialsCacheForTest();
  const bothExpired = await resyncLoginFromCredentialsIfStale();
  const afterBoth = await loadAccount('login');
  check('once both access tokens have expired the seat keeps the refresh token of the sign-in again', bothExpired === 'creds-stale' && afterBoth?.refreshToken === fresh.refreshToken && afterBoth?.accountId === 'uuid-A', String(bothExpired));
  // Between the two expiries: the seat has expired, the old grant's token has not.
  const seatRaw = await readFile(seatPath('login'), 'utf-8');
  check('the seat records a hash of the refresh token it replaced, not the token', JSON.stringify(afterBoth?.replacedRefreshTokenHashes) === JSON.stringify([sha(legacy.refreshToken)]) && !seatRaw.includes(legacy.refreshToken));
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { ...oldGrant.claudeAiOauth, expiresAt: Date.now() + 11 * 3_600_000 } }, null, 2));
  _clearCredentialsCacheForTest();
  const between = await resyncLoginFromCredentialsIfStale();
  const afterBetween = await loadAccount('login');
  check('between the two expiries the replaced token does not come back', between === 'creds-stale' && afterBetween?.refreshToken === fresh.refreshToken && afterBetween?.accountId === 'uuid-A', String(between));
  // Claude Code's own token never has a grant time: a fresh one is taken over an expired dated seat.
  await writeFile(seatPath('login'), JSON.stringify({ ...after, expiresAt: Date.now() - 60_000 }, null, 2));
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-new-A-cc', refreshToken: 'rt-cc-fresh', expiresAt: Date.now() + 8 * 3_600_000, scopes: ['user:inference'] } }, null, 2));
  _clearCredentialsCacheForTest();
  const fromCc = await resyncLoginFromCredentialsIfStale();
  check('a fresh undated token in credentials.json still replaces an expired dated seat', fromCc === 'resynced' && (await loadAccount('login'))?.refreshToken === 'rt-cc-fresh', String(fromCc));
  await rm(seatPath('login'));
  await rm(credsPath);
  _clearCredentialsCacheForTest();
}

header('a second sign-in again still refuses the first one\'s old token; a seat never signed in again imports as before');
{
  const credsPath = join(home, '.dario', 'credentials.json');
  const legacy = await storeSeat('login', null);
  delete legacy.grantedAt;
  legacy.expiresAt = Date.now() + 20 * 3_600_000;
  await writeFile(seatPath('login'), JSON.stringify(legacy, null, 2));
  const first = await reauth('login', 'code-A');
  const second = await reauth('login', 'code-A');
  const seat = await loadAccount('login');
  check('the seat holds both replaced tokens\' hashes', JSON.stringify(seat?.replacedRefreshTokenHashes) === JSON.stringify([sha(legacy.refreshToken), sha(first.refreshToken)]));
  // The second grant has expired; Claude Code still holds the original token, valid for hours.
  await writeFile(seatPath('login'), JSON.stringify({ ...seat, expiresAt: Date.now() - 60_000 }, null, 2));
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: legacy.accessToken, refreshToken: legacy.refreshToken, expiresAt: Date.now() + 11 * 3_600_000, scopes: legacy.scopes } }, null, 2));
  _clearCredentialsCacheForTest();
  const r = await resyncLoginFromCredentialsIfStale();
  check('the original token does not come back after two sign-ins again', r === 'creds-stale' && (await loadAccount('login'))?.refreshToken === second.refreshToken, String(r));

  // A dated login seat that was never signed in again: a later-expiring Claude Code login is taken, as before.
  const plain = await storeSeat('login', 'A');
  await writeFile(seatPath('login'), JSON.stringify({ ...plain, grantedAt: Date.now() - 3_600_000, expiresAt: Date.now() + 3_600_000 }, null, 2));
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-new-A-cc2', refreshToken: 'rt-cc-other', expiresAt: Date.now() + 8 * 3_600_000, scopes: ['user:inference'] } }, null, 2));
  _clearCredentialsCacheForTest();
  const plainR = await resyncLoginFromCredentialsIfStale();
  check('a seat never signed in again takes a later-expiring Claude Code login', plainR === 'resynced' && (await loadAccount('login'))?.refreshToken === 'rt-cc-other', String(plainR));
  await rm(seatPath('login'));
  await rm(credsPath);
  _clearCredentialsCacheForTest();
}

header('a sign-in again that lands while the startup resync reads credentials is not overwritten');
{
  const credsPath = join(home, '.dario', 'credentials.json');
  const old = await storeSeat('login', null);
  delete old.grantedAt;
  old.expiresAt = Date.now() + 3_600_000;
  await writeFile(seatPath('login'), JSON.stringify(old, null, 2));
  // The other store holds the same grant's refresh token, with another access token expiring later.
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-cc-same-grant', refreshToken: old.refreshToken, expiresAt: Date.now() + 20 * 3_600_000, scopes: old.scopes } }, null, 2));
  _clearCredentialsCacheForTest();
  let release, entered, once = true;
  const held = new Promise((r) => { release = r; });
  const atWrite = new Promise((r) => { entered = r; });
  _setAccountWriteHookForTest(async () => { if (once) { once = false; entered(); await held; } });
  const signing = reauth('login', 'code-A');
  await atWrite;
  const resyncing = resyncLoginFromCredentialsIfStale();
  await new Promise((r) => setTimeout(r, 50));
  release();
  const fresh = await signing;
  const r = await resyncing;
  _setAccountWriteHookForTest(null);
  const after = await loadAccount('login');
  // On a slow runner the sign-in again can mirror its token before the resync reads credentials: then they agree.
  check('the resync compares the seat the sign-in again wrote, and keeps it', (r === 'creds-stale' || r === 'in-sync') && after?.refreshToken === fresh.refreshToken && after?.accountId === 'uuid-A', String(r));
  await rm(seatPath('login'));
  await rm(credsPath);
  _clearCredentialsCacheForTest();
}

header('an identity backfill saves only over the tokens its profile was read with');
{
  const profileOf = (who) => json(200, { account: { uuid: ACCOUNTS[who].uuid, email: ACCOUNTS[who].email }, organization: { uuid: `org-${who}` } });
  // The seat is signed in again while the profile request is out.
  const legacy = await storeSeat('bf', null);
  const regrant = { ...legacy, accessToken: 'at-again', refreshToken: 'rt-again', grantedAt: legacy.grantedAt + 1_000 };
  const again = await backfillIdentity(legacy, async () => { await writeFile(seatPath('bf'), JSON.stringify(regrant, null, 2)); return profileOf('A'); });
  const after = JSON.parse((await readRaw('bf')) ?? '{}');
  check('a seat signed in again during the profile request keeps the new tokens', after.refreshToken === 'rt-again' && !after.accountId, JSON.stringify(after));
  check('and the backfill hands back what it was given', again.refreshToken === legacy.refreshToken && !again.accountId);
  // The seat is removed while the profile request is out.
  const doomed = await storeSeat('bf', null);
  await backfillIdentity(doomed, async () => { await rm(seatPath('bf')); return profileOf('A'); });
  check('a seat removed during the profile request is not brought back', (await readRaw('bf')) === null);
  // Nothing happens meanwhile: the account is learned and saved.
  const plain = await storeSeat('bf', null);
  const learned = await backfillIdentity(plain, async () => profileOf('A'));
  check('an unchanged seat learns its account', learned.accountId === 'uuid-A' && (await loadAccount('bf'))?.accountId === 'uuid-A');
  await rm(seatPath('bf'));
}

header('the shutdown flush does not write an old grant over a sign-in again');
{
  const regrant = await storeSeat('work', 'A');
  const raw = await readRaw('work');
  const oldSeat = { alias: 'work', accessToken: 'at-old-pool', refreshToken: 'rt-old-pool', expiresAt: regrant.expiresAt + 3_600_000, grantedAt: regrant.grantedAt - 1 };
  check('a seat on an older grant is not flushed', (await flushSeatTokens(oldSeat)) === false && (await readRaw('work')) === raw);
  const sameSeat = { ...oldSeat, grantedAt: regrant.grantedAt };
  check('the same grant with a later expiry is', (await flushSeatTokens(sameSeat)) === true && (await loadAccount('work'))?.refreshToken === 'rt-old-pool');
}

header('the login seat is mirrored to credentials.json like any grant on it');
{
  await storeSeat('login', 'A');
  _clearCredentialsCacheForTest();
  const creds = await reauth('login', 'code-A');
  const file = JSON.parse(await readFile(join(home, '.dario', 'credentials.json'), 'utf-8')).claudeAiOauth;
  check('credentials.json holds the new token', file?.accessToken === creds.accessToken && file.grantedAt === creds.grantedAt, JSON.stringify(file && Object.keys(file)));
}

header('the startup resync keeps the seat\'s account, so a later sign-in again is still checked');
{
  const credsPath = join(home, '.dario', 'credentials.json');
  const seat = await storeSeat('login', 'A');
  await writeFile(seatPath('login'), JSON.stringify({ ...seat, expiresAt: Date.now() + 3_600_000 }, null, 2));
  // Claude Code rotated the seat's token: same grant, later expiry.
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-new-A-rot', refreshToken: 'rt-cc-rotated', expiresAt: Date.now() + 8 * 3_600_000, scopes: ['user:inference'] } }, null, 2));
  _clearCredentialsCacheForTest();
  const r = await resyncLoginFromCredentialsIfStale();
  const after = await loadAccount('login');
  check('the rotation is taken and the account kept', r === 'resynced' && after?.refreshToken === 'rt-cc-rotated' && after?.accountId === 'uuid-A' && after?.accountEmail === 'alice@example.com', String(r));
  const other = await rejects(reauth('login', 'code-B'));
  check('a sign-in again for another account is still refused', other instanceof AccountReauthMismatchError && (await loadAccount('login'))?.refreshToken === 'rt-cc-rotated', String(other));

  // Claude Code signed in to account B: the token is taken under B, not labelled A.
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-new-B-cc', refreshToken: 'rt-cc-b', expiresAt: Date.now() + 9 * 3_600_000, scopes: ['user:inference'] } }, null, 2));
  _clearCredentialsCacheForTest();
  const toB = await resyncLoginFromCredentialsIfStale();
  const asB = await loadAccount('login');
  check('a newer login to another account is stored with that account', toB === 'resynced' && asB?.refreshToken === 'rt-cc-b' && asB?.accountId === 'uuid-B' && asB?.accountEmail === 'bob@example.com' && asB?.organizationId === 'org-B', String(toB));
  const backToA = await rejects(reauth('login', 'code-A'));
  check('then a sign-in again is checked against B', backToA instanceof AccountReauthMismatchError, String(backToA));

  // The profile cannot be read: the seat is left as it was.
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-unknown', refreshToken: 'rt-unknown', expiresAt: Date.now() + 10 * 3_600_000, scopes: ['user:inference'] } }, null, 2));
  _clearCredentialsCacheForTest();
  const unknown = await resyncLoginFromCredentialsIfStale();
  check('a newer token whose account cannot be read is not taken', unknown === 'unconfirmed' && (await loadAccount('login'))?.refreshToken === 'rt-cc-b', String(unknown));

  // Claude Code rotated the token while dario was stopped, and both access tokens have since expired.
  const stale = await loadAccount('login');
  await writeFile(seatPath('login'), JSON.stringify({ ...stale, expiresAt: Date.now() - 2 * 3_600_000 }, null, 2));
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-expired-cc', refreshToken: 'rt-cc-rotated-offline', expiresAt: Date.now() - 60_000, scopes: ['user:inference'] } }, null, 2));
  _clearCredentialsCacheForTest();
  const stub = globalThis.fetch;
  let refreshedWith = null;
  let refreshAnswer = 200;
  globalThis.fetch = async (url, init) => {
    const body = typeof init?.body === 'string' ? init.body : String(init?.body ?? '');
    if (body.includes('grant_type=refresh_token')) {
      refreshedWith = new URLSearchParams(body).get('refresh_token');
      if (refreshAnswer !== 200) return json(refreshAnswer, { error: 'invalid_grant' });
      return json(200, { access_token: 'at-new-B-refreshed', refresh_token: 'rt-b-refreshed', expires_in: 8 * 3600 });
    }
    return stub(url, init);
  };
  const recovered = await resyncLoginFromCredentialsIfStale();
  const seatAfter = await loadAccount('login');
  _clearCredentialsCacheForTest();
  const kept = JSON.parse(await readFile(credsPath, 'utf-8')).claudeAiOauth;
  check('the newer refresh token is refreshed and taken with its account', recovered === 'resynced' && refreshedWith === 'rt-cc-rotated-offline' && seatAfter?.refreshToken === 'rt-b-refreshed' && seatAfter?.accountId === 'uuid-B', String(recovered));
  check('and the refreshed pair is kept in credentials.json', kept?.refreshToken === 'rt-b-refreshed');

  // An expired older token is never refreshed: the seat is newer.
  refreshedWith = null;
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-old-cc', refreshToken: 'rt-old-cc', expiresAt: Date.now() - 4 * 3_600_000, scopes: ['user:inference'] } }, null, 2));
  _clearCredentialsCacheForTest();
  const older = await resyncLoginFromCredentialsIfStale();
  check('an older token than the seat is not refreshed', older === 'creds-stale' && refreshedWith === null, String(older));

  // The refresh fails: the seat is left as it was.
  refreshAnswer = 400;
  await writeFile(seatPath('login'), JSON.stringify({ ...seatAfter, expiresAt: Date.now() - 2 * 3_600_000 }, null, 2));
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-expired-2', refreshToken: 'rt-dead-cc', expiresAt: Date.now() - 60_000, scopes: ['user:inference'] } }, null, 2));
  _clearCredentialsCacheForTest();
  const failed = await resyncLoginFromCredentialsIfStale();
  check('a refresh that fails leaves the seat as it was', failed === 'unconfirmed' && (await loadAccount('login'))?.refreshToken === 'rt-b-refreshed', String(failed));

  // A refresh that answers without a refresh token writes nothing.
  refreshAnswer = 200;
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = String(init?.body ?? '');
    if (body.includes('grant_type=refresh_token')) return json(200, { access_token: 'at-new-B-partial', expires_in: 8 * 3600 });
    return fetchBefore(url, init);
  };
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-expired-3', refreshToken: 'rt-cc-3', expiresAt: Date.now() - 60_000, scopes: ['user:inference'] } }, null, 2));
  _clearCredentialsCacheForTest();
  const partial = await resyncLoginFromCredentialsIfStale();
  _clearCredentialsCacheForTest();
  check('a refresh answer without a refresh token is not stored anywhere', partial === 'unconfirmed' && (await loadAccount('login'))?.refreshToken === 'rt-b-refreshed' && JSON.parse(await readFile(credsPath, 'utf-8')).claudeAiOauth.refreshToken === 'rt-cc-3', String(partial));
  globalThis.fetch = fetchBefore;

  // A sign-in again started while the refresh answer is pending waits for the resync, then stands in both files.
  let answerRefresh;
  const refreshHeld = new Promise((r) => { answerRefresh = r; });
  let refreshAsked;
  const refreshSeen = new Promise((r) => { refreshAsked = r; });
  let refreshCount = 0;
  globalThis.fetch = async (url, init) => {
    const body = String(init?.body ?? '');
    if (body.includes('grant_type=refresh_token')) {
      refreshCount++;
      refreshAsked();
      await refreshHeld;
      return json(200, { access_token: 'at-new-B-late', refresh_token: 'rt-b-late', expires_in: 8 * 3600 });
    }
    return fetchBefore(url, init);
  };
  _clearCredentialsCacheForTest();
  const racing = resyncLoginFromCredentialsIfStale();
  await refreshSeen;
  const signing = reauth('login', 'code-B');
  answerRefresh();
  const raced = await racing;
  const signedIn = await signing;
  _clearCredentialsCacheForTest();
  const credsAfterRace = JSON.parse(await readFile(credsPath, 'utf-8')).claudeAiOauth;
  check('the sign-in again stays on the seat', raced === 'resynced' && (await loadAccount('login'))?.refreshToken === signedIn.refreshToken, String(raced));
  check('and in credentials.json', credsAfterRace.refreshToken === signedIn.refreshToken);

  // A lock left by a stopped process stops the refresh before any token is spent.
  const loginLock = `${seatPath('login')}.lock`;
  await writeFile(seatPath('login'), JSON.stringify({ ...(await loadAccount('login')), expiresAt: Date.now() - 2 * 3_600_000 }, null, 2));
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-expired-4', refreshToken: 'rt-cc-4', expiresAt: Date.now() - 60_000, scopes: ['user:inference'] } }, null, 2));
  _clearCredentialsCacheForTest();
  refreshCount = 0;
  await writeFile(loginLock, '');
  const waiting = resyncLoginFromCredentialsIfStale();
  await new Promise((r) => setTimeout(r, 300));
  check('no token request while another process holds the seat', refreshCount === 0);
  await rm(loginLock);
  const afterLock = await waiting;
  check('the refresh runs once the lock is let go', afterLock === 'resynced' && refreshCount === 1, String(afterLock));

  // A later-expiring login whose profile is being read: a sign-in again waits for it, then stands.
  let answerProfile;
  const profileHeld = new Promise((r) => { answerProfile = r; });
  let profileAsked;
  const profileSeen = new Promise((r) => { profileAsked = r; });
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/api/oauth/profile') && String(init?.headers?.Authorization ?? '').includes('at-new-B-ext')) {
      profileAsked();
      await profileHeld;
    }
    return fetchBefore(url, init);
  };
  await writeFile(credsPath, JSON.stringify({ claudeAiOauth: { accessToken: 'at-new-B-ext', refreshToken: 'rt-b-ext', expiresAt: Date.now() + 20 * 3_600_000, scopes: ['user:inference'] } }, null, 2));
  _clearCredentialsCacheForTest();
  const reading = resyncLoginFromCredentialsIfStale();
  await profileSeen;
  const signing2 = reauth('login', 'code-B');
  await new Promise((r) => setTimeout(r, 200));
  answerProfile();
  const read = await reading;
  const signedIn2 = await signing2;
  _clearCredentialsCacheForTest();
  check('a sign-in again during the profile read is not overwritten', read === 'resynced' && (await loadAccount('login'))?.refreshToken === signedIn2.refreshToken, String(read));
  check('and stands in credentials.json too', JSON.parse(await readFile(credsPath, 'utf-8')).claudeAiOauth.refreshToken === signedIn2.refreshToken);
  globalThis.fetch = stub;
  await rm(credsPath);
  _clearCredentialsCacheForTest();
}

header('a mirror of the login seat waits on its lock and never mirrors a grant the seat moved past');
{
  const credsPath = join(home, '.dario', 'credentials.json');
  const lock = `${seatPath('login')}.lock`;
  const seat = await storeSeat('login', 'A');
  const refreshed = { ...seat, accessToken: 'at-mirror-1', refreshToken: 'rt-mirror-1', expiresAt: Date.now() + 8 * 3_600_000 };
  await writeFile(seatPath('login'), JSON.stringify(refreshed, null, 2));
  const prior = { claudeAiOauth: { accessToken: seat.accessToken, refreshToken: seat.refreshToken, expiresAt: seat.expiresAt, scopes: seat.scopes } };
  await writeFile(credsPath, JSON.stringify(prior, null, 2));
  _clearCredentialsCacheForTest();
  await writeFile(lock, '');
  const pending = mirrorLoginToCredentials(refreshed);
  await new Promise((r) => setTimeout(r, 300));
  check('nothing is mirrored while another process holds the seat', JSON.parse(await readFile(credsPath, 'utf-8')).claudeAiOauth.refreshToken === seat.refreshToken);
  await rm(lock);
  check('then the seat\'s own token is mirrored', (await pending) === 'mirrored' && JSON.parse(await readFile(credsPath, 'utf-8')).claudeAiOauth.refreshToken === 'rt-mirror-1');

  // A sign-in again committed the seat while a refresh of the old grant was still to be mirrored.
  await writeFile(credsPath, JSON.stringify(prior, null, 2));
  _clearCredentialsCacheForTest();
  const fresh = await reauth('login', 'code-A');
  await writeFile(credsPath, JSON.stringify(prior, null, 2));
  _clearCredentialsCacheForTest();
  const late = { ...seat, accessToken: 'at-late', refreshToken: 'rt-late', expiresAt: Date.now() + 9 * 3_600_000 };
  const r = await mirrorLoginToCredentials(late);
  check('the old grant\'s refresh is not mirrored over the sign-in again', r === 'seat-newer' && JSON.parse(await readFile(credsPath, 'utf-8')).claudeAiOauth.refreshToken === seat.refreshToken, String(r));
  const undated = { ...seat, refreshToken: 'rt-mirror-1', expiresAt: Date.now() + 9 * 3_600_000 };
  delete undated.grantedAt;
  check('nor is an undated token, the one the sign-in again replaced', fresh.refreshToken !== 'rt-mirror-1' && (await mirrorLoginToCredentials(undated)) === 'seat-newer');
  await rm(credsPath);
  _clearCredentialsCacheForTest();
}

header('without reauth an add is still a plain add');
{
  const creds = await completeAddAccount('fresh', 'code-B', 'verifier', 'state');
  const disk = await loadAccount('fresh');
  check('a new alias is stored with an identity of its own', disk?.accessToken === creds.accessToken && typeof disk.deviceId === 'string' && disk.deviceId.length > 0 && disk.deviceId !== 'device-work');
}

// --- the CLI's own checks: each exits before any request ---------------------------
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
function runCli(argv) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...argv], {
      env: { PATH: process.env.PATH ?? '', HOME: home, USERPROFILE: home, DARIO_IGNORE_CC_CREDENTIALS: '1', NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

header('cli: accounts add names the flag, and the flag needs a seat');
{
  await storeSeat('work', 'A');
  const raw = await readRaw('work');
  const plain = await runCli(['accounts', 'add', 'work']);
  check('accounts add on a stored alias still exits 1', plain.code === 1, plain.stderr);
  check('and says how to sign it in again', plain.stderr.includes('dario accounts add work --force-reauth'), plain.stderr);
  const none = await runCli(['accounts', 'add', '--force-reauth', 'ghost']);
  check('--force-reauth for an alias with no seat exits 1', none.code === 1 && /No account "ghost" to sign in again/.test(none.stderr), none.stderr);
  const keychain = await runCli(['accounts', 'add', 'work', '--force-reauth', '--from-keychain']);
  check('--force-reauth with --from-keychain exits 1 and says to pick one', keychain.code === 1 && /--force-reauth.*--from-keychain/.test(keychain.stderr), keychain.stderr);
  check('the seat is untouched by all three', (await readRaw('work')) === raw);
  check('and nothing was made under the flag', (await readRaw('--force-reauth')) === null);
}

await rm(home, { recursive: true, force: true }).catch(() => {});
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
