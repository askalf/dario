#!/usr/bin/env node
// Resolve a pull request's CHANGELOG.md conflict with its base branch, when the pull request only
// added lines under `## [Unreleased]`.
//
// A release renames `## [Unreleased]` to its version heading and opens a fresh one above it, so a
// pull request that added its note under the old heading conflicts with every release cut while it
// is open. The resolution is always the same: the base branch's changelog, with the pull request's
// added lines at the top of the base's `## [Unreleased]`. Only the lines move; nothing is reworded,
// so against the base branch the pull request still adds the same lines to the file.
//
// REFUSES anything else, and leaves the file as it was: a pull request that changes the changelog
// outside `## [Unreleased]` or removes a line inside it, a changelog without exactly one
// `## [Unreleased]` heading on any side, a pull request that added no line there, and an added line
// the base already holds (a note that would appear twice).
//
// Usage, in a merge that stopped on a CHANGELOG.md conflict:
//   node scripts/resolve-pr-changelog.mjs
// It reads the three sides from the index (the merge base, the pull request, the base branch) and
// writes CHANGELOG.md. Exit 0 = resolved; exit 1 = refused, the file untouched.

import { execFileSync } from 'node:child_process';
import { writeFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const FILE = 'CHANGELOG.md';
const UNRELEASED = /^## \[Unreleased\]\s*$/;

const toLf = (text) => text.replace(/\r\n/g, '\n');

/** The lines of a changelog split around its one `## [Unreleased]` section, or a refusal. */
function sections(text, side) {
  const lines = toLf(text).split('\n');
  const at = lines.flatMap((l, i) => (UNRELEASED.test(l) ? [i] : []));
  if (at.length !== 1) throw new Error(`${side} has ${at.length} "## [Unreleased]" headings, not one`);
  const start = at[0];
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end === -1) end = lines.length;
  return { before: lines.slice(0, start + 1), body: lines.slice(start + 1, end), after: lines.slice(end) };
}

const same = (a, b) => a.length === b.length && a.every((l, i) => l === b[i]);

/**
 * The lines the pull request added under `## [Unreleased]`: its body with the base's body taken out
 * as a subsequence, blank lines at either end dropped. Throws when the base's body is not a
 * subsequence of the pull request's (a line removed or changed). Pure.
 */
export function addedLines(baseBody, prBody) {
  const added = [];
  let k = 0;
  for (const line of prBody) {
    if (k < baseBody.length && line === baseBody[k]) k++;
    else added.push(line);
  }
  if (k < baseBody.length) throw new Error('the pull request removes or changes a line under "## [Unreleased]"');
  while (added.length && added[0].trim() === '') added.shift();
  while (added.length && added.at(-1).trim() === '') added.pop();
  return added;
}

/**
 * The resolved changelog: `theirs` (the base branch) with the lines `ours` (the pull request) added
 * under `## [Unreleased]` since `base` (their merge base) placed at the top of theirs' section,
 * followed by one blank line. Keeps theirs' line endings. Throws with the reason on any shape it
 * does not handle. Pure.
 */
export function resolvePrChangelog(base, ours, theirs) {
  const b = sections(base, 'the merge base');
  const o = sections(ours, 'the pull request');
  const t = sections(theirs, 'the base branch');
  if (!same(b.before, o.before) || !same(b.after, o.after)) {
    throw new Error('the pull request changes the changelog outside "## [Unreleased]"');
  }
  const added = addedLines(b.body, o.body);
  if (!added.some((l) => l.trim() !== '')) throw new Error('the pull request adds no line under "## [Unreleased]"');
  const held = new Set(toLf(theirs).split('\n'));
  const twice = added.find((l) => l.trim() !== '' && held.has(l));
  if (twice !== undefined) throw new Error(`the base branch already holds a line the pull request adds: ${twice.slice(0, 80)}`);
  const rest = [...t.body];
  while (rest.length && rest[0].trim() === '') rest.shift();
  const body = ['', ...added, '', ...rest];
  const out = [...t.before, ...body, ...t.after].join('\n');
  return theirs.includes('\r\n') ? out.replace(/\n/g, '\r\n') : out;
}

/** One side of the conflicted file from the index: 1 the merge base, 2 ours, 3 theirs. */
function stage(n) {
  return execFileSync('git', ['show', `:${n}:${FILE}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function main(read = stage, write = (text) => writeFileSync(FILE, text)) {
  let out;
  try {
    out = resolvePrChangelog(read(1), read(2), read(3));
  } catch (e) {
    console.error(`refusing: ${FILE}: ${String(e.message ?? e).split('\n')[0]}`);
    return 1;
  }
  write(out);
  console.log(`${FILE}: resolved`);
  return 0;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) process.exit(main());
