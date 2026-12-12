/**
 * Where src/live-fingerprint.ts writes SUPPORTED_CC_RANGE.maxTested, read from
 * the text.
 *
 * The source is TypeScript, and the gates that read the claim run before any
 * build: live-test's claim and ci.yml's no-live-test step
 * (max-tested-wire-gate.mjs), and the drift bot's carrier check
 * (range-bump-carrier.mjs). patchMaxTested, below, which writes a bump for
 * auto-draft-drift-fix.mjs and rebake-release-prep.mjs, locates it the same
 * way, so a bump lands where every gate reads it.
 *
 * ci.yml runs master's copy of this file on a fork's source, so the read is
 * built to refuse what it cannot tell apart, not to accept what it can.
 */

import { isOlderThan } from './_drift-patch-helpers.mjs';

/** A bare x.y.z and nothing after it: no suffix, no whitespace, no trailing newline. */
export const isPlainVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+(?![\s\S])/.test(v);

// ECMAScript's line terminators. A `//` comment ends at any of them, and a quoted string may not
// hold an unescaped CR or LF, so a scanner that knows only LF reads past where TypeScript stops.
const isLineTerminator = (c) => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';
const isWordChar = (c) => /[\w$]/.test(c) || (c > '\x7f' && !/\s/.test(c));
// After one of these words a `/` starts a regular expression; after any other word, a division.
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

/**
 * The source split into what TypeScript reads as code and what it reads as
 * comment or literal, as three things:
 *
 *   code       the source with every comment blanked to spaces
 *   mask       code, with the contents of every string, template and regular
 *              expression literal blanked too (delimiters and `${...}`
 *              expressions kept), so a name found in it is a name in code
 *   ambiguous  true when the scan met something it cannot place for certain:
 *              an unterminated comment or literal, a backslash in code (an
 *              escaped identifier), or a `/` after `)` or `}` that reads one way
 *              as a division and another as a regular expression
 *
 * Line terminators are kept in both, so every offset into either is an offset
 * into the source.
 */
export function scanSource(source) {
  let code = '';
  let mask = '';
  let ambiguous = false;
  const keep = (s) => { code += s; mask += s; };
  const comment = (s) => { const b = s.replace(/[^\n\r\u2028\u2029]/g, ' '); code += b; mask += b; };
  const literal = (s) => { code += s; mask += s.replace(/[^\n\r\u2028\u2029]/g, ' '); };
  const n = source.length;
  // The brace depth inside each `${` still open, innermost last.
  const templates = [];
  // The last significant token of code, for telling a regular expression from a division.
  let last = { kind: 'punct', text: '(' };
  let i = 0;

  // A template literal's text, from just after its opening backtick or a `}` that closes one of
  // its expressions, to its closing backtick or the next `${`.
  const templateText = () => {
    let j = i;
    while (j < n && source[j] !== '`' && !(source[j] === '$' && source[j + 1] === '{')) j += source[j] === '\\' ? 2 : 1;
    j = Math.min(j, n);
    literal(source.slice(i, j));
    i = j;
    if (i >= n) { ambiguous = true; return; }
    if (source[i] === '`') { keep('`'); i += 1; last = { kind: 'literal' }; }
    else { keep('${'); i += 2; templates.push(0); last = { kind: 'punct', text: '(' }; }
  };

  // The end of a regular expression literal opening at `start`: the offset of its closing `/`, or
  // -1 when the line ends first. A `/` inside a character class does not close it.
  const regexEnd = (start) => {
    let inClass = false;
    for (let j = start + 1; j < n && !isLineTerminator(source[j]); j++) {
      const c = source[j];
      if (c === '\\') { j++; continue; }
      if (inClass) { if (c === ']') inClass = false; }
      else if (c === '[') inClass = true;
      else if (c === '/') return j;
    }
    return -1;
  };

  while (i < n) {
    const c = source[i];
    const d = source[i + 1];
    if (c === '/' && d === '/') {
      let j = i + 2;
      while (j < n && !isLineTerminator(source[j])) j++;
      comment(source.slice(i, j));
      i = j;
    } else if (c === '/' && d === '*') {
      const e = source.indexOf('*/', i + 2);
      if (e < 0) ambiguous = true;
      const j = e < 0 ? n : e + 2;
      comment(source.slice(i, j));
      i = j;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && source[j] !== c && source[j] !== '\n' && source[j] !== '\r') j += source[j] === '\\' ? 2 : 1;
      if (j >= n || source[j] !== c) { ambiguous = true; j = Math.min(j, n); }
      keep(c);
      literal(source.slice(i + 1, j));
      if (j < n && source[j] === c) keep(c);
      i = Math.min(j + 1, n);
      last = { kind: 'literal' };
    } else if (c === '`') {
      keep('`');
      i += 1;
      templateText();
    } else if (c === '}' && templates.length > 0 && templates[templates.length - 1] === 0) {
      templates.pop();
      keep('}');
      i += 1;
      templateText();
    } else if (c === '{' || c === '}') {
      if (templates.length > 0) templates[templates.length - 1] += c === '{' ? 1 : -1;
      keep(c);
      i += 1;
      last = { kind: 'punct', text: c };
    } else if (c === '/') {
      const division = last.kind === 'number' || last.kind === 'literal'
        || (last.kind === 'word' && !REGEX_AFTER_WORD.has(last.text))
        || (last.kind === 'punct' && [')', ']', '}', '++', '--'].includes(last.text));
      const end = regexEnd(i);
      if (division) {
        // After `)` or `}` a regular expression can also start (`if (x) /re/`, a block, then
        // /re/). The two readings part only where the regex reading's body holds a quote or a
        // backtick, which the division reading would open as a literal.
        if ((last.text === ')' || last.text === '}') && end > i && /['"`]/.test(source.slice(i + 1, end))) ambiguous = true;
        keep('/');
        i += 1;
        last = { kind: 'punct', text: '/' };
      } else if (end < 0) {
        ambiguous = true;
        keep('/');
        i += 1;
        last = { kind: 'punct', text: '/' };
      } else {
        keep('/');
        literal(source.slice(i + 1, end));
        keep('/');
        i = end + 1;
        let j = i;
        while (j < n && isWordChar(source[j])) j++;
        keep(source.slice(i, j));
        i = j;
        last = { kind: 'literal' };
      }
    } else if (c === '\\') {
      // Outside a literal or a comment a backslash can only start an escaped identifier, which a
      // textual read would not match by name.
      ambiguous = true;
      keep(c);
      i += 1;
    } else if (isWordChar(c)) {
      let j = i + 1;
      while (j < n && isWordChar(source[j])) j++;
      const word = source.slice(i, j);
      keep(word);
      i = j;
      last = /^\d/.test(word) ? { kind: 'number' } : { kind: 'word', text: word };
    } else if (/\s/.test(c)) {
      keep(c);
      i += 1;
    } else if ((c === '+' || c === '-') && d === c) {
      keep(c + d);
      i += 2;
      last = { kind: 'punct', text: c + d };
    } else {
      keep(c);
      i += 1;
      last = { kind: 'punct', text: c };
    }
  }
  if (templates.length > 0) ambiguous = true;
  return { code, mask, ambiguous };
}

/** The source with every comment blanked to spaces, line terminators kept. */
export const withoutComments = (source) => scanSource(source).code;

const RANGE_NAME = 'SUPPORTED_CC_RANGE';
const RANGE_DECLARATION = new RegExp(`\\bexport\\s+const\\s+${RANGE_NAME}\\s*(?::[^=;{]*)?=\\s*\\{([^{}]*)\\}`, 'dg');
const RANGE_USE = new RegExp(`\\b${RANGE_NAME}\\b`, 'g');
// Past its declaration the name may only be read: `SUPPORTED_CC_RANGE.<key>`, with no
// assignment after it and no `delete` before it. Any other use (a second binding, an alias, a
// cast, a bracket, a call that is handed the object) could change what the module exports.
const RANGE_READ = new RegExp(`${RANGE_NAME}\\s*\\.\\s*[A-Za-z_$][\\w$]*(?![\\w$])(?!\\s*(?:\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?|[-+*/%&|^])?=(?![=>]))`, 'y');
// One entry of the declared object: a plain key and a single- or double-quoted string, no escapes.
const RANGE_ENTRY = /^\s*([A-Za-z_$][\w$]*)\s*:\s*(['"])([^'"\\\n\r\u2028\u2029]*)\2\s*$/d;

/**
 * The maxTested entry of the one SUPPORTED_CC_RANGE declaration, as
 * `{ value, start, end }` (the text between its quotes, and that text's offsets
 * in `source`), or null.
 *
 * It reads only a shape it cannot misread, and gives null, which every caller
 * treats as the failing side, for anything else. The scan (scanSource) must
 * place every character for certain. In code, outside every comment and
 * literal, the source must hold exactly one `export const SUPPORTED_CC_RANGE =
 * { ... }`, every other mention of the name must read a property
 * (`SUPPORTED_CC_RANGE.min`) and write nothing, and the object may hold only
 * `key: 'string'` entries with plain keys, each key once, maxTested among them.
 * A copy of the claim in a comment or a string is not read at all. What it
 * cannot see: another module that imports the object and changes it at run
 * time. That is in the diff a reviewer reads, not in this file.
 */
export function maxTestedEntry(source) {
  if (typeof source !== 'string') return null;
  const { code, mask, ambiguous } = scanSource(source);
  if (ambiguous) return null;
  const declared = [...mask.matchAll(RANGE_DECLARATION)];
  if (declared.length !== 1) return null;
  const at = declared[0].index + declared[0][0].indexOf(RANGE_NAME);
  for (const use of mask.matchAll(RANGE_USE)) {
    if (use.index === at) continue;
    RANGE_READ.lastIndex = use.index;
    if (!RANGE_READ.test(mask) || /\bdelete\s*$/.test(mask.slice(Math.max(0, use.index - 16), use.index))) return null;
  }
  // The object's entries are read from `code`, where the strings are still there, at the offsets
  // the declaration was found at in `mask`.
  const [bodyStart, bodyEnd] = declared[0].indices[1];
  const entries = code.slice(bodyStart, bodyEnd).split(',');
  if (entries.length > 1 && entries[entries.length - 1].trim() === '') entries.pop();
  const seen = new Set();
  let offset = bodyStart;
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
 * comment or a string. Either quote style; the quotes are kept. Returns:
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
