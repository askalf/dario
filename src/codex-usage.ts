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
  if (!primary && !secondary) return null;
  const reached = h.get('x-codex-rate-limit-reached-type');
  return { primary, secondary, limitReached: reached && reached.trim() ? reached.trim() : null, observedAt: now, source: 'headers' };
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
  if (used === null) return null;
  let resetAt: number | null = null;
  if (at !== null) {
    resetAt = toMs(at);
    if (resetAt === null) return INVALID;
  } else if (after !== null) {
    resetAt = now + after * 1000;
    if (Math.abs(resetAt) > MAX_DATE_MS) return INVALID;
  }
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
  const type = typeof b.rate_limit_reached_type === 'string' && b.rate_limit_reached_type ? b.rate_limit_reached_type : null;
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

const readings = new Map<string, CodexUsage>();
/**
 * A seat's read generation. forgetCodexUsage advances it; a read that started under an older generation
 * (a poll, a refresh, a reset's own read) is not recorded when it completes, so it cannot put back what
 * a reset or a removal made stale.
 */
const generations = new Map<string, number>();
export function codexUsageGeneration(alias: string): number {
  return generations.get(alias) ?? 0;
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

const resetCredits = new Map<string, CodexResetCredits>();

export function parseCodexResetCredits(body: unknown, now: number = Date.now()): CodexResetCredits | null {
  if (!body || typeof body !== 'object') return null;
  const credits = (body as { rate_limit_reset_credits?: { available_count?: unknown; applicable_available_count?: unknown } }).rate_limit_reset_credits;
  if (!credits || typeof credits !== 'object') return null;
  const availableCount = finite(credits.available_count);
  const applicableAvailableCount = finite(credits.applicable_available_count);
  if (availableCount === null && applicableAvailableCount === null) return null;
  return { availableCount, applicableAvailableCount, observedAt: now };
}

export function recordCodexResetCredits(alias: string, credits: CodexResetCredits | null, grant: string | null = null, generation?: number): void {
  if (generation !== undefined && generation !== codexUsageGeneration(alias)) return;
  if (credits) resetCredits.set(alias, { ...credits, grant });
  else resetCredits.delete(alias);
}

/**
 * The seat's last read counts. With `grant`, only counts read with that same login: counts from an
 * account since replaced under the alias read as none, and so does a read of the old account that
 * completes after the replacement.
 */
export function codexResetCreditsFor(alias: string, grant?: string | null): CodexResetCredits | null {
  const c = resetCredits.get(alias) ?? null;
  if (!c) return null;
  if (grant !== undefined && (c.grant ?? null) !== grant) return null;
  return c;
}

/**
 * Forget what is known of a seat's usage and counts: when a reset may have changed them and they could
 * not be read again, or when the seat is removed. The seat then reads as unknown, not as the stale
 * numbers (a 100% window a reset has already rolled back would keep it parked).
 */
export function forgetCodexUsage(alias: string): void {
  readings.delete(alias);
  resetCredits.delete(alias);
  generations.set(alias, codexUsageGeneration(alias) + 1);
}

/**
 * Record a reading for a seat. A newer reading replaces an older one; an older one never replaces a newer
 * one. With `generation`, a read that started before the seat's readings were last forgotten is dropped.
 */
export function recordCodexUsage(alias: string, usage: CodexUsage, generation?: number): void {
  if (generation !== undefined && generation !== codexUsageGeneration(alias)) return;
  noteRoom(alias, usage);
  const prev = readings.get(alias);
  if (prev && prev.observedAt > usage.observedAt) return;
  readings.set(alias, usage);
}

/**
 * When a seat was last seen with room, per window slot and for the seat as a whole: the newest
 * observedAt of a reading that showed that window below 100% (or rolled over), and of one with headroom.
 * A reset spent on a limit is held until a reading after the spend shows its window with room
 * (codexRoomSeenSince), whichever path read it: the reset's own read, a refresh, a model response.
 */
const roomSeen = new Map<string, { primary?: number; secondary?: number; any?: number }>();
function noteRoom(alias: string, u: CodexUsage): void {
  const seen = roomSeen.get(alias) ?? {};
  for (const slot of ['primary', 'secondary'] as const) {
    const w = u[slot];
    if (w && (w.usedPercent < 100 || (w.resetAt !== null && w.resetAt <= u.observedAt))) seen[slot] = Math.max(seen[slot] ?? 0, u.observedAt);
  }
  if ((usageHeadroom(u, u.observedAt) ?? 0) > 0) seen.any = Math.max(seen.any ?? 0, u.observedAt);
  roomSeen.set(alias, seen);
}
/** Whether a reading observed after `since` showed room in `slot` ('any': headroom for the seat as a whole). */
export function codexRoomSeenSince(alias: string, slot: 'primary' | 'secondary' | 'any', since: number): boolean {
  const t = roomSeen.get(alias)?.[slot];
  return t !== undefined && t > since;
}

/**
 * The response hook: parse and record in one call; a header-less response changes nothing. With
 * `generation` (taken when the request was sent), a response to a request sent before the seat's
 * readings were forgotten records nothing.
 */
export function noteCodexUsageHeaders(alias: string, h: HeaderReader, now: number = Date.now(), generation?: number): void {
  const u = parseCodexUsageHeaders(h, now);
  if (u) recordCodexUsage(alias, u, generation);
}

export function codexUsageFor(alias: string): CodexUsage | null {
  return readings.get(alias) ?? null;
}

/** Test seam. */
export function _resetCodexUsageForTest(): void {
  readings.clear();
  resetCredits.clear();
  generations.clear();
  roomSeen.clear();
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
export function codexHeadroom(alias: string, now: number = Date.now()): number | null {
  const u = readings.get(alias);
  return u ? usageHeadroom(u, now) : null;
}

/**
 * The headroom rule on one reading, the one routing and the reset gate share: 0 when a live window is
 * at 100%, or when the limit flag is set and not every window it could refer to has rolled (a flag with
 * no window at all stands); otherwise the tightest live window's remaining share; null when the reading
 * says neither.
 */
export function usageHeadroom(u: CodexUsage, now: number = Date.now()): number | null {
  const windows = [u.primary, u.secondary].filter((w): w is CodexUsageWindow => w !== null);
  const rolled = windows.length > 0 && windows.every((w) => w.resetAt !== null && w.resetAt <= now);
  if (u.limitReached && !rolled) return 0;
  const used = windows.map((w) => effectiveUsed(w, now)).filter((x): x is number => x !== null);
  if (used.length === 0) return null;
  return (100 - Math.max(...used)) / 100;
}

/**
 * When the seat's LONGEST window rolls over, epoch ms, if it is still ahead —
 * the codex mirror of the Claude pool's 7-day reset, for `expiring-first`.
 */
export function codexLongWindowResetAt(alias: string, now: number = Date.now()): number | null {
  const u = readings.get(alias);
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
  const u = readings.get(alias);
  if (!u) return null;
  const windows: CodexUsageView['windows'] = [];
  for (const slot of ['primary', 'secondary'] as const) {
    const w = u[slot];
    if (w) windows.push({ slot, usedPercent: w.usedPercent, windowMinutes: w.windowMinutes, resetAt: w.resetAt === null ? null : new Date(w.resetAt).toISOString() });
  }
  const credits = codexResetCreditsFor(alias, grant);
  return {
    headroom: codexHeadroom(alias, now), limitReached: u.limitReached, source: u.source, observedAt: new Date(u.observedAt).toISOString(), windows,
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
