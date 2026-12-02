// Startup with a fresh live cache whose capture release differs from the
// installed Claude Code (a confirmed drift), with live capture on and off.
// Template loading has already picked that cache. With live capture on,
// startup forces a background refresh, which launches the binary to capture;
// under --no-live-capture it must say only that the refresh is skipped, never
// that the bundled template is in use, and must launch no capture.
//
// The installed binary is a fake that records every launch, so a version
// probe (`--version`) and a capture attempt (anything else) are told apart.
// Each mode runs a real startProxy() in its own child process and throwaway
// home, removed afterwards; no host but the proxy's own is reached.

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MODE = process.env.DARIO_STARTUP_TEST_MODE;

if (MODE === undefined) {
  // Parent: run both modes and judge what each saw.
  let pass = 0, fail = 0;
  const check = (label, cond) => {
    if (cond) { console.log(`  ✅ ${label}`); pass++; }
    else { console.log(`  ❌ ${label}`); fail++; }
  };
  const run = (mode) => {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      env: { ...process.env, DARIO_STARTUP_TEST_MODE: mode }, encoding: 'utf8', timeout: 60_000,
    });
    const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RESULT '));
    if (!line) console.log(r.stdout, r.stderr);
    return line ? JSON.parse(line.slice(7)) : null;
  };
  const on = run('on');
  const off = run('off');
  check('both startups ran', on !== null && off !== null);
  check('the live cache is the template in use (both)', [on, off].every((r) => r?.templateLine?.startsWith('[dario] template: live capture')));
  check('the version was probed (both)', [on, off].every((r) => r?.versionProbes > 0));
  check('live capture on: startup launched a capture', on?.captures > 0);
  check('--no-live-capture: startup launched no capture', off?.captures === 0);
  check('--no-live-capture: startup says only that the refresh is skipped',
    off?.logs.includes('[dario] --no-live-capture: background live fingerprint refresh skipped.') === true);
  check('neither startup says the bundled template is in use', [on, off].every((r) => r && !r.logs.some((l) => l.includes('using bundled template'))));
  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail === 0 ? 0 : 1);
}

// Child: one startup in a throwaway home.
const home = mkdtempSync(join(tmpdir(), `dario-startup-${MODE}-`));
let result = null;
try {
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  delete process.env.DARIO_ADMIN;

  const HOUR = 3_600_000;
  const dario = join(home, '.dario');
  mkdirSync(dario, { recursive: true });
  writeFileSync(join(dario, 'credentials.json'), JSON.stringify({
    claudeAiOauth: {
      accessToken: 'access-test', refreshToken: 'refresh-test', expiresAt: Date.now() + 8 * HOUR,
      scopes: ['user:inference', 'user:profile'], grantedAt: Date.now() - HOUR,
    },
  }), { mode: 0o600 });

  // A fresh live capture: the bundle's shape at its own label, written now,
  // so it is newer than the bundle and loads in its place.
  const bundle = JSON.parse(readFileSync(new URL('../src/cc-template-data.json', import.meta.url), 'utf8'));
  const live = { ...bundle, _source: 'live', _captured: new Date().toISOString() };
  delete live._capturedVersion;
  delete live._supportedMaxTested;
  const livePath = join(dario, 'cc-template.live.json');
  writeFileSync(livePath, JSON.stringify(live));
  // The suite runner points every file at its own cache path; this file's
  // cache is the fixture.
  process.env.DARIO_LIVE_TEMPLATE_CACHE = livePath;

  // The installed binary: reports a newer release than the cache (so the
  // drift is confirmed) and records each launch, one line of arguments each.
  const record = join(home, 'launches.txt');
  const fake = join(home, 'fake-claude.mjs');
  writeFileSync(fake, [
    "import { appendFileSync } from 'node:fs';",
    'const args = process.argv.slice(2);',
    `appendFileSync(${JSON.stringify(record)}, args.join(' ') + '\\n');`,
    "if (args.includes('--version')) console.log('2.1.999 (Claude Code)');",
    '',
  ].join('\n'));
  let bin;
  if (process.platform === 'win32') {
    bin = join(home, 'claude.cmd');
    writeFileSync(bin, `@"${process.execPath}" "${fake}" %*\r\n`);
  } else {
    bin = join(home, 'claude');
    writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
    chmodSync(bin, 0o755);
  }
  process.env.DARIO_CLAUDE_BIN = bin;

  // No host but the proxy's own is reached: startup work that uses global
  // fetch (the login account's profile read) gets a 404 here.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (new URL(url).hostname === '127.0.0.1') return realFetch(input, init);
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  };

  const logs = [];
  const consoleLog = console.log;
  console.log = (...args) => { logs.push(args.join(' ')); };

  const { freePort } = await import('./helpers/free-port.mjs');
  const { startProxy } = await import('../dist/proxy.js');
  const port = await freePort();
  await startProxy({ port, host: '127.0.0.1', noLiveCapture: MODE === 'off', fetchImpl: (u, i) => globalThis.fetch(u, i) });

  // The refresh is scheduled in the background: wait for a capture launch,
  // or long enough that one would have come.
  const launches = () => (existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter(Boolean) : []);
  const isCapture = (l) => !l.split(' ').includes('--version');
  for (let i = 0; i < 40 && !launches().some(isCapture); i++) await new Promise((r) => setTimeout(r, 100));
  console.log = consoleLog;

  const all = launches();
  result = {
    templateLine: logs.find((l) => l.startsWith('[dario] template: ')) ?? null,
    logs,
    versionProbes: all.filter((l) => !isCapture(l)).length,
    captures: all.filter(isCapture).length,
  };
} finally {
  console.log(`RESULT ${JSON.stringify(result)}`);
  try { rmSync(home, { recursive: true, force: true }); } catch { /* a child still holds a file */ }
}
process.exit(0);
