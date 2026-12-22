#!/usr/bin/env node
// Prompts dario builds leave out Claude Code's `# Memory` section. It points the agent at a memory
// directory Claude Code provisions and at Claude Code's Write tool; a client whose request dario
// rebuilds has neither, and brings its own memory instructions in its own system text if it has any.
// The removal is checked on fixed samples, and on requests built from the bundle with client tools only.
import { buildCCRequest, withoutMemorySection, outboundSystemPrompt, CC_TEMPLATE } from '../dist/cc-template.js';
import { promptVariantsOf } from '../dist/live-fingerprint.js';

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; console.log(`  OK ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`); }
}

const BEFORE = '# Session-specific guidance\n - When the user types a skill name, invoke it.';
const MEM = '# Memory\n\nYou have a persistent file-based memory at `/home/user/memory/`. Write to it directly with the Write tool.\n\nAfter writing the file, add a pointer in `MEMORY.md`.';
const AFTER = '# Context management\nWhen the conversation grows long, it is summarized.';
const sample = `intro\n\n${BEFORE}\n\n${MEM}\n\n${AFTER}`;
const without = `intro\n\n${BEFORE}\n\n${AFTER}`;

check('the section is removed, nothing else', withoutMemorySection(sample) === without, withoutMemorySection(sample));
check('a second pass changes nothing', withoutMemorySection(without) === without);
check('a section that ends the prompt is removed with the blank lines before it', withoutMemorySection(`intro\n\n${BEFORE}\n\n${MEM}\n`) === `intro\n\n${BEFORE}`);
const notes = 'intro\n\n# Memory, notes and feedback\nThis adds to the Memory section.';
check('a heading that only starts with Memory is left alone', withoutMemorySection(notes) === notes);
check('a prompt without the section is returned unchanged', withoutMemorySection('One.\n\nTwo.') === 'One.\n\nTwo.');
check('the outbound edits take the section out', outboundSystemPrompt(sample) === without, outboundSystemPrompt(sample));

// The bundle holds the section as captured; the prompts sent never do.
const variants = promptVariantsOf(CC_TEMPLATE);
check('the Sonnet 5.6 capture is held intact, memory section included',
  !variants['sonnet-5-6'] || variants['sonnet-5-6'].includes('\n# Memory\n'));

const identity = { deviceId: 'd'.repeat(64), accountUuid: 'acct', sessionId: 'sess' };
const cache = { type: 'ephemeral', ttl: '1h' };
const writeFile = {
  name: 'write_file',
  description: 'Write a file.',
  input_schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
};
const systemText = (body) => body.system.map((b) => b.text).join('\n');
const MEMORY_LINES = ['\n# Memory\n', 'persistent file-based memory', 'MEMORY.md'];
for (const model of ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-sonnet-5-5', 'claude-opus-4-8']) {
  for (const [label, opts] of [['client tools only', {}], ['--preserve-tools', { preserveTools: true }]]) {
    const body = buildCCRequest(
      { model, max_tokens: 64, tools: [writeFile], messages: [{ role: 'user', content: 'Remember that I prefer tabs.' }] },
      'tag', cache, identity, opts,
    ).body;
    const text = systemText(body);
    check(`${model}, ${label}: no Claude Code memory section goes out`, MEMORY_LINES.every((l) => !text.includes(l)));
  }
}

// A client that sets up its own memory keeps it: its system text is sent as written.
const own = 'Keep notes in notes/ with the write_file tool.\n\n# Memory\nSave each preference as one file.';
const withOwn = systemText(buildCCRequest(
  { model: 'claude-sonnet-5-6', max_tokens: 64, system: own, tools: [writeFile], messages: [{ role: 'user', content: 'hi' }] },
  'tag', cache, identity, { preserveTools: true },
).body);
check('a client memory setup in its own system text goes out as written', withOwn.includes(own));

console.log(`\nmemory-section: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
