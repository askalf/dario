// owner-pr-heal.yml's Heal step, run as it stands against throwaway repositories: a bare origin that
// holds master and the pull requests' branches, a fresh clone of it as the job's checkout (on master,
// as the runner's), and a stand-in for gh (test/fixtures/owner-pr-heal-gh.mjs, which passes
// Redline's runs to test/fixtures/drift-heal-gh.mjs) that answers from a fixture. bash, git, jq,
// node and the repository's own scripts are the real ones. Without what the step needs (bash, jq,
// git) it is skipped, except in CI, where it fails. The fixtures are removed when the test ends.
// preflight:allow-conflict-markers: a fixture's conflict is checked for markers.

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePrChangelog } from '../scripts/resolve-pr-changelog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else      { console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); fail++; }
}

const usable = process.platform !== 'win32' && spawnSync('bash', ['--noprofile', '--norc', '-c', 'jq -n 1 >/dev/null && git --version >/dev/null']).status === 0;
if (!usable) {
  if (process.env.CI) {
    console.log('  FAIL the heal step needs bash, jq and git, and this runner lacks one');
    process.exit(1);
  }
  console.log('  SKIP owner-pr-heal-e2e: needs bash, jq and git (CI runs it)');
  process.exit(0);
}

// The Heal step's script, cut from the workflow as the runner gets it.
function healScript() {
  const lines = readFileSync(join(ROOT, '.github', 'workflows', 'owner-pr-heal.yml'), 'utf8').split('\n');
  const at = lines.indexOf('      - name: Heal');
  const run = at === -1 ? -1 : lines.indexOf('        run: |', at);
  if (run === -1) throw new Error('the Heal step is not where this test reads it');
  const out = [];
  for (let i = run + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') { out.push(''); continue; }
    if (!l.startsWith('          ')) break;
    out.push(l.slice(10));
  }
  return out.join('\n');
}
const SCRIPT = healScript();
const WORKFLOW = readFileSync(join(ROOT, '.github', 'workflows', 'owner-pr-heal.yml'), 'utf8');
check('the job runs only in this repository and only from master, so it never runs another branch\'s scripts with the PAT',
  WORKFLOW.includes("    if: github.repository == 'askalf/dario' && github.ref == 'refs/heads/master'\n"));

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=master', '-c', 'core.autocrlf=false', ...a],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const SCRIPTS = ['drift-heal-plan.mjs', '_drift-patch-helpers.mjs', '_cc-release.mjs', 'resolve-pr-changelog.mjs'];
const fixtures = [];
process.on('exit', () => { for (const d of fixtures) rmSync(d, { recursive: true, force: true }); });

const HEAD = '# Changelog\n\n## [Unreleased]\n\n';
const BASE_LOG = `${HEAD}- **Older note.**\n\n## [1.0.0] - 2026-12-01\n\n- First.\n`;
const releasedLog = `${HEAD}## [1.0.1] - 2026-12-12\n\n- **Older note.**\n\n## [1.0.0] - 2026-12-01\n\n- First.\n`;
const noteLog = (note) => `${HEAD}- **${note}**\n\n- **Older note.**\n\n## [1.0.0] - 2026-12-01\n\n- First.\n`;

// master with a changelog and a source file, pushed to a bare origin; `old` is that commit.
function fixture() {
  const top = mkdtempSync(join(tmpdir(), 'dario-owner-heal-e2e-'));
  fixtures.push(top);
  const origin = join(top, 'origin.git');
  const work = join(top, 'work');
  mkdirSync(work);
  git(top, 'init', '-q', '--bare', origin);
  git(work, 'init', '-q');
  git(work, 'remote', 'add', 'origin', origin);
  mkdirSync(join(work, 'scripts'));
  for (const f of SCRIPTS) copyFileSync(join(ROOT, 'scripts', f), join(work, 'scripts', f));
  writeFileSync(join(work, 'CHANGELOG.md'), BASE_LOG);
  writeFileSync(join(work, 'src.txt'), 'one\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'base');
  git(work, 'push', '-q', 'origin', 'master');
  return { top, origin, work, old: git(work, 'rev-parse', 'HEAD') };
}

// A pull request's branch off `from`: its note in the changelog and its own file, plus `extra`.
function branch(fx, name, from, note, extra = () => {}) {
  git(fx.work, 'checkout', '-q', '-b', name, from);
  writeFileSync(join(fx.work, 'CHANGELOG.md'), noteLog(note));
  writeFileSync(join(fx.work, `${name.replace(/\//g, '-')}.txt`), `${note}\n`);
  extra();
  git(fx.work, 'add', '-A');
  git(fx.work, 'commit', '-q', '-m', note);
  git(fx.work, 'push', '-q', 'origin', name);
  const tip = git(fx.work, 'rev-parse', 'HEAD');
  git(fx.work, 'checkout', '-q', 'master');
  return tip;
}

// master releases the older note (so every branch's changelog conflicts), changing `src` too when given.
function release(fx, src = null) {
  git(fx.work, 'checkout', '-q', 'master');
  writeFileSync(join(fx.work, 'CHANGELOG.md'), releasedLog);
  if (src !== null) writeFileSync(join(fx.work, 'src.txt'), src);
  git(fx.work, 'add', '-A');
  git(fx.work, 'commit', '-q', '-m', 'release 1.0.1');
  git(fx.work, 'push', '-q', 'origin', 'master');
  return git(fx.work, 'rev-parse', 'HEAD');
}

const pr = (number, headRefName, headRefOid, over = {}) => ({
  number, isDraft: false, title: `PR ${number}`, author: { login: 'askalf' }, headRefName, headRefOid, baseRefName: 'master',
  headRepositoryOwner: { login: 'askalf' }, isCrossRepository: false, mergeStateStatus: 'DIRTY', ...over,
});
const review = (state, commit_id, body = '**Verdict: approve.** Fine.', login = 'sprayberry-redline') => ({ user: { login }, state, commit_id, body });

function heal(fx, spec) {
  const job = join(fx.top, `job-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  git(fx.top, 'clone', '-q', fx.origin, job);
  const stub = join(fx.top, 'stub');
  mkdirSync(stub, { recursive: true });
  copyFileSync(join(ROOT, 'test', 'fixtures', 'owner-pr-heal-gh.mjs'), join(stub, 'owner-pr-heal-gh.mjs'));
  copyFileSync(join(ROOT, 'test', 'fixtures', 'drift-heal-gh.mjs'), join(stub, 'drift-heal-gh.mjs'));
  writeFileSync(join(stub, 'gh'), `#!/bin/sh\nexec node "${join(stub, 'owner-pr-heal-gh.mjs')}" "$@"\n`);
  chmodSync(join(stub, 'gh'), 0o755);
  const fixturePath = join(fx.top, 'fixture.json');
  writeFileSync(fixturePath, JSON.stringify(spec));
  const runnerTemp = join(fx.top, 'runner-temp');
  mkdirSync(runnerTemp, { recursive: true });
  const ghlog = join(fx.top, 'gh.log');
  writeFileSync(ghlog, '');
  const counts = join(fx.top, 'counts.json');
  rmSync(counts, { force: true });
  const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', SCRIPT], {
    cwd: job,
    encoding: 'utf8',
    env: {
      ...process.env, PATH: `${stub}:${process.env.PATH}`, REPO: 'askalf/fx', GH_TOKEN: 'pat-token', RUNS_TOKEN: 'runs-token',
      RUNNER_TEMP: runnerTemp, HEAL_FIXTURE: fixturePath, HEAL_GHLOG: ghlog, HEAL_COUNTS: counts,
    },
  });
  const calls = readFileSync(ghlog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, calls };
}
const tipOf = (fx, b) => git(fx.top, '--git-dir', fx.origin, 'rev-parse', `refs/heads/${b}`);
const show = (fx, ref, path) => git(fx.top, '--git-dir', fx.origin, 'show', `${ref}:${path}`);
const section = (out, n) => (new RegExp(`=== #${n} [^\\n]*\\n[\\s\\S]*?(?=\\n=== #|\\nhealed=|$)`).exec(out) ?? [''])[0];

console.log('\n=== an approved owner PR in changelog conflict is healed; the rest are left alone ===');
{
  const fx = fixture();
  const a = branch(fx, 'feat/a', fx.old, 'Change a.');
  const b = branch(fx, 'feat/b', fx.old, 'Change b.');
  const c = branch(fx, 'feat/c', fx.old, 'Change c.');
  const d = branch(fx, 'feat/d', fx.old, 'Change d.');
  const e = branch(fx, 'feat/e', fx.old, 'Change e.');
  const master = release(fx);
  const others = ['feat/x1', 'feat/x2', 'feat/x3', 'feat/x4', 'bot/cc-drift-x5'].map((n) => branch(fx, n, fx.old, `Other ${n}.`));
  const r = heal(fx, {
    prs: [
      pr(1, 'feat/a', a), pr(2, 'feat/b', b), pr(3, 'feat/c', c), pr(4, 'feat/d', d), pr(5, 'feat/e', e),
      pr(11, 'feat/x1', others[0], { author: { login: 'someone' } }),
      pr(12, 'feat/x2', others[1], { isCrossRepository: true }),
      pr(13, 'feat/x3', others[2], { isDraft: true }),
      pr(14, 'feat/x4', others[3], { title: 'feat: x4 [HOLD]' }),
      pr(15, 'bot/cc-drift-x5', others[4]),
      pr(16, 'feat/x1', others[0], { mergeStateStatus: 'CLEAN' }),
    ],
    reviews: {
      1: [review('CHANGES_REQUESTED', 'f'.repeat(40)), review('APPROVED', a)],
      2: [review('APPROVED', b), review('CHANGES_REQUESTED', b, '**Verdict: request changes.** No.')],
      3: [review('APPROVED', c, '**Deterministic approval.** No model read this head.')],
      4: [review('APPROVED', d)],
      5: [review('APPROVED', 'e'.repeat(40)), review('APPROVED', e, 'Fine.', 'sprayberry-secondread')],
    },
    runs: [{ workflow: 'redline.yml', id: 1, event: 'pull_request', status: 'in_progress', display_title: 'Change d.', head_sha: d }],
  });
  check('the run ends cleanly and counts what it did', r.status === 0 && /healed=1 refused=0 skipped=4/.test(r.out), r.out);
  const tip = tipOf(fx, 'feat/a');
  const parents = git(fx.top, '--git-dir', fx.origin, 'rev-list', '--parents', '-n', '1', tip).split(' ').slice(1);
  check('A is pushed as a merge of master on top of its approved head', parents.length === 2 && parents[0] === a && parents[1] === master, parents.join(' '));
  check('A\'s changelog is the resolver\'s: master\'s with A\'s note on top of Unreleased',
    show(fx, tip, 'CHANGELOG.md') === resolvePrChangelog(BASE_LOG, noteLog('Change a.'), releasedLog).replace(/\n$/, ''), show(fx, tip, 'CHANGELOG.md'));
  check('A keeps its own file, and the merge commit names the branch',
    show(fx, tip, 'feat-a.txt') === 'Change a.' && git(fx.top, '--git-dir', fx.origin, 'log', '-1', '--format=%s', tip) === "Merge branch 'master' into feat/a");
  check('B, whose newest verdict at its head asks for changes, is left as it was', tipOf(fx, 'feat/b') === b && /SKIPPED: Redline's verdict at .* is CHANGES_REQUESTED/.test(section(r.out, 2)), section(r.out, 2));
  check('C, with only a deterministic approval, is left as it was', tipOf(fx, 'feat/c') === c && /is none, not an approval/.test(section(r.out, 3)), section(r.out, 3));
  check('D, with a Redline review running at its head, is left as it was', tipOf(fx, 'feat/d') === d && /SKIPPED: Redline is at work on this head/.test(section(r.out, 4)), section(r.out, 4));
  check('E, approved at another head and by another reviewer at this one, is left as it was', tipOf(fx, 'feat/e') === e && /is none, not an approval/.test(section(r.out, 5)), section(r.out, 5));
  check('another author\'s, a fork\'s, a draft, a held PR and a bot\'s are never read',
    ['#11', '#12', '#13', '#14', '#15', '#16'].every((n) => !r.out.includes(`=== ${n} `)) && others.every((t, i) => tipOf(fx, ['feat/x1', 'feat/x2', 'feat/x3', 'feat/x4', 'bot/cc-drift-x5'][i]) === t), r.out);
  check('the PR list and the reviews are read with the PAT, Redline\'s runs with the job\'s token',
    r.calls.filter((x) => x.args[0] === 'pr' || x.args[1] === '--paginate').every((x) => x.token === 'pat-token')
    && r.calls.some((x) => /\/actions\/workflows\//.test(String(x.args[1]))) && r.calls.filter((x) => /\/actions\/workflows\//.test(String(x.args[1]))).every((x) => x.token === 'runs-token'));
}

console.log('\n=== a conflict outside the changelog, or one the resolver refuses, is left for a person ===');
{
  const fx = fixture();
  const a = branch(fx, 'feat/src', fx.old, 'Change src.', () => writeFileSync(join(fx.work, 'src.txt'), 'pr side\n'));
  const b = branch(fx, 'feat/outside', fx.old, 'Change outside.', () => writeFileSync(join(fx.work, 'CHANGELOG.md'), noteLog('Change outside.').replace('- First.', '- First, reworded.')));
  release(fx, 'master side\n');
  const r = heal(fx, { prs: [pr(21, 'feat/src', a), pr(22, 'feat/outside', b)], reviews: { 21: [review('APPROVED', a)], 22: [review('APPROVED', b)] }, runs: [] });
  check('the run ends cleanly and counts two refusals', r.status === 0 && /healed=0 refused=2 skipped=0/.test(r.out), r.out);
  check('the PR whose source conflicts is untouched, and the step names the file', tipOf(fx, 'feat/src') === a && /REFUSED: conflicts outside CHANGELOG\.md:\n {4}src\.txt/.test(section(r.out, 21)), section(r.out, 21));
  check('the PR that also rewords a released entry is untouched', tipOf(fx, 'feat/outside') === b && /REFUSED: the conflict is not one/.test(section(r.out, 22)), section(r.out, 22));
}

console.log('\n=== a branch that moved since the list, or a branch two PRs share, is not pushed ===');
{
  const fx = fixture();
  const a = branch(fx, 'feat/moved', fx.old, 'Change moved.');
  const s = branch(fx, 'feat/shared', fx.old, 'Change shared.');
  const f = branch(fx, 'feat/forked', fx.old, 'Change forked.');
  release(fx);
  const listed = 'a'.repeat(40);
  const fork = { isCrossRepository: true, author: { login: 'someone' }, headRepositoryOwner: { login: 'someone' } };
  const r = heal(fx, {
    prs: [pr(31, 'feat/moved', listed), pr(32, 'feat/shared', s), pr(33, 'feat/shared', s, { baseRefName: 'next', mergeStateStatus: 'CLEAN' }),
      pr(34, 'feat/forked', f), pr(35, 'feat/forked', 'b'.repeat(40), fork)],
    reviews: { 31: [review('APPROVED', listed)], 32: [review('APPROVED', s)], 34: [review('APPROVED', f)] },
    runs: [],
  });
  check('the moved branch is skipped and left as origin has it', r.status === 0 && tipOf(fx, 'feat/moved') === a && /the branch moved since the list was read/.test(section(r.out, 31)), r.out);
  check('the shared branch is skipped before anything is read', tipOf(fx, 'feat/shared') === s && /also the head of #33/.test(section(r.out, 32))
    && !r.calls.some((x) => String(x.args[2] ?? '').includes('/pulls/32/')), section(r.out, 32));
  check('a fork\'s PR from a branch of the same name does not hold the owner\'s PR back', tipOf(fx, 'feat/forked') !== f
    && /HEALED/.test(section(r.out, 34)) && !r.out.includes('=== #35 '), section(r.out, 34));
}

console.log('\n=== nothing in conflict: nothing read past the list ===');
{
  const fx = fixture();
  const r = heal(fx, { prs: [pr(41, 'feat/clean', fx.old, { mergeStateStatus: 'CLEAN' })], runs: [] });
  check('the run says so and ends', r.status === 0 && /Owner PRs in conflict: 0\nNothing to do\./.test(r.out) && r.calls.length === 1, r.out);
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
