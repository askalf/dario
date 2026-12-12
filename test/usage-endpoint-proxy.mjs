#!/usr/bin/env node
/**
 * GET /usage through a real proxy with a scripted upstream (dario#2000): gated
 * exactly like /accounts (the root key opens it, no credential and the
 * read-only analytics token do not), and after one served request the seat
 * carries its windows, its reading age and a weekly pace. `dario usage
 * --statusline` reads the same port.
 */
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

let pass = 0, fail = 0;
// Written straight to stdout: console is captured below to keep the proxy's own log quiet.
const check = (name, cond, detail) => {
  if (cond) { process.stdout.write(`  OK ${name}\n`); pass++; }
  else { process.stdout.write(`  FAIL ${name}${detail !== undefined ? ' :: ' + String(detail).slice(0, 500) : ''}\n`); fail++; }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ROOT_KEY = 'root-secret-for-the-usage-test';
const ANALYTICS_TOKEN = 'read-only-analytics-token-usage';
const tmpHome = await mkdtemp(join(tmpdir(), 'dario-usage-endpoint-'));
process.env.HOME = tmpHome; process.env.USERPROFILE = tmpHome;
process.env.DARIO_API_KEY = ROOT_KEY;
process.env.DARIO_ANALYTICS_TOKEN = ANALYTICS_TOKEN;
process.env.DARIO_IGNORE_CC_CREDENTIALS = '1';
delete process.env.DARIO_CODEX_BASE_URL;
delete process.env.DARIO_ADMIN; delete process.env.DARIO_ADMIN_TOKEN;
delete process.env.DARIO_KEYS; delete process.env.DARIO_KEYS_PATH;
process.env.DARIO_LEDGER = '0';
// No background /wham/usage reads: the Codex seat below stays unread.
process.env.DARIO_CODEX_USAGE_POLL_MS = '0';
delete process.env.DARIO_CODEX_ACCOUNT;
const codexDir = join(tmpHome, '.dario', 'codex-accounts');
await mkdir(codexDir, { recursive: true });
await writeFile(join(codexDir, 'cx.json'), JSON.stringify({ alias: 'cx', accessToken: 'cx-access-token', refreshToken: 'cx-refresh-token', expiresAt: Date.now() + 3_600_000 }));
const accountsDir = join(tmpHome, '.dario', 'accounts');
await mkdir(accountsDir, { recursive: true });
await writeFile(join(accountsDir, 'one.json'), JSON.stringify({
  alias: 'one', accessToken: 'one-token', refreshToken: 'one-token-refresh',
  expiresAt: Date.now() + 6 * 3_600_000, scopes: ['user:inference'], deviceId: 'dev-one', accountUuid: 'uuid-one',
}));

// Half the week gone and 40% of it used: the dario#2000 worked example, +52.5.
const reset7d = Math.floor((Date.now() + 3.5 * 24 * 3_600_000) / 1000);
// Stated apart from the representative reset (an hour out), so the report's
// five-hour reset shows which one it took.
const reset5h = Math.floor(Date.now() / 1000) + 2 * 3600;
const fetchImpl = async (url) => {
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response(JSON.stringify({
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5',
    content: [{ type: 'text', text: 'PONG' }], stop_reason: 'end_turn', stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  }), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'anthropic-ratelimit-unified-representative-claim': 'five_hour',
      'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 3600),
      'anthropic-ratelimit-unified-status': 'allowed',
      'anthropic-ratelimit-unified-5h-utilization': '0.10',
      'anthropic-ratelimit-unified-5h-reset': String(reset5h),
      'anthropic-ratelimit-unified-7d-utilization': '0.40',
      'anthropic-ratelimit-unified-7d-reset': String(reset7d),
    },
  });
};

const log = [];
for (const m of ['log', 'error', 'warn']) console[m] = (...a) => { log.push(a.map(String).join(' ')); };
const out = (...a) => process.stdout.write(a.join(' ') + '\n');
const { startProxy } = await import('../dist/proxy.js');
const { usageStatusline } = await import('../dist/usage-report.js');

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
await startProxy({ host: '127.0.0.1', port: PORT, verbose: false, noLiveCapture: true, fetchImpl, pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false });
for (let i = 0; i < 50; i++) { try { await fetch(`${BASE}/health`); break; } catch { await sleep(100); } }
const get = (path, headers = {}, method = 'GET') => fetch(`${BASE}${path}`, { headers, method });

out('=== the gate is /accounts\' gate ===');
{
  check('no credential is 401', (await get('/usage')).status === 401);
  check('the analytics token is 401', (await get('/usage', { Authorization: `Bearer ${ANALYTICS_TOKEN}` })).status === 401);
  check('/accounts answers the analytics token the same way', (await get('/accounts', { Authorization: `Bearer ${ANALYTICS_TOKEN}` })).status === 401);
  const r = await get('/usage', { 'x-api-key': ROOT_KEY });
  check('the root key is 200', r.status === 200, r.status);
  const body = await r.json();
  check('the Claude seat is listed before any reading', body.seats.length === 2 && body.seats[0].alias === 'one' && body.seats[0].windows.length === 0 && body.seats[0].pace7dReason === 'no-reading', JSON.stringify(body.seats));
  check('a POST is not served as the report', (await get('/usage', { 'x-api-key': ROOT_KEY }, 'POST')).status !== 200);
  check('statusline without the key says so', await usageStatusline(PORT, fetch, {}) === 'dario: proxy wants a key (set DARIO_API_KEY)');
}

out('=== after one served request ===');
{
  const r = await fetch(`${BASE}/v1/messages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': ROOT_KEY },
    body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 5, messages: [{ role: 'user', content: 'ping' }] }),
  });
  check('request served', r.status === 200, r.status);
  await sleep(100);
  const body = await (await get('/usage', { 'x-api-key': ROOT_KEY })).json();
  const seat = body.seats[0];
  check('provider claude', seat.provider === 'claude');
  check('5h and 7d windows', seat.windows.map((w) => w.name).join(',') === '5h,7d', JSON.stringify(seat.windows));
  check('used percentages from the headers', seat.windows[0].usedPercent === 10 && seat.windows[1].usedPercent === 40, JSON.stringify(seat.windows));
  check('5h reset from the 5h-reset header', seat.windows[0].resetAt === reset5h * 1000);
  check('7d reset from the 7d-reset header', seat.windows[1].resetAt === reset7d * 1000);
  check('a fresh reading', typeof seat.readingAgeMs === 'number' && seat.readingAgeMs < 60_000, seat.readingAgeMs);
  check('pace is the worked example, within rounding', typeof seat.pace7d === 'number' && Math.abs(seat.pace7d - 52.5) <= 0.2 && seat.pace7dReason === null, `${seat.pace7d} ${seat.pace7dReason}`);
  check('summary names the seat as lead', body.summary.claude.lead === 'one' && body.summary.claude.seats === 1 && body.summary.claude.withPace === 1, JSON.stringify(body.summary));
  check('each window carries its measurement time', seat.windows.every((w) => typeof w.observedAt === 'number' && w.observedAt === seat.observedAt));
  // Routing gives a new conversation an unread Codex seat (it counts as full
  // headroom), so the lead is that seat, read or not.
  const cx = body.seats.find((s) => s.provider === 'codex');
  check('the Codex seat is listed with no reading', cx?.alias === 'cx' && cx.windows.length === 0 && cx.observedAt === null && cx.pace7dReason === 'no-reading', JSON.stringify(cx));
  check('the Codex lead is the seat routing would pick', body.summary.codex.seats === 1 && body.summary.codex.lead === 'cx', JSON.stringify(body.summary.codex));
  check('no credential in the answer', !JSON.stringify(body).includes('one-token') && !JSON.stringify(body).includes('cx-access-token'));
  const line = await usageStatusline(PORT, fetch, { DARIO_API_KEY: ROOT_KEY });
  check('statusline', /^claude:one 5h 10% 7d 40% pace \+5[23]%  codex:cx no reading yet$/.test(line), line);
}

out(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
