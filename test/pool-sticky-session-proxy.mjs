#!/usr/bin/env node
/**
 * test/pool-sticky-session-proxy.mjs
 *
 * Two Claude Code sessions whose first user message opens with the same
 * <system-reminder> block each get a seat binding of their own (dario#2226).
 *
 * The proxy keyed a conversation's binding on the first text block of its
 * first user message. For Claude Code with a global CLAUDE.md that block is
 * the reminder holding the file, the same bytes in every session, so every
 * session followed one binding and a new one never reached the seat the
 * strategy would pick. The key is now the session id Claude Code sends in
 * metadata.user_id. A chat/completions request that names a session there
 * is keyed on it too: its translation to a Messages request has no metadata.
 *
 * A real proxy on a HOME of its own with two seats; fetchImpl stands in for
 * Anthropic and reports the seat that served the first session as the fuller
 * one. No network, no OAuth.
 */
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ` :: ${detail}` : ''}`); fail++; }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const home = await mkdtemp(join(tmpdir(), 'dario-sticky-session-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
for (const name of ['DARIO_API_KEY', 'ANTHROPIC_UPSTREAM_API_KEY', 'DARIO_CREDITS_API_KEY', 'DARIO_CLAUDE_CODE_ONLY',
  'DARIO_POOL_STRATEGY', 'DARIO_POOL_FALLBACK', 'DARIO_CODEX_BASE_URL']) delete process.env[name];

await mkdir(join(home, '.dario', 'accounts'), { recursive: true });
for (const alias of ['a', 'b']) {
  await writeFile(join(home, '.dario', 'accounts', `${alias}.json`), JSON.stringify({
    alias, accessToken: `${alias}-token`, refreshToken: `${alias}-refresh`,
    expiresAt: Date.now() + 6 * 3_600_000, scopes: ['user:inference'],
    deviceId: `dev-${alias}`, accountUuid: `uuid-${alias}`,
  }));
}

const headersOf = (init) => {
  const h = init?.headers;
  const pairs = Array.isArray(h) ? h : h instanceof Headers ? [...h.entries()] : Object.entries(h ?? {});
  return Object.fromEntries(pairs.map(([k, val]) => [String(k).toLowerCase(), String(val)]));
};
const textOf = (init) => (typeof init?.body === 'string' ? init.body : init?.body ? Buffer.from(init.body).toString() : '');

// Which seat each test request went out on, by the marker in its prompt.
const servedBy = new Map();
// The seat that served the first session; from then on its reading is the fuller one.
let fuller = null;
// A 7-day reading the test sets for a seat, over the one above.
const reading = {};
const reset = Math.floor(Date.now() / 1000) + 3600;
const fetchImpl = async (url, init) => {
  const target = String(url);
  if (target.includes('/v1/models')) {
    return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5', type: 'model' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  if (!target.includes('/v1/messages')) return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  const seat = (headersOf(init).authorization ?? '').includes('a-token') ? 'a' : 'b';
  // A later turn repeats the first prompt: the last marker names the request.
  const marker = [...textOf(init).matchAll(/marker-[a-z0-9-]+/g)].at(-1)?.[0];
  if (marker) {
    servedBy.set(marker, seat);
    fuller ??= seat;
  }
  return new Response(JSON.stringify({
    id: 'msg_sticky', type: 'message', role: 'assistant', model: 'claude-sonnet-5',
    content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  }), { status: 200, headers: {
    'content-type': 'application/json',
    'anthropic-ratelimit-unified-status': 'allowed',
    'anthropic-ratelimit-unified-5h-utilization': '0.05',
    'anthropic-ratelimit-unified-7d-utilization': reading[seat] ?? (seat === fuller ? '0.60' : '0.10'),
    'anthropic-ratelimit-unified-representative-claim': 'seven_day',
    'anthropic-ratelimit-unified-reset': String(reset),
  } });
};

const { startProxy } = await import('../dist/proxy.js');
const port = await freePort();
await startProxy({ host: '127.0.0.1', port, noLiveCapture: true, poolStrategy: 'headroom', fetchImpl });
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 50; i++) {
  try { await fetch(`${base}/health`); break; } catch { await sleep(100); }
}

// A Claude Code main-loop request: the billing line and the CLI opener in
// system, the session id in metadata.user_id, and a first user message that
// opens with the reminder every session shares.
const REMINDER = '<system-reminder>\nAs you answer the user\'s questions, you can use the following context:\n# claudeMd\nthe same global CLAUDE.md in every session\n</system-reminder>';
const ccRequest = (sessionId, prompt, later = []) => ({
  model: 'claude-sonnet-5', max_tokens: 16,
  system: [
    { type: 'text', text: 'x-anthropic-billing-header: cc_version=2.1.358.000; cc_entrypoint=cli;' },
    { type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." },
  ],
  metadata: { user_id: JSON.stringify({ device_id: 'client-device', account_uuid: 'client-account', session_id: sessionId }) },
  messages: [{ role: 'user', content: [{ type: 'text', text: REMINDER }, { type: 'text', text: prompt }] }, ...later],
});
const send = async (body, path = '/v1/messages') => {
  const res = await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text };
};
const turnTwo = (marker) => [{ role: 'assistant', content: 'ok' }, { role: 'user', content: `go on ${marker}` }];

const one = await send(ccRequest('session-one', 'fix the failing test marker-one-1'));
check('session one is served', one.status === 200 && servedBy.has('marker-one-1'), `${one.status} ${one.text.slice(0, 200)}`);
const first = servedBy.get('marker-one-1');
const other = first === 'a' ? 'b' : 'a';

const two = await send(ccRequest('session-two', 'write the release notes marker-two-1'));
check('session two is served', two.status === 200 && servedBy.has('marker-two-1'), `${two.status} ${two.text.slice(0, 200)}`);
check('session two, with the same first text block, goes to the seat with more headroom',
  servedBy.get('marker-two-1') === other, `one on ${first}, two on ${servedBy.get('marker-two-1')}`);

const oneAgain = await send(ccRequest('session-one', 'fix the failing test marker-one-1', turnTwo('marker-one-2')));
check('session one stays on its seat for its next turn', oneAgain.status === 200 && servedBy.get('marker-one-2') === first,
  `${oneAgain.status} ${servedBy.get('marker-one-2')}`);
const twoAgain = await send(ccRequest('session-two', 'write the release notes marker-two-1', turnTwo('marker-two-2')));
check('session two stays on its own', twoAgain.status === 200 && servedBy.get('marker-two-2') === other,
  `${twoAgain.status} ${servedBy.get('marker-two-2')}`);

// chat/completions: two sessions with the same opening message. The pool
// now reads `first` at 60% and `other` at 10%, so the first chat session
// binds `other`; that seat then reports 85%, and a new session belongs on `first`.
const chatRequest = (sessionId, later = []) => ({
  model: 'claude-sonnet-5', max_tokens: 16,
  metadata: { user_id: JSON.stringify({ device_id: 'client-device', account_uuid: 'client-account', session_id: sessionId }) },
  messages: [{ role: 'user', content: 'the same opening for both chat sessions marker-chat' }, ...later],
});
reading[other] = '0.85';
const chatOne = await send(chatRequest('chat-one'), '/v1/chat/completions');
check('chat session one is served by the seat with more headroom', chatOne.status === 200 && servedBy.get('marker-chat') === other,
  `${chatOne.status} ${servedBy.get('marker-chat')} ${chatOne.text.slice(0, 200)}`);
const chatTwo = await send(chatRequest('chat-two'), '/v1/chat/completions');
check('chat session two, with the same opening, goes to the seat that now has more headroom',
  chatTwo.status === 200 && servedBy.get('marker-chat') === first, `${chatTwo.status} ${servedBy.get('marker-chat')}`);
const chatOneAgain = await send(chatRequest('chat-one', turnTwo('marker-chat-2')), '/v1/chat/completions');
check('chat session one stays on its seat for its next turn', chatOneAgain.status === 200 && servedBy.get('marker-chat-2') === other,
  `${chatOneAgain.status} ${servedBy.get('marker-chat-2')}`);

console.log(`\npool-sticky-session-proxy: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
