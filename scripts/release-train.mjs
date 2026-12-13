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
// with --level minor or when an entry it folds is named `*.minor.md`:
// releaseLevel), mirrors the version into package-lock.json, renames
// `## [Unreleased]` to `## [x.y.z] - date` under a new empty
// `## [Unreleased]`, and deletes the entry files. With no bullet waiting it
// writes nothing. An entry the fold refuses stops it before any file is
// written (exit 1).
//
// `in-flight` answers which open pull requests are release PRs of ours, so
// that rule is under test and not in the workflow's shell. A head branch
// counts only when it lives in this repository: a fork can name a branch
// anything, and one named like a release branch must neither stop the train
// nor be closed by it. A head whose repository is gone (a deleted fork) is
// not ours either. A pull request listed twice is one pull request.
//
// Usage:
//   node scripts/release-train.mjs release [--level patch|minor] [--date YYYY-MM-DD]
//     One JSON line: {"release":true,"version","before","notes"} or {"release":false}.
//     --level patch, the default, still cuts a minor version for a `*.minor.md` entry.
//   node scripts/release-train.mjs in-flight <owner/repo> < pulls.jsonl
//     pulls.jsonl holds the open pull requests of this repository's release
//     branches, one JSON object a line:
//     {"number": n, "head": {"ref": "<branch>", "repo": "<owner/repo>" or null}}.
//     One line per release PR: `<number> <train|drift> <head branch>`.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { planFragmentFold, applyFragmentFold, releaseLevel } from './changelog-fragments.mjs';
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
 * `drift`. `repo` is this repository (`owner/name`); a head in any other, or in none, is left out.
 * Each pull request is listed once, however many times `prs` holds it.
 */
export function releasePrsInFlight(prs, repo) {
  const out = [];
  const seen = new Set();
  for (const pr of prs) {
    if (!Number.isInteger(pr?.number) || pr.number < 1) throw new Error(`a pull request without a number: ${JSON.stringify(pr?.number)}`);
    if (typeof pr.head?.repo !== 'string' || pr.head.repo !== repo) continue;
    if (seen.has(pr.number)) continue;
    seen.add(pr.number);
    const head = String(pr.head.ref ?? '');
    if (head.startsWith(TRAIN_PREFIX)) out.push({ number: pr.number, head, kind: 'train' });
    else if (DRIFT_PREFIXES.some((p) => head.startsWith(p))) out.push({ number: pr.number, head, kind: 'drift' });
  }
  return out;
}

/**
 * Cut the release in `root`. Returns `{ release: false }` and writes nothing when no bullet is
 * waiting; otherwise writes package.json, package-lock.json and CHANGELOG.md, deletes the folded
 * entry files, and returns the two versions and the count of bullets shipped. The cut is at
 * `level`, or minor when an entry it folds is named `*.minor.md` (releaseLevel).
 */
export function cutRelease(root, { level = 'patch', date = new Date().toISOString().slice(0, 10) } = {}) {
  const pkgPath = join(root, 'package.json');
  const lockPath = join(root, 'package-lock.json');
  const fold = planFragmentFold(join(root, 'CHANGELOG.md'));
  const notes = waitingBullets(fold.text);
  if (notes === 0) return { release: false };

  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
  const before = pkg.version;
  // Only a patch is raised to a minor: any other level goes to nextVersion as asked, which refuses one it does not know.
  const version = nextVersion(before, level === 'patch' && releaseLevel(fold.deletions) === 'minor' ? 'minor' : level);
  const lockText = syncLockfileVersion(readFileSync(lockPath, 'utf-8'), version);
  const promoted = promoteUnreleased(fold.text, version, date);

  pkg.version = version;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
  writeFileSync(lockPath, lockText, 'utf-8');
  applyFragmentFold(fold, promoted);
  return { release: true, version, before, notes };
}

/** `--level <v>` and `--date <v>`, each at most once; anything else, or a flag with no value, is refused. */
function releaseOptions(args) {
  const out = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i];
    if (name !== '--level' && name !== '--date') throw new Error(`release takes --level and --date, not: ${name}`);
    if (args[i + 1] === undefined) throw new Error(`${name} needs a value`);
    if (name.slice(2) in out) throw new Error(`${name} is given twice`);
    out[name.slice(2)] = args[i + 1];
  }
  return out;
}

export function main(argv, root = join(dirname(fileURLToPath(import.meta.url)), '..'), stdin = () => readFileSync(0, 'utf-8')) {
  const [form, ...args] = argv;
  if (form === 'release') {
    const { level = 'patch', date } = releaseOptions(args);
    if (level !== 'patch' && level !== 'minor') throw new Error(`--level must be patch or minor, got: ${level}`);
    if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`--date must be YYYY-MM-DD, got: ${date}`);
    return JSON.stringify(cutRelease(root, date === undefined ? { level } : { level, date })) + '\n';
  }
  if (form === 'in-flight') {
    if (args.length !== 1 || !/^[^/\s]+\/[^/\s]+$/.test(args[0])) throw new Error('in-flight needs the repository as owner/name, and nothing else');
    const prs = stdin().split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
    return releasePrsInFlight(prs, args[0]).map((p) => `${p.number} ${p.kind} ${p.head}\n`).join('');
  }
  throw new Error('usage: release-train.mjs release [--level patch|minor] [--date YYYY-MM-DD] | in-flight <owner/repo>');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(main(process.argv.slice(2)));
  } catch (err) {
    console.error(`release-train: ${err.message}`);
    process.exit(1);
  }
}
