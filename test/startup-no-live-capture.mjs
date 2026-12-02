// Startup under --no-live-capture with a fresh live cache on disk. Template
// loading has already picked that cache, and the flag only skips the
// background refresh, so startup must say the refresh is skipped and never
// that the bundled template is in use.
//
// Drives a real startProxy() in a throwaway home; no upstream is reached.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from './helpers/free-port.mjs';

const home = mkdtempSync(join(tmpdir(), 'dario-startup-no-live-capture-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
delete process.env.DARIO_ADMIN;

let pass = 0, fail = 0;
function check(label, cond) {
  if (cond) { console.log(`  ✅ ${label}`); pass++; }
  else { console.log(`  ❌ ${label}`); fail++; }
}

const HOUR = 3_600_000;
const dario = join(home, '.dario');
mkdirSync(dario, { recursive: true });
writeFileSync(join(dario, 'credentials.json'), JSON.stringify({
  claudeAiOauth: {
    accessToken: 'access-test', refreshToken: 'refresh-test', expiresAt: Date.now() + 8 * HOUR,
    scopes: ['user:inference', 'user:profile'], grantedAt: Date.now() - HOUR,
  },
}), { mode: 0o600 });

// A fresh live capture: the bundle's shape, written now as a live cache, so
// it is newer than the bundle and loads in its place.
const bundle = JSON.parse(readFileSync(new URL('../src/cc-template-data.json', import.meta.url), 'utf8'));
const live = { ...bundle, _source: 'live', _captured: new Date().toISOString() };
delete live._capturedVersion;
delete live._supportedMaxTested;
const livePath = join(dario, 'cc-template.live.json');
writeFileSync(livePath, JSON.stringify(live));
// The suite runner points every file at its own cache path; this file's
// cache is the fixture.
process.env.DARIO_LIVE_TEMPLATE_CACHE = livePath;

// No host but the proxy's own is reached: startup work that uses global
// fetch (the login account's profile read) gets a 404 here, and every such
// call is recorded.
const outside = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (new URL(url).hostname === '127.0.0.1') return realFetch(input, init);
  outside.push(new URL(url).origin);
  return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
};

const logs = [];
const consoleLog = console.log;
console.log = (...args) => { logs.push(args.join(' ')); consoleLog(...args); };

const { startProxy } = await import('../dist/proxy.js');
const port = await freePort();
await startProxy({ port, host: '127.0.0.1', noLiveCapture: true, fetchImpl: (u, i) => globalThis.fetch(u, i) });

console.log = consoleLog;
const templateLine = logs.find((l) => l.startsWith('[dario] template: '));
check('the live cache is the template in use', typeof templateLine === 'string' && templateLine.startsWith('[dario] template: live capture'));
check('startup says the background refresh is skipped',
  logs.includes('[dario] --no-live-capture: background live fingerprint refresh skipped.'));
check('startup never says the bundled template is in use', !logs.some((l) => l.includes('using bundled template')));
console.log(`  (outside hosts answered by the stub: ${[...new Set(outside)].join(', ') || 'none'})`);

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
