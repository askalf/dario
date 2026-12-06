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
import { readFile, mkdir, readdir, unlink } from 'node:fs/promises';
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
import { ProviderCooldowns } from './provider-cooldown.js';
import { codexHeadroom, codexLongWindowResetAt } from './codex-usage.js';
import { codexGrantKey } from './codex-identity.js';
import { DEFAULT_POOL_HEADROOM_FLOOR, resolvePoolStrategy, type PoolStrategy } from './pool.js';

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

export async function listCodexAccountAliases(): Promise<string[]> {
  try {
    await ensureDir();
    const entries = await readdir(CODEX_ACCOUNTS_DIR);
    return entries.filter(f => f.endsWith('.json')).map(f => f.replace('.json', ''));
  } catch {
    return [];
  }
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
 * `codex remove` has to take effect immediately.
 */
const CODEX_PRESENCE_NEGATIVE_TTL_MS = 30_000;
let codexAbsentUntil = 0;

export async function hasAnyCodexAccount(nowMs: number = Date.now()): Promise<boolean> {
  if (nowMs < codexAbsentUntil) return false;
  const present = (await listCodexAccountAliases()).length > 0;
  codexAbsentUntil = present ? 0 : nowMs + CODEX_PRESENCE_NEGATIVE_TTL_MS;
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

export async function loadCodexAccount(alias: string): Promise<CodexAccountCredentials | null> {
  const path = safeAliasPath(alias);
  if (!path) return null;
  try {
    const raw = await readFile(path, 'utf-8');
    return JSON.parse(raw) as CodexAccountCredentials;
  } catch {
    return null;
  }
}

export async function loadAllCodexAccounts(): Promise<CodexAccountCredentials[]> {
  const aliases = await listCodexAccountAliases();
  const loaded = await Promise.all(aliases.map(a => loadCodexAccount(a)));
  return loaded.filter((a): a is CodexAccountCredentials => a !== null);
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

async function writeCodexFile(path: string, creds: CodexAccountCredentials): Promise<void> {
  await ensureDir();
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
  return serializeCodexWrite(alias, async () => {
    try {
      await unlink(path);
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
  return serializeCodexWrite(creds.alias, async () => {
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
  return serializeCodexWrite(alias, async () => {
    const current = await loadCodexAccount(alias);
    if (!current || grantedAfter(current, removedAt)) return false;
    try {
      await unlink(path);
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

export async function completeAddCodexAccount(
  alias: string,
  code: string,
  codeVerifier: string,
): Promise<CodexAccountCredentials> {
  if (!safeAliasPath(alias)) {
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
  await saveCodexAccount(creds);
  // Freshly minted credentials — whatever the old ones failed with is history.
  refreshFailures.delete(alias);
  return creds;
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
 * write a newer login or remove the seat, or a peer's later refresh can land.
 * So the result is weighed against the file inside this process's write chain
 * for the alias: a file that changed to another login, or to a later expiry of this one, stands,
 * and a file that has gone is not brought back. A file that did not change takes
 * the result whatever its expiry: a forced refresh replaces a token the backend
 * refused, which may have looked good for longer than the new one.
 */
async function commitCodexRefresh(before: CodexAccountCredentials, updated: CodexAccountCredentials): Promise<CodexAccountCredentials> {
  const path = safeAliasPath(before.alias);
  if (!path) throw new Error(`invalid codex account alias: ${before.alias}`);
  return serializeCodexWrite(before.alias, async () => {
    const current = await loadCodexAccount(before.alias);
    if (!current) throw new CodexSeatRemovedError(before.alias);
    const changed = current.refreshToken !== before.refreshToken || current.accessToken !== before.accessToken;
    if (changed && (current.grantedAt !== before.grantedAt || credentialsAreNewer(current, updated))) return current;
    await writeCodexFile(path, updated);
    return updated;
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

/** Last remembered refresh failure for an alias, or null. Read-only view for
 *  the admin surface (`GET /codex`) — never triggers an upstream call.
 *
 *  Remembered means the proxy would still refuse to retry: the same
 *  `now < retryAt` test `refreshNow` applies. Past that instant the next
 *  request will try the token endpoint again, so the failure is no longer what
 *  the proxy will do with the seat and must not be reported as such (review on
 *  dario#1343: the old read returned the entry until something overwrote it,
 *  which could tell an operator to re-add a seat that was about to recover).
 *  The expired entry is dropped here so every reader agrees. */
export function getCodexRefreshFailure(alias: string, now: number = Date.now()): CodexRefreshFailure | null {
  const hit = refreshFailures.get(alias);
  if (!hit) return null;
  if (now >= hit.retryAt) {
    refreshFailures.delete(alias);
    return null;
  }
  return { at: hit.at, status: hit.status, message: hit.message };
}

export type CodexSeatStatus = 'ok' | 'cooling' | 'refresh-failed';

export interface CodexSeatState {
  /** What the proxy will do with this seat right now. */
  status: CodexSeatStatus;
  /** ms until a declined seat is offered again; 0 when it is not cooling. */
  cooldownRemainingMs: number;
  /** The last token-endpoint rejection still remembered (about a minute), or null. */
  lastRefreshError: CodexRefreshFailure | null;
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
 */
export function codexSeatStatus(alias: string, now: number = Date.now()): CodexSeatState {
  const lastRefreshError = getCodexRefreshFailure(alias, now);
  const cooldownRemainingMs = codexCooldownRemainingMs(alias);
  const status: CodexSeatStatus = lastRefreshError ? 'refresh-failed' : cooldownRemainingMs > 0 ? 'cooling' : 'ok';
  return { status, cooldownRemainingMs, lastRefreshError };
}

/** Test seam — forget every remembered failure. */
export function _resetCodexRefreshFailuresForTest(): void {
  refreshFailures.clear();
}

function noteRefreshFailure(alias: string, err: unknown): CodexRefreshFailureEntry {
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
    logged: previous?.logged ?? false,
  };
  if (!entry.logged) {
    // ONE line per outage. The body snippet is the upstream's own error text
    // (`invalid_grant`, an HTML 502 page, a timeout message) — the tokens
    // themselves are never logged.
    console.error(
      `[dario] codex account ${alias}: token refresh failed (${status || 'no response'}): ${entry.message} — ` +
      `not retrying for ${Math.round(REFRESH_FAILURE_TTL_MS / 1000)}s. Re-add with \`dario codex add ${alias}\` if this persists.`,
    );
    entry.logged = true;
  }
  refreshFailures.set(alias, entry);
  return entry;
}

function noteRefreshRecovered(alias: string): void {
  const previous = refreshFailures.get(alias);
  refreshFailures.delete(alias);
  if (previous?.logged) console.log(`[dario] codex account ${alias}: token refresh recovered`);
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
 * stays valid until its own expiry. Within one process commitCodexRefresh keeps
 * the later expiry on disk. Two processes sharing a directory have no write chain
 * in common, so there the last writer wins, which costs nothing for that reason.
 */
const inflightRefresh = new Map<string, Promise<CodexAccountCredentials>>();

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
  if (!codexAccountNeedsRefresh(creds)) {
    // Credentials on disk are fresh again — an operator re-added the account,
    // or another process refreshed it. Nothing to cool down anymore.
    noteRefreshRecovered(creds.alias);
    return creds;
  }
  return refreshNow(creds);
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
  return refreshNow(creds);
}

/** The refresh itself: one in flight per alias, and a remembered failure short-circuits. */
async function refreshNow(creds: CodexAccountCredentials): Promise<CodexAccountCredentials> {
  const existing = inflightRefresh.get(creds.alias);
  if (existing) return existing;
  const remembered = refreshFailures.get(creds.alias);
  if (remembered && Date.now() < remembered.retryAt) {
    throw new CodexCredentialsUnavailableError(creds.alias, remembered);
  }
  const p = refreshCodexAccount(creds)
    .then((fresh) => {
      noteRefreshRecovered(creds.alias);
      return fresh;
    })
    .catch((err: unknown) => {
      // Nothing failed upstream, so nothing is remembered against the alias: a
      // later login under it starts clean.
      if (err instanceof CodexSeatRemovedError) {
        throw new CodexCredentialsUnavailableError(creds.alias, { at: Date.now(), status: 0, message: err.message });
      }
      throw new CodexCredentialsUnavailableError(creds.alias, noteRefreshFailure(creds.alias, err));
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
let codexRouting: { strategy: PoolStrategy; floor: number } | null = null;

/** The proxy sets this from the same resolved values the Claude pool runs with. */
export function setCodexRouting(routing: { strategy: PoolStrategy; floor: number }): void {
  codexRouting = routing;
}

function currentCodexRouting(): { strategy: PoolStrategy; floor: number } {
  return codexRouting ?? { strategy: resolvePoolStrategy(), floor: DEFAULT_POOL_HEADROOM_FLOOR };
}

/** Seat order for new conversations and failover: above-floor seats in strategy order, then the rest by headroom. */
export function orderCodexSeats<T extends { alias: string; idToken?: string; grantedAt?: number }>(
  seats: readonly T[],
  now: number = Date.now(),
  routing: { strategy: PoolStrategy; floor: number } = currentCodexRouting(),
): T[] {
  const byAlias = (a: T, b: T): number => a.alias.localeCompare(b.alias);
  // Each seat's headroom is its own login's reading: a read made with a login since replaced is not it.
  const grants = new Map(seats.map((s) => [s, codexGrantKey(s)] as const));
  const head = (s: T): number => codexHeadroom(s.alias, now, grants.get(s)) ?? 1;
  const byHeadroom = (a: T, b: T): number => head(b) - head(a) || byAlias(a, b);
  const alpha = [...seats].sort(byAlias);
  const over = alpha.filter((s) => head(s) > routing.floor);
  const under = alpha.filter((s) => head(s) <= routing.floor).sort(byHeadroom);
  if (routing.strategy === 'fill-first') return [...over, ...under];
  if (routing.strategy === 'expiring-first') {
    const soon = (s: T): number => codexLongWindowResetAt(s.alias, now, grants.get(s)) ?? Number.POSITIVE_INFINITY;
    return [...over.sort((a, b) => soon(a) - soon(b) || byAlias(a, b)), ...under];
  }
  return [...over.sort(byHeadroom), ...under];
}
let codexCooldowns = new ProviderCooldowns();

const codexInFlight = new Map<string, number>();
const codexHolds = new Map<string, Map<number, number>>();
let lastCodexHoldToken = 0;
const CODEX_HOLD_MS = 15_000;
const DEFAULT_CODEX_MAX_INFLIGHT_PER_SEAT = 4;

function codexMaxInFlightPerSeat(): number {
  const parsed = Number.parseInt(process.env['DARIO_CODEX_MAX_INFLIGHT_PER_SEAT'] ?? '', 10);
  return parsed > 0 ? parsed : DEFAULT_CODEX_MAX_INFLIGHT_PER_SEAT;
}

function liveCodexHoldCount(alias: string, now: number = Date.now()): number {
  const holds = codexHolds.get(alias);
  if (!holds) return 0;
  for (const [token, expiresAt] of holds) if (expiresAt <= now) holds.delete(token);
  if (holds.size === 0) codexHolds.delete(alias);
  return holds.size;
}

export interface CodexSeatClaim {
  readonly account: CodexAccountCredentials;
  readonly bindsSticky?: boolean;
  readonly stickyBefore?: string | null;
  release(): void;
}

export function claimCodexSeat(account: CodexAccountCredentials): CodexSeatClaim {
  const token = ++lastCodexHoldToken;
  const holds = codexHolds.get(account.alias) ?? new Map<number, number>();
  holds.set(token, Date.now() + CODEX_HOLD_MS);
  codexHolds.set(account.alias, holds);
  return {
    account,
    release: () => {
      const live = codexHolds.get(account.alias);
      if (!live) return;
      live.delete(token);
      if (live.size === 0) codexHolds.delete(account.alias);
    },
  };
}

function unheldCodexSeat(account: CodexAccountCredentials): CodexSeatClaim {
  return { account, release: () => {} };
}

export function codexInFlightStart(alias: string): void {
  codexInFlight.set(alias, (codexInFlight.get(alias) ?? 0) + 1);
}

export function codexInFlightEnd(alias: string): void {
  const next = (codexInFlight.get(alias) ?? 0) - 1;
  if (next > 0) codexInFlight.set(alias, next);
  else codexInFlight.delete(alias);
}

export function codexInFlightFor(alias: string): number {
  return (codexInFlight.get(alias) ?? 0) + liveCodexHoldCount(alias);
}

export type CodexModelFit = 'exact' | 'base' | 'none';

export interface CodexPickOptions {
  stickyKey?: string | null;
  modelFit?: (alias: string) => CodexModelFit | undefined;
  byLoad?: boolean;
  exclude?: ReadonlySet<string>;
  deferBind?: boolean;
}

function credentialsKnownUnavailable(seat: CodexAccountCredentials): boolean {
  return codexAccountNeedsRefresh(seat) && getCodexRefreshFailure(seat.alias) !== null;
}

function askableCodexSeats(
  all: readonly CodexAccountCredentials[],
  exclude?: ReadonlySet<string>,
): CodexAccountCredentials[] {
  return orderCodexSeats(all).filter((c) =>
    !exclude?.has(c.alias) && !codexCooldowns.isCooled(c.alias) && !credentialsKnownUnavailable(c));
}

export async function askableCodexAliases(exclude?: ReadonlySet<string>): Promise<string[]> {
  return askableCodexSeats(await loadAllCodexAccounts(), exclude).map((c) => c.alias);
}

function seatsThatFitModel<T extends { alias: string }>(
  ordered: readonly T[],
  modelFit?: (alias: string) => CodexModelFit | undefined,
): T[] {
  if (!modelFit) return [...ordered];
  const fits = ordered.map((seat) => ({ seat, fit: modelFit(seat.alias) }));
  const best = fits.some((f) => f.fit === 'exact') ? 'exact' : fits.some((f) => f.fit === 'base') ? 'base' : null;
  if (!best) return [...ordered];
  return fits.filter((f) => f.fit === undefined || f.fit === best).map((f) => f.seat);
}

function roomiestCodexSeats<T extends { alias: string; idToken?: string; grantedAt?: number }>(eligible: readonly T[]): T[] {
  const now = Date.now();
  const { floor } = currentCodexRouting();
  // The seat's own login's reading, as orderCodexSeats reads it: one left by a login since replaced
  // under the alias says nothing about the login that holds the seat now.
  const aboveFloor = eligible.filter((seat) => (codexHeadroom(seat.alias, now, codexGrantKey(seat)) ?? 1) > floor);
  return aboveFloor.length > 0 ? aboveFloor : eligible.slice(0, 1);
}

function leastBusyCodexSeat<T extends { alias: string }>(seats: readonly T[]): T | null {
  let best: T | null = null;
  let bestLoad = Number.POSITIVE_INFINITY;
  for (const seat of seats) {
    const load = codexInFlightFor(seat.alias);
    if (load < bestLoad) {
      best = seat;
      bestLoad = load;
    }
  }
  return best;
}

export interface CodexResponseOwner {
  alias: string;
  login: string | null;
}

const codexResponseOwners = new Map<string, CodexResponseOwner>();
const CODEX_RESPONSE_OWNERS_MAX = 2_000;

export function noteCodexResponseOwner(responseId: string, owner: CodexResponseOwner): void {
  if (codexResponseOwners.size >= CODEX_RESPONSE_OWNERS_MAX && !codexResponseOwners.has(responseId)) {
    const oldest = codexResponseOwners.keys().next().value;
    if (oldest !== undefined) codexResponseOwners.delete(oldest);
  }
  codexResponseOwners.set(responseId, owner);
}

export function codexResponseOwner(responseId: string): CodexResponseOwner | null {
  return codexResponseOwners.get(responseId) ?? null;
}

/** conversation sticky key -> alias. Bounded; swept when it exceeds the cap. */
const codexSticky = new Map<string, string>();
const CODEX_STICKY_MAX = 500;

/** Record that `alias` declined, for as long as the upstream asked. */
export function noteCodexDecline(alias: string, retryAfterMs?: number | null): number {
  return codexCooldowns.note(alias, retryAfterMs);
}

/** A seat that just served is not rate-limited — clear it. */
export function clearCodexDecline(alias: string): void {
  codexCooldowns.clear(alias);
}

/** Ms until `alias` is askable again; 0 when it is askable now. */
export function codexCooldownRemainingMs(alias: string): number {
  return codexCooldowns.remainingMs(alias);
}

/** Test seam — forget every cool-down and binding. */
export function _resetCodexPoolForTest(): void {
  codexSticky.clear();
  codexInFlight.clear();
  codexHolds.clear();
  codexResponseOwners.clear();
  // A fresh instance rather than clearing per alias: the previous version
  // emptied the sticky map first and then iterated it, so it cleared nothing
  // and cool-downs leaked between test cases.
  codexCooldowns = new ProviderCooldowns();
}

/** The alias currently bound to a conversation, or null. */
export function codexStickyAliasFor(key: string | null | undefined): string | null {
  return key ? codexSticky.get(key) ?? null : null;
}

function bindCodexSticky(key: string, alias: string): void {
  if (codexSticky.size >= CODEX_STICKY_MAX && !codexSticky.has(key)) {
    // Oldest-first eviction: Map preserves insertion order, so the first key is
    // the least recently bound. Losing a binding costs one cache miss, never
    // correctness, so a cheap sweep beats an LRU.
    const oldest = codexSticky.keys().next().value;
    if (oldest !== undefined) codexSticky.delete(oldest);
  }
  codexSticky.set(key, alias);
}

/**
 * Move a conversation from the seat that just declined onto `to`, the codex
 * mirror of pool.rebindSticky.
 *
 * Mid-request failover moves the request; the binding follows only when it
 * still names the seat that declined. A turn that overflowed off its bound
 * seat leaves the binding where it was, so a decline on the overflow seat does
 * not carry the conversation away from a seat that never declined. A null key
 * is accepted so the caller does not have to guard: a request with no
 * hashable first user message has no conversation to bind.
 */
export function rebindCodexSticky(key: string | null | undefined, from: string, to: string): void {
  if (!key || codexSticky.get(key) !== from) return;
  bindCodexSticky(key, to);
}

export function bindCodexStickyIfUnchanged(key: string | null | undefined, expected: string | null, to: string): void {
  if (!key || (codexSticky.get(key) ?? null) !== expected) return;
  bindCodexSticky(key, to);
}

/**
 * Choose a ChatGPT seat for this request.
 *
 * Order, most specific first:
 *   1. an explicitly named alias (`x-dario-account`, DARIO_CODEX_ACCOUNT, the
 *      account that issued a referenced Responses response): a pin is an
 *      instruction, so it is honoured even while cooling; the caller asked for
 *      that seat and gets its answer, 429 included.
 *   2. the seat this conversation is already bound to, unless it is cooling,
 *      cannot serve the model, or already has DARIO_CODEX_MAX_INFLIGHT_PER_SEAT
 *      requests in flight or picked and not yet forwarded. At that cap the
 *      turn goes to the least busy other seat that can take it, or stays when
 *      there is none, and the binding stays put.
 *   3. among seats that are not cooling and can serve the model (an exact
 *      slug match beats one that needs an effort suffix read off, and a seat
 *      whose catalog is unread stays a candidate; a model no seat is known to
 *      list filters nothing), the least busy one above
 *      the headroom floor; orderCodexSeats' order breaks ties, and below the
 *      floor only the roomiest such seat is used. `byLoad: false` drops the
 *      load test and takes the first such seat in that order.
 *   4. null when every seat is cooling. The caller answers from that rather
 *      than spending a request that can only 429 again.
 *
 * Below the pin, seats in `exclude` and seats whose credential refresh just
 * failed and would fail again are never picked.
 *
 * claimCodexAccount returns the same pick, already counted as busy for this
 * request until it calls release, right before forwarding or when it decides
 * not to forward.
 */
export async function selectCodexAccount(
  preferredAlias?: string,
  opts?: CodexPickOptions,
): Promise<CodexAccountCredentials | null> {
  return (await pickCodexAccount(preferredAlias, opts, false))?.account ?? null;
}

export async function claimCodexAccount(
  preferredAlias?: string,
  opts?: CodexPickOptions,
): Promise<CodexSeatClaim | null> {
  return pickCodexAccount(preferredAlias, opts, true);
}

async function pickCodexAccount(
  preferredAlias: string | undefined,
  opts: CodexPickOptions | undefined,
  hold: boolean,
): Promise<CodexSeatClaim | null> {
  const claim = hold ? claimCodexSeat : unheldCodexSeat;
  const alias = preferredAlias || process.env.DARIO_CODEX_ACCOUNT;
  if (alias) {
    const one = await loadCodexAccount(alias);
    if (one) return claim(one);
  }
  const all = await loadAllCodexAccounts();
  if (all.length === 0) return null;
  const byLoad = opts?.byLoad ?? true;
  const eligible = seatsThatFitModel(askableCodexSeats(all, opts?.exclude), opts?.modelFit);

  const key = opts?.stickyKey ?? null;
  let boundAtCap: CodexAccountCredentials | null = null;
  if (key) {
    const bound = codexSticky.get(key);
    if (bound && !all.some((c) => c.alias === bound)) codexSticky.delete(key);
    const hit = eligible.find((c) => c.alias === bound);
    if (hit) {
      if (byLoad && codexInFlightFor(hit.alias) >= codexMaxInFlightPerSeat()) boundAtCap = hit;
      else return claim(hit);
    }
  }

  const overflow = boundAtCap ? eligible.filter((c) => c.alias !== boundAtCap.alias) : eligible;
  const roomy = roomiestCodexSeats(overflow);
  const free = byLoad ? leastBusyCodexSeat(roomy) : roomy[0] ?? null;
  if (boundAtCap) return claim(free ?? boundAtCap);
  if (!free) return null;
  if (!key) return claim(free);
  if (opts?.deferBind) return { ...claim(free), bindsSticky: true, stickyBefore: codexSticky.get(key) ?? null };
  bindCodexSticky(key, free.alias);
  return claim(free);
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
  const all = await loadAllCodexAccounts();
  if (all.length === 0) return null;
  return [...all].sort((a, b) =>
    codexCooldowns.remainingMs(a.alias) - codexCooldowns.remainingMs(b.alias) || a.alias.localeCompare(b.alias))[0];
}

interface CodexPeerOptions extends Pick<CodexPickOptions, 'modelFit'> {
  accepts?: (alias: string) => boolean;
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
 * `accepts` drops seats that cannot take this request, such as a seat whose
 * catalog is known to lack the model. Among the rest the least busy seat above
 * the headroom floor wins, as for a new conversation.
 *
 * Stickiness is deliberately NOT consulted. The bound seat is the one that
 * just declined; re-offering it would loop, and a conversation whose seat has
 * gone away is better served elsewhere than not at all.
 *
 * claimCodexAccountExcluding returns the same pick, held for this request.
 */
export async function selectCodexAccountExcluding(
  tried: ReadonlySet<string>,
  opts?: CodexPeerOptions,
): Promise<CodexAccountCredentials | null> {
  return (await pickCodexAccountExcluding(tried, opts, false))?.account ?? null;
}

export async function claimCodexAccountExcluding(
  tried: ReadonlySet<string>,
  opts?: CodexPeerOptions,
): Promise<CodexSeatClaim | null> {
  return pickCodexAccountExcluding(tried, opts, true);
}

async function pickCodexAccountExcluding(
  tried: ReadonlySet<string>,
  opts: CodexPeerOptions | undefined,
  hold: boolean,
): Promise<CodexSeatClaim | null> {
  const all = await loadAllCodexAccounts();
  if (all.length === 0) return null;
  const accepts = opts?.accepts ?? (() => true);
  const eligible = askableCodexSeats(all, tried).filter((c) => accepts(c.alias));
  const free = leastBusyCodexSeat(roomiestCodexSeats(seatsThatFitModel(eligible, opts?.modelFit)));
  if (!free) return null;
  return hold ? claimCodexSeat(free) : unheldCodexSeat(free);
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
  return aliases.length > 0 && aliases.every((a) => codexCooldowns.isCooled(a));
}

export async function allCodexAccountsCooled(): Promise<boolean> {
  return allAliasesCooled(await listCodexAccountAliases());
}

/** Longest remaining cool-down across every seat, for a `retry-after`. */
export async function codexPoolRetryAfterMs(): Promise<number> {
  const aliases = await listCodexAccountAliases();
  return aliases.reduce((max, a) => Math.max(max, codexCooldowns.remainingMs(a)), 0);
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
