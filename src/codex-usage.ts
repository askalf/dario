/**
 * ChatGPT-seat utilisation, the Codex twin of the Claude pool's unified
 * rate-limit readings. Every Responses answer carries
 * `x-codex-{primary,secondary}-{used-percent,window-minutes,reset-at}` (reset
 * in unix seconds; the family codex-rs/codex-api/src/rate_limits.rs parses),
 * and `/backend-api/wham/usage` answers the same without a model call.
 * Window shapes vary by plan (prolite: one weekly window), so nothing assumes
 * which slot is which. Pure and memory-only, so codex-accounts and
 * codex-backend can both import it without a cycle.
 */

import type { PoolHeadroomFloors } from './pool.js';
import { clampTimerMs } from './timer-ms.js';

export interface CodexUsageWindow {
  /** As reported, 0–100. */
  usedPercent: number;
  /** Window length, when the backend states it. */
  windowMinutes: number | null;
  /** When the window rolls over, epoch ms. */
  resetAt: number | null;
}

export interface CodexUsage {
  primary: CodexUsageWindow | null;
  secondary: CodexUsageWindow | null;
  /** The backend's own "you are at the limit" flag: a reached-type header, or `limit_reached` on the usage endpoint. */
  limitReached: string | null;
  observedAt: number;
  source: 'headers' | 'usage-endpoint';
}

/** Anything with a `get(name)` — a fetch `Headers`, or a stub in tests. */
export interface HeaderReader {
  get(name: string): string | null;
}

function finite(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  return Number.isFinite(n) ? n : null;
}

/** The largest time a Date holds, in ms either side of the epoch. */
const MAX_DATE_MS = 8.64e15;
/** Unix seconds → epoch ms. A value already in ms (> ~2286 in seconds) passes through; one no Date can hold is none. */
function toMs(raw: unknown): number | null {
  const n = finite(raw);
  if (n === null) return null;
  const ms = n > 1e12 ? n : n * 1000;
  return Math.abs(ms) <= MAX_DATE_MS ? ms : null;
}

/** A field of the usage endpoint's JSON: absent (null), a JSON number, or not a number at all (INVALID). */
const INVALID = Symbol('invalid');
function jsonNumber(raw: unknown): number | null | typeof INVALID {
  if (raw === null || raw === undefined) return null;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : INVALID;
}

function headerWindow(h: HeaderReader, prefix: string): CodexUsageWindow | null {
  const used = finite(h.get(`${prefix}-used-percent`));
  if (used === null) return null;
  // A percentage outside 0-100 is no window: it can neither authorize a reset nor show room.
  if (used < 0 || used > 100) return null;
  const windowMinutes = finite(h.get(`${prefix}-window-minutes`));
  // A one-window plan sends the unused slot zeroed with an empty reset: no window, not 0%.
  if (windowMinutes !== null && windowMinutes <= 0) return null;
  return { usedPercent: used, windowMinutes, resetAt: toMs(h.get(`${prefix}-reset-at`)) };
}

/**
 * Read the default (`codex`) rate-limit header family off a backend response.
 * Null when the response carries no usage at all (an error body from a proxy
 * in front, a stub), so a header-less response never erases a real reading.
 */
export function parseCodexUsageHeaders(h: HeaderReader, now: number = Date.now()): CodexUsage | null {
  const primary = headerWindow(h, 'x-codex-primary');
  const secondary = headerWindow(h, 'x-codex-secondary');
  const reached = h.get('x-codex-rate-limit-reached-type');
  const limitReached = reached && reached.trim() ? reached.trim() : null;
  // The limit flag alone is a reading, as the usage endpoint's is: the seat is at its limit. Neither a
  // window nor the flag is no reading, and changes nothing.
  if (!primary && !secondary && !limitReached) return null;
  return { primary, secondary, limitReached, observedAt: now, source: 'headers' };
}

interface UsageEndpointWindow {
  used_percent?: unknown;
  limit_window_seconds?: unknown;
  reset_at?: unknown;
  reset_after_seconds?: unknown;
}

/**
 * One window of the usage endpoint's JSON. Its fields are JSON numbers or absent: a field of another
 * type ([100], "100", an object), or a time no Date can hold, makes the window INVALID, and the
 * reading with it, so it can neither authorize a reset nor break the answer that shows it.
 */
function endpointWindow(w: UsageEndpointWindow | null | undefined, now: number): CodexUsageWindow | null | typeof INVALID {
  if (w === null || w === undefined) return null;
  if (typeof w !== 'object' || Array.isArray(w)) return INVALID;
  const used = jsonNumber(w.used_percent);
  const secs = jsonNumber(w.limit_window_seconds);
  const at = jsonNumber(w.reset_at);
  const after = jsonNumber(w.reset_after_seconds);
  if (used === INVALID || secs === INVALID || at === INVALID || after === INVALID) return INVALID;
  // A percentage outside 0-100 makes the window, and the reading, invalid.
  if (used !== null && (used < 0 || used > 100)) return INVALID;
  // Every time the window carries is checked, whether it is used or not: one no Date can hold makes the
  // window, and the reading, invalid.
  const atMs = at === null ? null : toMs(at);
  if (at !== null && atMs === null) return INVALID;
  const afterMs = after === null ? null : now + after * 1000;
  if (afterMs !== null && Math.abs(afterMs) > MAX_DATE_MS) return INVALID;
  if (used === null) return null;
  const resetAt: number | null = atMs ?? afterMs;
  return { usedPercent: used, windowMinutes: secs === null ? null : Math.round(secs / 60), resetAt };
}

/** Read a `GET /backend-api/wham/usage` body. Null when it carries neither a window nor the limit flag. */
export function parseCodexUsageEndpoint(body: unknown, now: number = Date.now()): CodexUsage | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as { rate_limit?: { primary_window?: UsageEndpointWindow | null; secondary_window?: UsageEndpointWindow | null; limit_reached?: unknown }; rate_limit_reached_type?: unknown };
  const rl = b.rate_limit;
  if (!rl || typeof rl !== 'object') return null;
  if (Array.isArray(rl)) return null;
  const primary = endpointWindow(rl.primary_window, now);
  const secondary = endpointWindow(rl.secondary_window, now);
  if (primary === INVALID || secondary === INVALID) return null;
  if (rl.limit_reached !== undefined && rl.limit_reached !== null && typeof rl.limit_reached !== 'boolean') return null;
  // A blank type names no limit (as in the header parser): it never overrides an explicit limit_reached false.
  const type = typeof b.rate_limit_reached_type === 'string' && b.rate_limit_reached_type.trim() ? b.rate_limit_reached_type.trim() : null;
  const limitReached = type ?? (rl.limit_reached === true ? 'limit_reached' : null);
  // A reading needs a window or the backend's own flag, true or false; anything else is no reading.
  if (!primary && !secondary && type === null && typeof rl.limit_reached !== 'boolean') return null;
  return { primary, secondary, limitReached, observedAt: now, source: 'usage-endpoint' };
}

/** How often /wham/usage is re-read for a seat: an idle one for its windows, a serving one for its reset counts, which answers never carry. */
export const DEFAULT_CODEX_USAGE_POLL_MS = 30 * 60 * 1000;

/**
 * `DARIO_CODEX_USAGE_POLL_MS`: unset/garbage → default, `0` → off, anything
 * else floored at one minute and capped at the longest interval a timer can
 * hold (timer-ms.ts), since a larger one fires every millisecond.
 */
export function resolveCodexUsagePollMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_CODEX_USAGE_POLL_MS;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n < 0) return DEFAULT_CODEX_USAGE_POLL_MS;
  if (n === 0) return 0;
  return clampTimerMs(Math.max(60_000, Math.round(n)));
}

/**
 * Readings per seat, per login (codexGrantKey; '' for a reading recorded with no login named, as tests
 * do). A read made with a login since replaced under the alias is kept under that login, so it is never
 * read as the new login's windows (readingFor).
 */
const readings = new Map<string, Map<string, CodexUsage>>();
/**
 * A seat's reading. With `grant`, the reading recorded for that login (or one recorded with no login
 * named); with none, the newest reading of any login under the alias (the one recorded last, on a tie).
 */
function readingFor(alias: string, grant?: string | null): CodexUsage | null {
  const m = readings.get(alias);
  if (!m) return null;
  if (grant !== undefined && grant !== null) return m.get(grant) ?? m.get('') ?? null;
  let newest: CodexUsage | null = null;
  for (const u of m.values()) if (!newest || u.observedAt >= newest.observedAt) newest = u;
  return newest;
}
/**
 * A seat's read generation. forgetCodexUsage advances it; a read that started under an older generation
 * (a poll, a refresh, a reset's own read) is not recorded when it completes, so it cannot put back what
 * a reset or a removal made stale.
 */
const generations = new Map<string, number>();
/** A login's own generation under an alias (forgetCodexLogin advances it), by `${alias}\n${grant}`. */
const loginGenerations = new Map<string, number>();
/** A ChatGPT account's generation (forgetCodexAccount advances it), by codexAccountKey. */
const accountGenerations = new Map<string, number>();
/**
 * The generation a read takes as it starts. With `grant`, the alias's plus that login's; with `account`,
 * plus the account's too. All only grow, so the sum changes whenever any is advanced, and a read of a seat,
 * login or account forgotten meanwhile records nothing.
 */
export function codexUsageGeneration(alias: string, grant?: string | null, account?: string | null): number {
  return (generations.get(alias) ?? 0)
    + (grant ? loginGenerations.get(`${alias}\n${grant}`) ?? 0 : 0)
    + (account ? accountGenerations.get(account) ?? 0 : 0);
}
/** The account each cached reading or count belongs to, by `${alias}\n${grant}`, where the writer named one. */
const entryAccounts = new Map<string, string>();
/**
 * Forget everything cached for a ChatGPT account, under every alias and login, and fence the reads of it
 * that are out (their generation no longer matches): a reset used or unresolved on the account changes its
 * usage for every login of it. Another account's readings, a replacement's under the same alias included,
 * are left as they are.
 */
export function forgetCodexAccount(account: string): void {
  accountGenerations.set(account, (accountGenerations.get(account) ?? 0) + 1);
  for (const [entry, acct] of [...entryAccounts]) {
    if (acct !== account) continue;
    const cut = entry.indexOf('\n');
    const alias = entry.slice(0, cut), grant = entry.slice(cut + 1);
    readings.get(alias)?.delete(grant);
    resetCredits.get(alias)?.delete(grant);
    countTickets.delete(entry);
    readingTickets.delete(entry);
    entryAccounts.delete(entry);
  }
}

export interface CodexResetCredits {
  availableCount: number | null;
  applicableAvailableCount: number | null;
  observedAt: number;
  /**
   * The login the counts were read with (codexGrantKey): a seat removed and added again under the same
   * alias is another account, and the old account's counts are not its. Null when the reader named none.
   */
  grant?: string | null;
}

/** Reset counts per seat, per login (codexGrantKey; '' for none named), kept apart as readings are. */
const resetCredits = new Map<string, Map<string, CodexResetCredits>>();
/** The ticket of the last read whose counts were recorded, per `${alias}\n${grant}`, counts or none. */
const countTickets = new Map<string, number>();
/** The ticket of the last read whose windows were recorded, per `${alias}\n${grant}`. */
const readingTickets = new Map<string, number>();
/** Drop the read-order entries of an alias (every login under it), or of one login. */
function forgetOrder(alias: string, grant?: string): void {
  for (const m of [countTickets, readingTickets]) {
    if (grant !== undefined) { m.delete(`${alias}\n${grant}`); continue; }
    for (const k of [...m.keys()]) if (k.startsWith(`${alias}\n`)) m.delete(k);
  }
  for (const k of [...entryAccounts.keys()]) {
    if (grant !== undefined ? k === `${alias}\n${grant}` : k.startsWith(`${alias}\n`)) entryAccounts.delete(k);
  }
}

/** A reset count: a JSON number or a string of digits (the endpoint has sent both); absent is null. */
function countOf(raw: unknown): number | null | typeof INVALID {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : INVALID;
  if (typeof raw === 'string' && /^\s*\d+\s*$/.test(raw)) {
    const n = Number(raw.trim());
    return Number.isFinite(n) ? n : INVALID;
  }
  return INVALID;
}

/**
 * The reset counts of a /wham/usage answer: `ok` with the counts (null when the answer carries none),
 * or not ok when the field is there and is not counts (an array, an object or another type as a count).
 */
export function readCodexResetCredits(body: unknown, now: number = Date.now()): { ok: true; credits: CodexResetCredits | null } | { ok: false } {
  if (!body || typeof body !== 'object') return { ok: true, credits: null };
  const credits = (body as { rate_limit_reset_credits?: unknown }).rate_limit_reset_credits;
  if (credits === undefined || credits === null) return { ok: true, credits: null };
  if (typeof credits !== 'object' || Array.isArray(credits)) return { ok: false };
  const c = credits as { available_count?: unknown; applicable_available_count?: unknown };
  const availableCount = countOf(c.available_count);
  const applicableAvailableCount = countOf(c.applicable_available_count);
  if (availableCount === INVALID || applicableAvailableCount === INVALID) return { ok: false };
  if (availableCount === null && applicableAvailableCount === null) return { ok: true, credits: null };
  return { ok: true, credits: { availableCount, applicableAvailableCount, observedAt: now } };
}

export function parseCodexResetCredits(body: unknown, now: number = Date.now()): CodexResetCredits | null {
  const r = readCodexResetCredits(body, now);
  return r.ok ? r.credits : null;
}

/**
 * A /wham/usage answer as one reading: its windows and its counts, both valid, or null. A caller records
 * nothing from an answer this refuses, so a bad part cannot replace what was known.
 */
export function readCodexUsageBody(body: unknown, now: number = Date.now()): { usage: CodexUsage; credits: CodexResetCredits | null } | null {
  const usage = parseCodexUsageEndpoint(body, now);
  if (!usage) return null;
  const c = readCodexResetCredits(body, now);
  if (!c.ok) return null;
  return { usage, credits: c.credits };
}

export function recordCodexResetCredits(alias: string, credits: CodexResetCredits | null, grant: string | null = null, generation?: number, ticket?: number, account?: string | null): void {
  if (generation !== undefined && generation !== codexUsageGeneration(alias, grant, account)) return;
  if (account) entryAccounts.set(`${alias}\n${grant ?? ''}`, account);
  // With `ticket` (codexReadTicket, taken as the read started), counts follow read order per login, setting
  // or clearing alike: a read that started before the last one recorded changes nothing.
  if (ticket !== undefined) {
    const order = `${alias}\n${grant ?? ''}`;
    if (ticket < (countTickets.get(order) ?? 0)) return;
    countTickets.set(order, ticket);
  }
  // Only this login's counts are set or cleared: another login's under the alias are left as they are.
  const m = resetCredits.get(alias) ?? new Map<string, CodexResetCredits>();
  const key = grant ?? '';
  if (credits) { m.delete(key); m.set(key, { ...credits, grant }); } else m.delete(key);
  // A login evicted from the cache takes its read order with it.
  while (m.size > 4) { const old = m.keys().next().value as string; m.delete(old); countTickets.delete(`${alias}\n${old}`); }
  if (m.size) resetCredits.set(alias, m); else resetCredits.delete(alias);
}

/**
 * The seat's last read counts. With `grant`, only counts read with that same login: counts from an
 * account since replaced under the alias read as none, and so does a read of the old account that
 * completes after the replacement.
 */
export function codexResetCreditsFor(alias: string, grant?: string | null): CodexResetCredits | null {
  const m = resetCredits.get(alias);
  if (!m) return null;
  if (grant !== undefined) return m.get(grant ?? '') ?? null;
  let newest: CodexResetCredits | null = null;
  for (const c of m.values()) if (!newest || c.observedAt >= newest.observedAt) newest = c;
  return newest;
}

/**
 * Forget what is known of a seat's usage and counts: when a reset may have changed them and they could
 * not be read again, or when the seat is removed. The seat then reads as unknown, not as the stale
 * numbers (a 100% window a reset has already rolled back would keep it parked).
 */
/**
 * Forget one login's reading and counts under an alias, leaving any other login's (a replacement's) and
 * the alias's generation as they are: for a login a reset was used on after the seat was replaced.
 */
export function forgetCodexLogin(alias: string, grant: string): void {
  readings.get(alias)?.delete(grant);
  resetCredits.get(alias)?.delete(grant);
  forgetOrder(alias, grant);
  // Reads this login has out (a poll, a model request) took the old generation and now record nothing.
  const key = `${alias}\n${grant}`;
  loginGenerations.set(key, (loginGenerations.get(key) ?? 0) + 1);
}

export function forgetCodexUsage(alias: string): void {
  readings.delete(alias);
  resetCredits.delete(alias);
  forgetOrder(alias);
  generations.set(alias, codexUsageGeneration(alias) + 1);
}

/**
 * Record a reading for a seat's login (`grant`). A newer reading replaces an older one of that login; an
 * older one never replaces a newer one. With `generation`, a read that started before the seat's readings
 * were last forgotten is dropped.
 */
export function recordCodexUsage(alias: string, usage: CodexUsage, generation?: number, grant?: string | null, ticket?: number, account?: string | null): void {
  if (generation !== undefined && generation !== codexUsageGeneration(alias, grant, account)) return;
  if (account) entryAccounts.set(`${alias}\n${grant ?? ''}`, account);
  // With `ticket`, windows follow read order per login, as counts do: a read that started before the last
  // one recorded changes nothing, whatever its observedAt.
  if (ticket !== undefined) {
    const order = `${alias}\n${grant ?? ''}`;
    if (ticket < (readingTickets.get(order) ?? 0)) return;
    readingTickets.set(order, ticket);
  }
  const m = readings.get(alias) ?? new Map<string, CodexUsage>();
  const key = grant ?? '';
  const prev = m.get(key);
  if (ticket === undefined && prev && prev.observedAt > usage.observedAt) return;
  m.delete(key);
  m.set(key, usage);
  // The readings of a seat's last few logins; older ones belong to logins long replaced, and take their
  // read order with them.
  while (m.size > 4) { const old = m.keys().next().value as string; m.delete(old); readingTickets.delete(`${alias}\n${old}`); }
  readings.set(alias, m);
}

/**
 * Every usage read (a poll, a refresh, a reset's own read, a model request) takes a ticket from this
 * sequence as it starts (codexReadTicket). A reset hold takes the sequence's value as its epoch when the
 * spend is classified (codexReadEpoch): a read with a later ticket started after that point, one with an
 * earlier ticket (begun before the consume, or while it was pending) did not, however late it ends.
 */
let readSeq = 0;
export function codexReadTicket(): number { return ++readSeq; }
export function codexReadEpoch(): number { return readSeq; }

/**
 * Room seen per identity key (codexIdentityKeys) and per limit: a window by its slot and length
 * (`primary:10080`) seen below 100% or rolled over, and 'any' for headroom on the seat as a whole. Each
 * holds the newest ticket of a read that showed it. A reset spent on a limit is held until a read that
 * started after the hold's epoch shows that limit with room (codexRoomSeenSince): the reset's own
 * read-back, a refresh, a model answer, through any login sharing a key. Missing detail is not room.
 */
const roomSeen = new Map<string, Map<string, number>>();
export function codexLimitKey(slot: 'primary' | 'secondary' | 'any', windowMinutes: number | null): string {
  return slot === 'any' ? 'any' : `${slot}:${windowMinutes ?? '?'}`;
}
export function noteCodexRoom(key: string, u: CodexUsage, ticket: number, arrivedAt: number = Date.now()): void {
  const seen = roomSeen.get(key) ?? new Map<string, number>();
  const mark = (limit: string): void => { seen.set(limit, Math.max(seen.get(limit) ?? 0, ticket)); };
  // Room is judged when the reading arrives, on one clock for windows and the flag: a window whose reset
  // time passed while the answer was in flight has rolled.
  for (const slot of ['primary', 'secondary'] as const) {
    const w = u[slot];
    if (w && (w.usedPercent < 100 || (w.resetAt !== null && w.resetAt <= arrivedAt))) mark(codexLimitKey(slot, w.windowMinutes));
  }
  if ((usageHeadroom(u, arrivedAt) ?? 0) > 0) mark('any');
  feedWatches(key, u, ticket);
  roomSeen.set(key, seen);
}
/** Whether a read that started after `epoch` (codexReadEpoch) showed room in `limit` (codexLimitKey) under `key`. */
/**
 * A reset call in flight watches its account (codexWatchReadings): every reading of the account whose read
 * started after the watch began is kept, the newest per limit (a window by slot and length, and 'any' for
 * the seat as a whole), so the call can judge, just before its POST, whether the newest word on each of its
 * limits still says it is live. The watch ends with the call (codexUnwatchReadings).
 */
export interface CodexReadingWatch { key: string; since: number; byLimit: Map<string, { ticket: number; u: CodexUsage }> }
const watches = new Set<CodexReadingWatch>();
export function codexWatchReadings(key: string, since: number): CodexReadingWatch {
  const w: CodexReadingWatch = { key, since, byLimit: new Map() };
  watches.add(w);
  return w;
}
export function codexUnwatchReadings(w: CodexReadingWatch): void { watches.delete(w); }
/** Test seam: how many reset calls are watching. */
export function _codexReadingWatchCountForTest(): number { return watches.size; }
function feedWatches(key: string, u: CodexUsage, ticket: number): void {
  for (const w of watches) {
    if (w.key !== key || ticket <= w.since) continue;
    const put = (limit: string): void => {
      const prev = w.byLimit.get(limit);
      if (!prev || ticket >= prev.ticket) w.byLimit.set(limit, { ticket, u });
    };
    for (const slot of ['primary', 'secondary'] as const) { const win = u[slot]; if (win) put(codexLimitKey(slot, win.windowMinutes)); }
    put('any');
  }
}
export function codexRoomSeenSince(key: string, limit: string, epoch: number): boolean {
  const at = roomSeen.get(key)?.get(limit);
  return at !== undefined && at > epoch;
}

/**
 * The response hook: parse and record in one call, for the login that asked (`grant`); a header-less
 * response changes nothing. With `generation` (taken when the request was sent), a response to a request
 * sent before the seat's readings were forgotten records nothing.
 */
export function noteCodexUsageHeaders(alias: string, h: HeaderReader, now: number = Date.now(), generation?: number, grant?: string | null, ticket?: number, account?: string | null): CodexUsage | null {
  const u = parseCodexUsageHeaders(h, now);
  if (u) recordCodexUsage(alias, u, generation, grant, ticket, account);
  // The reading, recorded or not, so the caller can note the room it shows for the account (noteCodexRoom).
  return u;
}

export function codexUsageFor(alias: string, grant?: string | null): CodexUsage | null {
  return readingFor(alias, grant);
}

/** Test seam. */
export function _resetCodexUsageForTest(): void {
  readings.clear();
  resetCredits.clear();
  generations.clear();
  loginGenerations.clear();
  accountGenerations.clear();
  entryAccounts.clear();
  countTickets.clear();
  readingTickets.clear();
  roomSeen.clear();
  watches.clear();
}

/** A window whose reset time has passed has rolled over: it counts as empty until the next reading says otherwise. */
function effectiveUsed(w: CodexUsageWindow | null, now: number): number | null {
  if (!w) return null;
  if (w.resetAt !== null && w.resetAt <= now) return 0;
  return Math.min(100, Math.max(0, w.usedPercent));
}

/**
 * Fraction of the tightest window still available, 0–1; null when the seat
 * has no reading. A reached-limit flag reads as 0 until every window it could
 * refer to has rolled.
 */
export function codexHeadroom(alias: string, now: number = Date.now(), grant?: string | null): number | null {
  const u = readingFor(alias, grant);
  return u ? usageHeadroom(u, now) : null;
}

/**
 * The headroom rule on one reading, the one routing and the reset gate share: 0 when a live window is
 * at 100%, or when the limit flag is set and not every window it could refer to has rolled (a flag with
 * no window at all stands); otherwise the tightest live window's remaining share; null when the reading
 * says neither.
 */
export function usageHeadroom(u: CodexUsage, now: number = Date.now()): number | null {
  if (activeLimitReached(u, now)) return 0;
  const used = [u.primary, u.secondary].map((w) => effectiveUsed(w, now)).filter((x): x is number => x !== null);
  if (used.length === 0) return null;
  return (100 - Math.max(...used)) / 100;
}

/** The limit flag stands until every window it could refer to has rolled; with no window at all it stands. */
function activeLimitReached(usage: CodexUsage, now: number): boolean {
  const windows = [usage.primary, usage.secondary].filter((w): w is CodexUsageWindow => w !== null);
  const rolled = windows.length > 0 && windows.every((w) => w.resetAt !== null && w.resetAt <= now);
  return Boolean(usage.limitReached) && !rolled;
}

/** Check each reported duration against its floor, on the reading of the login named (`grant`). Unknown durations use the shared floor. */
export function codexAboveHeadroomFloor(
  alias: string,
  now: number,
  floor: number,
  overrides: Partial<PoolHeadroomFloors> = {},
  grant?: string | null,
): boolean {
  const usage = readingFor(alias, grant);
  if (!usage) return 1 > floor;
  if (activeLimitReached(usage, now)) return false;
  return [usage.primary, usage.secondary].every((w) => !w || windowHeadroom(w, now) > windowFloor(w, floor, overrides));
}

function windowHeadroom(w: CodexUsageWindow, now: number): number {
  return (100 - (effectiveUsed(w, now) ?? 0)) / 100;
}

/** A window's own floor when its duration is a known one, else the shared floor. */
function windowFloor(w: CodexUsageWindow, floor: number, overrides: Partial<PoolHeadroomFloors>): number {
  const own = w.windowMinutes === 300 ? overrides.fiveHour : w.windowMinutes === 10080 ? overrides.sevenDay : undefined;
  return own ?? floor;
}

/**
 * How long a seat stays at or under its floor on the reading of the login named, in ms: 0 when
 * codexAboveHeadroomFloor holds or there is no reading. Until the last of the windows holding it
 * resets; `unknownMs` when one of them states no reset, and then the next reading decides.
 */
export function codexFloorHoldMs(
  alias: string,
  now: number,
  floor: number,
  overrides: Partial<PoolHeadroomFloors>,
  grant: string | null | undefined,
  unknownMs: number,
): number {
  const usage = readingFor(alias, grant);
  if (!usage) return 0;
  const windows = [usage.primary, usage.secondary].filter((w): w is CodexUsageWindow => w !== null);
  const limited = activeLimitReached(usage, now);
  const holding = limited
    ? windows.filter((w) => w.resetAt === null || w.resetAt > now)
    : windows.filter((w) => windowHeadroom(w, now) <= windowFloor(w, floor, overrides));
  if (!limited && holding.length === 0) return 0;
  if (holding.length === 0 || holding.some((w) => w.resetAt === null)) return unknownMs;
  return Math.max(...holding.map((w) => w.resetAt as number)) - now;
}

/**
 * When the seat's LONGEST window rolls over, epoch ms, if it is still ahead —
 * the codex mirror of the Claude pool's 7-day reset, for `expiring-first`.
 */
export function codexLongWindowResetAt(alias: string, now: number = Date.now(), grant?: string | null): number | null {
  const u = readingFor(alias, grant);
  if (!u) return null;
  const windows = [u.primary, u.secondary].filter((w): w is CodexUsageWindow => w !== null);
  if (windows.length === 0) return null;
  const longest = windows.reduce((a, b) => ((b.windowMinutes ?? 0) > (a.windowMinutes ?? 0) ? b : a));
  return longest.resetAt !== null && longest.resetAt > now ? longest.resetAt : null;
}

/** The JSON shape surfaces print: numbers plus ISO times, never a credential. */
export interface CodexUsageView {
  headroom: number | null;
  limitReached: string | null;
  source: CodexUsage['source'];
  observedAt: string;
  windows: Array<{ slot: 'primary' | 'secondary'; usedPercent: number; windowMinutes: number | null; resetAt: string | null }>;
  resetCredits: { availableCount: number | null; applicableAvailableCount: number | null; observedAt: string } | null;
}

export function codexUsageView(alias: string, now: number = Date.now(), grant?: string | null): CodexUsageView | null {
  const u = readingFor(alias, grant);
  if (!u) return null;
  const windows: CodexUsageView['windows'] = [];
  for (const slot of ['primary', 'secondary'] as const) {
    const w = u[slot];
    if (w) windows.push({ slot, usedPercent: w.usedPercent, windowMinutes: w.windowMinutes, resetAt: w.resetAt === null ? null : new Date(w.resetAt).toISOString() });
  }
  const credits = codexResetCreditsFor(alias, grant);
  return {
    headroom: codexHeadroom(alias, now, grant), limitReached: u.limitReached, source: u.source, observedAt: new Date(u.observedAt).toISOString(), windows,
    resetCredits: credits ? { availableCount: credits.availableCount, applicableAvailableCount: credits.applicableAvailableCount, observedAt: new Date(credits.observedAt).toISOString() } : null,
  };
}

/** "6% of 7d, resets in 6d 22h" — one window, human-sized. */
export function describeCodexWindow(w: { usedPercent: number; windowMinutes: number | null; resetAt: string | number | null }, now: number = Date.now()): string {
  const mins = w.windowMinutes;
  const span = mins === null ? 'window' : mins >= 1440 ? `${Math.round(mins / 1440)}d` : mins >= 60 ? `${Math.round(mins / 60)}h` : `${mins}m`;
  const resetMs = w.resetAt === null ? null : typeof w.resetAt === 'number' ? w.resetAt : Date.parse(w.resetAt);
  let reset = '';
  if (resetMs !== null && Number.isFinite(resetMs)) {
    const left = resetMs - now;
    if (left <= 0) reset = ', rolled over';
    else {
      const h = Math.floor(left / 3_600_000);
      reset = h >= 24 ? `, resets in ${Math.floor(h / 24)}d ${h % 24}h` : `, resets in ${h}h ${Math.floor((left % 3_600_000) / 60_000)}m`;
    }
  }
  return `${Math.round(w.usedPercent)}% of ${span}${reset}`;
}
