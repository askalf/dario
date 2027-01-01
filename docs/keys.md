# Named keys: one credential per tool

One dario usually serves several tools and scripts. `DARIO_API_KEY` is one
secret for all of them, so nothing says which traffic is which except an
`x-dario-consumer` header any client can set to anything. A named key ties
attribution to the credential: the request authenticated with aider's key
*is* aider's (in `/analytics`, in the ledger, on every log line), and a key
can carry two things a header never could: a preferred seat and a model
allowlist.

```bash
dario keys create aider
#   Key "aider" created (id 3f1c9a2b).
#
#     dk_7c0e…   ← shown once; dario keeps only a hash
#
dario keys create zed --seat=work-max --models=claude-sonnet-5,claude-haiku*
dario keys create ci --expires=30d
dario keys list
```

Give each tool its own key, as the API key it sends to dario
(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, a `Bearer` header — both wire shapes,
both headers). Nothing else changes: the root `DARIO_API_KEY` keeps working
beside the named keys, and a running proxy sees a new, rotated or revoked key
on its next request, no restart.

## What a key carries

| Option | Effect |
|---|---|
| `--seat=<alias>` | The pool seat this key's traffic prefers: the Claude seat with that alias, the ChatGPT seat with it, or both when each pool has one. On Claude it is taken whenever that seat is eligible right now; when it is parked on a 429, cooling down after an auth failure, or missing, the request routes like any other. A preference, not a pin: in-flight failover is unchanged, and the sticky binding follows the key so a conversation stays on the developer's own subscription. On ChatGPT it decides where a new conversation starts; see **A preferred ChatGPT seat**. |
| `--models=a,b,prefix*` | An allowlist. A request for any other model is refused with `403`, in the request's own wire shape, before anything goes upstream. That covers the model an advisor tool names and, on `/v1/chat/completions`, a `models` or `fallbacks` list (LiteLLM's `context_window_fallbacks` and `content_policy_fallbacks` included); a list that cannot be read is refused. A model with the name of a saved API-key backend before it (`desk:qwen3:8b`) is matched as written against an entry that spells that name out (`desk:*`), and otherwise as the model alone, so `claude-*` does not open a backend saved as `claude-desk`. It also holds for a fallback: dario never serves the key's request as a model the list leaves out, on any fallback path (the pool fallback chain either way, the credits rung, the openai-compat backend, a mid-stream continuation, the family fallback). A candidate is judged as the model that would go upstream (after the server's `--model` / `--fast-model` override, and without the `[1m]` label wherever dispatch strips it), and the body a fallback sends is checked once more at each send: every pass of the Claude and credits dispatch, the ChatGPT and openai-compat routes, and the ChatGPT and openai-compat fallbacks. The requests dario sends back through its own front door for a continuation or a family fallback carry the key's list with them. With no allowed substitute the request gets what it would get with no fallback configured, usually the upstream's `429`. Entries are exact ids or patterns where `*` stands for any run of characters (`prefix*`, `gpt-*-astra*`), case-insensitive. |
| `--expires=30d` | Refused after this, like a revoked key. `12h`, `2w`, or an ISO date. |
| `--budget=$5/day` | A daily cap on the API-equivalent price of the key's traffic. See **Budgets**. |
| `--budget-tokens=2M/day` | A daily cap on tokens, every bucket counted. See **Budgets**. |
| `--effort=low` | The effort this key's requests run at when they name none themselves (no model-name suffix, no effort field). `low`, `medium`, `high`, `xhigh` or `max`. See **Default effort**. |
| `--claude-code-only` | Refuse this key's requests that are not shaped like Claude Code's with `403`. Against a tool that picked the key up by accident, not access control. See **Claude Code requests only**. |

`dario keys models <name> --models=a,b` replaces an existing key's allowlist, and
`--clear` lifts it (any model); the running proxy sees the change on the next request.
`dario keys revoke <name>` refuses a key from now on and keeps it in the list;
`dario keys rotate <name>` prints a new secret under the same name, seat,
models and expiry, and the old secret stops at once; `dario keys remove
<name>` forgets it.

## A preferred ChatGPT seat

```bash
dario keys create alice --seat=codex-alice
dario keys create bob --seat=codex-bob
```

A new conversation on the key starts on that ChatGPT seat when the seat lists the
model, is above the headroom floor, is not cooling after a 429, and its sign-in
works. Otherwise the pool strategy places it, as for a key with no seat. A seat that
lists the model under the exact name comes before a preferred seat that would serve it
by reading the end of the name as an effort.

- **A conversation stays where it is.** If the preferred seat declines part way,
  the request moves to another seat and the conversation stays there, also after
  the preferred seat is back. It also moves, and stays, when its seat cannot serve the
  model it asks for next. New conversations start on the preferred seat again. Adding or
  removing the preferred seat does not move a conversation that is on another one.
- **Load does not move it.** While a request is on the preferred seat, dario does
  not hand it to a less busy one.
- **It reserves nothing.** Other keys can still be placed on that seat.
- **Claude requests are not included.** When one ends on a ChatGPT seat, through the
  pool fallback or because its stream died, the pool strategy picks that seat.
- **A pin wins.** With `DARIO_CODEX_ACCOUNT` set to a stored seat, every key uses that seat.
  A `previous_response_id` follow-up still goes to the login that issued the response.
- **A paused seat is passed over**, pinned or preferred ([pausing a ChatGPT seat](pool-keys-and-analytics.md#pausing-a-chatgpt-seat)).

## Default effort

`dario keys create aider --effort=low`, or `dario keys effort aider low` on an
existing key (`--clear` to remove it), sets the effort the key's requests run
at when they name none themselves. Resolution per request, first match wins:

1. an effort suffix on the model name (`claude-opus-5-5:low`);
2. the proxy's `--effort` / `DARIO_EFFORT` pin, when set to a level (`client`
   is not a level: under it the key's default still fills in);
3. the client's own effort field (`output_config.effort`, `reasoning_effort`, `reasoning.effort`);
4. the key's default;
5. `high`, the proxy's long-standing fallback.

So a key default never overrules a client that chose, and the operator's pin
still overrules everything, as it always has. On the Claude path the level
goes out as `output_config.effort`.

On the Codex path it goes out as `reasoning.effort`, on both routes: the
Messages-shape request dario translates, and the Responses body Codex CLI
sends, which dario otherwise forwards as written (the level is added to its
`reasoning` object; `summary` and the rest stay). Two differences there. The
proxy pin has never reached the Codex backend, so it is not in the order. And
a Messages-shape client's `thinking.budget_tokens` is that client's choice on
Codex (it becomes `reasoning.effort`), so it outranks the key's default the
way the client's own field does. With none of those, the backend's own
default applies, not `high`.
Why the knob is per key: a reasoning model at its default effort can spend
most of its output thinking on work that did not need it (the `Thinking:` line
in `dario usage` shows the share per key), and the lane that needs the cap is
usually one consumer, not the whole proxy. `dario keys list` shows an EFFORT
column; `GET /admin/keys` and `dario keys --json` carry `effort`.

## Budgets

`dario keys create aider --budget=5/day --budget-tokens=2M/day`, or
`dario keys budget aider --budget=5/day` on an existing key, `--clear` to
remove it — caps what a key may use **per UTC day**:

- **`--budget=$5/day`**: the API-equivalent price of the key's traffic, the
  same number `dario usage --by-key` prints — covered and metered rows both
  count, because a budget is about what the key caused, not who paid.
- **`--budget-tokens=2M/day`** (`250k`, `2000000`): every token the key sent
  or received, cache reads included.

The check runs at request **start** against the ledger's completed rows plus
what is **reserved** for the key's requests still in flight. A request is
reserved at an upper bound on what it can cost, from what dario will *send*:
the client's body plus the template's own system prompt and tool definitions,
at 3 bytes per token priced as cache-create (the highest input-side rate, so
any mix of input, cache-read and cache-create tokens — all prompt tokens —
costs no more), plus the `max_tokens` that will go on the wire (the template's
default, 64,000, unless `--max-tokens=client`; passthrough forwards the
client's; 8,192 when nothing is set) at the output rate — until its response is
in and the ledger has the real number. So the most a key can complete in a day
is the cap plus one request, whatever the size of a burst or of the requests
in it. The reservation is deliberately pessimistic: on a $5/day key in template
mode it admits roughly four requests at once until the first completes and its
real cost replaces the reservation. `--max-tokens=client` shrinks it. A request past the cap is refused
with `429`
in the request's own wire shape (`rate_limit_error`; OpenAI shape adds
`code: "key_budget_exceeded"`), a `retry-after` at the UTC day boundary, or of 5
seconds when only requests in flight are in the way, and
`reject: "key-budget-usd"` / `"key-budget-tokens"` on the log line. Served
responses carry the same `x-dario-budget-*` headers (`-key`, `-usd`,
`-used-usd`, `-tokens`, `-used-tokens`, `-inflight`, `-resets-at`) so a client can watch
its own headroom. `GET /analytics` lists every budgeted key under `budgets`
with today's use; `GET /metrics` exports `dario_key_budget_usd_per_day`,
`_used_usd`, `_tokens_per_day`, `_used_tokens` per key.

An answer that began and whose final usage never arrives, because the client left or the
stream died, is charged an estimate: what came back, at four characters a
token (and, on a ChatGPT seat, the request at the same rate, since that
backend reports nothing before the end). Reasoning the provider does not show
is not in that estimate. An answer dario resumed is charged to the key in both
parts.

On an API-key backend (`dario backend add`) the budget works the same way, at
the backend's own price, and the `-usd` figures are what it charges. While a
request is out it holds the whole budget, so such a key runs one at a time
there, and the next one gets `retry-after: 5`: dario cannot know beforehand
what a backend will bill, since a model's name alone can buy a search. A backend
you priced as `free` holds no dollars, only tokens, unless it is OpenRouter,
which bills what it reports.

With the ledger off (`--no-ledger`) nothing is counted, so a key with a budget is
refused on API-key backends with `403`.

A client that leaves does not end a request the backend has: dario reads the
answer to its end, the key is charged what it cost, and the budget is held until
then. For a key without a budget, dario stops the request when the client leaves.

A retry that dario makes by itself for such a key, after a limit or a broken
stream, goes to your plans and to no API-key backend, where nothing would hold it.

A budget in dollars needs a [price](routing.md#what-a-backend-costs): without one
the key is refused with `403` (`code: "key_budget_unpriced"` in the OpenAI
shape), and a fallback chain passes that backend over. It also keeps the request
to [what that price covers](routing.md#what-a-backend-costs). A budget in tokens
needs none.

Grok and Antigravity are not metered, so a key with a budget is refused there
with `403` and `key_budget_unmetered`, and never falls back to one.

Budgets are **read from the ledger**. With the ledger off (`--no-ledger`,
`DARIO_LEDGER=0`) there is nothing to read; the proxy says so at startup
(`budgets on aider are NOT enforced`) and the key has no limit, though the
`403`s above still apply.
Over HTTP: `budget_usd_per_day` / `budget_tokens_per_day` on
`POST /admin/keys`, and `POST /admin/keys/<name>/budget` with the same
fields (an empty body clears), audited as `key_budget`.


## Transcripts

`dario keys transcript aider on` keeps what that key's requests said and what came back, one private file per request under `~/.dario/transcripts`. `off` stops it. `dario keys list` shows `kept` in the TEXT column for an armed key.

- Only a key armed by name is kept. A client cannot arm it, and the root key is never kept.
- A record is served for 48 hours, read or not, and its file goes at the next hourly cleanup, so a file can sit up to an hour past that. Cleanup needs a running proxy: a stopped proxy removes nothing until it starts, and it cleans up as it starts. Turning a key off changes none of this for what is already there.
- The files hold the text as sent, secrets included. dario does not redact them, so anything you run them through is your own step. Do not arm a key whose text you would not keep on this host.
- A record over 4 MiB keeps its facts (who, when, status, time) and loses its text, with `dropped: "too large"`.
- The request is kept as the client sent it, before any alias or translation, and so is a refusal: a model the key may not use, or a spent budget, leaves a record with the error the client got. A request refused before its body was read, such as one over the size limit, has nothing to keep.
- A request whose client went away before the answer finished leaves no record. The request log still has it.

Read them with `GET /analytics/transcripts` and `--transcript-token=<secret>` (or `DARIO_TRANSCRIPT_TOKEN`). Nothing else opens that route: not the root key, not a named key, not the analytics token. Walk it by handing back `next` as `?after=`: each record comes once, oldest first, and a place that has since been pruned still holds. A record that is pruned before it is read is gone, which is how `left` can fall without a read.

## Claude Code requests only

A script or SDK started from a shell that exports `ANTHROPIC_BASE_URL` and
`ANTHROPIC_API_KEY` for Claude Code reaches dario too, and spends the
subscription ([#2039](https://github.com/askalf/dario/issues/2039)). The guard
refuses such a request with `403` before anything goes upstream:

```bash
dario proxy --claude-code-only               # every request (DARIO_CLAUDE_CODE_ONLY=1, or "claudeCodeOnly": true in ~/.dario/config.json)
dario keys create claude-code --claude-code-only
dario keys claude-code-only claude-code on   # an existing key; off lifts it
```

A request passes when its first system block carries Claude Code's billing
line (`x-anthropic-billing-header: ...`), which Claude Code puts on the
requests a session sends, sub-agents and custom agents included. A plain SDK
call, an OpenAI-shaped or a Responses request carries none and is refused, in
its own wire shape, with `x-dario-upstream-rejection: claude_code_only` and a
message that says which setting refused it and how to turn it off.
`dario keys list` shows `only` in the CC column for a key that carries the
guard.

Three requests pass without the line:

- `count_tokens` on `/v1/messages/count_tokens`.
- Claude Code's quota probe on `/v1/messages`, the one request a session sends
  without the billing line (checked against Claude Code 2.1.346): on every
  interactive start it asks for one token on the prompt `quota`, with no
  system and no tools. Only that exact shape passes (`max_tokens` 1, a single
  user message whose content is the string `quota`, nothing but `model`,
  `max_tokens`, `messages` and `metadata`). dario sends it as written,
  `max_tokens` 1 included, with only `metadata.user_id` set to the seat's, so
  it buys a caller one output token and nothing else. Under `--passthrough`,
  which forwards every body as the client wrote it, the client's own
  `metadata` goes up too.
- `dario accounts check`. Its requests are pinned to a seat with
  `x-dario-account` and carry the admin token, a stronger credential than the
  billing line, and a pinned request goes to that one Claude seat or is
  refused.

The first two pass only on their way to Anthropic as written, since a ChatGPT
seat answers either one by generating. The model must be `claude-*` and go up
as `claude-*` after `--model-alias`, `--model` and `--fast-model`. Then the
request is held to the provider dispatch actually picks: where a provider
prefix (on the model or on an alias target, `codex:` or `openai:` alike), a
Grok or Antigravity route, or a ChatGPT seat that lists the model would take
it, it is refused instead. Every fallback is off, and no shadow comparison
(`x-dario-compare`) runs beside it. A seat at its limit answers them with
`429`, the seat's own or dario's once the seat is parked, as with no fallback
configured.

This catches an accident, not an attacker. The billing line is request text,
and a client that copies it gets through. What keeps other clients out is a
credential only Claude Code holds, and on loopback that needs the root key:
with no `DARIO_API_KEY` set on the proxy, a request that presents no
credential is served as anonymous, and a key's guard does not reach a request
that names no key. So set `DARIO_API_KEY` where dario runs, to a long random
value ([a keys-only proxy](#a-keys-only-proxy)), and give Claude Code its own
credential, that value or a named key, as `ANTHROPIC_API_KEY` in Claude
Code's settings (`env` in `~/.claude/settings.json`) instead of your shell,
so nothing else started from that shell holds it. `DARIO_API_KEY` is the
server's setting; `ANTHROPIC_API_KEY` is what the client sends.

## Where it shows

- **`GET /analytics`** — `perConsumer` (the rolling window) and
  `lifetime.perConsumer` (the ledger) are keyed by the key's name. A request
  that carries a named key *and* an `x-dario-consumer` header is attributed
  to the key; the header cannot overrule a credential.
- **`dario usage --by-key`** — the lifetime API-equivalent number split per
  consumer: named keys, header names, and the `u_…` hash of a client's user
  id, whichever named the request. The tokens line under each key includes
  its thinking share: how many of the key's output tokens were the model's
  reasoning, and what they cost at the output rate.
- **The log file** — `consumer` on every request line; `reject: "key-model"`
  on a model refusal; `event: "admin.key_create|key_rotate|key_revoke"` with
  `key: <name>` when the admin API changed something.
- **`--max-concurrent-per-consumer`** — the per-consumer cap keys on the same
  name, so a named key is paced like a header-named consumer.

## The file

`~/.dario/keys.json`, mode `0600`, holding a `sha256` hash per key and never
a secret. `DARIO_KEYS_PATH=<file>` / `--keys-path=<file>` moves it;
`--no-keys` / `DARIO_KEYS=0` ignores it (only `DARIO_API_KEY` authenticates).
The proxy re-reads the file when its mtime moves — one `stat` per
authenticated request, the cost of "no restart" — and records each key's
`last_used` with a debounced write that re-reads first, so it never clobbers
an edit the CLI made in between. A file that does not parse is reported and
the last good state stays in force: a bad edit does not lock everyone out,
and an empty read never silently revokes everyone.

Matching is constant-time over every record, every time, so a miss takes as
long as a hit and neither the number of keys nor which one matched leaks
through timing. A revoked, expired and unknown key are the same `401`.

The wire is untouched. dario already replaces the inbound key with the seat's
own bearer before upstream, so a named key changes what dario knows, not what
Anthropic or OpenAI sees — passthrough stays byte-identical.

## Over HTTP

With the [admin API](./admin-api.md) on (`DARIO_ADMIN=1`, `DARIO_ADMIN_TOKEN`),
the same file is editable without shell access:

```bash
curl -s -H "authorization: Bearer $DARIO_ADMIN_TOKEN" http://localhost:3456/admin/keys
curl -s -X POST -H "authorization: Bearer $DARIO_ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"name":"aider","seat":"work","models":["claude-sonnet-5"],"expires":"30d"}' \
  http://localhost:3456/admin/keys
# -> 201 { "key": { "id", "name", "status", "seat", "models", "expires", … }, "secret": "dk_…" }
curl -s -X POST   -H "authorization: Bearer $DARIO_ADMIN_TOKEN" http://localhost:3456/admin/keys/aider/rotate
curl -s -X DELETE -H "authorization: Bearer $DARIO_ADMIN_TOKEN" http://localhost:3456/admin/keys/aider
```

Every mutation is audited by key name; the secret appears in exactly one
response and is never stored, listed or logged.

## A keys-only proxy

A named key is additive: it never changes what a request *without* one gets.
On loopback with no `DARIO_API_KEY`, an anonymous request is still served, as
it always was; a request that presents a `dk_` credential that matches
nothing is refused, because a revoked key must mean refused, not anonymous.
For a deployment where only named keys should get in, set `DARIO_API_KEY` to
a long random value nobody is given — the non-loopback bind requires one
anyway — and hand out named keys.

## A key with no secret: key sockets

A caller that must not hold any credential (a CI job running code it did not
write, a sandboxed agent) can still be a named key. `--key-socket=<path>=<key>`
also listens on a unix socket, and every request on it is that key's: no
header is needed, and none can name another key or the root key. The key's
models, budgets, seat, expiry and revoke apply as on TCP; a socket whose key is
unknown, revoked or expired answers `401` on every route, `/health` and
`/livez` included. No header grants a socket caller more than its key: the
analytics token does not apply there, `/health` gives the public view, and the
admin API and seat pins are refused with `403`.

```bash
dario keys create ci --models=claude-sonnet-5 --budget=20
sudo install -d -o dario -g ci-exec -m 2750 /run/dario   # setgid: the socket's group is ci-exec
dario proxy --key-socket=/run/dario/ci.sock=ci
curl -s --unix-socket /run/dario/ci.sock http://dario/v1/messages -H 'content-type: application/json' -d '…'
```

Who may connect is the filesystem's call: the socket is created `0660`, so its
owner and its group can connect and nobody else can. Put it in a directory
owned by the dario account, grouped to the accounts that may spend the key,
mode `2750`: the setgid bit gives the socket that group (without it the group
is dario's own, and the callers cannot connect), and the directory keeps every
other account from reaching the socket at all. Repeat the flag for more sockets, or list them in
`DARIO_KEY_SOCKETS=<path>=<key>,…`. A stale socket file at the path is
replaced; one a running listener still answers on, or any other file there,
stops the start, as do named keys being off and
a Windows host. A start holds `<path>.lock` while it checks and binds the
socket, so two starts at once cannot remove each other's. dario never removes
an existing lock: one left by a start that crashed while binding stops the
next start until it is deleted. POSIX only.

## Compared with a gateway

A LiteLLM-style gateway in front of dario does this with a database, a UI and
its own key format, and knows nothing about seats. A named key is a line in a
0600 file, attribution rides the credential rather than a header the client
chooses, and the seat preference is something only the thing holding the
subscriptions can offer. Quotas per key — a share of a seat's 5-hour and
7-day window — are the obvious next step and are deliberately not in this
version; the attribution they would need is.
