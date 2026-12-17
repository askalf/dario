// A PR that changes shipping code must say so in CHANGELOG.md.
//
// WHY THIS EXISTS. v6.0.22 (2026-09-05) shipped six codex changes and the
// release notes listed two: four PRs touched src/ and never added a bullet,
// so the generated GitHub Release under-reported what users were getting.
// The convention ("land changes under ## [Unreleased]") was written down in
// CHANGELOG.md's header and in the PR template, and four of six PRs skipped
// it anyway — advice is not a gate. This is the gate.
//
// Rule: if the PR diff touches anything under src/, the PR must add a note:
// a new entry file in changelog.d/ (scripts/changelog-fragments.mjs), or a
// bullet in CHANGELOG.md that BASE did not have, either under
// `## [Unreleased]` or under a release heading that did not exist at BASE
// (a version-bump PR renames Unreleased to the new version and files its
// bullets there). Merely touching the file is not enough — fixing a typo in
// an old entry, or deleting text, does not describe the change (review
// finding on #1217). Escape hatch: the `no-changelog` label, for refactors
// and test-only shuffles that genuinely change nothing a user can observe.
//
// The entry file is the way to add one: it conflicts with nothing, while a
// bullet in CHANGELOG.md conflicts with every release that merges before the
// PR does. Every entry file a PR adds or changes must read as one
// (fragmentProblem), src/ or not, so the fold that moves it at release time
// never meets one it cannot print. The notes already waiting at BASE, in
// `## [Unreleased]` and in changelog.d/, are the baseline: moving a note
// (renaming its entry, or a bump folding it into the release) adds none.
//
// Runs on pull_request only (a push to master has no diff base to judge).
// Inputs via env so it is trivially runnable by hand:
//   BASE_SHA  what the PR merges into; in CI the merge commit's first parent
//             (fetched by the workflow), not pull_request.base.sha, which
//             can be older than a release merged since
//   HEAD_SHA  what to judge — in CI the pull_request MERGE commit Actions
//             checked out (github.sha), so the diff is "base with this PR
//             applied", never a stale head against a moved base
//   PR_LABELS comma-separated label names (may be empty)
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { FRAGMENT_DIR, RELEASE_HEADING, fragmentPathProblem, fragmentProblem, isFragmentPath } from './changelog-fragments.mjs';

const CHANGELOG = 'CHANGELOG.md';
const UNRELEASED = /^## \[unreleased\]/i;
/** A release heading as this repo writes them: `## [6.0.23] - 2026-09-05`. Only
 *  these (when new at HEAD) count as a place to file release notes — an
 *  arbitrary new `## Notes` heading is not a release section (review on #1217). */
export const RELEASE = RELEASE_HEADING;
const HEADING = /^## /;
const BULLET = /^- /;

function git(args) {
  return execFileSync('git', args, { encoding: 'utf-8' });
}

/** Read a file at a commit; '' when it does not exist there. */
function fileAt(sha, path) {
  // stderr piped: a path missing at a commit is an expected '' here, not noise.
  try { return execFileSync('git', ['show', `${sha}:${path}`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch { return ''; }
}

/**
 * The bullets of a text by section: heading (null before the first) → set of
 * bullets, each the whole bullet with its further lines (every line trimmed,
 * joined by `\n`). A further line is an indented line straight after the
 * bullet; a blank line, another bullet or any other line ends it. Two bullets
 * that open with the same line and go on differently are two bullets.
 */
function bulletsBySection(text) {
  const out = new Map([[null, new Set()]]);
  let current = null;
  let bullet = null;
  const end = () => { if (bullet !== null) out.get(current).add(bullet.join('\n')); bullet = null; };
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (HEADING.test(line)) {
      end();
      current = line.trim();
      if (!out.has(current)) out.set(current, new Set());
      continue;
    }
    if (BULLET.test(line)) { end(); bullet = [line.trim()]; continue; }
    if (bullet !== null && /^\s+\S/.test(line)) { bullet.push(line.trim()); continue; }
    end();
  }
  end();
  return out;
}

/**
 * Section heading → set of bullets, each with its further lines (see
 * bulletsBySection). Exported for the unit test.
 */
export function sectionsOf(text) {
  const out = bulletsBySection(text);
  out.delete(null);
  return out;
}

/** The bullets an entry's text lists, each with its further lines, once each. */
function entryBullets(text) {
  return bulletsBySection(text).get(null);
}

/**
 * Bullets present at HEAD that BASE lacked, counting only places a PR is
 * allowed to write release notes into: `## [Unreleased]`, a RELEASE heading
 * (`## [x.y.z] - date`) that is new at HEAD (the version a bump PR just cut),
 * or an entry file in changelog.d/. A bullet added to an OLD release's section
 * is a history edit, and a bullet under some other new heading (`## Notes`) is
 * not a release note at all. `baseEntries` and `headEntries` are the texts of
 * the changelog.d/ entries at each commit: the ones waiting at BASE are notes
 * already pending, like BASE's `## [Unreleased]`, so an entry renamed, or
 * folded into the release a bump cuts, adds nothing. Each side is one set of
 * distinct bullets (sectionsOf: a bullet with its further lines) across all
 * of its places, so a bullet counts once wherever it sits and however many
 * times it is listed, and the two sides are counted alike.
 */
export function newReleaseNoteBullets(baseText, headText, baseEntries = [], headEntries = []) {
  const base = sectionsOf(baseText);
  const head = sectionsOf(headText);
  // Every note pending at BASE: what its Unreleased lists, and its entries.
  const pending = new Set();
  for (const [h, bullets] of base) if (UNRELEASED.test(h)) for (const b of bullets) pending.add(b);
  for (const t of baseEntries) for (const b of entryBullets(t)) pending.add(b);
  // Every bullet at HEAD in a place this PR may write release notes into.
  const eligible = new Set();
  for (const [h, bullets] of head) {
    const writable = UNRELEASED.test(h) || (RELEASE.test(h) && !base.has(h));
    if (!writable) continue;
    for (const b of bullets) eligible.add(b);
  }
  for (const t of headEntries) for (const b of entryBullets(t)) eligible.add(b);
  // The gate is a COUNT, not a string comparison (third review on #1217):
  // rewording an existing Unreleased bullet changes its text without adding a
  // note, and by text alone that reads as "new". A bump PR that only MOVES the
  // pending bullets under the freshly cut heading keeps the count equal too,
  // and so does renaming an entry, so they add nothing, while a bump that
  // carries its own bullet grows it.
  if (eligible.size <= pending.size) return [];
  // The ones that are textually new, for the log line.
  return [...eligible].filter((b) => !pending.has(b));
}

/**
 * The commit to diff FROM. The PR's own changes are HEAD relative to the point
 * it forked from base, not relative to base's CURRENT tip: with a two-dot diff
 * against the tip, an unrelated src/ commit merged after the fork shows up in
 * reverse and fails a docs-only PR (third review on #1217). Prefer the merge
 * base; in CI HEAD is the pull_request MERGE commit (github.sha) whose first
 * parent is base, so falling back to base itself is exact there too.
 */
export function diffFrom(base, head) {
  try { return git(['merge-base', base, head]).trim() || base; } catch { return base; }
}

/** How many lines of notes sit under `## [Unreleased]`, `### ` headings apart. */
export function unreleasedLines(text) {
  let pending = 0;
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (HEADING.test(line)) { current = line.trim(); continue; }
    if (current !== null && UNRELEASED.test(current) && line.trim() !== '' && !/^### /.test(line)) pending++;
  }
  return pending;
}

/**
 * What stops a version-bump PR's release notes from being whole, as
 * human-readable lines; empty when they are. The bump is the release and its
 * GitHub Release body is the new version's section, so at HEAD:
 *   - `## [Unreleased]` holds nothing: a bullet left there ships its code in
 *     this release and its note in none (fold-unreleased.mjs moves it);
 *   - changelog.d/ holds no entry, for the same reason (`waiting` lists the
 *     ones there; fold-unreleased.mjs folds them too);
 *   - the new version has a section with at least one bullet, or the release
 *     publishes with "(no changelog section found for this version)".
 */
export function releaseNoteProblems(headText, version, waiting = []) {
  const problems = [];
  const sections = sectionsOf(headText);
  const pending = unreleasedLines(headText);
  let own = null;
  for (const [h, bullets] of sections) {
    if (RELEASE.test(h) && h.startsWith(`## [${version}]`)) { own = bullets; break; }
  }
  if (pending > 0) {
    problems.push(`\`## [Unreleased]\` still holds ${pending} line(s) of notes. This release ships that code but its notes would sit in no release. Run \`node scripts/fold-unreleased.mjs\` to move them into ## [${version}].`);
  }
  if (waiting.length > 0) {
    problems.push(`${FRAGMENT_DIR}/ still holds ${waiting.length} entr${waiting.length === 1 ? 'y' : 'ies'} (${waiting.join(', ')}). This release ships that code but those notes would sit in no release. Run \`node scripts/fold-unreleased.mjs\` to move them into ## [${version}].`);
  }
  if (own === null) problems.push(`no \`## [${version}] - YYYY-MM-DD\` section for the version package.json now carries.`);
  else if (own.size === 0 && pending === 0 && waiting.length === 0) problems.push(`\`## [${version}]\` has no bullets, so the release would publish with no notes.`);
  return problems;
}

/** A git file mode for a regular file (not a link or a submodule). */
const REGULAR = /^100(?:644|755)$/;

/**
 * The entry files in changelog.d/ at a commit, by name: regular files with an
 * entry's name. Read with -z, so git quotes no name.
 */
export function fragmentsAt(sha) {
  let out;
  try { out = execFileSync('git', ['ls-tree', '-z', `${sha}:${FRAGMENT_DIR}`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch { return []; }
  const names = [];
  for (const rec of out.split('\0')) {
    // `<mode> <type> <object>\t<name>`
    const tab = rec.indexOf('\t');
    if (tab === -1) continue;
    const [mode, type] = rec.slice(0, tab).split(' ');
    const name = rec.slice(tab + 1);
    if (type === 'blob' && REGULAR.test(mode) && isFragmentPath(`${FRAGMENT_DIR}/${name}`)) names.push(name);
  }
  return names;
}

/**
 * Parse `git diff -z --raw` output into { status, mode, path } records, one
 * per file, `path` being where the file is at HEAD (a rename's or copy's
 * destination) and `mode` its mode there. With -z git quotes no path, so a
 * name with a space or a non-ASCII byte reads as written. Exported for the
 * unit test.
 */
export function parseRawZ(raw) {
  const tokens = String(raw).split('\0');
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!t.startsWith(':')) continue;
    // `:<old mode> <new mode> <old sha> <new sha> <status>`, then one path,
    // or two (from, to) for a rename or copy.
    const [, mode, , , status] = t.slice(1).split(' ');
    const two = /^[RC]/.test(status);
    const path = tokens[i + (two ? 2 : 1)];
    i += two ? 2 : 1;
    if (path === undefined) break;
    out.push({ status, mode, path });
  }
  return out;
}

/**
 * The problems with the entry files a PR adds or changes, and the entry files
 * it adds or changes. `changes` is parseRawZ's records; `read` returns a
 * path's text at HEAD. Whether they add a note is newReleaseNoteBullets's
 * call, which counts them against what was already waiting. Exported for the
 * unit test.
 */
export function fragmentChanges(changes, read) {
  const problems = [];
  const files = [];
  for (const { status, mode, path } of changes) {
    if (!status || status.startsWith('D')) continue;
    // changelog.d itself turned into a file or a link: nothing in it is read.
    if (path === FRAGMENT_DIR) { problems.push(`${FRAGMENT_DIR} is not a directory: it holds the entries, and the fold does not follow a link`); continue; }
    if (!path.startsWith(`${FRAGMENT_DIR}/`)) continue;
    const pathProblem = fragmentPathProblem(path);
    if (pathProblem) { problems.push(pathProblem); continue; }
    if (!REGULAR.test(mode)) { problems.push(`${path}: ${FRAGMENT_DIR}/ holds regular files only (not a link or a submodule)`); continue; }
    if (!isFragmentPath(path)) continue;
    const problem = fragmentProblem(read(path));
    if (problem) { problems.push(`${path}: ${problem}`); continue; }
    files.push(path);
  }
  return { problems, files };
}

function versionAt(sha) {
  try { return JSON.parse(fileAt(sha, 'package.json')).version ?? null; } catch { return null; }
}

export function main(env = process.env) {
  const base = env.BASE_SHA;
  const head = env.HEAD_SHA || 'HEAD';
  const labels = (env.PR_LABELS || '').split(',').map((s) => s.trim()).filter(Boolean);

  if (!base) {
    console.log('check-changelog: no BASE_SHA — not a pull_request run, nothing to judge.');
    return 0;
  }
  // A version bump is a release whatever else the PR touches, and the label
  // below is for refactors that change nothing a user sees, so this runs
  // first and nothing skips it.
  const from = diffFrom(base, head);
  const headVersion = versionAt(head);
  if (headVersion !== null && headVersion !== versionAt(from)) {
    const problems = releaseNoteProblems(fileAt(head, CHANGELOG), headVersion, fragmentsAt(head));
    if (problems.length > 0) {
      console.error(`FAIL: this PR releases ${headVersion} without all of its notes:`);
      for (const p of problems) console.error(`  ${p}`);
      return 1;
    }
    console.log(`check-changelog: releases ${headVersion}; \`## [Unreleased]\` and ${FRAGMENT_DIR}/ are empty and its section has notes: ok.`);
  }

  // An entry file must read as one whatever else the PR does or is labelled:
  // the release folds it as written.
  const entries = fragmentChanges(parseRawZ(git(['diff', '-z', '--raw', from, head])), (p) => fileAt(head, p));
  if (entries.problems.length > 0) {
    console.error(`FAIL: ${entries.problems.length} ${FRAGMENT_DIR}/ entr${entries.problems.length === 1 ? 'y' : 'ies'} the release could not print as written:`);
    for (const p of entries.problems) console.error(`  ${p}`);
    console.error('');
    console.error(`An entry is the bullets CHANGELOG.md would list: each starts a line with \`- \`, further lines are indented by two spaces, no blank lines (${FRAGMENT_DIR}/README.md).`);
    return 1;
  }

  if (labels.includes('no-changelog')) {
    console.log('check-changelog: `no-changelog` label present — skipped by request.');
    return 0;
  }

  const files = git(['diff', '-z', '--name-only', from, head]).split('\0').filter(Boolean);
  const shipping = files.filter((f) => f.startsWith('src/'));
  if (shipping.length === 0) {
    console.log('check-changelog: no src/ changes — nothing to record.');
    return 0;
  }

  const touched = files.includes(CHANGELOG) || files.some((f) => f.startsWith(`${FRAGMENT_DIR}/`));
  const entriesAt = (sha) => fragmentsAt(sha).map((n) => fileAt(sha, `${FRAGMENT_DIR}/${n}`));
  const added = touched
    ? newReleaseNoteBullets(fileAt(from, CHANGELOG), fileAt(head, CHANGELOG), entriesAt(from), entriesAt(head))
    : [];
  if (added.length > 0) {
    console.log(`check-changelog: ${shipping.length} src/ file(s) changed; ${added.length} new release-note bullet(s) found${entries.files.length ? ` (${FRAGMENT_DIR} entries changed: ${entries.files.join(', ')})` : ''}: ok.`);
    for (const b of added) console.log(`  ${b.split('\n')[0].slice(0, 100)}`);
    return 0;
  }

  console.error(`FAIL: ${shipping.length} shipping file(s) changed with no new changelog entry:`);
  for (const f of shipping) console.error(`  ${f}`);
  console.error('');
  if (touched) {
    console.error(`CHANGELOG.md or ${FRAGMENT_DIR}/ was edited, but no note was added to the ones already waiting.`);
    console.error('Editing an older entry, renaming an entry, or folding the entries other PRs left does not describe this change.');
  }
  console.error(`Add ${FRAGMENT_DIR}/<branch>.md holding a bullet that describes the user-visible change`);
  console.error(`(${FRAGMENT_DIR}/README.md), or apply the \`no-changelog\` label if there genuinely is none`);
  console.error('(pure refactor, test-only). A bullet under `## [Unreleased]` in CHANGELOG.md still counts,');
  console.error('but it conflicts with every release that merges before this PR does.');
  return 1;
}

// Run when invoked directly; importable (for the test) without side effects.
// Compared as URLs, not by basename — the unit test file shares this name.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
