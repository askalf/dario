// A named key's model list holds for every model a request names, not only its own `model`,
// and a named key cannot lift an overage halt.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

let pass = 0, fail = 0;
const print = process.stdout.write.bind(process.stdout);
const check = (name, cond, detail) => {
  if (cond) { print(`  OK ${name}\n`); pass++; }
  else { print(`  FAIL ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 500)}\n`); fail++; }
};
const home = mkdtempSync(join(tmpdir(), 'dario-key-models-'));
const ROOT = 'root-secret-for-the-model-list-test';
Object.assign(process.env, { HOME: home, USERPROFILE: home, DARIO_API_KEY: ROOT, DARIO_IGNORE_CC_CREDENTIALS: '1' });
for (const k of ['DARIO_KEYS', 'DARIO_KEYS_PATH', 'DARIO_LEDGER', 'DARIO_LEDGER_PATH']) delete process.env[k];

let backendBodies = [];
const backend = createServer(async (req, res) => {
  let b = ''; for await (const c of req) b += c;
  backendBodies.push(JSON.parse(b));
  res.setHeader('content-type', 'application/json');
  res.end('{"id":"c","object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}');
});
await new Promise((r) => backend.listen(0, '127.0.0.1', r));
const dario = join(home, '.dario');
mkdirSync(join(dario, 'backends'), { recursive: true });
writeFileSync(join(dario, 'backends', 'router.json'), JSON.stringify({ provider: 'openai', name: 'router', apiKey: 'k', baseUrl: `http://127.0.0.1:${backend.address().port}/v1` }));

mkdirSync(join(dario, 'accounts'), { recursive: true });
writeFileSync(join(dario, 'accounts', 'one.json'), JSON.stringify({ alias: 'one', accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 6 * 3_600_000, scopes: ['user:inference'], deviceId: 'd', accountUuid: 'u' }));

const { startProxy, modelsNamedIn } = await import('../dist/proxy.js');
const { createKey, emptyKeysFile } = await import('../dist/keys.js');
const file = emptyKeysFile();
const limited = createKey(file, 'limited', { models: ['claude-sonnet-5', 'gpt-4o'] }).secret;
const open = createKey(file, 'open', {}).secret;
writeFileSync(join(dario, 'keys.json'), JSON.stringify(file));

let claude = [];
let claim = 'five_hour';
const fetchImpl = async (_url, init) => {
  const body = init?.body ? JSON.parse(Buffer.from(init.body).toString('utf8')) : {};
  if (!body.messages) return new Response('{"data":[]}', { headers: { 'content-type': 'application/json' } });
  claude.push(body);
  return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json', 'anthropic-ratelimit-unified-representative-claim': claim } });
};
for (const m of ['log', 'warn', 'error']) console[m] = () => {};
const port = await freePort();
await startProxy({ host: '127.0.0.1', port, noLiveCapture: true, pacingMinMs: 0, pacingJitterMs: 0, fetchImpl });
const send = async (path, key, body, method = 'POST') => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
};
const messages = [{ role: 'user', content: 'hi' }];
const advisor = (model) => ({ model: 'claude-sonnet-5', max_tokens: 50, messages, tools: [{ type: 'advisor_20260301', name: 'advisor', model }] });

print('\n=== the advisor tool ===\n');
let r = await send('/v1/messages', limited, advisor('claude-opus-5-6'));
check('a model outside the list is refused, and named', r.status === 403 && r.body.error.message.includes('claude-opus-5-6') && claude.length === 0, r);
r = await send('/v1/messages', limited, advisor('claude-sonnet-5'));
check('one on the list is served', r.status === 200 && claude.length === 1, r);
r = await send('/v1/messages', open, advisor('claude-opus-5-6'));
check('a key with no list is served', r.status === 200 && claude.length === 2, r);

print('\n=== a list of models for the backend to choose from ===\n');
for (const extra of [
  { models: ['gpt-4o', 'gpt-5.5-pro'] }, { fallbacks: ['gpt-5.5-pro'] }, { fallbacks: [{ model: 'gpt-5.5-pro' }] },
  // LiteLLM: a model group and what replaces it.
  { fallbacks: [{ 'gpt-4o': ['gpt-5.5-pro'] }] }, { context_window_fallbacks: [{ 'gpt-4o': ['gpt-5.5-pro'] }] },
  // A choice that cannot be read.
  { fallbacks: [{}] }, { fallbacks: [7] }, { models: { a: { b: { c: { d: { e: 'gpt-4o' } } } } } },
]) {
  r = await send('/v1/chat/completions', limited, { model: 'gpt-4o', messages, ...extra });
  check(`refused: ${JSON.stringify(extra)}`, r.status === 403 && r.body.error.code === 'model_not_allowed' && backendBodies.length === 0, r);
}
r = await send('/v1/chat/completions', limited, { model: 'gpt-4o', messages, models: ['gpt-4o'] });
check('a list of allowed models is served as sent', r.status === 200 && backendBodies.length === 1 && backendBodies[0].models[0] === 'gpt-4o', r);

r = await send('/v1/chat/completions', limited, { model: 'gpt-4o', messages, fallbacks: [{ 'gpt-4o': ['claude-sonnet-5'] }] });
check('so is a group mapping of allowed models', r.status === 200 && backendBodies.length === 2, r);
r = await send('/v1/chat/completions', open, { model: 'gpt-4o', messages, fallbacks: [{}] });
check('a key with no list is not held to any of this', r.status === 200 && backendBodies.length === 3, r);
r = await send('/v1/chat/completions', limited, { model: 'gpt-4o', messages, tools: [{ type: { toString: 1, valueOf: 1 } }] });
check('a malformed tool is the backend\'s to judge', r.status === 200 && backendBodies.length === 4, r);

print('\n=== what counts as a model named ===\n');
check('a tool that only looks like it', modelsNamedIn({ model: 'a', tools: [{ name: 'advisor', model: 'b' }, null, 'x'] }, false).join() === 'a');
check('`models` and `fallbacks` only on the OpenAI shape', modelsNamedIn({ model: 'a', models: ['b'], fallbacks: ['c'] }, false).join() === 'a');
check('no model at all is still one to judge', modelsNamedIn({}, true).join() === '' && modelsNamedIn({}, true).length === 1);

print('\n=== an overage halt ===\n');
claim = 'overage';
await send('/v1/messages', open, { model: 'claude-sonnet-5', max_tokens: 50, messages });
const halted = async () => (await send('/admin/resume', limited, null, 'GET')).body.halted;
check('is on, and a named key can read it', await halted() === true);
for (const [name, key] of [['a limited key', limited], ['a key with no limits', open]]) {
  r = await send('/admin/resume', key);
  check(`${name} cannot lift it`, r.status === 403 && await halted() === true, r);
}
r = await send('/admin/resume', ROOT);
check('the proxy\'s own key can', r.status === 200 && r.body.wasHalted === true && await halted() === false, r);

backend.close();
rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
print(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
