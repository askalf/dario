// One Claude Code release domain for the bake, the label-only target and the
// label writer: the strings the installed-version probe reads
// (probeInstalledCCVersion in src/live-fingerprint.ts), whole, with an
// optional leading `v`. test/cc-release.mjs holds the probe's pattern and
// CC_RELEASE_SOURCE equal.

export const CC_RELEASE_SOURCE = '\\d+\\.\\d+\\.\\d+(?:[.\\-][\\w.\\-]+)?';
const WHOLE = new RegExp(`^v?(${CC_RELEASE_SOURCE})$`);

/**
 * { text, core: dotted numbers as digit strings, pre: identifiers or null }
 * for a release, or null for anything else (`unknown`, two-part versions, a
 * prefixed header token). Further all-numeric dotted parts (`2.1.1.4`) extend
 * the numbers; any other suffix (`-beta.1`, `-123`, `.rc1`) is a prerelease.
 */
export function parseRelease(value) {
  if (typeof value !== 'string') return null;
  const m = WHOLE.exec(value.trim());
  if (!m) return null;
  const text = m[1];
  const head = /^\d+\.\d+\.\d+(?:\.\d+)*(?=$|[.\-])/.exec(text);
  if (!head) return null;
  const rest = text.slice(head[0].length);
  return { text, core: head[0].split('.'), pre: rest === '' ? null : rest.slice(1).split(/[.\-]/) };
}

/** True when the value is a release in this domain. */
export function isRelease(value) {
  return parseRelease(value) !== null;
}

/**
 * -1, 0 or 1 for two digit strings by numeric value, at any length and with
 * leading zeros ignored (`01` equals `1`).
 */
function compareDigits(p, q) {
  const a = p.replace(/^0+(?=\d)/, '');
  const b = q.replace(/^0+(?=\d)/, '');
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return a === b ? 0 : (a < b ? -1 : 1);
}

/**
 * -1, 0 or 1 as release a sorts before, with or after release b, or null when
 * either is not a release. The dotted numbers decide first, part by part, a
 * missing part counting as 0; a prerelease sorts before the release of the
 * same numbers; two prereleases compare identifier by identifier, numbers
 * numerically (compareDigits) and below words, a shorter list first.
 */
export function compareRelease(a, b) {
  const x = parseRelease(a);
  const y = parseRelease(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i++) {
    const c = compareDigits(x.core[i] ?? '0', y.core[i] ?? '0');
    if (c !== 0) return c;
  }
  if (!x.pre || !y.pre) return x.pre === y.pre ? 0 : (x.pre ? -1 : 1);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) {
      const c = compareDigits(p, q);
      if (c !== 0) return c;
      continue;
    }
    if (pn !== qn) return pn ? -1 : 1;
    if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * The release token of a decoded, replayed user-agent value, or null for any
 * other shape. The one accepted shape: `claude-cli/` at the very start, then
 * a release as the domain spells it (CC_RELEASE_SOURCE, an optional leading
 * `v`), then the end of the value or whitespace (a space, a tab) and anything
 * after it. A token run into another character (`2.1.334"x`, `2.1.334;x`) is
 * no token. The bake (replayLabelRefusal) and the label writer
 * (bumpTemplateLabels) both read the token here, so a user-agent one accepts
 * the other can move. A bundle may have no user-agent value at all; both
 * allow that, and the writer then has none to move.
 */
const REPLAY = new RegExp(`^claude-cli/(v?${CC_RELEASE_SOURCE})(?=$|\\s)`);
export function replayToken(userAgent) {
  if (typeof userAgent !== 'string') return null;
  return REPLAY.exec(userAgent)?.[1] ?? null;
}
