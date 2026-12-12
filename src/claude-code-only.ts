/**
 * Claude Code clients only (dario#2039).
 *
 * With the guard on, the model endpoints refuse a request that does not carry
 * Claude Code's billing line (carriesCCBillingLine, cc-template.ts) with a 403,
 * before anything goes upstream. It is on for the whole proxy
 * (`--claude-code-only`, `DARIO_CLAUDE_CODE_ONLY=1`, `claudeCodeOnly` in
 * ~/.dario/config.json) or for one named key (`dario keys create <name>
 * --claude-code-only`, `dario keys claude-code-only <name> on|off`).
 *
 * It catches the accident that prompted it: a script or SDK started from a
 * shell that exports ANTHROPIC_BASE_URL and ANTHROPIC_API_KEY for Claude Code
 * reaches dario too, and spends the subscription. Such a client sends no
 * billing line. A client that copies one gets through: the line is request
 * text, so this is not access control. A credential only Claude Code holds
 * is: DARIO_API_KEY set on the proxy (without it, loopback serves a request
 * with no credential), and that value or a named key in Claude Code's own
 * settings.
 *
 * Three requests pass without the line (claudeCodeOnlyVerdict):
 *   - count_tokens, and Claude Code's quota probe (isClaudeCodeQuotaProbe), the
 *     one request a session sends without the line (checked against a live
 *     Claude Code 2.1.346: every other request it sent carried it). Each only
 *     for a claude-* model that every dispatch decision sends to Anthropic,
 *     with every fallback and any shadow comparison off, so neither can end up
 *     generating somewhere else; the probe goes up as the client wrote it,
 *     max_tokens 1 included (proxy.ts).
 *   - a request pinned to a seat with the admin token (seat-pin.ts), which is
 *     what `dario accounts check` sends: it carries a stronger credential than
 *     the billing line, and a pin goes to that one Claude seat or nowhere.
 */

import { carriesCCBillingLine } from './cc-template.js';

/** The `code` of the OpenAI-shaped error and the `x-dario-upstream-rejection` value. */
export const CLAUDE_CODE_ONLY_REFUSED = 'claude_code_only';

/** Where the guard came from, for the message: the whole proxy, or one named key. */
export type ClaudeCodeOnlySource = { kind: 'proxy' } | { kind: 'key'; name: string };

/** The only keys the quota probe's body may hold. */
const QUOTA_PROBE_KEYS = new Set(['model', 'max_tokens', 'messages', 'metadata']);

/**
 * Claude Code's quota probe: on every interactive start it sends
 * `{"model": <main model>, "max_tokens": 1, "messages": [{"role": "user",
 * "content": "quota"}], "metadata": {...}}`, with no system and no tools, so
 * no billing line. Refusing it costs Claude Code its quota reading and logs a
 * refusal on every start. Matched exactly, so the exemption buys a caller one
 * output token on a one-word prompt and nothing else: max_tokens 1, a string
 * model, a single user message whose content is the string "quota", and no
 * key beyond those four (system, tools, a second message, "quota!" or
 * max_tokens 2 are all refused).
 */
export function isClaudeCodeQuotaProbe(body: Record<string, unknown> | null | undefined): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  if (!Object.keys(body).every((k) => QUOTA_PROBE_KEYS.has(k))) return false;
  if (typeof body.model !== 'string' || body.max_tokens !== 1) return false;
  if (body.metadata !== undefined && (body.metadata === null || typeof body.metadata !== 'object' || Array.isArray(body.metadata))) return false;
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length !== 1) return false;
  const only = messages[0] as { role?: unknown; content?: unknown } | null;
  if (!only || typeof only !== 'object' || Object.keys(only).some((k) => k !== 'role' && k !== 'content')) return false;
  return only.role === 'user' && only.content === 'quota';
}

/** What passes the guard without the billing line. */
export type ClaudeCodeOnlyExemption = 'count_tokens' | 'quota_probe' | 'seat_pin';

/**
 * The guard's verdict on one request. `exempt` is served on the guard's
 * terms: a count_tokens or quota_probe exemption holds only on Anthropic, with
 * no fallback and no shadow comparison (proxy.ts), and `elsewhere` is the
 * refusal for the request if a dispatch decision would send it to another
 * provider after all.
 */
export type ClaudeCodeOnlyVerdict =
  | { kind: 'serve' }
  | { kind: 'exempt'; exemption: ClaudeCodeOnlyExemption; elsewhere: string }
  | { kind: 'refuse'; message: string };

/** Which model route the request came in on: the two the exemptions name, or any other. */
export type ClaudeCodeOnlyRoute = 'messages' | 'count_tokens' | 'other';

const SERVE: ClaudeCodeOnlyVerdict = { kind: 'serve' };

/**
 * `proxyOn` is the proxy-wide setting; `keyName` names the request's key when
 * that key carries the guard. `anthropicBound` is true when the request names a
 * claude-* model that goes upstream as a claude-* model after aliases, --model
 * and --fast-model, with no server-wide provider other than Claude. Without it
 * neither count_tokens nor the probe is exempt. It is the first gate only: the
 * caller also holds an exempt request to the provider dispatch actually picks
 * (proxy.ts), and refuses it with `elsewhere` if that is not Anthropic.
 * `seatPinned` is a request pinned to a seat with a valid admin token.
 */
export function claudeCodeOnlyVerdict(
  body: Record<string, unknown> | null | undefined,
  opts: {
    proxyOn: boolean;
    keyName?: string | null;
    route: ClaudeCodeOnlyRoute;
    anthropicBound: boolean;
    seatPinned?: boolean;
  },
): ClaudeCodeOnlyVerdict {
  const source: ClaudeCodeOnlySource | null = opts.proxyOn
    ? { kind: 'proxy' }
    : opts.keyName ? { kind: 'key', name: opts.keyName } : null;
  if (!source || carriesCCBillingLine(body)) return SERVE;
  const elsewhere = claudeCodeOnlyMessage(source, true);
  if (opts.seatPinned) return { kind: 'exempt', exemption: 'seat_pin', elsewhere };
  const shaped: ClaudeCodeOnlyExemption | null = opts.route === 'count_tokens'
    ? 'count_tokens'
    : opts.route === 'messages' && isClaudeCodeQuotaProbe(body) ? 'quota_probe' : null;
  if (shaped && opts.anthropicBound) return { kind: 'exempt', exemption: shaped, elsewhere };
  return { kind: 'refuse', message: claudeCodeOnlyMessage(source, shaped !== null) };
}

/**
 * The refusal. `exemptShaped` is a count_tokens request or a quota probe that
 * was refused only because dario would not send it to Anthropic as written.
 */
export function claudeCodeOnlyMessage(source: ClaudeCodeOnlySource, exemptShaped = false): string {
  const who = source.kind === 'proxy'
    ? 'this dario proxy accepts only Claude Code requests'
    : `key "${source.name}" accepts only Claude Code requests`;
  const why = exemptShaped
    ? 'it carries no Claude Code billing line in its first system block, and a token count or quota probe passes without one only for a claude-* model dario sends to Anthropic as written'
    : 'it carries no Claude Code billing line in its first system block';
  const off = source.kind === 'proxy'
    ? 'To serve other clients, start dario without --claude-code-only, DARIO_CLAUDE_CODE_ONLY or claudeCodeOnly in ~/.dario/config.json.'
    : `To let this key serve other clients: dario keys claude-code-only ${source.name} off.`;
  return `Refused: ${who}, and this request is not shaped like one (${why}). `
    + 'If this client reached dario because ANTHROPIC_BASE_URL is set in your shell, set it in Claude Code\'s settings instead. '
    + off;
}

/** `DARIO_CLAUDE_CODE_ONLY`: 1, true, yes or on (any case) turns the proxy-wide guard on. */
export function claudeCodeOnlyFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return ['1', 'true', 'yes', 'on'].includes((env['DARIO_CLAUDE_CODE_ONLY'] ?? '').trim().toLowerCase());
}
