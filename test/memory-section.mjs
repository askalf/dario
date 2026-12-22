#!/usr/bin/env node
// Prompts dario builds leave out Claude Code's `# Memory` section: a rebuilt request comes from a
// client that may have neither the Write tool nor the memory directory, and does not reload its index.
// The bundle keeps the section as captured.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCCRequest, withoutMemorySection, outboundSystemPrompt, resolveSystemPrompt } from '../dist/cc-template.js';
import { VARIANT_FAMILIES } from '../dist/live-fingerprint.js';

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; console.log(`  OK ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`); }
}

const BEFORE = '# Session-specific guidance\n - Skills.';
const MEM = '# Memory\n\nYou have a persistent file-based memory at `/home/user/.claude/projects/project/memory/`. Write to it with the Write tool.\n\n```markdown\n---\nname: x\n---\n```\n\nAfter writing the file, add a pointer in `MEMORY.md`.';
const AFTER = '# Context management\nWhen the conversation grows long.';
check('the section is removed up to the next heading, nothing else', withoutMemorySection(`${BEFORE}\n\n${MEM}\n\n${AFTER}`) === `${BEFORE}\n\n${AFTER}`, withoutMemorySection(`${BEFORE}\n\n${MEM}\n\n${AFTER}`));
check('a section that ends the prompt is removed with the space before it', withoutMemorySection(`${BEFORE}\n\n${MEM}`) === BEFORE);
check('a second pass changes nothing', withoutMemorySection(`${BEFORE}\n\n${AFTER}`) === `${BEFORE}\n\n${AFTER}`);
const other = `${BEFORE}\n\n# Memory, notes and feedback\nSave only what is durable.`;
check('a different heading that starts with Memory is left alone', withoutMemorySection(other) === other);
check('the outbound edits take the section out', outboundSystemPrompt(`${BEFORE}\n\n${MEM}\n\n${AFTER}`) === `${BEFORE}\n\n${AFTER}`);

const here = dirname(fileURLToPath(import.meta.url));
const bundle = JSON.parse(readFileSync(join(here, '..', 'src', 'cc-template-data.json'), 'utf-8'));
check('the bundle keeps the section as captured', [bundle.system_prompt, ...Object.values(bundle.system_prompt_variants ?? {})].some((p) => typeof p === 'string' && p.includes('\n# Memory\n')));

const identity = { deviceId: 'd'.repeat(64), accountUuid: 'acct', sessionId: 'sess' };
const schema = { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] };
const models = ['claude-opus-4-8', ...VARIANT_FAMILIES.map((f) => f.captureModel)];
for (const model of models) {
  for (const [label, opts, tools] of [
    ['Claude Code tools', { noAutoDetect: true }, undefined],
    ['client tools', { preserveTools: true }, [{ name: 'post_update', description: 'Post to a channel.', input_schema: schema }]],
  ]) {
    const body = buildCCRequest({ model, max_tokens: 64, messages: [{ role: 'user', content: 'Remember that I prefer tabs.' }], ...(tools ? { tools } : {}) }, 'tag', { type: 'ephemeral' }, identity, opts).body;
    const text = body.system.map((b) => b.text).join('\n');
    check(`${model} (${label}): no memory section and no memory directory`, !text.includes('\n# Memory\n') && !text.includes('.claude/projects/project/memory'));
  }
  for (const mode of ['partial', 'aggressive']) {
    check(`${model} ${mode}: no memory section`, !resolveSystemPrompt(mode, model).includes('\n# Memory\n'));
  }
}

console.log(`\nmemory-section: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
