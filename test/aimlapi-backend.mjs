#!/usr/bin/env node
// AI/ML API preset: CLI persistence, prefix routing and real proxy dispatch with an offline fetch boundary.
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv } from './helpers/offline-proxy.mjs';

isolateProxyEnv();

const testHome = await mkdtemp(join(tmpdir(), 'dario-aimlapi-'));
process.env.HOME = testHome;
process.env.USERPROFILE = testHome;
process.env.DARIO_LEDGER_PATH = join(testHome, 'ledger.json');
process.env.DARIO_CODEX_USAGE_POLL_MS = '0';
process.env.DARIO_NO_BUN = '1';
const AIMLAPI = 'https://api.aimlapi.com/v1';
const realFetch = globalThis.fetch;
const captured = [];
// When set, a request to the AI/ML API host is answered by this local URL instead,
// so the redirect case runs through the real fetch with the real request headers.
let redirectVia = null;
const responseText = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n';
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1:') || u.startsWith('http://localhost:')) return realFetch(url, init);
  if (u.endsWith('/chat/completions')) {
    captured.push({ url: u, headers: init.headers, body: JSON.parse(Buffer.from(init.body).toString()) });
    if (redirectVia && u.startsWith(`${AIMLAPI}/`)) return realFetch(redirectVia, init);
    return new Response(responseText, { headers: { 'content-type': 'text/event-stream' } });
  }
  throw new Error(`Unexpected external request: ${url}`);
};
const { saveBackend, removeBackend, defaultBackendBaseUrl } = await import('../dist/openai-backend.js');
const { startProxy, parseProviderPrefix } = await import('../dist/proxy.js');
const servers = [];
const start = async (opts = {}) => {
  const port = await freePort();
  const server = await startProxy({ port, host: '127.0.0.1', noClaudeAuth: true, ...opts, noLiveCapture: true });
  servers.push(server);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { await realFetch(`${base}/health`); return base; } catch { await new Promise(r => setTimeout(r, 20)); }
  }
  throw new Error('Proxy failed to listen');
};
const post = (base, body) => realFetch(`${base}/v1/chat/completions`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const messages = [{ role: 'user', content: 'hi' }];
const tools = [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }];
const locals = [];
try {
  // Preset URL and prefix.
  assert.equal(defaultBackendBaseUrl('aimlapi'), AIMLAPI);
  assert.equal(defaultBackendBaseUrl('AIMLAPI'), AIMLAPI);
  assert.equal(defaultBackendBaseUrl('openai'), 'https://api.openai.com/v1', 'other names keep their default');
  const prefixed = parseProviderPrefix('aimlapi:openai/gpt-5-mini');
  assert.equal(prefixed?.provider, 'openai');
  assert.equal(prefixed?.model, 'openai/gpt-5-mini', 'vendor/model ids keep their slash');
  assert.equal(parseProviderPrefix('aimlapi:'), null);

  // `dario backend add aimlapi` stores the preset URL.
  execFileSync(process.execPath, ['dist/cli.js', 'backend', 'add', 'aimlapi', '--key=fixture-key'], { env: process.env });
  const saved = JSON.parse(await readFile(join(testHome, '.dario', 'backends', 'aimlapi.json'), 'utf8'));
  assert.equal(saved.baseUrl, AIMLAPI);
  assert.equal(saved.provider, 'openai');

  // Real dispatch: prefix stripped, key on the exact AI/ML API host, body otherwise untouched.
  const base = await start();
  const body = { model: 'aimlapi:openai/gpt-5-mini', messages, stream: true, tools };
  const res = await post(base, body);
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(await res.text(), responseText);
  const sent = captured.at(-1);
  assert.equal(sent.url, `${AIMLAPI}/chat/completions`);
  assert.equal(new URL(sent.url).host, 'api.aimlapi.com');
  assert.equal(sent.headers.Authorization, 'Bearer fixture-key');
  // A metered stream is asked for its usage (docs/routing.md, "What a backend costs").
  assert.deepEqual(sent.body, { ...body, model: 'openai/gpt-5-mini', stream_options: { include_usage: true } });

  // A redirect to another origin does not carry the key.
  const seen = [];
  const foreignPort = await freePort();
  const foreign = createServer((req, r) => {
    seen.push(req.headers);
    req.resume();
    req.on('end', () => { r.writeHead(200, { 'content-type': 'text/event-stream' }); r.end(responseText); });
  });
  await new Promise(r => foreign.listen(foreignPort, 'localhost', r));
  locals.push(foreign);
  const hopPort = await freePort();
  let hopStatus = 307;
  const hop = createServer((req, r) => {
    req.resume();
    req.on('end', () => { r.writeHead(hopStatus, { location: `http://localhost:${foreignPort}/v1/chat/completions` }); r.end(); });
  });
  await new Promise(r => hop.listen(hopPort, '127.0.0.1', r));
  locals.push(hop);
  redirectVia = `http://127.0.0.1:${hopPort}/v1/chat/completions`;
  // 307 replays the POST body where the runtime supports it; either way the key stays behind.
  const replay = await post(base, { model: 'aimlapi:openai/gpt-5-mini', messages });
  await replay.text();
  assert.equal(seen.some(h => h.authorization !== undefined || JSON.stringify(h).includes('fixture-key')), false, 'a 307 to another origin does not carry the key');
  seen.length = 0;
  // 302 is followed as a GET: the other host is reached, without the key.
  hopStatus = 302;
  const redirected = await post(base, { model: 'aimlapi:openai/gpt-5-mini', messages });
  await redirected.text();
  redirectVia = null;
  assert.equal(seen.length, 1, 'redirect target was reached');
  assert.equal(seen[0].authorization, undefined, 'Authorization is dropped on a cross-origin redirect');
  assert.equal(JSON.stringify(seen[0]).includes('fixture-key'), false, 'the key reaches no other host');
  await removeBackend('aimlapi');

  // Another configured backend is unchanged: its key never goes to AI/ML API.
  await saveBackend({ provider: 'openai', name: 'openrouter', apiKey: 'other-key', baseUrl: 'https://openrouter.ai/api/v1' });
  const otherBase = await start();
  const other = await post(otherBase, { model: 'aimlapi:openai/gpt-5-mini', messages });
  await other.text();
  const otherSent = captured.at(-1);
  assert.equal(otherSent.url, 'https://openrouter.ai/api/v1/chat/completions', 'the only saved backend takes every compatible prefix');
  assert.equal(captured.filter(c => c.headers.Authorization === 'Bearer other-key' && c.url.startsWith(AIMLAPI)).length, 0);
  await removeBackend('openrouter');

  // --base-url still wins over the preset.
  execFileSync(process.execPath, ['dist/cli.js', 'backend', 'add', 'aimlapi', '--key=fixture-key', '--base-url=https://gateway.example.invalid/v1'], { env: process.env });
  const custom = JSON.parse(await readFile(join(testHome, '.dario', 'backends', 'aimlapi.json'), 'utf8'));
  assert.equal(custom.baseUrl, 'https://gateway.example.invalid/v1');
  await removeBackend('aimlapi');
  console.log('AI/ML API preset, prefix, dispatch, redirect and other-backend checks passed');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const server of servers) server?.close?.();
  for (const s of locals) s.close();
  globalThis.fetch = realFetch;
}
process.exit(process.exitCode ?? 0);
