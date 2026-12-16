# Headless admin API

An opt-in HTTP control plane for managing dario's account pool without console
access: provision the first account on an empty proxy, add or remove accounts
later, and read live per-account status — all over HTTP, with no `dario login`,
no TTY, and no restart. Built for the deployments where a console is the
awkward part: Docker, Kubernetes, a Raspberry Pi in a closet, a VPS you'd
rather not SSH into.

Requires dario **v4.8.111+** (the `/status` / `/health` behavior described
below is accurate as of **v4.8.117**).

## Enabling it

```bash
DARIO_ADMIN=1 DARIO_ADMIN_TOKEN=<long-random-string> dario proxy
```

| Variable | Purpose |
|---|---|
| `DARIO_ADMIN=1` | Mounts the API at `/admin/*`. Off by default — the endpoints don't exist otherwise. |
| `DARIO_ADMIN_TOKEN` | Bearer token for every admin call. Falls back to `DARIO_API_KEY` if unset. |
| `DARIO_ADMIN_RATE_LIMIT=off` | Disables the built-in rate limiting (see below). Leave on. |

Two deliberate security properties:

- **Auth is always required, even on loopback.** These endpoints add and remove
  OAuth credentials; the localhost trust shortcut the proxy key allows for LLM
  routes does not apply here.
- **Enabled-but-tokenless fails closed.** `DARIO_ADMIN=1` with neither
  `DARIO_ADMIN_TOKEN` nor `DARIO_API_KEY` set returns `403` with a message
  telling you to set the token — account control is never left open.

Admin mode also changes one startup behavior: the proxy **starts with zero
accounts** instead of exiting `Not authenticated`. Until an account exists,
LLM requests return a truthful `503 { "error": "No account configured" }` with
a hint pointing at `POST /admin/login/start`.

## Zero to serving, over HTTP only

The login flow mirrors `dario accounts add --manual` (PKCE + manual code
paste), split into two calls:

```bash
ADMIN='authorization: Bearer <your DARIO_ADMIN_TOKEN>'
BASE=http://127.0.0.1:3456

# 1. Start a login. Alias is optional — omit it and a non-colliding
#    default (account-1, account-2, …) is generated and returned.
curl -s -X POST -H "$ADMIN" "$BASE/admin/login/start" -d '{"alias":"main"}'
# -> { "alias": "main",
#      "authorize_url": "https://claude.ai/oauth/authorize?...",
#      "expires_at": "...",
#      "instructions": "Open authorize_url, approve, then POST ... to /admin/login/complete." }

# 2. Open authorize_url in any browser on any machine, approve, and copy the
#    code Anthropic displays. Paste it back ("code#state" or bare code both work):
curl -s -X POST -H "$ADMIN" "$BASE/admin/login/complete" \
  -d '{"alias":"main","code":"<pasted code>"}'
# -> { "alias": "main", "status": "added", "expires_at": "..." }
```

**The account is routable the moment the `200` lands.** `login/complete` (and
account removal) hot-reload the live pool from disk before responding — no
proxy restart, superseding the "takes effect on next restart" behavior of
early builds. The model catalog also refetches immediately with the new
account's credentials, so `/v1/models` upgrades from the baked list without
waiting out a retry window.

Pending-login mechanics, for scripting against it:

- A pending login lives **10 minutes** and is **single-use** — `/complete`
  consumes it whether or not the token exchange succeeds.
- **One pending login per alias**; a second `/start` for the same alias
  replaces the first.
- If the pasted blob carries a `state` and it doesn't match the pending
  login's, `/complete` refuses (`400 state mismatch`) — the code came from a
  different login attempt.
- An expired or unknown alias gets `410` — start a new login.
- The PKCE verifier and state never touch disk and are never returned to the
  client. With `--pool-shared-accounts` on they are also held by the shared
  service until the login completes, is replaced or lapses; see below.

## Endpoint reference

All endpoints accept the token as `authorization: Bearer <token>` or
`x-api-key: <token>`.

| Method + path | Body | Returns |
|---|---|---|
| `POST /admin/login/start` | `{ "alias"?: string }` | `{ alias, authorize_url, expires_at, instructions }` |
| `POST /admin/login/start-needed` | `{ "threshold"?: number }` | `{ started: [...], count, truncated? }` |
| `POST /admin/login/complete` | `{ "alias": string, "code": string }` | `{ alias, status: "added", expires_at }` |
| `POST /admin/login/complete` (batch) | `{ "items": [{ "alias", "code" }, ...] }` | `{ results: [...], count, truncated? }` |
| `GET /admin/accounts` | — | `{ accounts: [...], count }` |
| `DELETE /admin/accounts/<alias>` | — | `{ alias, removed }` (`404` if no such alias) |
| `GET /admin/keys` | — | `{ keys: [...], count, path }` — every named key, hashes excluded (v6.8) |
| `POST /admin/keys` | `{ "name": string, "seat"?: string, "models"?: string[] \| "a,b", "expires"?: "30d" \| ISO, "effort"?: "low" \| "medium" \| "high" \| "xhigh" \| "max", "claude_code_only"?: boolean }` | `201 { key, secret }`, the secret shown once; `409` if the name exists |
| `POST /admin/keys/<name>/rotate` | — | `{ key, secret }` — a new secret, the old one dead at once (`404` if unknown) |
| `POST /admin/keys/<name>/effort` | `{ "effort": "low" \| "medium" \| "high" \| "xhigh" \| "max" \| null }` | `{ key }` (`404` if unknown); null or absent clears the default |
| `DELETE /admin/keys/<name>` | — | `{ name, revoked }` — refused from now on, kept in the list (`404` if unknown) |

The three `/admin/keys` mutations edit the same `~/.dario/keys.json` that
`dario keys` does, through the store the running proxy authenticates from,
so a key minted here works on the next request. With named keys off
(`--no-keys` / `DARIO_KEYS=0`) the routes answer `404`. What a key carries
and where it shows: [keys.md](./keys.md).

`GET /admin/accounts` is the monitoring surface: each entry carries the
persisted metadata (`alias`, `scopes`, `expires_in_ms`, the grant-age fields)
**plus live pool status whenever pool mode is active** — `util5h` / `util7d`
utilization (`has_5h_window` is `false` on a seat with no five-hour window)
with `last_observed_at` / `util_age_ms` (how old that reading is;
it does not tick while a seat is parked), `reset_at` / `reset_in_ms` (when
the window it was measured against rolls — for a `rejected` seat, when the
rejection lifts), `reset_7d_at` / `reset_7d_in_ms` (the seven-day reset
held in the seat's current reading, `null` when it holds none), representative `claim` (e.g. `five_hour`), routing
`status`, `request_count` (requests served), `rejected_count` /
`last_rejected_at` (429s answered — a 429 serves nothing, so it is not a
request), `organization_id` (the organization the token belongs to, learned
from its responses and written to the record with its next refresh), `account_id` / `account_email` (who the token is, from its OAuth profile at grant time; the email masked), `same_account_as` (aliases that are the same account — one subscription under several aliases; `shares_window_with` is the same list under its older name, see [One subscription under two aliases](./multi-account-pool.md#one-subscription-under-two-aliases)), `rate_limit_tier` / `seat_tier` when the profile stated them,
and `consecutive_auth_failures`. What each `status` means and what
to do about it: [Reading a seat's `status`](./multi-account-pool.md#reading-a-seats-status).
It's the admin-token-gated equivalent of the proxy-key-gated `GET /accounts`
pool view; a headless operator needs only the admin token to watch headroom.
Completing a login for an alias that is already in the pool re-grants it: the
seat starts fresh — no carried-over rejection, cool-down or identity.

With `--pool-shared-accounts` on (see
[Sharing the account list](./multi-instance.md#sharing-the-account-list)), a
login or removal made here is published to the shared registry at once, and
every other instance takes it on its next sync, within 15 seconds. Provisioning
one instance this way provisions them all, and a new replica starts with the
accounts already in the registry. `GET /accounts` then carries a
`sharedAccounts` block with the sync's state.

**Behind a load balancer, `/start` and `/complete` can land on different
instances.** With the same switch on, a pending login is published to the shared
service too, for both Claude and ChatGPT logins, and `/complete` reads it from
there. The mechanics above hold fleet-wide: 10 minutes, single-use (of two
instances completing at once, one gets `200` and the other `410`; a
`/start` that replaces the login in between leaves the new one for its own
paste), one per alias, at most 64 per engine. A generated default alias skips
one pending on another instance, and the service creates it only if no live
login holds it, so two instances starting at once get different aliases (if
all 8 candidates it tries are taken it answers `409`). If the service does not answer when a login starts, it is
kept on that instance only and logged (never the verifier or state); a
`/complete` that lands elsewhere gets the usual `410`, so retry it through
the instance that started it or start again. A login completes once: a retry
after it gets `410` too, wherever it lands. The instance that completes a ChatGPT
login publishes the seat, and the others have it within a sync. An instance that
already holds a seat under the alias refuses with `409`, without consuming the
login, so `DELETE /admin/codex/accounts/<alias>` first to replace one. With the switch off, pending logins stay in the process that started
them, so send `/start` and `/complete` to the same instance.

## Pinning a request to one seat

`x-dario-account: <alias>` on `POST /v1/messages` (or `/v1/chat/completions`) routes that one request to the named pool account with **no failover**: no headroom selection, no sticky rebinding, no peer retry on 401/429, no Codex leg. The upstream status comes back as-is. It is the primitive behind `dario accounts check <alias>` — the answer to "does this seat serve Sonnet right now?" without copying a credential anywhere or restarting anything.

The header is gated on the admin API: the request must also carry `x-dario-admin-token: <DARIO_ADMIN_TOKEN>` (the proxy API key still applies as usual). With the admin API off, or the token missing or wrong, the request is refused with 403 rather than served unpinned — a probe that silently became a normal request would call the wrong seat healthy. An unknown alias is 404; a malformed one is 400. In upstream API-key mode (`ANTHROPIC_UPSTREAM_API_KEY`) the pool is bypassed entirely, so a pin is refused with 409 rather than quietly served by the key. A request that routes to another provider (a Codex-named model, or an OpenAI backend) is refused with 409 for the same reason: the pin names a Claude pool seat, and answering from another leg would report the wrong thing healthy.

```bash
curl -s http://localhost:3456/v1/messages \
  -H "authorization: Bearer $DARIO_API_KEY" \
  -H "x-dario-account: spare" -H "x-dario-admin-token: $DARIO_ADMIN_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"model":"claude-sonnet-5","max_tokens":8,"messages":[{"role":"user","content":"PONG"}]}'
```

## Bulk re-auth, in one round-trip

For a pool with several accounts, the round-trip of "notice one's broken,
`/start` it, `/complete` it" per account doesn't scale. Two endpoints collapse
that:

```bash
# 1. One call: every account that's actually stuck, each with a ready link.
curl -s -X POST -H "$ADMIN" "$BASE/admin/login/start-needed"
# -> { "started": [
#      { "alias": "acct-3", "authorize_url": "...", "expires_at": "...",
#        "consecutive_auth_failures": 5 },
#      { "alias": "acct-7", "authorize_url": "...", "expires_at": "...",
#        "consecutive_auth_failures": 12 }
#    ], "count": 2 }

# 2. Open each authorize_url, collect each code, complete them all in one call.
curl -s -X POST -H "$ADMIN" "$BASE/admin/login/complete" -d '{
  "items": [
    { "alias": "acct-3", "code": "<code from acct-3'"'"'s authorize_url>" },
    { "alias": "acct-7", "code": "<code from acct-7'"'"'s authorize_url>" }
  ]
}'
# -> { "results": [
#      { "alias": "acct-3", "status": "added", "expires_at": "..." },
#      { "alias": "acct-7", "status": "added", "expires_at": "..." }
#    ], "count": 2 }
```

**Why a threshold, not "any account currently cooling down."** A single
upstream 401 already puts an account into a 60-second cool-down
(`status: "auth-cooldown"` — see [multi-account-pool.md](./multi-account-pool.md)),
and that looks identical, field-for-field, to an account whose refresh token
is permanently dead. The only thing that actually separates a passing blip
from a genuinely stuck account is `consecutive_auth_failures` climbing over
several failed retries — `/admin/login/start-needed` filters on that count
(default floor: 3, roughly "failed, waited, failed again, waited longer,
failed a third time" — a few minutes of sustained failure, past what one bad
request produces), not the raw cool-down flag. Pass `{ "threshold": 1 }` to
be more aggressive, or a higher number to wait for a longer failure streak
before it's worth an operator's attention.

**No pool, no signal.** `consecutive_auth_failures` only exists once pool
mode is active (see the `poolStatus` note above); `start-needed` returns an
empty `started: []` outside pool mode rather than guessing.

**Rate limiting is per account acted on, not per HTTP call.** Both bulk
endpoints draw from the same mutation bucket as every other admin mutation —
starting or completing 10 accounts in one request costs the same 10 tokens
as 10 separate calls would. If the bucket runs dry partway through, the
response carries `truncated: true` and whatever succeeded before that point;
re-issue the same call (already-completed aliases won't be re-started —
`start-needed` only lists accounts still above the threshold) to pick up the
rest once the bucket refills.

**Batch `/complete` reports per-item, not all-or-nothing.** A bad or expired
code in one item doesn't fail the others — `results[i]` carries its own
`status: "added" | "error"`, mirroring what a solo `/complete` call for that
alias would have returned. The single-object form (`{ "alias", "code" }`,
no `items` wrapper) is unchanged and still returns the flat
`{ alias, status, expires_at }` shape.

**Not what idea 3 in #913 asked for, and doesn't need to be.** The
`redirect_uri` in `authorize_url` is Anthropic's own hosted
`https://platform.claude.com/oauth/code/callback` page, not anything dario
serves — open it in any browser on any machine, exactly as the zero-to-serving
walkthrough above already does. There's no dario-hosted callback in this flow
for a `DARIO_DOMAIN`/`DARIO_CALLBACK` variable to redirect.

## What the generic surfaces report (v4.8.117+)

`/status` and `/health` derive from the live pool whenever pool mode is
active, so they track the admin lifecycle truthfully:

| Stage | `/status` | `/health` |
|---|---|---|
| Started empty (`DARIO_ADMIN=1`, no accounts) | `authenticated:false`, `status:"none"`, hint: add one via `POST /admin/login/start` | **503** `degraded` — correct: every LLM call 503s until an account exists |
| ≥1 account added | `authenticated:true`, `status:"healthy"`, `mode:"pool"`, `accounts:N`, earliest token expiry | **200** `ok` — docker healthchecks and `depends_on: service_healthy` pass |
| All accounts in auth-cooldown (upstream 401s) | `status:"broken"`, `authenticated:false` | **503** `degraded` — the next request would fail |

If you're wiring a container healthcheck against a proxy that starts empty,
expect it to report unhealthy until the first account is provisioned — that's
the API telling you the truth, not a bug. Gate your bootstrap job on the
container being *up* (TCP/HTTP response), not *healthy*.

## Audit trail

Every mutation (`login_start`, `login_complete`, `account_remove`,
`key_create`, `key_rotate`, `key_revoke`) and every auth reject or throttle
is logged with the action, target alias or key name, outcome, HTTP status,
and client address — to the console always (so `docker logs` / journald has
the trail with zero setup), and as a structured `event: "admin.<action>"`
line when `--log-file` / `DARIO_LOG_FILE` is set. Secrets never reach the
audit sink; a key event carries the key's name, never its secret.

## Rate limiting

Two global token buckets (per proxy, not per-IP — the surface is
loopback-default, so per-IP keying buys nothing), applied **after** auth for
mutations and **to failed auth attempts** separately:

- **Failed auth**: 10 burst, then 1 per 2s — a wrong-token flood is slowed,
  not answered at full speed.
- **Mutations** (`login/start`, `login/complete`, account removal, key
  create / rotate / revoke): 30 burst, then 1 per 1s.

Over the limit returns `429` with a `Retry-After` header, and the throttle
itself is audited (`rate_limited`). Reads (`GET /admin/accounts`,
`GET /admin/keys`) and successful auth are never throttled. `DARIO_ADMIN_RATE_LIMIT=off` disables
both buckets; the defaults are generous for a human plus scripts and only
bite runaway callers.

## Relationship to the CLI

The admin API and `dario accounts add/remove/list` manage the same on-disk
store (`~/.dario/accounts/`) and can be mixed freely. Pool mode activates at
**one** account, so a single `login/start`/`complete` round-trip on a fresh
box yields a serving proxy — `dario login` remains the single-default-account
one-liner for interactive setups and is never required on the admin path. See
[`docs/multi-account-pool.md`](./multi-account-pool.md) for how the pool
routes, and [`docs/docker.md`](./docker.md) for the container deployment this
API was built for.

## A ChatGPT (altman) seat, headless

The same flow for a ChatGPT Plus/Pro seat, for a proxy that never sees a terminal — a k8s pod, a CI runner (dario#1009). `dario add altman` needs someone at a prompt; these four do not. The browser lands on a `localhost` page that does not load, which is expected: the whole address bar of that page is the code.

| Method + path | Body | Returns |
|---|---|---|
| `POST /admin/codex/login/start` | `{ "alias"?: string, "reauth"?: true }` | `{ alias, authorize_url, expires_at, instructions }` — default alias `altman-1`, `altman-2`, … ; `409` if the alias already holds a seat, unless `reauth`; with `reauth`, `404` if it holds none |
| `POST /admin/codex/login/complete` | `{ "alias": string, "code": string }` — the redirect URL, or the bare code | `{ alias, status: "added", expires_at }`, or `status: "reauthenticated"` for a login started with `reauth` |
| `GET /admin/codex/accounts[?refresh=1]` | — | `{ accounts: [{ alias, expiresAt, needsRefresh, status, cooldownRemainingMs, lastRefreshError, refreshRetryInMs, usage }], count }`. A paused seat reads `paused`, whatever else is known of it. A seat whose token refresh was refused reads `refresh-failed`, with the refusal in `lastRefreshError`, until a refresh succeeds, newer credentials are stored for it or the backend accepts a request sent with those credentials or newer ones; `refreshRetryInMs` is how long dario still waits before it asks the token endpoint again, and `0` once it may ask again. `usage` is the seat's latest utilisation (`headroom` 0–1, `windows[]` with `usedPercent`, `windowMinutes`, `resetAt`, and `source`: `headers` or `usage-endpoint`), or `null` before its first answer or read, or after a reset whose effect could not be read back. With `?refresh=1` dario first tries a read of each seat's usage and reset counts from ChatGPT (a read: no model call, no reset used); the answer then carries `refresh`, each seat in the answer mapped to one status. Only `read` says that seat's usage and counts were read during this request. A seat that is `failed` or `skipped: token needs a refresh` shows its cached reading, which can be stale or `null`; a seat marked `not read: added or replaced during the refresh` was not the login under that alias when the reads began, and shows what is cached for it |
| `POST /admin/codex/accounts/<alias>/pause` | none | `{ alias, paused: true, changed }`; the seat gets no request until it is resumed (`404` if no such alias). `changed` is `false` when it was paused already |
| `POST /admin/codex/accounts/<alias>/resume` | none | `{ alias, paused: false, changed }` |
| `DELETE /admin/codex/accounts/<alias>` | — | `{ alias, removed }` (`404` if no such alias) |
| `POST /admin/codex/accounts/<alias>/reset-credit` | none | `{ alias, ok: true, creditId, redeemRequestId, expiresAt, usageFresh, usage }` after using one reset. Otherwise `{ ok: false, outcome, error, ... }`: `409` (`not_spent`) when the seat is not at its limit, comes off it before the reset is used, holds no available reset, was removed or replaced while the call waited, already had a reset used on this same limit (confirmed or unresolved), or its token needs a refresh first; `502` `not_spent` when ChatGPT cannot be read before anything is used, or refuses the consume with a `4xx` and still lists the reset as available; `502` `unknown` when a reset may have been used and that could not be confirmed; `404` if no such alias |

OpenAI grants some accounts one-time resets of their Codex rate limit; each expires 30 days after it is granted. `GET /admin/codex/accounts` reports them as `usage.resetCredits`, `{ availableCount, applicableAvailableCount, observedAt }`: the resets the account holds and OpenAI's `applicable_available_count`, or `null` before `/wham/usage` reports them. That second count is not a reliable gate: a seat at 100% weekly with `limit_reached` false can report 0 and still redeem a reset. `POST /admin/codex/accounts/<alias>/reset-credit` uses at most one reset per call, and calls for the same ChatGPT account run one at a time in a dario process (two dario processes sharing a seat are not held against each other). It reads `/backend-api/wham/usage` and refuses with `409` unless the seat is at its limit by the rule its headroom uses: a window at 100% that has not rolled over, or the limit flag unless every window it could refer to has rolled (the flag counts with no window at all). It then lists the resets at `/backend-api/wham/rate-limit-reset-credits`, reads usage once more just before using one (a window may have rolled, or another reset landed: `409`), and posts the consume. The seat's login is checked when the call starts and again just before the consume: a seat removed or replaced meanwhile is a `409` and nothing is used. The list read again afterwards is the acknowledgement: the credit listed with a redeemed status (`redeemed`, `consumed` or `used`) is a reset used (`200`, and the seat's cooldown is cleared); still available after a `4xx` refusal is a reset not used (`502`, `not_spent`); anything else (a `5xx`, a request that did not complete, the credit expired or missing, a list that cannot be read or holds entries without an id and a status) is `502` `outcome: unknown`, with the `creditId` and `redeemRequestId` kept. A reset is used only on a login whose id token names its ChatGPT account (`409` otherwise). A reset confirmed or unresolved on a limit holds that limit for the seat's ChatGPT account, every login of it included: this dario uses no other reset on it until a usage read begun after the reset shows that limit with room (a restart clears the hold), because the reset list can move before usage does. The limit is a window by its slot and length, or the limit flag alone when no window is at 100%; a reading that shows another window, or the flag in place of the window, is not room. After a reset is used the seat's usage is read again; `usageFresh: false` means that read failed, and the seat's cached usage was forgotten rather than shown. A used reset cannot be given back, and dario never uses one on its own. Reset counts belong to the login they were read with: a seat removed and added again under the same alias shows none until it is read.

`"reauth": true` on the start signs a stored seat in again in place, the admin form of `dario codex add <alias> --force-reauth` (#2019). The alias is required. The completion takes the operation from the pending login, so it needs no flag; a completion that passes `"reauth"` with the other value answers `409` and leaves the login pending. A sign-in again is held by the instance that started it, never published to the shared registry's pending logins, so complete it on that instance. The seat's credentials are replaced only when the exchange succeeds and the new sign-in is the same ChatGPT account and user as the seat's, by the account id and the subject (`sub`) in the two id tokens: a sign-in to another account or user, or one whose id token lacks a value the stored one has, answers `409`, a seat removed meanwhile `404`, and either way nothing is written. A seat whose stored sign-in names neither cannot be compared and is not refused for it.

A running proxy serves the new seat on its next request; nothing restarts. Same token, same rate limits, same audit log — codex events carry `engine: "codex"`. The seat is stored where the CLI stores it (`~/.dario/codex-accounts/<alias>.json`), so `dario codex list` and `dario codex remove` see it too.
