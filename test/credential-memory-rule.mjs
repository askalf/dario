#!/usr/bin/env node
// Credential memory rule guard.
//
// A prompt that has the agent keep a persistent file-based memory must forbid
// saving a password, token or key there: a memory file is a plaintext copy on
// disk that outlives the session. CC 2.1.346 dropped that sentence from its base
// prompt while keeping the memory section. withCredentialMemoryRule restores it
// where the exported prompts are built, leaving the baked template as captured.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  withCredentialMemoryRule,
  outboundSystemPrompt,
  CREDENTIAL_MEMORY_RULE,
  CC_SYSTEM_PROMPT,
  CC_SYSTEM_PROMPT_FABLE,
  CC_SYSTEM_PROMPT_OPUS5,
  CC_SYSTEM_PROMPT_SONNET5,
  CC_TEMPLATE,
  systemPromptForModel,
  resolveSystemPrompt,
} from '../dist/cc-template.js';
import { VARIANT_FAMILIES } from '../dist/live-fingerprint.js';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { console.log(`  ✅ ${name}`); pass++; }
  else { console.log(`  ❌ ${name}`); fail++; }
}

console.log('\n=== withCredentialMemoryRule ===');
const MEM = '# Memory\n\nYou have a persistent file-based memory.\n\nBefore saving, check for an existing file.';
const NEXT = '\n\n# Context management\nWhen the conversation grows long.';
const mid = withCredentialMemoryRule(`intro\n${MEM}${NEXT}`);
check('rule added inside the memory section', mid === `intro\n${MEM}\n\n${CREDENTIAL_MEMORY_RULE}${NEXT}`);
const last = withCredentialMemoryRule(`intro\n${MEM}\n`);
check('rule added when memory is the last section', last === `intro\n${MEM}\n\n${CREDENTIAL_MEMORY_RULE}`);
check('idempotent', withCredentialMemoryRule(mid) === mid);
const held = `intro\n# Memory\n\n${CREDENTIAL_MEMORY_RULE} When a saved fact changes, update it.${NEXT}`;
check('a prompt that already holds the rule is unchanged', withCredentialMemoryRule(held) === held);
const noMem = `intro\n# Harness\n - text${NEXT}`;
check('a prompt without a memory section is unchanged', withCredentialMemoryRule(noMem) === noMem);
check('empty string is safe', withCredentialMemoryRule('') === '');

// Fable 5.2 has a second section on what to save. It stays when `# Memory` goes, so it needs the rule.
const NOTES = '# Memory, notes and feedback\nThis adds to the Memory section. Save only what is durable.';
check('the notes and feedback section gets the rule', withCredentialMemoryRule(`intro\n${NOTES}${NEXT}`) === `intro\n${NOTES}\n\n${CREDENTIAL_MEMORY_RULE}${NEXT}`);
check('an empty section gets the rule, not the section after it', withCredentialMemoryRule('intro\n# Memory\n# Context\ntext') === `intro\n# Memory\n\n${CREDENTIAL_MEMORY_RULE}\n\n# Context\ntext`);
check('a heading that only starts like a memory section is not one', withCredentialMemoryRule(`intro\n# Memory limits\ntext${NEXT}`) === `intro\n# Memory limits\ntext${NEXT}`);
check('outbound: the memory section goes, the notes section stays with the rule',
  outboundSystemPrompt(`intro\n${MEM}\n\n${NOTES}${NEXT}`) === `intro\n${NOTES}\n\n${CREDENTIAL_MEMORY_RULE}${NEXT}`);

// The outbound prompts leave the `# Memory` section out (test/memory-section.mjs).
console.log('\n=== the bundle stays as captured ===');
const here = dirname(fileURLToPath(import.meta.url));
const bundle = JSON.parse(readFileSync(join(here, '..', 'src', 'cc-template-data.json'), 'utf-8'));
const builtFromBundle = outboundSystemPrompt(bundle.system_prompt);
check('bundled prompt goes out without a memory section', !builtFromBundle.includes('\n# Memory\n'));

console.log('\n=== an exported prompt that says what to save carries the rule ===');
const hasMemory = (p) => /\n# Memory(?:, notes and feedback)?\n/.test(p);
for (const [name, p] of [
  ['base', CC_SYSTEM_PROMPT],
  ['fable', CC_SYSTEM_PROMPT_FABLE],
  ['opus-5', CC_SYSTEM_PROMPT_OPUS5],
  ['sonnet-5', CC_SYSTEM_PROMPT_SONNET5],
]) {
  check(`${name} keeps the credential rule`, !hasMemory(p) || p.includes(CREDENTIAL_MEMORY_RULE));
}
const models = ['claude-opus-4-8', ...VARIANT_FAMILIES.map((f) => f.captureModel)];
for (const m of models) {
  const p = systemPromptForModel(m);
  check(`systemPromptForModel(${m}) keeps the rule`, !hasMemory(p) || p.includes(CREDENTIAL_MEMORY_RULE));
  const r = resolveSystemPrompt(undefined, m);
  check(`resolveSystemPrompt(default, ${m}) keeps the rule`, !hasMemory(r) || r.includes(CREDENTIAL_MEMORY_RULE));
}
check('the base prompt goes out without its memory section',
  !hasMemory(CC_SYSTEM_PROMPT) && (CC_TEMPLATE.system_prompt ?? '') !== CC_SYSTEM_PROMPT);

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
