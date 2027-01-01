#!/usr/bin/env node
// Messages clients on an OpenAI-compatible backend (src/chat-outbound.ts): what the
// backend is asked, what the client gets back, and when dario refuses instead.
//
// First the translation by itself, then the real proxy in front of two loopback servers.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv } from './helpers/offline-proxy.mjs';

isolateProxyEnv();
const home = await mkdtemp(join(tmpdir(), 'dario-messages-backends-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.DARIO_LEDGER_PATH = join(home, 'ledger.json');
process.env.DARIO_KEYS_PATH = join(home, 'keys.json');
process.env.DARIO_CODEX_USAGE_POLL_MS = '0';
process.env.DARIO_IGNORE_CC_CREDENTIALS = '1';
process.env.DARIO_NO_BUN = '1';

let pass = 0;
const check = async (label, fn) => { await fn(); console.log(`  OK ${label}`); pass++; };

const { messagesToChat, ChatReplyReader, NotOnBackendError } = await import('../dist/chat-outbound.js');
const { createAnthropicMessageAssembler } = await import('../dist/anthropic-responses-translate.js');
const { saveBackend, removeBackend } = await import('../dist/openai-backend.js');
const { startProxy } = await import('../dist/proxy.js');

const LOCAL = 'http://127.0.0.1:11434/v1';
const toChat = (body, url = LOCAL) => messagesToChat({ model: 'm', messages: [{ role: 'user', content: 'hi' }], ...body }, url);
const refuses = (body, pattern) => assert.throws(() => toChat(body), (e) => e instanceof NotOnBackendError && pattern.test(e.message));
const readTool = { name: 'Read', description: 'read a file', input_schema: { type: 'object', properties: { path: { type: 'string' } } } };
const PNG = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
const PNG_PART = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } };

// ── the request ──

await check('a tool conversation keeps its ids, its order and its errors', () => {
  const { body, notSent } = toChat({
    system: [
      { type: 'text', text: 'x-anthropic-billing-header: cc_version=1; cch=abcde;' },
      { type: 'text', text: 'x-anthropic-billing-header: cc_version=1;\nYou are an agent.', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'Be brief.' },
    ],
    messages: [
      { role: 'user', content: 'look' },
      { role: 'assistant', content: [
        { type: 'thinking', thinking: 'hm', signature: 's' }, { type: 'text', text: 'Reading.' },
        { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { path: 'a' } }, { type: 'tool_use', id: 'toolu_2', name: 'Read', input: { path: 'b' } },
      ] },
      { role: 'user', content: [
        { type: 'text', text: 'also this' },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: 'no such file', is_error: true },
        { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] },
      ] },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'only this', signature: 's' }] },
      { role: 'system', content: 'mid-conversation' },
    ],
  });
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'You are an agent.\n\nBe brief.' },
    { role: 'user', content: 'look' },
    { role: 'assistant', content: 'Reading.', tool_calls: [
      { id: 'toolu_1', type: 'function', function: { name: 'Read', arguments: '{"path":"a"}' } },
      { id: 'toolu_2', type: 'function', function: { name: 'Read', arguments: '{"path":"b"}' } },
    ] },
    { role: 'tool', tool_call_id: 'toolu_2', content: 'Error: no such file' },
    { role: 'tool', tool_call_id: 'toolu_1', content: 'one\ntwo' },
    { role: 'user', content: 'also this\n\n<system-reminder>\nmid-conversation\n</system-reminder>' },
  ]);
  assert.deepEqual(notSent, []);
});

await check('images go along, and one a tool returned follows under the call it came from', () => {
  const { body } = toChat({ messages: [
    { role: 'user', content: [{ type: 'text', text: 'see' }, PNG, { type: 'image', source: { type: 'url', url: 'https://example.invalid/a.png' } }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_9', name: 'Shot', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_9', content: [PNG] }] },
  ] });
  assert.deepEqual(body.messages[0].content, [{ type: 'text', text: 'see' }, PNG_PART, { type: 'image_url', image_url: { url: 'https://example.invalid/a.png' } }]);
  assert.deepEqual(toChat({ messages: [{ role: 'user', content: 'one' }, { role: 'user', content: [PNG] }] }).body.messages,
    [{ role: 'user', content: [{ type: 'text', text: 'one' }, PNG_PART] }], 'user turns in a row are one');
  assert.deepEqual(body.messages.slice(2), [
    { role: 'tool', tool_call_id: 'toolu_9', content: '[the image is in the next user message]' },
    { role: 'user', content: [{ type: 'text', text: '[image returned by tool call toolu_9]' }, PNG_PART] },
  ]);
});

await check('tool results split over several user turns answer their calls before anything else is said', () => {
  const { body } = toChat({ messages: [
    { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'Read', input: {} }, { type: 'tool_use', id: 'b', name: 'Read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: [PNG] }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b', content: 'two' }, { type: 'text', text: 'go on' }] },
  ] });
  assert.deepEqual(body.messages.map((m) => m.tool_call_id ?? m.role), ['assistant', 'a', 'b', 'user']);
  assert.deepEqual(body.messages[3].content, [{ type: 'text', text: '[image returned by tool call a]' }, PNG_PART, { type: 'text', text: 'go on' }]);
});

await check('a long run of user turns and a long tool list take time in proportion', () => {
  const turns = Array.from({ length: 60_000 }, (_, i) => ({ role: 'user', content: i === 0 ? [PNG] : 'x' }));
  const from = performance.now();
  const { body } = toChat({ messages: turns });
  assert(performance.now() - from < 2_000, `${Math.round(performance.now() - from)} ms`);
  assert.deepEqual([body.messages.length, body.messages[0].content.length], [1, 60_000]);
  const hosted = Array.from({ length: 200_000 }, (_, i) => ({ type: 'h', name: `h${i}` }));
  assert.equal(toChat({ tools: [readTool, ...hosted] }).notSent.length, 200_000);
});

await check('tools, the choice among them and the settings go in Chat Completions\' words', () => {
  const { body } = toChat({ tools: [readTool], tool_choice: { type: 'any', disable_parallel_tool_use: true }, max_tokens: 50, stop_sequences: ['END'], temperature: 0.2, top_p: 0.9, stream: true });
  assert.deepEqual(body.tools, [{ type: 'function', function: { name: 'Read', description: 'read a file', parameters: readTool.input_schema } }]);
  assert.deepEqual([body.tool_choice, body.parallel_tool_calls, body.max_tokens, body.stop, body.temperature, body.top_p, body.stream, body.stream_options],
    ['required', false, 50, ['END'], 0.2, 0.9, true, { include_usage: true }]);
  assert.deepEqual(toChat({ tools: [readTool], tool_choice: { type: 'tool', name: 'Read' } }).body.tool_choice, { type: 'function', function: { name: 'Read' } });
  assert.equal(toChat({ tools: [readTool], tool_choice: { type: 'none' } }).body.tool_choice, 'none');
  const plain = toChat({}).body;
  assert.deepEqual(Object.keys(plain), ['model', 'messages'], 'nothing is added to a request that sets nothing');
});

await check('OpenAI\'s own host gets max_completion_tokens, every other one max_tokens', () => {
  const openai = toChat({ max_tokens: 9 }, 'https://api.openai.com/v1').body;
  assert.deepEqual([openai.max_completion_tokens, openai.max_tokens], [9, undefined]);
  const proxy = toChat({ max_tokens: 9 }, 'https://api.openai.com.example.invalid/v1').body;
  assert.deepEqual([proxy.max_completion_tokens, proxy.max_tokens], [undefined, 9]);
});

await check('an output schema is passed on, and a setting with no counterpart is named', () => {
  const schema = { type: 'object', properties: { a: { type: 'string' } } };
  const { body, notSent } = toChat({
    output_config: { effort: 'high', format: { type: 'json_schema', schema } }, thinking: { type: 'adaptive' }, top_k: 4, metadata: { user_id: 'u' },
    tools: [{ ...readTool, strict: true }, { type: 'web_search_20250305', name: 'web_search' }],
  });
  assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'response', schema } });
  assert.deepEqual(notSent.sort(), ['metadata', 'output_config.effort', 'thinking', 'tools.strict', 'tools.web_search', 'top_k']);
  assert.equal(body.tools.length, 1);
});

await check('what the backend would have to have seen refuses the request by name', () => {
  refuses({ messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'base64', data: 'x' } }] }] }, /"document" content block/);
  refuses({ messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'tool_reference', tool_name: 'x' }] }] }] }, /"tool_reference"/);
  refuses({ messages: [{ role: 'assistant', content: [{ type: 'server_tool_use', id: 's', name: 'web_search', input: {} }] }] }, /"server_tool_use"/);
  refuses({ messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'file', file_id: 'f' } }] }] }, /"file" source/);
  const search = { type: 'web_search_20250305', name: 'web_search' };
  refuses({ tools: [search] }, /"web_search" tool has no input_schema/);
  refuses({ tools: [readTool, search], tool_choice: { type: 'tool', name: 'web_search' } }, /"web_search"/);
});

// ── the reply ──

const chunk = (delta, finish_reason = null, extra = {}) => ({ id: 'c1', choices: [{ index: 0, delta, finish_reason }], ...extra });
const call = (index, id, name, args) => ({ tool_calls: [{ index, ...(id ? { id } : {}), function: { ...(name ? { name } : {}), ...(args !== undefined ? { arguments: args } : {}) } }] });
/** Runs chunks through a reader; checks the block rules every Messages stream must keep. */
const read = (chunks, { thinking = false, complete = true } = {}) => {
  const reader = new ChatReplyReader('m', thinking);
  const perChunk = chunks.map((c) => reader.push(c));
  const events = [...perChunk.flat(), ...reader.end(complete)];
  let open = null;
  let next = 0;
  for (const e of events) {
    if (e.type === 'content_block_start') { assert.equal(open, null, 'one block at a time'); assert.equal(e.index, next++); open = e.index; }
    if (e.type === 'content_block_delta') assert.equal(e.index, open, 'a delta goes to the open block');
    if (e.type === 'content_block_stop') { assert.equal(e.index, open); open = null; }
  }
  const message = createAnthropicMessageAssembler();
  message.push(events);
  return { reader, perChunk, events, message: message.message('m') };
};
const tools = (r) => r.message.content.filter((b) => b.type === 'tool_use').map((b) => [b.id, b.name, b.input]);

await check('text streams as it comes, and usage that follows the finish is counted', () => {
  const r = read([chunk({ role: 'assistant', content: 'Hel' }), chunk({ content: 'lo' }), chunk({}, 'stop'),
    { id: 'c1', choices: [], usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 60 } } }]);
  assert.deepEqual(r.perChunk[1], [{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } }]);
  assert.deepEqual(r.message.content, [{ type: 'text', text: 'Hello' }]);
  assert.equal(r.message.stop_reason, 'end_turn');
  assert.deepEqual(r.message.usage, { input_tokens: 40, output_tokens: 7, cache_read_input_tokens: 60 });
  assert.deepEqual(r.events.slice(-2).map((e) => e.type), ['message_delta', 'message_stop']);
});

await check('parallel calls come out whole and in order, however their pieces arrive', () => {
  const want = [['a', 'Read', { path: '1' }], ['b', 'Read', { path: '2' }]];
  const interleaved = read([chunk({ content: 'Two reads.' }), chunk(call(0, 'a', 'Read', '{"pa')), chunk(call(1, 'b', 'Read', '{"path"')),
    chunk(call(0, null, null, 'th":"1"}')), chunk(call(1, null, null, ':"2"}')), chunk({}, 'tool_calls')]);
  assert.deepEqual(tools(interleaved), want);
  assert.equal(interleaved.message.stop_reason, 'tool_use');
  assert(interleaved.perChunk[1].some((e) => e.delta?.partial_json === '{"pa'), 'the first call streams');
  assert.deepEqual(tools(read([chunk(call(0, 'a', 'Read', '{"path":"1"}')), chunk(call(0, 'b', 'Read', '{"path":"2"}')), chunk({}, 'stop')])), want, 'every call at index 0');
  assert.deepEqual(tools(read([chunk({ tool_calls: [{ id: 'a', function: { name: 'Read', arguments: '{"path":"1"}' } }, { id: 'b', function: { name: 'Read', arguments: '{"path":"2"}' } }] }, 'tool_calls')])), want, 'no index');
  const late = read([chunk(call(0, null, null, '{"path":')), chunk(call(0, 'a', 'Read', '"1"}')), chunk({}, 'tool_calls')]);
  assert.deepEqual(tools(late), [want[0]], 'the id and name come late');
  const textAfter = read([chunk(call(0, 'a', 'Read', '{"path":')), chunk({ content: 'note' }), chunk(call(0, null, null, '"1"}')), chunk({}, 'tool_calls')]);
  assert.deepEqual(textAfter.message.content.map((b) => b.type), ['tool_use', 'text']);
  assert.deepEqual(tools(textAfter), [want[0]]);
});

await check('a tool\'s name may come in pieces, or again with every chunk', () => {
  const pieces = read([chunk(call(0, 'c', 'read', '')), chunk(call(0, null, '_summary', '{}')), chunk({}, 'tool_calls')]);
  assert.deepEqual(tools(pieces), [['c', 'read_summary', {}]]);
  const repeated = read([chunk(call(0, 'c', 'read', '{"a"')), chunk(call(0, 'c', 'read', ':1}')), chunk({}, 'tool_calls')]);
  assert.deepEqual(tools(repeated), [['c', 'read', { a: 1 }]]);
});

await check('a call with no id gets one, and arguments may be absent or an object', () => {
  const r = read([{ id: 'c', choices: [{ message: { tool_calls: [{ function: { name: 'A' } }, { function: { name: 'B', arguments: { x: 1 } } }] }, finish_reason: 'tool_calls' }] }]);
  const [a, b] = tools(r);
  assert.match(a[0], /^toolu_[0-9a-f]{24}$/);
  assert.notEqual(a[0], b[0]);
  assert.deepEqual([a.slice(1), b.slice(1)], [['A', {}], ['B', { x: 1 }]]);
});

await check('reasoning becomes thinking for a client that asked for it, and never answer text', () => {
  const chunks = [chunk({ reasoning_content: 'let me ' }), chunk({ reasoning: 'see' }), chunk({ content: '42' }, 'stop')];
  assert.deepEqual(read(chunks, { thinking: true }).message.content, [{ type: 'thinking', thinking: 'let me see' }, { type: 'text', text: '42' }]);
  assert.deepEqual(read(chunks).message.content, [{ type: 'text', text: '42' }]);
});

await check('the finish reason says how the reply ended', () => {
  const stop = (finish, delta = { content: 'x' }) => read([chunk(delta, finish)]).message.stop_reason;
  assert.deepEqual([stop('length'), stop('content_filter'), stop('stop', call(0, 'a', 'Read', '{}'))], ['max_tokens', 'refusal', 'tool_use']);
  assert.equal(stop('length', call(0, 'a', 'Read', '{"path":"a"}')), 'max_tokens', 'a call that is whole');
  assert.equal(read([chunk({ content: 'x' })], { complete: true }).message.stop_reason, 'end_turn', '[DONE] without a finish reason');
});

await check('a reply that broke off or cannot be right is a failure, not a finished message', () => {
  const broken = (chunks, opts, pattern) => {
    const r = read(chunks, opts);
    assert.match(r.reader.failure, pattern);
    assert(!r.events.some((e) => e.type === 'message_stop' || e.type === 'message_delta'));
  };
  broken([chunk({ content: 'par' })], { complete: false }, /closed before the reply was complete/);
  broken([chunk({ content: 'par' }), { error: { message: 'overloaded' } }], {}, /overloaded/);
  broken([chunk({ content: 'par' }, 'error')], {}, /ended the reply with an error/);
  broken([chunk(call(0, 'a', 'Read', '{"path":')), chunk({}, 'tool_calls')], {}, /arguments of its "Read" call/);
  broken([chunk(call(0, 'a', null, '{}')), chunk({}, 'tool_calls')], {}, /without a name/);
  for (const cut of ['{"path":"un', '']) broken([chunk(call(0, 'a', 'Read', cut)), chunk({}, 'length')], {}, /output limit ended it inside a "Read" tool call/);
  broken([{ choices: [{ message: { tool_calls: [{ id: 'a', function: { name: 'Read', arguments: '{"path":"un' } }] }, finish_reason: 'length' }] }], {}, /output limit/);
  for (const odd of [[1], 7]) broken([{ choices: [{ message: { tool_calls: [{ id: 'a', function: { name: 'Read', arguments: odd } }] }, finish_reason: 'tool_calls' }] }], {}, /not a JSON object/);
  broken([], {}, /sent no reply/);
  broken([{ id: 'c1', choices: [] }], {}, /sent no reply/);
  broken([{ choices: [{ message: { content: null, function_call: { name: 'f', arguments: '{}' } }, finish_reason: 'function_call' }] }], {}, /old function_call form/);
});

// ── the real proxy ──

const sse = (chunks, done = true) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : '');
const reply = (stream, chunks) => (stream ? sse(chunks) : JSON.stringify({
  id: 'c1', choices: [{ index: 0, message: { role: 'assistant', content: 'Reading.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"path":"a"}' } }] }, finish_reason: 'tool_calls' }],
  usage: { prompt_tokens: 11, completion_tokens: 5 },
}));
const TOOL_TURN = [chunk({ role: 'assistant', content: 'Reading.' }), chunk(call(0, 'call_1', 'Read', '{"path"')), chunk(call(0, null, null, ':"a"}')), chunk({}, 'tool_calls'),
  { id: 'c1', choices: [], usage: { prompt_tokens: 11, completion_tokens: 5 } }];
const seen = { desk: [], other: [] };
/** How desk answers the next request, when not with TOOL_TURN. */
let answer = null;
const servers = [];
const fixture = async (label) => {
  const port = await freePort();
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen[label].push({ url: req.url, headers: req.headers, body });
      const custom = answer;
      answer = null;
      if (custom) { custom(req, res, body); return; }
      res.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json' });
      res.end(reply(body.stream, TOOL_TURN));
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  servers.push(server);
  return `http://127.0.0.1:${port}/v1`;
};
const deskUrl = await fixture('desk');
const otherUrl = await fixture('other');
const proxies = [];
const start = async (opts = {}) => {
  const port = await freePort();
  proxies.push(await startProxy({ port, host: '127.0.0.1', noClaudeAuth: true, ...opts, noLiveCapture: true }));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { await fetch(`${base}/health`); return base; } catch { await new Promise((r) => setTimeout(r, 20)); }
  }
  throw new Error('proxy failed to listen');
};
const post = async (base, path, body, headers = {}) => {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: () => JSON.parse(text), events: () => text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5))) };
};
const messages = [{ role: 'user', content: 'read a' }];
const ask = (base, model, extra = {}) => post(base, '/v1/messages', { model, max_tokens: 64, messages, tools: [readTool], ...extra });
const counts = () => [seen.desk.length, seen.other.length];

try {
  await saveBackend({ provider: 'openai', name: 'desk', apiKey: 'desk-key', baseUrl: deskUrl });
  await saveBackend({ provider: 'openai', name: 'openai', apiKey: 'other-key', baseUrl: otherUrl });
  const base = await start();

  await check('a Messages client reaches the backend it names, streamed and not', async () => {
    const buffered = await ask(base, 'desk:qwen:latest', { thinking: { type: 'adaptive' } });
    assert.equal(buffered.status, 200, buffered.text);
    const message = buffered.json();
    assert.deepEqual([message.type, message.role, message.model, message.stop_reason], ['message', 'assistant', 'qwen:latest', 'tool_use']);
    assert.deepEqual(message.content, [{ type: 'text', text: 'Reading.' }, { type: 'tool_use', id: 'call_1', name: 'Read', input: { path: 'a' } }]);
    assert.deepEqual([message.usage.input_tokens, message.usage.output_tokens], [11, 5]);
    assert.equal(buffered.headers.get('x-dario-fields-not-sent'), 'thinking');
    const sent = seen.desk.at(-1);
    assert.deepEqual([sent.url, sent.headers.authorization, sent.body.model, sent.body.stream], ['/v1/chat/completions', 'Bearer desk-key', 'qwen:latest', undefined]);
    assert.equal(sent.headers['anthropic-version'], undefined);
    const odd = await ask(base, 'desk:qwen', { 'caf\u00e9\r\nx: y': 1 });
    assert.deepEqual([odd.status, odd.headers.get('x-dario-fields-not-sent')], [200, 'caf???x:?y'], 'a field name cannot break the header');
    seen.desk.pop();

    const streamed = await ask(base, 'openai:vendor/model', { stream: true });
    assert.match(streamed.headers.get('content-type'), /text\/event-stream/);
    assert.deepEqual(streamed.events().map((e) => e.type), ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop',
      'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
    assert.equal(seen.other.at(-1).headers.authorization, 'Bearer other-key');
    assert.deepEqual(counts(), [1, 1]);
  });

  await check('a Responses client that names a backend is refused, by the field when it is one', async () => {
    const before = counts();
    const plain = await post(base, '/v1/responses', { model: 'desk:claude-sonnet-5', input: 'hi' });
    assert.deepEqual([plain.status, plain.headers.get('x-dario-upstream-rejection'), plain.json().error.param], [400, 'model_unroutable', 'model']);
    const stateful = await post(base, '/v1/responses', { model: 'desk:qwen', input: 'more', previous_response_id: 'resp_1' });
    assert.deepEqual([stateful.status, stateful.json().error.param], [400, 'previous_response_id']);
    assert.match(stateful.json().error.message, /cannot be served from an API-key backend/);
    assert.deepEqual(counts(), before);
  });

  await check('without a backend\'s own name a Messages client reaches none, a lone saved backend included', async () => {
    const before = counts();
    for (const model of ['gpt-4o', 'local:qwen', 'groq:llama', 'qwen']) {
      const r = await ask(base, model);
      assert.deepEqual([r.status, r.json().type], [400, 'error'], model);
    }
    await removeBackend('openai');
    const one = await start();
    for (const model of ['gpt-4o', 'openai:gpt-4o', 'local:qwen']) assert.equal((await ask(one, model)).status, 400, model);
    assert.deepEqual(counts(), before);
    assert.equal((await ask(one, 'desk:qwen')).status, 200);
  });

  await check('--model=<backend>:<model> moves a whole Messages client there, model names and all', async () => {
    const moved = await start({ model: 'desk:qwen' });
    const r = await ask(moved, 'claude-opus-5-6');
    assert.equal(r.status, 200, r.text);
    assert.equal(seen.desk.at(-1).body.model, 'qwen');
  });

  await check('count_tokens and what the backend cannot see are refused before anything is sent', async () => {
    const before = counts();
    const count = await post(base, '/v1/messages/count_tokens', { model: 'desk:qwen', messages });
    assert.equal(count.status, 404);
    assert.match(count.json().error.message, /API-key backend/);
    const pdf = await ask(base, 'desk:qwen', { messages: [{ role: 'user', content: [{ type: 'document', source: {} }] }] });
    assert.deepEqual([pdf.status, pdf.json().error.type], [400, 'invalid_request_error']);
    assert.deepEqual(counts(), before);
  });

  await check('the backend\'s errors arrive as Messages errors with their status', async () => {
    answer = (_q, s) => { s.writeHead(429, { 'content-type': 'application/json', 'retry-after': '7' }); s.end('{"error":{"message":"slow down"}}'); };
    const limited = await ask(base, 'desk:qwen', { stream: true });
    assert.deepEqual([limited.status, limited.headers.get('retry-after'), limited.json()], [429, '7', { type: 'error', error: { type: 'rate_limit_error', message: 'desk: slow down' } }]);
    answer = (_q, s) => { s.writeHead(200, { 'content-type': 'text/event-stream' }); s.end(sse([chunk({ content: 'par' })], false)); };
    const cut = (await ask(base, 'desk:qwen', { stream: true })).events();
    assert.equal(cut.at(-1).type, 'error');
    assert(!cut.some((e) => e.type === 'message_stop'));
    answer = (_q, s) => { s.writeHead(200, { 'content-type': 'application/json' }); s.end(JSON.stringify({ choices: [{ message: { tool_calls: [{ id: 'a', function: { name: 'Read', arguments: '{"pa' } }] }, finish_reason: 'length' }] })); };
    const tooSmall = await ask(base, 'desk:qwen');
    assert.deepEqual([tooSmall.status, tooSmall.json().error.type], [400, 'invalid_request_error'], 'a limit that ends inside a call is the request\'s own');
    answer = (_q, s) => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('<html>'); };
    assert.equal((await ask(base, 'desk:qwen')).status, 502);
    answer = (_q, s) => { s.writeHead(200, { 'content-type': 'application/json' }); s.end(reply(false)); };
    const unstreamed = (await ask(base, 'desk:qwen', { stream: true })).events();
    assert.equal(unstreamed.at(-1).type, 'message_stop', 'a server that does not stream still answers a streaming client');
  });

  await check('a stream is read as events, whatever its line breaks, and an unreadable one is a failure', async () => {
    const stream = (text) => { answer = (_q, s) => { s.writeHead(200, { 'content-type': 'text/event-stream' }); s.end(text); }; return ask(base, 'desk:qwen', { stream: true }); };
    const split = await stream(': keep-alive\r\n\r\ndata: {"choices":[\r\ndata: {"delta":{"content":"Not "}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"approved"},"finish_reason":"stop"}]}\r\n\r\ndata: [DONE]');
    assert.equal(split.events().filter((e) => e.type === 'content_block_delta').map((e) => e.delta.text).join(''), 'Not approved');
    assert.equal(split.events().at(-1).type, 'message_stop');
    const garbled = (await stream(`${sse([chunk({ content: 'a' })], false)}data: {"choices"\n\ndata: [DONE]\n\n`)).events();
    assert.equal(garbled.at(-1).type, 'error');
  });

  await check('a redirect does not take the conversation to another address', async () => {
    const before = counts();
    answer = (_q, s) => { s.writeHead(307, { location: `${otherUrl}/chat/completions` }); s.end(); };
    assert.equal((await ask(base, 'desk:qwen')).status, 502);
    assert.deepEqual(counts(), [before[0] + 1, before[1]]);
  });

  await check('a model that takes tools only with reasoning off is asked again that way, and from then on', async () => {
    const refusal = (_q, s) => { s.writeHead(400, { 'content-type': 'application/json' }); s.end('{"error":{"message":"tools conflict with reasoning","param":"reasoning_effort"}}'); };
    answer = refusal;
    const before = seen.desk.length;
    assert.equal((await ask(base, 'desk:reasoner')).status, 200);
    assert.equal((await ask(base, 'desk:reasoner')).status, 200);
    assert.deepEqual(seen.desk.slice(before).map((r) => r.body.reasoning_effort), [undefined, 'none', 'none']);
    // Two first requests at once: both are refused, and both are asked again.
    const held = [];
    const both = (_q, s) => { held.push(s); if (held.length < 2) { answer = both; return; } for (const h of held) refusal(null, h); };
    answer = both;
    assert.deepEqual((await Promise.all([ask(base, 'desk:reasoner-2'), ask(base, 'desk:reasoner-2')])).map((r) => r.status), [200, 200]);
    answer = refusal;
    const noTools = await ask(base, 'desk:reasoner', { tools: undefined });
    assert.deepEqual([noTools.status, seen.desk.at(-1).body.reasoning_effort], [400, undefined], 'without tools it is the client\'s error');
  });

  await check('a client that leaves stops the generation', async () => {
    const closed = new Promise((resolve) => {
      answer = (q, s) => { s.writeHead(200, { 'content-type': 'text/event-stream' }); s.write(sse([chunk({ content: 'x' })], false)); s.on('close', resolve); };
    });
    const leave = new AbortController();
    const res = await fetch(`${base}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: leave.signal, body: JSON.stringify({ model: 'desk:qwen', messages, stream: true }) });
    await res.body.getReader().read();
    leave.abort();
    await closed;
  });

  console.log(`\n${pass} checks passed`);
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  for (const p of proxies) p?.close?.();
  for (const s of servers) { s.closeAllConnections(); s.close(); }
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
process.exit(process.exitCode ?? 0);
