/**
 * Codex backend — request path for the "altman" engine (dario#1009/#1010).
 *
 * The ChatGPT subscription is NOT an api.openai.com API key: it can't be used
 * with `Authorization: Bearer sk-…` against the public API. OpenAI's own `codex`
 * CLI sends the OAuth access_token as a bearer to the ChatGPT Codex backend's
 * Responses endpoint, with the workspace id from the id_token as a header.
 * Mirrored from the CLI source rather than guessed:
 *
 *   base URL   codex-rs/model-provider-info/src/lib.rs
 *              `CHATGPT_CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex"`
 *              (used as the default base_url whenever auth_mode is Chatgpt)
 *   wire api   same file, `WireApi::Responses` — "the Responses API exposed by
 *              OpenAI at /v1/responses", i.e. `${base}/responses`
 *   headers    codex-rs/model-provider/src/bearer_auth_provider.rs
 *              `Authorization: Bearer <access_token>` + `ChatGPT-Account-ID: <id>`
 *   account id codex-rs/login/src/token_data.rs — id_token claim
 *              `https://api.openai.com/auth`.chatgpt_account_id
 *
 * dario's inbound is OpenAI chat/completions — what any OpenAI-compatible
 * client speaks — so this module owns the chat/completions ⇄ Responses
 * translation in both directions, including SSE.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CodexAccountCredentials } from './codex-accounts.js';
import { timingHeaders } from './timing.js';
import { forceRefreshCodexAccount, getFreshCodexAccount, codexCooldownRemainingMs, codexInFlightStart, codexInFlightEnd } from './codex-accounts.js';
import {
  anthropicToResponsesRequest,
  anthropicUsageFromResponses,
  createResponsesSSEParser,
  formatResponsesAnthropicSSE,
  createAnthropicMessageAssembler,
  responsesStreamToAnthropicSSE,
  type AnthropicRequest,
  type ResponsesReasoningConfig,
  type ResponsesResponse,
  type ResponsesStreamEvent,
  type ResponsesUsage,
  completedArguments,
} from './anthropic-responses-translate.js';
import { estimateTokens } from './analytics.js';
import { resolveClaudeTarget, type ModelResolver, type ModelAllows, type ClaudeTarget } from './claude-model.js';
import { parseEffortSuffix, type EffortValue } from './effort.js';
import { BAKED_BASE_MODELS } from './model-catalog.js';
import { parseRetryAfterMs } from './provider-cooldown.js';
import type { MidstreamGuard } from './midstream.js';
import { upstreamDeadline } from './upstream-deadline.js';
import { noteCodexUsageHeaders, parseCodexUsageEndpoint, recordCodexUsage, codexUsageFor, readCodexUsageBody, recordCodexResetCredits, codexResetCreditsFor, forgetCodexUsage, forgetCodexLogin, forgetCodexAccount, codexUsageGeneration, usageHeadroom, codexRoomSeenSince, codexWatchReadings, codexUnwatchReadings, noteCodexRoom, codexLimitKey, codexReadTicket, codexReadEpoch, type CodexUsage } from './codex-usage.js';
import { isCodexSeatPaused, loadCodexAccount, loadCodexRouteLogin } from './codex-accounts.js';
import { extractChatGPTAccountId, codexGrantKey, codexAccountKey, codexHasGrantTime, extractChatGPTSubject, sameCodexLogin } from './codex-identity.js';
import { codexPreviousResponseError, type CodexIssuerCheck } from './codex-response-issuer.js';
export { extractChatGPTAccountId, codexGrantKey, codexAccountKey };
import { CacheTrace, itemHash, prefixHash, traceKey, type CacheTraceInput, type CacheTraceResult } from './cache-trace.js';

export const CODEX_BACKEND_BASE_URL =
  process.env.DARIO_CODEX_BASE_URL || 'https://chatgpt.com/backend-api/codex';

/** The usage endpoint the Codex CLI's /status reads, beside the Responses base. */
export const CODEX_USAGE_URL =
  process.env.DARIO_CODEX_USAGE_URL || `${CODEX_BACKEND_BASE_URL.replace(/\/+$/, '').replace(/\/codex$/, '')}/wham/usage`;

function codexWhamHeaders(creds: CodexAccountCredentials, withJsonBody: boolean): Record<string, string> {
  const headers: Record<string, string> = { ...buildCodexHeaders(creds), Accept: 'application/json' };
  if (!withJsonBody) delete headers['Content-Type'];
  delete headers['OpenAI-Beta'];
  return headers;
}

/** Read a seat's utilisation without a model call. Never refreshes the token; false on any failure. */
export async function seedCodexUsage(
  creds: CodexAccountCredentials,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5000,
): Promise<boolean> {
  // A real access token is a JWT; anything else would 401 (and keeps test placeholders off the network).
  if (typeof creds.accessToken !== 'string' || creds.accessToken.split('.').length !== 3) return false;
  // Taken before the read, for this login: a reset or a removal that forgets the seat, or this login, while
  // this read is out makes it stale.
  const grant = codexGrantKey(creds);
  const account = codexAccountKey(creds);
  const generation = codexUsageGeneration(creds.alias, grant, account);
  const ticket = codexReadTicket();
  // A relative reset time (reset_after_seconds) is counted from when this read started.
  const startedAt = Date.now();
  try {
    const res = await fetchImpl(CODEX_USAGE_URL, { method: 'GET', headers: codexWhamHeaders(creds, false), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) { await res.text().catch(() => ''); return false; }
    const body: unknown = await res.json();
    // The whole answer is read before anything is recorded: one with a part that is not valid leaves what
    // was known, windows and counts, as it was.
    const read = readCodexUsageBody(body, startedAt);
    if (!read) return false;
    // Room is noted for the account the login names, with the ticket this read took as it began.
    if (account) noteCodexRoom(account, read.usage, ticket, Date.now());
    if (generation !== codexUsageGeneration(creds.alias, grant, account)) return false;
    recordCodexResetCredits(creds.alias, read.credits, grant, generation, ticket, account);
    recordCodexUsage(creds.alias, read.usage, generation, grant, ticket, account);
    return true;
  } catch {
    return false;
  }
}

/** Seed every seat that has no reading, or one older than `maxAgeMs`. Returns the aliases read. */
export async function seedStaleCodexUsage(
  seats: readonly CodexAccountCredentials[],
  maxAgeMs: number,
  now: number = Date.now(),
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const stale = seats.filter((s) => {
    const u = codexUsageFor(s.alias, codexGrantKey(s));
    const credits = codexResetCreditsFor(s.alias, codexGrantKey(s));
    return !u || now - u.observedAt > maxAgeMs || !credits || now - credits.observedAt > maxAgeMs;
  });
  const results = await Promise.all(stale.map(async (s) => ((await seedCodexUsage(s, fetchImpl)) ? s.alias : null)));
  return results.filter((a): a is string => a !== null);
}

/**
 * The reset-credit endpoint, beside /wham/usage on the backend base. Its own setting: a working
 * DARIO_CODEX_USAGE_URL override says nothing about where the resets are listed.
 */
export const CODEX_RESET_CREDITS_URL =
  process.env.DARIO_CODEX_RESET_CREDITS_URL || `${CODEX_BACKEND_BASE_URL.replace(/\/+$/, '').replace(/\/codex$/, '')}/wham/rate-limit-reset-credits`;


/**
 * Whether a /wham/usage body puts the seat at its limit now, by the rule codexHeadroom applies: a window
 * at 100% that has not rolled over, or the backend's limit flag unless every window it could refer to
 * has rolled. The flag counts with no window at all. Null when the body is not a usage reading.
 */
export function codexUsageAtLimit(body: unknown, now: number = Date.now()): boolean | null {
  const reading = parseCodexUsageEndpoint(body, now);
  return reading === null ? null : usageHeadroom(reading, now) === 0;
}

/**
 * Which limit a reading is at, by what stays the same while it lasts: the live windows at 100%, each
 * by its slot and length. A flag, another window, or a reset time worked out from a relative
 * `reset_after_seconds` (it moves on every read) is not part of it. A limit on the flag alone, with no
 * window at 100%, is the slot 'any'.
 */
type HeldSlot = { slot: 'primary' | 'secondary' | 'any'; windowMinutes: number | null };
function limitIdentity(u: CodexUsage, now: number): HeldSlot[] {
  const at: HeldSlot[] = (['primary', 'secondary'] as const)
    .filter((slot) => { const w = u[slot]; return w !== null && (w.resetAt === null || w.resetAt > now) && w.usedPercent >= 100; })
    .map((slot) => ({ slot, windowMinutes: u[slot]!.windowMinutes }));
  return at.length ? at : [{ slot: 'any', windowMinutes: null }];
}
const sameSlot = (a: HeldSlot, b: HeldSlot): boolean => a.slot === b.slot && a.windowMinutes === b.windowMinutes;
/**
 * Per ChatGPT account (codexAccountKey, the lock's key, so every login of the account shares it): the
 * limit a reset was last spent on, the read sequence's value when the spend was classified (its epoch),
 * and whether that spend was confirmed or is unresolved. Each held limit stays held until a read that
 * started after the epoch shows it with room (codexRoomSeenSince), through any login of the account; a
 * reading that shows another window, or the flag alone, is not room.
 */
type ResetHold = { slots: HeldSlot[]; epoch: number; state: 'confirmed' | 'unresolved'; redeemRequestId: string };
const spentLimits = new Map<string, ResetHold>();
/** The clock the last check before a consume reads (test seam: _setCodexResetClockForTest). */
let resetClock: () => number = () => Date.now();
export function _setCodexResetClockForTest(clock: (() => number) | null): void { resetClock = clock ?? (() => Date.now()); }
/** Test seam: awaited after the last login check, just before the last check at the POST. */
let beforeDispatch: (() => Promise<void>) | null = null;
export function _setCodexBeforeDispatchForTest(fn: (() => Promise<void>) | null): void { beforeDispatch = fn; }
/** Test seam: awaited after a used reset is recorded, just before the read-back's last login lookup. */
let beforeReadBack: (() => Promise<void>) | null = null;
export function _setCodexBeforeReadBackForTest(fn: (() => Promise<void>) | null): void { beforeReadBack = fn; }
/** Test seam. */
export function _resetCodexResetStateForTest(): void { spentLimits.clear(); }
/** The statuses a reset list gives a credit once it has been redeemed. Anything else proves nothing. */
const USED_STATUSES = new Set(['redeemed', 'consumed', 'used']);

/** One reset at a time per ChatGPT account, in this process (another dario sharing the seat is not held). */
const resetLocks = new Map<string, Promise<unknown>>();
function withResetLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = resetLocks.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  resetLocks.set(key, tail);
  void tail.then(() => { if (resetLocks.get(key) === tail) resetLocks.delete(key); });
  return run;
}

export type CodexResetCreditOutcome =
  | { ok: true; creditId: string; redeemRequestId: string; expiresAt: string | null; usageFresh: boolean; grant: string }
  | {
      ok: false; status: 409 | 502;
      /** not_spent: no reset was used. unknown: one may have been; read the account before trying again. */
      outcome: 'not_spent' | 'unknown';
      error: string; creditId?: string; redeemRequestId?: string; upstream?: string;
    };

type ResetCredit = { id?: unknown; status?: unknown; is_supported_by_plan?: unknown; expires_at?: unknown };

/**
 * Use one of a seat's one-time rate-limit resets, if the seat is at its limit and holds one.
 *
 * Held per ChatGPT account (withResetLock); inside the hold the seat's login is checked again (a seat
 * removed or replaced while the call waited is a 409). Then: read usage (409 unless at the limit by the
 * headroom rule; 409 too when a reset was already spent on this same limit and usage has not moved, or an
 * earlier spend on it is unresolved), list the resets, read usage and the login once more just before the
 * POST, post the consume, and list the resets again. That list is the acknowledgement: the credit with a
 * redeemed status is a reset used (200); still available after a 4xx refusal is a reset not used (502,
 * not_spent); anything else (a 5xx, a request that did not complete, a credit expired or missing, a list
 * that cannot be read or has entries of the wrong shape) is outcome unknown (502), with the credit and
 * redeem_request_id kept and the seat's cached usage forgotten. After a reset is used the usage is read
 * again; when that fails the cached usage is forgotten too (usageFresh false).
 */
export async function consumeCodexResetCredit(
  creds: CodexAccountCredentials,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 15_000,
): Promise<CodexResetCreditOutcome> {
  // A reset is locked, held and released per ChatGPT account, the one the login's id token names. A login
  // whose token names none could not share a hold with the account's other logins, so it uses no reset.
  const key = codexAccountKey(creds);
  if (key === null) {
    return { ok: false, status: 409, outcome: 'not_spent', error: "this seat's token names no ChatGPT account, so no reset is used on it: a hold on its limit could not be shared with the account's other logins (logging in again gives one)" };
  }
  return withResetLock(key, () => consumeHeld(creds, [key], fetchImpl, timeoutMs));
}

/** The consume endpoint beside a reset list URL: `/consume` on its path, its query kept. Null for a URL that is none. */
export function consumeUrlOf(listUrl: string): string | null {
  try {
    const u = new URL(listUrl);
    u.pathname = `${u.pathname.replace(/\/+$/, '')}/consume`;
    return u.toString();
  } catch {
    return null;
  }
}

async function consumeHeld(
  creds: CodexAccountCredentials,
  keys: string[],
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<CodexResetCreditOutcome> {
  // The account's readings are watched for as long as this call runs, and no longer.
  const watch = codexWatchReadings(keys[0], codexReadEpoch());
  try {
    return await consumeWatched(creds, keys, fetchImpl, timeoutMs, watch);
  } finally {
    codexUnwatchReadings(watch);
  }
}

async function consumeWatched(
  creds: CodexAccountCredentials,
  keys: string[],
  fetchImpl: typeof fetch,
  timeoutMs: number,
  watch: ReturnType<typeof codexWatchReadings>,
): Promise<CodexResetCreditOutcome> {
  const read = codexWhamHeaders(creds, false);
  const grant = codexGrantKey(creds);
  const sameLogin = async (): Promise<boolean> => {
    const current = await loadCodexAccount(creds.alias).catch(() => null);
    return current !== null && codexGrantKey(current) === grant;
  };
  const changed: CodexResetCreditOutcome = { ok: false, status: 409, outcome: 'not_spent', error: 'the seat was removed or replaced while this call waited; nothing was used' };
  if (!(await sameLogin())) return changed;
  // Taken while the login is confirmed current, for every write this call makes before the consume.
  const generation = codexUsageGeneration(creds.alias, grant, keys[0]);
  /** A GET whose body is JSON; any failure, an unreadable body included, is a message. */
  const getJson = async (url: string): Promise<{ ok: true; body: unknown } | { ok: false; error: string }> => {
    let res: Response;
    try { res = await fetchImpl(url, { method: 'GET', headers: read, signal: AbortSignal.timeout(timeoutMs) }); }
    catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
    if (!res.ok) { await res.text().catch(() => ''); return { ok: false, error: `upstream HTTP ${res.status}` }; }
    try { return { ok: true, body: JSON.parse(await res.text()) as unknown }; }
    catch { return { ok: false, error: 'the body is not JSON' }; }
  };
  let identity: HeldSlot[] = [];
  // The readings the two checks authorized the consume on, the first and the last. Both are read again
  // against the clock just before the POST: a window the first saw roll over meanwhile, even if a new one of
  // the same slot and length has filled since, is not the limit this call checked.
  let firstAuthorizing: CodexUsage | null = null;
  let authorizing: CodexUsage | null = null;
  // The ticket the first check's read took: any room seen by a read started after it contradicts the limit.
  let firstTicket = 0;
  const checkLimit = async (again: boolean): Promise<CodexResetCreditOutcome | null> => {
    const ticket = codexReadTicket();
    if (!again) firstTicket = ticket;
    // A reset time the answer gives relative to itself (reset_after_seconds) is counted from when this
    // read started, never from when its answer was received: a slow answer cannot extend a window.
    const startedAt = Date.now();
    const u = await getJson(CODEX_USAGE_URL);
    if (!u.ok) return { ok: false, status: 502, outcome: 'not_spent', error: `reading usage failed (${u.error})` };
    const now = Date.now();
    const read = readCodexUsageBody(u.body, startedAt);
    if (read === null) return { ok: false, status: 502, outcome: 'not_spent', error: 'reading usage failed (the answer is not a usage reading)' };
    const reading = read.usage;
    for (const key of keys) noteCodexRoom(key, reading, ticket, now);
    recordCodexResetCredits(creds.alias, read.credits, grant, generation, ticket, keys[0]);
    recordCodexUsage(creds.alias, reading, generation, grant, ticket, keys[0]);
    // Not at the limit: no reset now. A hold stands; only the per-limit room check below releases it.
    if (usageHeadroom(reading, now) !== 0) {
      return {
        ok: false, status: 409, outcome: 'not_spent',
        error: again
          ? 'the seat came off its limit before the reset was used (a window rolled over, or another reset landed); a reset now would be wasted'
          : 'this seat is not at its limit (no live window at 100%, and no limit flag that a live window could carry); a reset would be wasted',
      };
    }
    const seen = limitIdentity(reading, now);
    if (again && (seen.length !== identity.length || !seen.every((s) => identity.some((i) => sameSlot(i, s))))) {
      return { ok: false, status: 409, outcome: 'not_spent', error: 'the limit changed while this call ran (another window reached it, or one rolled over); nothing was used: call again to act on the limit as it is now' };
    }
    identity = seen;
    if (!again) firstAuthorizing = reading;
    authorizing = reading;
    // Each held limit is released only by a read that started after the hold's epoch and showed it with
    // room, under any key of this login, whatever the reading now shows: a window in place of the flag, or
    // the flag in place of a window, is not room.
    let spent: ResetHold | undefined;
    for (const key of keys) {
      const hold = spentLimits.get(key);
      if (!hold) continue;
      const still = hold.slots.filter((h) => !keys.some((k) => codexRoomSeenSince(k, codexLimitKey(h.slot, h.windowMinutes), hold.epoch)));
      if (still.length === 0) spentLimits.delete(key);
      else spent ??= hold;
    }
    if (spent) {
      return {
        ok: false, status: 409, outcome: 'not_spent',
        error: spent.state === 'confirmed'
          ? 'a reset was already used on this limit and usage has not caught up yet; this dario uses no other reset on it until usage shows the seat off this limit'
          : `an earlier reset on this limit is unresolved (redeem_request_id ${spent.redeemRequestId}); this dario uses no other reset on it until usage shows the seat off this limit (a restart clears the hold)`,
      };
    }
    return null;
  };
  /** The reset list, every entry an object with a string id and status, or a message. */
  const listCredits = async (): Promise<{ ok: true; credits: Array<ResetCredit & { id: string; status: string }> } | { ok: false; error: string }> => {
    const r = await getJson(CODEX_RESET_CREDITS_URL);
    if (!r.ok) return r;
    const list = r.body as { credits?: unknown } | null;
    if (!list || typeof list !== 'object' || !Array.isArray(list.credits)) return { ok: false, error: 'the answer is not a list of resets' };
    if (!list.credits.every((c) => c !== null && typeof c === 'object' && typeof (c as ResetCredit).id === 'string' && typeof (c as ResetCredit).status === 'string')) {
      return { ok: false, error: 'the list holds entries without an id and a status' };
    }
    const ids = list.credits.map((c) => (c as ResetCredit).id);
    if (list.credits.some((c) => !(c as ResetCredit).id || !(c as ResetCredit).status)) return { ok: false, error: 'the list holds an entry with an empty id or status' };
    if (new Set(ids).size !== ids.length) return { ok: false, error: 'the list names one id more than once' };
    return { ok: true, credits: list.credits as Array<ResetCredit & { id: string; status: string }> };
  };

  const first = await checkLimit(false);
  if (first) return first;
  const listed = await listCredits();
  if (!listed.ok) return { ok: false, status: 502, outcome: 'not_spent', error: `listing resets failed (${listed.error})` };
  const credit = listed.credits.find((c) => c.status === 'available' && c.is_supported_by_plan !== false);
  if (!credit) return { ok: false, status: 409, outcome: 'not_spent', error: 'this seat holds no available reset' };
  const again = await checkLimit(true);
  if (again) return again;
  if (!(await sameLogin())) return changed;
  if (beforeDispatch) await beforeDispatch();
  // The last await is behind us: the limit that authorized the consume must still be live now. A window
  // whose reset time has passed meanwhile, or a limit that is no longer the one checked, uses nothing; nor
  // does one that a read of the account started since the first check has seen with room. Only the limits
  // that authorized it count (a flag-only limit is 'any'): room on another window is not room on this one.
  if (identity.some((s) => keys.some((k) => codexRoomSeenSince(k, codexLimitKey(s.slot, s.windowMinutes), firstTicket)))) {
    return { ok: false, status: 409, outcome: 'not_spent', error: 'a read since this call began shows the seat with room on this limit; nothing was used' };
  }
  {
    const at = resetClock();
    const stillLive = (r: CodexUsage | null): boolean => {
      if (r === null || usageHeadroom(r, at) !== 0) return false;
      const live = limitIdentity(r, at);
      return live.length === identity.length && live.every((s) => identity.some((i) => sameSlot(i, s)));
    };
    // The newest reading of the account on each authorizing limit (a poll, a model answer, another login,
    // or this call's own read) must still say it is live now, by the rule routing applies: a window still
    // full and not rolled, the seat as a whole ('any') still without headroom.
    const newestSaysLive = (s: HeldSlot): boolean => {
      const newest = watch.byLimit.get(codexLimitKey(s.slot, s.windowMinutes));
      if (!newest) return true;
      if (s.slot === 'any') return usageHeadroom(newest.u, at) === 0;
      const w = newest.u[s.slot];
      return w !== null && w.windowMinutes === s.windowMinutes && w.usedPercent >= 100 && (w.resetAt === null || w.resetAt > at);
    };
    if (!identity.every(newestSaysLive) || !stillLive(firstAuthorizing) || !stillLive(authorizing)) {
      return { ok: false, status: 409, outcome: 'not_spent', error: 'the limit rolled over or changed just before the reset would have been used; nothing was used' };
    }
  }

  const creditId = credit.id;
  const redeemRequestId = randomUUID();
  const consumeUrl = consumeUrlOf(CODEX_RESET_CREDITS_URL);
  if (consumeUrl === null) return { ok: false, status: 502, outcome: 'not_spent', error: 'the reset endpoint setting is no URL' };
  const spentOn = identity;
  let posted: { status: number; upstream: string } | { error: string };
  try {
    const res = await fetchImpl(consumeUrl, {
      method: 'POST',
      headers: codexWhamHeaders(creds, true),
      body: JSON.stringify({ credit_id: creditId, redeem_request_id: redeemRequestId }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The status stands on its own: a body that cannot be read leaves the status as ChatGPT gave it.
    let upstream = '';
    try { upstream = (await res.text()).slice(0, 500); } catch { /* the status is the answer */ }
    posted = { status: res.status, upstream };
  } catch (err) {
    posted = { error: err instanceof Error ? err.message : String(err) };
  }
  // The acknowledgement: the account's own list, read again.
  const after = await listCredits();
  const entry = after.ok ? after.credits.find((c) => c.id === creditId) : undefined;
  const state = !after.ok || !entry ? 'unknown' : entry.status === 'available' ? 'available' : USED_STATUSES.has(entry.status) ? 'used' : 'unknown';
  const expiresAt = typeof credit.expires_at === 'string' ? credit.expires_at : null;
  // The seat's cached usage is this login's to forget and read again: a seat replaced meanwhile is left as it is.
  const stillThisLogin = await sameLogin();
  // The hold's epoch: the outcome is classified here, before any read-back starts, so only a read that
  // starts from now on can show the limit with room.
  const epoch = codexReadEpoch();
  // A reset used, or whose use is unresolved, changes the account's usage for every login of it: all the
  // account has cached is forgotten, under any alias or login, and its reads still out are fenced. Another
  // account's readings, a replacement's under this alias included, are left as they are.
  const usedOrUnresolved = state === 'used' || !(state === 'available' && 'status' in posted && posted.status >= 400 && posted.status < 500);
  if (usedOrUnresolved) forgetCodexAccount(keys[0]);
  if (state === 'used') {
    for (const key of keys) spentLimits.set(key, { slots: spentOn, epoch, state: 'confirmed', redeemRequestId });
    if (beforeReadBack) await beforeReadBack();
    // Read back only while this login is still the seat's: checked now, not by the answer taken earlier.
    const usageFresh = stillThisLogin && (await sameLogin()) ? await seedCodexUsage(creds, fetchImpl) : false;
    return { ok: true, creditId, redeemRequestId, expiresAt, usageFresh, grant };
  }
  if (state === 'available' && 'status' in posted && posted.status >= 400 && posted.status < 500) {
    return { ok: false, status: 502, outcome: 'not_spent', error: `consuming the reset failed: upstream HTTP ${posted.status}; the reset is still listed as available`, creditId, redeemRequestId, upstream: posted.upstream };
  }
  for (const key of keys) spentLimits.set(key, { slots: spentOn, epoch, state: 'unresolved', redeemRequestId });
  const why = 'error' in posted
    ? `the consume request did not complete (${posted.error})`
    : !after.ok
      ? `ChatGPT answered ${posted.status} and the resets could not be listed again (${after.error})`
      : !entry
        ? `ChatGPT answered ${posted.status} and the reset is no longer listed`
        : `ChatGPT answered ${posted.status} and lists the reset as ${entry.status}`;
  return {
    ok: false, status: 502, outcome: 'unknown',
    error: `consume outcome unknown: ${why}; read GET /admin/codex/accounts?refresh=1 before trying again`,
    creditId, redeemRequestId, ...('upstream' in posted ? { upstream: posted.upstream } : {}),
  };
}

/** Originator string the codex CLI identifies itself with. */
const CODEX_ORIGINATOR = 'codex_cli_rs';

/**
 * Client version sent on the model-discovery call. The backend REQUIRES the
 * `client_version` query parameter and rejects the request without it; the
 * value tracks a released codex CLI. Bump it when the backend starts gating on
 * a newer one — it is a constant precisely so that stays a one-line change.
 */
// The backend gates newer models by the client version it is told: the same
// seat lists `gpt-6-astra` from 0.153.0 and not before, so an old default
// hides a model the plan already includes. Keep this at a released Codex CLI
// version, and move it when a model the plan includes is missing from the
// list (dario#1842).
export const CODEX_CLIENT_VERSION = process.env.DARIO_CODEX_CLIENT_VERSION || '0.177.1';

/**
 * Which models a subscription may use is decided by the backend, not by us, and
 * the set moves (it is per-account, and changes as new slugs ship). Hardcoded
 * name patterns do not work: `gpt-5-codex`, `codex-*`, `gpt-5`, `gpt-5.1`, `o3`
 * and `gpt-4.1` all 400 with "The '<model>' model is not supported when using
 * Codex with a <plan> account". So the routable set is DISCOVERED — GET
 * `${base}/models?client_version=…` with the account's own headers, keeping the
 * entries the backend marks visible.
 *
 * Cached per process because it gates routing on every request; a stale entry
 * costs at most one upstream 400, and the TTL is short.
 */
const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;
/** Failures cache too, briefly, so an outage isn't one fetch per request. */
const MODEL_CACHE_ERROR_TTL_MS = 60 * 1000;

interface ModelCacheEntry {
  slugs: readonly string[];
  fetchedAt: number;
  ttlMs: number;
  known: boolean;
  /** The login whose read this is (codexGrantKey). An alias added again holds another login, and this list is not its. */
  grant: string;
}

const modelCache = new Map<string, ModelCacheEntry>();

/** Test seam — drop the discovery cache. */
export function clearCodexModelCache(): void {
  modelCache.clear();
  pendingModelReads.clear();
  backgroundListReads.clear();
}

interface CodexModelsResponse {
  models?: Array<{ slug?: string; id?: string; visibility?: string }>;
  data?: Array<{ slug?: string; id?: string; visibility?: string }>;
}

/**
 * Slugs the backend lists for this account. `visibility` separates models meant
 * for a picker ("list") from internal ones ("hide" — e.g. `gpt-reserve`,
 * `codex-auto-review`); only listed ones are routable and advertisable.
 * Throws on a non-2xx or unparseable response; getCodexModelSlugs absorbs it.
 */
export async function fetchCodexModels(
  creds: CodexAccountCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<readonly string[]> {
  const base = CODEX_BACKEND_BASE_URL.replace(/\/$/, '');
  const target = `${base}/models?client_version=${encodeURIComponent(CODEX_CLIENT_VERSION)}`;
  const headers = buildCodexHeaders(creds);
  // Discovery is JSON, not SSE — the shared header builder asks for a stream.
  headers['Accept'] = 'application/json';
  const res = await fetchImpl(target, { method: 'GET', headers, signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`codex /models ${res.status}`);
  const parsed = (await res.json()) as CodexModelsResponse;
  const entries = parsed?.models ?? parsed?.data;
  if (!Array.isArray(entries)) throw new Error('codex /models did not return a model list');
  const slugs: string[] = [];
  for (const m of entries) {
    const slug = m?.slug ?? m?.id;
    if (typeof slug !== 'string' || slug.length === 0) continue;
    // Absent visibility counts as listed: a backend that stops sending the
    // field should degrade to "offer everything", not to "offer nothing".
    if (m.visibility != null && m.visibility !== 'list') continue;
    slugs.push(slug);
  }
  return slugs;
}

/**
 * Cached {@link fetchCodexModels}, keyed by account alias. Never throws — an
 * unreachable backend yields the last known set, or an empty one, which means
 * "route nothing here by name". An explicit `codex:`/`chatgpt:` prefix still
 * routes, so discovery being down never makes the engine unusable.
 */
/** What the proxy learns from one forwarded codex request — enough for an
 *  analytics row and a log line. Reported once per request, on every exit
 *  that answered the client; a DECLINE (deferred to the Claude pool) reports
 *  nothing, since the Claude path records what it then serves. */
export interface CodexForwardOutcome {
  status: number;
  latencyMs: number;
  /** First outbound fetch → upstream response headers, ms: the seat's time to first byte (the served attempt when a refresh forced a retry). 0 when nothing went out. */
  upstreamTtfbMs: number;
  /** First outbound fetch → the report, ms: the seat's time including its body. 0 when nothing went out. */
  upstreamMs: number;
  /** Net of the cached prefix (Anthropic convention; see splitResponsesUsage). */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  /** Reasoning tokens counted inside outputTokens (Responses
   *  `output_tokens_details.reasoning_tokens`); 0 when the backend sent none. */
  reasoningTokens: number;
  stream: boolean;
  model: string;
  alias: string;
  /** What the request shared with the previous one on its cache key (src/cache-trace.ts). Absent when no key went out. */
  cache?: CodexCacheTrace;
  /** The login the last attempt went out with, and when it was sent; the login a 2xx accepted. Absent when nothing went out. */
  sentWith?: { expiresAt: number; grantedAt?: number; at: number };
}

/** The cache trace of one request, with the key it went out under (`traceKey()`: a caller's own key only as a digest). */
export interface CodexCacheTrace extends CacheTraceResult {
  key: string;
}

// One trace per process: the comparison is between consecutive requests on a
// key, whichever seat or client path they came through.
let cacheTrace = new CacheTrace();

export function _resetCacheTraceForTest(): void {
  cacheTrace = new CacheTrace();
}

/**
 * Make a request the one the next request on its key compares with. Called
 * once a seat has accepted it: a declined attempt retried on a peer is the
 * same request, and must not become its own predecessor.
 */
function rememberTrace(traced: CacheTraceInput | undefined): void {
  if (!traced) return;
  try { cacheTrace.remember(traced); } catch { /* the trace is a reading, not a step of the request */ }
}

/** Why a forward DECLINED, for the caller's cool-down bookkeeping. `status` is
 *  the upstream status, or 0 when the request never got one (transport). */
export interface CodexDecline {
  status: number;
  retryAfterMs: number | null;
  retryAfter?: string;
  report?: (status: number) => void;
  /** The seat that declined. Without it a caller can cool the provider but
   *  not the account, which is the whole point of a pool. */
  alias: string;
}

interface CodexRetryPeer {
  onAuthUnavailable(): number;
  onAccepted(): void;
}

function codexDecline(response: Response, alias: string, report: (status: number) => void): CodexDecline {
  const value = response.headers.get('retry-after');
  let retryAfter: string | undefined;
  let retryAfterMs: number | null = null;
  if (value) {
    const asctime = /^[A-Z][a-z]{2} [A-Z][a-z]{2} (?: [1-9]|[12]\d|3[01]) \d{2}:\d{2}:\d{2} \d{4}$/.test(value);
    const rfc850 = /^[A-Z][a-z]+, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT$/.test(value);
    if (/^\d+$/.test(value) || asctime || rfc850 || new Date(value).toUTCString() === value) {
      retryAfterMs = parseRetryAfterMs(asctime ? value + ' GMT' : value);
      if (retryAfterMs !== null) retryAfter = value;
    }
  }
  return { status: response.status, retryAfter, retryAfterMs, alias, report };
}

/** The cached slug list for an alias WITHOUT fetching. For the admin surface:
 *  a status read must never cost an upstream call or a token refresh. */
export function peekCodexModelSlugs(alias: string): readonly string[] | null {
  const hit = modelCache.get(alias);
  return hit ? hit.slugs : null;
}

function codexCatalogLogin(seat: CodexAccountCredentials): string {
  const grant = codexGrantKey(seat);
  if (codexHasGrantTime(seat)) return `${grant}:${extractChatGPTSubject(seat.idToken) ?? ''}`;
  const fingerprint = createHash('sha256').update(JSON.stringify([seat.accessToken, seat.refreshToken])).digest('hex');
  return `${grant}:${fingerprint}`;
}

export function cachedCodexCatalog(seat: CodexAccountCredentials): {
  slugs: readonly string[];
  current: boolean;
  authoritative: boolean;
  known: boolean;
} {
  const hit = modelCache.get(seat.alias);
  if (!hit || hit.grant !== codexCatalogLogin(seat)) return { slugs: [], current: false, authoritative: false, known: false };
  const current = Date.now() - hit.fetchedAt < hit.ttlMs;
  return { slugs: hit.slugs, current, authoritative: current && hit.ttlMs === MODEL_CACHE_TTL_MS, known: hit.known === true };
}

export function carryCodexCatalog(before: CodexAccountCredentials, after: CodexAccountCredentials): void {
  const hit = modelCache.get(before.alias);
  if (hit && hit.grant === codexCatalogLogin(before)) {
    modelCache.set(after.alias, { ...hit, grant: codexCatalogLogin(after) });
  }
}

/**
 * alias and login -> the read of that login's list now running. `forRequest`
 * is false while only a background read wants the answer.
 */
const pendingModelReads = new Map<string, { read: Promise<readonly string[]>; forRequest: boolean }>();

export async function getCodexModelSlugs(
  creds: CodexAccountCredentials,
  fetchImpl: typeof fetch = fetch,
): Promise<readonly string[]> {
  return readCodexModelSlugs(creds, fetchImpl, true);
}

async function readCodexModelSlugs(
  creds: CodexAccountCredentials,
  fetchImpl: typeof fetch,
  forRequest: boolean,
): Promise<readonly string[]> {
  const grant = codexCatalogLogin(creds);
  const cached = modelCache.get(creds.alias);
  // A list another login read under this alias (the seat was signed in again) is not this login's.
  const hit = cached && cached.grant === grant ? cached : undefined;
  if (hit && Date.now() - hit.fetchedAt < hit.ttlMs) return hit.slugs;
  // One read per login at a time. A second caller, a background read included,
  // takes the answer of the read already running: two reads of one seat could
  // otherwise finish out of order, and a late failure would replace the list
  // the other had just stored.
  const pendingKey = `${creds.alias} ${grant}`;
  const running = pendingModelReads.get(pendingKey);
  if (running) {
    if (forRequest) running.forRequest = true;
    return running.read;
  }
  const pending = { read: Promise.resolve<readonly string[]>([]), forRequest };
  pending.read = (async (): Promise<readonly string[]> => {
    try {
      const slugs = await fetchCodexModels(creds, fetchImpl);
      modelCache.set(creds.alias, { slugs, fetchedAt: Date.now(), ttlMs: MODEL_CACHE_TTL_MS, grant, known: true });
      return slugs;
    } catch {
      // A failed background read of a login with no list leaves it unread. An
      // empty list in the cache would tell the failover scan the seat serves
      // nothing, where a seat whose list is unknown gets a try.
      if (!pending.forRequest && !hit) return [];
      const slugs = hit?.slugs ?? [];
      modelCache.set(creds.alias, { slugs, fetchedAt: Date.now(), ttlMs: MODEL_CACHE_ERROR_TTL_MS, grant, known: hit?.known ?? false });
      return slugs;
    }
  })();
  pendingModelReads.set(pendingKey, pending);
  try {
    return await pending.read;
  } finally {
    if (pendingModelReads.get(pendingKey) === pending) pendingModelReads.delete(pendingKey);
  }
}

/** alias -> when a background read of its list last started, and that read while it runs. */
const backgroundListReads = new Map<string, { startedAt: number; running: Promise<void> | null }>();

/**
 * Read a seat's list without making any request wait for it. One read at a
 * time per seat, and none started within MODEL_CACHE_ERROR_TTL_MS of the last
 * start: a failed background read stores nothing (readCodexModelSlugs), so
 * without the spacing a seat whose list cannot be read would be asked on
 * every request.
 */
function readCodexModelsInBackground(creds: CodexAccountCredentials, now: number): void {
  const last = backgroundListReads.get(creds.alias);
  if (last && (last.running || now - last.startedAt < MODEL_CACHE_ERROR_TTL_MS)) return;
  // A record that no longer spaces anything is dropped, so a seat since removed does not stay here.
  for (const [alias, r] of backgroundListReads) {
    if (!r.running && now - r.startedAt >= MODEL_CACHE_ERROR_TTL_MS) backgroundListReads.delete(alias);
  }
  const entry: { startedAt: number; running: Promise<void> | null } = { startedAt: now, running: null };
  entry.running = getFreshCodexAccount(creds)
    .then((fresh) => readCodexModelSlugs(fresh, fetch, false))
    .then(() => undefined, () => undefined)
    .finally(() => { entry.running = null; });
  backgroundListReads.set(creds.alias, entry);
}

export function prewarmCodexCatalog(seat: CodexAccountCredentials): void {
  readCodexModelsInBackground(seat, Date.now());
}

/** Test seam: resolves when no background list read is running. */
export async function _codexBackgroundListReadsSettled(): Promise<void> {
  await Promise.all([...backgroundListReads.values()].map((r) => r.running));
}

/**
 * Whether a request routed on `models` can be forwarded to `seat` unchanged:
 * the seat's own list names the same models. Routing reads one seat's list, so
 * a seat with that same list gives the request the same route, the same wire
 * name and the same fallback.
 *
 * Only a list read from the backend by the login the seat holds now, and still
 * inside its lifetime, counts. Anything else (never read, past its lifetime,
 * kept after a failed read, read by a login since replaced under the alias)
 * answers false and is read in the background, so the request in hand never
 * waits on it and a later one can use the seat.
 */
export function codexSeatHasSameModels(seat: CodexAccountCredentials, models: readonly string[]): boolean {
  const now = Date.now();
  const hit = modelCache.get(seat.alias);
  const fresh = hit !== undefined && hit.ttlMs === MODEL_CACHE_TTL_MS && now - hit.fetchedAt < hit.ttlMs
    && hit.grant === codexCatalogLogin(seat);
  if (!hit || !fresh) {
    readCodexModelsInBackground(seat, now);
    return false;
  }
  const names = new Set(models.map((m) => m.toLowerCase()));
  const own = new Set(hit.slugs.map((m) => m.toLowerCase()));
  return names.size === own.size && [...names].every((m) => own.has(m));
}

/**
 * Whether a request naming `model` should be served from the subscription: the
 * name matches a discovered slug. Pure, with the slugs injected, so routing is
 * testable without network — and checked BEFORE openai-backend's
 * `isOpenAIModel` (the codex adapter has the higher priority), so a discovered
 * `gpt-5.5` reaches the subscription while a plain `gpt-4o` still reaches a
 * configured API-key backend.
 */
export function isCodexModel(model: string, slugs: readonly string[]): boolean {
  if (!model) return false;
  const m = model.toLowerCase();
  return slugs.some(s => s.toLowerCase() === m);
}

/**
 * A pool-fallback value may name a CHAIN — `gpt-5.6-sol,claude-sonnet-5` — and
 * each provider takes the first entry it can actually serve. These two pickers
 * are the whole selection rule, kept pure so it is testable without a socket.
 *
 * Reading the chain from both ends is what makes failover SYMMETRIC in v6.0.0:
 * `pickCodexFallback` catches a drained Claude pool, `pickClaudeFallback`
 * catches a ChatGPT subscription that is rate-limited or down. Neither
 * subscription hitting its ceiling can take the whole deployment dark on its
 * own. A single-entry chain keeps the pre-6.0 meaning exactly, so configs
 * written before this release behave identically.
 */
export interface CodexTarget {
  /** The slug as the account lists it — what goes in the outbound body. */
  model: string;
  /** Effort the entry declared through a `:high`-style suffix, if any. */
  effort?: EffortValue;
}

export function pickCodexFallback(
  models: readonly string[],
  slugs: readonly string[],
  allows?: ModelAllows,
): CodexTarget | null {
  for (const m of models) {
    // The name AS WRITTEN wins, and only a name that matches no slug at all is
    // re-read as `model:effort` — the same two-pass rule resolveClaudeTarget
    // uses for chain entries (dario#1161), so a slug that genuinely ends in an
    // effort word keeps priority over the suffix reading.
    //
    // Without the second pass a codex chain entry carrying the very suffix the
    // Claude half accepts (`gpt-5.6-terra:high`) matched nothing and was
    // silently SKIPPED: no error, no log, just a failover the operator
    // configured that never fired (dario#1260).
    //
    // Per entry rather than two passes over the whole list, because the chain is
    // priority-ordered and a full as-written sweep would let a later entry
    // overtake an earlier one purely for being spelled without a suffix.
    // An entry `allows` refuses (a named key's allowlist) is passed over like one no slug lists,
    // and the next entry in the chain is asked.
    if (isCodexModel(m, slugs)) {
      if (!allows || allows(m)) return { model: m };
      continue;
    }
    const eff = parseEffortSuffix(m);
    if (eff.effort && isCodexModel(eff.model, slugs) && (!allows || allows(eff.model))) return { model: eff.model, effort: eff.effort };
  }
  return null;
}

export function pickClaudeFallback(
  models: readonly string[],
  slugs: readonly string[],
  bases: readonly string[] = BAKED_BASE_MODELS,
  resolve?: ModelResolver,
  allows?: ModelAllows,
): string | null {
  // "Not a codex slug" is NOT the same as "the Claude pool can serve it". A
  // typo, a retired model, or an entry meant for some third provider would all
  // pass that test, and the request would be swapped to a model Anthropic 404s
  // on — trading a recoverable 429 for an unrecoverable 404, which is strictly
  // worse than not failing over at all.
  //
  // v6.0.0 shipped this as `/^claude/i`, which was the right DIRECTION (fail
  // closed) and the wrong TEST. It rejected `anthropic:opus`, where the operator
  // named the provider explicitly, and every catalog shorthand (`opus`,
  // `sonnet1m`) — so a legitimate chain entry silently never failed over, which
  // is the same class of quiet wrongness it was written to prevent. It also did
  // nothing about the case where discovery degrades and `slugs` arrives EMPTY,
  // at which point elimination calls every entry Claude-servable.
  //
  // `isClaudeServableModel` is the positive capability test instead, resolved
  // against the live catalog, so aliases work and the limitation the old comment
  // documented as accepted is simply gone.
  //
  // Returns the RESOLVED canonical id, not the entry as written: the caller
  // swaps it into the body after the proxy's own alias pass has already run,
  // so an alias returned raw would reach Anthropic unresolved and 400.
  return pickClaudeTarget(models, slugs, bases, resolve, allows)?.model ?? null;
}

/**
 * {@link pickClaudeFallback} with the effort the winning entry asked for.
 *
 * `claude:opus:high` names BOTH a model and an effort, and the request path
 * honours exactly that spelling for a client-sent model. Selection kept only
 * the model half, so a declined codex request configured that way reached the
 * Claude pool at the pool default effort — the operator's `high` silently
 * dropped (dario#1161). The caller applies `effort` when it rebuilds the
 * Claude-bound request; `undefined` means the entry named no effort and the
 * pool default stands.
 */
export function pickClaudeTarget(
  models: readonly string[],
  slugs: readonly string[],
  bases: readonly string[] = BAKED_BASE_MODELS,
  resolve?: ModelResolver,
  allows?: ModelAllows,
): ClaudeTarget | null {
  for (const m of models) {
    if (isCodexModel(m, slugs)) continue;
    const target = resolveClaudeTarget(m, bases, resolve);
    // Asked of the resolved id, the one that would go upstream, so an alias or an effort suffix in
    // the chain cannot slip past a key's allowlist.
    if (target && (!allows || allows(target.model))) return target;
  }
  return null;
}


type ChatMessage = { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: string };

/**
 * Which Responses field each chat/completions field is translated into.
 *
 * Translation is only half the transport: `toCodexSupportedBody` scrubs the
 * translated body again, so a chat field reaches Codex only when its
 * TRANSLATED name also survives that allowlist. `temperature` and `top_p`
 * are translated by name and `max_tokens`/`max_completion_tokens` become
 * `max_output_tokens` — all four are then scrubbed away, so the diagnostic
 * has to report them as dropped. A caller passing `temperature: 0` needs to
 * hear that precisely because the translation step looks like it worked.
 */
const CHAT_COMPLETIONS_FIELD_TRANSLATIONS: Record<string, string> = {
  model: 'model',
  messages: 'input',
  tools: 'tools',
  tool_choice: 'tool_choice',
  stream: 'stream',
  reasoning_effort: 'reasoning',
  prompt_cache_key: 'prompt_cache_key',
  response_format: 'text',
  temperature: 'temperature',
  top_p: 'top_p',
  max_tokens: 'max_output_tokens',
  max_completion_tokens: 'max_output_tokens',
};
const loggedUnsupportedChatFields = new Set<string>();

/** True when a chat field survives BOTH translation and the Codex scrub. */
export function chatFieldReachesCodex(field: string): boolean {
  const target = CHAT_COMPLETIONS_FIELD_TRANSLATIONS[field];
  return target !== undefined && CODEX_SUPPORTED_FIELDS.includes(target);
}

/** Report each chat field that never reaches Codex, once per process. */
export function logUnsupportedChatFields(body: Record<string, unknown>, verbose: boolean): void {
  if (!verbose) return;
  for (const field of Object.keys(body)) {
    if (chatFieldReachesCodex(field) || loggedUnsupportedChatFields.has(field)) continue;
    loggedUnsupportedChatFields.add(field);
    console.log(`[dario] codex: dropping unsupported chat field ${field}`);
  }
}

/** One `input` item for the Responses API. */
type ResponsesInputItem = Record<string, unknown>;

function messageContentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(part => {
        const p = part as { type?: string; text?: string };
        return typeof p?.text === 'string' ? p.text : '';
      })
      .join('');
  }
  return content == null ? '' : JSON.stringify(content);
}

/** Preserve OpenAI chat text and image_url parts in a Responses user item. */
function chatContentToResponsesParts(content: unknown): Array<Record<string, string>> {
  if (!Array.isArray(content)) return [{ type: 'input_text', text: messageContentToText(content) }];
  const parts: Array<Record<string, string>> = [];
  for (const part of content) {
    const p = part as { type?: unknown; text?: unknown; image_url?: unknown };
    if (p?.type === 'text' && typeof p.text === 'string') {
      parts.push({ type: 'input_text', text: p.text });
      continue;
    }
    if (p?.type === 'image_url') {
      const obj = typeof p.image_url === 'object' && p.image_url !== null
        ? p.image_url as { url?: unknown; detail?: unknown }
        : undefined;
      const imageUrl = typeof p.image_url === 'string' ? p.image_url : obj?.url;
      if (typeof imageUrl === 'string') {
        // `detail` is a fidelity/cost control the Responses input_image part
        // takes too; dropping it silently downgrades a low-detail request to
        // the backend's automatic behaviour and changes image-token cost.
        const detail = obj?.detail;
        parts.push({
          type: 'input_image',
          image_url: imageUrl,
          ...(detail === 'auto' || detail === 'low' || detail === 'high' ? { detail } : {}),
        });
      }
    }
  }
  return parts;
}

/**
 * Translate a chat/completions `tool_choice` into the Responses shape.
 *
 * The two APIs agree on the string forms ("auto"/"none"/"required") but not on
 * the forced-tool form: chat/completions nests the name under `function`,
 * Responses takes it FLAT. Forwarding the nested form verbatim makes the Codex
 * backend answer 400 "Missing required parameter: 'tool_choice.name'", which is
 * what every client that forces a tool (Cursor, Continue, Aider) sends. Mirrors
 * translateToolChoice() on the Anthropic path.
 *
 * Anything else passes through untouched: an unknown object is the backend's to
 * reject, not ours to guess at. Pure; exported for tests.
 */
export function toResponsesToolChoice(choice: unknown): unknown {
  if (choice == null || typeof choice !== 'object') return choice;
  const c = choice as { type?: unknown; function?: { name?: unknown } };
  if (c.type !== 'function') return choice;
  const name = c.function?.name;
  if (typeof name === 'string' && name.length > 0) {
    return { type: 'function', name };
  }
  return choice;
}

/**
 * Translate a chat/completions `response_format` into the Responses `text.format`.
 *
 * A JSON schema sits under `json_schema` there and flat here. `strict` is
 * always stated: left out, chat/completions means false, while this backend
 * takes it as true and refuses a schema with an optional property (probed
 * 2026-12-15). Plain text is the default and is not sent. Anything else goes as
 * it is, for the backend to reject. Pure; exported for tests.
 */
export function toResponsesTextFormat(format: unknown): Record<string, unknown> | undefined {
  if (format === null || typeof format !== 'object') return undefined;
  const f = format as { type?: unknown; json_schema?: Record<string, unknown> | null };
  if (f.type === 'text') return undefined;
  if (f.type !== 'json_schema') return { ...f };
  return { ...f.json_schema, type: 'json_schema', strict: f.json_schema?.strict === true };
}

/**
 * Translate an OpenAI chat/completions request body into a Responses request.
 *
 * - system messages collapse into `instructions` (Responses has no system role)
 * - assistant `tool_calls` become `function_call` items, `role: "tool"` replies
 *   become `function_call_output` items, keyed by the same call_id
 * - tools lose the `{type:'function', function:{…}}` nesting; Responses takes
 *   name/description/parameters flat on the tool
 * - `store: false` because dario is a proxy: nothing here is a ChatGPT thread
 *   the user would expect to find in their history
 */
export function chatCompletionsToResponses(body: Record<string, unknown>): Record<string, unknown> {
  const messages = (body.messages as ChatMessage[] | undefined) ?? [];
  const instructions = messages
    .filter(m => m.role === 'system' || m.role === 'developer')
    .map(m => messageContentToText(m.content))
    .filter(t => t.length > 0)
    .join('\n\n');

  const input: ResponsesInputItem[] = [];
  for (const m of messages) {
    if (m.role === 'system' || m.role === 'developer') continue;

    if (m.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: m.tool_call_id ?? '',
        output: messageContentToText(m.content),
      });
      continue;
    }

    if (m.role === 'assistant') {
      const text = messageContentToText(m.content);
      if (text.length > 0) {
        input.push({ role: 'assistant', content: [{ type: 'output_text', text }] });
      }
      const calls = m.tool_calls as
        | Array<{ id?: string; function?: { name?: string; arguments?: string } }>
        | undefined;
      for (const c of calls ?? []) {
        input.push({
          type: 'function_call',
          call_id: c.id ?? '',
          name: c.function?.name ?? '',
          arguments: c.function?.arguments ?? '{}',
        });
      }
      continue;
    }

    input.push({ role: 'user', content: chatContentToResponsesParts(m.content) });
  }

  const out: Record<string, unknown> = {
    model: String(body.model ?? ''),
    input,
    store: false,
    stream: true,
  };
  if (instructions.length > 0) out.instructions = instructions;

  const tools = body.tools as
    | Array<{ type?: string; function?: { name?: string; description?: string; parameters?: unknown; strict?: boolean | null } }>
    | undefined;
  if (Array.isArray(tools) && tools.length > 0) {
    out.tools = tools.map(t => ({
      type: 'function',
      name: t.function?.name ?? '',
      description: t.function?.description,
      parameters: t.function?.parameters ?? { type: 'object', properties: {} },
      // Always stated. A chat/completions tool without `strict` is not strict;
      // a Responses tool without it is left to the backend's default, under
      // which a client's optional parameters came back as required ones
      // (dario#1836). The Codex CLI states `strict: false` on its own tools.
      strict: typeof t.function?.strict === 'boolean' ? t.function.strict : false,
    }));
  }
  if (body.tool_choice != null) out.tool_choice = toResponsesToolChoice(body.tool_choice);
  if (body.temperature != null) out.temperature = body.temperature;
  if (body.top_p != null) out.top_p = body.top_p;
  if (body.max_tokens != null || body.max_completion_tokens != null) {
    out.max_output_tokens = body.max_completion_tokens ?? body.max_tokens;
  }
  if (body.reasoning_effort != null) out.reasoning = { effort: body.reasoning_effort };
  const format = toResponsesTextFormat(body.response_format);
  if (format) {
    out.text = { format };
    // The backend refuses JSON mode unless the word is in `input`, and does not
    // look in `instructions`, where the system message that has it went.
    if (format.type === 'json_object') {
      input.unshift({ type: 'message', role: 'developer', content: 'Answer with a JSON object.' });
    }
  }
  // The public chat/completions API takes this field; a client that sets one
  // (a harness keying on its own conversation id) knows its prefix better
  // than any derivation here can.
  if (typeof body.prompt_cache_key === 'string' && body.prompt_cache_key.length > 0) {
    out.prompt_cache_key = body.prompt_cache_key;
  }

  return out;
}

/** Which wire shape the CLIENT spoke; selects both translation ends. */
export type CodexRequestShape = 'openai' | 'anthropic';

/**
 * The Responses stream has THREE terminal events, not two. Missing
 * `response.failed` is not inert in either direction: on the chat path the
 * stream would end with no finish frame and no `[DONE]` (an SDK parser waits
 * forever or throws), and on the Anthropic path the non-streaming collapse
 * would find no terminal response and hand back a well-formed EMPTY success —
 * a failure that reads as a normal, empty turn. Found by review on dario#1141;
 * the chat-path half was the same bug, pre-existing.
 */
export function isTerminalResponsesEvent(type: string): boolean {
  return type === 'response.completed' || type === 'response.incomplete' || type === 'response.failed';
}

/**
 * Whether a raw Responses SSE line carries a failed terminal event — the same
 * test the chat translator applies once it has parsed the line, run here so a
 * mid-stream continuation guard learns of the failure before the translator's
 * error + `[DONE]` frames are written.
 */
export function isFailedResponsesLine(line: string): boolean {
  if (!line.startsWith('data: ') || !line.includes('"response.')) return false;
  try {
    const e = JSON.parse(line.slice(6)) as { type?: string; response?: unknown };
    return e.type === 'response.failed' || (isTerminalResponsesEvent(e.type ?? '') && isFailedResponse(e.response));
  } catch { return false; }
}

/** True when a terminal Responses payload describes a FAILURE rather than a turn. */
export function isFailedResponse(resp: unknown): boolean {
  if (!resp || typeof resp !== 'object') return false;
  const r = resp as { status?: unknown; error?: unknown };
  return r.status === 'failed' || (r.error !== null && r.error !== undefined);
}

/** The upstream message on a failed Responses payload, for the error body. */
export function failedResponseMessage(resp: unknown): string {
  const e = (resp as { error?: { message?: unknown; code?: unknown } } | null)?.error;
  const msg = e && typeof e.message === 'string' ? e.message : '';
  const code = e && typeof e.code === 'string' ? e.code : '';
  return msg || code || 'the Codex backend ended the response as failed';
}

/** The upstream error code on a failed Responses payload, or null when absent. */
export function failedResponseCode(resp: unknown): string | null {
  const e = (resp as { error?: { code?: unknown } } | null)?.error;
  return e && typeof e.code === 'string' && e.code ? e.code : null;
}

interface ToolCallAccumulator {
  index: number;
  id: string;
  name: string;
  args: string;
}

/** The fields of a Responses function_call item the chat translator reads. */
interface FunctionCallItem {
  type?: string;
  id?: string;
  call_id?: string;
  name?: string;
  arguments?: unknown;
}

/** chat/completions `usage`; `prompt_tokens_details` only when upstream reported details. */
export interface ChatCompletionsUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_tokens_details?: { cached_tokens: number };
}

/**
 * Responses usage -> chat/completions usage. Both OpenAI shapes count the
 * cached prefix INSIDE the prompt total and repeat it under a details object,
 * so this is a rename, not a subtraction: `input_tokens_details.cached_tokens`
 * becomes `prompt_tokens_details.cached_tokens`, which is where every OpenAI
 * SDK and cost dashboard already looks for it.
 */
export function chatCompletionsUsage(u: ResponsesUsage): ChatCompletionsUsage {
  const prompt = typeof u.input_tokens === 'number' ? u.input_tokens : 0;
  const completion = typeof u.output_tokens === 'number' ? u.output_tokens : 0;
  const out: ChatCompletionsUsage = { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
  const d = u.input_tokens_details;
  if (d && typeof d === 'object') {
    out.prompt_tokens_details = { cached_tokens: typeof d.cached_tokens === 'number' && d.cached_tokens > 0 ? d.cached_tokens : 0 };
  }
  return out;
}

/** Per-request token accounting for analytics and the request log. */
export interface CodexTokenUsage {
  /** Net of the cached prefix: the Anthropic convention every analytics row uses. */
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate: number;
  /** The part of `output` that was reasoning; see reasoningTokensFromResponses. */
  reasoning: number;
}

/**
 * The reasoning share of a Responses usage block: `output_tokens_details.
 * reasoning_tokens`, which OpenAI counts inside `output_tokens` the way
 * Anthropic counts thinking inside its output. Rounded and capped at the
 * output it is part of, 0 when absent or malformed, so an analytics row never
 * carries more reasoning than output.
 */
export function reasoningTokensFromResponses(u: unknown, output: number): number {
  if (!u || typeof u !== 'object') return 0;
  const d = (u as { output_tokens_details?: unknown }).output_tokens_details;
  if (!d || typeof d !== 'object') return 0;
  const n = (d as { reasoning_tokens?: unknown }).reasoning_tokens;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.round(n), Math.max(0, Math.floor(output)));
}

/**
 * Terminal Responses usage -> analytics accounting. Delegates the netting to
 * anthropicUsageFromResponses so the analytics row and the Anthropic-shape
 * wire body can never disagree about what "input" means. Null when the
 * stream never delivered usage, or a block with no count in it.
 */
export function splitResponsesUsage(u: unknown): CodexTokenUsage | null {
  if (!u || typeof u !== 'object') return null;
  const { input_tokens, output_tokens } = u as { input_tokens?: unknown; output_tokens?: unknown };
  if (typeof input_tokens !== 'number' && typeof output_tokens !== 'number') return null;
  const a = anthropicUsageFromResponses(u as ResponsesUsage);
  return {
    input: a.input_tokens,
    output: a.output_tokens,
    cacheRead: a.cache_read_input_tokens ?? 0,
    cacheCreate: a.cache_creation_input_tokens ?? 0,
    reasoning: reasoningTokensFromResponses(u, a.output_tokens),
  };
}

/**
 * What an answer that began and never delivered its usage is counted at: the
 * client left part way, or the stream died. The seat read the request and wrote
 * what came back, so neither is 0. Null when no answer had begun.
 */
export function estimatedCodexUsage(requestChars: number, answer: { started: boolean; chars: number }): CodexTokenUsage | null {
  if (!answer.started) return null;
  return { input: estimateTokens(requestChars), output: estimateTokens(answer.chars), cacheRead: 0, cacheCreate: 0, reasoning: 0 };
}

/**
 * The characters of a request body as JSON, less its attachments: the length of a data URL, or of the base64
 * in an `input_audio` or a `source`, says nothing of its tokens.
 * A loop and not JSON.stringify, which runs out of stack on a body nested some 1,500 deep: this counts a request
 * that was answered already, so a body it could not count would be one nobody is charged for.
 */
export function sentChars(body: unknown): number {
  let chars = 0;
  const left: object[] = [];
  const add = (v: unknown): void => {
    if (typeof v === 'object' && v !== null) left.push(v);
    // What JSON has no word for, such as undefined in a list, is a null there.
    else chars += (JSON.stringify(v) ?? 'null').length;
  };
  add(body);
  for (let v = left.pop(); v !== undefined; v = left.pop()) {
    // The brackets and the commas between, here and below.
    if (Array.isArray(v)) {
      chars += 2 + Math.max(0, v.length - 1);
      for (const item of v) add(item);
      continue;
    }
    // A translated request has fields that are undefined, and those do not go out.
    const fields = Object.entries(v).filter(([, value]) => value !== undefined);
    chars += 2 + Math.max(0, fields.length - 1);
    for (const [key, value] of fields) {
      chars += JSON.stringify(key).length + 1;
      const attached = (key === 'image_url' || key === 'url' || key === 'file_data') && typeof value === 'string' && value.startsWith('data:');
      // A content part that is sound, or a picture or file in base64, by its whole shape: a tool's schema may have any of these names.
      const type = 'type' in v ? v.type : undefined;
      const holds = (key === 'input_audio' && type === key) || (key === 'source' && (type === 'image' || type === 'document'));
      const bare = holds && typeof value === 'object' && value !== null && 'data' in value && typeof value.data === 'string';
      add(attached ? '' : bare ? { ...value, data: '' } : value);
    }
  }
  return chars;
}

/**
 * Counts the characters of an answer from its Responses events: text, tool
 * arguments and shown reasoning. A tool call's arguments, or a text, can come
 * in deltas, whole in a closing event, or both; each is counted once.
 */
export function createAnswerCounter(): { push(event: unknown): void; seen(): { started: boolean; chars: number } } {
  const parts = new Map<string, number>();
  let started = false;
  return {
    push(event: unknown): void {
      const e = event as {
        type?: unknown; delta?: unknown; arguments?: unknown; text?: unknown; item_id?: unknown; output_index?: unknown; content_index?: unknown;
        item?: { id?: unknown; type?: unknown; arguments?: unknown; content?: unknown };
      } | null;
      const type = typeof e?.type === 'string' ? e.type : '';
      // `created`, `in_progress`, `queued` and the terminal events are about the response, not part of the answer.
      if (!e || !/^response\.(output|content_part|function_call|custom_tool_call|reasoning|refusal)/.test(type)) return;
      started = true;
      const at = typeof e.output_index === 'number' ? e.output_index : String(e.item_id ?? e.item?.id ?? '');
      // One message can hold several texts, each under its own content index.
      const textAt = (i: unknown): string => `text ${at} ${typeof i === 'number' ? i : 0}`;
      const whole = (key: string, n: number): void => { parts.set(key, Math.max(parts.get(key) ?? 0, n)); };
      const key = type.includes('arguments') ? `arguments ${at}` : type.includes('reasoning') ? `reasoning ${at}` : textAt(e.content_index);
      if (typeof e.delta === 'string') {
        parts.set(key, (parts.get(key) ?? 0) + e.delta.length);
      } else if (typeof e.arguments === 'string') {
        whole(`arguments ${at}`, e.arguments.length);
      } else if (type === 'response.output_text.done' && typeof e.text === 'string') {
        whole(key, e.text.length);
      } else if (type === 'response.output_item.done') {
        if (typeof e.item?.arguments === 'string') whole(`arguments ${at}`, e.item.arguments.length);
        if (e.item?.type === 'message' && Array.isArray(e.item.content)) {
          (e.item.content as Array<{ text?: unknown } | null>).forEach((c, i) => { if (typeof c?.text === 'string') whole(textAt(i), c.text.length); });
        }
      }
    },
    seen: () => ({ started, chars: [...parts.values()].reduce((n, c) => n + c, 0) }),
  };
}

/**
 * The `prompt_cache_key` sent with every Codex request.
 *
 * The backend caches prompt prefixes on its own (1,024 tokens and up, about
 * 30 minutes), but the key is what routes same-prefix requests to the machine
 * that holds the cache; OpenAI's own wording is that it "influences routing".
 * The Codex CLI sends one on every turn (its session id). dario sent none, so
 * a fleet re-sending the same 20KB system prompt every few minutes was routed
 * blind. Resolution order:
 *
 *   1. the client's own key, when the chat body carried one: it knows its
 *      conversation better than any derivation here;
 *   2. an Anthropic-shape `metadata.user_id`: Claude Code stamps one per
 *      session, so a session shares a key across its turns. Hashed, because
 *      the value embeds the client's Anthropic account and session ids and
 *      neither has any business reaching a second vendor in the clear;
 *   3. the request's own stable prefix: model, instructions and tool names.
 *      Every caller sending the same system prompt and tool set lands on the
 *      same key, which is exactly the grouping the cache wants.
 *
 * Pure. The key carries no content, only a truncated SHA-256 of it.
 */
export function codexPromptCacheKey(
  shape: CodexRequestShape,
  clientBody: Record<string, unknown>,
  upstreamBody: Record<string, unknown>,
): string {
  const own = upstreamBody.prompt_cache_key;
  if (typeof own === 'string' && own.length > 0) return own;
  const h = createHash('sha256');
  if (shape === 'anthropic') {
    const meta = clientBody.metadata as { user_id?: unknown } | undefined;
    if (meta && typeof meta.user_id === 'string' && meta.user_id.length > 0) {
      h.update('session\0').update(meta.user_id);
      return `dario-${h.digest('hex').slice(0, 32)}`;
    }
  }
  h.update('prefix\0').update(String(upstreamBody.model ?? '')).update('\0');
  h.update(typeof upstreamBody.instructions === 'string' ? upstreamBody.instructions : '').update('\0');
  const tools = Array.isArray(upstreamBody.tools) ? (upstreamBody.tools as Array<{ name?: unknown }>) : [];
  for (const t of tools) h.update(typeof t?.name === 'string' ? t.name : '').update('\0');
  return `dario-${h.digest('hex').slice(0, 32)}`;
}

/**
 * Stateful per-request translator: Responses SSE in, chat/completions out.
 *
 * `chunk()` returns the chat.completion.chunk SSE line to write back (null when
 * the upstream event has no chat-shape equivalent — reasoning summaries,
 * progress events). It also accumulates, so `complete()` can hand back a single
 * non-streaming `chat.completion` body. dario always asks the Codex backend for
 * a stream and collapses it here when the client didn't want one; that keeps one
 * upstream code path instead of two.
 *
 * One translator per request — never module-global — for the same reason
 * createOpenAIStreamTranslator is per-call (#642-audit: interleaved streams
 * corrupting shared tool-call indices).
 */
export function createResponsesTranslator(model: string) {
  const created = Math.floor(Date.now() / 1000);
  let id = 'chatcmpl-dario';
  let text = '';
  let usage: ChatCompletionsUsage | null = null;
  let rawUsage: ResponsesUsage | null = null;
  const toolCalls = new Map<string, ToolCallAccumulator>();
  const answer = createAnswerCounter();
  let nextToolIndex = 0;
  let roleSent = false;
  let failed = false;
  // The response stopped at the output limit: 'length' to the client, never a
  // complete-looking 'stop' (the API leg keeps the client's limit).
  let cutAtLimit = false;
  const finishReason = (): string => (cutAtLimit ? 'length' : toolCalls.size > 0 ? 'tool_calls' : 'stop');

  const frame = (delta: Record<string, unknown>, finish: string | null): string =>
    `data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;

  /**
   * Prefix the role-only opening frame the first time we emit anything.
   *
   * The reference OpenAI stream always opens with
   * `delta: {"role":"assistant","content":""}` before any content, and SDK
   * accumulators (openai-node's ChatCompletionStream, and every harness built
   * on it — Cursor, Continue, Aider) use that frame to OPEN the assistant
   * message. Without it the assembled message has no role, which reads fine in
   * a terminal and then fails when the harness sends that history back.
   * Emitted at `response.created` in the normal case; the flag makes every
   * other branch safe too, so a stream that somehow starts with a text delta
   * still cannot put content on the wire before the role.
   */
  const opened = (rest: string): string => {
    if (roleSent) return rest;
    roleSent = true;
    return frame({ role: 'assistant', content: '' }, null) + rest;
  };

  /** Start a tool call: its accumulator, and the frame that opens it. */
  const openCall = (item: FunctionCallItem): { acc: ToolCallAccumulator; line: string } => {
    const key = item.id ?? item.call_id ?? `item_${nextToolIndex}`;
    const acc: ToolCallAccumulator = {
      index: nextToolIndex++,
      id: item.call_id ?? key,
      name: item.name ?? '',
      args: '',
    };
    toolCalls.set(key, acc);
    return {
      acc,
      line: frame(
        { tool_calls: [{ index: acc.index, id: acc.id, type: 'function', function: { name: acc.name, arguments: '' } }] },
        null,
      ),
    };
  };

  return {
    /** Feed one raw SSE line. Returns the line to forward, or null. */
    chunk(line: string): string | null {
      if (!line.startsWith('data: ')) return null;
      const raw = line.slice(6).trim();
      if (!raw || raw === '[DONE]') return null;
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return null;
      }
      const type = String(e.type ?? '');
      answer.push(e);

      if (type === 'response.created') {
        const r = e.response as { id?: string } | undefined;
        if (r?.id) id = `chatcmpl-${r.id.replace(/^resp_/, '')}`;
        return opened('');
      }

      if (type === 'response.output_text.delta') {
        const d = typeof e.delta === 'string' ? e.delta : '';
        if (!d) return null;
        text += d;
        return opened(frame({ content: d }, null));
      }

      if (type === 'response.output_item.added') {
        const item = e.item as FunctionCallItem | undefined;
        if (item?.type !== 'function_call') return null;
        return opened(openCall(item).line);
      }

      if (type === 'response.function_call_arguments.delta') {
        const key = String(e.item_id ?? '');
        const acc = toolCalls.get(key) ?? [...toolCalls.values()].at(-1);
        const d = typeof e.delta === 'string' ? e.delta : '';
        if (!acc || !d) return null;
        acc.args += d;
        return opened(frame({ tool_calls: [{ index: acc.index, function: { arguments: d } }] }, null));
      }

      // A call's arguments can be missing from the deltas and present only on its final events.
      // Read both, and send what the client has not had.
      if (type === 'response.function_call_arguments.done' || type === 'response.output_item.done') {
        const item = e.item as FunctionCallItem | undefined;
        if (type === 'response.output_item.done' && item?.type !== 'function_call') return null;
        const key = String(e.item_id ?? item?.id ?? item?.call_id ?? '');
        const known = toolCalls.get(key) ?? [...toolCalls.values()].find(c => c.id === item?.call_id);
        if (!known && !item) return null;
        const started = known ? null : openCall(item as FunctionCallItem);
        const acc = known ?? (started as { acc: ToolCallAccumulator }).acc;
        const whole = completedArguments(acc.args, type === 'response.output_item.done' ? item?.arguments : e.arguments);
        const rest = whole.slice(acc.args.length);
        acc.args = whole;
        const line = (started?.line ?? '') + (rest ? frame({ tool_calls: [{ index: acc.index, function: { arguments: rest } }] }, null) : '');
        return line ? opened(line) : null;
      }

      if (isTerminalResponsesEvent(type)) {
        if (type === 'response.failed' || isFailedResponse(e.response)) failed = true;
        const r = e.response as { usage?: ResponsesUsage; incomplete_details?: { reason?: unknown } | null } | undefined;
        if (r?.incomplete_details?.reason === 'max_output_tokens') cutAtLimit = true;
        const u = r?.usage;
        if (u) {
          rawUsage = u;
          usage = chatCompletionsUsage(u);
        }
        if (failed) {
          // A failed turn must NOT close like a finished one: a
          // `finish_reason:"stop"` frame is, to every OpenAI SDK, a successful
          // empty completion, so the failure disappears entirely. Emit the
          // error frame instead — openai-node's ChatCompletionStream and
          // openai-python both raise on a chunk carrying `error` — then
          // `[DONE]` so the parser terminates rather than waiting.
          return opened(
            `data: ${JSON.stringify({
              error: {
                message: failedResponseMessage(e.response),
                type: 'server_error',
                code: failedResponseCode(e.response),
              },
            })}\n\ndata: [DONE]\n\n`,
          );
        }
        return opened(`${frame({}, finishReason())}data: [DONE]\n\n`);
      }

      return null;
    },

    /** True when the upstream stream terminated as a FAILURE. */
    didFail(): boolean {
      return failed;
    },

    /** Token usage from the terminal event, or null if none arrived. Read by
     *  the proxy to record the request in analytics — before this, codex
     *  requests were invisible to /analytics and the request log entirely. */
    usage(): ChatCompletionsUsage | null {
      return usage;
    },

    /** The same terminal usage split for analytics (input net of cache). */
    tokens(): CodexTokenUsage | null {
      return splitResponsesUsage(rawUsage);
    },

    /** How much of an answer has been seen; see createAnswerCounter. */
    answerSeen: answer.seen,

    /** Everything seen so far, as one non-streaming chat.completion body. */
    complete(): Record<string, unknown> {
      const calls = [...toolCalls.values()].sort((a, b) => a.index - b.index);
      const message: Record<string, unknown> = { role: 'assistant', content: text || null };
      if (calls.length > 0) {
        message.tool_calls = calls.map(c => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: c.args },
        }));
      }
      return {
        id,
        object: 'chat.completion',
        created,
        model,
        choices: [{ index: 0, message, finish_reason: finishReason() }],
        usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      };
    },
  };
}

/**
 * Fields the ChatGPT Codex backend accepts on /responses.
 *
 * It is NOT the public Responses API: it rejects a whole class of sampling and
 * metadata parameters outright, one 400 at a time —
 *   400 {"detail":"Unsupported parameter: <name>"}
 * Probed directly against a live subscription (2026-08-30); rejected were
 * temperature, top_p, max_output_tokens, presence_penalty, frequency_penalty,
 * seed, metadata, top_logprobs, truncation and service_tier.
 *
 * This is an ALLOWLIST rather than a list of the ten known-bad names on
 * purpose. The backend is undocumented and clearly restrictive, so the failure
 * we must not have is "we started sending a new field and every request 400s".
 * Dropping an unknown field degrades one request; sending one breaks all of
 * them. Both request builders stay correct for an API-key Responses endpoint —
 * which does accept these — because the scrub happens HERE, at the transport
 * that knows which backend it is talking to.
 */
export const CODEX_SUPPORTED_FIELDS: readonly string[] = [
  'model', 'input', 'stream', 'store', 'instructions',
  'tools', 'tool_choice', 'parallel_tool_calls', 'reasoning',
  // `web_search_call.action.sources` (v6.4): accepted by the backend, probed
  // 2026-09-12 — the searched URLs the Anthropic result block lists.
  'include',
  // Sent by the Codex CLI on every request (codex-rs ResponsesApiRequest), so
  // accepted by construction; see codexPromptCacheKey.
  'prompt_cache_key',
  // `text.format`, the structured output setting: json_schema and json_object
  // both accepted and applied, probed 2026-12-15.
  'text',
];

/** Drop every field this backend does not accept. Pure; exported for tests. */
export function toCodexSupportedBody(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of CODEX_SUPPORTED_FIELDS) {
    if (body[k] !== undefined) out[k] = body[k];
  }
  return out;
}

/** What a request adds to the seat's headers: its conversation and its model. */
export interface CodexRequestHeaderInput {
  /** The `prompt_cache_key` the body goes out with; empty when none. */
  cacheKey?: string;
  /** The model the body names; empty when none. */
  model?: string;
}

/**
 * A header value for a key the request supplies. Printable ASCII without
 * spaces goes as it is (the Codex CLI's session ids are UUIDs); anything
 * else is sent as a stable digest, so a key with a space, a quote or a
 * non-ASCII character cannot break the request or smuggle a header.
 */
export function sessionHeaderValue(key: string): string {
  if (/^[\x21-\x7e]{1,256}$/.test(key)) return key;
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

/**
 * The headers of one request to the ChatGPT backend: the seat's identity and,
 * when the request is known, its conversation and model.
 *
 * The backend's prompt cache lives on individual machines and a request is
 * routed to one by its `session-id` header: the Codex CLI sends its session
 * id there on every turn (codex-rs: "ChatGPT derives cache affinity from the
 * Responses session-id header") with the same value as its `prompt_cache_key`
 * and a `thread-id`, and `x-codex-routing-hint: model=<model>`. Without the
 * header a conversation's turns scatter across machines and read a cached
 * prefix only when one happens to land where an earlier turn wrote it: with
 * turns a few seconds apart and every input a strict extension of the last,
 * a review loop through dario read its prefix on 8 of 23 turns, and what it
 * read was a snapshot several turns old. So the key goes out in the header
 * too, and the raw `/v1/responses` path sends it for the Codex CLI, whose
 * own headers dario does not forward.
 */
/**
 * The API base of a stand-in seat for an API-key backend (DARIO_CODEX_API_FALLBACK),
 * kept beside the object rather than in a field: a stored seat record, whatever
 * fields it carries, is always sent to the subscription backend.
 */
const apiKeySeatBases = new WeakMap<CodexAccountCredentials, string>();

/** Marks `creds` as a stand-in for the API-key backend at `apiBase`; returns it. */
export function markApiKeySeat(creds: CodexAccountCredentials, apiBase: string): CodexAccountCredentials {
  apiKeySeatBases.set(creds, apiBase);
  return creds;
}

/** The API base of a stand-in seat, undefined for a subscription seat. */
export function apiKeySeatBase(creds: CodexAccountCredentials): string | undefined {
  return apiKeySeatBases.get(creds);
}

/** Where a Responses request for this seat goes: the subscription backend, or an API-key backend's base. */
export function codexResponsesUrl(creds: CodexAccountCredentials): string {
  return `${(apiKeySeatBase(creds) ?? CODEX_BACKEND_BASE_URL).replace(/\/+$/, '')}/responses`;
}

export function buildCodexHeaders(creds: CodexAccountCredentials, request: CodexRequestHeaderInput = {}): Record<string, string> {
  // An API-key backend takes the bearer key alone: the ChatGPT account id,
  // originator, beta flag and session routing headers belong to the
  // subscription backend.
  if (apiKeySeatBase(creds) !== undefined) {
    return { 'Content-Type': 'application/json', 'Accept': 'text/event-stream', 'Authorization': `Bearer ${creds.accessToken}` };
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept': 'text/event-stream',
    'Authorization': `Bearer ${creds.accessToken}`,
    'originator': CODEX_ORIGINATOR,
    'OpenAI-Beta': 'responses=experimental',
  };
  const accountId = extractChatGPTAccountId(creds.idToken);
  if (accountId) headers['ChatGPT-Account-ID'] = accountId;
  if (request.cacheKey) {
    const id = sessionHeaderValue(request.cacheKey);
    headers['session-id'] = id;
    headers['thread-id'] = id;
  }
  if (request.model && /^[\x21-\x7e]{1,128}$/.test(request.model)) headers['x-codex-routing-hint'] = `model=${request.model}`;
  return headers;
}

/**
 * Serve a Responses-shape request (`POST /v1/responses`) from a stored Codex
 * account with NO translation: the ChatGPT backend speaks this shape natively,
 * so the body goes through as the client wrote it (only `stream` forced) and
 * the backend's SSE goes back byte for byte. This is what
 * keeps the newest Codex CLI features working on a ChatGPT plan through dario
 * — `additional_tools` input items, `custom` tools, `reasoning.context`,
 * `include` — none of which survive a round trip through the Messages shape.
 *
 * Streaming only: the backend always streams, and folding a Responses stream
 * into a buffered response object is not built yet. A non-streaming client
 * gets a 400 saying so.
 */
/**
 * Is this status the backend saying the CREDENTIAL is no good, rather than the
 * request or the quota? 401 and 403 both arrive that way from the Responses
 * API — a revoked session, a token rotated by another client, an account whose
 * plan changed underneath us.
 */
export function isCodexAuthFailure(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * One forced refresh after an auth failure, then the caller retries once.
 *
 * `getFreshCodexAccount` refreshes on the CLOCK, so a token dario believes in
 * is never re-fetched no matter how many times upstream rejects it. On
 * 2026-09-17 that took the fleet's only fallback seat down for six hours: the
 * stored token was valid until the next day, the backend answered 401 to every
 * request, and each one was handed to the client unchanged — no refresh, no
 * cool-down, no failover.
 *
 * Returns the fresh credentials when a retry is worth making, or null when it
 * is not: no refresh token to spend, the refresh failed (its own cool-down then
 * governs — the seat is reported unavailable and the chain moves on), or the
 * token came back byte-identical, in which case retrying only reproduces the
 * same 401.
 */
export async function refreshAfterCodexAuthFailure(
  creds: CodexAccountCredentials,
  verbose: boolean,
  protectRouteLogin = false,
): Promise<CodexAccountCredentials | null> {
  if (!creds.refreshToken) return null;
  try {
    const fresh = await (protectRouteLogin ? loadCodexRouteLogin(creds, true) : forceRefreshCodexAccount(creds));
    if (!fresh || fresh.accessToken === creds.accessToken) return null;
    if (protectRouteLogin) carryCodexCatalog(creds, fresh);
    if (verbose) console.log(`[dario] codex account ${creds.alias}: upstream rejected a stored token — refreshed, retrying once`);
    return fresh;
  } catch (err) {
    console.warn(`[dario] codex account ${creds.alias}: upstream rejected its token and the refresh failed `
      + `(${err instanceof Error ? err.message : String(err)}) — re-add the seat with \`dario add altman ${creds.alias}\``);
    return null;
  }
}

/**
 * A pause can land at any point before a request goes out, a retry after a refreshed sign-in
 * included. Asked at the one place each attempt is sent: a paused seat is sent nothing and is
 * answered as if it had declined, so the caller moves the request on or, for a follow-up that
 * cannot move, says why.
 */
async function pausedSeatAnswer(alias: string): Promise<Response | null> {
  if (!(await isCodexSeatPaused(alias))) return null;
  const message = `The ChatGPT seat ${alias} is paused. Resume it with \`dario codex resume ${alias}\`.`;
  return new Response(JSON.stringify({ error: { type: 'upstream_unavailable', message } }), {
    status: 503, headers: { 'content-type': 'application/json' },
  });
}

async function codexRouteAuthStop(
  expected: CodexAccountCredentials,
): Promise<{ status: number; message: string; headers?: Record<string, string> } | null> {
  const current = await loadCodexAccount(expected.alias);
  if (!current || !sameCodexLogin(expected, current)) {
    return { status: 503, message: 'The selected ChatGPT sign-in changed during authentication. Retry the request.' };
  }
  const remaining = codexCooldownRemainingMs(expected.alias);
  return remaining > 0 ? {
    status: 429,
    message: 'The selected ChatGPT seat is rate-limited.',
    headers: { 'retry-after': String(Math.max(1, Math.ceil(remaining / 1000))) },
  } : null;
}

function codexIssuerGuard(check: CodexIssuerCheck | undefined, refuse: (reason: string) => void) {
  if (!check) return undefined;
  return async (candidate: CodexAccountCredentials): Promise<boolean> => {
    const reason = await check(candidate);
    if (!reason) return false;
    refuse(reason);
    return true;
  };
}

async function forwardResponsesToCodexUntracked(
  res: ServerResponse,
  body: Record<string, unknown>,
  creds: CodexAccountCredentials,
  corsOrigin: string,
  securityHeaders: Record<string, string>,
  upstreamTimeoutMs: number,
  verbose: boolean,
  fetchImpl: typeof fetch = fetch,
  onDone?: (outcome: CodexForwardOutcome) => void,
  /** Mirrors forwardToCodex. A 429 or 5xx is the SEAT saying no, and the
   *  caller needs to know which seat and for how long — without it the pool
   *  cannot cool a limited seat on this path, so selection hands the same
   *  rate-limited account back on every following request. */
  onDecline?: (info: CodexDecline) => void,
  /** When true a decline returns false WITHOUT writing, so the caller can
   *  retry the request on a healthy peer. False keeps the old behaviour: the
   *  upstream error is written through as the backend sent it. */
  deferOnUnavailable = false,
  /** Queue wait and arrival stamp from the proxy: the response carries the timing headers (src/timing.ts) like a Claude-path response does. */
  timing?: { queueMs: number; arrivedAt: number },
  ownership?: {
    noteResponse: (id: string, creds: CodexAccountCredentials) => void;
    checkIssuer?: CodexIssuerCheck;
  },
  retryPeer?: CodexRetryPeer,
  protectRouteLogin = false,
): Promise<boolean> {
  const startedAt = Date.now();
  // Timing split (src/timing.ts): the first outbound fetch and the headers of
  // the attempt that was served. A refresh-and-retry keeps the first start —
  // the rejected attempt was the seat's time too.
  let fetchStartedAt = 0;
  let upstreamHeadersAt = 0;
  let sentWith: CodexForwardOutcome['sentWith'];
  // `who` is the login this attempt is sent with: a retry after a forced refresh may be another login (the
  // seat replaced meanwhile), and what its answer shows is that login's, not the first attempt's.
  const timedFetch = async (input: Parameters<typeof fetch>[0], init: RequestInit, who: CodexAccountCredentials): Promise<Response> => {
    const paused = await pausedSeatAnswer(who.alias);
    if (paused) return paused;
    if (!fetchStartedAt) fetchStartedAt = Date.now();
    sentWith = { expiresAt: who.expiresAt, grantedAt: who.grantedAt, at: Date.now() };
    // Taken as the request is sent, for the login that sends it: a reset or a removal that forgets the seat
    // meanwhile makes the answer's reading stale, and room it shows counts from this read's ticket.
    const grant = codexGrantKey(who);
    const roomKey = codexAccountKey(who);
    const usageGeneration = codexUsageGeneration(who.alias, grant, roomKey);
    const ticket = codexReadTicket();
    const r = await fetchImpl(input, init);
    upstreamHeadersAt = Date.now();
    // Every answer, 429s included, carries the seat's utilisation, recorded for the login that asked.
    try {
      const u = noteCodexUsageHeaders(who.alias, r.headers, upstreamHeadersAt, usageGeneration, grant, ticket, roomKey);
      if (u && roomKey) noteCodexRoom(roomKey, u, ticket, upstreamHeadersAt);
    } catch { /* best-effort */ }
    return r;
  };
  const ttfbMs = (): number => (fetchStartedAt && upstreamHeadersAt ? Math.max(0, upstreamHeadersAt - fetchStartedAt) : 0);
  const upstreamMsNow = (): number => (fetchStartedAt ? Math.max(0, Date.now() - fetchStartedAt) : 0);
  // The four x-dario-*-ms headers, merged into every response this leg writes
  // once the backend has answered. The governor never runs for codex: pacing 0.
  const splitHeaders = (): Record<string, string> => timingHeaders({
    queueMs: timing?.queueMs ?? 0, pacingMs: 0, arrivedAt: timing?.arrivedAt ?? startedAt,
    fetchStartedAt: fetchStartedAt || Date.now(), upstreamTtfbMs: ttfbMs(),
  });
  const model = String(body.model ?? '');
  let reported = false;
  let cache: CodexCacheTrace | undefined;
  let traced: CacheTraceInput | undefined;
  const report = (status: number, usage: CodexTokenUsage | null): void => {
    if (reported || !onDone) return;
    reported = true;
    try {
      onDone({ status, latencyMs: Date.now() - startedAt, upstreamTtfbMs: ttfbMs(), upstreamMs: upstreamMsNow(), inputTokens: usage?.input ?? 0, outputTokens: usage?.output ?? 0,
        cacheReadTokens: usage?.cacheRead ?? 0, cacheCreateTokens: usage?.cacheCreate ?? 0, reasoningTokens: usage?.reasoning ?? 0,
        stream: true, model, alias: creds.alias, cache, sentWith });
    } catch { /* never break a served request */ }
  };
  if (body.stream !== true) {
    res.writeHead(400, { 'Content-Type': 'application/json', ...securityHeaders });
    res.end(JSON.stringify({ error: { message: 'stream: true is required on /v1/responses for a ChatGPT-subscription model (the backend streams; buffering is not built)', type: 'invalid_request_error', param: 'stream', code: null } }));
    report(400, null);
    return true;
  }
  // Only `stream` is forced. `store` is the client's — sent, or omitted so
  // the backend applies its own default: a stateful client relies on that
  // default to make its next turn's previous_response_id resolvable, and
  // Codex CLI sends false itself.
  const upstreamBody = { ...body, stream: true };
  // The same trace as forwardToCodex, under the key the client sent (Codex CLI
  // sends its session id on every request); none when it sent no key.
  // Compared here, remembered only once the seat accepts the request.
  try {
    const key = typeof body.prompt_cache_key === 'string' ? body.prompt_cache_key : '';
    if (key) {
      // The Responses API also takes a bare string input: one item, so a
      // changed string diverges like a changed message would.
      const input = Array.isArray(body.input) ? (body.input as unknown[]) : typeof body.input === 'string' ? [body.input] : [];
      traced = { key, alias: creds.alias, prefix: prefixHash(body), items: input.map(itemHash), at: Date.now() };
      cache = { key: traceKey(key, false), ...cacheTrace.peek(traced) };
    }
  } catch { /* the trace is a reading, not a step of the request */ }
  const target = codexResponsesUrl(creds);
  const abort = new AbortController();
  let clientGone = false;
  let finished = false;
  const onClientClose = (): void => { if (!finished && !clientGone) { clientGone = true; if (!abort.signal.aborted) abort.abort(); } };
  res.on('close', onClientClose);
  // It may have left while a seat, a token or a model list was awaited: no 'close' is coming then.
  if (res.destroyed) onClientClose();
  // Caps the wait until headers, then the gap between chunks of the 2xx body.
  const timeout = upstreamDeadline(upstreamTimeoutMs, () => abort.abort());
  let usage: CodexTokenUsage | null = null;
  const answer = createAnswerCounter();
  const usageOrEstimate = (): CodexTokenUsage | null => usage ?? estimatedCodexUsage(sentChars(upstreamBody), answer.seen());
  try {
    if (verbose) console.log(`[dario] → codex backend (responses passthrough): ${target} (model: ${model})`);
    let activeCreds = creds;
    // The client's own key as the session: the Codex CLI's headers do not
    // pass through dario, so its cache affinity is rebuilt here from the key
    // it sends in the body.
    const requestHeaders: CodexRequestHeaderInput = { cacheKey: typeof body.prompt_cache_key === 'string' ? body.prompt_cache_key : '', model };
    const refuseOtherLogin = codexIssuerGuard(ownership?.checkIssuer, (reason) => {
      if (!clientGone) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': corsOrigin, ...securityHeaders });
        res.end(JSON.stringify(codexPreviousResponseError(reason)));
      }
      report(clientGone ? 499 : 400, null);
    });
    if (await refuseOtherLogin?.(activeCreds)) return true;
    let upstream = await timedFetch(target, { method: 'POST', headers: buildCodexHeaders(activeCreds, requestHeaders), body: JSON.stringify(upstreamBody), signal: abort.signal }, activeCreds);
    if (isCodexAuthFailure(upstream.status) && apiKeySeatBase(activeCreds) === undefined) {
      await upstream.text().catch(() => ''); // release the rejected response before retrying
      if (retryPeer) {
        finished = true;
        const status = retryPeer.onAuthUnavailable();
        report(status, null);
        return true;
      }
      if (await refuseOtherLogin?.(activeCreds)) return true;
      const blockedBefore = protectRouteLogin ? await codexRouteAuthStop(creds) : null;
      const fresh = blockedBefore ? null : await refreshAfterCodexAuthFailure(activeCreds, verbose, protectRouteLogin);
      const blocked = blockedBefore ?? (protectRouteLogin ? await codexRouteAuthStop(fresh ?? creds) : null);
      if (blocked) {
        finished = true;
        if (!clientGone) {
          res.writeHead(blocked.status, { 'Content-Type': 'application/json', ...securityHeaders, ...blocked.headers });
          res.end(JSON.stringify({ error: { type: blocked.status === 429 ? 'rate_limit_error' : 'upstream_unavailable', message: blocked.message } }));
        }
        report(clientGone ? 499 : blocked.status, null);
        return true;
      }
      if (fresh) {
        if (await refuseOtherLogin?.(fresh)) return true;
        activeCreds = fresh;
        upstream = await timedFetch(target, { method: 'POST', headers: buildCodexHeaders(activeCreds, requestHeaders), body: JSON.stringify(upstreamBody), signal: abort.signal }, activeCreds);
      }
    }
    if (!upstream.ok || !upstream.body) {
      const detail = await upstream.text().catch(() => '');
      if (verbose) console.error(`[dario] codex backend ${upstream.status}: ${detail.slice(0, 300)}`);
      // Same rule as the Messages path: a 429 or a 5xx is the seat declining,
      // and that is true whether or not anything is waiting to take over. An
      // auth failure that survived the forced refresh above joins them: the
      // seat cannot serve until someone re-adds it, so cool it and let the
      // chain move on instead of handing the client a 401 it cannot act on.
      const unavailable = upstream.status === 429 || upstream.status >= 500 || isCodexAuthFailure(upstream.status);
      if (unavailable && onDecline) {
        try {
          onDecline(codexDecline(upstream, creds.alias, (status) => report(status, null)));
        } catch { /* a reporting failure must never break a request */ }
      }
      if (deferOnUnavailable && unavailable) {
        if (verbose) console.log(`[dario] codex account ${creds.alias} unavailable (${upstream.status}) — deferring`);
        // Nothing written, so the caller is free to retry this same request
        // on a peer. Reporting nothing here matches forwardToCodex: a
        // declined attempt is not a served request.
        return false;
      }
      if (!clientGone) {
        res.writeHead(upstream.status, { 'Content-Type': 'application/json', ...securityHeaders, ...splitHeaders() });
        // The backend's own error body, already in the client's shape.
        res.end(detail || JSON.stringify({ error: { message: 'Upstream Codex backend error', type: 'server_error', code: null, param: null } }));
      }
      report(clientGone ? 499 : upstream.status, null);
      return true;
    }
    if (!clientGone && upstream.body) retryPeer?.onAccepted();
    rememberTrace(traced);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'Access-Control-Allow-Origin': corsOrigin, ...securityHeaders, ...splitHeaders() });
    timeout.streaming();
    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    const parser = createResponsesSSEParser();
    let terminal = false;
    const noteResponse = body.store === false ? undefined : ownership?.noteResponse;
    const observe = (events: ReturnType<typeof parser.push>): void => {
      for (const event of events) {
        answer.push(event);
        const isTerminal = isTerminalResponsesEvent(event.type);
        const id = event.response?.id;
        if ((isTerminal || event.type === 'response.created' || event.type === 'response.in_progress')
          && typeof id === 'string' && id.length > 0) noteResponse?.(id, activeCreds);
        if (!isTerminal) continue;
        terminal = true;
        usage = splitResponsesUsage(event.response?.usage) ?? usage;
      }
    };
    try {
      while (true) {
        const { done, value } = await reader.read();
        timeout.touch();
        if (done) {
          observe(parser.push(decoder.decode()));
          observe(parser.flush());
          break;
        }
        if (clientGone) break;
        observe(parser.push(decoder.decode(value, { stream: true })));
        res.write(value);
        if (terminal) break;
      }
    } finally {
      reader.releaseLock();
      if (terminal && !abort.signal.aborted) abort.abort();
    }
    finished = true;
    if (!clientGone) res.end();
    report(clientGone ? 499 : 200, usageOrEstimate());
    return true;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (verbose) console.error(`[dario] codex backend (${creds.alias}) responses passthrough error: ${detail}`);
    if (!clientGone) {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json', ...securityHeaders });
        res.end(JSON.stringify({ error: { message: 'Upstream Codex backend error', type: 'server_error', code: null, param: null } }));
      } else {
        try { res.end(); } catch { /* already closed */ }
      }
    }
    report(clientGone ? 499 : 502, usageOrEstimate());
    return true;
  } finally {
    timeout.clear();
    res.removeListener('close', onClientClose);
  }
}

/**
 * Serve a request from a stored Codex account, in either client wire shape.
 *
 * `shape` picks the two translation ends; everything between — headers, the
 * timeout, the upstream POST, the read loop, the error paths — is shared,
 * because only the translation differs between an OpenAI-shape and an
 * Anthropic-shape client:
 *
 *   openai     chat/completions ─┐                    ┌─ chat.completion(.chunk)
 *                                ├→ Responses (codex) ┤
 *   anthropic  messages ─────────┘                    └─ Anthropic SSE / Message
 *
 * dario always asks the backend for a stream and collapses it here when the
 * client didn't want one, so `stream: true` is forced on the way out for both
 * shapes. For the Anthropic shape the non-streaming body is rebuilt from the
 * `response` object carried by the terminal `response.completed` event.
 *
 * Returns TRUE when it answered the client. With `deferOnUnavailable` it may
 * instead return FALSE having written NOTHING — that is the subscription
 * saying "not right now" (429, a 5xx, or a transport failure that never got a
 * status at all) so the caller can fail over to another provider rather than
 * pass a rate limit or an outage through to the client. It only ever declines
 * before any byte is written, so a stream in flight is never abandoned
 * half-sent.
 *
 * `fetchImpl` is injectable so the translation and header construction are
 * testable without network (test/codex-backend.mjs), matching the pattern
 * test/codex-oauth.mjs already uses.
 */
async function forwardToCodexUntracked(
  req: IncomingMessage,
  res: ServerResponse,
  body: Buffer,
  creds: CodexAccountCredentials,
  corsOrigin: string,
  securityHeaders: Record<string, string>,
  upstreamTimeoutMs: number,
  verbose: boolean,
  shape: CodexRequestShape = 'openai',
  fetchImpl: typeof fetch = fetch,
  deferOnUnavailable = false,
  onDone?: (outcome: CodexForwardOutcome) => void,
  onDecline?: (info: CodexDecline) => void,
  /**
   * Effort named by a model-name suffix (dario#1260). Anthropic-shape only:
   * a chat/completions caller sets `reasoning_effort` itself and that already
   * translates. Undefined leaves the request exactly as it was.
   */
  effort?: ResponsesReasoningConfig['effort'],
  /**
   * Mid-stream continuation guard (v6.1, src/midstream.ts). When present,
   * every streamed frame goes through it and it owns the streaming exits: a
   * stream that dies with content on the wire is finished from the Claude
   * pool instead of ending truncated.
   */
  midstream?: MidstreamGuard | null,
  /** Queue wait and arrival stamp from the proxy: the response carries the timing headers (src/timing.ts) like a Claude-path response does. */
  timing?: { queueMs: number; arrivedAt: number },
  checkIssuer?: CodexIssuerCheck,
  retryPeer?: CodexRetryPeer,
  protectRouteLogin = false,
): Promise<boolean> {
  void req;
  const isAnthropic = shape === 'anthropic';
  // Reported exactly once, on every exit that answered the client. Without
  // this the proxy had no idea a codex request happened: no analytics row, no
  // log line, no per-account count.
  const startedAt = Date.now();
  // Timing split (src/timing.ts): the first outbound fetch and the headers of
  // the attempt that was served. A refresh-and-retry keeps the first start —
  // the rejected attempt was the seat's time too.
  let fetchStartedAt = 0;
  let upstreamHeadersAt = 0;
  let sentWith: CodexForwardOutcome['sentWith'];
  // `who` is the login this attempt is sent with: a retry after a forced refresh may be another login (the
  // seat replaced meanwhile), and what its answer shows is that login's, not the first attempt's.
  const timedFetch = async (input: Parameters<typeof fetch>[0], init: RequestInit, who: CodexAccountCredentials): Promise<Response> => {
    const paused = await pausedSeatAnswer(who.alias);
    if (paused) return paused;
    if (!fetchStartedAt) fetchStartedAt = Date.now();
    sentWith = { expiresAt: who.expiresAt, grantedAt: who.grantedAt, at: Date.now() };
    // Taken as the request is sent, for the login that sends it: a reset or a removal that forgets the seat
    // meanwhile makes the answer's reading stale, and room it shows counts from this read's ticket.
    const grant = codexGrantKey(who);
    const roomKey = codexAccountKey(who);
    const usageGeneration = codexUsageGeneration(who.alias, grant, roomKey);
    const ticket = codexReadTicket();
    const r = await fetchImpl(input, init);
    upstreamHeadersAt = Date.now();
    // Every answer, 429s included, carries the seat's utilisation, recorded for the login that asked.
    try {
      const u = noteCodexUsageHeaders(who.alias, r.headers, upstreamHeadersAt, usageGeneration, grant, ticket, roomKey);
      if (u && roomKey) noteCodexRoom(roomKey, u, ticket, upstreamHeadersAt);
    } catch { /* best-effort */ }
    return r;
  };
  const ttfbMs = (): number => (fetchStartedAt && upstreamHeadersAt ? Math.max(0, upstreamHeadersAt - fetchStartedAt) : 0);
  const upstreamMsNow = (): number => (fetchStartedAt ? Math.max(0, Date.now() - fetchStartedAt) : 0);
  // The four x-dario-*-ms headers, merged into every response this leg writes
  // once the backend has answered. The governor never runs for codex: pacing 0.
  const splitHeaders = (): Record<string, string> => timingHeaders({
    queueMs: timing?.queueMs ?? 0, pacingMs: 0, arrivedAt: timing?.arrivedAt ?? startedAt,
    fetchStartedAt: fetchStartedAt || Date.now(), upstreamTtfbMs: ttfbMs(),
  });
  let reported = false;
  let cache: CodexCacheTrace | undefined;
  let traced: CacheTraceInput | undefined;
  const report = (status: number, usage: CodexTokenUsage | null, stream: boolean, model: string): void => {
    if (reported || !onDone) return;
    reported = true;
    try {
      onDone({
        status, latencyMs: Date.now() - startedAt, upstreamTtfbMs: ttfbMs(), upstreamMs: upstreamMsNow(),
        inputTokens: usage?.input ?? 0, outputTokens: usage?.output ?? 0,
        cacheReadTokens: usage?.cacheRead ?? 0, cacheCreateTokens: usage?.cacheCreate ?? 0,
        reasoningTokens: usage?.reasoning ?? 0,
        stream, model, alias: creds.alias, cache, sentWith,
      });
    }
    catch { /* a reporting failure must never break a served request */ }
  };
  // An Anthropic-shape error body is {type,error{type,message}}; an OpenAI one
  // is {error}. A client SDK reads its own shape, so errors follow the request.
  const errBody = (message: string, extra: Record<string, unknown> = {}): string =>
    JSON.stringify(
      isAnthropic
        ? { type: 'error', error: { type: 'api_error', message }, ...extra }
        : { error: message, ...extra },
    );

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(body.toString()) as Record<string, unknown>;
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json', ...securityHeaders });
    res.end(errBody(`Codex backend requires a JSON ${isAnthropic ? 'messages' : 'chat/completions'} body`));
    report(400, null, false, '');
    return true;
  }

  if (!isAnthropic) logUnsupportedChatFields(parsed, verbose);

  const clientWantsStream = parsed.stream === true;
  const model = String(parsed.model ?? '');
  // stream is forced: the backend is always streamed and collapsed here.
  const upstreamBody = isAnthropic
    ? { ...anthropicToResponsesRequest(parsed as unknown as AnthropicRequest, model, effort ? { effort } : {}), stream: true }
    : chatCompletionsToResponses(parsed);
  const ownCacheKey = (upstreamBody as Record<string, unknown>).prompt_cache_key;
  const scrubbed = toCodexSupportedBody({
    ...(upstreamBody as Record<string, unknown>),
    prompt_cache_key: codexPromptCacheKey(shape, parsed, upstreamBody as Record<string, unknown>),
  });
  // The public Responses API takes the output limit the subscription backend
  // rejects; on a per-token key it is what keeps the bill to what the client asked for.
  // It is never above the client's own explicit limit: the translator's reasoning
  // headroom (max_tokens + up to 50000 at high effort) is not sent to a paid key.
  const outputLimit = (upstreamBody as Record<string, unknown>).max_output_tokens;
  if (apiKeySeatBase(creds) !== undefined && outputLimit !== undefined) {
    const clientLimit = isAnthropic ? parsed.max_tokens : (parsed.max_completion_tokens ?? parsed.max_tokens);
    scrubbed.max_output_tokens = typeof outputLimit === 'number' && typeof clientLimit === 'number' && clientLimit > 0
      ? Math.min(outputLimit, clientLimit)
      : outputLimit;
  }
  // GPT-6.2 and later place top-level `instructions` after the input, beyond the
  // cache breakpoints, so a per-token key bills them as uncached input on every
  // turn (OpenAI's prompt caching guide). Sent as the first input item they are
  // part of the cached prefix. The subscription backend gets the body unchanged.
  // The cache trace still compares the system prompt itself, not where it went.
  const promptInstructions = scrubbed.instructions;
  if (apiKeySeatBase(creds) !== undefined && typeof scrubbed.instructions === 'string' && Array.isArray(scrubbed.input)) {
    scrubbed.input = [{ type: 'message', role: 'developer', content: scrubbed.instructions }, ...scrubbed.input];
    delete scrubbed.instructions;
  }
  // What this request shares with the previous one on its key, for the
  // analytics row and the log line (src/cache-trace.ts). Hashes only, and a
  // failure here never costs the request. Compared here, remembered only once
  // the seat accepts the request.
  try {
    const key = String(scrubbed.prompt_cache_key ?? '');
    if (key) {
      const input = Array.isArray(scrubbed.input) ? (scrubbed.input as unknown[]) : [];
      // Kept as is only when dario derived it; a client's own key is digested
      // whatever it looks like.
      const derived = !(typeof ownCacheKey === 'string' && ownCacheKey.length > 0);
      traced = { key, alias: creds.alias, prefix: prefixHash({ ...scrubbed, instructions: promptInstructions }), items: input.map(itemHash), at: Date.now() };
      cache = { key: traceKey(key, derived), ...cacheTrace.peek(traced) };
    }
  } catch { /* the trace is a reading, not a step of the request */ }
  const target = codexResponsesUrl(creds);

  const abort = new AbortController();
  // Once the client is gone there is nobody left to write to, but the upstream
  // Responses stream keeps generating — and the ChatGPT subscription keeps
  // paying for output nobody will read. Aborting the fetch is what stops the
  // meter; `clientGone` stops us writing to a socket we no longer have.
  // `finished` tells our own teardown apart from a client that walked away,
  // the same distinction proxy.ts makes with res.writableEnded.
  let finished = false;
  let clientGone = false;
  const onClientClose = (): void => {
    if (finished || clientGone) return;
    clientGone = true;
    if (verbose) console.log(`[dario] codex client disconnected (${creds.alias}) — aborting upstream`);
    if (!abort.signal.aborted) abort.abort();
  };
  res.on('close', onClientClose);
  // It may have left while a seat, a token or a model list was awaited: no 'close' is coming then.
  if (res.destroyed) onClientClose();
  // Every streamed write goes through here: after a disconnect the socket is
  // gone and writing to it is wasted at best, an EPIPE at worst.
  const write = (chunk: string): void => {
    if (clientGone) return;
    if (midstream) midstream.write(chunk); else res.write(chunk);
  };
  // The streaming exits: the guard decides whether the stream is complete,
  // continuable, or simply over.
  const endStream = async (): Promise<void> => {
    if (midstream) await midstream.finish(); else res.end();
  };
  // Usage seen so far, so a stream the client abandoned still reports what the
  // subscription already spent. Populated once the translators exist.
  let usageSoFar: () => CodexTokenUsage | null = () => null;
  // Caps the wait until headers, then the gap between chunks of the 2xx body:
  // the backend always streams, so a long answer is never cut mid-way.
  const timeout = upstreamDeadline(upstreamTimeoutMs, () => abort.abort());

  try {
    if (verbose) console.log(`[dario] → codex backend: ${target} (model: ${model})`);
    let activeCreds = creds;
    // The key the body goes out with, derived or the client's own, is the
    // session the backend routes the conversation by.
    const requestHeaders: CodexRequestHeaderInput = { cacheKey: String(scrubbed.prompt_cache_key ?? ''), model: String(scrubbed.model ?? model) };
    const refuseOtherLogin = codexIssuerGuard(checkIssuer, (reason) => {
      if (!clientGone) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': corsOrigin, ...securityHeaders });
        const error = codexPreviousResponseError(reason);
        res.end(JSON.stringify(isAnthropic ? { type: 'error', ...error } : error));
      }
      report(clientGone ? 499 : 400, null, clientWantsStream, model);
    });
    if (await refuseOtherLogin?.(activeCreds)) return true;
    let upstream = await timedFetch(target, {
      method: 'POST',
      headers: buildCodexHeaders(activeCreds, requestHeaders),
      body: JSON.stringify(scrubbed),
      signal: abort.signal,
    }, activeCreds);
    // An auth failure on a token the clock still trusts: refresh it once and
    // ask again, before any of the decline/report machinery below runs.
    if (isCodexAuthFailure(upstream.status) && apiKeySeatBase(activeCreds) === undefined) {
      await upstream.text().catch(() => ''); // release the rejected response before retrying
      if (retryPeer) {
        finished = true;
        const status = retryPeer.onAuthUnavailable();
        report(status, null, clientWantsStream, model);
        return true;
      }
      if (await refuseOtherLogin?.(activeCreds)) return true;
      const blockedBefore = protectRouteLogin ? await codexRouteAuthStop(creds) : null;
      const fresh = blockedBefore ? null : await refreshAfterCodexAuthFailure(activeCreds, verbose, protectRouteLogin);
      const blocked = blockedBefore ?? (protectRouteLogin ? await codexRouteAuthStop(fresh ?? creds) : null);
      if (blocked) {
        finished = true;
        if (!clientGone) {
          res.writeHead(blocked.status, { 'Content-Type': 'application/json', ...securityHeaders, ...blocked.headers });
          res.end(errBody(blocked.message));
        }
        report(clientGone ? 499 : blocked.status, null, clientWantsStream, model);
        return true;
      }
      if (fresh) {
        if (await refuseOtherLogin?.(fresh)) return true;
        activeCreds = fresh;
        upstream = await timedFetch(target, {
          method: 'POST',
          headers: buildCodexHeaders(activeCreds, requestHeaders),
          body: JSON.stringify(scrubbed),
          signal: abort.signal,
        }, activeCreds);
      }
    }

    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => '');
      if (verbose) console.error(`[dario] codex backend ${upstream.status}: ${detail.slice(0, 300)}`);
      // The client can hang up while this buffered error body is being read:
      // an already-arrived response resolves regardless of the abort, so the
      // signal never rejects here. With nobody left to serve, a decline would
      // hand the chain a request whose only remaining effect is billing the
      // next provider for output no one reads.
      if (clientGone) {
        report(499, usageSoFar(), clientWantsStream, model);
        return true;
      }
      // "Not right now" — a rate limit or an upstream fault — is the caller's
      // cue to fail over, not something to hand the client. A 4xx that is our
      // own fault (a bad body, an unsupported parameter) is NOT: failing over
      // would just reproduce it somewhere else and hide the real error.
      // An auth failure that survived the forced refresh above counts as the
      // seat declining, not as the client's error: nothing the caller sends
      // will fix a revoked token, and a 401 relayed to Claude Code reads as an
      // outage (2026-09-17, six hours of it). Cooling it also stops selection
      // from handing the same dead seat the next request.
      const unavailable = upstream.status === 429 || upstream.status >= 500 || isCodexAuthFailure(upstream.status);
      // The seat said no, and that is true whether or not a fallback exists
      // to defer to. Recording it outside the defer branch is what lets the
      // POOL rotate on a deployment with no --pool-fallback configured: with
      // the notice inside the branch, a 429 went straight to the client and
      // the seat was never cooled, so selection returned the same limited
      // account forever (found writing the proxy-level test for #1288).
      if (unavailable && onDecline) {
        try {
          onDecline(codexDecline(upstream, creds.alias, (status) => report(status, null, clientWantsStream, model)));
        } catch { /* a reporting failure must never break a request */ }
      }
      if (deferOnUnavailable && unavailable) {
        console.log(`[dario] codex account ${creds.alias} unavailable (${upstream.status}) — deferring to the next provider`);
        // A decline is the only exit that tells the caller nothing was served,
        // and until now it carried no WHY: a 429 and a 503 were the same false.
        // The chain needs the status (to cool a rate limit but not an outage)
        // and the upstream's own `retry-after` (to cool it for the right long).
        // (the decline was already recorded above, for both exits)
        return false;
      }
      res.writeHead(upstream.status, { 'Content-Type': 'application/json', ...securityHeaders, ...splitHeaders() });
      res.end(errBody('Upstream Codex backend error', { status: upstream.status, account: creds.alias }));
      report(upstream.status, null, clientWantsStream, model);
      return true;
    }
    if (!clientGone && upstream.body) retryPeer?.onAccepted();
    rememberTrace(traced);

    // OpenAI shape: one stateful line-in/line-out translator (unchanged).
    // Anthropic shape: parse the typed Responses event stream, then map events
    // to Anthropic SSE, keeping the terminal `response` for the collapse.
    const translator = isAnthropic ? null : createResponsesTranslator(model);
    const sseParser = isAnthropic ? createResponsesSSEParser() : null;
    const antTranslator = isAnthropic ? responsesStreamToAnthropicSSE({ requestModel: model }) : null;
    // The non-streaming body is FOLDED FROM THE STREAM, not read off the
    // terminal event: this backend sends response.completed with output: [],
    // so the content exists only in the deltas (dario#1143).
    const antAssembler = isAnthropic ? createAnthropicMessageAssembler() : null;
    let terminalResponse: ResponsesResponse | null = null;
    let anthropicFailed = false;
    // Reported on the abandoned-client exit as well as the normal one, so a
    // stream the client walked away from still shows what it already spent.
    const answer = createAnswerCounter();
    const deliveredUsage = isAnthropic
      ? () => splitResponsesUsage((terminalResponse as ResponsesResponse | null)?.usage)
      : () => translator!.tokens();
    usageSoFar = () => deliveredUsage()
      ?? estimatedCodexUsage(sentChars(scrubbed), isAnthropic ? answer.seen() : translator!.answerSeen());

    const emitAnthropic = (events: ResponsesStreamEvent[]): void => {
      for (const ev of events) {
        answer.push(ev);
        const t = (ev as { type?: string }).type ?? '';
        if (isTerminalResponsesEvent(t)) {
          const r = (ev as { response?: ResponsesResponse }).response;
          if (r) terminalResponse = r;
          if (t === 'response.failed') anthropicFailed = true;
          // Flag it BEFORE the translator closes the turn: on this shape a
          // failed turn still ends in message_delta + message_stop, which the
          // guard must withhold to see the stream as unfinished.
          if (midstream && (anthropicFailed || isFailedResponse(r))) midstream.markUpstreamFailed();
        }
        const produced = antTranslator!.push(ev);
        if (!clientWantsStream) antAssembler!.push(produced);
        for (const out of produced) {
          if (clientWantsStream) write(formatResponsesAnthropicSSE(out));
        }
      }
    };

    if (clientWantsStream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': corsOrigin,
        ...securityHeaders,
        ...splitHeaders(),
      });
    }

    let buffered = '';
    if (upstream.body) {
      timeout.streaming();
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          timeout.touch();
          if (done) break;
          // The abort above normally makes this read reject; a stream that
          // ignores its signal must not keep us looping for a client that left.
          if (clientGone) break;
          const decoded = decoder.decode(value, { stream: true });
          if (isAnthropic) {
            // The parser owns its own partial-frame buffering.
            emitAnthropic(sseParser!.push(decoded));
            continue;
          }
          buffered += decoded;
          // SSE frames are newline-delimited; keep the trailing partial line.
          const lines = buffered.split('\n');
          buffered = lines.pop() ?? '';
          for (const line of lines) {
            if (midstream && isFailedResponsesLine(line)) midstream.markUpstreamFailed();
            const out = translator!.chunk(line);
            if (out && clientWantsStream) write(out);
          }
        }
      } finally {
        reader.releaseLock();
      }
      if (isAnthropic) {
        emitAnthropic(sseParser!.flush());
      } else if (buffered.length > 0) {
        const out = translator!.chunk(buffered);
        if (out && clientWantsStream) write(out);
      }
    }

    // The client left mid-stream: upstream is aborted, the socket is gone and
    // there is nothing left to collapse or send. 499 is nginx's "client closed
    // request" — the request happened and cost tokens, so it is reported, but
    // it is neither an upstream failure nor a decline.
    if (clientGone) {
      report(499, usageSoFar(), clientWantsStream, model);
      return true;
    }

    // A stream that ended in failure must not collapse into a 200 with empty
    // content: to a non-streaming client that is indistinguishable from a model
    // that chose to say nothing. Streaming clients already saw the terminal
    // event, so only the collapse needs this.
    const upstreamFailed = isAnthropic
      ? (anthropicFailed || isFailedResponse(terminalResponse))
      : translator!.didFail();

    if (!clientWantsStream && upstreamFailed) {
      const detail = failedResponseMessage(terminalResponse);
      if (verbose) console.error(`[dario] codex backend (${creds.alias}) response failed: ${detail}`);
      res.writeHead(502, { 'Content-Type': 'application/json', ...securityHeaders });
      finished = true;
      res.end(errBody(`Codex backend response failed: ${detail}`, { account: creds.alias }));
      report(502, usageSoFar(), clientWantsStream, model);
      return true;
    }

    if (isAnthropic) {
      if (clientWantsStream) {
        for (const out of antTranslator!.end()) write(formatResponsesAnthropicSSE(out));
        finished = true;
        await endStream();
      } else {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': corsOrigin,
          ...securityHeaders,
          ...splitHeaders(),
        });
        antAssembler!.push(antTranslator!.end());
        finished = true;
        res.end(JSON.stringify(antAssembler!.message(model)));
      }
    } else if (clientWantsStream) {
      finished = true;
      await endStream();
    } else {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': corsOrigin,
        ...securityHeaders,
        ...splitHeaders(),
      });
      finished = true;
      res.end(JSON.stringify(translator!.complete()));
    }
    // Token usage rides the terminal Responses event on either shape. A stream
    // that failed upstream still ended as 200 on the wire (the client saw the
    // failure event); analytics must count it as the 502 it was.
    report(upstreamFailed ? 502 : 200, usageSoFar(), clientWantsStream, model);
    return true;
  } catch (err) {
    // Detail stays server-side (CodeQL js/stack-trace-exposure), same as
    // forwardToOpenAI.
    const detail = err instanceof Error ? err.message : String(err);
    if (verbose) console.error(`[dario] codex backend (${creds.alias}) error: ${detail}`);
    // A client that hung up aborted this fetch itself. That is not the
    // subscription declining — failing over would re-bill a request nobody is
    // reading — and there is no socket left to write a 502 to. This has to be
    // checked BEFORE the decline branch: an abort that fires before the first
    // byte still leaves headersSent false, which would otherwise look exactly
    // like an unreachable backend and trigger a pointless failover.
    if (clientGone) {
      report(499, usageSoFar(), clientWantsStream, model);
      return true;
    }
    // A transport failure before any byte was written is the same "not right
    // now" as a 429: DNS, a refused connection, a reset socket or our own
    // upstream timeout all mean this subscription did not answer, and none of
    // them is the client's bad request. Deferring here is what makes failover
    // cover the outage case rather than only the rate-limit case — without it
    // a ChatGPT backend that is merely unreachable is terminal for the request
    // even with an idle Claude pool beside it. The headersSent guard keeps the
    // contract intact: once a stream is in flight it is far too late to hand
    // the request to anyone else.
    if (deferOnUnavailable && !res.headersSent) {
      console.log(`[dario] codex account ${creds.alias} unreachable (${detail}) — deferring to the next provider`);
      // status 0: no HTTP status ever arrived. Reported so the caller can tell
      // an outage from a rate limit — an unreachable backend is not quota.
      try { onDecline?.({ status: 0, retryAfterMs: null, alias: creds.alias }); }
      catch { /* as above */ }
      // A client that did not ask for a stream has been sent nothing yet, but the seat may have
      // written part of an answer. The next provider reports its own share, never this one's.
      const spent = usageSoFar();
      if (spent) report(502, spent, clientWantsStream, model);
      return false;
    }
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json', ...securityHeaders });
      finished = true;
      res.end(errBody('Upstream Codex backend error', { account: creds.alias }));
    } else {
      // Headers are out and the socket reset under a live stream — the case
      // the guard exists for. Without one this is the truncated stream it
      // always was.
      finished = true;
      try { await endStream(); } catch { /* already closed */ }
    }
    report(502, usageSoFar(), clientWantsStream, model);
    return true;
  } finally {
    timeout.clear();
    res.removeListener('close', onClientClose);
  }
}

/** Count a forward against its seat for as long as it runs, so placement can read how busy the seat is. */
async function withCodexSeatInFlight<T>(alias: string, run: () => Promise<T>): Promise<T> {
  codexInFlightStart(alias);
  try {
    return await run();
  } finally {
    codexInFlightEnd(alias);
  }
}

export async function forwardResponsesToCodex(
  ...args: Parameters<typeof forwardResponsesToCodexUntracked>
): Promise<boolean> {
  return withCodexSeatInFlight(args[2].alias, () => forwardResponsesToCodexUntracked(...args));
}

export async function forwardToCodex(
  ...args: Parameters<typeof forwardToCodexUntracked>
): Promise<boolean> {
  return withCodexSeatInFlight(args[3].alias, () => forwardToCodexUntracked(...args));
}
