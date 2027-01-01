#!/usr/bin/env node
// --pool-headroom-floor-mode=hard (dario#2100), through the proxy. A local stub plays
// the ChatGPT backend for three seats. With the hard floor on, a seat at or under
// its floor is held as if cooling: a bound conversation moves off it, every pick
// passes over it, and with every seat held nothing is sent. Nothing leaves the machine.

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './helpers/free-port.mjs';
import { refuseOutboundFetch } from './helpers/offline-proxy.mjs';

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);

const CODEX_PORT = await freePort();
const PROXY_PORT = await freePort();
const MODEL = 'gpt-target';
const KEY = 'root-secret-for-the-test';
const SEATS = ['alpha', 'bravo', 'charlie'];

// decline: seats that answer 429. onModels: called with the seat whose model list is read.
const state = { seen: [], n: 0, decline: new Set(), onModels: null };
const idTokenFor = (alias) => `x.${Buffer.from(JSON.stringify({ sub: `user-${alias}`, 'https://api.openai.com/auth': { chatgpt_account_id: `acct-${alias}` } })).toString('base64url')}.y`;
const codexStub = createServer((req, res) => {
  const alias = /codex-at-([a-z]+)/.exec(req.headers.authorization ?? '')?.[1] ?? null;
  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.url.startsWith('/models')) {
    state.onModels?.(alias);
    return json(200, { models: [{ slug: MODEL, visibility: 'list' }] });
  }
  if (!req.url.startsWith('/responses')) return res.writeHead(404).end();
  req.resume();
  req.on('end', () => {
    state.seen.push(alias);
    if (state.decline.has(alias)) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '600' });
      return res.end(JSON.stringify({ error: { type: 'rate_limit_error', message: 'usage limit reached' } }));
    }
    const id = `resp_${alias}_${++state.n}`;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ type: 'response.created', response: { id } })}\n\n`);
    res.write('data: {"type":"response.output_text.delta","delta":"ok"}\n\n');
    res.end(`data: ${JSON.stringify({ type: 'response.completed', response: { id, usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`);
  });
});
await new Promise((r) => codexStub.listen(CODEX_PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-codex-hard-floor-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
process.env.DARIO_API_KEY = KEY;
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
for (const alias of SEATS) {
  await writeFile(join(seatsDir, `${alias}.json`), JSON.stringify({
    alias, accessToken: `codex-at-${alias}`, refreshToken: `codex-rt-${alias}`, expiresAt: LATER, grantedAt,
    idToken: idTokenFor(alias),
  }));
}

const outbound = refuseOutboundFetch();
const { startProxy } = await import('../dist/proxy.js');
const accounts = await import('../dist/codex-accounts.js');
const backend = await import('../dist/codex-backend.js');
const usage = await import('../dist/codex-usage.js');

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
  poolHeadroomFloor: '10%',
  poolHeadroomFloor5h: '30%',
  poolHeadroomFloorMode: process.env.TEST_SOFT_FLOOR ? undefined : 'hard',
});

const WEEK = 7 * 24 * 60;
const IN_FIVE_DAYS = Date.now() + 5 * 864e5;
/** Record a reading: the weekly window `used` percent, and a five-hour one when `fiveHour` is given. */
const reading = (alias, used, { fiveHour = null, resetAt = IN_FIVE_DAYS } = {}) => usage.recordCodexUsage(alias, {
  primary: fiveHour === null ? { usedPercent: used, windowMinutes: WEEK, resetAt } : { usedPercent: fiveHour, windowMinutes: 300, resetAt: Date.now() + 3_600_000 },
  secondary: fiveHour === null ? null : { usedPercent: used, windowMinutes: WEEK, resetAt },
  limitReached: null, observedAt: Date.now(), source: 'headers',
});
reading('alpha', 10);
reading('bravo', 40);
reading('charlie', 50);
for (const alias of SEATS) await backend.getCodexModelSlugs(await accounts.loadCodexAccount(alias));

const base = `http://127.0.0.1:${PROXY_PORT}`;
const auth = { 'content-type': 'application/json', authorization: `Bearer ${KEY}` };
const opening = () => `conversation ${Math.random()}`;
let last = { status: 0, text: '', retryAfter: null };
/** Which seats a request reached, in order, with its status when it was not a 200. */
const ask = async (text = opening(), { model = MODEL, path = 'chat/completions', extra = {} } = {}) => {
  state.seen.length = 0;
  const r = await fetch(`${base}/v1/${path}`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ model, ...(path === 'responses' ? { input: text, stream: true } : { max_tokens: 64, messages: [{ role: 'user', content: text }] }), ...extra }),
  });
  last = { status: r.status, text: await r.text().catch(() => ''), retryAfter: r.headers.get('retry-after') };
  return `${r.status === 200 ? '' : `${r.status} `}${state.seen.join(',')}`.trim();
};
const is = async (name, want, got) => { const g = await got; check(name, g === want, `got "${g}", want "${want}"`); };
const statuses = async () => Object.fromEntries((await (await fetch(`${base}/codex`, { headers: auth })).json()).accounts.map((a) => [a.alias, a.status]));
const cliPath = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const cli = (...argv) => new Promise((resolve) => {
  const child = spawn(process.execPath, [cliPath, ...argv], { env: process.env });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve({ code, out }));
});

header('the config file setting');
{
  const { loadConfig } = await import('../dist/config-file.js');
  const file = join(tmpHome, 'config-hard.json');
  await writeFile(file, JSON.stringify({ pool: { headroomFloorMode: 'hard' } }));
  check('pool.headroomFloorMode: hard is read', loadConfig(file).config.pool?.headroomFloorMode === 'hard');
  await writeFile(file, JSON.stringify({ pool: { headroomFloorMode: 'firm' } }));
  check('a value other than soft or hard is left unset', loadConfig(file).config.pool?.headroomFloorMode === undefined);
}

header('how long a reading holds a seat');
{
  const now = Date.now();
  const at = (alias, primary, secondary = null, limitReached = null) => usage.recordCodexUsage(alias, { primary, secondary, limitReached, observedAt: now, source: 'headers' });
  const hold = (alias) => usage.codexFloorHoldMs(alias, now, 0.1, { fiveHour: 0.3 }, undefined, 60_000);
  check('no reading holds nothing', hold('u-none') === 0);
  at('u-above', { usedPercent: 80, windowMinutes: WEEK, resetAt: now + 1000 });
  check('a seat above its floor is not held', hold('u-above') === 0);
  at('u-at', { usedPercent: 90, windowMinutes: WEEK, resetAt: now + 5000 });
  check('a seat at its floor is held until the window resets', hold('u-at') === 5000, String(hold('u-at')));
  at('u-both', { usedPercent: 75, windowMinutes: 300, resetAt: now + 2000 }, { usedPercent: 95, windowMinutes: WEEK, resetAt: now + 9000 });
  check('two windows at their floors hold it until the later reset', hold('u-both') === 9000, String(hold('u-both')));
  at('u-five', { usedPercent: 75, windowMinutes: 300, resetAt: now + 2000 }, { usedPercent: 10, windowMinutes: WEEK, resetAt: now + 9000 });
  check('the window at its floor decides, not the other', hold('u-five') === 2000, String(hold('u-five')));
  at('u-noreset', { usedPercent: 95, windowMinutes: WEEK, resetAt: null });
  check('a window with no reset holds it for the stated wait', hold('u-noreset') === 60_000, String(hold('u-noreset')));
  at('u-limit', { usedPercent: 40, windowMinutes: WEEK, resetAt: now + 7000 }, null, 'rate_limit');
  check('a reached limit holds it until its window resets', hold('u-limit') === 7000, String(hold('u-limit')));
  at('u-limit-bare', null, null, 'rate_limit');
  check('a reached limit with no window holds it for the stated wait', hold('u-limit-bare') === 60_000, String(hold('u-limit-bare')));
}

header('a seat that reaches its floor is held, a conversation already on it included');
const bound = opening();
let threadId = null;
{
  await is('a conversation starts on the seat with the most headroom', 'alpha', ask(bound));
  await ask(opening(), { path: 'responses', extra: { store: true } });
  threadId = /"id":"(resp_[a-z]+_\d+)"/.exec(last.text)?.[1] ?? null;
  check('and a stored thread there', threadId?.startsWith('resp_alpha_'), String(threadId));
  reading('alpha', 95);
  await is('the conversation moves off it at the floor', 'bravo', ask(bound));
  await is('and stays where it moved', 'bravo', ask(bound));
  await is('a follow-up of a thread it holds is not sent to it', '429', ask('next', { path: 'responses', extra: { previous_response_id: threadId } }));
  check('listings show it cooling', (await statuses()).alpha === 'cooling', JSON.stringify(await statuses()));
}

header('a window with its own floor holds the seat at that floor');
{
  reading('bravo', 20, { fiveHour: 75 });
  await is('a new conversation passes over a seat at its five-hour floor', 'charlie', ask());
  await is('as does the conversation bound to it', 'charlie', ask(bound));
  await is('a Claude request that falls back is sent to the seat above the floor', 'charlie', ask(opening(), { model: 'claude-sonnet-5' }));
}

header('a pin held at the floor is passed over');
{
  reading('alpha', 20);
  process.env.DARIO_CODEX_ACCOUNT = 'bravo';
  await is('the pool serves instead', 'alpha', ask());
  await is('a Claude request that falls back too', 'alpha', ask(opening(), { model: 'claude-sonnet-5' }));
  delete process.env.DARIO_CODEX_ACCOUNT;
}

header('with every seat held nothing is sent');
{
  reading('alpha', 95);
  reading('charlie', 95);
  await is('a GPT request is refused', '429', ask());
  check('with a retry-after at a reset', Number(last.retryAfter) > 3_000, String(last.retryAfter));
  await is('a Claude request that falls back is not sent to a held seat', '429', ask(opening(), { model: 'claude-sonnet-5' }));
}

header('a held seat is back once its reading is above the floor');
{
  reading('alpha', 95, { resetAt: Date.now() - 1000 });
  await is('a window that has reset frees it, its last reading still under the floor', 'alpha', ask());
  await is('and a conversation that left it can come back', 'alpha', ask(bound));
}

header('a hold reads the usage of the login stored now');
{
  const writeDelta = (at) => writeFile(join(seatsDir, 'delta.json'), JSON.stringify({
    alias: 'delta', accessToken: 'codex-at-delta', refreshToken: 'codex-rt-delta', expiresAt: LATER, grantedAt: at,
    idToken: idTokenFor('delta'),
  }));
  await writeDelta(grantedAt);
  await backend.getCodexModelSlugs(await accounts.loadCodexAccount('delta'));
  usage.recordCodexUsage('delta', {
    primary: { usedPercent: 95, windowMinutes: WEEK, resetAt: IN_FIVE_DAYS }, secondary: null,
    limitReached: null, observedAt: Date.now(), source: 'headers',
  }, undefined, `acct-delta@${grantedAt}`);
  reading('alpha', 95);
  await is('a login at its floor is held', '429', ask());
  await writeDelta(grantedAt + 60_000);
  await is('a new login under the name is not held by the old one\'s reading', 'delta', ask());
}

header('a sole seat held at the floor is not asked');
{
  for (const alias of ['bravo', 'charlie', 'delta']) check(`${alias} is paused`, (await cli('codex', 'pause', alias)).code === 0);
  await is('the only seat is not sent the request', '429', ask());
  for (const alias of ['bravo', 'charlie', 'delta']) await cli('codex', 'resume', alias);
}

header('a pin that reaches its floor while its route is made is passed over');
{
  reading('alpha', 20);
  // A seat whose model list is not read yet: the route reads it, and the stub puts the seat at its floor then.
  await writeFile(join(seatsDir, 'echo.json'), JSON.stringify({
    alias: 'echo', accessToken: 'codex-at-echo', refreshToken: 'codex-rt-echo', expiresAt: LATER, grantedAt,
    idToken: idTokenFor('echo'),
  }));
  let listed = false;
  state.onModels = (alias) => { if (alias === 'echo') { listed = true; reading('echo', 95); } };
  process.env.DARIO_CODEX_ACCOUNT = 'echo';
  const got = await ask();
  state.onModels = null;
  check('the pin\'s list was read while its route was made', listed);
  check('the pool serves instead', last.status === 200 && got !== '' && !got.includes('echo'), got);
  const lead = async () => (await (await fetch(`${base}/usage`, { headers: auth })).json()).summary?.codex?.lead;
  const held = await lead();
  check('the usage report does not name the held pin as the lead', held !== 'echo' && held != null, String(held));
  process.env.DARIO_CODEX_ACCOUNT = 'alpha';
  const open = await lead();
  check('a pin that is not held still leads', open === 'alpha', String(open));
  delete process.env.DARIO_CODEX_ACCOUNT;
  await rm(join(seatsDir, 'echo.json'));
}

header('a seat that declines while the others are held does not cool the whole pool');
{
  reading('alpha', 20);
  reading('charlie', 95);
  reading('delta', 95);
  state.decline.add('alpha');
  await is('the 429 goes back to the client', '429 alpha', ask());
  // The decline is filed just after the answer; a later request sees whatever it wrote.
  await new Promise((r) => setTimeout(r, 500));
  reading('charlie', 95, { resetAt: Date.now() - 1000 });
  await is('a seat whose window resets serves at once', 'charlie', ask());
  await is('as it does a Claude request that falls back', 'charlie', ask(opening(), { model: 'claude-sonnet-5' }));
  state.decline.clear();
}

await backend._codexBackgroundListReadsSettled();
check('every request went to a local stub', outbound.length === 0, outbound.join(', '));
codexStub.close();
await rm(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
