// scripts/notes-to-fold.mjs: which up-to-date release PRs drift-pr-heal.yml folds notes into. The
// rule on text first, then the command on a throwaway repository, read at commits and not from the
// checkout. The heal itself is in test/drift-heal-e2e.mjs.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { notesToFold } from '../scripts/notes-to-fold.mjs';
import { releaseNoteProblems } from '../scripts/check-changelog.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'notes-to-fold.mjs');

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else      { console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); fail++; }
}

const section = (version, note) => `## [${version}] - 2026-11-21\n\n- ${note}\n\n`;
const log = (unreleased, ...sections) => `# Changelog\n\n## [Unreleased]\n\n${unreleased}${sections.join('')}`;
const BASE = log('', section('1.0.4', 'base'));
const own = (unreleased = '') => log(unreleased, section('1.0.5', 'the bump'), section('1.0.4', 'base'));

console.log('\n=== notes a release would leave behind ===');
{
  check('none left: nothing', notesToFold('1.0.5', own(), [], BASE) === '');
  check('an entry in changelog.d is named', notesToFold('1.0.5', own(), ['theirs.md'], BASE) === 'changelog.d/theirs.md');
  check('a bullet under Unreleased is counted', notesToFold('1.0.5', own('- theirs\n\n'), [], BASE) === '1 line(s) under ## [Unreleased]');
  check('both are named', notesToFold('1.0.5', own('- theirs\n\n'), ['a.md', 'b.md'], BASE) === '1 line(s) under ## [Unreleased], changelog.d/a.md, changelog.d/b.md');
  check('a subsection heading with nothing under it is no note', notesToFold('1.0.5', own('### Fixed\n\n'), [], BASE) === '');
}

console.log('\n=== only into a release that is the PR\'s own ===');
{
  check('a PR at the version the base has already released: nothing, the top heading is the base\'s',
    notesToFold('1.0.4', log('- theirs\n\n', section('1.0.4', 'base')), ['theirs.md'], BASE) === '');
  check('a PR whose changelog has no heading for its version: nothing, the fold would write into 1.0.4',
    notesToFold('1.0.5', log('- theirs\n\n', section('1.0.4', 'base')), ['theirs.md'], BASE) === '');
  check('a PR whose heading sits below another release: nothing, the fold would write into that one',
    notesToFold('1.0.5', log('- theirs\n\n', section('1.0.6', 'other'), section('1.0.5', 'the bump')), [], BASE) === '');
  check('1.0.5 is not 1.0.50', notesToFold('1.0.5', log('- theirs\n\n', section('1.0.50', 'other')), [], BASE) === ''
    && notesToFold('1.0.5', own('- theirs\n\n'), [], log('', section('1.0.50', 'other'))) !== '');
  check('a changelog with no release heading, or no Unreleased: nothing',
    notesToFold('1.0.5', log('- theirs\n\n'), ['theirs.md'], BASE) === '' && notesToFold('1.0.5', '# Changelog\n', ['theirs.md'], BASE) === '');
}

console.log('\n=== the same notes check-changelog.mjs fails the bump on ===');
for (const [what, unreleased, waiting] of [
  ['nothing left', '', []], ['an entry', '', ['theirs.md']], ['a bullet', '- theirs\n\n', []],
  ['loose text', 'Some words.\n\n', []], ['a heading alone', '### Fixed\n\n', []], ['a heading with a bullet', '### Fixed\n\n- theirs\n\n', []],
]) {
  const failed = releaseNoteProblems(own(unreleased), '1.0.5', waiting).length > 0;
  check(`${what}: named exactly when the check fails (${failed})`, (notesToFold('1.0.5', own(unreleased), waiting, BASE) !== '') === failed);
}

console.log('\n=== the command, at commits ===');
const dir = mkdtempSync(join(tmpdir(), 'dario-notes-'));
try {
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a],
    { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (message) => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', message); return git('rev-parse', 'HEAD'); };
  const run = (...a) => { const r = spawnSync(process.execPath, [SCRIPT, ...a], { cwd: dir, encoding: 'utf8' }); return { status: r.status, out: r.stdout.trim(), err: r.stderr }; };
  const write = (version, changelog) => {
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'fx', version })}\n`);
    writeFileSync(join(dir, 'CHANGELOG.md'), changelog);
  };
  git('init', '-q', '-b', 'master');
  write('1.0.4', BASE);
  mkdirSync(join(dir, 'changelog.d'));
  writeFileSync(join(dir, 'changelog.d', 'README.md'), '# guide\n');
  const base = commit('base');
  write('1.0.5', own());
  const clean = commit('bump');
  writeFileSync(join(dir, 'changelog.d', 'theirs.md'), '- **Theirs.** Merged after the bump was drafted.\n');
  const left = commit('an entry comes with the base');
  rmSync(join(dir, 'CHANGELOG.md'));
  const noLog = commit('no changelog');
  write('1.0.5', own());
  writeFileSync(join(dir, 'package.json'), '{ "name": "fx" }\n');
  const noVersion = commit('no version');

  const a = run(base, clean);
  check('a bump with nothing left prints nothing, the guide is no entry', a.status === 0 && a.out === '', JSON.stringify(a));
  const b = run(base, left);
  check('the entry is read at the commit asked about, not from the checkout', b.status === 0 && b.out === 'changelog.d/theirs.md', JSON.stringify(b));
  const c = run(left, left);
  check('once the base has that release, nothing', c.status === 0 && c.out === '', JSON.stringify(c));
  for (const [what, args] of [['no changelog at the commit', [base, noLog]], ['no version at the commit', [base, noVersion]],
    ['a commit that is not here', [base, 'f'.repeat(40)]], ['a base that is not here', ['refs/remotes/origin/none', left]], ['no arguments', []]]) {
    const r = run(...args);
    check(`${what}: exit 1, nothing on stdout, the reason on stderr`, r.status === 1 && r.out === '' && r.err.startsWith('notes-to-fold: '), JSON.stringify(r));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
