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

// The temp home must be in place before accounts and oauth are imported.
const home = await mkdtemp(join(tmpdir(), 'dario-accounts-reauth-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
// The login mirror reads the stored credentials: dario's own file only, never Claude Code's or the OS keychain,
// which belong to the user and not to the temp home.
process.env.DARIO_IGNORE_CC_CREDENTIALS = '1';
const accountsDir = join(home, '.dario', 'accounts');
await mkdir(accountsDir, { recursive: true });
// Whether this volume opens another capitalization of a name as the same file (macOS and Windows do by default).
await writeFile(join(home, 'case-probe'), '');
const foldsCase = await readFile(join(home, 'CASE-PROBE')).then(() => true, () => false);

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

const { completeAddAccount, loadAccount, resyncLoginFromCredentialsIfStale, refreshAccountToken, flushSeatTokens, backfillIdentity, AccountReauthLoginSeatError, AccountReauthMismatchError, AccountReauthSeatMissingError, AccountReauthUnconfirmedError } = await import('../dist/accounts.js');
const { _clearCredentialsCacheForTest } = await import('../dist/oauth.js');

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

header('the login seat is signed in again with dario login, not here');
{
  const raw = JSON.stringify(await storeSeat('login', 'A'), null, 2);
  const before = exchanges;
  const refused = await rejects(reauth('login', 'code-A'));
  check('a sign-in again on the login seat is refused before any exchange', refused instanceof AccountReauthLoginSeatError && exchanges === before, String(refused));
  check('and the seat is untouched', (await readRaw('login')) === raw);
  if (foldsCase) {
    // Here Login.json is login.json: the same seat.
    const capital = await rejects(reauth('Login', 'code-A'));
    check('so is the same file under another capitalization', capital instanceof AccountReauthLoginSeatError && exchanges === before, String(capital));
    check('and the seat is still untouched', (await readRaw('login')) === raw);
  } else {
    // Here Login.json is a file of its own: a seat like any other.
    const old = await storeSeat('Login', 'A');
    const creds = await reauth('Login', 'code-A');
    const disk = await loadAccount('Login');
    check('a separate seat named Login is signed in again like any other', exchanges === before + 1 && disk?.accessToken === creds.accessToken && disk.deviceId === old.deviceId, JSON.stringify(disk));
    check('and the login seat is untouched by it', (await readRaw('login')) === raw);
    await rm(seatPath('Login'));
  }
  await rm(seatPath('login'));
}

header('dario login finds the login seat by the file it opens');
{
  // The refusal above sends a Login seat to dario login. Where the file system folds case, a seat first
  // added as Login is the file login opens, and dario login re-syncs it; where it keeps case apart,
  // Login.json is a seat of its own and dario login leaves it alone. A proxy start re-syncs only a file
  // listed as login on either kind of volume: the stored credentials here are another account's.
  const old = await storeSeat('Login', 'A');
  const raw = await readRaw('Login');
  const fresh = { accessToken: 'at-login-fresh', refreshToken: 'rt-login-fresh', expiresAt: Date.now() + 8 * 3_600_000, scopes: ['user:inference'] };
  const credsFile = join(home, '.dario', 'credentials.json');
  await writeFile(credsFile, JSON.stringify({ claudeAiOauth: fresh }, null, 2));
  _clearCredentialsCacheForTest();
  const atStart = await resyncLoginFromCredentialsIfStale();
  check('a proxy start leaves a seat listed as Login alone', atStart === 'no-login' && (await readRaw('Login')) === raw, atStart);
  const result = await resyncLoginFromCredentialsIfStale({ afterLogin: true });
  const disk = await loadAccount('Login');
  if (foldsCase) {
    check('after dario login a seat stored as Login.json takes the fresh login', result === 'resynced' && disk?.refreshToken === 'rt-login-fresh', `${result} ${JSON.stringify(disk)}`);
    check('and keeps the alias it is stored under', disk?.alias === 'Login', disk?.alias);
  } else {
    check('a separate seat named Login is not the login seat after dario login either', result === 'no-login' && disk?.refreshToken === old.refreshToken, `${result} ${JSON.stringify(disk)}`);
  }
  await rm(seatPath('Login'));
  await rm(credsFile);
  _clearCredentialsCacheForTest();
}

header('a sign-in again takes the name the seat is listed under');
{
  // Where the file system folds case, `caseseat` opens the seat listed as CaseSeat, and writing it as
  // `caseseat` can rename its file. Where it keeps case apart, `caseseat` opens no seat. Either way
  // the sign-in is refused and the seat is left as stored, under its listed name.
  await storeSeat('CaseSeat', 'A');
  const raw = await readRaw('CaseSeat');
  const err = await rejects(reauth('caseseat', 'code-A'));
  check('a sign-in again under another spelling is refused', err?.name === 'AccountReauthSeatMissingError', err?.message);
  if (foldsCase) check('and names the spelling the seat is listed under', err?.message.includes('listed as "CaseSeat"'), err?.message);
  check('the seat is byte for byte as stored and still listed as CaseSeat', (await readRaw('CaseSeat')) === raw && (await readdir(accountsDir)).includes('CaseSeat.json'));
  await rm(seatPath('CaseSeat'));
}

header('a seat whose name holds .json is listed and signed in again under that name');
{
  await storeSeat('work.json-prod', 'A');
  const creds = await reauth('work.json-prod', 'code-A');
  const disk = await loadAccount('work.json-prod');
  check('the sign-in again is taken under the stored name', creds.alias === 'work.json-prod' && disk?.accessToken === creds.accessToken && /^at-new-A-/.test(disk.accessToken), JSON.stringify(disk));
  await rm(seatPath('work.json-prod'));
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
  const login = await runCli(['accounts', 'add', 'login', '--force-reauth']);
  check('--force-reauth on the login seat exits 1 and names dario login', login.code === 1 && login.stderr.includes('dario login --force-reauth'), login.stderr);
  await storeSeat('login', 'A');
  const loginCap = await runCli(['accounts', 'add', 'Login', '--force-reauth']);
  if (foldsCase) {
    check('so does another capitalization of the same file', loginCap.code === 1 && loginCap.stderr.includes('dario login --force-reauth'), loginCap.stderr);
  } else {
    check('where case is kept apart, another capitalization is an alias with no seat', loginCap.code === 1 && /No account "Login" to sign in again/.test(loginCap.stderr) && !loginCap.stderr.includes('dario login --force-reauth'), loginCap.stderr);
    await storeSeat('Login', 'A');
    const capDup = await runCli(['accounts', 'add', 'Login']);
    check('and a stored seat named Login is told to sign in again under its own name', capDup.code === 1 && capDup.stderr.includes('dario accounts add Login --force-reauth') && !capDup.stderr.includes('dario login --force-reauth'), capDup.stderr);
    await rm(seatPath('Login'));
  }
  const loginDup = await runCli(['accounts', 'add', 'login']);
  check('an add on the stored login seat names dario login to sign it in again', loginDup.code === 1 && loginDup.stderr.includes('dario login --force-reauth') && !loginDup.stderr.includes('accounts add login --force-reauth'), loginDup.stderr);
  await rm(seatPath('login'));
  check('the seat is untouched by all three', (await readRaw('work')) === raw);
  check('and nothing was made under the flag', (await readRaw('--force-reauth')) === null);
}

header('cli: dario login with valid credentials leaves a Login seat alone');
{
  // No sign-in happens here, so the stored credentials can be another account's: only a completed sign-in
  // re-syncs a seat stored under another spelling of login. No request is made.
  await storeSeat('Login', 'A');
  const raw = await readRaw('Login');
  const credsFile = join(home, '.dario', 'credentials.json');
  await writeFile(credsFile, JSON.stringify({ claudeAiOauth: { accessToken: 'at-other-B', refreshToken: 'rt-other-B', expiresAt: Date.now() + 8 * 3_600_000, scopes: ['user:inference'] } }, null, 2));
  const out = await runCli(['login', '--no-proxy']);
  check('dario login --no-proxy finds the credentials and exits 0', out.code === 0 && out.stdout.includes('Found valid credentials'), out.stdout + out.stderr);
  check('and the Login seat is byte for byte as stored', (await readRaw('Login')) === raw);
  await rm(seatPath('Login'));
  await rm(credsFile);
}

await rm(home, { recursive: true, force: true }).catch(() => {});
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
