// scripts/check-changelog.mjs — the CI gate that makes a src/ change carry a
// release note. Pure helpers are tested directly; the end-to-end cases build a
// throwaway git repo per scenario so `git diff`/`git show` see real commits.
// No network, no dist/ import.

import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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

const { sectionsOf, newReleaseNoteBullets, releaseNoteProblems, main } = await import('../scripts/check-changelog.mjs');

const BASE_LOG = [
  '# Changelog', '',
  '## [Unreleased]', '',
  '## [6.0.22] - 2026-09-05', '',
  '- **Old entry.** Shipped already.', '',
].join('\n');

header('sectionsOf');
{
  const s = sectionsOf(BASE_LOG);
  check('finds both headings', s.has('## [Unreleased]') && s.has('## [6.0.22] - 2026-09-05'));
  check('Unreleased is empty at base', s.get('## [Unreleased]').size === 0);
  check('old section holds its bullet', s.get('## [6.0.22] - 2026-09-05').has('- **Old entry.** Shipped already.'));
  check('CRLF input parses the same', sectionsOf(BASE_LOG.replace(/\n/g, '\r\n')).get('## [6.0.22] - 2026-09-05').size === 1);
}

header('newReleaseNoteBullets — what counts as a release note for THIS PR');
{
  const withNew = BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n- **New thing.** Added.\n');
  check('a bullet added under Unreleased counts', newReleaseNoteBullets(BASE_LOG, withNew).length === 1);

  const oldEdit = BASE_LOG.replace('Shipped already.', 'Shipped already (typo fixed).');
  check('editing an OLD entry does not count (the #1217 review bypass)', newReleaseNoteBullets(BASE_LOG, oldEdit).length === 0);

  const oldAdd = BASE_LOG.replace('- **Old entry.** Shipped already.\n', '- **Old entry.** Shipped already.\n- **Backfilled.** Into an old release.\n');
  check('adding a bullet to an OLD release section does not count', newReleaseNoteBullets(BASE_LOG, oldAdd).length === 0);

  const deletion = BASE_LOG.replace('- **Old entry.** Shipped already.\n', '');
  check('deleting text does not count', newReleaseNoteBullets(BASE_LOG, deletion).length === 0);

  check('unchanged file yields nothing', newReleaseNoteBullets(BASE_LOG, BASE_LOG).length === 0);

  // A version-bump PR: Unreleased had a bullet at base; head renames the
  // section to the new version and adds a fresh empty Unreleased above.
  const baseWithPending = BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n- **Pending.** Landed earlier.\n');
  const bumped = baseWithPending.replace('## [Unreleased]\n\n- **Pending.** Landed earlier.\n', '## [Unreleased]\n\n## [6.0.23] - 2026-09-06\n\n- **Pending.** Landed earlier.\n');
  check('a bump that only MOVES bullets adds no new note', newReleaseNoteBullets(baseWithPending, bumped).length === 0);
  const bumpedWithOwn = bumped.replace('- **Pending.** Landed earlier.\n', '- **Pending.** Landed earlier.\n- **Bump-carried fix.** New in this PR.\n');
  check('a bullet under a NEW release heading counts', newReleaseNoteBullets(baseWithPending, bumpedWithOwn).length === 1);

  // Second review on #1217: any new `## ` heading used to count as a release
  // section, so `## Notes` + a bullet passed the gate.
  const notesHeading = BASE_LOG + '## Notes\n\n- updated docs\n';
  check('a bullet under an arbitrary NEW non-release heading does NOT count', newReleaseNoteBullets(BASE_LOG, notesHeading).length === 0);
  const undatedRelease = BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n## [6.0.23]\n\n- **Undated release heading.** Still a release.\n');
  check('an undated `## [x.y.z]` heading still counts as a release section', newReleaseNoteBullets(BASE_LOG, undatedRelease).length === 1);

  // Third review on #1217: by text alone a REWORDED Unreleased bullet looks
  // new. The gate is a count.
  const reworded = baseWithPending.replace('- **Pending.** Landed earlier.', '- **Pending.** Landed earlier!');
  check('rewording an existing Unreleased bullet does NOT count', newReleaseNoteBullets(baseWithPending, reworded).length === 0);
  const rewordedPlusNew = reworded.replace('- **Pending.** Landed earlier!\n', '- **Pending.** Landed earlier!\n- **Really new.** This PR.\n');
  check('reword + a genuinely new bullet counts once', newReleaseNoteBullets(baseWithPending, rewordedPlusNew).length >= 1);
}

// ---------------------------------------------------------------- end-to-end
function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
async function repo() {
  const dir = await mkdtemp(join(tmpdir(), 'dario-changelog-gate-'));
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 't@example.invalid']);
  git(dir, ['config', 'user.name', 't']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  await mkdir(join(dir, 'src'));
  await writeFile(join(dir, 'CHANGELOG.md'), BASE_LOG);
  await writeFile(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  await writeFile(join(dir, 'README.md'), 'readme\n');
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']);
  return { dir, base };
}
async function scenario(label, mutate, expectExit, labels = '') {
  const { dir } = await repo();
  await mutate(dir);
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'head']);
  const head = git(dir, ['rev-parse', 'HEAD']);
  // Judge against the commit just before HEAD: a scenario may lay down an
  // extra base commit inside mutate() (the reworded-bullet case does).
  const base = git(dir, ['rev-parse', 'HEAD~1']);
  const prev = process.cwd();
  process.chdir(dir);
  const origLog = console.log, origErr = console.error;
  console.log = () => {}; console.error = () => {};
  let code;
  try { code = main({ BASE_SHA: base, HEAD_SHA: head, PR_LABELS: labels }); }
  finally { console.log = origLog; console.error = origErr; process.chdir(prev); }
  check(`${label} → exit ${expectExit}`, code === expectExit);
  await rm(dir, { recursive: true, force: true });
}

header('end-to-end against real commits');
await scenario('src change + new Unreleased bullet', async (d) => {
  await writeFile(join(d, 'src', 'a.ts'), 'export const a = 2;\n');
  await writeFile(join(d, 'CHANGELOG.md'), BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n- **Changed a.** Now 2.\n'));
}, 0);
await scenario('src change, CHANGELOG untouched', async (d) => {
  await writeFile(join(d, 'src', 'a.ts'), 'export const a = 2;\n');
}, 1);
await scenario('src change + only an OLD-entry typo fix (the bypass)', async (d) => {
  await writeFile(join(d, 'src', 'a.ts'), 'export const a = 2;\n');
  await writeFile(join(d, 'CHANGELOG.md'), BASE_LOG.replace('Shipped already.', 'Shipped already (typo).'));
}, 1);
await scenario('src change + bullet added to an OLD release', async (d) => {
  await writeFile(join(d, 'src', 'a.ts'), 'export const a = 2;\n');
  await writeFile(join(d, 'CHANGELOG.md'), BASE_LOG.replace('- **Old entry.** Shipped already.\n', '- **Old entry.** Shipped already.\n- **Sneaky.** Old section.\n'));
}, 1);
await scenario('src change + bullet under a new non-release `## Notes` heading (2nd bypass)', async (d) => {
  await writeFile(join(d, 'src', 'a.ts'), 'export const a = 2;\n');
  await writeFile(join(d, 'CHANGELOG.md'), BASE_LOG + '## Notes\n\n- updated docs\n');
}, 1);
await scenario('src change + no-changelog label', async (d) => {
  await writeFile(join(d, 'src', 'a.ts'), 'export const a = 2;\n');
}, 0, 'ci,no-changelog');
await scenario('docs-only change, CHANGELOG untouched', async (d) => {
  await writeFile(join(d, 'README.md'), 'readme 2\n');
}, 0);
await scenario('src change + only a REWORDED existing Unreleased bullet', async (d) => {
  // base for this scenario has a pending bullet; write it first as a base commit
  await writeFile(join(d, 'CHANGELOG.md'), BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n- **Pending.** Landed earlier.\n'));
  git(d, ['add', '-A']); git(d, ['commit', '-q', '-m', 'pending']);
  await writeFile(join(d, 'src', 'a.ts'), 'export const a = 2;\n');
  await writeFile(join(d, 'CHANGELOG.md'), BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n- **Pending.** Landed earlier!\n'));
}, 1);

header('base advanced after the fork — the PR must be judged on ITS changes');
{
  // master: base ─┬─ (PR) README-only
  //               └─ (master moved) src/b.ts + its own changelog bullet
  const { dir, base } = await repo();
  git(dir, ['checkout', '-q', '-b', 'pr']);
  await writeFile(join(dir, 'README.md'), 'readme from the PR\n');
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'pr: docs only']);
  const prHead = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['checkout', '-q', 'master']);
  await writeFile(join(dir, 'src', 'b.ts'), 'export const b = 1;\n');
  await writeFile(join(dir, 'CHANGELOG.md'), BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n- **b.** Someone else shipped this.\n'));
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'master: unrelated src change']);
  const movedBase = git(dir, ['rev-parse', 'HEAD']);
  // What Actions checks out on pull_request: base with the PR merged in.
  git(dir, ['checkout', '-q', '-b', 'merge', 'master']);
  git(dir, ['merge', '-q', '--no-edit', 'pr']);
  const mergeSha = git(dir, ['rev-parse', 'HEAD']);
  const prev = process.cwd(); process.chdir(dir);
  const origLog = console.log, origErr = console.error; console.log = () => {}; console.error = () => {};
  let viaMerge, viaHead;
  try {
    viaMerge = main({ BASE_SHA: movedBase, HEAD_SHA: mergeSha, PR_LABELS: '' });
    viaHead = main({ BASE_SHA: movedBase, HEAD_SHA: prHead, PR_LABELS: '' });
  } finally { console.log = origLog; console.error = origErr; process.chdir(prev); }
  check('docs-only PR passes when judged as the merge commit (CI shape) → exit 0', viaMerge === 0);
  check('docs-only PR passes when judged as its stale head via merge-base → exit 0', viaHead === 0);
  check('sanity: the naive two-dot diff WOULD have blamed src/b.ts on the PR',
    git(dir, ['diff', '--name-only', movedBase, prHead]).includes('src/b.ts'));
  await rm(dir, { recursive: true, force: true });
  void base;
}
{
  // No BASE_SHA = a push run; must be a no-op regardless of tree state.
  check('no BASE_SHA → exit 0', main({ HEAD_SHA: 'HEAD', PR_LABELS: '' }) === 0);
}

header('releaseNoteProblems — a bump carries every pending note');
{
  const cut = BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n## [6.0.23] - 2026-09-06\n\n- **Mine.** New.\n');
  check('promoted, Unreleased empty → no problems', releaseNoteProblems(cut, '6.0.23').length === 0);
  const stranded = cut.replace('## [Unreleased]\n', '## [Unreleased]\n\n### Fixed\n\n- **Merged meanwhile.** Theirs.\n');
  const p = releaseNoteProblems(stranded, '6.0.23');
  check('a bullet left under Unreleased is named (6.8.7 / 6.10.3)', p.length === 1 && p[0].includes('fold-unreleased'));
  check('a bump with no section for its version is named', releaseNoteProblems(BASE_LOG, '6.0.23').some((x) => x.includes('no `## [6.0.23]')));
  check('an empty section for the version is named', releaseNoteProblems(BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n## [6.0.23] - 2026-09-06\n'), '6.0.23').some((x) => x.includes('no bullets')));
  check('headings alone under Unreleased are not notes', releaseNoteProblems(cut.replace('## [Unreleased]\n', '## [Unreleased]\n\n### Fixed\n'), '6.0.23').length === 0);
}

header('end-to-end: a version bump is judged even with the no-changelog label');
async function bumpScenario(label, baseLog, headLog, expectExit, labels = '') {
  const { dir } = await repo();
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '6.0.22' }) + '\n');
  await writeFile(join(dir, 'CHANGELOG.md'), baseLog);
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'base with version']);
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '6.0.23' }) + '\n');
  await writeFile(join(dir, 'CHANGELOG.md'), headLog);
  git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'bump']);
  const base = git(dir, ['rev-parse', 'HEAD~1']);
  const head = git(dir, ['rev-parse', 'HEAD']);
  const prev = process.cwd(); process.chdir(dir);
  const origLog = console.log, origErr = console.error; console.log = () => {}; console.error = () => {};
  let code;
  try { code = main({ BASE_SHA: base, HEAD_SHA: head, PR_LABELS: labels }); }
  finally { console.log = origLog; console.error = origErr; process.chdir(prev); }
  check(`${label} → exit ${expectExit}`, code === expectExit);
  await rm(dir, { recursive: true, force: true });
}
{
  const pending = BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n- **Pending.** Landed earlier.\n');
  const promoted = BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n## [6.0.23] - 2026-09-06\n\n- **Pending.** Landed earlier.\n');
  const headingBelow = pending.replace('## [6.0.22]', '## [6.0.23] - 2026-09-06\n\n- **Mine.** New.\n\n## [6.0.22]');
  await bumpScenario('bump that promotes Unreleased', pending, promoted, 0);
  await bumpScenario('bump that adds its heading below a non-empty Unreleased', pending, headingBelow, 1);
  await bumpScenario('same, with no-changelog label — still judged', pending, headingBelow, 1, 'no-changelog');
  await bumpScenario('bump with no section for the new version', BASE_LOG, BASE_LOG, 1);
}

// ------------------------------------------------------------ changelog.d/
const frag = await import('../scripts/changelog-fragments.mjs');

header('changelog.d entries: what the fold can print as written');
{
  const { fragmentProblem, fragmentPathProblem, fragmentBullets, isFragmentPath } = frag;
  check('one bullet is an entry', fragmentProblem('- **Changed a.** Now 2.\n') === null);
  check('a bullet with an indented further line is an entry', fragmentProblem('- **Changed a.** Now 2,\n  and stays 2.\n') === null);
  check('a tab-indented further line is an entry', fragmentProblem('- **Changed a.**\n\tNow 2.\n') === null);
  check('two bullets are an entry carrying two', fragmentProblem('- **One.** A.\n- **Two.** B.\n') === null && fragmentBullets('- **One.** A.\n- **Two.** B.\n') === 2);
  check('CRLF line ends are an entry', fragmentProblem('- **Changed a.**\r\n  Now 2.\r\n') === null);
  check('empty is refused', fragmentProblem('\n\n') !== null);
  check('a first line that is not a bullet is refused', fragmentProblem('Changed a.\n') !== null);
  check('a heading is refused', fragmentProblem('## [6.0.23] - 2026-09-06\n- **x.** y.\n') !== null);
  check('a heading as a further line is refused', fragmentProblem('- **x.** y.\n## [6.0.23]\n') !== null);
  check('a blank line between bullets is refused', fragmentProblem('- **One.** A.\n\n- **Two.** B.\n') !== null);
  check('an empty bullet is refused', fragmentProblem('- \n') !== null);
  check('an HTML comment is refused', fragmentProblem('- **x.** <!-- hidden\n') !== null);
  check('a control byte is refused', fragmentProblem('- **x.** \u0007\n') !== null);
  check('a name under changelog.d is an entry path', isFragmentPath('changelog.d/fix-pool-floor.md') && fragmentPathProblem('changelog.d/fix-pool-floor.md') === null);
  check('the guide is not an entry but is allowed', !isFragmentPath('changelog.d/README.md') && fragmentPathProblem('changelog.d/README.md') === null);
  check('a nested path is refused', fragmentPathProblem('changelog.d/sub/x.md') !== null);
  check('a name with a space is refused', fragmentPathProblem('changelog.d/my fix.md') !== null);
  check('a name that is not .md is refused', fragmentPathProblem('changelog.d/fix.txt') !== null);
}

header('fragmentChanges: the entries a PR adds or changes');
{
  const { fragmentChanges } = await import('../scripts/check-changelog.mjs');
  const texts = { 'changelog.d/a.md': '- **A.** One.\n', 'changelog.d/b.md': '- **B.** One.\n- **B2.** Two.\n', 'changelog.d/bad.md': 'not a bullet\n' };
  const read = (p) => texts[p] ?? '';
  const r = fragmentChanges('A\tchangelog.d/a.md\nA\tchangelog.d/b.md\nM\tsrc/x.ts\n', read);
  check('added entries count their bullets', r.added === 3 && r.files.length === 2 && r.problems.length === 0);
  check('a changed entry is checked but adds nothing', fragmentChanges('M\tchangelog.d/a.md\n', read).added === 0);
  check('a malformed entry is a problem', fragmentChanges('A\tchangelog.d/bad.md\n', read).problems.length === 1);
  check('a deleted entry (the fold) is neither', (() => { const d = fragmentChanges('D\tchangelog.d/a.md\n', read); return d.added === 0 && d.problems.length === 0; })());
  check('a renamed entry counts under its new name', fragmentChanges('R100\tchangelog.d/old.md\tchangelog.d/a.md\n', read).added === 1);
  check('the guide is neither', (() => { const g = fragmentChanges('M\tchangelog.d/README.md\n', read); return g.added === 0 && g.problems.length === 0; })());
  check('a file of the wrong name is a problem', fragmentChanges('A\tchangelog.d/x.txt\n', read).problems.length === 1);
}

header('end-to-end: an entry in changelog.d satisfies the gate');
await scenario('src change + new changelog.d entry, CHANGELOG untouched', async (d) => {
  await writeFile(join(d, 'src', 'a.ts'), 'export const a = 2;\n');
  await mkdir(join(d, 'changelog.d'), { recursive: true });
  await writeFile(join(d, 'changelog.d', 'change-a.md'), '- **Changed a.** Now 2.\n');
}, 0);
await scenario('src change + malformed changelog.d entry', async (d) => {
  await writeFile(join(d, 'src', 'a.ts'), 'export const a = 2;\n');
  await mkdir(join(d, 'changelog.d'), { recursive: true });
  await writeFile(join(d, 'changelog.d', 'change-a.md'), 'Changed a.\n');
}, 1);
await scenario('docs-only change + malformed entry is still refused', async (d) => {
  await mkdir(join(d, 'changelog.d'), { recursive: true });
  await writeFile(join(d, 'changelog.d', 'docs.md'), '## not an entry\n');
}, 1);
await scenario('malformed entry with the no-changelog label is still refused', async (d) => {
  await writeFile(join(d, 'src', 'a.ts'), 'export const a = 2;\n');
  await mkdir(join(d, 'changelog.d'), { recursive: true });
  await writeFile(join(d, 'changelog.d', 'change-a.md'), '- **x.** y.\n\n- **z.** w.\n');
}, 1, 'no-changelog');
await scenario('src change + only the guide added', async (d) => {
  await writeFile(join(d, 'src', 'a.ts'), 'export const a = 2;\n');
  await mkdir(join(d, 'changelog.d'), { recursive: true });
  await writeFile(join(d, 'changelog.d', 'README.md'), '# changelog.d\n');
}, 1);

header('releaseNoteProblems: a bump folds every waiting entry');
{
  const cut = BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n## [6.0.23] - 2026-09-06\n\n- **Mine.** New.\n');
  check('no entries waiting → no problems', releaseNoteProblems(cut, '6.0.23', []).length === 0);
  const p = releaseNoteProblems(cut, '6.0.23', ['theirs.md']);
  check('an entry left in changelog.d is named', p.length === 1 && p[0].includes('theirs.md') && p[0].includes('fold-unreleased'));
}
{
  // A bump PR that leaves an entry in changelog.d fails; one that folds it passes.
  const pending = BASE_LOG;
  const promoted = BASE_LOG.replace('## [Unreleased]\n', '## [Unreleased]\n\n## [6.0.23] - 2026-09-06\n\n- **Theirs.** Merged.\n');
  for (const [label, keep, expect] of [['bump that leaves an entry in changelog.d', true, 1], ['bump that folds and deletes the entry', false, 0]]) {
    const { dir } = await repo();
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '6.0.22' }) + '\n');
    await mkdir(join(dir, 'changelog.d'));
    await writeFile(join(dir, 'changelog.d', 'theirs.md'), '- **Theirs.** Merged.\n');
    await writeFile(join(dir, 'CHANGELOG.md'), pending);
    git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'base with an entry']);
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '6.0.23' }) + '\n');
    await writeFile(join(dir, 'CHANGELOG.md'), promoted);
    if (!keep) git(dir, ['rm', '-q', 'changelog.d/theirs.md']);
    git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', 'bump']);
    const base = git(dir, ['rev-parse', 'HEAD~1']);
    const head = git(dir, ['rev-parse', 'HEAD']);
    const prev = process.cwd(); process.chdir(dir);
    const origLog = console.log, origErr = console.error; console.log = () => {}; console.error = () => {};
    let code;
    try { code = main({ BASE_SHA: base, HEAD_SHA: head, PR_LABELS: '' }); }
    finally { console.log = origLog; console.error = origErr; process.chdir(prev); }
    check(`${label} → exit ${expect}`, code === expect);
    await rm(dir, { recursive: true, force: true });
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
void fileURLToPath;
