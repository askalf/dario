# Configuration

Every knob below is settable three ways. Precedence, highest first:

1. a CLI flag
2. an environment variable
3. `~/.dario/config.json`
4. the built-in default

`dario --help --all` is the complete list and always matches the binary you have installed. [`commands.md`](./commands.md) documents the proxy options flag-by-flag, including the OAuth overrides, session-rotation and TLS vars not repeated here.

This page is the other view: grouped by what you are trying to do, covering the vars that matter when you cannot pass a flag — Docker, Compose, k8s, systemd — plus the ones whose behaviour has a sharp edge worth stating in prose. Anything documented in `commands.md` is deliberately not restated here; two copies of a default is one that goes stale.

## Booleans

Two shapes, and the difference is not cosmetic.

**Off-switches** (`DARIO_OVERAGE_GUARD`, `DARIO_OVERAGE_NOTIFY`) accept `on|1|true|yes` and `off|0|false|no`. They guard features that default **on**, so they have to be able to say no.

**On-switches** (everything else) accept only `1|true|yes|on`. They guard features that default **off**, so an unset var and a falsy var mean the same thing and there is nothing to express.

An unrecognised value is ignored in both cases and the next source down wins. A typo leaves you on the default rather than silently flipping the knob.

> `DARIO_OVERAGE_GUARD=off` and `DARIO_OVERAGE_NOTIFY=off` were documented in `cli.ts` from v4.1 but did nothing until v5.4.14 — the shared parser could only return `true` or `undefined`, so `off` fell through the `?? … ?? true` chain and the guard stayed on. Container deployments were the only ones affected, because a flag was the sole working way to turn it off.

## Overage guard

Halts the proxy when an upstream response reports `representative-claim: overage`, so a subscription never silently starts billing per token. Defaults on. See [`#288`](https://github.com/askalf/dario/issues/288).

| Variable | Flag | Default | Values |
|---|---|---|---|
| `DARIO_OVERAGE_GUARD` | `--no-overage-guard` | on | off-switch |
| `DARIO_OVERAGE_BEHAVIOR` | `--overage-behavior=` | `halt` | `halt` returns 503 until cooldown or `dario resume`; `warn` logs and keeps serving |
| `DARIO_OVERAGE_COOLDOWN` | `--overage-cooldown=MS` | `1800000` (30 min) | ms |
| `DARIO_OVERAGE_NOTIFY` | `--no-overage-notify` | on | off-switch; suppresses the desktop notification only |

## Request queue

| Variable | Flag | Default | Notes |
|---|---|---|---|
| `DARIO_MAX_CONCURRENT` | `--max-concurrent=N` | `10` | in-flight ceiling |
| `DARIO_MAX_QUEUED` | `--max-queued=N` | `128` | buffered waiting for a slot; over this, dario returns 429 `queue-full` |
| `DARIO_QUEUE_TIMEOUT_MS` | `--queue-timeout=MS` | `60000` | a queued request waiting longer gets 504 `queue-timeout` |
| `DARIO_UPSTREAM_TIMEOUT_MS` | `--upstream-timeout=MS` | `300000` (5 min) | until the response streams, the whole wait for upstream (504 `upstream-timeout`); while a 2xx streams, the longest gap between two chunks, so a long answer that is still sending is never cut. `0` keeps the default |
| `DARIO_MAX_BODY_MB` | `--max-body-mb=N` | `10` | largest request body in whole MiB; a bigger one gets 413 `Request body too large` with `max` set to the configured limit (`"10MB"` by default). The body is buffered in memory, so a larger limit means a larger buffer per request. A valid value is a whole number of MiB written as digits only, with no whitespace, from `1` to `128`; the body is buffered and decoded as one string. An env value that is not valid (`64MiB`, `6.4`, `-1`, ` 64`, `256`) is ignored and the default applies; the same flag value, `--max-body-mb` with no value, or the flag given more than once, exits with an error naming MiB; `--max-body-mb=0` keeps the default and wins over the env var. Flag and env var only: this setting is not read from `~/.dario/config.json` |
| `DARIO_MAX_CONCURRENT_PER_CONSUMER` | `--max-concurrent-per-consumer=N` | `0` (off) | in-flight ceiling per consumer, keyed by the `x-dario-consumer` request header; a consumer at the cap waits in the queue while everyone else keeps flowing. See [Consumers](./multi-account-pool.md#consumers-who-a-request-is-for) |

## Named keys

| Variable | Flag | Default | Notes |
|---|---|---|---|
| `DARIO_KEYS` | `--no-keys` | on | `0` ignores `~/.dario/keys.json`: only `DARIO_API_KEY` authenticates. See [Named keys](./keys.md) |
| `DARIO_KEYS_PATH` | `--keys-path=<file>` | `~/.dario/keys.json` | where the key hashes live; `dario keys` and the running proxy read the same file |
| `DARIO_KEY_SOCKETS` | `--key-socket=<path>=<key>` (repeatable) | none | unix sockets bound to one named key each: every request on one is that key's, with no secret sent. See [Key sockets](./keys.md#a-key-with-no-secret-key-sockets) |
| `DARIO_CLAUDE_CODE_ONLY` | `--claude-code-only` | off | refuse model requests that carry no Claude Code billing line with `403`, against a tool that inherited `ANTHROPIC_BASE_URL` by accident; not access control. `count_tokens` and Claude Code's one-token quota probe pass when dispatch sends them to Anthropic as written, with no fallback or shadow comparison; so does `dario accounts check`. Config file: `claudeCodeOnly`. Per key: `dario keys claude-code-only <name> on`. See [Claude Code requests only](./keys.md#claude-code-requests-only) |

## ChatGPT seats

| Variable | Flag | Default | Notes |
|---|---|---|---|
| `DARIO_CODEX_MAX_INFLIGHT_PER_SEAT` | none | `4` | Local load threshold for a bound stateless turn under the headroom strategies. Counts open forwards and pending assignments. An eligible peer can take the turn without changing the binding only if it remains strictly less busy after taking the assignment. `0` disables borrowing. Other values must be whole numbers of zero or more. |
| `DARIO_CODEX_USAGE_POLL_MS` | none | `1800000` (30 min) | how often the proxy checks for ChatGPT seats to re-read from `/backend-api/wham/usage` (no model call): a seat with no reading, or one older than this when checked, is read. It is a cadence, not a bound on age: a reading can be up to about twice this old before it is replaced. A seat that is serving is read from every answer, and from the endpoint only when its reset counts (`usage.resetCredits`, which answers never carry) are due; boot reads each seat once. `0` turns the background reads off and leaves the per-answer headers; the reset route and `GET /admin/codex/accounts?refresh=1` still read on demand. Floored at one minute |
| `DARIO_PRESENCE` | none | on | `0` stops the pulse a proxy with a Claude seat sends to Anthropic about every 5 s, as Claude Code does, to keep its session marked active |
| `DARIO_CODEX_USAGE_URL` | none | derived from `DARIO_CODEX_BASE_URL` | the usage endpoint; `…/backend-api/wham/usage` beside the Responses base |
| `DARIO_CODEX_RESET_CREDITS_URL` | none | derived from `DARIO_CODEX_BASE_URL` | the one-time reset list; `…/backend-api/wham/rate-limit-reset-credits` beside the Responses base, with `/consume` under it. Set apart from `DARIO_CODEX_USAGE_URL`, which it does not follow |
| `DARIO_CODEX_CLIENT_VERSION` | none | `0.177.1` | the Codex CLI version dario names when it asks the ChatGPT backend which models an account may use. The backend answers per version: a model the plan includes is missing from `/v1/models` when the list is asked for as a CLI older than the one the model shipped with. Set it to the current `@openai/codex` release when a new model does not appear, and restart |

## Multi-instance

| Variable | Flag | Default | Notes |
|---|---|---|---|
| `DARIO_REFRESH_LOCK_URL` | none | unset | refresh-lock service; unset = single-instance behaviour. See [multi-instance.md](./multi-instance.md) |
| `DARIO_REFRESH_LOCK_TOKEN` | none | unset | bearer for the lock service |
| `DARIO_POOL_SHARED_STATE` | `--pool-shared-state` | off | share rate-limit readings and sticky bindings with the other instances through the lock service; fails open |
| `DARIO_POOL_SHARED_STATE_INTERVAL_MS` | `--pool-shared-state-interval=MS` | `2000` | how often to pull peers' readings |
| `DARIO_POOL_SHARED_ACCOUNTS` | `--pool-shared-accounts` | off | keep one list of Claude accounts across the instances through the lock service, merged at startup and every 15s, so a new replica starts with its peers' accounts and adds and removals reach every instance; the registry holds every seat's credentials; fails open ([details](./multi-instance.md#sharing-the-account-list)) |

## Template fidelity

dario replays Claude Code's wire shape from a template it captures from your installed `claude` binary, falling back to a baked snapshot. These two make the unsafe states require intent ([`#77`](https://github.com/askalf/dario/issues/77)).

| Variable | Flag | Default | Notes |
|---|---|---|---|
| `DARIO_NO_LIVE_CAPTURE` | `--no-live-capture` | off | Never spawn the installed CC; use the baked snapshot only. For air-gapped and reproducible-build runs. |
| `DARIO_STRICT_TEMPLATE` | `--strict-template` | off | Refuse to start if the live capture never succeeded or drifts from the installed CC version. |

## Client shape

Off by default, each one a deliberate divergence from what real CC sends.

| Variable | Flag | Notes |
|---|---|---|
| `DARIO_HONOR_CLIENT_THINKING` | `--honor-client-thinking` | Pass a client's own `thinking` block through unchanged. |
| `DARIO_PRESERVE_ORCHESTRATION_TAGS` | `--preserve-orchestration-tags` | Keep orchestration tags instead of stripping them ([`#78`](https://github.com/askalf/dario/issues/78)). |
| `DARIO_EFFORT` | `--effort=` | Forces a reasoning-effort level. Can flip requests to overage billing — watch `-v` logs for representative-claim changes ([`#87`](https://github.com/askalf/dario/issues/87)). |
| `DARIO_MAX_TOKENS` | `--max-tokens=` | Anthropic enforces the per-model ceiling server-side, so too-high values return a clean 400 ([`#88`](https://github.com/askalf/dario/issues/88)). |

### Per-request effort, by model name

`DARIO_EFFORT` is process-wide: it applies to every caller on the Claude path
(it does not reach the Codex backend; a suffix or a key default does). A
client that has no way to set `output_config.effort` can instead name the
level in the model itself, and only that request changes:

```
claude-opus-4-8:high      colon form
claude-opus-4-8-high      hyphen form, for a client that rewrites colons
gpt-5.6-terra:high        a Codex model, same two spellings
```

Levels a suffix may name: `low`, `medium`, `high`, `xhigh`, `max`, and dario's
own `ultracode`, which reaches a Codex backend as `max`. On the Codex path the
level is sent as `reasoning.effort`; on the Claude path as
`output_config.effort`.

`client` is a valid `DARIO_EFFORT` value but deliberately **not** a suffix. It
means "leave the client's own choice alone", so naming it in a model would be a
no-op, and accepting it would let a model genuinely named `...-client` be
stripped to a name the backend does not list.

The suffix is only read when the name as written matches no model the provider
lists, so a real model id that happens to end in an effort word is routed
exactly as written and never re-read. A `--pool-fallback` chain entry may carry
one too, which sets the effort the failover request runs at.

A named key can carry a default as well (`dario keys create <name> --effort=low`,
`dario keys effort <name> low`). It applies when the request names no effort of
its own: below the suffix, the operator pin and the client's own field, above
the `high` fallback. On the Codex path it is added to the Responses body Codex
CLI sends as well. See [keys.md](keys.md#default-effort).

Effort is not free. Measured through dario on one prompt with only the level
changing: `low` returned 1,982 output tokens in 18s, `high` 3,947 in 35s, and
`max` 11,160 in 100s. Reasoning is billed as output, so `max` is a real cost
increase on every request that names it, and on a long agent loop it can push a
run into its own timeout.

## Pacing

| Flag | `config.json` | Default |
|---|---|---|
| `--pace-min=MS` | `pacing.minMs` | `500` |
| `--pace-jitter=MS` | `pacing.jitterMs` | `0` |

The gap is kept per seat. `DARIO_STEALTH` (`--stealth`) and the think-time and session-start settings (`DARIO_THINK_TIME_*`, `DARIO_SESSION_START_*` and their flags) are no longer used. A value that would have switched one on is named in one warning at startup and otherwise ignored; a delay set to 0 or the think-time cap on its own switched nothing on, so it is not named.

## Pool and routing

The pool-strategy, fallback-model, alias and upstream-proxy vars live in [`commands.md`](./commands.md).

| Variable | Flag | Notes |
|---|---|---|
| `DARIO_SUSPENDED_MODELS` | none | Filters families from `/v1/models` so it never advertises a model that 404s. |
| `DARIO_SKIP_FIELDS` | `--skip-fields=CSV` | Drop named fields from the outbound body: `thinking`, `context_management`, `output_config`, `stop_sequences`, or `prompt_cache` for the cache breakpoints dario puts on the conversation (those on the system prompt stay). |

## Networking and caches

| Variable | Flag | Default | Notes |
|---|---|---|---|
| `DARIO_DNS_RESULT_ORDER` | none | `ipv4first` | `verbatim` uses the resolver's own order. IPv4-first because an IPv6 answer is not universally routable. |
| `DARIO_MODEL_CATALOG_TTL_MS` | none | `3600000` (1h) | How long `/v1/models` caches Anthropic's live catalog. Model launches are rare; shorten it if you are chasing one. |
| `DARIO_USAGE_PORT` | `--port=N` | `3456` | Which proxy the `dario usage` subcommand queries. |

## Escape hatches

Reversible switches for behaviour that is normally correct. You should not need them; they exist so a bad guess on our side is not fatal.

| Variable | Values | Notes |
|---|---|---|
| `DARIO_CCH` | `random` | Stops replaying a calibrated `cch` token in the billing tag and randomises it per request instead. Only affects CC versions we hold a seed for — current CC sends no `cch` at all, so dario omits it and this does nothing. |

## Not part of the supported surface

`DARIO_LIVE_TEMPLATE_CACHE` and `DARIO_TEST_URL` exist for the test suite. They are not configuration, are not covered by semver, and can change or vanish in a patch release.

If an unsupported var is the only way to do something you need, that is a missing flag. Open an issue.
