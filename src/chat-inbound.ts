// A /v1/chat/completions body as the Anthropic Messages body the Claude pool
// serves, and the answer back: messages with tool calls, tool results and
// images, tool definitions, tool_choice, usage and the finish reason.
//
// A part or a tool that is already in Anthropic's shape passes as it is: some
// clients switch to that shape when the model name says Claude, on this route
// too. What has no counterpart is dropped with a warning.

import { imagePart, parseArguments, translateToolChoice } from './responses-inbound.js';

type Part = Record<string, unknown>;
type Message = { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: unknown };

/** Content parts in Anthropic's shape. A string stays a string. */
function chatContent(content: unknown, warnings: string[]): unknown {
  if (!Array.isArray(content)) return content;
  const out: Part[] = [];
  for (const p of content as Part[]) {
    if (p?.type === 'image_url') {
      const url = typeof p.image_url === 'string' ? p.image_url : (p.image_url as { url?: unknown } | null | undefined)?.url;
      const image = typeof url === 'string' ? imagePart(url, warnings) : null;
      if (image) out.push(image);
    } else if (p?.type === 'refusal') {
      if (typeof p.refusal === 'string' && p.refusal !== '') out.push({ type: 'text', text: p.refusal });
    } else if (p?.type === 'input_audio' || p?.type === 'file') {
      warnings.push(`content part ${p.type} dropped`);
    } else {
      out.push(p);
    }
  }
  return out;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as Part[]).filter((p) => typeof p?.text === 'string').map((p) => p.text as string).join('\n');
}

function toolUses(calls: unknown[], warnings: string[]): Part[] {
  const out: Part[] = [];
  for (const call of calls as Array<{ id?: unknown; function?: { name?: unknown; arguments?: unknown } } | null>) {
    const name = call?.function?.name;
    if (typeof name !== 'string' || name === '' || typeof call?.id !== 'string' || call.id === '') {
      warnings.push('tool call without a function name or an id dropped');
      continue;
    }
    out.push({ type: 'tool_use', id: call.id, name, input: parseArguments(call.function?.arguments, name, warnings) });
  }
  return out;
}

/** The system text and the messages of a chat body. */
export function chatMessagesToAnthropic(messages: Message[], warnings: string[]): { system: string; messages: Array<{ role: string; content: unknown }> } {
  const system: string[] = [];
  const out: Array<{ role: string; content: unknown }> = [];
  // Claude wants the results of one turn's calls in one message.
  let results: Part[] | null = null;
  for (const m of messages) {
    if (m?.role === 'tool') {
      if (typeof m.tool_call_id !== 'string' || m.tool_call_id === '') {
        warnings.push('tool message without tool_call_id dropped');
        continue;
      }
      if (!results) out.push({ role: 'user', content: results = [] });
      results.push({ type: 'tool_result', tool_use_id: m.tool_call_id, content: chatContent(m.content, warnings) ?? '' });
      continue;
    }
    if (m?.role === 'system' || m?.role === 'developer') {
      const text = textOf(m.content);
      if (text) system.push(text);
      continue;
    }
    results = null;
    const content = chatContent(m?.content, warnings);
    if (m?.role !== 'assistant') {
      out.push({ role: 'user', content });
      continue;
    }
    const uses = Array.isArray(m.tool_calls) ? toolUses(m.tool_calls, warnings) : [];
    const said = typeof content === 'string' && content !== '' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content as Part[] : [];
    if (uses.length > 0) out.push({ role: 'assistant', content: [...said, ...uses] });
    else if (said.length > 0) out.push({ role: 'assistant', content });
  }
  return { system: system.join('\n'), messages: out };
}

/** Tool definitions and the choice among them, as fields of the Anthropic body. None when the body has no tool. */
export function chatToolsToAnthropic(body: Record<string, unknown>, warnings: string[]): { tools?: Part[]; tool_choice?: Part } {
  const tools: Part[] = [];
  for (const t of (Array.isArray(body.tools) ? body.tools : []) as Array<Part | null>) {
    const f = t?.type === 'function' ? (t.function ?? t) as Part : null;
    if (f && typeof f.name === 'string' && f.name !== '') {
      const schema = f.parameters !== null && typeof f.parameters === 'object' ? f.parameters : { type: 'object', properties: {} };
      tools.push({
        name: f.name, ...(typeof f.description === 'string' ? { description: f.description } : {}), input_schema: schema,
        // The caller's guarantee that the arguments match its schema; Claude has the same one.
        ...(f.strict === true ? { strict: true } : {}),
      });
    } else if (t && !f && typeof t.name === 'string' && (t.input_schema !== undefined || /_\d{8}$/.test(String(t.type)))) {
      // Anthropic's shape: a tool with its input_schema, or one of Anthropic's own (`web_search_20260318`).
      tools.push(t);
    } else {
      warnings.push(`${String(t?.type)} tool dropped`);
    }
  }
  if (tools.length === 0) return {};
  const c = body.tool_choice as { type?: unknown; function?: { name?: unknown } } | string | null | undefined;
  const native = c !== null && typeof c === 'object' && (c.type === 'any' || c.type === 'tool' || c.type === 'none');
  const choice = native
    ? { ...c, ...(body.parallel_tool_calls === false && c.type !== 'none' ? { disable_parallel_tool_use: true } : {}) } as Part
    : translateToolChoice(c !== null && typeof c === 'object' && c.function ? { type: c.type, name: c.function.name } : c ?? undefined, body.parallel_tool_calls);
  return { tools, ...(choice ? { tool_choice: choice } : {}) };
}

/**
 * The finish reason for a stop reason. Everything but a finished answer and a
 * tool call is `length`: the answer was cut short, so a client must not parse
 * it as a whole one. `schema_enforcement_failed` is Opus 5.6 and Sonnet 5.6
 * saying the output never matched the request's schema; Anthropic's own
 * OpenAI-compatible endpoint reports it as `length` too.
 */
export function chatFinishReason(stop: unknown): 'stop' | 'tool_calls' | 'length' {
  if (stop === 'tool_use') return 'tool_calls';
  return stop === 'end_turn' || stop === 'stop_sequence' ? 'stop' : 'length';
}

/** Usage in OpenAI's terms: the prompt count includes what the cache served and stored. */
export function chatUsage(usage: unknown): Record<string, unknown> {
  const u = (usage ?? {}) as Record<string, unknown>;
  const n = (k: string): number => (typeof u[k] === 'number' ? u[k] as number : 0);
  const cached = n('cache_read_input_tokens');
  const prompt = n('input_tokens') + cached + n('cache_creation_input_tokens');
  const completion = n('output_tokens');
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, prompt_tokens_details: { cached_tokens: cached } };
}

/** A buffered Anthropic message as a chat completion. */
export function anthropicToOpenai(body: Record<string, unknown>): Record<string, unknown> {
  const blocks = (Array.isArray(body.content) ? body.content : []) as Part[];
  const text = blocks.filter((b) => b?.type === 'text').map((b) => String(b.text ?? '')).join('');
  // Only a turn that ended on its calls is one to run them from.
  const calls = body.stop_reason === 'tool_use' ? blocks.filter((b) => b?.type === 'tool_use') : [];
  const message: Record<string, unknown> = { role: 'assistant', content: text === '' && calls.length > 0 ? null : text };
  if (calls.length > 0) {
    message.tool_calls = calls.map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
  }
  return {
    id: `chatcmpl-${(body.id as string || '').replace('msg_', '')}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: body.model,
    choices: [{ index: 0, message, finish_reason: chatFinishReason(body.stop_reason) }],
    usage: chatUsage(body.usage),
  };
}
