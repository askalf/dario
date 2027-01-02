#!/usr/bin/env node
// Several saved API-key backends at once: which one a model name reaches, and that no request, prompt
// or key goes to a backend the request did not name.
//
// The first half asks the selection functions directly. The second runs the real proxy in front of two
// loopback servers with different keys and the same model ids: each must see only its own requests,
// with its own key, and a refused request must reach neither.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv, refuseOutboundFetch } from './helpers/offline-proxy.mjs';

isolateProxyEnv();
const home = await mkdtemp(join(tmpdir(), 'dario-many-backends-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.DARIO_LEDGER_PATH = join(home, 'ledger.json');
process.env.DARIO_CODEX_USAGE_POLL_MS = '0';
process.env.DARIO_IGNORE_CC_CREDENTIALS = '1';
process.env.DARIO_NO_BUN = '1';

const refused = refuseOutboundFetch();
let pass = 0;
const check = async (label, fn) => { await fn(); console.log(`  OK ${label}`); pass++; };

const { backendForPrefix, backendForBareModel, apiKeyRung, listAdmits, parseProviderPrefix, saveBackend, removeBackend } = await import('../dist/openai-backend.js');
const { failoverReadiness } = await import('../dist/doctor-core.js');
const { startProxy, creditsFirstIn } = await import('../dist/proxy.js');

const b = (name, baseUrl = `https://${name.toLowerCase()}.example.invalid/v1`) => ({ provider: 'openai', name, apiKey: `key-${name}`, baseUrl });
const OPENAI = 'https://api.openai.com/v1';
const name = (found) => found?.name ?? null;

await check('one saved backend takes every compatible prefix and every bare name, as before', () => {
  const saved = [b('desk')];
  for (const prefix of ['desk', 'openai', 'groq', 'openrouter', 'minimax', 'compat', 'local']) assert.equal(name(backendForPrefix(prefix, saved)), 'desk', prefix);
  assert.equal(name(backendForBareModel('gpt-4o', saved)), 'desk');
  assert.equal(name(backendForBareModel('llama3:8b', saved)), 'desk');
});

await check('with several, a prefix reaches the backend of that name and no other', () => {
  const saved = [b('desk'), b('openai', OPENAI), b('Groq')];
  assert.equal(name(backendForPrefix('desk', saved)), 'desk');
  assert.equal(name(backendForPrefix('DESK', saved)), 'desk');
  assert.equal(name(backendForPrefix('groq', saved)), 'Groq');
  for (const prefix of ['openrouter', 'minimax', 'compat', 'local']) assert.equal(backendForPrefix(prefix, saved), null, prefix);
  assert.equal(name(backendForPrefix('local', [...saved, b('local')])), 'local', 'a backend saved as `local` is reached by that name');
});

await check('a provider is found under a region name or its own URL, and its name decides before its URL', () => {
  assert.equal(name(backendForPrefix('minimax', [b('desk'), b('minimax-cn', 'https://api.minimax.cn/v1')])), 'minimax-cn');
  assert.equal(name(backendForPrefix('openai', [b('desk'), b('work', `${OPENAI}/`)])), 'work');
  assert.equal(name(backendForPrefix('openrouter', [b('desk'), b('work', 'https://openrouter.ai/api/v1')])), 'work');
  assert.equal(name(backendForPrefix('groq', [b('desk'), b('work', 'https://api.groq.com/openai/v1')])), 'work');
  // `dario backend add groq` without --base-url saves OpenAI's URL: that is no OpenAI backend.
  assert.equal(backendForPrefix('openai', [b('desk'), b('groq', OPENAI)]), null);
});

await check('two that fit are no answer', () => {
  assert.equal(backendForPrefix('openai', [b('work', OPENAI), b('personal', OPENAI)]), null);
  assert.equal(name(backendForPrefix('work', [b('work', OPENAI), b('personal', OPENAI)])), 'work');
  assert.equal(backendForPrefix('desk', [b('desk'), b('Desk'), b('openai', OPENAI)]), null);
});

await check('with several, only OpenAI\'s own names go without a prefix, and only to OpenAI', () => {
  const saved = [b('desk'), b('openai', OPENAI)];
  assert.equal(name(backendForBareModel('gpt-4o', saved)), 'openai');
  assert.equal(backendForBareModel('private-model', saved), null);
  assert.equal(backendForBareModel('gpt-4o', [b('desk'), b('groq')]), null);
  const mini = [b('desk'), b('minimax', 'https://api.minimax.io/v1')];
  assert.equal(name(backendForBareModel('MiniMax-M4', mini)), 'minimax');
  assert.equal(backendForBareModel('MiniMax-M4', [...mini, b('minimax-cn', 'https://api.minimax.cn/v1')]), null, 'two list it');
});

await check('a saved name is a prefix, dario\'s own prefixes stay its own, and a tagged model id is no prefix', () => {
  const saved = [b('desk'), b('claude'), b('grok'), b('credits')];
  assert.deepEqual(parseProviderPrefix('desk:qwen:latest', saved), { provider: 'openai', model: 'qwen:latest' });
  assert.equal(parseProviderPrefix('desk:qwen:latest'), null, 'unsaved, it is a model name');
  assert.equal(parseProviderPrefix('claude:opus', saved).provider, 'claude');
  assert.equal(parseProviderPrefix('grok:grok-4', saved), null);
  assert.equal(parseProviderPrefix('credits:opus', saved), null);
  assert.equal(parseProviderPrefix('llama3:8b', saved), null);
  assert.equal(parseProviderPrefix('__proto__:x', saved), null);
});

await check('a key\'s pattern does not open a backend whose name it happens to match', () => {
  const saved = [b('claude-desk'), b('desk'), b('groq')];
  const allowed = (model, list) => listAdmits(list, model, saved);
  assert.equal(allowed('claude-desk:qwen', ['claude-*']), false);
  assert.equal(allowed('claude-desk:claude-sonnet-5', ['claude-*']), true, 'the model itself is on the list');
  assert.equal(allowed('claude-desk:qwen', ['claude-desk:*']), true);
  assert.equal(allowed('desk:qwen', ['qwen']), true);
  assert.equal(allowed('desk:qwen', ['desk:small']), false);
  assert.equal(allowed('desk:qwen', ['*']), true);
  assert.equal(allowed('claude-desk:qwen', ['claude-*', 'claude-desk:small']), false, 'an entry for one model does not lend its reading to another entry');
  assert.equal(allowed('claude-desk:small', ['claude-*', 'claude-desk:small']), true);
  assert.equal(allowed('desk:qwen', ['qwen', 'desk:small']), true);
  assert.equal(allowed('groq:llama', ['groq*']), true, 'a preset\'s prefix is matched as written, as before');
  assert.equal(allowed('claude-opus-5-6', ['claude-*']), true);
});

await check('the API-key rung of a chain is the first entry that names a backend, else the first that settles on one', () => {
  const two = [b('desk'), b('groq')];
  assert.deepEqual(apiKeyRung(['gpt-5.6-sol', 'credits:opus', 'groq:llama-3.3'], two), { entry: 'groq:llama-3.3', backend: two[1], model: 'llama-3.3' });
  const router = [b('openrouter')];
  assert.equal(apiKeyRung(['gpt-5.6-sol', 'openrouter:moonshotai/kimi-k2'], router).model, 'moonshotai/kimi-k2', 'also when it is the only one saved');
  assert.equal(apiKeyRung(['gpt-5.6-sol', 'openrouter:moonshotai/kimi-k2'], [...router, b('openai', OPENAI)]).backend.name, 'openrouter', 'and beside OpenAI');
  assert.equal(apiKeyRung(['gpt-5.6-sol'], two), null, 'an entry that names no backend is no rung');
  assert.equal(apiKeyRung(['groq:llama-3.3'], two, (m) => m === 'qwen'), null);
  assert.deepEqual(apiKeyRung(['groq:llama-3.3', 'desk:qwen'], two, (m) => m === 'qwen'), { entry: 'desk:qwen', backend: two[0], model: 'qwen' });
  const one = [b('stub')];
  assert.deepEqual(apiKeyRung(['gpt-4.1', 'gpt-4o-mini'], one), { entry: 'gpt-4.1', backend: one[0], model: 'gpt-4.1' }, 'one backend: the first entry, as before');
  const verdict = failoverReadiness({ chain: ['gpt-5.6-sol', 'groq:llama-3.3'], codexAccounts: 0, backends: ['groq'], backendModel: 'llama-3.3' });
  assert.match(verdict.detail, /groq as llama-3\.3/);
});

await check('credits come before the API-key rung when they stand before the entry it serves, not before some other', () => {
  const two = [b('desk'), b('groq')];
  const order = (chain, policy) => creditsFirstIn(chain, apiKeyRung(chain, two, policy?.allows), policy, (m) => m);
  assert.equal(order(['gpt-4o', 'credits:claude-sonnet-5', 'groq:llama']), true, 'gpt-4o settles on no backend, so it holds no place');
  assert.equal(order(['groq:llama', 'credits:claude-sonnet-5', 'gpt-4o']), false);
  const allows = (m) => m === 'llama' || m === 'claude-sonnet-5';
  assert.equal(order(['groq:llama', 'credits:claude-sonnet-5'], { allows, claude: allows, credits: allows }), false, 'the key is asked about llama, not groq:llama');
  assert.equal(order(['gpt-4o', 'credits:claude-sonnet-5']), true, 'no API-key rung at all');
  assert.equal(order(['groq:llama']), false, 'no credits entry');
  assert.equal(order(['credits:claude-nope-9', 'groq:llama', 'credits:claude-sonnet-5']), false, 'a credits entry no model answers to holds no place');
});

// ── the real proxy ──
const seen = { desk: [], paid: [] };
const servers = [];
let failNext = null;
const fixture = async (label) => {
  const port = await freePort();
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      seen[label].push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
      if (failNext === label) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":{"message":"down"}}'); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_${label}","function":{"name":"f","arguments":"{}"}}]}}]}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  servers.push(server);
  return `http://127.0.0.1:${port}/v1`;
};
const deskUrl = await fixture('desk');
const paidUrl = await fixture('paid');
const proxies = [];
const start = async (opts = {}) => {
  const port = await freePort();
  proxies.push(await startProxy({ port, host: '127.0.0.1', noClaudeAuth: true, ...opts, noLiveCapture: true }));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try { await fetch(`${base}/health`); return base; } catch { await new Promise((r) => setTimeout(r, 20)); }
  }
  throw new Error('proxy failed to listen');
};
const messages = [{ role: 'user', content: 'hi' }];
const ask = async (base, model, extra = {}) => {
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, messages, ...extra }),
  });
  return { status: res.status, rejection: res.headers.get('x-dario-upstream-rejection'), text: await res.text() };
};
const counts = () => [seen.desk.length, seen.paid.length];

try {
  await saveBackend({ provider: 'openai', name: 'desk', apiKey: 'desk-key', baseUrl: deskUrl });
  await saveBackend({ provider: 'openai', name: 'openai', apiKey: 'paid-key', baseUrl: paidUrl });
  const base = await start({ modelAliases: { quick: 'desk:small' } });

  await check('interleaved requests reach the backend each one names, with that backend\'s key and its own model id', async () => {
    const asked = ['desk:same-id', 'openai:same-id', 'desk:qwen:latest', 'openai:vendor/model', 'DESK:same-id', 'gpt-4o', 'quick'];
    const answers = await Promise.all(asked.map((m) => ask(base, m, { stream: true, tools: [{ type: 'function', function: { name: 'f' } }], custom_field: 7 })));
    assert.deepEqual(answers.map((a) => a.status), asked.map(() => 200));
    assert.deepEqual(answers.map((a) => /call_(\w+)/.exec(a.text)[1]), ['desk', 'paid', 'desk', 'paid', 'desk', 'paid', 'desk']);
    assert.deepEqual(seen.desk.map((r) => r.body.model).sort(), ['qwen:latest', 'same-id', 'same-id', 'small']);
    assert.deepEqual(seen.paid.map((r) => r.body.model).sort(), ['gpt-4o', 'same-id', 'vendor/model']);
    assert(seen.desk.every((r) => r.auth === 'Bearer desk-key' && r.url === '/v1/chat/completions'));
    assert(seen.paid.every((r) => r.auth === 'Bearer paid-key' && r.url === '/v1/chat/completions'));
    assert(seen.desk.concat(seen.paid).every((r) => r.body.custom_field === 7 && r.body.tools.length === 1), 'the other fields go as sent');
  });

  await check('a request that settles on no backend is refused and reaches neither', async () => {
    const before = counts();
    for (const model of ['local:private-model', 'compat:private-model', 'groq:llama-3.3-70b', 'openrouter:x/y']) {
      const r = await ask(base, model);
      assert.deepEqual([r.status, r.rejection], [400, 'model_unroutable'], model);
      const { error } = JSON.parse(r.text);
      assert.equal(error.code, 'model_not_found');
      assert(error.message.includes(model) && error.message.includes('"desk:<model>"') && error.message.includes('"openai:<model>"'), error.message);
      assert(!/desk-key|paid-key/.test(r.text), 'no key in the refusal');
    }
    for (const model of ['nosuch:model', 'private-model']) assert.equal((await ask(base, model)).status, 400, model);
    assert.deepEqual(counts(), before);
  });

  await check('a Messages request that names a backend is that backend\'s, also under a Claude model name', async () => {
    // With an upstream API key Claude can be reached: the base URL is refused and recorded by the test.
    process.env.ANTHROPIC_UPSTREAM_API_KEY = 'claude-key';
    const withClaude = await start();
    delete process.env.ANTHROPIC_UPSTREAM_API_KEY;
    const post = (path, body) => fetch(`${withClaude}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    await (await post('/v1/messages', { model: 'claude-sonnet-5', messages, max_tokens: 9 })).text();
    const reached = refused.filter((u) => u.includes('/v1/messages')).length;
    assert(reached > 0, 'Claude is reachable in this setup');
    const before = counts();
    for (const model of ['desk:claude-sonnet-5', 'DESK:claude-opus-5-6', 'openai:claude-sonnet-5']) {
      const sent = await post('/v1/messages', { model, messages, max_tokens: 9, stream: true });
      assert.equal(sent.status, 200, model);
      await sent.text();
    }
    const responses = await post('/v1/responses', { model: 'desk:claude-sonnet-5', input: 'hi', stream: true });
    assert.equal(responses.status, 200, await responses.text());
    assert.equal(seen.desk.at(-1).url, '/v1/chat/completions');
    assert.deepEqual(counts(), [before[0] + 3, before[1] + 1]);
    const none = await post('/v1/messages', { model: 'groq:claude-sonnet-5', messages, max_tokens: 9 });
    assert.deepEqual([none.status, none.headers.get('x-dario-upstream-rejection')], [400, 'model_unroutable']);
    assert((await none.text()).includes('groq:claude-sonnet-5'), 'the refusal quotes the model as asked for');
    assert.deepEqual(counts(), [before[0] + 3, before[1] + 1]);
    // Nested past what JSON.stringify can follow: the translation throws, and that is an error, not Claude's turn.
    const deep = `${'{"a":'.repeat(40_000)}1${'}'.repeat(40_000)}`;
    const thrown = await fetch(`${withClaude}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: `{"model":"desk:claude-sonnet-5","max_tokens":9,"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":[{"type":"tool_use","id":"t","name":"f","input":${deep}}]}]}` });
    assert.equal(thrown.status, 500, await thrown.text());
    assert.equal(refused.filter((u) => u.includes('/v1/messages')).length, reached, 'none of it reached Claude');
  });

  await check('a key\'s list reads a saved name in the model dario routes, and the names it only passes on as they are', async () => {
    const keysPath = join(home, 'keys.json');
    const made = execFileSync(process.execPath, ['dist/cli.js', 'keys', 'create', 'limited', '--models=gpt-4o,small'], { env: { ...process.env, DARIO_KEYS_PATH: keysPath }, encoding: 'utf8' });
    const secret = /dk_[A-Za-z0-9_-]+/.exec(made)[0];
    const keyed = await start({ keys: true, keysPath });
    const as = async (body) => (await fetch(`${keyed}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({ messages, ...body }) })).status;
    assert.equal(await as({ model: 'desk:small' }), 200);
    assert.equal(await as({ model: 'desk:large' }), 403);
    assert.equal(await as({ model: 'gpt-4o', fallbacks: ['small'] }), 200);
    assert.equal(await as({ model: 'gpt-4o', fallbacks: ['desk:small'] }), 403, 'the backend would get that name as it is');
  });

  await check('a backend whose name starts with grok- is reached by it, with a Grok account stored too', async () => {
    await mkdir(join(home, '.dario', 'grok-accounts'), { recursive: true });
    await writeFile(join(home, '.dario', 'grok-accounts', 'g.json'), JSON.stringify({ alias: 'g', accessToken: 'grok-at', refreshToken: 'grok-rt', expiresAt: Date.now() + 3_600_000 }));
    await saveBackend({ provider: 'openai', name: 'grok-desk', apiKey: 'desk-key', baseUrl: deskUrl });
    const withGrok = await start();
    await ask(withGrok, 'grok-4');
    const xai = refused.filter((u) => u.includes('api.x.ai')).length;
    assert(xai > 0, 'a grok-* model goes to the Grok account in this setup');
    const before = counts();
    assert.equal((await ask(withGrok, 'grok-desk:qwen')).status, 200);
    assert.equal(seen.desk.at(-1).body.model, 'qwen');
    assert.deepEqual(counts(), [before[0] + 1, before[1]]);
    assert.equal(refused.filter((u) => u.includes('api.x.ai')).length, xai);
    await removeBackend('grok-desk');
    await rm(join(home, '.dario', 'grok-accounts'), { recursive: true });
  });

  await check('a backend that fails is not replaced by the other', async () => {
    failNext = 'desk';
    const before = counts();
    assert.equal((await ask(base, 'desk:same-id')).status, 500);
    failNext = null;
    assert.deepEqual(counts(), [before[0] + 1, before[1]]);
  });

  await check('--model=<backend>:<model> sends what names no backend to that one', async () => {
    const forced = await start({ model: 'desk:forced' });
    const before = counts();
    assert.equal((await ask(forced, 'anything')).status, 200);
    assert.equal(seen.desk.at(-1).body.model, 'forced');
    assert.equal((await ask(forced, 'openai:vendor/model')).status, 200);
    assert.equal(seen.paid.at(-1).body.model, 'vendor/model');
    assert.deepEqual(counts(), [before[0] + 1, before[1] + 1]);
    const unsettled = await start({ model: 'groq:llama' });
    assert.equal((await ask(unsettled, 'anything')).status, 400);
    assert.deepEqual(counts(), [before[0] + 1, before[1] + 1]);
  });

  await check('with no OpenAI backend among several, a bare gpt name is refused, not sent or turned into Claude', async () => {
    await removeBackend('openai');
    await saveBackend({ provider: 'openai', name: 'paid', apiKey: 'paid-key', baseUrl: paidUrl });
    const none = await start();
    const before = counts();
    const r = await ask(none, 'gpt-4o');
    assert.deepEqual([r.status, r.rejection], [400, 'model_unroutable'], r.text);
    assert.deepEqual(counts(), before);
    assert.equal((await ask(none, 'paid:gpt-4o')).status, 200);
    assert.deepEqual(counts(), [before[0], before[1] + 1]);
  });

  await check('with one backend left, every compatible prefix reaches it, as before', async () => {
    await removeBackend('paid');
    const one = await start();
    const before = counts();
    for (const model of ['local:m', 'groq:m', 'openai:m', 'desk:m', 'gpt-4o']) assert.equal((await ask(one, model)).status, 200, model);
    assert.deepEqual(counts(), [before[0] + 5, before[1]]);
  });

  await check('the command line says how to reach each backend, and warns about a name dario keeps', async () => {
    const cli = (...args) => spawnSync(process.execPath, ['dist/cli.js', 'backend', ...args], { env: process.env, encoding: 'utf8' });
    assert(!cli('list').stdout.includes('names its backend'), 'nothing to say about one backend');
    const added = cli('add', 'groq', '--key=fixture-key', '--base-url=https://groq.example.invalid/v1');
    assert.equal(added.stderr, '');
    assert.match(added.stdout, /as in \w+:<model>/);
    assert.match(added.stdout, /gpt-\* names without a prefix are refused/);
    const kept = cli('add', 'grok', '--key=fixture-key', '--base-url=https://x.example.invalid/v1');
    assert.equal(kept.status, 0);
    assert.match(kept.stderr, /"grok:" is one of dario's own prefixes/);
    execFileSync(process.execPath, ['dist/cli.js', 'backend', 'add', 'openai', '--key=fixture-key'], { env: process.env });
    const listed = cli('list').stdout;
    assert.match(listed, /gpt-\* names without a prefix go to openai/);
    assert(!listed.includes('fixture-key') && !listed.includes('desk-key'));
  });

  console.log(`\n${pass} checks passed`);
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  for (const p of proxies) p?.close?.();
  for (const s of servers) s.close();
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
process.exit(process.exitCode ?? 0);
