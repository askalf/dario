/**
 * Pure helpers used by scripts/auto-draft-drift-fix.mjs. Lives in its
 * own module so the tests can import the functions without triggering
 * the main script's top-level "read argv → patch files → emit JSON"
 * side-effect chain.
 */

import { compareRelease, isRelease, replayToken } from './_cc-release.mjs';

/**
 * Compare two dotted-numeric version strings. Returns true iff `a` is
 * strictly older than `b` (semver-ish, no pre-release handling — the
 * CC versions we compare look like `2.1.118`, no `-rc` suffix so far).
 */
export function isOlderThan(a, b) {
  const pa = a.split('.').map((x) => parseInt(x, 10));
  const pb = b.split('.').map((x) => parseInt(x, 10));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x < y) return true;
    if (x > y) return false;
  }
  return false;
}

/**
 * Patch the `maxTested` property inside a TypeScript source string.
 * Matches `maxTested: 'X.Y.Z'` or `maxTested: "X.Y.Z"` (either quote
 * style) and replaces with the new version. Returns:
 *
 *   { patched: string | null, before: string | null, after: string }
 *
 * `patched === null` when:
 *   - No `maxTested` property exists in the source (surrounding shape drifted)
 *   - The current value is NOT older than the requested new value
 *     (guard against moving backward or redundant writes)
 */
export function patchMaxTested(source, _oldVersionFromReport, newVersion) {
  const re = /(\bmaxTested\s*:\s*['"])([^'"]+)(['"])/;
  const m = re.exec(source);
  if (!m) return { patched: null, before: null, after: newVersion };
  const before = m[2];
  if (!isOlderThan(before, newVersion)) {
    return { patched: null, before, after: newVersion };
  }
  const patched = source.replace(re, `$1${newVersion}$3`);
  return { patched, before, after: newVersion };
}

/**
 * The release note for a maxTested bump. One wording, whichever PR carries
 * the bump: the one cc-drift-watch drafts, or a template rebake captured from
 * the new version.
 */
export function rangeBullet(ccVersion, before) {
  return `- **Claude Code ${ccVersion} is in the supported range.** ` +
    `\`dario doctor\` and proxy startup no longer warn that it is untested, as they did for anything newer than ${before}.`;
}

/**
 * Insert a bullet line immediately after a CHANGELOG heading. Line-
 * anchored regex avoids matching string occurrences inside HTML
 * comments. Default: matches `## [Unreleased]`. Can target a specific
 * version heading via the `heading` parameter (used by the auto-
 * release flow, where the heading has just been promoted to
 * `## [X.Y.Z] - date`).
 *
 * Returns the changelog unchanged if the target heading doesn't
 * exist — the bot isn't aggressive enough to reshape the file.
 */
export function appendUnreleased(changelog, bullet, heading = /^## \[Unreleased\]\s*$/m) {
  const re = typeof heading === 'string' ? new RegExp(`^${escapeRe(heading)}\\s*$`, 'm') : heading;
  const m = re.exec(changelog);
  if (!m || typeof m.index !== 'number') return changelog;
  // Use the heading's START position (m.index) rather than match
  // length — the regex may greedily consume trailing `\n`s via `\s*`,
  // which would make `afterHeading` skip past the heading line.
  const lineEnd = changelog.indexOf('\n', m.index);
  if (lineEnd === -1) return changelog;
  const tail = changelog.slice(lineEnd + 1);
  const insertion = `\n${bullet}\n`;
  return changelog.slice(0, lineEnd + 1) + insertion + tail;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Bump a dotted-numeric version's LAST component by 1. Pure, returns
 * a new string. Rejects versions with non-numeric segments. Used by
 * the auto-drafter to move `3.31.11` → `3.31.12` when producing a
 * release-ready PR.
 */
export function bumpPatch(version) {
  const parts = version.split('.');
  if (parts.length < 2) throw new Error(`version must have at least two segments: ${version}`);
  for (const p of parts) {
    if (!/^\d+$/.test(p)) throw new Error(`non-numeric segment in version: ${version}`);
  }
  const last = parts.length - 1;
  parts[last] = String(parseInt(parts[last], 10) + 1);
  return parts.join('.');
}

/**
 * Parse a package.json string, bump its `version` field's patch
 * component, return the updated JSON string. Preserves the original
 * object shape and two-space indentation (dario's package.json
 * convention). Throws if `version` isn't present or isn't parseable.
 */
export function bumpPackageJsonPatch(pkgJsonString) {
  const pkg = JSON.parse(pkgJsonString);
  if (typeof pkg.version !== 'string') {
    throw new Error('package.json has no version field');
  }
  const newVersion = bumpPatch(pkg.version);
  pkg.version = newVersion;
  // Preserve trailing newline — dario's package.json has one.
  return {
    content: JSON.stringify(pkg, null, 2) + '\n',
    before: JSON.parse(pkgJsonString).version,
    after: newVersion,
  };
}

/**
 * Stamp a freshly captured, scrubbed template as a bundle: `_source`, and the
 * two versions a capture vouches for, both set to `capturedVersion`, the
 * release the capturing binary reported (capture-and-bake reads it with the
 * same probe as dario's installed-version check). `_capturedVersion` is
 * written here and nowhere else (the label moves keep it), so it is what dario
 * doctor and startup compare with the installed Claude Code. Throws on a
 * missing version or the extractor's `unknown`, so no bundle claims a capture
 * release nobody established. Mutates and returns `template`.
 */
export function stampBundleProvenance(template, capturedVersion) {
  if (typeof capturedVersion !== 'string' || capturedVersion === '' || capturedVersion === 'unknown') {
    throw new Error(`no capture release to record (got ${JSON.stringify(capturedVersion)})`);
  }
  template._source = 'bundled';
  template._supportedMaxTested = capturedVersion;
  template._capturedVersion = capturedVersion;
  return template;
}

/**
 * Bump the version-LABEL fields of a baked `cc-template-data.json` *text* to
 * a new CC version, leaving the wire shape (tools, system_prompt, headers,
 * anthropic_beta, field orders) byte-for-byte untouched.
 *
 * Operates on the raw JSON text via anchored replacements — NOT
 * parse→stringify — so the resulting git diff is exactly the three label
 * lines. That surgical diff is what makes the cc-drift-template-watch
 * label-sync path safe to AUTO-MERGE: a reviewer (or branch protection) can
 * see at a glance that only version strings moved.
 *
 * Touches, and only:
 *   - `_version`                    — what check-sdk-drift.mjs compares vs npm
 *   - `_supportedMaxTested`         — drives live-fingerprint's "installed CC
 *                                     newer than tested" startup warning
 *   - `header_values['user-agent']` — only the `claude-cli/<v>` version token
 *
 * Deliberately does NOT touch `_captured` (honest "last real capture" stamp),
 * `_capturedVersion` (the Claude Code release the shape was captured on, which
 * dario doctor compares with the installed one) or `x-stainless-package-version`
 * (not version-coupled; flagged on its own if it ever drifts).
 *
 * Returns `{ text, before, after, captured }`, `captured` being the unchanged
 * `_capturedVersion`. Versions are releases as scripts/_cc-release.mjs reads
 * them, prereleases included (the domain labelSyncTarget picks targets from),
 * and the label and the user-agent token take the target's release text.
 * Throws if `target` or the current `_version` is no release, if `target`
 * does not sort strictly after the current `_version` (compareRelease), if
 * the template has no `_capturedVersion`
 * (dario would then read the moved label as the capture version and report a
 * match for a capture that never ran on `target`), or if any of the three
 * anchored fields fails to match — a no-op replace means the template shape
 * drifted out from under us, so fail loud rather than silently ship a
 * half-bumped label (the silent-no-op failure mode the hand path keeps hitting).
 */
export function bumpTemplateLabels(jsonText, targetVersion) {
  if (!isRelease(targetVersion)) {
    throw new Error(`target version must be a Claude Code release, got: ${JSON.stringify(targetVersion)}`);
  }
  const target = targetVersion.trim().replace(/^v/, '');
  const parsed = JSON.parse(jsonText);
  const current = parsed._version;
  if (typeof current !== 'string') {
    throw new Error('template JSON has no string _version field');
  }
  const captured = parsed._capturedVersion;
  if (typeof captured !== 'string' || captured === '') {
    throw new Error('template JSON has no string _capturedVersion field, so a moved label would read as a capture on the new version');
  }
  // One replay label: the user-agent token must name the release `_version`
  // does (the bake's replayLabelRefusal holds the same rule), so the forward
  // check on `_version` below is a forward check on the user-agent too.
  // Only an absent user-agent is skipped; one that is present but not a
  // string (an array, null) is a malformed bundle and refused.
  const agent = parsed.header_values?.['user-agent'];
  if (agent !== undefined && typeof agent !== 'string') {
    throw new Error(`the user-agent value is not a string (${JSON.stringify(agent)}), so the replay label cannot move`);
  }
  if (typeof agent === 'string') {
    const token = replayToken(agent);
    if (compareRelease(token, current) !== 0) {
      throw new Error(`the user-agent token ${JSON.stringify(token ?? null)} and _version ${current} disagree, so the replay label cannot move as one`);
    }
  }
  if (compareRelease(target, current) !== 1) {
    throw new Error(`refusing to bump _version ${current} → ${target} (not strictly newer)`);
  }

  // Each sub is (label, anchored-regex). Group 1 + group 2 wrap the version
  // so the replacement only swaps it, preserving quoting and spacing.
  const subs = [
    ['_version', /("_version":\s*")[^"]+(")/],
    ['_supportedMaxTested', /("_supportedMaxTested":\s*")[^"]+(")/],
  ];

  let text = jsonText;
  for (const [name, re] of subs) {
    if (!re.test(text)) {
      throw new Error(`label field not found (template shape drifted?): ${name}`);
    }
    text = text.replace(re, `$1${target}$2`);
  }
  // The user-agent is edited as its decoded value, the way the bake judged it
  // (replayToken): only the release token after `claude-cli/` changes, and
  // whatever follows it (a space, a tab) is kept byte for byte. The value is
  // found by its path, `header_values` at the top level (two-space indent, as
  // the bake writes it) then `user-agent` inside it, never by searching the
  // file for the same text (a tool schema can hold an equal property), and it
  // must decode to the value judged. Inside its JSON literal only the token's
  // bytes are swapped: the literal's own spelling before and after it (an
  // escaped `\/`, any escape in the suffix) is kept as written. A token
  // spelled with escapes of its own is refused rather than rewritten. A
  // bundle with no user-agent value (the bake allows one) has none to move.
  let agentAfter = null;
  if (typeof agent === 'string') {
    const token = replayToken(agent);
    agentAfter = `claude-cli/${target}${agent.slice(`claude-cli/${token}`.length)}`;
    const block = /^ {2}"header_values": \{\r?\n([\s\S]*?)^ {2}\}/m.exec(text);
    const line = block && /^( {4}"user-agent": )("(?:[^"\\]|\\.)*")/m.exec(block[1]);
    if (!line || JSON.parse(line[2]) !== agent) {
      throw new Error('label field not found (template shape drifted?): user-agent');
    }
    const leadEnd = rawEndOfDecodedPrefix(line[2], 'claude-cli/');
    if (leadEnd < 0 || !line[2].startsWith(token, leadEnd)) {
      throw new Error('the user-agent token is spelled with escapes in the template, so it is not moved');
    }
    const tokenAt = block.index + block[0].indexOf(block[1]) + line.index + line[1].length + leadEnd;
    text = `${text.slice(0, tokenAt)}${target}${text.slice(tokenAt + token.length)}`;
  }
  return { text, before: current, after: target, captured, agent: agentAfter };
}

/**
 * The raw offset, inside the JSON string `literal` (quotes included), at which
 * its decoded text has spelled exactly `prefix`, or -1 when the literal does
 * not decode to that prefix there. Each character is read as JSON spells it:
 * a plain character, a two-character escape (`\/`, `\\`, `\"`, `\n`) or a
 * six-character `\uXXXX` escape, so any spelling of the prefix is consumed.
 */
export function rawEndOfDecodedPrefix(literal, prefix) {
  let i = 1;
  let decoded = '';
  while (decoded.length < prefix.length && i < literal.length - 1) {
    if (literal[i] !== '\\') {
      decoded += literal[i];
      i += 1;
    } else if (literal[i + 1] === 'u') {
      const hex = literal.slice(i + 2, i + 6);
      if (!/^[0-9A-Fa-f]{4}$/.test(hex)) return -1;
      decoded += String.fromCharCode(parseInt(hex, 16));
      i += 6;
    } else {
      decoded += JSON.parse(`"${literal.slice(i, i + 2)}"`);
      i += 2;
    }
  }
  return decoded === prefix ? i : -1;
}

/**
 * A Markdown code span for `value`: a backtick run one longer than any in the
 * value as its delimiter, padded with a space when the value starts or ends
 * with a backtick, so the value always renders as one literal.
 */
export function codeSpan(value) {
  const longest = Math.max(0, ...(String(value).match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(longest + 1);
  const pad = /^`|`$/.test(value) ? ' ' : '';
  return `${fence}${pad}${value}${pad}${fence}`;
}

/**
 * The changelog note for a label move, written word for word by both label
 * movers (scripts/label-sync.mjs and scripts/auto-draft-drift-fix.mjs), from
 * bumpTemplateLabels' result: the new and the old label, the user-agent value
 * the bundle now replays (when it has one), and the release its contents were
 * captured on, which the label move does not change.
 */
export function labelNote({ after, before, captured, agent }) {
  return [
    `- **The bundled template is labelled Claude Code ${after}.** It was labelled ${before}.`,
    ...(typeof agent === 'string' ? [`Its \`user-agent\` value is ${codeSpan(agent)}.`] : []),
    `Its contents are still the ones captured on Claude Code ${captured}, the release \`dario doctor\` and proxy startup name when they use the bundle.`,
  ].join(' ');
}

/**
 * Promote the current `## [Unreleased]` section to a dated version
 * heading and insert a fresh `## [Unreleased]` above it. Mirrors the
 * CHANGELOG convention documented in the top-of-file HTML comment
 * (introduced in v3.31.10): at release time, rename Unreleased to
 * `## [X.Y.Z] - YYYY-MM-DD` and open a new Unreleased above.
 *
 * If the changelog has no `## [Unreleased]` heading, returns unchanged.
 */
export function promoteUnreleased(changelog, newVersion, date) {
  // Match the heading line only, not its line break, so the blank line under
  // it stays with the promoted section. The lookahead leaves a CRLF file's
  // `\r` in place.
  const re = /^## \[Unreleased\][ \t]*(?=\r?$)/m;
  const m = re.exec(changelog);
  if (!m || typeof m.index !== 'number') return changelog;
  const before = changelog.slice(0, m.index);
  const after = changelog.slice(m.index + m[0].length);
  const dated = `## [Unreleased]\n\n## [${newVersion}] - ${date}`;
  return before + dated + after;
}

/**
 * Mirror a version into `package-lock.json`'s two version slots (root
 * `.version` and `.packages[""].version`), returning the updated JSON text.
 *
 * The lockfile carries the package version twice, and `scripts/preflight.mjs`
 * (run by the required `validate-package-json` check) fails when either slot
 * disagrees with package.json. Every bot that bumps package.json must bump the
 * lockfile in the same commit or its own PR goes red on a defect it introduced
 * — exactly what happened to the drift PR that produced this helper
 * (`package-lock.json: version 5.5.70 ≠ package.json 5.5.71`).
 *
 * A plain version bump does NOT change the dependency graph, so re-resolving
 * with `npm install --package-lock-only` is unnecessary: these two slots
 * MIRROR package.json by definition. Writing the version into them is
 * derivation, not a guess — the same reasoning renumber-release-version.mjs
 * spells out for its own lockfile write.
 *
 * Slots that are absent are left alone rather than invented. Throws if the
 * text isn't parseable JSON, so a corrupt lockfile fails loud instead of
 * being silently skipped.
 */
export function syncLockfileVersion(lockJsonString, version) {
  if (typeof version !== 'string' || !/^\d+(?:\.\d+)+$/.test(version)) {
    throw new Error(`version must be dotted-numeric, got: ${JSON.stringify(version)}`);
  }
  const lock = JSON.parse(lockJsonString);
  if (typeof lock.version === 'string') lock.version = version;
  if (lock.packages && lock.packages[''] && typeof lock.packages[''].version === 'string') {
    lock.packages[''].version = version;
  }
  return JSON.stringify(lock, null, 2) + '\n';
}

/**
 * Build the user-facing summary for an automated compatibility update. pinnedTest says whether
 * test/compat-pinned.json lists ccVersion, and changelogEntry whether CHANGELOG.md was given an
 * entry for newDarioVersion; the body claims neither unless it is true. labelBefore, when given, is
 * the template label the PR moved from; labelSkipped, when given instead, is why the label was left
 * alone. Either one adds the one sentence about the template. capturedOn, when given with
 * labelBefore, is the template's `_capturedVersion`, which the sentence names. userAgentMoved says
 * whether the move rewrote a user-agent value (a bundle with none has none to move).
 */
export function buildPrBody(ccVersion, before, newDarioVersion, pinnedTest, changelogEntry, labelBefore = null, labelSkipped = '', capturedOn = null, userAgentMoved = true) {
  const pkg = changelogEntry
    ? `The package version is ${newDarioVersion} and the changelog has an entry for it`
    : `The package version is ${newDarioVersion}, but the changelog could not be updated and has no entry for it`;
  const contents = capturedOn
    ? `its contents are still the capture made on Claude Code ${capturedOn}, the version \`dario doctor\` compares with the installed one`
    : 'its captured contents are unchanged';
  const label = labelBefore !== null
    ? `The bundled template is labelled Claude Code ${ccVersion} (it was ${labelBefore}): ${userAgentMoved ? 'its \`user-agent\` value and \`_supportedMaxTested\` follow' : 'its \`_supportedMaxTested\` follows (it has no \`user-agent\` value to move)'}, and ${contents}.`
    : (labelSkipped ? `The bundled template label was left alone: ${labelSkipped}.` : '');
  return [
    `Claude Code ${ccVersion} is now in \`SUPPORTED_CC_RANGE\` (the ceiling was ${before}), so \`dario doctor\` and proxy startup no longer warn that it is untested.`,
    '',
    ...(label === '' ? [] : [label, '']),
    pinnedTest
      ? `${pkg}; \`test/compat-pinned.json\` lists ${ccVersion}, so \`test/compat-range.mjs\` checks it stays supported.`
      : `${pkg}; ${ccVersion} is not in \`test/compat-pinned.json\`, so this PR does not guard against the bump being reverted.`,
  ].join('\n');
}

/**
 * Add a newly supported Claude Code version to test/compat-pinned.json, the list test/compat-range.mjs
 * checks is inside the tested range. The range case reads maxTested itself, so it still passes with
 * the bump reverted; a listed version does not. Returns the new file text (the text unchanged when
 * the version is already listed), or null when the version is not x.y.z or the text is not a JSON
 * list of version strings.
 */
export function addPinnedVersion(jsonText, version) {
  const isVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v);
  if (!isVersion(version)) return null;
  let list;
  try { list = JSON.parse(jsonText); } catch { return null; }
  if (!Array.isArray(list) || !list.every(isVersion)) return null;
  if (list.includes(version)) return jsonText;
  return JSON.stringify([...list, version], null, 2) + '\n';
}
