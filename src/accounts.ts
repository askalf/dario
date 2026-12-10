/**
 * Multi-account credential storage.
 *
 * Accounts live at `~/.dario/accounts/<alias>.json`. Single-account dario
 * uses `~/.dario/credentials.json` (plus the CC file + OS keychain fallback
 * paths in oauth.ts). Any file in `~/.dario/accounts/` activates the proxy's
 * pool mode (one account is enough — dario#618; see pool.ts). Each account
 * has its own independent OAuth lifecycle and can refresh without affecting
 * the others.
 *
 * `ensureLoginCredentialsInPool` (below) bridges the two stores on the
 * first `dario accounts add` — it promotes the user's existing login
 * credentials into the pool under a reserved alias so the login account
 * keeps serving once pool routing takes over.
 *
 * OAuth config (client_id, scopes, authorize URL, token URL) comes from
 * dario's cc-oauth-detect scanner — the same source the single-account
 * path already uses. No hardcoded client IDs here.
 */
import { readFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID, randomBytes, createHash, scrypt } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { detectCCOAuthConfig } from './cc-oauth-detect.js';
import { loadCredentials, saveCredentialsTokens, buildManualAuthorizeUrl, parseManualPaste, readLineFromStdin, enumerateKeychainCredentials, tokenRefreshDisabled, refreshDisabledError, type KeychainEntry, type CredentialsFile } from './oauth.js';
import { openBrowser } from './open-browser.js';
import { redactSecrets } from './redact.js';
import { durableWriteFile } from './durable-write.js';
import { AccountLockedError, withAccountLock } from './account-lock.js';

const MANUAL_REDIRECT_URI = 'https://platform.claude.com/oauth/code/callback';

const DARIO_DIR = join(homedir(), '.dario');
const ACCOUNTS_DIR = join(DARIO_DIR, 'accounts');

/**
 * Normalize a caller-supplied alias into a filesystem-safe leaf name.
 * Strips any directory component (traversal, absolute paths) and rejects
 * aliases that don't match the allowed charset. CLI input is already
 * constrained, but the accounts API is importable — defense in depth.
 */
function safeAliasPath(alias: string): string | null {
  if (typeof alias !== 'string' || alias.length === 0) return null;
  const leaf = basename(alias);
  if (leaf !== alias) return null;
  if (leaf === '.' || leaf === '..') return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9_\-.]{0,63}$/.test(leaf)) return null;
  return join(ACCOUNTS_DIR, `${leaf}.json`);
}

/** Whether `alias` is one an account file can be stored under. */
export function isValidAccountAlias(alias: string): boolean {
  return safeAliasPath(alias) !== null;
}

export interface AccountCredentials {
  alias: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  deviceId: string;
  accountUuid: string;
  /** Epoch ms of the OAuth grant; see OAuthTokens.grantedAt / refresh-grant.ts. */
  grantedAt?: number;
  /**
   * An scrypt hash (hex) of each whole refresh token a sign-in again (`--force-reauth`)
   * replaced on this seat, never the tokens themselves; every sign-in again adds
   * one. Another store (Claude Code's own) can still hold such an old grant's
   * token, and nothing else tells it apart from a fresh login there: the
   * startup resync never takes one back.
   */
  replacedRefreshTokenHashes?: string[];
  /**
   * Anthropic organization behind the token (`anthropic-organization-id` on
   * responses), observed by the proxy the first time the seat serves and
   * written here with the seat's next token refresh. Absent until then, and
   * on a fresh grant.
   */
  organizationId?: string;
  /**
   * The Anthropic account uuid this grant belongs to, from the OAuth profile
   * (`fetchOAuthProfile`) at grant time — or, for a record from before this
   * field, on its next token refresh. THE fact that says whether two aliases
   * are one subscription (dario#1244, #1263); everything else was inference.
   */
  accountId?: string;
  /** Email on that account. Masked on every listing (`maskEmail`); stored whole. */
  accountEmail?: string;
  /** `organization.organization_type` / `rate_limit_tier` / `seat_tier` from the same profile. */
  organizationType?: string;
  rateLimitTier?: string;
  seatTier?: string;
  /**
   * Where `deviceId`/`accountUuid` came from: the machine's Claude Code identity,
   * or generated for this alias. Absent on records written before this field.
   */
  identityFrom?: IdentitySource;
}

export type IdentitySource = 'claude-code' | 'generated';

async function ensureDir(): Promise<void> {
  await mkdir(ACCOUNTS_DIR, { recursive: true, mode: 0o700 });
}

export async function listAccountAliases(): Promise<string[]> {
  try {
    await ensureDir();
    const entries = await readdir(ACCOUNTS_DIR);
    return entries.filter(f => f.endsWith('.json')).map(f => f.replace('.json', ''));
  } catch {
    return [];
  }
}

export async function loadAccount(alias: string): Promise<AccountCredentials | null> {
  const path = safeAliasPath(alias);
  if (!path) return null;
  try {
    const raw = await readFile(path, 'utf-8');
    return JSON.parse(raw) as AccountCredentials;
  } catch {
    return null;
  }
}

export async function loadAllAccounts(): Promise<AccountCredentials[]> {
  const aliases = await listAccountAliases();
  const loaded = await Promise.all(aliases.map(a => loadAccount(a)));
  return loaded.filter((a): a is AccountCredentials => a !== null);
}

// Writes and removals of one account file run one at a time, in call order.
// A check-then-write (adoptSharedCredentials) runs inside the same chain, so
// a login saved or a removal made while it waited on the network lands
// either before its check, which then sees it, or after its write.
const accountWrites = new Map<string, Promise<unknown>>();
function serializeAccountWrite<T>(alias: string, fn: () => Promise<T>): Promise<T> {
  const next = (accountWrites.get(alias) ?? Promise.resolve()).then(fn);
  const tail = next.catch(() => {});
  accountWrites.set(alias, tail);
  void tail.then(() => { if (accountWrites.get(alias) === tail) accountWrites.delete(alias); });
  return next;
}

// How long a write waits for another process to let go of the account file's lock. A holder
// keeps it for one read and one write, so a lock still held after this was left by a process
// that stopped while it held it (account-lock.ts: the operator deletes it).
const ACCOUNT_LOCK_WAIT_MS = 35_000;

/**
 * Run `fn` in the alias's write chain, holding the account file's lock
 * (account-lock.ts), for every write that depends on what the file holds and
 * every removal: a check and the write or removal after it then cannot
 * interleave with another dario process's (a `dario accounts remove`, a sign-in
 * again, a refresh), as the chain alone keeps them from interleaving in this
 * process. Always the chain first, then the lock, so the two cannot deadlock.
 */
function lockedAccountWrite<T>(alias: string, path: string, fn: () => Promise<T>, waitMs = ACCOUNT_LOCK_WAIT_MS): Promise<T> {
  return serializeAccountWrite(alias, async () => {
    await ensureDir();
    return withAccountLock(path, waitMs, fn);
  });
}

/**
 * Whether `candidate` holds newer credentials than `current`. A newer grant
 * (a fresh login) wins outright, since an older grant's refreshed access
 * token can expire later. Same grant, or a grant time missing on either
 * side: the later expiry wins. This is the rule for the `login` seat against
 * credentials.json, which can hold Claude Code's own token: that never
 * carries a grant time, so its absence says nothing about its age there.
 */
export function credentialsAreNewer(
  candidate: { expiresAt: number; grantedAt?: number },
  current: { expiresAt?: number; grantedAt?: number },
): boolean {
  const a = candidate.grantedAt, b = current.grantedAt;
  if (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b) && a !== b) return a > b;
  return candidate.expiresAt > (current.expiresAt ?? 0);
}

export async function saveAccount(creds: AccountCredentials): Promise<void> {
  const path = safeAliasPath(creds.alias);
  if (!path) throw new Error(`invalid account alias: ${creds.alias}`);
  await serializeAccountWrite(creds.alias, () => writeAccountFile(path, creds));
}

// Test-only: awaited at the start of every account file write, so a test can
// hold a write open and queue other work behind it. Null in production.
let accountWriteHookForTest: (() => Promise<void>) | null = null;
export function _setAccountWriteHookForTest(hook: (() => Promise<void>) | null): void {
  accountWriteHookForTest = hook;
}

async function writeAccountFile(path: string, creds: AccountCredentials): Promise<void> {
  if (accountWriteHookForTest) await accountWriteHookForTest();
  await ensureDir();
  // Durable write (dario#790): fsync the temp file + parent dir so a rotated
  // refresh token survives an abrupt container recreate. A plain rename left
  // the data in the page cache; `docker rm -f` (SIGKILL) discarded it and the
  // bind-mounted file reverted to the mint content, stranding every recreate
  // after >8h on a rotated-away refresh token.
  await durableWriteFile(path, JSON.stringify(creds, null, 2), 0o600);
}

// When this process removed each account file, epoch ms, set inside the
// alias's write chain. The shared account registry (account-sync.ts)
// publishes these and treats them as removal markers, so a registry read
// that was already out when the file went cannot bring it back.
const localRemovals = new Map<string, number>();

/** The account files this process has removed, alias to epoch ms. */
export function localAccountRemovals(): ReadonlyMap<string, number> {
  return new Map(localRemovals);
}

export async function removeAccount(alias: string): Promise<boolean> {
  const path = safeAliasPath(alias);
  if (!path) return false;
  return lockedAccountWrite(alias, path, async () => {
    try {
      await unlink(path);
      localRemovals.set(alias, Date.now());
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Whether credentials outlive a removal made at `removedAt`: granted after
 * it, so a login that came later. With no removal, every record does. A
 * record with no grant time predates grant times, so it predates the removal.
 */
export function grantedAfter(creds: { grantedAt?: number }, removedAt: number | undefined): boolean {
  if (removedAt === undefined) return true;
  return typeof creds.grantedAt === 'number' && Number.isFinite(creds.grantedAt) && creds.grantedAt > removedAt;
}

/**
 * Write a record read from the shared account registry (account-sync.ts),
 * inside the alias's write chain. Skipped when this process removed the file
 * at or after `fetchedAt`, since the registry was read before that removal,
 * and when the file already holds credentials at least as new that outlive
 * `removedAt`. `replaced` is the record the write overwrote.
 */
export async function saveSharedAccount(
  creds: AccountCredentials,
  opts: { fetchedAt: number; removedAt?: number },
): Promise<{ saved: boolean; replaced?: AccountCredentials }> {
  const path = safeAliasPath(creds.alias);
  if (!path) return { saved: false };
  return lockedAccountWrite(creds.alias, path, async () => {
    const removedHere = localRemovals.get(creds.alias);
    if (removedHere !== undefined && removedHere >= opts.fetchedAt) return { saved: false };
    const current = await loadAccount(creds.alias);
    if (current && grantedAfter(current, opts.removedAt) && !credentialsAreNewer(creds, current)) return { saved: false };
    await writeAccountFile(path, creds);
    return { saved: true, replaced: current ?? undefined };
  });
}

/**
 * Remove an account file because the shared account registry holds a
 * removal made at `removedAt`, inside the alias's write chain. A file granted
 * after the removal is a later login and is kept. Not recorded in
 * localAccountRemovals: publishing it again under a later time would remove
 * a login a peer made between the two.
 */
export async function removeSharedAccount(alias: string, removedAt: number): Promise<boolean> {
  const path = safeAliasPath(alias);
  if (!path) return false;
  return lockedAccountWrite(alias, path, async () => {
    const current = await loadAccount(alias);
    if (!current || grantedAfter(current, removedAt)) return false;
    try {
      await unlink(path);
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Carry the organization the proxy observed on a seat into a record that is
 * about to be written anyway — its token refresh (dario#1244). The observation
 * reaches disk without a write of its own: a read-modify-write of a seat file
 * from the request path could land after a refresh's write and put the burned
 * refresh token back, stranding the credential family. A record that already
 * states an organization keeps it.
 */
export function withObservedOrganization<T extends { organizationId?: string }>(record: T, observed: string | undefined): T {
  if (record.organizationId || !observed) return record;
  return { ...record, organizationId: observed };
}

/** Detect deviceId + accountUuid from an installed Claude Code. */
export async function detectClaudeIdentity(): Promise<{ deviceId: string; accountUuid: string } | null> {
  const paths = [
    join(homedir(), '.claude', '.claude.json'),
    join(homedir(), '.claude.json'),
  ];

  for (const p of paths) {
    try {
      const raw = await readFile(p, 'utf-8');
      const data = JSON.parse(raw);
      const deviceId = data.userID || data.installId || data.deviceId || '';
      const accountUuid = data.oauthAccount?.accountUuid || data.accountUuid || '';
      if (deviceId || accountUuid) {
        return { deviceId, accountUuid };
      }
    } catch { /* try next */ }
  }
  return null;
}

/**
 * The OAuth profile behind an access token. This is what an Anthropic
 * subscription token can say about itself, and dario never asked (#1263):
 * the account uuid, its email, the organization uuid and tier fields. Probed
 * 2026-09-08 with a live token — `account.uuid`, `account.email`,
 * `organization.uuid`, `organization.rate_limit_tier`, `organization.seat_tier`
 * are all present. Read-only, one GET, and it is the one fact that settles
 * "are these two aliases the same subscription" without guessing.
 */
export const OAUTH_PROFILE_URL = 'https://api.anthropic.com/api/oauth/profile';

export interface OAuthProfile {
  accountId: string;
  accountEmail?: string;
  organizationId?: string;
  organizationType?: string;
  rateLimitTier?: string;
  seatTier?: string;
}

/**
 * Fetch the profile for `accessToken`. Null on ANY failure — a non-2xx, a
 * timeout, a body without an account uuid — because identity is a nicety
 * layered on a grant that already succeeded; a profile outage must never
 * turn a working login into a failed one.
 */
export async function fetchOAuthProfile(accessToken: string, fetchImpl: typeof fetch = fetch): Promise<OAuthProfile | null> {
  try {
    const res = await fetchImpl(OAUTH_PROFILE_URL, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        'anthropic-beta': 'oauth-2025-04-20',
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const data = await res.json() as {
      account?: { uuid?: unknown; email?: unknown };
      organization?: { uuid?: unknown; organization_type?: unknown; rate_limit_tier?: unknown; seat_tier?: unknown };
    };
    const uuid = data.account?.uuid;
    if (typeof uuid !== 'string' || uuid.length === 0) return null;
    const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
    const profile: OAuthProfile = { accountId: uuid };
    const email = str(data.account?.email);
    if (email) profile.accountEmail = email;
    const org = str(data.organization?.uuid);
    if (org) profile.organizationId = org;
    const orgType = str(data.organization?.organization_type);
    if (orgType) profile.organizationType = orgType;
    const tier = str(data.organization?.rate_limit_tier);
    if (tier) profile.rateLimitTier = tier;
    const seat = str(data.organization?.seat_tier);
    if (seat) profile.seatTier = seat;
    return profile;
  } catch {
    return null;
  }
}

/** The record fields a profile fills in; nothing when there is no profile. */
export function profileFields(profile: OAuthProfile | null): Partial<AccountCredentials> {
  if (!profile) return {};
  const out: Partial<AccountCredentials> = { accountId: profile.accountId };
  if (profile.accountEmail) out.accountEmail = profile.accountEmail;
  if (profile.organizationId) out.organizationId = profile.organizationId;
  if (profile.organizationType) out.organizationType = profile.organizationType;
  if (profile.rateLimitTier) out.rateLimitTier = profile.rateLimitTier;
  if (profile.seatTier) out.seatTier = profile.seatTier;
  return out;
}

/**
 * Which client identity a NEW alias presents in `metadata.user_id`.
 *
 * Every add path used to copy the machine's Claude Code identity into every
 * alias when one was installed. On a machine running a pool of colleagues'
 * tokens that meant 18 different OAuth accounts all presenting ONE
 * `device_id`/`account_uuid` (dario#1244, 2026-09-08) — and Anthropic ties what
 * it sees to that identity (doctor-core.ts, identity drift: the bearer is
 * cross-validated against it). The startup banner says as much: "requests
 * may be billed as Extra Usage" without one.
 *
 * Rule: the local Claude Code identity belongs to the account it was granted
 * to. A new alias takes it only when no other alias holds it, or when the
 * holder is PROVEN to be the same account (same OAuth `accountId`). Otherwise
 * the alias gets its own — the same fresh identity a machine without Claude
 * Code has always produced, which the fleet box runs every seat on.
 */
export async function chooseClientIdentity(
  existing: readonly AccountCredentials[],
  profile: OAuthProfile | null,
  local?: { deviceId: string; accountUuid: string } | null,
): Promise<{ deviceId: string; accountUuid: string; identityFrom: IdentitySource }> {
  const cc = local === undefined ? await detectClaudeIdentity() : local;
  if (cc && (cc.deviceId || cc.accountUuid)) {
    const holder = existing.find((a) => a.deviceId === cc.deviceId && a.accountUuid === cc.accountUuid);
    const sameAccount = holder !== undefined && profile !== null
      && typeof holder.accountId === 'string' && holder.accountId === profile.accountId;
    if (!holder || sameAccount) return { deviceId: cc.deviceId, accountUuid: cc.accountUuid, identityFrom: 'claude-code' };
  }
  return { deviceId: randomUUID(), accountUuid: randomUUID(), identityFrom: 'generated' };
}

/**
 * Give each named alias its own client identity (`dario accounts identity
 * --fresh`). Tokens, organization and account identity are untouched — only
 * `deviceId`/`accountUuid` change, and the running proxy presents the new pair on
 * the seat's next request (pool.add takes a changed on-disk identity).
 * Returns the aliases rewritten; an unknown alias is skipped, not an error.
 */
export async function regenerateClientIdentity(aliases: readonly string[]): Promise<string[]> {
  const done: string[] = [];
  for (const alias of aliases) {
    const acc = await loadAccount(alias);
    if (!acc) continue;
    await saveAccount({ ...acc, deviceId: randomUUID(), accountUuid: randomUUID(), identityFrom: 'generated' });
    done.push(alias);
  }
  return done;
}

// Per-alias single-flight map: if a refresh is in flight for an alias,
// concurrent callers share the same promise instead of issuing parallel
// refresh_token requests. The pool's 15-min background timer is the only
// production caller today, but a slow network + refresh-on-acquire path
// (a plausible future addition) could otherwise race two refreshes for
// the same alias. Mirrors the guard in `oauth.ts` for the single-account
// path.
//
// This single-flight map only protects ONE PROCESS against itself — it
// says nothing about a second dario instance/pod refreshing the same
// account (dario#993, "HA mode"). See `doRefreshAccountTokenDistributed`
// below for the optional cross-process layer.
const accountRefreshesInFlight = new Map<string, Promise<AccountCredentials>>();

/** Refresh an account's OAuth token using dario's auto-detected CC OAuth config. */
export async function refreshAccountToken(creds: AccountCredentials): Promise<AccountCredentials> {
  // Borrow-don't-rotate: the pool path needs the same guard as the legacy one
  // in oauth.ts, and for the same reason — a rotation here logs out every
  // other holder of this account. Guarding only one of the two paths would
  // leave the hole open for whichever store the process happens to load.
  if (tokenRefreshDisabled()) throw refreshDisabledError();
  const inFlight = accountRefreshesInFlight.get(creds.alias);
  if (inFlight) return inFlight;
  const promise = doRefreshAccountTokenDistributed(creds).finally(() => {
    // Clear only if nobody else has replaced it in the meantime (belt-and-
    // suspenders; current code paths never overlap).
    if (accountRefreshesInFlight.get(creds.alias) === promise) {
      accountRefreshesInFlight.delete(creds.alias);
    }
  });
  accountRefreshesInFlight.set(creds.alias, promise);
  return promise;
}

// ── Distributed refresh lock (Cloudflare Durable Object) ────────────────
// The in-process guard above is a no-op across processes. Two SEPARATE
// dario instances refreshing the same account can still race: Anthropic
// invalidates the previous refresh_token on every refresh, so whichever
// instance's request lands second uses an already-rotated-away token and
// the account needs full re-auth. See cloudflare/refresh-lock/README.md
// for the full mechanism and why a bare lock alone doesn't fix this — the
// short version is that a caller who loses the race adopts the WINNER's
// fresh credentials instead of attempting its own (guaranteed-stale) one.
//
// Optional and additive: unset DARIO_REFRESH_LOCK_URL and this function is
// exactly `doRefreshAccountToken(creds)`, byte-identical to before this
// existed. Fails OPEN on any lock-service error (bad response, network
// error, timeout) — a Cloudflare outage must not block dario's own
// refresh, since the lock is a resilience nice-to-have layered on top of
// dario's actual job, not a new dependency dario's core function needs.
// Open means before the token runs out: while it still has
// LOCK_DOWN_DEFER_MS left, the refresh waits for a later tick instead
// (dario#1733).
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function refreshLockUrl(env = process.env): string | null {
  const v = env.DARIO_REFRESH_LOCK_URL;
  return v && v.length > 0 ? v.replace(/\/+$/, '') : null;
}
function refreshLockToken(env = process.env): string {
  return env.DARIO_REFRESH_LOCK_TOKEN || '';
}

interface LockAcquireResult {
  acquired: boolean;
  credentials?: AccountCredentials;
  retryAfterMs?: number;
  // Server-generated ownership token, returned by backends that refuse to
  // trust the client-supplied `holder` for ownership (both bundled
  // backends — every instance shares one LOCK_TOKEN, so a `holder` string
  // is an assertion, not proof). It must be echoed back on release or the
  // release is rejected. OPTIONAL so the same client also speaks to an
  // un-upgraded server or a third-party implementation of the contract
  // that issues none — DARIO_REFRESH_LOCK_URL still picks freely.
  lockId?: string;
}

async function lockCall<T>(path: string, body: unknown, env = process.env): Promise<T | null> {
  const base = refreshLockUrl(env);
  if (!base) return null;
  try {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${refreshLockToken(env)}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null; // fail OPEN — lock unavailable, not a hard error
    return (await res.json()) as T;
  } catch {
    return null; // network error / CF outage — fail OPEN
  }
}

/**
 * Adopt credentials another instance refreshed for this account, when the
 * lock service holds a newer copy than `local` (dario#1733). Returns the
 * newest credentials newer than `local`, saving them when the account file
 * is older; null when nothing newer is shared, the account is gone, no lock
 * service is set, or it cannot be reached. Never refreshes and never takes the lock. The
 * proxy asks at startup and on every refresh tick, so a replica runs on its
 * peer's rotation within one tick instead of carrying the old pair until its
 * own refresh window. "Newer" is the lock service's rule: a newer grant, or
 * the same grant with a later expiry.
 */
export async function adoptSharedCredentials(
  local: Pick<AccountCredentials, 'alias' | 'expiresAt' | 'grantedAt'>,
): Promise<AccountCredentials | null> {
  if (!refreshLockUrl()) return null;
  const res = await lockCall<{ credentials?: AccountCredentials }>(`/lock/${encodeURIComponent(local.alias)}/peek`, {
    currentExpiresAt: local.expiresAt,
    currentGrantedAt: local.grantedAt,
  });
  const shared = res?.credentials;
  // A lock service from before /peek answers 404, which lockCall turns into
  // null: nothing is adopted and refreshes go through /acquire as before.
  if (!shared || shared.alias !== local.alias || typeof shared.accessToken !== 'string'
      || typeof shared.refreshToken !== 'string' || typeof shared.expiresAt !== 'number') {
    return null;
  }
  // The service compared against `local` as it was when the request left.
  // Compare again against the file as it is now: a login may have landed
  // while the request was out, or the account may have been removed, and a
  // removed account stays removed. The file is never overwritten with older
  // credentials, but when it already holds something newer than `local`
  // (replicas sharing one accounts volume, where the peer saved its rotation
  // first) that is still handed back, so the caller's seat catches up.
  const path = safeAliasPath(shared.alias);
  if (!path) return null;
  return lockedAccountWrite(shared.alias, path, async () => {
    const current = await loadAccount(shared.alias);
    if (!current) return null;
    if (credentialsAreNewer(shared, current)) {
      await writeAccountFile(path, shared);
      return shared;
    }
    return credentialsAreNewer(current, local) ? current : null;
  });
}

// With the lock service unreachable, a refresh is put off while the access
// token has more than this left, since an uncoordinated refresh can rotate
// the token out from under a peer that is refreshing too. The background
// tick runs every 15 minutes and starts refreshing at 45 minutes left, so a
// token deferred at 20+ minutes is tried again with 5 to 20 minutes left,
// and refreshed then even if the service is still down.
const LOCK_DOWN_DEFER_MS = 20 * 60 * 1000;

// Adopted credentials with less than this left are refreshed straight away
// with the adopted refresh token, not handed back to be served: a peer that
// went quiet can leave a cached access token that is already expired, while
// its refresh token is still the live one.
const ADOPTED_MIN_LIFE_MS = 5 * 60 * 1000;

async function doRefreshAccountTokenDistributed(creds: AccountCredentials): Promise<AccountCredentials> {
  if (!refreshLockUrl()) return doRefreshAccountToken(creds);

  const holder = randomUUID();
  const MAX_ATTEMPTS = 8;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const res = await lockCall<LockAcquireResult>(`/lock/${encodeURIComponent(creds.alias)}/acquire`, {
      holder,
      ttlMs: 20_000,
      currentExpiresAt: creds.expiresAt,
      currentGrantedAt: creds.grantedAt,
    });

    if (res === null) {
      // Lock service unreachable. Hold off while the token has life left;
      // near expiry, refresh directly exactly as if DARIO_REFRESH_LOCK_URL
      // were unset.
      const left = creds.expiresAt - Date.now();
      if (left > LOCK_DOWN_DEFER_MS) {
        throw new Error(`refresh lock service unreachable; deferring the refresh of ${creds.alias} while its access token has ${Math.round(left / 60_000)} minutes left`);
      }
      return doRefreshAccountToken(creds);
    }
    if (res.credentials) {
      // Another instance already refreshed more recently than what we're
      // holding — adopt it, no Anthropic call needed at all. The file may
      // hold something newer still (a sign-in again), which then stands.
      const kept = await saveAccountIfNewer(res.credentials);
      if (kept.expiresAt - Date.now() >= ADOPTED_MIN_LIFE_MS) return kept;
      creds = kept;
      continue;
    }
    if (res.acquired) {
      // Echoed back on BOTH release paths below. Undefined against a
      // backend that issues none — JSON.stringify drops the key entirely,
      // so that server sees the same body it saw before this field existed.
      const { lockId } = res;
      try {
        const updated = await doRefreshAccountToken(creds);
        await lockCall(`/lock/${encodeURIComponent(creds.alias)}/release`, { holder, lockId, credentials: updated });
        return updated;
      } catch (err) {
        // Release WITHOUT credentials on failure — do not cache a
        // non-refresh as if it were a fresh one; the next acquirer must
        // attempt a real refresh, not adopt our failure.
        await lockCall(`/lock/${encodeURIComponent(creds.alias)}/release`, { holder, lockId });
        throw err;
      }
    }
    // Someone else holds it, nothing fresher cached — brief backoff, retry.
    await sleep(Math.min(res.retryAfterMs ?? 500, 3_000));
  }
  // Gave up waiting after MAX_ATTEMPTS — an eventual refresh beats an
  // indefinite stall. This re-introduces the race the lock exists to
  // prevent, but only after ~8 rounds of genuine contention, which the
  // 20s per-lease TTL makes very unlikely in practice.
  return doRefreshAccountToken(creds);
}

/**
 * Store `creds` unless the account file holds credentials at least as new
 * (credentialsAreNewer), holding the file's lock; a removed account is not
 * brought back. Answers with the record that stands: the file's when it is
 * kept, `creds` otherwise.
 */
async function saveAccountIfNewer(creds: AccountCredentials): Promise<AccountCredentials> {
  const path = safeAliasPath(creds.alias);
  if (!path) throw new Error(`invalid account alias: ${creds.alias}`);
  return lockedAccountWrite(creds.alias, path, async () => {
    const current = await loadAccount(creds.alias);
    if (!current) return creds;
    if (!credentialsAreNewer(creds, current)) return current;
    await writeAccountFile(path, creds);
    return creds;
  });
}

/** Whether `a` is a later grant than `b`: a sign-in made after it, or the first grant of a record from before grant times. */
function isLaterGrant(a: { grantedAt?: number }, b: { grantedAt?: number }): boolean {
  if (typeof a.grantedAt !== 'number' || !Number.isFinite(a.grantedAt)) return false;
  return typeof b.grantedAt !== 'number' || !Number.isFinite(b.grantedAt) || a.grantedAt > b.grantedAt;
}

/**
 * Refresh `creds` and store the result. The token request takes seconds, and in
 * that time another process can sign the seat in again (or the shared registry
 * can write a later grant, in this one), so the result is weighed against the
 * file holding its lock: a later grant on the file stands and is the answer,
 * and a file removed during the request is not brought back (the refreshed pair
 * is still returned to the caller). Anything else takes the result, as before,
 * including a seat that had no file when the refresh began. The lock is also
 * taken before the request, to see whether the file is there: a lock that
 * stays held then stops the refresh before a token is rotated, not after, when
 * the new pair could not be stored.
 */
async function doRefreshAccountToken(creds: AccountCredentials): Promise<AccountCredentials> {
  const path = safeAliasPath(creds.alias);
  if (!path) throw new Error(`invalid account alias: ${creds.alias}`);
  const stored = await lockedAccountWrite(creds.alias, path, async () => (await loadAccount(creds.alias)) !== null);
  const updated = await requestAccountRefresh(creds);
  return lockedAccountWrite(creds.alias, path, async () => {
    const current = await loadAccount(creds.alias);
    if (!current && stored) return updated;
    if (current && isLaterGrant(current, creds)) return current;
    await writeAccountFile(path, updated);
    return updated;
  });
}

// A shutdown flush waits this long at most for another process's lock: it must not hold up the exit.
const FLUSH_LOCK_WAIT_MS = 2_000;

/**
 * Write a pool seat's tokens over its file at shutdown (dario#790), holding the
 * file's lock. The file keeps its own scopes and identity, and is left as it is
 * when it is gone, holds a later grant than the seat (a sign-in again since the
 * proxy loaded it), or an expiry at least as late. True when written.
 */
export async function flushSeatTokens(
  seat: Pick<AccountCredentials, 'alias' | 'accessToken' | 'refreshToken' | 'expiresAt' | 'grantedAt'>,
): Promise<boolean> {
  const path = safeAliasPath(seat.alias);
  if (!path) return false;
  return lockedAccountWrite(seat.alias, path, async () => {
    const disk = await loadAccount(seat.alias);
    if (!disk || isLaterGrant(disk, seat) || disk.expiresAt >= seat.expiresAt) return false;
    await writeAccountFile(path, { ...disk, accessToken: seat.accessToken, refreshToken: seat.refreshToken, expiresAt: seat.expiresAt });
    return true;
  }, FLUSH_LOCK_WAIT_MS);
}

/**
 * Refresh one refresh token and answer with the pair, checked as a grant's
 * answer is (parseGrantTokens); nothing is written. A process that borrows the
 * credential read-only (DARIO_NO_TOKEN_REFRESH) refreshes nothing.
 */
async function refreshLoginCandidate(refreshToken: string): Promise<{ accessToken: string; refreshToken: string; expiresAt: number }> {
  if (tokenRefreshDisabled()) throw refreshDisabledError();
  const cfg = await detectCCOAuthConfig();
  const res = await fetch(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: cfg.clientId }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Refresh failed for the login candidate (${res.status})`);
  const tokens = parseGrantTokens(await res.json());
  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, expiresAt: tokens.expiresAt };
}

async function requestAccountRefresh(creds: AccountCredentials): Promise<AccountCredentials> {
  const cfg = await detectCCOAuthConfig();
  const res = await fetch(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: creds.refreshToken,
      client_id: cfg.clientId,
    }).toString(),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    // Redact tokens / JWTs / Bearer values before they hit the Error
    // message — defense-in-depth against an upstream that ever echoes a
    // credential into a 4xx body. See src/redact.ts.
    throw new Error(`Refresh failed for ${creds.alias} (${res.status}): ${redactSecrets(errBody.slice(0, 200))}`);
  }

  const data = await res.json() as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };

  return {
    ...creds,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
}

/**
 * Fill in `accountId` (and the profile's other fields) on a record that predates
 * them, from one profile GET; saves and returns the record, unchanged when
 * nothing could be learned. The fields are saved holding the file's lock, and
 * only while the file still holds the tokens the profile was read with: a seat
 * signed in again or removed during the GET is left as it is, and `creds` comes
 * back unchanged. Kept OUT of the token refresh itself so the
 * refresh stays a single, sequenced token exchange — a caller with a mocked
 * or injected fetch sees exactly the calls it always did (dario#1263).
 */
export async function backfillIdentity(creds: AccountCredentials, fetchImpl: typeof fetch = fetch): Promise<AccountCredentials> {
  if (creds.accountId) return creds;
  const profile = await fetchOAuthProfile(creds.accessToken, fetchImpl);
  if (!profile) return creds;
  const path = safeAliasPath(creds.alias);
  if (!path) return creds;
  return lockedAccountWrite(creds.alias, path, async () => {
    const current = await loadAccount(creds.alias);
    if (!current || current.accessToken !== creds.accessToken || current.refreshToken !== creds.refreshToken) return creds;
    const updated: AccountCredentials = { ...current, ...profileFields(profile) };
    await writeAccountFile(path, updated);
    return updated;
  });
}

/** Test-only — inspect the in-flight map. Production code has no business peeking. */
export function _accountRefreshesInFlightSizeForTest(): number {
  return accountRefreshesInFlight.size;
}

// ── PKCE OAuth flow for adding a new account ────────────────────────────

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generatePKCE(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = base64url(randomBytes(32));
  const codeChallenge = base64url(createHash('sha256').update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

// `openBrowser` lives in src/open-browser.ts — uses execFile + argv array
// + URL-protocol allowlist instead of shell interpolation. The previous
// inline `exec(\`start "" "${url}"\`)` pattern would have shelled out
// any `&` / `|` / `^` / backtick / `$()` in a URL.

/**
 * Interactive OAuth flow that adds a new account to the pool. Uses dario's
 * auto-detected CC OAuth config (same scanner the single-account path uses).
 * Saves to `~/.dario/accounts/<alias>.json` on success.
 */
export async function addAccountViaOAuth(alias: string, opts: AddAccountOptions = {}): Promise<AccountCredentials> {
  const cfg = await detectCCOAuthConfig();
  const { codeVerifier, codeChallenge } = generatePKCE();
  // 32 random bytes → 43-char base64url state. Matches what CC v2.1.116+
  // ships in `/login` URLs; Anthropic's `/oauth/authorize` endpoint started
  // rejecting shorter states with "Invalid request format" on 2026-04-23
  // (dario#71 repro: URL was byte-equivalent to CC's except state was
  // 22 chars → reject, 43 chars → accept). RFC 6749 only requires
  // "non-guessable," so shorter is technically legal — Anthropic's stricter
  // than spec here. Keep in lockstep with CC's bytes-per-random.
  const state = base64url(randomBytes(32));

  return new Promise<AccountCredentials>((resolve, reject) => {
    let port = 0;
    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const url = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
        if (url.pathname !== '/callback') {
          res.writeHead(404);
          res.end();
          return;
        }

        const code = url.searchParams.get('code');
        const returnedState = url.searchParams.get('state');

        if (!code) {
          res.writeHead(400);
          res.end('No authorization code received');
          server.close();
          reject(new Error('No authorization code received'));
          return;
        }

        if (returnedState !== state) {
          res.writeHead(400);
          res.end('Invalid state parameter');
          server.close();
          reject(new Error('OAuth state mismatch — possible CSRF'));
          return;
        }

        res.writeHead(302, {
          Location: 'https://platform.claude.com/oauth/code/success?app=claude-code',
        });
        res.end();
        server.close();

        // Exchange code for tokens
        const tokenRes = await fetch(cfg.tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            grant_type: 'authorization_code',
            client_id: cfg.clientId,
            code,
            redirect_uri: `http://localhost:${port}/callback`,
            code_verifier: codeVerifier,
            state,
          }),
          signal: AbortSignal.timeout(30_000),
        });

        if (!tokenRes.ok) {
          const body = await tokenRes.text().catch(() => '');
          throw new Error(`Token exchange failed (${tokenRes.status}): ${redactSecrets(body.slice(0, 200))}`);
        }

        resolve(await storeGrant(alias, await tokenRes.json(), cfg.scopes, opts));
      } catch (err) {
        server.close();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    server.listen(0, 'localhost', () => {
      const addr = server.address();
      port = typeof addr === 'object' && addr ? addr.port : 0;

      const params = new URLSearchParams({
        code: 'true',
        client_id: cfg.clientId,
        response_type: 'code',
        redirect_uri: `http://localhost:${port}/callback`,
        scope: cfg.scopes,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state,
      });

      const authUrl = `${cfg.authorizeUrl}?${params.toString()}`;

      console.log(`  Opening browser to add account "${alias}"...`);
      console.log(`  If the browser didn't open, visit:`);
      console.log(`  ${authUrl}`);
      console.log();

      try { openBrowser(authUrl); } catch { /* non-fatal: user has the URL printed above */ }
    });

    server.on('error', (err: Error) => {
      reject(new Error(`Failed to start OAuth callback server: ${err.message}`));
    });

    const timeout = setTimeout(() => {
      server.close();
      reject(new Error('OAuth flow timed out after 5 minutes. Try `dario accounts add` again.'));
    }, 300_000);
    timeout.unref();
  });
}

/**
 * Manual / headless flow for `dario accounts add` — the pool-mode counterpart
 * to `startManualOAuthFlow` in oauth.ts. Prints the authorize URL, asks the
 * user to paste back `code#state` from Anthropic's success page, exchanges
 * for tokens, saves to `~/.dario/accounts/<alias>.json`.
 *
 * Used when a localhost-callback flow can't reach the dario process — SSH
 * sessions, containers — and as the on-Windows escape hatch when the URL
 * dispatch chain (rundll32 / explorer) can't be relied on to deliver the
 * full URL to the browser.
 */
export async function addAccountViaManualOAuth(alias: string, opts: AddAccountOptions = {}): Promise<AccountCredentials> {
  const { authorizeUrl, codeVerifier, state } = await startAddAccount(alias);

  console.log('');
  console.log(`  Open this URL in any browser to add account "${alias}":`);
  console.log('');
  console.log(`    ${authorizeUrl}`);
  console.log('');
  console.log('  Sign in with the Claude account you want to add. After you approve,');
  console.log('  Anthropic will display an authorization code. Paste it below');
  console.log('  (format: "code#state" or just the code).');
  console.log('');

  const pasted = await readLineFromStdin('  Code: ');
  const { code, state: returnedState } = parseManualPaste(pasted);
  const rerun = `dario accounts add ${alias} --manual${opts.reauth ? ' --force-reauth' : ''}`;

  if (!code) {
    throw new Error(`No authorization code entered. Re-run \`${rerun}\`.`);
  }

  if (returnedState && returnedState !== state) {
    throw new Error(`State mismatch — the pasted code is from a different login attempt. Re-run \`${rerun}\` and paste the most recent code.`);
  }

  return completeAddAccount(alias, code, codeVerifier, state, opts);
}

/**
 * Non-interactive first half of the manual add-account flow (#599): validate
 * the alias, generate PKCE + state, and build the authorize URL the user opens
 * in a browser. The caller keeps `codeVerifier` + `state` and passes them back
 * to `completeAddAccount` after the user supplies the displayed code. Shared by
 * the `dario accounts add --manual` CLI and the headless admin API — the secret
 * (codeVerifier) never leaves the process that started the flow.
 */
export async function startAddAccount(
  alias: string,
): Promise<{ authorizeUrl: string; codeVerifier: string; state: string }> {
  if (!safeAliasPath(alias)) {
    throw new Error(`invalid account alias "${alias}" (allowed: letters, digits, _-. — up to 64 chars, no path separators)`);
  }
  const cfg = await detectCCOAuthConfig();
  const { codeVerifier, codeChallenge } = generatePKCE();
  // 32-byte state — same constraint as the auto flow. See dario#71.
  const state = base64url(randomBytes(32));
  const authorizeUrl = buildManualAuthorizeUrl(cfg, codeChallenge, state);
  return { authorizeUrl, codeVerifier, state };
}

/**
 * Non-interactive second half (#599): exchange the authorization `code` for
 * tokens (PKCE-verified server-side), attach a device/account identity, and
 * persist the account to `~/.dario/accounts/<alias>.json`. Throws — with any
 * upstream secrets redacted — on a failed exchange. Shared by the CLI and the
 * admin API.
 */
export async function completeAddAccount(
  alias: string,
  code: string,
  codeVerifier: string,
  state: string,
  opts: AddAccountOptions = {},
): Promise<AccountCredentials> {
  if (!safeAliasPath(alias)) {
    throw new Error(`invalid account alias "${alias}"`);
  }
  const cfg = await detectCCOAuthConfig();
  const tokenRes = await fetch(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: cfg.clientId,
      code,
      redirect_uri: MANUAL_REDIRECT_URI,
      code_verifier: codeVerifier,
      state,
    }),
    signal: AbortSignal.timeout(30_000),
  });

  if (!tokenRes.ok) {
    const body = await tokenRes.text().catch(() => '');
    throw new Error(`Token exchange failed (${tokenRes.status}): ${redactSecrets(body.slice(0, 200))}`);
  }

  return storeGrant(alias, await tokenRes.json(), cfg.scopes, opts);
}

/** What an authorization-code exchange answers with. */
interface GrantTokens {
  access_token: string;
  refresh_token: string;
  /** Epoch ms, computed once from expires_in when the answer is read, and stored as it is. */
  expiresAt: number;
  scope?: string;
}

/**
 * The exchange's answer as a grant, or a throw before anything is read or
 * written: both tokens must be non-empty strings and the lifetime a positive
 * number of seconds that ends on a date (expiryOf), so an answer that lacks one cannot replace a working
 * grant with a broken one. A scope that is not a string is treated as absent.
 * The error names the answer's fields, never their values.
 */
function parseGrantTokens(raw: unknown): GrantTokens {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const expiresAt = expiryOf(r.expires_in);
  const ok = typeof r.access_token === 'string' && r.access_token.length > 0
    && typeof r.refresh_token === 'string' && r.refresh_token.length > 0
    && expiresAt !== null;
  if (!ok) throw new Error(`Token exchange answered without a usable token pair (fields: ${JSON.stringify(Object.keys(r))})`);
  return {
    access_token: r.access_token as string,
    refresh_token: r.refresh_token as string,
    expiresAt,
    ...(typeof r.scope === 'string' ? { scope: r.scope } : {}),
  };
}

// The latest time a Date holds, in epoch ms; past it toISOString throws, and an
// infinite expiry is written to the file as null.
const LATEST_DATE_MS = 8.64e15;

/** The expiry a token lifetime in seconds gives, read from the clock once: null unless it is positive and ends on a Date. */
function expiryOf(seconds: unknown): number | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  const at = Date.now() + seconds * 1000;
  return at <= LATEST_DATE_MS ? at : null;
}

export interface AddAccountOptions {
  /**
   * Sign the seat stored under the alias in again (`dario accounts add NAME
   * --force-reauth`, dario#2019) instead of adding one: see saveRegrantedAccount.
   */
  reauth?: boolean;
}

/** A sign-in again (`reauth`) for a seat that is no longer stored: nothing is written, so the alias stays free. */
export class AccountReauthSeatMissingError extends Error {
  readonly alias: string;
  constructor(alias: string) {
    super(`there is no account "${alias}" to sign in again (it may have been removed while the sign-in ran)`);
    this.name = 'AccountReauthSeatMissingError';
    this.alias = alias;
  }
}

/**
 * A sign-in again (`reauth`) for another Claude account than the seat holds:
 * nothing is written. Carries both emails, when known, for the caller to show
 * masked.
 */
export class AccountReauthMismatchError extends Error {
  readonly alias: string;
  readonly heldEmail?: string;
  readonly signedInEmail?: string;
  constructor(alias: string, heldEmail?: string, signedInEmail?: string) {
    super(`the sign-in is for another Claude account than account "${alias}" holds, so its credentials were left as they were`);
    this.name = 'AccountReauthMismatchError';
    this.alias = alias;
    this.heldEmail = heldEmail;
    this.signedInEmail = signedInEmail;
  }
}

/**
 * A sign-in again (`reauth`) whose Claude account could not be read (the
 * profile lookup failed), for a seat that records its account: nothing is
 * written, since writing would drop the account the seat is known by and
 * with it the check on every later sign-in.
 */
export class AccountReauthUnconfirmedError extends Error {
  readonly alias: string;
  readonly heldEmail?: string;
  constructor(alias: string, heldEmail?: string) {
    super(`the Claude account of the sign-in could not be read, so it could not be confirmed as the one account "${alias}" holds, and its credentials were left as they were`);
    this.name = 'AccountReauthUnconfirmedError';
    this.alias = alias;
    this.heldEmail = heldEmail;
  }
}

/**
 * Store a grant the code exchange just returned: as a new account, or, with
 * `reauth`, as the new credentials of the seat already stored under `alias`.
 */
async function storeGrant(alias: string, answer: unknown, defaultScopes: string, opts: AddAccountOptions): Promise<AccountCredentials> {
  const tokens = parseGrantTokens(answer);
  // Who this token is (one GET, never fatal), then which client identity
  // the alias presents — see chooseClientIdentity.
  const profile = await fetchOAuthProfile(tokens.access_token);
  const build = (identity: { deviceId: string; accountUuid: string; identityFrom?: IdentitySource }): AccountCredentials => ({
    alias,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: tokens.expiresAt,
    scopes: tokens.scope?.split(' ') ?? defaultScopes.split(' '),
    deviceId: identity.deviceId,
    accountUuid: identity.accountUuid,
    identityFrom: identity.identityFrom,
    grantedAt: Date.now(),
    ...profileFields(profile),
  });
  if (opts.reauth) return saveRegrantedAccount(alias, profile, build);

  const others = (await loadAllAccounts()).filter((a) => a.alias !== alias);
  const creds = build(await chooseClientIdentity(others, profile));
  await saveGrantedAccount(creds);
  return creds;
}

/**
 * Replace a stored seat's credentials with a sign-in made for it again
 * (dario#2019). Called only once the code exchange has succeeded, so a sign-in
 * that fails or is abandoned leaves the seat as it was. Checked against the
 * file inside the alias's write chain and holding its lock, so a removal in
 * this process or another cannot land between the check and the write: the
 * seat must still be stored, and when
 * it records its Claude account (the OAuth profile's account uuid) the sign-in
 * must be read as that same account. A profile that could not be read is then
 * refused too, not taken unchecked. Only a seat stored before dario recorded
 * its account cannot be compared, and is not refused for it.
 *
 * The seat keeps the client identity it presents (`deviceId`/`accountUuid`),
 * since the account behind it is the same; everything else is the new grant's,
 * which restarts its ~28-day clock (refresh-grant.ts) and, on the running
 * proxy, the seat's live state (AccountPool.add). The `login` seat is mirrored
 * to credentials.json as any grant on it is.
 */
// scrypt, not a plain digest: the hash of a credential is kept on disk, so it is a slow,
// password-grade hash. The salt is fixed so one hash can be compared with another.
const REPLACED_TOKEN_SALT = 'dario replaced refresh token';
/** Whether a sign-in again on `seat` replaced this refresh token. */
async function isReplacedToken(seat: AccountCredentials, refreshToken: string): Promise<boolean> {
  const replaced = replacedHashes(seat);
  return replaced.length > 0 && replaced.includes(await refreshTokenHash(refreshToken));
}

function refreshTokenHash(refreshToken: string): Promise<string> {
  return new Promise((resolve, reject) => {
    scrypt(refreshToken, REPLACED_TOKEN_SALT, 32, (err, key) => (err ? reject(err) : resolve(key.toString('hex'))));
  });
}

function replacedHashes(acc: AccountCredentials): string[] {
  const list = acc.replacedRefreshTokenHashes;
  return Array.isArray(list) ? list.filter((h): h is string => typeof h === 'string') : [];
}

async function saveRegrantedAccount(
  alias: string,
  profile: OAuthProfile | null,
  build: (identity: { deviceId: string; accountUuid: string; identityFrom?: IdentitySource }) => AccountCredentials,
): Promise<AccountCredentials> {
  const path = safeAliasPath(alias);
  if (!path) throw new Error(`invalid account alias "${alias}"`);
  const creds = await lockedAccountWrite(alias, path, async () => {
    const current = await loadAccount(alias);
    if (!current) throw new AccountReauthSeatMissingError(alias);
    if (current.accountId) {
      if (!profile) throw new AccountReauthUnconfirmedError(alias, current.accountEmail);
      if (profile.accountId !== current.accountId) {
        throw new AccountReauthMismatchError(alias, current.accountEmail, profile.accountEmail);
      }
    }
    const next: AccountCredentials = {
      ...build({ deviceId: current.deviceId, accountUuid: current.accountUuid, identityFrom: current.identityFrom }),
      replacedRefreshTokenHashes: [...new Set([...replacedHashes(current), await refreshTokenHash(current.refreshToken)])],
    };
    await writeAccountFile(path, next);
    // The operator asked for this grant: it goes to credentials.json whatever that holds, or a
    // later-expiring old token there would be read back over it at the next start. Inside the
    // seat's lock, so two sign-ins again publish their mirrors in the order their seats were written.
    const mirror = next.alias === MIGRATED_LOGIN_ALIAS ? writeLoginMirror(next, { force: true }) : Promise.resolve();
    await mirror.catch((err) => {
      console.error(`[dario] could not mirror the granted ${next.alias} token to credentials.json: ${err instanceof Error ? err.message : err}`);
    });
    return next;
  });
  return creds;
}

export function getAccountsDir(): string {
  return ACCOUNTS_DIR;
}

/**
 * Error subclass for the keychain-import path so the CLI can render
 * actionable guidance (list of candidates) without parsing message strings.
 */
export class KeychainImportError extends Error {
  constructor(message: string, public readonly kind: 'empty' | 'ambiguous' | 'no-match', public readonly candidates: string[] = []) {
    super(message);
    this.name = 'KeychainImportError';
  }
}

/**
 * Import a Claude Code keychain entry into the pool under `alias`. Skips
 * the OAuth flow entirely — reuses tokens the user already authorised
 * through Claude Code itself. See askalf/dario#237 for design rationale.
 *
 * Resolution rules:
 *  - 0 entries on this host → throws KeychainImportError(kind: 'empty')
 *  - 1 entry total → imports it; `target` argument ignored if supplied
 *  - 2+ entries + no target → throws KeychainImportError(kind: 'ambiguous',
 *    candidates: [<target1>, <target2>, ...]) so the CLI can list them
 *  - 2+ entries + target → imports the matching one, throws
 *    KeychainImportError(kind: 'no-match', candidates) if none match
 *
 * macOS currently only ever surfaces a single entry (see the comment in
 * enumerateKeychainCredentials in oauth.ts). Linux + Windows enumerate
 * all matching entries.
 */
export async function addAccountFromKeychain(alias: string, target?: string): Promise<AccountCredentials> {
  const entries = await enumerateKeychainCredentials();
  if (entries.length === 0) {
    throw new KeychainImportError(
      'No Claude Code keychain entries found on this host. Run `claude` (login flow) first, or use `dario accounts add ' + alias + '` to start a fresh OAuth.',
      'empty',
    );
  }
  let chosen: KeychainEntry | undefined;
  if (target) {
    chosen = entries.find(e => e.target === target);
    if (!chosen) {
      throw new KeychainImportError(
        `No keychain entry matches target "${target}".`,
        'no-match',
        entries.map(e => e.target),
      );
    }
  } else if (entries.length === 1) {
    chosen = entries[0];
  } else {
    throw new KeychainImportError(
      `Found ${entries.length} keychain entries — pick one with --from-keychain=<target>.`,
      'ambiguous',
      entries.map(e => e.target),
    );
  }

  const oauth = chosen.credentials.claudeAiOauth;
  if (!oauth?.accessToken || !oauth?.refreshToken) {
    throw new KeychainImportError(
      `Keychain entry "${chosen.target}" is missing accessToken/refreshToken — re-authenticate Claude Code.`,
      'empty',
    );
  }

  // Same profile-and-policy as addAccountViaOAuth — see chooseClientIdentity.
  const profile = await fetchOAuthProfile(oauth.accessToken);
  const others = (await loadAllAccounts()).filter((a) => a.alias !== alias);
  const identity = await chooseClientIdentity(others, profile);

  const creds: AccountCredentials = {
    alias,
    accessToken: oauth.accessToken,
    refreshToken: oauth.refreshToken,
    expiresAt: oauth.expiresAt,
    scopes: oauth.scopes ?? ['user:inference'],
    deviceId: identity.deviceId,
    accountUuid: identity.accountUuid,
    identityFrom: identity.identityFrom,
    grantedAt: oauth.grantedAt,
    ...profileFields(profile),
  };

  await saveAccount(creds);
  return creds;
}

/**
 * Alias reserved for credentials auto-migrated from the single-account
 * `dario login` store. Named `login` so it's semantically obvious where
 * the entry came from and unlikely to collide with user-chosen aliases
 * like `work`, `personal`, etc. If a user specifically requests `login`
 * as the alias for `dario accounts add`, the caller falls back to
 * `default` so the migration doesn't step on the user's intent.
 */
export const MIGRATED_LOGIN_ALIAS = 'login';

/**
 * Promote the user's existing single-account `dario login` credentials
 * (`~/.dario/credentials.json`, `~/.claude/.credentials.json`, or OS
 * keychain — whichever `loadCredentials` finds) into the pool under a
 * reserved alias.
 *
 * Why: any entry in `~/.dario/accounts/` activates pool mode (dario#618),
 * and the pool routes only across `accounts/` entries. A user with one
 * `dario login` account who runs `dario accounts add bar` would otherwise
 * end up with a pool that serves only `bar` — the login account silently
 * dropped from routing. Calling this on the first `dario accounts add`
 * back-fills the login account so both keep serving.
 *
 * Idempotent: no-op if `accounts/` already has any entry, no-op if no
 * credentials are reachable anywhere. Returns the alias written to, or
 * `null` when nothing happened.
 *
 * The source `credentials.json` (if present) is left untouched — single-
 * account mode still reads it if the user later `accounts remove`s the
 * pool empty. Migration is copy-only, never destructive.
 *
 * @param preferredAlias caller may request a specific alias. If it's
 *   already the reserved `login` (or collides), falls back to `default`.
 * @param opts.removedAt when the shared account registry (account-sync.ts)
 *   removed the alias. A login granted before it is not back-filled, since
 *   that would serve a removed account; a later login is.
 */
export async function ensureLoginCredentialsInPool(
  alias: string = MIGRATED_LOGIN_ALIAS,
  opts: { removedAt?: number | undefined } = {},
): Promise<string | null> {
  if (!safeAliasPath(alias)) return null;

  const existing = await listAccountAliases();
  if (existing.length > 0) return null;

  const creds = await loadCredentials();
  const tok = creds?.claudeAiOauth;
  if (!tok?.accessToken || !tok?.refreshToken) return null;
  if (!grantedAfter(tok, opts.removedAt)) return null;

  // The login seat IS the machine's Claude Code account, so its identity is
  // the local one when there is one — the policy in chooseClientIdentity
  // exists for the OTHER aliases.
  const cc = await detectClaudeIdentity();
  const identity = cc ?? { deviceId: randomUUID(), accountUuid: randomUUID() };
  const profile = await fetchOAuthProfile(tok.accessToken);

  await saveAccount({
    alias,
    accessToken: tok.accessToken,
    refreshToken: tok.refreshToken,
    expiresAt: tok.expiresAt,
    scopes: tok.scopes ?? [],
    deviceId: identity.deviceId,
    accountUuid: identity.accountUuid,
    identityFrom: cc ? 'claude-code' : 'generated',
    grantedAt: tok.grantedAt,
    ...profileFields(profile),
  });

  return alias;
}

/**
 * Detect divergence between `accounts/login.json` and the current
 * `credentials.json` (or whichever store loadCredentials finds), and
 * re-sync if they differ. Returns one of:
 *   - 'no-pool'      : accounts/ is empty (pool inactive), nothing to do
 *   - 'no-login'     : pool active but no `login` alias — back-fill
 *                       was never run, nothing to do
 *   - 'no-creds'     : login.json exists but no current credentials
 *                       reachable to compare against — leave alone
 *   - 'in-sync'      : tokens match; no action
 *   - 'resynced'     : login.json was stale; overwrote with current
 *                       credentials. Caller should reload pool state
 *   - 'creds-stale'  : login.json is STRICTLY NEWER than credentials.json
 *                       (the pool refreshed it; the legacy file is stale) —
 *                       left login.json untouched. dario#805.
 *
 * Why: the single-account path keeps refreshing `credentials.json` in
 * the background (proxy startup auth check, periodic refresh in oauth.ts).
 * Each refresh issues new tokens and Anthropic invalidates the previous
 * refresh_token. The pool's `login.json` snapshot — frozen at back-fill
 * time — is now wrong on both fields, but its `expiresAt` metadata still
 * says "healthy" so the selector keeps picking it. Detect this at startup
 * and overwrite with the current canonical content. dario#235.
 *
 * BUT the divergence runs BOTH ways. In pool mode the pool's own refresh
 * loop advances `login.json` while `credentials.json` stays frozen (the
 * pool never writes it). Blindly overwriting login.json from credentials.json
 * would then clobber a live token with the stale legacy one whose refresh
 * Anthropic already rotated → invalid_grant on every startup → fleet-wide
 * auth outage. So we reconcile by FRESHNESS, not by assuming credentials.json
 * wins. dario#805 (the second outage of this class within 12h).
 *
 * Runs at any pool size ≥ 1: a lone `login` entry is a live pool member
 * since pool-at-one (dario#618) and can go stale exactly the same way —
 * e.g. after `accounts remove` shrinks a migrated pool back to just the
 * back-filled snapshot.
 */
export async function resyncLoginFromCredentialsIfStale(): Promise<
  'no-pool' | 'no-login' | 'no-creds' | 'in-sync' | 'resynced' | 'creds-stale' | 'busy' | 'unconfirmed'
> {
  const aliases = await listAccountAliases();
  if (aliases.length === 0) return 'no-pool';
  if (!aliases.includes(MIGRATED_LOGIN_ALIAS)) return 'no-login';

  const creds = await loadCredentials();
  const tok = creds?.claudeAiOauth;
  if (!tok?.accessToken || !tok?.refreshToken) return 'no-creds';

  // The seat is read, compared and written holding its lock, after the credentials are read:
  // a sign-in again in another process that lands meanwhile is what gets compared, not
  // overwritten. A seat removed meanwhile stays removed.
  const path = safeAliasPath(MIGRATED_LOGIN_ALIAS)!;
  // A newer token is not proof of a rotation: Claude Code may have signed in to another account.
  // A seat that records its account takes the token only with the account its profile names,
  // read before the lock so the lock is never held across the request.
  const seen = await loadAccount(MIGRATED_LOGIN_ALIAS);
  let profile: OAuthProfile | null | undefined;
  let install = tok;
  if (seen?.accountId && seen.refreshToken !== tok.refreshToken
    && !credentialsAreNewer(seen, tok) && !(await isReplacedToken(seen, tok.refreshToken))) {
    profile = await fetchOAuthProfile(tok.accessToken);
    // An expired access token cannot read its profile. Its refresh token is the one the seat
    // would take and the pool would spend at once, so it is spent here instead. The new pair is
    // only held here: it is written, to both files, under the lock once the check passes again.
    if (!profile && tok.expiresAt <= Date.now()) {
      const fresh = await refreshLoginCandidate(tok.refreshToken).catch(() => null);
      if (fresh) {
        install = { ...tok, ...fresh };
        profile = await fetchOAuthProfile(fresh.accessToken);
      }
    }
  }
  try {
    return await lockedAccountWrite(MIGRATED_LOGIN_ALIAS, path, () => resyncLoginSeat(path, tok, profile, install));
  } catch (err) {
    // Another writer held the seat past the wait: leave it as it is, as for a stale credentials.json.
    if (err instanceof AccountLockedError) return 'busy';
    throw err;
  }
}

async function resyncLoginSeat(
  path: string,
  tok: NonNullable<CredentialsFile['claudeAiOauth']>,
  profile: OAuthProfile | null | undefined,
  // What is written when `tok` is taken: `tok`, or the pair a refresh of it gave.
  install: NonNullable<CredentialsFile['claudeAiOauth']> = tok,
): Promise<'no-login' | 'in-sync' | 'resynced' | 'creds-stale' | 'unconfirmed'> {
  const loginAcc = await loadAccount(MIGRATED_LOGIN_ALIAS);
  if (!loginAcc) return 'no-login';

  if (
    loginAcc.accessToken === tok.accessToken &&
    loginAcc.refreshToken === tok.refreshToken
  ) {
    return 'in-sync';
  }

  // Tokens diverged. Reconcile by FRESHNESS — a strictly-newer login.json is
  // the pool having refreshed it (credentials.json is the stale legacy copy),
  // and overwriting it from credentials.json would swap a live token for one
  // whose refresh Anthropic already rotated → invalid_grant → outage (#805).
  // Only the strict case is skipped; equal expiresAt keeps the #235 behaviour
  // (overwrite), since a real refresh always advances expiresAt. A newer grant
  // in login.json counts as newer even with an earlier expiry: credentials
  // adopted from a peer instance after a re-login can expire first.
  if (credentialsAreNewer(loginAcc, tok)) {
    return 'creds-stale';
  }
  // A token a sign-in again replaced never comes back, whatever its expiry: Claude Code's own
  // store keeps it until Claude Code signs in again itself, and while it is still valid it
  // looks like a fresh login. Any other token is taken by the rule above, as before.
  if (await isReplacedToken(loginAcc, tok.refreshToken)) {
    return 'creds-stale';
  }
  // A refresh spent the token in credentials.json: the pair it gave replaces it there, so the
  // rotation is kept even when the seat does not take it.
  if (install !== tok) await saveCredentialsTokens(install);
  // A seat that records its account is left as it is until the token's own profile names one.
  if (loginAcc.accountId && !profile) return 'unconfirmed';

  // credentials.json is the newer (or equal-age) token — the #235 case: the
  // single-account path refreshed it and the pool snapshot is stale. Overwrite,
  // preserving deviceId/accountUuid (they don't rotate with token refresh;
  // they're pool-internal identity).
  await writeAccountFile(path, {
    alias: MIGRATED_LOGIN_ALIAS,
    accessToken: install.accessToken,
    refreshToken: install.refreshToken,
    expiresAt: install.expiresAt,
    scopes: install.scopes ?? loginAcc.scopes ?? [],
    deviceId: loginAcc.deviceId,
    accountUuid: loginAcc.accountUuid,
    grantedAt: tok.grantedAt ?? loginAcc.grantedAt,
    // The account is the one the token's profile names, so a later sign-in again is checked
    // against the account the seat really holds.
    ...(loginAcc.accountId && profile ? profileFields(profile) : { organizationId: loginAcc.organizationId }),
    // The replaced tokens stay refused under the grant taken here too.
    ...(loginAcc.replacedRefreshTokenHashes ? { replacedRefreshTokenHashes: replacedHashes(loginAcc) } : {}),
  });
  return 'resynced';
}

/**
 * Mirror the pool's freshly-refreshed `login` account token back into the
 * legacy `~/.dario/credentials.json` store. dario#808.
 *
 * The divergence #805 fixed runs one way (credentials.json stale, login.json
 * fresh) but left the two files diverged: the pool's refresh loop advances
 * accounts/login.json while nothing ever writes credentials.json, so the
 * legacy file stays frozen at the last `dario login`. Consequences:
 *   - `dario doctor` reads credentials.json for its OAuth row and prints
 *     'expired'/'expiring' in pool-of-1 mode even when the live pool token is
 *     fresh and the fleet is 200-healthy — an alarm-inducing false positive.
 *   - any other reader of credentials.json (a co-resident Claude Code, an ops
 *     script) sees a stale token indefinitely.
 *
 * Fix: whenever the pool refreshes the `login` account, mirror the new token
 * into credentials.json so the legacy file tracks the pool store. Only the
 * `login` alias is mirrored — it's the one back-filled FROM credentials.json
 * (ensureLoginCredentialsInPool), so it's the only account whose canonical
 * home is that file; `work`/`personal` accounts have no legacy counterpart.
 *
 * Freshness-guarded, symmetric with #805: mirror only when the refreshed login
 * token is strictly NEWER than the current credentials.json (by `expiresAt`).
 * A newer-or-equal credentials.json means another process (e.g. a concurrent
 * `dario login --force-reauth`) just wrote a fresher family — never clobber it;
 * resyncLoginFromCredentialsIfStale pulls that direction on next startup.
 *
 * It holds the seat's lock, as a sign-in again does while it writes the seat
 * and its own mirror, and mirrors nothing the seat has moved past: a mirror
 * that started before a sign-in again cannot finish after it with the old grant.
 *
 * Best-effort: a mirror failure must never fail the refresh that produced the
 * live token. Returns one of:
 *   - 'skip-not-login' : alias isn't the reserved `login` — nothing to mirror
 *   - 'mirrored'       : credentials.json updated to the pool token
 *   - 'creds-newer'    : credentials.json is newer-or-equal — left untouched
 *   - 'seat-newer'     : the seat holds a later grant — left untouched
 */
export async function mirrorLoginToCredentials(
  refreshed: AccountCredentials,
): Promise<'skip-not-login' | 'mirrored' | 'creds-newer' | 'seat-newer'> {
  if (refreshed.alias !== MIGRATED_LOGIN_ALIAS) return 'skip-not-login';
  const path = safeAliasPath(MIGRATED_LOGIN_ALIAS)!;
  return lockedAccountWrite(MIGRATED_LOGIN_ALIAS, path, async () => {
    const seat = await loadAccount(MIGRATED_LOGIN_ALIAS);
    if (seat && seat.refreshToken !== refreshed.refreshToken && isLaterGrant(seat, refreshed)) return 'seat-newer';
    return writeLoginMirror(refreshed, {});
  });
}

/**
 * The write mirrorLoginToCredentials makes, for a caller that already holds
 * the `login` seat's lock. `force` (a sign-in again, which the operator asked
 * for) mirrors without the freshness check.
 */
async function writeLoginMirror(
  refreshed: AccountCredentials,
  opts: { force?: boolean },
): Promise<'mirrored' | 'creds-newer'> {
  const creds = await loadCredentials();
  const current = creds?.claudeAiOauth;
  // Only mirror a strictly-newer pool token. Equal expiry means the files
  // already agree (or a same-second write elsewhere); newer credentials.json
  // is another process's fresher family we must not overwrite (#805 direction).
  // A newer grant counts as newer even with an earlier expiry: credentials
  // adopted from a peer instance after a re-login can expire first.
  if (current && !opts.force && !credentialsAreNewer(refreshed, current)) return 'creds-newer';

  await saveCredentialsTokens({
    accessToken: refreshed.accessToken,
    refreshToken: refreshed.refreshToken,
    expiresAt: refreshed.expiresAt,
    scopes: refreshed.scopes ?? creds?.claudeAiOauth?.scopes ?? [],
    grantedAt: refreshed.grantedAt ?? creds?.claudeAiOauth?.grantedAt,
  });
  return 'mirrored';
}

/**
 * Save an account that an OAuth grant has just produced.
 *
 * A grant on the `login` alias is mirrored to credentials.json at once.
 * mirrorLoginToCredentials otherwise runs only when the pool next refreshes
 * the seat, which is hours away after a grant, and until then every other
 * reader of credentials.json (a co-resident Claude Code, a runner that borrows
 * the file) holds the token of the grant that was just replaced. After a
 * re-grant of a dead seat that token is refused upstream.
 *
 * Best-effort, like the mirror after a refresh: the account is already saved,
 * and a mirror that fails must not fail the grant.
 */
async function saveGrantedAccount(creds: AccountCredentials): Promise<void> {
  await saveAccount(creds);
  await mirrorLoginToCredentials(creds).catch((err) => {
    console.error(`[dario] could not mirror the granted ${creds.alias} token to credentials.json: ${err instanceof Error ? err.message : err}`);
  });
}
