#!/usr/bin/env node
// A named key's preferred ChatGPT seat (dario#2098), through the proxy. A
// local stub plays the ChatGPT backend for five seats and the strategy order
// is alpha, bravo, charlie, delta, echo. Bob's key prefers bravo. Nothing leaves the machine.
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
const ROOT_KEY = 'root-secret-for-the-test';
// alpha lists a name that ends in an effort word; bravo and charlie list only its base, and the same models
// as each other, so load may move a request between them. delta and echo do not list the fallback model.
const CATALOGS = {
  alpha: [MODEL, 'gpt-alpha-only', 'gpt-literal-high', 'gpt-shared'],
  bravo: [MODEL, 'gpt-literal'], charlie: [MODEL, 'gpt-literal'], delta: ['gpt-shared'], echo: ['gpt-shared'],
};
const SEATS = Object.keys(CATALOGS);

const state = { seen: [], models: [], decline: null, claudePlan: [], onTurnedAway: null, slowList: null };
const codexStub = createServer((req, res) => {
  const alias = /codex-at-([a-z]+)/.exec(req.headers.authorization ?? '')?.[1] ?? null;
  const json = (status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  if (req.url.startsWith('/oauth/token')) return json(400, { error: 'invalid_grant' });
  if (req.url.startsWith('/models')) {
    const list = () => json(200, { models: CATALOGS[alias].map((slug) => ({ slug, visibility: 'list' })) });
    return alias === state.slowList?.alias ? setTimeout(() => { state.slowList.then(); state.slowList = null; list(); }, 300) : list();
  }
  if (!req.url.startsWith('/responses')) return res.writeHead(404).end();
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    state.seen.push(alias);
    state.models.push(JSON.parse(raw).model);
    if (state.decline === alias) return json(429, { error: { message: 'Rate limit', type: 'rate_limit_error' } }, { 'retry-after': '20' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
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
const DANA = mint('dana', { seat: 'delta' });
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
  await state.onTurnedAway?.();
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
headroom('delta', 60);
headroom('echo', 90);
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
/**
 * When Claude turns the next request away, give alpha a new sign-in, so that the fallback has to read its
 * list, and have echo take the lead just before that list arrives. Not sooner: the request itself read
 * every list when it came in.
 */
let signIns = 1;
const echoLeadsWhileAlphaIsRead = () => {
  state.onTurnedAway = async () => {
    state.onTurnedAway = null;
    signIns += 1;
    await writeSeat('alpha', LATER, grantedAt + signIns * 1000);
    state.slowList = { alias: 'alpha', then: () => { headroom('echo', 1); leadChanges += 1; } };
  };
};
let leadChanges = 0;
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
  await writeSeat('bravo');
}

header('the preference does not change the model a key asked for');
{
  await is('a name only another seat lists exactly goes to that seat', 'alpha', ask(EXACT, opening(), { model: 'gpt-literal-high' }));
  check('under the name the key allows', state.models.join() === 'gpt-literal-high', state.models.join());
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

header('a Claude request that ends on a ChatGPT seat ends on the preferred one');
{
  const messages = { model: 'claude-sonnet-5', path: 'messages', extra: { stream: true } };
  // Claude drops the stream part way and refuses the resume, so a replay dario
  // sends itself, on the root key, finishes the answer.
  state.claudePlan = ['die', 'refuse'];
  await is('a stream that died part way', 'bravo', ask(BOB, opening(), messages));
  check('the stream died and the same-model resume was refused', state.claudePlan.length === 0, state.claudePlan.join());
  // delta lists no model of the chain, so the order picks, and the seat that served is the one that is bound.
  const resumed = opening();
  state.claudePlan = ['die', 'refuse'];
  await is('a died stream whose preferred seat lists no fallback model is finished by the order', 'alpha', ask(DANA, resumed, messages));
  headroom('alpha', 45);
  await is('and the conversation stays there when the order changes', 'alpha', ask(DANA, resumed));
  headroom('alpha', 10);
  const onDelta = opening();
  await is('a conversation that is on delta already', 'delta', ask(DANA, onDelta, { model: 'gpt-shared' }));
  state.claudePlan = ['die', 'refuse'];
  await is('has its died stream finished by the order too', 'alpha', ask(DANA, onDelta, messages));
  await is('and is on the seat that finished it from then on', 'alpha', ask(DANA, onDelta, { model: 'gpt-shared' }));
  const raced = opening();
  echoLeadsWhileAlphaIsRead();
  state.claudePlan = ['die', 'refuse'];
  await is('a seat that takes the lead while a list is read is asked as well', 'alpha', ask(DANA, raced, messages));
  check('the lead did change meanwhile', leadChanges === 1);
  await is('and the conversation is on the seat that finished the stream', 'alpha', ask(DANA, raced, { model: 'gpt-shared' }));
  headroom('echo', 90);
  // Last: it parks the only Claude seat.
  const racedAgain = opening();
  echoLeadsWhileAlphaIsRead();
  state.claudePlan = ['spent'];
  await is('a seat that takes the lead while a list is read is asked as well', 'alpha', ask(DANA, racedAgain, messages));
  check('the lead did change meanwhile', leadChanges === 2);
  await is('and the conversation is on the seat that served', 'alpha', ask(DANA, racedAgain, { model: 'gpt-shared' }));
  headroom('echo', 90);
  await is('a request a spent Claude pool turned away', 'bravo', ask(BOB, opening(), messages));
  await is('a key with no seat follows the order there too', 'alpha', ask(PLAIN, opening(), messages));
  const turned = opening();
  await is('a preferred seat that lists no fallback model is not picked', 'alpha', ask(DANA, turned, messages));
  headroom('alpha', 45);
  await is('and the next turn stays on the seat that served', 'alpha', ask(DANA, turned, messages));
  headroom('alpha', 10);
  headroom('alpha', 70);
  const elsewhere = opening();
  await is("a conversation of bob's on a seat he does not prefer", 'delta', ask(BOB, elsewhere, { model: 'gpt-shared' }));
  headroom('alpha', 10);
  await is('falls back to the one he does when it lists no fallback model', 'bravo', ask(BOB, elsewhere, messages));
  const moved = opening();
  await is('a conversation that is on delta already', 'delta', ask(DANA, moved, { model: 'gpt-shared' }));
  await is('falls back to a seat that lists a fallback model', 'alpha', ask(DANA, moved, messages));
  await is('and is on that seat from then on', 'alpha', ask(DANA, moved, { model: 'gpt-shared' }));
  accounts.noteCodexDecline('bravo', 60_000);
  await is('with the preferred seat cooling, another seat serves it', 'alpha', ask(BOB, opening(), messages));
  accounts.clearCodexDecline('bravo');
  await writeSeat('bravo', Date.now() - 60_000);
  await ask(BOB);   // dario finds that the sign-in cannot be refreshed
  await is('and with its sign-in refused, too', 'alpha', ask(BOB, opening(), messages));
}

await backend._codexBackgroundListReadsSettled();
check('every request went to the local stub', outbound.length === 0, outbound.join(', '));
codexStub.close();
await rm(tmpHome, { recursive: true, force: true });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
