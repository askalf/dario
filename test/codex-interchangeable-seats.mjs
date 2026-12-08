#!/usr/bin/env node
// When two ChatGPT seats count as interchangeable for placement by load: both
// model lists fresh and naming the same models. A list that is not fresh says
// no and is read in the background. The backend is a fetch stub.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sandbox = await mkdtemp(join(tmpdir(), 'dario-codex-interchangeable-'));
process.env['HOME'] = sandbox;
process.env['USERPROFILE'] = sandbox;
const accountsDir = join(sandbox, '.dario', 'codex-accounts');
await mkdir(accountsDir, { recursive: true });

const FAR_FUTURE = Date.now() + 6 * 60 * 60 * 1000;
const seat = (alias) => ({ alias, accessToken: `at-${alias}`, refreshToken: `rt-${alias}`, expiresAt: FAR_FUTURE });
const SEATS = ['alpha', 'bravo', 'charlie', 'delta'];
for (const alias of SEATS) await writeFile(join(accountsDir, `${alias}.json`), JSON.stringify(seat(alias)));

// What the backend lists for each seat; null answers 503.
const lists = {
  alpha: ['gpt-a', 'gpt-b'],
  bravo: ['GPT-B', 'gpt-a'],
  charlie: ['gpt-a', 'gpt-b', 'gpt-c'],
  delta: null,
};
const reads = [];
globalThis.fetch = async (input, init) => {
  const headers = new Headers(init?.headers ?? {});
  const alias = /at-([a-z]+)/.exec(headers.get('authorization') ?? '')?.[1] ?? null;
  reads.push(alias);
  const slugs = lists[alias];
  if (!slugs) return new Response('{"error":"down"}', { status: 503, headers: { 'content-type': 'application/json' } });
  return new Response(JSON.stringify({ models: slugs.map((slug) => ({ slug, visibility: 'list' })) }), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
};

const { interchangeableCodexSeats, getCodexModelSlugs, peekCodexModelSlugs, clearCodexModelCache, _codexBackgroundListReadsSettled } =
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

header('lists that were never read say no, and are read in the background');
{
  check('two unread seats are not interchangeable', interchangeableCodexSeats(seat('alpha'), seat('bravo')) === false);
  check('asking again while the reads run starts no second read', interchangeableCodexSeats(seat('alpha'), seat('bravo')) === false);
  await _codexBackgroundListReadsSettled();
  check('each list was read once', readsOf('alpha') === 1 && readsOf('bravo') === 1, reads.join(','));
  check('and the lists are now cached', peekCodexModelSlugs('alpha')?.length === 2 && peekCodexModelSlugs('bravo')?.length === 2);
}

header('fresh lists naming the same models are interchangeable');
{
  check('order and letter case do not matter', interchangeableCodexSeats(seat('alpha'), seat('bravo')) === true);
  check('the answer does not depend on which seat is named first', interchangeableCodexSeats(seat('bravo'), seat('alpha')) === true);
  check('a fresh pair starts no read', readsOf('alpha') === 1 && readsOf('bravo') === 1, reads.join(','));
}

header('a seat that lists another model is not interchangeable');
{
  await getCodexModelSlugs(seat('charlie'));
  check('one more model on one side says no', interchangeableCodexSeats(seat('alpha'), seat('charlie')) === false);
  check('from either side', interchangeableCodexSeats(seat('charlie'), seat('alpha')) === false);
}

header('a list past its lifetime says no and is read again');
{
  check('just inside the lifetime the pair still matches',
    await later(9 * MINUTE, () => interchangeableCodexSeats(seat('alpha'), seat('bravo'))) === true);
  await later(10 * MINUTE + 1000, async () => {
    check('past it the pair does not match', interchangeableCodexSeats(seat('alpha'), seat('bravo')) === false);
    await _codexBackgroundListReadsSettled();
    check('both lists were asked for again', readsOf('alpha') === 2 && readsOf('bravo') === 2, reads.join(','));
    check('and the pair matches again on the new reads', interchangeableCodexSeats(seat('alpha'), seat('bravo')) === true);
  });
}

header('a list that could not be read says no, and is not asked for again for a minute');
{
  check('a seat whose list was never read is not interchangeable', interchangeableCodexSeats(seat('alpha'), seat('delta')) === false);
  await _codexBackgroundListReadsSettled();
  check('its list was asked for once', readsOf('delta') === 1, reads.join(','));
  check('the failed read leaves it not interchangeable', interchangeableCodexSeats(seat('alpha'), seat('delta')) === false);
  await _codexBackgroundListReadsSettled();
  check('and starts no new read inside a minute', readsOf('delta') === 1, reads.join(','));
  await later(MINUTE + 1000, async () => {
    check('after a minute it still says no', interchangeableCodexSeats(seat('alpha'), seat('delta')) === false);
    await _codexBackgroundListReadsSettled();
    check('and its list is asked for once more', readsOf('delta') === 2, reads.join(','));
  });
}

header('a list kept from before a failed read is not treated as fresh');
{
  clearCodexModelCache();
  await getCodexModelSlugs(seat('alpha'));
  await getCodexModelSlugs(seat('bravo'));
  check('the pair matches while both reads are good', interchangeableCodexSeats(seat('alpha'), seat('bravo')) === true);
  // bravo's list goes past its lifetime and the next read fails: the old names are kept for a minute.
  lists.bravo = null;
  await later(10 * MINUTE + 1000, async () => {
    await getCodexModelSlugs(seat('bravo'));
    await getCodexModelSlugs(seat('alpha'));
    check('the old names are still what a status read shows', peekCodexModelSlugs('bravo')?.length === 2);
    check('but the pair no longer matches', interchangeableCodexSeats(seat('alpha'), seat('bravo')) === false);
  });
  lists.bravo = ['GPT-B', 'gpt-a'];
}

await _codexBackgroundListReadsSettled();
await rm(sandbox, { recursive: true, force: true });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
