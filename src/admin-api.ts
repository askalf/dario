/**
 * Headless admin API (#599) — an opt-in HTTP control plane for managing the
 * account pool without console access. Mounted at `/admin/*` by the proxy
 * (src/proxy.ts) ONLY when `DARIO_ADMIN=1`.
 *
 * Endpoints (all require the admin bearer token — `DARIO_ADMIN_TOKEN`, or
 * `DARIO_API_KEY` as a fallback — even on loopback, since they add/remove
 * OAuth credentials):
 *
 *   POST   /admin/login/start         { alias? }               -> { alias, authorize_url, expires_at }
 *   POST   /admin/login/start-needed  { threshold? }            -> { started: [...], count, truncated? }
 *   POST   /admin/login/complete      { alias, code }            -> { alias, status, expires_at }
 *   POST   /admin/login/complete      { items: [{alias,code}] }  -> { results: [...], count, truncated? }
 *   GET    /admin/accounts                                       -> { accounts: [...], count }
 *   DELETE /admin/accounts/<alias>                               -> { alias, removed }
 *
 * The same four for a ChatGPT (altman) seat (dario#1009) — a headless proxy
 * could add a Claude seat over HTTP but a ChatGPT one only from a terminal:
 *   POST   /admin/codex/login/start     { alias?, reauth? }     -> { alias, authorize_url, expires_at, instructions }
 *   POST   /admin/codex/login/complete  { alias, code }         -> { alias, status, expires_at }   (code = the redirect URL or the bare code)
 *   GET    /admin/codex/accounts                                -> { accounts: [{ alias, expiresAt, needsRefresh }], count }
 *   DELETE /admin/codex/accounts/<alias>                        -> { alias, removed }
 *
 * The login flow mirrors `dario accounts add --manual` (PKCE + manual paste):
 * `/start` returns the authorize URL the operator opens in a browser; they POST
 * the code Anthropic displays back to `/complete`. The PKCE verifier + state
 * live in an in-memory map keyed by the account `alias` with a short TTL — never
 * on disk, never returned to the client, single-use. One pending login per
 * alias; a second `/start` for the same alias just replaces it (#599). The
 * alias is optional on `/start`: omit it and a non-colliding default
 * (`account-1`, …) is generated and returned for you to pass to `/complete`.
 *
 * `/admin/login/start-needed` (#913) is the bulk entry point for a pool that's
 * partly broken: it finds every account whose live `consecutiveAuthFailures`
 * has crossed `NEEDS_LOGIN_THRESHOLD`, starts a fresh login for each (same
 * mechanics as `/start` — reuses `doStartLogin`), and returns all the
 * authorize URLs in one response. The threshold, not the raw `auth-cooldown`
 * boolean, is deliberate: a single 401 already shows `auth-cooldown` for 60s,
 * indistinguishable from a genuinely dead refresh token by that field alone
 * (verified empirically — see the PR). `consecutiveAuthFailures` is the only
 * signal that actually separates "blip" from "needs a human."
 *
 * `/admin/login/complete` also accepts a **batch** body (`{ items: [...] }`)
 * instead of a single `{ alias, code }` — completes several pending logins in
 * one call (#913). Each item is rate-limited individually (see below), so a
 * batch can't be used to bypass the mutation throttle by hiding N credential
 * writes behind one HTTP request.
 *
 * `GET /admin/accounts` reports each account's persisted metadata — alias,
 * scopes, token expiry — plus its live pool status (5h/7d utilization and
 * how old that reading is, when its window resets, representative-claim,
 * routing status, request and rejection counts, consecutive auth failures)
 * when the proxy supplies a `poolStatus` snapshot, which it does
 * whenever pool mode is active. It's the headless, admin-token-gated
 * equivalent of the `GET /accounts` pool view.
 *
 * Account changes take effect immediately: the proxy passes an
 * `onAccountsChanged` hook (src/proxy.ts) that hot-reloads the live pool from
 * disk, awaited before this handler responds, so an added account is routable
 * by the time the client sees its 200 — no proxy restart (#599).
 *
 * Every mutation (login start / complete, account removal) and every auth
 * reject is handed to an `audit` hook (src/proxy.ts) that records who did what
 * to the account pool — to the console always, and to the JSON log file when
 * one is configured. Secrets never reach it (#599).
 *
 * Mutations and repeated auth failures are rate-limited via an injected
 * `rateLimit` hook (token bucket in src/rate-limit.ts, owned by the proxy):
 * a throttled call returns `429` with `Retry-After` instead of acting. Reads
 * (`GET /admin/accounts`) and successful auth are never throttled (#620).
 * The two bulk endpoints consume the SAME bucket once per item they actually
 * act on, not once per HTTP request — a 50-account `start-needed` call costs
 * 50 tokens, same as 50 individual `/start` calls, and stops (returning
 * `truncated: true`) the moment the bucket runs dry rather than borrowing
 * against it.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { maskEmail } from './pool.js';
import { timingSafeEqual } from 'node:crypto';
import {
  startAddAccount,
  completeAddAccount,
  removeAccount,
  listAccountAliases,
  loadAccount,
} from './accounts.js';
import {
  startAddCodexAccount,
  completeAddCodexAccount,
  CodexReauthAccountMismatchError,
  CodexReauthSeatMissingError,
  CodexReauthUnconfirmedError,
  removeCodexAccount,
  loadAllCodexAccounts,
  listCodexAccountAliases,
  pausedCodexSeats,
  setCodexSeatPaused,
  codexAccountNeedsRefresh,
  codexSeatStatus,
  parseCodexManualPaste,
  clearCodexDecline,
} from './codex-accounts.js';
import { consumeCodexResetCredit, codexGrantKey, seedCodexUsage } from './codex-backend.js';
import type { CodexSeatState } from './codex-accounts.js';
import { codexUsageView, forgetCodexUsage, type CodexUsageView } from './codex-usage.js';
import { parseManualPaste } from './oauth.js';
import type { LoginEngine, SharedPendingLogins } from './account-sync.js';
import { grantAge } from './refresh-grant.js';
import { createKey, revokeKey, rotateKey, parseExpiry, publicKey, setKeyBudget, setKeyEffort, isKeyEffort, normalizeBudget, KEY_NAME_RE, KEY_EFFORT_VALUES, type KeyStore, type KeyBudget, type KeyEffort } from './keys.js';

/**
 * `{ budget_usd_per_day, budget_tokens_per_day }` (numbers, or numeric strings)
 * → a KeyBudget; undefined when neither is present; throws with a 400-worthy
 * message when one is present and not a positive number.
 */
function budgetFromBody(body: Record<string, unknown>): KeyBudget | undefined {
  const num = (v: unknown, field: string): number | undefined => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/^\$/, '')) : NaN;
    if (!Number.isFinite(n) || n <= 0) throw new Error(`invalid "${field}": a positive number`);
    return n;
  };
  const usdPerDay = num(body.budget_usd_per_day, 'budget_usd_per_day');
  const tokensPerDay = num(body.budget_tokens_per_day, 'budget_tokens_per_day');
  if (usdPerDay === undefined && tokensPerDay === undefined) return undefined;
  return normalizeBudget({ usdPerDay, tokensPerDay });
}

/** Persisted account metadata surfaced by `GET /admin/accounts`. */
export interface AdminAccountRecord {
  alias: string;
  scopes: string[];
  expiresAt: number;
  /** Epoch ms of the OAuth grant (refresh-grant.ts); undefined when unknown. */
  grantedAt?: number;
  /** Organization observed on this seat's responses (dario#1244); undefined until seen. */
  organizationId?: string;
}

/** Live per-account pool status keyed by alias — see `AdminDeps.poolStatus`. */
export interface AdminAccountLive {
  util5h: number;
  util7d: number;
  /** false when the seat's responses carry no five-hour window; absent until one says either way. */
  has5hWindow?: boolean;
  /**
   * When `util5h` / `util7d` were last observed, epoch ms — or `null` if this
   * account has never served a response. The utilisation figures are a
   * snapshot of the last response the account served, not a live gauge: while
   * an account is parked nothing refreshes them, so without a timestamp a
   * consumer cannot tell a current reading from one frozen minutes ago
   * (dario#1032).
   */
  lastObservedAt: number | null;
  /** Age of that reading in ms, or `null` when never observed. */
  utilAgeMs: number | null;
  /**
   * When the window that reading was measured against rolls over — epoch ms
   * and ms-from-now — or `null` when no response has stated one. For a
   * `rejected` seat this is when the rejection lifts (dario#1244).
   */
  resetAt: number | null;
  resetInMs: number | null;
  /**
   * When the seat's own 7-day window rolls over, epoch ms and ms-from-now, or
   * `null` when the snapshot holds no weekly reset (dario#2000).
   */
  reset7dAt: number | null;
  reset7dInMs: number | null;
  claim: string;
  status: string;
  /** none · wait · regrant — the operator's next step (dario#1244). */
  action?: 'none' | 'wait' | 'regrant';
  requestCount: number;
  /**
   * Upstream 429s this account answered. `requestCount` counts requests it
   * served and a 429 served nothing, so a seat parked on its first attempt
   * read `request_count: 0` next to `status: rejected` (dario#1244).
   */
  rejectedCount: number;
  /** Epoch ms of the most recent 429 on this account, or `null` if never. */
  lastRejectedAt: number | null;
  /**
   * Per-model buckets keeping their families off this seat while the seat
   * itself still serves (`['oi']`: Fable parked on a Pro seat whose included
   * overage is spent, Opus unaffected). Empty when none. Optional: a peer's
   * snapshot from before the field behaves as before.
   */
  parkedBuckets?: string[];
  /** Organization observed on this seat's responses, or `null` if none yet (dario#1244). */
  organizationId: string | null;
  /**
   * Other aliases that are the SAME Anthropic account (same OAuth account
   * uuid) — one subscription under several aliases (dario#1244). Kept under
   * its original name for readers of the older payload; `sameAccountAs` is the
   * same list. Until 6.0.38 this was inferred from a shared reset second,
   * which Anthropic's 20-minute reset grid makes meaningless (dario#1263).
   */
  sharesWindowWith: string[];
  sameAccountAs?: string[];
  /** OAuth account uuid behind the seat's token, or null until identified. */
  accountId?: string | null;
  /** Masked email on that account, or null. */
  accountEmail?: string | null;
  rateLimitTier?: string | null;
  seatTier?: string | null;
  /** Peer instance whose reading this seat currently carries (shared pool state), or `null` for this instance's own. */
  readingFrom: string | null;
  /**
   * Consecutive auth failures on this account (dario#234's cool-down
   * counter). `status: 'auth-cooldown'` alone doesn't distinguish a single
   * 60s blip from a dead refresh token — both look identical. This is the
   * only field that does; `/admin/login/start-needed` filters on it.
   */
  consecutiveAuthFailures: number;
}

/** An audited admin action — see `AdminDeps.audit`. Never carries secrets. */
/** One stored ChatGPT seat as `GET /admin/codex/accounts` reports it. */
export interface AdminCodexAccountRecord extends CodexSeatState {
  alias: string;
  expiresAt: number;
  /** The clock's opinion. `status` is the proxy's (dario#1343). */
  needsRefresh: boolean;
  /** The seat's utilisation (codex-usage.ts); null before its first answer or read. */
  usage: CodexUsageView | null;
}

export interface AdminAuditEvent {
  action: 'login_start' | 'login_complete' | 'account_remove' | 'account_pause' | 'account_resume' | 'reset_credit_consume' | 'auth_reject' | 'rate_limited'
    | 'key_create' | 'key_revoke' | 'key_rotate' | 'key_budget' | 'key_effort';
  /** Which engine's credentials the event touched; absent means Claude, the only engine before codex joined (dario#1009). */
  engine?: 'codex';
  ok: boolean;
  status: number;
  /** Account alias, when the action targets one. */
  alias?: string;
  /** Named key, when the action targets one (dario#1318). The name only, never the secret. */
  key?: string;
  /** Client address (`req.socket.remoteAddress`), when known. */
  remote?: string;
  /** Extra context, e.g. the rate-limited category ('auth' | 'mutation'). */
  detail?: string;
}

export interface AdminDeps {
  /** Admin bearer token buffer; `null` = enabled but no token configured (fail closed). */
  adminTokenBuf: Buffer | null;
  /**
   * Invoked after an account is added or removed. Awaited before the response
   * is sent, so a handler that hot-reloads the live pool (src/proxy.ts) makes
   * the change routable by the time the client sees its 200.
   */
  onAccountsChanged?: () => void | Promise<void>;
  /** A ChatGPT seat was added or removed over HTTP — the proxy drops its "no codex account" cache so the next request routes. */
  onCodexAccountsChanged?: () => void | Promise<void>;
  /**
   * Persisted-account inventory (alias, scopes, token expiry). Defaults to the
   * on-disk store at `~/.dario/accounts`; injectable for tests.
   */
  listAccounts?: () => Promise<AdminAccountRecord[]>;
  /**
   * Live per-account pool status keyed by alias, from the running AccountPool.
   * When present, `GET /admin/accounts` merges each account's 5h/7d headroom,
   * representative-claim, routing status, and request count onto its persisted
   * metadata. Returns `null` (or absent) in single-account mode — no pool.
   */
  poolStatus?: () => Map<string, AdminAccountLive> | null;
  /**
   * Audit sink for admin activity — every mutation (login start / complete,
   * account removal) and every auth reject. The proxy records it (console +
   * log file) so a headless operator has a trail of who provisioned or removed
   * an account. Never receives secrets.
   */
  audit?: (event: AdminAuditEvent) => void;
  /**
   * Rate-limit gate for a request category. Consumes one token and returns `0`
   * if allowed, or the milliseconds to wait if throttled. Applied to mutations
   * (`'mutation'`) and to failed auth attempts (`'auth'`); reads and successful
   * auth are never gated. Absent = no limiting. Owned by the proxy (#620).
   */
  rateLimit?: (category: 'auth' | 'mutation') => number;
  /**
   * Named keys (dario#1318): the store the running proxy authenticates
   * from, so `/admin/keys` edits the same file `dario keys` does and a key
   * minted here works on the next request. `null` / absent = named keys are
   * off on this proxy; the routes answer 404.
   */
  keys?: KeyStore | null;
  /**
   * The shared account registry's pending-login store (account-sync.ts), set
   * when `--pool-shared-accounts` is on. A login started here is also
   * published there, so any instance can complete it. Absent: pending logins
   * live in this process only.
   */
  sharedLogins?: SharedPendingLogins | null;
}

interface PendingLogin {
  codeVerifier: string;
  state: string;
  expiresAt: number;
  /** Also held on the shared service. A login that is not was never published, and is kept here alone. */
  shared?: boolean;
  /**
   * A sign-in again of a stored seat (dario#2019), not an add. The completion
   * takes the operation from here, never from its own request. Such a login is
   * never published: a shared service that predates the field would keep the
   * login and drop the operation, and serve it back as an add.
   */
  reauth?: boolean;
}

const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING = 64; // backstop against unbounded growth (distinct aliases)
const ACCOUNTS_PREFIX = '/admin/accounts/';
const CODEX_ACCOUNTS_PREFIX = '/admin/codex/accounts/';
const RESET_CREDIT_SUFFIX = '/reset-credit';
const CODEX_PAUSE_ROUTE = /^\/admin\/codex\/accounts\/([^/]+)\/(pause|resume)$/;
const KEYS_PREFIX = '/admin/keys/';
/**
 * `consecutiveAuthFailures` floor for `/admin/login/start-needed` to treat an
 * account as needing a new login rather than mid-blip. Empirically: 1 failure
 * = 60s cooldown (identical `auth-cooldown` shape to a dead account), 2 = 2min,
 * 3 = 4min — by the third consecutive failure the account has been failing on
 * and off for several minutes, past what a single transient 401 produces.
 * Overridable per-call via `{ threshold }` since "how patient to be" is an
 * operator judgment call, not a fixed constant this file should own alone.
 */
const NEEDS_LOGIN_THRESHOLD = 3;
// Backstop on batch /complete — bounds worst-case response size / work
// independent of the rate limiter, which already caps actual throughput.
const MAX_BATCH_ITEMS = 64;
// Keyed by account alias — one pending login per alias (#599).
const pendingLogins = new Map<string, PendingLogin>();
// The ChatGPT seats' pending logins live apart: an alias may name a Claude
// seat and a ChatGPT seat at once (the stores are separate directories).
const pendingCodexLogins = new Map<string, PendingLogin>();

const PENDING_FULL = 'too many pending logins; complete or wait for one to expire';
const NO_PENDING = 'no pending login for that alias (unknown or expired): start a new login';
const NO_PENDING_CODEX = 'no pending codex login for that alias (unknown or expired): start a new login';
const DEFAULT_ALIAS_TRIES = 8;

/**
 * Publish a new pending login on the shared service when one is configured.
 * 'failed' (the service did not answer or does not know the endpoint) leaves
 * the login in this process only, which is what a single instance has always
 * done. The service holds the MAX_PENDING cap for the whole fleet; 'full'
 * means it is reached. `create` (a generated alias) refuses to replace a
 * live login another instance published under it: 'taken'.
 */
async function publishPending(
  engine: LoginEngine, alias: string, login: PendingLogin, deps: AdminDeps, create: boolean,
): Promise<'stored' | 'full' | 'taken' | 'failed' | 'local'> {
  if (!deps.sharedLogins) return 'local';
  return deps.sharedLogins.put(engine, alias, { codeVerifier: login.codeVerifier, state: login.state, expiresAt: login.expiresAt }, PENDING_TTL_MS, create);
}

/** Aliases with a login pending on any instance, so a generated default does not take another instance's. */
async function sharedAliases(engine: LoginEngine, deps: AdminDeps): Promise<string[]> {
  if (!deps.sharedLogins) return [];
  const out = await deps.sharedLogins.aliases(engine);
  return out === 'failed' ? [] : out;
}

type PendingLookup = { p: PendingLogin | undefined; viaService: boolean };

/**
 * The pending login for `alias`. With the shared service on, the service is
 * the source of truth when it answers: a login another instance started is
 * found there, and one another instance already completed is gone from it
 * even though this process still holds a copy, which is dropped. This
 * process's own copy answers when the service does not, and when the login
 * was never published. A sign-in again held here answers before the service
 * is asked: it is never published, so an add found there is another login.
 */
async function findPending(
  engine: LoginEngine, map: Map<string, PendingLogin>, alias: string, deps: AdminDeps,
): Promise<PendingLookup> {
  const own = map.get(alias);
  if (!deps.sharedLogins) return { p: own, viaService: false };
  // A sign-in again is never on the service (PendingLogin.reauth): on the instance that started it,
  // it is the login, whatever add another start left on the service under the alias.
  if (own?.reauth) return { p: own, viaService: false };
  const got = await deps.sharedLogins.get(engine, alias);
  if (got === 'failed') return { p: own, viaService: false };
  if (got) return { p: got, viaService: true };
  if (own?.shared) {
    if (map.get(alias) === own) map.delete(alias);
    return { p: undefined, viaService: false };
  }
  return { p: own, viaService: false };
}

/**
 * Take the login found for `alias`: single-use, so false means a concurrent
 * completion or a restart got there first and the caller must not exchange.
 * The lookup awaits, so taking this process's copy is a synchronous check
 * that the map still holds the very login the lookup returned (deleting by
 * alias alone would delete a login started since). A published login is then
 * deleted on the service by its state, which answers true to one of two
 * instances. A definite false from the service is always a lost claim. When
 * the service does not answer, the claim stands only for the caller that took
 * an unconsumed copy held here; a login found on the service alone cannot be
 * claimed during an outage.
 */
async function claimPending(
  engine: LoginEngine, map: Map<string, PendingLogin>, alias: string, found: PendingLookup, deps: AdminDeps,
): Promise<boolean> {
  const p = found.p!;
  const own = map.get(alias);
  // This process still holds this very login; taking it here is synchronous, so only one caller gets it.
  const mine = found.viaService ? own?.state === p.state : own === p;
  if (!found.viaService && !mine) return false;
  if (mine) map.delete(alias);
  if (!deps.sharedLogins || !(found.viaService || own?.shared)) return true;
  const removed = await deps.sharedLogins.remove(engine, alias, p.state);
  if (removed === 'failed') return mine;
  return removed;
}

/** Room for `alias` in the map. A shared copy is only this instance's fallback, since the service holds the login and its cap, so the oldest one gives way; logins kept here alone do not. */
function makeRoom(map: Map<string, PendingLogin>, alias: string): boolean {
  if (map.has(alias) || map.size < MAX_PENDING) return true;
  for (const [k, v] of map) {
    if (v.shared) { map.delete(k); return true; }
  }
  return false;
}

/** Forget a login that was found but lapsed, here and on the service, by identity. */
async function dropPending(
  engine: LoginEngine, map: Map<string, PendingLogin>, alias: string, found: PendingLookup, deps: AdminDeps,
): Promise<void> {
  const p = found.p;
  if (!p) return;
  if (map.get(alias) === p || (found.viaService && map.get(alias)?.state === p.state)) map.delete(alias);
  if (deps.sharedLogins && (found.viaService || p.shared)) await deps.sharedLogins.remove(engine, alias, p.state);
}

function prunePending(now: number): void {
  for (const map of [pendingLogins, pendingCodexLogins]) {
    for (const [id, p] of map) {
      if (p.expiresAt <= now) map.delete(id);
    }
  }
}

/** First `account-<n>` not already taken by an existing account or pending login. */
function nextDefaultAlias(taken: Set<string>, prefix: string = 'account'): string {
  for (let n = 1; ; n++) {
    const candidate = `${prefix}-${n}`;
    if (!taken.has(candidate)) return candidate; // taken is finite → always terminates
  }
}

type StartResult =
  | { ok: true; alias: string; authorizeUrl: string; expiresAt: number }
  | { ok: false; status: number; error: string; taken?: true };

function takenResult(alias: string): StartResult {
  return { ok: false, status: 409, error: `alias "${alias}" has a login pending on another instance; try again or pass an "alias"`, taken: true };
}

/**
 * Start a login under a generated alias. The shared service creates it only
 * if no live login holds it, so two instances picking the same default at
 * once cannot replace each other's; the loser takes the next candidate.
 */
async function startDefaultLogin(
  start: (alias: string) => Promise<StartResult>, taken: Set<string>, prefix?: string,
): Promise<StartResult> {
  let last: StartResult = takenResult(nextDefaultAlias(taken, prefix));
  for (let i = 0; i < DEFAULT_ALIAS_TRIES; i++) {
    const alias = nextDefaultAlias(taken, prefix);
    last = await start(alias);
    if (last.ok || !last.taken) return last;
    taken.add(alias);
  }
  return last;
}

/**
 * Core of `/admin/login/start`, factored out so `/admin/login/start-needed`
 * (#913) can drive the same PKCE-start + pending-login-registration + audit
 * path per alias without duplicating it. Never throws — startAddAccount's
 * only failure mode (invalid alias) becomes a `{ ok: false }` result so a
 * caller looping over many aliases can skip one bad alias without aborting
 * the rest.
 */
async function doStartLogin(
  alias: string,
  now: number,
  deps: AdminDeps,
  remote: string | undefined,
  create = false,
): Promise<StartResult> {
  // Only a brand-new alias grows the map; a repeat start replaces in place.
  if (!makeRoom(pendingLogins, alias)) return { ok: false, status: 429, error: PENDING_FULL };
  try {
    const { authorizeUrl, codeVerifier, state } = await startAddAccount(alias);
    const expiresAt = now + PENDING_TTL_MS;
    const published = await publishPending('claude', alias, { codeVerifier, state, expiresAt }, deps, create);
    if (published === 'full') return { ok: false, status: 429, error: PENDING_FULL };
    if (published === 'taken') return takenResult(alias);
    pendingLogins.set(alias, { codeVerifier, state, expiresAt, shared: published === 'stored' });
    deps.audit?.({ action: 'login_start', ok: true, status: 200, alias, remote });
    return { ok: true, alias, authorizeUrl, expiresAt };
  } catch (err) {
    return { ok: false, status: 400, error: (err as Error).message };
  }
}

type CompleteResult =
  | { ok: true; alias: string; expiresAt: number; reauth?: boolean }
  | { ok: false; status: number; error: string };

/**
 * Core of `/admin/login/complete`, factored out so the batch form (#913) can
 * drive it per item. Unlike the pre-refactor inline version, a failed token
 * exchange is now audited too (`login_complete ok:false`) — previously it
 * only hit the outer catch-all and left no audit trail, which is fine for a
 * human watching one response but not for a batch where a silent per-item
 * failure would otherwise be undiscoverable after the fact.
 */
async function doCompleteLogin(
  alias: string,
  rawCode: string,
  now: number,
  deps: AdminDeps,
  remote: string | undefined,
): Promise<CompleteResult> {
  if (!alias || !rawCode) return { ok: false, status: 400, error: 'missing "alias" or "code"' };
  const found = await findPending('claude', pendingLogins, alias, deps);
  const p = found.p;
  if (!p || p.expiresAt <= now) {
    await dropPending('claude', pendingLogins, alias, found, deps);
    return { ok: false, status: 410, error: NO_PENDING };
  }
  // Accept "code#state" or a bare code; verify the embedded state if present.
  const { code, state: pastedState } = parseManualPaste(rawCode);
  if (!code) return { ok: false, status: 400, error: 'no authorization code found in "code"' };
  if (pastedState && pastedState !== p.state) {
    return { ok: false, status: 400, error: 'state mismatch — code is from a different login attempt' };
  }
  // Single-use, regardless of exchange outcome.
  if (!(await claimPending('claude', pendingLogins, alias, found, deps))) {
    // Completed or replaced since the lookup. A replacement is left for its own paste.
    return { ok: false, status: 410, error: NO_PENDING };
  }
  try {
    const creds = await completeAddAccount(alias, code, p.codeVerifier, p.state);
    await deps.onAccountsChanged?.();
    deps.audit?.({ action: 'login_complete', ok: true, status: 200, alias: creds.alias, remote });
    return { ok: true, alias: creds.alias, expiresAt: creds.expiresAt };
  } catch (err) {
    const message = (err as Error).message;
    deps.audit?.({ action: 'login_complete', ok: false, status: 400, alias, remote });
    return { ok: false, status: 400, error: message };
  }
}


async function doStartCodexLogin(
  alias: string,
  now: number,
  deps: AdminDeps,
  remote: string | undefined,
  create = false,
  reauth = false,
): Promise<StartResult> {
  if (!makeRoom(pendingCodexLogins, alias)) return { ok: false, status: 429, error: PENDING_FULL };
  // A sign-in again (dario#2019) needs the seat; a new seat needs the alias free.
  // Judged as the CLI judges it: by the stored names. Where the file system folds case `work`
  // opens the seat listed as `Work`; a sign-in again takes the listed name.
  const listed = await listCodexAccountAliases();
  const stored = listed.includes(alias);
  if (reauth && !stored) {
    const listedAs = listed.find((a) => a.toLowerCase() === alias.toLowerCase());
    const error = listedAs
      ? `codex account "${alias}" is listed as "${listedAs}": sign it in again under that name`
      : `no codex account "${alias}" to sign in again`;
    return { ok: false, status: 404, error };
  }
  if (!reauth && stored) {
    return { ok: false, status: 409, error: `codex account "${alias}" already exists — pass "reauth": true to sign it in again, or DELETE /admin/codex/accounts/${alias} first` };
  }
  try {
    const { authorizeUrl, codeVerifier, state } = await startAddCodexAccount(alias);
    const expiresAt = now + PENDING_TTL_MS;
    if (reauth) {
      // Kept on this instance alone (see PendingLogin.reauth), so it completes here.
      pendingCodexLogins.set(alias, { codeVerifier, state, expiresAt, shared: false, reauth: true });
      deps.audit?.({ action: 'login_start', ok: true, status: 200, alias, remote, engine: 'codex' });
      return { ok: true, alias, authorizeUrl, expiresAt };
    }
    const published = await publishPending('codex', alias, { codeVerifier, state, expiresAt }, deps, create);
    if (published === 'full') return { ok: false, status: 429, error: PENDING_FULL };
    if (published === 'taken') return takenResult(alias);
    pendingCodexLogins.set(alias, { codeVerifier, state, expiresAt, shared: published === 'stored' });
    deps.audit?.({ action: 'login_start', ok: true, status: 200, alias, remote, engine: 'codex' });
    return { ok: true, alias, authorizeUrl, expiresAt };
  } catch (err) {
    return { ok: false, status: 400, error: (err as Error).message };
  }
}

async function doCompleteCodexLogin(
  alias: string,
  rawCode: string,
  now: number,
  deps: AdminDeps,
  remote: string | undefined,
  asked?: boolean,
): Promise<CompleteResult> {
  if (!alias || !rawCode) return { ok: false, status: 400, error: 'missing "alias" or "code"' };
  const found = await findPending('codex', pendingCodexLogins, alias, deps);
  const p = found.p;
  if (!p || p.expiresAt <= now) {
    await dropPending('codex', pendingCodexLogins, alias, found, deps);
    return { ok: false, status: 410, error: NO_PENDING_CODEX };
  }
  // The operation is the one the login was started for. A request that names the other one is
  // refused, and the login is left pending for a completion that does not contradict it.
  const reauth = p.reauth === true;
  if (asked !== undefined && asked !== reauth) {
    return {
      ok: false,
      status: 409,
      error: reauth
        ? `the pending login for codex account "${alias}" signs the stored seat in again; complete it without "reauth": false`
        : `the pending login for "${alias}" adds a codex account; start one with "reauth": true to sign a stored seat in again`,
    };
  }
  // The whole redirect URL (what the CLI asks the user to paste) or a bare code; the
  // state in a URL is checked against the login it was printed for, as the CLI does.
  const { code, state: pastedState } = parseCodexManualPaste(rawCode);
  if (!code) return { ok: false, status: 400, error: 'no authorization code found in "code" (paste the whole redirect URL)' };
  if (pastedState !== null && pastedState !== p.state) {
    return { ok: false, status: 400, error: 'state mismatch — the redirect is from a different login attempt' };
  }
  // The login may have been started on an instance that lacks this alias, and without the shared
  // registry a seat is on one instance only. Checked here, before the claim, so nothing is consumed
  // and the login still completes on an instance without the seat (or, signed in again, on one with it).
  const stored = (await listCodexAccountAliases()).includes(alias);
  if (reauth && !stored) {
    return { ok: false, status: 404, error: `no codex account "${alias}" on this instance to sign in again` };
  }
  if (!reauth && stored) {
    // The operation is chosen at /start, and this login's code is spent on it: a sign-in again is a new login.
    return { ok: false, status: 409, error: `codex account "${alias}" already exists on this instance: to sign it in again, start a new login at /admin/codex/login/start with "reauth": true and complete that one, or DELETE /admin/codex/accounts/${alias} first` };
  }
  // Single-use, regardless of exchange outcome.
  if (!(await claimPending('codex', pendingCodexLogins, alias, found, deps))) {
    // Completed or replaced since the lookup. A replacement is left for its own paste.
    return { ok: false, status: 410, error: NO_PENDING_CODEX };
  }
  try {
    const creds = await completeAddCodexAccount(alias, code, p.codeVerifier, { reauth });
    await deps.onCodexAccountsChanged?.();
    deps.audit?.({ action: 'login_complete', ok: true, status: 200, alias: creds.alias, remote, engine: 'codex' });
    return { ok: true, alias: creds.alias, expiresAt: creds.expiresAt, reauth };
  } catch (err) {
    // A sign-in again that would change or could not confirm the seat's account, or whose seat went while it ran, wrote nothing.
    const status = err instanceof CodexReauthAccountMismatchError || err instanceof CodexReauthUnconfirmedError ? 409
      : err instanceof CodexReauthSeatMissingError ? 404 : 400;
    deps.audit?.({ action: 'login_complete', ok: false, status, alias, remote, engine: 'codex' });
    return { ok: false, status, error: (err as Error).message };
  }
}

async function listCodexAccountRecords(snapshot?: Awaited<ReturnType<typeof loadAllCodexAccounts>>): Promise<AdminCodexAccountRecord[]> {
  const all = snapshot ?? await loadAllCodexAccounts();
  const paused = await pausedCodexSeats();
  return all
    .map((a) => ({ alias: a.alias, expiresAt: a.expiresAt, needsRefresh: codexAccountNeedsRefresh(a), ...codexSeatStatus(a.alias, Date.now(), a, paused.has(a.alias)), usage: codexUsageView(a.alias, Date.now(), codexGrantKey(a)) }))
    .sort((x, y) => x.alias.localeCompare(y.alias));
}

/** On-disk account inventory — the default `AdminDeps.listAccounts`. */
async function defaultListAccounts(): Promise<AdminAccountRecord[]> {
  const aliases = await listAccountAliases();
  const loaded = await Promise.all(aliases.map(async (alias) => {
    const a = await loadAccount(alias);
    return a ? {
      alias: a.alias, scopes: a.scopes, expiresAt: a.expiresAt,
      ...(a.grantedAt !== undefined ? { grantedAt: a.grantedAt } : {}),
      ...(a.organizationId !== undefined ? { organizationId: a.organizationId } : {}),
    } : null;
  }));
  return loaded.filter((a): a is AdminAccountRecord => a !== null);
}

const HEADERS = {
  'Content-Type': 'application/json',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

function send(res: ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  res.writeHead(status, extraHeaders ? { ...HEADERS, ...extraHeaders } : HEADERS);
  res.end(JSON.stringify(body));
}

/** Emit a 429 with `Retry-After` and audit the throttle. */
function sendThrottled(
  res: ServerResponse,
  waitMs: number,
  category: 'auth' | 'mutation',
  audit: AdminDeps['audit'],
  remote: string | undefined,
  alias?: string,
): void {
  const retryAfterS = Math.max(1, Math.ceil(waitMs / 1000));
  audit?.({ action: 'rate_limited', ok: false, status: 429, remote, alias, detail: category });
  send(res, 429, { error: 'rate limited', message: `too many admin requests; retry in ~${retryAfterS}s` }, { 'Retry-After': String(retryAfterS) });
}

/** Constant-time bearer / x-api-key check. Fails closed when no token configured. */
function adminAuthOk(req: IncomingMessage, tokenBuf: Buffer | null): boolean {
  if (!tokenBuf) return false;
  const provided = (req.headers['x-api-key'] as string)
    || (req.headers.authorization as string)?.replace(/^Bearer\s+/i, '');
  if (!provided) return false;
  const providedBuf = Buffer.from(provided);
  if (providedBuf.length !== tokenBuf.length) return false;
  return timingSafeEqual(providedBuf, tokenBuf);
}

async function readJsonBody(req: IncomingMessage, limitBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limitBytes) { req.destroy(); reject(new Error('request body too large')); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw) as Record<string, unknown>); }
      catch { reject(new Error('invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

/**
 * Handle an `/admin/*` request. Returns `true` if it owned the request (matched
 * one of its routes and wrote a response), `false` if the path isn't one of
 * ours — so the caller's existing routing (incl. the pre-existing
 * `/admin/resume`) and the `DARIO_API_KEY` gate still run.
 */
export async function handleAdminRequest(
  req: IncomingMessage,
  res: ServerResponse,
  urlPath: string,
  deps: AdminDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  const remote = req.socket?.remoteAddress;
  const isAccountDelete =
    method === 'DELETE' && urlPath.startsWith(ACCOUNTS_PREFIX) && urlPath.length > ACCOUNTS_PREFIX.length;
  const isCodexResetCredit =
    urlPath.startsWith(CODEX_ACCOUNTS_PREFIX) && urlPath.endsWith(RESET_CREDIT_SUFFIX)
    && urlPath.length > CODEX_ACCOUNTS_PREFIX.length + RESET_CREDIT_SUFFIX.length;
  const codexPause = CODEX_PAUSE_ROUTE.exec(urlPath);
  const isCodexAccountDelete =
    !isCodexResetCredit && method === 'DELETE' && urlPath.startsWith(CODEX_ACCOUNTS_PREFIX) && urlPath.length > CODEX_ACCOUNTS_PREFIX.length;
  // Named keys (dario#1318): `/admin/keys`, `/admin/keys/<name>`,
  // `/admin/keys/<name>/rotate`. The name is validated after auth so a
  // malformed one is a 400 to a caller who holds the token, not a route miss.
  const keyTarget = urlPath.startsWith(KEYS_PREFIX) && urlPath.length > KEYS_PREFIX.length
    ? decodeURIComponent(urlPath.slice(KEYS_PREFIX.length))
    : null;
  const isKeyRotate = keyTarget !== null && keyTarget.endsWith('/rotate');
  // POST /admin/keys/<name>/budget — set or clear a key's daily caps (dario#1318 follow-up).
  const isKeyBudget = keyTarget !== null && keyTarget.endsWith('/budget');
  // POST /admin/keys/<name>/effort: set or clear a key's default effort.
  const isKeyEffortRoute = keyTarget !== null && keyTarget.endsWith('/effort');
  const keyName = keyTarget === null ? null : isKeyRotate ? keyTarget.slice(0, -'/rotate'.length) : isKeyBudget ? keyTarget.slice(0, -'/budget'.length) : isKeyEffortRoute ? keyTarget.slice(0, -'/effort'.length) : keyTarget;
  const isKeyRevoke = keyTarget !== null && !isKeyRotate && !isKeyBudget && !isKeyEffortRoute && method === 'DELETE';
  const known =
    urlPath === '/admin/login/start' ||
    urlPath === '/admin/login/start-needed' ||
    urlPath === '/admin/login/complete' ||
    urlPath === '/admin/accounts' ||
    urlPath === '/admin/keys' ||
    urlPath === '/admin/codex/login/start' ||
    urlPath === '/admin/codex/login/complete' ||
    urlPath === '/admin/codex/accounts' ||
    isCodexAccountDelete ||
    isCodexResetCredit ||
    codexPause !== null ||
    isAccountDelete ||
    isKeyRotate ||
    isKeyBudget ||
    isKeyEffortRoute ||
    isKeyRevoke;
  if (!known) return false;

  // Auth — always required, even on loopback (these mutate OAuth credentials).
  if (!adminAuthOk(req, deps.adminTokenBuf)) {
    // Throttle repeated failures (brute force / broken client) before replying.
    const wait = deps.rateLimit?.('auth') ?? 0;
    if (wait > 0) { sendThrottled(res, wait, 'auth', deps.audit, remote); return true; }
    const status = deps.adminTokenBuf ? 401 : 403;
    deps.audit?.({ action: 'auth_reject', ok: false, status, remote });
    if (!deps.adminTokenBuf) {
      send(res, 403, { error: 'admin API enabled but no token configured — set DARIO_ADMIN_TOKEN (or DARIO_API_KEY)' });
    } else {
      send(res, 401, { error: 'Unauthorized', message: 'invalid or missing admin token' });
    }
    return true;
  }

  // Rate-limit the single-item mutating routes up front (reads are exempt).
  // Runs after auth so an unauthenticated flood is handled by the 'auth'
  // bucket above, not this one. `/admin/login/complete` and `/start-needed`
  // are NOT gated here — both can act on a variable number of accounts per
  // request, so they consume the bucket per item, inside their own handlers,
  // after the body is parsed (see doStartLogin/doCompleteLogin call sites
  // below). That is a deliberate cost-accounting choice, not an oversight: a
  // blanket pre-parse token here would let a single HTTP request move N
  // accounts' credentials for the price of one throttle token.
  const isMutation = urlPath === '/admin/login/start' || isAccountDelete
    || urlPath === '/admin/codex/login/start' || isCodexAccountDelete || ((isCodexResetCredit || codexPause !== null) && method === 'POST')
    || (urlPath === '/admin/keys' && method === 'POST') || isKeyRotate || isKeyBudget || isKeyEffortRoute || isKeyRevoke;
  if (isMutation) {
    const wait = deps.rateLimit?.('mutation') ?? 0;
    if (wait > 0) { sendThrottled(res, wait, 'mutation', deps.audit, remote); return true; }
  }

  const now = Date.now();
  prunePending(now);

  try {
    // POST /admin/login/start  { alias? }
    if (urlPath === '/admin/login/start') {
      if (method !== 'POST') { send(res, 405, { error: 'Method not allowed (use POST)' }); return true; }
      const body = await readJsonBody(req);
      let alias = typeof body.alias === 'string' ? body.alias.trim() : '';
      let result: StartResult | undefined;
      // Alias is optional: a headless caller can omit it and get a generated,
      // non-colliding default (account-1, account-2, …) back in the response to
      // thread into /complete. Explicit aliases still win for named setups.
      if (!alias) {
        const records = await (deps.listAccounts ?? defaultListAccounts)();
        const taken = new Set<string>([...records.map((r) => r.alias), ...pendingLogins.keys(), ...(await sharedAliases('claude', deps))]);
        const made = await startDefaultLogin((a) => doStartLogin(a, now, deps, remote, true), taken);
        if (!made.ok) { send(res, made.status, { error: made.error }); return true; }
        alias = made.alias;
        result = made;
      }
      result ??= await doStartLogin(alias, now, deps, remote);
      if (!result.ok) { send(res, result.status, { error: result.error }); return true; }
      send(res, 200, {
        alias: result.alias,
        authorize_url: result.authorizeUrl,
        expires_at: new Date(result.expiresAt).toISOString(),
        instructions: `Open authorize_url, approve, then POST { "alias": "${result.alias}", "code": "<displayed code>" } to /admin/login/complete.`,
      });
      return true;
    }
    // POST /admin/codex/login/start  { alias?, reauth? }  — a ChatGPT (altman) seat, headless (dario#1009)
    if (urlPath === '/admin/codex/login/start') {
      if (method !== 'POST') { send(res, 405, { error: 'Method not allowed (use POST)' }); return true; }
      const body = await readJsonBody(req);
      let alias = typeof body.alias === 'string' ? body.alias.trim() : '';
      // Sign a stored seat in again in place (dario#2019) rather than add one.
      const reauth = body.reauth === true;
      if (reauth && !alias) { send(res, 400, { error: '"reauth" needs the "alias" of the seat to sign in again' }); return true; }
      let result: StartResult | undefined;
      if (!alias) {
        const taken = new Set<string>([...(await listCodexAccountAliases()), ...pendingCodexLogins.keys(), ...(await sharedAliases('codex', deps))]);
        const made = await startDefaultLogin((a) => doStartCodexLogin(a, now, deps, remote, true), taken, 'altman');
        if (!made.ok) { send(res, made.status, { error: made.error }); return true; }
        alias = made.alias;
        result = made;
      }
      result ??= await doStartCodexLogin(alias, now, deps, remote, false, reauth);
      if (!result.ok) { send(res, result.status, { error: result.error }); return true; }
      // A sign-in again is held by this instance alone (PendingLogin.reauth).
      const where = reauth && deps.sharedLogins ? ' on this instance' : '';
      send(res, 200, {
        alias: result.alias,
        authorize_url: result.authorizeUrl,
        expires_at: new Date(result.expiresAt).toISOString(),
        instructions: `Open authorize_url and log in with the ChatGPT account${reauth ? ' the seat holds' : ''}. The browser lands on a localhost page that does not load — that is expected. POST { "alias": "${result.alias}", "code": "<the whole address bar of that page>" } to /admin/codex/login/complete${where}.`,
      });
      return true;
    }
    // POST /admin/codex/login/complete  { alias, code }: the operation is the pending login's
    if (urlPath === '/admin/codex/login/complete') {
      if (method !== 'POST') { send(res, 405, { error: 'Method not allowed (use POST)' }); return true; }
      const body = await readJsonBody(req);
      const alias = typeof body.alias === 'string' ? body.alias.trim() : '';
      const rawCode = typeof body.code === 'string' ? body.code : '';
      // Optional: when given it must match the operation the login was started for.
      const asked = typeof body.reauth === 'boolean' ? body.reauth : undefined;
      const wait = deps.rateLimit?.('mutation') ?? 0;
      if (wait > 0) { sendThrottled(res, wait, 'mutation', deps.audit, remote, alias || undefined); return true; }
      const result = await doCompleteCodexLogin(alias, rawCode, now, deps, remote, asked);
      if (!result.ok) { send(res, result.status, { error: result.error }); return true; }
      send(res, 200, { alias: result.alias, status: result.reauth ? 'reauthenticated' : 'added', expires_at: new Date(result.expiresAt).toISOString() });
      return true;
    }
    // GET /admin/codex/accounts
    if (urlPath === '/admin/codex/accounts') {
      if (method !== 'GET') { send(res, 405, { error: 'Method not allowed (use GET)' }); return true; }
      // ?refresh=1 first tries a read of each seat's usage and reset counts from ChatGPT (a read: no
      // model call, no reset used). Only a seat marked `read` is shown as just read; a seat that failed
      // or was skipped shows what is cached. Each status belongs to the login that was read (by grant):
      // the list and the statuses come from one snapshot taken after the reads, so a seat added or
      // replaced while they were out is marked as not read, never with another login's result.
      let refreshed: Map<string, { grant: string; status: 'read' | 'failed' | 'skipped: token needs a refresh' }> | undefined;
      if (/[?&]refresh=1(&|$)/.test(req.url ?? '')) {
        refreshed = new Map();
        const seats = await loadAllCodexAccounts();
        await Promise.all(seats.map(async (a) => {
          const grant = codexGrantKey(a);
          if (codexAccountNeedsRefresh(a)) { refreshed!.set(a.alias, { grant, status: 'skipped: token needs a refresh' }); return; }
          refreshed!.set(a.alias, { grant, status: (await seedCodexUsage(a).catch(() => false)) ? 'read' : 'failed' });
        }));
      }
      const snapshot = await loadAllCodexAccounts();
      const accounts = await listCodexAccountRecords(snapshot);
      if (refreshed) {
        const refresh: Record<string, string> = {};
        for (const a of snapshot) {
          const r = refreshed.get(a.alias);
          refresh[a.alias] = r && r.grant === codexGrantKey(a) ? r.status : 'not read: added or replaced during the refresh';
        }
        send(res, 200, { accounts, count: accounts.length, refresh });
        return true;
      }
      send(res, 200, { accounts, count: accounts.length });
      return true;
    }
    if (isCodexResetCredit) {
      if (method !== 'POST') { send(res, 405, { error: 'Method not allowed (use POST)' }); return true; }
      let alias: string;
      try { alias = decodeURIComponent(urlPath.slice(CODEX_ACCOUNTS_PREFIX.length, -RESET_CREDIT_SUFFIX.length)); }
      catch { send(res, 400, { error: 'malformed alias' }); return true; }
      const account = (await loadAllCodexAccounts()).find((a) => a.alias === alias);
      if (!account) { send(res, 404, { error: `no codex account "${alias}"` }); return true; }
      if (codexAccountNeedsRefresh(account)) {
        send(res, 409, { alias, ok: false, outcome: 'not_spent', error: 'the seat\'s token needs a refresh first; try again once dario has refreshed it' });
        return true;
      }
      const outcome = await consumeCodexResetCredit(account);
      // Only the login the reset was used for: a seat replaced under the alias keeps its own cooldown.
      if (outcome.ok) {
        const current = (await loadAllCodexAccounts()).find((a) => a.alias === alias);
        if (current && codexGrantKey(current) === outcome.grant) clearCodexDecline(alias);
      }
      const status = outcome.ok ? 200 : outcome.status;
      deps.audit?.({ action: 'reset_credit_consume', ok: outcome.ok, status, alias, remote, engine: 'codex', detail: outcome.creditId });
      // The login key the outcome carries (it names the upstream account) is internal: it is not answered.
      const { grant: _grant, ...shown } = outcome as typeof outcome & { grant?: string };
      send(res, status, { alias, ...shown, usage: codexUsageView(alias, Date.now(), codexGrantKey(account)) });
      return true;
    }
    // POST /admin/codex/accounts/<alias>/pause and /resume (dario#2101)
    if (codexPause) {
      if (method !== 'POST') { send(res, 405, { error: 'Method not allowed (use POST)' }); return true; }
      let alias: string;
      try { alias = decodeURIComponent(codexPause[1]!); }
      catch { send(res, 400, { error: 'malformed alias' }); return true; }
      const pause = codexPause[2] === 'pause';
      const result = await setCodexSeatPaused(alias, pause);
      const status = result.found ? 200 : 404;
      deps.audit?.({ action: pause ? 'account_pause' : 'account_resume', ok: result.found, status, alias, remote, engine: 'codex' });
      send(res, status, result.found
        ? { alias, paused: pause, changed: result.changed }
        : { error: `no codex account "${alias}"${result.listedAs ? `: it is listed as "${result.listedAs}"` : ''}` });
      return true;
    }
    // DELETE /admin/codex/accounts/<alias>
    if (isCodexAccountDelete) {
      let alias: string;
      try { alias = decodeURIComponent(urlPath.slice(CODEX_ACCOUNTS_PREFIX.length)); }
      catch { send(res, 400, { error: 'malformed alias' }); return true; }
      const removed = await removeCodexAccount(alias);
      if (removed) forgetCodexUsage(alias);
      if (removed) await deps.onCodexAccountsChanged?.();
      deps.audit?.({ action: 'account_remove', ok: removed, status: removed ? 200 : 404, alias, remote, engine: 'codex' });
      send(res, removed ? 200 : 404, removed ? { alias, removed: true } : { error: `no codex account "${alias}"` });
      return true;
    }

    // POST /admin/login/start-needed  { threshold? }  (#913)
    // Bulk-starts a login for every live pool account whose consecutive auth
    // failures have crossed `threshold` (default NEEDS_LOGIN_THRESHOLD) — the
    // "which accounts are actually stuck, with a link for each" entry point.
    // No-op (empty `started`) outside pool mode, where there's no live
    // consecutiveAuthFailures signal to filter on.
    if (urlPath === '/admin/login/start-needed') {
      if (method !== 'POST') { send(res, 405, { error: 'Method not allowed (use POST)' }); return true; }
      const body = await readJsonBody(req);
      const threshold = typeof body.threshold === 'number' && body.threshold > 0
        ? body.threshold
        : NEEDS_LOGIN_THRESHOLD;
      const live = deps.poolStatus?.() ?? null;
      const candidates = live
        ? [...live.entries()]
          .filter(([, l]) => l.consecutiveAuthFailures >= threshold)
          .map(([alias, l]) => ({ alias, consecutiveAuthFailures: l.consecutiveAuthFailures }))
        : [];
      const started: Array<{ alias: string; authorize_url: string; expires_at: string; consecutive_auth_failures: number }> = [];
      let truncated = false;
      for (const c of candidates) {
        const wait = deps.rateLimit?.('mutation') ?? 0;
        if (wait > 0) { truncated = true; break; }
        const result = await doStartLogin(c.alias, now, deps, remote);
        // A per-alias failure (e.g. MAX_PENDING already full) is skipped, not
        // fatal to the rest of the batch — the operator still gets every
        // account that could be started, and can retry the skipped ones.
        if (result.ok) {
          started.push({
            alias: result.alias,
            authorize_url: result.authorizeUrl,
            expires_at: new Date(result.expiresAt).toISOString(),
            consecutive_auth_failures: c.consecutiveAuthFailures,
          });
        }
      }
      send(res, 200, { started, count: started.length, ...(truncated ? { truncated: true } : {}) });
      return true;
    }

    // POST /admin/login/complete  { alias, code }  OR  { items: [{alias,code}] }  (#913)
    if (urlPath === '/admin/login/complete') {
      if (method !== 'POST') { send(res, 405, { error: 'Method not allowed (use POST)' }); return true; }
      const body = await readJsonBody(req);

      if (Array.isArray(body.items)) {
        if (body.items.length > MAX_BATCH_ITEMS) {
          send(res, 400, { error: `too many items in batch (max ${MAX_BATCH_ITEMS})` });
          return true;
        }
        const results: Array<{ alias: string; status: string; expires_at?: string; error?: string }> = [];
        let truncated = false;
        for (const raw of body.items) {
          const item = (raw ?? {}) as Record<string, unknown>;
          const alias = typeof item.alias === 'string' ? item.alias.trim() : '';
          const rawCode = typeof item.code === 'string' ? item.code : '';
          const wait = deps.rateLimit?.('mutation') ?? 0;
          if (wait > 0) { truncated = true; break; }
          const result = await doCompleteLogin(alias, rawCode, now, deps, remote);
          results.push(result.ok
            ? { alias: result.alias, status: 'added', expires_at: new Date(result.expiresAt).toISOString() }
            : { alias: alias || '(missing)', status: 'error', error: result.error });
        }
        send(res, 200, { results, count: results.length, ...(truncated ? { truncated: true } : {}) });
        return true;
      }

      // Single-item form — unchanged shape/behavior from before the batch form existed.
      const alias = typeof body.alias === 'string' ? body.alias.trim() : '';
      const rawCode = typeof body.code === 'string' ? body.code : '';
      const wait = deps.rateLimit?.('mutation') ?? 0;
      if (wait > 0) { sendThrottled(res, wait, 'mutation', deps.audit, remote, alias || undefined); return true; }
      const result = await doCompleteLogin(alias, rawCode, now, deps, remote);
      if (!result.ok) { send(res, result.status, { error: result.error }); return true; }
      send(res, 200, { alias: result.alias, status: 'added', expires_at: new Date(result.expiresAt).toISOString() });
      return true;
    }

    // GET /admin/accounts — persisted metadata + live pool status (#599).
    if (urlPath === '/admin/accounts') {
      if (method !== 'GET') { send(res, 405, { error: 'Method not allowed (use GET)' }); return true; }
      const records = await (deps.listAccounts ?? defaultListAccounts)();
      const live = deps.poolStatus?.() ?? null;
      const accounts = records.map((r) => {
        const l = live?.get(r.alias);
        const grant = grantAge(r.grantedAt, now);
        return {
          alias: r.alias,
          scopes: r.scopes,
          expires_in_ms: Math.max(0, r.expiresAt - now),
          granted_at: r.grantedAt ?? null,
          grant_age_days: grant.ageDays,
          grant_level: grant.level,
          refresh_wall_at: grant.wallAt,
          // From the record (written with the seat's last token refresh), so
          // it is known without a live pool entry.
          organization_id: r.organizationId ?? null,
          // Identity from the record (grant-time OAuth profile); the live
          // block below repeats it when the seat is in the running pool.
          account_id: (r as { accountId?: string }).accountId ?? null,
          account_email: maskEmail((r as { accountEmail?: string }).accountEmail),
          // Inline the running pool's live status when this account is in it.
          ...(l ? {
            util5h: l.util5h,
            util7d: l.util7d,
            ...(l.has5hWindow !== undefined ? { has_5h_window: l.has5hWindow } : {}),
            // The reading's age and its window's reset, so `rejected` says
            // since when and until when — the same fields GET /accounts has
            // carried since #1032 and #1232; this surface dropped them.
            last_observed_at: l.lastObservedAt ?? null,
            util_age_ms: l.utilAgeMs ?? null,
            reset_at: l.resetAt ?? null,
            reset_in_ms: l.resetInMs ?? null,
            reset_7d_at: l.reset7dAt ?? null,
            reset_7d_in_ms: l.reset7dInMs ?? null,
            ...(l.organizationId ? { organization_id: l.organizationId } : {}),
            shares_window_with: l.sharesWindowWith ?? [],
            same_account_as: l.sameAccountAs ?? l.sharesWindowWith ?? [],
            ...(l.accountId ? { account_id: l.accountId } : {}),
            ...(l.accountEmail ? { account_email: l.accountEmail } : {}),
            ...(l.rateLimitTier ? { rate_limit_tier: l.rateLimitTier } : {}),
            ...(l.seatTier ? { seat_tier: l.seatTier } : {}),
            reading_from: l.readingFrom ?? null,
            claim: l.claim,
            status: l.status,
            action: l.action ?? 'none',
            request_count: l.requestCount,
            rejected_count: l.rejectedCount ?? 0,
            last_rejected_at: l.lastRejectedAt ?? null,
            parked_buckets: l.parkedBuckets ?? [],
            consecutive_auth_failures: l.consecutiveAuthFailures,
          } : {}),
        };
      });
      send(res, 200, {
        accounts,
        count: accounts.length,
        // Live util/claim/status is inlined above when the pool is active;
        // single-account mode has no pool, so point at the pool view instead.
        ...(live ? {} : { note: 'live rate-limit / utilization is at GET /accounts when pool mode is active' }),
      });
      return true;
    }

    // DELETE /admin/accounts/<alias>
    if (isAccountDelete) {
      const alias = decodeURIComponent(urlPath.slice(ACCOUNTS_PREFIX.length));
      const removed = await removeAccount(alias); // validates alias internally
      if (removed) await deps.onAccountsChanged?.();
      deps.audit?.({ action: 'account_remove', ok: removed, status: removed ? 200 : 404, alias, remote });
      send(res, removed ? 200 : 404, { alias, removed });
      return true;
    }

    // Named keys (dario#1318). Every route below edits the store the proxy
    // authenticates from; the secret appears in exactly one response and is
    // never stored, listed or logged.
    if (urlPath === '/admin/keys' || keyName !== null) {
      const store = deps.keys ?? null;
      if (!store) {
        send(res, 404, { error: 'named keys are off on this proxy', hint: 'start without --no-keys / DARIO_KEYS=0' });
        return true;
      }
      if (store.error) {
        send(res, 503, { error: `keys file unreadable: ${store.error}`, path: store.path });
        return true;
      }

      // GET /admin/keys — every key, hashes excluded.
      if (urlPath === '/admin/keys' && method === 'GET') {
        const keys = store.list(now);
        send(res, 200, { keys, count: keys.length, path: store.path });
        return true;
      }

      // POST /admin/keys  { name, seat?, models?, expires?, claude_code_only? }: the secret, once.
      if (urlPath === '/admin/keys' && method === 'POST') {
        const body = await readJsonBody(req);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!KEY_NAME_RE.test(name)) {
          send(res, 400, { error: 'invalid or missing "name": letters, digits, _ - . only, up to 64, starting with a letter or digit' });
          return true;
        }
        const seat = typeof body.seat === 'string' && body.seat.trim() ? body.seat.trim() : undefined;
        const models = Array.isArray(body.models)
          ? body.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim())
          : typeof body.models === 'string' ? body.models.split(',').map((m) => m.trim()).filter(Boolean) : undefined;
        let expiresAt: number | undefined;
        if (typeof body.expires === 'string' && body.expires.trim()) {
          const parsed = parseExpiry(body.expires, now);
          if (parsed === null) { send(res, 400, { error: 'invalid "expires": use 30d, 12h, 2w, or an ISO date' }); return true; }
          expiresAt = parsed;
        }
        let budget: KeyBudget | undefined;
        try { budget = budgetFromBody(body); } catch (err) { send(res, 400, { error: (err as Error).message }); return true; }
        let effort: KeyEffort | undefined;
        if (body.effort !== undefined && body.effort !== null) {
          if (!isKeyEffort(body.effort)) { send(res, 400, { error: `invalid "effort": one of ${KEY_EFFORT_VALUES.join(', ')}` }); return true; }
          effort = body.effort;
        }
        if (body.claude_code_only !== undefined && typeof body.claude_code_only !== 'boolean') {
          send(res, 400, { error: 'invalid "claude_code_only": true or false' });
          return true;
        }
        const claudeCodeOnly = body.claude_code_only === true || undefined;
        try {
          const made = store.mutate((file) => createKey(file, name, { seat, models, expiresAt, budget, effort, claudeCodeOnly, now }));
          deps.audit?.({ action: 'key_create', ok: true, status: 201, key: made.record.name, remote, detail: seat ? `seat=${seat}` : undefined });
          send(res, 201, { key: publicKey(made.record, now), secret: made.secret, note: 'the secret is shown once and is not stored' });
        } catch (err) {
          const message = (err as Error).message;
          const status = /already exists/.test(message) ? 409 : 400;
          deps.audit?.({ action: 'key_create', ok: false, status, key: name, remote });
          send(res, status, { error: message });
        }
        return true;
      }

      if (urlPath === '/admin/keys') { send(res, 405, { error: 'Method not allowed (use GET or POST)' }); return true; }

      if (!KEY_NAME_RE.test(keyName!)) { send(res, 400, { error: 'invalid key name' }); return true; }

      // POST /admin/keys/<name>/rotate — a new secret under the same name; the old one stops at once.
      if (isKeyRotate) {
        if (method !== 'POST') { send(res, 405, { error: 'Method not allowed (use POST)' }); return true; }
        const rotated = store.mutate((file) => rotateKey(file, keyName!, now));
        deps.audit?.({ action: 'key_rotate', ok: rotated !== null, status: rotated ? 200 : 404, key: keyName!, remote });
        if (!rotated) { send(res, 404, { error: `no key named "${keyName}"` }); return true; }
        send(res, 200, { key: publicKey(rotated.record, now), secret: rotated.secret, note: 'the secret is shown once and is not stored' });
        return true;
      }

      // POST /admin/keys/<name>/budget  { budget_usd_per_day?, budget_tokens_per_day? } — both absent/null clears.
      if (isKeyBudget) {
        if (method !== 'POST') { send(res, 405, { error: 'Method not allowed (use POST)' }); return true; }
        const body = await readJsonBody(req);
        let budget: KeyBudget | undefined;
        try { budget = budgetFromBody(body); } catch (err) { send(res, 400, { error: (err as Error).message }); return true; }
        const updated = store.mutate((file) => setKeyBudget(file, keyName!, budget ?? null));
        deps.audit?.({ action: 'key_budget', ok: updated !== null, status: updated ? 200 : 404, key: keyName!, remote, detail: budget ? JSON.stringify(budget) : 'cleared' });
        if (!updated) { send(res, 404, { error: `no key named "${keyName}"` }); return true; }
        send(res, 200, { key: publicKey(updated, now) });
        return true;
      }

      // POST /admin/keys/<name>/effort  { effort: "low" | ... | "max" | null }; null or absent clears.
      if (isKeyEffortRoute) {
        if (method !== 'POST') { send(res, 405, { error: 'Method not allowed (use POST)' }); return true; }
        const body = await readJsonBody(req);
        let effort: KeyEffort | null = null;
        if (body.effort !== undefined && body.effort !== null) {
          if (!isKeyEffort(body.effort)) { send(res, 400, { error: `invalid "effort": one of ${KEY_EFFORT_VALUES.join(', ')}` }); return true; }
          effort = body.effort;
        }
        const updated = store.mutate((file) => setKeyEffort(file, keyName!, effort));
        deps.audit?.({ action: 'key_effort', ok: updated !== null, status: updated ? 200 : 404, key: keyName!, remote, detail: effort ?? 'cleared' });
        if (!updated) { send(res, 404, { error: `no key named "${keyName}"` }); return true; }
        send(res, 200, { key: publicKey(updated, now) });
        return true;
      }

      // DELETE /admin/keys/<name> — revoked, kept for the list.
      if (isKeyRevoke) {
        const revoked = store.mutate((file) => revokeKey(file, keyName!));
        deps.audit?.({ action: 'key_revoke', ok: revoked, status: revoked ? 200 : 404, key: keyName!, remote });
        send(res, revoked ? 200 : 404, { name: keyName, revoked });
        return true;
      }
    }

    send(res, 405, { error: 'Method not allowed' });
    return true;
  } catch (err) {
    // doStartLogin/doCompleteLogin catch their own failure modes (invalid
    // alias, failed token exchange) and return a result instead of throwing —
    // this remains as the backstop for readJsonBody (oversized / malformed
    // bodies) and removeAccount's alias validation.
    send(res, 400, { error: (err as Error).message });
    return true;
  }
}

/** Test-only: clear the pending-login map between cases. */
export function _resetAdminStateForTest(): void {
  pendingLogins.clear();
  pendingCodexLogins.clear();
}
