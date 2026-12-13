// Only a release PR may cut a release.
//
// WHY THIS EXISTS. The version bump on master IS the release: the merge fires
// cc-drift-auto-release, which tags, cuts a GitHub Release and publishes to
// npm and GHCR with no further human step (RELEASING.md). dario#1450, a fork
// PR, bumped package.json to 6.12.8 on its own while addressing review (the
// review never asked for it), and merging the fix shipped a release its
// author had decided on. This check first bound such a PR only. Since the
// release train (release-train.yml) every other change merges without a bump
// and waits in changelog.d/ for the daily release PR, so it binds our own
// branches too: dario#2043, a fix on a branch here, bumped 6.29.1 to 6.29.2
// and shipped a release of its own.
//
// Rule: a PR fails when it changes the version in package.json or
// package-lock.json, or adds a release heading (`## [x.y.z] - date`) to
// CHANGELOG.md, unless its head is a release branch in this repository
// (isReleaseBranch): the release train's, a drift bot's, or one made by hand
// on a branch named `release-*`. Any other PR's notes go in changelog.d/ (or
// under `## [Unreleased]`) and the release train ships them. A head on a fork
// is never a release branch, whatever it is named: a fork can name a branch
// anything, and pushing a branch here takes write access. No label escape
// hatch.
//
// Inputs via env so it is trivially runnable by hand:
//   BASE_SHA            what the PR merges into; in CI the merge commit's first
//                       parent (fetched by the workflow), not pull_request.base.sha,
//                       which can be older than a release merged since
//   HEAD_SHA            what to judge; in CI the pull_request merge commit
//   HEAD_REPO           owner/repo the PR head lives in
//   HEAD_REF            the PR's head branch
//   GITHUB_REPOSITORY   owner/repo of this repository
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { sectionsOf, diffFrom, RELEASE } from './check-changelog.mjs';
import { TRAIN_PREFIX } from './release-train.mjs';
import { DRIFT_PREFIXES } from './drift-heal-plan.mjs';

/** The head branches of release PRs: the release train's, the drift bots', and one made by hand. */
export const RELEASE_BRANCH_PREFIXES = [TRAIN_PREFIX, ...DRIFT_PREFIXES, 'release-'];

function fileAt(sha, path) {
  try { return execFileSync('git', ['show', `${sha}:${path}`], { encoding: 'utf-8' }); } catch { return ''; }
}

function jsonAt(sha, path) {
  try { return JSON.parse(fileAt(sha, path)); } catch { return null; }
}

/** True when the PR's head is a release branch (RELEASE_BRANCH_PREFIXES) in this repository. */
export function isReleaseBranch({ headRepo, baseRepo, headRef }) {
  if (!headRepo || !baseRepo || headRepo !== baseRepo) return false;
  const ref = String(headRef ?? '');
  return RELEASE_BRANCH_PREFIXES.some((p) => ref.startsWith(p));
}

/** Release headings present at HEAD that BASE did not have. */
export function newReleaseHeadings(baseText, headText) {
  const base = sectionsOf(baseText);
  return [...sectionsOf(headText).keys()].filter((h) => RELEASE.test(h) && !base.has(h));
}

/**
 * Every release-cutting change between two states of the three files, as
 * human-readable lines. Empty when the PR leaves the release alone.
 */
export function releaseChanges({ basePkg, headPkg, baseLock, headLock, baseLog, headLog }) {
  const out = [];
  if (basePkg?.version !== headPkg?.version) {
    out.push(`package.json version ${basePkg?.version} -> ${headPkg?.version}`);
  }
  if (baseLock?.version !== headLock?.version) {
    out.push(`package-lock.json version ${baseLock?.version} -> ${headLock?.version}`);
  }
  const baseRoot = baseLock?.packages?.['']?.version;
  const headRoot = headLock?.packages?.['']?.version;
  if (baseRoot !== headRoot) {
    out.push(`package-lock.json packages[""].version ${baseRoot} -> ${headRoot}`);
  }
  for (const h of newReleaseHeadings(baseLog, headLog)) out.push(`CHANGELOG.md adds release heading "${h}"`);
  return out;
}

export function main(env = process.env) {
  const base = env.BASE_SHA;
  const head = env.HEAD_SHA || 'HEAD';
  if (!base) {
    console.log('check-release-authority: no BASE_SHA, not a pull_request run, nothing to judge.');
    return 0;
  }
  const pr = { headRepo: env.HEAD_REPO, baseRepo: env.GITHUB_REPOSITORY, headRef: env.HEAD_REF };
  if (isReleaseBranch(pr)) {
    console.log(`check-release-authority: ${pr.headRef} is a release branch in this repository, so it may cut a release.`);
    return 0;
  }

  const from = diffFrom(base, head);
  const changes = releaseChanges({
    basePkg: jsonAt(from, 'package.json'),
    headPkg: jsonAt(head, 'package.json'),
    baseLock: jsonAt(from, 'package-lock.json'),
    headLock: jsonAt(head, 'package-lock.json'),
    baseLog: fileAt(from, 'CHANGELOG.md'),
    headLog: fileAt(head, 'CHANGELOG.md'),
  });
  if (changes.length === 0) {
    console.log('check-release-authority: not a release PR, and no release-cutting change: ok.');
    return 0;
  }

  console.error('FAIL: this PR would cut a release when it merges:');
  for (const c of changes) console.error(`  ${c}`);
  console.error('');
  console.error('Merging a version bump publishes to npm and GHCR with no further step, so only a release PR');
  console.error('carries one: the release train\'s, a drift bot\'s, or one made by hand in this repository on a');
  console.error('branch named release-*. Revert the version in package.json and package-lock.json, and put your');
  console.error('note in changelog.d/<branch>.md (changelog.d/README.md) instead of a new release heading. The');
  console.error('daily release PR ships it (RELEASING.md).');
  return 1;
}

// Run when invoked directly; importable (for the test) without side effects.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
