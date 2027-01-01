# What it does with a request

You point every tool at one URL. dario reads each request, decides which plan or backend owns it, and forwards it in that backend's native protocol.

| Client speaks | Model | Routes to | What happens |
|---|---|---|---|
| Anthropic Messages | `claude-*` / `opus` / `sonnet` / `haiku` | Claude pool | OAuth swap + Claude Code template, then `api.anthropic.com` |
| Anthropic Messages | a slug your ChatGPT account lists | Codex engine | Messages→Responses translation, subscription auth |
| Anthropic Messages | `gpt-4o`, `llama-*`, any name no plan lists | Refused | `400` + `x-dario-upstream-rejection: model_unroutable`; an API-key backend is reached by its name, as in the next row |
| Anthropic Messages | `<saved backend>:<model>`, as in `desk:qwen3:8b` | That backend | Translated to Chat Completions and back ([Claude Code on any backend](#claude-code-on-an-api-key-backend)) |
| OpenAI Chat | `gpt-*` / `o1-*` / `o3-*` / `o4-*` | OpenAI-compat backend | Auth swap, body forwarded as sent ([one field is added to a stream](#what-a-backend-costs)) |
| OpenAI Chat | `<saved backend>:<model>` | That backend | Auth swap, the prefix taken off `model`, the other fields as sent ([several at once](#api-key-backends-several-at-once)) |
| OpenAI Chat | a slug your ChatGPT account lists | Codex engine | chat/completions→Responses translation, subscription auth |
| OpenAI Chat | `grok-*`, with a Grok account stored | Grok subscription | Auth swap, body forwarded byte-for-byte to `api.x.ai` ([grok.md](grok.md)) |
| OpenAI Chat | `antigravity:<model>`, with an Antigravity account stored | Antigravity account | Translated to Antigravity's Gemini-shaped wire and back; against Google's terms ([antigravity.md](antigravity.md)) |
| OpenAI Chat | `claude-*` | Claude pool | OpenAI→Anthropic translation, then the Claude path |
| Either | `<provider>:<model>` | Forced by prefix | Explicit override |

The tool doesn't know. The backend doesn't know. dario is the seam.

**The full Claude lineup, autodetected.** Fable 5.2, Opus 5.6, Sonnet 5.6, Haiku 5.5 and the earlier models Anthropic still lists, plus `[1m]` long-context variants on every family except Haiku, by full id (`claude-opus-5-6`) or by shortcut, as `--model=opus` or, in a request, `claude:opus` (`fable` / `opus` / `sonnet` / `haiku`; append `1m` for the long-context form; `opus5` / `opus48` / `opus47` / `opus46` / `sonnet46` pin a generation and never float). `GET /v1/models` reads Anthropic's live catalog (TTL-cached, baked fallback offline), so a new model resolves the day it lands with no dario release, and the model-specific request shape is applied automatically. Families pulled upstream are filtered from both the live catalog and the fallback, so `/v1/models` never advertises a model that 404s. A name no provider lists at all, such as a ChatGPT slug your account doesn't have or a typo that belongs to no family, is refused locally with `400` and `x-dario-upstream-rejection: model_unroutable` instead of spending a pool request on an upstream 404. The guard steps aside for `claude-*` names (Anthropic's own 404 stays authoritative there), for requests under a `--model` / `--fast-model` override, for upstream-API-key mode, and for the legacy OpenAI names the built-in map translates.

## API-key backends, several at once

Every backend you save is live, and a request names the one it is for before the model:

```bash
dario backend add desk --key=unused --base-url=http://127.0.0.1:11434/v1
dario backend add openrouter --key=sk-or-... --base-url=https://openrouter.ai/api/v1
dario proxy                       # no plan needed
```

On `/v1/chat/completions`, `desk:qwen3:8b` reaches the first as `qwen3:8b` and `openrouter:moonshotai/kimi-k2` the second as `moonshotai/kimi-k2`, each with its own key. The prefix is the name you saved, in any case. The proxy reads the backends when it starts, so restart it after adding or removing one.

| Model name on `/v1/chat/completions` | One backend saved | Several saved |
|---|---|---|
| `<saved name>:<model>` | that backend | that backend |
| a provider's prefix (`openai:`, `groq:`, `openrouter:`, `minimax:`, `aimlapi:`) | the saved backend, whatever its name | the one saved under that name, else the one that is that provider under another name: a region (`minimax-cn`) or its own base URL |
| `compat:` / `local:` | the saved backend | a backend saved under that name |
| `gpt-*`, `o1-*`, `o3-*`, `o4-*` without a prefix | the saved backend | the one that is OpenAI, by name or by base URL |
| `MiniMax-M*` without a prefix | the saved backend, if it is a MiniMax endpoint | the one that is a MiniMax endpoint |

A request that settles on none, or on two, is refused with `400` and `x-dario-upstream-rejection: model_unroutable`; the message lists the saved names. No backend is sent anything: with `desk` and `openai` saved, a `local:` request is refused, not handed to OpenAI. A prefix that is neither dario's nor a saved name is part of the model's name, as in `llama3:8b`. A backend that fails answers with its own error: dario does not try the next one.

`--model=<name>:<model>` sends a `/v1/chat/completions` or `/v1/messages` request that names no provider to that one; a `/v1/responses` request is refused then. In a `--pool-fallback` chain, the API-key rung is the first entry that names a backend, or, when none does, the first one that settles on a backend without a prefix. So `--pool-fallback=gpt-5.6-sol,openrouter:moonshotai/kimi-k2` asks a ChatGPT seat first and OpenRouter last.

dario's own prefixes stay its own: a backend saved as `claude`, `anthropic`, `codex`, `chatgpt`, `grok`, `xai`, `antigravity` or `credits` is not reached by that name, and `dario backend add` says so.

`/v1/messages` goes by the last column, without the names that carry no prefix. `/v1/responses` reaches no API-key backend.

### What a backend costs

Every request to an API-key backend is in the ledger, in `/analytics`, `/metrics` and the request log, under `<saved name>:<model>`, and counts against its key's [daily budget](keys.md#budgets).

Tokens are the ones the backend reports. A cost needs a price somebody stated; dario guesses none:

| Backend | Price |
|---|---|
| any | what you set with `dario backend price` |
| `api.openai.com` | else OpenAI's list price, for the models dario has one for, and its higher one for a prompt over 272,000 tokens |
| `openrouter.ai` | the cost OpenRouter reports with each reply, ahead of a price you set |

```bash
dario backend price groq 0.59/0.79 --model=llama-3.3-70b-versatile   # input/output, USD per million tokens
dario backend price openrouter 3/15/0.3                              # every other model; the third is cached input
dario backend price desk free                                        # a model on your own machine
```

Restart the proxy afterwards. A price holds for the requests that follow it; rows already in the ledger keep the cost they were filed with. `dario backend list` shows the prices, and `dario usage` says how many requests had none.

Without a price the tokens still count, so a budget in tokens holds on any backend. A budget in dollars cannot: the key is refused with `403` before anything is sent (`code: "key_budget_unpriced"` on `/v1/chat/completions`). That goes for OpenRouter too, whose cost is known only afterwards: set a price for it, and the reported cost replaces it where there is one.

A price is for the tokens of the model a request names, all of them at one rate for input and one for output: where a model charges more for audio than for text, set the higher one. What a backend bills beside them is in no usage report, and the ledger does not have it: a web search, a remote `mcp` tool or another tool the backend runs, or a faster `service_tier`. The same goes for a prompt cache that is kept longer (`prompt_cache_retention`), and on any backend but OpenRouter for one the request asks to have written (`cache_control`). So for a key with a budget in dollars, dario leaves those out of a `/v1/chat/completions` request and names them in `x-dario-fields-not-sent`. A field that could make the request cost anything else, such as LiteLLM's `fallbacks` or OpenRouter's `models` and `plugins`, is refused with the same `403`, and so is one dario does not know, and a model name that ends in `:online`, which buys a search on OpenRouter. What a tool holds decides here, not the type it gives itself. dario cannot see what a gateway makes of an ordinary function by its name: Portkey, for one, turns a function called `google_search` into a search on Gemini, and the ledger does not have that either. A key whose budget is in tokens, or that has none, sends what it likes.

A stream says what it used only when it is asked. dario adds `stream_options.include_usage` to a `/v1/chat/completions` stream that does not ask, and keeps the extra chunk to itself, so the client gets the stream it asked for. A model that refuses the field is sent its requests without it from then on. Where no usage comes, or only part of it, the rest is an estimate at four characters a token, and the request log says `tokens_estimated`. A request the client gives up on is stopped and counts its prompt at least, and what had come in; for a key with a [budget](keys.md#budgets) it is read to its end and counts in full. One the backend refuses counts nothing.

## Claude Code on an API-key backend

A backend speaks Chat Completions. Claude Code and the Anthropic SDKs speak Messages. dario translates both ways, so they reach every backend you save, with function tools, images and streaming:

```bash
dario backend add desk --key=unused --base-url=http://127.0.0.1:11434/v1
dario proxy

ANTHROPIC_BASE_URL=http://localhost:3456 ANTHROPIC_API_KEY=dario claude --model desk:qwen3:8b
```

`dario proxy --model=desk:qwen3:8b` does it from the other side: a `/v1/messages` or `/v1/chat/completions` request that names no provider goes there, whatever model the client asks for.

The backend has to be named. On `/v1/messages` a bare `gpt-4o` does not reach one, and neither does another provider's prefix, even with a single backend saved.

**Refused, with a `400` that names it**, because the backend would answer without having seen it:

- PDFs and any other content that is not text, an image, a tool call or a tool result
- a hosted tool (`web_search`) that is the only tool or the one `tool_choice` forces

`count_tokens` answers `404`, as it does for a ChatGPT model. A `/v1/responses` request that names a backend is refused too.

**Left out, and named in the response's `x-dario-fields-not-sent`:** settings Chat Completions has no field for (`thinking`, `top_k`, `metadata`, an effort), hosted tools beside ordinary ones, and `strict` on a tool, which means another kind of schema there.

**Changed on the way:**

- Cache markers and thinking from earlier turns stay behind. A backend's own reasoning (`reasoning_content`) comes back as a thinking block when the client asked for thinking.
- A failed tool result goes as text that starts with `Error: `. An image a tool returned goes into the user message that follows, under the id of its call.
- A system message inside the conversation goes into the user turn: many chat templates take one at the start only.
- An output schema goes as `response_format`, and holds as well as the backend enforces it.
- OpenAI's newer reasoning models refuse tools on Chat Completions unless reasoning is off. dario asks again with `reasoning_effort: "none"` and remembers it until it restarts.

A reply that breaks off, or a tool call whose arguments are not JSON, is an error and not a finished message. When the output limit ends the reply inside a tool call, the error says so: a `400`, or an `error` event for a client that is streaming already. A backend that reports no usage reads as 0 tokens in the reply; the ledger [estimates them](#what-a-backend-costs). A backend's redirect is not followed on this route.

Claude Code 2.1.358 asks for up to 32,000 output tokens from a model it does not know, and for 128,000 under one of its own model names. A server that refuses more than its model's limit says so in its `400`; set `CLAUDE_CODE_MAX_OUTPUT_TOKENS` to a number it takes.

How well an agent does is up to the model: it has to support tools, and its context window has to hold the agent's own prompt and tool definitions, which are long in Claude Code.

## MiniMax API-key backend

`dario backend add minimax --key=<api-key>` uses `https://api.minimax.io/v1`.
Use the name `minimax-cn` for `https://api.minimax.cn/v1`, or pass `--base-url`
to keep a custom endpoint. Restart the proxy after changing its backends. It
needs no subscription account.

On a direct MiniMax endpoint, model `minimax` on `/v1/chat/completions` selects
`MiniMax-M3.1-Flash`; on a custom gateway, `minimax` is that gateway's own model id and the request goes to the gateway with the name unchanged.
Direct endpoints list `MiniMax-M3.1-Flash`, `MiniMax-M4`, and `MiniMax-M3`
in that order in `/v1/models`. All three full IDs route directly, unless two
saved backends are MiniMax endpoints: then the name needs a prefix. Use `minimax:<model>` for an
explicit legacy or custom ID, or `--model=minimax:MiniMax-M3.1-Flash` for a server-wide Flash
override. Custom gateways retain their own IDs and are not assigned a direct
MiniMax catalog. On `/v1/messages`, `minimax` and `minimax:<model>` reach it too; a bare model ID does not.

Request fields and streamed responses pass through unchanged. M4 and Flash use
adaptive thinking and default to `reasoning_effort: "max"`. Both accept `low`,
`medium`, `high`, `xhigh`, and `max`. Both return HTTP 400 for
`thinking.type: "disabled"` or `reasoning_effort: "none"`. For Flash, also omit
`service_tier` and `reasoning_split: false`. M3 accepts disabled thinking. The proxy does not rewrite explicit settings
or remove image/video content parts, tool calls, or reasoning history.
See the [MiniMax API reference](https://platform.minimax.io/docs/api-reference/text-openai-api).

## Adding a provider

An OpenAI-compatible provider is one entry in `BACKEND_PRESETS` (`src/backend-presets.ts`). Four things are read from the entry: the `<name>:` prefix, the base URL `dario backend add <name>` saves, the `/v1/models` catalog and the line in `dario backend add`'s usage. Two stay outside it. A preset with no `baseUrl`, and any name the table does not list, saves OpenAI's URL from `UNLISTED_BASE_URL` in the same file, not from the `openai` entry, and `dario backend add` warns that the key will go to OpenAI's host. That default is deprecated: the next major release requires `--base-url` for such a name. And `dario backend list` with nothing configured prints its own examples, OpenRouter and Groq among them.

| Field | Gives |
|---|---|
| `name` | `dario backend add <name>` and the `<name>:<model>` prefix. Which saved backend the prefix reaches: [above](#api-key-backends-several-at-once) |
| `prefixAliases` | prefixes that name no provider (`compat`, `local`) |
| `baseUrl` | the URL `dario backend add <name>` saves without `--base-url`. Leave it out and the name saves OpenAI's URL with a warning, as any unlisted name does (deprecated) |
| `endpoint` | the provider's own URL when there is no `baseUrl`, so that a backend saved with it under another name is found by the provider's prefix |
| `regions` | more `backend add` names for another endpoint of the same provider (`minimax-cn`). The provider's prefix finds it, and a saved region's name is a prefix like any saved name |
| `catalog` | models a direct endpoint serves: listed in `/v1/models` under `owner`, routed bare when they match `bareModel`, and with `shorthand` the bare model `<name>` picks the first. It applies only on `baseUrl`, a region's URL or one in `alsoDirect`, so a custom gateway keeps its own model ids |
| `example` | the line `dario backend add` prints in its usage |

An entry for a provider whose model ids are its own and that publishes no fixed catalog needs a name, a base URL and a usage line:

```ts
{
  name: 'example',
  baseUrl: 'https://api.example.com/v1',
  example: 'dario backend add example --key=<api-key>',
},
```

`test/backend-presets.mjs` checks every entry: names, aliases and regions unique, lower case and not a built-in prefix (`claude`, `anthropic`, `codex`, `chatgpt`); URLs `https` with no trailing slash; a catalog non-empty, with a `bareModel` that every listed model matches and that carries no `g` or `y` flag (one regex serves every request, so it must keep no `lastIndex`), and reached from the entry's own URLs. Add the new prefix to its routing pins, and its usage line to the usage pin, then a doc section like the MiniMax one above. Accounts that sign in instead of taking a key (Codex, [Grok](grok.md), [Antigravity](antigravity.md)) are routes of their own, not presets.

### Which providers get a preset

A preset puts a provider's name and URL in `dario backend add`'s usage text and on this page, where it reads as a recommendation. So the list is the maintainer's own: a provider is added when the maintainer can vouch for it, and a pull request that adds one is not merged on passing CI alone. The presets already in the table stay.

Before writing a preset, open an issue that names the provider, and say so if you work for it. That costs less than the entry, its docs and its tests (#2217 was closed with all three written).

A provider without a preset takes one more flag, and its models go by the name you save it under:

```
dario backend add <name> --key=<api-key> --base-url=https://api.example.com/v1
```

A request for `<name>:<model>` reaches that backend as `<model>`. Pass `--base-url`: without it the name saves OpenAI's URL.

## AI/ML API API-key backend

`dario backend add aimlapi --key=<api-key>` uses `https://api.aimlapi.com/v1`
(keys at https://aimlapi.com/app/keys); `--base-url` still wins. Running the
add command again under the same name overwrites the saved key and URL.
Restart the proxy after changing its backends. It needs no subscription account.

Model IDs are AI/ML API's own `vendor/model` IDs (the chat models in
`GET https://api.aimlapi.com/v1/models`, type `openai/chat-completions`), sent
with the `aimlapi:` prefix, for example `aimlapi:openai/gpt-5-mini` or
`aimlapi:anthropic/claude-sonnet-5`. The prefix reaches the backend saved as
`aimlapi`, or the only backend saved when there is one. dario removes
`aimlapi:` from `model` and forwards the other fields, including `tools` and
`stream`, as sent. dario does
not publish a fixed AI/ML API catalog in `/v1/models`.
See the [AI/ML API docs](https://docs.aimlapi.com/).

---

[← README](../README.md) · [all reference docs](../README.md#reference)
