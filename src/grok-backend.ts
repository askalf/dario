/**
 * Grok backend: the request path for a Grok subscription sign-in (dario#1959).
 *
 * WHERE REQUESTS GO. `https://api.x.ai/v1`, xAI's public API, with the
 * sign-in's access token as the bearer. That is the route OpenCode and Kilo
 * Code use, the two integrations xAI announced (x.ai/news, May 2026); Kilo's
 * source says it outright: "We intentionally do NOT set baseURL", because
 * "@ai-sdk/xai already defaults to https://api.x.ai/v1". xAI's own CLI talks
 * to a different host, `cli-chat-proxy.grok.com`, which grants a larger
 * allowance but admits only requests that present as the Grok CLI (a version
 * gate and CLI-only headers). dario does not present as another program, so
 * it does not use that host. If the api.x.ai allowance proves too small to be
 * useful, the fix is to ask xAI, not to borrow the CLI's identity.
 *
 * WIRE SHAPE. Everything goes upstream as the OpenAI Responses API, which
 * api.x.ai serves natively. An Anthropic Messages request (Claude Code, any
 * Anthropic SDK) and a Chat Completions request are translated there and back
 * with the same code the Codex engine uses; a Responses request passes through
 * as written. xAI's own Anthropic-compatible `/v1/messages` is not used: its
 * documentation marks it "fully deprecated".
 *
 * WHAT A REFUSAL MEANS HERE. Which plans may use api.x.ai with a sign-in is
 * decided by xAI and not published. Users of other tools report that some
 * plans complete the sign-in and are then answered 403 on every request.
 * That is entitlement, not a stale token, so a 403 never triggers a refresh:
 * Hermes Agent shipped exactly that refresh loop and had to take it out. Only
 * a 401 refreshes, once.
 */
import type { ServerResponse } from 'node:http';
import { darioVersion } from './version.js';
import { timingHeaders } from './timing.js';
import { upstreamDeadline } from './upstream-deadline.js';
import {
  anthropicToResponsesRequest,
  createAnthropicMessageAssembler,
  createResponsesSSEParser,
  formatResponsesAnthropicSSE,
  responsesStreamToAnthropicSSE,
  type AnthropicRequest,
  type ResponsesResponse,
  type ResponsesStreamEvent,
} from './anthropic-responses-translate.js';
import {
  chatCompletionsToResponses,
  codexPromptCacheKey,
  createResponsesTranslator,
  failedResponseMessage,
  isFailedResponse,
  isTerminalResponsesEvent,
  splitResponsesUsage,
  type CodexTokenUsage,
} from './codex-backend.js';
import { withResponsesEffort } from './effort.js';
import { forceRefreshGrokAccount, type GrokAccount, type GrokAccountDeps } from './grok-account.js';

export const GROK_API_BASE_URL = (process.env.DARIO_GROK_BASE_URL || 'https://api.x.ai/v1').replace(/\/+$/, '');

/** How the upstream is named in messages a client reads. */
const BACKEND = 'xAI';

export function buildGrokHeaders(accessToken: string, accept: 'text/event-stream' | 'application/json'): Record<string, string> {
  return {
    'Authorization': `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    'Accept': accept,
    'User-Agent': `dario/${darioVersion()}`,
  };
}

// ── Model discovery ──────────────────────────────────────────────────────
// Which models a sign-in may use is per account: one SuperGrok account listed
// only grok-4.6 and grok-4.5 while the API offered grok-4.7. So the routable
// set is what GET /models returns for THIS account, cached, and an explicit
// `grok:` prefix routes regardless. Same rule as the Codex engine.

const MODEL_CACHE_TTL_MS = 10 * 60_000;
const MODEL_CACHE_ERROR_TTL_MS = 60_000;

interface ModelCacheEntry {
  /** The sign-in the list belongs to; a new sign-in starts a new list. */
  grantedAt: number;
  slugs: readonly string[];
  fetchedAt: number;
  ttlMs: number;
}

let modelCache: ModelCacheEntry | null = null;

export function clearGrokModelCache(): void {
  modelCache = null;
}

/** xAI answered a non-2xx to a call dario made for itself (not a forwarded request). */
export class GrokHttpError extends Error {
  readonly status: number;
  /** The upstream body, for describeGrokRejection. */
  readonly detail: string;
  constructor(what: string, status: number, detail: string) {
    super(`${what} ${status}`);
    this.name = 'GrokHttpError';
    this.status = status;
    this.detail = detail;
  }
}

/** The ids GET /models lists. Throws GrokHttpError on a non-2xx, Error on a body that is not a model list. */
export async function fetchGrokModels(account: GrokAccount, fetchImpl: typeof fetch = fetch): Promise<readonly string[]> {
  const res = await fetchImpl(`${GROK_API_BASE_URL}/models`, {
    method: 'GET',
    headers: buildGrokHeaders(account.accessToken, 'application/json'),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new GrokHttpError('xAI /models', res.status, await res.text().catch(() => ''));
  const parsed = (await res.json()) as { data?: Array<{ id?: unknown }> };
  if (!Array.isArray(parsed?.data)) throw new Error('xAI /models answered without a data list');
  return parsed.data.map((m) => m?.id).filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/** Cached {@link fetchGrokModels}. Never throws: an unreachable list is the last known one, or none. */
export async function getGrokModelSlugs(account: GrokAccount, fetchImpl: typeof fetch = fetch, now: number = Date.now()): Promise<readonly string[]> {
  const hit = modelCache && modelCache.grantedAt === account.grantedAt ? modelCache : null;
  if (hit && now - hit.fetchedAt < hit.ttlMs) return hit.slugs;
  try {
    const slugs = await fetchGrokModels(account, fetchImpl);
    modelCache = { grantedAt: account.grantedAt, slugs, fetchedAt: now, ttlMs: MODEL_CACHE_TTL_MS };
    return slugs;
  } catch {
    const slugs = hit?.slugs ?? [];
    modelCache = { grantedAt: account.grantedAt, slugs, fetchedAt: now, ttlMs: MODEL_CACHE_ERROR_TTL_MS };
    return slugs;
  }
}

/** The cached list without fetching, for a routing decision that must not spend a request. */
export function peekGrokModelSlugs(): readonly string[] | null {
  return modelCache ? modelCache.slugs : null;
}

export function isGrokModel(model: string, slugs: readonly string[]): boolean {
  if (!model) return false;
  const m = model.toLowerCase();
  return slugs.some((s) => s.toLowerCase() === m);
}

// ── Request bodies ───────────────────────────────────────────────────────

/**
 * The fields a TRANSLATED body may carry to api.x.ai. An allowlist, for the
 * reason codex-backend.ts gives for its own: dropping a field dario added
 * degrades one request, while sending one xAI rejects fails all of them.
 *
 * Left out until a live account shows xAI takes them: `include` (dario asks
 * for nothing it needs from it), `parallel_tool_calls` (a third-party client
 * reports it rejected on xAI's other host) and `reasoning.summary` (dropped by
 * the translator call below for the same reason).
 */
export const GROK_SUPPORTED_FIELDS: readonly string[] = [
  'model', 'input', 'instructions', 'stream', 'store',
  'tools', 'tool_choice', 'reasoning',
  'temperature', 'top_p', 'max_output_tokens',
  'prompt_cache_key',
];

export function toGrokSupportedBody(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of GROK_SUPPORTED_FIELDS) {
    if (body[k] !== undefined) out[k] = body[k];
  }
  return out;
}

/**
 * OpenAI-only fields a Responses client may send that xAI has no counterpart
 * for. A third-party client found the CLI host answering 422 to each; they are
 * dropped from a passthrough body because none of them can mean anything to
 * xAI, while every other field a Responses client sends goes as written.
 */
export const GROK_PASSTHROUGH_DROPPED_FIELDS: readonly string[] = ['seed', 'service_tier', 'prompt_cache_retention'];

export type GrokEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type GrokRequestShape = 'openai' | 'anthropic';

/**
 * The Responses body for a translated request. `stream` is forced: dario reads
 * the stream either way and collapses it when the client asked for one body.
 * The prompt cache key is derived the way the Codex engine derives it (the
 * client's own key first, then the Claude Code session, then the request's
 * stable prefix), so a conversation's turns share xAI's cached prefix.
 */
export function grokResponsesBody(shape: GrokRequestShape, parsed: Record<string, unknown>, effort?: GrokEffort): Record<string, unknown> {
  const model = String(parsed.model ?? '');
  const translated: Record<string, unknown> = shape === 'anthropic'
    ? { ...anthropicToResponsesRequest(parsed as unknown as AnthropicRequest, model, { reasoningSummary: null, ...(effort ? { effort } : {}) }) }
    : withResponsesEffort(chatCompletionsToResponses(parsed), effort);
  return toGrokSupportedBody({
    ...translated,
    stream: true,
    prompt_cache_key: codexPromptCacheKey(shape, parsed, translated),
  });
}

// ── Errors ───────────────────────────────────────────────────────────────

/** The message string inside an upstream error body, whatever shape it took. */
export function upstreamErrorText(detail: string): string {
  try {
    const j = JSON.parse(detail) as { error?: unknown; message?: unknown; code?: unknown };
    const e = j.error;
    if (typeof e === 'string' && e) return e.slice(0, 300);
    if (e && typeof e === 'object') {
      const m = (e as { message?: unknown }).message;
      if (typeof m === 'string' && m) return m.slice(0, 300);
    }
    if (typeof j.message === 'string' && j.message) return j.message.slice(0, 300);
  } catch { /* not JSON */ }
  return detail.replace(/\s+/g, ' ').trim().slice(0, 300);
}

export interface GrokRejection {
  /** The status dario answers with. */
  status: number;
  /** The Anthropic error type for that status. */
  type: string;
  message: string;
  /** Set when the sign-in itself is the problem; the response carries it as x-dario-upstream-rejection. */
  credential: boolean;
}

/**
 * What dario tells the client about an upstream refusal. xAI's own words are
 * always included; what is added is what the status means for a SIGN-IN,
 * which xAI's message is not written to explain.
 */
export function describeGrokRejection(status: number, detail: string): GrokRejection {
  const said = upstreamErrorText(detail);
  const quoted = said ? `: ${said}` : '';
  if (status === 401) {
    // Survived a forced refresh: the sign-in is dead. Answered 503, as the
    // Codex engine answers a dead seat, because a 401 tells Claude Code to run
    // its own /login, which would not help.
    return { status: 503, type: 'authentication_error', credential: true,
      message: `xAI rejected the Grok sign-in${quoted}. Sign in again with \`dario grok login\`.` };
  }
  if (status === 402) {
    return { status, type: 'permission_error', credential: false,
      message: `xAI answered 402${quoted}. On a subscription sign-in this means the plan's included usage is spent, or a spending limit is set on the account.` };
  }
  if (status === 403) {
    return { status, type: 'permission_error', credential: false,
      message: `xAI refused this request (403)${quoted}. xAI decides which Grok plans may be used outside its own apps, and some plans are refused after a successful sign-in. An xAI API key works on every plan.` };
  }
  if (status === 404) return { status, type: 'not_found_error', credential: false, message: `xAI does not offer this model to this account (404)${quoted}.` };
  if (status === 429) return { status, type: 'rate_limit_error', credential: false, message: `Grok usage limit reached (429)${quoted}.` };
  if (status >= 500) return { status, type: 'api_error', credential: false, message: `xAI error ${status}${quoted}.` };
  return { status, type: 'invalid_request_error', credential: false, message: `xAI refused the request (${status})${quoted}.` };
}

function errorBody(shape: GrokRequestShape, r: GrokRejection): string {
  return JSON.stringify(shape === 'anthropic'
    ? { type: 'error', error: { type: r.type, message: r.message } }
    : { error: { message: r.message, type: r.type, param: null, code: r.credential ? 'grok_sign_in_rejected' : null } });
}

// ── Forwarding ───────────────────────────────────────────────────────────

/** What one forwarded request reports to the proxy: enough for an analytics row and a log line. */
export interface GrokForwardOutcome {
  status: number;
  latencyMs: number;
  /** First outbound fetch to the served attempt's headers, ms; 0 when nothing went out. */
  upstreamTtfbMs: number;
  /** First outbound fetch to the report, ms; 0 when nothing went out. */
  upstreamMs: number;
  /** Net of the cached prefix (Anthropic convention). */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
  reasoningTokens: number;
  stream: boolean;
  model: string;
}

export interface GrokForwardOptions {
  corsOrigin: string;
  securityHeaders: Record<string, string>;
  upstreamTimeoutMs: number;
  verbose: boolean;
  fetchImpl?: typeof fetch;
  /** Effort from a model-name suffix or a key default; undefined leaves the request's own. */
  effort?: GrokEffort;
  /** Queue wait and arrival stamp: the response carries dario's timing headers. */
  timing?: { queueMs: number; arrivedAt: number };
  onDone?: (outcome: GrokForwardOutcome) => void;
  /** Passed to the forced refresh after a 401 (tests inject the token endpoint here). */
  refreshDeps?: GrokAccountDeps;
}

/**
 * The parts of a forward both entry points share: the timed fetch with one
 * forced refresh on a 401, the report, the deadline and the client-gone abort.
 */
function forwardContext(res: ServerResponse, account: GrokAccount, opts: GrokForwardOptions) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const startedAt = Date.now();
  let fetchStartedAt = 0;
  let upstreamHeadersAt = 0;
  const ttfbMs = (): number => (fetchStartedAt && upstreamHeadersAt ? Math.max(0, upstreamHeadersAt - fetchStartedAt) : 0);
  const upstreamMs = (): number => (fetchStartedAt ? Math.max(0, Date.now() - fetchStartedAt) : 0);
  const splitHeaders = (): Record<string, string> => timingHeaders({
    queueMs: opts.timing?.queueMs ?? 0, pacingMs: 0, arrivedAt: opts.timing?.arrivedAt ?? startedAt,
    fetchStartedAt: fetchStartedAt || Date.now(), upstreamTtfbMs: ttfbMs(),
  });
  let reported = false;
  const report = (status: number, usage: CodexTokenUsage | null, stream: boolean, model: string): void => {
    if (reported || !opts.onDone) return;
    reported = true;
    try {
      opts.onDone({
        status, latencyMs: Date.now() - startedAt, upstreamTtfbMs: ttfbMs(), upstreamMs: upstreamMs(),
        inputTokens: usage?.input ?? 0, outputTokens: usage?.output ?? 0,
        cacheReadTokens: usage?.cacheRead ?? 0, cacheCreateTokens: usage?.cacheCreate ?? 0,
        reasoningTokens: usage?.reasoning ?? 0, stream, model,
      });
    } catch { /* a reporting failure must never break a served request */ }
  };

  const abort = new AbortController();
  let finished = false;
  let clientGone = false;
  const onClientClose = (): void => {
    if (finished || clientGone) return;
    clientGone = true;
    // Stops the upstream generating, and the plan paying, for a reader that left.
    if (!abort.signal.aborted) abort.abort();
  };
  res.on('close', onClientClose);
  const deadline = upstreamDeadline(opts.upstreamTimeoutMs, () => abort.abort());

  /** POST the body; on a 401, refresh once and POST again. */
  const send = async (url: string, body: string, accept: 'text/event-stream' | 'application/json'): Promise<Response> => {
    const post = async (token: string): Promise<Response> => {
      if (!fetchStartedAt) fetchStartedAt = Date.now();
      const r = await fetchImpl(url, { method: 'POST', headers: buildGrokHeaders(token, accept), body, signal: abort.signal });
      upstreamHeadersAt = Date.now();
      return r;
    };
    let upstream = await post(account.accessToken);
    if (upstream.status === 401) {
      await upstream.text().catch(() => '');
      const fresh = await forceRefreshGrokAccount(account, { ...opts.refreshDeps, fetchImpl: opts.refreshDeps?.fetchImpl ?? fetchImpl });
      if (fresh) {
        if (opts.verbose) console.log('[dario] grok: xAI rejected the stored token; refreshed, retrying once');
        upstream = await post(fresh.accessToken);
      }
    }
    return upstream;
  };

  return {
    send, report, splitHeaders, deadline,
    isClientGone: (): boolean => clientGone,
    /** Stop reading an upstream whose answer is complete. */
    abortUpstream: (): void => { if (!abort.signal.aborted) abort.abort(); },
    markFinished: (): void => { finished = true; },
    done: (): void => { deadline.clear(); res.removeListener('close', onClientClose); },
  };
}

function writeRejection(res: ServerResponse, shape: GrokRequestShape, upstream: Response, detail: string, opts: GrokForwardOptions, extra: Record<string, string>): GrokRejection {
  const r = describeGrokRejection(upstream.status, detail);
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': opts.corsOrigin, ...opts.securityHeaders, ...extra };
  if (r.credential) headers['x-dario-upstream-rejection'] = 'credential_rejected';
  const retryAfter = upstream.headers.get('retry-after');
  if (r.status === 429 && retryAfter) headers['retry-after'] = retryAfter;
  res.writeHead(r.status, headers);
  res.end(errorBody(shape, r));
  return r;
}

/**
 * Serve an Anthropic Messages or Chat Completions request from the Grok
 * sign-in. Always answers the client: there is one Grok account and no
 * failover from it, so a refusal is written in the client's shape with what it
 * means.
 */
export async function forwardToGrok(
  res: ServerResponse,
  body: Buffer,
  account: GrokAccount,
  shape: GrokRequestShape,
  opts: GrokForwardOptions,
): Promise<void> {
  const isAnthropic = shape === 'anthropic';
  let parsed: Record<string, unknown>;
  try {
    const p = JSON.parse(body.toString()) as unknown;
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('not an object');
    parsed = p as Record<string, unknown>;
  } catch {
    res.writeHead(400, { 'Content-Type': 'application/json', ...opts.securityHeaders });
    res.end(errorBody(shape, { status: 400, type: 'invalid_request_error', credential: false, message: `the Grok route needs a JSON ${isAnthropic ? 'messages' : 'chat/completions'} body` }));
    return;
  }
  const clientWantsStream = parsed.stream === true;
  const model = String(parsed.model ?? '');
  const upstreamBody = grokResponsesBody(shape, parsed, opts.effort);
  const ctx = forwardContext(res, account, opts);
  const write = (chunk: string): void => { if (!ctx.isClientGone()) res.write(chunk); };

  // Usage seen so far, so an abandoned stream still reports what it spent.
  let usageSoFar: () => CodexTokenUsage | null = () => null;
  try {
    if (opts.verbose) console.log(`[dario] → grok: ${GROK_API_BASE_URL}/responses (model: ${model})`);
    const upstream = await ctx.send(`${GROK_API_BASE_URL}/responses`, JSON.stringify(upstreamBody), 'text/event-stream');
    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => '');
      if (opts.verbose) console.error(`[dario] grok: xAI ${upstream.status}: ${detail.slice(0, 300)}`);
      if (ctx.isClientGone()) { ctx.report(499, null, clientWantsStream, model); return; }
      const r = writeRejection(res, shape, upstream, detail, opts, ctx.splitHeaders());
      ctx.report(r.status, null, clientWantsStream, model);
      return;
    }

    const chat = isAnthropic ? null : createResponsesTranslator(model, BACKEND);
    const sse = isAnthropic ? createResponsesSSEParser() : null;
    const toAnthropic = isAnthropic ? responsesStreamToAnthropicSSE({ requestModel: model }) : null;
    // A non-streaming Anthropic body is folded from the stream's deltas, as on
    // the Codex route, rather than read off the terminal event.
    const assembler = isAnthropic ? createAnthropicMessageAssembler() : null;
    let terminal: ResponsesResponse | null = null;
    let anthropicFailed = false;
    usageSoFar = isAnthropic ? () => splitResponsesUsage(terminal?.usage) : () => chat!.tokens();

    const emitAnthropic = (events: ResponsesStreamEvent[]): void => {
      for (const ev of events) {
        const t = (ev as { type?: string }).type ?? '';
        if (isTerminalResponsesEvent(t)) {
          const r = (ev as { response?: ResponsesResponse }).response;
          if (r) terminal = r;
          if (t === 'response.failed') anthropicFailed = true;
        }
        const produced = toAnthropic!.push(ev);
        if (clientWantsStream) for (const out of produced) write(formatResponsesAnthropicSSE(out));
        else assembler!.push(produced);
      }
    };

    if (clientWantsStream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': opts.corsOrigin, ...opts.securityHeaders, ...ctx.splitHeaders(),
      });
    }

    let pending = '';
    if (upstream.body) {
      ctx.deadline.streaming();
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          ctx.deadline.touch();
          if (done || ctx.isClientGone()) break;
          const text = decoder.decode(value, { stream: true });
          if (isAnthropic) { emitAnthropic(sse!.push(text)); continue; }
          pending += text;
          const lines = pending.split('\n');
          pending = lines.pop() ?? '';
          for (const line of lines) {
            const out = chat!.chunk(line);
            if (out && clientWantsStream) write(out);
          }
        }
      } finally {
        reader.releaseLock();
      }
      if (isAnthropic) emitAnthropic(sse!.flush());
      else if (pending) {
        const out = chat!.chunk(pending);
        if (out && clientWantsStream) write(out);
      }
    }

    if (ctx.isClientGone()) { ctx.report(499, usageSoFar(), clientWantsStream, model); return; }

    const failed = isAnthropic ? (anthropicFailed || isFailedResponse(terminal)) : chat!.didFail();
    if (!clientWantsStream && failed) {
      const message = `xAI ended the response as failed: ${failedResponseMessage(terminal, BACKEND)}`;
      if (opts.verbose) console.error(`[dario] grok: ${message}`);
      ctx.markFinished();
      res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': opts.corsOrigin, ...opts.securityHeaders });
      res.end(errorBody(shape, { status: 502, type: 'api_error', credential: false, message }));
      ctx.report(502, usageSoFar(), clientWantsStream, model);
      return;
    }

    ctx.markFinished();
    if (clientWantsStream) {
      if (isAnthropic) for (const out of toAnthropic!.end()) write(formatResponsesAnthropicSSE(out));
      res.end();
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': opts.corsOrigin, ...opts.securityHeaders, ...ctx.splitHeaders() });
      if (isAnthropic) {
        assembler!.push(toAnthropic!.end());
        res.end(JSON.stringify(assembler!.message(model)));
      } else {
        res.end(JSON.stringify(chat!.complete()));
      }
    }
    // A stream that failed upstream still ended 200 on the wire (the client saw
    // the failure event); the row counts it as the failure it was.
    ctx.report(failed ? 502 : 200, usageSoFar(), clientWantsStream, model);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (opts.verbose) console.error(`[dario] grok: ${detail}`);
    if (ctx.isClientGone()) { ctx.report(499, usageSoFar(), clientWantsStream, model); return; }
    ctx.markFinished();
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': opts.corsOrigin, ...opts.securityHeaders });
      res.end(errorBody(shape, { status: 502, type: 'api_error', credential: false, message: 'xAI could not be reached' }));
    } else {
      try { res.end(); } catch { /* already closed */ }
    }
    ctx.report(502, usageSoFar(), clientWantsStream, model);
  } finally {
    ctx.done();
  }
}

/**
 * Serve a Responses request (`POST /v1/responses`) from the Grok sign-in with
 * no translation: api.x.ai speaks this shape, so the client's body goes as
 * written, less {@link GROK_PASSTHROUGH_DROPPED_FIELDS}, and the answer comes
 * back byte for byte, streamed or not, as the client asked. `res` must be the
 * RAW response: these bytes are already in the client's shape.
 */
export async function forwardResponsesToGrok(
  res: ServerResponse,
  body: Record<string, unknown>,
  account: GrokAccount,
  opts: GrokForwardOptions,
): Promise<void> {
  const model = String(body.model ?? '');
  const stream = body.stream === true;
  const out: Record<string, unknown> = withResponsesEffort({ ...body }, opts.effort);
  for (const f of GROK_PASSTHROUGH_DROPPED_FIELDS) delete out[f];
  const ctx = forwardContext(res, account, opts);
  let usage: CodexTokenUsage | null = null;
  try {
    if (opts.verbose) console.log(`[dario] → grok (responses passthrough): ${GROK_API_BASE_URL}/responses (model: ${model})`);
    const upstream = await ctx.send(`${GROK_API_BASE_URL}/responses`, JSON.stringify(out), stream ? 'text/event-stream' : 'application/json');
    if (!upstream.ok) {
      const detail = await upstream.text().catch(() => '');
      if (opts.verbose) console.error(`[dario] grok: xAI ${upstream.status}: ${detail.slice(0, 300)}`);
      if (ctx.isClientGone()) { ctx.report(499, null, stream, model); return; }
      const r = writeRejection(res, 'openai', upstream, detail, opts, ctx.splitHeaders());
      ctx.report(r.status, null, stream, model);
      return;
    }

    if (!stream) {
      const text = await upstream.text();
      try { usage = splitResponsesUsage((JSON.parse(text) as { usage?: unknown }).usage); } catch { /* the body goes through regardless */ }
      ctx.markFinished();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': opts.corsOrigin, ...opts.securityHeaders, ...ctx.splitHeaders() });
      res.end(text);
      ctx.report(200, usage, false, model);
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': opts.corsOrigin, ...opts.securityHeaders, ...ctx.splitHeaders(),
    });
    let terminalSeen = false;
    if (upstream.body) {
      ctx.deadline.streaming();
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let tail = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          ctx.deadline.touch();
          if (done || ctx.isClientGone()) break;
          res.write(value);
          // Usage rides the terminal event; read it as it passes. The terminal
          // event also ends the response, as on the Codex passthrough: a
          // Responses client closes on it, and waiting for the upstream's EOF
          // turned finished turns into aborts in the log there.
          tail += decoder.decode(value, { stream: true });
          const frames = tail.split('\n\n');
          tail = frames.pop() ?? '';
          for (const f of frames) {
            const line = f.split('\n').find((l) => l.startsWith('data:'));
            if (!line) continue;
            let ev: { type?: string; response?: { usage?: unknown } };
            try { ev = JSON.parse(line.slice(5)) as typeof ev; } catch { continue; }
            if (!isTerminalResponsesEvent(ev.type ?? '')) continue;
            terminalSeen = true;
            usage = splitResponsesUsage(ev.response?.usage) ?? usage;
          }
          if (terminalSeen) break;
        }
      } finally {
        reader.releaseLock();
        if (terminalSeen) ctx.abortUpstream();
      }
    }
    if (ctx.isClientGone()) { ctx.report(499, usage, true, model); return; }
    ctx.markFinished();
    res.end();
    ctx.report(200, usage, true, model);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (opts.verbose) console.error(`[dario] grok (responses passthrough): ${detail}`);
    if (ctx.isClientGone()) { ctx.report(499, usage, stream, model); return; }
    ctx.markFinished();
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': opts.corsOrigin, ...opts.securityHeaders });
      res.end(errorBody('openai', { status: 502, type: 'api_error', credential: false, message: 'xAI could not be reached' }));
    } else {
      try { res.end(); } catch { /* already closed */ }
    }
    ctx.report(502, usage, stream, model);
  } finally {
    ctx.done();
  }
}
