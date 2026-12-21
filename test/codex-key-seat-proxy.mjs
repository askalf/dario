#!/usr/bin/env node
// A named key's preferred ChatGPT seat (dario#2098), through the proxy. A
// local stub plays the ChatGPT backend for three seats and the strategy order
// is alpha, bravo, charlie. Bob's key prefers bravo. Nothing leaves the machine.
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
const MODEL = 'gpt-target';
const ROOT_KEY = 'root-secret-for-the-test';
// alpha lists a name that ends in an effort word; bravo and charlie list only its base, and the same models
// as each other, so load may move a request between them.
const CATALOGS = {
  alpha: [MODEL, 'gpt-alpha-only', 'gpt-literal-high'],
  bravo: [MODEL, 'gpt-literal'], charlie: [MODEL, 'gpt-literal'],
};
const SEATS = Object.keys(CATALOGS);

const state = { seen: [], models: [], decline: null, die: null, claudePlan: [], slowList: null };
const codexStub = createServer((req, res) => {
  const alias = /codex-at-([a-z]+)/.exec(req.headers.authorization ?? '')?.[1] ?? null;
  const json = (status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  if (req.url.startsWith('/oauth/token')) return json(400, { error: 'invalid_grant' });
  if (req.url.startsWith('/models')) {
    const list = () => json(200, { models: CATALOGS[alias].map((slug) => ({ slug, visibility: 'list' })) });
    if (alias !== state.slowList?.alias) return list();
    const { before } = state.slowList;
    state.slowList = null;
    return void before().then(list);
  }
  if (!req.url.startsWith('/responses')) return res.writeHead(404).end();
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    state.seen.push(alias);
    state.models.push(JSON.parse(raw).model);
    if (state.decline === alias) return json(429, { error: { message: 'Rate limit', type: 'rate_limit_error' } }, { 'retry-after': '20' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (state.die === alias) {
      state.die = null;
      for (let i = 0; i < 20; i++) res.write('data: {"type":"response.output_text.delta","delta":"part of an answer "}\n\n');
      return setTimeout(() => res.destroy(), 50);
    }
    res.write('data: {"type":"response.output_text.delta","delta":"ok"}\n\n');
    res.end('data: {"type":"response.completed","response":{"id":"resp_1","usage":{"input_tokens":1,"output_tokens":1}}}\n\n');
  });
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-key-seat-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_API_KEY = ROOT_KEY;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
process.env.DARIO_CODEX_TOKEN_URL = `http://127.0.0.1:${CODEX_PORT}/oauth/token`;

const LATER = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: LATER, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
const seatsDir = join(tmpHome, '.dario', 'codex-accounts');
await mkdir(seatsDir, { recursive: true });
const grantedAt = Date.now() - 86_400_000;
const writeSeat = (alias, expiresAt = LATER, granted = grantedAt) => writeFile(join(seatsDir, `${alias}.json`), JSON.stringify({
  alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt, grantedAt: granted,
  idToken: `x.${Buffer.from(JSON.stringify({ sub: `user-${alias}`, 'https://api.openai.com/auth': { chatgpt_account_id: `acct-${alias}` } })).toString('base64url')}.y`,
}));
for (const alias of SEATS) await writeSeat(alias);

const outbound = refuseOutboundFetch();
const { startProxy } = await import('../dist/proxy.js');
const accounts = await import('../dist/codex-accounts.js');
const backend = await import('../dist/codex-backend.js');
const usage = await import('../dist/codex-usage.js');
const { KeyStore, createKey } = await import('../dist/keys.js');

const store = new KeyStore(join(tmpHome, '.dario', 'keys.json'));
const mint = (name, opts) => store.mutate((file) => createKey(file, name, { ...opts, now: Date.now() })).secret;
const ALICE = mint('alice', { seat: 'alpha' });
const BOB = mint('bob', { seat: 'bravo' });
const PLAIN = mint('plain', {});
const EXACT = mint('exact', { seat: 'bravo', models: ['gpt-literal-high'] });
const BOTH = mint('both', { seat: 'bravo', models: [MODEL, 'gpt-literal-high'] });
const GHOST = mint('ghost', { seat: 'main' });   // a Claude seat's alias, no ChatGPT seat has it

const sse = (type, obj) => `event: ${type}\ndata: ${JSON.stringify({ type, ...obj })}\n\n`;
const dyingClaudeStream = () => new ReadableStream({
  async start(c) {
    const put = (s) => c.enqueue(new TextEncoder().encode(s));
    put(sse('message_start', { message: { id: 'msg_claude', type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, usage: { input_tokens: 12, output_tokens: 1 } } }));
    put(sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }));
    for (let i = 0; i < 20; i++) { put(sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'part of an answer ' } })); await sleep(2); }
    await sleep(20);   // error() discards what is still queued: let the reader drain first
    c.error(new Error('read ECONNRESET'));
  },
});
const anthropicFetch = async (url) => {
  const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  if (String(url).includes('/client/presence')) return json(200, {});
  if (String(url).includes('/v1/models')) return json(200, { data: [{ id: 'claude-sonnet-5', type: 'model' }] });
  const mode = state.claudePlan.shift();
  if (mode === 'die') return new Response(dyingClaudeStream(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  if (mode === 'spent') {
    return json(429, { type: 'error', error: { type: 'rate_limit_error', message: 'Error' } }, {
      'anthropic-ratelimit-unified-status': 'rejected',
      'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 300),
    });
  }
  return json(502, { type: 'error', error: { type: 'api_error', message: 'down' } });
};

await startProxy({
  port: PROXY_PORT, host: '127.0.0.1', verbose: false,
  passthrough: false, noLiveCapture: true, fetchImpl: anthropicFetch, poolFallbackModel: MODEL,
});

const headroom = (alias, usedPercent) => usage.recordCodexUsage(alias, {
  primary: { usedPercent, windowMinutes: 7 * 24 * 60, resetAt: Date.now() + 5 * 864e5 },
  secondary: null, limitReached: null, observedAt: Date.now(), source: 'headers',
});
headroom('alpha', 10);
headroom('bravo', 40);
headroom('charlie', 50);
for (const alias of SEATS) await backend.getCodexModelSlugs(await accounts.loadCodexAccount(alias));

const opening = () => `conversation ${Math.random()}`;
/** Which seats a request reached, in order, with its status when it was not a 200. */
const ask = async (key, text = opening(), { model = MODEL, path = 'chat/completions', extra = {}, headers = {} } = {}) => {
  state.seen.length = 0;
  state.models.length = 0;
  const r = await fetch(`http://127.0.0.1:${PROXY_PORT}/v1/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, ...headers },
    body: JSON.stringify({ model, ...(path === 'responses' ? { input: text } : { max_tokens: 64, messages: [{ role: 'user', content: text }] }), ...extra }),
  });
  await r.text().catch(() => '');
  return `${r.status === 200 ? '' : `${r.status} `}${state.seen.join(',')}`;
};
const is = async (name, want, got) => { const g = await got; check(name, g === want, `got "${g}", want "${want}"`); };

header('a new conversation starts on the seat its key prefers');
{
  await is("alice's goes to alpha", 'alpha', ask(ALICE));
  await is("bob's goes to bravo, though the order leads with alpha", 'bravo', ask(BOB));
  await is('on the Messages endpoint', 'bravo', ask(BOB, opening(), { path: 'messages' }));
  await is('and on the Responses endpoint', 'bravo', ask(BOB, opening(), { path: 'responses', extra: { stream: true, store: false } }));
  await is('a key with no seat follows the order', 'alpha', ask(PLAIN));
  await is('so does the root key', 'alpha', ask(ROOT_KEY));
  await is('and a key whose seat is no ChatGPT seat', 'alpha', ask(GHOST));
}

header('two keys that open with the same words keep their own seats');
{
  const text = opening();
  await is("alice's conversation", 'alpha', ask(ALICE, text));
  await is("bob's", 'bravo', ask(BOB, text));
  await is("alice's next turn", 'alpha', ask(ALICE, text));
}

header('load does not move a request off the preferred seat');
{
  const text = opening();
  await ask(BOB, text);
  for (let i = 0; i < 5; i++) accounts.codexInFlightStart('bravo');
  await is('a new conversation', 'bravo', ask(BOB));
  await is('a turn of one already there, past the borrowing threshold', 'bravo', ask(BOB, text));
  for (let i = 0; i < 5; i++) accounts.codexInFlightEnd('bravo');
}

header('a preferred seat that cannot serve gives way, and the conversation then stays where it went');
{
  const text = opening();
  state.decline = 'bravo';
  await is('a 429 from it is retried on another seat in the same request', 'bravo,alpha', ask(BOB, text));
  state.decline = null;
  await is('while it cools, a new conversation follows the order', 'alpha', ask(BOB));
  accounts.clearCodexDecline('bravo');
  await is('once it is back, the moved conversation stays on its seat', 'alpha', ask(BOB, text));
  await is('and a new one starts on the preferred seat again', 'bravo', ask(BOB));

  headroom('bravo', 99);
  await is('under the headroom floor it is passed over', 'alpha', ask(BOB));
  headroom('bravo', 40);

  await is('so it is for a model it does not list', 'alpha', ask(BOB, opening(), { model: 'gpt-alpha-only' }));

  await writeSeat('bravo', Date.now() - 60_000);
  await is('and when its sign-in cannot be refreshed', 'alpha', ask(BOB));
  await is('also while the next refresh is waited for', 'alpha', ask(BOB));
  await writeSeat('bravo', LATER, grantedAt + 1000);   // a new sign-in: its model list is not read yet
  let dropped = false;
  state.slowList = { alias: 'bravo', before: async () => { headroom('bravo', 99); dropped = true; } };
  await is('and when it drops under the floor while its list is read', 'alpha', ask(BOB));
  check('it did drop meanwhile', dropped);
  headroom('bravo', 40);
  await is('back above the floor it is preferred again', 'bravo', ask(BOB));
}

header('a ChatGPT stream that died is resumed where the conversation is');
{
  // The resume goes through dario's own front door, on the root key.
  const text = opening();
  state.die = 'bravo';
  await is('on the preferred seat', 'bravo,bravo', ask(BOB, text, { extra: { stream: true } }));
  check('the stream did die', state.die === null);
  await is('and the next turn is there too', 'bravo', ask(BOB, text));
}

header('adding or removing the preferred seat moves no conversation that is on another one');
{
  const text = opening();
  state.decline = 'bravo';
  await is('one that moved off it', 'bravo,alpha', ask(BOB, text));
  state.decline = null;
  accounts.clearCodexDecline('bravo');
  await unlink(join(seatsDir, 'bravo.json'));
  headroom('alpha', 60);   // the order now leads with charlie
  await is('a new conversation without it follows the order', 'charlie', ask(BOB));
  await is('the one that moved stays where it went', 'alpha', ask(BOB, text));
  const started = opening();
  await is('one that starts while no seat has the alias', 'charlie', ask(BOB, started));
  await writeSeat('bravo', LATER, grantedAt + 2000);
  headroom('bravo', 40);
  await is('stays too once one has', 'charlie', ask(BOB, started));
  await is('a new one starts on it', 'bravo', ask(BOB));
  headroom('alpha', 10);
}

header('a preferred seat that does not fit the model changes nothing');
{
  // No seat lists this name, so nothing says the preferred login has it: the codex: prefix sends it by the order.
  await is('a name no seat lists yet', 'alpha', ask(BOB, opening(), { model: 'codex:gpt-unlisted' }));
  await writeSeat('bravo', LATER, grantedAt + 3000);   // a new sign-in: its model list is not read yet
  headroom('bravo', 40);
  await is('also when its list is still to be read', 'alpha', ask(BOB, opening(), { model: 'codex:gpt-unlisted' }));
  for (let i = 0; i < 5; i++) accounts.codexInFlightStart('bravo');
  headroom('bravo', 5);    // the order leads with it, and load still counts
  await is('when the order leads with it, load still moves the request', await ask(PLAIN, opening(), { model: 'codex:gpt-unlisted' }),
    ask(BOB, opening(), { model: 'codex:gpt-unlisted' }));
  for (let i = 0; i < 5; i++) accounts.codexInFlightEnd('bravo');
  headroom('bravo', 40);
  // A list is held back until alpha has answered: a request that waits for it is seen as one that does.
  let signIns = 4;
  const unread = async (alias) => { await writeSeat(alias, LATER, grantedAt + 1000 * signIns++); headroom(alias, alias === 'bravo' ? 40 : 50); };
  const noWait = async (name, model, alias = 'charlie') => {
    await unread(alias);
    let release;
    const held = new Promise((r) => { release = r; });
    state.slowList = { alias, before: () => held };
    const got = ask(BOB, opening(), { model });
    const waited = await Promise.race([got.then(() => false), sleep(5000).then(() => true)]);
    release();
    await is(name, 'alpha', got);
    check(`without waiting for ${alias}'s list`, !waited);
    await backend._codexBackgroundListReadsSettled();
  };
  await noWait('a model it does not list', 'gpt-alpha-only');
  await noWait('one it would serve by base and effort only', 'gpt-literal-high');
  await unread('bravo');
  await noWait('a model its list turns out not to name', 'gpt-alpha-only');
  accounts.noteCodexDecline('bravo', 20_000);
  await noWait('while it cools', MODEL);
  await noWait('nor for its own list then', MODEL, 'bravo');
  accounts.clearCodexDecline('bravo');
  await writeSeat('bravo', Date.now() - 60_000, grantedAt + 3000);
  await noWait('when its sign-in cannot be refreshed', MODEL);
  await unread('bravo');
  const text = opening();
  state.decline = 'bravo';
  await is('a conversation that a 429 moved', 'bravo,alpha', ask(BOB, text));
  state.decline = null;
  accounts.clearCodexDecline('bravo');
  await writeSeat('alpha', LATER, grantedAt + 500);
  headroom('alpha', 10);
  await is('stays on its seat while the list of that seat is still to be read', 'alpha', ask(BOB, text));
}

header('the preference does not change the model a key asked for');
{
  await is('a name only another seat lists exactly goes to that seat', 'alpha', ask(EXACT, opening(), { model: 'gpt-literal-high' }));
  check('under the name the key allows', state.models.join() === 'gpt-literal-high', state.models.join());
  await is('also for a key that allows every model', 'alpha', ask(BOB, opening(), { model: 'gpt-literal-high' }));
  const text = opening();
  await is('a conversation the key has on its preferred seat', 'bravo', ask(BOTH, text));
  await is('goes to the other seat for that name too', 'alpha', ask(BOTH, text, { model: 'gpt-literal-high' }));
  check('again under the name the key allows', state.models.join() === 'gpt-literal-high', state.models.join());
  const cold = opening();
  await ask(BOTH, cold);
  await writeSeat('alpha', LATER, grantedAt + 1000);   // a new sign-in: its model list is not read yet
  await is('also while the list of that seat is still to be read', 'alpha', ask(BOTH, cold, { model: 'gpt-literal-high' }));
  headroom('alpha', 10);
  await is('a name no seat lists exactly is read as base and effort on the preferred seat', 'bravo', ask(BOB, opening(), { model: 'gpt-literal:low' }));
}

header('a client cannot pass itself off as a replay of a key that prefers a seat');
{
  // The second value is as long as a real one: 43 characters of secret, a dot, the alias.
  for (const [what, value] of [['the bare alias', 'bravo'], ['a guessed secret', `${'A'.repeat(43)}.bravo`]]) {
    const text = opening();
    await ask(BOB, text);
    const forged = { headers: { 'x-dario-key-seat': value, 'x-dario-continuation': '1' } };
    await is(`${what} gives no preference`, 'alpha', ask(ROOT_KEY, text, forged));
    state.decline = 'bravo';
    await ask(ROOT_KEY, text, forged);
    state.decline = null;
    accounts.clearCodexDecline('bravo');
    await is("and bob's conversation stays where it was", 'bravo', ask(BOB, text));
  }
}

header('a DARIO_CODEX_ACCOUNT pin wins over the preference');
{
  process.env.DARIO_CODEX_ACCOUNT = 'charlie';
  await is('the pinned seat serves', 'charlie', ask(BOB));
  delete process.env.DARIO_CODEX_ACCOUNT;
}

header('a Claude request that ends on a ChatGPT seat follows the order, whatever the key prefers');
{
  const messages = { model: 'claude-sonnet-5', path: 'messages', extra: { stream: true } };
  const text = opening();
  await is("a ChatGPT conversation of bob's", 'bravo', ask(BOB, text));
  // Claude drops the stream part way and refuses the resume, so a ChatGPT seat finishes the answer.
  state.claudePlan = ['die', 'refuse'];
  await is('a stream that died part way', 'alpha', ask(BOB, text, messages));
  check('the stream died and the same-model resume was refused', state.claudePlan.length === 0, state.claudePlan.join());
  // Last: it parks the only Claude seat.
  state.claudePlan = ['spent'];
  await is('a request a spent Claude pool turned away', 'alpha', ask(BOB, text, messages));
  await is('and the ChatGPT conversation stays on its seat', 'bravo', ask(BOB, text));
}

await backend._codexBackgroundListReadsSettled();
check('every request went to the local stub', outbound.length === 0, outbound.join(', '));
codexStub.close();
// The in-process proxy can still be writing here, so a delete that finds the folder not empty is tried again.
await rm(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
