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

const { ReplyMeter, askForUsage, atTokenPrice, backendReservation, readChatUsage, costOn, parseBackendPrice, rateOn } = await import('../dist/backend-meter.js');
const { EventStream } = await import('../dist/event-stream.js');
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

await check('reasoning that is in the total only is output too', () => {
  const said = (usage) => { const u = readChatUsage(usage); return [u.inputTokens, u.outputTokens, u.reasoningTokens]; };
  assert.deepEqual(said({ prompt_tokens: 32, completion_tokens: 9, total_tokens: 135, completion_tokens_details: { reasoning_tokens: 94 } }), [32, 103, 94]);
  assert.deepEqual(said({ prompt_tokens: 32, completion_tokens: 9, total_tokens: 41 }), [32, 9, 0]);
  assert.deepEqual(said({ completion_tokens: 9, total_tokens: 41 }), [0, 9, 0], 'a total without its prompt says nothing of the output');
  const meter = new ReplyMeter(false);
  meter.see({ choices: [{ delta: { content: 'x'.repeat(36) } }], usage: { prompt_tokens: 32, completion_tokens: 9, total_tokens: 135 } });
  const { outputTokens, estimated } = meter.used({});
  assert.deepEqual([outputTokens, estimated], [103, false]);
  const late = new ReplyMeter(false);
  late.see({ choices: [{ delta: { content: 'x'.repeat(36) } }], usage: { prompt_tokens: 32 } });
  late.see({ choices: [], usage: { total_tokens: 41 } });
  assert.deepEqual([late.used({}).outputTokens, late.used({}).estimated], [9, false], 'the total may come by itself');
});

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
      return [Buffer.concat(out).toString(), meter.used({})];
    };
    const [hidden, used] = through(true);
    assert.equal(hidden, written([...TEXT, DONE]), `in pieces of ${size}`);
    assert.deepEqual([used.inputTokens, used.outputTokens, used.estimated], [7, 3, false]);
    assert.equal(through(false)[0], sent.toString());
  }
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

await check('a reply without usage is estimated from both sides, and one that had not come yet by its prompt', () => {
  const meter = new ReplyMeter(false);
  const unanswered = meter.used({ text: 'x'.repeat(389) });
  assert.deepEqual([unanswered.inputTokens, unanswered.outputTokens, unanswered.estimated], [100, 0, true]);
  meter.see({ choices: [] });
  meter.see({ choices: [{ delta: { content: 'x'.repeat(40), reasoning_content: 'y'.repeat(40), tool_calls: [{ function: { name: 'read', arguments: 'z'.repeat(36) } }] } }] });
  const used = meter.used({ content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(100_000)}` } }], text: 'x'.repeat(400) });
  assert.equal(used.outputTokens, 30);
  assert(used.inputTokens > 100 && used.inputTokens < 150, `an image is not counted by its length: ${used.inputTokens}`);
  assert.equal(used.estimated, true);
  const odd = new ReplyMeter(false);
  odd.part(Buffer.from('not json '));
  odd.part(Buffer.from('at all!'));
  assert.throws(() => odd.reply());
  assert.equal(odd.used({}).outputTokens, 4);
  odd.stream(Buffer.from('data: nor is this one is it\n\n: a note\n\ndata: [DONE]\n\n'));
  assert.equal(odd.used({}).outputTokens, 10, 'an event that does not read counts by its length');
});

await check('what a reply reports part of is estimated for the rest', () => {
  const sent = { text: 'x'.repeat(389) };   // 400 characters as JSON, 100 tokens
  const say = (n, more = {}) => ({ choices: [{ delta: { content: 'y'.repeat(n) } }], ...more });
  const read = (...chunks) => { const m = new ReplyMeter(false); for (const c of chunks) m.see(c); const u = m.used(sent); return [u.inputTokens, u.outputTokens, u.estimated]; };
  assert.deepEqual(read(say(0, { usage: { prompt_tokens: 7, completion_tokens: 0 } }), say(4000)), [7, 1000, true], 'the prompt first and the rest never');
  assert.deepEqual(read(say(4000), { choices: [], usage: { completion_tokens: 900 } }), [100, 900, true], 'no prompt');
  assert.deepEqual(read(say(400, { usage: { prompt_tokens: 7, completion_tokens: 90 } }), say(40)), [7, 100, true], 'a running count, then a cut');
  assert.deepEqual(read(say(400, { usage: { prompt_tokens: 7, completion_tokens: 90 } }), say(40, { usage: { prompt_tokens: 7, completion_tokens: 99 } })), [7, 99, false]);
  assert.deepEqual(read(say(400), { choices: [], usage: { prompt_tokens: 7, completion_tokens: 90 } }, { choices: [], usage: { prompt_tokens: 0, completion_tokens: 0 } }), [7, 90, false], 'a count is not undone by a 0');
  assert.deepEqual(read(say(400, { usage: { prompt_tokens: 7, completion_tokens: 90 } }), { choices: [], usage: { prompt_tokens: null, completion_tokens: '1', total_tokens: -5 } }), [7, 90, false], 'nor by what is no count');
  const partly = new ReplyMeter(false);
  partly.see(say(4, { usage: { prompt_tokens: 7, completion_tokens: 1, cost: 0.1 } }));
  assert.equal(partly.used(sent).reportedCost, 0.1);
  partly.see(say(4000));
  assert.equal(partly.used(sent).reportedCost, null, 'an amount from part way is not the whole cost');
  partly.see({ choices: [], usage: { completion_tokens: 900 } });
  assert.deepEqual([partly.used(sent).outputTokens, partly.used(sent).estimated, partly.used(sent).reportedCost], [900, false, null], 'nor does it stand for a later count');
  partly.see({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 901, cost: 0 } });
  assert.equal(partly.used(sent).reportedCost, 0, 'and 0 is an amount');
  // A whole report, in every way its fields can come apart and in any order, after each kind of partial one.
  const counts = { prompt_tokens: 7, completion_tokens: 1000, total_tokens: 1007 };
  const pick = (fields, n) => (n === 0 ? [[]] : fields.flatMap((f, i) => pick(fields.slice(i + 1), n - 1).map((rest) => [f, ...rest])));
  const ways = (fields) => (fields.length === 0 ? [[]] : fields.flatMap((_, n) => pick(fields, n + 1).flatMap((first) => ways(fields.filter((f) => !first.includes(f))).map((rest) => [first, ...rest]))));
  let tried = 0;
  for (const whole of [{ ...counts, cost: 0.1 }, { ...counts, cost: 0 }, { ...counts, cost: 0.1, is_byok: true }]) {
    const all = Object.keys(whole);
    for (const early of [null, { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8, cost: 0.001 }, { prompt_tokens: 7, completion_tokens: 0, total_tokens: 7, cost: 0 }, { completion_tokens: 1, cost: 0.001 }, { total_tokens: 8, cost: 0.001 }]) {
      for (const fields of all.flatMap((_, n) => pick(all, n + 1))) {
        if (!fields.includes('completion_tokens') && !fields.includes('total_tokens')) continue;
        const prompt = fields.includes('prompt_tokens') || early?.prompt_tokens > 0;
        for (const parts of ways(fields)) {
          const split = new ReplyMeter(false);
          split.see(say(4, early ? { usage: early } : {}));
          split.see(say(3996));
          for (const part of parts) split.see({ choices: [], usage: Object.fromEntries(part.map((f) => [f, whole[f]])) });
          const got = split.used(sent);
          const what = JSON.stringify([early, parts, whole]);
          const total = got.inputTokens + got.outputTokens;
          if (prompt) assert.deepEqual([got.inputTokens, got.outputTokens, got.estimated], [7, 1000, false], what);
          else assert(got.estimated && total === (fields.includes('total_tokens') ? 1007 : 1100), `${what}: ${total}`);
          // The amount of the last report where that has all the tokens and no other bill comes with it, and else the price.
          const last = parts.at(-1);
          const stated = prompt && !fields.includes('is_byok') && last.includes('cost') && (last.includes('total_tokens') || (last.includes('prompt_tokens') && last.includes('completion_tokens')));
          assert.equal(got.reportedCost, stated ? whole.cost : null, what);
          tried++;
        }
      }
    }
  }
  assert(tried > 5000, `${tried} ways`);
  // Any of the six counts there are, in any order, with an estimate for the rest. The request and the text come to the
  // same 100 and 50 by their length, so whatever was reported, the sums are those and every count that was is in them.
  const six = [['prompt_tokens', 100], ['completion_tokens', 50], ['total_tokens', 150], ['cached_tokens', 60, 'prompt_tokens_details'], ['cache_write_tokens', 10, 'prompt_tokens_details'], ['reasoning_tokens', 20, 'completion_tokens_details']];
  const report = (part) => part.reduce((usage, [name, n, group]) => (group ? { ...usage, [group]: { ...usage[group], [name]: n } } : { ...usage, [name]: n }), {});
  const first = [['prompt_tokens', 100], ['completion_tokens', 1], ['total_tokens', 101], ['cached_tokens', 5, 'prompt_tokens_details'], ['reasoning_tokens', 1, 'completion_tokens_details']];
  let orders = 0;
  for (const early of [[], first]) for (const some of six.flatMap((_, n) => pick(six, n + 1))) for (const parts of ways(some)) {
    const split = new ReplyMeter(false);
    split.see(say(4, early.length ? { usage: report(early) } : {}));
    split.see(say(196));
    for (const part of parts) split.see({ choices: [], usage: report(part) });
    const got = split.used(sent);
    const known = (name) => [...some, ...early].find(([n]) => n === name)?.[1] ?? 0;
    const [read, written] = [known('cached_tokens'), known('cache_write_tokens')];
    assert.deepEqual([got.inputTokens, got.cacheReadTokens, got.cacheCreateTokens, got.outputTokens, got.reasoningTokens], [100 - read - written, read, written, 50, known('reasoning_tokens')], JSON.stringify([early, parts]));
    orders++;
  }
  assert(orders > 18_000, `${orders} orders`);
  // The same with estimates that are off, as they are: what was reported is booked as it was, and a total is the sum.
  let seed = 11;
  const upTo = (n) => {   // mulberry32: the same replies in every run
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  for (let n = 0; n < 50_000; n++) {
    const [cached, written, reasoning] = [300, 100, 900].map((most) => (upTo(3) ? 1 + upTo(most) : 0));
    const [prompt, completion] = [cached + written + 1 + upTo(600), reasoning + 1 + upTo(300)];
    const all = [['prompt_tokens', prompt], ['completion_tokens', completion], ['total_tokens', prompt + completion], ['cached_tokens', cached, 'prompt_tokens_details'], ['cache_write_tokens', written, 'prompt_tokens_details'], ['reasoning_tokens', reasoning, 'completion_tokens_details']];
    const some = all.filter(([, count]) => count > 0 && upTo(3));
    for (let i = some.length - 1; i > 0; i--) { const j = upTo(i + 1); [some[i], some[j]] = [some[j], some[i]]; }
    const m = new ReplyMeter(false);
    m.see(say(upTo(4000)));
    for (let i = 0; i < some.length;) { const size = 1 + upTo(6); m.see({ choices: [], usage: report(some.slice(i, i + size)) }); i += size; }
    const got = m.used({ text: 'x'.repeat(upTo(4000)) });
    const sent = got.inputTokens + got.cacheReadTokens + got.cacheCreateTokens;
    const booked = { prompt_tokens: sent, completion_tokens: got.outputTokens, total_tokens: sent + got.outputTokens, cached_tokens: got.cacheReadTokens, cache_write_tokens: got.cacheCreateTokens, reasoning_tokens: got.reasoningTokens };
    assert(got.inputTokens >= 0 && some.every(([name, count]) => booked[name] === count), `${JSON.stringify(some)}: ${JSON.stringify(booked)}`);
  }
  // Counts that grow with the text, where all of it shows: whatever a report leaves out, and whenever one comes, it is known.
  for (let n = 0; n < 50_000; n++) {
    const [prompt, m, log] = [50 + upTo(500), new ReplyMeter(false), []];
    let output = 0;
    for (let left = 1 + upTo(4); left > 0; left--) {
      const more = 1 + upTo(200);
      output += more;
      const usage = { ...(upTo(3) ? {} : { prompt_tokens: prompt }), ...(upTo(2) ? { completion_tokens: output } : {}), ...(upTo(2) ? { total_tokens: prompt + output } : {}) };
      m.see(say(more * 4, { usage }));
      log.push(usage);
    }
    const got = m.used({ text: 'x'.repeat(prompt * 4 - JSON.stringify({ text: '' }).length) });
    assert.deepEqual([got.inputTokens, got.outputTokens], [prompt, output], JSON.stringify(log));
  }
  assert.deepEqual(read(say(4, { usage: { completion_tokens: 1 } }), say(3996), { choices: [], usage: { total_tokens: 1007 } }), [7, 1000, true], 'a completion count from part way leaves the rest of the total to the text');
  // An estimate is never less than what was reported of it, and reasoning that is shown is not counted twice.
  const parts = (usage, n) => { const m = new ReplyMeter(false); m.see(say(n)); m.see({ choices: [], usage }); const u = m.used(sent); return [u.inputTokens, u.cacheReadTokens, u.outputTokens, u.reasoningTokens]; };
  assert.deepEqual(parts({ prompt_tokens: 7, completion_tokens_details: { reasoning_tokens: 1000 } }, 4), [7, 0, 1000, 1000]);
  assert.deepEqual(parts({ prompt_tokens: 7, completion_tokens_details: { reasoning_tokens: 900 } }, 4000), [7, 0, 1000, 900]);
  assert.deepEqual(parts({ completion_tokens: 1, prompt_tokens_details: { cached_tokens: 600 } }, 4), [0, 600, 1, 0]);
  assert.deepEqual(parts({ total_tokens: 1000, prompt_tokens_details: { cached_tokens: 600 } }, 4), [0, 600, 400, 0]);
  assert.deepEqual(read(say(4, { usage: { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8 } }), say(3996), { choices: [], usage: { prompt_tokens: 7, completion_tokens: 0, total_tokens: 7 } }), [7, 1000, true], 'a report of no output counts none of the text');
  assert.deepEqual(read(say(4000), { choices: [], usage: { total_tokens: 7 } }, { choices: [], usage: { prompt_tokens: 7 } }), [7, 1000, true], 'nor when that shows later');
  for (const [total, want] of [[1007, [7, 1000, true]], [1050, [50, 1000, true]], [5000, [100, 4900, true]], [900, [1, 899, true]]]) assert.deepEqual(read(say(4000), { choices: [], usage: { total_tokens: total } }), want, `${total} in all is ${total} in all`);
  const old = new ReplyMeter(false);
  old.see({ choices: [{ message: { content: null, function_call: { name: 'read', arguments: 'z'.repeat(396) } } }] });
  assert.equal(old.used(sent).outputTokens, 100, 'a call in the form from before tool_calls');
  const args = { file: 'a', content: 'z'.repeat(4000) };
  for (const say of [{ content: `data:image/png;base64,${'z'.repeat(4000)}` }, { reasoning_content: 'z'.repeat(4000), thinking_blocks: [{ type: 'thinking', thinking: 'z'.repeat(4000), signature: 'z'.repeat(900) }], provider_specific_fields: { x: 'z'.repeat(4000) } }, { reasoning_details: [{ text: 'z'.repeat(4000) }] }, { content: null, tool_calls: [{ id: 'x'.repeat(80), type: 'custom', custom: { name: 'patch', input: 'z'.repeat(4000) } }] }, { tool_calls: [{ type: 'new', new: { text: 'z'.repeat(4000) } }] }, { thinking: 'z'.repeat(4000) }, { tool_calls: [{ function: { name: 'Write', arguments: args } }] }, { function_call: { name: 'Write', arguments: args } }]) {
    const object = new ReplyMeter(false);
    object.see({ choices: [{ message: say }] });
    const { outputTokens } = object.used(sent);
    assert(outputTokens >= 1000 && outputTokens < 1020, `${JSON.stringify(say).slice(0, 60)}: ${outputTokens}`);
  }
  const bytes = new ReplyMeter(false);
  bytes.see({ choices: [{ message: { role: 'assistant', content: 'four', reasoning: 'abcd', reasoning_content: 'abcd', audio: { id: 'a', data: 'A'.repeat(9000), transcript: 'four' }, images: [{ image_url: { url: `data:image/png;base64,${'A'.repeat(9000)}` } }] } }] });
  assert.equal(bytes.used(sent).outputTokens, 3, 'a picture or a sound is not counted by its length, nor reasoning twice');
});

await check('an event too long to hold back goes on in pieces, and is counted', () => {
  const meter = new ReplyMeter(true);
  const piece = Buffer.from('z'.repeat(300_000));
  let through = 0;
  for (let i = 0; i < 9; i++) through += meter.stream(piece).length;
  assert(through >= 1_200_000, `${through} bytes went on before the end`);
  assert.equal(through + meter.streamEnd().length, 2_700_000);
  assert.equal(meter.used({}).outputTokens, 675_000, 'every piece of it, the last too');
  assert(meter.used({}).outputTokens >= 300_000);
});

await check('with a budget in dollars only what a price per token covers goes out', () => {
  const own = [{ type: 'function', function: { name: 'f' } }, { type: 'custom', custom: { name: 'g' } }];
  const plain = { model: 'm', messages: [], stream: true, tools: own, tool_choice: { type: 'function', function: { name: 'f' } }, service_tier: 'flex', models: null };
  assert.deepEqual(atTokenPrice(at(LOCAL), plain), { sent: plain, left: [] });
  const more = { model: 'm', tools: [...own, { type: 'web_search' }, { type: 'mcp' }, 'odd'], tool_choice: { type: 'web_search' }, service_tier: 'priority', web_search_options: {} };
  assert.deepEqual(atTokenPrice(at(LOCAL), more), { sent: { model: 'm', tools: own }, left: ['service_tier', 'web_search_options', 'tools.web_search', 'tools.mcp', 'tools.?'] });
  assert.equal(more.tools.length, 5, 'the request itself is not changed');
  // What a tool holds makes it one the client runs, in `tools` and in the older `functions`, and not the type it gives itself.
  const choice = { type: 'function', function: { name: 'f' } };
  const mine = [{ function: { name: 'f', parameters: {} } }, { type: null, function: { name: 'f' } }, { type: 'function', name: 'f', parameters: {} }, { type: 'custom', name: 'g' }, { name: 'f' }];
  for (const field of ['tools', 'functions']) {
    assert.deepEqual(atTokenPrice(at(LOCAL), { model: 'm', [field]: mine, tool_choice: choice }), { sent: { model: 'm', [field]: mine, tool_choice: choice }, left: [] }, field);
    for (const [tool, name] of [
      [{ type: 'function', googleSearch: {} }, 'googleSearch'], [{ googleSearch: {} }, 'googleSearch'], [{ type: 'custom', enterpriseWebSearch: {} }, 'enterpriseWebSearch'], [{ codeExecution: {}, type: 'function' }, 'codeExecution'],
      [{ type: 'web_search', name: 'f', function: { name: 'f' } }, 'web_search'], [{ type: 'computer_use', name: 'f' }, 'computer_use'], [{ type: 'function' }, '?'], [{ type: 'function', function: 'f' }, '?'], [{ type: ['web_search'], name: 'f' }, '?'], ['googleSearch', '?'], [null, '?'],
    ]) {
      assert.deepEqual(atTokenPrice(at(LOCAL), { model: 'm', [field]: [tool, mine[0]], tool_choice: choice }), { sent: { model: 'm', [field]: [mine[0]], tool_choice: choice }, left: [`${field}.${name}`] }, `${field}: ${JSON.stringify(tool)}`);
    }
  }
  // Beside a function, a field that is none of a tool's stays here and the function goes.
  for (const [tool, kept] of [[{ ...mine[0], googleSearch: {}, urlContext: null }, mine[0]], [{ name: 'f', googleSearch: {} }, { name: 'f' }]]) for (const field of ['tools', 'functions']) {
    assert.deepEqual(atTokenPrice(at(LOCAL), { model: 'm', [field]: [tool, tool] }), { sent: { model: 'm', [field]: [kept, kept] }, left: [`${field}.googleSearch`] });
  }
  assert.deepEqual(atTokenPrice(at(LOCAL), { model: 'm', functions: [{ name: 'f', cache_control: { type: 'ephemeral' } }] }), { sent: { model: 'm', functions: [{ name: 'f' }] }, left: ['cache_control'] });
  assert.deepEqual(atTokenPrice(at(LOCAL), { model: 'm', functions: [{ googleSearch: {} }], function_call: 'auto' }), { sent: { model: 'm' }, left: ['functions.googleSearch'] });
  // As many names as fit in a request, each once. One by one against a list this took minutes, and the proxy serves nobody meanwhile.
  const started = performance.now();
  const names = Array.from({ length: 200_000 }, (_, i) => `t${i}`);
  const many = atTokenPrice(at(LOCAL), { model: 'm', tools: [...names, ...names].map((type) => ({ type })), functions: [{ name: 'f', ...Object.fromEntries(names.map((n) => [n, 1])) }] });
  assert(many.left.length === 400_000 && performance.now() - started < 20_000, `${many.left.length} names in ${Math.round(performance.now() - started)} ms`);
  const mark = { type: 'ephemeral', ttl: '1h' };
  const cached = { messages: [{ role: 'system', content: [{ type: 'text', text: 'x', cache_control: mark }] }, { role: 'user', content: 'y', cache_control: mark }, { role: 'assistant', tool_calls: [{ id: 'a', cache_control: mark, function: { name: 'f', cache_control: mark } }] }], tools: [{ ...own[0], cache_control: mark }, { type: 'function', function: { name: 'g', cache_control: mark, parameters: { properties: { cache_control: { type: 'string' } } } } }], prompt_cache_retention: '24h' };
  const bare = { messages: [{ role: 'system', content: [{ type: 'text', text: 'x' }] }, { role: 'user', content: 'y' }, { role: 'assistant', tool_calls: [{ id: 'a', function: { name: 'f' } }] }], tools: [own[0], { type: 'function', function: { name: 'g', parameters: { properties: { cache_control: { type: 'string' } } } } }] };
  assert.deepEqual(atTokenPrice(at(LOCAL), cached), { sent: bare, left: ['prompt_cache_retention', 'cache_control'] }, 'a cache write has a price of its own');
  const { prompt_cache_retention: _kept, ...marked } = cached;
  assert.deepEqual(atTokenPrice(at('https://openrouter.ai/api/v1'), marked), { sent: marked, left: [] }, 'and OpenRouter says what it was');
  assert.deepEqual(atTokenPrice(at(LOCAL), { tools: [{ type: 'web_search' }], tool_choice: 'required', parallel_tool_calls: true }).sent, {});
  for (const field of ['models', 'fallbacks', 'context_window_fallbacks', 'content_policy_fallbacks', 'plugins', 'route', 'user_config', 'a field nobody knows', '']) assert.deepEqual(atTokenPrice(at(LOCAL), { model: 'm', [field]: [{ m: ['dear'] }] }), { refused: field });
  const odd = JSON.parse('{"type":{"toString":1,"valueOf":1}}');
  assert.deepEqual(atTokenPrice(at(LOCAL), { tools: [own[0], odd], tool_choice: odd }).left, ['tools.?'], 'a type that is no text, and cannot be made one');
  const router = at('https://openrouter.ai/api/v1', { '*': { input: 1, output: 2 } });
  assert.deepEqual(['openai/gpt-4o:online', 'openai/gpt-4o:ONLINE ', 'openai/gpt-4o:nitro'].map((m) => rateOn(router, m)?.input ?? null), [null, null, 1], 'a name that buys a search has no price');
});

await check('a request holds the whole budget, and dollars only where there are any', () => {
  const budget = { usdPerDay: 40, tokensPerDay: 90_000 };
  const free = { '*': { input: 0, output: 0 } };
  const hold = (backend, b = budget) => { const { usd, tokens } = backendReservation(backend, 'm', b); return [usd, tokens]; };
  for (const backend of [at(LOCAL), at(LOCAL, { '*': { input: 1, output: 2 } }), at('https://api.openai.com/v1'), at('https://openrouter.ai/api/v1')]) assert.deepEqual(hold(backend), [40, 90_000]);
  assert.deepEqual(hold(at(LOCAL, free)), [0, 90_000]);
  assert.deepEqual(hold(at(LOCAL, { '*': { input: 0, output: 0, cachedInput: 1 } })), [40, 90_000], 'a cached token that costs is a cost');
  assert.deepEqual(hold(at('https://openrouter.ai/api/v1', free)), [40, 90_000], 'its bill says what it cost, whatever was saved');
  assert.deepEqual(hold(at(LOCAL), { tokensPerDay: 5 }), [0, 5], 'a cap nobody set holds nothing');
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
  // As a dario from before 7.0 leaves the file when it writes it.
  const older = parseLedger(JSON.stringify(file, (k, v) => (k === 'usd' || k === 'unpriced' ? undefined : v)));
  assert.deepEqual(summarizeLedger(older, 'p', now).perBackend, { desk: { requests: 3, tokens: 3000, cost: 0, unpriced: 3 } });
  assert.deepEqual([consumerDayUsage(older, 'bot', now).usd, consumerDayUsage(older, 'bot', now).tokens], [10, 1_003_000], 'what it cost is not known, and no other model\'s price is put there');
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
  const { perBackend: _, ...older } = summarizeLedger(emptyLedger(now), 'p', now);
  assert.match(formatLedgerSummary(older).join('\n'), /covered by subscriptions/, 'a proxy from before this still answers the command');
});

await check('a backend may have any name a file can have, a seat\'s included', () => {
  const a = new Analytics();
  const file = emptyLedger(now);
  for (const r of [row({ account: 'work', model: 'claude-sonnet-5', costUsd: undefined, claim: 'five_hour', util5h: 0.6 }), row({ account: 'work', model: 'work:m' }), row({ account: 'constructor', model: 'constructor:m', costUsd: null })]) { a.record(r); addToLedger(file, r); }
  const s = a.summary();
  assert.deepEqual([s.perAccount.work.requests, s.perAccount.work.currentUtil5h, Object.keys(s.perAccount)], [1, 0.6, ['work']]);
  assert.deepEqual(s.perBackend.work, { requests: 1, inputTokens: 600, outputTokens: 400, cacheReadTokens: 0, cacheCreateTokens: 0, costUsd: 0.5, unpriced: 0 });
  assert.deepEqual([Object.hasOwn(s.perBackend, 'constructor'), s.perBackend.constructor.unpriced], [true, 1]);
  for (let i = 0; i < 1000; i++) a.record(row({ account: 'tiny', model: 'tiny:m', costUsd: 0.0000004 }));
  near(a.summary().perBackend.tiny.costUsd, 0.0004);
  const { perBackend } = summarizeLedger(file, 'p', now);
  assert.deepEqual([perBackend.work.requests, Object.hasOwn(perBackend, 'constructor')], [1, true]);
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
await saveBackend({ provider: 'openai', name: 'router', apiKey: 'k', baseUrl: 'https://openrouter.ai/api/v1', prices: PRICE });
await serve('idle', (body, res) => { sse(res); res.write(': waiting\n\n'); held.push(res); }, { '*': { input: 0, output: 0 } });
await serve('cut', (body, res) => { sse(res); res.write(`data: {"choices":[{"index":0,"delta":{"content":"${'x'.repeat(4000)}"}}]}\n\n`); setTimeout(() => res.destroy(), 30); }, PRICE);
await serve('hang', (body, res) => { sse(res); res.write(`data: {"choices":[{"index":0,"delta":{"content":"${'x'.repeat(4000)}"}}]}\n\n`); held.push(res); }, PRICE);

const file = { version: 1, keys: [] };
const keys = {};
for (const [name, budget] of Object.entries({
  plain: null, tokens: { tokensPerDay: 25 }, usd: { usdPerDay: 0.05 }, usd2: { usdPerDay: 5 }, burst: { usdPerDay: 5 }, guard: { usdPerDay: 5 }, rung: { usdPerDay: 5 },
  one: { usdPerDay: 100 }, two: { usdPerDay: 100 }, three: { usdPerDay: 100 }, four: { usdPerDay: 100 }, messages: { usdPerDay: 100 }, marked: { usdPerDay: 100 }, guardtokens: { tokensPerDay: 1e6 }, taken: { usdPerDay: 1e6 },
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
    const asked = [];
    for (const [model, path] of [['old', '/v1/chat/completions'], ['new', '/v1/messages'], ['old', '/v1/messages'], ['new', '/v1/chat/completions']]) {
      await post('plain', { model: `mixed:${model}`, stream: true, max_tokens: 9 }, path);
      asked.push(...seen.mixed.splice(0).map((b) => `${b.model} ${b.stream_options !== undefined}`));
    }
    assert.deepEqual(asked, ['old true', 'old false', 'new true', 'old false', 'new true'], 'a model that takes it is asked, whatever another one on that backend said');
    const long = `old${'x'.repeat(600)}`;
    for (let i = 0; i < 2; i++) await post('plain', { model: `mixed:${long}`, stream: true });
    assert.deepEqual(seen.mixed.splice(0).map((b) => b.stream_options !== undefined), [true, false, true, false], 'a name too long to keep is asked each time');
    const other = await post('plain', { model: 'picky:m', stream: true });
    assert.deepEqual([other.status, other.text, seen.picky.length], [400, '{"error":{"message":"no such model"}}', 1]);
  });

  await check('a reply that never says, breaks off or is left still counts', async () => {
    await post('two', { model: 'silent:m', stream: true });
    const silent = await usedBy('two', 1000);
    assert(silent.usedTokens >= 1000 && silent.usedTokens < 1100 && silent.usedUsd >= 10, JSON.stringify(silent));
    // JSON.stringify with a function runs out of stack on this one.
    await post('two', { model: 'silent:m', stream: true, metadata: { x: JSON.parse(`${'['.repeat(2000)}${']'.repeat(2000)}`) } });
    assert((await usedBy('two', silent.usedTokens + 2000)).usedTokens >= silent.usedTokens + 2000, 'a request nested deep is counted like any other');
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
      await new Promise((r) => setTimeout(r, 50));
      for (const res of held.splice(0)) res.destroy();
      assert((await usedBy('four', want)).usedTokens >= want, path);
    }
  });

  await check('a request the backend took is never nothing, and one it refused is, however it ends', async () => {
    const impatient = await start({ upstreamTimeoutMs: 300 });
    // A fetch can lose its deadline to the garbage collector (see chunksUntil).
    setFlagsFromString('--expose-gc');
    const collecting = setInterval(runInNewContext('gc'), 50);
    const long = [{ role: 'user', content: 'x'.repeat(4000) }];
    // The request log has a line for each request, of both proxies.
    const filed = async () => (await readFile(join(home, 'requests.log'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.consumer === 'taken');
    let seenLines = 0;
    for (const path of ['/v1/chat/completions', '/v1/messages']) for (const stream of [true, false]) {
      const where = `${path}${stream ? ', streamed' : ''}`;
      const spends = async (what, atLeast, request) => {
        await request();
        for (let n = 0; n < 100 && (await filed()).length === seenLines; n++) await new Promise((r) => setTimeout(r, 20));
        const rows = await filed();
        assert.equal(rows.length, ++seenLines, `${where}: ${what}: filed once`);
        const { in_tokens: input, out_tokens: output, cost_usd: cost } = rows.at(-1);
        assert(atLeast === 0 ? input + output + cost === 0 : input > 0 && input + output >= atLeast && cost > 0, `${where}: ${what}: ${input} in, ${output} out, $${cost}`);
      };
      const timesOut = (body) => post('taken', { stream, max_tokens: 9, ...body }, path, impatient);
      const leaves = async (body, key = 'taken', then = () => {}) => {
        held.length = 0;
        const leave = new AbortController();
        const gone = fetch(`${base}${path}`, { method: 'POST', signal: leave.signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${keys[key]}` }, body: JSON.stringify({ stream, max_tokens: 9, messages: long, ...body }) }).then((r) => r.text()).catch(() => {});
        for (let n = 0; n < 100 && held.length === 0; n++) await new Promise((r) => setTimeout(r, 25));
        await new Promise((r) => setTimeout(r, 50));
        leave.abort();
        await gone;
        await new Promise((r) => setTimeout(r, 50));
        then();
      };
      if (stream) await spends('an answer nobody can read', 1000, () => post('taken', { model: 'garbled:m', stream, max_tokens: 9 }, path));
      await spends('broke off inside its answer', 1000, () => post('taken', { model: 'half:m', stream, max_tokens: 9 }, path).catch(() => {}));
      await spends('the client left, and the answer came', 10, () => leaves({ model: 'mute:m' }, 'taken', () => { assert(!held[0].left, 'it is read to its end'); held[0].say(); }));
      const { in_tokens: input, out_tokens: output, cost_usd: cost, status, tokens_estimated: guessed } = (await filed()).at(-1);
      assert.deepEqual([input, output, cost, status, guessed ?? false], [7, 3, 0.037, 499, false], `${where}: what the backend says it was`);
      await spends('the client left, and the connection broke before any answer', 0, () => leaves({ model: 'mute:m' }, 'taken', () => held[0].destroy()));
      await spends('the client left, and a refusal came that stalls', 0, () => leaves({ model: 'mute:m' }, 'taken', () => { held[0].writeHead(429, { 'content-type': 'application/json' }); held[0].write('{'); }));
      await leaves({ model: 'mute:m' }, 'plain');
      for (let n = 0; n < 50 && !held[0].left; n++) await new Promise((r) => setTimeout(r, 20));
      assert(held[0].left, `${where}: without a budget a client that leaves stops it`);
      await spends('an answer that stops part way', 1000, () => timesOut({ model: 'stuck:m' }).catch(() => {}));
      await spends('no answer in time', 1000, () => timesOut({ model: 'mute:m', messages: long }));
      for (const status of [400, 429]) {
        await spends(`a ${status} that stalls, and the client left`, 0, () => leaves({ model: 'stalls:m', max_tokens: status }));
        await spends(`a ${status} that stalls until the time is up`, 0, () => timesOut({ model: 'stalls:m', max_tokens: status }).catch(() => {}));
      }
      for (const model of ['picky:m', 'down:m']) await spends(`refused, or never reached (${model})`, 0, () => post('taken', { model, stream, max_tokens: 9 }, path));
      for (const res of held.splice(0)) res.destroy();
    }
    clearInterval(collecting);
  });

  await check('Claude Code\'s endpoint is counted the same way', async () => {
    for (const stream of [true, false]) assert.equal((await post('messages', { model: 'paid:m', stream, max_tokens: 9 }, '/v1/messages')).status, 200);
    const used = await usedBy('messages', 20);
    assert.equal(used.usedTokens, 20);
    near(used.usedUsd, 0.074);
    for (const path of ['/v1/messages', '/v1/chat/completions']) {
      const r = await post('messages', { model: 'cr:m', stream: true, max_tokens: 9 }, path);
      assert(r.status === 200 && r.text.includes('caf\u00e9') && !r.text.includes('event: error'), r.text);
    }
    assert.equal((await usedBy('messages', 40)).usedTokens, 40, 'a stream whose lines end at CR too, on both endpoints');
    assert.equal((await post('one', { model: 'shout:m', stream: true })).text, [...TEXT, DONE].join(''), 'a content type in capitals is the same type');
    for (const path of ['/v1/messages', '/v1/chat/completions']) assert.equal((await post('messages', { model: 'unended:m', stream: true, max_tokens: 9 }, path)).status, 200);
    assert.equal((await usedBy('messages', 60)).usedTokens, 60, 'and one that stops after its last line');
    for (const path of ['/v1/messages', '/v1/chat/completions']) for (const stream of [true, false]) {
      const r = await post('marked', { model: 'marked:m', stream, max_tokens: 9 }, path);
      assert(r.status === 200 && r.text.includes(stream ? 'caf\u00e9' : 'ok'), r.text);
    }
    assert.equal((await usedBy('marked', 40)).usedTokens, 40, 'and one that starts with a byte order mark, whole or not');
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

  await check('a key with a budget in dollars cannot have a free model answered by a dear one', async () => {
    const free = seen.free.length;
    const body = { model: 'free:m', context_window_fallbacks: [{ m: ['dear'] }] };
    const no = await post('usd2', body);
    const { error } = JSON.parse(no.text);
    assert.deepEqual([no.status, error.code, error.param, seen.free.length], [403, 'key_budget_unpriced', 'context_window_fallbacks', free]);
    for (const [request, path] of [[{ '': 1, ...body }, '/v1/chat/completions'], [{ model: 'router:x/y:online', max_tokens: 9 }, '/v1/chat/completions'], [{ model: 'router:x/y:online', max_tokens: 9 }, '/v1/messages'], [{ model: 'free:openrouter/x:online' }, '/v1/chat/completions']]) {
      const r = await post('usd2', request, path);
      assert.deepEqual([r.status, seen.free.length], [403, free], `${path} ${JSON.stringify(request)}: ${r.text}`);
    }
    for (const key of ['plain', 'guardtokens']) assert.equal((await post(key, body)).status, 200);
    assert.deepEqual(seen.free.slice(free).map((b) => b.context_window_fallbacks), [body.context_window_fallbacks, body.context_window_fallbacks], 'no such budget, no such question');
    const left = await post('usd2', { model: 'free:m', service_tier: 'priority', web_search_options: {} });
    assert.deepEqual([left.status, left.headers.get('x-dario-fields-not-sent'), seen.free.at(-1).service_tier], [200, 'service_tier, web_search_options', undefined]);
  });

  await check('a request dario sends again for a key with a budget goes to no backend, where nothing would hold it', async () => {
    const replay = async (cap) => (await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': ROOT, ...(cap ? { 'x-dario-key-budget': cap } : {}) }, body: JSON.stringify({ model: 'free:m', messages }) })).status;
    assert.deepEqual([await replay('1'), await replay()], [403, 200]);
  });

  await check('a key with a budget has one request out at a time, and is told to come back soon', async () => {
    const all = Array.from({ length: 6 }, () => post('burst', { model: 'hang:m', stream: true, max_tokens: 10 }).catch(() => ({ status: 0 })));
    for (let i = 0; i < 100 && held.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
    const second = await post('burst', { model: 'paid:m', max_tokens: 1 });
    assert.deepEqual([second.status, second.headers.get('retry-after')], [429, '5']);
    assert.match(second.text, /reserved for 1 in flight.*try again in a few seconds/);
    for (const res of held.splice(0)) res.destroy();
    assert.equal((await Promise.all(all)).filter((r) => r.status === 429).length, 5);
    await usedBy('burst', 1000);
    assert.equal((await post('burst', { model: 'paid:m' })).status, 429, 'and a budget that is spent is spent');
  });

  await check('a refused request with an absurd count frees nothing that another one holds', async () => {
    const first = post('guard', { model: 'hang:m', stream: true });
    for (let i = 0; i < 100 && held.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
    for (const more of [{ max_tokens: 1, n: 1e100 }, { max_tokens: 1e100 }, {}]) assert.equal((await post('guard', { model: 'paid:m', ...more })).status, 429, JSON.stringify(more));
    for (const res of held.splice(0)) res.destroy();
    await first;
  });

  await check('a backend that is free holds no dollars, so a key runs side by side there', async () => {
    const both = [0, 1].map(() => post('usd2', { model: 'idle:m', stream: true }));
    for (let i = 0; i < 100 && held.length < 2; i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(held.length, 2);
    for (const res of held.splice(0)) res.destroy();
    await Promise.all(both);
  });

  await check('a spent plan falls back to a backend a budget can be held to, and passes over one it cannot', async () => {
    console.log = console.warn = () => {};
    const chained = await start({ poolFallbackModel: 'unpriced:m,paid:m' });
    const searching = await start({ poolFallbackModel: 'router:x/y:online,paid:m' });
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
    const passed = [seen.unpriced.length, seen.paid.length];
    const over = await post('rung', { model: 'claude-sonnet-5', max_tokens: 9, models: ['dear'] }, '/v1/chat/completions', chained);
    assert(over.status === 429 && !over.text.includes('key_budget'), `the plan's own answer: ${over.status} ${over.text}`);
    assert.deepEqual([seen.unpriced.length, seen.paid.length], passed, 'nor does a fallback carry what may cost anything');
    const mine = (await (await fetch(`${chained}/analytics`, { headers: { 'x-api-key': ROOT } })).json()).budgets.rung;
    near(mine.usedUsd, 0.074);
    const next = await post('rung', { model: 'claude-sonnet-5', max_tokens: 9 }, '/v1/chat/completions', searching);
    assert.deepEqual([next.status, seen.paid.length], [200, passed[1] + 1], `past a name that buys a search: ${next.text}`);
    const again = await fetch(`${chained}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': ROOT, 'x-dario-key-budget': '1' }, body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 9, messages }) });
    await again.text();
    assert.deepEqual([again.status, seen.paid.length, seen.unpriced.length], [429, passed[1] + 1, passed[0]], 'nor does a replay take the rung');
  });

  await check('a name of a model is filed up to a length', async () => {
    const name = 'n'.repeat(100_000);
    assert.equal((await post('plain', { model: `free:${name}` })).status, 200);
    assert.equal(seen.free.at(-1).model, name, 'the backend gets all of it');
    const filed = Object.keys((await analytics()).lifetime.perModel).filter((m) => m.includes('nnn'));
    assert.deepEqual(filed, [`free:${'n'.repeat(200)}`]);
  });

  await check('with the ledger off a key with a budget reaches no backend, and one without does', async () => {
    const uncounted = await start({ ledger: false });
    for (const path of ['/v1/chat/completions', '/v1/messages']) {
      for (const key of ['tokens', 'usd2']) {
        const before = seen.paid.length;
        const r = await post(key, { model: 'paid:m', max_tokens: 9 }, path, uncounted);
        assert(r.status === 403 && r.text.includes('--no-ledger') && seen.paid.length === before, `${key} ${path}: ${r.status} ${r.text}`);
      }
      assert.equal((await post('plain', { model: 'paid:m', max_tokens: 9 }, path, uncounted)).status, 200);
    }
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
