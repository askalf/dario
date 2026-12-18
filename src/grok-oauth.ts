/**
 * xAI Grok OAuth primitives: the device-code sign-in for a Grok subscription
 * (a paid Grok plan, Plus or higher) and the token refresh.
 *
 * Standalone, like codex-oauth.ts. The client id is the Grok CLI's public one,
 * the value OpenCode and Kilo Code (the two tools xAI announced a subscription
 * sign-in for) carry in their own source. dario names itself in `referrer` and
 * in its User-Agent, as they do.
 *
 * Device code only (RFC 8628). The browser flow needs a loopback callback on
 * the machine the browser runs on, and dario usually runs somewhere else.
 */
import { darioVersion } from './version.js';
import { oauthErrorCode } from './redact.js';

const ISSUER = (process.env.DARIO_GROK_ISSUER || 'https://auth.x.ai').replace(/\/+$/, '');
export const GROK_CLIENT_ID = process.env.DARIO_GROK_CLIENT_ID || 'b1a00492-073a-47ea-816f-4c329264a828';
export const GROK_DEVICE_CODE_URL = `${ISSUER}/oauth2/device/code`;
export const GROK_TOKEN_URL = `${ISSUER}/oauth2/token`;
export const GROK_SCOPE = 'openid profile email offline_access grok-cli:access api:access';
const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

export interface GrokTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface GrokDeviceCode {
  deviceCode: string;
  userCode: string;
  /** Where the person approves the sign-in: the complete URL when xAI gives one, else the plain one. */
  verificationUrl: string;
  /** Seconds between polls, as xAI asked. */
  intervalSeconds: number;
  /** Seconds until the device code lapses. */
  expiresInSeconds: number;
}

/**
 * A refresh the token endpoint rejected. `status` tells a dead grant (400 or
 * 401: asking again never helps) from an outage (5xx, or 0 when no response
 * arrived: it may clear on its own).
 */
export class GrokRefreshError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    super(`Grok token refresh failed (${status})${detail && `: ${detail}`}`);
    this.name = 'GrokRefreshError';
    this.status = status;
  }
}

function formHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
    'User-Agent': `dario/${darioVersion()}`,
  };
}

/** POST a form to a sign-in endpoint. A redirect is an error, so the form is never sent on to another address. */
function postForm(url: string, form: Record<string, string>, timeoutMs: number = 30_000): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: formHeaders(),
    body: new URLSearchParams(form),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
}

// The longest delay a Node timer waits, in milliseconds (about 24.8 days): a longer one fires after 1 ms.
const MAX_TIMER_MS = 2_147_483_647;

/**
 * A count of seconds from xAI (a poll interval, a device code's lifetime, an access token's lifetime), or
 * `fallback` when it is missing or is not one dario takes. Only a JSON number is one: text, `true`, an
 * array and an object are not converted. A number that is not positive is not one, and neither is one
 * whose milliseconds are not a finite number: a time worked out from `1e308` seconds is Infinity, which
 * a stored record cannot hold. A long lifetime is kept as sent: an expiry is a time that is compared, not
 * a timer. What a timer can take is seen to where one is set, in the poll.
 */
function positiveSeconds(value: unknown, fallback: number): number {
  return typeof value === 'number' && value > 0 && Number.isFinite(value * 1000) ? value : fallback;
}

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
}

/**
 * Whether `value` is an access token dario takes: printable ASCII with no space in it. The rule is
 * dario's own, and it refuses more than `fetch` does (`fetch` sends a header value with a space in it).
 * What it is for: a value with a line break in it makes `fetch` throw, and that error can quote the value,
 * which the forwarder prints under `--verbose`. Text the rule refuses is not taken as a token, from the
 * token endpoint or from a stored record.
 */
export function isAccessToken(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]+$/.test(value);
}

/**
 * Tokens from a token response. A refresh may answer without a new refresh
 * token; the one that was sent (`currentRefresh`) then stays in use. With no
 * `expires_in` the access token is taken to last an hour.
 */
function parseTokens(json: TokenResponse | null, currentRefresh?: string): GrokTokens {
  const sent = json?.access_token;
  const access = isAccessToken(sent) ? sent : '';
  const refresh = typeof json?.refresh_token === 'string' && json.refresh_token ? json.refresh_token : currentRefresh ?? '';
  if (!access || !refresh) {
    throw new Error('The xAI token endpoint answered without a usable access token and a refresh token');
  }
  return { accessToken: access, refreshToken: refresh, expiresAt: Date.now() + positiveSeconds(json?.expires_in, 3600) * 1000 };
}

/** Ask xAI for a device code. The person approves it at `verificationUrl`. */
export async function requestGrokDeviceCode(): Promise<GrokDeviceCode> {
  const res = await postForm(GROK_DEVICE_CODE_URL, { client_id: GROK_CLIENT_ID, scope: GROK_SCOPE, referrer: 'dario' });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Grok device code request failed (${res.status}${oauthErrorCode(body) && `, ${oauthErrorCode(body)}`})`);
  }
  // A body that is not JSON reads as one with nothing in it: the parser's own message can quote the body.
  const json = await res.json().catch(() => null) as Record<string, unknown> | null;
  const deviceCode = typeof json?.device_code === 'string' ? json?.device_code : '';
  const userCode = typeof json?.user_code === 'string' ? json?.user_code : '';
  const complete = typeof json?.verification_uri_complete === 'string' ? json?.verification_uri_complete : '';
  const plain = typeof json?.verification_uri === 'string' ? json?.verification_uri : '';
  if (!deviceCode || !userCode || !(complete || plain)) {
    throw new Error('Grok device code response is missing device_code, user_code or verification_uri');
  }
  return {
    deviceCode,
    userCode,
    verificationUrl: complete || plain,
    intervalSeconds: positiveSeconds(json?.interval, 5),
    expiresInSeconds: positiveSeconds(json?.expires_in, 300),
  };
}

/**
 * Poll the token endpoint until the person approves the device code, refuses
 * it, or it lapses: no poll starts at or after the code's lifetime, and none
 * waits for an answer past it. The lifetime is counted from this call, which
 * the CLI makes as soon as it has printed the code, not from when xAI issued
 * the code. The interval and the lifetime are made whole milliseconds first
 * (the interval rounded up, the lifetime down), since a timer takes no
 * fraction, and a wait longer than one timer keeps is slept in several.
 * `sleep` and `now` are injectable so a test does not wait.
 */
export async function pollGrokDeviceToken(
  device: GrokDeviceCode,
  deps: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<GrokTokens> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? (() => Date.now());
  const deadline = now() + Math.floor(device.expiresInSeconds * 1000);
  let intervalMs = Math.ceil(device.intervalSeconds * 1000);
  for (;;) {
    for (let wait = Math.min(intervalMs, Math.max(0, deadline - now())); ; wait -= MAX_TIMER_MS) {
      await sleep(Math.min(wait, MAX_TIMER_MS));
      if (wait <= MAX_TIMER_MS) break;
    }
    const left = deadline - now();
    if (left <= 0) break;
    const res = await postForm(
      GROK_TOKEN_URL,
      { grant_type: DEVICE_CODE_GRANT, client_id: GROK_CLIENT_ID, device_code: device.deviceCode },
      Math.min(30_000, left),
    );
    const text = await res.text().catch(() => '');
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON: handled below */ }
    if (res.ok) return parseTokens(json);
    const error = typeof json?.error === 'string' ? json.error : '';
    if (error === 'authorization_pending') continue;
    if (error === 'slow_down') { intervalMs += 5000; continue; }
    if (error === 'access_denied' || error === 'authorization_denied') throw new Error('The Grok sign-in was refused in the browser.');
    if (error === 'expired_token') break;
    throw new Error(`Grok device token exchange failed (${res.status}${oauthErrorCode(text) && `, ${oauthErrorCode(text)}`})`);
  }
  throw new Error('The Grok sign-in code expired before it was approved. Run the command again.');
}

/** Refresh an access token. Throws GrokRefreshError when the endpoint answers anything but 2xx. */
export async function refreshGrokAccessToken(refreshToken: string): Promise<GrokTokens> {
  let res: Response;
  try {
    res = await postForm(GROK_TOKEN_URL, { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: GROK_CLIENT_ID });
  } catch (err) {
    throw new GrokRefreshError(0, err instanceof Error ? err.message.slice(0, 200) : 'no response');
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new GrokRefreshError(res.status, oauthErrorCode(body));
  }
  return parseTokens(await res.json().catch(() => null) as TokenResponse | null, refreshToken);
}
