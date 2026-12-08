/**
 * Secret redaction for free-form strings emitted by dario.
 *
 * Used wherever an externally-sourced string (an upstream HTTP response
 * body, an exception message, a verbose log line) might transit through
 * to a place a user can see (stderr, an Error message, a JSON response).
 * Even though Anthropic's documented API is not known to echo tokens in
 * error responses, defense-in-depth: a future API change, a CDN error
 * page that captures the request headers, or an intermediary's debug
 * dump could surface a token, and we'd rather redact in transit than
 * audit every call site for novel leak shapes.
 *
 * Patterns match formats actually seen in the Anthropic ecosystem:
 *   - `sk-ant-…`     — long-lived API keys
 *   - JWT triple     — OAuth access tokens (`eyJhdr.eyJpyld.sig`)
 *   - `Bearer <…>`   — auth headers, raw or quoted
 *
 * Re-exported by `proxy.ts:sanitizeError` so the proxy's existing leak-
 * shield benefits from any new patterns added here, and consumed
 * directly by the OAuth code paths in `oauth.ts` / `accounts.ts` for
 * sanitizing upstream error bodies before they hit `throw new Error`.
 */

export const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/sk-ant-[a-zA-Z0-9_-]+/g, '[REDACTED]'],
  [/eyJ[a-zA-Z0-9_-]+\.eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, '[REDACTED_JWT]'],
  [/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]'],
];

/**
 * Apply every redaction pattern to a string. Idempotent — running a
 * pre-redacted string through this is a no-op.
 */
export function redactSecrets(s: string): string {
  let out = s;
  for (const [pat, repl] of SECRET_PATTERNS) {
    out = out.replace(pat, repl);
  }
  return out;
}

const OAUTH_ERROR_CODES = new Set([
  'invalid_request', 'invalid_client', 'invalid_grant', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope',
  'access_denied', 'authorization_pending', 'slow_down', 'expired_token', 'server_error', 'temporarily_unavailable',
]);

/**
 * What an OAuth error response may be quoted as: its `error` code when the
 * body is JSON and the code is one the OAuth specifications name
 * (`invalid_grant`), nothing otherwise. Nothing else of the body is quoted,
 * and no value that only looks like a code: an endpoint or an intermediary
 * that echoes the submitted form would put a sign-in code, a refresh token or
 * a client secret there, and cutting the text short does not keep those out.
 */
export function oauthErrorCode(body: string): string {
  try {
    const error = (JSON.parse(body) as { error?: unknown } | null)?.error;
    return typeof error === 'string' && OAUTH_ERROR_CODES.has(error) ? error : '';
  } catch {
    return '';
  }
}

/**
 * `text` with every occurrence of each of `secrets` replaced. For an
 * upstream's own error text, which may repeat what was sent to it.
 */
export function withoutSecrets(text: string, secrets: readonly string[]): string {
  return secrets.reduce((out, secret) => (secret ? out.split(secret).join('[REDACTED]') : out), text);
}
