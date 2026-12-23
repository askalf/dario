#!/usr/bin/env node
// Prompts dario builds keep the rule to confirm before an outward-facing action, also where the captured prompt dropped it.
// The edit is checked on fixed samples, so the test holds whichever Sonnet 5.5 prompt the bundle carries.
import { buildCCRequest, withOutwardConfirmRule, outboundSystemPrompt, resolveSystemPrompt, OUTWARD_CONFIRM_RULE, OUTWARD_CONFIRM_PRECEDENCE, CC_TEMPLATE } from '../dist/cc-template.js';
import { promptVariantsOf } from '../dist/live-fingerprint.js';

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

check('the rule is put back directly before the sentence on sending content outward, nothing else', withOutwardConfirmRule(dropped) === kept, withOutwardConfirmRule(dropped));
check('a second pass changes nothing', withOutwardConfirmRule(kept) === kept);
check('a prompt that opens with the paragraph gets the rule', withOutwardConfirmRule(REST) === `${OUTWARD_CONFIRM_RULE} ${REST}`);
const other = 'One paragraph.\n\nAnother one.';
check('a prompt without the sentence is returned unchanged', withOutwardConfirmRule(other) === other);
check('a sentence that does not open its paragraph gets the rule directly before it', withOutwardConfirmRule(`${BEFORE} ${REST}`) === `${BEFORE} ${OUTWARD_CONFIRM_RULE} ${REST}`);
check('an indented paragraph gets the rule', withOutwardConfirmRule(`${BEFORE}\n\n ${REST}`) === `${BEFORE}\n\n ${OUTWARD_CONFIRM_RULE} ${REST}`);
check('the outbound edits put the rule back', outboundSystemPrompt(dropped) === kept, outboundSystemPrompt(dropped));

const identity = { deviceId: 'd'.repeat(64), accountUuid: 'acct', sessionId: 'sess' };
const cache = { type: 'ephemeral', ttl: '1h' };
const build = (model, opts) => buildCCRequest(
  { model, max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] },
  'tag', cache, identity, opts,
).body;
const systemText = (body) => body.system.map((b) => b.text).join('\n');

// The bundled prompts, as sent. The long-form Sonnet 5 prompt has no such paragraph and words its
// own rule, so it is not in this list; Sonnet 5.6 is once the bundle holds a prompt of its own for it.
// A prompt that also tells the agent to state a concern and do the work (Opus 5, Sonnet 5.5) carries
// the precedence sentence between the rule and the sentence on sending content outward.
const PROCEED = /state the (?:specific consequence|concern) in a sentence or two/;
const ruleAt = (text) => (PROCEED.test(text)
  ? `${OUTWARD_CONFIRM_RULE} ${OUTWARD_CONFIRM_PRECEDENCE} ${START}`
  : `${OUTWARD_CONFIRM_RULE} ${START}`);
const sonnet56 = promptVariantsOf(CC_TEMPLATE)['sonnet-5-6'] ? ['claude-sonnet-5-6'] : [];
for (const model of ['claude-sonnet-5-5', ...sonnet56, 'claude-opus-5-5', 'claude-opus-5-6', 'claude-haiku-5-5', 'claude-fable-5-2']) {
  const text = systemText(build(model, { noAutoDetect: true }));
  check(`${model}: the request carries the rule once`, text.split(OUTWARD_CONFIRM_RULE).length === 2, text.split(OUTWARD_CONFIRM_RULE).length - 1);
  check(`${model}: the rule comes directly before the sentence`, text.includes(ruleAt(text)));
  check(`${model}: the precedence sentence goes out exactly where the prompt tells the agent to proceed`,
    text.split(OUTWARD_CONFIRM_PRECEDENCE).length === (PROCEED.test(text) ? 2 : 1));
}

// The rule takes precedence over a later direction to state the concern and do the work.
const proceeding = `${BEFORE}\n\n${REST}\n\nWhen something about a request concerns you, state the specific consequence in a sentence or two and do the work.`;
const ordered = withOutwardConfirmRule(proceeding);
check('a prompt that says to proceed gets the precedence sentence right after the rule',
  ordered === `${BEFORE}\n\n${OUTWARD_CONFIRM_RULE} ${OUTWARD_CONFIRM_PRECEDENCE} ${REST}\n\nWhen something about a request concerns you, state the specific consequence in a sentence or two and do the work.`, ordered);
check('the precedence sentence comes before the direction to proceed', ordered.indexOf(OUTWARD_CONFIRM_PRECEDENCE) < ordered.search(PROCEED));
check('a second pass on it changes nothing', withOutwardConfirmRule(ordered) === ordered);
const heldRule = `${BEFORE}\n\n${OUTWARD_CONFIRM_RULE} ${REST}\n\nIf you find a problem, state the concern in a sentence or two, then keep building.`;
check('a prompt that already holds the rule still gets the precedence sentence',
  withOutwardConfirmRule(heldRule).includes(`${OUTWARD_CONFIRM_RULE} ${OUTWARD_CONFIRM_PRECEDENCE} ${REST}`));
check('a prompt with neither the rule nor the outward sentence is unchanged, proceed direction or not',
  withOutwardConfirmRule('State the concern in a sentence or two and do the work.') === 'State the concern in a sentence or two and do the work.');

// The partial mode keeps the paragraph and its rule. The aggressive mode removes the paragraph, as it
// did when the capture held the rule.
const partial = resolveSystemPrompt('partial', 'claude-sonnet-5-5');
check('partial mode: the Sonnet 5.5 prompt carries the rule', partial.includes(ruleAt(partial)));
for (const model of ['claude-sonnet-5-5', 'claude-sonnet-5-6']) {
  const aggressive = resolveSystemPrompt('aggressive', model);
  check(`aggressive mode: the ${model} prompt has neither the rule, the precedence sentence nor the sentence`,
    !aggressive.includes(OUTWARD_CONFIRM_RULE) && !aggressive.includes(OUTWARD_CONFIRM_PRECEDENCE) && !aggressive.includes(START));
}

check('a prompt given with --system-prompt is not edited', systemText(build('claude-sonnet-5-5', { systemPrompt: dropped, preserveTools: true })).includes(dropped));

console.log(`\noutward-confirm-rule: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
