# API-equivalent spend — the ledger

What the traffic dario has served would have cost on the metered API, kept
across restarts. `dario usage` opens with it; `/analytics` carries it as
`lifetime`; the TUI's Analytics tab shows it as **API-equivalent**.

## Why a file

`/analytics` is a rolling in-memory window: 10k records, gone on restart. It
answers "what is this costing me right now" and could never answer the
question a subscription user actually has — what has this saved me since I
set it up. The ledger is the persistent half. It is deliberately small: one
row per UTC day, per model, per billing bucket, holding a request count and
the four token buckets (input, output, cache read, cache write). Nothing else.

It stores no price for a plan's model. Those rows are priced when read, at the rate in effect on
the row's day, from the same tables the rolling window uses (`PRICING` for
Claude, `OPENAI_PRICING` for the ChatGPT leg, both in `src/analytics.ts`).
Pricing has been wrong twice in this repo (#1047, #1048); a stored dollar
figure would have frozen the wrong number in, a stored token count gets
repriced the moment the table is fixed.

An API-key backend (`dario backend add`) has no such table. Its rows are kept
under `<saved name>:<model>`, hold what they cost when they were served
(`usd`), and count the requests nobody had priced (`unpriced`) and the ones whose
usage the backend did not report (`usageUnknown`), which add no tokens. Where the
price comes from: [routing.md](routing.md#what-a-backend-costs).

One price depends on a single request and not on a day: Claude Haiku 5.5
costs five times as much on every bucket when the request's prompt (input,
cache reads and cache writes together) is over 100,000 tokens. A day's sum
cannot say which of its requests were, so those requests are filed under
their own row, `claude-haiku-5-5[long]`, and each row is priced at its own
rate. Haiku 5.5 rows written before that key existed hold both kinds and are
priced at the short-prompt rate.

A cache write has two prices on Claude: 1.25× input into the five-minute
cache, 2× input into the one-hour cache. dario asks for the one-hour cache on
subscription traffic, as Claude Code does, so most writes are the dearer kind.
The response says how many of its cache-write tokens went to each, and a row
keeps the one-hour count as `cacheCreate1hTokens`: a share of
`cacheCreateTokens`, never an addition to it. Rows written before that field
existed have no share and are priced at the five-minute rate, which reads low
for them.

## What counts

Responses with a 2xx status, and an answer that began and did not reach its end,
because the client left or it broke off. A request to an API-key backend counts
too when dario gave up on it, since the backend may bill for it. A 429 carries no
tokens and a 5xx bills nothing.

Two columns per row:

- **covered** — served against a subscription: every Anthropic subscription
  claim (`five_hour`, `seven_day`, their `_fallback` and `_overage_included`
  forms), the ChatGPT leg, and a 2xx that carried no claim at all (a stream
  cut before the headers were read, api-key mode without the header). The
  API-equivalent cost of this column is the headline — the invoice that never
  arrived.
- **metered** — billed per token anyway: an API-key backend (at its own price,
  which for a model on your machine is nothing), an API key upstream (`api`) or
  Anthropic's paid overage (`overage` → `extra_usage`). That money was spent.
  It is reported on its own line ("Paid per token on top") and never counted
  as saved. The credits rung of the failover chain (`credits:<model>`) lands
  in this column too: those credits were spent. The ledger keeps the two
  columns only; the rolling window and the dashboard tell credits, API key
  and extra usage apart.

A mid-stream continuation (6.1) is two upstream requests and records as two
rows, one per provider, each with the tokens that leg actually consumed.

## Where it lives

`~/.dario/ledger.json` for a proxy on the default port; `ledger-<port>.json`
for any other, so two instances sharing a home (a live-test rig next to
production) do not overwrite each other. `DARIO_LEDGER_PATH=<file>` moves it;
`--no-ledger` / `DARIO_LEDGER=0` turns it off, after which `/analytics`
reports `lifetime: null`, `/analytics/ledger` is a 404 and `dario usage` says
so.

Writes are debounced (3 s after the last record) and durable — temp file,
fsync, rename, directory fsync, the same path the credential store uses
(#790). The shutdown hook flushes what the debounce still holds, so a
`docker rm -f` loses at most the last few seconds. A file that will not parse
is moved aside as `ledger.json.corrupt-<ts>` and the ledger starts fresh; it
is never overwritten in place. Days past 730 roll off the front.

The test suite pins `DARIO_LEDGER_PATH` to a temp directory, so a suite run
does not add stub traffic to the operator's file.

`dario doctor` has a **Ledger** row (6.6.4): whether the default port's file
(or `DARIO_LEDGER_PATH`) can be written, when it was last written, and what
it holds. A bind mount that came up read-only, a home the proxy cannot
create, a file a root-owned rig left behind — from the outside each looks
exactly like "no traffic", and the number stops moving without a word. The
row reads the file only; records the proxy has not flushed yet are not in it.

```
  [ OK ]  Ledger  160 requests since 2026-09-12, $1.74 API-equivalent; last write 3s ago (/home/dario/.dario/ledger.json)
  [WARN]  Ledger  cannot write /home/dario/.dario/ledger.json — the ledger will never record anything (check the directory's owner and mount)
```

## Reading it

```
$ dario usage
  API-equivalent spend (since 2026-09-11, 3 days, 1,515 requests):
    $413 would have been billed on the metered API — covered by subscriptions
      Claude       $388   1,204 reqs   (Opus 5 $301 · Sonnet 5 $86.68)
      ChatGPT    $24.75     311 reqs   (gpt-5.6-terra $24.75)
    Today $48.20 · Last 7d $413 · Last 30d $413
    Paid per token on top (API key / extra usage): $1.10
```

The proxy's view is preferred (it holds records the debounce has not flushed
yet); with no proxy on the port, the command reads the file the proxy on that
port would write. `--card[=file.svg]` renders the headline as a 640×320 SVG
(default `dario-api-equivalent.svg`) — plain system monospace, nothing to
fetch, so it looks the same in a README and a screenshot. `--json` is the raw
`/analytics` payload, `lifetime` included.

`--by-key` (6.8) splits the number per consumer — a [named key](./keys.md),
an `x-dario-consumer` header, or the `u_…` hash of a client's user id,
whichever named the request. The file keeps a second table for it,
`consumers`, with the same per-day, per-model, per-bucket rows; only requests
that named a consumer land there, so the headline and the split can differ
by the anonymous traffic.

```
  By key (3 consumers; API-equivalent, lifetime · today · 7d · 30d):
    aider      $301.44 ·   $31.10 ·  $301.44 ·  $301.44   900 reqs, Opus 5, Sonnet 5
    zed         $86.68 ·   $12.00 ·   $86.68 ·   $86.68   304 reqs, Sonnet 5
    ci          $24.75 ·    $5.10 ·   $24.75 ·   $24.75   311 reqs, gpt-5.6-terra
```

`GET /analytics` → `lifetime`:

```json
{
  "path": "/root/.dario/ledger.json",
  "since": "2026-09-11T02:14:09.000Z",
  "days": 3,
  "requests": 1515,
  "apiEquivalentCost": 412.87,
  "meteredCost": 1.1,
  "tokens": { "input": 1204000, "output": 388000, "cacheRead": 91200000, "cacheCreate": 4100000 },
  "perProvider": { "anthropic": { "requests": 1204, "apiEquivalentCost": 388.12 }, "openai": { "requests": 311, "apiEquivalentCost": 24.75 } },
  "perBackend": { "groq": { "requests": 40, "tokens": 812000, "cost": 0.51, "unpriced": 0, "usageUnknown": 2 } },
  "perModel": { "claude-opus-5": { "provider": "anthropic", "requests": 900, "apiEquivalentCost": 301.44, "meteredCost": 1.1, "...": "token totals" } },
  "recent": { "today": 48.2, "last7d": 412.87, "last30d": 412.87 },
  "perConsumer": { "aider": { "requests": 900, "apiEquivalentCost": 301.44, "meteredCost": 0, "recent": { "...": "same three windows" }, "lastDay": "2026-09-13", "models": ["claude-opus-5", "claude-sonnet-5"] } }
}
```

`GET /analytics/ledger` is the file itself: `{ path, version, since, updated,
days: { "YYYY-MM-DD": { "<model>": { covered: {…}, metered: {…} } } } }`, plus
`priced`, the same rows as money: `{ days: { "YYYY-MM-DD": { "<model>": {
covered: 1.23, metered: 0.04 } } }, consumers: {…} }`, each bucket priced at
that day's rate by the function the summary uses, so a reader charting the
table (the dashboard, a script) needs no price list of its own.

## Pricing on the ChatGPT leg

Before 6.6 a `gpt-*` row fell through to the Claude fallback rate and the
"would-be API cost" of a ChatGPT-plan request was Anthropic's Sonnet 4.6
price for a model Anthropic does not sell. `OPENAI_PRICING` carries OpenAI's
published standard-tier rates for the models the codex backend serves, read
off `developers.openai.com/api/docs/pricing` on 2026-09-11. OpenAI charges
nothing to write a cache entry, so cache-write tokens (which the codex path
never reports anyway) are priced at the input rate. Unknown `gpt-*` ids take
gpt-5.6-terra's rate, dario's default codex model.

`scripts/check-pricing-drift.mjs` watches both tables daily
(`pricing-drift-watch.yml`): `PRICING` against Anthropic's page,
`OPENAI_PRICING` against OpenAI's `pricing.md` (the standard table's
short-context columns, found by its heading — the batch and fast-mode tables
below it carry the same headers). The first watched run corrected the table:
the 5.6 family and gpt-6-astra list a cache-write price of 1.25× input, which
6.6.0 had as the input rate. A page the watcher can fetch but no longer
understand is filed as an issue, not logged as a warning — that is how the
Anthropic side went unwatched for ten days in September 2026.

On the Anthropic side the watcher also reports a published model `PRICING`
has no row for, unless the page marks it retired. An unpriced Claude model
does not fail: it is costed at the Sonnet 4.6 rate. Fable 5.1, Fable 5.2,
Sonnet 5.5 and Haiku 5.5 all shipped that way and the watcher, which only
walked the rows dario already had, reported the table aligned.
