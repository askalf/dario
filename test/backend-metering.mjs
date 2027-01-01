#!/usr/bin/env node
// What API-key backends are charged at (src/backend-meter.ts): the tokens of every reply, the price
// somebody stated, and what a key's daily budget makes of both.
//
// First the pieces by themselves, then the real proxy in front of loopback servers that report
// their usage, refuse to be asked for it, never report it, or break off.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv, refuseOutboundFetch } from './helpers/offline-proxy.mjs';

isolateProxyEnv();
const home = await mkdtemp(join(tmpdir(), 'dario-backend-metering-'));
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, DARIO_LEDGER_PATH: join(home, 'ledger.json'), DARIO_KEYS_PATH: join(home, 'keys.json'),
  DARIO_CODEX_USAGE_POLL_MS: '0', DARIO_IGNORE_CC_CREDENTIALS: '1', DARIO_NO_BUN: '1',
});
refuseOutboundFetch();

let pass = 0;
const check = async (label, fn) => { await fn(); console.log(`  OK ${label}`); pass++; };
const near = (got, want, what) => assert(Math.abs(got - want) < 1e-9, `${what ?? 'usd'}: ${got}, not ${want}`);

const { ReplyMeter, askForUsage, backendReservation, readChatUsage, costOn, parseBackendPrice, rateOn } = await import('../dist/backend-meter.js');
const { addToLedger, consumerDayUsage, emptyLedger, formatLedgerSummary, parseLedger, priceLedger, summarizeLedger } = await import('../dist/ledger.js');
const { Analytics, BACKEND_CLAIM } = await import('../dist/analytics.js');
const { saveBackend, listBackends } = await import('../dist/openai-backend.js');
const { createKey } = await import('../dist/keys.js');
const { startProxy } = await import('../dist/proxy.js');

const at = (baseUrl, prices) => ({ provider: 'openai', name: 'b', apiKey: 'k', baseUrl, ...(prices ? { prices } : {}) });
const LOCAL = 'http://127.0.0.1:1/v1';

// ── price ──

await check('a price is read, and nothing else is', () => {
  assert.deepEqual(parseBackendPrice('3/15'), { input: 3, output: 15 });
  assert.deepEqual(parseBackendPrice(' $0.59 / $0.79 / 0.1 '), { input: 0.59, output: 0.79, cachedInput: 0.1 });
  assert.deepEqual(parseBackendPrice('Free'), { input: 0, output: 0 });
  for (const no of ['', '3', '3/', '/15', '3/15/1/1', '-3/15', '3/x', '1e3/1', 'NaN/1', 'freebie']) assert.equal(parseBackendPrice(no), null, no);
});

await check('a price holds for its model, then for every other, and a model name is never looked up as anything else', () => {
  const b = at(LOCAL, { big: { input: 3, output: 15, cachedInput: 0.3 }, '*': { input: 1, output: 2 } });
  assert.deepEqual(rateOn(b, 'big'), { input: 3, output: 15, cacheRead: 0.3, cacheCreate: 3, cacheCreate1h: 3 });
  assert.equal(rateOn(b, 'small').output, 2);
  assert.equal(rateOn(at(LOCAL, { big: { input: 3, output: 15 } }), 'small'), null);
  for (const name of ['constructor', '__proto__', 'toString']) assert.equal(rateOn(at(LOCAL, { big: { input: 3, output: 15 } }), name), null, name);
  for (const name of ['constructor', '__proto__', 'toString']) assert.equal(rateOn(b, name).output, 2, `${name} is any other model`);
  for (const bad of [{ input: '3', output: 15 }, { input: 3 }, { input: -1, output: 1 }, 'free', null, { input: 1, output: 1, cachedInput: 'x' }]) {
    assert.equal(rateOn(at(LOCAL, { '*': bad }), 'm'), null, JSON.stringify(bad));
  }
});

await check('only OpenAI\'s own host is charged at OpenAI\'s list price, for a model on that list', () => {
  const openai = at('https://api.openai.com/v1');
  assert.equal(rateOn(openai, 'gpt-5.5').output, 30);
  assert.equal(rateOn(openai, 'gpt-unheard-of'), null);
  assert.equal(rateOn(openai, 'claude-sonnet-5'), null);
  assert.equal(rateOn(at('https://gateway.example.invalid/v1'), 'gpt-5.5'), null, 'a gateway sets its own');
  assert.equal(rateOn(at('https://api.openai.com/v1', { 'gpt-5.5': { input: 1, output: 1 } }), 'gpt-5.5').output, 1, 'a stated price comes first');
});

// ── usage ──

await check('a usage block is split into what was new, read from a cache and written to one', () => {
  const used = readChatUsage({ prompt_tokens: 100, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 10 }, completion_tokens_details: { reasoning_tokens: 20 } });
  assert.deepEqual(used, { inputTokens: 30, outputTokens: 50, cacheReadTokens: 60, cacheCreateTokens: 10, reasoningTokens: 20, reportedCost: null, estimated: false });
  assert.equal(readChatUsage({ prompt_tokens: 10, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 99 } }).inputTokens, 0, 'never below zero');
  for (const none of [null, undefined, {}, [], { prompt_tokens: 0, completion_tokens: 0 }, { prompt_tokens: 'x' }]) assert.equal(readChatUsage(none), null);
});

await check('a cost the reply states counts on OpenRouter alone, and not when another bill comes with it', () => {
  const usage = { prompt_tokens: 1_000_000, completion_tokens: 0, cost: 0.25 };
  const router = at('https://openrouter.ai/api/v1');
  assert.equal(costOn(router, 'm', readChatUsage(usage)), 0.25);
  assert.equal(costOn(at('https://openrouter.ai/api/v1', { '*': { input: 9, output: 9 } }), 'm', readChatUsage(usage)), 0.25, 'what was charged beats what was expected');
  assert.equal(costOn(at(LOCAL), 'm', readChatUsage(usage)), null);
  assert.equal(costOn(router, 'm', readChatUsage({ ...usage, is_byok: true })), null);
  near(costOn(at(LOCAL, { '*': { input: 2, output: 4, cachedInput: 1 } }), 'm', readChatUsage({ prompt_tokens: 1_000_000, completion_tokens: 500_000, prompt_tokens_details: { cached_tokens: 400_000 } })), 1.2 + 0.4 + 2);
});

await check('a stream is asked for its usage once, and only a stream', () => {
  const asked = JSON.parse(askForUsage({ model: 'm', stream: true, stream_options: { other: 1, include_usage: false } }));
  assert.deepEqual(asked, { model: 'm', stream: true, stream_options: { other: 1, include_usage: true } });
  assert.equal(askForUsage({ stream: true, stream_options: { include_usage: true } }), null);
  for (const stream of [undefined, false, 'true', 1]) assert.equal(askForUsage({ stream }), null);
});

const TEXT = ['data: {"choices":[{"index":0,"delta":{"content":"caf\u00e9 \u{1F600}"}}]}\n\n', ': keep-alive\n\n', 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":null}\r\n\r\n'];
const USAGE = 'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n';
const DONE = 'data: [DONE]\n\n';
await check('the chunk dario asked for stays with dario, wherever the network cuts the stream, and every other byte goes on', () => {
  const sent = Buffer.from([...TEXT, USAGE, DONE].join(''));
  for (let size = 1; size <= sent.length; size++) {
    const through = (hide) => {
      const meter = new ReplyMeter(hide);
      const out = [];
      for (let i = 0; i < sent.length; i += size) out.push(meter.stream(sent.subarray(i, i + size)));
      out.push(meter.streamEnd());
      return [Buffer.concat(out).toString(), meter.used({})];
    };
    const [hidden, used] = through(true);
    assert.equal(hidden, [...TEXT, DONE].join(''), `in pieces of ${size}`);
    assert.deepEqual([used.inputTokens, used.outputTokens, used.estimated], [7, 3, false]);
    assert.equal(through(false)[0], sent.toString());
  }
  const open = new ReplyMeter(true);
  assert.equal(Buffer.concat([open.stream(Buffer.from(`${TEXT[0]}${USAGE.trimEnd()}`)), open.streamEnd()]).toString(), TEXT[0], 'a last event without its blank line');
  assert.equal(open.used({}).inputTokens, 7);
  const cut = new ReplyMeter(true);
  assert.equal(Buffer.concat([cut.stream(Buffer.from(`${TEXT[0]}data: {"cho`)), cut.streamEnd()]).toString(), `${TEXT[0]}data: {"cho`);
  const both = new ReplyMeter(true);
  const withChoice = 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n';
  assert.equal(both.stream(Buffer.from(withChoice)).toString(), withChoice, 'usage beside a choice is the client\'s too');
});

await check('a reply without usage is estimated from both sides, and one that never began is nothing', () => {
  const meter = new ReplyMeter(false);
  assert.equal(meter.used({ messages: 'x'.repeat(400) }), null);
  meter.see({ choices: [] });
  assert.equal(meter.used({}), null);
  meter.see({ choices: [{ delta: { content: 'x'.repeat(40), reasoning_content: 'y'.repeat(40), tool_calls: [{ function: { name: 'read', arguments: 'z'.repeat(36) } }] } }] });
  const used = meter.used({ content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(100_000)}` } }], text: 'x'.repeat(400) });
  assert.equal(used.outputTokens, 30);
  assert(used.inputTokens > 100 && used.inputTokens < 150, `an image is not counted by its length: ${used.inputTokens}`);
  assert.equal(used.estimated, true);
  const odd = new ReplyMeter(false);
  odd.whole('not json at all!');
  assert.equal(odd.used({}).outputTokens, 4);
});

await check('a request is held at every choice\'s own limit, at the backend\'s price', () => {
  const b = at(LOCAL, { '*': { input: 0, output: 1000 } });
  near(backendReservation(b, 'm', { max_tokens: 1000 }, 30).usd, 1);
  near(backendReservation(b, 'm', { max_tokens: 10, max_completion_tokens: 1000, n: 3 }, 30).usd, 3);
  assert.equal(backendReservation(b, 'm', { max_tokens: 1000, n: 3 }, 30).tokens, 3010);
  assert.equal(backendReservation(at(LOCAL), 'm', {}, 30).tokens, 8192 + 10);
});

// ── ledger ──

const now = Date.now();
const row = (over) => ({
  timestamp: now, consumer: 'bot', account: 'desk', model: 'desk:claude-sonnet-5', inputTokens: 600, outputTokens: 400, cacheReadTokens: 0, cacheCreateTokens: 0,
  thinkingTokens: 100, costUsd: 0.5, claim: BACKEND_CLAIM, util5h: 0, util7d: 0, overageUtil: 0, latencyMs: 1, status: 200, isStream: false, isOpenAI: true, ...over,
});
await check('the ledger keeps what a backend\'s row cost, and never prices it as the plan\'s model of that name', () => {
  const file = emptyLedger(now);
  for (const r of [row(), row({ costUsd: null }), row({ costUsd: 0.25, status: 499 }), row({ status: 500 }), row({ model: 'claude-sonnet-5', costUsd: undefined, claim: 'five_hour', outputTokens: 1_000_000, inputTokens: 0 })]) addToLedger(file, r);
  const read = parseLedger(JSON.stringify(file));
  assert.deepEqual(read.days, file.days);
  const s = summarizeLedger(read, 'p', now);
  near(s.meteredCost, 0.75);
  near(s.apiEquivalentCost, 10);
  assert.deepEqual(s.perBackend, { desk: { requests: 3, tokens: 3000, cost: 0.75, unpriced: 1 } });
  assert.deepEqual([s.perModel['desk:claude-sonnet-5'].provider, s.perModel['desk:claude-sonnet-5'].inputTokens, s.perModel['claude-sonnet-5'].provider], ['backend', 1800, 'anthropic']);
  assert.equal(s.perProvider.anthropic.requests, 1, 'the plan\'s own');
  near(s.perConsumer.bot.meteredCost, 0.75);
  near(consumerDayUsage(read, 'bot', now).usd, 10.75);
  assert.equal(consumerDayUsage(read, 'bot', now).tokens, 1_003_000);
  near(Object.values(priceLedger(read).days)[0]['desk:claude-sonnet-5'].metered, 0.75);
  const text = formatLedgerSummary(s).join('\n');
  assert.match(text, /desk +\$0\.75 +3 reqs, 3\.0k tokens +\(1 without a price: dario backend price desk/);
  assert.match(text, /covered by subscriptions/);
});

await check('without a plan the summary says nothing about one', () => {
  const file = emptyLedger(now);
  addToLedger(file, row({ costUsd: 0 }));
  const text = formatLedgerSummary(summarizeLedger(file, 'p', now)).join('\n');
  assert.doesNotMatch(text, /subscription|Today/);
  assert.match(text, /desk +\$0 +1 req, 1\.0k tokens$/);
  const unpriced = emptyLedger(now);
  addToLedger(unpriced, row({ costUsd: null }));
  assert.match(formatLedgerSummary(summarizeLedger(unpriced, 'p', now)).join('\n'), /desk +no price +1 req/);
});

await check('a backend\'s row does not read as an empty plan window', () => {
  const a = new Analytics();
  a.record(row({ model: 'claude-sonnet-5', costUsd: undefined, claim: 'five_hour', util5h: 0.6, util7d: 0.3 }));
  a.record(row());
  const s = a.summary();
  assert.deepEqual(s.utilization, { lastUtil5h: 0.6, lastUtil7d: 0.3 });
  assert.equal(s.window.billingBucketBreakdown.api, 1);
  near(s.perModel['desk:claude-sonnet-5'].estimatedCost, 0.5);
});

// ── the real proxy ──

const servers = [];
const seen = {};
const held = [];
/** A server under `name`; `answer` gets the request it was sent and the response to write. */
const serve = async (name, answer, prices) => {
  seen[name] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    seen[name].push(body);
    answer(body, res);
  });
  const port = await freePort();
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  servers.push(server);
  await saveBackend({ provider: 'openai', name, apiKey: 'k', baseUrl: `http://127.0.0.1:${port}/v1`, ...(prices ? { prices } : {}) });
};
const sse = (res) => res.writeHead(200, { 'content-type': 'text/event-stream' });
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const reply = { id: 'c', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 3 } };
// As OpenAI does it: the usage of a stream comes when it is asked for, in a chunk of its own.
const likeOpenAI = (body, res) => {
  if (body.stream !== true) return json(res, 200, reply);
  sse(res);
  res.end([...TEXT, ...(body.stream_options?.include_usage === true ? [USAGE] : []), DONE].join(''));
};
const PRICE = { '*': { input: 1000, output: 10_000 } };      // 7 in and 3 out cost $0.037
await serve('paid', likeOpenAI, PRICE);
await serve('unpriced', likeOpenAI);
await serve('free', likeOpenAI, { '*': { input: 0, output: 0 } });
await serve('strict', (body, res) => (body.stream_options ? json(res, 422, { detail: [{ loc: ['body', 'stream_options'], msg: 'Extra inputs are not permitted' }] }) : likeOpenAI(body, res)), PRICE);
await serve('picky', (_, res) => json(res, 400, { error: { message: 'no such model' } }), PRICE);
await serve('silent', (body, res) => { sse(res); res.end(`data: {"choices":[{"index":0,"delta":{"content":"${'x'.repeat(4000)}"}}]}\n\n${DONE}`); }, PRICE);
await serve('cut', (body, res) => { sse(res); res.write(`data: {"choices":[{"index":0,"delta":{"content":"${'x'.repeat(4000)}"}}]}\n\n`); setTimeout(() => res.destroy(), 30); }, PRICE);
await serve('hang', (body, res) => { sse(res); res.write(`data: {"choices":[{"index":0,"delta":{"content":"${'x'.repeat(4000)}"}}]}\n\n`); held.push(res); }, PRICE);

const file = { version: 1, keys: [] };
const keys = {};
for (const [name, budget] of Object.entries({
  plain: null, tokens: { tokensPerDay: 25 }, usd: { usdPerDay: 0.05 }, usd2: { usdPerDay: 5 }, burst: { usdPerDay: 5 }, rung: { usdPerDay: 5 },
  one: { usdPerDay: 100 }, two: { usdPerDay: 100 }, three: { usdPerDay: 100 }, four: { usdPerDay: 100 }, messages: { usdPerDay: 100 },
})) {
  const made = createKey(file, name, budget ? { budget: { usdPerDay: budget.usdPerDay, tokensPerDay: budget.tokensPerDay } } : {});
  if (!file.keys.includes(made.record)) file.keys.push(made.record);
  keys[name] = made.secret;
}
await writeFile(process.env.DARIO_KEYS_PATH, JSON.stringify(file));
await mkdir(join(home, '.dario', 'accounts'), { recursive: true });
await writeFile(join(home, '.dario', 'accounts', 'one.json'), JSON.stringify({ alias: 'one', accessToken: 'a', refreshToken: 'r', expiresAt: now + 6 * 3_600_000, scopes: ['user:inference'], deviceId: 'd', accountUuid: 'u' }));
const ROOT = 'root-secret-for-the-metering-test';
process.env.DARIO_API_KEY = ROOT;
const reset = String(Math.floor(now / 1000) + 3600);
/** The plan is spent: every request to it is a 429. */
const spent = async (url) => (String(url).includes('/v1/models')
  ? new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), { headers: { 'content-type': 'application/json' } })
  : new Response('{"type":"error","error":{"type":"rate_limit_error","message":"spent"}}', { status: 429, headers: { 'content-type': 'application/json', 'anthropic-ratelimit-unified-representative-claim': 'five_hour', 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-reset': reset, 'anthropic-ratelimit-unified-5h-reset': reset, 'anthropic-ratelimit-unified-5h-utilization': '1.02', 'anthropic-ratelimit-unified-7d-utilization': '0.05' } }));
const proxies = [];
const start = async (opts = {}) => {
  const port = await freePort();
  proxies.push(await startProxy({ host: '127.0.0.1', port, keys: true, pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false, fetchImpl: spent, logFile: join(home, 'requests.log'), ...opts, noLiveCapture: true }));
  return `http://127.0.0.1:${port}`;
};
const messages = [{ role: 'user', content: 'hi' }];
const say = console.log;
console.log = console.warn = () => {};
const base = await start();
console.log = say;
const post = async (key, body, path = '/v1/chat/completions', to = base) => {
  const res = await fetch(`${to}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${keys[key]}` }, body: JSON.stringify({ messages, ...body }) });
  return { status: res.status, headers: res.headers, text: await res.text().catch(() => '') };
};
const analytics = async () => (await fetch(`${base}/analytics`, { headers: { 'x-api-key': ROOT } })).json();
/** What a key has used today, once it is at least `want` tokens: the row is filed as the reply ends. */
const usedBy = async (key, want = 1) => {
  let b;
  for (let i = 0; i < 60; i++) {
    b = (await analytics()).budgets[key];
    if (b.usedTokens >= want) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  return b;
};

try {
  await check('a stream counts its real usage and the client sees the stream it asked for', async () => {
    const quiet = await post('one', { model: 'paid:m', stream: true });
    assert.equal(quiet.text, [...TEXT, DONE].join(''));
    assert.deepEqual(seen.paid.at(-1).stream_options, { include_usage: true });
    near((await usedBy('one', 10)).usedUsd, 0.037);
    const asking = await post('one', { model: 'paid:m', stream: true, stream_options: { include_usage: true } });
    assert.equal(asking.text, [...TEXT, USAGE, DONE].join(''));
    assert.equal((await post('one', { model: 'paid:m' })).text, JSON.stringify(reply));
    assert.equal(seen.paid.at(-1).stream_options, undefined);
    const used = await usedBy('one', 30);
    assert.equal(used.usedTokens, 30);
    near(used.usedUsd, 0.111);
  });

  await check('a backend that refuses the field gets the request without it, and is not asked again', async () => {
    for (let i = 0; i < 2; i++) assert.equal((await post('plain', { model: 'strict:m', stream: true })).text, [...TEXT, DONE].join(''));
    assert.deepEqual(seen.strict.map((b) => b.stream_options !== undefined), [true, false, false]);
    assert.equal((await post('plain', { model: 'strict:m', stream: true, max_tokens: 9 }, '/v1/messages')).status, 200);
    assert.deepEqual(seen.strict.map((b) => b.stream_options !== undefined), [true, false, false, false], 'on the other endpoint too');
    const other = await post('plain', { model: 'picky:m', stream: true });
    assert.deepEqual([other.status, other.text, seen.picky.length], [400, '{"error":{"message":"no such model"}}', 1]);
  });

  await check('a reply that never says, breaks off or is left still counts', async () => {
    await post('two', { model: 'silent:m', stream: true });
    const silent = await usedBy('two', 1000);
    assert(silent.usedTokens >= 1000 && silent.usedTokens < 1100 && silent.usedUsd >= 10, JSON.stringify(silent));
    await post('three', { model: 'cut:m', stream: true }).catch(() => {});
    assert((await usedBy('three', 1000)).usedTokens >= 1000);
    for (const [path, want] of [['/v1/chat/completions', 1000], ['/v1/messages', 2000]]) {
      await new Promise((resolve, reject) => {
        const url = new URL(base);
        const req = request({ host: url.hostname, port: url.port, path, method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${keys.four}` } }, (res) => {
          let got = '';
          res.on('data', (d) => { got += d; if (got.includes('x'.repeat(4000))) { req.destroy(); resolve(); } });
          res.on('error', () => {});
        });
        req.on('error', reject);
        req.end(JSON.stringify({ model: 'hang:m', stream: true, max_tokens: 99, messages }));
      });
      assert((await usedBy('four', want)).usedTokens >= want, path);
    }
  });

  await check('Claude Code\'s endpoint is counted the same way', async () => {
    for (const stream of [true, false]) assert.equal((await post('messages', { model: 'paid:m', stream, max_tokens: 9 }, '/v1/messages')).status, 200);
    const used = await usedBy('messages', 20);
    assert.equal(used.usedTokens, 20);
    near(used.usedUsd, 0.074);
  });

  await check('a budget in tokens holds on any backend, and says what is left', async () => {
    for (let i = 0; i < 3; i++) {
      const served = await post('tokens', { model: i === 1 ? 'free:m' : 'unpriced:m' });
      assert.deepEqual([served.status, served.headers.get('x-dario-budget-used-tokens'), served.headers.get('x-dario-budget-tokens')], [200, String(i * 10), '25']);
      await usedBy('tokens', (i + 1) * 10);
    }
    const before = seen.unpriced.length;
    const over = await post('tokens', { model: 'unpriced:m' });
    assert.deepEqual([over.status, JSON.parse(over.text).error.code, seen.unpriced.length], [429, 'key_budget_exceeded', before]);
  });

  await check('a budget in dollars needs a price, and then holds', async () => {
    const before = seen.unpriced.length;
    for (const path of ['/v1/chat/completions', '/v1/messages']) {
      const no = await post('usd', { model: 'unpriced:m', max_tokens: 1 }, path);
      assert.equal(no.status, 403, no.text);
      assert.match(no.text, /dario backend price unpriced/);
    }
    assert.equal(seen.unpriced.length, before);
    for (const path of ['/v1/chat/completions', '/v1/messages']) assert.equal((await post('usd', { model: 'free:m', max_tokens: 1 }, path)).status, 200);
    assert.equal((await post('usd', { model: 'paid:m', max_tokens: 1 })).status, 200);
    await usedBy('usd', 30);
    assert.equal((await post('usd', { model: 'paid:m', max_tokens: 1 })).status, 200);
    await usedBy('usd', 40);
    for (const path of ['/v1/chat/completions', '/v1/messages']) assert.equal((await post('usd', { model: 'paid:m', max_tokens: 1 }, path)).status, 429);
  });

  await check('one of dario\'s own replays brings the cap of the key it stands for', async () => {
    const replay = async (cap) => (await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': ROOT, ...(cap ? { 'x-dario-key-budget': cap } : {}) }, body: JSON.stringify({ model: 'unpriced:m', messages }) })).status;
    assert.deepEqual([await replay('usd'), await replay('tokens'), await replay('1'), await replay()], [403, 200, 403, 200]);
  });

  await check('requests at the same time are held at the backend\'s price, not a plan\'s', async () => {
    // One of them may cost $10 by its own limit; the budget is $5.
    const answers = [];
    const all = Array.from({ length: 6 }, () => post('burst', { model: 'hang:m', stream: true, max_tokens: 1000 }).then((r) => answers.push(r.status), () => {}));
    for (let i = 0; i < 100 && answers.length < 5; i++) await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(answers, [429, 429, 429, 429, 429]);
    for (const res of held.splice(0)) res.destroy();
    await Promise.all(all);
  });

  await check('a spent plan falls back to a backend a budget can be held to, and passes over one it cannot', async () => {
    console.log = console.warn = () => {};
    const chained = await start({ poolFallbackModel: 'unpriced:m,paid:m' });
    console.log = say;
    const before = [seen.unpriced.length, seen.paid.length];
    // The first finds the plan spent on the way, the second knows it is.
    for (let i = 1; i <= 2; i++) {
      const served = await post('rung', { model: 'claude-sonnet-5', max_tokens: 9 }, '/v1/chat/completions', chained);
      assert.deepEqual([served.status, served.headers.get('x-dario-pool-fallback')], [200, 'm'], served.text);
      assert.deepEqual([seen.unpriced.length, seen.paid.length], [before[0], before[1] + i]);
    }
    assert.equal((await post('plain', { model: 'claude-sonnet-5', max_tokens: 9 }, '/v1/chat/completions', chained)).status, 200);
    assert.equal(seen.unpriced.length, before[0] + 1, 'a key without a budget takes the first');
    const mine = (await (await fetch(`${chained}/analytics`, { headers: { 'x-api-key': ROOT } })).json()).budgets.rung;
    near(mine.usedUsd, 0.074);
  });

  await check('the request log and /metrics name the backend, its tokens and its cost', async () => {
    const lines = (await readFile(join(home, 'requests.log'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    const paid = lines.find((l) => l.model === 'paid:m' && l.status === 200);
    assert.deepEqual([paid.account, paid.bucket, paid.in_tokens, paid.out_tokens, paid.cost_usd, paid.consumer], ['paid', 'api', 7, 3, 0.037, 'one']);
    assert.equal(lines.find((l) => l.model === 'silent:m').tokens_estimated, true);
    assert.equal(lines.find((l) => l.model === 'unpriced:m').cost_usd, null);
    assert.equal(lines.find((l) => l.model === 'hang:m').status, 499);
    assert.equal(lines.find((l) => l.model === 'cut:m').status, 502);
    const metrics = await (await fetch(`${base}/metrics`, { headers: { 'x-api-key': ROOT } })).text();
    assert.match(metrics, /dario_ledger_model_requests_total\{model="paid:m",provider="backend"\} \d+/);
    const { lifetime } = await analytics();
    assert.equal(lifetime.perBackend.free.cost, 0);
    assert(lifetime.perBackend.unpriced.unpriced > 0);
  });

  await check('the command line sets a price, lists it, keeps it through a new key and forgets it', async () => {
    const cli = (...args) => spawnSync(process.execPath, ['dist/cli.js', 'backend', ...args], { env: process.env, encoding: 'utf8' });
    const prices = async (name) => (await listBackends()).find((b) => b.name === name).prices;
    assert.match(cli('list').stdout, /no price: dario backend price unpriced/);
    assert.equal(cli('price', 'unpriced', '0.5/1.5/0.05', '--model=big').status, 0);
    assert.equal(cli('price', 'unpriced', 'free').status, 0);
    assert.deepEqual(await prices('unpriced'), { big: { input: 0.5, output: 1.5, cachedInput: 0.05 }, '*': { input: 0, output: 0 } });
    assert.match(cli('list').stdout, /big: \$0\.5 in, \$1\.5 out, \$0\.05 cached in per million tokens\n +any other model: free/);
    const { baseUrl } = (await listBackends()).find((b) => b.name === 'unpriced');
    cli('add', 'unpriced', '--key=new', `--base-url=${baseUrl}`);
    assert.equal(Object.keys(await prices('unpriced')).length, 2);
    cli('add', 'unpriced', '--key=new', '--base-url=https://elsewhere.example.invalid/v1');
    assert.equal(await prices('unpriced'), undefined, 'another server sets its own');
    assert.equal(cli('price', 'paid', '--clear').status, 0);
    assert.equal(await prices('paid'), undefined);
    for (const bad of [[], ['paid'], ['paid', 'cheap'], ['paid', '1/2', '--clear'], ['paid', '1/2', '3'], ['nosuch', '1/2']]) assert.equal(cli('price', ...bad).status, 1, bad.join(' '));
  });

  console.log(`\n${pass} checks passed`);
} catch (err) {
  console.log = say;
  console.error(err);
  process.exitCode = 1;
} finally {
  for (const p of proxies) p?.close?.();
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
process.exit(process.exitCode ?? 0);
