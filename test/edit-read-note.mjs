#!/usr/bin/env node
// Prompts dario builds leave out the note that Edit needs no prior Read: the client's own Edit runs the call.
// The removal is checked on a fixed sample, so the test holds whichever Fable 5.2 prompt the bundle carries.
import { buildCCRequest, withoutEditReadNote, outboundSystemPrompt } from '../dist/cc-template.js';

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; console.log(`  OK ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`); }
}

const START = "The Edit tool's description says you must Read a file before editing it.";
const NOTE = `${START} That no longer holds for files inside the working directory: Edit works there without a prior Read. When you already know the exact text to replace, for example from grep or cat output, edit directly.`;
const BEFORE = 'This does not override the need for confirmation on risky or destructive actions.';
const AFTER = '# Context management\nWhen the conversation grows long, it is summarized.';
const sample = `# Doing tasks\n${BEFORE}\n\n${NOTE}\n\n${AFTER}`;
const without = `# Doing tasks\n${BEFORE}\n\n${AFTER}`;

check('the note and the blank line before it are removed, nothing else', withoutEditReadNote(sample) === without, withoutEditReadNote(sample));
check('a second pass changes nothing', withoutEditReadNote(without) === without);
check('a note that ends the prompt is removed with its blank line', withoutEditReadNote(`${BEFORE}\n\n${NOTE}`) === BEFORE);
const other = 'One paragraph.\n\nAnother one.';
check('a prompt without the note is returned unchanged', withoutEditReadNote(other) === other);
const split = `${START}\n\nSomething else. edit directly.`;
check('a start whose end is in another paragraph is left alone', withoutEditReadNote(split) === split);
check('the outbound edits take the note out', outboundSystemPrompt(sample) === without, outboundSystemPrompt(sample));

const identity = { deviceId: 'd'.repeat(64), accountUuid: 'acct', sessionId: 'sess' };
const cache = { type: 'ephemeral', ttl: '1h' };
const schema = { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] };
const clientEdit = { name: 'Edit', description: 'Edit a file. Read it first or the call fails.', input_schema: schema };
const build = (opts, system) => buildCCRequest(
  { model: 'claude-fable-5-2', max_tokens: 64, tools: [clientEdit], messages: [{ role: 'user', content: 'hi' }], ...(system ? { system } : {}) },
  'tag', cache, identity, opts,
).body;
const systemText = (body) => body.system.map((b) => b.text).join('\n');

const modes = [
  ['Claude Code tools (remap)', build({ noAutoDetect: true })],
  ['--preserve-tools', build({ preserveTools: true })],
  ['preserved on its own (a known client)', build({}, 'You are Arnie, a test client.')],
  ['--merge-tools', build({ mergeTools: true, noAutoDetect: true })],
];
for (const [label, body] of modes) {
  check(`${label}: the request carries no Edit note`, !systemText(body).includes(START));
}
check('a known client is preserved on its own', JSON.stringify(modes[2][1].tools) === JSON.stringify([clientEdit]));

const own = `Operator prompt.\n\n${NOTE}`;
check('a prompt given with --system-prompt is not edited', systemText(build({ systemPrompt: own, preserveTools: true })).includes(own));

console.log(`\nedit-read-note: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
