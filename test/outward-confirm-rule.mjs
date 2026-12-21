#!/usr/bin/env node
// Prompts dario builds keep the rule to confirm before an outward-facing action, also where the captured prompt dropped it.
// The edit is checked on fixed samples, so the test holds whichever Sonnet 5.5 prompt the bundle carries.
import { buildCCRequest, withOutwardConfirmRule, outboundSystemPrompt, OUTWARD_CONFIRM_RULE } from '../dist/cc-template.js';

let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; console.log(`  OK ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail === undefined ? '' : ` :: ${detail}`}`); }
}

const START = 'Sending content to an external service publishes it;';
const REST = `${START} it may be cached or indexed even if later deleted. Before deleting or overwriting, look at the target.`;
const BEFORE = 'Use they/them when pronouns are not stated.';
const AFTER = 'The user knows their situation better than you do. State the concern and do the work.';
const dropped = `${BEFORE}\n\n${REST}\n\n${AFTER}`;
const kept = `${BEFORE}\n\n${OUTWARD_CONFIRM_RULE} ${REST}\n\n${AFTER}`;

check('the rule is put back as the first sentence of the outward-actions paragraph, nothing else', withOutwardConfirmRule(dropped) === kept, withOutwardConfirmRule(dropped));
check('a second pass changes nothing', withOutwardConfirmRule(kept) === kept);
check('a prompt that opens with the paragraph gets the rule', withOutwardConfirmRule(REST) === `${OUTWARD_CONFIRM_RULE} ${REST}`);
const other = 'One paragraph.\n\nAnother one.';
check('a prompt without the paragraph is returned unchanged', withOutwardConfirmRule(other) === other);
const inside = `${BEFORE} Confirm before you post. ${REST}`;
check('the sentence inside another paragraph is left alone', withOutwardConfirmRule(inside) === inside);
check('the outbound edits put the rule back', outboundSystemPrompt(dropped) === kept, outboundSystemPrompt(dropped));

const identity = { deviceId: 'd'.repeat(64), accountUuid: 'acct', sessionId: 'sess' };
const cache = { type: 'ephemeral', ttl: '1h' };
const build = (model, opts) => buildCCRequest(
  { model, max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] },
  'tag', cache, identity, opts,
).body;
const systemText = (body) => body.system.map((b) => b.text).join('\n');

// The bundled prompts, as sent. The long-form Sonnet 5 prompt has no such paragraph and words its
// own rule, so it is not in this list.
for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']) {
  const text = systemText(build(model, { noAutoDetect: true }));
  check(`${model}: the request carries the rule once`, text.split(OUTWARD_CONFIRM_RULE).length === 2, text.split(OUTWARD_CONFIRM_RULE).length - 1);
  check(`${model}: the rule opens the outward-actions paragraph`, text.includes(`${OUTWARD_CONFIRM_RULE} ${START}`));
}

check('a prompt given with --system-prompt is not edited', systemText(build('claude-sonnet-5-5', { systemPrompt: dropped, preserveTools: true })).includes(dropped));

console.log(`\noutward-confirm-rule: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
