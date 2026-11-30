# Your Grok plan

A Grok subscription signed in to dario is served on all three endpoints: `/v1/messages` (Claude Code, the Anthropic SDKs), `/v1/chat/completions` and `/v1/responses`. dario#1959.

**Experimental.** The engine is tested against a stub of xAI's API, not yet against a live account. Which plans xAI admits is the open question, covered below.

## Sign in

```bash
dario grok login            # or: dario add grok
```

dario asks xAI for a device code and prints a URL and the code. Open the URL, sign in with the xAI account that holds the subscription, and approve. Nothing is pasted back. The browser can be on another machine, so this works the same over SSH.

At the end dario lists the models xAI offers this sign-in. `dario grok models` asks again; `dario grok` shows the stored sign-in; `dario grok logout` forgets it. A proxy that is already running picks up a new sign-in within about 30 seconds.

dario keeps one Grok sign-in per install, in `~/.dario/grok/account.json` (mode 0600), separate from the Claude pool and the ChatGPT seats. There is no Grok pool and no rotation between Grok accounts, deliberately: see [what dario does and doesn't do](#what-dario-does-and-doesnt-do).

## Use it

```bash
curl localhost:3456/v1/models | jq -r '.data[] | select(.owned_by=="xai") | .id'

curl localhost:3456/v1/chat/completions -H 'content-type: application/json' \
  -d '{"model":"grok-4.7","messages":[{"role":"user","content":"hi"}]}'

# Anthropic wire shape, what Claude Code speaks
curl localhost:3456/v1/messages -H 'content-type: application/json' \
  -d '{"model":"grok-4.7","max_tokens":64,"messages":[{"role":"user","content":"hi"}]}'
```

**Model names are discovered.** xAI lists different models for different accounts (one SuperGrok account saw `grok-4.6` and `grok-4.5` while the API offered `grok-4.7`), so dario routes a name to Grok when xAI lists it for your sign-in, and advertises those names on `GET /v1/models` with `owned_by: "xai"`. `grok:<model>` or `xai:<model>` forces the route for a name the list doesn't carry. Effort works as on the ChatGPT route: `grok-4.7:high`, a Claude Code thinking budget, or `reasoning_effort` on the chat shape. xAI takes `low`, `medium` and `high`, plus `xhigh` on grok-4.6 and 4.7; `max` asks for `xhigh`.

Everything goes to xAI as its Responses API. A Messages or chat/completions request is translated there and back with the code the ChatGPT route uses: streaming, tool calls and tool results work on both shapes. A `/v1/responses` request goes through as the client wrote it, streamed or not, less `seed`, `service_tier` and `prompt_cache_retention`, which have no meaning to xAI. On the translated shapes dario sends only the fields it knows xAI takes, so `response_format`, `stop`, `n`, `logprobs` and `parallel_tool_calls` don't reach it; thinking blocks in history are not sent back. A `prompt_cache_key` goes with every translated request, derived as on the ChatGPT route, so a conversation's turns share xAI's cached prefix.

Requests show in `/analytics`, the ledger and the request log as account `grok`, billed to the subscription.

## Which plans work

xAI decides, and doesn't publish the list. What is known:

- xAI announced subscription use in OpenCode on 21 May 2026 ("Use your SuperGrok or X Premium subscription inside OpenCode") and in Kilo Code on 27 May ("SuperGrok or X Premium+"). dario signs in the way those two do and sends requests where they send them.
- Users of other tools report plans that complete the sign-in and are then refused every request with a 403 ([Hermes Agent #26847](https://github.com/NousResearch/hermes-agent/issues/26847), [OpenClaw #84504](https://github.com/openclaw/openclaw/issues/84504)). dario answers that 403 with xAI's own message and does not refresh or retry, because no token will fix it.
- xAI's newer X Subscription plans (October 2026) describe their weekly pool as "for eligible first-party usage only across supported Grok and Cursor surfaces". Nothing xAI has published says whether that admits third-party tools. Switching an older plan to X Subscription can't be undone, so don't switch one to find out.
- One report puts the allowance on this route at about 500K tokens a day, smaller than what xAI's own CLI gets ([Hermes Agent #90148](https://github.com/NousResearch/hermes-agent/pull/90148)). dario has no usage meter for Grok yet; [grok.com](https://grok.com) shows usage by surface.

If your plan is refused, an xAI API key works on any plan. It bills per token and goes through dario's API-key backend:

```bash
dario backend add xai --key=<xAI API key> --base-url=https://api.x.ai/v1
```

then ask for `openai:grok-4.7` on `/v1/chat/completions`. The API-key backend has no Messages translation, so Claude Code can't use the key this way, and it is dario's one API-key backend slot.

## What dario does and doesn't do

- **Signs in through xAI's own device flow, with the public client xAI ships in its open-source CLI** ([xai-org/grok-build](https://github.com/xai-org/grok-build)), as OpenCode and Kilo do. It names itself: `referrer=dario` at sign-in and a `dario/<version>` User-Agent on every request.
- **Sends requests to `api.x.ai`, xAI's public API.** xAI's CLI uses another host, `cli-chat-proxy.grok.com`, with a larger allowance, but that host only takes requests that present as the CLI. dario doesn't present as another program, so it doesn't use that host.
- **Refreshes one at a time.** xAI replaces the refresh token on every refresh and revokes the sign-in if a used one is sent again. dario refreshes under a lock in `~/.dario/grok/`, re-reads the file first, and two processes on one home directory never spend the same token. A refresh xAI refuses as `invalid_grant` is remembered: no further attempts until you run `dario grok login`.
- **One account, one person.** No pool, no sharing across users. A summary of xAI's terms lists sharing account credentials as not permitted, and a pool of several people's plans behind one endpoint would be exactly that.
- **No failover to or from Grok yet.** A Grok request that xAI refuses or rate-limits is answered, with `retry-after` when xAI sends one; it isn't handed to the Claude pool, and `--pool-fallback` doesn't name Grok models.

Whether this use fits your plan's terms is for you and xAI to decide: [xAI's terms of service](https://x.ai/legal/terms-of-service) and [acceptable use policy](https://x.ai/legal/acceptable-use-policy). The general answer for dario is [Will my account get suspended?](account-risk.md). No Grok account suspensions for this use had been reported as of November 2026; the failure people report is the 403 above.

---

[← README](../README.md) · [all reference docs](../README.md#reference)
