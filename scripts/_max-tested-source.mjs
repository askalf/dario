/**
 * Where src/live-fingerprint.ts writes SUPPORTED_CC_RANGE.maxTested, read from
 * the text.
 *
 * The source is TypeScript, and the gates that read the claim run before any
 * build: live-test's claim and ci.yml's no-live-test step
 * (max-tested-wire-gate.mjs), and the drift bot's carrier check
 * (range-bump-carrier.mjs). patchMaxTested, below, which writes a bump for
 * auto-draft-drift-fix.mjs and rebake-release-prep.mjs, locates it the same
 * way, so a bump lands where every gate reads it. #2057's review found the earlier read, the first `maxTested: '...'`
 * anywhere in the text, took an old value left in a comment above a raised one.
 */

import { isOlderThan } from './_drift-patch-helpers.mjs';

/** A bare x.y.z and nothing after it: no suffix, no whitespace, no trailing newline. */
export const isPlainVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+(?![\s\S])/.test(v);

/**
 * The source with every comment blanked to spaces, newlines kept, so every
 * offset into it is an offset into the source. A string literal is skipped
 * whole, so a `//` inside a quoted URL stays code. Regular expression literals
 * are not recognised: one that holds a quote or a backtick can make the scanner
 * misjudge what follows, which the read then takes as no claim, or as code a
 * reviewer still sees in the diff.
 */
export function withoutComments(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    let stop = i + 1;
    if (c === '/' && n === '/') {
      const end = source.indexOf('\n', i);
      stop = end < 0 ? source.length : end;
      out += ' '.repeat(stop - i);
    } else if (c === '/' && n === '*') {
      const end = source.indexOf('*/', i + 2);
      stop = end < 0 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, ' ');
    } else if (c === "'" || c === '"' || c === '`') {
      // A quoted string ends at its closing quote or the end of the line; a template literal at its closing backtick.
      while (stop < source.length && source[stop] !== c && (c === '`' || source[stop] !== '\n')) stop += source[stop] === '\\' ? 2 : 1;
      stop = Math.min(stop + 1, source.length);
      out += source.slice(i, stop);
    } else {
      out += c;
    }
    i = stop;
  }
  return out;
}

const RANGE_NAME = 'SUPPORTED_CC_RANGE';
const RANGE_DECLARATION = new RegExp(`\\bexport\\s+const\\s+${RANGE_NAME}\\s*(?::[^=;{]*)?=\\s*\\{([^{}]*)\\}`, 'dg');
const RANGE_USE = new RegExp(`\\b${RANGE_NAME}\\b`, 'g');
// Past its declaration the name may only be read: `SUPPORTED_CC_RANGE.<key>`, with no
// assignment after it and no `delete` before it. Any other use (a second binding, an alias, a
// cast, a bracket, a call that is handed the object) could change what the module exports.
const RANGE_READ = new RegExp(`${RANGE_NAME}\\s*\\.\\s*[A-Za-z_$][\\w$]*(?![\\w$])(?!\\s*(?:\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])?=(?![=>]))`, 'y');
// One entry of the declared object: a plain key and a single- or double-quoted string, no escapes.
const RANGE_ENTRY = /^\s*([A-Za-z_$][\w$]*)\s*:\s*(['"])([^'"\\\n]*)\2\s*$/d;

/**
 * The maxTested entry of the one SUPPORTED_CC_RANGE declaration, as
 * `{ value, start, end }` (the text between its quotes, and that text's offsets
 * in `source`), or null.
 *
 * It reads only a shape it cannot misread, and gives null, which every caller
 * treats as the failing side, for anything else. With comments blanked, the
 * source must hold exactly one `export const SUPPORTED_CC_RANGE = { ... }`,
 * every other mention of the name must read a property
 * (`SUPPORTED_CC_RANGE.min`) and write nothing, and the object may hold only
 * `key: 'string'` entries with plain keys, each key once, maxTested among them.
 * A copy of the claim in a comment is not read at all. What it cannot see:
 * another module that imports the object and changes it at run time. That is in
 * the diff a reviewer reads, not in this file.
 */
export function maxTestedEntry(source) {
  if (typeof source !== 'string') return null;
  const code = withoutComments(source);
  const declared = [...code.matchAll(RANGE_DECLARATION)];
  if (declared.length !== 1) return null;
  const at = declared[0].index + declared[0][0].indexOf(RANGE_NAME);
  for (const use of code.matchAll(RANGE_USE)) {
    if (use.index === at) continue;
    RANGE_READ.lastIndex = use.index;
    if (!RANGE_READ.test(code) || /\bdelete\s*$/.test(code.slice(Math.max(0, use.index - 16), use.index))) return null;
  }
  const entries = declared[0][1].split(',');
  if (entries.length > 1 && entries[entries.length - 1].trim() === '') entries.pop();
  const seen = new Set();
  let offset = declared[0].indices[1][0];
  let found = null;
  for (const entry of entries) {
    const e = RANGE_ENTRY.exec(entry);
    if (!e || seen.has(e[1])) return null;
    seen.add(e[1]);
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
 * the entry maxTestedEntry finds: the one the gates read, never a copy in a
 * comment. Either quote style; the quotes are kept. Returns:
 *
 *   { patched: string | null, before: string | null, after: string }
 *
 * `patched === null` when:
 *   - The source has no maxTested entry the gates can read (no declaration,
 *     or a shape maxTestedEntry refuses); `before` is null too
 *   - The current value is NOT older than the requested new value
 *     (guard against moving backward or redundant writes)
 */
export function patchMaxTested(source, _oldVersionFromReport, newVersion) {
  const entry = maxTestedEntry(source);
  if (!entry) return { patched: null, before: null, after: newVersion };
  const before = entry.value;
  if (!isOlderThan(before, newVersion)) {
    return { patched: null, before, after: newVersion };
  }
  const patched = source.slice(0, entry.start) + newVersion + source.slice(entry.end);
  return { patched, before, after: newVersion };
}
