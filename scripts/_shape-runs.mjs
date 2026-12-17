/**
 * Captures in a row of a prompt shape the bundle knows but does not hold.
 *
 * capture-and-bake.mjs keeps the prompt it holds when a capture is a shape seen
 * before, because Claude Code can serve two in turn. When Claude Code goes back
 * to an earlier prompt for good, only the count of captures in a row tells the
 * two apart, and one capture cannot hold it. The template watch keeps it in a
 * file between runs: `{ "<family>": { "hash": "<sha256>", "captures": 12 } }`,
 * with an entry only for a family whose last capture was such a shape. The file
 * has to be the one the run right before wrote. Without it the count starts
 * again: an older file may carry on a count that a later capture ended.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { decideVariant, variantShapeHash } from '../dist/live-fingerprint.js';

export function readShapeRuns(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
}

export function writeShapeRuns(file, runs) {
  writeFileSync(file, JSON.stringify(runs, null, 2) + '\n');
}

/**
 * decideVariant for one family's capture, counted in `runs`. Any other outcome
 * than a known shape ends the family's run. A family whose capture failed is
 * not passed here, so its run neither grows nor ends. With no `runs`, nothing
 * is counted.
 */
export function decideVariantInRun(runs, key, args) {
  if (!runs) return decideVariant(args);
  const hash = variantShapeHash(args.captured);
  const captures = (runs[key]?.hash === hash ? runs[key].captures : 0) + 1;
  const decision = decideVariant({ ...args, capturesInARow: captures });
  if (decision.outcome === 'known-alt' || decision.outcome === 'returned') runs[key] = { hash, captures };
  else delete runs[key];
  return decision;
}
