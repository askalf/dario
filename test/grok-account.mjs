#!/usr/bin/env node
/**
 * test/grok-account.mjs
 *
 * The stored Grok sign-in (dario#1959): the file, the refresh discipline xAI's
 * rotating refresh tokens demand, and the lock that keeps two processes from
 * spending the same one. HOME points at a scratch directory, and the token
 * endpoint is an injected fetch.
 */
import { mkdtempSync, writeFileSync, existsSync, statSync, utimesSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'dario-grok-account-'));
process.env.HOME = home;
process.env.USERPROFILE = home;

const {
  loadGrokAccount, saveGrokSignIn, removeGrokAccount, hasGrokAccount, grokAccountPath,
  getFreshGrokAccount, forceRefreshGrokAccount, grokAccountNeedsRefresh, grokRefreshFailure,
  GrokCredentialsUnavailableError, _resetGrokAccountStateForTest,
} = await import('../dist/grok-account.js');

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { console.log(`  ✅ ${label}`); pass++; }
  else { console.log(`  ❌ ${label}${detail !== undefined ? `: ${detail}` : ''}`); fail++; }
}
function header(label) {
  console.log(`\n${'='.repeat(70)}\n  ${label}\n${'='.repeat(70)}`);
}

const HOUR = 3_600_000;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
/** A token endpoint that answers in turn and counts the refresh tokens it was sent. */
function tokenEndpoint(answers) {
  const spent = [];
  const fetchImpl = async (_url, init) => {
    spent.push(new URLSearchParams(String(init.body)).get('refresh_token'));
    const next = answers.shift();
    if (!next) throw new Error('no scripted answer left');
    return typeof next === 'function' ? next() : next;
  };
  return { fetchImpl, spent };
}
const fast = { sleep: async () => {} };
const lockFile = () => join(home, '.dario', 'grok', 'refresh.lock');

header('the file');
{
  check('no sign-in at first', (await loadGrokAccount()) === null && !(await hasGrokAccount()));
  const a = await saveGrokSignIn({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() + 6 * HOUR }, fast);
  check('saved and read back', JSON.stringify(await loadGrokAccount()) === JSON.stringify(a));
  check('grantedAt stamped at sign-in', typeof a.grantedAt === 'number' && a.grantedAt > 0);
  check('the file is private (0600)', process.platform === 'win32' || (statSync(grokAccountPath()).mode & 0o777) === 0o600);
  check('a save clears a cached "absent"', await hasGrokAccount());
  check('the lock is released after the save', !existsSync(lockFile()));
  writeFileSync(grokAccountPath(), '{"accessToken":1}');
  check('a malformed file reads as no sign-in', (await loadGrokAccount()) === null);
  check('removing reports it', (await removeGrokAccount(fast)) === true && (await removeGrokAccount(fast)) === false);
  _resetGrokAccountStateForTest();
}

header('fresh tokens are not refreshed');
{
  const a = await saveGrokSignIn({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() + 6 * HOUR }, fast);
  const { fetchImpl, spent } = tokenEndpoint([]);
  const got = await getFreshGrokAccount(a, { fetchImpl, ...fast });
  check('returned as is, no token request', got === a && spent.length === 0);
  check('the buffer is 30 minutes', grokAccountNeedsRefresh({ ...a, expiresAt: Date.now() + 29 * 60_000 }) && !grokAccountNeedsRefresh({ ...a, expiresAt: Date.now() + 31 * 60_000 }));
}

header('a refresh rotates the pair and persists it');
{
  _resetGrokAccountStateForTest();
  const a = await saveGrokSignIn({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() + 60_000 }, fast);
  const { fetchImpl, spent } = tokenEndpoint([json(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 21600 })]);
  const [x, y, z] = await Promise.all([1, 2, 3].map(() => getFreshGrokAccount(a, { fetchImpl, ...fast })));
  check('three concurrent requests spend the refresh token once', spent.length === 1 && spent[0] === 'rt1', JSON.stringify(spent));
  check('all three get the new pair', [x, y, z].every((g) => g.accessToken === 'at2' && g.refreshToken === 'rt2'));
  const disk = await loadGrokAccount();
  check('the new pair is on disk, grantedAt kept', disk.accessToken === 'at2' && disk.refreshToken === 'rt2' && disk.grantedAt === a.grantedAt);
  check('the lock is released', !existsSync(lockFile()));
}

header('another process already rotated the pair');
{
  _resetGrokAccountStateForTest();
  // This process holds the old pair; the file holds what a sibling wrote.
  const stale = { accessToken: 'old-at', refreshToken: 'old-rt', expiresAt: Date.now() + 60_000, grantedAt: 1 };
  writeFileSync(grokAccountPath(), JSON.stringify({ accessToken: 'new-at', refreshToken: 'new-rt', expiresAt: Date.now() + 6 * HOUR, grantedAt: 1 }));
  const { fetchImpl, spent } = tokenEndpoint([]);
  const got = await getFreshGrokAccount(stale, { fetchImpl, ...fast });
  check('uses the sibling\'s pair and spends nothing', got.accessToken === 'new-at' && spent.length === 0);
}

header('a 401 forces one refresh');
{
  _resetGrokAccountStateForTest();
  const a = await saveGrokSignIn({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() + 6 * HOUR }, fast);
  const { fetchImpl, spent } = tokenEndpoint([json(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 21600 })]);
  const fresh = await forceRefreshGrokAccount(a, { fetchImpl, ...fast });
  check('refreshes although the clock trusts the token', fresh?.accessToken === 'at2' && spent.length === 1);
  const again = await forceRefreshGrokAccount(a, { fetchImpl, ...fast });
  check('a second 401 on the OLD token takes the file\'s newer pair, spending nothing', again?.accessToken === 'at2' && spent.length === 1);
}

header('a dead grant is remembered until a new sign-in');
{
  _resetGrokAccountStateForTest();
  const a = await saveGrokSignIn({ accessToken: 'at1', refreshToken: 'rt-dead', expiresAt: Date.now() - 1 }, fast);
  const { fetchImpl, spent } = tokenEndpoint([json(400, { error: 'invalid_grant' })]);
  let err;
  try { await getFreshGrokAccount(a, { fetchImpl, ...fast }); } catch (e) { err = e; }
  check('unavailable, terminal, naming `dario grok login`', err instanceof GrokCredentialsUnavailableError && err.terminal && /dario grok login/.test(err.message));
  check('a terminal answer is not retried', spent.length === 1);
  let err2;
  try { await getFreshGrokAccount(a, { fetchImpl, ...fast }); } catch (e) { err2 = e; }
  check('the next request spends nothing', err2 instanceof GrokCredentialsUnavailableError && spent.length === 1);
  check('status output can read it', grokRefreshFailure(await loadGrokAccount())?.terminal === true);
  check('forceRefresh answers null rather than throwing', (await forceRefreshGrokAccount(a, { fetchImpl, ...fast })) === null && spent.length === 1);
  const b = await saveGrokSignIn({ accessToken: 'at9', refreshToken: 'rt9', expiresAt: Date.now() - 1 }, fast);
  const ok = tokenEndpoint([json(200, { access_token: 'at10', refresh_token: 'rt10', expires_in: 21600 })]);
  const got = await getFreshGrokAccount(b, { fetchImpl: ok.fetchImpl, ...fast });
  check('a new sign-in starts clean', got.accessToken === 'at10' && grokRefreshFailure(await loadGrokAccount()) === null);
}

header('a transient failure is retried three times, then cooled for a minute');
{
  _resetGrokAccountStateForTest();
  const a = await saveGrokSignIn({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() - 1 }, fast);
  const { fetchImpl, spent } = tokenEndpoint([
    new Response('bad gateway', { status: 502 }), new Response('bad gateway', { status: 502 }), new Response('bad gateway', { status: 502 }),
  ]);
  let err;
  try { await getFreshGrokAccount(a, { fetchImpl, ...fast }); } catch (e) { err = e; }
  check('three attempts, then unavailable and not terminal', spent.length === 3 && err instanceof GrokCredentialsUnavailableError && !err.terminal);
  let err2;
  try { await getFreshGrokAccount(a, { fetchImpl, ...fast }); } catch (e) { err2 = e; }
  check('inside the minute, no attempt', err2 instanceof GrokCredentialsUnavailableError && spent.length === 3);
  const later = tokenEndpoint([json(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 21600 })]);
  const got = await getFreshGrokAccount(a, { fetchImpl: later.fetchImpl, ...fast, now: () => Date.now() + 61_000 });
  check('after it, the refresh is tried again and recovers', got.accessToken === 'at2');
}
{
  _resetGrokAccountStateForTest();
  const a = await saveGrokSignIn({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() - 1 }, fast);
  const { fetchImpl, spent } = tokenEndpoint([new Response('bad gateway', { status: 502 }), json(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 21600 })]);
  const got = await getFreshGrokAccount(a, { fetchImpl, ...fast });
  check('a 5xx then a success is one refresh, two attempts', got.accessToken === 'at2' && spent.length === 2);
}

header('the lock');
{
  _resetGrokAccountStateForTest();
  const a = await saveGrokSignIn({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() - 1 }, fast);
  // A holder that died two minutes ago left its lock behind.
  mkdirSync(join(home, '.dario', 'grok'), { recursive: true });
  writeFileSync(lockFile(), 'dead.holder');
  const old = (Date.now() - 3 * 60_000) / 1000;
  utimesSync(lockFile(), old, old);
  const { fetchImpl } = tokenEndpoint([json(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 21600 })]);
  const got = await getFreshGrokAccount(a, { fetchImpl, ...fast });
  check('a stale lock is taken over', got.accessToken === 'at2' && !existsSync(lockFile()));
}
{
  _resetGrokAccountStateForTest();
  const a = await saveGrokSignIn({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() - 1 }, fast);
  writeFileSync(lockFile(), 'live.holder');
  let t = Date.now();
  const { fetchImpl, spent } = tokenEndpoint([]);
  let err;
  try { await getFreshGrokAccount(a, { fetchImpl, now: () => t, sleep: async (ms) => { t += ms * 1000; } }); } catch (e) { err = e; }
  check('a live lock is waited on, then the request is told so, spending nothing',
    err instanceof GrokCredentialsUnavailableError && /lock/.test(err.message) && spent.length === 0);
  check('a lock held by another process is left alone', readFileSync(lockFile(), 'utf-8') === 'live.holder');
  // The holder finishes; the next request must not be refused for the wait above.
  rmSync(lockFile());
  const { fetchImpl: f2, spent: spent2 } = tokenEndpoint([json(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 21600 })]);
  const got = await getFreshGrokAccount(a, { fetchImpl: f2, ...fast });
  check('a lock timeout is not remembered as a failure', got.accessToken === 'at2' && spent2.length === 1);
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
