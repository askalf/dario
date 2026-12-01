#!/usr/bin/env node
// A named key's model allowlist holds for the model a fallback would SERVE, not only for the one
// the request names.
//
// The bug: --models was checked once, against the model in the request. Any fallback after that
// could serve the request as a model the list left out. A key allowed only gpt-* models was
// answered by claude-sonnet-5 whenever the ChatGPT account was limited, because --pool-fallback
// named a Claude model after the GPT ones; a key allowed only Claude models could be answered by
// GPT when the Claude pool was exhausted.
//
// Part 1 holds each picker to the allowlist directly. Part 2 runs two proxies end to end:
//   A: codex answers 429 and the chain names claude-sonnet-5. A gpt-only key gets a 429 and the
//      Claude upstream is never called, whether codex is tried or already cooling; a key with no
//      allowlist is still served by the Claude pool, so the fallback itself still works.
//   B: the Claude seat answers 429 and the chain names a GPT model. A claude-only key gets no GPT,
//      mid-flight and at selection; a key with no allowlist is served by codex.
//
// Hermetic: HOME is a mkdtemp'd dir with one Claude account and one codex account; the ChatGPT
// backend is a local stub; the Anthropic upstream is ProxyOptions.fetchImpl. No network.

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

// ---- Setup: HOME first. The accounts and codex modules resolve their paths when first imported,
// so every dist import below comes after it.
const CODEX_PORT = await freePort();
const PORT_A = await freePort();
const PORT_B = await freePort();
const ROOT_KEY = 'root-secret-for-the-test';
const GPT_SLUG = 'gpt-6.2-sol';

const codex = { rateLimit: true, responses: 0 };
const codexStub = createServer((req, res) => {
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [{ slug: GPT_SLUG, visibility: 'list' }] }));
    return;
  }
  if (req.url.startsWith('/responses')) {
    req.on('data', () => {});
    req.on('end', () => {
      codex.responses++;
      if (codex.rateLimit) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '120' });
        res.end(JSON.stringify({ error: { message: 'rate limited', type: 'rate_limit_error' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"response.created","response":{"id":"resp_1"}}\n\n');
      res.write('data: {"type":"response.output_text.delta","delta":"hi from codex"}\n\n');
      res.write('data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
      res.end();
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-key-allowlist-fallback-'));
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

// ---- Part 1: the pickers -------------------------------------------------------------------
const { pickCodexFallback, pickClaudeTarget, pickClaudeFallback } = await import('../dist/codex-backend.js');
const { pickCreditsTarget } = await import('../dist/credits-rung.js');
const { familyFallbackModel, parseFamilyFallback } = await import('../dist/family-fallback.js');

header('pickCodexFallback');
{
  const slugs = ['gpt-5.6-terra', 'gpt-6.2-sol'];
  check('no allowlist: the first listed entry, as before', pickCodexFallback(['gpt-5.6-terra', 'gpt-6.2-sol'], slugs)?.model === 'gpt-5.6-terra');
  check('an entry the allowlist refuses is passed over for the next in the chain',
    pickCodexFallback(['gpt-5.6-terra', 'gpt-6.2-sol'], slugs, (m) => m.startsWith('gpt-6'))?.model === 'gpt-6.2-sol');
  check('none allowed: no pick', pickCodexFallback(['gpt-5.6-terra', 'gpt-6.2-sol'], slugs, () => false) === null);
  const asked = [];
  const eff = pickCodexFallback(['gpt-5.6-terra:high'], slugs, (m) => { asked.push(m); return true; });
  check('an effort suffix is asked of the slug it names, and kept', eff?.model === 'gpt-5.6-terra' && eff?.effort === 'high' && asked.join() === 'gpt-5.6-terra', JSON.stringify({ eff, asked }));
  check('a refused slug behind an effort suffix is no pick', pickCodexFallback(['gpt-5.6-terra:high'], slugs, (m) => m !== 'gpt-5.6-terra') === null);
}

header('pickClaudeTarget / pickClaudeFallback');
{
  const chain = ['gpt-5.6-terra', 'claude-sonnet-5'];
  const slugs = ['gpt-5.6-terra'];
  const open = pickClaudeTarget(chain, slugs);
  check('no allowlist: the Claude half of the chain, as before', open?.model === 'claude-sonnet-5', JSON.stringify(open));
  check('a gpt-only allowlist leaves no Claude target', pickClaudeTarget(chain, slugs, undefined, undefined, (m) => m.startsWith('gpt-')) === null);
  check('pickClaudeFallback carries the allowlist too', pickClaudeFallback(chain, slugs, undefined, undefined, (m) => m.startsWith('gpt-')) === null
    && pickClaudeFallback(chain, slugs) === 'claude-sonnet-5');
  const asked = [];
  const t = pickClaudeTarget(['claude:sonnet-5:high', 'claude-sonnet-5'], [], undefined, undefined, (m) => { asked.push(m); return true; });
  check('the allowlist is asked of the resolved id that would go upstream, not the entry as written',
    t !== null && asked.length >= 1 && asked[0] === t.model && !asked[0].includes(':'), JSON.stringify({ t, asked }));
}

header('pickCreditsTarget');
{
  check('no allowlist: the credits entry, as before', pickCreditsTarget(['credits:claude-sonnet-5'])?.model === 'claude-sonnet-5');
  check('a refused credits entry is no target', pickCreditsTarget(['credits:claude-sonnet-5'], undefined, undefined, () => false) === null);
}

header('familyFallbackModel');
{
  const { map } = parseFamilyFallback('fable=claude-opus-5-5');
  const pool = { parked: () => true, servable: () => true };
  check('no allowlist: the family target, as before', familyFallbackModel(map, 'claude-fable-5-2', pool) === 'claude-opus-5-5');
  check('a target the allowlist refuses is no fallback', familyFallbackModel(map, 'claude-fable-5-2', { ...pool, allows: (m) => !m.startsWith('claude-opus') }) === null);
  check('an allowed target is still the fallback', familyFallbackModel(map, 'claude-fable-5-2', { ...pool, allows: () => true }) === 'claude-opus-5-5');
}

// ---- Part 2: through the proxy ---------------------------------------------------------------
const runCli = (args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env }, cwd: tmpHome });
  let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
  p.on('close', (code) => resolve({ code, out: o }));
});
const secretIn = (s) => (s.match(/dk_[0-9a-f]{48}/) ?? [null])[0];
const gptOnly = secretIn((await runCli(['keys', 'create', 'gptonly', '--models=gpt-*'])).out);
const claudeOnly = secretIn((await runCli(['keys', 'create', 'claudeonly', '--models=claude-*'])).out);
const open = secretIn((await runCli(['keys', 'create', 'open'])).out);
check('three named keys were created', Boolean(gptOnly && claudeOnly && open));

// The Anthropic upstream, per proxy: `claude.rateLimit` makes the seat answer a rejecting 429.
const makeFetch = (claude) => async (url) => {
  const target = String(url);
  if (target.includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (target.includes('/client/presence')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  claude.calls++;
  const base = { 'content-type': 'application/json', 'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 3600) };
  if (claude.rateLimit) {
    return new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Error' } }), {
      status: 429, headers: { ...base, 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-5h-status': 'rejected', 'anthropic-ratelimit-unified-5h-utilization': '1.0', 'retry-after': '3600' },
    });
  }
  return new Response(JSON.stringify({
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5',
    content: [{ type: 'text', text: 'hi from claude' }], stop_reason: 'end_turn', stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  }), { status: 200, headers: { ...base, 'anthropic-ratelimit-unified-status': 'allowed', 'anthropic-ratelimit-unified-5h-utilization': '0.10', 'anthropic-ratelimit-unified-7d-utilization': '0.05' } });
};

const logs = [];
const origLog = console.log;
console.log = (...a) => { const s = a.map(String).join(' '); logs.push(s); if (/^\s*(OK|FAIL) |^\n?===/.test(s)) origLog(...a); };
const { startProxy } = await import('../dist/proxy.js');
const common = { host: '127.0.0.1', passthrough: false, verbose: false, noLiveCapture: true, pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false };
const claudeA = { rateLimit: false, calls: 0 };
const claudeB = { rateLimit: true, calls: 0 };
await startProxy({ ...common, port: PORT_A, poolFallbackModel: `${GPT_SLUG},claude-sonnet-5`, fetchImpl: makeFetch(claudeA) });
await startProxy({ ...common, port: PORT_B, poolFallbackModel: GPT_SLUG, fetchImpl: makeFetch(claudeB) });
for (const port of [PORT_A, PORT_B]) {
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); } }
}
const chat = (port, key, model) => fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key },
  body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] }),
});
const messages = (port, key, model) => fetch(`http://127.0.0.1:${port}/v1/messages`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key },
  body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] }),
});

// B runs before A: both proxies share the one codex seat in this process, and A's codex 429 parks
// that seat for its retry-after, which would make B's no-GPT checks pass for the wrong reason.
header('B: the Claude pool limited, the chain names a GPT model');
{
  codex.rateLimit = false;
  let seen = codex.responses;
  let r = await messages(PORT_B, claudeOnly, 'claude-sonnet-5'); const b1 = await r.text();
  check('a claude-only key gets no GPT answer mid-flight', r.status === 429 && r.headers.get('x-dario-pool-fallback') === null && !b1.includes('hi from codex'), `${r.status} ${b1.slice(0, 200)}`);
  check('...and codex is never asked', codex.responses === seen, `${codex.responses - seen} calls`);
  seen = codex.responses;
  r = await messages(PORT_B, open, 'claude-sonnet-5'); const b3 = await r.text();
  check('a key with no allowlist is served by codex, so codex could have served the claude-only key', r.status === 200 && r.headers.get('x-dario-pool-fallback') === GPT_SLUG && codex.responses === seen + 1, `${r.status} ${r.headers.get('x-dario-pool-fallback')} ${b3.slice(0, 200)}`);
  seen = codex.responses;
  r = await messages(PORT_B, claudeOnly, 'claude-sonnet-5'); await r.text();
  check('...and with the pool exhausted at selection, still no GPT for the claude-only key', r.status === 429 && codex.responses === seen, `${r.status} ${codex.responses - seen}`);
}

header('A: ChatGPT limited, the chain names claude-sonnet-5');
{
  codex.rateLimit = true;
  let before = claudeA.calls;
  let r = await chat(PORT_A, gptOnly, GPT_SLUG); const b1 = await r.text();
  check('a gpt-only key gets a 429, not a Claude answer', r.status === 429 && r.headers.get('x-dario-pool-fallback') === null && !b1.includes('hi from claude'), `${r.status} ${b1}`);
  check('...and the Claude upstream is never asked', claudeA.calls === before, `${claudeA.calls - before} calls`);
  check('the log says the allowlist left no Claude target', logs.some((l) => l.includes('key "gptonly" allows no model in the Claude half')), logs.slice(-6).join(' | '));
  before = claudeA.calls;
  r = await chat(PORT_A, open, GPT_SLUG); const b2 = await r.text();
  check('a key with no allowlist still fails over to the Claude pool', r.status === 200 && r.headers.get('x-dario-pool-fallback') === 'claude-sonnet-5' && claudeA.calls === before + 1, `${r.status} ${r.headers.get('x-dario-pool-fallback')} ${b2.slice(0, 200)}`);
  before = claudeA.calls;
  r = await chat(PORT_A, gptOnly, GPT_SLUG); await r.text();
  check('with codex cooling, the gpt-only key still gets a 429 and no Claude call', r.status === 429 && claudeA.calls === before, `${r.status} ${claudeA.calls - before}`);
}

console.log = origLog;
console.log(`\n${pass} pass, ${fail} fail`);
codexStub.close();
process.exit(fail === 0 ? 0 : 1);
