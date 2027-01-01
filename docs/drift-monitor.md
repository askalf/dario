# Drift monitor

> **The feed:** every change the watcher has ever observed, as a page with
> RSS and JSON Feed — <https://askalf.github.io/dario/drift-feed/>. Rebuilt
> from git history on every template change (`scripts/drift-feed.mjs`,
> `.github/workflows/drift-feed.yml`); a "nothing changed on the wire" line is
> a Claude Code release the watcher checked and found identical.

Dario's bundled CC template (`src/cc-template-data.json`) is the wire-shape
fallback the proxy uses when it can't fingerprint a live CC install. For that
fallback to be honest, the bundle has to keep up with what real CC is actually
sending on the wire. CC drifts in two distinct ways, and there are two
distinct watchers — one of which needs a self-hosted runner.

## Two classes of drift

**Class A — npm-release drift.** Anthropic ships a new `@anthropic-ai/claude-code`
to npm. The binary changes; the wire shape usually changes with it (new tools,
new system-prompt slots, beta-header swaps). This is the visible kind.

> Watched by `.github/workflows/cc-drift-watch.yml`. Runs on a GitHub-hosted
> runner, no auth required — polls npm, diffs the dist file, opens an issue
> when the bundled `_version` is behind latest.

**Class B — same-binary remote-config drift.** Anthropic does *not* ship a new
npm version, but the wire shape changes anyway. We documented an instance of
this in [CHANGELOG `4.2.1`](../CHANGELOG.md#421---2026-05-17): same CC `2.1.143`
binary, same machine, captures 24h apart produced materially different
`/v1/messages` bodies (different anthropic-beta header, +355 char system
prompt). The npm watcher can't see this; the binary is unchanged.

> Watched by `.github/workflows/cc-drift-template-watch.yml`. Runs on a
> **self-hosted** runner because it needs a live, authenticated CC install
> to capture against. Runs `node scripts/capture-and-bake.mjs --check` every
> 30 min and opens (or comments on) a `cc-drift-template`-labeled issue when
> the captured template diverges from the committed bundle.
>
> Watched-by-the-watcher: `.github/workflows/cc-drift-watcher-liveness.yml`
> runs every 2 hours on a github-hosted runner and opens a
> `cc-watcher-liveness`-labeled alert if the class-B watcher has not had a
> successful run within 8 hours (≥ 16 missed cycles). Catches "runner went
> offline silently" — the failure mode where class-B drift goes uncaught
> because the watcher itself is down. The liveness watcher lives on
> github-hosted infrastructure deliberately so it survives the exact failure
> modes it's designed to detect.

**Class C — billing-classifier drift** *(v4.6.0)*. Different signal again:
Anthropic changes the classifier *rules* — adds a new signal, tightens an
existing one, flips a threshold — and dario's canonical-rebuild output no
longer scores as `subscription` even though CC's wire shape is unchanged.
The template-drift watcher cannot see this because nothing in CC's outbound
has moved; only an end-to-end "send a real request, inspect the billing
bucket" probe catches it.

> Watched by `.github/workflows/cc-billing-classifier-canary.yml`. Runs daily
> at 06:30 UTC on the same self-hosted runner. Sends one tiny haiku request
> through `dario proxy` (canonical-rebuild mode, NOT `--passthrough`),
> captures the `representative-claim` response header, opens a
> `cc-billing-canary`-labeled alert when it flips to `overage` / `api`
> / `unknown`. Auto-closes when it next returns a subscription bucket.
> Cost: ~1 small subscription request per day.

## What --check considers drift

The `--check` mode in `scripts/capture-and-bake.mjs` deliberately ignores
fields that always differ between runs (`_captured` timestamp, user-agent
string, `_version` / `_supportedMaxTested` labels). It flags **shape** drift in:

- **tools** added or removed (by name set)
- **tool descriptions, input schemas and order** for tools on both sides
- **header values** the proxy replays (not `user-agent`, which carries the
  version, and not `x-api-key`, `x-stainless-os` or `x-stainless-arch`, which
  describe the capture)
- **anthropic_beta** header values added or removed
- **system_prompt** content (any character delta)
- a model family's own system prompt, with the exception described under
  [Prompts seen before](#prompts-seen-before)
- **body_field_order** (top-level JSON key order)
- **header_order**
- **agent_identity** content

Exit codes:

| Code | Meaning |
|---|---|
| 0   | Full match — wire shape AND `_version` label both current |
| 1   | Infrastructure failure (CC not on PATH, capture timeout, scrub leak, or installed CC **older** than the bundle's capture — stale runner) |
| 2   | **Shape** drift vs current bundled template (needs a real re-bake) |
| 3   | **Label-only** drift — wire shape matches but `_version` lags the live CC version |

The workflow swallows exit 2 and 3 (continues to the next step) so the
remediation steps can run; exit 1 fails the job.

The stale-runner case matters because an older binary cannot observe forward
drift — it re-captures the *previous* wire shape, which `--check` would report
as exit-2 drift and the watcher would auto-rebake as a template **downgrade**.
That exact sequence reached the ship gate on 2026-07-02 (PR #632: runner CC at
2.1.197 against the 2.1.198-baked bundle reported the afk-mode beta
"removed"). The guard compares the captured CC version against the bundle's
`_version` and exits 1 with an update-the-runner message when the binary is
older. A *deliberate* downgrade bake (an upstream CC release gets pulled and
the bundle must go backward) bypasses it with `--allow-older-cc`.

### Prompts seen before

Claude Code can serve one model two prompts in turn. Re-baking onto whichever
one a capture happened to get would cut a release on every swap, so the bundle
remembers every prompt it has seen per family (`_variantShapeHashes`), and a
capture of one it knows but does not hold is not drift.

Claude Code also switches paragraphs of one model's prompt off and on again
without a release, and edits other paragraphs in between. The prompt it goes
back to is then not byte-equal to any the bundle has seen. So the bundle also
remembers each family's paragraphs (`_variantParagraphHashes`), and a capture
made only of paragraphs the family has had before is a known prompt too. A
capture with a paragraph never seen is drift.

Claude Code also takes text out of a prompt again for good, and that goes back
to a prompt the bundle knows. The watcher tells the two apart by counting
captures in a row. When 78 in a row (`KNOWN_SHAPE_RETURN_CAPTURES`, about three
days of runs) are one known prompt, `--check` reports it as drift and the bake
stores it. A capture of any other prompt ends the count. When the check works
but one family's capture fails, that family's count stays as it was. While a
rebake PR has been open for two hours or more, each run also checks that PR's
bundle. Those captures are not counted, so such a run empties every count.

The counts live in `shape-runs.json`, which the workflow keeps in the Actions
cache and passes as `--shape-runs=FILE`. A run takes them only from the run
numbered right before it. If that one saved none (it failed, it was still going,
or the save was lost), counting starts again, because it may have captured
another prompt. A re-run keeps its run number, so the workflow refuses one:
dispatch it again instead. Without the flag nothing is counted, so a `--check`
by hand reports a known prompt as no drift.

### Server settings

Claude Code builds a model's prompt from text in its binary and from settings
Anthropic's servers send for that model: switches that leave paragraphs out, a
list of paragraphs to remove, and paragraphs the server sends itself. That is
how one release can send another prompt the next day. Claude Code keeps what it
fetched in `.claude.json` (in `CLAUDE_CONFIG_DIR`, else the home folder), under
`clientDataCacheSlots`. Each capture reads the newest print-mode (`sdk-cli`)
entry for the model it ran and the account Claude Code is logged in to
(`oauthAccount.organizationUuid`; the config can hold entries of other
accounts), which is the one that run used: Claude Code fetches
a new entry when it has none for its release, and between releases it can reuse
the one it has, so a capture often writes none.

A setting is recorded by name, with the JSON type of its value and the first 12
hex characters of the sha256 of the value's JSON (`scripts/_server-settings.mjs`).
The value is never stored. The bake writes the settings it read by family under
`_serverSettings`, and every name any bake has read under `_serverSettingNames`.
Both are memory like the prompt hashes: dario never sends them, and a bake that
changes only them opens no PR.

They are used three times:

- **A drift summary** for a family whose prompt drifted, or for `base` when a
  slot did, gets a line saying which settings were added, are gone or changed
  value since the last bake, or that they are the same. The same settings point
  at a Claude Code release; changed ones at the server.
- **A name the family has never had**, read by the `--check`, is written to
  `server-settings-notice.md`, and the watch posts it to one open issue,
  *Claude Code server settings dario has not seen* (label `cc-drift`). Each name
  is posted once: only the workflow's own issue and comments count as posted
  (`scripts/server-settings-notice.mjs`), so a comment from anyone else cannot
  stop a notice. Watch runs do not overlap (one concurrency group, a running
  one is never cancelled). A new name can mean the server steers something it
  did not before. The next bake records it. A watch run on master closes the
  issue once master's bundle records every name posted on it; while one is
  missing, a name reported after the bake included, the issue stays open
  (`scripts/server-settings-recorded.mjs`).
- **`dario doctor`** has a *Server settings* row. It reads the settings Claude
  Code fetched on the machine it runs on, from the newest entry of any
  entrypoint for each family's model and the logged-in account
  (`src/server-settings.ts`), and compares them with the ones the bundle
  records under `_serverSettings`, also when a live capture is loaded. `base`
  is compared only when the base prompt is the bundled one, since a live
  capture replaces it. Those are the latest settings a bake read for each
  family, not necessarily the ones behind the bundled prompt: a bake that keeps
  a family's prompt, because the capture was a known alternate, still records
  the settings it read, and one that read none for a family carries the earlier
  record. So a match says the settings are the recorded ones. The row
  is ok when they match. When they differ it is info, not a warning, naming per
  family the settings added (marking a name no bake has recorded), removed or
  changed and the date Claude Code fetched them: a setting can change without
  the prompt changing. A family Claude Code has not fetched on that machine is
  listed as not fetched. Only names are printed, never values.

### Exit 2 vs exit 3: why the split, and what each needs to merge

Because `--check` ignores `_version`, a CC release whose wire shape is
*unchanged* (the common case for a patch bump) produces a bundle whose shape
matches live CC but whose `_version` label is stale. The shape-only detector
sees no drift (exit 0 territory), yet `sdk-drift-watch.yml` — which compares
the `_version` label against `@anthropic-ai/claude-code@latest` on npm — flags
it, with **nothing to re-bake**. That mismatch used to require a hand PR every
time (issues #418, #426/#427, #445/#451).

Exit 3 captures exactly that case (`computeDrift` empty **and**
`bundled._version !== live._version`) and writes the live version to
`label-target.txt`. The **Label-sync** workflow step then runs
`scripts/label-sync.mjs`, which bumps only the three version-label fields
(`_version`, `_supportedMaxTested`, and the `claude-cli/<v>` token in the
user-agent header) — never the wire shape — patch-bumps `package.json`,
promotes the CHANGELOG, opens a `bot/template-label-*` PR, and turns on
**auto-merge**.

A label move never touches `_capturedVersion`, the Claude Code release the
bundled shape was captured on; only `scripts/capture-and-bake.mjs` writes it.
`dario doctor` and proxy startup compare the installed Claude Code with that
field, not with `_version`, so a relabelled bundle is never reported as a
capture on the new release. Both label moves refuse a template without it.

An exit 3 PR merges on the review and the required checks alone: an empty
`computeDrift` means the live capture shows no difference in the fields listed under
[What --check considers drift](#what---check-considers-drift). It is not a
byte comparison: tools are compared by name only (descriptions and schemas
of existing tools are not), the memory path in the system prompt is
normalized, and model-conditional and remote-config betas are excluded.
Within those fields only the version string moves: the
same deterministic-bump risk class `cc-drift-watch.yml` already auto-merges for
`SUPPORTED_CC_RANGE.maxTested`. Auto-merge still gates on the required checks
(build ×3, live-test, CodeQL, actionlint, validate-package-json); compat runs
alongside but is not required. A red required check leaves the PR open
with the bot branch preserved. A shape rebake (exit 2) changes the wire-shape
contract, so it needs one thing more before it merges: the upstream check
described under [The rebake PR](#the-rebake-pr) has to have passed on the
bundle the PR's head carries. A rebake whose check failed waits for a person.

### One release for a new Claude Code version

A Claude Code version that changes the prompt or the tools used to ship as two
dario releases half an hour apart. `cc-drift-watch.yml` moved
`SUPPORTED_CC_RANGE.maxTested` first. The self-hosted runner only reached the
new version once that merge had run the compat test, so the template watcher
found the changed shape on its next run and shipped the rebake as a second
release.

Now `cc-drift-watch.yml` asks the template watcher before it drafts anything.
It dispatches `cc-drift-template-watch.yml` with the new version as
`cc_version` and waits up to ten minutes for that run:

- The run pins itself to a `claude` that reports exactly that version,
  fetching the build when none does, and names it in `DARIO_CLAUDE_BIN`. The
  runner holds more than one install (the system one, and a copy under the
  tool-cache Node), so the check, the bake and the wire-drift check are
  pointed at one binary and do not depend on `PATH` order. Only a bare
  `x.y.z` that npm serves as `latest` is fetched, and neither install is
  touched.
- The build is fetched, not installed. `scripts/cc-verified-fetch.mjs`
  downloads the platform package for the runner, accepts it only with a
  signature of the npm registry over its name, version and sha512, made by a
  key kept in that script, and with a tarball that has that sha512. It then
  unpacks the one binary into the job's temp directory. No package script
  runs on the runner. If npm rotates its signing key the fetch refuses and
  the run goes on unpinned, until the new key is added to the script.
  `cc-verified-fetch-check.yml` runs the same fetch against npm's latest
  build every day, and whenever the script changes: a separate check of the
  script and the kept key against the real registry. It does not promise to
  fail first. It reads the signature of a build that is already published,
  so a release signed with a new key can reach the watcher between two
  daily runs. `live-test.yml` uses the same fetch for a pull request that
  claims a `maxTested` newer than the runner's Claude Code, and for one that
  raises `maxTested` whenever the runner holds any other version, and there a
  refusal fails the check (see [The maxTested gate](#the-maxtested-gate)).
- **The shape changed (exit 2).** The rebake PR also moves `maxTested`, lists
  the version in `test/compat-pinned.json` and carries the release note for
  the bump (`rebake-release-prep.mjs --carry-range`). `cc-drift-watch.yml`
  finds that PR, drafts nothing, and one release covers both.
- **Only the label is stale (exit 3), or nothing differs.** No PR comes out of
  the dispatched run, and `cc-drift-watch.yml` drafts its own PR, which moves
  `maxTested` and the label together as before.

A rebake carries the bump only when it can merge unattended and the claim is
about the version that was measured (`mayCarry` in
`scripts/range-bump-carrier.mjs`):

- no `bot/cc-drift-v*` PR is open;
- the upstream check passed;
- the wire-drift check passed, on the same Claude Code version the bundle was
  captured from;
- no `Wire drift detected` issue is open. The merge gate holds every rebake
  while one is, including one an earlier run filed, so a clean check in this
  run is not enough.

Otherwise the bump is left to `cc-drift-watch.yml`'s PR. A dispatch that
fails, a run that does not finish in time, and an upstream check with no
verdict all end the same way, in the two PRs this replaced.

While a rebake PR carries the bump, `cc-drift-watch.yml` does not mark the
version as checked. Its next hourly run looks again: clean once the PR has
merged, which closes the drift issue, and back to the dispatch if the PR was
closed without merging.

### The maxTested gate

A pull request that raises `SUPPORTED_CC_RANGE.maxTested` passes `live-test`
only when `scripts/check-wire-drift.mjs`, run on the PR head's own code, finds
no drift against exactly the claimed Claude Code. `live-test` is a required
check, so this holds for every way a claim reaches `master`: the
`bot/cc-drift-v*` PR, a rebake that carries the bump, and a PR written by
hand. Before it, a `bot/cc-drift-v*` bump merged on the unit suite, the
static scan and `live-test`'s other stages; the wire check ran against the new
version only after the merge, on the hourly watcher, and only once the runner
had been brought up to it.

- **Which runs.** `scripts/max-tested-wire-gate.mjs claim` compares the claim
  at the PR's base commit (read through the API) with the head's. A raise runs
  the stage; an unchanged or lowered claim does not. A base that cannot be read
  counts as a raise, so the stage runs. A comparison that does not finish with
  a readable head version fails `live-test` with the helper's error: it never
  reads as "no raise". The claim is read from the text, before any build
  (`maxTestedOf` in `scripts/_max-tested-source.mjs`): from the one `export
  const SUPPORTED_CC_RANGE = { ... } as const;` the file holds (`as const`
  optional), so an old `maxTested: '...'` left in a comment above it is not
  read. The read is not a parser. It knows that one way to write the statement
  and counts the declaring words in the raw text, comments and strings
  included, and anything else has no readable claim: the words twice, a
  commented-out copy included; a comment, a nested object, a spread or a
  computed key inside the braces; a key written twice; a value that is not a
  quoted string; an initializer that goes on past the object. Every source it
  reads is a branch of this repository's (see where `live-test` does not run,
  below). The bump the drift bot drafts and a rebake carries is written at the
  same entry (`patchMaxTested`, beside the reader), so it lands where every
  gate reads it. The unit suite holds the text's claim to the value the built
  module exports. The helper runs in the scrubbed environment, without the
  token; only the API read of the base keeps it.
- **Which binary.** For a raise, `live-test` fetches the claimed build through
  `scripts/cc-verified-fetch.mjs` whenever the runner's `claude` reports any
  other version, newer included. The earlier stages (the OAuth detector among
  them) then run against that build too.
- **What passes.** `scripts/max-tested-wire-gate.mjs verdict` passes only a run
  that exited 0, reports `drift: false` with an empty findings list, and
  measured the claimed version. A report with no findings list fails. A clean run against another version fails: it vouches for
  nothing about this claim. The check spawns `claude` against a loopback stub
  with a stub key, so it needs no credential and runs in `live-test`'s
  scrubbed, non-root environment. A failed stage lists every finding in the
  PR comment. A report past 60000 bytes, more than a comment holds, is cut
  there at a line end and says so; the run log keeps all of it.
- **What it covers.** The per-model `anthropic-beta` sets, the header set and
  values, the body key order and the `cch` gate, as the hourly watcher does.
  It does not cover the tools Claude Code offers: a tool the template restores
  from the bundle (platform-only, interactive-only, config-scoped, deferred)
  is checked by name in the binary scan, and nothing confirms it is still
  offered.
- **When the runner is offline.** `live-test` runs on the `dario-exec` row.
  With the row down the check stays queued, `fleet/verify` reads `Waiting on
  required CI`, and nothing merges. GitHub fails a job that waits a day for a
  runner; the PR then shows `live-test` red. Once the row is back, re-run the
  failed `live-test` run from the PR (Checks, or the run's page in Actions,
  then Re-run failed jobs). Do not dispatch `live-test.yml` instead: a
  dispatched run attaches its check run to the ref it was dispatched on, not to
  the PR head, and only comments, so the PR's required check stays red.
- **Where `live-test` does not run.** `live-test`'s `pull_request` run skips
  a fork's PR and a Dependabot PR, and GitHub counts the skipped job as a pass,
  so on those PRs the required check alone let a raise through unmeasured. A
  dispatch can run a Dependabot branch, but its check run lands on the
  dispatched ref, not on the PR. There, a step in `ci.yml`'s
  `validate-package-json` job, also a required check, fails a PR that changes
  `src/live-fingerprint.ts` at all: a raise, a lowered claim, a comment, a
  rename, a mode. It compares the file's entry in the PR's merge commit with
  the entry in that merge's first parent, the master it merges into, so it
  reads no claim and runs nothing the PR wrote. It is the job's first step
  after the checkout and names the merge commit by `github.sha`: the steps
  after it run scripts out of the checkout, the PR's own on these PRs, and
  none of them has run yet or can point it at another commit. A fork's change
  to that file is carried by a maintainer on a branch of this repository,
  where the stage runs; the cc-drift bot raises `maxTested` from such a branch
  already. What the step does not see is a PR that changes what the program
  does with the claim from another file, or one that edits `ci.yml` to take
  the step out: a `pull_request` run uses the PR's copy of the workflow. Both
  are in the diff a reviewer reads.
- **When the branch is old.** `live-test` runs the workflow from the PR merged
  into master but checks out the PR head alone. A branch cut before a script the workflow
  runs fails at a `branch` stage that names the script and says to merge
  master into the branch, rather than on a missing module.
- **What it trusts.** The stage, like the rest of `live-test`, runs the PR's
  copy of the workflow and the scripts, so it is a check on the code under
  review and not a lock against it.

## The rebake PR

On exit 2 the watcher bakes, checks the new bundle against upstream, and opens a
`bot/template-rebake-*` PR. Three things about that PR come from the bake itself
and not from the `--check` log:

- **What changes.** `scripts/rebake-release-prep.mjs` diffs the bundle on the
  base branch against the baked one (`describeBundleChange` in
  `scripts/drift-report.mjs`) and writes both the CHANGELOG entry and the PR's
  list from it. The bake writes the whole capture, and `--check` compares the
  tools and the replayed header values as well as their order. Those texts
  say what the bundle holds. What a request carries also depends on the proxy,
  which prefers a fresh live capture, sets some headers itself and manages some
  beta flags per request.
  Under each prompt that changed, the list shows the paragraphs it adds to the
  prompt the bundle held, one line each with a hyphen for each en or em dash,
  whether or not a capture brought them before: a paragraph that comes back is
  new to requests. A paragraph that names
  one of the bundled tools ("the Edit tool", or a tool name in backticks) is
  marked, with a note to check it. dario sends these prompts to clients that
  run their own tools, and text about Claude Code's tools may not hold for them.
- **Validation.** `scripts/rebake-upstream-check.mjs` starts the checkout's
  proxy in code (`scripts/_rebake-probe-proxy.mjs`), with the bundle as its
  only template and the proxy's own defaults for building a request: the
  caller's `DARIO_*` and `ANTHROPIC_*` variables and `~/.dario/config.json`
  take no part. It sends one request for the base model and for each
  prompt-variant family. Each request declares, by name, the bundled tools
  whose definitions the request builder uses, so the rebuilt request carries
  those definitions and the bundled prompt for its model. The proxy records
  the `/v1/messages` requests it sends upstream, and the
  script reads that record: a request that lacks the bundled prompt or a
  declared tool's bundled definition makes the run an error, not a verdict. A
  request passes when upstream answers 200 and bills it to the subscription,
  and fails when upstream rejects it or bills it elsewhere. The proxy can send
  a request again, on another seat or changed after upstream refused part of
  it, and the last answer is the one judged. A probe the proxy did not answer
  is an error too, and so is one the proxy answered itself for a reason that
  is not about a seat.
  The script borrows the subscription credential read-only
  (`DARIO_NO_TOKEN_REFRESH=1`). A PR is opened only with a verdict, pass or
  fail: the result is in the PR body and on the bundle's commit as the
  `rebake/upstream` status, and a failed check adds the `upstream-check-failed`
  label. When upstream did not judge a request (it refused the borrowed
  token, rate-limited, failed or did not answer), or the proxy had no seat to
  send one with (a borrowed token inside its expiry margin, or a seat inside a
  rate-limit window), no PR is opened and the next run bakes and checks again.
  On an error the watcher's job fails.
- **Freshness.** A bake is a snapshot, and Claude Code's remote configuration
  moves under a fixed version. An open rebake PR older than two hours is checked
  against live on every watcher run, with its own bundle as the baseline. It is
  closed, with what the check reported, when two captures in a row report drift
  and neither is the #881 residue. A fresh bake follows when live also differs
  from master; when live has returned to master's shape there is nothing to
  bake. While such a PR is open each run makes one more capture pass, and a
  second when the first reports drift.

The platform review gate merges the PR once the review approves it at its
head, the required checks pass, and the `rebake/upstream` status is a pass on a
commit of the PR whose `src/cc-template-data.json` is the one the head carries.
A failed check, or a bundle changed after the check, leaves the merge to a
person.

The bundle is captured from Claude Code and scrubbed by the bake. The prompts
and tool descriptions in it are Claude Code's wording and are not edited for
style in review: a change to them comes from a bake.

## Setting up the self-hosted runner

Any dedicated Linux host works. Hetzner / DO / EC2 / etc. The runner needs
Node 22, a logged-in `claude` CLI, and disk for a clone of the repo (~200 MB
including `node_modules`).

### Prerequisites

```bash
# 1. Node 22 + npm
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash -
sudo apt-get install -y nodejs

# 2. GitHub CLI (`gh`) — the workflow's issue-open step shells out to it.
#    Without this, --check correctly detects drift but the "Open / update
#    drift issue" step fails with `gh: command not found`.
sudo apt-get install -y gh   # or follow https://github.com/cli/cli#installation

# 3. CC + dario CLI (dario provides the headless OAuth flow)
sudo npm i -g @anthropic-ai/claude-code @askalf/dario

# 4. OAuth — manual flow for headless boxes. Run from the host's shell,
#    follow the printed URL in any browser, paste the post-login callback
#    URL back into the SSH session.
#
#    SHARE the credential with any other CC clients that auto-refresh
#    (e.g. a dario container running 24/7), and let that long-running refresh
#    authority keep the token fresh. The workflows link the credentials.json in
#    the directory that the repository secret DARIO_SEAT_POOL_DIR names into the
#    runner's own ~/.claude and ~/.dario. They read whatever's current at fire
#    time and never refresh from the runner side, so that directory can hold a
#    copy with other text in place of the refresh token. Leave the field there:
#    dario skips a credential whose refresh token is missing or empty.
#
#    History: v4.4.1 isolated the runner's credential at /root/.claude-runner
#    to avoid OAuth refresh-token rotation races between the runner and other
#    CC clients on the host. The isolation worked for races but introduced a
#    different failure: the isolated token had no refresh authority between
#    workflow fires (each <10 min, often hours apart), and Anthropic invalidates
#    refresh tokens that idle too long. Result: `invalid_grant` on every
#    workflow fire, recoverable only via interactive `dario login --manual`.
#
#    Sharing with a 24/7 refresh authority (typical setup: the docker-stack
#    dario container) fixes that. The race the isolation was protecting
#    against is rare in practice: a long-running dario refreshes proactively
#    when the access token has ~1h life remaining, so workflow runs hit a
#    fresh token and don't need to refresh themselves.
dario login --manual

# 5. Smoke test:
echo "Reply with PONG" | claude --print     # should print PONG
```

### One-time repo setup

The workflow's issue-open step calls `gh issue create --label cc-drift-template`
which fails if the label doesn't exist in the repo. Create it once before the
runner's first execution:

```bash
gh label create cc-drift-template \
  --description "Bundled CC template has drifted from live capture" \
  --color FBCA04
```

### Register the runner

In a browser: `https://github.com/<owner>/<repo>/settings/actions/runners/new`.
Pick Linux x64. GitHub prints a `mkdir`/`curl`/`tar`/`./config.sh` snippet.
Paste it into the host. At the labels prompt, type **`dario-probe`**. The
workflow gates on `runs-on: [self-hosted, dario-probe]`, so the label is
load-bearing.

### Install as a systemd service

```bash
cd ~/actions-runner
sudo ./svc.sh install $(whoami)   # run as the same user that owns ~/.claude
sudo ./svc.sh start
sudo ./svc.sh status              # → "active (running)"
```

The runner needs no root: an account of its own that can read the directory
`DARIO_SEAT_POOL_DIR` names is enough.

### Trigger once to verify

GitHub UI → Actions → **CC template drift watch (self-hosted)** → "Run
workflow." It should pick up the labeled runner within seconds and finish
within ~60s. Exit 0 (no drift) or exit 2 (issue auto-opened with the drift
report) both mean the pipeline is healthy. Exit 1 means the capture broke;
check the workflow logs.

After the first successful run, the `*/30 * * * *` cron takes over.

## When --check fires an issue

The workflow opens (or comments on) an issue labeled `cc-drift-template`
containing the `[bake]` output — the list of differing slots, sizes, tool
names. From there:

```bash
# On a maintainer machine with CC + a logged-in OAuth credential:
npm run build
node scripts/capture-and-bake.mjs   # rewrites src/cc-template-data.json
git diff src/cc-template-data.json  # review
# Open a PR with the re-bake; the auto-release pipeline publishes a patch
# version. The next clean --check cycle auto-closes the drift issue.
```

## Optional: PAT for downstream workflow triggers

Since v4.4.0, the watcher auto-opens a `bot/template-rebake-*` PR on detection. Since v4.3.0, `compat-test-self-hosted.yml` is supposed to run on PRs touching `src/cc-template-data.json`. **Without the setup below, it doesn't.** GitHub Actions has a deliberate restriction: workflows authenticated by the default `GITHUB_TOKEN` cannot trigger downstream workflow runs ([docs](https://docs.github.com/en/actions/security-for-github-actions/security-guides/automatic-token-authentication#using-the-github_token-in-a-workflow)). The auto-rebake PR is therefore invisible to compat-test, and the validation gate the v4.4.0 design promised is effectively bypassed.

To close the gap, create a fine-grained personal access token (PAT) scoped to this repo and expose it to the watcher as `DARIO_DRIFT_BOT_PAT`:

1. **Generate** at `https://github.com/settings/personal-access-tokens/new`:
   - Resource owner: your user (or org)
   - Repository access: select `dario` only
   - Permissions: **Contents: read & write**, **Pull requests: read & write**. Issue comments and closes run under the job's own token, so the PAT needs no Issues permission.
   - Expiration: whatever your security policy mandates (90 days / 1 year)

2. **Store** at `Settings → Secrets and variables → Actions → New repository secret`:
   - Name: `DARIO_DRIFT_BOT_PAT`
   - Value: the PAT from step 1

3. **Verify** on the next watcher cycle that detects drift. The auto-rebake PR's "Checks" tab should now include the `compat` job (which it didn't pre-v4.6.5).

The watcher workflow uses `GH_TOKEN: ${{ secrets.DARIO_DRIFT_BOT_PAT || secrets.GITHUB_TOKEN }}` for `gh` CLI ops, so the PAT is **optional** — the watcher keeps working without it, you just don't get compat-test gating on auto-rebake PRs (same behavior as v4.4.0 through v4.6.4). The fallback exists so a maintainer can defer the PAT setup without breaking the loop.

## Runner credential rate-limit headroom

Workflows that exercise live `dario proxy` paths (compat-test, billing canary, future end-to-end probes) all consume against the runner credential's subscription pool. The cadence assumptions are:

| Workflow | Declared cadence | Observed cadence | Requests per fire |
|---|---|---|---|
| `cc-drift-template-watch.yml` (`--check`) | every 30 min (`*/30 * * * *`) | typically every 2-4h | 1 capture (no /v1/messages traffic — MITM-only) |
| `cc-billing-classifier-canary.yml` | daily 06:30 UTC | daily | 1 small haiku request |
| `compat-test-self-hosted.yml` | per qualifying PR | per qualifying PR | ~11 small requests |

**Cron scheduler reality.** GitHub Actions' free-tier cron scheduler is best-effort, not guaranteed. The class-B watcher declares `*/30 * * * *` but in practice GitHub honors it every 2-4 hours on this repo. The liveness alarm (added v4.4.2) has its threshold set to 8h (raised from 3h in v4.7.1) to absorb this skew; anything past that is signal, not scheduler noise. If you need a tighter SLA (sub-hour), self-host the runner *and* the cron driver (e.g. a cron entry on the same host invoking `gh workflow run` directly).

At steady state, this is comfortably inside Pro/Max headroom. The failure mode to watch for is **batched firing** — manually re-triggering the same workflow several times in a single hour, or PRs landing in rapid succession that each fire compat-test. We tripped this during the v4.6.x rollout: a half-dozen manual re-runs in a 2-hour window 429'd the runner credential. Pro/Max accounts have per-hour rate caps as well as per-5h / per-7d pools, and the per-hour cap is what surfaces first.

If the runner credential is rate-limited and a workflow run reports 429s across the board, the right diagnosis order is: (a) check `claude --print` directly — if it 429s, the credential pool is dry, just wait an hour; (b) check the credential is still on a subscription account (`dario doctor`); (c) check workflow cadence assumptions haven't changed.

The runner shares its OAuth credential with any other long-running CC client on the box (typically a long-running dario container, which auto-refreshes 24/7). Sharing is intentional: a workflow that fires sparsely cannot keep its own refresh token alive: Anthropic invalidates idle refresh tokens, and `invalid_grant` then breaks every subsequent run. Letting a 24/7 refresh authority own the token rotation eliminates that failure mode at the cost of competing for the same Pro/Max headroom. With current cadence (drift-template-watch every 30 min + compat per PR + canary daily), runner-side burn on the shared account is a manageable fraction of the headroom available on a Max plan; reducing cadence further is a knob if a particular workload needs more of it.

## Why a self-hosted runner

GitHub-hosted runners can't capture CC. They have no Pro/Max subscription
session, no MITM cert trust for CC's loopback proxy, no way to authenticate
against `claude.ai/oauth`. Anything that needs real CC running against real
Anthropic has to live on a host you control with an account you've logged
in to.

The runner is read-only against the repo (`contents: read`) and only writes
to issues (`issues: write`). It cannot push, tag, or release.

## Platform-superset preservation

CC ships different tools on different platforms — currently just `PowerShell`
on Windows, but the surface grows over time. The bundled template is meant to
be a **union** across platforms, and `filterToolsForPlatform()` strips it down
at request time. So a bake on Linux must not silently drop the Windows tool
set, or Windows dario users would lose those tools on the next release.

`scripts/capture-and-bake.mjs` preserves tools from the previous bundle whose
names are listed in `PLATFORM_ONLY_TOOLS` for a platform other than the
baking host's. The merged set is re-sorted alphabetically to match CC's wire
order. The runner can therefore bake from Linux without regressing Windows
users.
