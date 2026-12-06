#!/usr/bin/env node
// The Grok account store and its commands: `dario add grok`, `dario grok list`, `dario grok remove`.
// The sign-in runs against a local stub of xAI's device-code and token endpoints. No network, and
// HOME is a temp dir.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './helpers/free-port.mjs';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ' :: ' + String(detail).slice(0, 600) : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, '..', 'dist', 'cli.js');

const PORT = await freePort();
let polls = 0;
let deny = false;
const stub = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const form = Object.fromEntries(new URLSearchParams(raw));
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/oauth2/device/code') {
      polls = 0;
      return send(200, { device_code: 'dev-1', user_code: 'ABCD-EFGH', verification_uri: 'https://example.test/device', interval: 0.05, expires_in: 30 });
    }
    if (req.url === '/oauth2/token' && form.device_code === 'dev-1') {
      polls++;
      if (deny) return send(400, { error: 'access_denied' });
      if (polls < 3) return send(400, { error: 'authorization_pending' });
      return send(200, { access_token: 'grok-at-1', refresh_token: 'grok-rt-1', expires_in: 21600 });
    }
    send(404, {});
  });
});
await new Promise((r) => stub.listen(PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-grok-accounts-'));
process.env.HOME = tmpHome; process.env.USERPROFILE = tmpHome;
process.env.DARIO_GROK_ISSUER = `http://127.0.0.1:${PORT}`;
const runCli = (args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env }, cwd: tmpHome });
  let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
  p.on('close', (code) => resolve({ code, out: o }));
});
const fileOf = (alias) => join(tmpHome, '.dario', 'grok-accounts', `${alias}.json`);

header('dario add grok');
{
  const empty = await runCli(['grok', 'list']);
  check('with nothing stored, the list says so', empty.code === 0 && empty.out.includes('No Grok accounts yet'), empty.out);

  const added = await runCli(['add', 'grok']);
  check('prints the URL and the code to approve', added.out.includes('https://example.test/device') && added.out.includes('ABCD-EFGH'), added.out);
  check('waits through authorization_pending and stores the account under the default name',
    added.code === 0 && polls === 3 && added.out.includes('Added Grok account "grok"'), `${added.code} ${polls} ${added.out}`);
  const stored = JSON.parse(await readFile(fileOf('grok'), 'utf-8'));
  check('the file holds the pair and an expiry about six hours out',
    stored.alias === 'grok' && stored.accessToken === 'grok-at-1' && stored.refreshToken === 'grok-rt-1' && Math.abs(stored.expiresAt - Date.now() - 21_600_000) < 60_000,
    JSON.stringify(Object.keys(stored)));
  if (process.platform !== 'win32') {
    check('the file is readable by its owner only', ((await stat(fileOf('grok'))).mode & 0o777) === 0o600, ((await stat(fileOf('grok'))).mode & 0o777).toString(8));
  }
  check('neither token is printed', !added.out.includes('grok-at-1') && !added.out.includes('grok-rt-1'));

  const twice = await runCli(['add', 'grok']);
  check('a name already stored is refused before any sign-in', twice.code === 1 && twice.out.includes('already exists'), twice.out);
  const named = await runCli(['add', 'xai', 'work']);
  check('and says which account keeps serving when it is not the new one', named.out.includes('Requests keep using "grok"') && added.out.includes('serves it from the next request'), named.out);
  check('`dario add xai NAME` is the same command under a chosen name', named.code === 0 && JSON.parse(await readFile(fileOf('work'), 'utf-8')).alias === 'work', named.out);
  const bad = await runCli(['grok', 'add', '../escape']);
  check('a name that is not a plain file name is refused', bad.code === 1 && bad.out.includes('Usage'), bad.out);

  deny = true;
  const denied = await runCli(['grok', 'add', 'denied']);
  deny = false;
  check('a sign-in refused in the browser stores nothing', denied.code === 1 && denied.out.includes('refused') && !(await readFile(fileOf('denied'), 'utf-8').catch(() => null)), denied.out);
}

header('dario grok list and remove');
{
  const list = await runCli(['grok', 'list']);
  const lines = list.out.split('\n').filter((l) => /token expires in/.test(l));
  check('lists both accounts with the time left on each token', lines.length === 2 && /grok\s+token expires in 3\d\dm/.test(lines[0]) && /work\s+token expires in/.test(lines[1]), list.out);
  check('marks the first by name as the one that serves', lines[0].includes('(serves requests)') && !lines[1].includes('(serves requests)'), list.out);
  const removed = await runCli(['grok', 'remove', 'grok']);
  check('remove deletes the file', removed.code === 0 && !(await readFile(fileOf('grok'), 'utf-8').catch(() => null)), removed.out);
  const missing = await runCli(['grok', 'remove', 'grok']);
  check('removing a name that is not stored fails', missing.code === 1 && missing.out.includes('No Grok account'), missing.out);
}

header('dario proxy --model');
{
  const refused = await runCli(['proxy', '--model=grok:grok-4', `--port=${await freePort()}`]);
  check('a grok: prefix on the server-wide --model is refused at startup', refused.code === 1 && refused.out.includes('--model does not take a grok: or xai: prefix'), `${refused.code} ${refused.out.slice(-300)}`);
}

header('the store');
{
  const { getFreshGrokAccount, loadGrokAccount, isValidGrokAlias, isGrokModel } = await import('../dist/grok-accounts.js');
  const one = await getFreshGrokAccount();
  check('the serving account is the first by name', one?.alias === 'work' && one.accessToken === 'grok-at-1', one?.alias);
  await writeFile(fileOf('aaa'), JSON.stringify({ alias: 'aaa', accessToken: 'x' }));
  check('a file that is not an account record loads as null', (await loadGrokAccount('aaa')) === null);
  check('and, sorting first, leaves no account to serve', (await getFreshGrokAccount()) === null);
  check('alias guard', isValidGrokAlias('work.2') && !isValidGrokAlias('../x') && !isValidGrokAlias('') && !isValidGrokAlias('a/b'));
  check('isGrokModel takes grok-* names only', isGrokModel('grok-4') && isGrokModel('Grok-code-fast-1') && !isGrokModel('grok') && !isGrokModel('gpt-4o') && !isGrokModel('xgrok-4'));
}

console.log(`\n${pass} pass, ${fail} fail`);
stub.close();
process.exit(fail ? 1 : 0);
