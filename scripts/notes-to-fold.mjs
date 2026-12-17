#!/usr/bin/env node
// The notes a release PR would leave behind, when fold-unreleased.mjs can move them into its release.
//
// WHY THIS EXISTS. drift-pr-heal.yml picks its PRs by merge state (in conflict, or behind the base)
// and folds the notes after it merges the base in. The merge sweep also merges the base into an
// approved PR that is only behind, and folds nothing. That PR is up to date, so its merge state says
// nothing, and check-changelog.mjs fails it on the notes the merge brought in. The heal asks this
// script about the PRs whose merge state does not pick them.
//
// The notes are the ones check-changelog.mjs fails a version bump on: lines under `## [Unreleased]`
// (`### ` headings apart) and entries in changelog.d/.
//
// They are named only when the fold would move them into a release that is this PR's own: the release
// heading right below `## [Unreleased]` is the one for the version its package.json carries, and the
// base's changelog has no heading for that version. The fold writes under that top heading whatever
// it is, and a heading the base already has is a release that may be published.
//
// Usage: node scripts/notes-to-fold.mjs <base> <commit>
//   Prints what would be left behind, on one line, or nothing.
// Exit 1 = the version or the changelog could not be read at one of the two commits.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { FRAGMENT_DIR } from './changelog-fragments.mjs';
import { fragmentsAt, sectionsOf, unreleasedLines } from './check-changelog.mjs';
import { foldUnreleased } from './fold-unreleased.mjs';

/**
 * What the release of `version` would leave behind, or '' when it leaves nothing or the fold would
 * not write into that release. `waiting` lists the entries in changelog.d/ at the PR's commit.
 */
export function notesToFold(version, changelog, waiting, baseChangelog) {
  const own = `## [${version}]`;
  const { release } = foldUnreleased(changelog);
  if (release === null || !release.startsWith(own)) return '';
  if ([...sectionsOf(baseChangelog).keys()].some((h) => h.startsWith(own))) return '';
  const lines = unreleasedLines(changelog);
  return [
    ...(lines > 0 ? [`${lines} line(s) under ## [Unreleased]`] : []),
    ...waiting.map((name) => `${FRAGMENT_DIR}/${name}`),
  ].join(', ');
}

const read = (commit, path) => execFileSync('git', ['show', `${commit}:${path}`], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, commit] = process.argv.slice(2);
  try {
    if (!base || !commit) throw new Error('usage: notes-to-fold.mjs <base> <commit>');
    const { version } = JSON.parse(read(commit, 'package.json'));
    if (typeof version !== 'string' || version === '') throw new Error(`no version in package.json at ${commit}`);
    const left = notesToFold(version, read(commit, 'CHANGELOG.md'), fragmentsAt(commit), read(base, 'CHANGELOG.md'));
    if (left !== '') console.log(left);
  } catch (err) {
    console.error(`notes-to-fold: ${err.message}`);
    process.exit(1);
  }
}
