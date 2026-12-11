#!/usr/bin/env node
// Proxy-level proof that a seat whose token the backend refuses, and whose
// refresh is refused too, rests like a 429'd seat (dario#2034).
//
// The forwarders already reported such a 401 as a decline, but the proxy's
// decline handler cooled only on 429. The seat stayed askable, so every request
// that picked it sent the rejected token to the backend again before moving on.
//
// Asserted on observed traffic, as test/codex-pool-seat-rotation.mjs does:
// which seat's bearer the stub backend saw, and how often the token endpoint
// was asked. Hermetic: mkdtemp HOME with two seats, a loopback backend and
// token endpoint, Anthropic via fetchImpl.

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

const CODEX_PORT = await freePort();
const PROXY_PORT = await freePort();
const LISTED_SLUG = 'gpt-5.6-sol';

// Seats whose token the backend refuses, and every bearer it saw on /responses.
const state = { refused: new Set(), seen: [] };
const bearerAlias = (req) => {
  const m = /codex-at-([a-z0-9]+)/i.exec(req.headers['authorization'] || '');
  return m ? m[1] : null;
};

const codexStub = createServer((req, res) => {
  const alias = bearerAlias(req);
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [{ slug: LISTED_SLUG, visibility: 'list' }] }));
    return;
  }
  if (req.url.startsWith('/responses')) {
    req.on('data', () => {});
    req.on('end', () => {
      state.seen.push(alias);
      if (state.refused.has(alias)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Your session has ended. Please log in again.', type: 'invalid_request_error' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"response.created","response":{"id":"resp_1"}}\n\n');
      res.write('data: {"type":"response.output_text.delta","delta":"ok"}\n\n');
      res.write('data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
      res.end();
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

// A token endpoint that refuses: the refresh token is dead too. It counts what it is asked.
let tokenPosts = 0;
const tokenServer = createServer((req, res) => {
  tokenPosts += 1;
  req.on('data', () => {});
  req.on('end', () => { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"invalid_grant"}'); });
});
await new Promise((r) => tokenServer.listen(0, '127.0.0.1', r));

// HOME before importing proxy.js: the accounts modules resolve dirs at load.
const tmpHome = await mkdtemp(join(tmpdir(), 'dario-seat-auth-decline-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
process.env.DARIO_CODEX_TOKEN_URL = `http://127.0.0.1:${tokenServer.address().port}/token`;
delete process.env.DARIO_CODEX_ACCOUNT;

const SIX_HOURS = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: SIX_HOURS, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'codex-accounts'), { recursive: true });
// 'alpha' sorts first, so a fresh pool picks it; 'bravo' is the peer.
for (const alias of ['alpha', 'bravo']) {
  await writeFile(join(tmpHome, '.dario', 'codex-accounts', `${alias}.json`), JSON.stringify({
    alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt: SIX_HOURS,
  }));
}

const { startProxy } = await import('../dist/proxy.js');

const anthropicFetch = async (url) => {
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  return new Response(JSON.stringify({ error: { message: 'claude fallback' } }), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
};

const server = await startProxy({
  port: PROXY_PORT, host: '127.0.0.1', verbose: false,
  passthrough: false, fetchImpl: anthropicFetch,
});

const ask = async () => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: LISTED_SLUG, max_tokens: 16,
      messages: [{ role: 'user', content: `auth decline probe ${Math.random()}` }],
    }),
  });
  await r.text().catch(() => '');
  return r.status;
};

header('a refused token whose refresh is refused too: the peer serves the request');
{
  state.refused.add('alpha');
  const status = await ask();
  const touched = state.seen.slice();
  check('the client got a 200', status === 200, String(status));
  check('alpha was tried first and bravo served', touched[0] === 'alpha' && touched.at(-1) === 'bravo', touched.join(','));
  check('the token endpoint was asked once', tokenPosts === 1, String(tokenPosts));
}

header('the refused seat now rests: the next requests skip it');
{
  state.seen.length = 0;
  for (let i = 0; i < 3; i++) {
    const status = await ask();
    check(`request ${i + 2} succeeded`, status === 200, String(status));
  }
  check('alpha\'s rejected token was not sent again', !state.seen.includes('alpha'), state.seen.join(','));
  check('bravo served each request directly', state.seen.length === 3 && state.seen.every((a) => a === 'bravo'), state.seen.join(','));
  check('and the token endpoint was not asked again', tokenPosts === 1, String(tokenPosts));
}

server?.close?.();
codexStub.close();
tokenServer.close();
console.log(`
${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
