#!/usr/bin/env node
// Changelog entries that wait in changelog.d/ until a release folds them.
//
// WHY THIS EXISTS. Every pull request that changed src/ added its bullet at
// the top of `## [Unreleased]` in CHANGELOG.md, and every release renamed
// that heading. So each release put every open pull request into conflict on
// CHANGELOG.md, and a pull request in conflict starts none of its
// `pull_request` workflows: on 2026-12-11 and 12 three releases in a day sent
// five contributor PRs back to merge master for one line each. An entry in a
// file of its own conflicts with nothing.
//
// The entry. One file per pull request, directly in changelog.d/, named for
// its branch with each `/` as `-` (`fix/pool-floor` writes
// `changelog.d/fix-pool-floor.md`). The name is an ASCII letter or digit, then
// ASCII letters, digits, `.`, `_` and `-`, then `.md`; README.md is the guide,
// not an entry. The file holds the bullets as CHANGELOG.md lists them: every
// bullet starts a line with `- `, a bullet's further lines are indented by
// two spaces or a tab, and no blank line sits between them. That keeps the
// fold a plain move of lines, so what CI read is what the release prints, and
// no line can open a heading (`## [x.y.z]` is how the release job finds a
// version's notes).
//
// The fold. Every path that turns `## [Unreleased]` into a release heading
// first moves the waiting entries to the top of `## [Unreleased]`, in file
// name order, and deletes their files in the same commit:
// fold-unreleased.mjs, rebake-release-prep.mjs, label-sync.mjs and
// auto-draft-drift-fix.mjs all call foldFragmentFiles. check-changelog.mjs
// fails a version bump that leaves one behind, and extract-release-notes.mjs
// lists any still in the tree a release is built from under "Also in this
// build", as it does for `## [Unreleased]`.
//
// CLI:
//   node scripts/changelog-fragments.mjs fold [CHANGELOG.md]
//     Moves the entries in changelog.d/ next to the file into its
//     `## [Unreleased]` and deletes them. Prints each deleted path.
//     Exit 1 when an entry is malformed (nothing is moved or deleted).
//   node scripts/changelog-fragments.mjs check <file>...
//     Exit 1 when a named entry's name or text breaks the rules above.
import { readFileSync, writeFileSync, readdirSync, existsSync, unlinkSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { pathToFileURL } from 'node:url';

export const FRAGMENT_DIR = 'changelog.d';
export const GUIDE = 'README.md';
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const UNRELEASED = /^## \[Unreleased\][ \t]*$/;

/** Why `path` (repo-relative) cannot be an entry, or null when it can. */
export function fragmentPathProblem(path) {
  const parts = String(path).split('/');
  if (parts.length !== 2 || parts[0] !== FRAGMENT_DIR) return `${path}: an entry sits directly in ${FRAGMENT_DIR}/`;
  if (parts[1] === GUIDE) return null;
  if (!NAME.test(parts[1])) return `${path}: an entry's name is an ASCII letter or digit, then letters, digits, \`.\`, \`_\` or \`-\`, then \`.md\``;
  return null;
}

/** Whether a repo-relative path is an entry (not the guide). */
export function isFragmentPath(path) {
  const parts = String(path).split('/');
  return parts.length === 2 && parts[0] === FRAGMENT_DIR && parts[1] !== GUIDE && NAME.test(parts[1]);
}

/** The entry's lines, without trailing blank lines and with LF endings. */
function entryLines(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines;
}

/** Why `text` cannot be an entry, or null when it can. */
export function fragmentProblem(text) {
  const s = String(text);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) return 'it holds a control character other than tab and line ends';
  if (/<!--/.test(s)) return 'it holds an HTML comment, which would hide what follows it';
  const lines = entryLines(s);
  if (lines.length === 0) return 'it is empty';
  if (!lines[0].startsWith('- ') || lines[0].slice(2).trim() === '') return 'its first line is not a bullet (`- ` and the entry)';
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') return `line ${i + 1} is blank: bullets and their further lines follow each other with no blank line`;
    if (line.startsWith('- ')) {
      if (line.slice(2).trim() === '') return `line ${i + 1} is an empty bullet`;
      continue;
    }
    if (!/^( {2}|\t)\S/.test(line)) return `line ${i + 1} is neither a bullet (\`- \`) nor a further line of one (indented by two spaces or a tab)`;
  }
  return null;
}

/** The number of bullets an entry carries. */
export function fragmentBullets(text) {
  return entryLines(text).filter((l) => l.startsWith('- ')).length;
}

/**
 * The entries waiting in `dir`, in file name order, as { name, text }.
 * A directory that does not exist holds none.
 */
export function readFragments(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name !== GUIDE && NAME.test(d.name))
    .map((d) => d.name)
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf-8') }));
}

/**
 * Move `fragments` to the top of `## [Unreleased]`, in the order given, ahead
 * of what is already there. Lines move as written. Returns the changelog
 * unchanged, with `moved` 0, when there is nothing to move or no
 * `## [Unreleased]` heading to move it under (`unreleased` false then).
 * @returns {{ text: string, moved: number, unreleased: boolean }}
 */
export function foldFragments(changelog, fragments) {
  const eol = changelog.includes('\r\n') ? '\r\n' : '\n';
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const u = lines.findIndex((l) => UNRELEASED.test(l));
  if (u === -1) return { text: changelog, moved: 0, unreleased: false };
  const incoming = fragments.flatMap((f) => entryLines(f.text));
  if (incoming.length === 0) return { text: changelog, moved: 0, unreleased: true };
  let next = u + 1;
  while (next < lines.length && lines[next].trim() === '') next++;
  // What follows: the existing Unreleased list (kept tight under the new
  // bullets), or the next heading (kept a blank line away).
  const tail = lines.slice(next);
  const joinTight = next < lines.length && lines[next].startsWith('- ');
  const out = [...lines.slice(0, u + 1), '', ...incoming, ...(joinTight ? [] : ['']), ...tail];
  return { text: out.join('\n').replace(/\n/g, eol), moved: fragments.length, unreleased: true };
}

/**
 * Fold the entries in the changelog.d/ next to `changelogPath` into it and
 * delete their files. `then`, when given, takes the changelog with the entries
 * under `## [Unreleased]` and returns the text to write (fold-unreleased.mjs
 * moves them on into the release there); it may throw to stop the fold. Throws,
 * changing nothing, when an entry is malformed or the changelog has no
 * `## [Unreleased]` while entries wait.
 * @returns {string[]} the deleted entries' paths, relative to the changelog's directory
 */
export function foldFragmentFiles(changelogPath, then = (text) => text) {
  const root = dirname(changelogPath);
  const dir = join(root, FRAGMENT_DIR);
  const fragments = readFragments(dir);
  if (fragments.length === 0) {
    const before = readFileSync(changelogPath, 'utf-8');
    const after = then(before);
    if (after !== before) writeFileSync(changelogPath, after, 'utf-8');
    return [];
  }
  const bad = fragments
    .map((f) => [f.name, fragmentProblem(f.text)])
    .filter(([, p]) => p !== null);
  if (bad.length) {
    throw new Error(`${FRAGMENT_DIR}/ holds entries the release cannot print as written:\n` +
      bad.map(([n, p]) => `  ${FRAGMENT_DIR}/${n}: ${p}`).join('\n'));
  }
  const before = readFileSync(changelogPath, 'utf-8');
  const { text, unreleased } = foldFragments(before, fragments);
  if (!unreleased) throw new Error(`${basename(changelogPath)} has no \`## [Unreleased]\` heading to fold ${fragments.length} entr${fragments.length === 1 ? 'y' : 'ies'} into`);
  writeFileSync(changelogPath, then(text), 'utf-8');
  const deleted = [];
  for (const f of fragments) {
    unlinkSync(join(dir, f.name));
    deleted.push(`${FRAGMENT_DIR}/${f.name}`);
  }
  return deleted;
}

function runCli(argv) {
  const [cmd, ...rest] = argv.slice(2);
  if (cmd === 'fold') {
    const path = rest[0] ?? 'CHANGELOG.md';
    try {
      const deleted = foldFragmentFiles(path);
      for (const d of deleted) console.log(d);
      console.error(`changelog-fragments: folded ${deleted.length} entr${deleted.length === 1 ? 'y' : 'ies'} into ${path}.`);
      return 0;
    } catch (err) {
      console.error(`changelog-fragments: ${err.message}`);
      return 1;
    }
  }
  if (cmd === 'check') {
    let bad = 0;
    for (const file of rest) {
      const pathProblem = fragmentPathProblem(file);
      if (pathProblem) { console.error(pathProblem); bad++; continue; }
      if (basename(file) === GUIDE) continue;
      const problem = fragmentProblem(readFileSync(file, 'utf-8'));
      if (problem) { console.error(`${file}: ${problem}`); bad++; }
    }
    return bad ? 1 : 0;
  }
  console.error('Usage: changelog-fragments.mjs fold [CHANGELOG.md] | check <file>...');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(runCli(process.argv));
}
