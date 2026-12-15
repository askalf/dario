#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv, refuseOutboundFetch } from './helpers/offline-proxy.mjs';

isolateProxyEnv();
const outbound = refuseOutboundFetch();
const codexPort = await freePort();
const proxyPort = await freePort();
const model = 'gpt-test';
const home = await mkdtemp(join(tmpdir(), 'dario-stale-retry-'));
const root = join(home, '.dario');
const seats = join(root, 'codex-accounts');
const logFile = join(home, 'requests.ndjson');
const expiresAt = Date.now() + 6 * 3_600_000;
const grant = Date.now() - 3_600_000;
const idToken = (sub) => `test.${Buffer.from(JSON.stringify({
  sub, 'https://api.openai.com/auth': { chatgpt_account_id: 'workspace' },
})).toString('base64url')}.stub`;
const seatPath = (alias) => join(seats, `${alias}.json`);
const writeSeat = (alias, changes = {}) => writeFile(seatPath(alias), JSON.stringify({
  alias, accessToken: `test-at-${alias}`, refreshToken: `test-rt-${alias}`, expiresAt, grantedAt: grant, ...changes,
}));

process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${codexPort}`;
process.env.DARIO_CODEX_TOKEN_URL = `http://127.0.0.1:${codexPort}/oauth/token`;
process.env.DARIO_CODEX_USAGE_POLL_MS = '0';
await mkdir(seats, { recursive: true });
await mkdir(join(root, 'accounts'), { recursive: true });
await writeFile(join(root, 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt', expiresAt,
  scopes: ['user:inference'], deviceId: 'test-device', accountUuid: 'test-account',
}));

const accounts = await import('../dist/codex-accounts.js');
const backend = await import('../dist/codex-backend.js');
const { computeStickyKey } = await import('../dist/pool.js');
const { startProxy } = await import('../dist/proxy.js');
const state = { posts: [], refreshes: 0, claudePosts: 0, status: 429 };

const stub = createServer(async (req, res) => {
  for await (const _ of req) { /* Drain the mock client's request. */ }
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  if (req.url.startsWith('/oauth/token')) {
    state.refreshes++;
    await state.onRefresh?.();
    if (state.failRefresh) {
      res.writeHead(state.failRefresh === true ? 400 : state.failRefresh, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'mock refresh failure' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      access_token: 'test-at-bravo-fresh', refresh_token: 'test-rt-bravo-fresh', expires_in: 21600,
    }));
    return;
  }
  if (req.url.startsWith('/models')) {
    if (token === 'test-at-bravo') await state.onBravoCatalog?.();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      models: [{ slug: state.alphaOtherModel && token === 'test-at-alpha' ? 'gpt-other' : model, visibility: 'list' }],
    }));
    return;
  }
  if (!req.url.startsWith('/responses')) {
    res.writeHead(404).end();
    return;
  }
  state.posts.push(token);
  if (token === 'test-at-alpha') {
    await state.onDecline?.();
    res.writeHead(state.status, { 'content-type': 'application/json', 'retry-after': state.retryAfter }).end(JSON.stringify({
      error: { message: 'mock limit', type: 'rate_limit_error' },
    }));
    return;
  }
  if (token === 'test-at-bravo' && state.onBravoDecline) {
    await state.onBravoDecline();
    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '43' }).end(JSON.stringify({ error: { message: 'mock peer limit' } }));
    return;
  }
  if (token === 'test-at-bravo' && state.onBravoAuthFailure) {
    await state.onBravoAuthFailure();
    res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'mock auth rejection' } }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write('data: {"type":"response.created","response":{"id":"resp_mock"}}\n\n');
  res.write('data: {"type":"response.output_text.delta","delta":"ok"}\n\n');
  await state.streamGate;
  res.end('data: {"type":"response.completed","response":{"id":"resp_mock","usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
});
await new Promise((resolve) => stub.listen(codexPort, '127.0.0.1', resolve));

const anthropicFetch = async (url) => {
  if (String(url).includes('/v1/models')) {
    return Response.json({ data: [{ id: 'claude-sonnet-5', type: 'model' }] });
  }
  state.claudePosts++;
  if (state.claudeServes) return Response.json({
    id: 'msg_mock', type: 'message', role: 'assistant', model: 'claude-sonnet-5',
    content: [{ type: 'text', text: 'served by Claude' }], stop_reason: 'end_turn',
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  return Response.json({ type: 'error', error: { type: 'rate_limit_error', message: 'Claude mock limit' } }, {
    status: 429,
    headers: { 'retry-after': '0' },
  });
};
for (const alias of ['alpha', 'bravo', 'charlie']) await writeSeat(alias);
await startProxy({
  port: proxyPort, host: '127.0.0.1', verbose: false, passthrough: false, noLiveCapture: true,
  poolFallbackModel: model, fetchImpl: anthropicFetch, logFile,
});
const routes = [
  { name: 'chat', path: 'chat/completions', body: (text) => ({ model, messages: [{ role: 'user', content: text }] }) },
  { name: 'responses', path: 'responses', body: (text) => ({ model, input: text, store: false, stream: true }) },
  { name: 'Claude fallback', path: 'messages', body: (text) => ({
    model: 'claude-sonnet-5', max_tokens: 16, messages: [{ role: 'user', content: text }],
  }) },
];
const charlie = 'test-at-charlie';
const freshBravo = 'test-at-bravo-fresh';
const raceCases = [
  { name: 'removed', onDecline: () => rm(seatPath('bravo')), success: charlie },
  { name: 'replaced', onDecline: () => writeSeat('bravo', { grantedAt: grant + 1, accessToken: 'test-at-bravo-new' }), success: charlie },
  { name: 'different user in the same workspace', idToken: idToken('original'),
    onDecline: () => writeSeat('bravo', { idToken: idToken('replacement'), accessToken: 'test-at-bravo-new' }), success: charlie },
  { name: 'malformed credentials', onDecline: () => writeFile(seatPath('bravo'), JSON.stringify({ alias: 'bravo', grantedAt: grant })), success: charlie },
  { name: 'HTTP-date retry with no peer left', noCharlie: true, retryAfter: () => new Date(Date.now() + 60_000).toUTCString(), onDecline: () => rm(seatPath('bravo')) },
  { name: 'RFC 850 Retry-After', noCharlie: true, retryAfter: 'Sunday, 06-Nov-94 08:49:37 GMT', onDecline: () => rm(seatPath('bravo')) },
  { name: 'asctime Retry-After', noCharlie: true, retryAfter: 'Sun Nov  6 08:49:37 1994', onDecline: () => rm(seatPath('bravo')) },
  { name: 'cooled', onDecline: () => accounts.noteCodexDecline('bravo', 60_000), success: charlie },
  { name: 'invalid Retry-After', noCharlie: true, retryAfter: '1.5', invalidRetryAfter: true, onDecline: () => rm(seatPath('bravo')) },
  { name: 'peer enters refresh window after selection', expiryOffset: 10 * 60_000, refreshes: 1, success: freshBravo },
  { name: 'expired peer refreshes', expiryOffset: -1, refreshes: 1, success: freshBravo },
  { name: 'legacy login with identity refreshes', expiryOffset: -1, legacy: true, idToken: idToken('original'), refreshes: 1, success: freshBravo },
  { name: 'unchanged legacy token pair refreshes', expiryOffset: -1, legacy: true, refreshes: 1, success: freshBravo },
  { name: 'replacement legacy token pair stays in place', expiryOffset: -1, legacy: true, refreshes: 1,
    onRefresh: () => writeSeat('bravo', { grantedAt: undefined, accessToken: 'test-at-bravo-new', refreshToken: 'test-rt-bravo-new' }),
    success: charlie, bravoReplacement: true },
  { name: 'retry refresh recovers after a transient error', expiryOffset: -1, failRefresh: 502, refreshes: 2, success: freshBravo,
    onDecline: async () => {
      await assert.rejects(accounts.forceRefreshCodexAccount(await accounts.loadCodexAccount('bravo')));
      state.failRefresh = false;
      elapsed += 61_000;
    } },
  { name: 'newer stored credentials clear an earlier refresh failure', failRefresh: 502, refreshes: 1, success: freshBravo,
    onDecline: async () => {
      await assert.rejects(accounts.forceRefreshCodexAccount(await accounts.loadCodexAccount('bravo')));
      await writeSeat('bravo', { accessToken: freshBravo, refreshToken: 'test-rt-bravo-fresh', expiresAt: expiresAt + 60_000 });
    } },
  { name: 'failed refresh skips to healthy third seat', expiryOffset: -1, failRefresh: true, refreshes: 1, success: charlie },
  { name: 'removed during refresh stays removed', expiryOffset: -1, refreshes: 1, onRefresh: () => rm(seatPath('bravo')), success: charlie, bravoRemoved: true },
  { name: 'replacement during refresh is preserved', expiryOffset: -1, legacy: true, idToken: idToken('original'), refreshes: 1,
    onRefresh: () => writeSeat('bravo', { grantedAt: undefined, idToken: idToken('replacement'), accessToken: 'test-at-bravo-new' }),
    success: charlie, bravoReplacement: true },
  { name: 'independently refreshed same login', success: freshBravo,
    onDecline: () => writeSeat('bravo', { accessToken: freshBravo, refreshToken: 'test-rt-bravo-fresh' }) },
  { name: 'binding follows acceptance before stream completion', retryAfter: '0', streaming: true, success: 'test-at-bravo' },
  { name: 'two declines move the binding only on acceptance', onBravoDecline: () => {}, success: charlie },
  { name: 'a binding changed away and back stays put', rebound: true, success: charlie },
  { name: 'declining peer does not take the binding if the next peer is removed',
    onBravoDecline: () => rm(seatPath('charlie')) },
  { name: 'remembered refresh failure on an unexpired token', failRefresh: true, refreshes: 1, success: charlie,
    onDecline: async () => {
      const bravo = await accounts.loadCodexAccount('bravo');
      await assert.rejects(accounts.forceRefreshCodexAccount(bravo));
    } },
  { name: 'removed before auth retry', onBravoAuthFailure: () => rm(seatPath('bravo')) },
  { name: 'replaced before auth retry',
    onBravoAuthFailure: () => writeSeat('bravo', { grantedAt: grant + 1, accessToken: 'test-at-bravo-new' }) },
  { name: 'auth-rejected peer never refreshes', onBravoAuthFailure: () => {} },
  { name: 'non-rate-limit decline', noCharlie: true, status: 502, onDecline: () => rm(seatPath('bravo')) },
];
const failures = [];
let checks = 0;
function check(name, actual, expected) {
  checks++;
  try {
    assert.deepEqual(actual, expected);
  } catch {
    const detail = `${name}: saw ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`;
    failures.push(detail);
    console.error(detail);
  }
}

const wallClock = Date.now;
let elapsed = 0;
Date.now = () => wallClock() + elapsed;
try {
  for (const route of routes) {
    const cases = route.name !== 'Claude fallback' ? raceCases : [
      ...raceCases,
      { name: 'removed while reading the catalog', onBravoCatalog: () => rm(seatPath('bravo')), success: charlie },
      { name: 'a bound seat without the fallback model can move on acceptance', alphaOtherModel: true, onBravoDecline: () => {}, success: charlie },
    ];
    for (const scenario of cases) {
      elapsed += 65_000;
      accounts._resetCodexPoolForTest();
      accounts._resetCodexRefreshFailuresForTest();
      backend.clearCodexModelCache();
      await writeSeat('alpha');
      const bravoGrant = { ...(scenario.legacy ? { grantedAt: undefined } : {}), idToken: scenario.idToken };
      await writeSeat('bravo', bravoGrant);
      if (scenario.noCharlie) await rm(seatPath('charlie'), { force: true });
      else await writeSeat('charlie');
      const title = `${route.name}: ${scenario.name}`;
      let finishStream;
      const streamGate = scenario.streaming ? new Promise((resolve) => { finishStream = resolve; }) : undefined;
      Object.assign(state, {
        posts: [], refreshes: 0, status: scenario.status ?? 429, retryAfter: typeof scenario.retryAfter === 'function' ? scenario.retryAfter() : scenario.retryAfter ?? '43',
        onDecline: async () => {
          if (scenario.expiryOffset !== undefined) await writeSeat('bravo', { ...bravoGrant, expiresAt: Date.now() + scenario.expiryOffset });
          if (scenario.rebound) {
            await rm(seatPath('bravo'));
            const key = computeStickyKey(title);
            accounts.rebindCodexSticky(key, 'charlie');
            accounts.rebindCodexSticky(key, 'alpha');
          }
          await scenario.onDecline?.();
        },
        onBravoCatalog: scenario.onBravoCatalog, failRefresh: scenario.failRefresh, onRefresh: scenario.onRefresh, streamGate,
        onBravoAuthFailure: scenario.onBravoAuthFailure, onBravoDecline: scenario.onBravoDecline,
        alphaOtherModel: scenario.alphaOtherModel,
      });
      const response = await fetch(`http://127.0.0.1:${proxyPort}/v1/${route.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
        body: JSON.stringify(scenario.streaming ? { ...route.body(title), stream: true } : route.body(title)),
      });
      if (scenario.streaming) {
        check(`${title}, binding while streaming`, accounts.codexStickyAliasFor(computeStickyKey(title)), 'bravo');
        finishStream();
      }
      const responseBody = await response.text();
      if (!scenario.success && response.status >= 400) {
        check(`${title}, error envelope`, JSON.parse(responseBody).type, route.name === 'Claude fallback' ? 'error' : undefined);
      }
      check(`${title}, status`, response.status, scenario.success ? 200 : scenario.status ? 503 : 429);
      check(`${title}, Retry-After`, response.headers.get('retry-after'), scenario.success || scenario.status || scenario.invalidRetryAfter ? null : state.retryAfter);
      const expectedPosts = scenario.alphaOtherModel ? [] : ['test-at-alpha'];
      if (scenario.onBravoAuthFailure || scenario.onBravoDecline) expectedPosts.push('test-at-bravo');
      if (scenario.success) expectedPosts.push(scenario.success);
      check(`${title}, forwarded credentials`, state.posts, expectedPosts);
      check(`${title}, refreshes`, state.refreshes, scenario.refreshes ?? 0);
      if (scenario.bravoRemoved) check(`${title}, bravo stays removed`, await accounts.loadCodexAccount('bravo'), null);
      if (scenario.bravoReplacement) {
        check(`${title}, replacement remains stored`, (await accounts.loadCodexAccount('bravo'))?.accessToken, 'test-at-bravo-new');
      }
      check(`${title}, sticky seat`, accounts.codexStickyAliasFor(computeStickyKey(title)), scenario.rebound || !scenario.success ? 'alpha' : scenario.success === charlie ? 'charlie' : 'bravo');
    }
  }
  const log = (await readFile(logFile, 'utf8')).trim().split('\n').map(JSON.parse);
  check('terminal auth refusals and exhausted bravo retries each write one Codex row', log.filter((row) => row.account === 'bravo' && row.status === 429).length, 12);
  check('local exhaustion records a previously deferred seat', log.some((row) => row.account === 'alpha' && row.status === 503), true);
  check('Claude fallback ran through the Claude upstream', state.claudePosts > 0, true);
  accounts._resetCodexPoolForTest();
  accounts._resetCodexRefreshFailuresForTest();
  backend.clearCodexModelCache();
  await writeSeat('alpha');
  await writeSeat('bravo');
  await rm(seatPath('charlie'), { force: true });
  Object.assign(state, {
    posts: [], status: 429, retryAfter: '43', claudeServes: true, alphaOtherModel: false,
    onDecline: () => rm(seatPath('bravo')),
  });
  const fallbackPort = await freePort();
  await startProxy({
    port: fallbackPort, host: '127.0.0.1', verbose: false, passthrough: false, noLiveCapture: true,
    poolFallbackModel: 'claude-sonnet-5', fetchImpl: anthropicFetch,
  });
  const fallback = await fetch(`http://127.0.0.1:${fallbackPort}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'try the configured Claude target' }] }),
  });
  check('unavailable peer preserves the configured Claude fallback', fallback.status, 200);
  check('the Claude fallback serves the request', (await fallback.text()).includes('served by Claude'), true);
  check('removed peer receives no forward before Claude', state.posts, ['test-at-alpha']);
  check('no request left loopback', outbound, []);
} finally {
  Date.now = wallClock;
  stub.close();
  // The proxies are still up and may be writing under it.
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
console.log(`${checks - failures.length} pass, ${failures.length} fail`);
process.exit(failures.length ? 1 : 0);
