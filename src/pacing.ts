/**
 * Inter-request pacing (v3.24, direction #6 — behavioral smoothing).
 *
 * Real CC traffic has human-paced gaps between requests — sub-second when
 * the model is streaming tool-loop output, multi-second when the user is
 * typing the next message. A proxy that fires requests at machine speed
 * with perfectly uniform spacing stands out against that rhythm.
 *
 * This module supplies the pure gap-calculation function the proxy's
 * rate governor calls before every outbound fetch. Two knobs:
 *
 *   minGapMs    — lower bound on the wall-clock distance between requests.
 *                 Was a hardcoded 500ms through v3.23; keep 500 as default
 *                 so back-compat is exact when both knobs stay at defaults.
 *
 *   jitterMs    — uniform random addition on top of minGap. The *effective*
 *                 gap for a given request is minGap + U(0, jitter). Adds
 *                 non-uniformity so an observer can't infer the floor from
 *                 the long-run minimum of inter-arrival times.
 *
 * Pure over (now, lastRequestTime, minGap, jitter, rng) so the tests can
 * exercise every edge without spawning timers. The proxy passes
 * `Math.random` as the rng at runtime; tests pass a deterministic stub.
 *
 * The first request in a session (lastRequestTime === 0) is never paced —
 * the purpose is smoothing the *gap between* requests, not delaying the
 * first one from whenever the consumer happens to connect.
 */

export interface PacingConfig {
  /** Minimum wall-clock milliseconds between the completion of one request and the start of the next. */
  minGapMs: number;
  /** Max additional uniform-random jitter (ms) added on top of minGap. Pass 0 to disable. */
  jitterMs: number;
}

/**
 * How many milliseconds to sleep before the next upstream fetch.
 *
 * Returns 0 when no delay is required — either because this is the first
 * request of the session, or enough wall-clock time has already elapsed
 * since `lastRequestTime`.
 *
 * `rng` defaults to Math.random; tests inject a deterministic stub.
 * Negative configuration values are clamped to 0 (lenient, not an error).
 */
export function computePacingDelay(
  now: number,
  lastRequestTime: number,
  cfg: PacingConfig,
  rng: () => number = Math.random,
): number {
  if (lastRequestTime <= 0) return 0;
  const minGap = Math.max(0, cfg.minGapMs);
  const jitter = Math.max(0, cfg.jitterMs);
  const jitterAdd = jitter > 0 ? Math.floor(rng() * jitter) : 0;
  const effectiveGap = minGap + jitterAdd;
  const elapsed = now - lastRequestTime;
  if (elapsed >= effectiveGap) return 0;
  return effectiveGap - elapsed;
}

/**
 * Resolve a PacingConfig from explicit options, env vars, and defaults.
 *
 * Precedence (highest first):
 *   1. Explicit argument (typically from CLI flag)
 *   2. DARIO_PACE_MIN_MS / DARIO_PACE_JITTER_MS env vars
 *   3. Legacy DARIO_MIN_INTERVAL_MS env var (minGap only — matches v3.23
 *      behavior so existing setups don't regress silently)
 *   4. Defaults: minGap=500, jitter=0
 *
 * Invalid strings (non-numeric, negative) are ignored and fall through to
 * the next source — a typoed env var shouldn't fail-loud at startup.
 *
 * The env vars are deprecated and go in the next major release. They still
 * count for a caller of startProxy that passes no pace option. `dario
 * proxy` passes the flag or the config.json value, and config.json's
 * defaults (500 and 0) mask them there.
 */
export function resolvePacingConfig(
  explicit: { minGapMs?: number; jitterMs?: number } = {},
  env: NodeJS.ProcessEnv = process.env,
): PacingConfig {
  const minGap = pickNonNegativeInt(
    explicit.minGapMs,
    env.DARIO_PACE_MIN_MS,
    env.DARIO_MIN_INTERVAL_MS,
  ) ?? 500;
  const jitter = pickNonNegativeInt(
    explicit.jitterMs,
    env.DARIO_PACE_JITTER_MS,
  ) ?? 0;
  return { minGapMs: minGap, jitterMs: jitter };
}

/** The deprecated pace env vars that are set. 0 counts: it turns the gap off. */
export function deprecatedPaceEnv(env: NodeJS.ProcessEnv): string[] {
  return ['DARIO_PACE_MIN_MS', 'DARIO_PACE_JITTER_MS', 'DARIO_MIN_INTERVAL_MS']
    .filter((name) => (env[name] ?? '').trim() !== '');
}

function pickNonNegativeInt(...candidates: (number | string | undefined)[]): number | undefined {
  for (const c of candidates) {
    if (c === undefined || c === null || c === '') continue;
    const n = typeof c === 'number' ? c : parseInt(c, 10);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  }
  return undefined;
}

/**
 * Settings that no longer do anything: the `--stealth` preset and the
 * think-time and session-start delays, which held requests back only to
 * imitate a person's timing. They are still recognized so a setup that
 * names one starts as before and is told once, instead of failing on an
 * unknown setting or changing without a word. Returns what was found, for
 * that one startup warning; an empty list means nothing is set.
 *
 * Only a value that would have switched something on counts: `--stealth`
 * or a true `DARIO_STEALTH`, and a positive number for a delay. A delay
 * set to 0 was already off, so it is not reported, and neither is the
 * think-time cap (`--think-time-max`), which turned nothing on by itself.
 */
const RETIRED_FLAGS: readonly string[] = [
  '--think-time-base', '--think-time-per-token', '--think-time-jitter',
  '--session-start-min', '--session-start-jitter',
];
const RETIRED_ENV: readonly string[] = [
  'DARIO_THINK_TIME_BASE_MS', 'DARIO_THINK_TIME_PER_TOKEN_MS', 'DARIO_THINK_TIME_JITTER_MS',
  'DARIO_SESSION_START_MIN_MS', 'DARIO_SESSION_START_JITTER_MS',
];

export function retiredPacingSettings(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  file: unknown,
): string[] {
  const found: string[] = [];
  // Read each source the way it used to be read: parseInt for flags and
  // env (so `800ms` counted as 800), and only numbers under the keys the
  // config sanitizer knew for config.json.
  const positive = (v: string | undefined): boolean => {
    if (v === undefined) return false;
    const n = parseInt(v, 10);
    return Number.isFinite(n) && n > 0;
  };
  if (args.includes('--stealth')) found.push('--stealth');
  for (const f of RETIRED_FLAGS) {
    const arg = args.find((a) => a.startsWith(`${f}=`));
    if (arg !== undefined && positive(arg.slice(f.length + 1))) found.push(f);
  }
  const stealthEnv = (env.DARIO_STEALTH ?? '').trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(stealthEnv)) found.push('DARIO_STEALTH');
  for (const v of RETIRED_ENV) {
    if (positive(env[v])) found.push(v);
  }
  if (typeof file === 'object' && file !== null && !Array.isArray(file)) {
    const cfg = file as Record<string, unknown>;
    if (cfg.stealth === true) found.push('"stealth" in config.json');
    // maxMs was only a cap on the think-time delay; on its own it turned nothing on.
    const groups: [string, string[]][] = [['thinkTime', ['baseMs', 'perTokenMs', 'jitterMs']], ['sessionStart', ['minMs', 'jitterMs']]];
    for (const [group, keys] of groups) {
      const g = cfg[group];
      if (typeof g !== 'object' || g === null || Array.isArray(g)) continue;
      const vals = g as Record<string, unknown>;
      if (keys.some((k) => typeof vals[k] === 'number' && (vals[k] as number) > 0)) found.push(`"${group}" in config.json`);
    }
  }
  return found;
}

/**
 * The governor's clocks, one set per seat (v6.9.1).
 *
 * The floors above model ONE account's cadence — that is what the provider
 * observes. Through v6.9.0 the proxy kept a single `lastRequestTime` for the
 * whole process, so a pool paced every seat against every other: a three-seat
 * pool could put at most one request per floor on the wire, and a request to
 * an idle seat waited for a stranger's request on a busy one (dario#1244's
 * family — the pool running behind one seat's limits). Keying the clocks by
 * seat keeps each account's observed rhythm exactly as before while the pool
 * as a whole moves at pool speed. API-key mode has one seat and one clock.
 */
export interface SeatPacingState {
  /** When the seat's last request STARTED (feeds the inter-request floor). */
  lastRequestTime: number;
}

export class PacingRegistry {
  private readonly seats = new Map<string, SeatPacingState>();

  /** The seat's clocks, created at zero on first sight (a fresh seat is never paced). */
  seat(key: string): SeatPacingState {
    let s = this.seats.get(key);
    if (!s) {
      s = { lastRequestTime: 0 };
      this.seats.set(key, s);
    }
    return s;
  }

  /** Seats the registry has seen, for tests and status. */
  keys(): string[] {
    return [...this.seats.keys()];
  }
}
