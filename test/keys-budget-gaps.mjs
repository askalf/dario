// What a key with a daily budget is charged when the usual count is missing: a client that
// leaves before the final usage, a stream that dies, and an answer dario resumed. Each of these
// used to cost the key nothing. And a backend nobody has priced, which a budget in dollars cannot
// be held to (test/backend-metering.mjs has the ones that are priced).

import { createServer, request } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

let pass = 0, fail = 0;
const print = process.stdout.write.bind(process.stdout);
const check = (name, cond, detail) => {
  if (cond) { print(`  OK ${name}\n`); pass++; }
  else { print(`  FAIL ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 600)}\n`); fail++; }
};
const header = (n) => print(`\n=== ${n} ===\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const home = mkdtempSync(join(tmpdir(), 'dario-budget-gaps-'));
const dario = join(home, '.dario');
const ROOT = 'root-secret-for-the-gap-test';
Object.assign(process.env, { HOME: home, USERPROFILE: home, DARIO_API_KEY: ROOT, DARIO_IGNORE_CC_CREDENTIALS: '1', DARIO_CODEX_USAGE_POLL_MS: '0', DARIO_PRESENCE: '0' });
for (const k of ['DARIO_KEYS', 'DARIO_KEYS_PATH', 'DARIO_LEDGER', 'DARIO_LEDGER_PATH', 'DARIO_ANALYTICS_TOKEN']) delete process.env[k];
const soon = Date.now() + 6 * 3_600_000;
const put = (dir, name, value) => { mkdirSync(join(dario, dir), { recursive: true }); writeFileSync(join(dario, dir, `${name}.json`), JSON.stringify(value)); };
put('accounts', 'one', { alias: 'one', accessToken: 'a', refreshToken: 'r', expiresAt: soon, scopes: ['user:inference'], deviceId: 'd', accountUuid: 'u' });
for (const alias of ['gpt', 'gpt2']) put('codex-accounts', alias, { alias, accessToken: `c-${alias}`, refreshToken: 'r', expiresAt: soon, accountId: `acct-${alias}` });

const TEXT = 'x'.repeat(4_000);          // 1,000 tokens at four characters each
const ARGS = JSON.stringify({ a: 'z'.repeat(3_992) });   // the same, as a tool's arguments
let codexAnswered = 0;
const cutOnce = new Set();               // the seats' answers to a `cut-once` request: the first is cut
const listen = (handler) => new Promise((resolve) => { const s = createServer(handler); s.listen(0, '127.0.0.1', () => resolve(s)); });
const read = async (req) => { let b = ''; for await (const c of req) b += c; return b; };

// A ChatGPT backend that writes TEXT and then never finishes.
const codex = await listen(async (req, res) => {
  if (req.url.includes('/models')) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ models: [{ slug: 'gpt-target', visibility: 'list' }] })); }
  const asked = await read(req);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.flushHeaders();
  codexAnswered++;
  if (asked.includes('only-headers')) return;
  const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev('response.created', { response: { id: 'resp_1', status: 'in_progress' } });
  if (asked.includes('only-a-tool')) {
    // The arguments come whole, in the closing events alone; then the connection drops.
    const item = { id: 'fc', type: 'function_call', call_id: 'call_1', name: 'f', arguments: '' };
    ev('response.output_item.added', { output_index: 0, item });
    ev('response.function_call_arguments.done', { item_id: 'fc', output_index: 0, arguments: ARGS });
    ev('response.output_item.done', { output_index: 0, item: { ...item, arguments: ARGS } });
    setTimeout(() => res.destroy(), 50);
    return;
  }
  ev('response.output_item.added', { output_index: 0, item: { id: 'm', type: 'message', role: 'assistant', content: [] } });
  ev('response.content_part.added', { item_id: 'm', output_index: 0, content_index: 0, part: { type: 'output_text', text: '' } });
  ev('response.output_text.delta', { item_id: 'm', output_index: 0, content_index: 0, delta: TEXT });
  const once = /cut-once \w+/.exec(asked)?.[0];
  if (once && !cutOnce.has(once)) { cutOnce.add(once); setTimeout(() => res.destroy(), 50); }
  else if (once) {
    ev('response.completed', { response: { id: 'resp_1', status: 'completed', output: [], usage: { input_tokens: 100, output_tokens: 400, total_tokens: 500 } } });
    res.end();
  }
});
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${codex.address().port}`;

let backendHits = 0;
const backend = await listen(async (req, res) => {
  await read(req); backendHits++;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ id: 'c', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } }));
});
put('backends', 'paid', { provider: 'openai', name: 'paid', apiKey: 'k', baseUrl: `http://127.0.0.1:${backend.address().port}/v1` });

// Claude: `mode` decides how the stream goes. 'hang' writes TEXT and waits; 'die' cuts the
// first request after TEXT and answers the resume; 'spent' is a 429 with the window used up.
let mode = 'hang', claudeCalls = 0;
const ev = (type, d) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`;
const fetchImpl = async (url, init) => {
  if (String(url).includes('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), { headers: { 'content-type': 'application/json' } });
  const n = ++claudeCalls;
  const reset = String(Math.floor(Date.now() / 1000) + 3600);
  const limits = (used, status) => ({ 'anthropic-ratelimit-unified-representative-claim': 'five_hour', 'anthropic-ratelimit-unified-status': status, 'anthropic-ratelimit-unified-reset': reset, 'anthropic-ratelimit-unified-5h-reset': reset, 'anthropic-ratelimit-unified-5h-utilization': used, 'anthropic-ratelimit-unified-7d-utilization': '0.05' });
  if (mode === 'spent') return new Response('{"type":"error","error":{"type":"rate_limit_error","message":"spent"}}', { status: 429, headers: { 'content-type': 'application/json', ...limits('1.02', 'rejected') } });
  const enc = new TextEncoder();
  const open = ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } }) + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  return new Response(new ReadableStream({
    start(c) {
      const text = (t) => ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: t } });
      if (mode === 'die' && n > 1) {
        c.enqueue(enc.encode(open + text(`${TEXT.slice(-60)} the end.`) + ev('content_block_stop', { index: 0 }) + ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 50_000 } }) + ev('message_stop', {})));
        c.close(); return;
      }
      init?.signal?.addEventListener('abort', () => { try { c.error(new Error('aborted')); } catch { /* closed */ } });
      if (mode === 'spaced') {
        // Valid JSON, spaced, its fields in another order, and a quote in the text.
        const line = (o) => `event: x\ndata: ${JSON.stringify(o, null, 1).replace(/\n\s*/g, ' ')}\n\n`;
        c.enqueue(enc.encode(open + line({ content_block: { text: '', type: 'text' }, type: 'content_block_start', index: 1 })
          + line({ delta: { text: `"${TEXT}"`, type: 'text_delta' }, type: 'content_block_delta', index: 0 })));
        return;
      }
      c.enqueue(enc.encode(open + text(TEXT)));
      if (mode === 'die') setTimeout(() => c.error(new Error('reset')), 30);
    },
  }), { headers: { 'content-type': 'text/event-stream', ...limits('0.10', 'allowed') } });
};

const { startProxy, deltaLength } = await import('../dist/proxy.js');
const { createKey } = await import('../dist/keys.js');
const file = { version: 1, keys: [] };
const secret = (name, opts) => { const k = createKey(file, name, opts); if (!file.keys.includes(k.record)) file.keys.push(k.record); return k.secret; };
const keys = {};
for (const name of ['claude', 'claude-chat', 'gpt-messages', 'gpt-chat', 'gpt-responses', 'resumed', 'capped', 'spaced', 'tool-messages', 'tool-chat', 'tool-responses', 'early-messages', 'early-chat', 'early-responses', 'cut-messages', 'cut-chat']) keys[name] = secret(name, { budget: { usdPerDay: 100, tokensPerDay: null } });
keys.free = secret('free', {});
writeFileSync(join(dario, 'keys.json'), JSON.stringify(file));
for (const m of ['log', 'warn', 'error']) console[m] = () => {};
const port = await freePort();
await startProxy({ host: '127.0.0.1', port, noLiveCapture: true, fetchImpl, pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false, maxTokens: 'client', poolFallbackModel: 'gpt-4o' });

const post = (path, key, body) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, 'x-dario-consumer': 'someone-else' }, body: JSON.stringify(body) });
/** Reads until the whole TEXT has arrived, then leaves. */
const readAndLeave = (path, key, body) => new Promise((resolve, reject) => {
  let left = false;
  const t = setTimeout(() => reject(new Error('the answer never came whole')), 10_000);
  const req = request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` } }, (res) => {
    let got = '';
    res.on('data', (d) => { got += d; if (got.includes(TEXT)) { left = true; clearTimeout(t); req.destroy(); resolve(res.statusCode); } });
    res.on('close', () => { clearTimeout(t); if (!left) reject(new Error('the answer was cut short')); }); res.on('error', () => {});
  });
  req.on('error', (e) => { clearTimeout(t); if (!left) reject(e); });
  req.end(JSON.stringify(body));
});
const usage = async (name) => {
  const a = await (await fetch(`http://127.0.0.1:${port}/analytics`, { headers: { 'x-api-key': ROOT } })).json();
  return { budget: a.budgets?.find?.((b) => (b.key ?? b.name) === name) ?? a.budgets?.[name], consumers: a.window?.perConsumer ?? a.perConsumer };
};
const settled = async (name, want) => { let u; for (let i = 0; i < 40; i++) { u = await usage(name); if ((u.budget?.usedTokens ?? 0) >= want) break; await sleep(50); } return u; };

header('a client that leaves before the final usage');
{
  const user = [{ role: 'user', content: 'y'.repeat(400) }];
  const cases = [
    ['claude', '/v1/messages', { model: 'claude-sonnet-5', max_tokens: 5000, stream: true, messages: user }],
    ['claude-chat', '/v1/chat/completions', { model: 'claude-sonnet-5', max_tokens: 5000, stream: true, messages: user }],
    ['gpt-messages', '/v1/messages', { model: 'gpt-target', max_tokens: 5000, stream: true, messages: user }],
    ['gpt-chat', '/v1/chat/completions', { model: 'gpt-target', stream: true, messages: user }],
    ['gpt-responses', '/v1/responses', { model: 'gpt-target', stream: true, store: false, input: 'y'.repeat(400) }],
  ];
  for (const [name, path, body] of cases) {
    const status = await readAndLeave(path, keys[name], body);
    const u = await settled(name, 1000);
    check(`${name}: the answer it read is charged`, status === 200 && u.budget?.usedTokens >= 1000 && u.budget.usedTokens < 3000 && u.budget.usedUsd > 0, { status, budget: u.budget });
    if (name.startsWith('gpt')) check(`${name}: and so is the request`, u.budget?.usedTokens >= 1100, u.budget);
  }
}

header('JSON spaced and ordered another way');
{
  mode = 'spaced';
  await readAndLeave('/v1/messages', keys.spaced, { model: 'claude-sonnet-5', max_tokens: 5000, stream: true, messages: [{ role: 'user', content: 'hi' }] });
  const u = await settled('spaced', 1000);
  check('the text is counted, and only the text', u.budget?.usedTokens === 10 + Math.ceil((TEXT.length + 2) / 4), u.budget);
  mode = 'hang';
}

header('a ChatGPT answer that is one tool call, cut before its usage');
{
  const said = (key) => [{ role: 'user', content: `only-a-tool ${key}` }];
  const cases = [
    ['tool-messages', '/v1/messages', { model: 'gpt-target', max_tokens: 5000, stream: true, messages: said('m'), tools: [{ name: 'f', input_schema: { type: 'object' } }] }],
    ['tool-chat', '/v1/chat/completions', { model: 'gpt-target', stream: true, messages: said('c'), tools: [{ type: 'function', function: { name: 'f', parameters: { type: 'object' } } }] }],
    ['tool-responses', '/v1/responses', { model: 'gpt-target', stream: true, store: false, input: 'only-a-tool r', tools: [{ type: 'function', name: 'f', parameters: { type: 'object' } }] }],
  ];
  for (const [name, path, body] of cases) {
    await (await post(path, keys[name], body)).text().catch(() => '');
    const u = await settled(name, 1000);
    check(`${name}: its arguments are charged once`, u.budget?.usedTokens > 1000 && u.budget.usedTokens < 1900, u.budget);
  }
}

header('an answer cut before its client was sent anything, served by the next seat');
{
  const cases = [
    ['cut-messages', '/v1/messages', { model: 'gpt-target', max_tokens: 5000, messages: [{ role: 'user', content: 'cut-once m' }] }],
    ['cut-chat', '/v1/chat/completions', { model: 'gpt-target', messages: [{ role: 'user', content: 'cut-once c' }] }],
  ];
  for (const [name, path, body] of cases) {
    const before = codexAnswered;
    const r = await post(path, keys[name], body);
    const text = await r.text();
    const u = await settled(name, 1500);
    check(`${name}: the next seat answers`, r.status === 200 && text.includes(TEXT) && codexAnswered === before + 2, { status: r.status, asked: codexAnswered - before });
    check(`${name}: and both attempts are charged`, u.budget?.usedTokens > 1500 && u.budget.usedTokens < 3000, u.budget);
  }
}

header('a client that leaves before any answer began');
{
  const cases = [
    ['early-messages', '/v1/messages', { model: 'gpt-target', max_tokens: 5000, stream: true, messages: [{ role: 'user', content: 'only-headers m' }] }],
    ['early-chat', '/v1/chat/completions', { model: 'gpt-target', stream: true, messages: [{ role: 'user', content: 'only-headers c' }] }],
    ['early-responses', '/v1/responses', { model: 'gpt-target', stream: true, store: false, input: 'only-headers r' }],
  ];
  for (const [name, path, body] of cases) {
    const before = codexAnswered;
    const leave = new AbortController();
    const sent = fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', signal: leave.signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${keys[name]}` }, body: JSON.stringify(body) }).catch(() => {});
    for (let i = 0; i < 100 && codexAnswered === before; i++) await sleep(20);
    await sleep(80); leave.abort(); await sent; await sleep(200);
    const u = await usage(name);
    check(`${name}: is charged nothing`, codexAnswered === before + 1 && u.budget?.usedTokens === 0, u.budget);
  }
}

header('an answer dario resumed');
{
  mode = 'die'; claudeCalls = 0;
  const text = await (await post('/v1/messages', keys.resumed, { model: 'claude-sonnet-5', max_tokens: 60_000, stream: true, messages: [{ role: 'user', content: 'go' }] })).text();
  const u = await settled('resumed', 51_000);
  check('the stream was resumed', claudeCalls === 2 && text.includes('the end.'), { claudeCalls });
  check('both parts are charged to the key', u.budget?.usedTokens >= 51_000, u.budget);
  check('and to no name the client sent', !u.consumers?.['someone-else'], u.consumers);
}

header('a backend without a price');
{
  const body = { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] };
  const refused = await post('/v1/chat/completions', keys.capped, body);
  check('refused for a key with a budget in dollars', refused.status === 403 && (await refused.json()).error.code === 'key_budget_unpriced' && backendHits === 0, { status: refused.status, backendHits });
  check('served for a key without one', (await post('/v1/chat/completions', keys.free, body)).status === 200 && backendHits === 1, backendHits);
  mode = 'spent';
  const claude = { model: 'claude-sonnet-5', messages: [{ role: 'user', content: 'hi' }] };
  const during = await post('/v1/chat/completions', keys.capped, claude);
  check('no fallback to it when the pool runs out under the request', during.status === 429 && backendHits === 1, { status: during.status, backendHits });
  const after = await post('/v1/chat/completions', keys.capped, claude);
  check('nor when the pool is already spent', after.status === 429 && backendHits === 1, { status: after.status, backendHits });
  check('a key without a budget still falls back', (await post('/v1/chat/completions', keys.free, claude)).status === 200 && backendHits === 2, backendHits);
}

header('an inline image is not charged by its length');
{
  const { sentChars } = await import('../dist/codex-backend.js');
  const body = (url) => ({ input: [{ role: 'user', content: [{ type: 'input_text', text: 'what is this?' }, { type: 'input_image', image_url: url }] }] });
  const log = (text) => ({ input: [{ role: 'user', content: [{ type: 'input_text', text }] }], instructions: text });
  check('text that starts with `data:` is counted', sentChars(log(`data: ${'y'.repeat(1_000)}`)) - sentChars(log('')) === 2 * 1_006);
  const nested = JSON.parse(`${'['.repeat(100_000)}${']'.repeat(100_000)}`);
  check('a body nested deeper than the stack is counted', sentChars({ x: nested }) === 200_006);
  // Bodies as dario holds them, with what JSON leaves out or writes as null, and not only as they were parsed.
  let seed = 7;
  const random = () => {   // mulberry32: the same bodies in every run
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const pick = (from) => from[random() % from.length];
  const some = (make) => Array.from({ length: pick([0, 1, 2, 4]) }, make);
  const value = (depth) => pick([
    () => pick([0, -1.5, 1e21, 1e-7, NaN, Infinity, true, false, null, undefined]), () => pick(['', 'a', 'caf\u00e9', '"\n\\', '\u2028', '\ud800', 'data: x']),
    ...(depth < 5 ? [() => some(() => value(depth + 1)), () => Object.fromEntries(some(() => [pick(['a', 'b', 'url', 'image_url', 'file_data', '"', '1', '']), value(depth + 1)]))] : []),
  ])();
  const bodies = Array.from({ length: 20_000 }, () => ({ body: value(0) }));
  check('there are thousands of different bodies', new Set(bodies.map((body) => JSON.stringify(body))).size > 5_000);
  const asJson = (body) => JSON.stringify(body, (key, v) => (['url', 'image_url', 'file_data'].includes(key) && typeof v === 'string' && v.startsWith('data:') ? '' : v)).length;
  const wrong = bodies.find((body) => sentChars(body) !== asJson(body));
  check('any other has the length of its JSON, less its attachments', wrong === undefined, wrong);
  const sound = (data) => ({ messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data, format: 'mp3' } }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data } }] }] });
  check('sound and pictures in base64 add nothing', sentChars(sound('A'.repeat(1_000_000))) === sentChars(sound('')));
  const csv = { tools: [{ type: 'function', function: { name: 'f', parameters: { examples: [{ format: 'csv', data: 'a,b\n'.repeat(1_000) }, { type: 'base64', data: 'A'.repeat(1_000) }], default: { data: 'b'.repeat(1_000) }, source: { type: 'base64', data: 'c'.repeat(1_000) }, input_audio: { format: 'mp3', data: 'd'.repeat(1_000) } } } }] };
  check('a tool\'s schema with the same names is counted', sentChars(csv) === JSON.stringify(csv).length);
  check('a data URL adds nothing', sentChars(body(`data:image/png;base64,${'A'.repeat(1_000_000)}`)) === sentChars(body('')));
}

header('what an answer said, from its events');
{
  const { createAnswerCounter, splitResponsesUsage } = await import('../dist/codex-backend.js');
  const said = (...events) => { const c = createAnswerCounter(); for (const e of events) c.push(e); return c.seen().chars; };
  const at = (content_index) => ({ output_index: 0, item_id: 'm', content_index });
  const two = [{ type: 'response.output_text.done', ...at(0), text: 'abc' }, { type: 'response.output_text.done', ...at(1), text: 'defgh' }];
  check('two texts of one message are both counted', said(...two) === 8, said(...two));
  const all = said({ type: 'response.output_text.delta', ...at(0), delta: 'abc' }, ...two, { type: 'response.output_item.done', output_index: 0, item: { id: 'm', type: 'message', content: [{ text: 'abc' }, { text: 'defgh' }] } });
  check('and once each', all === 8, all);
  check('a usage block with no count is no usage', splitResponsesUsage({}) === null && splitResponsesUsage({ input_tokens: 0, output_tokens: 0 })?.output === 0);
}

header('the length of a delta, read without parsing it');
{
  const line = (delta) => `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta })}`;
  check('text, tool input, nothing', deltaLength(line({ type: 'text_delta', text: 'hello' })) === 5 && deltaLength(line({ type: 'input_json_delta', partial_json: 'abc' })) === 3 && deltaLength(line({ type: 'text_delta', text: '' })) === 0);
  check('spacing, order and escapes', deltaLength('data: { "delta": { "text": "a\\n\\"text\\": \\"b", "type": "text_delta" }, "index": 0, "type": "content_block_delta" }') === 'a\n"text": "b'.length);
  check('a frame that is no delta', deltaLength('data: {"type":"ping"}') === 0 && deltaLength('data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}') === 0);
}

codex.closeAllConnections?.(); codex.close(); backend.close();
rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
print(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
