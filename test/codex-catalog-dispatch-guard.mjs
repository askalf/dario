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
let catalogs = { alpha: ['gpt-main', 'gpt-review'], bravo: ['gpt-main', 'gpt-review'] };
const stub = createServer(async (req, res) => {
  if (req.url.startsWith('/models')) {
    const alias = req.headers.authorization?.includes('bravo') ? 'bravo' : 'alpha';
    res.end(JSON.stringify({ models: catalogs[alias].map((slug) => ({ slug })) }));
    return;
  }
  if (!req.url.startsWith('/responses')) { res.writeHead(404).end(); return; }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { model, reasoning } = JSON.parse(Buffer.concat(chunks).toString());
  const auth = req.headers.authorization;
  seen.push({ auth, model, effort: reasoning?.effort });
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
const outbound = refuseOutboundFetch();
const { createKey, writeKeysFile } = await import('../dist/keys.js');
const { startProxy } = await import('../dist/proxy.js');
const accounts = await import('../dist/codex-accounts.js');
const backend = await import('../dist/codex-backend.js');
const keys = { version: 1, keys: [] };
const mainOnly = createKey(keys, 'main-only', { models: ['gpt-main'] }).secret;
const requestedOnly = createKey(keys, 'requested-only', { models: ['gpt-main', 'gpt-review:high'] }).secret;
const literalOnly = createKey(keys, 'literal-only', { models: ['gpt-main:high'] }).secret;
const both = createKey(keys, 'both', { models: ['gpt-main', 'gpt-review', 'gpt-review:high'] }).secret;
writeKeysFile(join(home, '.dario', 'keys.json'), keys);
const port = await freePort();
await startProxy({ port, host: '127.0.0.1', noLiveCapture: true, fetchImpl: fetch });
const request = async (key, compare, content, model = 'gpt-main') => {
  const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST', signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`,
      ...(compare ? { 'x-dario-compare': compare } : {}) },
    body: JSON.stringify({ model, reasoning_effort: 'low', messages: [{ role: 'user', content }] }),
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
  check('all requests stayed offline', outbound, []);
} finally {
  stub.close();
  await rm(home, { recursive: true, force: true });
}
process.exit(failures ? 1 : 0);
