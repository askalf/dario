#!/usr/bin/env node
// Responses clients (Codex CLI, the Agents SDK) on an API-key backend: what a server that speaks Chat
// Completions is asked and what the client gets back (src/responses-chat.ts), OpenAI's own host taking
// the request as it is, and the names of grouped tools on the way there and back.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv, refuseOutboundFetch } from './helpers/offline-proxy.mjs';

isolateProxyEnv();
const home = await mkdtemp(join(tmpdir(), 'dario-responses-backends-'));
Object.assign(process.env, {
  HOME: home, USERPROFILE: home, DARIO_LEDGER_PATH: join(home, 'ledger.json'), DARIO_KEYS_PATH: join(home, 'keys.json'),
  DARIO_CODEX_USAGE_POLL_MS: '0', DARIO_IGNORE_CC_CREDENTIALS: '1', DARIO_NO_BUN: '1',
});
refuseOutboundFetch();

let pass = 0;
const check = async (label, fn) => { await fn(); console.log(`  OK ${label}`); pass++; };

const { responsesToChat, heldElsewhere, keepImageTools } = await import('../dist/responses-chat.js');
const { ToolNames, ResponsesOut, responsesRequestToAnthropic } = await import('../dist/responses-inbound.js');
const { NotOnBackendError } = await import('../dist/chat-outbound.js');
const { saveBackend } = await import('../dist/openai-backend.js');
const { createKey } = await import('../dist/keys.js');
const { startProxy } = await import('../dist/proxy.js');
const { addToLedger, emptyLedger } = await import('../dist/ledger.js');

const LOCAL = { name: 'desk', baseUrl: 'http://127.0.0.1:1/v1' };
const toChat = (request, backend = LOCAL) => {
  const whole = { model: 'm', input: 'hi', ...request };
  return responsesToChat(whole, backend.baseUrl, new ToolNames(whole));
};
const text = (role, t) => ({ type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text: t }] });
const call = (id, name, args = '{}', more = {}) => ({ type: 'function_call', call_id: id, name, arguments: args, ...more });
const output = (id, out) => ({ type: 'function_call_output', call_id: id, output: out });
const fn = (name, more = {}) => ({ type: 'function', name, description: `does ${name}`, strict: false, parameters: { type: 'object', properties: {} }, ...more });
// The tools Codex CLI 0.180.0 sends for a model it does not know: functions, groups of functions, and a hosted one.
const CODEX_TOOLS = [
  fn('exec_command'), { type: 'namespace', name: 'goals', description: 'Tools in the goals namespace.', tools: [fn('create_goal'), fn('get_goal')] },
  { type: 'namespace', name: 'multi_agent_v1', tools: [fn('spawn_agent')] }, { type: 'web_search', external_web_access: false },
];

// ── the request ──

await check('a Codex conversation becomes one chat: its parallel calls in one message, every answer right after', () => {
  const { body } = toChat({
    input: [
      text('developer', 'You are an agent.'), text('developer', 'Skills: none.'), text('user', 'environment'), text('user', 'fix it'),
      { type: 'reasoning', summary: [], encrypted_content: 'sealed' }, text('assistant', 'Looking.'), call('a', 'exec_command', '{"cmd":"ls"}'), call('b', 'get_goal', '{}', { namespace: 'goals' }),
      output('a', 'file.txt'), output('b', [{ type: 'input_text', text: 'no' }, { type: 'input_text', text: 'goal' }]),
      text('developer', 'Be brief.'), text('user', 'go on'),
    ],
    tools: CODEX_TOOLS,
  });
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'You are an agent.\n\nSkills: none.' },
    { role: 'user', content: 'environment\n\nfix it' },
    { role: 'assistant', content: 'Looking.', tool_calls: [
      { id: 'a', type: 'function', function: { name: 'exec_command', arguments: '{"cmd":"ls"}' } }, { id: 'b', type: 'function', function: { name: 'get_goal', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'a', content: 'file.txt' },
    { role: 'tool', tool_call_id: 'b', content: 'no\ngoal' },
    { role: 'user', content: '<system-reminder>\nBe brief.\n</system-reminder>\n\ngo on' },
  ]);
  const two = toChat({ input: [text('user', 'x'), call('a', 'f'), output('a', '1'), call('b', 'f', 'not json'), output('b', '2'), text('assistant', 'done'), text('assistant', 'really')] }).body.messages;
  assert.deepEqual(two.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);
  assert.equal(two[3].tool_calls[0].function.arguments, 'not json', 'the arguments go as the model wrote them');
  assert.equal(two[5].content, 'done\n\nreally');
  const args = (value) => toChat({ input: [text('user', 'x'), call('a', 'f', value)] }).body.messages[1].tool_calls[0].function.arguments;
  assert.deepEqual([args(''), args(null), args({ a: 1 })], ['{}', '{}', '{"a":1}']);
  assert.deepEqual(toChat({ instructions: 'Be kind.' }).body, { model: 'm', messages: [{ role: 'system', content: 'Be kind.' }, { role: 'user', content: 'hi' }] }, 'and nothing is added to a plain request');
});

await check('images go along, a tool\'s own after its answer', () => {
  const image = { type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'high' };
  const part = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA', detail: 'high' } };
  const { messages } = toChat({ input: [{ role: 'user', content: [{ type: 'input_text', text: 'see' }, image] }, call('a', 'view_image'), output('a', [image]), text('user', 'well?')] }).body;
  assert.deepEqual(messages[0].content, [{ type: 'text', text: 'see' }, part]);
  assert.deepEqual(messages[2], { role: 'tool', tool_call_id: 'a', content: '[the image is in the next user message]' });
  assert.deepEqual(messages[3].content, [{ type: 'text', text: '[image returned by tool call a]' }, part, { type: 'text', text: 'well?' }]);
});

await check('the settings go in Chat Completions\' words, and what has none is named', () => {
  const format = { type: 'json_schema', name: 'out', strict: true, schema: { type: 'object' } };
  const { body, notSent } = toChat({
    tools: CODEX_TOOLS, tool_choice: { type: 'function', name: 'get_goal', namespace: 'goals' }, parallel_tool_calls: false, max_output_tokens: 50, temperature: 0.2, top_p: 0.9, stream: true,
    reasoning: { effort: 'high', summary: 'auto', context: 'all' }, text: { format, verbosity: 'low' }, store: false, include: ['x'], prompt_cache_key: 'k', client_metadata: {}, metadata: null,
  });
  assert.deepEqual(body.tools.map((t) => t.function.name), ['exec_command', 'create_goal', 'get_goal', 'spawn_agent']);
  assert.deepEqual(body.tools[0], { type: 'function', function: { name: 'exec_command', description: 'does exec_command', parameters: { type: 'object', properties: {} } } });
  assert.deepEqual([body.tool_choice, body.parallel_tool_calls, body.max_tokens, body.temperature, body.top_p, body.stream, body.reasoning_effort],
    [{ type: 'function', function: { name: 'get_goal' } }, false, 50, 0.2, 0.9, true, 'high']);
  assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'out', strict: true, schema: { type: 'object' } } });
  assert.deepEqual(notSent.sort(), ['client_metadata', 'include', 'prompt_cache_key', 'reasoning.context', 'store', 'text.verbosity', 'tools.namespace.description', 'tools.web_search']);
  assert.equal(toChat({ tools: [fn('f', { strict: true })], tool_choice: 'required' }).body.tools[0].function.strict, true);
  assert.equal(toChat({ tools: [fn('f')], tool_choice: 'required' }).body.tool_choice, 'required');
  assert.equal(toChat({ tools: [fn('f')], tool_choice: 'auto' }).body.tool_choice, undefined);
  assert.equal(toChat({ tool_choice: 'auto', parallel_tool_calls: false }).body.parallel_tool_calls, undefined, 'without tools there is no choice');
});

await check('what the backend would have to have seen is refused by name', () => {
  const refuses = (request, pattern) => assert.throws(() => toChat(request), (e) => e instanceof NotOnBackendError && pattern.test(e.message), JSON.stringify(request));
  refuses({ input: [{ role: 'user', content: [{ type: 'input_file', file_id: 'f' }] }] }, /"input_file" content part/);
  refuses({ input: [{ role: 'user', content: [{ type: 'input_image', file_id: 'f' }] }] }, /not given by URL/);
  refuses({ input: [{ role: 'user', content: [null] }] }, /content part/);
  refuses({ input: [{ role: 'user', content: 5 }] }, /neither text nor a list/);
  refuses({ input: [text('user', 'x'), { type: 'custom_tool_call', call_id: 'a', name: 'apply_patch', input: '*** Begin' }] }, /"custom_tool_call" input item/);
  refuses({ input: [text('user', 'x'), { type: 'item_reference', id: 'i' }] }, /`item_reference`/);
  refuses({ text: { format: { type: 'grammar' } } }, /"grammar"/);
  refuses({ input: ['loose'] }, /not an object/);
  for (const input of [[], [{ type: 'reasoning', summary: [] }], [{ type: 'additional_tools', tools: [fn('f')] }]]) refuses({ input }, /nothing to answer/);
  assert.deepEqual(toChat({ instructions: 'x', input: [] }).body.messages, [{ role: 'system', content: 'x' }], 'instructions alone are for the backend to judge');
  refuses({ input: [{ role: 'critic', content: 'x' }] }, /role "critic"/);
  refuses({ input: [{ role: 'user', content: [{ type: 'input_text', text: 5 }] }] }, /"input_text" content part/);
  refuses({ instructions: ['x'] }, /instructions/);
  refuses({ tools: [{ type: 'web_search' }] }, /only tools.*web_search/);
  refuses({ tools: [fn('f'), { type: 'custom', name: 'apply_patch' }], tool_choice: { type: 'custom', name: 'apply_patch' } }, /tool_choice of the type "custom"/);
  for (const [field, value] of [['previous_response_id', 'r'], ['conversation', 'c'], ['prompt', { id: 'p' }], ['background', true]]) {
    assert.equal(heldElsewhere({ [field]: value }), field);
    refuses({ [field]: value }, new RegExp(field));
  }
  assert.equal(heldElsewhere({ previous_response_id: null, background: false, input: [{ role: 'user', content: 'x' }, { type: 'reasoning', id: 'r', encrypted_content: 'x' }, { type: 'message', id: 'm', role: 'assistant', content: [] }] }), null);
  for (const item of [{ type: 'item_reference', id: 'msg_1' }, { id: 'msg_1' }]) assert.equal(heldElsewhere({ input: [{ role: 'user', content: 'x' }, item] }), 'item_reference', 'an item somebody left there');
});

// ── names ──

await check('a grouped tool never takes the name another tool has', () => {
  const names = new ToolNames({ tools: [fn('web__search'), fn('search'), { type: 'namespace', name: 'web', tools: [fn('search')] }, fn('web__search_2')] });
  const wire = names.functions.map((f) => f.wire);
  assert.equal(new Set(wire).size, 4, wire.join());
  assert.deepEqual([names.clientOf('web__search'), names.clientOf(wire[2])], [{ name: 'web__search' }, { name: 'search', namespace: 'web' }]);
});

await check('a grouped tool goes up under its own name, or with its group where two share one, and comes back in its group', () => {
  const request = { model: 'm', input: [text('user', 'x'), call('a', 'search', '{}', { namespace: 'web' })], tools: [fn('search'), { type: 'namespace', name: 'web', tools: [fn('search'), fn('open')] }, { type: 'namespace', name: 'docs', tools: [fn('search')] }] };
  const names = new ToolNames(request);
  const wire = ['search', 'web__search', 'open', 'docs__search'];
  assert.deepEqual(names.functions.map((f) => f.wire), wire);
  assert.equal(responsesToChat(request, LOCAL.baseUrl, names).body.messages[1].tool_calls[0].function.name, 'web__search');
  const claude = responsesRequestToAnthropic({ ...request, tool_choice: { type: 'function', name: 'search', namespace: 'docs' } });
  assert.deepEqual(claude.body.tools.map((t) => t.name), wire, 'the Claude route too');
  assert.equal(claude.body.messages[1].content[0].name, 'web__search');
  assert.deepEqual(claude.body.tool_choice, { type: 'tool', name: 'docs__search' });
  const calls = [['web__search', { name: 'search', namespace: 'web' }], ['open', { name: 'open', namespace: 'web' }], ['search', { name: 'search' }], ['invented', { name: 'invented' }]];
  const named = (item) => ({ name: item.name, ...('namespace' in item ? { namespace: item.namespace } : {}) });
  for (const [from, want] of calls) {
    const whole = new ResponsesOut(''); whole.names = claude.names;
    whole.write(JSON.stringify({ type: 'message', id: 'msg_1', content: [{ type: 'tool_use', id: 't', name: from, input: {} }] }));
    assert.deepEqual(named(JSON.parse(whole.end()).output[0]), want);
    const stream = new ResponsesOut(''); stream.names = claude.names;
    const ev = (d) => `event: ${d.type}\ndata: ${JSON.stringify(d)}\n\n`;
    const out = stream.write(ev({ type: 'message_start', message: { id: 'msg_1' } }) + ev({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: from } }) + ev({ type: 'content_block_stop', index: 0 }));
    const items = out.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).filter((d) => d.item);
    assert.deepEqual(items.map((d) => named(d.item)), [want, want], 'as it opens and as it closes');
  }
  const extra = new ToolNames({ tools: [fn('a')], input: [{ type: 'additional_tools', tools: [fn('b')] }] });
  assert.deepEqual(extra.functions.map((f) => f.wire), ['a', 'b'], 'tools listed in the input count');
});

await check('a group\'s name is not copied for each of its tools', () => {
  const tools = (n, name) => Array.from({ length: n }, (_, i) => fn(name(i)));
  const long = 'x'.repeat(400_000);
  const before = process.memoryUsage().heapUsed;
  const names = new ToolNames({ tools: [{ type: 'namespace', name: long, tools: [...tools(5000, (i) => `t${i}`), fn('same')] }, { type: 'namespace', name: `${long}y`, tools: [fn('same')] }] });
  assert(process.memoryUsage().heapUsed - before < 100e6, 'together that would be 2 GB');
  assert.deepEqual(['t4999', 'same'].map((name) => names.wireOf(name, long)), ['t4999', `${'x'.repeat(50)}__same`]);
  assert.deepEqual([names.wireOf('same', `${long}y`), names.clientOf(`${'x'.repeat(50)}__same_2`).namespace.length], [`${'x'.repeat(50)}__same_2`, 400_001], 'and two that begin alike stay two');
  assert.equal(names.wireOf('same', null), 'same');
});

await check('a name made for a grouped tool is one every server takes, and leads back to the tool', () => {
  const groups = ['g'.repeat(30), 'h'.repeat(30), `${'g'.repeat(30)}2`, 'mcp.server/one', 'mcp server one', '\u{1F600}'.repeat(20), 'a'];
  for (const name of ['n'.repeat(40), 'n'.repeat(53), 'n'.repeat(54), 'n'.repeat(64), 'n']) {
    // The client's own tools may have a name like the ones made here.
    const own = [`a__${name}`.slice(0, 64), `${name.slice(0, 56)}_2`.slice(0, 64)];
    const names = new ToolNames({ tools: [...groups.map((g) => ({ type: 'namespace', name: g, tools: [fn(name)] })), fn(name), ...own.map((o) => fn(o))] });
    const wires = names.functions.map((f) => f.wire);
    assert.equal(new Set(wires).size, wires.length, wires.join());
    for (const wire of wires) assert.match(wire, /^[\w-]{1,64}$/);
    for (const g of groups) assert.deepEqual(names.clientOf(names.wireOf(name, g)), { name, namespace: g });
    assert.deepEqual([names.wireOf(name), names.clientOf(name), ...own.map((o) => names.wireOf(o))], [name, { name }, ...own], 'a name of the client is not changed');
  }
  const many = new ToolNames({ tools: Array.from({ length: 1200 }, (_, i) => ({ type: 'namespace', name: `${'g'.repeat(60)}${i}`, tools: [fn('n'.repeat(40))] })) });
  assert.deepEqual([new Set(many.functions.map((f) => f.wire)).size, Math.max(...many.functions.map((f) => f.wire.length)) <= 64], [1200, true]);
});

await check('a long conversation over many tools is read in one pass', () => {
  const tools = Array.from({ length: 30_000 }, (_, i) => fn(`f${i}`));
  const input = [text('user', 'x'), ...Array.from({ length: 30_000 }, (_, i) => call(`c${i}`, `f${i}`))];
  const began = process.cpuUsage();
  assert.equal(toChat({ input, tools }).body.messages[1].tool_calls.length, 30_000);
  const same = { type: 'namespace', name: 'a', tools: Array.from({ length: 100_000 }, () => fn('b')) };
  assert.equal(new Set(new ToolNames({ tools: [same] }).functions.map((f) => f.wire)).size, 100_000, 'one tool listed any number of times');
  const alike = Array.from({ length: 30_000 }, (_, i) => ({ type: 'namespace', name: `${'g'.repeat(64)}${i}`, tools: [fn('b')] }));
  assert.equal(new Set(new ToolNames({ tools: alike }).functions.map((f) => f.wire)).size, 30_000, 'and groups that begin alike');
  const seconds = process.cpuUsage(began).user / 1e6;
  assert(seconds < 15, `${seconds} s of work`);
});

// ── the real proxy ──

const seen = [];
let answer;
const sse = (res, chunks) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
};
await check('a tool goes up as its name, its text and its schema, and one with a type that is no text has no name', () => {
  const hidden = { type: 'function', name: 'f', googleSearch: {} };
  for (const tools of [[hidden], [{ type: 'namespace', name: 'n', tools: [hidden] }]]) assert.deepEqual(toChat({ tools }).body.tools, [{ type: 'function', function: { name: 'f' } }]);
  const odd = JSON.parse('{"type":{"toString":1,"valueOf":1}}');
  assert.deepEqual(new ToolNames({ tools: [odd, { type: 'custom', name: odd }] }).others, ['?', '?']);
});

await check('an image tool of a model the key may not use is left out, wherever the request brings it', () => {
  const draw = (model) => ({ type: 'image_generation', ...(model ? { model } : {}) });
  const admits = (model) => model === 'ok';
  const brings = (...tools) => ({
    input: [
      { role: 'user', content: 'x' }, { type: 'additional_tools', tools }, { type: 'tool_search_output', call_id: 'a', tools }, { type: 'mcp_list_tools', server_label: 's', tools: [{ name: 'x', input_schema: {} }] },
      { type: 'configuration_update', tools: { add: tools.map((definition) => ({ definition })), remove: [{ type: 'function', name: 'f' }] } }, { type: 'configuration_update', tools: { replace: tools.map((reference) => ({ reference })) } },
    ],
  });
  const group = (...tools) => ({ type: 'namespace', name: 'g', tools });
  for (const no of [draw(), draw('no'), { type: 'image_generation', model: '' }, { type: 'image_generation', model: ['ok'] }, { type: 'image_generation', model: null }, { type: 'image_generation', tools: [] }]) {
    assert.deepEqual(keepImageTools({ tools: [group(no, fn('f')), group(group(no))] }, admits).sent, { tools: [group(fn('f')), group(group())] });
    assert.deepEqual(keepImageTools(brings(no, fn('f'), draw('ok')), admits), { sent: brings(fn('f'), draw('ok')), left: ['tools.image_generation'] });
    assert.deepEqual(keepImageTools({ tools: [no, fn('f')], tool_choice: { type: 'image_generation' }, parallel_tool_calls: true }, admits).sent, { tools: [fn('f')], parallel_tool_calls: true }, 'nor is it chosen');
    for (const mode of ['auto', 'required']) {
      const only = keepImageTools({ tools: [no, fn('f')], tool_choice: { type: 'allowed_tools', mode, tools: [{ type: 'image_generation' }] } }, admits);
      assert.deepEqual(only, { sent: { tools: [fn('f')] }, left: ['tools.image_generation', 'tool_choice'] }, 'nor the only one that may be');
    }
    assert.deepEqual(keepImageTools({ tools: [no], tool_choice: 'auto', parallel_tool_calls: true, store: false }, admits).sent, { store: false }, 'and no empty list is sent');
    const more = { input: [{ type: 'additional_tools', tools: [fn('f')] }], parallel_tool_calls: false };
    const forced = { type: 'function', name: 'f' }, either = (...tools) => ({ type: 'allowed_tools', mode: 'required', tools });
    assert.deepEqual(keepImageTools({ ...more, tools: [no], tool_choice: forced }, admits).sent, { ...more, tool_choice: forced }, 'a choice of a tool the input brings stays');
    assert.deepEqual(keepImageTools({ ...more, tools: [no], tool_choice: either(forced, { type: 'image_generation' }) }, admits).sent, { ...more, tool_choice: either(forced) });
    const both = { tools: [fn('f'), draw('ok')], tool_choice: either(forced, { type: 'image_generation' }) };
    assert.deepEqual(keepImageTools({ ...both, tools: [no, ...both.tools] }, admits).sent, both, 'another image tool is still there to choose');
  }
  const whole = { ...brings(draw('ok'), { type: 'web_search' }, null), tools: [], tool_choice: 'auto' };
  assert.deepEqual(keepImageTools(whole, admits), { sent: whole, left: [] });
});

await check('a stream that has nothing to show yet still says it is there', () => {
  const out = new ResponsesOut('m');
  const ping = 'event: ping\ndata: {"type":"ping"}\n\n';
  assert.equal(out.write(ping), '');
  out.write('event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"m","usage":{}}}\n\n');
  const [alive] = [...out.write(ping).matchAll(/data: (.*)/g)].map((m) => JSON.parse(m[1]));
  assert.deepEqual([alive.type, alive.sequence_number, alive.response.status], ['response.in_progress', 2, 'in_progress']);
  out.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
  assert.equal(out.write(ping), '', 'and nothing after its end');
});

const delta = (d, finish_reason = null) => ({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: d, finish_reason }] });
const USAGE = { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 400 }, completion_tokens_details: { reasoning_tokens: 20 } } };
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  seen.push({ url: req.url, body: JSON.parse(raw) });
  answer(JSON.parse(raw), res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
await saveBackend({ provider: 'openai', name: 'desk', apiKey: 'desk-key', baseUrl });
await saveBackend({ provider: 'openai', name: 'openai', apiKey: 'paid-key', baseUrl: 'https://api.openai.com/v1' });

// OpenAI's own host, which speaks the API itself.
const openai = [];
let openaiAnswer;
const inner = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('https://api.openai.com/')) return inner(url, init);
  openai.push({ url: String(url), auth: init.headers.Authorization, body: JSON.parse(Buffer.from(init.body).toString()) });
  return openaiAnswer(init);
};

const file = { version: 1, keys: [] };
const keys = {};
for (const [name, opts] of Object.entries({
  plain: {}, listed: { models: ['openai:gpt-5.5', 'openai:gpt-image-listed', 'desk:m'] }, wild: { models: ['openai:gpt-5.5', 'openai:i*'] }, whole: { models: ['openai:*'] },
  dollars: { budget: { usdPerDay: 100 } }, tokens: { budget: { tokensPerDay: 9e6 } }, spent: { budget: { tokensPerDay: 10 } },
})) {
  const made = createKey(file, name, opts);
  if (!file.keys.includes(made.record)) file.keys.push(made.record);
  keys[name] = made.secret;
}
await writeFile(process.env.DARIO_KEYS_PATH, JSON.stringify(file));
const ledger = emptyLedger();
assert(addToLedger(ledger, { timestamp: Date.now(), account: 'a', consumer: 'spent', model: 'claude-opus-5-6', inputTokens: 50, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0, thinkingTokens: 0, claim: 'five_hour', status: 200, latencyMs: 1, isStream: false }));
await writeFile(process.env.DARIO_LEDGER_PATH, JSON.stringify(ledger));
const ROOT = 'root-secret-for-the-responses-test';
process.env.DARIO_API_KEY = ROOT;
const port = await freePort();
const say = console.log;
console.log = console.warn = () => {};
const proxy = await startProxy({ port, host: '127.0.0.1', noClaudeAuth: true, keys: true, noLiveCapture: true });
console.log = say;
const base = `http://127.0.0.1:${port}`;
const post = async (key, body, headers = {}) => {
  const res = await fetch(`${base}/v1/responses`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', authorization: `Bearer ${keys[key]}` }, body: JSON.stringify({ input: 'hi', ...body }) });
  return { status: res.status, headers: res.headers, text: await res.text().catch(() => '') };
};
const events = (t) => t.split('\n\n').filter((f) => f.includes('data: {')).map((f) => JSON.parse(f.slice(f.indexOf('data: ') + 6)));
try {
  await check('Codex\'s request reaches a chat server, and the reply is a Responses stream with the calls in their groups', async () => {
    answer = (_, res) => {
      sse(res, [
        delta({ role: 'assistant', reasoning_content: 'hm' }), delta({ content: 'Look' }), delta({ content: 'ing.' }),
        delta({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'get_goal', arguments: '{}' } }] }),
        delta({ tool_calls: [{ index: 1, id: 'call_b', function: { name: 'exec_command', arguments: '{"cmd":' } }] }), delta({ tool_calls: [{ index: 1, function: { arguments: '"ls"}' } }] }),
        delta({}, 'tool_calls'), USAGE,
      ]);
      res.end('data: [DONE]\n\n');
    };
    const r = await post('plain', { model: 'desk:qwen:8b', stream: true, tools: CODEX_TOOLS, tool_choice: 'auto', parallel_tool_calls: true, reasoning: { summary: 'auto', effort: 'high' }, store: false, include: ['reasoning.encrypted_content'] });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([seen[0].url, seen[0].body.model, seen[0].body.reasoning_effort, seen[0].body.stream_options], ['/v1/chat/completions', 'qwen:8b', 'high', { include_usage: true }]);
    assert.equal(r.headers.get('x-dario-fields-not-sent'), 'store, include, tools.web_search, tools.namespace.description');
    const got = events(r.text);
    assert.deepEqual(got.map((e) => e.sequence_number), got.map((_, i) => i));
    const done = got.at(-1);
    assert.equal(done.type, 'response.completed');
    assert.deepEqual(done.response.output.map((o) => [o.type, o.name, o.namespace, o.arguments]), [
      ['reasoning', undefined, undefined, undefined], ['message', undefined, undefined, undefined], ['function_call', 'get_goal', 'goals', '{}'], ['function_call', 'exec_command', undefined, '{"cmd":"ls"}']]);
    assert.equal(done.response.output[1].content[0].text, 'Looking.');
    assert.deepEqual([done.response.usage.input_tokens, done.response.usage.input_tokens_details.cached_tokens, done.response.usage.output_tokens], [1000, 400, 50]);
  });

  await check('a client that does not stream gets one response object', async () => {
    answer = (_, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'c', choices: [{ message: { role: 'assistant', content: 'ok', reasoning_content: 'hm' }, finish_reason: 'length' }], usage: { prompt_tokens: 7, completion_tokens: 3 } })); };
    const r = JSON.parse((await post('plain', { model: 'desk:m', max_output_tokens: 3 })).text);
    assert.deepEqual([r.object, r.status, r.incomplete_details, r.output.length, r.output[0].content[0].text], ['response', 'incomplete', { reason: 'max_output_tokens' }, 1, 'ok'], 'and no reasoning it did not ask for');
    assert.equal(seen.at(-1).body.max_tokens, 3);
  });

  await check('an error keeps its status and comes in OpenAI\'s envelope; a stream that breaks off says it failed', async () => {
    answer = (_, res) => { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":{"message":"no such model"}}'); };
    const no = await post('plain', { model: 'desk:m', stream: true });
    assert.equal(no.status, 404);
    assert.match(JSON.parse(no.text).error.message, /desk: no such model/);
    const refusal = '{"error":{"message":"no tools with reasoning","param":"reasoning_effort"}}';
    answer = (_, res) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(refusal); };
    // The second finds the backend known to refuse one: a request without an effort was sent again with none.
    for (const known of [false, true]) {
      if (known) await post('plain', { model: 'desk:m', tools: [fn('f')] });
      const before = seen.length;
      const chosen = await post('plain', { model: 'desk:m', tools: [fn('f')], reasoning: { effort: 'high' } });
      assert.deepEqual([chosen.status, seen.length - before, seen.at(-1).body.reasoning_effort], [400, 1, 'high'], 'an effort the client chose is not changed behind its back');
    }
    assert.equal(seen.at(-2).body.reasoning_effort, 'none');
    answer = (_, res) => { sse(res, [delta({ content: 'half' })]); setTimeout(() => res.destroy(), 30); };
    const cut = events((await post('plain', { model: 'desk:m', stream: true })).text);
    assert(cut.some((e) => e.type === 'response.failed'));
    assert(!cut.some((e) => e.type === 'response.completed'));
  });

  await check('what cannot be served is refused before anything is sent', async () => {
    const before = seen.length;
    for (const [body, pattern, param] of [
      [{ model: 'desk:m', previous_response_id: 'resp_1' }, /previous_response_id/, 'previous_response_id'], [{ model: 'openai:gpt-5.5', previous_response_id: 'resp_1' }, /previous_response_id/, 'previous_response_id'],
      [{ model: 'openai:gpt-5.5', background: true }, /background/, 'background'], [{ model: 'desk:m', input: [{ role: 'user', content: 'x' }, { type: 'item_reference', id: 'i' }] }, /item_reference/, 'item_reference'],
      [{ model: 'openai:gpt-5.5', input: [{ id: 'msg_1' }, { role: 'user', content: 'repeat it' }] }, /item_reference/, 'item_reference'],
      [{ model: 'desk:m', input: [{ role: 'user', content: [{ type: 'input_file', filename: 'a.pdf', file_data: 'x' }] }] }, /"input_file" content part/, null],
      [{ model: 'groq:m' }, /does not settle/, 'model'], [{ model: 'llama-3' }, /openai backends desk, openai \(asked for by name, as in desk:<model>\)/, null],
    ]) {
      const r = await post('plain', body);
      assert.equal(r.status, 400, r.text);
      const { error } = JSON.parse(r.text);
      assert.match(error.message, pattern);
      assert.equal(error.param, param);
    }
    // Nor is it compared with another model, which would be paid for.
    const compared = async (body) => (await post('plain', body, { 'x-dario-compare': 'gpt-5.6-sol' })).headers.get('x-dario-compare-requested');
    assert.equal(await compared({ model: 'desk:m', input: [{ role: 'user', content: [{ type: 'input_file', filename: 'a.pdf', file_data: 'x' }] }] }), null);
    assert.deepEqual([seen.length, openai.length], [before, 0]);
    answer = (_, res) => { res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '9' }); res.end('{"error":{"message":"later"}}'); };
    openaiAnswer = () => new Response('{"error":{"message":"later"}}', { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '9' } });
    assert.equal(await compared({ model: 'desk:m' }), 'gpt-5.6-sol', 'one that goes out is');
    for (const model of ['desk:m', 'openai:gpt-5.5']) {
      const later = await post('plain', { model });
      assert.deepEqual([later.status, later.headers.get('retry-after'), /later/.test(JSON.parse(later.text).error.message)], [429, '9', true], model);
    }
    openai.length = 0;
  });

  await check('OpenAI\'s own host gets the request as the client wrote it, and its answer goes back untouched', async () => {
    const reply = [
      { type: 'response.created', response: { id: 'resp_1', object: 'response', usage: null } }, { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: 'm', delta: 'ok' },
      { type: 'response.completed', response: { id: 'resp_1', object: 'response', usage: { input_tokens: 1_000_000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 100_000, output_tokens_details: { reasoning_tokens: 50_000 } } } },
    ].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
    openaiAnswer = () => new Response(reply, { headers: { 'content-type': 'text/event-stream' } });
    const asked = { model: 'openai:gpt-5.5', stream: true, input: [text('user', 'x'), { type: 'custom_tool_call', call_id: 'a', name: 'apply_patch', input: '*** Begin' }], tools: [...CODEX_TOOLS, { type: 'custom', name: 'apply_patch' }, { type: 'image_generation', model: 'gpt-image-1' }], reasoning: { effort: 'high', summary: 'auto' }, include: ['x'], store: false };
    const r = await post('plain', asked);
    assert.deepEqual([r.text, r.headers.get('x-dario-fields-not-sent')], [reply, null]);
    assert.deepEqual(openai[0], { url: 'https://api.openai.com/v1/responses', auth: 'Bearer paid-key', body: { ...asked, model: 'gpt-5.5' } });
    // What OpenAI takes and Claude does not is OpenAI's to take.
    const file = [{ role: 'user', content: [{ type: 'input_file', filename: 'a.pdf', file_data: 'data:application/pdf;base64,AAAA' }] }];
    assert.equal((await post('plain', { model: 'openai:gpt-5.5', input: file, stream: true })).text, reply);
    assert.deepEqual(openai.at(-1).body.input, file);
    // An image tool draws with a model of its own.
    const draws = { model: 'openai:gpt-5.5', stream: true, tools: [{ type: 'image_generation', model: 'gpt-image-1' }, fn('f')] };
    const listed = (model) => [{ type: 'image_generation', ...(model ? { model } : {}) }, fn('f')];
    for (const [model, stays] of [['gpt-image-1', false], [null, false], ['gpt-image-listed', true]]) for (const inInput of [false, true]) {
      const r = await post('listed', { ...draws, ...(inInput ? { tools: [], input: [text('user', 'x'), { type: 'additional_tools', tools: listed(model) }] } : { tools: listed(model) }) });
      const { body } = openai.at(-1);
      assert.deepEqual([r.status, r.headers.get('x-dario-fields-not-sent'), inInput ? body.input[1].tools : body.tools],
        [200, stays ? null : 'tools.image_generation', stays ? listed(model) : [fn('f')]], 'a key may use the models on its list');
    }
    // No list is asked about the kind of the tool: that is no model.
    for (const [key, model, stays] of [['wild', null, false], ['wild', 'gpt-image-1', false], ['whole', null, false], ['whole', 'gpt-image-1', true], ['plain', null, true]]) {
      await post(key, { ...draws, tools: listed(model) });
      assert.deepEqual(openai.at(-1).body.tools, stays ? listed(model) : [fn('f')], `${key} ${model}`);
    }
    const whole = JSON.stringify({ id: 'resp_2', object: 'response', output: [], usage: { input_tokens: 10, output_tokens: 5 } });
    openaiAnswer = () => new Response(whole, { headers: { 'content-type': 'application/json' } });
    assert.equal((await post('plain', { model: 'openai:gpt-5.5' })).text, whole);
    openaiAnswer = () => { throw new Error('no way there'); };
    const none = await post('plain', { model: 'openai:gpt-5.5' });
    assert.deepEqual([none.status, typeof JSON.parse(none.text).error.message, none.text.includes('no way')], [502, 'string', false]);
  });

  await check('a tool that does not run where the request goes is no reason to refuse a key', async () => {
    answer = (_, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"choices":[{"message":{"content":"ok"},"finish_reason":"stop"}]}'); };
    const r = await post('listed', { model: 'desk:m', tools: [{ type: 'image_generation' }, fn('f')] });
    assert.deepEqual([r.status, r.headers.get('x-dario-fields-not-sent')], [200, 'tools.image_generation'], r.text);
  });

  await check('a client that hangs up ends the request, on both roads', async () => {
    const line = (e) => `data: ${JSON.stringify(e)}\n\n`;
    let ended;
    openaiAnswer = ({ signal }) => new Response(new ReadableStream({ start(c) {
      signal.addEventListener('abort', () => { ended(); c.error(signal.reason); });
      c.enqueue(Buffer.from(line({ type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: 'm', delta: 'x' })));
    } }), { headers: { 'content-type': 'text/event-stream' } });
    answer = (_, res) => { res.on('close', () => ended()); res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(line(delta({ content: 'x' }))); };
    for (const model of ['openai:gpt-5.5', 'desk:m']) {
      const over = new Promise((r) => { ended = r; });
      const gone = new AbortController();
      const res = await fetch(`${base}/v1/responses`, { method: 'POST', signal: gone.signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${keys.plain}` }, body: JSON.stringify({ model, input: 'hi', stream: true }) });
      await res.body.getReader().read();
      gone.abort();
      assert.equal(await Promise.race([over.then(() => 'ended'), new Promise((r) => setTimeout(r, 5000, 'still going'))]), 'ended', model);
    }
  });

  await check('a key with a budget is refused on both roads, and one that is used up is told so', async () => {
    const before = seen.length + openai.length;
    for (const key of ['dollars', 'tokens']) for (const [name, model] of [['openai', 'openai:gpt-5.5'], ['desk', 'desk:m']]) for (const stream of [false, true]) {
      const r = await post(key, { model, stream });
      const message = `this key has a daily budget, and requests to the ${name} backend are not metered; use a key without a budget for its models`;
      assert.deepEqual([r.status, JSON.parse(r.text)], [403, { error: { message, type: 'permission_error', param: 'model', code: 'key_budget_unmetered' } }]);
    }
    const spent = await post('spent', { model: 'desk:m' });
    assert.deepEqual([spent.status, JSON.parse(spent.text).error.code], [429, 'key_budget_exceeded'], spent.text);
    assert.equal(seen.length + openai.length, before, 'nothing is sent');
  });

  console.log(`\n${pass} checks passed`);
} catch (err) {
  console.log = say;
  console.error(err);
  process.exitCode = 1;
} finally {
  proxy?.close?.();
  server.closeAllConnections();
  server.close();
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
process.exit(process.exitCode ?? 0);
