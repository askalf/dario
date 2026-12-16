#!/usr/bin/env node
/**
 * A/B shape memory for per-model prompt variants — the fix for the #1095
 * rebake ping-pong.
 *
 * The measured failure: Anthropic A/B-serves alternative system-prompt arms
 * for the same model at the same CC version. Across 2026-08-23/24 the fable
 * variant flip-flopped between the SAME two byte-stable shapes (9072 and
 * 9220 chars) through FOUR auto-rebakes in ~25 hours — each hourly check
 * captured whichever arm the per-request dice rolled, compared it strictly
 * against the single baked arm, called the difference drift, and rebaked;
 * the next check rolled the other arm and did it again, forever.
 *
 * The fix: `_variantShapeHashes` records every distinct shape ever observed
 * per family. classifyVariantShape() calls a re-served known arm 'known-alt'
 * (not drift; the bake keeps its canonical), and a never-seen shape is 'new'
 * (real drift, worth a rebake). A known shape replaces the canonical only after
 * KNOWN_SHAPE_RETURN_CAPTURES captures of it in a row: Claude Code has gone
 * back to it. This file pins the classifier, the hash identity, the count and
 * the seeded bundle's invariants.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { variantShapeHash, classifyVariantShape, decideVariant, KNOWN_SHAPE_RETURN_CAPTURES } from '../dist/live-fingerprint.js';
import { readShapeRuns, writeShapeRuns, decideVariantInRun } from '../scripts/_shape-runs.mjs';

let pass = 0, fail = 0;
const check = (name, cond, detail) => { if (cond) { console.log(`  OK ${name}`); pass++; } else { console.log(`  FAIL ${name}${detail ? `: ${detail}` : ''}`); fail++; } };
const header = (n) => console.log(`\n=== ${n} ===`);

header('variantShapeHash is plain full sha256 hex');
{
  const t = 'the exact bytes matter';
  check('matches node crypto directly', variantShapeHash(t) === createHash('sha256').update(t).digest('hex'));
  check('full 64-hex digest', /^[0-9a-f]{64}$/.test(variantShapeHash(t)));
  check('byte-sensitive', variantShapeHash('a') !== variantShapeHash('a '));
}

header('classifyVariantShape: the three verdicts');
{
  const armA = 'arm A — the currently baked canonical';
  const armB = 'arm B — the other A/B arm, seen before';
  const armC = 'arm C — a shape never served until now';
  const known = [variantShapeHash(armA), variantShapeHash(armB)];
  check('byte-equal to canonical → canonical', classifyVariantShape(armA, armA, known) === 'canonical');
  check('a re-served known arm → known-alt (NOT drift)', classifyVariantShape(armB, armA, known) === 'known-alt');
  check('a never-seen shape → new (real drift)', classifyVariantShape(armC, armA, known) === 'new');
  // The exact pre-fix failure: no memory at all — every alt looks new.
  check('with no memory, an alt is (correctly) new', classifyVariantShape(armB, armA, undefined) === 'new');
  check('canonical wins even when absent from the memory', classifyVariantShape(armA, armA, []) === 'canonical');
  // A family with no baked canonical yet (first capture) is 'new' unless remembered.
  check('no canonical + unknown shape → new', classifyVariantShape(armC, undefined, known) === 'new');
  check('no canonical + known shape → known-alt', classifyVariantShape(armB, undefined, known) === 'known-alt');
}

header('the shipped bundle carries a consistent shape memory');
{
  const d = JSON.parse(readFileSync(new URL('../src/cc-template-data.json', import.meta.url), 'utf8'));
  const mem = d._variantShapeHashes;
  check('_variantShapeHashes exists', !!mem && typeof mem === 'object');
  const variants = d.system_prompt_variants || {};
  for (const [k, text] of Object.entries(variants)) {
    check(`${k}: canonical shape is in its own memory`, Array.isArray(mem[k]) && mem[k].includes(variantShapeHash(text)));
    check(`${k}: every remembered hash is full sha256 hex`, (mem[k] || []).every((h) => /^[0-9a-f]{64}$/.test(h)));
    check(`${k}: memory is sorted and duplicate-free`, JSON.stringify(mem[k]) === JSON.stringify([...new Set(mem[k])].sort()));
  }
  // The two fable arms measured in the #1095 ping-pong must both be remembered —
  // that pair IS the regression this mechanism exists to absorb.
  check('fable remembers BOTH measured A/B arms', (mem.fable || []).length >= 2);
  check('opus-5 remembers both measured arms', (mem['opus-5'] || []).length >= 2);
}

header('decideVariant: what the bake stores for one family');
{
  const base = 'the shared base prompt';
  const armA = 'arm A, the variant the bundle holds';
  const armB = 'arm B, the other A/B arm, seen before';
  const armC = 'arm C, a shape never served until now';
  const h = variantShapeHash;
  const decide = (a) => decideVariant({ inherited: base, ...a });
  const same = (got, want) => JSON.stringify(got) === JSON.stringify(want);
  check('a capture equal to the base stores nothing', same(decide({ captured: base, previous: armA }), { outcome: 'inherited' }));
  check('a first capture is stored', same(decide({ captured: armA }), { outcome: 'fresh', store: armA }));
  check('the held variant captured again stays', same(decide({ captured: armA, previous: armA, knownHashes: [h(armA)] }), { outcome: 'fresh', store: armA }));
  check('a known arm keeps the held variant (sticky)', same(decide({ captured: armB, previous: armA, knownHashes: [h(armA), h(armB)] }), { outcome: 'known-alt', store: armA }));
  check('a never-seen shape replaces it', same(decide({ captured: armC, previous: armA, knownHashes: [h(armA), h(armB)] }), { outcome: 'fresh', store: armC }));
  check('a known arm with no variant held is stored', same(decide({ captured: armB, knownHashes: [h(armB)] }), { outcome: 'fresh', store: armB }));

  // A family within another: `inherited` is the wider family's variant, and
  // the wider family's known shapes are given.
  const wider = 'the wider family variant';
  const widerAlt = 'another arm of the wider family';
  const sub = (a) => decideVariant({ inherited: wider, widerHashes: [h(wider), h(widerAlt)], ...a });
  check('within: a capture equal to the wider variant stores nothing', same(sub({ captured: wider }), { outcome: 'inherited' }));
  check('within: another known arm of the wider family stores nothing', same(sub({ captured: widerAlt }), { outcome: 'inherited' }));
  check('within: a shape of its own is stored', same(sub({ captured: armA }), { outcome: 'fresh', store: armA }));
  check('within: a capture equal to the base is stored, the wider variant is not what its models get', same(sub({ captured: base }), { outcome: 'fresh', store: base }));
  check('within: holding its own, another arm of the wider family gives it up', same(sub({ captured: widerAlt, previous: armA, knownHashes: [h(armA)] }), { outcome: 'inherited' }));
  check('within: holding its own, a wider arm also in its own memory gives it up', same(sub({ captured: widerAlt, previous: armA, knownHashes: [h(armA), h(widerAlt)] }), { outcome: 'inherited' }));
  check('within: holding its own, an arm known only to it keeps the held one', same(sub({ captured: armB, previous: armA, knownHashes: [h(armA), h(armB)] }), { outcome: 'known-alt', store: armA }));
  check('within: holding its own, the wider variant itself gives it up', same(sub({ captured: wider, previous: armA, knownHashes: [h(armA)] }), { outcome: 'inherited' }));
  check('within: a shape of its own that returns after being retired is stored again', same(sub({ captured: armA, knownHashes: [h(armA)] }), { outcome: 'fresh', store: armA }));
  check('within: with none held, a wider arm in its own memory stores nothing', same(sub({ captured: widerAlt, knownHashes: [h(widerAlt)] }), { outcome: 'inherited' }));
  check('within: holding its own, a never-seen shape replaces it', same(sub({ captured: armC, previous: armA, knownHashes: [h(armA)] }), { outcome: 'fresh', store: armC }));
}

header('a known shape captured long enough in a row replaces the held variant');
{
  const N = KNOWN_SHAPE_RETURN_CAPTURES;
  const longer = 'the prompt with a paragraph Claude Code added';
  const shorter = 'the prompt without it';
  const other = 'a third known shape';
  const unseen = 'a shape never served until now';
  const base = 'the shared base prompt';
  const h = variantShapeHash;
  const known = [longer, shorter, other].map(h);
  // One capture after another, with `longer` held throughout.
  const feed = (runs, captures) => captures.map((captured) =>
    decideVariantInRun(runs, 'fam', { captured, inherited: base, previous: longer, knownHashes: known }));
  const times = (n, text) => Array(n).fill(text);
  const outcomes = (list) => [...new Set(list.map((d) => d.outcome))].join(',');

  const runs = {};
  const before = feed(runs, times(N - 1, shorter));
  check('one capture short of the count, the held variant stays', outcomes(before) === 'known-alt' && before.every((d) => d.store === longer));
  check('the count is kept per family with the shape', JSON.stringify(runs) === JSON.stringify({ fam: { hash: h(shorter), captures: N - 1 } }));
  const [due] = feed(runs, [shorter]);
  check('the capture that completes the count replaces it', due.outcome === 'returned' && due.store === shorter);
  check('and so does the next, the bake that follows the check', feed(runs, [shorter])[0].outcome === 'returned');

  const turns = {};
  const alternating = feed(turns, Array.from({ length: 4 * N }, (_, i) => (i % 2 ? longer : shorter)));
  check('two arms served in turn never replace it', alternating.every((d) => d.store === longer));
  for (const [what, text] of [['the held variant', longer], ['another known shape', other], ['a never-seen shape', unseen], ['the base prompt', base]]) {
    const r = {};
    const after = feed(r, [...times(N - 1, shorter), text, ...times(N - 1, shorter)]);
    check(`one capture of ${what} starts the count again`, !after.some((d) => d.outcome === 'returned') && r.fam.captures === N - 1);
  }
  const two = {};
  feed(two, times(3, shorter));
  decideVariantInRun(two, 'else', { captured: other, inherited: base, previous: longer, knownHashes: known });
  check('families are counted apart', two.fam.captures === 3 && two.else.captures === 1);
  check('with nothing counted, a known shape never replaces it', outcomes(feed(undefined, times(2 * N, shorter))) === 'known-alt');

  const dir = mkdtempSync(join(tmpdir(), 'shape-runs-'));
  const file = join(dir, 'shape-runs.json');
  check('no file reads as no counts', JSON.stringify(readShapeRuns(file)) === '{}');
  writeShapeRuns(file, two);
  check('the counts come back from the file', JSON.stringify(readShapeRuns(file)) === JSON.stringify(two));
  rmSync(dir, { recursive: true, force: true });
}

header('the template watch keeps the counts between runs');
{
  const yml = readFileSync(new URL('../.github/workflows/cc-drift-template-watch.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const steps = yml.split('\n      - name: ').slice(1);
  const at = (name) => steps.findIndex((s) => s.startsWith(name + '\n'));
  const code = (name) => (steps[at(name)] ?? '').split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
  const [restore, checkAt, openPr, rebake, save] = ['Restore the prompt shape counts', 'Run drift check', 'Check the open rebake PR against live', 'Auto-rebake + open PR', 'Save the prompt shape counts'].map(at);
  check('restored before the check, saved after the bake', restore >= 0 && restore < checkAt && checkAt < rebake && rebake < save);
  // With no condition of its own a step runs only when every step before it worked.
  check('not saved after a check or a bake that failed', save > 0 && !/^ +(if|continue-on-error):/m.test(steps[save]) && ![checkAt, rebake].some((i) => /^ +continue-on-error:/m.test(steps[i])));
  // Every attempt after the first stops before it captures, so a re-run neither
  // takes up a count its run ended nor captures what no later run hears of.
  const refuse = 'Refuse a re-run';
  check('a re-run stops before anything is captured', at(refuse) === 0 && /\n        if: github\.run_attempt != '1'\n/.test(steps[0]) && /\n          exit 1\n/.test(code(refuse) + '\n')
    && yml.indexOf('\n    steps:') < yml.indexOf(`- name: ${refuse}`) && yml.indexOf(`- name: ${refuse}`) < yml.indexOf('      - uses: '));

  // The keys the steps use in run n, read from the workflow, against a store
  // that finds a key by exact name or prefix, newest first, as the cache does.
  const namer = steps[at("Name the previous run's prompt shape counts")] ?? '';
  const named = /echo "previous=([^"]+)" >> "\$GITHUB_OUTPUT"/.exec(namer)?.[1] ?? '';
  const keyOf = (i) => /\n          key: (.+)/.exec(steps[i] ?? '')?.[1] ?? '';
  const saveKey = (n) => keyOf(save).replace('${{ github.run_number }}', String(n));
  const restoreKey = (n) => keyOf(restore).replace('${{ steps.shape_runs.outputs.previous }}', named.replace('$((GITHUB_RUN_NUMBER - 1))', String(n - 1)));
  const supervisor = readFileSync(new URL('../.github/workflows/self-healing-supervisor.yml', import.meta.url), 'utf8');
  check('the supervisor that re-runs failed workflows leaves this one out', supervisor.includes('| select(.path != ".github/workflows/cc-drift-template-watch.yml")'));
  check('the previous run is named before the restore', namer.includes('\n        id: shape_runs\n') && steps.indexOf(namer) < restore);
  check('both keys are read in full', [saveKey(7), restoreKey(8)].every((k) => k !== '' && !k.includes('$')) && saveKey(7) === restoreKey(8), `${saveKey(7)} ${restoreKey(8)}`);
  check('no older counts are fallen back on', !steps[restore].includes('restore-keys:') && /\n          rm -f shape-runs\.json\n/.test(namer));

  const held = 'the prompt the bundle holds';
  const back = 'the earlier prompt';
  const watch = (n, store, captured, saved = true) => {
    const hit = [...store.keys()].reverse().find((k) => k.startsWith(restoreKey(n)));
    const runs = hit ? JSON.parse(store.get(hit)) : {};
    const { outcome } = decideVariantInRun(runs, 'fam', { captured, inherited: 'base', previous: held, knownHashes: [held, back].map(variantShapeHash) });
    if (saved) store.set(saveKey(n), JSON.stringify(runs));
    return outcome;
  };
  const N = KNOWN_SHAPE_RETURN_CAPTURES;
  const upTo = (n) => { const store = new Map(); for (let i = 1; i <= n; i++) watch(i, store, back); return store; };
  check('run after run, the count is carried to the end', watch(N, upTo(N - 1), back) === 'returned');
  {
    const store = upTo(N - 1);
    watch(N, store, held, false);
    check('a lost save of the capture that ended the count does not bring it back', watch(N + 1, store, back) === 'known-alt' && JSON.parse(store.get(saveKey(N + 1))).fam.captures === 1);
  }
  {
    const store = upTo(N - 1);
    const before = new Map(store);
    watch(N, store, held);
    check('a run that starts before the previous one has saved does not bring it back', watch(N + 1, before, back) === 'known-alt');
  }
  check('run 12 does not take the counts of run 110 for those of run 11', (() => {
    const store = new Map([[saveKey(110), JSON.stringify({ fam: { hash: variantShapeHash(back), captures: N } })]]);
    return watch(12, store, back) === 'known-alt';
  })());
  check('the check and the bake count in the file that is kept', [code('Run drift check'), code('Auto-rebake + open PR')].every((s) => s.includes('--shape-runs=shape-runs.json'))
    && [restore, save].every((i) => /\bpath: shape-runs\.json/.test(steps[i])));
  check('the check of an open PR does not count', openPr > 0 && !code('Check the open rebake PR against live').includes('--shape-runs'));
}

header('the bake script wires the classifier, not a strict !==');
{
  const bake = readFileSync(new URL('../scripts/capture-and-bake.mjs', import.meta.url), 'utf8');
  check('a returned shape is drift in check mode', /variantOutcomes\[k\] !== 'returned' && classifyVariantShape/.test(bake));
  check('the counts are written back', /writeShapeRuns\(SHAPE_RUNS_FILE, shapeRuns\)/.test(bake));
  check('bake loop decides on the captured arm with the shape memory', /decideVariantInRun\(shapeRuns, key, \{\s*captured: vScrubbed\.system_prompt,[\s\S]{0,200}knownHashes: prevMemory\[key\]/.test(bake));
  check('the bake stores what was decided', /variants\[key\] = decision\.store;/.test(bake));
  check('the outgoing bundle carries the unioned memory', /scrubbed\._variantShapeHashes = memory;/.test(bake));
  check('check mode logs known arms as not-drift', /known A\/B arm[\s\S]{0,200}not drift/.test(bake));
}

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
