#!/usr/bin/env node
// What requests to API-key backends used and cost (src/backend-meter.ts): the tokens a backend
// reports, the price somebody stated, and unknown where nobody said.
//
// First the pieces by themselves, then the real proxy in front of loopback servers that report
// their usage, refuse to be asked for it, never report it, or break off.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv, refuseOutboundFetch } from './helpers/offline-proxy.mjs';

isolateProxyEnv();
const home = await mkdtemp(join(tmpdir(), 'dario-backend-metering-'));
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, DARIO_LEDGER_PATH: join(home, 'ledger.json'), DARIO_KEYS_PATH: join(home, 'keys.json'),
  DARIO_CODEX_USAGE_POLL_MS: '0', DARIO_IGNORE_CC_CREDENTIALS: '1', DARIO_NO_BUN: '1',
});
const outbound = refuseOutboundFetch();

let pass = 0;
const check = async (label, fn) => { await fn(); console.log(`  OK ${label}`); pass++; };
const near = (got, want, what) => assert(Math.abs(got - want) < 1e-9, `${what ?? 'usd'}: ${got}, not ${want}`);

const { ReplyMeter, askForUsage, outcomeOf, readChatUsage, costOn, parseBackendPrice, rateOn } = await import('../dist/backend-meter.js');
const { EventStream } = await import('../dist/event-stream.js');
const { addToLedger, consumerDayUsage, emptyLedger, formatLedgerConsumers, formatLedgerSummary, parseLedger, priceLedger, renderLedgerCard, summarizeLedger } = await import('../dist/ledger.js');
const { renderAnalyticsView } = await import('../dist/donuts.js');
const { Analytics, BACKEND_CLAIM } = await import('../dist/analytics.js');
const { forwardToOpenAI, saveBackend, listBackends } = await import('../dist/openai-backend.js');
const { createKey } = await import('../dist/keys.js');
const { startProxy } = await import('../dist/proxy.js');

const at = (baseUrl, prices) => ({ provider: 'openai', name: 'b', apiKey: 'k', baseUrl, ...(prices ? { prices } : {}) });
const LOCAL = 'http://127.0.0.1:1/v1';

// ── price ──

await check('a price is read, and nothing else is', () => {
  assert.deepEqual(parseBackendPrice('3/15'), { input: 3, output: 15 });
  assert.deepEqual(parseBackendPrice(' $0.59 / $0.79 / 0.1 '), { input: 0.59, output: 0.79, cachedInput: 0.1 });
  assert.deepEqual(parseBackendPrice('Free'), { input: 0, output: 0 });
  for (const no of ['', '3', '3/', '/15', '3/15/1/1', '-3/15', '3/x', '1e3/1', 'NaN/1', 'freebie', `${'9'.repeat(400)}/1`]) assert.equal(parseBackendPrice(no), null, no);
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

await check('a model in capitals has the price of that model, not the one of every other', () => {
  const b = at(LOCAL, { 'Dear-Model': { input: 10, output: 20 }, '*': { input: 1, output: 2 } });
  assert.deepEqual(['Dear-Model', 'dear-model', 'DEAR-MODEL ', 'dear'].map((m) => rateOn(b, m).input), [10, 10, 10, 1]);
  const qwen3 = { ...at(LOCAL, { '8b': { input: 0, output: 0 }, '*': { input: 1, output: 2 } }), name: 'qwen3' };
  assert.deepEqual(['8b', 'qwen3:8b'].map((m) => rateOn(qwen3, m).input), [0, 1], 'a model whose name starts like the backend\'s is another one');
  const twice = at(LOCAL, { 'Dear-Model': { input: 0, output: 0 }, 'dear-model': { input: 10, output: 20 }, '*': { input: 1, output: 2 } });
  assert.equal(rateOn(twice, 'dear-model'), null, 'two prices for one model are none');
});

await check('only OpenAI\'s own host is charged at OpenAI\'s list price, for a model on that list', () => {
  const openai = at('https://api.openai.com/v1');
  assert.equal(rateOn(openai, 'gpt-5.5').output, 30);
  assert.deepEqual(rateOn(openai, ' GPT-5.5'), rateOn(openai, 'gpt-5.5'), 'in any case');
  assert.equal(rateOn(openai, 'gpt-unheard-of'), null);
  assert.equal(rateOn(openai, 'claude-sonnet-5'), null);
  assert.equal(rateOn(at('https://gateway.example.invalid/v1'), 'gpt-5.5'), null, 'a gateway sets its own');
  assert.equal(rateOn(at('https://api.openai.com/v1', { 'gpt-5.5': { input: 1, output: 1 } }), 'gpt-5.5').output, 1, 'a stated price comes first');
});

// ── usage ──

await check('OpenAI\'s price for a long prompt holds for all of the request, and a price of the owner\'s for any length', () => {
  const openai = (prices) => at('https://api.openai.com/v1', prices);
  const used = (input, cached = 0) => readChatUsage({ prompt_tokens: input, completion_tokens: 100_000, prompt_tokens_details: { cached_tokens: cached } });
  near(costOn(openai(), 'gpt-5.5', used(272_000)), 1.36 + 3);
  near(costOn(openai(), 'gpt-5.5', used(272_001)), 2.72001 + 4.5);
  near(costOn(openai(), 'gpt-5.5', used(300_000, 200_000)), 1 + 0.2 + 4.5, 'cached input counts toward the length');
  near(costOn(openai(), 'gpt-5.4-mini', used(300_000)), 0.225 + 0.45, 'a model with one price');
  near(costOn(openai({ '*': { input: 5, output: 30 } }), 'gpt-5.5', used(300_000)), 1.5 + 3);
});

await check('a report counts when its counts add up, as each server writes it', () => {
  const said = (usage, url) => { const u = readChatUsage(usage, url && at(url)); return u && [u.inputTokens, u.cacheReadTokens, u.cacheCreateTokens, u.outputTokens, u.reasoningTokens]; };
  // From the servers' own pages, and for Gemini from what its users posted.
  const openai = { prompt_tokens: 19, completion_tokens: 10, total_tokens: 29, prompt_tokens_details: { cached_tokens: 0, audio_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } };
  const kimi = { completion_tokens: 112, prompt_tokens: 373, total_tokens: 485, completion_tokens_details: { reasoning_tokens: 90 }, prompt_tokens_details: { cache_write_tokens: 256 } };
  const together = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, cached_tokens: 64 };
  const deepseek = { prompt_tokens: 70, completion_tokens: 9, total_tokens: 79, prompt_cache_hit_tokens: 64, prompt_cache_miss_tokens: 6, prompt_tokens_details: { cached_tokens: 64 } };
  const mistral = { prompt_audio_seconds: 19, prompt_tokens: 10, total_tokens: 452, completion_tokens: 67 };
  const beside = { prompt_tokens: 32, completion_tokens: 9, total_tokens: 135, completion_tokens_details: { reasoning_tokens: 94 } };
  const gemini = { completion_tokens: 102, prompt_tokens: 758, total_tokens: 1725 };
  assert.deepEqual([openai, kimi, together, deepseek, beside].map((u) => said(u)), [[19, 0, 0, 10, 0], [117, 0, 256, 112, 90], [36, 64, 0, 10, 0], [6, 64, 0, 9, 0], [32, 0, 0, 103, 94]]);
  assert.deepEqual([said(mistral), said(gemini)], [null, null], 'nobody says what the rest of the total is');
  assert.deepEqual(said(gemini, 'https://generativelanguage.googleapis.com/v1beta/openai'), [758, 0, 0, 967, 0], 'Gemini has what it thought in the total alone');
  assert.equal(said(mistral, 'https://api.mistral.ai/v1'), null);
  const whole = { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 };
  for (const off of [{ total_tokens: 149 }, { total_tokens: 151 }, { prompt_tokens_details: { cached_tokens: 101 } }, { prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 41 } }, { cached_tokens: 101 }, { completion_tokens_details: { reasoning_tokens: 51 } }, { completion_tokens: null }, { completion_tokens: -1, total_tokens: null }, { prompt_tokens: 0 }, { prompt_tokens: null }]) {
    assert.equal(said({ ...whole, ...off }), null, JSON.stringify(off));
  }
  for (const same of [{ total_tokens: null }, { total_tokens: 0 }, { total_tokens: undefined }, { cached_tokens: '9' }, { prompt_tokens_details: null }, { completion_tokens_details: [] }]) assert.deepEqual(said({ ...whole, ...same }), [100, 0, 0, 50, 0], JSON.stringify(same));
});

await check('OpenAI\'s list price is for its standard tier, and a price of the owner\'s for any', () => {
  const openai = at('https://api.openai.com/v1');
  const used = readChatUsage({ prompt_tokens: 100_000, completion_tokens: 10_000 });
  for (const tier of [undefined, null, 'default']) near(costOn(openai, 'gpt-5.5', used, tier), 0.8);
  for (const tier of ['flex', 'priority', 'scale', 'fast', 'auto', {}]) {
    assert.equal(costOn(openai, 'gpt-5.5', used, tier), null, String(tier));
    near(costOn(at(LOCAL, { '*': { input: 1, output: 1 } }), 'm', used, tier), 0.11);
  }
  // What the backend says it was, and else what was asked for.
  const cost = (asked, said) => {
    const m = new ReplyMeter(false);
    m.part(Buffer.from(JSON.stringify({ choices: [{ index: 0 }], usage: { prompt_tokens: 100_000, completion_tokens: 10_000 }, ...(said ? { service_tier: said } : {}) })));
    m.send(new AbortController().signal, async () => new Response('{}'));
    return outcomeOf(openai, { model: 'gpt-5.5', service_tier: asked }, m, true, { status: 200, ttfbMs: 0, ms: 0 }).costUsd;
  };
  assert.deepEqual([cost('flex', 'flex'), cost('flex'), cost('auto', 'priority')], [null, null, null]);
  for (const standard of [cost('auto', 'default'), cost('flex', 'default'), cost()]) near(standard, 0.8);
});

await check('a usage block is split into what was new, read from a cache and written to one', () => {
  const used = readChatUsage({ prompt_tokens: 100, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 10 }, completion_tokens_details: { reasoning_tokens: 20 } });
  assert.deepEqual(used, { inputTokens: 30, outputTokens: 50, cacheReadTokens: 60, cacheCreateTokens: 10, reasoningTokens: 20, reportedCost: null });
  for (const none of [null, undefined, 'x', {}, [], { prompt_tokens: 0, completion_tokens: 0 }, { prompt_tokens: 'x', completion_tokens: 1 }]) assert.equal(readChatUsage(none), null);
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

await check('a stream is asked for its usage once, and only a stream, and the rest goes as the client wrote it', () => {
  const ask = (text) => askForUsage(JSON.parse(text), Buffer.from(text))?.toString() ?? null;
  const field = ',"stream_options":{"include_usage":true}}';
  const text = '{ "model":"m", "stream":true, "seed":9007199254740993, "x":1.0, "messages":[{"content":"caf\\u00e9 }"}] ';
  assert.equal(ask(`${text}}\n `), `${text}${field}\n `);
  assert.equal(JSON.parse(ask(`${text}}`)).messages[0].content, 'caf\u00e9 }');
  for (const own of ['{"include_usage":true}', '{"include_usage":false}', '{"other":1}', '{}', 'null']) assert.equal(ask(`{"stream":true,"stream_options":${own}}`), null, 'a client that says it itself is left alone');
  for (const other of ['{}', '{"stream":false}', '{"stream":"true"}', '{"stream":1}']) assert.equal(ask(other), null);
});

const TEXT = ['data: {"choices":[{"index":0,"delta":{"content":"caf\u00e9 \u{1F600}"}}]}\n\n', ': keep-alive\n\n', 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":null}\r\n\r\n'];
const USAGE = 'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n';
const DONE = 'data: [DONE]\n\n';
await check('events end where a client sees them end: at CR LF, LF or CR, in any mix, cut anywhere', () => {
  const lines = ['event: a', 'data: one', '', ': note', '', 'data: two', 'data: more', '', '', 'data: caf\u00e9', ''];
  const ends = { LF: () => '\n', CRLF: () => '\r\n', CR: () => '\r', mixed: (i) => ['\r', '\n', '\r\n'][i % 3] };
  for (const mark of ['', '\ufeff']) for (const [name, end] of Object.entries(ends)) {
    // CR then LF is one line end, so a mix must not put an LF after a bare CR.
    const body = (mark === '' ? lines : lines.slice(1)).map((l, i) => l + (name === 'mixed' && l === '' ? '\r\n' : end(i))).join('');
    const whole = Buffer.from(mark + body);
    for (let size = 1; size <= whole.length; size++) {
      const stream = new EventStream();
      const events = [];
      for (let i = 0; i < whole.length; i += size) events.push(...stream.push(whole.subarray(i, i + size)));
      events.push(stream.take());
      assert.deepEqual(events.map((e) => e.data).filter((d) => d !== ''), [' one', ' two\n more', ' caf\u00e9'], `${name} in pieces of ${size}${mark && ', after a byte order mark'}`);
      assert.equal(Buffer.concat(events.map((e) => e.raw)).toString(), whole.toString(), 'and no byte is lost');
    }
  }
});

await check('the chunk dario asked for stays with dario, wherever the network cuts the stream, and every other byte goes on', () => {
  for (const end of ['\n', '\r\n', '\r']) {
  const written = (parts) => parts.join('').replace(/\r?\n/g, end);
  const sent = Buffer.from(written([...TEXT, USAGE, DONE]));
  for (let size = 1; size <= sent.length; size += size < 40 ? 1 : 17) {
    const through = (hide) => {
      const meter = new ReplyMeter(hide);
      const out = [];
      for (let i = 0; i < sent.length; i += size) out.push(meter.stream(sent.subarray(i, i + size)));
      out.push(meter.streamEnd());
      return [Buffer.concat(out).toString(), meter.used()];
    };
    const [hidden, used] = through(true);
    assert.equal(hidden, written([...TEXT, DONE]), `in pieces of ${size}`);
    assert.deepEqual([used.inputTokens, used.outputTokens], [7, 3]);
    assert.equal(through(false)[0], sent.toString());
  }
  }
  const open = new ReplyMeter(true);
  assert.equal(Buffer.concat([open.stream(Buffer.from(`${TEXT.join('')}${USAGE.trimEnd()}`)), open.streamEnd()]).toString(), TEXT.join(''), 'a last event without its blank line');
  assert.equal(open.used().inputTokens, 7);
  const cut = new ReplyMeter(true);
  assert.equal(Buffer.concat([cut.stream(Buffer.from(`${TEXT[0]}data: {"cho`)), cut.streamEnd()]).toString(), `${TEXT[0]}data: {"cho`);
  const failed = 'data: {"error":{"message":"no"},"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n';
  assert.equal(new ReplyMeter(true).stream(Buffer.from(failed)).toString(), failed, 'an error beside the usage is the client\'s to see');
  const bare = 'data: {"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n';
  assert.equal(new ReplyMeter(true).stream(Buffer.from(bare)).toString(), '', 'without the word choices it is such a chunk too');
  const both = new ReplyMeter(true);
  const withChoice = 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n';
  assert.equal(both.stream(Buffer.from(withChoice)).toString(), withChoice, 'usage beside a choice is the client\'s too');
});

await check('what a request used is what its backend says, and unknown when it does not', () => {
  const text = (usage) => ({ choices: [{ delta: { content: 'x'.repeat(4000) } }], ...(usage !== undefined ? { usage } : {}) });
  const end = (usage) => ({ choices: [], usage });
  const meterOf = (chunks, after = DONE) => { const m = new ReplyMeter(false); m.events(Buffer.from(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + after)); return m; };
  const read = (...chunks) => { const u = meterOf(chunks).used(); return u && [u.inputTokens, u.outputTokens]; };
  const whole = { prompt_tokens: 7, completion_tokens: 90, total_tokens: 97 };
  assert.deepEqual(read(text(), end(whole)), [7, 90]);
  assert.deepEqual(read(text({ prompt_tokens: 7, completion_tokens: 0 })), [7, 0], 'a reply of nothing is a report too');
  // Some servers report as they go: the last report stands, when no more of the answer came after it.
  const running = [text({ prompt_tokens: 7, completion_tokens: 40 }), text({ prompt_tokens: 7, completion_tokens: 80 })];
  assert.deepEqual(read(...running), [7, 80]);
  assert.equal(read(...running, text()), null);
  assert.equal(read(...running, { choices: [{ message: { role: 'assistant', content: 'more' } }] }), null, 'nor when it came as a message');
  const unread = new ReplyMeter(false);
  unread.events(Buffer.from(`data: ${JSON.stringify(running[1])}\n\ndata: {"choices":[{"delta":{"content":"mo\n\n${DONE}`));
  assert.equal(unread.used(), null, 'nor when something came that does not read');
  for (const nothing of [{ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } }, { prompt_tokens: null, completion_tokens: '', completion_tokens_details: [] }, {}, null]) {
    assert.deepEqual(read(text(), end(whole), end(nothing)), [7, 90], `a report is not undone by ${JSON.stringify(nothing)}`);
  }
  for (const other of [{ prompt_tokens: '7', completion_tokens: '900' }, { prompt_tokens: 7, completion_tokens: 0, total_tokens: 7 }, { completion_tokens: 900 }, { total_tokens: 9000 }, { ...whole, total_tokens: 900 }, { prompt_tokens_details: { cached_tokens: 5 } }]) {
    assert.equal(read(text(), end(whole), end(other)), null, `${JSON.stringify(other)} leaves it open`);
    assert.equal(read(text(), end(whole), end(other), end({ prompt_tokens: 7, completion_tokens: 0 })), null, 'and less than before does not settle it');
    assert.deepEqual(read(text(), end(whole), end(other), end(whole)), [7, 90]);
  }
  assert.equal(read(end(whole)), null, 'no answer, no reply');
  for (const none of [undefined, null, {}, 'x', [], { prompt_tokens: 7 }, { prompt_tokens: 7, total_tokens: 97 }, { prompt_tokens: 7, completion_tokens: null, total_tokens: 7 }, { completion_tokens: 90 }, { total_tokens: 97 }, { prompt_tokens: '7', completion_tokens: 90 }, { prompt_tokens: -7, completion_tokens: 90 }]) {
    assert.equal(read(text(none)), null, `${JSON.stringify(none)} does not say what the request used`);
  }
  assert.equal(read(text({ prompt_tokens: 7 }), end({ completion_tokens: 90 })), null, 'nothing is put together from two reports');
  // A usage that is no object and no null is a report that does not read: the running count before it is not the whole.
  for (const other of ['unavailable', 'x', 7, 0, true, [7, 40], { prompt_tokens: 7, completion_tokens: 1.5 }]) {
    assert.equal(read(text({ prompt_tokens: 7, completion_tokens: 40 }), end(other)), null, `${JSON.stringify(other)} leaves it open`);
  }
  assert.equal(read(), null);
  // A cost goes with the counts it came with.
  const cost = (...chunks) => meterOf(chunks).used().reportedCost;
  assert.equal(cost(text({ prompt_tokens: 7, completion_tokens: 1, cost: 0.001 }), end({ ...whole, cost: 0.1 })), 0.1);
  assert.equal(cost(text({ prompt_tokens: 7, completion_tokens: 1, cost: 0.001 }), end(whole)), null);
  // What a server reports as it goes is a part until the reply has ended: with [DONE], or closed after the last word.
  const going = [text({ prompt_tokens: 7, completion_tokens: 40 })];
  const last = { choices: [{ delta: {}, finish_reason: 'stop' }], usage: whole };
  assert.equal(meterOf(going, '').used(), null, 'the client left, or the stream broke');
  const closed = (chunks) => { const m = meterOf(chunks, ''); m.lastEvent(); return m.used()?.outputTokens ?? null; };
  assert.equal(closed([{ choices: [{ index: 0, delta: { content: 'x' }, finish_reason: '' }], usage: whole }]), null, 'an empty reason is none');
  assert.deepEqual([closed(going), closed([...going, last]), meterOf([...going, last], '').used()], [null, 90, null]);
  // And a reply that ended in an error is none, whatever it reported.
  for (const bad of [{ error: { message: 'no' } }, { error: 'no' }, { choices: [{ delta: {}, finish_reason: 'error' }] }]) assert.equal(read(text(), bad, end(whole)), null, JSON.stringify(bad));
  assert.deepEqual(read({ error: null, ...text() }, end(whole)), [7, 90]);
  const odd = new ReplyMeter(false);
  for (const part of ['not json ', 'at all!']) odd.part(Buffer.from(part));
  assert.throws(() => odd.reply());
  odd.stream(Buffer.from('data: nor is this one\n\n: a note\n\ndata: [DONE]\n\n'));
  assert.equal(odd.used(), null);
});

await check('what is filed is all that the request used, or unknown, and never a part', () => {
  let seed = 11;
  const upTo = (n) => {   // mulberry32: the same streams in every run
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  let [known, unknown] = [0, 0];
  for (let i = 0; i < 40_000; i++) {
    const n = [undefined, null, 1, 2, 3][upTo(5)];
    // Now and then a choice more than was asked for, which begins first.
    const more = upTo(8) === 0 ? 1 : 0;
    const left = Array.from({ length: (n ?? 1) + more }, () => 1 + upTo(3));
    const all = left.reduce((a, b) => a + b, 0);
    const goes = upTo(2);           // a server that reports in most chunks, or none before the end
    const chunks = [];
    let last;                       // what came with the last of the answer
    for (let out = 0; out < all;) {
      const index = more && out === 0 ? left.length - 1 : upTo(left.length);
      if (left[index] === 0) continue;
      left[index]--;
      out++;
      const usage = goes && upTo(4) ? { prompt_tokens: 7, completion_tokens: out } : undefined;
      last = usage;
      const delta = [{ content: 'x' }, { role: 'assistant', content: 'x' }, { tool_calls: [{ index: 0, function: { arguments: '1' } }] }, { reasoning_content: 'x' }][upTo(4)];
      const ends = left[index] === 0;
      const together = upTo(2);
      chunks.push({ choices: [{ index, delta, finish_reason: ends && together ? 'stop' : null }], usage });
      if (ends && !together) chunks.push({ choices: [{ index, delta: [{}, { content: '' }, { role: 'assistant', content: null, tool_calls: [] }][upTo(3)], finish_reason: 'stop' }] });
    }
    const reported = upTo(3) > 0;
    if (reported) chunks.push({ choices: [], usage: { prompt_tokens: 7, completion_tokens: all } });
    const odd = upTo(6) === 0;      // a last report that lacks something, or has less
    if (odd) chunks.push({ choices: [], usage: [{ total_tokens: 7 + all }, { completion_tokens: all }, { prompt_tokens: 7, completion_tokens: all - 1 }][upTo(reported || last ? 3 : 2)] });
    const says = upTo(2) === 1;     // [DONE], or the connection just closes
    const whole = upTo(2) === 1;
    const sent = whole ? chunks : chunks.slice(0, upTo(chunks.length));
    const m = new ReplyMeter(true, n);
    for (const c of sent) m.events(Buffer.from(`data: ${JSON.stringify(c)}\n\n`));
    if (whole && says) m.events(Buffer.from(DONE));
    if (upTo(4)) m.lastEvent();     // closed, or broken off
    else if (!(whole && says)) { assert.equal(m.used(), null, 'broken off'); continue; }
    const used = m.used();
    const what = JSON.stringify([n, sent, whole, says]);
    if (used === null) unknown++; else known++;
    assert(used === null || (used.inputTokens === 7 && used.outputTokens === all), `${what}: ${used?.outputTokens} of ${all}`);
    assert(!(whole && (reported || last) && !odd) || used !== null, `${what}: it was said`);
  }
  assert(known > 8_000 && unknown > 8_000, `${known} known, ${unknown} unknown`);
  // A count of choices that is none: only [DONE] says that all have come.
  const end = { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 1 } };
  for (const choices of [[], [{ index: 0, delta: {} }]]) {
    const unfinished = new ReplyMeter(false, 0);
    unfinished.events(Buffer.from(`data: ${JSON.stringify({ ...end, choices })}\n\n`));
    unfinished.lastEvent();
    assert.equal(unfinished.used(), null, 'and none that finished is no end');
  }
  for (const [n, want] of [[undefined, 1], [0, 1], [-1, 1], ['1', null], [{ valueOf: 1, toString: 1 }, null], [2, null]]) {
    const m = new ReplyMeter(false, n);
    m.events(Buffer.from(`data: ${JSON.stringify(end)}\n\n`));
    m.lastEvent();
    assert.equal(m.used()?.outputTokens ?? null, want, JSON.stringify(n));
  }
});

await check('an event too long to hold back goes on in pieces, and the usage after it is read', () => {
  const meter = new ReplyMeter(true);
  const piece = Buffer.from('z'.repeat(300_000));
  let through = 0;
  for (let i = 0; i < 9; i++) through += meter.stream(piece).length;
  assert(through >= 1_200_000, `${through} bytes went on before the end`);
  assert.equal(meter.used(), null);
  const after = new ReplyMeter(true);
  const long = `${TEXT[0]}data: ${'z'.repeat(2_700_000)}\n\n`;
  const out = [];
  for (let i = 0; i < long.length; i += 300_000) out.push(after.stream(Buffer.from(long.slice(i, i + 300_000))));
  out.push(after.stream(Buffer.from(USAGE + DONE)), after.streamEnd());
  assert.equal(Buffer.concat(out).toString(), long + DONE);
  assert.deepEqual([after.used().inputTokens, after.used().outputTokens], [7, 3]);
  // What was reported before it is a part, and an end that comes in two pieces ends this event and not the next.
  for (const tail of [1, 2, 3]) for (const end of ['\n\n', '\r\n\r\n']) {
    const m = new ReplyMeter(true);
    const early = `data: {"choices":[{"delta":{"content":"x"}}],"usage":{"prompt_tokens":7,"completion_tokens":1}}\n\n`;
    const bytes = Buffer.from(`${early}data: ${'z'.repeat(1_100_000)}${end}`);
    const got = [m.stream(bytes.subarray(0, bytes.length - tail)), m.stream(bytes.subarray(bytes.length - tail))];
    got.push(m.stream(Buffer.from(DONE)));
    assert.equal(m.used(), null, 'the long event may be more of the answer');
    got.push(m.stream(Buffer.from(USAGE)), m.streamEnd());
    assert.equal(Buffer.concat(got).toString(), bytes.toString() + DONE, `the usage stays here: ${tail} ${JSON.stringify(end)}`);
    assert.equal(m.used().outputTokens, 3);
  }
});

// ── ledger ──

const now = Date.now();
const row = (over) => ({
  timestamp: now, consumer: 'bot', account: 'desk', model: 'desk:claude-sonnet-5', inputTokens: 600, outputTokens: 400, cacheReadTokens: 0, cacheCreateTokens: 0,
  thinkingTokens: 100, costUsd: 0.5, claim: BACKEND_CLAIM, util5h: 0, util7d: 0, overageUtil: 0, latencyMs: 1, status: 200, isStream: false, isOpenAI: true, ...over,
});
const silent = (over) => row({ inputTokens: 0, outputTokens: 0, thinkingTokens: 0, costUsd: null, usageUnknown: true, ...over });
await check('the ledger keeps what a backend\'s row cost, and never prices it as the plan\'s model of that name', () => {
  const file = emptyLedger(now);
  for (const r of [row(), row({ costUsd: null }), row({ costUsd: 0.25, status: 499 }), row({ status: 500 }), ...[200, 499, 502].map((status) => silent({ status })), row({ status: 429, inputTokens: 0, outputTokens: 0, thinkingTokens: 0, costUsd: 0 }), row({ model: 'claude-sonnet-5', costUsd: undefined, claim: 'five_hour', outputTokens: 1_000_000, inputTokens: 0 })]) addToLedger(file, r);
  const read = parseLedger(JSON.stringify(file));
  assert.deepEqual(read.days, file.days);
  const s = summarizeLedger(read, 'p', now);
  near(s.meteredCost, 0.75);
  near(s.apiEquivalentCost, 10);
  assert.deepEqual(s.perBackend, { desk: { requests: 6, tokens: 3000, cost: 0.75, unpriced: 1, usageUnknown: 3 } }, 'served, left or broken off, a request nobody reported is one; one that was refused is none');
  assert.deepEqual([s.perModel['desk:claude-sonnet-5'].provider, s.perModel['desk:claude-sonnet-5'].inputTokens, s.perModel['claude-sonnet-5'].provider], ['backend', 1800, 'anthropic']);
  assert.equal(s.perProvider.anthropic.requests, 1, 'the plan\'s own');
  near(s.perConsumer.bot.meteredCost, 0.75);
  near(consumerDayUsage(read, 'bot', now).usd, 10.75);
  assert.equal(consumerDayUsage(read, 'bot', now).tokens, 1_003_000);
  near(Object.values(priceLedger(read).days)[0]['desk:claude-sonnet-5'].metered, 0.75);
  // As a dario from before 7.0 leaves the file when it writes it.
  const older = parseLedger(JSON.stringify(file, (k, v) => (['usd', 'unpriced', 'usageUnknown'].includes(k) ? undefined : v)));
  assert.deepEqual(summarizeLedger(older, 'p', now).perBackend, { desk: { requests: 6, tokens: 3000, cost: 0, unpriced: 6, usageUnknown: 0 } });
  assert.deepEqual([consumerDayUsage(older, 'bot', now).usd, consumerDayUsage(older, 'bot', now).tokens], [10, 1_003_000], 'what it cost is not known, and no other model\'s price is put there');
  const text = formatLedgerSummary(s).join('\n');
  assert.match(text, /desk +\$0\.75 +6 reqs, 3\.0k tokens +\(1 without a price: dario backend price desk <in>\/<out>; 3 with unknown usage\)/);
  assert.match(text, /covered by subscriptions/);
  assert.match(formatLedgerConsumers(s).join('\n'), /bot .* 7 reqs, .*, \$0\.75 metered, 1 without a price, 3 with unknown usage/);
});

await check('a report whose counts are no counts is unknown usage, and the ledger keeps the requests before it', async () => {
  // JSON reads 1e400 as Infinity, which JSON writes back as null.
  const text = '{"choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":1e400}}';
  const m = new ReplyMeter(false);
  await m.send(new AbortController().signal, async () => new Response('{}'));
  m.part(Buffer.from(text));
  const o = outcomeOf(at(LOCAL, { '*': { input: 1, output: 1 } }), { model: 'claude-sonnet-5' }, m, false, { status: 200, ttfbMs: 0, ms: 0 });
  assert.deepEqual([o.used, o.usageUnknown, o.costUsd], [null, true, null]);
  const file = emptyLedger(now);
  addToLedger(file, row());
  addToLedger(file, row({ inputTokens: o.used?.inputTokens ?? 0, outputTokens: o.used?.outputTokens ?? 0, thinkingTokens: 0, costUsd: o.costUsd, usageUnknown: o.usageUnknown }));
  const read = parseLedger(JSON.stringify(file));
  assert.deepEqual(read.days, file.days);
  assert.deepEqual(read.consumers, file.consumers);
  const s = summarizeLedger(read, 'p', now);
  assert.deepEqual(s.perBackend.desk, { requests: 2, tokens: 1000, cost: 0.5, unpriced: 0, usageUnknown: 1 });
  near(s.perConsumer.bot.meteredCost, 0.5);
  assert.equal(s.perConsumer.bot.requests, 2);
  for (const bad of [1e400, -1e400, 1.5, 2 ** 53, -3]) assert.equal(readChatUsage({ prompt_tokens: 7, completion_tokens: bad }), null, String(bad));
  for (const bad of ['{"prompt_tokens":1e400,"completion_tokens":1}', '{"prompt_tokens":7,"completion_tokens":1,"total_tokens":1e400}',
    '{"prompt_tokens":7,"completion_tokens":1,"completion_tokens_details":{"reasoning_tokens":1e400}}', '{"prompt_tokens":7,"completion_tokens":1,"prompt_tokens_details":{"cached_tokens":-1}}']) {
    assert.equal(readChatUsage(JSON.parse(bad)), null, bad);
  }
});

await check('a backend\'s reasoning is not in a key\'s thinking share, whose cost its row does not say', () => {
  const file = emptyLedger(now);
  addToLedger(file, row({ costUsd: 0.5 }));
  const s = summarizeLedger(file, 'p', now);
  assert.deepEqual([s.perConsumer.bot.thinkingTokens, s.perConsumer.bot.thinkingCost, s.perConsumer.bot.outputTokens], [0, 0, 400]);
  assert.doesNotMatch(formatLedgerConsumers(s).join('\n'), /thinking/);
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
  addToLedger(unpriced, silent());
  assert.match(formatLedgerSummary(summarizeLedger(unpriced, 'p', now)).join('\n'), /desk +no price +2 reqs/, 'nothing is known, and that is not $0');
  const unknown = emptyLedger(now);
  addToLedger(unknown, silent());
  assert.match(formatLedgerSummary(summarizeLedger(unknown, 'p', now)).join('\n'), /desk +unknown +1 req, 0 tokens +\(1 with unknown usage\)/);
  for (const [f, said] of [[file, /SPEND · PAID PER TOKEN/], [emptyLedger(now), /COVERED BY SUBSCRIPTIONS/]]) assert.match(renderLedgerCard(summarizeLedger(f, 'p', now)), said);
  const page = renderAnalyticsView(new Analytics().summary(), summarizeLedger(file, 'p', now), '7');
  assert(page.includes('paid per token to API-key backends') && !page.includes('covered by subscriptions'));
  const { perBackend: _, ...older } = summarizeLedger(emptyLedger(now), 'p', now);
  assert.match(formatLedgerSummary(older).join('\n'), /covered by subscriptions/, 'a proxy from before this still answers the command');
});

await check('a backend may have any name a file can have, a seat\'s included', () => {
  const a = new Analytics();
  const file = emptyLedger(now);
  for (const r of [row({ account: 'work', model: 'claude-sonnet-5', costUsd: undefined, claim: 'five_hour', util5h: 0.6 }), row({ account: 'work', model: 'work:m' }), silent({ account: 'work', model: 'work:m' }), row({ account: 'constructor', model: 'constructor:m', costUsd: null })]) { a.record(r); addToLedger(file, r); }
  const s = a.summary();
  assert.deepEqual([s.perAccount.work.requests, s.perAccount.work.currentUtil5h, Object.keys(s.perAccount)], [1, 0.6, ['work']]);
  assert.deepEqual(s.perBackend.work, { requests: 2, inputTokens: 600, outputTokens: 400, cacheReadTokens: 0, cacheCreateTokens: 0, costUsd: 0.5, unpriced: 0, usageUnknown: 1 });
  assert.deepEqual([Object.hasOwn(s.perBackend, 'constructor'), s.perBackend.constructor.unpriced], [true, 1]);
  for (let i = 0; i < 1000; i++) a.record(row({ account: 'tiny', model: 'tiny:m', costUsd: 0.0000004 }));
  near(a.summary().perBackend.tiny.costUsd, 0.0004);
  const { avgInputTokens, avgOutputTokens, requests, usageUnknown } = s.perModel['work:m'];
  assert.deepEqual([avgInputTokens, avgOutputTokens, requests, usageUnknown, s.perConsumer.bot.usageUnknown], [600, 400, 2, 1, 1], 'an average is over the requests whose usage is known');
  const { perBackend } = summarizeLedger(file, 'p', now);
  assert.deepEqual([perBackend.work.requests, Object.hasOwn(perBackend, 'constructor')], [2, true]);
});

await check('when a seat\'s window runs out is read from the seat\'s own requests', () => {
  const a = new Analytics();
  const seat = (minute, util5h) => row({ timestamp: now - (50 - minute) * 60_000, account: 'one', model: 'claude-sonnet-5', costUsd: undefined, claim: 'five_hour', util5h });
  for (const r of [row({ timestamp: now - 50 * 60_000 }), seat(48, 0.40), seat(49, 0.45), seat(50, 0.50), row()]) a.record(r);
  assert.equal(a.summary().predictions.estimatedExhaustionMinutes, 10);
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
await serve('mixed', (body, res) => (body.stream_options && body.model.startsWith('old') ? json(res, 400, { error: { message: 'Unrecognized request argument supplied: stream_options' } }) : likeOpenAI(body, res)), PRICE);
// Answers a request for a stream with a whole reply.
await serve('whole', (_, res) => json(res, 200, reply), PRICE);
await serve('vague', (body, res) => (body.stream_options ? json(res, 400, { error: 'Bad Request' }) : likeOpenAI(body, res)), PRICE);
await serve('slow', (body, res) => { if (!body.stream_options) return likeOpenAI(body, res); res.writeHead(400, { 'content-type': 'application/json' }); res.write('{'); held.push(res); }, PRICE);
await serve('picky', (_, res) => json(res, 400, { error: { message: 'no such model' } }), PRICE);
await serve('silent', (body, res) => { sse(res); res.end(`data: {"choices":[{"index":0,"delta":{"content":"${'x'.repeat(4000)}"}}]}\n\n${DONE}`); }, PRICE);
await serve('cr', (body, res) => { sse(res); res.end([...TEXT, USAGE, DONE].join('').replace(/\r?\n/g, '\r')); }, PRICE);
// One event holds the answer and the usage, and the mark before it comes in two pieces.
await serve('marked', (body, res) => {
  const chunk = { choices: [{ index: 0, delta: { content: 'caf\u00e9' }, finish_reason: 'stop' }], usage: reply.usage };
  const said = Buffer.from(`\ufeff${body.stream ? `data: ${JSON.stringify(chunk)}\n\n${DONE}` : JSON.stringify(reply)}`);
  if (body.stream) sse(res); else res.writeHead(200, { 'content-type': 'application/json' });
  res.write(said.subarray(0, 2));
  setTimeout(() => res.end(said.subarray(2)), 20);
}, PRICE);
await serve('garbled', (_, res) => { sse(res); res.end(`data: ${'x'.repeat(4000)}\n\n`); }, PRICE);
// Answers when it is told to, in two pieces.
await serve('mute', (body, res) => {
  const say = () => {
    const [first, rest] = body.stream ? [TEXT[0], [...TEXT.slice(1), USAGE, DONE].join('')] : [JSON.stringify(reply).slice(0, 20), JSON.stringify(reply).slice(20)];
    if (body.stream) sse(res); else res.writeHead(200, { 'content-type': 'application/json' });
    res.write(first);
    setTimeout(() => res.end(rest), 30);
  };
  res.on('close', () => { res.left = true; });
  held.push(Object.assign(res, { say }));
}, PRICE);
await serve('plain', (body, res) => { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); res.end([...TEXT, USAGE, DONE].join('')); }, PRICE);
await serve('untyped', (body, res) => { res.writeHead(200); res.end([...TEXT, USAGE, DONE].join('')); }, PRICE);
await saveBackend({ provider: 'openai', name: 'down', apiKey: 'k', baseUrl: `http://127.0.0.1:${await freePort()}/v1`, prices: PRICE });
// Says no at once, and never ends saying why.
await serve('stalls', (body, res) => { res.writeHead(body.max_tokens === 400 ? 400 : 429, { 'content-type': 'application/json' }); res.write('{"error":{"message":"stream_options'); held.push(res); }, PRICE);
// Breaks off inside the first thing it says: a whole reply, or an event.
await serve('half', (body, res) => {
  const start = `{"choices":[{"index":0,"${body.stream ? 'delta' : 'message'}":{"content":"${'x'.repeat(4000)}`;
  if (body.stream) sse(res); else res.writeHead(200, { 'content-type': 'application/json' });
  res.write(body.stream ? `data: ${start}` : start);
  setTimeout(() => res.destroy(), 30);
}, PRICE);
// The same, and the connection stays open.
await serve('stuck', (body, res) => {
  const start = `{"choices":[{"index":0,"${body.stream ? 'delta' : 'message'}":{"content":"${'x'.repeat(4000)}`;
  if (body.stream) sse(res); else res.writeHead(200, { 'content-type': 'application/json' });
  res.write(body.stream ? `data: ${start}` : start);
  held.push(res);
}, PRICE);
await serve('unended', (body, res) => { sse(res); res.end([...TEXT, USAGE].join('').trimEnd()); }, PRICE);
await serve('shout', (body, res) => { res.writeHead(200, { 'content-type': 'Text/Event-Stream' }); res.end([...TEXT, USAGE, DONE].join('')); }, PRICE);
// These two report as they go, and do not come to the end.
const going = `data: {"choices":[{"index":0,"delta":{"content":"some"}}],"usage":{"prompt_tokens":7,"completion_tokens":1,"total_tokens":8}}\n\n`;
await serve('cut', (body, res) => { sse(res); res.write(going); setTimeout(() => res.destroy(), 30); }, PRICE);
// Replies that are no good, under a status that says they are.
const noGood = {
  closed: (res) => { sse(res); res.end(going); },
  blank: (res) => { sse(res); res.end(going.replace('"delta"', '"finish_reason":"","delta"')); },
  unread: (res) => { sse(res); res.end(`${going}data: {"choices":[\n\n${USAGE}${DONE}`); },
  failed: (res) => { sse(res); res.end(`${going}data: {"error":{"message":"no"}}\n\n${USAGE}${DONE}`); },
  error: (res) => { sse(res); res.end(`${going}data: {"choices":[{"index":0,"delta":{},"finish_reason":"error"}]}\n\n${USAGE}${DONE}`); },
  json: (res) => json(res, 200, { error: { message: 'no' }, usage: reply.usage }),
  text: (res) => json(res, 200, 'no'),
  empty: (res) => json(res, 200, { base_resp: { status_code: 1008, status_msg: 'insufficient balance' }, choices: null }),
  none: (res) => json(res, 200, { choices: [], usage: reply.usage }),
};
await serve('nogood', (body, res) => noGood[body.model](res), PRICE);
// Asked for two choices, it closes when one is done and the other has not begun.
await serve('two', (body, res) => { sse(res); res.end(`${going}data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":40}}\n\n`); }, PRICE);
// All is said, and the connection breaks, or stays.
await serve('abrupt', (body, res) => { sse(res); res.write([...TEXT, USAGE, DONE].join('')); setTimeout(() => res.destroy(), 30); }, PRICE);
await serve('lingers', (body, res) => { sse(res); res.write([...TEXT, USAGE, DONE].join('')); held.push(res); }, PRICE);
await serve('hang', (body, res) => { sse(res); res.write(going); held.push(res); }, PRICE);

const file = { version: 1, keys: [] };
const keys = {};
for (const [name, budget] of Object.entries({ plain: null, one: null, two: null, taken: null, tokens: { tokensPerDay: 1e9 }, usd: { usdPerDay: 1e9 } })) {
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
/** The request log's lines for a key, once there are at least `want`: a line is written as the reply ends. */
const filed = async (key, want = 1) => {
  let lines = [];
  for (let i = 0; i < 100; i++) {
    lines = (await readFile(join(home, 'requests.log'), 'utf8').catch(() => '')).split('\n').slice(0, -1).map((l) => JSON.parse(l)).filter((l) => l.consumer === key);
    if (lines.length >= want) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  return lines;
};
const used = ({ in_tokens: input, out_tokens: output, cost_usd: cost, usage_unknown: unknown, status }) => [input, output, cost, unknown ?? false, status];

try {
  await check('a stream counts its real usage and the client sees the stream it asked for', async () => {
    const quiet = await post('one', { model: 'paid:m', stream: true });
    assert.equal(quiet.text, [...TEXT, DONE].join(''));
    assert.deepEqual(seen.paid.at(-1).stream_options, { include_usage: true });
    const asking = await post('one', { model: 'paid:m', stream: true, stream_options: { include_usage: true } });
    assert.equal(asking.text, [...TEXT, USAGE, DONE].join(''));
    assert.equal((await post('one', { model: 'paid:m' })).text, JSON.stringify(reply));
    assert.equal(seen.paid.at(-1).stream_options, undefined);
    const lines = await filed('one', 3);
    assert.deepEqual(lines.map(used), [0, 1, 2].map(() => [7, 3, 0.037, false, 200]));
    assert.deepEqual([lines[0].model, lines[0].account, lines[0].bucket], ['paid:m', 'paid', 'api']);
  });

  await check('a backend that refuses the field gets the request without it, and is not asked again', async () => {
    for (let i = 0; i < 2; i++) assert.equal((await post('plain', { model: 'strict:m', stream: true })).text, [...TEXT, DONE].join(''));
    assert.deepEqual(seen.strict.map((b) => b.stream_options !== undefined), [true, false, false]);
    assert.equal((await post('plain', { model: 'strict:m', stream: true, max_tokens: 9 }, '/v1/messages')).status, 200);
    assert.deepEqual(seen.strict.map((b) => b.stream_options !== undefined), [true, false, false, false], 'on the other endpoint too');
    const asked = [];
    for (const [model, path] of [['old', '/v1/chat/completions'], ['new', '/v1/messages'], ['old', '/v1/messages'], ['new', '/v1/chat/completions']]) {
      await post('plain', { model: `mixed:${model}`, stream: true, max_tokens: 9 }, path);
      asked.push(...seen.mixed.splice(0).map((b) => `${b.model} ${b.stream_options !== undefined}`));
    }
    assert.deepEqual(asked, ['old true', 'old false', 'new true', 'old false', 'new true'], 'a model that takes it is asked, whatever another one on that backend said');
    const long = `old${'x'.repeat(600)}`;
    for (let i = 0; i < 2; i++) await post('plain', { model: `mixed:${long}`, stream: true });
    assert.deepEqual(seen.mixed.splice(0).map((b) => b.stream_options !== undefined), [true, false, true, false], 'a name too long to keep is asked each time');
    await post('plain', { model: 'picky:m', stream: true });
    const other = await post('plain', { model: 'picky:m', stream: true });
    assert.deepEqual([other.status, other.text, seen.picky.map((b) => b.stream_options !== undefined)], [400, '{"error":{"message":"no such model"}}', [true, false, true, false]], 'what is wrong with the request itself is the client\'s to see');
    // One that does not say what it refuses, and one that takes its time to.
    for (const model of ['vague', 'slow']) {
      const started = Date.now();
      assert.equal((await post('plain', { model: `${model}:m`, stream: true })).text, [...TEXT, DONE].join(''));
      assert(Date.now() - started < 20_000, model);
    }
    for (const res of held.splice(0)) res.destroy();
  });

  await check('a request the backend took and did not report is unknown, and one it refused is nothing, however it ends', async () => {
    const impatient = await start({ upstreamTimeoutMs: 300 });
    // For a server whose first word has to come in time, on a busy machine too.
    const patient = await start({ upstreamTimeoutMs: 1500 });
    // A fetch can lose its deadline to the garbage collector (see chunksUntil).
    setFlagsFromString('--expose-gc');
    const collecting = setInterval(runInNewContext('gc'), 50);
    let lines = 0;
    for (const path of ['/v1/chat/completions', '/v1/messages']) for (const stream of [true, false]) {
      const is = async (what, want, request) => {
        await request();
        const rows = await filed('taken', lines + 1);
        assert.equal(rows.length, ++lines, `${path}, ${stream}: ${what}: filed once`);
        const got = used(rows.at(-1));
        assert.deepEqual(want.length === 5 ? got : got.slice(0, 4), want, `${path}, ${stream}: ${what}`);
      };
      const unknown = (status) => [0, 0, null, true, ...(status ? [status] : [])];
      const nothing = [0, 0, 0, false];
      const timesOut = (body, to = impatient) => post('taken', { stream, max_tokens: 9, ...body }, path, to).catch(() => {});
      const leaves = async (body) => {
        held.length = 0;
        const leave = new AbortController();
        const gone = fetch(`${base}${path}`, { method: 'POST', signal: leave.signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${keys.taken}` }, body: JSON.stringify({ stream, max_tokens: 9, messages, ...body }) }).then((r) => r.text()).catch(() => {});
        for (let n = 0; n < 100 && held.length === 0; n++) await new Promise((r) => setTimeout(r, 25));
        await new Promise((r) => setTimeout(r, 250));
        leave.abort();
        await gone;
      };
      if (stream) {
        await is('no usage in the stream', unknown(200), () => post('taken', { model: 'silent:m', stream, max_tokens: 9 }, path));
        await is('the client left part way', unknown(499), () => leaves({ model: 'hang:m' }));
        await is('the stream broke off', unknown(502), () => post('taken', { model: 'cut:m', stream, max_tokens: 9 }, path).catch(() => {}));
        for (const model of Object.keys(noGood)) await is(`no good: ${model}`, unknown(502), () => post('taken', { model: `nogood:${model}`, stream, max_tokens: 9 }, path));
        if (path === '/v1/chat/completions') await is('one choice of two', unknown(502), () => post('taken', { model: 'two:m', stream, n: 2 }, path));
        for (const model of ['abrupt', 'lingers']) await is(model, [7, 3, 0.037, false, 200], () => timesOut({ model: `${model}:m` }, patient));
        await is('an answer nobody can read', unknown(502), () => post('taken', { model: 'garbled:m', stream, max_tokens: 9 }, path));
      }
      await is('broke off inside its answer', unknown(502), () => post('taken', { model: 'half:m', stream, max_tokens: 9 }, path).catch(() => {}));
      await is('the client left before any answer', unknown(499), () => leaves({ model: 'mute:m' }));
      for (let n = 0; n < 50 && !held[0].left; n++) await new Promise((r) => setTimeout(r, 20));
      assert(held[0].left, `${path}, ${stream}: a client that leaves stops it at the backend`);
      await is('an answer that stops part way', unknown(502), () => timesOut({ model: 'stuck:m' }));
      await is('no answer in time', unknown(502), () => timesOut({ model: 'mute:m' }));
      for (const status of [400, 429]) {
        await is(`a ${status} that stalls, and the client left`, nothing, () => leaves({ model: 'stalls:m', max_tokens: status }));
        await is(`a ${status} that stalls until the time is up`, nothing, () => timesOut({ model: 'stalls:m', max_tokens: status }, patient));
      }
      for (const [model, status] of [['picky:m', 400], ['down:m', 502]]) await is(`refused, or never reached (${model})`, [...nothing, status], () => post('taken', { model, stream, max_tokens: 9 }, path));
      for (const res of held.splice(0)) res.destroy();
    }
    clearInterval(collecting);
  });

  await check('Claude Code\'s endpoint is counted the same way', async () => {
    for (const stream of [true, false]) assert.equal((await post('two', { model: 'paid:m', stream, max_tokens: 9 }, '/v1/messages')).status, 200);
    for (const path of ['/v1/messages', '/v1/chat/completions']) {
      const r = await post('two', { model: 'cr:m', stream: true, max_tokens: 9 }, path);
      assert(r.status === 200 && r.text.includes('caf\u00e9') && !r.text.includes('event: error'), r.text);
      assert.equal((await post('two', { model: 'unended:m', stream: true, max_tokens: 9 }, path)).status, 200);
      for (const stream of [true, false]) {
        const marked = await post('two', { model: 'marked:m', stream, max_tokens: 9 }, path);
        assert(marked.status === 200 && marked.text.includes(stream ? 'caf\u00e9' : 'ok'), marked.text);
      }
    }
    for (const model of ['shout', 'plain', 'untyped']) assert.equal((await post('two', { model: `${model}:m`, stream: true })).text, [...TEXT, DONE].join(''), 'a content type in capitals, another or none');
    for (const path of ['/v1/messages', '/v1/chat/completions']) assert.equal((await post('two', { model: 'whole:m', stream: true, max_tokens: 9 }, path)).status, 200);
    const lines = await filed('two', 15);
    // Lines that end at CR, a stream that stops after its last one, a byte order mark first: each is read like any other.
    assert.deepEqual(lines.map((l) => [l.model, ...used(l)]), lines.map((l) => [l.model, 7, 3, 0.037, false, 200]));
    assert.equal(lines.length, 15);
  });

  await check('a key with a budget is refused, sent again by dario or not, and never falls back to a backend', async () => {
    console.log = console.warn = () => {};
    const chained = await start({ poolFallbackModel: 'paid:m' });
    const uncounted = await start({ ledger: false });
    console.log = say;
    const before = seen.paid.length;
    for (const path of ['/v1/chat/completions', '/v1/messages']) for (const key of ['tokens', 'usd']) for (const to of [base, uncounted]) {
      const no = await post(key, { model: 'paid:m', max_tokens: 9 }, path, to);
      assert(no.status === 403 && no.text.includes('daily budget') && (path === '/v1/messages' || JSON.parse(no.text).error.code === 'key_budget_unmetered'), `${key} ${path}: ${no.status} ${no.text}`);
    }
    const again = (model, budget, to) => fetch(`${to}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': ROOT, ...(budget ? { 'x-dario-key-budget': '1' } : {}) }, body: JSON.stringify({ model, max_tokens: 9, messages }) }).then(async (r) => { await r.text(); return r.status; });
    assert.equal(await again('paid:m', true, base), 403);
    // The first finds the plan spent on the way, the second knows it is.
    for (let i = 0; i < 2; i++) {
      const over = await post('usd', { model: 'claude-sonnet-5', max_tokens: 9 }, '/v1/chat/completions', chained);
      assert(over.status === 429 && !over.text.includes('key_budget'), `the plan's own answer: ${over.status} ${over.text}`);
    }
    assert.equal(await again('claude-sonnet-5', true, chained), 429);
    assert.equal(seen.paid.length, before, 'nothing of it reached the backend');
    const served = await post('plain', { model: 'claude-sonnet-5', max_tokens: 9 }, '/v1/chat/completions', chained);
    assert.deepEqual([served.status, served.headers.get('x-dario-pool-fallback'), seen.paid.length], [200, 'm', before + 1]);
    assert.deepEqual([await again('paid:m', false, base), await post('plain', { model: 'paid:m' }, '/v1/chat/completions', uncounted).then((r) => r.status)], [200, 200], 'and one without a budget is served, with the ledger off too');
  });

  await check('a request that begins with a byte order mark goes through as it did', async () => {
    for (const stream of [true, false]) {
      const body = Buffer.from(`\ufeff${JSON.stringify({ model: 'paid:m', stream, messages })}`);
      const r = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${keys.plain}` }, body });
      assert.deepEqual([r.status, await r.text()], [200, stream ? [...TEXT, DONE].join('') : JSON.stringify(reply)]);
    }
    // One whose model names no backend goes on with every byte it came with.
    const got = [];
    const server = createServer(async (req, res) => { const parts = []; for await (const c of req) parts.push(c); got.push(Buffer.concat(parts)); json(res, 200, reply); });
    const port = await freePort();
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    servers.push(server);
    const out = Object.assign(new EventEmitter(), { writeHead() {}, write() {}, end() { this.writableEnded = true; }, writableEnded: false, destroyed: false });
    const raw = Buffer.from('\ufeff{ "model":"gpt-4o", "seed":9007199254740993 }\n');
    let outcome;
    await forwardToOpenAI({ headers: {} }, out, raw, at(`http://127.0.0.1:${port}/v1`), '*', {}, 5000, false, false, {}, (o) => { outcome = o; });
    assert.deepEqual([got[0].equals(raw), outcome.status, outcome.used.outputTokens], [true, 200, 3]);
  });

  await check('a name of a model is filed up to a length', async () => {
    const name = 'n'.repeat(100_000);
    assert.equal((await post('plain', { model: `free:${name}` })).status, 200);
    assert.equal(seen.free.at(-1).model, name, 'the backend gets all of it');
    const filed = Object.keys((await analytics()).lifetime.perModel).filter((m) => m.includes('nnn'));
    assert.deepEqual(filed, [`free:${'n'.repeat(200)}`]);
  });

  await check('/metrics and /analytics name the backend, its tokens, its cost and what is unknown', async () => {
    await post('plain', { model: 'unpriced:m' });
    assert.deepEqual(used((await filed('plain')).findLast((l) => l.model === 'unpriced:m')), [7, 3, null, false, 200]);
    const metrics = await (await fetch(`${base}/metrics`, { headers: { 'x-api-key': ROOT } })).text();
    assert.match(metrics, /dario_ledger_model_requests_total\{model="paid:m",provider="backend"\} \d+/);
    const { lifetime } = await analytics();
    assert.equal(lifetime.perBackend.free.cost, 0);
    assert(lifetime.perBackend.unpriced.unpriced > 0 && lifetime.perBackend.unpriced.usageUnknown === 0);
    assert.deepEqual([lifetime.perBackend.silent.unpriced, lifetime.perBackend.silent.usageUnknown > 0, lifetime.perBackend.silent.tokens], [0, true, 0]);
  });

  await check('the command line sets a price, lists it, keeps it through a new key and forgets it', async () => {
    const cli = (...args) => spawnSync(process.execPath, ['dist/cli.js', 'backend', ...args], { env: process.env, encoding: 'utf8' });
    const prices = async (name) => (await listBackends()).find((b) => b.name === name).prices;
    assert.match(cli('list').stdout, /no price: dario backend price unpriced/);
    assert.equal(cli('price', 'unpriced', '0.5/1.5/0.05', '--model=big').status, 0);
    assert.equal(cli('price', 'unpriced', 'free').status, 0);
    assert.deepEqual(await prices('unpriced'), { big: { input: 0.5, output: 1.5, cachedInput: 0.05 }, '*': { input: 0, output: 0 } });
    assert.match(cli('list').stdout, /big: \$0\.5 in, \$1\.5 out, \$0\.05 cached in per million tokens\n +any other model: free/);
    assert.equal(cli('price', 'unpriced', '2/3', '--model=BIG').status, 0);
    assert.deepEqual(await prices('unpriced'), { '*': { input: 0, output: 0 }, BIG: { input: 2, output: 3 } }, 'a price set again in another spelling takes the place of the first');
    assert.equal(cli('price', 'unpriced', '--clear', '--model=big ').status, 0);
    assert.deepEqual(Object.keys(await prices('unpriced')), ['*']);
    assert.equal(cli('price', 'unpriced', '1/1', '--model=big').status, 0);
    const { baseUrl } = (await listBackends()).find((b) => b.name === 'unpriced');
    cli('add', 'unpriced', '--key=new', `--base-url=${baseUrl}`);
    assert.equal(Object.keys(await prices('unpriced')).length, 2);
    assert.match(cli('add', 'unpriced', '--key=new', '--base-url=https://elsewhere.example.invalid/v1').stdout, /prices were for .* and are gone/);
    assert.equal(await prices('unpriced'), undefined, 'another server sets its own');
    assert.match(cli('add', 'paid', '--key=new', `--base-url=${(await listBackends()).find((b) => b.name === 'paid').baseUrl}/`).stdout, /added/);
    assert.notEqual(await prices('paid'), undefined, 'a slash at the end is the same server');
    assert.equal(cli('price', 'paid', '7/8', '--model=paid:Big').status, 0);
    assert.deepEqual((await prices('paid')).Big, { input: 7, output: 8 }, 'named as the ledger shows it');
    const typo = cli('price', 'paid', '--clear', '--model=bgi');
    assert(typo.status === 1 && typo.stderr.includes('no price for "bgi"'), typo.stderr);
    assert.equal(cli('price', 'paid', '--clear', '--model=paid:big').status, 0);
    assert.equal(cli('price', 'paid', '--clear').status, 0);
    assert.equal(await prices('paid'), undefined);
    for (const bad of [[], ['paid'], ['paid', 'cheap'], ['paid', '1/2', '--clear'], ['paid', '1/2', '3'], ['nosuch', '1/2'], ['paid', 'free', '--modle=local'], ['paid', 'free', '--model=a', '--model=b'], ['paid', '--clear', '--clear']]) assert.equal(cli('price', ...bad).status, 1, bad.join(' '));
    assert.equal(await prices('paid'), undefined, 'and a mistyped option saves nothing');
  });

  assert.deepEqual(outbound, [], 'nothing was sent to a host of somebody else');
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
