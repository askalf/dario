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
/**
 * Whether a `/v1/responses` body may go to the API as written. The raw forwarder
 * sends only `stream: true` (it answers anything else with a local 400, which must
 * not take a slot), and a body naming server-side state (a `conversation`, or an
 * input item by reference) would hand the API account an id it does not own.
 * `store` and `previous_response_id` are judged where the stored-thread mark is set.
 */
export function responsesBodyFitsApiFallback(body: Record<string, unknown>): boolean {
  if (body.stream !== true || body.conversation != null) return false;
  const input = body.input;
  return !Array.isArray(input)
    || !input.some((item) => typeof item === 'object' && item !== null && (item as { type?: unknown }).type === 'item_reference');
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
