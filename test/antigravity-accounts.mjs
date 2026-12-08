#!/usr/bin/env node
// The Antigravity account store and its commands: `dario add antigravity`, `dario antigravity list`,
// `dario antigravity remove`. The sign-in runs against a local stub of Google's token endpoint and
// of Antigravity's project lookup. No network, and HOME is a temp dir.

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, stat, unlink, readdir, symlink, mkdir, rmdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire, syncBuiltinESMExports } from 'node:module';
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
const tokenCalls = [];
const projectCalls = [];
let lastExchange = null;
let projectAnswer = () => ({ status: 200, body: { cloudaicompanionProject: 'proj-abc' } });
const stub = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'POST' && req.url === '/token') {
      const form = Object.fromEntries(new URLSearchParams(raw));
      tokenCalls.push(form);
      if (form.grant_type === 'authorization_code' && form.code === 'good-code') { lastExchange = form; return send(200, { access_token: 'agy-at-1', refresh_token: 'agy-rt-1', expires_in: 3600 }); }
      if (form.grant_type === 'authorization_code' && form.code === 'echo-code') return send(400, { error: 'invalid_grant', error_description: `client_secret=${form.client_secret}&code=${form.code}` });
      if (form.grant_type === 'authorization_code' && form.code === 'newline-token') return send(200, { access_token: 'agy-at\nSENTINEL', refresh_token: 'agy-rt-1', expires_in: 3600 });
      if (form.grant_type === 'authorization_code' && form.code === 'no-refresh') return send(200, { access_token: 'agy-at-1', expires_in: 3600 });
      return send(400, { error: 'invalid_grant' });
    }
    if (req.method === 'POST' && req.url === '/v1internal:loadCodeAssist') {
      projectCalls.push({ auth: req.headers.authorization, agent: req.headers['user-agent'], body: raw });
      const a = projectAnswer();
      if (a.drop) return req.socket.destroy();
      if (a.raw) { res.writeHead(a.status, { 'Content-Type': 'application/json' }); return res.end(a.body); }
      return send(a.status, a.body);
    }
    send(404, {});
  });
});
await new Promise((r) => stub.listen(PORT, '127.0.0.1', r));

const tmpHome = await mkdtemp(join(tmpdir(), 'dario-antigravity-accounts-'));
process.env.HOME = tmpHome; process.env.USERPROFILE = tmpHome;
process.env.DARIO_ANTIGRAVITY_TOKEN_URL = `http://127.0.0.1:${PORT}/token`;
process.env.DARIO_ANTIGRAVITY_BASE_URL = `http://127.0.0.1:${PORT}`;
process.env.DARIO_ANTIGRAVITY_CLIENT_SECRET = 'agy-client-secret-test';
// `answer` is what goes to stdin: a string, or a function of the output so far that returns the
// line to type once it can (the sign-in URL has to be printed before its state can be pasted back).
const runCli = (args, answer = '') => new Promise((resolve) => {
  const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env }, cwd: tmpHome });
  let o = '';
  let typed = false;
  const type = () => {
    if (typed) return;
    const line = typeof answer === 'function' ? answer(o) : answer;
    if (line === null) return;
    typed = true;
    p.stdin.end(line === '' ? '' : `${line}\n`);
  };
  p.stdout.on('data', (d) => { o += d; type(); });
  p.stderr.on('data', (d) => { o += d; type(); });
  p.on('close', (code) => resolve({ code, out: o }));
  type();
});
const fileOf = (alias) => join(tmpHome, '.dario', 'antigravity-accounts', `${alias}.json`);
const stored = async (alias) => JSON.parse(await readFile(fileOf(alias), 'utf-8').catch(() => 'null'));
const signInUrl = (out) => (out.match(/https:\/\/accounts\.google\.com\/\S+/) ?? [null])[0];

header('the warning comes first');
{
  const stopped = await runCli(['add', 'antigravity']);
  check('without --accept-risk the command prints the warning and stops',
    stopped.code === 1 && stopped.out.includes('WARNING: THIS BREAKS GOOGLE\'S ANTIGRAVITY TERMS') && stopped.out.includes('Nothing was done'), `${stopped.code} ${stopped.out}`);
  check('the warning says what the terms prohibit, what Google does about it, and what dario sends',
    stopped.out.includes('prohibit, by name') && stopped.out.includes('Google suspends accounts for it') && stopped.out.includes('presents itself to Google as the Antigravity app'), stopped.out);
  check('and names the command that goes ahead', stopped.out.includes('dario add antigravity antigravity --accept-risk'), stopped.out);
  check('no sign-in URL is printed, nothing is asked of Google and nothing is stored',
    signInUrl(stopped.out) === null && tokenCalls.length === 0 && projectCalls.length === 0 && (await stored('antigravity')) === null, stopped.out);
}

header('dario add antigravity --accept-risk');
{
  const added = await runCli(['add', 'antigravity', '--accept-risk'], 'good-code');
  const url = new URL(signInUrl(added.out) ?? 'http://none.test');
  check('the warning is printed again, then the Google sign-in URL',
    added.out.includes('WARNING: THIS BREAKS GOOGLE') && url.hostname === 'accounts.google.com' && added.out.indexOf('WARNING') < added.out.indexOf('accounts.google.com'), added.out);
  check('the URL asks for a code under PKCE, with offline access, for the app\'s redirect address',
    url.searchParams.get('response_type') === 'code' && url.searchParams.get('code_challenge_method') === 'S256' && url.searchParams.get('access_type') === 'offline'
    && url.searchParams.get('prompt') === 'consent' && url.searchParams.get('redirect_uri') === 'http://localhost:51121/oauth-callback' && Boolean(url.searchParams.get('state')),
    url.search);
  const sent = tokenCalls.at(-1);
  check('the pasted code is traded with the verifier the URL\'s challenge was made from',
    sent?.grant_type === 'authorization_code' && sent.code === 'good-code' && sent.redirect_uri === 'http://localhost:51121/oauth-callback'
    && createHash('sha256').update(sent.code_verifier ?? '').digest('base64url') === url.searchParams.get('code_challenge'), JSON.stringify(Object.keys(sent ?? {})));
  const lookup = projectCalls.at(-1);
  check('the project is asked for with the new access token, under the Antigravity app\'s name',
    lookup?.auth === 'Bearer agy-at-1' && lookup.agent.startsWith('antigravity/hub/') && lookup.body === '{"metadata":{"ideType":"ANTIGRAVITY"}}', JSON.stringify(lookup));
  const file = await stored('antigravity');
  check('the account is stored under the default name with the pair, the project and an expiry about an hour out',
    added.code === 0 && added.out.includes('Added Antigravity account "antigravity"') && file?.alias === 'antigravity' && file.accessToken === 'agy-at-1'
    && file.refreshToken === 'agy-rt-1' && file.projectId === 'proj-abc' && file.clientSecret === 'agy-client-secret-test'
    && file.clientId.endsWith('.apps.googleusercontent.com')
    && Math.abs(file.expiresAt - Date.now() - 3_600_000) < 60_000, `${added.code} ${JSON.stringify(Object.keys(file ?? {}))}`);
  check('the exchange sent the client secret and did not print it', lastExchange?.client_secret === 'agy-client-secret-test' && !added.out.includes('agy-client-secret-test'), JSON.stringify(Object.keys(lastExchange ?? {})));
  if (process.platform !== 'win32') {
    check('the file is readable by its owner only', ((await stat(fileOf('antigravity'))).mode & 0o777) === 0o600, ((await stat(fileOf('antigravity'))).mode & 0o777).toString(8));
  }
  check('neither token is printed', !added.out.includes('agy-at-1') && !added.out.includes('agy-rt-1'));
  check('and the command says how a request reaches it', added.out.includes('put antigravity: before'), added.out);

  const twice = await runCli(['add', 'antigravity', '--accept-risk'], 'good-code');
  check('a name already stored is refused before any sign-in', twice.code === 1 && twice.out.includes('already exists') && signInUrl(twice.out) === null, twice.out);

  projectAnswer = () => ({ status: 200, body: { cloudaicompanionProject: { id: 'proj-obj' } } });
  const pasteUrl = (out) => {
    const printed = signInUrl(out);
    return printed ? `http://localhost:51121/oauth-callback?state=${new URL(printed).searchParams.get('state')}&code=good-code&scope=x` : null;
  };
  const named = await runCli(['add', 'antigravity', '--accept-risk', 'work'], pasteUrl);
  check('a whole pasted redirect URL with the right state is accepted, the flag may come before the name, and a project given as an object is read',
    named.code === 0 && (await stored('work'))?.projectId === 'proj-obj', `${named.code} ${named.out.slice(-300)}`);
  check('and the command says which account keeps serving when it is not the new one', named.out.includes('Requests keep using "antigravity"'), named.out);

  const before = tokenCalls.length;
  const forged = await runCli(['antigravity', 'add', 'forged', '--accept-risk'], 'http://localhost:51121/oauth-callback?state=not-this-one&code=good-code');
  check('a pasted redirect with another state is refused, and its code is not traded',
    forged.code === 1 && forged.out.includes('state mismatch') && tokenCalls.length === before && (await stored('forged')) === null, forged.out);
  const empty = await runCli(['antigravity', 'add', 'empty', '--accept-risk'], ' ');
  check('a blank line at the prompt is refused', empty.code === 1 && empty.out.includes('No code found'), empty.out);

  const refusedCode = await runCli(['antigravity', 'add', 'refused', '--accept-risk'], 'bad-code');
  check('a code Google refuses stores nothing', refusedCode.code === 1 && refusedCode.out.includes('Google refused the sign-in code (400, invalid_grant)') && (await stored('refused')) === null, refusedCode.out);
  const echoedCode = await runCli(['antigravity', 'add', 'echoed', '--accept-risk'], 'echo-code');
  check('a refusal that repeats the submitted form shows the status and the error code, and none of the form',
    echoedCode.code === 1 && echoedCode.out.includes('Google refused the sign-in code (400, invalid_grant)') && !echoedCode.out.includes('agy-client-secret-test')
    && !echoedCode.out.includes('client_secret=') && (await stored('echoed')) === null, echoedCode.out);
  const half = await runCli(['antigravity', 'add', 'half', '--accept-risk'], 'no-refresh');
  check('an answer with no refresh token stores nothing', half.code === 1 && half.out.includes('without an access token and a refresh token') && (await stored('half')) === null, half.out);

  projectAnswer = () => ({ status: 200, body: {} });
  const unset = await runCli(['antigravity', 'add', 'unset', '--accept-risk'], 'good-code');
  check('an account Antigravity has no project for stores nothing and says to open the app once',
    unset.code === 1 && unset.out.includes('Open the Antigravity app once') && (await stored('unset')) === null, unset.out);
  projectAnswer = () => ({ status: 403, body: { error: { message: 'account disabled' } } });
  const banned = await runCli(['antigravity', 'add', 'banned', '--accept-risk'], 'good-code');
  check('an account Antigravity refuses stores nothing and shows the refusal',
    banned.code === 1 && banned.out.includes('Antigravity refused the account (403)') && banned.out.includes('account disabled') && (await stored('banned')) === null, banned.out);
  projectAnswer = () => ({ status: 403, body: { error: { message: 'no access for Bearer agy-at-1' } } });
  const echoedToken = await runCli(['antigravity', 'add', 'echoedtoken', '--accept-risk'], 'good-code');
  check('a refusal that repeats the access token is shown without it',
    echoedToken.code === 1 && echoedToken.out.includes('Antigravity refused the account (403)') && echoedToken.out.includes('no access for Bearer [REDACTED]')
    && !echoedToken.out.includes('agy-at-1') && (await stored('echoedtoken')) === null, echoedToken.out);
  projectAnswer = () => ({ status: 403, body: '{"error":{"message":"no access for Bearer \\u0061gy-at-1"}}', raw: true });
  const escapedToken = await runCli(['antigravity', 'add', 'escapedtoken', '--accept-risk'], 'good-code');
  check('a refusal that quotes the access token with JSON escapes is shown decoded and without it',
    escapedToken.code === 1 && escapedToken.out.includes('no access for Bearer [REDACTED]') && !escapedToken.out.includes('agy-at-1')
    && !escapedToken.out.includes('\\u0061gy-at-1') && (await stored('escapedtoken')) === null, escapedToken.out);
  projectAnswer = () => ({ status: 403, body: '{"error":{"message":"no access\\nError: saved\\u001b[2K\\rdone\\u2028next\\u2029end"}}', raw: true });
  const multiline = await runCli(['antigravity', 'add', 'multiline', '--accept-risk'], 'good-code');
  check('a refusal whose message holds escaped control characters or Unicode line separators is printed on one line, each replaced by a space',
    multiline.code === 1 && multiline.out.includes('Antigravity refused the account (403): no access Error: saved [2K done next end')
    && !multiline.out.includes('\u001b') && !multiline.out.includes('\u2028') && !multiline.out.includes('\u2029') && !multiline.out.includes('\nError: saved') && (await stored('multiline')) === null, JSON.stringify(multiline.out));
  projectAnswer = () => ({ drop: true });
  const dropped = await runCli(['antigravity', 'add', 'dropped', '--accept-risk'], 'good-code');
  check('a project lookup that gets no answer is reported in fixed words',
    dropped.code === 1 && dropped.out.includes('Antigravity gave no answer to the project lookup') && !dropped.out.includes('agy-at-1') && (await stored('dropped')) === null, dropped.out);
  projectAnswer = () => ({ status: 200, body: { cloudaicompanionProject: 'proj-abc' } });
  const lookupsBefore = projectCalls.length;
  const unsendable = await runCli(['antigravity', 'add', 'unsendable', '--accept-risk'], 'newline-token');
  check('an access token with a line break in it is refused in fixed words, before any request carries it',
    unsendable.code === 1 && unsendable.out.includes('an access token that is not printable ASCII with no space in it') && !unsendable.out.includes('SENTINEL')
    && projectCalls.length === lookupsBefore && (await stored('unsendable')) === null, unsendable.out);
  projectAnswer = () => ({ status: 200, body: { cloudaicompanionProject: 'proj-abc' } });

  const bad = await runCli(['antigravity', 'add', '../escape', '--accept-risk']);
  check('a name that is not a plain file name is refused', bad.code === 1 && bad.out.includes('Usage'), bad.out);

  const noSecret = await new Promise((resolve) => {
    const env = { ...process.env }; delete env.DARIO_ANTIGRAVITY_CLIENT_SECRET;
    const p = spawn(process.execPath, [CLI, 'add', 'antigravity', '--accept-risk', 'nosec'], { env, cwd: tmpHome });
    let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; });
    p.on('close', (code) => resolve({ code, out: o }));
  });
  check('without DARIO_ANTIGRAVITY_CLIENT_SECRET the sign-in refuses before any URL and stores nothing',
    noSecret.code === 1 && noSecret.out.includes('does not ship') && signInUrl(noSecret.out) === null && (await stored('nosec')) === null, noSecret.out);
}

header('dario antigravity list and remove');
{
  const list = await runCli(['antigravity', 'list']);
  const lines = list.out.split('\n').filter((l) => /token expires in/.test(l));
  check('lists both accounts with the time left on each token', lines.length === 2 && /antigravity\s+token expires in 5\dm/.test(lines[0]) && /work\s+token expires in/.test(lines[1]), list.out);
  check('marks the first by name as the one that serves', lines[0].includes('(serves requests)') && !lines[1].includes('(serves requests)'), list.out);
  check('and repeats that the terms prohibit it', list.out.includes('terms prohibit'), list.out);
  const removed = await runCli(['antigravity', 'remove', 'antigravity']);
  check('remove deletes the file', removed.code === 0 && (await stored('antigravity')) === null, removed.out);
  const missing = await runCli(['antigravity', 'remove', 'antigravity']);
  check('removing a name that is not stored fails', missing.code === 1 && missing.out.includes('No Antigravity account'), missing.out);
}

header('dario proxy --model');
{
  const refused = await runCli(['proxy', '--model=antigravity:gemini-3-flash', `--port=${await freePort()}`]);
  check('an antigravity: prefix on the server-wide --model is refused at startup',
    refused.code === 1 && refused.out.includes('--model does not take an antigravity: prefix'), `${refused.code} ${refused.out.slice(-300)}`);
}

header('the store');
{
  const { getFreshAntigravityAccount, loadAntigravityAccount, addAntigravityAccount, removeAntigravityAccount, isValidAntigravityAlias, parseAntigravityModel, AntigravityCredentialsUnavailableError } = await import('../dist/antigravity-accounts.js');
  const { AccountLockedError } = await import('../dist/account-lock.js');
  const { listAntigravityAccountAliases } = await import('../dist/antigravity-accounts.js');
  const one = await getFreshAntigravityAccount();
  check('the serving account is the first by name, with the client secret the sign-in stored', one?.alias === 'work' && one.accessToken === 'agy-at-1' && one.projectId === 'proj-obj' && one.clientSecret === 'agy-client-secret-test' && one.clientId.endsWith('.apps.googleusercontent.com'), one?.alias);
  check('alias guard', isValidAntigravityAlias('work.2') && !isValidAntigravityAlias('../x') && !isValidAntigravityAlias('') && !isValidAntigravityAlias('a/b'));
  check('parseAntigravityModel takes the antigravity: prefix and nothing else',
    parseAntigravityModel('antigravity:gemini-3-flash') === 'gemini-3-flash' && parseAntigravityModel('Antigravity:claude-sonnet-4-6:high') === 'claude-sonnet-4-6:high'
    && parseAntigravityModel('antigravity:') === ''
    && [parseAntigravityModel('antigravity'), parseAntigravityModel('gemini-3-flash'), parseAntigravityModel('claude-sonnet-4-6'), parseAntigravityModel('openai:antigravity:x')].every((v) => v === null));

  const SECRET = 'stored-secret';
  const CLIENT = 'stored-client';
  const pair = (n, expiresAt = Date.now() + 3_600_000) => ({ accessToken: `at-${n}`, refreshToken: `rt-${n}`, expiresAt });
  const taken = await addAntigravityAccount('work', pair('other'), 'proj-other', CLIENT, SECRET).then(() => null, (e) => e.message);
  check('an add never replaces a stored account, whoever asks', /already exists/.test(taken ?? '') && (await loadAntigravityAccount('work')).accessToken === 'agy-at-1', taken);

  // A refresh held open at Google while the account changes underneath it. `gate` is the barrier:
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
      // As Google answers a refresh: a new access token and no refresh token.
      return new Response(JSON.stringify({ access_token: 'at-refreshed', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const pending = getFreshAntigravityAccount();
    await reached;
    await change();
    release();
    try { return await pending; } finally { globalThis.fetch = realFetch; }
  };
  await removeAntigravityAccount('work');

  await addAntigravityAccount('race', pair('stale', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  const kept = await heldRefresh(async () => {});
  const after = await loadAntigravityAccount('race');
  check('a refresh nothing interferes with stores the new access token, and keeps the refresh token and the project',
    kept?.accessToken === 'at-refreshed' && after.accessToken === 'at-refreshed' && after.refreshToken === 'rt-stale' && after.projectId === 'proj-race' && after.clientSecret === SECRET && after.clientId === CLIENT, JSON.stringify(kept));
  await removeAntigravityAccount('race');
  {
    // A lifetime whose milliseconds are not a finite number: the record the refresh stores must still load.
    await addAntigravityAccount('huge', pair('stale', Date.now() - 1000), 'proj-huge', CLIENT, SECRET);
    globalThis.fetch = async () => new Response('{"access_token":"at-huge","expires_in":1e308}', { status: 200, headers: { 'content-type': 'application/json' } });
    let got;
    try { got = await getFreshAntigravityAccount(); } finally { globalThis.fetch = realFetch; }
    const stored = await loadAntigravityAccount('huge');
    check('a refresh answered with an expires_in too large to give a finite time stores a record that still loads, good for an hour',
      got?.accessToken === 'at-huge' && stored?.accessToken === 'at-huge' && stored.refreshToken === 'rt-stale' && Math.abs(stored.expiresAt - Date.now() - 3_600_000) < 5000, JSON.stringify(stored));
    await removeAntigravityAccount('huge');
  }
  {
    // A new refresh token the token rule refuses: a byte that is not UTF-8 (not read with U+FFFD in its
    // place), a lone surrogate written as a JSON escape (it parses; form encoding would replace it), a
    // space, and a value that is not text.
    await addAntigravityAccount('bytes', pair('stale', Date.now() - 1000), 'proj-bytes', CLIENT, SECRET);
    const before = await readFile(fileOf('bytes'), 'utf-8');
    const head = '{"access_token":"at-new","expires_in":3600,"refresh_token":';
    const answers = {
      'a byte that is not UTF-8': Buffer.concat([Buffer.from(head + '"rt-'), Buffer.from([0xff]), Buffer.from('new"}')]),
      'a lone surrogate': Buffer.from(head + '"rt-\\ud800new"}'),
      'a space': Buffer.from(head + '"rt new"}'),
      'a number': Buffer.from(head + '7}'),
    };
    const kept = [];
    for (const [what, answer] of Object.entries(answers)) {
      globalThis.fetch = async () => new Response(answer, { status: 200, headers: { 'content-type': 'application/json' } });
      let failed;
      try { failed = await getFreshAntigravityAccount().then(() => null, (e) => e); } finally { globalThis.fetch = realFetch; }
      if (!(failed instanceof AntigravityCredentialsUnavailableError) || (await readFile(fileOf('bytes'), 'utf-8')) !== before) kept.push(`${what}: ${String(failed?.message ?? failed)}`);
    }
    check('a refresh answered with a new refresh token that is not printable ASCII with no space in it fails, and the account file is as it was',
      kept.length === 0 && JSON.parse(answers['a lone surrogate'].toString()).refresh_token.length === 7, kept.join(' | '));
    await removeAntigravityAccount('bytes');
  }

  // Two requests at once: one read of the file and one refresh, shared.
  await addAntigravityAccount('race', pair('stale', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  let asks = 0;
  globalThis.fetch = async () => {
    asks++;
    return new Response(JSON.stringify({ access_token: 'at-refreshed', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const together = await Promise.all([getFreshAntigravityAccount(), getFreshAntigravityAccount()]).finally(() => { globalThis.fetch = realFetch; });
  check('two requests that arrive together share one read and one refresh',
    asks === 1 && together[0] === together[1] && together[0]?.accessToken === 'at-refreshed', `${asks} ${JSON.stringify(together[0])}`);
  await removeAntigravityAccount('race');

  // A second request while the refresh is out. The file is left as a reader could catch it
  // part-written; the request must wait for the refresh, not read that.
  await addAntigravityAccount('race', pair('stale', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  let second = 'waiting';
  let waited = false;
  const first = await heldRefresh(async () => {
    await writeFile(fileOf('race'), '{"alias":"race","accessTok');
    getFreshAntigravityAccount().then((v) => { second = v; }, (e) => { second = e; });
    await new Promise((r) => setTimeout(r, 100));
    waited = second === 'waiting';
  });
  await new Promise((r) => setTimeout(r, 20));
  check('a request that arrives while a refresh is out waits for its result and does not read the file', waited && second === first, `${waited} ${JSON.stringify(second)} ${JSON.stringify(first)}`);
  await removeAntigravityAccount('race');

  // A write of the account that was stopped before its rename left the tokens and the client
  // secret in a temporary file.
  const leftover = (alias, hex) => `${fileOf(alias)}.${hex}.tmp`;
  const inStore = async () => (await readdir(join(tmpHome, '.dario', 'antigravity-accounts'))).sort().join(',');
  await addAntigravityAccount('race', pair('kept'), 'proj-race', CLIENT, SECRET);
  await writeFile(leftover('race', '0123456789abcdef'), 'tokens');
  await writeFile(leftover('racer', '0123456789abcdef'), 'another account\'s');
  await writeFile(`${fileOf('race')}.tmp`, 'not a publish file');
  const withLeftover = await removeAntigravityAccount('race');
  check('a removal also deletes that account\'s leftover temporary files, and no other entry',
    withLeftover === true && (await inStore()) === 'race.json.tmp,racer.json.0123456789abcdef.tmp', await inStore());
  await writeFile(leftover('race', 'fedcba9876543210'), 'tokens');
  const onlyLeftover = await removeAntigravityAccount('race');
  check('with no account file it answers false and still deletes them',
    onlyLeftover === false && (await inStore()) === 'race.json.tmp,racer.json.0123456789abcdef.tmp', `${onlyLeftover} ${await inStore()}`);
  await unlink(leftover('racer', '0123456789abcdef'));
  await unlink(`${fileOf('race')}.tmp`);
  // An entry that cannot be unlinked (a directory under the account's name) is an error, not "no account".
  await mkdir(fileOf('blocked'));
  const blocked = await removeAntigravityAccount('blocked').then((v) => v, (e) => e);
  check('a removal that fails for a reason other than a missing file throws, and lets go of the lock',
    blocked instanceof Error && blocked.code !== 'ENOENT' && (await inStore()) === 'blocked.json', `${blocked?.code ?? blocked} ${await inStore()}`);
  await rmdir(fileOf('blocked'));
  // The name is matched as stored. The expectations are the same on a volume that ignores case,
  // where `work.json` opens `Work.json`, and on one that does not.
  await addAntigravityAccount('Work', pair('caps'), 'proj-caps', CLIENT, SECRET);
  await writeFile(leftover('Work', '0123456789abcdef'), 'tokens');
  const otherSpelling = await removeAntigravityAccount('work');
  check('a removal under another spelling of the name answers false and deletes nothing',
    otherSpelling === false && (await inStore()) === 'Work.json,Work.json.0123456789abcdef.tmp', `${otherSpelling} ${await inStore()}`);
  const storedSpelling = await removeAntigravityAccount('Work');
  check('and under the stored spelling deletes the account and its leftover', storedSpelling === true && (await inStore()) === '', `${storedSpelling} ${await inStore()}`);

  // A link whose target is gone is still an entry of that name: an add must not replace it.
  // Skipped only where Windows refuses this user a link (EPERM); any other failure to make one fails the test.
  const linkError = await symlink(join(tmpHome, 'no-such-target.json'), fileOf('linked')).then(() => null, (e) => e);
  if (linkError === null) {
    const overLink = await addAntigravityAccount('linked', pair('linked'), 'proj-linked', CLIENT, SECRET).then(() => null, (e) => e.message);
    check('an add does not replace a link whose target is gone', /already exists/.test(overLink ?? ''), overLink);
    await unlink(fileOf('linked'));
  } else if (!(process.platform === 'win32' && linkError.code === 'EPERM')) {
    check('the dangling-link fixture could be made', false, linkError.code ?? String(linkError));
  }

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
  await addAntigravityAccount('race', pair('stale', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  const gone = await duringRefresh(() => removeAntigravityAccount('race'));
  check('a removal made while a refresh is out waits for it, then deletes what the refresh stored',
    gone.early === false && gone.changed === true && gone.refreshed?.accessToken === 'at-refreshed' && (await readFile(fileOf('race'), 'utf-8').catch(() => null)) === null,
    JSON.stringify(gone));

  await addAntigravityAccount('race', pair('stale', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  const swapped = await duringRefresh(async () => { await removeAntigravityAccount('race'); return addAntigravityAccount('race', pair('new'), 'proj-new', CLIENT, SECRET); });
  const afterSwap = await loadAntigravityAccount('race');
  check('a sign-in stored under the name while a refresh is out waits too, and is what the file holds afterwards',
    swapped.early === false && swapped.refreshed?.accessToken === 'at-refreshed' && afterSwap.refreshToken === 'rt-new' && afterSwap.projectId === 'proj-new', JSON.stringify(swapped));
  await removeAntigravityAccount('race');

  // Another process holding the lock, played by a lock file this test creates and deletes.
  const lockOf = (alias) => `${fileOf(alias)}.lock`;
  let tokenAsks = 0;
  globalThis.fetch = async () => {
    tokenAsks++;
    return new Response(JSON.stringify({ access_token: 'at-refreshed', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await addAntigravityAccount('race', pair('stale', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  await writeFile(lockOf('race'), '');
  const behind = getFreshAntigravityAccount(Date.now(), 5000);
  await new Promise((r) => setTimeout(r, 150));
  // The other process stores a longer record than the stale one, then lets go.
  await writeFile(fileOf('race'), JSON.stringify({ ...pair('theirs'), accessToken: 'at-theirs-' + 'x'.repeat(400), projectId: 'proj-race', clientId: CLIENT, clientSecret: SECRET }));
  await unlink(lockOf('race'));
  const theirs = await behind;
  check('a refresh that waited for another process\'s lock takes the record that process stored and does not ask Google again',
    tokenAsks === 0 && theirs?.refreshToken === 'rt-theirs' && (await loadAntigravityAccount('race')).refreshToken === 'rt-theirs', `${tokenAsks} ${JSON.stringify(theirs)}`);
  await removeAntigravityAccount('race');

  await addAntigravityAccount('race', pair('stale', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  await writeFile(lockOf('race'), '');
  const locked = await getFreshAntigravityAccount(Date.now(), 200).then(() => null, (e) => e);
  check('a lock that stays held fails the refresh with the lock named, without asking Google or touching the file',
    locked instanceof AntigravityCredentialsUnavailableError && locked.lockPath === lockOf('race') && locked.message.includes('still held when the wait for it ran out') && locked.message.includes('race.json.lock') && tokenAsks === 0 && (await loadAntigravityAccount('race')).refreshToken === 'rt-stale',
    `${locked?.name} ${locked?.lockPath} ${tokenAsks}`);
  const lockedRemove = await removeAntigravityAccount('race', 200).then(() => null, (e) => e);
  const lockedAdd = await addAntigravityAccount('race', pair('other'), 'proj-other', CLIENT, SECRET, 200).then(() => null, (e) => e);
  check('and a removal and an add of that account fail the same way, leaving the file and the lock',
    lockedRemove instanceof AccountLockedError && lockedAdd instanceof AccountLockedError && (await loadAntigravityAccount('race')).refreshToken === 'rt-stale'
    && (await stat(lockOf('race')).then(() => true, () => false)), `${lockedRemove?.name} ${lockedAdd?.name}`);
  await unlink(lockOf('race'));

  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } });
  const refused = await getFreshAntigravityAccount().then(() => null, (e) => e);
  globalThis.fetch = realFetch;
  check('a refresh Google refuses lets go of the lock, and leaves no temporary file',
    refused instanceof AntigravityCredentialsUnavailableError && refused.status === 400 && refused.lockPath === undefined
    && (await readdir(dirname(fileOf('race')))).join(',') === 'race.json', `${refused?.status} ${(await readdir(dirname(fileOf('race')))).join(',')}`);
  await removeAntigravityAccount('race');

  // The refresh finishes and stores its tokens, and the lock then cannot be removed: the 503 says so,
  // which is not what a lock someone else holds is told.
  await addAntigravityAccount('race', pair('dead', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  globalThis.fetch = async () => {
    await unlink(lockOf('race')); await mkdir(lockOf('race')); await writeFile(join(lockOf('race'), 'x'), '');
    return new Response(JSON.stringify({ access_token: 'at-fresh', refresh_token: 'rt-fresh', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const storedButStuck = await getFreshAntigravityAccount().then(() => null, (e) => e);
  globalThis.fetch = realFetch;
  await rm(lockOf('race'), { recursive: true });
  check('a refresh that stored its tokens and then could not remove its lock says the sign-in is stored and names the lock',
    storedButStuck instanceof AntigravityCredentialsUnavailableError && storedButStuck.lockPath === lockOf('race') && storedButStuck.message.includes('refreshed its sign-in and stored it')
    && storedButStuck.message.includes('race.json.lock') && storedButStuck.message.includes('delete that file') && !storedButStuck.message.includes('still held')
    && (await loadAntigravityAccount('race')).accessToken === 'at-fresh', `${storedButStuck?.message}`);
  await removeAntigravityAccount('race');

  // Google rejects the refresh and the lock then cannot be removed (the stub swaps it for a
  // directory that is not empty): the request reports the lock, and the rejection is kept.
  await addAntigravityAccount('race', pair('dead', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  let rejectedAsks = 0;
  globalThis.fetch = async () => {
    rejectedAsks++;
    await unlink(lockOf('race')); await mkdir(lockOf('race')); await writeFile(join(lockOf('race'), 'x'), '');
    return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } });
  };
  const stuck = await getFreshAntigravityAccount().then(() => null, (e) => e);
  await rm(lockOf('race'), { recursive: true });
  const afterCleared = await getFreshAntigravityAccount().then(() => null, (e) => e);
  globalThis.fetch = realFetch;
  check('a rejected refresh whose lock cannot be removed reports the lock and the rejection, and once it is cleared the rejected token is not offered again',
    stuck instanceof AntigravityCredentialsUnavailableError && stuck.lockPath === lockOf('race') && stuck.status === 400 && stuck.message.includes('Delete that file')
    && stuck.message.includes('nothing new was stored') && stuck.message.includes('could not be removed afterwards') && stuck.message.includes('race.json.lock')
    && stuck.message.includes('sign in again after that') && afterCleared instanceof AntigravityCredentialsUnavailableError
    && afterCleared.status === 400 && afterCleared.lockPath === undefined && rejectedAsks === 1, `${stuck?.lockPath} ${afterCleared?.status} ${afterCleared?.lockPath} ${rejectedAsks}`);
  await removeAntigravityAccount('race');

  // A 400 or 401 that is not a definitive grant rejection (no body, a body that is not JSON, another
  // OAuth error) may be temporary: the next request asks Google again, and serves once it recovers.
  for (const [what, answer] of [
    ['no body', () => new Response('', { status: 400 })],
    ['a body that is not JSON', () => new Response('<html>busy</html>', { status: 400 })],
    ['another error code', () => new Response(JSON.stringify({ error: 'temporarily_unavailable' }), { status: 400, headers: { 'content-type': 'application/json' } })],
    ['a 401 with no error code', () => new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } })],
    ['invalid_grant beside a byte that is not UTF-8', () => new Response(Buffer.concat([Buffer.from('{"error":"invalid_grant","error_description":"bad '), Buffer.from([0xff]), Buffer.from('"}')]), { status: 400, headers: { 'content-type': 'application/json' } })],
  ]) {
    await addAntigravityAccount('race', pair('flaky', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
    let asks = 0;
    globalThis.fetch = async () => { asks++; return answer(); };
    const failed = await getFreshAntigravityAccount().then(() => null, (e) => e);
    globalThis.fetch = async () => { asks++; return new Response(JSON.stringify({ access_token: 'at-recovered', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } }); };
    const recovered = await getFreshAntigravityAccount().then((v) => v, (e) => e);
    globalThis.fetch = realFetch;
    check(`a refresh refused with ${what} is not remembered: the next request asks again and is served`,
      failed instanceof AntigravityCredentialsUnavailableError && failed.rejected === false && failed.message.includes('The next request tries again') && !failed.message.includes('Sign in again')
      && recovered?.accessToken === 'at-recovered' && asks === 2, `${failed?.message} ${recovered?.message ?? recovered?.accessToken} ${asks}`);
    await removeAntigravityAccount('race');
  }

  // Google answers with a new token and the record cannot be written (the stub puts a directory
  // that is not empty where the account file was, so the rename fails).
  await addAntigravityAccount('race', pair('full', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  globalThis.fetch = async () => {
    await unlink(fileOf('race')); await mkdir(fileOf('race')); await writeFile(join(fileOf('race'), 'x'), '');
    return new Response(JSON.stringify({ access_token: 'at-new', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const unwritten = await getFreshAntigravityAccount().then(() => null, (e) => e);
  globalThis.fetch = realFetch;
  await rm(fileOf('race'), { recursive: true });
  check('a refresh whose new token cannot be written says that, not that Google gave no answer, and leaves no lock or temporary file',
    unwritten instanceof AntigravityCredentialsUnavailableError && unwritten.status === 0 && unwritten.lockPath === undefined
    && unwritten.message.includes('could not be written') && !unwritten.message.includes('token endpoint') && (await readdir(dirname(fileOf('race')))).join(',') === '',
    `${unwritten?.message} | ${(await readdir(dirname(fileOf('race')))).join(',')}`);

  // The lock cannot be made (as in a store that is read-only): open() fails for the lock alone,
  // through the built-in module the store imports it from.
  await addAntigravityAccount('race', pair('ro', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  const fsPromises = createRequire(import.meta.url)('node:fs/promises');
  const realOpen = fsPromises.open;
  fsPromises.open = (path, ...rest) => (String(path).endsWith('.lock')
    ? Promise.reject(Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' }))
    : realOpen(path, ...rest));
  syncBuiltinESMExports();
  let lockAsks = 0;
  globalThis.fetch = async () => { lockAsks++; return new Response('{}', { status: 500 }); };
  const noLock = await getFreshAntigravityAccount().then(() => null, (e) => e);
  globalThis.fetch = realFetch;
  fsPromises.open = realOpen;
  syncBuiltinESMExports();
  check('a lock that cannot be made says that, asks Google nothing, and does not say a refreshed sign-in was lost',
    noLock instanceof AntigravityCredentialsUnavailableError && noLock.lockPath === undefined && noLock.message.includes('lock file could not be made')
    && !noLock.message.includes('could not be written') && lockAsks === 0, `${noLock?.message} ${lockAsks}`);
  await removeAntigravityAccount('race');

  // The lock is had after a wait, the account is gone by then (another process removed it), so nothing
  // is refreshed or written; and the lock then cannot be removed (unlink fails for the lock alone).
  await addAntigravityAccount('race', pair('gone', Date.now() - 1000), 'proj-race', CLIENT, SECRET);
  await writeFile(lockOf('race'), '');
  let goneAsks = 0;
  globalThis.fetch = async () => { goneAsks++; return new Response('{}', { status: 500 }); };
  // The account is removed only once the request has read it and reached for the lock.
  let reachedForLock;
  const reached = new Promise((resolve) => { reachedForLock = resolve; });
  const openBefore = fsPromises.open;
  fsPromises.open = (path, ...rest) => { if (String(path).endsWith('.lock')) reachedForLock(); return openBefore(path, ...rest); };
  syncBuiltinESMExports();
  const waiting = getFreshAntigravityAccount(Date.now(), 3000).then(() => null, (e) => e);
  await reached;
  fsPromises.open = openBefore;
  await unlink(fileOf('race'));
  const realUnlink = fsPromises.unlink;
  fsPromises.unlink = (path, ...rest) => (String(path).endsWith('.lock')
    ? Promise.reject(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }))
    : realUnlink(path, ...rest));
  syncBuiltinESMExports();
  await rm(lockOf('race'));
  const goneButStuck = await waiting;
  globalThis.fetch = realFetch;
  fsPromises.unlink = realUnlink;
  syncBuiltinESMExports();
  await rm(lockOf('race'));
  check('a lock that cannot be removed after a wait that found the account gone says this request made no refresh, and gives no reason or stored sign-in',
    goneButStuck instanceof AntigravityCredentialsUnavailableError && goneButStuck.lockPath === lockOf('race') && goneButStuck.message.includes('this request made no refresh')
    && !goneButStuck.message.includes('stored it') && !goneButStuck.message.includes('gone') && !goneButStuck.message.includes('another process') && goneButStuck.message.includes('race.json.lock') && goneButStuck.message.includes('delete that file')
    && goneAsks === 0, `${goneButStuck?.message ?? goneButStuck} ${goneAsks}`);

  await addAntigravityAccount('soon', pair('soon', Date.now() + 10 * 60_000), 'proj-soon', CLIENT, SECRET);
  let asked = 0;
  globalThis.fetch = async () => { asked++; return new Response('{}', { status: 500 }); };
  const unhurried = await getFreshAntigravityAccount();
  globalThis.fetch = realFetch;
  check('a token with more than five minutes left is not refreshed', unhurried?.accessToken === 'at-soon' && asked === 0, asked);
  await removeAntigravityAccount('soon');

  await writeFile(fileOf('aaa'), JSON.stringify({ alias: 'aaa', accessToken: 'x', refreshToken: 'y', expiresAt: Date.now() + 3_600_000, clientSecret: 's', clientId: 'c' }));
  check('a record with no project is not an account record', (await loadAntigravityAccount('aaa')) === null);
  await writeFile(fileOf('bbb'), JSON.stringify({ alias: 'bbb', accessToken: 'x', refreshToken: 'y', expiresAt: Date.now() + 3_600_000, projectId: 'p', clientSecret: 's' }));
  check('a record with no client id is not an account record either', (await loadAntigravityAccount('bbb')) === null);
  {
    const record = (accessToken) => JSON.stringify({ alias: 'ccc', accessToken, refreshToken: 'y', expiresAt: Date.now() + 3_600_000, projectId: 'p', clientId: 'c', clientSecret: 's' });
    await writeFile(fileOf('ccc'), record('x\nSENTINEL'));
    const withBreak = await loadAntigravityAccount('ccc');
    await writeFile(fileOf('ccc'), record('x'));
    const whole = await loadAntigravityAccount('ccc');
    await unlink(fileOf('ccc'));
    check('a stored access token with a line break in it is not an account record; the same record with a token dario takes is', withBreak === null && whole?.accessToken === 'x', JSON.stringify(withBreak));
    await writeFile(fileOf('ccc'), JSON.stringify({ alias: 'ccc', accessToken: 'x', expiresAt: Date.now() + 3_600_000, projectId: 'p', clientId: 'c', clientSecret: 's' }).replace('{', '{"refreshToken":"rt-\\ud800x",'));
    const surrogate = await loadAntigravityAccount('ccc');
    await unlink(fileOf('ccc'));
    check('a stored refresh token with a lone surrogate in it is not an account record', surrogate === null, JSON.stringify(surrogate));
  }
  await addAntigravityAccount('zzz', pair('z'), 'proj-z', CLIENT, SECRET);
  check('and, sorting first, leaves no account to serve', (await getFreshAntigravityAccount()) === null);

  // A store that cannot be listed (a file where its directory should be) is an error, not an
  // empty store; a store that is not there is an empty one.
  const storeDir = join(tmpHome, '.dario', 'antigravity-accounts');
  await rename(storeDir, `${storeDir}.aside`);
  const absent = await listAntigravityAccountAliases().then((v) => v, (e) => e);
  await writeFile(storeDir, 'not a directory');
  const unlistable = await listAntigravityAccountAliases().then(() => null, (e) => e);
  const unservable = await getFreshAntigravityAccount().then(() => null, (e) => e);
  const listed = await runCli(['antigravity', 'list']);
  await unlink(storeDir);
  await rename(`${storeDir}.aside`, storeDir);
  check('with no store directory the list is empty', Array.isArray(absent) && absent.length === 0, String(absent));
  check('a store that cannot be listed throws, from the listing and from the account read',
    unlistable instanceof Error && unlistable.code !== 'ENOENT' && unservable instanceof Error && unservable.code === unlistable.code, `${unlistable?.code} ${unservable?.code}`);
  check('and `dario antigravity list` reports it and exits 1, not "no accounts"',
    listed.code === 1 && listed.out.includes('could not be read') && !listed.out.includes('No Antigravity accounts.'), `${listed.code} ${listed.out.slice(0, 200)}`);
}

header('control responses are read within a bound');
{
  const { refreshAntigravityAccessToken, exchangeAntigravityCode, AntigravityRefreshError, CONTROL_BODY_LIMIT } = await import('../dist/antigravity-oauth.js');
  const { loadAntigravityProject } = await import('../dist/antigravity-backend.js');
  const realFetch = globalThis.fetch;
  // A body that goes on for 1000 reads past its opening: a read with no bound takes them all.
  let pulls = 0;
  const longBody = (status, opening) => {
    let sent = false;
    return new Response(new ReadableStream({
      pull(controller) {
        pulls++;
        controller.enqueue(new TextEncoder().encode(sent ? 'p'.repeat(16 * 1024) : opening));
        sent = true;
        if (pulls > 1000) controller.close();
      },
    }), { status });
  };
  const answerWith = (res) => { pulls = 0; globalThis.fetch = async () => res; };
  const caught = (promise) => promise.then((v) => ({ value: v }), (e) => ({ error: e }));

  answerWith(new Response('{"error":"invalid_grant"}', { status: 400 }));
  const smallRefusal = await caught(refreshAntigravityAccessToken('r', 's', 'c'));
  answerWith(longBody(400, '{"error":"invalid_grant","pad":"'));
  const longRefusal = await caught(refreshAntigravityAccessToken('r', 's', 'c'));
  const refusalPulls = pulls;
  check('a refresh refusal past the bound is cancelled and gives the status with no detail from the body, where a small one gives its code',
    smallRefusal.error instanceof AntigravityRefreshError && smallRefusal.error.message.includes('invalid_grant')
    && longRefusal.error instanceof AntigravityRefreshError && longRefusal.error.status === 400 && !longRefusal.error.message.includes('invalid_grant')
    && refusalPulls < 50 && CONTROL_BODY_LIMIT === 64 * 1024, `${longRefusal.error?.message} ${refusalPulls}`);

  answerWith(longBody(200, '{"access_token":"at","expires_in":3600,"pad":"'));
  const longTokens = await caught(refreshAntigravityAccessToken('r', 's', 'c'));
  const tokenPulls = pulls;
  answerWith(longBody(400, '{"error":"invalid_grant","pad":"'));
  const longExchange = await caught(exchangeAntigravityCode('code', 'verifier', 's'));
  check('a 200 token answer past the bound is an error that names the status, not an answer without tokens; a sign-in refusal past it names the status alone',
    longTokens.error instanceof Error && longTokens.error.message.includes('the Google token endpoint answered (200) with more than 64 KiB') && !longTokens.error.message.includes('without an access token') && tokenPulls < 50
    && longExchange.error instanceof Error && longExchange.error.message === 'Google refused the sign-in code (400)' && pulls < 50,
    `${longTokens.error?.message} ${tokenPulls} | ${longExchange.error?.message} ${pulls}`);

  answerWith(longBody(403, '{"error":{"message":"denied '));
  const longLookup = await caught(loadAntigravityProject('at'));
  const lookupPulls = pulls;
  answerWith(longBody(200, '{"cloudaicompanionProject":"proj-long","pad":"'));
  const longProject = await caught(loadAntigravityProject('at'));
  check('the project lookup is read within the bound too: a refusal past it carries no body text, and a 200 past it is an error that names the status, not an account with no project',
    longLookup.error instanceof Error && longLookup.error.message === 'Antigravity refused the account (403): ' && lookupPulls < 50
    && longProject.error instanceof Error && longProject.error.message.includes('the Antigravity project lookup answered (200) with more than 64 KiB') && pulls < 50,
    `${longLookup.error?.message} ${lookupPulls} | ${longProject.error?.message} ${JSON.stringify(longProject.value)} ${pulls}`);
  globalThis.fetch = realFetch;
}

console.log(`\n${pass} pass, ${fail} fail`);
stub.close();
process.exit(fail ? 1 : 0);
