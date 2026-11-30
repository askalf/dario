/**
 * The stored Grok sign-in (dario#1959): one per dario install.
 *
 * ONE ACCOUNT, NOT A POOL. The Codex engine holds as many ChatGPT seats as the
 * operator adds and rotates between them. Grok deliberately does not. xAI has
 * announced subscription use in named third-party tools, one subscriber's own
 * account in their own tool, and its terms reportedly forbid sharing account
 * credentials. Pooling several people's plans behind one endpoint is the use
 * that reading rules out, so the store has room for exactly one sign-in.
 *
 * REFRESH IS SERIALISED ACROSS PROCESSES. xAI rotates the refresh token on
 * every refresh and revokes the grant when a spent one is presented again
 * (grok-oauth.ts's header). Two dario processes sharing a home directory, such
 * as a proxy and `dario grok login` or two proxies, that each refresh the same
 * token would sign the user out. So every write to the file (a refresh, a new
 * sign-in, a sign-out) happens under one lock file, and a refresh re-reads the
 * file under that lock first: if another process already rotated the pair,
 * its result is used and nothing is spent.
 *
 * Within one process, concurrent requests on an expiring token share one
 * refresh, and a failed refresh is remembered so a dead grant costs one token
 * request, not one per inbound request (the lesson of codex-accounts.ts's
 * REFRESH_FAILURE_TTL_MS).
 */
import { mkdir, open, readFile, stat, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { durableWriteFile } from './durable-write.js';
import { GrokOAuthError, refreshGrokAccessToken, type GrokTokens } from './grok-oauth.js';

/** The name the single Grok account goes by in /analytics and the request log. */
export const GROK_ACCOUNT_LABEL = 'grok';

export interface GrokAccount {
  accessToken: string;
  refreshToken: string;
  /** Access-token expiry, ms epoch. */
  expiresAt: number;
  /** When this sign-in was made, ms epoch. A refresh keeps it. */
  grantedAt: number;
}

/** Computed per call, so a test that points HOME elsewhere is honoured. */
function grokDir(): string {
  return join(homedir(), '.dario', 'grok');
}

export function grokAccountPath(): string {
  return join(grokDir(), 'account.json');
}

function lockPath(): string {
  return join(grokDir(), 'refresh.lock');
}

function isAccount(v: unknown): v is GrokAccount {
  if (!v || typeof v !== 'object') return false;
  const a = v as Record<string, unknown>;
  return typeof a.accessToken === 'string' && a.accessToken.length > 0
    && typeof a.refreshToken === 'string' && a.refreshToken.length > 0
    && typeof a.expiresAt === 'number' && Number.isFinite(a.expiresAt)
    && typeof a.grantedAt === 'number' && Number.isFinite(a.grantedAt);
}

/** The stored sign-in, or null when there is none or the file is not one. */
export async function loadGrokAccount(): Promise<GrokAccount | null> {
  let raw: string;
  try {
    raw = await readFile(grokAccountPath(), 'utf-8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isAccount(parsed)) return null;
    return { accessToken: parsed.accessToken, refreshToken: parsed.refreshToken, expiresAt: parsed.expiresAt, grantedAt: parsed.grantedAt };
  } catch {
    return null;
  }
}

async function writeAccount(account: GrokAccount): Promise<void> {
  await mkdir(grokDir(), { recursive: true, mode: 0o700 });
  await durableWriteFile(grokAccountPath(), JSON.stringify(account, null, 2), 0o600);
  absentUntil = 0;
}

// ── Presence ─────────────────────────────────────────────────────────────
// Routing asks on every request. An install with no Grok sign-in should not
// stat the filesystem per request, so "absent" is remembered briefly; a
// sign-in made while the proxy runs routes within that window.

const ABSENT_TTL_MS = 30_000;
let absentUntil = 0;

export async function hasGrokAccount(now: number = Date.now()): Promise<boolean> {
  if (now < absentUntil) return false;
  try {
    await stat(grokAccountPath());
    return true;
  } catch {
    absentUntil = now + ABSENT_TTL_MS;
    return false;
  }
}

// ── The lock ─────────────────────────────────────────────────────────────
// A file created with O_EXCL. The holder writes a random token into it and
// removes it only while the token is still its own.
//
// A holder that dies leaves the file behind, so a lock older than
// LOCK_STALE_MS is taken over. That bound sits well above the longest a holder
// can keep it: three token requests of at most 15 s each plus backoff. The
// takeover has one residual race, two waiters that both judge the same dead
// lock stale, and the second check below narrows it to the instant before the
// token request: a refresh that finds its token gone from the file does not
// spend the refresh token.

const LOCK_WAIT_MS = 60_000;
const LOCK_STALE_MS = 120_000;
const LOCK_POLL_MS = 100;

/** The refresh lock could not be taken in time. Transient: the next request tries again. */
export class GrokLockTimeoutError extends Error {
  constructor() {
    super(`another dario process has held the Grok refresh lock (${lockPath()}) for over ${LOCK_WAIT_MS / 1000}s`);
    this.name = 'GrokLockTimeoutError';
  }
}

async function acquireLock(now: () => number, sleep: (ms: number) => Promise<void>): Promise<string> {
  await mkdir(grokDir(), { recursive: true, mode: 0o700 });
  const token = `${process.pid}.${randomUUID()}`;
  const deadline = now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fh = await open(lockPath(), 'wx', 0o600);
      try { await fh.writeFile(token); } finally { await fh.close(); }
      return token;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    try {
      const st = await stat(lockPath());
      if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
        await unlink(lockPath()).catch(() => {});
        continue;
      }
    } catch {
      continue; // released between our open and our stat: try again at once
    }
    if (now() >= deadline) throw new GrokLockTimeoutError();
    await sleep(LOCK_POLL_MS);
  }
}

async function holdsLock(token: string): Promise<boolean> {
  try {
    return (await readFile(lockPath(), 'utf-8')) === token;
  } catch {
    return false;
  }
}

async function releaseLock(token: string): Promise<void> {
  if (await holdsLock(token)) await unlink(lockPath()).catch(() => {});
}

export interface GrokAccountDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function withLock<T>(deps: GrokAccountDeps, fn: (token: string) => Promise<T>): Promise<T> {
  const token = await acquireLock(deps.now ?? Date.now, deps.sleep ?? realSleep);
  try {
    return await fn(token);
  } finally {
    await releaseLock(token);
  }
}

// ── Sign-in and sign-out ─────────────────────────────────────────────────

/** Store a new sign-in, replacing any earlier one. Under the lock, so it cannot interleave with a refresh. */
export async function saveGrokSignIn(tokens: GrokTokens, deps: GrokAccountDeps = {}): Promise<GrokAccount> {
  const account: GrokAccount = { ...tokens, grantedAt: (deps.now ?? Date.now)() };
  await withLock(deps, () => writeAccount(account));
  failure = null;
  return account;
}

/** Forget the sign-in. False when there was none. */
export async function removeGrokAccount(deps: GrokAccountDeps = {}): Promise<boolean> {
  const removed = await withLock(deps, async () => {
    try {
      await unlink(grokAccountPath());
      return true;
    } catch {
      return false;
    }
  });
  failure = null;
  return removed;
}

// ── Refresh ──────────────────────────────────────────────────────────────

/** Same buffer as the Claude and Codex paths: refresh with 30 minutes left of a ~6 h token. */
const REFRESH_BUFFER_MS = 30 * 60_000;

export function grokAccountNeedsRefresh(account: GrokAccount, now: number = Date.now()): boolean {
  return now >= account.expiresAt - REFRESH_BUFFER_MS;
}

/** A failed refresh, remembered. No token material is kept here beyond a comparison. */
export interface GrokRefreshFailure {
  at: number;
  /** HTTP status from the token endpoint; 0 when none arrived. */
  status: number;
  /** OAuth error code when the endpoint sent one. */
  code: string | null;
  message: string;
  /** The grant is dead: only a new sign-in helps. */
  terminal: boolean;
}

interface FailureEntry extends GrokRefreshFailure {
  /** The refresh token that failed. A terminal failure holds only while the file still carries it. */
  spentRefreshToken: string;
  /** A transient failure is not retried before this instant. */
  retryAt: number;
}

const TRANSIENT_FAILURE_TTL_MS = 60_000;
let failure: FailureEntry | null = null;
let inflight: Promise<GrokAccount> | null = null;

/** The Grok sign-in cannot serve right now. Names what to do in its message. */
export class GrokCredentialsUnavailableError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly terminal: boolean;
  constructor(f: GrokRefreshFailure) {
    super(f.terminal
      ? `the Grok sign-in has expired or was revoked (${f.code ?? f.status}); sign in again with \`dario grok login\``
      : `the Grok token refresh failed (${f.status || 'no response'}${f.code ? `, ${f.code}` : ''}): ${f.message}`);
    this.name = 'GrokCredentialsUnavailableError';
    this.status = f.status;
    this.code = f.code;
    this.terminal = f.terminal;
  }
}

/** What the last refresh failure still says about the sign-in, for status output. Never triggers a request. */
export function grokRefreshFailure(account: GrokAccount | null, now: number = Date.now()): GrokRefreshFailure | null {
  if (!failure) return null;
  const live = failure.terminal ? account?.refreshToken === failure.spentRefreshToken : now < failure.retryAt;
  if (!live) return null;
  return { at: failure.at, status: failure.status, code: failure.code, message: failure.message, terminal: failure.terminal };
}

/** Test seam: forget the remembered failure, the in-flight refresh and the presence cache. */
export function _resetGrokAccountStateForTest(): void {
  failure = null;
  inflight = null;
  absentUntil = 0;
}

function remember(err: unknown, spent: string, now: number): FailureEntry {
  const oauth = err instanceof GrokOAuthError ? err : null;
  const message = (oauth ? oauth.bodySnippet || oauth.message : err instanceof Error ? err.message : String(err)).slice(0, 160);
  const entry: FailureEntry = {
    at: now,
    status: oauth?.status ?? 0,
    code: oauth?.code ?? null,
    message,
    terminal: oauth?.terminal ?? false,
    spentRefreshToken: spent,
    retryAt: now + TRANSIENT_FAILURE_TTL_MS,
  };
  const first = !failure;
  failure = entry;
  // One line per outage, not one per request; the text is the endpoint's own
  // error, never a token.
  if (first) {
    console.error(entry.terminal
      ? `[dario] grok: the sign-in was refused by xAI (${entry.code}). Sign in again with \`dario grok login\`.`
      : `[dario] grok: token refresh failed (${entry.status || 'no response'}): ${entry.message}. Retrying in ${TRANSIENT_FAILURE_TTL_MS / 1000}s.`);
  }
  return entry;
}

/** Up to three attempts, as Grok Build makes. Terminal answers end it at once. */
async function exchange(refreshToken: string, deps: GrokAccountDeps): Promise<GrokTokens> {
  const sleep = deps.sleep ?? realSleep;
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(200 * 2 ** attempt + Math.floor(Math.random() * 200));
    try {
      return await refreshGrokAccessToken(refreshToken, deps.fetchImpl ?? fetch, deps.now ?? Date.now);
    } catch (err) {
      last = err;
      if (err instanceof GrokOAuthError && err.terminal) throw err;
    }
  }
  throw last;
}

class LostLockError extends Error {
  constructor() {
    super('the Grok refresh lock was taken over mid-refresh; nothing was spent');
    this.name = 'LostLockError';
  }
}

class SignedOutError extends Error {
  constructor() {
    super('the Grok sign-in was removed');
    this.name = 'SignedOutError';
  }
}

async function refreshUnderLock(held: GrokAccount, force: boolean, deps: GrokAccountDeps): Promise<GrokAccount> {
  const now = deps.now ?? Date.now;
  return withLock(deps, async (token) => {
    const disk = await loadGrokAccount();
    if (!disk) throw new SignedOutError();
    // Another process refreshed, or the user signed in again, while this one
    // waited for the lock. A forced refresh exists to replace the token that
    // was refused, and the file already holds a different one.
    const moved = disk.accessToken !== held.accessToken;
    if (!grokAccountNeedsRefresh(disk, now()) && (moved || !force)) return disk;
    if (failure?.terminal && failure.spentRefreshToken === disk.refreshToken) throw new GrokCredentialsUnavailableError(failure);
    if (!(await holdsLock(token))) throw new LostLockError();
    let tokens: GrokTokens;
    try {
      tokens = await exchange(disk.refreshToken, deps);
    } catch (err) {
      throw new GrokCredentialsUnavailableError(remember(err, disk.refreshToken, now()));
    }
    const updated: GrokAccount = { ...disk, ...tokens };
    await writeAccount(updated);
    if (failure) console.log('[dario] grok: token refresh recovered');
    failure = null;
    return updated;
  });
}

async function refreshNow(held: GrokAccount, force: boolean, deps: GrokAccountDeps): Promise<GrokAccount> {
  if (inflight) return inflight;
  const now = (deps.now ?? Date.now)();
  if (failure) {
    if (failure.terminal && failure.spentRefreshToken === held.refreshToken) throw new GrokCredentialsUnavailableError(failure);
    if (!failure.terminal && now < failure.retryAt) throw new GrokCredentialsUnavailableError(failure);
  }
  const p = refreshUnderLock(held, force, deps)
    .catch((err: unknown) => {
      if (err instanceof GrokCredentialsUnavailableError) throw err;
      if (err instanceof SignedOutError) {
        throw new GrokCredentialsUnavailableError({ at: Date.now(), status: 0, code: null, message: err.message, terminal: false });
      }
      // The lock timed out or was lost: nothing was spent, and nothing is
      // remembered, so the next request simply tries again.
      throw new GrokCredentialsUnavailableError({ at: Date.now(), status: 0, code: null, message: err instanceof Error ? err.message : String(err), terminal: false });
    })
    .finally(() => { inflight = null; });
  inflight = p;
  return p;
}

/**
 * Credentials fresh enough to send. Refreshes inside the expiry buffer.
 * Throws GrokCredentialsUnavailableError when the sign-in cannot serve; the
 * caller answers the client naming Grok, never falls through to another route.
 */
export async function getFreshGrokAccount(account: GrokAccount, deps: GrokAccountDeps = {}): Promise<GrokAccount> {
  if (!grokAccountNeedsRefresh(account, (deps.now ?? Date.now)())) return account;
  return refreshNow(account, false, deps);
}

/**
 * Refresh whatever the clock says, because api.x.ai refused the token (401).
 * Returns the account to retry with, or null when a retry would only repeat
 * the refusal.
 */
export async function forceRefreshGrokAccount(account: GrokAccount, deps: GrokAccountDeps = {}): Promise<GrokAccount | null> {
  try {
    const fresh = await refreshNow(account, true, deps);
    return fresh.accessToken === account.accessToken ? null : fresh;
  } catch (err) {
    if (err instanceof GrokCredentialsUnavailableError) return null;
    throw err;
  }
}
