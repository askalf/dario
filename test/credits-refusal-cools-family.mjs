#!/usr/bin/env node
// A 429 that asks for usage credits rests the model family, not the seat.
//
// A Pro seat has no Fable allowance. With no usage credits on the account,
// Anthropic refuses Fable with a 429 ("Usage credits are required for this
// model.") that names no exhausted window, and keeps serving every other
// model. dario cooled the whole seat for a minute on it: the family fallback
// found no seat for Opus, and every Claude request in that minute went to the
// ChatGPT fallback or got a local 429. Read off a live proxy on 2026-12-15.
//
// Hermetic: a mkdtemp'd HOME with one Claude account, ProxyOptions.fetchImpl.

import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';
import { AccountPool, parseRateLimits, isCreditsRefusal, describeCreditsRefusal, isAccountEligible, NON_WINDOW_REJECTION_COOLDOWN_MS } from '../dist/pool.js';

const out = console.log.bind(console);
let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { out(`  OK ${name}`); pass++; }
  else { out(`  FAIL ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`); fail++; }
};
const header = (n) => out(`\n=== ${n} ===`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SECS = Math.floor(Date.now() / 1000);
// The live 429's headers: no utilization, no claim, a reset at the turn of the month.
const CREDITS_429 = {
  'anthropic-ratelimit-unified-credits-can-purchase': 'true',
  'anthropic-ratelimit-unified-credits-exhausted-included': 'false',
  'anthropic-ratelimit-unified-credits-has-payment-method': 'true',
  'anthropic-ratelimit-unified-overage-disabled-reason': 'out_of_credits',
  'anthropic-ratelimit-unified-reset': String(SECS + 16 * 24 * 3600),
  'x-should-retry': 'false',
};
// The same seat's answer to another model, seconds before.
const OK_200 = {
  'anthropic-ratelimit-unified-status': 'allowed',
  'anthropic-ratelimit-unified-5h-status': 'allowed',
  'anthropic-ratelimit-unified-5h-utilization': '0.06',
  'anthropic-ratelimit-unified-5h-reset': String(SECS + 3 * 3600),
  'anthropic-ratelimit-unified-7d-status': 'allowed',
  'anthropic-ratelimit-unified-7d-utilization': '0.19',
  'anthropic-ratelimit-unified-7d-reset': String(SECS + 2 * 24 * 3600),
  'anthropic-ratelimit-unified-representative-claim': 'five_hour',
  'anthropic-ratelimit-unified-reset': String(SECS + 3 * 3600),
};
const read = (h, family) => parseRateLimits(new Headers(h), family);
const seat = (pool, alias, extra = {}) => pool.add(alias, { accessToken: `t-${alias}`, refreshToken: `r-${alias}`, expiresAt: Date.now() + 8 * 3_600_000, deviceId: `d-${alias}`, accountUuid: `u-${alias}`, ...extra });

header('which 429 is a credits refusal');
{
  check('the live one, for the family it refused', isCreditsRefusal(read(CREDITS_429), 'fable') === true);
  check('not without a family to attribute it to', isCreditsRefusal(read(CREDITS_429), null) === false);
  check('not a 429 without the credits headers', isCreditsRefusal(read({ 'retry-after': '17' }), 'fable') === false);
  check('not one that shows an exhausted window', isCreditsRefusal(read({ ...CREDITS_429, 'anthropic-ratelimit-unified-5h-utilization': '1.02' }), 'fable') === false);
  check('the log line names the family and the minute', describeCreditsRefusal(read(CREDITS_429), 'fable') === 'usage credits are required for fable and the account has none to use; fable cooling 1m on this seat, other families still served', describeCreditsRefusal(read(CREDITS_429), 'fable'));
}

header('the pool: the family rests, the seat serves the others');
{
  const pool = new AccountPool();
  seat(pool, 'pro');
  pool.updateRateLimits('pro', read(OK_200, 'haiku'), 'haiku');
  const before = pool.get('pro').rateLimit;
  check('the first refusal is reported', pool.markRejected('pro', read(CREDITS_429), 'fable') === true);
  check('a second one while it rests is not', pool.markRejected('pro', read(CREDITS_429), 'fable') === false);
  const now = Date.now();
  check('no seat for fable', pool.select('fable') === null && !pool.canServe('fable', now) && pool.familyRateLimited('fable', now));
  check('the seat is picked for opus, and for a model with no family', pool.select('opus')?.alias === 'pro' && pool.select(null)?.alias === 'pro');
  check('its own reading is untouched', pool.get('pro').rateLimit === before && before.util7d === 0.19, pool.get('pro').rateLimit);
  check('the 429s are counted', pool.get('pro').rejectedCount === 2);
  const until = pool.parkedUntil(now, 'fable');
  check('a fable request is told to wait a minute, not until the stated reset', until !== null && until - now > 55_000 && until - now <= NON_WINDOW_REJECTION_COOLDOWN_MS, until - now);
  check('nothing else is told to wait', pool.parkedUntil(now, 'opus') === null && pool.parkedUntil(now) === null && pool.parkedCount(now) === 0);
  check('fable may be asked for again after it', pool.canServe('fable', until + 1));
  pool.updateRateLimits('pro', read(OK_200, 'opus'), 'opus');
  check('an opus answer does not lift it', !pool.canServe('fable', now));
  seat(pool, 'pro');
  check('a token refresh does not lift it', !pool.canServe('fable', now));
  pool.updateRateLimits('pro', read(OK_200, 'fable'), 'fable');
  check('a fable answer does', pool.canServe('fable', now));
}

header('the pool: what stays as it was');
{
  const pool = new AccountPool();
  seat(pool, 'a');
  seat(pool, 'b');
  pool.markRejected('a', read({ ...CREDITS_429, 'retry-after': '17' }), 'fable');
  const left = pool.get('a').familyCooldowns.fable - Date.now();
  check('a stated retry-after is honoured', left > 12_000 && left <= 17_000, left);
  check('a peer is still tried for fable', pool.select('fable')?.alias === 'b' && pool.selectExcluding(new Set(['b']), 'fable') === null);
  pool.markRejected('b', read({ 'retry-after': '17' }), 'fable');
  check('any other 429 without a window still rests the whole seat', !isAccountEligible(pool.get('b'), Date.now(), 'opus') && !isAccountEligible(pool.get('b')));
  seat(pool, 'a', { grantedAt: Date.now() });
  check('a new sign-in under the alias starts clean', pool.select('fable')?.alias === 'a');
  const both = new AccountPool();
  seat(both, 'pro');
  both.markRejected('pro', read(CREDITS_429), 'fable');
  both.markRejected('pro', read({ 'retry-after': '17' }), 'opus');
  const waits = ['fable', 'opus'].map((family) => both.parkedUntil(Date.now(), family) - Date.now());
  check('a seat held by both limits states the later end', waits[0] > 50_000 && waits[1] > 0 && waits[1] <= 17_000, waits);
  const floored = new AccountPool('headroom', 0.1);
  seat(floored, 'pro');
  floored.markRejected('pro', read(CREDITS_429), 'fable');
  floored.updateRateLimits('pro', read({ ...OK_200, 'anthropic-ratelimit-unified-5h-utilization': '0.95' }), 'opus');
  const floor = ['fable', 'opus'].map((family) => floored.parkedUntil(Date.now(), family));
  check('a headroom floor that ends later is the one stated', floor[0] === (SECS + 3 * 3600) * 1000 && floor[1] === floor[0], floor);
}

// ── the real proxy, one Pro seat ───────────────────────────────────────
const tmpHome = await mkdtemp(join(tmpdir(), 'dario-credits-refusal-'));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;
for (const k of ['DARIO_API_KEY', 'DARIO_POOL_FALLBACK', 'DARIO_FAMILY_FALLBACK', 'DARIO_CODEX_BASE_URL']) delete process.env[k];
await mkdir(join(tmpHome, '.dario', 'accounts'), { recursive: true });
await writeFile(join(tmpHome, '.dario', 'accounts', 'pro.json'), JSON.stringify({
  alias: 'pro', accessToken: 'pro-token', refreshToken: 'pro-refresh', expiresAt: Date.now() + 6 * 3_600_000,
  scopes: ['user:inference'], deviceId: 'dev-pro', accountUuid: 'uuid-pro',
}));
const sent = [];
const fetchImpl = async (url, init) => {
  if (String(url).includes('/v1/models')) {
    return new Response(JSON.stringify({ data: ['claude-fable-5-2', 'claude-opus-5-5', 'claude-haiku-5-5'].map((id) => ({ id, type: 'model' })) }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const { model } = JSON.parse(Buffer.from(init.body).toString());
  sent.push(model);
  return /fable|opus-4-8/.test(model)
    ? new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Usage credits are required for this model.', details: { error_code: 'credits_required' } } }), { status: 429, headers: { 'content-type': 'application/json', ...CREDITS_429 } })
    : new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 3, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json', ...OK_200 } });
};
const log = [];
for (const m of ['log', 'error', 'warn']) console[m] = (...a) => { log.push(a.map(String).join(' ')); };
const { startProxy } = await import('../dist/proxy.js');
const start = async (opts) => {
  const port = await freePort();
  await startProxy({ host: '127.0.0.1', port, pacingMinMs: 0, fetchImpl, ...opts, noLiveCapture: true });
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); } }
  return async (model, path = '/v1/messages') => {
    const from = sent.length;
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] }) });
    return { status: r.status, marker: r.headers.get('x-dario-family-fallback'), model: (await r.json()).model, sent: sent.slice(from) };
  };
};

header('the proxy with a family fallback: Fable is served as Opus on the same seat');
{
  const ask = await start({ familyFallback: 'fable=claude-opus-5-5' });
  const first = await ask('claude-fable-5-2');
  check('the refused request itself', first.status === 200 && first.model === 'claude-opus-5-5' && first.marker === 'claude-fable-5-2' && first.sent.join() === 'claude-fable-5-2,claude-opus-5-5', first);
  check('the log says why, and that the seat serves on', log.some((l) => l.includes('on account "pro": usage credits are required for fable')), log.slice(-5));
  const second = await ask('claude-fable-5-2');
  check('the next one without asking for Fable again', second.status === 200 && second.marker === 'claude-fable-5-2' && second.sent.join() === 'claude-opus-5-5', second);
}

header('the proxy without one: only Fable is refused');
{
  const ask = await start({});
  const fable = await ask('claude-fable-5-2');
  check('Fable gets its 429', fable.status === 429, fable);
  const haiku = await ask('claude-haiku-5-5');
  check('Haiku is served by the seat right after', haiku.status === 200 && haiku.sent.join() === 'claude-haiku-5-5', haiku);
}

header('the model that goes out is the one that rests, not the one the client named');
{
  const ask = await start({ model: 'claude-fable-5-2', fastModel: 'claude-haiku-5-5' });
  const first = await ask('claude-sonnet-5-5');
  check('a forced --model=fable is refused upstream once', first.status === 429 && first.sent.join() === 'claude-fable-5-2', first);
  const second = await ask('claude-sonnet-5-5');
  check('the next request under it is answered locally', second.status === 429 && second.sent.length === 0, second);
  const fast = await ask('claude-haiku-5-5');
  check('a request --fast-model takes is still served', fast.status === 200 && fast.sent.join() === 'claude-haiku-5-5', fast);
  const askPlain = await start({});
  const mapped = [await askPlain('gpt-5.4', '/v1/chat/completions'), await askPlain('gpt-5.4', '/v1/chat/completions')];
  check('an OpenAI name mapped to a Claude model rests that model\'s family', mapped[0].sent.join() === 'claude-opus-4-8' && mapped[1].status === 429 && mapped[1].sent.length === 0, mapped);
}

out(`\ncredits-refusal-cools-family: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
