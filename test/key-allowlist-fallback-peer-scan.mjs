#!/usr/bin/env node
// A named key's model allowlist also decides which codex PEER the Claude-to-codex fallback scans to.
//
// tryCodexPoolFallback picks the fallback model per seat and, before each attempt, scans for the
// next seat that could serve one (nextFallbackPeer). Whether that peer exists decides whether the
// seat being tried may decline its 429 to retry on the peer. The pick asks the request's key
// allowlist; the scan has to ask it too. Otherwise a peer that lists only a model the key refuses
// counts as a retry target: the limited seat declines, the peer has nothing the key allows, and the
// client gets the Claude seat's 429 in place of the ChatGPT seat's own, which names the seat.
//
// Two codex seats: alpha lists ALLOWED and answers 429; bravo lists only REFUSED. The chain is
// ALLOWED,REFUSED. A key allowed claude-* and ALLOWED, whose Claude seat is limited, must see
// alpha's own 429 and never reach bravo. A key with no allowlist must still be served by bravo as
// REFUSED.
//
// Hermetic: mkdtemp HOME with one Claude seat and two codex seats, a local stub ChatGPT backend
// that answers /models per seat, Anthropic via fetchImpl. No network.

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
const ROOT_KEY = 'root-secret-for-the-test';
const ALLOWED = 'gpt-6.2-sol';
const REFUSED = 'gpt-5.6-terra';
const SEAT_MODELS = { alpha: [ALLOWED], bravo: [REFUSED] };

const state = { rateLimit: new Set(['alpha']), seen: [] };
const bearerAlias = (req) => {
  const m = /codex-at-([a-z]+)/i.exec(req.headers['authorization'] || '');
  return m ? m[1] : null;
};
const codexStub = createServer((req, res) => {
  const alias = bearerAlias(req);
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: (SEAT_MODELS[alias] ?? []).map((slug) => ({ slug, visibility: 'list' })) }));
    return;
  }
  if (req.url.startsWith('/responses')) {
    req.on('data', () => {});
    req.on('end', () => {
      state.seen.push(alias);
      if (state.rateLimit.has(alias)) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '120' });
        res.end(JSON.stringify({ error: { message: 'the seat itself is rate limited', type: 'rate_limit_error' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"response.created","response":{"id":"resp_1"}}\n\n');
      res.write('data: {"type":"response.output_text.delta","delta":"ok"}\n\n');
      res.write('data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
      res.end();
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

// HOME before importing any dist module: the accounts modules resolve their dirs at load.
const tmpHome = await mkdtemp(join(tmpdir(), 'dario-key-allowlist-peer-scan-'));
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
for (const alias of Object.keys(SEAT_MODELS)) {
  await writeFile(join(tmpHome, '.dario', 'codex-accounts', `${alias}.json`), JSON.stringify({
    alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt: SIX_HOURS,
  }));
}

const runCli = (args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env }, cwd: tmpHome });
  let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
  p.on('close', (code) => resolve({ code, out: o }));
});
const secretIn = (s) => (s.match(/dk_[0-9a-f]{48}/) ?? [null])[0];
const narrow = secretIn((await runCli(['keys', 'create', 'narrow', `--models=claude-*,${ALLOWED}`])).out);
const open = secretIn((await runCli(['keys', 'create', 'open'])).out);
check('two named keys were created', Boolean(narrow && open));

// The Claude seat answers every request with a rejecting 429.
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
  poolFallbackModel: `${ALLOWED},${REFUSED}`, fetchImpl: anthropicFetch,
});
for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${PROXY_PORT}/health`); break; } catch { await sleep(100); } }
const ask = async (key, model = 'claude-sonnet-5') => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': key },
    body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: `peer scan probe ${Math.random()}` }] }),
  });
  return { status: r.status, fallback: r.headers.get('x-dario-pool-fallback'), body: await r.text().catch(() => '') };
};

header('a peer that lists only a refused model is no retry target');
{
  // The scan reads each peer's CACHED model list, and a peer whose list is unknown is always worth a
  // try, so bravo has to have served once for its list to be known. A pin routes one open-key
  // request for REFUSED at it, as codex-pool-peer-model-scan.mjs does.
  const before = state.seen.length;
  process.env.DARIO_CODEX_ACCOUNT = 'bravo';
  const r = await ask(open, REFUSED);
  delete process.env.DARIO_CODEX_ACCOUNT;
  check('warm-up: the pinned bravo served its own model', r.status === 200 && state.seen.slice(before).join() === 'bravo', `${r.status} ${state.seen.slice(before)}`);
}
{
  const before = state.seen.length;
  const r = await ask(narrow);
  const touched = state.seen.slice(before);
  check('the narrow key gets a 429', r.status === 429, `${r.status} ${r.body.slice(0, 200)}`);
  check('...asked of alpha as the model it allows', r.fallback === ALLOWED && touched.join() === 'alpha', `${r.fallback} ${touched}`);
  check("...and it is alpha's own 429: bravo was no retry target, so alpha did not decline", /"account":"alpha"/.test(r.body), r.body.slice(0, 300));
}
{
  const before = state.seen.length;
  const r = await ask(open);
  const touched = state.seen.slice(before);
  check('a key with no allowlist is still served, by bravo as REFUSED', r.status === 200 && r.fallback === REFUSED && touched.at(-1) === 'bravo', `${r.status} ${r.fallback} ${touched}`);
}

console.log = origLog;
console.log(`\n${pass} pass, ${fail} fail`);
codexStub.close();
process.exit(fail === 0 ? 0 : 1);
