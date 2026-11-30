/**
 * Grok OAuth primitives: xAI's subscription sign-in (dario#1959).
 *
 * A standalone module, like codex-oauth.ts, and for the same reason: each
 * provider's sign-in has its own rules, and the rules are what this file is
 * about.
 *
 * WHERE THE CONSTANTS COME FROM. xAI publishes no developer documentation for
 * subscription sign-in. What it does publish is its own CLI, Grok Build, under
 * Apache-2.0 (github.com/xai-org/grok-build): the issuer, the public client id
 * and the device flow below are read from `crates/codegen/xai-grok-login`
 * (config.rs, device_code.rs, oidc/protocol.rs, oidc/refresh.rs). Every
 * third-party integration uses the same public client, including OpenCode and
 * Kilo Code, the two tools xAI announced subscription support for (x.ai/news,
 * 21 and 27 May 2026). The client is public: no secret, PKCE or device code.
 *
 * WHAT DARIO SENDS IS ITS OWN NAME. `referrer` is the field xAI's sign-in uses
 * to tell integrations apart (OpenCode sends `opencode`, Kilo `kilocode`), and
 * the User-Agent is dario's. Nothing here presents as the Grok CLI.
 *
 * DEVICE FLOW ONLY (RFC 8628). dario runs headless as often as not, and the
 * device flow is what the official CLI offers for that and what OpenCode moved
 * to exclusively. It also sidesteps the loopback-port question that the
 * browser flow has open between implementations.
 *
 * REFRESH TOKENS ROTATE AND REUSE IS DETECTED. Each refresh returns a new
 * refresh token and spends the old one; Grok Build's refresh.rs says re-sending
 * a spent one "trips the IdP's reuse detection and revokes a successor a
 * sibling may hold". That is the opposite of what codex-oauth.ts found for
 * OpenAI, and it is why grok-account.ts serialises refreshes across processes.
 * This module only performs the exchange; the caller owns that discipline.
 */
import { darioVersion } from './version.js';

// Env overrides exist for the same reason codex-oauth.ts has them: if xAI
// moves an endpoint, the fix is a variable, not a release.
export const GROK_ISSUER = (process.env.DARIO_GROK_ISSUER || 'https://auth.x.ai').replace(/\/+$/, '');
export const GROK_CLIENT_ID = process.env.DARIO_GROK_CLIENT_ID || 'b1a00492-073a-47ea-816f-4c329264a828';
export const GROK_DEVICE_CODE_URL = `${GROK_ISSUER}/oauth2/device/code`;
export const GROK_TOKEN_URL = `${GROK_ISSUER}/oauth2/token`;
/**
 * The scopes OpenCode requests. `offline_access` is what earns a refresh token
 * at all; `api:access` is what api.x.ai checks (a token without it is answered
 * 403 "OAuth2 token missing required scope: api:access").
 */
export const GROK_SCOPE = 'openid profile email offline_access grok-cli:access api:access';
export const GROK_REFERRER = process.env.DARIO_GROK_REFERRER || 'dario';
export const GROK_DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/** RFC 8628 §3.5 default, and Grok Build's DEFAULT_DEVICE_POLL_INTERVAL_SECS. */
const DEFAULT_POLL_INTERVAL_MS = 5_000;
/** RFC 8628 §3.5: on `slow_down` the interval grows by five seconds, for good. */
const SLOW_DOWN_STEP_MS = 5_000;
/** Grok Build's MIN_DEVICE_CODE_EXPIRY_FALLBACK_SECS, used when the server names none. */
const DEFAULT_DEVICE_EXPIRY_MS = 10 * 60_000;
/** Used only when neither `expires_in` nor the JWT's `exp` says. */
const FALLBACK_TOKEN_LIFETIME_MS = 60 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface GrokTokens {
  accessToken: string;
  refreshToken: string;
  /** ms epoch. */
  expiresAt: number;
}

export interface GrokDeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  /** The verification URL with the code already filled in, when the server sends one. */
  verificationUriComplete: string | null;
  /** ms epoch after which the device code is dead. */
  expiresAt: number;
  intervalMs: number;
}

/**
 * The token or device endpoint said no. `code` is the OAuth `error` field when
 * the body carried one (`invalid_grant`, `access_denied`, …), else null.
 * `status` is 0 when no response arrived at all.
 */
export class GrokOAuthError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly bodySnippet: string;
  constructor(what: string, status: number, code: string | null, bodySnippet: string) {
    super(`${what} failed (${status || 'no response'}${code ? `, ${code}` : ''})${bodySnippet ? `: ${bodySnippet}` : ''}`);
    this.name = 'GrokOAuthError';
    this.status = status;
    this.code = code;
    this.bodySnippet = bodySnippet;
  }

  /**
   * The grant itself is dead and no retry will revive it: only a new sign-in
   * will. Grok Build treats exactly these two as terminal and retries the rest
   * (5xx, 429, unrecognised 4xx).
   */
  get terminal(): boolean {
    return this.code === 'invalid_grant' || this.code === 'invalid_client';
  }
}

function headers(): Record<string, string> {
  return {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Accept': 'application/json',
    'User-Agent': `dario/${darioVersion()}`,
  };
}

/** Parse a JSON body without trusting it to be JSON. */
async function readJson(res: Response): Promise<{ json: Record<string, unknown> | null; text: string }> {
  const text = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(text) as unknown;
    return { json: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null, text };
  } catch {
    return { json: null, text };
  }
}

function errorCode(json: Record<string, unknown> | null): string | null {
  const e = json?.error;
  return typeof e === 'string' && e.length > 0 ? e : null;
}

/** The `exp` claim of a JWT, in ms, without verifying anything: it is our own token. */
export function jwtExpiryMs(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf-8')) as { exp?: unknown };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * When an access token stops working. `expires_in` when the server sends it;
 * xAI does not always, so the JWT's own `exp` next (OpenCode and Kilo do the
 * same), and an hour only when both are missing.
 */
export function tokenExpiresAt(expiresIn: unknown, accessToken: string, now: number = Date.now()): number {
  if (typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0) return now + expiresIn * 1000;
  return jwtExpiryMs(accessToken) ?? now + FALLBACK_TOKEN_LIFETIME_MS;
}

/**
 * A token response as tokens. `previousRefreshToken` covers a refresh answer
 * that carries no new refresh token: the old one is still the grant then
 * (OpenCode and Kilo keep it the same way).
 */
function parseTokens(json: Record<string, unknown> | null, previousRefreshToken: string | null, now: number): GrokTokens {
  const accessToken = json?.access_token;
  const refreshToken = typeof json?.refresh_token === 'string' && json.refresh_token.length > 0
    ? json.refresh_token
    : previousRefreshToken;
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new Error(`xAI token response carried no access_token (fields: ${Object.keys(json ?? {}).join(', ') || 'none'})`);
  }
  if (!refreshToken) {
    // Without one the sign-in dies with the access token, hours from now and
    // with no way back but a new sign-in. Refusing it here says why at the
    // moment the user can still act on it.
    throw new Error('xAI issued no refresh token, so the sign-in could not be kept. The offline_access scope was likely refused for this account.');
  }
  return { accessToken, refreshToken, expiresAt: tokenExpiresAt(json?.expires_in, accessToken, now) };
}

/**
 * Step one of the device flow: ask xAI for a code the user approves in a
 * browser. A 404 means the issuer offers no device flow at all, which is worth
 * saying in words rather than as a status.
 */
export async function requestGrokDeviceCode(fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Promise<GrokDeviceCode> {
  let res: Response;
  try {
    res = await fetchImpl(GROK_DEVICE_CODE_URL, {
      method: 'POST',
      headers: headers(),
      body: new URLSearchParams({ client_id: GROK_CLIENT_ID, scope: GROK_SCOPE, referrer: GROK_REFERRER }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new GrokOAuthError('xAI device sign-in request', 0, null, err instanceof Error ? err.message : String(err));
  }
  const { json, text } = await readJson(res);
  if (!res.ok) {
    if (res.status === 404) throw new GrokOAuthError('xAI device sign-in (not offered by this issuer)', 404, errorCode(json), text.slice(0, 200));
    throw new GrokOAuthError('xAI device sign-in request', res.status, errorCode(json), text.slice(0, 200));
  }
  const deviceCode = json?.device_code;
  const userCode = json?.user_code;
  const verificationUri = json?.verification_uri;
  if (typeof deviceCode !== 'string' || typeof userCode !== 'string' || typeof verificationUri !== 'string') {
    throw new Error(`xAI device sign-in response is missing fields (got: ${Object.keys(json ?? {}).join(', ') || 'none'})`);
  }
  const complete = json?.verification_uri_complete;
  const expiresIn = json?.expires_in;
  const interval = json?.interval;
  return {
    deviceCode,
    userCode,
    verificationUri,
    verificationUriComplete: typeof complete === 'string' && complete.length > 0 ? complete : null,
    expiresAt: now() + (typeof expiresIn === 'number' && expiresIn > 0 ? expiresIn * 1000 : DEFAULT_DEVICE_EXPIRY_MS),
    intervalMs: typeof interval === 'number' && interval > 0 ? interval * 1000 : DEFAULT_POLL_INTERVAL_MS,
  };
}

export type GrokDevicePoll =
  | { kind: 'pending' }
  | { kind: 'slow_down' }
  | { kind: 'tokens'; tokens: GrokTokens };

/**
 * One poll of the token endpoint for a device code. `authorization_pending`
 * and `slow_down` are answers, not failures; everything else that is not a
 * token (`access_denied`, `expired_token`, a 5xx) throws GrokOAuthError.
 */
export async function pollGrokDeviceToken(deviceCode: string, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Promise<GrokDevicePoll> {
  let res: Response;
  try {
    res = await fetchImpl(GROK_TOKEN_URL, {
      method: 'POST',
      headers: headers(),
      body: new URLSearchParams({ grant_type: GROK_DEVICE_GRANT, device_code: deviceCode, client_id: GROK_CLIENT_ID }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new GrokOAuthError('xAI device sign-in poll', 0, null, err instanceof Error ? err.message : String(err));
  }
  const { json, text } = await readJson(res);
  const code = errorCode(json);
  if (code === 'authorization_pending') return { kind: 'pending' };
  if (code === 'slow_down') return { kind: 'slow_down' };
  if (!res.ok || code) throw new GrokOAuthError('xAI device sign-in', res.status, code, text.slice(0, 200));
  return { kind: 'tokens', tokens: parseTokens(json, null, now()) };
}

export interface WaitForDeviceTokenOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Poll until the user approves, refuses, or the code expires. The interval is
 * the server's, grown by five seconds on every `slow_down` and never shrunk.
 */
export async function waitForGrokDeviceToken(code: GrokDeviceCode, opts: WaitForDeviceTokenOptions = {}): Promise<GrokTokens> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let interval = code.intervalMs;
  for (;;) {
    if (now() + interval > code.expiresAt) {
      throw new GrokOAuthError('xAI device sign-in', 400, 'expired_token', 'the code expired before it was approved');
    }
    await sleep(interval);
    const poll = await pollGrokDeviceToken(code.deviceCode, fetchImpl, now);
    if (poll.kind === 'tokens') return poll.tokens;
    if (poll.kind === 'slow_down') interval += SLOW_DOWN_STEP_MS;
  }
}

/**
 * Exchange a refresh token for a new pair. The refresh token sent here is
 * SPENT whether or not the answer reaches us; see the header. Never call this
 * outside grok-account.ts's lock.
 */
export async function refreshGrokAccessToken(refreshToken: string, fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Promise<GrokTokens> {
  let res: Response;
  try {
    res = await fetchImpl(GROK_TOKEN_URL, {
      method: 'POST',
      headers: headers(),
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: GROK_CLIENT_ID }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new GrokOAuthError('xAI token refresh', 0, null, err instanceof Error ? err.message : String(err));
  }
  const { json, text } = await readJson(res);
  if (!res.ok) throw new GrokOAuthError('xAI token refresh', res.status, errorCode(json), text.slice(0, 200));
  return parseTokens(json, refreshToken, now());
}
