#!/usr/bin/env node
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv, refuseOutboundFetch } from './helpers/offline-proxy.mjs';
isolateProxyEnv();

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CODEX_PORT = await freePort();
const PROXY_PORT = await freePort();
const BASE = 'gpt-eff';
const SUFFIXED = 'gpt-eff:high';
const BRAVO_ONLY = 'gpt-bravo-only';
const CATALOGS = { alpha: [BASE], bravo: [SUFFIXED, BRAVO_ONLY], charlie: [] };
const SEATS = Object.keys(CATALOGS);
const state = { seen: [], reads: [], refreshes: 0, apiKeyBackendHits: 0 };
let bravoModelReadBarrier;
let pausedRefresh;
let replaceAlphaDuringModelRead;
const bearerAlias = (req) => /codex-at-([a-z]+)/i.exec(req.headers['authorization'] || '')?.[1] ?? null;
const codexStub = createServer(async (req, res) => {
  const alias = bearerAlias(req);
  if (req.url.startsWith('/api-key-backend')) {
    state.apiKeyBackendHits++;
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'api-key backend reached' } }));
    return;
  }
  if (req.url.startsWith('/oauth/token')) {
    state.refreshes++;
    if (pausedRefresh) {
      await pausedRefresh();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'codex-at-bravo-fresh', refresh_token: 'codex-rt-bravo-fresh', expires_in: 3600 }));
      return;
    }
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'refresh token revoked' }));
    return;
  }
  if (req.url.startsWith('/models')) {
    state.reads.push(alias);
    if (alias === 'bravo') await bravoModelReadBarrier;
    if (alias === 'alpha' && replaceAlphaDuringModelRead) await replaceAlphaDuringModelRead();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: (CATALOGS[alias] ?? []).map((slug) => ({ slug, visibility: 'list' })) }));
    return;
  }
  if (req.url.startsWith('/responses')) {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const { model, reasoning } = JSON.parse(raw || '{}');
      state.seen.push({ alias, model, effort: reasoning?.effort });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"response.created","response":{"id":"resp_1"}}\n\n');
      res.write('data: {"type":"response.output_text.delta","delta":"ok"}\n\n');
      res.write('data: {"type":"response.completed","response":{"id":"resp_1","usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
      res.end();
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));
const tmpHome = await mkdtemp(join(tmpdir(), 'dario-repick-bad-creds-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
process.env.DARIO_CODEX_TOKEN_URL = `http://127.0.0.1:${CODEX_PORT}/oauth/token`;
const SIX_HOURS = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: SIX_HOURS, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'codex-accounts'), { recursive: true });
const seat = (alias, expiresAt) => ({ alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt });
await writeFile(join(tmpHome, '.dario', 'codex-accounts', 'alpha.json'), JSON.stringify(seat('alpha', SIX_HOURS)));
await writeFile(join(tmpHome, '.dario', 'codex-accounts', 'bravo.json'), JSON.stringify(seat('bravo', Date.now() - 60_000)));
await writeFile(join(tmpHome, '.dario', 'codex-accounts', 'charlie.json'), JSON.stringify(seat('charlie', SIX_HOURS)));
// a metered backend beside the subscription: where a request must not go when a seat lists its model
await mkdir(join(tmpHome, '.dario', 'backends'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'backends', 'openai.json'), JSON.stringify({
  provider: 'openai', name: 'openai', apiKey: 'sk-test', baseUrl: `http://127.0.0.1:${CODEX_PORT}/api-key-backend`,
}));
const outbound = refuseOutboundFetch();
const { startProxy } = await import('../dist/proxy.js');
const accounts = await import('../dist/codex-accounts.js');
const backend = await import('../dist/codex-backend.js');
const { runCompare } = await import('../dist/compare.js');
const { computeStickyKey } = await import('../dist/pool.js');
const anthropicFetch = async (url) => {
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  return new Response(JSON.stringify({ error: { message: 'claude should not be reached' } }), {
    status: 500, headers: { 'content-type': 'application/json' },
  });
};
await startProxy({
  port: PROXY_PORT, host: '127.0.0.1', verbose: false,
  passthrough: false, noLiveCapture: true, fetchImpl: anthropicFetch,
});
for (let i = 0; i < 50; i++) {
  try { await fetch(`http://127.0.0.1:${PROXY_PORT}/health`); break; } catch { await sleep(100); }
}
const ask = (text, model = SUFFIXED, additional = {}) => fetch(`http://127.0.0.1:${PROXY_PORT}/v1/responses`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  signal: AbortSignal.timeout(10_000),
  body: JSON.stringify({
    model, stream: true, store: false, ...additional,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
  }),
}).then(async (r) => ({ status: r.status, body: await r.text().catch(() => '') }), (err) => ({ status: 0, body: String(err) }));
const loadsBinding = (text) => accounts.codexStickyAliasFor(computeStickyKey(text));
const idleEverywhere = () => SEATS.every((a) => accounts.codexSeatLoad(a) === 0);
const loads = () => SEATS.map((a) => `${a}=${accounts.codexSeatLoad(a)}`).join(' ');

header('a better-fitting seat whose credentials cannot load gives the request back to the seat that loaded');
{
  await backend.getCodexModelSlugs(seat('bravo', SIX_HOURS));
  for (const turn of ['first', 'same request again']) {
    const r = await ask('a conversation that starts on alpha');
    check(`${turn}: served`, r.status === 200, r.status);
    check(`${turn}: by alpha, whose credentials load`, state.seen.at(-1)?.alias === 'alpha', state.seen.at(-1)?.alias);
    check(`${turn}: with the effort suffix read off for alpha`,
      state.seen.at(-1)?.model === BASE && state.seen.at(-1)?.effort === 'high', JSON.stringify(state.seen.at(-1)));
    check(`${turn}: stays bound to alpha`, loadsBinding('a conversation that starts on alpha') === 'alpha');
  }
  check('bravo was tried and its refresh failed', state.refreshes >= 1, state.refreshes);
  check('no seat is left held or in flight', idleEverywhere(), loads());
}

header('a model only a seat with bad credentials lists gets that seat\'s error, not the metered backend');
{
  accounts._resetCodexPoolForTest();
  accounts._resetCodexRefreshFailuresForTest();
  const refreshesBefore = state.refreshes;
  const backendBefore = state.apiKeyBackendHits;
  for (const turn of ['the refresh fails on this request', 'the failure is remembered']) {
    state.seen.length = 0;
    const r = await ask(`only bravo lists this model: ${turn}`, BRAVO_ONLY);
    check(`${turn}: answered with bravo's credentials error`, r.status === 503 && r.body.includes('bravo'), `${r.status} ${r.body.slice(0, 160)}`);
    check(`${turn}: no seat that does not list it was asked`, state.seen.length === 0, state.seen.map((s) => s.alias).join(','));
    check(`${turn}: discovery created no binding`, loadsBinding(`only bravo lists this model: ${turn}`) === null);
  }
  check('the metered backend was never asked', state.apiKeyBackendHits === backendBefore, state.apiKeyBackendHits - backendBefore);
  check('bravo was tried once, then remembered', state.refreshes === refreshesBefore + 1, state.refreshes - refreshesBefore);
  check('no seat is left held or in flight', idleEverywhere(), loads());
}
const askChat = async (model) => {
  const res = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'check subscription ownership' }] }),
  });
  return { status: res.status, body: await res.text(), retryAfter: res.headers.get('retry-after') };
};

header('a cooled seat keeps ownership when only non-fitting peers are askable');
{
  accounts._resetCodexPoolForTest();
  accounts._resetCodexRefreshFailuresForTest();
  const file = join(tmpHome, '.dario', 'codex-accounts', 'bravo.json');
  await writeFile(file, JSON.stringify(seat('bravo', SIX_HOURS)));
  accounts.noteCodexDecline('bravo', 120_000);
  const backendBefore = state.apiKeyBackendHits;
  state.seen.length = 0;
  const r = await askChat(BRAVO_ONLY);
  check('the response reports the fitting seat cooldown', r.status === 429 && Number(r.retryAfter) > 0 && r.body.includes('bravo'), `${r.status} ${r.body}`);
  check('neither the metered backend nor a subscription seat was asked', state.apiKeyBackendHits === backendBefore && state.seen.length === 0);
  check('no seat is left held or in flight', idleEverywhere(), loads());
  accounts._resetCodexPoolForTest();
  await writeFile(file, JSON.stringify(seat('bravo', Date.now() - 60_000)));
}

header('a pinned seat is resolved once, whatever it can load');
{
  process.env.DARIO_CODEX_ACCOUNT = 'bravo';
  const broken = await ask('pinned to a seat that cannot refresh');
  check('a broken pin answers, it does not hang', broken.status !== 0, broken.body);
  check('with the credentials error', broken.status === 503 && broken.body.includes('bravo'), `${broken.status} ${broken.body.slice(0, 120)}`);
  process.env.DARIO_CODEX_ACCOUNT = 'alpha';
  state.seen.length = 0;
  const healthy = await ask('pinned to a seat with a worse catalog');
  check('a healthy pin answers', healthy.status === 200, `${healthy.status} ${healthy.body.slice(0, 120)}`);
  check('from the pinned seat, though another lists the exact slug', state.seen.at(-1)?.alias === 'alpha', state.seen.at(-1)?.alias);
  delete process.env.DARIO_CODEX_ACCOUNT;
  check('no seat is left held or in flight', idleEverywhere(), loads());
  check('nothing left the machine', outbound.length === 0, outbound.join(', '));
}
const writeSeat = (alias, expiresAt = SIX_HOURS) =>
  writeFile(join(tmpHome, '.dario', 'codex-accounts', `${alias}.json`), JSON.stringify(seat(alias, expiresAt)));

header('cold peer catalogs are read once and their model stays in the subscription');
{
  await writeSeat('bravo');
  accounts._resetCodexPoolForTest();
  accounts._resetCodexRefreshFailuresForTest();
  backend.clearCodexModelCache();
  state.reads.length = 0;
  state.seen.length = 0;
  const results = await Promise.all([askChat(BRAVO_ONLY), askChat(BRAVO_ONLY)]);
  check('both cold requests are served by the listing seat', results.every(({ status }) => status === 200)
    && state.seen.length === 2 && state.seen.every(({ alias }) => alias === 'bravo'), JSON.stringify(state.seen));
  check('concurrent discovery reads each list once', [...state.reads].sort().join(',') === SEATS.join(','), state.reads);
  const probes = state.reads.length;
  await ask('the next request', BRAVO_ONLY);
  check('the warm request reuses all lists', state.reads.length === probes);
  check('cold discovery left no holds', idleEverywhere(), loads());
}

header('peer literals and separate Responses reasoning effort use the destination model');
{
  state.seen.length = 0;
  await ask('real client literal', SUFFIXED);
  let wire = state.seen.at(-1);
  check('a literal listed on bravo stays literal without injecting effort', wire?.alias === 'bravo'
    && wire.model === SUFFIXED && wire.effort === undefined, JSON.stringify(wire));
  await ask('separate reasoning field', BASE, { reasoning: { effort: 'high' } });
  wire = state.seen.at(-1);
  check('a separate reasoning field does not match a synthetic literal on bravo', wire?.alias === 'alpha'
    && wire.model === BASE && wire.effort === 'high', JSON.stringify(wire));
  await ask('explicit codex', `chatgpt:${BASE}`, { reasoning: { effort: 'high' } });
  wire = state.seen.at(-1);
  check('a Codex prefix keeps the native model and reasoning', wire?.alias === 'alpha'
    && wire.model === BASE && wire.effort === 'high', JSON.stringify(wire));
  const meteredBefore = state.apiKeyBackendHits;
  const metered = await askChat(`openai:${BRAVO_ONLY}`);
  check('an explicit metered prefix still wins for a listed model',
    metered.status === 500 && state.apiKeyBackendHits === meteredBefore + 1);
}

header('stale catalog refresh removes dropped slugs and finds newly listed slugs under a pin');
{
  const oldNow = Date.now;
  const DROPPED = 'gpt-dropped';
  const ADDED = 'gpt-added';
  backend.clearCodexModelCache();
  accounts._resetCodexPoolForTest();
  try {
    Date.now = () => oldNow() - 11 * 60_000;
    CATALOGS.alpha = [DROPPED];
    await backend.getCodexModelSlugs(seat('alpha', SIX_HOURS));
  } finally {
    Date.now = oldNow;
  }
  CATALOGS.alpha = [BASE, ADDED];
  process.env.DARIO_CODEX_ACCOUNT = 'alpha';
  const meteredBefore = state.apiKeyBackendHits;
  state.seen.length = 0;
  await askChat(DROPPED);
  check('the removed slug routes as an unlisted model', state.seen.length === 0 && state.apiKeyBackendHits === meteredBefore + 1);
  await ask('new after refresh', ADDED);
  check('the next request uses the newly listed slug', state.seen.at(-1)?.alias === 'alpha'
    && state.seen.at(-1)?.model === ADDED, JSON.stringify(state.seen.at(-1)));
  delete process.env.DARIO_CODEX_ACCOUNT;
  CATALOGS.alpha = [BASE];
}

header('comparison targets discover the fitting subscription seat without binding');
{
  backend.clearCodexModelCache();
  state.seen.length = 0;
  const compare = await runCompare({
    targetModel: BRAVO_ONLY, corsOrigin: 'http://localhost', timeoutMs: 5_000, verbose: false,
    shape: 'openai', body: Buffer.from(JSON.stringify({
      model: BASE, stream: true, messages: [{ role: 'user', content: 'compare without a binding' }],
    })),
  });
  check('a compare target available only on bravo is served by bravo', compare.side?.status === 200
    && state.seen.at(-1)?.alias === 'bravo', JSON.stringify(compare));
  check('compare left no binding or seat held', loadsBinding('compare without a binding') === null && idleEverywhere(), loads());
}

header('two unpinned seats refresh their stale catalogs before billing')
{
  await backend._codexBackgroundListReadsSettled();
  accounts._resetCodexPoolForTest();
  accounts._resetCodexRefreshFailuresForTest();
  backend.clearCodexModelCache();
  await writeSeat('alpha');
  await writeSeat('bravo');
  await backend.getCodexModelSlugs(seat('alpha', SIX_HOURS));
  await backend.getCodexModelSlugs(seat('bravo', SIX_HOURS));
  const name = 'gpt-stale-peer';
  CATALOGS.bravo.push(name);
  const now = Date.now;
  Date.now = () => now() + 11 * 60_000;
  const before = state.apiKeyBackendHits;
  try {
    const result = await askChat(name);
    check('a newly listed peer model goes to its subscription, not the meter',
      result.status === 200 && state.seen.at(-1)?.alias === 'bravo' && state.apiKeyBackendHits === before, result.status);
  } finally {
    Date.now = now;
    CATALOGS.bravo.pop();
    backend.clearCodexModelCache();
  }
}

header('an exact warm route does not wait for an unrelated catalog read');
{
  await backend._codexBackgroundListReadsSettled();
  backend.clearCodexModelCache();
  await backend.getCodexModelSlugs(seat('alpha', SIX_HOURS));
  let unblockBravo;
  bravoModelReadBarrier = new Promise((resolve) => { unblockBravo = resolve; });
  try {
    const before = state.reads.filter((alias) => alias === 'bravo').length;
    const result = await Promise.race([ask('warm route', BASE), sleep(1_000).then(() => ({ status: 0 }))]);
    check('alpha answers while bravo is still blocked', result.status === 200 && state.seen.at(-1)?.alias === 'alpha');
    check('the unrelated cold catalog was requested once', state.reads.filter((alias) => alias === 'bravo').length === before + 1);
  } finally {
    unblockBravo();
    bravoModelReadBarrier = undefined;
    await backend._codexBackgroundListReadsSettled();
  }
}
async function whileBravoRefreshes(text, duringRefresh) {
  const account = { ...seat('bravo', Date.now() - 60_000), grantedAt: 1 };
  await accounts.saveCodexAccount(account);
  await backend.getCodexModelSlugs(account);
  let reached;
  let resume;
  const started = new Promise((resolve) => { reached = resolve; });
  const pending = new Promise((resolve) => { resume = resolve; });
  pausedRefresh = () => { reached(); return pending; };
  const request = ask(text);
  try {
    await Promise.race([started, request.then(() => { throw new Error('response arrived before refresh started'); })]);
    await duringRefresh();
  } finally {
    resume();
    pausedRefresh = undefined;
  }
  return request;
}

header('a new login installed during refresh must supply its own model list');
{
  accounts._resetCodexPoolForTest();
  state.seen.length = 0;
  const result = await whileBravoRefreshes('replacement grant', async () => {
    CATALOGS.bravo = [BRAVO_ONLY];
    await accounts.saveCodexAccount({ ...seat('bravo', SIX_HOURS), accessToken: 'codex-at-bravo-new', grantedAt: 2 });
  });
  check('the replacement grant did not receive a model from the old catalog',
    result.status === 200 && state.seen.length === 1 && state.seen[0].alias === 'alpha', JSON.stringify(state.seen));
  CATALOGS.bravo = [SUFFIXED, BRAVO_ONLY];
}

header('a request waiting on a better fit honors a binding set in the meantime');
{
  accounts._resetCodexPoolForTest();
  backend.clearCodexModelCache();
  await backend.getCodexModelSlugs(seat('alpha', SIX_HOURS));
  state.seen.length = 0;
  const text = 'same opening during refresh';
  const result = await whileBravoRefreshes(text, async () => {
    const parallel = await ask(text, BASE);
    check('the overlapping request establishes a binding to alpha', parallel.status === 200 && loadsBinding(text) === 'alpha');
  });
  check('both requests serve through the same account', result.status === 200
    && state.seen.length === 2 && state.seen.every(({ alias }) => alias === 'alpha'), JSON.stringify(state.seen));
  check('the binding and all seat holds settle', loadsBinding(text) === 'alpha' && idleEverywhere(), loads());
}

header('repeat grant changes exhaust routing locally before forwarding');
{
  backend.clearCodexModelCache();
  accounts._resetCodexPoolForTest();
  let grant = 100;
  const writeAlpha = () => accounts.saveCodexAccount({
    ...seat('alpha', SIX_HOURS), accessToken: `codex-at-alpha-${grant}`, grantedAt: grant,
  });
  await writeAlpha();
  replaceAlphaDuringModelRead = () => { grant++; return writeAlpha(); };
  const before = state.apiKeyBackendHits;
  state.seen.length = 0;
  try {
    const result = await ask('grant churn during preferred catalog reads', BASE);
    check('three invalidated snapshots end in a local 503', grant === 103 && result.status === 503
      && result.body.includes('routing changed'), JSON.stringify({ grant, ...result }));
    check('no answer was forwarded, bound or held', state.seen.length === 0 && before === state.apiKeyBackendHits
      && loadsBinding('grant churn during preferred catalog reads') === null && idleEverywhere(), loads());
  } finally {
    replaceAlphaDuringModelRead = undefined;
    await writeSeat('alpha');
  }
}

header('cold credentials failures preserve explicit provider precedence');
{
  backend.clearCodexModelCache();
  accounts._resetCodexPoolForTest();
  accounts._resetCodexRefreshFailuresForTest();
  for (const alias of SEATS) await writeSeat(alias, Date.now() - 60_000);
  const meteredBefore = state.apiKeyBackendHits;
  state.seen.length = 0;
  const failed = await askChat(`codex:${BASE}`);
  check('explicit ChatGPT gets a credentials error without an available catalog',
    failed.status === 503 && failed.body.includes('alpha') && state.seen.length === 0 && state.apiKeyBackendHits === meteredBefore);
  const ordinary = await askChat(BASE);
  check('cold seats whose credentials cannot load do not block the configured API route', ordinary.status === 500 && state.apiKeyBackendHits === meteredBefore + 1);
  check('an explicit metered model still routes there', (await askChat(`openai:${BASE}`)).status === 500 && state.apiKeyBackendHits === meteredBefore + 2);
  check('no seat was bound or held', loadsBinding('check subscription ownership') === null && idleEverywhere(), loads());
  check('all discovery and forwarding stayed offline', outbound.length === 0, outbound.join(', '));
}
codexStub.close();
await rm(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
