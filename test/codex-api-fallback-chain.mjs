#!/usr/bin/env node
// DARIO_CODEX_API_FALLBACK with a fallback chain that names a Claude model, and
// two ChatGPT seats.
//
// - A request the Claude pool may take still goes there, not to the paid API.
// - A GPT-only key (its allowlist leaves the Claude entry out) goes to the API.
// - A seat that is askable again is tried before the API, even while the
//   provider-wide cool-down set by the other seat's longer wait still runs.
//
// Hermetic: mkdtemp HOME, a stub ChatGPT backend that tells the seats apart by
// their bearer, a stub OpenAI API, Anthropic via fetchImpl.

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

const sse = (res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: {"type":"response.created","response":{"id":"resp_1"}}\n\n');
  res.write('data: {"type":"response.output_text.delta","delta":"ok"}\n\n');
  res.write('data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
  res.end();
};

// alpha asks for a 1 s wait while `alphaDown`, then serves; beta always asks for 120 s.
const seen = { alpha: 0, beta: 0, api: 0 };
let alphaDown = true;
const codexStub = createServer((req, res) => {
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [{ slug: SLUG, visibility: 'list' }] }));
    return;
  }
  if (req.url.startsWith('/responses')) {
    req.on('data', () => {});
    req.on('end', () => {
      const seat = req.headers['authorization'] === 'Bearer codex-at-alpha' ? 'alpha' : 'beta';
      seen[seat]++;
      if (seat === 'alpha' && !alphaDown) { sse(res); return; }
      res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': seat === 'alpha' ? '1' : '120' });
      res.end(JSON.stringify({ error: { message: 'usage limit reached', type: 'rate_limit_error' } }));
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

const apiStub = createServer((req, res) => {
  req.on('data', () => {});
  req.on('end', () => {
    seen.api++;
    if (req.url === '/v1/responses') { sse(res); return; }
    res.writeHead(404).end();
  });
});
await new Promise((r) => apiStub.listen(API_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-api-fallback-chain-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
process.env.DARIO_CODEX_API_FALLBACK = '10';
delete process.env.DARIO_POOL_FALLBACK;
delete process.env.DARIO_CODEX_ACCOUNT;

const SIX_HOURS = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: SIX_HOURS, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'codex-accounts'), { recursive: true });
for (const alias of ['alpha', 'beta']) {
  await writeFile(join(tmpHome, '.dario', 'codex-accounts', `${alias}.json`), JSON.stringify({
    alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt: SIX_HOURS,
  }));
}
await mkdir(join(tmpHome, '.dario', 'backends'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'backends', 'openai.json'), JSON.stringify({
  provider: 'openai', name: 'openai', apiKey: 'sk-test', baseUrl: `http://127.0.0.1:${API_PORT}/v1`,
}));

const { startProxy, encodeKeyModelsHeader } = await import('../dist/proxy.js');
let claudeCalls = 0;
const anthropicFetch = async (url) => {
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  claudeCalls++;
  return new Response(JSON.stringify({
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5',
    content: [{ type: 'text', text: 'from claude' }], stop_reason: 'end_turn', stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};
await startProxy({ port: PROXY_PORT, host: '127.0.0.1', verbose: false, noLiveCapture: true, passthrough: false, fetchImpl: anthropicFetch, poolFallbackModel: `${SLUG},claude-sonnet-5` });

const ask = async (keyModels) => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', ...(keyModels ? { 'x-dario-key-models': encodeKeyModelsHeader(keyModels) } : {}) },
    body: JSON.stringify({ model: SLUG, max_tokens: 16, messages: [{ role: 'user', content: `probe ${Math.random()}` }] }),
  });
  const text = await r.text().catch(() => '');
  return { status: r.status, via: r.headers.get('x-dario-api-fallback'), text };
};

header('a Claude target the request may use comes before the API');
{
  const r = await ask();
  check('both seats were asked', seen.alpha === 1 && seen.beta === 1, JSON.stringify(seen));
  check('the Claude pool served it', claudeCalls === 1 && r.status === 200 && r.via === null, JSON.stringify(r).slice(0, 200));
  check('the API was not called', seen.api === 0, String(seen.api));
}

header('a GPT-only key goes on to the API');
{
  const r = await ask(['gpt-*']);
  check('served by the API', r.status === 200 && r.via === 'openai-api' && seen.api === 1, JSON.stringify(r).slice(0, 200));
  check('the Claude pool was not asked', claudeCalls === 1, String(claudeCalls));
}

header('a seat askable again comes before the API');
{
  alphaDown = false;
  await new Promise((res) => setTimeout(res, 1500));
  const apiBefore = seen.api;
  const alphaBefore = seen.alpha;
  const r = await ask(['gpt-*']);
  check('alpha served it', r.status === 200 && r.via === null && seen.alpha === alphaBefore + 1, `${JSON.stringify(r).slice(0, 200)} ${JSON.stringify(seen)}`);
  check('the API was not called', seen.api === apiBefore, `${apiBefore} -> ${seen.api}`);
}

codexStub.close();
apiStub.close();
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
