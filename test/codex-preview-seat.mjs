#!/usr/bin/env node
/**
 * previewCodexSeat (codex-accounts.ts): the seat GET /usage names as the Codex
 * lead is the seat selectCodexAccount would give a new conversation, read
 * without giving it. Same order (strategy, floor, an unread seat as full
 * headroom), same cooldowns, the DARIO_CODEX_ACCOUNT pin, and no binding or
 * hold left behind. It picks from the seats it is handed, the ones /usage
 * already loaded and lists, and a pin counts only when it names one of them.
 */
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);

const home = await mkdtemp(join(tmpdir(), 'dario-codex-preview-'));
process.env.HOME = home; process.env.USERPROFILE = home;
delete process.env.DARIO_CODEX_ACCOUNT;
const dir = join(home, '.dario', 'codex-accounts');
await mkdir(dir, { recursive: true });
const expiresAt = Date.now() + 3_600_000;
for (const alias of ['alpha', 'bravo']) {
  await writeFile(join(dir, `${alias}.json`), JSON.stringify({ alias, accessToken: `${alias}-access`, refreshToken: `${alias}-refresh`, expiresAt }));
}

const accounts = await import('../dist/codex-accounts.js');
const usage = await import('../dist/codex-usage.js');
const { previewCodexSeat, selectCodexAccount, loadAllCodexAccounts, setCodexRouting, noteCodexDecline, codexSeatLoad, codexStickyAliasFor, _resetCodexPoolForTest } = accounts;
// What /usage does: one read of the store, listed and previewed from the same set.
const stored = await loadAllCodexAccounts();
const preview = () => previewCodexSeat(stored);

const reading = (used) => ({
  primary: { usedPercent: used, windowMinutes: 300, resetAt: Date.now() + 3_600_000 },
  secondary: { usedPercent: used, windowMinutes: 10_080, resetAt: Date.now() + 3 * 86_400_000 },
  limitReached: null, observedAt: Date.now(), source: 'headers',
});

header('no readings: alphabetical, as selection is');
{
  setCodexRouting({ strategy: 'headroom', floor: 0.05 });
  check('preview names alpha', preview() === 'alpha');
  check('selection gives alpha', (await selectCodexAccount())?.alias === 'alpha');
}

header('fill-first with both seats above the floor: the first alias, not the most headroom');
{
  usage.recordCodexUsage('alpha', reading(60));
  usage.recordCodexUsage('bravo', reading(5));
  setCodexRouting({ strategy: 'fill-first', floor: 0.05 });
  const first = preview();
  check('preview names alpha', first === 'alpha');
  check('selection agrees', (await selectCodexAccount())?.alias === first);
  setCodexRouting({ strategy: 'headroom', floor: 0.05 });
  const byRoom = preview();
  check('under headroom it names the seat with more room', byRoom === 'bravo');
  check('selection agrees', (await selectCodexAccount())?.alias === byRoom);
}

header('cooldowns and the pin');
{
  noteCodexDecline('bravo', 60_000);
  check('a cooling seat is passed over', preview() === 'alpha');
  noteCodexDecline('alpha', 60_000);
  check('every seat cooling: null, as selection is', preview() === null && await selectCodexAccount() === null);
  _resetCodexPoolForTest();
  process.env.DARIO_CODEX_ACCOUNT = 'alpha';
  check('DARIO_CODEX_ACCOUNT pins the preview', preview() === 'alpha');
  process.env.DARIO_CODEX_ACCOUNT = 'missing';
  check('a pin naming no stored seat falls through', preview() === 'bravo');
  delete process.env.DARIO_CODEX_ACCOUNT;
}

header('only the seats it is handed');
{
  _resetCodexPoolForTest();
  const onlyAlpha = stored.filter((c) => c.alias === 'alpha');
  const onlyBravo = stored.filter((c) => c.alias === 'bravo');
  check('the store was read once into both seats', stored.length === 2);
  check('a seat not handed in is never the lead', previewCodexSeat(onlyAlpha) === 'alpha');
  process.env.DARIO_CODEX_ACCOUNT = 'alpha';
  check('a pin naming a stored seat that was not handed in falls through', previewCodexSeat(onlyBravo) === 'bravo');
  delete process.env.DARIO_CODEX_ACCOUNT;
  check('no seats handed in: null', previewCodexSeat([]) === null);
}

header('a preview leaves nothing behind');
{
  _resetCodexPoolForTest();
  for (let i = 0; i < 5; i++) preview();
  check('no hold placed', codexSeatLoad('alpha') === 0 && codexSeatLoad('bravo') === 0);
  check('no binding made', codexStickyAliasFor('any-key') === null);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
