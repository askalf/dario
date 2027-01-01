#!/usr/bin/env node
// dario#1244 follow-up — consumers, end to end through the real proxy.
//
// A pool shared by a team: requests name their consumer with
// `x-dario-consumer`, or dario derives one from the body's user id. Asserts
// that /analytics attributes per consumer, that the log file carries the
// name, and that `--max-concurrent-per-consumer` makes a heavy consumer wait
// while another one's request goes straight through.

import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

const out = console.log.bind(console);
let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { out(`  OK ${name}`); pass++; }
  else { out(`  FAIL ${name}${detail !== undefined ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => out(`\n=== ${n} ===`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PORT = await freePort();
const tmpHome = await mkdtemp(join(tmpdir(), 'dario-consumer-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
delete process.env.DARIO_API_KEY;
delete process.env.DARIO_CODEX_BASE_URL;
delete process.env.DARIO_ADMIN;
const accountsDir = join(tmpHome, '.dario', 'accounts');
await mkdir(accountsDir, { recursive: true });
const seat = (alias, token) => JSON.stringify({
  alias, accessToken: token, refreshToken: `${token}-refresh`,
  expiresAt: Date.now() + 6 * 3_600_000, scopes: ['user:inference'],
  deviceId: `dev-${alias}`, accountUuid: `uuid-${alias}`,
});
await writeFile(join(accountsDir, 'one.json'), seat('one', 'one-token'));
await writeFile(join(accountsDir, 'two.json'), seat('two', 'two-token'));
const logFile = join(tmpHome, 'proxy.log');

// While `holding`, every upstream call waits in `held` until the test releases
// it, so what is in flight is the test's choice and not a race against a clock.
// `inflight` counts calls that have started and not finished.
let holding = false;
const held = [];
let inflight = 0;
let peakInflight = 0;
const started = [];
const fetchImpl = async (url, init) => {
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  // The proxy's own session beat, due a few seconds in: a slow run reaches it, and it is no client's call.
  if (!String(url).includes('/v1/messages')) return new Response('{}', { status: 200 });
  const h = init?.headers;
  const pairs = Array.isArray(h) ? h : h instanceof Headers ? [...h.entries()] : Object.entries(h ?? {});
  const auth = String((pairs.find(([k]) => String(k).toLowerCase() === 'authorization') ?? [, ''])[1]);
  inflight++; peakInflight = Math.max(peakInflight, inflight);
  started.push({ body: Buffer.from(init.body).toString(), bearer: auth.replace(/^Bearer\s+/i, '') });
  if (holding) await new Promise((release) => held.push(release));
  inflight--;
  return new Response(JSON.stringify({
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5',
    content: [{ type: 'text', text: 'PONG' }], stop_reason: 'end_turn', stop_sequence: null,
    usage: { input_tokens: 40, output_tokens: 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  }), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      'anthropic-ratelimit-unified-status': 'allowed',
      'anthropic-ratelimit-unified-5h-utilization': '0.10',
      'anthropic-ratelimit-unified-7d-utilization': '0.05',
      'anthropic-ratelimit-unified-representative-claim': 'five_hour',
      'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 3600),
    },
  });
};

const log = [];
for (const m of ['log', 'error', 'warn']) console[m] = (...a) => { log.push(a.map(String).join(' ')); };

const { startProxy } = await import('../dist/proxy.js');
await startProxy({
  host: '127.0.0.1', port: PORT, passthrough: false, verbose: true, noLiveCapture: true, fetchImpl,
  maxConcurrent: 8, maxQueued: 32, queueTimeoutMs: 10_000, maxConcurrentPerConsumer: 1, logFile,
  // No outbound pacing: the order below is the queue's doing, not the pacer's.
  pacingMinMs: 0, pacingJitterMs: 0,
});
const BASE = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 50; i++) { try { await fetch(`${BASE}/health`); break; } catch { await sleep(100); } }

const messages = (content, headers = {}, extraBody = {}) => fetch(`${BASE}/v1/messages`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 16, messages: [{ role: 'user', content }], ...extraBody }),
});
const analytics = async () => (await (await fetch(`${BASE}/analytics`)).json());
// True once `cond` holds, false if it has not within 8 s (under queueTimeoutMs).
const until = async (cond) => {
  for (const end = Date.now() + 8_000; Date.now() < end; await sleep(5)) if (await cond()) return true;
  return false;
};

header('attribution: header, body fallback, and none');
{
  let r = await messages('hi from alice', { 'x-dario-consumer': 'alice' }); await r.text();
  check('alice served', r.status === 200);
  r = await messages('hi from alice again', { 'x-dario-consumer': 'alice' }); await r.text();
  r = await messages('hi from bob', { 'x-dario-consumer': 'bob' }); await r.text();
  // No header: a Claude Code style metadata.user_id is hashed, session dropped.
  const cc = (s) => ({ metadata: { user_id: `user_3f9a1c_account_7c1e2b3a-0000-4000-8000-000000000001_session_${s}` } });
  r = await messages('cc turn 1', {}, cc('11111111-1111-4111-8111-111111111111')); await r.text();
  r = await messages('cc turn 2', {}, cc('22222222-2222-4222-8222-222222222222')); await r.text();
  // Neither: unattributed.
  r = await messages('anonymous', {}); await r.text();

  const a = await analytics();
  check('perConsumer present', a.perConsumer && typeof a.perConsumer === 'object');
  check('alice: 2 requests, tokens summed', a.perConsumer.alice?.requests === 2 && a.perConsumer.alice?.inputTokens === 80, JSON.stringify(a.perConsumer.alice));
  check('bob: 1 request', a.perConsumer.bob?.requests === 1);
  const hashed = Object.keys(a.perConsumer).filter((k) => k.startsWith('u_'));
  check('the two Claude Code sessions are ONE hashed consumer', hashed.length === 1 && a.perConsumer[hashed[0]].requests === 2, JSON.stringify(hashed));
  check('no raw account id leaked as a key', !Object.keys(a.perConsumer).some((k) => k.includes('7c1e2b3a')));
  check('the anonymous request is in no consumer bucket', Object.values(a.perConsumer).reduce((s, c) => s + c.requests, 0) === 5);
  check('per-account totals still count everything', Object.values(a.perAccount).reduce((s, c) => s + c.requests, 0) === 6, JSON.stringify(a.perAccount));
  check('the seats a consumer landed on are listed', Array.isArray(a.perConsumer.alice.accounts) && a.perConsumer.alice.accounts.length >= 1);
  check('queue snapshot reports the cap', a.queue?.maxConcurrentPerConsumer === 1 && typeof a.queue?.consumersActive === 'number', JSON.stringify(a.queue));
}

header('the request log and the -v usage line carry the consumer');
{
  await sleep(100);
  const lines = (await readFile(logFile, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  const alice = lines.filter((l) => l.consumer === 'alice' && l.status === 200);
  check('two alice lines in the log file', alice.length === 2, JSON.stringify(lines.map((l) => l.consumer)));
  check('hashed consumer in the log file', lines.some((l) => typeof l.consumer === 'string' && l.consumer.startsWith('u_')));
  check('anonymous line has no consumer field', lines.some((l) => l.status === 200 && !('consumer' in l)));
  check('-v usage line names the consumer', log.some((l) => /usage: .* consumer=alice$/.test(l)), log.filter((l) => l.includes('usage:')).slice(-3).join(' | '));
}

header('fairness: a consumer at the cap waits while another goes straight through');
{
  holding = true;
  started.length = 0;
  peakInflight = 0;
  const startedFor = () => started.map((s) => /alice long 1|alice long 2|bob quick/.exec(s.body)?.[0]).join(', ');
  const queued = async () => (await analytics()).queue.queued;
  const a1 = messages('alice long 1', { 'x-dario-consumer': 'alice' });
  check('alice\'s first call is in flight', await until(() => started.length === 1), startedFor());
  const a2 = messages('alice long 2', { 'x-dario-consumer': 'alice' });
  check('her second waits in the queue', await until(async () => await queued() === 1), startedFor());
  const b1 = messages('bob quick', { 'x-dario-consumer': 'bob' });
  await until(() => started.length === 2);
  check('bob started while alice\'s first call was still in flight (not behind her second)',
    startedFor() === 'alice long 1, bob quick' && await queued() === 1, startedFor());
  holding = false;
  held.shift()?.();                                    // alice's first finishes; bob's is still held
  await until(() => started.length === 3);
  check('alice\'s second call started once her first finished', startedFor() === 'alice long 1, bob quick, alice long 2', startedFor());
  for (const release of held.splice(0)) release();
  const [ra1, ra2, rb1] = await Promise.all([a1, a2, b1]);
  await Promise.all([ra1.text(), ra2.text(), rb1.text()]);
  check('all three served', ra1.status === 200 && ra2.status === 200 && rb1.status === 200);
  check('never more than two upstream calls at once (alice 1 + bob 1)', peakInflight === 2, peakInflight);
}

header('an unnamed request is never capped');
{
  holding = true;
  const reqs = [messages('anon 1'), messages('anon 2'), messages('anon 3')];
  check('three unnamed requests are in flight at once', await until(() => inflight === 3), inflight);
  holding = false;
  for (const release of held.splice(0)) release();
  const rs = await Promise.all(reqs);
  await Promise.all(rs.map((r) => r.text()));
  check('all three served', rs.every((r) => r.status === 200), rs.map((r) => r.status).join(', '));
}

out(`\nconsumer-attribution-proxy: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
