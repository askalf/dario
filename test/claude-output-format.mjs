#!/usr/bin/env node
// Structured output on a Claude model. A strict JSON schema reaches
// `output_config.format`, which Claude enforces; a schema without `strict` and
// JSON mode become an instruction after the client's system prompt. Checked as
// functions, then through the proxy against a scripted Claude, on the three
// routes a client can ask on.

import { splitJsonInstruction, toClaudeOutputFormat, withJsonInstruction } from '../dist/claude-output-format.js';
import { buildCCRequest } from '../dist/cc-template.js';
import { openaiToAnthropic, startProxy } from '../dist/proxy.js';
import { buildResumeBody } from '../dist/midstream.js';
import { responsesRequestToAnthropic } from '../dist/responses-inbound.js';
import { freePort } from './helpers/free-port.mjs';

let pass = 0, fail = 0;
function check(name, cond, got) {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else      { console.log(`  FAIL ${name}${got === undefined ? '' : ` :: ${JSON.stringify(got)}`}`); fail++; }
}
function header(n) { console.log(`\n=== ${n} ===`); }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const schema = { type: 'object', additionalProperties: false, properties: { x: { type: 'string' } }, required: ['x'] };
const enforced = { type: 'json_schema', schema };
const chatFormat = (strict) => ({ type: 'json_schema', json_schema: { name: 'thing', schema, ...(strict === undefined ? {} : { strict }) } });
const flatFormat = (strict) => ({ type: 'json_schema', name: 'thing', schema, ...(strict === undefined ? {} : { strict }) });

// ─────────────────────────────────────────────────────────────
header('translation: what each setting becomes');
for (const [shape, format] of [['chat', chatFormat], ['responses', flatFormat]]) {
  check(`${shape}: a strict schema is enforced, schema only`, same(toClaudeOutputFormat(format(true)), { format: enforced }), toClaudeOutputFormat(format(true)));
  for (const strict of [false, undefined, null]) {
    const r = toClaudeOutputFormat(format(strict));
    check(`${shape}: strict ${strict} is an instruction that holds the schema`, r.format === undefined && r.instruction.endsWith(`\n${JSON.stringify(schema)}`), r);
  }
}
{
  const r = toClaudeOutputFormat({ type: 'json_object' });
  check('JSON mode is an instruction', r.format === undefined && /one JSON object/.test(r.instruction), r);
  for (const plain of [undefined, null, 'json', {}, { type: 'text' }]) {
    check(`${JSON.stringify(plain)} adds nothing`, same(toClaudeOutputFormat(plain), {}));
  }
  check('an unknown type goes as it is', same(toClaudeOutputFormat({ type: 'grammar', grammar: 'g' }), { format: { type: 'grammar', grammar: 'g' } }));
  check('a schema format without its schema does not throw', same(toClaudeOutputFormat({ type: 'json_schema', json_schema: null }).format, undefined));
}

// ─────────────────────────────────────────────────────────────
header('the instruction stays apart from the client\'s system prompt');
const JSON_MODE = toClaudeOutputFormat({ type: 'json_object' }).instruction;
const LOOSE = toClaudeOutputFormat(chatFormat()).instruction;
const text = (t) => ({ type: 'text', text: t });
for (const [name, instruction] of [['JSON mode', JSON_MODE], ['a schema', LOOSE]]) {
  check(`${name}: added after the client's text, then found again`, same(splitJsonInstruction(withJsonInstruction('Be kind.', instruction)), { system: [text('Be kind.')], instruction }));
  check(`${name}: nothing is left when the client sent no text`, splitJsonInstruction(withJsonInstruction('', instruction)).system === undefined);
  // A client may quote the same words; only dario's own block is the instruction.
  for (const system of [`${instruction} Then be kind.`, [text(`${instruction} Then be kind.`)], [text(`Be kind. ${instruction}`)], [text(instruction), text('Be kind.')]]) {
    check(`${name}: quoted by the client, it is the client's: ${JSON.stringify(system).slice(0, 40)}`, same(splitJsonInstruction(system), { system }), splitJsonInstruction(system));
  }
}
for (const system of [undefined, null, '', 'Be kind.', [], [null], [{ type: 'text' }]]) {
  check(`${JSON.stringify(system)} has no instruction`, same(splitJsonInstruction(system), { system }));
}

// ─────────────────────────────────────────────────────────────
header('chat/completions');
const chat = (response_format, messages = [{ role: 'user', content: 'hi' }]) =>
  openaiToAnthropic({ model: 'claude-sonnet-5-5', messages, response_format }, null);
{
  const r = chat(chatFormat(true));
  check('strict: output_config.format is the schema', same(r.output_config, { format: enforced }), r.output_config);
  check('strict: no system prompt is made up', !('system' in r));
  const loose = chat(chatFormat(), [{ role: 'system', content: 'Be kind.' }, { role: 'user', content: 'hi' }]);
  check('not strict: the instruction follows the client\'s system prompt', same(loose.system, [text('Be kind.'), text(LOOSE)]), loose.system);
  check('not strict: nothing is enforced', !('output_config' in loose));
  check('JSON mode without a system prompt: the instruction is the system prompt', same(chat({ type: 'json_object' }).system, [text(JSON_MODE)]));
  const none = chat(undefined);
  check('no response_format: neither field', !('system' in none) && !('output_config' in none));
}

// ─────────────────────────────────────────────────────────────
header('/v1/responses');
const responses = (format, extra = {}) => responsesRequestToAnthropic({ model: 'claude-sonnet-5-5', input: 'hi', ...(format ? { text: { format } } : {}), ...extra });
{
  const r = responses(flatFormat(true));
  check('strict: output_config.format is the schema', same(r.body.output_config, { format: enforced }), r.body.output_config);
  check('strict: nothing is reported as dropped', r.warnings.length === 0, r.warnings);
  const json = responses({ type: 'json_object' }, { instructions: 'Be kind.' });
  check('JSON mode: the instruction follows the client\'s instructions', same(json.body.system, [text('Be kind.'), text(JSON_MODE)]), json.body.system);
  const none = responses(null, { text: { verbosity: 'low' } });
  check('no format: neither field', !('system' in none.body) && !('output_config' in none.body));
}

// ─────────────────────────────────────────────────────────────
header('a cut-off JSON answer is resumed without the setting: held to it, the model starts the object over');
for (const [name, format] of [['JSON mode', { type: 'json_object' }], ['not strict', flatFormat()], ['strict', flatFormat(true)]]) {
  const resumed = (extra, partial) => buildResumeBody('anthropic', responses(format, extra).body, 'm', partial);
  const kept = resumed({ instructions: 'Be kind.' }, '{"x":');
  check(`${name}: only the client's instructions are left`, /^("Be kind\."|\[\{"type":"text","text":"Be kind\."\}\])$/.test(JSON.stringify(kept.system)) && !('output_config' in kept), kept);
  check(`${name}: no instructions, no system prompt`, !('system' in resumed({}, '{"x":')));
  const whole = resumed({}, '');
  check(`${name}: an answer that starts over keeps it`, 'system' in whole || 'output_config' in whole, whole);
}
check('a system prompt that quotes the instruction is left alone', buildResumeBody('anthropic', { messages: [], system: `${JSON_MODE} Then be kind.` }, 'm', '{').system === `${JSON_MODE} Then be kind.`);

// ─────────────────────────────────────────────────────────────
header('the Claude Code request keeps the client\'s output_config.format');
const build = (model, output_config, opts = {}) => buildCCRequest(
  { model, messages: [{ role: 'user', content: 'hi' }], ...(output_config === undefined ? {} : { output_config }) },
  'test-billing-tag', { type: 'ephemeral' }, { deviceId: 'd1', accountUuid: 'a1', sessionId: 's1' }, opts).body;
{
  const r = build('claude-sonnet-5-5', { format: enforced, effort: 'low' });
  check('format and effort both go out', same(r.output_config, { effort: 'low', format: enforced }), r.output_config);
  const skipped = build('claude-sonnet-5-5', { format: enforced }, { skipFields: new Set(['output_config']) });
  check('skipFields drops dario\'s effort, not the format', same(skipped.output_config, { format: enforced }), skipped.output_config);
  check('Haiku gets the format alone', same(build('claude-haiku-5-5', { format: enforced }).output_config, { format: enforced }));
  check('Haiku without a format gets no output_config', build('claude-haiku-5-5').output_config === undefined);
  for (const oc of [undefined, null, {}, { format: null }]) {
    check(`${JSON.stringify(oc)} makes up no format`, !('format' in build('claude-sonnet-5-5', oc).output_config));
  }
}

// ─────────────────────────────────────────────────────────────
header('through the proxy');
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const ANSWER = '{"x":"y"}';
const REFUSAL = "output_config.format.schema: For 'object' type, 'additionalProperties' must be explicitly set to false";
let sent = [];
let refuse = false;
await startProxy({
  port: PORT,
  host: '127.0.0.1',
  upstreamApiKey: 'sk-ant-test-not-a-real-key',
  noClaudeAuth: true,
  fetchImpl: async (_url, init) => {
    const body = init?.body ? JSON.parse(Buffer.from(init.body).toString('utf8')) : {};
    if (!body.messages) return new Response('{}', { headers: { 'content-type': 'application/json' } });
    sent.push(body);
    const answer = refuse
      ? { type: 'error', error: { type: 'invalid_request_error', message: REFUSAL } }
      : { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: ANSWER }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    return new Response(JSON.stringify(answer), { status: refuse ? 400 : 200, headers: { 'content-type': 'application/json' } });
  },
  noLiveCapture: true,
});
for (let i = 0; i < 50; i++) {
  try { await fetch(`${BASE}/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
}
const ask = async (path, body) => {
  sent = [];
  const res = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'dario' }, body: JSON.stringify({ model: 'claude-sonnet-5-5', ...body }) });
  return { status: res.status, text: await res.text(), up: sent[0], calls: sent.length };
};
const messages = [{ role: 'user', content: 'hi' }];
const systemText = (b) => b.system.map((s) => s.text).join('\n');
{
  const c = await ask('/v1/chat/completions', { messages, response_format: chatFormat(true) });
  check('chat, strict: the schema reaches Claude', same(c.up?.output_config?.format, enforced), c.up?.output_config);
  check('chat, strict: effort goes with it', typeof c.up?.output_config?.effort === 'string');
  check('chat, strict: the client gets the JSON', JSON.parse(c.text).choices[0].message.content === ANSWER, c.text);
  const j = await ask('/v1/chat/completions', { messages, response_format: { type: 'json_object' } });
  check('chat, JSON mode: the instruction reaches Claude', systemText(j.up).includes('Answer with one JSON object'));
  check('chat, JSON mode: no format does', !('format' in j.up.output_config));
  // dario takes other tools' names, `cursor` among them, out of a client's system prompt.
  const page = { type: 'object', properties: { cursor: { type: 'string' }, items: { type: 'array' } }, required: ['cursor'] };
  const asked = { role: 'system', content: 'You run inside cursor today.' };
  const l = await ask('/v1/chat/completions', { messages: [asked, ...messages], response_format: { type: 'json_schema', json_schema: { name: 'page', schema: page } } });
  check('chat, not strict: the schema reaches Claude whole', systemText(l.up).endsWith(`\n${JSON.stringify(page)}`), systemText(l.up).slice(-200));
  check('chat, not strict: the client\'s own prompt is still scrubbed', systemText(l.up).includes('You run inside  today.'));
  const lr = await ask('/v1/responses', { input: 'hi', text: { format: { type: 'json_schema', name: 'page', schema: page } } });
  check('responses, not strict: the schema reaches Claude whole', systemText(lr.up).endsWith(`\n${JSON.stringify(page)}`), systemText(lr.up).slice(-200));
  const m = await ask('/v1/messages', { messages, max_tokens: 50, output_config: { format: enforced } });
  check('messages: the schema reaches Claude', same(m.up?.output_config?.format, enforced), m.up?.output_config);
  const r = await ask('/v1/responses', { input: 'hi', text: { format: flatFormat(true) } });
  check('responses, strict: the schema reaches Claude', same(r.up?.output_config?.format, enforced), r.up?.output_config);
  refuse = true;
  const bad = await ask('/v1/chat/completions', { messages, response_format: chatFormat(true) });
  check('a schema Claude refuses: the client gets the 400 and its reason', bad.status === 400 && bad.text.includes('additionalProperties'), bad);
  check('a schema Claude refuses: it is not sent again', bad.calls === 1, bad.calls);
}

// ─────────────────────────────────────────────────────────────
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
