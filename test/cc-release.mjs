// scripts/_cc-release.mjs: the one Claude Code release domain the bake, the
// label-only target and the label writer share, and the installed-version
// probe's pattern it is held to.

import { readFileSync } from 'node:fs';
import { CC_RELEASE_SOURCE, compareRelease, isRelease, parseRelease } from '../scripts/_cc-release.mjs';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else      { console.log(`  FAIL ${name}`); fail++; }
}

// The probe (probeInstalledCCVersion) reads releases with this pattern; the
// domain is that pattern, whole.
const fp = readFileSync(new URL('../src/live-fingerprint.ts', import.meta.url), 'utf8');
// Every `--version` parse in the file (probeOneVersion and
// probeInstalledCCVersionUncached), so changing either one alone fails here.
const probes = [...fp.matchAll(/const m = \/\(([^\n]*?)\)\/\.exec\(out\);/g)].map((m) => m[1]);
check('both installed-version probes are found', probes.length === 2);
check('the domain is every installed-version probe\'s pattern', probes.length > 0 && probes.every((p) => p === CC_RELEASE_SOURCE));

for (const v of ['2.1.334', '2.1.334-beta.1', '2.1.332-123', 'v2.1.334', '1.0.79']) check(`${v} is a release`, isRelease(v));
for (const v of ['unknown', '', '2.1', 'cc-2.1.334', '2.1.334 (Claude Code)', null, undefined, 2]) check(`${JSON.stringify(v)} is no release`, !isRelease(v));
check('a leading v is dropped from the text', parseRelease('v2.1.334')?.text === '2.1.334');
check('a prerelease keeps its identifiers', JSON.stringify(parseRelease('2.1.334-beta.1')?.pre) === '["beta","1"]');

const order = [
  '2.1.332-123', '2.1.332', '2.1.333-1', '2.1.333-2', '2.1.333-10', '2.1.333-alpha', '2.1.333-beta.1',
  '2.1.333-beta.2', '2.1.333-beta.10', '2.1.333', '2.1.334', '2.2.0', '3.0.0',
];
let sorted = true;
for (let i = 0; i < order.length; i++) {
  for (let j = 0; j < order.length; j++) {
    const want = i === j ? 0 : (i < j ? -1 : 1);
    if (compareRelease(order[i], order[j]) !== want) { sorted = false; console.log(`    ${order[i]} vs ${order[j]}: ${compareRelease(order[i], order[j])}, want ${want}`); }
  }
}
check('releases sort: numbers first, a prerelease just before its release, numeric identifiers numerically and below words', sorted);
// Further numeric parts extend the numbers (they are no prerelease).
check('2.1.1 sorts before 2.1.1.4, and back', compareRelease('2.1.1', '2.1.1.4') === -1 && compareRelease('2.1.1.4', '2.1.1') === 1);
check('a missing part counts as 0', compareRelease('2.1.333.0', '2.1.333') === 0);
check('2.1.1.4 is no prerelease', parseRelease('2.1.1.4')?.pre === null);
// Numbers compare by value at any length, leading zeros ignored, so no two
// releases are each newer than the other.
check('rc.01 and rc.1 are the same release, both ways', compareRelease('2.1.334-rc.01', '2.1.334-rc.1') === 0 && compareRelease('2.1.334-rc.1', '2.1.334-rc.01') === 0);
check('identifiers past exact Number range still order',
  compareRelease('2.1.1-99999999999999999999', '2.1.1-99999999999999999998') === 1 && compareRelease('2.1.1-99999999999999999998', '2.1.1-99999999999999999999') === -1);
check('either side no release: null', compareRelease('unknown', '2.1.334') === null && compareRelease('2.1.334', '2.1') === null);

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
