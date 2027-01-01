/**
 * A Messages request answered by an OpenAI-compatible backend: the request goes out as Chat
 * Completions and the reply comes back as Messages.
 *
 * The backend speaks Chat Completions only (src/openai-backend.ts), and /v1/chat/completions
 * clients reach it as they are. This is the way in for Claude Code and the Anthropic SDKs.
 *
 * What the backend cannot be told is never dropped in silence. Content it would have to have seen
 * to answer (a PDF, a hosted tool's results) refuses the request by name. A setting with no Chat
 * Completions counterpart is left out and listed in `notSent`, which the response carries in
 * x-dario-fields-not-sent.
 */
import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { chunksUntil, textUntil, upstreamDeadline } from './upstream-deadline.js';
import { sendAskingForUsage, type BackendCredentials } from './openai-backend.js';
import { ReplyMeter, argumentsText, readChatUsage, isOpenAIHost, outcomeOf, type BackendOutcome, type SeenEvent } from './backend-meter.js';
import {
  createAnthropicMessageAssembler, formatResponsesAnthropicSSE,
  type AnthropicStopReason, type ResponsesAnthropicStreamEvent as MessagesEvent,
} from './anthropic-responses-translate.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);

/** The request holds something the backend cannot be given. The message names it, for the client. */
export class NotOnBackendError extends Error {}

// ── request ──

function imagePart(block: Obj): Obj {
  const source = isObj(block.source) ? block.source : {};
  if (source.type === 'base64') return { type: 'image_url', image_url: { url: `data:${str(source.media_type)};base64,${str(source.data)}` } };
  if (source.type === 'url') return { type: 'image_url', image_url: { url: str(source.url) } };
  throw new NotOnBackendError(`an image with a "${str(source.type)}" source cannot be sent to an API-key backend; send it as base64 or a URL`);
}

const unsendable = (type: unknown): NotOnBackendError =>
  new NotOnBackendError(`a "${str(type)}" content block cannot be sent to an API-key backend, which takes text, images, tool calls and tool results`);

/** Text blocks as one string when there is nothing else: some local servers take no content list. */
function chatContent(parts: Obj[]): string | Obj[] {
  return parts.every((p) => p.type === 'text') ? parts.map((p) => str(p.text)).join('\n\n') : parts;
}

const contentParts = (content: unknown): Obj[] => (typeof content === 'string' ? [{ type: 'text', text: content }] : list(content));

/**
 * A user turn: its tool results first, each a `tool` message answering the call it names, then the
 * rest as one user message. A `tool` message holds text only, so an image a tool returned follows
 * in the user message, under the call it came from.
 */
function userMessages(content: unknown): Obj[] {
  if (typeof content === 'string') return [{ role: 'user', content }];
  const results: Obj[] = [];
  const parts: Obj[] = [];
  for (const block of list(content)) {
    if (block.type === 'text') parts.push({ type: 'text', text: str(block.text) });
    else if (block.type === 'image') parts.push(imagePart(block));
    else if (block.type === 'tool_result') {
      const id = str(block.tool_use_id);
      const texts: string[] = typeof block.content === 'string' ? [block.content] : [];
      const images: Obj[] = [];
      for (const inner of list(block.content)) {
        if (inner.type === 'text') texts.push(str(inner.text));
        else if (inner.type === 'image') images.push(imagePart(inner));
        else throw unsendable(inner.type);
      }
      if (images.length > 0) {
        texts.push('[the image is in the next user message]');
        parts.push({ type: 'text', text: `[image returned by tool call ${id}]` });
        for (const image of images) parts.push(image);
      }
      results.push({ role: 'tool', tool_call_id: id, content: (block.is_error === true ? 'Error: ' : '') + texts.join('\n') });
    } else throw unsendable(block.type);
  }
  return parts.length > 0 ? [...results, { role: 'user', content: chatContent(parts) }] : results;
}

/** An assistant turn. Its thinking stays behind: it is signed for Claude and means nothing elsewhere. */
function assistantMessages(content: unknown): Obj[] {
  if (typeof content === 'string') return [{ role: 'assistant', content }];
  const texts: string[] = [];
  const calls: Obj[] = [];
  for (const block of list(content)) {
    if (block.type === 'text') texts.push(str(block.text));
    else if (block.type === 'tool_use') {
      calls.push({ id: str(block.id), type: 'function', function: { name: str(block.name), arguments: JSON.stringify(block.input ?? {}) } });
    } else if (block.type !== 'thinking' && block.type !== 'redacted_thinking') throw unsendable(block.type);
  }
  if (texts.length === 0 && calls.length === 0) return [];
  return [{ role: 'assistant', content: texts.length > 0 ? texts.join('\n\n') : null, ...(calls.length > 0 ? { tool_calls: calls } : {}) }];
}

/** System text, without the billing line Claude Code opens with: it is for Anthropic, and it changes per request, which would defeat a prompt cache. */
function systemText(system: unknown): string {
  const texts = typeof system === 'string' ? [system] : list(system).map((b) => str(b.text));
  return texts.map((t) => t.replace(/^x-anthropic-billing-header:[^\n]*\n?/, '')).filter((t) => t !== '').join('\n\n');
}

function toolChoice(choice: Obj): unknown {
  if (choice.type === 'any') return 'required';
  if (choice.type === 'tool') return { type: 'function', function: { name: str(choice.name) } };
  return choice.type === 'none' ? 'none' : 'auto';
}

/** Fields of a Messages request that have a Chat Completions counterpart. */
const CARRIED = new Set(['model', 'messages', 'system', 'tools', 'tool_choice', 'max_tokens', 'stop_sequences', 'temperature', 'top_p', 'stream']);

export interface ChatTranslation {
  body: Obj;
  /** The client's settings that were left out, by name. */
  notSent: string[];
}

/** A Messages request as the Chat Completions request `backend` is sent. Throws NotOnBackendError. */
export function messagesToChat(request: Obj, backend: BackendCredentials): ChatTranslation {
  const notSent = Object.keys(request).filter((f) => !CARRIED.has(f) && f !== 'output_config');
  const messages: Obj[] = [];
  // The Messages API reads user turns in a row as one, and some templates refuse them apart: the
  // run that is open collects parts, and becomes a message's content once, when it ends.
  let run: Obj[] | null = null;
  const endRun = (): void => {
    if (run !== null) messages.push({ role: 'user', content: chatContent(run) });
    run = null;
  };
  const system = systemText(request.system);
  if (system !== '') messages.push({ role: 'system', content: system });
  for (const m of list(request.messages)) {
    // Claude Code puts system messages inside the conversation. Many chat templates take one at the
    // start only, so a later one goes as Claude Code writes it for a model without them.
    const turn = m.role === 'assistant' ? assistantMessages(m.content)
      : userMessages(m.role === 'system' ? `<system-reminder>\n${systemText(m.content)}\n</system-reminder>` : m.content);
    for (const next of turn) {
      if (next.role !== 'user') {
        // A tool result goes before what the run has gathered: a call is answered before the user
        // speaks again, also when the client splits its results over several turns.
        if (next.role !== 'tool') endRun();
        messages.push(next);
        continue;
      }
      run ??= [];
      for (const part of contentParts(next.content)) run.push(part);
    }
  }
  endRun();
  const body: Obj = { model: request.model, messages };

  const tools = list(request.tools);
  const own = tools.filter((t) => isObj(t.input_schema));
  // No schema: a tool Anthropic runs, or one only Claude was trained on.
  const hosted = tools.filter((t) => !isObj(t.input_schema)).map((t) => str(t.name) || str(t.type));
  const choice = isObj(request.tool_choice) ? request.tool_choice : null;
  const needed = own.length === 0 ? hosted[0] : hosted.find((name) => choice?.type === 'tool' && choice.name === name);
  if (needed !== undefined) {
    throw new NotOnBackendError(`the "${needed}" tool has no input_schema: it is built into Claude or runs at Anthropic, and an API-key backend has neither`);
  }
  for (const name of hosted) notSent.push(`tools.${name}`);
  // Anthropic's strict takes optional properties and Chat Completions' refuses them, so it is not passed on.
  if (own.some((t) => t.strict === true)) notSent.push('tools.strict');
  if (own.length > 0) {
    body.tools = own.map((t) => ({
      type: 'function',
      function: { name: str(t.name), ...(typeof t.description === 'string' ? { description: t.description } : {}), parameters: t.input_schema },
    }));
    if (choice) body.tool_choice = toolChoice(choice);
    if (choice?.disable_parallel_tool_use === true) body.parallel_tool_calls = false;
  }

  // OpenAI's own reasoning models refuse `max_tokens`; the servers that copy its API know that name best.
  if (typeof request.max_tokens === 'number') body[isOpenAIHost(backend) ? 'max_completion_tokens' : 'max_tokens'] = request.max_tokens;
  if (Array.isArray(request.stop_sequences) && request.stop_sequences.length > 0) body.stop = request.stop_sequences;
  for (const f of ['temperature', 'top_p']) if (typeof request[f] === 'number') body[f] = request[f];

  const output = isObj(request.output_config) ? request.output_config : {};
  const format = isObj(output.format) ? output.format : null;
  if (format?.type === 'json_schema') {
    body.response_format = { type: 'json_schema', json_schema: { name: 'response', schema: format.schema, ...(format.strict === true ? { strict: true } : {}) } };
  } else if (format?.type === 'json_object') body.response_format = { type: 'json_object' };
  for (const f of Object.keys(output)) if (f !== 'format') notSent.push(`output_config.${f}`);

  if (request.stream === true) {
    body.stream = true;
  }
  return { body, notSent };
}

// ── reply ──

interface Item {
  kind: 'text' | 'thinking' | 'tool';
  /** What has come in and is not written out yet. */
  pending: string;
  /** Tool calls: all the arguments so far. */
  args: string;
  /** The Messages block it became. */
  block?: number;
  /** Tool calls: the backend's own index, and what names the call. */
  slot?: number;
  id: string;
  name: string;
}

/**
 * Chat Completions chunks (or one whole reply) to Messages events.
 *
 * A Messages stream holds one block open at a time and takes nothing for a block it has closed,
 * while a Chat stream may run several tool calls side by side and never says when one is complete.
 * So the reply is kept as an ordered list and only its first unfinished item is streamed: text
 * until something follows it, a tool call until the reply ends. What comes behind waits.
 */
export class ChatReplyReader {
  /** Why the reply cannot be handed on as a complete one, once that is known. */
  failure: string | null = null;
  /** The failure is the request's own output limit, which ended the reply inside a tool call. */
  cutInCall = false;
  private readonly items: Item[] = [];
  private head = 0;
  private blocks = 0;
  private started = false;
  private answered = false;
  private finish: string | null = null;
  private usage: Obj | null = null;

  /** `thinking`: the client asked for it. Without that, the model's reasoning is left out. */
  constructor(private readonly model: string, private readonly thinking: boolean) {}

  push(chunk: unknown): MessagesEvent[] {
    if (!isObj(chunk) || this.failure !== null) return [];
    if (chunk.error !== undefined && chunk.error !== null) return this.fail(errorText(chunk.error));
    const events: MessagesEvent[] = [];
    if (!this.started) {
      this.started = true;
      events.push({
        type: 'message_start',
        message: {
          id: `msg_${str(chunk.id) || randomBytes(12).toString('hex')}`, type: 'message', role: 'assistant', model: this.model,
          content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 },
        },
      });
    }
    if (isObj(chunk.usage)) this.usage = chunk.usage;
    const choice = list(chunk.choices)[0];
    if (!choice) return events;
    this.answered = true;
    const whole = isObj(choice.message);
    const delta = whole ? choice.message as Obj : isObj(choice.delta) ? choice.delta : {};
    if (this.thinking) this.add('thinking', str(delta.reasoning_content) || str(delta.reasoning));
    this.add('text', typeof delta.content === 'string' ? delta.content : list(delta.content).map((p) => (p.type === 'text' ? str(p.text) : '')).join(''));
    this.add('text', str(delta.refusal));
    list(delta.tool_calls).forEach((call, i) => this.addCall(call, whole ? i : call.index));
    if (typeof choice.finish_reason === 'string') this.finish = choice.finish_reason;
    this.flush(events, false);
    return events;
  }

  /** The reply is over. `complete`: the backend said so itself ([DONE], or a whole JSON reply). */
  end(complete: boolean): MessagesEvent[] {
    if (this.failure !== null) return [];
    if (!this.answered) return this.fail('it sent no reply');
    if (this.finish === null && !complete) return this.fail('the connection closed before the reply was complete');
    if (this.finish === 'error') return this.fail('it ended the reply with an error');
    if (this.finish === 'function_call') return this.fail('it called a tool in the old function_call form, which carries no call id');
    const calls = this.items.filter((i) => i.kind === 'tool');
    for (const call of calls) {
      const whole = call.name !== '' && (call.args.trim() === '' ? this.finish !== 'length' : isJsonObject(call.args));
      if (whole) continue;
      if (this.finish === 'length') {
        this.cutInCall = true;
        return this.fail(`the output limit ended it inside a${call.name === '' ? '' : ` "${call.name}"`} tool call; allow more output tokens`);
      }
      return this.fail(call.name === '' ? 'it sent a tool call without a name' : `the arguments of its "${call.name}" call are not a JSON object`);
    }
    const events: MessagesEvent[] = [];
    this.flush(events, true);
    const stop: AnthropicStopReason = this.finish === 'length' ? 'max_tokens'
      : this.finish === 'content_filter' ? 'refusal'
        : calls.length > 0 ? 'tool_use' : 'end_turn';
    const used = readChatUsage(this.usage);
    events.push({
      type: 'message_delta',
      delta: { stop_reason: stop, stop_sequence: null },
      usage: {
        input_tokens: used?.inputTokens ?? 0,
        output_tokens: used?.outputTokens ?? 0,
        cache_read_input_tokens: used?.cacheReadTokens ?? 0,
        ...(used !== null && used.cacheCreateTokens > 0 ? { cache_creation_input_tokens: used.cacheCreateTokens } : {}),
      },
    }, { type: 'message_stop' });
    return events;
  }

  private fail(why: string): [] {
    this.failure = why;
    return [];
  }

  private add(kind: 'text' | 'thinking', text: string): void {
    if (text === '') return;
    const last = this.items.at(-1);
    if (last?.kind === kind) last.pending += text;
    else this.items.push({ kind, pending: text, args: '', id: '', name: '' });
  }

  private addCall(call: Obj, index: unknown): void {
    const fn = isObj(call.function) ? call.function : {};
    const id = str(call.id);
    const name = str(fn.name);
    const slot = typeof index === 'number' ? index : undefined;
    const calls = this.items.filter((i) => i.kind === 'tool');
    let item = slot !== undefined ? calls.filter((c) => c.slot === slot).at(-1)
      : id !== '' ? calls.find((c) => c.id === id)
        : name !== '' ? undefined : calls.at(-1);
    // Some servers give every call index 0. A new id is a new call.
    if (item && id !== '' && item.id !== '' && item.id !== id) item = undefined;
    if (!item) {
      item = { kind: 'tool', pending: '', args: '', slot, id: '', name: '' };
      this.items.push(item);
    }
    item.id ||= id;
    // In pieces from some servers, whole in every chunk from others.
    if (name !== item.name) item.name += name;
    const args = argumentsText(fn.arguments);
    item.args += args;
    item.pending += args;
  }

  private flush(events: MessagesEvent[], final: boolean): void {
    for (; this.head < this.items.length; this.head++) {
      const item = this.items[this.head]!;
      if (item.block === undefined) {
        // A call is opened under its name, and the name is known to be whole once arguments follow it.
        if (item.kind === 'tool' && !final && (item.id === '' || item.name === '' || item.args === '')) return;
        item.block = this.blocks++;
        events.push({
          type: 'content_block_start', index: item.block,
          content_block: item.kind === 'text' ? { type: 'text', text: '' }
            : item.kind === 'thinking' ? { type: 'thinking', thinking: '' }
              : { type: 'tool_use', id: item.id || `toolu_${randomBytes(12).toString('hex')}`, name: item.name, input: {} },
        });
      }
      const fresh = item.pending;
      item.pending = '';
      if (fresh !== '') {
        events.push({
          type: 'content_block_delta', index: item.block,
          delta: item.kind === 'text' ? { type: 'text_delta', text: fresh }
            : item.kind === 'thinking' ? { type: 'thinking_delta', thinking: fresh } : { type: 'input_json_delta', partial_json: fresh },
        });
      }
      const over = final || (item.kind !== 'tool' && this.head < this.items.length - 1);
      if (!over) return;
      events.push({ type: 'content_block_stop', index: item.block });
    }
  }
}

function isJsonObject(text: string): boolean {
  try { return isObj(JSON.parse(text)); } catch { return false; }
}

/** What a backend's error says, whatever shape it has: OpenAI's envelope, a bare string, plain text. */
function errorText(error: unknown): string {
  const inner = isObj(error) ? (isObj(error.error) ? error.error.message : error.message ?? error.error ?? error.detail) : error;
  return (typeof inner === 'string' && inner !== '' ? inner : JSON.stringify(error ?? '')).slice(0, 500);
}

async function errorBody(signal: AbortSignal, upstream: Response): Promise<unknown> {
  const text = await textUntil(signal, upstream);
  try { return JSON.parse(text); } catch { return text; }
}

// ── transport ──

const ERROR_TYPES: Readonly<Record<number, string>> = {
  400: 'invalid_request_error', 401: 'authentication_error', 403: 'permission_error', 404: 'not_found_error',
  413: 'request_too_large', 429: 'rate_limit_error', 529: 'overloaded_error',
};

/**
 * Backend and model pairs that refuse function tools unless reasoning is off: OpenAI's newer
 * reasoning models on Chat Completions, which answer 400 with `param: "reasoning_effort"`.
 */
const TOOLS_WITHOUT_REASONING = new Set<string>();

/** Longest silence toward a streaming client while the backend is sending something it is not shown yet. */
const PING_AFTER_MS = 10_000;

/**
 * The response header that names what of a request its backend was not sent. The names are the
 * client's: a header takes no line break and no character past ASCII.
 */
export function notSentHeader(fields: readonly string[]): Record<string, string> {
  const names = fields.slice(0, 40).map((name) => name.slice(0, 80).replace(/[^\x21-\x7e]/g, '?')).join(', ');
  return names === '' ? {} : { 'x-dario-fields-not-sent': names };
}

/** Sends a translated request to the backend and answers the Messages client. */
export async function forwardMessagesToBackend(
  res: ServerResponse,
  chat: ChatTranslation,
  backend: BackendCredentials,
  opts: { thinking: boolean; headers: Record<string, string>; timeoutMs: number; verbose: boolean; onDone?: (outcome: BackendOutcome) => void; toTheEnd?: boolean },
): Promise<void> {
  const streaming = chat.body.stream === true;
  const headers = { ...opts.headers, ...notSentHeader(chat.notSent) };
  const answerError = (status: number, message: string, extra: Record<string, string> = {}): void => {
    const error = { type: 'error', error: { type: ERROR_TYPES[status] ?? 'api_error', message: `${backend.name}: ${message}` } };
    if (!res.headersSent) {
      res.writeHead(status, { ...headers, ...extra, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(error));
    } else res.end(`event: error\ndata: ${JSON.stringify(error)}\n\n`);
  };

  const abort = new AbortController();
  const deadline = upstreamDeadline(opts.timeoutMs, () => abort.abort());
  // dario builds the whole reply itself here, so there is no chunk to keep from the client.
  const meter = new ReplyMeter(false);
  // As in forwardToOpenAI: a client that leaves stops a generation the backend bills for, or has it read to its end for the count.
  let clientGone = false;
  const onClose = (): void => {
    if (res.writableEnded) return;
    clientGone = true;
    if (opts.toTheEnd !== true || !meter.billed(true)) abort.abort();
  };
  res.on('close', onClose);
  if (res.destroyed) onClose();

  const startedAt = Date.now();
  let ttfbMs = 0;
  let status = 502;

  try {
    const target = `${backend.baseUrl.replace(/\/$/, '')}/chat/completions`;
    if (opts.verbose) console.log(`[dario] → openai backend ${backend.name}: ${target} (from a Messages request)`);
    const pair = `${target} ${str(chat.body.model)}`;
    let reasoningOff = chat.body.tools !== undefined && TOOLS_WITHOUT_REASONING.has(pair);
    const send = async (): Promise<Response> => (await sendAskingForUsage(target, str(chat.body.model), streaming, abort.signal, (ask) => meter.send(abort, () => clientGone, () => fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${backend.apiKey}`, Accept: streaming ? 'text/event-stream' : 'application/json' },
      body: JSON.stringify({ ...chat.body, ...(ask ? { stream_options: { include_usage: true } } : {}), ...(reasoningOff ? { reasoning_effort: 'none' } : {}) }),
      signal: abort.signal,
      // The conversation goes to the address saved for this backend and to no other.
      redirect: 'error',
    })))).upstream;
    let upstream = await send();
    let said = upstream.ok ? null : await errorBody(abort.signal, upstream);
    if (upstream.status === 400 && chat.body.tools && !reasoningOff && isObj(said) && isObj(said.error) && said.error.param === 'reasoning_effort') {
      // Refused before it generated anything, so nothing is paid for twice.
      TOOLS_WITHOUT_REASONING.add(pair);
      reasoningOff = true;
      upstream = await send();
      said = upstream.ok ? null : await errorBody(abort.signal, upstream);
    }
    ttfbMs = Date.now() - startedAt;
    if (!upstream.ok) {
      status = upstream.status;
      const retryAfter = upstream.headers.get('retry-after');
      answerError(upstream.status, errorText(said), retryAfter ? { 'retry-after': retryAfter } : {});
      return;
    }
    deadline.streaming();

    const reader = new ChatReplyReader(str(chat.body.model), opts.thinking);
    const message = createAnthropicMessageAssembler();
    let lastWrite = Date.now();
    const deliver = (events: MessagesEvent[]): void => {
      if (!streaming) { message.push(events); return; }
      if (clientGone) return;
      if (events.length === 0 && (!res.headersSent || Date.now() - lastWrite < PING_AFTER_MS)) return;
      if (!res.headersSent) res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(events.length > 0 ? events.map(formatResponsesAnthropicSSE).join('') : 'event: ping\ndata: {"type":"ping"}\n\n');
      lastWrite = Date.now();
    };

    let complete = false;
    if ((upstream.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream')) {
      const read = (events: SeenEvent[]): void => {
        for (const { data, chunk } of events) {
          if (data === '[DONE]') complete = true;
          else if (data !== '') {
            if (chunk === undefined) throw new Error('an event that is not JSON');
            deliver(reader.push(chunk));
          }
        }
      };
      for await (const bytes of chunksUntil(abort.signal, upstream)) {
        deadline.touch();
        read(meter.events(bytes));
        if (complete || (reader.failure !== null && opts.toTheEnd !== true)) break;
      }
      if (!complete && reader.failure === null) read([meter.lastEvent()]);
    } else {
      // A whole reply: what was asked for, or a server that does not stream.
      for await (const bytes of chunksUntil(abort.signal, upstream)) {
        deadline.touch();
        meter.part(bytes);
      }
      deliver(reader.push(meter.reply()));
      complete = true;
    }
    deliver(reader.end(complete));
    // A reply that could not be used keeps the 502: the backend was paid for it all the same.
    if (reader.failure === null) status = upstream.status;

    if (reader.failure !== null) {
      // Asked again as it is, a request with too small a limit ends the same way: that is a 400.
      answerError(reader.cutInCall ? 400 : 502, `the reply could not be used: ${reader.failure}`);
    } else if (streaming) res.end();
    else {
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(message.message(str(chat.body.model))));
    }
  } catch (err) {
    if (clientGone) return;
    // The cause stays in the log: a fetch error can name hosts and paths.
    if (opts.verbose) console.error(`[dario] openai backend (${backend.name}) error: ${err instanceof Error ? err.message : String(err)}`);
    answerError(502, deadline.fired ? 'it did not answer in time' : 'it could not be reached, or its reply could not be read');
  } finally {
    deadline.clear();
    const stopped = abort.signal.aborted;
    abort.abort();
    res.removeListener('close', onClose);
    opts.onDone?.(outcomeOf(backend, chat.body, meter, stopped, { status: clientGone ? 499 : status, ttfbMs, ms: Date.now() - startedAt }));
  }
}
