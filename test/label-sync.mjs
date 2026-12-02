// Unit tests for bumpTemplateLabels() in scripts/_drift-patch-helpers.mjs —
// the pure label-bump consumed by scripts/label-sync.mjs (the sdk-drift
// label-only autofix path of cc-drift-template-watch.yml).
//
// The invariant under test: bump ONLY the three version-label fields, leave
// the wire shape byte-identical, and fail loud rather than silently no-op.

import { readFileSync } from 'node:fs';
import { bumpTemplateLabels, stampBundleProvenance } from '../scripts/_drift-patch-helpers.mjs';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else      { console.log(`  FAIL ${name}`); fail++; }
}
function header(n) { console.log(`\n=== ${n} ===`); }

// A minimal stand-in for the baked template, serialized exactly the way
// capture-and-bake writes it (JSON.stringify(obj, null, 2) + '\n'). Includes
// the fields bumpTemplateLabels must NOT touch so we can assert they survive.
function fixture(version) {
  return JSON.stringify({
    _version: version,
    _captured: '2026-06-04T12:25:00.361Z',
    _source: 'bundled',
    tools: [{ name: 'Bash' }, { name: 'Read' }],
    anthropic_beta: 'claude-code-20250219,effort-2025-11-24',
    header_values: {
      'accept': 'application/json',
      'user-agent': `claude-cli/${version} (external, sdk-cli)`,
      'x-stainless-package-version': '0.94.0',
    },
    _supportedMaxTested: version,
    _capturedVersion: '2.1.150',
  }, null, 2) + '\n';
}

// ─────────────────────────────────────────────────────────────
header('bumpTemplateLabels — happy path');
{
  const { text, before, after, captured } = bumpTemplateLabels(fixture('2.1.162'), '2.1.168');
  check('before captured', before === '2.1.162');
  check('after matches input', after === '2.1.168');
  check('returns the capture version', captured === '2.1.150');

  const obj = JSON.parse(text);
  check('_version bumped', obj._version === '2.1.168');
  check('_supportedMaxTested bumped', obj._supportedMaxTested === '2.1.168');
  check('user-agent version bumped', obj.header_values['user-agent'] === 'claude-cli/2.1.168 (external, sdk-cli)');

  // Untouched fields.
  check('_captured untouched', obj._captured === '2026-06-04T12:25:00.361Z');
  check('_capturedVersion untouched', obj._capturedVersion === '2.1.150');
  check('x-stainless untouched', obj.header_values['x-stainless-package-version'] === '0.94.0');
  check('tools untouched', JSON.stringify(obj.tools) === JSON.stringify([{ name: 'Bash' }, { name: 'Read' }]));
  check('anthropic_beta untouched', obj.anthropic_beta === 'claude-code-20250219,effort-2025-11-24');

  // Old version string must be fully gone — no stray 2.1.162 anywhere.
  check('no residual old version', !text.includes('2.1.162'));
}

// ─────────────────────────────────────────────────────────────
header('bumpTemplateLabels — surgical diff (only 3 lines change)');
{
  const before = fixture('2.1.162');
  const { text } = bumpTemplateLabels(before, '2.1.168');
  const a = before.split('\n');
  const b = text.split('\n');
  check('same line count', a.length === b.length);
  let changed = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) changed++;
  check('exactly 3 lines changed', changed === 3);
}

// ─────────────────────────────────────────────────────────────
header('bumpTemplateLabels — guards');
{
  let threw;

  threw = false;
  try { bumpTemplateLabels(fixture('2.1.162'), '2.1.162'); } catch { threw = true; }
  check('rejects equal version (not newer)', threw);

  threw = false;
  try { bumpTemplateLabels(fixture('2.1.168'), '2.1.162'); } catch { threw = true; }
  check('rejects older target (no backward bump)', threw);

  threw = false;
  try { bumpTemplateLabels(fixture('2.1.162'), 'unknown'); } catch { threw = true; }
  check('rejects a target that is no release', threw);

  threw = false;
  try { bumpTemplateLabels(fixture('2.1.162'), '2.1.168-rc1'); } catch { threw = true; }
  check('takes a newer prerelease target (the release domain labelSyncTarget uses)', !threw);

  threw = false;
  try { bumpTemplateLabels(fixture('2.1.168'), '2.1.168-rc1'); } catch { threw = true; }
  check('rejects a prerelease of the current label (it sorts before it)', threw);

  // Shape drifted: no _supportedMaxTested field → must fail loud, not no-op.
  threw = false;
  const noMaxTested = JSON.stringify({
    _version: '2.1.162',
    _capturedVersion: '2.1.150',
    header_values: { 'user-agent': 'claude-cli/2.1.162 (external, sdk-cli)' },
  }, null, 2) + '\n';
  let message = '';
  try { bumpTemplateLabels(noMaxTested, '2.1.168'); } catch (e) { threw = true; message = e.message; }
  check('throws when a label field is missing', threw && message.includes('_supportedMaxTested'));

  // No capture version: a moved _version would be all dario has to go on,
  // and it would read as a capture on the target. Refuse rather than ship that.
  threw = false;
  message = '';
  const noCaptured = fixture('2.1.162').replace(/\n\s*"_capturedVersion": "2\.1\.150"/, '').replace(/,(\n\})/, '$1');
  try { bumpTemplateLabels(noCaptured, '2.1.168'); } catch (e) { threw = true; message = e.message; }
  check('throws when _capturedVersion is missing', JSON.parse(noCaptured)._capturedVersion === undefined && threw && message.includes('_capturedVersion'));
}

// ─────────────────────────────────────────────────────────────
header('stampBundleProvenance: a bake records the release it captured on');
{
  // A capture on 2.1.335 replacing a bundle whose label had been moved to
  // 2.1.334 over a 2.1.332 capture. The stamp must name the new capture.
  const scrubbed = { _version: '2.1.335', _supportedMaxTested: '2.1.334', _capturedVersion: '2.1.332', tools: [] };
  const out = stampBundleProvenance(scrubbed, '2.1.335');
  check('returns the template it stamped', out === scrubbed);
  check('_capturedVersion is the capture release', out._capturedVersion === '2.1.335');
  check('_supportedMaxTested is the capture release', out._supportedMaxTested === '2.1.335');
  check('_source is bundled', out._source === 'bundled');

  // A freshly baked bundle is one the label move accepts, and the move keeps
  // the stamp.
  const baked = JSON.stringify({ ...out, _captured: '2026-12-02T00:00:00.000Z', header_values: { 'user-agent': 'claude-cli/2.1.335 (external, sdk-cli)' } }, null, 2) + '\n';
  const moved = bumpTemplateLabels(baked, '2.1.336');
  check('a baked bundle takes a label move, which keeps the capture release', moved.captured === '2.1.335' && JSON.parse(moved.text)._capturedVersion === '2.1.335');

  // A prerelease the binary reports is a release and is recorded as such.
  check('a prerelease capture is stamped as reported', stampBundleProvenance({}, '2.1.281-beta.1')._capturedVersion === '2.1.281-beta.1');
  // No release established: nothing is stamped, so no bundle is written.
  for (const none of ['unknown', '', null, undefined]) {
    let threw = false;
    try { stampBundleProvenance({}, none); } catch { threw = true; }
    check(`refuses to stamp ${JSON.stringify(none)}`, threw);
  }

  // The bake stamps the release the capturing binary reported (the probe
  // dario's installed-version check uses), exits before stamping when the
  // binary names none, and sets the provenance fields nowhere else.
  const bake = readFileSync(new URL('../scripts/capture-and-bake.mjs', import.meta.url), 'utf8');
  const stampAt = bake.indexOf('stampBundleProvenance(scrubbed, ccVersion);');
  const refuseAt = bake.indexOf('if (!isRelease(ccVersion)) {');
  check('capture-and-bake stamps with the binary\'s reported release, once',
    (bake.match(/stampBundleProvenance\(/g) ?? []).length === 1 && stampAt > 0 && !bake.includes('stampBundleProvenance(scrubbed, captured._version)'));
  check('capture-and-bake exits before the stamp when the binary names no release',
    refuseAt > 0 && refuseAt < stampAt && /if \(!isRelease\(ccVersion\)\) \{\n[^\n]*\n\s*process\.exit\(1\);/.test(bake));
  check('capture-and-bake sets no provenance field by hand',
    !/scrubbed\._(capturedVersion|supportedMaxTested|source)\s*=/.test(bake));
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
