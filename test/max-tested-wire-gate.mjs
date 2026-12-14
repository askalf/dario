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
 * the rest of the gate together are asserted. live-test does not run a fork's
 * or Dependabot's PR, so ci.yml has a step that fails one that changes the file
 * holding the claim at all; it is run in bash too, on scratch merge commits.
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
  // #2057's review: an old claim left in a comment above a raised one read as unchanged.
  const shadowed = raisedClaim(source('2.1.341'), `// maxTested: '2.1.341'\n${source('2.1.400')}`);
  check('an old claim in a comment does not hide a raise', shadowed.raises === true && shadowed.to === '2.1.400', JSON.stringify(shadowed));
  const twice = raisedClaim(source('2.1.341'), source('2.1.341').replace("maxTested: '2.1.341',", "maxTested: '2.1.341',\n  maxTested: '2.1.400',"));
  check('a head that writes the key twice has no readable claim', twice.to === null && twice.raises === false, JSON.stringify(twice));
  // The reader is no parser: a head it cannot place for certain has no claim, and live-test fails on that.
  const copied = raisedClaim(source('2.1.341'), `${source('2.1.400')}const example = "export const SUPPORTED_CC_RANGE = { maxTested: '2.1.341' };";\n`);
  check('a head that holds the declaration twice, once in a string, has no readable claim', copied.to === null && copied.raises === false, JSON.stringify(copied));
  const compound = raisedClaim(source('2.1.341'), `const newer = { min: '1.0.0', maxTested: '2.1.400' };\nexport const SUPPORTED_CC_RANGE = { maxTested: '2.1.341' }.maxTested ? newer : newer;\n`);
  check('a head whose initializer goes on past the literal has no readable claim', compound.to === null, JSON.stringify(compound));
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

// The lines of a workflow from the first matching `from` to the first matching `to` after it,
// with the first line's indentation taken off, or null.
const blockOf = (text, from, to) => {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => from.test(l));
  const end = lines.findIndex((l, i) => i > start && to.test(l));
  if (start < 0 || end <= start) return null;
  const indent = lines[start].match(/^\s*/)[0].length;
  return lines.slice(start, end + 1).map((l) => l.slice(indent)).join('\n');
};

header('live-test.yml branch check, run in bash');
{
  const block = blockOf(wf, /^\s*missing=""$/, /^\s*fi$/);
  check('the branch check is found', block !== null && /exit 0\nfi$/.test(block), block);
  const dir = mkdtempSync(join(tmpdir(), 'wire-gate-branch-'));
  try {
    mkdirSync(join(dir, 'home'));
    const runBlock = (present) => {
      rmSync(join(dir, 'scripts'), { recursive: true, force: true });
      mkdirSync(join(dir, 'scripts'));
      for (const f of present) writeFileSync(join(dir, 'scripts', f), '');
      const out = join(dir, 'github-output');
      writeFileSync(out, '');
      rmSync(join(dir, 'home', 'report.txt'), { force: true });
      const script = ['set +e -uo pipefail', `WT_HOME=${JSON.stringify(join(dir, 'home'))}`, `GITHUB_OUTPUT=${JSON.stringify(out)}`, block ?? 'false', 'echo CONTINUED'].join('\n');
      const r = spawnSync('bash', ['-c', script], { cwd: dir, encoding: 'utf-8' });
      let report = null;
      try { report = readFileSync(join(dir, 'home', 'report.txt'), 'utf-8'); } catch { /* none written */ }
      return { status: r.status, stdout: r.stdout, output: readFileSync(out, 'utf-8'), report, all: r.stdout + r.stderr };
    };
    const old = runBlock(['cc-verified-fetch.mjs', 'check-wire-drift.mjs']);
    check('a branch without the gate helper fails as a stale branch, says to merge master and runs nothing more',
      old.status === 0 && !/CONTINUED/.test(old.stdout) && old.output === 'raises=\nfail=branch\n'
        && old.report === 'branch: FAIL (the branch predates scripts/max-tested-wire-gate.mjs on master, which this workflow runs. Merge master into the branch and push)\n',
      old.all);
    const older = runBlock([]);
    check('every missing script is named', /predates scripts\/max-tested-wire-gate\.mjs, scripts\/cc-verified-fetch\.mjs, scripts\/check-wire-drift\.mjs on master/.test(older.report ?? ''), older.all);
    const current = runBlock(['max-tested-wire-gate.mjs', 'cc-verified-fetch.mjs', 'check-wire-drift.mjs']);
    check('a current branch goes on, with nothing written', /CONTINUED/.test(current.stdout) && current.output === '' && current.report === null, current.all);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

header('live-test.yml comment report, run in bash');
{
  const block = blockOf(wf, /^\s*report_txt="\$\{WT_HOME:-\/nonexistent\}\/report\.txt"$/, /^\s*fi$/);
  check('the report block is found', block !== null, block);
  const dir = mkdtempSync(join(tmpdir(), 'wire-gate-report-'));
  try {
    const runBlock = (report) => {
      rmSync(join(dir, 'report.txt'), { force: true });
      if (report !== null) writeFileSync(join(dir, 'report.txt'), report);
      return spawnSync('bash', ['-c', ['set +e -uo pipefail', `WT_HOME=${JSON.stringify(dir)}`, block ?? 'false'].join('\n')], { encoding: 'utf-8' }).stdout;
    };
    check('a report that fits is printed whole', runBlock('install: PASS\nwire: FAIL (x)\n') === 'install: PASS\nwire: FAIL (x)\n');
    const big = Array.from({ length: 2000 }, (_, i) => `    [high] beta.transform: finding ${String(i).padStart(4, '0')} ${'x'.repeat(16)}`);
    const text = big.join('\n') + '\n';
    const out = runBlock(text).split('\n');
    const note = out[out.length - 2];
    const kept = out.slice(0, -2);
    check('a report past 60000 bytes is cut at a line end, under the limit',
      kept.length > 0 && kept.every((l, i) => l === big[i]) && Buffer.byteLength(kept.join('\n') + '\n') <= 60000, `${kept.length} lines`);
    check('and says it is cut, how big it is, and where the rest is',
      note === `(cut here: the report is ${Buffer.byteLength(text)} bytes, more than a comment holds, and the full workflow run's log has all of it)`, note);
    check('no report says the stages step did not start', /^\(no report/.test(runBlock(null)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const ci = readFileSync(join(REPO, '.github/workflows/ci.yml'), 'utf-8');
const STEP = 'maxTested — a PR live-test does not run may not change the file that claims it';
const ciStep = (() => {
  const nameAt = ci.indexOf(`- name: ${STEP}`);
  const runAt = ci.indexOf('run: |', nameAt);
  const lines = nameAt >= 0 && runAt > nameAt ? ci.slice(runAt).split('\n').slice(1) : [];
  const body = [];
  for (const l of lines) { if (!/^ {10}/.test(l)) break; body.push(l.slice(10)); }
  return body.join('\n');
})();

header('ci.yml step for a PR live-test does not run, in bash on a scratch merge commit');
{
  check('the step and its script are found', /git ls-tree "\$MERGE_SHA" -- "\$file"/.test(ciStep), ciStep);
  const root = mkdtempSync(join(tmpdir(), 'wire-gate-ci-'));
  const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=master', ...a], { cwd, encoding: 'utf-8' });
  const sha = (cwd, rev) => git(cwd, 'rev-parse', rev).stdout.trim();
  try {
    const origin = join(root, 'origin');
    const file = join(origin, 'src', 'live-fingerprint.ts');
    mkdirSync(join(origin, 'src'), { recursive: true });
    mkdirSync(join(origin, 'scripts'));
    writeFileSync(file, source('2.1.341'));
    writeFileSync(join(origin, 'scripts', 'max-tested-wire-gate.mjs'), '// the helper\n');
    writeFileSync(join(origin, 'README.md'), 'base\n');
    git(origin, 'init', '-q');
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', 'base');
    let prs = 0;
    // A pull request as Actions sees it: a head cut from `from` with `change` staged and committed,
    // and GitHub's test merge of that head into master's tip (first parent master, second the head),
    // under a ref of its own. `change` stages what it changes.
    const pull = (change, from = 'master') => {
      const n = ++prs;
      git(origin, 'checkout', '-qf', '-b', `pr-${n}`, from);
      change();
      git(origin, 'commit', '-qm', `head ${n}`);
      const head = sha(origin, 'HEAD');
      git(origin, 'checkout', '-qf', '--detach', 'master');
      const m = git(origin, 'merge', '-q', '--no-ff', '-m', `Merge ${head} into ${sha(origin, 'master')}`, head);
      const merge = sha(origin, 'HEAD');
      git(origin, 'update-ref', `refs/pull/${n}/merge`, merge);
      git(origin, 'checkout', '-qf', 'master');
      return { ref: `refs/pull/${n}/merge`, head: `refs/heads/pr-${n}`, merged: m.status === 0 };
    };
    const edit = (text) => () => { writeFileSync(file, text); git(origin, 'add', '-A'); };
    // The checkout Actions makes: the one commit, at depth 1, detached. Then the step, under `bash -e`,
    // with the commit's name in MERGE_SHA, where ci.yml puts github.sha. `first`, when given, runs in
    // the checkout ahead of the step and says whether it did what it set out to: it stands for a
    // script out of the PR that got to run first. `script` is the step, or a variant of it.
    let runs = 0;
    const runStep = (ref, { first, script = ciStep, named = true } = {}) => {
      const work = join(root, `work-${++runs}-${ref.replace(/\W/g, '_')}`);
      git(root, 'init', '-q', work);
      git(work, 'remote', 'add', 'origin', `file://${origin}`);
      git(work, 'fetch', '-q', '--no-tags', '--depth=1', 'origin', ref);
      git(work, 'checkout', '-q', '--detach', 'FETCH_HEAD');
      const merge = sha(work, 'HEAD');
      const shallow = git(work, 'rev-list', '--count', 'HEAD').stdout.trim() === '1';
      const did = first ? first(work, merge) : undefined;
      const env = { ...process.env, MERGE_SHA: merge };
      if (!named) delete env.MERGE_SHA;
      const r = spawnSync('bash', ['-e', '-c', script], { cwd: work, encoding: 'utf-8', env });
      return { status: r.status, all: r.stdout + r.stderr, shallow, did };
    };
    const FAIL = /::error file=src\/live-fingerprint\.ts::maxTested: FAIL \(this PR changes src\/live-fingerprint\.ts, which holds SUPPORTED_CC_RANGE\.maxTested, and live-test/;

    const other = pull(() => { writeFileSync(join(origin, 'README.md'), 'a fork was here\n'); git(origin, 'add', '-A'); });
    const otherRun = runStep(other.ref);
    check('the scratch checkout is the merge commit alone, as in Actions', other.merged && otherRun.shallow, otherRun.all);
    check('a PR that leaves the file alone passes', otherRun.status === 0 && /maxTested: ok \(src\/live-fingerprint\.ts is as the base has it\)/.test(otherRun.all), otherRun.all);

    const raise = runStep(pull(edit(source('2.1.346'))).ref);
    check('a raise fails the step, and the line says why and what to do',
      raise.status === 1 && FAIL.test(raise.all) && /pull_request run skips a fork's PR and a Dependabot PR/.test(raise.all)
        && /ask a maintainer to carry it on a branch of this repository/.test(raise.all), raise.all);
    const lower = runStep(pull(edit(source('2.1.300'))).ref);
    check('so does a lowered claim: any change to the file fails', lower.status === 1 && FAIL.test(lower.all), lower.all);
    const comment = runStep(pull(edit(`// a note\n${source('2.1.341')}`)).ref);
    check('and a comment, with the claim as it was', comment.status === 1 && FAIL.test(comment.all), comment.all);
    // Each of these read as no raise, or as a lower claim, to one of the readers #2061 went through.
    const shapes = [
      `// maxTested: '2.1.341'\n${source('2.1.400')}`,
      `// note\rexport const SUPPORTED_CC_RANGE = { maxTested: '2.1.400' };\nconst example = "export const SUPPORTED_CC_RANGE = { maxTested: '2.1.341' };";\n`,
      `if (true) /[/*]/.test('');\nexport const SUPPORTED_CC_RANGE = { maxTested: '2.1.400' };\nconst example = "*/ export const SUPPORTED_CC_RANGE = { maxTested: '2.1.341' }; /*"; // */\n`,
      `const newer = { min: '1.0.0', maxTested: '2.1.400' };\nexport const SUPPORTED_CC_RANGE = { maxTested: '2.1.341' }.maxTested ? newer : newer;\n`,
    ].map((text) => runStep(pull(edit(text)).ref));
    check('the shapes a reader of the source misread all fail: nothing is read', shapes.every((r) => r.status === 1 && FAIL.test(r.all)), shapes.map((r) => r.all).join('\n'));
    const helper = runStep(pull(() => {
      writeFileSync(file, source('2.1.346'));
      writeFileSync(join(origin, 'scripts', 'max-tested-wire-gate.mjs'), 'process.exit(0);\n');
      git(origin, 'add', '-A');
    }).ref);
    check("the PR's own scripts have no say: a raise beside an edited helper fails", helper.status === 1 && FAIL.test(helper.all), helper.all);

    // The review on #2061: a script out of the PR that ran ahead of the step fetches the base, makes
    // a second merge onto it whose tree is the base's own, and leaves HEAD there, with the raised file
    // still in the working tree. A step that read HEAD compared that merge with its first parent.
    const tree = (cwd, rev) => git(cwd, 'ls-tree', rev, '--', 'src/live-fingerprint.ts').stdout.trim();
    const decoy = (work, merge) => {
      const base = git(work, 'cat-file', '-p', merge).stdout.match(/^parent ([0-9a-f]+)$/m)[1];
      git(work, 'fetch', '-q', '--no-tags', '--depth=1', 'origin', base);
      const other = git(work, 'commit-tree', `${base}^{tree}`, '-p', base, '-p', merge, '-m', 'another merge').stdout.trim();
      git(work, 'update-ref', '--no-deref', 'HEAD', other);
      return sha(work, 'HEAD') === other && other !== merge && tree(work, 'HEAD') !== '' && tree(work, 'HEAD') === tree(work, base)
        && tree(work, merge) !== tree(work, base) && readFileSync(join(work, 'src', 'live-fingerprint.ts'), 'utf-8') === source('2.1.347');
    };
    const raised = pull(edit(source('2.1.347')));
    const fooled = runStep(raised.ref, { first: decoy, script: ciStep.replaceAll('"$MERGE_SHA"', 'HEAD') });
    check('the hole: with HEAD left on another merge, the same step reading HEAD passes a raise',
      fooled.did === true && fooled.status === 0 && /maxTested: ok/.test(fooled.all), fooled.all);
    const movedHead = runStep(raised.ref, { first: decoy });
    check("the step names the event's commit, so the moved HEAD hides nothing: the raise fails",
      movedHead.did === true && movedHead.status === 1 && FAIL.test(movedHead.all), movedHead.all);
    // And from the other side: a HEAD and a working tree that changed the file are not the PR.
    const strayed = runStep(other.ref, { first: (work, merge) => {
      writeFileSync(join(work, 'src', 'live-fingerprint.ts'), source('9.9.9'));
      git(work, 'commit', '-qam', 'not the event');
      return sha(work, 'HEAD') !== merge && tree(work, 'HEAD') !== tree(work, merge);
    } });
    check('nor does a HEAD that changed the file fail a PR whose merge left it alone',
      strayed.did === true && strayed.status === 0 && /maxTested: ok/.test(strayed.all), strayed.all);
    const unnamed = runStep(raised.ref, { named: false });
    check('with no commit named there is no decision, and it fails',
      unnamed.status === 1 && /maxTested: FAIL \(no decision: the event's commit is not a pull request merged into its base\)/.test(unnamed.all), unnamed.all);
    const gone = runStep(pull(() => { git(origin, 'rm', '-q', 'src/live-fingerprint.ts'); }).ref);
    check('a PR that deletes the file fails', gone.status === 1 && FAIL.test(gone.all), gone.all);
    const moved = runStep(pull(() => { git(origin, 'mv', 'src/live-fingerprint.ts', 'src/fingerprint.ts'); }).ref);
    check('and one that renames it', moved.status === 1 && FAIL.test(moved.all), moved.all);
    const mode = runStep(pull(() => { git(origin, 'update-index', '--chmod=+x', 'src/live-fingerprint.ts'); }).ref);
    check('and one that changes its mode alone', mode.status === 1 && FAIL.test(mode.all), mode.all);
    // The same bytes behind a symbolic link: the compiler would follow it to a file the PR wrote.
    const linked = runStep(pull(() => {
      writeFileSync(join(origin, 'src', 'elsewhere.ts'), source('2.1.400'));
      git(origin, 'add', '-A');
      const target = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: origin, encoding: 'utf-8', input: 'elsewhere.ts' }).stdout.trim();
      git(origin, 'update-index', '--cacheinfo', `120000,${target},src/live-fingerprint.ts`);
    }).ref);
    check('and one that puts a symbolic link in its place', linked.status === 1 && FAIL.test(linked.all), linked.all);

    // master moves on, and changes the file, after a PR was cut: the merge is into the new master.
    const before = sha(origin, 'master');
    writeFileSync(file, source('2.1.346'));
    writeFileSync(join(origin, 'CHANGELOG.md'), 'a bump\n');
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', 'the bot raises maxTested on master');
    const stale = pull(() => { writeFileSync(join(origin, 'README.md'), 'cut before the bump\n'); git(origin, 'add', '-A'); }, before);
    const staleRun = runStep(stale.ref);
    check('a PR cut before master changed the file, which leaves it alone, passes: the base is the master it merges into',
      stale.merged && staleRun.status === 0 && /maxTested: ok/.test(staleRun.all), staleRun.all);
    const staleEdit = pull(() => { writeFileSync(file, `${source('2.1.341')}\n// more\n`); writeFileSync(join(origin, 'README.md'), 'x\n'); git(origin, 'add', '-A'); }, before);
    const staleEditRun = staleEdit.merged ? runStep(staleEdit.ref) : null;
    check('and one that changes it too fails', staleEdit.merged && staleEditRun.status === 1 && FAIL.test(staleEditRun.all), staleEditRun?.all);

    const plain = runStep(other.head);
    check('a commit that is not a merge is no decision, and fails',
      plain.status === 1 && /maxTested: FAIL \(no decision: the event's commit is not a pull request merged into its base\)/.test(plain.all), plain.all);
    // A base with no such file: master before the file existed, with a PR that adds it.
    git(origin, 'rm', '-q', 'src/live-fingerprint.ts');
    git(origin, 'commit', '-qm', 'master without the file');
    const added = runStep(pull(() => { mkdirSync(join(origin, 'src'), { recursive: true }); writeFileSync(file, source('2.1.346')); git(origin, 'add', '-A'); }).ref);
    check('a base with no such file is no decision, and fails',
      added.status === 1 && /maxTested: FAIL \(no decision: the base commit has no src\/live-fingerprint\.ts\)/.test(added.all), added.all);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

header('ci.yml wiring');
{
  const job = ci.slice(ci.indexOf('  validate-package-json:'), ci.indexOf('\n  build:'));
  check('the step is in validate-package-json, a required check', job.includes(`- name: ${STEP}`));
  check("it runs on exactly the PRs live-test's condition skips, less the draft clause",
    /if: >-\n\s+github\.event_name == 'pull_request' &&\n\s+\(github\.event\.pull_request\.head\.repo\.full_name != github\.repository \|\|\n\s+github\.event\.pull_request\.user\.login == 'dependabot\[bot\]'\)\n\s+env:\n/.test(job.slice(job.indexOf(STEP))));
  // Every later step of the job runs a script out of the checkout, the PR's own on these PRs.
  const steps = job.split('\n').filter((l) => /^ {6}- /.test(l));
  check("it is the job's first step after the checkout: nothing out of the checkout has run before it",
    /^ {6}- uses: askalf\/ci\/actions\/checkout-with-retry@[0-9a-f]{40}\b/.test(steps[0] ?? '') && steps[1] === `      - name: ${STEP}`
      && steps.slice(2).some((l) => l.includes('package.json is valid JSON')), steps.slice(0, 3).join('\n'));
  check("it is handed the event's commit, github.sha, and reads neither HEAD nor the working tree",
    /\n {8}env:\n {10}MERGE_SHA: \$\{\{ github\.sha \}\}\n {8}run: \|\n/.test(job.slice(job.indexOf(STEP))) && !/\bHEAD\b/.test(ciStep) && !/\bcat\b(?!-file)|\bgrep\b|<\s*"?\$file/.test(ciStep), ciStep);
  check("live-test's condition is the one it negates",
    wf.includes("github.event.pull_request.head.repo.full_name == github.repository &&") && wf.includes("github.event.pull_request.user.login != 'dependabot[bot]')"));
  check("it compares the file's entry in the merge and in the merge's first parent",
    ciStep.includes('parents="$(git cat-file -p "$MERGE_SHA" |') && ciStep.includes('read -r base head more <<< "$parents"')
      && ciStep.includes('before="$(git ls-tree "$base" -- "$file" || true)"') && ciStep.includes('after="$(git ls-tree "$MERGE_SHA" -- "$file" || true)"'));
  check('it runs nothing out of the checkout, and reads no claim', !/\bnode\b|\bnpm\b|scripts\/|\.mjs/.test(ciStep), ciStep);
  check('the gate script no longer judges such a PR', cli('no-live-test', 'a', 'b').status === 2);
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
  check('every finding is listed, uncut', /findings "\$WT_HOME\/wire-report\.json" 2>&1 \| sed /.test(wf) && !/findings "\$WT_HOME\/wire-report\.json"[^\n]*\| head/.test(wf));
  check('a stale branch is caught before the first helper call',
    wf.indexOf('missing=""') >= 0 && wf.indexOf('missing=""') < wf.indexOf('run node scripts/max-tested-wire-gate.mjs claim'));
  check('a stale branch skips the live probe and fails the verdict', /\{ echo "raises="; echo "fail=branch"; \} >> "\$GITHUB_OUTPUT"/.test(wf)
    && /if: steps\.stages\.outputs\.fail == ''/.test(wf));
  check('the job exit status is still the verdict', /\[ "\$state" = "success" \]\s*\n\s*\n\s*- name: Cleanup/.test(wf));
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
