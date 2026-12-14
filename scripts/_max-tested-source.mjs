/**
 * Where src/live-fingerprint.ts writes SUPPORTED_CC_RANGE.maxTested, read from
 * the text.
 *
 * The source is TypeScript, and what reads the claim runs before any build:
 * live-test's claim stage (max-tested-wire-gate.mjs) and the drift bot's
 * carrier check (range-bump-carrier.mjs). patchMaxTested, below, which writes
 * a bump for auto-draft-drift-fix.mjs and rebake-release-prep.mjs, finds the
 * claim the same way, so a bump lands where the gates read it.
 *
 * What it is given: the file as a branch of this repository has it. ci.yml
 * fails a fork's PR or a Dependabot PR that changes the file at all, so no
 * source that reaches here was written to mislead the read, and this is not a
 * TypeScript parser. What it reads: the one statement the file writes, in the
 * one shape maxTestedEntry documents below, with the declaring words counted
 * in the raw text, comments and strings included. What it gives for anything
 * else: null. Every caller fails on null, and the author writes the statement
 * the plain way. The unit suite (test/range-bump-carrier.mjs) holds what is
 * read here to what the built module exports.
 */

import { isOlderThan } from './_drift-patch-helpers.mjs';

/** A bare x.y.z and nothing after it: no suffix, no whitespace, no trailing newline. */
export const isPlainVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+(?![\s\S])/.test(v);

const RANGE_NAME = 'SUPPORTED_CC_RANGE';
// The words that declare it, wherever they stand: in code, in a comment, in a string.
const RANGE_DECLARED = new RegExp(`\\bexport\\s+const\\s+${RANGE_NAME}\\b`, 'g');
// The statement as the file writes it: an object literal with no brace inside it as the whole
// initializer, `as const` or not, then `;`.
const RANGE_DECLARATION = new RegExp(`\\bexport\\s+const\\s+${RANGE_NAME}\\s*=\\s*\\{([^{}]*)\\}(?:\\s*as\\s+const)?\\s*;`, 'd');
// One entry of the object: a plain key and a single- or double-quoted string with no escape in it.
const RANGE_ENTRY = /^\s*([A-Za-z_$][\w$]*)\s*:\s*(['"])([^'"\\\n\r]*)\2\s*$/d;

/**
 * The maxTested entry of the SUPPORTED_CC_RANGE declaration, as
 * `{ value, start, end }` (the text between its quotes, and that text's offsets
 * in `source`), or null.
 *
 * It reads one shape: the words `export const SUPPORTED_CC_RANGE` exactly once
 * in the text, followed by `= { ... } as const;` (`as const` optional), where
 * the object holds only `key: 'string'` entries with plain keys, each key once,
 * maxTested among them. An old `maxTested: '...'` left in a comment above is
 * not that statement and is not read. Anything the shape does not fit is null:
 * a second declaration, a commented-out one included; a comment, a nested
 * object, a spread or a computed key inside the braces; a value that is not a
 * quoted string; an initializer that goes on past the object.
 */
export function maxTestedEntry(source) {
  if (typeof source !== 'string') return null;
  if ((source.match(RANGE_DECLARED) ?? []).length !== 1) return null;
  const declared = RANGE_DECLARATION.exec(source);
  if (!declared) return null;
  const [bodyStart, bodyEnd] = declared.indices[1];
  const entries = source.slice(bodyStart, bodyEnd).split(',');
  if (entries.length > 1 && entries[entries.length - 1].trim() === '') entries.pop();
  const keys = new Set();
  let offset = bodyStart;
  let found = null;
  for (const entry of entries) {
    const e = RANGE_ENTRY.exec(entry);
    if (!e || keys.has(e[1])) return null;
    keys.add(e[1]);
    if (e[1] === 'maxTested') found = { value: e[3], start: offset + e.indices[3][0], end: offset + e.indices[3][1] };
    offset += entry.length + 1;
  }
  return found;
}

/** SUPPORTED_CC_RANGE.maxTested as the source declares it, a plain X.Y.Z, or null. */
export function maxTestedOf(source) {
  const entry = maxTestedEntry(source);
  return entry && isPlainVersion(entry.value) ? entry.value : null;
}

/**
 * Patch SUPPORTED_CC_RANGE.maxTested inside a TypeScript source string, at
 * the entry maxTestedEntry finds: the one the gates read, never an old value
 * in a comment. Either quote style; the quotes are kept. Returns:
 *
 *   { patched: string | null, before: string | null, after: string }
 *
 * `patched === null` when:
 *   - The source has no claim the gates can read (no declaration, a shape
 *     maxTestedEntry refuses, or a value that is not a plain X.Y.Z, an empty
 *     one included); `before` is null too
 *   - The current value is NOT older than the requested new value
 *     (guard against moving backward or redundant writes)
 */
export function patchMaxTested(source, _oldVersionFromReport, newVersion) {
  const entry = maxTestedEntry(source);
  if (!entry || !isPlainVersion(entry.value)) return { patched: null, before: null, after: newVersion };
  const before = entry.value;
  if (!isOlderThan(before, newVersion)) {
    return { patched: null, before, after: newVersion };
  }
  const patched = source.slice(0, entry.start) + newVersion + source.slice(entry.end);
  return { patched, before, after: newVersion };
}
