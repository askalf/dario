/**
 * The ledger — what the traffic dario has served would have cost on the
 * metered API, kept across restarts.
 *
 * /analytics is a rolling in-memory window: it forgets on every restart and
 * caps at 10k records, so the one number a subscription user actually wants
 * — "what has this saved me" — was never answerable past the last few hours.
 * The ledger keeps one small row per (UTC day, model, bucket): a request
 * count and the four token buckets. It stores no price for a plan's model. Rows
 * are priced at read time through `costOfTokens` at the day's own timestamp, so
 * a pricing correction (#1047, #1048 — both happened) reprices history instead
 * of freezing the wrong number in. An API-key backend has no published table
 * to go back to, so its rows keep what they cost when they were served
 * (`LedgerCell.usd`), under `<backend>:<model>`. The one price that depends on a single
 * request, a model's long-prompt row, is kept by filing those requests under
 * the model's `[long]` key (analytics' pricingModelForRequest).
 *
 * Two buckets per row. `covered` is traffic a subscription paid for — the
 * API-equivalent cost of that is the headline, the invoice that never
 * arrived. `metered` is traffic billed per token anyway (an API key, or
 * Anthropic's paid `extra_usage` overage) — that money was spent, and it is
 * reported separately rather than counted as saved. Only 2xx responses
 * count: a 429 carries no tokens and a 5xx bills nothing.
 *
 * On disk: `~/.dario/ledger.json` for the default port, `ledger-<port>.json`
 * for any other, so two instances sharing a home (the box's live-test rig
 * runs one on :3999 next to production) do not overwrite each other's file.
 * Writes are debounced and durable (`durableWriteFile`); the shutdown hook
 * flushes what the debounce still holds, so at most the last few seconds
 * before a SIGKILL are lost.
 */

import { readFile, mkdir, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { durableWriteFile } from './durable-write.js';
import { billingBucketFromClaim, costOfTokens, hasPublishedRate, pricingModelForRequest, providerOfModel, type PricingProvider, type RequestRecord } from './analytics.js';

export const LEDGER_VERSION = 1;
/** The default proxy port; any other port gets its own ledger file. */
const DEFAULT_PORT = 3456;
/** Days kept before the oldest roll off — two years at one row per model per day. */
export const LEDGER_MAX_DAYS = 730;
/** How long after the last record the file is rewritten. */
export const LEDGER_FLUSH_DELAY_MS = 3_000;

export type LedgerBucket = 'covered' | 'metered';

export interface LedgerCell {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  /**
   * Cache-write tokens INSIDE cacheCreateTokens that went to the one-hour
   * cache, a share and never an addition. They are priced at the one-hour
   * rate. Absent on rows written before the field existed and on rows with
   * none; both read as 0, which prices every write at the five-minute rate.
   */
  cacheCreate1hTokens?: number;
  /**
   * Thinking tokens INSIDE outputTokens, a share and never an addition (the
   * model's reasoning is billed as output). Counted from the usage block the
   * backend returns; rows written before the field existed read as 0.
   */
  thinkingTokens: number;
  /**
   * What the row cost, USD: on rows of an API-key backend only, whose price is
   * the backend's own and was applied as each request was served.
   */
  usd?: number;
  /** Of `requests`, how many had no known price. Their tokens count and `usd` holds nothing for them. */
  unpriced?: number;
  /** Of `requests`, how many the backend did not say the usage of. No tokens and no `usd` are here for them. */
  usageUnknown?: number;
}

/** One API-key backend's share of the ledger. */
export interface LedgerBackendSummary {
  requests: number;
  /** Every token of its requests: input, output, cache reads and writes. */
  tokens: number;
  /** What the requests with a known cost came to, USD. */
  cost: number;
  /** Requests whose price nobody has stated. */
  unpriced: number;
  /** Requests the backend did not say the usage of. */
  usageUnknown: number;
}

export type LedgerRow = Partial<Record<LedgerBucket, LedgerCell>>;

export interface LedgerFile {
  version: number;
  /** ISO timestamp of the first record the ledger ever saw. */
  since: string;
  /** ISO timestamp of the last write. */
  updated: string;
  /** `YYYY-MM-DD` (UTC) → model id → per-bucket totals. */
  days: Record<string, Record<string, LedgerRow>>;
  /**
   * The same rows split by consumer (dario#1318): `YYYY-MM-DD` → consumer →
   * model id → per-bucket totals. Only requests that named a consumer land
   * here (a named key, the `x-dario-consumer` header, or the hashed user
   * id), so the split never claims to sum to `days`. Absent on files from
   * before 6.8 and read as empty.
   */
  consumers?: Record<string, Record<string, Record<string, LedgerRow>>>;
}

/** One consumer's share of the lifetime number. */
export interface LedgerConsumerSummary {
  requests: number;
  /** Of `requests`, how many went to an API-key backend with no known price, and how many it did not say the usage of. */
  unpriced: number;
  usageUnknown: number;
  apiEquivalentCost: number;
  meteredCost: number;
  /** Lifetime tokens, both buckets — what the cost is made of (dario#1318: "100k output can't be $24"; it was the input and cache-write side). */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  /** Of cacheCreateTokens, how many were written to the one-hour cache. */
  cacheCreate1hTokens: number;
  /**
   * Of outputTokens, how many were thinking; and what that thinking would have cost at the model's output rate (both buckets).
   * An API-key backend's rows are in neither: their cost is one sum that does not say what the thinking came to.
   */
  thinkingTokens: number;
  thinkingCost: number;
  recent: { today: number; last7d: number; last30d: number };
  /** `YYYY-MM-DD` of the consumer's most recent counted request. */
  lastDay: string;
  /** Models this consumer used, most requests first. */
  models: string[];
}

export interface LedgerModelSummary {
  provider: PricingProvider | 'backend';
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  /** Of the covered cacheCreateTokens, how many were written to the one-hour cache. */
  cacheCreate1hTokens: number;
  /** Of the covered outputTokens, how many were thinking. */
  thinkingTokens: number;
  /** API-equivalent cost of this model's covered traffic, USD. */
  apiEquivalentCost: number;
  /** What this model's metered traffic cost at list price, USD. */
  meteredCost: number;
}

export interface LedgerSummary {
  /** Where the file lives — so `dario usage` can say what it read. */
  path: string;
  /** The lifetime number split by consumer (named key, header, or hashed user id); empty when nothing named one. */
  perConsumer: Record<string, LedgerConsumerSummary>;
  since: string;
  /** Distinct UTC days with traffic. */
  days: number;
  /** Covered + metered, 2xx only. */
  requests: number;
  /**
   * The headline: what subscription-covered traffic would have been billed
   * on the metered API at today's list prices, USD.
   */
  apiEquivalentCost: number;
  /** What metered traffic (API key, paid overage) actually cost at list price, USD. */
  meteredCost: number;
  /** Covered token totals. `thinking` is the share of `output` that was reasoning, `cacheCreate1h` the share of `cacheCreate` written to the one-hour cache. */
  tokens: { input: number; output: number; cacheRead: number; cacheCreate: number; cacheCreate1h: number; thinking: number };
  /** The part of apiEquivalentCost that paid for thinking: covered thinking tokens at each model's output rate, USD. */
  thinkingCost: number;
  perProvider: Record<PricingProvider, { requests: number; apiEquivalentCost: number }>;
  perModel: Record<string, LedgerModelSummary>;
  /** The API-key backends, by the name each is saved under. Their cost is part of meteredCost. */
  perBackend: Record<string, LedgerBackendSummary>;
  /** apiEquivalentCost over the trailing windows, UTC days. */
  recent: { today: number; last7d: number; last30d: number };
}

export function ledgerPathFor(port: number, home: string = homedir()): string {
  return join(home, '.dario', port === DEFAULT_PORT ? 'ledger.json' : `ledger-${port}.json`);
}

/**
 * `DARIO_LEDGER_PATH` names the file; `DARIO_LEDGER=0` (or `--no-ledger`)
 * turns the ledger off. Off, /analytics reports `lifetime: null` and the
 * usage command says so.
 */
export function resolveLedgerPath(port: number, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env['DARIO_LEDGER_PATH'];
  return explicit && explicit.trim().length > 0 ? explicit.trim() : ledgerPathFor(port);
}

export function ledgerDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return ['0', 'false', 'no', 'off'].includes((env['DARIO_LEDGER'] ?? '').toLowerCase());
}

const emptyCell = (): LedgerCell => ({ requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0, thinkingTokens: 0 });

export function emptyLedger(now: number = Date.now()): LedgerFile {
  const iso = new Date(now).toISOString();
  return { version: LEDGER_VERSION, since: iso, updated: iso, days: {} };
}

/** UTC calendar day of an epoch-ms timestamp. */
export function dayKey(atMs: number): string {
  return new Date(atMs).toISOString().slice(0, 10);
}

/** Noon UTC of a day key — inside any intro window that ends that day. */
function dayMs(day: string): number {
  return Date.parse(`${day}T12:00:00Z`);
}

/**
 * Which bucket a record lands in, or null when it should not be counted.
 * `api` and `extra_usage` are metered; every subscription claim, the codex
 * claim, and an absent claim on a 2xx (stream aborts, api-key mode without
 * the header) are covered — the request was served, and nothing says it was
 * billed per token.
 *
 * `credits` is metered too: the credits rung spends the monthly API credits
 * a Max plan includes, at API rates, from a balance with an end. That is
 * money the plan handed over and the request used up, not a bill that never
 * arrived, so it is reported as spent and never counted as saved.
 */
export function ledgerBucketFor(
  record: Pick<RequestRecord, 'status' | 'claim'> & Partial<Pick<RequestRecord, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheCreateTokens' | 'usageUnknown'>>,
): LedgerBucket | null {
  if (record.status < 200 || record.status >= 300) {
    // An answer the client left (499), or that died part way (502), spent its tokens all the same.
    // What an API-key backend did not say is not known to be nothing.
    const spent = record.usageUnknown === true || (record.inputTokens ?? 0) + (record.outputTokens ?? 0) + (record.cacheReadTokens ?? 0) + (record.cacheCreateTokens ?? 0) > 0;
    if (!spent || (record.status !== 499 && record.status !== 502)) return null;
  }
  const bucket = billingBucketFromClaim(record.claim);
  return bucket === 'api' || bucket === 'extra_usage' || bucket === 'credits' ? 'metered' : 'covered';
}

/** What a cell cost: kept on a backend's row, and from the price list on every other. */
function costOfCell(model: string, at: number, cell: LedgerCell): number {
  return cell.usd ?? costOfTokens(model, at, cell);
}

/** What a cell's thinking cost. A backend's row keeps one sum, which does not say. */
function thinkingCostOfCell(model: string, at: number, cell: LedgerCell): number {
  return cell.usd === undefined ? costOfTokens(model, at, thinkingOnly(cell)) : 0;
}

const tokensOfCell = (c: LedgerCell): number => c.inputTokens + c.outputTokens + c.cacheReadTokens + c.cacheCreateTokens;

function isCell(v: unknown): v is LedgerCell {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  return ['requests', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreateTokens']
    .every((k) => typeof c[k] === 'number' && Number.isFinite(c[k] as number) && (c[k] as number) >= 0);
}

/**
 * A cell as read from disk, with the fields added after the file was written
 * filled in: `thinkingTokens` is 0 on rows older than the field (and never
 * above the output count it is a share of). `cacheCreate1hTokens` is kept
 * only when it is a positive number, and never above the cache writes it is
 * a share of.
 */
function cleanCell(c: LedgerCell): LedgerCell {
  const raw = (c as Partial<LedgerCell>).thinkingTokens;
  const thinking = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.min(raw, c.outputTokens) : 0;
  const raw1h = (c as Partial<LedgerCell>).cacheCreate1hTokens;
  const write1h = typeof raw1h === 'number' && Number.isFinite(raw1h) && raw1h > 0 ? Math.min(raw1h, c.cacheCreateTokens) : 0;
  const usd = typeof c.usd === 'number' && Number.isFinite(c.usd) && c.usd >= 0 ? c.usd : undefined;
  const part = (n: unknown): number => (typeof n === 'number' && n > 0 ? Math.min(n, c.requests) : 0);
  const [unpriced, usageUnknown] = [part(c.unpriced), part(c.usageUnknown)];
  return { requests: c.requests, inputTokens: c.inputTokens, outputTokens: c.outputTokens,
           cacheReadTokens: c.cacheReadTokens, cacheCreateTokens: c.cacheCreateTokens,
           ...(write1h > 0 ? { cacheCreate1hTokens: write1h } : {}), thinkingTokens: thinking,
           ...(usd !== undefined ? { usd, ...(unpriced > 0 ? { unpriced } : {}), ...(usageUnknown > 0 ? { usageUnknown } : {}) } : {}) };
}

/**
 * A metered cell as read from the file. An older dario that wrote the file in between
 * keeps a backend's row and drops what it cost: its price is unknown then, and never the one of
 * the model a price list falls back to.
 */
function meteredCell(model: string, cell: LedgerCell): LedgerCell {
  const clean = cleanCell(cell);
  return clean.usd === undefined && model.includes(':') && !hasPublishedRate(model) ? { ...clean, usd: 0, unpriced: clean.requests } : clean;
}

/** One record's one-hour cache writes: 0 when absent, and never above its cache writes. */
function oneHourWrites(record: Pick<RequestRecord, 'cacheCreateTokens' | 'cacheCreate1hTokens'>): number {
  const raw = record.cacheCreate1hTokens;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.min(raw, record.cacheCreateTokens) : 0;
}

/**
 * Parse a ledger file's text, keeping only well-formed rows. A file that is
 * not a ledger at all throws; the caller moves it aside and starts fresh.
 */
export function parseLedger(text: string): LedgerFile {
  const raw = JSON.parse(text) as Partial<LedgerFile>;
  if (!raw || typeof raw !== 'object' || raw.version !== LEDGER_VERSION || !raw.days || typeof raw.days !== 'object') {
    throw new Error('not a dario ledger');
  }
  const days: LedgerFile['days'] = {};
  for (const [day, models] of Object.entries(raw.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !models || typeof models !== 'object') continue;
    const clean: Record<string, LedgerRow> = {};
    for (const [model, row] of Object.entries(models as Record<string, LedgerRow>)) {
      if (!row || typeof row !== 'object') continue;
      const r: LedgerRow = {};
      if (isCell(row.covered)) r.covered = cleanCell(row.covered);
      if (isCell(row.metered)) r.metered = meteredCell(model, row.metered);
      if (r.covered || r.metered) clean[model] = r;
    }
    if (Object.keys(clean).length > 0) days[day] = clean;
  }
  const since = typeof raw.since === 'string' && !Number.isNaN(Date.parse(raw.since)) ? raw.since : new Date().toISOString();
  const updated = typeof raw.updated === 'string' && !Number.isNaN(Date.parse(raw.updated)) ? raw.updated : since;
  const file: LedgerFile = { version: LEDGER_VERSION, since, updated, days };
  if (raw.consumers && typeof raw.consumers === 'object') {
    const consumers: NonNullable<LedgerFile['consumers']> = {};
    for (const [day, byConsumer] of Object.entries(raw.consumers)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !byConsumer || typeof byConsumer !== 'object') continue;
      const cleanDay: Record<string, Record<string, LedgerRow>> = {};
      for (const [consumer, models] of Object.entries(byConsumer as Record<string, Record<string, LedgerRow>>)) {
        if (!consumer || !models || typeof models !== 'object') continue;
        const clean: Record<string, LedgerRow> = {};
        for (const [model, row] of Object.entries(models)) {
          if (!row || typeof row !== 'object') continue;
          const r: LedgerRow = {};
          if (isCell(row.covered)) r.covered = cleanCell(row.covered);
          if (isCell(row.metered)) r.metered = meteredCell(model, row.metered);
          if (r.covered || r.metered) clean[model] = r;
        }
        if (Object.keys(clean).length > 0) cleanDay[consumer] = clean;
      }
      if (Object.keys(cleanDay).length > 0) consumers[day] = cleanDay;
    }
    if (Object.keys(consumers).length > 0) file.consumers = consumers;
  }
  return file;
}

function addCell(row: LedgerRow, bucket: LedgerBucket, record: RequestRecord): void {
  const cell = (row[bucket] ??= emptyCell());
  cell.requests += 1;
  cell.inputTokens += record.inputTokens;
  cell.outputTokens += record.outputTokens;
  cell.cacheReadTokens += record.cacheReadTokens;
  cell.cacheCreateTokens += record.cacheCreateTokens;
  const write1h = oneHourWrites(record);
  if (write1h > 0) cell.cacheCreate1hTokens = (cell.cacheCreate1hTokens ?? 0) + write1h;
  const thinking = Number.isFinite(record.thinkingTokens) && record.thinkingTokens > 0 ? record.thinkingTokens : 0;
  cell.thinkingTokens = (cell.thinkingTokens ?? 0) + Math.min(thinking, record.outputTokens);
  if (record.costUsd !== undefined) {
    cell.usd = (cell.usd ?? 0) + (record.costUsd ?? 0);
    if (record.usageUnknown) cell.usageUnknown = (cell.usageUnknown ?? 0) + 1;
    else if (record.costUsd === null) cell.unpriced = (cell.unpriced ?? 0) + 1;
  }
}

/** Add one record's tokens to the file in place. Returns false when it was not counted. */
export function addToLedger(file: LedgerFile, record: RequestRecord): boolean {
  const bucket = ledgerBucketFor(record);
  if (!bucket) return false;
  const day = dayKey(record.timestamp);
  // A model priced by prompt length keeps its long-prompt requests in a row of
  // their own (`claude-haiku-5-5[long]`): a row is a day's sum, and the sum
  // cannot say which of its requests were over the threshold.
  const model = record.costUsd === undefined ? pricingModelForRequest(record.model || 'unknown', record) : record.model;
  const models = (file.days[day] ??= {});
  addCell((models[model] ??= {}), bucket, record);
  if (record.consumer) {
    const byConsumer = ((file.consumers ??= {})[day] ??= {});
    const rows = (byConsumer[record.consumer] ??= {});
    addCell((rows[model] ??= {}), bucket, record);
  }
  if (Date.parse(file.since) > record.timestamp) file.since = new Date(record.timestamp).toISOString();
  pruneLedger(file);
  return true;
}

/** Drop the oldest days past LEDGER_MAX_DAYS, from the per-consumer split too. */
export function pruneLedger(file: LedgerFile, maxDays: number = LEDGER_MAX_DAYS): void {
  const days = Object.keys(file.days).sort();
  for (const day of days.slice(0, Math.max(0, days.length - maxDays))) delete file.days[day];
  if (file.consumers) {
    const keep = new Set(Object.keys(file.days));
    for (const day of Object.keys(file.consumers)) if (!keep.has(day)) delete file.consumers[day];
    if (Object.keys(file.consumers).length === 0) delete file.consumers;
  }
}

/** The per-consumer split of a file, priced the same way as the headline. */
export function summarizeLedgerConsumers(file: LedgerFile, now: number = Date.now()): Record<string, LedgerConsumerSummary> {
  const today = dayKey(now);
  const cutoff7 = dayKey(now - 6 * 86_400_000);
  const cutoff30 = dayKey(now - 29 * 86_400_000);
  const out: Record<string, LedgerConsumerSummary & { _models: Record<string, number> }> = {};
  for (const [day, byConsumer] of Object.entries(file.consumers ?? {})) {
    const at = dayMs(day);
    for (const [consumer, models] of Object.entries(byConsumer)) {
      const c = (out[consumer] ??= { requests: 0, unpriced: 0, usageUnknown: 0, apiEquivalentCost: 0, meteredCost: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0, cacheCreate1hTokens: 0, thinkingTokens: 0, thinkingCost: 0, recent: { today: 0, last7d: 0, last30d: 0 }, lastDay: day, models: [], _models: {} });
      if (day > c.lastDay) c.lastDay = day;
      for (const [model, row] of Object.entries(models)) {
        if (row.covered) {
          const cost = costOfCell(model, at, row.covered);
          c.apiEquivalentCost += cost;
          c.thinkingCost += thinkingCostOfCell(model, at, row.covered);
          c.requests += row.covered.requests;
          addTokens(c, row.covered);
          c._models[model] = (c._models[model] ?? 0) + row.covered.requests;
          if (day === today) c.recent.today += cost;
          if (day >= cutoff7) c.recent.last7d += cost;
          if (day >= cutoff30) c.recent.last30d += cost;
        }
        if (row.metered) {
          c.meteredCost += costOfCell(model, at, row.metered);
          c.thinkingCost += thinkingCostOfCell(model, at, row.metered);
          c.requests += row.metered.requests;
          c.unpriced += row.metered.unpriced ?? 0;
          c.usageUnknown += row.metered.usageUnknown ?? 0;
          // A backend's row keeps one sum, which does not say what its thinking cost: its thinking is not in the share.
          addTokens(c, row.metered.usd === undefined ? row.metered : { ...row.metered, thinkingTokens: 0 });
          c._models[model] = (c._models[model] ?? 0) + row.metered.requests;
        }
      }
    }
  }
  const result: Record<string, LedgerConsumerSummary> = {};
  for (const [consumer, c] of Object.entries(out)) {
    result[consumer] = {
      requests: c.requests,
      unpriced: c.unpriced,
      usageUnknown: c.usageUnknown,
      apiEquivalentCost: round(c.apiEquivalentCost),
      meteredCost: round(c.meteredCost),
      inputTokens: c.inputTokens,
      outputTokens: c.outputTokens,
      cacheReadTokens: c.cacheReadTokens,
      cacheCreateTokens: c.cacheCreateTokens,
      cacheCreate1hTokens: c.cacheCreate1hTokens,
      thinkingTokens: c.thinkingTokens,
      thinkingCost: round(c.thinkingCost),
      recent: { today: round(c.recent.today), last7d: round(c.recent.last7d), last30d: round(c.recent.last30d) },
      lastDay: c.lastDay,
      models: Object.entries(c._models).sort((a, b) => b[1] - a[1]).map(([m]) => m),
    };
  }
  return result;
}

/**
 * What one consumer has used so far TODAY (UTC), priced the same way as the
 * headline: covered and metered rows both count, because a budget is about the
 * traffic a key caused, not about who paid for it. Tokens are all four buckets.
 * The key-budget check (src/keys.ts budgetVerdict) reads this per request.
 */
export function consumerDayUsage(file: LedgerFile, consumer: string, now: number = Date.now()): { usd: number; tokens: number; requests: number } {
  const day = dayKey(now);
  const models = file.consumers?.[day]?.[consumer];
  const out = { usd: 0, tokens: 0, requests: 0 };
  if (!models) return out;
  const at = dayMs(day);
  for (const [model, row] of Object.entries(models)) {
    for (const cell of [row.covered, row.metered]) {
      if (!cell) continue;
      out.usd += costOfCell(model, at, cell);
      out.tokens += tokensOfCell(cell);
      out.requests += cell.requests;
    }
  }
  out.usd = round(out.usd);
  return out;
}

type TokenTotals = Pick<LedgerCell, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheCreateTokens' | 'thinkingTokens'> & { cacheCreate1hTokens: number };
function addTokens(into: TokenTotals, cell: LedgerCell): void {
  into.inputTokens += cell.inputTokens;
  into.outputTokens += cell.outputTokens;
  into.cacheReadTokens += cell.cacheReadTokens;
  into.cacheCreateTokens += cell.cacheCreateTokens;
  into.cacheCreate1hTokens += cell.cacheCreate1hTokens ?? 0;
  into.thinkingTokens += cell.thinkingTokens ?? 0;
}

/** The cell's thinking alone, shaped for the price list: output tokens and nothing else. */
function thinkingOnly(cell: LedgerCell): { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreateTokens: number } {
  return { inputTokens: 0, outputTokens: cell.thinkingTokens ?? 0, cacheReadTokens: 0, cacheCreateTokens: 0 };
}

// Round BEFORE choosing the unit. Picking the unit on the raw value and
// rounding afterwards let 999_600 print as "1000k": once the rounded
// thousands reach the next unit, the number belongs in that unit.
function scaleTokenCount(value: number, unit: string): string {
  const oneDecimal = Math.round(value * 10) / 10;
  return oneDecimal >= 10 ? `${Math.round(value)}${unit}` : `${oneDecimal.toFixed(1)}${unit}`;
}

/** `1234` → `1.2k`, `1234567` → `1.2M`; below a thousand, the number itself. */
export function formatTokenCount(n: number): string {
  if (n < 1_000) return String(n);
  const thousands = n / 1_000;
  if (thousands >= 1_000 || Math.round(thousands) >= 1_000) return scaleTokenCount(n / 1_000_000, 'M');
  return scaleTokenCount(thousands, 'k');
}

// Six places, not the window's four: a handful of gpt-5.6-luna requests is
// real money in the millionths and "$0 for 2 requests" reads as free.
const round = (usd: number): number => Math.round(usd * 1_000_000) / 1_000_000;

export function summarizeLedger(file: LedgerFile, path: string, now: number = Date.now()): LedgerSummary {
  const today = dayKey(now);
  const cutoff7 = dayKey(now - 6 * 86_400_000);
  const cutoff30 = dayKey(now - 29 * 86_400_000);
  const perModel: Record<string, LedgerModelSummary> = {};
  // A Map: the names are the owner's, and `constructor` is a valid one.
  const byBackend = new Map<string, LedgerBackendSummary>();
  const perProvider: LedgerSummary['perProvider'] = {
    anthropic: { requests: 0, apiEquivalentCost: 0 },
    openai: { requests: 0, apiEquivalentCost: 0 },
  };
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, cacheCreate1h: 0, thinking: 0 };
  let requests = 0;
  let covered = 0;
  let metered = 0;
  let thinkingCost = 0;
  const recent = { today: 0, last7d: 0, last30d: 0 };

  for (const [day, models] of Object.entries(file.days)) {
    const at = dayMs(day);
    for (const [model, row] of Object.entries(models)) {
      const m = (perModel[model] ??= {
        provider: row.metered?.usd !== undefined ? 'backend' : providerOfModel(model), requests: 0,
        inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0, cacheCreate1hTokens: 0, thinkingTokens: 0,
        apiEquivalentCost: 0, meteredCost: 0,
      });
      if (row.covered) {
        const cost = costOfCell(model, at, row.covered);
        covered += cost;
        thinkingCost += thinkingCostOfCell(model, at, row.covered);
        m.apiEquivalentCost += cost;
        m.requests += row.covered.requests;
        m.inputTokens += row.covered.inputTokens;
        m.outputTokens += row.covered.outputTokens;
        m.cacheReadTokens += row.covered.cacheReadTokens;
        m.cacheCreateTokens += row.covered.cacheCreateTokens;
        m.cacheCreate1hTokens += row.covered.cacheCreate1hTokens ?? 0;
        m.thinkingTokens += row.covered.thinkingTokens ?? 0;
        tokens.input += row.covered.inputTokens;
        tokens.output += row.covered.outputTokens;
        tokens.cacheRead += row.covered.cacheReadTokens;
        tokens.cacheCreate += row.covered.cacheCreateTokens;
        tokens.cacheCreate1h += row.covered.cacheCreate1hTokens ?? 0;
        tokens.thinking += row.covered.thinkingTokens ?? 0;
        const p = perProvider[providerOfModel(model)];
        p.requests += row.covered.requests;
        p.apiEquivalentCost += cost;
        requests += row.covered.requests;
        if (day === today) recent.today += cost;
        if (day >= cutoff7) recent.last7d += cost;
        if (day >= cutoff30) recent.last30d += cost;
      }
      if (row.metered) {
        const cost = costOfCell(model, at, row.metered);
        metered += cost;
        m.meteredCost += cost;
        m.requests += row.metered.requests;
        requests += row.metered.requests;
        if (row.metered.usd !== undefined) {
          // A backend's model has no covered traffic to keep these apart from.
          addTokens(m, row.metered);
          const name = model.slice(0, model.indexOf(':'));
          const b = byBackend.get(name) ?? { requests: 0, tokens: 0, cost: 0, unpriced: 0, usageUnknown: 0 };
          byBackend.set(name, b);
          b.requests += row.metered.requests;
          b.tokens += tokensOfCell(row.metered);
          b.cost += cost;
          b.unpriced += row.metered.unpriced ?? 0;
          b.usageUnknown += row.metered.usageUnknown ?? 0;
        }
      }
    }
  }
  for (const m of Object.values(perModel)) {
    m.apiEquivalentCost = round(m.apiEquivalentCost);
    m.meteredCost = round(m.meteredCost);
  }
  for (const p of Object.values(perProvider)) p.apiEquivalentCost = round(p.apiEquivalentCost);
  for (const b of byBackend.values()) b.cost = round(b.cost);

  return {
    path,
    since: file.since,
    days: Object.keys(file.days).length,
    requests,
    apiEquivalentCost: round(covered),
    meteredCost: round(metered),
    tokens,
    thinkingCost: round(thinkingCost),
    perProvider,
    perModel,
    perBackend: Object.fromEntries(byBackend),
    recent: { today: round(recent.today), last7d: round(recent.last7d), last30d: round(recent.last30d) },
    perConsumer: summarizeLedgerConsumers(file, now),
  };
}

/** One row of the table as money: the bucket's USD at that day's rate, present where the bucket is. */
export type PricedLedgerRow = Partial<Record<LedgerBucket, number>>;

/**
 * The table priced row for row, the way summarizeLedger prices it: what
 * /analytics/ledger sends next to the raw cells, so a reader charting them
 * (the dashboard, a script) needs no price list of its own and a pricing
 * correction here reaches every reader at once.
 */
export interface PricedLedger {
  days: Record<string, Record<string, PricedLedgerRow>>;
  consumers: Record<string, Record<string, Record<string, PricedLedgerRow>>>;
}

export function priceLedger(file: LedgerFile): PricedLedger {
  const priceRow = (day: string, model: string, row: LedgerRow): PricedLedgerRow => {
    const at = dayMs(day);
    const out: PricedLedgerRow = {};
    if (row.covered) out.covered = round(costOfCell(model, at, row.covered));
    if (row.metered) out.metered = round(costOfCell(model, at, row.metered));
    return out;
  };
  const days: PricedLedger['days'] = {};
  for (const [day, models] of Object.entries(file.days)) {
    const priced: Record<string, PricedLedgerRow> = {};
    for (const [model, row] of Object.entries(models)) priced[model] = priceRow(day, model, row);
    days[day] = priced;
  }
  const consumers: PricedLedger['consumers'] = {};
  for (const [day, byConsumer] of Object.entries(file.consumers ?? {})) {
    const priced: Record<string, Record<string, PricedLedgerRow>> = {};
    for (const [consumer, models] of Object.entries(byConsumer)) {
      const rows: Record<string, PricedLedgerRow> = {};
      for (const [model, row] of Object.entries(models)) rows[model] = priceRow(day, model, row);
      priced[consumer] = rows;
    }
    consumers[day] = priced;
  }
  return { days, consumers };
}

/**
 * Read a ledger file for display without a running proxy (`dario usage`
 * when the proxy is down). Missing file → null; unreadable → null with the
 * reason, never a throw.
 */
export async function readLedgerFile(path: string): Promise<{ file: LedgerFile | null; error?: string }> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' ? { file: null } : { file: null, error: (err as Error).message };
  }
  try {
    return { file: parseLedger(text) };
  } catch (err) {
    return { file: null, error: (err as Error).message };
  }
}

export class Ledger {
  private file: LedgerFile;
  private dirty = false;
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();
  private closed = false;

  private constructor(readonly path: string, file: LedgerFile, private readonly log: (line: string) => void) {
    this.file = file;
  }

  /**
   * Load the ledger at `path`, or start one. A file that cannot be parsed is
   * moved aside (`<path>.corrupt-<ts>`) rather than overwritten, so a bad
   * write never silently zeroes two years of history.
   */
  static async open(path: string, log: (line: string) => void = () => {}): Promise<Ledger> {
    const { file, error } = await readLedgerFile(path);
    if (file) return new Ledger(path, file, log);
    if (error) {
      const aside = `${path}.corrupt-${Date.now()}`;
      try { await rename(path, aside); } catch { /* best effort — the next flush overwrites */ }
      log(`[dario] ledger: could not read ${path} (${error}); moved aside to ${aside}, starting fresh`);
    }
    return new Ledger(path, emptyLedger(), log);
  }

  /** Count a request. Returns false when it was not ledger material. */
  add(record: RequestRecord): boolean {
    if (this.closed) return false;
    const counted = addToLedger(this.file, record);
    if (counted) this.scheduleFlush();
    return counted;
  }

  summary(now: number = Date.now()): LedgerSummary {
    return summarizeLedger(this.file, this.path, now);
  }

  /** Today's usage for one consumer — the key-budget check's input. */
  consumerToday(consumer: string, now: number = Date.now()): { usd: number; tokens: number; requests: number } {
    return consumerDayUsage(this.file, consumer, now);
  }

  /** The raw per-day table, for /analytics/ledger. */
  snapshot(): LedgerFile {
    return JSON.parse(JSON.stringify(this.file)) as LedgerFile;
  }

  /** The same table as money, sent next to it on /analytics/ledger. */
  priced(): PricedLedger {
    return priceLedger(this.file);
  }

  private scheduleFlush(): void {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, LEDGER_FLUSH_DELAY_MS);
    this.timer.unref();
  }

  /** Write now if anything changed. Serialized; a failure is logged, not thrown. */
  flush(): Promise<void> {
    if (!this.dirty) return this.writing;
    this.dirty = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.file.updated = new Date().toISOString();
    const text = JSON.stringify(this.file);
    this.writing = this.writing.then(async () => {
      try {
        await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
        await durableWriteFile(this.path, text, 0o600);
      } catch (err) {
        this.dirty = true;
        this.log(`[dario] ledger: write to ${this.path} failed: ${(err as Error).message}`);
      }
    });
    return this.writing;
  }

  /** Final flush for the shutdown hook. */
  async close(): Promise<void> {
    await this.flush();
    this.closed = true;
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Presentation — the number, formatted for a terminal and for a share card
// ─────────────────────────────────────────────────────────────────────────

export function formatUsd(usd: number): string {
  if (usd >= 100) return `$${Math.round(usd).toLocaleString('en-US')}`;
  if (usd >= 1) return `$${usd.toFixed(2)}`;
  if (usd === 0) return '$0';
  if (usd < 0.0001) return '<$0.0001';
  return `$${usd.toFixed(usd >= 0.01 ? 2 : 4)}`;
}

/** `claude-opus-5` → `Opus 5`, `claude-haiku-4-5-20251001` → `Haiku 4.5`, `gpt-5.6-terra` → `gpt-5.6-terra`. */
export function shortModelName(model: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?(\[[^\]]*\])?$/i.exec(model);
  if (!m) return model;
  const family = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1);
  return `${family} ${m[2]}${m[3] ? `.${m[3]}` : ''}${m[4] ?? ''}`;
}

const providerLabel: Record<PricingProvider, string> = { anthropic: 'Claude', openai: 'ChatGPT' };

/**
 * The block `dario usage` prints above the rolling window. Two-space indent
 * to match the rest of that command's output.
 */
export function formatLedgerSummary(s: LedgerSummary): string[] {
  const since = s.since.slice(0, 10);
  const lines: string[] = [];
  lines.push(`  API-equivalent spend (since ${since}, ${s.days} day${s.days === 1 ? '' : 's'}, ${s.requests.toLocaleString('en-US')} request${s.requests === 1 ? '' : 's'}):`);
  const providers = (Object.entries(s.perProvider) as [PricingProvider, { requests: number; apiEquivalentCost: number }][])
    .filter(([, p]) => p.requests > 0)
    .sort((a, b) => b[1].apiEquivalentCost - a[1].apiEquivalentCost);
  // An older proxy that is still running answers the command without it.
  const backends = Object.entries(s.perBackend ?? {}).sort((a, b) => b[1].cost - a[1].cost || b[1].tokens - a[1].tokens);
  // Without a plan there is nothing a plan covered.
  const plans = hasPlans(s);
  if (plans) lines.push(`    ${formatUsd(s.apiEquivalentCost)} would have been billed on the metered API — covered by subscriptions`);
  for (const [provider, p] of providers) {
    const models = Object.entries(s.perModel)
      .filter(([, m]) => m.provider === provider && m.apiEquivalentCost > 0)
      .sort((a, b) => b[1].apiEquivalentCost - a[1].apiEquivalentCost)
      .slice(0, 4)
      .map(([id, m]) => `${shortModelName(id)} ${formatUsd(m.apiEquivalentCost)}`);
    lines.push(`      ${providerLabel[provider].padEnd(8)} ${formatUsd(p.apiEquivalentCost).padStart(9)}   ${p.requests.toLocaleString('en-US')} req${p.requests === 1 ? '' : 's'}${models.length > 0 ? `   (${models.join(' · ')})` : ''}`);
  }
  if (plans) lines.push(`    Today ${formatUsd(s.recent.today)} · Last 7d ${formatUsd(s.recent.last7d)} · Last 30d ${formatUsd(s.recent.last30d)}`);
  if (s.meteredCost > 0) lines.push(`    Paid per token${plans ? ' on top' : ''} (API key / extra usage): ${formatUsd(s.meteredCost)}`);
  for (const [name, b] of backends) {
    const cost = b.unpriced + b.usageUnknown < b.requests ? formatUsd(b.cost) : b.unpriced > 0 ? 'no price' : 'unknown';
    const notes = [
      ...(b.unpriced > 0 ? [`${b.unpriced.toLocaleString('en-US')} without a price: dario backend price ${name} <in>/<out>`] : []),
      ...(b.usageUnknown > 0 ? [`${b.usageUnknown.toLocaleString('en-US')} with unknown usage`] : []),
    ];
    lines.push(`      ${name.padEnd(8)} ${cost.padStart(9)}   ${b.requests.toLocaleString('en-US')} req${b.requests === 1 ? '' : 's'}, ${formatTokenCount(b.tokens)} tokens${notes.length > 0 ? `   (${notes.join('; ')})` : ''}`);
  }
  if (s.tokens.thinking > 0) lines.push(`    Thinking: ${formatTokenCount(s.tokens.thinking)} of ${formatTokenCount(s.tokens.output)} output tokens (${thinkingPercent(s.tokens.thinking, s.tokens.output)}%) · ${formatUsd(s.thinkingCost)} of the number above`);
  return lines;
}

/** Thinking as a whole percent of output; 0 when there was no output. */
export function thinkingPercent(thinking: number, output: number): number {
  return output > 0 ? Math.round((100 * thinking) / output) : 0;
}

/**
 * `dario usage --by-key`: the lifetime number per consumer, biggest first.
 * A consumer is a named key's name, an `x-dario-consumer` header, or the
 * `u_…` hash of a client's user id — whichever named the request.
 */
export function formatLedgerConsumers(s: LedgerSummary, limit: number = 20): string[] {
  const entries = Object.entries(s.perConsumer).sort((a, b) => b[1].apiEquivalentCost - a[1].apiEquivalentCost);
  if (entries.length === 0) return ['  By key: no request named a consumer yet (create keys with `dario keys create <name>`).'];
  const lines: string[] = [];
  lines.push(`  By key (${entries.length} consumer${entries.length === 1 ? '' : 's'}; API-equivalent, lifetime · today · 7d · 30d; then the tokens behind the lifetime number):`);
  const width = Math.min(24, Math.max(...entries.map(([c]) => c.length)));
  for (const [consumer, c] of entries.slice(0, limit)) {
    const models = c.models.slice(0, 2).map(shortModelName).join(', ');
    lines.push(`    ${consumer.slice(0, width).padEnd(width)} ${formatUsd(c.apiEquivalentCost).padStart(9)} · ${formatUsd(c.recent.today).padStart(8)} · ${formatUsd(c.recent.last7d).padStart(8)} · ${formatUsd(c.recent.last30d).padStart(8)}   ${c.requests.toLocaleString('en-US')} req${c.requests === 1 ? '' : 's'}${models ? `, ${models}` : ''}${c.meteredCost > 0 ? `, ${formatUsd(c.meteredCost)} metered` : ''}${c.unpriced > 0 ? `, ${c.unpriced.toLocaleString('en-US')} without a price` : ''}${c.usageUnknown > 0 ? `, ${c.usageUnknown.toLocaleString('en-US')} with unknown usage` : ''}`);
    const thinking = c.thinkingTokens > 0 ? ` · thinking ${formatTokenCount(c.thinkingTokens)} (${thinkingPercent(c.thinkingTokens, c.outputTokens)}% of out, ${formatUsd(c.thinkingCost)})` : '';
    lines.push(`    ${' '.repeat(width)} in ${formatTokenCount(c.inputTokens)} · out ${formatTokenCount(c.outputTokens)} · cache read ${formatTokenCount(c.cacheReadTokens)} · cache write ${formatTokenCount(c.cacheCreateTokens)}${c.cacheCreate1hTokens > 0 ? ` (${formatTokenCount(c.cacheCreate1hTokens)} one-hour)` : ''}${thinking}`);
  }
  if (entries.length > limit) lines.push(`    … and ${entries.length - limit} more`);
  return lines;
}

const escapeXml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Whether there is a plan to speak of: requests one covered, or none at all yet. */
export const hasPlans = (s: LedgerSummary): boolean => Object.values(s.perProvider).some((p) => p.requests > 0) || Object.keys(s.perBackend ?? {}).length === 0;

/**
 * A share card: one SVG, 640×320, dark, the number in the middle. Plain
 * system monospace so it renders the same in a README, a tweet screenshot
 * and an <img> tag with nothing to fetch.
 */
export function renderLedgerCard(s: LedgerSummary): string {
  const providers = (Object.entries(s.perProvider) as [PricingProvider, { requests: number; apiEquivalentCost: number }][])
    .filter(([, p]) => p.requests > 0)
    .sort((a, b) => b[1].apiEquivalentCost - a[1].apiEquivalentCost)
    .map(([provider, p]) => `${providerLabel[provider]} ${formatUsd(p.apiEquivalentCost)}`)
    .join('   ·   ');
  const since = s.since.slice(0, 10);
  // Without a plan the number is what API-key backends were paid.
  const plans = hasPlans(s);
  const headline = formatUsd(plans ? s.apiEquivalentCost : s.meteredCost);
  const size = headline.length > 9 ? 56 : headline.length > 7 ? 68 : 80;
  const meta = `${s.requests.toLocaleString('en-US')} requests  ·  since ${since}  ·  ${s.days} day${s.days === 1 ? '' : 's'}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320" viewBox="0 0 640 320" role="img" aria-label="${escapeXml(headline)} ${plans ? 'of API-equivalent usage covered by subscriptions' : 'paid per token to API-key backends'} through dario">
  <defs>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#7c3aed"/>
      <stop offset="1" stop-color="#db2777"/>
    </linearGradient>
    <clipPath id="card"><rect width="640" height="320" rx="20"/></clipPath>
  </defs>
  <rect width="640" height="320" rx="20" fill="#0a0a0f"/>
  <rect x="0" y="0" width="640" height="6" fill="url(#accent)" clip-path="url(#card)"/>
  <g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace" fill="#e5e7eb">
    <text x="40" y="66" font-size="15" fill="#9ca3af" letter-spacing="2">${plans ? 'API-EQUIVALENT SPEND · COVERED BY SUBSCRIPTIONS' : 'SPEND · PAID PER TOKEN'}</text>
    <text x="40" y="160" font-size="${size}" font-weight="700" fill="#ffffff">${escapeXml(headline)}</text>
    <text x="40" y="200" font-size="17" fill="#d1d5db">${plans ? 'would have been billed on the metered API' : 'to API-key backends, where the cost is known'}</text>
    <text x="40" y="244" font-size="15" fill="#a78bfa">${escapeXml(providers)}</text>
    <text x="40" y="284" font-size="13" fill="#6b7280">${escapeXml(meta)}</text>
    <text x="600" y="284" font-size="13" fill="#6b7280" text-anchor="end">dario</text>
  </g>
</svg>
`;
}
