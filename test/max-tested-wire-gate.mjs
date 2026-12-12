#!/usr/bin/env node
/**
 * Tests for scripts/max-tested-wire-gate.mjs and the live-test.yml stage that
 * calls it.
 *
 * A pull request that raises SUPPORTED_CC_RANGE.maxTested passes live-test (a
 * required check) only when scripts/check-wire-drift.mjs, run on the PR head,
 * finds no drift against exactly the claimed Claude Code. The decisions (is
 * this a raise, does this report vouch for this claim) are tested here. The
 * workflow step cannot run outside Actions, so its claim block is read out of
 * live-test.yml and run in bash against stub helpers, and the lines that hold
 * the rest of the gate together are asserted.
 */
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, cpSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { raisedClaim, parseWireReport, wireVerdict, findingLines } from '../scripts/max-tested-wire-gate.mjs';

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${extra !== undefined ? ' :: ' + extra : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = (v) => `export const SUPPORTED_CC_RANGE = {\n  min: '1.0.0',\n  maxTested: '${v}',\n};\n`;
const report = (over = {}) => `[dario] banner line\n${JSON.stringify({ drift: false, ccVersion: '2.1.346', captured: {}, findings: [], ...over }, null, 2)}\n`;

header('raisedClaim');
{
  const up = raisedClaim(source('2.1.341'), source('2.1.346'));
  check('a raise', up.raises === true && up.from === '2.1.341' && up.to === '2.1.346', JSON.stringify(up));
  check('unchanged is not a raise', raisedClaim(source('2.1.346'), source('2.1.346')).raises === false);
  check('lowered is not a raise', raisedClaim(source('2.1.346'), source('2.1.341')).raises === false);
  check('2.1.100 over 2.1.99 is a raise (numeric, not lexical)', raisedClaim(source('2.1.99'), source('2.1.100')).raises === true);
  check('2.1.99 under 2.1.100 is not', raisedClaim(source('2.1.100'), source('2.1.99')).raises === false);
  check('a minor bump over a higher patch is a raise', raisedClaim(source('2.0.999'), source('2.1.0')).raises === true);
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
  const noFindings = wireVerdict({ claimed: '2.1.346', reportText: report({ findings: undefined }), exitCode: 0 });
  check('a report with no findings list fails', noFindings.pass === false && /no findings list/.test(noFindings.line), noFindings.line);
  const objFindings = wireVerdict({ claimed: '2.1.346', reportText: report({ findings: {} }), exitCode: 0 });
  check('a findings object, not a list, fails', objFindings.pass === false && /no findings list/.test(objFindings.line), objFindings.line);
  const strFindings = wireVerdict({ claimed: '2.1.346', reportText: report({ findings: 'none' }), exitCode: 0 });
  check('a findings string fails', strFindings.pass === false, strFindings.line);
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

const cli = (...a) => spawnSync(process.execPath, [join(REPO, 'scripts/max-tested-wire-gate.mjs'), ...a], { encoding: 'utf-8' });

header('CLI');
{
  const dir = mkdtempSync(join(tmpdir(), 'wire-gate-'));
  try {
    writeFileSync(join(dir, 'base.ts'), source('2.1.341'));
    writeFileSync(join(dir, 'head.ts'), source('2.1.346'));
    writeFileSync(join(dir, 'report.json'), report());
    const c = cli('claim', join(dir, 'base.ts'), join(dir, 'head.ts'));
    check('claim prints raises, the head version and the reason on one line',
      c.status === 0 && c.stdout === 'true 2.1.346 maxTested moves from 2.1.341 to 2.1.346\n', JSON.stringify(c.stdout + c.stderr));
    const same = cli('claim', join(dir, 'head.ts'), join(dir, 'head.ts'));
    check('claim with no raise prints false', same.status === 0 && same.stdout.startsWith('false 2.1.346 '), same.stdout);
    const missing = cli('claim', join(dir, 'nope.ts'), join(dir, 'head.ts'));
    check('claim with a missing base file is a raise', missing.status === 0 && missing.stdout.startsWith('true 2.1.346 '), missing.stdout);
    writeFileSync(join(dir, 'nohead.ts'), 'export const X = 1;\n');
    const noHead = cli('claim', join(dir, 'base.ts'), join(dir, 'nohead.ts'));
    check('claim with no readable head claim exits 1, says why on stderr and prints nothing',
      noHead.status === 1 && noHead.stdout === '' && /no readable maxTested/.test(noHead.stderr), JSON.stringify(noHead));
    const goneHead = cli('claim', join(dir, 'base.ts'), join(dir, 'gone.ts'));
    check('claim with a missing head file exits 1', goneHead.status === 1 && goneHead.stdout === '', JSON.stringify(goneHead));
    const v = cli('verdict', '2.1.346', join(dir, 'report.json'), '0');
    check('verdict pass exits 0', v.status === 0 && v.stdout.startsWith('wire: PASS'), v.stdout);
    const vf = cli('verdict', '2.1.347', join(dir, 'report.json'), '0');
    check('verdict fail exits 1', vf.status === 1 && vf.stdout.startsWith('wire: FAIL'), vf.stdout);
    const vx = cli('verdict', '2.1.346', join(dir, 'report.json'), 'oops');
    check('an unreadable exit code fails', vx.status === 1, vx.stdout);
    writeFileSync(join(dir, 'nofindings.json'), report({ findings: undefined }));
    const vn = cli('verdict', '2.1.346', join(dir, 'nofindings.json'), '0');
    check('verdict on a report with no findings list exits 1', vn.status === 1 && /no findings list/.test(vn.stdout), vn.stdout);
    writeFileSync(join(dir, 'drift.json'), report({ drift: true, findings: [{ severity: 'high', category: 'cch.gate', message: 'm' }] }));
    const fl = cli('findings', join(dir, 'drift.json'));
    check('findings prints the lines', fl.status === 0 && fl.stdout === '[high] cch.gate: m\n', JSON.stringify(fl.stdout));
    check('usage exits 2', cli('nope').status === 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const wf = readFileSync(join(REPO, '.github/workflows/live-test.yml'), 'utf-8');

header('live-test.yml claim block, run in bash');
{
  // The block from the helper call to the raises output, as the stages step runs it, with its
  // indentation taken off. run() is stubbed per case, or is the real helper in a scratch checkout.
  const lines = wf.split('\n');
  const start = lines.findIndex((l) => /^\s*claim="\$\(run node scripts\/max-tested-wire-gate\.mjs claim /.test(l));
  const end = lines.findIndex((l, i) => i > start && /^\s*echo "raises=\$raises" >> "\$GITHUB_OUTPUT"$/.test(l));
  check('the claim block is found', start >= 0 && end > start, `${start}..${end}`);
  const indent = start >= 0 ? lines[start].match(/^\s*/)[0].length : 0;
  const block = start >= 0 && end > start ? lines.slice(start, end + 1).map((l) => l.slice(indent)).join('\n') : 'false';
  const dir = mkdtempSync(join(tmpdir(), 'wire-gate-block-'));
  try {
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'home'));
    // A copy, not a symlink: node resolves a symlinked entry script, and the helper's main check then misses.
    cpSync(join(REPO, 'scripts'), join(dir, 'scripts'), { recursive: true });
    writeFileSync(join(dir, 'home', 'base-live-fingerprint.ts'), source('2.1.341'));
    const runBlock = (runFn, head = source('2.1.346')) => {
      writeFileSync(join(dir, 'src', 'live-fingerprint.ts'), head);
      const out = join(dir, 'github-output');
      writeFileSync(out, '');
      const script = [
        'set +e -uo pipefail',
        `WT_HOME=${JSON.stringify(join(dir, 'home'))}`,
        `GITHUB_OUTPUT=${JSON.stringify(out)}`,
        runFn,
        block,
        'printf "%s\\n" "raises=$raises" "claimed=$claimed" "claim_fail=$claim_fail"',
      ].join('\n');
      const r = spawnSync('bash', ['-c', script], { cwd: dir, encoding: 'utf-8' });
      const vars = Object.fromEntries(r.stdout.split('\n').filter((l) => /^(raises|claimed|claim_fail)=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
      return { ...vars, output: readFileSync(out, 'utf-8'), all: r.stdout + r.stderr, status: r.status };
    };
    const real = runBlock('run() { "$@"; }');
    check('the real helper on a raise: raises=true, the claimed version, no failure',
      real.raises === 'true' && real.claimed === '2.1.346' && real.claim_fail === '' && real.output === 'raises=true\n', real.all);
    const flat = runBlock('run() { "$@"; }', source('2.1.341'));
    check('the real helper on an unchanged claim: raises=false, still the claimed version',
      flat.raises === 'false' && flat.claimed === '2.1.341' && flat.claim_fail === '', flat.all);
    const noHead = runBlock('run() { "$@"; }', 'export const X = 1;\n');
    check('the real helper with no readable head claim fails the stage decision and shows its error',
      noHead.raises === '' && noHead.claimed === '' && /exit 1\): no decision: the head has no readable maxTested/.test(noHead.claim_fail) && noHead.output === 'raises=\n', noHead.all);
    const crash = runBlock('run() { echo "SyntaxError: Unexpected token" >&2; return 1; }');
    check('a helper that crashes fails the stage decision, with its stderr',
      crash.raises === '' && crash.claimed === '' && /exit 1\): SyntaxError: Unexpected token/.test(crash.claim_fail) && crash.output === 'raises=\n', crash.all);
    const json = runBlock(`run() { echo '{"raises":true,"to":"2.1.346"}'; }`);
    check('output in any other shape fails, even with exit 0', json.claim_fail !== '' && json.raises === '' && /it printed: \{"raises":true/.test(json.claim_fail), json.all);
    const notBool = runBlock('run() { echo "yes 2.1.346 r"; }');
    check('a raises that is not true or false fails', notBool.claim_fail !== '' && notBool.raises === '', notBool.all);
    const notPlain = runBlock('run() { echo "true latest r"; }');
    check('a head version that is not X.Y.Z fails', notPlain.claim_fail !== '' && notPlain.claimed === '', notPlain.all);
    const silent = runBlock('run() { :; }');
    check('a helper that prints nothing fails, even with exit 0', silent.claim_fail !== '' && silent.raises === '', silent.all);
    const twoLines = runBlock('run() { echo "false 2.1.346 unchanged"; echo "true 2.1.346 maxTested moves"; }');
    check('two decision lines fail, even with exit 0', twoLines.claim_fail !== '' && twoLines.raises === '' && twoLines.claimed === '', twoLines.all);
    const stub = runBlock('run() { echo "true 2.1.400 maxTested moves from 2.1.341 to 2.1.400"; }');
    check("a raise takes the helper's version, not the source's", stub.raises === 'true' && stub.claimed === '2.1.400' && stub.claim_fail === '', stub.all);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

header('live-test.yml wiring');
{
  check('reads the base commit', /baseRefOid/.test(wf) && /contents\/src\/live-fingerprint\.ts\?ref=\$BASE/.test(wf));
  check('decides the raise with the gate script in the scrubbed environment', /claim="\$\(run node scripts\/max-tested-wire-gate\.mjs claim /.test(wf));
  check('run() is defined before the first helper call',
    wf.indexOf('run() { env -i PATH=') >= 0 && wf.indexOf('run() { env -i PATH=') < wf.indexOf('run node scripts/max-tested-wire-gate.mjs claim'));
  check('run() clears the environment, so no token reaches the helper', /run\(\) \{ env -i PATH="\$PATH" HOME="\$WT_HOME" /.test(wf));
  check('no helper call runs outside run()', !/(^|[^n] )node scripts\/max-tested-wire-gate\.mjs/m.test(wf.replace(/run node scripts\/max-tested-wire-gate/g, '')));
  check('no claimed version is grepped out of the source any more', !/maxTested:[^\n]*grep|grep[^\n]*maxTested/.test(wf));
  check('a failed comparison fails the run', /if \[ -n "\$claim_fail" \]; then\s*\n\s*echo "claim: FAIL \(\$\{claim_fail\}\)" \| tee -a "\$report"\s*\n\s*fail="claim"/.test(wf));
  check('a raise fetches the claimed build whenever the runner holds another version',
    /\[ "\$claimed" != "\$runner_cc" \][^\n]*\n[^\n]*\{ \[ "\$raises" = true \] \|\|/.test(wf));
  check('runs the wire check only on a raise, after the earlier stages pass', /if \[ -z "\$fail" \] && \[ "\$raises" = true \]; then/.test(wf));
  check('the runner CC log line prints the measured version and runs no binary',
    /echo "runner CC: \$\{CC_PATH:-<none>\} \(\$\{cc_version:-unknown\}\)"/.test(wf) && !/"\$\{CC_PATH:-claude\}" --version/.test(wf));
  check('a fetched build is recorded at the version its scrubbed check measured', /CC_PATH="\$\(readlink -f "\$fetched"\)"; cc_version="\$installed"/.test(wf));
  check('points the wire check at the measured binary', /DARIO_CLAUDE_BIN="\$\{CC_PATH:-claude\}" node scripts\/check-wire-drift\.mjs/.test(wf));
  check('the wire check runs in the scrubbed environment', /run timeout 300 env DARIO_CLAUDE_BIN=/.test(wf));
  check('judges the run against the claim, in the scrubbed environment', /run node scripts\/max-tested-wire-gate\.mjs verdict "\$claimed"/.test(wf));
  check('a failed verdict fails the job', /fail="\$\{fail:\+\$fail,\}wire"/.test(wf));
  check('a pass needs exit 0 and a PASS line', /if \[ \$wok -ne 0 \] \|\| \[\[ "\$wline" != "wire: PASS "\* \]\]; then/.test(wf));
  check('a failure lists the findings, in the scrubbed environment', /run node scripts\/max-tested-wire-gate\.mjs findings "\$WT_HOME\/wire-report\.json"/.test(wf));
  check('the job exit status is still the verdict', /\[ "\$state" = "success" \]\s*\n\s*\n\s*- name: Cleanup/.test(wf));
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
