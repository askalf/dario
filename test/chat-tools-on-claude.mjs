// /v1/chat/completions served by a Claude model: tools, tool calls, tool results,
// images and usage, through a proxy in front of a local stand-in for the API. The
// translator used to copy the message text only: a tool offered never reached the
// model, and a tool result or an image was a 400.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

const home = mkdtempSync(join(tmpdir(), 'dario-chat-tools-'));
process.env.HOME = home; process.env.USERPROFILE = home;
const { startProxy, openaiToAnthropic } = await import('../dist/proxy.js');
const { chatMessagesToAnthropic, chatToolsToAnthropic, anthropicToOpenai } = await import('../dist/chat-inbound.js');

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail === undefined ? '' : ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 700)}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const schema = (...keys) => ({ type: 'object', properties: Object.fromEntries(keys.map((k) => [k, { type: 'string' }])), required: keys });
const fn = (name, parameters, description = `${name} tool`) => ({ type: 'function', function: { name, description, parameters } });
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });
const PNG = 'iVBORw0KGgo=';

header('messages');
{
  const w = [];
  const { system, messages } = chatMessagesToAnthropic([
    { role: 'system', content: [{ type: 'text', text: 'Be brief.' }] },
    { role: 'developer', content: 'Use metric.' },
    { role: 'user', content: 'Weather in Paris and Rome?' },
    { role: 'assistant', content: '', tool_calls: [call('call_1', 'get_weather', { city: 'Paris' }), call('call_2', 'get_weather', { city: 'Rome' })] },
    { role: 'tool', tool_call_id: 'call_1', content: '17C' },
    { role: 'tool', tool_call_id: 'call_2', content: [{ type: 'text', text: '21C' }] },
    { role: 'assistant', content: 'Paris 17, Rome 21.' },
    { role: 'user', content: [{ type: 'text', text: 'And this?' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}`, detail: 'low' } }, { type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] },
  ], w);
  check('system and developer text go to the system prompt', system === 'Be brief.\nUse metric.', system);
  check('a turn that only calls tools keeps its calls and has no empty text', same(messages[1], { role: 'assistant', content: [
    { type: 'tool_use', id: 'call_1', name: 'get_weather', input: { city: 'Paris' } }, { type: 'tool_use', id: 'call_2', name: 'get_weather', input: { city: 'Rome' } }] }), messages[1]);
  check('the results of one turn are one message', messages[2].role === 'user' && same(messages[2].content, [
    { type: 'tool_result', tool_use_id: 'call_1', content: '17C' }, { type: 'tool_result', tool_use_id: 'call_2', content: [{ type: 'text', text: '21C' }] }]), messages[2]);
  check('a plain turn is unchanged', same(messages[3], { role: 'assistant', content: 'Paris 17, Rome 21.' }));
  check('images by data URL and by link', same(messages[4].content.slice(1), [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }, { type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }]), messages[4].content);
  check('nothing to warn about', w.length === 0, w);

  const native = [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'x' }, { type: 'text', text: 'go', cache_control: { type: 'ephemeral' } }] }];
  check('parts already in Anthropic\'s shape pass as they are', same(chatMessagesToAnthropic(native, w).messages, native));
  const bad = [];
  const odd = chatMessagesToAnthropic([
    { role: 'user', content: 'hi' }, { role: 'assistant', content: null },
    { role: 'assistant', content: 'x', tool_calls: [call('c', 'f', 'not json'), { type: 'function', function: { name: 'g' } }] },
    { role: 'tool', content: 'orphan' }, { role: 'user', content: [{ type: 'input_audio', input_audio: {} }, { type: 'text', text: 't' }] },
  ], bad).messages;
  check('an empty assistant turn is left out', odd.length === 3 && odd[1].content[0].text === 'x', odd);
  check('unreadable arguments become {}', same(odd[1].content[1].input, {}));
  check('each thing dropped has a warning', bad.length === 4, bad);
}

header('tools and the choice among them');
{
  const t = (body) => chatToolsToAnthropic(body, []);
  const tools = [fn('f', schema('a'))];
  check('a function tool', same(t({ tools }).tools, [{ name: 'f', description: 'f tool', input_schema: schema('a') }]));
  check('a tool with no parameters gets an empty object schema', same(t({ tools: [{ type: 'function', function: { name: 'f' } }] }).tools, [{ name: 'f', input_schema: { type: 'object', properties: {} } }]));
  check('a tool already in Anthropic\'s shape', same(t({ tools: [{ name: 'g', input_schema: schema('a') }] }).tools, [{ name: 'g', input_schema: schema('a') }]));
  check('auto is not sent', !('tool_choice' in t({ tools, tool_choice: 'auto' })) && !('tool_choice' in t({ tools })) && !('tool_choice' in t({ tools, tool_choice: null })));
  check('required, none, a named function', same(t({ tools, tool_choice: 'required' }).tool_choice, { type: 'any' }) && same(t({ tools, tool_choice: 'none' }).tool_choice, { type: 'none' })
    && same(t({ tools, tool_choice: { type: 'function', function: { name: 'f' } } }).tool_choice, { type: 'tool', name: 'f' }));
  check('strict is kept', t({ tools: [{ type: 'function', function: { name: 'f', strict: true, parameters: schema('a') } }] }).tools[0].strict === true);
  check('a custom tool has no counterpart, one of Anthropic\'s own passes', same(t({ tools: [{ type: 'custom', name: 'c' }, { type: 'web_search_20260318', name: 'web_search' }] }).tools, [{ type: 'web_search_20260318', name: 'web_search' }]));
  check('one call at a time, with a choice in Anthropic\'s shape', same(t({ tools, tool_choice: { type: 'any' }, parallel_tool_calls: false }).tool_choice, { type: 'any', disable_parallel_tool_use: true }));
  check('one call at a time', same(t({ tools, parallel_tool_calls: false }).tool_choice, { type: 'auto', disable_parallel_tool_use: true }));
  check('no tools: neither field', same(t({ tool_choice: 'required' }), {}) && same(t({ tools: [], tool_choice: 'none' }), {}));
  const plain = openaiToAnthropic({ model: 'claude-x', messages: [{ role: 'user', content: 'hi' }] }, null);
  check('a text chat is translated as before', same(plain, { model: 'claude-x', messages: [{ role: 'user', content: 'hi' }], max_tokens: 8192 }), plain);
}

header('buffered answers');
{
  const msg = (stop_reason, content) => anthropicToOpenai({ id: 'msg_1', model: 'm', stop_reason, content, usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5, output_tokens: 7 } });
  const use = { type: 'tool_use', id: 'toolu_1', name: 'f', input: { a: '1' } };
  const c = msg('tool_use', [{ type: 'thinking', thinking: 'x' }, use]).choices[0];
  check('a call: tool_calls, null content, finish_reason', same(c.message, { role: 'assistant', content: null, tool_calls: [call('toolu_1', 'f', { a: '1' })] }) && c.finish_reason === 'tool_calls', c);
  check('text beside a call is kept', msg('tool_use', [{ type: 'text', text: 'Looking.' }, use]).choices[0].message.content === 'Looking.');
  check('every text block', msg('end_turn', [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]).choices[0].message.content === 'ab');
  const cut = msg('schema_enforcement_failed', [use]).choices[0];
  check('a cut answer offers no call to run', !('tool_calls' in cut.message) && cut.finish_reason === 'length', cut);
  check('a stop sequence is a finished answer', msg('stop_sequence', []).choices[0].finish_reason === 'stop');
  check('usage counts the cached prompt', same(msg('end_turn', []).usage, { prompt_tokens: 115, completion_tokens: 7, total_tokens: 122, prompt_tokens_details: { cached_tokens: 100 } }));
}

// The stand-in calls the tool the request offers under `pick`'s name, with `input`.
let sent = null, pick = null;
const sse = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const fetchImpl = async (_url, init) => {
  const body = init?.body ? JSON.parse(Buffer.from(init.body).toString('utf8')) : {};
  if (!body.messages) return new Response('{}', { headers: { 'content-type': 'application/json' } });
  sent = body;
  const usage = { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: 1 };
  const uses = pick ? pick(body.tools ?? []) : [];
  const stop_reason = uses.length > 0 ? 'tool_use' : 'end_turn';
  const content = [{ type: 'text', text: 'Hello.' }, ...uses.map((u, i) => ({ type: 'tool_use', id: `toolu_${i}`, ...u }))];
  if (!body.stream) return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content, stop_reason, stop_sequence: null, usage: { ...usage, output_tokens: 9 } }), { headers: { 'content-type': 'application/json' } });
  let out = sse('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage } });
  content.forEach((b, index) => {
    if (b.type === 'text') out += sse('content_block_start', { index, content_block: { type: 'text', text: '' } }) + sse('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } });
    else {
      const json = JSON.stringify(b.input);
      out += sse('content_block_start', { index, content_block: { ...b, input: {} } });
      const size = json.length > 1_000 ? 50_000 : 5;
      for (let i = 0; i < json.length; i += size) out += sse('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: json.slice(i, i + size) } });
    }
    out += sse('content_block_stop', { index });
  });
  out += sse('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 9 } }) + sse('message_stop', {});
  // In small pieces, so names and arguments are split across reads.
  const bytes = Buffer.from(out);
  return new Response(new ReadableStream({ start(c) { const step = bytes.length > 100_000 ? 16_384 : 37; for (let i = 0; i < bytes.length; i += step) c.enqueue(bytes.subarray(i, i + step)); c.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
};

const common = { host: '127.0.0.1', upstreamApiKey: 'sk-ant-test-not-a-real-key', noClaudeAuth: true, pacingMinMs: 0, pacingJitterMs: 0, fetchImpl };
const modes = [['the default mode', {}], ['the default mode, --no-auto-detect', { noAutoDetect: true }], ['--hybrid-tools', { hybridTools: true }], ['--merge-tools', { mergeTools: true }], ['--preserve-tools', { preserveTools: true }], ['--passthrough', { passthrough: true }]];
const tools = [fn('get_weather', schema('city')), fn('bash', schema('command'), 'Run a shell command')];
const pathOf = (list, own) => list.find((t) => t.name === own);

for (const [name, opts] of modes) {
  header(`through the proxy: ${name}`);
  const port = await freePort();
  await startProxy({ ...common, ...opts, port, noLiveCapture: true });
  const ask = async (body) => {
    const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer dario' }, body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 500, ...body }) });
    return { status: res.status, text: await res.text() };
  };
  const chunks = (text) => text.split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
  const history = [
    { role: 'user', content: 'Weather in Paris?' },
    { role: 'assistant', content: '', tool_calls: [call('call_1', 'get_weather', { city: 'Paris' })] },
    { role: 'tool', tool_call_id: 'call_1', content: '17C, rain' },
  ];

  pick = (list) => [{ name: pathOf(list, 'get_weather')?.name, input: { city: 'Rome' } }, { name: pathOf(list, 'bash')?.name, input: { command: 'uname -a' } }];
  const buffered = await ask({ messages: history, tools });
  const offered = sent.tools ?? [];
  check('both tools are offered to the model, with their schema', pathOf(offered, 'get_weather')?.input_schema?.properties?.city && pathOf(offered, 'bash')?.input_schema?.properties?.command, offered.map((t) => t.name));
  const blocks = sent.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
  const used = blocks.find((b) => b.type === 'tool_use');
  check('the earlier call and its result reach the model as a pair', used?.id === 'call_1' && used.input.city === 'Paris' && blocks.some((b) => b.type === 'tool_result' && b.tool_use_id === 'call_1' && JSON.stringify(b.content).includes('17C, rain')), sent.messages);
  check('the call names the tool the model was offered', used?.name === pathOf(offered, 'get_weather')?.name, used?.name);
  const want = [['get_weather', { city: 'Rome' }], ['bash', { command: 'uname -a' }]];
  const got = JSON.parse(buffered.text).choices[0];
  check('buffered: the calls come back under the client\'s names', buffered.status === 200 && got.finish_reason === 'tool_calls' && same(got.message.tool_calls.map((c) => [c.function.name, JSON.parse(c.function.arguments)]), want), buffered.text);

  const streamed = await ask({ messages: history, tools, stream: true, stream_options: { include_usage: true } });
  const cs = chunks(streamed.text);
  const calls = [];
  for (const c of cs) for (const d of c.choices[0]?.delta?.tool_calls ?? []) {
    const slot = calls[d.index] ??= { id: '', name: '', args: '' };
    if (d.id) slot.id = d.id;
    slot.name += d.function?.name ?? ''; slot.args += d.function?.arguments ?? '';
  }
  check('streamed: the same calls, under the client\'s names', same(calls.map((c) => [c.name, JSON.parse(c.args || 'null')]), want) && new Set(calls.map((c) => c.id)).size === 2, streamed.text);
  check('streamed: finish_reason tool_calls, once', same(cs.map((c) => c.choices[0]?.finish_reason).filter(Boolean), ['tool_calls']));
  check('streamed: usage last, before [DONE]', same(cs.at(-1).choices, []) && cs.at(-1).usage.prompt_tokens === 110 && cs.at(-1).usage.completion_tokens === 9 && streamed.text.trimEnd().endsWith('data: [DONE]'), cs.at(-1));

  // Two functions the remap would fold onto one Claude Code tool.
  pick = (list) => [{ name: pathOf(list, 'exec')?.name, input: { command: 'ls' } }];
  const forced = { messages: [{ role: 'user', content: 'List the files.' }], tools: [fn('bash', schema('command')), fn('exec', schema('command'))], tool_choice: { type: 'function', function: { name: 'exec' } } };
  const one = await ask(forced);
  check('a forced function reaches the model, and comes back, as itself', same(sent.tool_choice, { type: 'tool', name: 'exec' }) && JSON.parse(one.text).choices[0].message.tool_calls[0].function.name === 'exec', [sent.tool_choice, one.text]);
  check('streamed too', chunks((await ask({ ...forced, stream: true })).text).flatMap((c) => c.choices[0]?.delta?.tool_calls ?? [])[0]?.function.name === 'exec');

  pick = (list) => [{ name: pathOf(list, 'bash')?.name, input: { command: 'z'.repeat(1_200_000) } }];
  const long = await ask({ messages: history.slice(0, 1), tools, stream: true });
  check('arguments over 1 MB in small deltas are not cut off', !long.text.includes('upstream_protocol_error') && chunks(long.text).at(-1).choices[0].finish_reason === 'tool_calls', long.text.slice(-300));

  pick = null;
  await ask({ messages: [{ role: 'system', content: 'Be brief.<system-reminder>private note</system-reminder>' }, { role: 'user', content: 'hi' }] });
  check('an orchestration tag still comes out of a system message', JSON.stringify(sent.system).includes('Be brief.') && !JSON.stringify(sent.system).includes('private note'), JSON.stringify(sent.system).slice(-300));

  const text = await ask({ messages: [{ role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } }] }], stream: true });
  check('an image reaches the model', sent.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'image' && b.source.data === PNG)), sent.messages);
  check('no usage unless it was asked for', !text.text.includes('"usage"') && chunks(text.text).map((c) => c.choices[0].delta.content ?? '').join('') === 'Hello.');
}

rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
