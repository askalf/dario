#!/usr/bin/env node
/**
 * Tests for scripts/max-tested-wire-gate.mjs and the live-test.yml stage that
 * calls it.
 *
 * A pull request that raises SUPPORTED_CC_RANGE.maxTested passes live-test (a
 * required check) only when scripts/check-wire-drift.mjs, run on the PR head,
 * finds no drift against exactly the claimed Claude Code. The decisions (is
 * this a raise, does this report vouch for this claim) are tested here; the
 * workflow step cannot run outside Actions, so the lines that hold the gate
 * together are read out of live-test.yml and asserted.
 */
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, raisedClaim, parseWireReport, wireVerdict, findingLines } from '../scripts/max-tested-wire-gate.mjs';

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${extra !== undefined ? ' :: ' + extra : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = (v) => `export const SUPPORTED_CC_RANGE = {\n  min: '1.0.0',\n  maxTested: '${v}',\n};\n`;
const report = (over = {}) => `[dario] banner line\n${JSON.stringify({ drift: false, ccVersion: '2.1.346', captured: {}, findings: [], ...over }, null, 2)}\n`;

header('compareVersions');
{
  check('numeric, not lexical', compareVersions('2.1.346', '2.1.99') === 1);
  check('equal', compareVersions('2.1.346', '2.1.346') === 0);
  check('older', compareVersions('2.0.999', '2.1.0') === -1);
}

header('raisedClaim');
{
  const up = raisedClaim(source('2.1.341'), source('2.1.346'));
  check('a raise', up.raises === true && up.from === '2.1.341' && up.to === '2.1.346', JSON.stringify(up));
  check('unchanged is not a raise', raisedClaim(source('2.1.346'), source('2.1.346')).raises === false);
  check('lowered is not a raise', raisedClaim(source('2.1.346'), source('2.1.341')).raises === false);
  check('2.1.100 over 2.1.99 is a raise', raisedClaim(source('2.1.99'), source('2.1.100')).raises === true);
  const noBase = raisedClaim(null, source('2.1.346'));
  check('an unreadable base counts as a raise (the stage runs)', noBase.raises === true && noBase.from === null && noBase.to === '2.1.346', JSON.stringify(noBase));
  check('a base with no claim counts as a raise', raisedClaim('export const X = 1;\n', source('2.1.346')).raises === true);
  check('a head with no claim raises nothing', raisedClaim(source('2.1.341'), 'nothing here').raises === false);
  check('a non-plain head claim raises nothing', raisedClaim(source('2.1.341'), source('2.1.346-beta')).raises === false);
}

header('parseWireReport');
{
  check('JSON after banner lines', parseWireReport(report())?.ccVersion === '2.1.346');
  check('no JSON', parseWireReport('[dario] only a banner\n') === null);
  check('broken JSON', parseWireReport('{ "drift": fa') === null);
  check('not a string', parseWireReport(null) === null);
}

header('wireVerdict');
{
  const ok = wireVerdict({ claimed: '2.1.346', reportText: report(), exitCode: 0 });
  check('clean run on the claimed version passes', ok.pass === true && ok.line === 'wire: PASS (Claude Code 2.1.346, no drift)', ok.line);
  const other = wireVerdict({ claimed: '2.1.347', reportText: report(), exitCode: 0 });
  check('a clean run on another version fails', other.pass === false && /measured Claude Code 2\.1\.346, not the claimed 2\.1\.347/.test(other.line), other.line);
  const drift = wireVerdict({
    claimed: '2.1.346', exitCode: 1,
    reportText: report({ drift: true, findings: [{ severity: 'high', category: 'beta.transform' }, { severity: 'high', category: 'beta.transform' }, { severity: 'high', category: 'header.set' }] }),
  });
  check('drift fails and names each category once', drift.pass === false && /exit 1: beta\.transform, header\.set\)$/.test(drift.line), drift.line);
  const exitOnly = wireVerdict({ claimed: '2.1.346', reportText: report(), exitCode: 1 });
  check('a non-zero exit fails even with an empty findings list', exitOnly.pass === false, exitOnly.line);
  const findingOnly = wireVerdict({ claimed: '2.1.346', reportText: report({ findings: [{ severity: 'low', category: 'x' }] }), exitCode: 0 });
  check('any finding fails, whatever its severity', findingOnly.pass === false, findingOnly.line);
  const noDriftField = wireVerdict({ claimed: '2.1.346', reportText: report({ drift: undefined }), exitCode: 0 });
  check('a report that does not say drift:false fails', noDriftField.pass === false, noDriftField.line);
  const capture = wireVerdict({ claimed: '2.1.346', reportText: report({ ccVersion: null, drift: true, findings: [{ category: 'capture' }] }), exitCode: 1 });
  check('a run that captured nothing fails on the version', capture.pass === false && /of unknown version/.test(capture.line), capture.line);
  check('no report fails', wireVerdict({ claimed: '2.1.346', reportText: null, exitCode: 0 }).pass === false);
  check('a non-plain claim fails', wireVerdict({ claimed: 'latest', reportText: report(), exitCode: 0 }).pass === false);
}

header('findingLines');
{
  const lines = findingLines(report({ drift: true, findings: [
    { severity: 'high', category: 'beta.transform', model: 'claude-haiku-4-5', message: 'betaForModel drift' },
    { severity: 'medium', category: 'header.values', message: 'x'.repeat(400) },
  ] }));
  check('one line per finding', lines.length === 2, JSON.stringify(lines));
  check('severity, category, model and message', lines[0] === '[high] beta.transform (claude-haiku-4-5): betaForModel drift', lines[0]);
  check('a long message is cut at 300 characters', lines[1].length === '[medium] header.values: '.length + 300, String(lines[1].length));
  check('no report, no lines', findingLines(null).length === 0 && findingLines('{}').length === 0);
  check('a malformed finding still prints', findingLines(report({ findings: [null] }))[0] === '[?] unknown: ', JSON.stringify(findingLines(report({ findings: [null] }))));
}

header('CLI');
{
  const dir = mkdtempSync(join(tmpdir(), 'wire-gate-'));
  writeFileSync(join(dir, 'base.ts'), source('2.1.341'));
  writeFileSync(join(dir, 'head.ts'), source('2.1.346'));
  writeFileSync(join(dir, 'report.json'), report());
  const cli = (...a) => spawnSync(process.execPath, [join(REPO, 'scripts/max-tested-wire-gate.mjs'), ...a], { encoding: 'utf-8' });
  const c = cli('claim', join(dir, 'base.ts'), join(dir, 'head.ts'));
  check('claim prints the raise', c.status === 0 && JSON.parse(c.stdout).raises === true, c.stdout + c.stderr);
  const missing = cli('claim', join(dir, 'nope.ts'), join(dir, 'head.ts'));
  check('claim with a missing base file is a raise', missing.status === 0 && JSON.parse(missing.stdout).raises === true, missing.stdout);
  const v = cli('verdict', '2.1.346', join(dir, 'report.json'), '0');
  check('verdict pass exits 0', v.status === 0 && v.stdout.startsWith('wire: PASS'), v.stdout);
  const vf = cli('verdict', '2.1.347', join(dir, 'report.json'), '0');
  check('verdict fail exits 1', vf.status === 1 && vf.stdout.startsWith('wire: FAIL'), vf.stdout);
  const vx = cli('verdict', '2.1.346', join(dir, 'report.json'), 'oops');
  check('an unreadable exit code fails', vx.status === 1, vx.stdout);
  writeFileSync(join(dir, 'drift.json'), report({ drift: true, findings: [{ severity: 'high', category: 'cch.gate', message: 'm' }] }));
  const fl = cli('findings', join(dir, 'drift.json'));
  check('findings prints the lines', fl.status === 0 && fl.stdout === '[high] cch.gate: m\n', JSON.stringify(fl.stdout));
  check('usage exits 2', cli('nope').status === 2);
}

header('live-test.yml wiring');
{
  const wf = readFileSync(join(REPO, '.github/workflows/live-test.yml'), 'utf-8');
  check('reads the base commit', /baseRefOid/.test(wf) && /contents\/src\/live-fingerprint\.ts\?ref=\$BASE/.test(wf));
  check('decides the raise with the gate script', /max-tested-wire-gate\.mjs claim /.test(wf));
  check('a raise fetches the claimed build whenever the runner holds another version',
    /\[ "\$claimed" != "\$runner_cc" \][^\n]*\n[^\n]*\{ \[ "\$raises" = true \] \|\|/.test(wf));
  check('runs the wire check only on a raise, after the earlier stages pass', /if \[ -z "\$fail" \] && \[ "\$raises" = true \]; then/.test(wf));
  check('points the wire check at the measured binary', /DARIO_CLAUDE_BIN="\$\{CC_PATH:-claude\}" node scripts\/check-wire-drift\.mjs/.test(wf));
  check('the wire check runs in the scrubbed environment', /run timeout 300 env DARIO_CLAUDE_BIN=/.test(wf));
  check('judges the run against the claim', /max-tested-wire-gate\.mjs verdict "\$claimed"/.test(wf));
  check('a failed verdict fails the job', /fail="\$\{fail:\+\$fail,\}wire"/.test(wf));
  check('a failure lists the findings', /max-tested-wire-gate\.mjs findings "\$WT_HOME\/wire-report\.json"/.test(wf));
  check('the job exit status is still the verdict', /\[ "\$state" = "success" \]\s*\n\s*\n\s*- name: Cleanup/.test(wf));
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
