// What the client wrote reaches the model as written, and a request field that does not
// go upstream is named in the response.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

const home = mkdtempSync(join(tmpdir(), 'dario-say-'));
process.env.HOME = home; process.env.USERPROFILE = home;
const { startProxy, fieldsNotCarried, clientFieldsToTrack, sanitizeMessages } = await import('../dist/proxy.js');

let pass = 0, fail = 0;
const print = process.stdout.write.bind(process.stdout);
const check = (name, cond, detail) => {
  if (cond) { print(`  OK ${name}\n`); pass++; }
  else { print(`  FAIL ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 500)}\n`); fail++; }
};
const log = [];
for (const m of ['log', 'warn', 'error']) console[m] = (...a) => { log.push(a.join(' ')); };

let sent = null, exposed = null;
const fetchImpl = async (_url, init) => {
  const body = init?.body ? JSON.parse(Buffer.from(init.body).toString('utf8')) : {};
  if (!body.messages) return new Response('{"data":[]}', { headers: { 'content-type': 'application/json' } });
  sent = body;
  return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });
};
const common = { host: '127.0.0.1', upstreamApiKey: 'sk-ant-test-not-a-real-key', noClaudeAuth: true, pacingMinMs: 0, pacingJitterMs: 0, fetchImpl };
const start = async (opts) => {
  const port = await freePort();
  await startProxy({ ...common, ...opts, port, noLiveCapture: true });
  return async (body, path = '/v1/messages') => {
    sent = null;
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'dario' }, body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 50, ...body }) });
    await r.text();
    exposed = r.headers.get('access-control-expose-headers');
    return r.headers.get('x-dario-fields-not-sent');
  };
};
const textsOf = (m) => (typeof m.content === 'string' ? [m.content] : m.content.filter((b) => b.type === 'text').map((b) => b.text));
const CODE = 'Fix this:\n\n\ndef f():\n    pass\n\n\ndef g():\n    pass\n';
const TAGGED = 'before <env>SECRET=1</env>\n\n\n\nafter  ';

print('\n=== message text, the default mode ===\n');
const plain = await start({});
await plain({ messages: [{ role: 'user', content: [{ type: 'text', text: CODE }] }] });
check('code keeps its blank lines and its last newline', sent.messages.some((m) => textsOf(m).includes(CODE)), sent.messages);
await plain({ messages: [{ role: 'user', content: TAGGED }] });
check('an orchestration tag still comes out, tidied up after', sent.messages.some((m) => textsOf(m).some((t) => t === 'before \n\nafter')), sent.messages);
{
  const body = { messages: [{ role: 'user', content: [{ type: 'text', text: ' \n ' }, { type: 'text', text: 'hi' }] }] };
  sanitizeMessages(body);
  check('a block of nothing but white space is still dropped', body.messages[0].content.length === 1, body);
}

for (const [shape, content] of [['a string', 'Answer:\n\n\n ('], ['a block', [{ type: 'text', text: 'Answer:\n\n\n (' }]]]) {
  const spaced = typeof content === 'string' ? `${content} \n` : [{ ...content[0], text: `${content[0].text} \n` }];
  await plain({ model: 'claude-haiku-4-5', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: spaced }] });
  const last = sent.messages.at(-1);
  check(`a prefill as ${shape} loses the white space at its end, which Claude refuses, and no more`, last.role === 'assistant' && textsOf(last).at(-1) === 'Answer:\n\n\n (', last);
}

print('\n=== message text, --passthrough ===\n');
const thin = await start({ passthrough: true });
const history = [
  { role: 'user', content: TAGGED },
  { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm', signature: 's' }, { type: 'text', text: `Here:\n\n\n${TAGGED}` }] },
  { role: 'user', content: CODE },
];
const none = await thin({ messages: history, stop_sequences: ['X'], temperature: 0.5 });
check('the messages are the client\'s, to the byte', JSON.stringify(sent.messages) === JSON.stringify(history), sent.messages);
check('so are the fields, and nothing is reported', none === null && sent.stop_sequences?.[0] === 'X' && sent.temperature === 0.5, [none, sent.stop_sequences]);

print('\n=== fields that do not go upstream ===\n');
const messages = [{ role: 'user', content: 'hi' }];
const before = log.length;
const named = await plain({ messages, temperature: 0.2, mcp_servers: [{ type: 'url', url: 'https://example.com', name: 'm' }], context_management: { edits: [{ type: 'compact_20260112' }] } });
check('are named in the response', named === 'temperature,mcp_servers,context_management' && !('temperature' in sent), named);
check('in a header a browser client can read', exposed === 'x-dario-fields-not-sent', exposed);
await plain({ messages, temperature: 0.9, mcp_servers: [{ type: 'url', url: 'https://example.com', name: 'm' }], context_management: { edits: [{ type: 'compact_20260112' }] } });
check('and on the console once', log.slice(before).filter((l) => l.includes('not sent upstream as set')).length === 1);
check('a chat request\'s too', (await plain({ messages, temperature: 0 }, '/v1/chat/completions')) === 'temperature');
check('a request with none of them has no such header', (await plain({ messages })) === null);
{
  const missing = (asked, out) => fieldsNotCarried(clientFieldsToTrack(asked), out).join();
  check('a field sent as the client set it is not named, whatever the order of its keys', missing({ thinking: { type: 'adaptive', display: 'omitted' }, top_p: null }, { thinking: { display: 'omitted', type: 'adaptive' } }) === '');
  check('nor one dario added a key to', missing({ output_config: { effort: 'low' } }, { output_config: { format: {}, effort: 'low' } }) === '' && missing({ output_config: { effort: 'low' } }, { output_config: { effort: 'high' } }) === 'output_config');
}
check('an effort sent as set is not named', (await plain({ messages, output_config: { effort: 'low' } })) === null && sent.output_config?.effort === 'low', sent.output_config);

print('\n=== the client\'s stop sequences ===\n');
const stopOf = async (body, path, ask = plain) => [await ask({ messages, ...body }, path), sent.stop_sequences];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let got = await stopOf({ stop_sequences: ['\nObservation:', 'END'] });
check('go upstream as set, with nothing to report', same(got, [null, ['\nObservation:', 'END']]), got);
got = await stopOf({ model: 'claude-haiku-4-5', stop_sequences: ['END'] });
check('on a Haiku too', same(got, [null, ['END']]), got);
got = await stopOf({ stop: 'END' }, '/v1/chat/completions');
check('and a chat request\'s `stop`', same(got, [null, ['END']]), got);
got = await stopOf({ stop: ['\n', 'END'] }, '/v1/chat/completions');
check('one that is only white space is left out, and named as the client named it', same(got, ['stop', ['END']]), got);
got = await stopOf({ stop_sequences: ['\n'] });
check('none left: no field', same(got, ['stop_sequences', undefined]), got);
await plain({ messages });
check('a client that sets none sends none', !('stop_sequences' in sent));
const skip = await start({ skipFields: ['stop_sequences', 'prompt_cache', 'output_config'] });
got = await stopOf({ stop_sequences: ['END'] }, '/v1/messages', skip);
check('--skip-fields=stop_sequences leaves them out', same(got, ['stop_sequences', undefined]), got);
check('a skipped output_config is named', (await skip({ messages, output_config: { effort: 'low' } })) === 'output_config');
const marks = (b) => JSON.stringify([b.messages, b.tools]).split('cache_control').length - 1;
const talk = { messages: [1, 2, 3].flatMap((n) => [{ role: 'user', content: [{ type: 'text', text: `question ${n}` }] }, { role: 'assistant', content: [{ type: 'text', text: `answer ${n}` }] }]).slice(0, 5) };
await skip(talk);
const without = marks(sent);
await plain(talk);
check('--skip-fields=prompt_cache leaves the conversation unmarked', without === 0 && marks(sent) > 0, [without, marks(sent)]);

rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
print(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
