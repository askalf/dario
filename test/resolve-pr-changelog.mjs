#!/usr/bin/env node
// Tests for scripts/resolve-pr-changelog.mjs: the pure resolver, then the CLI on a real merge that
// stopped on a CHANGELOG.md conflict.
// preflight:allow-conflict-markers: the CLI case checks a conflicted file before and after.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addedLines, resolvePrChangelog, main } from '../scripts/resolve-pr-changelog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const refusal = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

const HEAD = '# Changelog\n\nIntro.\n\n## [Unreleased]\n\n';
const base = `${HEAD}- **Older note.** Waiting for a release.\n\n## [1.0.0] - 2026-12-01\n\n- First.\n`;
// The pull request adds its note at the top of Unreleased.
const ours = `${HEAD}- **My change.** Does a thing.\n  A second line.\n\n- **Older note.** Waiting for a release.\n\n## [1.0.0] - 2026-12-01\n\n- First.\n`;
// The base branch released the older note as 1.0.1 and has a newer note of its own.
const theirs = `${HEAD}- **Bot note.** Merged since.\n\n## [1.0.1] - 2026-12-12\n\n- **Older note.** Waiting for a release.\n\n## [1.0.0] - 2026-12-01\n\n- First.\n`;

header('the release conflict');
{
  const out = resolvePrChangelog(base, ours, theirs);
  check('the pull request\'s lines go on top of the base branch\'s Unreleased, followed by its own notes',
    out === `${HEAD}- **My change.** Does a thing.\n  A second line.\n\n- **Bot note.** Merged since.\n\n## [1.0.1] - 2026-12-12\n\n- **Older note.** Waiting for a release.\n\n## [1.0.0] - 2026-12-01\n\n- First.\n`, out);
  check('every released section of the base branch is kept as it was', out.endsWith(theirs.slice(theirs.indexOf('## [1.0.1]'))));
  const empty = `${HEAD}## [1.0.1] - 2026-12-12\n\n- **Older note.** Waiting for a release.\n\n## [1.0.0] - 2026-12-01\n\n- First.\n`;
  check('an empty Unreleased on the base branch takes the lines and one blank line before the next heading',
    resolvePrChangelog(base, ours, empty) === `${HEAD}- **My change.** Does a thing.\n  A second line.\n\n## [1.0.1] - 2026-12-12\n\n- **Older note.** Waiting for a release.\n\n## [1.0.0] - 2026-12-01\n\n- First.\n`);
  const atEnd = `${HEAD}- **Older note.** Waiting for a release.\n\n- **My change.** At the bottom.\n\n## [1.0.0] - 2026-12-01\n\n- First.\n`;
  check('a note added below the older ones is carried too, at the top', resolvePrChangelog(base, atEnd, theirs).includes('## [Unreleased]\n\n- **My change.** At the bottom.\n\n- **Bot note.**'));
  const crlf = theirs.replace(/\n/g, '\r\n');
  const outCrlf = resolvePrChangelog(base, ours, crlf);
  check('the base branch\'s CRLF line endings are kept', outCrlf.includes('\r\n') && !/[^\r]\n/.test(outCrlf));
}

header('addedLines');
{
  check('the base\'s lines are taken out in order and blank ends dropped',
    JSON.stringify(addedLines(['', '- old', ''], ['', '- new', '', '- old', ''])) === JSON.stringify(['- new']));
  check('a removed line is refused', /removes or changes/.test(refusal(() => addedLines(['', '- old', ''], ['', '- new', '']))));
  check('a changed line is refused', /removes or changes/.test(refusal(() => addedLines(['- old'], ['- old, reworded']))));
}

header('refusals');
{
  check('a change outside Unreleased is refused', /outside/.test(refusal(() => resolvePrChangelog(base, ours.replace('- First.', '- First, fixed.'), theirs))));
  check('a change to the intro is refused', /outside/.test(refusal(() => resolvePrChangelog(base, ours.replace('Intro.', 'Intro, new.'), theirs))));
  check('a removed Unreleased line is refused', /removes or changes/.test(refusal(() => resolvePrChangelog(base, ours.replace('- **Older note.** Waiting for a release.\n\n', ''), theirs))));
  check('nothing added is refused', /adds no line/.test(refusal(() => resolvePrChangelog(base, base, theirs))));
  check('a line the base branch already holds is refused', /already holds/.test(refusal(() => resolvePrChangelog(base, ours, theirs.replace('- **Bot note.** Merged since.', '- **My change.** Does a thing.')))));
  check('a base branch without Unreleased is refused', /0 "## \[Unreleased\]" headings/.test(refusal(() => resolvePrChangelog(base, ours, theirs.replace('## [Unreleased]\n\n', '')))));
  check('two Unreleased headings are refused', /2 "## \[Unreleased\]" headings/.test(refusal(() => resolvePrChangelog(base, ours.replace('## [1.0.0]', '## [Unreleased]\n\n## [1.0.0]'), theirs))));
  let wrote = false;
  const code = main((n) => [base, base, theirs][n - 1], () => { wrote = true; });
  check('the CLI exits 1 on a refusal and writes nothing', code === 1 && !wrote);
  check('a side the index does not hold is a refusal', main(() => { throw new Error('fatal: path is not in the index'); }, () => { wrote = true; }) === 1 && !wrote);
}

header('the CLI on a real merge');
{
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=master', '-c', 'core.autocrlf=false', ...a],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const dir = mkdtempSync(join(tmpdir(), 'dario-pr-changelog-'));
  try {
    git(dir, 'init', '-q');
    writeFileSync(join(dir, 'CHANGELOG.md'), base);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'base');
    git(dir, 'checkout', '-q', '-b', 'pr');
    writeFileSync(join(dir, 'CHANGELOG.md'), ours);
    git(dir, 'commit', '-q', '-am', 'pr note');
    git(dir, 'checkout', '-q', 'master');
    writeFileSync(join(dir, 'CHANGELOG.md'), theirs);
    git(dir, 'commit', '-q', '-am', 'release 1.0.1');
    git(dir, 'checkout', '-q', 'pr');
    const merge = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', 'merge', '--no-edit', 'master'], { cwd: dir, encoding: 'utf8' });
    check('the merge stops on the changelog', merge.status !== 0 && readFileSync(join(dir, 'CHANGELOG.md'), 'utf8').includes('<<<<<<<'));
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'resolve-pr-changelog.mjs')], { cwd: dir, encoding: 'utf8' });
    const out = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8');
    check('the CLI resolves it from the index', r.status === 0 && out === resolvePrChangelog(base, ours, theirs), `${r.stdout}${r.stderr}`);
    git(dir, 'add', 'CHANGELOG.md');
    git(dir, 'commit', '-q', '--no-edit');
    const diff = git(dir, 'diff', 'master', 'HEAD', '--', 'CHANGELOG.md').split('\n').filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l));
    check('against the base branch, the merge adds the pull request\'s lines and removes nothing',
      diff.filter((l) => l.startsWith('-')).length === 0 && diff.includes('+- **My change.** Does a thing.') && diff.includes('+  A second line.'), diff.join('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
