/**
 * OpenAI chat completions to and from the Gemini-shaped wire Antigravity
 * speaks. No I/O here; antigravity-backend.ts does the sending.
 *
 * What is translated: system, user, assistant and tool messages with text
 * content, function tools, tool_choice, temperature, top_p, the token limit
 * and stop sequences. A request holding anything this cannot carry (an image
 * part, another tool type, n above 1, a response_format other than text) is
 * refused, not sent without it. Other fields are not sent.
 */
import { randomUUID } from 'node:crypto';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A JSON number as its sign, its digits without the zeros at either end, and its power of ten. */
function decimalOf(token: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
  if (!m) return token;
  const digits = (m[2]! + (m[3] ?? '')).replace(/^0+/, '');
  // By index from the end: a search for a run of zeros that ends the text retries from every zero of a run that does not.
  let end = digits.length;
  while (end > 0 && digits.charCodeAt(end - 1) === 48) end--;
  const significant = digits.slice(0, end);
  if (significant === '') return '0';
  return `${m[1]}${significant}e${Number(m[4] ?? 0) - (m[3]?.length ?? 0) + digits.length - significant.length}`;
}

/**
 * Whether `json`, a text JSON.parse has taken, holds a number that does not
 * come back out of JSON.stringify with the value it was written with: an
 * integer past 2^53, more digits than a double carries, an exponent out of
 * range. Strings are stepped over, so digits inside one are not read as a number.
 *
 * The text is walked once by index. One pattern for "a string or a number" would,
 * on a text with a quote that never closes, try again from every quote after it:
 * time that grows with the square of the length. Here a walk from a quote that
 * ends without a closing quote (at the end of the text, or at a backslash with no
 * character it can take) marks every quote up to that point as an ordinary
 * character: each was stepped over as an escaped one, so a walk from it would step
 * the same way to the same end.
 */
export function hasInexactNumber(json: string): boolean {
  const number = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  let noStringBefore = 0;
  let i = 0;
  while (i < json.length) {
    const c = json.charCodeAt(i);
    if (c === 34 && i >= noStringBefore) {
      let j = i + 1;
      let closed = false;
      while (j < json.length) {
        const at = json.charCodeAt(j);
        if (at === 34) { closed = true; break; }
        if (at !== 92) { j++; continue; }
        // A backslash takes the next character with it, unless there is none or it is a line break.
        const taken = j + 1 < json.length ? json.charCodeAt(j + 1) : 10;
        if (taken === 10 || taken === 13 || taken === 0x2028 || taken === 0x2029) break;
        j += 2;
      }
      if (closed) { i = j + 1; continue; }
      noStringBefore = j;
    } else if (c === 45 || (c >= 48 && c <= 57)) {
      number.lastIndex = i;
      const token = number.exec(json)?.[0];
      if (token !== undefined) {
        const kept = Number(token);
        if (!Number.isFinite(kept) || decimalOf(token) !== decimalOf(String(kept))) return true;
        i += token.length;
        continue;
      }
    }
    i++;
  }
  return false;
}

/** The request cannot be put on the Antigravity wire. The message is for the client. */
export class AntigravityRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AntigravityRequestError';
  }
}

/**
 * Sent in place of a signature on a function call replayed from the client's
 * history. Gemini signs the calls it makes and an OpenAI-shaped client does
 * not hand the signature back; Google documents this value for that case.
 */
const UNSIGNED_CALL = 'skip_thought_signature_validator';

function textOf(content: unknown, where: string): string {
  if (typeof content === 'string') return content;
  if (content === null || content === undefined) return '';
  if (!Array.isArray(content)) throw new AntigravityRequestError(`${where}: content must be a string or a list of parts`);
  let text = '';
  for (const part of content) {
    if (!isObject(part) || part.type !== 'text' || typeof part.text !== 'string') {
      throw new AntigravityRequestError(`${where}: only text content parts are served on the Antigravity route`);
    }
    text += part.text;
  }
  return text;
}

/** The `request` object of an Antigravity call for an OpenAI chat completions body. Throws AntigravityRequestError. */
export function chatToAntigravityRequest(body: Json): Json {
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) throw new AntigravityRequestError('messages must be a non-empty list');
  if (body.n !== undefined && body.n !== null && body.n !== 1) {
    throw new AntigravityRequestError('n other than 1 is not served on the Antigravity route');
  }
  if (body.response_format !== undefined && body.response_format !== null
      && !(isObject(body.response_format) && body.response_format.type === 'text')) {
    throw new AntigravityRequestError('a response_format other than text is not served on the Antigravity route');
  }

  const system: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Json[] }> = [];
  // The function each tool call id named: a tool result is sent back under that name.
  const callNames = new Map<string, string>();
  // The turn tool results are being gathered into. Results that follow one another answer one model turn and go back as one.
  let toolTurn: Json[] | null = null;
  for (let i = 0; i < messages.length; i++) {
    const m: unknown = messages[i];
    const where = `messages[${i}]`;
    if (!isObject(m)) throw new AntigravityRequestError(`${where}: not a message`);
    if (m.role !== 'tool') toolTurn = null;
    if (m.role === 'system' || m.role === 'developer') {
      const text = textOf(m.content, where);
      if (text) system.push(text);
    } else if (m.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: textOf(m.content, where) }] });
    } else if (m.role === 'assistant') {
      const parts: Json[] = [];
      const text = textOf(m.content, where);
      if (text) parts.push({ text });
      if (m.tool_calls !== undefined && m.tool_calls !== null) {
        if (!Array.isArray(m.tool_calls)) throw new AntigravityRequestError(`${where}: tool_calls must be a list`);
        for (const call of m.tool_calls as unknown[]) {
          const fn = isObject(call) ? call.function : null;
          if (!isObject(call) || typeof call.id !== 'string' || !call.id || !isObject(fn) || typeof fn.name !== 'string' || !fn.name) {
            throw new AntigravityRequestError(`${where}: each tool call needs an id and a function name`);
          }
          let args: unknown = {};
          if (typeof fn.arguments === 'string') {
            if (fn.arguments.trim() !== '') { try { args = JSON.parse(fn.arguments); } catch { args = null; } }
          } else if (fn.arguments !== undefined && fn.arguments !== null) {
            // Some clients send the object itself rather than a JSON string: keep it rather than drop it.
            args = fn.arguments;
          }
          if (!isObject(args)) throw new AntigravityRequestError(`${where}: tool call ${call.id} has arguments that are not a JSON object`);
          // The arguments go on as an object, so a number in them that JavaScript does not keep exactly would reach Antigravity changed.
          if (typeof fn.arguments === 'string' && hasInexactNumber(fn.arguments)) {
            throw new AntigravityRequestError(`${where}: tool call ${call.id} has a number in its arguments that cannot be kept exactly on the Antigravity route`);
          }
          callNames.set(call.id, fn.name);
          parts.push({ functionCall: { id: call.id, name: fn.name, args }, thoughtSignature: UNSIGNED_CALL });
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts });
    } else if (m.role === 'tool') {
      const name = typeof m.tool_call_id === 'string' ? callNames.get(m.tool_call_id) : undefined;
      if (name === undefined) throw new AntigravityRequestError(`${where}: tool_call_id does not match a tool call earlier in the conversation`);
      if (!toolTurn) {
        toolTurn = [];
        contents.push({ role: 'user', parts: toolTurn });
      }
      toolTurn.push({ functionResponse: { id: m.tool_call_id, name, response: { output: textOf(m.content, where) } } });
    } else {
      throw new AntigravityRequestError(`${where}: role ${JSON.stringify(m.role)} is not served on the Antigravity route`);
    }
  }
  if (contents.length === 0) throw new AntigravityRequestError('messages must hold a user, assistant or tool message');

  const request: Json = { contents };
  if (system.length > 0) request.systemInstruction = { role: 'user', parts: [{ text: system.join('\n\n') }] };

  const toolNames: string[] = [];
  if (body.tools !== undefined && body.tools !== null) {
    if (!Array.isArray(body.tools)) throw new AntigravityRequestError('tools must be a list');
    const functionDeclarations = (body.tools as unknown[]).map((tool, i) => {
      const fn = isObject(tool) && tool.type === 'function' ? tool.function : null;
      if (!isObject(fn) || typeof fn.name !== 'string' || !fn.name) {
        throw new AntigravityRequestError(`tools[${i}]: only function tools with a name are served on the Antigravity route`);
      }
      // A schema that was sent and is not an object (JSON Schema allows `true` and `false`) is not
      // swapped for one that permits other arguments.
      if (fn.parameters !== undefined && fn.parameters !== null && !isObject(fn.parameters)) {
        throw new AntigravityRequestError(`tools[${i}]: parameters must be a JSON Schema object on the Antigravity route`);
      }
      toolNames.push(fn.name);
      return {
        name: fn.name,
        ...(typeof fn.description === 'string' ? { description: fn.description } : {}),
        parametersJsonSchema: isObject(fn.parameters) ? fn.parameters : { type: 'object', properties: {} },
      };
    });
    if (functionDeclarations.length > 0) request.tools = [{ functionDeclarations }];
  }
  const choice = body.tool_choice;
  const choiceSupplied = choice !== undefined && choice !== null && choice !== 'auto';
  // 'none' with no tools means the same as sending neither field, so it is allowed; a choice that
  // needs a tool (required, or a named function) with no tools declared is refused.
  if (choiceSupplied && choice !== 'none' && toolNames.length === 0) {
    throw new AntigravityRequestError('tool_choice needs a function tool, but the request declares none');
  }
  if (toolNames.length > 0 && choiceSupplied) {
    const named = isObject(choice) && choice.type === 'function' && isObject(choice.function) ? choice.function.name : undefined;
    if (choice === 'none') {
      request.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
    } else if (choice === 'required') {
      request.toolConfig = { functionCallingConfig: { mode: 'ANY' } };
    } else if (typeof named === 'string' && toolNames.includes(named)) {
      request.toolConfig = { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: [named] } };
    } else {
      throw new AntigravityRequestError('tool_choice must be auto, none, required or one of the declared functions');
    }
  }

  const generationConfig: Json = {};
  if (typeof body.temperature === 'number') generationConfig.temperature = body.temperature;
  if (typeof body.top_p === 'number') generationConfig.topP = body.top_p;
  const limit = typeof body.max_completion_tokens === 'number' ? body.max_completion_tokens : body.max_tokens;
  if (typeof limit === 'number') generationConfig.maxOutputTokens = limit;
  const stop = typeof body.stop === 'string' ? [body.stop] : body.stop;
  if (Array.isArray(stop) && stop.length > 0 && stop.every((s) => typeof s === 'string')) generationConfig.stopSequences = stop;
  if (Object.keys(generationConfig).length > 0) request.generationConfig = generationConfig;
  return request;
}

// The most read of one event. A whole function call comes in one event, so this is far above any real one.
const MAX_EVENT_CHARS = 16 * 1024 * 1024;

/**
 * Reads an event stream into one JSON payload per event. An event ends at a
 * blank line, and its `data:` fields are joined with a line break first, so a
 * payload that spans several `data:` lines is read whole. `corrupt` is set
 * when an answer event's data is not JSON, or the stream ends inside an event,
 * so the caller does not let a finish certify an answer a dropped event left
 * incomplete, or take a finish from an event that was never closed. An event named
 * `error` sets it too, whatever its data. One event that passes `maxEvent`,
 * counting every line of it, sets `overflow` and `corrupt`. `inexact` tells
 * of an event whose text held a number its parsed form does not keep exactly.
 */
export class SseData {
  // The line being read, in the pieces it came in: it has no line end in it yet. Pieces are merged as they
  // come so that few are held (each at least twice as long as the one after it), and the line is joined
  // once, when it ends.
  private pieces: string[] = [];
  private heldChars = 0;
  // Set when the last read ended on a CR, which was taken as a line end: an LF that opens the next read is the rest of that CRLF.
  private afterCr = false;
  private dataLines: string[] = [];
  // What has been read of the event in progress: every line since the last blank one, each with its line break.
  private eventChars = 0;
  private eventType = '';
  private sawData = false;
  corrupt = false;
  /** Set when one event passed `maxEvent`: nothing more is read, and the caller stops the upstream. */
  overflow = false;
  private readonly rounded = new WeakSet<object>();

  /** `maxEvent` bounds one event: every line of it, and the line being read. */
  constructor(private readonly maxEvent: number = MAX_EVENT_CHARS) {}

  // The event in progress passed the bound: what is held of it is let go, and nothing more is read.
  private drop(): void {
    this.overflow = true;
    this.corrupt = true;
    this.pieces = [];
    this.heldChars = 0;
    this.dataLines = [];
    this.eventChars = 0;
    this.eventType = '';
    this.sawData = false;
  }

  /** Whether `event`, one this reader gave, was parsed from text with a number JavaScript does not keep exactly. */
  inexact(event: unknown): boolean {
    return typeof event === 'object' && event !== null && this.rounded.has(event);
  }

  private dispatch(): unknown {
    const type = this.eventType;
    this.eventType = '';
    this.eventChars = 0;
    // An event named `error` is an error whatever its data holds, or with none: it is not given as an
    // answer event, and the stream certifies nothing.
    if (type === 'error') {
      this.dataLines = [];
      this.sawData = false;
      this.corrupt = true;
      return undefined;
    }
    if (!this.sawData) return undefined;
    const raw = this.dataLines.join('\n');
    this.dataLines = [];
    this.sawData = false;
    let event: unknown;
    try { event = JSON.parse(raw); } catch { this.corrupt = true; return undefined; }
    if (typeof event === 'object' && event !== null && hasInexactNumber(raw)) this.rounded.add(event);
    return event;
  }

  private take(line: string): unknown {
    if (line === '') return this.dispatch();   // a blank line ends the event
    // Every line of an event is charged with its line break before any of it is kept, whatever its field:
    // a data field with no value counts, and an event past the bound is dropped before it is joined or parsed.
    this.eventChars += line.length + 1;
    if (this.eventChars > this.maxEvent) { this.drop(); return undefined; }
    if (line.startsWith(':')) return undefined; // a comment line
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') { this.dataLines.push(value); this.sawData = true; }
    else if (field === 'event') this.eventType = value;
    return undefined;
  }

  // Hold a piece of a line that has not ended. It is merged with the pieces before it for as long as what
  // is merged is more than half the piece before that, in one join. So a piece that is merged into a
  // larger one grows by half or more each time: no character is copied more than a few dozen times, and
  // the pieces held are few, however small the reads.
  private hold(piece: string): void {
    this.heldChars += piece.length;
    const p = this.pieces;
    let from = p.length;
    let chars = piece.length;
    while (from > 0 && chars * 2 > p[from - 1].length) {
      from--;
      chars += p[from].length;
    }
    p.push(from === p.length ? piece : [...p.splice(from), piece].join(''));
  }

  // The line that `tail` ends: what was held of it, then `tail`.
  private line(tail: string): string {
    if (this.pieces.length === 0) return tail;
    const whole = [...this.pieces, tail].join('');
    this.pieces = [];
    this.heldChars = 0;
    return whole;
  }

  push(text: string): unknown[] {
    if (this.overflow) return [];
    if (this.afterCr && text !== '') {
      if (text.startsWith('\n')) text = text.slice(1);
      this.afterCr = false;
    }
    // Only the new text is searched: what is held has no line end in it. A CR or LF is looked for again
    // only once the one last found is behind, never once none is left.
    const out: unknown[] = [];
    let i = 0;
    let cr = -2;
    let lf = -2;
    for (;;) {
      if (cr !== -1 && cr < i) cr = text.indexOf('\r', i);
      if (lf !== -1 && lf < i) lf = text.indexOf('\n', i);
      if (cr === -1 && lf === -1) break;
      let end: number;
      let next: number;
      if (cr !== -1 && (lf === -1 || cr < lf)) {
        // A CR at the very end is a line end now, so an event it completes is not held for the next read.
        if (cr === text.length - 1) this.afterCr = true;
        end = cr;
        next = text[cr + 1] === '\n' ? cr + 2 : cr + 1;
      } else {
        end = lf;
        next = lf + 1;
      }
      const ev = this.take(this.line(text.slice(i, end)));
      if (this.overflow) return out;
      i = next;
      if (ev !== undefined) out.push(ev);
    }
    if (i < text.length) this.hold(text.slice(i));
    // A line that has not ended is charged as it will be once it has, so the bound falls at the same
    // place however the bytes were split into reads.
    if (this.heldChars > 0 && this.eventChars + this.heldChars + 1 > this.maxEvent) this.drop();
    return out;
  }

  /**
   * The end of the stream. An event is one a blank line closed: data the stream
   * ended inside (a last line with no line break, data lines with no blank line
   * after them) is not given as an event, and sets `corrupt`.
   */
  end(): void {
    if (this.heldChars > 0) this.take(this.line(''));
    if (this.sawData || this.eventType === 'error') {
      this.dataLines = [];
      this.eventChars = 0;
      this.eventType = '';
      this.sawData = false;
      this.corrupt = true;
    }
  }
}

interface ChatToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

const FILTERED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY']);
// Terminal outcomes that are not a usable answer: the model's tool turn was rejected.
const UNUSABLE = new Set(['MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL']);
// The most kept of one turn: the calls held until the finish, and the text of an answer that is not streamed.
const MAX_TURN_CHARS = 32 * 1024 * 1024;
const MAX_TURN_CALLS = 1024;
// What one kept piece of text is charged beside its length. Each append may leave a node of its own in
// the kept string, so many one-character parts cost more than their characters: with this the bound
// also limits how many pieces a turn keeps (32 MiB / 64 is 524,288).
const TEXT_PIECE_COST = 64;

/**
 * One Antigravity answer, read event by event: the chat.completion chunks
 * each event adds to a stream, and the whole answer for a client that did not
 * ask for one. The model's thinking parts are left out of both.
 */
export class AntigravityAnswer {
  private text = '';
  private readonly toolCalls: ChatToolCall[] = [];
  private upstreamFinish: string | null = null;
  // Set when Antigravity ends with an outcome that is not a usable answer (an unusable function call),
  // sends a function call that cannot be handed on as it was sent, sends content after its finish, finishes
  // twice with different outcomes, sends a candidate other than the one asked for, sends an error event,
  // or sends more than is kept of one turn (see keep).
  private unusable = false;
  private usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number } | null = null;
  private started = false;
  private kept = 0;
  /** Set when the turn passed what is kept of one: nothing more is taken, and the caller stops the upstream. */
  overflow = false;

  // `keepText` is false for a stream: its text goes out in chunks, and `completion()` is not asked for.
  // When it is true the answer is not streamed: `push` keeps the text and gives no chunks.
  // `limits` bounds what is kept of the turn: `chars` of held calls and kept text (each kept piece of
  // text charged TEXT_PIECE_COST beside its length), and `calls` held.
  constructor(private readonly id: string, private readonly model: string, private readonly created: number, private readonly keepText = true,
    private readonly limits: { chars: number; calls: number } = { chars: MAX_TURN_CHARS, calls: MAX_TURN_CALLS }) {}

  // Whether `chars` more, and `calls` more held calls, may be kept. When not, what was kept is let go and the turn is unusable.
  private keep(chars: number, calls = 0): boolean {
    this.kept += chars;
    if (this.kept <= this.limits.chars && this.toolCalls.length + calls <= this.limits.calls) return true;
    this.overflow = true;
    this.unusable = true;
    this.text = '';
    this.toolCalls.length = 0;
    return false;
  }

  private chunk(delta: Json, finishReason: string | null): Json {
    return { id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [{ index: 0, delta, finish_reason: finishReason }] };
  }

  /**
   * Take one event; the chunks it adds to a stream (none for an answer that is
   * not streamed, at most one of text for one that is). `inexact` says the event's
   * text held a number its parsed form does not keep exactly (SseData.inexact).
   */
  push(event: unknown, inexact = false): Json[] {
    if (this.overflow) return [];
    const response = isObject(event) && isObject(event.response) ? event.response : event;
    if (!isObject(response)) return [];
    const out: Json[] = [];
    // One candidate is asked for and read, and a position in `candidates` says nothing across events:
    // a second candidate, or one whose index is not 0, could finish a call that is not its own. An
    // error event ends the turn whatever came before it. Either makes the turn unusable.
    const candidates: unknown[] = Array.isArray(response.candidates) ? response.candidates : [];
    const first: unknown = candidates[0];
    const sent = (v: unknown): boolean => v !== undefined && v !== null;
    // An index is only known to be 0 when the event's numbers were kept exactly: `1e-400` parses as 0, so
    // an index that was sent in an event with an inexact number is not taken for the candidate asked for,
    // on a finish-only event as on any other.
    if (candidates.length > 1 || (isObject(first) && sent(first.index) && (first.index !== 0 || inexact)) || sent(response.error) || (isObject(event) && sent(event.error))) {
      this.unusable = true;
      return out;
    }
    const candidate: unknown = first;
    const parts: unknown[] = isObject(candidate) && isObject(candidate.content) && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
    // Content that comes after the event that finished the turn was not finished by it: it is not taken,
    // and the turn is unusable. Usage that trails the finish is still read below.
    const late = this.upstreamFinish !== null && parts.length > 0;
    if (late) this.unusable = true;
    // The text of one event goes out as one chunk, however many parts it came in, and an answer that
    // is not streamed builds no chunk at all: an event of many small parts makes no object per part.
    // Calls are held to the end, so the text of the event keeps its place before them.
    let streamed = '';
    for (const part of late ? [] : parts) {
      if (!isObject(part)) continue;
      const call = part.functionCall;
      const hasCall = call !== undefined && call !== null;
      const text = typeof part.text === 'string' ? part.text : '';
      const hasText = text !== '';
      // A part is one thing: text, thinking, or a call. One that carries a call beside text that is not empty,
      // or in a thinking part, is not read as the text or the thinking with its call left unchecked: the turn
      // is unusable. Empty text beside a call is no text: the part is read as the call, and checked as one.
      if (hasCall && (hasText || part.thought === true)) {
        this.unusable = true;
        continue;
      }
      if (part.thought === true) continue;
      if (hasText) {
        if (this.keepText) {
          if (!this.keep(text.length + TEXT_PIECE_COST)) return out;
          this.text += text;
        } else {
          streamed += text;
        }
      } else if (hasCall) {
        // A whole call is handed on as it was sent or not at all. One with no name is not dropped from among
        // the turn's calls; arguments that were sent and are not an object are not swapped for none,
        // which a tool with optional parameters would run; and a call from an event with a number
        // JavaScript does not keep exactly could carry changed arguments. In each case the turn is
        // unusable, and no call of it is released.
        // A call that comes in pieces (`partialArgs`, `willContinue`) is not a whole call with no
        // arguments: pieces are not put together here, so it is not handed on either.
        if (!isObject(call) || typeof call.name !== 'string' || !call.name || (call.args !== undefined && !isObject(call.args)) || inexact
          || call.partialArgs !== undefined || call.willContinue === true) {
          this.unusable = true;
          continue;
        }
        // A call comes whole, so its arguments are kept in one piece. Gemini models send no id; the client needs one to answer the call.
        // The call is held, not streamed: an executable call is released only when the turn finishes cleanly (see close and completion).
        const id = typeof call.id === 'string' && call.id ? call.id : `call_${randomUUID().replace(/-/g, '')}`;
        const args = JSON.stringify(isObject(call.args) ? call.args : {});
        // Calls with no finish after them are not held without limit.
        if (!this.keep(id.length + call.name.length + args.length, 1)) return out;
        this.toolCalls.push({ id, type: 'function', function: { name: call.name, arguments: args } });
      }
    }
    if (streamed !== '') {
      out.push(this.chunk(this.started ? { content: streamed } : { role: 'assistant', content: streamed }, null));
      this.started = true;
    }
    // The first finish is the turn's outcome. A different one after it does not replace it (a STOP
    // after MAX_TOKENS would release a call that was cut short): the turn is unusable.
    // The candidate's finish and a prompt block are each an outcome, read one beside the other: an event
    // that carries a STOP and a block has two that differ.
    const finishes: string[] = [];
    if (isObject(candidate) && typeof candidate.finishReason === 'string' && candidate.finishReason) finishes.push(candidate.finishReason);
    // A prompt Google blocks is answered with no candidate at all.
    if (isObject(response.promptFeedback) && typeof response.promptFeedback.blockReason === 'string') finishes.push('SAFETY');
    for (const finish of finishes) {
      if (this.upstreamFinish === null) this.upstreamFinish = finish;
      else if (finish !== this.upstreamFinish) this.unusable = true;
      if (UNUSABLE.has(finish)) this.unusable = true;
    }
    const u = response.usageMetadata;
    if (isObject(u) && typeof u.promptTokenCount === 'number') {
      const answer = (typeof u.candidatesTokenCount === 'number' ? u.candidatesTokenCount : 0) + (typeof u.thoughtsTokenCount === 'number' ? u.thoughtsTokenCount : 0);
      this.usage = {
        prompt_tokens: u.promptTokenCount,
        completion_tokens: answer,
        total_tokens: typeof u.totalTokenCount === 'number' ? u.totalTokenCount : u.promptTokenCount + answer,
      };
    }
    return out;
  }

  /**
   * True once Antigravity has given a finish reason that is a usable answer.
   * False while the answer is still coming, and for a terminal outcome that is
   * not usable (an unusable function call), so the caller treats it the way it
   * treats a cut-short answer rather than passing it off as complete.
   */
  get finished(): boolean {
    return this.upstreamFinish !== null && !this.unusable;
  }

  /** True once the turn cannot become a usable answer, whatever comes after: the caller need not read on. */
  get failed(): boolean {
    return this.unusable;
  }

  private finishReason(): string {
    // The upstream outcome is read before the tool calls: a truncated or filtered
    // tool turn is length or content_filter, not tool_calls.
    if (this.upstreamFinish === 'MAX_TOKENS') return 'length';
    if (this.upstreamFinish !== null && FILTERED.has(this.upstreamFinish)) return 'content_filter';
    // tool_calls only when the turn finished with an explicit STOP: a pending answer (no finish
    // event yet) or any other terminal outcome is reported as stop, never as a call to run. This
    // does not lean on the caller's finished check; the serializer withholds the call on its own.
    const cleanStop = this.finished && this.upstreamFinish === 'STOP';
    return cleanStop && this.toolCalls.length > 0 ? 'tool_calls' : 'stop';
  }

  /** The chunks that close a finished stream: any released calls, the finish reason, then the usage when the client asked for it and Antigravity gave it. */
  close(includeUsage: boolean): Json[] {
    const out: Json[] = [];
    const reason = this.finishReason();
    // finishReason() is 'tool_calls' only on an explicit STOP, so a pending, rejected or cut-short turn releases no call.
    if (reason === 'tool_calls') {
      const delta = { tool_calls: this.toolCalls.map((c, index) => ({ index, ...c })) };
      out.push(this.chunk(this.started ? delta : { role: 'assistant', ...delta }, null));
      this.started = true;
    }
    out.push(this.chunk(this.started ? {} : { role: 'assistant', content: '' }, reason));
    if (includeUsage && this.usage) {
      out.push({ id: this.id, object: 'chat.completion.chunk', created: this.created, model: this.model, choices: [], usage: this.usage });
    }
    return out;
  }

  /** The whole answer as one chat.completion. */
  completion(): Json {
    const reason = this.finishReason();
    const releaseCalls = reason === 'tool_calls';
    return {
      id: this.id,
      object: 'chat.completion',
      created: this.created,
      model: this.model,
      choices: [{
        index: 0,
        message: {
          role: 'assistant',
          content: this.text === '' && releaseCalls ? null : this.text,
          ...(releaseCalls ? { tool_calls: this.toolCalls } : {}),
        },
        finish_reason: reason,
      }],
      ...(this.usage ? { usage: this.usage } : {}),
    };
  }
}
