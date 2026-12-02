// One Claude Code release domain for the bake, the label-only target and the
// label writer: the strings the installed-version probe reads
// (probeInstalledCCVersion in src/live-fingerprint.ts), whole, with an
// optional leading `v`. test/cc-release.mjs holds the probe's pattern and
// CC_RELEASE_SOURCE equal.

export const CC_RELEASE_SOURCE = '\\d+\\.\\d+\\.\\d+(?:[.\\-][\\w.\\-]+)?';
const WHOLE = new RegExp(`^v?(${CC_RELEASE_SOURCE})$`);

/**
 * { text, core: [major, minor, patch], pre: identifiers or null } for a
 * release, or null for anything else (`unknown`, two-part versions, a
 * prefixed header token). Anything after the three numbers is a prerelease.
 */
export function parseRelease(value) {
  if (typeof value !== 'string') return null;
  const m = WHOLE.exec(value.trim());
  if (!m) return null;
  const text = m[1];
  const head = /^(\d+)\.(\d+)\.(\d+)/.exec(text);
  const core = head.slice(1, 4).map(Number);
  const rest = text.slice(head[0].length);
  return { text, core, pre: rest === '' ? null : rest.slice(1).split(/[.\-]/) };
}

/** True when the value is a release in this domain. */
export function isRelease(value) {
  return parseRelease(value) !== null;
}

/**
 * -1, 0 or 1 as release a sorts before, with or after release b, or null when
 * either is not a release. The three numbers decide first; a prerelease sorts
 * before the release of the same numbers; two prereleases compare identifier
 * by identifier, numbers numerically and below words, a shorter list first.
 */
export function compareRelease(a, b) {
  const x = parseRelease(a);
  const y = parseRelease(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) {
    if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1;
  }
  if (!x.pre || !y.pre) return x.pre === y.pre ? 0 : (x.pre ? -1 : 1);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}
