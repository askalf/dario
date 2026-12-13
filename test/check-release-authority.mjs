// scripts/check-release-authority.mjs: the CI gate that keeps any PR but a
// release PR from cutting a release (dario#1450 bumped to 6.12.8 on its own
// and the merge published it; dario#2043 did the same from a branch here).
// Pure helpers are tested directly; the
// end-to-end cases build a throwaway git repo per scenario so `git show` sees
// real commits. No network, no dist/ import.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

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

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
