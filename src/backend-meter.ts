/**
 * What a request to an API-key backend used and what it cost, for the ledger, /analytics and the
 * request log.
 *
 * Tokens are the ones the backend reports. Where it reports none (the client left, the stream died,
 * a server that never says) what the request used is unknown, and is filed as that. dario estimates
 * nothing here, which is why no daily budget holds on these backends.
 *
 * A cost needs a price somebody stated: the one saved with the backend (`dario backend price`),
 * OpenAI's published one on OpenAI's own host, or the amount OpenRouter reports per request. dario
 * guesses none. Without one the tokens count and the cost is null.
 */
import { costAtRate, hasPublishedRate, pricingRateFor, providerOfModel, type PricedTokens, type Rate } from './analytics.js';
import { EventStream, type StreamEvent } from './event-stream.js';
import type { BackendCredentials } from './openai-backend.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/**
 * A token count as a report gives it: undefined when it gives no number, NaN when the number is no
 * count. A count is a nonnegative whole number a double holds exactly: JSON's 1e400 reads as Infinity.
 */
const tokensIn = (v: unknown): number | undefined => (typeof v !== 'number' ? undefined : Number.isSafeInteger(v) && v >= 0 ? v : NaN);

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
/** Gemini's own endpoint counts what the model thought in the total and nowhere else, and bills it as output. */
const thinksInTotal = (backend: BackendCredentials | undefined): boolean => backend !== undefined && hostOf(backend) === 'generativelanguage.googleapis.com';

/** Whether two names are one model's to a backend. Many read a name in any case, so a price is set, cleared and found by this. */
export const sameModel = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What `backend` charges for `model`, known before the request is sent; null when nobody has said. */
export function rateOn(backend: BackendCredentials, model: string, atMs: number = Date.now()): (Rate & { listed?: boolean }) | null {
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
  /** What the backend says the request cost, in its own currency; null when it says nothing. */
  reportedCost: number | null;
}

const within = (usage: Obj, group: string, part: string): number => { const g = usage[group]; return isObj(g) ? tokensIn(g[part]) ?? 0 : 0; };

/**
 * The `usage` of a whole Chat Completions reply, or null for one that lacks the prompt or the output, has a
 * number that is no count, or whose counts do not add up. A total above the two is reasoning where the
 * report says so. Anywhere else nobody knows what it is: Mistral has the sound that was sent in it.
 */
export function readChatUsage(usage: unknown, backend?: BackendCredentials): ChatUsage | null {
  if (!isObj(usage)) return null;
  const prompt = tokensIn(usage.prompt_tokens);
  const completion = tokensIn(usage.completion_tokens);
  const total = tokensIn(usage.total_tokens) ?? 0;
  const reasoningTokens = within(usage, 'completion_tokens_details', 'reasoning_tokens');
  // Moonshot, and Together for some models, have it beside the other counts.
  const cacheReadTokens = Math.max(within(usage, 'prompt_tokens_details', 'cached_tokens'), tokensIn(usage.cached_tokens) ?? 0);
  const cacheCreateTokens = within(usage, 'prompt_tokens_details', 'cache_write_tokens');
  // Every count is checked before any arithmetic: NaN marks one that is no count.
  if (prompt === undefined || completion === undefined || ![prompt, completion, total, reasoningTokens, cacheReadTokens, cacheCreateTokens].every(Number.isFinite)) return null;
  const beside = total > 0 ? total - prompt - completion : 0;
  const outputTokens = completion + beside;
  if (prompt === 0 || cacheReadTokens + cacheCreateTokens > prompt || reasoningTokens > outputTokens) return null;
  if (beside < 0 || (beside > 0 && beside !== reasoningTokens && !thinksInTotal(backend))) return null;
  return {
    inputTokens: prompt - cacheReadTokens - cacheCreateTokens, outputTokens, cacheReadTokens, cacheCreateTokens, reasoningTokens,
    // With the user's own provider key behind OpenRouter, that provider bills too and the amount is not the whole cost.
    reportedCost: typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0 && usage.is_byok !== true ? usage.cost : null,
  };
}

/**
 * OpenAI lists a second price for a request with more input than this, cached input included:
 * twice the input prices and one and a half times the output price, for all of the request. Its
 * table names the models without one.
 */
const OPENAI_LONG_PROMPT = 272_000;
const ONE_PRICE = /^gpt-5\.4-(mini|nano)/i;

/** What `used` cost on `backend`, USD; null when its price is not known. OpenAI's list is for its default `tier`: flex costs less, priority more. */
export function costOn(backend: BackendCredentials, model: string, used: ChatUsage, tier: unknown = null): number | null {
  if (used.reportedCost !== null && reportsCost(backend)) return used.reportedCost;
  const rate = rateOn(backend, model);
  if (rate === null || (rate.listed === true && tier !== null && tier !== 'default')) return null;
  const long = rate.listed === true && !ONE_PRICE.test(model.trim()) && used.inputTokens + used.cacheReadTokens + used.cacheCreateTokens > OPENAI_LONG_PROMPT;
  return costAtRate(rate, used) + (long ? costAtRate(rate, { ...used, outputTokens: used.outputTokens / 2 }) : 0);
}

/**
 * The body of a streamed request with the field that asks for its usage at its end, or null for one that
 * does not stream or sets `stream_options` itself. Without it OpenAI, and the servers that copy it, end
 * a stream with no count. `sent` is the body as JSON; it goes out as the client wrote it.
 */
export function askForUsage(sent: Obj, body: Buffer): Buffer | null {
  if (sent.stream !== true || sent.stream_options !== undefined) return null;
  const end = body.lastIndexOf('}');
  return Buffer.concat([body.subarray(0, end), Buffer.from(',"stream_options":{"include_usage":true}'), body.subarray(end)]);
}

/** Whether a choice of a stream brings more of the answer: anything but its role, empty fields and its end. */
function saysMore(choice: Obj): boolean {
  // Some servers send a whole message in place of a piece.
  const part = isObj(choice.message) ? choice.message : choice.delta;
  return isObj(part) && Object.entries(part).some(([field, v]) => field !== 'role' && v != null && v !== '' && !(Array.isArray(v) && v.length === 0));
}

/** A value that holds nothing: null, zero, empty, false, or a group of such. */
const holdsNothing = (v: unknown): boolean => v == null || v === 0 || v === '' || v === false || (typeof v === 'object' && Object.values(v).every(holdsNothing));

/**
 * Whether `usage` is no report at all: absent, null, or an object of zeros and nulls, which some servers
 * send until they know. Anything else, a string such as "unavailable" included, is a report.
 */
const noReport = (usage: unknown): boolean => usage == null || (isObj(usage) && holdsNothing(usage));

const tokensOf = (used: ChatUsage): number => used.inputTokens + used.cacheReadTokens + used.cacheCreateTokens + used.outputTokens;

/** The most of one event that is kept back to read it whole. The one dario may keep for itself is far smaller. */
const EVENT_LIMIT = 1024 * 1024;

/** One event of a reply. */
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
 * One request to a backend, from its sending to its end: whether the backend took it, and what it
 * said the request used. Every send and every byte of a reply goes through here.
 */
export class ReplyMeter {
  /** Whether the backend took the request: false before it is sent, null while the backend has not said. */
  private taken: boolean | null = false;
  private usage: ChatUsage | null = null;
  /** The most tokens of any report. */
  private most = 0;
  /** The `service_tier` the backend says it served the request in. */
  tier: string | null = null;
  /** The choices that began, and those that said why they stopped, by their index. */
  private readonly begun = new Set<unknown>();
  private readonly finished = new Set<unknown>();
  /** The reply came to its end. */
  private ended = false;
  /** The backend said that it failed, in a reply that began as a good one, or sent what does not read. */
  private failed = false;
  private readonly framing = new EventStream();
  /** The start of the event that is coming in went on already. */
  private torn = false;
  /** What has come in of a reply that is no stream. */
  private readonly parts: Uint8Array[] = [];

  /**
   * `hideUsage`: dario asked for the usage and the client did not, so the chunk that holds nothing
   * else stays here. A client that never asked for it may not expect a chunk without choices.
   * `asked`: the request's `n`, how many choices it asks for.
   */
  constructor(public hideUsage: boolean, private readonly asked: unknown = 1, private readonly backend?: BackendCredentials) {}

  /** Sends the request, or sends it again, and keeps what the backend says to it before its answer is read. */
  async send(signal: AbortSignal, request: () => Promise<Response>): Promise<Response> {
    if (!signal.aborted) this.taken = null;
    const reply = await request();
    this.taken = reply.ok;
    return reply;
  }

  /** Whether the backend may bill for it. `cutOff`: dario stopped waiting, which a backend that was at work bills for. */
  billed(cutOff: boolean): boolean {
    return this.taken ?? cutOff;
  }

  /**
   * What the backend says the request has used so far: most say it once, some as they go. The last
   * report stands, by itself. One that cannot be read, or that has less than one before it, leaves
   * open what the request used, and so does a `usage` that is no object.
   */
  report(usage: unknown): void {
    if (noReport(usage)) return;
    const said = readChatUsage(usage, this.backend);
    this.usage = said !== null && tokensOf(said) >= this.most ? said : null;
    if (said !== null) this.most = Math.max(this.most, tokensOf(said));
  }

  /** One chunk, or a whole reply. True for the chunk that carries the usage and no choices. */
  see(chunk: unknown): boolean {
    if (!isObj(chunk)) return false;
    const choices = Array.isArray(chunk.choices) ? chunk.choices.filter(isObj) : [];
    // What was reported before more of the answer came is not all of it.
    if (choices.some(saysMore)) this.usage = null;
    this.report(chunk.usage);
    for (const { index = 0, finish_reason: reason } of choices) {
      this.begun.add(index);
      if (typeof reason === 'string' && reason !== '') this.finished.add(index);
      if (reason === 'error') this.failed = true;
    }
    if (chunk.error != null) this.failed = true;
    if (typeof chunk.service_tier === 'string') this.tier = chunk.service_tier;
    return isObj(chunk.usage) && chunk.error == null && (chunk.choices == null || (Array.isArray(chunk.choices) && chunk.choices.length === 0));
  }

  /** Bytes of an event stream: the events that are complete with them, the usage of all of them read before one is used. */
  events(bytes: Uint8Array): SeenEvent[] {
    return this.framing.push(bytes).map((event) => this.seeEvent(event));
  }

  /**
   * The stream closed: what came in of an event without its closing blank line. A server that sends no
   * `[DONE]` has come to the end when every choice has, the ones asked for and the ones that began.
   */
  lastEvent(): SeenEvent {
    const last = this.seeEvent(this.framing.take());
    const asked = this.asked ?? 1;
    let all = typeof asked === 'number' && this.finished.size === this.begun.size;
    for (let index = 0; all && index < Number(asked); index++) all = this.finished.has(index);
    if (all) this.ended = true;
    return last;
  }

  /** The same bytes as the client gets them: without the usage it did not ask for, and a long event in pieces. */
  stream(bytes: Buffer): Buffer {
    const out = this.events(bytes).filter((event) => !event.usageOnly).map((event) => event.raw);
    if (this.framing.heldBytes > EVENT_LIMIT) {
      // Not the last three bytes, which may begin the event's end. It may hold more of the answer.
      const { raw } = this.framing.take(3);
      out.push(raw);
      this.torn = true;
      this.usage = null;
    }
    return this.hideUsage ? Buffer.concat(out) : bytes;
  }

  /** And what the client still gets when the stream closed. */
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
    const chunk: unknown = JSON.parse(text);
    this.see(chunk);
    this.ended = isObj(chunk);
    return chunk;
  }

  /** Whether there was a reply, it came to its end and was no error. */
  get whole(): boolean {
    if (this.parts.length > 0) try { this.reply(); } catch { /* cut off, or no JSON */ }
    return this.ended && !this.failed && this.begun.size > 0;
  }

  /**
   * What the request used, or null when the backend did not say. That is known of a whole reply only:
   * before its end a server that reports as it goes has reported a part.
   */
  used(): ChatUsage | null {
    return this.whole ? this.usage : null;
  }

  private seeEvent(event: StreamEvent): SeenEvent {
    const { raw } = event;
    const data = event.data.trim();
    const unread = { raw, data, chunk: undefined, usageOnly: false };
    if (this.torn) {
      this.torn = false;
      return unread;
    }
    if (data === '[DONE]') this.ended = true;
    if (data === '' || data === '[DONE]') return unread;
    try {
      const chunk: unknown = JSON.parse(data);
      return { raw, data, chunk, usageOnly: this.see(chunk) };
    } catch {
      // Nobody knows what was in it.
      this.failed = true;
      return unread;
    }
  }
}

/** One finished request to a backend, for whoever files it. */
export interface BackendOutcome {
  backend: BackendCredentials;
  model: string;
  /** 499 when the client left, 502 when the reply broke off or could not be used, else the backend's own. */
  status: number;
  stream: boolean;
  /** Null when the backend did not say, or did not take the request. */
  used: ChatUsage | null;
  /** It may have taken the request and did not say what that used. */
  usageUnknown: boolean;
  /** USD; null when it is not known. */
  costUsd: number | null;
  ttfbMs: number;
  ms: number;
}

/** The outcome of `sent`, which went through `meter`. `cutOff`: see ReplyMeter.billed. */
export function outcomeOf(backend: BackendCredentials, sent: Obj, meter: ReplyMeter, cutOff: boolean, at: { status: number; ttfbMs: number; ms: number }): BackendOutcome {
  const model = typeof sent.model === 'string' ? sent.model : '';
  const billed = meter.billed(cutOff);
  const used = billed ? meter.used() : null;
  const costUsd = used !== null ? costOn(backend, model, used, meter.tier ?? sent.service_tier) : billed ? null : 0;
  return { backend, model, stream: sent.stream === true, used, usageUnknown: billed && used === null, costUsd, ...at };
}
