/**
 * Codex account storage — the "altman" engine (dario#1009).
 *
 * Deliberately isolated from accounts.ts: separate directory
 * (~/.dario/codex-accounts/), separate types, no shared code path with the
 * Claude pool — in particular none of the pool/lock/lease machinery, which
 * a live race test showed this provider does not need (see the
 * getFreshCodexAccount comment below). Request routing lives in
 * provider-adapter.ts + codex-backend.ts; this module owns credentials on
 * disk and the selection/refresh in front of them.
 *
 * With --pool-shared-accounts the files also sync through a registry of their
 * own (codex-account-sync.ts). The only thing that shares with accounts.ts is
 * how two records order: credentialsAreNewer and grantedAfter.
 */
import { access, readFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import {
  generateCodexPKCE,
  buildCodexAuthorizeUrl,
  exchangeCodexAuthorizationCode,
  refreshCodexAccessToken,
  CodexRefreshError,
  type CodexTokens,
} from './codex-oauth.js';
import { credentialsAreNewer, grantedAfter } from './accounts.js';
import { durableWriteFile } from './durable-write.js';
import { withAccountLock } from './account-lock.js';
import { DEFAULT_COOLDOWN_MS, ProviderCooldowns } from './provider-cooldown.js';
import { codexAboveHeadroomFloor, codexFloorHoldMs, codexHeadroom, codexLongWindowResetAt } from './codex-usage.js';
import { codexAccountKey, codexGrantKey, codexHasGrantTime, compareCodexIdentity, extractChatGPTSubject, sameCodexLogin } from './codex-identity.js';
import { DEFAULT_POOL_HEADROOM_FLOOR, resolvePoolStrategy, type PoolHeadroomFloors, type PoolStrategy } from './pool.js';

const DARIO_DIR = join(homedir(), '.dario');
const CODEX_ACCOUNTS_DIR = join(DARIO_DIR, 'codex-accounts');

export interface CodexAccountCredentials {
  alias: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  idToken?: string;
  /**
   * When this login was made, epoch ms. A refresh keeps it. The shared registry
   * orders logins by it and weighs them against removals; a seat stored before
   * it existed has none, which reads as older than any removal.
   */
  grantedAt?: number;
}

/** Same alias charset/traversal guard as accounts.ts's safeAliasPath. */
function safeAliasPath(alias: string): string | null {
  if (typeof alias !== 'string' || alias.length === 0) return null;
  const leaf = basename(alias);
  if (leaf !== alias) return null;
  if (leaf === '.' || leaf === '..') return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9_\-.]{0,63}$/.test(leaf)) return null;
  return join(CODEX_ACCOUNTS_DIR, `${leaf}.json`);
}

async function ensureDir(): Promise<void> {
  await mkdir(CODEX_ACCOUNTS_DIR, { recursive: true, mode: 0o700 });
}

/**
 * A paused seat (dario#2101) is a seat file with an empty `<alias>.paused` beside it. The mark is
 * a file so that it outlives a restart and a running proxy sees another process set or lift it:
 * the directory is read for every pick. The credentials are never touched.
 */
const PAUSED_SUFFIX = '.paused';

function pausedMarkPath(seatPath: string): string {
  return seatPath.slice(0, -'.json'.length) + PAUSED_SUFFIX;
}

/**
 * Whether the seat is paused now. Asked again just before a request goes to the seat, since a
 * pause can land between the pick and the send.
 */
export async function isCodexSeatPaused(alias: string): Promise<boolean> {
  const path = safeAliasPath(alias);
  if (!path) return false;
  return access(pausedMarkPath(path)).then(() => true, () => false);
}

/**
 * A pause belongs to the login it was set on. A seat file is removed before its mark, so a removal
 * that fails leaves the seat paused; a mark that outlives its seat is cleared when a login is next
 * stored under the alias with no file there (writeCodexFile), so that login does not start paused.
 */
async function unlinkPausedMark(seatPath: string): Promise<void> {
  await unlink(pausedMarkPath(seatPath)).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
  });
}

let pausedAtLastRead: ReadonlySet<string> = new Set();
let onSeatResumed: (() => void) | null = null;

/** Called when a read of the directory finds a seat, paused at the read before it, no longer paused. */
export function setCodexSeatResumedHook(hook: (() => void) | null): void {
  onSeatResumed = hook;
}

async function readSeatDir(): Promise<{ aliases: string[]; paused: ReadonlySet<string> }> {
  try {
    await ensureDir();
    const entries = await readdir(CODEX_ACCOUNTS_DIR);
    // Only the trailing `.json`: an alias may itself hold `.json` (`work.json-prod`).
    const aliases = entries.filter(f => f.endsWith('.json')).map(f => f.slice(0, -'.json'.length));
    const marks = new Set(entries.filter(f => f.endsWith(PAUSED_SUFFIX)).map(f => f.slice(0, -PAUSED_SUFFIX.length)));
    const paused = new Set(aliases.filter(a => marks.has(a)));
    const resumed = aliases.some(a => pausedAtLastRead.has(a) && !paused.has(a));
    pausedAtLastRead = paused;
    if (resumed) onSeatResumed?.();
    return { aliases, paused };
  } catch {
    return { aliases: [], paused: new Set() };
  }
}

/** Every stored seat, paused ones included: for listings and for what manages a seat. */
export async function listCodexAccountAliases(): Promise<string[]> {
  return (await readSeatDir()).aliases;
}

/** The stored seats a request may be sent to: all but the paused ones. */
export async function listActiveCodexAliases(): Promise<string[]> {
  const { aliases, paused } = await readSeatDir();
  return aliases.filter(a => !paused.has(a));
}

/** The aliases of the stored seats that are paused. */
export async function pausedCodexSeats(): Promise<ReadonlySet<string>> {
  return (await readSeatDir()).paused;
}

export type CodexPauseResult =
  | { found: false; listedAs?: string }
  | { found: true; changed: boolean };

/**
 * Pause a stored seat, or resume it. `changed` is false when it already was as asked. The alias
 * must be the seat's name as it is listed, as for a sign-in again (completeAddCodexAccount).
 * Inside the alias's write chain, so a mark is not left behind by a removal running beside it.
 */
export async function setCodexSeatPaused(alias: string, pause: boolean): Promise<CodexPauseResult> {
  const path = safeAliasPath(alias);
  if (!path) return { found: false };
  return lockedCodexWrite(alias, path, async () => {
    const { aliases, paused } = await readSeatDir();
    if (!aliases.includes(alias)) {
      return { found: false, listedAs: aliases.find(a => a.toLowerCase() === alias.toLowerCase()) };
    }
    if (paused.has(alias) === pause) return { found: true, changed: false };
    if (pause) await durableWriteFile(pausedMarkPath(path), '', 0o600);
    else await unlink(pausedMarkPath(path));
    return { found: true, changed: true };
  });
}

/**
 * "Is the codex route available at all" — the routing question, asked per
 * request rather than once at startup (dario#1138).
 *
 * The proxy used to resolve this a single time while booting, so an account
 * stored by `dario codex add` against an ALREADY-RUNNING proxy stayed
 * invisible until a restart: /v1/models advertised no gpt slugs and a listed
 * slug fell through to the Claude path as an unknown model. `dario login`
 * restarts the proxy by convention, `dario codex add` does not.
 *
 * Cheap enough to ask often — a readdir of a directory holding at most a
 * handful of files — but an idle proxy still shouldn't hit the filesystem on
 * every request, so the NEGATIVE answer is cached briefly. The positive one
 * isn't cached: the caller goes on to read the credentials anyway, and a
 * `codex remove` has to take effect immediately. Nor is the negative one while
 * a seat is paused, since a resume has to as well.
 */
const CODEX_PRESENCE_NEGATIVE_TTL_MS = 30_000;
let codexAbsentUntil = 0;

export async function hasAnyCodexAccount(nowMs: number = Date.now()): Promise<boolean> {
  if (nowMs < codexAbsentUntil) return false;
  const { aliases, paused } = await readSeatDir();
  const present = aliases.length > paused.size;
  codexAbsentUntil = present || paused.size > 0 ? 0 : nowMs + CODEX_PRESENCE_NEGATIVE_TTL_MS;
  return present;
}

/**
 * Drop the negative cache: a seat was just added or removed by something other
 * than the CLI (the admin API, dario#1009), so the next request must ask the
 * directory again instead of trusting a 30 s old "none".
 */
export function resetCodexPresenceCache(): void {
  codexAbsentUntil = 0;
}
/** Test alias — kept so existing tests need not change. */
export function _resetCodexPresenceCacheForTest(): void {
  resetCodexPresenceCache();
}

// The login last read for each alias, so a check that has only the alias (a hard floor's hold) reads
// that login's usage and not one an earlier login left.
const loadedGrants = new Map<string, string>();

export async function loadCodexAccount(alias: string): Promise<CodexAccountCredentials | null> {
  const path = safeAliasPath(alias);
  if (!path) return null;
  try {
    const raw = await readFile(path, 'utf-8');
    const creds = JSON.parse(raw) as CodexAccountCredentials;
    loadedGrants.set(alias, codexGrantKey(creds));
    return creds;
  } catch {
    return null;
  }
}

async function loadSeats(aliases: readonly string[]): Promise<CodexAccountCredentials[]> {
  const loaded = await Promise.all(aliases.map(a => loadCodexAccount(a)));
  return loaded.filter((a): a is CodexAccountCredentials => a !== null);
}

/** Every stored seat, paused ones included. A pick uses loadActiveCodexAccounts. */
export async function loadAllCodexAccounts(): Promise<CodexAccountCredentials[]> {
  return loadSeats(await listCodexAccountAliases());
}

/** The seats a request may be sent to. */
export async function loadActiveCodexAccounts(): Promise<CodexAccountCredentials[]> {
  return loadSeats(await listActiveCodexAliases());
}

// One write at a time per alias: a refresh, a login, a removal and the shared
// registry all write the same file, and the registry's check of what the file
// holds has to see the last write rather than race it.
const codexWrites = new Map<string, Promise<unknown>>();
function serializeCodexWrite<T>(alias: string, fn: () => Promise<T>): Promise<T> {
  const next = (codexWrites.get(alias) ?? Promise.resolve()).then(fn);
  const tail = next.catch(() => {});
  codexWrites.set(alias, tail);
  void tail.then(() => { if (codexWrites.get(alias) === tail) codexWrites.delete(alias); });
  return next;
}

// How long a write waits for another process to let go of the seat file's lock. A holder keeps
// it for one read and one write, so a lock still held after this was left by a process that
// stopped while it held it (account-lock.ts: the operator deletes it).
const CODEX_LOCK_WAIT_MS = 35_000;

/**
 * Run `fn` in the alias's write chain, holding the seat file's lock
 * (account-lock.ts), for every write that depends on what the file holds and
 * every removal, so a check and the write or removal after it cannot
 * interleave with another dario process's (a `dario codex remove`, a sign-in
 * again, a refresh). Always the chain first, then the lock.
 */
function lockedCodexWrite<T>(alias: string, path: string, fn: () => Promise<T>): Promise<T> {
  return serializeCodexWrite(alias, async () => {
    await ensureDir();
    return withAccountLock(path, CODEX_LOCK_WAIT_MS, fn);
  });
}

async function writeCodexFile(path: string, creds: CodexAccountCredentials): Promise<void> {
  await ensureDir();
  // A new seat under this alias: a pause left by a removed one is not its own. Only a file that is
  // not there makes it new; any other failed lookup stops the write with the pause kept.
  const stored = await access(path).then(() => true, (err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return false;
    throw err;
  });
  if (!stored) await unlinkPausedMark(path);
  await durableWriteFile(path, JSON.stringify(creds, null, 2), 0o600);
  // An account stored in THIS process (`dario codex add` in a running admin
  // path, the shared registry, or a test) must not be hidden by a negative
  // cache entry taken moments earlier.
  codexAbsentUntil = 0;
}

export async function saveCodexAccount(creds: CodexAccountCredentials): Promise<void> {
  const path = safeAliasPath(creds.alias);
  if (!path) throw new Error(`invalid codex account alias: ${creds.alias}`);
  await serializeCodexWrite(creds.alias, () => writeCodexFile(path, creds));
}

// When this process removed each seat file, epoch ms, set inside the alias's
// write chain. The shared registry publishes these as removal markers, so a
// registry read already out when the file went cannot bring it back.
const localCodexRemovals = new Map<string, number>();

/** The seat files this process has removed, alias to epoch ms. */
export function localCodexAccountRemovals(): ReadonlyMap<string, number> {
  return new Map(localCodexRemovals);
}

export async function removeCodexAccount(alias: string): Promise<boolean> {
  const path = safeAliasPath(alias);
  if (!path) return false;
  return lockedCodexWrite(alias, path, async () => {
    try {
      await unlink(path);
      await unlinkPausedMark(path).catch(() => { /* cleared when a login is next stored here */ });
      localCodexRemovals.set(alias, Date.now());
      refreshFailures.delete(alias);
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Write a record read from the shared registry, inside the alias's write chain.
 * Skipped when this process removed the file at or after `fetchedAt`, since the
 * registry was read before that removal, and when the file already holds
 * credentials at least as new that outlive `removedAt`. `replaced` is the record
 * the write overwrote.
 */
export async function saveSharedCodexAccount(
  creds: CodexAccountCredentials,
  opts: { fetchedAt: number; removedAt?: number },
): Promise<{ saved: boolean; replaced?: CodexAccountCredentials }> {
  const path = safeAliasPath(creds.alias);
  if (!path) return { saved: false };
  return lockedCodexWrite(creds.alias, path, async () => {
    const removedHere = localCodexRemovals.get(creds.alias);
    if (removedHere !== undefined && removedHere >= opts.fetchedAt) return { saved: false };
    const current = await loadCodexAccount(creds.alias);
    if (current && grantedAfter(current, opts.removedAt) && !credentialsAreNewer(creds, current)) return { saved: false };
    await writeCodexFile(path, creds);
    // New credentials: a failure remembered against the old ones says nothing about these.
    refreshFailures.delete(creds.alias);
    return { saved: true, replaced: current ?? undefined };
  });
}

/**
 * Remove a seat file because the shared registry holds a removal made at
 * `removedAt`, inside the alias's write chain. A file granted after the removal
 * is a later login and is kept. Not recorded in localCodexAccountRemovals:
 * publishing it again under a later time would remove a login a peer made
 * between the two.
 */
export async function removeSharedCodexAccount(alias: string, removedAt: number): Promise<boolean> {
  const path = safeAliasPath(alias);
  if (!path) return false;
  return lockedCodexWrite(alias, path, async () => {
    const current = await loadCodexAccount(alias);
    if (!current || grantedAfter(current, removedAt)) return false;
    try {
      await unlink(path);
      await unlinkPausedMark(path).catch(() => { /* cleared when a login is next stored here */ });
      refreshFailures.delete(alias);
      return true;
    } catch {
      return false;
    }
  });
}

/** Whether `alias` could name a seat file: the registry never hands the disk anything else. */
export function isValidCodexAlias(alias: string): boolean {
  return safeAliasPath(alias) !== null;
}

export function getCodexAccountsDir(): string {
  return CODEX_ACCOUNTS_DIR;
}

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function startAddCodexAccount(
  alias: string,
): Promise<{ authorizeUrl: string; codeVerifier: string; state: string }> {
  if (!safeAliasPath(alias)) {
    throw new Error(`invalid account alias "${alias}" (allowed: letters, digits, _-. — up to 64 chars, no path separators)`);
  }
  const { codeVerifier, codeChallenge } = generateCodexPKCE();
  const state = base64url(randomBytes(32));
  const authorizeUrl = buildCodexAuthorizeUrl(codeChallenge, state);
  return { authorizeUrl, codeVerifier, state };
}

/**
 * A sign-in again (`reauth`) for a seat that is no longer stored, or that is
 * listed under another spelling (`listedAs`): nothing is written, so the alias
 * stays free and the stored seat is left as it was.
 */
export class CodexReauthSeatMissingError extends Error {
  readonly alias: string;
  constructor(alias: string, listedAs?: string) {
    super(listedAs
      ? `Codex account "${alias}" is listed as "${listedAs}": sign it in again under that name`
      : `there is no Codex account "${alias}" to sign in again (it may have been removed while the sign-in ran)`);
    this.name = 'CodexReauthSeatMissingError';
    this.alias = alias;
  }
}

/** A sign-in again (`reauth`) for another ChatGPT account or user than the seat holds: nothing is written. */
export class CodexReauthAccountMismatchError extends Error {
  readonly alias: string;
  constructor(alias: string) {
    super(`the sign-in is for another ChatGPT account than Codex account "${alias}" holds, so its credentials were left as they were`);
    this.name = 'CodexReauthAccountMismatchError';
    this.alias = alias;
  }
}

/**
 * A sign-in again (`reauth`) that does not name what the stored sign-in names
 * (an answer without an id token, or a token without the claim): nothing is
 * written, since writing would drop what the seat is known by and with it the
 * check on every later sign-in.
 */
export class CodexReauthUnconfirmedError extends Error {
  readonly alias: string;
  constructor(alias: string) {
    super(`the sign-in did not say which ChatGPT account and user it is for, so it could not be confirmed as the one Codex account "${alias}" holds, and its credentials were left as they were`);
    this.name = 'CodexReauthUnconfirmedError';
    this.alias = alias;
  }
}

export { compareCodexIdentity, type CodexIdentityComparison } from './codex-identity.js';

/**
 * Exchange the code and store the login under `alias`. With `reauth` the alias
 * must already hold a seat (dario#2019): the new login replaces its credentials
 * only once the exchange has succeeded, only while the seat is still stored, and
 * only when its id token names the same ChatGPT account and user as the stored
 * one does (compareCodexIdentity), checked against the file inside the alias's
 * write chain. Otherwise it throws and the stored seat is left as it was.
 * The alias must be the seat's name as it is listed: where the file system
 * folds case `work` opens the seat listed as `Work`, and writing it as `work`
 * can rename its file, so that is refused as CodexReauthSeatMissingError.
 * The new login is a new grant either way, so its readings and model list start
 * fresh, as they do after a remove and add.
 */
export async function completeAddCodexAccount(
  alias: string,
  code: string,
  codeVerifier: string,
  opts: { reauth?: boolean } = {},
): Promise<CodexAccountCredentials> {
  const path = safeAliasPath(alias);
  if (!path) {
    throw new Error(`invalid account alias "${alias}"`);
  }
  const tokens: CodexTokens = await exchangeCodexAuthorizationCode(code, codeVerifier);
  const creds: CodexAccountCredentials = {
    alias,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt,
    idToken: tokens.idToken,
    grantedAt: Date.now(),
  };
  let saved = creds;
  if (opts.reauth) {
    // Holding the seat file's lock: a removal in another process cannot land between the check and the write.
    saved = await lockedCodexWrite(alias, path, async () => {
      const current = await loadCodexAccount(alias);
      if (!current) throw new CodexReauthSeatMissingError(alias);
      const listed = await listCodexAccountAliases();
      if (!listed.includes(alias)) {
        throw new CodexReauthSeatMissingError(alias, listed.find((a) => a.toLowerCase() === alias.toLowerCase()));
      }
      const identity = compareCodexIdentity(current.idToken, creds.idToken);
      if (identity === 'mismatch') throw new CodexReauthAccountMismatchError(alias);
      if (identity === 'unconfirmed') throw new CodexReauthUnconfirmedError(alias);
      await writeCodexFile(path, creds);
      return creds;
    });
  } else {
    await saveCodexAccount(creds);
  }
  // Freshly minted credentials — whatever the old ones failed with is history.
  refreshFailures.delete(saved.alias);
  return saved;
}

/**
 * Refresh 30 min before expiry — same buffer as oauth.ts's Claude path.
 * No single-flight or distributed-lock wrapping here (unlike accounts.ts's
 * refreshAccountToken) — see codex-oauth.ts's header for why.
 */
const REFRESH_BUFFER_MS = 30 * 60 * 1000;

export function codexAccountNeedsRefresh(creds: CodexAccountCredentials): boolean {
  return Date.now() >= creds.expiresAt - REFRESH_BUFFER_MS;
}

export async function refreshCodexAccount(creds: CodexAccountCredentials): Promise<CodexAccountCredentials> {
  return (await refreshCodexAccountWithCommit(creds)).credentials;
}

interface CodexRefreshCommit {
  credentials: CodexAccountCredentials;
  committedFrom?: CodexAccountCredentials;
}

async function refreshCodexAccountWithCommit(creds: CodexAccountCredentials): Promise<CodexRefreshCommit> {
  const path = safeAliasPath(creds.alias);
  if (!path) throw new Error(`invalid codex account alias: ${creds.alias}`);
  // Taken and let go before the request: a lock that stays held then stops the refresh before a
  // token is rotated, not after, when the new pair could not be stored.
  await lockedCodexWrite(creds.alias, path, async () => undefined);
  const tokens = await refreshCodexAccessToken(creds.refreshToken);
  const updated: CodexAccountCredentials = {
    ...creds,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt,
    // A refresh may answer without an id token (it is optional there). The login is the same, so it keeps
    // the one it had: the account its readings, reset holds and lock are kept under does not move.
    idToken: tokens.idToken ?? creds.idToken,
  };
  return commitCodexRefresh(creds, updated);
}

/** A refresh finished for a seat whose file has gone: a removal, here or on another instance. */
class CodexSeatRemovedError extends Error {
  constructor(alias: string) {
    super(`codex account ${alias} was removed while it refreshed`);
    this.name = 'CodexSeatRemovedError';
  }
}

/**
 * Save what a refresh returned and answer with the credentials that survive.
 * The token request takes seconds, and in that time the shared registry can
 * write a newer login or remove the seat, a peer's later refresh can land, or
 * another process can sign the seat in again or remove it. So the result is
 * weighed against the file inside the alias's write chain, holding its lock:
 * a file that changed to another login, or to a later expiry of this one,
 * stands, and a file that has gone is not brought back. A file that did not
 * change takes the result whatever its expiry: a forced refresh replaces a
 * token the backend refused, which may have looked good for longer than the
 * new one.
 */
async function commitCodexRefresh(before: CodexAccountCredentials, updated: CodexAccountCredentials): Promise<CodexRefreshCommit> {
  const path = safeAliasPath(before.alias);
  if (!path) throw new Error(`invalid codex account alias: ${before.alias}`);
  return lockedCodexWrite(before.alias, path, async () => {
    const current = await loadCodexAccount(before.alias);
    if (!current) throw new CodexSeatRemovedError(before.alias);
    const changed = current.refreshToken !== before.refreshToken || current.accessToken !== before.accessToken;
    if (!sameCodexLogin(before, current) || (changed && credentialsAreNewer(current, updated))) {
      return { credentials: current };
    }
    if (['mismatch', 'unconfirmed'].includes(compareCodexIdentity(before.idToken, updated.idToken))) {
      throw new Error(`codex account ${before.alias}: refresh returned another identity`);
    }
    await writeCodexFile(path, updated);
    return { credentials: updated, committedFrom: current };
  });
}

/**
 * A refresh this process is not going to attempt right now: either the last one
 * failed inside the cool-down below, or the one just attempted failed. Carries
 * the alias so the caller can name the CODEX account in the client's error —
 * the whole point of the fix, since the request otherwise fell through to the
 * Claude path and got told to run `dario login`.
 */
export class CodexCredentialsUnavailableError extends Error {
  readonly alias: string;
  readonly status: number;
  readonly failedAt: number;
  constructor(alias: string, failure: CodexRefreshFailure) {
    super(`codex account ${alias}: token refresh failed (${failure.status || 'no response'}): ${failure.message}`);
    this.name = 'CodexCredentialsUnavailableError';
    this.alias = alias;
    this.status = failure.status;
    this.failedAt = failure.at;
  }
}

/** Last refresh rejection remembered for an alias. No token material here. */
export interface CodexRefreshFailure {
  /** When the failure was observed (ms epoch). */
  at: number;
  /** Upstream HTTP status, or 0 when no response arrived (transport/timeout). */
  status: number;
  /** First ~120 chars of the upstream body / error text — never a token. */
  message: string;
}

interface CodexRefreshFailureEntry extends CodexRefreshFailure {
  /** No further refresh attempt before this instant (ms epoch). */
  retryAt: number;
  /** `expiresAt` and `grantedAt` of the credentials the refresh failed on, which tell them from credentials stored since. */
  expiresAt: number;
  grantedAt?: number;
  /** One log line per outage, not one per retry — see the log below. */
  logged: boolean;
}

/**
 * A dead refresh_token used to cost one token-endpoint POST PER REQUEST,
 * forever, silently: getFreshCodexAccount only collapsed CONCURRENT refreshes
 * and remembered nothing about a failure, so every inbound request re-asked.
 * Same shape as codex-backend.ts's MODEL_CACHE_ERROR_TTL_MS — remember the
 * failure briefly, so a broken account costs one attempt a minute and recovers
 * on its own within a minute of the operator fixing it.
 */
const REFRESH_FAILURE_TTL_MS = 60 * 1000;
const refreshFailures = new Map<string, CodexRefreshFailureEntry>();

/** The last refresh failure of an alias that nothing has yet shown to be over,
 *  or null. Read-only view for the admin surface (`GET /codex`): it never
 *  triggers an upstream call.
 *
 *  The failure stays until one of three things shows the seat works again: a
 *  refresh that succeeds, newer credentials stored under the alias, or the
 *  backend accepting a request sent with those credentials or newer ones. The
 *  end of the retry wait is not one of them: it only allows the next refresh.
 *  `refreshRetryInMs` on the seat's state says whether the proxy is still
 *  waiting. */
export function getCodexRefreshFailure(alias: string): CodexRefreshFailure | null {
  const hit = refreshFailures.get(alias);
  return hit ? { at: hit.at, status: hit.status, message: hit.message } : null;
}

/**
 * True when `creds` are newer than the ones a remembered failure is about: a
 * later sign-in, or a refresh another process made. credentialsAreNewer's
 * order, grant first: an older login's token can expire after a newer login's,
 * and a snapshot of it must not end the newer login's failure.
 */
function storedSince(creds: Pick<CodexAccountCredentials, 'expiresAt' | 'grantedAt'>, failed: CodexRefreshFailureEntry): boolean {
  return credentialsAreNewer(creds, failed);
}

export type CodexSeatStatus = 'ok' | 'cooling' | 'refresh-failed' | 'paused';

export interface CodexSeatState {
  /** What the proxy knows of this seat right now. */
  status: CodexSeatStatus;
  /** ms until a declined seat is offered again; 0 when it is not cooling. */
  cooldownRemainingMs: number;
  /** The last token-endpoint rejection that nothing has yet shown to be over, or null. */
  lastRefreshError: CodexRefreshFailure | null;
  /** ms the proxy still waits before it asks the token endpoint again for a seat whose refresh failed; 0 when the seat's next request will ask, and when no failure is remembered. */
  refreshRetryInMs: number;
}

/**
 * The seat as the proxy sees it, not as the clock sees it (dario#1343). A stored
 * token can be a day from its stated expiry while the backend rejects every
 * request made with it; `expiresAt` alone reported such a seat as healthy for
 * six hours. Two in-memory facts say otherwise: a refresh the token endpoint
 * refused (the seat needs re-adding), and a cool-down after the backend
 * declined it (selection is skipping it). Read from memory only — no request,
 * no refresh, no credential in the answer. An alias the proxy has never touched
 * reads `ok`, which is the truth: nothing is known against it.
 *
 * `stored` is the seat as it is on disk now, when the caller has it. A failure
 * remembered against older credentials is over then, and is forgotten here, so
 * a seat signed in again by another process reads `ok` before its next request.
 *
 * `paused` comes from the caller, for a listing (pausedCodexSeats). It is the status whatever
 * else is known of the seat, and the other fields still say that.
 */
export function codexSeatStatus(alias: string, now: number = Date.now(), stored?: Pick<CodexAccountCredentials, 'expiresAt' | 'grantedAt'>, paused = false): CodexSeatState {
  const remembered = refreshFailures.get(alias);
  if (remembered && stored && storedSince(stored, remembered)) noteRefreshRecovered(alias, 'newer credentials are stored for it');
  const failed = refreshFailures.get(alias);
  const lastRefreshError = getCodexRefreshFailure(alias);
  const cooldownRemainingMs = codexCooldownRemainingMs(alias);
  const status: CodexSeatStatus = paused ? 'paused' : lastRefreshError ? 'refresh-failed' : cooldownRemainingMs > 0 ? 'cooling' : 'ok';
  return { status, cooldownRemainingMs, lastRefreshError, refreshRetryInMs: failed ? Math.max(0, failed.retryAt - now) : 0 };
}

/** Test seam — forget every remembered failure. */
export function _resetCodexRefreshFailuresForTest(): void {
  refreshFailures.clear();
}

function noteRefreshFailure(creds: CodexAccountCredentials, err: unknown): CodexRefreshFailureEntry {
  const alias = creds.alias;
  const status = err instanceof CodexRefreshError ? err.status : 0;
  const raw = err instanceof CodexRefreshError
    ? err.bodySnippet
    : (err instanceof Error ? err.message : String(err));
  const previous = refreshFailures.get(alias);
  const entry: CodexRefreshFailureEntry = {
    at: Date.now(),
    status,
    message: raw.slice(0, 120),
    retryAt: Date.now() + REFRESH_FAILURE_TTL_MS,
    expiresAt: creds.expiresAt,
    grantedAt: creds.grantedAt,
    logged: previous?.logged ?? false,
  };
  if (!entry.logged) {
    // ONE line per outage. The body snippet is the upstream's own error text
    // (`invalid_grant`, an HTML 502 page, a timeout message) — the tokens
    // themselves are never logged.
    console.error(
      `[dario] codex account ${alias}: token refresh failed (${status || 'no response'}): ${entry.message} — ` +
      `not retrying for ${Math.round(REFRESH_FAILURE_TTL_MS / 1000)}s. Sign in again with \`dario codex add ${alias} --force-reauth\` if this persists.`,
    );
    entry.logged = true;
  }
  refreshFailures.set(alias, entry);
  return entry;
}

/** Forget the failure remembered for `alias`. `how` is what showed that it is over, for the log. */
function noteRefreshRecovered(alias: string, how: string): void {
  const previous = refreshFailures.get(alias);
  refreshFailures.delete(alias);
  if (previous?.logged) console.log(`[dario] codex account ${alias}: token refresh recovered (${how})`);
}

/**
 * The backend accepted a request from `alias` sent with credentials of
 * `sent.expiresAt` / `sent.grantedAt` at `sent.at` (ms epoch). A remembered
 * failure is over when those credentials are newer than the ones it failed on,
 * or are those very credentials sent strictly after the failure: the backend
 * takes them.
 */
export function noteCodexSeatServed(alias: string, sent: { expiresAt: number; grantedAt?: number; at: number }): void {
  const remembered = refreshFailures.get(alias);
  if (!remembered) return;
  // Newer credentials than the failed ones end it whenever they were sent. The
  // failed credentials themselves only when sent after the failure: a send in
  // the same millisecond may have gone out before it. An older login, still in
  // flight from before a new sign-in, says nothing about the new one.
  if (credentialsAreNewer(sent, remembered) || (sent.at > remembered.at && !credentialsAreNewer(remembered, sent))) {
    noteRefreshRecovered(alias, 'the backend accepted a request');
  }
}

/**
 * In-process refresh serialization.
 *
 * dario#1010's open question is answered: test/manual/codex-refresh-race.mjs
 * was run twice against a live ChatGPT Plus account and came back TOLERANT both
 * times — two concurrent refreshes of the same refresh_token BOTH succeed, and
 * each returns a different new refresh_token. OpenAI does not invalidate the
 * previous one. So Codex needs none of the Claude engine's pool/lock/lease
 * machinery (#993/#1008): no Durable Object, no Redis, nothing cross-process.
 *
 * What's left is purely an efficiency concern — N concurrent requests arriving
 * on an expiring token shouldn't fire N identical refresh calls. One in-memory
 * promise per alias collapses them. If a second dario process refreshes the same
 * account at the same time, both simply succeed, and the other process's token
 * stays valid until its own expiry. commitCodexRefresh keeps the later expiry
 * on disk, holding the seat file's lock, so processes sharing a directory
 * weigh their results against each other's as one process does.
 */
const inflightRefresh = new Map<string, Promise<CodexRefreshCommit>>();

/**
 * Return credentials guaranteed fresh enough to send upstream, refreshing (once,
 * per alias, per process) when within the expiry buffer.
 *
 * Throws {@link CodexCredentialsUnavailableError} when the refresh failed —
 * including when it failed RECENTLY and this call therefore made no upstream
 * attempt at all. Callers must treat the throw as "the codex route is not
 * available for this request" and say so naming the codex account; swallowing
 * it is what turned a dead token into a per-request token-endpoint storm with
 * a misleading "run `dario login`" answer to the client.
 */
export async function getFreshCodexAccount(creds: CodexAccountCredentials): Promise<CodexAccountCredentials> {
  // Newer credentials than the ones the refresh failed on: an operator signed
  // the seat in again from another process, or another process refreshed it.
  const stale = refreshFailures.get(creds.alias);
  if (stale && storedSince(creds, stale)) noteRefreshRecovered(creds.alias, 'newer credentials are stored for it');
  if (codexAccountNeedsRefresh(creds)) return (await refreshNow(creds)).credentials;
  // A token that is not near its expiry is no sign that a remembered failure is
  // over: the backend may have rejected this very token. The failure stays, so
  // the forced refresh after the backend's next 401 waits out
  // REFRESH_FAILURE_TTL_MS like any other instead of asking on every request.
  return creds;
}

/**
 * Refresh REGARDLESS of the clock, for the one caller that knows better than
 * the clock does: the backend answered 401 on a token dario still believes in
 * (dario#1338 shape, 2026-09-17 — a stored token valid for another day, every
 * request on the seat rejected for six hours because nothing ever asked for a
 * new one). Same single-flight and same failure cool-down as the clock path:
 * a dead refresh token must not become a token-endpoint storm, one per request.
 */
export async function forceRefreshCodexAccount(creds: CodexAccountCredentials): Promise<CodexAccountCredentials> {
  return (await refreshNow(creds)).credentials;
}

export async function loadCodexRouteLogin(
  expected: CodexAccountCredentials,
  force = false,
): Promise<CodexAccountCredentials | null> {
  const current = await loadCodexAccount(expected.alias);
  if (!current || !sameCodexLogin(expected, current)) return null;
  const state = codexSeatStatus(current.alias, Date.now(), current);
  if ((!force || current.accessToken !== expected.accessToken) && !codexAccountNeedsRefresh(current)) {
    // A failed refresh holds a seat with an unexpired token back for the retry
    // wait only. After it the token is sent again: the backend accepting it, or
    // the refresh its next 401 asks for, is what ends the failure.
    if (!state.lastRefreshError || state.refreshRetryInMs === 0) return current;
    throw new CodexCredentialsUnavailableError(current.alias, state.lastRefreshError);
  }
  const { credentials: fresh, committedFrom } = await refreshNow(current);
  const legacy = !codexHasGrantTime(current) && extractChatGPTSubject(current.idToken) === null;
  if (legacy ? !committedFrom || !sameCodexLogin(current, committedFrom) : !sameCodexLogin(current, fresh)) return null;
  const stored = await loadCodexAccount(expected.alias);
  if (!stored || !sameCodexLogin(fresh, stored) || codexAccountNeedsRefresh(stored)) return null;
  if (legacy && (stored.accessToken !== fresh.accessToken || stored.refreshToken !== fresh.refreshToken)) return null;
  return stored;
}

/** The refresh itself: one in flight per alias, and a remembered failure short-circuits. */
async function refreshNow(creds: CodexAccountCredentials): Promise<CodexRefreshCommit> {
  const existing = inflightRefresh.get(creds.alias);
  if (existing) return existing;
  const remembered = refreshFailures.get(creds.alias);
  if (remembered && Date.now() < remembered.retryAt) {
    throw new CodexCredentialsUnavailableError(creds.alias, remembered);
  }
  const p = refreshCodexAccountWithCommit(creds)
    .then((fresh) => {
      noteRefreshRecovered(creds.alias, 'a refresh succeeded');
      return fresh;
    })
    .catch((err: unknown) => {
      // Nothing failed upstream, so nothing is remembered against the alias: a
      // later login under it starts clean.
      if (err instanceof CodexSeatRemovedError) {
        throw new CodexCredentialsUnavailableError(creds.alias, { at: Date.now(), status: 0, message: err.message });
      }
      throw new CodexCredentialsUnavailableError(creds.alias, noteRefreshFailure(creds, err));
    })
    .finally(() => {
      inflightRefresh.delete(creds.alias);
    });
  inflightRefresh.set(creds.alias, p);
  return p;
}

/**
 * Pick the account to serve a request. Single account is the expected case (one
 * ChatGPT subscription); with several, `DARIO_CODEX_ACCOUNT` names one and
 * otherwise the first alphabetically wins. No rotation/least-recently-used
 * balancing — a subscription is per-seat, so spreading load across seats is the
 * user's decision to make explicitly, not something to do implicitly.
 */
/**
 * Per-seat cool-downs and conversation stickiness for the ChatGPT pool
 * (dario#1244 follow-up).
 *
 * Until now selectCodexAccount returned `sort()[0]` — the alphabetically FIRST
 * account, every time. `dario add altman` will happily store a dozen seats and
 * dario would use exactly one of them. That is why the account-wide 429 on
 * 2026-09-07 took the whole GPT lane down: a second seat sat there, healthy and
 * unreachable, while every request failed over to Claude.
 *
 * Reuses ProviderCooldowns keyed by ALIAS rather than by provider name. It is
 * already the right shape — arbitrary string key, injectable clock, entries
 * dropped on read — so the pool needs no second cool-down implementation.
 *
 * ROTATION IS PER-CONVERSATION, NOT PER-REQUEST, and that is the whole design.
 * The Codex prompt cache is scoped to the serving account: a conversation that
 * builds a prefix on seat A reads nothing from it on seat B, and measured cache
 * share on this lane is 59% in production against a 73% controlled ceiling.
 * Rotating per request would trade a rate-limit problem for a cache problem and
 * come out behind. So a conversation binds to a seat and stays there until that
 * seat actually declines.
 *
 * NEW conversations are placed by the Claude pool's strategy and floor over
 * each seat's utilisation (codex-usage.ts); an unread seat counts as full
 * headroom so a new seat gets used. Cooling still overrides any reading.
 */
interface CodexRouting {
  strategy: PoolStrategy;
  floor: number;
  overrides?: Partial<PoolHeadroomFloors>;
  /** A seat at or under its floor is held as if cooling until a fresh reading shows it above the floor or its window resets (DARIO_POOL_HEADROOM_FLOOR_MODE=hard). */
  hardFloor?: boolean;
}

let codexRouting: CodexRouting | null = null;

/** The proxy sets this from the same resolved values the Claude pool runs with. */
export function setCodexRouting(routing: CodexRouting): void {
  codexRouting = routing;
}

function currentCodexRouting(): CodexRouting {
  return codexRouting ?? { strategy: resolvePoolStrategy(), floor: DEFAULT_POOL_HEADROOM_FLOOR };
}

/** Seat order for new conversations and failover: above-floor seats in strategy order, then the rest by headroom. */
export function orderCodexSeats<T extends { alias: string; idToken?: string; grantedAt?: number }>(
  seats: readonly T[],
  now: number = Date.now(),
  routing: CodexRouting = currentCodexRouting(),
): T[] {
  const byAlias = (a: T, b: T): number => a.alias.localeCompare(b.alias);
  // Each seat's headroom is its own login's reading: a read made with a login since replaced is not it.
  const grants = new Map(seats.map((s) => [s, codexGrantKey(s)] as const));
  const head = (s: T): number => codexHeadroom(s.alias, now, grants.get(s)) ?? 1;
  const byHeadroom = (a: T, b: T): number => head(b) - head(a) || byAlias(a, b);
  const alpha = [...seats].sort(byAlias);
  const over: T[] = [];
  const under: T[] = [];
  for (const seat of alpha) {
    const group = codexAboveHeadroomFloor(seat.alias, now, routing.floor, routing.overrides, grants.get(seat)) ? over : under;
    group.push(seat);
  }
  under.sort(byHeadroom);
  if (routing.strategy === 'fill-first') return [...over, ...under];
  if (routing.strategy === 'expiring-first') {
    const soon = (s: T): number => codexLongWindowResetAt(s.alias, now, grants.get(s)) ?? Number.POSITIVE_INFINITY;
    return [...over.sort((a, b) => soon(a) - soon(b) || byAlias(a, b)), ...under];
  }
  return [...over.sort(byHeadroom), ...under];
}
/**
 * Whether load may move a request off the seat the strategy picked. Not under
 * fill-first or expiring-first: each names the one seat to spend before the
 * others, and sharing requests out by load would spend the others with it.
 */
function codexStrategySharesLoad(): boolean {
  const { strategy } = currentCodexRouting();
  return strategy !== 'fill-first' && strategy !== 'expiring-first';
}
let codexCooldowns = new ProviderCooldowns();

/**
 * With a hard floor, how long a seat at or under its floor is held as if it were cooling: until the windows
 * holding it reset, on the usage of the login last read for it. 0 otherwise.
 */
function codexFloorHold(alias: string, now: number = Date.now()): number {
  const routing = currentCodexRouting();
  if (!routing.hardFloor) return 0;
  return codexFloorHoldMs(alias, now, routing.floor, routing.overrides ?? {}, loadedGrants.get(alias), DEFAULT_COOLDOWN_MS);
}

/** Whether a pick skips the seat: inside a cool-down after a decline, or held at a hard floor. */
function codexSeatCooled(alias: string): boolean {
  return codexCooldowns.isCooled(alias) || codexFloorHold(alias) > 0;
}

/** Ms until the seat is askable again: its cool-down or its hold at a hard floor, whichever ends later. */
function codexSeatWaitMs(alias: string): number {
  return Math.max(codexCooldowns.remainingMs(alias), codexFloorHold(alias));
}

/**
 * Whether a hard floor holds the seat now. A pinned or sole seat that is cooling is still asked, to learn
 * when it is back; one held at the floor is not, since its reading already says.
 */
export function codexSeatHeldAtFloor(alias: string): boolean {
  return codexFloorHold(alias) > 0;
}

/** Requests being forwarded to each seat right now. */
const codexInFlight = new Map<string, number>();
/**
 * alias -> hold -> when it lapses. A hold is one request's: placed when the
 * request is given the seat, dropped when it forwards or ends. It exists
 * because a burst picks its seats before any of its requests reaches a
 * forwarder, so in-flight counts alone would send the whole burst to one seat.
 */
const codexHolds = new Map<string, Map<symbol, number>>();
/** A hold nobody dropped lapses after this long, so a lost one cannot keep a seat looking busy. */
const CODEX_HOLD_MS = 15_000;

function liveCodexHolds(alias: string, now: number): number {
  const holds = codexHolds.get(alias);
  if (!holds) return 0;
  for (const [hold, lapsesAt] of holds) if (lapsesAt <= now) holds.delete(hold);
  if (holds.size === 0) codexHolds.delete(alias);
  return holds.size;
}

/** Hold `alias` for one request. The returned function drops that hold and no other; a second call does nothing. */
function holdCodexSeat(alias: string, now: number = Date.now()): () => void {
  const hold = Symbol(alias);
  const holds = codexHolds.get(alias) ?? new Map<symbol, number>();
  holds.set(hold, now + CODEX_HOLD_MS);
  codexHolds.set(alias, holds);
  return () => {
    const mine = codexHolds.get(alias);
    if (mine?.delete(hold) && mine.size === 0) codexHolds.delete(alias);
  };
}

/** A forward to `alias` has started. */
export function codexInFlightStart(alias: string): void {
  codexInFlight.set(alias, (codexInFlight.get(alias) ?? 0) + 1);
}

/** A forward to `alias` has ended, however it ended. */
export function codexInFlightEnd(alias: string): void {
  const left = (codexInFlight.get(alias) ?? 0) - 1;
  if (left > 0) codexInFlight.set(alias, left); else codexInFlight.delete(alias);
}

/** How busy a seat is: requests being forwarded to it, plus requests holding it that have not forwarded yet. */
export function codexSeatLoad(alias: string, now: number = Date.now()): number {
  return (codexInFlight.get(alias) ?? 0) + liveCodexHolds(alias, now);
}

/** Whether a seat is above the headroom floor the strategy order is built with. */
function codexSeatAboveFloor(seat: CodexAccountCredentials, now: number): boolean {
  const routing = currentCodexRouting();
  return codexAboveHeadroomFloor(seat.alias, now, routing.floor, routing.overrides, codexGrantKey(seat));
}

/**
 * The seat a named key prefers (`dario keys create --seat`), while it is stored, not cooling and above
 * the headroom floor. Null otherwise, and the request is then placed like any other. A preference, not a
 * pin: the route still passes over the seat when its sign-in does not work.
 */
export function codexKeySeat(seats: readonly CodexAccountCredentials[], alias: string | undefined): CodexAccountCredentials | null {
  const seat = alias ? seats.find((s) => s.alias === alias) : undefined;
  return seat && !codexSeatCooled(seat.alias) && codexSeatAboveFloor(seat, Date.now()) ? seat : null;
}

/**
 * Rank eligible stand-ins in strategy order. A temporary seat still has to
 * be less busy after the new turn's pending assignment is counted.
 */
function leastBusyCodexSeat(
  first: CodexAccountCredentials,
  others: readonly CodexAccountCredentials[],
  standsIn: (seat: CodexAccountCredentials) => boolean,
  now: number,
  overflow: boolean,
): CodexAccountCredentials {
  if (!codexSeatAboveFloor(first, now)) return first;
  let best = first;
  let bestLoad = codexSeatLoad(first.alias, now);
  for (const seat of others) {
    if (seat.alias === first.alias || !codexSeatAboveFloor(seat, now)) continue;
    const load = codexSeatLoad(seat.alias, now) + (overflow ? 1 : 0);
    if (load < bestLoad && standsIn(seat)) {
      best = seat;
      bestLoad = load;
    }
  }
  return best;
}

export function codexOverflowThreshold(value = process.env.DARIO_CODEX_MAX_INFLIGHT_PER_SEAT): number {
  if (value === undefined) return 4;
  const trimmed = value.trim();
  const threshold = Number(trimmed);
  if (/^\d+$/.test(trimmed) && Number.isSafeInteger(threshold)) return threshold;
  console.error('[dario] invalid DARIO_CODEX_MAX_INFLIGHT_PER_SEAT (use a whole number of zero or more); using 4');
  return 4;
}

interface CodexStickyBinding {
  alias: string;
  revision: symbol;
  shared: boolean;
}

const codexSticky = new Map<string, CodexStickyBinding>();
const CODEX_STICKY_MAX = 500;

/** Record that `alias` declined, for as long as the upstream asked. */
export function noteCodexDecline(alias: string, retryAfterMs?: number | null): number {
  return codexCooldowns.note(alias, retryAfterMs);
}

function usableCodexRetrySeat(seat: CodexAccountCredentials | null): seat is CodexAccountCredentials {
  return seat !== null
    && typeof seat.accessToken === 'string' && seat.accessToken.length > 0
    && typeof seat.refreshToken === 'string' && seat.refreshToken.length > 0
    && Number.isFinite(seat.expiresAt);
}

export async function validateCodexRetrySeat(selected: CodexAccountCredentials): Promise<CodexAccountCredentials | null> {
  if (await isCodexSeatPaused(selected.alias)) return null;
  const current = await loadCodexAccount(selected.alias);
  if (!usableCodexRetrySeat(current) || !sameCodexLogin(selected, current)) return null;
  const state = codexSeatStatus(current.alias, Date.now(), current);
  if (state.cooldownRemainingMs > 0) return null;
  if (!codexAccountNeedsRefresh(current)) return state.lastRefreshError ? null : current;
  if (state.refreshRetryInMs > 0) return null;

  const result = await refreshNow(current).catch(() => null);
  if (!result) return null;
  const { credentials: fresh, committedFrom } = result;
  const legacy = !codexHasGrantTime(current) && extractChatGPTSubject(current.idToken) === null;
  if (legacy ? !committedFrom || !sameCodexLogin(current, committedFrom) : !sameCodexLogin(current, fresh)) return null;
  const stored = await loadCodexAccount(selected.alias);
  if (!usableCodexRetrySeat(stored) || !sameCodexLogin(fresh, stored) || codexAccountNeedsRefresh(stored)) return null;
  if (legacy && (stored.accessToken !== fresh.accessToken || stored.refreshToken !== fresh.refreshToken)) return null;
  return codexSeatStatus(stored.alias, Date.now(), stored).status === 'ok' ? stored : null;
}

/** A seat that just served is not rate-limited — clear it. */
export function clearCodexDecline(alias: string): void {
  codexCooldowns.clear(alias);
}

/** Ms until `alias` is askable again; 0 when it is askable now. */
export function codexCooldownRemainingMs(alias: string): number {
  return codexSeatWaitMs(alias);
}

/** Test seam — forget every cool-down and binding. */
export function _resetCodexPoolForTest(): void {
  codexSticky.clear();
  codexInFlight.clear();
  codexHolds.clear();
  // A fresh instance rather than clearing per alias: the previous version
  // emptied the sticky map first and then iterated it, so it cleared nothing
  // and cool-downs leaked between test cases.
  codexCooldowns = new ProviderCooldowns();
}

/** The alias currently bound to a conversation, or null. */
export function codexStickyAliasFor(key: string | null | undefined): string | null {
  return key ? codexSticky.get(key)?.alias ?? null : null;
}

function bindCodexSticky(key: string, alias: string, shared = true): symbol {
  if (codexSticky.size >= CODEX_STICKY_MAX && !codexSticky.has(key)) {
    // Oldest-first eviction: Map preserves insertion order, so the first key is
    // the least recently bound. Losing a binding costs one cache miss, never
    // correctness, so a cheap sweep beats an LRU.
    const oldest = codexSticky.keys().next().value;
    if (oldest !== undefined) codexSticky.delete(oldest);
  }
  const revision = Symbol(key);
  codexSticky.set(key, { alias, revision, shared });
  return revision;
}

/**
 * Move a conversation onto `alias`, the codex mirror of pool.rebindSticky.
 *
 * Selection binds a conversation to the seat it picked; mid-request failover
 * then moves it, and without this the binding still names the seat that just
 * declined — the next turn would read a stale binding, find it cooling, and
 * re-pick from scratch. A null key is accepted so the caller does not have to
 * guard: a request with no hashable first user message has no conversation to
 * bind.
 */
export function rebindCodexSticky(key: string | null | undefined, alias: string): void {
  if (!key) return;
  bindCodexSticky(key, alias);
}

export function rebindCodexStickyIfUnchanged(key: string | null, revision: symbol | null, alias: string): void {
  if (key && revision !== null && codexSticky.get(key)?.revision === revision) bindCodexSticky(key, alias);
}

export function commitCodexRoute(
  key: string | null,
  before: string | null,
  alias: string,
  fromOrder: boolean,
): Pick<CodexPick, 'binding' | 'stickyRevision'> {
  const unbound = { binding: null, stickyRevision: null };
  if (!key) return unbound;
  const current = codexSticky.get(key);
  if (current?.alias === alias) {
    current.shared = true;
    return { binding: null, stickyRevision: current.revision };
  }
  if (!fromOrder || (current?.alias ?? null) !== before) return unbound;
  const binding = bindCodexSticky(key, alias, false);
  return { binding, stickyRevision: binding };
}

/**
 * Choose a ChatGPT seat for this request.
 *
 * Order, most specific first:
 *   1. an explicitly named alias (`x-dario-account`, DARIO_CODEX_ACCOUNT) — a
 *      pin is an instruction, so it is honoured even while cooling; the caller
 *      asked for that seat and gets its answer, 429 included. A pin on a paused
 *      seat is passed over, like one on a seat that is not stored.
 *   2. the seat this conversation is already bound to, unless it is cooling.
 *   3. the first seat that is not cooling, in orderCodexSeats' order (the pool
 *      strategy over each seat's utilisation; alphabetical when there are no
 *      readings, so a fresh process is deterministic).
 *   4. null when every seat is cooling. The caller answers from that rather
 *      than spending a request that can only 429 again.
 */
export async function selectCodexAccount(
  preferredAlias?: string,
  opts?: { stickyKey?: string | null },
): Promise<CodexAccountCredentials | null> {
  return (await pickCodexAccount(preferredAlias, opts))?.account ?? null;
}

/** selectCodexAccount's seat, and whether it came from step 3: a new conversation placed by the order. */
export interface CodexPick {
  account: CodexAccountCredentials;
  fromOrder: boolean;
  /** The mark of the binding this pick made for its conversation; null when it made none. */
  binding: symbol | null;
  stickyRevision: symbol | null;
}

/** selectCodexAccount, also saying which step gave the seat. */
export async function pickCodexAccount(
  preferredAlias?: string,
  opts?: { stickyKey?: string | null },
): Promise<CodexPick | null> {
  const alias = preferredAlias || process.env.DARIO_CODEX_ACCOUNT;
  if (alias) {
    const one = (await pausedCodexSeats()).has(alias) ? null : await loadCodexAccount(alias);
    if (one && !codexSeatHeldAtFloor(alias)) return { account: one, fromOrder: false, binding: null, stickyRevision: null };
  }
  const all = await loadActiveCodexAccounts();
  if (all.length === 0) return null;
  const byAlias = [...all].sort((a, b) => a.alias.localeCompare(b.alias));

  const key = opts?.stickyKey ?? null;
  if (key) {
    const bound = codexSticky.get(key);
    if (bound && !codexSeatCooled(bound.alias)) {
      const hit = byAlias.find((c) => c.alias === bound.alias);
      // A second request now relies on the binding, so it stays where it is.
      bound.shared = true;
      // A binding to a seat that has since been removed or paused falls through
      // to a fresh pick rather than failing the request.
      if (hit) return { account: hit, fromOrder: false, binding: null, stickyRevision: bound.revision };
      codexSticky.delete(key);
    }
  }

  const free = newConversationCodexSeat(byAlias);
  if (!free) return null;
  const binding = key ? bindCodexSticky(key, free.alias, false) : null;
  return { account: free, fromOrder: true, binding, stickyRevision: binding };
}

/** Step 3 of selectCodexAccount: the first seat in orderCodexSeats' order that is not cooling. */
function newConversationCodexSeat<T extends { alias: string; idToken?: string; grantedAt?: number }>(seats: readonly T[], now: number = Date.now()): T | null {
  return orderCodexSeats(seats, now).find((c) => !codexSeatCooled(c.alias)) ?? null;
}

/**
 * The seat a new conversation with no pin would be given now, without giving
 * it: selectCodexAccount's steps 1 and 3 (the DARIO_CODEX_ACCOUNT pin when it
 * names one of `seats`, else the first seat in the strategy's order that is
 * not cooling), with no binding made and no hold placed. Null when every seat
 * is cooling or `seats` is empty. It picks from the seats the caller already
 * loaded, so a listing and its lead come from one read of the store. A named
 * key's pin and a conversation's binding belong to a request, so they are not
 * here; nor is the load sharing a request's claim may apply under the
 * headroom strategies. For GET /usage.
 */
export function previewCodexSeat<T extends { alias: string; idToken?: string; grantedAt?: number }>(
  seats: readonly T[],
  now: number = Date.now(),
): string | null {
  const pinned = process.env.DARIO_CODEX_ACCOUNT;
  // A pin held at a hard floor is passed over, as a pick passes over it.
  if (pinned && seats.some((c) => c.alias === pinned) && !codexSeatHeldAtFloor(pinned)) return pinned;
  return newConversationCodexSeat(seats, now)?.alias ?? null;
}

/** A seat held for one request that is about to forward. */
export interface CodexSeatClaim {
  /** The seat the request has now. */
  account: CodexAccountCredentials;
  /** This request may use another seat while leaving its conversation bound to the routed seat. */
  readonly temporary: boolean;
  /** Drop this request's hold. Safe to call more than once. */
  release(): void;
  /**
   * Confirm the seat load chose and bind a new conversation to it. A temporary
   * seat never changes the binding. `loaded` is the credentials as they were
   * loaded for the forward. False, with nothing changed, when the seat has
   * stopped qualifying while credentials loaded. The caller then goes back to
   * the routed seat. True, with nothing to do, when it already has that seat.
   */
  settle(loaded?: CodexAccountCredentials): boolean;
  settledRevision: symbol | null;
  /**
   * Give a seat load chose back for the seat the request was routed on, moving
   * the hold with it. The request then forwards to the seat it would have had
   * if load had not been read. Does nothing when it already has that seat.
   */
  backToRouted(): void;
}

/**
 * Hold a seat for a request that is routed to the subscription and about to
 * forward. The seat is `routed` unless a stand-in qualifies under the rule
 * for a new conversation or the threshold for a conversation already bound.
 *
 * A caller whose seat came from a pin passes no `standsIn`. For a bound
 * stateless conversation, `overflowThreshold` enables a temporary seat at the
 * local threshold. A request with a new conversation (`stickyKey`) passes
 * the `binding` its pick made, and is given another seat only while that
 * binding is its alone. The binding itself moves
 * at `settle`, not here, so a request of the same conversation picked in
 * between is still given the routed seat and this one then stays there too.
 *
 * Either way the seat is held until `release`, so the next claim counts this
 * request as load before it reaches a forwarder.
 */
export async function claimCodexSeat(
  routed: CodexAccountCredentials,
  opts?: {
    stickyKey?: string | null;
    binding?: symbol | null;
    overflowThreshold?: number;
    standsIn?: (seat: CodexAccountCredentials) => boolean;
  },
): Promise<CodexSeatClaim> {
  const key = opts?.stickyKey ?? null;
  const ownsBinding = (): boolean => {
    if (key === null) return true;
    const bound = codexSticky.get(key);
    return bound !== undefined && !bound.shared && bound.revision === opts?.binding;
  };
  const threshold = opts?.overflowThreshold;
  const overflow = threshold !== undefined;
  const routedAccount = overflow ? codexAccountKey(routed) : null;
  const standsIn = (seat: CodexAccountCredentials): boolean =>
    (routedAccount === null || routedAccount !== codexAccountKey(seat)) && (opts?.standsIn?.(seat) ?? false);
  const canBorrow = (now: number): boolean => threshold !== undefined
    && threshold > 0 && key !== null && codexSticky.get(key)?.alias === routed.alias
    && codexSeatLoad(routed.alias, now) >= threshold;
  const canChoose = (now: number): boolean => {
    if (!opts?.standsIn || !codexStrategySharesLoad() || codexSeatCooled(routed.alias)) return false;
    return overflow ? canBorrow(now) : ownsBinding() && codexSeatLoad(routed.alias, now) > 0;
  };

  let chosen = routed;
  if (canChoose(Date.now())) {
    const all = await loadActiveCodexAccounts();
    const now = Date.now();
    if (canChoose(now)) {
      const askable = orderCodexSeats(all, now).filter((c) => !codexSeatCooled(c.alias));
      chosen = leastBusyCodexSeat(routed, askable, standsIn, now, overflow);
    }
  }
  let drop = holdCodexSeat(chosen.alias);
  const claim: CodexSeatClaim = {
    account: chosen,
    get temporary() { return overflow && claim.account.alias !== routed.alias; },
    settledRevision: null,
    release: () => drop(),
    settle: (loaded = claim.account) => {
      if (claim.account.alias === routed.alias) return true;
      const now = Date.now();
      // A reading taken while the seat's credentials were loading may have put it under the floor.
      if (codexSeatCooled(claim.account.alias) || !codexSeatAboveFloor(loaded, now)) return false;
      if (overflow) {
        // The hold may have lapsed while the credentials loaded. Placed again, it counts this turn once.
        drop();
        drop = holdCodexSeat(claim.account.alias, now);
        return canBorrow(now) && codexSeatAboveFloor(routed, now) && standsIn(loaded)
          && codexSeatLoad(loaded.alias, now) < codexSeatLoad(routed.alias, now);
      }
      if (!ownsBinding()) return false;
      if (key) claim.settledRevision = bindCodexSticky(key, claim.account.alias);
      return true;
    },
    backToRouted: () => {
      if (claim.account.alias === routed.alias) return;
      drop();
      drop = holdCodexSeat(routed.alias);
      claim.account = routed;
    },
  };
  return claim;
}

/**
 * The seat whose cool-down ends first, cooling or not; null with no account.
 *
 * For routing metadata only: which account's models a request may be for.
 * The seat returned may still be cooling, so it is not a seat that can take
 * a request; a caller that dispatches on it must first check the provider
 * (canAttempt) and defer or answer 429 when it is cooling.
 */
export async function soonestCodexSeat(): Promise<CodexAccountCredentials | null> {
  const all = await loadActiveCodexAccounts();
  if (all.length === 0) return null;
  return [...all].sort((a, b) =>
    codexSeatWaitMs(a.alias) - codexSeatWaitMs(b.alias) || a.alias.localeCompare(b.alias))[0];
}

/**
 * The next askable seat that this request has NOT already tried.
 *
 * Mid-flight failover: a seat that 429s during a request hands the SAME
 * request to a peer rather than failing it. Without this the pool only helps
 * the request AFTER the one that discovered the limit — the discovering
 * request still failed, every time a window rolled over.
 *
 * `tried` is per-request, so a seat already attempted here is never revisited
 * inside the same request even if its cool-down has not landed yet. That is
 * the codex mirror of the Claude pool's selectExcluding, and it is what makes
 * the loop terminate: every pass adds a seat, so it is bounded by pool size.
 *
 * Stickiness is deliberately NOT consulted. The bound seat is the one that
 * just declined; re-offering it would loop, and a conversation whose seat has
 * gone away is better served elsewhere than not at all.
 */
export async function selectCodexAccountExcluding(
  tried: ReadonlySet<string>,
): Promise<CodexAccountCredentials | null> {
  const all = await loadActiveCodexAccounts();
  if (all.length === 0) return null;
  return orderCodexSeats(all)
    .find((c) => !tried.has(c.alias) && !codexSeatCooled(c.alias)) ?? null;
}
/** Every seat is cooling — the fail-fast condition, for the caller's message. */
/**
 * Are ALL of these aliases cooling, right now?
 *
 * Synchronous on purpose. The provider-wide cool-down is written from this
 * answer, and an `await` between deciding and writing is a window another
 * in-flight request can use: the last-limited-seat request observes every seat
 * cooling, a peer then succeeds on a just-recovered seat and calls
 * clearCodexDecline, and the delayed continuation re-cools the whole provider
 * against a pool that is healthy again. canAttempt('codex') then short-circuits
 * and the healthy seat is skipped until the stale window expires — the exact
 * single-seat outage this pool exists to prevent, reintroduced by the
 * bookkeeping meant to prevent it.
 *
 * Re-checking inside the continuation narrows that window; it does not close
 * it, because the re-check is itself another await. Taking the alias list first
 * and then deciding-and-writing with no suspension point between them closes it
 * outright: JS runs that callback as one unit, so nothing can interleave.
 *
 * The alias list may be a tick stale, which is harmless — a seat added in that
 * window is not cooling, so "all cooled" is false on the next decline anyway.
 */
export function allAliasesCooled(aliases: readonly string[]): boolean {
  // Declines only. A seat held at a hard floor does not count: the provider cool-down this decides is cleared
  // by a seat serving, not by a reset or a reading, so a hold here would keep a seat back after its floor lifts.
  return aliases.length > 0 && aliases.every((a) => codexCooldowns.isCooled(a));
}

export async function allCodexAccountsCooled(): Promise<boolean> {
  return allAliasesCooled(await listActiveCodexAliases());
}

/** Longest remaining cool-down across every seat, for a `retry-after`. */
export async function codexPoolRetryAfterMs(): Promise<number> {
  const aliases = await listActiveCodexAliases();
  return aliases.reduce((max, a) => Math.max(max, codexSeatWaitMs(a)), 0);
}

/**
 * Parse whatever the user pastes back after authorizing.
 *
 * Three accepted shapes, because all three are what people actually have on
 * their clipboard:
 *
 *   1. the FULL redirect URL out of the browser address bar —
 *      `http://localhost:1455/auth/callback?code=…&state=…`. This is the
 *      common one: the manual-paste flow starts no listener on 1455, so the
 *      browser lands on a connection error and the address bar is the only
 *      place the code is visible. The first live login failed exactly here.
 *   2. `code#state`, the fragment-joined form the Claude flow's success page
 *      renders (parseManualPaste in oauth.ts).
 *   3. a bare code.
 *
 * Codex-local rather than shared with oauth.ts: the Claude flow has no
 * redirect-URL shape to parse, and its parser is on the login path for every
 * user of the Claude engine.
 */
export function parseCodexManualPaste(input: string): { code: string; state: string | null } {
  const trimmed = input.trim();
  if (!trimmed) return { code: '', state: null };
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      return {
        code: url.searchParams.get('code') ?? '',
        state: url.searchParams.get('state'),
      };
    } catch {
      return { code: '', state: null };
    }
  }
  const hashIdx = trimmed.indexOf('#');
  if (hashIdx === -1) return { code: trimmed, state: null };
  return {
    code: trimmed.slice(0, hashIdx).trim(),
    state: trimmed.slice(hashIdx + 1).trim(),
  };
}
