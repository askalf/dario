/**
 * A Responses request for an OpenAI-compatible backend: Codex CLI, the Agents SDK, and everything
 * else that speaks `/v1/responses` only.
 *
 * OpenAI's own host speaks it too and gets the request as it is. Any other backend speaks Chat
 * Completions, and gets it translated by the rules of src/chat-outbound.ts: content the backend
 * would have to have seen refuses the request by name, a setting it has no field for is left out
 * and listed in `notSent`. The reply comes back through the Messages reader there and ResponsesOut.
 *
 * It does not go through responsesRequestToAnthropic, which is made for Claude and leaves out what
 * Claude cannot take with a log line at most.
 */
import { chatContent, isOpenAIHost, joinUserTurns, limitField, NotOnBackendError, toolAnswer, type ChatTranslation } from './chat-outbound.js';
import type { BackendCredentials } from './openai-backend.js';
import { offeredTools, type ToolNames } from './responses-inbound.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const refuse = (what: string): never => { throw new NotOnBackendError(`${what} cannot be sent to an API-key backend`); };

/**
 * What leaves part of the request, or its answer, on a server: dario stores nothing, so a request
 * says all of it. Null when there is none. On OpenAI's own host this is no wall between keys: what
 * an item or a tool names by its id, a file or a container, is OpenAI's to find for whoever has the id.
 */
export function heldElsewhere(request: Obj): string | null {
  // An item that is an id and nothing else names one that is stored.
  const stored = (item: unknown): boolean => isObj(item) && (item.type === 'item_reference' || (item.type == null && item.role == null));
  return ['previous_response_id', 'conversation', 'prompt'].find((f) => request[f] != null) ?? (request.background === true ? 'background' : null)
    ?? (Array.isArray(request.input) && request.input.some(stored) ? 'item_reference' : null);
}

/**
 * The request without the image tools that draw with a model `admits` says no to, and the names of
 * what was left out. OpenAI draws with a model of its own, and a key may be held to a list of models:
 * a tool that does not say which model it draws with stays here too.
 */
export function keepImageTools(request: Obj, admits: (model: string) => boolean): { sent: Obj; left: string[] } {
  const left = new Set<string>();
  const kept = (tools: unknown[]): unknown[] => tools.flatMap((tool): unknown[] => {
    if (!isObj(tool)) return [tool];
    if (tool.type !== 'image_generation') return [Array.isArray(tool.tools) ? { ...tool, tools: kept(tool.tools) } : tool];
    if (typeof tool.model === 'string' && admits(tool.model)) return [tool];
    left.add('tools.image_generation');
    return [];
  });
  const sent = { ...request };
  // The input can bring tools too: Codex CLI lists some there, a tool search ends in some, and a
  // configuration update has lists of what it adds, each tool or the name of one in an entry.
  if (Array.isArray(request.input)) {
    sent.input = request.input.map((item: unknown) => {
      if (!isObj(item)) return item;
      const { tools } = item;
      if (Array.isArray(tools)) return { ...item, tools: kept(tools) };
      if (!isObj(tools)) return item;
      const entry = (e: unknown): boolean => kept([isObj(e) ? e.definition ?? e.reference ?? e : e]).length > 0;
      return { ...item, tools: Object.fromEntries(Object.entries(tools).map(([how, entries]) => [how, Array.isArray(entries) ? entries.filter(entry) : entries])) };
    });
  }
  if (Array.isArray(request.tools)) sent.tools = kept(request.tools);
  if (left.size === 0) return { sent: request, left: [] };
  // OpenAI refuses a choice of a tool that is not there, one of no tool, and any where there are no tools.
  const offered = offeredTools(sent);
  const draws = offered.some((tool) => tool.type === 'image_generation');
  const choice = sent.tool_choice;
  if (isObj(choice)) {
    const among = (Array.isArray(choice.tools) ? choice.tools : [choice]).filter((one: unknown) => draws || !isObj(one) || one.type !== 'image_generation');
    if (among.length === 0) {
      delete sent.tool_choice;
      left.add('tool_choice');
    } else if (Array.isArray(choice.tools)) sent.tool_choice = { ...choice, tools: among };
  }
  if (offered.length === 0) for (const field of ['tool_choice', 'parallel_tool_calls']) delete sent[field];
  if (Array.isArray(sent.tools) && sent.tools.length === 0) delete sent.tools;
  return { sent, left: [...left] };
}

/** Fields that are carried, or that say nothing a backend needs to be told. */
const CARRIED = new Set(['model', 'input', 'instructions', 'tools', 'tool_choice', 'parallel_tool_calls', 'max_output_tokens', 'temperature', 'top_p', 'stream', 'text', 'reasoning', 'background']);

/** The content of a message or a tool's output as Chat Completions parts. */
function chatParts(content: unknown): Obj[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (!Array.isArray(content)) return refuse('an item whose content is neither text nor a list');
  return content.map((part: unknown): Obj => {
    const p = isObj(part) ? part : {};
    const text = p.type === 'refusal' ? p.refusal : p.type === 'input_text' || p.type === 'output_text' || p.type === 'text' ? p.text : undefined;
    if (typeof text === 'string') return { type: 'text', text };
    if (p.type === 'input_image' && typeof p.image_url === 'string') {
      return { type: 'image_url', image_url: { url: p.image_url, ...(typeof p.detail === 'string' ? { detail: p.detail } : {}) } };
    }
    return refuse(p.type === 'input_image' ? 'an image that is not given by URL or as data' : `a "${str(p.type)}" content part`);
  });
}

const textOf = (parts: Obj[]): string => parts.map((p) => (p.type === 'text' ? str(p.text) : refuse('an image outside a user message or a tool answer'))).join('\n\n');

/** The input items as Chat Completions messages. */
function conversation(request: Obj, names: ToolNames): Obj[] {
  if (request.instructions != null && typeof request.instructions !== 'string') refuse('`instructions` that are not text');
  const system = str(request.instructions) === '' ? [] : [str(request.instructions)];
  const turns: Obj[] = [];
  // An assistant turn comes as items of its own, its text and each of its calls: what follows
  // without a user or a tool between is one message.
  let speaking: { role: 'assistant'; content: string | null; tool_calls?: Obj[] } | null = null;
  const assistant = (): NonNullable<typeof speaking> => {
    if (speaking === null) turns.push(speaking = { role: 'assistant', content: null });
    return speaking;
  };
  const items: unknown[] = Array.isArray(request.input) ? request.input : [{ role: 'user', content: request.input }];
  for (const raw of items) {
    const item = isObj(raw) ? raw : refuse('an input item that is not an object');
    const type = item.type ?? 'message';
    if (type === 'message' && item.role === 'assistant') {
      const text = textOf(chatParts(item.content));
      const turn = assistant();
      turn.content = turn.content === null ? text : `${turn.content}\n\n${text}`;
    } else if (type === 'message') {
      speaking = null;
      const parts = chatParts(item.content);
      if (item.role === 'user') turns.push({ role: 'user', content: chatContent(parts) });
      else if (item.role !== 'system' && item.role !== 'developer') refuse(`a message of the role "${str(item.role)}"`);
      // Many chat templates take a system message at the start only.
      else if (turns.length === 0) system.push(textOf(parts));
      else turns.push({ role: 'user', content: `<system-reminder>\n${textOf(parts)}\n</system-reminder>` });
    } else if (type === 'function_call') {
      const turn = assistant();
      (turn.tool_calls ??= []).push({ id: str(item.call_id), type: 'function', function: { name: names.wireOf(str(item.name), item.namespace), arguments: typeof item.arguments === 'string' && item.arguments !== '' ? item.arguments : JSON.stringify(item.arguments || {}) } });
    } else if (type === 'function_call_output') {
      speaking = null;
      const parts = chatParts(item.output);
      turns.push(...toolAnswer(str(item.call_id), parts.filter((p) => p.type === 'text').map((p) => str(p.text)), parts.filter((p) => p.type !== 'text')));
    } else if (type !== 'reasoning' && type !== 'additional_tools') {
      // Reasoning is sealed for the model that wrote it; tools listed in the input are in `names`.
      refuse(`a "${str(type)}" input item`);
    }
  }
  return [...(system.length > 0 ? [{ role: 'system', content: system.join('\n\n') }] : []), ...joinUserTurns(turns)];
}

/** A Responses request as the Chat Completions request `baseUrl` is sent. Throws NotOnBackendError. */
export function responsesToChat(request: Obj, baseUrl: string, names: ToolNames): ChatTranslation {
  const held = heldElsewhere(request);
  if (held !== null) refuse(`\`${held}\``);
  const notSent = Object.keys(request).filter((f) => !CARRIED.has(f) && request[f] != null);
  const body: Obj = { model: request.model, messages: conversation(request, names) };
  if ((body.messages as Obj[]).length === 0) refuse('an `input` with nothing to answer');

  const choice = request.tool_choice ?? 'auto';
  const named = isObj(choice) && choice.type === 'function' ? names.wireOf(str(choice.name), choice.namespace) : null;
  if (named === null && typeof choice !== 'string') refuse(`a tool_choice of the type "${str((choice as Obj).type)}"`);
  // A tool OpenAI runs, or a custom one, whose input is free text.
  if (names.functions.length === 0 && names.others.length > 0) refuse(`a request whose only tools are of other types than "function" (${names.others[0]})`);
  for (const other of names.others) notSent.push(`tools.${other}`);
  if (offeredTools(request).some((tool) => tool.type === 'namespace' && str(tool.description) !== '')) notSent.push('tools.namespace.description');
  if (names.functions.length > 0) {
    body.tools = names.functions.map(({ wire, tool }) => ({
      type: 'function',
      function: {
        name: wire, ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
        ...(isObj(tool.parameters) ? { parameters: tool.parameters } : {}), ...(tool.strict === true ? { strict: true } : {}),
      },
    }));
    if (named !== null || choice !== 'auto') body.tool_choice = named === null ? choice : { type: 'function', function: { name: named } };
    if (request.parallel_tool_calls === false) body.parallel_tool_calls = false;
  }

  if (typeof request.max_output_tokens === 'number') body[limitField(baseUrl)] = request.max_output_tokens;
  for (const f of ['temperature', 'top_p']) if (typeof request[f] === 'number') body[f] = request[f];

  const reasoning = isObj(request.reasoning) ? request.reasoning : {};
  if (typeof reasoning.effort === 'string') body.reasoning_effort = reasoning.effort;
  for (const f of Object.keys(reasoning)) if (f !== 'effort' && f !== 'summary' && reasoning[f] != null) notSent.push(`reasoning.${f}`);

  const text = isObj(request.text) ? request.text : {};
  const format = isObj(text.format) ? text.format : {};
  if (format.type != null && !['text', 'json_object', 'json_schema'].includes(str(format.type))) refuse(`a text format of the type "${str(format.type)}"`);
  if (format.type === 'json_schema') {
    const { type: _type, ...schema } = format;
    body.response_format = { type: 'json_schema', json_schema: schema };
  } else if (format.type === 'json_object') body.response_format = { type: 'json_object' };
  for (const f of Object.keys(text)) if (f !== 'format' && text[f] != null) notSent.push(`text.${f}`);

  if (request.stream === true) {
    body.stream = true;
    body.stream_options = { include_usage: true };
  }
  return { body, notSent };
}

/** Whether the client asked to be shown the model's reasoning. */
export const wantsReasoning = (request: Obj): boolean => isObj(request.reasoning) && request.reasoning.summary != null && request.reasoning.summary !== 'none';

/** Whether `backend` takes a Responses request as it is. */
export const speaksResponses = (backend: BackendCredentials): boolean => isOpenAIHost(backend.baseUrl);
