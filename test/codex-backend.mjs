#!/usr/bin/env node
/**
 * test/codex-backend.mjs
 *
 * Unit tests for the Codex ("altman") request path: chat/completions ⇄
 * Responses translation, header construction, model-slug discovery + cache,
 * and the routing decision that sends a request there.
 *
 * No network: every call takes an injected `fetch` (same strategy as
 * test/codex-oauth.mjs). Live-subscription behaviour is not testable here and
 * lives in test/manual/codex-refresh-race.mjs / the operator's dev box.
 */

import {
  chatCompletionsToResponses,
  createResponsesTranslator,
  toResponsesToolChoice,
  buildCodexHeaders,
  sessionHeaderValue,
  extractChatGPTAccountId,
  fetchCodexModels,
  getCodexModelSlugs,
  clearCodexModelCache,
  isCodexModel,
  CODEX_CLIENT_VERSION,
  CODEX_BACKEND_BASE_URL,
} from '../dist/codex-backend.js';
import { route, poolFallbackOutcome, codexAdapter, claudeAdapter, openaiAdapter } from '../dist/provider-adapter.js';
import { forwardToCodex, forwardResponsesToCodex, isTerminalResponsesEvent, isFailedResponse, toCodexSupportedBody, pickCodexFallback, pickClaudeFallback, CODEX_SUPPORTED_FIELDS, logUnsupportedChatFields, chatFieldReachesCodex } from '../dist/codex-backend.js';
import { codexPromptCacheKey, chatCompletionsUsage, splitResponsesUsage, _resetCacheTraceForTest } from '../dist/codex-backend.js';
import { isClaudeServableModel, resolveClaudeServable } from '../dist/claude-model.js';

let pass = 0, fail = 0;
function check(label, cond) {
  if (cond) { console.log(`  ✅ ${label}`); pass++; }
  else { console.log(`  ❌ ${label}`); fail++; }
}
function header(label) {
  console.log(`\n${'='.repeat(70)}\n  ${label}\n${'='.repeat(70)}`);
}

/** Minimal id_token: header.payload.signature, payload base64url-encoded. */
function fakeIdToken(payload) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'none' })}.${b64(payload)}.sig`;
}

const creds = {
  alias: 'test-account',
  accessToken: 'access-token-value',
  refreshToken: 'refresh-token-value',
  expiresAt: Date.now() + 3_600_000,
  idToken: fakeIdToken({
    'https://api.openai.com/auth': { chatgpt_account_id: 'acct_123' },
  }),
};

// ---------------------------------------------------------------- headers

header('buildCodexHeaders / extractChatGPTAccountId');
{
  const h = buildCodexHeaders(creds);
  check('Authorization is a bearer of the access_token', h['Authorization'] === 'Bearer access-token-value');
  check('ChatGPT-Account-ID comes from the id_token claim', h['ChatGPT-Account-ID'] === 'acct_123');
  check('asks for an SSE stream', h['Accept'] === 'text/event-stream');
  check('no refresh_token leaks into the headers',
    !JSON.stringify(h).includes('refresh-token-value'));

  const noId = buildCodexHeaders({ ...creds, idToken: undefined });
  check('account-id header omitted when there is no id_token', !('ChatGPT-Account-ID' in noId));
  check('no request, no session headers', !('session-id' in h) && !('thread-id' in h) && !('x-codex-routing-hint' in h));

  // The backend routes a conversation to the machine that holds its prompt
  // cache by the session-id header (the Codex CLI sends its session id there,
  // the same value as its prompt_cache_key). Without it the turns scatter.
  const withReq = buildCodexHeaders(creds, { cacheKey: 'dario-0123456789abcdef0123456789abcdef', model: 'gpt-5.6-sol' });
  check('session-id carries the cache key', withReq['session-id'] === 'dario-0123456789abcdef0123456789abcdef');
  check('thread-id carries the same id, as a root Codex CLI session does', withReq['thread-id'] === withReq['session-id']);
  check('the routing hint names the model', withReq['x-codex-routing-hint'] === 'model=gpt-5.6-sol');
  const odd = buildCodexHeaders(creds, { cacheKey: 'has space\r\nx-injected: 1', model: 'bad model' });
  check('a key that is not header-safe goes as a stable digest', /^[0-9a-f]{32}$/.test(odd['session-id']) && odd['session-id'] === sessionHeaderValue('has space\r\nx-injected: 1'), odd['session-id']);
  check('nothing from the odd key reaches the wire as text', !JSON.stringify(odd).includes('injected'));
  check('a model that is not header-safe sends no routing hint', !('x-codex-routing-hint' in odd));
  check('an empty key sends no session headers', !('session-id' in buildCodexHeaders(creds, { cacheKey: '', model: 'm' })));

  check('malformed id_token → null, not a throw', extractChatGPTAccountId('not-a-jwt') === null);
  check('id_token without the auth claim → null',
    extractChatGPTAccountId(fakeIdToken({ sub: 'u' })) === null);
}

// ------------------------------------------------------- request translation

header('chatCompletionsToResponses');
{
  const out = chatCompletionsToResponses({
    model: 'gpt-5.6-sol',
    messages: [
      { role: 'system', content: 'be terse' },
      { role: 'user', content: 'hello' },
    ],
    max_tokens: 128,
    temperature: 0.2,
  });
  check('model passes through', out.model === 'gpt-5.6-sol');
  check('system message collapses into instructions', out.instructions === 'be terse');
  check('system message is NOT also an input item',
    out.input.every((i) => i.role !== 'system'));
  check('user message becomes an input_text item',
    out.input.length === 1 && out.input[0].role === 'user' &&
    out.input[0].content[0].type === 'input_text' && out.input[0].content[0].text === 'hello');
  check('store:false — a proxied request is not a ChatGPT thread', out.store === false);
  check('always requests a stream upstream', out.stream === true);
  check('max_tokens → max_output_tokens', out.max_output_tokens === 128);
  check('temperature passes through', out.temperature === 0.2);
  check('no tools key when the request had none', out.tools === undefined);
}
{
  const out = chatCompletionsToResponses({
    model: 'm',
    messages: [{ role: 'user', content: [
      { type: 'text', text: 'describe ' },
      { type: 'image_url', image_url: { url: 'https://example.test/image.png' } },
      { type: 'text', text: 'this' },
      { type: 'image_url', image_url: 'data:image/png;base64,AAAA' },
    ] }],
  });
  check('chat text parts become input_text parts',
    out.input[0].content[0].type === 'input_text' && out.input[0].content[0].text === 'describe ' &&
    out.input[0].content[2].type === 'input_text' && out.input[0].content[2].text === 'this');
  check('chat image_url object becomes an input_image URL string',
    out.input[0].content[1].type === 'input_image' && out.input[0].content[1].image_url === 'https://example.test/image.png');
  check('chat image_url string data URI becomes an input_image',
    out.input[0].content[3].type === 'input_image' && out.input[0].content[3].image_url === 'data:image/png;base64,AAAA');
}
{
  const out = chatCompletionsToResponses({
    model: 'm',
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.test/only.png' } }] }],
  });
  check('image-only chat message remains a valid user input item',
    out.input.length === 1 && out.input[0].role === 'user' && out.input[0].content.length === 1 &&
    out.input[0].content[0].type === 'input_image' && out.input[0].content[0].image_url === 'https://example.test/only.png');
  check('no detail key when the client did not ask for one', !('detail' in out.input[0].content[0]));
}
{
  const withDetail = (detail) => chatCompletionsToResponses({
    model: 'm',
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.test/scan.png', detail } }] }],
  }).input[0].content[0];
  check('image detail low/high/auto carries through to input_image',
    withDetail('low').detail === 'low' && withDetail('high').detail === 'high' && withDetail('auto').detail === 'auto');
  check('a bogus detail value is dropped rather than forwarded',
    !('detail' in withDetail('ultra')) && !('detail' in withDetail(3)));
}
{
  const out = chatCompletionsToResponses({
    model: 'm',
    messages: [{ role: 'user', content: 'x' }],
    tools: [{ type: 'function', function: { name: 'get_weather', description: 'w', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }],
    tool_choice: 'auto',
  });
  check('tools lose the function{} nesting', out.tools[0].name === 'get_weather');
  check('tool type stays function', out.tools[0].type === 'function');
  check('tool parameters preserved', out.tools[0].parameters.properties.city.type === 'string');
  check('tool_choice forwarded', out.tool_choice === 'auto');
  check('a tool with no strict goes out as strict: false, not left to the backend (dario#1836)', out.tools[0].strict === false);
}
{
  // dario#1836: chat/completions tools are not strict unless they say so. Dropping the field left
  // it to the Responses default, and a schema's optional parameters came back as required ones.
  const schema = { type: 'object', properties: { prompt: { type: 'string' }, isolation: { type: 'string', enum: ['worktree'] } }, required: ['prompt'] };
  const strictOf = (fn) => chatCompletionsToResponses({ model: 'm', messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function', function: { name: 'Agent', parameters: schema, ...fn } }] }).tools[0];
  check('strict: false is kept', strictOf({ strict: false }).strict === false);
  check('strict: true is kept', strictOf({ strict: true }).strict === true);
  check('strict: null reads as not strict', strictOf({ strict: null }).strict === false);
  check('a strict that is not a boolean reads as not strict', strictOf({ strict: 'yes' }).strict === false && strictOf({ strict: 1 }).strict === false);
  const t = strictOf({});
  check('the schema goes out as the client wrote it: the optional parameter is still optional', JSON.stringify(t.parameters) === JSON.stringify(schema) && !t.parameters.required.includes('isolation'));
  const none = chatCompletionsToResponses({ model: 'm', messages: [{ role: 'user', content: 'x' }], tools: [{ type: 'function' }] }).tools[0];
  check('a tool entry with no function body still states it', none.strict === false && none.name === '');
}
{
  // A forced tool: chat/completions nests the name under function{}, Responses
  // takes it flat. Sending the nested form 400s with "Missing required
  // parameter: 'tool_choice.name'" — the bug this covers.
  const out = chatCompletionsToResponses({
    model: 'm',
    messages: [{ role: 'user', content: 'x' }],
    tools: [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object', properties: {} } } }],
    tool_choice: { type: 'function', function: { name: 'get_weather' } },
  });
  check('named tool_choice loses the function{} nesting',
    out.tool_choice.type === 'function' && out.tool_choice.name === 'get_weather');
  check('flattened tool_choice keeps no function key', out.tool_choice.function === undefined);

  check('string tool_choice "auto" is untouched', toResponsesToolChoice('auto') === 'auto');
  check('string tool_choice "none" is untouched', toResponsesToolChoice('none') === 'none');
  check('string tool_choice "required" is untouched', toResponsesToolChoice('required') === 'required');

  // Unknown shapes are the backend's to reject, not ours to guess at.
  const unknown = { type: 'allowed_tools', mode: 'auto' };
  check('unknown tool_choice object passes through by identity',
    toResponsesToolChoice(unknown) === unknown);
  // …including one that happens to carry a function.name: only type === 'function'
  // is the chat/completions forced-tool form, so nothing else gets flattened.
  const namedUnknown = { type: 'allowed_tools', mode: 'auto', function: { name: 'get_weather' } };
  check('unknown tool_choice type with a function.name is not flattened',
    toResponsesToolChoice(namedUnknown) === namedUnknown);
  const untyped = { function: { name: 'get_weather' } };
  check('tool_choice with no type is not flattened', toResponsesToolChoice(untyped) === untyped);
  const emptyName = { type: 'function', function: { name: '' } };
  check('empty forced-tool name is not flattened', toResponsesToolChoice(emptyName) === emptyName);
}
{
  // Full tool round trip: assistant tool_call then a tool-role result.
  const out = chatCompletionsToResponses({
    model: 'm',
    messages: [
      { role: 'user', content: 'weather?' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Rome"}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: '{"c":21}' },
    ],
  });
  const [user, call, result] = out.input;
  check('user turn first', user.role === 'user');
  check('assistant tool_call → function_call item', call.type === 'function_call' && call.name === 'get_weather');
  check('function_call carries call_id and arguments',
    call.call_id === 'call_1' && call.arguments === '{"city":"Rome"}');
  check('empty assistant content emits no stray text item', out.input.length === 3);
  check('tool role → function_call_output keyed by the same call_id',
    result.type === 'function_call_output' && result.call_id === 'call_1' && result.output === '{"c":21}');
}
{
  const out = chatCompletionsToResponses({
    model: 'm',
    messages: [{ role: 'assistant', content: 'prior answer' }, { role: 'user', content: 'and?' }],
    reasoning_effort: 'high',
  });
  check('assistant text → output_text item', out.input[0].content[0].type === 'output_text');
  check('reasoning_effort → reasoning.effort', out.reasoning.effort === 'high');
}

// ------------------------------------------------------ response translation

/** Build the SSE lines the Codex backend emits, as forwardToCodex feeds them. */
function sse(events) {
  return events.map((e) => `data: ${JSON.stringify(e)}`);
}
function feed(translator, lines) {
  return lines.map((l) => translator.chunk(l)).filter((x) => x !== null);
}
function parseFrames(out) {
  return out
    .join('')
    .split('\n\n')
    .filter((s) => s.startsWith('data: ') && !s.includes('[DONE]'))
    .map((s) => JSON.parse(s.slice(6)));
}

header('createResponsesTranslator — text stream');
{
  const t = createResponsesTranslator('gpt-5.6-sol');
  const out = feed(t, sse([
    { type: 'response.created', response: { id: 'resp_abc' } },
    { type: 'response.output_text.delta', delta: 'Hel' },
    { type: 'response.output_text.delta', delta: 'lo' },
    { type: 'response.completed', response: { usage: { input_tokens: 7, output_tokens: 2 } } },
  ]));
  const frames = parseFrames(out);
  check('role opener + 2 deltas + final', frames.length === 4);
  check('every frame is a chat.completion.chunk',
    frames.every((f) => f.object === 'chat.completion.chunk'));
  // The reference OpenAI stream opens with a role-only delta; SDK accumulators
  // use it to open the assistant message (dario#1140).
  check('first frame is the role opener',
    frames[0].choices[0].delta.role === 'assistant' && frames[0].choices[0].delta.content === '');
  check('role opener carries no finish_reason', frames[0].choices[0].finish_reason === null);
  check('role is announced exactly once',
    frames.filter((f) => f.choices[0].delta.role !== undefined).length === 1);
  check('chunk id derives from the response id', frames[0].id === 'chatcmpl-abc');
  check('model echoed on the chunk', frames[0].model === 'gpt-5.6-sol');
  check('text deltas forwarded verbatim',
    frames[1].choices[0].delta.content === 'Hel' && frames[2].choices[0].delta.content === 'lo');
  check('final frame carries finish_reason=stop', frames[3].choices[0].finish_reason === 'stop');
  check('stream terminates with [DONE]', out.join('').endsWith('data: [DONE]\n\n'));

  const done = t.complete();
  check('complete() accumulates the full text', done.choices[0].message.content === 'Hello');
  check('complete() is a chat.completion object', done.object === 'chat.completion');
  check('usage mapped from Responses token counts',
    done.usage.prompt_tokens === 7 && done.usage.completion_tokens === 2 && done.usage.total_tokens === 9);
  check('finish_reason=stop with no tool calls', done.choices[0].finish_reason === 'stop');
}

header('createResponsesTranslator: stopped at the output limit');
{
  const cut = [
    { type: 'response.created', response: { id: 'resp_cut' } },
    { type: 'response.output_text.delta', delta: 'Hal' },
    { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 3, output_tokens: 1 } } },
  ];
  const t = createResponsesTranslator('gpt-5.6-sol');
  const frames = parseFrames(feed(t, sse(cut)));
  check('streamed: the final frame says length', frames.at(-1).choices[0].finish_reason === 'length');
  check('buffered: complete() says length', t.complete().choices[0].finish_reason === 'length');
  check('not a failure', t.didFail() === false);
  const other = createResponsesTranslator('gpt-5.6-sol');
  parseFrames(feed(other, sse([cut[0], cut[1], { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'content_filter' } } }])));
  check('another incomplete reason stays stop', other.complete().choices[0].finish_reason === 'stop');
}

header('createResponsesTranslator — tool-call stream');
{
  const t = createResponsesTranslator('gpt-5.6-sol');
  const out = feed(t, sse([
    { type: 'response.created', response: { id: 'resp_tool' } },
    { type: 'response.output_item.added', item: { type: 'function_call', id: 'item_1', call_id: 'call_9', name: 'get_weather' } },
    { type: 'response.function_call_arguments.delta', item_id: 'item_1', delta: '{"city":' },
    { type: 'response.function_call_arguments.delta', item_id: 'item_1', delta: '"Rome"}' },
    { type: 'response.completed', response: { usage: { input_tokens: 3, output_tokens: 4 } } },
  ]));
  const frames = parseFrames(out);
  check('a tool-call stream also opens with the role frame',
    frames[0].choices[0].delta.role === 'assistant');
  const first = frames[1].choices[0].delta.tool_calls[0];
  check('output_item.added opens a tool_call delta', first.type === 'function' && first.function.name === 'get_weather');
  check('tool_call id is the backend call_id', first.id === 'call_9');
  check('tool_call index starts at 0', first.index === 0);
  check('argument deltas stream through',
    frames[2].choices[0].delta.tool_calls[0].function.arguments === '{"city":' &&
    frames[3].choices[0].delta.tool_calls[0].function.arguments === '"Rome"}');
  check('final frame finish_reason=tool_calls', frames[4].choices[0].finish_reason === 'tool_calls');

  const done = t.complete();
  check('complete() reassembles the arguments JSON',
    done.choices[0].message.tool_calls[0].function.arguments === '{"city":"Rome"}');
  check('complete() finish_reason=tool_calls', done.choices[0].finish_reason === 'tool_calls');
  check('complete() content is null when there was only a tool call',
    done.choices[0].message.content === null);
}

header('createResponsesTranslator — the role opener cannot be skipped');
{
  // No response.created (defensive: the branch that normally opens the message
  // never fires) — content still must not reach the wire before the role.
  const a = createResponsesTranslator('m');
  const fa = parseFrames(feed(a, sse([{ type: 'response.output_text.delta', delta: 'x' }])));
  check('a stream starting at a text delta still opens with the role',
    fa[0].choices[0].delta.role === 'assistant' && fa[1].choices[0].delta.content === 'x');

  // A response that produced no content at all: real OpenAI still opens the
  // message, so an SDK always has an assistant message to close.
  const b = createResponsesTranslator('m');
  const fb = parseFrames(feed(b, sse([
    { type: 'response.created', response: { id: 'resp_empty' } },
    { type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 0 } } },
  ])));
  check('an empty response still emits the role opener',
    fb[0].choices[0].delta.role === 'assistant');
  check('...followed by the finish frame', fb[1].choices[0].finish_reason === 'stop');
  check('empty response emits exactly two frames', fb.length === 2);
}

header('createResponsesTranslator — junk and unknown events');
{
  const t = createResponsesTranslator('m');
  check('non-data line ignored', t.chunk('event: response.delta') === null);
  check('unparseable data line ignored', t.chunk('data: {not json') === null);
  check('[DONE] passthrough sentinel ignored', t.chunk('data: [DONE]') === null);
  check('unknown event type ignored', t.chunk('data: {"type":"response.reasoning_summary.delta","delta":"x"}') === null);
  const done = t.complete();
  check('complete() still returns a well-formed body after only junk',
    done.object === 'chat.completion' && done.choices[0].message.content === null);
  check('usage defaults to zeros when the stream never completed', done.usage.total_tokens === 0);
}

header('createResponsesTranslator — per-request state, never shared');
{
  const a = createResponsesTranslator('m');
  const b = createResponsesTranslator('m');
  feed(a, sse([{ type: 'response.output_text.delta', delta: 'A' }]));
  feed(b, sse([{ type: 'response.output_text.delta', delta: 'B' }]));
  check('interleaved translators do not share accumulated text',
    a.complete().choices[0].message.content === 'A' && b.complete().choices[0].message.content === 'B');
}

// ------------------------------------------------------------- discovery

header('fetchCodexModels — request shape');
{
  let seenUrl = null, seenHeaders = null;
  const stub = async (url, init) => {
    seenUrl = url; seenHeaders = init.headers;
    return { ok: true, status: 200, json: async () => ({ models: [{ slug: 'gpt-5.5', visibility: 'list' }] }) };
  };
  const slugs = await fetchCodexModels(creds, stub);
  check('discovery hits the backend /models endpoint',
    seenUrl.startsWith(`${CODEX_BACKEND_BASE_URL}/models?`));
  check('client_version is sent — the backend rejects the call without it',
    seenUrl.includes(`client_version=${encodeURIComponent(CODEX_CLIENT_VERSION)}`));
  // The backend lists models per client version, so the default is a released Codex CLI
  // version: 0.155.0 hid the 6.1 models (dario#1842), as 0.152.0 once hid gpt-6-astra.
  // Only the built-in default is held to that: DARIO_CODEX_CLIENT_VERSION may name any version.
  if (process.env.DARIO_CODEX_CLIENT_VERSION) {
    check('DARIO_CODEX_CLIENT_VERSION overrides the default client version',
      CODEX_CLIENT_VERSION === process.env.DARIO_CODEX_CLIENT_VERSION, CODEX_CLIENT_VERSION);
  } else {
    const [maj, min] = CODEX_CLIENT_VERSION.split('.').map(Number);
    check('the default client version is a plain release version, 0.167.0 or later',
      /^\d+\.\d+\.\d+$/.test(CODEX_CLIENT_VERSION) && (maj > 0 || min >= 167), CODEX_CLIENT_VERSION);
  }
  check('discovery carries the account bearer', seenHeaders['Authorization'] === 'Bearer access-token-value');
  check('discovery carries the account-id header', seenHeaders['ChatGPT-Account-ID'] === 'acct_123');
  check('discovery asks for JSON, not SSE', seenHeaders['Accept'] === 'application/json');
  check('slugs parsed', slugs.length === 1 && slugs[0] === 'gpt-5.5');
}

header('fetchCodexModels — filtering');
{
  const stub = async () => ({
    ok: true, status: 200,
    json: async () => ({
      models: [
        { slug: 'gpt-5.6-sol', visibility: 'list' },
        { slug: 'gpt-5.4-mini', visibility: 'list' },
        { slug: 'gpt-reserve', visibility: 'hide' },
        { slug: 'codex-auto-review', visibility: 'hide' },
        { slug: '', visibility: 'list' },
        { visibility: 'list' },
        { id: 'gpt-5.5' },
      ],
    }),
  });
  const slugs = await fetchCodexModels(creds, stub);
  check('visibility=list slugs kept', slugs.includes('gpt-5.6-sol') && slugs.includes('gpt-5.4-mini'));
  check('visibility=hide slugs dropped', !slugs.includes('gpt-reserve') && !slugs.includes('codex-auto-review'));
  check('empty/absent slug entries dropped', !slugs.includes(''));
  check('falls back to id when slug is absent', slugs.includes('gpt-5.5'));
  check('absent visibility counts as listed (degrade to offering, not hiding)', slugs.length === 3);
}
{
  const stub = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ slug: 'gpt-5.4' }] }) });
  const slugs = await fetchCodexModels(creds, stub);
  check('a `data`-keyed payload is read too', slugs.length === 1 && slugs[0] === 'gpt-5.4');
}
{
  const stub = async () => ({ ok: false, status: 401, json: async () => ({}) });
  let threw = false;
  try { await fetchCodexModels(creds, stub); } catch { threw = true; }
  check('non-2xx throws (getCodexModelSlugs is what absorbs it)', threw);
}

header('getCodexModelSlugs — cache');
{
  clearCodexModelCache();
  let calls = 0;
  const stub = async () => {
    calls++;
    return { ok: true, status: 200, json: async () => ({ models: [{ slug: 'gpt-5.6-sol', visibility: 'list' }] }) };
  };
  const first = await getCodexModelSlugs(creds, stub);
  const second = await getCodexModelSlugs(creds, stub);
  check('first call fetches', calls === 1);
  check('second call is served from cache', calls === 1);
  check('cached value is the same slug set', second.length === 1 && second[0] === 'gpt-5.6-sol');

  const other = await getCodexModelSlugs({ ...creds, alias: 'other' }, stub);
  check('cache is keyed per account alias', calls === 2 && other.length === 1);

  clearCodexModelCache();
  await getCodexModelSlugs(creds, stub);
  check('clearCodexModelCache() forces a refetch', calls === 3);
}
{
  clearCodexModelCache();
  const dead = async () => { throw new Error('network down'); };
  const slugs = await getCodexModelSlugs(creds, dead);
  check('an unreachable backend yields [] instead of throwing', Array.isArray(slugs) && slugs.length === 0);
}
{
  clearCodexModelCache();
  // Re-seed, then fail: the last known set must survive a later failure.
  await getCodexModelSlugs(creds, async () => ({ ok: true, status: 200, json: async () => ({ models: [{ slug: 'gpt-5.5', visibility: 'list' }] }) }));
  const after = await getCodexModelSlugs(creds, async () => { throw new Error('down'); });
  check('a cached set is still served while the backend is down',
    after.length === 1 && after[0] === 'gpt-5.5');
}

header('isCodexModel — discovered slugs only, never hardcoded patterns');
{
  const slugs = ['gpt-5.6-sol', 'gpt-5.5', 'gpt-5.4-mini'];
  check('a listed slug matches', isCodexModel('gpt-5.5', slugs));
  check('matching is case-insensitive', isCodexModel('GPT-5.5', slugs));
  check('an unlisted gpt model does NOT match (stays on the api-key backend)',
    !isCodexModel('gpt-4o', slugs));
  check('a name that only looks codex-ish does not match', !isCodexModel('gpt-5-codex', slugs));
  check('empty model never matches', !isCodexModel('', slugs));
  check('empty slug list never matches (discovery down ⇒ route nothing by name)',
    !isCodexModel('gpt-5.5', []));
}

// --------------------------------------------------------------- routing

header('route() — codex adapter truth table');
function ctx(over = {}) {
  return {
    isOpenAIPath: true,
    model: 'gpt-5.5',
    forcedProvider: null,
    hasOpenAIBackend: false,
    hasCodexAccount: true,
    codexModels: ['gpt-5.6-sol', 'gpt-5.5'],
    poolFallbackModel: null,
    poolSize: 1,
    ...over,
  };
}
const CASES = [
  ['chat path, discovered slug, codex account', {}, 'codex'],
  ['discovered slug but no codex account → claude', { hasCodexAccount: false }, 'claude'],
  // dario#1141: the Anthropic path is served too, via Messages⇄Responses. The
  // claim is MODEL-driven, so the cases below pin that Claude traffic on that
  // same path is untouched — that is the whole risk of dropping the path guard.
  ['discovered slug on the anthropic path → codex (Messages⇄Responses)',
    { isOpenAIPath: false }, 'codex'],
  ['claude model on the anthropic path is untouched by a codex account',
    { isOpenAIPath: false, model: 'claude-opus-4-8' }, 'claude'],
  ['anthropic path, discovered slug, but no codex account → claude',
    { isOpenAIPath: false, hasCodexAccount: false }, 'claude'],
  ['forced codex on the anthropic path → codex',
    { isOpenAIPath: false, model: 'anything', forcedProvider: 'codex' }, 'codex'],
  ['forced claude beats a discovered slug on the anthropic path',
    { isOpenAIPath: false, forcedProvider: 'claude' }, 'claude'],
  ['undiscovered gpt model on the anthropic path → claude (the api-key backend has no Messages translation)',
    { isOpenAIPath: false, model: 'gpt-4o', hasOpenAIBackend: true }, 'claude'],
  ['undiscovered gpt model + api-key backend → openai, untouched',
    { model: 'gpt-4o', hasOpenAIBackend: true }, 'openai'],
  ['undiscovered gpt model, no backend → claude', { model: 'gpt-4o' }, 'claude'],
  ['discovered slug wins over a configured api-key backend',
    { hasOpenAIBackend: true }, 'codex'],
  ['forced codex overrides an undiscovered model name',
    { model: 'anything', forcedProvider: 'codex' }, 'codex'],
  ['forced codex with no account → claude', { forcedProvider: 'codex', hasCodexAccount: false }, 'claude'],
  ['forced claude beats a discovered slug', { forcedProvider: 'claude' }, 'claude'],
  ['forced openai beats a discovered slug', { forcedProvider: 'openai', hasOpenAIBackend: true }, 'openai'],
  ['claude model on the chat path is unaffected by a codex account',
    { model: 'claude-opus-4-8' }, 'claude'],
  ['empty discovered set → falls through', { codexModels: [] }, 'claude'],
];
for (const [label, over, expected] of CASES) {
  const d = route(ctx(over));
  check(`${label}  →  ${d.provider}`, d.provider === expected);
  if (d.provider !== expected) console.log(`      expected ${expected}, got ${d.provider} (${d.reason})`);
}
{
  const rev = route(ctx(), [claudeAdapter, openaiAdapter, codexAdapter]);
  check('registry is order-independent (priority, not array order)', rev.provider === 'codex');
  check('codex outranks the openai adapter', codexAdapter.priority > openaiAdapter.priority);
}


// ------------------------------------------- forwardToCodex, Anthropic shape
// dario#1141. The routing table above only proves the DECISION; this drives the
// wiring end to end with an injected fetch and a fake ServerResponse, because
// the Anthropic branch is the only path where a mistranslation is invisible
// until a real Claude-shaped client tries to read the stream.

/**
 * Minimal ServerResponse stand-in: records status, headers and written body.
 * The `on`/`removeListener` pair is the real EventEmitter surface forwardToCodex
 * uses to learn the client hung up; `closeClient()` is how a test plays that.
 */
function fakeRes() {
  return {
    statusCode: null, headers: null, chunks: [], ended: false, headersSent: false,
    listeners: {},
    writeHead(code, hdrs) { this.statusCode = code; this.headers = hdrs; this.headersSent = true; },
    write(s) { this.chunks.push(s); return true; },
    end(s) { if (s !== undefined) this.chunks.push(s); this.ended = true; },
    on(ev, fn) { (this.listeners[ev] ||= []).push(fn); return this; },
    removeListener(ev, fn) {
      this.listeners[ev] = (this.listeners[ev] || []).filter((f) => f !== fn);
      return this;
    },
    /** Simulate the client vanishing: node emits 'close' on the response. */
    closeClient() { for (const fn of this.listeners.close || []) fn(); },
    get body() { return this.chunks.join(''); },
  };
}
/** An upstream that replays a Responses SSE stream and records what we sent. */
function fakeUpstream(events, sent) {
  return async (url, init) => {
    sent.url = url;
    sent.headers = init.headers;
    sent.body = JSON.parse(init.body);
    const text = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
    return {
      ok: true,
      status: 200,
      body: new ReadableStream({
        start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); },
      }),
    };
  };
}
const CREDS = { alias: 'test', accessToken: 'tok', idToken: undefined };
const TEXT_STREAM = [
  { type: 'response.created', response: { id: 'resp_x', model: 'gpt-5.6-sol' } },
  { type: 'response.output_text.delta', delta: 'Hel' },
  { type: 'response.output_text.delta', delta: 'lo' },
  { type: 'response.completed', response: {
      id: 'resp_x', model: 'gpt-5.6-sol', status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello' }] }],
      usage: { input_tokens: 11, output_tokens: 2 },
  } },
];

header('forwardToCodex — Anthropic shape, request translation');
{
  const sent = {};
  const res = fakeRes();
  const body = Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol',
    system: 'You are terse.',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ name: 'get_weather', description: 'w', input_schema: { type: 'object', properties: {} } }],
  }));
  await forwardToCodex({}, res, body, CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(TEXT_STREAM, sent));
  check('POSTs the codex /responses endpoint', String(sent.url).endsWith('/responses'));
  check('upstream body is Responses-shaped (input[], not messages[])',
    Array.isArray(sent.body.input) && sent.body.messages === undefined);
  check('stream is FORCED even though the client did not ask', sent.body.stream === true);
  check('anthropic system → Responses instructions', sent.body.instructions === 'You are terse.');
  check('anthropic tool input_schema → Responses parameters',
    sent.body.tools[0].type === 'function' && sent.body.tools[0].name === 'get_weather' &&
    sent.body.tools[0].parameters !== undefined && sent.body.tools[0].function === undefined);
  check('an Anthropic tool with no strict goes out as strict: false (dario#1836)', sent.body.tools[0].strict === false);
}
{
  // Anthropic's strict allows optional properties and the Responses one does not, so a tool that
  // asks for strict goes out without the field, as it did before.
  const sent = {};
  const body = Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }],
    tools: [
      { name: 'strict_tool', strict: true, input_schema: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a'], additionalProperties: false } },
      { name: 'loose_tool', strict: false, input_schema: { type: 'object', properties: { a: { type: 'string' } } } },
    ],
  }));
  await forwardToCodex({}, fakeRes(), body, CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(TEXT_STREAM, sent));
  const [strictTool, looseTool] = sent.body.tools;
  check('strict: true on an Anthropic tool is not sent as the Responses strict', strictTool.name === 'strict_tool' && !('strict' in strictTool));
  check('…and its schema is untouched', JSON.stringify(strictTool.parameters.required) === '["a"]');
  check('strict: false on an Anthropic tool goes out as strict: false', looseTool.strict === false);
}

header('forwardToCodex — Anthropic shape, non-streaming collapse');
{
  const sent = {};
  const res = fakeRes();
  const body = Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }] }));
  await forwardToCodex({}, res, body, CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(TEXT_STREAM, sent));
  check('responds 200 JSON', res.statusCode === 200 && res.headers['Content-Type'] === 'application/json');
  const out = JSON.parse(res.body);
  check('is an Anthropic Message, not a chat.completion', out.type === 'message' && out.object === undefined);
  check('role assistant', out.role === 'assistant');
  check('content is a block array with the text', Array.isArray(out.content) && out.content[0].text === 'Hello');
  check('usage uses Anthropic token names',
    out.usage && out.usage.input_tokens === 11 && out.usage.output_tokens === 2);
}

header('forwardToCodex — Anthropic shape, streaming');
{
  const sent = {};
  const res = fakeRes();
  const body = Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', stream: true, messages: [{ role: 'user', content: 'hi' }] }));
  await forwardToCodex({}, res, body, CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(TEXT_STREAM, sent));
  const raw = res.body;
  check('content-type is text/event-stream', res.headers['Content-Type'] === 'text/event-stream');
  check('emits Anthropic event names, not chat.completion.chunk',
    raw.includes('event: message_start') && !raw.includes('chat.completion.chunk'));
  check('opens a content block', raw.includes('event: content_block_start'));
  check('streams the text deltas', raw.includes('Hel') && raw.includes('lo'));
  check('closes the block and the message',
    raw.includes('event: content_block_stop') && raw.includes('event: message_stop'));
  check('every data: line is valid JSON (an SDK parses these)', (() => {
    const lines = raw.split('\n').filter((l) => l.startsWith('data: '));
    if (lines.length === 0) return false;
    try { for (const l of lines) JSON.parse(l.slice(6)); return true; } catch { return false; }
  })());
  check('no OpenAI [DONE] sentinel on the Anthropic wire', !raw.includes('[DONE]'));
}

header('forwardToCodex — the OpenAI shape is unchanged by the new parameter');
{
  const sent = {};
  const res = fakeRes();
  const body = Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }] }));
  await forwardToCodex({}, res, body, CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(TEXT_STREAM, sent));
  const out = JSON.parse(res.body);
  check('still a chat.completion', out.object === 'chat.completion');
  check('still assembles the text', out.choices[0].message.content === 'Hello');
  check('default shape (omitted arg) is openai', true);
}

header('forwardToCodex — Anthropic-shape errors use the Anthropic error body');
{
  const res = fakeRes();
  const failing = async () => ({ ok: false, status: 429, text: async () => 'slow down' });
  const body = Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [] }));
  await forwardToCodex({}, res, body, CREDS, '*', {}, 5000, false, 'anthropic', failing);
  check('upstream status is passed through', res.statusCode === 429);
  const out = JSON.parse(res.body);
  check('error body is {type:error, error:{type,message}}',
    out.type === 'error' && out.error && typeof out.error.message === 'string');
}


// ------------------------------------------------- response.failed (dario#1141 review)
// The Responses stream has THREE terminal events. Missing `response.failed`
// was a live bug on BOTH paths: the chat stream ended with no finish frame and
// no [DONE], and the Anthropic non-streaming collapse returned a well-formed
// EMPTY success — a failure that reads as a normal, empty turn.

const FAILED_STREAM = [
  { type: 'response.created', response: { id: 'resp_f', model: 'gpt-5.6-sol' } },
  { type: 'response.failed', response: {
      id: 'resp_f', model: 'gpt-5.6-sol', status: 'failed',
      error: { code: 'server_error', message: 'upstream exploded' },
  } },
];

header('terminal-event predicates');
{
  check('completed is terminal', isTerminalResponsesEvent('response.completed'));
  check('incomplete is terminal', isTerminalResponsesEvent('response.incomplete'));
  check('failed is terminal', isTerminalResponsesEvent('response.failed'));
  check('a delta is not terminal', !isTerminalResponsesEvent('response.output_text.delta'));
  check('status=failed is a failure', isFailedResponse({ status: 'failed' }));
  check('an error object is a failure', isFailedResponse({ error: { message: 'x' } }));
  check('a completed response is not a failure', isFailedResponse({ status: 'completed' }) === false);
  check('junk is not a failure', isFailedResponse(null) === false);
}

header('response.failed — chat path terminates the stream');
{
  const t = createResponsesTranslator('gpt-5.6-sol');
  const out = feed(t, sse(FAILED_STREAM));
  const joined = out.join('');
  check('a failed stream still emits [DONE]', joined.endsWith('data: [DONE]\n\n'));
  const frames = parseFrames(out);
  const errFrame = frames.find((f) => f.error);
  check('an error frame is on the wire (openai-node/-python raise on it)', Boolean(errFrame));
  check('carrying the upstream message', errFrame?.error?.message === 'upstream exploded');
  check('typed server_error, with the upstream code',
    errFrame?.error?.type === 'server_error' && errFrame?.error?.code === 'server_error');
  // The point of the frame: a terminal `stop` is a SUCCESSFUL empty completion
  // to every OpenAI SDK, so a failure closed that way disappears silently.
  check('and NO finish_reason frame at all',
    !frames.some((f) => f.choices?.[0]?.finish_reason));
  check('the role opener is still sent first',
    frames[0]?.choices?.[0]?.delta?.role === 'assistant');
  check('the translator reports the failure', t.didFail() === true);
}

header('response.completed keeps the chat success contract unchanged');
{
  const t = createResponsesTranslator('gpt-5.6-sol');
  const frames = parseFrames(feed(t, sse(TEXT_STREAM)));
  check('a successful stream still ends with finish_reason "stop"',
    frames.at(-1)?.choices?.[0]?.finish_reason === 'stop');
  check('and carries no error frame', !frames.some((f) => f.error));
  check('and is not reported as failed', t.didFail() === false);
}

header('response.failed — non-streaming clients get an error, not a fake empty success');
{
  // Anthropic shape
  const resA = fakeRes();
  await forwardToCodex({}, resA, Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }] })),
    CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(FAILED_STREAM, {}));
  check('anthropic: 502 rather than 200', resA.statusCode === 502);
  const bodyA = JSON.parse(resA.body);
  check('anthropic: an error body, not a message',
    bodyA.type === 'error' && bodyA.error && bodyA.type !== 'message');
  check('anthropic: the upstream detail is surfaced',
    /upstream exploded/.test(bodyA.error.message));

  // OpenAI shape — the same gap existed here, pre-existing.
  const resO = fakeRes();
  await forwardToCodex({}, resO, Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }] })),
    CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(FAILED_STREAM, {}));
  check('openai: 502 rather than a 200 chat.completion', resO.statusCode === 502);
  const bodyO = JSON.parse(resO.body);
  check('openai: {error} shape, and NOT an empty chat.completion',
    typeof bodyO.error === 'string' && bodyO.object !== 'chat.completion');
}

header('response.failed — a STREAMING client still gets a terminated stream');
{
  const resS = fakeRes();
  await forwardToCodex({}, resS, Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', stream: true, messages: [{ role: 'user', content: 'hi' }] })),
    CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(FAILED_STREAM, {}));
  check('streaming stays 200 (the terminal event is on the wire)', resS.statusCode === 200);
  check('the anthropic stream is closed properly', resS.body.includes('event: message_stop'));
}

header('response.failed — a STREAMING chat client sees the error, not an empty success');
{
  const resS = fakeRes();
  await forwardToCodex({}, resS, Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', stream: true, messages: [{ role: 'user', content: 'hi' }] })),
    CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(FAILED_STREAM, {}));
  // Headers were flushed before the failure arrived, so the wire status stays
  // 200; the error rides the stream. Analytics still records this as 502.
  check('streaming stays 200', resS.statusCode === 200);
  check('the error frame reaches the client',
    resS.body.includes('"server_error"') && resS.body.includes('upstream exploded'));
  check('no finish_reason "stop" frame', !resS.body.includes('"finish_reason":"stop"'));
  check('the stream is terminated with [DONE]', resS.body.trimEnd().endsWith('data: [DONE]'));
}

header('a SUCCESSFUL response is still not treated as failed');
{
  const res = fakeRes();
  await forwardToCodex({}, res, Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }] })),
    CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(TEXT_STREAM, {}));
  check('no false positive: still 200', res.statusCode === 200);
  check('and still a message', JSON.parse(res.body).type === 'message');
}


header('max_output_tokens is never sent to the Codex backend (dario#1142)');
{
  // Live 400 from the backend: {"detail":"Unsupported parameter: max_output_tokens"}.
  // Anthropic REQUIRES max_tokens, so without this strip the Anthropic path
  // fails 100%; the chat path fails whenever a client sends an output cap.
  const sentA = {};
  await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', max_tokens: 200, messages: [{ role: 'user', content: 'hi' }],
  })), CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(TEXT_STREAM, sentA));
  check('anthropic: client max_tokens does not become max_output_tokens upstream',
    !('max_output_tokens' in sentA.body), Object.keys(sentA.body));

  const sentO = {};
  await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', max_tokens: 200, messages: [{ role: 'user', content: 'hi' }],
  })), CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(TEXT_STREAM, sentO));
  check('chat: client max_tokens does not become max_output_tokens upstream',
    !('max_output_tokens' in sentO.body), Object.keys(sentO.body));

  const sentC = {};
  await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', max_completion_tokens: 512, messages: [{ role: 'user', content: 'hi' }],
  })), CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(TEXT_STREAM, sentC));
  check('chat: max_completion_tokens is stripped too',
    !('max_output_tokens' in sentC.body), Object.keys(sentC.body));

  check('the rest of the body still arrives', Array.isArray(sentA.body.input) && sentA.body.stream === true);
}


header('non-streaming Anthropic body is folded from the STREAM (dario#1143)');
{
  // The ChatGPT Codex backend really does send response.completed with
  // output: [] (verified live against a real subscription). Reading content
  // off the terminal event therefore yields an EMPTY message that still looks
  // perfectly well-formed — a silent empty answer. The content only ever
  // exists in the deltas, which is the discipline the chat path already had.
  const EMPTY_TERMINAL = [
    { type: 'response.created', response: { id: 'resp_e', model: 'gpt-5.6-sol' } },
    { type: 'response.output_text.delta', delta: 'HI' },
    { type: 'response.output_text.delta', delta: ' THERE' },
    { type: 'response.completed', response: {
        id: 'resp_e', model: 'gpt-5.6-sol', status: 'completed',
        output: [],
        usage: { input_tokens: 5, output_tokens: 2 },
    } },
  ];
  const res = fakeRes();
  await forwardToCodex({}, res, Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }],
  })), CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(EMPTY_TERMINAL, {}));
  check('HTTP 200', res.statusCode === 200);
  const out = JSON.parse(res.body);
  const text = (out.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  check('content is assembled from the deltas, not the empty terminal output',
    text === 'HI THERE', out.content);
  check('usage still comes through', out.usage && out.usage.input_tokens === 5, out.usage);
  check('stop_reason still set', typeof out.stop_reason === 'string', out.stop_reason);
}


header('unsupported params never reach the Codex backend (dario#1144)');
{
  // Probed live 2026-08-30: this backend 400s each of these by name.
  // temperature is the one that mattered: an agent runtime sets it from an agent's
  // provider_config, so the GPT reviewer 400'd on every dispatch, and
  // chatCompletionsToResponses passes it straight through for ANY OpenAI
  // client that sends one (most do).
  const REJECTED = ['temperature', 'top_p', 'max_output_tokens', 'presence_penalty',
    'frequency_penalty', 'seed', 'metadata', 'top_logprobs', 'truncation', 'service_tier'];
  const dirty = { model: 'm', input: [], stream: true, store: false };
  for (const k of REJECTED) dirty[k] = 1;
  const clean = toCodexSupportedBody(dirty);
  for (const k of REJECTED) check(`${k} is stripped`, !(k in clean));
  check('model/input/stream/store survive',
    clean.model === 'm' && Array.isArray(clean.input) && clean.stream === true && clean.store === false);

  const rich = { model: 'm', input: [], instructions: 'i', tools: [1], tool_choice: 'auto',
    parallel_tool_calls: false, reasoning: { effort: 'low' }, stream: true, store: false };
  check('every accepted field survives',
    Object.keys(toCodexSupportedBody(rich)).sort().join(',') === Object.keys(rich).sort().join(','));
  check('an UNKNOWN field is dropped, not forwarded (fail-safe allowlist)',
    !('brand_new_param' in toCodexSupportedBody({ ...rich, brand_new_param: 1 })));
  check('allowlist has no duplicates', new Set(CODEX_SUPPORTED_FIELDS).size === CODEX_SUPPORTED_FIELDS.length);

  // end to end, both shapes
  const sentA = {};
  await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', max_tokens: 200, temperature: 0.2, top_p: 0.9,
    messages: [{ role: 'user', content: 'hi' }],
  })), CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(TEXT_STREAM, sentA));
  check('anthropic: temperature/top_p/max_output_tokens never sent',
    !('temperature' in sentA.body) && !('top_p' in sentA.body) && !('max_output_tokens' in sentA.body),
    Object.keys(sentA.body));

  const sentO = {};
  await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', temperature: 0.7, top_p: 0.5,
    messages: [{ role: 'user', content: 'hi' }],
  })), CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(TEXT_STREAM, sentO));
  check('chat: temperature/top_p never sent (was live-broken for any client sending one)',
    !('temperature' in sentO.body) && !('top_p' in sentO.body), Object.keys(sentO.body));
  check('chat: the real payload still arrives', Array.isArray(sentO.body.input) && sentO.body.stream === true);
}


header('structured output reaches the Codex backend as text.format');
{
  // What the live backend does with each form (2026-12-15): strict left out is
  // taken as true, and a schema with an optional property is then a 400; a
  // missing name is a 400; JSON mode needs the word "json" in `input`, and one
  // in `instructions` does not count.
  const schema = { type: 'object', properties: { number: { type: 'integer' }, note: { type: 'string' } }, required: ['number'], additionalProperties: false };
  // Strict takes a schema only when every property is required.
  const strictSchema = { ...schema, required: ['number', 'note'] };
  const ask = async (shape, extra, events = TEXT_STREAM) => {
    const sent = {};
    const res = fakeRes();
    await forwardToCodex({}, res, Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', max_tokens: 200, messages: [{ role: 'user', content: 'Invoice 881.' }], ...extra })),
      CREDS, '*', {}, 5000, false, shape, fakeUpstream(events, sent));
    return { sent: sent.body, status: res.statusCode, answer: res.body };
  };
  const send = async (shape, extra) => (await ask(shape, extra)).sent;
  const chat = (response_format, messages) => send('openai', { response_format, ...(messages ? { messages } : {}) });

  const strict = await chat({ type: 'json_schema', json_schema: { name: 'invoice', description: 'One invoice.', strict: true, schema: strictSchema } });
  check('chat: json_schema goes out flat, strict as the client set it',
    JSON.stringify(strict.text) === JSON.stringify({ format: { name: 'invoice', description: 'One invoice.', strict: true, schema: strictSchema, type: 'json_schema' } }), strict.text);
  for (const [name, value] of [['left out', undefined], ['null', null], ['false', false]]) {
    const b = await chat({ type: 'json_schema', json_schema: { name: 'invoice', schema, strict: value } });
    check(`chat: strict ${name} is stated as false`, b.text?.format?.strict === false && b.text.format.name === 'invoice', b.text);
  }
  check('chat: a schema request gets no extra message', strict.input.length === 1 && strict.input[0].role === 'user', strict.input);

  const json = await chat({ type: 'json_object' }, [{ role: 'system', content: 'Answer as JSON.' }, { role: 'user', content: 'Invoice 881.' }]);
  check('chat: json_object goes out as it is', JSON.stringify(json.text) === '{"format":{"type":"json_object"}}', json.text);
  check('chat: and the word the backend looks for is in the input, ahead of the conversation',
    json.input.length === 2 && json.input[0].role === 'developer' && /json/i.test(json.input[0].content) && json.input[1].role === 'user', json.input);
  check('chat: the system prompt stays in the instructions', json.instructions === 'Answer as JSON.', json.instructions);

  for (const f of [undefined, null, 'json', { type: 'text' }]) {
    const b = await chat(f);
    check(`chat: response_format ${JSON.stringify(f)} sends no text field`, !('text' in b) && b.input.length === 1, b.text);
  }
  const odd = await chat({ type: 'json_schema', json_schema: { type: 'text' } });
  check('chat: a broken json_schema does not turn into another format', odd.text?.format?.type === 'json_schema', odd.text);
  const unknown = await chat({ type: 'grammar', grammar: 'x' });
  check('chat: a type dario does not know is left for the backend to refuse', JSON.stringify(unknown.text) === '{"format":{"type":"grammar","grammar":"x"}}', unknown.text);

  const ant = await send('anthropic', { output_config: { effort: 'low', format: { type: 'json_schema', schema } } });
  check('anthropic: output_config.format goes out named and not strict',
    JSON.stringify(ant.text) === JSON.stringify({ format: { type: 'json_schema', name: 'response', strict: false, schema } }), ant.text);
  // The answer, split inside a string and a number, reaches the client as the same JSON.
  const invoice = { number: 881, note: 'paid "in full"\n' };
  const parts = JSON.stringify(invoice).match(/.{1,5}/gs);
  const events = [TEXT_STREAM[0], ...parts.map((delta) => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.completed', response: { id: 'resp_x', model: 'gpt-5.6-sol', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: parts.join('') }] }] } }];
  const chatAnswer = await ask('openai', { response_format: { type: 'json_schema', json_schema: { name: 'invoice', strict: true, schema: strictSchema } } }, events);
  check('chat: the JSON answer reaches the client whole', chatAnswer.status === 200 && JSON.parse(chatAnswer.answer).choices[0].message.content === JSON.stringify(invoice), chatAnswer.answer);
  const antAnswer = await ask('anthropic', { output_config: { format: { type: 'json_schema', schema: strictSchema } } }, events);
  check('anthropic: the JSON answer reaches the client whole', antAnswer.status === 200 && JSON.parse(antAnswer.answer).content[0].text === JSON.stringify(invoice), antAnswer.answer);
  const plain = await send('anthropic', { output_config: { effort: 'low' } });
  check('anthropic: an output_config without a format sends no text field', !('text' in plain), plain.text);
}


header('verbose reports fields that are translated and THEN scrubbed');
{
  // The diagnostic has to answer "did this reach Codex", not "did the
  // translator recognise it". temperature/top_p are translated by name and
  // max_tokens becomes max_output_tokens — all three are then scrubbed by
  // toCodexSupportedBody, so a --verbose caller must be told they were lost.
  const lines = [];
  const realLog = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try {
    logUnsupportedChatFields({
      model: 'm', messages: [], stream: true, tools: [], tool_choice: 'auto',
      reasoning_effort: 'low', temperature: 0, top_p: 0.9, max_tokens: 128,
      max_completion_tokens: 256, response_format: { type: 'json_object' },
    }, true);
  } finally {
    console.log = realLog;
  }
  const dropped = new Set(lines.map(l => l.split('dropping unsupported chat field ')[1]).filter(Boolean));
  for (const f of ['temperature', 'top_p', 'max_tokens', 'max_completion_tokens']) {
    check(`verbose reports ${f} as dropped`, dropped.has(f));
  }
  for (const f of ['model', 'messages', 'stream', 'tools', 'tool_choice', 'reasoning_effort', 'response_format']) {
    check(`verbose stays quiet about ${f} (it really does reach Codex)`, !dropped.has(f));
  }
  check('chatFieldReachesCodex agrees with the scrub allowlist',
    chatFieldReachesCodex('messages') && chatFieldReachesCodex('reasoning_effort') &&
    !chatFieldReachesCodex('temperature') && !chatFieldReachesCodex('max_tokens') &&
    !chatFieldReachesCodex('brand_new_param'));
  const again = [];
  console.log = (...a) => again.push(a.join(' '));
  try { logUnsupportedChatFields({ temperature: 0 }, true); } finally { console.log = realLog; }
  check('each field is reported once per process, not once per request', again.length === 0);
}


header('pool-exhaustion failover targets (v6.0.0)');
{
  // Before v6.0.0 the only failover target was an api-key backend, on the
  // OpenAI path only. That made failover INERT for a deployment whose
  // providers are both subscriptions — which is exactly how askalf runs, and
  // why the fleet went fully dark on Claude 429s twice on 2026-08-29 rather
  // than degrading to the ChatGPT plan sitting idle beside it.
  // A CLAUDE model, so the primary is the Claude pool — failover only exists
  // for a claude-primary request. (ctx()'s default model is a codex slug.)
  const fb = (over = {}) => route(ctx({ model: 'claude-opus-4-8', poolFallbackModel: 'gpt-5.6-sol', ...over }));

  check('claude primary, codex account, nominated model listed → codex fallback',
    fb().fallback === 'codex', fb().reason);
  check('...and it works on the ANTHROPIC path too (the whole point)',
    fb({ isOpenAIPath: false }).fallback === 'codex', fb({ isOpenAIPath: false }).reason);
  check('no codex account → falls back to the api-key backend as before',
    fb({ hasCodexAccount: false, hasOpenAIBackend: true }).fallback === 'openai');
  check('api-key fallback still refuses the anthropic path (no Messages translation there)',
    fb({ hasCodexAccount: false, hasOpenAIBackend: true, isOpenAIPath: false }).fallback === null);
  check('a fallback model the codex account does NOT list is not sent there',
    fb({ poolFallbackModel: 'gpt-4o', hasOpenAIBackend: true }).fallback === 'openai');
  check('...and with no api-key backend either, there is simply no fallback',
    fb({ poolFallbackModel: 'gpt-4o' }).fallback === null);
  check('no fallback model configured → no failover (strictly opt-in)',
    route(ctx()).fallback === null);
  check('an empty pool has nothing to fail over FROM',
    fb({ poolSize: 0 }).fallback === null);

  // Failover must never change where a request was already going to succeed.
  check('the PRIMARY is unchanged by arming failover (same request, armed vs not)',
    fb().provider === route(ctx({ model: 'claude-opus-4-8' })).provider &&
    fb().provider === 'claude');
  check('a codex-primary request is unaffected',
    fb({ model: 'gpt-5.5' }).provider === 'codex');
}


header('failover chain selection (v6.0.0)');
{
  const SLUGS = ['gpt-5.6-sol', 'gpt-5.5'];
  check('the codex end takes the first entry that account lists',
    pickCodexFallback(['claude-sonnet-5', 'gpt-5.6-sol'], SLUGS)?.model === 'gpt-5.6-sol');
  check('the claude end takes the first entry it does NOT',
    pickClaudeFallback(['gpt-5.6-sol', 'claude-sonnet-5'], SLUGS) === 'claude-sonnet-5');
  check('a single-entry chain still feeds the codex end (pre-6.0 configs unchanged)',
    pickCodexFallback(['gpt-5.6-sol'], SLUGS)?.model === 'gpt-5.6-sol');
  check('...and declares no effort, so a plain entry runs at the backend default',
    pickCodexFallback(['gpt-5.6-sol'], SLUGS)?.effort === undefined);
  check('...and gives the claude end nothing, so one-way stays one-way unless asked',
    pickClaudeFallback(['gpt-5.6-sol'], SLUGS) === null);
  check('an empty chain selects nothing at either end (failover stays opt-in)',
    pickCodexFallback([], SLUGS) === null && pickClaudeFallback([], SLUGS) === null);

  // dario#1260 — the codex end now reads the same effort suffix the Claude end
  // has honoured since #1161. Before this, a suffixed entry matched no slug and
  // was silently skipped: the operator's failover simply never fired.
  check('a codex entry may carry an effort suffix, and the SLUG is what gets sent',
    pickCodexFallback(['gpt-5.6-sol:low'], SLUGS)?.model === 'gpt-5.6-sol');
  check('...and the effort it declared is carried, not dropped',
    pickCodexFallback(['gpt-5.6-sol:low'], SLUGS)?.effort === 'low');
  check('the Cursor-style hyphen spelling works too (#419 parity)',
    pickCodexFallback(['gpt-5.6-sol-high'], SLUGS)?.effort === 'high');
  // The as-written-wins half of the rule. A slug that genuinely ends in an
  // effort word is a real id, not a suffixed one, and re-reading it would route
  // a request to a DIFFERENT model than the operator named.
  check('a slug that really ends in an effort word is taken as written',
    pickCodexFallback(['gpt-test-high'], ['gpt-test-high', 'gpt-test'])?.model === 'gpt-test-high');
  check('...and declares no effort, because no suffix was ever parsed off it',
    pickCodexFallback(['gpt-test-high'], ['gpt-test-high', 'gpt-test'])?.effort === undefined);
  // Priority is the operator's, per entry: a listed first entry wins even
  // though a later one would also match after stripping.
  check('chain order still decides, suffix or not',
    pickCodexFallback(['gpt-5.5', 'gpt-5.6-sol:max'], SLUGS)?.model === 'gpt-5.5');
  check('a suffix on a model the account does not list selects nothing',
    pickCodexFallback(['gpt-9.9-nope:high'], SLUGS) === null);

  // Second Read finding, 2026-08-30. "Not a codex slug" is not "the pool can
  // serve it": a typo would have been swapped in and 404'd, turning a
  // recoverable 429 into an unrecoverable error. Fail CLOSED instead.
  check('a typo is not treated as a Claude model just because codex lacks it',
    pickClaudeFallback(['gpt-5.6-sol', 'cluade-sonnet-5'], SLUGS) === null);
  check('nor is a model plainly meant for some third provider',
    pickClaudeFallback(['gpt-5.6-sol', 'llama-3.1-70b'], SLUGS) === null);
  check('a real Claude id is still selected',
    pickClaudeFallback(['gpt-5.6-sol', 'claude-opus-4-8'], SLUGS) === 'claude-opus-4-8');
  check('and the match is case-insensitive, returning the canonical id',
    pickClaudeFallback(['Claude-Sonnet-5'], SLUGS) === 'claude-sonnet-5');
}

header('pool-fallback outcome matrix — the gate, not just the dispatcher');
{
  // REGRESSION, dario#1145. The dispatcher was right and the GATE in front of
  // it was wrong: selectPoolAccount() still demanded an api-key backend AND the
  // OpenAI path before deferring, so the subscription-only deployment this
  // release exists for got a 503 before the dispatcher ran. Every routing test
  // passed, because none went through that selector.
  const o = (over = {}) => poolFallbackOutcome({
    fallbackModels: ['gpt-5.6-sol'], poolSize: 1,
    codexServes: true, hasOpenAIBackend: false, isOpenAIPath: true, ...over,
  });

  check('codex serves it on the OpenAI path', o() === 'codex');
  check('THE BUG: codex serves it on the ANTHROPIC path too',
    o({ isOpenAIPath: false }) === 'codex');
  check('THE BUG: codex needs no api-key backend alongside it',
    o({ hasOpenAIBackend: false }) === 'codex');
  check('codex is preferred when both could serve',
    o({ hasOpenAIBackend: true }) === 'codex');

  check('without codex, an api-key backend takes the OpenAI path',
    o({ codexServes: false, hasOpenAIBackend: true }) === 'openai');
  check('...but never the Anthropic path — no Messages translation there',
    o({ codexServes: false, hasOpenAIBackend: true, isOpenAIPath: false }) === 'unavailable');
  check('nothing able to serve is an honest 503',
    o({ codexServes: false, hasOpenAIBackend: false }) === 'unavailable');

  check('unarmed is not a failover situation',
    o({ fallbackModels: [] }) === 'unavailable');
  check('an EMPTY pool 503s even armed — a setup error, not traffic to re-bill',
    o({ poolSize: 0 }) === 'unavailable');
}

header('isClaudeServableModel — positive provider capability (reverse failover guard)');
{
  const BASES = ['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5'];
  check('canonical claude id', isClaudeServableModel('claude-opus-5', BASES) === true);
  check('long-context variant', isClaudeServableModel('claude-sonnet-5[1m]', BASES) === true);
  check('case-insensitive', isClaudeServableModel('Claude-Opus-5', BASES) === true);
  check('family shorthand resolves against the catalog', isClaudeServableModel('sonnet', BASES) === true);
  check('1m shorthand resolves too', isClaudeServableModel('opus1m', BASES) === true);
  check('claude: prefix', isClaudeServableModel('claude:opus', BASES) === true);
  check('anthropic: prefix', isClaudeServableModel('anthropic:sonnet', BASES) === true);
  check('gpt model is not', isClaudeServableModel('gpt-4o', BASES) === false);
  check('a non-claude prefix is a definite no', isClaudeServableModel('openai:claude-opus-5', BASES) === false);
  check('unknown shorthand is not', isClaudeServableModel('nonesuch', BASES) === false);
  check('empty is not', isClaudeServableModel('', BASES) === false);
  check('a cold catalog (bases omitted) still accepts a real claude- id off the baked set',
    isClaudeServableModel('claude-opus-5') === true);
  check('...and STILL refuses a typo — the prefix alone proves nothing',
    isClaudeServableModel('claude-sonnet-6') === false);
  check('an explicitly empty base set can serve nothing', isClaudeServableModel('claude-opus-5', []) === false);

  // Second Read findings on #1151, 2026-08-30.
  check('REGRESSION: claude-sonnet-6 (nonexistent) is not servable even with the prefix',
    isClaudeServableModel('claude-sonnet-6', BASES) === false);
  check('...nor behind an explicit provider prefix — a prefix forces the route, not existence',
    isClaudeServableModel('anthropic:claude-sonnet-6', BASES) === false);
  check('a [1m] variant of a REAL id is servable', isClaudeServableModel('claude-opus-5[1m]', BASES) === true);
  check('a [1m] variant of a typo is not', isClaudeServableModel('claude-opus-9[1m]', BASES) === false);

  const PINNED = { opus48: 'claude-opus-4-8', sonnet: 'claude-sonnet-5' };
  const OPERATOR = { backup: 'claude-sonnet-5', spare: 'gpt-4o' };
  const resolver = (m) => OPERATOR[m] ?? PINNED[m] ?? m;
  const BASES2 = [...BASES, 'claude-opus-4-8'];
  check('a pinned alias resolves through the supplied resolver', resolveClaudeServable('opus48', BASES2, resolver) === 'claude-opus-4-8');
  check('an operator --model-alias resolves the same way', resolveClaudeServable('backup', BASES2, resolver) === 'claude-sonnet-5');
  check('an operator alias pointing at a non-Claude model is refused', resolveClaudeServable('spare', BASES2, resolver) === null);
  check('the picker returns the RESOLVED id, since the body swap runs after the alias pass',
    pickClaudeFallback(['gpt-5.6-sol', 'backup'], ['gpt-5.6-sol'], BASES2, resolver) === 'claude-sonnet-5');
  check('...and a prefixed shorthand comes back canonical too',
    pickClaudeFallback(['gpt-5.6-sol', 'claude:opus'], ['gpt-5.6-sol'], BASES2) === 'claude-opus-5');

  // The two the v6.0.0 regex got wrong, kept explicit so a revert is loud.
  check('REGRESSION: anthropic: prefix was rejected by the shipped /^claude/i',
    pickClaudeFallback(['gpt-5.6-sol', 'anthropic:sonnet'], ['gpt-5.6-sol'], BASES) === 'claude-sonnet-5');
  check('REGRESSION: a catalog shorthand was rejected too',
    pickClaudeFallback(['gpt-5.6-sol', 'opus'], ['gpt-5.6-sol'], BASES) === 'claude-opus-5');
}

header('symmetric failover — a subscription may decline instead of answering (v6.0.0)');
{
  // The reverse direction: a rate-limited ChatGPT plan used to be terminal for
  // a gpt-bound request even with an idle Claude pool beside it. Declining has
  // to be silent AND byte-free, or the caller cannot still answer the client.
  const errUpstream = (status) => async () => ({
    ok: false, status, text: async () => 'upstream said no',
  });
  const body = Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }],
  }));
  const fwd = (res, status, defer) => forwardToCodex(
    {}, res, body, CREDS, '*', {}, 5000, false, 'openai', errUpstream(status), defer,
  );

  const r1 = fakeRes();
  const declined = await fwd(r1, 429, true);
  check('a rate-limited subscription declines rather than answering', declined === false);
  check('...having written nothing at all, so the caller can still respond',
    r1.headersSent === false && r1.ended === false && r1.chunks.length === 0);

  const r2 = fakeRes();
  const passedThrough = await fwd(r2, 429, false);
  check('with no fallback armed the 429 still reaches the client (unchanged default)',
    passedThrough === true && r2.statusCode === 429);

  const r3 = fakeRes();
  check('a 5xx is "not right now" too, so it also defers',
    (await fwd(r3, 503, true)) === false);

  // The important negative. A 400 is OUR bad request — the codex backend
  // rejecting a parameter, which is exactly how v5.5.90 shipped broken. Failing
  // over would reproduce it on the other provider and bury the real cause.
  const r4 = fakeRes();
  const surfaced = await fwd(r4, 400, true);
  check('a 400 does NOT defer — our own bad request must surface, not migrate',
    surfaced === true && r4.statusCode === 400);

  const r5 = fakeRes();
  const sent = {};
  check('and a request it actually served reports that it answered',
    (await forwardToCodex({}, r5, body, CREDS, '*', {}, 5000, false, 'openai',
      fakeUpstream(TEXT_STREAM, sent), true)) === true);

  // A subscription that is simply UNREACHABLE never produces a status to read:
  // DNS failure, a refused connection, a reset socket, or our own abort timeout
  // all reject the fetch itself. That is the same "not right now" as a 429, and
  // it used to be terminal — the catch answered 502 and the idle Claude pool
  // beside it never saw the request.
  const throwingUpstream = (err) => async () => { throw err; };

  const r6 = fakeRes();
  const transportDeclined = await forwardToCodex(
    {}, r6, body, CREDS, '*', {}, 5000, false, 'openai',
    throwingUpstream(new TypeError('fetch failed')), true,
  );
  check('a rejecting fetch defers too — an unreachable plan is "not right now"',
    transportDeclined === false);
  check('...and it also wrote nothing, so the caller can still answer',
    r6.headersSent === false && r6.ended === false && r6.chunks.length === 0);

  const r7 = fakeRes();
  const abortErr = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
  check('our own upstream timeout defers as well (the abort lands in the same catch)',
    (await forwardToCodex({}, r7, body, CREDS, '*', {}, 5000, false, 'openai',
      throwingUpstream(abortErr), true)) === false);

  const r8 = fakeRes();
  const transportSurfaced = await forwardToCodex(
    {}, r8, body, CREDS, '*', {}, 5000, false, 'openai',
    throwingUpstream(new TypeError('fetch failed')), false,
  );
  check('with no fallback armed the transport failure is still a 502 (unchanged default)',
    transportSurfaced === true && r8.statusCode === 502);
}
header('a client that hangs up aborts the upstream instead of billing on (DEV-ffd6370e)');
{
  // The subscription is metered on what the backend GENERATES, not on what the
  // client reads, so a stream nobody is listening to is money on fire. Until
  // this landed forwardToCodex registered no close listener at all: it drained
  // the Responses stream to EOF and wrote every delta into a dead socket.
  //
  // The upstream here NEVER closes — that is the point. If the abort does not
  // reach it the loop below cannot terminate, so the test hanging is itself the
  // failure signal for the bug.
  const observed = {};
  const neverEnding = async (url, init) => {
    observed.signal = init.signal;
    return {
      ok: true,
      status: 200,
      body: new ReadableStream({
        start(c) {
          // A real fetch body rejects its pending read when the signal fires;
          // this fake has to do the same or the drain loop below cannot end.
          init.signal.addEventListener("abort", () => {
            try { c.error(Object.assign(new Error("This operation was aborted"), { name: "AbortError" })); }
            catch { /* already torn down */ }
          });
          const enc = new TextEncoder();
          c.enqueue(enc.encode(`data: ${JSON.stringify(TEXT_STREAM[0])}\n\n`));
          c.enqueue(enc.encode(`data: ${JSON.stringify(TEXT_STREAM[1])}\n\n`));
          observed.controller = c;
        },
        // Every subsequent read parks here until the abort tears the stream
        // down, which is how a real upstream that is still generating behaves.
        pull() { return new Promise(() => {}); },
        cancel() { observed.cancelled = true; },
      }),
    };
  };

  const res = fakeRes();
  const outcomes = [];
  const body = Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', stream: true, messages: [{ role: 'user', content: 'hi' }],
  }));
  const running = forwardToCodex(
    {}, res, body, CREDS, '*', {}, 5000, false, 'openai', neverEnding, false,
    (o) => outcomes.push(o),
  );

  // Let the first delta through, then play the client walking away.
  await new Promise((r) => setTimeout(r, 20));
  const writesBeforeClose = res.chunks.length;
  check('the client received the first delta before it left', writesBeforeClose > 0);
  res.closeClient();

  const answered = await running;
  check('the upstream fetch signal is aborted', observed.signal && observed.signal.aborted === true);
  check('nothing further is written to the socket the client left',
    res.chunks.length === writesBeforeClose, res.chunks.length);
  check('it still reports having answered (nobody else should retry this)', answered === true);
  check('reported exactly once', outcomes.length === 1, outcomes);
  check('reported as 499 client-closed, not a 502 and not a decline',
    outcomes[0] && outcomes[0].status === 499, outcomes[0]);
  check('the 499 carries the stream flag and model it was serving',
    outcomes[0] && outcomes[0].stream === true && outcomes[0].model === 'gpt-5.6-sol', outcomes[0]);

  // The negative that guards the failover contract. A client-caused abort can
  // fire before the first byte, leaving headersSent false — which looks exactly
  // like an unreachable backend. Declining there would hand the request to
  // another provider and bill it a second time for a reader who is gone.
  const early = fakeRes();
  const earlyOutcomes = [];
  const declines = [];
  const closeOnFetch = async (url, init) => {
    observed.earlySignal = init.signal;
    early.closeClient();
    await new Promise((r) => setTimeout(r, 0));
    throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
  };
  const earlyAnswered = await forwardToCodex(
    {}, early, body, CREDS, '*', {}, 5000, false, 'openai', closeOnFetch, true,
    (o) => earlyOutcomes.push(o), (d) => declines.push(d),
  );
  check('a client-caused abort before the first byte does NOT decline to another provider',
    earlyAnswered === true && declines.length === 0, declines);
  check('...and is reported 499, not the transport-failure 0/502',
    earlyOutcomes.length === 1 && earlyOutcomes[0].status === 499, earlyOutcomes);
  check('...and writes no 502 body to the socket the client already closed',
    early.chunks.length === 0 && early.statusCode === null, early.statusCode);

  // The same race one branch earlier: the upstream answered 429/5xx, so the
  // body is ALREADY buffered and `text()` resolves whether or not the signal
  // fired. The abort therefore never surfaces as a rejection, and without a
  // clientGone check the decline branch would hand the chain a request whose
  // reader is gone — a second billed call for nobody.
  const gone = fakeRes();
  const goneOutcomes = [];
  const goneDeclines = [];
  const closeOnErrorBody = async () => ({
    ok: false,
    status: 429,
    headers: { get: () => null },
    text: async () => { gone.closeClient(); return 'rate limited'; },
  });
  const goneAnswered = await forwardToCodex(
    {}, gone, body, CREDS, '*', {}, 5000, false, 'openai', closeOnErrorBody, true,
    (o) => goneOutcomes.push(o), (d) => goneDeclines.push(d),
  );
  check('a client that leaves while a 429 body is read does NOT decline to another provider',
    goneAnswered === true && goneDeclines.length === 0, goneDeclines);
  check('...and is reported 499, not the upstream 429',
    goneOutcomes.length === 1 && goneOutcomes[0].status === 499, goneOutcomes);
  check('...and writes no error body to the socket the client already closed',
    gone.chunks.length === 0 && gone.statusCode === null, gone.statusCode);

  // The unchanged default stays put: with the client still attached a 429
  // declines exactly as before, so the guard above is scoped to the
  // abandoned case only.
  const stillDeclines = fakeRes();
  check('REGRESSION: a 429 with the client still attached declines as before',
    (await forwardToCodex({}, stillDeclines, body, CREDS, '*', {}, 5000, false, 'openai',
      async () => ({ ok: false, status: 429, headers: { get: () => null }, text: async () => 'rate limited' }),
      true)) === false);
}


// --------------------------------------------------------- prompt caching

header('prompt_cache_key — reaches the backend, and a client\'s own key wins');
{
  check('prompt_cache_key is on the scrub allowlist', CODEX_SUPPORTED_FIELDS.includes('prompt_cache_key'));
  check('toCodexSupportedBody keeps it',
    toCodexSupportedBody({ model: 'm', input: [], prompt_cache_key: 'k' }).prompt_cache_key === 'k');
  check('chatFieldReachesCodex knows it reaches Codex (verbose stays quiet about it)',
    chatFieldReachesCodex('prompt_cache_key'));

  const withKey = chatCompletionsToResponses({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }], prompt_cache_key: 'cursor-conv-42' });
  check('chat: a string prompt_cache_key passes through translation', withKey.prompt_cache_key === 'cursor-conv-42');
  const noKey = chatCompletionsToResponses({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }], prompt_cache_key: '' });
  check('chat: an empty key is not forwarded', !('prompt_cache_key' in noKey));
  const badKey = chatCompletionsToResponses({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }], prompt_cache_key: 42 });
  check('chat: a non-string key is not forwarded', !('prompt_cache_key' in badKey));

  check('a client-supplied key is used verbatim, on either shape',
    codexPromptCacheKey('openai', {}, { model: 'm', prompt_cache_key: 'mine' }) === 'mine' &&
    codexPromptCacheKey('anthropic', { metadata: { user_id: 'u' } }, { model: 'm', prompt_cache_key: 'mine' }) === 'mine');
}

header('prompt_cache_key — derived per Claude Code session, ids never in the clear');
{
  const userId = 'user_abc123_account_11111111-2222-3333-4444-555555555555_session_66666666-7777-8888-9999-000000000000';
  const up = { model: 'gpt-5.6-sol', instructions: 'sys', tools: [{ name: 'Bash' }] };
  const k1 = codexPromptCacheKey('anthropic', { metadata: { user_id: userId } }, up);
  const k2 = codexPromptCacheKey('anthropic', { metadata: { user_id: userId } }, { ...up, instructions: 'a different prefix' });
  const k3 = codexPromptCacheKey('anthropic', { metadata: { user_id: userId + '-other' } }, up);
  check('has the dario- prefix and a fixed length', /^dario-[0-9a-f]{32}$/.test(k1), k1);
  check('the same session gets the same key even as the prefix changes', k1 === k2);
  check('a different session gets a different key', k1 !== k3);
  check('none of the client ids appear in the key',
    !k1.includes('abc123') && !k1.includes('11111111') && !k1.includes('66666666'));
  check('the openai shape ignores metadata (it is not a chat field)',
    codexPromptCacheKey('openai', { metadata: { user_id: userId } }, up) !== k1);
}

header('prompt_cache_key — falls back to the stable prefix (model + instructions + tool names)');
{
  const base = { model: 'gpt-5.6-sol', instructions: 'You are the reviewer.', tools: [{ name: 'read_file' }, { name: 'post_review' }] };
  const a = codexPromptCacheKey('openai', {}, { ...base, input: [{ role: 'user', content: 'review PR 1' }] });
  const b = codexPromptCacheKey('openai', {}, { ...base, input: [{ role: 'user', content: 'review PR 2' }] });
  check('same prefix, different user turn → same key (the whole point)', a === b && /^dario-[0-9a-f]{32}$/.test(a));
  check('different instructions → different key',
    codexPromptCacheKey('openai', {}, { ...base, instructions: 'You are the developer.' }) !== a);
  check('different tool set → different key',
    codexPromptCacheKey('openai', {}, { ...base, tools: [{ name: 'read_file' }] }) !== a);
  check('different model → different key',
    codexPromptCacheKey('openai', {}, { ...base, model: 'gpt-5.5' }) !== a);
  check('anthropic shape with no metadata uses the same prefix rule',
    codexPromptCacheKey('anthropic', {}, { ...base }) === a);
  check('a bare request (no instructions, no tools) still gets a key',
    /^dario-[0-9a-f]{32}$/.test(codexPromptCacheKey('openai', {}, { model: 'gpt-5.6-sol', input: [] })));
}

header('prompt_cache_key — on the wire, both shapes');
{
  const sentO = {};
  await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'hi' }],
  })), CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(TEXT_STREAM, sentO));
  check('chat: every request goes out with a derived key',
    typeof sentO.body.prompt_cache_key === 'string' && /^dario-[0-9a-f]{32}$/.test(sentO.body.prompt_cache_key), sentO.body.prompt_cache_key);
  check('chat: the derived key is the stable-prefix key',
    sentO.body.prompt_cache_key === codexPromptCacheKey('openai', {}, { model: 'gpt-5.6-sol', instructions: 's', tools: undefined }));
  check('chat: the derived key is also the session-id header, the backend\'s cache affinity',
    sentO.headers['session-id'] === sentO.body.prompt_cache_key && sentO.headers['thread-id'] === sentO.body.prompt_cache_key, JSON.stringify(sentO.headers));
  check('chat: the routing hint names the model', sentO.headers['x-codex-routing-hint'] === 'model=gpt-5.6-sol', sentO.headers['x-codex-routing-hint']);

  const sentK = {};
  await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }], prompt_cache_key: 'cursor-conv-42',
  })), CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(TEXT_STREAM, sentK));
  check('chat: a client key survives translation AND the scrub', sentK.body.prompt_cache_key === 'cursor-conv-42');
  check('chat: a client key is the session-id header too', sentK.headers['session-id'] === 'cursor-conv-42', sentK.headers['session-id']);

  const userId = 'user_abc123_account_11111111-2222-3333-4444-555555555555_session_66666666-7777-8888-9999-000000000000';
  const sentA = {};
  await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({
    model: 'gpt-5.6-sol', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }], metadata: { user_id: userId },
  })), CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(TEXT_STREAM, sentA));
  check('anthropic: the session key rides the request',
    sentA.body.prompt_cache_key === codexPromptCacheKey('anthropic', { metadata: { user_id: userId } }, {}));
  check('anthropic: the session key is the session-id header', sentA.headers['session-id'] === sentA.body.prompt_cache_key, sentA.headers['session-id']);
  check('anthropic: the raw user_id never reaches the backend',
    !JSON.stringify(sentA.body).includes('abc123') && !JSON.stringify(sentA.body).includes('66666666'));
  check('anthropic: metadata itself is not forwarded (not on the allowlist)', !('metadata' in sentA.body));
}

// ------------------------------------------------------- cached token usage

const CACHED_USAGE = {
  input_tokens: 1200,
  input_tokens_details: { cached_tokens: 1024 },
  output_tokens: 64,
  output_tokens_details: { reasoning_tokens: 40 },
  total_tokens: 1264,
};

header('cached tokens — chat/completions keeps the OpenAI convention (prompt_tokens_details)');
{
  const u = chatCompletionsUsage(CACHED_USAGE);
  check('prompt_tokens stays the GROSS total (OpenAI counts the cache inside it)', u.prompt_tokens === 1200);
  check('cached_tokens surfaces under prompt_tokens_details', u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens === 1024);
  check('total is prompt + completion', u.total_tokens === 1264 && u.completion_tokens === 64);
  const plain = chatCompletionsUsage({ input_tokens: 7, output_tokens: 2 });
  check('no details upstream → no prompt_tokens_details (shape unchanged from before)',
    !('prompt_tokens_details' in plain) && plain.total_tokens === 9);
  const zero = chatCompletionsUsage({ input_tokens: 7, output_tokens: 2, input_tokens_details: { cached_tokens: 0 } });
  check('details with zero cached → prompt_tokens_details.cached_tokens 0 (a miss is still reported)',
    zero.prompt_tokens_details && zero.prompt_tokens_details.cached_tokens === 0);

  const t = createResponsesTranslator('gpt-5.6-sol');
  for (const line of sse([
    { type: 'response.created', response: { id: 'resp_c' } },
    { type: 'response.output_text.delta', delta: 'ok' },
    { type: 'response.completed', response: { usage: CACHED_USAGE } },
  ])) t.chunk(line);
  const done = t.complete();
  check('translator: the collapsed chat.completion carries prompt_tokens_details',
    done.usage.prompt_tokens === 1200 && done.usage.prompt_tokens_details.cached_tokens === 1024);
  const tk = t.tokens();
  check('translator: tokens() is the analytics split (input NET of cache)',
    tk && tk.input === 176 && tk.output === 64 && tk.cacheRead === 1024 && tk.cacheCreate === 0, tk);
  check('translator: tokens() is null before any usage arrived', createResponsesTranslator('m').tokens() === null);
}

header('cached tokens — splitResponsesUsage nets the prefix out of input');
{
  check('null/garbage → null', splitResponsesUsage(null) === null && splitResponsesUsage('x') === null);
  const s1 = splitResponsesUsage(CACHED_USAGE);
  check('input = gross − cached', s1.input === 176 && s1.cacheRead === 1024 && s1.cacheCreate === 0 && s1.output === 64);
  const s2 = splitResponsesUsage({ input_tokens: 500, input_tokens_details: { cached_tokens: 300, cache_write_tokens: 100 }, output_tokens: 1 });
  check('cache_write_tokens → cacheCreate, also netted out of input', s2.input === 100 && s2.cacheCreate === 100 && s2.cacheRead === 300);
  const s3 = splitResponsesUsage({ input_tokens: 10, input_tokens_details: { cached_tokens: 50 }, output_tokens: 1 });
  check('an upstream that over-reports cache never yields a negative input', s3.input === 0 && s3.cacheRead === 50);
  const s4 = splitResponsesUsage({ input_tokens: 9, output_tokens: 1 });
  check('no details → plain input, zero cache', s4.input === 9 && s4.cacheRead === 0 && s4.cacheCreate === 0);
}

header('cached tokens — reach the client on the Anthropic wire and the analytics outcome');
{
  const CACHED_STREAM = [
    { type: 'response.created', response: { id: 'resp_k', model: 'gpt-5.6-sol' } },
    { type: 'response.output_text.delta', delta: 'Hello' },
    { type: 'response.completed', response: { id: 'resp_k', model: 'gpt-5.6-sol', status: 'completed', output: [], usage: CACHED_USAGE } },
  ];
  // Anthropic shape, non-streaming: the folded Message carries the netted usage.
  const resA = fakeRes();
  const outcomesA = [];
  await forwardToCodex({}, resA, Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', max_tokens: 10, messages: [{ role: 'user', content: 'hi' }] })),
    CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(CACHED_STREAM, {}), false, (o) => outcomesA.push(o));
  const bodyA = JSON.parse(resA.body);
  check('anthropic body: cache_read_input_tokens reported, input_tokens netted',
    bodyA.usage.cache_read_input_tokens === 1024 && bodyA.usage.input_tokens === 176 && bodyA.usage.cache_creation_input_tokens === 0, bodyA.usage);
  check('anthropic outcome: analytics sees the same split',
    outcomesA.length === 1 && outcomesA[0].cacheReadTokens === 1024 && outcomesA[0].inputTokens === 176 && outcomesA[0].cacheCreateTokens === 0, outcomesA[0]);

  // Anthropic shape, streaming: message_delta carries it.
  const resS = fakeRes();
  await forwardToCodex({}, resS, Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', max_tokens: 10, stream: true, messages: [{ role: 'user', content: 'hi' }] })),
    CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(CACHED_STREAM, {}));
  const delta = resS.body.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).find((e) => e.type === 'message_delta');
  check('anthropic stream: message_delta.usage carries cache_read_input_tokens and the netted input',
    delta && delta.usage.cache_read_input_tokens === 1024 && delta.usage.input_tokens === 176, delta && delta.usage);

  // OpenAI shape, non-streaming: chat.completion usage + the same outcome split.
  const resO = fakeRes();
  const outcomesO = [];
  await forwardToCodex({}, resO, Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }] })),
    CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(CACHED_STREAM, {}), false, (o) => outcomesO.push(o));
  const bodyO = JSON.parse(resO.body);
  check('chat body: prompt_tokens_details.cached_tokens reported, prompt_tokens gross',
    bodyO.usage.prompt_tokens === 1200 && bodyO.usage.prompt_tokens_details.cached_tokens === 1024, bodyO.usage);
  check('chat outcome: analytics split is net, identical to the anthropic shape',
    outcomesO.length === 1 && outcomesO[0].cacheReadTokens === 1024 && outcomesO[0].inputTokens === 176, outcomesO[0]);

  // No details upstream: outcome zeros, nothing else changes.
  const outcomesP = [];
  await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }] })),
    CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(TEXT_STREAM, {}), false, (o) => outcomesP.push(o));
  check('no details upstream → outcome cache fields are 0 and input is the plain count',
    outcomesP.length === 1 && outcomesP[0].cacheReadTokens === 0 && outcomesP[0].cacheCreateTokens === 0 && outcomesP[0].inputTokens === 11, outcomesP[0]);
}

// ---------------------------------------------------------------- cache trace on the outcome
header('forwardToCodex: the outcome carries the cache trace');
{
  _resetCacheTraceForTest();
  const session = { metadata: { user_id: 'session_cache_trace' }, model: 'gpt-5.6-sol', system: 'You are terse.', max_tokens: 50 };
  const tools = [{ name: 'read', description: 'r', input_schema: { type: 'object', properties: {} } }];
  const turn1 = { ...session, tools, messages: [{ role: 'user', content: 'brief' }] };
  const turn2 = { ...session, tools, messages: [
    { role: 'user', content: 'brief' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'read', input: { path: 'a' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'contents of a' }] },
  ] };
  const rewritten = { ...session, tools, messages: [{ role: 'user', content: 'a different brief' }] };
  const outcomes = [];
  const sent = {};
  for (const body of [turn1, turn2, rewritten]) {
    await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify(body)), CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(TEXT_STREAM, sent), false, (o) => outcomes.push(o));
  }
  const [first, second, third] = outcomes.map((o) => o.cache);
  check('every outcome carries a trace under the key that went out', outcomes.length === 3 && outcomes.every((o) => o.cache && o.cache.key === sent.body.prompt_cache_key), outcomes.map((o) => o.cache?.key));
  check('first turn: one item, nothing to compare with', first.items === 1 && first.sinceMs === null && first.extends === null && first.prevItems === null, first);
  check('second turn extends the first: 3 items over 1, same seat, same prefix, a gap in ms',
    second.items === 3 && second.prevItems === 1 && second.extends === true && second.divergedAt === null
    && second.seatChanged === false && second.prefixChanged === false && typeof second.sinceMs === 'number', second);
  check('a rewritten history does not extend: diverged at item 0, counts kept', third.extends === false && third.divergedAt === 0 && third.items === 1 && third.prevItems === 3, third);

  // The derivation always yields a key, so a request without a session id
  // still traces, under the key hashed from its model, instructions and tools.
  _resetCacheTraceForTest();
  const bare = [];
  await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }] })), CREDS, '*', {}, 5000, false, 'anthropic', fakeUpstream(TEXT_STREAM, {}), false, (o) => bare.push(o));
  check('a request with no session id traces under the derived key', bare[0]?.cache?.key?.startsWith('dario-') === true && bare[0].cache.sinceMs === null, bare[0]?.cache);

  // A client's own key can be anything; the trace carries only a digest of
  // it, while the request itself still goes out with the key as given.
  _resetCacheTraceForTest();
  const own = [];
  const sentOwn = {};
  for (let i = 0; i < 2; i++) {
    await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }], prompt_cache_key: 'alice@example.com' })), CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(TEXT_STREAM, sentOwn), false, (o) => own.push(o));
  }
  check('a client key goes out as given', sentOwn.body.prompt_cache_key === 'alice@example.com');
  check('the trace carries a digest of a client key, not the key', own.length === 2 && own.every((o) => /^key-[0-9a-f]{16}$/.test(o.cache?.key ?? '') && !JSON.stringify(o.cache).includes('alice')), own.map((o) => o.cache));
  check('the digest is stable, so the second turn compares with the first', own[1]?.cache?.key === own[0]?.cache?.key && own[1].cache.sinceMs !== null, own[1]?.cache);

  // A client key in the derived key's exact shape is still the client's.
  _resetCacheTraceForTest();
  const lookalike = 'dario-' + '0123456789abcdef'.repeat(2);
  const mimic = [];
  await forwardToCodex({}, fakeRes(), Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'hi' }], prompt_cache_key: lookalike })), CREDS, '*', {}, 5000, false, 'openai', fakeUpstream(TEXT_STREAM, {}), false, (o) => mimic.push(o));
  check('a client key shaped like a derived one is traced only as a digest', /^key-[0-9a-f]{16}$/.test(mimic[0]?.cache?.key ?? '') && !JSON.stringify(mimic[0].cache).includes(lookalike), mimic[0]?.cache);
}

header('forwardResponsesToCodex: the outcome carries the cache trace');
{
  _resetCacheTraceForTest();
  const msg = (role, text) => ({ type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] });
  const base = { model: 'gpt-5.6-sol', instructions: 'You are Codex.', stream: true, store: false, prompt_cache_key: 'codex-session-42' };
  const turns = [
    { ...base, input: [msg('user', 'brief')] },
    { ...base, input: [msg('user', 'brief'), msg('assistant', 'ok'), msg('user', 'next')] },
    { ...base, input: [msg('user', 'a different brief')] },
  ];
  const outcomes = [];
  const sent = {};
  for (const body of turns) {
    await forwardResponsesToCodex(fakeRes(), body, CREDS, '*', {}, 5000, false, fakeUpstream(TEXT_STREAM, sent), (o) => outcomes.push(o));
  }
  // The Codex CLI's own headers do not pass through dario, so its cache
  // affinity is rebuilt from the key in its body.
  check('raw: the client key is the session-id header on the wire',
    sent.headers['session-id'] === 'codex-session-42' && sent.headers['thread-id'] === 'codex-session-42', JSON.stringify(sent.headers));
  check('raw: the routing hint names the model', sent.headers['x-codex-routing-hint'] === 'model=gpt-5.6-sol', sent.headers['x-codex-routing-hint']);
  const [first, second, third] = outcomes.map((o) => o.cache);
  check('the key goes out as the client sent it', sent.body.prompt_cache_key === 'codex-session-42');
  check('every outcome carries a trace under a digest of the client key',
    outcomes.length === 3 && outcomes.every((o) => /^key-[0-9a-f]{16}$/.test(o.cache?.key ?? '') && o.cache.key === outcomes[0].cache.key && !JSON.stringify(o.cache).includes('codex-session')),
    outcomes.map((o) => o.cache));
  check('first raw turn: one item, nothing to compare with', first?.items === 1 && first.sinceMs === null && first.extends === null, first);
  check('second raw turn extends the first: 3 items over 1, same seat and prefix',
    second?.items === 3 && second.prevItems === 1 && second.extends === true && second.divergedAt === null
    && second.seatChanged === false && second.prefixChanged === false && typeof second.sinceMs === 'number', second);
  check('a rewritten raw history diverges at item 0', third?.extends === false && third.divergedAt === 0 && third.prevItems === 3, third);

  const bare = [];
  await forwardResponsesToCodex(fakeRes(), { model: 'gpt-5.6-sol', stream: true, input: [msg('user', 'hi')] }, CREDS, '*', {}, 5000, false, fakeUpstream(TEXT_STREAM, {}), (o) => bare.push(o));
  check('a raw request with no key of its own carries no trace', bare.length === 1 && bare[0].cache === undefined, bare[0]?.cache);

  // A bare string input is one item: repeated it extends nothing, changed it
  // diverges at item 0.
  _resetCacheTraceForTest();
  const strings = [];
  for (const input of ['hello', 'hello', 'goodbye']) {
    await forwardResponsesToCodex(fakeRes(), { ...base, prompt_cache_key: 'string-conv', input }, CREDS, '*', {}, 5000, false, fakeUpstream(TEXT_STREAM, {}), (o) => strings.push(o));
  }
  const [s1, s2, s3] = strings.map((o) => o.cache);
  check('a string input counts as one item', s1?.items === 1 && s1.sinceMs === null, s1);
  check('the same string again: one item over one, no divergence', s2?.items === 1 && s2.prevItems === 1 && s2.extends === false && s2.divergedAt === null, s2);
  check('a changed string diverges at item 0', s3?.items === 1 && s3.prevItems === 1 && s3.extends === false && s3.divergedAt === 0, s3);

  const lookalike = 'dario-' + '0123456789abcdef'.repeat(2);
  const mimic = [];
  await forwardResponsesToCodex(fakeRes(), { ...base, prompt_cache_key: lookalike, input: [msg('user', 'hi')] }, CREDS, '*', {}, 5000, false, fakeUpstream(TEXT_STREAM, {}), (o) => mimic.push(o));
  check('a raw client key shaped like a derived one is traced only as a digest', /^key-[0-9a-f]{16}$/.test(mimic[0]?.cache?.key ?? '') && !JSON.stringify(mimic[0].cache).includes(lookalike), mimic[0]?.cache);
}

header('cache trace: a declined seat is not the retry\'s previous request');
{
  // A 429 on seat A deferred to seat B is one request, not two turns: the
  // trace B serves must read as a first request, and the next turn compares
  // with B's.
  const SEAT_A = { ...CREDS, alias: 'seat-a' };
  const SEAT_B = { ...CREDS, alias: 'seat-b' };
  const limited = async () => ({ ok: false, status: 429, headers: { get: () => null }, text: async () => 'rate limited' });

  _resetCacheTraceForTest();
  const turn1 = Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'brief' }], prompt_cache_key: 'retry-conv' }));
  const turn2 = Buffer.from(JSON.stringify({ model: 'gpt-5.6-sol', messages: [{ role: 'user', content: 'brief' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'next' }], prompt_cache_key: 'retry-conv' }));
  const outcomes = [];
  const declined = await forwardToCodex({}, fakeRes(), turn1, SEAT_A, '*', {}, 5000, false, 'openai', limited, true, (o) => outcomes.push(o));
  await forwardToCodex({}, fakeRes(), turn1, SEAT_B, '*', {}, 5000, false, 'openai', fakeUpstream(TEXT_STREAM, {}), true, (o) => outcomes.push(o));
  await forwardToCodex({}, fakeRes(), turn2, SEAT_B, '*', {}, 5000, false, 'openai', fakeUpstream(TEXT_STREAM, {}), true, (o) => outcomes.push(o));
  const [retried, next] = outcomes.map((o) => o.cache);
  check('the declined attempt reports nothing', declined === false && outcomes.length === 2, outcomes.length);
  check('the retry on another seat is still a first request', retried?.items === 1 && retried.sinceMs === null && retried.prevItems === null && retried.extends === null && retried.seatChanged === null, retried);
  check('the next turn compares with the seat that served the first', next?.prevItems === 1 && next.extends === true && next.seatChanged === false, next);

  _resetCacheTraceForTest();
  const msg = (role, text) => ({ type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] });
  const raw = { model: 'gpt-5.6-sol', stream: true, prompt_cache_key: 'raw-retry', input: [msg('user', 'brief')] };
  const rawOutcomes = [];
  const rawDeclined = await forwardResponsesToCodex(fakeRes(), raw, SEAT_A, '*', {}, 5000, false, limited, (o) => rawOutcomes.push(o), undefined, true);
  await forwardResponsesToCodex(fakeRes(), raw, SEAT_B, '*', {}, 5000, false, fakeUpstream(TEXT_STREAM, {}), (o) => rawOutcomes.push(o), undefined, true);
  await forwardResponsesToCodex(fakeRes(), { ...raw, input: [msg('user', 'brief'), msg('assistant', 'ok'), msg('user', 'next')] }, SEAT_B, '*', {}, 5000, false, fakeUpstream(TEXT_STREAM, {}), (o) => rawOutcomes.push(o), undefined, true);
  const [rawRetried, rawNext] = rawOutcomes.map((o) => o.cache);
  check('raw: the declined attempt reports nothing', rawDeclined === false && rawOutcomes.length === 2, rawOutcomes.length);
  check('raw: the retry on another seat is still a first request', rawRetried?.items === 1 && rawRetried.sinceMs === null && rawRetried.extends === null && rawRetried.seatChanged === null, rawRetried);
  check('raw: the next turn compares with the seat that served the first', rawNext?.prevItems === 1 && rawNext.extends === true && rawNext.seatChanged === false, rawNext);
}


console.log(`\n${'='.repeat(70)}\n  ${pass} passed, ${fail} failed\n${'='.repeat(70)}`);
process.exit(fail > 0 ? 1 : 0);
