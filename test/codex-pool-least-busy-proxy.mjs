#!/usr/bin/env node
// Placement by load, through the proxy. A local stub plays the ChatGPT
// backend for three seats: alpha and bravo list the same models, charlie
// lists one more. Nothing leaves the machine.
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
const MODEL = 'gpt-target';
const SEATS = ['alpha', 'bravo', 'charlie'];
const CATALOGS = {
  alpha: [MODEL],
  bravo: [MODEL],
  charlie: [MODEL, 'gpt-charlie-only'],
};

const state = { seen: [], catalogReads: [], refreshes: 0, responses: 0, delayMs: 0, claudePlan: [] };
const bearerAlias = (req) => /codex-at-([a-z]+)/i.exec(req.headers['authorization'] || '')?.[1] ?? null;

const codexStub = createServer(async (req, res) => {
  const alias = bearerAlias(req);
  if (req.url.startsWith('/oauth/token')) {
    state.refreshes++;
    if (state.beforeRefresh) {
      const succeeded = await state.beforeRefresh();
      if (succeeded) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'codex-at-bravo', refresh_token: 'codex-rt-bravo', expires_in: 21600 }));
        return;
      }
    }
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'refresh token revoked' }));
    return;
  }
  if (req.url.startsWith('/models')) {
    state.catalogReads.push(alias);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ models: (CATALOGS[alias] ?? []).map((slug) => ({ slug, visibility: 'list' })) }));
    return;
  }
  if (req.url.startsWith('/responses')) {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const body = JSON.parse(raw || '{}');
      state.seen.push({ alias, previous: body.previous_response_id ?? null });
      // A stored response belongs to the account that issued it: no other seat can continue it.
      if (body.previous_response_id && !String(body.previous_response_id).startsWith(`resp_${alias}_`)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Previous response ${body.previous_response_id} not found.`, type: 'invalid_request_error' } }));
        return;
      }
      if (state.declineAliases?.includes(alias)) {
        await state.beforeDecline?.();
        res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '20' });
        res.end(JSON.stringify({ error: { message: 'Rate limit', type: 'rate_limit_error' } }));
        return;
      }
      if (state.holdAlpha && alias === 'alpha' && Array.isArray(body.input) && body.input.some((m) => JSON.stringify(m).includes(state.holdText))) await state.holdAlpha;
      if (state.delayMs) await sleep(state.delayMs);
      const id = `resp_${alias}_${++state.responses}`;
      state.lastId = id;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: {"type":"response.created","response":{"id":"${id}"}}\n\n`);
      res.write('data: {"type":"response.output_text.delta","delta":"ok"}\n\n');
      res.write(`data: {"type":"response.completed","response":{"id":"${id}","usage":{"input_tokens":1,"output_tokens":1}}}\n\n`);
      res.end();
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-least-busy-proxy-'));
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
const seatsDir = join(tmpHome, '.dario', 'codex-accounts');
await mkdir(seatsDir, { recursive: true });
const idTokenFor = (accountId) => `x.${Buffer.from(JSON.stringify({ sub: `user-${accountId}`, 'https://api.openai.com/auth': { chatgpt_account_id: accountId } })).toString('base64url')}.y`;
const GRANTED_AT = Date.now() - 86_400_000;
const seat = (alias, expiresAt = SIX_HOURS) => ({
  alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt,
  // One sign-in time for every write of a seat: a later one would make it another login.
  idToken: idTokenFor(`acct-${alias}`), grantedAt: GRANTED_AT,
});
const writeSeat = (alias, expiresAt) => writeFile(join(seatsDir, `${alias}.json`), JSON.stringify(seat(alias, expiresAt)));
for (const alias of SEATS) await writeSeat(alias);

const outbound = refuseOutboundFetch();
const { startProxy } = await import('../dist/proxy.js');
const accounts = await import('../dist/codex-accounts.js');
const backend = await import('../dist/codex-backend.js');
const usage = await import('../dist/codex-usage.js');

// A Claude answer that streams part of its text and then drops the connection.
const sse = (type, obj) => `event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`;
const PARTIAL = 'The three-way handshake exists because both sides must prove they can send and receive before either trusts a byte. Client sends SYN with its sequence num';
const dyingClaudeStream = () => new ReadableStream({
  async start(c) {
    const enc = new TextEncoder();
    const put = (s) => c.enqueue(enc.encode(s));
    put(sse('message_start', { message: { id: 'msg_claude', type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, usage: { input_tokens: 12, output_tokens: 1 } } }));
    put(sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }));
    for (const t of PARTIAL.match(/.{1,8}/gs)) { put(sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: t } })); await sleep(2); }
    await sleep(20);   // error() discards what is still queued: let the reader drain first
    c.error(new Error('read ECONNRESET'));
  },
});

const anthropicFetch = async (url) => {
  // dario's own heartbeat, every 5 s: it must not use up an entry of the plan.
  if (String(url).includes('/client/presence')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  // What the ChatGPT seats hold while a Claude request is upstream.
  state.loadsAtClaude = loads();
  // One plan entry per Claude request (the stream-resume section): `die`
  // streams part of an answer and drops it, `refuse` answers 502, `spent`
  // answers the 429 of a pool with nothing left.
  const mode = state.claudePlan.shift();
  if (mode === 'die') return new Response(dyingClaudeStream(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  if (mode === 'refuse') {
    return new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'down' } }), {
      status: 502, headers: { 'content-type': 'application/json' },
    });
  }
  if (state.claudeExhausted || mode === 'spent') {
    return new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Error' } }), {
      status: 429,
      headers: {
        'content-type': 'application/json',
        'anthropic-ratelimit-unified-status': 'rejected',
        'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 300),
      },
    });
  }
  return new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'the test serves no Claude request' } }), {
    status: 500, headers: { 'content-type': 'application/json' },
  });
};

await startProxy({
  port: PROXY_PORT, host: '127.0.0.1', verbose: false,
  passthrough: false, noLiveCapture: true, fetchImpl: anthropicFetch,
  // Where a request goes when the Claude pool turns it away (the last section).
  poolFallbackModel: MODEL,
});
for (let i = 0; i < 50; i++) {
  try { await fetch(`http://127.0.0.1:${PROXY_PORT}/health`); break; } catch { await sleep(100); }
}

// The strategy order is alpha, bravo, charlie.
const headroom = (alias, usedPercent) => usage.recordCodexUsage(alias, {
  primary: { usedPercent, windowMinutes: 7 * 24 * 60, resetAt: Date.now() + 5 * 864e5 },
  secondary: null, limitReached: null, observedAt: Date.now(), source: 'headers',
});
headroom('alpha', 10);
headroom('bravo', 40);
headroom('charlie', 50);

const busy = (alias, n = 1) => { for (let i = 0; i < n; i++) accounts.codexInFlightStart(alias); };
const idle = (alias, n = 1) => { for (let i = 0; i < n; i++) accounts.codexInFlightEnd(alias); };
const loads = () => SEATS.map((a) => `${a}=${accounts.codexSeatLoad(a)}`).join(' ');
const servedBy = () => state.seen.map((s) => s.alias).join(',');
const noneHeld = async () => {
  for (let i = 0; i < 40 && loads() !== 'alpha=0 bravo=0 charlie=0'; i++) await sleep(25);
  return loads() === 'alpha=0 bravo=0 charlie=0';
};

const askChat = async (model = MODEL, text = `conversation ${Math.random()}`) => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: text }] }),
  });
  await r.text().catch(() => '');
  return r.status;
};
const askResponses = async (extra = {}, text = `thread ${Math.random()}`) => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL, stream: true,
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
      ...extra,
    }),
  });
  await r.text().catch(() => '');
  return r.status;
};

header('a proxy that has read no model list picks by the order, and reads the lists without making the request wait');
{
  busy('alpha');
  const status = await askChat();
  check('the request is served', status === 200, status);
  check('by the first seat in the order, though it is the busy one', servedBy() === 'alpha', servedBy());
  await backend._codexBackgroundListReadsSettled();
  const readsOf = (a) => state.catalogReads.filter((r) => r === a).length;
  check('the other seats\' lists were read in the background, once each', readsOf('bravo') === 1 && readsOf('charlie') === 1, state.catalogReads.join(','));
  check('the routed seat\'s list was read once, by the request itself', readsOf('alpha') === 1, state.catalogReads.join(','));
  idle('alpha');
}

header('once the lists are read, a new conversation goes to the less busy seat that lists the same models');
{
  state.seen.length = 0;
  busy('alpha');
  const status = await askChat();
  check('the request is served', status === 200, status);
  check('by bravo, idle and with the same list as alpha', servedBy() === 'bravo', servedBy());
  idle('alpha');
}

header('a seat whose list differs takes no request by load, however idle');
{
  state.seen.length = 0;
  busy('alpha');
  busy('bravo');
  const status = await askChat();
  check('the request is served', status === 200, status);
  check('by alpha: charlie is idle but lists another model, and bravo is no less busy', servedBy() === 'alpha', servedBy());
  idle('alpha');
  idle('bravo');
}

header('a burst of new conversations is shared between the interchangeable seats');
{
  check('no seat is held before the burst', await noneHeld(), loads());
  state.seen.length = 0;
  state.delayMs = 300;
  const statuses = await Promise.all([askChat(), askChat(), askChat(), askChat()]);
  state.delayMs = 0;
  const count = (a) => state.seen.filter((s) => s.alias === a).length;
  check('all four are served', statuses.every((s) => s === 200), statuses.join(','));
  check('two each on alpha and bravo', count('alpha') === 2 && count('bravo') === 2, servedBy());
  check('none on charlie', count('charlie') === 0, servedBy());
  check('no seat is held or in flight afterwards', await noneHeld(), loads());
}

header('a conversation stays on the seat load gave it');
{
  state.seen.length = 0;
  const text = `conversation ${Math.random()}`;
  busy('alpha');
  await askChat(MODEL, text);
  idle('alpha');
  busy('bravo', 2);
  await askChat(MODEL, text);
  idle('bravo', 2);
  check('both turns are served by bravo, though it was the busiest for the second', servedBy() === 'bravo,bravo', servedBy());
}

header('requests of one new conversation sent at once are all served by one seat');
{
  state.seen.length = 0;
  const text = `conversation ${Math.random()}`;
  busy('alpha');
  state.delayMs = 300;
  const statuses = await Promise.all([askChat(MODEL, text), askChat(MODEL, text), askChat(MODEL, text)]);
  state.delayMs = 0;
  idle('alpha');
  check('all three are served', statuses.every((s) => s === 200), statuses.join(','));
  check('by one seat, whichever it is', state.seen.length === 3 && new Set(state.seen.map((s) => s.alias)).size === 1, servedBy());
  check('no seat is held or in flight afterwards', await noneHeld(), loads());
}

header('a bound stateless conversation overflows only while its seat is at the local threshold');
{
  const text = `overlap ${Math.random()}`;
  const stateless = { store: false };
  await askResponses(stateless, text);
  const inflight = [];
  const waitForwards = async (count) => {
    for (let i = 0; i < 250 && state.seen.length < count; i++) await sleep(20);
    if (state.seen.length !== count) throw new Error(`expected ${count} forwards, saw ${servedBy()}`);
  };
  let releaseAlpha;
  try {
    state.seen.length = 0;
    state.holdText = text;
    state.holdAlpha = new Promise((resolve) => { releaseAlpha = resolve; });
    for (let count = 1; count <= 4; count++) {
      inflight.push(askResponses(stateless, text));
      await waitForwards(count);
    }
    check('the first four overlapping forwards all use alpha', servedBy() === 'alpha,alpha,alpha,alpha', servedBy());
    inflight.push(askResponses(stateless, text));
    await waitForwards(5);
    check('the fifth overlapping forward uses bravo at the default threshold', state.seen[4].alias === 'bravo', servedBy());
  } finally {
    releaseAlpha();
    await Promise.all(inflight);
    state.holdAlpha = null;
  }
  state.seen.length = 0;
  check('the next turn returns to alpha after the forwards finish', await askResponses(stateless, text) === 200 && servedBy() === 'alpha', servedBy());
  check('all forwarding counts and claims are cleared', await noneHeld(), loads());
}

header('bound overflow counts pending holds and honors the seat eligibility rules');
{
  const text = `threshold ${Math.random()}`;
  await askChat(MODEL, text);
  const [alpha, bravo] = await accounts.loadAllCodexAccounts().then((seats) =>
    ['alpha', 'bravo'].map((alias) => seats.find((seat) => seat.alias === alias)));
  const holds = await Promise.all(Array.from({ length: 4 }, () => accounts.claimCodexSeat(alpha)));
  const bravoHolds = await Promise.all(Array.from({ length: 2 }, () => accounts.claimCodexSeat(bravo)));
  const expect = async (name, alias, ask = () => askChat(MODEL, text)) => {
    state.seen.length = 0;
    check(name, await ask() === 200 && servedBy() === alias, servedBy());
  };
  try {
    await expect('four pending assignments trigger overflow to a peer that stays less busy', 'bravo');
    for (const [extraLoad, label] of [
      [1, 'the bound seat keeps a turn that would make the peer just as busy'],
      [2, 'a peer tied with the bound seat before the claim takes no turn'],
      [3, 'a busier peer takes no turn'],
    ]) {
      busy('bravo', extraLoad);
      try {
        await expect(label, 'alpha');
      } finally {
        idle('bravo', extraLoad);
      }
    }
    accounts.noteCodexDecline('bravo', 60_000);
    await expect('a cooling peer and an idle unequal catalog do not take the turn', 'alpha');
    accounts.clearCodexDecline('bravo');
    headroom('bravo', 100);
    await expect('a peer under the headroom floor does not take the turn', 'alpha');
    headroom('bravo', 40);
    process.env.DARIO_CODEX_ACCOUNT = 'alpha';
    await expect('an explicitly pinned seat keeps the turn', 'alpha');
    delete process.env.DARIO_CODEX_ACCOUNT;
    for (const strategy of ['fill-first', 'expiring-first']) {
      accounts.setCodexRouting({ strategy, floor: 0.05 });
      await expect(`${strategy} keeps the bound seat`, 'alpha');
    }
    accounts.setCodexRouting({ strategy: 'headroom', floor: 0.05 });
    const storedText = `stored threshold ${Math.random()}`;
    await expect('a stored thread keeps the routed seat at the threshold', 'alpha', () => askResponses({}, storedText));
    const stored = state.lastId;
    await expect('a stored follow-up stays on its own seat at the threshold', 'alpha',
      () => askResponses({ store: false, previous_response_id: stored }, storedText));
  } finally {
    for (const hold of [...holds, ...bravoHolds]) hold.release();
    delete process.env.DARIO_CODEX_ACCOUNT;
    accounts.clearCodexDecline('bravo');
    headroom('bravo', 40);
  }
  check('no claims leaked after the eligibility checks', await noneHeld(), loads());
}

header('native Responses with account-bound reasoning keep the bound seat');
{
  const text = 'encrypted reasoning keeps its binding';
  const stateless = { store: false };
  await askResponses(stateless, text);
  busy('alpha', 4);
  try {
    state.seen.length = 0;
    const status = await askResponses({
      ...stateless,
      input: [
        { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
        { type: 'reasoning', summary: [], encrypted_content: 'opaque-test-fixture' },
      ],
    });
    check('replaying encrypted reasoning stays on alpha at the threshold', status === 200 && servedBy() === 'alpha', servedBy());
    state.seen.length = 0;
    check('requesting encrypted reasoning stays on alpha at the threshold',
      await askResponses({ ...stateless, include: ['reasoning.encrypted_content'] }, text) === 200 && servedBy() === 'alpha', servedBy());
    state.seen.length = 0;
    check('the same stateless conversation can still borrow when it sends only inline text',
      await askResponses(stateless, text) === 200 && servedBy() === 'bravo', servedBy());
  } finally {
    idle('alpha', 4);
  }
  check('no claims leaked after reasoning checks', await noneHeld(), loads());
}

header('a temporary seat needs a fresh catalog at selection and before forwarding');
{
  const clock = Date.now;
  const text = 'catalog freshness at the threshold';
  await askChat(MODEL, text);
  await backend._codexBackgroundListReadsSettled();
  const [alpha, bravo] = await Promise.all(['alpha', 'bravo'].map(accounts.loadCodexAccount));
  busy('alpha', 4);
  try {
    for (const catalog of ['unread', 'stale']) {
      if (catalog === 'unread') backend.clearCodexModelCache();
      else Date.now = () => clock() + 10 * 60_000 + 1_000;
      await backend.getCodexModelSlugs(alpha);
      state.seen.length = 0;
      check(`a peer whose catalog is ${catalog} takes no turn`,
        await askChat(MODEL, text) === 200 && servedBy() === 'alpha', servedBy());
      await backend._codexBackgroundListReadsSettled();
      await backend.getCodexModelSlugs(bravo);
      state.seen.length = 0;
      check(`a peer can borrow after its ${catalog} catalog is read`,
        await askChat(MODEL, text) === 200 && servedBy() === 'bravo', servedBy());
    }
    await writeSeat('bravo', Date.now() - 60_000);
    const refreshesBefore = state.refreshes;
    state.beforeRefresh = () => {
      Date.now = () => clock() + 21 * 60_000;
      return true;
    };
    state.seen.length = 0;
    check('a peer whose catalog expires while its login refreshes takes no turn',
      await askChat(MODEL, text) === 200 && servedBy() === 'alpha', servedBy());
    check('the stand-in was loaded before it lost catalog freshness', state.refreshes === refreshesBefore + 1);
  } finally {
    state.beforeRefresh = null;
    await backend._codexBackgroundListReadsSettled();
    Date.now = clock;
    backend.clearCodexModelCache();
    for (const alias of SEATS) await backend.getCodexModelSlugs(await accounts.loadCodexAccount(alias));
    idle('alpha', 4);
  }
  check('no claims leaked during catalog checks', await noneHeld(), loads());
}

header("a replacement stand-in never uses the previous login's cached catalog");
{
  const path = join(seatsDir, 'bravo.json');
  const text = 'stand-in sign-in changed';
  await askChat(MODEL, text);
  const legacy = { ...seat('bravo'), grantedAt: undefined };
  await writeFile(path, JSON.stringify(legacy));
  await backend.getCodexModelSlugs(legacy);
  await writeFile(path, JSON.stringify({ ...legacy, expiresAt: Date.now() - 60_000 }));
  const refreshesBefore = state.refreshes;
  state.beforeRefresh = async () => {
    await writeFile(path, JSON.stringify({
      ...legacy, accessToken: 'codex-at-bravo-replacement', refreshToken: 'replacement', expiresAt: Date.now() + 12 * 3_600_000,
    }));
    return true;
  };
  busy('alpha', 4);
  state.seen.length = 0;
  try {
    check('the replacement does not take the borrowed turn', await askChat(MODEL, text) === 200 && servedBy() === 'alpha', servedBy());
    check('the replacement happened during the stand-in refresh', state.refreshes === refreshesBefore + 1);
  } finally {
    state.beforeRefresh = null;
    idle('alpha', 4);
    await writeSeat('bravo');
    await backend.getCodexModelSlugs(await accounts.loadCodexAccount('bravo'));
  }
  check('no claims leaked after checking the replacement', await noneHeld(), loads());
}

header('a qualified stand-in serves the turn when the bound seat cools while it loads');
{
  const routes = [
    ['chat/completions', (text) => ({ model: MODEL, messages: [{ role: 'user', content: text }] }), true],
    ['responses', (text) => ({ model: MODEL, input: text, stream: true, store: false }), false],
  ];
  for (const [path, body, refreshed] of routes) {
    const ask = (text) => fetch(`http://127.0.0.1:${PROXY_PORT}/v1/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body(text)),
    });
    const text = `cooling bound seat ${path}`;
    accounts._resetCodexRefreshFailuresForTest();
    await (await ask(text)).text();
    await writeSeat('bravo', Date.now() - 60_000);
    const refreshesBefore = state.refreshes;
    state.beforeRefresh = () => {
      accounts.noteCodexDecline('alpha', 43_000);
      return refreshed;
    };
    state.seen.length = 0;
    busy('alpha', 4);
    try {
      const response = await ask(text);
      await response.text();
      check(`${path}: the stand-in attempted refresh exactly once`, state.refreshes === refreshesBefore + 1);
      if (refreshed) {
        check('the qualified stand-in answers while the original cools',
          response.status === 200 && servedBy() === 'bravo', `${response.status} ${servedBy()}`);
      } else {
        check('when the stand-in cannot serve, the cooled seat is given no work and the next seat answers',
          response.status === 200 && servedBy() === 'charlie', `${response.status} ${servedBy()}`);
      }
    } finally {
      idle('alpha', 4);
      state.beforeRefresh = null;
      accounts.clearCodexDecline('alpha');
      await writeSeat('bravo');
    }
    check(`${path}: temporary holds clear`, await noneHeld(), loads());
    state.seen.length = 0;
    await (await ask(text)).text();
    const next = refreshed ? 'alpha' : 'charlie';
    check(`${path}: ${refreshed ? 'a borrowed turn left the binding on alpha' : 'the failover moved the binding to charlie'}`, servedBy() === next, servedBy());
  }
}

header('a borrowed turn changes its binding only after a decline on the bound seat');
{
  for (const [declines, retried, bound] of [
    [['bravo'], 'bravo,alpha', 'alpha'],
    [['bravo', 'alpha'], 'bravo,alpha,charlie', 'charlie'],
  ]) {
    const text = `declines ${declines.join(', ')}`;
    await askChat(MODEL, text);
    busy('alpha', 4);
    state.seen.length = 0;
    try {
      state.declineAliases = declines;
      check('normal failover serves the borrowed turn', await askChat(MODEL, text) === 200 && servedBy() === retried, servedBy());
    } finally {
      idle('alpha', 4);
      state.declineAliases = undefined;
      for (const alias of declines) accounts.clearCodexDecline(alias);
    }
    state.seen.length = 0;
    check(`the next turn follows the ${bound} binding`, await askChat(MODEL, text) === 200 && servedBy() === bound, servedBy());
  }
  {
    const text = 'the bound seat cannot be loaded for the retry';
    await askChat(MODEL, text);
    busy('alpha', 4);
    state.seen.length = 0;
    try {
      state.declineAliases = ['bravo'];
      state.beforeDecline = () => writeSeat('alpha', Date.now() - 60_000);
      check('the failover skips the bound seat', await askChat(MODEL, text) === 200 && servedBy() === 'bravo,charlie', servedBy());
    } finally {
      idle('alpha', 4);
      state.declineAliases = undefined;
      state.beforeDecline = null;
      accounts.clearCodexDecline('bravo');
      accounts._resetCodexRefreshFailuresForTest();
      await writeSeat('alpha');
    }
    state.seen.length = 0;
    check('the bound seat never declined, so the next turn is back on it', await askChat(MODEL, text) === 200 && servedBy() === 'alpha', servedBy());
  }
  check('no claims leaked after failover', await noneHeld(), loads());
}

header('a /v1/responses request that may belong to a stored thread keeps the pick the order gives');
{
  busy('alpha');
  state.seen.length = 0;
  let status = await askResponses();
  check('a request that does not set store: false goes to the first seat in the order', status === 200 && servedBy() === 'alpha', `${status} ${servedBy()}`);
  state.seen.length = 0;
  status = await askResponses({ store: true });
  check('so does one that sets store: true', status === 200 && servedBy() === 'alpha', `${status} ${servedBy()}`);
  state.seen.length = 0;
  const previous = state.lastId;
  status = await askResponses({ store: false, previous_response_id: previous });
  check('a follow-up stays on the issuing seat', status === 200 && servedBy() === 'alpha', `${status} ${servedBy()}`);
  check('and it reached the backend with that id', state.seen[0]?.previous === previous, JSON.stringify(state.seen[0]));
  state.seen.length = 0;
  status = await askResponses({ store: false });
  check('one that sets store: false and names no earlier response is placed by load', status === 200 && servedBy() === 'bravo', `${status} ${servedBy()}`);
  idle('alpha');
}

header('a stored thread that opens like a conversation load moved keeps to the seat the order gives');
{
  const text = `thread ${Math.random()}`;
  busy('alpha');
  state.seen.length = 0;
  await askResponses({ store: false }, text);
  check('a stateless request is placed on the less busy seat', servedBy() === 'bravo', servedBy());
  state.seen.length = 0;
  let status = await askResponses({}, text);
  check('a stored request with the same opening goes to the first seat in the order', status === 200 && servedBy() === 'alpha', `${status} ${servedBy()}`);
  const stored = state.lastId;
  state.seen.length = 0;
  status = await askResponses({ previous_response_id: stored });
  check('its follow-up reaches the seat that issued the response', status === 200 && servedBy() === 'alpha', `${status} ${servedBy()} ${stored}`);
  state.seen.length = 0;
  await askResponses({ store: false }, text);
  check('and the stateless conversation is still on the seat load gave it', servedBy() === 'bravo', servedBy());

  // The stateless conversation's seat cools while another seat leads the order: it moves there,
  // and the stored thread is not moved with it.
  accounts.noteCodexDecline('bravo', 60_000);
  headroom('charlie', 1);
  state.seen.length = 0;
  await askResponses({ store: false }, text);
  check('the stateless conversation moves to the seat that now leads the order', servedBy() === 'charlie', servedBy());
  state.seen.length = 0;
  status = await askResponses({ previous_response_id: stored }, text);
  check('a continuation with the same opening still reaches the seat that issued the response', status === 200 && servedBy() === 'alpha', `${status} ${servedBy()}`);
  accounts.clearCodexDecline('bravo');
  headroom('charlie', 50);
  idle('alpha');
}

header('a request routed to Claude takes no ChatGPT seat and moves no conversation');
{
  const text = `conversation ${Math.random()}`;
  busy('alpha');
  state.seen.length = 0;
  state.loadsAtClaude = null;
  const status = await askChat('claude-sonnet-5', text);
  check('a Claude request is not answered by a ChatGPT seat', status !== 200 && state.seen.length === 0, `${status} ${servedBy()}`);
  check('it held none while it was upstream', state.loadsAtClaude === 'alpha=1 bravo=0 charlie=0', state.loadsAtClaude);
  check('and holds none afterwards', loads() === 'alpha=1 bravo=0 charlie=0', loads());
  await askChat(MODEL, text);
  check('catalog discovery for Claude did not bind the conversation to alpha', servedBy() === 'bravo', servedBy());
  idle('alpha');
  check('no seat is held afterwards', await noneHeld(), loads());
}

header('a load-chosen seat whose credentials cannot be refreshed gives the request back to the seat it was routed on');
{
  await writeSeat('bravo', Date.now() - 60_000);
  state.seen.length = 0;
  const refreshesBefore = state.refreshes;
  busy('alpha');
  const status = await askChat();
  check('bravo was chosen and its refresh failed', state.refreshes > refreshesBefore, state.refreshes - refreshesBefore);
  check('the request is served all the same', status === 200, status);
  check('by alpha, the seat it was routed on', servedBy() === 'alpha', servedBy());
  idle('alpha');
  check('no seat is held afterwards', await noneHeld(), loads());
  await writeSeat('bravo');
}

header('the resume of a stored request whose Claude stream died is picked from the stored binding too');
{
  const text = `thread ${Math.random()}`;
  busy('alpha');
  state.seen.length = 0;
  await askResponses({ store: false }, text);
  check('a stateless request is placed on the less busy seat', servedBy() === 'bravo', servedBy());
  // Claude streams part of the answer and drops it, then refuses the resume
  // on the same model, so the answer is finished by a ChatGPT seat.
  state.claudePlan = ['die', 'refuse'];
  state.seen.length = 0;
  const status = await askResponses({ model: 'claude-sonnet-5' }, text);
  check('a stored request with the same opening is finished by one ChatGPT seat', status === 200 && state.seen.length === 1 && state.claudePlan.length === 0, `${status} ${servedBy()} plan left ${state.claudePlan.length}`);
  check('the first seat in the order, not the seat load gave the stateless conversation', servedBy() === 'alpha', servedBy());
  state.claudePlan = ['die', 'refuse'];
  state.seen.length = 0;
  await askResponses({ model: 'claude-sonnet-5', store: false }, text);
  check('a stateless request resumed the same way stays with its conversation', servedBy() === 'bravo' && state.claudePlan.length === 0, `${servedBy()} plan left ${state.claudePlan.length}`);
  // The mark counts on a resume only. A client's own request that sends it is
  // picked as it would be without it.
  state.seen.length = 0;
  const marked = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dario-stored-thread-leg': '1' },
    body: JSON.stringify({ model: MODEL, stream: true, store: false, input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }] }),
  });
  await marked.text().catch(() => '');
  check('a request that is not a resume gains nothing by sending the mark', marked.status === 200 && servedBy() === 'bravo', `${marked.status} ${servedBy()}`);
  // Load does not swap a marked resume's seat even when its key has no
  // binding (the one its target was picked on can be gone when it arrives).
  const resumeOf = async (headers) => {
    state.seen.length = 0;
    const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/responses`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dario-continuation': '1', ...headers },
      body: JSON.stringify({ model: MODEL, stream: true, store: false, input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `thread ${Math.random()}` }] }] }),
    });
    await r.text().catch(() => '');
    return `${r.status} ${servedBy()}`;
  };
  const unmarked = await resumeOf({});
  check('the resume of a stateless request with a new opening is placed on the less busy seat', unmarked === '200 bravo', unmarked);
  const markedResume = await resumeOf({ 'x-dario-stored-thread-leg': '1' });
  check('a marked resume with a new opening keeps the first seat in the order', markedResume === '200 alpha', markedResume);
  // The resume on the same model can itself be turned away by a spent Claude
  // pool and fall back to a ChatGPT seat. That is the stored request's resume too.
  const other = `thread ${Math.random()}`;
  state.seen.length = 0;
  await askResponses({ store: false }, other);
  check('another stateless conversation is placed on the less busy seat', servedBy() === 'bravo', servedBy());
  state.claudePlan = ['die', 'spent'];
  state.seen.length = 0;
  const viaFallback = await askResponses({ model: 'claude-sonnet-5' }, other);
  check('a stored request whose same-model resume falls back from a spent Claude pool is finished by the first seat in the order',
    viaFallback === 200 && servedBy() === 'alpha' && state.claudePlan.length === 0, `${viaFallback} ${servedBy()} plan left ${state.claudePlan.length}`);
  idle('alpha');
  check('no seat is held afterwards', await noneHeld(), loads());
}

header('a stored request that falls back from an exhausted Claude pool is picked from its own binding');
{
  const text = `thread ${Math.random()}`;
  busy('alpha');
  state.seen.length = 0;
  await askResponses({ store: false }, text);
  check('a stateless request is placed on the less busy seat', servedBy() === 'bravo', servedBy());
  // Claude now turns every request away, so this one reaches the fallback.
  state.claudeExhausted = true;
  state.seen.length = 0;
  const status = await askResponses({ model: 'claude-sonnet-5' }, text);
  check('a stored request with the same opening, turned away by Claude, is served by one ChatGPT seat', status === 200 && state.seen.length === 1, `${status} ${servedBy()}`);
  check('the first seat in the order, not the seat load gave the stateless conversation', servedBy() === 'alpha', servedBy());
  state.claudeExhausted = false;
  idle('alpha');
  check('no seat is held afterwards', await noneHeld(), loads());
}

header('nothing left the machine');
{
  await backend._codexBackgroundListReadsSettled();
  check('every request went to the local stub', outbound.length === 0, outbound.join(', '));
}

codexStub.close();
// The in-process proxy can still be writing here, so a delete that finds the folder not empty is tried again.
await rm(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
