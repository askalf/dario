#!/usr/bin/env node
// Requests dario builds leave out the note that Edit needs no prior Read: the client's own Edit runs the call.
import { buildCCRequest, withoutEditReadNote, systemPromptForModel } from '../dist/cc-template.js';
import { readFileSync } from 'node:fs';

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
const build = (opts, system) => buildCCRequest(
  { model: 'claude-fable-5-2', max_tokens: 64, tools: [clientEdit], messages: [{ role: 'user', content: 'hi' }], ...(system ? { system } : {}) },
  'tag', cache, identity, opts,
).body;
const systemText = (body) => body.system.map((b) => b.text).join('\n');

const bundle = JSON.parse(readFileSync(new URL('../src/cc-template-data.json', import.meta.url), 'utf8'));
const captured = bundle.system_prompt_variants['fable-5-2'];
const at = captured.indexOf(START);
const note = at === -1 ? '' : captured.slice(at, captured.indexOf(END, at) + END.length);
check('the captured Fable 5.2 prompt carries the note, and the bundle keeps it', at !== -1 && note.endsWith(END));

const stripped = withoutEditReadNote(captured);
check('the note and the blank line before it are removed, nothing else', stripped === captured.replace(`\n\n${note}`, ''));
check('the paragraphs around it now meet', stripped.includes('risky or destructive actions.\n\n# Memory, notes and feedback'));
check('a second pass changes nothing', withoutEditReadNote(stripped) === stripped);
const other = 'One paragraph.\n\nAnother one.';
check('a prompt without the note is returned unchanged', withoutEditReadNote(other) === other);
const split = `${START}\n\nSomething else. ${END}`;
check('a start whose end is in another paragraph is left alone', withoutEditReadNote(split) === split);

const exported = systemPromptForModel('claude-fable-5-2');
check('the exported Fable 5.2 prompt leaves the note out', !exported.includes(START));
check('and keeps the paragraphs on either side', exported.includes('risky or destructive actions.\n\n# Memory, notes and feedback'));

const modes = [
  ['Claude Code tools (remap)', build({ noAutoDetect: true })],
  ['--preserve-tools', build({ preserveTools: true })],
  ['preserved on its own (a known client)', build({}, 'You are Arnie, a test client.')],
  ['--merge-tools', build({ mergeTools: true, noAutoDetect: true })],
];
for (const [label, body] of modes) {
  check(`${label}: the request leaves the note out`, !systemText(body).includes(START));
}
check('a known client is preserved on its own', JSON.stringify(modes[2][1].tools) === JSON.stringify([clientEdit]));
check('remap sends Claude Code\'s Edit definition while the client still runs its own',
  (modes[0][1].tools ?? []).some((t) => t.name === 'Edit' && t.description !== clientEdit.description));

const file = `Operator prompt.\n\n${note}`;
check('a --system-prompt file is sent as written, note included', systemText(build({ systemPrompt: file, preserveTools: true })).includes(file));

console.log(`\nedit-read-note: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
