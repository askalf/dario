// scripts/release-train.mjs and the step of release-train.yml that runs it.
//
// First the script's functions and its two forms, on temporary directories. Then the workflow's
// step as it stands, against throwaway repositories: a bare origin that holds master and the
// release PRs' branches, a fresh clone of it as the job's checkout, and a stand-in for gh
// (test/fixtures/release-train-gh.mjs) that answers from a fixture, a branch's open pull requests
// as the API filters them, and logs every call. bash, git,
// jq, node and the repository's own scripts are the real ones. Without bash, jq and git the step's
// part is skipped, except in CI, where it fails. The fixtures are removed when the test ends.

import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRAIN_PREFIX, waitingBullets, nextVersion, releasePrsInFlight, cutRelease, main } from '../scripts/release-train.mjs';
import { DRIFT_PREFIXES } from '../scripts/drift-heal-plan.mjs';
import { MINOR_SUFFIX, releaseLevel } from '../scripts/changelog-fragments.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else      { console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); fail++; }
}
const throws = (fn) => { try { fn(); return ''; } catch (err) { return String(err.message); } };

const fixtures = [];
process.on('exit', () => { for (const d of fixtures) rmSync(d, { recursive: true, force: true }); });

const HEAD = '# Changelog\n\n## [Unreleased]\n\n';
const OLD = '## [1.0.0] - 2026-12-01\n\n- First.\n';
const pkgText = (version) => JSON.stringify({ name: 'fx', version, files: ['dist'] }, null, 2) + '\n';
const lockText = (version) => JSON.stringify({ name: 'fx', version, lockfileVersion: 3, packages: { '': { name: 'fx', version } } }, null, 2) + '\n';

// A release tree: the three version files and changelog.d with its guide and the given entries.
function tree(dir, { changelog = HEAD + OLD, entries = {} } = {}) {
  mkdirSync(join(dir, 'changelog.d'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), pkgText('1.0.0'));
  writeFileSync(join(dir, 'package-lock.json'), lockText('1.0.0'));
  writeFileSync(join(dir, 'CHANGELOG.md'), changelog);
  writeFileSync(join(dir, 'changelog.d', 'README.md'), '# changelog.d\n');
  for (const [name, text] of Object.entries(entries)) writeFileSync(join(dir, 'changelog.d', name), text);
  return dir;
}
function temp(opts) {
  const dir = mkdtempSync(join(tmpdir(), 'dario-release-train-'));
  fixtures.push(dir);
  return tree(dir, opts);
}
const snapshot = (dir) => ['package.json', 'package-lock.json', 'CHANGELOG.md'].map((f) => readFileSync(join(dir, f), 'utf8')).join('\u0000')
  + '\u0000' + readdirSync(join(dir, 'changelog.d')).sort().join(',');

console.log('\n=== waitingBullets ===');
{
  check('no `## [Unreleased]` heading, nothing waits', waitingBullets('# Changelog\n\n' + OLD) === 0);
  check('an empty `## [Unreleased]`, nothing waits', waitingBullets(HEAD + OLD) === 0);
  check('a released section\'s bullets are not counted', waitingBullets(HEAD + '## [1.0.1] - 2026-12-02\n\n- A.\n\n' + OLD) === 0);
  check('each bullet is counted once, its further lines not at all',
    waitingBullets(HEAD + '- **A.** One\n  more of A.\n- **B.**\n\n' + OLD) === 2);
  check('a heading with nothing under it is no note', waitingBullets(HEAD + '### Fixed\n\n' + OLD) === 0);
  check('a bullet under a `###` heading is counted', waitingBullets(HEAD + '### Fixed\n\n- **A.**\n\n' + OLD) === 1);
  check('a CRLF changelog reads the same', waitingBullets((HEAD + '- **A.**\n\n' + OLD).replace(/\n/g, '\r\n')) === 1);
}

console.log('\n=== nextVersion ===');
{
  check('patch moves the last number', nextVersion('6.29.5', 'patch') === '6.29.6');
  check('patch counts by number, not by digit', nextVersion('6.29.9', 'patch') === '6.29.10');
  check('minor moves the middle number and zeroes the last', nextVersion('6.29.5', 'minor') === '6.30.0');
  check('a version that is not x.y.z is refused', /not an x\.y\.z version/.test(throws(() => nextVersion('6.29', 'patch')))
    && /not an x\.y\.z version/.test(throws(() => nextVersion('6.29.5-rc.1', 'patch'))));
  check('any other level is refused', /level must be patch or minor/.test(throws(() => nextVersion('6.29.5', 'major'))));
}

console.log('\n=== releaseLevel ===');
{
  check('the marker is the end of an entry\'s name', MINOR_SUFFIX === '.minor.md');
  check('no entry, or none named for a minor, is a patch', releaseLevel([]) === 'patch' && releaseLevel(['changelog.d/fix-a.md', 'changelog.d/b.md']) === 'patch');
  check('one entry named for a minor among others makes a minor, as a path or a name',
    releaseLevel(['changelog.d/fix-a.md', 'changelog.d/feat-b.minor.md']) === 'minor' && releaseLevel(['feat-b.minor.md']) === 'minor');
  check('only that end counts: not `minor` elsewhere in the name, nor another case',
    releaseLevel(['changelog.d/minor-fix.md', 'changelog.d/a.minor.txt.md', 'changelog.d/b-minor.md', 'changelog.d/c.MINOR.md']) === 'patch');
  // The drift bots' drafters fold the waiting entries before they bump the version; each bumps at
  // the level of the entries it folds.
  for (const f of ['auto-draft-drift-fix.mjs', 'label-sync.mjs', 'rebake-release-prep.mjs']) {
    const src = readFileSync(join(ROOT, 'scripts', f), 'utf8');
    const bumpAt = src.search(/bumpPackageJsonVersion\([^;]*, releaseLevel\(fold\.deletions\)\)/);
    const foldAt = src.indexOf('fold = planFragmentFold(');
    check(`${f} bumps at the level of the entries it folds, once it has planned the fold`,
      bumpAt !== -1 && foldAt !== -1 && foldAt < bumpAt && !src.includes('bumpPackageJsonPatch'));
  }
}

console.log('\n=== releasePrsInFlight ===');
{
  const pr = (number, ref, repo = 'askalf/dario') => ({ number, head: { ref, repo } });
  const got = releasePrsInFlight([
    pr(1, 'feat/x'),
    pr(2, `${TRAIN_PREFIX}v1.0.1-7-1`),
    pr(3, 'bot/cc-drift-v2.1.400'),
    pr(4, 'bot/template-label-v2.1.400'),
    pr(5, 'bot/template-rebake-v2.1.400'),
    pr(6, `${TRAIN_PREFIX}v9.9.9-1-1`, 'someone/dario'),
    pr(7, 'bot/cc-drift-v9', 'someone/dario'),
    pr(8, `${TRAIN_PREFIX}v9.9.9-2-1`, null),
    pr(9, `${TRAIN_PREFIX}v9.9.9-3-1`, 'askalf/other'),
    { number: 10, head: { ref: `${TRAIN_PREFIX}v9.9.9-4-1` } },
    pr(11, 'bot/other-thing'),
  ], 'askalf/dario');
  check('a train PR and the three kinds of drift PR are found, each with its kind',
    JSON.stringify(got.map((p) => `${p.number} ${p.kind}`)) === JSON.stringify(['2 train', '3 drift', '4 drift', '5 drift']), JSON.stringify(got));
  check('a fork\'s branch named like a release branch is left out, as is one in another repository of ours, and one whose repository is gone or not given',
    !got.some((p) => [6, 7, 8, 9, 10].includes(p.number)));
  check('the drift kinds are the ones drift-pr-heal.yml heals', DRIFT_PREFIXES.length === 3 && DRIFT_PREFIXES.every((p) => p.startsWith('bot/')));
  check('a pull request listed twice is found once',
    JSON.stringify(releasePrsInFlight([pr(2, `${TRAIN_PREFIX}v1-1-1`), pr(3, 'bot/cc-drift-v2'), pr(2, `${TRAIN_PREFIX}v1-1-1`)], 'askalf/dario').map((x) => x.number)) === '[2,3]');
  check('a pull request without a number is refused', /without a number/.test(throws(() => releasePrsInFlight([{ head: { ref: 'x', repo: 'askalf/dario' } }], 'askalf/dario'))));
}

console.log('\n=== cutRelease ===');
{
  const dir = temp({ entries: { 'b-second.md': '- **B.** Second.\n', 'a-first.md': '- **A.** First\n  more of A.\n' } });
  const r = cutRelease(dir, { date: '2026-12-13' });
  const log = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8');
  check('it reports the two versions and the bullets shipped', JSON.stringify(r) === JSON.stringify({ release: true, version: '1.0.1', before: '1.0.0', notes: 2 }), JSON.stringify(r));
  check('package.json holds the new version, and nothing else changed there', readFileSync(join(dir, 'package.json'), 'utf8') === pkgText('1.0.1'));
  check('package-lock.json holds it in both places', readFileSync(join(dir, 'package-lock.json'), 'utf8') === lockText('1.0.1'));
  check('the entries are the new release\'s notes, in file name order, under an empty `## [Unreleased]`',
    log === '# Changelog\n\n## [Unreleased]\n\n## [1.0.1] - 2026-12-13\n\n- **A.** First\n  more of A.\n- **B.** Second.\n\n' + OLD, JSON.stringify(log));
  check('the entry files are deleted and the guide is kept', readdirSync(join(dir, 'changelog.d')).join(',') === 'README.md');
}
{
  const dir = temp({ changelog: HEAD + '- **Older.** Under the heading.\n\n' + OLD, entries: { 'a.md': '- **A.**\n' } });
  const r = cutRelease(dir, { level: 'minor', date: '2026-12-13' });
  const log = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8');
  check('minor cuts x.(y+1).0', r.version === '1.1.0' && readFileSync(join(dir, 'package.json'), 'utf8') === pkgText('1.1.0'));
  check('a bullet already under `## [Unreleased]` ships with the entries', r.notes === 2
    && log === '# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - 2026-12-13\n\n- **A.**\n- **Older.** Under the heading.\n\n' + OLD, JSON.stringify(log));
}
{
  const dir = temp({ entries: { 'a-fix.md': '- **A.**\n', 'b-feature.minor.md': '- **B.** A feature.\n' } });
  const r = cutRelease(dir, { date: '2026-12-13' });
  const log = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8');
  check('an entry named *.minor.md makes the cut x.(y+1).0 at the default level',
    r.version === '1.1.0' && readFileSync(join(dir, 'package.json'), 'utf8') === pkgText('1.1.0') && readFileSync(join(dir, 'package-lock.json'), 'utf8') === lockText('1.1.0'), JSON.stringify(r));
  check('and is folded like any other entry, its file deleted',
    log === '# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - 2026-12-13\n\n- **A.**\n- **B.** A feature.\n\n' + OLD && readdirSync(join(dir, 'changelog.d')).join(',') === 'README.md', JSON.stringify(log));
  const asked = temp({ entries: { 'b-feature.minor.md': '- **B.**\n' } });
  check('asked for a patch, it is still a minor', cutRelease(asked, { level: 'patch', date: '2026-12-13' }).version === '1.1.0');
  const odd = temp({ entries: { 'b-feature.minor.md': '- **B.**\n' } });
  const untouched = snapshot(odd);
  check('a level it does not know is still refused when a marker waits, and no file is written',
    /level must be patch or minor/.test(throws(() => cutRelease(odd, { level: 'major', date: '2026-12-13' }))) && snapshot(odd) === untouched);
}
{
  const dir = temp();
  const before = snapshot(dir);
  const r = cutRelease(dir, { date: '2026-12-13' });
  check('with no bullet waiting there is no release and no file is written', r.release === false && Object.keys(r).length === 1 && snapshot(dir) === before);
}
{
  const dir = temp({ entries: { 'good.md': '- **Good.**\n', 'bad.md': '## [9.9.9]\n' } });
  const before = snapshot(dir);
  const message = throws(() => cutRelease(dir, { date: '2026-12-13' }));
  check('an entry the fold cannot print stops the cut, and no file is written or deleted', /bad\.md/.test(message) && snapshot(dir) === before, message);
}

console.log('\n=== the two forms ===');
{
  const dir = temp({ entries: { 'a.md': '- **A.**\n' } });
  const out = main(['release', '--level', 'minor', '--date', '2026-12-13'], dir);
  check('release prints one JSON line with the cut', out === '{"release":true,"version":"1.1.0","before":"1.0.0","notes":1}\n', out);
  check('release with nothing left prints that there is none', main(['release', '--date', '2026-12-13'], dir) === '{"release":false}\n');
  check('release without --date dates the release today (UTC)',
    (() => { const d = temp({ entries: { 'a.md': '- **A.**\n' } }); main(['release'], d); return readFileSync(join(d, 'CHANGELOG.md'), 'utf8').includes(`## [1.0.1] - ${new Date().toISOString().slice(0, 10)}\n`); })());
  const untouched = temp({ entries: { 'a.md': '- **A.**\n' } });
  const before = snapshot(untouched);
  check('a level or date it does not know is refused before anything is written',
    /--level must be patch or minor/.test(throws(() => main(['release', '--level', 'major'], untouched)))
    && /--date must be YYYY-MM-DD/.test(throws(() => main(['release', '--date', 'today'], untouched)))
    && snapshot(untouched) === before);
  check('a flag with no value is refused, not read as the flag left out',
    /--level needs a value/.test(throws(() => main(['release', '--level'], untouched)))
    && /--date needs a value/.test(throws(() => main(['release', '--level', 'minor', '--date'], untouched)))
    && /release takes --level and --date, not: 2026-12-13/.test(throws(() => main(['release', '--level', '--date', '2026-12-13'], untouched)))
    && snapshot(untouched) === before);
  check('a flag given twice, and an argument it does not know, are refused',
    /--level is given twice/.test(throws(() => main(['release', '--level', 'patch', '--level', 'minor'], untouched)))
    && /release takes --level and --date, not: --force/.test(throws(() => main(['release', '--force', 'yes'], untouched)))
    && /release takes --level and --date, not: minor/.test(throws(() => main(['release', 'minor'], untouched)))
    && snapshot(untouched) === before);
  const pulls = [
    { number: 12, head: { ref: `${TRAIN_PREFIX}v1.0.1-7-1`, repo: 'askalf/dario' } },
    { number: 13, head: { ref: 'bot/cc-drift-v2.1.400', repo: 'askalf/dario' } },
    { number: 14, head: { ref: 'bot/cc-drift-v2.1.400', repo: 'someone/dario' } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n';
  check('in-flight prints one line per release PR: number, kind, head branch',
    main(['in-flight', 'askalf/dario'], dir, () => pulls) === `12 train ${TRAIN_PREFIX}v1.0.1-7-1\n13 drift bot/cc-drift-v2.1.400\n`);
  check('in-flight with no open pull request, or no release PR, prints nothing',
    main(['in-flight', 'askalf/dario'], dir, () => '') === '' && main(['in-flight', 'askalf/dario'], dir, () => '{"number":1,"head":{"ref":"feat/x","repo":"askalf/dario"}}\n') === '');
  check('in-flight refuses a line that is not JSON',
    throws(() => main(['in-flight', 'askalf/dario'], dir, () => '{"number":1,\n')) !== '');
  check('in-flight refuses a repository that is not owner/name, a missing one, and a further argument',
    [['in-flight'], ['in-flight', 'askalf'], ['in-flight', 'askalf/dario/x'], ['in-flight', 'askalf/dario', 'more']]
      .every((argv) => /needs the repository as owner\/name/.test(throws(() => main(argv, dir, () => pulls)))));
  check('any other form is refused with the usage', /^usage: /.test(throws(() => main(['superseded'], dir))) && /^usage: /.test(throws(() => main([], dir))));
  const cli = spawnSync(process.execPath, [join(ROOT, 'scripts', 'release-train.mjs'), 'in-flight', 'askalf/dario'], { input: pulls, encoding: 'utf8' });
  check('the command line reads the list from stdin', cli.status === 0 && cli.stdout === `12 train ${TRAIN_PREFIX}v1.0.1-7-1\n13 drift bot/cc-drift-v2.1.400\n`, cli.stderr);
  const bad = spawnSync(process.execPath, [join(ROOT, 'scripts', 'release-train.mjs'), 'nope'], { encoding: 'utf8' });
  check('and exits 1 with the reason on a form it does not know', bad.status === 1 && bad.stdout === '' && /^release-train: usage: /.test(bad.stderr), bad.stderr);
}

console.log('\n=== the workflow ===');
const WORKFLOW = readFileSync(join(ROOT, '.github', 'workflows', 'release-train.yml'), 'utf8');
{
  check('the job runs only in this repository and only from master, so it never cuts another branch\'s files with the PAT',
    WORKFLOW.includes("    if: github.repository == 'askalf/dario' && github.ref == 'refs/heads/master'\n"));
  check('it runs once a day, and by hand with a level that is patch or minor',
    WORKFLOW.includes("    - cron: '33 14 * * *'\n") && /workflow_dispatch:\n    inputs:\n      level:\n[\s\S]*?options:\n          - patch\n          - minor\n        default: patch\n/.test(WORKFLOW));
  check('the schedule, which has no input, cuts a patch', WORKFLOW.includes("          LEVEL: ${{ inputs.level || 'patch' }}\n"));
  check('its branches carry the prefix the script calls a train PR', WORKFLOW.includes(`          branch="${TRAIN_PREFIX}v$version-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"\n`));
  check('it checks out the tip of master, so a run started again later does not cut the commit it was first started at',
    /checkout-with-retry@[0-9a-f]{40} [^\n]*\n        with:\n(?:          #[^\n]*\n)*          ref: master\n/.test(WORKFLOW));
  check('it asks for the branches of exactly the kinds the script calls release PRs',
    WORKFLOW.includes(`          git ls-remote --heads origin \\\n            ${[TRAIN_PREFIX, ...DRIFT_PREFIXES].map((x) => `'refs/heads/${x}*'`).join(' ').replace("' 'refs/heads/bot/template-label", "' \\\n            'refs/heads/bot/template-label")} > "$tmp/heads.txt"\n`));
  check('one run at a time', /concurrency:\n  group: release-train\n  cancel-in-progress: false\n/.test(WORKFLOW));
}

// The step's script, cut from the workflow as the runner gets it.
function stepScript() {
  const lines = WORKFLOW.split('\n');
  const at = lines.indexOf('      - name: Cut the release, or say why not');
  const run = at === -1 ? -1 : lines.indexOf('        run: |', at);
  if (run === -1) throw new Error('the step is not where this test reads it');
  const out = [];
  for (let i = run + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === '') { out.push(''); continue; }
    if (!l.startsWith('          ')) break;
    out.push(l.slice(10));
  }
  return out.join('\n');
}
const SCRIPT = stepScript();

const usable = process.platform !== 'win32' && spawnSync('bash', ['--noprofile', '--norc', '-c', 'jq -n 1 >/dev/null && git --version >/dev/null']).status === 0;
if (!usable) {
  if (process.env.CI) {
    console.log('  FAIL the step needs bash, jq and git, and this runner lacks one');
    fail++;
  } else {
    console.log('  SKIP the step against throwaway repositories: needs bash, jq and git (CI runs it)');
  }
  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail === 0 ? 0 : 1);
}

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=master', '-c', 'core.autocrlf=false', ...a],
  { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const SCRIPTS = ['release-train.mjs', 'changelog-fragments.mjs', '_drift-patch-helpers.mjs', '_cc-release.mjs', 'drift-heal-plan.mjs'];
const TODAY = new Date().toISOString().slice(0, 10);

// master with the release tree and the scripts, pushed to a bare origin.
function fixture(entries = { 'a.md': '- **A.**\n' }) {
  const top = mkdtempSync(join(tmpdir(), 'dario-release-train-e2e-'));
  fixtures.push(top);
  const origin = join(top, 'origin.git');
  const work = join(top, 'work');
  mkdirSync(work);
  git(top, 'init', '-q', '--bare', origin);
  git(work, 'init', '-q');
  git(work, 'remote', 'add', 'origin', origin);
  mkdirSync(join(work, 'scripts'));
  for (const f of SCRIPTS) copyFileSync(join(ROOT, 'scripts', f), join(work, 'scripts', f));
  tree(work, { entries });
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'base');
  git(work, 'push', '-q', 'origin', 'master');
  return { top, origin, work };
}
// A commit on master: `change` edits the work tree.
function onMaster(fx, message, change) {
  git(fx.work, 'checkout', '-q', 'master');
  change(fx.work);
  git(fx.work, 'add', '-A');
  git(fx.work, 'commit', '-q', '-m', message);
  git(fx.work, 'push', '-q', 'origin', 'master');
}
// A release PR's branch, cut from master as it stands with the script itself.
function trainBranch(fx, name, opts = {}) {
  git(fx.work, 'checkout', '-q', '-b', name, 'master');
  cutRelease(fx.work, { date: TODAY, ...opts });
  git(fx.work, 'add', '-A');
  git(fx.work, 'commit', '-q', '-m', 'release');
  git(fx.work, 'push', '-q', 'origin', name);
  git(fx.work, 'checkout', '-q', 'master');
}
// An open pull request as the REST API lists one: `repo` is the head's repository, null when it is gone.
// A branch on origin at master's tip: a drift bot's.
function plainBranch(fx, name) {
  git(fx.work, 'push', '-q', 'origin', `master:refs/heads/${name}`);
}
const openPr = (number, ref, repo = 'askalf/fx') => ({
  number, state: 'open', title: `PR ${number}`, head: { ref, repo: repo === null ? null : { full_name: repo } }, base: { ref: 'master', repo: { full_name: 'askalf/fx' } },
});

const REAL_GIT = execFileSync('bash', ['--noprofile', '--norc', '-c', 'command -v git'], { encoding: 'utf8' }).trim();
let runs = 0;
function train(fx, spec, env = {}) {
  runs++;
  const job = join(fx.top, `job-${runs}`);
  git(fx.top, 'clone', '-q', fx.origin, job);
  const stub = join(fx.top, 'stub');
  mkdirSync(stub, { recursive: true });
  copyFileSync(join(ROOT, 'test', 'fixtures', 'release-train-gh.mjs'), join(stub, 'release-train-gh.mjs'));
  writeFileSync(join(stub, 'gh'), `#!/bin/sh\nexec node "${join(stub, 'release-train-gh.mjs')}" "$@"\n`);
  chmodSync(join(stub, 'gh'), 0o755);
  // With spec.diffFails (a head branch), a git whose `diff --quiet` with that branch ends 128, as when
  // a tree cannot be read; every other git call is the real one.
  rmSync(join(stub, 'git'), { force: true });
  if (spec.diffFails) {
    writeFileSync(join(stub, 'git'), `#!/bin/sh\nif [ "$1" = diff ] && [ "$2" = --quiet ] && [ "$3" = "refs/remotes/origin/${spec.diffFails}" ]; then echo "fatal: unable to read tree" >&2; exit 128; fi\nexec "${REAL_GIT}" "$@"\n`);
    chmodSync(join(stub, 'git'), 0o755);
  }
  const fixturePath = join(fx.top, `fixture-${runs}.json`);
  writeFileSync(fixturePath, JSON.stringify(spec));
  const runnerTemp = join(fx.top, `runner-temp-${runs}`);
  mkdirSync(runnerTemp, { recursive: true });
  const ghlog = join(fx.top, `gh-${runs}.log`);
  writeFileSync(ghlog, '');
  const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', SCRIPT], {
    cwd: job,
    encoding: 'utf8',
    env: {
      ...process.env, PATH: `${stub}:${process.env.PATH}`, REPO: 'askalf/fx', GH_TOKEN: 'pat-token', LEVEL: 'patch',
      RUNNER_TEMP: runnerTemp, GITHUB_RUN_ID: '700', GITHUB_RUN_ATTEMPT: '1', TRAIN_FIXTURE: fixturePath, TRAIN_GHLOG: ghlog, ...env,
    },
  });
  const calls = readFileSync(ghlog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, calls, job };
}
const branches = (fx) => git(fx.top, '--git-dir', fx.origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean).sort();
const show = (fx, ref, path) => git(fx.top, '--git-dir', fx.origin, 'show', `${ref}:${path}`);
const files = (fx, ref) => git(fx.top, '--git-dir', fx.origin, 'ls-tree', '-r', '--name-only', ref).split('\n').filter(Boolean);
const called = (r, ...verb) => r.calls.filter((c) => verb.every((v, i) => c.args[i] === v));
const after = (call, name) => call.args[call.args.indexOf(name) + 1];

console.log('\n=== notes are waiting and no release PR is open: the release PR is opened ===');
{
  const fx = fixture({ 'a.md': '- **A.**\n', 'b.md': '- **B.**\n' });
  const r = train(fx, {});
  const name = `${TRAIN_PREFIX}v1.0.1-700-1`;
  check('the run ends well and says what it cut', r.status === 0 && r.out.includes('Waiting: 2 bullets. The cut is v1.0.0 to v1.0.1.') && r.out.includes('Opened https://github.com/askalf/fx/pull/99'), r.out);
  check('one new branch is pushed, named for the version and the run', JSON.stringify(branches(fx)) === JSON.stringify([name, 'master']), branches(fx).join(','));
  check('the branch is one commit on master, titled as a release', git(fx.top, '--git-dir', fx.origin, 'log', '--format=%s', `master..${name}`) === 'release: v1.0.1');
  check('it holds the bumped version in package.json and package-lock.json', show(fx, name, 'package.json') === pkgText('1.0.1').trim() && show(fx, name, 'package-lock.json') === lockText('1.0.1').trim());
  check('and the notes under today\'s release heading', show(fx, name, 'CHANGELOG.md').includes(`## [Unreleased]\n\n## [1.0.1] - ${TODAY}\n\n- **A.**\n- **B.**\n\n## [1.0.0]`));
  check('the entry files are gone from it, and nothing else is added or removed',
    JSON.stringify(files(fx, name)) === JSON.stringify(files(fx, 'master').filter((f) => f !== 'changelog.d/a.md' && f !== 'changelog.d/b.md')));
  const create = called(r, 'pr', 'create');
  check('one PR is opened, from that branch onto master, titled as a release',
    create.length === 1 && after(create[0], '--head') === name && after(create[0], '--base') === 'master' && after(create[0], '--title') === 'release: v1.0.1' && after(create[0], '--repo') === 'askalf/fx');
  check('its description names the versions and the bullet count, and none of the notes\' text',
    create.length === 1 && create[0].body.includes('- Version: `1.0.0` to `1.0.1`') && create[0].body.includes('- Bullets shipped: 2 ') && !create[0].body.includes('**A.**'), create[0]?.body);
  check('every gh call carries the PAT, and no PR is closed', r.calls.length === 2 && r.calls.every((c) => c.token === 'pat-token' && !c.unexpected) && called(r, 'pr', 'close').length === 0
    && called(r, 'issue', 'list').length === 1 && called(r, 'pr', 'create').length === 1, JSON.stringify(r.calls.map((c) => c.args.slice(0, 2))));
  check('the author of the commit is the repository owner\'s identity',
    git(fx.top, '--git-dir', fx.origin, 'log', '-1', '--format=%an <%ae>', name) === 'askalf <263217947+askalf@users.noreply.github.com>');
}

console.log('\n=== by hand with level minor ===');
{
  const fx = fixture();
  const r = train(fx, {}, { LEVEL: 'minor' });
  check('the cut is x.(y+1).0', r.status === 0 && branches(fx).includes(`${TRAIN_PREFIX}v1.1.0-700-1`) && after(called(r, 'pr', 'create')[0], '--title') === 'release: v1.1.0', r.out);
}

console.log('\n=== a waiting entry named for a minor ===');
{
  const fx = fixture({ 'a.md': '- **A.**\n', 'feat-b.minor.md': '- **B.**\n' });
  const r = train(fx, {});
  check('the scheduled run, which asks for a patch, cuts x.(y+1).0',
    r.status === 0 && r.out.includes('The cut is v1.0.0 to v1.1.0.') && branches(fx).includes(`${TRAIN_PREFIX}v1.1.0-700-1`) && after(called(r, 'pr', 'create')[0], '--title') === 'release: v1.1.0', r.out);
}

console.log('\n=== a hold ===');
{
  const fx = fixture();
  const r = train(fx, { holds: [{ number: 55 }] });
  check('an open issue labelled release-hold stops the run before anything else, and it names the issue',
    r.status === 0 && r.out.includes('Held by issue #55 (label release-hold). Nothing cut.') && r.calls.length === 1 && called(r, 'issue', 'list').length === 1, r.out);
  check('nothing is pushed', JSON.stringify(branches(fx)) === JSON.stringify(['master']));
}

console.log('\n=== an open drift release PR ===');
{
  const fx = fixture();
  plainBranch(fx, 'bot/cc-drift-v2.1.400');
  plainBranch(fx, 'bot/template-rebake-v2.1.400');
  plainBranch(fx, 'bot/template-label-v2.1.399');
  const r = train(fx, { pulls: [openPr(7, 'feat/x'), openPr(8, 'bot/cc-drift-v2.1.400'), openPr(9, 'bot/template-rebake-v2.1.400')] });
  check('it stops the run, which names the PRs', r.status === 0 && r.out.includes('A drift release PR is open (#8 #9): its release carries the waiting notes. Nothing cut.'), r.out);
  check('nothing is pushed, opened or closed', branches(fx).length === 4 && called(r, 'pr').length === 0);
  const asked = called(r, 'api').map((c) => c.args[7]).sort();
  check('each release branch on origin is asked for its open PRs, in this owner\'s name, and no other list is read',
    JSON.stringify(asked) === JSON.stringify(['head=askalf:bot/cc-drift-v2.1.400', 'head=askalf:bot/template-label-v2.1.399', 'head=askalf:bot/template-rebake-v2.1.400']), JSON.stringify(asked));
}
{
  const fx = fixture();
  plainBranch(fx, 'bot/cc-drift-v2.1.400');
  const r = train(fx, { pulls: [] });
  check('a drift bot\'s branch with no open PR (merged, or closed) stops nothing', r.status === 0 && called(r, 'pr', 'create').length === 1, r.out);
}
{
  // The branches exist here too, but the open PRs with those names are from forks, from a fork
  // that is gone, and from another repository of this owner.
  const fx = fixture();
  plainBranch(fx, 'bot/cc-drift-v2.1.400');
  trainBranch(fx, `${TRAIN_PREFIX}v1.0.1-600-1`);
  const r = train(fx, { ignoreHeadFilter: true, pulls: [
    openPr(8, 'bot/cc-drift-v2.1.400', 'someone/fx'), openPr(9, `${TRAIN_PREFIX}v1.0.1-600-1`, 'someone/fx'),
    openPr(10, `${TRAIN_PREFIX}v1.0.1-600-1`, null), openPr(11, 'bot/cc-drift-v2.1.400', 'askalf/other'), openPr(12, `${TRAIN_PREFIX}v1.0.1-600-1`, 'askalf/other'),
  ] });
  check('a PR whose head is not in this repository neither stops the run nor is closed, even when the API hands it over',
    r.status === 0 && called(r, 'pr', 'create').length === 1 && called(r, 'pr', 'close').length === 0 && branches(fx).includes(`${TRAIN_PREFIX}v1.0.1-700-1`), r.out);
}
{
  const fx = fixture();
  const r = train(fx, { pulls: [openPr(8, 'bot/cc-drift-v2.1.400'), openPr(9, `${TRAIN_PREFIX}v1.0.1-1-1`)] });
  check('with no release branch on origin no PR list is read at all', r.status === 0 && called(r, 'api').length === 0 && called(r, 'pr', 'create').length === 1 && called(r, 'pr', 'close').length === 0, r.out);
}

console.log('\n=== a release PR an earlier run opened ===');
{
  const fx = fixture();
  trainBranch(fx, `${TRAIN_PREFIX}v1.0.1-600-1`);
  const r = train(fx, { pulls: [openPr(20, `${TRAIN_PREFIX}v1.0.1-600-1`)] });
  check('one whose files are exactly this cut is kept, and the run opens nothing',
    r.status === 0 && r.out.includes('#20 already holds this cut (v1.0.1). Nothing opened.') && called(r, 'pr', 'close').length === 0 && called(r, 'pr', 'create').length === 0, r.out);
  check('no branch is pushed', JSON.stringify(branches(fx)) === JSON.stringify([`${TRAIN_PREFIX}v1.0.1-600-1`, 'master']));
}
{
  const fx = fixture();
  trainBranch(fx, `${TRAIN_PREFIX}v1.0.1-600-1`);
  onMaster(fx, 'a second change', (w) => { writeFileSync(join(w, 'changelog.d', 'b.md'), '- **B.**\n'); writeFileSync(join(w, 'src.txt'), 'two\n'); });
  const r = train(fx, { pulls: [openPr(20, `${TRAIN_PREFIX}v1.0.1-600-1`)] });
  const name = `${TRAIN_PREFIX}v1.0.1-700-1`;
  const close = called(r, 'pr', 'close');
  check('one cut from an older master is closed, with a comment that says why', r.status === 0 && close.length === 1 && close[0].args[2] === '20' && after(close[0], '--repo') === 'askalf/fx'
    && /no longer the release a cut from master gives today/.test(after(close[0], '--comment')) && r.out.includes('Closed #20: its files are not this cut.'), r.out);
  check('and the release is cut again from master, with the note that merged since', called(r, 'pr', 'create').length === 1
    && show(fx, name, 'CHANGELOG.md').includes(`## [1.0.1] - ${TODAY}\n\n- **A.**\n- **B.**\n\n## [1.0.0]`) && files(fx, name).includes('src.txt'), r.out);
  check('the closed PR\'s branch is left as it was', branches(fx).includes(`${TRAIN_PREFIX}v1.0.1-600-1`));
}
{
  const fx = fixture();
  trainBranch(fx, `${TRAIN_PREFIX}v1.0.1-600-1`, { date: '2026-12-01' });
  const r = train(fx, { pulls: [openPr(20, `${TRAIN_PREFIX}v1.0.1-600-1`)] });
  check('one cut on an earlier day is closed and cut again with today\'s date',
    r.status === 0 && called(r, 'pr', 'close').length === 1 && called(r, 'pr', 'create').length === 1 && show(fx, `${TRAIN_PREFIX}v1.0.1-700-1`, 'CHANGELOG.md').includes(`## [1.0.1] - ${TODAY}\n`), r.out);
}
{
  const fx = fixture();
  trainBranch(fx, `${TRAIN_PREFIX}v1.0.1-600-1`);
  const r = train(fx, { pulls: [openPr(20, `${TRAIN_PREFIX}v1.0.1-600-1`)] }, { LEVEL: 'minor' });
  check('a run by hand for a minor closes the patch PR and opens the minor one',
    r.status === 0 && called(r, 'pr', 'close').length === 1 && after(called(r, 'pr', 'create')[0], '--title') === 'release: v1.1.0', r.out);
}
{
  const fx = fixture();
  trainBranch(fx, `${TRAIN_PREFIX}v1.0.1-600-1`);
  // A release landed on master since: it folded the waiting note under its own version.
  onMaster(fx, 'release 1.0.1 by a drift bot', (w) => { cutRelease(w, { date: TODAY }); });
  const r = train(fx, { pulls: [openPr(20, `${TRAIN_PREFIX}v1.0.1-600-1`)] });
  check('when a release landed since and nothing waits, the PR is closed and none is opened',
    r.status === 0 && r.out.includes('No bullet is waiting.') && called(r, 'pr', 'close').length === 1 && called(r, 'pr', 'create').length === 0 && r.out.trimEnd().endsWith('Nothing cut.'), r.out);
  check('no branch is pushed', JSON.stringify(branches(fx)) === JSON.stringify([`${TRAIN_PREFIX}v1.0.1-600-1`, 'master']));
}
{
  const fx = fixture();
  trainBranch(fx, `${TRAIN_PREFIX}v1.0.1-600-1`);
  trainBranch(fx, `${TRAIN_PREFIX}v1.0.1-601-1`);
  const r = train(fx, { pulls: [openPr(20, `${TRAIN_PREFIX}v1.0.1-600-1`), openPr(21, `${TRAIN_PREFIX}v1.0.1-601-1`)] });
  const close = called(r, 'pr', 'close');
  check('of two that both hold this cut, one is kept and the other closed',
    r.status === 0 && close.length === 1 && close[0].args[2] === '21' && r.out.includes('#20 already holds this cut') && called(r, 'pr', 'create').length === 0, r.out);
}
{
  // The API hands the kept PR over once for each branch asked: it is still one PR.
  const fx = fixture();
  trainBranch(fx, `${TRAIN_PREFIX}v1.0.1-600-1`);
  plainBranch(fx, `${TRAIN_PREFIX}v0.9.9-1-1`);
  const r = train(fx, { ignoreHeadFilter: true, pulls: [openPr(20, `${TRAIN_PREFIX}v1.0.1-600-1`)] });
  check('a PR listed twice is kept once and never closed',
    r.status === 0 && called(r, 'api').length === 2 && r.out.includes('#20 already holds this cut') && called(r, 'pr', 'close').length === 0 && called(r, 'pr', 'create').length === 0, r.out);
}
{
  // Two stale ones, and the second cannot be compared: the first, compared and found stale, is not
  // closed before the failure.
  const fx = fixture();
  trainBranch(fx, `${TRAIN_PREFIX}v1.0.1-600-1`, { date: '2026-12-01' });
  trainBranch(fx, `${TRAIN_PREFIX}v1.0.1-601-1`, { date: '2026-12-02' });
  const r = train(fx, { diffFails: `${TRAIN_PREFIX}v1.0.1-601-1`, pulls: [openPr(20, `${TRAIN_PREFIX}v1.0.1-600-1`), openPr(21, `${TRAIN_PREFIX}v1.0.1-601-1`)] });
  check('when a later compare cannot be made the run fails with every PR still open, an earlier stale one included, and says so',
    r.status === 1 && r.out.includes('Could not compare #21 with this cut (git diff ended 128). Nothing closed or opened.') && !r.out.includes('#20')
    && called(r, 'pr', 'close').length === 0 && called(r, 'pr', 'create').length === 0, r.out);
}

console.log('\n=== nothing waiting ===');
{
  const fx = fixture({});
  const r = train(fx, {});
  check('the run says so, and pushes, opens and closes nothing',
    r.status === 0 && r.out.includes('No bullet is waiting.') && r.out.trimEnd().endsWith('Nothing cut.') && r.calls.length === 1 && JSON.stringify(branches(fx)) === JSON.stringify(['master']), r.out);
  check('the checkout is left as it was', git(r.job, 'status', '--porcelain') === '' && git(r.job, 'rev-parse', '--abbrev-ref', 'HEAD') === 'master');
}

console.log('\n=== what stops the run with an error ===');
{
  const fx = fixture({ 'a.md': '- **A.**\n', 'bad.md': '## [9.9.9]\n' });
  const r = train(fx, {});
  check('an entry the fold cannot print fails the run, which names it', r.status !== 0 && /bad\.md/.test(r.out), r.out);
  check('nothing is pushed or opened, and the checkout\'s files are as they were',
    JSON.stringify(branches(fx)) === JSON.stringify(['master']) && called(r, 'pr', 'create').length === 0 && git(r.job, 'status', '--porcelain') === '' && existsSync(join(r.job, 'changelog.d', 'a.md')));
}
console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
