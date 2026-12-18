#!/usr/bin/env node
// A prompt made only of paragraphs a family has had before is a prompt seen before, even when its whole text is new.
// Claude Code switches paragraphs of one model's prompt off and on without a release and edits others in between.
import { readFileSync } from 'node:fs';
import {
  promptParagraphs, paragraphHash, promptParagraphHashes, madeOfKnownParagraphs,
  decideVariant, variantShapeHash, KNOWN_SHAPE_RETURN_CAPTURES,
} from '../dist/live-fingerprint.js';
import { decideVariantInRun } from '../scripts/_shape-runs.mjs';

let pass = 0, fail = 0;
const check = (name, cond, detail) => { if (cond) { console.log(`  OK ${name}`); pass++; } else { console.log(`  FAIL ${name}${detail === undefined ? '' : `: ${detail}`}`); fail++; } };
const header = (n) => console.log(`\n=== ${n} ===`);
const same = (got, want) => JSON.stringify(got) === JSON.stringify(want);
const join = (...paragraphs) => paragraphs.join('\n\n');

header('paragraphs and their hashes');
{
  const text = '# Heading\nfirst line\n\n  second paragraph  \n \t\n\n\nthird';
  check('text between blank lines, trimmed, empty ones left out', same(promptParagraphs(text), ['# Heading\nfirst line', 'second paragraph', 'third']));
  check('a heading stays with the text under it', promptParagraphs('# A\nbody').length === 1);
  check('a hash is 16 hex characters', /^[0-9a-f]{16}$/.test(paragraphHash('one')));
  check('it follows the text', paragraphHash('one') !== paragraphHash('one.'));
  const hashes = promptParagraphHashes(join('b', 'a', 'b'));
  check('the hashes of a prompt are sorted, each once', same(hashes, [paragraphHash('a'), paragraphHash('b')].sort()));
  const known = promptParagraphHashes(join('a', 'b', 'c'));
  check('made of known paragraphs: fewer of them', madeOfKnownParagraphs(join('a', 'c'), known));
  check('in another order', madeOfKnownParagraphs(join('c', 'a', 'b'), known));
  check('not with one unknown', !madeOfKnownParagraphs(join('a', 'd'), known));
  check('not with one edited', !madeOfKnownParagraphs(join('a', 'b.'), known));
  check('not an empty prompt', !madeOfKnownParagraphs('', known) && !madeOfKnownParagraphs(' \n\n ', known));
}

// One family's prompts: a base, model paragraphs Claude Code can switch off, and one it sends in place of another.
const base = join('base one', 'base two');
const baseEdited = join('base one', 'base two, reworded');
const identity = 'This model is the family\'s.';
const finishing = '# Finishing work\nDo not stop early.';
const games = 'Build original games.';
const instead = 'A paragraph sent in place of the games one.';
const long = join('base one', identity, 'base two', games, finishing);
const short = join('base one', 'base two', instead);
const longEdited = join('base one', identity, 'base two, reworded', games, finishing);
const shortEdited = join('base one', 'base two, reworded', instead);
const memoryOf = (...texts) => [...new Set(texts.flatMap(promptParagraphHashes))].sort();

header('decideVariant: a prompt made of known paragraphs');
{
  const decide = (a) => decideVariant({ inherited: base, ...a });
  check('paragraphs switched off: the held prompt stays, with no memory at all',
    same(decide({ captured: join('base one', identity, 'base two'), previous: long }), { outcome: 'known-alt', store: long }));
  check('one sent in place of another, remembered: the held prompt stays',
    same(decide({ captured: short, previous: long, knownParagraphs: memoryOf(long, short) }), { outcome: 'known-alt', store: long }));
  check('the same paragraph, not remembered: stored as new',
    same(decide({ captured: short, previous: long, knownParagraphs: memoryOf(long) }), { outcome: 'fresh', store: short }));
  // The prompt Claude Code goes back to after an edit elsewhere: no remembered whole prompt equals it.
  const memory = memoryOf(long, short, shortEdited);
  const wholeKnown = [long, short, shortEdited].map(variantShapeHash);
  check('the whole text was never seen', !wholeKnown.includes(variantShapeHash(longEdited)));
  check('switched back on after an edit elsewhere: the held prompt stays',
    same(decide({ captured: longEdited, previous: shortEdited, knownHashes: wholeKnown, knownParagraphs: memory }), { outcome: 'known-alt', store: shortEdited }));
  check('the held prompt\'s own paragraphs count without being in the memory',
    same(decide({ captured: longEdited, previous: shortEdited, knownParagraphs: memoryOf(long) }), { outcome: 'known-alt', store: shortEdited }));
  check('a paragraph never seen is stored as new',
    same(decide({ captured: join(longEdited, 'a new paragraph'), previous: shortEdited, knownParagraphs: memory }).outcome, 'fresh'));
  check('an edited paragraph is stored as new',
    same(decide({ captured: longEdited.replace('Do not stop early.', 'Do not stop.'), previous: shortEdited, knownParagraphs: memory }).outcome, 'fresh'));
  check('the held prompt captured again is not counted as another',
    same(decide({ captured: long, previous: long, knownParagraphs: memoryOf(long, short) }), { outcome: 'fresh', store: long }));
  check('with no prompt held, the capture is stored',
    same(decide({ captured: short, knownParagraphs: memoryOf(long, short) }), { outcome: 'fresh', store: short }));
  check('a capture equal to the base stores nothing', same(decide({ captured: base, previous: long, knownParagraphs: memoryOf(long, base) }), { outcome: 'inherited' }));
  const wider = join('base one', 'the wider family paragraph');
  const widerAlt = join('base one', 'another prompt of the wider family');
  check('within a wider family, a known prompt of the wider one still gives the held one up',
    same(decideVariant({ captured: widerAlt, inherited: wider, previous: long, knownParagraphs: memoryOf(long, widerAlt), widerHashes: [wider, widerAlt].map(variantShapeHash) }), { outcome: 'inherited' }));
}

header('such a prompt replaces the held one after enough captures in a row');
{
  const N = KNOWN_SHAPE_RETURN_CAPTURES;
  const memory = memoryOf(long, short, shortEdited);
  const feed = (runs, captures) => captures.map((captured) =>
    decideVariantInRun(runs, 'fam', { captured, inherited: baseEdited, previous: shortEdited, knownParagraphs: memory }));
  const runs = {};
  const before = feed(runs, Array(N - 1).fill(longEdited));
  check('one capture short of the count, the held prompt stays', before.every((d) => d.outcome === 'known-alt' && d.store === shortEdited));
  check('the count is kept with the capture\'s whole-text hash', same(runs, { fam: { hash: variantShapeHash(longEdited), captures: N - 1 } }));
  const [due] = feed(runs, [longEdited]);
  check('the capture that completes the count replaces it', due.outcome === 'returned' && due.store === longEdited);
  const turns = {};
  const alternating = feed(turns, Array.from({ length: 2 * N }, (_, i) => (i % 2 ? longEdited : shortEdited)));
  check('switched on and off in turn never replaces it', alternating.every((d) => d.store === shortEdited));
  const broken = {};
  const after = feed(broken, [...Array(N - 1).fill(longEdited), join(longEdited, 'a new paragraph'), ...Array(N - 1).fill(longEdited)]);
  check('a capture with a new paragraph starts the count again', !after.some((d) => d.outcome === 'returned') && broken.fam.captures === N - 1);
}

header('the bake keeps the paragraph memory');
{
  const bake = readFileSync(new URL('../scripts/capture-and-bake.mjs', import.meta.url), 'utf8');
  check('the decision gets the family\'s paragraphs', /decideVariantInRun\(shapeRuns, key, \{[\s\S]{0,300}knownParagraphs: prevParagraphs\[key\]/.test(bake));
  check('the captured arm\'s paragraphs are kept', /capturedArmParagraphs\[key\] = promptParagraphHashes\(vScrubbed\.system_prompt\);/.test(bake));
  check('the outgoing bundle carries the unioned memory', /scrubbed\._variantParagraphHashes = paragraphs;/.test(bake));
  for (const part of ['prevParagraphs[k] ?? []', "promptParagraphHashes(prevVariants[k] ?? '')", "promptParagraphHashes(variants[k] ?? '')", 'capturedArmParagraphs[k] ?? []']) {
    check(`the union takes ${part}`, bake.includes(`...(${part})`) || bake.includes(`...${part}`));
  }
}

header('the shipped bundle\'s paragraph memory is well formed');
{
  const d = JSON.parse(readFileSync(new URL('../src/cc-template-data.json', import.meta.url), 'utf8'));
  const mem = d._variantParagraphHashes ?? {};
  check('it is there', Object.keys(mem).length > 0);
  for (const [k, list] of Object.entries(mem)) {
    check(`${k}: 16 hex characters each, sorted, each once`,
      Array.isArray(list) && list.every((h) => /^[0-9a-f]{16}$/.test(h)) && same(list, [...new Set(list)].sort()));
  }
  // The bake puts the paragraphs of every variant it stores into that family's memory.
  for (const [k, text] of Object.entries(d.system_prompt_variants ?? {})) {
    check(`${k}: its memory knows every paragraph of the variant the bundle holds`, madeOfKnownParagraphs(text, mem[k] ?? []));
  }
}

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
