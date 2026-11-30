#!/usr/bin/env node
/**
 * test/grok-backend.mjs
 *
 * The Grok request path (dario#1959): what goes to api.x.ai for each client
 * shape, what comes back, how refusals are answered, and the routing decision
 * that sends a request there. No network: fetch is injected, and HOME is a
 * scratch directory for the one test that refreshes a stored sign-in.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'dario-grok-backend-'));
process.env.HOME = home;
process.env.USERPROFILE = home;

const {
  buildGrokHeaders, fetchGrokModels, getGrokModelSlugs, peekGrokModelSlugs, clearGrokModelCache, isGrokModel,
  grokResponsesBody, toGrokSupportedBody, GROK_SUPPORTED_FIELDS, GROK_API_BASE_URL,
  forwardToGrok, forwardResponsesToGrok, describeGrokRejection, upstreamErrorText, GrokHttpError,
} = await import('../dist/grok-backend.js');
const { saveGrokSignIn, _resetGrokAccountStateForTest } = await import('../dist/grok-account.js');
const { route, grokAdapter } = await import('../dist/provider-adapter.js');
const { effortForGrok } = await import('../dist/effort.js');
const { parseProviderPrefix } = await import('../dist/proxy.js');

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { console.log(`  ✅ ${label}`); pass++; }
  else { console.log(`  ❌ ${label}${detail !== undefined ? `: ${detail}` : ''}`); fail++; }
}
function header(label) {
  console.log(`\n${'='.repeat(70)}\n  ${label}\n${'='.repeat(70)}`);
}

const ACCOUNT = { accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() + 6 * 3_600_000, grantedAt: 1 };
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const sse = (events) => new Response(new ReadableStream({
  start(c) { c.enqueue(new TextEncoder().encode(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''))); c.close(); },
}), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });

function fakeRes() {
  return {
    statusCode: null, headers: null, chunks: [], ended: false, headersSent: false, listeners: {},
    writeHead(code, hdrs) { this.statusCode = code; this.headers = hdrs; this.headersSent = true; },
    write(s) { this.chunks.push(typeof s === 'string' ? s : new TextDecoder().decode(s)); return true; },
    end(s) { if (s !== undefined) this.chunks.push(s); this.ended = true; },
    on(ev, fn) { (this.listeners[ev] ||= []).push(fn); return this; },
    removeListener(ev, fn) { this.listeners[ev] = (this.listeners[ev] || []).filter((f) => f !== fn); return this; },
    get body() { return this.chunks.join(''); },
  };
}
/** An upstream that answers in turn and records every request. */
function upstream(answers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: init.body });
    const next = answers.shift();
    if (!next) throw new Error('no scripted answer left');
    return typeof next === 'function' ? next() : next;
  };
  return { fetchImpl, calls };
}
const opts = (extra = {}) => ({ corsOrigin: '*', securityHeaders: {}, upstreamTimeoutMs: 5000, verbose: false, ...extra });

const TEXT = [
  { type: 'response.created', response: { id: 'resp_1', model: 'grok-4.7' } },
  { type: 'response.output_text.delta', delta: 'Hel' },
  { type: 'response.output_text.delta', delta: 'lo' },
  { type: 'response.completed', response: { id: 'resp_1', model: 'grok-4.7', status: 'completed', output: [],
    usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 60 }, output_tokens_details: { reasoning_tokens: 5 } } } },
];

header('headers');
{
  const h = buildGrokHeaders('tok', 'text/event-stream');
  check('bearer, JSON body, SSE accept', h.Authorization === 'Bearer tok' && h['Content-Type'] === 'application/json' && h.Accept === 'text/event-stream');
  check('dario names itself', /^dario\//.test(h['User-Agent']));
  check('no Grok CLI identity headers', !Object.keys(h).some((k) => /^x-grok-|^x-xai-|^x-authenticateresponse$/i.test(k)));
  check('the base is api.x.ai, not the CLI host', GROK_API_BASE_URL === 'https://api.x.ai/v1');
}

header('model discovery');
{
  clearGrokModelCache();
  const { fetchImpl, calls } = upstream([json(200, { object: 'list', data: [{ id: 'grok-4.7' }, { id: 'grok-4.6' }, { id: 7 }] })]);
  const slugs = await getGrokModelSlugs(ACCOUNT, fetchImpl, 1000);
  check('GET /models with the sign-in\'s token', calls[0].url === `${GROK_API_BASE_URL}/models` && calls[0].headers.Authorization === 'Bearer at1');
  check('ids kept, junk dropped', JSON.stringify(slugs) === '["grok-4.7","grok-4.6"]');
  await getGrokModelSlugs(ACCOUNT, fetchImpl, 2000);
  check('cached', calls.length === 1);
  const fail1 = upstream([json(500, {})]);
  const kept = await getGrokModelSlugs(ACCOUNT, fail1.fetchImpl, 1000 + 11 * 60_000);
  check('an outage keeps the last list', JSON.stringify(kept) === '["grok-4.7","grok-4.6"]' && JSON.stringify(peekGrokModelSlugs()) === JSON.stringify(kept));
  const other = upstream([json(200, { data: [{ id: 'grok-4.5' }] })]);
  const fresh = await getGrokModelSlugs({ ...ACCOUNT, grantedAt: 2 }, other.fetchImpl, 1000 + 11 * 60_000 + 1);
  check('a new sign-in gets its own list', JSON.stringify(fresh) === '["grok-4.5"]');
  let err;
  try { await fetchGrokModels(ACCOUNT, upstream([json(403, { error: 'no subscription' })]).fetchImpl); } catch (e) { err = e; }
  check('a refusal carries status and body', err instanceof GrokHttpError && err.status === 403 && /no subscription/.test(err.detail));
  check('isGrokModel is case-insensitive and exact', isGrokModel('GROK-4.7', ['grok-4.7']) && !isGrokModel('grok-4', ['grok-4.7']) && !isGrokModel('', ['grok-4.7']));
}

header('request bodies');
{
  const anth = grokResponsesBody('anthropic', {
    model: 'grok-4.7', system: 'Be terse.', max_tokens: 1000,
    thinking: { type: 'enabled', budget_tokens: 20000 },
    tool_choice: { type: 'auto', disable_parallel_tool_use: true },
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ name: 't', description: 'd', input_schema: { type: 'object', properties: {} } }],
    metadata: { user_id: 'session-abc' },
  });
  check('Messages → Responses: instructions, input, function tools', anth.instructions === 'Be terse.' && Array.isArray(anth.input) && anth.tools[0].name === 't');
  check('stream forced, store false', anth.stream === true && anth.store === false);
  check('reasoning effort from the thinking budget, without a summary', anth.reasoning?.effort === 'high' && !('summary' in anth.reasoning), JSON.stringify(anth.reasoning));
  check('only allowlisted fields go out', Object.keys(anth).every((k) => GROK_SUPPORTED_FIELDS.includes(k)), Object.keys(anth).join(','));
  check('parallel_tool_calls and include are not sent', !('parallel_tool_calls' in anth) && !('include' in anth));
  check('a prompt cache key, derived from the Claude Code session', /^dario-[0-9a-f]{32}$/.test(anth.prompt_cache_key));
  const forced = grokResponsesBody('anthropic', { model: 'grok-4.7', max_tokens: 10, messages: [{ role: 'user', content: 'x' }] }, 'xhigh');
  check('a named effort wins', forced.reasoning?.effort === 'xhigh');

  const chat = grokResponsesBody('openai', {
    model: 'grok-4.7', messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }],
    temperature: 0.2, max_tokens: 50, seed: 7, n: 1, prompt_cache_key: 'mine',
  });
  check('Chat → Responses keeps temperature and max_output_tokens', chat.temperature === 0.2 && chat.max_output_tokens === 50 && chat.instructions === 'S');
  check('fields xAI has no use for are dropped', !('seed' in chat) && !('n' in chat));
  check('the client\'s own cache key is kept', chat.prompt_cache_key === 'mine');
  check('effort fills in when the client named none', grokResponsesBody('openai', { model: 'm', messages: [] }, 'low').reasoning?.effort === 'low');
  check('…and never overrides the client\'s', grokResponsesBody('openai', { model: 'm', messages: [], reasoning_effort: 'high' }, 'low').reasoning?.effort === 'high');
  check('toGrokSupportedBody drops unknown fields', JSON.stringify(toGrokSupportedBody({ model: 'm', service_tier: 'x' })) === '{"model":"m"}');
}

header('forwardToGrok: Anthropic shape');
{
  const { fetchImpl, calls } = upstream([sse(TEXT)]);
  const res = fakeRes();
  let outcome;
  await forwardToGrok(res, Buffer.from(JSON.stringify({ model: 'grok-4.7', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] })),
    ACCOUNT, 'anthropic', opts({ fetchImpl, onDone: (o) => { outcome = o; } }));
  check('POSTs api.x.ai /responses', calls[0].url === `${GROK_API_BASE_URL}/responses`);
  const msg = JSON.parse(res.body);
  check('a non-streaming client gets one Anthropic message', res.statusCode === 200 && msg.type === 'message' && msg.content[0].text === 'Hello', res.body.slice(0, 200));
  check('usage reported net of the cached prefix', outcome.status === 200 && outcome.inputTokens === 40 && outcome.cacheReadTokens === 60 && outcome.outputTokens === 20 && outcome.reasoningTokens === 5, JSON.stringify(outcome));
  check('timing headers are set', ['x-dario-queue-ms', 'x-dario-pacing-ms', 'x-dario-upstream-ttfb-ms', 'x-dario-prep-ms'].every((h) => res.headers[h] !== undefined), JSON.stringify(res.headers));
}
{
  const { fetchImpl } = upstream([sse(TEXT)]);
  const res = fakeRes();
  await forwardToGrok(res, Buffer.from(JSON.stringify({ model: 'grok-4.7', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'hi' }] })),
    ACCOUNT, 'anthropic', opts({ fetchImpl }));
  check('a streaming client gets Anthropic SSE', res.headers['Content-Type'] === 'text/event-stream'
    && res.body.includes('event: message_start') && res.body.includes('"text":"Hel"') && res.body.includes('event: message_stop') && res.ended);
}

header('forwardToGrok: Chat Completions shape');
{
  const { fetchImpl } = upstream([sse(TEXT)]);
  const res = fakeRes();
  await forwardToGrok(res, Buffer.from(JSON.stringify({ model: 'grok-4.7', stream: true, messages: [{ role: 'user', content: 'hi' }] })),
    ACCOUNT, 'openai', opts({ fetchImpl }));
  check('chat.completion.chunk frames, then [DONE]', res.body.includes('"object":"chat.completion.chunk"') && res.body.includes('"content":"Hel"') && res.body.trim().endsWith('data: [DONE]'));
}
{
  const failed = [{ type: 'response.failed', response: { status: 'failed', error: null } }];
  const { fetchImpl } = upstream([sse(failed)]);
  const res = fakeRes();
  await forwardToGrok(res, Buffer.from(JSON.stringify({ model: 'grok-4.7', messages: [{ role: 'user', content: 'hi' }] })), ACCOUNT, 'openai', opts({ fetchImpl }));
  check('a failed turn is a 502 naming xAI, not an empty success', res.statusCode === 502 && /xAI ended the response as failed/.test(res.body) && !/Codex/.test(res.body), res.body);
}

header('refusals');
{
  const { fetchImpl, calls } = upstream([json(403, { error: 'You have either run out of available resources or do not have an active Grok subscription' })]);
  const res = fakeRes();
  let outcome;
  await forwardToGrok(res, Buffer.from(JSON.stringify({ model: 'grok-4.7', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] })),
    ACCOUNT, 'anthropic', opts({ fetchImpl, onDone: (o) => { outcome = o; } }));
  const body = JSON.parse(res.body);
  check('a 403 is not refreshed or retried', calls.length === 1);
  check('…answered 403 permission_error with xAI\'s words and what they mean', res.statusCode === 403 && body.error.type === 'permission_error'
    && /active Grok subscription/.test(body.error.message) && /API key/.test(body.error.message));
  check('…and reported', outcome.status === 403);
}
{
  const { fetchImpl } = upstream([json(429, { error: 'weekly limit' }, { 'retry-after': '120' })]);
  const res = fakeRes();
  await forwardToGrok(res, Buffer.from(JSON.stringify({ model: 'grok-4.7', messages: [{ role: 'user', content: 'hi' }] })), ACCOUNT, 'openai', opts({ fetchImpl }));
  const body = JSON.parse(res.body);
  check('a 429 keeps its retry-after, in the OpenAI error shape', res.statusCode === 429 && res.headers['retry-after'] === '120' && body.error.type === 'rate_limit_error');
}
{
  _resetGrokAccountStateForTest();
  const stored = await saveGrokSignIn({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() + 6 * 3_600_000 }, { sleep: async () => {} });
  const { fetchImpl, calls } = upstream([
    json(401, { error: 'Invalid or expired credentials (auth_kind=bearer)' }),
    json(200, { access_token: 'at2', refresh_token: 'rt2', expires_in: 21600 }),
    sse(TEXT),
  ]);
  const res = fakeRes();
  await forwardToGrok(res, Buffer.from(JSON.stringify({ model: 'grok-4.7', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] })),
    stored, 'anthropic', opts({ fetchImpl, refreshDeps: { sleep: async () => {} } }));
  check('a 401 refreshes once and retries with the new token', calls.length === 3 && calls[1].url.endsWith('/oauth2/token') && calls[2].headers.Authorization === 'Bearer at2' && res.statusCode === 200);
}
{
  _resetGrokAccountStateForTest();
  const stored = await saveGrokSignIn({ accessToken: 'at1', refreshToken: 'rt1', expiresAt: Date.now() + 6 * 3_600_000 }, { sleep: async () => {} });
  const { fetchImpl, calls } = upstream([json(401, { error: 'Invalid or expired credentials' }), json(400, { error: 'invalid_grant' })]);
  const res = fakeRes();
  await forwardToGrok(res, Buffer.from(JSON.stringify({ model: 'grok-4.7', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] })),
    stored, 'anthropic', opts({ fetchImpl, refreshDeps: { sleep: async () => {} } }));
  check('a 401 the refresh cannot fix is a 503 naming `dario grok login`, marked as a credential rejection',
    calls.length === 2 && res.statusCode === 503 && res.headers['x-dario-upstream-rejection'] === 'credential_rejected' && /dario grok login/.test(res.body));
}
{
  const r = describeGrokRejection(402, '{"error":"You have run out of credits or need a Grok subscription. (type=personal-team-blocked:spending-limit)"}');
  check('402 explains the spending limit', r.status === 402 && /spending limit/.test(r.message) && /personal-team-blocked/.test(r.message));
  check('upstreamErrorText reads both error shapes and plain text',
    upstreamErrorText('{"error":{"message":"m1"}}') === 'm1' && upstreamErrorText('{"error":"m2"}') === 'm2' && upstreamErrorText(' plain\n text ') === 'plain text');
}

header('forwardResponsesToGrok: passthrough');
{
  const { fetchImpl, calls } = upstream([sse(TEXT)]);
  const res = fakeRes();
  let outcome;
  await forwardResponsesToGrok(res, { model: 'grok-4.7', stream: true, input: 'hi', previous_response_id: 'resp_0', seed: 1, service_tier: 'auto', include: ['reasoning.encrypted_content'] },
    ACCOUNT, opts({ fetchImpl, effort: 'low', onDone: (o) => { outcome = o; } }));
  const sent = JSON.parse(calls[0].body);
  check('the client\'s body goes as written, stateful fields included', sent.previous_response_id === 'resp_0' && JSON.stringify(sent.include) === '["reasoning.encrypted_content"]');
  check('OpenAI-only fields are dropped', !('seed' in sent) && !('service_tier' in sent));
  check('the effort fills in', sent.reasoning?.effort === 'low');
  check('the stream comes back byte for byte', res.body.includes('"response.output_text.delta"') && res.body.includes('"response.completed"') && res.ended);
  check('usage read off the terminal event', outcome.inputTokens === 40 && outcome.cacheReadTokens === 60 && outcome.stream === true);
}
{
  const { fetchImpl, calls } = upstream([json(200, { id: 'resp_2', object: 'response', output: [], usage: { input_tokens: 7, output_tokens: 3 } })]);
  const res = fakeRes();
  let outcome;
  await forwardResponsesToGrok(res, { model: 'grok-4.7', input: 'hi' }, ACCOUNT, opts({ fetchImpl, onDone: (o) => { outcome = o; } }));
  check('a non-streaming request is answered as one body', calls[0].headers.Accept === 'application/json' && res.statusCode === 200 && JSON.parse(res.body).id === 'resp_2');
  check('…with its usage reported', outcome.inputTokens === 7 && outcome.outputTokens === 3 && outcome.stream === false);
}

header('routing');
{
  const base = { isOpenAIPath: false, model: 'grok-4.7', forcedProvider: null, hasOpenAIBackend: false, hasCodexAccount: false, codexModels: [],
    hasGrokAccount: true, grokModels: ['grok-4.7'], poolFallbackModel: null, poolSize: 1 };
  check('a listed model routes to grok on the Messages path', route(base).provider === 'grok');
  check('…and on the chat path', route({ ...base, isOpenAIPath: true }).provider === 'grok');
  check('an unlisted model does not', route({ ...base, model: 'claude-opus-4-8' }).provider === 'claude');
  check('a grok: prefix routes an unlisted model', route({ ...base, model: 'grok-5', forcedProvider: 'grok' }).provider === 'grok');
  check('no sign-in, no claim', route({ ...base, hasGrokAccount: false }).provider === 'claude');
  check('a request forced elsewhere is not claimed', !grokAdapter.claimsPrimary({ ...base, forcedProvider: 'claude' }));
  check('a listed Grok model beats an API-key backend', route({ ...base, isOpenAIPath: true, hasOpenAIBackend: true, forcedProvider: null }).provider === 'grok');
  check('a codex prefix is not taken by grok', route({ ...base, forcedProvider: 'codex', hasCodexAccount: true, codexModels: [] }).provider === 'codex');
  check('grok: and xai: prefixes', parseProviderPrefix('grok:grok-4.7')?.provider === 'grok' && parseProviderPrefix('xai:grok-4.7')?.provider === 'grok'
    && parseProviderPrefix('xai:grok-4.7')?.model === 'grok-4.7');
  check('effort onto Grok levels', effortForGrok('max') === 'xhigh' && effortForGrok('ultracode') === 'xhigh' && effortForGrok('medium') === 'medium' && effortForGrok('client') === undefined);
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
