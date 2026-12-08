# An Antigravity account

> **Warning: this breaks Google's terms, and Google suspends accounts for it.**
>
> Google's terms for Antigravity prohibit, by name, using an Antigravity sign-in in other software, and using Antigravity as a model proxy for another tool. This route does both. dario also presents itself to Google as the Antigravity app, because the API serves that app and no other client.
>
> Expect to lose Antigravity on the account you sign in with. Do not sign in with an account you cannot afford to have suspended.
>
> Google's Gemini models are available through dario with no terms problem (the other models an Antigravity account lists, the Claude ones among them, are not served that way): get a Gemini API key, run `dario backend add gemini --key=... --base-url=https://generativelanguage.googleapis.com/v1beta/openai`, and name the model as `openai:<model>`. The `openai:` prefix selects the OpenAI-compatible route, not a backend by name, and the proxy uses the first compatible backend it finds when it starts. So Gemini must be the active compatible backend (remove any other with `dario backend remove`), and the proxy must be restarted after you configure it; otherwise the conversation can go to another provider.

## What you are risking

Google rewrote the Antigravity terms at the end of November 2026 ([InfoWorld's write-up](https://infoworld.com/article/4255695/google-limits-antigravity-bans-to-the-coding-tool-spells-out-banned-agent-setups.html)). Under them a violation costs access to Antigravity and not the rest of the Google account, and there is an appeal. That is Google's policy as of that rewrite. Google can change it, and nothing in dario can protect an account from it.

This route exists because people asked for it and can weigh that for themselves. It is off until you turn it on, the command that turns it on stops at this warning unless you pass `--accept-risk`, and a proxy with an Antigravity account stored repeats the warning each time it starts.

## Using it

Google's token endpoint wants the Antigravity app's OAuth client secret, which dario does not ship. Set it yourself and sign in:

```bash
export DARIO_ANTIGRAVITY_CLIENT_SECRET=...     # the Antigravity app's OAuth client secret
dario add antigravity --accept-risk            # prints the warning, then a Google sign-in URL
```

Sign in at the URL with the Google account that has Antigravity. The browser then lands on a `localhost` page that does not load; copy its whole address and paste it at the prompt.

Then put `antigravity:` before the model name on the OpenAI endpoint:

```bash
curl http://localhost:3456/v1/chat/completions \
  -H "Authorization: Bearer dario" -H "Content-Type: application/json" \
  -d '{"model":"antigravity:gemini-3-flash","messages":[{"role":"user","content":"hello"}]}'
```

The name after the prefix is sent to Antigravity as it is. Which names it accepts is Google's to say, and that changes.

## What it does

- **Sign-in.** `dario add antigravity [NAME] --accept-risk` (also `dario antigravity add NAME --accept-risk`) builds a Google OAuth URL for the Antigravity app's public client, trades the code in the pasted redirect for a token pair (sending the client secret you set in `DARIO_ANTIGRAVITY_CLIENT_SECRET`; dario ships no secret and refuses to sign in without one), and asks Antigravity which Google Cloud project it has assigned the account. The pair, the project and the client secret are stored in `~/.dario/antigravity-accounts/NAME.json` (owner-only), the secret because every refresh needs it again. `dario antigravity list` shows what is stored and `dario antigravity remove NAME` deletes it.
- **Routing.** A request reaches the account only when its model resolves to the `antigravity:` prefix (the name the client sends carries it, or a `--model-alias` maps that name to a target that does), and only on `/v1/chat/completions`. A bare `gemini-*` or `claude-*` name with no such alias is routed as it was before. The prefix is binding: a request that carries it and cannot be served (no account stored, or another path) is refused with `400` and goes to no other provider.
- **What Google is sent.** One request to `https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent`, with the account's access token, the Antigravity app's User-Agent, the account's project, the model name, and the conversation. Headers your client sent are not passed on. A redirect is not followed.
- **Translation.** The chat completions body is rewritten into the Gemini-shaped request Antigravity takes: system, user, assistant and tool messages with text content, function tools, `tool_choice`, `temperature`, `top_p`, the token limit and `stop`. The answer is rewritten back into a `chat.completion`, or into `chat.completion.chunk` events when you asked for a stream.
- **Cut-short answers.** If Antigravity's answer ends before it says why, dario does not pass it off as complete: a stream ends without `[DONE]`, and a non-stream request gets `502`.
- **Errors from Google.** An error status from Antigravity (a quota `429`, a `403` for an account or a model) reaches your client with that status and Google's message, in the same JSON error shape dario's other chat errors have, and with `Retry-After` when Google sent a delay or a date. The rest of Google's response is not passed on, and when its body is not JSON with a message, the error says only the status.
- **Refresh.** The access token is refreshed five minutes before it expires. If Google rejects the stored sign-in itself (a `400` or `401` whose error is `invalid_grant`), requests answer `503` and name the account; sign in again with `dario antigravity remove NAME`, then `dario add antigravity NAME --accept-risk`. If Google refuses the refresh in any other way, or the token endpoint does not answer, requests answer `503` and the next one tries again. Each of these `503`s carries its reason in `error.message`. If `~/.dario/antigravity-accounts` exists and cannot be listed, `dario antigravity list` reports the error, the proxy says so at startup, and a prefixed request answers `503` saying so.

## What it does not do

- **`/v1/messages`.** There is no Messages translation on this route, so Claude Code and the Anthropic SDKs cannot use it.
- **Anything but text and function tools.** A request with an image part, a tool that is not a function, `n` above 1, or a `response_format` other than text is refused with `400`. It is not sent with the part left out.
- **Thinking.** `reasoning_effort` is not sent, and the model's thinking is left out of the answer.
- **An account Antigravity has not set up.** If Google has assigned the account no project, nothing is stored; open the Antigravity app once with that account and sign in again.
- **`GET /v1/models`.** Antigravity's models are not listed; name the model yourself.
- **More than one account.** Requests use one account, the first by name. There is no pool, no failover to or from the other plans, and no usage reading. A request dario replays on its own (a mid-stream continuation, a family fallback) is refused on this route with `429`.
- **Keys with a daily budget.** Antigravity requests are not written to the ledger, so a named key that has a budget is refused on this route with `403`. (One already over its budget for the day gets the usual `429` first.)
- **A server-wide `--model`.** `dario proxy --model=antigravity:...` is refused at startup; name the model in the request.
- **Shadow compare.** `x-dario-compare` is not applied to a request the Antigravity account serves.
- **The startup login check and `/health`.** An Antigravity account does not count for either.
- **A lock left behind.** An add, a removal and a refresh hold a lock file beside the account (`NAME.json.lock`), so two proxies that share `~/.dario` do not refresh the same sign-in at once. dario never takes a lock from its holder, so one stopped in the middle of a refresh leaves the file: each request that needs a refresh then answers `503` naming it, `dario antigravity remove NAME` fails naming it too, and deleting the file clears it. A dario that cannot remove its own lock fails that one operation, naming the file. If that operation was a refresh that had already stored its new token, it still answers `503`, and later requests are served from that token until one needs a refresh. If nothing new was stored (Google rejected the refresh, say), the next request needs the refresh as well. Either way, a request that needs a refresh answers `503` naming the file until it is deleted.

## Keeping it working

Google serves newer models only to recent releases of the Antigravity app, and dario sends the User-Agent of one release (2.37.0). When that falls behind, set `DARIO_ANTIGRAVITY_USER_AGENT` to a current one. Google can also change or close this sign-in and this API at any time, with no notice to anyone outside Google.

## Settings

| Variable | Default | Notes |
|---|---|---|
| `DARIO_ANTIGRAVITY_BASE_URL` | `https://daily-cloudcode-pa.googleapis.com` | where requests are sent |
| `DARIO_ANTIGRAVITY_USER_AGENT` | the Antigravity app's, release 2.37.0 | the User-Agent sent to that host |
| `DARIO_ANTIGRAVITY_TOKEN_URL` | `https://oauth2.googleapis.com/token` | the token endpoint, at sign-in and refresh |
| `DARIO_ANTIGRAVITY_CLIENT_ID` | the Antigravity app's public id | the OAuth client used at sign-in and refresh |
| `DARIO_ANTIGRAVITY_CLIENT_SECRET` | none (required at sign-in) | the Antigravity app's OAuth client secret; dario ships none, you set it, and it is stored with the account |

---

[← README](../README.md) · [all reference docs](../README.md#reference)
