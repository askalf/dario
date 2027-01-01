/**
 * Named keys — one credential per developer on a shared dario (dario#1318).
 *
 * A team runs one proxy for several people. `DARIO_API_KEY` is one secret for
 * all of them, so nothing says whose traffic is whose except an
 * `x-dario-consumer` header any client can set to anything. A named key ties
 * attribution to the credential: the request authenticated with alice's key
 * IS alice's, in `/analytics`, in the ledger, on every log line.
 *
 * What a key can carry, all optional:
 *   seat     the pool account this key's traffic prefers. Honoured when that
 *            seat is eligible; otherwise the request routes like any other,
 *            and failover mid-request is unchanged. A developer's key can
 *            ride the developer's own subscription without anyone else's
 *            requests landing on it.
 *   models   an allowlist; a request for any other model is refused (403)
 *            before anything goes upstream.
 *   expires  after which the key is refused like a revoked one.
 *
 * Storage is one file, `~/.dario/keys.json`, mode 0600, holding hashes and
 * never secrets: the secret is printed once at creation and is not
 * recoverable. The running proxy re-reads the file when its mtime moves, so
 * `dario keys create` and the admin API's `/admin/keys` both take effect on
 * the next request with no restart.
 *
 * The wire is untouched. dario already replaces the inbound key with the
 * seat's own bearer before upstream, so a named key changes what dario
 * knows, not what Anthropic sees — passthrough stays byte-identical.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const KEYS_VERSION = 1;
export const KEY_PREFIX = 'dk_';
/** Same charset as a pool alias — a key name is printed next to one. */
export const KEY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_\-.]{0,63}$/;
export const KEYS_FLUSH_DELAY_MS = 3_000;
const SECRET_BYTES = 24;

/**
 * The effort levels a named key may carry as its default: the wire-valid set,
 * and nothing that means "ask the client" (`client`) or names a client mode
 * (`ultracode`). Applied per request when the request named no effort itself.
 */
export type KeyEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const KEY_EFFORT_VALUES: ReadonlyArray<KeyEffort> = ['low', 'medium', 'high', 'xhigh', 'max'];
export function isKeyEffort(v: unknown): v is KeyEffort {
  return typeof v === 'string' && (KEY_EFFORT_VALUES as ReadonlyArray<string>).includes(v);
}

export interface KeyRecord {
  /** Stable short id (8 hex), for logs and rotation; never the secret. */
  id: string;
  name: string;
  /** sha256 hex of the secret. */
  hash: string;
  /** ISO timestamp. */
  created: string;
  /** ISO timestamp of the last request this key authenticated. */
  lastUsed?: string;
  /** Refused, kept for the record. `dario keys revoke` sets it; `list` shows it. */
  disabled?: boolean;
  /** ISO timestamp; refused after. */
  expires?: string;
  /** Preferred pool seat alias. */
  seat?: string;
  /** Model allowlist: exact ids, or patterns where `*` stands for any run of characters. Empty / absent = any model. */
  models?: string[];
  /** Daily caps, UTC day, enforced from the ledger (dario#1318 follow-up). Absent = unlimited. */
  budget?: KeyBudget;
  /**
   * Default effort for this key's requests when the request names none itself
   * (no model-name suffix, no effort field in the body). Absent = the proxy's
   * usual resolution. The operator's --effort pin still wins over it.
   */
  effort?: KeyEffort;
  /**
   * Keep what this key's requests said and what came back (transcripts.ts).
   * Absent = nothing is kept, and only `dario keys transcript` can set it.
   */
  transcript?: boolean;
  /**
   * Refuse this key's requests that carry no Claude Code billing line
   * (claude-code-only.ts, dario#2039). Against a tool that picked the key up
   * by accident, not access control. Absent = any client.
   */
  claudeCodeOnly?: boolean;
}

/**
 * A key's daily budget. Both caps are per UTC day and both are read from the
 * ledger's per-consumer rows at request time, so they survive a restart and
 * every dollar can be traced to `dario usage --by-key`. `usdPerDay` is the
 * API-equivalent price of the key's traffic (covered + metered); `tokensPerDay`
 * counts every token the key sent or received, cache reads included.
 */
export interface KeyBudget {
  usdPerDay?: number;
  tokensPerDay?: number;
}

/** What the ledger says a key has used today; the budget is compared against this. */
export interface KeyBudgetUsage {
  usd: number;
  tokens: number;
  requests: number;
}

export interface KeyBudgetVerdict {
  over: boolean;
  /** Which cap tripped first. */
  reason: 'usd' | 'tokens' | null;
  /** Completed rows only — what the ledger has. */
  usage: KeyBudgetUsage;
  /** Requests admitted and not yet completed when this verdict was made, and what was reserved for them. */
  inflight: KeyBudgetReservation;
  /** `usage` plus the in-flight reservations — what `over` was decided on. */
  projected: KeyBudgetUsage;
  budget: KeyBudget;
  /** Epoch ms of the next UTC midnight — when the day's counters reset. */
  resetAt: number;
  /** Seconds until asking again can help: to the reset, or a few when only requests in flight are in the way. */
  retryAfterSec: number;
}

/**
 * What a request is charged against the budget while it is in flight: an
 * UPPER BOUND on what it can cost, so a burst of admitted requests can never
 * complete for more than the cap plus one request. The ledger prices a
 * request only once its response is in; until then what dario will SEND
 * bounds both sides. Prompt: the client's body plus whatever the template
 * adds (system prompt, tool definitions), at BUDGET_BYTES_PER_TOKEN bytes per
 * token, priced as cache-create — the highest input-side rate, so any mix of
 * input, cache-read and cache-create tokens (all of which are prompt tokens,
 * and so all inside this byte count) costs no more. Output: the max_tokens
 * dario will put on the wire (the template's default when it pins one, the
 * client's when it does not; BUDGET_DEFAULT_MAX_TOKENS when nothing is set),
 * at the output rate — thinking is billed as output and lives under the same
 * cap. Tokens reserve the same two counts.
 */
export interface KeyBudgetReservation {
  count: number;
  usd: number;
  tokens: number;
}

/** A conservative bytes-per-token for the reservation: prose is ~4, code and CJK are lower. */
export const BUDGET_BYTES_PER_TOKEN = 3;
/** Reserved output when the client sends no max_tokens / max_completion_tokens / max_output_tokens. */
export const BUDGET_DEFAULT_MAX_TOKENS = 8_192;
/** The most output a reservation counts: far past what a model writes, and small enough to be added to a key's other reservations and taken off again exactly. */
export const BUDGET_MOST_TOKENS = 1e12;

/** How soon to ask again when the day's use is under the cap and what is reserved for requests in flight is not. */
export const BUDGET_INFLIGHT_RETRY_SEC = 5;

export const EMPTY_RESERVATION: KeyBudgetReservation = { count: 0, usd: 0, tokens: 0 };

/**
 * The reservation for one request, from what is known before it is sent.
 * `priceOf` is analytics' costOfTokensFailClosed on the proxy path, injected
 * so this module stays free of the pricing table (the ledger injects the same
 * way). `model` is what the request will be billed as; when routing could
 * still bill it as one of several, pass them all and the costliest prices it.
 */
export function requestBudgetReservation(
  model: string | readonly string[],
  bodyBytes: number,
  maxTokens: number | null | undefined,
  priceOf: (model: string, atMs: number, cell: { requests: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreateTokens: number; cacheCreate1hTokens?: number }) => number,
  now: number = Date.now(),
  /** Bytes dario adds to the prompt beyond the client's body (the template's system prompt and tools). */
  extraPromptBytes: number = 0,
): KeyBudgetReservation {
  const inputTokens = Math.ceil((Math.max(0, bodyBytes) + Math.max(0, extraPromptBytes)) / BUDGET_BYTES_PER_TOKEN);
  const outputTokens = Number.isFinite(maxTokens as number) && (maxTokens as number) > 0 ? Math.min(Math.ceil(maxTokens as number), BUDGET_MOST_TOKENS) : BUDGET_DEFAULT_MAX_TOKENS;
  // The whole prompt as a one-hour cache write: the costliest bucket a prompt token can land in.
  const cell = { requests: 1, inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheCreateTokens: inputTokens, cacheCreate1hTokens: inputTokens };
  const models = typeof model === 'string' ? [model] : model.length > 0 ? model : [''];
  const usd = Math.max(...models.map((m) => priceOf(m, now, cell)));
  return { count: 1, usd: Number.isFinite(usd) ? usd : 0, tokens: inputTokens + outputTokens };
}

/**
 * A reservation no larger than the budget it is held against. More would hold nothing more, and a
 * number too large to add exactly would take the key's other holds with it when it is given back.
 */
export function holdWithin(budget: KeyBudget, r: KeyBudgetReservation): KeyBudgetReservation {
  return { count: r.count, usd: Math.min(r.usd, budget.usdPerDay ?? 0), tokens: Math.min(r.tokens, budget.tokensPerDay ?? 0) };
}

export function addReservation(a: KeyBudgetReservation, b: KeyBudgetReservation): KeyBudgetReservation {
  return { count: a.count + b.count, usd: a.usd + b.usd, tokens: a.tokens + b.tokens };
}

export function subtractReservation(a: KeyBudgetReservation, b: KeyBudgetReservation): KeyBudgetReservation {
  const count = Math.max(0, a.count - b.count);
  return count === 0 ? { ...EMPTY_RESERVATION } : { count, usd: Math.max(0, a.usd - b.usd), tokens: Math.max(0, a.tokens - b.tokens) };
}

/** Throws on a cap that is not a positive finite number; returns undefined when neither cap is set. */
export function normalizeBudget(b: KeyBudget | null | undefined): KeyBudget | undefined {
  if (!b) return undefined;
  const out: KeyBudget = {};
  if (b.usdPerDay !== undefined && b.usdPerDay !== null) {
    if (!Number.isFinite(b.usdPerDay) || b.usdPerDay <= 0) throw new Error('budget: usdPerDay must be a positive number');
    out.usdPerDay = Math.round(b.usdPerDay * 100) / 100;
  }
  if (b.tokensPerDay !== undefined && b.tokensPerDay !== null) {
    if (!Number.isFinite(b.tokensPerDay) || b.tokensPerDay <= 0) throw new Error('budget: tokensPerDay must be a positive number');
    out.tokensPerDay = Math.round(b.tokensPerDay);
  }
  return out.usdPerDay === undefined && out.tokensPerDay === undefined ? undefined : out;
}

/** `$5`, `5`, `5.00`, `$5/day`, `5/d` → dollars per day; null when unparseable. */
export function parseUsdBudget(value: string): number | null {
  const m = /^\$?\s*(\d+(?:\.\d{1,2})?)\s*(?:\/\s*(?:day|d))?$/i.exec(value.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** `250000`, `250k`, `2M`, `1.5m/day` → tokens per day (integer); null when unparseable. */
export function parseTokenBudget(value: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*([kKmM]?)\s*(?:tok(?:ens)?)?\s*(?:\/\s*(?:day|d))?$/.exec(value.trim());
  if (!m) return null;
  const mult = m[2]?.toLowerCase() === 'k' ? 1_000 : m[2]?.toLowerCase() === 'm' ? 1_000_000 : 1;
  const n = Math.round(Number(m[1]) * mult);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** `{ usdPerDay: 5, tokensPerDay: 2_000_000 }` → `$5/day · 2.0M tok/day`; `-` for none. */
export function formatBudget(b: KeyBudget | null | undefined): string {
  if (!b || (b.usdPerDay === undefined && b.tokensPerDay === undefined)) return '-';
  const parts: string[] = [];
  if (b.usdPerDay !== undefined) parts.push(`$${b.usdPerDay % 1 === 0 ? b.usdPerDay : b.usdPerDay.toFixed(2)}/day`);
  if (b.tokensPerDay !== undefined) {
    const t = b.tokensPerDay;
    const s = t >= 1_000_000 ? `${(t / 1_000_000).toFixed(t % 1_000_000 === 0 ? 0 : 1)}M` : t >= 1_000 ? `${(t / 1_000).toFixed(t % 1_000 === 0 ? 0 : 1)}k` : String(t);
    parts.push(`${s} tok/day`);
  }
  return parts.join(' · ');
}

/** Next UTC midnight after `now`, epoch ms. */
export function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/**
 * Over or under, given what the ledger has counted for the key today AND what
 * is reserved for the requests already admitted but not yet completed. The
 * ledger only knows a request once its response is in, so a burst of N
 * simultaneous requests would all read the same completed total and all
 * pass; every in-flight request is therefore held at its reservation — an
 * upper bound on its cost (requestBudgetReservation) — until it completes.
 * A request is admitted while completed + reserved is under the cap, so the
 * most a key can complete in a day is the cap plus ONE request, whatever the
 * burst size or the size of the requests in it. `retryAfterSec` is the time
 * to the UTC day boundary, when the counters reset, unless it is only the
 * reservations that reach the cap: those go as their requests end.
 */
export function budgetVerdict(budget: KeyBudget, usage: KeyBudgetUsage, now: number = Date.now(), inflight: KeyBudgetReservation = EMPTY_RESERVATION): KeyBudgetVerdict {
  const resetAt = nextUtcMidnight(now);
  const projected: KeyBudgetUsage = { usd: usage.usd + inflight.usd, tokens: usage.tokens + inflight.tokens, requests: usage.requests + inflight.count };
  let reason: KeyBudgetVerdict['reason'] = null;
  if (budget.usdPerDay !== undefined && projected.usd >= budget.usdPerDay) reason = 'usd';
  else if (budget.tokensPerDay !== undefined && projected.tokens >= budget.tokensPerDay) reason = 'tokens';
  const spent = (budget.usdPerDay !== undefined && usage.usd >= budget.usdPerDay) || (budget.tokensPerDay !== undefined && usage.tokens >= budget.tokensPerDay);
  const toReset = Math.max(1, Math.ceil((resetAt - now) / 1000));
  return { over: reason !== null, reason, usage, inflight, projected, budget, resetAt, retryAfterSec: reason === null || spent ? toReset : Math.min(toReset, BUDGET_INFLIGHT_RETRY_SEC) };
}

/** The response headers a budgeted key's request carries, served or refused. */
export function budgetHeaders(v: KeyBudgetVerdict, keyName: string): Record<string, string> {
  const h: Record<string, string> = { 'x-dario-budget-key': keyName, 'x-dario-budget-resets-at': new Date(v.resetAt).toISOString(), 'x-dario-budget-inflight': String(v.inflight.count) };
  if (v.budget.usdPerDay !== undefined) {
    h['x-dario-budget-usd'] = String(v.budget.usdPerDay);
    h['x-dario-budget-used-usd'] = v.usage.usd.toFixed(4);
  }
  if (v.budget.tokensPerDay !== undefined) {
    h['x-dario-budget-tokens'] = String(v.budget.tokensPerDay);
    h['x-dario-budget-used-tokens'] = String(v.usage.tokens);
  }
  return h;
}

/** Replace (or clear, with null) a key's budget. Null result: no such key. */
export function setKeyBudget(file: KeysFile, name: string, budget: KeyBudget | null): KeyRecord | null {
  const k = file.keys.find((x) => x.name === name);
  if (!k) return null;
  const normalized = normalizeBudget(budget);
  if (normalized) k.budget = normalized; else delete k.budget;
  return k;
}

/** Set or clear a key's default effort. Returns null when there is no such key; throws on a level outside KEY_EFFORT_VALUES. */
export function setKeyEffort(file: KeysFile, name: string, effort: KeyEffort | string | null): KeyRecord | null {
  const k = file.keys.find((x) => x.name === name);
  if (!k) return null;
  if (effort === null || effort === undefined || effort === '') { delete k.effort; return k; }
  if (!isKeyEffort(effort)) throw new Error(`invalid effort "${effort}": one of ${KEY_EFFORT_VALUES.join(', ')}`);
  k.effort = effort;
  return k;
}

/** Replace a key's model allowlist, or clear it (any model) with null or an empty list. Returns null when there is no such key. */
export function setKeyModels(file: KeysFile, name: string, models: readonly string[] | null): KeyRecord | null {
  const k = file.keys.find((x) => x.name === name);
  if (!k) return null;
  const list = (models ?? []).map((m) => m.trim()).filter(Boolean);
  if (list.length > 0) k.models = list; else delete k.models;
  return k;
}

/** Turn a key's Claude-Code-only guard on or off. Returns null when there is no such key. */
export function setKeyClaudeCodeOnly(file: KeysFile, name: string, on: boolean): KeyRecord | null {
  const k = file.keys.find((x) => x.name === name);
  if (!k) return null;
  if (on) k.claudeCodeOnly = true; else delete k.claudeCodeOnly;
  return k;
}

/** Arm or disarm a key's transcripts. Returns null when there is no such key. */
export function setKeyTranscript(file: KeysFile, name: string, on: boolean): KeyRecord | null {
  const k = file.keys.find((x) => x.name === name);
  if (!k) return null;
  if (on) k.transcript = true; else delete k.transcript;
  return k;
}

export interface KeysFile {
  version: number;
  keys: KeyRecord[];
}

export function keysPathFor(home: string = homedir()): string {
  return join(home, '.dario', 'keys.json');
}

export function resolveKeysPath(env: NodeJS.ProcessEnv = process.env): string {
  const p = env['DARIO_KEYS_PATH'];
  return typeof p === 'string' && p.trim().length > 0 ? p.trim() : keysPathFor();
}

/**
 * sha256, not a slow KDF, on purpose: a key is 24 bytes from `randomBytes`
 * (192 bits of entropy), never a human-chosen password, so a guess is not
 * a threat a KDF could slow down, and this hash runs once per request on the
 * hot path. This is how GitHub and Stripe store their API tokens.
 * (CodeQL's js/insufficient-password-hash fires on the x-api-key source and
 * is dismissed as a false positive for exactly this reason.)
 */
export function hashKey(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/** `dk_` + 48 hex characters. The prefix lets a reject log say "a named key" without the value. */
export function mintSecret(): string {
  return KEY_PREFIX + randomBytes(SECRET_BYTES).toString('hex');
}

export function looksLikeNamedKey(value: string | undefined): boolean {
  return typeof value === 'string' && value.startsWith(KEY_PREFIX);
}

export function emptyKeysFile(): KeysFile {
  return { version: KEYS_VERSION, keys: [] };
}

const isIso = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));

/**
 * Parse a keys file's text, keeping only well-formed records. A file that is
 * not a keys file at all throws; the caller decides whether to move it aside.
 */
export function parseKeysFile(text: string): KeysFile {
  const raw = JSON.parse(text) as Partial<KeysFile>;
  if (!raw || typeof raw !== 'object' || raw.version !== KEYS_VERSION || !Array.isArray(raw.keys)) {
    throw new Error('not a dario keys file');
  }
  const keys: KeyRecord[] = [];
  const seen = new Set<string>();
  for (const k of raw.keys as Partial<KeyRecord>[]) {
    if (!k || typeof k !== 'object') continue;
    if (typeof k.name !== 'string' || !KEY_NAME_RE.test(k.name) || seen.has(k.name)) continue;
    if (typeof k.hash !== 'string' || !/^[0-9a-f]{64}$/.test(k.hash)) continue;
    if (typeof k.id !== 'string' || !/^[0-9a-f]{8}$/.test(k.id)) continue;
    const rec: KeyRecord = { id: k.id, name: k.name, hash: k.hash, created: isIso(k.created) ? k.created : new Date(0).toISOString() };
    if (isIso(k.lastUsed)) rec.lastUsed = k.lastUsed;
    if (k.disabled === true) rec.disabled = true;
    if (isIso(k.expires)) rec.expires = k.expires;
    if (typeof k.seat === 'string' && KEY_NAME_RE.test(k.seat)) rec.seat = k.seat;
    if (Array.isArray(k.models)) {
      const models = k.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim());
      if (models.length > 0) rec.models = models;
    }
    // Daily caps (dario#1318 follow-up): kept only when they parse as positive numbers.
    if (k.budget && typeof k.budget === 'object') {
      const b = k.budget as Partial<KeyBudget>;
      try {
        const budget = normalizeBudget({ usdPerDay: typeof b.usdPerDay === 'number' ? b.usdPerDay : undefined, tokensPerDay: typeof b.tokensPerDay === 'number' ? b.tokensPerDay : undefined });
        if (budget) rec.budget = budget;
      } catch { /* a malformed cap is dropped, never a reason to refuse the whole file */ }
    }
    // A default effort outside the wire-valid set is dropped, like a malformed cap.
    if (isKeyEffort(k.effort)) rec.effort = k.effort;
    // Only a real true arms it: a key must never start keeping text by accident.
    if (k.transcript === true) rec.transcript = true;
    if (k.claudeCodeOnly === true) rec.claudeCodeOnly = true;
    seen.add(rec.name);
    keys.push(rec);
  }
  return { version: KEYS_VERSION, keys };
}

/** Missing file → empty. Unreadable or malformed → throws (never silently empty: that would "revoke" everyone). */
export function readKeysFile(path: string): KeysFile {
  if (!existsSync(path)) return emptyKeysFile();
  return parseKeysFile(readFileSync(path, 'utf8'));
}

/** Atomic, 0600, parent 0700 — the same primitive config.json uses. */
export function writeKeysFile(path: string, file: KeysFile): void {
  const parent = dirname(path);
  if (!existsSync(parent)) mkdirSync(parent, { recursive: true, mode: 0o700 });
  const json = JSON.stringify({ version: KEYS_VERSION, keys: file.keys }, null, 2) + '\n';
  const tmp = `${path}.tmp.${process.pid}.${Date.now()}`;
  try {
    writeFileSync(tmp, json, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export interface CreateKeyOptions {
  seat?: string;
  models?: string[];
  /** Daily caps; see KeyBudget. */
  budget?: KeyBudget;
  /** Absolute expiry, epoch ms. */
  expiresAt?: number;
  /** Default effort; one of KEY_EFFORT_VALUES, validated. */
  effort?: string;
  /** Refuse requests without a Claude Code billing line; see KeyRecord.claudeCodeOnly. */
  claudeCodeOnly?: boolean;
  now?: number;
}

function newId(existing: KeysFile): string {
  for (;;) {
    const id = randomBytes(4).toString('hex');
    if (!existing.keys.some((k) => k.id === id)) return id;
  }
}

/** Mint a key. Returns the record (stored) and the secret (shown once). Mutates `file`. */
export function createKey(file: KeysFile, name: string, opts: CreateKeyOptions = {}): { record: KeyRecord; secret: string } {
  const trimmed = name.trim();
  if (!KEY_NAME_RE.test(trimmed)) throw new Error(`invalid key name "${name}": letters, digits, _ - . only, up to 64, starting with a letter or digit`);
  if (file.keys.some((k) => k.name === trimmed)) throw new Error(`a key named "${trimmed}" already exists (rotate it, or pick another name)`);
  if (opts.seat !== undefined && !KEY_NAME_RE.test(opts.seat)) throw new Error(`invalid seat alias "${opts.seat}"`);
  const secret = mintSecret();
  const record: KeyRecord = { id: newId(file), name: trimmed, hash: hashKey(secret), created: new Date(opts.now ?? Date.now()).toISOString() };
  if (opts.seat) record.seat = opts.seat;
  if (opts.models && opts.models.length > 0) record.models = opts.models.map((m) => m.trim()).filter(Boolean);
  const budget = normalizeBudget(opts.budget);
  if (budget) record.budget = budget;
  if (opts.effort !== undefined && opts.effort !== '') {
    if (!isKeyEffort(opts.effort)) throw new Error(`invalid effort "${opts.effort}": one of ${KEY_EFFORT_VALUES.join(', ')}`);
    record.effort = opts.effort;
  }
  if (opts.claudeCodeOnly === true) record.claudeCodeOnly = true;
  if (opts.expiresAt !== undefined) {
    if (!Number.isFinite(opts.expiresAt) || opts.expiresAt <= (opts.now ?? Date.now())) throw new Error('expiry must be in the future');
    record.expires = new Date(opts.expiresAt).toISOString();
  }
  file.keys.push(record);
  return { record, secret };
}

/** Mark a key refused. Returns false when there is no such key. The record stays, for the list. */
export function revokeKey(file: KeysFile, name: string): boolean {
  const k = file.keys.find((x) => x.name === name);
  if (!k) return false;
  k.disabled = true;
  return true;
}

/** Forget a key entirely (list no longer shows it). */
export function deleteKey(file: KeysFile, name: string): boolean {
  const i = file.keys.findIndex((x) => x.name === name);
  if (i < 0) return false;
  file.keys.splice(i, 1);
  return true;
}

/** New secret, same name, seat, models and expiry; the old secret stops working at once. */
export function rotateKey(file: KeysFile, name: string, now: number = Date.now()): { record: KeyRecord; secret: string } | null {
  const k = file.keys.find((x) => x.name === name);
  if (!k) return null;
  const secret = mintSecret();
  k.hash = hashKey(secret);
  k.created = new Date(now).toISOString();
  delete k.lastUsed;
  delete k.disabled;
  return { record: k, secret };
}

export function keyIsUsable(k: KeyRecord, now: number = Date.now()): boolean {
  if (k.disabled) return false;
  if (k.expires && Date.parse(k.expires) <= now) return false;
  return true;
}

/**
 * The record a presented secret belongs to, or null. Compares hashes in
 * constant time, every record every time, so a miss takes as long as a hit
 * and neither the count of keys nor which one matched leaks through timing.
 * A disabled or expired key matches nothing — the caller cannot tell it from
 * a wrong secret, on purpose.
 */
export function matchKey(file: KeysFile, provided: string, now: number = Date.now()): KeyRecord | null {
  if (typeof provided !== 'string' || provided.length === 0) return null;
  const h = Buffer.from(hashKey(provided), 'hex');
  let found: KeyRecord | null = null;
  for (const k of file.keys) {
    const stored = Buffer.from(k.hash, 'hex');
    if (stored.length === h.length && timingSafeEqual(stored, h) && keyIsUsable(k, now)) found = k;
  }
  return found;
}

/**
 * Whether `model` fits `pattern`: an exact id, or one where each `*` stands for any run of
 * characters, the empty run included (`claude-opus*`, `gpt-*-astra*`). The whole id must fit, not
 * just a part of it. Both are compared as given; keyAllowsModel lowercases them. Pure.
 */
export function modelPatternMatches(pattern: string, model: string): boolean {
  const parts = pattern.split('*');
  if (parts.length === 1) return model === pattern;
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (!model.startsWith(first)) return false;
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    const found = model.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return model.length - last.length >= at && model.endsWith(last);
}

/** `models` entries are exact ids, or patterns with `*` (modelPatternMatches); case-insensitive. Absent list = any model. */
export function keyAllowsModel(k: Pick<KeyRecord, 'models'>, model: string | null | undefined): boolean {
  if (!k.models || k.models.length === 0) return true;
  const m = (model ?? '').toLowerCase();
  for (const entry of k.models) {
    if (modelPatternMatches(entry.toLowerCase(), m)) return true;
  }
  return false;
}

/** What `dario keys list` and `GET /admin/keys` show: everything but the hash. */
export interface KeyPublic {
  id: string;
  name: string;
  created: string;
  last_used: string | null;
  status: 'active' | 'revoked' | 'expired';
  expires: string | null;
  seat: string | null;
  models: string[];
  /** Daily caps, or null when the key has none. */
  budget: { usd_per_day: number | null; tokens_per_day: number | null } | null;
  /** Default effort, or null when the key has none. */
  effort: KeyEffort | null;
  /** Whether this key's requests are kept as transcripts. */
  transcript: boolean;
  /** Whether this key refuses requests that are not Claude Code's. */
  claude_code_only: boolean;
}

export function publicKey(k: KeyRecord, now: number = Date.now()): KeyPublic {
  const status: KeyPublic['status'] = k.disabled ? 'revoked' : k.expires && Date.parse(k.expires) <= now ? 'expired' : 'active';
  const budget = k.budget ? { usd_per_day: k.budget.usdPerDay ?? null, tokens_per_day: k.budget.tokensPerDay ?? null } : null;
  return { id: k.id, name: k.name, created: k.created, last_used: k.lastUsed ?? null, status, expires: k.expires ?? null, seat: k.seat ?? null, budget, effort: k.effort ?? null, transcript: k.transcript === true, claude_code_only: k.claudeCodeOnly === true, models: k.models ?? [] };
}

/** `--expires=30d` / `12h` / `2026-12-31` → epoch ms, or null when unparseable. */
export function parseExpiry(value: string, now: number = Date.now()): number | null {
  const v = value.trim();
  const rel = /^(\d+)([hdw])$/i.exec(v);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const ms = unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : 7 * 86_400_000;
    return n > 0 ? now + n * ms : null;
  }
  const abs = Date.parse(v);
  return Number.isNaN(abs) ? null : abs;
}

/**
 * A unix socket bound to one named key: a request that arrives on it IS that
 * key's, with no secret on the wire and none on the caller's disk. Who may
 * connect is decided by the filesystem (the socket's directory and mode), so
 * a caller that must not hold a credential, such as a CI job running code it
 * did not write, never has one to leak. A header on the socket names no
 * other key: the socket decides.
 */
export interface KeySocket {
  /** Absolute path of the socket file. */
  path: string;
  /** The named key every request on it is. */
  key: string;
}

/** `<absolute path>=<key name>` (`--key-socket`, `DARIO_KEY_SOCKETS`), or null when malformed. */
export function parseKeySocketSpec(spec: string): KeySocket | null {
  const i = spec.lastIndexOf('=');
  if (i <= 0) return null;
  const path = spec.slice(0, i);
  const key = spec.slice(i + 1);
  if (!path.startsWith('/') || path.includes('\0') || !KEY_NAME_RE.test(key)) return null;
  return { path, key };
}

/**
 * The proxy's live view of the file. Reloads when the file's mtime moves (a
 * stat per auth — the cost of "no restart"), records last-used with a
 * debounced write that re-reads first so it never clobbers an edit the CLI
 * made in between.
 */
export class KeyStore {
  private file: KeysFile = emptyKeysFile();
  private mtimeMs = -1;
  private loadError: string | null = null;
  private dirtyLastUsed = new Map<string, string>();
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(readonly path: string) {}

  /** Read the file now. A malformed file is reported and leaves the last good state in place. */
  load(): void {
    let mtime = -1;
    try { mtime = statSync(this.path).mtimeMs; } catch { mtime = -1; }
    if (mtime === this.mtimeMs) return;
    try {
      this.file = readKeysFile(this.path);
      this.loadError = null;
    } catch (err) {
      this.loadError = err instanceof Error ? err.message : String(err);
    }
    this.mtimeMs = mtime;
  }

  get error(): string | null { return this.loadError; }

  size(): number { return this.file.keys.length; }

  list(now: number = Date.now()): KeyPublic[] {
    this.load();
    return this.file.keys.map((k) => publicKey(k, now));
  }

  /** The record a request's credential names, or null. Reloads first when the file moved. */
  match(provided: string | undefined, now: number = Date.now()): KeyRecord | null {
    this.load();
    if (!provided || this.file.keys.length === 0) return null;
    return matchKey(this.file, provided, now);
  }

  /**
   * The usable record named `name`, or null (unknown, revoked or expired).
   * For a key socket, where the connection names the key and no secret is
   * presented. Reloads first when the file moved.
   */
  byName(name: string, now: number = Date.now()): KeyRecord | null {
    this.load();
    const k = this.file.keys.find((r) => r.name === name);
    return k && keyIsUsable(k, now) ? k : null;
  }

  /** Note a use; written to disk after a quiet moment. */
  touch(k: KeyRecord, now: number = Date.now()): void {
    const iso = new Date(now).toISOString();
    k.lastUsed = iso;
    this.dirtyLastUsed.set(k.id, iso);
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => { this.flushTimer = null; this.flush(); }, KEYS_FLUSH_DELAY_MS);
      this.flushTimer.unref?.();
    }
  }

  /** Apply a mutation to the file on disk (re-read first), then adopt it. */
  mutate<T>(fn: (file: KeysFile) => T): T {
    const current = readKeysFile(this.path);
    const out = fn(current);
    writeKeysFile(this.path, current);
    this.file = current;
    try { this.mtimeMs = statSync(this.path).mtimeMs; } catch { this.mtimeMs = -1; }
    return out;
  }

  /**
   * Like mutate, but the file is written only when the change found what it edits in the file as
   * read: a change that returns null or undefined leaves the file unwritten. Like mutate, it holds
   * no lock across processes, so two commands that edit the keys file at the same moment leave
   * the later one's write.
   */
  mutateFound<T>(fn: (file: KeysFile) => T | null | undefined): T | null {
    const current = readKeysFile(this.path);
    const out = fn(current);
    if (out === null || out === undefined) return null;
    writeKeysFile(this.path, current);
    this.file = current;
    try { this.mtimeMs = statSync(this.path).mtimeMs; } catch { this.mtimeMs = -1; }
    return out;
  }

  /** Persist pending last-used stamps. Safe to call at any time; a no-op when nothing is pending. */
  flush(): void {
    if (this.dirtyLastUsed.size === 0) return;
    const pending = new Map(this.dirtyLastUsed);
    this.dirtyLastUsed.clear();
    try {
      this.mutate((file) => {
        for (const k of file.keys) {
          const iso = pending.get(k.id);
          if (iso && (!k.lastUsed || Date.parse(iso) > Date.parse(k.lastUsed))) k.lastUsed = iso;
        }
      });
    } catch (err) {
      // The stamp is a convenience; losing it is not worth failing a request over.
      console.error(`[dario] keys: could not record last-used: ${err instanceof Error ? err.message : err}`);
    }
  }

  close(): void {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    this.flush();
  }
}
