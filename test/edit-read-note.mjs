#!/usr/bin/env node
// With the client's tools preserved, a request leaves out Claude Code's note that its Edit needs no prior Read.
import { buildCCRequest, withoutEditReadNote, systemPromptForModel } from '../dist/cc-template.js';

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; console.log(`  OK ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`); }
}

const START = "The Edit tool's description says you must Read a file before editing it.";
const END = 'edit directly.';
const identity = { deviceId: 'd'.repeat(64), accountUuid: 'acct', sessionId: 'sess' };
const cache = { type: 'ephemeral', ttl: '1h' };
const schema = { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] };
const clientEdit = { name: 'Edit', description: 'Edit a file. Read it first or the call fails.', input_schema: schema };
const build = (opts) => buildCCRequest(
  { model: 'claude-fable-5-2', max_tokens: 64, tools: [clientEdit], messages: [{ role: 'user', content: 'hi' }] },
  'tag', cache, identity, opts,
).body;
const systemText = (body) => body.system.map((b) => b.text).join('\n');

const bundled = systemPromptForModel('claude-fable-5-2');
const at = bundled.indexOf(START);
const note = at === -1 ? '' : bundled.slice(at, bundled.indexOf(END, at) + END.length);
check('the bundled Fable 5.2 prompt carries the note', at !== -1 && note.endsWith(END));

const stripped = withoutEditReadNote(bundled);
check('the note and the blank line before it are removed, nothing else', stripped === bundled.replace(`\n\n${note}`, ''));
check('the paragraphs around it now meet', stripped.includes('risky or destructive actions.\n\n# Memory, notes and feedback'));
check('a second pass changes nothing', withoutEditReadNote(stripped) === stripped);

const opus = systemPromptForModel('claude-opus-5-5');
check('a prompt without the note is returned unchanged', !opus.includes(START) && withoutEditReadNote(opus) === opus);
const split = `${START}\n\nSomething else. ${END}`;
check('a start whose end is in another paragraph is left alone', withoutEditReadNote(split) === split);

const preserved = build({ preserveTools: true });
check('with --preserve-tools the request leaves the note out', !systemText(preserved).includes(START));
check('and sends the client Edit as written', JSON.stringify(preserved.tools) === JSON.stringify([clientEdit]));
check('and keeps the rest of the prompt', systemText(preserved).includes(stripped));

const swapped = build({ noAutoDetect: true });
check('with Claude Code\'s tools the request keeps the note', systemText(swapped).includes(note));
check('and sends Claude Code\'s Edit, which the note is about',
  (swapped.tools ?? []).some((t) => t.name === 'Edit' && t.description !== clientEdit.description));

console.log(`\nedit-read-note: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
