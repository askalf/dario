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

const state = { seen: [], refreshes: 0, apiKeyBackendHits: 0 };
const bearerAlias = (req) => /codex-at-([a-z]+)/i.exec(req.headers['authorization'] || '')?.[1] ?? null;

const codexStub = createServer((req, res) => {
  const alias = bearerAlias(req);
  if (req.url.startsWith('/api-key-backend')) {
    state.apiKeyBackendHits++;
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'api-key backend reached' } }));
    return;
  }
  if (req.url.startsWith('/oauth/token')) {
    state.refreshes++;
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'refresh token revoked' }));
    return;
  }
  if (req.url.startsWith('/models')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: (CATALOGS[alias] ?? []).map((slug) => ({ slug, visibility: 'list' })) }));
    return;
  }
  if (req.url.startsWith('/responses')) {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      state.seen.push({ alias, model: JSON.parse(raw || '{}').model ?? null });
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

const ask = (text, model = SUFFIXED) => fetch(`http://127.0.0.1:${PROXY_PORT}/v1/responses`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  signal: AbortSignal.timeout(10_000),
  body: JSON.stringify({
    model, stream: true,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
  }),
}).then(async (r) => ({ status: r.status, body: await r.text().catch(() => '') }), (err) => ({ status: 0, body: String(err) }));
const idleEverywhere = () => SEATS.every((a) => accounts.codexInFlightFor(a) === 0);
const loads = () => SEATS.map((a) => `${a}=${accounts.codexInFlightFor(a)}`).join(' ');

header('a better-fitting seat whose credentials cannot load gives the request back to the seat that loaded');
{
  await backend.getCodexModelSlugs(seat('bravo', SIX_HOURS));
  for (const turn of ['first', 'same request again']) {
    const r = await ask('a conversation that starts on alpha');
    check(`${turn}: served`, r.status === 200, r.status);
    check(`${turn}: by alpha, whose credentials load`, state.seen.at(-1)?.alias === 'alpha', state.seen.at(-1)?.alias);
    check(`${turn}: with the effort suffix read off for alpha`, state.seen.at(-1)?.model === BASE, state.seen.at(-1)?.model);
  }
  check('bravo was tried and its refresh failed', state.refreshes >= 1, state.refreshes);
  check('no seat is left held or in flight', idleEverywhere(), loads());
}

header('a seat that fits worse never replaces the best one that loaded');
{
  accounts._resetCodexPoolForTest();
  accounts._resetCodexRefreshFailuresForTest();
  await backend.getCodexModelSlugs(seat('charlie', SIX_HOURS));
  const refreshesBefore = state.refreshes;
  for (const turn of ['fresh pool', 'bravo remembered as failing']) {
    state.seen.length = 0;
    const r = await ask(`three seats ${turn}`);
    check(`${turn}: served by alpha, the seat that lists the base slug`, r.status === 200 && state.seen.at(-1)?.alias === 'alpha',
      `${r.status} ${state.seen.at(-1)?.alias}`);
    check(`${turn}: charlie, which lists neither, served nothing`, !state.seen.some((s) => s.alias === 'charlie'));
  }
  check('bravo was tried in the fresh pool, then skipped', state.refreshes === refreshesBefore + 1, state.refreshes - refreshesBefore);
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

header('a remembered refresh failure keeps ownership even with no askable seats');
{
  accounts._resetCodexPoolForTest();
  const dir = join(tmpHome, '.dario', 'codex-accounts');
  const expired = Date.now() - 60_000;
  for (const alias of ['alpha', 'charlie']) {
    const credentials = seat(alias, expired);
    await writeFile(join(dir, `${alias}.json`), JSON.stringify(credentials));
    await accounts.getFreshCodexAccount(credentials).catch(() => {});
  }
  const refreshesBefore = state.refreshes;
  const backendBefore = state.apiKeyBackendHits;
  state.seen.length = 0;
  const r = await askChat(BRAVO_ONLY);
  check('the response names the fitting seat', r.status === 503 && r.body.includes('bravo'), `${r.status} ${r.body}`);
  check('no refresh or provider call is made', state.refreshes === refreshesBefore && state.apiKeyBackendHits === backendBefore && state.seen.length === 0);
  check('no seat is left held or in flight', idleEverywhere(), loads());
  for (const alias of ['alpha', 'charlie']) await writeFile(join(dir, `${alias}.json`), JSON.stringify(seat(alias, SIX_HOURS)));
}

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

header('a pinned seat is routed on its list as loaded, not on the copy cached before');
{
  const DROPPED = 'gpt-alpha-dropped';
  const realNow = Date.now;
  backend.clearCodexModelCache();
  accounts._resetCodexPoolForTest();
  // alpha's cached list is past its lifetime and holds a model alpha has dropped since
  CATALOGS.alpha = [BASE, DROPPED];
  Date.now = () => realNow() - 11 * 60_000;
  await backend.getCodexModelSlugs(seat('alpha', SIX_HOURS));
  Date.now = realNow;
  CATALOGS.alpha = [BASE];
  check('the cached copy still holds the dropped model', backend.peekCodexModelSlugs('alpha')?.includes(DROPPED) === true);
  process.env.DARIO_CODEX_ACCOUNT = 'alpha';
  let backendBefore = state.apiKeyBackendHits;
  state.seen.length = 0;
  const dropped = await askChat(DROPPED);
  check('alpha is not sent a model its refreshed list no longer has', state.seen.length === 0, JSON.stringify(state.seen));
  check('the request is routed as a model no seat lists', state.apiKeyBackendHits === backendBefore + 1, `${dropped.status} ${dropped.body.slice(0, 160)}`);
  // a peer's cached list still counts: bravo cannot be asked, and the model only it lists stays on the subscription
  await backend.getCodexModelSlugs(seat('bravo', SIX_HOURS));
  backendBefore = state.apiKeyBackendHits;
  state.seen.length = 0;
  const peers = await askChat(BRAVO_ONLY);
  check('a model only a peer lists stays on the subscription under the pin',
    state.apiKeyBackendHits === backendBefore && state.seen.length === 1 && state.seen[0].alias === 'alpha',
    `${peers.status} ${JSON.stringify(state.seen)} ${state.apiKeyBackendHits - backendBefore}`);
  delete process.env.DARIO_CODEX_ACCOUNT;
  check('no seat is left held or in flight', idleEverywhere(), loads());
}

codexStub.close();
await rm(tmpHome, { recursive: true, force: true });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
