#!/usr/bin/env node
// A client that hangs up frees its slot and stops the Claude generation.
//
// The abort was wired to the request's 'close', which fires once the request
// body has been read, before the handler was attached. A hang-up therefore
// reached nobody: the next write to the gone client parked the handler, which
// held its concurrency slot until the upstream timeout (five minutes by
// default). Seen on a live proxy with five slots (2026-12-15).
//
// Hermetic: ProxyOptions.fetchImpl streams an SSE that never ends, in API-key
// mode, and honours the abort signal as a real fetch does.

import http from 'node:http';
import { startProxy } from '../dist/proxy.js';
import { freePort } from './helpers/free-port.mjs';

const out = console.log.bind(console);
let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { out(`  OK ${name}`); pass++; }
  else { out(`  FAIL ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`); fail++; }
};
const header = (n) => out(`\n=== ${n} ===`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await cond()) return true;
  return false;
};
for (const m of ['log', 'error', 'warn']) console[m] = () => {};

const UPSTREAM_TIMEOUT_MS = 30_000;
const DELTA = new TextEncoder().encode('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"x "}}\n\n');

// `chunks`: how many deltas before the upstream ends its stream by itself.
const proxy = async ({ chunks = Infinity, ...opts } = {}) => {
  const up = { started: 0, aborted: 0, ended: 0 };
  const port = await freePort();
  await startProxy({
    host: '127.0.0.1', port, upstreamApiKey: 'sk-ant-test-not-a-real-key', noClaudeAuth: true,
    maxConcurrent: 1, upstreamTimeoutMs: UPSTREAM_TIMEOUT_MS, pacingMinMs: 0, ...opts, noLiveCapture: true,
    fetchImpl: async (url, init) => {
      if (!String(url).includes('/v1/messages')) return new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
      const signal = init?.signal;
      if (signal?.aborted) { up.aborted++; throw signal.reason; }
      up.started++;
      let timer, sent = 0;
      return new Response(new ReadableStream({
        start(c) {
          timer = setInterval(() => {
            if (sent++ < chunks) { c.enqueue(DELTA); return; }
            clearInterval(timer); up.ended++; c.close();
          }, 20);
          signal?.addEventListener('abort', () => {
            clearInterval(timer); up.aborted++;
            try { c.error(signal.reason); } catch { /* already closed */ }
          });
        },
        cancel() { clearInterval(timer); },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    },
  });
  const active = async () => (await (await fetch(`http://127.0.0.1:${port}/health`)).json()).queue.active;
  await until(async () => active().then(() => true, () => false), 5_000);
  // Sends a streaming request; `onData(n, hangUp)` runs on its nth data event.
  const send = (path, onData) => {
    const body = JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'hi' }] });
    const r = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (m) => {
      let n = 0;
      m.on('data', () => onData?.(++n, () => r.destroy()));
      m.on('error', () => {});
    });
    r.on('error', () => {});
    r.end(body);
    return () => r.destroy();
  };
  return { up, active, send };
};

for (const path of ['/v1/messages', '/v1/chat/completions']) {
  header(`${path}: the client hangs up mid-stream`);
  const { up, active, send } = await proxy();
  let gone = false;
  send(path, (n, hangUp) => { if (n === 3) { gone = true; hangUp(); } });
  check('the stream was being read when the client left', await until(() => gone, 5_000));
  check('its slot is free long before the upstream timeout', await until(async () => (await active()) === 0, 5_000), await active());
  check('the upstream request was aborted', up.aborted === 1, up);
}

header('the client hangs up while its request waits out the pacing gap');
{
  const { up, active, send } = await proxy({ pacingMinMs: 1_500, maxConcurrent: 2 });
  let first = null;
  const hangUpFirst = send('/v1/messages', (n) => { first = n; });
  check('a first request is streaming', await until(() => first !== null, 5_000));
  const hangUpSecond = send('/v1/messages');
  check('the second holds the other slot', await until(async () => (await active()) === 2, 1_000), await active());
  hangUpSecond();
  check('the second gives its slot back when its wait is over', await until(async () => (await active()) === 1, 5_000), await active());
  check('and starts no generation', up.started === 1, up);
  hangUpFirst();
  check('the first is freed as well', await until(async () => (await active()) === 0, 5_000), await active());
}

header('--drain-on-close still reads the answer to its end');
{
  const { up, active, send } = await proxy({ drainOnClose: true, chunks: 50 });
  send('/v1/messages', (n, hangUp) => { if (n === 3) hangUp(); });
  check('the slot is freed once the upstream has finished', await until(async () => up.ended === 1 && (await active()) === 0, 5_000), [up, await active()]);
  check('the upstream request was not aborted', up.aborted === 0, up);
}

out(`\nclient-hangup-frees-slot: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
