#!/usr/bin/env node
// Starting dario on an API-key backend alone: no Claude login, no ChatGPT plan, no flag. Runs the real
// command in a home of its own, as somebody who has just installed dario would. That a paused ChatGPT
// seat is not named is checked in codex-pause-proxy.mjs, which has such seats.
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
const { clientSettings } = await import('../dist/proxy.js');
const { answersLine } = await import('../dist/answers.js');
const { prefixOf, reachableBackends } = await import('../dist/openai-backend.js');
const { presetBaseUrl } = await import('../dist/backend-presets.js');
const { oauthCheckRow } = await import('../dist/doctor-core.js');
const { buildHealthResponse } = await import('../dist/health-response.js');

await check('the startup line names what answers', () => {
  assert.equal(answersLine(['your Claude plan']), 'Your Claude plan answers here.');
  assert.equal(answersLine(['your 3 Claude seats']), 'Your 3 Claude seats answer here.');
  assert.equal(answersLine(['your Claude plan', 'your ChatGPT plan', '`desk`', '`openrouter`']), 'Your Claude plan, your ChatGPT plan, `desk` and `openrouter` answer here.');
  assert.equal(answersLine(['`desk`']), '`desk` answers here.');
  assert.match(answersLine([]), /^Nothing answers here yet/);
});

await check('the settings it prints are ones that work', () => {
  assert.deepEqual(clientSettings('127.0.0.1', 3456, false), ['ANTHROPIC_BASE_URL=http://localhost:3456', 'ANTHROPIC_API_KEY=dario', 'OPENAI_BASE_URL=http://localhost:3456/v1', 'OPENAI_API_KEY=dario']);
  const exposed = clientSettings('fd00::5', 80, true);
  for (const line of [exposed[0], exposed[2]]) assert.equal(new URL(line.slice(line.indexOf('=') + 1)).hostname, '[fd00::5]');
  assert.deepEqual([exposed[1], exposed[3]], ['ANTHROPIC_API_KEY=<your DARIO_API_KEY>', 'OPENAI_API_KEY=<your DARIO_API_KEY>']);
});

await check('a backend counts when a request can reach it, and is named by the prefix that does', () => {
  const saved = (name, baseUrl = 'http://127.0.0.1:9/v1') => ({ provider: 'openai', name, apiKey: 'k', baseUrl });
  const say = (...all) => reachableBackends(all).map((b) => [b.name, prefixOf(b, all)]);
  assert.deepEqual(say(saved('desk')), [['desk', 'desk']]);
  assert.deepEqual(say(saved('Desk'), saved('openai')), [['Desk', 'desk'], ['openai', 'openai']]);
  assert.deepEqual(say(saved('claude'), saved('desk')), [['desk', 'desk']], 'claude: is the Claude route');
  assert.deepEqual(say(saved('claude')), [['claude', null]], 'alone it still takes the names without a prefix');
  assert.deepEqual(say(saved('grok', presetBaseUrl('openai')), saved('desk')), [['grok', 'openai'], ['desk', 'desk']], 'its provider\'s name finds it');
  assert.deepEqual(say(saved('desk'), saved('DESK')), [], 'a name saved twice names neither');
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
const server = createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }] }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const cli = (...args) => spawnSync(process.execPath, ['dist/cli.js', ...args], { env: { ...env, DARIO_TEST_URL: base }, encoding: 'utf8', timeout: 30_000 });
let proxy = null;
/** Starts the proxy and returns what it printed, up to the end of the banner. Throws when it stops first. */
const start = async (more = {}) => {
  const child = spawn(process.execPath, ['dist/cli.js', 'proxy', `--port=${port}`, '--no-live-capture'], { env: { ...env, ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  const run = { child, gone: false, exit: new Promise((r) => { child.on('exit', r); child.on('error', (err) => { out += err; r(); }); }) };
  run.exit.then(() => { run.gone = true; });
  proxy = run;
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const whole = /Model: [^]*\n\n/;   // an empty line ends the banner
  for (let i = 0; i < 200 && !run.gone && !whole.test(out); i++) await new Promise((r) => setTimeout(r, 100));
  assert(!run.gone && whole.test(out), `it did not start: ${out}`);
  return out;
};
const stop = async () => {
  proxy?.child.kill();
  await proxy?.exit;
  proxy = null;
};
try {
  await check('with nothing set up it stops, and says the three ways to go on', () => {
    const r = cli('proxy', `--port=${port}`, '--no-live-capture');
    assert.equal(r.status, 1);
    for (const way of ['dario login', 'dario add altman', 'dario backend add']) assert(r.stderr.includes(way), way);
  });

  await check('with a backend saved it starts, answers, and is healthy', async () => {
    // A name of dario's own is saved with a warning, and is the first in the list.
    for (const name of ['claude', 'desk']) assert.equal(cli('backend', 'add', name, '--key=unused', `--base-url=http://127.0.0.1:${server.address().port}/v1`).status, 0);
    const out = await start();
    assert.match(out, /`desk` answers here\.\n +A backend's model goes by its name: desk:<model>/);
    for (const line of clientSettings('127.0.0.1', port, false)) assert(out.includes(`    ${line}\n`), line);
    assert.match(out, /Claude: no login, so Claude models are refused/);
    assert.match(out, /2 backends: .* \(desk:<model>\)/);
    assert.doesNotMatch(out, /Extra Usage|OAuth:|subscription is now/);
    assert.equal((await fetch(`${base}/health`)).status, 200);
    const ask = (model) => fetch(`${base}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, max_tokens: 9, messages: [{ role: 'user', content: 'hi' }] }) });
    const answered = await ask('desk:m');
    assert.equal(answered.status, 200);
    assert.equal((await answered.json()).content[0].text, 'hello');
    assert((await ask('claude-sonnet-5')).status >= 400, 'a Claude model has nobody to answer it');
    const doctor = cli('doctor');
    assert.match(doctor.stdout, /\[INFO\] +OAuth +no Claude login, and none needed for `desk`;/);
    assert.deepEqual([doctor.status, doctor.stdout.match(/^ *\[FAIL\].*/gm)], [0, null]);
    await stop();
  });

  await check('a proxy key that is set is named in the settings, and not shown', async () => {
    const out = await start({ DARIO_API_KEY: 'chosen-by-the-owner' });
    for (const line of clientSettings('127.0.0.1', port, true)) assert(out.includes(`    ${line}\n`), line);
    assert(!out.includes('chosen-by-the-owner'));
    assert.equal((await fetch(`${base}/v1/models`, { headers: { authorization: 'Bearer dario' } })).status, 401, 'what is printed without one would be refused');
  });
  console.log(`\n${pass} checks passed`);
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await stop();
  server.close();
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
process.exit(process.exitCode ?? 0);
