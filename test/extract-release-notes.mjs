#!/usr/bin/env node
// Tests for scripts/extract-release-notes.mjs.
//
// Locks the empirical contract that the workflow's release-body
// extraction has to obey. The original implementation was a one-line
// regex buried in `cc-drift-auto-release.yml` that silently captured
// the empty string for every version — 39 releases shipped with
// empty bodies before anyone noticed. This file makes that class of
// silent regression impossible: a future change that breaks the
// extraction breaks CI before it ships.
//
// Run: `node test/extract-release-notes.mjs` (or via npm test).

import { extractReleaseNotes, composeReleaseNotes, alsoInThisBuild, waitingEntries } from '../scripts/extract-release-notes.mjs';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  OK ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ' :: ' + detail : ''}`); }
}
function header(n) { console.log(`\n=== ${n} ===`); }

// ─────────────────────────────────────────────────────────────
header('Basic — single entry, no Unreleased header');
{
  const md = `# Changelog

## [1.0.0] - 2026-01-01

### Added — initial release

First public release.
`;
  const out = extractReleaseNotes(md, '1.0.0');
  check('extracts content', out && out.includes('initial release'));
  check('trims leading/trailing whitespace', out === '### Added — initial release\n\nFirst public release.');
}

// ─────────────────────────────────────────────────────────────
header('Multiple entries — extracts only the requested one');
{
  const md = `# Changelog

## [Unreleased]

## [2.0.0] - 2026-02-01

### Changed — v2 stuff

Second release content.

## [1.0.0] - 2026-01-01

### Added — initial release

First release content.
`;
  const v2 = extractReleaseNotes(md, '2.0.0');
  const v1 = extractReleaseNotes(md, '1.0.0');
  check('v2 extracts v2 content', v2 && v2.includes('Second release content'));
  check('v2 does NOT include v1 content', v2 && !v2.includes('First release content'));
  check('v2 does NOT include Unreleased boundary', v2 && !v2.includes('## ['));
  check('v1 extracts v1 content', v1 && v1.includes('First release content'));
  check('v1 (latest in file order) terminates at EOF', v1 && v1.endsWith('First release content.'));
}

// ─────────────────────────────────────────────────────────────
header('Regression — multiline /m flag bug that shipped 39 empty releases');
{
  // The pre-fix regex was:
  //   ^## \[VERSION\][^\n]*\n([\s\S]*?)(?=\n## \[|$)  with /m flag
  //
  // Every CHANGELOG section begins with a blank line right after the
  // heading — the position right after the heading's `\n` is at the
  // start of that blank line, and `$` in /m mode matches before any
  // `\n`. So the lookahead's `$` alternative fired on the first
  // possible position, the lazy `[\s\S]*?` settled on 0 chars, and
  // `m[1]` was empty.
  //
  // The fix drops /m and uses `(?:^|\n)` to anchor start. This test
  // pins that behavior — extracting from a CHANGELOG that starts
  // with the blank-separator-after-heading shape MUST return non-
  // empty content, not the empty string.
  const md = `# Changelog

## [3.38.6] - 2026-05-15

### Fixed — drop legacy todo mapping

CC v2.1.142 removed the TodoWrite tool.

## [3.38.5] - 2026-05-15

### Fixed — adaptive thinking gate

Per-model gate.
`;
  const out = extractReleaseNotes(md, '3.38.6');
  check('regression: non-empty after blank separator', out && out.length > 30);
  check('regression: contains the heading', out && out.includes('### Fixed — drop legacy todo mapping'));
  check('regression: contains the prose', out && out.includes('CC v2.1.142 removed'));
  check('regression: stops at next ## [', out && !out.includes('3.38.5'));
}

// ─────────────────────────────────────────────────────────────
header('Version with regex metacharacters');
{
  // SemVer always contains dots, which are regex metachars. Internal
  // .replace() must escape them. Without escaping, `3.38.6` would
  // match `3X38Y6` for any chars X/Y — a CHANGELOG with a typo
  // version would be silently matched.
  const md = `## [3.38.6] - 2026-05-15

Real content.

## [3X38Y6] - decoy

This should not match.
`;
  const real = extractReleaseNotes(md, '3.38.6');
  const decoy = extractReleaseNotes(md, '3X38Y6');
  check('3.38.6 finds the real entry', real && real.includes('Real content'));
  check('3.38.6 does NOT match 3X38Y6 (dot is escaped)', real && !real.includes('should not match'));
  check('3X38Y6 finds the decoy entry verbatim', decoy && decoy.includes('should not match'));
}

// ─────────────────────────────────────────────────────────────
header('Missing version → null fallback');
{
  const md = `## [1.0.0] - 2026-01-01

Content.
`;
  const out = extractReleaseNotes(md, '99.99.99');
  check('returns null for missing version', out === null);
}

// ─────────────────────────────────────────────────────────────
header('Empty section → null (treats as "missing")');
{
  // A version heading with nothing between it and the next heading
  // should be treated the same as a missing version, so the
  // workflow's fallback sentinel fires instead of writing zero bytes.
  const md = `## [Unreleased]

## [1.0.0] - 2026-01-01

Content.
`;
  const out = extractReleaseNotes(md, 'Unreleased');
  check('empty Unreleased section returns null', out === null);
}

// ─────────────────────────────────────────────────────────────
header('Bad input handling');
{
  check('null markdown → null',       extractReleaseNotes(null, '1.0.0') === null);
  check('undefined markdown → null',  extractReleaseNotes(undefined, '1.0.0') === null);
  check('number markdown → null',     extractReleaseNotes(42, '1.0.0') === null);
  check('null version → null',        extractReleaseNotes('## [1.0.0]\n\nx', null) === null);
  check('empty-string version → null', extractReleaseNotes('## [1.0.0]\n\nx', '') === null);
}

// ─────────────────────────────────────────────────────────────
header('Heading-only-then-EOF (latest entry has no trailing entry)');
{
  // The latest version's terminator is `$` (end-of-string), not
  // `\n## [`. This used to be the broken case under /m mode.
  const md = `## [1.0.0]\n\nOnly entry, no trailing heading.\n`;
  const out = extractReleaseNotes(md, '1.0.0');
  check('extracts content with EOF terminator', out === 'Only entry, no trailing heading.');
}

// ─────────────────────────────────────────────────────────────
header('Heading line variants — date suffix, no date, extra whitespace');
{
  const variants = [
    { line: '## [1.0.0] - 2026-01-01',                  expectsMatch: true },
    { line: '## [1.0.0]',                               expectsMatch: true },
    { line: '## [1.0.0]   ',                            expectsMatch: true },
    { line: '## [1.0.0] - 2026-01-01 - extra annotation', expectsMatch: true },
    { line: '##[1.0.0] - missing space',                expectsMatch: false },
  ];
  for (const v of variants) {
    const md = `${v.line}\n\nVariant content for: ${v.line}\n`;
    const out = extractReleaseNotes(md, '1.0.0');
    const ok = v.expectsMatch
      ? (out !== null && out.includes('Variant content'))
      : (out === null);
    check(`heading "${v.line}" ${v.expectsMatch ? 'matches' : 'does NOT match'}`, ok);
  }
}

// ─────────────────────────────────────────────────────────────
header('Real CHANGELOG.md — every release section extracts content');
{
  // Cross-check against the live CHANGELOG.md. Every version listed
  // in the file should extract a non-null section (no "(no changelog
  // section …)" sentinel ever fires for a version that's actually
  // present). This catches a regression where the regex
  // accidentally stops working on the real document while still
  // passing the synthetic cases above.
  const repoRoot = join(__dirname, '..');
  const md = readFileSync(join(repoRoot, 'CHANGELOG.md'), 'utf-8');
  const headings = md.match(/^## \[[^\]]+\]/gm) || [];
  check('CHANGELOG has at least 5 version headings', headings.length >= 5);
  let extractedCount = 0;
  let nullCount = 0;
  for (const h of headings) {
    const v = h.match(/^## \[([^\]]+)\]/)[1];
    if (v === 'Unreleased') continue;          // intentionally empty most days
    const section = extractReleaseNotes(md, v);
    if (section === null) {
      nullCount++;
      console.log(`    [null] ${v}`);
    } else {
      extractedCount++;
    }
  }
  check(`extracted ${extractedCount} sections`, extractedCount > 0);
  check('every non-Unreleased section is non-null', nullCount === 0);
}

// ─────────────────────────────────────────────────────────────

header('composeReleaseNotes — notes that ship in this build are in its body');
{
  const md = [
    '# Changelog', '',
    '## [Unreleased]', '',
    '### Fixed', '',
    '- **Merged meanwhile.** Contribution that landed after drafting.', '',
    '## [6.10.3] - 2026-09-22', '',
    '- **CC drift patch.** maxTested bumped.', '',
    '## [6.10.2] - 2026-09-21', '',
    '- old', '',
  ].join('\n');
  const body = composeReleaseNotes(md, '6.10.3', '');
  check('keeps the version section', body.startsWith('- **CC drift patch.** maxTested bumped.'));
  check('adds the stranded Unreleased bullet (6.10.3 shape)', body.includes('### Also in this build') && body.includes('- **Merged meanwhile.**'));
  check('drops Unreleased subsection headings inside "Also in this build"', !body.includes('### Fixed'));
  check('never reaches into an older release', !body.includes('- old'));

  const clean = md.replace('### Fixed\n\n- **Merged meanwhile.** Contribution that landed after drafting.\n\n', '');
  check('an empty Unreleased adds nothing', composeReleaseNotes(clean, '6.10.3', '') === '- **CC drift patch.** maxTested bumped.');

  // The next bump promotes that bullet into its own section; the body must not
  // announce it a second time.
  const next = [
    '# Changelog', '',
    '## [Unreleased]', '',
    '## [6.10.4] - 2026-09-23', '',
    '### Fixed', '',
    '- **Merged meanwhile.** Contribution that landed after drafting.',
    '- **Own fix.** New in 6.10.4.', '',
    '### Added', '',
    '- **Merged meanwhile.** Contribution that landed after drafting.', '',
  ].join('\n').replace('### Added\n\n- **Merged meanwhile.** Contribution that landed after drafting.\n', '### Added\n\n- **Also old.** Only announced before.\n');
  const nextBody = composeReleaseNotes(next, '6.10.4', body + '\n- **Also old.** Only announced before.');
  check('a bullet the previous release announced is not repeated', !nextBody.includes('Merged meanwhile'));
  check('new bullets stay', nextBody.includes('- **Own fix.** New in 6.10.4.'));
  check('a subsection emptied by the exclusion loses its heading', !nextBody.includes('### Added'));
  check('without the previous body nothing is dropped', composeReleaseNotes(next, '6.10.4', '').includes('Merged meanwhile'));
  check('nothing at all → null (CLI prints the fallback)', composeReleaseNotes('# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n', '1.0.0', '') === null);
}

header('composeReleaseNotes — only "Also in this build" is excluded, never a release\'s own text');
{
  // rebake-release-prep writes the same bullet for every rebake, so two in a
  // row carry identical text (5.5.55 / 5.5.56 did with the older wording).
  const REBAKE = "- **The bundled template follows Claude Code's current request shape.** A live capture no longer matched.";
  const md = ['# Changelog', '', '## [Unreleased]', '', '## [6.12.10] - 2026-09-30', '', REBAKE, '', '## [6.12.9] - 2026-09-29', '', REBAKE, ''].join('\n');
  const prevBody = 'Auto-released from merge of PR #1.\n\n' + REBAKE + '\n\n---\n\nBuilt + tested + npm-published inline.';
  const body = composeReleaseNotes(md, '6.12.10', prevBody);
  check('a second rebake in a row keeps its note', body === REBAKE);

  const mixedMd = md.replace(REBAKE + '\n\n## [6.12.9]', REBAKE + '\n- **Own fix.** New.\n\n## [6.12.9]');
  const mixed = composeReleaseNotes(mixedMd, '6.12.10', prevBody);
  check('a mixed release keeps the repeated line beside its new one', mixed.includes(REBAKE) && mixed.includes('- **Own fix.** New.'));

  const withBlock = 'Auto-released.\n\n- **Own.** Previous section.\n\n### Also in this build\n\nMerged after this release was drafted.\n\n- **Carried.** Stranded note.\n\n---\n\n- **Footer bullet.** Not a note.\n';
  const set = alsoInThisBuild(withBlock);
  check('alsoInThisBuild reads only the block', set.has('- **Carried.** Stranded note.') && set.size === 1);
  check("the previous release's own section is not in the set", !set.has('- **Own.** Previous section.'));
  check('the block ends at the footer rule', !set.has('- **Footer bullet.** Not a note.'));
  check('no block → nothing excluded', alsoInThisBuild('- **x.** y.\n').size === 0);
}

header('composeReleaseNotes: changelog.d entries still in the tree ship in this build');
{
  const md = [
    '# Changelog', '',
    '## [Unreleased]', '',
    '- **Pending.** Under Unreleased.', '',
    '## [6.10.3] - 2026-09-22', '',
    '- **CC drift patch.** maxTested bumped.', '',
  ].join('\n');
  const body = composeReleaseNotes(md, '6.10.3', '', ['- **Entry A.** Waiting,\n  two lines.\n', '- **Entry B.** Waiting.\r\n']);
  check('entries join "Also in this build" after the Unreleased bullets',
    body.includes('### Also in this build') && /- \*\*Pending\.\*\* Under Unreleased\.\n- \*\*Entry A\.\*\* Waiting,\n  two lines\.\n- \*\*Entry B\.\*\* Waiting\./.test(body));
  const onlyEntries = composeReleaseNotes(md.replace('- **Pending.** Under Unreleased.\n\n', ''), '6.10.3', '', ['- **Entry A.** Waiting.\n']);
  check('entries alone open the block', onlyEntries.includes('### Also in this build') && onlyEntries.includes('- **Entry A.** Waiting.'));
  check('no entries change nothing', composeReleaseNotes(md, '6.10.3', '') === composeReleaseNotes(md, '6.10.3', '', []));
  // The next bump folds them into its own section: not announced twice.
  const next = [
    '# Changelog', '',
    '## [Unreleased]', '',
    '## [6.10.4] - 2026-09-23', '',
    '- **Entry A.** Waiting,', '  two lines.',
    '- **Entry B.** Waiting.',
    '- **Own.** New.', '',
  ].join('\n');
  const nextBody = composeReleaseNotes(next, '6.10.4', body);
  check('a folded entry the previous release announced is not repeated, further lines included',
    !nextBody.includes('Entry A') && !nextBody.includes('two lines') && !nextBody.includes('Entry B') && nextBody.includes('- **Own.** New.'));
}

header('composeReleaseNotes: a bullet is announced whole, further lines included');
{
  // Two releases can open a note with the same line and list different fixes
  // below it: only the one the previous release printed is left out.
  const prevBody = composeReleaseNotes('# Changelog\n\n## [Unreleased]\n\n## [6.10.3] - 2026-09-22\n\n- **Own.** X.\n', '6.10.3', '',
    ['- **Streaming fixes.** Two of them:\n  the pool drains.\n']);
  check('alsoInThisBuild keeps the bullet with its further line',
    alsoInThisBuild(prevBody).has('- **Streaming fixes.** Two of them:\nthe pool drains.'));
  const next = '# Changelog\n\n## [Unreleased]\n\n## [6.10.4] - 2026-09-23\n\n- **Streaming fixes.** Two of them:\n  the pool drains.\n- **Own.** Y.\n';
  const nextBody = composeReleaseNotes(next, '6.10.4', prevBody, ['- **Streaming fixes.** Two of them:\n  the doctor reports.\n']);
  check('the folded bullet the previous release printed is left out', !nextBody.includes('the pool drains'), nextBody);
  check('a waiting note that opens alike and goes on differently ships', nextBody.includes('- **Streaming fixes.** Two of them:\n  the doctor reports.'), nextBody);
  const ownTwin = next.replace('- **Own.** Y.\n', '- **Streaming fixes.** Two of them:\n  the doctor reports.\n');
  check('in its own section too', composeReleaseNotes(ownTwin, '6.10.4', prevBody).includes('the doctor reports.'));
}

header('composeReleaseNotes: the sponsor paragraph after the last note is not part of it');
{
  // The CLI writes its notes with no trailing newline, and the release
  // workflow appends the thank-you with printf '\n%s\n': the paragraph lands
  // on the line right after the final waiting entry.
  const thanks = '**Thanks to the sponsors behind this release:** @a, @b. [Sponsor dario](https://github.com/sponsors/askalf).';
  const md = '# Changelog\n\n## [Unreleased]\n\n## [6.10.3] - 2026-09-22\n\n- **Own.** X.\n';
  for (const [label, entry, key] of [
    ['a one-line entry', '- **Entry A.** Waiting.\n', '- **Entry A.** Waiting.'],
    ['an entry with a further line', '- **Entry B.** Waiting,\n  two lines.\n', '- **Entry B.** Waiting,\ntwo lines.'],
  ]) {
    const notes = composeReleaseNotes(md, '6.10.3', '', [entry]);
    const prevBody = notes + '\n' + thanks + '\n';
    check(`${label}: the body has the paragraph on the line after the entry`, prevBody.includes(entry.trimEnd() + '\n' + thanks));
    const set = alsoInThisBuild(prevBody);
    check(`${label}: alsoInThisBuild reads the entry alone`, set.has(key) && set.size === 1, JSON.stringify([...set]));
    const next = '# Changelog\n\n## [Unreleased]\n\n## [6.10.4] - 2026-09-23\n\n' + entry + '- **Own.** New.\n';
    const nextBody = composeReleaseNotes(next, '6.10.4', prevBody);
    check(`${label}: folded by the next bump, it is not announced again`, !nextBody.includes('Entry') && nextBody.includes('- **Own.** New.'), nextBody);
    const stillWaiting = composeReleaseNotes(next.replace(entry, ''), '6.10.4', prevBody, [entry]);
    check(`${label}: still waiting at the next bump, it is not announced again`, !stillWaiting.includes('Entry') && stillWaiting.includes('- **Own.** New.'), stillWaiting);
  }
  // On the other path, an unindented line after a pending bullet ends it too.
  const loose = '# Changelog\n\n## [Unreleased]\n\n- **Entry A.** Waiting.\nLoose line.\n\n## [6.10.4] - 2026-09-23\n\n- **Own.** New.\n';
  const prevA = composeReleaseNotes(md, '6.10.3', '', ['- **Entry A.** Waiting.\n']) + '\n' + thanks + '\n';
  const looseBody = composeReleaseNotes(loose, '6.10.4', prevA);
  check('a pending bullet followed by an unindented line is still recognised as announced', !looseBody.includes('Entry A') && looseBody.includes('Loose line.'), looseBody);
  const ownLoose = composeReleaseNotes('# Changelog\n\n## [Unreleased]\n\n## [6.10.4] - 2026-09-23\n\n- **Entry A.** Waiting.\nTrailing paragraph.\n', '6.10.4', prevA);
  check('in its own section too: the bullet is left out, the unindented line kept', ownLoose.includes('Trailing paragraph.') && !ownLoose.includes('Entry A'), ownLoose);
}

header('waitingEntries: each entry is read and checked on its own');
{
  const root = mkdtempSync(join(tmpdir(), 'dario-extract-'));
  mkdirSync(join(root, 'changelog.d'));
  writeFileSync(join(root, 'changelog.d', 'a-good.md'), '- **Good.** Ships.\n');
  writeFileSync(join(root, 'changelog.d', 'b-hidden.md'), '- **Hides.** <!-- the rest\n');
  writeFileSync(join(root, 'changelog.d', 'c-good.md'), '- **Also good.** Ships too.\n');
  const warned = [];
  const texts = waitingEntries(join(root, 'changelog.d'), { warn: (m) => warned.push(m) });
  check('a malformed entry (an unclosed HTML comment) is left out and named, its siblings kept',
    texts.length === 2 && texts[0].includes('Good.') && texts[1].includes('Also good.') && warned.length === 1 && warned[0].includes('b-hidden.md') && warned[0].includes('HTML comment'), JSON.stringify({ texts, warned }));
  const warned2 = [];
  const read = (p) => { if (p.endsWith('c-good.md')) throw new Error('EIO: i/o error'); return readFileSync(p, 'utf-8'); };
  const texts2 = waitingEntries(join(root, 'changelog.d'), { warn: (m) => warned2.push(m), read });
  check('a file that cannot be read is left out alone and named',
    texts2.length === 1 && texts2[0].includes('Good.') && warned2.some((m) => m.includes('c-good.md') && m.includes('cannot be read')), JSON.stringify({ texts2, warned2 }));
  check('a missing directory holds none and warns nothing', (() => { const w = []; return waitingEntries(join(root, 'nope'), { warn: (m) => w.push(m) }).length === 0 && w.length === 0; })());
  // Through the CLI, as the release job runs it.
  writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n## [6.10.3] - 2026-09-22\n\n- **Own.** X.\n');
  const r = spawnSync(process.execPath, [join(__dirname, '..', 'scripts', 'extract-release-notes.mjs'), '6.10.3', '--file', 'CHANGELOG.md', '--fragments', 'changelog.d'], { cwd: root, encoding: 'utf8' });
  check('the CLI ships the good entries, leaves out the bad one and names it on stderr',
    r.status === 0 && r.stdout.includes('- **Good.** Ships.') && r.stdout.includes('- **Also good.** Ships too.') && !r.stdout.includes('Hides') && r.stderr.includes('b-hidden.md'), r.stdout + r.stderr);
  rmSync(root, { recursive: true, force: true });
}

header('the CLI: --fragments reads entries as the fold does, and never fails the release');
{
  const script = join(__dirname, '..', 'scripts', 'extract-release-notes.mjs');
  const root = mkdtempSync(join(tmpdir(), 'dario-extract-'));
  const outside = mkdtempSync(join(tmpdir(), 'dario-outside-'));
  writeFileSync(join(outside, 'outside-secret.md'), '- **Outside.** Not ours.\n');
  writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n## [6.10.3] - 2026-09-22\n\n- **Own.** X.\n');
  const run = () => spawnSync(process.execPath, [script, '6.10.3', '--file', 'CHANGELOG.md', '--fragments', 'changelog.d'], { cwd: root, encoding: 'utf8' });
  mkdirSync(join(root, 'changelog.d'));
  writeFileSync(join(root, 'changelog.d', 'README.md'), '# guide\n');
  writeFileSync(join(root, 'changelog.d', 'a.md'), '- **Entry A.** Waiting.\n');
  writeFileSync(join(root, 'changelog.d', 'notes.txt'), '- **Typo.** Misnamed.\n');
  symlinkSync(join(outside, 'outside-secret.md'), join(root, 'changelog.d', 'linked.md'));
  let r = run();
  check('well-named entries ship, the misnamed one and the link are left out and named',
    r.status === 0 && r.stdout.includes('- **Entry A.** Waiting.') && !r.stdout.includes('Typo') && !r.stdout.includes('Outside')
    && r.stderr.includes('notes.txt') && r.stderr.includes('linked.md'), r.stdout + r.stderr);
  rmSync(join(root, 'changelog.d'), { recursive: true, force: true });
  symlinkSync(outside, join(root, 'changelog.d'));
  r = run();
  check('a linked changelog.d is not followed', r.status === 0 && !r.stdout.includes('Outside') && !r.stderr.includes('outside-secret') && r.stderr.includes('symbolic link'), r.stdout + r.stderr);
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
