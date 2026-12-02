// Unit tests for drift detection + schema versioning helpers added in
// v3.17 (live-fingerprint.ts). These are pure-function tests — no CC
// binary probe runs; the `detectDrift` helper accepts an injected
// installed-version string specifically so these tests can exercise
// every drift branch without spawning a real process.

import {
  CURRENT_SCHEMA_VERSION,
  detectDrift,
  backgroundRefreshNote,
  describeTemplate,
  formatCaptureAge,
  extractTemplate,
} from '../dist/live-fingerprint.js';
import { readFileSync } from 'node:fs';
import { stampBundleProvenance } from '../scripts/_drift-patch-helpers.mjs';

let pass = 0, fail = 0;
function check(label, cond) {
  if (cond) { console.log(`  ✅ ${label}`); pass++; }
  else { console.log(`  ❌ ${label}`); fail++; }
}
function header(label) {
  console.log(`\n======================================================================`);
  console.log(`  ${label}`);
  console.log(`======================================================================`);
}

function templateFixture(overrides = {}) {
  return {
    _version: '2.1.104',
    _captured: new Date().toISOString(),
    _source: 'live',
    _schemaVersion: CURRENT_SCHEMA_VERSION,
    agent_identity: 'You are Claude Code.',
    system_prompt: 'stub',
    tools: [{ name: 'Bash', description: '', input_schema: {} }],
    tool_names: ['Bash'],
    ...overrides,
  };
}

// ======================================================================
//  detectDrift — matching versions
// ======================================================================
header('detectDrift — cache matches installed CC');
{
  const t = templateFixture({ _version: '2.1.104' });
  const r = detectDrift(t, '2.1.104');
  check('drifted=false when versions match', r.drifted === false);
  check('cachedVersion echoes template._version', r.cachedVersion === '2.1.104');
  check('installedVersion echoes override', r.installedVersion === '2.1.104');
  check('message mentions the version', r.message.includes('2.1.104'));
}

// ======================================================================
//  detectDrift — mismatched versions
// ======================================================================
header('detectDrift — cache lags installed CC');
{
  const t = templateFixture({ _version: '2.1.104' });
  const r = detectDrift(t, '2.2.0');
  check('drifted=true when versions differ', r.drifted === true);
  check('cachedVersion = captured', r.cachedVersion === '2.1.104');
  check('installedVersion = installed', r.installedVersion === '2.2.0');
  check('message identifies both versions', r.message.includes('2.1.104') && r.message.includes('2.2.0'));
  // The message is what doctor and --strict-template print too, so it states
  // the two versions and promises nothing; startup adds the refresh note.
  check('message promises no refresh', !r.message.includes('refresh'));
  check('refresh note with live capture: a capture attempt of the installed release',
    backgroundRefreshNote(r, true) === 'template drift: trying a background capture of the installed CC v2.2.0');
  check('no drift with live capture: no note', backgroundRefreshNote(detectDrift(t, '2.1.104'), true) === null);

  // A fresh live cache from 2.1.332 with 2.1.333 installed, under
  // --no-live-capture: startup keeps that live cache, so the note says only
  // that the refresh is skipped and names no template.
  const live = detectDrift(templateFixture({ _version: '2.1.332', _source: 'live' }), '2.1.333');
  const off = backgroundRefreshNote(live, false);
  check('--no-live-capture on a drifted live cache: says the refresh is skipped, names no template and promises no capture',
    live.drifted === true && off === '--no-live-capture: background live fingerprint refresh skipped' && !/bundled|capture of/.test(off));

  // The note is printed where the refresh is scheduled, after the
  // --strict-template exits, so a strict refusal never promises a capture.
  const proxySrc = readFileSync(new URL('../src/proxy.ts', import.meta.url), 'utf8');
  const strictAt = proxySrc.indexOf('if (opts.strictTemplate) {');
  const noteAt = proxySrc.indexOf('backgroundRefreshNote(drift, !opts.noLiveCapture)');
  check('proxy startup prints the refresh note after the strict-template checks',
    strictAt > 0 && noteAt > strictAt && !proxySrc.includes('background refresh will re-capture'));
}

// ======================================================================
//  detectDrift — probe unavailable
// ======================================================================
header('detectDrift — installed CC unavailable (probe returned null)');
{
  const t = templateFixture({ _version: '2.1.104' });
  const r = detectDrift(t, null);
  check('drifted=false when installed version unknown', r.drifted === false);
  check('installedVersion=null is propagated', r.installedVersion === null);
  check('message explains probe miss', r.message.toLowerCase().includes('not probed'));
}

// ======================================================================
//  detectDrift: a bundle relabelled past its capture (dario#1972)
// ======================================================================
header('detectDrift: compares the capture version, not the replay label');
{
  // A supported-range bump moves _version to 2.1.334 without capturing;
  // the shape is still the 2.1.332 capture.
  const t = templateFixture({ _version: '2.1.334', _capturedVersion: '2.1.332', _source: 'bundled' });
  const r = detectDrift(t, '2.1.334');
  check('installed == label but != capture → drifted', r.drifted === true);
  check('cachedVersion is the capture version', r.cachedVersion === '2.1.332');
  check('never claims a match', !r.message.includes('matches'));
  check('message names the capture and the installed version', r.message.includes('2.1.332') && r.message.includes('2.1.334'));

  const same = detectDrift(t, '2.1.332');
  check('installed == capture → no drift', same.drifted === false && same.message.includes('v2.1.332'));

  const blank = detectDrift(templateFixture({ _version: '2.1.104', _capturedVersion: '' }), '2.1.104');
  check('an empty _capturedVersion falls back to _version', blank.drifted === false && blank.cachedVersion === '2.1.104');
}

// ======================================================================
//  formatCaptureAge — time formatting
// ======================================================================
header('formatCaptureAge — seconds / minutes / hours / days');
{
  const now = Date.parse('2026-04-16T12:00:00.000Z');
  check('30 seconds → "30s"', formatCaptureAge(new Date(now - 30_000).toISOString(), now) === '30s');
  check('5 minutes → "5m"', formatCaptureAge(new Date(now - 5 * 60_000).toISOString(), now) === '5m');
  check('3 hours → "3h"', formatCaptureAge(new Date(now - 3 * 3600_000).toISOString(), now) === '3h');
  check('3 days → "3d"', formatCaptureAge(new Date(now - 3 * 86_400_000).toISOString(), now) === '3d');
  check('future timestamp clamped → "0s"', formatCaptureAge(new Date(now + 10_000).toISOString(), now) === '0s');
  check('unparseable string → "unknown age"', formatCaptureAge('not-a-date', now) === 'unknown age');
}

// ======================================================================
//  describeTemplate — human summary
// ======================================================================
header('describeTemplate — one-line summary');
{
  const t = templateFixture({
    _version: '2.1.104',
    _captured: new Date(Date.now() - 5 * 60_000).toISOString(),
    _source: 'live',
  });
  const s = describeTemplate(t);
  check('mentions source', s.includes('live'));
  check('mentions CC version', s.includes('2.1.104'));
  check('mentions age', /\d+[smhd]/.test(s));

  const bundled = templateFixture({ _source: 'bundled' });
  check('bundled label surfaces', describeTemplate(bundled).startsWith('bundled'));

  const undefSource = templateFixture({ _source: undefined });
  check('undefined _source falls back to "bundled"', describeTemplate(undefSource).startsWith('bundled'));

  // Variant coverage (dario#lock-step): the summary line is where a
  // variant-less template — every family silently on the base prompt —
  // becomes visible in doctor and the proxy startup line.
  check('no variants → "variants: none"', describeTemplate(t).includes('variants: none'));
  const withVariants = templateFixture({ system_prompt_variants: { fable: 'F', 'opus-5': 'O' } });
  check('variant keys are listed', describeTemplate(withVariants).includes('variants: fable+opus-5'));
  const legacyFable = templateFixture({ system_prompt_fable: 'F' });
  check('legacy system_prompt_fable folds into the listing', describeTemplate(legacyFable).includes('variants: fable'));

  // A relabelled bundle: the summary leads with the capture version and
  // names the replay label, so doctor never presents it as a 2.1.334 capture.
  const relabelled = describeTemplate(templateFixture({ _version: '2.1.334', _capturedVersion: '2.1.332', _source: 'bundled' }));
  check('relabelled: CC version is the capture version', relabelled.includes('CC v2.1.332 ('));
  check('relabelled: names the replay label', relabelled.includes('replayed as CC v2.1.334'));
  check('label == capture: no replay note', !describeTemplate(t).includes('replayed as'));
}

// ======================================================================
//  extractTemplate — new captures stamp CURRENT_SCHEMA_VERSION
// ======================================================================
header('extractTemplate — fresh captures are stamped with the current schema version');
{
  const captured = {
    method: 'POST',
    path: '/v1/messages',
    headers: {
      'x-anthropic-billing-header': 'cc_version=2.1.104; cc_session_id=s',
      'user-agent': 'claude-cli/2.1.104',
    },
    rawHeaders: ['user-agent', 'claude-cli/2.1.104', 'x-anthropic-billing-header', 'cc_version=2.1.104'],
    body: {
      system: [
        { type: 'text', text: 'billing' },
        { type: 'text', text: 'You are Claude Code.' },
        { type: 'text', text: 'system prompt body...' },
      ],
      tools: [{ name: 'Bash', description: 'run a shell', input_schema: { type: 'object' } }],
    },
  };
  const t = extractTemplate(captured);
  check('extract returned a template', t !== null);
  check('_schemaVersion stamped', t && t._schemaVersion === CURRENT_SCHEMA_VERSION);
  check('_source stamped "live"', t && t._source === 'live');
  check('_version pulled from billing header', t && t._version === '2.1.104');
  check('header_order populated from rawHeaders', Array.isArray(t && t.header_order) && t.header_order.length === 2);

  // No header names a release: the extractor says 'unknown', and the bake's
  // stamp refuses it rather than write a bundle with that capture version.
  const nameless = extractTemplate({ ...captured, headers: {}, rawHeaders: [] });
  let refused = false;
  try { stampBundleProvenance({}, nameless && nameless._version); } catch { refused = true; }
  check('a capture naming no release: extracted as "unknown", and the bake stamp refuses it', nameless && nameless._version === 'unknown' && refused);
}

// ======================================================================
//  Summary
// ======================================================================
console.log(`\n======================================================================`);
console.log(`  Results: ${pass} passed, ${fail} failed`);
console.log(`======================================================================\n`);
if (fail > 0) process.exit(1);
