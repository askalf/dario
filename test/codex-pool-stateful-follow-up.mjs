#!/usr/bin/env node
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm, unlink } from 'node:fs/promises';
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
const SUFFIXED = 'gpt-suffix';
const COOL = 'gpt-cool';
const CATALOG_SLUG = { delta: DELTA_ONLY, echo: SUFFIXED, foxtrot: `${SUFFIXED}:high`, hotel: `${COOL}:low`, india: COOL };

const state = { rateLimit: new Set(), retryAfter: '120', unauthorized: new Set(), seen: [], responses: 0, crlf: false, apiKeyBackendHits: 0, duringRefresh: null };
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
    if (alias === 'golf') { res.writeHead(500).end(); return; }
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

const SIX_HOURS = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: SIX_HOURS, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
const codexDir = join(tmpHome, '.dario', 'codex-accounts');
await mkdir(codexDir, { recursive: true });
const idTokenFor = (accountId) => `x.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } })).toString('base64url')}.y`;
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

const claude = { messages: 0, effort: null };
const anthropicFetch = async (url, init) => {
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  claude.messages++;
  try { claude.effort = JSON.parse(Buffer.from(init?.body ?? '{}').toString()).output_config?.effort ?? null; } catch { claude.effort = null; }
  return new Response(JSON.stringify({ error: { message: 'claude fallback reached' } }), {
    status: 500, headers: { 'content-type': 'application/json' },
  });
};

await startProxy({
  port: PROXY_PORT, host: '127.0.0.1', verbose: false,
  passthrough: false, noLiveCapture: true, fetchImpl: anthropicFetch,
  poolFallbackModel: `${SLUG},claude-sonnet-5`,
  modelAliases: { 'gpt-native-alias': `codex:${SUFFIXED}` },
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

const busy = (alias, n) => { for (let i = 0; i < n; i++) accounts.codexInFlightStart(alias); };
const idle = (alias, n) => { for (let i = 0; i < n; i++) accounts.codexInFlightEnd(alias); };
const servedBy = () => state.seen.at(-1)?.alias ?? null;
const ask = async ({ text = `probe ${Math.random()}`, previous, model = SLUG, effort, port = PROXY_PORT } = {}) => {
  const r = await fetch(`http://127.0.0.1:${port}/v1/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model, stream: true,
      ...(previous ? { previous_response_id: previous } : {}),
      ...(effort ? { reasoning: { effort } } : {}),
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
    }),
  });
  const body = await r.text().catch(() => '');
  return { status: r.status, body, id: /"id":"(resp_[a-z]+_\d+)"/.exec(body)?.[1] ?? null };
};

header('the Claude fallback is armed for an ordinary request');
{
  for (const alias of SEATS) state.rateLimit.add(alias);
  state.seen.length = 0;
  await ask();
  check('every seat declined, then Claude was asked', claude.messages === 1 && state.seen.length === SEATS.length,
    `${claude.messages} ${state.seen.map((s) => s.alias).join(',')}`);
  state.rateLimit.clear();
  accounts._resetCodexPoolForTest();
}

header('the effort the client asked for goes with a request the Claude fallback takes');
{
  const chat = (model) => fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: `probe ${Math.random()}` }] }),
  }).then((r) => r.text());
  const cases = [
    ['a suffix on a Responses model', () => ask({ model: `${SLUG}:low` })],
    ['a separate reasoning.effort', () => ask({ model: SLUG, effort: 'low' })],
    ['a suffix on a chat completions model', () => chat(`${SLUG}:low`)],
  ];
  // every seat declines with nothing to wait for, so no cool-down outlives a case
  for (const alias of SEATS) state.rateLimit.add(alias);
  state.retryAfter = '0';
  for (const [label, send] of cases) {
    state.seen.length = 0;
    claude.effort = null;
    const before = claude.messages;
    await send();
    check(`${label}: every seat was asked for ${SLUG} and declined`,
      state.seen.length === SEATS.length && state.seen.every((s) => s.model === SLUG), JSON.stringify(state.seen));
    check(`${label}: Claude was asked at low`, claude.messages === before + 1 && claude.effort === 'low', `${claude.messages - before} ${claude.effort}`);
  }
  state.rateLimit.clear();
  state.retryAfter = '120';
  // every seat still cooling from an earlier request: none is asked, and Claude gets the same effort
  for (const alias of SEATS) accounts.noteCodexDecline(alias, 120_000);
  for (const [label, send] of cases) {
    state.seen.length = 0;
    claude.effort = null;
    const before = claude.messages;
    await send();
    check(`${label}: with every seat cooling, no seat is asked and Claude is asked at low`,
      state.seen.length === 0 && claude.messages === before + 1 && claude.effort === 'low',
      `${state.seen.map((s) => s.alias).join(',')} ${claude.messages - before} ${claude.effort}`);
  }
  accounts._resetCodexPoolForTest();
}

header('with no seat asked, the effort is read on the list of the cooling seat the request was for');
{
  // hotel lists the suffixed name as a slug of its own, india lists the base: two readings of one name
  const pair = ['hotel', 'india'];
  for (const alias of pair) await writeFile(join(codexDir, `${alias}.json`), JSON.stringify(seat(alias)));
  accounts.resetCodexPresenceCache();
  for (const alias of pair) {
    process.env.DARIO_CODEX_ACCOUNT = alias;
    await ask({ model: CATALOG_SLUG[alias] });
  }
  delete process.env.DARIO_CODEX_ACCOUNT;
  for (const [soonest, later, expected] of [['india', 'hotel', 'low'], ['hotel', 'india', 'not low']]) {
    accounts._resetCodexPoolForTest();
    accounts.noteCodexDecline(soonest, 60_000);
    accounts.noteCodexDecline(later, 120_000);
    state.seen.length = 0;
    claude.effort = null;
    const before = claude.messages;
    await ask({ model: `${COOL}:low` });
    check(`${soonest} recovers first: no seat is asked and Claude is asked once`, state.seen.length === 0 && claude.messages === before + 1,
      `${state.seen.map((s) => s.alias).join(',')} ${claude.messages - before}`);
    check(`${soonest} recovers first: Claude's effort is ${expected}, as ${soonest} reads the name`,
      expected === 'low' ? claude.effort === 'low' : claude.effort !== 'low', claude.effort);
  }
  for (const alias of pair) await unlink(join(codexDir, `${alias}.json`));
  accounts.resetCodexPresenceCache();
  accounts._resetCodexPoolForTest();
}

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
  check('naming the missing account', followUp.body.includes('previous_response_not_found') && followUp.body.includes(issuer), followUp.body.slice(0, 200));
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

header('a follow-up whose issuer alias now holds a different login is refused');
{
  const replacements = [
    ['a new login on this instance', { grantedAt: Date.now() }],
    ['a login synced from another instance', { idToken: idTokenFor('acct-elsewhere'), grantedAt: Date.now() - 1_000 }],
  ];
  for (const [label, login] of replacements) {
    state.seen.length = 0;
    const opened = await ask({ text: `a thread before ${label}` });
    const issuer = servedBy();
    await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify({ ...seat(issuer), ...login }));
    state.seen.length = 0;
    const claudeBefore = claude.messages;
    const followUp = await ask({ text: 'same alias, same account?', previous: opened.id });
    check(`${label}: refused with previous_response_not_found`, followUp.status === 400 && followUp.body.includes('different ChatGPT login'),
      `${followUp.status} ${followUp.body.slice(0, 160)}`);
    check(`${label}: nothing upstream was asked`, state.seen.length === 0 && claude.messages === claudeBefore);
    await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify(seat(issuer)));
  }
  state.seen.length = 0;
  const opened = await ask({ text: 'a thread across a token refresh' });
  const issuer = servedBy();
  await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify({ ...seat(issuer), refreshToken: 'codex-rt-rotated' }));
  state.seen.length = 0;
  const followUp = await ask({ text: 'after the refresh', previous: opened.id });
  check('a refreshed token on the same login still reaches the issuer', followUp.status === 200 && servedBy() === issuer, `${followUp.status} ${servedBy()}`);
  await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify(seat(issuer)));
  accounts._resetCodexPoolForTest();
}

header('an unknown follow-up goes to the exact pinned seat or is refused');
{
  process.env.DARIO_CODEX_ACCOUNT = 'ghost';
  state.seen.length = 0;
  const claudeBefore = claude.messages;
  const removedPin = await ask({ text: 'pinned to a removed seat', previous: 'resp_unknown_2' });
  check('a pin naming a removed seat is refused', removedPin.status === 400 && removedPin.body.includes('previous_response_not_found') && removedPin.body.includes('ghost'),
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
  delete process.env.DARIO_CODEX_ACCOUNT;
  await unlink(join(codexDir, 'delta.json'));
  accounts.resetCodexPresenceCache();
  accounts._resetCodexPoolForTest();
}

header('an unknown follow-up follows the provider the request names');
{
  state.seen.length = 0;
  const claudeBefore = claude.messages;
  const codexNamed = await ask({ text: 'codex prefix, unlisted slug', previous: 'resp_unknown_4', model: 'codex:gpt-unlisted' });
  check('a codex: prefix with no exact destination is refused', codexNamed.status === 400 && codexNamed.body.includes('previous_response_not_found'),
    `${codexNamed.status} ${codexNamed.body.slice(0, 200)}`);
  check('no seat received it', state.seen.length === 0, state.seen.map((s) => s.alias).join(','));
  const openaiNamed = await ask({ text: 'openai prefix, slug a seat lists', previous: 'resp_unknown_5', model: `openai:${SLUG}` });
  check('an openai: prefix is answered on the OpenAI route, not as a Codex follow-up',
    !openaiNamed.body.includes('previous_response_not_found') && openaiNamed.body.includes('openai backend'),
    `${openaiNamed.status} ${openaiNamed.body.slice(0, 200)}`);
  check('and no ChatGPT seat or Claude was asked', state.seen.length === 0 && claude.messages === claudeBefore,
    `${state.seen.map((s) => s.alias).join(',')} ${claude.messages - claudeBefore}`);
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
  check('a claude: prefix is answered on the Claude route', claudeNamed.body.includes('Claude pool') && !claudeNamed.body.includes('was issued by'),
    `${claudeNamed.status} ${claudeNamed.body.slice(0, 200)}`);
  const openaiNamed = await ask({ text: 'now on the API key', previous: opened.id, model: `openai:${SLUG}` });
  check('an openai: prefix is answered on the OpenAI route', openaiNamed.body.includes('openai backend') && !openaiNamed.body.includes('was issued by'),
    `${openaiNamed.status} ${openaiNamed.body.slice(0, 200)}`);
  check('no ChatGPT seat was asked', state.seen.length === 0, state.seen.map((s) => s.alias).join(','));
  const codexNamed = await ask({ text: 'back on codex', previous: opened.id, model: `codex:${SLUG}` });
  check('a codex: prefix still goes to the issuer', codexNamed.status === 200 && servedBy() === issuer, `${codexNamed.status} ${servedBy()} ${issuer}`);
  accounts._resetCodexPoolForTest();
}

header('a follow-up whose issuer has no verifiable login is refused, even when the replacement looks the same');
{
  for (const alias of SEATS) await writeFile(join(codexDir, `${alias}.json`), JSON.stringify(legacySeat(alias)));
  accounts._resetCodexPoolForTest();
  state.seen.length = 0;
  const opened = await ask({ text: 'a thread on a seat stored before login records' });
  const issuer = servedBy();
  check('the opening turn is served', opened.status === 200 && opened.id !== null, `${opened.status} ${opened.id}`);
  await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify({ ...legacySeat(issuer), accessToken: 'codex-at-swapped', refreshToken: 'codex-rt-swapped' }));
  state.seen.length = 0;
  const claudeBefore = claude.messages;
  const followUp = await ask({ text: 'another record without a login', previous: opened.id });
  check('refused with previous_response_not_found', followUp.status === 400 && followUp.body.includes('previous_response_not_found') && followUp.body.includes('no ChatGPT login dario can verify'),
    `${followUp.status} ${followUp.body.slice(0, 200)}`);
  check('the replacement record was never asked', state.seen.length === 0 && claude.messages === claudeBefore, state.seen.map((s) => s.alias).join(','));
  for (const alias of SEATS) await writeFile(join(codexDir, `${alias}.json`), JSON.stringify(seat(alias)));
  accounts._resetCodexPoolForTest();
}

header('an unknown follow-up reads an effort suffix against the pinned seat, not every seat');
{
  await writeFile(join(codexDir, 'echo.json'), JSON.stringify(seat('echo')));
  await writeFile(join(codexDir, 'foxtrot.json'), JSON.stringify(seat('foxtrot')));
  accounts.resetCodexPresenceCache();
  process.env.DARIO_CODEX_ACCOUNT = 'foxtrot';
  state.seen.length = 0;
  const warm = await ask({ text: 'foxtrot lists the suffixed name literally', model: `${SUFFIXED}:high` });
  check('foxtrot serves its literal slug', warm.status === 200 && servedBy() === 'foxtrot' && state.seen.at(-1)?.model === `${SUFFIXED}:high`,
    `${warm.status} ${servedBy()} ${state.seen.at(-1)?.model}`);
  process.env.DARIO_CODEX_ACCOUNT = 'echo';
  state.seen.length = 0;
  const followUp = await ask({ text: 'pinned to echo', previous: 'resp_unknown_suffix', model: `${SUFFIXED}:high` });
  check('echo gets the follow-up', followUp.status === 200 && servedBy() === 'echo', `${followUp.status} ${servedBy()} ${followUp.body.slice(0, 160)}`);
  check('with the slug echo lists, the suffix read off', state.seen.at(-1)?.model === SUFFIXED, String(state.seen.at(-1)?.model));
  delete process.env.DARIO_CODEX_ACCOUNT;
  await unlink(join(codexDir, 'echo.json'));
  await unlink(join(codexDir, 'foxtrot.json'));
  accounts.resetCodexPresenceCache();
  accounts._resetCodexPoolForTest();
}

header('native model selection and retries resolve effort against the destination');
{
  const peers = ['echo', 'foxtrot'];
  for (const alias of peers) await writeFile(join(codexDir, `${alias}.json`), JSON.stringify(seat(alias)));
  accounts.resetCodexPresenceCache();
  process.env.DARIO_CODEX_ACCOUNT = 'echo';
  await ask({ model: SUFFIXED });
  delete process.env.DARIO_CODEX_ACCOUNT;

  for (const model of [SUFFIXED, 'gpt-native-alias']) {
    state.seen.length = 0;
    const r = await ask({ model, effort: 'high' });
    check(`${model}: serves the requested base on echo with separate effort`,
      r.status === 200 && state.seen.length === 1 && servedBy() === 'echo' &&
      state.seen[0].model === SUFFIXED && state.seen[0].effort === 'high', JSON.stringify(state.seen));
  }

  state.rateLimit.add('foxtrot');
  state.seen.length = 0;
  const r = await ask({ model: `${SUFFIXED}:high`, effort: 'low' });
  check('the literal name is sent first, and the base uses the separate effort on retry',
    r.status === 200 && JSON.stringify(state.seen.map(({ alias, model, effort }) => [alias, model, effort])) ===
      JSON.stringify([['foxtrot', `${SUFFIXED}:high`, 'low'], ['echo', SUFFIXED, 'low']]), JSON.stringify(state.seen));

  accounts._resetCodexPoolForTest();
  state.seen.length = 0;
  const r2 = await ask({ model: `${SUFFIXED}:high` });
  check('the literal-name retry fills in effort from the suffix when the client omitted it',
    r2.status === 200 && state.seen.length === 2 && servedBy() === 'echo' &&
    state.seen[0].effort === null && state.seen[1].effort === 'high', JSON.stringify(state.seen));
  accounts._resetCodexPoolForTest();
  state.seen.length = 0;
  const chat = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: `${SUFFIXED}:high`, reasoning_effort: 'low', messages: [{ role: 'user', content: 'translated retry' }] }),
  });
  await chat.text();
  check('chat completions retry with the destination-local base model and keep explicit effort',
    chat.status === 200 && state.seen.length === 2 && state.seen[0].model === `${SUFFIXED}:high` &&
    servedBy() === 'echo' && state.seen[1].model === SUFFIXED && state.seen.every((call) => call.effort === 'low'), JSON.stringify(state.seen));
  check('no seat is left held or in flight', [...SEATS, ...peers].every((alias) => accounts.codexInFlightFor(alias) === 0));
  state.rateLimit.clear();
  for (const alias of peers) await unlink(join(codexDir, `${alias}.json`));
  accounts.resetCodexPresenceCache();
  accounts._resetCodexPoolForTest();
}

header('an unknown follow-up whose suffix only a peer can read stays on the subscription, sent as written');
{
  await writeFile(join(codexDir, 'delta.json'), JSON.stringify(seat('delta')));
  await writeFile(join(codexDir, 'echo.json'), JSON.stringify(seat('echo')));
  await writeFile(join(codexDir, 'golf.json'), JSON.stringify(seat('golf')));
  accounts.resetCodexPresenceCache();
  process.env.DARIO_CODEX_ACCOUNT = 'echo';
  state.seen.length = 0;
  const warm = await ask({ text: 'echo lists the base name', model: SUFFIXED });
  check('echo serves the base name it lists', warm.status === 200 && servedBy() === 'echo', `${warm.status} ${servedBy()}`);

  // delta lists neither spelling; echo, a peer, lists only the base
  process.env.DARIO_CODEX_ACCOUNT = 'delta';
  state.seen.length = 0;
  let backendBefore = state.apiKeyBackendHits;
  let claudeBefore = claude.messages;
  const neither = await ask({ text: 'pinned to a seat that lists neither spelling', previous: 'resp_unknown_peer_base', model: `${SUFFIXED}:high` });
  check('the pinned seat gets it', neither.status === 200 && servedBy() === 'delta', `${neither.status} ${servedBy()} ${neither.body.slice(0, 160)}`);
  check('the API-key backend and Claude were not asked', state.apiKeyBackendHits === backendBefore && claude.messages === claudeBefore,
    `${state.apiKeyBackendHits - backendBefore} ${claude.messages - claudeBefore}`);
  check('as written: the pinned seat lists no base to read the suffix off', state.seen.at(-1)?.model === `${SUFFIXED}:high`, String(state.seen.at(-1)?.model));

  // golf has no catalog at all (its model discovery fails)
  process.env.DARIO_CODEX_ACCOUNT = 'golf';
  state.seen.length = 0;
  backendBefore = state.apiKeyBackendHits;
  claudeBefore = claude.messages;
  const blind = await ask({ text: 'pinned to a seat with no catalog', previous: 'resp_unknown_no_catalog', model: `${SUFFIXED}:high` });
  check('a pinned seat with no catalog gets it', blind.status === 200 && servedBy() === 'golf', `${blind.status} ${servedBy()} ${blind.body.slice(0, 160)}`);
  check('again without the API-key backend or Claude', state.apiKeyBackendHits === backendBefore && claude.messages === claudeBefore,
    `${state.apiKeyBackendHits - backendBefore} ${claude.messages - claudeBefore}`);
  check('as written: a peer\'s list does not rewrite what this seat is sent', state.seen.at(-1)?.model === `${SUFFIXED}:high`, String(state.seen.at(-1)?.model));

  // the client names the base and asks for the effort in its own field: no suffix is the client's
  for (const pinned of ['golf', 'delta']) {
    process.env.DARIO_CODEX_ACCOUNT = pinned;
    state.seen.length = 0;
    const apart = await ask({ text: `effort in its own field, pinned to ${pinned}`, previous: `resp_unknown_effort_${pinned}`, model: SUFFIXED, effort: 'high' });
    check(`${pinned}: the pinned seat gets it`, apart.status === 200 && servedBy() === pinned, `${apart.status} ${servedBy()} ${apart.body.slice(0, 160)}`);
    check(`${pinned}: under the model the client named, with no suffix`, state.seen.at(-1)?.model === SUFFIXED, String(state.seen.at(-1)?.model));
    check(`${pinned}: and the effort still in the client's own field`, state.seen.at(-1)?.effort === 'high', String(state.seen.at(-1)?.effort));
  }
  delete process.env.DARIO_CODEX_ACCOUNT;
  for (const alias of ['delta', 'echo', 'golf']) await unlink(join(codexDir, `${alias}.json`));
  accounts.resetCodexPresenceCache();
  accounts._resetCodexPoolForTest();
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
  const openaiNamed = await ask({ text: 'now naming the API key', previous: opened.id, model: `openai:${SLUG}`, port: OPENAI_DEFAULT_PORT });
  check('a request that names openai: is still not answered as a follow-up to the issuer', openaiNamed.status !== 200 && !openaiNamed.body.includes('was issued by'),
    `${openaiNamed.status} ${openaiNamed.body.slice(0, 160)}`);
  check('and no ChatGPT seat was asked', state.seen.length === 0, state.seen.map((s) => s.alias).join(','));
  accounts._resetCodexPoolForTest();
}

header('a replay refused at the key\'s allowlist leaves no seat held');
{
  state.seen.length = 0;
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/responses`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      // what dario's own continuation leg carries: its depth and the client key's allowlist
      'x-dario-continuation': '1',
      'x-dario-key-models': Buffer.from(JSON.stringify(['claude-*'])).toString('base64url'),
    },
    body: JSON.stringify({ model: SLUG, stream: true, input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'a replay the key does not allow' }] }] }),
  });
  const body = await r.text().catch(() => '');
  check('refused with 429 and no seat asked', r.status === 429 && state.seen.length === 0, `${r.status} ${state.seen.length} ${body.slice(0, 160)}`);
  check('no seat counts as busy straight after the refusal', SEATS.every((a) => accounts.codexInFlightFor(a) === 0),
    SEATS.map((a) => `${a}=${accounts.codexInFlightFor(a)}`).join(' '));
  accounts._resetCodexPoolForTest();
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
    check(`${label}: refused with previous_response_not_found`, followUp.status === 400 && followUp.body.includes('different ChatGPT login'),
      `${followUp.status} ${followUp.body.slice(0, 200)}`);
    check(`${label}: the replacement login was never asked`, !state.seen.some((s) => s.alias === 'swapped') && claude.messages === claudeBefore,
      state.seen.map((s) => s.alias).join(','));
    state.unauthorized.clear();
    state.duringRefresh = null;
    await writeFile(join(codexDir, `${issuer}.json`), JSON.stringify(seat(issuer)));
    accounts._resetCodexPoolForTest();
  }
}

header('a response served after a refresh changed the login is owned by the login that served it');
{
  process.env.DARIO_CODEX_ACCOUNT = 'bravo';
  state.unauthorized.add('bravo');
  state.duringRefresh = () => writeFile(join(codexDir, 'bravo.json'), JSON.stringify({
    alias: 'bravo', accessToken: 'codex-at-swapped', refreshToken: 'codex-rt-swapped', expiresAt: SIX_HOURS, idToken: idTokenFor('acct-swapped'), grantedAt: Date.now(),
  }));
  state.seen.length = 0;
  const opened = await ask({ text: 'a thread whose token is rejected' });
  delete process.env.DARIO_CODEX_ACCOUNT;
  state.unauthorized.clear();
  check('the opening turn is served by the replacement login', opened.status === 200 && servedBy() === 'swapped', `${opened.status} ${servedBy()}`);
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
  for (const alias of SEATS) if (alias === issuer) busy(alias, 3);
  state.seen.length = 0;
  const followUp = await ask({ text: 'next', previous: opened.id });
  check('the follow-up reaches the issuer', followUp.status === 200 && servedBy() === issuer, `${followUp.status} ${servedBy()} vs ${issuer}`);
  idle(issuer, 3);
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

header('no seat is left held or in flight, and nothing left the machine');
{
  await sleep(50);
  check('seats idle', SEATS.every((a) => accounts.codexInFlightFor(a) === 0), SEATS.map((a) => `${a}=${accounts.codexInFlightFor(a)}`).join(' '));
  check('no outbound request', outbound.length === 0, outbound.join(', '));
}

codexStub.close();
await rm(tmpHome, { recursive: true, force: true });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
