/**
 * The OpenAI API backend as the last stop for a GPT request (DARIO_CODEX_API_FALLBACK).
 *
 * A request for a model the ChatGPT seats list is served from those seats. When
 * every seat refuses it (a 429 or 5xx, or all of them cooling) and the request
 * has no Claude target to fall back to, it would get the seats' 429. With this
 * set, it goes instead to the OpenAI API backend configured with `dario backend
 * add` (`backends/openai.json`), under the same model name, through the same
 * Messages/chat-completions to Responses translation the seats use.
 *
 * The API bills per token, so the setting is a cap: DARIO_CODEX_API_FALLBACK is
 * the most requests a UTC day may send this way. Unset, 0 or not a whole number
 * turns it off. The count is kept in memory and starts again at 0 when dario
 * restarts, so the cap bounds each run of the process, not the backend's spend;
 * the account's own spending limit is the hard stop.
 */
import type { BackendCredentials } from './openai-backend.js';
import type { CodexAccountCredentials } from './codex-accounts.js';

/** The name the stand-in seat goes by in logs, analytics and the x-dario-api-fallback header. */
export const CODEX_API_FALLBACK_ALIAS = 'openai-api';

export function codexApiFallbackCap(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env.DARIO_CODEX_API_FALLBACK ?? '').trim();
  if (!/^[0-9]{1,7}$/.test(raw)) return 0;
  return Number(raw);
}

/**
 * The stand-in seat for the configured backend, or null when the fallback is
 * off or no backend can serve it. A MiniMax backend is not OpenAI's API and is
 * never used: it lists none of the ChatGPT models.
 */
export function codexApiFallbackSeat(
  backend: BackendCredentials | null,
  env: NodeJS.ProcessEnv = process.env,
): CodexAccountCredentials | null {
  if (!backend || codexApiFallbackCap(env) === 0) return null;
  if (backend.provider !== 'openai' || /minimax/i.test(backend.name) || /minimax/i.test(backend.baseUrl)) return null;
  if (!backend.apiKey || !backend.baseUrl) return null;
  return {
    alias: CODEX_API_FALLBACK_ALIAS,
    accessToken: backend.apiKey,
    refreshToken: '',
    expiresAt: Number.MAX_SAFE_INTEGER,
    apiBase: backend.baseUrl,
  };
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
