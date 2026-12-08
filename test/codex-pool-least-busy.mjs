#!/usr/bin/env node
// Placement by load for ChatGPT seats: which seat a new conversation takes,
// who owns a hold, and what the pick falls back to. No network: the seats are
// files in a sandbox home, and "interchangeable" is a function the test passes.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sandbox = await mkdtemp(join(tmpdir(), 'dario-codex-least-busy-'));
process.env['HOME'] = sandbox;
process.env['USERPROFILE'] = sandbox;
delete process.env['DARIO_CODEX_ACCOUNT'];
const accountsDir = join(sandbox, '.dario', 'codex-accounts');
await mkdir(accountsDir, { recursive: true });

const FAR_FUTURE = Date.now() + 60 * 60 * 1000;
for (const alias of ['alpha', 'bravo', 'charlie', 'drained']) {
  await writeFile(join(accountsDir, `${alias}.json`), JSON.stringify({
    alias, accessToken: `at-${alias}`, refreshToken: `rt-${alias}`, expiresAt: FAR_FUTURE,
  }));
}

const accounts = await import('../dist/codex-accounts.js');
const usage = await import('../dist/codex-usage.js');
const {
  selectCodexAccount, claimCodexAccount, codexInFlightStart, codexInFlightEnd, codexSeatLoad,
  rebindCodexSticky, codexStickyAliasFor, noteCodexDecline, _resetCodexPoolForTest,
} = accounts;

let pass = 0, fail = 0;
function check(label, cond, ...rest) {
  if (cond) { console.log(`  OK ${label}`); pass++; }
  else { console.log(`  FAIL ${label}`, ...rest); fail++; }
}
function header(label) {
  console.log(`\n=== ${label} ===`);
}
const same = () => true;
const loads = () => ['alpha', 'bravo', 'charlie', 'drained'].map((a) => `${a}=${codexSeatLoad(a)}`).join(' ');

// Headroom order is alpha, bravo, charlie; drained is under the floor.
const WEEK = 7 * 24 * 60;
function used(alias, percent) {
  usage.recordCodexUsage(alias, {
    primary: { usedPercent: percent, windowMinutes: WEEK, resetAt: Date.now() + 5 * 864e5 },
    secondary: null, limitReached: null, observedAt: Date.now(), source: 'headers',
  });
}
used('alpha', 10);
used('bravo', 40);
used('charlie', 50);
used('drained', 100);

header('without a say on which seats are interchangeable, the pick is the order alone');
{
  _resetCodexPoolForTest();
  const claims = [];
  for (let i = 0; i < 3; i++) claims.push(await claimCodexAccount());
  check('every pick is the first seat in the order', claims.map((c) => c.account.alias).join(',') === 'alpha,alpha,alpha');
  check('and each one is held', codexSeatLoad('alpha') === 3, loads());
  check('no pick has another seat to fall back to', claims.every((c) => c.fallBackToOrder() === null));
  for (const c of claims) c.release();
  check('the holds are dropped', codexSeatLoad('alpha') === 0, loads());
}

header('a burst of new conversations spreads over the interchangeable seats above the floor');
{
  _resetCodexPoolForTest();
  const claims = [];
  for (let i = 0; i < 6; i++) claims.push(await claimCodexAccount({ interchangeable: same }));
  const picks = claims.map((c) => c.account.alias).join(',');
  check('the order breaks ties, and each pick counts as busy for the next', picks === 'alpha,bravo,charlie,alpha,bravo,charlie', picks);
  check('the seat under the floor takes nothing', !picks.includes('drained'));
  for (const c of claims) c.release();
  check('every hold is dropped', loads() === 'alpha=0 bravo=0 charlie=0 drained=0', loads());
}

header('an idle pool asks nothing and picks as before');
{
  _resetCodexPoolForTest();
  let asked = 0;
  const claim = await claimCodexAccount({ interchangeable: () => { asked++; return true; } });
  check('the first seat in the order is picked', claim.account.alias === 'alpha');
  check('no seat was less busy, so none was asked about', asked === 0, asked);
  claim.release();
}

header('a seat that is not interchangeable with the first is passed over, however idle');
{
  _resetCodexPoolForTest();
  const pairs = [];
  const notBravo = (a, b) => { pairs.push(`${a.alias}>${b.alias}`); return b.alias !== 'bravo'; };
  const claims = [];
  for (let i = 0; i < 4; i++) claims.push(await claimCodexAccount({ interchangeable: notBravo }));
  const picks = claims.map((c) => c.account.alias).join(',');
  check('load places requests on alpha and charlie only', picks === 'alpha,charlie,alpha,charlie', picks);
  check('each seat is compared with the first seat in the order', pairs.every((p) => p.startsWith('alpha>')), pairs.join(' '));
  for (const c of claims) c.release();
}

header('a hold belongs to the request that placed it');
{
  _resetCodexPoolForTest();
  const a = await claimCodexAccount();
  const b = await claimCodexAccount();
  check('two requests hold alpha', codexSeatLoad('alpha') === 2, loads());
  a.release();
  a.release();
  check('releasing one twice drops one hold, not both', codexSeatLoad('alpha') === 1, loads());
  b.release();
  check('the other request drops its own', codexSeatLoad('alpha') === 0, loads());
}

header('a hold nobody dropped lapses');
{
  _resetCodexPoolForTest();
  await claimCodexAccount();
  check('held now', codexSeatLoad('alpha') === 1, loads());
  check('still held just before 15 s', codexSeatLoad('alpha', Date.now() + 14_000) === 1);
  check('gone after 15 s', codexSeatLoad('alpha', Date.now() + 15_100) === 0);
}

header('requests being forwarded count as load');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  codexInFlightStart('alpha');
  codexInFlightStart('bravo');
  const claim = await claimCodexAccount({ interchangeable: same });
  check('the idle seat takes the new conversation', claim.account.alias === 'charlie', claim.account.alias);
  claim.release();
  codexInFlightEnd('alpha');
  codexInFlightEnd('alpha');
  codexInFlightEnd('bravo');
  check('ending the forwards clears the load', loads() === 'alpha=0 bravo=0 charlie=0 drained=0', loads());
  codexInFlightEnd('alpha');
  check('an extra end does not go below zero', codexSeatLoad('alpha') === 0);
}

header('selectCodexAccount still reads no load and places no hold');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const picked = await selectCodexAccount();
  check('the first seat in the order, busy or not', picked.alias === 'alpha', picked.alias);
  check('nothing was held', codexSeatLoad('alpha') === 1 && codexSeatLoad('bravo') === 0, loads());
  codexInFlightEnd('alpha');
}

header('a conversation binds to the seat load chose and stays there');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const one = await claimCodexAccount({ stickyKey: 'conv', interchangeable: same });
  check('turn one goes to the less busy seat', one.account.alias === 'bravo', one.account.alias);
  check('and binds the conversation to it', codexStickyAliasFor('conv') === 'bravo');
  one.release();
  codexInFlightEnd('alpha');
  codexInFlightStart('bravo');
  codexInFlightStart('bravo');
  const two = await claimCodexAccount({ stickyKey: 'conv', interchangeable: same });
  check('turn two returns to its seat though it is now the busiest', two.account.alias === 'bravo', two.account.alias);
  check('a bound turn has no other seat to fall back to', two.fallBackToOrder() === null);
  two.release();
  codexInFlightEnd('bravo');
  codexInFlightEnd('bravo');
}

header('a load-chosen seat gives way to the seat the order alone gives');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const claim = await claimCodexAccount({ stickyKey: 'conv', interchangeable: same });
  check('load chose bravo', claim.account.alias === 'bravo' && codexSeatLoad('bravo') === 1, loads());
  const seat = claim.fallBackToOrder();
  check('the fallback is the first seat in the order', seat?.alias === 'alpha' && claim.account.alias === 'alpha');
  check('the hold moved with it', codexSeatLoad('bravo') === 0 && codexSeatLoad('alpha') === 2, loads());
  check('the conversation moved with it', codexStickyAliasFor('conv') === 'alpha');
  check('there is no second fallback', claim.fallBackToOrder() === null);
  claim.release();
  check('release drops the moved hold', codexSeatLoad('alpha') === 1, loads());
  codexInFlightEnd('alpha');
}

header('the fallback leaves a binding another request has moved since');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const claim = await claimCodexAccount({ stickyKey: 'conv', interchangeable: same });
  check('load chose bravo', claim.account.alias === 'bravo');
  rebindCodexSticky('conv', 'charlie');
  claim.fallBackToOrder();
  check('the conversation stays where the other request put it', codexStickyAliasFor('conv') === 'charlie');
  claim.release();
  codexInFlightEnd('alpha');
}

header('load never picks a cooling seat, and never leaves a first seat that is under the floor');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  noteCodexDecline('bravo', 60_000);
  const one = await claimCodexAccount({ interchangeable: same });
  check('the cooling seat is skipped for the next idle one', one.account.alias === 'charlie', one.account.alias);
  one.release();
  codexInFlightEnd('alpha');

  noteCodexDecline('alpha', 60_000);
  noteCodexDecline('charlie', 60_000);
  codexInFlightStart('drained');
  const two = await claimCodexAccount({ interchangeable: same });
  check('with only the under-floor seat askable, it is picked as before', two.account.alias === 'drained', two.account.alias);
  two.release();
  codexInFlightEnd('drained');
}

header('a pinned seat is held, and load does not move it');
{
  _resetCodexPoolForTest();
  process.env['DARIO_CODEX_ACCOUNT'] = 'charlie';
  codexInFlightStart('charlie');
  const claim = await claimCodexAccount({ interchangeable: same });
  check('the pin is honoured', claim.account.alias === 'charlie', claim.account.alias);
  check('and held', codexSeatLoad('charlie') === 2, loads());
  check('with no fallback', claim.fallBackToOrder() === null);
  claim.release();
  codexInFlightEnd('charlie');
  delete process.env['DARIO_CODEX_ACCOUNT'];
}

await rm(sandbox, { recursive: true, force: true });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
