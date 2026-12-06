/**
 * The Antigravity wire: the project lookup `dario add antigravity` makes, and
 * the one inference call a request becomes.
 *
 * dario names itself to Google here as the Antigravity app does. The API
 * serves by that name and has no entry for any other client; Google's terms
 * prohibit this use, which docs/antigravity.md and the sign-in command state.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { upstreamDeadline } from './upstream-deadline.js';
import { withoutSecrets } from './redact.js';
import { AntigravityAnswer, SseData } from './antigravity-translate.js';
import type { AntigravityAccountCredentials } from './antigravity-accounts.js';

/** Where an Antigravity account is served from. The OAuth token is sent nowhere else. */
export const ANTIGRAVITY_API_BASE_URL = (process.env.DARIO_ANTIGRAVITY_BASE_URL || 'https://daily-cloudcode-pa.googleapis.com').replace(/\/+$/, '');

/**
 * The User-Agent of an Antigravity app release. Google serves newer models
 * only to recent releases, so this needs moving on from time to time;
 * DARIO_ANTIGRAVITY_USER_AGENT replaces it without a new dario.
 */
export const ANTIGRAVITY_USER_AGENT = process.env.DARIO_ANTIGRAVITY_USER_AGENT
  || 'antigravity/hub/2.37.0 (aidev_client; os_type=darwin; arch=arm64; cl=1033035865)';

function apiHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    'User-Agent': ANTIGRAVITY_USER_AGENT,
  };
}

/**
 * The Google Cloud project Antigravity has assigned the signed-in account, or
 * null when it has none yet (an account that has never opened Antigravity).
 * Throws when Antigravity refuses the account.
 */
export async function loadAntigravityProject(accessToken: string): Promise<string | null> {
  const res = await fetch(`${ANTIGRAVITY_API_BASE_URL}/v1internal:loadCodeAssist`, {
    method: 'POST',
    headers: apiHeaders(accessToken),
    body: JSON.stringify({ metadata: { ideType: 'ANTIGRAVITY' } }),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  }).catch(() => {
    // In fixed words: the request carries the access token, and a transport error's own message is not ours to vouch for.
    throw new Error('Antigravity gave no answer to the project lookup (a network error or a timeout)');
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Antigravity refused the account (${res.status}): ${withoutSecrets(body, [accessToken]).slice(0, 200)}`);
  }
  const json = await res.json().catch(() => null) as { cloudaicompanionProject?: unknown } | null;
  const project = json?.cloudaicompanionProject;
  const id = typeof project === 'string' ? project : (project as { id?: unknown } | null | undefined)?.id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

/** A Retry-After worth passing on: a delay in seconds, or an HTTP date that names a real moment. */
function validRetryAfter(value: string): boolean {
  if (/^\d{1,9}$/.test(value)) return true;
  const at = Date.parse(value);
  return !Number.isNaN(at) && new Date(at).toUTCString() === value;
}

// The longest error body a message is taken from.
const ERROR_BODY_LIMIT = 64 * 1024;

/**
 * A response body that ends within `limit` bytes. Null when it runs longer or
 * stops part way (the connection closed, the deadline passed): what arrived of
 * such a body is not taken for the body, even when it parses.
 */
async function wholeBody(res: Response, limit: number): Promise<Uint8Array | null> {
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
 * The `error.message` of an error body, less `secrets`: '' when there is no
 * whole body, or it is not UTF-8 JSON that carries one.
 */
function upstreamErrorMessage(body: Uint8Array | null, secrets: readonly string[]): string {
  if (body === null) return '';
  try {
    const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as { error?: { message?: unknown } } | null;
    const message = json?.error?.message;
    return typeof message === 'string' ? withoutSecrets(message, secrets).slice(0, 1000) : '';
  } catch {
    return '';
  }
}

/**
 * One id for every request of a conversation on an account: a hash of the
 * account's name and the conversation's first turn, in the form the app
 * sends (a minus sign and a 63-bit number).
 */
function sessionId(account: string, request: Record<string, unknown>): string {
  const first = Array.isArray(request.contents) ? request.contents[0] : undefined;
  const digest = createHash('sha256').update(`${account}\n${JSON.stringify(first ?? null)}`).digest();
  return `-${digest.readBigUInt64BE(0) & 0x7fffffffffffffffn}`;
}

/**
 * Send a translated request (chatToAntigravityRequest) to Antigravity and
 * answer the client in the chat completions shape.
 *
 * Antigravity is always asked for a stream. A client that asked for one gets
 * chunks as they arrive; a client that did not gets the whole answer at the
 * end. An answer Antigravity cuts short (the stream ends before it gives a
 * finish reason) is not passed off as complete: a stream ends without
 * `[DONE]`, a non-stream request gets 502. An error status from Antigravity
 * reaches the client restated: the status, the body's `error.message` less
 * any credential of the account's, and a Retry-After that is a delay or a date.
 */
export async function forwardToAntigravity(
  res: ServerResponse,
  request: Record<string, unknown>,
  model: string,
  stream: { on: boolean; includeUsage: boolean },
  account: AntigravityAccountCredentials,
  corsOrigin: string,
  securityHeaders: Record<string, string>,
  upstreamTimeoutMs: number,
  verbose: boolean,
): Promise<void> {
  const target = `${ANTIGRAVITY_API_BASE_URL}/v1internal:streamGenerateContent?alt=sse`;
  const abort = new AbortController();
  // Caps the wait until headers, then the gap between chunks of a 2xx body.
  const timeout = upstreamDeadline(upstreamTimeoutMs, () => abort.abort());
  // The client going away (before headers or mid-body) aborts the upstream, so a cancelled
  // request does not keep spending the account's quota until Google finishes.
  // res may already be gone (the client dropped while the route awaited a refresh); start nothing then.
  let downstreamClosed = res.destroyed;
  const onClose = (): void => { downstreamClosed = true; abort.abort(); };
  res.on('close', onClose);
  try {
    if (downstreamClosed) return;
    if (verbose) console.log(`[dario] → antigravity: ${target}`);
    const upstream = await fetch(target, {
      method: 'POST',
      headers: { ...apiHeaders(account.accessToken), Accept: 'text/event-stream' },
      body: JSON.stringify({
        project: account.projectId,
        model,
        request: { ...request, sessionId: sessionId(account.alias, request) },
        requestType: 'agent',
        userAgent: 'antigravity',
        requestId: `agent-${randomUUID()}`,
      }),
      signal: abort.signal,
      // The conversation is not repeated at an address Antigravity redirects to.
      redirect: 'error',
    });

    const baseHeaders = { 'Access-Control-Allow-Origin': corsOrigin, ...securityHeaders };
    if (!upstream.ok) {
      // Antigravity's refusal is restated, not passed through: its status, its message less the account's
      // credentials, and a Retry-After that is a delay or a date. No other header or byte of it reaches the client.
      // The status and Retry-After do not depend on the body: one that breaks off or runs past the limit
      // leaves the message out. They are sent once the read of it has ended, which the upstream deadline bounds.
      // A Retry-After that holds one of the account's credentials is left out, however much it looks like a delay.
      const secrets = [account.accessToken, account.refreshToken, account.clientSecret];
      const retryAfter = upstream.headers.get('retry-after') ?? '';
      const said = upstreamErrorMessage(await wholeBody(upstream, ERROR_BODY_LIMIT), secrets);
      res.writeHead(upstream.status, {
        'Content-Type': 'application/json',
        ...(validRetryAfter(retryAfter) && withoutSecrets(retryAfter, secrets) === retryAfter ? { 'Retry-After': retryAfter } : {}),
        ...baseHeaders,
      });
      res.end(JSON.stringify({ error: { message: said || `Antigravity answered ${upstream.status}`, type: 'upstream_error', param: null, code: 'upstream_refused' } }));
      return;
    }

    timeout.streaming();
    const answer = new AntigravityAnswer(`chatcmpl-${randomUUID().replace(/-/g, '')}`, model, Math.floor(Date.now() / 1000), !stream.on);
    const events = new SseData();
    // Bytes that are not UTF-8 are not replaced with a stand-in character, which could hand the client
    // a function call whose arguments Antigravity did not send: the answer ends there, incomplete.
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const decoding = { failed: false };
    const decoded = (bytes?: Uint8Array): string => {
      try {
        return bytes ? decoder.decode(bytes, { stream: true }) : decoder.decode();
      } catch {
        decoding.failed = true;
        return '';
      }
    };
    // When res.write says its buffer is full, wait for it to drain (or for the client to leave)
    // before writing more, so a slow reader does not pile the rest of the answer up in memory.
    const writeChunk = async (s: string): Promise<void> => {
      if (downstreamClosed || abort.signal.aborted || res.write(s)) return;
      // Wait to drain, but also give up when the client leaves or the upstream deadline aborts,
      // so a slow-but-connected client cannot wedge the write after the fetch is already gone.
      await new Promise<void>((resolve) => {
        const done = (): void => { res.off('drain', done); res.off('close', done); abort.signal.removeEventListener('abort', done); resolve(); };
        res.once('drain', done);
        res.once('close', done);
        abort.signal.addEventListener('abort', done, { once: true });
      });
    };
    const send = async (chunks: Array<Record<string, unknown>>): Promise<void> => {
      if (stream.on) for (const chunk of chunks) await writeChunk(`data: ${JSON.stringify(chunk)}\n\n`);
    };
    if (stream.on) res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', ...baseHeaders });
    const reader = upstream.body?.getReader();
    if (reader) {
      try {
        while (!downstreamClosed) {
          const { done, value } = await reader.read();
          timeout.touch();
          if (done) break;
          const read = decoded(value);
          if (decoding.failed) {
            await reader.cancel().catch(() => undefined);
            break;
          }
          for (const event of events.push(read)) await send(answer.push(event, events.inexact(event)));
          // An event past its bound, or a turn that keeps more than its bound, is not read to the end: the
          // upstream is let go, and the answer is incomplete.
          if (events.overflow || answer.overflow) {
            await reader.cancel().catch(() => undefined);
            break;
          }
        }
      } finally {
        reader.releaseLock();
      }
    }
    // The end of the stream is the end of the text too: a character left unfinished there fails the decoding.
    const last = decoding.failed ? '' : decoded();
    if (!decoding.failed) {
      for (const event of events.push(last)) await send(answer.push(event, events.inexact(event)));
      events.end();
    }
    // A data event that did not parse or was never closed, or bytes that were not UTF-8, leave the answer incomplete, like one that stopped early.
    const complete = answer.finished && !events.corrupt && !decoding.failed;

    if (downstreamClosed) {
      // The client is gone; there is nothing to answer.
    } else if (stream.on) {
      if (complete) {
        await send(answer.close(stream.includeUsage));
        await writeChunk('data: [DONE]\n\n');
      }
      res.end();
    } else if (complete) {
      res.writeHead(200, { 'Content-Type': 'application/json', ...baseHeaders });
      res.end(JSON.stringify(answer.completion()));
    } else {
      res.writeHead(502, { 'Content-Type': 'application/json', ...baseHeaders });
      res.end(JSON.stringify({ error: { message: 'Antigravity ended the answer before it was complete', type: 'upstream_error', param: null, code: 'upstream_incomplete' } }));
    }
  } catch (err) {
    // The detail is logged here only; the client gets a generic 502.
    const detail = withoutSecrets(err instanceof Error ? err.message : String(err), [account.accessToken, account.refreshToken, account.clientSecret]);
    if (verbose) console.error(`[dario] antigravity (${account.alias}) error: ${detail}`);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': corsOrigin, ...securityHeaders });
      res.end(JSON.stringify({ error: { message: 'Antigravity upstream error', type: 'upstream_error', param: null, code: 'upstream_error' } }));
    } else {
      try { res.end(); } catch { /* already closed */ }
    }
  } finally {
    timeout.clear();
    res.off('close', onClose);
  }
}
