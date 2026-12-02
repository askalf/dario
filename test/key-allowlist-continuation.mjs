#!/usr/bin/env node
// A named key's allowlist travels with the requests dario sends back through its own front door.
//
// A mid-stream continuation replays the client's request through dario's front door with the root
// key (loopbackHeaders). Without the key's list on that replay, the replay's own fallbacks are
// unconstrained: here the key allows only Claude, the stream dies, the same-model replay meets a
// rate-limited seat, and --pool-fallback names a GPT model. If the replay did not carry the list it
// would be served by ChatGPT and streamed to the client. A key with no allowlist, in the same
// situation, is resumed on ChatGPT: the scenario does reach the codex fallback.
//
// A second proxy runs with --model claude-opus-5-5. A key that allows only Sonnet has its stream die,
// and the same-model replay would go up as Opus: the replay is refused at the send, so Claude is not
// asked again, though the replay names Sonnet and needs no fallback of its own.
//
// Hermetic: HOME is a mkdtemp'd dir with one Claude seat and one codex account, the ChatGPT backend
// is a local stub, the Anthropic upstream is ProxyOptions.fetchImpl. No network. What is real: the
// handler, the continuation guard and its loopback through dario's own front door.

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

const CODEX_PORT = await freePort();
const PROXY_PORT = await freePort();
const PROXY_OVERRIDE_PORT = await freePort();
const ROOT_KEY = 'root-secret-for-the-test';
const CODEX_SLUG = 'gpt-6.2-sol';
const CLAUDE_MODEL = 'claude-sonnet-5';
const PROMPT = 'Explain the TCP handshake.';
const PARTIAL = 'The three-way handshake exists because both sides must prove they can send and receive before either trusts a byte.';

const sse = (type, obj) => `event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`;

// ---- the ChatGPT backend stub -------------------------------------------
const codexSeen = { responses: 0, keyHeader: 0 };
const codexStub = createServer((req, res) => {
  if (req.headers['x-dario-key-models'] !== undefined) codexSeen.keyHeader++;
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [{ slug: CODEX_SLUG, visibility: 'list' }] }));
    return;
  }
  if (!req.url.startsWith('/responses')) { res.writeHead(404).end(); return; }
  req.on('data', () => {});
  req.on('end', () => {
    codexSeen.responses++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"type":"response.created","response":{"id":"resp_1"}}\n\n');
    res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: ' resumed by codex' })}\n\n`);
    res.write('data: {"type":"response.completed","response":{"id":"resp_1","status":"completed","usage":{"input_tokens":3,"output_tokens":9}}}\n\n');
    res.end();
  });
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

// ---- the fake Anthropic upstream: each of this test's requests takes the next plan entry ----
let plan = [];
const anthropicSeen = { calls: 0, keyHeader: 0, models: [] };
const dyingStream = () => new ReadableStream({
  async start(c) {
    const enc = new TextEncoder();
    const put = (s) => c.enqueue(enc.encode(s));
    put(sse('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: CLAUDE_MODEL, content: [], stop_reason: null, usage: { input_tokens: 12, output_tokens: 1 } } }));
    put(sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }));
    put(sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: PARTIAL } }));
    await sleep(20);
    c.error(new Error('read ECONNRESET'));
  },
});
const fakeFetch = async (url, init) => {
  const target = String(url);
  if (target.includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: CLAUDE_MODEL, type: 'model' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (target.includes('/client/presence')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  const h = init?.headers;
  for (const [k] of (Array.isArray(h) ? h : h instanceof Headers ? [...h.entries()] : Object.entries(h ?? {}))) if (String(k).toLowerCase() === 'x-dario-key-models') anthropicSeen.keyHeader++;
  const raw = typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString('utf-8');
  if (!raw.includes(PROMPT)) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  anthropicSeen.calls++;
  const mode = plan.shift() ?? 'limit';
  anthropicSeen.models.push(JSON.parse(raw).model);
  if (mode === 'die') return new Response(dyingStream(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  if (mode === 'serve') return new Response(JSON.stringify({ id: 'msg_2', type: 'message', role: 'assistant', model: CLAUDE_MODEL, content: [{ type: 'text', text: ' resumed by claude' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  // A short-window 429 that does not park the seat for long.
  return new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Error' } }), {
    status: 429,
    headers: {
      'content-type': 'application/json', 'retry-after': '2',
      'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-5h-status': 'rejected',
      'anthropic-ratelimit-unified-5h-utilization': '1.0', 'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 2),
    },
  });
};

// ---- home, keys, proxy ----------------------------------------------------
const tmpHome = await mkdtemp(join(tmpdir(), 'dario-key-allowlist-continuation-'));
process.env.HOME = tmpHome; process.env.USERPROFILE = tmpHome;
process.env.DARIO_API_KEY = ROOT_KEY;
process.env.DARIO_IGNORE_CC_CREDENTIALS = '1';
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
delete process.env.DARIO_KEYS; delete process.env.DARIO_KEYS_PATH;
delete process.env.DARIO_LEDGER; delete process.env.DARIO_LEDGER_PATH;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-access-token', refreshToken: 'claude-refresh-token',
  expiresAt: Date.now() + 6 * 3_600_000, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'codex-accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'codex-accounts', 'live.json'), JSON.stringify({
  alias: 'live', accessToken: 'codex-access-token', refreshToken: 'codex-refresh-token', expiresAt: Date.now() + 6 * 3_600_000,
}));
const runCli = (args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env }, cwd: tmpHome });
  let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
  p.on('close', (code) => resolve({ code, out: o }));
});
const secretIn = (s) => (s.match(/dk_[0-9a-f]{48}/) ?? [null])[0];
const claudeOnly = secretIn((await runCli(['keys', 'create', 'claudeonly', '--models=claude-*'])).out);
const open = secretIn((await runCli(['keys', 'create', 'open'])).out);
const sonnetOnly = secretIn((await runCli(['keys', 'create', 'sonnetonly', '--models=claude-sonnet-5'])).out);
check('three named keys were created', Boolean(claudeOnly && open && sonnetOnly));

const logs = [];
const origLog = console.log;
console.log = (...a) => { const s = a.map(String).join(' '); logs.push(s); if (/^\s*(OK|FAIL) |^\n?===/.test(s)) origLog(...a); };
const { startProxy } = await import('../dist/proxy.js');
await startProxy({
  host: '127.0.0.1', port: PROXY_PORT, verbose: false, noLiveCapture: true, passthrough: false,
  pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false,
  poolFallbackModel: CODEX_SLUG, fetchImpl: fakeFetch,
});
await startProxy({
  host: '127.0.0.1', port: PROXY_OVERRIDE_PORT, verbose: false, noLiveCapture: true, passthrough: false,
  pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false, model: 'claude-opus-5-5',
  poolFallbackModel: CODEX_SLUG, fetchImpl: fakeFetch,
});
for (const port of [PROXY_PORT, PROXY_OVERRIDE_PORT]) {
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); } }
}

const stream = async (key, port = PROXY_PORT) => {
  const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key },
    body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: 64, stream: true, messages: [{ role: 'user', content: PROMPT }] }),
  });
  return { status: res.status, text: await res.text() };
};

header('a claude-only key: the stream dies and the same-model replay meets a 429');
{
  plan = ['die', 'limit', 'limit'];
  const seen = codexSeen.responses;
  const r = await stream(claudeOnly);
  check('the client got the partial answer from Claude', r.text.includes(PARTIAL), r.text.slice(0, 300));
  check('ChatGPT was never asked to resume it', codexSeen.responses === seen, `${codexSeen.responses - seen} codex responses`);
  check('the replay went through the front door: Claude was asked again', anthropicSeen.calls >= 2, `${anthropicSeen.calls} calls`);
  check('no answer from codex reached the client', !r.text.includes('resumed by codex'), r.text.slice(-300));
}

await sleep(2500); // the seat's short window rolls

header('a key with no allowlist, the same situation: resumed on ChatGPT');
{
  plan = ['die', 'limit', 'limit'];
  const seen = codexSeen.responses;
  const r = await stream(open);
  check('ChatGPT resumed it, so the scenario does reach the codex fallback', codexSeen.responses > seen && r.text.includes('resumed by codex'), `${codexSeen.responses - seen} ${r.text.slice(-300)}`);
}

await sleep(2500);

header('--model forces Opus: a Sonnet-only key\'s stream dies, and the replay would go up as Opus');
{
  plan = ['die', 'serve'];
  const calls = anthropicSeen.calls;
  const seen = codexSeen.responses;
  const r = await stream(sonnetOnly, PROXY_OVERRIDE_PORT);
  check('the replay is refused at the send: Claude is not asked again', anthropicSeen.calls === calls + 1, `${anthropicSeen.calls - calls} calls, models ${anthropicSeen.models.slice(-2)}`);
  check('...nor ChatGPT, and no resumed text reaches the client', codexSeen.responses === seen && !r.text.includes('resumed by'), `${codexSeen.responses - seen} ${r.text.slice(-200)}`);
}

header('the carried list stays inside dario');
check('no upstream request carried x-dario-key-models', codexSeen.keyHeader === 0 && anthropicSeen.keyHeader === 0, `${codexSeen.keyHeader} ${anthropicSeen.keyHeader}`);

console.log = origLog;
console.log(`\n${pass} pass, ${fail} fail`);
codexStub.close();
process.exit(fail === 0 ? 0 : 1);
