// Redis-backed reference implementation of the SAME lock contract
// cloudflare/refresh-lock/worker.mjs speaks — dario's client code
// (src/accounts.ts doRefreshAccountTokenDistributed) doesn't know or care
// which backend is behind DARIO_REFRESH_LOCK_URL, so this is a drop-in
// alternative for operators who can't or don't want to depend on
// Cloudflare (airgapped environments, or just already running Redis in
// their own k8s cluster — dario#993 discussion, 2026-08-18).
//
// Same two-part correctness property as the Cloudflare version: a bare
// mutex isn't enough, because Anthropic invalidates the previous
// refresh_token on every refresh — a caller that loses the lock race
// must adopt the WINNER's fresh credentials, not just wait its turn to
// attempt its own (guaranteed-stale) refresh. `creds:<alias>` carries
// that handoff for CREDS_KEEP_MS (30 days), not minutes: replicas tick on
// their own phase, and one arriving after a short window refreshed with a
// token its peer had already rotated away (dario#1733). /peek reads it
// without the lock, so every instance checks it before deciding to refresh.
//
// Auth: same shared-bearer-token shape as the Cloudflare Worker
// (LOCK_TOKEN env var here instead of a Worker secret) — this process
// holds OAuth refresh tokens in transit, treat it like any other
// credential-bearing internal service.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { RespClient } from './resp-client.mjs';

const PORT = Number(process.env.PORT || 8080);
const LOCK_TOKEN = process.env.LOCK_TOKEN;
if (!LOCK_TOKEN) {
  console.error('LOCK_TOKEN is required (shared bearer secret — must match DARIO_REFRESH_LOCK_TOKEN on every dario instance).');
  process.exit(1);
}

const redis = new RespClient({
  host: process.env.REDIS_HOST || '127.0.0.1',
  port: Number(process.env.REDIS_PORT || 6379),
  password: process.env.REDIS_PASSWORD || undefined,
});

// Safe release: only delete the lock if the caller is still the holder.
// Without this, a slow caller whose lease already expired-and-was-
// reassigned would delete the NEW holder's lock out from under them.
const RELEASE_SCRIPT =
  "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end";

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf-8');
  return raw ? JSON.parse(raw) : {};
}

// How long creds:<alias> is kept after a release. It is the latest member of
// the account's token family, and only a caller holding an OLDER member is
// ever handed it, so its age never makes it worse than what that caller has:
// the caller's own refresh token was rotated away by the refresh that wrote
// this entry. It must outlast the longest gap between two replicas'
// refreshes (dario#1733), so it is kept past the ~28-day grant wall, after
// which the family is dead anyway; the TTL only clears out aliases nobody
// refreshes any more.
const CREDS_KEEP_MS = 30 * 86_400_000;

// Whether the cached credentials are newer than the caller's. A newer GRANT
// wins outright: a re-login on one replica must not be overwritten by
// another replica still refreshing the old grant, whose access tokens can
// expire later. A record with no grant time orders by when it was imported.
// A sign-in again (it lists the tokens it replaced) is newer than a record
// with neither time; any other such record, and the same grant, are weighed
// by expiry, the later winning, as it always has.
// Same rule in cloudflare/refresh-lock/worker.mjs.
function signedInAgain(record) {
  return !!record && Array.isArray(record.replacedRefreshTokenHashes) && record.replacedRefreshTokenHashes.length > 0;
}

// When a record was granted, or else imported (a keychain import with no grant time).
function orderTime(grantedAt, importedAt) {
  if (Number.isFinite(grantedAt)) return grantedAt;
  return Number.isFinite(importedAt) ? importedAt : null;
}

// `current` is the caller's record: { expiresAt, grantedAt, importedAt, signedInAgain }.
function isNewer(cached, current) {
  if (!cached || typeof cached !== 'object' || typeof cached.expiresAt !== 'number') return false;
  const a = orderTime(cached.grantedAt, cached.importedAt), b = orderTime(current.grantedAt, current.importedAt);
  if (a !== null && b !== null && a !== b) return a > b;
  // A sign-in again (it lists the tokens it replaced) is newer than a record with neither time,
  // which holds the old grant; any other such record is weighed by expiry.
  if ((a !== null) !== (b !== null) && (a !== null ? signedInAgain(cached) : current.signedInAgain === true)) return a !== null;
  return !current.expiresAt || cached.expiresAt > current.expiresAt;
}

function callerRecord(body) {
  return { expiresAt: body.currentExpiresAt, grantedAt: body.currentGrantedAt, importedAt: body.currentImportedAt, signedInAgain: body.currentSignedInAgain };
}

async function cachedCredentials(alias) {
  const raw = await redis.send('GET', `creds:${alias}`);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

async function handleAcquire(alias, body, res) {
  const { holder, ttlMs } = body;
  if (!holder || typeof holder !== 'string') return json(res, 400, { error: 'holder required' });
  const ttl = Number.isFinite(ttlMs) ? Math.min(Math.max(ttlMs, 1000), 60_000) : 20_000;

  // Checked BEFORE the lock, unconditionally — the fix for the bug the
  // Cloudflare version's first draft had: a caller arriving just AFTER
  // the winner already released must adopt the fresh credentials, not
  // just see the lock free and redundantly refresh.
  const cached = await cachedCredentials(alias);
  if (isNewer(cached, callerRecord(body))) {
    return json(res, 200, { acquired: false, credentials: cached });
  }

  const lockId = randomUUID();
  const setResult = await redis.send('SET', `lock:${alias}`, lockId, 'NX', 'PX', String(ttl));
  if (setResult === 'OK') return json(res, 200, { acquired: true, lockId });

  const remaining = await redis.send('PTTL', `lock:${alias}`);
  return json(res, 200, { acquired: false, retryAfterMs: typeof remaining === 'number' && remaining > 0 ? remaining : ttl });
}

async function handleRelease(alias, body, res) {
  const { holder, lockId, credentials } = body;
  if (!holder || typeof holder !== 'string') return json(res, 400, { error: 'holder required' });
  if (!lockId || typeof lockId !== 'string') return json(res, 400, { error: 'lockId required' });

  const deleted = await redis.send('EVAL', RELEASE_SCRIPT, '1', `lock:${alias}`, lockId);
  if (deleted !== 1) return json(res, 409, { released: false, reason: 'not holder' });

  if (credentials && typeof credentials === 'object') {
    await redis.send('SET', `creds:${alias}`, JSON.stringify(credentials), 'PX', String(CREDS_KEEP_MS));
  }
  return json(res, 200, { released: true });
}

// Read-only: the cached credentials when they are newer than the caller's,
// else none. Never takes the lock. Each instance asks on every refresh tick
// so a replica picks up a peer's rotation within one tick, not at its own
// refresh window hours later.
async function handlePeek(alias, body, res) {
  const cached = await cachedCredentials(alias);
  return json(res, 200, isNewer(cached, callerRecord(body)) ? { credentials: cached } : {});
}

// Shared pool state (dario's src/pool-sync.ts): the readings and sticky
// bindings instances exchange. Seats live in one hash so a pull is a single
// HGETALL; the client ignores readings older than its 6h horizon, so no
// per-field TTL is needed and the hash is bounded by the alias set. Sticky
// bindings are plain keys with the TTL the client asked for.
const SEATS_KEY = 'pool:seats';
const STICKY_MAX_TTL_MS = 24 * 3_600_000;
// Compare-and-set on the reading's `at`: a report only replaces the stored
// record when it is strictly newer. Reports from different instances can
// arrive out of order (a stalled POST resuming after a peer's fresher one),
// and an unconditional write would put an older, non-rejected reading back
// over a newer 429. Atomic in Redis; returns 1 when stored, 0 when ignored.
const SEAT_CAS_SCRIPT =
  "local cur = redis.call('HGET', KEYS[1], ARGV[1]) " +
  "if cur then local c = cjson.decode(cur) if c.at and tonumber(c.at) >= tonumber(ARGV[2]) then return 0 end end " +
  "redis.call('HSET', KEYS[1], ARGV[1], ARGV[3]) return 1";
async function handlePool(m, body, res) {
  const [, kind, seatAlias, stickyKey, stickyAction] = m;
  if (kind.startsWith('seat/')) {
    const alias = decodeURIComponent(seatAlias);
    if (!body || typeof body.instance !== 'string' || typeof body.at !== 'number' || !body.snapshot || typeof body.snapshot !== 'object') {
      return json(res, 400, { error: 'instance, at, snapshot required' });
    }
    const record = JSON.stringify({ instance: body.instance, at: body.at, snapshot: body.snapshot, rejected: body.rejected === true });
    const stored = await redis.send('EVAL', SEAT_CAS_SCRIPT, '1', SEATS_KEY, alias, String(body.at), record);
    return json(res, 200, { ok: true, stored: stored === 1 });
  }
  if (kind === 'seats') {
    const flat = await redis.send('HGETALL', SEATS_KEY);
    const seats = {};
    for (let i = 0; i + 1 < (flat?.length ?? 0); i += 2) {
      try { seats[flat[i]] = JSON.parse(flat[i + 1]); } catch { /* a corrupt field is skipped, not fatal */ }
    }
    return json(res, 200, { seats });
  }
  const key = decodeURIComponent(stickyKey);
  if (stickyAction === 'bind') {
    if (!body || typeof body.alias !== 'string' || body.alias.length === 0) return json(res, 400, { error: 'alias required' });
    const ttl = Number.isFinite(body.ttlMs) ? Math.min(Math.max(body.ttlMs, 1000), STICKY_MAX_TTL_MS) : 6 * 3_600_000;
    await redis.send('SET', `sticky:${key}`, body.alias, 'PX', String(ttl));
    return json(res, 200, { ok: true });
  }
  const alias = await redis.send('GET', `sticky:${key}`);
  return json(res, 200, { alias: typeof alias === 'string' && alias.length > 0 ? alias : null });
}

// Shared account registry (dario's src/account-sync.ts): every seat's
// credentials, so a replica that boots with an empty accounts directory gets
// the pool its peers hold, and a removal reaches every replica. Records and
// removal markers are two hashes keyed by alias. Neither expires: a record
// is the current credential for its alias until a newer one or a removal
// replaces it, and a marker is what stops a replica that was offline from
// pushing the removed account back.
// ChatGPT seats (`/codex-accounts/...`, dario's src/codex-account-sync.ts) are
// a second pair under the same rules, since aliases are a namespace per engine.
const REGISTRY_KEYS = {
  accounts: { records: 'accounts:records', removed: 'accounts:removed' },
  'codex-accounts': { records: 'codex-accounts:records', removed: 'codex-accounts:removed' },
};
// Store a record only when it is newer than the stored one (the isNewer rule
// above: a newer grant, or the same grant with a later expiry) and, when the
// alias has a removal marker, only when it was granted after that removal.
// Storing clears the marker. Returns 1 when stored, 0 when refused.
// ARGV: alias, record JSON, grantedAt ('' when absent), expiresAt.
const ACCOUNT_PUT_SCRIPT =
  "local g = tonumber(ARGV[3]) local e = tonumber(ARGV[4]) " +
  "local rm = redis.call('HGET', KEYS[2], ARGV[1]) " +
  "if rm and (not g or g <= tonumber(rm)) then return 0 end " +
  "local cur = redis.call('HGET', KEYS[1], ARGV[1]) " +
  "if cur then local c = cjson.decode(cur) local cg = tonumber(c.grantedAt) " +
  "local cs = type(c.replacedRefreshTokenHashes) == 'table' and #c.replacedRefreshTokenHashes > 0 " +
  "local a = g or tonumber(ARGV[6]) local b = cg or tonumber(c.importedAt) " +
  "if a and b and a ~= b then if a < b then return 0 end " +
  "elseif b and not a and cs then return 0 " +
  "elseif a and not b and ARGV[5] == '1' then " +
  "elseif tonumber(c.expiresAt) and e <= tonumber(c.expiresAt) then return 0 end end " +
  "redis.call('HSET', KEYS[1], ARGV[1], ARGV[2]) " +
  "if rm then redis.call('HDEL', KEYS[2], ARGV[1]) end return 1";
// Delete the record unless it was granted after the removal (a later login
// wins), and keep the latest removal time as the marker. Returns 1 when the
// removal took effect, 0 when a later grant kept the record.
// ARGV: alias, removedAt.
const ACCOUNT_REMOVE_SCRIPT =
  "local at = tonumber(ARGV[2]) " +
  "local cur = redis.call('HGET', KEYS[1], ARGV[1]) " +
  "if cur then local c = cjson.decode(cur) local cg = tonumber(c.grantedAt) " +
  "if cg and cg > at then return 0 end redis.call('HDEL', KEYS[1], ARGV[1]) end " +
  "local rm = tonumber(redis.call('HGET', KEYS[2], ARGV[1])) " +
  "if not rm or at > rm then redis.call('HSET', KEYS[2], ARGV[1], ARGV[2]) end return 1";

function validAccountRecord(alias, c) {
  return !!c && typeof c === 'object' && c.alias === alias && typeof c.accessToken === 'string'
    && typeof c.refreshToken === 'string' && typeof c.expiresAt === 'number' && Number.isFinite(c.expiresAt);
}

async function handleAccounts(m, body, res) {
  const [, family, kind, aliasRaw, action] = m;
  const { records: ACCOUNTS_KEY, removed: REMOVED_KEY } = REGISTRY_KEYS[family];
  if (kind === 'list') {
    const [flat, flatRemoved] = await Promise.all([redis.send('HGETALL', ACCOUNTS_KEY), redis.send('HGETALL', REMOVED_KEY)]);
    const accounts = {};
    for (let i = 0; i + 1 < (flat?.length ?? 0); i += 2) {
      try { accounts[flat[i]] = JSON.parse(flat[i + 1]); } catch { /* a corrupt field is skipped, not fatal */ }
    }
    const removed = {};
    for (let i = 0; i + 1 < (flatRemoved?.length ?? 0); i += 2) {
      const at = Number(flatRemoved[i + 1]);
      if (Number.isFinite(at)) removed[flatRemoved[i]] = at;
    }
    return json(res, 200, { accounts, removed });
  }
  const alias = decodeURIComponent(aliasRaw);
  if (action === 'put') {
    const c = body?.credentials;
    if (!validAccountRecord(alias, c)) return json(res, 400, { error: 'credentials for this alias required' });
    const granted = Number.isFinite(c.grantedAt) ? String(c.grantedAt) : '';
    const stored = await redis.send('EVAL', ACCOUNT_PUT_SCRIPT, '2', ACCOUNTS_KEY, REMOVED_KEY, alias, JSON.stringify(c), granted, String(c.expiresAt), signedInAgain(c) ? '1' : '', Number.isFinite(c.importedAt) ? String(c.importedAt) : '');
    return json(res, 200, { stored: stored === 1 });
  }
  if (!body || typeof body.removedAt !== 'number' || !Number.isFinite(body.removedAt)) return json(res, 400, { error: 'removedAt required' });
  const removed = await redis.send('EVAL', ACCOUNT_REMOVE_SCRIPT, '2', ACCOUNTS_KEY, REMOVED_KEY, alias, String(body.removedAt));
  return json(res, 200, { removed: removed === 1 });
}

// Pending admin API logins (dario's src/admin-api.ts): the PKCE verifier and
// state of a login started on one replica, so another can complete it. One
// hash per engine, alias to record, stored as the account records are. Each
// record carries the lapse (`lapse`, ms) the client asked for, up to
// MAX_LOGIN_TTL_MS. A get never writes and answers null for a lapsed record.
// A put drops the lapsed records, refuses a new alias past MAX_PENDING_LOGINS,
// and, with `create`, refuses to replace a live record. A remove deletes only
// the record whose state it names. Redis drops the whole hash at the newest
// lapse of any record in it, so a lapsed record that no later put collects is
// held no longer than that. Same rules as cloudflare/refresh-lock/worker.mjs,
// which drops each record at its own lapse.
const MAX_PENDING_LOGINS = 64;
const MAX_LOGIN_TTL_MS = 3_600_000;
// ARGV: alias, record JSON, now, cap, create ('1' or '0'). Returns 1 when
// stored, 0 when full, 2 when taken.
const LOGIN_PUT_SCRIPT =
  "local all = redis.call('HGETALL', KEYS[1]) local others = 0 local has = false local last = 0 " +
  "for i = 1, #all, 2 do " +
  "local r = cjson.decode(all[i + 1]) " +
  "if tonumber(r.lapse) <= tonumber(ARGV[3]) then redis.call('HDEL', KEYS[1], all[i]) " +
  "elseif all[i] == ARGV[1] then has = true " +
  "else others = others + 1 if tonumber(r.lapse) > last then last = tonumber(r.lapse) end end end " +
  "if has and ARGV[5] == '1' then return 2 end " +
  "if not has and others >= tonumber(ARGV[4]) then return 0 end " +
  "local mine = tonumber(cjson.decode(ARGV[2]).lapse) if mine > last then last = mine end " +
  "redis.call('HSET', KEYS[1], ARGV[1], ARGV[2]) redis.call('PEXPIREAT', KEYS[1], last) return 1";
// Delete the record only if its state is ARGV[2]. Returns 1 when it was live.
// ARGV: alias, state, now.
const LOGIN_REMOVE_SCRIPT =
  "local cur = redis.call('HGET', KEYS[1], ARGV[1]) if not cur then return 0 end " +
  "local r = cjson.decode(cur) if r.state ~= ARGV[2] then return 0 end " +
  "redis.call('HDEL', KEYS[1], ARGV[1]) " +
  "if tonumber(r.lapse) <= tonumber(ARGV[3]) then return 0 end return 1";

function liveLogin(raw, now) {
  let r;
  try { r = JSON.parse(raw); } catch { return null; }
  return r && typeof r === 'object' && Number(r.lapse) > now ? r : null;
}

async function handleLogins(m, body, res) {
  const [, engine, kind, aliasRaw, action] = m;
  const key = `logins:${engine}`;
  const now = Date.now();
  if (kind === 'list') {
    const flat = await redis.send('HGETALL', key);
    const aliases = [];
    for (let i = 0; i + 1 < (flat?.length ?? 0); i += 2) if (liveLogin(flat[i + 1], now)) aliases.push(flat[i]);
    return json(res, 200, { aliases });
  }
  const alias = decodeURIComponent(aliasRaw);
  if (action === 'put') {
    const l = body?.login;
    if (!l || typeof l !== 'object' || typeof l.codeVerifier !== 'string' || l.codeVerifier.length === 0
        || typeof l.state !== 'string' || l.state.length === 0 || typeof l.expiresAt !== 'number' || !Number.isFinite(l.expiresAt)) {
      return json(res, 400, { error: 'login required' });
    }
    // Whole milliseconds: PEXPIREAT in the put script refuses a fraction.
    const ttl = Number.isFinite(body.ttlMs) ? Math.trunc(Math.min(Math.max(body.ttlMs, 1000), MAX_LOGIN_TTL_MS)) : 10 * 60_000;
    const record = JSON.stringify({ codeVerifier: l.codeVerifier, state: l.state, expiresAt: l.expiresAt, lapse: now + ttl });
    const out = await redis.send('EVAL', LOGIN_PUT_SCRIPT, '1', key, alias, record, String(now), String(MAX_PENDING_LOGINS), body.create === true ? '1' : '0');
    if (out === 1) return json(res, 200, { stored: true });
    return json(res, 200, out === 2 ? { stored: false, taken: true } : { stored: false, full: true });
  }
  if (action === 'get') {
    const raw = await redis.send('HGET', key, alias);
    const r = raw ? liveLogin(raw, now) : null;
    return json(res, 200, { login: r ? { codeVerifier: r.codeVerifier, state: r.state, expiresAt: r.expiresAt } : null });
  }
  if (!body || typeof body.state !== 'string' || body.state.length === 0) return json(res, 400, { error: 'state required' });
  const removed = await redis.send('EVAL', LOGIN_REMOVE_SCRIPT, '1', key, alias, body.state, String(now));
  return json(res, 200, { removed: removed === 1 });
}

const server = createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${LOCK_TOKEN}`) return json(res, 401, { error: 'unauthorized' });
  if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });

  const pool = req.url.match(/^\/pool\/(seat\/([^/]+)|seats|sticky\/([^/]+)\/(bind|get))$/);
  const accounts = req.url.match(/^\/(accounts|codex-accounts)\/(list|([^/]+)\/(put|remove))$/);
  const logins = req.url.match(/^\/logins\/(claude|codex)\/(list|([^/]+)\/(put|get|remove))$/);
  const m = req.url.match(/^\/lock\/([^/]+)\/(acquire|release|peek)$/);
  if (!m && !pool && !accounts && !logins) return json(res, 404, { error: 'not found' });
  const [, aliasRaw, action] = m ?? [];
  const alias = aliasRaw ? decodeURIComponent(aliasRaw) : '';

  try {
    const body = await readBody(req);
    if (pool) { await handlePool(pool, body, res); return; }
    if (accounts) { await handleAccounts(accounts, body, res); return; }
    if (logins) { await handleLogins(logins, body, res); return; }
    if (action === 'acquire') await handleAcquire(alias, body, res);
    else if (action === 'peek') await handlePeek(alias, body, res);
    else await handleRelease(alias, body, res);
  } catch (e) {
    console.error('[redis-lock] request failed', { method: req.method, url: req.url, error: e });
    json(res, 500, { error: 'internal error' });
  }
});

server.listen(PORT, () => {
  console.log(`[redis-lock] listening on :${PORT}, redis=${process.env.REDIS_HOST || '127.0.0.1'}:${process.env.REDIS_PORT || 6379}`);
});
