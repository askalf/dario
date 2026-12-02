#!/usr/bin/env node
// A named key's model allowlist holds for the model a fallback would SERVE, not only for the one
// the request names.
//
// Part 1 holds each picker and the metered-rung order to the allowlist directly. Part 2 runs
// proxies end to end:
//   A: codex answers 429 and the chain names claude-sonnet-5. A gpt-only key gets a 429 and the
//      Claude upstream is never called, whether codex is tried or already cooling; a key with no
//      allowlist is still served by the Claude pool, so the fallback itself still works.
//   B: the Claude seat answers 429 and the chain names a GPT model. A claude-only key gets no GPT,
//      mid-flight and at selection; a key with no allowlist is served by codex. The allowlist a
//      loopback hop carries (x-dario-key-models) holds the same way, and only narrows.
//   C: --model forces claude-opus-5-5 and the chain names claude-sonnet-5. A key that allows the GPT
//      model and Sonnet but not Opus gets no Claude answer: Sonnet would go upstream as Opus.
//   D: the chain names claude-sonnet-5[1m], which the template sends as the base id.
//   E: the Claude seat 429s mid-flight and the chain names credits:claude-opus-5-5. A key that allows
//      only Sonnet gets no credits call; one that allows Opus is served on the key as exactly Opus.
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
const PORT_C = await freePort();
const PORT_D = await freePort();
const PORT_E = await freePort();
const PORT_F = await freePort();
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
      if (req.headers['x-dario-key-models'] !== undefined) codex.leaked = true;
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
const { pickCreditsTarget, creditsBeforePlain } = await import('../dist/credits-rung.js');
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
  // An operator alias whose target carries an effort (--model-alias=backup=claude-sonnet-5:high), and
  // no canonical entry behind it: the allowlist must be asked of the id the alias resolves to, and the
  // effort kept.
  const asked = [];
  const resolve = (m) => (m === 'backup' ? 'claude-sonnet-5:high' : m);
  const t = pickClaudeTarget(['claude:backup'], [], undefined, resolve, (m) => { asked.push(m); return true; });
  check('the allowlist is asked of the id the alias resolves to, and the effort is kept',
    t?.model === 'claude-sonnet-5' && t?.effort === 'high' && JSON.stringify(asked) === '["claude-sonnet-5"]', JSON.stringify({ t, asked }));
  check('...and an alias whose resolved id is refused is no target',
    pickClaudeTarget(['claude:backup'], [], undefined, resolve, (m) => m !== 'claude-sonnet-5') === null);
}

header('pickCreditsTarget');
{
  check('no allowlist: the credits entry, as before', pickCreditsTarget(['credits:claude-sonnet-5'])?.model === 'claude-sonnet-5');
  check('a refused credits entry is no target', pickCreditsTarget(['credits:claude-sonnet-5'], undefined, undefined, () => false) === null);
}

header('creditsBeforePlain');
{
  const chain = ['gpt-refused', 'credits:claude-sonnet-5', 'gpt-allowed'];
  check('without a policy the first raw entry of each kind decides: plain first', creditsBeforePlain(chain) === false);
  check('a plain entry the key refuses does not put its rung first', creditsBeforePlain(chain, (e) => e !== 'gpt-refused') === true);
  check('a credits entry the key refuses does not either', creditsBeforePlain(['credits:claude-opus-5', 'gpt-x', 'credits:claude-sonnet-5'], (e) => e !== 'credits:claude-opus-5') === false);
  check('no eligible credits entry: never first', creditsBeforePlain(chain, (e) => !e.startsWith('credits:')) === false);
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
const gptSonnet = secretIn((await runCli(['keys', 'create', 'gptsonnet', `--models=gpt-*,claude-sonnet-5`])).out);
const gptOpus = secretIn((await runCli(['keys', 'create', 'gptopus', `--models=gpt-*,claude-opus-5-5`])).out);
const gptTagged = secretIn((await runCli(['keys', 'create', 'gpttagged', `--models=gpt-*,claude-sonnet-5[1m]`])).out);
const sonnetOnly = secretIn((await runCli(['keys', 'create', 'sonnetonly', '--models=claude-sonnet-5'])).out);
const sonnetOpus = secretIn((await runCli(['keys', 'create', 'sonnetopus', '--models=claude-sonnet-5,claude-opus-5-5'])).out);
check('eight named keys were created', Boolean(gptOnly && claudeOnly && open && gptSonnet && gptOpus && gptTagged && sonnetOnly && sonnetOpus));

// The Anthropic upstream, per proxy: `claude.rateLimit` makes the seat answer a rejecting 429.
const upstreamHeaderNames = new Set();
const makeFetch = (claude) => async (url, init) => {
  const target = String(url);
  const h = init?.headers;
  for (const [k] of (Array.isArray(h) ? h : h instanceof Headers ? [...h.entries()] : Object.entries(h ?? {}))) upstreamHeaderNames.add(String(k).toLowerCase());
  claude.models = claude.models ?? [];
  try { const b = JSON.parse(typeof init?.body === 'string' ? init.body : Buffer.from(init?.body ?? '').toString()); if (b?.model) claude.models.push(b.model); } catch { /* not a JSON body */ }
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
const claudeC = { rateLimit: false, calls: 0, models: [] };
const claudeD = { rateLimit: false, calls: 0, models: [] };
const claudeF = { rateLimit: false, calls: 0, models: [] };
// E: the seat (a bearer) always 429s; the credits key (x-api-key) is served, and its calls recorded.
const credits = { calls: 0, models: [] };
const fetchE = async (url, init) => {
  const target = String(url);
  if (target.includes('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }, { id: 'claude-opus-5-5', type: 'model' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (target.includes('/client/presence')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  const h = init?.headers;
  const pairs = Array.isArray(h) ? h : h instanceof Headers ? [...h.entries()] : Object.entries(h ?? {});
  for (const [k] of pairs) upstreamHeaderNames.add(String(k).toLowerCase());
  const apiKey = (pairs.find(([k]) => String(k).toLowerCase() === 'x-api-key') ?? [, null])[1];
  if (apiKey === 'sk-ant-test-credits') {
    credits.calls++;
    try { credits.models.push(JSON.parse(typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString()).model); } catch { credits.models.push(null); }
    return new Response(JSON.stringify({ id: 'msg_c', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'hi from credits' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Error' } }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-5h-status': 'rejected', 'anthropic-ratelimit-unified-5h-utilization': '1.0', 'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 3600), 'retry-after': '3600' },
  });
};
await startProxy({ ...common, port: PORT_A, poolFallbackModel: `${GPT_SLUG},claude-sonnet-5`, fetchImpl: makeFetch(claudeA) });
await startProxy({ ...common, port: PORT_B, poolFallbackModel: GPT_SLUG, fetchImpl: makeFetch(claudeB) });
await startProxy({ ...common, port: PORT_C, model: 'claude-opus-5-5', poolFallbackModel: `${GPT_SLUG},claude-sonnet-5`, fetchImpl: makeFetch(claudeC) });
await startProxy({ ...common, port: PORT_D, poolFallbackModel: `${GPT_SLUG},claude-sonnet-5[1m]`, fetchImpl: makeFetch(claudeD) });
await startProxy({ ...common, port: PORT_E, poolFallbackModel: 'credits:claude-opus-5-5', creditsApiKey: 'sk-ant-test-credits', fetchImpl: fetchE });
await startProxy({ ...common, port: PORT_F, passthrough: true, fetchImpl: makeFetch(claudeF) });
for (const port of [PORT_A, PORT_B, PORT_C, PORT_D, PORT_E, PORT_F]) {
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); } }
}
const chat = (port, key, model) => fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key },
  body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] }),
});
const messages = (port, key, model, extra = {}) => fetch(`http://127.0.0.1:${port}/v1/messages`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key, ...extra },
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

  // A loopback hop authenticates with the root key and carries the client key's allowlist.
  const HOP = 'x-dario-key-models';
  const enc = (list) => Buffer.from(JSON.stringify(list)).toString('base64url');
  seen = codex.responses;
  r = await messages(PORT_B, ROOT_KEY, 'claude-sonnet-5', { [HOP]: enc(['claude-*']) }); await r.text();
  check('a root request carrying a claude-only allowlist gets no GPT fallback', r.status === 429 && codex.responses === seen, `${r.status} ${codex.responses - seen}`);
  r = await messages(PORT_B, ROOT_KEY, 'claude-sonnet-5', { [HOP]: 'not json' }); await r.text();
  check('a value that is not base64url of a list allows no fallback', r.status === 429 && codex.responses === seen, `${r.status} ${codex.responses - seen}`);
  r = await messages(PORT_B, ROOT_KEY, 'claude-sonnet-5', { [HOP]: enc(['gpt-*']) + '*' }); await r.text();
  check('a damaged encoding of a valid list allows nothing either', r.status === 429 && codex.responses === seen, `${r.status} ${codex.responses - seen}`);
  r = await messages(PORT_B, claudeOnly, 'claude-sonnet-5', { [HOP]: enc(['gpt-*']) }); await r.text();
  check('a named key cannot widen its own list with the header', r.status === 429 && codex.responses === seen, `${r.status} ${codex.responses - seen}`);
  // A continuation hop dario names itself (provider-prefixed, on a continuation leg) is checked as sent.
  r = await messages(PORT_B, ROOT_KEY, `codex:${GPT_SLUG}`, { [HOP]: enc(['claude-*']), 'x-dario-continuation': '1' }); const hb = await r.text();
  check('a continuation hop to a model the carried list leaves out is refused before it goes upstream', r.status === 429 && codex.responses === seen && hb.includes('does not fall back'), `${r.status} ${codex.responses - seen} ${hb.slice(0, 200)}`);
  r = await messages(PORT_B, ROOT_KEY, `codex:${GPT_SLUG}`, { [HOP]: enc(['gpt-*']), 'x-dario-continuation': '1' }); await r.text();
  check('...and one to a model it allows is served', r.status === 200 && codex.responses === seen + 1, `${r.status} ${codex.responses - seen}`);
  // A list whose bytes are canonical base64url but not valid UTF-8 allows nothing. ChatGPT is serving
  // here (the case above), so a decoder that replaced the bad bytes and kept "gpt-*" would let it.
  const badUtf8 = Buffer.concat([Buffer.from('["gpt-*","'), Buffer.from([0xff, 0xfe]), Buffer.from('"]')]).toString('base64url');
  seen = codex.responses;
  r = await messages(PORT_B, ROOT_KEY, 'claude-sonnet-5', { [HOP]: badUtf8 }); await r.text();
  check('a carried list that is not valid UTF-8 allows nothing, with ChatGPT able to serve', r.status === 429 && codex.responses === seen, `${r.status} ${codex.responses - seen}`);
}

header('A: ChatGPT limited, the chain names claude-sonnet-5');
{
  codex.rateLimit = true;
  let before = claudeA.calls;
  let r = await chat(PORT_A, gptOnly, GPT_SLUG); const b1 = await r.text();
  check('a gpt-only key gets a 429, not a Claude answer', r.status === 429 && r.headers.get('x-dario-pool-fallback') === null && !b1.includes('hi from claude'), `${r.status} ${b1}`);
  check('...and the Claude upstream is never asked', claudeA.calls === before, `${claudeA.calls - before} calls`);
  check('the log says the allowlist left no Claude target', logs.some((l) => l.includes("the key's allowlist holds no model in the Claude half")), logs.slice(-6).join(' | '));
  before = claudeA.calls;
  r = await chat(PORT_A, open, GPT_SLUG); const b2 = await r.text();
  check('a key with no allowlist still fails over to the Claude pool', r.status === 200 && r.headers.get('x-dario-pool-fallback') === 'claude-sonnet-5' && claudeA.calls === before + 1, `${r.status} ${r.headers.get('x-dario-pool-fallback')} ${b2.slice(0, 200)}`);
  before = claudeA.calls;
  r = await chat(PORT_A, gptOnly, GPT_SLUG); await r.text();
  check('with codex cooling, the gpt-only key still gets a 429 and no Claude call', r.status === 429 && claudeA.calls === before, `${r.status} ${claudeA.calls - before}`);
}

header('C: --model forces claude-opus-5-5, the chain names claude-sonnet-5, ChatGPT limited');
{
  codex.rateLimit = true;
  let before = claudeC.calls;
  let r = await chat(PORT_C, gptSonnet, GPT_SLUG); const b1 = await r.text();
  check('a key that allows Sonnet but not Opus gets no Claude answer: Sonnet would go up as Opus', r.status === 429 && claudeC.calls === before && !b1.includes('hi from claude'), `${r.status} ${claudeC.calls - before} ${b1.slice(0, 200)}`);
  before = claudeC.calls;
  r = await chat(PORT_C, gptOpus, GPT_SLUG); await r.text();
  check('a key that allows Opus is served, as Opus', r.status === 200 && claudeC.calls === before + 1 && claudeC.models.at(-1) === 'claude-opus-5-5', `${r.status} ${claudeC.calls - before} ${claudeC.models.at(-1)}`);
  // A chat body with no messages is handed on as it came, the --model override unapplied: Sonnet
  // goes up as Sonnet, so the pick judges Sonnet.
  const bare = (key) => fetch(`http://127.0.0.1:${PORT_C}/v1/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key },
    body: JSON.stringify({ model: GPT_SLUG, max_tokens: 16 }),
  });
  before = claudeC.calls;
  r = await bare(gptSonnet); const b3 = await r.text();
  check('a chat body with no messages: a key that allows Sonnet is served, and Sonnet is what goes up',
    r.status === 200 && claudeC.calls === before + 1 && claudeC.models.at(-1) === 'claude-sonnet-5', `${r.status} ${claudeC.calls - before} ${claudeC.models.at(-1)} ${b3.slice(0, 200)}`);
  before = claudeC.calls;
  r = await bare(gptOpus); const b4 = await r.text();
  check('...and a key that allows Opus but not Sonnet is not: Sonnet, not Opus, is what would go up',
    r.status === 429 && claudeC.calls === before, `${r.status} ${claudeC.calls - before} ${b4.slice(0, 200)}`);
}

header('D: the chain names claude-sonnet-5[1m], which the template sends as the base id');
{
  codex.rateLimit = true;
  let before = claudeD.calls;
  let r = await chat(PORT_D, gptSonnet, GPT_SLUG); await r.text();
  check('a key that allows the base id is served, and the upstream body names the base id', r.status === 200 && claudeD.calls === before + 1 && claudeD.models.at(-1) === 'claude-sonnet-5', `${r.status} ${claudeD.calls - before} ${claudeD.models?.at(-1)}`);
  before = claudeD.calls;
  r = await chat(PORT_D, gptTagged, GPT_SLUG); await r.text();
  check('a key that allows only the tagged name is refused: the base id is what would go up', r.status === 429 && claudeD.calls === before, `${r.status} ${claudeD.calls - before}`);
  // A replay whose body is not JSON never reaches a send: the front door turns it away.
  before = claudeD.calls;
  r = await fetch(`http://127.0.0.1:${PORT_D}/v1/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': ROOT_KEY, 'x-dario-key-models': Buffer.from('["*"]').toString('base64url'), 'x-dario-continuation': '1' }, body: 'not json at all' });
  const eb = await r.text();
  check('a replay whose body is not JSON is turned away at the front door with 400, and nothing goes up', r.status === 400 && claudeD.calls === before, `${r.status} ${claudeD.calls - before} ${eb.slice(0, 200)}`);
}

header('E: the Claude seat 429s mid-flight, the chain names credits:claude-opus-5-5');
{
  // The allowed request goes first: the seat answers it 429, and the switch to the key is mid-flight.
  let before = credits.calls;
  let r = await chat(PORT_E, sonnetOpus, 'claude-sonnet-5'); const b = await r.text();
  check('mid-flight: a key that allows Opus is served on the credits key, as exactly claude-opus-5-5', r.status === 200 && credits.calls === before + 1 && credits.models.at(-1) === 'claude-opus-5-5' && b.includes('hi from credits'), `${r.status} ${credits.calls - before} ${credits.models.at(-1)} ${b.slice(0, 160)}`);
  before = credits.calls;
  r = await messages(PORT_E, sonnetOnly, 'claude-sonnet-5'); await r.text();
  check('a key that allows only Sonnet gets no credits call', r.status === 429 && credits.calls === before, `${r.status} ${credits.calls - before}`);
  // A chat body with no messages comes back from the translation as it was: the credits body must
  // still name the credits target, not the client's model (which this key also allows).
  before = credits.calls;
  const nm = await fetch(`http://127.0.0.1:${PORT_E}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': sonnetOpus }, body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 16 }) });
  const nmb = await nm.text();
  check('a chat body with no messages goes to the credits key as the credits target', credits.calls === before + 1 && credits.models.at(-1) === 'claude-opus-5-5', `${nm.status} ${credits.calls - before} ${credits.models.at(-1)} ${nmb.slice(0, 160)}`);
}

header('F: passthrough, a healthy seat: a replay whose body names no model');
{
  // Passthrough sends the body as the client wrote it, so a JSON object with no model reaches the send
  // check with nothing to judge: it is refused there, a `*` list included, and nothing goes up.
  const before = claudeF.calls;
  const r = await fetch(`http://127.0.0.1:${PORT_F}/v1/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': ROOT_KEY, 'x-dario-key-models': Buffer.from('["*"]').toString('base64url'), 'x-dario-continuation': '1' },
    body: JSON.stringify({ max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] }),
  });
  const b = await r.text();
  check('the send check refuses a replay with no model, before any pattern', r.status === 429 && claudeF.calls === before && b.includes('does not fall back'), `${r.status} ${claudeF.calls - before} ${b.slice(0, 200)}`);
}

header('the carried allowlist stays inside dario');
check('no upstream request carried x-dario-key-models', !upstreamHeaderNames.has('x-dario-key-models') && !codex.leaked, [...upstreamHeaderNames].filter((n) => n.startsWith('x-dario')).join(','));

console.log = origLog;
console.log(`\n${pass} pass, ${fail} fail`);
codexStub.close();
process.exit(fail === 0 ? 0 : 1);
