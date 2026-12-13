#!/usr/bin/env node
// The Antigravity route, end to end through a real proxy: which requests reach the account,
// what they carry, what the client gets back, and what happens when the sign-in needs a refresh.
//
// Hermetic: mkdtemp HOME with one Claude seat; one local stub stands in for Antigravity's API
// and for Google's token endpoint; Anthropic via fetchImpl. No network.

import { createServer } from 'node:http';
import { channel } from 'node:diagnostics_channel';
import { EventEmitter } from 'node:events';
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

const GOOGLE_PORT = await freePort();
const PROXY_PORT = await freePort();
const PROXY_PORT_2 = await freePort();
const ROOT_KEY = 'root-secret-for-the-test';
const MIB = 1024 * 1024;

// How much of an answer the proxy took is counted on the proxy's own connection to the stub, kept from
// the moment Node opens it. What the stub wrote is no measure of that: the kernel's socket buffers take
// what the proxy has not read, tens of mebibytes of it on some machines, so the stub can hand over a
// whole answer to a proxy that stopped reading at its bound.
// channel().subscribe() is the form every supported Node has (the top-level subscribe() arrived in 18.7),
// and the channel is held here so it is not collected while subscribed.
const clientSockets = new Set();
const netClientSocket = channel('net.client.socket');
netClientSocket.subscribe(({ socket }) => {
  clientSockets.add(socket);
  socket.once('close', () => clientSockets.delete(socket));
});

// The stub. Records each inference call and each token request.
const calls = [];
const tokenCalls = [];
let elsewhere = 0;
let held = 0;
let abortedUpstream = 0;
let tokenDelayMs = 50;
let tokenAnswer = () => ({ status: 200, body: { access_token: 'agy-at-2', expires_in: 3600 } });
const event = (response) => `data: ${JSON.stringify({ response })}\n\n`;
let keepalivesSent = 0;
const oneCall = event({ candidates: [{ content: { parts: [{ functionCall: { name: 'read', args: { path: 'p'.repeat(1024) } } }] } }] });
const text = (t, more = {}) => ({ candidates: [{ content: { role: 'model', parts: [{ text: t }] }, ...more }] });
const google = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', async () => {
    if (req.method === 'POST' && req.url === '/token') {
      tokenCalls.push(Object.fromEntries(new URLSearchParams(raw)));
      await sleep(tokenDelayMs);
      const a = tokenAnswer();
      res.writeHead(a.status, { 'Content-Type': 'application/json', ...(a.location ? { Location: a.location } : {}) });
      res.end(JSON.stringify(a.body));
      return;
    }
    if (req.url === '/elsewhere') {
      elsewhere++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'from-elsewhere', expires_in: 3600 }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1internal:streamGenerateContent?alt=sse') {
      const sent = JSON.parse(raw);
      const proxySocket = [...clientSockets].find((s) => s.remotePort === GOOGLE_PORT && s.localPort === req.socket.remotePort);
      calls.push({ auth: req.headers.authorization, headers: req.headers, sent, proxySocket, readBefore: proxySocket?.bytesRead });
      if (sent.model === 'agy-redirect') {
        res.writeHead(307, { Location: `http://127.0.0.1:${GOOGLE_PORT}/elsewhere` });
        res.end();
        return;
      }
      if (sent.model === 'agy-hold') {
        // One event, then the stream is held open until the connection drops.
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(event(text('start')));
        held++;
        res.on('close', () => { abortedUpstream++; });
        return;
      }
      if (sent.model === 'agy-echo') {
        // An error that repeats the credential it was sent.
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 401, message: `invalid credentials: ${req.headers.authorization}`, status: 'UNAUTHENTICATED' } }));
        return;
      }
      if (sent.model === 'agy-retrytoken') {
        // The access token alone as the Retry-After: for a token of digits, that reads as a delay.
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': req.headers.authorization.slice('Bearer '.length) });
        res.end(JSON.stringify({ error: { message: 'slow down' } }));
        return;
      }
      if (sent.model === 'agy-headers') {
        // The credential repeated in the headers of the error, and a body that is not JSON.
        res.writeHead(429, { 'Content-Type': `text/plain; note="${req.headers.authorization}"`, 'Retry-After': req.headers.authorization, 'X-Echo': req.headers.authorization });
        res.end('slow down');
        return;
      }
      if (sent.model === 'agy-cutbody') {
        // The status and headers arrive, then the connection closes part way through the body.
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '7', 'Content-Length': '500' });
        res.write('{"error":{"message":"whole json, then the body breaks off"}}   ');
        setTimeout(() => res.socket?.destroy(), 100);
        return;
      }
      if (sent.model === 'agy-bigbody') {
        // A whole JSON error, then more than the proxy reads.
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '9' });
        res.end(`{"error":{"message":"whole json, then a long tail"}}${' '.repeat(70 * 1024)}`);
        return;
      }
      if (sent.model === 'agy-baddate') {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': 'Wed, 99 Oct 2026 87:28:00 GMT' });
        res.end(JSON.stringify({ error: { message: 'try later' } }));
        return;
      }
      if (sent.model === 'agy-latin1') {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=iso-8859-1', 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' });
        res.end(Buffer.from('{"error":{"message":"quota d\u00e9pass\u00e9"}}', 'latin1'));
        return;
      }
      if (sent.model === 'agy-quota') {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '30' });
        res.end(JSON.stringify({ error: { code: 429, message: 'quota exhausted for this account', status: 'RESOURCE_EXHAUSTED' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (sent.model === 'agy-cut') {
        res.end(event(text('half an ans')));
        return;
      }
      if (sent.model === 'agy-bigthoughts') {
        // Whole events with a mebibyte of thinking, which is left out, beside a few characters of text and a
        // small call, which are kept; no finish. Two hundred of them, or until the proxy lets the connection go.
        const one = event({ candidates: [{ content: { parts: [{ thought: true, text: 't'.repeat(1024 * 1024) }, { text: 'ok ' }, { functionCall: { name: 'read', args: { path: 'a' } } }] } }] });
        for (let i = 0; i < 200 && !res.destroyed; i++) await new Promise((resolve) => res.write(one, () => resolve()));
        if (!res.destroyed) res.end();
        return;
      }
      if (sent.model === 'agy-sseerror') {
        // A call and its STOP, then an SSE event named error whose data has no `error` property.
        res.write(event({ candidates: [{ content: { parts: [{ functionCall: { name: 'read', args: { path: 'a' } } }] }, finishReason: 'STOP' }] })
          + 'event: error\ndata: {"code":503,"message":"overloaded"}\n\n');
        // Keepalives after the error, for as long as the proxy keeps reading (five seconds at most).
        keepalivesSent = 0;
        while (keepalivesSent < 100 && !res.destroyed) {
          await sleep(50);
          res.write(': keepalive\n\n');
          keepalivesSent++;
        }
        if (!res.destroyed) res.end();
        return;
      }
      if (sent.model === 'agy-manycalls') {
        // Whole calls with no finish after them: twenty thousand, or until the proxy lets the connection go.
        for (let i = 0; i < 20000 && !res.destroyed; i++) await new Promise((resolve) => res.write(oneCall, () => resolve()));
        if (!res.destroyed) res.end();
        return;
      }
      if (sent.model === 'agy-endless') {
        // One data line that never ends, a mebibyte at a time: sixty-four of them, or until the proxy lets the connection go.
        const chunk = 'x'.repeat(MIB);
        res.write('data: ');
        for (let i = 0; i < 64 && !res.destroyed; i++) await new Promise((resolve) => res.write(chunk, () => resolve()));
        if (!res.destroyed) res.end();
        return;
      }
      if (sent.model === 'agy-noblank') {
        // A call and its STOP on a data line that no blank line closes: the stream ends inside the event.
        res.end('data: {"response":{"candidates":[{"content":{"parts":[{"functionCall":{"name":"read","args":{"path":"a"}}}]},"finishReason":"STOP"}]}}\n');
        return;
      }
      if (sent.model === 'agy-bigint') {
        // Written out as text: an integer JavaScript does not keep exactly, in a call that ends the turn.
        res.end('data: {"response":{"candidates":[{"content":{"parts":[{"functionCall":{"name":"read","args":{"id":9007199254740993}}}]},"finishReason":"STOP"}]}}\n\n');
        return;
      }
      if (sent.model === 'agy-badutf8') {
        // A function call that ends the turn, with one byte in its arguments that is not UTF-8.
        const whole = event({ candidates: [{ content: { parts: [{ functionCall: { name: 'read', args: { path: 'a?b' } } }] }, finishReason: 'STOP' }] });
        const at = whole.indexOf('?');
        res.end(Buffer.concat([Buffer.from(whole.slice(0, at)), Buffer.from([0xff]), Buffer.from(whole.slice(at + 1))]));
        return;
      }
      if (sent.model === 'agy-badtail') {
        // A whole function call, then the stream ends part way through a character.
        res.end(Buffer.concat([Buffer.from(event({ candidates: [{ content: { parts: [{ functionCall: { name: 'read', args: { path: 'a' } } }] }, finishReason: 'STOP' }] })), Buffer.from([0xe2, 0x82])]));
        return;
      }
      if (sent.model === 'agy-tools') {
        res.end(event({ candidates: [{ content: { parts: [{ functionCall: { name: 'read', args: { path: 'a' } } }] }, finishReason: 'STOP' }] }));
        return;
      }
      res.write(event(text('hel')));
      await sleep(20);
      res.end(event({ ...text('lo', { finishReason: 'STOP' }), usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, totalTokenCount: 6 } }));
      return;
    }
    res.writeHead(404).end();
  });
});
await new Promise((r) => google.listen(GOOGLE_PORT, '127.0.0.1', r));

// HOME and the Google hosts before importing any dist module: they are read at load.
const tmpHome = await mkdtemp(join(tmpdir(), 'dario-antigravity-route-'));
process.env.HOME = tmpHome; process.env.USERPROFILE = tmpHome;
process.env.DARIO_API_KEY = ROOT_KEY;
process.env.DARIO_IGNORE_CC_CREDENTIALS = '1';
process.env.DARIO_ADMIN = '1';
process.env.DARIO_ADMIN_TOKEN = 'admin-token-for-the-test';
process.env.DARIO_ANTIGRAVITY_BASE_URL = `http://127.0.0.1:${GOOGLE_PORT}`;
process.env.DARIO_ANTIGRAVITY_TOKEN_URL = `http://127.0.0.1:${GOOGLE_PORT}/token`;
delete process.env.DARIO_KEYS; delete process.env.DARIO_KEYS_PATH;
delete process.env.DARIO_LEDGER; delete process.env.DARIO_LEDGER_PATH;
const HOUR = 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: Date.now() + 6 * HOUR, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
const accountFile = join(tmpHome, '.dario', 'antigravity-accounts', 'solo.json');
// Written directly, as a file the store did not make: the store itself only creates and refreshes.
const storeAccount = (accessToken, refreshToken, expiresAt) =>
  writeFile(accountFile, JSON.stringify({ alias: 'solo', accessToken, refreshToken, expiresAt, projectId: 'proj-1', clientId: 'route-client', clientSecret: 'route-secret' }));

// Two named keys, made before the proxy starts: one with a daily budget, one allowed a Claude model only.
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli.js');
const createKey = (...args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, 'keys', 'create', ...args], { env: { ...process.env }, cwd: tmpHome });
  let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
  p.on('close', () => resolve((o.match(/dk_[0-9a-f]{48}/) ?? [null])[0]));
});
const budgeted = await createKey('capped', '--budget=$5/day');
const claudeOnly = await createKey('claude-only', '--models=claude-sonnet-5');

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
const origError = console.error;
console.log = (...a) => { const s = a.map(String).join(' '); if (/^\s*(OK|FAIL) |^\n?===/.test(s)) origLog(...a); };
const stderr = [];
console.error = (...a) => { stderr.push(a.map(String).join(' ')); };
const { startProxy } = await import('../dist/proxy.js');
const { forwardToAntigravity } = await import('../dist/antigravity-backend.js');
const ready = async (port) => { for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); } } };
await startProxy({
  port: PROXY_PORT, host: '127.0.0.1', verbose: false, passthrough: false, noLiveCapture: true,
  pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false, fetchImpl: anthropicFetch,
  modelAliases: { 'antigravity:work': 'claude-sonnet-5', quick: 'antigravity:gemini-3-flash' },
});
await ready(PROXY_PORT);
const warnedWithNoAccount = stderr.some((l) => l.includes('Antigravity account is stored'));

const post = async (path, body, key = ROOT_KEY, extraHeaders = {}, port = PROXY_PORT) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', authorization: `Bearer ${key}`, 'anthropic-version': '2023-06-01',
      'x-title': 'a private app', 'http-referer': 'https://internal.example', ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  return { status: r.status, headers: r.headers, body: await r.text().catch(() => '') };
};
const chat = (model, extra = {}) => post('/v1/chat/completions', { model, messages: [{ role: 'user', content: `probe ${Math.random()}` }], ...extra });
// The bytes of the latest answer that the proxy took off its connection to the stub, counted once the proxy
// has closed that connection. `since` is the number of stub calls before the request: NaN unless exactly
// that request reached the stub, when the proxy kept the connection open, or the connection was never seen.
const takenByProxy = async (since) => {
  if (calls.length !== since + 1) return NaN;
  const { proxySocket, readBefore } = calls[since];
  for (let i = 0; i < 250 && proxySocket?.destroyed === false; i++) await sleep(20);
  return proxySocket?.destroyed ? proxySocket.bytesRead - readBefore : NaN;
};
// Past a bound, and less than a mebibyte past it: the proxy stops at the read that crosses the bound.
const stoppedAt = (taken, bound, allowance = MIB) => taken > bound && taken < bound + allowance;
// One call as it crosses the wire: the event inside its chunked-encoding frame (size line and closing CRLF).
const oneCallOnWire = Buffer.byteLength(oneCall) + Buffer.byteLength(oneCall).toString(16).length + 4;

header('with no Antigravity account stored');
{
  check('the proxy starts without the Antigravity warning', warnedWithNoAccount === false, stderr.join(' | '));
  const claudeCalls = claude.calls;
  const r = await chat('antigravity:gemini-3-flash');
  check('an antigravity: prefix is refused locally, and the refusal points at the doc before the command',
    r.status === 400 && r.body.includes('needs an Antigravity account') && r.body.includes('docs/antigravity.md') && calls.length === 0, `${r.status} ${r.body.slice(0, 300)}`);
  const forced = await chat('antigravity:claude-sonnet-5', { max_tokens: 16 });
  check('and reaches no other provider, a Claude model name included', forced.status === 400 && claude.calls === claudeCalls && calls.length === 0, `${forced.status} ${claude.calls - claudeCalls}`);
}

await mkdir(join(tmpHome, '.dario', 'antigravity-accounts'), { recursive: true });
await storeAccount('agy-at-1', 'agy-rt-1', Date.now() + HOUR);
// A second proxy, started with the account stored and with a server-wide --model.
await startProxy({
  port: PROXY_PORT_2, host: '127.0.0.1', verbose: false, passthrough: false, noLiveCapture: true,
  pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false, fetchImpl: anthropicFetch, model: 'openai:gpt-4o',
  modelAliases: { quick: 'antigravity:gemini-3-flash', 'fast:high': 'antigravity:gemini-3-flash' },
});
await ready(PROXY_PORT_2);

header('a stored account serves /v1/chat/completions under the prefix');
{
  check('a proxy started with an account stored says, on stderr, that the terms prohibit it',
    stderr.some((l) => l.includes('WARNING: an Antigravity account is stored') && l.includes('terms prohibit') && l.includes('docs/antigravity.md')), stderr.join(' | '));

  const r = await post('/v1/chat/completions', { model: 'antigravity:gemini-3-flash', messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'say hello' }], max_tokens: 64 });
  const call = calls.at(-1);
  const answer = JSON.parse(r.body);
  check('the request reaches Antigravity with the stored access token, under the Antigravity app\'s name',
    r.status === 200 && calls.length === 1 && call.auth === 'Bearer agy-at-1' && call.headers['user-agent'].startsWith('antigravity/hub/') && call.headers.accept === 'text/event-stream',
    `${r.status} ${call?.auth} ${call?.headers['user-agent']}`);
  check('in the app\'s envelope: the account\'s project, the model without the prefix, and the agent request fields',
    call.sent.project === 'proj-1' && call.sent.model === 'gemini-3-flash' && call.sent.requestType === 'agent' && call.sent.userAgent === 'antigravity' && /^agent-[0-9a-f-]{36}$/.test(call.sent.requestId),
    JSON.stringify({ ...call.sent, request: undefined }));
  check('with the conversation translated',
    JSON.stringify(call.sent.request.contents) === '[{"role":"user","parts":[{"text":"say hello"}]}]' && call.sent.request.systemInstruction.parts[0].text === 'be brief'
    && call.sent.request.generationConfig.maxOutputTokens === 64 && /^-\d+$/.test(call.sent.request.sessionId), JSON.stringify(call.sent.request));
  check('the client gets one chat.completion with the whole text, the bare model name and the usage',
    answer.object === 'chat.completion' && answer.model === 'gemini-3-flash' && answer.choices[0].message.content === 'hello' && answer.choices[0].finish_reason === 'stop'
    && answer.usage.prompt_tokens === 4 && answer.usage.completion_tokens === 2 && answer.usage.total_tokens === 6, r.body.slice(0, 400));
  check('no token request was made for a token that is not near expiry', tokenCalls.length === 0, tokenCalls.length);
  check('the app headers the client sent, and its dario key, are not sent on',
    call.headers['x-title'] === undefined && call.headers['http-referer'] === undefined && !JSON.stringify(call.headers).includes(ROOT_KEY), JSON.stringify(call.headers));

  const turn = (first, rest = []) => post('/v1/chat/completions', { model: 'antigravity:gemini-3-flash', messages: [{ role: 'user', content: first }, ...rest] });
  await turn('one conversation');
  const a = calls.at(-1).sent.request.sessionId;
  await turn('one conversation', [{ role: 'assistant', content: 'yes' }, { role: 'user', content: 'go on' }]);
  const b = calls.at(-1).sent.request.sessionId;
  await turn('another conversation');
  check('later turns of a conversation carry the same session id, and another conversation another', a === b && calls.at(-1).sent.request.sessionId !== a, `${a} ${b} ${calls.at(-1).sent.request.sessionId}`);

  const stream = await chat('antigravity:gemini-3-flash', { stream: true, stream_options: { include_usage: true } });
  const chunks = stream.body.split('\n\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
  check('a stream comes back as chat.completion chunks, closed with the finish reason, the usage and [DONE]',
    stream.status === 200 && stream.headers.get('content-type') === 'text/event-stream' && chunks.length === 4
    && chunks[0].choices[0].delta.role === 'assistant' && chunks[0].choices[0].delta.content === 'hel' && chunks[1].choices[0].delta.content === 'lo'
    && chunks[2].choices[0].finish_reason === 'stop' && chunks[3].usage.total_tokens === 6 && stream.body.trimEnd().endsWith('data: [DONE]'),
    `${stream.status} ${stream.body.slice(0, 500)}`);
  const plain = await chat('antigravity:gemini-3-flash', { stream: true });
  check('without stream_options the usage chunk is left out', plain.body.split('\n\n').filter((l) => l.startsWith('data: {')).length === 3, plain.body.slice(0, 300));

  const tools = await chat('antigravity:agy-tools', { tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }] });
  const toolChoice = JSON.parse(tools.body).choices[0];
  check('a function call comes back as a tool call, and the declared tool went out',
    toolChoice.finish_reason === 'tool_calls' && toolChoice.message.tool_calls[0].function.name === 'read' && toolChoice.message.tool_calls[0].function.arguments === '{"path":"a"}'
    && calls.at(-1).sent.request.tools[0].functionDeclarations[0].name === 'read', tools.body.slice(0, 400));

  const readTool = { tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }] };
  const badUtf8 = await chat('antigravity:agy-badutf8', readTool);
  const badUtf8Stream = await chat('antigravity:agy-badutf8', { ...readTool, stream: true });
  check('a function call with a byte that is not UTF-8 in its arguments is released in neither shape: a 502, and a stream that ends with no call and no [DONE]',
    badUtf8.status === 502 && badUtf8.body.includes('upstream_incomplete') && !badUtf8.body.includes('tool_calls')
    && badUtf8Stream.status === 200 && !badUtf8Stream.body.includes('tool_calls') && !badUtf8Stream.body.includes('[DONE]'),
    `${badUtf8.status} ${badUtf8.body.slice(0, 200)} | ${badUtf8Stream.status} ${badUtf8Stream.body.slice(0, 200)}`);
  const bigInt = await chat('antigravity:agy-bigint', readTool);
  const bigIntStream = await chat('antigravity:agy-bigint', { ...readTool, stream: true });
  check('a function call with an integer past 2^53 in its arguments is released in neither shape, rounded or not',
    bigInt.status === 502 && bigInt.body.includes('upstream_incomplete') && !bigInt.body.includes('900719925474099')
    && bigIntStream.status === 200 && !bigIntStream.body.includes('tool_calls') && !bigIntStream.body.includes('900719925474099') && !bigIntStream.body.includes('[DONE]'),
    `${bigInt.status} ${bigInt.body.slice(0, 200)} | ${bigIntStream.status} ${bigIntStream.body.slice(0, 200)}`);
  const sseError = await chat('antigravity:agy-sseerror', readTool);
  const keepalivesWhole = keepalivesSent;
  const sseErrorStream = await chat('antigravity:agy-sseerror', { ...readTool, stream: true });
  check('a call and its STOP followed by an SSE event named error are released in neither shape, and the answer does not wait on the keepalives that follow',
    sseError.status === 502 && sseError.body.includes('upstream_incomplete') && !sseError.body.includes('tool_calls') && keepalivesWhole < 100
    && sseErrorStream.status === 200 && !sseErrorStream.body.includes('tool_calls') && !sseErrorStream.body.includes('[DONE]') && keepalivesSent < 100,
    `${sseError.status} ${sseError.body.slice(0, 200)} | ${sseErrorStream.status} ${sseErrorStream.body.slice(0, 200)}`);
  // A turn holds 1024 calls, so the proxy lets the upstream go once it has read that many of the stub's twenty thousand.
  // The count is of framed calls, and the allowance past it is two socket reads (Node reads 64 KiB at a time).
  const manyBound = 1024 * oneCallOnWire;
  const manyAllowance = 128 * 1024;
  let since = calls.length;
  const many = await chat('antigravity:agy-manycalls', readTool);
  const manyWhole = await takenByProxy(since);
  since = calls.length;
  const manyStream = await chat('antigravity:agy-manycalls', { ...readTool, stream: true });
  const manyStreamed = await takenByProxy(since);
  check('calls with no finish after them are cut off at the turn\'s bound in both shapes, and the upstream is let go there',
    many.status === 502 && many.body.includes('upstream_incomplete') && stoppedAt(manyWhole, manyBound, manyAllowance)
    && manyStream.status === 200 && !manyStream.body.includes('tool_calls') && !manyStream.body.includes('[DONE]') && stoppedAt(manyStreamed, manyBound, manyAllowance),
    `${many.status} ${many.body.slice(0, 200)} ${manyWhole} | ${manyStream.status} ${manyStreamed} (1024 calls are ${manyBound} on the wire)`);
  since = calls.length;
  const big = await chat('antigravity:agy-bigthoughts', readTool);
  const bigWhole = await takenByProxy(since);
  since = calls.length;
  const bigStream = await chat('antigravity:agy-bigthoughts', { ...readTool, stream: true });
  const bigStreamed = await takenByProxy(since);
  check('an answer is read up to a bound on its bytes: large left-out fields beside small kept ones are cut off at 32 MiB in both shapes, with no call released',
    big.status === 502 && big.body.includes('upstream_incomplete') && !big.body.includes('tool_calls') && stoppedAt(bigWhole, 32 * MIB)
    && bigStream.status === 200 && !bigStream.body.includes('tool_calls') && !bigStream.body.includes('[DONE]') && stoppedAt(bigStreamed, 32 * MIB),
    `${big.status} ${big.body.slice(0, 200)} ${bigWhole} | ${bigStream.status} ${bigStreamed}`);
  since = calls.length;
  const endless = await chat('antigravity:agy-endless');
  const endlessTaken = await takenByProxy(since);
  check('an event that never ends is cut off: the answer is a 502, and the upstream is let go at 16 MiB of it',
    endless.status === 502 && endless.body.includes('upstream_incomplete') && stoppedAt(endlessTaken, 16 * MIB), `${endless.status} ${endless.body.slice(0, 200)} ${endlessTaken}`);
  const noBlank = await chat('antigravity:agy-noblank', readTool);
  const noBlankStream = await chat('antigravity:agy-noblank', { ...readTool, stream: true });
  check('a call and its STOP in an event the stream ends inside are released in neither shape',
    noBlank.status === 502 && noBlank.body.includes('upstream_incomplete') && !noBlank.body.includes('tool_calls')
    && noBlankStream.status === 200 && !noBlankStream.body.includes('tool_calls') && !noBlankStream.body.includes('[DONE]'),
    `${noBlank.status} ${noBlank.body.slice(0, 200)} | ${noBlankStream.status} ${noBlankStream.body.slice(0, 200)}`);
  const badTail = await chat('antigravity:agy-badtail', readTool);
  const badTailStream = await chat('antigravity:agy-badtail', { ...readTool, stream: true });
  check('and so is one in a stream that ends part way through a character',
    badTail.status === 502 && badTail.body.includes('upstream_incomplete') && !badTail.body.includes('tool_calls')
    && badTailStream.status === 200 && !badTailStream.body.includes('tool_calls') && !badTailStream.body.includes('[DONE]'),
    `${badTail.status} ${badTail.body.slice(0, 200)} | ${badTailStream.status} ${badTailStream.body.slice(0, 200)}`);

  const cut = await chat('antigravity:agy-cut');
  check('an answer Antigravity cuts short is a 502, not half an answer passed off as whole', cut.status === 502 && cut.body.includes('upstream_incomplete') && !cut.body.includes('half an ans'), `${cut.status} ${cut.body.slice(0, 200)}`);
  const cutStream = await chat('antigravity:agy-cut', { stream: true });
  check('and a stream that is cut short ends without [DONE]', cutStream.status === 200 && cutStream.body.includes('half an ans') && !cutStream.body.includes('[DONE]') && !cutStream.body.includes('finish_reason":"stop'), cutStream.body.slice(0, 300));

  {
    // The request as text: the number is never a JavaScript number on its way to the proxy.
    const history = (id) => `{"model":"antigravity:gemini-3-flash","messages":[{"role":"user","content":"x"},{"role":"assistant","tool_calls":[{"id":"c1","type":"function","function":{"name":"f","arguments":{"id":${id}}}}]},{"role":"tool","tool_call_id":"c1","content":"r"}]}`;
    const sendText = async (body) => {
      const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ROOT_KEY}` }, body });
      return { status: r.status, body: await r.text() };
    };
    const before = calls.length;
    const rounded = await sendText(history('9007199254740993'));
    check('a request with an integer past 2^53 in a tool call whose arguments are an object is refused, and Antigravity is not asked',
      rounded.status === 400 && rounded.body.includes('cannot be kept exactly') && calls.length === before, `${rounded.status} ${rounded.body.slice(0, 200)}`);
    const asString = await sendText(history('"9007199254740993"'));
    check('while the same digits as a string go through as they were sent',
      asString.status === 200 && calls.length === before + 1 && JSON.stringify(calls.at(-1).sent.request.contents).includes('"id":"9007199254740993"'), `${asString.status} ${asString.body.slice(0, 200)}`);
  }

  const quota = await chat('antigravity:agy-quota');
  const quotaError = JSON.parse(quota.body).error;
  check('Antigravity\'s own refusal reaches the client restated: its status, its message in the chat error shape, and Retry-After',
    quota.status === 429 && quotaError?.message === 'quota exhausted for this account' && quotaError.type === 'upstream_error' && quotaError.code === 'upstream_refused'
    && quota.headers.get('content-type') === 'application/json' && quota.headers.get('retry-after') === '30', `${quota.status} ${quota.body.slice(0, 200)}`);
  const echoedAuth = await chat('antigravity:agy-echo');
  const sentToken = (calls.at(-1)?.auth ?? '').slice('Bearer '.length);
  check('an Antigravity error that repeats the account\'s access token reaches the client without it',
    echoedAuth.status === 401 && sentToken !== '' && echoedAuth.body.includes('invalid credentials: Bearer [REDACTED]') && !echoedAuth.body.includes(sentToken),
    `${echoedAuth.status} ${echoedAuth.body.includes(sentToken)}`);
  const echoedHeaders = await chat('antigravity:agy-headers');
  const headerToken = (calls.at(-1)?.auth ?? '').slice('Bearer '.length);
  check('an error whose headers repeat the access token reaches the client with none of them, and a body that is not JSON as the status alone',
    echoedHeaders.status === 429 && headerToken !== '' && ![...echoedHeaders.headers].some(([, v]) => v.includes(headerToken)) && echoedHeaders.headers.get('retry-after') === null
    && echoedHeaders.headers.get('content-type') === 'application/json' && JSON.parse(echoedHeaders.body).error.message === 'Antigravity answered 429',
    `${echoedHeaders.status} ${JSON.stringify([...echoedHeaders.headers])} ${echoedHeaders.body}`);
  const latin1 = await chat('antigravity:agy-latin1');
  check('an error body that is not UTF-8 is not re-encoded: the client gets the status alone, as JSON, and a Retry-After that is a date',
    latin1.status === 500 && JSON.parse(latin1.body).error.message === 'Antigravity answered 500' && latin1.headers.get('content-type') === 'application/json'
    && latin1.headers.get('retry-after') === 'Wed, 21 Oct 2026 07:28:00 GMT', `${latin1.status} ${latin1.body} ${latin1.headers.get('retry-after')}`);
  const cutBody = await chat('antigravity:agy-cutbody');
  const bigBody = await chat('antigravity:agy-bigbody');
  check('an error body longer than is read gives the status alone, even though its start is a whole JSON error',
    bigBody.status === 429 && bigBody.headers.get('retry-after') === '9' && JSON.parse(bigBody.body).error.message === 'Antigravity answered 429', `${bigBody.status} ${bigBody.body.slice(0, 200)}`);
  check('an error whose body breaks off after a whole JSON error still reaches the client with its status and Retry-After, the message left out',
    cutBody.status === 429 && cutBody.headers.get('retry-after') === '7' && JSON.parse(cutBody.body).error.message === 'Antigravity answered 429',
    `${cutBody.status} ${cutBody.headers.get('retry-after')} ${cutBody.body}`);
  const badDate = await chat('antigravity:agy-baddate');
  check('a Retry-After shaped like a date that is not one is not passed on',
    badDate.status === 503 && badDate.headers.get('retry-after') === null && JSON.parse(badDate.body).error.message === 'try later', `${badDate.status} ${badDate.headers.get('retry-after')}`);
  const redirected = await chat('antigravity:agy-redirect');
  check('a redirect from Antigravity is not followed: the conversation goes nowhere else', redirected.status === 502 && elsewhere === 0, `${redirected.status} ${elsewhere}`);

  const before = calls.length;
  const image = await post('/v1/chat/completions', { model: 'antigravity:gemini-3-flash', messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }] });
  check('a request the translation cannot carry is refused locally and sent nowhere',
    image.status === 400 && image.body.includes('only text content parts') && image.body.includes('unsupported_on_route') && calls.length === before, `${image.status} ${image.body.slice(0, 300)}`);
}

header('requests that are not the account\'s');
{
  const before = calls.length;
  const claudeCalls = claude.calls;
  const messages = await post('/v1/messages', { model: 'antigravity:claude-sonnet-5', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] });
  check('/v1/messages with the prefix is refused locally and reaches no other provider',
    messages.status === 400 && messages.body.includes('/v1/chat/completions only') && claude.calls === claudeCalls && calls.length === before, `${messages.status} ${messages.body.slice(0, 300)}`);
  await chat('gemini-3-flash');
  check('a bare model name never reaches the account, a Gemini one included', calls.length === before, calls.length - before);
  const claudeChat = await chat('claude-sonnet-5', { max_tokens: 16 });
  check('a Claude model still goes to the Claude seat', claude.calls === claudeCalls + 1 && calls.length === before, `${claudeChat.status} ${claude.calls - claudeCalls}`);
  const empty = await chat('antigravity:');
  check('a prefix with no model after it is refused locally', empty.status === 400 && empty.body.includes('needs a model name') && calls.length === before, `${empty.status} ${empty.body.slice(0, 200)}`);

  // The sign-in is expired from here on: a refusal that asked Google for a new token would show in tokenCalls.
  await storeAccount('agy-at-1', 'agy-rt-1', Date.now() - 1000);
  const ask = (key = ROOT_KEY, extraHeaders = {}, port = PROXY_PORT, model = 'antigravity:gemini-3-flash') =>
    post('/v1/chat/completions', { model, messages: [{ role: 'user', content: 'hi' }] }, key, extraHeaders, port);
  const capped = await ask(budgeted);
  check('a key with a daily budget is refused, since Antigravity requests are not metered',
    Boolean(budgeted) && capped.status === 403 && capped.body.includes('key_budget_unmetered') && calls.length === before, `${capped.status} ${capped.body.slice(0, 300)}`);
  const pinned = await ask(ROOT_KEY, { 'x-dario-account': 'main', 'x-dario-admin-token': 'admin-token-for-the-test' });
  check('a request pinned to a Claude seat is refused', pinned.status === 409 && pinned.body.includes('routes to antigravity') && calls.length === before, `${pinned.status} ${pinned.body.slice(0, 300)}`);
  const narrow = await ask(claudeOnly);
  check('a key whose allowlist leaves the model out is refused', Boolean(claudeOnly) && narrow.status === 403 && calls.length === before, `${narrow.status} ${narrow.body.slice(0, 300)}`);
  // dario's own replays come in under the root key, which has no budget for the route to refuse.
  const replay = await ask(ROOT_KEY, { 'x-dario-family-fallback-leg': '1' });
  check('a family-fallback re-send is refused on this route, with no key model list to leave the model out',
    replay.status === 429 && replay.body.includes('fallback_not_allowed') && calls.length === before, `${replay.status} ${replay.body.slice(0, 200)}`);
  const resumed = await ask(ROOT_KEY, { 'x-dario-continuation': '1' });
  check('and so is a continuation leg', resumed.status === 429 && resumed.body.includes('fallback_not_allowed') && calls.length === before, `${resumed.status} ${resumed.body.slice(0, 200)}`);
  const image = await post('/v1/chat/completions', { model: 'antigravity:gemini-3-flash', messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://x.test/a.png' } }] }] });
  check('none of these refusals, nor one for a request the translation cannot carry, refreshed the expired sign-in',
    image.status === 400 && tokenCalls.length === 0 && calls.length === before, `${image.status} ${tokenCalls.length}`);

  await storeAccount('agy-at-1', 'agy-rt-1', Date.now() + HOUR);
  const shadowed = await chat('antigravity:work');
  check('a prefix the client sent is binding even when an alias has that very name: it goes to Antigravity, not to the alias\'s target',
    shadowed.status === 200 && calls.at(-1).sent.model === 'work' && claude.calls === claudeCalls + 1, `${shadowed.status} ${calls.at(-1)?.sent.model} ${claude.calls - claudeCalls}`);
  const aliased = await chat('quick');
  check('an alias whose target carries the prefix is served by the account as the bare model', aliased.status === 200 && calls.at(-1).sent.model === 'gemini-3-flash', `${aliased.status} ${calls.at(-1)?.sent.model}`);
  const under = calls.length;
  const forcedUnder = await ask(ROOT_KEY, {}, PROXY_PORT_2);
  check('under a server-wide --model the prefix is still binding', forcedUnder.status === 200 && calls.length === under + 1 && calls.at(-1).sent.model === 'gemini-3-flash', `${forcedUnder.status} ${calls.length - under}`);
}

header('the client going away aborts the upstream');
{
  await storeAccount('agy-at-1', 'agy-rt-1', Date.now() + HOUR);
  const ac = new AbortController();
  const resp = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${ROOT_KEY}` },
    body: JSON.stringify({ model: 'antigravity:agy-hold', stream: true, messages: [{ role: 'user', content: 'hold' }] }),
    signal: ac.signal,
  }).catch(() => null);
  const reader = resp?.body?.getReader();
  if (reader) await reader.read();   // the first event, so the stream is live end to end
  for (let i = 0; i < 100 && held === 0; i++) await sleep(20);
  ac.abort();
  await reader?.read().catch(() => {});
  for (let i = 0; i < 100 && abortedUpstream === 0; i++) await sleep(20);
  check('aborting the client aborts the request dario had open to Antigravity', held === 1 && abortedUpstream === 1, `held=${held} aborted=${abortedUpstream}`);
}

header('a client gone during the refresh starts no request');
{
  await storeAccount('agy-at-0', 'agy-rt-0', Date.now() - 1000);   // expired, so the route refreshes before any inference
  tokenDelayMs = 300;
  const tokBefore = tokenCalls.length;
  const ac = new AbortController();
  const gone = fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${ROOT_KEY}` },
    body: JSON.stringify({ model: 'antigravity:agy-slow', stream: true, messages: [{ role: 'user', content: 'x' }] }),
    signal: ac.signal,
  }).catch(() => null);
  for (let i = 0; i < 200 && tokenCalls.length === tokBefore; i++) await sleep(10);   // the refresh request has arrived and is sleeping
  ac.abort();
  await gone;
  await sleep(600);   // let the 300ms refresh finish and the route reach the post-refresh guard
  check('a client that leaves mid-refresh is never given a request to Antigravity', tokenCalls.length > tokBefore && calls.filter((c) => c.sent.model === 'agy-slow').length === 0, `tok=${tokenCalls.length - tokBefore} infer=${calls.filter((c) => c.sent.model === 'agy-slow').length}`);
  tokenDelayMs = 50;
  tokenCalls.length = 0;   // the next tests count refreshes from empty
}

header('an access token near expiry');
{
  await storeAccount('agy-at-1', 'agy-rt-1', Date.now() + 60_000);
  const before = calls.length;
  const [a, b] = await Promise.all([chat('antigravity:gemini-3-flash'), chat('antigravity:gemini-3-flash')]);
  check('two requests at once cause one refresh, made with the app\'s client',
    tokenCalls.length === 1 && tokenCalls[0].grant_type === 'refresh_token' && tokenCalls[0].refresh_token === 'agy-rt-1'
    && tokenCalls[0].client_id === 'route-client' && tokenCalls[0].client_secret === 'route-secret', JSON.stringify(tokenCalls.map((t) => Object.keys(t))));
  check('both are sent with the new access token', a.status === 200 && b.status === 200 && calls.slice(before).every((c) => c.auth === 'Bearer agy-at-2'),
    JSON.stringify(calls.slice(before).map((c) => c.auth)));
  const stored = JSON.parse(await readFile(accountFile, 'utf-8'));
  check('the new access token is stored, and the refresh token and the project are kept',
    stored.accessToken === 'agy-at-2' && stored.refreshToken === 'agy-rt-1' && stored.projectId === 'proj-1' && stored.expiresAt > Date.now() + 50 * 60_000, JSON.stringify(Object.keys(stored)));
}

header('a refresh Google rejects');
{
  await storeAccount('agy-at-old', 'agy-rt-dead', Date.now() - 1000);
  tokenAnswer = () => ({ status: 400, body: { error: 'invalid_grant' } });
  const before = calls.length;
  const tokensBefore = tokenCalls.length;
  const r = await chat('antigravity:gemini-3-flash');
  const refusedBody = JSON.parse(r.body);
  check('the client gets a 503 whose error.message names the account and the way back in',
    r.status === 503 && refusedBody.account === 'solo' && refusedBody.error.type === 'server_error' && refusedBody.error.code === 'antigravity_account_unavailable'
    && refusedBody.error.message.includes('"solo"') && refusedBody.error.message.includes('dario add antigravity solo --accept-risk') && r.headers.get('x-dario-upstream-rejection') === 'credential_rejected',
    `${r.status} ${r.body.slice(0, 300)}`);
  check('Antigravity is not asked with the expired token', calls.length === before, calls.length - before);
  const again = await chat('antigravity:gemini-3-flash');
  check('the rejected refresh token is not offered again', again.status === 503 && tokenCalls.length === tokensBefore + 1, tokenCalls.length - tokensBefore);

  await storeAccount('agy-at-new', 'agy-rt-new', Date.now() + HOUR);
  const fresh = await chat('antigravity:gemini-3-flash');
  check('a new sign-in serves again', fresh.status === 200 && calls.at(-1).auth === 'Bearer agy-at-new', `${fresh.status} ${calls.at(-1)?.auth}`);
}

header('a refresh Google answers with an error or a non-token');
{
  await storeAccount('agy-at-old', 'agy-rt-3', Date.now() - 1000);
  tokenAnswer = () => ({ status: 502, body: { error: 'bad gateway' } });
  const down = await chat('antigravity:gemini-3-flash');
  const downMessage = JSON.parse(down.body).error?.message ?? '';
  check('the client gets a 503 whose error.message says the next request tries again, not to sign in again',
    down.status === 503 && downMessage.includes('(502 from the Google token endpoint)') && downMessage.includes('The next request tries again') && !downMessage.includes('dario add antigravity') && down.headers.get('x-dario-upstream-rejection') === null,
    `${down.status} ${down.body.slice(0, 300)}`);
  const before = calls.length;
  const claudeCalls = claude.calls;
  tokenAnswer = () => ({ status: 200, body: { unexpected: true } });
  const odd = await chat('antigravity:gemini-3-flash');
  check('a 200 that is not a token is a 503 too, saying Google gave no usable answer, and the request goes nowhere else',
    odd.status === 503 && JSON.parse(odd.body).error.message.includes('no usable answer from the Google token endpoint') && calls.length === before && claude.calls === claudeCalls,
    `${odd.status} ${calls.length - before} ${claude.calls - claudeCalls} ${odd.body.slice(0, 200)}`);
  tokenAnswer = () => ({ status: 307, body: {}, location: `http://127.0.0.1:${GOOGLE_PORT}/elsewhere` });
  const redirected = await chat('antigravity:gemini-3-flash');
  check('a redirect from the token endpoint is not followed: the refresh token goes nowhere else', redirected.status === 503 && elsewhere === 0 && calls.length === before,
    `${redirected.status} ${elsewhere}`);
  tokenAnswer = () => ({ status: 200, body: { access_token: 'agy-at-4', expires_in: 3600 } });
  const back = await chat('antigravity:gemini-3-flash');
  check('and the next request refreshes again, once Google answers', back.status === 200 && calls.at(-1).auth === 'Bearer agy-at-4', `${back.status} ${calls.at(-1)?.auth}`);
}

header('a store that cannot be listed');
{
  // A file where the store's directory should be: the listing fails with something other than "not there".
  const storeDir = join(tmpHome, '.dario', 'antigravity-accounts');
  await rename(storeDir, `${storeDir}.aside`);
  await writeFile(storeDir, 'not a directory');
  const before = calls.length;
  const claudeCalls = claude.calls;
  const prefixed = await chat('antigravity:gemini-3-flash');
  // A proxy started now: the listing at startup fails too.
  const PROXY_PORT_3 = await freePort();
  const linesBefore = stderr.length;
  await startProxy({
    port: PROXY_PORT_3, host: '127.0.0.1', verbose: false, passthrough: false, noLiveCapture: true,
    pacingMinMs: 0, pacingJitterMs: 0, overageGuardEnabled: false, fetchImpl: anthropicFetch,
  });
  await ready(PROXY_PORT_3);
  const startedHealth = await fetch(`http://127.0.0.1:${PROXY_PORT_3}/health`).then((r) => r.status, () => 0);
  const startedPrefixed = await post('/v1/chat/completions', { model: 'antigravity:gemini-3-flash', messages: [{ role: 'user', content: 'hi' }] }, ROOT_KEY, {}, PROXY_PORT_3);
  const startedWarned = stderr.slice(linesBefore).some((l) => l.includes('WARNING: the Antigravity account store') && l.includes('could not be read'));
  await unlink(storeDir);
  await rename(`${storeDir}.aside`, storeDir);
  const prefixedError = JSON.parse(prefixed.body).error;
  check('a prefixed request is answered 503 with the reason in error.message, not "no account stored", and goes to no provider',
    prefixed.status === 503 && prefixedError?.type === 'server_error' && prefixedError.message.includes('could not be read') && calls.length === before && claude.calls === claudeCalls,
    `${prefixed.status} ${prefixed.body.slice(0, 300)} ${calls.length - before} ${claude.calls - claudeCalls}`);
  check('a proxy started while the store cannot be listed starts, warns on stderr that it could not be read, and answers a prefixed request 503',
    startedHealth === 200 && startedWarned && startedPrefixed.status === 503 && (JSON.parse(startedPrefixed.body).error?.message ?? '').includes('could not be read'),
    `${startedHealth} ${startedWarned} ${startedPrefixed.status} ${startedPrefixed.body.slice(0, 200)}`);
  const back = await chat('antigravity:gemini-3-flash');
  check('and the route serves again once the store can be listed', back.status === 200, back.status);
}

header('an alias on /v1/responses');
{
  // The translation renames a model sent with reasoning effort (quick becomes quick:high). An alias is
  // found under the name the client sent and under the renamed one, so the request is refused and goes to no provider.
  const viaResponses = async (port, model = 'quick') => {
    const before = calls.length;
    const claudeBefore = claude.calls;
    const r = await post('/v1/responses', { model, input: 'hi', reasoning: { effort: 'high' } }, ROOT_KEY, {}, port);
    return r.status === 400 && r.body.includes('/v1/chat/completions only') && calls.length === before && claude.calls === claudeBefore
      ? 'refused' : `${r.status} ${r.body.slice(0, 160)} ${calls.length - before} ${claude.calls - claudeBefore}`;
  };
  const plain = await viaResponses(PROXY_PORT);
  const underOverride = await viaResponses(PROXY_PORT_2);
  check('an alias to antigravity: sent on /v1/responses with reasoning effort is refused and reaches no provider, with or without a server-wide --model',
    plain === 'refused' && underOverride === 'refused', `${plain} | ${underOverride}`);
  const renamedAlias = await viaResponses(PROXY_PORT_2, 'fast');
  check('and so is one whose alias is written under the renamed name (fast:high), which only the translated name matches', renamedAlias === 'refused', renamedAlias);
}

header('a Retry-After that is a credential');
{
  const direct = async (accessToken) => {
    const got = { status: 0, headers: {}, body: '' };
    const res = Object.assign(new EventEmitter(), {
      destroyed: false, headersSent: false,
      writeHead(status, headers) { this.headersSent = true; got.status = status; got.headers = headers; }, write(s) { got.body += s; return true; }, end(s) { got.body += s ?? ''; },
    });
    await forwardToAntigravity(
      res, { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }, 'agy-retrytoken', { on: false, includeUsage: false },
      { alias: 'digits', accessToken, refreshToken: 'agy-rt-digits', expiresAt: Date.now() + 3_600_000, projectId: 'proj-digits', clientId: 'client-digits', clientSecret: 'secret-digits' },
      '*', {}, 5000, false,
    );
    return got;
  };
  const echoed = await direct('1234567');
  check('an access token of digits echoed as the Retry-After does not reach the client as a delay',
    echoed.status === 429 && !Object.keys(echoed.headers).some((h) => h.toLowerCase() === 'retry-after') && !JSON.stringify(echoed.headers).includes('1234567')
    && JSON.parse(echoed.body).error.message === 'slow down', `${echoed.status} ${JSON.stringify(echoed.headers)} ${echoed.body}`);
}

header('a client that stays connected and never drains');
{
  // A response whose write always says "full" and never drains or closes; the upstream sends one event and holds.
  const stuck = Object.assign(new EventEmitter(), {
    destroyed: false, headersSent: false, writes: 0, ended: false,
    writeHead() { this.headersSent = true; }, write() { this.writes++; return false; }, end() { this.ended = true; },
  });
  const forwarded = forwardToAntigravity(
    stuck, { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }, 'agy-hold', { on: true, includeUsage: false },
    { alias: 'drain', accessToken: 'agy-at-drain', refreshToken: 'agy-rt-drain', expiresAt: Date.now() + 3_600_000, projectId: 'proj-drain', clientId: 'client-drain', clientSecret: 'secret-drain' },
    '*', {}, 400, false,
  ).then(() => 'returned');
  const outcome = await Promise.race([forwarded, sleep(8000).then(() => 'still waiting')]);
  check('the wait for it to drain ends at the upstream deadline, and the request is let go',
    outcome === 'returned' && stuck.writes === 1 && stuck.ended === true, `${outcome} ${stuck.writes} ${stuck.ended}`);
}

console.log = origLog;
console.error = origError;
console.log(`\n${pass} pass, ${fail} fail`);
google.close();
process.exit(fail ? 1 : 0);
