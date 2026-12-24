# What it does with a request

You point every tool at one URL. dario reads each request, decides which plan or backend owns it, and forwards it in that backend's native protocol.

| Client speaks | Model | Routes to | What happens |
|---|---|---|---|
| Anthropic Messages | `claude-*` / `opus` / `sonnet` / `haiku` | Claude pool | OAuth swap + Claude Code template, then `api.anthropic.com` |
| Anthropic Messages | a slug your ChatGPT account lists | Codex engine | Messages→Responses translation, subscription auth |
| Anthropic Messages | `gpt-4o`, `llama-*`, any name no plan lists | Refused | `400` + `x-dario-upstream-rejection: model_unroutable`; reach an API-key backend from this shape with a provider prefix |
| OpenAI Chat | `gpt-*` / `o1-*` / `o3-*` / `o4-*` | OpenAI-compat backend | Auth swap, body forwarded byte-for-byte |
| OpenAI Chat | a slug your ChatGPT account lists | Codex engine | chat/completions→Responses translation, subscription auth |
| OpenAI Chat | `grok-*`, with a Grok account stored | Grok subscription | Auth swap, body forwarded byte-for-byte to `api.x.ai` ([grok.md](grok.md)) |
| OpenAI Chat | `antigravity:<model>`, with an Antigravity account stored | Antigravity account | Translated to Antigravity's Gemini-shaped wire and back; against Google's terms ([antigravity.md](antigravity.md)) |
| OpenAI Chat | `claude-*` | Claude pool | OpenAI→Anthropic translation, then the Claude path |
| Either | `<provider>:<model>` | Forced by prefix | Explicit override |

The tool doesn't know. The backend doesn't know. dario is the seam.

**The full Claude lineup, autodetected.** Fable 5.2, Opus 5.6, Sonnet 5.6, Haiku 5.5 and the earlier models Anthropic still lists, plus `[1m]` long-context variants on every family except Haiku, by full id (`claude-opus-5-6`) or by shortcut, as `--model=opus` or, in a request, `claude:opus` (`fable` / `opus` / `sonnet` / `haiku`; append `1m` for the long-context form; `opus5` / `opus48` / `opus47` / `opus46` / `sonnet46` pin a generation and never float). `GET /v1/models` reads Anthropic's live catalog (TTL-cached, baked fallback offline), so a new model resolves the day it lands with no dario release, and the model-specific request shape is applied automatically. Families pulled upstream are filtered from both the live catalog and the fallback, so `/v1/models` never advertises a model that 404s. A name no provider lists at all, such as a ChatGPT slug your account doesn't have or a typo that belongs to no family, is refused locally with `400` and `x-dario-upstream-rejection: model_unroutable` instead of spending a pool request on an upstream 404. The guard steps aside for `claude-*` names (Anthropic's own 404 stays authoritative there), for requests under a `--model` / `--fast-model` override, for upstream-API-key mode, and for the legacy OpenAI names the built-in map translates.

## MiniMax API-key backend

`dario backend add minimax --key=<api-key>` uses `https://api.minimax.io/v1`.
Use the name `minimax-cn` for `https://api.minimax.cn/v1`, or pass `--base-url`
to keep a custom endpoint. This uses the existing single compatible-backend
slot; it does not add a second simultaneously active API-key backend. Restart
the proxy after changing its backend. With no subscription account, start it
with `dario proxy --no-claude-auth`.

On a direct MiniMax endpoint, model `minimax` on `/v1/chat/completions` selects
`MiniMax-M3.1-Flash`; on a custom gateway, `minimax` is that gateway's own model id and the request goes to the gateway with the name unchanged.
Direct endpoints list `MiniMax-M3.1-Flash`, `MiniMax-M4`, and `MiniMax-M3`
in that order in `/v1/models`. All three full IDs route directly. Use `minimax:<model>` for an
explicit legacy or custom ID, or `--model=minimax:MiniMax-M3.1-Flash` for a server-wide Flash
override. Custom gateways retain their own IDs and are not assigned a direct
MiniMax catalog. This API-key route supports Chat Completions, not Messages.

Request fields and streamed responses pass through unchanged. M4 and Flash use
adaptive thinking and default to `reasoning_effort: "max"`. Both accept `low`,
`medium`, `high`, `xhigh`, and `max`. Both return HTTP 400 for
`thinking.type: "disabled"` or `reasoning_effort: "none"`. For Flash, also omit
`service_tier` and `reasoning_split: false`. M3 accepts disabled thinking. The proxy does not rewrite explicit settings
or remove image/video content parts, tool calls, or reasoning history.
See the [MiniMax API reference](https://platform.minimax.io/docs/api-reference/text-openai-api).

## Adding a provider

An OpenAI-compatible provider is one entry in `BACKEND_PRESETS` (`src/backend-presets.ts`). Four things are read from the entry: the `<name>:` prefix, the base URL `dario backend add <name>` saves, the `/v1/models` catalog and the line in `dario backend add`'s usage. Two stay outside it. A preset with no `baseUrl`, and any name the table does not list, saves OpenAI's URL from `FALLBACK_BASE_URL` in the same file, not from the `openai` entry. And `dario backend list` with nothing configured prints its own examples, OpenRouter and Groq among them.

| Field | Gives |
|---|---|
| `name` | `dario backend add <name>` and the `<name>:<model>` prefix. The prefix sends a request to the saved compatible backend; it does not pick the host |
| `prefixAliases` | more prefixes with the same route |
| `baseUrl` | the URL `dario backend add <name>` saves without `--base-url`. Leave it out and the name saves OpenAI's URL, as any unlisted name does |
| `regions` | more `backend add` names for another endpoint of the same provider (`minimax-cn`). A region name is not a prefix |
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

## AI/ML API API-key backend

`dario backend add aimlapi --key=<api-key>` uses `https://api.aimlapi.com/v1`
(keys at https://aimlapi.com/app/keys); `--base-url` still wins. The proxy
uses one compatible backend: running the add command again under the same
name overwrites the saved key and URL, and adding it under another name next
to an existing backend leaves which of them the proxy picks unspecified, so
remove the other backend (`dario backend remove <name>`) first.
Restart the proxy after changing its backend. With no subscription account,
start it with `dario proxy --no-claude-auth`.

Model IDs are AI/ML API's own `vendor/model` IDs (the chat models in
`GET https://api.aimlapi.com/v1/models`, type `openai/chat-completions`), sent
with the `aimlapi:` prefix, for example `aimlapi:openai/gpt-5-mini` or
`aimlapi:anthropic/claude-sonnet-5`. The prefix only sends the request to the
configured compatible backend; it does not select the AI/ML API host, so it
reaches AI/ML API only when that is the configured backend. dario removes
`aimlapi:` from `model` and forwards the other fields, including `tools` and
`stream`, as sent. dario does
not publish a fixed AI/ML API catalog in `/v1/models`. This API-key route
supports Chat Completions, not Messages.
See the [AI/ML API docs](https://docs.aimlapi.com/).

## bf16.ai API-key backend

`dario backend add bf16 --key=<api-key>` uses `https://api.bf16.ai/v1`
(keys at https://bf16.ai/docs/api-keys); `--base-url` still wins. The proxy
uses one compatible backend: running the add command again under the same
name overwrites the saved key and URL, and adding it under another name next
to an existing backend leaves which of them the proxy picks unspecified, so
remove the other backend (`dario backend remove <name>`) first.
Restart the proxy after changing its backend. With no subscription account,
start it with `dario proxy --no-claude-auth`.

Model IDs are bf16.ai's own IDs from `GET https://api.bf16.ai/v1/models`, sent
with the `bf16:` prefix, for example `bf16:bf16/auto`, `bf16:bf16/auto:coding`,
or `bf16:deepseek/deepseek-v4.1-flash-uncensored`. The prefix only sends the
request to the configured compatible backend; it does not select the bf16.ai
host, so it reaches bf16.ai only when that is the configured backend. dario
removes the leading `bf16:` from `model` (keeping any later `:` in the model
ID) and forwards the other fields, including `tools` and `stream`, as sent.
dario does not publish a fixed bf16.ai catalog in `/v1/models`. This API-key
route supports Chat Completions, not Messages.
See the [bf16.ai API keys guide](https://bf16.ai/docs/api-keys).

---

[← README](../README.md) · [all reference docs](../README.md#reference)
