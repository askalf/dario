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
const EVERY_SEAT = 'gpt-target';
const BRAVO_AND_CHARLIE = 'gpt-bc';
const ALPHA_ONLY = 'gpt-alpha-only';
const SEAT_ALIASES = ['alpha', 'bravo', 'charlie'];
const CATALOGS = {
  alpha: [EVERY_SEAT, ALPHA_ONLY],
  bravo: [EVERY_SEAT, BRAVO_AND_CHARLIE],
  charlie: [EVERY_SEAT, BRAVO_AND_CHARLIE],
};

const state = { rateLimit: new Set(), seen: [], catalogReads: [], responses: 0, delayMs: {}, catalogDelayMs: {}, catalogDown: new Set() };
const bearerAlias = (req) => {
  const m = /codex-at-([a-z]+)/i.exec(req.headers['authorization'] || '');
  return m ? m[1] : null;
};

const codexStub = createServer(async (req, res) => {
  const alias = bearerAlias(req);
  if (req.url.startsWith('/models')) {
    state.catalogReads.push(alias);
    if (state.catalogDelayMs[alias]) await sleep(state.catalogDelayMs[alias]);
    if (state.catalogDown.has(alias)) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'catalog unavailable' } }));
      return;
    }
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
      if (state.delayMs[alias]) await sleep(state.delayMs[alias]);
      if (state.rateLimit.has(alias)) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '120' });
        res.end(JSON.stringify({ error: { message: 'rate limited', type: 'rate_limit_error' } }));
        return;
      }
      const id = `resp_${alias}_${++state.responses}`;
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

const SIX_HOURS = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: SIX_HOURS, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'codex-accounts'), { recursive: true });
const idTokenFor = (accountId) => `x.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } })).toString('base64url')}.y`;
const seat = (alias) => ({ alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt: SIX_HOURS, idToken: idTokenFor(`acct-${alias}`), grantedAt: Date.now() - 86_400_000 });
for (const alias of Object.keys(CATALOGS)) {
  await writeFile(join(tmpHome, '.dario', 'codex-accounts', `${alias}.json`), JSON.stringify(seat(alias)));
}

const outbound = refuseOutboundFetch();
const { startProxy } = await import('../dist/proxy.js');
const accounts = await import('../dist/codex-accounts.js');
const backend = await import('../dist/codex-backend.js');
const usage = await import('../dist/codex-usage.js');
const compare = await import('../dist/compare.js');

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

const busy = (alias, n) => { for (let i = 0; i < n; i++) accounts.codexInFlightStart(alias); };
const idle = (alias, n) => { for (let i = 0; i < n; i++) accounts.codexInFlightEnd(alias); };
const headroom = (alias, usedPercent) => usage.recordCodexUsage(alias, {
  primary: { usedPercent, windowMinutes: 7 * 24 * 60, resetAt: Date.now() + 5 * 864e5 },
  secondary: null, limitReached: null, observedAt: Date.now(), source: 'headers',
});
const servedBy = () => state.seen.at(-1)?.alias ?? null;
const settledThenReset = async () => {
  for (let i = 0; i < 40 && !SEAT_ALIASES.every((a) => accounts.codexInFlightFor(a) === 0); i++) await sleep(25);
  check('the scenario left no seat held or in flight', SEAT_ALIASES.every((a) => accounts.codexInFlightFor(a) === 0),
    SEAT_ALIASES.map((a) => `${a}=${accounts.codexInFlightFor(a)}`).join(' '));
  accounts._resetCodexPoolForTest();
};

const askResponses = async (model, { text = `probe ${Math.random()}`, previous } = {}) => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/responses`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model, stream: true,
      ...(previous ? { previous_response_id: previous } : {}),
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
    }),
  });
  const sse = await r.text().catch(() => '');
  const id = /"id":"(resp_[a-z]+_\d+)"/.exec(sse)?.[1] ?? null;
  return { status: r.status, id };
};

const askMessages = async (model, messages) => {
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 16, messages }),
  });
  await r.text().catch(() => '');
  return r.status;
};

header('an unprobed seat that turns out not to list the model gives way before routing');
{
  await backend.getCodexModelSlugs(seat('bravo'));
  busy('bravo', 2);
  busy('charlie', 2);
  state.seen.length = 0;
  const { status } = await askResponses(BRAVO_AND_CHARLIE);
  check('the request is served', status === 200, status);
  check('alpha, idle but without the model, was read and passed over', state.catalogReads.includes('alpha'), state.catalogReads.join(','));
  check('a seat that lists the model served it', ['bravo', 'charlie'].includes(servedBy()), servedBy());
  check('alpha never received the request', !state.seen.some((s) => s.alias === 'alpha'));
  idle('bravo', 2);
  idle('charlie', 2);
}

header('the one seat that lists the model serves it from below the floor');
{
  await settledThenReset();
  await backend.getCodexModelSlugs(seat('charlie'));
  headroom('bravo', 100);
  accounts.noteCodexDecline('charlie', 60_000);
  state.seen.length = 0;
  const { status } = await askResponses(BRAVO_AND_CHARLIE);
  check('the request is served', status === 200, status);
  check('by bravo, under the floor, not alpha above it', servedBy() === 'bravo', servedBy());
  headroom('bravo', 0);
  await settledThenReset();
}

header('a decline on the overflow seat does not move the conversation');
{
  const first = { role: 'user', content: `conversation ${Math.random()}` };
  state.seen.length = 0;
  await askMessages(EVERY_SEAT, [first]);
  const home = servedBy();
  check('turn one binds a seat', home !== null, home);
  busy(home, 4);
  const overflowTo = ['alpha', 'bravo', 'charlie'].find((a) => a !== home);
  state.rateLimit.add(overflowTo);
  for (const a of ['alpha', 'bravo', 'charlie']) if (a !== home && a !== overflowTo) busy(a, 1);
  state.seen.length = 0;
  const turnTwo = await askMessages(EVERY_SEAT, [first, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'turn two' }]);
  check('turn two is served', turnTwo === 200, turnTwo);
  check('turn two overflowed, was declined, and retried elsewhere',
    state.seen.length === 2 && state.seen[0].alias === overflowTo && state.seen[1].alias !== home,
    state.seen.map((s) => s.alias).join(','));
  idle(home, 4);
  for (const a of ['alpha', 'bravo', 'charlie']) if (a !== home && a !== overflowTo) idle(a, 1);
  state.rateLimit.clear();
  state.seen.length = 0;
  await askMessages(EVERY_SEAT, [first, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'turn two' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'turn three' }]);
  check('turn three is back on the seat it was bound to', servedBy() === home, `${servedBy()} vs ${home}`);
  await settledThenReset();
}

header('a Responses follow-up goes to the account that issued the response it names');
{
  state.seen.length = 0;
  const opened = await askResponses(EVERY_SEAT, { text: 'open a stored thread' });
  const issuer = servedBy();
  check('the opening turn is served', opened.status === 200 && opened.id !== null, `${opened.status} ${opened.id}`);
  busy(issuer, 3);
  state.seen.length = 0;
  const followUp = await askResponses(EVERY_SEAT, { text: 'and then?', previous: opened.id });
  check('the follow-up is served', followUp.status === 200, followUp.status);
  check('by the issuing account although it is the busiest', servedBy() === issuer, `${servedBy()} vs ${issuer}`);
  state.rateLimit.add(issuer);
  state.seen.length = 0;
  const limited = await askResponses(EVERY_SEAT, { text: 'and now?', previous: opened.id });
  check('a decline from the issuer reaches the client', limited.status === 429, limited.status);
  check('and no other account was asked', state.seen.length === 1 && state.seen[0].alias === issuer,
    state.seen.map((s) => s.alias).join(','));
  idle(issuer, 3);
  state.rateLimit.clear();
  await settledThenReset();
}

header('/v1/models lists the same seat\'s catalog however busy it is');
{
  await backend.getCodexModelSlugs(seat('alpha'));
  const listed = async () => {
    const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/models`);
    const body = await r.json();
    return (body.data ?? []).map((m) => m.id);
  };
  const quiet = await listed();
  busy('alpha', 3);
  const loaded = await listed();
  idle('alpha', 3);
  check('the catalog does not change with load', JSON.stringify(quiet) === JSON.stringify(loaded),
    `${quiet.filter((m) => m.startsWith('gpt'))} vs ${loaded.filter((m) => m.startsWith('gpt'))}`);
}

header('a seat whose refreshed catalog drops the model gives way to one that lists it');
{
  await settledThenReset();
  backend.clearCodexModelCache();
  const realNow = Date.now;
  Date.now = () => realNow() - 11 * 60_000;
  await backend.getCodexModelSlugs(seat('alpha'));
  Date.now = realNow;
  await backend.getCodexModelSlugs(seat('bravo'));
  await backend.getCodexModelSlugs(seat('charlie'));
  CATALOGS.alpha = [];
  busy('bravo', 1);
  busy('charlie', 1);
  state.seen.length = 0;
  const { status } = await askResponses(EVERY_SEAT);
  check('the request is served', status === 200, status);
  check('by a seat that still lists the model', ['bravo', 'charlie'].includes(servedBy()), servedBy());
  idle('bravo', 1);
  idle('charlie', 1);
  CATALOGS.alpha = [EVERY_SEAT, ALPHA_ONLY];
  backend.clearCodexModelCache();
  await settledThenReset();
}

header('a conversation whose seat was removed binds to the seat that replaced it');
{
  const dir = join(tmpHome, '.dario', 'codex-accounts');
  const turns = (first, n) => {
    const messages = [first];
    for (let i = 2; i <= n; i++) messages.push({ role: 'assistant', content: 'ok' }, { role: 'user', content: `turn ${i}` });
    return messages;
  };
  const first = { role: 'user', content: `conversation ${Math.random()}` };
  state.seen.length = 0;
  await askMessages(EVERY_SEAT, turns(first, 1));
  const home = servedBy();
  const [near, far] = SEAT_ALIASES.filter((a) => a !== home);
  await unlink(join(dir, `${home}.json`));
  accounts.resetCodexPresenceCache();
  busy(far, 1);
  state.seen.length = 0;
  await askMessages(EVERY_SEAT, turns(first, 2));
  check('turn two goes to the least busy seat left', servedBy() === near, `${servedBy()} vs ${near}`);
  idle(far, 1);
  busy(near, 1);
  state.seen.length = 0;
  await askMessages(EVERY_SEAT, turns(first, 3));
  check('turn three stays on the seat turn two was bound to', servedBy() === near, `${servedBy()} vs ${near}`);
  idle(near, 1);
  await writeFile(join(dir, `${home}.json`), JSON.stringify(seat(home)));
  accounts.resetCodexPresenceCache();
  await settledThenReset();

  const other = { role: 'user', content: `conversation ${Math.random()}` };
  state.seen.length = 0;
  await askMessages(EVERY_SEAT, turns(other, 1));
  const otherHome = servedBy();
  const [slow, fast] = SEAT_ALIASES.filter((a) => a !== otherHome);
  await unlink(join(dir, `${otherHome}.json`));
  accounts.resetCodexPresenceCache();
  backend.clearCodexModelCache();
  busy(fast, 1);
  state.catalogDelayMs[slow] = 300;
  state.catalogReads.length = 0;
  state.seen.length = 0;
  const slowTurn = askMessages(EVERY_SEAT, turns(other, 2));
  for (let i = 0; i < 200 && !state.catalogReads.includes(slow); i++) await sleep(5);
  check('the slow turn is reading its seat\'s catalog', state.catalogReads.includes(slow), state.catalogReads.join(','));
  idle(fast, 1);
  busy(slow, 2);
  await askMessages(EVERY_SEAT, [...turns(other, 2), { role: 'assistant', content: 'ok' }, { role: 'user', content: 'meanwhile' }]);
  check('a concurrent turn binds the other seat', servedBy() === fast, servedBy());
  await slowTurn;
  idle(slow, 2);
  delete state.catalogDelayMs[slow];
  busy(fast, 1);
  state.seen.length = 0;
  await askMessages(EVERY_SEAT, turns(other, 3));
  check('the slow turn did not take the binding back', servedBy() === fast, `${servedBy()} vs ${fast}`);
  idle(fast, 1);
  await writeFile(join(dir, `${otherHome}.json`), JSON.stringify(seat(otherHome)));
  accounts.resetCodexPresenceCache();
  backend.clearCodexModelCache();
  await settledThenReset();
}

header('a retry never goes to a peer that was removed while the first seat answered');
{
  const dir = join(tmpHome, '.dario', 'codex-accounts');
  busy('bravo', 1);
  busy('charlie', 1);
  state.rateLimit.add('alpha');
  state.delayMs.alpha = 300;
  state.seen.length = 0;
  const pending = askResponses(EVERY_SEAT);
  for (let i = 0; i < 200 && !state.seen.some((s) => s.alias === 'alpha'); i++) await sleep(5);
  check('alpha has the request before the peers go', state.seen.some((s) => s.alias === 'alpha'));
  await unlink(join(dir, 'bravo.json'));
  await unlink(join(dir, 'charlie.json'));
  accounts.resetCodexPresenceCache();
  const { status } = await pending;
  check('the decline reaches the client', status === 429, status);
  check('no removed seat was asked', state.seen.every((s) => s.alias === 'alpha'), state.seen.map((s) => s.alias).join(','));
  for (const alias of ['bravo', 'charlie']) await writeFile(join(dir, `${alias}.json`), JSON.stringify(seat(alias)));
  accounts.resetCodexPresenceCache();
  idle('bravo', 1);
  idle('charlie', 1);
  state.rateLimit.clear();
  delete state.delayMs.alpha;
  await settledThenReset();
}

header('a shadow comparison picks a seat that lists its model');
{
  await backend.getCodexModelSlugs(seat('alpha'));
  await backend.getCodexModelSlugs(seat('bravo'));
  busy('bravo', 2);
  busy('charlie', 2);
  state.seen.length = 0;
  const result = await compare.runCompare({
    body: Buffer.from(JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 16, messages: [{ role: 'user', content: 'compare me' }] })),
    shape: 'anthropic', targetModel: BRAVO_AND_CHARLIE, corsOrigin: '*', timeoutMs: 5000, verbose: false,
  });
  check('the comparison ran', result.side !== null && !result.skipped, result.skipped);
  check('on a seat that lists the model', ['bravo', 'charlie'].includes(servedBy()), servedBy());
  idle('bravo', 2);
  idle('charlie', 2);
  await settledThenReset();
}

header('a comparison reaches a seat again once its failed catalog read has expired');
{
  backend.clearCodexModelCache();
  await backend.getCodexModelSlugs(seat('bravo'));
  await backend.getCodexModelSlugs(seat('charlie'));
  state.catalogDown.add('alpha');
  const realNow = Date.now;
  Date.now = () => realNow() - 2 * 60_000;
  await backend.getCodexModelSlugs(seat('alpha'));
  Date.now = realNow;
  state.catalogDown.delete('alpha');
  check('the failed read left an empty catalog behind', backend.peekCodexModelSlugs('alpha')?.length === 0);
  state.seen.length = 0;
  const result = await compare.runCompare({
    body: Buffer.from(JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 16, messages: [{ role: 'user', content: 'compare after recovery' }] })),
    shape: 'anthropic', targetModel: ALPHA_ONLY, corsOrigin: '*', timeoutMs: 5000, verbose: false,
  });
  check('the comparison ran', result.side !== null && !result.skipped, result.skipped);
  check('on alpha, the one seat that lists the model', servedBy() === 'alpha', servedBy());
  backend.clearCodexModelCache();
  await settledThenReset();
}

header('a comparison no seat can serve says the model is not listed');
{
  for (const alias of SEAT_ALIASES) await backend.getCodexModelSlugs(seat(alias));
  state.seen.length = 0;
  const result = await compare.runCompare({
    body: Buffer.from(JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 16, messages: [{ role: 'user', content: 'compare nobody' }] })),
    shape: 'anthropic', targetModel: 'gpt-nobody-lists', corsOrigin: '*', timeoutMs: 5000, verbose: false,
  });
  check('skipped as a model no account serves', (result.skipped ?? '').includes('gpt-nobody-lists is not served by Codex account'), result.skipped);
  check('no seat was asked', state.seen.length === 0, state.seen.map((s) => s.alias).join(','));
  backend.clearCodexModelCache();
  await settledThenReset();
}

header('no seat is left held or in flight once the requests are done');
{
  await sleep(50);
  check('every pick was released or forwarded',
    ['alpha', 'bravo', 'charlie'].every((a) => accounts.codexInFlightFor(a) === 0),
    ['alpha', 'bravo', 'charlie'].map((a) => `${a}=${accounts.codexInFlightFor(a)}`).join(' '));
  check('nothing left the machine', outbound.length === 0, outbound.join(', '));
}

codexStub.close();
await rm(tmpHome, { recursive: true, force: true });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
