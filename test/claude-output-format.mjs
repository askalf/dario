#!/usr/bin/env node
// Structured output on a Claude model. A strict JSON schema reaches
// `output_config.format`, which Claude enforces; a chat or Responses schema without `strict` and
// JSON mode become an instruction after the client's system prompt. Checked as
// functions, then through the proxy against a scripted Claude, on the three
// routes a client can ask on.

import { anthropicToResponsesRequest } from '../dist/anthropic-responses-translate.js';
import { applyClaudeFormat, claudeFormat, toOutputFormat } from '../dist/claude-output-format.js';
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
header('what each setting becomes');
const bestEffort = { type: 'json_schema', strict: false, schema };
const strictSchema = { type: 'json_schema', strict: true, schema };
for (const [shape, format] of [['chat', chatFormat], ['responses', flatFormat]]) {
  check(`${shape}: a strict schema says so`, same(toOutputFormat(format(true)), strictSchema), toOutputFormat(format(true)));
  for (const strict of [false, undefined, null]) {
    check(`${shape}: strict ${strict} is best effort`, same(toOutputFormat(format(strict)), bestEffort), toOutputFormat(format(strict)));
  }
}
for (const plain of [undefined, null, 'json', {}, { type: 'text' }]) {
  check(`${JSON.stringify(plain)} adds nothing`, toOutputFormat(plain) === undefined);
}
for (const other of [{ type: 'json_object' }, { type: 'grammar', grammar: 'g' }]) {
  check(`${other.type} stays as it is`, same(toOutputFormat(other), other));
}
check('a schema format without its schema does not throw', toOutputFormat({ type: 'json_schema', json_schema: null }).schema === undefined);

const { instruction: JSON_MODE } = claudeFormat({ type: 'json_object' });
const { instruction: LOOSE } = claudeFormat(bestEffort);
check('Claude enforces a schema', same(claudeFormat(enforced), { format: enforced }));
check('a strict schema goes to Claude without `strict`', same(claudeFormat(strictSchema), { format: enforced }), claudeFormat(strictSchema));
check('a best effort schema is an instruction that holds it', same(Object.keys(claudeFormat(bestEffort)), ['instruction']) && LOOSE.endsWith(`\n${JSON.stringify(schema)}`), LOOSE);
check('JSON mode is an instruction', same(Object.keys(claudeFormat({ type: 'json_object' })), ['instruction']) && /one JSON object/.test(JSON_MODE), JSON_MODE);
check('no format is nothing', same([claudeFormat(undefined), claudeFormat(null)], [{}, {}]));
check('an unknown type goes as it is', same(claudeFormat({ type: 'grammar' }), { format: { type: 'grammar' } }));

// ─────────────────────────────────────────────────────────────
header('a body that goes out without the Claude Code template');
const thin = (body) => { const b = structuredClone(body); applyClaudeFormat(b); return b; };
for (const [system, want] of [
  [undefined, JSON_MODE],
  ['Be kind.', `Be kind.\n\n${JSON_MODE}`],
  [[{ type: 'text', text: 'Be kind.' }], [{ type: 'text', text: 'Be kind.' }, { type: 'text', text: JSON_MODE }]],
]) {
  const r = thin({ ...(system ? { system } : {}), output_config: { format: { type: 'json_object' }, effort: 'low' } });
  check(`${JSON.stringify(system)}: the instruction follows it, the effort stays`, same(r.system, want) && same(r.output_config, { effort: 'low' }), r);
}
check('an output_config that held only the format is gone', !('output_config' in thin({ output_config: { format: bestEffort } })));
for (const body of [{ system: 'Be kind.', output_config: { format: enforced, effort: 'low' } }, { system: 'Be kind.' }, { output_config: null }]) {
  check(`${JSON.stringify(body).slice(0, 50)} is left alone`, same(thin(body), body), thin(body));
}

// ─────────────────────────────────────────────────────────────
header('the two routes that are translated to a Messages request');
const chat = (response_format, messages = [{ role: 'user', content: 'hi' }]) =>
  openaiToAnthropic({ model: 'claude-sonnet-5-5', messages, response_format }, null);
const responses = (format, extra = {}) => responsesRequestToAnthropic({ model: 'claude-sonnet-5-5', input: 'hi', ...(format ? { text: { format } } : {}), ...extra });
{
  const kind = [{ role: 'system', content: 'Be kind.' }, { role: 'user', content: 'hi' }];
  check('chat: the format is the request\'s output_config.format', same(chat(chatFormat(true)).output_config, { format: strictSchema }));
  check('chat: the client\'s system prompt is untouched', chat(chatFormat(), kind).system === 'Be kind.' && !('system' in chat({ type: 'json_object' })));
  check('chat: no response_format, no output_config', !('output_config' in chat(undefined)));
  const r = responses(flatFormat(true));
  check('responses: the format is the request\'s output_config.format', same(r.body.output_config, { format: strictSchema }));
  check('responses: nothing is reported as dropped', r.warnings.length === 0, r.warnings);
  const json = responses({ type: 'json_object' }, { instructions: 'Be kind.' });
  check('responses: the client\'s instructions are untouched', json.body.system === 'Be kind.' && !('system' in responses({ type: 'json_object' }).body));
  check('responses: no format, no output_config', !('output_config' in responses(null, { text: { verbosity: 'low' } }).body));
}

// ─────────────────────────────────────────────────────────────
header('a cut-off JSON answer is resumed without the setting: held to it, the model starts the object over');
for (const [name, format] of [['JSON mode', { type: 'json_object' }], ['not strict', flatFormat()], ['strict', flatFormat(true)]]) {
  // A client may write dario's own words; they are still the client's.
  const system = `Be kind.\n\n${JSON_MODE}`;
  const body = responses(format, { instructions: system }).body;
  const rest = buildResumeBody('anthropic', body, 'm', '{"x":');
  check(`${name}: the format is gone, the client's instructions are not`, rest.system === system && !('output_config' in rest), rest);
  check(`${name}: an answer that starts over keeps it`, buildResumeBody('anthropic', body, 'm', '').output_config.format !== undefined);
}

// ─────────────────────────────────────────────────────────────
header('the same request on a ChatGPT model');
const onGpt = (format, extra) => anthropicToResponsesRequest(responses(format, extra).body, 'gpt-6.1-terra');
check('a best effort schema is the backend\'s own', same(onGpt(flatFormat()).text, { format: { type: 'json_schema', name: 'response', strict: false, schema } }), onGpt(flatFormat()).text);
check('a strict schema is still strict', same(onGpt(flatFormat(true)).text, { format: { type: 'json_schema', name: 'response', strict: true, schema } }), onGpt(flatFormat(true)).text);
check('JSON mode is the instruction', onGpt({ type: 'json_object' }, { instructions: 'Be kind.' }).instructions === `Be kind.\n\n${JSON_MODE}` && !('text' in onGpt({ type: 'json_object' })));
check('no format adds no instruction', onGpt(null, { instructions: 'Be kind.' }).instructions === 'Be kind.');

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
const PASS_PORT = await freePort();
const PASS_BASE = `http://127.0.0.1:${PASS_PORT}`;
const ANSWER = '{"x":"y"}';
const REFUSAL = "output_config.format.schema: For 'object' type, 'additionalProperties' must be explicitly set to false";
let sent = [];
let refuse = false;
const common = {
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
};
await startProxy({ ...common, port: PORT, noLiveCapture: true });
await startProxy({ ...common, port: PASS_PORT, passthrough: true, noLiveCapture: true });
for (const base of [BASE, PASS_BASE]) for (let i = 0; i < 50; i++) {
  try { await fetch(`${base}/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
}
const ask = async (path, body, base = BASE) => {
  sent = [];
  const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': 'dario' }, body: JSON.stringify({ model: 'claude-sonnet-5-5', ...body }) });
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
  const asked = { role: 'system', content: 'You run inside cursor today. Explain the x-anthropic-billing-header: line.' };
  const l = await ask('/v1/chat/completions', { messages: [asked, ...messages], response_format: { type: 'json_schema', json_schema: { name: 'page', schema: page } } });
  check('chat, not strict: the schema reaches Claude whole', systemText(l.up).endsWith(`\n${JSON.stringify(page)}`), systemText(l.up).slice(-200));
  check('chat, not strict: the client\'s own prompt goes with it, scrubbed as ever', systemText(l.up).includes('You run inside  today. Explain the x-anthropic-billing-header: line.\n\nAnswer with JSON'), systemText(l.up).slice(-400));
  const lr = await ask('/v1/responses', { input: 'hi', text: { format: { type: 'json_schema', name: 'page', schema: page } } });
  check('responses, not strict: the schema reaches Claude whole', systemText(lr.up).endsWith(`\n${JSON.stringify(page)}`), systemText(lr.up).slice(-200));
  const m = await ask('/v1/messages', { messages, max_tokens: 50, output_config: { format: enforced } });
  check('messages: the schema reaches Claude', same(m.up?.output_config?.format, enforced), m.up?.output_config);
  const r = await ask('/v1/responses', { input: 'hi', text: { format: flatFormat(true) } });
  check('responses, strict: the schema reaches Claude', same(r.up?.output_config?.format, enforced), r.up?.output_config);
  for (const [route, body] of [['/v1/chat/completions', { messages, response_format: chatFormat(true) }], ['/v1/responses', { input: 'hi', text: { format: flatFormat(true) } }]]) {
    const ps = await ask(route, body, PASS_BASE);
    check(`--passthrough, ${route}, strict: the schema reaches Claude without \`strict\``, same(ps.up?.output_config?.format, enforced), ps.up?.output_config);
  }
  const pj = await ask('/v1/chat/completions', { messages: [asked, ...messages], response_format: { type: 'json_object' } }, PASS_BASE);
  check('--passthrough, chat, JSON mode: the instruction follows the client\'s own prompt', pj.up?.system === `${asked.content}\n\n${JSON_MODE}` && !('output_config' in pj.up), pj.up);
  const pr = await ask('/v1/responses', { input: 'hi', text: { format: { type: 'json_schema', name: 'page', schema: page } } }, PASS_BASE);
  check('--passthrough, responses, not strict: the schema reaches Claude whole', pr.up?.system?.endsWith(`\n${JSON.stringify(page)}`) && !('output_config' in pr.up), pr.up);
  refuse = true;
  const bad = await ask('/v1/chat/completions', { messages, response_format: chatFormat(true) });
  check('a schema Claude refuses: the client gets the 400 and its reason', bad.status === 400 && bad.text.includes('additionalProperties'), bad);
  check('a schema Claude refuses: it is not sent again', bad.calls === 1, bad.calls);
}

// ─────────────────────────────────────────────────────────────
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
