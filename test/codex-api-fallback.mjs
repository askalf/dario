#!/usr/bin/env node
// DARIO_CODEX_API_FALLBACK: a GPT request every ChatGPT seat refuses goes on to
// the configured OpenAI API backend, under the same model name, up to the day's
// cap, and only when the request cannot fall back to the Claude pool.
//
// End to end through startProxy, asserted on observed traffic: which upstream
// saw the request, with which bearer and which headers. Hermetic: mkdtemp HOME
// with one codex seat and an openai backend file, a stub ChatGPT backend and a
// stub OpenAI API, Anthropic via fetchImpl. No network, no real credentials.

import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);

const CODEX_PORT = await freePort();
const API_PORT = await freePort();
const PROXY_PORT = await freePort();
const SLUG = 'gpt-5.6-sol';
const API_KEY = 'sk-test-api-fallback';

const seen = { seat: 0, seatAccountId: null, seatInstructions: undefined, api: [] };
const sse = (res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: {"type":"response.created","response":{"id":"resp_1"}}\n\n');
  res.write('data: {"type":"response.output_text.delta","delta":"ok"}\n\n');
  res.write('data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
  res.end();
};

// The one ChatGPT seat lists the model and refuses every request with a 429.
const codexStub = createServer((req, res) => {
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [{ slug: SLUG, visibility: 'list' }] }));
    return;
  }
  if (req.url.startsWith('/responses')) {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.seat++;
      seen.seatAccountId = req.headers['chatgpt-account-id'] ?? null;
      try { seen.seatInstructions = JSON.parse(raw).instructions; } catch { seen.seatInstructions = null; }
      res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '120' });
      res.end(JSON.stringify({ error: { message: 'usage limit reached', type: 'rate_limit_error' } }));
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

// The OpenAI API: records what it was sent and answers like /v1/responses.
const apiStub = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    let body = null;
    try { body = JSON.parse(raw); } catch { /* recorded as null */ }
    seen.api.push({
      url: req.url, auth: req.headers['authorization'],
      chatgptOnly: ['chatgpt-account-id', 'originator', 'openai-beta', 'session-id', 'thread-id', 'x-codex-routing-hint'].filter((h) => req.headers[h] !== undefined),
      model: body?.model, effort: body?.reasoning?.effort, stream: body?.stream, maxOut: body?.max_output_tokens,
      instructions: body?.instructions, first: Array.isArray(body?.input) ? body.input[0] : undefined,
      second: Array.isArray(body?.input) ? body.input[1] : undefined,
    });
    if (req.url === '/v1/responses') { sse(res); return; }
    res.writeHead(404).end();
  });
});
await new Promise((r) => apiStub.listen(API_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-api-fallback-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
process.env.DARIO_CODEX_API_FALLBACK = '7';
process.env.DARIO_LOG_FILE = join(tmpHome, 'requests.jsonl');
delete process.env.DARIO_CODEX_ACCOUNT;
delete process.env.DARIO_POOL_FALLBACK;

const SIX_HOURS = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: SIX_HOURS, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'codex-accounts'), { recursive: true });
// An ID token naming a ChatGPT account, so a header leaked from the seat onto the API leg would show.
const idToken = `x.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-seat' } })).toString('base64url')}.y`;
await writeFile(join(tmpHome, '.dario', 'codex-accounts', 'alpha.json'), JSON.stringify({
  alias: 'alpha', accessToken: 'codex-at-alpha', refreshToken: 'codex-rt-alpha', expiresAt: SIX_HOURS, idToken,
}));
await mkdir(join(tmpHome, '.dario', 'backends'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'backends', 'openai.json'), JSON.stringify({
  provider: 'openai', name: 'openai', apiKey: API_KEY, baseUrl: `http://127.0.0.1:${API_PORT}/v1`,
}));

const { startProxy } = await import('../dist/proxy.js');
let claudeCalls = 0;
const anthropicFetch = async (url) => {
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  claudeCalls++;
  return new Response(JSON.stringify({ error: { message: 'claude must not serve a GPT request here' } }), {
    status: 500, headers: { 'content-type': 'application/json' },
  });
};
await startProxy({ port: PROXY_PORT, host: '127.0.0.1', verbose: false, noLiveCapture: true, passthrough: false, fetchImpl: anthropicFetch });

let last = null;
const { encodeKeyModelsHeader } = await import('../dist/proxy.js');
const askMessages = async (keyModels, extra) => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(keyModels ? { 'x-dario-key-models': encodeKeyModelsHeader(keyModels) } : {}) },
    body: JSON.stringify({ model: SLUG, max_tokens: 16, messages: [{ role: 'user', content: `probe ${Math.random()}` }], ...extra }),
  });
  const text = await r.text().catch(() => '');
  last = { status: r.status, via: r.headers.get('x-dario-api-fallback'), marker: r.headers.get('x-dario-upstream-rejection'), text };
  return last;
};
const askResponses = async (extra) => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: SLUG, stream: true, input: [{ role: 'user', content: [{ type: 'input_text', text: `probe ${Math.random()}` }] }], ...extra }),
  });
  const text = await r.text().catch(() => '');
  last = { status: r.status, via: r.headers.get('x-dario-api-fallback'), text };
  return last;
};

header('a seat 429 is answered by the API backend in the same request');
{
  const r = await askMessages(undefined, { system: 'review rules' });
  const call = seen.api.at(-1);
  check('the client got a 200', r.status === 200, JSON.stringify(r).slice(0, 200));
  check('the seat was asked first', seen.seat === 1, String(seen.seat));
  check('the API backend served it at /v1/responses', seen.api.length === 1 && call?.url === '/v1/responses', JSON.stringify(seen.api));
  check('with the backend key as the bearer', call?.auth === `Bearer ${API_KEY}`, String(call?.auth));
  check('under the same model name, streamed', call?.model === SLUG && call?.stream === true, JSON.stringify(call));
  check('the seat was sent its ChatGPT account id (the fixture can show a leak)', seen.seatAccountId === 'acct-seat', String(seen.seatAccountId));
  check('with no ChatGPT-only header', call?.chatgptOnly.length === 0, JSON.stringify(call));
  check('keeping the client\'s output limit', call?.maxOut === 16, JSON.stringify(call));
  check('the seat was sent the system prompt as instructions', seen.seatInstructions === 'review rules', String(seen.seatInstructions));
  check('the API was sent no top-level instructions', call?.instructions === undefined, JSON.stringify(call));
  check('the API was sent the system prompt as the first input item, a developer message',
    call?.first?.type === 'message' && call?.first?.role === 'developer' && call?.first?.content === 'review rules', JSON.stringify(call?.first));
  check('followed by the client\'s own message', call?.second?.role === 'user' && JSON.stringify(call?.second?.content).includes('probe'), JSON.stringify(call?.second));
  check('the response names the fallback', r.via === 'openai-api', String(r.via));
  check('the answer text came through', r.text.includes('ok'), r.text.slice(0, 200));
  await new Promise((res) => setTimeout(res, 200));
  const rows = (await readFile(process.env.DARIO_LOG_FILE, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  const row = rows.find((x) => x.account === 'openai-api');
  check('the request log files it as metered API use', row?.claim === 'openai_api' && row?.bucket === 'api', JSON.stringify(row));
}

header('with the seat cooling, the next request goes straight to the API');
{
  const before = seen.seat;
  // High reasoning effort: the seats' translation adds 50000 tokens of headroom,
  // which must not reach the paid key.
  const r = await askMessages(undefined, { max_tokens: 1024, thinking: { type: 'enabled', budget_tokens: 20000 } });
  check('served', r.status === 200 && r.via === 'openai-api', JSON.stringify(r).slice(0, 200));
  check('the cooling seat was not asked again', seen.seat === before, `${before} -> ${seen.seat}`);
  check('with high reasoning effort, the client\'s output limit is kept', seen.api.at(-1)?.maxOut === 1024, JSON.stringify(seen.api.at(-1)));
}

header('a changed system prompt on the same conversation is logged as a changed prefix');
{
  const session = { metadata: { user_id: 'session-prefix-check' } };
  await askMessages(undefined, { ...session, system: 'rules one' });
  const r = await askMessages(undefined, { ...session, system: 'rules two' });
  check('both served by the API', r.status === 200 && r.via === 'openai-api', JSON.stringify(r).slice(0, 200));
  await new Promise((res) => setTimeout(res, 200));
  const rows = (await readFile(process.env.DARIO_LOG_FILE, 'utf8')).trim().split('\n').map((l) => JSON.parse(l))
    .filter((x) => x.account === 'openai-api');
  const [a, b] = rows.slice(-2);
  check('the two requests share a cache key', a?.cache_key && a.cache_key === b?.cache_key, JSON.stringify([a?.cache_key, b?.cache_key]));
  check('the second is logged with cache_prefix_changed', b?.cache_prefix_changed === true, JSON.stringify(b));
}

header('a stateless Responses-shape client is served the same way');
{
  const r = await askResponses({
    model: `${SLUG}:high`,
    store: false,
    tools: [{ type: 'function', name: 'look', parameters: { type: 'object', properties: {} } }],
    input: [
      { role: 'user', content: [{ type: 'input_text', text: 'look' }] },
      { type: 'function_call', call_id: 'call_1', name: 'look', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_1', output: 'nothing there' },
    ],
  });
  check('served by the API at /v1/responses', r.status === 200 && r.via === 'openai-api' && seen.api.at(-1)?.url === '/v1/responses', JSON.stringify(r).slice(0, 200));
  check('with the backend key', seen.api.at(-1)?.auth === `Bearer ${API_KEY}`, String(seen.api.at(-1)?.auth));
  check('under the listed model, with the effort the suffix named', seen.api.at(-1)?.model === SLUG && seen.api.at(-1)?.effort === 'high',
    JSON.stringify(seen.api.at(-1)));
}

header('a chat request keeps the effort its model suffix named');
{
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: `${SLUG}:high`, messages: [{ role: 'user', content: `probe ${Math.random()}` }] }),
  });
  await r.text();
  const call = seen.api.at(-1);
  check('served by the API under the listed model, with that effort', r.status === 200 && r.headers.get('x-dario-api-fallback') === 'openai-api'
    && call?.model === SLUG && call?.effort === 'high', JSON.stringify([r.status, call]));
}

header('a Responses request that may belong to a stored thread does not go to the API');
{
  const apiBefore = seen.api.length;
  const stored = await askResponses({});
  check('store left to the default: 429, no fallback', stored.status === 429 && stored.via === null, JSON.stringify(stored).slice(0, 200));
  const followUp = await askResponses({ store: false, previous_response_id: 'resp_1' });
  check('a follow-up naming previous_response_id: 429, no fallback', followUp.status === 429 && followUp.via === null, JSON.stringify(followUp).slice(0, 200));
  const conv = await askResponses({ store: false, conversation: 'conv_seat_1' });
  check('a request naming a conversation: 429, no fallback', conv.status === 429 && conv.via === null, JSON.stringify(conv).slice(0, 200));
  const fresh = { role: 'user', content: [{ type: 'input_text', text: 'and then?' }] };
  const byRef = await askResponses({ store: false, input: [{ type: 'item_reference', id: 'msg_seat_1' }, fresh] });
  check('an input item by reference: 429, no fallback', byRef.status === 429 && byRef.via === null, JSON.stringify(byRef).slice(0, 200));
  const idOnly = await askResponses({ store: false, input: [{ id: 'msg_seat_1' }, fresh] });
  check('an input item that is only an id: 429, no fallback', idOnly.status === 429 && idOnly.via === null, JSON.stringify(idOnly).slice(0, 200));
  const byFile = await askResponses({ store: false, input: [{ role: 'user', content: [{ type: 'input_text', text: 'see' }, { type: 'input_image', file_id: 'file_seat_1' }] }] });
  check('an image by file id: 429, no fallback', byFile.status === 429 && byFile.via === null, JSON.stringify(byFile).slice(0, 200));
  const cited = await askResponses({ store: false, input: [fresh, { role: 'assistant', content: [{ type: 'output_text', text: 'see the file', annotations: [{ type: 'file_citation', file_id: 'file_seat_1', index: 0 }] }] }, fresh] });
  check('a replayed answer citing a file: 429, no fallback', cited.status === 429 && cited.via === null, JSON.stringify(cited).slice(0, 200));
  const sealed = await askResponses({ store: false, input: [fresh, { type: 'reasoning', summary: [], encrypted_content: 'sealed-by-the-seat' }, fresh] });
  check('a reasoning item sealed by the seat: 429, no fallback', sealed.status === 429 && sealed.via === null, JSON.stringify(sealed).slice(0, 200));
  const vectors = await askResponses({ store: false, tools: [{ type: 'file_search', vector_store_ids: ['vs_seat_1'] }] });
  check('a tool bound to a vector store: 429, no fallback', vectors.status === 429 && vectors.via === null, JSON.stringify(vectors).slice(0, 200));
  // Takes no slot either: the cap check below counts on seven served requests.
  const unstreamed = await askResponses({ store: false, stream: undefined });
  check('stream not set: no fallback, no slot', unstreamed.via === null && unstreamed.status !== 200, JSON.stringify(unstreamed).slice(0, 200));
  check('the API was not called', seen.api.length === apiBefore, `${apiBefore} -> ${seen.api.length}`);
}

header('the key\'s allowlist is applied to the model the API would be sent');
{
  const apiBefore = seen.api.length;
  const refused = await askMessages(['gpt-other']);
  check('a list without the model: 429, no fallback', refused.status === 429 && refused.via === null, JSON.stringify(refused).slice(0, 200));
  check('and the API was not called', seen.api.length === apiBefore, `${apiBefore} -> ${seen.api.length}`);
  const allowed = await askMessages(['gpt-*']);
  check('a list that holds it: served by the API', allowed.status === 200 && allowed.via === 'openai-api', JSON.stringify(allowed).slice(0, 200));
}

header('the day\'s cap is a hard stop');
{
  const apiBefore = seen.api.length;
  const r = await askMessages();
  check('the 8th request past a cap of 7 is refused with 429', r.status === 429 && r.marker === 'all-providers-rate-limited', JSON.stringify(r).slice(0, 200));
  check('and the API was not called', seen.api.length === apiBefore, `${apiBefore} -> ${seen.api.length}`);
}

header('off (0) leaves the seats\' 429 as it was');
{
  process.env.DARIO_CODEX_API_FALLBACK = '0';
  const apiBefore = seen.api.length;
  const r = await askMessages();
  check('429, no fallback header', r.status === 429 && r.via === null, JSON.stringify(r).slice(0, 200));
  check('the API was not called', seen.api.length === apiBefore, `${apiBefore} -> ${seen.api.length}`);
}

check('the Claude pool never served a GPT request', claudeCalls === 0, String(claudeCalls));

codexStub.close();
apiStub.close();
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
