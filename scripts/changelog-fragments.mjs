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
// fold-unreleased.mjs, release-train.mjs, rebake-release-prep.mjs,
// label-sync.mjs and auto-draft-drift-fix.mjs. Each plans the fold (planFragmentFold: read and
// check every entry, compute the new changelog) before it writes anything,
// so one bad entry leaves the release files as they were, then applies it
// (applyFragmentFold: write the changelog, then delete the files).
// check-changelog.mjs fails a version bump that leaves one behind, and
// extract-release-notes.mjs lists any still in the tree a release is built
// from under "Also in this build", as it does for `## [Unreleased]`.
//
// A minor release. An entry named `<name>.minor.md` (MINOR_SUFFIX) asks for
// one: release-train.mjs, rebake-release-prep.mjs, label-sync.mjs and
// auto-draft-drift-fix.mjs bump the minor number when such an entry is among
// those they fold (releaseLevel), and otherwise the patch number (the train
// also cuts a minor when it is run with --level minor).
// fold-unreleased.mjs folds it into the release in flight and leaves that
// release's version as it is.
//
// Staying in the checkout. changelog.d/ is read only when it is a real
// directory (lstat, so a symlink is refused, never followed), and each file
// in it only when it is a regular file: a fork could otherwise point the
// directory or an entry elsewhere on the runner, and the fold deletes what it
// read. Anything there but the guide and well-named entries stops the fold,
// so a mistyped name is never left behind while the fold reports success.
//
// A retry. The changelog is written before the files are deleted, so a fold
// cut off between the two leaves entries whose text is already in the
// changelog. A retry recognises an entry whose lines already stand together
// in `## [Unreleased]` (and, for fold-unreleased.mjs, in the release in
// flight just below it) as folded: it deletes the file and does not add the
// lines twice.
//
// CLI:
//   node scripts/changelog-fragments.mjs fold [CHANGELOG.md]
//     Moves the entries in changelog.d/ next to the file into its
//     `## [Unreleased]` and deletes them. Prints each deleted path.
//     Exit 1, moving and deleting nothing, when changelog.d/ holds anything
//     but the guide and well-formed entries.
//   node scripts/changelog-fragments.mjs check <file>...
//     Exit 1 when a named entry's name or text breaks the rules above.
import { readFileSync, writeFileSync, readdirSync, lstatSync, unlinkSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { pathToFileURL } from 'node:url';

export const FRAGMENT_DIR = 'changelog.d';
export const GUIDE = 'README.md';
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const UNRELEASED = /^## \[Unreleased\][ \t]*$/;
/** A release heading as this repo writes them: `## [6.0.23] - 2026-09-05`. */
export const RELEASE_HEADING = /^## \[\d+\.\d+\.\d+\](?:\s+-\s+\d{4}-\d{2}-\d{2})?$/;
/** The end of the name of an entry that asks for a minor release: `changelog.d/<name>.minor.md`. */
export const MINOR_SUFFIX = '.minor.md';

/**
 * The level of the release that ships these entries: `minor` when one of them is named with
 * MINOR_SUFFIX, else `patch`. `paths` are entry names or paths, as a fold plan's `deletions`.
 */
export function releaseLevel(paths) {
  return paths.some((p) => String(p).endsWith(MINOR_SUFFIX)) ? 'minor' : 'patch';
}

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
/** A further line of a bullet: indented, and not blank. */
export const CONTINUATION = /^[ \t]+\S/;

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
  // A CR on its own ends a line for Markdown but not for this check, so the
  // lines after it would go unread.
  if (/\r(?!\n)/.test(s)) return 'it holds a carriage return that does not end a line (CR LF and LF are the line ends)';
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
 * What `dir` holds, read without following a link: { entries, problems }.
 * `entries` are the well-named regular files in file name order; `problems`
 * names everything else that is there (a symlinked or non-directory
 * changelog.d, a subdirectory, a link, a name that breaks the rule), and
 * nothing in a directory refused as a whole is listed. A directory that does
 * not exist holds nothing and is no problem.
 */
export function listFragmentDir(dir) {
  let st;
  try { st = lstatSync(dir); } catch (err) {
    if (err && err.code === 'ENOENT') return { entries: [], problems: [] };
    throw err;
  }
  if (st.isSymbolicLink()) return { entries: [], problems: [`${FRAGMENT_DIR} is a symbolic link; it must be a directory in the checkout (not followed)`] };
  if (!st.isDirectory()) return { entries: [], problems: [`${FRAGMENT_DIR} is not a directory`] };
  const entries = [];
  const problems = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${FRAGMENT_DIR}/${d.name}`;
    // A Dirent describes the child itself: a link reads as a link, not as
    // what it points to.
    if (!d.isFile()) { problems.push(`${rel}: ${FRAGMENT_DIR}/ holds regular files only`); continue; }
    if (d.name === GUIDE) continue;
    const pathProblem = fragmentPathProblem(rel);
    if (pathProblem) { problems.push(pathProblem); continue; }
    entries.push(d.name);
  }
  entries.sort();
  return { entries, problems };
}

/**
 * The entries waiting in `dir`, in file name order, as { name, text }.
 * Throws when the directory holds anything else (listFragmentDir), so no
 * caller folds some entries and leaves another behind. A directory that does
 * not exist holds none.
 */
export function readFragments(dir) {
  const { entries, problems } = listFragmentDir(dir);
  if (problems.length) throw new Error(`${FRAGMENT_DIR}/ holds what the fold will not read:\n` + problems.map((p) => `  ${p}`).join('\n'));
  return entries.map((name) => ({ name, text: readFileSync(join(dir, name), 'utf-8') }));
}

/**
 * Move `fragments` to the top of `## [Unreleased]`, in the order given, ahead
 * of what is already there. Lines move as written. An entry whose lines
 * already stand together in `## [Unreleased]` (with `inFlight`, also in the
 * release section below it), ending where a bullet ends, is named in
 * `already` and not moved again: a fold cut off before its deletes is
 * finished by a retry, not doubled. Lines followed there by a further
 * (indented) line are the start of a longer bullet, not the entry.
 * Returns the changelog unchanged, with `moved` 0, when there is nothing to
 * move or no `## [Unreleased]` heading to move it under (`unreleased` false
 * then).
 * @returns {{ text: string, moved: number, unreleased: boolean, already: string[] }}
 */
export function foldFragments(changelog, fragments, { inFlight = false } = {}) {
  const eol = changelog.includes('\r\n') ? '\r\n' : '\n';
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const u = lines.findIndex((l) => UNRELEASED.test(l));
  if (u === -1) return { text: changelog, moved: 0, unreleased: false, already: [] };
  // Where a fold cut off before its deletes left the entries: Unreleased,
  // and with inFlight the release section just below it.
  let stop = u + 1;
  while (stop < lines.length && !/^## /.test(lines[stop])) stop++;
  if (inFlight && stop < lines.length && RELEASE_HEADING.test(lines[stop].trim())) {
    stop++;
    while (stop < lines.length && !/^## /.test(lines[stop])) stop++;
  }
  const region = lines.slice(u + 1, stop);
  // An entry is there only when its lines stand together and end where a
  // bullet ends: a line indented after them continues the last bullet, so
  // that bullet is a different, longer note.
  const standsWhole = (block) => {
    for (let i = 0; i + block.length <= region.length; i++) {
      if (!block.every((l, k) => region[i + k] === l)) continue;
      if (!CONTINUATION.test(region[i + block.length] ?? '')) return true;
    }
    return false;
  };
  const already = [];
  const toMove = [];
  for (const f of fragments) {
    const block = entryLines(f.text);
    if (block.length && standsWhole(block)) already.push(f.name);
    else toMove.push(f);
  }
  const incoming = toMove.flatMap((f) => entryLines(f.text));
  if (incoming.length === 0) return { text: changelog, moved: 0, unreleased: true, already };
  let next = u + 1;
  while (next < lines.length && lines[next].trim() === '') next++;
  // What follows: the existing Unreleased list (kept tight under the new
  // bullets), or the next heading (kept a blank line away).
  const tail = lines.slice(next);
  const joinTight = next < lines.length && lines[next].startsWith('- ');
  const out = [...lines.slice(0, u + 1), '', ...incoming, ...(joinTight ? [] : ['']), ...tail];
  return { text: out.join('\n').replace(/\n/g, eol), moved: toMove.length, unreleased: true, already };
}

/**
 * Read and check every entry in the changelog.d/ next to `changelogPath` and
 * compute the changelog with them folded under `## [Unreleased]`, writing
 * nothing. Throws when the directory holds anything the fold will not read,
 * when an entry breaks the rule, when entries wait and the changelog has no
 * `## [Unreleased]`, or when the changelog cannot be read. A release-prep
 * script plans before it writes any release file, so a refusal leaves them
 * all as they were. `missingOk` reads a missing changelog as empty (the
 * drift draft opens its PR without a changelog entry then); a waiting entry
 * still has nowhere to go, so the fold refuses.
 * @returns {{ path: string, before: string, text: string, deletions: string[], moved: number, already: string[] }}
 */
export function planFragmentFold(changelogPath, { inFlight = false, missingOk = false } = {}) {
  const dir = join(dirname(changelogPath), FRAGMENT_DIR);
  const fragments = readFragments(dir);
  let before;
  try { before = readFileSync(changelogPath, 'utf-8'); } catch (err) {
    if (!(missingOk && err && err.code === 'ENOENT')) throw err;
    before = '';
  }
  const plan = { path: changelogPath, before, text: before, deletions: [], moved: 0, already: [] };
  if (fragments.length === 0) return plan;
  const bad = fragments
    .map((f) => [f.name, fragmentProblem(f.text)])
    .filter(([, p]) => p !== null);
  if (bad.length) {
    throw new Error(`${FRAGMENT_DIR}/ holds entries the release cannot print as written:\n` +
      bad.map(([n, p]) => `  ${FRAGMENT_DIR}/${n}: ${p}`).join('\n'));
  }
  const { text, unreleased, moved, already } = foldFragments(before, fragments, { inFlight });
  if (!unreleased) throw new Error(`${basename(changelogPath)} has no \`## [Unreleased]\` heading to fold ${fragments.length} entr${fragments.length === 1 ? 'y' : 'ies'} into`);
  return { ...plan, text, moved, already, deletions: fragments.map((f) => `${FRAGMENT_DIR}/${f.name}`) };
}

/**
 * Carry out a plan: write `finalText` (the plan's text, or what the caller
 * made of it) to the changelog when it changed, then delete the entry files.
 * The write comes first: cut off between the two, the entries are in the
 * changelog and a retry recognises them (foldFragments `already`).
 * @returns {string[]} the deleted entries' paths, relative to the changelog's directory
 */
export function applyFragmentFold(plan, finalText = plan.text) {
  if (finalText !== plan.before) writeFileSync(plan.path, finalText, 'utf-8');
  const root = dirname(plan.path);
  for (const d of plan.deletions) unlinkSync(join(root, d));
  return plan.deletions;
}

/**
 * Plan and apply in one step. `then`, when given, takes the planned changelog
 * and returns the text to write (fold-unreleased.mjs moves the entries on
 * into the release there); it may throw to stop the fold before anything is
 * written.
 * @returns {string[]} the deleted entries' paths
 */
export function foldFragmentFiles(changelogPath, then = (text) => text, opts = {}) {
  const plan = planFragmentFold(changelogPath, opts);
  return applyFragmentFold(plan, then(plan.text));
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
