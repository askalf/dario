#!/usr/bin/env node
// A named key's model allowlist decides which model the openai-compat backend is asked for, on both
// of the proxy's openai-compat fallbacks: the one taken after the Claude seat answers 429 (mid-flight)
// and the one taken when the pool is already exhausted at selection.
//
// The chain is REFUSED,ALLOWED (two plain entries, neither listed by the ChatGPT seat; no credits key). The one Claude
// seat answers 429 and parks. A key allowed claude-sonnet-5 and ALLOWED must reach the backend as
// ALLOWED on both paths, never as REFUSED, the chain's first plain entry. A key allowed only
// claude-sonnet-5 must reach the backend not at all. A key with no allowlist is asked as REFUSED, the
// first plain entry, as before.
//
// A second proxy's chain is only TERRA_HIGH (an effort-suffixed entry). Its ChatGPT seat lists TERRA and
// answers 429. A key allowed TERRA but not TERRA_HIGH may be served by the seat (its pick strips the
// suffix), but the openai-compat backend would be asked for TERRA_HIGH, which the key refuses: so it is
// no next option, the seat keeps its own 429, and the client gets that 429, not another.
//
// Hermetic: mkdtemp HOME with one Claude seat, one ChatGPT seat (a local stub) and an openai-compat
// backend record pointing at a local stub; Anthropic via fetchImpl. No network.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './helpers/free-port.mjs';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ' :: ' + String(detail).slice(0, 600) : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, '..', 'dist', 'cli.js');

const OAI_PORT = await freePort();
const CODEX_PORT = await freePort();
const PROXY_PORT = await freePort();
const PROXY_PORT_2 = await freePort();
const TERRA = 'gpt-5.6-terra';
const TERRA_HIGH = `${TERRA}:high`;
const ROOT_KEY = 'root-secret-for-the-test';
const REFUSED = 'gpt-4.1';
const ALLOWED = 'gpt-4o-mini';

// The openai-compat backend: records the model of each chat completion it is asked for.
const asked = [];
const oaiStub = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
      let model = null;
      try { model = JSON.parse(raw).model ?? null; } catch { /* recorded as null */ }
      asked.push(model);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-1', object: 'chat.completion', created: 1, model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
      return;
    }
    res.writeHead(404).end();
  });
});
await new Promise((r) => oaiStub.listen(OAI_PORT, '127.0.0.1', r));

// The ChatGPT seat: lists TERRA and answers every response with a 429 that names the seat.
const codex = { responses: 0, models: [] };
const codexStub = createServer((req, res) => {
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [{ slug: TERRA, visibility: 'list' }] }));
    return;
  }
  if (req.url.startsWith('/responses')) {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      codex.responses++;
      try { codex.models.push(JSON.parse(raw).model ?? null); } catch { codex.models.push(null); }
      res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '120' });
      res.end(JSON.stringify({ error: { message: 'the seat itself is rate limited', type: 'rate_limit_error' } }));
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

// HOME before importing any dist module: the accounts and backend modules resolve their dirs at load.
const tmpHome = await mkdtemp(join(tmpdir(), 'dario-key-allowlist-openai-compat-'));
process.env.HOME = tmpHome; process.env.USERPROFILE = tmpHome;
process.env.DARIO_API_KEY = ROOT_KEY;
process.env.DARIO_IGNORE_CC_CREDENTIALS = '1';
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
delete process.env.DARIO_CODEX_ACCOUNT;
delete process.env.DARIO_KEYS; delete process.env.DARIO_KEYS_PATH;
delete process.env.DARIO_LEDGER; delete process.env.DARIO_LEDGER_PATH;
const SIX_HOURS = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: SIX_HOURS, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'codex-accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'codex-accounts', 'solo.json'), JSON.stringify({
  alias: 'solo', accessToken: 'codex-at-solo', refreshToken: 'codex-rt-solo', expiresAt: SIX_HOURS,
}));
await mkdir(join(tmpHome, '.dario', 'backends'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'backends', 'stub.json'), JSON.stringify({
  provider: 'openai', name: 'stub', apiKey: 'sk-test-not-a-key', baseUrl: `http://127.0.0.1:${OAI_PORT}/v1`,
}));

const runCli = (args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env }, cwd: tmpHome });
  let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
  p.on('close', (code) => resolve({ code, out: o }));
});
const secretIn = (s) => (s.match(/dk_[0-9a-f]{48}/) ?? [null])[0];
const narrow = secretIn((await runCli(['keys', 'create', 'narrow', `--models=claude-sonnet-5,${ALLOWED}`])).out);
const claudeOnly = secretIn((await runCli(['keys', 'create', 'claude-only', '--models=claude-sonnet-5'])).out);
const open = secretIn((await runCli(['keys', 'create', 'open'])).out);
const terra = secretIn((await runCli(['keys', 'create', 'terra', `--models=claude-sonnet-5,${TERRA}`])).out);
check('four named keys were created', Boolean(narrow && claudeOnly && open && terra));

// The Claude seat answers every request with a rejecting 429, which parks it.
const claude = { calls: 0 };
const anthropicFetch = async (url) => {
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (String(url).includes('/client/presence')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  claude.calls++;
  return new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Error' } }), {
    status: 429,
    headers: {
      'content-type': 'application/json', 'anthropic-ratelimit-unified-status': 'rejected',
      'anthropic-ratelimit-unified-5h-status': 'rejected', 'anthropic-ratelimit-unified-5h-utilization': '1.0',
      'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 3600), 'retry-after': '3600',
    },
  });
};

const logs = [];
const origLog = console.log;
console.log = (...a) => { const s = a.map(String).join(' '); logs.push(s); if (/^\s*(OK|FAIL) |^\n?===/.test(s)) origLog(...a); };
const { startProxy } = await import('../dist/proxy.js');
await startProxy({
  port: PROXY_PORT, host: '127.0.0.1', verbose: false, passthrough: false, noLiveCapture: true,
  pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false,
  poolFallbackModel: `${REFUSED},${ALLOWED}`, fetchImpl: anthropicFetch,
});
await startProxy({
  port: PROXY_PORT_2, host: '127.0.0.1', verbose: false, passthrough: false, noLiveCapture: true,
  pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false,
  poolFallbackModel: TERRA_HIGH, fetchImpl: anthropicFetch,
});
for (const port of [PROXY_PORT, PROXY_PORT_2]) {
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); } }
}
const chat = async (key, port = PROXY_PORT) => {
  const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 16, messages: [{ role: 'user', content: `openai-compat probe ${Math.random()}` }] }),
  });
  return { status: r.status, fallback: r.headers.get('x-dario-pool-fallback'), body: await r.text().catch(() => '') };
};

header('after the Claude seat answers 429');
{
  const before = asked.length;
  const r = await chat(narrow);
  check('the Claude seat was asked first and answered 429', claude.calls === 1, claude.calls);
  check('the backend is asked for the model the key allows, not the chain\'s first plain entry',
    r.status === 200 && r.fallback === ALLOWED && asked.length === before + 1 && asked[before] === ALLOWED,
    `${r.status} ${r.fallback} ${JSON.stringify(asked.slice(before))} ${r.body.slice(0, 200)}`);
  check('the log names the mid-flight fallback', logs.some((l) => l.includes('pool exhausted mid-flight') && l.includes(`as ${ALLOWED}`)));
}

header('with the pool already exhausted at selection');
{
  const calls = claude.calls;
  const before = asked.length;
  const r = await chat(narrow);
  check('the parked Claude seat is not asked again', claude.calls === calls, claude.calls - calls);
  check('the backend is asked for the model the key allows here too',
    r.status === 200 && r.fallback === ALLOWED && asked.length === before + 1 && asked[before] === ALLOWED,
    `${r.status} ${r.fallback} ${JSON.stringify(asked.slice(before))} ${r.body.slice(0, 200)}`);
  check('the log names the selection-time fallback', logs.some((l) => l.includes('pool exhausted, /v1/chat/completions') && l.includes(`as ${ALLOWED}`)));
}

header('a key that refuses every plain entry');
{
  const before = asked.length;
  const r = await chat(claudeOnly);
  check('the backend is not asked at all, and the client is refused', asked.length === before && r.status >= 400, `${r.status} ${JSON.stringify(asked.slice(before))}`);
}

header('a key with no allowlist');
{
  const before = asked.length;
  const r = await chat(open);
  check('the backend is asked for the chain\'s first plain entry, as before', r.status === 200 && asked.length === before + 1 && asked[before] === REFUSED,
    `${r.status} ${JSON.stringify(asked.slice(before))}`);
}

header('an effort-suffixed entry the seat may serve and the backend may not');
{
  const before = asked.length;
  const seen = codex.responses;
  const r = await chat(terra, PROXY_PORT_2);
  check('the ChatGPT seat is asked, as the slug the key allows', codex.responses === seen + 1 && codex.models.at(-1) === TERRA, `${codex.responses - seen} ${JSON.stringify(codex.models)}`);
  check('the openai-compat backend, which would be asked for the suffixed id the key refuses, is no next option: the client gets the seat\'s own 429, and the backend is not asked',
    r.status === 429 && r.body.includes('Upstream Codex backend error') && r.body.includes('"account":"solo"') && asked.length === before,
    `${r.status} ${JSON.stringify(asked.slice(before))} ${r.body.slice(0, 300)}`);
}

console.log = origLog;
console.log(`\n${pass} pass, ${fail} fail`);
oaiStub.close();
codexStub.close();
process.exit(fail ? 1 : 0);
