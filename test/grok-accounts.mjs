#!/usr/bin/env node
// The Grok account store and its commands: `dario add grok`, `dario grok list`, `dario grok remove`.
// The sign-in runs against a local stub of xAI's device-code and token endpoints. No network, and
// HOME is a temp dir.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, stat, unlink, readdir, symlink, rename, mkdir, rmdir } from 'node:fs/promises';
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
  check('prints the URL and the code to approve', /^\s*https:\/\/example\.test\/device\s*$/m.test(added.out) && added.out.includes('ABCD-EFGH'), added.out);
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
  const { getFreshGrokAccount, loadGrokAccount, addGrokAccount, removeGrokAccount, isValidGrokAlias, parseGrokModel, withModelName, modelValueSpan, GrokCredentialsUnavailableError } = await import('../dist/grok-accounts.js');
  const { AccountLockedError } = await import('../dist/account-lock.js');
  const one = await getFreshGrokAccount();
  check('the serving account is the first by name', one?.alias === 'work' && one.accessToken === 'grok-at-1', one?.alias);
  check('alias guard', isValidGrokAlias('work.2') && !isValidGrokAlias('../x') && !isValidGrokAlias('') && !isValidGrokAlias('a/b'));
  const same = (v, model, prefixed) => v !== null && v.model === model && v.prefixed === prefixed;
  check('parseGrokModel takes grok-* names and grok: or xai: prefixes, and nothing else',
    same(parseGrokModel('grok-4'), 'grok-4', false) && same(parseGrokModel('Grok-code-fast-1'), 'Grok-code-fast-1', false)
    && same(parseGrokModel('grok:any-name:high'), 'any-name:high', true) && same(parseGrokModel('XAI:grok-4'), 'grok-4', true)
    && same(parseGrokModel('grok:'), '', true)
    && [parseGrokModel('grok'), parseGrokModel('gpt-4o'), parseGrokModel('xgrok-4'), parseGrokModel('openai:grok-4')].every((v) => v === null));

  const renamed = (text) => withModelName(Buffer.from(text), 'grok-4')?.toString('utf-8') ?? null;
  check('withModelName replaces the model value and leaves every other byte, a number past 2^53 and a "model" inside a string included',
    renamed('{"model":"grok:grok-4","seed":9007199254740993,"messages":[{"role":"user","content":"say \\"model\\":\\"x\\" {["}]}')
      === '{"model":"grok-4","seed":9007199254740993,"messages":[{"role":"user","content":"say \\"model\\":\\"x\\" {["}]}');
  check('it reads an escaped member name and keeps the spacing around the value, and leaves a nested model alone',
    renamed('{ "tools":[{"model":"inner","n":1.0e400}] ,\n "\\u006dodel" :\t"xai:g" , "top_p":0.10 }')
      === '{ "tools":[{"model":"inner","n":1.0e400}] ,\n "\\u006dodel" :\t"grok-4" , "top_p":0.10 }');
  check('it replaces a member that ends the body, and one whose value is not a string',
    renamed('{"a":{"model":"n"},"b":[1,2],"model":"grok:x"}') === '{"a":{"model":"n"},"b":[1,2],"model":"grok-4"}'
    && renamed('{"model":{"x":["}"]},"b":1}') === '{"model":"grok-4","b":1}');
  check('modelValueSpan finds the one member\'s value, and nothing when there are two members or none',
    JSON.stringify(modelValueSpan(Buffer.from('{"a":1,"model":"grok-4"}'))) === '{"start":15,"end":23}'
    && modelValueSpan(Buffer.from('{"model":"grok-3","model":"grok-4"}')) === null && modelValueSpan(Buffer.from('{"a":1}')) === null);
  check('a body with two top-level model members, or none, is not rewritten',
    renamed('{"model":"grok:x","a":1,"model":"grok:x"}') === null && renamed('{"model":"grok:x","\\u006dodel":1}') === null
    && renamed('{"a":{"model":"grok:x"}}') === null);
  check('it keeps text outside ASCII byte for byte',
    withModelName(Buffer.from('{"content":"h\u00e9llo \u2603 \ud83d\ude00","model":"grok:x"}'), 'grok-4').equals(Buffer.from('{"content":"h\u00e9llo \u2603 \ud83d\ude00","model":"grok-4"}')));

  // The write the store makes under the lock, with a rename that fails while a reader looks.
  const { publishAccountFile } = await import('../dist/account-lock.js');
  const live = fileOf('published');
  await writeFile(live, 'the old record');
  const ofPublished = async () => (await readdir(dirname(live))).filter((n) => n.startsWith('published')).sort().join(',');
  let seenDuring = null;
  const failed = await publishAccountFile(live, 'the new record', async () => {
    seenDuring = await readFile(live, 'utf-8');
    throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
  }).then(() => null, (e) => e);
  check('a publish whose rename fails throws, leaves the old file whole for a reader and afterwards, and removes its temporary file',
    failed?.code === 'EPERM' && seenDuring === 'the old record' && (await readFile(live, 'utf-8')) === 'the old record'
    && (await ofPublished()) === 'published.json', `${failed?.code} ${seenDuring} ${await ofPublished()}`);
  // An entry already at a temporary-looking name is not this call's: it is neither written nor removed.
  await writeFile(`${live}.tmp`, 'someone else\'s');
  let tmpUsed = null;
  await publishAccountFile(live, 'the new record', async (from, to) => { tmpUsed = from; await rename(from, to); });
  check('one that succeeds replaces it whole, from a new file of its own (mode 0600 where modes exist), and touches no other entry',
    (await readFile(live, 'utf-8')) === 'the new record' && (await readFile(`${live}.tmp`, 'utf-8')) === 'someone else\'s'
    && tmpUsed !== `${live}.tmp` && (await ofPublished()) === 'published.json,published.json.tmp'
    && (process.platform === 'win32' || ((await stat(live)).mode & 0o777) === 0o600), `${tmpUsed} ${await ofPublished()}`);
  await unlink(live);
  await unlink(`${live}.tmp`);

  const pair = (n, expiresAt = Date.now() + 6 * 3_600_000) => ({ accessToken: `at-${n}`, refreshToken: `rt-${n}`, expiresAt });
  const taken = await addGrokAccount('work', pair('other')).then(() => null, (e) => e.message);
  check('an add never replaces a stored account, whoever asks', /already exists/.test(taken ?? '') && (await loadGrokAccount('work')).accessToken === 'grok-at-1', taken);

  // A link whose target is gone is still an entry of that name: an add must not replace it.
  // Where the platform lets this test make a link (not on Windows without the privilege).
  if (await symlink(join(tmpHome, 'no-such-target.json'), fileOf('linked')).then(() => true, () => false)) {
    const overLink = await addGrokAccount('linked', pair('linked')).then(() => null, (e) => e.message);
    check('an add does not replace a link whose target is gone', /already exists/.test(overLink ?? ''), overLink);
    await unlink(fileOf('linked'));
  }

  // A refresh held open at xAI while the account changes underneath it. `gate` is the barrier:
  // the token request does not answer until the test has made its change.
  const realFetch = globalThis.fetch;
  const heldRefresh = async (change) => {
    let release;
    const gate = new Promise((r) => { release = r; });
    let asked;
    const reached = new Promise((r) => { asked = r; });
    globalThis.fetch = async () => {
      asked();
      await gate;
      return new Response(JSON.stringify({ access_token: 'at-refreshed', refresh_token: 'rt-refreshed', expires_in: 21600 }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const pending = getFreshGrokAccount();
    await reached;
    await change();
    release();
    try { return await pending; } finally { globalThis.fetch = realFetch; }
  };
  await removeGrokAccount('work');

  await addGrokAccount('race', pair('stale', Date.now() - 1000));
  const kept = await heldRefresh(async () => {});
  check('a refresh nothing interferes with stores the new pair', kept?.accessToken === 'at-refreshed' && (await loadGrokAccount('race')).refreshToken === 'rt-refreshed', JSON.stringify(kept));
  await removeGrokAccount('race');

  // Two requests at once: one read of the file and one refresh, shared.
  await addGrokAccount('race', pair('stale', Date.now() - 1000));
  let asks = 0;
  globalThis.fetch = async () => {
    asks++;
    return new Response(JSON.stringify({ access_token: 'at-refreshed', refresh_token: 'rt-refreshed', expires_in: 21600 }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const together = await Promise.all([getFreshGrokAccount(), getFreshGrokAccount()]).finally(() => { globalThis.fetch = realFetch; });
  check('two requests that arrive together share one read and one refresh',
    asks === 1 && together[0] === together[1] && together[0]?.accessToken === 'at-refreshed', `${asks} ${JSON.stringify(together[0])}`);
  await removeGrokAccount('race');

  // A second request while the refresh is out. The file is left as a reader could catch it
  // part-written; the request must wait for the refresh, not read that.
  await addGrokAccount('race', pair('stale', Date.now() - 1000));
  let second = 'waiting';
  let waited = false;
  const first = await heldRefresh(async () => {
    await writeFile(fileOf('race'), '{"alias":"race","accessTok');
    getFreshGrokAccount().then((v) => { second = v; }, (e) => { second = e; });
    await new Promise((r) => setTimeout(r, 100));
    waited = second === 'waiting';
  });
  await new Promise((r) => setTimeout(r, 20));
  check('a request that arrives while a refresh is out waits for its result and does not read the file', waited && second === first, `${waited} ${JSON.stringify(second)} ${JSON.stringify(first)}`);
  await removeGrokAccount('race');

  // A removal, and a removal followed by a new sign-in, made while a refresh is out. Both take
  // the account's lock, which the refresh holds until it has stored its result.
  const duringRefresh = async (change) => {
    let done = false;
    let changing;
    let early;
    const refreshed = await heldRefresh(async () => {
      changing = change().then((v) => { done = true; return v; });
      await new Promise((r) => setTimeout(r, 150));
      early = done;
    });
    return { refreshed, early, changed: await changing };
  };
  await addGrokAccount('race', pair('stale', Date.now() - 1000));
  const gone = await duringRefresh(() => removeGrokAccount('race'));
  check('a removal made while a refresh is out waits for it, then deletes what the refresh stored',
    gone.early === false && gone.changed === true && gone.refreshed?.accessToken === 'at-refreshed' && (await readFile(fileOf('race'), 'utf-8').catch(() => null)) === null,
    JSON.stringify(gone));

  await addGrokAccount('race', pair('stale', Date.now() - 1000));
  const swapped = await duringRefresh(async () => { await removeGrokAccount('race'); return addGrokAccount('race', pair('new')); });
  check('a sign-in stored under the name while a refresh is out waits too, and is what the file holds afterwards',
    swapped.early === false && swapped.refreshed?.accessToken === 'at-refreshed' && (await loadGrokAccount('race')).refreshToken === 'rt-new', JSON.stringify(swapped));
  await removeGrokAccount('race');

  // Another process holding the lock, played by a lock file this test creates and deletes.
  const lockOf = (alias) => `${fileOf(alias)}.lock`;
  let tokenAsks = 0;
  globalThis.fetch = async () => {
    tokenAsks++;
    return new Response(JSON.stringify({ access_token: 'at-refreshed', refresh_token: 'rt-refreshed', expires_in: 21600 }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await addGrokAccount('race', pair('stale', Date.now() - 1000));
  await writeFile(lockOf('race'), '');
  const behind = getFreshGrokAccount(Date.now(), 5000);
  await new Promise((r) => setTimeout(r, 150));
  // The other process stores a longer record than the stale one, then lets go.
  await writeFile(fileOf('race'), JSON.stringify({ ...pair('theirs'), accessToken: 'at-theirs-' + 'x'.repeat(400) }));
  await unlink(lockOf('race'));
  const theirs = await behind;
  check('a refresh that waited for another process\'s lock takes the record that process stored and does not ask xAI again',
    tokenAsks === 0 && theirs?.refreshToken === 'rt-theirs' && (await loadGrokAccount('race')).refreshToken === 'rt-theirs', `${tokenAsks} ${JSON.stringify(theirs)}`);
  await removeGrokAccount('race');

  await addGrokAccount('race', pair('stale', Date.now() - 1000));
  await writeFile(lockOf('race'), '');
  const locked = await getFreshGrokAccount(Date.now(), 200).then(() => null, (e) => e);
  check('a lock that stays held fails the refresh with the lock named, without asking xAI or touching the file',
    locked instanceof GrokCredentialsUnavailableError && locked.lockPath === lockOf('race') && tokenAsks === 0 && (await loadGrokAccount('race')).refreshToken === 'rt-stale',
    `${locked?.name} ${locked?.lockPath} ${tokenAsks}`);
  const lockedRemove = await removeGrokAccount('race', 200).then(() => null, (e) => e);
  const lockedAdd = await addGrokAccount('race', pair('other'), 200).then(() => null, (e) => e);
  check('and a removal and an add of that account fail the same way, leaving the file and the lock',
    lockedRemove instanceof AccountLockedError && lockedAdd instanceof AccountLockedError && (await loadGrokAccount('race')).refreshToken === 'rt-stale'
    && (await stat(lockOf('race')).then(() => true, () => false)), `${lockedRemove?.name} ${lockedAdd?.name}`);
  await unlink(lockOf('race'));

  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } });
  const refused = await getFreshGrokAccount().then(() => null, (e) => e);
  globalThis.fetch = realFetch;
  check('a refresh xAI refuses lets go of the lock, and leaves no temporary file',
    refused instanceof GrokCredentialsUnavailableError && refused.status === 400 && refused.lockPath === undefined
    && (await readdir(dirname(fileOf('race')))).join(',') === 'race.json', `${refused?.status} ${(await readdir(dirname(fileOf('race')))).join(',')}`);
  await removeGrokAccount('race');

  // A write of the account that was stopped before its rename left the tokens in a temporary file.
  const leftover = (alias, hex) => `${fileOf(alias)}.${hex}.tmp`;
  const inStore = async () => (await readdir(dirname(fileOf('race')))).sort().join(',');
  await addGrokAccount('race', pair('kept'));
  await writeFile(leftover('race', '0123456789abcdef'), 'tokens');
  await writeFile(leftover('racer', '0123456789abcdef'), 'another account\'s');
  await writeFile(`${fileOf('race')}.tmp`, 'not a publish file');
  const withLeftover = await removeGrokAccount('race');
  check('a removal also deletes that account\'s leftover temporary files, and no other entry',
    withLeftover === true && (await inStore()) === 'race.json.tmp,racer.json.0123456789abcdef.tmp', await inStore());
  await writeFile(leftover('race', 'fedcba9876543210'), 'tokens');
  const onlyLeftover = await removeGrokAccount('race');
  check('with no account file it answers false and still deletes them',
    onlyLeftover === false && (await inStore()) === 'race.json.tmp,racer.json.0123456789abcdef.tmp', `${onlyLeftover} ${await inStore()}`);
  await unlink(leftover('racer', '0123456789abcdef'));
  await unlink(`${fileOf('race')}.tmp`);
  // An entry that cannot be unlinked (a directory under the account's name) is an error, not "no account".
  await mkdir(fileOf('blocked'));
  const blocked = await removeGrokAccount('blocked').then((v) => v, (e) => e);
  check('a removal that fails for a reason other than a missing file throws, and lets go of the lock',
    blocked instanceof Error && blocked.code !== 'ENOENT' && (await inStore()) === 'blocked.json', `${blocked?.code ?? blocked} ${await inStore()}`);
  await rmdir(fileOf('blocked'));
  // The name is matched as stored. The expectations are the same on a volume that ignores case,
  // where `work.json` opens `Work.json`, and on one that does not.
  await addGrokAccount('Work', pair('caps'));
  await writeFile(leftover('Work', '0123456789abcdef'), 'tokens');
  const otherSpelling = await removeGrokAccount('work');
  check('a removal under another spelling of the name answers false and deletes nothing',
    otherSpelling === false && (await inStore()) === 'Work.json,Work.json.0123456789abcdef.tmp', `${otherSpelling} ${await inStore()}`);
  const storedSpelling = await removeGrokAccount('Work');
  check('and under the stored spelling deletes the account and its leftover', storedSpelling === true && (await inStore()) === '', `${storedSpelling} ${await inStore()}`);

  // A lock that cannot be removed afterwards is reported with its path, and whether the operation finished.
  const { withAccountLock, AccountLockReleaseError } = await import('../dist/account-lock.js');
  const eio = async () => { throw Object.assign(new Error('EIO: i/o error, unlink'), { code: 'EIO' }); };
  const relPath = fileOf('release');
  const afterWrite = await withAccountLock(relPath, 200, async () => 'written', eio).then(() => null, (e) => e);
  check('a lock release that fails after the operation completed throws, naming the lock and saying the operation completed',
    afterWrite instanceof AccountLockReleaseError && afterWrite.completed === true && afterWrite.lockPath === `${relPath}.lock` && afterWrite.message.includes('operation completed'),
    `${afterWrite?.name} ${afterWrite?.message}`);
  await unlink(`${relPath}.lock`);
  const afterFailure = await withAccountLock(relPath, 200, async () => { throw new Error('the write broke'); }, eio).then(() => null, (e) => e);
  check('and after the operation failed, naming both',
    afterFailure instanceof AccountLockReleaseError && afterFailure.completed === false && afterFailure.message.includes('the write broke') && afterFailure.lockPath === `${relPath}.lock`,
    `${afterFailure?.name} ${afterFailure?.message}`);
  await unlink(`${relPath}.lock`);
  const { open: realOpen } = await import('node:fs/promises');
  const closeFails = async (...a) => {
    const fh = await realOpen(...a);
    return { close: async () => { await fh.close(); throw Object.assign(new Error('EIO: i/o error, close'), { code: 'EIO' }); } };
  };
  let ranUnderLock = false;
  const closeErr = await withAccountLock(relPath, 200, async () => { ranUnderLock = true; }, unlink, closeFails).then(() => null, (e) => e);
  check('a lock whose close fails after it was created is removed, and the error thrown without running the operation',
    closeErr?.code === 'EIO' && !ranUnderLock && !(await stat(`${relPath}.lock`).then(() => true, () => false)), `${closeErr?.code} ${ranUnderLock}`);
  const lockGone = async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); };
  check('a lock already gone at release is not an error', (await withAccountLock(relPath, 200, async () => 'ok', lockGone)) === 'ok');
  await unlink(`${relPath}.lock`);

  const { displayModelName, listGrokAccountAliases } = await import('../dist/grok-accounts.js');
  check('displayModelName escapes control characters and bounds the length',
    displayModelName('grok-4\n[dario] forged\u001b[2J\u2028') === 'grok-4\\u000a[dario] forged\\u001b[2J\\u2028'
    && displayModelName('x'.repeat(500)).length === 123 && displayModelName('grok-4') === 'grok-4');
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const { chmod } = await import('node:fs/promises');
    await chmod(dirname(fileOf('x')), 0o000);
    const listErr = await listGrokAccountAliases().then(() => null, (e) => e);
    const cliList = await runCli(['grok', 'list']);
    await chmod(dirname(fileOf('x')), 0o700);
    check('a store that cannot be read is an error, not an empty store, in the module and in `dario grok list`',
      listErr?.code === 'EACCES' && cliList.code === 1 && cliList.out.includes('Could not read the Grok account store') && !cliList.out.includes('No Grok accounts yet'),
      `${listErr?.code} ${cliList.code} ${cliList.out}`);
  }

  await writeFile(fileOf('aaa'), JSON.stringify({ alias: 'aaa', accessToken: 'x' }));
  check('a file that is not an account record loads as null', (await loadGrokAccount('aaa')) === null);
  await addGrokAccount('zzz', pair('z'));
  check('and, sorting first, leaves no account to serve', (await getFreshGrokAccount()) === null);
}

console.log(`\n${pass} pass, ${fail} fail`);
stub.close();
process.exit(fail ? 1 : 0);
