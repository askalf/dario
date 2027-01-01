#!/usr/bin/env node
// Starting dario on an API-key backend alone: no Claude login, no ChatGPT plan, no flag. Runs the real
// command in a home of its own, as somebody who has just installed dario would.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv } from './helpers/offline-proxy.mjs';

isolateProxyEnv();
let pass = 0;
const check = async (label, fn) => { await fn(); console.log(`  OK ${label}`); pass++; };
const { answersLine } = await import('../dist/proxy.js');
const { oauthCheckRow } = await import('../dist/doctor-core.js');
const { buildHealthResponse } = await import('../dist/health-response.js');

await check('the startup line names what answers', () => {
  assert.equal(answersLine('your Claude plan', 0, []), 'Your Claude plan answers here.');
  assert.equal(answersLine('your 3 Claude seats', 0, []), 'Your 3 Claude seats answer here.');
  assert.equal(answersLine('your Claude plan', 1, ['desk', 'openrouter']), 'Your Claude plan, your ChatGPT plan, `desk` and `openrouter` answer here.');
  assert.equal(answersLine(null, 0, ['desk']), '`desk` answers here.');
  assert.equal(answersLine(null, 2, []), 'Your 2 ChatGPT seats answer here.');
  assert.match(answersLine(null, 0, []), /^Nothing answers here yet/);
});

await check('no Claude login is a failure only when nothing else answers', () => {
  const row = (legacyStatus, others, poolTotal = 0) => oauthCheckRow({ legacyStatus, legacyCanRefresh: false, poolHealthy: 0, poolTotal, others }).status;
  assert.equal(row('none', ['`desk`']), 'info');
  assert.equal(row('none', []), 'fail');
  assert.equal(row('expired', ['`desk`']), 'fail', 'a login that broke is still said');
  assert.equal(row('none', ['`desk`'], 1), 'fail', 'and so is a seat that did');
  const health = (s) => buildHealthResponse({ status: 'none', ...s }, 0, false).httpStatus;
  assert.deepEqual([health({ backendServes: true }), health({ backendServes: false }), health({})], [200, 503, 503]);
});

const home = await mkdtemp(join(tmpdir(), 'dario-start-'));
const env = { ...process.env, HOME: home, USERPROFILE: home, DARIO_NO_BUN: '1', DARIO_IGNORE_CC_CREDENTIALS: '1', DARIO_QUIET_TLS: '1' };
const cli = (...args) => spawnSync(process.execPath, ['dist/cli.js', ...args], { env, encoding: 'utf8', timeout: 30_000 });
const server = createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }] }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = await freePort();
let proxy;
try {
  await check('with nothing set up it stops, and says the three ways to go on', () => {
    const r = cli('proxy', `--port=${port}`, '--no-live-capture');
    assert.equal(r.status, 1);
    for (const way of ['dario login', 'dario add altman', 'dario backend add']) assert(r.stderr.includes(way), way);
  });

  await check('with a backend saved it starts, answers, and is healthy', async () => {
    assert.equal(cli('backend', 'add', 'desk', '--key=unused', `--base-url=http://127.0.0.1:${server.address().port}/v1`).status, 0);
    proxy = spawn(process.execPath, ['dist/cli.js', 'proxy', `--port=${port}`, '--no-live-capture'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    proxy.stdout.on('data', (d) => { out += d; });
    proxy.stderr.on('data', (d) => { out += d; });
    for (let i = 0; i < 200 && !out.includes('answers here.'); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(out, /`desk` answers here\.\n +A backend's model goes by its name: desk:<model>/);
    assert(out.includes(`OPENAI_BASE_URL=http://localhost:${port}/v1`));
    assert.match(out, /Claude: no login, so Claude models are refused/);
    assert.doesNotMatch(out, /Extra Usage|OAuth:|subscription is now/);
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${base}/health`)).status, 200);
    const ask = (model) => fetch(`${base}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, max_tokens: 9, messages: [{ role: 'user', content: 'hi' }] }) });
    const answered = await ask('desk:m');
    assert.equal(answered.status, 200);
    assert.equal((await answered.json()).content[0].text, 'hello');
    assert((await ask('claude-sonnet-5')).status >= 400, 'a Claude model has nobody to answer it');
    assert.match(cli('doctor').stdout, /\[INFO\] +OAuth +no Claude login, and none needed for `desk`/);
  });
  console.log(`\n${pass} checks passed`);
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  if (proxy) { const gone = new Promise((r) => proxy.on('exit', r)); proxy.kill(); await gone; }
  server.close();
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
process.exit(process.exitCode ?? 0);
