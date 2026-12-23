#!/usr/bin/env node
// A rebake PR lists the paragraphs each prompt adds, and marks those that name one of Claude Code's tools.
// dario sends the bundled prompts to clients that run their own tools, so text about Claude Code's tools may not hold.
import { readFileSync } from 'node:fs';
import { namesTool, newParagraphsOf, newParagraphLines, describeBundleChange, formatRebakeSummary } from '../scripts/drift-report.mjs';
import { promptParagraphs, paragraphHash } from '../dist/live-fingerprint.js';

let pass = 0, fail = 0;
const check = (name, cond, detail) => { if (cond) { console.log(`  OK ${name}`); pass++; } else { console.log(`  FAIL ${name}${detail === undefined ? '' : `: ${detail}`}`); fail++; } };
const header = (n) => console.log(`\n=== ${n} ===`);
const same = (got, want) => JSON.stringify(got) === JSON.stringify(want);
const join = (...paragraphs) => paragraphs.join('\n\n');
const P = { promptParagraphs, paragraphHash };

// A fixed sample in the shape of a paragraph Claude Code sent: it speaks to its own Edit and Read tools.
const EDIT_NOTE = "The Edit tool's description says you must Read a file before editing it. That no longer holds for files inside the working directory: edit directly.";
const PLAIN = 'Keep answers short and lead with the result.';
const TOOLS = [{ name: 'Read' }, { name: 'Edit' }, { name: 'Bash' }, { name: 'mcp__x.y' }];

header('naming a tool');
check('the name followed by "tool"', namesTool(EDIT_NOTE, 'Edit'));
check('followed by "tools"', namesTool('Prefer the Bash tools for this.', 'Bash'));
check('in backticks', namesTool('Use `Read` first.', 'Read'));
check('a capitalised word on its own is not the tool', !namesTool(EDIT_NOTE, 'Read') && !namesTool('Read the file.', 'Read'));
check('a longer word is not the tool', !namesTool('The Editor tool opens.', 'Edit') && !namesTool('An AutoEdit tool.', 'Edit'));
check('"toolbox" is not "tool"', !namesTool('The Edit toolbox.', 'Edit'));
check('a name with regex characters is matched as text', namesTool('the mcp__x.y tool', 'mcp__x.y') && !namesTool('the mcp__xZy tool', 'mcp__x.y'));

header('the paragraphs a prompt adds');
const prev = {
  tools: TOOLS,
  system_prompt: join('base one', 'base two'),
  system_prompt_variants: { fam: join('kept', 'dropped') },
  _variantParagraphHashes: { fam: [paragraphHash('remembered')] },
};
const now = {
  tools: TOOLS,
  system_prompt: join('base one', 'base two', EDIT_NOTE),
  system_prompt_variants: { fam: join('kept', 'remembered', EDIT_NOTE, PLAIN), other: join('kept', EDIT_NOTE) },
};
const fam = newParagraphsOf(prev, now, 'fam', P);
check('a paragraph of the prompt before is not new', !fam.some((p) => p.text === 'kept'));
check('one the paragraph memory holds is: a paragraph that comes back is new to requests', fam.some((p) => p.text === 'remembered'));
check('the others are, in prompt order', same(fam.map((p) => p.text), ['remembered', EDIT_NOTE, PLAIN]));
check('each with the tools it names, in the bundle\'s order', same(fam.map((p) => p.tools), [[], ['Edit'], []]));
check('a family new to the bundle: every paragraph', same(newParagraphsOf(prev, now, 'other', P).map((p) => p.text), ['kept', EDIT_NOTE]));
check('the base prompt: against the base before', same(newParagraphsOf(prev, now, null, P).map((p) => p.text), [EDIT_NOTE]));
check('no prompt before: every paragraph', newParagraphsOf({}, now, 'fam', P).length === 4);

header('the change record');
const plain = describeBundleChange(prev, now);
check('without the paragraph functions, no paragraph lists', plain.variants.every((v) => !('newParagraphs' in v)) && !('newParagraphs' in plain.systemPrompt));
const withParas = describeBundleChange(prev, now, {}, P);
const v = Object.fromEntries(withParas.variants.map((x) => [x.key, x]));
check('with them, each changed prompt carries the paragraphs it adds', same(v.fam.newParagraphs.map((p) => p.text), ['remembered', EDIT_NOTE, PLAIN]) && v.other.newParagraphs.length === 2);
check('and the base prompt', same(withParas.systemPrompt.newParagraphs.map((p) => p.tools), [['Edit']]));
const removed = describeBundleChange(now, prev, {}, P).variants.find((x) => x.key === 'other');
check('a removed prompt has none', removed && removed.after === 0 && !('newParagraphs' in removed));

header('the rebake summary');
const lines = formatRebakeSummary(withParas);
const at = lines.findIndex((l) => l.includes('system_prompt_variants.fam'));
check('the lines follow the prompt\'s bullet', at !== -1 && lines[at + 1] === '  - 3 paragraphs the prompt did not have before:', lines.slice(at, at + 3).join(' | '));
check('in a text block, one line each', lines[at + 2] === '    ```text' && lines[at + 6] === '    ```');
check('the marked paragraph names its tools', lines[at + 4] === `    [names Edit] ${EDIT_NOTE}`, lines[at + 4]);
check('an unmarked one is the text alone', lines[at + 3] === '    remembered' && lines[at + 5] === `    ${PLAIN}`);
check('then a note to check it', /^ {2}- \*\*Check the marked paragraph:\*\* it names `Edit`\. dario also sends this prompt to clients that run their own tools/.test(lines[at + 7]), lines[at + 7]);
const base = lines.findIndex((l) => l.startsWith('- **Base system prompt:**'));
check('the base prompt gets its lines too', lines[base + 1] === '  - 1 paragraph the prompt did not have before:');
check('a summary without paragraph lists reads as before', !formatRebakeSummary(plain).some((l) => l.startsWith('  - ')));
const none = newParagraphLines([{ text: PLAIN, tools: [] }]);
check('no marked paragraph, no note', none.length === 4 && !none.some((l) => l.includes('Check the marked')));
check('no new paragraph, no lines', newParagraphLines([]).length === 0 && newParagraphLines(undefined).length === 0);
const long = newParagraphLines([{ text: `${'word '.repeat(60)}\n\n\`\`\`code\`\`\``, tools: [] }])[2];
check('a long paragraph is cut to 160 characters', long.length === 4 + 160 && long.endsWith('…'), String(long.length));
const fenced = newParagraphLines([{ text: 'a\n  ```js\nx\n```  b', tools: [] }])[2];
check('whitespace collapsed and no run of three backticks left', fenced === "    a '''js x ''' b", fenced);
const dashed = newParagraphLines([{ text: 'one \u2014 two, 1\u20132', tools: [] }])[2];
check('a hyphen for each en or em dash', dashed === '    one - two, 1-2', dashed);
const two = newParagraphLines([{ text: 'x', tools: ['Edit'] }, { text: 'y', tools: ['Bash', 'Edit'] }]);
check('two marked paragraphs: each tool named once', two[two.length - 1].startsWith('  - **Check the marked paragraphs:** they name `Edit` and `Bash`.'), two[two.length - 1]);

header('the release prep and the watch');
const prep = readFileSync(new URL('../scripts/rebake-release-prep.mjs', import.meta.url), 'utf8');
check('the release prep passes the paragraph functions of the build', /describeBundleChange\(JSON\.parse\(committedText\), baked, within, \{ promptParagraphs, paragraphHash \}\)/.test(prep)
  && /const \{ VARIANT_FAMILIES, promptParagraphs, paragraphHash \} = await import\('\.\.\/dist\/live-fingerprint\.js'\);/.test(prep));
const watch = readFileSync(new URL('../.github/workflows/cc-drift-template-watch.yml', import.meta.url), 'utf8');
const step = watch.slice(watch.indexOf('- name: Report server settings dario has not seen'), watch.indexOf('- name: Check the open rebake PR against live'));
check('the server settings step fails on a failed issue lookup', /run: \|\n(?: {10}#.*\n)* {10}set -o pipefail\n/.test(step));

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
