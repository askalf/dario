// scripts/fold-unreleased.mjs — moves notes left under `## [Unreleased]` into
// the release that ships them. Also scripts/changelog-fragments.mjs, whose
// entries in changelog.d/ are folded first. Pure functions, then the CLI on a
// temporary directory; no git, no network.

import { mkdtemp, rm, writeFile, mkdir, readFile, readdir } from 'node:fs/promises';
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
  const crlf = (HEAD + '## [Unreleased]\n\n- x\n\n## [6.12.8] - 2026-09-27\n\n- own\n\n' + OLD).replace(/\n/g, '\r\n');
  const r = foldUnreleased(crlf);
  check('CRLF files keep CRLF', r.moved === 1 && !/[^\r]\n/.test(r.text));
}

const { foldFragments, foldFragmentFiles, readFragments } = await import('../scripts/changelog-fragments.mjs');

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
  await writeFile(join(dir, 'changelog.d', 'notes.txt'), 'x\n');
  check('readFragments lists entries by name, without the guide or other files', readFragments(join(dir, 'changelog.d')).map((f) => f.name).join(',') === 'a.md,z.md');
  check('readFragments of a missing directory is empty', readFragments(join(dir, 'nope')).length === 0);
  void foldFragmentFiles;
  await rm(dir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
