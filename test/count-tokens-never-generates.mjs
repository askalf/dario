#!/usr/bin/env node
// A count_tokens request is never answered with a ChatGPT generation.
//
// `POST /v1/messages/count_tokens` asks Anthropic to count a prompt. The
// ChatGPT backend has no such call, so handing the request to that route ran a
// generation: the client got a Messages reply instead of `input_tokens`, and
// the plan paid for it. Seen on a live proxy with its one Claude seat cooling
// and a ChatGPT seat armed as the pool fallback (2026-12-15).
//
// Hermetic: a mkdtemp'd HOME with one Claude and one ChatGPT account, a local
// stub for the ChatGPT backend, and ProxyOptions.fetchImpl for Anthropic.

import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

const out = console.log.bind(console);
let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { out(`  OK ${name}`); pass++; }
  else { out(`  FAIL ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`); fail++; }
};
const header = (n) => out(`\n=== ${n} ===`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SLUG = 'gpt-5.6-sol';
let generations = 0;
const codexStub = createServer((req, res) => {
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [{ slug: SLUG, visibility: 'list' }] }));
    return;
  }
  generations++;
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"type":"response.created","response":{"id":"resp_1"}}\n\n');
    res.write('data: {"type":"response.output_text.delta","delta":"hi from codex"}\n\n');
    res.write('data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
    res.end();
  });
});
const CODEX_PORT = await freePort();
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-count-tokens-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
delete process.env.DARIO_API_KEY;
delete process.env.DARIO_POOL_FALLBACK;
delete process.env.DARIO_FAMILY_FALLBACK;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-access-token', refreshToken: 'claude-refresh-token',
  expiresAt: Date.now() + 6 * 3_600_000, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'codex-accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'codex-accounts', 'live.json'), JSON.stringify({
  alias: 'live', accessToken: 'codex-access-token', refreshToken: 'codex-refresh-token', expiresAt: Date.now() + 6 * 3_600_000,
}));

const { startProxy } = await import('../dist/proxy.js');
for (const m of ['log', 'error', 'warn']) console[m] = () => {};

// A proxy of its own per scenario, so the Claude seat starts healthy in each.
let limited = false;
const start = async () => {
  const port = await freePort();
  await startProxy({
    host: '127.0.0.1', port, noLiveCapture: true, poolFallbackModel: SLUG,
    fetchImpl: async (url) => {
      if (String(url).includes('/v1/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return limited
        ? new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Error' } }), { status: 429, headers: { 'content-type': 'application/json' } })
        : new Response(JSON.stringify({ input_tokens: 9 }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); } }
  return async (path, model, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ model, ...(path.endsWith('count_tokens') ? {} : { max_tokens: 16 }), messages: [{ role: 'user', content: 'hi' }] }),
    });
    return { status: r.status, retryAfter: r.headers.get('retry-after'), marker: r.headers.get('x-dario-pool-fallback'), body: await r.json().catch(() => null) };
  };
};
const COUNT = '/v1/messages/count_tokens';

header('a healthy Claude seat counts');
const call = await start();
{
  const r = await call(COUNT, 'claude-sonnet-5');
  check('200 with input_tokens', r.status === 200 && r.body?.input_tokens === 9, r);
  const c = await call(COUNT, 'claude-sonnet-5', { 'x-dario-compare': SLUG });
  await sleep(500);
  check('x-dario-compare runs no comparison beside it', c.status === 200 && c.body?.input_tokens === 9 && generations === 0, [c, generations]);
}

header('the seat is refused on the count itself');
limited = true;
{
  const r = await call(COUNT, 'claude-sonnet-5');
  check('the client gets the 429', r.status === 429 && r.body?.error !== undefined, r);
  check('no ChatGPT generation ran', generations === 0 && r.marker === null, [generations, r.marker]);
}

header('the seat is cooling when the count arrives');
{
  const r = await call(COUNT, 'claude-sonnet-5');
  check('429 with a retry-after, answered locally', r.status === 429 && Number(r.retryAfter) > 0, r);
  check('no ChatGPT generation ran', generations === 0 && r.marker === null, [generations, r.marker]);
}

header('a message still falls back to the ChatGPT plan');
{
  const r = await call('/v1/messages', 'claude-sonnet-5');
  check('served by the fallback', r.status === 200 && r.marker === SLUG && generations === 1, [r, generations]);
}

header('a count that names a ChatGPT model');
{
  const before = generations;
  const r = await call(COUNT, SLUG);
  check('404 not_found_error, as Anthropic answers a model it does not serve', r.status === 404 && r.body?.error?.type === 'not_found_error', r);
  check('no ChatGPT generation ran', generations === before, generations - before);
  const m = await call('/v1/messages', SLUG);
  check('a message naming it is still served', m.status === 200 && generations === before + 1, [m, generations - before]);
}

out(`\ncount-tokens-never-generates: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
