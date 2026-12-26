#!/usr/bin/env node
/**
 * test/pool-sticky.mjs
 *
 * Session stickiness for AccountPool. Multi-turn agent sessions carry the
 * same first user message on every turn; the pool hashes it into a sticky
 * key and pins the conversation to one account so the Anthropic prompt
 * cache isn't destroyed on every turn by account rotation.
 *
 * Covers:
 *   - computeStickyKey: stable hash, empty/whitespace null-return, collision shape
 *   - stickyKeyForBody: a session id in metadata.user_id keys the binding,
 *     the first user message when the request names no session
 *   - selectSticky: first call binds to headroom winner, second call returns
 *     the same account even when a different one has better headroom now
 *   - selectSticky: rebinds on rejected account
 *   - selectSticky: rebinds on expired token
 *   - selectSticky: rebinds on collapsed headroom
 *   - rebindSticky: explicit rebind from 429 failover path
 *   - cleanupSticky: TTL expiry, size cap, stale alias cleanup
 *   - stickyCount / stickyAliasFor observability helpers
 *
 * Runs in-process. No proxy, no OAuth, no network.
 */

import { AccountPool, computeStickyKey, stickyKeyForBody, EMPTY_SNAPSHOT } from '../dist/pool.js';

let pass = 0;
let fail = 0;

function check(label, cond) {
  if (cond) { pass++; console.log(`  ✅ ${label}`); }
  else { fail++; console.log(`  ❌ ${label}`); }
}

function header(name) {
  console.log(`\n${'='.repeat(70)}\n  ${name}\n${'='.repeat(70)}`);
}

// Helper — add an account with an initial snapshot
function addAccount(pool, alias, { util5h = 0, util7d = 0, rejected = false, expiresInMs = 3600_000, organizationId = undefined } = {}) {
  pool.add(alias, {
    accessToken: `tok-${alias}`,
    refreshToken: `ref-${alias}`,
    expiresAt: Date.now() + expiresInMs,
    deviceId: `dev-${alias}`,
    accountUuid: `uuid-${alias}`,
    organizationId,
  });
  pool.updateRateLimits(alias, {
    ...EMPTY_SNAPSHOT,
    util5h,
    util7d,
    status: rejected ? 'rejected' : 'ok',
    updatedAt: Date.now(),
  });
  if (rejected) {
    pool.markRejected(alias, {
      ...EMPTY_SNAPSHOT,
      util5h, util7d,
      status: 'rejected',
      updatedAt: Date.now(),
    });
  }
}

// ======================================================================
//  computeStickyKey
// ======================================================================
header('computeStickyKey — stable hash');
{
  const a = computeStickyKey('Hello world');
  const b = computeStickyKey('Hello world');
  const c = computeStickyKey('Hello world ');
  const d = computeStickyKey('Hello worldX');
  check('deterministic: same input → same key', a === b);
  check('trimmed: trailing whitespace does NOT change the key', a === c);
  check('sensitive: different input → different key', a !== d);
  check('key is 16 hex chars', typeof a === 'string' && a.length === 16 && /^[0-9a-f]+$/.test(a));
}

header('computeStickyKey — null cases');
{
  check('empty string → null', computeStickyKey('') === null);
  check('whitespace-only → null', computeStickyKey('   \n\t ') === null);
  check('null → null', computeStickyKey(null) === null);
  check('undefined → null', computeStickyKey(undefined) === null);
}

// ======================================================================
//  selectSticky — basic bind and re-select
// ======================================================================
header('selectSticky — first call binds, second call returns same account');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1 }); // highest headroom
  addAccount(pool, 'beta', { util5h: 0.5 });
  addAccount(pool, 'gamma', { util5h: 0.8 });
  const key = computeStickyKey('help me refactor this module');
  const first = pool.selectSticky(key);
  check('first call picks highest-headroom account (alpha)', first?.alias === 'alpha');
  check('binding count is 1', pool.stickyCount() === 1);
  check('stickyAliasFor returns alpha', pool.stickyAliasFor(key) === 'alpha');

  // Now alpha burns through a lot of headroom — beta is now the better
  // pick on plain select(). But sticky should hold alpha because the
  // prompt cache for this conversation already lives on alpha.
  pool.updateRateLimits('alpha', { ...EMPTY_SNAPSHOT, util5h: 0.6, status: 'ok', updatedAt: Date.now() });
  const plainBest = pool.select();
  check('plain select would now pick beta (0.5 < 0.6)', plainBest?.alias === 'beta');
  const second = pool.selectSticky(key);
  check('sticky select still returns alpha', second?.alias === 'alpha');
}

// ======================================================================
//  selectSticky — null key bypasses stickiness
// ======================================================================
header('selectSticky — null key delegates to plain select');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1 });
  addAccount(pool, 'beta', { util5h: 0.5 });
  const picked = pool.selectSticky(null);
  check('null key returns best headroom', picked?.alias === 'alpha');
  check('null key creates NO sticky binding', pool.stickyCount() === 0);
}

// ======================================================================
//  selectSticky — rebinds on rejected bound account
// ======================================================================
header('selectSticky — rebinds on rejected bound account');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1 });
  addAccount(pool, 'beta', { util5h: 0.5 });
  const key = computeStickyKey('long agent session query one');
  const first = pool.selectSticky(key);
  check('initially bound to alpha', first?.alias === 'alpha');
  pool.markRejected('alpha', { ...EMPTY_SNAPSHOT, status: 'rejected', updatedAt: Date.now() });
  const second = pool.selectSticky(key);
  check('after alpha rejected, sticky rebinds to beta', second?.alias === 'beta');
  check('binding count still 1 (same key, new alias)', pool.stickyCount() === 1);
  check('stickyAliasFor now returns beta', pool.stickyAliasFor(key) === 'beta');
}

// ======================================================================
//  selectSticky — rebinds when bound account's headroom collapses
// ======================================================================
header('selectSticky — rebinds on headroom collapse below 2%');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1 });
  addAccount(pool, 'beta', { util5h: 0.5 });
  const key = computeStickyKey('another long session');
  check('first select binds to alpha', pool.selectSticky(key)?.alias === 'alpha');
  // Push alpha to 99% utilization — headroom = 0.01, below the 2% floor.
  pool.updateRateLimits('alpha', { ...EMPTY_SNAPSHOT, util5h: 0.99, status: 'ok', updatedAt: Date.now() });
  const second = pool.selectSticky(key);
  check('after alpha hits 99%, sticky rebinds to beta', second?.alias === 'beta');
}

// ======================================================================
//  selectSticky — rebinds on expired token
// ======================================================================
header('selectSticky — rebinds when bound account token expires');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1, expiresInMs: 3600_000 });
  addAccount(pool, 'beta', { util5h: 0.5, expiresInMs: 3600_000 });
  const key = computeStickyKey('expiring token session');
  check('first select binds to alpha', pool.selectSticky(key)?.alias === 'alpha');
  // Alpha's token is about to expire (under the 30s grace window).
  pool.updateTokens('alpha', 'tok-alpha', 'ref-alpha', Date.now() + 10_000);
  const second = pool.selectSticky(key);
  check('expiring alpha: sticky rebinds to beta', second?.alias === 'beta');
}

// ======================================================================
//  rebindSticky — explicit rebind from proxy 429 failover path
// ======================================================================
header('rebindSticky — explicit alias swap');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1 });
  addAccount(pool, 'beta', { util5h: 0.5 });
  addAccount(pool, 'gamma', { util5h: 0.7 });
  const key = computeStickyKey('failover session');
  check('sticky starts at alpha', pool.selectSticky(key)?.alias === 'alpha');
  pool.rebindSticky(key, 'gamma');
  check('stickyAliasFor reflects rebind to gamma', pool.stickyAliasFor(key) === 'gamma');
  // Next sticky select should return gamma (headroom check still passes
  // because gamma has 0.3 headroom).
  check('next sticky select returns gamma', pool.selectSticky(key)?.alias === 'gamma');
}

header('rebindSticky — null key is a no-op, unknown alias is a no-op');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1 });
  pool.rebindSticky(null, 'alpha');
  check('null key adds no binding', pool.stickyCount() === 0);
  const key = computeStickyKey('key-a');
  pool.selectSticky(key); // bind alpha
  pool.rebindSticky(key, 'nonexistent');
  check('unknown alias leaves the existing binding intact', pool.stickyAliasFor(key) === 'alpha');
}

// ======================================================================
//  cleanupSticky — stale alias cleanup (account removed)
// ======================================================================
header('cleanupSticky — binding for removed account is dropped');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1 });
  addAccount(pool, 'beta', { util5h: 0.5 });
  const key = computeStickyKey('removed account session');
  pool.selectSticky(key); // binds to alpha
  check('bound to alpha', pool.stickyAliasFor(key) === 'alpha');
  pool.remove('alpha');
  // Next sticky select triggers cleanup then re-selects
  const reselected = pool.selectSticky(key);
  check('after alpha removed, next sticky select returns beta', reselected?.alias === 'beta');
  check('stale binding for alpha was cleaned up (now bound to beta)', pool.stickyAliasFor(key) === 'beta');
}

// ======================================================================
//  Multi-conversation — different keys don't interfere
// ======================================================================
header('multi-conversation — distinct keys bind to distinct accounts');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1 });
  addAccount(pool, 'beta', { util5h: 0.5 });

  const key1 = computeStickyKey('conversation one about databases');
  const key2 = computeStickyKey('conversation two about react hooks');

  const pick1 = pool.selectSticky(key1);
  check('key1 → alpha (highest headroom)', pick1?.alias === 'alpha');

  // Burn alpha down so beta is now the best headroom for a new conversation
  pool.updateRateLimits('alpha', { ...EMPTY_SNAPSHOT, util5h: 0.7, status: 'ok', updatedAt: Date.now() });

  const pick2 = pool.selectSticky(key2);
  check('key2 → beta (now highest headroom at pick time)', pick2?.alias === 'beta');

  // key1's follow-up still goes to alpha even though beta is now better,
  // because alpha's headroom (0.3) is still above the 2% floor and the
  // conversation's cache lives there.
  const pick1followup = pool.selectSticky(key1);
  check('key1 follow-up still returns alpha (cache preservation)', pick1followup?.alias === 'alpha');

  check('pool has 2 distinct sticky bindings', pool.stickyCount() === 2);
}

// ======================================================================
//  idle-based TTL — the binding timer measures time since LAST use, not
//  creation, so a long-running active session is never rebound out from
//  under its warm prompt cache. `now` is injected (same convention as the
//  auth-cooldown tests tampering lastAuthFailureAt) since we can't sleep 6h.
//  Tokens are given a far-future expiry so the synthetic clock doesn't trip
//  the 30s token-expiry guard inside selectSticky.
// ======================================================================
const HOUR = 3600_000;
const FAR = 72 * HOUR; // token expiry well past the synthetic timeline

header('idle TTL — an actively-used binding survives past the 6h AGE mark');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1, expiresInMs: FAR });
  addAccount(pool, 'beta', { util5h: 0.5, expiresInMs: FAR });
  const key = computeStickyKey('a very long agent session');
  const t0 = Date.now();

  check('binds to alpha at t0', pool.selectSticky(key, null, t0)?.alias === 'alpha');
  // Keep taking turns across many hours — each hit refreshes the idle timer,
  // so the binding never crosses 6h of *idleness* even though its age does.
  check('turn at t0+5h still alpha', pool.selectSticky(key, null, t0 + 5 * HOUR)?.alias === 'alpha');
  check('turn at t0+9h still alpha (age > 6h, idle never > 6h)', pool.selectSticky(key, null, t0 + 9 * HOUR)?.alias === 'alpha');
  check('turn at t0+14h still alpha', pool.selectSticky(key, null, t0 + 14 * HOUR)?.alias === 'alpha');
  check('exactly one binding throughout (never rebound)', pool.stickyCount() === 1);
}

header('idle TTL — a binding idle past 6h is reaped and re-picks the current best');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1, expiresInMs: FAR }); // best at t0
  addAccount(pool, 'beta', { util5h: 0.5, expiresInMs: FAR });
  const key = computeStickyKey('a session that goes quiet');
  const t0 = Date.now();

  check('binds to alpha at t0', pool.selectSticky(key, null, t0)?.alias === 'alpha');
  // alpha drains so a FRESH selection would now prefer beta — but alpha still
  // has 0.4 headroom, above the 2% floor, so stickiness holds it within the TTL.
  pool.updateRateLimits('alpha', { ...EMPTY_SNAPSHOT, util5h: 0.6, status: 'ok', updatedAt: Date.now() });
  check('return at t0+3h stays on alpha (within idle TTL)', pool.selectSticky(key, null, t0 + 3 * HOUR)?.alias === 'alpha');
  // That t0+3h hit re-based the timer; 7h later (idle > 6h) the binding is reaped
  // and the returning conversation re-picks the current best, which is now beta.
  check('return at t0+10h reaped → re-picks beta', pool.selectSticky(key, null, t0 + 10 * HOUR)?.alias === 'beta');
  check('still one binding after reap+rebind', pool.stickyCount() === 1);
  check('binding now points at beta', pool.stickyAliasFor(key) === 'beta');
}

// ======================================================================
//  size cap — evicts least-recently-USED, not least-recently-created
// ======================================================================
header('size cap — LRU eviction keeps recently-used bindings over old-but-idle');
{
  const pool = new AccountPool();
  addAccount(pool, 'alpha', { util5h: 0.1, expiresInMs: FAR });
  const t0 = Date.now();
  const keys = [];
  // Fill to the 2000 cap, each binding stamped 1ms apart so lastUsedAt is a
  // strict total order (created-order == used-order at this point).
  for (let i = 0; i < 2000; i++) {
    const k = computeStickyKey(`conversation number ${i}`);
    keys.push(k);
    pool.selectSticky(k, null, t0 + i);
  }
  check('at the cap (2000 bindings)', pool.stickyCount() === 2000);

  // Re-touch the OLDEST-created binding so it becomes the newest-USED one.
  pool.selectSticky(keys[0], null, t0 + 100_000);
  // Overflow the cap, then trigger the cleanup pass that evicts down to 80%.
  const overflow = computeStickyKey('conversation number 2000');
  pool.selectSticky(overflow, null, t0 + 100_001);
  pool.selectSticky(overflow, null, t0 + 100_002);

  check('evicted down to 80% of cap (1600)', pool.stickyCount() === 1600);
  check('key 0 SURVIVED — recently used despite being created first', pool.stickyAliasFor(keys[0]) === 'alpha');
  check('key 1 EVICTED — oldest lastUsedAt', pool.stickyAliasFor(keys[1]) === null);
  check('overflow key survived (just inserted)', pool.stickyAliasFor(overflow) === 'alpha');
}

// ======================================================================
//  keepOrganization: a rebind tries the bound seat's organization first
// ======================================================================
const ORG_A = 'org-aaaaaaaa';
const ORG_B = 'org-bbbbbbbb';
// home and peer share an organization; other has the most headroom and is in
// another one. The conversation starts on home, and home then drains.
function organizationPool(strategy) {
  const pool = strategy ? new AccountPool(strategy) : new AccountPool();
  addAccount(pool, 'home', { util5h: 0.10, expiresInMs: FAR, organizationId: ORG_A });
  addAccount(pool, 'peer', { util5h: 0.60, expiresInMs: FAR, organizationId: ORG_A });
  addAccount(pool, 'other', { util5h: 0.05, expiresInMs: FAR, organizationId: ORG_B });
  return pool;
}
const drain = (pool, alias) => pool.updateRateLimits(alias, { ...EMPTY_SNAPSHOT, util5h: 0.99, status: 'ok', updatedAt: Date.now() });

header('keepOrganization: the rebind lands on a seat of the same organization');
{
  const pool = organizationPool();
  const key = computeStickyKey('a conversation that forwards its thinking');
  pool.rebindSticky(key, 'home');
  check('while the bound seat is usable it stays, flag or no flag',
    pool.selectSticky(key, null, Date.now(), true)?.alias === 'home' && pool.selectSticky(key, null, Date.now(), false)?.alias === 'home');
  drain(pool, 'home');
  check('home drained: the same-organization seat is picked over the one with more headroom',
    pool.selectSticky(key, null, Date.now(), true)?.alias === 'peer');
  check('the binding follows', pool.stickyAliasFor(key) === 'peer');
}

header('keepOrganization off: the rebind is the pool\'s ordinary pick');
{
  const pool = organizationPool();
  const key = computeStickyKey('a conversation whose thinking is stripped');
  pool.rebindSticky(key, 'home');
  drain(pool, 'home');
  check('max headroom wins, whatever the organization', pool.selectSticky(key, null, Date.now())?.alias === 'other');
}

header('keepOrganization: no usable seat in the organization falls back to the whole pool');
{
  const drained = organizationPool();
  const k1 = computeStickyKey('peer is drained too');
  drained.rebindSticky(k1, 'home');
  drain(drained, 'home');
  drain(drained, 'peer');
  check('peer at the floor: the other organization serves', drained.selectSticky(k1, null, Date.now(), true)?.alias === 'other');

  const rejected = organizationPool();
  const k2 = computeStickyKey('peer is rejected');
  rejected.rebindSticky(k2, 'home');
  drain(rejected, 'home');
  rejected.markRejected('peer', { ...EMPTY_SNAPSHOT, util5h: 1, status: 'rejected', updatedAt: Date.now() });
  check('peer rejected: the other organization serves', rejected.selectSticky(k2, null, Date.now(), true)?.alias === 'other');

  const unknown = new AccountPool();
  addAccount(unknown, 'home', { util5h: 0.10, expiresInMs: FAR });
  addAccount(unknown, 'peer', { util5h: 0.60, expiresInMs: FAR, organizationId: ORG_A });
  addAccount(unknown, 'other', { util5h: 0.05, expiresInMs: FAR, organizationId: ORG_B });
  const k3 = computeStickyKey('the bound seat has no organization on record');
  unknown.rebindSticky(k3, 'home');
  drain(unknown, 'home');
  check('organization not known: the ordinary pick', unknown.selectSticky(k3, null, Date.now(), true)?.alias === 'other');

  const gone = organizationPool();
  const k4 = computeStickyKey('the bound seat left the pool');
  gone.rebindSticky(k4, 'home');
  gone.remove('home');
  check('bound seat removed: the ordinary pick', gone.selectSticky(k4, null, Date.now(), true)?.alias === 'other');
}

header('keepOrganization: a new conversation has no organization to keep');
{
  const pool = organizationPool();
  const key = computeStickyKey('first turn');
  check('binds by headroom', pool.selectSticky(key, null, Date.now(), true)?.alias === 'other');
}

header('keepOrganization: same-organization seats are ordered by the pool strategy');
{
  const pool = new AccountPool('fill-first');
  addAccount(pool, 'a-home', { util5h: 0.10, expiresInMs: FAR, organizationId: ORG_A });
  addAccount(pool, 'b-other', { util5h: 0.10, expiresInMs: FAR, organizationId: ORG_B });
  addAccount(pool, 'd-peer', { util5h: 0.10, expiresInMs: FAR, organizationId: ORG_A });
  addAccount(pool, 'c-peer', { util5h: 0.40, expiresInMs: FAR, organizationId: ORG_A });
  const kept = computeStickyKey('fill-first, thinking forwarded');
  const plain = computeStickyKey('fill-first, thinking stripped');
  pool.rebindSticky(kept, 'a-home');
  pool.rebindSticky(plain, 'a-home');
  drain(pool, 'a-home');
  check('fill order without the flag: the next alias, in another organization', pool.selectSticky(plain, null, Date.now())?.alias === 'b-other');
  check('fill order with the flag: the next alias of the same organization', pool.selectSticky(kept, null, Date.now(), true)?.alias === 'c-peer');
}

header('selectExcluding: keepOrganizationOf prefers the leaving seat\'s organization');
{
  const pool = organizationPool();
  check('without it: max headroom among the rest', pool.selectExcluding(new Set(['home']))?.alias === 'other');
  check('with it: the same-organization seat', pool.selectExcluding(new Set(['home']), null, 'home')?.alias === 'peer');
  check('a tried seat is not offered again', pool.selectExcluding(new Set(['home', 'peer']), null, 'home')?.alias === 'other');
  check('an alias the pool does not hold changes nothing', pool.selectExcluding(new Set(['home']), null, 'nobody')?.alias === 'other');
  check('nobody left is still null', pool.selectExcluding(new Set(['home', 'peer', 'other']), null, 'home') === null);
}

// ======================================================================
//  stickyKeyForBody (dario#2226)
// ======================================================================
// Claude Code's first user message as a session with a global CLAUDE.md
// sends it: the reminder first, the same bytes in every session, then the prompt.
const REMINDER = '<system-reminder>\nAs you answer the user\'s questions, you can use the following context:\n# claudeMd\nthe same global CLAUDE.md in every session\n</system-reminder>';
const userIdOf = (sessionId) => JSON.stringify({ device_id: 'dev-1', account_uuid: 'acct-1', session_id: sessionId });
const ccBody = (sessionId, prompt, later = []) => ({
  metadata: { user_id: userIdOf(sessionId) },
  messages: [{ role: 'user', content: [{ type: 'text', text: REMINDER }, { type: 'text', text: prompt }] }, ...later],
});
const SESSION_ONE = stickyKeyForBody(ccBody('sess-1', 'fix the failing test'));
const SESSION_TWO = stickyKeyForBody(ccBody('sess-2', 'write the release notes'));

header('stickyKeyForBody: the session id, else the first user message');
{
  check('a key is 16 hex chars', /^[0-9a-f]{16}$/.test(SESSION_ONE ?? ''), SESSION_ONE);
  check('two sessions with the same first text block get two keys', SESSION_ONE !== SESSION_TWO);
  check('...neither is the hash of that block', SESSION_ONE !== computeStickyKey(REMINDER) && SESSION_TWO !== computeStickyKey(REMINDER));
  check('a session keeps its key on a later turn',
    stickyKeyForBody(ccBody('sess-1', 'fix the failing test', [{ role: 'assistant', content: 'done' }, { role: 'user', content: 'thanks' }])) === SESSION_ONE);
  check('...and on a request of its own with another first text block',
    stickyKeyForBody({ metadata: { user_id: userIdOf('sess-1') }, messages: [{ role: 'user', content: 'a subagent prompt' }] }) === SESSION_ONE);
  check('a first user message that spells a session id shares no key with that session',
    stickyKeyForBody({ messages: [{ role: 'user', content: 'sess-1' }] }) !== SESSION_ONE
    && stickyKeyForBody({ messages: [{ role: 'user', content: 'session:sess-1' }] }) !== SESSION_ONE);

  // The other form Claude Code names a session in.
  const olderBody = (session, prompt) => ({
    metadata: { user_id: `user_3f9a1c_account_7c1e2b3a-0000-4000-8000-000000000001_session_${session}` },
    messages: [{ role: 'user', content: [{ type: 'text', text: REMINDER }, { type: 'text', text: prompt }] }],
  });
  const olderOne = stickyKeyForBody(olderBody('11111111-1111-4111-8111-111111111111', 'fix the failing test'));
  const olderTwo = stickyKeyForBody(olderBody('22222222-2222-4222-8222-222222222222', 'write the release notes'));
  check('user_..._session_ form: two sessions with the same first text block get two keys',
    olderOne !== null && olderTwo !== null && olderOne !== olderTwo && olderOne !== computeStickyKey(REMINDER));
  check('...and a session keeps its key with another first text block',
    stickyKeyForBody({ ...olderBody('11111111-1111-4111-8111-111111111111', 'x'), messages: [{ role: 'user', content: 'a subagent prompt' }] }) === olderOne);

  // A translated body has no metadata: the session comes from the body as sent.
  const translated = { messages: [{ role: 'user', content: 'the same opening' }] };
  check('the session is read from the body as sent when one is given',
    stickyKeyForBody(translated, { metadata: { user_id: userIdOf('sess-1') }, messages: translated.messages }) === SESSION_ONE);
  check('...and with no session there, the key is the first user message of the translation',
    stickyKeyForBody(translated, { messages: [{ role: 'user', content: 'other text' }] }) === computeStickyKey('the same opening'));
  check('...and with no user message at all', stickyKeyForBody({ metadata: { user_id: userIdOf('sess-1') }, messages: [] }) === SESSION_ONE);

  const plain = { messages: [{ role: 'user', content: 'hello there' }] };
  check('no metadata, string content: the first user message', stickyKeyForBody(plain) === computeStickyKey('hello there'));
  check('no metadata, blocks: the first text block of the first user message',
    stickyKeyForBody({ messages: [
      { role: 'assistant', content: 'earlier' },
      { role: 'user', content: [{ type: 'image' }, { type: 'text', text: 'first' }, { type: 'text', text: 'second' }] },
      { role: 'user', content: 'later' },
    ] }) === computeStickyKey('first'));
  for (const [name, userId] of [
    ['an opaque user id', 'user-1234'],
    ['a user_..._session_ form with no session', 'user_3f9a1c_account_7c1e2b3a-0000-4000-8000-000000000001_session_'],
    ['JSON with no session_id', '{"device_id":"dev-1"}'],
    ['an empty session_id', userIdOf('')],
    ['a blank session_id', userIdOf('  ')],
    ['a session_id that is no string', '{"session_id":7}'],
    ['JSON null', 'null'],
    ['a user_id that is no string', 42],
  ]) {
    check(`${name} names no session: the first user message`, stickyKeyForBody({ ...plain, metadata: { user_id: userId } }) === computeStickyKey('hello there'));
  }
  check('metadata that is no object: the first user message', stickyKeyForBody({ ...plain, metadata: 'x' }) === computeStickyKey('hello there'));
  check('no session and no user message: null', stickyKeyForBody({}) === null && stickyKeyForBody({ messages: [] }) === null && stickyKeyForBody({ messages: 'x' }) === null);
}

header('expiring-first: a new session takes the seat that resets soonest, the running one stays');
{
  // The steps of dario#2226: session one binds seat a while it resets
  // soonest, a's week rolls over, then session two starts.
  const SECS = Math.floor(Date.now() / 1000);
  const H = 3600;
  const pool = new AccountPool('expiring-first');
  addAccount(pool, 'a');
  addAccount(pool, 'b');
  const reading = (alias, reset7d) => pool.updateRateLimits(alias, { ...EMPTY_SNAPSHOT, util5h: 0.1, util7d: 0.1, reset7d, status: 'ok', updatedAt: Date.now() });
  reading('a', SECS + 10 * H);
  reading('b', SECS + 100 * H);
  check('session one binds a, which resets soonest', pool.selectSticky(SESSION_ONE)?.alias === 'a');
  reading('a', SECS + 168 * H);
  check('after a\'s week rolls over, session one stays on a', pool.selectSticky(SESSION_ONE)?.alias === 'a');
  check('session two, with the same first text block, binds b', pool.selectSticky(SESSION_TWO)?.alias === 'b');
  check('each keeps its seat', pool.selectSticky(SESSION_ONE)?.alias === 'a' && pool.selectSticky(SESSION_TWO)?.alias === 'b');
}

// ======================================================================
//  Summary
// ======================================================================
console.log(`\n${'='.repeat(70)}`);
console.log(`  ${pass} pass, ${fail} fail`);
console.log(`${'='.repeat(70)}`);
if (fail > 0) process.exit(1);
