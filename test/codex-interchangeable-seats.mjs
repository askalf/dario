#!/usr/bin/env node
// When a ChatGPT seat can take a request routed on another seat's model list:
// its own list is fresh, was read by the login it holds now, and names the
// same models. Anything else says no and is read in the background. The
// backend is a fetch stub.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sandbox = await mkdtemp(join(tmpdir(), 'dario-codex-interchangeable-'));
process.env['HOME'] = sandbox;
process.env['USERPROFILE'] = sandbox;
const accountsDir = join(sandbox, '.dario', 'codex-accounts');
await mkdir(accountsDir, { recursive: true });

const FAR_FUTURE = Date.now() + 6 * 60 * 60 * 1000;
const seat = (alias, grantedAt = 1_000) => ({ alias, accessToken: `at-${alias}`, refreshToken: `rt-${alias}`, expiresAt: FAR_FUTURE, grantedAt });
const SEATS = ['alpha', 'bravo', 'charlie', 'delta'];
for (const alias of SEATS) await writeFile(join(accountsDir, `${alias}.json`), JSON.stringify(seat(alias)));

// What the backend lists for each seat; null answers 503.
const lists = {
  alpha: ['gpt-a', 'gpt-b'],
  bravo: ['GPT-B', 'gpt-a'],
  charlie: ['gpt-a', 'gpt-b', 'gpt-c'],
  delta: null,
};
const ROUTED = ['gpt-a', 'gpt-b'];
const reads = [];
// A read of this seat waits until the test lets it go.
let gate = null;
globalThis.fetch = async (input, init) => {
  const headers = new Headers(init?.headers ?? {});
  const alias = /at-([a-z]+)/.exec(headers.get('authorization') ?? '')?.[1] ?? null;
  reads.push(alias);
  if (gate && gate.alias === alias) await gate.open;
  const slugs = lists[alias];
  if (!slugs) return new Response('{"error":"down"}', { status: 503, headers: { 'content-type': 'application/json' } });
  return new Response(JSON.stringify({ models: slugs.map((slug) => ({ slug, visibility: 'list' })) }), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
};

const { codexSeatHasSameModels, getCodexModelSlugs, peekCodexModelSlugs, clearCodexModelCache, _codexBackgroundListReadsSettled } =
  await import('../dist/codex-backend.js');

let pass = 0, fail = 0;
function check(label, cond, ...rest) {
  if (cond) { console.log(`  OK ${label}`); pass++; }
  else { console.log(`  FAIL ${label}`, ...rest); fail++; }
}
const header = (label) => console.log(`\n=== ${label} ===`);
const readsOf = (alias) => reads.filter((a) => a === alias).length;
const MINUTE = 60_000;
// Run `fn` with the clock moved forward, then put the clock back.
const realNow = Date.now;
async function later(ms, fn) {
  Date.now = () => realNow() + ms;
  try { return await fn(); } finally { Date.now = realNow; }
}

header('a list that was never read says no, and is read in the background');
{
  check('an unread seat does not stand in', codexSeatHasSameModels(seat('bravo'), ROUTED) === false);
  check('asking again while the read runs starts no second read', codexSeatHasSameModels(seat('bravo'), ROUTED) === false);
  await _codexBackgroundListReadsSettled();
  check('its list was read once', readsOf('bravo') === 1, reads.join(','));
  check('and is now cached', peekCodexModelSlugs('bravo')?.length === 2);
}

header('a fresh list naming the same models stands in');
{
  check('order and letter case do not matter', codexSeatHasSameModels(seat('bravo'), ROUTED) === true);
  check('nor do they in the routed list', codexSeatHasSameModels(seat('bravo'), ['GPT-A', 'gpt-b']) === true);
  check('a fresh list starts no read', readsOf('bravo') === 1, reads.join(','));
}

header('a seat whose list differs does not stand in');
{
  await getCodexModelSlugs(seat('charlie'));
  check('one more model on the seat says no', codexSeatHasSameModels(seat('charlie'), ROUTED) === false);
  check('one more model in the routed list says no', codexSeatHasSameModels(seat('bravo'), ['gpt-a', 'gpt-b', 'gpt-c']) === false);
  check('a routed list with nothing in it is not matched by a seat that lists models', codexSeatHasSameModels(seat('bravo'), []) === false);
  check('a differing list is fresh, so it starts no read', readsOf('charlie') === 1 && readsOf('bravo') === 1, reads.join(','));
}

header('a list read by a login since replaced under the alias does not stand in');
{
  check('the login that read the list stands in', codexSeatHasSameModels(seat('bravo', 1_000), ROUTED) === true);
  const readded = seat('bravo', 2_000);
  const before = readsOf('bravo');
  check('the same alias holding a later login does not', codexSeatHasSameModels(readded, ROUTED) === false);
  await _codexBackgroundListReadsSettled();
  check('no background read starts within a minute of the last one', readsOf('bravo') === before, reads.join(','));
  await later(MINUTE + 1000, async () => {
    check('a minute on it still does not', codexSeatHasSameModels(readded, ROUTED) === false);
    await _codexBackgroundListReadsSettled();
    check('the later login read its own list, though the old one was inside its lifetime', readsOf('bravo') === before + 1, reads.join(','));
    check('and stands in on it', codexSeatHasSameModels(readded, ROUTED) === true);
    check('the login it replaced no longer does', codexSeatHasSameModels(seat('bravo', 1_000), ROUTED) === false);
  });
  await _codexBackgroundListReadsSettled();
}

header('a list past its lifetime says no and is read again');
{
  clearCodexModelCache();
  await getCodexModelSlugs(seat('bravo'));
  const before = readsOf('bravo');
  check('just inside the lifetime the seat still stands in',
    await later(9 * MINUTE, () => codexSeatHasSameModels(seat('bravo'), ROUTED)) === true);
  await later(10 * MINUTE + 1000, async () => {
    check('past it the seat does not', codexSeatHasSameModels(seat('bravo'), ROUTED) === false);
    await _codexBackgroundListReadsSettled();
    check('its list was asked for again', readsOf('bravo') === before + 1, reads.join(','));
    check('and the seat stands in again on the new read', codexSeatHasSameModels(seat('bravo'), ROUTED) === true);
  });
}

header('a list that could not be read says no, and the backend is not asked for it again for a minute');
{
  check('a seat whose list was never read does not stand in', codexSeatHasSameModels(seat('delta'), ROUTED) === false);
  await _codexBackgroundListReadsSettled();
  check('its list was asked for once', readsOf('delta') === 1, reads.join(','));
  check('the failed background read leaves the seat unread, not listing nothing', peekCodexModelSlugs('delta') === null, JSON.stringify(peekCodexModelSlugs('delta')));
  check('the failed read leaves it out', codexSeatHasSameModels(seat('delta'), ROUTED) === false);
  await _codexBackgroundListReadsSettled();
  check('and starts no new read inside a minute', readsOf('delta') === 1, reads.join(','));
  await later(MINUTE + 1000, async () => {
    check('after a minute it still says no', codexSeatHasSameModels(seat('delta'), ROUTED) === false);
    await _codexBackgroundListReadsSettled();
    check('and its list is asked for once more', readsOf('delta') === 2, reads.join(','));
  });
}

header('a request that reads the list itself keeps a failed read, as before');
{
  clearCodexModelCache();
  const slugs = await getCodexModelSlugs(seat('delta'));
  check('the request gets an empty list', slugs.length === 0);
  check('and the failure is kept', peekCodexModelSlugs('delta')?.length === 0, JSON.stringify(peekCodexModelSlugs('delta')));
  const before = readsOf('delta');
  await getCodexModelSlugs(seat('delta'));
  check('so the next request does not ask the backend again', readsOf('delta') === before, reads.join(','));
}

header('a request that joins a background read keeps its failure too');
{
  clearCodexModelCache();
  await _codexBackgroundListReadsSettled();
  let open;
  gate = { alias: 'delta', open: new Promise((r) => { open = r; }) };
  codexSeatHasSameModels(seat('delta'), ROUTED);
  // Let the background read reach the backend before the request asks.
  await new Promise((r) => setTimeout(r, 30));
  const before = readsOf('delta');
  const joined = getCodexModelSlugs(seat('delta'));
  open();
  gate = null;
  check('the request gets an empty list', (await joined).length === 0);
  await _codexBackgroundListReadsSettled();
  check('from the read already running', readsOf('delta') === before, reads.join(','));
  check('and the failure is kept for the next request', peekCodexModelSlugs('delta')?.length === 0, JSON.stringify(peekCodexModelSlugs('delta')));
}

header('a list kept from before a failed read is not treated as fresh');
{
  clearCodexModelCache();
  await getCodexModelSlugs(seat('bravo'));
  check('the seat stands in while its read is good', codexSeatHasSameModels(seat('bravo'), ROUTED) === true);
  // bravo's list goes past its lifetime and the next read fails: the old names are kept for a minute.
  lists.bravo = null;
  await later(10 * MINUTE + 1000, async () => {
    await getCodexModelSlugs(seat('bravo'));
    check('the old names are still what a status read shows', peekCodexModelSlugs('bravo')?.length === 2);
    check('but the seat no longer stands in', codexSeatHasSameModels(seat('bravo'), ROUTED) === false);
  });
  lists.bravo = ['GPT-B', 'gpt-a'];
}

header('two reads of one seat at once are one request to the backend');
{
  clearCodexModelCache();
  await _codexBackgroundListReadsSettled();
  const before = readsOf('alpha');
  let open;
  gate = { alias: 'alpha', open: new Promise((r) => { open = r; }) };
  // A background read and two foreground reads of the same seat, all before the backend answers.
  codexSeatHasSameModels(seat('alpha'), ROUTED);
  const one = getCodexModelSlugs(seat('alpha'));
  const two = getCodexModelSlugs(seat('alpha'));
  await new Promise((r) => setTimeout(r, 30));
  open();
  gate = null;
  const [a, b] = await Promise.all([one, two]);
  await _codexBackgroundListReadsSettled();
  check('the backend was asked once', readsOf('alpha') === before + 1, reads.join(','));
  check('every caller got that answer', a.length === 2 && b.length === 2, `${a.length} ${b.length}`);
  check('and the seat stands in on it', codexSeatHasSameModels(seat('alpha'), ROUTED) === true);
}

await _codexBackgroundListReadsSettled();
await rm(sandbox, { recursive: true, force: true });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
