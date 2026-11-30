#!/usr/bin/env node
// dario#1959: a request for a Grok model must reach xAI through the real
// request handler, not just through route(). The Codex engine learned this the
// hard way (dario#1137): its routing and translation were both right and every
// request still died at an empty-pool guard that ran first.
//
// Hermetic: a real proxy on loopback, HOME pointed at a scratch directory
// holding one Grok sign-in and no Claude login, and DARIO_GROK_BASE_URL
// pointed at a local stub that serves /models and /responses. No network.

import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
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

const PROXY_PORT = await freePort();
const STUB_PORT = await freePort();
const BASE = `http://127.0.0.1:${PROXY_PORT}`;
const LISTED = 'grok-4.7';
const REFUSED = 'grok-4.7-refused';

// ---------------------------------------------------------------------------
// Stub api.x.ai: /models lists two ids, /responses streams or answers one
// body, and refuses one model with the 403 users of other tools report.
// ---------------------------------------------------------------------------
const seen = { models: 0, responses: 0, lastBody: null, lastAuth: null, lastUA: null };
const stub = createServer((req, res) => {
  if (req.url === '/models') {
    seen.models++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: LISTED, object: 'model' }, { id: REFUSED, object: 'model' }] }));
    return;
  }
  if (req.url === '/responses') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.responses++;
      seen.lastAuth = req.headers['authorization'] ?? null;
      seen.lastUA = req.headers['user-agent'] ?? null;
      seen.lastBody = JSON.parse(Buffer.concat(chunks).toString());
      if (seen.lastBody.model === REFUSED) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'You have either run out of available resources or do not have an active Grok subscription' }));
        return;
      }
      const usage = { input_tokens: 3, output_tokens: 4 };
      if (seen.lastBody.stream !== true) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'resp_plain', object: 'response', status: 'completed', output: [], usage }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"response.created","response":{"id":"resp_abc"}}\n\n');
      res.write('data: {"type":"response.output_text.delta","delta":"hi from grok"}\n\n');
      res.write(`data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output: [], usage } })}\n\n`);
      res.end();
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => stub.listen(STUB_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-grok-route-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_GROK_BASE_URL = `http://127.0.0.1:${STUB_PORT}`;
await mkdir(join(tmpHome, '.dario', 'grok'), { recursive: true });
const accountFile = join(tmpHome, '.dario', 'grok', 'account.json');
await writeFile(accountFile, JSON.stringify({
  accessToken: 'grok-access-token', refreshToken: 'grok-refresh-token', expiresAt: Date.now() + 6 * 3_600_000, grantedAt: Date.now(),
}));

const { startProxy, requiresClaudeLogin } = await import('../dist/proxy.js');

header('startup gate: a stored Grok sign-in is a credential');
check('empty pool + another subscription → no Claude login demanded', requiresClaudeLogin(0, false, false, false, true) === false);

// The Anthropic-upstream seam throws: a request that reaches the Claude path
// with a pool would fail loudly instead of touching the network.
const noNetwork = async (url) => { throw new Error(`unexpected upstream fetch: ${url}`); };
await startProxy({ port: PROXY_PORT, host: '127.0.0.1', passthrough: true, verbose: false, noLiveCapture: true, fetchImpl: noNetwork });
for (let i = 0; i < 50; i++) {
  try { await fetch(`${BASE}/health`); break; } catch { await sleep(100); }
}
const post = (path, body) => fetch(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

header('empty Claude pool + listed Grok model → xAI, not 503');
{
  const res = await post('/v1/chat/completions', { model: LISTED, messages: [{ role: 'user', content: 'ping' }] });
  const json = await res.json();
  check('chat: 200', res.status === 200, `${res.status} ${JSON.stringify(json)}`);
  check('chat: translated back', json.object === 'chat.completion' && json.choices?.[0]?.message?.content === 'hi from grok', JSON.stringify(json));
  check('the sign-in\'s token went to xAI', seen.lastAuth === 'Bearer grok-access-token', String(seen.lastAuth));
  check('dario named itself', /^dario\//.test(String(seen.lastUA)), String(seen.lastUA));
  check('the upstream body was Responses-shaped', Array.isArray(seen.lastBody.input) && seen.lastBody.messages === undefined);
}
{
  const res = await post('/v1/messages', { model: LISTED, max_tokens: 64, messages: [{ role: 'user', content: 'ping' }] });
  const json = await res.json();
  check('messages: 200 Anthropic message', res.status === 200 && json.type === 'message' && json.content?.[0]?.text === 'hi from grok', `${res.status} ${JSON.stringify(json)}`);
}
{
  const res = await post('/v1/messages', { model: LISTED, max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'ping' }] });
  const text = await res.text();
  check('messages stream: Anthropic SSE', res.status === 200 && text.includes('event: message_start') && text.includes('hi from grok') && text.includes('event: message_stop'), text.slice(0, 200));
}
{
  const before = seen.responses;
  const res = await post('/v1/responses', { model: LISTED, input: 'ping', seed: 3 });
  const json = await res.json();
  check('responses: passed through as one body', res.status === 200 && json.id === 'resp_plain' && seen.responses === before + 1, `${res.status} ${JSON.stringify(json)}`);
  check('responses: sent as written, less seed', seen.lastBody.input === 'ping' && !('seed' in seen.lastBody) && seen.lastBody.stream === undefined);
}

header('prefixes and suffixes');
{
  const res = await post('/v1/chat/completions', { model: 'xai:grok-5-unlisted', messages: [{ role: 'user', content: 'ping' }] });
  check('an xai: prefix routes an unlisted name, prefix stripped', res.status === 200 && seen.lastBody.model === 'grok-5-unlisted', `${res.status} ${JSON.stringify(seen.lastBody)}`);
  await res.text();
}
{
  const res = await post('/v1/messages', { model: `${LISTED}:high`, max_tokens: 64, messages: [{ role: 'user', content: 'ping' }] });
  check('an effort suffix becomes reasoning.effort on the listed model', res.status === 200 && seen.lastBody.model === LISTED && seen.lastBody.reasoning?.effort === 'high', JSON.stringify(seen.lastBody));
  await res.text();
}

header('a plan xAI refuses');
{
  const before = seen.responses;
  const res = await post('/v1/messages', { model: REFUSED, max_tokens: 64, messages: [{ role: 'user', content: 'ping' }] });
  const json = await res.json();
  check('403 permission_error with xAI\'s words', res.status === 403 && json.error?.type === 'permission_error' && /active Grok subscription/.test(json.error?.message), JSON.stringify(json));
  check('asked once: no refresh, no retry', seen.responses === before + 1);
}

header('/v1/models');
{
  const json = await (await fetch(`${BASE}/v1/models`)).json();
  const entry = json.data.find((m) => m.id === LISTED);
  check('the Grok model is advertised, owned_by xai', entry?.owned_by === 'xai', JSON.stringify(entry));
}

header('Claude-bound requests still get the empty-pool 503');
{
  const res = await post('/v1/chat/completions', { model: 'claude-opus-5', messages: [{ role: 'user', content: 'ping' }] });
  const json = await res.json();
  check('503 "No account configured"', res.status === 503 && json.error === 'No account configured', `${res.status} ${JSON.stringify(json)}`);
}

header('signed out');
{
  await rm(accountFile);
  const res = await post('/v1/chat/completions', { model: 'grok:grok-4.7', messages: [{ role: 'user', content: 'ping' }] });
  const json = await res.json();
  check('a grok: prefix with no sign-in is answered about Grok', res.status === 400 && /dario grok login/.test(json.error?.message ?? ''), `${res.status} ${JSON.stringify(json)}`);
}

stub.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
