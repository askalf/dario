#!/usr/bin/env node
// The Antigravity translation: an OpenAI chat completions body to the Gemini-shaped request,
// and Antigravity's answer events back to chat.completion chunks and a whole completion.
// No network, no files.

import { chatToAntigravityRequest, AntigravityRequestError, AntigravityAnswer, SseData, hasInexactNumber } from '../dist/antigravity-translate.js';

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { console.log(`  OK ${name}`); pass++; }
  else { console.log(`  FAIL ${name}${detail !== undefined ? ' :: ' + String(detail).slice(0, 600) : ''}`); fail++; }
};
const header = (n) => console.log(`\n=== ${n} ===`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const refused = (body) => {
  try { chatToAntigravityRequest(body); return null; } catch (err) { return err instanceof AntigravityRequestError ? err.message : `other: ${err}`; }
};
const user = (content) => ({ role: 'user', content });

header('a request');
{
  const r = chatToAntigravityRequest({
    model: 'ignored-here',
    messages: [
      { role: 'system', content: 'be brief' },
      { role: 'developer', content: [{ type: 'text', text: 'and exact' }] },
      user('hello'),
      { role: 'assistant', content: 'hi' },
      user([{ type: 'text', text: 'two ' }, { type: 'text', text: 'parts' }]),
    ],
  });
  check('system and developer messages become one system instruction',
    same(r.systemInstruction, { role: 'user', parts: [{ text: 'be brief\n\nand exact' }] }), JSON.stringify(r.systemInstruction));
  check('user and assistant turns become user and model contents, in order',
    same(r.contents, [
      { role: 'user', parts: [{ text: 'hello' }] },
      { role: 'model', parts: [{ text: 'hi' }] },
      { role: 'user', parts: [{ text: 'two parts' }] },
    ]), JSON.stringify(r.contents));
  check('with nothing else asked for, nothing else is sent', same(Object.keys(r), ['contents', 'systemInstruction']), Object.keys(r));

  const g = chatToAntigravityRequest({ messages: [user('x')], temperature: 0.2, top_p: 0.9, max_tokens: 100, max_completion_tokens: 50, stop: 'END', stream: true, user: 'someone', reasoning_effort: 'high' });
  check('temperature, top_p, the token limit and stop are carried; max_completion_tokens wins over max_tokens',
    same(g.generationConfig, { temperature: 0.2, topP: 0.9, maxOutputTokens: 50, stopSequences: ['END'] }), JSON.stringify(g.generationConfig));
  check('other fields are not sent', same(Object.keys(g), ['contents', 'generationConfig']), Object.keys(g));
  check('a list of stop strings is carried as it is', same(chatToAntigravityRequest({ messages: [user('x')], stop: ['a', 'b'] }).generationConfig, { stopSequences: ['a', 'b'] }));
}

header('tools');
{
  const tools = [
    { type: 'function', function: { name: 'read', description: 'read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false } } },
    { type: 'function', function: { name: 'now' } },
  ];
  const r = chatToAntigravityRequest({
    tools,
    messages: [
      user('read both'),
      { role: 'assistant', content: null, tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'read', arguments: '{"path":"a"}' } },
        { id: 'c2', type: 'function', function: { name: 'now', arguments: '' } },
      ] },
      { role: 'tool', tool_call_id: 'c1', content: 'A' },
      { role: 'tool', tool_call_id: 'c2', content: [{ type: 'text', text: 'noon' }] },
      user('thanks'),
    ],
  });
  check('function tools become declarations, with the schema as the client wrote it and an empty one where there is none',
    same(r.tools, [{ functionDeclarations: [
      { name: 'read', description: 'read a file', parametersJsonSchema: tools[0].function.parameters },
      { name: 'now', parametersJsonSchema: { type: 'object', properties: {} } },
    ] }]), JSON.stringify(r.tools));
  check('an assistant turn with tool calls becomes function calls, each marked as not signed by the model',
    same(r.contents[1], { role: 'model', parts: [
      { functionCall: { id: 'c1', name: 'read', args: { path: 'a' } }, thoughtSignature: 'skip_thought_signature_validator' },
      { functionCall: { id: 'c2', name: 'now', args: {} }, thoughtSignature: 'skip_thought_signature_validator' },
    ] }), JSON.stringify(r.contents[1]));
  check('tool results that follow one another go back as one turn, each under the name its call had',
    same(r.contents[2], { role: 'user', parts: [
      { functionResponse: { id: 'c1', name: 'read', response: { output: 'A' } } },
      { functionResponse: { id: 'c2', name: 'now', response: { output: 'noon' } } },
    ] }), JSON.stringify(r.contents[2]));
  check('and the user turn after them is its own turn', r.contents.length === 4 && same(r.contents[3], { role: 'user', parts: [{ text: 'thanks' }] }), JSON.stringify(r.contents[3]));
  check('with no tool_choice, or auto, no tool config is sent',
    r.toolConfig === undefined && chatToAntigravityRequest({ tools, tool_choice: 'auto', messages: [user('x')] }).toolConfig === undefined);

  const choice = (tool_choice) => chatToAntigravityRequest({ tools, tool_choice, messages: [user('x')] }).toolConfig;
  check('tool_choice none, required and a named function map to NONE, ANY and ANY limited to that function',
    same(choice('none'), { functionCallingConfig: { mode: 'NONE' } })
    && same(choice('required'), { functionCallingConfig: { mode: 'ANY' } })
    && same(choice({ type: 'function', function: { name: 'now' } }), { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['now'] } }),
    JSON.stringify([choice('none'), choice('required')]));
  check('a tool_choice naming a function that is not declared is refused', /tool_choice/.test(refused({ tools, tool_choice: { type: 'function', function: { name: 'gone' } }, messages: [user('x')] }) ?? ''));
  check('tool_choice given with no tools declared is refused, not quietly turned into a free text request',
    /function tool/.test(refused({ tool_choice: 'required', messages: [user('x')] }) ?? '') && /function tool/.test(refused({ tool_choice: { type: 'function', function: { name: 'f' } }, messages: [user('x')] }) ?? ''));
  check('tool_choice none with no tools is allowed (it means the same as sending neither field)',
    refused({ tool_choice: 'none', messages: [user('x')] }) === null && chatToAntigravityRequest({ tool_choice: 'none', messages: [user('x')] }).toolConfig === undefined);
  const objArgs = chatToAntigravityRequest({ messages: [user('x'), { role: 'assistant', tool_calls: [{ id: 'c', type: 'function', function: { name: 'f', arguments: { path: 'a' } } }] }] });
  check('a tool call whose arguments are an object are kept, not dropped to {}', same(objArgs.contents[1].parts[0].functionCall.args, { path: 'a' }), JSON.stringify(objArgs.contents[1]));
}

header('what the route cannot carry is refused, not dropped');
{
  check('an image part', /only text content parts/.test(refused({ messages: [user([{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }])] }) ?? ''));
  check('a tool that is not a function', /tools\[0\]/.test(refused({ messages: [user('x')], tools: [{ type: 'web_search' }] }) ?? ''));
  check('a tool whose schema was sent and is not an object (false, true, a list), while one with none, or null, is taken',
    [false, true, ['object']].every((parameters) => /tools\[0\]: parameters must be a JSON Schema object/.test(refused({ messages: [user('x')], tools: [{ type: 'function', function: { name: 'f', parameters } }] }) ?? ''))
    && refused({ messages: [user('x')], tools: [{ type: 'function', function: { name: 'f' } }, { type: 'function', function: { name: 'g', parameters: null } }] }) === null);
  check('n above 1', /n other than 1/.test(refused({ messages: [user('x')], n: 2 }) ?? ''));
  check('a response_format other than text', /response_format/.test(refused({ messages: [user('x')], response_format: { type: 'json_object' } }) ?? ''));
  check('a response_format that is a string or an array does not slip past the text-only check',
    /response_format/.test(refused({ messages: [user('x')], response_format: 'json' }) ?? '') && /response_format/.test(refused({ messages: [user('x')], response_format: ['text'] }) ?? ''));
  check('while response_format text and n 1 are fine', refused({ messages: [user('x')], response_format: { type: 'text' }, n: 1 }) === null);
  check('a tool call in the history whose arguments hold a number that cannot be kept exactly, while the same digits in a string are fine',
    /cannot be kept exactly/.test(refused({ messages: [user('x'), { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{"id":9007199254740993}' } }] }, { role: 'tool', tool_call_id: 'c1', content: 'r' }] }) ?? '')
    && refused({ messages: [user('x'), { role: 'assistant', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{"id":"9007199254740993","n":3}' } }] }, { role: 'tool', tool_call_id: 'c1', content: 'r' }] }) === null);
  check('a tool result with no call before it', /tool_call_id/.test(refused({ messages: [user('x'), { role: 'tool', tool_call_id: 'nope', content: 'r' }] }) ?? ''));
  check('tool call arguments that are not a JSON object',
    /not a JSON object/.test(refused({ messages: [user('x'), { role: 'assistant', tool_calls: [{ id: 'c', type: 'function', function: { name: 'f', arguments: '[1' } }] }] }) ?? ''));
  check('a role it does not know', /role "function"/.test(refused({ messages: [{ role: 'function', content: 'x' }] }) ?? ''));
  check('no messages, and messages that are not a list', /non-empty list/.test(refused({ messages: [] }) ?? '') && /non-empty list/.test(refused({ messages: 'hi' }) ?? ''));
  check('only a system message', /must hold a user/.test(refused({ messages: [{ role: 'system', content: 's' }] }) ?? ''));
}

header('reading an event stream');
{
  const sse = new SseData();
  const a = sse.push('data: {"a":1}\r\n\r\nevent: x\ndata: {"b"');
  const b = sse.push(':2}\n\ndata: not json\n\ndata: {"c":3}');
  check('data lines are parsed across chunk boundaries, and other lines skipped', same(a, [{ a: 1 }]) && same(b, [{ b: 2 }]), JSON.stringify([a, b]));
  {
    const cutEvent = new SseData();
    const closed = cutEvent.push('data: {"a":1}\n\ndata: {"finish":true}\n');
    const marked = cutEvent.corrupt;
    cutEvent.end();
    const lastLine = new SseData();
    lastLine.push('data: {"a":1}\n\ndata: {"c":3}');
    lastLine.end();
    const comment = new SseData();
    comment.push('data: {"a":1}\n\n: keepalive');
    comment.end();
    check('an event the stream ends inside (no blank line after its data, or no line break at all) is not given, and marks the stream; a trailing comment does not',
      same(closed, [{ a: 1 }]) && marked === false && cutEvent.corrupt === true && lastLine.corrupt === true && comment.corrupt === false && cutEvent.end() === undefined);
  }

  {
    const endless = new SseData(1000);
    const before = endless.push('data: {"a":1}\n\ndata: ');
    for (let n = 0; n < 5 && !endless.overflow; n++) endless.push('x'.repeat(300));
    const lines = new SseData(1000);
    for (let n = 0; n < 50 && !lines.overflow; n++) lines.push(`data: ${'y'.repeat(50)}\n`);
    const within = new SseData(1000);
    const big = within.push(`data: {"t":"${'z'.repeat(900)}"}\n\n`);
    check('one event that passes the bound before it ends, as one long line or as many data lines, stops the reader and marks the stream; an event within it is read',
      same(before, [{ a: 1 }]) && endless.overflow === true && endless.corrupt === true && same(endless.push('\n\ndata: {"b":2}\n\n'), [])
      && lines.overflow === true && lines.corrupt === true && within.overflow === false && big.length === 1 && within.corrupt === false);
  }
  {
    const empties = new SseData(1000);
    let reads = 0;
    while (reads < 1000 && !empties.overflow) { empties.push('data:\n'); reads++; }
    const split = new SseData(1000);
    split.push(`data: {"t":"${'z'.repeat(600)}`);
    const closing = split.push(`${'z'.repeat(600)}"}\n\n`);
    const oneRead = new SseData(1000);
    const whole = oneRead.push(`data: {"t":"${'z'.repeat(1200)}"}\n\n`);
    const manyLines = new SseData(1000);
    const joined = manyLines.push(`${'data: 1\n'.repeat(200)}\n`);
    check('every line of an event is charged with its line break before it is kept: data fields with no value reach the bound, and an event past it is dropped whether its end comes in the read that crosses the bound or in the same read as its start',
      empties.overflow === true && reads < 200 && same(closing, []) && split.overflow === true && split.corrupt === true
      && same(whole, []) && oneRead.overflow === true && same(joined, []) && manyLines.overflow === true, `${reads}`);
    const named = new SseData();
    const got = named.push('data: {"a":1}\n\nevent: error\ndata: {"code":503,"message":"overloaded"}\n\n');
    const after = named.push('data: {"d":4}\n\n');
    const bare = new SseData();
    bare.push('event: error\n\n');
    const cutName = new SseData();
    cutName.push('event: error\n');
    cutName.end();
    const message = new SseData();
    const plain = message.push('event: message\ndata: {"b":2}\n\ndata: {"c":3}\n\n');
    check('an event named error is not given as an answer event and marks the stream, with data of any shape or none; the name does not carry to the next event, and another name does not mark it',
      same(got, [{ a: 1 }]) && named.corrupt === true && named.overflow === false && same(after, [{ d: 4 }]) && bare.corrupt === true && cutName.corrupt === true
      && same(plain, [{ b: 2 }, { c: 3 }]) && message.corrupt === false);
  }
  {
    // One long line in reads of one character: the pieces held stay few (each read merges into the last
    // where it can), and the line is read whole when it ends. `pieces` is the reader's own field.
    const drip = new SseData();
    const payload = `{"t":"${'d'.repeat(50000)}"}`;
    let most = 0;
    for (const ch of `data: ${payload}`) { drip.push(ch); most = Math.max(most, drip.pieces.length); }
    const whole = drip.push('\n\n');
    // Reads that shrink by one each time, then one large read: the pieces before it are merged in one join.
    const ladder = new SseData();
    ladder.push('data: {"t":"');
    for (let n = 300; n > 0; n--) ladder.push('l'.repeat(n));   // 45,150 characters in all
    const rungs = ladder.pieces.length;
    ladder.push('L'.repeat(60000));
    const afterLarge = ladder.pieces.length;
    const laddered = ladder.push('"}\n\n');
    const crSplit = new SseData();
    const parts = [...crSplit.push('data: {"a":1}\r'), ...crSplit.push('\n\r'), ...crSplit.push('\ndata: {"b":2}\r\n\r\n')];
    check('a line that arrives one character at a time, or in reads that shrink and then one large one, is held in a few merged pieces and read whole at its end; a CRLF split between reads is still one line end',
      most <= 20 && whole.length === 1 && whole[0].t === 'd'.repeat(50000) && drip.pieces.length === 0 && !drip.corrupt
      && rungs <= 20 && afterLarge === 1 && laddered.length === 1 && laddered[0].t === 'l'.repeat(45150) + 'L'.repeat(60000)
      && same(parts, [{ a: 1 }, { b: 2 }]) && !crSplit.corrupt, `${most} ${rungs} ${afterLarge} ${whole.length} ${JSON.stringify(parts)}`);
  }
  for (const [nl, label] of [['\n', 'LF'], ['\r\n', 'CRLF'], ['\r', 'CR']]) {
    const s = new SseData();
    const got = s.push(`data: {"x":1}${nl}${nl}data: {"y":2}${nl}${nl}`);
    s.end();
    check(`events delimited by ${label} are read the same`, same(got, [{ x: 1 }, { y: 2 }]) && s.corrupt === false, `${label}: ${JSON.stringify(got)}`);
  }
  const split = new SseData();
  const half = split.push('data: {"z":3}\r\n\r');   // the data line, then the blank line's CR; its LF has not arrived
  const rest = split.push('\ndata: {"w":4}\n\n');   // that LF is the rest of the CRLF, not a second blank line
  check('a blank line whose CR ends a read ends its event at once, and the LF that follows in the next read is not another line',
    same(half, [{ z: 3 }]) && same(rest, [{ w: 4 }]) && split.corrupt === false, `${JSON.stringify(half)} ${JSON.stringify(rest)}`);
  const twoCr = new SseData();
  check('an event that ends in two CRs is out with the read that brought them', same(twoCr.push('data: {"v":5}\r\r'), [{ v: 5 }]) && twoCr.end() === undefined && twoCr.corrupt === false);

  const multi = new SseData();
  const joined = multi.push('data: {"a":1,\ndata: "b":2}\n\n');
  check('an event whose JSON spans several data lines is read whole', same(joined, [{ a: 1, b: 2 }]) && multi.corrupt === false, JSON.stringify(joined));
  const bad = new SseData();
  const got = bad.push('data: {"a":1}\n\ndata: not\ndata: json\n\n');
  check('a data event that is not JSON is dropped and sets corrupt, so a later finish cannot certify it',
    same(got, [{ a: 1 }]) && bad.corrupt === true, `${JSON.stringify(got)} corrupt=${bad.corrupt}`);
}

header('an answer');
{
  const answer = new AntigravityAnswer('chatcmpl-x', 'gemini-test', 7, false);
  const first = answer.push({ response: { candidates: [{ content: { role: 'model', parts: [{ thought: true, text: 'thinking' }, { text: 'Hel' }] } }] } });
  const second = answer.push({ response: { candidates: [{ content: { parts: [{ text: 'lo' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, thoughtsTokenCount: 3, totalTokenCount: 10 } } });
  check('the first text chunk carries the role, and thinking parts are left out',
    first.length === 1 && same(first[0].choices, [{ index: 0, delta: { role: 'assistant', content: 'Hel' }, finish_reason: null }]) && first[0].object === 'chat.completion.chunk' && first[0].id === 'chatcmpl-x' && first[0].model === 'gemini-test',
    JSON.stringify(first));
  check('later chunks carry only the new text', same(second[0].choices[0].delta, { content: 'lo' }), JSON.stringify(second));
  check('the answer is finished once a finish reason came', answer.finished === true && new AntigravityAnswer('i', 'm', 1).finished === false);
  const closing = answer.close(true);
  check('a finished stream closes with the finish reason, then the usage when asked for',
    closing.length === 2 && same(closing[0].choices, [{ index: 0, delta: {}, finish_reason: 'stop' }])
    && same(closing[1].choices, []) && same(closing[1].usage, { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 }), JSON.stringify(closing));
  check('and without the usage when not', answer.close(false).length === 1);
  const notStreamed = new AntigravityAnswer('chatcmpl-x', 'gemini-test', 7);
  const built = [
    ...notStreamed.push({ response: { candidates: [{ content: { role: 'model', parts: [{ thought: true, text: 'thinking' }, { text: 'Hel' }] } }] } }),
    ...notStreamed.push({ response: { candidates: [{ content: { parts: [{ text: 'lo' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, thoughtsTokenCount: 3, totalTokenCount: 10 } } }),
  ];
  const whole = notStreamed.completion();
  check('an answer that is not streamed builds no chunks', built.length === 0);
  {
    const small = { candidates: [{ content: { parts: Array.from({ length: 10000 }, (_, n) => ({ text: String(n % 10) })) }, finishReason: 'STOP' }] };
    const text = small.candidates[0].content.parts.map((p) => p.text).join('');
    const manyStream = new AntigravityAnswer('i', 'm', 1, false);
    const manyChunks = manyStream.push(small);
    const manyWhole = new AntigravityAnswer('i', 'm', 1);
    const noChunks = manyWhole.push(small);
    const around = new AntigravityAnswer('i', 'm', 1, false);
    const mixed = around.push({ candidates: [{ content: { parts: [{ text: 'a' }, { functionCall: { name: 'f', args: {} } }, { text: 'b' }] }, finishReason: 'STOP' }] });
    check('one event of many small text parts is one chunk on a stream and none on a whole answer, with the text in order; text around a held call is one chunk too',
      manyChunks.length === 1 && manyChunks[0].choices[0].delta.content === text && manyChunks[0].choices[0].delta.role === 'assistant'
      && noChunks.length === 0 && manyWhole.completion().choices[0].message.content === text
      && mixed.length === 1 && mixed[0].choices[0].delta.content === 'ab' && JSON.stringify(around.close(false)).includes('tool_calls'), `${manyChunks.length} ${noChunks.length} ${mixed.length}`);
    const dead = new AntigravityAnswer('i', 'm', 1, false);
    const before = dead.failed;
    dead.push({ error: { code: 500 } });
    check('an answer says once it cannot become usable', before === false && dead.failed === true && new AntigravityAnswer('i', 'm', 1).failed === false);
  }
  check('the whole answer is one chat.completion',
    whole.object === 'chat.completion' && same(whole.choices, [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }]) && same(whole.usage, { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 }),
    JSON.stringify(whole));

  const calls = new AntigravityAnswer('i', 'm', 1);
  const streamed = [
    ...calls.push({ response: { candidates: [{ content: { parts: [{ functionCall: { id: 'toolu_1', name: 'read', args: { path: 'a' } }, thoughtSignature: 'sig' }] } }] } }),
    ...calls.push({ candidates: [{ content: { parts: [{ functionCall: { name: 'now' } }] }, finishReason: 'STOP' }] }),
  ];
  check('a call is held as it arrives, not streamed before the turn finishes', same(streamed, []), JSON.stringify(streamed));
  const closing2 = calls.close(false);
  const [one, two] = closing2[0].choices[0].delta.tool_calls;
  check('the closing chunk carries the whole calls, with arguments in one piece and an id supplied when missing, then a tool_calls terminator',
    closing2.length === 2 && closing2[0].choices[0].delta.role === 'assistant'
    && same(one, { index: 0, id: 'toolu_1', type: 'function', function: { name: 'read', arguments: '{"path":"a"}' } })
    && two.index === 1 && /^call_[0-9a-f]{32}$/.test(two.id) && two.function.name === 'now' && two.function.arguments === '{}'
    && same(closing2[1].choices, [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]), JSON.stringify(closing2));
  const done = calls.completion().choices[0];
  check('an answer with tool calls finishes as tool_calls, with null content', done.finish_reason === 'tool_calls' && done.message.content === null && done.message.tool_calls.length === 2, JSON.stringify(done));

  const reason = (finishReason) => { const a = new AntigravityAnswer('i', 'm', 1); a.push({ candidates: [{ content: { parts: [{ text: 'x' }] }, finishReason }] }); return a.completion().choices[0].finish_reason; };
  const withCall = (finishReason) => { const a = new AntigravityAnswer('i', 'm', 1); a.push({ candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: {} } }] }, finishReason }] }); return a; };
  check('a truncated or filtered tool turn is length or content_filter, not tool_calls, and only a clean stop is tool_calls',
    withCall('MAX_TOKENS').completion().choices[0].finish_reason === 'length' && withCall('SAFETY').completion().choices[0].finish_reason === 'content_filter'
    && withCall('STOP').completion().choices[0].finish_reason === 'tool_calls'
    && withCall('OTHER').completion().choices[0].finish_reason === 'stop');
  check('an unusable function call is not a finished answer, whichever way the provider names it, so the caller does not pass it off as complete',
    withCall('MALFORMED_FUNCTION_CALL').finished === false && withCall('UNEXPECTED_TOOL_CALL').finished === false);
  check('a non-clean tool turn releases no runnable call, not just a non-tool-calls label, in either shape',
    withCall('OTHER').completion().choices[0].message.tool_calls === undefined
    && withCall('MAX_TOKENS').completion().choices[0].message.tool_calls === undefined
    && !withCall('OTHER').close(false).some((c) => c.choices[0]?.delta?.tool_calls)
    && withCall('STOP').completion().choices[0].message.tool_calls.length === 1
    && withCall('STOP').close(false).some((c) => c.choices[0]?.delta?.tool_calls));
  const pendingCall = new AntigravityAnswer('i', 'm', 1);
  pendingCall.push({ candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: {} } }] } }] });   // a call, but no finish event has arrived
  check('a call with no finish event yet is released by neither serializer, even when they are called directly',
    pendingCall.completion().choices[0].message.tool_calls === undefined && pendingCall.completion().choices[0].finish_reason === 'stop'
    && !pendingCall.close(false).some((c) => c.choices[0]?.delta?.tool_calls));
  check('MAX_TOKENS is length, a safety stop is content_filter, anything else is stop',
    reason('MAX_TOKENS') === 'length' && reason('SAFETY') === 'content_filter' && reason('RECITATION') === 'content_filter' && reason('OTHER') === 'stop',
    [reason('MAX_TOKENS'), reason('SAFETY'), reason('OTHER')].join(' '));
  const blocked = new AntigravityAnswer('i', 'm', 1);
  blocked.push({ response: { promptFeedback: { blockReason: 'SAFETY' } } });
  check('a blocked prompt is a finished, filtered, empty answer',
    blocked.finished && same(blocked.completion().choices[0], { index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'content_filter' })
    && same(blocked.close(false)[0].choices[0].delta, { role: 'assistant', content: '' }), JSON.stringify(blocked.completion()));
  {
    const cutCall = { candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: { a: 1 } } }] }, finishReason: 'MAX_TOKENS' }] };
    const thenStop = { candidates: [{ finishReason: 'STOP' }] };
    const twice = new AntigravityAnswer('i', 'm', 1);
    twice.push(cutCall);
    twice.push(thenStop);
    const twiceStream = new AntigravityAnswer('i', 'm', 1, false);
    twiceStream.push(cutCall);
    twiceStream.push(thenStop);
    check('a STOP that follows MAX_TOKENS does not replace it: the cut-short call is released in neither shape',
      twice.finished === false && twice.completion().choices[0].message.tool_calls === undefined && twice.completion().choices[0].finish_reason === 'length'
      && twiceStream.finished === false && !JSON.stringify(twiceStream.close(false)).includes('tool_calls'), JSON.stringify(twice.completion()));
    const same = new AntigravityAnswer('i', 'm', 1);
    same.push({ candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: { a: 1 } } }] }, finishReason: 'STOP' }] });
    same.push(thenStop);
    check('while the same finish said twice leaves the turn whole',
      same.finished === true && same.completion().choices[0].message.tool_calls?.[0]?.function.arguments === '{"a":1}', JSON.stringify(same.completion()));
    const blockedToo = { candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: { a: 1 } } }] }, finishReason: 'STOP' }], promptFeedback: { blockReason: 'SAFETY' } };
    const both = new AntigravityAnswer('i', 'm', 1);
    both.push(blockedToo);
    const bothStream = new AntigravityAnswer('i', 'm', 1, false);
    bothStream.push(blockedToo);
    check('one event with a call, a STOP and a prompt block has two outcomes: the call is released in neither shape',
      both.finished === false && both.completion().choices[0].message.tool_calls === undefined
      && bothStream.finished === false && !JSON.stringify(bothStream.close(false)).includes('tool_calls'), JSON.stringify(both.completion()));
    const blockedOnly = new AntigravityAnswer('i', 'm', 1);
    blockedOnly.push({ promptFeedback: { blockReason: 'SAFETY' } });
    check('while a prompt block alone is still a filtered answer', blockedOnly.finished === true && blockedOnly.completion().choices[0].finish_reason === 'content_filter', JSON.stringify(blockedOnly.completion()));
    const unfinished = { candidates: [{ index: 0, content: { parts: [{ functionCall: { name: 'f', args: { a: 1 } } }] } }] };
    const otherStop = { candidates: [{ index: 1, finishReason: 'STOP' }] };
    const wholeCall = { candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: { a: 1 } } }] }, finishReason: 'STOP' }] };
    const none = (events) => {
      const whole = new AntigravityAnswer('i', 'm', 1);
      const streamed = new AntigravityAnswer('i', 'm', 1, false);
      for (const e of events) { whole.push(e); streamed.push(e); }
      return whole.finished === false && whole.completion().choices[0].message.tool_calls === undefined
        && streamed.finished === false && !JSON.stringify(streamed.close(false)).includes('tool_calls');
    };
    check('a STOP for another candidate does not finish the first one\'s call, in either shape', none([unfinished, otherStop]));
    check('nor does an event with two candidates', none([{ candidates: [wholeCall.candidates[0], { index: 1, finishReason: 'STOP' }] }]));
    check('an error event after a call and its STOP makes the turn unusable, wrapped or bare',
      none([wholeCall, { error: { code: 500, message: 'internal' } }]) && none([wholeCall, { response: { error: { code: 500 } } }]));
    const indexed = new AntigravityAnswer('i', 'm', 1);
    indexed.push({ candidates: [{ index: 0, ...wholeCall.candidates[0] }] });
    check('while the one candidate, with its index 0 written out, is served', indexed.finished === true && indexed.completion().choices[0].message.tool_calls?.length === 1, JSON.stringify(indexed.completion()));
    const small = { chars: 200, calls: 3 };
    const callOf = (n) => ({ candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: { n } } }] } }] });
    const stopOnly = { candidates: [{ finishReason: 'STOP' }] };
    const textOf = { candidates: [{ content: { parts: [{ text: 'y'.repeat(90) }] } }] };
    const manyCalls = new AntigravityAnswer('i', 'm', 1, false, small);
    for (let n = 0; n < 3; n++) manyCalls.push(callOf(n));
    const atBound = manyCalls.overflow;
    manyCalls.push(callOf(3));
    manyCalls.push(stopOnly);
    const bigArgs = new AntigravityAnswer('i', 'm', 1, false, small);
    bigArgs.push({ candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: { a: 'x'.repeat(300) } } }] }, finishReason: 'STOP' }] });
    const longText = new AntigravityAnswer('i', 'm', 1, true, small);
    for (let n = 0; n < 3; n++) longText.push(textOf);
    longText.push(stopOnly);
    const streamedText = new AntigravityAnswer('i', 'm', 1, false, small);
    for (let n = 0; n < 3; n++) streamedText.push(textOf);
    streamedText.push(stopOnly);
    check('a turn that keeps more than its bound (held calls by count or by size, or the text of an answer that is not streamed) overflows, lets go of what it kept and releases nothing; text that is streamed on is not kept, so it does not',
      atBound === false && manyCalls.overflow === true && manyCalls.finished === false && !JSON.stringify(manyCalls.close(false)).includes('tool_calls')
      && bigArgs.overflow === true && bigArgs.finished === false && !JSON.stringify(bigArgs.close(false)).includes('tool_calls')
      && longText.overflow === true && longText.finished === false && longText.completion().choices[0].message.content === ''
      && streamedText.overflow === false && streamedText.finished === true,
      `${atBound} ${manyCalls.overflow} ${bigArgs.overflow} ${longText.overflow} ${streamedText.overflow}`);
    const tiny = new AntigravityAnswer('i', 'm', 1, true, { chars: 2000, calls: 3 });
    tiny.push(callOf(0));
    let tinyEvents = 0;
    while (tinyEvents < 1000 && !tiny.overflow) { tiny.push({ candidates: [{ content: { parts: [{ text: 'a' }] } }] }); tinyEvents++; }
    tiny.push(stopOnly);
    check('one-character parts across many events reach the bound by their count, long before by their characters, and no call is released',
      tiny.overflow === true && tinyEvents < 40 && tiny.finished === false && tiny.failed === true
      && tiny.completion().choices[0].message.tool_calls === undefined && tiny.completion().choices[0].message.content === '', `${tinyEvents}`);
    {
      // Through the wire parser: a held call for candidate 0, then a finish-only event whose index is not 0 on
      // the wire and parses as 0.
      const wire = 'data: {"candidates":[{"index":0,"content":{"parts":[{"functionCall":{"name":"f","args":{"a":1}}}]}}]}\n\n'
        + 'data: {"candidates":[{"index":1e-400,"finishReason":"STOP"}]}\n\n';
      const exact = wire.replace('1e-400', '0');
      const through = (text, keepText) => {
        const reader = new SseData();
        const answer = new AntigravityAnswer('i', 'm', 1, keepText);
        const events = reader.push(text);
        for (const e of events) answer.push(e, reader.inexact(e));
        return { answer, index: events[1].candidates[0].index };
      };
      const tinyWhole = through(wire, true);
      const tinyStream = through(wire, false);
      const zeroWhole = through(exact, true);
      check('a finish whose candidate index is not 0 on the wire but parses as 0 does not release the held call, in either shape; an index that is 0 on the wire does',
        tinyWhole.index === 0 && tinyWhole.answer.finished === false && tinyWhole.answer.completion().choices[0].message.tool_calls === undefined
        && tinyStream.answer.finished === false && !JSON.stringify(tinyStream.answer.close(false)).includes('tool_calls')
        && zeroWhole.answer.finished === true && zeroWhole.answer.completion().choices[0].message.tool_calls?.length === 1, JSON.stringify(tinyWhole.answer.completion()));
    }
    {
      const good = { functionCall: { name: 'f', args: { a: 1 } } };
      const turn = (part) => [{ candidates: [{ content: { parts: [good, part] }, finishReason: 'STOP' }] }];
      check('a part that carries a call beside text that is not empty, or in a thinking part, is not read as the text or the thinking: a held call before it is released in neither shape',
        none(turn({ text: 'see below', functionCall: { args: { b: 2 } } })) && none(turn({ text: 'see below', functionCall: { name: 'g', args: {} } }))
        && none(turn({ thought: true, text: 'thinking', functionCall: { name: 'g', args: {} } })) && none(turn({ thought: true, functionCall: {} })));
      const plain = new AntigravityAnswer('i', 'm', 1);
      plain.push({ candidates: [{ content: { parts: [{ thought: true, text: 'thinking' }, { text: 'then ', functionCall: null }, good] }, finishReason: 'STOP' }] });
      check('while thinking, text and a call in parts of their own are read as before', plain.finished === true
        && plain.completion().choices[0].message.content === 'then ' && plain.completion().choices[0].message.tool_calls?.length === 1, JSON.stringify(plain.completion()));
      const empty = new AntigravityAnswer('i', 'm', 1);
      empty.push({ candidates: [{ content: { parts: [{ text: '', functionCall: { name: 'f', args: { a: 1 } } }] }, finishReason: 'STOP' }] });
      check('empty text beside a call is no text: the part is read as the call, and a nameless call beside empty text is checked as one',
        empty.finished === true && empty.completion().choices[0].message.tool_calls?.length === 1 && none(turn({ text: '', functionCall: { args: { b: 2 } } })), JSON.stringify(empty.completion()));
    }
    const pieces = { candidates: [{ content: { parts: [{ functionCall: { name: 'f', partialArgs: [{ jsonPath: '$.path', stringValue: 'a' }], willContinue: true } }] }, finishReason: 'STOP' }] };
    const partial = new AntigravityAnswer('i', 'm', 1);
    partial.push(pieces);
    const partialStream = new AntigravityAnswer('i', 'm', 1, false);
    partialStream.push(pieces);
    check('a call that comes in pieces is not released with empty arguments, in either shape',
      partial.finished === false && partial.completion().choices[0].message.tool_calls === undefined
      && partialStream.finished === false && !JSON.stringify(partialStream.close(false)).includes('tool_calls'), JSON.stringify(partial.completion()));
  }
  const badArgs = new AntigravityAnswer('i', 'm', 1);
  badArgs.push({ candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: 'everything' } }] }, finishReason: 'STOP' }] });
  const badArgsStream = new AntigravityAnswer('i', 'm', 1, false);
  badArgsStream.push({ candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: ['everything'] } }] }, finishReason: 'STOP' }] });
  check('a call whose arguments were sent and are not an object makes the turn unusable: neither shape carries a call to run',
    badArgs.finished === false && badArgs.completion().choices[0].message.tool_calls === undefined && badArgs.completion().choices[0].finish_reason === 'stop'
    && badArgsStream.finished === false && !JSON.stringify(badArgsStream.close(false)).includes('tool_calls'), JSON.stringify(badArgs.completion()));
  {
    // Literal event text, as it comes off the wire: the number is never a JavaScript number on its way in.
    const wire = (args) => `data: {"response":{"candidates":[{"content":{"parts":[{"functionCall":{"name":"f","args":${args}}}]},"finishReason":"STOP"}]}}\n\n`;
    const through = (args, keepText) => {
      const events = new SseData();
      const answer = new AntigravityAnswer('i', 'm', 1, keepText);
      for (const event of events.push(wire(args))) answer.push(event, events.inexact(event));
      return answer;
    };
    const big = through('{"id":9007199254740993}', true);
    const bigStream = through('{"id":9007199254740993}', false);
    check('a call whose arguments hold an integer past 2^53 is released in neither shape, rather than with the number rounded',
      big.finished === false && big.completion().choices[0].message.tool_calls === undefined
      && bigStream.finished === false && !JSON.stringify(bigStream.close(false)).includes('tool_calls'), JSON.stringify(big.completion()));
    const exact = through('{"id":9007199254740991,"x":1.50,"y":1e3,"s":"9007199254740993"}', true);
    check('numbers that are kept exactly, and digits inside a string, go through',
      exact.finished === true && exact.completion().choices[0].message.tool_calls?.[0]?.function.arguments === '{"id":9007199254740991,"x":1.5,"y":1000,"s":"9007199254740993"}',
      JSON.stringify(exact.completion()));
    check('which numbers are kept exactly',
      ['9007199254740993', '-9007199254740993', '0.12345678901234567890', '1e999', '1e-999', '[1,{"a":123456789012345678}]'].every((j) => hasInexactNumber(j) === true)
      && ['0', '-0', '1.0', '0.1', '1e5', '1.5E-7', '9007199254740992', '123456789012345680', '"9007199254740993"', '{"a\\"1":"\\\\","b":2}', '1e21', '0e999'].every((j) => hasInexactNumber(j) === false));
    // A quote that never closes, with many escaped quotes after it: the walk is one pass, and what it finds is what the pattern it replaced found.
    const unclosed = '"' + '\\"'.repeat(200000);
    check('a text whose string never ends is read in one pass: a number after the quotes is still found, and a line break after a backslash ends that walk only',
      hasInexactNumber(unclosed + ' 9007199254740993') === true && hasInexactNumber(unclosed + ' 12') === false
      && hasInexactNumber('"\\\n"9007199254740993"') === false && hasInexactNumber('"\\\n" "x" 9007199254740993') === true);
    const zeros = `0.${'0'.repeat(200000)}1`;
    const started = Date.now();
    const zerosInexact = hasInexactNumber(`{"a":${zeros}}`) && hasInexactNumber(`{"a":1${'0'.repeat(200000)}1}`) && !hasInexactNumber(`{"a":1.5${'0'.repeat(200000)}}`);
    check('a number with a long run of zeros is judged in time that grows with its length, not its square',
      zerosInexact && Date.now() - started < 2000, `${zerosInexact} ${Date.now() - started} ms`);
    const stop = { candidates: [{ content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' }] };
    const lateCall = { candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: {} } }] } }] };
    const after = new AntigravityAnswer('i', 'm', 1);
    after.push(stop);
    after.push(lateCall);
    const afterStream = new AntigravityAnswer('i', 'm', 1, false);
    afterStream.push(stop);
    const lateChunks = afterStream.push(lateCall);
    check('a function call that arrives after the event that finished the turn is released in neither shape: the turn is incomplete',
      after.finished === false && after.completion().choices[0].message.tool_calls === undefined
      && afterStream.finished === false && lateChunks.length === 0 && !JSON.stringify(afterStream.close(false)).includes('tool_calls'), JSON.stringify(after.completion()));
    const trailing = new AntigravityAnswer('i', 'm', 1);
    trailing.push(stop);
    trailing.push({ usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 } });
    check('while usage that trails the finish is read and the turn stays whole',
      trailing.finished === true && trailing.completion().usage?.total_tokens === 4 && trailing.completion().choices[0].message.content === 'done', JSON.stringify(trailing.completion()));
    const nameless = new AntigravityAnswer('i', 'm', 1);
    nameless.push({ candidates: [{ content: { parts: [{ functionCall: { args: { a: 1 } } }, { functionCall: { name: 'f', args: {} } }] }, finishReason: 'STOP' }] });
    check('a call with no name beside a whole one makes the turn unusable: the whole one is not passed off as all of it',
      nameless.finished === false && nameless.completion().choices[0].message.tool_calls === undefined, JSON.stringify(nameless.completion()));
  }
  const noArgs = new AntigravityAnswer('i', 'm', 1);
  noArgs.push({ candidates: [{ content: { parts: [{ functionCall: { name: 'f' } }] }, finishReason: 'STOP' }] });
  check('a call sent with no arguments at all is released with an empty object',
    noArgs.finished === true && noArgs.completion().choices[0].message.tool_calls?.[0]?.function.arguments === '{}', JSON.stringify(noArgs.completion()));
  {
    // Many LF-only lines in one read, and a long line that arrives over many reads.
    const many = new SseData();
    const got = many.push('data: {"n":1}\n\n'.repeat(2000));
    const slow = new SseData();
    const long = `data: {"t":"${'x'.repeat(5000)}"}`;
    const early = [];
    for (let at = 0; at < long.length; at += 7) early.push(...slow.push(long.slice(at, at + 7)));
    const late = slow.push('\r\n\r\n');
    check('many LF-only lines in one read, and a long line split over many reads, each give their events once',
      got.length === 2000 && got.every((e) => e.n === 1) && early.length === 0 && late.length === 1 && late[0].t.length === 5000 && !many.corrupt && !slow.corrupt,
      `${got.length} ${early.length} ${late.length}`);
  }
  const noCopy = new AntigravityAnswer('i', 'm', 1, false);
  const noCopyChunks = noCopy.push({ candidates: [{ content: { parts: [{ text: 'sent on' }] }, finishReason: 'STOP' }] });
  check('an answer made for a stream sends the text in its chunk and keeps no copy of it',
    noCopyChunks[0].choices[0].delta.content === 'sent on' && noCopy.finished && noCopy.completion().choices[0].message.content === '', JSON.stringify(noCopy.completion()));
  check('an event that is not an object adds nothing', new AntigravityAnswer('i', 'm', 1).push('junk').length === 0 && new AntigravityAnswer('i', 'm', 1).push(null).length === 0);
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
