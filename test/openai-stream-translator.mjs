// createOpenAIStreamTranslator — per-request tool-call state isolation (#642-audit).
//
// The translator used to keep tool-call index/id in module globals, so two
// concurrent /v1/chat/completions streams with tool_use blocks cross-
// contaminated each other's counters and emitted malformed OpenAI tool_calls
// deltas. These tests interleave two independent translators and assert their
// state never bleeds.

import { createOpenAIStreamTranslator } from '../dist/proxy.js';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else      { console.log(`  FAIL ${name}`); fail++; }
}
function header(n) { console.log(`\n=== ${n} ===`); }

const D = (obj) => `data: ${JSON.stringify(obj)}`;
const start = (id, name) => D({ type: 'content_block_start', content_block: { type: 'tool_use', id, name } });
const stop = () => D({ type: 'content_block_stop' });
// pull the emitted tool_calls[0].index out of a translated OpenAI SSE frame
function toolIndex(frame) {
  const m = frame && frame.match(/"index":(\d+),"id"/);
  return m ? Number(m[1]) : (frame && frame.match(/"tool_calls":\[\{"index":(\d+)/) ? Number(RegExp.$1) : null);
}

header('single translator advances tool index across blocks');
{
  const t = createOpenAIStreamTranslator();
  const f0 = t(start('call_a', 'foo'));
  check('first tool_use -> index 0', toolIndex(f0) === 0);
  t(stop());
  const f1 = t(start('call_b', 'bar'));
  check('second tool_use -> index 1', toolIndex(f1) === 1);
}

header('two concurrent translators keep independent state (the #642 fix)');
{
  const a = createOpenAIStreamTranslator();
  const b = createOpenAIStreamTranslator();
  // Interleave: A starts a tool, B starts a tool, A closes + starts a 2nd,
  // B closes + starts a 2nd. If state were shared, indices would collide.
  const a0 = a(start('a0', 'toolA'));
  const b0 = b(start('b0', 'toolB'));
  check('A first tool -> index 0', toolIndex(a0) === 0);
  check('B first tool -> index 0 (NOT bumped by A)', toolIndex(b0) === 0);
  a(stop());
  const a1 = a(start('a1', 'toolA2'));
  check('A second tool -> index 1', toolIndex(a1) === 1);
  b(stop());
  const b1 = b(start('b1', 'toolB2'));
  check('B second tool -> index 1 (independent of A)', toolIndex(b1) === 1);
}

header('non-data lines and [DONE] handled');
{
  const t = createOpenAIStreamTranslator();
  check('non-data line -> null', t('event: ping') === null);
  check('[DONE] passthrough', t('data: [DONE]') === 'data: [DONE]\n\n');
  check('text_delta -> content frame', (t(D({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } })) || '').includes('"content":"hi"'));
}

header('the final chunk says whether the answer was cut short');
{
  const finish = (stop_reason) => {
    const t = createOpenAIStreamTranslator();
    t(D({ type: 'content_block_delta', delta: { type: 'text_delta', text: '{"a":' } }));
    const delta = t(D({ type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 3 } }));
    const last = t(D({ type: 'message_stop' }));
    return delta === null && last.endsWith('data: [DONE]\n\n') ? JSON.parse(last.split('\n')[0].slice(6)).choices[0].finish_reason : 'bad frames';
  };
  for (const s of ['schema_enforcement_failed', 'max_tokens', 'refusal', 'model_context_window_exceeded']) check(`${s} -> length`, finish(s) === 'length');
  for (const s of ['end_turn', 'stop_sequence']) check(`${s} -> stop`, finish(s) === 'stop');
  check('tool_use -> tool_calls', finish('tool_use') === 'tool_calls');
}

header('which blocks are calls the client can run');
{
  const t = createOpenAIStreamTranslator();
  const ev = (type, d) => t(D({ type, ...d }));
  const out = [
    ev('content_block_start', { index: 0, content_block: { type: 'server_tool_use', id: 'srv', name: 'web_search', input: {} } }),
    ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"x"}' } }),
    ev('content_block_stop', { index: 0 }),
    ev('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'a', name: 'now', input: {} } }),
    ev('content_block_stop', { index: 1 }),
    ev('content_block_start', { index: 2, content_block: { type: 'tool_use', id: 'b', name: 'f', input: {} } }),
    ev('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: '{"a":1}' } }),
    ev('content_block_stop', { index: 2 }),
  ];
  check('a server tool is no call, and its input is not sent', out.slice(0, 3).every((l) => l === null));
  const calls = [];
  for (const l of out.filter(Boolean)) for (const c of JSON.parse(l.slice(6)).choices[0].delta.tool_calls) (calls[c.index] ??= []).push(c.function.arguments);
  check('a call with no argument has {} for its arguments, the next its own', JSON.stringify(calls.map((c) => c.join(''))) === '["{}","{\\"a\\":1}"]');
}

header('usage on a stream that asked for it');
{
  const run = (options) => { const t = createOpenAIStreamTranslator(options); return [D({ type: 'message_start', message: { usage: { input_tokens: 2 } } }), D({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } }), D({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }), D({ type: 'message_stop' })].map(t).filter(Boolean).join('').split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6))); };
  const asked = run({ includeUsage: true });
  check('is null on every chunk but the last', asked.slice(0, -1).every((c) => c.usage === null) && asked.at(-1).usage.total_tokens === 5 && asked.at(-1).choices.length === 0);
  check('and absent when not asked for', run().every((c) => !('usage' in c)));
}

console.log(`\nopenai-stream-translator: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
