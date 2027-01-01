#!/usr/bin/env node
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, rm, unlink } from 'node:fs/promises';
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
const OPENAI_DEFAULT_PORT = await freePort();
const SLUG = 'gpt-target';
const SEATS = ['alpha', 'bravo', 'charlie'];
const DELTA_ONLY = 'gpt-delta-only';
const CATALOG_SLUG = { delta: DELTA_ONLY };

const state = { rateLimit: new Set(), retryAfter: '120', unauthorized: new Set(), seen: [], responses: 0, crlf: false, apiKeyBackendHits: 0, duringRefresh: null, unavailableModels: new Set() };
const bearerAlias = (req) => /codex-at-([a-z]+)/i.exec(req.headers['authorization'] || '')?.[1] ?? null;

const codexStub = createServer((req, res) => {
  const alias = bearerAlias(req);
  if (req.url.startsWith('/api-key-backend')) {
    state.apiKeyBackendHits++;
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'api-key backend reached' } }));
    return;
  }
  if (req.url.startsWith('/token')) {
    req.resume();
    req.on('end', async () => {
      const during = state.duringRefresh;
      state.duringRefresh = null;
      if (during) await during();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'codex-at-refreshed', refresh_token: 'codex-rt-refreshed', expires_in: 3600 }));
    });
    return;
  }
  if (req.url.startsWith('/models')) {
    if (state.unavailableModels.has(alias)) { res.writeHead(503).end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: [{ slug: CATALOG_SLUG[alias] ?? SLUG, visibility: 'list' }] }));
    return;
  }
  if (req.url.startsWith('/responses')) {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const body = JSON.parse(raw || '{}');
      state.seen.push({ alias, previous: body.previous_response_id ?? null, model: body.model ?? null, effort: body.reasoning?.effort ?? null });
      if (state.unauthorized.has(alias)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'token rejected' } }));
        return;
      }
      if (state.rateLimit.has(alias)) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': state.retryAfter });
        res.end(JSON.stringify({ error: { message: 'rate limited', type: 'rate_limit_error' } }));
        return;
      }
      const id = `resp_${alias}_${++state.responses}`;
      const frames = [
        `data: {"type":"response.created","response":{"id":"${id}"}}`,
        'data: {"type":"response.output_text.delta","delta":"ok"}',
        `data: {"type":"response.completed","response":{"id":"${id}","usage":{"input_tokens":1,"output_tokens":1}}}`,
      ];
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const frame of frames) {
        if (state.crlf) {
          res.write(`${frame}\r\n\r`);
          await sleep(20);
          res.write('\n');
          await sleep(20);
        } else {
          res.write(`${frame}\n\n`);
        }
      }
      res.end();
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-stateful-follow-up-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
process.env.DARIO_CODEX_TOKEN_URL = `http://127.0.0.1:${CODEX_PORT}/token`;
const requestLog = join(tmpHome, 'requests.jsonl');

const SIX_HOURS = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: SIX_HOURS, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
const codexDir = join(tmpHome, '.dario', 'codex-accounts');
await mkdir(codexDir, { recursive: true });
const idTokenFor = (accountId, sub = 'user-first') => `x.${Buffer.from(JSON.stringify({ sub, 'https://api.openai.com/auth': { chatgpt_account_id: accountId } })).toString('base64url')}.y`;
const GRANTED_AT = Date.now() - 86_400_000;
const seat = (alias) => ({ alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt: SIX_HOURS, idToken: idTokenFor(`acct-${alias}`), grantedAt: GRANTED_AT });
const legacySeat = (alias) => ({ alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt: SIX_HOURS });
for (const alias of SEATS) await writeFile(join(codexDir, `${alias}.json`), JSON.stringify(seat(alias)));
await mkdir(join(tmpHome, '.dario', 'backends'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'backends', 'openai.json'), JSON.stringify({
  provider: 'openai', name: 'openai', apiKey: 'sk-test', baseUrl: `http://127.0.0.1:${CODEX_PORT}/api-key-backend`,
}));

const outbound = refuseOutboundFetch({ claudeModels: ['claude-sonnet-5'] });
const { startProxy } = await import('../dist/proxy.js');
const accounts = await import('../dist/codex-accounts.js');
const { clearCodexModelCache, getCodexModelSlugs } = await import('../dist/codex-backend.js');
const { createKey, writeKeysFile } = await import('../dist/keys.js');
const keys = { version: 1, keys: [] };
const firstKey = createKey(keys, 'first').secret;
const otherKey = createKey(keys, 'other').secret;
writeKeysFile(join(tmpHome, '.dario', 'keys.json'), keys);

const claude = { messages: 0 };
const anthropicFetch = async (url, init) => {
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  claude.messages++;
  return new Response(JSON.stringify({ error: { message: 'claude fallback reached' } }), {
    status: 500, headers: { 'content-type': 'application/json' },
  });
};

await startProxy({
  port: PROXY_PORT, host: '127.0.0.1', verbose: false,
  passthrough: false, noLiveCapture: true, fetchImpl: anthropicFetch,
  poolFallbackModel: `${SLUG},claude-sonnet-5`, logFile: requestLog,
  modelAliases: { 'stored-alias': 'codex:' + SLUG, 'api-alias': 'openai:claude-sonnet-5', 'bare-alias': 'minimax' },
});
// a second proxy whose server-wide default sends every unprefixed request to the API-key backend
await startProxy({
  port: OPENAI_DEFAULT_PORT, host: '127.0.0.1', verbose: false,
  passthrough: false, noLiveCapture: true, fetchImpl: anthropicFetch,
  model: 'openai:gpt-server-default',
});
for (const port of [PROXY_PORT, OPENAI_DEFAULT_PORT]) {
  for (let i = 0; i < 50; i++) {
    try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); }
  }
}

const servedBy = () => state.seen.at(-1)?.alias ?? null;
const ask = async ({ text = `probe ${Math.random()}`, previous, model = SLUG, effort, store, key, headers, port = PROXY_PORT } = {}) => {
  const r = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}), ...headers },
    body: JSON.stringify({
      model, stream: true, store,
      ...(previous ? { previous_response_id: previous } : {}),
      ...(effort ? { reasoning: { effort } } : {}),
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
    }),
  });
  const body = await r.text().catch(() => '');
  return { status: r.status, headers: r.headers, body, id: /"id":"(resp_[a-z]+_\d+)"/.exec(body)?.[1] ?? null };
};

header('a follow-up whose issuer declines gets that decline, not a peer or Claude');
{
  state.seen.length = 0;
  const opened = await ask({ text: 'open a stored thread' });
  const issuer = servedBy();
  check('the opening turn is served', opened.status === 200 && opened.id !== null, `${opened.status} ${opened.id}`);
  state.rateLimit.add(issuer);
  const before = claude.messages;
  state.seen.length = 0;
  const followUp = await ask({ text: 'and then?', previous: opened.id });
  check('the issuer\'s 429 reaches the client', followUp.status === 429, followUp.status);
  check('only the issuer was asked', state.seen.length === 1 && state.seen[0].alias === issuer, state.seen.map((s) => s.alias).join(','));
  check('Claude was not asked', claude.messages === before, claude.messages - before);
  state.rateLimit.clear();
  accounts._resetCodexPoolForTest();
}

header('a follow-up whose issuer was removed is refused, not sent elsewhere');
{
  state.seen.length = 0;
  const opened = await ask({ text: 'a thread on a seat that goes away' });
  const issuer = servedBy();
  await unlink(join(codexDir, `${issuer}.json`));
  accounts.resetCodexPresenceCache();
  state.seen.length = 0;
  const followUp = await ask({ text: 'still there?', previous: opened.id });
  check('refused as a bad request', followUp.status === 400, followUp.status);
  check('with previous_response_not_found', followUp.body.includes('previous_response_not_found'), followUp.body.slice(0, 200));
  check('no account was asked', state.seen.length === 0, state.seen.map((s) => s.alias).join(','));
  await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify(seat(issuer)));
  accounts.resetCodexPresenceCache();
  accounts._resetCodexPoolForTest();
}

header('a follow-up naming a response this proxy does not know is refused');
{
  state.seen.length = 0;
  const before = claude.messages;
  const followUp = await ask({ text: 'after a restart', previous: 'resp_unknown_1' });
  check('refused as a bad request', followUp.status === 400 && followUp.body.includes('previous_response_not_found'), `${followUp.status} ${followUp.body.slice(0, 160)}`);
  check('no account and no Claude was asked', state.seen.length === 0 && claude.messages === before);
}

header('a follow-up stays with the same account and user across a renewal or re-sign-in');
{
  const replacements = [
    ['another login in the same workspace', (issuer) => idTokenFor(`acct-${issuer}`, 'other-user')],
    ['a login synced from another workspace', () => idTokenFor('acct-elsewhere')],
    ['a login missing the user claim', (issuer) => idTokenFor(`acct-${issuer}`, null)],
    ['a login missing the account claim', () => idTokenFor(undefined)],
  ];
  for (const [label, idToken] of replacements) {
    const opened = await ask({ text: `a thread before ${label}` });
    const issuer = servedBy();
    await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify({
      ...seat(issuer), idToken: idToken(issuer),
    }));
    state.seen.length = 0;
    const claudeBefore = claude.messages;
    const followUp = await ask({ text: 'same alias, same account?', previous: opened.id });
    check(`${label}: refused with previous_response_not_found`, followUp.status === 400 && followUp.body.includes('previous_response_not_found'),
      `${followUp.status} ${followUp.body.slice(0, 160)}`);
    check(`${label}: nothing upstream was asked`, state.seen.length === 0 && claude.messages === claudeBefore);
    await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify(seat(issuer)));
  }
  for (const reauth of [false, true]) {
    const opened = await ask({ text: 'a thread across a token refresh or re-sign-in' });
    const issuer = servedBy();
    await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify({
      ...seat(issuer), refreshToken: 'codex-rt-rotated',
      ...(reauth ? { grantedAt: Date.now(), accessToken: 'codex-at-reauth' } : {}),
    }));
    state.seen.length = 0;
    const followUp = await ask({ text: 'after renewing the login', previous: opened.id });
    check(reauth ? 'a re-sign-in for the same account and user keeps the thread' : 'a refreshed token keeps the thread',
      followUp.status === 200 && state.seen.length === 1 && servedBy() === (reauth ? 'reauth' : issuer),
      `${followUp.status} ${servedBy()}`);
    await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify(seat(issuer)));
  }
  accounts._resetCodexPoolForTest();
}

header('an unknown follow-up goes to the exact pinned seat or is refused');
{
  process.env.DARIO_CODEX_ACCOUNT = 'ghost';
  state.seen.length = 0;
  const claudeBefore = claude.messages;
  const removedPin = await ask({ text: 'pinned to a removed seat', previous: 'resp_unknown_2' });
  check('a pin naming a removed seat is refused', removedPin.status === 400 && removedPin.body.includes('previous_response_not_found'),
    `${removedPin.status} ${removedPin.body.slice(0, 200)}`);
  check('no other seat, Claude or API-key backend was asked',
    state.seen.length === 0 && claude.messages === claudeBefore && state.apiKeyBackendHits === 0,
    `${state.seen.map((s) => s.alias).join(',')} ${claude.messages - claudeBefore} ${state.apiKeyBackendHits}`);

  await writeFile(join(codexDir, 'delta.json'), JSON.stringify(seat('delta')));
  accounts.resetCodexPresenceCache();
  process.env.DARIO_CODEX_ACCOUNT = 'delta';
  state.seen.length = 0;
  const presentPin = await ask({ text: 'pinned to a seat whose catalog omits the model', previous: 'resp_unknown_3' });
  check('a present pin gets the follow-up although its catalog omits the model', presentPin.status === 200 && servedBy() === 'delta',
    `${presentPin.status} ${servedBy()}`);
  check('only the pinned seat was asked', state.seen.every((s) => s.alias === 'delta'), state.seen.map((s) => s.alias).join(','));
  clearCodexModelCache();
  await getCodexModelSlugs(seat('alpha'));
  const withSuffix = SLUG + ':high';
  state.seen.length = 0;
  const inferred = await ask({ model: withSuffix, previous: 'resp_pinned_suffix' });
  check('a definite base name from the peer catalog is also used on the wire',
    inferred.status === 200 && state.seen.length === 1 && servedBy() === 'delta'
      && state.seen[0].model === SLUG && state.seen[0].effort === 'high', JSON.stringify(state.seen));
  CATALOG_SLUG.bravo = withSuffix;
  await getCodexModelSlugs(seat('bravo'));
  state.seen.length = 0;
  const ambiguous = await ask({ model: withSuffix, previous: 'resp_pinned_ambiguous' });
  check('disagreeing peer catalogs with no pinned match are refused locally',
    ambiguous.status === 400 && state.seen.length === 0 && ambiguous.body.includes('previous_response_not_found')
      && JSON.parse(ambiguous.body).error.message.includes('Resend the full input without previous_response_id'));
  CATALOG_SLUG.delta = withSuffix;
  clearCodexModelCache();
  await getCodexModelSlugs(seat('alpha'));
  state.seen.length = 0;
  const literal = await ask({ model: withSuffix, effort: 'low', previous: 'resp_pinned_literal' });
  check('the pinned catalog keeps its literal model and separate effort',
    literal.status === 200 && state.seen.length === 1 && servedBy() === 'delta'
      && state.seen[0].model === withSuffix && state.seen[0].effort === 'low', JSON.stringify(state.seen));
  state.unavailableModels.add('delta');
  clearCodexModelCache();
  await getCodexModelSlugs(seat('alpha'));
  state.seen.length = 0;
  const uncertain = await ask({ model: withSuffix, previous: 'resp_pinned_no_catalog' });
  check('peer base alone cannot rewrite a model if the pin catalog is unavailable',
    uncertain.status === 400 && state.seen.length === 0 && uncertain.body.includes('previous_response_not_found'));
  state.unavailableModels.delete('delta');
  delete CATALOG_SLUG.bravo;
  CATALOG_SLUG.delta = DELTA_ONLY;
  clearCodexModelCache();
  delete process.env.DARIO_CODEX_ACCOUNT;
  await unlink(join(codexDir, 'delta.json'));
  accounts.resetCodexPresenceCache();
  accounts._resetCodexPoolForTest();
}

header('a known follow-up that names another provider goes to that provider');
{
  state.seen.length = 0;
  const opened = await ask({ text: 'a thread that later names another provider' });
  const issuer = servedBy();
  check('the opening turn is served', opened.status === 200 && opened.id !== null, `${opened.status} ${opened.id}`);
  state.seen.length = 0;
  const claudeNamed = await ask({ text: 'now on Claude', previous: opened.id, model: 'claude:claude-sonnet-5' });
  const claudeError = JSON.parse(claudeNamed.body).error;
  check('a claude: prefix returns the route’s unsupported-field error',
    claudeNamed.status === 400 && claudeError.param === 'previous_response_id' && claudeError.code === null && claudeError.message.includes('Claude pool'),
    `${claudeNamed.status} ${claudeNamed.body.slice(0, 200)}`);
  for (const model of ['openai:claude-sonnet-5', 'api-alias']) {
    const openaiNamed = await ask({ previous: opened.id, model });
    const error = JSON.parse(openaiNamed.body).error;
    check(model + ' retains the explicit unsupported route', openaiNamed.status === 400
      && error.param === 'previous_response_id' && error.code === null, openaiNamed.body.slice(0, 200));
  }
  check('no ChatGPT seat was asked', state.seen.length === 0, state.seen.map((s) => s.alias).join(','));
  for (const model of ['minimax', 'bare-alias']) {
    state.seen.length = 0;
    const followUp = await ask({ previous: opened.id, model });
    check(model + ' is a bare name and uses the issuer', followUp.status === 200
      && state.seen.length === 1 && servedBy() === issuer && state.seen[0].model === 'minimax', JSON.stringify(state.seen));
  }
  const codexNamed = await ask({ text: 'back on codex', previous: opened.id, model: `codex:${SLUG}` });
  check('a codex: prefix still goes to the issuer', codexNamed.status === 200 && servedBy() === issuer, `${codexNamed.status} ${servedBy()} ${issuer}`);
  accounts._resetCodexPoolForTest();
}

header('legacy seats continue a stored response when the selected seat and login are safe');
{
  for (const alias of SEATS) await writeFile(join(codexDir, `${alias}.json`), JSON.stringify(legacySeat(alias)));
  accounts._resetCodexPoolForTest();
  const opened = await ask({ text: 'a thread on a seat stored before login records' });
  const issuer = servedBy();
  check('the opening turn is served', opened.status === 200 && opened.id !== null, `${opened.status} ${opened.id}`);
  state.seen.length = 0;
  const unpinned = await ask({ previous: opened.id });
  check('multiple seats with no pin cannot continue an unverifiable response',
    unpinned.status === 400 && state.seen.length === 0, unpinned.body);
  process.env.DARIO_CODEX_ACCOUNT = issuer;
  const pinned = await ask({ previous: opened.id });
  check('an unchanged legacy seat can continue its own response when pinned',
    pinned.status === 200 && state.seen.length === 1 && servedBy() === issuer, pinned.body);
  state.seen.length = 0;
  process.env.DARIO_CODEX_ACCOUNT = SEATS.find((alias) => alias !== issuer);
  const otherPin = await ask({ previous: opened.id });
  check('a different pin does not receive a recorded legacy response', otherPin.status === 400 && state.seen.length === 0, otherPin.body);
  delete process.env.DARIO_CODEX_ACCOUNT;
  for (const alias of SEATS.filter((alias) => alias !== issuer)) await unlink(join(codexDir, `${alias}.json`));
  const onlyLegacy = await ask({ previous: opened.id });
  check('an unchanged legacy seat can continue its own response when it is the only seat',
    onlyLegacy.status === 200 && state.seen.length === 1 && servedBy() === issuer, onlyLegacy.body);
  await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify({
    ...legacySeat(issuer), accessToken: 'codex-at-swapped', refreshToken: 'codex-rt-swapped',
  }));
  state.seen.length = 0;
  const claudeBefore = claude.messages;
  const followUp = await ask({ previous: opened.id });
  check('a changed credential pair without identity is refused even on the sole seat',
    followUp.status === 400 && followUp.body.includes('previous_response_not_found')
      && state.seen.length === 0 && claude.messages === claudeBefore, followUp.body);
  const { grantedAt, ...seatWithoutGrant } = seat(issuer);
  await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify(seatWithoutGrant));
  clearCodexModelCache();
  const recorded = await ask();
  state.seen.length = 0;
  const datedFollowUp = await ask({ previous: recorded.id });
  check('a legacy seat with both identity claims does not need a grant timestamp',
    datedFollowUp.status === 200 && state.seen.length === 1 && servedBy() === issuer, datedFollowUp.body);
  for (const alias of SEATS) await writeFile(join(codexDir, `${alias}.json`), JSON.stringify(seat(alias)));
  accounts._resetCodexPoolForTest();
  clearCodexModelCache();
}

header('stateless response IDs are not retained');
{
  const opened = await ask({ store: false });
  state.seen.length = 0;
  const followUp = await ask({ previous: opened.id });
  check('store: false does not establish issuer affinity for a later request',
    opened.status === 200 && opened.id !== null && followUp.status === 400 && state.seen.length === 0, followUp.body);
}

header('under a server-wide openai: default, an unprefixed follow-up still goes to the account that issued it');
{
  accounts._resetCodexPoolForTest();
  state.seen.length = 0;
  const opened = await ask({ text: 'opened with a codex: prefix under an openai: default', model: `codex:${SLUG}`, port: OPENAI_DEFAULT_PORT });
  const issuer = servedBy();
  check('the opening turn is served by a ChatGPT seat', opened.status === 200 && opened.id !== null && issuer !== null, `${opened.status} ${opened.id} ${issuer}`);
  state.seen.length = 0;
  const backendBefore = state.apiKeyBackendHits;
  const followUp = await ask({ text: 'no prefix this time', previous: opened.id, port: OPENAI_DEFAULT_PORT });
  check('the issuer gets the follow-up', followUp.status === 200 && servedBy() === issuer, `${followUp.status} ${servedBy()} ${issuer} ${followUp.body.slice(0, 160)}`);
  check('the API-key backend was not asked', state.apiKeyBackendHits === backendBefore, state.apiKeyBackendHits - backendBefore);
  check('under the model the client sent, not the server default', state.seen.at(-1)?.model === SLUG, String(state.seen.at(-1)?.model));
  state.seen.length = 0;
  const openaiNamed = await ask({ text: 'now naming the API key', previous: opened.id, model: 'openai:claude-sonnet-5', port: OPENAI_DEFAULT_PORT });
  const error = JSON.parse(openaiNamed.body).error;
  check('an explicitly requested OpenAI route returns the unsupported-field error',
    openaiNamed.status === 400 && error.param === 'previous_response_id' && error.code === null,
    `${openaiNamed.status} ${openaiNamed.body.slice(0, 160)}`);
  check('and no ChatGPT seat was asked', state.seen.length === 0, state.seen.map((s) => s.alias).join(','));
  accounts._resetCodexPoolForTest();
}

header('a known follow-up keeps the native model and effort when catalog discovery fails');
{
  const opened = await ask();
  const issuer = servedBy();
  check('the stored turn opened', opened.status === 200 && opened.id !== null && issuer !== null);
  state.unavailableModels.add(issuer);
  clearCodexModelCache();
  for (const [model, expected] of [
    [SLUG, SLUG],
    ['chatgpt:' + SLUG, SLUG],
    ['stored-alias', SLUG],
    [SLUG + ':high', SLUG + ':high'],
  ]) {
    state.seen.length = 0;
    const followUp = await ask({ previous: opened.id, model, effort: 'low' });
    check(model + ' retains its wire model and explicit effort on the issuing login',
      followUp.status === 200 && state.seen.length === 1 && state.seen[0].alias === issuer
        && state.seen[0].model === expected && state.seen[0].effort === 'low', JSON.stringify(state.seen));
  }
  state.unavailableModels.clear();
  clearCodexModelCache();
  await getCodexModelSlugs(await accounts.loadCodexAccount(issuer));
  const now = Date.now;
  state.unavailableModels.add(issuer);
  Date.now = () => now() + 11 * 60 * 1000;
  try {
    state.seen.length = 0;
    const stale = await ask({ previous: opened.id, model: SLUG + ':high', effort: 'low' });
    check('the retained but stale base slug cannot rewrite the native model after refresh fails',
      stale.status === 200 && state.seen.length === 1 && state.seen[0].model === SLUG + ':high'
        && state.seen[0].effort === 'low', JSON.stringify(state.seen));
  } finally {
    Date.now = now;
    state.unavailableModels.clear();
    clearCodexModelCache();
  }
}

header('only the authenticated key that opened a response can continue it');
{
  const opened = await ask({ key: firstKey });
  const issuer = servedBy();
  state.seen.length = 0;
  process.env.DARIO_CODEX_ACCOUNT = issuer;
  const refusal = await ask({ previous: opened.id, key: otherKey, headers: { 'x-dario-consumer': 'first' } });
  const root = await ask({ previous: opened.id });
  // The log is written behind the answer. This refusal is the first line under the other key.
  let deniedLog;
  for (let i = 0; i < 100 && !deniedLog; i++) {
    if (i > 0) await sleep(50);
    const lines = (await readFile(requestLog, 'utf8')).split('\n').slice(0, -1).map((line) => JSON.parse(line));
    deniedLog = lines.find((line) => line.consumer === 'other');
  }
  check('the local refusal has CORS and does not write the response ID into the request log',
    refusal.headers.get('access-control-allow-origin') === `http://localhost:${PROXY_PORT}`
      && deniedLog?.reject === 'previous_response_not_found'
      && !JSON.stringify(deniedLog).includes(opened.id), JSON.stringify(deniedLog));
  for (const model of ['claude:claude-sonnet-5', 'openai:claude-sonnet-5', 'api-alias']) {
    const [known, unknown] = await Promise.all([
      ask({ model, previous: opened.id, key: otherKey }),
      ask({ model, previous: 'resp_unknown_prefixed', key: otherKey }),
    ]);
    const error = JSON.parse(known.body).error;
    check(`${model} handles known and unknown IDs alike on the explicit route`,
      known.status === 400 && known.body === unknown.body && error.param === 'previous_response_id' && error.code === null, known.body);
  }
  check('neither the other key nor anonymous access can replay the response',
    [refusal, root].every((result) => result.status === 400 && result.body.includes('previous_response_not_found')
      && !result.body.includes(issuer)) && state.seen.length === 0);
  delete process.env.DARIO_CODEX_ACCOUNT;
  const own = await ask({ previous: opened.id, key: firstKey });
  check('the opening key can use the issuing seat', own.status === 200 && servedBy() === issuer);
}

header('a normal token refresh keeps the verified issuing login');
{
  for (const proactive of [true, false]) {
    const opened = await ask();
    const issuer = servedBy();
    if (proactive) {
      await writeFile(join(codexDir, issuer + '.json'), JSON.stringify({ ...seat(issuer), expiresAt: Date.now() + 60_000 }));
    } else {
      state.unauthorized.add(issuer);
    }
    state.seen.length = 0;
    const followUp = await ask({ previous: opened.id });
    const expected = proactive ? ['refreshed'] : [issuer, 'refreshed'];
    check('the same grant receives the follow-up after refresh',
      followUp.status === 200 && JSON.stringify(state.seen.map((entry) => entry.alias)) === JSON.stringify(expected),
      followUp.status + ' ' + JSON.stringify(state.seen));
    state.unauthorized.clear();
    await writeFile(join(codexDir, issuer + '.json'), JSON.stringify(seat(issuer)));
  }
}

header('a login replaced while the issuer refreshes never receives the follow-up');
{
  const replacement = (alias) => ({ alias, accessToken: 'codex-at-swapped', refreshToken: 'codex-rt-swapped', expiresAt: SIX_HOURS, idToken: idTokenFor('acct-swapped'), grantedAt: Date.now() });
  const cases = [
    ['a refresh before dispatch', (issuer) => writeFile(join(codexDir, `${issuer}.json`), JSON.stringify({ ...seat(issuer), expiresAt: Date.now() + 60_000 }))],
    ['a refresh after the backend rejects the token', async (issuer) => { state.unauthorized.add(issuer); }],
  ];
  for (const [label, arm] of cases) {
    state.seen.length = 0;
    const opened = await ask({ text: `a thread before ${label}` });
    const issuer = servedBy();
    check(`${label}: the opening turn is served`, opened.status === 200 && opened.id !== null, `${opened.status} ${opened.id}`);
    await arm(issuer);
    state.duringRefresh = () => writeFile(join(codexDir, `${issuer}.json`), JSON.stringify(replacement(issuer)));
    state.seen.length = 0;
    const claudeBefore = claude.messages;
    const followUp = await ask({ text: 'still the same account?', previous: opened.id });
    check(`${label}: refused with previous_response_not_found`, followUp.status === 400 && followUp.body.includes('previous_response_not_found'),
      `${followUp.status} ${followUp.body.slice(0, 200)}`);
    check(`${label}: the replacement login was never asked`, !state.seen.some((s) => s.alias === 'swapped') && claude.messages === claudeBefore,
      state.seen.map((s) => s.alias).join(','));
    state.unauthorized.clear();
    state.duringRefresh = null;
    await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify(seat(issuer)));
    accounts._resetCodexPoolForTest();
  }
}

header('a login replaced while its token is refreshed serves the request only when it is sent again, and owns that response');
{
  process.env.DARIO_CODEX_ACCOUNT = 'bravo';
  state.unauthorized.add('bravo');
  state.duringRefresh = () => writeFile(join(codexDir, 'bravo.json'), JSON.stringify({
    alias: 'bravo', accessToken: 'codex-at-swapped', refreshToken: 'codex-rt-swapped', expiresAt: SIX_HOURS, idToken: idTokenFor('acct-swapped'), grantedAt: Date.now(),
  }));
  state.seen.length = 0;
  const changed = await ask({ text: 'a thread whose token is rejected' });
  check('the request whose login changed asks for a retry', changed.status === 503 && !state.seen.some((s) => s.alias === 'swapped'),
    `${changed.status} ${state.seen.map((s) => s.alias).join(',')}`);
  const opened = await ask({ text: 'a thread whose token is rejected' });
  delete process.env.DARIO_CODEX_ACCOUNT;
  state.unauthorized.clear();
  check('the request sent again is served by the replacement login', opened.status === 200 && servedBy() === 'swapped', `${opened.status} ${servedBy()}`);
  state.seen.length = 0;
  const followUp = await ask({ text: 'and then?', previous: opened.id });
  check('the follow-up reaches the login that issued the response', followUp.status === 200 && servedBy() === 'swapped',
    `${followUp.status} ${servedBy()} ${followUp.body.slice(0, 160)}`);
  await writeFile(join(codexDir, 'bravo.json'), JSON.stringify(seat('bravo')));
  accounts._resetCodexPoolForTest();
}

header('the issuer is read off a stream whose events end in CRLF split across chunks');
{
  state.crlf = true;
  state.seen.length = 0;
  const opened = await ask({ text: 'a CRLF stream' });
  const issuer = servedBy();
  state.crlf = false;
  check('the opening turn is served', opened.status === 200 && opened.id !== null, `${opened.status} ${opened.id}`);
  process.env.DARIO_CODEX_ACCOUNT = SEATS.find((alias) => alias !== issuer);
  state.seen.length = 0;
  const followUp = await ask({ text: 'next', previous: opened.id });
  check('the follow-up reaches the issuer', followUp.status === 200 && servedBy() === issuer, `${followUp.status} ${servedBy()} vs ${issuer}`);
  delete process.env.DARIO_CODEX_ACCOUNT;
}

header('a follow-up keeps its issuer when no surviving catalog lists its model');
{
  await writeFile(join(codexDir, 'delta.json'), JSON.stringify(seat('delta')));
  accounts.resetCodexPresenceCache();
  process.env.DARIO_CODEX_ACCOUNT = 'delta';
  state.seen.length = 0;
  const opened = await ask({ text: 'a thread on the one seat with this model', model: DELTA_ONLY });
  delete process.env.DARIO_CODEX_ACCOUNT;
  check('the opening turn is served by delta', opened.status === 200 && servedBy() === 'delta', `${opened.status} ${servedBy()}`);
  await unlink(join(codexDir, 'delta.json'));
  accounts.resetCodexPresenceCache();
  const claudeBefore = claude.messages;
  state.seen.length = 0;
  const followUp = await ask({ text: 'and then?', previous: opened.id, model: DELTA_ONLY });
  check('refused with previous_response_not_found', followUp.status === 400 && followUp.body.includes('previous_response_not_found'),
    `${followUp.status} ${followUp.body.slice(0, 160)}`);
  check('no account, no Claude and no API-key backend was asked',
    state.seen.length === 0 && claude.messages === claudeBefore && state.apiKeyBackendHits === 0,
    `${state.seen.length} ${claude.messages - claudeBefore} ${state.apiKeyBackendHits}`);
}

header('a follow-up whose issuer was the last seat is still refused locally');
{
  state.seen.length = 0;
  const opened = await ask({ text: 'a thread before every seat goes' });
  check('the opening turn is served', opened.status === 200 && opened.id !== null, `${opened.status} ${opened.id}`);
  for (const alias of SEATS) await unlink(join(codexDir, `${alias}.json`));
  accounts.resetCodexPresenceCache();
  const claudeBefore = claude.messages;
  state.seen.length = 0;
  const followUp = await ask({ text: 'anyone there?', previous: opened.id });
  check('refused with previous_response_not_found', followUp.status === 400 && followUp.body.includes('previous_response_not_found'),
    `${followUp.status} ${followUp.body.slice(0, 160)}`);
  check('nothing upstream was asked', state.seen.length === 0 && claude.messages === claudeBefore && state.apiKeyBackendHits === 0);
}

header('an unknown ID may use the sole configured seat');
{
  await writeFile(join(codexDir, 'bravo.json'), JSON.stringify(seat('bravo')));
  state.seen.length = 0;
  const followUp = await ask({ previous: 'resp_unknown_only_seat' });
  check('only the sole seat received the ID',
    followUp.status === 200 && state.seen.length === 1 && servedBy() === 'bravo', followUp.status);
}

header('no seat is left held or in flight, and nothing left the machine');
{
  await sleep(50);
  check('seats idle', SEATS.every((a) => accounts.codexSeatLoad(a) === 0), SEATS.map((a) => `${a}=${accounts.codexSeatLoad(a)}`).join(' '));
  check('no outbound request', outbound.length === 0, outbound.join(', '));
}

codexStub.close();
await rm(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
