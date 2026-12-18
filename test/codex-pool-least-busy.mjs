#!/usr/bin/env node
// Placement by load for ChatGPT seats: which seat a routed request forwards
// to, who owns a hold, and how a chosen seat is given back. No network: the
// seats are files in a sandbox home, and "stands in" is a function the test
// passes.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sandbox = await mkdtemp(join(tmpdir(), 'dario-codex-least-busy-'));
process.env['HOME'] = sandbox;
process.env['USERPROFILE'] = sandbox;
delete process.env['DARIO_CODEX_ACCOUNT'];
delete process.env['DARIO_CODEX_MAX_INFLIGHT_PER_SEAT'];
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
  selectCodexAccount, pickCodexAccount, claimCodexSeat, codexOverflowThreshold, codexInFlightStart, codexInFlightEnd, codexSeatLoad,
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
const any = () => true;
const loads = () => ['alpha', 'bravo', 'charlie', 'drained'].map((a) => `${a}=${codexSeatLoad(a)}`).join(' ');
// What the proxy does for one request: route on the picked seat, claim a seat to forward to, and settle on it.
const claimFor = (pick, opts = {}) => claimCodexSeat(pick.account, {
  stickyKey: opts.stickyKey,
  binding: pick.binding,
  standsIn: pick.fromOrder ? opts.standsIn : undefined,
});
async function place(opts = {}) {
  const pick = await pickCodexAccount(undefined, { stickyKey: opts.stickyKey });
  const claim = await claimFor(pick, opts);
  if (!claim.settle()) claim.backToRouted();
  return { pick, claim };
}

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

header('the pick says which step gave the seat');
{
  _resetCodexPoolForTest();
  const fresh = await pickCodexAccount(undefined, { stickyKey: 'conv' });
  check('a new conversation takes the first seat in the order', fresh.account.alias === 'alpha' && fresh.fromOrder === true);
  check('and the pick marks the binding it made', typeof fresh.binding === 'symbol');
  const bound = await pickCodexAccount(undefined, { stickyKey: 'conv' });
  check('its next turn takes the bound seat, not from the order', bound.account.alias === 'alpha' && bound.fromOrder === false);
  check('and made no binding', bound.binding === null);
  const keyless = await pickCodexAccount();
  check('a request with no conversation is from the order and binds nothing', keyless.fromOrder === true && keyless.binding === null);
  process.env['DARIO_CODEX_ACCOUNT'] = 'charlie';
  const pinned = await pickCodexAccount();
  check('a pinned seat is not from the order', pinned.account.alias === 'charlie' && pinned.fromOrder === false);
  delete process.env['DARIO_CODEX_ACCOUNT'];
  check('selectCodexAccount gives the same seat', (await selectCodexAccount()).alias === 'alpha');
}

header('with no say on which seats stand in, the claim is the routed seat');
{
  _resetCodexPoolForTest();
  const first = await selectCodexAccount();
  const claims = [];
  for (let i = 0; i < 3; i++) claims.push(await claimCodexSeat(first));
  check('every claim is the routed seat', claims.map((c) => c.account.alias).join(',') === 'alpha,alpha,alpha');
  check('and each one is held', codexSeatLoad('alpha') === 3, loads());
  for (const c of claims) c.backToRouted();
  check('giving back a seat that was never swapped changes nothing', codexSeatLoad('alpha') === 3, loads());
  for (const c of claims) c.release();
  check('the holds are dropped', codexSeatLoad('alpha') === 0, loads());
}

header('a burst of new conversations spreads over the seats that stand in, above the floor');
{
  _resetCodexPoolForTest();
  const claims = [];
  for (let i = 0; i < 6; i++) claims.push((await place({ standsIn: any })).claim);
  const picks = claims.map((c) => c.account.alias).join(',');
  check('the order breaks ties, and each claim counts as load for the next', picks === 'alpha,bravo,charlie,alpha,bravo,charlie', picks);
  check('the seat under the floor takes nothing', !picks.includes('drained'));
  for (const c of claims) c.release();
  check('every hold is dropped', loads() === 'alpha=0 bravo=0 charlie=0 drained=0', loads());
}

header('a strategy that names the seat to spend first keeps its seat, however busy');
{
  const { DEFAULT_POOL_HEADROOM_FLOOR: floor } = await import('../dist/pool.js');
  for (const strategy of ['fill-first', 'expiring-first']) {
    _resetCodexPoolForTest();
    accounts.setCodexRouting({ strategy, floor });
    // One conversation is being served on alpha; bravo and charlie are idle and stand in.
    codexInFlightStart('alpha');
    const { pick, claim } = await place({ standsIn: any });
    check(`${strategy}: a second conversation is routed on the first seat in its order`, pick.account.alias === 'alpha', pick.account.alias);
    check(`${strategy}: and is forwarded there, not on an idle seat`, claim.account.alias === 'alpha', claim.account.alias);
    claim.release();
    codexInFlightEnd('alpha');
  }
  _resetCodexPoolForTest();
  accounts.setCodexRouting({ strategy: 'headroom', floor });
  codexInFlightStart('alpha');
  const { claim } = await place({ standsIn: any });
  check('headroom: the same second conversation goes to the idle seat', claim.account.alias === 'bravo', claim.account.alias);
  claim.release();
  codexInFlightEnd('alpha');
}

header('an idle pool asks nothing and forwards to the routed seat');
{
  _resetCodexPoolForTest();
  let asked = 0;
  const { claim } = await place({ standsIn: () => { asked++; return true; } });
  check('the routed seat is kept', claim.account.alias === 'alpha');
  check('no seat was less busy, so none was asked about', asked === 0, asked);
  claim.release();
}

header('a seat that does not stand in is passed over, however idle');
{
  _resetCodexPoolForTest();
  const asked = [];
  const notBravo = (seat) => { asked.push(seat.alias); return seat.alias !== 'bravo'; };
  const claims = [];
  for (let i = 0; i < 4; i++) claims.push((await place({ standsIn: notBravo })).claim);
  const picks = claims.map((c) => c.account.alias).join(',');
  check('load places requests on alpha and charlie only', picks === 'alpha,charlie,alpha,charlie', picks);
  check('the routed seat itself is never asked about', !asked.includes('alpha'), asked.join(','));
  for (const c of claims) c.release();
}

header('a hold belongs to the request that placed it');
{
  _resetCodexPoolForTest();
  const first = await selectCodexAccount();
  const a = await claimCodexSeat(first);
  const b = await claimCodexSeat(first);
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
  await claimCodexSeat(await selectCodexAccount());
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
  const { claim } = await place({ standsIn: any });
  check('the idle seat takes the new conversation', claim.account.alias === 'charlie', claim.account.alias);
  claim.release();
  codexInFlightEnd('alpha');
  codexInFlightEnd('alpha');
  codexInFlightEnd('bravo');
  check('ending the forwards clears the load', loads() === 'alpha=0 bravo=0 charlie=0 drained=0', loads());
  codexInFlightEnd('alpha');
  check('an extra end does not go below zero', codexSeatLoad('alpha') === 0);
}

header('picking a seat reads no load and places no hold');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const picked = await selectCodexAccount();
  check('the first seat in the order, busy or not', picked.alias === 'alpha', picked.alias);
  check('nothing was held', codexSeatLoad('alpha') === 1 && codexSeatLoad('bravo') === 0, loads());
  codexInFlightEnd('alpha');
}

header('a conversation follows the seat load chose and stays there');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const one = await place({ stickyKey: 'conv', standsIn: any });
  check('turn one is routed on the first seat', one.pick.account.alias === 'alpha' && one.pick.fromOrder);
  check('and forwards to the less busy one', one.claim.account.alias === 'bravo', one.claim.account.alias);
  check('the conversation is bound to the seat that serves it', codexStickyAliasFor('conv') === 'bravo');
  one.claim.release();
  codexInFlightEnd('alpha');
  codexInFlightStart('bravo');
  codexInFlightStart('bravo');
  const two = await place({ stickyKey: 'conv', standsIn: any });
  check('turn two is picked from the binding, not the order', two.pick.account.alias === 'bravo' && !two.pick.fromOrder);
  check('and stays on its seat though it is now the busiest', two.claim.account.alias === 'bravo', two.claim.account.alias);
  two.claim.release();
  codexInFlightEnd('bravo');
  codexInFlightEnd('bravo');
}

header('a chosen seat is given back for the routed one, and the conversation never left it');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const pick = await pickCodexAccount(undefined, { stickyKey: 'conv' });
  const claim = await claimFor(pick, { stickyKey: 'conv', standsIn: any });
  check('load chose bravo', claim.account.alias === 'bravo' && codexSeatLoad('bravo') === 1, loads());
  check('the conversation is not moved before the seat is settled on', codexStickyAliasFor('conv') === 'alpha');
  claim.backToRouted();
  check('the claim is the routed seat again', claim.account.alias === 'alpha');
  check('the hold moved with it', codexSeatLoad('bravo') === 0 && codexSeatLoad('alpha') === 2, loads());
  check('the conversation is on the routed seat', codexStickyAliasFor('conv') === 'alpha');
  claim.backToRouted();
  check('giving back twice holds the seat once', codexSeatLoad('alpha') === 2, loads());
  check('settling on the routed seat has nothing to do', claim.settle() === true && codexStickyAliasFor('conv') === 'alpha');
  claim.release();
  check('release drops the moved hold', codexSeatLoad('alpha') === 1, loads());
  codexInFlightEnd('alpha');
}

header('two requests of one conversation, both picked before either claims, share the routed seat');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const a = await pickCodexAccount(undefined, { stickyKey: 'conv' });
  const b = await pickCodexAccount(undefined, { stickyKey: 'conv' });
  check('both are routed on alpha', a.account.alias === 'alpha' && b.account.alias === 'alpha' && a.fromOrder && !b.fromOrder);
  const claimA = await claimFor(a, { stickyKey: 'conv', standsIn: any });
  const claimB = await claimFor(b, { stickyKey: 'conv', standsIn: any });
  check('the first is not moved to the less busy seat', claimA.account.alias === 'alpha', claimA.account.alias);
  check('the second keeps the bound seat', claimB.account.alias === 'alpha', claimB.account.alias);
  check('the conversation is on one seat', codexStickyAliasFor('conv') === 'alpha');
  claimA.release();
  claimB.release();
  codexInFlightEnd('alpha');
}

header('a request of the conversation picked between the claim and the settle keeps both on the routed seat');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const a = await pickCodexAccount(undefined, { stickyKey: 'conv' });
  const claimA = await claimFor(a, { stickyKey: 'conv', standsIn: any });
  check('load chose bravo for the first', claimA.account.alias === 'bravo', claimA.account.alias);
  const b = await pickCodexAccount(undefined, { stickyKey: 'conv' });
  check('the second is given the routed seat', b.account.alias === 'alpha' && !b.fromOrder, b.account.alias);
  check('so the first cannot settle on bravo', claimA.settle() === false);
  check('and nothing was moved by trying', codexStickyAliasFor('conv') === 'alpha' && claimA.account.alias === 'bravo');
  claimA.backToRouted();
  check('it goes back to the routed seat', claimA.account.alias === 'alpha' && codexSeatLoad('bravo') === 0, loads());
  claimA.release();
  codexInFlightEnd('alpha');
}

header('a conversation whose binding was moved by a failover is not moved again by load');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const pick = await pickCodexAccount(undefined, { stickyKey: 'conv' });
  rebindCodexSticky('conv', 'charlie');
  const claim = await claimFor(pick, { stickyKey: 'conv', standsIn: any });
  check('the request keeps the seat it was routed on', claim.account.alias === 'alpha', claim.account.alias);
  check('the binding the failover made is left alone', codexStickyAliasFor('conv') === 'charlie');
  claim.release();
  codexInFlightEnd('alpha');
}

header('a chosen seat that starts cooling before it is settled on is not used');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const pick = await pickCodexAccount(undefined, { stickyKey: 'conv' });
  const claim = await claimFor(pick, { stickyKey: 'conv', standsIn: any });
  check('load chose bravo', claim.account.alias === 'bravo', claim.account.alias);
  noteCodexDecline('bravo', 60_000);
  check('it cannot be settled on once it cools', claim.settle() === false);
  check('and the conversation stays on the routed seat', codexStickyAliasFor('conv') === 'alpha');
  claim.backToRouted();
  claim.release();
  codexInFlightEnd('alpha');
}

header('a chosen seat that goes under the floor before it is settled on is not used');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  const pick = await pickCodexAccount(undefined, { stickyKey: 'conv' });
  const claim = await claimFor(pick, { stickyKey: 'conv', standsIn: any });
  check('load chose bravo', claim.account.alias === 'bravo', claim.account.alias);
  // An answer on bravo while its credentials load: no 429, so it is not cooling, but it has no headroom left.
  used('bravo', 100);
  check('it cannot be settled on', claim.settle(claim.account) === false);
  check('and the conversation stays on the routed seat', codexStickyAliasFor('conv') === 'alpha');
  used('bravo', 40);
  check('with headroom again it can', claim.settle(claim.account) === true && codexStickyAliasFor('conv') === 'bravo');
  claim.release();
  codexInFlightEnd('alpha');
}

header('load never picks a cooling seat, and never leaves a routed seat that is cooling or under the floor');
{
  _resetCodexPoolForTest();
  codexInFlightStart('alpha');
  noteCodexDecline('bravo', 60_000);
  const one = await place({ standsIn: any });
  check('the cooling seat is skipped for the next idle one', one.claim.account.alias === 'charlie', one.claim.account.alias);
  one.claim.release();

  const alpha = await selectCodexAccount();
  noteCodexDecline('alpha', 60_000);
  const cooled = await claimCodexSeat(alpha, { standsIn: any });
  check('a routed seat that is cooling is not swapped', cooled.account.alias === 'alpha', cooled.account.alias);
  cooled.release();
  codexInFlightEnd('alpha');

  noteCodexDecline('charlie', 60_000);
  codexInFlightStart('drained');
  const two = await place({ standsIn: any });
  check('with only the under-floor seat askable, it is routed and kept', two.claim.account.alias === 'drained', two.claim.account.alias);
  two.claim.release();
  codexInFlightEnd('drained');
}

header('a pinned seat is held, and load does not move it');
{
  _resetCodexPoolForTest();
  process.env['DARIO_CODEX_ACCOUNT'] = 'charlie';
  codexInFlightStart('charlie');
  const { claim } = await place({ standsIn: any });
  check('the pin is honoured', claim.account.alias === 'charlie', claim.account.alias);
  check('and held', codexSeatLoad('charlie') === 2, loads());
  claim.release();
  codexInFlightEnd('charlie');
  delete process.env['DARIO_CODEX_ACCOUNT'];
}

header('a temporary seat is rechecked after asynchronous work');
{
  _resetCodexPoolForTest();
  const stickyKey = 'overflow';
  const alpha = (await pickCodexAccount(undefined, { stickyKey })).account;
  for (let i = 0; i < 4; i++) codexInFlightStart('alpha');
  const tryOverflow = (overflowThreshold = 4) => claimCodexSeat(alpha, { stickyKey, overflowThreshold, standsIn: any });

  const pending = tryOverflow();
  codexInFlightEnd('alpha');
  const stayed = await pending;
  check('the turn stays on alpha if its load falls below the threshold during seat discovery',
    stayed.account.alias === 'alpha' && !stayed.temporary);
  stayed.release();
  codexInFlightStart('alpha');

  for (const [threshold, label] of [[0, 'zero disables temporary placement'], [5, 'a threshold above the bound load keeps the seat']]) {
    const held = await tryOverflow(threshold);
    check(label, held.account.alias === 'alpha' && !held.temporary);
    held.release();
  }
  const claim = await tryOverflow();
  check('strategy order breaks ties between idle eligible peers', claim.temporary && claim.account.alias === 'bravo');
  for (let i = 0; i < 2; i++) codexInFlightStart('bravo');
  check('bravo has two forwards and one hold, and remains less busy than alpha',
    codexSeatLoad('bravo') === 3 && codexSeatLoad('alpha') === 4 && claim.settle());
  check('confirming the temporary seat leaves the binding on alpha', codexStickyAliasFor(stickyKey) === 'alpha');
  codexInFlightStart('bravo');
  check('a tie including the one hold sends the turn back', codexSeatLoad('bravo') === 4 && !claim.settle());
  codexInFlightStart('bravo');
  check('a busier temporary seat is also rejected', codexSeatLoad('bravo') === 5 && !claim.settle());
  codexInFlightEnd('alpha');
  check('the temporary seat is rejected once the bound seat drops below the threshold', !claim.settle());
  codexInFlightStart('alpha');

  claim.backToRouted();
  check('the temporary hold is gone and only the other requests remain on bravo', codexSeatLoad('bravo') === 4);
  check('the returned claim holds alpha', !claim.temporary && codexSeatLoad('alpha') === 5);
  claim.release();
  for (let i = 0; i < 4; i++) {
    codexInFlightEnd('alpha');
    codexInFlightEnd('bravo');
  }
  check('all seats are clear', codexSeatLoad('alpha') === 0 && codexSeatLoad('bravo') === 0, loads());
}

header('a temporary seat whose hold lapsed while its credentials loaded still counts the turn');
{
  _resetCodexPoolForTest();
  const stickyKey = 'lapsed';
  const alpha = (await pickCodexAccount(undefined, { stickyKey })).account;
  for (let i = 0; i < 4; i++) codexInFlightStart('alpha');
  for (let i = 0; i < 2; i++) codexInFlightStart('bravo');
  const onlyBravo = (seat) => seat.alias === 'bravo';
  const claim = await claimCodexSeat(alpha, { stickyKey, overflowThreshold: 4, standsIn: onlyBravo });
  check('the turn holds bravo', claim.temporary && codexSeatLoad('bravo') === 3, loads());
  const clock = Date.now;
  Date.now = () => clock() + 16_000;
  try {
    check('the hold has lapsed', codexSeatLoad('bravo') === 2, loads());
    check('with two other forwards the seat is still less busy, and the turn counts once', claim.settle() && codexSeatLoad('bravo') === 3, loads());
    Date.now = () => clock() + 32_000;
    codexInFlightStart('bravo');
    check('with three, this turn would make the seats tie: sent back', !claim.settle(), loads());
  } finally {
    Date.now = clock;
  }
  claim.backToRouted();
  claim.release();
  check('only the forwards are left', codexSeatLoad('alpha') === 4 && codexSeatLoad('bravo') === 3, loads());
  for (let i = 0; i < 4; i++) codexInFlightEnd('alpha');
  for (let i = 0; i < 3; i++) codexInFlightEnd('bravo');
}

header('the local threshold accepts zero or a whole number and warns about an invalid setting');
{
  const errors = [];
  const log = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    check('unset uses the default', codexOverflowThreshold() === 4);
    check('zero disables borrowing', codexOverflowThreshold('0') === 0);
    check('a whole number sets the threshold', codexOverflowThreshold(' 5 ') === 5);
    check('valid settings need no warning', errors.length === 0);
    for (const bad of ['-1', '2.5', '', '9007199254740992']) {
      const before = errors.length;
      check(`invalid ${JSON.stringify(bad)} uses the default and reports one warning`,
        codexOverflowThreshold(bad) === 4 && errors.length === before + 1
        && errors.at(-1).includes('DARIO_CODEX_MAX_INFLIGHT_PER_SEAT'));
    }
  } finally {
    console.error = log;
  }
}

await rm(sandbox, { recursive: true, force: true });
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
