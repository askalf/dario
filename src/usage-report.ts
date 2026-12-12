/**
 * `GET /usage` and `dario usage --statusline` (dario#2000): every seat's
 * windows in one shape, Claude and Codex alike, with a weekly pace where the
 * reading supports one.
 *
 * Pure over its inputs so the shape and the arithmetic are testable without a
 * proxy. The proxy hands in its pool seats and its Codex seats; nothing here
 * reads a credential or calls upstream.
 *
 * Pace is the formula in dario#2000, on the seat's 7-day window:
 *
 *   elapsed%    = (now - (reset - 7d)) / 7d * 100, held to 0..100
 *   raw         = (elapsed% - used%) * 7
 *   attenuation = 1 - 0.5 * (100 - elapsed%) / 100
 *   pace        = raw * attenuation, held to -100..+100
 *
 * so +100 is one full day of even spending ahead and a negative pace is over
 * the even line. It is days ahead or behind, shrunk early in the week; it is
 * not a forecast and knows nothing of burn rate. One pace per seat: a pool has
 * no single week to measure against.
 *
 * It is computed only from a weekly utilisation a response actually stated
 * (a Claude response that omits the header reads 0 on the snapshot, so the
 * report goes by `measured7d`, never `util7d`), paired with a reset still
 * ahead, measured inside the week that reset closes, and no older than
 * PACE_MAX_READING_AGE_MS. The 7-day reset can be kept from an earlier
 * response than the measurement (pool.ts `weeklyWindow`). Use outside dario
 * (claude.ai, another machine) moves the week without dario seeing it, so an
 * old measurement under-counts and would read as ahead of pace. Anything else
 * is `pace7d: null` with the reason, and the measured window stays on the
 * seat so a client can apply its own tolerance.
 */

import type { MeasuredUtil, RateLimitSnapshot } from './pool.js';
import type { CodexUsage, CodexUsageWindow } from './codex-usage.js';

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const FIVE_HOUR_MINUTES = 300;
export const WEEK_MINUTES = 10_080;

/**
 * The oldest weekly measurement a pace is computed from. An hour bounds what
 * use outside dario can have added since the measurement to about one hour of
 * spending.
 */
export const PACE_MAX_READING_AGE_MS = 60 * 60 * 1000;

export type PaceReason =
  | 'no-reading'
  | 'no-weekly-window'
  | 'no-weekly-reset'
  | 'window-rolled'
  | 'reading-before-window'
  | 'stale-reading';

export interface PaceInput {
  /** Used share of the 7-day window, 0..100 (may pass 100). */
  usedPercent: number;
  /** Epoch ms the 7-day window resets at; null when unknown. */
  resetAt: number | null;
  /** Epoch ms the used share was read; null when never. */
  observedAt: number | null;
  now: number;
  maxReadingAgeMs?: number;
}

export interface PaceResult {
  /** -100..+100, one decimal; null when the reading does not support one. */
  pace: number | null;
  reason: PaceReason | null;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The dario#2000 formula on already-validated inputs. Exported for tests and docs. */
export function paceFormula(usedPercent: number, elapsedPercent: number): number {
  const elapsed = clamp(elapsedPercent, 0, 100);
  const raw = (elapsed - usedPercent) * 7;
  const attenuation = 1 - 0.5 * (100 - elapsed) / 100;
  return clamp(raw * attenuation, -100, 100);
}

export function computePace7d(i: PaceInput): PaceResult {
  const maxAge = i.maxReadingAgeMs ?? PACE_MAX_READING_AGE_MS;
  if (i.observedAt === null || !Number.isFinite(i.usedPercent)) return { pace: null, reason: 'no-reading' };
  if (i.resetAt === null || !(i.resetAt > 0)) return { pace: null, reason: 'no-weekly-reset' };
  if (i.resetAt <= i.now) return { pace: null, reason: 'window-rolled' };
  const windowStart = i.resetAt - WEEK_MS;
  if (i.observedAt < windowStart) return { pace: null, reason: 'reading-before-window' };
  if (i.now - i.observedAt > maxAge) return { pace: null, reason: 'stale-reading' };
  const elapsedPercent = (i.now - windowStart) / WEEK_MS * 100;
  return { pace: Math.round(paceFormula(i.usedPercent, elapsedPercent) * 10) / 10, reason: null };
}

/** `+53%`, `-8%`, `0%`: how a pace prints. */
export function formatPace(pace: number): string {
  const r = Math.round(pace);
  return `${r > 0 ? '+' : ''}${r}%`;
}

export interface UsageWindow {
  /** `5h`, `7d`, or the length in minutes (`90m`) for another window. */
  name: string;
  windowMinutes: number | null;
  /** 0..100 as measured, may pass 100 for a window over its limit. */
  usedPercent: number;
  /** Epoch ms this window's usage was measured. */
  observedAt: number;
  resetAt: number | null;
  resetInMs: number | null;
}

export interface UsageSeat {
  provider: 'claude' | 'codex';
  alias: string;
  /** The routing verdict the provider's own listing reports (`/accounts` status, `/codex` status). */
  status: string;
  /** Claude: `organization.rate_limit_tier` / `seat_tier` when stated; null otherwise and for Codex. */
  rateLimitTier: string | null;
  seatTier: string | null;
  /** Only windows whose usage a reading measured. */
  windows: UsageWindow[];
  /** The backend's own at-the-limit flag (Codex); null when not raised and for Claude. */
  limitReached: string | null;
  /** When the seat's last reading arrived, epoch ms; null when nothing has been observed. */
  observedAt: number | null;
  readingAgeMs: number | null;
  pace7d: number | null;
  pace7dReason: PaceReason | null;
}

export interface ClaudeSeatInput {
  alias: string;
  status: string;
  rateLimit: RateLimitSnapshot;
  rateLimitTier?: string;
  seatTier?: string;
}

export interface CodexSeatInput {
  alias: string;
  status: string;
  usage: CodexUsage | null;
}

function windowName(minutes: number | null): string {
  if (minutes === FIVE_HOUR_MINUTES) return '5h';
  if (minutes === WEEK_MINUTES) return '7d';
  return minutes === null ? 'window' : `${minutes}m`;
}

function mkWindow(name: string, windowMinutes: number | null, usedPercent: number, observedAt: number, resetAt: number | null, now: number): UsageWindow {
  return { name, windowMinutes, usedPercent: Math.round(usedPercent * 10) / 10, observedAt, resetAt, resetInMs: resetAt === null ? null : Math.max(0, resetAt - now) };
}

function finishSeat(base: Omit<UsageSeat, 'pace7d' | 'pace7dReason' | 'readingAgeMs'>, now: number, maxReadingAgeMs?: number): UsageSeat {
  const week = base.windows.find((w) => w.windowMinutes === WEEK_MINUTES) ?? null;
  const pace: PaceResult = week
    ? computePace7d({ usedPercent: week.usedPercent, resetAt: week.resetAt, observedAt: week.observedAt, now, maxReadingAgeMs })
    : { pace: null, reason: base.observedAt === null ? 'no-reading' : 'no-weekly-window' };
  return {
    ...base,
    readingAgeMs: base.observedAt === null ? null : Math.max(0, now - base.observedAt),
    pace7d: pace.pace,
    pace7dReason: pace.reason,
  };
}

const measuredAt = (m: MeasuredUtil | undefined): m is MeasuredUtil => !!m && Number.isFinite(m.util) && m.at > 0;

/**
 * A pool seat. Only a window a response measured is listed: `measured5h` /
 * `measured7d` on the snapshot, each with its own time, and never `util5h` /
 * `util7d`, which read 0 for a header the response left out. Ratios there,
 * percentages here. A measurement stays listed after responses that leave its
 * header out, a weekly-only one included: routing's `has5h` inference is not
 * consulted, and a seat that never reported five-hour usage (a verified Ultra
 * seat, dario#1893) has no `measured5h` and lists the week alone.
 *
 * The five-hour reset is `reset5h`, the timestamp a response stated for that
 * window; without one it falls back to `reset`, the representative claim's
 * reset, only when that claim is `five_hour`. The 7-day reset is `reset7d`,
 * or `reset` when the claim is the week itself.
 */
export function claudeSeatUsage(s: ClaudeSeatInput, now: number, maxReadingAgeMs?: number): UsageSeat {
  const rl = s.rateLimit;
  const windows: UsageWindow[] = [];
  if (measuredAt(rl.measured5h)) {
    // A stated reset at or before the measurement belongs to an earlier window.
    const stated5h = (rl.reset5h ?? 0) * 1000 > rl.measured5h.at ? rl.reset5h! * 1000 : null;
    const reset5h = stated5h ?? (rl.claim === 'five_hour' && rl.reset > 0 ? rl.reset * 1000 : null);
    windows.push(mkWindow('5h', FIVE_HOUR_MINUTES, rl.measured5h.util * 100, rl.measured5h.at, reset5h, now));
  }
  if (measuredAt(rl.measured7d)) {
    const reset7d = (rl.reset7d ?? 0) > 0 ? rl.reset7d! * 1000 : rl.claim === 'seven_day' && rl.reset > 0 ? rl.reset * 1000 : null;
    windows.push(mkWindow('7d', WEEK_MINUTES, rl.measured7d.util * 100, rl.measured7d.at, reset7d, now));
  }
  return finishSeat({
    provider: 'claude', alias: s.alias, status: s.status,
    rateLimitTier: s.rateLimitTier ?? null, seatTier: s.seatTier ?? null,
    windows, limitReached: null, observedAt: rl.updatedAt > 0 ? rl.updatedAt : null,
  }, now, maxReadingAgeMs);
}

/**
 * A ChatGPT seat: its primary and secondary windows as one reading stated
 * them. A reading can carry only the at-the-limit flag, with no window; it is
 * still an observation.
 */
export function codexSeatUsage(s: CodexSeatInput, now: number, maxReadingAgeMs?: number): UsageSeat {
  const u = s.usage;
  const windows: UsageWindow[] = [];
  for (const w of [u?.primary, u?.secondary]) {
    if (!w || !u) continue;
    const cw = w as CodexUsageWindow;
    windows.push(mkWindow(windowName(cw.windowMinutes), cw.windowMinutes, cw.usedPercent, u.observedAt, cw.resetAt, now));
  }
  return finishSeat({
    provider: 'codex', alias: s.alias, status: s.status,
    rateLimitTier: null, seatTier: null,
    windows, limitReached: u?.limitReached ?? null, observedAt: u ? u.observedAt : null,
  }, now, maxReadingAgeMs);
}

export interface UsageProviderSummary {
  seats: number;
  /** Seats whose reading supports a pace. */
  withPace: number;
  /**
   * The seat a new conversation would be given now, as routing would pick
   * it: the pool's own selection for Claude, selectCodexAccount's order for
   * Codex. Null with no seat, or when routing would give none (every seat
   * parked or cooling).
   */
  lead: string | null;
}

export interface UsageReport {
  generatedAt: number;
  paceMaxReadingAgeMs: number;
  seats: UsageSeat[];
  summary: { claude: UsageProviderSummary; codex: UsageProviderSummary };
}

function summarize(seats: UsageSeat[], lead: string | null): UsageProviderSummary {
  return { seats: seats.length, withPace: seats.filter((s) => s.pace7d !== null).length, lead: seats.some((s) => s.alias === lead) ? lead : null };
}

export function buildUsageReport(opts: {
  now: number;
  claude: ClaudeSeatInput[];
  codex: CodexSeatInput[];
  claudeLead: string | null;
  codexLead: string | null;
  maxReadingAgeMs?: number;
}): UsageReport {
  const claude = opts.claude.map((s) => claudeSeatUsage(s, opts.now, opts.maxReadingAgeMs));
  const codex = opts.codex.map((s) => codexSeatUsage(s, opts.now, opts.maxReadingAgeMs));
  return {
    generatedAt: opts.now,
    paceMaxReadingAgeMs: opts.maxReadingAgeMs ?? PACE_MAX_READING_AGE_MS,
    seats: [...claude, ...codex],
    summary: { claude: summarize(claude, opts.claudeLead), codex: summarize(codex, opts.codexLead) },
  };
}

const seatCount = (n: number): string => (n > 1 ? ` (${n} seats)` : '');

function seatLine(s: UsageSeat, total: number): string {
  const parts = [`${s.provider}:${s.alias}${seatCount(total)}`];
  for (const w of s.windows) parts.push(`${w.name} ${Math.round(w.usedPercent)}%`);
  if (s.observedAt === null) parts.push('no reading yet');
  else if (s.windows.length === 0 && !s.limitReached) parts.push('no usage reported');
  if (s.limitReached) parts.push('limit reached');
  if (s.pace7d !== null) parts.push(`pace ${formatPace(s.pace7d)}`);
  return parts.join(' ');
}

/**
 * One line for Claude Code's `statusLine` command and other bars: the lead
 * seat of each provider that has seats, Claude first, or that provider's
 * `no seat available` when routing would give a new conversation none.
 * `claude:work (3 seats) 5h 42% 7d 31% pace +12%  codex:me 5h 3% 7d 10%`.
 */
export function renderStatusline(r: UsageReport): string {
  const out: string[] = [];
  for (const provider of ['claude', 'codex'] as const) {
    const seats = r.seats.filter((s) => s.provider === provider);
    if (seats.length === 0) continue;
    const lead = seats.find((s) => s.alias === r.summary[provider].lead);
    out.push(lead ? seatLine(lead, seats.length) : `${provider}: no seat available${seatCount(seats.length)}`);
  }
  return out.length > 0 ? out.join('  ') : 'dario: no seats';
}

/**
 * The line `dario usage --statusline` prints: the lead seat of each provider
 * from the running proxy's GET /usage, or a short reason when there is none.
 * Presents DARIO_API_KEY when the environment has it, as `dario usage` does,
 * and follows no redirect, so the key never leaves for another host.
 */
export async function usageStatusline(port: number, fetchImpl: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const headers: Record<string, string> = {};
  if (env['DARIO_API_KEY']) headers['x-api-key'] = env['DARIO_API_KEY']!;
  let res: Response;
  try {
    res = await fetchImpl(`http://127.0.0.1:${port}/usage`, { signal: AbortSignal.timeout(1500), headers, redirect: 'manual' });
  } catch {
    return `dario: proxy not running on :${port}`;
  }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return `dario: :${port} answered with a redirect, not dario`;
  if (res.status === 401) return 'dario: proxy wants a key (set DARIO_API_KEY)';
  // A proxy from before /usage: 403 `Path not allowed` on an unknown path, or a 404.
  if (res.status === 404 || (res.status === 403 && (await res.text().catch(() => '')).includes('Path not allowed'))) {
    return 'dario: proxy too old for /usage (npm i -g @askalf/dario)';
  }
  if (!res.ok) return `dario: proxy answered ${res.status}`;
  try {
    return renderStatusline(await res.json() as UsageReport);
  } catch {
    return 'dario: unreadable /usage answer';
  }
}
