/**
 * Account pool — rate limit tracking, headroom routing, failover.
 *
 * Activated automatically when `~/.dario/accounts/` contains any account
 * (one is enough — dario#618). Login-only dario (`~/.dario/credentials.json`,
 * no accounts/ entries) keeps the same code path it has always had.
 */
import { createHash, randomUUID } from 'node:crypto';

/**
 * Compute a stable stickiness key from the text that names a conversation
 * (stickyKeyForBody chooses it). Empty / whitespace-only inputs return null
 * so callers bypass stickiness on unhashable requests.
 *
 * Uses SHA-256 truncated to 16 hex chars (64 bits) — plenty of collision
 * headroom for a pool of at most a few hundred active conversations per
 * proxy instance, and small enough to log without spam.
 */
export function computeStickyKey(firstUserMessage: string | null | undefined): string | null {
  const trimmed = (firstUserMessage ?? '').trim();
  if (trimmed.length === 0) return null;
  return createHash('sha256').update(trimmed).digest('hex').slice(0, 16);
}

/**
 * The session id in a request's `metadata.user_id`, or null. Claude Code
 * names its session there in one of two forms: a JSON object (device_id,
 * account_uuid, session_id), or the string
 * `user_<hash>_account_<uuid>_session_<uuid>` that consumerFromBody
 * (analytics.ts) reads too. Any other value, an opaque end-user id included,
 * names no session.
 */
function clientSessionId(body: Record<string, unknown>): string | null {
  const meta = body.metadata;
  const userId = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).user_id : undefined;
  if (typeof userId !== 'string') return null;
  let session: unknown = userId.match(/^user_[0-9a-f]+_account_[0-9a-f-]+_session_(.+)$/i)?.[1];
  if (session === undefined) {
    try { session = (JSON.parse(userId) as { session_id?: unknown } | null)?.session_id; } catch { return null; }
  }
  return typeof session === 'string' && session.trim().length > 0 ? session : null;
}

/** The first text of a request's first user message: its string content, or its first text block. */
function firstUserMessageText(body: Record<string, unknown>): string {
  const messages = body.messages as Array<{ role?: string; content?: unknown }> | undefined;
  if (!Array.isArray(messages)) return '';
  const userMsg = messages.find(m => m.role === 'user');
  if (!userMsg) return '';
  if (typeof userMsg.content === 'string') return userMsg.content;
  if (Array.isArray(userMsg.content)) {
    const textBlock = (userMsg.content as Array<{ type?: string; text?: string }>).find(b => b.type === 'text');
    return textBlock?.text ?? '';
  }
  return '';
}

/**
 * The key a request's seat binding is kept under. `body` is the request in
 * Messages shape; `sent` is the body the client sent, when `body` is a
 * translation of it: a chat request turned into a Messages one has lost its
 * metadata, and the session is named there.
 *
 * A request that names its session (clientSessionId) is keyed on the session:
 * every turn of it carries the same id, and two sessions never share one.
 * The first user message cannot tell Claude Code's sessions apart. Its first
 * text block there can be a `<system-reminder>` that is the same bytes in
 * every session (the user's CLAUDE.md), with the prompt in a later block, so
 * all of them hashed to one key and followed one binding (dario#2226).
 *
 * A request that names no session is keyed on its first user message, which
 * a multi-turn conversation repeats on every turn. Null when there is neither,
 * so the caller bypasses stickiness.
 */
export function stickyKeyForBody(body: Record<string, unknown>, sent: Record<string, unknown> = body): string | null {
  const session = clientSessionId(sent);
  if (session === null) return computeStickyKey(firstUserMessageText(body));
  // The byte 0xff is in no UTF-8 text, so no first user message, whatever it
  // says, is hashed from the bytes a session id is.
  return createHash('sha256').update(Buffer.from([0xff])).update(session).digest('hex').slice(0, 16);
}

export interface AccountIdentity {
  deviceId: string;
  accountUuid: string;
  sessionId: string;
}

export interface RateLimitSnapshot {
  status: string;
  util5h: number;
  util7d: number;
  /**
   * Whether the seat has a five-hour window, as its own responses show: true
   * when the response carried a `5h-utilization`, `5h-status` or `5h-reset`
   * header, false when it carried one of the same three for the weekly window
   * and none for the five-hour one, absent when it named neither window.
   * A verified Ultra account has no five-hour limit and answers with the
   * weekly headers alone (dario#1893). `util5h` is 0 in all three cases, so
   * this is what tells a window the seat does not have from one it has not
   * used.
   */
  has5h?: boolean;
  /**
   * Per-model 7-day utilization buckets — Anthropic carves separate
   * weekly windows for some model families. As of 2026-04-25 the live
   * API emits `anthropic-ratelimit-unified-7d_sonnet-utilization` on
   * Sonnet responses (corresponds to the "Sonnet only" line on the user
   * dashboard); other families do not yet have dedicated buckets but
   * the parser scans the header set generically so any future
   * `7d_<family>` header is captured automatically.
   *
   * Keyed by the family suffix as it arrived on the wire (lowercase,
   * e.g. `sonnet` / `opus` / `haiku`). Empty when no per-model headers
   * were on the response.
   */
  perModel7d: Record<string, number>;
  /**
   * Epoch SECONDS the seat's own 7-day window resets at, from
   * `anthropic-ratelimit-unified-7d-reset`; 0 when the response did not carry
   * it. Distinct from `reset`, which is the representative claim's reset (on
   * most responses the five-hour one). `expiring-first` orders seats by it:
   * capacity that expires soonest is spent first.
   */
  reset7d?: number;
  /**
   * Epoch SECONDS the seat's five-hour window resets at, from this
   * response's `anthropic-ratelimit-unified-5h-reset`; absent when it did not
   * state one. Stated whatever the representative claim, so it is the
   * five-hour reset even when `reset` is the weekly one. Not carried: the
   * reset that goes with a reading is `measured5h.reset` (dario#2000).
   */
  reset5h?: number;
  /**
   * Epoch SECONDS: the latest reset a response stated for the five-hour and
   * the 7-day window, by the window's own header or as the representative
   * reset when the claim is that window, carried across responses that state
   * none (`withKnownWindows`, dario#2000). A reading taken with no reset of
   * its own is paired with it when it falls inside the window it closes,
   * whichever of the two responses came first.
   */
  stated5hReset?: number;
  stated7dReset?: number;
  overageUtil: number;
  claim: string;
  reset: number;
  fallbackPct: number;
  updatedAt: number;
  /**
   * `retry-after` on the response, in ms, or null/undefined when absent. Read
   * for a 429 that names no exhausted window (see `exhausted`): it is the only
   * duration the upstream actually stated for that case.
   */
  retryAfterMs?: number | null;
  /**
   * Set by `markRejected`. True when the 429 itself showed a window was over —
   * a utilization at or past the 1.0 threshold on some window or bucket — so the
   * seat is parked until `reset`. False when the 429 said no such thing
   * (dario#1244 follow-up, 2026-09-08): a seat on the fleet box was parked for
   * 546 HOURS on a 429 reading `5h 0%, 7d 0%, claim unknown`, because the
   * status code alone used to decide and the stated reset was honoured
   * blindly. Such a rejection cools for `retryAfterMs` (or a minute) and stays
   * probeable. Undefined on snapshots that predate the field, which behave as
   * before (exhausted).
   */
  exhausted?: boolean;
  /** Epoch ms a non-exhausted rejection stops being ineligible. */
  cooldownUntil?: number;
  /**
   * True when the response carried an `anthropic-ratelimit-unified-credits-*`
   * header. A 429 does when the plan has no allowance for the request's model
   * and the account has no usage credits to run it on (see `isCreditsRefusal`).
   */
  creditsStated?: boolean;
  /**
   * Which per-model buckets the upstream has shown to bind which model
   * family on THIS account, learned from responses: `{ fable: ['oi'] }`. Merged
   * across readings by the pool, so a binding learned on one response holds
   * for the seat's later headroom decisions. See `WIRE_BUCKET_BINDINGS` for the
   * static seed and the evidence.
   */
  boundBuckets?: Record<string, string[]>;
  /**
   * Set by `markRejected` when the 429 named an exhausted PER-MODEL bucket
   * while the unified 5h/7d windows still had room — `['oi']` for a Pro seat
   * whose included-overage credit is spent (that is what Fable is metered on)
   * while Opus keeps serving on the same seat. Only the families those buckets
   * bind (`bucketsBindingFamily`) are kept off the seat, until
   * `parkedBucketsUntil` (epoch ms, the bucket's own reset). Carried across
   * later readings by `withParkedBuckets`: an Opus response carries no `7d_oi`
   * header, so without that the next Fable request would re-learn the same
   * 429. Absent (or past its reset) on every other snapshot.
   */
  parkedBuckets?: string[];
  parkedBucketsUntil?: number;
  /**
   * The seat's OWN windows' status — the worse of `5h-status` and `7d-status`
   * on the wire (`allowed` / `allowed_warning` / `rejected`), when the response
   * carried them. `status` is the request's verdict; on a bucket-scoped 429 the
   * two differ (`rejected` for Fable, `allowed_warning` for the seat), and the
   * operator surfaces report this one for such a seat, since it is serving.
   */
  seatStatus?: string;
  /**
   * The five-hour and seven-day utilisation as last MEASURED, each with the
   * moment it was read: set only from a response that carried that window's
   * `-utilization` header. `util5h` / `util7d` read 0 when a response omits
   * the header, which routing has always taken as room; these say whether a
   * figure was measured at all, so a weekly reset with no weekly utilisation
   * never reads as a fresh 0% (GET /usage, dario#2000). Carried across a
   * reading that did not measure the window, the newer of two kept.
   */
  measured5h?: MeasuredUtil;
  measured7d?: MeasuredUtil;
}

/** One window's utilisation as a response stated it, and when (epoch ms). */
export interface MeasuredUtil {
  util: number;
  at: number;
  /**
   * Epoch SECONDS the measured window resets at: the reset of the window this
   * reading was taken in, kept with it however later responses vary
   * (dario#2000). From the measuring response's own `5h-reset` / `7d-reset`,
   * else its representative reset when the claim is that window; or, when
   * that response stated none, a reset stated elsewhere for the window the
   * reading falls in (`withKnownWindows`). Absent when nothing has said.
   */
  reset?: number;
}

export const EMPTY_SNAPSHOT: RateLimitSnapshot = {
  status: 'unknown',
  util5h: 0,
  util7d: 0,
  perModel7d: {},
  overageUtil: 0,
  claim: 'unknown',
  reset: 0,
  fallbackPct: 0,
  updatedAt: 0,
};

/** Freshness of an account's utilisation reading — see `utilFreshness`. */
export interface UtilFreshness {
  /** When util5h/util7d were last observed, epoch ms; null if never. */
  lastObservedAt: number | null;
  /** Age of that reading in ms; null if never observed. */
  utilAgeMs: number | null;
}

/**
 * Derive how old an account's utilisation reading is (dario#1032).
 *
 * `util5h` / `util7d` are a SNAPSHOT of the last response the account served.
 * They do not tick on their own, and nothing refreshes them while an account is
 * parked (rejected, or in auth cooldown) — so they stay frozen at whatever they
 * read at the moment it was parked. The pool does return parked accounts to
 * service on its own and the value corrects itself when it does, which is what
 * makes this a REPORTING problem rather than a routing one: the payload carried
 * no timestamp, so no consumer could tell a current reading from one frozen
 * minutes ago, and a dashboard rendered "5-hour window full" for an account
 * that had since reset and was free.
 *
 * `updatedAt` was already on the snapshot; it was simply never surfaced. An
 * `updatedAt` of 0 is EMPTY_SNAPSHOT's "never observed", which must report as
 * null rather than as an age of ~56 years since epoch.
 */
export function utilFreshness(rl: RateLimitSnapshot, now: number): UtilFreshness {
  const lastObservedAt = rl.updatedAt || null;
  return {
    lastObservedAt,
    utilAgeMs: lastObservedAt === null ? null : Math.max(0, now - lastObservedAt),
  };
}

/** When an account's rate-limit window rolls over — see `rateLimitWindow`. */
export interface RateLimitWindow {
  /**
   * Epoch ms the window resets at, from `anthropic-ratelimit-unified-reset`;
   * null when no response on this account has stated one.
   */
  resetAt: number | null;
  /** Ms until that reset, floored at 0 once it has passed; null when unknown. */
  resetInMs: number | null;
}

/**
 * The reset moment of the window an account's last reading was measured
 * against (dario#1244). The snapshot has carried `reset` since the header was
 * first parsed and routing has expired rejections on it since #1232, but no
 * operator surface showed it: a seat read `status: rejected` with nothing
 * saying until when, and `requestCount: 0` beside it (a 429 serves nothing,
 * so the attempt was never counted) made the rejection look like one dario
 * had made up. For a `rejected` seat this is when the rejection lifts; for
 * an `allowed` one, when its representative window rolls. The header is
 * epoch SECONDS; both fields here are milliseconds, like `expiresInMs` and
 * `utilAgeMs`.
 */
export function rateLimitWindow(rl: RateLimitSnapshot, now: number): RateLimitWindow {
  if (!(rl.reset > 0)) return { resetAt: null, resetInMs: null };
  const resetAt = rl.reset * 1000;
  return { resetAt, resetInMs: Math.max(0, resetAt - now) };
}

/** When an account's own 7-day window rolls over, see `weeklyWindow`. */
export interface WeeklyWindow {
  /**
   * Epoch ms the 7-day window resets at, from
   * `anthropic-ratelimit-unified-7d-reset`; null when the snapshot holds none.
   */
  reset7dAt: number | null;
  /** Ms until that reset, floored at 0 once it has passed; null when unknown. */
  reset7dInMs: number | null;
}

/**
 * The 7-day reset held in the snapshot (dario#2000), apart from
 * `rateLimitWindow`, which is the representative claim's reset.
 * `updateRateLimits` can keep `reset7d` from an earlier reading while `util7d`
 * comes from the incoming one, so the two are not always from one response.
 * Milliseconds, like `rateLimitWindow`.
 */
export function weeklyWindow(rl: RateLimitSnapshot, now: number): WeeklyWindow {
  const reset7dAt = (rl.reset7d ?? 0) * 1000;
  if (!(reset7dAt > 0)) return { reset7dAt: null, reset7dInMs: null };
  return { reset7dAt, reset7dInMs: Math.max(0, reset7dAt - now) };
}

/**
 * One line for a log or a doctor row:
 * `5h 104%, 7d 25%, claim five_hour, resets in 37m`.
 */
export function describeRateLimitSnapshot(rl: RateLimitSnapshot, now: number = Date.now()): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const { resetInMs } = rateLimitWindow(rl, now);
  const reset = resetInMs === null ? 'no reset stated'
    : resetInMs === 0 ? 'window already rolled'
    : `resets in ${formatDurationMs(resetInMs)}`;
  return `5h ${fiveHourText(rl)}, 7d ${pct(rl.util7d)}, claim ${rl.claim}, ${reset}`;
}

/** The five-hour figure for a listing or a log line: a percentage, or `none` for a seat with no five-hour window. */
export function fiveHourText(rl: Pick<RateLimitSnapshot, 'util5h' | 'has5h'>): string {
  return rl.has5h === false ? 'none' : `${Math.round(rl.util5h * 100)}%`;
}

/**
 * The log line for a 429 as `markRejected` classified it: an exhausted window
 * parks the seat until its reset; anything else cools briefly and says which
 * stated reset was NOT honoured, so the operator can see the reading dario
 * declined to act on.
 */
/** `th***@example.com` — enough to recognise an account by eye, never the whole address on a listing or a log. */
export function maskEmail(email: string | null | undefined): string | null {
  if (typeof email !== 'string' || !email.includes('@')) return null;
  const [user, domain] = email.split('@', 2);
  return `${(user ?? '').slice(0, 2)}***@${domain ?? ''}`;
}

export function describeRejection(rl: RateLimitSnapshot, now: number = Date.now()): string {
  if (isBucketScopedRejection(rl)) {
    const buckets = (rl.parkedBuckets ?? []).map((b) => `7d_${b}`).join(', ');
    const families = familiesBoundToBuckets(rl, rl.parkedBuckets ?? []);
    const who = families.length > 0 ? families.join('/') : 'the families it binds';
    return `${describeRateLimitSnapshot(rl, now)} — ${buckets} exhausted: ${who} parked on this seat until it rolls, other families still served`;
  }
  if (rl.exhausted !== false) return `${describeRateLimitSnapshot(rl, now)} — parked until the window rolls`;
  const { resetInMs } = rateLimitWindow(rl, now);
  const stated = resetInMs === null ? 'no reset stated' : `stated reset in ${formatDurationMs(resetInMs)} not honoured`;
  const cool = Math.max(0, (rl.cooldownUntil ?? now) - now);
  return `429 without an exhausted window (5h ${fiveHourText(rl)}, 7d ${Math.round(rl.util7d * 100)}%, claim ${rl.claim}; ${stated}) — cooling ${formatDurationMs(cool)}, seat stays probeable`;
}

/** The log line for a credits refusal: the seat keeps serving, so it names the family that does not. */
export function describeCreditsRefusal(rl: RateLimitSnapshot, family: string): string {
  return `usage credits are required for ${family} and the account has none to use; ${family} cooling ${formatDurationMs(rl.retryAfterMs ?? NON_WINDOW_REJECTION_COOLDOWN_MS)} on this seat, other families still served`;
}

function formatDurationMs(ms: number): string {
  const totalMins = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/**
 * For every seat, the other aliases that are the SAME Anthropic account —
 * one subscription under several aliases (dario#1244).
 *
 * Identity, not inference. The first version of this keyed seats on
 * `claim@reset` — "two independent windows all but never share a reset
 * second". They do: Anthropic aligns the five-hour reset to a 20-minute grid
 * (dario#1263 — two demonstrably different accounts, both resetting at
 * exactly :40:00), so a five-hour window has 15 possible reset seconds and a
 * pool of 18 seats is GUARANTEED collisions. That heuristic told an operator
 * seven independent colleagues were one subscription. `accountId` is the
 * account uuid the OAuth grant belongs to (accounts.ts, `fetchOAuthProfile`);
 * two seats with the same one are the same account, full stop, and two
 * seats without one are simply not yet identified — never guessed.
 */
export function accountPeers(accounts: readonly PoolAccount[]): Map<string, string[]> {
  const byId = new Map<string, string[]>();
  for (const a of accounts) {
    if (!a.accountId) continue;
    const list = byId.get(a.accountId);
    if (list) list.push(a.alias); else byId.set(a.accountId, [a.alias]);
  }
  const out = new Map<string, string[]>();
  for (const a of accounts) {
    out.set(a.alias, a.accountId ? (byId.get(a.accountId) ?? []).filter((alias) => alias !== a.alias) : []);
  }
  return out;
}

/**
 * How many accounts the pool really has: each identified account once, and
 * each seat not yet identified as its own (nothing says otherwise).
 */
export function distinctAccounts(accounts: readonly PoolAccount[]): number {
  const ids = new Set<string>();
  let unidentified = 0;
  for (const a of accounts) {
    if (a.accountId) ids.add(a.accountId); else unidentified++;
  }
  return ids.size + unidentified;
}

export interface PoolAccount {
  alias: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  identity: AccountIdentity;
  rateLimit: RateLimitSnapshot;
  requestCount: number;
  /**
   * Upstream 429s this account has answered. `requestCount` counts requests
   * the account SERVED, and a 429 served nothing — so a seat parked on its
   * first attempt read `requestCount: 0` next to `status: rejected`, as if
   * dario had rejected a seat it never called (dario#1244). This is the field
   * that says it was tried.
   */
  rejectedCount: number;
  /** Epoch ms of the most recent 429 on this account; undefined if never. */
  lastRejectedAt?: number;
  /**
   * Model families the upstream refused this seat for want of usage credits
   * (see `isCreditsRefusal`), each with the epoch ms it may be asked again.
   * The seat's own windows, and every other family, are unaffected.
   */
  familyCooldowns?: Record<string, number>;
  /**
   * The Anthropic account uuid behind this seat's token, from the OAuth
   * profile at grant time (accounts.ts). The one fact that says whether two
   * aliases are one subscription (dario#1244, #1263). Undefined until the
   * seat's record carries it — a record from before this field is filled in
   * by its next token refresh.
   */
  accountId?: string;
  /** Email on that account, for the operator's eye; masked on every listing. */
  accountEmail?: string;
  /** `organization.rate_limit_tier` / `seat_tier` from the same profile, when stated. */
  rateLimitTier?: string;
  seatTier?: string;
  /**
   * The Anthropic organization behind this seat's token, from the
   * `anthropic-organization-id` response header: learned on the first
   * response the seat serves, written to its record with the next token
   * refresh (dario#1244 — a reading that surprises you is usually a token on
   * an organization other than the one whose usage page you are looking at).
   * Undefined until seen.
   */
  organizationId?: string;
  /**
   * Set when the current reading came from a peer instance (pool-sync.ts):
   * that instance's id. Cleared by the next reading this instance takes
   * itself. A seat parked on a peer's 429 shows `rejected` with
   * `rejectedCount` unchanged — the 429 was the peer's — and this says so.
   */
  adoptedFrom?: string;
  /** Epoch ms of the OAuth grant (refresh-grant.ts); undefined when unknown. */
  grantedAt?: number;
  /**
   * Auth-failure cool-down (dario#234). Set when an upstream returns
   * 401/403 or an `authentication_error` / `permission_error` /
   * `invalid_grant` body — tokens are server-invalidated and the
   * selector should route around this account until either:
   *   (a) a successful request on this account clears the cool-down, or
   *   (b) the cool-down window expires
   *
   * Without this, the selector keeps picking the dead account because
   * 401 responses don't include rate-limit headers, so headroom math
   * sees a healthy idle account. Reproed live with a stale `login`
   * back-fill against an OAuth-derived account: pool routed every
   * request to the dead login and never tried the healthy peer.
   */
  lastAuthFailureAt?: number;
  consecutiveAuthFailures: number;
}

/**
 * Cool-down schedule after auth failures. First failure: 60s. Each
 * consecutive failure doubles the window up to 30 minutes. Cleared
 * by any successful response on the same account. Numbers are tunable
 * — the shape is the design.
 */
const AUTH_COOLDOWN_BASE_MS = 60 * 1000;
const AUTH_COOLDOWN_MAX_MS = 30 * 60 * 1000;

export function authCooldownMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return 0;
  const ms = AUTH_COOLDOWN_BASE_MS * Math.pow(2, consecutiveFailures - 1);
  return Math.min(ms, AUTH_COOLDOWN_MAX_MS);
}

export function isInAuthCooldown(account: PoolAccount, now: number = Date.now()): boolean {
  if (!account.lastAuthFailureAt || account.consecutiveAuthFailures <= 0) return false;
  const cooldown = authCooldownMs(account.consecutiveAuthFailures);
  return now - account.lastAuthFailureAt < cooldown;
}

/**
 * How long before a token's stated expiry the router stops trusting it. A
 * request selected at T must still be valid when it reaches Anthropic.
 */
export const TOKEN_EXPIRY_MARGIN_MS = 30_000;

/** Why the router cannot serve a request from an account. */
export type AccountIneligibility = 'rate-limited' | 'token-expired' | 'auth-cooldown';

/**
 * The single answer to "can the router serve a request from this account, and
 * if not, why not?" (dario#1030).
 *
 * This predicate was inline at four sites in this file and had been
 * re-implemented, as a SUBSET, by a fifth reader in health-response.ts — which
 * filtered on auth-cooldown alone. A pool whose tokens had all expired, or
 * whose accounts were all rate-limited, therefore reported `healthy` /
 * `authenticated: true` on /health while every request it served failed. That
 * is the exact case /health exists to catch: a monitor watching it sees
 * nothing, and `dario doctor` reads the same derivation.
 *
 * It returns the REASON rather than a boolean because the surfaces want to say
 * why — /health's `expiresIn` line, the 503 body, and doctor's routing row all
 * need to name the failure, and a boolean forces each of them to re-derive it
 * and drift again.
 */
/**
 * Has the window that produced a `rejected` reading rolled over?
 *
 * A rejection is a verdict with an expiry date: `anthropic-ratelimit-unified-reset`
 * names the moment the window that refused the request resets. Past it, the old
 * reading says nothing about the account any more.
 *
 * This matters because a rejected account is filtered out of `select()`, so it
 * is sent no further requests, so `updateRateLimits` never runs for it and its
 * snapshot never refreshes. The only routes back into rotation were the
 * all-exhausted fallback in `select()` and a proxy restart. Observed on the
 * fleet box (2026-09-06): one seat sat parked on a 106% five-hour reading while
 * a second subscription carried every request, and it would have stayed parked
 * past its own reset for as long as the other seat held out.
 *
 * `reset` is epoch SECONDS — the header's own unit, the same one `formatReset`
 * scales — so it is converted here. A snapshot with no reset (0) keeps its
 * rejection: with no stated rollover there is nothing to expire, and guessing
 * would push a genuinely throttled account back into rotation.
 */
export function rateLimitWindowPassed(rl: RateLimitSnapshot, now: number = Date.now()): boolean {
  // A rejection that named no exhausted window is over when its cool-down is:
  // the stated reset was never this seat's window (see RateLimitSnapshot.exhausted).
  if (rl.exhausted === false) return !(rl.cooldownUntil !== undefined && now < rl.cooldownUntil);
  return rl.reset > 0 && rl.reset * 1000 <= now;
}

/**
 * The status string the operator-facing surfaces report for one account —
 * `GET /accounts` and `GET /admin/accounts`, which must agree with each other
 * and with what routing actually does.
 *
 * Auth cool-down outranks the rate-limit reading: a 401 streak is both the more
 * urgent fact and the one the rate-limit headers cannot describe, since 401
 * responses carry none. An expired rejection degrades to `unknown` rather than
 * `allowed` — the window rolled over, but nothing has measured the account
 * since, and reporting `allowed` would assert a serving capacity no request has
 * demonstrated. `unknown` is what a never-used account already reports, which is
 * exactly the state this is: no current observation.
 */
export function reportedAccountStatus(account: PoolAccount, now: number = Date.now()): string {
  if (isInAuthCooldown(account, now)) return 'auth-cooldown';
  if (account.rateLimit.status === 'rejected' && rateLimitWindowPassed(account.rateLimit, now)) return 'unknown';
  // A bucket-scoped rejection is one family's verdict; the seat is serving the
  // rest, and its status is its own windows' reading (or unobserved).
  if (isBucketScopedRejection(account.rateLimit)) return account.rateLimit.seatStatus ?? 'unknown';
  return account.rateLimit.status;
}

export function accountIneligibility(
  account: PoolAccount,
  now: number = Date.now(),
  family?: string | null,
): AccountIneligibility | null {
  // A rejection outlives its own window unless it is allowed to expire:
  // nothing refreshes a parked account's snapshot, because being parked is
  // what stops it being sent requests. A rejection scoped to per-model
  // buckets keeps only the families they bind off the seat; with no family
  // to ask about (the seat-level surfaces) it is not a seat-wide rejection.
  if (account.rateLimit.status === 'rejected' && !rateLimitWindowPassed(account.rateLimit, now)) {
    if (!isBucketScopedRejection(account.rateLimit)) return 'rate-limited';
    if (familyParkedOnBuckets(account.rateLimit, family, now)) return 'rate-limited';
  } else if (familyParkedOnBuckets(account.rateLimit, family, now)) {
    // The seat served something since (an Opus 200 replaced the reading) and
    // the parked buckets were carried forward: still off for this family.
    return 'rate-limited';
  }
  if (familyCoolingUntil(account, family, now) !== null) return 'rate-limited';
  if (account.expiresAt <= now + TOKEN_EXPIRY_MARGIN_MS) return 'token-expired';
  if (isInAuthCooldown(account, now)) return 'auth-cooldown';
  return null;
}

/** Boolean form of `accountIneligibility` — the router's eligibility filter. */
export function isAccountEligible(account: PoolAccount, now: number = Date.now(), family?: string | null): boolean {
  return accountIneligibility(account, now, family) === null;
}

/**
 * A rejection whose only exhausted reading was a per-model bucket (see
 * `RateLimitSnapshot.parkedBuckets`): the seat itself has room, one family
 * does not.
 */
export function isBucketScopedRejection(rl: RateLimitSnapshot): boolean {
  return rl.status === 'rejected' && rl.exhausted !== false && (rl.parkedBuckets?.length ?? 0) > 0;
}

/** The buckets still parking families on this snapshot right now. */
export function activeParkedBuckets(rl: RateLimitSnapshot, now: number = Date.now()): string[] {
  if (!rl.parkedBuckets || rl.parkedBuckets.length === 0) return [];
  if (rl.parkedBucketsUntil === undefined || rl.parkedBucketsUntil <= now) return [];
  return rl.parkedBuckets;
}

/**
 * Is `family` kept off this seat by a parked per-model bucket? False with no
 * family: the buckets are per family, and a caller with none to name is asking
 * about the seat, which those buckets do not park.
 */
export function familyParkedOnBuckets(rl: RateLimitSnapshot, family: string | null | undefined, now: number = Date.now()): boolean {
  if (!family) return false;
  const parked = activeParkedBuckets(rl, now);
  if (parked.length === 0) return false;
  return bucketsBindingFamily(rl, family).some((b) => parked.includes(b));
}

/**
 * Whether a response said nothing about the seat's limits. An upstream
 * failure (a 529, a 500, a 401) carries no rate-limit header: it parses to
 * zeros, which are no reading of a seat, least of all of an empty one.
 */
export function namesNoLimit(s: RateLimitSnapshot): boolean {
  return s.has5h === undefined && s.status === 'unknown' && s.claim === 'unknown' && s.reset === 0
    && s.util5h === 0 && s.util7d === 0 && s.overageUtil === 0 && Object.keys(s.perModel7d).length === 0;
}

/** `next` with the parked buckets `prev` still holds carried forward (see `RateLimitSnapshot.parkedBuckets`). */
export function withParkedBuckets(prev: RateLimitSnapshot, next: RateLimitSnapshot, now: number = Date.now()): RateLimitSnapshot {
  // A reading that MEASURED a parked bucket below the threshold is that bucket's
  // own answer: it has room again before its stated reset (a limit reset on the
  // account, a plan upgrade), so its park lifts. A reading without the bucket's
  // header (an Opus 200 carries no 7d_oi) says nothing about it and keeps it.
  // Fleet box, 2026-09-22: pro1's oi was reset by the operator; a pinned Fable
  // 200 read 7d_oi 0.0 allowed, and the park still held Fable off pro1 until the
  // 429's reset three days out.
  const parked = activeParkedBuckets(prev, now)
    .filter((b) => !(b in next.perModel7d && next.perModel7d[b] < 0.99));
  if (parked.length === 0) return next;
  return { ...next, parkedBuckets: parked, parkedBucketsUntil: prev.parkedBucketsUntil };
}

/**
 * A seat parked on a 429 whose stated window has not rolled yet — the one
 * state the router must never re-probe: the 429 named the reset, the clock
 * has not reached it, and a probe can only 429 again. A rejection with no
 * stated reset is NOT this: with nothing to expire, asking is the only way
 * back, so it stays probeable (dario#1244).
 */
export function isParkedInLiveWindow(account: PoolAccount, now: number = Date.now(), family?: string | null): boolean {
  const rl = account.rateLimit;
  // A bucket the seat was parked on, carried past a reading that did not
  // measure it (an Opus 200, or an Opus 429 that named no exhausted window,
  // after a Fable credit 429; see withParkedBuckets): whatever the seat's
  // status says now, the bucket's reset is still ahead and a probe for a
  // family it binds can only 429 again. The bucket-scoped rejection itself is
  // decided below, where a 429 with no stated reset stays probeable.
  if (!isBucketScopedRejection(rl) && familyParkedOnBuckets(rl, family, now)) return true;
  // A non-exhausted rejection is never "parked in a live window": its reset
  // was not this seat's window, and once its cool-down passes asking is the
  // way back (the all-exhausted branch may probe it even sooner).
  if (!(rl.status === 'rejected' && rl.exhausted !== false && rl.reset > 0 && rl.reset * 1000 > now)) return false;
  // A bucket-scoped rejection parks its families, not the seat: for any
  // other family, or for no family at all, the window is not this seat's.
  if (isBucketScopedRejection(rl)) return familyParkedOnBuckets(rl, family, now);
  return true;
}

/**
 * A seat rejected by a 429 that named no exhausted window, still inside the
 * cool-down that rejection earned (see `RateLimitSnapshot.exhausted`). It is
 * deliberately NOT "parked in a live window" — the reset it stated was never
 * this seat's window — but it is equally not askable yet: the upstream said
 * retry after N, and asking sooner is the retry storm the cool-down exists to
 * prevent (dario#1264 review).
 */
export function isCoolingAfterRejection(account: PoolAccount, now: number = Date.now()): boolean {
  const rl = account.rateLimit;
  return rl.status === 'rejected' && rl.exhausted === false
    && rl.cooldownUntil !== undefined && now < rl.cooldownUntil;
}

/** Epoch ms `family` may be asked for on this seat again after a credits refusal; null when nothing holds it. */
export function familyCoolingUntil(account: PoolAccount, family: string | null | undefined, now: number = Date.now()): number | null {
  const until = family ? account.familyCooldowns?.[family] : undefined;
  return until !== undefined && now < until ? until : null;
}

/**
 * Whether the router may send this seat a request RIGHT NOW, for reasons that
 * expire on their own: an auth cool-down, a live rate-limit window, or the
 * cool-down a non-window 429 earned.
 *
 * ONE predicate, filtered on by both fallback paths (the all-exhausted branch
 * in `select()` and the mid-flight `selectExcluding()`). They carried the
 * condition inline and independently, so `isCoolingAfterRejection` was added to
 * neither — a seat that had just answered `retry-after: 17` could be retried
 * inside the same client request. Caught in review on #1264; the shape of the
 * bug is why this is a named predicate rather than two copies of a filter.
 *
 * Note this is NOT `isAccountEligible`: eligibility also refuses an expired
 * token, which no amount of waiting fixes and which these paths handle
 * separately.
 */
export function isProbeable(account: PoolAccount, now: number = Date.now(), family?: string | null): boolean {
  return !isInAuthCooldown(account, now)
    && !isParkedInLiveWindow(account, now, family)
    && !isCoolingAfterRejection(account, now)
    && familyCoolingUntil(account, family, now) === null;
}

/**
 * The operator's next step for one seat, next to `status` on both listings
 * (dario#1244 — "do I have to re-login?" should not need the docs table).
 * `wait`: the seat comes back on its own (a live rate-limit window, or a
 * single auth blip cooling down). `regrant`: an auth-failure streak, which is
 * a dead refresh token. `none`: nothing to do.
 */
export function accountAction(account: PoolAccount, now: number = Date.now()): 'none' | 'wait' | 'regrant' {
  if (isInAuthCooldown(account, now)) return account.consecutiveAuthFailures >= 2 ? 'regrant' : 'wait';
  if (isParkedInLiveWindow(account, now)) return 'wait';
  return 'none';
}

export interface PoolStatus {
  /** The routing strategy in force for new conversations. */
  strategy: PoolStrategy;
  /** Headroom at/below which a seat counts as drained (ratio). */
  headroomFloor: number;
  accounts: number;
  healthy: number;
  exhausted: number;
  totalHeadroom: number;
  bestAccount: string;
  queued: number;
}

/**
 * Pool routing strategy.
 *
 * `headroom` (default) — every selection picks the account with the most
 * headroom, spreading new conversations across all seats.
 *
 * `fill-first` — concentrate new conversations on the lexicographically-
 * first eligible account (by alias) until its headroom drops to the 2%
 * floor, then spill to the next. Two things headroom spreading can't give
 * you: primary/backup semantics (a `z-backup` seat stays untouched until
 * `a-main` is actually drained), and cache concentration (every fresh
 * conversation lands where the prompt-cache pressure already is, keeping
 * the spill seat's windows fully fresh for when they're needed). Alias
 * order is the operator's knob — name seats `1-main` / `2-overflow` to
 * pick the fill order. Sticky bindings behave identically in both modes;
 * strategy only decides where UNBOUND (new) conversations land.
 *
 * `headroom-by-plan` (opt-in): headroom, with each seat's headroom counted
 * by its plan size (see planWeight). Never the default: utilization is a
 * ratio of an account-wide budget that also carries the owner's own use, no
 * absolute capacity reaches the wire, and the window that binds (5h or 7d)
 * matters more than the plan name. A smaller plan regularly has more real
 * room than a bigger one. It is for operators who know their seats are
 * otherwise idle and want the bigger plan to carry proportionally more.
 */
export type PoolStrategy = 'headroom' | 'headroom-by-plan' | 'fill-first' | 'expiring-first';

/**
 * The weekly size of a `default_claude_max_Nx` tier where it is not N. Ultra's
 * tier id is `default_claude_max_20x`, and its week is 10 times Pro's: the 20 in
 * the id is a five-hour multiple, not the week.
 */
const WEEKLY_SIZE_BY_TIER_MULTIPLE: Readonly<Record<number, number>> = { 20: 10 };

/**
 * How much a seat's headroom counts under `headroom-by-plan`: the plan's weekly
 * size in Pro weeks, from the profile's `rate_limit_tier`. Max
 * (`default_claude_max_5x`) counts 5 and Ultra (`default_claude_max_20x`) counts
 * 10 (see WEEKLY_SIZE_BY_TIER_MULTIPLE); any other `default_claude_max_Nx`
 * counts N. Pro counts 1, and so does anything unrecognised or unknown, so a
 * seat whose plan dario cannot read is never favoured. Only the whole
 * `default_claude_max_Nx` tier name counts; a tier that merely contains
 * `max_Nx` is unrecognised.
 */
export function planWeight(rateLimitTier: string | undefined): number {
  const m = /^default_claude_max_(\d+)x$/i.exec(rateLimitTier ?? '');
  const n = m ? Number(m[1]) : 1;
  if (!Number.isFinite(n) || n < 1) return 1;
  return WEEKLY_SIZE_BY_TIER_MULTIPLE[n] ?? n;
}

/**
 * `expiring-first` — fill-first, ordered by WHEN each seat's capacity expires
 * instead of by alias: new conversations fill the seat whose 7-day window
 * resets soonest until it drains to the floor, then spill to the next-soonest.
 * Subscription capacity is use-it-or-lose-it; spending the soonest-expiring
 * first is what gets the most of it used. Fleet box, 2026-09-22: seat pro1 got
 * a fresh limit reset expiring in ~50h while login's window had ~70h left, and
 * alias-ordered fill-first kept every new conversation on login. A seat with
 * no 7d reading yet (or whose window has already rolled) goes last; ties break
 * by alias. Sticky bindings behave identically.
 */

/**
 * Resolve the pool strategy from an explicit value (CLI flag / config file,
 * already precedence-merged by the caller) with `DARIO_POOL_STRATEGY` as
 * the env fallback. Unrecognized values fall through — a typo behaves like
 * the default rather than crashing startup, matching the other resolvers
 * in this codebase (see resolveSessionRotationConfig).
 */
export function resolvePoolStrategy(
  explicit?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): PoolStrategy {
  for (const c of [explicit, env.DARIO_POOL_STRATEGY]) {
    if (typeof c !== 'string') continue;
    const s = c.trim().toLowerCase();
    if (s === 'headroom' || s === 'headroom-by-plan' || s === 'fill-first' || s === 'expiring-first') return s;
  }
  return 'headroom';
}

/**
 * One line saying where new conversations go, for every surface that names the
 * strategy (startup banner, `dario doctor`, `dario accounts list`). The running
 * strategy used to be invisible: the banner printed it only when it was NOT the
 * default, and nothing else reported it, so a deployment whose compose file
 * overrode the default ran that way unnoticed (fleet box, 2026-09-22).
 */
export function describePoolStrategy(
  strategy: PoolStrategy,
  floor: number = DEFAULT_POOL_HEADROOM_FLOOR,
  overrides: Partial<PoolHeadroomFloors> = {},
): string {
  const fiveHour = overrides.fiveHour ?? floor;
  const sevenDay = overrides.sevenDay ?? floor;
  const pct = fiveHour === sevenDay
    ? `${Math.round(fiveHour * 100)}% floor`
    : `5h ${floorPct(fiveHour)} / 7d ${floorPct(sevenDay)} floors`;
  switch (strategy) {
    case 'headroom-by-plan':
      return `headroom-by-plan: new conversations go to the seat with the most headroom counted by the plan's weekly size (Ultra counts 10, Max 5, Pro 1); ${pct}`;
    case 'fill-first':
      return `fill-first — new conversations fill the alphabetically-first seat until the ${pct}, then spill`;
    case 'expiring-first':
      return `expiring-first — new conversations fill the seat whose 7-day window resets soonest until the ${pct}, then spill`;
    default:
      return `headroom (default) — new conversations go to the seat with the most headroom; ${pct}`;
  }
}

/**
 * The strategy and floor a proxy started with no flags would run with, for
 * commands that do not run the proxy (`doctor`, `accounts list`): env first,
 * then the config file, then the defaults — the proxy's own order minus the
 * CLI flag, which only the running process knows (GET /status reports it).
 */
export function configuredPoolRouting(
  file: (PoolFloorConfig & { strategy?: string; headroomFloor?: number; headroomFloorMode?: string }) | undefined,
  env: NodeJS.ProcessEnv = process.env,
) {
  const floorCandidate = env.DARIO_POOL_HEADROOM_FLOOR ?? file?.headroomFloor;
  return {
    strategy: resolvePoolStrategy(env.DARIO_POOL_STRATEGY ?? file?.strategy, env),
    headroomFloor: resolvePoolHeadroomFloor(floorCandidate, env),
    headroomFloorExplicit: parsePoolHeadroomFloor(floorCandidate) !== null,
    // Same order as the proxy: an env value, valid or not, hides the config file's.
    headroomFloorMode: parsePoolHeadroomFloorMode(env.DARIO_POOL_HEADROOM_FLOOR_MODE ?? file?.headroomFloorMode),
    ...resolvePoolHeadroomOverrides(file, env),
  };
}

interface QueuedRequest {
  resolve: (account: PoolAccount) => void;
  reject: (error: Error) => void;
  enqueuedAt: number;
}

/**
 * Match `anthropic-ratelimit-unified-7d_<family>-utilization`. Generic on
 * `<family>` so a future `7d_opus` / `7d_haiku` (or anything Anthropic
 * adds without notice) is captured automatically. The family is
 * normalized to lowercase to match `modelFamily()` output.
 */
const PER_MODEL_7D_HEADER = /^anthropic-ratelimit-unified-7d_([a-z0-9-]+)-utilization$/i;
/** `…-7d_<bucket>-status`: `rejected` names the bucket that refused this request. */
const PER_MODEL_7D_STATUS_HEADER = /^anthropic-ratelimit-unified-7d_([a-z0-9-]+)-status$/i;
/** `…-credits-can-purchase`, `…-credits-exhausted-included`, `…-credits-has-payment-method`. */
const CREDITS_HEADER_PREFIX = 'anthropic-ratelimit-unified-credits-';

/**
 * Which wire buckets bind which model family, when the wire does not say it
 * by name. `7d_sonnet` names its family; `7d_oi` does not — it is the plan's
 * INCLUDED-OVERAGE credit, and it is what Fable's weekly allowance is metered
 * on (dario#1262):
 *
 *   - 2026-07-05, live Max account: Fable drew `representative-claim:
 *     seven_day_overage_included` at 7d 82% with `7d_oi` at 99%, served at $0;
 *     at `7d_oi` ≥ 1.0 Fable answered a hard 429 (`7d_oi-status: rejected`,
 *     `7d_oi-surpassed-threshold: 1.0`) while Opus kept serving.
 *   - 2026-09-08 (#1262): a Fable response at `7d 0.63, 7d_oi 0.98` — headroom
 *     read 0.37 against a seat two points from refusal.
 *
 * So for Fable, `oi` IS the binding weekly bucket, under a name that is not
 * "fable". This seed makes that true from the first response. Bindings for
 * other families are LEARNED per account from the wire (see
 * `parseRateLimits`): a response whose claim is `*_overage_included`, or a 429
 * whose `7d_<bucket>-status` is `rejected`, proves that bucket binds the family
 * that request was for. Nothing here maps a family to `oi` by assumption:
 * a seat drawing on included overage for Opus is bound by `oi` for Opus
 * exactly when its responses say so.
 */
export const WIRE_BUCKET_BINDINGS: Readonly<Record<string, readonly string[]>> = {
  oi: ['fable'],
};

/** Parse `retry-after`: delta-seconds or an HTTP date; null when absent or unreadable. */
export function parseRetryAfterMs(value: string | null, now: number = Date.now()): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** Union of two readings' learned bindings, per family, order-preserving. */
export function mergeBoundBuckets(
  prev: Record<string, string[]> | undefined,
  next: Record<string, string[]> | undefined,
): Record<string, string[]> | undefined {
  if (!prev) return next;
  if (!next) return prev;
  const out: Record<string, string[]> = {};
  for (const src of [prev, next]) {
    for (const [family, buckets] of Object.entries(src)) {
      const list = out[family] ?? (out[family] = []);
      for (const b of buckets) if (!list.includes(b)) list.push(b);
    }
  }
  return out;
}

/** `next` with everything the account had already learned carried forward. */
export function withBoundBuckets(prev: RateLimitSnapshot, next: RateLimitSnapshot): RateLimitSnapshot {
  const merged = mergeBoundBuckets(prev.boundBuckets, next.boundBuckets);
  return merged ? { ...next, boundBuckets: merged } : next;
}

/**
 * `next` with what the account already knew about its five-hour window, when
 * `next` names no window at all (a 5xx, or a 429 with no rate-limit headers).
 * Without it one such response would turn `5h none` back into `5h 0%` until
 * the seat's next good answer. The measurements are kept whenever `next` did
 * not state them: a response that leaves a header out does not invalidate
 * what an earlier one stated. Each measurement keeps the reset of the window
 * it was taken in (`MeasuredUtil.reset`), apart from routing's current claim
 * and reset, and a reading already paired with its reset keeps it. The latest
 * reset stated for each window is carried too (`stated5hReset`,
 * `stated7dReset`). A reading with no reset of its own takes that one, or
 * else the reset of the reading before it, and only a reset that closes the
 * window the reading falls in: never one that closes some other window.
 */
export function withKnownWindows(prev: RateLimitSnapshot, next: RateLimitSnapshot): RateLimitSnapshot {
  let out = next.has5h === undefined && prev.has5h !== undefined ? { ...next, has5h: prev.has5h } : next;
  const s5 = statedReset(next, '5h') || (prev.stated5hReset ?? 0);
  const s7 = statedReset(next, '7d') || (prev.stated7dReset ?? 0);
  if (s5 > 0) out = { ...out, stated5hReset: s5 };
  if (s7 > 0) out = { ...out, stated7dReset: s7 };
  const m5 = knownMeasurement(prev.measured5h, next.measured5h, s5, FIVE_HOUR_WINDOW_MS);
  const m7 = knownMeasurement(prev.measured7d, next.measured7d, s7, WEEK_WINDOW_MS);
  if (m5 !== next.measured5h) out = { ...out, measured5h: m5 };
  if (m7 !== next.measured7d) out = { ...out, measured7d: m7 };
  return out;
}

const FIVE_HOUR_WINDOW_MS = 5 * 60 * 60 * 1000;
const WEEK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The reset `s` states for one of the seat's windows, in epoch seconds: the
 * window's own header first, then the representative reset when the claim is
 * that window; 0 when it states none.
 */
function statedReset(s: { reset5h?: number; reset7d?: number; claim: string; reset: number }, window: '5h' | '7d'): number {
  const own = (window === '5h' ? s.reset5h : s.reset7d) ?? 0;
  if (own > 0) return own;
  return s.claim === (window === '5h' ? 'five_hour' : 'seven_day') && s.reset > 0 ? s.reset : 0;
}

/**
 * The newer of two measurements of one window, with the reset of the window it
 * was taken in. A measurement with no reset of its own takes `stated` (the
 * latest reset stated for the window), or else the previous reading's reset,
 * whichever first closes the window the measurement falls in.
 */
function knownMeasurement(prev: MeasuredUtil | undefined, next: MeasuredUtil | undefined, stated: number, windowMs: number): MeasuredUtil | undefined {
  const m = newerMeasurement(prev, next);
  if (!m || (m.reset ?? 0) > 0) return m;
  const candidates = m === next ? [stated, prev?.reset ?? 0] : [stated];
  const reset = candidates.find((r) => r > 0 && m.at >= r * 1000 - windowMs && m.at < r * 1000);
  return reset ? { ...m, reset } : m;
}

/** The later of two measurements of one window; either may be absent. */
function newerMeasurement(a: MeasuredUtil | undefined, b: MeasuredUtil | undefined): MeasuredUtil | undefined {
  if (!a) return b;
  if (!b) return a;
  return b.at >= a.at ? b : a;
}

/**
 * The usage-limit signals on a response that dario does not act on: every
 * `anthropic-ratelimit-unified-slow-*` and `-grace-*` header, or null when
 * there is none. Claude Code 2.1.325 reads them for two things it can do at a
 * limit, both asked for with `anthropic-usage-limit` on the request: `slow`,
 * a lower-priority lane that keeps a session going on the weekly limit, and
 * `extended`, a grace zone that lets a turn in progress finish. dario sends
 * neither. `text` is the pairs in name order for a log line; `key` leaves
 * the numbers out, so a line is written once per kind of signal and not once
 * per changed retry time.
 */
export function usageLimitSignals(headers: Headers): { key: string; text: string } | null {
  const prefix = 'anthropic-ratelimit-unified-';
  const entries = (typeof headers.entries === 'function')
    ? headers.entries()
    : (headers as unknown as Iterable<[string, string]>);
  const found: Array<[string, string]> = [];
  for (const [k, v] of entries as Iterable<[string, string]>) {
    const name = k.toLowerCase();
    if (!name.startsWith(prefix)) continue;
    const rest = name.slice(prefix.length);
    if (rest.startsWith('slow-') || rest.startsWith('grace-')) found.push([rest, String(v).trim()]);
  }
  if (found.length === 0) return null;
  found.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const isNumber = (v: string) => v !== '' && Number.isFinite(Number(v));
  return {
    key: found.map(([k, v]) => (isNumber(v) ? k : `${k}=${v}`)).join(','),
    text: found.map(([k, v]) => `${k}=${v}`).join(', '),
  };
}

/** Parse an Anthropic response's rate-limit headers into a snapshot. */
export function parseRateLimits(headers: Headers, family?: string | null): RateLimitSnapshot {
  const get = (key: string) => headers.get(`anthropic-ratelimit-unified-${key}`) ?? '';
  const perModel7d: Record<string, number> = {};
  const rejectedBuckets: string[] = [];
  // Iterate the full header set — `headers.get` only retrieves known
  // keys, but Anthropic can add new `7d_<family>-utilization` shapes
  // unannounced. Scanning the iterator means the parser is automatically
  // forward-compatible. Real `Headers` instances and test-side mocks
  // (which implement `.entries()` but not direct iteration) both work
  // through the explicit `.entries()` call.
  const entries = (typeof headers.entries === 'function')
    ? headers.entries()
    : (headers as unknown as Iterable<[string, string]>);
  let creditsStated = false;
  for (const [k, v] of entries as Iterable<[string, string]>) {
    if (k.toLowerCase().startsWith(CREDITS_HEADER_PREFIX)) creditsStated = true;
    const m = k.match(PER_MODEL_7D_HEADER);
    if (m && m[1]) {
      perModel7d[m[1].toLowerCase()] = parseFloat(v) || 0;
      continue;
    }
    const st = k.match(PER_MODEL_7D_STATUS_HEADER);
    if (st && st[1] && v.trim().toLowerCase() === 'rejected') rejectedBuckets.push(st[1].toLowerCase());
  }
  const claim = get('representative-claim') || 'unknown';
  // The seat's own windows, when the response names them (see `seatStatus`).
  const windowStatuses = ['5h-status', '7d-status'].map((k) => get(k).trim().toLowerCase()).filter(Boolean);
  const seatStatus = windowStatuses.length === 0 ? undefined
    : windowStatuses.includes('rejected') ? 'rejected'
      : windowStatuses.includes('allowed_warning') ? 'allowed_warning'
        : windowStatuses[0];
  // What THIS response proved about which bucket binds the request's family
  // (see WIRE_BUCKET_BINDINGS). Only with a family to attribute to, and only
  // on the wire's own say-so: an overage-included claim means the request was
  // metered on `oi`; a bucket that reports itself rejected is the one that
  // refused this family.
  let boundBuckets: Record<string, string[]> | undefined;
  if (family) {
    const bound: string[] = [];
    if (/_overage_included$/.test(claim) && perModel7d['oi'] !== undefined) bound.push('oi');
    for (const b of rejectedBuckets) if (perModel7d[b] !== undefined && !bound.includes(b)) bound.push(b);
    if (bound.length > 0) boundBuckets = { [family]: bound };
  }
  // A header that is missing and one that is empty both read ''.
  const sent = (key: string) => get(key).trim() !== '';
  const now = Date.now();
  // What this response measured, apart from the 0 a missing header reads as.
  const reset5h = parseInt(get('5h-reset'), 10) || 0;
  const reset7d = parseInt(get('7d-reset'), 10) || 0;
  const reset = parseInt(get('reset')) || 0;
  // A measurement carries the reset this response stated for its window.
  const measured = (key: string, windowReset: number): MeasuredUtil | undefined => {
    const n = parseFloat(get(key));
    return sent(key) && Number.isFinite(n) ? { util: n, at: now, ...(windowReset > 0 ? { reset: windowReset } : {}) } : undefined;
  };
  const measured5h = measured('5h-utilization', statedReset({ reset5h, claim, reset }, '5h'));
  const measured7d = measured('7d-utilization', statedReset({ reset7d, claim, reset }, '7d'));
  const has5h = ['5h-utilization', '5h-status', '5h-reset'].some(sent) ? true
    : ['7d-utilization', '7d-status', '7d-reset'].some(sent) ? false
      : undefined;
  return {
    status: get('status') || 'unknown',
    util5h: parseFloat(get('5h-utilization')) || 0,
    util7d: parseFloat(get('7d-utilization')) || 0,
    ...(has5h !== undefined ? { has5h } : {}),
    reset7d,
    ...(reset5h > 0 ? { reset5h } : {}),
    perModel7d,
    overageUtil: parseFloat(get('overage-utilization')) || 0,
    claim,
    reset,
    fallbackPct: parseFloat(get('fallback-percentage')) || 0,
    updatedAt: now,
    retryAfterMs: parseRetryAfterMs(headers.get('retry-after')),
    ...(creditsStated ? { creditsStated } : {}),
    ...(boundBuckets ? { boundBuckets } : {}),
    ...(seatStatus ? { seatStatus } : {}),
    ...(measured5h ? { measured5h } : {}),
    ...(measured7d ? { measured7d } : {}),
  };
}

/**
 * Does this 429 say a rate-limit WINDOW is over? True only when the reading
 * itself shows one: a utilization at or past the 1.0 threshold on any window
 * or bucket (the unified headers are a ratio against
 * `surpassed-threshold: 1.0`, so `1.02` is 102%; every live rejection observed
 * has read 1.00–1.06). A 429 with a claim but 30% used, or with no claim and
 * 0% used, is a refusal of some other kind — concurrency, an account-level
 * lock, a monthly credit — and its stated `reset` is not the moment this
 * seat's window rolls. 0.99 rather than 1 absorbs float formatting.
 */
export function isWindowRejection(rl: RateLimitSnapshot): boolean {
  // Utilization alone decides. The representative claim names WHICH window,
  // and a real rejection carries one, but its absence must not turn a 104%
  // reading into a mere cool-down — under-parking a genuinely exhausted seat
  // re-probes it every minute, which is the loop #1254 removed.
  return isUnifiedWindowRejection(rl) || exhaustedBuckets(rl).length > 0;
}

/**
 * Does this 429 refuse one model family for want of usage credits? A live Pro
 * seat answered Fable with `rate_limit_error`, `error_code: credits_required`,
 * "Usage credits are required for this model." (2026-12-15): the credits
 * headers, no window utilization, and a reset at the turn of the month, while
 * the same seat served Haiku before and after it. A 429 that shows an exhausted
 * window stays that window's verdict, whatever credits headers come with it.
 */
export function isCreditsRefusal(rl: RateLimitSnapshot, family: string | null | undefined): family is string {
  return !!family && rl.creditsStated === true && !isWindowRejection(rl);
}

/** The 429 showed one of the seat's own windows (5h or 7d) at the threshold. */
export function isUnifiedWindowRejection(rl: RateLimitSnapshot): boolean {
  return rl.util5h >= 0.99 || rl.util7d >= 0.99;
}

/** The per-model buckets this reading shows at the threshold. */
export function exhaustedBuckets(rl: RateLimitSnapshot): string[] {
  return Object.entries(rl.perModel7d).filter(([, u]) => u >= 0.99).map(([b]) => b);
}

/** Cool-down for a 429 that named no exhausted window, when it stated no `retry-after`. */
export const NON_WINDOW_REJECTION_COOLDOWN_MS = 60_000;

/**
 * Extract the model family (`opus` / `sonnet` / `haiku` / `fable`) from a
 * request's model id. Used to look up the per-model 7d bucket in
 * `RateLimitSnapshot.perModel7d` during routing decisions. Returns null
 * for non-Claude models or model ids that don't carry a recognizable
 * family token (those requests just use the unified buckets).
 *
 * Generous on input shape: matches `claude-opus-4-7`, `opus`, `claude-3-7-sonnet-…`,
 * `claude-haiku-4-5`, `claude-fable-5[1m]`, anything containing the family token.
 * Lowercase-normalized so it pairs cleanly with `parseRateLimits`'s lowercase
 * family keys (the header parser is generic on `7d_<family>`, so a `7d_fable`
 * bucket is captured automatically the moment Anthropic starts emitting it —
 * this function is what lets routing USE it).
 */
/** The families `modelFamily` recognises — a per-model bucket named for one (`7d_sonnet`) binds it by name. */
export const KNOWN_FAMILIES: readonly string[] = ['opus', 'sonnet', 'haiku', 'fable'];

export function modelFamily(modelId: string | null | undefined): string | null {
  if (!modelId) return null;
  const m = modelId.toLowerCase();
  if (m.includes('opus')) return 'opus';
  if (m.includes('sonnet')) return 'sonnet';
  if (m.includes('haiku')) return 'haiku';
  if (m.includes('fable')) return 'fable';
  return null;
}

/**
 * Compute headroom for a single account given its rate-limit snapshot.
 * Headroom is the slack between the most-saturated relevant bucket and
 * full utilization: `1 - max(util5h, util7d, util_per_model_if_known)`.
 *
 * When `family` is supplied AND the snapshot has a corresponding per-
 * model 7d bucket, that bucket is included in the max. When the family
 * isn't represented in the snapshot (e.g. account hasn't seen a Sonnet
 * request yet so `7d_sonnet` is unknown), headroom is computed from the
 * unified buckets only — best-effort, populated on the next response.
 *
 * A bucket counts for a family when it names the family (`7d_sonnet`), when
 * `WIRE_BUCKET_BINDINGS` says it binds the family (`7d_oi` → fable, dario#1262),
 * or when this account's responses have shown it does (`boundBuckets`).
 */
export function computeHeadroom(
  snapshot: RateLimitSnapshot,
  family?: string | null,
  now: number = Date.now(),
): number {
  const rl = expireElapsedWindow(snapshot, now);
  return 1 - Math.max(rl.util5h, weeklyUtilization(rl, family));
}

function weeklyUtilization(rl: RateLimitSnapshot, family?: string | null): number {
  let utilization = rl.util7d;
  if (family) {
    for (const bucket of bucketsBindingFamily(rl, family)) {
      const used = rl.perModel7d[bucket];
      if (used !== undefined) utilization = Math.max(utilization, used);
    }
  }
  return utilization;
}

/**
 * Drop a utilization reading whose own window has already rolled over
 * (dario#1244 follow-up, 2026-09-09).
 *
 * `rateLimitWindowPassed` has expired *rejections* against
 * `anthropic-ratelimit-unified-reset` since #1232. The utilization on the same
 * snapshot never got the same treatment, and that asymmetry is a routing bug —
 * not the reporting one `utilFreshness` describes, whose "the pool returns
 * parked accounts to service on its own and the value corrects itself" only
 * holds for seats that were parked.
 *
 * A seat that never 429'd but whose last response read `5h 99%` keeps that
 * reading forever: `computeHeadroom` returns 0.01, under the pool headroom floor,
 * so the selector skips it, `pickFillFirst` won't take it, sticky bindings
 * rebind away from it, and `drainQueue`'s probe loop *breaks* on it. Nothing
 * sends it a request, so `updateRateLimits` never runs, so the reading never
 * refreshes. Unlike a rejection there is no all-exhausted fallback to rescue
 * it, because it was never ineligible — only permanently unattractive.
 *
 * Reported on a nine-seat pool (dario#1244, 2026-09-09): every seat read 0.98
 * to 1.03, so every seat sat at or under the floor and `waitForAccount` queued
 * until it timed out — a whole pool reporting exhausted while two of its seats
 * carried `reset_in_ms: 0` and were provably free, one having served exactly
 * ONE request 3.7 hours earlier. `rejected_count` was 0 on all of them, which
 * is why none of the rejection-side fixes (#1232, #1254, the 6.0.39 cool-down)
 * reached this: every one of them requires a 429 to have happened.
 *
 * Only the bucket the reading's own `claim` names is dropped. `reset` states
 * the rollover of the representative window and nothing else, so a five-hour
 * rollover must not clear a seven-day reading — that would route traffic onto
 * a seat whose weekly quota really is spent. A claim naming neither window
 * (`unknown`) is left untouched: nothing identifies which bucket expired, and
 * guessing is how a genuinely throttled seat gets pushed back into rotation.
 *
 * Zeroing rather than flagging is deliberate: the seat becomes an attractive
 * candidate, is picked once, and its own response refreshes the reading. That
 * is the same "asking is the only way back" rule `isParkedInLiveWindow`
 * documents, and it costs no synthetic probe.
 */
export function expireElapsedWindow(
  snapshot: RateLimitSnapshot,
  now: number = Date.now(),
): RateLimitSnapshot {
  // Deliberately NOT `rateLimitWindowPassed`: that predicate answers "is this
  // rejection over", and for a 429 that named no exhausted window it answers
  // yes as soon as the cool-down elapses, whatever the window says. A seat
  // 429'd at `5h 99%` (under the 1.0 threshold, so `exhausted: false`) would
  // then have a true 99% reading zeroed a minute later and take traffic it
  // cannot serve. Only the stated rollover retires a reading.
  if (!(snapshot.reset > 0 && snapshot.reset * 1000 <= now)) return snapshot;
  if (snapshot.claim === 'five_hour') return { ...snapshot, util5h: 0 };
  // `seven_day`, plus the overage variants that carry the same weekly window
  // (`seven_day_overage_included`, see the overage note above).
  if (snapshot.claim.startsWith('seven_day')) return { ...snapshot, util7d: 0 };
  return snapshot;
}

/** Every bucket name that binds `family` for this reading — by name, by seed, or as learned. */
/** The families `buckets` bind on this snapshot — the inverse of `bucketsBindingFamily`, for reporting. */
export function familiesBoundToBuckets(snapshot: RateLimitSnapshot, buckets: readonly string[]): string[] {
  const out: string[] = [];
  const add = (f: string) => { if (!out.includes(f)) out.push(f); };
  for (const b of buckets) {
    if (KNOWN_FAMILIES.includes(b)) add(b);
    for (const f of WIRE_BUCKET_BINDINGS[b] ?? []) add(f);
    for (const [f, bound] of Object.entries(snapshot.boundBuckets ?? {})) if (bound.includes(b)) add(f);
  }
  return out;
}

export function bucketsBindingFamily(snapshot: RateLimitSnapshot, family: string): string[] {
  const out = [family];
  for (const [bucket, families] of Object.entries(WIRE_BUCKET_BINDINGS)) {
    if (families.includes(family) && !out.includes(bucket)) out.push(bucket);
  }
  for (const bucket of snapshot.boundBuckets?.[family] ?? []) if (!out.includes(bucket)) out.push(bucket);
  return out;
}

/**
 * Session stickiness binding — ties a conversation key (stickyKeyForBody:
 * the client's session id, else the first user message) to one account so multi-turn agent sessions don't
 * rotate accounts mid-conversation and destroy the Anthropic prompt cache.
 *
 * Prompt cache on Claude Max is scoped to `{account × cache_control key}`.
 * A conversation that hits account A on turn 1 builds a cache entry under
 * account A. Turn 2 to account B reads nothing from A's cache and pays
 * cache-create cost again. For a long agent session that's a 5–10× token
 * cost multiplier on the cache-reused portion of every turn after the first.
 *
 * Stickiness: bind the conversation's stickyKey to an account for the life
 * of that conversation, and fall off only when the bound account is
 * exhausted / rejected. The 6-hour TTL is measured from a binding's LAST
 * use, not its creation: an actively-running session refreshes the timer on
 * every turn (see selectSticky), so it is never rebound out from under a
 * warm prompt cache — agent sessions routinely run past 6h, and an age-based
 * TTL would force such a session onto a cold account mid-conversation. A
 * conversation that goes quiet is reaped 6h after its final turn; by then
 * its cache has long expired (Anthropic prompt cache lives at most 1h) and a
 * "same" conversation returning would start fresh anyway, so rebinding is free.
 */
interface StickyBinding {
  alias: string;
  boundAt: number;    // creation time — retained for observability/debugging
  lastUsedAt: number; // last time this binding was returned; drives the idle TTL and LRU eviction
}
const STICKY_IDLE_TTL_MS = 6 * 60 * 60 * 1000; // reap a binding 6h after its LAST use, not its creation
const STICKY_MAX_ENTRIES = 2_000;          // lazy cleanup cap
const STICKY_CLEANUP_INTERVAL_MS = 30_000; // amortize the O(n) TTL/orphan sweep
const NO_ALIASES: ReadonlySet<string> = new Set();

/**
 * Default headroom floor under which an account is treated as "effectively
 * exhausted" for routing decisions. A sticky binding whose account drops to
 * or below the floor gets rebound on the next request; fill-first skips such
 * accounts when picking the next-best slot; the queue drain stops once every
 * candidate is at it. 0.02 == 2%.
 *
 * Configurable per pool since dario#1333: an operator whose seats answer
 * with API errors in the last percent of a window can move the line to 5%
 * so a sticky session leaves its seat BEFORE the 429, not at it. The pool
 * carries the resolved value (`headroomFloor`); this constant is only the
 * default and the lower bound.
 */
export const DEFAULT_POOL_HEADROOM_FLOOR = 0.02;
/** Inclusive bounds for a configured floor: below 2% is the default already; above 50% parks half the pool for nothing. */
export const MIN_POOL_HEADROOM_FLOOR = 0.02;
export const MAX_POOL_HEADROOM_FLOOR = 0.5;

/**
 * Parse one candidate floor: a ratio (`0.05`) or a percentage (`5%`, `5`
 * when > 1). Returns null when it is not a number inside the bounds, so a
 * typo behaves like "not set" rather than a crash or a silently wrong pool.
 */
export function parsePoolHeadroomFloor(value: string | number | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  let n: number;
  if (typeof value === 'number') {
    n = value;
  } else {
    const t = value.trim();
    if (t === '') return null;
    const pct = t.endsWith('%');
    n = Number(pct ? t.slice(0, -1).trim() : t);
    if (pct) n /= 100;
  }
  if (!Number.isFinite(n)) return null;
  if (n > 1) n /= 100; // `5` means 5%, the way the doctor and /accounts print it
  if (n < MIN_POOL_HEADROOM_FLOOR || n > MAX_POOL_HEADROOM_FLOOR) return null;
  return n;
}

/**
 * Resolve the pool headroom floor from an explicit value (CLI flag / config
 * file, already precedence-merged by the caller) with
 * `DARIO_POOL_HEADROOM_FLOOR` as the env fallback. Unparseable or
 * out-of-bounds values fall through to the next source and finally to the
 * default, matching `resolvePoolStrategy`.
 */
const floorPct = (r: number): string => `${Math.round(r * 1000) / 10}%`;
const unusableFloor = (raw: string): string =>
  `"${raw}" is not a usable headroom floor. Use a ratio or percent between ${floorPct(MIN_POOL_HEADROOM_FLOOR)} and ${floorPct(MAX_POOL_HEADROOM_FLOOR)} (e.g. 0.05 or 5%)`;

/**
 * Why a configured floor cannot be used, or null when it can (or is unset). The env var and the
 * config file fall back to the default on a bad value, so without this a typo runs silently on 2%.
 * A value between the maximum and 100% most likely names the usage at which to leave a seat
 * rather than the headroom left (dario#1333 set `95` for "leave at 95% used"), so the message
 * names the complement, never below the minimum. Pure.
 */
export function headroomFloorProblem(value: string | number | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (raw === '' || parsePoolHeadroomFloor(value) !== null) return null;
  const base = unusableFloor(raw);
  let n = typeof value === 'number' ? value : Number(raw.endsWith('%') ? raw.slice(0, -1).trim() : raw);
  if (typeof value === 'string' && raw.endsWith('%')) n /= 100;
  if (Number.isFinite(n) && n > 1) n /= 100;
  if (!Number.isFinite(n) || n <= MAX_POOL_HEADROOM_FLOOR || n >= 1) return `${base}.`;
  const left = Math.max(1 - n, MIN_POOL_HEADROOM_FLOOR);
  return `${base}. The floor is the headroom left on a seat, not its usage: to leave a seat at ${floorPct(n)} used, set ${floorPct(left)}.`;
}

/**
 * Why a `--pool-headroom-floor` value was rejected. Unlike the env var and the config file, an
 * empty flag value is an error rather than "unset", so this never returns null. Call it only for
 * a value `parsePoolHeadroomFloor` rejected.
 */
export function headroomFloorFlagProblem(value: string): string {
  return headroomFloorProblem(value) ?? `${unusableFloor(value.trim())}.`;
}

export function resolvePoolHeadroomFloor(
  explicit?: string | number | null,
  env: NodeJS.ProcessEnv = process.env,
): number {
  for (const c of [explicit, env.DARIO_POOL_HEADROOM_FLOOR]) {
    const n = parsePoolHeadroomFloor(c);
    if (n !== null) return n;
  }
  return DEFAULT_POOL_HEADROOM_FLOOR;
}

/**
 * Whether seats stop at their headroom floor, Claude and ChatGPT seats alike
 * (dario#2121). `hard`: a seat at or under its floor is held, the implicit 2%
 * floor included. `soft`: a seat at or under its floor is still used when no
 * seat is above it. On Claude seats an explicit soft floor otherwise works as
 * a hard one: new conversations, failover, a key's preferred seat and a sticky
 * session that has to move all take a seat above it first. Unset keeps the
 * earlier rule: an explicitly set Claude floor is hard, the implicit 2% is
 * soft, and ChatGPT seats are soft.
 */
export type PoolHeadroomFloorMode = 'soft' | 'hard';

/** `soft` or `hard`; null for anything else, unset included. */
export function parsePoolHeadroomFloorMode(value: unknown): PoolHeadroomFloorMode | null {
  return value === 'soft' || value === 'hard' ? value : null;
}

export interface PoolHeadroomFloors {
  fiveHour: number;
  sevenDay: number;
}

type PoolFloorConfig = {
  headroomFloor5h?: string | number;
  headroomFloor7d?: string | number;
};

export function resolvePoolHeadroomOverrides(
  file: PoolFloorConfig | undefined,
  env: NodeJS.ProcessEnv = process.env,
  args: readonly string[] = [],
) {
  const overrides: Partial<PoolHeadroomFloors> = {};
  const issues: Array<{ source: string; problem: string; isFlag: boolean }> = [];
  for (const { window, flag, envKey, configKey } of [
    { window: 'fiveHour', flag: '--pool-headroom-floor-5h', envKey: 'DARIO_POOL_HEADROOM_FLOOR_5H', configKey: 'headroomFloor5h' },
    { window: 'sevenDay', flag: '--pool-headroom-floor-7d', envKey: 'DARIO_POOL_HEADROOM_FLOOR_7D', configKey: 'headroomFloor7d' },
  ] as const) {
    const flagArg = args.find((arg) => arg === flag || arg.startsWith(`${flag}=`));
    const isFlag = flagArg !== undefined;
    const source = isFlag ? flag : env[envKey] !== undefined ? envKey : `pool.${configKey}`;
    const raw = isFlag ? flagArg.slice(flag.length + 1) : env[envKey] ?? file?.[configKey];
    const value = parsePoolHeadroomFloor(raw);
    if (value !== null) {
      overrides[window] = value;
      continue;
    }
    const problem = isFlag ? headroomFloorFlagProblem(String(raw)) : headroomFloorProblem(raw);
    if (problem) issues.push({ source, problem, isFlag });
  }
  return { overrides, issues };
}

// Pick the account with the most headroom in a single pass. The prior
// `.reduce()` form recomputed the incumbent's headroom every iteration
// (~2n computeHeadroom calls); this computes each once (#642-audit).
// `byPlan` scales positive headroom by planWeight; zero and negative headroom
// stay unscaled, so a bigger plan that is over its limit never ranks lower
// than a smaller one that is over by the same amount.
export function pickMaxHeadroom(accounts: PoolAccount[], family?: string | null, byPlan = false): PoolAccount {
  const score = (a: PoolAccount): number => {
    const h = computeHeadroom(a.rateLimit, family);
    return byPlan && h > 0 ? h * planWeight(a.rateLimitTier) : h;
  };
  let best = accounts[0];
  let bestScore = score(best);
  for (let i = 1; i < accounts.length; i++) {
    const s = score(accounts[i]);
    if (s > bestScore) { best = accounts[i]; bestScore = s; }
  }
  return best;
}

function isAboveHeadroomFloor(headroom: number, floor: number): boolean {
  return headroom - floor > Number.EPSILON;
}

function isAbovePoolFloors(
  snapshot: RateLimitSnapshot,
  family: string | null | undefined,
  floors: PoolHeadroomFloors,
  now: number,
): boolean {
  const rl = expireElapsedWindow(snapshot, now);
  return isAboveHeadroomFloor(1 - rl.util5h, floors.fiveHour)
    && isAboveHeadroomFloor(1 - weeklyUtilization(rl, family), floors.sevenDay);
}

/**
 * When a below-floor reading can retire without an upstream probe, return when
 * it does, in epoch ms: the latest future reset among the buckets keeping the
 * seat at or below the floor. Each of those buckets holds the seat there until
 * its own reset, so the seat is parked until the last of them, and a bucket
 * whose reset is unknown does not shorten that. Null only when no limiting
 * bucket has a future reset: then one request must refresh the reading. A seat
 * at 96% of its 5h window and 97% of its 7d window, whose representative claim
 * is the 7d one, carries no 5h reset; it stays parked until the 7d reset
 * rather than taking traffic, and is probed after that if the 5h reading
 * still holds it below the floor.
 */
function floorParkedUntil(
  snapshot: RateLimitSnapshot,
  family: string | null | undefined,
  floors: PoolHeadroomFloors,
  now: number,
): number | null {
  const rl = expireElapsedWindow(snapshot, now);
  const reset7d = (): number => ((rl.reset7d ?? 0) * 1000 > now
    ? (rl.reset7d ?? 0) * 1000
    : rl.claim.startsWith('seven_day') ? rl.reset * 1000 : 0);
  const resets: number[] = [];

  if (!isAboveHeadroomFloor(1 - rl.util5h, floors.fiveHour)) {
    resets.push(rl.claim === 'five_hour' ? rl.reset * 1000 : 0);
  }
  if (!isAboveHeadroomFloor(1 - weeklyUtilization(rl, family), floors.sevenDay)) {
    resets.push(reset7d());
  }

  const known = resets.filter((reset) => reset > now);
  return known.length > 0 ? Math.max(...known) : null;
}

function pickFloorProbe(
  accounts: PoolAccount[],
  family: string | null | undefined,
  floors: PoolHeadroomFloors,
  now: number,
): PoolAccount | null {
  const stale = accounts.filter(a => floorParkedUntil(a.rateLimit, family, floors, now) === null);
  return stale.length > 0 ? pickMaxHeadroom(stale, family) : null;
}

// Fill-first pick: lexicographically-first eligible account still above the
// headroom floor. Alias order (not insertion order) — accounts load from a
// readdir whose order the OS doesn't guarantee, and the operator can control
// alias names but not readdir. Returns null when every candidate is at/below
// the floor.
/**
 * The 7-day reset `expiring-first` orders by, in epoch ms: the seat's own
 * reading while it is still ahead of `now`, else +Infinity (never read, or the
 * window has rolled and the next reset is unknown), which sorts it last.
 */
export function seatExpiry(account: PoolAccount, now: number = Date.now()): number {
  const r = (account.rateLimit.reset7d ?? 0) * 1000;
  return r > now ? r : Number.POSITIVE_INFINITY;
}

function pickExpiringFirst(accounts: PoolAccount[], family: string | null | undefined, floors: PoolHeadroomFloors, now: number): PoolAccount | null {
  const order = [...accounts].sort((a, b) =>
    (seatExpiry(a, now) - seatExpiry(b, now)) || (a.alias < b.alias ? -1 : a.alias > b.alias ? 1 : 0));
  for (const a of order) {
    if (isAbovePoolFloors(a.rateLimit, family, floors, now)) return a;
  }
  return null;
}

function pickFillFirst(accounts: PoolAccount[], family: string | null | undefined, floors: PoolHeadroomFloors, now: number): PoolAccount | null {
  let best: PoolAccount | null = null;
  for (const a of accounts) {
    if (best !== null && a.alias >= best.alias) continue;
    if (isAbovePoolFloors(a.rateLimit, family, floors, now)) best = a;
  }
  return best;
}

export class AccountPool {
  private accounts: Map<string, PoolAccount> = new Map();
  private queue: QueuedRequest[] = [];
  private queueMaxSize = 50;
  private queueTimeoutMs = 60_000;
  private drainTimer: ReturnType<typeof setInterval> | null = null;
  private sticky: Map<string, StickyBinding> = new Map();
  // Amortize the O(n) sticky TTL/orphan sweep — timestamp of the last run.
  private lastStickyCleanup = 0;

  /** Headroom at/below which a seat counts as drained — see DEFAULT_POOL_HEADROOM_FLOOR. */
  readonly headroomFloor: number;
  readonly headroomFloors: Readonly<PoolHeadroomFloors>;
  /**
   * Whether the floors are a hard stop. With no mode, only an explicitly
   * configured floor is; the implicit 2% remains a preference. A mode decides
   * it either way (PoolHeadroomFloorMode).
   */
  readonly hardHeadroomFloor: boolean;
  /** A floor was set explicitly; under `soft` the seats above it still come first. */
  private readonly explicitFloor: boolean;

  constructor(
    readonly strategy: PoolStrategy = 'headroom',
    headroomFloor?: number,
    overrides: Partial<PoolHeadroomFloors> = {},
    mode?: PoolHeadroomFloorMode | null,
  ) {
    this.headroomFloor = headroomFloor ?? DEFAULT_POOL_HEADROOM_FLOOR;
    this.headroomFloors = {
      fiveHour: overrides.fiveHour ?? this.headroomFloor,
      sevenDay: overrides.sevenDay ?? this.headroomFloor,
    };
    this.explicitFloor = headroomFloor !== undefined
      || overrides.fiveHour !== undefined || overrides.sevenDay !== undefined;
    this.hardHeadroomFloor = mode === 'hard' || (mode !== 'soft' && this.explicitFloor);
  }

  add(alias: string, opts: {
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
    deviceId: string;
    accountUuid: string;
    grantedAt?: number;
    organizationId?: string;
    accountId?: string;
    accountEmail?: string;
    rateLimitTier?: string;
    seatTier?: string;
  }): void {
    const existing = this.accounts.get(alias);
    // A record whose grantedAt differs from the live entry's is a NEW grant
    // under this alias — a re-login, possibly on a different organization
    // with its own windows. The live state describes the old credential (its
    // rejection and reading, its auth streak, its identity), so it starts
    // fresh (dario#1244): before this, a seat re-granted to clear
    // `auth-cooldown` stayed cooling until the old streak's timer ran out,
    // and one re-granted on another organization stayed parked on the old
    // organization's window. A reconcile carrying the same grant — a token
    // refresh, an admin change to another seat, a peer instance's rotation in
    // HA — keeps the live state as before. So does a record with no grantedAt
    // at all: it cannot be told apart from the same grant.
    const regranted = existing !== undefined && opts.grantedAt !== undefined && opts.grantedAt !== existing.grantedAt;
    const keep = regranted ? undefined : existing;
    this.accounts.set(alias, {
      alias,
      accessToken: opts.accessToken,
      refreshToken: opts.refreshToken,
      expiresAt: opts.expiresAt,
      grantedAt: opts.grantedAt ?? keep?.grantedAt,
      organizationId: opts.organizationId ?? keep?.organizationId,
      accountId: opts.accountId ?? keep?.accountId,
      accountEmail: opts.accountEmail ?? keep?.accountEmail,
      rateLimitTier: opts.rateLimitTier ?? keep?.rateLimitTier,
      seatTier: opts.seatTier ?? keep?.seatTier,
      adoptedFrom: keep?.adoptedFrom,
      // The record's client identity is authoritative: `dario accounts identity
      // --fresh` rewrites it on disk, and the running seat must present the new
      // one on its next request rather than the old one until a restart. The
      // session id is the seat's own and is kept.
      identity: keep?.identity && keep.identity.deviceId === opts.deviceId && keep.identity.accountUuid === opts.accountUuid
        ? keep.identity
        : {
          deviceId: opts.deviceId,
          accountUuid: opts.accountUuid,
          sessionId: keep?.identity?.sessionId ?? randomUUID(),
        },
      rateLimit: keep?.rateLimit ?? { ...EMPTY_SNAPSHOT },
      requestCount: keep?.requestCount ?? 0,
      rejectedCount: keep?.rejectedCount ?? 0,
      lastRejectedAt: keep?.lastRejectedAt,
      familyCooldowns: keep?.familyCooldowns,
      lastAuthFailureAt: keep?.lastAuthFailureAt,
      consecutiveAuthFailures: keep?.consecutiveAuthFailures ?? 0,
    });
  }

  remove(alias: string): boolean {
    return this.accounts.delete(alias);
  }

  get size(): number {
    return this.accounts.size;
  }

  /**
   * Whether some seat is eligible for `family` right now: the filter
   * `select()` starts from, asked without picking a seat. The family fallback
   * reads it to switch only to a family the pool can serve.
   */
  canServe(family: string | null, now: number = Date.now()): boolean {
    return [...this.accounts.values()].some((a) => isAccountEligible(a, now, family));
  }

  /**
   * Whether a rate limit keeps every seat off `family` right now: its own
   * window, or a per-model bucket parked by an earlier 429. Unlike
   * `parkedUntil()`, which counts a seat only while its LAST reading is the
   * rejection, this stays true after the seat has served another family
   * since: an Opus 200 after a Fable credit 429 replaces the reading, but the
   * carried-forward bucket still keeps Fable off the seat. False for an empty
   * pool, and for a seat that is off for another reason (an expiring token,
   * an auth cool-down).
   */
  familyRateLimited(family: string | null, now: number = Date.now()): boolean {
    const all = [...this.accounts.values()];
    return all.length > 0 && all.every((a) => accountIneligibility(a, now, family) === 'rate-limited');
  }

  /**
   * Record an auth failure (401/403/auth_error/permission_error/invalid_grant)
   * against `alias`. Increments the consecutive-failure counter and stamps
   * `lastAuthFailureAt`, putting the account in cool-down (see `authCooldownMs`).
   * Subsequent `select()` calls will skip this account until the cool-down
   * expires or `clearAuthFailure` is called.
   *
   * No-op if the alias isn't in the pool.
   */
  markAuthFailure(alias: string): void {
    const account = this.accounts.get(alias);
    if (!account) return;
    const now = Date.now();
    // Escalate the exponential cool-down only for a genuinely fresh failure.
    // A burst of concurrent in-flight requests that all 401 on the same account
    // (before the first cool-down takes hold) would otherwise bump the counter
    // k times and jump the window to authCooldownMs(k) instead of 60s
    // (#642-audit). isInAuthCooldown reflects state BEFORE this failure, so the
    // burst escalates once; always refresh the timestamp to hold the window.
    if (!isInAuthCooldown(account, now)) {
      account.consecutiveAuthFailures = (account.consecutiveAuthFailures ?? 0) + 1;
    }
    account.lastAuthFailureAt = now;
  }

  /**
   * Clear an account's auth-failure cool-down. Called by the proxy after a
   * successful upstream response on `alias` — the account is healthy again,
   * so the counter resets and any future failure starts fresh from 60s.
   *
   * Failures and successes are alias-scoped: a success on account A never
   * clears account B's cool-down.
   */
  clearAuthFailure(alias: string): void {
    const account = this.accounts.get(alias);
    if (!account) return;
    if (account.consecutiveAuthFailures === 0 && !account.lastAuthFailureAt) return;
    account.lastAuthFailureAt = undefined;
    account.consecutiveAuthFailures = 0;
  }

  /**
   * Select the best account for the next request. `family` (when supplied)
   * is the request's model family (`opus` / `sonnet` / `haiku`); when
   * present and the account has a matching per-model 7d bucket, that
   * bucket joins the headroom max. Family-less calls fall back to the
   * unified-buckets-only headroom — same behavior as before this PR.
   */
  select(family?: string | null): PoolAccount | null {
    if (this.accounts.size === 0) return null;

    const now = Date.now();
    const all = [...this.accounts.values()];

    const eligible = all.filter(a =>
      isAccountEligible(a, now, family),
    );

    if (eligible.length > 0) return this.pickEligible(eligible, family, now);

    // No seat is eligible. A seat parked inside a live window is not
    // re-probed: its 429 named the reset, the clock has not reached it, and a
    // probe there is one upstream round trip that can only 429 again — on the
    // dario#1244 gateway that was 500 probes of one seat inside a single
    // window, `rejectedCount` climbing by one each time and the operator
    // reading it as a seat that needed a re-login. The caller reads
    // `parkedUntil()` and answers the client itself; the seat returns on its
    // own when the window rolls (`rateLimitWindowPassed` makes it eligible
    // again). Auth-cooldown seats are skipped for the same reason: upstream
    // already rejected their tokens.
    //
    // What is left — a rejection with no stated reset (nothing to expire, so
    // asking is the only way back) or an expiring token — is tried least-used
    // first, as before.
    const probeable = all.filter(a => isProbeable(a, now, family));
    if (probeable.length === 0) return null;
    return probeable.reduce((a, b) => a.requestCount < b.requestCount ? a : b);
  }

  /**
   * When EVERY seat is parked inside a live rate-limit window: the epoch ms
   * the earliest window rolls, i.e. the moment the pool can serve again
   * without a probe. Null otherwise — including a pool mixing parked seats
   * with an auth-cooling or token-expired one, which is not "all seats over
   * their windows" and must not be reported (or cooled) as if it were; those
   * pools stay on the existing unavailable handling (dario#1244, and the
   * review on dario#1254 that caught the mixed case).
   */
  parkedUntil(now: number = Date.now(), family?: string | null): number | null {
    if (this.accounts.size === 0) return null;
    const all = [...this.accounts.values()];
    // A seat cooling after a non-window 429 counts here: it is over a rate
    // limit of some kind and it comes back on its own, which is exactly what
    // this answer means. Without it a pool of cooling seats reported "not
    // parked", fell past the local-429, and spent a probe that could only
    // 429 again (dario#1264 review). An auth cool-down or an expired token
    // still does NOT count — those are not rate limits and must not be
    // reported, or cooled, as if they were.
    const seatUntil = (a: PoolAccount): number | null => {
      if (isParkedInLiveWindow(a, now, family)) {
        return familyParkedOnBuckets(a.rateLimit, family, now)
          ? (a.rateLimit.parkedBucketsUntil ?? a.rateLimit.reset * 1000)
          : a.rateLimit.reset * 1000;
      }
      if (isCoolingAfterRejection(a, now)) return a.rateLimit.cooldownUntil ?? now;
      // The family's credits are added below, so they do not hide the floor here.
      if (this.hardHeadroomFloor && isAccountEligible(a, now, familyCoolingUntil(a, family, now) === null ? family : null)) {
        return floorParkedUntil(a.rateLimit, family, this.headroomFloors, now);
      }
      return null;
    };
    // A seat can be held by its own limit and by the family's credits at once: the later end counts.
    const until = all.map((a): number | null => {
      const seat = seatUntil(a);
      const credits = familyCoolingUntil(a, family, now);
      return seat === null || credits === null ? seat ?? credits : Math.max(seat, credits);
    });
    return until.every((reset): reset is number => reset !== null) ? Math.min(...until) : null;
  }

  /** Seats a rate limit is currently keeping out of rotation (dario#1244, #1264). */
  parkedCount(now: number = Date.now()): number {
    return [...this.accounts.values()].filter(a => isParkedInLiveWindow(a, now) || isCoolingAfterRejection(a, now)).length;
  }

  /**
   * Select with session stickiness. If `stickyKey` is already bound to a
   * healthy account (not rejected, token not near expiry, headroom > 2%),
   * return that account. Otherwise pick by headroom (`select()`) and
   * rebind the key to the chosen account. Null key bypasses stickiness
   * and delegates to `select()`.
   *
   * Rebinding also fires when the previously-bound account is marked
   * rejected (429) or has its headroom drop below 2% — at that point the
   * conversation's cache entry on the old account is effectively stranded
   * until reset anyway, so there's no cost to moving. The new account
   * starts building its own cache for this conversation from turn 1 of
   * the rebind.
   *
   * `keepOrganization` is set for a conversation that forwards thinking its
   * seat produced: a rebind then tries a seat of the same organization
   * before the rest of the pool (see organizationPeer). It changes nothing
   * while the bound seat is still usable, and nothing for a new conversation.
   *
   * Also performs lazy cleanup of expired bindings (TTL or size cap).
   */
  selectSticky(stickyKey: string | null, family?: string | null, now: number = Date.now(), keepOrganization: boolean = false): PoolAccount | null {
    if (!stickyKey) return this.select(family);
    this.cleanupSticky(now);

    const binding = this.sticky.get(stickyKey);
    if (binding) {
      const bound = this.accounts.get(binding.alias);
      if (bound
        && isAccountEligible(bound, now, family)
        && isAbovePoolFloors(bound.rateLimit, family, this.headroomFloors, now)
      ) {
        // Refresh the idle timer. A session that keeps taking turns must never
        // be reaped or rebound while active — that would strand its warm prompt
        // cache — so the TTL is re-based to now on every hit.
        binding.lastUsedAt = now;
        return bound;
      }
    }

    const picked = (keepOrganization && binding ? this.organizationPeer(binding.alias, NO_ALIASES, family, now) : null)
      ?? this.select(family);
    if (picked) {
      this.sticky.set(stickyKey, { alias: picked.alias, boundAt: now, lastUsedAt: now });
    }
    return picked;
  }

  /**
   * Rebind a sticky key to a different account — called by proxy after an
   * in-request 429 failover moves to the next-best account. Without this
   * the next turn of the same conversation would re-select the exhausted
   * account via the stale binding, eat another 429, and failover again.
   */
  rebindSticky(stickyKey: string | null, alias: string): void {
    if (!stickyKey) return;
    if (!this.accounts.has(alias)) return;
    const now = Date.now();
    this.sticky.set(stickyKey, { alias, boundAt: now, lastUsedAt: now });
  }

  /**
   * Drop any binding that points at an account no longer in the pool, any
   * binding past the TTL, and if we're over the size cap drop the oldest
   * entries until we're back under. O(n) but n is small (capped at 2k)
   * and this only runs on selectSticky, not on every method.
   */
  private cleanupSticky(now: number = Date.now()): void {
    // TTL/orphan sweep is O(n); amortize it — run at most once per
    // STICKY_CLEANUP_INTERVAL_MS instead of on every selectSticky (#642-audit).
    // Stale bindings are never wrongly USED meanwhile: selectSticky re-validates
    // a binding's expiry/rejection/headroom before returning it.
    if (now - this.lastStickyCleanup >= STICKY_CLEANUP_INTERVAL_MS) {
      this.lastStickyCleanup = now;
      for (const [key, b] of this.sticky) {
        // Reap orphans (account gone) and bindings idle past the TTL. Idle is
        // measured from lastUsedAt, which selectSticky refreshes every turn, so
        // an actively-running conversation is never reaped here.
        if (!this.accounts.has(b.alias) || now - b.lastUsedAt > STICKY_IDLE_TTL_MS) {
          this.sticky.delete(key);
        }
      }
    }
    // Hard size cap always enforced (bounds memory). Batch-evict down to 80% so
    // the O(n log n) sort amortizes over many inserts rather than firing on every
    // new conversation at the cap (#642-audit). Evict least-recently-USED first
    // (true LRU): a binding's only value is its warm prompt cache, and the ones
    // untouched longest are the coldest — least worth keeping.
    if (this.sticky.size > STICKY_MAX_ENTRIES) {
      const target = Math.floor(STICKY_MAX_ENTRIES * 0.8);
      const sorted = [...this.sticky.entries()].sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
      const toDrop = sorted.slice(0, this.sticky.size - target);
      for (const [key] of toDrop) this.sticky.delete(key);
    }
  }

  /** Test/inspection helper — number of live sticky bindings. */
  stickyCount(): number {
    return this.sticky.size;
  }

  /** Test/inspection helper — current alias bound to a key, or null. */
  stickyAliasFor(stickyKey: string): string | null {
    return this.sticky.get(stickyKey)?.alias ?? null;
  }

  /**
   * The strategy's pick among seats already known to be eligible. Fill-first
   * and expiring-first keep their order here too, so a failover lands on the
   * next seat in line rather than the max-headroom one and the concentration
   * the strategy exists to provide survives it. Null when the strategy and
   * the floor leave no seat worth a request.
   */
  private pickEligible(eligible: PoolAccount[], family: string | null | undefined, now: number): PoolAccount | null {
    if (this.strategy === 'fill-first' || this.strategy === 'expiring-first') {
      const first = this.strategy === 'fill-first'
        ? pickFillFirst(eligible, family, this.headroomFloors, now)
        : pickExpiringFirst(eligible, family, this.headroomFloors, now);
      if (first) return first;
    }
    if (!this.hardHeadroomFloor) {
      // An explicit soft floor ranks the seats above it first and gives way only when none is.
      const above = this.explicitFloor
        ? eligible.filter(a => isAbovePoolFloors(a.rateLimit, family, this.headroomFloors, now))
        : [];
      return pickMaxHeadroom(above.length > 0 ? above : eligible, family, this.strategy === 'headroom-by-plan');
    }
    const aboveFloor = eligible.filter(a =>
      isAbovePoolFloors(a.rateLimit, family, this.headroomFloors, now),
    );
    return aboveFloor.length > 0
      ? pickMaxHeadroom(aboveFloor, family, this.strategy === 'headroom-by-plan')
      : pickFloorProbe(eligible, family, this.headroomFloors, now);
  }

  /**
   * A usable seat in the same organization as `alias`, picked by the pool's
   * strategy. A thinking block can be bound to the organization that produced
   * it, so a conversation that has to leave its seat keeps its earlier
   * reasoning only on a seat of that organization. Null when the
   * organization is not known, or when none of its other seats is eligible
   * and above the headroom floor; the caller then picks from the whole pool.
   */
  private organizationPeer(
    alias: string,
    excluded: ReadonlySet<string>,
    family: string | null | undefined,
    now: number,
  ): PoolAccount | null {
    const organizationId = this.accounts.get(alias)?.organizationId;
    if (!organizationId) return null;
    const peers = [...this.accounts.values()].filter(a =>
      a.alias !== alias
      && !excluded.has(a.alias)
      && a.organizationId === organizationId
      && isAccountEligible(a, now, family)
      && isAbovePoolFloors(a.rateLimit, family, this.headroomFloors, now),
    );
    return peers.length > 0 ? this.pickEligible(peers, family, now) : null;
  }

  /**
   * Select the next-best account, excluding the given set of aliases.
   * `keepOrganizationOf` names the seat the request is leaving when it
   * forwards thinking that seat produced: a seat of the same organization is
   * then tried before the rest of the pool (see organizationPeer).
   */
  selectExcluding(excluded: Set<string>, family?: string | null, keepOrganizationOf?: string): PoolAccount | null {
    if (this.accounts.size <= 1) return null;

    const now = Date.now();
    if (keepOrganizationOf) {
      const peer = this.organizationPeer(keepOrganizationOf, excluded, family, now);
      if (peer) return peer;
    }
    const candidates = [...this.accounts.values()].filter(a => !excluded.has(a.alias));

    const eligible = candidates.filter(a =>
      isAccountEligible(a, now, family),
    );

    if (eligible.length > 0) return this.pickEligible(eligible, family, now);

    // Mid-flight: the seats a 429 could still hand this request to. A seat
    // parked inside a live window is not one of them — on the dario#1244
    // gateway every request walked all six parked seats, six guaranteed 429s
    // a request. Cool-downs are skipped for the same reason.
    const probeable = candidates.filter(a => isProbeable(a, now, family));
    if (probeable.length > 0) {
      return probeable.reduce((a, b) => a.requestCount < b.requestCount ? a : b);
    }

    return null;
  }

  /** Take the reading of a response that was not a 429. `family` is the request's: the seat answered it, so its credits cool-down is over. */
  updateRateLimits(alias: string, snapshot: RateLimitSnapshot, family?: string | null): void {
    const account = this.accounts.get(alias);
    if (!account) return;
    if (family && account.familyCooldowns) delete account.familyCooldowns[family];
    // It answered, and measured nothing: what is known of the seat stands, a park included.
    if (namesNoLimit(snapshot)) {
      account.requestCount++;
      return;
    }
    const at = snapshot.updatedAt || Date.now();
    // A reading without the 7d-reset header does not un-learn it while it is
    // still ahead: expiring-first would otherwise send the seat to the back.
    const prevReset7d = account.rateLimit.reset7d ?? 0;
    const known = withKnownWindows(account.rateLimit, snapshot);
    const next = !known.reset7d && prevReset7d * 1000 > at ? { ...known, reset7d: prevReset7d } : known;
    account.rateLimit = withParkedBuckets(account.rateLimit, withBoundBuckets(account.rateLimit, next), at);
    account.adoptedFrom = undefined;
    account.requestCount++;
  }

  /**
   * Park `alias` on an upstream 429. Returns true when this takes a seat OUT
   * of rotation — the first 429 of a window — and false when the seat was
   * already parked inside a live window: the all-exhausted fallback in
   * `select()` re-probes parked seats, so a pool with nothing left can 429
   * the same seat many times, and only the transition is worth a log line.
   *
   * `family` is the request's. A 429 that refuses that family for want of
   * usage credits (`isCreditsRefusal`) cools the family on this seat and
   * leaves the seat's reading alone: it measured nothing about the windows.
   */
  markRejected(alias: string, snapshot: RateLimitSnapshot, family?: string | null): boolean {
    const account = this.accounts.get(alias);
    if (!account) return false;
    const now = snapshot.updatedAt || Date.now();
    if (isCreditsRefusal(snapshot, family)) {
      const wasCooling = familyCoolingUntil(account, family, now) !== null;
      account.familyCooldowns = { ...account.familyCooldowns, [family]: now + (snapshot.retryAfterMs ?? NON_WINDOW_REJECTION_COOLDOWN_MS) };
      account.rejectedCount++;
      account.lastRejectedAt = now;
      return !wasCooling;
    }
    const wasParked = account.rateLimit.status === 'rejected' && !rateLimitWindowPassed(account.rateLimit, now);
    // A bare 429 on a seat parked for an exhausted window of its own adds nothing to
    // that; a one-minute cool-down in its place would bring the seat back hours early.
    // One that asks for a wait past the reset is taken below, for its longer wait.
    if (wasParked && now + (snapshot.retryAfterMs ?? 0) <= account.rateLimit.reset * 1000 && account.rateLimit.exhausted === true && !account.rateLimit.parkedBuckets?.length && namesNoLimit(snapshot)) {
      account.rejectedCount++;
      account.lastRejectedAt = now;
      return false;
    }
    // The status code says "no"; the headers say WHY. Only a 429 that names an
    // exhausted window is parked until that window's reset. Any other 429 —
    // no claim, or a claim with utilization nowhere near the threshold — is
    // not this seat's window rolling, whatever `reset` it states (the fleet box
    // parked a seat for 546 hours on `5h 0%, 7d 0%, claim unknown`). It cools for
    // the upstream's own `retry-after`, or a minute, and stays probeable.
    const exhausted = isWindowRejection(snapshot);
    const merged = withBoundBuckets(account.rateLimit, withKnownWindows(account.rateLimit, snapshot));
    // A 429 whose only exhausted reading is a per-model bucket, with the
    // seat's own windows under the threshold, parks that bucket's families
    // and nothing else (dario#1262 follow-up, 2026-09-21): a Pro seat at
    // `5h 3%, 7d 83%, 7d_oi 1.02 rejected` had refused Fable — metered on the
    // included-overage credit — while answering Opus 200 on the very next
    // request, and the old seat-wide park took it out of rotation for every
    // model until the 7-day reset, three days out.
    const buckets = exhausted && !isUnifiedWindowRejection(snapshot) ? exhaustedBuckets(snapshot) : [];
    account.rateLimit = buckets.length > 0
      ? {
        ...merged,
        status: 'rejected',
        exhausted: true,
        parkedBuckets: buckets,
        parkedBucketsUntil: snapshot.reset > 0 ? snapshot.reset * 1000 : now + NON_WINDOW_REJECTION_COOLDOWN_MS,
      }
      : exhausted
        ? { ...merged, status: 'rejected', exhausted: true, parkedBuckets: undefined, parkedBucketsUntil: undefined }
        : {
          // Not a window, so not this seat's buckets either: a bucket parked
          // before it stays parked, as across any reading that did not measure it.
          ...withParkedBuckets(account.rateLimit, merged, now),
          status: 'rejected',
          exhausted: false,
          cooldownUntil: now + (snapshot.retryAfterMs ?? NON_WINDOW_REJECTION_COOLDOWN_MS),
        };
    account.adoptedFrom = undefined;
    account.rejectedCount++;
    account.lastRejectedAt = now;
    return !wasParked;
  }

  /**
   * Record the organization a response said this seat belongs to. Returns
   * true when it is news — the first observation, or a change (an alias
   * re-granted on another organization) — so the caller persists it once.
   */
  noteOrganization(alias: string, organizationId: string): boolean {
    const account = this.accounts.get(alias);
    if (!account || !organizationId || account.organizationId === organizationId) return false;
    account.organizationId = organizationId;
    return true;
  }

  /**
   * Take a peer instance's reading of `alias` (pool-sync.ts): its snapshot
   * replaces ours, `rejected` parks the seat on it. Counters are left alone
   * — a request the peer served or a 429 it took are the peer's facts — and
   * `adoptedFrom` records whose reading this is. False for an unknown alias.
   */
  adoptSnapshot(alias: string, snapshot: RateLimitSnapshot, rejected: boolean, from: string): boolean {
    const account = this.accounts.get(alias);
    if (!account) return false;
    const merged = withBoundBuckets(account.rateLimit, withKnownWindows(account.rateLimit, snapshot));
    account.rateLimit = rejected ? { ...merged, status: 'rejected' } : { ...merged };
    account.adoptedFrom = from;
    return true;
  }

  updateTokens(alias: string, accessToken: string, refreshToken: string, expiresAt: number): void {
    const account = this.accounts.get(alias);
    if (!account) return;
    account.accessToken = accessToken;
    account.refreshToken = refreshToken;
    account.expiresAt = expiresAt;
  }

  get(alias: string): PoolAccount | undefined {
    return this.accounts.get(alias);
  }

  /** Whether a preferred (but not pinned) seat may bypass normal pool ordering. */
  canPrefer(account: PoolAccount, now = Date.now(), family?: string | null): boolean {
    if (!isAccountEligible(account, now, family)) return false;
    // Under an explicit soft floor a preferred seat at or under it gives way to the pool's own pick.
    if (!this.hardHeadroomFloor) return !this.explicitFloor || isAbovePoolFloors(account.rateLimit, family, this.headroomFloors, now);
    if (isAbovePoolFloors(account.rateLimit, family, this.headroomFloors, now)) return true;
    // A stale below-floor reading needs one probe to refresh it; a reading
    // with a known future reset remains hard-parked until that reset.
    return floorParkedUntil(account.rateLimit, family, this.headroomFloors, now) === null;
  }

  all(): PoolAccount[] {
    return [...this.accounts.values()];
  }

  status(): PoolStatus {
    const all = this.all();
    const now = Date.now();
    const healthy = all.filter(a =>
      isAccountEligible(a, now),
    );
    // Status is a pool-wide aggregate; family-agnostic. Per-model
    // headroom is request-context-specific and only meaningful at
    // select() time.
    const headrooms = all.map(a => computeHeadroom(a.rateLimit));
    const avgHeadroom = headrooms.length > 0 ? headrooms.reduce((a, b) => a + b, 0) / headrooms.length : 0;
    const best = this.select();

    return {
      strategy: this.strategy,
      headroomFloor: this.headroomFloor,
      accounts: all.length,
      healthy: healthy.length,
      exhausted: all.length - healthy.length,
      totalHeadroom: Math.round(avgHeadroom * 100),
      bestAccount: best?.alias ?? 'none',
      queued: this.queue.length,
    };
  }

  /**
   * Wait for an available account. If all accounts are exhausted, queues
   * the request and resolves when an account becomes available via
   * updateRateLimits reducing utilization below threshold.
   */
  async waitForAccount(): Promise<PoolAccount> {
    const immediate = this.select();
    if (immediate && (this.hardHeadroomFloor
      || isAbovePoolFloors(immediate.rateLimit, undefined, this.headroomFloors, Date.now()))) return immediate;

    if (this.queue.length >= this.queueMaxSize) {
      throw new Error('Queue full — all accounts exhausted');
    }

    if (!this.drainTimer) {
      this.drainTimer = setInterval(() => this.drainQueue(), 5_000);
      this.drainTimer.unref();
    }

    return new Promise<PoolAccount>((resolve, reject) => {
      const entry: QueuedRequest = { resolve, reject, enqueuedAt: Date.now() };
      this.queue.push(entry);

      setTimeout(() => {
        const idx = this.queue.indexOf(entry);
        if (idx >= 0) {
          this.queue.splice(idx, 1);
          reject(new Error('Queue timeout — no accounts available within 60s'));
        }
      }, this.queueTimeoutMs);
    });
  }

  private drainQueue(): void {
    if (this.queue.length === 0) {
      if (this.drainTimer) { clearInterval(this.drainTimer); this.drainTimer = null; }
      return;
    }

    const now = Date.now();
    this.queue = this.queue.filter(entry => {
      if (now - entry.enqueuedAt > this.queueTimeoutMs) {
        entry.reject(new Error('Queue timeout — no accounts available within 60s'));
        return false;
      }
      return true;
    });

    while (this.queue.length > 0) {
      const account = this.select();
      if (!account) break;
      // The implicit floor keeps its historical queueing behavior. In hard
      // mode select() has already applied the floor, including stale probes.
      if (!this.hardHeadroomFloor
          && !isAbovePoolFloors(account.rateLimit, undefined, this.headroomFloors, Date.now())) break;

      const entry = this.queue.shift();
      if (entry) entry.resolve(account);
    }

    if (this.queue.length === 0 && this.drainTimer) {
      clearInterval(this.drainTimer);
      this.drainTimer = null;
    }
  }
}

/** Minimal account shape the pool needs to route — a structural subset of
 *  accounts.ts' AccountCredentials, declared here to keep pool.ts dependency-free. */
export interface ReconcilableAccount {
  alias: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  deviceId: string;
  accountUuid: string;
  grantedAt?: number;
  organizationId?: string;
}

/**
 * Reconcile a live pool against the current on-disk account set: add or refresh
 * the tokens of every account that exists on disk, and drop any the pool still
 * holds that no longer does. `add` preserves a known alias's rate-limit and
 * identity state, so re-adding an unchanged account is a cheap token refresh
 * rather than a reset.
 *
 * This is the hot-reload primitive behind the headless admin API (#599): the
 * proxy calls it from `onAccountsChanged` so accounts provisioned or removed
 * over HTTP take effect immediately, with no proxy restart. Returns the pool
 * size after reconciliation.
 */
export function reconcilePoolAccounts(pool: AccountPool, accounts: ReconcilableAccount[]): number {
  const wanted = new Set(accounts.map(a => a.alias));
  for (const a of accounts) {
    pool.add(a.alias, {
      accessToken: a.accessToken,
      refreshToken: a.refreshToken,
      expiresAt: a.expiresAt,
      deviceId: a.deviceId,
      accountUuid: a.accountUuid,
      grantedAt: a.grantedAt,
      organizationId: a.organizationId,
    });
  }
  for (const existing of pool.all()) {
    if (!wanted.has(existing.alias)) pool.remove(existing.alias);
  }
  return pool.size;
}
