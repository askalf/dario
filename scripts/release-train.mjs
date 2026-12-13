#!/usr/bin/env node
// The files of a release PR, cut from the notes that are waiting.
//
// WHY THIS EXISTS. A feature or fix merges with its note in changelog.d/ and
// no version bump (CONTRIBUTING.md), so it ships only when something else
// bumps the version: a drift bot's release, or a release PR somebody opens by
// hand. Between 2026-11-13 and 12-13 the oldest commit waiting for a release
// sat a median of 7 hours and at worst 105, and the hand-made release PRs came
// in bursts (three minor versions inside four hours on 12-08).
// release-train.yml runs this once a day and on request, so a note waits
// about a day at most and nobody has to remember to cut the release.
//
// `release`, in the checkout it is run from: folds the entries in
// changelog.d/ into `## [Unreleased]` (planFragmentFold), and when a bullet is
// waiting there it bumps package.json (the patch number, or the minor one
// with --level minor), mirrors the version into package-lock.json, renames
// `## [Unreleased]` to `## [x.y.z] - date` under a new empty
// `## [Unreleased]`, and deletes the entry files. With no bullet waiting it
// writes nothing. An entry the fold refuses stops it before any file is
// written (exit 1).
//
// `in-flight` answers which open pull requests are release PRs of ours, so
// that rule is under test and not in the workflow's shell. A head branch
// counts only when it lives in this repository: a fork can name a branch
// anything, and one named like a release branch must neither stop the train
// nor be closed by it.
//
// Usage:
//   node scripts/release-train.mjs release [--level patch|minor] [--date YYYY-MM-DD]
//     One JSON line: {"release":true,"version","before","notes"} or {"release":false}.
//   node scripts/release-train.mjs in-flight <owner> < prs.json
//     prs.json is `gh pr list --json number,headRefName,headRepositoryOwner,isCrossRepository`.
//     One line per release PR: `<number> <train|drift> <head branch>`.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { planFragmentFold, applyFragmentFold } from './changelog-fragments.mjs';
import { promoteUnreleased, syncLockfileVersion } from './_drift-patch-helpers.mjs';
import { DRIFT_PREFIXES } from './drift-heal-plan.mjs';

/** Head branches of the pull requests release-train.yml opens. */
export const TRAIN_PREFIX = 'bot/release-train-';

const UNRELEASED = /^## \[Unreleased\]\s*$/;
const H2 = /^## /;

/** How many bullets wait under `## [Unreleased]`; 0 without that heading. */
export function waitingBullets(changelog) {
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const u = lines.findIndex((l) => UNRELEASED.test(l));
  if (u === -1) return 0;
  let n = 0;
  for (let i = u + 1; i < lines.length && !H2.test(lines[i]); i++) if (lines[i].startsWith('- ')) n++;
  return n;
}

/** The next version: `patch` moves the last number, `minor` the middle one and zeroes the last. */
export function nextVersion(version, level) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version));
  if (!m) throw new Error(`not an x.y.z version: ${version}`);
  if (level === 'patch') return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
  if (level === 'minor') return `${m[1]}.${Number(m[2]) + 1}.0`;
  throw new Error(`level must be patch or minor, got: ${level}`);
}

/**
 * The open release PRs of ours among `prs`, as `{ number, head, kind }` with kind `train` or
 * `drift`. `owner` is this repository's owner; a head anywhere else is left out.
 */
export function releasePrsInFlight(prs, owner) {
  const out = [];
  for (const pr of prs) {
    if (!Number.isInteger(pr?.number) || pr.number < 1) throw new Error(`a pull request without a number: ${JSON.stringify(pr?.number)}`);
    if (pr.isCrossRepository !== false || pr.headRepositoryOwner?.login !== owner) continue;
    const head = String(pr.headRefName ?? '');
    if (head.startsWith(TRAIN_PREFIX)) out.push({ number: pr.number, head, kind: 'train' });
    else if (DRIFT_PREFIXES.some((p) => head.startsWith(p))) out.push({ number: pr.number, head, kind: 'drift' });
  }
  return out;
}

/**
 * Cut the release in `root`. Returns `{ release: false }` and writes nothing when no bullet is
 * waiting; otherwise writes package.json, package-lock.json and CHANGELOG.md, deletes the folded
 * entry files, and returns the two versions and the count of bullets shipped.
 */
export function cutRelease(root, { level = 'patch', date = new Date().toISOString().slice(0, 10) } = {}) {
  const pkgPath = join(root, 'package.json');
  const lockPath = join(root, 'package-lock.json');
  const fold = planFragmentFold(join(root, 'CHANGELOG.md'));
  const notes = waitingBullets(fold.text);
  if (notes === 0) return { release: false };

  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
  const before = pkg.version;
  const version = nextVersion(before, level);
  const lockText = syncLockfileVersion(readFileSync(lockPath, 'utf-8'), version);
  const promoted = promoteUnreleased(fold.text, version, date);

  pkg.version = version;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
  writeFileSync(lockPath, lockText, 'utf-8');
  applyFragmentFold(fold, promoted);
  return { release: true, version, before, notes };
}

function flag(args, name) {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
}

export function main(argv, root = join(dirname(fileURLToPath(import.meta.url)), '..'), stdin = () => readFileSync(0, 'utf-8')) {
  const [form, ...args] = argv;
  if (form === 'release') {
    const level = flag(args, '--level') ?? 'patch';
    const date = flag(args, '--date');
    if (level !== 'patch' && level !== 'minor') throw new Error(`--level must be patch or minor, got: ${level}`);
    if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`--date must be YYYY-MM-DD, got: ${date}`);
    return JSON.stringify(cutRelease(root, date === undefined ? { level } : { level, date })) + '\n';
  }
  if (form === 'in-flight') {
    const owner = args[0];
    if (!owner) throw new Error('in-flight needs the repository owner');
    const prs = JSON.parse(stdin());
    if (!Array.isArray(prs)) throw new Error('in-flight reads a JSON array of pull requests');
    return releasePrsInFlight(prs, owner).map((p) => `${p.number} ${p.kind} ${p.head}\n`).join('');
  }
  throw new Error('usage: release-train.mjs release [--level patch|minor] [--date YYYY-MM-DD] | in-flight <owner>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(main(process.argv.slice(2)));
  } catch (err) {
    console.error(`release-train: ${err.message}`);
    process.exit(1);
  }
}
