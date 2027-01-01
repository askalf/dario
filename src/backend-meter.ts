/**
 * What a request to an API-key backend used and what it cost, for the ledger, the key budgets,
 * /analytics and the request log.
 *
 * Tokens are the ones the backend reports. Where its reply ends without them (the client left, the
 * stream died, a server that never reports) they are estimated from what was sent and received, as
 * on the ChatGPT route.
 *
 * A cost needs a price somebody stated: the one saved with the backend (`dario backend price`),
 * OpenAI's published one on OpenAI's own host, or the amount OpenRouter reports per request. dario
 * guesses none. Without one the tokens count, the cost is null, and a key whose budget is in
 * dollars is refused before anything is sent.
 */
import { costAtRate, estimateTokens, hasPublishedRate, highestPublishedRate, pricingRateFor, providerOfModel, type PricedTokens, type Rate } from './analytics.js';
import { sentChars } from './codex-backend.js';
import { BUDGET_MOST_TOKENS, holdWithin, type KeyBudget, type KeyBudgetReservation } from './keys.js';
import type { BackendCredentials } from './openai-backend.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

// ── price ──

/** USD per million tokens, as the owner stated it. Cached input is priced as input when it is left out. */
export interface BackendPrice { input: number; output: number; cachedInput?: number }

/** The model id a backend's price for every other model is saved under. */
export const ANY_MODEL = '*';

/** `3/15`, `$3/$15/$0.30` (input, output, cached input, USD per million tokens) or `free`; null for anything else. */
export function parseBackendPrice(text: string): BackendPrice | null {
  if (text.trim().toLowerCase() === 'free') return { input: 0, output: 0 };
  const parts = text.split('/').map((p) => /^\$?(\d+(?:\.\d+)?)$/.exec(p.trim())?.[1]);
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => p === undefined)) return null;
  const [input, output, cachedInput] = parts.map(Number);
  if (![input, output, cachedInput ?? 0].every(Number.isFinite)) return null;
  return { input: input!, output: output!, ...(cachedInput !== undefined ? { cachedInput } : {}) };
}

export function formatBackendPrice(p: BackendPrice): string {
  if (p.input === 0 && p.output === 0 && !p.cachedInput) return 'free';
  return `$${p.input} in, $${p.output} out${p.cachedInput !== undefined ? `, $${p.cachedInput} cached in` : ''} per million tokens`;
}

function hostOf(backend: BackendCredentials): string {
  try { return new URL(backend.baseUrl).hostname; } catch { return ''; }
}

/** OpenAI's own API, whose prices OPENAI_PRICING lists. A gateway that serves the same model names is not it. */
export const isOpenAIHost = (backend: BackendCredentials): boolean => hostOf(backend) === 'api.openai.com';
/** The backend whose replies say what each request cost. */
export const reportsCost = (backend: BackendCredentials): boolean => hostOf(backend) === 'openrouter.ai';

/** What `backend` charges for `model`, known before the request is sent; null when nobody has said. */
export function rateOn(backend: BackendCredentials, model: string, atMs: number = Date.now()): Rate | null {
  const prices: unknown = backend.prices;
  if (isObj(prices)) {
    // Own keys only: the model name is the client's, and `constructor` is no price.
    const p = [model, ANY_MODEL].filter((id) => Object.hasOwn(prices, id)).map((id) => prices[id])[0];
    if (p !== undefined) {
      // The file is the owner's to edit: a price that does not read as one is no price.
      const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
      if (!isObj(p) || !valid(p.input) || !valid(p.output) || (p.cachedInput !== undefined && !valid(p.cachedInput))) return null;
      return { input: p.input, output: p.output, cacheRead: p.cachedInput ?? p.input, cacheCreate: p.input, cacheCreate1h: p.input };
    }
  }
  return isOpenAIHost(backend) && providerOfModel(model) === 'openai' && hasPublishedRate(model) ? pricingRateFor(model, atMs) : null;
}

// ── usage ──

/** One reply's tokens: input net of what was read from or written to a cache, as on every other row. */
export interface ChatUsage extends PricedTokens {
  /** Of outputTokens, how many were reasoning. */
  reasoningTokens: number;
  /** What the backend says the request cost it, in its own currency; null when it says nothing. */
  reportedCost: number | null;
  /** The backend gave no count: these come from the length of what was sent and received. */
  estimated: boolean;
}

/** The `usage` of a Chat Completions reply, or null when it holds no count. */
export function readChatUsage(usage: unknown): ChatUsage | null {
  if (!isObj(usage)) return null;
  const prompt = count(usage.prompt_tokens);
  const output = count(usage.completion_tokens);
  if (prompt + output === 0) return null;
  const sent = isObj(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
  const said = isObj(usage.completion_tokens_details) ? usage.completion_tokens_details : {};
  const cacheReadTokens = Math.min(prompt, count(sent.cached_tokens));
  const cacheCreateTokens = Math.min(prompt - cacheReadTokens, count(sent.cache_write_tokens));
  return {
    inputTokens: prompt - cacheReadTokens - cacheCreateTokens, outputTokens: output, cacheReadTokens, cacheCreateTokens,
    reasoningTokens: Math.min(output, count(said.reasoning_tokens)),
    // With the user's own provider key behind OpenRouter, that provider bills too and the amount is not the whole cost.
    reportedCost: typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0 && usage.is_byok !== true ? usage.cost : null,
    estimated: false,
  };
}

/** What `used` cost on `backend`, USD; null when its price is not known. */
export function costOn(backend: BackendCredentials, model: string, used: ChatUsage): number | null {
  if (used.reportedCost !== null && reportsCost(backend)) return used.reportedCost;
  const rate = rateOn(backend, model);
  return rate === null ? null : costAtRate(rate, used);
}

/** Fields that bring in no prompt from outside the request and no charge beside its tokens. Any other may. */
const PLAIN_FIELDS = new Set([
  'model', 'messages', 'tools', 'tool_choice', 'parallel_tool_calls', 'functions', 'function_call', 'max_tokens', 'max_completion_tokens', 'n', 'stream', 'stream_options',
  'temperature', 'top_p', 'top_k', 'min_p', 'frequency_penalty', 'presence_penalty', 'repetition_penalty', 'stop', 'seed', 'logit_bias', 'logprobs', 'top_logprobs',
  'response_format', 'reasoning_effort', 'reasoning', 'thinking', 'verbosity', 'user', 'metadata', 'store', 'prompt_cache_key', 'safety_identifier',
]);
const PLAIN_MESSAGE = new Set(['role', 'content', 'name', 'refusal', 'reasoning_content', 'reasoning', 'tool_calls', 'tool_call_id', 'function_call']);

/** Whether all the backend will read is in the request itself, as text: an image, a file or a search is more prompt than its bytes say. */
function isPlainText(sent: Obj): boolean {
  const only = (o: Obj, known: ReadonlySet<string>): boolean => Object.keys(o).every((k) => known.has(k) || o[k] == null);
  const text = (content: unknown): boolean => content == null || typeof content === 'string'
    || (Array.isArray(content) && content.every((p) => isObj(p) && (p.type === 'text' || p.type === 'refusal')));
  return only(sent, PLAIN_FIELDS)
    && Array.isArray(sent.messages) && sent.messages.every((m) => isObj(m) && only(m, PLAIN_MESSAGE) && text(m.content))
    && (sent.tools == null || (Array.isArray(sent.tools) && sent.tools.every((t) => isObj(t) && t.type === 'function')));
}

/**
 * What to hold against a key's budget while the request is out. The key's holder writes the
 * request, so it is an upper bound or the whole budget, never a guess. Plain text with an output
 * limit is held at a token for every byte, as no token is shorter than one, at the dearest rate a
 * prompt can be billed at, and at every token the limit lets each choice write. Anything else holds
 * the whole budget, and the key's next request waits for it.
 */
export function backendReservation(backend: BackendCredentials, model: string, sent: Obj, budget: KeyBudget): KeyBudgetReservation {
  const rate = rateOn(backend, model) ?? highestPublishedRate();
  const dearest = Math.max(rate.input, rate.cacheRead, rate.cacheCreate, rate.cacheCreate1h);
  const limit = Math.max(count(sent.max_tokens), count(sent.max_completion_tokens));
  if (limit === 0 || !isPlainText(sent)) {
    const free = dearest === 0 && rate.output === 0;
    return { count: 1, usd: free ? 0 : budget.usdPerDay ?? 0, tokens: budget.tokensPerDay ?? 0 };
  }
  const prompt = Buffer.byteLength(JSON.stringify(sent));
  const output = Math.min(limit * Math.max(1, count(sent.n)), BUDGET_MOST_TOKENS);
  return holdWithin(budget, { count: 1, usd: (prompt * dearest + output * rate.output) / 1_000_000, tokens: prompt + output });
}

/**
 * A streamed request that also asks for its usage, or null for one that asks already or does not
 * stream. Without the option OpenAI, and the servers that copy it, end a stream with no count.
 */
export function askForUsage(sent: Obj): Buffer | null {
  if (sent.stream !== true) return null;
  const options = isObj(sent.stream_options) ? sent.stream_options : {};
  if (options.include_usage === true) return null;
  return Buffer.from(JSON.stringify({ ...sent, stream_options: { ...options, include_usage: true } }));
}

/** The characters one choice carries: text, shown reasoning, tool names and arguments. */
function choiceChars(choice: Obj): number {
  const part = isObj(choice.message) ? choice.message : isObj(choice.delta) ? choice.delta : {};
  const texts: unknown[] = [part.content, part.reasoning_content ?? part.reasoning, part.refusal];
  // The form tool calls had before `tool_calls`.
  if (isObj(part.function_call)) texts.push(part.function_call.name, part.function_call.arguments);
  if (Array.isArray(part.content)) for (const p of part.content) if (isObj(p)) texts.push(p.text);
  if (Array.isArray(part.tool_calls)) for (const c of part.tool_calls) if (isObj(c) && isObj(c.function)) texts.push(c.function.name, c.function.arguments);
  return texts.reduce<number>((n, t) => n + (typeof t === 'string' ? t.length : 0), 0);
}

/** Where the event that starts at `from` ends, its blank line included; -1 when it is not all there. */
function eventEnd(bytes: Buffer, from: number): number {
  const lf = bytes.indexOf('\n\n', from);
  const crlf = bytes.indexOf('\n\r\n', from);
  if (crlf !== -1 && (lf === -1 || crlf < lf)) return crlf + 3;
  return lf === -1 ? -1 : lf + 2;
}

/** The counts of a `usage` block that are read. */
const USAGE_COUNTS = ['prompt_tokens', 'completion_tokens', 'prompt_tokens_details', 'completion_tokens_details'];

/** The most of one event that is kept back to read it whole. The one dario may keep for itself is far smaller. */
const EVENT_LIMIT = 1024 * 1024;

/** Reads a reply on its way to the client and keeps what it used. */
export class ReplyMeter {
  /** The usage so far: some servers report it once, some as they go, some the prompt first and the rest never. */
  private readonly reported: Obj = {};
  private chars = 0;
  /** Of `chars`, what had come in when the output was last counted. */
  private counted = 0;
  private began = false;
  private held: Buffer = Buffer.alloc(0);

  /**
   * `hideUsage`: dario asked for the usage and the client did not, so the chunk that holds nothing
   * else stays here. A client that never asked for it may not expect a chunk without choices.
   */
  constructor(private readonly hideUsage: boolean) {}

  /** One chunk, or a whole reply. True for the chunk that carries the usage and no choices. */
  see(chunk: unknown): boolean {
    if (!isObj(chunk)) return false;
    const choices = Array.isArray(chunk.choices) ? chunk.choices.filter(isObj) : [];
    if (choices.length > 0) this.began = true;
    for (const choice of choices) this.chars += choiceChars(choice);
    if (isObj(chunk.usage)) {
      // A 0 or a null says nothing was counted, and replaces no count.
      for (const field of USAGE_COUNTS) if (chunk.usage[field]) this.reported[field] = chunk.usage[field];
      if (count(chunk.usage.completion_tokens) > 0) this.counted = this.chars;
      // An amount belongs to the counts it came with: newer ones without it leave none, and 0 is an amount.
      if (count(chunk.usage.prompt_tokens) + count(chunk.usage.completion_tokens) > 0) {
        this.reported.cost = chunk.usage.cost;
        this.reported.is_byok = chunk.usage.is_byok;
      }
    }
    return isObj(chunk.usage) && Array.isArray(chunk.choices) && chunk.choices.length === 0;
  }

  /** Bytes of an event stream: returns what the client is sent of them now. */
  stream(bytes: Buffer): Buffer {
    this.held = Buffer.concat([this.held, bytes]);
    const out: Buffer[] = [];
    let from = 0;
    for (let end = eventEnd(this.held, from); end !== -1; end = eventEnd(this.held, from)) {
      const event = this.held.subarray(from, end);
      if (!this.seeEvent(event)) out.push(event);
      from = end;
    }
    this.held = this.held.subarray(from);
    if (this.held.length > EVENT_LIMIT) {
      out.push(this.held);
      this.chars += this.held.length;
      this.began = true;
      this.held = Buffer.alloc(0);
    }
    return this.hideUsage ? Buffer.concat(out) : bytes;
  }

  /** The stream is over: what is still to be sent, an event without its closing blank line. */
  streamEnd(): Buffer {
    const last = this.held;
    this.held = Buffer.alloc(0);
    const usageOnly = this.seeEvent(last);
    return this.hideUsage && !usageOnly ? last : Buffer.alloc(0);
  }

  /** A reply that came whole. */
  whole(text: string): void {
    try {
      this.see(JSON.parse(text));
    } catch {
      this.began = true;
      this.chars = text.length;
    }
  }

  /**
   * What the reply used: as reported, with an estimate for what was not, the prompt or the output
   * since the last count. Null when it reported nothing and no answer had begun.
   */
  used(sent: unknown): ChatUsage | null {
    const said = readChatUsage(this.reported);
    if (said === null && !this.began) return null;
    const noPrompt = count(this.reported.prompt_tokens) === 0;
    const uncounted = estimateTokens(this.chars - this.counted);
    if (said !== null && !noPrompt && uncounted === 0) return said;
    const base = said ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0, reasoningTokens: 0 };
    return {
      ...base, inputTokens: base.inputTokens + (noPrompt ? estimateTokens(sentChars(sent)) : 0), outputTokens: base.outputTokens + uncounted,
      // An amount reported part way is not what the whole reply cost.
      reportedCost: null, estimated: true,
    };
  }

  private seeEvent(event: Buffer): boolean {
    const data = event.toString().split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5)).join('\n');
    try { return this.see(JSON.parse(data)); } catch { return false; }
  }
}

/** One finished request to a backend, for whoever files it. */
export interface BackendOutcome {
  backend: BackendCredentials;
  model: string;
  /** 499 when the client left, 502 when the reply broke off or could not be used, else the backend's own. */
  status: number;
  stream: boolean;
  /** Null when no answer had begun. */
  used: ChatUsage | null;
  costUsd: number | null;
  ttfbMs: number;
  ms: number;
}

/** The outcome of `sent`, whose reply `meter` has read. */
export function outcomeOf(backend: BackendCredentials, sent: Obj, meter: ReplyMeter, at: { status: number; ttfbMs: number; ms: number }): BackendOutcome {
  const model = typeof sent.model === 'string' ? sent.model : '';
  const used = meter.used(sent);
  return { backend, model, stream: sent.stream === true, used, costUsd: used === null ? 0 : costOn(backend, model, used), ...at };
}
