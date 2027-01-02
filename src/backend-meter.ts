/**
 * What a request to an API-key backend used and what it cost, for the ledger, the key budgets,
 * /analytics and the request log.
 *
 * Tokens are the ones the backend reports. Where its reply ends without them (the client left, the
 * stream died, a server that never reports) they are estimated from what was sent and received. A
 * request the backend took is never counted as nothing: one that was not answered yet, or whose
 * answer does not read, used its prompt at least.
 *
 * A cost needs a price somebody stated: the one saved with the backend (`dario backend price`),
 * OpenAI's published one on OpenAI's own host, or the amount OpenRouter reports per request. dario
 * guesses none. Without one the tokens count, the cost is null, and a key whose budget is in
 * dollars is refused before anything is sent.
 */
import { costAtRate, estimateTokens, hasPublishedRate, pricingRateFor, providerOfModel, type PricedTokens, type Rate } from './analytics.js';
import { sentChars } from './codex-backend.js';
import { EventStream, type StreamEvent } from './event-stream.js';
import type { KeyBudget, KeyBudgetReservation } from './keys.js';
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

/** Whether two names are one model's to a backend. Many read a name in any case, so a price is set, cleared and found by this. */
export const sameModel = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** On OpenRouter, and on a gateway in front of it, a model name with this ending buys a web search with each request. */
export const buysSearch = (model: string): boolean => /:online$/i.test(model.trim());

/** What `backend` charges for `model`, known before the request is sent; null when nobody has said. */
export function rateOn(backend: BackendCredentials, model: string, atMs: number = Date.now()): (Rate & { listed?: boolean }) | null {
  if (buysSearch(model)) return null;
  const prices: unknown = backend.prices;
  if (isObj(prices)) {
    const own = Object.keys(prices).filter((id) => sameModel(id, model));
    // Two prices for one model, which only an edit by hand can leave, are none.
    if (own.length > 1) return null;
    const id = own[0] ?? ANY_MODEL;
    const p = Object.hasOwn(prices, id) ? prices[id] : undefined;
    if (p !== undefined) {
      // The file is the owner's to edit: a price that does not read as one is no price.
      const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
      if (!isObj(p) || !valid(p.input) || !valid(p.output) || (p.cachedInput !== undefined && !valid(p.cachedInput))) return null;
      return { input: p.input, output: p.output, cacheRead: p.cachedInput ?? p.input, cacheCreate: p.input, cacheCreate1h: p.input };
    }
  }
  // The list has its names in small letters. Any case finds them, as with a price the owner set.
  const name = model.trim().toLowerCase();
  return isOpenAIHost(backend) && providerOfModel(name) === 'openai' && hasPublishedRate(name) ? { ...pricingRateFor(name, atMs), listed: true } : null;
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

const within = (usage: Obj, group: string, part: string): number => { const g = usage[group]; return isObj(g) ? count(g[part]) : 0; };
/** What a `usage` block says was sent: never less than the parts of it that were read from a cache or written to one. */
const promptOf = (usage: Obj): number =>
  Math.max(count(usage.prompt_tokens), within(usage, 'prompt_tokens_details', 'cached_tokens') + within(usage, 'prompt_tokens_details', 'cache_write_tokens'));
/** What it says came back, by that count or by the total: some servers have reasoning in the total only. */
const outputOf = (usage: Obj): number =>
  Math.max(count(usage.completion_tokens), promptOf(usage) > 0 ? count(usage.total_tokens) - promptOf(usage) : 0);

/** The `usage` of a Chat Completions reply, or null when it holds no count. No count in it is made smaller to fit another. */
export function readChatUsage(usage: unknown): ChatUsage | null {
  if (!isObj(usage)) return null;
  const prompt = promptOf(usage);
  const reasoningTokens = within(usage, 'completion_tokens_details', 'reasoning_tokens');
  const output = Math.max(outputOf(usage), reasoningTokens);
  if (prompt + output === 0) return null;
  const cacheReadTokens = within(usage, 'prompt_tokens_details', 'cached_tokens');
  const cacheCreateTokens = within(usage, 'prompt_tokens_details', 'cache_write_tokens');
  return {
    inputTokens: prompt - cacheReadTokens - cacheCreateTokens, outputTokens: output, cacheReadTokens, cacheCreateTokens, reasoningTokens,
    // With the user's own provider key behind OpenRouter, that provider bills too and the amount is not the whole cost.
    reportedCost: typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0 && usage.is_byok !== true ? usage.cost : null,
    estimated: false,
  };
}

/**
 * OpenAI lists a second price for a request with more input than this, cached input included:
 * twice the input prices and one and a half times the output price, for all of the request. Its
 * table names the models without one.
 */
const OPENAI_LONG_PROMPT = 272_000;
const ONE_PRICE = /^gpt-5\.4-(mini|nano)/i;

/** What `used` cost on `backend`, USD; null when its price is not known. */
export function costOn(backend: BackendCredentials, model: string, used: ChatUsage): number | null {
  if (used.reportedCost !== null && reportsCost(backend)) return used.reportedCost;
  const rate = rateOn(backend, model);
  if (rate === null) return null;
  const long = rate.listed === true && !ONE_PRICE.test(model.trim()) && used.inputTokens + used.cacheReadTokens + used.cacheCreateTokens > OPENAI_LONG_PROMPT;
  return costAtRate(rate, used) + (long ? costAtRate(rate, { ...used, outputTokens: used.outputTokens / 2 }) : 0);
}

/** Fields of a request that cost the tokens of the model it names, and nothing else. */
const TOKEN_FIELDS = new Set([
  'model', 'messages', 'tools', 'tool_choice', 'parallel_tool_calls', 'functions', 'function_call', 'max_tokens', 'max_completion_tokens', 'n', 'stream', 'stream_options',
  'temperature', 'top_p', 'top_k', 'top_a', 'min_p', 'typical_p', 'frequency_penalty', 'presence_penalty', 'repetition_penalty', 'repeat_penalty', 'length_penalty',
  'stop', 'stop_token_ids', 'seed', 'logit_bias', 'logprobs', 'top_logprobs', 'min_tokens', 'ignore_eos', 'skip_special_tokens',
  'response_format', 'structured_outputs', 'guided_json', 'guided_regex', 'guided_choice', 'guided_grammar', 'grammar', 'json_schema', 'chat_template_kwargs', 'prediction',
  'reasoning_effort', 'reasoning', 'reasoning_format', 'include_reasoning', 'thinking', 'think', 'verbosity', 'user', 'metadata', 'store', 'usage',
  'prompt_cache_key', 'safety_identifier', 'cache_prompt', 'keep_alive', 'options', 'service_tier',
]);
/** Tools the client runs, and the fields that describe one, in the forms of Chat Completions and Messages. */
const TOKEN_TOOLS = new Set<unknown>(['function', 'custom']);
const TOOL_FIELDS = new Set(['type', 'function', 'custom', 'name', 'description', 'parameters', 'input_schema', 'strict', 'format', 'cache_control']);
const TOKEN_TIERS = new Set<unknown>(['auto', 'default', 'flex']);

/** Where a message or a tool holds others that may carry a cache mark of their own. A tool's parameters are the client's and are left alone. */
const MARKED_WITHIN = ['content', 'tool_calls', 'function'];

/** Messages or tools without the marks that have a gateway write them to a cache, at a price of its own. */
function withoutCacheMarks(value: unknown, left: string[]): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => withoutCacheMarks(item, left));
  if (!isObj(value)) return value;
  const { cache_control: mark, ...rest } = value;
  if (mark != null && !left.includes('cache_control')) left.push('cache_control');
  for (const field of MARKED_WITHIN) if (typeof rest[field] === 'object') rest[field] = withoutCacheMarks(rest[field], left);
  return rest;
}

/**
 * The tools that cost their tokens and no more, since the client runs them. What a tool holds decides,
 * and not its `type` alone: Mistral takes a function without one, and LiteLLM drops it and goes by the
 * rest, which makes `{type: 'function', googleSearch: {}}` a search.
 */
function clientTools(field: string, tools: unknown[], left: string[]): unknown[] {
  // A set: the key's holder writes the names, and as many as fit in a request.
  const names = new Set<string>();
  const leave = (name: unknown): void => { names.add(`${field}.${typeof name === 'string' ? name : '?'}`); };
  const kept = tools.flatMap((tool) => {
    const type = isObj(tool) ? tool.type ?? 'function' : null;
    if (!isObj(tool) || !TOKEN_TOOLS.has(type)) { leave(type); return []; }
    const other = Object.keys(tool).filter((f) => !TOOL_FIELDS.has(f) && tool[f] != null);
    other.forEach(leave);
    const known = Object.fromEntries(Object.entries(tool).filter(([f]) => TOOL_FIELDS.has(f)));
    if (isObj(known.function) || isObj(known.custom) || typeof known.name === 'string') return [known];
    if (other.length === 0) leave(null);
    return [];
  });
  for (const name of names) left.push(name);
  return kept;
}

/**
 * A request as a budget in dollars lets it go out, where a price per token has to cover it. The
 * key's holder writes the request, so what is not known to be covered does not go. `left`: what is
 * billed beside the tokens or at another price and was taken out: a search, a tool the backend
 * runs, a faster tier, a cache that is kept longer or, where the backend does not report its cost,
 * one the request itself asks to be written.
 * `refused`: a field that may cost anything, such as one that lets the backend answer with another
 * model; taking that out could change what the client relies on.
 */
export function atTokenPrice(backend: BackendCredentials, request: Obj): { sent: Obj; left: string[] } | { refused: string } {
  const { service_tier: tier, web_search_options: search, prompt_cache_retention: kept, ...sent } = request;
  const left: string[] = [];
  if (TOKEN_TIERS.has(tier)) sent.service_tier = tier;
  else if (tier != null) left.push('service_tier');
  if (search != null) left.push('web_search_options');
  if (kept != null) left.push('prompt_cache_retention');
  if (!reportsCost(backend)) for (const field of ['messages', 'tools', 'functions']) if (sent[field] !== undefined) sent[field] = withoutCacheMarks(sent[field], left);
  // `functions` is the older form of `tools`, and gateways read both.
  for (const field of ['tools', 'functions']) {
    const tools = sent[field];
    if (Array.isArray(tools)) sent[field] = clientTools(field, tools, left);
  }
  if (Array.isArray(sent.functions) && sent.functions.length === 0) for (const field of ['functions', 'function_call']) delete sent[field];
  if (Array.isArray(sent.tools)) {
    // A choice of a tool that is gone, or of none at all, is refused by the backend.
    const chosen = isObj(sent.tool_choice) ? sent.tool_choice.type : null;
    if (typeof chosen === 'string' && left.includes(`tools.${chosen}`)) delete sent.tool_choice;
    if (sent.tools.length === 0) for (const field of ['tools', 'tool_choice', 'parallel_tool_calls']) delete sent[field];
  }
  const unknown = Object.keys(sent).filter((f) => !TOKEN_FIELDS.has(f) && sent[f] != null);
  return unknown.length > 0 ? { refused: unknown[0]! } : { sent, left };
}

/**
 * What to hold against a key's budget while the request is out: all of it, so a key with a budget
 * runs one request at a time on API-key backends. Nothing here bounds what one will be billed. The
 * key's holder writes the request, and the backend may add to it by itself: a search that a model's
 * name buys, a prompt of its own. Only a backend the owner calls free, and that names no price of
 * its own, takes no dollars.
 */
export function backendReservation(backend: BackendCredentials, model: string, budget: KeyBudget): KeyBudgetReservation {
  const rate = rateOn(backend, model);
  const free = rate !== null && !reportsCost(backend) && rate.input === 0 && rate.output === 0 && rate.cacheRead === 0;
  return { count: 1, usd: free ? 0 : budget.usdPerDay ?? 0, tokens: budget.tokensPerDay ?? 0 };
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

/** A tool call's arguments as text: most servers send a string, some the object itself. */
export const argumentsText = (args: unknown): string => (typeof args === 'string' ? args : args == null ? '' : JSON.stringify(args));

/** What in a choice is no text the model wrote: what things are, bytes, and a provider's own copy of the rest. */
const NOT_TEXT = new Set(['role', 'id', 'type', 'index', 'tool_call_id', 'signature', 'thought_signature', 'encrypted_content', 'extra_content', 'provider_specific_fields', 'data', 'b64_json']);
/** Where servers put the reasoning they show. Some put the same in two or three of these. */
const REASONING = new Set(['reasoning_content', 'reasoning', 'thinking', 'thinking_blocks', 'reasoning_details']);

/** The characters of all else, in whatever form a server sends it: text, reasoning, a call to a tool of any kind. */
function textChars(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) return value.reduce<number>((n, v) => n + textChars(v), 0);
  if (!isObj(value)) return 0;
  return Object.entries(value).reduce((n, [field, v]) => {
    if (NOT_TEXT.has(field) || (field === 'url' && typeof v === 'string' && v.startsWith('data:'))) return n;
    return n + (field === 'arguments' || field === 'input' ? argumentsText(v).length : textChars(v));
  }, 0);
}

/** The characters one choice carries. */
function choiceChars(choice: Obj): number {
  const part = isObj(choice.message) ? choice.message : isObj(choice.delta) ? choice.delta : {};
  const fields = Object.entries(part);
  return textChars(Object.fromEntries(fields.filter(([f]) => !REASONING.has(f))))
    + fields.reduce((most, [f, v]) => (REASONING.has(f) ? Math.max(most, textChars(v)) : most), 0);
}

/** The tokens a `usage` block counts, by whichever of its fields has them all. */
const allTokens = (usage: Obj): number => Math.max(count(usage.total_tokens), count(usage.prompt_tokens) + count(usage.completion_tokens));

/** Every count of a `usage` block that readChatUsage reads, each by itself: a report may hold any of them. */
const USAGE_COUNTS = [
  ['prompt_tokens'], ['completion_tokens'], ['total_tokens'],
  ['prompt_tokens_details', 'cached_tokens'], ['prompt_tokens_details', 'cache_write_tokens'], ['completion_tokens_details', 'reasoning_tokens'],
] as const;

/** The most of one event that is kept back to read it whole. The one dario may keep for itself is far smaller. */
const EVENT_LIMIT = 1024 * 1024;

/** One event of a reply, counted. */
export interface SeenEvent {
  raw: Buffer;
  /** Its text, `[DONE]` at the end of most streams. */
  data: string;
  /** The same as JSON; undefined when it does not read. */
  chunk: unknown;
  /** It carries the usage and no choices. */
  usageOnly: boolean;
}

/**
 * One request to a backend, from its sending to its end: whether the backend took it, and what came
 * back. Every send and every byte of a reply goes through here, and `used` counts what is left over,
 * so that the count is right wherever a request ends.
 */
export class ReplyMeter {
  /** Whether the backend took the request: false before it is sent, null while the backend has not said. */
  private taken: boolean | null = false;
  /** The usage so far: some servers report it once, some as they go, some the prompt first and the rest never. */
  private readonly reported: Obj = {};
  private chars = 0;
  /** Of `chars`, what had come in when the output was last counted. */
  private counted = 0;
  /** The same for the last completion count, and for the last total: as far as each other, they are of the same output. */
  private completed = -1;
  private totalled = 0;
  private readonly framing = new EventStream();
  /** The start of the event that is coming in went on already. */
  private torn = false;
  /** What has come in of a reply that is no stream. */
  private readonly parts: Uint8Array[] = [];

  /**
   * `hideUsage`: dario asked for the usage and the client did not, so the chunk that holds nothing
   * else stays here. A client that never asked for it may not expect a chunk without choices.
   */
  constructor(public hideUsage: boolean) {}

  /**
   * Sends the request, or sends it again, and keeps what the backend says to it before its answer is
   * read. A refusal nobody is there to read ends the request.
   */
  async send(abort: AbortController, clientGone: () => boolean, request: () => Promise<Response>): Promise<Response> {
    if (!abort.signal.aborted) this.taken = null;
    const reply = await request();
    this.taken = reply.ok;
    if (!reply.ok && clientGone()) abort.abort();
    return reply;
  }

  /** Whether the backend may bill for it. `cutOff`: dario stopped waiting, which a backend that was at work bills for. */
  billed(cutOff: boolean): boolean {
    return this.taken ?? cutOff;
  }

  /** One chunk, or a whole reply. True for the chunk that carries the usage and no choices. */
  see(chunk: unknown): boolean {
    if (!isObj(chunk)) return false;
    const choices = Array.isArray(chunk.choices) ? chunk.choices.filter(isObj) : [];
    for (const choice of choices) this.chars += choiceChars(choice);
    if (isObj(chunk.usage)) {
      const said = chunk.usage;
      // A 0, a null or a text says nothing was counted, and replaces no count.
      for (const [field, part] of USAGE_COUNTS) {
        const n = part === undefined ? count(said[field]) : within(said, field, part);
        if (n > 0) this.reported[field] = part === undefined ? n : { ...(this.reported[field] as Obj | undefined), [part]: n };
      }
      // Whether the prompt is known yet or comes later: what the output is follows from all reports together.
      if (count(said.completion_tokens) > 0) this.completed = this.chars;
      if (count(said.total_tokens) > 0) this.totalled = this.chars;
      if (count(said.completion_tokens) > 0 || count(said.total_tokens) > count(this.reported.prompt_tokens)) this.counted = this.chars;
      // OpenRouter, whose amount is the one that is used, reports once, at the end and all together. So no amount is put
      // together here: one that is not in the last report, beside all the tokens, is none, and the price is used.
      this.reported.cost = allTokens(said) === allTokens(this.reported) ? said.cost : undefined;
      // Whichever report says that another bill comes with it.
      if (said.is_byok === true) this.reported.is_byok = true;
    }
    return isObj(chunk.usage) && Array.isArray(chunk.choices) && chunk.choices.length === 0;
  }

  /** Bytes of an event stream: the events that are complete with them, all counted before one is used. */
  events(bytes: Uint8Array): SeenEvent[] {
    return this.framing.push(bytes).map((event) => this.seeEvent(event));
  }

  /** The stream is over, or broke off: what came in of an event without its closing blank line. */
  lastEvent(): SeenEvent {
    return this.seeEvent(this.framing.take());
  }

  /** The same bytes as the client gets them: without the usage it did not ask for, and a long event in pieces. */
  stream(bytes: Buffer): Buffer {
    const out = this.events(bytes).filter((event) => !event.usageOnly).map((event) => event.raw);
    if (this.framing.heldBytes > EVENT_LIMIT) {
      const { raw } = this.framing.take();
      out.push(raw);
      this.chars += raw.length;
      this.torn = true;
    }
    return this.hideUsage ? Buffer.concat(out) : bytes;
  }

  /** And what the client still gets when the stream is over. */
  streamEnd(): Buffer {
    const last = this.lastEvent();
    return this.hideUsage && !last.usageOnly ? last.raw : Buffer.alloc(0);
  }

  /** Bytes of a reply that is no stream. */
  part(bytes: Uint8Array): void {
    this.parts.push(bytes);
  }

  /** That reply as JSON, once it is all there. Throws when it does not read. */
  reply(): unknown {
    const text = new TextDecoder().decode(Buffer.concat(this.parts.splice(0)));
    return this.parse(text).chunk;
  }

  /** Throws when it is not JSON, and counts its length: it was paid for all the same. */
  private parse(text: string): { chunk: unknown; usageOnly: boolean } {
    try {
      const chunk: unknown = JSON.parse(text);
      return { chunk, usageOnly: this.see(chunk) };
    } catch (err) {
      this.chars += text.length;
      throw err;
    }
  }

  /**
   * What a request the backend took used: as reported, with an estimate for what was not, the
   * prompt or the output since the last count.
   */
  used(sent: unknown): ChatUsage {
    // What came in before a reply broke off.
    this.lastEvent();
    if (this.parts.length > 0) try { this.reply(); } catch { /* counted by its length */ }
    // An estimate takes the place of a count that is missing, and then all of it is read as one report.
    const usage = { ...this.reported };
    const noPrompt = count(usage.prompt_tokens) === 0;
    if (noPrompt) usage.prompt_tokens = this.promptEstimate(sent);
    const output = outputOf(usage);
    // Reports that come to no output counted none of the text.
    const uncounted = estimateTokens(this.chars - (output > 0 ? this.counted : 0));
    if (uncounted > 0) usage.completion_tokens = output + uncounted;
    const read = readChatUsage(usage) ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0, reasoningTokens: 0, reportedCost: null, estimated: true };
    // An amount reported part way is not what the whole reply cost.
    return noPrompt || uncounted > 0 ? { ...read, reportedCost: null, estimated: true } : read;
  }

  /** The prompt by its length. Where a total was reported, no more than that leaves beside the output, so the two come to it. */
  private promptEstimate(sent: unknown): number {
    const guess = estimateTokens(sentChars(sent));
    const total = count(this.reported.total_tokens);
    const stated = Math.max(count(this.reported.completion_tokens), within(this.reported, 'completion_tokens_details', 'reasoning_tokens'));
    if (total <= stated) return guess;
    // With the output known as well, the prompt is what is left and no guess.
    if (this.completed === this.totalled) return total - stated;
    const then = estimateTokens(this.totalled);
    // An output counted later than the total is more than the total holds, so the prompt is no less than it leaves.
    return this.completed > this.totalled ? Math.max(total - stated, Math.min(guess, total - then)) : Math.max(1, Math.min(guess, total - Math.max(stated, then)));
  }

  private seeEvent(event: StreamEvent): SeenEvent {
    const { raw } = event;
    const data = event.data.trim();
    const unread = { raw, data, chunk: undefined, usageOnly: false };
    if (this.torn) {
      this.torn = false;
      this.chars += raw.length;
      return unread;
    }
    if (data === '' || data === '[DONE]') return unread;
    try { return { raw, data, ...this.parse(data) }; } catch { return unread; }
  }
}

/** One finished request to a backend, for whoever files it. */
export interface BackendOutcome {
  backend: BackendCredentials;
  model: string;
  /** 499 when the client left, 502 when the reply broke off or could not be used, else the backend's own. */
  status: number;
  stream: boolean;
  /** Null when the backend did not take the request. */
  used: ChatUsage | null;
  costUsd: number | null;
  ttfbMs: number;
  ms: number;
}

/** The outcome of `sent`, which went through `meter`. `cutOff`: see ReplyMeter.billed. */
export function outcomeOf(backend: BackendCredentials, sent: Obj, meter: ReplyMeter, cutOff: boolean, at: { status: number; ttfbMs: number; ms: number }): BackendOutcome {
  const model = typeof sent.model === 'string' ? sent.model : '';
  const used = meter.billed(cutOff) ? meter.used(sent) : null;
  return { backend, model, stream: sent.stream === true, used, costUsd: used === null ? 0 : costOn(backend, model, used), ...at };
}
