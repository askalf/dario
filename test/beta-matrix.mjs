// betaForModel — full per-model golden matrix vs Claude Code 2.1.201.
//
// These are the anthropic-beta headers the installed `claude` sends for each
// model on CC 2.1.201 (`claude --print --model <m> -p hi`), verbatim. Each
// string below is exactly what CC sent for that model.
// betaForModel(GOLDEN_BASE, <model>) must reproduce it EXACTLY, order included.
//
// GOLDEN_BASE is the opus/sonnet-5 header — the same set dario bakes into
// TEMPLATE.anthropic_beta. Every other family is a transform of it, so a single
// base drives the whole matrix (the periodic re-bake keeps the base
// current; these transforms hold regardless of afk-mode's remote-config state).

import { betaForModel, DROPS } from './helpers/beta-drops.mjs';
import { FAMILY_BETA_DROPS } from '../dist/beta-family-drops.js';

let pass = 0, fail = 0;
function eq(label, got, want) {
  if (got === want) { console.log(`  ✅ ${label}`); pass++; }
  else { console.log(`  ❌ ${label}\n      got:  ${got}\n      want: ${want}`); fail++; }
}

// ── verbatim headers from CC 2.1.201 (sonnet-5 updated per CC 2.1.204) ──
const OPUS   = 'claude-code-20250219,interleaved-thinking-2025-05-14,thinking-token-count-2026-05-13,context-management-2025-06-27,prompt-caching-scope-2026-01-05,mid-conversation-system-2026-04-07,advisor-tool-2026-03-01,effort-2025-11-24,afk-mode-2026-01-31';
// CC 2.1.204 wire-drift capture: sonnet-5 == opus (mid-conversation-system included).
// The #667 drop is scoped to the sonnet-4 line (verified on sonnet 4.6, CC 2.1.201).
const SONNET46 = OPUS.split(',').filter((f) => f !== 'mid-conversation-system-2026-04-07').join(',');
const HAIKU  = 'interleaved-thinking-2025-05-14,thinking-token-count-2026-05-13,context-management-2025-06-27,prompt-caching-scope-2026-01-05,claude-code-20250219,advisor-tool-2026-03-01';
// opus + fallback-credit-2026-06-01 before afk-mode: sent from CC 2.1.220 to
// 2.1.281, gone in 2.1.282, and back in the wire-drift captures of 2026-12-22.
const FABLE  = 'claude-code-20250219,interleaved-thinking-2025-05-14,thinking-token-count-2026-05-13,context-management-2025-06-27,prompt-caching-scope-2026-01-05,mid-conversation-system-2026-04-07,advisor-tool-2026-03-01,effort-2025-11-24,fallback-credit-2026-06-01,afk-mode-2026-01-31';

// The base[1m] shape: position-2 context-1m insert. Applies to every family
// that equals the base: sonnet-5[1m] and the opus-4-x line. Written out rather than derived so a
// regression in the insert rule can't be masked by the test recomputing it the
// same wrong way.
const OPUS_1M = 'claude-code-20250219,context-1m-2025-08-07,interleaved-thinking-2025-05-14,thinking-token-count-2026-05-13,context-management-2025-06-27,prompt-caching-scope-2026-01-05,mid-conversation-system-2026-04-07,advisor-tool-2026-03-01,effort-2025-11-24,afk-mode-2026-01-31';
const FABLE_1M = 'claude-code-20250219,context-1m-2025-08-07,interleaved-thinking-2025-05-14,thinking-token-count-2026-05-13,context-management-2025-06-27,prompt-caching-scope-2026-01-05,mid-conversation-system-2026-04-07,advisor-tool-2026-03-01,effort-2025-11-24,fallback-credit-2026-06-01,afk-mode-2026-01-31';

const GOLDEN_BASE = OPUS;

console.log('\n=== the repository table still holds every removal in helpers/beta-drops.mjs ===');
for (const [family, flags] of Object.entries(DROPS)) {
  eq(family, flags.filter((f) => !(FAMILY_BETA_DROPS[family] ?? []).includes(f)).join(), '');
}

console.log('\n=== betaForModel — reproduces the live CC matrix ===');
// opus-5 takes the SAME transform as fable (live capture CC 2.1.220, and again
// on 2.1.282 and 2.1.354, when both lost and regained fallback-credit), so its expected header
// is asserted against the fable constant on purpose: if upstream ever splits
// them, this line has to split too, which is the signal we want.
eq('opus-5 (== fable set)',     betaForModel(GOLDEN_BASE, 'claude-opus-5'),      FABLE);
eq('opus-5[1m] (== fable 1m)',  betaForModel(GOLDEN_BASE, 'claude-opus-5[1m]'),  FABLE_1M);
eq('sonnet-5[1m]',              betaForModel(GOLDEN_BASE, 'claude-sonnet-5[1m]'), OPUS_1M);
eq('opus-4-8',    betaForModel(GOLDEN_BASE, 'claude-opus-4-8'),  OPUS);
eq('sonnet-5 == opus (CC 2.1.204)', betaForModel(GOLDEN_BASE, 'claude-sonnet-5'), OPUS);
eq('sonnet-4-6',  betaForModel(GOLDEN_BASE, 'claude-sonnet-4-6'), SONNET46);
eq('haiku-4-5',   betaForModel(GOLDEN_BASE, 'claude-haiku-4-5'), HAIKU);
eq('fable-5',     betaForModel(GOLDEN_BASE, 'claude-fable-5'),   FABLE);
eq('fable-5[1m]', betaForModel(GOLDEN_BASE, 'claude-fable-5[1m]'), FABLE_1M);

console.log('\n=== membership invariants (the per-model deltas) ===');
eq('sonnet-5 KEEPS mid-conversation-system (CC 2.1.204)',
  String(betaForModel(GOLDEN_BASE, 'claude-sonnet-5').includes('mid-conversation-system-2026-04-07')), 'true');
eq('sonnet-4-6 drops mid-conversation-system (#667, CC 2.1.201)',
  String(betaForModel(GOLDEN_BASE, 'claude-sonnet-4-6').includes('mid-conversation-system-2026-04-07')), 'false');
eq('haiku drops afk-mode',
  String(betaForModel(GOLDEN_BASE, 'claude-haiku-4-5').includes('afk-mode-2026-01-31')), 'false');
eq('haiku drops effort',
  String(betaForModel(GOLDEN_BASE, 'claude-haiku-4-5').includes('effort-2025-11-24')), 'false');
eq('opus-4-8 has no fallback-credit',
  String(betaForModel(GOLDEN_BASE, 'claude-opus-4-8').includes('fallback-credit-2026-06-01')), 'false');

console.log('\n=== CC 2.1.265 base: mid-conversation-tool-changes is opus/fable-only ===');
// The 2026-09-08 rebake (#1267) put mid-conversation-tool-changes-2026-07-01
// into TEMPLATE.anthropic_beta, after mid-conversation-system. That PR's own
// wire-drift capture against the installed CC 2.1.265 shows the flag on
// opus-4-8 / opus-5 / fable-5 and NOT on sonnet-5 or haiku-4-5 — so the
// transform has to strip it for the sonnet line and haiku, exactly like the
// #667 mid-conversation-system split.
const MCTC = 'mid-conversation-tool-changes-2026-07-01';
const BASE_265 = OPUS.split(',')
  .flatMap((f) => (f === 'mid-conversation-system-2026-04-07' ? [f, MCTC] : [f]))
  .join(',');
const has265 = (model) => String(betaForModel(BASE_265, model).includes(MCTC));
eq('opus-4-8 keeps mid-conversation-tool-changes', has265('claude-opus-4-8'), 'true');
eq('opus-5 keeps mid-conversation-tool-changes',   has265('claude-opus-5'),   'true');
eq('fable-5 keeps mid-conversation-tool-changes',  has265('claude-fable-5'),  'true');
eq('sonnet-5 drops mid-conversation-tool-changes (CC 2.1.265)', has265('claude-sonnet-5'), 'false');
eq('sonnet-4-6 drops mid-conversation-tool-changes',            has265('claude-sonnet-4-6'), 'false');
eq('haiku-4-5 drops mid-conversation-tool-changes',             has265('claude-haiku-4-5'),  'false');
// The strip must be surgical: with the new flag removed, every family's set is
// byte-identical to what the pre-2.1.265 base produced.
eq('sonnet-5 on 2.1.265 base == sonnet-5 on old base', betaForModel(BASE_265, 'claude-sonnet-5'), OPUS);
eq('sonnet-4-6 on 2.1.265 base == old', betaForModel(BASE_265, 'claude-sonnet-4-6'), SONNET46);
eq('haiku on 2.1.265 base == old',      betaForModel(BASE_265, 'claude-haiku-4-5'),  HAIKU);

console.log('\n=== CC 2.1.292 base: inline-tools is opus/fable-only ===');
// The CC 2.1.292 template put inline-tools-2026-09-15 into the base after
// mid-conversation-tool-changes. The wire-drift capture against CC 2.1.292
// shows it on opus-4-8 / opus-5 / fable-5 and NOT on sonnet-5 or haiku-4-5.
// BASE_292 is that capture's opus header, verbatim. CC 2.1.292 sent opus-5 and
// fable-5 the base as it is; today's transform adds fallback-credit to it.
const INLINE = 'inline-tools-2026-09-15';
const BASE_292 = 'claude-code-20250219,interleaved-thinking-2025-05-14,thinking-token-count-2026-05-13,context-management-2025-06-27,prompt-caching-scope-2026-01-05,mid-conversation-system-2026-04-07,mid-conversation-tool-changes-2026-07-01,inline-tools-2026-09-15,advisor-tool-2026-03-01,effort-2025-11-24';
const SONNET5_292 = 'claude-code-20250219,interleaved-thinking-2025-05-14,thinking-token-count-2026-05-13,context-management-2025-06-27,prompt-caching-scope-2026-01-05,mid-conversation-system-2026-04-07,advisor-tool-2026-03-01,effort-2025-11-24';
const HAIKU_292 = 'interleaved-thinking-2025-05-14,thinking-token-count-2026-05-13,context-management-2025-06-27,prompt-caching-scope-2026-01-05,claude-code-20250219,advisor-tool-2026-03-01';
eq('opus-4-8 on 2.1.292 == capture', betaForModel(BASE_292, 'claude-opus-4-8'), BASE_292);
eq('opus-5 on 2.1.292 base',  betaForModel(BASE_292, 'claude-opus-5'),  `${BASE_292},fallback-credit-2026-06-01`);
eq('fable-5 on 2.1.292 base', betaForModel(BASE_292, 'claude-fable-5'), `${BASE_292},fallback-credit-2026-06-01`);
eq('sonnet-5 on 2.1.292 == capture', betaForModel(BASE_292, 'claude-sonnet-5'), SONNET5_292);
eq('haiku-4-5 on 2.1.292 == capture', betaForModel(BASE_292, 'claude-haiku-4-5'), HAIKU_292);
eq('sonnet-4-6 drops inline-tools',
  String(betaForModel(BASE_292, 'claude-sonnet-4-6').includes(INLINE)), 'false');

console.log('\n=== afk-mode-agnostic: transforms hold when the base lacks afk-mode ===');
// Remote config can flip afk-mode off within a version; when the bake ran with
// afk-mode off, the base is 8 flags. The per-family shape must still be correct.
const BASE_NO_AFK = OPUS.split(',').filter(f => f !== 'afk-mode-2026-01-31').join(',');
eq('opus (no afk base) unchanged', betaForModel(BASE_NO_AFK, 'claude-opus-4-8'), BASE_NO_AFK);
eq('fable (no afk base) → fallback-credit at the tail',
  betaForModel(BASE_NO_AFK, 'claude-fable-5'), `${BASE_NO_AFK},fallback-credit-2026-06-01`);
eq('haiku (no afk base) → same 6-flag reorder',
  betaForModel(BASE_NO_AFK, 'claude-haiku-4-5'), HAIKU);

console.log('\n=== CC 2.1.300: dangerous-tool-use is not sent on haiku ===');
// The CC 2.1.300 wire-drift capture shows dangerous-tool-use-2026-09-03 on the
// opus base and not on haiku-4-5. With it in the base, haiku must still come
// out as the 2.1.292 capture while the other families keep the flag.
const DTU = 'dangerous-tool-use-2026-09-03';
const BASE_DTU = `${BASE_292},${DTU}`;
eq('haiku-4-5 drops dangerous-tool-use',
  String(betaForModel(BASE_DTU, 'claude-haiku-4-5').includes(DTU)), 'false');
eq('haiku-4-5 with dangerous-tool-use base == 2.1.292 capture',
  betaForModel(BASE_DTU, 'claude-haiku-4-5'), HAIKU_292);
eq('opus-4-8 keeps dangerous-tool-use', betaForModel(BASE_DTU, 'claude-opus-4-8'), BASE_DTU);
eq('sonnet-5 keeps dangerous-tool-use', betaForModel(BASE_DTU, 'claude-sonnet-5'), `${SONNET5_292},${DTU}`);

console.log('\n=== CC 2.1.354 wire-drift capture (2026-12-22), verbatim ===');
const BASE_354 = 'claude-code-20250219,interleaved-thinking-2025-05-14,context-management-2025-06-27,mid-conversation-tool-changes-2026-07-01,inline-tools-2026-09-15,advisor-tool-2026-03-01,thinking-token-count-2026-05-13,advanced-tool-use-2025-11-20,effort-2025-11-24';
const CREDIT_354 = 'claude-code-20250219,interleaved-thinking-2025-05-14,context-management-2025-06-27,mid-conversation-tool-changes-2026-07-01,inline-tools-2026-09-15,advisor-tool-2026-03-01,thinking-token-count-2026-05-13,advanced-tool-use-2025-11-20,effort-2025-11-24,fallback-credit-2026-06-01';
const SONNET5_354 = 'claude-code-20250219,interleaved-thinking-2025-05-14,context-management-2025-06-27,advisor-tool-2026-03-01,thinking-token-count-2026-05-13,advanced-tool-use-2025-11-20,effort-2025-11-24';
const HAIKU45_354 = 'interleaved-thinking-2025-05-14,context-management-2025-06-27,claude-code-20250219,advisor-tool-2026-03-01,thinking-token-count-2026-05-13,advanced-tool-use-2025-11-20';
eq('opus-4-8 on 2.1.354 == capture',  betaForModel(BASE_354, 'claude-opus-4-8'),  BASE_354);
eq('opus-5 on 2.1.354 == capture',    betaForModel(BASE_354, 'claude-opus-5'),    CREDIT_354);
eq('fable-5 on 2.1.354 == capture',   betaForModel(BASE_354, 'claude-fable-5'),   CREDIT_354);
eq('sonnet-5 on 2.1.354 == capture',  betaForModel(BASE_354, 'claude-sonnet-5'),  SONNET5_354);
eq('haiku-4-5 on 2.1.354 == capture', betaForModel(BASE_354, 'claude-haiku-4-5'), HAIKU45_354);

console.log(`\n${fail === 0 ? '✅ PASS' : '❌ FAIL'} — ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
