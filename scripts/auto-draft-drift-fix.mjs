#!/usr/bin/env node
/**
 * Auto-draft a drift-fix PR from a check-cc-drift.mjs report.
 *
 * Watcher arc, part 3. When scripts/check-cc-drift.mjs flags drift that
 * is a known one-line constant change (currently: the `compat.range`
 * medium-severity item that says "bump SUPPORTED_CC_RANGE.maxTested"),
 * this script applies the patch locally and emits metadata the calling
 * workflow uses to open a ready (non-draft) PR with auto-merge enabled.
 * On green CI it merges and releases itself with zero maintainer action;
 * a human only intervenes if a required check fails. (master requires no
 * review, so no approval gates the auto-merge.)
 *
 * Out of scope for this file (and intentionally so — these need human
 * judgment):
 *   - Version bumps in package.json (release-prep step, not patch-step)
 *   - Template re-capture (template.version drift). Handled autonomously
 *     by cc-drift-template-watch.yml — live capture + scrub + auto-rebake
 *     PR on the self-hosted runner every 30 min. Out of scope for THIS
 *     file, but no longer a manual step.
 *   - Scope rotations (scope literal missing from binary, or authorize
 *     probe rejected). Needs cross-checking with CC's active scope
 *     array, not automatable reliably.
 *   - authorizeUrl / clientId / tokenUrl changes. These are rare and
 *     security-sensitive; a misread of the drift report here could
 *     point dario at an attacker's endpoint. Kept manual.
 *
 * Output is JSON on stdout:
 *   {
 *     "fixed": bool,
 *     "branchName": string?,
 *     "prTitle": string?,
 *     "prBody": string?,
 *     "changedFiles": string[],
 *     "reason": string          // why we fixed / didn't fix
 *   }
 *
 * Exit codes: always 0 on nominal operation (drift or no-drift). Non-
 * zero only for infrastructure failures (can't read the report, patch
 * target not found). The `fixed` field is the signal the workflow keys
 * on, not the exit code.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isOlderThan,
  syncLockfileVersion,
  appendUnreleased,
  bumpPackageJsonVersion,
  promoteUnreleased,
  buildPrBody,
  addPinnedVersion,
  bumpTemplateLabels,
  labelNote,
  rangeBullet,
} from './_drift-patch-helpers.mjs';
import { patchMaxTested } from './_max-tested-source.mjs';
import { compareRelease } from './_cc-release.mjs';
import { planFragmentFold, applyFragmentFold, releaseLevel } from './changelog-fragments.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');

const REPORT_PATH = process.argv[2] ?? 'drift-report.json';

function emit(result) {
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

let report;
try {
  report = JSON.parse(readFileSync(REPORT_PATH, 'utf-8'));
} catch (err) {
  emit({
    fixed: false,
    changedFiles: [],
    reason: `could not read ${REPORT_PATH}: ${(err instanceof Error ? err.message : String(err))}`,
  });
  process.exit(1);
}

if (!report.drift || !Array.isArray(report.items) || report.items.length === 0) {
  emit({ fixed: false, changedFiles: [], reason: 'drift report has no items to fix' });
  process.exit(0);
}

const ccVersion = typeof report.ccVersion === 'string' ? report.ccVersion : null;
const pinnedMaxTested = report?.pinned?.maxTested;
if (!ccVersion) {
  emit({ fixed: false, changedFiles: [], reason: 'report is missing ccVersion' });
  process.exit(0);
}

// Which item are we handling? For v1 only `compat.range` — the
// maxTested bump. Future items get an if-chain here with their own
// patch routines.
const compatItem = report.items.find(
  (i) => i && typeof i === 'object' && i.category === 'compat.range',
);
if (!compatItem) {
  emit({
    fixed: false,
    changedFiles: [],
    reason:
      'no auto-fixable drift item in report. Found: ' +
      report.items.map((i) => i.category).join(', '),
  });
  process.exit(0);
}

// Sanity-check the drift direction. We only auto-fix when the pinned
// maxTested is OLDER than the observed ccVersion — bumping forward.
// If somehow the pinned is AHEAD, that's a different issue (a bad
// release) and shouldn't be auto-patched.
if (pinnedMaxTested && !isOlderThan(pinnedMaxTested, ccVersion)) {
  emit({
    fixed: false,
    changedFiles: [],
    reason: `pinned maxTested v${pinnedMaxTested} is not older than ccVersion v${ccVersion}; skipping auto-fix`,
  });
  process.exit(0);
}

// Apply the patch: bump SUPPORTED_CC_RANGE.maxTested in
// src/live-fingerprint.ts. The target line is a trivial constant
// assignment; we match on the surrounding labeled property name +
// old version to avoid misfiring if someone adds a second maxTested
// reference elsewhere.
const targetFile = 'src/live-fingerprint.ts';
const absPath = join(repoRoot, targetFile);
let source;
try {
  source = readFileSync(absPath, 'utf-8');
} catch (err) {
  emit({
    fixed: false,
    changedFiles: [],
    reason: `could not read ${targetFile}: ${(err instanceof Error ? err.message : String(err))}`,
  });
  process.exit(1);
}

// Canonical patch shape: `maxTested: 'X.Y.Z'` inside SUPPORTED_CC_RANGE.
// Anchor on the property name; accept either quote style.
const { patched, before, after } = patchMaxTested(source, pinnedMaxTested, ccVersion);
if (!patched) {
  emit({
    fixed: false,
    changedFiles: [],
    reason:
      `could not locate a maxTested: '${pinnedMaxTested}' line in ${targetFile}. ` +
      `The file shape may have drifted from what this script expects; falling back to manual patch.`,
  });
  process.exit(0);
}

// Entries waiting in changelog.d/ ship in this release. Read and check them,
// and compute the changelog with them folded under `## [Unreleased]`, before
// any file is written: one the fold refuses stops the draft with the tree as
// it was (a release that drops a note is worse than none).
const changelogPath = join(repoRoot, 'CHANGELOG.md');
let fold;
try {
  fold = planFragmentFold(changelogPath, { missingOk: true });
} catch (err) {
  emit({
    fixed: false,
    changedFiles: [],
    reason: `could not fold changelog.d into CHANGELOG.md: ${(err instanceof Error ? err.message : String(err))}`,
  });
  process.exit(1);
}

writeFileSync(absPath, patched, 'utf-8');

// Carry the bundled template's version label along. The label (`_version`,
// `_supportedMaxTested`, the `claude-cli/<v>` token in the user-agent) names
// the Claude Code version the template stands for. Left behind, it is what
// sdk-drift-watch flags and what cc-drift-template-watch would ship on its
// own as a second release for the same Claude Code version. Moving it here
// is the deterministic bump scripts/label-sync.mjs makes, one release
// earlier; a real wire-shape change still arrives as a rebake. A template
// file that is missing, already current, or no longer matches the label
// anchors is left alone, and the PR body and reason say so.
const templateRel = 'src/cc-template-data.json';
const templatePath = join(repoRoot, templateRel);
let labelBefore = null;
let labelSkipped = '';
let capturedOn = null;
let labelMove = null;
try {
  const templateText = readFileSync(templatePath, 'utf-8');
  const currentLabel = JSON.parse(templateText)._version;
  if (typeof currentLabel !== 'string') {
    labelSkipped = 'the template has no string _version field';
  } else if (compareRelease(ccVersion, currentLabel) === null) {
    labelSkipped = `the template label ${currentLabel} is no Claude Code release`;
  } else if (compareRelease(ccVersion, currentLabel) === 1) {
    // The writer's own rule (bumpTemplateLabels), so a move decided here applies.
    const labels = bumpTemplateLabels(templateText, ccVersion);
    writeFileSync(templatePath, labels.text, 'utf-8');
    labelBefore = labels.before;
    capturedOn = labels.captured;
    labelMove = labels;
  } else {
    labelSkipped = `the template is labelled ${currentLabel}, already at or past ${ccVersion}`;
  }
} catch (err) {
  labelSkipped = err && err.code === 'ENOENT' ? `there is no ${templateRel}` : (err instanceof Error ? err.message : String(err));
}

// Bump package.json's version: the patch number, or the minor one when an
// entry the fold ships is named `*.minor.md` (releaseLevel). The downstream `cc-drift-auto-
// release.yml` workflow fires on merge of this PR, reads the bumped
// version from master, and tags + cuts the GitHub release from it —
// which triggers the existing publish workflow on release:published.
// So the version bump is both the CHANGELOG promotion anchor and the
// release-cut trigger.
const pkgPath = join(repoRoot, 'package.json');
let packageBumpResult = null;
try {
  const pkgSource = readFileSync(pkgPath, 'utf-8');
  packageBumpResult = bumpPackageJsonVersion(pkgSource, releaseLevel(fold.deletions));
  writeFileSync(pkgPath, packageBumpResult.content, 'utf-8');
} catch (err) {
  emit({
    fixed: false,
    changedFiles: [],
    reason: `could not bump package.json: ${(err instanceof Error ? err.message : String(err))}`,
  });
  process.exit(1);
}
const newDarioVersion = packageBumpResult.after;

// Mirror the new version into package-lock.json's two version slots. The
// required `validate-package-json` check runs scripts/preflight.mjs, which
// fails when the lockfile disagrees with package.json — so skipping this step
// leaves the bot's own PR red on a defect the bot itself introduced.
const lockPath = join(repoRoot, 'package-lock.json');
try {
  const lockSource = readFileSync(lockPath, 'utf-8');
  writeFileSync(lockPath, syncLockfileVersion(lockSource, newDarioVersion), 'utf-8');
} catch (err) {
  emit({
    fixed: false,
    changedFiles: [],
    reason: `could not sync package-lock.json to v${newDarioVersion}: ${(err instanceof Error ? err.message : String(err))}`,
  });
  process.exit(1);
}

// Update CHANGELOG:
//   1. Promote `## [Unreleased]` → `## [X.Y.Z] - YYYY-MM-DD` with a
//      fresh `## [Unreleased]` above (the convention documented in
//      the top-of-file HTML comment since v3.31.10).
//   2. Append the drift-fix bullet under the NEW version heading, so
//      a reader of the released changelog sees the one-line summary.
// The changelog planned above, with the waiting entries folded (empty when
// CHANGELOG.md is missing).
const changelog = fold.text;

const today = new Date().toISOString().slice(0, 10);
const promoted = promoteUnreleased(changelog, newDarioVersion, today);
const driftBullet = rangeBullet(ccVersion, before);
// The note scripts/label-sync.mjs writes, word for word, so the released changelog reads the same
// whichever path moved the label.
const labelBullet = labelBefore === null ? '' :
  `\n${labelNote(labelMove)}`;
const changelogUpdated = appendUnreleased(
  promoted,
  driftBullet + labelBullet,
  new RegExp(`^## \\[${newDarioVersion}\\] - ${today}\\s*$`, 'm'),
);
// An unreadable CHANGELOG.md, or one without a `## [Unreleased]` heading, gets no entry; the PR body
// and changedFiles follow whether the entry was written.
// applyFragmentFold writes the changelog and deletes the entry files, which
// changedFiles lists so the workflow stages the deletions.
const changelogWritten = changelogUpdated !== fold.before;
const foldedFragments = applyFragmentFold(fold, changelogUpdated);

// Add the new version to test/compat-pinned.json: the range case reads maxTested itself, so it
// still passes with the bump reverted, and only a case naming the version catches that. A file that
// cannot be read or is not a list of versions is left alone, and the PR opens without the version.
const pinnedListRel = 'test/compat-pinned.json';
const pinnedListPath = join(repoRoot, pinnedListRel);
let pinnedListChanged = false;
let versionPinned = false;
try {
  const listText = readFileSync(pinnedListPath, 'utf-8');
  const updated = addPinnedVersion(listText, after);
  if (updated !== null && updated !== listText) {
    writeFileSync(pinnedListPath, updated, 'utf-8');
    pinnedListChanged = true;
  }
  versionPinned = updated !== null;
} catch {
  // left alone, as above
}

const branchName = `bot/cc-drift-v${ccVersion}`;
// The title is also the commit subject (cc-drift-watch.yml commits with it): plain text, no dashes or arrows.
const prTitle = `chore(cc-drift): v${newDarioVersion}: maxTested to v${ccVersion}`;
const prBody = buildPrBody(ccVersion, before, newDarioVersion, versionPinned, changelogWritten, labelBefore, labelSkipped, capturedOn, labelMove?.agent !== null);

emit({
  fixed: true,
  branchName,
  prTitle,
  prBody,
  newDarioVersion,
  changedFiles: [targetFile, labelBefore !== null ? templateRel : '', 'package.json', 'package-lock.json', changelogWritten ? 'CHANGELOG.md' : '', ...foldedFragments, pinnedListChanged ? pinnedListRel : ''].filter(Boolean),
  reason: `auto-patched maxTested ${before} to ${after}, bumped dario ${packageBumpResult.before} to ${newDarioVersion}`
    + (labelBefore !== null ? `, template label ${labelBefore} to ${ccVersion}` : `; template label left alone: ${labelSkipped}`),
});
process.exit(0);

// ──────────────────────────────────────────────────────────────────
// isOlderThan / appendUnreleased / buildPrBody / addPinnedVersion live in
// _drift-patch-helpers.mjs, and patchMaxTested in _max-tested-source.mjs,
// so the test can import them without running this file's top-level
// "read argv + patch files" chain.
