// A tool result reaches the model whole, whatever its length. dario used to cut one at
// 30,000 characters for every client but Claude Code: the model answered from the part
// it was given, and a cut inside an emoji left half a character, which the API refuses.

import { buildCCRequest } from '../dist/cc-template.js';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail === undefined ? '' : ' :: ' + detail}`); fail++; }
};
const cache = { type: 'ephemeral' };
const identity = { deviceId: 'd', accountUuid: 'a', sessionId: 's' };
const long = `${'2026-12-21 INFO ok\n'.repeat(2100)}code word: MARZIPAN`;
const emoji = `${'a'.repeat(29_999)}\u{1F600}${'b'.repeat(50)}`;

for (const [mode, opts] of [['the default mode', {}], ['--preserve-tools', { preserveTools: true }], ['--hybrid-tools', { hybridTools: true }]]) {
  console.log(`\n=== ${mode} ===`);
  const sent = (content) => {
    const { body } = buildCCRequest({
      model: 'claude-sonnet-5', max_tokens: 100,
      tools: [{ name: 'read_log', description: 'Read a log', input_schema: { type: 'object', properties: { path: { type: 'string' } } } }],
      messages: [
        { role: 'user', content: 'Read app.log' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'read_log', input: { path: 'app.log' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content }] },
      ],
    }, 'tag', cache, identity, opts);
    return body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === 'tool_result').content;
  };
  check('a result given as a string', sent(long) === long, sent(long).length);
  check('one given as text parts', sent([{ type: 'text', text: long }])[0].text === long);
  check('an emoji at the old limit stays whole', sent(emoji) === emoji);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
