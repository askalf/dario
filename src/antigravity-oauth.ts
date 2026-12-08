/**
 * Antigravity sign-in: Google OAuth (authorization code with PKCE) under the
 * client the Antigravity app ships, and the refresh grant.
 *
 * Google's Antigravity terms prohibit using this sign-in outside Google's own
 * apps. `dario add antigravity` says so before it starts; see
 * docs/antigravity.md.
 *
 * The redirect address is the app's own, a localhost port dario does not
 * listen on. The browser lands on a page that does not load and the user
 * pastes its address back, as with `dario codex add`.
 */
import { randomBytes, createHash } from 'node:crypto';
import { oauthErrorCode } from './redact.js';
import { isAccessToken } from './grok-oauth.js';

// The public id of the client the Antigravity app signs in with. Google's
// token endpoint also wants that client's secret; dario does not ship it. The
// user supplies it at sign-in (DARIO_ANTIGRAVITY_CLIENT_SECRET), it is stored
// with the account, and every refresh sends it again.
export const ANTIGRAVITY_CLIENT_ID = process.env.DARIO_ANTIGRAVITY_CLIENT_ID || '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';
export const ANTIGRAVITY_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const ANTIGRAVITY_TOKEN_URL = process.env.DARIO_ANTIGRAVITY_TOKEN_URL || 'https://oauth2.googleapis.com/token';
export const ANTIGRAVITY_REDIRECT_URI = 'http://localhost:51121/oauth-callback';
export const ANTIGRAVITY_SCOPE = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/cclog',
  'https://www.googleapis.com/auth/experimentsandconfigs',
].join(' ');

export interface AntigravityTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

/** A refresh the token endpoint answered with an error: its status and, when it is one OAuth names, its error code. */
export class AntigravityRefreshError extends Error {
  readonly status: number;
  /** The OAuth error code the body carried (`invalid_grant`), '' when it carried none that could be read. */
  readonly code: string;
  constructor(status: number, detail: string) {
    super(`Antigravity token refresh failed (${status})${detail && `: ${detail}`}`);
    this.name = 'AntigravityRefreshError';
    this.status = status;
    this.code = detail;
  }
}

/** The address to sign in at, and the two values the answer is checked against. */
export function startAntigravitySignIn(): { authorizeUrl: string; codeVerifier: string; state: string } {
  const codeVerifier = randomBytes(32).toString('base64url');
  const state = randomBytes(16).toString('base64url');
  const url = new URL(ANTIGRAVITY_AUTHORIZE_URL);
  url.searchParams.set('client_id', ANTIGRAVITY_CLIENT_ID);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', ANTIGRAVITY_REDIRECT_URI);
  url.searchParams.set('scope', ANTIGRAVITY_SCOPE);
  url.searchParams.set('code_challenge', createHash('sha256').update(codeVerifier).digest('base64url'));
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  // Without these two Google returns no refresh token.
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  return { authorizeUrl: url.toString(), codeVerifier, state };
}

/** The longest answer read from the sign-in, the refresh or the project lookup: these are small control responses. */
export const CONTROL_BODY_LIMIT = 64 * 1024;

/**
 * A response body that ends within `limit` bytes. Null when it runs longer or
 * stops part way (the connection closed, the deadline passed): what arrived of
 * such a body is not taken for the body, even when it parses.
 */
export async function wholeBody(res: Response, limit: number): Promise<Uint8Array | null> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(parts);
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      parts.push(value);
    }
  } catch {
    return null;
  }
}

/**
 * The text of a small control response: '' when it runs past CONTROL_BODY_LIMIT,
 * stops part way or is not UTF-8. The bytes are decoded strictly, so a body with
 * a byte that is not UTF-8 is not repaired into one that parses.
 */
export async function controlText(res: Response): Promise<string> {
  const body = await wholeBody(res, CONTROL_BODY_LIMIT);
  if (body === null) return '';
  try { return new TextDecoder('utf-8', { fatal: true }).decode(body); } catch { return ''; }
}

/**
 * A small control response as JSON: null when its bytes are not UTF-8 or its
 * text does not parse. The bytes are decoded strictly: a lenient decoder puts
 * U+FFFD where a byte is not UTF-8, and a token read that way is one the
 * endpoint never issued. Throws,
 * naming `what` and the HTTP status, when the answer runs past
 * CONTROL_BODY_LIMIT or stops part way: such an answer is not read as one that
 * holds nothing.
 */
export async function controlJson(res: Response, what: string): Promise<unknown> {
  const body = await wholeBody(res, CONTROL_BODY_LIMIT);
  if (body === null) {
    throw new Error(`${what} answered (${res.status}) with more than ${CONTROL_BODY_LIMIT / 1024} KiB, or its answer stopped part way; nothing of it was taken`);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); } catch { return null; }
}

// A redirect is an error: a code, the client secret or a refresh token is not sent on to another address.
function postForm(form: Record<string, string>): Promise<Response> {
  return fetch(ANTIGRAVITY_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(form),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
}

/** The token pair in a token endpoint answer. A refresh token in the answer is the one taken; Google's refresh answer carries none, and the one sent is then kept. */
async function parseTokens(res: Response, sentRefreshToken: string | null): Promise<AntigravityTokens> {
  const json = await controlJson(res, 'the Google token endpoint') as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | null;
  // A refresh token in the answer is held to dario's token rule too (`isAccessToken`: printable ASCII with
  // no space in it). Among what the rule refuses is a lone surrogate written as a JSON escape: it parses,
  // and the form encoding of the next refresh would replace it, so the token sent back would not be the
  // one issued. (A space the rule refuses as well, though form encoding carries it unchanged.) A refresh
  // token the rule refuses fails the answer: it is not stored over the token that works, and it is not
  // passed over. Only an answer with no refresh token (the member missing, null or an empty string) keeps
  // the one that was sent.
  const answered = json?.refresh_token;
  if (answered !== undefined && answered !== null && answered !== '' && !isAccessToken(answered)) {
    throw new Error('the Google token endpoint answered with a refresh token that is not printable ASCII with no space in it');
  }
  const refreshToken = typeof answered === 'string' && answered ? answered : sentRefreshToken;
  if (typeof json?.access_token !== 'string' || !json.access_token || !refreshToken) {
    throw new Error('the Google token endpoint answered without an access token and a refresh token');
  }
  // dario's own token rule (`isAccessToken`: printable ASCII with no space in it), refused here in fixed
  // words. Among what it refuses is a line break, on which fetch would throw later with a message that
  // can quote the value.
  if (!isAccessToken(json.access_token)) throw new Error('the Google token endpoint answered with an access token that is not printable ASCII with no space in it');
  // A lifetime so large that its milliseconds are not a finite number is taken as an hour, like one that
  // is missing: a time worked out from `1e308` seconds is Infinity, which a stored record cannot hold.
  const seconds = typeof json.expires_in === 'number' && json.expires_in > 0 && Number.isFinite(json.expires_in * 1000) ? json.expires_in : 3600;
  return { accessToken: json.access_token, refreshToken, expiresAt: Date.now() + seconds * 1000 };
}

/** Trade the code from the redirect for a token pair. */
export async function exchangeAntigravityCode(code: string, codeVerifier: string, clientSecret: string): Promise<AntigravityTokens> {
  const res = await postForm({
    grant_type: 'authorization_code',
    client_id: ANTIGRAVITY_CLIENT_ID,
    client_secret: clientSecret,
    code,
    code_verifier: codeVerifier,
    redirect_uri: ANTIGRAVITY_REDIRECT_URI,
  });
  if (!res.ok) {
    const body = await controlText(res);
    // The body is not quoted: one that repeats the form would show the code and the client secret.
    throw new Error(`Google refused the sign-in code (${res.status}${oauthErrorCode(body) && `, ${oauthErrorCode(body)}`})`);
  }
  return parseTokens(res, null);
}

/** A new access token for a stored refresh token, using the client the account signed in with. Throws AntigravityRefreshError when Google answers with an error. */
export async function refreshAntigravityAccessToken(refreshToken: string, clientSecret: string, clientId: string): Promise<AntigravityTokens> {
  const res = await postForm({
    grant_type: 'refresh_token',
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });
  if (!res.ok) {
    const body = await controlText(res);
    throw new AntigravityRefreshError(res.status, oauthErrorCode(body));
  }
  return parseTokens(res, refreshToken);
}
