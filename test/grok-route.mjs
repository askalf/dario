#!/usr/bin/env node
// The Grok subscription route, end to end through a real proxy: which requests reach the
// subscription, what they carry, and what happens when the stored sign-in needs a refresh.
//
// Hermetic: mkdtemp HOME with one Claude seat; one local stub stands in for both xAI hosts
// (the API under /v1, the token endpoint under /oauth2); Anthropic via fetchImpl. No network.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rename, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './helpers/free-port.mjs';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ' :: ' + String(detail).slice(0, 600) : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const XAI_PORT = await freePort();
const PROXY_PORT = await freePort();
const PROXY_PORT_2 = await freePort();
const ROOT_KEY = 'root-secret-for-the-test';

// The xAI stub. Records each chat completion (bearer, model, path) and each token request.
const chats = [];
const tokenCalls = [];
let elsewhere = 0;
let tokenAnswer = () => ({ status: 200, body: { access_token: 'grok-at-2', refresh_token: 'grok-rt-2', expires_in: 21600 } });
const xai = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', async () => {
    if (req.method === 'POST' && req.url === '/oauth2/token') {
      tokenCalls.push(Object.fromEntries(new URLSearchParams(raw)));
      await sleep(50);
      const a = tokenAnswer();
      res.writeHead(a.status, { 'Content-Type': 'application/json', ...(a.location ? { Location: a.location } : {}) });
      res.end(JSON.stringify(a.body));
      return;
    }
    if (req.url === '/elsewhere') {
      elsewhere++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'from-elsewhere', refresh_token: 'from-elsewhere', expires_in: 21600 }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const sent = JSON.parse(raw);
      chats.push({ auth: req.headers.authorization, model: sent.model, raw, headers: req.headers });
      if (sent.model === 'grok-redirect') {
        res.writeHead(307, { Location: `http://127.0.0.1:${XAI_PORT}/elsewhere` });
        res.end();
        return;
      }
      if (sent.model === 'grok-no-entitlement') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'this plan does not include the model' }));
        return;
      }
      if (sent.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"he"}}]}\n\n');
        res.end('data: {"choices":[{"delta":{"content":"llo"}}]}\n\ndata: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'x-ratelimit-remaining-requests': '41' });
      res.end(JSON.stringify({
        id: 'chatcmpl-1', object: 'chat.completion', created: 1, model: sent.model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'from grok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
      return;
    }
    res.writeHead(404).end();
  });
});
await new Promise((r) => xai.listen(XAI_PORT, '127.0.0.1', r));

// HOME and the xAI hosts before importing any dist module: they are read at load.
const tmpHome = await mkdtemp(join(tmpdir(), 'dario-grok-route-'));
process.env.HOME = tmpHome; process.env.USERPROFILE = tmpHome;
process.env.DARIO_API_KEY = ROOT_KEY;
process.env.DARIO_IGNORE_CC_CREDENTIALS = '1';
process.env.DARIO_ADMIN = '1';
process.env.DARIO_ADMIN_TOKEN = 'admin-token-for-the-test';
process.env.DARIO_GROK_BASE_URL = `http://127.0.0.1:${XAI_PORT}/v1`;
process.env.DARIO_GROK_ISSUER = `http://127.0.0.1:${XAI_PORT}`;
delete process.env.DARIO_KEYS; delete process.env.DARIO_KEYS_PATH;
delete process.env.DARIO_LEDGER; delete process.env.DARIO_LEDGER_PATH;
const HOUR = 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: Date.now() + 6 * HOUR, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
const grokFile = join(tmpHome, '.dario', 'grok-accounts', 'solo.json');
// Written directly, as a file the store did not make: the store itself only creates and refreshes.
const storeGrok = (accessToken, refreshToken, expiresAt) =>
  writeFile(grokFile, JSON.stringify({ alias: 'solo', accessToken, refreshToken, expiresAt }));

// Two named keys, made before the proxy starts: one with a daily budget, one allowed a Claude model only.
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
const createKey = (...args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, 'keys', 'create', ...args], { env: { ...process.env }, cwd: tmpHome });
  let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
  p.on('close', () => resolve((o.match(/dk_[0-9a-f]{48}/) ?? [null])[0]));
});
const budgeted = await createKey('capped', '--budget=$5/day');
const claudeOnly = await createKey('claude-only', '--models=claude-sonnet-5');
const grokFourOnly = await createKey('grok-four-only', '--models=grok-4');

const claude = { calls: 0 };
const anthropicFetch = async (url) => {
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (String(url).includes('/client/presence')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  claude.calls++;
  return new Response(JSON.stringify({
    id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5',
    content: [{ type: 'text', text: 'from claude' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};

const origLog = console.log;
console.log = (...a) => { const s = a.map(String).join(' '); if (/^\s*(OK|FAIL) |^\n?===/.test(s)) origLog(...a); };
const { startProxy, modelForLog } = await import('../dist/proxy.js');
await startProxy({
  port: PROXY_PORT, host: '127.0.0.1', verbose: false, passthrough: false, noLiveCapture: true,
  pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false, fetchImpl: anthropicFetch,
  modelAliases: { 'grok:work': 'claude-sonnet-5', quick: 'grok:grok-4', 'antigravity:collide': 'grok:grok-4' },
});
// A second proxy with a server-wide --model.
await startProxy({
  port: PROXY_PORT_2, host: '127.0.0.1', verbose: false, passthrough: false, noLiveCapture: true,
  pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false, fetchImpl: anthropicFetch, model: 'openai:gpt-4o',
  modelAliases: { quick: 'grok:grok-4', 'fast:high': 'grok:grok-4' },
});
for (const port of [PROXY_PORT, PROXY_PORT_2]) {
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); } }
}

const post = async (path, body, key = ROOT_KEY, extraHeaders = {}, port = PROXY_PORT) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', authorization: `Bearer ${key}`, 'anthropic-version': '2023-06-01',
      'x-title': 'a private app', 'http-referer': 'https://internal.example', 'x-openrouter-app': 'a private app', ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  return { status: r.status, headers: r.headers, body: await r.text().catch(() => '') };
};
const chat = (model, extra = {}) => post('/v1/chat/completions', { model, messages: [{ role: 'user', content: `probe ${Math.random()}` }], ...extra });

header('with no Grok account stored');
{
  const r = await chat('grok-4');
  check('a grok-* model is refused locally, as before, and the refusal says no Grok account is stored',
    r.status === 400 && r.body.includes('no grok account') && chats.length === 0, `${r.status} ${r.body.slice(0, 300)}`);
  const calls = claude.calls;
  const forced = await chat('grok:claude-sonnet-5', { max_tokens: 16 });
  check('a grok: prefix is refused locally and reaches no other provider, a Claude model name included',
    forced.status === 400 && forced.body.includes('needs a Grok account') && claude.calls === calls && chats.length === 0, `${forced.status} ${claude.calls - calls} ${forced.body.slice(0, 300)}`);
}

await mkdir(join(tmpHome, '.dario', 'grok-accounts'), { recursive: true });
await storeGrok('grok-at-1', 'grok-rt-1', Date.now() + 6 * HOUR);

header('a stored account serves /v1/chat/completions');
{
  const r = await chat('grok-4');
  const sent = chats.at(-1);
  check('a grok-* model reaches xAI with the stored access token', r.status === 200 && chats.length === 1 && sent.auth === 'Bearer grok-at-1', `${r.status} ${sent?.auth} ${r.body.slice(0, 200)}`);
  check('the answer and xAI\'s rate-limit header come back unchanged',
    r.body.includes('from grok') && r.headers.get('x-ratelimit-remaining-requests') === '41', r.body.slice(0, 200));
  check('no token request was made for a token that is not near expiry', tokenCalls.length === 0, tokenCalls.length);
  check('the app headers the client sent are not sent on to xAI',
    sent.headers['x-title'] === undefined && sent.headers['http-referer'] === undefined && sent.headers['x-openrouter-app'] === undefined,
    `${sent.headers['x-title']} ${sent.headers['http-referer']} ${sent.headers['x-openrouter-app']}`);

  // xAI's prompt cache is kept per server, and x-grok-conv-id sends the turns of one conversation to one server.
  const convOf = async (messages, extraHeaders = {}) => {
    const r = await post('/v1/chat/completions', { model: 'grok-4', messages }, ROOT_KEY, extraHeaders);
    return r.status === 200 ? chats.at(-1).headers['x-grok-conv-id'] : `status ${r.status}`;
  };
  const sys = { role: 'system', content: 'a long shared prompt' };
  const first = { role: 'user', content: 'first question' };
  const turn1 = await convOf([sys, first]);
  const turn2 = await convOf([sys, first, { role: 'assistant', content: 'an answer' }, { role: 'user', content: 'a second question' }]);
  check('a conversation id is sent to xAI when the client sends none', /^[0-9a-f]{32}$/.test(turn1 ?? ''), turn1);
  check('later turns of the same conversation carry the same id', turn2 === turn1, `${turn1} ${turn2}`);
  const reordered = await convOf([{ content: sys.content, role: sys.role }, { content: first.content, role: first.role }, { role: 'assistant', content: 'an answer' }, { role: 'user', content: 'a second question' }]);
  check('a later turn whose opening messages list their fields in another order keeps the id', reordered === turn1, `${turn1} ${reordered}`);
  const otherQuestion = await convOf([sys, { role: 'user', content: 'another first question' }]);
  const otherSystem = await convOf([{ role: 'system', content: 'another prompt' }, first]);
  check('a conversation that starts differently, in its first user message or before it, gets another id',
    otherQuestion !== turn1 && otherSystem !== turn1 && otherQuestion !== otherSystem && /^[0-9a-f]{32}$/.test(otherQuestion ?? ''), `${turn1} ${otherQuestion} ${otherSystem}`);
  const systemOnly = await convOf([sys, { role: 'assistant', content: 'a greeting' }]);
  const otherSystemOnly = await convOf([sys, { role: 'assistant', content: 'another greeting' }]);
  check('a conversation with no user message is named by all its messages',
    /^[0-9a-f]{32}$/.test(systemOnly ?? '') && systemOnly !== turn1 && otherSystemOnly !== systemOnly, `${systemOnly} ${otherSystemOnly}`);
  const deep = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ROOT_KEY}` },
    body: `{"model":"grok-4","messages":[{"role":"user","content":${'['.repeat(20000)}${']'.repeat(20000)}}]}`,
  });
  check('an opening nested too deep for a recursive walk still goes to xAI with an id',
    deep.status === 200 && /^[0-9a-f]{32}$/.test(chats.at(-1).headers['x-grok-conv-id'] ?? ''), `${deep.status} ${chats.at(-1).headers['x-grok-conv-id']}`);
  const wideArray = await convOf([{ role: 'user', content: Array.from({ length: 500000 }, () => 0) }]);
  check('an opening with a very wide array is named from its start', /^[0-9a-f]{32}$/.test(wideArray ?? ''), wideArray);
  const wideObject = await convOf([{ role: 'user', content: 'q', extra: Object.fromEntries(Array.from({ length: 10000 }, (_, i) => [`k${i}`, i])) }]);
  check('an opening whose objects hold too many keys to sort cheaply goes to xAI with no id', wideObject === undefined, wideObject);
  const own = await convOf([sys, first], { 'x-grok-conv-id': 'client-session-7' });
  check('the client\'s own x-grok-conv-id goes on as sent', own === 'client-session-7', own);

  const raw = '{"model":"grok-test-high",  "messages":[{"role":"user","content":"spacing kept"}]}';
  await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ROOT_KEY}` }, body: raw });
  check('the body is forwarded byte for byte, a name ending in an effort word included', chats.at(-1).raw === raw, chats.at(-1).raw);

  const before = chats.length;
  const prefixed = await chat('grok:some-future-model-high');
  check('a grok: prefix routes any model name there, with the prefix removed and the rest of the name kept',
    prefixed.status === 200 && chats.length === before + 1 && chats.at(-1).model === 'some-future-model-high', `${prefixed.status} ${chats.at(-1)?.model}`);
  const claudeBefore = claude.calls;
  const odd = await post('/v1/chat/completions', { model: 'grok:grok-4', messages: 'not a list', extra: { kept: true } });
  check('a prefixed body goes to xAI and nowhere else whatever its other fields hold, with only its model changed',
    chats.at(-1).raw === '{"model":"grok-4","messages":"not a list","extra":{"kept":true}}' && claude.calls === claudeBefore, `${odd.status} ${chats.at(-1)?.raw}`);
  check('a body whose messages are not a list is sent with no conversation id', chats.at(-1).headers['x-grok-conv-id'] === undefined, chats.at(-1).headers['x-grok-conv-id']);
  // The bytes xAI receives, with a seed JavaScript cannot hold exactly: only the model value differs.
  const rawPost = async (text) => (await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ROOT_KEY}` }, body: text,
  })).status;
  const exactTail = ', "seed": 9007199254740993, "messages":[{"role":"user","content":"hi"}] }';
  const byPrefix = await rawPost(`{ "model": "grok:grok-4"${exactTail}`);
  const prefixRaw = chats.at(-1).raw;
  const byAlias = await rawPost(`{ "model": "quick"${exactTail}`);
  check('a prefixed and an aliased body reach xAI with the model value replaced and every other byte as sent',
    byPrefix === 200 && byAlias === 200 && prefixRaw === `{ "model": "grok-4"${exactTail}` && chats.at(-1).raw === `{ "model": "grok-4"${exactTail}`,
    `${byPrefix} ${byAlias} ${prefixRaw} | ${chats.at(-1)?.raw}`);
  const sentBefore = chats.length;
  const twice = await rawPost('{ "model": "grok:grok-4", "messages":[{"role":"user","content":"hi"}], "model": "grok:grok-4" }');
  check('a prefixed body that names model twice is refused and nothing is sent', twice === 400 && chats.length === sentBefore, `${twice} ${chats.length - sentBefore}`);
  const xaiPrefixed = await chat('xai:grok-code-fast-1');
  check('so does xai:', xaiPrefixed.status === 200 && chats.at(-1).model === 'grok-code-fast-1', `${xaiPrefixed.status} ${chats.at(-1)?.model}`);

  const stream = await chat('grok-4', { stream: true });
  check('a stream is passed through', stream.status === 200 && stream.headers.get('content-type') === 'text/event-stream' && stream.body.includes('"llo"') && stream.body.includes('[DONE]'),
    `${stream.status} ${stream.body.slice(0, 200)}`);

  const redirected = await chat('grok-redirect');
  check('a redirect from xAI\'s API is not followed: the conversation goes nowhere else', redirected.status === 502 && elsewhere === 0, `${redirected.status} ${elsewhere}`);
  const refused = await chat('grok-no-entitlement');
  check('xAI\'s own refusal reaches the client with its status and body', refused.status === 403 && refused.body.includes('does not include the model'), `${refused.status} ${refused.body.slice(0, 200)}`);
}

header('requests that are not the subscription\'s');
{
  const before = chats.length;
  const messages = await post('/v1/messages', { model: 'grok-4', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] });
  check('/v1/messages with a grok-* model is refused locally, naming the path a Grok account serves',
    messages.status === 400 && messages.body.includes('a Grok account is served on /v1/chat/completions only') && chats.length === before,
    `${messages.status} ${messages.body.slice(0, 300)}`);
  const claudeCalls = claude.calls;
  const forced = await post('/v1/messages', { model: 'grok:claude-sonnet-5', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] });
  check('/v1/messages with a grok: prefix is refused locally and reaches no other provider',
    forced.status === 400 && forced.body.includes('/v1/chat/completions only') && claude.calls === claudeCalls && chats.length === before,
    `${forced.status} ${claude.calls - claudeCalls} ${forced.body.slice(0, 300)}`);
  await storeGrok('grok-at-1', 'grok-rt-1', Date.now() - 1000);
  const stale = await post('/v1/messages', { model: 'grok-4', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] });
  check('a request the route cannot serve does not refresh the sign-in', stale.status === 400 && tokenCalls.length === 0, `${stale.status} ${tokenCalls.length}`);
  const capped = await post('/v1/chat/completions', { model: 'grok-4', messages: [{ role: 'user', content: 'hi' }] }, budgeted);
  check('a key with a daily budget is refused, since Grok requests are not metered',
    Boolean(budgeted) && capped.status === 403 && capped.body.includes('key_budget_unmetered') && chats.length === before, `${capped.status} ${capped.body.slice(0, 300)}`);
  const pinned = await post('/v1/chat/completions', { model: 'grok-4', messages: [{ role: 'user', content: 'hi' }] }, ROOT_KEY,
    { 'x-dario-account': 'main', 'x-dario-admin-token': 'admin-token-for-the-test' });
  check('a request pinned to a Claude seat is refused', pinned.status === 409 && pinned.body.includes('routes to grok') && chats.length === before, `${pinned.status} ${pinned.body.slice(0, 300)}`);
  check('neither refusal refreshed the expired sign-in', tokenCalls.length === 0, tokenCalls.length);
  await storeGrok('grok-at-1', 'grok-rt-1', Date.now() + 6 * HOUR);
  // Two different model members under a key that allows only the last: the key check and the
  // route read the last one, and xAI could read the first, so the body is not sent at all.
  const twoNames = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${grokFourOnly}` },
    body: '{"model":"grok-4-heavy","messages":[{"role":"user","content":"hi"}],"model":"grok-4"}',
  });
  check('a bare-name body with two different model members is refused, and neither model is sent, whatever the key allows',
    Boolean(grokFourOnly) && twoNames.status === 400 && (await twoNames.text()).includes('more than once') && chats.length === before && tokenCalls.length === 0,
    `${twoNames.status} ${chats.length - before} ${tokenCalls.length}`);
  const narrow = await post('/v1/chat/completions', { model: 'grok-4', messages: [{ role: 'user', content: 'hi' }] }, claudeOnly);
  check('a key whose allowlist leaves the model out is refused before the route', Boolean(claudeOnly) && narrow.status === 403 && chats.length === before, `${narrow.status} ${narrow.body.slice(0, 300)}`);
  const empty = await chat('grok:');
  check('a prefix with no model after it is refused locally', empty.status === 400 && empty.body.includes('needs a model name') && chats.length === before, `${empty.status} ${empty.body.slice(0, 200)}`);
  const aliasCalls = claude.calls;
  const shadowed = await chat('grok:work', { max_tokens: 16 });
  check('a prefix the client sent is binding even when an alias has that very name: it goes to xAI, not to the alias\'s target',
    shadowed.status === 200 && chats.at(-1).model === 'work' && claude.calls === aliasCalls, `${shadowed.status} ${chats.at(-1)?.model} ${claude.calls - aliasCalls}`);
  const aliased = await chat('quick');
  check('an alias whose target carries the prefix is served by the subscription as the bare model', aliased.status === 200 && chats.at(-1).model === 'grok-4', `${aliased.status} ${chats.at(-1)?.model}`);
  // On /v1/responses the translation renames a model sent with reasoning effort (quick becomes quick:high).
  // An alias is found under the name the client sent, and under the renamed one the routing below would use.
  const viaResponses = async (port, model = 'quick') => {
    const chatsBefore = chats.length;
    const claudeBefore = claude.calls;
    const r = await post('/v1/responses', { model, input: 'hi', reasoning: { effort: 'high' } }, ROOT_KEY, {}, port);
    return r.status === 400 && r.body.includes('/v1/chat/completions only') && chats.length === chatsBefore && claude.calls === claudeBefore
      ? 'refused' : `${r.status} ${r.body.slice(0, 160)} ${chats.length - chatsBefore} ${claude.calls - claudeBefore}`;
  };
  const responsesPlain = await viaResponses(PROXY_PORT);
  const responsesUnderOverride = await viaResponses(PROXY_PORT_2);
  check('an alias to grok: sent on /v1/responses with reasoning effort is refused and reaches no provider, with or without a server-wide --model',
    responsesPlain === 'refused' && responsesUnderOverride === 'refused', `${responsesPlain} | ${responsesUnderOverride}`);
  const renamedAlias = await viaResponses(PROXY_PORT_2, 'fast');
  check('and so is one whose alias is written under the renamed name (fast:high), which only the translated name matches',
    renamedAlias === 'refused', renamedAlias);
  const afterAliases = chats.length;
  const beforeOverride = claude.calls;
  const overridden = await post('/v1/chat/completions', { model: 'grok-4', messages: [{ role: 'user', content: 'hi' }] }, ROOT_KEY, {}, PROXY_PORT_2);
  // This fixture has no OpenAI-compatible backend, so a request under that --model is answered on the Claude path.
  check('under a server-wide --model a bare grok-* name is not taken by the subscription: it is answered where that proxy answers every request',
    chats.length === afterAliases && overridden.status === 200 && claude.calls === beforeOverride + 1 && overridden.body.includes('from claude'),
    `${overridden.status} ${overridden.body.slice(0, 300)} ${chats.length - afterAliases} ${claude.calls - beforeOverride}`);
  const forcedUnder = await post('/v1/chat/completions', { model: 'grok:grok-4', messages: [{ role: 'user', content: 'hi' }] }, ROOT_KEY, {}, PROXY_PORT_2);
  check('while a prefix is still binding there', forcedUnder.status === 200 && chats.length === afterAliases + 1 && chats.at(-1).model === 'grok-4', `${forcedUnder.status} ${chats.length - afterAliases}`);
  // dario's own replays come in under the root key, which has no budget for the route to refuse.
  const replay = await post('/v1/chat/completions', { model: 'grok-4', messages: [{ role: 'user', content: 'hi' }] }, ROOT_KEY,
    { 'x-dario-family-fallback-leg': '1' });
  check('a family-fallback re-send is refused on this route, with no key model list to leave the model out',
    replay.status === 429 && replay.body.includes('fallback_not_allowed') && chats.length === afterAliases + 1, `${replay.status} ${replay.body.slice(0, 200)}`);
  const resumed = await post('/v1/chat/completions', { model: 'grok:grok-4', messages: [{ role: 'user', content: 'hi' }] }, ROOT_KEY,
    { 'x-dario-continuation': '1' });
  check('and so is a continuation leg, prefixed or not',
    resumed.status === 429 && resumed.body.includes('fallback_not_allowed') && chats.length === afterAliases + 1, `${resumed.status} ${resumed.body.slice(0, 200)}`);
  const openai = await chat('openai:grok-4');
  check('an openai: prefix is not sent to the subscription', openai.status === 400 && chats.length === afterAliases + 1, `${openai.status} ${chats.length - afterAliases}`);
  const collideBefore = chats.length;
  const collide = await chat('antigravity:collide');
  check('a name whose own prefix is antigravity: is never routed to grok, even when an alias of that name targets a grok model',
    collide.status === 400 && chats.length === collideBefore, `${collide.status} ${chats.length - collideBefore} ${collide.body.slice(0, 200)}`);
  const calls = claude.calls;
  const claudeChat = await chat('claude-sonnet-5', { max_tokens: 16 });
  check('a Claude model still goes to the Claude seat', claude.calls === calls + 1 && chats.length === afterAliases + 1, `${claudeChat.status} ${claude.calls - calls} ${chats.length - afterAliases}`);
}

header('an access token near expiry');
{
  await storeGrok('grok-at-1', 'grok-rt-1', Date.now() + 60_000);
  const before = chats.length;
  const [a, b] = await Promise.all([chat('grok-4'), chat('grok-4')]);
  check('two requests at once cause one refresh', tokenCalls.length === 1 && tokenCalls[0].grant_type === 'refresh_token' && tokenCalls[0].refresh_token === 'grok-rt-1',
    JSON.stringify(tokenCalls));
  check('both are sent with the new access token', a.status === 200 && b.status === 200 && chats.slice(before).every((c) => c.auth === 'Bearer grok-at-2'),
    JSON.stringify(chats.slice(before).map((c) => c.auth)));
  const stored = JSON.parse(await readFile(grokFile, 'utf-8'));
  check('the new pair is stored', stored.accessToken === 'grok-at-2' && stored.refreshToken === 'grok-rt-2' && stored.expiresAt > Date.now() + 5 * HOUR, JSON.stringify(Object.keys(stored)));
}

header('a refresh xAI rejects');
{
  await storeGrok('grok-at-old', 'grok-rt-dead', Date.now() - 1000);
  tokenAnswer = () => ({ status: 400, body: { error: 'invalid_grant' } });
  const before = chats.length;
  const tokensBefore = tokenCalls.length;
  const r = await chat('grok-4');
  const refusedBody = JSON.parse(r.body);
  check('the client gets a 503 whose error.message names the account and the way back in',
    r.status === 503 && refusedBody.account === 'solo' && refusedBody.error.type === 'server_error' && refusedBody.error.code === 'grok_account_unavailable'
    && refusedBody.error.message.includes('"solo"') && refusedBody.error.message.includes('dario add grok solo') && r.headers.get('x-dario-upstream-rejection') === 'credential_rejected',
    `${r.status} ${r.body.slice(0, 300)}`);
  check('xAI is not asked with the expired token', chats.length === before, chats.length - before);
  const again = await chat('grok-4');
  check('the rejected refresh token is not offered again', again.status === 503 && tokenCalls.length === tokensBefore + 1, tokenCalls.length - tokensBefore);

  await storeGrok('grok-at-new', 'grok-rt-new', Date.now() + 6 * HOUR);
  const fresh = await chat('grok-4');
  check('a new sign-in serves again', fresh.status === 200 && chats.at(-1).auth === 'Bearer grok-at-new', `${fresh.status} ${chats.at(-1)?.auth}`);
}

header('a refresh xAI cannot answer');
{
  await storeGrok('grok-at-old', 'grok-rt-3', Date.now() - 1000);
  tokenAnswer = () => ({ status: 502, body: { error: 'bad gateway' } });
  const down = await chat('grok-4');
  const downMessage = JSON.parse(down.body).error?.message ?? '';
  check('the client gets a 503 whose error.message says the next request tries again, not to sign in again',
    down.status === 503 && downMessage.includes('(502 from the xAI token endpoint)') && downMessage.includes('The next request tries again') && !downMessage.includes('dario add grok') && down.headers.get('x-dario-upstream-rejection') === null,
    `${down.status} ${down.body.slice(0, 300)}`);
  const before = chats.length;
  const calls = claude.calls;
  tokenAnswer = () => ({ status: 200, body: { unexpected: true } });
  const odd = await chat('grok-4');
  check('a 200 that is not a token pair is a 503 too, saying xAI gave no usable answer, and the request goes nowhere else',
    odd.status === 503 && JSON.parse(odd.body).error.message.includes('no usable answer from the xAI token endpoint') && chats.length === before && claude.calls === calls,
    `${odd.status} ${chats.length - before} ${claude.calls - calls} ${odd.body.slice(0, 200)}`);
  tokenAnswer = () => ({ status: 307, body: {}, location: `http://127.0.0.1:${XAI_PORT}/elsewhere` });
  const redirected = await chat('grok-4');
  check('a redirect from the token endpoint is not followed: the refresh token goes nowhere else', redirected.status === 503 && elsewhere === 0 && chats.length === before,
    `${redirected.status} ${elsewhere}`);
  tokenAnswer = () => ({ status: 200, body: { access_token: 'grok-at-4', expires_in: 21600 } });
  const back = await chat('grok-4');
  check('and the next request refreshes again, once xAI answers', back.status === 200 && chats.at(-1).auth === 'Bearer grok-at-4', `${back.status} ${chats.at(-1)?.auth}`);
  const stored = JSON.parse(await readFile(grokFile, 'utf-8'));
  check('an answer with no new refresh token keeps the stored one', stored.refreshToken === 'grok-rt-3', stored.refreshToken);
}

header('a store that cannot be listed');
{
  // A file where the store's directory should be: the listing fails with something other than "not there".
  const storeDir = dirname(grokFile);
  await rename(storeDir, `${storeDir}.aside`);
  await writeFile(storeDir, 'not a directory');
  const before = chats.length;
  const calls = claude.calls;
  const bare = await chat('grok-4');
  await unlink(storeDir);
  await rename(`${storeDir}.aside`, storeDir);
  const bareError = JSON.parse(bare.body).error;
  check('a bare grok-* request is answered 503 with the reason in error.message, and goes to no provider',
    bare.status === 503 && bareError?.type === 'server_error' && bareError.message.includes('could not be read') && chats.length === before && claude.calls === calls,
    `${bare.status} ${bare.body.slice(0, 300)} ${chats.length - before} ${claude.calls - calls}`);
  const back = await chat('grok-4');
  check('and the route serves again once the store can be listed', back.status === 200, back.status);
}

header('a record that cannot be read');
{
  // The store lists, and the account's file is not an account record.
  await writeFile(grokFile, 'not an account record');
  const before = chats.length;
  const calls = claude.calls;
  const bad = await chat('grok-4');
  const badError = JSON.parse(bad.body).error;
  check('a request is answered 503 whose error.message points at `dario grok list`, and goes to no provider',
    bad.status === 503 && badError?.type === 'server_error' && typeof badError.message === 'string' && badError.message.includes('dario grok list')
    && chats.length === before && claude.calls === calls, `${bad.status} ${bad.body.slice(0, 300)} ${chats.length - before} ${claude.calls - calls}`);
  // A record whose access token could not be sent in a header is not one either, and nothing of it is answered.
  await writeFile(grokFile, JSON.stringify({ accessToken: 'grok-at\nTOKEN-MARK', refreshToken: 'grok-rt-x', expiresAt: Date.now() + 6 * HOUR }));
  const broken = await chat('grok-4');
  check('a stored access token with a line break in it is answered the same 503, with nothing of the token, and goes to no provider',
    broken.status === 503 && JSON.parse(broken.body).error?.message?.includes('dario grok list') && !broken.body.includes('TOKEN-MARK')
    && chats.length === before && claude.calls === calls, `${broken.status} ${broken.body.slice(0, 300)}`);
  await storeGrok('grok-at-6', 'grok-rt-6', Date.now() + 6 * HOUR);
  const back = await chat('grok-4');
  check('and the route serves again once the record is whole', back.status === 200 && chats.at(-1).auth === 'Bearer grok-at-6', `${back.status} ${chats.at(-1)?.auth}`);
}

header('a model name in the log');
{
  check('control characters and bytes outside ASCII are shown as ?, so a name cannot forge a line or drive the terminal',
    modelForLog('grok-4\n[dario] forged\x1b[2J\u009b\u2028é') === 'grok-4?[dario] forged?[2J???');
  check('a long name comes out 120 characters in all, a name of 120 whole',
    modelForLog('g'.repeat(500)) === `${'g'.repeat(117)}...` && modelForLog('g'.repeat(500)).length === 120 && modelForLog('g'.repeat(120)) === 'g'.repeat(120) && modelForLog('grok-4') === 'grok-4');
}

console.log = origLog;
console.log(`\n${pass} pass, ${fail} fail`);
xai.close();
process.exit(fail ? 1 : 0);
