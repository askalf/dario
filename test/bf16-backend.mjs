#!/usr/bin/env node
// bf16.ai preset: CLI persistence, prefix routing and real proxy dispatch with an offline fetch boundary.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv } from './helpers/offline-proxy.mjs';

isolateProxyEnv();

const testHome = await mkdtemp(join(tmpdir(), 'dario-bf16-'));
process.env.HOME = testHome;
process.env.USERPROFILE = testHome;
process.env.DARIO_LEDGER_PATH = join(testHome, 'ledger.json');
process.env.DARIO_CODEX_USAGE_POLL_MS = '0';
process.env.DARIO_NO_BUN = '1';
const BF16 = 'https://api.bf16.ai/v1';
const realFetch = globalThis.fetch;
const captured = [];
// When set, a request to the bf16.ai host is answered by this local URL instead,
// so the redirect case runs through the real fetch with the real request headers.
let redirectVia = null;
const responseText = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n';
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('http://127.0.0.1:') || u.startsWith('http://localhost:')) return realFetch(url, init);
  if (u.endsWith('/chat/completions')) {
    captured.push({ url: u, headers: init.headers, body: JSON.parse(Buffer.from(init.body).toString()) });
    if (redirectVia && u.startsWith(`${BF16}/`)) return realFetch(redirectVia, init);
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
  assert.equal(defaultBackendBaseUrl('bf16'), BF16);
  assert.equal(defaultBackendBaseUrl('BF16'), BF16);
  assert.equal(defaultBackendBaseUrl('openai'), 'https://api.openai.com/v1', 'other names keep their default');
  const prefixedAuto = parseProviderPrefix('bf16:bf16/auto');
  assert.equal(prefixedAuto?.provider, 'openai');
  assert.equal(prefixedAuto?.model, 'bf16/auto', 'router ids keep their slash');
  const prefixedCoding = parseProviderPrefix('bf16:bf16/auto:coding');
  assert.equal(prefixedCoding?.provider, 'openai');
  assert.equal(prefixedCoding?.model, 'bf16/auto:coding', 'inner colon in model id is preserved');
  const prefixedModel = parseProviderPrefix('bf16:deepseek/deepseek-v4.1-flash-uncensored');
  assert.equal(prefixedModel?.provider, 'openai');
  assert.equal(prefixedModel?.model, 'deepseek/deepseek-v4.1-flash-uncensored', 'vendor/model ids keep their slash');
  assert.equal(parseProviderPrefix('bf16/auto:coding'), null, 'unprefixed id with colon is not a provider prefix');
  assert.equal(parseProviderPrefix('bf16:'), null);

  // `dario backend add bf16` stores the preset URL.
  execFileSync(process.execPath, ['dist/cli.js', 'backend', 'add', 'bf16', '--key=fixture-key'], { env: process.env });
  const saved = JSON.parse(await readFile(join(testHome, '.dario', 'backends', 'bf16.json'), 'utf8'));
  assert.equal(saved.baseUrl, BF16);
  assert.equal(saved.provider, 'openai');

  // Real dispatch: leading prefix stripped, inner colon and slash preserved, key on api.bf16.ai, body otherwise untouched.
  const base = await start();
  const codingBody = { model: 'bf16:bf16/auto:coding', messages, stream: true, tools };
  const codingRes = await post(base, codingBody);
  assert.equal(codingRes.status, 200, await codingRes.clone().text());
  assert.equal(await codingRes.text(), responseText);
  const codingSent = captured.at(-1);
  assert.equal(codingSent.url, `${BF16}/chat/completions`);
  assert.equal(new URL(codingSent.url).host, 'api.bf16.ai');
  assert.equal(codingSent.headers.Authorization, 'Bearer fixture-key');
  assert.deepEqual(codingSent.body, { ...codingBody, model: 'bf16/auto:coding' });

  const modelBody = { model: 'bf16:deepseek/deepseek-v4.1-flash-uncensored', messages, stream: true, tools };
  const modelRes = await post(base, modelBody);
  assert.equal(modelRes.status, 200, await modelRes.clone().text());
  assert.equal(await modelRes.text(), responseText);
  const modelSent = captured.at(-1);
  assert.equal(modelSent.url, `${BF16}/chat/completions`);
  assert.equal(modelSent.headers.Authorization, 'Bearer fixture-key');
  assert.deepEqual(modelSent.body, { ...modelBody, model: 'deepseek/deepseek-v4.1-flash-uncensored' });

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
  let hopHits = 0;
  const hop = createServer((req, r) => {
    hopHits++;
    req.resume();
    req.on('end', () => { r.writeHead(hopStatus, { location: `http://localhost:${foreignPort}/v1/chat/completions` }); r.end(); });
  });
  await new Promise(r => hop.listen(hopPort, '127.0.0.1', r));
  locals.push(hop);
  redirectVia = `http://127.0.0.1:${hopPort}/v1/chat/completions`;
  // 307 replays the POST body where the runtime supports it; either way the key stays behind.
  const replay = await post(base, { model: 'bf16:bf16/auto', messages });
  await replay.text();
  assert.equal(hopHits, 1, '307 redirecting server was reached');
  assert.equal(seen.some(h => h.authorization !== undefined || JSON.stringify(h).includes('fixture-key')), false, 'a 307 to another origin does not carry the key');
  seen.length = 0;
  hopHits = 0;
  // 302 is followed as a GET: the other host is reached, without the key.
  hopStatus = 302;
  const redirected = await post(base, { model: 'bf16:bf16/auto', messages });
  await redirected.text();
  redirectVia = null;
  assert.equal(hopHits, 1, '302 redirecting server was reached');
  assert.equal(seen.length, 1, 'redirect target was reached');
  assert.equal(seen[0].authorization, undefined, 'Authorization is dropped on a cross-origin redirect');
  assert.equal(JSON.stringify(seen[0]).includes('fixture-key'), false, 'the key reaches no other host');
  await removeBackend('bf16');

  // Another configured backend is unchanged: its key never goes to bf16.ai.
  await saveBackend({ provider: 'openai', name: 'other', apiKey: 'other-key', baseUrl: 'https://other.example.invalid/v1' });
  const otherBase = await start();
  const other = await post(otherBase, { model: 'bf16:bf16/auto', messages });
  await other.text();
  const otherSent = captured.at(-1);
  assert.equal(otherSent.url, 'https://other.example.invalid/v1/chat/completions', 'prefix uses the configured slot, it does not switch hosts');
  assert.equal(otherSent.body.model, 'bf16/auto');
  assert.equal(captured.filter(c => c.headers.Authorization === 'Bearer other-key' && c.url.startsWith(BF16)).length, 0);
  await removeBackend('other');

  // --base-url still wins over the preset.
  execFileSync(process.execPath, ['dist/cli.js', 'backend', 'add', 'bf16', '--key=fixture-key', '--base-url=https://gateway.example.invalid/v1'], { env: process.env });
  const custom = JSON.parse(await readFile(join(testHome, '.dario', 'backends', 'bf16.json'), 'utf8'));
  assert.equal(custom.baseUrl, 'https://gateway.example.invalid/v1');
  await removeBackend('bf16');
  console.log('bf16.ai preset, prefix, dispatch, redirect and other-backend checks passed');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const server of servers) server?.close?.();
  for (const s of locals) s.close();
  globalThis.fetch = realFetch;
  await rm(testHome, { recursive: true, force: true });
}
process.exit(process.exitCode ?? 0);
