#!/usr/bin/env node
/**
 * previewCodexSeat (codex-accounts.ts): the seat GET /usage names as the Codex
 * lead is the seat selectCodexAccount would give a new conversation, read
 * without giving it. Same order (strategy, floor, an unread seat as full
 * headroom), same cooldowns, the DARIO_CODEX_ACCOUNT pin, and no binding or
 * hold left behind.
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
const { previewCodexSeat, selectCodexAccount, setCodexRouting, noteCodexDecline, codexSeatLoad, codexStickyAliasFor, _resetCodexPoolForTest } = accounts;

const reading = (used) => ({
  primary: { usedPercent: used, windowMinutes: 300, resetAt: Date.now() + 3_600_000 },
  secondary: { usedPercent: used, windowMinutes: 10_080, resetAt: Date.now() + 3 * 86_400_000 },
  limitReached: null, observedAt: Date.now(), source: 'headers',
});

header('no readings: alphabetical, as selection is');
{
  setCodexRouting({ strategy: 'headroom', floor: 0.05 });
  check('preview names alpha', await previewCodexSeat() === 'alpha');
  check('selection gives alpha', (await selectCodexAccount())?.alias === 'alpha');
}

header('fill-first with both seats above the floor: the first alias, not the most headroom');
{
  usage.recordCodexUsage('alpha', reading(60));
  usage.recordCodexUsage('bravo', reading(5));
  setCodexRouting({ strategy: 'fill-first', floor: 0.05 });
  const preview = await previewCodexSeat();
  check('preview names alpha', preview === 'alpha', preview);
  check('selection agrees', (await selectCodexAccount())?.alias === preview);
  setCodexRouting({ strategy: 'headroom', floor: 0.05 });
  const byRoom = await previewCodexSeat();
  check('under headroom it names the seat with more room', byRoom === 'bravo', byRoom);
  check('selection agrees', (await selectCodexAccount())?.alias === byRoom);
}

header('cooldowns and the pin');
{
  noteCodexDecline('bravo', 60_000);
  check('a cooling seat is passed over', await previewCodexSeat() === 'alpha');
  noteCodexDecline('alpha', 60_000);
  check('every seat cooling: null, as selection is', await previewCodexSeat() === null && await selectCodexAccount() === null);
  _resetCodexPoolForTest();
  process.env.DARIO_CODEX_ACCOUNT = 'alpha';
  check('DARIO_CODEX_ACCOUNT pins the preview', await previewCodexSeat() === 'alpha');
  process.env.DARIO_CODEX_ACCOUNT = 'missing';
  check('a pin naming no stored seat falls through', await previewCodexSeat() === 'bravo');
  delete process.env.DARIO_CODEX_ACCOUNT;
}

header('a preview leaves nothing behind');
{
  _resetCodexPoolForTest();
  for (let i = 0; i < 5; i++) await previewCodexSeat();
  check('no hold placed', codexSeatLoad('alpha') === 0 && codexSeatLoad('bravo') === 0);
  check('no binding made', codexStickyAliasFor('any-key') === null);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
