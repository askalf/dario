/**
 * Anthropic Messages ⇄ OpenAI Responses translator, ported into dario so that a
 * ChatGPT-subscription (codex) account can serve Anthropic-shape `/v1/messages`
 * requests. It was developed and live-probe-validated outside this repo, then
 * copied here with no change to any translation logic. The only port edits: the
 * Anthropic-side types and the reasoning-effort thresholds it used to import
 * from a sibling module are inlined below.
 */

import { JSON_MODE } from './claude-output-format.js';
/**
 * Anthropic Messages ⇄ OpenAI *Responses API* translation.
 *
 * Targets the Responses API (not Chat Completions): the ChatGPT Codex
 * backend speaks Responses, and reasoning models reject tools on
 * chat/completions. This
 * module targets the newer `/v1/responses` shape, which is REQUIRED for
 * the reasoning-model + function-tools combination: gpt-5.6-sol (and the
 * o-series) REJECT function tools together with reasoning on
 * `/chat/completions`, but accept both on `/responses`. That combination
 * is exactly Claude Code's case — CC always sends its 30+ tools and often
 * has thinking enabled — so this is the path dario 5.1 needs to drive a
 * reasoning model as a Claude backend.
 *
 * Pure data transforms — no network, no fs, no timers. A later wiring
 * phase will translate an inbound Messages request with
 * `anthropicToResponsesRequest`, POST it to `{baseUrl}/responses`, and
 * translate the reply back with `responsesToAnthropicResponse`
 * (non-streaming) — streaming is deferred (see the P0.6 stub below).
 *
 * The Responses shape is item-array based and sits closer to Anthropic's
 * block model than chat completions does. Field names CONFIRMED against
 * the OpenAI SDK type sources (openai-python `types/responses/*`); the
 * shapes that differ from the chat-completions translator are called out
 * where they occur:
 *
 *   - system  → top-level `instructions` (a string), NOT a role message.
 *   - messages → `input[]` items. User text/images become one message
 *     item with `input_text` / `input_image` parts (image_url is a bare
 *     string here, not `{url}`). Assistant text replays as a message item
 *     with a plain string. Assistant tool_use blocks become top-level
 *     `function_call` items; user tool_result blocks become top-level
 *     `function_call_output` items. Anthropic `tool_use_id` ↔ Responses
 *     `call_id` threads the two.
 *   - tools    → FLATTENED function tools `{type,name,description,
 *     parameters}` (chat nests these under `.function`).
 *   - tool_choice forced form → FLATTENED `{type:'function', name}`
 *     (chat uses `{type:'function', function:{name}}`).
 *   - thinking → `reasoning:{effort}` (+ `summary:'auto'` so a reasoning
 *     summary comes back and can round-trip to a thinking block). Unlike
 *     chat completions, reasoning + tools together is ALLOWED here — the
 *     whole reason this module exists.
 *   - max_tokens → `max_output_tokens`; `store:false` (stateless — dario
 *     keeps no server-side conversation).
 *
 * Deliberate lossy edges (documented at the relevant function):
 *   - `cache_control` is dropped silently (no Responses analog).
 *   - Reasoning models reject sampling params: `temperature`/`top_p` are
 *     omitted whenever reasoning is enabled.
 *   - assistant `thinking` / `redacted_thinking` blocks are dropped from
 *     the OUTBOUND request (no faithful inbound slot; encrypted_content
 *     round-tripping is a later concern). Reasoning that the model
 *     returns IS surfaced (as thinking blocks) on the response side.
 *   - Anthropic server tools (entries without `input_schema`) are skipped.
 *   - images inside `tool_result` content are dropped
 *     (`function_call_output.output` is a string); sibling text survives.
 */

// ─────────────────────────────────────────────────────────────────────
// Anthropic-side types (Messages API, as Claude Code sends it)
// ─────────────────────────────────────────────────────────────────────

export interface AnthropicTextBlock {
  type: 'text';
  text: string;
  cache_control?: unknown;
}

export interface AnthropicImageBlock {
  type: 'image';
  source:
    | { type: 'base64'; media_type: string; data: string }
    | { type: 'url'; url: string };
  cache_control?: unknown;
}

export interface AnthropicToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
  cache_control?: unknown;
}

export interface AnthropicToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content?: string | Array<Record<string, unknown>>;
  is_error?: boolean;
  cache_control?: unknown;
}

export type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock
  | { type: string; [key: string]: unknown };

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

export interface AnthropicTool {
  name: string;
  description?: string;
  input_schema?: Record<string, unknown>;
  /** Server-tool discriminator (`bash_20250124`, …). Untranslatable. */
  type?: string;
  cache_control?: unknown;
  /** Anthropic's strict tool use: the model's input is held to `input_schema`. */
  strict?: boolean;
}

export interface AnthropicToolChoice {
  type: 'auto' | 'any' | 'tool' | 'none';
  name?: string;
  disable_parallel_tool_use?: boolean;
}

export interface AnthropicThinkingConfig {
  type: 'enabled' | 'disabled';
  budget_tokens?: number;
}

export interface AnthropicRequest {
  model: string;
  system?: string | AnthropicTextBlock[];
  messages: AnthropicMessage[];
  tools?: AnthropicTool[];
  tool_choice?: AnthropicToolChoice;
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
  stream?: boolean;
  thinking?: AnthropicThinkingConfig;
  metadata?: { user_id?: string | null };
  output_config?: { format?: { type?: string; strict?: boolean; schema?: unknown } | null };
}

export type AnthropicStopReason =
  | 'end_turn'
  | 'max_tokens'
  | 'tool_use'
  | 'refusal'
  | 'stop_sequence';

export interface AnthropicUsage {
  input_tokens: number;
  output_tokens: number;
  /** Present when the Responses usage carried `input_tokens_details`. */
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export interface AnthropicResponse {
  id: string;
  type: 'message';
  role: 'assistant';
  model: string;
  content: Array<AnthropicTextBlock | AnthropicToolUseBlock>;
  stop_reason: AnthropicStopReason | null;
  stop_sequence: string | null;
  usage: AnthropicUsage;
}

/**
 * Thinking-budget → reasoning_effort thresholds. Claude Code's thinking
 * tiers land at ~4k ("think"), ~10k ("think hard") and 31999
 * ("ultrathink") budget_tokens, so the cut points sit between those
 * tiers:
 *
 *   budget_tokens ≤ 4096            → 'low'
 *   4096 < budget_tokens ≤ 16384    → 'medium'
 *   budget_tokens > 16384           → 'high'
 *
 * `thinking` absent, disabled, or without a positive budget → no
 * `reasoning_effort` in the output (upstream default applies).
 */
export const REASONING_EFFORT_LOW_MAX = 4096;
export const REASONING_EFFORT_MEDIUM_MAX = 16384;

// ─────────────────────────────────────────────────────────────────────
// Anthropic-side extension: a thinking content block on the RESPONSE.
// AnthropicResponse.content above is text|tool_use only;
// the Responses API can return reasoning, so we widen the content union
// for this module's output while reusing AnthropicResponse for the rest.
// ─────────────────────────────────────────────────────────────────────

export interface AnthropicThinkingBlock {
  type: 'thinking';
  thinking: string;
}

export type ResponsesAnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicToolUseBlock
  | AnthropicThinkingBlock;

/** AnthropicResponse but with a content union that admits thinking blocks. */
export type AnthropicResponseWithThinking = Omit<AnthropicResponse, 'content'> & {
  content: ResponsesAnthropicContentBlock[];
};

// ─────────────────────────────────────────────────────────────────────
// OpenAI Responses-side types (request)
// ─────────────────────────────────────────────────────────────────────

export interface ResponsesInputText {
  type: 'input_text';
  text: string;
}

/** Responses `input_image`: image_url is a bare string (URL or data URI). */
export interface ResponsesInputImage {
  type: 'input_image';
  image_url: string;
  detail?: 'auto' | 'low' | 'high';
}

export type ResponsesInputContentPart = ResponsesInputText | ResponsesInputImage;

/** A role message input item (the "EasyInputMessage" form). */
export interface ResponsesInputMessage {
  role: 'user' | 'assistant' | 'system' | 'developer';
  content: string | ResponsesInputContentPart[];
}

/** Assistant tool call, replayed as a top-level input item. */
export interface ResponsesFunctionCallItem {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
  id?: string;
}

/** Tool result, fed back as a top-level input item (output is a string). */
export interface ResponsesFunctionCallOutputItem {
  type: 'function_call_output';
  call_id: string;
  output: string;
}

export type ResponsesInputItem =
  | ResponsesInputMessage
  | ResponsesFunctionCallItem
  | ResponsesFunctionCallOutputItem;

/** Flattened function tool — NOT nested under `.function` like chat. */
export interface ResponsesFunctionTool {
  type: 'function';
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
  strict?: boolean | null;
}

/**
 * The Responses hosted web-search tool (v6.4). `filters.allowed_domains` and
 * `user_location` are the two Anthropic web-search options it can carry;
 * `blocked_domains` and `max_uses` have no equivalent and are dropped.
 */
export interface ResponsesWebSearchTool {
  type: 'web_search';
  filters?: { allowed_domains?: string[] };
  user_location?: { type: 'approximate'; city?: string; region?: string; country?: string; timezone?: string };
  search_context_size?: 'low' | 'medium' | 'high';
}

export type ResponsesTool = ResponsesFunctionTool | ResponsesWebSearchTool;

export type ResponsesToolChoice =
  | 'auto'
  | 'none'
  | 'required'
  | { type: 'function'; name: string }
  /** Force the hosted web search (the backend accepts `web_search` here, not a function name). */
  | { type: 'web_search' };

export interface ResponsesReasoningConfig {
  /**
   * The backend accepts more levels than the thinking-budget mapping can
   * produce: probed 2026-08-29 against a live account, `none, minimal, low,
   * medium, high, xhigh, max` are all valid and `ultra` 400s. The wider set
   * is reachable only when a caller names an effort outright (dario#1260);
   * `thinkingToReasoningEffort` still only ever yields low/medium/high.
   */
  effort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  summary?: 'auto' | 'concise' | 'detailed';
}

export interface ResponsesRequest {
  model: string;
  input: ResponsesInputItem[];
  instructions?: string;
  tools?: ResponsesTool[];
  /** `web_search_call.action.sources` — the searched URLs, which the Anthropic result block needs. */
  include?: string[];
  tool_choice?: ResponsesToolChoice;
  parallel_tool_calls?: boolean;
  reasoning?: ResponsesReasoningConfig;
  max_output_tokens?: number;
  temperature?: number;
  top_p?: number;
  stream?: boolean;
  store?: boolean;
  /** Structured output: the JSON schema the answer follows. */
  text?: { format: { type: 'json_schema'; name: string; strict: boolean; schema: unknown } };
  /** Routing hint for the backend's prompt cache; see `codexPromptCacheKey`. */
  prompt_cache_key?: string;
}

// ─────────────────────────────────────────────────────────────────────
// OpenAI Responses-side types (response / output items)
// ─────────────────────────────────────────────────────────────────────

export interface ResponsesOutputText {
  type: 'output_text';
  text: string;
  annotations?: unknown[];
}

export interface ResponsesRefusal {
  type: 'refusal';
  refusal: string;
}

export type ResponsesMessageContentPart =
  | ResponsesOutputText
  | ResponsesRefusal
  | { type: string; [key: string]: unknown };

export interface ResponsesMessageItem {
  type: 'message';
  id?: string;
  role: 'assistant';
  status?: string;
  content?: ResponsesMessageContentPart[];
}

/** Response-side function_call: carries BOTH `id` (item id) and `call_id`. */
export interface ResponsesResponseFunctionCall {
  type: 'function_call';
  id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  status?: string;
}

export interface ResponsesReasoningSummaryPart {
  type: 'summary_text';
  text: string;
}

export interface ResponsesReasoningContentPart {
  type: 'reasoning_text';
  text: string;
}

export interface ResponsesReasoningItem {
  type: 'reasoning';
  id?: string;
  summary?: ResponsesReasoningSummaryPart[];
  content?: ResponsesReasoningContentPart[];
  encrypted_content?: string | null;
  status?: string;
}

/**
 * A hosted web-search step as the backend reports it. `action.type` is
 * `search` (with `query` and, when `include: web_search_call.action.sources`
 * was asked for, `sources`), `open_page` (`url`) or `find_in_page`
 * (`url`, `pattern`) — probed 2026-09-12 on the ChatGPT backend.
 */
export interface ResponsesWebSearchCallItem {
  type: 'web_search_call';
  id?: string;
  status?: string;
  action?: {
    type?: string;
    query?: string;
    queries?: string[];
    url?: string;
    pattern?: string;
    sources?: Array<{ type?: string; url?: string }>;
  };
}

export type ResponsesOutputItem =
  | ResponsesMessageItem
  | ResponsesResponseFunctionCall
  | ResponsesReasoningItem
  | ResponsesWebSearchCallItem
  | { type: string; [key: string]: unknown };

export interface ResponsesUsage {
  input_tokens?: number;
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  output_tokens?: number;
  output_tokens_details?: { reasoning_tokens?: number };
  total_tokens?: number;
}

/**
 * Responses usage in Anthropic terms.
 *
 * The two APIs count cached prompt tokens differently: OpenAI's
 * `input_tokens` INCLUDES the cached prefix and reports it again under
 * `input_tokens_details.cached_tokens`; Anthropic's `input_tokens` EXCLUDES
 * it and reports it beside as `cache_read_input_tokens`. A client summing the
 * Anthropic fields (Claude Code's context meter does) would count the cached
 * prefix twice if the number were copied across, so it is netted out here.
 * `cache_write_tokens` (the 24h-retention write on newer models) maps to
 * `cache_creation_input_tokens` the same way. Without `input_tokens_details`
 * the usage stays two-field, exactly as before.
 */
export function anthropicUsageFromResponses(u: ResponsesUsage | null | undefined): AnthropicUsage {
  const input = typeof u?.input_tokens === 'number' ? u.input_tokens : 0;
  const output = typeof u?.output_tokens === 'number' ? u.output_tokens : 0;
  const d = u?.input_tokens_details;
  if (!d || typeof d !== 'object') return { input_tokens: input, output_tokens: output };
  const cached = typeof d.cached_tokens === 'number' && d.cached_tokens > 0 ? d.cached_tokens : 0;
  const written = typeof d.cache_write_tokens === 'number' && d.cache_write_tokens > 0 ? d.cache_write_tokens : 0;
  return {
    input_tokens: Math.max(0, input - cached - written),
    output_tokens: output,
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: written,
  };
}

export interface ResponsesResponse {
  id?: string;
  object?: string;
  model?: string;
  /** completed | failed | in_progress | cancelled | queued | incomplete (Azure also: requires_action). */
  status?: string;
  output?: ResponsesOutputItem[];
  output_text?: string;
  incomplete_details?: { reason?: string } | null;
  error?: { code?: string; message?: string } | null;
  usage?: ResponsesUsage | null;
}

// ─────────────────────────────────────────────────────────────────────
// Small local helpers.
// Thresholds are IMPORTED so the two translators stay in lock-step.
// ─────────────────────────────────────────────────────────────────────

/** thinking → reasoning effort, at the same cut points as the chat path. */
export function thinkingToReasoningEffort(
  thinking: AnthropicThinkingConfig | undefined,
): 'low' | 'medium' | 'high' | undefined {
  if (!thinking || thinking.type !== 'enabled') return undefined;
  const budget = thinking.budget_tokens;
  if (typeof budget !== 'number' || !Number.isFinite(budget) || budget <= 0) {
    return undefined;
  }
  if (budget <= REASONING_EFFORT_LOW_MAX) return 'low';
  if (budget <= REASONING_EFFORT_MEDIUM_MAX) return 'medium';
  return 'high';
}

/** Flatten a Messages `system` field (string or text-block array). */
function flattenSystem(system: AnthropicRequest['system']): string {
  if (typeof system === 'string') return system;
  if (!Array.isArray(system)) return '';
  const parts: string[] = [];
  for (const block of system) {
    // cache_control dropped silently — no Responses analog.
    if (block && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n\n');
}

/**
 * Stringify a tool_result's content for a `function_call_output.output`,
 * which carries a string. Text blocks join with newlines; images/other
 * non-text blocks are dropped unless there is no text at all, in which
 * case the raw array is JSON-stringified so the data survives.
 */
function toolResultContentToString(
  content: AnthropicToolResultBlock['content'],
): string {
  if (content === undefined || content === null) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return JSON.stringify(content);
  const texts: string[] = [];
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text);
    }
  }
  if (texts.length > 0) return texts.join('\n');
  return content.length > 0 ? JSON.stringify(content) : '';
}

function imageBlockToResponsesPart(block: AnthropicImageBlock): ResponsesInputImage | null {
  const source = block.source;
  if (!source || typeof source !== 'object') return null;
  if (source.type === 'base64' && typeof source.data === 'string') {
    const media = typeof source.media_type === 'string' ? source.media_type : 'image/png';
    return { type: 'input_image', image_url: `data:${media};base64,${source.data}` };
  }
  if (source.type === 'url' && typeof source.url === 'string') {
    return { type: 'input_image', image_url: source.url };
  }
  return null;
}

/** JSON-stringify tool_use input defensively (circular → `{}`). */
function stringifyToolInput(input: unknown): string {
  try {
    return JSON.stringify(input ?? {});
  } catch {
    return '{}';
  }
}

/**
 * Parse function-call arguments defensively. Upstreams occasionally emit
 * truncated or malformed JSON (notably on truncation); rather than throw
 * mid-response, unparseable arguments degrade to `{}` — the client's own
 * tool validation reports the missing fields.
 */
function safeParseArguments(raw: string | undefined): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function anthropicMessageId(id: string | undefined): string {
  if (typeof id === 'string' && id.length > 0) {
    return id.startsWith('msg_') ? id : `msg_${id}`;
  }
  return 'msg_responses_translate';
}

// ─────────────────────────────────────────────────────────────────────
// Request translation: Anthropic → Responses
// ─────────────────────────────────────────────────────────────────────

/**
 * Translate one Anthropic user message (block form) into Responses input
 * items. tool_result blocks become top-level `function_call_output`
 * items and are emitted FIRST — they answer the previous assistant
 * turn's `function_call`s and must precede any fresh user content.
 * Remaining text/image blocks collapse into one user message item (a
 * plain string when it is a single text block, else `input_text` /
 * `input_image` parts).
 */
function translateUserBlocks(blocks: AnthropicContentBlock[]): ResponsesInputItem[] {
  const out: ResponsesInputItem[] = [];
  const parts: ResponsesInputContentPart[] = [];

  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'tool_result') {
      const tr = block as AnthropicToolResultBlock;
      out.push({
        type: 'function_call_output',
        call_id: typeof tr.tool_use_id === 'string' ? tr.tool_use_id : '',
        output: toolResultContentToString(tr.content),
      });
    } else if (block.type === 'text' && typeof (block as AnthropicTextBlock).text === 'string') {
      parts.push({ type: 'input_text', text: (block as AnthropicTextBlock).text });
    } else if (block.type === 'image') {
      const part = imageBlockToResponsesPart(block as AnthropicImageBlock);
      if (part) parts.push(part);
    }
    // Unknown block types (document, search_result, …) are dropped.
  }

  const only = parts.length === 1 ? parts[0] : undefined;
  if (only && only.type === 'input_text') {
    out.push({ role: 'user', content: only.text });
  } else if (parts.length > 0) {
    out.push({ role: 'user', content: parts });
  }
  return out;
}

/**
 * Translate one Anthropic assistant message (block form) into Responses
 * input items: joined text becomes a single assistant message item (plain
 * string); each tool_use becomes a top-level `function_call` item whose
 * `call_id` mirrors the Anthropic tool_use `id`. thinking /
 * redacted_thinking blocks are dropped — no faithful inbound slot.
 */
function translateAssistantBlocks(blocks: AnthropicContentBlock[]): ResponsesInputItem[] {
  const out: ResponsesInputItem[] = [];
  const texts: string[] = [];
  const calls: ResponsesFunctionCallItem[] = [];

  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof (block as AnthropicTextBlock).text === 'string') {
      texts.push((block as AnthropicTextBlock).text);
    } else if (block.type === 'tool_use') {
      const tu = block as AnthropicToolUseBlock;
      calls.push({
        type: 'function_call',
        call_id: typeof tu.id === 'string' ? tu.id : '',
        name: typeof tu.name === 'string' ? tu.name : '',
        arguments: stringifyToolInput(tu.input),
      });
    }
  }

  if (texts.length > 0) out.push({ role: 'assistant', content: texts.join('\n\n') });
  for (const call of calls) out.push(call);
  return out;
}

function translateToolChoice(
  choice: AnthropicToolChoice | undefined,
  webSearchName?: string,
): ResponsesToolChoice | undefined {
  if (!choice || typeof choice !== 'object') return undefined;
  switch (choice.type) {
    case 'auto':
      return 'auto';
    case 'none':
      return 'none';
    case 'any':
      return 'required';
    case 'tool':
      // Responses forced form is FLATTENED: {type:'function', name}. Forcing
      // the hosted web search is its own shape — `{type:'function', name:
      // 'web_search'}` names a function the request never declared and the
      // backend 400s ("Tool choice 'function' not found in 'tools'").
      if (typeof choice.name === 'string' && choice.name === webSearchName) return { type: 'web_search' };
      return typeof choice.name === 'string'
        ? { type: 'function', name: choice.name }
        : 'required';
    default:
      return undefined;
  }
}

/**
 * Extra max_output_tokens reserved for reasoning tokens, by effort, so the
 * client's intended visible-output budget survives on a reasoning model
 * (max_output_tokens caps reasoning + output combined on the Responses API).
 */
export const REASONING_HEADROOM = {
  none: 0, minimal: 6000, low: 12000, medium: 25000, high: 50000,
  // dario#1260 widened the reachable levels beyond what the thinking-budget
  // mapping produces. xhigh and max reason MUCH harder — measured through
  // dario on one identical prompt, same model, only the level changing:
  // low 1,982 output tokens, high 3,947, max 11,160. Reserve above the trend
  // rather than on it: under-reserving is the failure this table exists to
  // prevent (reasoning eats the whole budget, status incomplete, empty turn),
  // and both values are clamped by RESPONSES_MAX_OUTPUT_CAP anyway.
  xhigh: 80000, max: 120000,
} as const;
/** gpt-5.x / o-series output ceiling (tokens). */
export const RESPONSES_MAX_OUTPUT_CAP = 128000;

export interface AnthropicToResponsesOptions {
  /**
   * `reasoning.summary` value when reasoning is enabled. Default 'auto':
   * without a summary, the reasoning items come back with an empty
   * `summary[]` and there is nothing to round-trip into a thinking block.
   * Pass `null` to omit `summary` entirely.
   */
  reasoningSummary?: 'auto' | 'concise' | 'detailed' | null;
  /**
   * Force `reasoning.effort`, overriding whatever `thinking.budget_tokens`
   * would have implied. Set from a model-name effort suffix on the Codex
   * route (dario#1260, `gpt-5.6-terra:high`), which is the only way an
   * Anthropic-shape caller can choose an effort the budget thresholds cannot
   * express. Unset means the existing thinking-derived behaviour, unchanged.
   */
  effort?: ResponsesReasoningConfig['effort'];
  /**
   * `store`. Default false — dario is stateless and keeps no server-side
   * conversation. Set true only if a caller wants OpenAI-side retention.
   */
  store?: boolean;
}

/**
 * Translate an Anthropic Messages request into an OpenAI Responses
 * request body for `{baseUrl}/responses`.
 *
 * Anthropic `input_schema` is already JSON Schema, which is what the
 * Responses `parameters` field expects — it passes through unchanged.
 * Tool entries without an `input_schema` (Anthropic server tools such as
 * `web_search_20250305`) have no function-tool equivalent and are
 * skipped. `cache_control` is dropped wherever it appears.
 */
export function anthropicToResponsesRequest(
  body: AnthropicRequest,
  targetModel: string,
  options: AnthropicToResponsesOptions = {},
): ResponsesRequest {
  const input: ResponsesInputItem[] = [];

  for (const msg of Array.isArray(body.messages) ? body.messages : []) {
    if (!msg || typeof msg !== 'object') continue;
    if (typeof msg.content === 'string') {
      input.push({ role: msg.role === 'assistant' ? 'assistant' : 'user', content: msg.content });
      continue;
    }
    if (!Array.isArray(msg.content)) continue;
    if (msg.role === 'assistant') {
      input.push(...translateAssistantBlocks(msg.content));
    } else {
      input.push(...translateUserBlocks(msg.content));
    }
  }

  const out: ResponsesRequest = {
    model: targetModel,
    input,
    store: options.store ?? false,
  };

  // ChatGPT's own JSON mode answers 400 unless the input says JSON, and these
  // instructions do not count. So JSON mode goes to it as it goes to Claude.
  const format = body.output_config?.format;
  const instructions = [flattenSystem(body.system), format?.type === 'json_object' ? JSON_MODE : ''].filter(Boolean).join('\n\n');
  if (instructions.length > 0) out.instructions = instructions;

  // The client's name for the hosted web search, once one is declared, so a
  // forced tool_choice on it translates to the hosted-tool choice.
  let webSearchName: string | undefined;
  if (Array.isArray(body.tools)) {
    const tools: ResponsesTool[] = [];
    let webSearch = false;
    for (const tool of body.tools) {
      if (!tool || typeof tool.name !== 'string') continue;
      // Anthropic's hosted web search → the backend's hosted web search. The
      // two options both sides speak travel; the rest is dropped. Asking for
      // `action.sources` is what lets the result block name the pages it
      // searched rather than come back empty.
      const t = tool as unknown as { type?: string; allowed_domains?: unknown; user_location?: Record<string, unknown> };
      if (typeof t.type === 'string' && t.type.startsWith('web_search') && !webSearch) {
        webSearch = true;
        webSearchName = tool.name;
        const ws: ResponsesWebSearchTool = { type: 'web_search' };
        if (Array.isArray(t.allowed_domains) && t.allowed_domains.length > 0) ws.filters = { allowed_domains: t.allowed_domains.filter((d): d is string => typeof d === 'string') };
        const loc = t.user_location;
        if (loc && typeof loc === 'object') {
          const l: ResponsesWebSearchTool['user_location'] = { type: 'approximate' };
          for (const k of ['city', 'region', 'country', 'timezone'] as const) if (typeof loc[k] === 'string') l[k] = loc[k] as string;
          ws.user_location = l;
        }
        tools.push(ws);
        continue;
      }
      if (!tool.input_schema || typeof tool.input_schema !== 'object') continue;
      const fn: ResponsesFunctionTool = {
        type: 'function',
        name: tool.name,
        parameters: tool.input_schema,
      };
      if (typeof tool.description === 'string') fn.description = tool.description;
      // An Anthropic tool is not strict unless it says so, and a Responses
      // tool that leaves `strict` out is left to the backend's default, under
      // which optional parameters came back as required ones (dario#1836). So
      // the common case is stated. A tool that does ask for strict goes out
      // without the field, as before: the two APIs mean different schemas by
      // it (Anthropic's allows optional properties, the Responses one requires
      // every property and `additionalProperties: false`), and the backend
      // refuses `strict: true` on a schema that is not that as an invalid one.
      if (tool.strict !== true) fn.strict = false;
      tools.push(fn);
    }
    if (tools.length > 0) out.tools = tools;
    if (webSearch) out.include = ['web_search_call.action.sources'];
  }

  const toolChoice = translateToolChoice(body.tool_choice, webSearchName);
  if (toolChoice !== undefined && out.tools) out.tool_choice = toolChoice;
  if (body.tool_choice?.disable_parallel_tool_use === true && out.tools) {
    out.parallel_tool_calls = false;
  }

  // An explicitly named effort wins over the thinking-budget mapping: the
  // caller asked for a level, not a budget, and the thresholds cannot express
  // xhigh or max at all.
  const effort = options.effort ?? thinkingToReasoningEffort(body.thinking);
  if (effort) {
    out.reasoning = { effort };
    const summary = options.reasoningSummary === undefined ? 'auto' : options.reasoningSummary;
    if (summary !== null) out.reasoning.summary = summary;
  }

  if (typeof body.max_tokens === 'number' && body.max_tokens > 0) {
    // CRITICAL: on the Responses API, max_output_tokens caps reasoning +
    // visible output COMBINED, but the client's max_tokens is its intended
    // *visible-output* budget. With reasoning on, the model can spend the
    // whole budget thinking and return status `incomplete` with NO message —
    // the client then renders an empty turn. Reserve reasoning headroom so
    // the client's output budget survives, capped at the model output ceiling.
    const headroom = effort ? REASONING_HEADROOM[effort] : 0;
    out.max_output_tokens = Math.min(RESPONSES_MAX_OUTPUT_CAP, body.max_tokens + headroom);
  }

  // Reasoning models reject sampling params — only forward temperature /
  // top_p when reasoning is OFF. (With reasoning on, dropping them is
  // what keeps the request acceptable at all.)
  if (!effort) {
    if (typeof body.temperature === 'number') out.temperature = body.temperature;
    if (typeof body.top_p === 'number') out.top_p = body.top_p;
  }

  // The Responses API requires a name, which Anthropic's format does not have.
  // Strict only where the format says so, which is a client that asked for it in
  // the Responses API's own words. Anthropic's format does not say, and is not
  // strict for the reason given at the tools above: its schemas may have
  // optional properties, which strict refuses.
  if (format?.type === 'json_schema') {
    out.text = { format: { type: 'json_schema', name: 'response', strict: format.strict === true, schema: format.schema } };
  }

  if (body.stream === true) out.stream = true;

  return out;
}

// ─────────────────────────────────────────────────────────────────────
// Response translation: Responses → Anthropic (non-streaming)
// ─────────────────────────────────────────────────────────────────────

/** Extract displayable reasoning text: summary_text first, else reasoning_text. */
function reasoningItemText(item: ResponsesReasoningItem): string {
  const parts: string[] = [];
  if (Array.isArray(item.summary)) {
    for (const s of item.summary) {
      if (s && typeof s === 'object' && s.type === 'summary_text' && typeof s.text === 'string') {
        parts.push(s.text);
      }
    }
  }
  if (parts.length === 0 && Array.isArray(item.content)) {
    for (const c of item.content) {
      if (c && typeof c === 'object' && c.type === 'reasoning_text' && typeof c.text === 'string') {
        parts.push(c.text);
      }
    }
  }
  return parts.join('\n').trim();
}

/**
 * Derive an Anthropic stop_reason from the Responses status. A tool call
 * anywhere in the output wins → 'tool_use' (Anthropic's rule). Otherwise
 * an `incomplete` status maps to 'max_tokens' (the common truncation
 * case), except a content-filter incompletion, which has no length
 * analog and degrades to 'end_turn'. Everything else is 'end_turn'.
 */
function deriveStopReason(resp: ResponsesResponse, sawToolCall: boolean): AnthropicStopReason {
  if (sawToolCall) return 'tool_use';
  if (resp.status === 'incomplete') {
    return resp.incomplete_details?.reason === 'content_filter' ? 'end_turn' : 'max_tokens';
  }
  return 'end_turn';
}

/**
 * Translate a non-streaming Responses reply into an Anthropic Messages
 * response. `requestModel` is echoed back as `model` so the client sees
 * the model it asked for, not the upstream alias. Output items are walked
 * in order:
 *   - message      → its `output_text` parts become text blocks; a
 *                    `refusal` part surfaces as a text block so the client
 *                    sees why the turn produced no content.
 *   - function_call → a tool_use block, id = `call_id` (Anthropic threads
 *                    the tool_result back on this id), input = parsed
 *                    `arguments` (bad JSON → `{}`).
 *   - reasoning     → a thinking block IF it carries summary/reasoning
 *                    text; an empty reasoning item is dropped.
 * Other item types (web_search_call, code_interpreter_call, …) are
 * dropped. If nothing produced content but `output_text` is present, it
 * is used as a single text block fallback.
 */
export function responsesToAnthropicResponse(
  resp: ResponsesResponse,
  requestModel: string,
): AnthropicResponseWithThinking {
  const content: ResponsesAnthropicContentBlock[] = [];
  let sawToolCall = false;

  for (const item of Array.isArray(resp.output) ? resp.output : []) {
    if (!item || typeof item !== 'object') continue;
    const type = (item as { type?: unknown }).type;

    if (type === 'message') {
      const msg = item as ResponsesMessageItem;
      for (const part of Array.isArray(msg.content) ? msg.content : []) {
        if (!part || typeof part !== 'object') continue;
        const pt = (part as { type?: unknown }).type;
        if (pt === 'output_text') {
          const text = (part as ResponsesOutputText).text;
          if (typeof text === 'string' && text.length > 0) content.push({ type: 'text', text });
        } else if (pt === 'refusal') {
          const refusal = (part as ResponsesRefusal).refusal;
          if (typeof refusal === 'string' && refusal.length > 0) {
            content.push({ type: 'text', text: refusal });
          }
        }
      }
    } else if (type === 'function_call') {
      const fc = item as ResponsesResponseFunctionCall;
      sawToolCall = true;
      const id =
        typeof fc.call_id === 'string' && fc.call_id.length > 0
          ? fc.call_id
          : typeof fc.id === 'string' && fc.id.length > 0
            ? fc.id
            : 'toolu_responses_translate';
      content.push({
        type: 'tool_use',
        id,
        name: typeof fc.name === 'string' ? fc.name : '',
        input: safeParseArguments(fc.arguments),
      });
    } else if (type === 'reasoning') {
      const text = reasoningItemText(item as ResponsesReasoningItem);
      if (text.length > 0) content.push({ type: 'thinking', thinking: text });
    }
    // Other item types are dropped.
  }

  if (content.length === 0 && typeof resp.output_text === 'string' && resp.output_text.length > 0) {
    content.push({ type: 'text', text: resp.output_text });
  }

  return {
    id: anthropicMessageId(resp.id),
    type: 'message',
    role: 'assistant',
    model: requestModel,
    content,
    stop_reason: deriveStopReason(resp, sawToolCall),
    stop_sequence: null,
    usage: anthropicUsageFromResponses(resp.usage),
  };
}

// ─────────────────────────────────────────────────────────────────────
// Streaming translation: Responses SSE → Anthropic SSE
// ─────────────────────────────────────────────────────────────────────
//
// The Responses stream is a TYPED event stream: every SSE record is an
// `event: <type>` / `data: <json>` pair whose JSON carries a matching
// `type` discriminator — unlike chat completions' homogeneous delta
// chunks. Event names + field shapes CONFIRMED against the OpenAI SDK
// type sources (openai-python `types/responses/*`):
//
//   response.created / response.in_progress    → prime message_start (response.id/model)
//   response.output_item.added   (message)     → nothing yet; text arrives via deltas
//   response.output_item.added   (function_call)→ content_block_start {tool_use}      (item.call_id, item.name)
//   response.output_item.added   (reasoning)   → content_block_start {thinking}
//   response.output_text.delta                 → content_block_delta {text_delta}      (fragment field: `delta`)
//   response.function_call_arguments.delta     → content_block_delta {input_json_delta}(fragment field: `delta`)
//   response.function_call_arguments.done      → the same, for whatever the deltas did not carry
//   response.reasoning_summary_text.delta      → content_block_delta {thinking_delta}  (fragment field: `delta`)
//   response.reasoning_text.delta              → content_block_delta {thinking_delta}  (fragment field: `delta`)
//   response.output_item.done                  → content_block_stop
//   response.completed / .incomplete / .failed → message_delta (stop_reason + usage) + message_stop
//   error                                      → clean terminal (message_delta + message_stop)
//
// Notes that differ from a first guess: the item-index field is
// `output_index` (NOT `item_index`); the arg/text/reasoning fragment
// rides a field literally named `delta`; the reasoning-summary delta also
// carries `summary_index`, function-call-args deltas carry NO
// content_index; and the stream error event's `type` is the bare string
// `"error"` (not `response.error`). Anthropic thinking deltas use
// `{type:'thinking_delta', thinking}` — the exact shape dario's own
// analytics parser reads (proxy.ts). Responses emits items strictly in
// order, so the one-open-block discipline is naturally satisfied; the
// translator still tracks output_index → block index and closes the
// previous block whenever a new one opens.

/**
 * Anthropic SSE event objects this translator emits. A superset of
 * The Anthropic stream-event shape: content blocks and deltas
 * also admit `thinking` / `thinking_delta` (the Responses API can stream
 * reasoning, which chat completions cannot).
 */
export type ResponsesAnthropicStreamEvent =
  | { type: 'message_start'; message: AnthropicResponseWithThinking }
  | {
      type: 'content_block_start';
      index: number;
      content_block:
        | { type: 'text'; text: string }
        | { type: 'thinking'; thinking: string }
        | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
        | { type: 'server_tool_use'; id: string; name: 'web_search'; input: Record<string, unknown> }
        | { type: 'web_search_tool_result'; tool_use_id: string; content: AnthropicWebSearchResult[] };
    }
  | {
      type: 'content_block_delta';
      index: number;
      delta:
        | { type: 'text_delta'; text: string }
        | { type: 'thinking_delta'; thinking: string }
        | { type: 'input_json_delta'; partial_json: string }
        | { type: 'citations_delta'; citation: AnthropicWebSearchCitation };
    }
  | { type: 'content_block_stop'; index: number }
  | {
      type: 'message_delta';
      delta: { stop_reason: AnthropicStopReason; stop_sequence: null };
      usage: {
        output_tokens: number;
        input_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
    }
  | { type: 'message_stop' };

/** One searched page, as Anthropic's `web_search_tool_result` lists them. */
export interface AnthropicWebSearchResult {
  type: 'web_search_result';
  url: string;
  title: string;
  encrypted_content: string;
  page_age: string | null;
}

/** A citation on a text block, as Anthropic's `citations_delta` carries it. */
export interface AnthropicWebSearchCitation {
  type: 'web_search_result_location';
  url: string;
  title: string;
  cited_text: string;
  encrypted_index: string;
}

/**
 * One parsed Responses SSE event — a typed superset of the fields this
 * translator consumes. Every event carries a `type`; the rest are present
 * only on the events that use them.
 */
export interface ResponsesStreamEvent {
  type: string;
  sequence_number?: number;
  /** created | in_progress | completed | incomplete | failed carry a full response. */
  response?: ResponsesResponse;
  /** output_item.added | output_item.done carry the item. */
  item?: ResponsesOutputItem;
  /** Index of the item within `response.output` — the field is `output_index`. */
  output_index?: number;
  item_id?: string;
  content_index?: number;
  summary_index?: number;
  /** Text / argument / reasoning fragment on `*.delta` events. */
  delta?: string;
  /** `function_call_arguments.done`: a call's whole arguments. */
  arguments?: string;
  /** `output_text.annotation.added`: a url_citation over the item's text. */
  annotation?: { type?: string; url?: string; title?: string; start_index?: number; end_index?: number };
  /** error event fields. */
  code?: string | null;
  message?: string;
  param?: string | null;
  [key: string]: unknown;
}

/**
 * A call's arguments once a final event has been read: the final value when it extends what the
 * deltas carried, so a call that got none, or only part, ends whole. Anything else stays as it is,
 * since what was streamed cannot be taken back.
 */
export function completedArguments(have: string, final: unknown): string {
  return typeof final === 'string' && final.length > have.length && final.startsWith(have) ? final : have;
}

/** One function call in a stream: what has arrived for it, how much has gone out, and whether it is finished. */
interface ToolCallState {
  item: ResponsesOutputItem | undefined;
  args: string;
  sent: number;
  done: boolean;
}

export interface ResponsesStreamTranslatorOptions {
  /** Model echoed in message_start. Defaults to the created event's `response.model`. */
  requestModel?: string;
}

export interface ResponsesStreamTranslator {
  /** Feed one parsed Responses event; returns the Anthropic events it produced. */
  push(event: ResponsesStreamEvent): ResponsesAnthropicStreamEvent[];
  /** Signal end-of-stream; returns the closing events. Idempotent. */
  end(): ResponsesAnthropicStreamEvent[];
}

const strOr = (v: unknown): string => (typeof v === 'string' ? v : '');
const numOr = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

/**
 * Build a streaming translator from parsed OpenAI Responses events to
 * Anthropic SSE event objects. Same interface + discipline as
 * `openAIStreamToAnthropicSSE`: `push(event)` / `end()`, exactly one
 * content block open at a time, strictly increasing indices, event name
 * === data.type. Callers parse the upstream SSE themselves
 * (`parseResponsesSSEEvent` / `createResponsesSSEParser`), push each
 * event, and serialize the returned events (`formatResponsesAnthropicSSE`
 * produces the wire framing).
 *
 *   - message_start fires once, on the first event, with an empty-content
 *     envelope and usage 0/0 (usage is known only at response.completed).
 *   - A `function_call` item opens a tool_use block on
 *     output_item.added; a `reasoning` item opens a thinking block there
 *     (eager, so block order matches upstream item order even before the
 *     first summary fragment — a reasoning item that streams no text thus
 *     yields an empty thinking block bracketed by start/stop, which
 *     Anthropic clients tolerate). A `message` item opens its text block
 *     lazily on the first output_text.delta.
 *   - output_item.done closes that item's block; response.completed (or
 *     .incomplete / .failed, or a stream `error`) closes any open block
 *     and emits message_delta (stop_reason + usage) + message_stop, then
 *     marks the stream ended.
 *   - `end()` repeats the closing sequence only if no terminal event was
 *     seen (a cut-off stream), and is otherwise idempotent — so callers
 *     can always call it safely.
 *
 * stop_reason: a tool call anywhere → 'tool_use'; else an `incomplete`
 * status → 'max_tokens' (content-filter incompletion → 'end_turn'); else
 * 'end_turn' (via the shared deriveStopReason).
 */
export function responsesStreamToAnthropicSSE(
  options: ResponsesStreamTranslatorOptions = {},
): ResponsesStreamTranslator {
  let started = false;
  let ended = false;
  let model = options.requestModel;
  let messageId = 'msg_responses_translate';
  let nextIndex = 0;
  let open: { kind: 'text' | 'thinking' | 'tool' | 'search'; index: number; outputIndex: number } | null = null;
  /** Responses `output_index` → the Anthropic block it maps to. */
  const blockByOutputIndex = new Map<number, { kind: 'text' | 'thinking' | 'tool' | 'search'; index: number }>();
  let sawToolCall = false;
  let syntheticToolSeq = 0;
  /** Text streamed per message item, so a url_citation's indices can be turned into cited_text. */
  const textByOutputIndex = new Map<number, string>();
  /** server_tool_use ids per web_search_call output index, for the result block. */
  const searchIdByOutputIndex = new Map<number, string>();
  /**
   * Function calls by output index. A call's arguments may arrive as deltas or only on its final
   * events, and a turn with several calls can open them all before any has arguments. An Anthropic
   * stream cannot follow that: blocks run one at a time and a delta after content_block_stop is
   * lost. So one call keeps the open block until its output_item.done, and any that open meanwhile
   * wait in waitingTools with whatever they gather.
   */
  const toolCalls = new Map<number, ToolCallState>();
  const waitingTools: number[] = [];

  function ensureStarted(
    event: ResponsesStreamEvent | null,
    events: ResponsesAnthropicStreamEvent[],
  ): void {
    if (started) return;
    started = true;
    messageId = anthropicMessageId(event?.response?.id);
    const resolvedModel = model ?? (strOr(event?.response?.model) || 'unknown');
    model = resolvedModel;
    events.push({
      type: 'message_start',
      message: {
        id: messageId,
        type: 'message',
        role: 'assistant',
        model: resolvedModel,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    });
  }

  function closeOpenBlock(events: ResponsesAnthropicStreamEvent[]): void {
    if (open) {
      events.push({ type: 'content_block_stop', index: open.index });
      open = null;
    }
  }

  function openToolBlock(
    item: ResponsesOutputItem | undefined,
    outputIndex: number,
    events: ResponsesAnthropicStreamEvent[],
  ): number {
    const index = nextIndex++;
    open = { kind: 'tool', index, outputIndex };
    blockByOutputIndex.set(outputIndex, { kind: 'tool', index });
    sawToolCall = true;
    const fc = (item ?? {}) as { call_id?: unknown; id?: unknown; name?: unknown };
    const id = strOr(fc.call_id) || strOr(fc.id) || `toolu_responses_${syntheticToolSeq++}`;
    events.push({
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id, name: strOr(fc.name), input: {} },
    });
    return index;
  }

  function toolCall(outputIndex: number, item?: ResponsesOutputItem): ToolCallState {
    let call = toolCalls.get(outputIndex);
    if (!call) {
      call = { item, args: '', sent: 0, done: false };
      toolCalls.set(outputIndex, call);
    } else if (!call.item) {
      call.item = item;
    }
    return call;
  }

  /** True while the open block is a call still owed its arguments. */
  function toolInFlight(): boolean {
    return open?.kind === 'tool' && toolCalls.get(open.outputIndex)?.done === false;
  }

  /** Send what this call has gathered and not sent yet, if its block is the open one. */
  function sendToolArgs(outputIndex: number, call: ToolCallState, events: ResponsesAnthropicStreamEvent[]): void {
    if (open?.kind !== 'tool' || open.outputIndex !== outputIndex || call.args.length === call.sent) return;
    events.push({
      type: 'content_block_delta',
      index: open.index,
      delta: { type: 'input_json_delta', partial_json: call.args.slice(call.sent) },
    });
    call.sent = call.args.length;
  }

  /** Open this call's block, or queue it behind the call holding the open one. Once placed, this only sends. */
  function placeToolCall(outputIndex: number, call: ToolCallState, events: ResponsesAnthropicStreamEvent[]): void {
    if (blockByOutputIndex.has(outputIndex) || waitingTools.includes(outputIndex)) {
      sendToolArgs(outputIndex, call, events);
      return;
    }
    if (toolInFlight()) {
      waitingTools.push(outputIndex);
      return;
    }
    closeOpenBlock(events);
    openToolBlock(call.item, outputIndex, events);
    sendToolArgs(outputIndex, call, events);
  }

  /** Give the open block to the waiting calls in turn, stopping at one still owed its arguments. */
  function drainToolCalls(events: ResponsesAnthropicStreamEvent[]): void {
    while (waitingTools.length > 0 && !toolInFlight()) {
      const outputIndex = waitingTools.shift() as number;
      const call = toolCall(outputIndex);
      closeOpenBlock(events);
      openToolBlock(call.item, outputIndex, events);
      sendToolArgs(outputIndex, call, events);
      if (call.done) closeOpenBlock(events);
    }
  }

  /** Nothing more is coming for the calls so far: each goes out with what it has, and the open block closes. */
  function settleToolCalls(events: ResponsesAnthropicStreamEvent[]): void {
    for (const call of toolCalls.values()) call.done = true;
    drainToolCalls(events);
    closeOpenBlock(events);
  }

  /**
   * A hosted web-search step: a `server_tool_use` block opened at
   * output_item.added, its input (query or url) written at output_item.done
   * when the backend reveals the action, then a `web_search_tool_result`
   * block listing the pages the step touched — the searched sources when the
   * request asked for them, the opened page otherwise.
   */
  function openSearchBlock(item: ResponsesOutputItem | undefined, outputIndex: number, events: ResponsesAnthropicStreamEvent[]): number {
    const index = nextIndex++;
    open = { kind: 'search', index, outputIndex };
    blockByOutputIndex.set(outputIndex, { kind: 'search', index });
    const id = strOr((item as { id?: unknown } | undefined)?.id) || `srvtoolu_responses_${syntheticToolSeq++}`;
    searchIdByOutputIndex.set(outputIndex, id);
    events.push({ type: 'content_block_start', index, content_block: { type: 'server_tool_use', id, name: 'web_search', input: {} } });
    return index;
  }

  function finishSearchBlock(item: ResponsesOutputItem | undefined, outputIndex: number, events: ResponsesAnthropicStreamEvent[]): void {
    const ws = (item ?? {}) as ResponsesWebSearchCallItem;
    const action = ws.action ?? {};
    const input: Record<string, unknown> = action.type === 'search' || action.query
      ? { query: strOr(action.query) || (Array.isArray(action.queries) ? strOr(action.queries[0]) : '') }
      : action.url ? { url: strOr(action.url), ...(action.pattern ? { pattern: strOr(action.pattern) } : {}) } : {};
    const blk = blockByOutputIndex.get(outputIndex);
    if (blk && blk.kind === 'search') {
      events.push({ type: 'content_block_delta', index: blk.index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
    }
    closeOpenBlock(events);
    const results: AnthropicWebSearchResult[] = [];
    const seen = new Set<string>();
    const urls = Array.isArray(action.sources) ? action.sources.map((s) => strOr(s?.url)).filter(Boolean) : action.url ? [strOr(action.url)] : [];
    for (const url of urls) {
      if (seen.has(url)) continue;
      seen.add(url);
      results.push({ type: 'web_search_result', url, title: '', encrypted_content: '', page_age: null });
    }
    const index = nextIndex++;
    events.push({ type: 'content_block_start', index, content_block: { type: 'web_search_tool_result', tool_use_id: searchIdByOutputIndex.get(outputIndex) ?? '', content: results } });
    events.push({ type: 'content_block_stop', index });
  }

  function openThinkingBlock(outputIndex: number, events: ResponsesAnthropicStreamEvent[]): number {
    const index = nextIndex++;
    open = { kind: 'thinking', index, outputIndex };
    blockByOutputIndex.set(outputIndex, { kind: 'thinking', index });
    events.push({
      type: 'content_block_start',
      index,
      content_block: { type: 'thinking', thinking: '' },
    });
    return index;
  }

  /** Reuse or lazily open the text block for `outputIndex`. */
  function ensureTextBlock(outputIndex: number, events: ResponsesAnthropicStreamEvent[]): number {
    if (open && open.kind === 'text' && open.outputIndex === outputIndex) return open.index;
    closeOpenBlock(events);
    const index = nextIndex++;
    open = { kind: 'text', index, outputIndex };
    blockByOutputIndex.set(outputIndex, { kind: 'text', index });
    events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
    return index;
  }

  /**
   * Resolve the block a reasoning delta targets. Normally it is the
   * currently-open block (opened at output_item.added); the map lookup and
   * defensive open cover an upstream that emitted a delta without a
   * preceding item (never observed, but keeps the stream well-formed).
   */
  function resolveThinkingBlock(outputIndex: number, events: ResponsesAnthropicStreamEvent[]): number {
    if (open && open.kind === 'thinking' && open.outputIndex === outputIndex) return open.index;
    const existing = blockByOutputIndex.get(outputIndex);
    if (existing && existing.kind === 'thinking') return existing.index;
    return openThinkingBlock(outputIndex, events);
  }

  function finalize(
    resp: ResponsesResponse | undefined,
    events: ResponsesAnthropicStreamEvent[],
  ): void {
    settleToolCalls(events);
    const r = resp ?? {};
    const usageOut: {
      output_tokens: number;
      input_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    } = {
      output_tokens: numOr(r.usage?.output_tokens, 0),
    };
    if (typeof r.usage?.input_tokens === 'number') {
      // Same netting as the non-streaming body (anthropicUsageFromResponses):
      // the cached prefix is reported beside input_tokens, not inside it.
      const u = anthropicUsageFromResponses(r.usage);
      usageOut.input_tokens = u.input_tokens;
      if (u.cache_read_input_tokens !== undefined) usageOut.cache_read_input_tokens = u.cache_read_input_tokens;
      if (u.cache_creation_input_tokens !== undefined) usageOut.cache_creation_input_tokens = u.cache_creation_input_tokens;
    }
    events.push({
      type: 'message_delta',
      delta: { stop_reason: deriveStopReason(r, sawToolCall), stop_sequence: null },
      usage: usageOut,
    });
    events.push({ type: 'message_stop' });
    ended = true;
  }

  return {
    push(event: ResponsesStreamEvent): ResponsesAnthropicStreamEvent[] {
      const events: ResponsesAnthropicStreamEvent[] = [];
      if (ended || !event || typeof event !== 'object' || typeof event.type !== 'string') {
        return events;
      }
      const type = event.type;

      if (
        type === 'response.completed' ||
        type === 'response.incomplete' ||
        type === 'response.failed'
      ) {
        ensureStarted(event, events);
        finalize(event.response, events);
        return events;
      }
      if (type === 'error') {
        // Upstream stream error — terminate cleanly so the client sees a
        // well-formed end, not a hang. HTTP-level errors are surfaced by
        // the transport layer, not this pure translator.
        ensureStarted(event, events);
        finalize(undefined, events);
        return events;
      }

      ensureStarted(event, events);

      switch (type) {
        case 'response.created':
        case 'response.in_progress':
          break; // message_start already emitted by ensureStarted
        case 'response.output_item.added': {
          const outputIndex = numOr(event.output_index, 0);
          const itemType =
            event.item && typeof event.item === 'object'
              ? (event.item as { type?: unknown }).type
              : undefined;
          if (itemType === 'function_call') {
            placeToolCall(outputIndex, toolCall(outputIndex, event.item), events);
            break;
          }
          settleToolCalls(events); // a new item boundary closes the previous block
          if (itemType === 'reasoning') openThinkingBlock(outputIndex, events);
          else if (itemType === 'web_search_call') openSearchBlock(event.item, outputIndex, events);
          // message → nothing; the text block opens on the first delta.
          break;
        }
        case 'response.output_text.delta': {
          if (typeof event.delta === 'string' && event.delta.length > 0) {
            const oi = numOr(event.output_index, 0);
            const index = ensureTextBlock(oi, events);
            textByOutputIndex.set(oi, (textByOutputIndex.get(oi) ?? '') + event.delta);
            events.push({
              type: 'content_block_delta',
              index,
              delta: { type: 'text_delta', text: event.delta },
            });
          }
          break;
        }
        case 'response.output_text.annotation.added': {
          // A url_citation over the message text → a citation on the text
          // block, with the cited span cut from what has streamed so far.
          const a = event.annotation;
          if (a && a.type === 'url_citation' && typeof a.url === 'string') {
            const oi = numOr(event.output_index, 0);
            const index = ensureTextBlock(oi, events);
            const text = textByOutputIndex.get(oi) ?? '';
            const from = numOr(a.start_index, 0);
            const to = numOr(a.end_index, from);
            events.push({
              type: 'content_block_delta',
              index,
              delta: { type: 'citations_delta', citation: { type: 'web_search_result_location', url: a.url, title: strOr(a.title), cited_text: text.slice(Math.max(0, from), Math.max(from, to)), encrypted_index: '' } },
            });
          }
          break;
        }
        case 'response.function_call_arguments.delta': {
          if (typeof event.delta === 'string' && event.delta.length > 0) {
            const outputIndex = numOr(event.output_index, 0);
            const call = toolCall(outputIndex);
            call.args += event.delta;
            placeToolCall(outputIndex, call, events);
          }
          break;
        }
        case 'response.function_call_arguments.done': {
          const outputIndex = numOr(event.output_index, 0);
          const call = toolCall(outputIndex);
          call.args = completedArguments(call.args, event.arguments);
          placeToolCall(outputIndex, call, events);
          break;
        }
        case 'response.reasoning_summary_text.delta':
        case 'response.reasoning_text.delta': {
          if (typeof event.delta === 'string' && event.delta.length > 0) {
            const index = resolveThinkingBlock(numOr(event.output_index, 0), events);
            events.push({
              type: 'content_block_delta',
              index,
              delta: { type: 'thinking_delta', thinking: event.delta },
            });
          }
          break;
        }
        case 'response.output_item.done': {
          const outputIndex = numOr(event.output_index, 0);
          const itemType = event.item && typeof event.item === 'object' ? (event.item as { type?: unknown }).type : undefined;
          if (itemType === 'web_search_call') { finishSearchBlock(event.item, outputIndex, events); break; }
          if (itemType === 'function_call') {
            const call = toolCall(outputIndex, event.item);
            call.args = completedArguments(call.args, (event.item as { arguments?: unknown }).arguments);
            placeToolCall(outputIndex, call, events);
            call.done = true;
            if (open && open.outputIndex === outputIndex) closeOpenBlock(events);
            drainToolCalls(events);
            break;
          }
          if (open && open.outputIndex === outputIndex) closeOpenBlock(events);
          break;
        }
        default:
          // content_part.added/done, output_text.done,
          // reasoning_summary_part.*, refusal.* and the like are no-ops: the deltas already carried the content
          // and the *.done markers are redundant with output_item.done /
          // response.completed.
          break;
      }
      return events;
    },

    end(): ResponsesAnthropicStreamEvent[] {
      if (ended) return [];
      const events: ResponsesAnthropicStreamEvent[] = [];
      ensureStarted(null, events);
      finalize(undefined, events);
      return events;
    },
  };
}

/**
 * Serialize one emitted Anthropic stream event into SSE wire framing:
 * `event: <type>\ndata: <json>\n\n` — the same `event:`/`data:` pairing
 * dario's streaming path produces. Structural twin of
 * Anthropic SSE formatting, widened to this module's
 * thinking-aware event union.
 */
export function formatResponsesAnthropicSSE(event: ResponsesAnthropicStreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Parse one Responses SSE record's `event:` and `data:` lines into an
 * event object. Unlike chat completions (data-only), Responses SSE pairs
 * an `event: <type>` line with a `data: <json>` line; the JSON already
 * carries a matching `type`, so `dataLine` alone is usually enough — the
 * `eventLine` is used only to backfill `type` if the JSON somehow omits
 * it. Returns null for keep-alive/comment lines, `data: [DONE]`, and
 * unparseable payloads. Callers that own real SSE framing (multi-line
 * buffering, CRLF, cross-chunk boundaries) should use
 * `createResponsesSSEParser` instead.
 */
export function parseResponsesSSEEvent(
  eventLine: string | undefined,
  dataLine: string,
): ResponsesStreamEvent | null {
  if (typeof dataLine !== 'string') return null;
  const dtrim = dataLine.endsWith('\r') ? dataLine.slice(0, -1) : dataLine;
  if (!dtrim.startsWith('data:')) return null;
  const payload = dtrim.slice(5).trim();
  if (payload === '' || payload === '[DONE]') return null;
  let obj: unknown;
  try {
    obj = JSON.parse(payload);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const ev = obj as ResponsesStreamEvent;
  if (typeof ev.type !== 'string' && typeof eventLine === 'string') {
    const etrim = eventLine.endsWith('\r') ? eventLine.slice(0, -1) : eventLine;
    if (etrim.startsWith('event:')) ev.type = etrim.slice(6).trim();
  }
  return typeof ev.type === 'string' ? ev : null;
}

/**
 * Buffered Responses SSE parser: feed raw stream chunks (which do NOT
 * align to event boundaries), get back the complete events decoded so
 * far. Records are separated by a blank line (`\n\n` or `\r\n\r\n`);
 * multiple `data:` lines in one record join with `\n` per the SSE spec.
 * Call `flush()` at end-of-stream to parse any trailing record that was
 * not blank-line terminated. Pure and offline-testable.
 */
/**
 * Fold the Anthropic stream this module produces back into ONE Message.
 *
 * Needed because the ChatGPT Codex backend's terminal `response.completed`
 * carries `output: []` — the content only ever exists in the delta events, so
 * `responsesToAnthropicResponse(terminal)` yields an empty message. (The
 * standard Responses API does populate `output`, which is why this was not
 * obvious.) The chat path has always avoided the trap by accumulating from
 * deltas; this is the same discipline for the Anthropic shape, and it means
 * the streaming and non-streaming bodies are assembled from ONE translation
 * rather than two that can disagree. dario#1143.
 */
export function createAnthropicMessageAssembler(): {
  push(events: readonly ResponsesAnthropicStreamEvent[]): void;
  message(fallbackModel: string): AnthropicResponseWithThinking;
} {
  let msg: AnthropicResponseWithThinking | null = null;
  const blocks: Array<Record<string, unknown>> = [];
  const partialJson = new Map<number, string>();

  return {
    push(events) {
      for (const e of events) {
        if (e.type === 'message_start') {
          msg = { ...e.message, content: [] } as AnthropicResponseWithThinking;
        } else if (e.type === 'content_block_start') {
          blocks[e.index] = { ...(e.content_block as Record<string, unknown>) };
          if (e.content_block.type === 'tool_use' || e.content_block.type === 'server_tool_use') partialJson.set(e.index, '');
        } else if (e.type === 'content_block_delta') {
          const b = blocks[e.index] ?? (blocks[e.index] = {});
          const d = e.delta;
          if (d.type === 'text_delta') b.text = String(b.text ?? '') + d.text;
          else if (d.type === 'thinking_delta') b.thinking = String(b.thinking ?? '') + d.thinking;
          else if (d.type === 'input_json_delta') partialJson.set(e.index, (partialJson.get(e.index) ?? '') + d.partial_json);
          else if (d.type === 'citations_delta') (b.citations = (Array.isArray(b.citations) ? b.citations : []) as unknown[]).push(d.citation);
        } else if (e.type === 'message_delta') {
          if (msg) {
            msg.stop_reason = e.delta.stop_reason;
            const u = msg.usage ?? { input_tokens: 0, output_tokens: 0 };
            msg.usage = {
              ...u,
              output_tokens: e.usage.output_tokens,
              input_tokens: e.usage.input_tokens ?? u.input_tokens,
            };
            if (e.usage.cache_read_input_tokens !== undefined) msg.usage.cache_read_input_tokens = e.usage.cache_read_input_tokens;
            if (e.usage.cache_creation_input_tokens !== undefined) msg.usage.cache_creation_input_tokens = e.usage.cache_creation_input_tokens;
          }
        }
      }
    },
    message(fallbackModel) {
      for (const [i, raw] of partialJson) {
        const b = blocks[i];
        if (!b || (b.type !== 'tool_use' && b.type !== 'server_tool_use')) continue;
        b.input = safeParseArguments(raw);
      }
      const content = blocks.filter(Boolean) as unknown as AnthropicResponseWithThinking['content'];
      if (!msg) {
        return {
          id: 'msg_dario', type: 'message', role: 'assistant', model: fallbackModel,
          content, stop_reason: 'end_turn', stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        } as AnthropicResponseWithThinking;
      }
      return { ...msg, content };
    },
  };
}

export function createResponsesSSEParser(): {
  push(chunk: string): ResponsesStreamEvent[];
  flush(): ResponsesStreamEvent[];
} {
  let buffer = '';
  const boundary = /\r?\n\r?\n/;

  function parseRecord(record: string): ResponsesStreamEvent | null {
    let eventLine: string | undefined;
    const dataParts: string[] = [];
    for (const raw of record.split('\n')) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (line.startsWith('event:')) eventLine = line;
      else if (line.startsWith('data:')) dataParts.push(line.slice(5).replace(/^ /, ''));
    }
    if (dataParts.length === 0) return null;
    return parseResponsesSSEEvent(eventLine, `data: ${dataParts.join('\n')}`);
  }

  return {
    push(chunk: string): ResponsesStreamEvent[] {
      const events: ResponsesStreamEvent[] = [];
      if (typeof chunk !== 'string' || chunk.length === 0) return events;
      buffer += chunk;
      let m: RegExpExecArray | null;
      while ((m = boundary.exec(buffer)) !== null) {
        const record = buffer.slice(0, m.index);
        buffer = buffer.slice(m.index + m[0].length);
        const ev = parseRecord(record);
        if (ev) events.push(ev);
      }
      return events;
    },
    flush(): ResponsesStreamEvent[] {
      const events: ResponsesStreamEvent[] = [];
      const rest = buffer.trim();
      buffer = '';
      if (rest.length > 0) {
        const ev = parseRecord(rest);
        if (ev) events.push(ev);
      }
      return events;
    },
  };
}
