/**
 * OpenAI-compatible backend.
 *
 * When `dario backend add openai --key=sk-...` has been run, requests to
 * `/v1/chat/completions` with a GPT-style model name are forwarded to the
 * configured OpenAI-compat endpoint instead of being routed through the
 * Claude template path. The Claude backend is unchanged.
 *
 * The `--base-url` flag is accepted so the same command works for any
 * OpenAI-compatible provider (OpenAI, OpenRouter, Groq, LiteLLM, a local
 * Ollama exposing OpenAI compat, etc.). Every saved backend is live at once:
 * `<name>:<model>` names the one a request goes to (backendForPrefix).
 */
import { readFile, writeFile, mkdir, unlink, readdir } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { chunksUntil, textUntil, upstreamDeadline } from './upstream-deadline.js';
import { withoutCreditsEntries } from './credits-rung.js';
import type { ModelAllows } from './claude-model.js';
import { keyAllowsModel } from './keys.js';
import { ANY_MODEL, sameModel, ReplyMeter, askForUsage, outcomeOf, type BackendOutcome, type BackendPrice } from './backend-meter.js';
import { presetBaseUrl, catalogPresetForUrl, presetNameOf, PROVIDER_PREFIXES, RESERVED_PREFIXES, type ProviderRoute, type BackendPreset, type PresetCatalog } from './backend-presets.js';

const DARIO_DIR = join(homedir(), '.dario');
const BACKENDS_DIR = join(DARIO_DIR, 'backends');

/** The base URL `dario backend add <name>` saves when none is given (src/backend-presets.ts). */
export function defaultBackendBaseUrl(name: string): string {
  return presetBaseUrl(name);
}

/** Only a preset's direct endpoints imply its catalog; custom gateways stay explicit. */
export function catalogPresetFor(backend: BackendCredentials | null): (BackendPreset & { catalog: PresetCatalog }) | null {
  if (backend?.provider !== 'openai') return null;
  return catalogPresetForUrl(backend.baseUrl);
}

/**
 * Normalize a caller-supplied backend name into a filesystem-safe leaf.
 * Strips any directory component and rejects names outside the allowed
 * charset. Defense in depth — CLI input is already constrained.
 */
function safeBackendPath(name: string): string | null {
  if (typeof name !== 'string' || name.length === 0) return null;
  const leaf = basename(name);
  if (leaf !== name) return null;
  if (leaf === '.' || leaf === '..') return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9_\-.]{0,63}$/.test(leaf)) return null;
  return join(BACKENDS_DIR, `${leaf}.json`);
}

export interface BackendCredentials {
  provider: string;      // "openai"
  name: string;          // "openai", "groq", "openrouter", etc.
  apiKey: string;
  baseUrl: string;       // "https://api.openai.com/v1"
  /** What it charges, by model id, `*` for every other one (`dario backend price`). */
  prices?: Record<string, BackendPrice>;
}

async function ensureDir(): Promise<void> {
  await mkdir(BACKENDS_DIR, { recursive: true, mode: 0o700 });
}

export async function listBackends(): Promise<BackendCredentials[]> {
  try {
    await ensureDir();
    const files = await readdir(BACKENDS_DIR);
    const jsonFiles = files.filter(f => f.endsWith('.json'));
    const results: BackendCredentials[] = [];
    for (const f of jsonFiles) {
      try {
        const raw = await readFile(join(BACKENDS_DIR, f), 'utf-8');
        results.push(JSON.parse(raw) as BackendCredentials);
      } catch { /* skip unreadable */ }
    }
    return results;
  } catch {
    return [];
  }
}

export async function saveBackend(creds: BackendCredentials): Promise<void> {
  const path = safeBackendPath(creds.name);
  if (!path) throw new Error(`invalid backend name: ${creds.name}`);
  await ensureDir();
  await writeFile(path, JSON.stringify(creds, null, 2), { mode: 0o600 });
}

/**
 * Saves what a backend charges for `model`, as the backend knows it, or with null forgets it. Says
 * whether there was a price before; null when no such backend is saved.
 */
export async function setBackendPrice(name: string, price: BackendPrice | null, model: string = ANY_MODEL): Promise<{ had: boolean } | null> {
  const creds = (await listBackends()).find((b) => b.name === name);
  if (!creds) return null;
  const saved = Object.entries(creds.prices ?? {});
  const prices = saved.filter(([id]) => !sameModel(id, model));
  const had = prices.length < saved.length;
  if (price) prices.push([model, price]);
  await saveBackend({ ...creds, prices: prices.length > 0 ? Object.fromEntries(prices) : undefined });
  return { had };
}

export async function removeBackend(name: string): Promise<boolean> {
  const path = safeBackendPath(name);
  if (!path) return false;
  try {
    await unlink(path);
    return true;
  } catch {
    return false;
  }
}

/** The saved OpenAI-compatible backends. */
export async function listCompatBackends(): Promise<BackendCredentials[]> {
  return (await listBackends()).filter((b) => b.provider === 'openai');
}

/** The only backend saved, or with several the one that is OpenAI; null when neither is there. */
export async function getOpenAIBackend(): Promise<BackendCredentials | null> {
  return backendForPrefix('openai', await listCompatBackends());
}

const savedName = (b: BackendCredentials): string => String(b.name ?? '').toLowerCase();
const only = (found: BackendCredentials[]): BackendCredentials | null => (found.length === 1 ? found[0]! : null);

/**
 * `<prefix>:<model>` taken apart, or null when the name carries no prefix: one of dario's own, a
 * preset's, or the name of a saved backend.
 */
export function parseProviderPrefix(model: string, backends: readonly BackendCredentials[] = []): { provider: ProviderRoute; model: string } | null {
  const idx = model.indexOf(':');
  if (idx <= 0) return null;
  const prefix = model.slice(0, idx).toLowerCase();
  // Own keys only: PROVIDER_PREFIXES is a plain object, so `__proto__:x` or `constructor:x` would
  // otherwise read Object.prototype's members as a provider (found by fuzz/reject_parsers.fuzz.js).
  const provider = Object.hasOwn(PROVIDER_PREFIXES, prefix) ? PROVIDER_PREFIXES[prefix]
    : !RESERVED_PREFIXES.has(prefix) && backends.some((b) => savedName(b) === prefix) ? 'openai' : undefined;
  if (!provider) return null;
  const stripped = model.slice(idx + 1);
  if (!stripped) return null;
  return { provider, model: stripped };
}

/**
 * The saved backend a `<prefix>:` names, or null when it names none or two: the one saved under
 * that name, else the one that is that provider under another name, by region or base URL
 * (`minimax:` finds `minimax-cn`). The caller refuses on null: a prompt and a key never go to a
 * backend the request did not name.
 */
export function backendNamed(prefix: string, saved: readonly BackendCredentials[]): BackendCredentials | null {
  const p = prefix.toLowerCase();
  const named = saved.filter((b) => savedName(b) === p);
  if (named.length > 0) return only(named);
  return only(saved.filter((b) => presetNameOf(savedName(b), String(b.baseUrl ?? '')) === p));
}

/**
 * The backend a `<prefix>:` reaches on /v1/chat/completions: as backendNamed, except that a single
 * saved backend takes every compatible prefix there, as it did while only one could be used.
 */
export function backendForPrefix(prefix: string, saved: readonly BackendCredentials[]): BackendCredentials | null {
  return saved.length === 1 ? saved[0]! : backendNamed(prefix, saved);
}

/**
 * The prefix that reaches `backend` on every endpoint, or null: the name it is saved under, else
 * its provider's. A name of dario's own (`claude`) leads elsewhere, and one saved twice nowhere.
 */
export function prefixOf(backend: BackendCredentials, saved: readonly BackendCredentials[]): string | null {
  const names = [savedName(backend), presetNameOf(savedName(backend), String(backend.baseUrl ?? ''))];
  return names.find((p) => p !== null && parseProviderPrefix(`${p}:m`, saved)?.provider === 'openai' && backendNamed(p, saved) === backend) ?? null;
}

/** The saved backends a request can reach: a single one takes the names without a prefix too. */
export function reachableBackends(saved: readonly BackendCredentials[]): BackendCredentials[] {
  return saved.filter((b) => saved.length === 1 || prefixOf(b, saved) !== null);
}

/**
 * The saved backend a model name without a prefix goes to, or null: the only one saved, or with
 * several the one whose preset lists the model, or the one that is OpenAI for an OpenAI name.
 */
export function backendForBareModel(model: string, saved: readonly BackendCredentials[]): BackendCredentials | null {
  if (saved.length === 1) return saved[0]!;
  const listing = saved.filter((b) => catalogPresetFor(b)?.catalog.bareModel?.test(model));
  if (listing.length > 0) return only(listing);
  return isOpenAIModel(model) ? backendForPrefix('openai', saved) : null;
}

/** The API-key rung of a fallback chain: the entry it serves, its backend, and the model that is asked for. */
export interface ApiKeyRung { entry: string; backend: BackendCredentials; model: string }

/**
 * The API-key rung of a chain, or null: the first entry with a backend prefix, else the first
 * without one, that settles on one saved backend and that `allows` (a named key's model list)
 * admits. An entry that names a backend is meant for this rung; one that names none is first of
 * all a model for a plan. `usable` passes over a backend that cannot take the request.
 */
export function apiKeyRung(
  chain: readonly string[], saved: readonly BackendCredentials[], allows?: ModelAllows,
  usable: (backend: BackendCredentials, model: string) => boolean = () => true,
): ApiKeyRung | null {
  const rungs = withoutCreditsEntries(chain).map((entry) => {
    const prefix = parseProviderPrefix(entry, saved);
    return prefix?.provider === 'openai'
      ? { entry, named: true, model: prefix.model, backend: backendForPrefix(entry.slice(0, entry.indexOf(':')), saved) }
      : { entry, named: false, model: entry, backend: backendForBareModel(entry, saved) };
  }).filter((r) => r.backend !== null && (!allows || allows(r.model)) && usable(r.backend, r.model));
  const found = rungs.find((r) => r.named) ?? rungs[0];
  return found ? { entry: found.entry, backend: found.backend!, model: found.model } : null;
}

/**
 * Whether a key's model list admits `model`, the request's own, as the client wrote it. For
 * `<saved name>:<model>` each entry is asked by itself: one that spells the name out
 * (`claude-desk:*`) about the whole, any other about the model the backend is asked for. So a key
 * held to `claude-*` is not let into a backend saved as `claude-desk`. dario's own and the
 * presets' prefixes are matched as written, as they always were.
 */
export function listAdmits(list: readonly string[], model: string, saved: readonly BackendCredentials[]): boolean {
  const prefix = model.slice(0, Math.max(0, model.indexOf(':'))).toLowerCase();
  const named = prefix === '' || Object.hasOwn(PROVIDER_PREFIXES, prefix) ? null : parseProviderPrefix(model, saved);
  return list.some((entry) => keyAllowsModel({ models: [entry] }, named === null || entry.toLowerCase().startsWith(`${prefix}:`) ? model : named.model));
}

/** Why a request that settles on no saved backend is refused, for the client to act on. */
export function noBackendMessage(model: string, saved: readonly BackendCredentials[]): string {
  return `"${model}" does not settle on ${saved.length === 1 ? 'the saved API-key backend' : `one of the ${saved.length} saved API-key backends`}; put the backend's name before the model, as in `
    + `${saved.map((b) => `"${b.name}:<model>"`).join(' or ')}`;
}

// Model names that should route to the OpenAI backend when one is configured.
// Deliberately narrow — OpenAI and reasoning-series only. Custom GPT-shaped
// names from other providers (llama-*, mixtral-*) don't match by default;
// users pass them through as-is on the OpenAI-compat endpoint and they'll
// reach the configured baseUrl, which is correct for OpenRouter/Groq/etc.
const OPENAI_MODEL_PATTERNS = [
  /^gpt-/i,
  /^o1-/i,
  /^o3-/i,
  /^o4-/i,
  /^chatgpt-/i,
  /^text-davinci/i,
  /^text-embedding-/i,
];

export function isOpenAIModel(model: string): boolean {
  return OPENAI_MODEL_PATTERNS.some(p => p.test(model));
}

/**
 * Models that refused `stream_options`, each with its backend's URL: a gateway has models that take
 * the field beside one that does not. A stream from one of these is metered from what its chunks say,
 * or estimated. The client writes the names, so the set has an end; a model past it is asked each time.
 */
const WITHOUT_STREAM_OPTIONS = new Set<string>();
const MOST_REMEMBERED = 1000;
const LONGEST_REMEMBERED = 500;

/**
 * Sends a request dario added `stream_options` to, and once more without it when the backend
 * refuses the field. It refuses before it generates, so nothing is paid for twice.
 */
export async function sendAskingForUsage(target: string, model: string, asking: boolean, signal: AbortSignal, send: (ask: boolean) => Promise<Response>): Promise<{ upstream: Response; asked: boolean }> {
  const pair = `${target} ${model}`;
  const ask = asking && !WITHOUT_STREAM_OPTIONS.has(pair);
  const upstream = await send(ask);
  if (!ask || (upstream.status !== 400 && upstream.status !== 422)) return { upstream, asked: ask };
  const said = await textUntil(signal, upstream);
  if (said.includes('stream_options')) {
    const again = await send(false);
    // Only a model that takes the request without the field was refusing the field.
    if (again.ok && pair.length <= LONGEST_REMEMBERED && WITHOUT_STREAM_OPTIONS.size < MOST_REMEMBERED) WITHOUT_STREAM_OPTIONS.add(pair);
    return { upstream: again, asked: false };
  }
  return { upstream: new Response(said, { status: upstream.status, headers: upstream.headers }), asked: ask };
}

/**
 * Forward a client request to the configured OpenAI-compat backend.
 * Pass-through: the client is already speaking OpenAI format, we just swap
 * the API key and the target URL. No template, no identity, no scrubbing.
 *
 * With `onDone` the request is metered: a stream that does not ask for its
 * usage is sent with `stream_options.include_usage`, and the chunk that adds
 * is kept from the client. Nothing else of the reply changes.
 *
 * `toTheEnd` is for a key with a budget: what an answer cost is known at its end,
 * and a client that hangs up just before would have it for the price of the prompt.
 */
export async function forwardToOpenAI(
  req: IncomingMessage,
  res: ServerResponse,
  body: Buffer,
  backend: BackendCredentials,
  corsOrigin: string,
  securityHeaders: Record<string, string>,
  upstreamTimeoutMs: number,
  verbose: boolean,
  subscription: boolean = false,
  extraHeaders: Record<string, string> = {},
  onDone?: (outcome: BackendOutcome) => void,
  toTheEnd = false,
): Promise<void> {
  const target = `${backend.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const clientBeta = req.headers['anthropic-beta'];

  // Headers: drop anything Anthropic-specific, keep only the essentials
  // OpenAI-compat endpoints care about. Streaming is driven by the body, not
  // a header, so we don't need to parse it here.
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${backend.apiKey}`,
    'Accept': req.headers.accept?.toString() ?? 'application/json',
  };
  // Some openai-compat providers (OpenRouter) want their own custom headers
  // for attribution. If the client sent an x-title or http-referer, forward
  // those through so the upstream provider sees them.
  // A subscription route (`subscription` true, the Grok account) forwards none of these three.
  // The client's Accept, above, still goes through.
  for (const h of subscription ? [] : ['x-title', 'http-referer', 'x-openrouter-app']) {
    const v = req.headers[h];
    if (typeof v === 'string') headers[h] = v;
  }
  // Drop Anthropic-specific headers entirely
  void clientBeta;
  Object.assign(headers, extraHeaders);

  const abort = new AbortController();
  // Caps the wait until headers, then the gap between chunks of a 2xx body.
  const timeout = upstreamDeadline(upstreamTimeoutMs, () => abort.abort());
  // A client that leaves stops the generation, as on the Claude and ChatGPT routes: nobody
  // reads the rest, and this backend bills for it. With `toTheEnd` the answer is read to its
  // end all the same, once the backend has the request. The client may have left before this
  // point, and then no 'close' is coming.
  const meter = new ReplyMeter(false);
  let clientGone = false;
  const onClientClose = (): void => {
    if (res.writableEnded) return;
    clientGone = true;
    if (!toTheEnd || !meter.billed(true)) abort.abort();
  };
  res.on('close', onClientClose);
  if (res.destroyed) onClientClose();

  // The route that meters has parsed this body to pick the backend.
  const sent = onDone ? JSON.parse(body.toString()) as Record<string, unknown> : {};
  const withUsage = askForUsage(sent);
  const startedAt = Date.now();
  let ttfbMs = 0;
  let status = 502;

  try {
    if (verbose) {
      console.log(`[dario] → openai backend ${backend.name}: ${target}`);
    }
    const { upstream, asked } = await sendAskingForUsage(target, String(sent.model), withUsage !== null, abort.signal, (ask) => meter.send(abort, () => clientGone, () => fetch(target, {
      method: 'POST',
      headers,
      body: body.length > 0 ? new Uint8Array(ask ? withUsage! : body) : undefined,
      signal: abort.signal,
      // A subscription route does not repeat the conversation at an address its upstream redirects to.
      ...(subscription ? { redirect: 'error' as const } : {}),
    })));
    ttfbMs = Date.now() - startedAt;
    meter.hideUsage = asked;

    const respHeaders: Record<string, string> = {
      'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
      'Access-Control-Allow-Origin': corsOrigin,
      ...securityHeaders,
    };
    // Forward rate-limit + request-id headers from the upstream
    for (const [key, value] of upstream.headers.entries()) {
      if (
        key.startsWith('x-ratelimit') ||
        key.startsWith('openai-') ||
        key === 'request-id' ||
        key === 'x-request-id'
      ) {
        respHeaders[key] = value;
      }
    }

    res.writeHead(upstream.status, respHeaders);

    if (upstream.body) {
      if (upstream.ok) timeout.streaming();
      const metered = onDone !== undefined && upstream.ok;
      const sse = (upstream.headers.get('content-type') ?? '').toLowerCase().includes('text/event-stream');
      for await (const value of chunksUntil(abort.signal, upstream)) {
        timeout.touch();
        let bytes: Buffer = Buffer.from(value);
        if (metered && sse) bytes = meter.stream(bytes);
        else if (metered) meter.part(bytes);
        if (clientGone && !toTheEnd) break;
        if (bytes.length > 0 && !clientGone) res.write(bytes);
      }
      if (metered && sse) {
        const rest = meter.streamEnd();
        if (rest.length > 0 && !clientGone) res.write(rest);
      }
    }
    status = upstream.status;
    res.end();
  } catch (err) {
    timeout.clear();
    if (clientGone) {
      if (verbose) console.log(`[dario] openai backend (${backend.name}): the client left, upstream aborted`);
      return;
    }
    // Log error details server-side only. Responding with err.message
    // exposes internal stack / path / module information (CodeQL
    // js/stack-trace-exposure). The client gets a generic 502.
    const detail = err instanceof Error ? err.message : String(err);
    if (verbose) console.error(`[dario] openai backend (${backend.name}) error: ${detail}`);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json', ...securityHeaders });
      res.end(JSON.stringify({
        error: 'Upstream OpenAI-compat backend error',
        backend: backend.name,
      }));
    } else {
      try { res.end(); } catch { /* already closed */ }
    }
    return;
  } finally {
    timeout.clear();
    res.removeListener('close', onClientClose);
    onDone?.(outcomeOf(backend, sent, meter, abort.signal.aborted, { status: clientGone ? 499 : status, ttfbMs, ms: Date.now() - startedAt }));
  }
}
