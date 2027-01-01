# Many seats, one endpoint

**Every dario is a pool.** A plain `dario login` is a pool of one; there is no separate mode to switch on. Hold more than one seat — a personal Max and a work Max, a couple of Pros, team seats — and the same `localhost:3456` routes every request to whichever seat has the most headroom, live, per request.

```bash
dario accounts add work
dario accounts add personal
dario proxy
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../.github/readme/tui-accounts-dark.svg">
  <img alt="The dario TUI Accounts tab: a table of pooled seats (work, personal, side) with token expiry, 5-hour and 7-day utilization, and status." src="../.github/readme/tui-accounts-light.svg" width="100%">
</picture>

Three things it does that a round-robin doesn't:

- **Per-model headroom routing.** Anthropic meters each model family separately: a `5h` bucket, a `7d` bucket and a per-model `7d_<family>` bucket. dario reads all of them off every response and routes each request by the bucket that governs it — an Opus call to the seat with Opus room, a Sonnet call to the seat with Sonnet room, independently. Plan tiers mix freely; dario cares about headroom, not tier.
- **Session stickiness.** Claude's prompt cache is scoped to `{account × cache key}`, so rotating a long conversation across seats on headroom alone re-pays cache-create every turn, a **5–10× token-cost multiplier** on the cached portion. dario pins each conversation to one seat (hashed from its first message, deterministic) for the life of the session and rebinds only when that seat is exhausted.
- **In-flight 429 failover.** A seat hits its wall mid-request and dario retries the *same request* against the next-best seat before your client ever sees an error. The sticky binding follows, so the next turn doesn't re-select the cold one. A seat parked on a 429 rejoins the pool on its own when its window resets.

<img src="../.github/readme/pool.jpg" alt="Three pooled seats, work, personal and side, each with a headroom bar. dario routes the request to the seat with the most headroom." width="100%">

## ChatGPT seats

ChatGPT plans added with `dario codex add <alias>` pool the same way. The Codex backend states a seat's utilisation on every answer (`x-codex-primary-used-percent`, `-window-minutes`, `-reset-at`, and the same for the secondary window: the family the Codex CLI itself parses), so dario reads it off each response and places new conversations by the same `--pool-strategy` and floor as the Claude pool. A seat nothing has asked yet is read once from `/backend-api/wham/usage`, which spends no model call, and an idle seat is re-read at most every `DARIO_CODEX_USAGE_POLL_MS` (30 min). The same read reports the account's one-time rate-limit resets, which an answer never carries, so a serving seat is read there as often for those counts alone (see [admin API](admin-api.md)). A conversation has a bound seat because the Codex prompt cache is scoped to the serving account; a seat that declines is cooled and skipped whatever its last reading said, and the request fails over mid-flight. Which windows a seat has depends on the plan: a Plus or Pro seat carries a short window and a weekly one, a Pro Lite seat a single weekly window.

dario checks the configured ChatGPT seats' model lists before routing an unprefixed model. A listed model stays on the subscription even when its seat is cooling or cannot refresh. Without a usable match or configured fallback, the request gets that seat's cooldown or credential error. The default provider rules apply when no list names the model. If usable credentials have never returned a list and the initial read fails, an unprefixed GPT request gets a local 503 until the next catalog check. A seat with no list and credentials that cannot load is skipped and logged. An explicit provider prefix takes precedence.

For a new conversation, dario prefers a seat that lists the model exactly, then one that lists the base model if the client included an effort suffix. A seat that cannot refresh gives way to a usable match. The selected seat's list decides whether the suffix is a literal part of the model name or names the effort. On native Responses requests, a separate `reasoning.effort` does not change the model name. `DARIO_CODEX_ACCOUNT` keeps the seat pinned. A model that only a peer lists returns 400 when the pinned seat's catalog is known. If the pinned catalog is unavailable, the request returns 503.

Catalog discovery reads cold or expired lists from every eligible login, including cooling seats. A failed read uses the last successful list for that sign-in, even if expired. Once the preferred seat is ready and lists the exact model, other catalog reads can finish in the background, one read per seat and sign-in. Discovery creates no binding or hold. Inference normally skips a cooling seat. A pinned seat can still answer for itself, as can a sole seat when no provider fallback applies. If an authentication refresh encounters a replacement login, dario stops before sending the model request again. If changing sign-ins or bindings invalidate three routing attempts in a row, dario answers 503 with `Retry-After: 1`.

The strategy orders seats with the same model fit. Under the headroom strategies, a new conversation can go to a less busy seat above the headroom floor whose fresh model list matches the routed seat's list. Busy includes in-flight requests and requests given the seat that have not yet started forwarding. `fill-first` and `expiring-first` keep the strategy's pick regardless of load. A conversation is bound when it selects a ChatGPT seat for inference. It stays bound to that seat while the seat can serve its model, including when a newly discovered peer lists a literal name that the bound seat serves through an effort suffix. Asking for a model only another seat lists can move the binding. A `/v1/responses` request that names `previous_response_id` or does not set `store: false` keeps its own binding and is never placed by load. The same holds when a ChatGPT seat is picked to finish that request after a Claude stream dies. If a seat chosen by load cannot refresh, or goes below the headroom floor while its credentials load, dario uses the seat the request was routed on.

Under the headroom strategies, a bound stateless conversation can borrow a seat by default once its own seat has four open forwards or pending assignments. The peer must have the same fresh model list, be above the headroom floor and remain strictly less busy after taking the assignment. Strategy order breaks ties between peers. The binding stays on the original seat, but the borrowed turn runs without that conversation's warm prompt cache, so it can use more of the plan's quota. Two aliases known to name the same ChatGPT account do not share turns this way. A qualified peer can still serve if the bound seat starts cooling while the peer's credentials load. If the peer stops qualifying before the turn is sent, the turn goes back to the bound seat, or through ordinary failover when that seat is cooling. Set `DARIO_CODEX_MAX_INFLIGHT_PER_SEAT=0` to disable borrowing, or set another whole-number threshold. Pins, requests on the seat their [named key prefers](keys.md#a-preferred-chatgpt-seat), stored threads, stream resumes and native Responses turns that carry account-bound data or request encrypted reasoning keep their existing placement.

After a 429 on a stateless request, dario can retry the requested name on a seat that lists its base model and use the suffix as effort. It checks the peer's own list and the request key's allowlist before forwarding, including when the peer's list is cold. A peer that cannot refresh gives way to the next eligible seat. Retried seats stop on an authentication refusal.

When a ChatGPT seat returns a Responses ID, dario remembers the last 2,000 IDs in that proxy process. The ID of a request sent with `store: false` is not kept. A known follow-up, under the key that opened it, uses the same seat. Signing that seat in again as the same ChatGPT account and user keeps its threads; another account or user under the same alias cannot continue them. When the seat's ID token does not name both the account and the user, the follow-up continues only while the seat holds the same stored credentials and is the pin or the only seat. An explicit provider prefix on the request still selects that provider's route. When the ID is unknown and the request routes to ChatGPT, dario can forward it only to the seat named by an explicit pin or to the only configured seat. This includes IDs created before a proxy restart or on a different instance. For unknown IDs the proxy has no record of which named key opened the response. Recovery through a pin or a single seat relies on the ChatGPT login for access control. A ChatGPT follow-up is never retried on another seat or provider.

`dario codex list --live` and `GET /codex` show each seat's used %, window and reset time, and its headroom:

```
    fleet                ok
                         token expires in 5523m, 214 requests served
                         usage: 6% of 7d, resets in 6d 22h — 94% headroom (from its last answer)
```

### Pausing a ChatGPT seat

```bash
dario codex pause <alias>
dario codex resume <alias>
```

A paused seat gets no new request: not for a new conversation, not for one that was on it, not on failover, and not through `DARIO_CODEX_ACCOUNT`. A request already being served finishes, and one picked for the seat just before the pause is not sent to it. The seat's sign-in, alias and usage history stay, and the pause holds until you resume it, also after a restart. A running proxy sees both commands on its next request, and the admin API has the same two ([admin-api.md](admin-api.md)). `dario codex list`, `GET /codex`, `GET /usage` and the dashboard show the seat as `paused`.

- A conversation that moves off a paused seat stays where it went. A follow-up by `previous_response_id` cannot move, so it is refused until the seat is resumed.
- When a request is routed, a paused seat counts as not stored. A model that only paused seats list, or any GPT model while every seat is paused, goes where it would go with those seats removed: to an OpenAI API backend if one is configured, which bills it.
- dario still reads a paused seat's usage now and then (a read of its limits, no model call), so its numbers stay current.
- dario renews a ChatGPT sign-in when a request needs it, so a paused seat's is renewed by the first request after you resume it.

Earlier releases placed ChatGPT conversations fill-first in alias order with cool-down eviction only, on the belief that the backend reported nothing before a 429, so a second seat served nothing until the first one declined.

`--pool-strategy=fill-first` concentrates new conversations on one seat until it drains, for primary/backup setups; `--pool-strategy=expiring-first` fills in order of each seat's 7-day reset, soonest first, so capacity that expires soonest is spent first. `--pool-headroom-floor=5%` (env `DARIO_POOL_HEADROOM_FLOOR`, config `pool.headroomFloor`) moves the line at which a seat counts as drained: a sticky session rebinds off it and new conversations skip it once its headroom is at or below the floor, so a seat that answers with API errors in its last percent is left alone before the 429, not at it. Setting the floor explicitly makes it a hard stop, unless the floor mode below is `soft`; the implicit 2% default remains a routing preference and still serves the least-drained seat when it is the only choice. A hard-parked pool answers 429 locally with `retry-after` at the earliest known reset; a reading with no reset stays probeable so stale utilization cannot park a seat forever. Refresh tokens expire about 28 days after the original grant regardless of rotation, so every seat's grant age is tracked and surfaced in `dario accounts list`, `dario doctor` and `GET /accounts` before it becomes a silent outage. Provision over HTTP with the headless [admin API](admin-api.md); pin one request to one seat with `dario accounts check <alias>` (admin API required: `DARIO_ADMIN=1` and a `DARIO_ADMIN_TOKEN`). Internals and the live `/accounts` + `/analytics` endpoints: [multi-account-pool.md](multi-account-pool.md); covered end-to-end by [`test/pool-e2e.mjs`](../test/pool-e2e.mjs).

Use `--pool-headroom-floor-5h` and `--pool-headroom-floor-7d` to override the shared floor for either window. For example, `--pool-headroom-floor=10% --pool-headroom-floor-7d=20%` leaves a Claude seat alone at 90% used over five hours or 80% used over seven days. The 7d floor also applies to weekly per-model buckets. For each window, the CLI flag takes precedence over `DARIO_POOL_HEADROOM_FLOOR_5H` or `DARIO_POOL_HEADROOM_FLOOR_7D`, which takes precedence over `pool.headroomFloor5h` or `pool.headroomFloor7d` in the config. A window without an override inherits the shared floor, including its 2% default. A valid explicit floor makes both Claude thresholds hard stops, unless the floor mode is `soft`. Values are ratios or percentages between 2% and 50%. An invalid flag stops startup. An invalid numeric or nonempty string override from env or config warns and falls back to the shared floor. An empty env value sets no override and also hides the config value for that window, so the window uses the shared floor. Config values of other types are treated as unset.

For ChatGPT seats, the thresholds affect the order for new conversations and failover. The reported window duration determines the override. Unrecognized or missing durations use the shared floor. Below-floor seats remain fallback candidates.

`--pool-headroom-floor-mode=soft|hard` (env `DARIO_POOL_HEADROOM_FLOOR_MODE`, config `pool.headroomFloorMode`) sets whether seats stop at the floor, Claude and ChatGPT seats alike. Unset, an explicitly set Claude floor is a hard stop, the implicit 2% is a preference, and ChatGPT seats use the floor for order only, as above. An invalid flag value stops startup; an invalid env value warns and leaves the mode unset; a config value other than `soft` or `hard` is treated as unset.

With `soft`, an explicit Claude floor works as a hard one while any seat is above it: new conversations, failover, a key's preferred seat and a sticky session that has to move all take a seat above it first, and a sticky session leaves a seat at it. When no seat is above it, a request goes to the seat with the most headroom left (counted by plan under `headroom-by-plan`) instead of being answered 429.

With `hard`, Claude seats stop at the floor even when it is the implicit 2%, and ChatGPT seats stop at the floor too, the default 2% included, so the rest of each window is left for use outside dario. A ChatGPT seat at or under its floor is then treated as cooling: a conversation bound to it moves to another seat, failover and a pinned or sole seat pass over it, and a `previous_response_id` follow-up it issued is answered 429. When every seat is held, a GPT request is handled as when every seat is cooling: with nothing else configured to take it, it is answered 429 with `retry-after` and nothing is sent. The hold ends when the windows holding the seat reset, or when a later reading shows it above the floor. An idle seat is re-read every `DARIO_CODEX_USAGE_POLL_MS` unless its sign-in is due for a refresh. A held seat is sent no request, but its sign-in is still refreshed when a GPT request has dario read the seat's model list again, and the poll then reads it. Until then a held seat waits for its window's reset time, and a window with no stated reset time keeps it held. A request already given the seat finishes there. Listings show a held seat as `cooling`. `GET /status` reports `headroomFloor5h` and `headroomFloor7d` alongside the shared `headroomFloor` when a Claude pool is loaded.

## One key per tool

One dario usually serves several tools and scripts through one `DARIO_API_KEY`, and nothing says which traffic is which except a header any client can set. Since 6.8 a **named key** ties attribution to the credential:

```bash
dario keys create aider
dario keys create zed --seat=work-max --models=claude-sonnet-5,claude-haiku*
```

Since 6.10 a key can carry a **daily budget** (`--budget=5/day` for $5, `--budget-tokens=2M/day`), read from the ledger, refused with a `429` and a `retry-after` at UTC midnight, with the headroom on every response as `x-dario-budget-*` headers ([details](keys.md#budgets)). The secret is printed once and only its hash is kept, in `~/.dario/keys.json`. The request authenticated with aider's key *is* aider's in `/analytics`, in the ledger (`dario usage --by-key`) and on every log line; a key can prefer one pool seat, Claude or ChatGPT (taken while it has headroom, normal routing otherwise, so that tool's conversations ride the seat you chose for it) and can be held to a model allowlist (`403` before anything goes upstream, in either wire shape). The running proxy picks up a created, rotated or revoked key on its next request; the root `DARIO_API_KEY` keeps working beside them; `/admin/keys` does the same over HTTP. Details: [keys.md](keys.md).

## Watch it happen

Type `dario` with no arguments for a full-screen control panel: live request stream, per-model burn rate, rate-limit utilization per seat, billing-bucket breakdown, and an in-place config editor that writes `~/.dario/config.json`. Pure ANSI, zero new runtime deps. <kbd>Tab</kbd> moves between tabs, <kbd>r</kbd> refreshes, <kbd>R</kbd> resumes a halted overage guard, <kbd>q</kbd> quits.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../.github/readme/tui-analytics-dark.svg">
  <img alt="The dario TUI Analytics tab: requests per minute, tokens in and out, thinking tokens, average latency, subscription percentage, the lifetime API-equivalent spend from the ledger, a per-model bar chart, per-account rate-limit bars for the 5-hour and 7-day windows, and a billing breakdown." src="../.github/readme/tui-analytics-light.svg" width="100%">
</picture>

<sub>Both screenshots are rendered from the real TUI against a fixture proxy by <a href="../scripts/readme/tui.mjs"><code>scripts/readme/tui.mjs</code></a>, so a layout change shows up here instead of rotting a mock-up. The numbers are illustrative; the pixels are not.</sub>

## What it would have cost

The rolling window forgets on every restart; the **ledger** does not. Since 6.6 dario keeps one small row per day, per model, per billing bucket in `~/.dario/ledger.json` — request counts and the four token buckets, and a cost only for an API-key backend — and prices the plans' rows at read time from the published API rate cards (Anthropic's, and OpenAI's for the ChatGPT leg), so a pricing correction reprices history instead of freezing the old number in. `dario usage` opens with it, `/analytics` carries it as `lifetime`, the TUI shows it as **API-equivalent**, and it reads from the file when the proxy is down:

```
  API-equivalent spend (since 2026-09-11, 3 days, 1,515 requests):
    $413 would have been billed on the metered API — covered by subscriptions
      Claude       $388   1,204 reqs   (Opus 5 $301 · Sonnet 5 $86.68)
      ChatGPT    $24.75     311 reqs   (gpt-5.6-terra $24.75)
    Today $48.20 · Last 7d $413 · Last 30d $413
    Thinking: 2.1M of 3.4M output tokens (62%) · $156 of the number above
```

The `Thinking:` line is the share of output tokens that were the model's reasoning, read from the usage block upstream returns (Claude's `output_tokens_details.thinking_tokens`, and on the ChatGPT-subscription engine `output_tokens_details.reasoning_tokens`, both counted inside output), and what that reasoning would have cost at each model's output rate. It is the first number to look at when a bill surprises you: a reasoning model at its default effort can spend most of its output thinking on work that did not need it, and `output_config.effort` (or a `:low` model-name suffix, see [configuration](configuration.md#per-request-effort-by-model-name)) is a cheaper fix than a smaller model. `dario usage --by-key` shows the share per key, so the lane that is thinking the most is one line away.

Only served requests count. Traffic that was metered anyway — an [API-key backend](routing.md#what-a-backend-costs), an API key upstream, or Anthropic's paid `extra_usage` overage — is kept in its own column and reported as spent, not saved. `dario usage --card` writes the headline as a 640×320 SVG you can drop in a README or a post, and `--donut` writes the same number as three rings — by model, by key, subscription vs metered; `--no-ledger` / `DARIO_LEDGER=0` turns the file off, `DARIO_LEDGER_PATH` moves it, and `GET /analytics/ledger` is the per-day table behind the number. Details: [api-equivalent-spend.md](api-equivalent-spend.md).

A request served on a Max plan's API credits (the `credits:<model>` rung of the failover chain, key in `DARIO_CREDITS_API_KEY`, [failover](two-plans.md#failover-between-subscriptions)) is counted as spent the same way in the ledger; `/analytics`, `/metrics` and the dashboard show it under its own bucket, `credits`.

**Scrape it, or open it.** `GET /metrics` is the same state as Prometheus text exposition — window, seats, models, consumers, queue, latency quantiles, burn rates, ledger — so Grafana reads dario like anything else. Since 6.9 every request also carries its **timing split**: queue wait, governor sleep, the provider's time to first byte, the provider's total, and what is left — dario's own overhead — as `x-dario-*-ms` response headers on the request itself, as `window.timing` on `/analytics`, and as five more `/metrics` families, so "was that Anthropic or the proxy?" is a `curl -i` away ([details](analytics.md#the-timing-split)). `GET /analytics/ui` is a self-contained dashboard page with the headline, the rings and the tables, refreshing every minute. Both sit behind the same gate as `/analytics`; `--analytics-token` (env `DARIO_ANALYTICS_TOKEN`) adds a **read-only** credential accepted on those paths and nowhere else, so a scraper or a browser can hold the numbers without holding request rights. Families and the gate: [analytics.md](analytics.md).

---

[← README](../README.md) · [all reference docs](../README.md#reference)
