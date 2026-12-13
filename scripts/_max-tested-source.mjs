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
// What a `/` straight after a word is. After these keywords it opens a regular expression.
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'new', 'delete', 'throw', 'case', 'do', 'else', 'default', 'extends']);
// Each of these is an operator in one place and a name (or, for `void`, a type) in another, so a
// `/` after it can be either. After any other word, and after a property name, it divides.
const EITHER_AFTER_WORD = new Set(['of', 'await', 'yield', 'void']);
// A `)` that closes the parenthesis after one of these ends a statement's head, so a statement,
// which a regular expression can open, follows it.
const HEAD_WORDS = new Set(['if', 'while', 'for', 'with']);
// A merge conflict marker at the start of a line, whose fenced lines TypeScript skips.
const CONFLICT_MARKER = /(?:^|[\n\r\u2028\u2029])(?:<{7}|\|{7}|={7}|>{7})/;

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
 *              escaped identifier), an unmatched `)`, a merge conflict marker,
 *              or a `/` that TypeScript's grammar may read either as a division
 *              or as a regular expression, where both readings fit the line
 *
 * Line terminators are kept in both, so every offset into either is an offset
 * into the source.
 */
export function scanSource(source) {
  let code = '';
  let mask = '';
  let ambiguous = CONFLICT_MARKER.test(source);
  const keep = (s) => { code += s; mask += s; };
  const comment = (s) => { const b = s.replace(/[^\n\r\u2028\u2029]/g, ' '); code += b; mask += b; };
  const literal = (s) => { code += s; mask += s.replace(/[^\n\r\u2028\u2029]/g, ' '); };
  const n = source.length;
  // The brace depth inside each `${` still open, innermost last.
  const templates = [];
  // For each `(` still open, whether it opens a statement's head.
  const parens = [];
  // The last two tokens of code. `slash` is what a `/` straight after the last would be, on its
  // line (see the `/` branch below).
  let last = { kind: 'punct', text: ';', slash: 'regex' };
  let before = last;
  // Whether a line terminator stands between the last token and the scan.
  let newline = false;
  let i = 0;
  const token = (kind, text, slash, extra) => { before = last; last = { kind, text, slash, ...extra }; newline = false; };
  const slashHere = () => (last.slash === 'division' && newline ? 'either' : last.slash);
  // A `++`, `--` or `!` straight after an operand on its line is postfix (`!` is TypeScript's
  // non-null), and divides like one; after a line break, or where a `/` would open a regular
  // expression, it is prefix, and an expression follows it.
  const prefixOrPostfix = () => (last.slash === 'division' && newline ? 'regex' : last.slash);

  // A template literal's text, from just after its opening backtick or a `}` that closes one of
  // its expressions, to its closing backtick or the next `${`.
  const templateText = () => {
    let j = i;
    while (j < n && source[j] !== '`' && !(source[j] === '$' && source[j + 1] === '{')) j += source[j] === '\\' ? 2 : 1;
    j = Math.min(j, n);
    literal(source.slice(i, j));
    i = j;
    if (i >= n) { ambiguous = true; return; }
    if (source[i] === '`') { keep('`'); i += 1; token('literal', '`', 'division'); }
    else { keep('${'); i += 2; templates.push(0); token('punct', '${', 'regex'); }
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

  // A hashbang, which TypeScript reads as a comment, opens the file or follows its byte order mark.
  const hashbang = /^\uFEFF?#!/.exec(source);
  if (hashbang) {
    i = hashbang[0].length - 2;
    keep(source.slice(0, i));
    let j = i;
    while (j < n && !isLineTerminator(source[j])) j++;
    comment(source.slice(i, j));
    i = j;
  }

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
      if (/[\n\r\u2028\u2029]/.test(source.slice(i, j))) newline = true;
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
      token('literal', c, 'division');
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
      // A `}` ends a block (a statement follows) or an object or function expression (an
      // operator follows), and only the grammar says which.
      token('punct', c, c === '{' ? 'regex' : 'either');
    } else if (c === '/') {
      // A `/` divides after an operand and opens a regular expression anywhere else, and the two
      // readings part on what follows: a quote, `/*` or `//` inside one is a literal or a comment
      // in the other. Each token notes what a `/` straight after it, on its line, would be:
      //   division  after a number, a literal, a name, a property name, `]`, a `)` that does not
      //             close a statement's head, and a postfix `++`, `--` or `!` (non-null)
      //   regex     after any other punctuator, `=>`, the `)` of `if (...)`, `while (...)`,
      //             `for (...)` or `with (...)`, a prefix `++`, `--` or `!`, and the keywords
      //             in REGEX_AFTER_WORD
      //   either    after `}`, a `>` that is not `=>` (a comparison, or the end of type
      //             arguments), and the words in EITHER_AFTER_WORD
      // A line break turns division into either: a statement can end there (`let x: string`,
      // an import, `let x`), and the `/` then opens the next one. Where it is either and a
      // regular expression would close on the line, the scan cannot tell which TypeScript reads;
      // where none would, a division is the only reading that parses.
      const end = regexEnd(i);
      let reading = slashHere();
      if (reading === 'either') {
        if (end > i) ambiguous = true;
        reading = 'division';
      }
      if (reading === 'division' || end < 0) {
        if (reading !== 'division') ambiguous = true;
        keep('/');
        i += 1;
        token('punct', '/', 'regex');
      } else {
        keep('/');
        literal(source.slice(i + 1, end));
        keep('/');
        i = end + 1;
        let j = i;
        while (j < n && isWordChar(source[j])) j++;
        keep(source.slice(i, j));
        i = j;
        token('literal', '/', 'division');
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
      if (/^\d/.test(word)) token('number', word, 'division');
      else {
        // After `.` (not the `...` of a spread) a word is a property name, keyword or not.
        const property = last.text === '.' && before.text !== '.';
        const slash = property ? 'division' : REGEX_AFTER_WORD.has(word) ? 'regex' : EITHER_AFTER_WORD.has(word) ? 'either' : 'division';
        token('word', word, slash, { property });
      }
    } else if (/\s/.test(c)) {
      if (isLineTerminator(c)) newline = true;
      keep(c);
      i += 1;
    } else if ((c === '+' || c === '-') && d === c) {
      keep(c + d);
      i += 2;
      token('punct', c + d, prefixOrPostfix());
    } else if (c === '(') {
      const head = last.kind === 'word' && !last.property
        && (HEAD_WORDS.has(last.text) || (last.text === 'await' && before.kind === 'word' && before.text === 'for' && !before.property));
      parens.push(head);
      keep(c);
      i += 1;
      token('punct', c, 'regex');
    } else if (c === ')') {
      if (parens.length === 0) ambiguous = true;
      const head = parens.pop() === true;
      keep(c);
      i += 1;
      token('punct', c, head ? 'regex' : 'division');
    } else {
      keep(c);
      i += 1;
      let slash = 'regex';
      if (c === ']') slash = 'division';
      else if (c === '!') slash = prefixOrPostfix();
      else if (c === '>' && source[i - 2] !== '=') slash = 'either';
      token('punct', c, slash);
    }
  }
  if (templates.length > 0) ambiguous = true;
  return { code, mask, ambiguous };
}

/** The source with every comment blanked to spaces, line terminators kept. */
export const withoutComments = (source) => scanSource(source).code;

const RANGE_NAME = 'SUPPORTED_CC_RANGE';
// The whole statement: the object literal is the entire initializer, with at most `as const` after
// it and then `;` or the end of the file. Anything else that continues it (`.maxTested ? a : b`,
// `|| other`, a second declarator, a cast to another type, a line that goes on without a `;`)
// could make the export something other than the object, so it is not matched.
const RANGE_DECLARATION = new RegExp(`\\bexport\\s+const\\s+${RANGE_NAME}\\s*(?::[^=;{]*)?=\\s*\\{([^{}]*)\\}(?:\\s*as\\s+const)?\\s*(?:;|$)`, 'dg');
const RANGE_USE = new RegExp(`\\b${RANGE_NAME}\\b`, 'g');
const RANGE_READ = new RegExp(`${RANGE_NAME}\\s*\\.\\s*([A-Za-z_$][\\w$]*)(?![\\w$])`, 'y');
// What may not stand straight before a read (past any `(`), or straight after it (past any `)`),
// because it writes through the read or hides one: `++`, `--`, `delete`, or the `>` of a cast
// such as `<any>` (a `>` that is not `=>`) before it; an assignment, `++`, `--`, a non-null `!`,
// `as`, `satisfies`, or the `of` or `in` of a for head after it.
const WRITES_BEFORE = /(?:\+\+|--|\bdelete|(?<!=)>)$/;
const WRITES_AFTER = /^(?:=(?![=>])|(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=|\+\+|--|!(?!=)|(?:as|satisfies|of|in)(?![\w$]))/;
// After the closing bracket of an array or object around a read: `=` or a for head's `of` or `in`
// makes that literal a destructuring pattern, and the read a place it writes.
const PATTERN_AFTER = /^(?:=(?![=>])|(?:of|in)(?![\w$]))/;
// One entry of the declared object: a plain key and a single- or double-quoted string, no escapes.
const RANGE_ENTRY = /^\s*([A-Za-z_$][\w$]*)\s*:\s*(['"])([^'"\\\n\r\u2028\u2029]*)\2\s*$/d;

// The innermost bracket open around offset `at` in `mask`, or -1 at the top level; and the offset
// of the bracket that closes the one opening at `open`, or -1.
const openAround = (mask, at) => {
  let depth = 0;
  for (let k = at - 1; k >= 0; k--) {
    if (')]}'.includes(mask[k])) depth++;
    else if ('([{'.includes(mask[k])) { if (depth === 0) return k; depth--; }
  }
  return -1;
};
const closeOf = (mask, open) => {
  let depth = 0;
  for (let k = open; k < mask.length; k++) {
    if ('([{'.includes(mask[k])) depth++;
    else if (')]}'.includes(mask[k]) && --depth === 0) return k;
  }
  return -1;
};

// Whether the mention of the name at `at` reads one of the object's own keys and nothing can write
// through it. Only `SUPPORTED_CC_RANGE.<key>` for a key the object declares, each a string: a
// method (`valueOf()` hands back the object itself, `__defineGetter__` replaces a key), or the
// object handed anywhere, could change what the module exports.
function readsOnly(mask, at, keys) {
  RANGE_READ.lastIndex = at;
  const read = RANGE_READ.exec(mask);
  if (!read || !keys.has(read[1])) return false;
  let b = at;
  while (b > 0 && /[\s(]/.test(mask[b - 1])) b--;
  if (WRITES_BEFORE.test(mask.slice(Math.max(0, b - 8), b))) return false;
  let a = RANGE_READ.lastIndex;
  while (a < mask.length && /[\s)]/.test(mask[a])) a++;
  if (WRITES_AFTER.test(mask.slice(a, a + 12))) return false;
  for (let open = openAround(mask, at); open >= 0; open = openAround(mask, open)) {
    if (mask[open] === '(') continue;
    let c = closeOf(mask, open);
    if (c < 0) return false;
    c += 1;
    while (c < mask.length && /[\s)]/.test(mask[c])) c++;
    if (PATTERN_AFTER.test(mask.slice(c, c + 4))) return false;
  }
  return true;
}

/**
 * The maxTested entry of the one SUPPORTED_CC_RANGE declaration, as
 * `{ value, start, end }` (the text between its quotes, and that text's offsets
 * in `source`), or null.
 *
 * It reads only a shape it cannot misread, and gives null, which every caller
 * treats as the failing side, for anything else. The scan (scanSource) must
 * place every character for certain. In code, outside every comment and
 * literal, the source must hold exactly one `export const SUPPORTED_CC_RANGE =
 * { ... } as const;` (`as const` optional), at the top of the module, with the
 * object literal the entire initializer; the object may hold only
 * `key: 'string'` entries with plain keys, each key once, maxTested among them;
 * and every other mention of the name must read one of those keys
 * (`SUPPORTED_CC_RANGE.min`) where nothing can write through it (readsOnly).
 * A copy of the claim in a comment or a string is not read at all. What it
 * cannot see: code that reaches the object without naming it, such as another
 * module that imports it, or this one through a computed key on its own
 * namespace, and changes it at run time. That is in the diff a reviewer reads,
 * not in this file.
 */
export function maxTestedEntry(source) {
  if (typeof source !== 'string') return null;
  const { code, mask, ambiguous } = scanSource(source);
  if (ambiguous) return null;
  const declared = [...mask.matchAll(RANGE_DECLARATION)];
  if (declared.length !== 1) return null;
  // Only a declaration at the top of the module is its export: one inside a block, a function or
  // a namespace is not.
  if (openAround(mask, declared[0].index) >= 0) return null;
  // The object's entries are read from `code`, where the strings are still there, at the offsets
  // the declaration was found at in `mask`.
  const [bodyStart, bodyEnd] = declared[0].indices[1];
  const entries = code.slice(bodyStart, bodyEnd).split(',');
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
  const at = declared[0].index + declared[0][0].indexOf(RANGE_NAME);
  for (const use of mask.matchAll(RANGE_USE)) {
    if (use.index !== at && !readsOnly(mask, use.index, keys)) return null;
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
