// scripts/fold-unreleased.mjs — moves notes left under `## [Unreleased]` into
// the release that ships them. Also scripts/changelog-fragments.mjs, whose
// entries in changelog.d/ are folded first. Pure functions, then the CLI on a
// temporary directory; no git, no network.

import { mkdtemp, rm, writeFile, mkdir, readFile, readdir, symlink, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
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

const { foldUnreleased } = await import('../scripts/fold-unreleased.mjs');

const HEAD = '# Changelog\n\n<!--\nRelease convention: land changes under `## [Unreleased]`.\n-->\n\n';
const OLD = '## [6.12.7] - 2026-09-26\n\n- old\n';

header('the #1450 shape: a contribution merged while the release PR was open');
{
  const md = HEAD + '## [Unreleased]\n\n### Fixed\n\n- **Contrib.** A.\n\n## [6.12.8] - 2026-09-27\n\n### Fixed\n\n- **Floor.** B.\n\n' + OLD;
  const r = foldUnreleased(md);
  check('reports what it moved and where', r.moved === 2 && r.release === '## [6.12.8] - 2026-09-27');
  check('Unreleased is left empty', /## \[Unreleased\]\n\n## \[6\.12\.8\]/.test(r.text));
  check('the bullet joins the existing ### Fixed, not a second one', (r.text.match(/### Fixed/g) || []).length === 1
    && /### Fixed\n\n- \*\*Contrib\.\*\* A\.\n- \*\*Floor\.\*\* B\./.test(r.text));
  check('older releases are untouched', r.text.endsWith(OLD));
  check('folding twice changes nothing', foldUnreleased(r.text).moved === 0 && foldUnreleased(r.text).text === r.text);
}

header('subsections and loose text');
{
  const md = HEAD + '## [Unreleased]\n\n- loose\n\n### Added\n\n- **Flag.** C.\n\n## [6.12.8] - 2026-09-27\n\n- own\n\n### Fixed\n\n- **Floor.** B.\n\n' + OLD;
  const r = foldUnreleased(md);
  const section = r.text.slice(r.text.indexOf('## [6.12.8]'), r.text.indexOf('## [6.12.7]'));
  check('loose text goes to the top of the release', /## \[6\.12\.8\] - 2026-09-27\n\n- loose\n\n- own/.test(section));
  check('a subsection the release lacks is created', section.includes('### Added\n\n- **Flag.** C.'));
  check('the release keeps its own subsection', section.includes('### Fixed\n\n- **Floor.** B.'));
  check('nothing is dropped', ['- loose', '- own', '- **Flag.** C.', '- **Floor.** B.'].every((b) => section.includes(b)));
}

header('nothing to do, or nowhere to put it');
{
  const clean = HEAD + '## [Unreleased]\n\n## [6.12.8] - 2026-09-27\n\n- own\n\n' + OLD;
  check('an empty Unreleased is a no-op', foldUnreleased(clean).moved === 0 && foldUnreleased(clean).text === clean);
  check('no Unreleased heading → release null', foldUnreleased('# Changelog\n\n' + OLD).release === null);
  check('no release below Unreleased → release null', foldUnreleased('# Changelog\n\n## [Unreleased]\n\n- x\n').release === null);
  const notes = '# Changelog\n\n## [Unreleased]\n\n- x\n\n## Notes\n\n- about\n\n' + OLD;
  check('a non-release heading below Unreleased → release null, nothing moved', (() => { const r = foldUnreleased(notes); return r.release === null && r.moved === 0 && r.text === notes; })());
  const crlf = (HEAD + '## [Unreleased]\n\n- x\n\n## [6.12.8] - 2026-09-27\n\n- own\n\n' + OLD).replace(/\n/g, '\r\n');
  const r = foldUnreleased(crlf);
  check('CRLF files keep CRLF', r.moved === 1 && !/[^\r]\n/.test(r.text));
}

const { foldFragments, foldFragmentFiles, readFragments, listFragmentDir } = await import('../scripts/changelog-fragments.mjs');

header('foldFragments: entries move to the top of Unreleased as written');
{
  const md = HEAD + '## [Unreleased]\n\n## [6.12.7] - 2026-09-26\n\n- old\n';
  const none = foldFragments(md, []);
  check('zero entries change nothing', none.moved === 0 && none.unreleased && none.text === md);
  const one = foldFragments(md, [{ name: 'a.md', text: '- **A.** One,\n  two.\n' }]);
  check('one entry lands under Unreleased, a blank line before the next heading',
    one.moved === 1 && one.text.includes('## [Unreleased]\n\n- **A.** One,\n  two.\n\n## [6.12.7]'));
  const several = foldFragments(md, [
    { name: 'a.md', text: '- **A.** One.\n' },
    { name: 'b.md', text: '- **B.** Two.\n- **B2.** Three.\n\n\n' },
    { name: 'c.md', text: '- **C.** Four.' },
  ]);
  check('several entries land in the order given, as one list',
    several.moved === 3 && several.text.includes('## [Unreleased]\n\n- **A.** One.\n- **B.** Two.\n- **B2.** Three.\n- **C.** Four.\n\n## [6.12.7]'));
  const pending = HEAD + '## [Unreleased]\n\n- **Old pending.** X.\n\n## [6.12.7] - 2026-09-26\n\n- old\n';
  const ahead = foldFragments(pending, [{ name: 'a.md', text: '- **A.** One.\n' }]);
  check('entries go ahead of bullets already under Unreleased, in one list',
    ahead.text.includes('## [Unreleased]\n\n- **A.** One.\n- **Old pending.** X.\n\n## [6.12.7]'));
  const sub = HEAD + '## [Unreleased]\n\n### Fixed\n\n- **F.** X.\n\n## [6.12.7] - 2026-09-26\n\n- old\n';
  check('a subsection under Unreleased stays a subsection below them',
    foldFragments(sub, [{ name: 'a.md', text: '- **A.** One.\n' }]).text.includes('## [Unreleased]\n\n- **A.** One.\n\n### Fixed\n\n- **F.** X.'));
  const noUnreleased = foldFragments('# Changelog\n\n## [6.12.7] - 2026-09-26\n', [{ name: 'a.md', text: '- **A.** One.\n' }]);
  check('no Unreleased heading: unchanged and said so', noUnreleased.moved === 0 && !noUnreleased.unreleased);
  const crlf = foldFragments(md.replace(/\n/g, '\r\n'), [{ name: 'a.md', text: '- **A.** One.\r\n' }]);
  check('CRLF files keep CRLF', !/[^\r]\n/.test(crlf.text) && crlf.text.includes('- **A.** One.\r\n'));
  const promoted = foldUnreleased(foldFragments(HEAD + '## [Unreleased]\n\n## [6.12.8] - 2026-09-27\n\n- **Own.** X.\n\n' + OLD, [{ name: 'a.md', text: '- **A.** One.\n' }]).text);
  check('fragments then Unreleased: the entry ends up in the release in flight',
    /## \[Unreleased\]\n\n## \[6\.12\.8\] - 2026-09-27\n\n- \*\*A\.\*\* One\.\n\n- \*\*Own\.\*\* X\./.test(promoted.text));
  const again = foldFragments(one.text, [{ name: 'a.md', text: '- **A.** One,\n  two.\n' }]);
  check('an entry already under Unreleased is not moved twice (a retry)', again.moved === 0 && again.already.join(',') === 'a.md' && again.text === one.text);
  const inFlight = HEAD + '## [Unreleased]\n\n## [6.12.8] - 2026-09-27\n\n- **A.** One.\n- **Own.** X.\n\n' + OLD;
  check('an entry already in the release in flight is recognised with inFlight',
    foldFragments(inFlight, [{ name: 'a.md', text: '- **A.** One.\n' }], { inFlight: true }).already.join(',') === 'a.md');
  check('without inFlight only Unreleased counts',
    foldFragments(inFlight, [{ name: 'a.md', text: '- **A.** One.\n' }]).moved === 1);
  check('an entry in an older release is not taken for folded',
    foldFragments(HEAD + '## [Unreleased]\n\n## [6.12.8] - 2026-09-27\n\n- **Own.** X.\n\n' + OLD, [{ name: 'a.md', text: '- old\n' }], { inFlight: true }).moved === 1);
  check('a part of an entry already there is not the entry',
    foldFragments(one.text, [{ name: 'a.md', text: '- **A.** One,\n  two.\n- **A2.** Three.\n' }]).moved === 1);
  // A one-line entry that is the first line of a longer bullet already there
  // is a different note: it is moved, not taken for folded.
  const longer = HEAD + '## [Unreleased]\n\n- Fix streaming\n  in the pool.\n\n## [6.12.8] - 2026-09-27\n\n- Fix doctor\n  output.\n\n' + OLD;
  const prefix = foldFragments(longer, [{ name: 'a.md', text: '- Fix streaming\n' }]);
  check('a one-line entry that opens a longer Unreleased bullet is moved, not taken for folded',
    prefix.moved === 1 && prefix.already.length === 0 && prefix.text.includes('## [Unreleased]\n\n- Fix streaming\n- Fix streaming\n  in the pool.'));
  check('the same in the release in flight with inFlight',
    (() => { const r = foldFragments(longer, [{ name: 'b.md', text: '- Fix doctor\n' }], { inFlight: true }); return r.moved === 1 && r.already.length === 0; })());
  check('the entry whole, followed by another bullet, is still recognised',
    foldFragments(longer.replace('  in the pool.\n', '  in the pool.\n- Other\n'), [{ name: 'a.md', text: '- Fix streaming\n  in the pool.\n' }]).already.join(',') === 'a.md');
  check('the entry at the end of the section is still recognised',
    foldFragments(HEAD + '## [Unreleased]\n\n- Fix streaming\n\n' + OLD, [{ name: 'a.md', text: '- Fix streaming\n' }]).already.join(',') === 'a.md');
}

header('the CLI: fold-unreleased.mjs folds changelog.d too, and deletes the files');
{
  const script = fileURLToPath(new URL('../scripts/fold-unreleased.mjs', import.meta.url));
  const fragScript = fileURLToPath(new URL('../scripts/changelog-fragments.mjs', import.meta.url));
  const run = (cmd, args, cwd) => { try { return { code: 0, out: execFileSync('node', [cmd, ...args], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status, out: String(e.stdout) + String(e.stderr) }; } };
  const release = HEAD + '## [Unreleased]\n\n- **Pending.** P.\n\n## [6.12.8] - 2026-09-27\n\n- **Own.** X.\n\n' + OLD;

  let dir = await mkdtemp(join(tmpdir(), 'dario-fold-'));
  await writeFile(join(dir, 'CHANGELOG.md'), release);
  await mkdir(join(dir, 'changelog.d'));
  await writeFile(join(dir, 'changelog.d', 'README.md'), '# guide\n');
  await writeFile(join(dir, 'changelog.d', 'b-two.md'), '- **B.** Two.\n');
  await writeFile(join(dir, 'changelog.d', 'a-one.md'), '- **A.** One,\n  more.\n');
  let r = run(script, ['CHANGELOG.md'], dir);
  let text = await readFile(join(dir, 'CHANGELOG.md'), 'utf-8');
  check('exit 0', r.code === 0);
  check('both entries and the pending bullet are in the release, entries first by name',
    text.includes('## [Unreleased]\n\n## [6.12.8] - 2026-09-27\n\n- **A.** One,\n  more.\n- **B.** Two.\n- **Pending.** P.\n\n- **Own.** X.'));
  check('the entry files are gone and the guide stays', (await readdir(join(dir, 'changelog.d'))).join(',') === 'README.md');
  check('it names each deleted file', r.out.includes('changelog.d/a-one.md') && r.out.includes('changelog.d/b-two.md'));
  r = run(script, ['CHANGELOG.md'], dir);
  check('a second run changes nothing', r.code === 0 && (await readFile(join(dir, 'CHANGELOG.md'), 'utf-8')) === text);
  await rm(dir, { recursive: true, force: true });

  // A one-line entry that opens a longer pending bullet: folded beside it, then deleted.
  dir = await mkdtemp(join(tmpdir(), 'dario-fold-'));
  await writeFile(join(dir, 'CHANGELOG.md'), release.replace('- **Pending.** P.\n', '- **Pending.** P.\n  More.\n'));
  await mkdir(join(dir, 'changelog.d'));
  await writeFile(join(dir, 'changelog.d', 'p.md'), '- **Pending.** P.\n');
  r = run(script, ['CHANGELOG.md'], dir);
  check('a one-line entry that opens a longer pending bullet is folded into the release, not dropped',
    r.code === 0 && (await readFile(join(dir, 'CHANGELOG.md'), 'utf-8')).includes('## [6.12.8] - 2026-09-27\n\n- **Pending.** P.\n- **Pending.** P.\n  More.\n\n- **Own.** X.')
    && (await readdir(join(dir, 'changelog.d'))).length === 0);
  await rm(dir, { recursive: true, force: true });

  dir = await mkdtemp(join(tmpdir(), 'dario-fold-'));
  await writeFile(join(dir, 'CHANGELOG.md'), release);
  r = run(script, ['CHANGELOG.md'], dir);
  check('no changelog.d at all: Unreleased still folds', r.code === 0 && (await readFile(join(dir, 'CHANGELOG.md'), 'utf-8')).includes('## [6.12.8] - 2026-09-27\n\n- **Pending.** P.'));
  await rm(dir, { recursive: true, force: true });

  dir = await mkdtemp(join(tmpdir(), 'dario-fold-'));
  await writeFile(join(dir, 'CHANGELOG.md'), release);
  await mkdir(join(dir, 'changelog.d'));
  await writeFile(join(dir, 'changelog.d', 'good.md'), '- **G.** Good.\n');
  await writeFile(join(dir, 'changelog.d', 'bad.md'), 'not a bullet\n');
  r = run(script, ['CHANGELOG.md'], dir);
  check('a malformed entry stops the fold: exit 1, nothing written or deleted',
    r.code === 1 && r.out.includes('bad.md') && (await readFile(join(dir, 'CHANGELOG.md'), 'utf-8')) === release
    && (await readdir(join(dir, 'changelog.d'))).sort().join(',') === 'bad.md,good.md');
  await rm(dir, { recursive: true, force: true });

  dir = await mkdtemp(join(tmpdir(), 'dario-fold-'));
  const unreleasedOnly = '# Changelog\n\n## [Unreleased]\n\n- x\n';
  await writeFile(join(dir, 'CHANGELOG.md'), unreleasedOnly);
  await mkdir(join(dir, 'changelog.d'));
  await writeFile(join(dir, 'changelog.d', 'a.md'), '- **A.** One.\n');
  r = run(script, ['CHANGELOG.md'], dir);
  check('no release to fold into: exit 1 and the entry is not deleted',
    r.code === 1 && (await readFile(join(dir, 'CHANGELOG.md'), 'utf-8')) === unreleasedOnly && (await readdir(join(dir, 'changelog.d'))).join(',') === 'a.md');
  const notesBelow = '# Changelog\n\n## [Unreleased]\n\n- x\n\n## Notes\n\n- about\n\n' + OLD;
  await writeFile(join(dir, 'CHANGELOG.md'), notesBelow);
  r = run(script, ['CHANGELOG.md'], dir);
  check('`## Notes` below Unreleased is no release: exit 1, nothing written, the entry left',
    r.code === 1 && r.out.includes('release heading') && (await readFile(join(dir, 'CHANGELOG.md'), 'utf-8')) === notesBelow && (await readdir(join(dir, 'changelog.d'))).join(',') === 'a.md');
  await writeFile(join(dir, 'CHANGELOG.md'), unreleasedOnly);
  r = run(fragScript, ['fold', 'CHANGELOG.md'], dir);
  check('changelog-fragments.mjs fold moves it under Unreleased alone',
    r.code === 0 && (await readFile(join(dir, 'CHANGELOG.md'), 'utf-8')) === '# Changelog\n\n## [Unreleased]\n\n- **A.** One.\n- x\n'
    && (await readdir(join(dir, 'changelog.d'))).length === 0);
  await rm(dir, { recursive: true, force: true });

  dir = await mkdtemp(join(tmpdir(), 'dario-fold-'));
  await mkdir(join(dir, 'changelog.d'));
  await writeFile(join(dir, 'changelog.d', 'z.md'), '- z\n');
  await writeFile(join(dir, 'changelog.d', 'a.md'), '- a\n');
  await writeFile(join(dir, 'changelog.d', 'README.md'), 'guide\n');
  check('readFragments lists entries by name, without the guide', readFragments(join(dir, 'changelog.d')).map((f) => f.name).join(',') === 'a.md,z.md');
  check('readFragments of a missing directory is empty', readFragments(join(dir, 'nope')).length === 0);
  await writeFile(join(dir, 'changelog.d', 'notes.txt'), 'x\n');
  check('readFragments refuses a mistyped name rather than skip it', (() => { try { readFragments(join(dir, 'changelog.d')); return false; } catch (e) { return e.message.includes('notes.txt'); } })());
  void foldFragmentFiles;
  await rm(dir, { recursive: true, force: true });

  // A mistyped name stops the fold: no success while a note stays behind.
  dir = await mkdtemp(join(tmpdir(), 'dario-fold-'));
  await writeFile(join(dir, 'CHANGELOG.md'), release);
  await mkdir(join(dir, 'changelog.d'));
  await writeFile(join(dir, 'changelog.d', 'good.md'), '- **G.** Good.\n');
  await writeFile(join(dir, 'changelog.d', 'fix-typo.md.txt'), '- **T.** Typo.\n');
  r = run(script, ['CHANGELOG.md'], dir);
  check('a mistyped entry name stops the fold: exit 1, nothing written or deleted',
    r.code === 1 && r.out.includes('fix-typo.md.txt') && (await readFile(join(dir, 'CHANGELOG.md'), 'utf-8')) === release
    && (await readdir(join(dir, 'changelog.d'))).sort().join(',') === 'fix-typo.md.txt,good.md');
  r = run(fragScript, ['fold', 'CHANGELOG.md'], dir);
  check('changelog-fragments.mjs fold refuses it too', r.code === 1 && (await readFile(join(dir, 'CHANGELOG.md'), 'utf-8')) === release);
  await rm(dir, { recursive: true, force: true });

  // A bare CR stops the fold.
  dir = await mkdtemp(join(tmpdir(), 'dario-fold-'));
  await writeFile(join(dir, 'CHANGELOG.md'), release);
  await mkdir(join(dir, 'changelog.d'));
  await writeFile(join(dir, 'changelog.d', 'cr.md'), '- **C.** One.\r## [9.9.9] - 2026-01-01\r');
  r = run(script, ['CHANGELOG.md'], dir);
  check('an entry with a bare CR stops the fold', r.code === 1 && r.out.includes('carriage return') && (await readdir(join(dir, 'changelog.d'))).join(',') === 'cr.md');
  await rm(dir, { recursive: true, force: true });

  // A retry after a fold cut off between its write and its deletes.
  for (const [label, cmd, args, start] of [
    ['fold-unreleased.mjs', script, ['CHANGELOG.md'], release],
    ['changelog-fragments.mjs fold', fragScript, ['fold', 'CHANGELOG.md'], release],
  ]) {
    const whole = await mkdtemp(join(tmpdir(), 'dario-fold-'));
    await writeFile(join(whole, 'CHANGELOG.md'), start);
    await mkdir(join(whole, 'changelog.d'));
    await writeFile(join(whole, 'changelog.d', 'a-one.md'), '- **A.** One,\n  more.\n');
    await writeFile(join(whole, 'changelog.d', 'b-two.md'), '- **B.** Two.\n');
    run(cmd, args, whole);
    const done = await readFile(join(whole, 'CHANGELOG.md'), 'utf-8');
    // The cut-off run: the changelog written, a-one.md deleted, b-two.md not.
    const cut = await mkdtemp(join(tmpdir(), 'dario-fold-'));
    await writeFile(join(cut, 'CHANGELOG.md'), done);
    await mkdir(join(cut, 'changelog.d'));
    await writeFile(join(cut, 'changelog.d', 'b-two.md'), '- **B.** Two.\n');
    r = run(cmd, args, cut);
    check(`${label}: a retry deletes the entry already folded and adds nothing twice`,
      r.code === 0 && (await readFile(join(cut, 'CHANGELOG.md'), 'utf-8')) === done
      && (await readdir(join(cut, 'changelog.d'))).length === 0 && done.split('- **B.** Two.').length === 2);
    await rm(whole, { recursive: true, force: true });
    await rm(cut, { recursive: true, force: true });
  }
}

header('changelog.d stays in the checkout: a link is refused, never followed');
{
  const script = fileURLToPath(new URL('../scripts/fold-unreleased.mjs', import.meta.url));
  const fragScript = fileURLToPath(new URL('../scripts/changelog-fragments.mjs', import.meta.url));
  const preflight = fileURLToPath(new URL('../scripts/preflight.mjs', import.meta.url));
  const run = (cmd, args, cwd) => { try { return { code: 0, out: execFileSync('node', [cmd, ...args], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status, out: String(e.stdout) + String(e.stderr) }; } };
  const release = HEAD + '## [Unreleased]\n\n## [6.12.8] - 2026-09-27\n\n- **Own.** X.\n\n' + OLD;

  // Outside the checkout: a directory holding a well-formed entry, and a file.
  const outside = await mkdtemp(join(tmpdir(), 'dario-outside-'));
  await writeFile(join(outside, 'outside-secret.md'), '- **Outside.** Not ours.\n');

  let dir = await mkdtemp(join(tmpdir(), 'dario-fold-'));
  await writeFile(join(dir, 'CHANGELOG.md'), release);
  await symlink(outside, join(dir, 'changelog.d'));
  const listed = listFragmentDir(join(dir, 'changelog.d'));
  check('listFragmentDir: a linked changelog.d is a problem and nothing in it is listed',
    listed.entries.length === 0 && listed.problems.length === 1 && listed.problems[0].includes('symbolic link') && !listed.problems[0].includes('outside-secret'));
  check('readFragments refuses it', (() => { try { readFragments(join(dir, 'changelog.d')); return false; } catch (e) { return e.message.includes('symbolic link'); } })());
  for (const [label, cmd, args] of [['fold-unreleased.mjs', script, ['CHANGELOG.md']], ['changelog-fragments.mjs fold', fragScript, ['fold', 'CHANGELOG.md']]]) {
    const r = run(cmd, args, dir);
    check(`${label}: a linked changelog.d stops the fold, the target untouched and unnamed`,
      r.code === 1 && r.out.includes('symbolic link') && !r.out.includes('outside-secret')
      && (await readFile(join(dir, 'CHANGELOG.md'), 'utf-8')) === release
      && (await readdir(outside)).join(',') === 'outside-secret.md');
  }
  await rm(dir, { recursive: true, force: true });

  // preflight, on a checkout that tracks the link, run from a copy of its
  // scripts. Each target is a named pipe: opening one to read blocks until
  // something writes to it, so a preflight that reads a target anywhere in
  // its run never finishes, and the timeout below fails the case. Windows has
  // no mkfifo, so there each target is a regular file: the case still checks
  // that the target is never named.
  const pipes = await mkdtemp(join(tmpdir(), 'dario-pipes-'));
  const target = async (p) => {
    if (process.platform === 'win32') await writeFile(p, '- **Outside.** Not ours.\n');
    else execFileSync('mkfifo', [p]);
  };
  await target(join(pipes, 'entry-pipe.md'));
  await mkdir(join(pipes, 'dir'));
  await target(join(pipes, 'dir', 'outside-secret.md'));
  await target(join(pipes, 'dir-pipe'));
  const tracked = async (label, lay, expect) => {
    const repo = await mkdtemp(join(tmpdir(), 'dario-preflight-'));
    const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
    g('init', '-q');
    await mkdir(join(repo, 'scripts'));
    await copyFile(preflight, join(repo, 'scripts', 'preflight.mjs'));
    await copyFile(fragScript, join(repo, 'scripts', 'changelog-fragments.mjs'));
    await writeFile(join(repo, 'CHANGELOG.md'), release);
    await lay(repo);
    g('add', '-A');
    g('commit', '-q', '-m', 'fixture');
    const linkTracked = String(g('ls-files', '-s')).split('\n').some((l) => l.startsWith('120000 '));
    const r = spawnSync(process.execPath, [join(repo, 'scripts', 'preflight.mjs')], { cwd: repo, encoding: 'utf8', timeout: 20000 });
    const out = `${r.stdout}${r.stderr}`;
    check(`preflight: ${label}: a finding, the run finishes and never reads or names the target`,
      linkTracked && r.status === 1 && r.signal === null && out.includes(expect) && !out.includes('outside-secret') && !out.includes(pipes), out || `signal ${r.signal}`);
    await rm(repo, { recursive: true, force: true });
  };
  await tracked('a tracked changelog.d linked to a directory', (repo) => symlink(join(pipes, 'dir'), join(repo, 'changelog.d')), 'changelog.d: changelog.d is a symbolic link');
  await tracked('a tracked changelog.d linked to a pipe', (repo) => symlink(join(pipes, 'dir-pipe'), join(repo, 'changelog.d')), 'changelog.d: changelog.d is a symbolic link');
  await tracked('a tracked entry linked to a pipe', async (repo) => {
    await mkdir(join(repo, 'changelog.d'));
    await writeFile(join(repo, 'changelog.d', 'good.md'), '- **Good.** Waiting.\n');
    await symlink(join(pipes, 'entry-pipe.md'), join(repo, 'changelog.d', 'linked.md'));
  }, 'changelog.d/linked.md: changelog.d/ holds regular files only');
  await rm(pipes, { recursive: true, force: true });

  // An entry that is a link, a subdirectory, and a changelog.d that is a file.
  dir = await mkdtemp(join(tmpdir(), 'dario-fold-'));
  await writeFile(join(dir, 'CHANGELOG.md'), release);
  await mkdir(join(dir, 'changelog.d'));
  await symlink(join(outside, 'outside-secret.md'), join(dir, 'changelog.d', 'linked.md'));
  let r = run(script, ['CHANGELOG.md'], dir);
  check('an entry that is a link stops the fold and its target stays',
    r.code === 1 && r.out.includes('changelog.d/linked.md') && (await readdir(outside)).join(',') === 'outside-secret.md'
    && (await readFile(join(dir, 'CHANGELOG.md'), 'utf-8')) === release);
  await rm(join(dir, 'changelog.d'), { recursive: true, force: true });
  await mkdir(join(dir, 'changelog.d', 'sub.md'), { recursive: true });
  r = run(script, ['CHANGELOG.md'], dir);
  check('a subdirectory in changelog.d stops the fold', r.code === 1 && r.out.includes('changelog.d/sub.md'));
  await rm(join(dir, 'changelog.d'), { recursive: true, force: true });
  await writeFile(join(dir, 'changelog.d'), '- **x.** y.\n');
  r = run(script, ['CHANGELOG.md'], dir);
  check('a changelog.d that is a file stops the fold', r.code === 1 && r.out.includes('not a directory'));
  await rm(dir, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
