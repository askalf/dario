# The account pool

As of v5.0 the account pool is dario's one credential model. A plain `dario login` is a **pool of one** (materialized as `~/.dario/accounts/login.json` under the reserved `login` alias); adding accounts just makes it a pool of many. There's no separate single-account mode — a pool of one and a pool of many run the identical request path.

```bash
dario login                     # a pool of one
dario accounts add work         # now a pool of two
dario accounts add personal
dario accounts list
dario proxy
```

Your `dario login` credentials materialize into the pool automatically — on `dario login` itself, and again on `dario proxy` startup as a safety net. `~/.dario/credentials.json` is left in place; the back-fill is a one-way copy, never a move. If you run `dario accounts add <alias>` on top of a login-only setup, the `login` account is already in the pool, so you simply gain the new alias alongside it. Picking `login` as an explicit alias is your call — dario won't clobber it.

Each request picks the account with the highest headroom:

```
headroom = 1 - max(util_5h, util_7d)
```

A seat is measured by the windows its own responses report, never by its plan name. A seat whose responses carry no five-hour reading, which is what Anthropic describes for a verified Ultra account (no 5-hour limit, a week 10 times Pro's), is measured by its weekly window alone. Every listing prints `5h none` for it, and `GET /accounts` carries `has5hWindow: false` (`has_5h_window` on `GET /admin/accounts`), so a window the seat does not have is not read as one nobody has used. A Max seat (5 times Pro, every five hours and every week) is held by whichever of its two windows is fuller. So in a pool of one Max and one Ultra seat, `fill-first` with the Max seat's alias sorting first uses every five-hour window Max gets and spends Ultra's week only on the overflow, and the default `headroom` evens the two out.

The response's `anthropic-ratelimit-unified-*` headers are parsed back into the pool so the next selection sees fresh utilization. An account that returns a 429 is marked `rejected` and routed around until its window resets. When every account is exhausted, requests queue for up to 60 seconds waiting for headroom to reappear. Plan tiers mix freely in the same pool — dario doesn't care about tier, only headroom.

## Routing strategy

Headroom spreading is the default and stays the right call when every seat is equal. `--pool-strategy=fill-first` (env `DARIO_POOL_STRATEGY`, config `pool.strategy`) flips to concentration: new conversations land on the **alphabetically-first** eligible seat until its headroom drains to the 2% floor, then spill to the next alias in line. Failover follows the same order — after a 429 the retry goes to the next alias, not the max-headroom seat.

Two situations where that beats spreading:

- **Primary/backup seats.** A `z-backup` account stays completely untouched — fresh 5h and 7d windows — until `a-main` is actually drained. Headroom spreading would nibble at both from the first request.
- **Cache concentration.** Every fresh conversation lands where the prompt-cache pressure already is, so the spill seat's windows are fully fresh when the primary hits its wall.

Alias order is the operator's knob: name seats `1-main` / `2-overflow` to pick the fill order. Strategy only decides where **unbound** conversations land — sticky bindings (below) behave identically in every mode, and a conversation bound to a seat stays there until that seat is rejected, expiring, or under the floor.

`--pool-strategy=expiring-first` is fill-first ordered by **when each seat's capacity expires** instead of by alias: new conversations fill the seat whose 7-day window resets soonest (`anthropic-ratelimit-unified-7d-reset`) until it drains to the floor, then spill to the next-soonest; failover follows the same order. Subscription capacity is use-it-or-lose-it, so this is the order that gets the most of it used — the case it was built for is a seat that just got a limit reset, or joined the pool mid-week, sitting beside one whose window has days left. A seat with no 7-day reading yet, or whose window has already rolled, goes last; ties break by alias, so a pool with no readings behaves exactly like fill-first.

`--pool-strategy=headroom-by-plan` is headroom with each seat's headroom counted by its plan's weekly size, in Pro weeks: an Ultra seat counts 10 times and a Max seat 5 (from the profile's `rate_limit_tier`, where Ultra is still `default_claude_max_20x` and Max `default_claude_max_5x`), Pro and any plan dario cannot read count once. An Ultra seat at 30% headroom then outranks a Pro at 90%. Through 6.23.12 the Ultra tier counted 20, its old five-hour multiple, which sent it four new conversations for each one a Max seat got. It is opt-in and never the default, because the ratios dario reads are account-wide (they include the owner's own use of the seat), no absolute capacity reaches the wire, and the window that binds matters more than the plan name: a smaller plan often has more real room. Use it when your seats are otherwise idle and you want the bigger plan to carry proportionally more. Floors, parking and sticky bindings work exactly as under `headroom`.

## Session stickiness

Multi-turn agent sessions pin to one account for the life of the conversation, so the Anthropic prompt cache isn't destroyed by account rotation between turns.

**The problem.** Claude prompt cache is scoped to `{account × cache_control key}`. When the pool rotates a long agent conversation across accounts on headroom alone, turn 1 builds a cache entry on account A, turn 2 lands on account B and reads nothing from A's cache — paying full cache-create cost again. For a long agent session that's a **5–10× token-cost multiplier** on every turn after the first.

**The fix.** Dario hashes what names a conversation into a 16-hex-char `stickyKey` (SHA-256 truncated, deterministic) and binds the key to whichever account `select()` would have picked on turn 1. That is the session id when the request carries one (Claude Code sends it in `metadata.user_id`, as `session_id` in a JSON string or as the end of `user_<hash>_account_<uuid>_session_<uuid>`), so each Claude Code session has a binding of its own and all of its requests share it; for every other request it is the first user message (its first text block). Subsequent turns re-use that account as long as it's still healthy (not rejected, token not near expiry, headroom > 2%). On 429 failover, dario rebinds the key to the new account so the next turn doesn't re-select the exhausted one. 6h TTL, 2,000-entry cap, lazy cleanup. No client cooperation required.

**Thinking and the seat that produced it.** Some models bind a thinking block to the organization that produced it ([Anthropic's page on preserved thinking](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking) lists them). Sent back through a seat in another organization, the API leaves the block out of the request and answers anyway: the model reasons again over the visible history, and the prompt cache is cold from the first block it left out. A genuine Claude Code client is exposed to this, and so is any client under `--passthrough`, because dario forwards their thinking as sent. Every other client's thinking, `redacted_thinking` included, is stripped from history before the request goes upstream, so a seat change costs it nothing new.

For a conversation that does forward thinking, a rebind tries a healthy seat of the same organization first, in the strategy's own order, and only then the rest of the pool. The in-flight 429 failover below does the same. This matters for a pool with several seats of one organization; seats on separate personal plans are each their own organization, and a move between them always crosses. When a conversation crosses, dario logs one line naming both seats. A seat whose organization dario has not learned yet is not reported as a different one.

When a response lists thinking blocks the API left out (`input_transformations`), dario logs one line per conversation, seat and set of reasons, and the `--log-file` record carries `thinking_dropped` and `thinking_dropped_reasons` on every request that had any. The list reaches the client as the API sent it. Whether the API reports an organization mismatch to a client that did not ask for the list is Anthropic's to say; the line about the move does not depend on it.

## Pool-exhausted fallback

`--pool-fallback=<models>` (env `DARIO_POOL_FALLBACK`, config `poolFallback.model`) is a strictly opt-in escape hatch for when a provider can't serve. A request the Claude pool can't take — at selection time, or after a mid-flight 429 with no peer left — is served as the nominated model by whichever provider can, instead of returning the 429/503.

The value may be a **chain**, read left to right, each provider taking the first entry it can actually serve:

```bash
dario proxy --pool-fallback=gpt-5.6-sol,claude-sonnet-5
```

- Claude pool drained → served as `gpt-5.6-sol` from your ChatGPT subscription.
- Subscription rate-limited or down → handed back to the Claude pool as `claude-sonnet-5`.

Neither subscription hitting its ceiling can take the deployment down on its own. A single-entry chain is one-way and behaves exactly as it did before v6.0.0.

**Since v6.0.0 a subscription is a first-class failover target**, on both wire shapes. Before that the only target was an api-key backend on `/v1/chat/completions`, which made failover inert for anyone whose second provider is a ChatGPT plan — and left Anthropic-shape clients (Claude Code, the Anthropic SDKs, agent runtimes) with nowhere to go at all.

Deliberate limits:

- **Only a 429 or 5xx fails over.** A 400 surfaces to the client. A bad request that fails over just reproduces itself on the other provider and buries the real cause.
- **The Claude entry is validated positively, against the live catalog.** "Not a codex slug" would also match a typo, or a model meant for a third provider, and swapping that in trades a recoverable 429 for an unrecoverable 404. Worse, when model discovery degrades the codex slug list arrives EMPTY, at which point elimination would call *every* entry Claude-servable. So each entry is tested for what it is rather than what it isn't: canonical ids, `[1m]` variants, catalog shorthands (`opus`, `sonnet1m`) and explicit `claude:` / `anthropic:` prefixes all qualify; anything else is skipped and the real error surfaces.
- **The chain's api-key rung is OpenAI-shape only.** A Messages request reaches an API-key backend when it names one, not as a fallback. A Codex account has one, which is why it is preferred.
- **Never silent.** Every substituted response carries `x-dario-pool-fallback: <model>`. A quietly swapped model is exactly the surprise this project exists to avoid.
- **Empty pool still errors.** A pool with zero accounts is a setup mistake (`dario login` never ran); that returns the usual 503 rather than silently re-billing every request to another provider.
- **Strictly opt-in.** Without the flag, a drained pool returns its honest 429/503.

`dario doctor` reports which state you are actually in — including *armed but INERT*, meaning a fallback is configured with no provider able to serve it:

```
[ OK ]  Failover   symmetric: gpt-5.6-sol → claude-sonnet-5, across 1 Codex account
[WARN]  Failover   armed (gpt-5.6-sol) but INERT — no Codex account and no backend
                   to fall back to. Add one: `dario add altman`
```

An api-key backend still works as a target, on the OpenAI path:

```bash
dario backend add openrouter --key=sk-or-... --base-url=https://openrouter.ai/api/v1
dario proxy --pool-fallback=openrouter/anthropic/claude-3.5-sonnet
```

### When every ChatGPT seat refuses: the API key

`DARIO_CODEX_API_FALLBACK=<requests a day>` lets a GPT request that every ChatGPT seat refuses (a 429 or 5xx, a sign-in that still fails after a refresh, or all of them cooling) go on to the backend saved under the name `openai`, under the same model name. It applies only to a request the Claude pool cannot pick up: no Claude target in the chain that the key allows, or no Claude seat. So it is for clients that must stay on GPT (a named key whose allowlist holds only `gpt-*`, say); a request that can fall back to the Claude pool still does.

```bash
dario backend add openai --key=sk-...
DARIO_CODEX_API_FALLBACK=400 dario proxy
```

- **Only the backend named `openai`.** Other compatible backends (Groq, OpenRouter) are saved the same way but do not serve the Responses API; with none named `openai`, startup says the setting is off.
- **Both wire shapes, stateless only on `/v1/responses`.** The request goes through the same translation the seats use, to the backend's `/responses`, so a Messages-shape client is served too. A `/v1/responses` request goes only when it sets `store: false` and `stream: true` and carries everything inline: input that is a string, or messages of text parts with no annotations and function or custom tool calls and outputs with no item `id`; no `previous_response_id`, `conversation` or stored `prompt`; tools only of the types `function`, `custom`, `local_shell`, `web_search` and `web_search_preview`. Anything else (a file or item by id, a text part citing a file, a reasoning item the seat sealed, a vector store) stays on the seats: an id the API issues is unknown to the seats, and the reverse. The key is sent as the bearer and nothing else, none of the ChatGPT account headers, and the client's output limit (`max_tokens`, `max_completion_tokens`, `max_output_tokens`) is kept and never raised: the reasoning headroom the seats get on a Messages request is not added, so with reasoning on the limit covers reasoning and output together. A chat completion it cut short ends with `finish_reason: "length"`.
- **The key's allowlist applies to the model sent.** A named key's request goes only when its allowlist holds the model the API would be sent, after aliases are resolved.
- **Seats first.** A seat that is askable again is tried before the API, even while another seat's longer wait keeps the ChatGPT lane cooling.
- **A cap, per UTC day.** The value is the most requests a day sent this way, a whole number up to 9999999; past it, the client gets dario's 429 that every provider is rate-limited (`x-dario-upstream-rejection: all-providers-rate-limited`), and the API is not called. The count is kept in memory and starts again when dario restarts, so set a spending limit on the API account as the hard stop. A request whose client has gone takes no slot.
- **Metered, and never silent.** A response it served carries `x-dario-api-fallback: openai-api`. The request log and `/analytics` record it under the account `openai-api` with the claim `openai_api`, in the `api` bucket, and the ledger counts it as metered.
- **The backend's answer is final.** Its own 429 (an empty balance, say) goes to the client, and a stream that dies part way is not resumed: nothing is tried after it.
- Unset, `0` or anything but a whole number turns it off.

## Family fallback

`--family-fallback=<family=model,...>` (env `DARIO_FAMILY_FALLBACK`, config `familyFallback`) is for a pool that has room, but not for the family a request asks for. Fable is the case it was written for: it is metered on a seat's included credit (the `7d_oi` bucket), so once that credit is spent every Fable request is refused while the same seat still serves Opus. Without a fallback, Fable requests get `429` until the credit resets. A plan that runs Fable on usage credits alone is refused the same way while the account has none: Fable rests on that seat for a minute at a time, so it comes back by itself once credits are bought, and the seat keeps serving the other families.

```bash
dario proxy --family-fallback=fable=claude-opus-5-5
```

- **When.** Only when a rate limit keeps every seat off the request's family, AND some seat can serve the target's family right now. A pool that is merely busy, a seat with an expiring token or in auth cool-down, and a target family that is parked too all keep their existing handling.
- **Where.** On the Claude pool: the request is rebuilt with the target model before a seat is chosen, so selection, stickiness and the template all see the target. It runs before `--pool-fallback`, which then still covers a pool with no room at all.
- **Never silent.** The response carries `x-dario-family-fallback: <requested model>`, the answer names the model that served it, and the proxy logs each switch.
- **Not for.** Upstream API-key mode (no pool), a server-wide `--model`/`--fast-model` (which replaces the name anyway) and a seat-pinned request (`x-dario-account`), which asked for that seat as it is.
- **Shape.** The source is a family (`opus`, `sonnet`, `haiku`, `fable`); the target a `claude-*` model of another family. One step, never chained. Bad entries are dropped with a warning at startup and in `dario doctor`. A `[1m]` tag on the request carries over to a target without one.

The first Fable request after the credit runs out still goes upstream and comes back `429`: that answer is what parks Fable on the seat. dario does not hand that `429` to the client: it sends the same request again, as the client wrote it, through its own front door, where the fallback now applies and the request is built for the target model (its own template, betas and effort). So is the first Fable request after a restart, which is when dario has not seen the credit spent yet. That re-sent request is never re-sent itself, and it does not wait on its own queue slot. Every Fable request after it is switched before it is sent, including after the seat has served Opus since.

## In-flight 429 failover

When a Claude request hits a 429 mid-flight, dario retries the *same request* against a different account before the client sees an error. The client sees one successful response; the pool sees the rejected account go cold until its window resets. Combined with session stickiness, long agent runs survive pool-level exhaustion without dropping user-facing turns.

## Inspection

```bash
curl http://localhost:3456/accounts     # per-account utilization, claim, sticky bindings, status
curl http://localhost:3456/analytics    # per-account / per-model stats, burn rate, exhaustion predictions
```

## Reading a seat's `status`

`GET /accounts` (and the admin API's `GET /admin/accounts`, in snake_case) report one `status` per seat. It is the routing verdict, and every value comes with the fields that explain it. Next to it, `action` is the last column of this table in one word: `none`, `wait` (the seat comes back on its own; `resetInMs` says when) or `regrant` (an auth-failure streak, which is a dead refresh token).

| `status` | What it means | What to do |
|---|---|---|
| `allowed` | The seat's last response was a 200 with headroom. `util5h` / `util7d` are that response's reading — a ratio against 1.0, so `0.42` is 42% — `lastObservedAt` / `utilAgeMs` say how old it is, `resetAt` / `resetInMs` when its representative window rolls. | Nothing. |
| `rejected` | The seat's last response was a 429 **that named an exhausted window**: `claim` says which (`five_hour`, `seven_day`, …) and the reading is at or past the 1.0 threshold — `util5h: 1.04` is 104% of the five-hour window, not 1%. `rejectedCount` / `lastRejectedAt` say the seat was tried — a 429 serves nothing, so `requestCount` does not move — and `resetInMs` says how long it stays parked. Requests route around it; it returns on its own when the window rolls. | Nothing — the window clears itself. If the reading surprises you (your usage page for that account says 0%), the token belongs to a different organization than the page you are looking at, or to the same organization as another seat: the reading is Anthropic's own, taken on that token. `dario accounts check <alias>` asks the seat directly. |
| `unknown` | No current observation: a seat that has served nothing yet, or a rejection whose window has rolled (`resetInMs: 0`) and that nothing has measured since. | Nothing; the next request measures it. |
| `auth-cooldown` | Upstream answered 401/403 or `invalid_grant`. `consecutiveAuthFailures` tells a blip (1) from a dead refresh token (a streak); the cool-down doubles with the streak, from 1 minute to 30. | A streak means re-grant the seat — `dario accounts remove` + `add`, or the admin login flow under the same alias. A new grant starts the seat fresh: no carried-over cool-down, rejection or identity. See [Refresh-token grant age](#refresh-token-grant-age) for the 28-day wall behind most streaks. |

**The weekly window has its own reset.** `reset7dAt` / `reset7dInMs` (`reset_7d_at` / `reset_7d_in_ms` on the admin API) are the seven-day reset held in the seat's current reading, from the `anthropic-ratelimit-unified-7d-reset` header. `resetAt` follows the representative claim, on most responses the five-hour one, so it is not necessarily the weekly reset; these two fields come from the dedicated weekly header only. Both are `null` when the reading holds no weekly reset, and `reset7dInMs` is `0` when the stated moment has passed. The reset and `util7d` are not always from the same response, so set them against each other only while `reset7dInMs` is above `0` and `util7d` is a figure the seat reported for that week. `GET /usage` makes that check and serves the weekly pace computed from the pair ([limits and pace](limits-and-pace.md)).

**A 429 that names no exhausted window is not a parking.** A rejection whose headers show no claim, or a claim with utilization nowhere near 1.0 (`5h 0%, 7d 0%, claim unknown`), is a refusal of some other kind — concurrency, an account-level lock, a monthly credit — and the `reset` it states is not this seat's window rolling. Until 6.0.39 the status code alone decided, and a seat on the fleet box was parked for 546 hours on exactly that reading. Such a seat now cools for the response's own `retry-after` (or one minute) and stays probeable; the log says so: `429 without an exhausted window (5h 0%, 7d 0%, claim unknown; stated reset in 546h 49m not honoured) — cooling 1m, seat stays probeable`.

**When every seat is parked.** A pool whose seats are all `rejected` inside live windows does not probe them again: dario answers the request itself with `429`, `retry-after` set to the earliest reset, `x-dario-upstream-rejection: pool_parked`, and nothing sent upstream. One log line marks the transition (`pool parked: all 6 seats are over their rate-limit windows, earliest resets in 21m`). Before 6.0.35 every such request re-probed the earliest-reset seat, so `rejectedCount` on that seat grew by one per request — a seat reading `rejected_count: 500` next to `request_count: 1` was that, not a seat that needed a re-login. With a `--pool-fallback` armed, the request goes to the fallback instead, as before.

**A seat parked on one family's bucket stays parked for it.** A seat parked on a per-model bucket counts for the families that bucket binds even after it has served another family since: an Opus `200` (or an Opus `429` that names no exhausted window) after a Fable credit `429` does not make it probeable for Fable again before the bucket resets.

**Spending extra usage while the pool is parked (dario#1282).** The parked answer is decided
from the seats' own rate-limit verdicts, before anything is sent. Disarming the overage-guard
does **not** change it: the guard is reactive — it reads the `representative-claim` on a
response that already came back — so the two knobs act at different moments and neither one
unlocks the other. If the account has extra usage and you want a request to reach it anyway,
pin the request to a seat:

```bash
curl -sS localhost:4000/v1/messages \
  -H 'content-type: application/json' \
  -H 'x-dario-account: <alias>' \
  -H "x-dario-admin-token: $DARIO_ADMIN_TOKEN" \
  -d '{"model":"claude-sonnet-5","max_tokens":16,"messages":[{"role":"user","content":"ping"}]}'
```

A pinned request is assigned its seat before the parked check runs, so it goes upstream and the
real status comes back — which is the only way to learn what Anthropic does with a request into a
spent window. Two consequences are worth knowing before you use it:

- **The guard will halt the proxy on the way back.** A response billing to anything other than the
  subscription halts dario by default, and every request after it — pinned or not — gets
  `503 dario_overage_guard`. Pair the pin with `--overage-behavior=warn` (or the guard off) or the
  answer costs you the proxy.
- **A successful pinned response un-parks that seat for everyone.** Its snapshot is replaced by the
  new response's, so the seat leaves `rejected` and ordinary traffic starts landing on it again
  until the next 429. The pin opens the door; it does not hold it open for one request only.

`--pool-fallback` is a different answer to the same situation: it keeps the gateway serving by
sending the request to another provider, which means it never spends Anthropic extra usage.

The proxy logs every parking as it happens, once per window: `rate limited (429) on account "spare": 5h 104%, 7d 25%, claim five_hour, resets in 37m — parked until the window rolls`. The re-probes the all-exhausted fallback makes of an already-parked seat are logged only under `-v`.

Claude Code 2.1.325 can do two things at a limit that dario does not: carry on at lower priority on the weekly limit, and finish a turn already in progress inside a grace zone. Both are announced in response headers (`anthropic-ratelimit-unified-slow-*` and `anthropic-ratelimit-unified-grace-*`). dario does not use either, and when a seat's response carries one the proxy says so once per seat and kind of signal: `account "main" sent usage-limit signals dario does not act on: slow-max-wait=1200, slow-offer=treatment, slow-retry-after=20`. Routing is unchanged; the line is there so you know the account is being offered one.

`dario accounts list --live` prints the same view from the running proxy — status with its countdown, the reading and its age, requests served and 429s answered, the organization, shared windows, grant age — where the plain `dario accounts list` only knows what is on disk.

## One subscription under two aliases

A pool of six is only six accounts if the six tokens belong to six accounts. Two aliases granted from the same account share one set of windows and one set of limits — the pool routes on real headroom either way, and the duplicate simply parks on the first 429 until the window rolls, but the operator should know.

dario knows it from the token itself. At grant time (`dario accounts add`, the admin login, the keychain import, the `login` back-fill) it reads the token's OAuth profile and records the **account uuid** — plus the masked email and the organization's tier fields — on the seat's record. A record written before this exists is filled in on its next token refresh.

- **`accountId`** / **`accountEmail`** — who the token is. Two seats with the same `accountId` are the same account, full stop.
- **`sameAccountAs`** (and `sharesWindowWith`, the same list under its original name) — the other aliases that are this account.
- **`organizationId`** — the `anthropic-organization-id` the seat's responses carry. Several accounts can share an organization (a Team) and still have their own windows: *organization* is not *account*.

Until 6.0.38, `sharesWindowWith` was **inferred**: two seats whose last readings named the same window (`claim@reset`) were called one subscription, on the assumption that independent windows never share a reset second. They do — Anthropic aligns the five-hour reset to a 20-minute grid, so a window has 15 possible reset seconds and a pool of 18 seats collides by pigeonhole. That inference told an operator seven independent colleagues were one subscription (dario#1263). It is gone; nothing is claimed that the token did not say.

Both facts are on `GET /accounts` (`distinctAccounts` — and `distinctWindows`, kept for readers of the older payload — count the accounts the pool really has), on `GET /admin/accounts` as `account_id` / `account_email` / `same_account_as`, in `dario accounts list --live`, and on the `Accounts` row of `dario doctor`. The proxy also says it once per pair at start-up: `seats "busy" and "twin" are the same account (ma***@example.com)`.

## Client identity: what a seat presents as

Every request carries `metadata.user_id` — a client identity (`device_id`, `account_uuid`) that Claude Code derives from its install, and that Anthropic ties the bearer token to. dario stores one per seat.

Before 6.0.39 every add path copied the **machine's** Claude Code identity into every alias when Claude Code was installed. On a machine running a pool of colleagues' tokens that meant eighteen different accounts all presenting one identity (dario#1244). Whether that alone changes what Anthropic counts is not established — it is hygiene, not a diagnosis — but a seat should present the account it belongs to.

Now a new alias takes the local Claude Code identity only when no other alias holds it, or when the holder is proven (same `accountId`) to be the same account; otherwise the alias gets its own, exactly as a machine without Claude Code always did. Existing seats are not rewritten behind your back. To see what each seat presents, and which seats share one identity across different accounts:

```
dario accounts identity                      # per-seat report
dario accounts identity --fresh <alias>...   # give these seats their own
dario accounts identity --fresh --all
```

The running proxy presents a rewritten identity on the seat's next request; no restart. `dario doctor` warns on the `Client identity` row when seats share one across different accounts.

## Consumers: who a request is for

One pool often serves several tools through one `DARIO_API_KEY`, and until now nothing said which traffic went where. A request can now name its consumer, and dario attributes and, optionally, paces by it:

- **A named key** (6.8): `dario keys create aider` mints a credential whose name is the consumer. Attribution rides the credential, so a header cannot overrule it, and the key can prefer a seat or be held to a model allowlist. The rest of this section applies to it unchanged. See [Named keys](./keys.md).
- **`x-dario-consumer: <name>`** — one printable token, up to 64 characters, no spaces. Set it per user in whatever fronts dario (LiteLLM's per-key headers, a reverse proxy, the client itself). This is the name the per-consumer cap keys on.
- **Without the header**, attribution falls back to a hash of the body's user id: the Anthropic `metadata.user_id` (Claude Code sends `user_<hash>_account_<uuid>_session_<uuid>`; the session part is dropped, so one person is one key across sessions) or the OpenAI `user` field. The key is `u_` plus twelve hex characters — no account id or raw user id becomes an analytics key. The fallback is attribution only: the body is parsed after the concurrency slot is taken, so only the header can pace.

Where it shows: `GET /analytics` gains `perConsumer` (requests, tokens, cache share, estimated cost, the seats the consumer landed on, last model) next to `perAccount`, and `lifetime.perConsumer` splits the ledger the same way (`dario usage --by-key`); every request log line and the `-v` usage line carry `consumer`; the TUI's Hits tab shows it on the selected request.

**Fairness.** `--max-concurrent-per-consumer=N` (`DARIO_MAX_CONCURRENT_PER_CONSUMER`) caps in-flight requests per named consumer. A consumer at the cap waits in the queue while slots are free for everyone else; when a slot frees, the first waiter whose consumer is under its cap is admitted, so one heavy user's backlog never holds up another user's next turn. Requests that name no consumer are never capped. Off by default — the plain `--max-concurrent` ceiling still applies to everyone together.

Every request carries a `billingBucket` field (`subscription` / `subscription_fallback` / `extra_usage` / `api` / `credits` / `unknown`) so you can see which bucket each request billed against and a `subscriptionPercent` headline number tells you at a glance whether dario is actually routing through your subscription or silently falling to API overage.

## Refresh-token grant age

A token refresh keeps the access token fresh. It does not move the wall on the refresh token: Anthropic expires the refresh-token family about **28 days after the original OAuth grant**, rotation or not. A seat that refreshed every 8h for four weeks still died with `invalid_grant "Refresh token expired"` 28d 10h after its grant (2026-09-05), and every request on it failed over silently.

dario records `grantedAt` on every grant (`dario login`, `dario accounts add`, the admin login flow), preserves it across refreshes, and ages it everywhere the pool is inspected:

```bash
dario accounts list        # "grant 12d old, ~16d to the ~28d wall" under each seat
dario doctor               # "Refresh grant" row: warn at 21d, fail at 26d, info when unknown
curl http://localhost:3456/accounts   # grantedAt, grantAgeDays, grantLevel, refreshWallAt, daysToWall per seat
curl http://localhost:3456/health     # refreshGrant: { level, oldestAgeDays, daysToWall, seats } (trusted callers)
```

The proxy also warns on stderr and sends an OS notification when a seat crosses `warn` or `urgent` (once per level, repeated daily while it stays there). A seat minted before this field existed, or imported from a Claude Code keychain, reports `unknown` — re-grant it to start the clock.

Re-grant a seat before the wall, or after its refresh token has died, with `dario accounts add <alias> --force-reauth`, or `dario login --force-reauth` for the `login` seat (which `accounts add` refuses: that seat is kept in step with `credentials.json`, which Claude Code's own login also feeds). `accounts add --force-reauth` runs the same sign-in as `add` (`--manual` works with it) and keeps the alias and the seat's client identity. The stored credentials are replaced only once the sign-in completes, and only by the same Claude account: a sign-in to another account is refused and the seat is left as it was. So is a sign-in whose profile could not be read, when the seat records its account; only a seat stored before dario recorded its account cannot be compared, and is not refused for it. Restart a running proxy to serve the seat on the new grant. Thresholds: `DARIO_REFRESH_GRANT_LIFETIME_DAYS` (28), `DARIO_REFRESH_GRANT_WARN_DAYS` (21), `DARIO_REFRESH_GRANT_URGENT_DAYS` (26).
