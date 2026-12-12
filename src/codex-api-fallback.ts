/**
 * The OpenAI API backend as the last stop for a GPT request (DARIO_CODEX_API_FALLBACK).
 *
 * A request for a model the ChatGPT seats list is served from those seats. When
 * every seat refuses it (a 429 or 5xx, or all of them cooling) and the request
 * cannot fall back to the Claude pool, it would get the seats' 429. With this
 * set, it goes instead to the backend saved under the name `openai` (`dario
 * backend add openai --key=...`), under the same model name, through the same
 * Messages/chat-completions to Responses translation the seats use. Only that
 * name is used: other backends (Groq, OpenRouter) are saved with the same
 * `provider`, and do not serve the Responses API the seats' models are sent to.
 *
 * The API bills per token, so the setting is a cap: DARIO_CODEX_API_FALLBACK is
 * the most requests a UTC day may send this way, a whole number up to 9999999.
 * Unset, 0 or anything else turns it off. The count is kept in memory and
 * starts again at 0 when dario restarts, so the cap bounds each run of the
 * process, not the backend's spend; the account's own spending limit is the
 * hard stop.
 */
import type { BackendCredentials } from './openai-backend.js';
import type { CodexAccountCredentials } from './codex-accounts.js';
import { markApiKeySeat } from './codex-backend.js';

/** The name the stand-in seat goes by in logs, analytics and the x-dario-api-fallback header. */
export const CODEX_API_FALLBACK_ALIAS = 'openai-api';

/** The backend name the fallback uses, the one `dario backend add openai` saves. */
export const CODEX_API_FALLBACK_BACKEND = 'openai';

export function codexApiFallbackCap(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.DARIO_CODEX_API_FALLBACK ?? '').trim();
  if (!/^[0-9]{1,7}$/.test(raw)) return 0;
  return Number(raw);
}

/** The backend saved under the name `openai`, or null when there is none. */
export function codexApiFallbackBackend(all: readonly BackendCredentials[]): BackendCredentials | null {
  return all.find((b) => b.name === CODEX_API_FALLBACK_BACKEND && b.provider === 'openai' && !!b.apiKey && !!b.baseUrl) ?? null;
}

/**
 * The stand-in seat for that backend, or null when the fallback is off or
 * there is no such backend. Its API base is kept beside the object, not in a
 * field, so a stored seat record can never carry one.
 */
// What a /v1/responses body may hold to go to the API as written: everything in it
// carried inline. Anything else (an item or file by id, a stored prompt, a reasoning
// item whose encrypted content only the seat's account can read, a tool bound to a
// vector store or container) stays on the seats, named here or not.
const SELF_CONTAINED_TOOLS = new Set(['function', 'custom', 'local_shell', 'web_search', 'web_search_preview']);
const TEXT_PARTS = new Set(['input_text', 'output_text']);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isEmptyList = (v: unknown): boolean => v === undefined || (Array.isArray(v) && v.length === 0);

// A text part carries its text and nothing else: an annotation (a file citation,
// say) can name a resource of the seat's account, so a part with any is not inline.
function inlineTextPart(p: unknown): boolean {
  if (!isObject(p) || !TEXT_PARTS.has(p.type as string) || typeof p.text !== 'string') return false;
  return Object.keys(p).every((k) => k === 'type' || k === 'text' || ((k === 'annotations' || k === 'logprobs') && isEmptyList(p[k])));
}

function selfContainedItem(item: unknown): boolean {
  if (!isObject(item) || item.id !== undefined) return false;
  switch (item.type ?? 'message') {
    case 'message':
      return typeof item.role === 'string' && (typeof item.content === 'string'
        || (Array.isArray(item.content) && item.content.every(inlineTextPart)));
    case 'function_call':
    case 'custom_tool_call':
      return typeof item.call_id === 'string' && typeof item.name === 'string'
        && typeof (item.type === 'function_call' ? item.arguments : item.input) === 'string';
    case 'function_call_output':
    case 'custom_tool_call_output':
      return typeof item.call_id === 'string' && typeof item.output === 'string';
    default:
      return false;
  }
}

/**
 * Whether a `/v1/responses` body may go to the API as written: streamed (the raw
 * forwarder answers anything else with a local 400, which must not take a slot),
 * with no `conversation` or stored `prompt`, only tools that hold no account
 * resource, and input that is a string or a list of self-contained items.
 * `store` and `previous_response_id` are judged where the stored-thread mark is set.
 */
export function responsesBodyFitsApiFallback(body: Record<string, unknown>): boolean {
  if (body.stream !== true || body.conversation != null || body.prompt != null) return false;
  if (body.tools !== undefined && !(Array.isArray(body.tools) && body.tools.every((t) => isObject(t) && SELF_CONTAINED_TOOLS.has(t.type as string)))) return false;
  const input = body.input;
  return typeof input === 'string' || (Array.isArray(input) && input.every(selfContainedItem));
}

export function codexApiFallbackSeat(
  backend: BackendCredentials | null,
  env: NodeJS.ProcessEnv = process.env,
): CodexAccountCredentials | null {
  if (!backend || codexApiFallbackCap(env) === 0) return null;
  return markApiKeySeat({
    alias: CODEX_API_FALLBACK_ALIAS,
    accessToken: backend.apiKey,
    refreshToken: '',
    expiresAt: Number.MAX_SAFE_INTEGER,
  }, backend.baseUrl);
}

let day = '';
let used = 0;

function today(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Counts one request against today's cap; false when the cap is spent (nothing counted). */
export function takeCodexApiFallbackSlot(now: number = Date.now(), env: NodeJS.ProcessEnv = process.env): boolean {
  const d = today(now);
  if (d !== day) { day = d; used = 0; }
  if (used >= codexApiFallbackCap(env)) return false;
  used++;
  return true;
}

export function codexApiFallbackUsedToday(now: number = Date.now()): number {
  return today(now) === day ? used : 0;
}

/** Tests only. */
export function _resetCodexApiFallbackCount(): void {
  day = '';
  used = 0;
}
