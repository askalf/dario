# dario refresh lock (Redis backend)

A Redis-backed alternative to [`cloudflare/refresh-lock`](../cloudflare/refresh-lock)
that speaks the **identical** HTTP contract — same paths, same request/response
shapes, same auth header. `src/accounts.ts` doesn't know or care which backend
is behind `DARIO_REFRESH_LOCK_URL`; point it at this server instead of the
Cloudflare Worker and nothing else changes. See
[dario#993](https://github.com/askalf/dario/issues/993) for the original
Cloudflare-specific-dependency concern this exists to address — for airgapped
environments, or operators who already run Redis and don't want a Cloudflare
account in the loop.

Optional and additive, same as the Cloudflare version: `src/accounts.ts` falls
back to today's in-process-only behavior whenever `DARIO_REFRESH_LOCK_URL` is
unset, or whenever this server is unreachable (fails open, never blocks a
refresh on a lock-service outage).

## Why a lock alone doesn't fix this

Anthropic invalidates the previous `refresh_token` on every refresh. Two dario
instances refreshing the same account **serialized but back-to-back** would
still break: instance B's `refresh_token` is already burned by instance A's
refresh by the time B gets its turn. So `/acquire` doesn't just block — a
caller that loses the race gets the **winner's fresh credentials** back
directly and adopts them, skipping its own (guaranteed-stale) refresh attempt
entirely. Here that handoff is a `creds:<alias>` key, kept for 30 days
(Redis `PX`). It used to be 5 minutes, which covered only a race at the same
instant: each replica ticks on its own 15-minute phase, and one that came back
later refreshed with a token its peer had already rotated away
([#1733](https://github.com/askalf/dario/issues/1733)). 30 days is past the
28-day life of a refresh grant, and a newer login always beats an older one
(see `/peek` below), so a long-lived entry never hands back a stale grant.

Zero new runtime dependencies: `resp-client.mjs` is a minimal hand-rolled
RESP2 client over `node:net` (dario ships with 0 runtime deps and this
doesn't break that), not the `redis`/`ioredis` packages.

## Run

```
docker build -t dario-refresh-lock .
docker run -d -p 8080:8080 \
  -e LOCK_TOKEN=<generate a real random value, don't reuse another service's> \
  -e REDIS_HOST=<your redis host> \
  -e REDIS_PORT=6379 \
  -e REDIS_PASSWORD=<if your redis requires one> \
  dario-refresh-lock
```

Or without Docker: `LOCK_TOKEN=... REDIS_HOST=... node server.mjs`.

Then on every dario instance:

```
DARIO_REFRESH_LOCK_URL=http://<host>:8080
DARIO_REFRESH_LOCK_TOKEN=<same value as LOCK_TOKEN>
```

## API

`POST /lock/<alias>/acquire` `{holder, ttlMs?, currentExpiresAt?, currentGrantedAt?}` →
`{acquired: true, lockId}` or `{acquired: false, credentials?, retryAfterMs?}`

`POST /lock/<alias>/peek` `{currentExpiresAt?, currentGrantedAt?}` →
`{credentials}` when the shared credentials are newer than the caller's, `{}`
otherwise. Takes no lock; dario calls it at startup and on every refresh tick
before deciding to refresh. Newer means a later `grantedAt` (a fresh
`dario login`) when both sides carry one, else a later `expiresAt`; shared
credentials without a `grantedAt` are never newer than a caller that sends
one. A server
without this endpoint answers 404, which dario reads as nothing to adopt.

`POST /lock/<alias>/release` `{holder, lockId, credentials?}` →
`{released: true}` or `409 {released: false, reason: "not holder"}` (lease
already expired and reassigned — do not treat this as an error worth
retrying, it means someone else is now the source of truth)

### `lockId` — why release needs more than `holder`

Every dario instance authenticates with the SAME shared `LOCK_TOKEN`, so
`holder` is a value the caller picks, not a fact the server can verify.
Holder strings are also guessable in practice (hostnames, pids), which makes
"release someone else's lock" a one-line request for anyone already inside
the trust boundary — the whole point of the lock is defeated exactly when
contention is highest.

So the value actually stored at `lock:<alias>` is a server-generated
`lockId` (`randomUUID()`), handed back only in the `acquired: true`
response and never derivable from anything the client controls. `/release`
compares the caller's `lockId` against the stored one inside the same
compare-and-delete Lua script that already guarded against expired-lease
deletes; `holder` is still required and still useful for logs, but no longer
carries ownership.

Practical consequence when upgrading: `lockId` is REQUIRED on `/release`,
and a client that omits it gets `400 {error: "lockId required"}`. Roll the
server and dario instances in either order — an un-upgraded client's releases
fail, and its locks then clear on their own `ttlMs` (20s by default) instead
of on release, so refreshes serialize more slowly during the window but stay
correct. Nothing deadlocks and no lock is leaked permanently.

The Cloudflare Worker (`cloudflare/refresh-lock/`) had the same problem for
the same reason — its Durable Object could only compare the caller's
`holder` against a stored value that was itself caller-supplied at acquire
time — so it now issues and verifies a `lockId` identically. dario's client
treats the field as optional and echoes whatever the acquire response gave
it: against a backend that issues none (an un-upgraded server, or a
third-party implementation of this contract), `undefined` is dropped by
`JSON.stringify` and the release body is byte-identical to the pre-`lockId`
shape — one client, any backend, no configuration.

## Tested

Verified against a live Redis instance with the same 7-case contract suite
used against the Cloudflare Worker (lock/unlock, contested acquire, late
adoption of fresh credentials after release, wrong-holder release rejection,
bad-token 401) plus dario's own live dual-process race test
(`test/integration/dual-instance-race.mjs`) pointed at this server instead of
Cloudflare: 6/6 clean runs, one real refresh reaching the OAuth endpoint per
run, the other worker adopting the winner's credentials.

## Shared pool state

Since dario's `--pool-shared-state` (`DARIO_POOL_SHARED_STATE=1`), instances also exchange their
rate-limit readings and sticky bindings through this service, under the same bearer:

`POST /pool/seat/<alias>` `{instance, at, snapshot, rejected}` → `{ok: true}` — one instance's
last reading of one seat (`at` is the reading's epoch ms; `snapshot` is dario's rate-limit
snapshot; `rejected` says that instance holds the seat parked on it).

`POST /pool/seats` `{instance}` → `{seats: {<alias>: {instance, at, snapshot, rejected}}}` — every
seat's latest reading. Clients adopt a reading only when it is newer than their own and not
older than six hours, so nothing here needs a TTL. The service keeps only the newest report per seat (compare-and-set on `at`), so a stalled older report never replaces a fresher one.

`POST /pool/sticky/<key>/bind` `{alias, ttlMs?}` → `{ok: true}` and
`POST /pool/sticky/<key>/get` `{}` → `{alias}` or `{alias: null}` — which seat a conversation
(keyed by dario's 16-hex sticky key, a hash of its first user message) is bound to.

Nothing here is a credential: readings, aliases and hashed keys only. Every call fails open on
the dario side — a service outage leaves each instance on its own state, as before.

## Shared account registry

Since dario's `--pool-shared-accounts` (`DARIO_POOL_SHARED_ACCOUNTS=1`), instances also keep one
list of Claude accounts here, under the same bearer, so a replica that starts with an empty
accounts directory gets its peers' accounts and an add or removal on one reaches the rest:

`POST /accounts/list` `{}` → `{accounts: {<alias>: <credentials>}, removed: {<alias>: <epoch ms>}}`:
every account record and every removal marker.

`POST /accounts/<alias>/put` `{credentials}` → `{stored}`: stores the record only when it is newer
than the one held (a newer `grantedAt`, or the same grant with a later `expiresAt`) and, under a
removal marker, only when it was granted after that removal. Storing clears the marker. A record
whose `alias` is not `<alias>`, or with no tokens or expiry, is a 400.

`POST /accounts/<alias>/remove` `{removedAt}` → `{removed}`: deletes the record unless it was granted
after `removedAt` (a later login wins), and keeps the latest removal time as the marker. The
marker is what stops an instance that was offline from pushing the removed account back.

**Unlike the pool state above, this is credentials.** Each record is a seat's full OAuth
credentials, refresh token included, and neither records nor markers expire. They live in the Redis hashes `accounts:records` and `accounts:removed`, so that Redis needs the same care as the accounts directory itself and should serve nothing else. Anyone who
can read it can use every subscription in the pool, so give the service a real random
`LOCK_TOKEN` and keep it private.

Upgrading: rebuild or redeploy to serve these endpoints. Until then a dario with
`--pool-shared-accounts` gets a 404, logs the registry as unreachable once, and serves the
accounts on its own disk, as it did before.

ChatGPT seats have a registry of their own, since aliases are a namespace per engine:
`POST /codex-accounts/list`, `POST /codex-accounts/<alias>/put` and `POST /codex-accounts/<alias>/remove`
take and answer the same as the three above. They live in the Redis hashes `codex-accounts:records` and `codex-accounts:removed`, and need the same care.

## Pending logins

Admin API logins that are started and not yet completed ride the same switch, so a login started
on one replica completes on another. Per engine (`claude` or `codex`):

`POST /logins/<engine>/<alias>/put` `{login: {codeVerifier, state, expiresAt}, ttlMs, create?}` → `{stored}`:
keeps the login for `ttlMs` (clamped to an hour) and replaces any other for the alias. With
`create: true` a live login under the alias is left alone and the answer is `{stored: false, taken: true}`;
dario sends it for generated aliases, so two instances picking the same default cannot replace each
other. A new alias past 64 held for the engine gets `{stored: false, full: true}`. Lapsed logins are dropped on every put.

`POST /logins/<engine>/<alias>/get` `{}` → `{login}`: the login, or `null` when none is held or it lapsed.
Never writes, and does not consume the login, so a paste with the wrong state does not burn it.

`POST /logins/<engine>/<alias>/remove` `{state}` → `{removed}`: deletes the login only if its state is `state`
(`state` is required, a 400 without it). True for exactly one of two callers removing the same live
login, which is how one login is completed once; false when none is held, it lapsed, or another login
has replaced it, so a completion never deletes or spends a restarted login.

`POST /logins/<engine>/list` `{}` → `{aliases}`: the aliases with a live login, so a generated default
alias skips ones another instance is waiting on.

The verifier and state are secrets: they are stored as the account records are, in the Redis hashes `logins:claude` and `logins:codex`. A lapsed login is never served. It is deleted by the next put after its lapse, and the whole hash expires at the newest lapse of any login in it, so one that no put collects is held no longer than that (at most an hour past its own lapse). A
caller holding `LOCK_TOKEN` can complete any login it can read here, so the same care applies. An
older service answers 404, and each instance then keeps its pending logins to itself, as before.
