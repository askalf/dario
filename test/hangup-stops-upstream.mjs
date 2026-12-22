// A client that hangs up stops the generation on an OpenAI-compatible backend, and on a
// ChatGPT seat when it left before dario had sent the request on. test/client-hangup-frees-slot.mjs
// covers the Claude route.

import http from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

let pass = 0, fail = 0;
const print = process.stdout.write.bind(process.stdout);
const check = (name, cond, detail) => {
  if (cond) { print(`  OK ${name}\n`); pass++; }
  else { print(`  FAIL ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}\n`); fail++; }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (await cond()) return true; return false; };

const home = mkdtempSync(join(tmpdir(), 'dario-hangup-'));
Object.assign(process.env, { HOME: home, USERPROFILE: home, DARIO_IGNORE_CC_CREDENTIALS: '1', DARIO_CODEX_USAGE_POLL_MS: '0' });

// One stand-in for both: `up` counts generations started and those whose connection dario closed.
const up = { started: 0, closed: 0 };
// The model list is held back until `sendModels` is called, so the client is gone before it arrives.
let modelsHeld = null, modelsAsked = 0;
const stand = http.createServer(async (req, res) => {
  if (req.url.includes('/models')) {
    modelsAsked++;
    await modelsHeld;
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ models: [{ slug: 'gpt-target', visibility: 'list' }] }));
  }
  for await (const _ of req) { /* the body */ }
  up.started++;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const t = setInterval(() => res.write('data: {"id":"c","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"x "},"finish_reason":null}]}\n\n'), 20);
  res.on('close', () => { clearInterval(t); up.closed++; });
});
await new Promise((r) => stand.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${stand.address().port}`;
process.env.DARIO_CODEX_BASE_URL = base;
const put = (dir, name, value) => { mkdirSync(join(home, '.dario', dir), { recursive: true }); writeFileSync(join(home, '.dario', dir, `${name}.json`), JSON.stringify(value)); };
put('backends', 'paid', { provider: 'openai', name: 'paid', apiKey: 'k', baseUrl: `${base}/v1` });
put('codex-accounts', 'gpt', { alias: 'gpt', accessToken: 'c', refreshToken: 'r', expiresAt: Date.now() + 6 * 3_600_000, accountId: 'acct' });

const { startProxy } = await import('../dist/proxy.js');
const { clearCodexModelCache } = await import('../dist/codex-backend.js');
for (const m of ['log', 'warn', 'error']) console[m] = () => {};
const port = await freePort();
await startProxy({ host: '127.0.0.1', port, noClaudeAuth: true, noLiveCapture: true, pacingMinMs: 0, pacingJitterMs: 0, fetchImpl: async () => new Response('{"data":[]}', { headers: { 'content-type': 'application/json' } }) });
const active = async () => (await (await fetch(`http://127.0.0.1:${port}/health`)).json()).queue.active;
const send = (path, body, onData) => {
  const r = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json' } }, (m) => {
    let n = 0;
    m.on('data', () => onData?.(++n, () => r.destroy())); m.on('error', () => {});
  });
  r.on('error', () => {});
  r.end(JSON.stringify(body));
  return () => r.destroy();
};
const messages = [{ role: 'user', content: 'hi' }];

print('\n=== an OpenAI-compatible backend: the client hangs up mid-stream ===\n');
{
  let gone = false;
  send('/v1/chat/completions', { model: 'gpt-4o', stream: true, messages }, (n, hangUp) => { if (n === 3) { gone = true; hangUp(); } });
  check('the stream was being read when the client left', await until(() => gone, 5_000));
  check('the generation is stopped', await until(() => up.closed === 1, 3_000), up);
  check('and the slot is free', await until(async () => (await active()) === 0, 3_000), await active());
}

for (const [path, body] of [
  ['/v1/chat/completions', { model: 'gpt-target', stream: true, messages }],
  ['/v1/messages', { model: 'gpt-target', max_tokens: 50, stream: true, messages }],
  ['/v1/responses', { model: 'gpt-target', stream: true, store: false, input: 'hi' }],
]) {
  print(`\n=== a ChatGPT seat, ${path}: the client leaves before the request is sent on ===\n`);
  up.started = 0; up.closed = 0; modelsAsked = 0;
  let sendModels;
  modelsHeld = new Promise((r) => { sendModels = r; });
  clearCodexModelCache();
  const hangUp = send(path, body);
  check('the request is waiting on the model list', await until(async () => modelsAsked === 1 && (await active()) === 1, 5_000), modelsAsked);
  hangUp();
  await sleep(150); // dario sees the closed connection
  sendModels();
  check('its slot is given back', await until(async () => (await active()) === 0, 4_000), await active());
  await sleep(150);
  check('no generation was started', up.started === 0, up);
}

stand.closeAllConnections?.(); stand.close();
rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
print(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
