#!/usr/bin/env node
// --pool-headroom-floor-mode=hard with DARIO_CODEX_API_FALLBACK (dario#2100). Seat alpha
// is held at its floor and bravo answers 429: the retry after bravo's 429 passes over
// alpha, and the request goes on to the OpenAI API while the day's cap lasts. Once it
// is spent, the 429 names the time a seat is back. A stub ChatGPT backend and a stub
// OpenAI API; nothing leaves the machine.

import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';
import { refuseOutboundFetch } from './helpers/offline-proxy.mjs';

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);

const CODEX_PORT = await freePort();
const API_PORT = await freePort();
const PROXY_PORT = await freePort();
const MODEL = 'gpt-target';
const seen = { seat: [], api: 0 };

const sse = (res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write('data: {"type":"response.created","response":{"id":"resp_1"}}\n\n');
  res.write('data: {"type":"response.output_text.delta","delta":"ok"}\n\n');
  res.end('data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
};
const codexStub = createServer((req, res) => {
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ models: [{ slug: MODEL, visibility: 'list' }] }));
  }
  if (!req.url.startsWith('/responses')) return res.writeHead(404).end();
  req.resume();
  const alias = /codex-at-([a-z]+)/.exec(req.headers.authorization ?? '')?.[1] ?? null;
  req.on('end', () => {
    seen.seat.push(alias);
    if (alias !== 'bravo') return sse(res);
    res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '600' });
    res.end(JSON.stringify({ error: { type: 'rate_limit_error', message: 'usage limit reached' } }));
  });
});
const apiStub = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    seen.api++;
    if (req.url === '/v1/responses') return sse(res);
    res.writeHead(404).end();
  });
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));
await new Promise((r) => apiStub.listen(API_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-hard-floor-api-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
process.env.DARIO_CODEX_API_FALLBACK = '1';
delete process.env.DARIO_CODEX_ACCOUNT;
delete process.env.DARIO_POOL_FALLBACK;

const LATER = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: LATER, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'codex-accounts'), { recursive: true });
for (const alias of ['alpha', 'bravo']) {
  const idToken = `x.${Buffer.from(JSON.stringify({ sub: `user-${alias}`, 'https://api.openai.com/auth': { chatgpt_account_id: `acct-${alias}` } })).toString('base64url')}.y`;
  await writeFile(join(tmpHome, '.dario', 'codex-accounts', `${alias}.json`), JSON.stringify({
    alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt: LATER,
    grantedAt: Date.now() - 86_400_000, idToken,
  }));
}
await mkdir(join(tmpHome, '.dario', 'backends'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'backends', 'openai.json'), JSON.stringify({
  provider: 'openai', name: 'openai', apiKey: 'sk-test-hard-floor', baseUrl: `http://127.0.0.1:${API_PORT}/v1`,
}));

const outbound = refuseOutboundFetch();
const { startProxy } = await import('../dist/proxy.js');
const accounts = await import('../dist/codex-accounts.js');
const backend = await import('../dist/codex-backend.js');
const usage = await import('../dist/codex-usage.js');
await startProxy({
  port: PROXY_PORT, host: '127.0.0.1', verbose: false, passthrough: false, noLiveCapture: true,
  fetchImpl: async (url) => {
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (String(url).includes('/client/presence')) return json(200, {});
    if (String(url).includes('/v1/models')) return json(200, { data: [{ id: 'claude-sonnet-5', type: 'model' }] });
    return json(500, { error: { message: 'claude must not serve a GPT request here' } });
  },
  poolHeadroomFloor: '10%',
  poolHeadroomFloorMode: process.env.TEST_SOFT_FLOOR ? undefined : 'hard',
});
for (const alias of ['alpha', 'bravo']) await backend.getCodexModelSlugs(await accounts.loadCodexAccount(alias));

const IN_TWO_HOURS = Date.now() + 2 * 3_600_000;
usage.recordCodexUsage('alpha', {
  primary: { usedPercent: 95, windowMinutes: 7 * 24 * 60, resetAt: IN_TWO_HOURS }, secondary: null,
  limitReached: null, observedAt: Date.now(), source: 'headers',
});

let last = null;
const ask = async () => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 16, messages: [{ role: 'user', content: `probe ${Math.random()}` }] }),
  });
  last = { status: r.status, via: r.headers.get('x-dario-api-fallback'), retryAfter: Number(r.headers.get('retry-after')), text: await r.text().catch(() => '') };
  return last;
};

header('a seat answers 429 while the other is held, with the day\'s API requests left');
{
  await ask();
  check('the request is served', last.status === 200, JSON.stringify(last).slice(0, 200));
  check('by the OpenAI API', last.via !== null && seen.api === 1, `${last.via} ${seen.api}`);
  check('after the seat that answered 429, and not the held one', seen.seat.join(',') === 'bravo', seen.seat.join(','));
}

header('every seat out, with the day\'s API requests spent');
{
  await new Promise((r) => setTimeout(r, 500));
  await ask();
  check('the request is refused', last.status === 429, JSON.stringify(last).slice(0, 200));
  // bravo's 429 asked for 600 s and alpha is held for two hours: the first seat back decides.
  check('with a retry-after at the first seat back', last.retryAfter > 500 && last.retryAfter <= 600, String(last.retryAfter));
  check('nothing more is sent', seen.seat.join(',') === 'bravo' && seen.api === 1, `${seen.seat.join(',')} ${seen.api}`);
}

await backend._codexBackgroundListReadsSettled();
check('every request went to a local stub', outbound.length === 0, outbound.join(', '));
codexStub.close();
apiStub.close();
await rm(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
