// scripts/check-release-authority.mjs: the CI gate that keeps any PR but a
// release PR from cutting a release (dario#1450 bumped to 6.12.8 on its own
// and the merge published it; dario#2043 did the same from a branch here).
// Pure helpers are tested directly; the
// end-to-end cases build a throwaway git repo per scenario so `git show` sees
// real commits. No network, no dist/ import.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

let pass = 0, fail = 0;
function check(label, cond) {
  if (cond) { console.log(`  ✅ ${label}`); pass++; }
  else { console.log(`  ❌ ${label}`); fail++; }
}
function header(label) {
  console.log(`\n======================================================================`);
  console.log(`  ${label}`);
  console.log(`======================================================================`);
}

const { isReleaseBranch, RELEASE_BRANCH_PREFIXES, newReleaseHeadings, releaseChanges, main } = await import('../scripts/check-release-authority.mjs');
const { TRAIN_PREFIX } = await import('../scripts/release-train.mjs');
const { DRIFT_PREFIXES } = await import('../scripts/drift-heal-plan.mjs');

const REPO = 'askalf/dario';
const FORK = 'someone/dario';

header('isReleaseBranch: which PRs may cut a release');
{
  const here = (headRef) => isReleaseBranch({ headRepo: REPO, baseRepo: REPO, headRef });
  check('the release prefixes are the train\'s, the drift bots\' and a hand-made release\'s',
    JSON.stringify(RELEASE_BRANCH_PREFIXES) === JSON.stringify([TRAIN_PREFIX, ...DRIFT_PREFIXES, 'release-']));
  check('the release train\'s branch here may', here(`${TRAIN_PREFIX}v6.29.7-49121823957-1`));
  check('each drift bot\'s branch here may', here('bot/cc-drift-v2.1.400') && here('bot/template-label-20261213-101500') && here('bot/template-rebake-20261213-101500'));
  check('a release made by hand on a release-* branch here may (the #2035 shape)', here('release-v6.29.0') && here('release-6.28.0'));
  check('a fix branch here may not (the #2043 shape)', !here('codex-api-instructions-cached') && !here('fix/pool-floor'));
  check('another bot branch here may not', !here('bot/other-thing') && !here('bot/release-trainer'));
  check('a name that holds a release prefix past its start may not', !here('fix/release-v6.29.0') && !here('my-bot/cc-drift-v2'));
  check('a fork\'s branch named like a release branch may not (the #1450 shape, renamed)',
    !isReleaseBranch({ headRepo: FORK, baseRepo: REPO, headRef: 'release-v6.12.8' }) && !isReleaseBranch({ headRepo: FORK, baseRepo: REPO, headRef: `${TRAIN_PREFIX}v1-1-1` }));
  check('a deleted fork (no head repo), or no base repo, may not',
    !isReleaseBranch({ headRepo: '', baseRepo: REPO, headRef: 'release-v1' }) && !isReleaseBranch({ headRepo: REPO, baseRepo: '', headRef: 'release-v1' }));
  check('neither repo (a run by hand with no repository set) may not',
    !isReleaseBranch({ headRef: 'release-v1' }) && !isReleaseBranch({ headRepo: '', baseRepo: '', headRef: 'release-v1' }));
  check('no head branch may not', !here('') && !here(undefined));
}

const LOG = [
  '# Changelog', '',
  '## [Unreleased]', '',
  '## [6.12.7] - 2026-09-26', '',
  '- **Old entry.** Shipped already.', '',
].join('\n');
const CUT = LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n## [6.12.8] - 2026-09-27\n\n- **Hard floor.** New.\n');
const NOTED = LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n- **Hard floor.** New.\n');

header('newReleaseHeadings');
{
  check('a new dated release heading is found', newReleaseHeadings(LOG, CUT).join() === '## [6.12.8] - 2026-09-27');
  check('an undated release heading is found', newReleaseHeadings(LOG, LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n## [6.12.8]\n')).length === 1);
  check('a bullet under Unreleased is not a release', newReleaseHeadings(LOG, NOTED).length === 0);
  check('an existing release heading is not new', newReleaseHeadings(LOG, LOG).length === 0);
  check('a `## Notes` heading is not a release', newReleaseHeadings(LOG, LOG + '## Notes\n').length === 0);
}

const pkg = (v) => ({ name: '@askalf/dario', version: v });
const lock = (v, root = v) => ({ name: '@askalf/dario', version: v, packages: { '': { version: root } } });

header('releaseChanges — each release slot on its own');
{
  const same = { basePkg: pkg('6.12.7'), headPkg: pkg('6.12.7'), baseLock: lock('6.12.7'), headLock: lock('6.12.7'), baseLog: LOG, headLog: NOTED };
  check('no release-cutting change → empty', releaseChanges(same).length === 0);
  check('package.json bump alone is caught', releaseChanges({ ...same, headPkg: pkg('6.12.8') }).length === 1);
  check('lockfile .version alone is caught', releaseChanges({ ...same, headLock: lock('6.12.8', '6.12.7') }).length === 1);
  check('lockfile packages[""] alone is caught', releaseChanges({ ...same, headLock: lock('6.12.7', '6.12.8') }).length === 1);
  check('release heading alone is caught', releaseChanges({ ...same, headLog: CUT }).length === 1);
  check('the full #1450 bump reports all four', releaseChanges({ ...same, headPkg: pkg('6.12.8'), headLock: lock('6.12.8'), headLog: CUT }).length === 4);
}

// ---------------------------------------------------------------- end-to-end
function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
async function writeState(dir, v, log) {
  await writeFile(join(dir, 'package.json'), JSON.stringify(pkg(v), null, 2) + '\n');
  await writeFile(join(dir, 'package-lock.json'), JSON.stringify(lock(v), null, 2) + '\n');
  await writeFile(join(dir, 'CHANGELOG.md'), log);
}
async function scenario(label, { version, log, headRepo = FORK, headRef = 'fix/pool-floor' }, expectExit) {
  const dir = await mkdtemp(join(tmpdir(), 'dario-release-authority-'));
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 't@example.invalid']);
  git(dir, ['config', 'user.name', 't']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  await writeState(dir, '6.12.7', LOG);
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']);
  await writeState(dir, version, log);
  await writeFile(join(dir, 'pool.ts'), 'export const floor = 0.05;\n');
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'head']);
  const head = git(dir, ['rev-parse', 'HEAD']);
  const prev = process.cwd();
  process.chdir(dir);
  const origLog = console.log, origErr = console.error;
  console.log = () => {}; console.error = () => {};
  let code;
  try {
    code = main({ BASE_SHA: base, HEAD_SHA: head, HEAD_REPO: headRepo, HEAD_REF: headRef, GITHUB_REPOSITORY: REPO });
  } finally { console.log = origLog; console.error = origErr; process.chdir(prev); }
  check(`${label} → exit ${expectExit}`, code === expectExit);
  await rm(dir, { recursive: true, force: true });
}

header('end-to-end against real commits');
await scenario('fork contributor bumps and cuts a heading (#1450)', { version: '6.12.8', log: CUT }, 1);
await scenario('fork contributor bumps package.json only', { version: '6.12.8', log: NOTED }, 1);
await scenario('fork contributor cuts a heading only', { version: '6.12.7', log: CUT }, 1);
await scenario('fork contributor with notes under Unreleased', { version: '6.12.7', log: NOTED }, 0);
await scenario('a fix branch here bumps and cuts a heading (#2043)', { version: '6.12.8', log: CUT, headRepo: REPO }, 1);
await scenario('a fix branch here bumps package.json only', { version: '6.12.8', log: NOTED, headRepo: REPO }, 1);
await scenario('a fix branch here with notes under Unreleased', { version: '6.12.7', log: NOTED, headRepo: REPO }, 0);
await scenario('the release train\'s PR', { version: '6.12.8', log: CUT, headRepo: REPO, headRef: `${TRAIN_PREFIX}v6.12.8-700-1` }, 0);
await scenario('a drift bot\'s PR', { version: '6.12.8', log: CUT, headRepo: REPO, headRef: 'bot/cc-drift-v2.1.400' }, 0);
await scenario('a release made by hand on a release-* branch here', { version: '6.12.8', log: CUT, headRepo: REPO, headRef: 'release-v6.12.8' }, 0);
await scenario('a fork\'s branch named like a release branch', { version: '6.12.8', log: CUT, headRef: 'release-v6.12.8' }, 1);
check('no BASE_SHA → exit 0', main({ HEAD_SHA: 'HEAD', HEAD_REPO: FORK, HEAD_REF: 'fix/x', GITHUB_REPOSITORY: REPO }) === 0);

// ------------------------------------------------- the ci.yml step, in bash
// The step judges GitHub's test merge (github.sha) against that commit's own first parent, the
// master it merges into. pull_request.base.sha can be older: a release merged to master after the
// event's snapshot would then read as the PR's own bump (review on #2072).
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-release-authority.mjs');
const ci = readFileSync(join(dirname(SCRIPT), '..', '.github', 'workflows', 'ci.yml'), 'utf-8');
const ciStep = (() => {
  const nameAt = ci.indexOf('- name: release authority, only a release PR cuts a release');
  const runAt = ci.indexOf('run: |', nameAt);
  const lines = nameAt >= 0 && runAt > nameAt ? ci.slice(runAt).split('\n').slice(1) : [];
  const body = [];
  for (const l of lines) { if (!/^ {10}/.test(l)) break; body.push(l.slice(10)); }
  return body.join('\n');
})();

header('ci.yml step, in bash on a scratch merge commit');
{
  const CALL = 'BASE_SHA="$base" HEAD_SHA="$MERGE_SHA" node scripts/check-release-authority.mjs';
  check('the step judges the merge commit against its first parent, and not the event base',
    ciStep.includes('parents="$(git cat-file -p "$MERGE_SHA" |') && ciStep.includes('read -r base head more <<< "$parents"')
      && ciStep.includes('git fetch --no-tags --depth=1 origin "$base"') && ciStep.split(CALL).length === 2
      && !ci.slice(ci.indexOf('- name: release authority')).split('\n      - ')[0].includes('pull_request.base.sha')
      // runStep below hands the script the merge commit itself, so the workflow's binding is
      // checked here: a step that lost it, or named the PR's head, would fail every pull request.
      // A line of its own: the same text commented out binds nothing (review on #2082).
      && /^\s+MERGE_SHA: \$\{\{ github\.sha \}\}\s*$/m.test(ci.slice(ci.indexOf('- name: release authority')).split('\n      - ')[0]), ciStep);
  const root = await mkdtemp(join(tmpdir(), 'dario-release-authority-ci-'));
  const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=master', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf-8' });
  const sha = (cwd, rev) => g(cwd, 'rev-parse', rev).stdout.trim();
  try {
    const origin = join(root, 'origin');
    g(root, 'init', '-q', origin);
    await writeState(origin, '6.12.7', LOG);
    await writeFile(join(origin, 'README.md'), 'base\n');
    g(origin, 'add', '-A'); g(origin, 'commit', '-qm', 'base');
    const eventBase = sha(origin, 'master');
    let prs = 0;
    // A pull request as Actions sees it: a head cut from `from` with `change` committed, and GitHub's
    // test merge of that head into master's tip (first parent master, second the head) under a ref.
    const pull = async (branch, change, from = 'master') => {
      const n = ++prs;
      g(origin, 'checkout', '-qf', '-b', branch, from);
      await change();
      g(origin, 'add', '-A'); g(origin, 'commit', '-qm', `head ${n}`);
      const head = sha(origin, 'HEAD');
      g(origin, 'checkout', '-qf', '--detach', 'master');
      g(origin, 'merge', '-q', '--no-ff', '-m', `Merge ${head} into master`, head);
      const merge = sha(origin, 'HEAD');
      g(origin, 'update-ref', `refs/pull/${n}/merge`, merge);
      g(origin, 'checkout', '-qf', 'master');
      return { ref: `refs/pull/${n}/merge`, merge };
    };
    // The checkout Actions makes (the one commit, at depth 1, detached), then the step under
    // `bash -e` with ci.yml's env. The step's node call runs this tree's script.
    let runs = 0;
    const runStep = (ref, headRef, headRepo = REPO) => {
      const work = join(root, `work-${++runs}`);
      g(root, 'init', '-q', work);
      g(work, 'remote', 'add', 'origin', `file://${origin}`);
      g(work, 'fetch', '-q', '--no-tags', '--depth=1', 'origin', ref);
      g(work, 'checkout', '-q', '--detach', 'FETCH_HEAD');
      const script = ciStep.replace('node scripts/check-release-authority.mjs', `node ${JSON.stringify(SCRIPT)}`);
      const env = { ...process.env, MERGE_SHA: sha(work, 'HEAD'), HEAD_REPO: headRepo, HEAD_REF: headRef, GITHUB_REPOSITORY: REPO };
      const r = spawnSync('bash', ['-e', '-c', script], { cwd: work, encoding: 'utf-8', env });
      return { status: r.status, all: r.stdout + r.stderr };
    };

    // The daily release merges to master after the event's snapshot, then GitHub makes the test merge
    // of a docs PR cut from the event base.
    await writeState(origin, '6.12.8', CUT);
    g(origin, 'add', '-A'); g(origin, 'commit', '-qm', 'release 6.12.8');
    const docs = await pull('fix/docs', async () => writeFile(join(origin, 'README.md'), 'docs fix\n'), eventBase);
    const prev = process.cwd();
    process.chdir(origin);
    const origLog = console.log, origErr = console.error;
    console.log = () => {}; console.error = () => {};
    let fromEventBase;
    try {
      fromEventBase = main({ BASE_SHA: eventBase, HEAD_SHA: docs.merge, HEAD_REPO: REPO, HEAD_REF: 'fix/docs', GITHUB_REPOSITORY: REPO });
    } finally { console.log = origLog; console.error = origErr; process.chdir(prev); }
    check('judged from the event base, the docs PR is blamed for the release merged since (the case)', fromEventBase === 1);
    const docsRun = runStep(docs.ref, 'fix/docs');
    check('the step passes the docs PR: it judges from the merge commit\'s first parent',
      docsRun.status === 0 && /no release-cutting change: ok/.test(docsRun.all), docsRun.all);

    const bump = runStep((await pull('fix/bump', async () => writeState(origin, '6.12.9', CUT))).ref, 'fix/bump');
    check('the step fails a fix branch here that bumps', bump.status === 1 && /package\.json version 6\.12\.8 -> 6\.12\.9/.test(bump.all), bump.all);
    const rel = runStep((await pull('release-v6.12.9', async () => writeState(origin, '6.12.9', CUT))).ref, 'release-v6.12.9');
    check('the step passes a release made by hand on a release-* branch here', rel.status === 0 && /is a release branch in this repository/.test(rel.all), rel.all);
    const notMerge = runStep('refs/heads/master', 'fix/docs');
    check('a commit that is not a test merge is no decision, and fails', notMerge.status === 1 && /no decision: the event's commit is not a pull request merged into its base/.test(notMerge.all), notMerge.all);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
