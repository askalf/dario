#!/usr/bin/env node
// dario#2039: Claude Code clients only. With --claude-code-only (or
// DARIO_CLAUDE_CODE_ONLY=1, or a named key created with --claude-code-only),
// a model request that carries no Claude Code billing line in its first system
// block is refused with 403 and `x-dario-upstream-rejection: claude_code_only`,
// in its own wire shape, before anything goes upstream. Claude Code's own
// requests (main loop, sub-agent, custom agent) are served; the non-model
// routes are untouched; with the guard off nothing changes.
//
// count_tokens and Claude Code's quota probe pass without the line only on a
// claude-* model that every dispatch decision sends to Anthropic, with no
// fallback and no shadow comparison, and the probe goes upstream with its
// max_tokens 1. A request pinned to a seat with the admin token (`dario
// accounts check`) passes too.
//
// Hermetic: real proxies on loopback, HOME in a mkdtemp'd dir with one pool
// seat, one ChatGPT seat and a keys file, fetchImpl for Anthropic, a local
// stub for the ChatGPT backend that counts every generation it is asked for.

import { createServer } from 'node:http';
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
const OVERRIDE_PORT = await freePort();
const ALIAS_PORT = await freePort();
const CREDITS_PORT = await freePort();
const PIN_PORT = await freePort();
const PASS_PORT = await freePort();
const CODEX_PORT = await freePort();
const ADMIN_TOKEN = 'admin-token-for-the-test';
// The ChatGPT seat lists a GPT model and, to reach the routing decision, one claude-* name.
const CODEX_SLUGS = ['gpt-5.6-sol', 'claude-codex-listed'];
const codex = { responses: 0 };
const codexStub = createServer((req, res) => {
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: CODEX_SLUGS.map((slug) => ({ slug, visibility: 'list' })) }));
    return;
  }
  if (req.url.startsWith('/responses')) {
    req.on('data', () => {});
    req.on('end', () => {
      codex.responses++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"response.created","response":{"id":"resp_1"}}\n\n');
      res.write('data: {"type":"response.output_text.delta","delta":"hi from codex"}\n\n');
      res.write('data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
      res.end();
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-cc-only-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
delete process.env.ANTHROPIC_UPSTREAM_API_KEY;
delete process.env.DARIO_CREDITS_API_KEY;
delete process.env.DARIO_API_KEY;
delete process.env.DARIO_CLAUDE_CODE_ONLY;
delete process.env.DARIO_ADMIN;
delete process.env.DARIO_ADMIN_TOKEN;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;

await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-access-token', refreshToken: 'claude-refresh-token',
  expiresAt: Date.now() + 6 * 3_600_000, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'codex-accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'codex-accounts', 'live.json'), JSON.stringify({
  alias: 'live', accessToken: 'codex-access-token', refreshToken: 'codex-refresh-token', expiresAt: Date.now() + 6 * 3_600_000,
}));

const { carriesCCBillingLine } = await import('../dist/cc-template.js');
const { claudeCodeOnlyVerdict, claudeCodeOnlyFromEnv, isClaudeCodeQuotaProbe } = await import('../dist/claude-code-only.js');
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
const COUNT = { model: 'claude-sonnet-5', messages: [{ role: 'user', content: 'ping' }] };
const SDK_ARRAY = { model: 'claude-sonnet-5', max_tokens: 16, system: [{ type: 'text', text: CLI_IDENTITY }], messages: [{ role: 'user', content: 'ping' }] };

// ── the pure pieces ──
header('recognition and verdict');
{
  check('CC main loop carries the billing line', carriesCCBillingLine(MAIN));
  check('custom agent carries it (no CC opener at system[1])', carriesCCBillingLine(CUSTOM_AGENT));
  check('plain SDK body does not', !carriesCCBillingLine(SDK));
  check('CC identity without the billing line does not', !carriesCCBillingLine(SDK_ARRAY));
  check('null / no system does not', !carriesCCBillingLine(null) && !carriesCCBillingLine({ messages: [] }));
  const v = (body, o) => claudeCodeOnlyVerdict(body, { route: 'messages', anthropicBound: true, ...o });
  const refusal = (body, o) => { const r = v(body, o); return r.kind === 'refuse' ? r.message : null; };
  check('guard off: served', v(SDK, { proxyOn: false }).kind === 'serve');
  check('proxy guard: SDK refused', typeof refusal(SDK, { proxyOn: true }) === 'string');
  check('proxy guard: CC served', v(MAIN, { proxyOn: true }).kind === 'serve');
  check('proxy guard: CC served on any route, any model', v(MAIN, { proxyOn: true, route: 'other', anthropicBound: false }).kind === 'serve');
  const ct = v(SDK, { proxyOn: true, route: 'count_tokens' });
  check('proxy guard: count_tokens bound for Anthropic is exempt', ct.kind === 'exempt' && ct.exemption === 'count_tokens', JSON.stringify(ct));
  const ctElsewhere = refusal(SDK, { proxyOn: true, route: 'count_tokens', anthropicBound: false });
  check('proxy guard: count_tokens bound elsewhere is refused, and says why',
    typeof ctElsewhere === 'string' && ctElsewhere.includes('passes without one only for a claude-* model dario sends to Anthropic as written'), ctElsewhere);
  check('proxy guard: SDK on another route is refused', typeof refusal(SDK, { proxyOn: true, route: 'other' }) === 'string');
  const pinned = v(SDK, { proxyOn: true, route: 'other', anthropicBound: false, seatPinned: true });
  check('proxy guard: a seat-pinned request is exempt', pinned.kind === 'exempt' && pinned.exemption === 'seat_pin', JSON.stringify(pinned));
  const keyMsg = refusal(SDK, { proxyOn: false, keyName: 'cc' });
  check('key guard: message names the key and the off switch', typeof keyMsg === 'string' && keyMsg.includes('key "cc"') && keyMsg.includes('dario keys claude-code-only cc off'), keyMsg);
  check('key guard: a plain refusal does not mention the exemptions', !keyMsg.includes('quota probe'), keyMsg);
  const proxyMsg = refusal(SDK, { proxyOn: true, keyName: 'cc' });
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
  const v = (body, o) => claudeCodeOnlyVerdict(body, { route: 'messages', anthropicBound: true, ...o });
  const refusal = (body, o) => { const r = v(body, o); return r.kind === 'refuse' ? r.message : null; };
  const probe = v(PROBE, { proxyOn: true });
  check('proxy guard: the probe on /v1/messages bound for Anthropic is exempt', probe.kind === 'exempt' && probe.exemption === 'quota_probe', JSON.stringify(probe));
  check('key guard: likewise', v(PROBE, { proxyOn: false, keyName: 'cc' }).kind === 'exempt');
  const probeElsewhere = refusal(PROBE, { proxyOn: true, anthropicBound: false });
  check('the probe bound elsewhere is refused, and says why', typeof probeElsewhere === 'string' && probeElsewhere.includes('quota probe'), probeElsewhere);
  check('the probe on another route is refused', typeof refusal(PROBE, { proxyOn: true, route: 'other' }) === 'string');
  check('proxy guard refuses every near miss', NEAR_MISSES.every(([, b]) => typeof refusal(b, { proxyOn: true }) === 'string'));
  check('key guard refuses every near miss', NEAR_MISSES.every(([, b]) => typeof refusal(b, { proxyOn: false, keyName: 'cc' }) === 'string'));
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
// Every model call is recorded as it went upstream: path, headers, body.
const anthropic = { calls: 0, last: null };
const headersOf = (init) => {
  const h = init?.headers;
  const pairs = Array.isArray(h) ? h : h instanceof Headers ? [...h.entries()] : Object.entries(h ?? {});
  return Object.fromEntries(pairs.map(([k, val]) => [String(k).toLowerCase(), String(val)]));
};
const bodyOf = (init) => {
  try { return JSON.parse(typeof init?.body === 'string' ? init.body : Buffer.from(init.body).toString()); } catch { return null; }
};
const fakeFetch = async (url, init) => {
  const target = String(url);
  if (target.includes('/v1/models')) {
    return new Response(JSON.stringify({ data: ['claude-sonnet-5', 'claude-haiku-4-5'].map((id) => ({ id, type: 'model' })) }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  if (!target.includes('/v1/messages')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  anthropic.calls++;
  anthropic.last = { url: target, headers: headersOf(init), body: bodyOf(init) };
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
// --model sends every request to a GPT model; an alias sends claude-sonnet-5 to one.
await startProxy({ ...common, port: OVERRIDE_PORT, claudeCodeOnly: true, model: 'gpt-5.6-sol' });
// Aliases from claude-* names to every provider prefix dispatch honours, and one to claude: itself.
const VIA = ['codex', 'chatgpt', 'openai', 'openrouter', 'groq', 'minimax', 'compat', 'local', 'grok', 'xai', 'antigravity'];
await startProxy({
  ...common, port: ALIAS_PORT, claudeCodeOnly: true,
  modelAliases: {
    'claude-sonnet-5': 'gpt-5.6-sol',
    ...Object.fromEntries(VIA.map((p) => [`claude-via-${p}`, `${p}:claude-example`])),
    'claude-via-claude': 'claude:claude-sonnet-5',
  },
});
await startProxy({ ...common, port: PASS_PORT, claudeCodeOnly: true, passthrough: true });
// The seat always answers 429; the chain names a credits rung, served on its key.
const credits = { calls: 0 };
const seat429 = { calls: 0, last: null };
const creditsFetch = async (url, init) => {
  const target = String(url);
  if (target.includes('/v1/models')) {
    return new Response(JSON.stringify({ data: ['claude-sonnet-5', 'claude-opus-5-5'].map((id) => ({ id, type: 'model' })) }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  if (!target.includes('/v1/messages')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  const h = headersOf(init);
  if (h['x-api-key'] === 'sk-ant-test-credits') {
    credits.calls++;
    return new Response(JSON.stringify({
      id: 'msg_c', type: 'message', role: 'assistant', model: 'claude-opus-5-5',
      content: [{ type: 'text', text: 'hi from credits' }], stop_reason: 'end_turn', stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  seat429.calls++;
  seat429.last = { url: target, body: bodyOf(init) };
  return new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Error' } }), {
    status: 429,
    headers: {
      'content-type': 'application/json', 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-5h-status': 'rejected',
      'anthropic-ratelimit-unified-5h-utilization': '1.0', 'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 3600), 'retry-after': '3600',
    },
  });
};
await startProxy({ ...common, port: CREDITS_PORT, claudeCodeOnly: true, poolFallbackModel: 'credits:claude-opus-5-5', creditsApiKey: 'sk-ant-test-credits', fetchImpl: creditsFetch });
process.env.DARIO_ADMIN = '1';
process.env.DARIO_ADMIN_TOKEN = ADMIN_TOKEN;
await startProxy({ ...common, port: PIN_PORT, claudeCodeOnly: true });
delete process.env.DARIO_ADMIN;
delete process.env.DARIO_ADMIN_TOKEN;
for (const port of [OFF_PORT, ON_PORT, ENV_PORT, KEY_PORT, OVERRIDE_PORT, ALIAS_PORT, CREDITS_PORT, PIN_PORT, PASS_PORT]) {
  for (let i = 0; i < 50; i++) {
    try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); }
  }
}

const post = async (port, path, body, key, extra = {}) => {
  const headers = { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01', ...extra };
  if (key) headers['x-api-key'] = key;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* the checks report it */ }
  return { status: res.status, marker: res.headers.get('x-dario-upstream-rejection'), compare: res.headers.get('x-dario-compare-requested'), json, text };
};
const refused = (r) => r.status === 403 && r.marker === 'claude_code_only';
const show = (r) => `${r.status} ${r.marker} ${r.text.slice(0, 200)}`;
const served = async (name, port, path, body, key, extra) => {
  const before = anthropic.calls;
  const r = await post(port, path, body, key, extra);
  check(`${name} → 200`, r.status === 200 && r.marker === null, show(r));
  check(`${name} went upstream`, anthropic.calls === before + 1, `calls ${before} → ${anthropic.calls}`);
};

header('guard off: nothing changes');
{
  await served('plain SDK request', OFF_PORT, '/v1/messages', SDK);
  await served('Claude Code request', OFF_PORT, '/v1/messages', MAIN);
  await served('quota probe', OFF_PORT, '/v1/messages', PROBE);
  check('the probe is built from the template as before', Array.isArray(anthropic.last?.body?.system), JSON.stringify(anthropic.last?.body).slice(0, 200));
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
  check('/v1/responses → 403 with the marker', refused(rs), show(rs));
  check('Responses shape: {error:{message, type}}, the message readable',
    typeof rs.json?.error?.message === 'string' && rs.json.error.message.includes('accepts only Claude Code requests') && rs.json.error.message.includes('--claude-code-only')
      && typeof rs.json?.error?.type === 'string', rs.text.slice(0, 300));
  check('nothing went upstream', anthropic.calls === before, `calls ${before} → ${anthropic.calls}`);
}

header('--claude-code-only: exemptions');
{
  await served('count_tokens from a plain client', ON_PORT, '/v1/messages/count_tokens', COUNT);
  check('...to Anthropic\'s count_tokens, as written', anthropic.last?.url.includes('/v1/messages/count_tokens') && JSON.stringify(anthropic.last?.body) === JSON.stringify(COUNT), JSON.stringify(anthropic.last));
  const h = await fetch(`http://127.0.0.1:${ON_PORT}/health`);
  check('/health unaffected', h.status === 200, String(h.status));
  const a = await fetch(`http://127.0.0.1:${ON_PORT}/accounts`);
  check('/accounts unaffected', a.status === 200, String(a.status));
}

header('--claude-code-only: the quota probe is served, its near misses are not');
{
  await served('quota probe', ON_PORT, '/v1/messages', PROBE);
  const up = anthropic.last;
  const sent = up?.body ?? {};
  check('upstream: /v1/messages', up?.url.includes('/v1/messages') && !up.url.includes('count_tokens'), up?.url);
  check('upstream body: max_tokens 1', sent.max_tokens === 1, JSON.stringify(sent));
  check('upstream body: the client\'s model and message, nothing added',
    sent.model === 'claude-sonnet-5' && JSON.stringify(sent.messages) === JSON.stringify(PROBE.messages)
      && Object.keys(sent).every((k) => ['model', 'max_tokens', 'messages', 'metadata'].includes(k)), JSON.stringify(sent));
  let uid = null;
  try { uid = JSON.parse(sent.metadata?.user_id); } catch { /* checked below */ }
  check('upstream body: metadata.user_id is the seat\'s identity, not the client\'s',
    uid?.device_id === 'dev-1' && uid?.account_uuid === 'uuid-1' && typeof uid?.session_id === 'string', String(sent.metadata?.user_id));
  check('...and its session id is the session header\'s', uid?.session_id === up?.headers['x-claude-code-session-id'], `${uid?.session_id} vs ${up?.headers['x-claude-code-session-id']}`);
  check('upstream beta: the OAuth flag, not the template set', up?.headers['anthropic-beta'] === 'oauth-2025-04-20', up?.headers['anthropic-beta']);
  const { metadata, ...bare } = PROBE;
  await served('quota probe without metadata', ON_PORT, '/v1/messages', bare);
  let bareUid = null;
  try { bareUid = JSON.parse(anthropic.last?.body?.metadata?.user_id); } catch { /* checked below */ }
  check('...goes up with max_tokens 1 and the seat\'s identity', anthropic.last?.body?.max_tokens === 1 && bareUid?.device_id === 'dev-1', JSON.stringify(anthropic.last?.body));
  const before = anthropic.calls;
  for (const [name, body] of NEAR_MISSES) {
    const r = await post(ON_PORT, '/v1/messages', body);
    check(`${name} → 403`, refused(r), show(r));
  }
  check('no near miss went upstream', anthropic.calls === before, `calls ${before} → ${anthropic.calls}`);
}

header('--claude-code-only: the exemptions hold only on Anthropic');
{
  const before = anthropic.calls;
  const gptCount = { ...COUNT, model: 'gpt-5.6-sol' };
  const cases = [
    ['quota probe on /v1/chat/completions', ON_PORT, '/v1/chat/completions', PROBE],
    ['quota probe naming a GPT model', ON_PORT, '/v1/messages', { ...PROBE, model: 'gpt-5.6-sol' }],
    ['quota probe with a codex: prefix', ON_PORT, '/v1/messages', { ...PROBE, model: 'codex:gpt-5.6-sol' }],
    ['count_tokens naming a GPT model', ON_PORT, '/v1/messages/count_tokens', gptCount],
    ['count_tokens with a codex: prefix', ON_PORT, '/v1/messages/count_tokens', { ...COUNT, model: 'codex:gpt-5.6-sol' }],
    ['quota probe under --model gpt-5.6-sol', OVERRIDE_PORT, '/v1/messages', PROBE],
    ['count_tokens under --model gpt-5.6-sol', OVERRIDE_PORT, '/v1/messages/count_tokens', COUNT],
    ['quota probe whose model an alias sends to GPT', ALIAS_PORT, '/v1/messages', PROBE],
    ['count_tokens whose model an alias sends to GPT', ALIAS_PORT, '/v1/messages/count_tokens', COUNT],
  ];
  for (const [name, port, path, body] of cases) {
    const r = await post(port, path, body);
    check(`${name} → 403`, refused(r), show(r));
  }
  const r = await post(ON_PORT, '/v1/messages/count_tokens', gptCount);
  const msg = r.json?.error?.message ?? '';
  check('the refusal says the exemption is for Anthropic only', msg.includes('only for a claude-* model dario sends to Anthropic as written'), msg);
  check('none went upstream', anthropic.calls === before, `calls ${before} → ${anthropic.calls}`);
}

header('--claude-code-only: held to the provider dispatch picks, not the name');
{
  const before = anthropic.calls;
  const codexBefore = codex.responses;
  // Each alias target names a claude-* model behind a provider prefix: the name
  // reads as Claude, the prefix picks another provider.
  for (const p of VIA) {
    const model = `claude-via-${p}`;
    const probe = await post(ALIAS_PORT, '/v1/messages', { ...PROBE, model });
    check(`quota probe aliased to ${p}:claude-example → 403`, refused(probe), show(probe));
    const ct = await post(ALIAS_PORT, '/v1/messages/count_tokens', { ...COUNT, model });
    check(`count_tokens aliased to ${p}:claude-example → 403`, refused(ct), show(ct));
  }
  check('none of the aliased ones went upstream, to Anthropic or to the ChatGPT seat', anthropic.calls === before && codex.responses === codexBefore,
    `anthropic ${before} → ${anthropic.calls}, codex ${codexBefore} → ${codex.responses}`);
  // No prefix and no alias. The ChatGPT seat lists this claude-* name, and a bare
  // claude-* name is not routed on a seat's list: it goes to Anthropic as
  // written, so the exemption holds and the seat is never asked.
  await served('quota probe naming a claude-* model the ChatGPT seat lists', ON_PORT, '/v1/messages', { ...PROBE, model: 'claude-codex-listed' });
  check('...goes up as written with max_tokens 1', anthropic.last?.body?.model === 'claude-codex-listed' && anthropic.last?.body?.max_tokens === 1, JSON.stringify(anthropic.last?.body));
  await served('count_tokens naming it', ON_PORT, '/v1/messages/count_tokens', { ...COUNT, model: 'claude-codex-listed' });
  check('...and the ChatGPT seat was asked for neither', codex.responses === codexBefore, `codex ${codexBefore} → ${codex.responses}`);
  await served('control: quota probe aliased to claude:claude-sonnet-5', ALIAS_PORT, '/v1/messages', { ...PROBE, model: 'claude-via-claude' });
  check('...goes up as claude-sonnet-5 with max_tokens 1', anthropic.last?.body?.model === 'claude-sonnet-5' && anthropic.last?.body?.max_tokens === 1, JSON.stringify(anthropic.last?.body));
  await served('control: count_tokens aliased to claude:claude-sonnet-5', ALIAS_PORT, '/v1/messages/count_tokens', { ...COUNT, model: 'claude-via-claude' });
}

header('--claude-code-only: no shadow comparison beside an exempt request');
{
  const compare = { 'x-dario-compare': 'gpt-5.6-sol' };
  const codexBefore = codex.responses;
  let before = anthropic.calls;
  const ct = await post(ON_PORT, '/v1/messages/count_tokens', COUNT, undefined, compare);
  check('count_tokens with x-dario-compare → 200, no comparison requested', ct.status === 200 && ct.compare === null, show(ct));
  check('...its only upstream call is Anthropic\'s count_tokens', anthropic.calls === before + 1 && anthropic.last?.url.includes('/v1/messages/count_tokens'), `calls ${before} → ${anthropic.calls}`);
  before = anthropic.calls;
  const probe = await post(ON_PORT, '/v1/messages', PROBE, undefined, compare);
  check('quota probe with x-dario-compare → 200, no comparison requested', probe.status === 200 && probe.compare === null, show(probe));
  check('...its only upstream call is Anthropic\'s, with max_tokens 1', anthropic.calls === before + 1 && anthropic.last?.body?.max_tokens === 1, `calls ${before} → ${anthropic.calls}`);
  // The control runs the comparison beside a Claude Code request; it is not
  // awaited by the request, so wait for the stub to see it.
  const cc = await post(ON_PORT, '/v1/messages', MAIN, undefined, compare);
  for (let i = 0; i < 50 && codex.responses === codexBefore; i++) await sleep(100);
  check('control: a Claude Code request with x-dario-compare gets its comparison', cc.status === 200 && cc.compare === 'gpt-5.6-sol' && codex.responses === codexBefore + 1,
    `${show(cc)} compare ${cc.compare} codex ${codexBefore} → ${codex.responses}`);
}

header('--claude-code-only: no fallback for an exempt request');
{
  // The seat answers 429. A Claude Code request then goes to the credits rung;
  // the probe and count_tokens get the seat's answer and nothing else.
  const rateLimited = (r) => r.status === 429 && r.json?.error?.type === 'rate_limit_error';
  const probe = await post(CREDITS_PORT, '/v1/messages', PROBE);
  check('probe, seat 429 mid-flight → the seat\'s 429, not the credits rung', rateLimited(probe) && credits.calls === 0, `${show(probe)} credits ${credits.calls}`);
  check('...after going to the seat with max_tokens 1', seat429.calls === 1 && seat429.last?.body?.max_tokens === 1, `${seat429.calls} ${JSON.stringify(seat429.last?.body)}`);
  const again = await post(CREDITS_PORT, '/v1/messages', PROBE);
  check('probe, seat parked → dario\'s 429 (pool_parked), not the credits rung', rateLimited(again) && again.json?.reason === 'pool_parked' && credits.calls === 0, `${show(again)} credits ${credits.calls}`);
  const ct = await post(CREDITS_PORT, '/v1/messages/count_tokens', COUNT);
  check('count_tokens, seat parked → dario\'s 429 (pool_parked), not the credits rung', rateLimited(ct) && ct.json?.reason === 'pool_parked' && credits.calls === 0, `${show(ct)} credits ${credits.calls}`);
  check('neither parked request reached the seat', seat429.calls === 1, String(seat429.calls));
  const cc = await post(CREDITS_PORT, '/v1/messages', MAIN);
  check('control: a Claude Code request is served by the credits rung', cc.status === 200 && credits.calls === 1 && cc.text.includes('hi from credits'), `${show(cc)} credits ${credits.calls}`);
}

header('--claude-code-only under --passthrough: the probe goes up exactly as written');
{
  await served('quota probe', PASS_PORT, '/v1/messages', PROBE);
  check('...max_tokens 1 and the client\'s own metadata, as passthrough sends every body',
    anthropic.last?.body?.max_tokens === 1 && JSON.stringify(anthropic.last?.body) === JSON.stringify(PROBE), JSON.stringify(anthropic.last?.body));
  const r = await post(PASS_PORT, '/v1/messages', SDK);
  check('a plain SDK request → 403', refused(r), show(r));
}

header('--claude-code-only: dario accounts check (a seat pin with the admin token)');
{
  const pin = { 'x-dario-account': 'main', 'x-dario-admin-token': ADMIN_TOKEN };
  const check8 = { model: 'claude-sonnet-5', max_tokens: 8, messages: [{ role: 'user', content: 'Reply with the single word PONG.' }] };
  await served('the check\'s request, pinned', PIN_PORT, '/v1/messages', check8, undefined, pin);
  const unpinned = await post(PIN_PORT, '/v1/messages', check8);
  check('the same request unpinned → 403', refused(unpinned), show(unpinned));
  const wrong = await post(PIN_PORT, '/v1/messages', check8, undefined, { ...pin, 'x-dario-admin-token': 'not-the-token' });
  check('a pin with the wrong token is refused by the pin, before the guard', wrong.status === 403 && wrong.marker === null, show(wrong));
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
  const gpt = await post(KEY_PORT, '/v1/messages/count_tokens', { ...COUNT, model: 'gpt-5.6-sol' }, ccKey);
  check('cc key + count_tokens naming a GPT model → 403', refused(gpt), show(gpt));
}

codexStub.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
