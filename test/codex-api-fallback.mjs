#!/usr/bin/env node
// DARIO_CODEX_API_FALLBACK: a GPT request every ChatGPT seat refuses goes on to
// the configured OpenAI API backend, under the same model name, up to the day's
// cap, and only when the request has no Claude target to fall back to.
//
// End to end through startProxy, asserted on observed traffic: which upstream
// saw the request, with which bearer and which headers. Hermetic: mkdtemp HOME
// with one codex seat and an openai backend file, a stub ChatGPT backend and a
// stub OpenAI API, Anthropic via fetchImpl. No network, no real credentials.

import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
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

const seen = { seat: 0, api: [] };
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
    req.on('data', () => {});
    req.on('end', () => {
      seen.seat++;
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
    seen.api.push({ url: req.url, auth: req.headers['authorization'], accountId: req.headers['chatgpt-account-id'], originator: req.headers['originator'], session: req.headers['session-id'], model: body?.model, stream: body?.stream });
    if (req.url === '/v1/responses') { sse(res); return; }
    res.writeHead(404).end();
  });
});
await new Promise((r) => apiStub.listen(API_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-api-fallback-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
process.env.DARIO_CODEX_API_FALLBACK = '3';
delete process.env.DARIO_CODEX_ACCOUNT;
delete process.env.DARIO_POOL_FALLBACK;

const SIX_HOURS = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: SIX_HOURS, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'codex-accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'codex-accounts', 'alpha.json'), JSON.stringify({
  alias: 'alpha', accessToken: 'codex-at-alpha', refreshToken: 'codex-rt-alpha', expiresAt: SIX_HOURS,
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
await startProxy({ port: PROXY_PORT, host: '127.0.0.1', verbose: false, passthrough: false, fetchImpl: anthropicFetch });

let last = null;
const askMessages = async () => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: SLUG, max_tokens: 16, messages: [{ role: 'user', content: `probe ${Math.random()}` }] }),
  });
  const text = await r.text().catch(() => '');
  last = { status: r.status, via: r.headers.get('x-dario-api-fallback'), marker: r.headers.get('x-dario-upstream-rejection'), text };
  return last;
};
const askResponses = async () => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: SLUG, stream: true, input: [{ role: 'user', content: [{ type: 'input_text', text: 'probe' }] }] }),
  });
  const text = await r.text().catch(() => '');
  last = { status: r.status, via: r.headers.get('x-dario-api-fallback'), text };
  return last;
};

header('a seat 429 is answered by the API backend in the same request');
{
  const r = await askMessages();
  const call = seen.api.at(-1);
  check('the client got a 200', r.status === 200, JSON.stringify(r).slice(0, 200));
  check('the seat was asked first', seen.seat === 1, String(seen.seat));
  check('the API backend served it at /v1/responses', seen.api.length === 1 && call?.url === '/v1/responses', JSON.stringify(seen.api));
  check('with the backend key as the bearer', call?.auth === `Bearer ${API_KEY}`, String(call?.auth));
  check('under the same model name, streamed', call?.model === SLUG && call?.stream === true, JSON.stringify(call));
  check('with no ChatGPT-only header', !call?.accountId && !call?.originator && !call?.session, JSON.stringify(call));
  check('the response names the fallback', r.via === 'openai-api', String(r.via));
  check('the answer text came through', r.text.includes('ok'), r.text.slice(0, 200));
}

header('with the seat cooling, the next request goes straight to the API');
{
  const before = seen.seat;
  const r = await askMessages();
  check('served', r.status === 200 && r.via === 'openai-api', JSON.stringify(r).slice(0, 200));
  check('the cooling seat was not asked again', seen.seat === before, `${before} -> ${seen.seat}`);
}

header('a Responses-shape client is served the same way');
{
  const r = await askResponses();
  check('served by the API at /v1/responses', r.status === 200 && r.via === 'openai-api' && seen.api.at(-1)?.url === '/v1/responses', JSON.stringify(r).slice(0, 200));
  check('with the backend key', seen.api.at(-1)?.auth === `Bearer ${API_KEY}`, String(seen.api.at(-1)?.auth));
}

header('the day\'s cap is a hard stop');
{
  const apiBefore = seen.api.length;
  const r = await askMessages();
  check('the 4th request past a cap of 3 is refused with 429', r.status === 429 && r.marker === 'all-providers-rate-limited', JSON.stringify(r).slice(0, 200));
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
