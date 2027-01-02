#!/usr/bin/env node
// DARIO_CREDITS_DAILY_CAP: the most requests a UTC day may send on the credits rung (src/credits-rung.ts).
//
// The pure half: how the setting is read and how the day's count starts over. The live half: proxies with
// one Claude seat that always answers 429, each started with its own cap, and the key's calls counted.
// Hermetic: HOME is a mkdtemp'd dir, the ChatGPT backend is a local stub, api.anthropic.com is fetchImpl.

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

let failed = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`  OK ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name} :: ${e.message}`); }
};
const KEY = 'sk-ant-test-credits-cap';
const SLUG = 'gpt-5.6-sol';

// The ChatGPT seat: lists one model and refuses every request for a second.
const codexPort = await freePort();
let codexCalls = 0;
const codex = createServer((req, res) => {
  req.resume();
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ models: [{ slug: SLUG, visibility: 'list' }] }));
  }
  codexCalls++;
  res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '1' });
  res.end(JSON.stringify({ error: { message: 'no', type: 'rate_limit_error' } }));
});
await new Promise((r) => codex.listen(codexPort, '127.0.0.1', r));

const home = await mkdtemp(join(tmpdir(), 'dario-credits-cap-'));
for (const k of Object.keys(process.env)) if (/^(DARIO_|ANTHROPIC_|OPENAI_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: home, USERPROFILE: home, DARIO_LEDGER: '0', DARIO_CODEX_BASE_URL: `http://127.0.0.1:${codexPort}` });
const seat = { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 6 * 3_600_000 };
await mkdir(join(home, '.dario', 'accounts'), { recursive: true });
await writeFile(join(home, '.dario', 'accounts', 'main.json'),
  JSON.stringify({ alias: 'main', ...seat, scopes: ['user:inference'], deviceId: 'd', accountUuid: 'u' }));
await mkdir(join(home, '.dario', 'codex-accounts'), { recursive: true });
await writeFile(join(home, '.dario', 'codex-accounts', 'live.json'), JSON.stringify({ alias: 'live', ...seat }));

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const models = () => json(200, { data: [{ id: 'claude-sonnet-5', type: 'model' }, { id: 'claude-opus-5', type: 'model' }] });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (/^http:\/\/127\.0\.0\.1[:/]/.test(String(url))) return realFetch(url, init);
  if (String(url).includes('/v1/models')) return models();
  throw new Error(`unexpected network call: ${url}`);
};

const { creditsDailyCap, creditsCounter, describeCreditsRung } = await import('../dist/credits-rung.js');
const { startProxy } = await import('../dist/proxy.js');

await check('the setting: unset is no cap, a whole number is the cap, anything else is 0', () => {
  const read = (v) => creditsDailyCap(v === undefined ? {} : { DARIO_CREDITS_DAILY_CAP: v });
  assert.deepEqual([undefined, '', '  ', '20', ' 20 ', '9999999'].map(read), [null, null, null, 20, 20, 9999999]);
  assert.deepEqual(['0', '-1', '2.5', '1e3', 'ten', '20/day', '10000000'].map(read), [0, 0, 0, 0, 0, 0, 0]);
});

await check('the count starts over with the UTC day, and without a cap it is never spent', () => {
  let now = Date.parse('2027-01-02T23:59:59Z');
  const c = creditsCounter(2, () => now);
  assert.deepEqual([c.spent(), c.take(), c.spent(), c.take(), c.spent()], [false, 1, false, 2, true]);
  now += 1000;
  assert.deepEqual([c.spent(), c.take()], [false, 1]);
  const free = creditsCounter(null, () => now);
  for (let i = 0; i < 50; i++) free.take();
  assert.equal(free.spent(), false);
});

await check('the startup line names the cap, and names it as the reason when it turns the rung off', () => {
  const chain = ['credits:claude-sonnet-5'];
  assert.match(describeCreditsRung(chain, true, 20), /at most 20 requests a UTC day/);
  assert.doesNotMatch(describeCreditsRung(chain, true, null), /at most/);
  assert.match(describeCreditsRung(chain, true, 0), /DARIO_CREDITS_DAILY_CAP is not .*inert/);
  assert.match(describeCreditsRung(chain, false, 20), /DARIO_CREDITS_API_KEY is not set.*inert/);
});

// A proxy with its own cap. `key` lists the paths the credits key was asked for.
const proxy = async (cap, chain = 'credits:claude-sonnet-5') => {
  if (cap === undefined) delete process.env.DARIO_CREDITS_DAILY_CAP; else process.env.DARIO_CREDITS_DAILY_CAP = cap;
  const port = await freePort();
  const key = [];
  await startProxy({
    host: '127.0.0.1', port, passthrough: false, verbose: false, noLiveCapture: true, poolFallbackModel: chain, creditsApiKey: KEY,
    fetchImpl: async (url, init = {}) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/models') return models();
      if (new Headers(init.headers).get('x-api-key') !== KEY) {
        const reset = String(Math.floor(Date.now() / 1000) + 300);
        return json(429, { type: 'error', error: { type: 'rate_limit_error', message: 'Error' } }, {
          'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-representative-claim': 'five_hour',
          'anthropic-ratelimit-unified-5h-utilization': '1', 'anthropic-ratelimit-unified-5h-status': 'rejected',
          'anthropic-ratelimit-unified-reset': reset, 'anthropic-ratelimit-unified-5h-reset': reset,
        });
      }
      key.push(path);
      if (path.endsWith('/count_tokens')) return json(200, { input_tokens: 3 });
      return json(200, { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'text', text: 'on the key' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
    },
  });
  const ask = async (path = '/v1/messages') => {
    const r = await realFetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'claude-opus-5', max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] }),
    });
    return { status: r.status, text: await r.text(), rung: r.headers.get('x-dario-pool-fallback'), cap: r.headers.get('x-dario-credits-cap'), retry: r.headers.get('retry-after') };
  };
  return { ask, key };
};
const messagesOn = (key) => key.filter((p) => p === '/v1/messages').length;

await check('a cap of 2: two requests go to the key, counting tokens takes none, the third is the pool\'s own 429', async () => {
  const { ask, key } = await proxy('2');
  const first = await ask();       // the seat is asked, answers 429, and the request moves to the key
  await ask('/v1/messages/count_tokens');
  await ask('/v1/messages/count_tokens');
  const second = await ask();      // the seat is parked now, so the key is chosen at selection
  assert.deepEqual([first, second].map((r) => [r.status, r.rung, r.cap]), Array(2).fill([200, 'credits:claude-sonnet-5', null]));
  const before = key.length;
  for (const path of ['/v1/messages', '/v1/chat/completions', '/v1/messages/count_tokens']) {
    const r = await ask(path);
    assert.deepEqual([path, r.status, r.rung, r.cap], [path, 429, null, 'spent']);
    assert.ok(Number(r.retry) > 0, `${path}: no retry-after`);
  }
  assert.deepEqual([messagesOn(key), key.length], [2, before]);
});

await check('the cap also holds when the request that meets it is the one that parks the seat', async () => {
  const { ask, key } = await proxy('1');
  const both = await Promise.all([ask(), ask()]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 429]);
  assert.deepEqual([both.find((r) => r.status === 429).cap, messagesOn(key)], ['spent', 1]);
});

await check('no cap: every request goes to the key, and no response speaks of one', async () => {
  const { ask, key } = await proxy(undefined);
  for (let i = 0; i < 5; i++) { const r = await ask(); assert.deepEqual([r.status, r.cap], [200, null]); }
  assert.equal(messagesOn(key), 5);
});

await check('a cap that is no whole number: the key is never asked', async () => {
  const { ask, key } = await proxy('ten');
  for (let i = 0; i < 2; i++) { const r = await ask(); assert.deepEqual([r.status, r.rung, r.cap], [429, null, null]); }
  assert.deepEqual(key, []);
});

await check('with a ChatGPT seat before the rung, a spent cap leaves that seat\'s own refusal to the client', async () => {
  const { ask, key } = await proxy('1', `${SLUG},credits:claude-sonnet-5`);
  const first = await ask();
  assert.deepEqual([first.status, first.rung, messagesOn(key), codexCalls], [200, 'credits:claude-sonnet-5', 1, 1]);
  await new Promise((r) => setTimeout(r, 1300));   // the ChatGPT seat can be asked again
  const second = await ask();
  assert.deepEqual([second.status, second.cap, messagesOn(key), codexCalls], [429, 'spent', 1, 2]);
  assert.equal(JSON.parse(second.text).account, 'live');
});

codex.close();
console.log(failed === 0 ? '\nall passed' : `\n${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
