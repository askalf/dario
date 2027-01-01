import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { freePort } from './helpers/free-port.mjs';
import { isolateProxyEnv, refuseOutboundFetch } from './helpers/offline-proxy.mjs';

isolateProxyEnv();
const home = await mkdtemp(join(tmpdir(), 'dario-dispatch-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
const expiresAt = Date.now() + 3_600_000;
const dir = join(home, '.dario', 'codex-accounts');
await mkdir(dir, { recursive: true });
const seat = (alias, grantedAt = 1) => ({ alias, grantedAt, expiresAt,
  accessToken: `stub-${alias}-${grantedAt}`, refreshToken: `refresh-${alias}-${grantedAt}` });
const save = (alias, grantedAt) => writeFile(join(dir, `${alias}.json`), JSON.stringify(seat(alias, grantedAt)));
await save('alpha');
await save('bravo');

const seen = [];
let onAlphaDecline;
let onCatalog;
let onRefresh;
let rejectAlphaAuth = false;
let metered = 0;
const catalogReads = [];
let catalogs = { alpha: ['gpt-main', 'gpt-review'], bravo: ['gpt-main', 'gpt-review'] };
const stub = createServer(async (req, res) => {
  if (req.url.startsWith('/api-key-backend')) {
    metered++;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    return;
  }
  if (req.url.startsWith('/oauth/token')) {
    await onRefresh?.();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ access_token: 'stub-alpha-refreshed', refresh_token: 'refresh-alpha-refreshed', expires_in: 3600 }));
    return;
  }
  if (req.url.startsWith('/models')) {
    const alias = req.headers.authorization?.includes('bravo') ? 'bravo' : 'alpha';
    const models = catalogs[alias].map((slug) => ({ slug }));
    catalogReads.push(alias);
    const result = await onCatalog?.(alias);
    if (result === 500) { res.writeHead(500).end(); return; }
    res.end(JSON.stringify(result === 'malformed' ? {} : { models }));
    return;
  }
  if (!req.url.startsWith('/responses')) { res.writeHead(404).end(); return; }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { model, reasoning } = JSON.parse(Buffer.concat(chunks).toString());
  const auth = req.headers.authorization;
  seen.push({ auth, model, effort: reasoning?.effort });
  if (rejectAlphaAuth && auth === 'Bearer stub-alpha-1') {
    res.writeHead(401).end('{}');
    return;
  }
  if (onAlphaDecline && auth === 'Bearer stub-alpha-1') {
    await onAlphaDecline();
    res.writeHead(429, { 'Retry-After': '30' }).end('{}');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end('data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed","response":{"id":"resp_mock","usage":{}}}\n\n');
});
const upstreamPort = await freePort();
await new Promise((resolve) => stub.listen(upstreamPort, '127.0.0.1', resolve));
process.env.DARIO_CODEX_BASE_URL = `http://127.0.0.1:${upstreamPort}`;
process.env.DARIO_CODEX_TOKEN_URL = `http://127.0.0.1:${upstreamPort}/oauth/token`;
const backends = join(home, '.dario', 'backends');
await mkdir(backends);
await writeFile(join(backends, 'openai.json'), JSON.stringify({
  provider: 'openai', name: 'openai', apiKey: 'stub-api-key',
  baseUrl: `http://127.0.0.1:${upstreamPort}/api-key-backend`,
}));
const outbound = refuseOutboundFetch();
const { createKey, writeKeysFile } = await import('../dist/keys.js');
const { startProxy } = await import('../dist/proxy.js');
const accounts = await import('../dist/codex-accounts.js');
const backend = await import('../dist/codex-backend.js');
const keys = { version: 1, keys: [] };
const mainOnly = createKey(keys, 'main-only', { models: ['gpt-main'] }).secret;
const requestedOnly = createKey(keys, 'requested-only', { models: ['gpt-main', 'gpt-review:high'] }).secret;
const explicitMetered = createKey(keys, 'explicit-metered', { models: ['openai:gpt-review'] }).secret;
const literalOnly = createKey(keys, 'literal-only', { models: ['gpt-main:high'] }).secret;
const unrestricted = createKey(keys, 'unrestricted', {}).secret;
const both = createKey(keys, 'both', { models: ['gpt-main', 'gpt-review', 'gpt-review:high'] }).secret;
writeKeysFile(join(home, '.dario', 'keys.json'), keys);
const port = await freePort();
await startProxy({ port, host: '127.0.0.1', noLiveCapture: true, fetchImpl: fetch });
const request = async (key, compare, content, model = 'gpt-main', effort = 'low', native = false) => {
  const response = await fetch(`http://127.0.0.1:${port}${native ? '/v1/responses' : '/v1/chat/completions'}`, {
    method: 'POST', signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`,
      ...(compare ? { 'x-dario-compare': compare } : {}) },
    body: JSON.stringify(native
      ? { model, input: content, stream: true, store: false }
      : { model, reasoning_effort: effort ?? undefined, messages: [{ role: 'user', content }] }),
  });
  await response.text();
  return response.status;
};
let failures = 0;
const check = (label, actual, expected) => {
  try { assert.deepEqual(actual, expected); console.log(`ok ${label}`); }
  catch (error) { failures++; console.error(`FAIL ${label}: ${error.message}`); }
};
const compareFiles = join(home, '.dario', 'compare');
const waitComparison = async (count) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    const files = await readdir(compareFiles).catch(() => []);
    if (files.length >= count) return;
    await delay(10);
  }
  throw new Error('comparison record was not written');
};
try {
  check('an out-of-policy comparison preserves primary success', await request(mainOnly, 'gpt-review', 'blocked comparison'), 200);
  await waitComparison(1);
  check('the denied requested target sent no comparison', seen.splice(0).map(({ model }) => model), ['gpt-main']);

  check('a denied resolved target preserves primary success', await request(requestedOnly, 'gpt-review:high', 'blocked wire name'), 200);
  await waitComparison(2);
  check('the denied resolved target sent no comparison', seen.splice(0).map(({ model }) => model), ['gpt-main']);

  check('an allowed comparison preserves primary success', await request(both, 'gpt-review:high', 'permitted comparison'), 200);
  await waitComparison(3);
  check('chat comparison uses its own effort', seen.find(({ model }) => model === 'gpt-review')?.effort, 'high');
  seen.length = 0;
  const literal = 'gpt-main:high';
  catalogs = { alpha: [literal], bravo: [literal] };
  backend.clearCodexModelCache();
  await backend.getCodexModelSlugs(seat('bravo'));
  onAlphaDecline = async () => {
    catalogs.bravo = ['gpt-main'];
    backend.clearCodexModelCache();
    await backend.getCodexModelSlugs(seat('bravo'));
  };
  check('a wire model that became disallowed is refused locally', await request(literalOnly, null, 'changed catalog', literal), 429);
  check('the request was never forwarded under the denied model', seen.splice(0).map(({ model }) => model), [literal]);
  accounts._resetCodexPoolForTest();
  backend.clearCodexModelCache();
  catalogs = { alpha: ['gpt-main'], bravo: ['gpt-main'] };
  onAlphaDecline = () => save('bravo', 2);
  const changedGrantStatus = await request(mainOnly, null, 'changed grant');
  check('a changed retry identity is refused locally', [429, 503].includes(changedGrantStatus), true);
  check('no replacement or outdated login received the request', seen.map(({ auth }) => auth), ['Bearer stub-alpha-1']);
  onAlphaDecline = undefined;
  accounts._resetCodexPoolForTest();
  backend.clearCodexModelCache();
  seen.length = 0;
  await save('alpha');
  await save('bravo');

  check('chat accepts a model effort suffix', await request(literalOnly, null, 'chat effort', literal, null), 200);
  check('the chat suffix reaches the backend as reasoning effort', seen.at(-1)?.effort, 'high');
  await request(literalOnly, null, 'chat explicit effort', literal, 'low');
  check('an explicit chat effort wins over a suffix', seen.at(-1)?.effort, 'low');

  catalogs.bravo = ['gpt-review'];
  backend.clearCodexModelCache();
  process.env.DARIO_CODEX_ACCOUNT = 'alpha';
  seen.length = 0;
  check('a model listed only by a peer is refused under the pin', await request(both, null, 'pin no fit', 'gpt-review'), 400);
  check('a pin mismatch calls no provider', [seen.length, metered], [0, 0]);
  delete process.env.DARIO_CODEX_ACCOUNT;

  backend.clearCodexModelCache();
  catalogs.bravo = ['gpt-main'];
  accounts.noteCodexDecline('alpha', 60_000);
  catalogReads.length = 0;
  check('a cooling seat is read before deciding ownership', await request(both, null, 'cold cooldown', 'gpt-review'), 200);
  check('the verified negative goes to metered without a model call to the cooling seat',
    [seen.length, metered, catalogReads.includes('alpha')], [0, 1, true]);
  catalogReads.length = 0;
  check('an explicitly requested metered route still accepts the request', await request(
    explicitMetered, null, 'explicit meter with cool seat', 'openai:gpt-review',
  ), 200);
  check('explicit meter skips catalog reads', [metered, catalogReads], [2, []]);
  metered = 0;
  process.env.DARIO_CODEX_ACCOUNT = 'alpha';
  catalogs.bravo = ['gpt-review'];
  backend.clearCodexModelCache();
  onCatalog = (alias) => alias === 'alpha' ? 500 : undefined;
  check('an unavailable pin catalog returns 503 before any model call', await request(both, null, 'pin unknown', 'gpt-review'), 503);
  check('pin uncertainty calls no provider', [seen.length, metered], [0, 0]);
  delete process.env.DARIO_CODEX_ACCOUNT;
  accounts.clearCodexDecline('alpha');
  catalogs.bravo = ['gpt-main'];

  onCatalog = undefined;
  backend.clearCodexModelCache();
  catalogs.alpha = ['gpt-main'];
  process.env.DARIO_CODEX_ACCOUNT = 'alpha';
  accounts.noteCodexDecline('alpha', 60_000);
  check('a cooling pin can forward directly if its own list fits', await request(both, null, 'live cooling pin'), 200);
  check('the pinned seat received the request', seen.pop()?.auth, 'Bearer stub-alpha-1');
  delete process.env.DARIO_CODEX_ACCOUNT;
  await rm(join(dir, 'bravo.json'));
  accounts.noteCodexDecline('alpha', 60_000);
  check('a cooling sole seat can forward when no provider fallback is armed',
    await request(both, null, 'live cooling sole seat'), 200);
  check('the sole seat received the request', seen.pop()?.auth, 'Bearer stub-alpha-1');
  await save('bravo');

  backend.clearCodexModelCache();
  onCatalog = (alias) => alias === 'alpha' ? 'malformed' : undefined;
  check('a malformed cold catalog is not evidence of a verified negative', await request(both, null, 'malformed catalog', 'gpt-review'), 503);
  check('malformed catalog does not allow metered dispatch', metered, 0);

  onCatalog = undefined;
  backend.clearCodexModelCache();
  catalogs.alpha = ['gpt-review'];
  await backend.getCodexModelSlugs(seat('alpha'));
  await backend.getCodexModelSlugs(seat('bravo'));
  const now = Date.now;
  Date.now = () => now() + 11 * 60_000;
  onCatalog = (alias) => alias === 'alpha' ? 500 : undefined;
  accounts.noteCodexDecline('alpha', 60_000);
  try {
    check('a same-login stale positive retains subscription ownership while cooling',
      await request(both, null, 'stale positive while cooling', 'gpt-review'), 429);
    check('a same-login stale negative lets unrelated metered traffic through',
      await request(unrestricted, null, 'stale negative after catalog outage', 'gpt-4o'), 200);
    check('only the unrelated request reached the meter', [seen.length, metered], [0, 1]);
  } finally {
    Date.now = now;
    accounts.clearCodexDecline('alpha');
    metered = 0;
    catalogs.alpha = ['gpt-main'];
  }

  backend.clearCodexModelCache();
  onCatalog = async (alias) => {
    if (alias !== 'alpha') return;
    onCatalog = undefined;
    await save('alpha', 2);
    catalogs.alpha = ['gpt-review'];
  };
  check('negative catalog snapshot is rechecked after the login changes', await request(both, null, 'negative grant race', 'gpt-review'), 200);
  check('the new login handles the request without reaching the meter', [seen.at(-1)?.auth, metered], ['Bearer stub-alpha-2', 0]);

  backend.clearCodexModelCache();
  seen.length = 0;
  const legacy = (number) => ({
    alias: 'alpha', expiresAt, accessToken: `stub-alpha-${number}`, refreshToken: `refresh-alpha-${number}`,
  });
  await writeFile(join(dir, 'alpha.json'), JSON.stringify(legacy(7)));
  await backend.getCodexModelSlugs(legacy(7));
  await writeFile(join(dir, 'alpha.json'), JSON.stringify(legacy(8)));
  catalogs.alpha = ['gpt-main'];
  check('an unrelated model follows normal metered routing after a verified negative', await request(both, null, 'new legacy login', 'gpt-review'), 200);
  check('a replacement legacy login does not inherit its predecessor catalog', [seen.length, metered], [0, 1]);

  for (const native of [false, true]) {
    await save('alpha');
    await save('bravo');
    accounts._resetCodexPoolForTest();
    accounts._resetCodexRefreshFailuresForTest();
    backend.clearCodexModelCache();
    rejectAlphaAuth = true;
    onRefresh = () => save('alpha', 2);
    seen.length = 0;
    const shape = native ? 'Responses' : 'chat';
    check(`${shape}: a replacement login during authentication returns local 503`,
      await request(both, null, `auth changes the login ${shape}`, 'gpt-main', null, native), 503);
    check(`${shape}: only the original login received model input`, seen.map(({ auth }) => auth), ['Bearer stub-alpha-1']);
    await writeFile(join(dir, 'alpha.json'), JSON.stringify({ ...seat('alpha'), grantedAt: undefined }));
    accounts._resetCodexRefreshFailuresForTest();
    backend.clearCodexModelCache();
    seen.length = 0;
    onRefresh = undefined;
    check(`${shape}: a successful locked refresh of an unchanged legacy token pair can retry`,
      await request(both, null, `same legacy login refresh ${shape}`, 'gpt-main', null, native), 200);
    check(`${shape}: the retry only used the credentials committed for the same seat`,
      seen.map(({ auth }) => auth), ['Bearer stub-alpha-1', 'Bearer stub-alpha-refreshed']);
    rejectAlphaAuth = false;
  }
  accounts._resetCodexPoolForTest();
  backend.clearCodexModelCache();
  catalogs = { alpha: [literal], bravo: ['gpt-main'] };
  await save('alpha');
  await backend.getCodexModelSlugs(seat('bravo'));
  onAlphaDecline = async () => {};
  seen.length = 0;
  check('a refusal does not widen eligibility from a literal to a base slug', await request(literalOnly, null, 'no wider retry', literal), 429);
  check('the base-only peer did not receive the declined request', seen.map(({ auth }) => auth), ['Bearer stub-alpha-1']);
  for (const warm of [true, false]) {
    await backend._codexBackgroundListReadsSettled();
    accounts._resetCodexPoolForTest();
    backend.clearCodexModelCache();
    await backend.getCodexModelSlugs(seat('alpha'));
    if (warm) await backend.getCodexModelSlugs(seat('bravo'));
    let releasePeer;
    const pendingPeer = new Promise((resolve) => { releasePeer = resolve; });
    onCatalog = async (alias) => { if (alias === 'bravo' && !warm) await pendingPeer; };
    onAlphaDecline = async () => {
      releasePeer();
      await backend._codexBackgroundListReadsSettled();
    };
    seen.length = 0;
    const temperature = warm ? 'warm' : 'cold';
    check(`a ${temperature} peer can serve the base model after a quota refusal`,
      await request(unrestricted, null, `${temperature} base on decline`, literal, null), 200);
    check(`the ${temperature} peer gets its own model name and effort`,
      seen.map(({ model, effort }) => [model, effort]), [[literal, undefined], ['gpt-main', 'high']]);
  }
  check('all requests stayed offline', outbound, []);
} finally {
  stub.close();
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
process.exit(failures ? 1 : 0);
