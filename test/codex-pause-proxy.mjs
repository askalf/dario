#!/usr/bin/env node
// `dario codex pause` / `resume` (dario#2101), through the proxy. A local stub
// plays the ChatGPT backend for three seats, another the OpenAI API. The seats
// are paused by the real CLI in a process of its own, or over the admin API,
// while the proxy runs. Nothing leaves the machine.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv, refuseOutboundFetch } from './helpers/offline-proxy.mjs';

isolateProxyEnv();

let pass = 0, fail = 0;
const require = createRequire(import.meta.url);
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);

const CODEX_PORT = await freePort();
const API_PORT = await freePort();
const PROXY_PORT = await freePort();
const MODEL = 'gpt-target';
const KEY = 'root-secret-for-the-test';
const ADMIN = 'admin-secret-for-the-test';
const CATALOGS = { alpha: [MODEL, 'gpt-alpha-only'], bravo: [MODEL], charlie: [MODEL] };
const SEATS = Object.keys(CATALOGS);

const state = { seen: [], api: 0, decline: new Set(), n: 0, hold: null, unauth: null, holdToken: null };
const idTokenFor = (alias) => `x.${Buffer.from(JSON.stringify({ sub: `user-${alias}`, 'https://api.openai.com/auth': { chatgpt_account_id: `acct-${alias}` } })).toString('base64url')}.y`;
const codexStub = createServer((req, res) => {
  const alias = /codex-at-([a-z]+)/.exec(req.headers.authorization ?? '')?.[1] ?? null;
  const json = (status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  if (req.url.startsWith('/oauth/token')) {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const hold = state.holdToken;
      if (hold) { state.holdToken = null; hold.arrived(); await hold.released; }
      const who = /codex-rt-([a-z]+)/.exec(raw)?.[1] ?? 'unknown';
      const n = ++state.n;
      json(200, { access_token: `codex-at-${who}-r${n}`, refresh_token: `codex-rt-${who}-r${n}`, id_token: idTokenFor(who), expires_in: 21600 });
    });
    return;
  }
  if (req.url.startsWith('/models')) return json(200, { models: CATALOGS[alias].map((slug) => ({ slug, visibility: 'list' })) });
  if (!req.url.startsWith('/responses')) return res.writeHead(404).end();
  req.resume();
  req.on('end', () => {
    state.seen.push(alias);
    if (state.unauth === alias) {
      state.unauth = null;
      return json(401, { error: { message: 'Your authentication token has expired.', type: 'invalid_request_error' } });
    }
    if (state.hold?.alias === alias) {
      const hold = state.hold;
      state.hold = null;
      hold.arrived();
      return hold.released.then(() => json(429, { error: { message: 'Rate limit', type: 'rate_limit_error' } }, { 'retry-after': '20' }));
    }
    if (state.decline.has(alias)) return json(429, { error: { message: 'Rate limit', type: 'rate_limit_error' } }, { 'retry-after': '20' });
    const id = `resp_${alias}_${++state.n}`;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ type: 'response.created', response: { id } })}\n\n`);
    res.write('data: {"type":"response.output_text.delta","delta":"ok"}\n\n');
    res.end(`data: ${JSON.stringify({ type: 'response.completed', response: { id, usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`);
  });
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));
const apiStub = createServer((req, res) => {
  state.api += 1;
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'paid' }, finish_reason: 'stop' }] }));
  });
});
await new Promise((r) => apiStub.listen(API_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-codex-pause-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_API_KEY = KEY;
process.env.DARIO_ADMIN = '1';
process.env.DARIO_ADMIN_TOKEN = ADMIN;
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${CODEX_PORT}`;
process.env.DARIO_CODEX_TOKEN_URL = `http://127.0.0.1:${CODEX_PORT}/oauth/token`;

const LATER = Date.now() + 6 * 3_600_000;
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'main.json'), JSON.stringify({
  alias: 'main', accessToken: 'claude-at', refreshToken: 'claude-rt',
  expiresAt: LATER, scopes: ['user:inference'], deviceId: 'dev-1', accountUuid: 'uuid-1',
}));
await mkdir(join(tmpHome, '.dario', 'backends'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'backends', 'openai.json'), JSON.stringify({
  provider: 'openai', name: 'openai', apiKey: 'sk-paid', baseUrl: `http://127.0.0.1:${API_PORT}/v1`,
}));
const seatsDir = join(tmpHome, '.dario', 'codex-accounts');
await mkdir(seatsDir, { recursive: true });
const grantedAt = Date.now() - 86_400_000;
const seatFile = (alias) => join(seatsDir, `${alias}.json`);
const writeSeat = (alias) => writeFile(seatFile(alias), JSON.stringify({
  alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt: LATER, grantedAt,
  idToken: idTokenFor(alias),
}));
for (const alias of SEATS) await writeSeat(alias);

const outbound = refuseOutboundFetch();
const { startProxy } = await import('../dist/proxy.js');
const accounts = await import('../dist/codex-accounts.js');
const backend = await import('../dist/codex-backend.js');
const usage = await import('../dist/codex-usage.js');
const { answersWithoutClaude } = await import('../dist/answers.js');

await startProxy({
  port: PROXY_PORT, host: '127.0.0.1', verbose: false, passthrough: false, noLiveCapture: true,
  fetchImpl: async (url) => {
    const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
    if (String(url).includes('/client/presence')) return json(200, {});
    if (String(url).includes('/v1/models')) return json(200, { data: [{ id: 'claude-sonnet-5', type: 'model' }] });
    return json(429, { type: 'error', error: { type: 'rate_limit_error', message: 'Error' } }, {
      'anthropic-ratelimit-unified-status': 'rejected',
      'anthropic-ratelimit-unified-reset': String(Math.floor(Date.now() / 1000) + 300),
    });
  },
  poolFallbackModel: MODEL,
});

const headroom = (alias, usedPercent) => usage.recordCodexUsage(alias, {
  primary: { usedPercent, windowMinutes: 7 * 24 * 60, resetAt: Date.now() + 5 * 864e5 },
  secondary: null, limitReached: null, observedAt: Date.now(), source: 'headers',
});
headroom('alpha', 10);
headroom('bravo', 40);
headroom('charlie', 50);
for (const alias of SEATS) await backend.getCodexModelSlugs(await accounts.loadCodexAccount(alias));

const base = `http://127.0.0.1:${PROXY_PORT}`;
const auth = { 'content-type': 'application/json', authorization: `Bearer ${KEY}` };
const opening = () => `conversation ${Math.random()}`;
let last = { status: 0, text: '' };
/** Which seats a request reached, in order, with its status when it was not a 200. */
const ask = async (text = opening(), { model = MODEL, path = 'chat/completions', extra = {} } = {}) => {
  state.seen.length = 0;
  const r = await fetch(`${base}/v1/${path}`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ model, ...(path === 'responses' ? { input: text, stream: true } : { max_tokens: 64, messages: [{ role: 'user', content: text }] }), ...extra }),
  });
  last = { status: r.status, text: await r.text().catch(() => '') };
  return `${r.status === 200 ? '' : `${r.status} `}${state.seen.join(',')}`.trim();
};
const is = async (name, want, got) => { const g = await got; check(name, g === want, `got "${g}", want "${want}"`); };
const get = async (path, headers = auth) => (await fetch(`${base}${path}`, { headers })).json();
const cliPath = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const cli = (...argv) => new Promise((resolve) => {
  const child = spawn(process.execPath, [cliPath, ...argv], { env: process.env });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve({ code, out }));
});
const admin = async (alias, verb, { method = 'POST', token = ADMIN } = {}) => {
  const r = await fetch(`${base}/admin/codex/accounts/${alias}/${verb}`, { method, headers: { authorization: `Bearer ${token}` } });
  return { status: r.status, body: await r.json() };
};
const statuses = async () => Object.fromEntries((await get('/codex')).accounts.map((a) => [a.alias, a.status]));

header('pausing a seat from the command line, with the proxy running');
const bound = opening();
let threadId = null;
{
  await is('a conversation starts on alpha', 'alpha', ask(bound));
  await ask(opening(), { path: 'responses', extra: { store: true } });
  threadId = /"id":"(resp_[a-z]+_\d+)"/.exec(last.text)?.[1] ?? null;
  check('and a stored thread', threadId?.startsWith('resp_alpha_'), String(threadId));
  const before = await readFile(seatFile('alpha'), 'utf8');
  const r = await cli('codex', 'pause', 'alpha');
  check('the command succeeds', r.code === 0 && /"alpha" paused/.test(r.out), r.out);
  await is('the next new conversation goes to another seat', 'bravo', ask());
  await is('so does the next turn of the one that was on it', 'bravo', ask(bound));
  check('the stored sign-in is as it was', await readFile(seatFile('alpha'), 'utf8') === before);
  const again = await cli('codex', 'pause', 'alpha');
  check('pausing it again says so', again.code === 0 && /already paused/.test(again.out), again.out);
  const unknown = await cli('codex', 'pause', 'nobody');
  check('a seat that is not stored is an error', unknown.code === 1 && /No Codex account "nobody"/.test(unknown.out), unknown.out);
}

header('a paused seat is left out everywhere a seat is picked');
{
  state.decline.add('bravo');
  await is('a 429 on one seat is retried on the other, not on the paused one', 'bravo,charlie', ask());
  state.decline.clear();
  accounts.clearCodexDecline('bravo');
  await is('a Claude request a spent pool turned away', 'bravo', ask(opening(), { model: 'claude-sonnet-5', path: 'messages' }));
  process.env.DARIO_CODEX_ACCOUNT = 'alpha';
  await is('a pin on it is passed over', 'bravo', ask());
  const preview = (await get('/usage')).summary?.codex?.lead;
  delete process.env.DARIO_CODEX_ACCOUNT;
  check('GET /usage does not name it as the lead', preview === 'bravo', String(preview));
  await is('a follow-up of a thread it holds is refused', '400', ask('next', { path: 'responses', extra: { previous_response_id: threadId } }));
  check('naming the seat and the command that resumes it', /seat alpha, .* is paused/.test(last.text) && /dario codex resume alpha`/.test(last.text), last.text);
  const api = state.api;
  await is('a model only it lists goes where it would without the seat', '', ask(opening(), { model: 'gpt-alpha-only' }));
  check('which here is the API backend', state.api === api + 1, `${state.api - api} requests`);
}

header('where it is shown');
{
  check('GET /codex', JSON.stringify(await statuses()) === JSON.stringify({ alpha: 'paused', bravo: 'ok', charlie: 'ok' }), JSON.stringify(await statuses()));
  const listed = (await get('/admin/codex/accounts', { authorization: `Bearer ${ADMIN}` })).accounts;
  check('GET /admin/codex/accounts', listed.find((a) => a.alias === 'alpha')?.status === 'paused', JSON.stringify(listed));
  check('with its usage still there', listed.find((a) => a.alias === 'alpha')?.usage?.windows?.length === 1);
  check('GET /usage', JSON.stringify(await get('/usage')).includes('"status":"paused"'));
  const r = await cli('codex', 'list');
  check('dario codex list', /alpha .*, paused/.test(r.out) && !/bravo .*paused/.test(r.out), r.out);
  const live = await cli('codex', 'list', '--live', `--port=${PROXY_PORT}`);
  check('dario codex list --live', /alpha .*paused/.test(live.out) && /codex resume alpha/.test(live.out), live.out);
}

header('resuming it');
{
  const r = await cli('codex', 'resume', 'alpha');
  check('the command succeeds', r.code === 0 && /"alpha" resumed/.test(r.out), r.out);
  await is('the next new conversation starts on it again', 'alpha', ask());
  await is('the conversation that moved stays where it went', 'bravo', ask(bound));
  await is('the thread it holds goes on', 'alpha', ask('next', { path: 'responses', extra: { previous_response_id: threadId } }));
  const again = await cli('codex', 'resume', 'alpha');
  check('resuming it again says so', again.code === 0 && /not paused/.test(again.out), again.out);
}

header('a seat paused while a request waits on another is not sent it');
{
  const hold = {};
  hold.reached = new Promise((r) => { hold.arrived = r; });
  hold.released = new Promise((r) => { hold.release = r; });
  state.hold = { alias: 'alpha', ...hold };
  const pending = ask();
  await hold.reached;
  const p = await admin('bravo', 'pause');
  check('bravo, the next seat in line, is paused while alpha answers', p.status === 200 && p.body.changed === true, JSON.stringify(p));
  hold.release();
  await is('the retry after alpha\'s 429 skips it', 'alpha,charlie', pending);
  await admin('bravo', 'resume');
  accounts.clearCodexDecline('alpha');
}

header('a seat paused while its sign-in is refreshed is not sent the retry');
{
  const hold = {};
  hold.reached = new Promise((r) => { hold.arrived = r; });
  hold.released = new Promise((r) => { hold.release = r; });
  state.unauth = 'alpha';
  state.holdToken = hold;
  const pending = ask('next', { path: 'responses', extra: { previous_response_id: threadId } });
  await hold.reached;
  const p = await admin('alpha', 'pause');
  check('alpha is paused while its refresh is out', p.status === 200 && p.body.changed === true, JSON.stringify(p));
  hold.release();
  const got = await pending;
  check('the follow-up reached alpha once, before the pause, and is answered 503', got === '503 alpha', got);
  check('and the answer says the seat is paused', /seat alpha is paused/.test(last.text), last.text);
  await admin('alpha', 'resume');
  accounts.clearCodexDecline('alpha');
}

header('a resumed seat is used while every other seat is limited');
{
  await admin('alpha', 'pause');
  for (const a of ['bravo', 'charlie']) state.decline.add(a);
  await ask();
  await is('with the rest limited, the request is answered 429 and sent nowhere', '429', ask());
  await admin('alpha', 'resume');
  await is('the resumed seat serves the very next one', 'alpha', ask());
  state.decline.clear();
  for (const a of ['bravo', 'charlie']) accounts.clearCodexDecline(a);
}

header('over the admin API');
{
  const p = await admin('alpha', 'pause');
  check('pause', p.status === 200 && p.body.paused === true && p.body.changed === true, JSON.stringify(p));
  const twice = await admin('alpha', 'pause');
  check('pausing twice changes nothing', twice.status === 200 && twice.body.changed === false, JSON.stringify(twice));
  check('a seat that is not stored is a 404', (await admin('nobody', 'pause')).status === 404);
  check('GET is a 405', (await admin('alpha', 'pause', { method: 'GET' })).status === 405);
  check('without the admin token it is a 401', (await admin('alpha', 'resume', { token: 'wrong' })).status === 401);
  await is('and the seat is still paused', 'bravo', ask());
}

header('every seat paused');
{
  for (const a of ['bravo', 'charlie']) await admin(a, 'pause');
  const api = state.api;
  await is('a GPT request goes where it would with no seat stored', '', ask());
  check('which here is the API backend', state.api === api + 1, `${state.api - api} requests`);
  check('and the banner and doctor name that one only', (await answersWithoutClaude()).join() === '`openai`', (await answersWithoutClaude()).join());
  await admin('charlie', 'resume');
  await is('resuming one serves the next request', 'charlie', ask());
  check('and it is named again', (await answersWithoutClaude()).join() === 'your ChatGPT plan,`openai`', (await answersWithoutClaude()).join());
}

header('removing a paused seat takes the mark with it');
{
  check('the mark is a file beside the seat', (await readdir(seatsDir)).includes('alpha.paused'));
  const r = await cli('codex', 'remove', 'alpha');
  check('the seat is removed', r.code === 0, r.out);
  check('and its mark', !(await readdir(seatsDir)).includes('alpha.paused'), (await readdir(seatsDir)).join());
  await writeSeat('alpha');
  await is('a seat stored under the name again is in use', 'alpha', ask());
}

header('a mark left behind does not pause the next login under the name');
{
  await writeFile(join(seatsDir, 'delta.paused'), '');
  const creds = JSON.parse(await readFile(seatFile('charlie'), 'utf8'));
  await accounts.saveCodexAccount({ ...creds, alias: 'delta' });
  check('the mark is cleared as the login is stored', !(await readdir(seatsDir)).includes('delta.paused'), (await readdir(seatsDir)).join());
  check('and the seat is in use', (await statuses()).delta === 'ok', JSON.stringify(await statuses()));
  const again = await cli('codex', 'pause', 'delta');
  check('a seat that is stored already keeps its pause when its login is written again', again.code === 0
    && (await accounts.saveCodexAccount({ ...creds, alias: 'delta' }), (await statuses()).delta === 'paused'), JSON.stringify(await statuses()));
  check('and it can be removed', (await cli('codex', 'remove', 'delta')).code === 0);
  // A paused seat whose file lookup fails for a reason other than "not there" (an EIO).
  await cli('codex', 'pause', 'charlie');
  const fsp = require('node:fs/promises');
  const realAccess = fsp.access;
  fsp.access = (p, ...rest) => String(p).endsWith('charlie.json')
    ? Promise.reject(Object.assign(new Error('i/o error'), { code: 'EIO' }))
    : realAccess(p, ...rest);
  syncBuiltinESMExports();
  const failed = await accounts.saveCodexAccount(creds).then(() => null, (err) => err.code);
  fsp.access = realAccess;
  syncBuiltinESMExports();
  check('a login rewrite whose lookup fails stops', failed === 'EIO', String(failed));
  check('and the seat keeps its pause', (await statuses()).charlie === 'paused', JSON.stringify(await statuses()));
  await cli('codex', 'resume', 'charlie');
}

await backend._codexBackgroundListReadsSettled();
check('every request went to a local stub', outbound.length === 0, outbound.join(', '));
codexStub.close();
apiStub.close();
// The proxy started above keeps running in this process and can still be
// writing under tmpHome, which makes a single rmdir fail with ENOTEMPTY.
await rm(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
