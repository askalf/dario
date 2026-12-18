# A Grok subscription

dario can serve `grok-*` models from a paid Grok plan: Plus or higher on [grok.com/pricing](https://grok.com/pricing). It has been tested on Plus. It is an addition to a dario that already runs: a Grok account does not count for the login check `dario proxy` makes at startup by default (that check looks for a Claude or ChatGPT seat), nor for `/health`.

```bash
dario add grok          # prints a URL and a short code; approve it in any browser
```

Then name a Grok model on the OpenAI endpoint:

```bash
curl http://localhost:3456/v1/chat/completions \
  -H "Authorization: Bearer dario" -H "Content-Type: application/json" \
  -d '{"model":"grok-4","messages":[{"role":"user","content":"hello"}]}'
```

## What it does

- **Sign-in.** `dario add grok [NAME]` runs xAI's device-code sign-in: dario prints a URL and a code, you approve it in a browser on any device, and dario stores the tokens in `~/.dario/grok-accounts/NAME.json` (owner-only). Nothing is pasted back. `dario grok list` shows what is stored and `dario grok remove NAME` deletes it.
- **Routing.** A `/v1/chat/completions` request whose model is named `grok-*`, or carries a `grok:` or `xai:` prefix, goes to `https://api.x.ai/v1/chat/completions` with your subscription's access token. A body whose model name needs no change is forwarded byte for byte; a prefix (or a `--model-alias` name) is replaced in place, so only the bytes of the model value change. A body that names `model` more than once is refused with `400`, whichever way it names the model. The answer comes back unchanged, streams included. A redirect from xAI is not followed. The `x-title`, `http-referer` and `x-openrouter-app` headers a client may send are not passed on.
- **A prefix is binding.** A `grok:` or `xai:` request that cannot be served (no Grok account, or not `/v1/chat/completions`) is refused with `400` and goes to no other provider.
- **Refresh.** The access token is refreshed half an hour before it expires. If xAI rejects the refresh, requests answer `503` and name the account; sign in again with `dario grok remove NAME` (the name as `dario grok list` prints it, capitals included), then `dario add grok NAME`. If the token endpoint does not answer, requests answer `503` and the next one tries again. Each of these `503`s carries its reason in `error.message`.

## What it does not do yet

- **`/v1/messages`.** There is no Messages translation on this route, so Claude Code and the Anthropic SDKs cannot use it. A bare `grok-*` name on the Anthropic endpoint is not routed to the subscription: it is handled as it was before, which by default is a `400` for a model no provider lists.
- **Shadow compare.** `x-dario-compare` is not applied to a request the Grok account serves.
- **`GET /v1/models`.** Grok models are not listed; name the model yourself.
- **More than one account.** Requests use one account, the first by name. There is no pool, no failover to or from the other plans, and no usage reading. A request dario replays on its own (a mid-stream continuation, a family fallback) is refused on this route with `429`.
- **Keys with a daily budget.** Grok requests are not written to the ledger, so a named key that has a budget is refused on this route with `403`. (One already over its budget for the day gets the usual `429` first.)
- **A server-wide `--model`.** `dario proxy --model=grok:...` is refused at startup; name the model in the request. Under any other `--model`, a bare `grok-*` name is left to that override, and a `grok:` or `xai:` prefix still goes to the subscription.
- **A lock left behind.** An add, a removal and a refresh hold a lock file beside the account (`NAME.json.lock`), so two proxies that share `~/.dario` do not refresh the same sign-in at once. dario never takes a lock from its holder, so one stopped in the middle of a refresh leaves the file: each request that needs a refresh then answers `503` naming it, `dario grok remove NAME` fails naming it too, and deleting the file clears it. A dario that cannot remove its own lock fails that one operation, naming the file. If that operation was a refresh that had already stored its new tokens, it still answers `503`, and later requests are served from those tokens until one needs a refresh. If nothing new was stored (xAI rejected the refresh, say), the next request needs the refresh as well. Either way, a request that needs a refresh answers `503` naming the file until it is deleted.
- **A store that cannot be read.** If `~/.dario/grok-accounts` exists and cannot be listed (permissions, no file descriptors left), `dario grok list` reports the error, and a `grok-*` request answers `503` saying so and is not routed to another provider.
- **Plans the API refuses.** If xAI answers `403` for your plan or for a model, dario passes that answer through.
- **A sign-in on the wrong account.** If the account you approved at sign-in holds no Grok plan, xAI answers `402` with the code `personal-team-blocked:spending-limit`, and dario passes it through. Check which account the approval page is signed in to, then `dario grok remove NAME` and `dario add grok NAME` with the account that holds the plan.

## Which client this is

xAI announced this sign-in for [OpenCode](https://x.ai/news/grok-opencode) and [Kilo Code](https://x.ai/news/grok-kilocode). dario is not one of the tools xAI named. It uses the same public sign-in client those tools ship, and it names itself to xAI: `referrer=dario` at sign-in, `dario/<version>` as its User-Agent there. It does not copy another tool's name or headers.

Whether this use fits your subscription's terms is for you and xAI to decide. xAI can change or close this sign-in at any time; if it does, an API key still works: `dario backend add xai --key=... --base-url=https://api.x.ai/v1`, then `openai:grok-4`.

## Settings

| Variable | Default | Notes |
|---|---|---|
| `DARIO_GROK_BASE_URL` | `https://api.x.ai/v1` | where requests are sent |
| `DARIO_GROK_ISSUER` | `https://auth.x.ai` | the sign-in host: `/oauth2/device/code` and `/oauth2/token` under it |
| `DARIO_GROK_CLIENT_ID` | the Grok CLI's public client id | the OAuth client used at sign-in and refresh |
