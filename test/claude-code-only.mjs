#!/usr/bin/env node
// dario#2039: Claude Code clients only. With --claude-code-only (or
// DARIO_CLAUDE_CODE_ONLY=1, or a named key created with --claude-code-only),
// a model request that carries no Claude Code billing line in its first system
// block is refused with 403 and `x-dario-upstream-rejection: claude_code_only`,
// in its own wire shape, before anything goes upstream. Claude Code's own
// requests (main loop, sub-agent, custom agent) are served; count_tokens and
// the non-model routes are untouched; with the guard off nothing changes.
//
// Hermetic: real proxies on loopback, HOME in a mkdtemp'd dir with one pool
// seat and a keys file, fetchImpl for Anthropic.

import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const OFF_PORT = await freePort();
const ON_PORT = await freePort();
const ENV_PORT = await freePort();
const KEY_PORT = await freePort();

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-cc-only-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
delete process.env.ANTHROPIC_UPSTREAM_API_KEY;
delete process.env.DARIO_CREDITS_API_KEY;
delete process.env.DARIO_API_KEY;
delete process.env.DARIO_CLAUDE_CODE_ONLY;

await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-access-token', refreshToken: 'claude-refresh-token',
  expiresAt: Date.now() + 6 * 3_600_000, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));

const { carriesCCBillingLine } = await import('../dist/cc-template.js');
const { claudeCodeOnlyRefusal, claudeCodeOnlyFromEnv, isClaudeCodeQuotaProbe } = await import('../dist/claude-code-only.js');
const { createKey, emptyKeysFile, writeKeysFile, parseKeysFile, publicKey, setKeyClaudeCodeOnly } = await import('../dist/keys.js');
const { startProxy } = await import('../dist/proxy.js');

const CLI_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude.";
const BILLING = 'x-anthropic-billing-header: cc_version=2.1.346.721; cc_entrypoint=cli;';
const ccBody = (second) => ({
  model: 'claude-sonnet-5', max_tokens: 16,
  system: [{ type: 'text', text: BILLING }, { type: 'text', text: second }],
  messages: [{ role: 'user', content: 'ping' }],
});
const MAIN = ccBody(CLI_IDENTITY);
const SUBAGENT = ccBody("You are an agent for Claude Code, Anthropic's official CLI for Claude. Given the user's message, use the tools available.");
const CUSTOM_AGENT = ccBody('You review pull requests for the payments team. Be terse.');
const SDK = { model: 'claude-sonnet-5', max_tokens: 16, system: 'You are a helpful assistant.', messages: [{ role: 'user', content: 'ping' }] };
// Claude Code's quota probe, sent once per interactive start without a billing
// line (seen from a live Claude Code 2.1.346). The metadata here is a stand-in.
const PROBE = { model: 'claude-sonnet-5', max_tokens: 1, messages: [{ role: 'user', content: 'quota' }], metadata: { user_id: 'test-user' } };
const NEAR_MISSES = [
  ['max_tokens 2', { ...PROBE, max_tokens: 2 }],
  ['content "quota!"', { ...PROBE, messages: [{ role: 'user', content: 'quota!' }] }],
  ['a system block present', { ...PROBE, system: [{ type: 'text', text: 'You are a helpful assistant.' }] }],
  ['tools present', { ...PROBE, tools: [{ name: 'run', description: 'run a command', input_schema: { type: 'object', properties: {} } }] }],
];
const SDK_ARRAY = { model: 'claude-sonnet-5', max_tokens: 16, system: [{ type: 'text', text: CLI_IDENTITY }], messages: [{ role: 'user', content: 'ping' }] };

// ── the pure pieces ──
header('recognition and verdict');
{
  check('CC main loop carries the billing line', carriesCCBillingLine(MAIN));
  check('custom agent carries it (no CC opener at system[1])', carriesCCBillingLine(CUSTOM_AGENT));
  check('plain SDK body does not', !carriesCCBillingLine(SDK));
  check('CC identity without the billing line does not', !carriesCCBillingLine(SDK_ARRAY));
  check('null / no system does not', !carriesCCBillingLine(null) && !carriesCCBillingLine({ messages: [] }));
  check('guard off: no refusal', claudeCodeOnlyRefusal(SDK, { proxyOn: false }) === null);
  check('proxy guard: SDK refused', typeof claudeCodeOnlyRefusal(SDK, { proxyOn: true }) === 'string');
  check('proxy guard: CC served', claudeCodeOnlyRefusal(MAIN, { proxyOn: true }) === null);
  check('proxy guard: count_tokens exempt', claudeCodeOnlyRefusal(SDK, { proxyOn: true, countTokens: true }) === null);
  const keyMsg = claudeCodeOnlyRefusal(SDK, { proxyOn: false, keyName: 'cc' });
  check('key guard: message names the key and the off switch', typeof keyMsg === 'string' && keyMsg.includes('key "cc"') && keyMsg.includes('dario keys claude-code-only cc off'), keyMsg);
  const proxyMsg = claudeCodeOnlyRefusal(SDK, { proxyOn: true, keyName: 'cc' });
  check('proxy guard wins the message when both are on', proxyMsg.includes('--claude-code-only') && proxyMsg.includes('DARIO_CLAUDE_CODE_ONLY'), proxyMsg);
  check('env: 1/true/yes/on', ['1', 'true', 'YES', 'on'].every((v) => claudeCodeOnlyFromEnv({ DARIO_CLAUDE_CODE_ONLY: v })));
  check('env: unset / 0 / off are off', !claudeCodeOnlyFromEnv({}) && !claudeCodeOnlyFromEnv({ DARIO_CLAUDE_CODE_ONLY: '0' }) && !claudeCodeOnlyFromEnv({ DARIO_CLAUDE_CODE_ONLY: 'off' }));
}

header('quota probe: exempt, exactly');
{
  check('the probe matches', isClaudeCodeQuotaProbe(PROBE));
  const { metadata, ...bare } = PROBE;
  check('without metadata too', isClaudeCodeQuotaProbe(bare));
  const misses = [
    ...NEAR_MISSES,
    ['a string system', { ...PROBE, system: 'x' }],
    ['two messages', { ...PROBE, messages: [{ role: 'user', content: 'quota' }, { role: 'user', content: 'quota' }] }],
    ['content as a text block', { ...PROBE, messages: [{ role: 'user', content: [{ type: 'text', text: 'quota' }] }] }],
    ['an assistant message', { ...PROBE, messages: [{ role: 'assistant', content: 'quota' }] }],
    ['an extra message field', { ...PROBE, messages: [{ role: 'user', content: 'quota', cache_control: { type: 'ephemeral' } }] }],
    ['an extra top-level key', { ...PROBE, stream: true }],
    ['thinking', { ...PROBE, thinking: { type: 'enabled', budget_tokens: 1024 } }],
    ['max_tokens "1"', { ...PROBE, max_tokens: '1' }],
    ['no model', { max_tokens: 1, messages: PROBE.messages }],
    ['metadata not an object', { ...PROBE, metadata: 'x' }],
  ];
  for (const [name, body] of misses) check(`not the probe: ${name}`, !isClaudeCodeQuotaProbe(body));
  check('null / array are not the probe', !isClaudeCodeQuotaProbe(null) && !isClaudeCodeQuotaProbe([]));
  check('proxy guard serves the probe', claudeCodeOnlyRefusal(PROBE, { proxyOn: true }) === null);
  check('key guard serves the probe', claudeCodeOnlyRefusal(PROBE, { proxyOn: false, keyName: 'cc' }) === null);
  check('proxy guard refuses every near miss', NEAR_MISSES.every(([, b]) => typeof claudeCodeOnlyRefusal(b, { proxyOn: true }) === 'string'));
  check('key guard refuses every near miss', NEAR_MISSES.every(([, b]) => typeof claudeCodeOnlyRefusal(b, { proxyOn: false, keyName: 'cc' }) === 'string'));
}

header('keys file: the per-key flag');
{
  const file = emptyKeysFile();
  const a = createKey(file, 'a', { claudeCodeOnly: true });
  const b = createKey(file, 'b');
  check('createKey sets it', a.record.claudeCodeOnly === true && b.record.claudeCodeOnly === undefined);
  check('publicKey shows claude_code_only', publicKey(a.record).claude_code_only === true && publicKey(b.record).claude_code_only === false);
  const round = parseKeysFile(JSON.stringify(file));
  check('survives a round trip', round.keys.find((k) => k.name === 'a')?.claudeCodeOnly === true && round.keys.find((k) => k.name === 'b')?.claudeCodeOnly === undefined);
  const truthy = parseKeysFile(JSON.stringify({ ...file, keys: file.keys.map((k) => k.name === 'b' ? { ...k, claudeCodeOnly: 'yes' } : k) }));
  check('only a real true arms it', truthy.keys.find((k) => k.name === 'b')?.claudeCodeOnly === undefined);
  check('setter turns it on and off', setKeyClaudeCodeOnly(file, 'b', true)?.claudeCodeOnly === true && setKeyClaudeCodeOnly(file, 'b', false)?.claudeCodeOnly === undefined);
  check('setter: unknown key → null', setKeyClaudeCodeOnly(file, 'nobody', true) === null);
}

// ── fake Anthropic ──
const anthropic = { calls: 0 };
const fakeFetch = async (url) => {
  const target = String(url);
  if (target.includes('/v1/models')) {
    return new Response(JSON.stringify({ data: ['claude-sonnet-5', 'claude-haiku-4-5'].map((id) => ({ id, type: 'model' })) }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  if (!target.includes('/v1/messages')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  anthropic.calls++;
  if (target.includes('/count_tokens')) {
    return new Response(JSON.stringify({ input_tokens: 3 }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response(JSON.stringify({
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5',
    content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};

const keysFile = emptyKeysFile();
const ccKey = createKey(keysFile, 'cc', { claudeCodeOnly: true }).secret;
const otherKey = createKey(keysFile, 'other').secret;
const keysPath = join(tmpHome, '.dario', 'keys.json');
writeKeysFile(keysPath, keysFile);

const common = { host: '127.0.0.1', verbose: false, noLiveCapture: true, fetchImpl: fakeFetch, keysPath };
await startProxy({ ...common, port: OFF_PORT });
await startProxy({ ...common, port: ON_PORT, claudeCodeOnly: true });
process.env.DARIO_CLAUDE_CODE_ONLY = '1';
await startProxy({ ...common, port: ENV_PORT });
delete process.env.DARIO_CLAUDE_CODE_ONLY;
await startProxy({ ...common, port: KEY_PORT });
for (const port of [OFF_PORT, ON_PORT, ENV_PORT, KEY_PORT]) {
  for (let i = 0; i < 50; i++) {
    try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); }
  }
}

const post = async (port, path, body, key) => {
  const headers = { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' };
  if (key) headers['x-api-key'] = key;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* the checks report it */ }
  return { status: res.status, marker: res.headers.get('x-dario-upstream-rejection'), json, text };
};
const refused = (r) => r.status === 403 && r.marker === 'claude_code_only';
const show = (r) => `${r.status} ${r.marker} ${r.text.slice(0, 200)}`;
const served = async (name, port, path, body, key) => {
  const before = anthropic.calls;
  const r = await post(port, path, body, key);
  check(`${name} → 200`, r.status === 200 && r.marker === null, show(r));
  check(`${name} went upstream`, anthropic.calls === before + 1, `calls ${before} → ${anthropic.calls}`);
};

header('guard off: nothing changes');
{
  await served('plain SDK request', OFF_PORT, '/v1/messages', SDK);
  await served('Claude Code request', OFF_PORT, '/v1/messages', MAIN);
}

header('--claude-code-only: Claude Code is served');
{
  await served('main loop', ON_PORT, '/v1/messages', MAIN);
  await served('sub-agent', ON_PORT, '/v1/messages', SUBAGENT);
  await served('custom agent', ON_PORT, '/v1/messages', CUSTOM_AGENT);
}

header('--claude-code-only: other clients are refused, nothing upstream');
{
  const before = anthropic.calls;
  const r = await post(ON_PORT, '/v1/messages', SDK);
  check('plain SDK request → 403 with the marker', refused(r), show(r));
  check('Anthropic shape: {type:"error", error:{type:"permission_error", message}}',
    r.json?.type === 'error' && r.json?.error?.type === 'permission_error' && typeof r.json?.error?.message === 'string', r.text.slice(0, 200));
  const msg = r.json?.error?.message ?? '';
  check('message says what was refused and why', msg.includes('accepts only Claude Code requests') && msg.includes('billing line'), msg);
  check('message says how to turn it off', msg.includes('--claude-code-only') && msg.includes('DARIO_CLAUDE_CODE_ONLY') && msg.includes('claudeCodeOnly'), msg);
  const id = await post(ON_PORT, '/v1/messages', SDK_ARRAY);
  check('CC identity text without the billing line → 403', refused(id), show(id));
  const o = await post(ON_PORT, '/v1/chat/completions', { model: 'claude-sonnet-5', messages: [{ role: 'user', content: 'ping' }] });
  check('/v1/chat/completions → 403 with the marker', refused(o), show(o));
  check('OpenAI shape: {error:{message, type, code}}',
    typeof o.json?.error?.message === 'string' && o.json?.error?.type === 'permission_error' && o.json?.error?.code === 'claude_code_only', o.text.slice(0, 200));
  const rs = await post(ON_PORT, '/v1/responses', { model: 'claude-sonnet-5', input: 'ping' });
  check('/v1/responses → 403', rs.status === 403, show(rs));
  check('nothing went upstream', anthropic.calls === before, `calls ${before} → ${anthropic.calls}`);
}

header('--claude-code-only: exemptions');
{
  await served('count_tokens from a plain client', ON_PORT, '/v1/messages/count_tokens', { model: 'claude-sonnet-5', messages: [{ role: 'user', content: 'ping' }] });
  const h = await fetch(`http://127.0.0.1:${ON_PORT}/health`);
  check('/health unaffected', h.status === 200, String(h.status));
  const a = await fetch(`http://127.0.0.1:${ON_PORT}/accounts`);
  check('/accounts unaffected', a.status === 200, String(a.status));
}

header('--claude-code-only: the quota probe is served, its near misses are not');
{
  await served('quota probe', ON_PORT, '/v1/messages', PROBE);
  const before = anthropic.calls;
  for (const [name, body] of NEAR_MISSES) {
    const r = await post(ON_PORT, '/v1/messages', body);
    check(`${name} → 403`, refused(r), show(r));
  }
  check('no near miss went upstream', anthropic.calls === before, `calls ${before} → ${anthropic.calls}`);
}

header('DARIO_CLAUDE_CODE_ONLY=1 turns it on');
{
  const r = await post(ENV_PORT, '/v1/messages', SDK);
  check('plain SDK request → 403', refused(r), show(r));
  await served('Claude Code request', ENV_PORT, '/v1/messages', MAIN);
}

header('per key: only the key that carries it');
{
  const before = anthropic.calls;
  const r = await post(KEY_PORT, '/v1/messages', SDK, ccKey);
  check('cc key + plain SDK request → 403', refused(r), show(r));
  const msg = r.json?.error?.message ?? '';
  check('message names the key and its off switch', msg.includes('key "cc"') && msg.includes('dario keys claude-code-only cc off'), msg);
  check('nothing went upstream', anthropic.calls === before, `calls ${before} → ${anthropic.calls}`);
  await served('cc key + Claude Code request', KEY_PORT, '/v1/messages', MAIN, ccKey);
  await served('other key + plain SDK request', KEY_PORT, '/v1/messages', SDK, otherKey);
  await served('no key + plain SDK request (loopback, no root key)', KEY_PORT, '/v1/messages', SDK);
  await served('cc key + quota probe', KEY_PORT, '/v1/messages', PROBE, ccKey);
  const beforeMiss = anthropic.calls;
  for (const [name, body] of NEAR_MISSES) {
    const r = await post(KEY_PORT, '/v1/messages', body, ccKey);
    check(`cc key + ${name} → 403`, refused(r), show(r));
  }
  check('no near miss went upstream on the key', anthropic.calls === beforeMiss, `calls ${beforeMiss} → ${anthropic.calls}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
