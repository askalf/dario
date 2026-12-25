# Contributing to dario

PRs welcome. The codebase is ~55k lines across 107 TypeScript files and stays dependency-free at runtime.

## Setup

```bash
git clone https://github.com/askalf/dario
cd dario
npm install
npm run dev   # runs with tsx, no build needed
```

## Structure

| File | Purpose |
|------|---------|
| `src/proxy.ts` | HTTP proxy server, request dispatch, rate governor, billing tag, account-pool routing (the Claude credential path since v5.0 — pool-as-primitive; subscriptions add their own stores), OpenAI-compat backend routing, SSE streaming forwarder |
| `src/cc-template.ts` | CC request template engine, forward tool mapping (`translateArgs`), reverse tool mapping (`translateBack`), `reverseMapResponse` for non-streaming responses, `createStreamingReverseMapper` for SSE streaming tool_use blocks, framework/orchestration scrubbing |
| `src/cc-template-data.json` | CC request template data (25 tools, 25KB system prompt) |
| `src/cc-oauth-detect.ts` | Auto-detect OAuth config from the installed Claude Code binary (v3.4.3+), anchored on `BASE_API_URL:"https://api.anthropic.com"` |
| `src/oauth.ts` | `dario login` token storage, refresh, credential detection, macOS keychain fallback (v3.7.0+); since v5.0 the login credential is back-filled into the pool under the reserved `login` alias |
| `src/accounts.ts` | Per-account credential storage at `~/.dario/accounts/<alias>.json` (v3.5.0+) — the backing store for the account pool, the one credential model since v5.0 |
| `src/pool.ts` | Account pool, headroom-aware selection, failover-target selection, request queueing (v3.5.0+); always constructed since v5.0 — a plain `dario login` is a pool of one |
| `src/analytics.ts` | Rolling request history, per-account / per-model stats, burn-rate, exhaustion predictions (v3.5.0+) |
| `src/openai-backend.ts` | OpenAI-compat backend credential storage and request forwarder (v3.6.0+) |
| `src/cli.ts` | CLI entry point, command routing (`login`, `proxy`, `accounts`, `backend`, `status`, `refresh`, `logout`), Bun auto-relaunch |
| `src/index.ts` | Library exports |
| `test/issue-29-tool-translation.mjs` | In-process regression test for the tool-use reverse translation layer (28 assertions, no OAuth or live proxy required) |
| `test/compat.mjs` | Live-proxy end-to-end compat suite (tool use, streaming, OpenAI compat). Requires a running `dario proxy` and authenticated Claude credentials. |
| `test/e2e.mjs` | Live-proxy end-to-end smoke suite |
| `test/stealth-test.mjs` | Live-proxy stealth suite (billing classification, thinking stripping, field scrubbing) |
| `test/oauth-detector.mjs` | End-to-end test for the OAuth detector against a real CC binary |

## Before submitting

1. `npm run build` — must compile clean.
2. `npm test` — in-process regression test for the tool-use reverse translation layer (no OAuth or upstream calls required; runs anywhere).
3. `npm audit --production --audit-level=high` — no high-severity vulnerabilities.
4. For changes that touch `proxy.ts`, `cc-template.ts`, or streaming behavior: test manually against a live proxy with `dario proxy --verbose` and then run `node test/compat.mjs` (requires valid credentials). The live suites aren't wired into `npm test` because they require credentials and consume real subscription usage.
5. No new runtime dependencies — dario's zero-runtime-deps posture is load-bearing for its audit story.
6. Keep it simple — this project's value is that it's small enough to audit.
7. No em or en dashes in the lines you add or in the PR description. CI fails them. Use a comma, colon, semicolon, parentheses or two sentences, and a hyphen for a range.

## Security issues

Do **not** open a public issue. Email **security@askalf.org** instead. See [SECURITY.md](SECURITY.md).

## Review policy

Every PR goes through at least one review round. The bar for merge is:

- **Functional.** Tests pass locally and on CI (the full `npm test` suite, not just the change's new tests).
- **Necessary.** The change solves a stated problem (linked issue, user report, or review-feedback entry). "While I was in there" changes get split into a separate PR.
- **Non-breaking by default.** Any change that removes or alters a `@stable` API per [STABILITY.md](STABILITY.md) requires a deprecation cycle — no breaking changes slip through on patch or minor releases.
- **Test coverage for behavior changes.** New flags, new code paths, new exit conditions all get at least one assertion in `test/`. Pure refactors are exempt.
- **Zero new runtime deps.** This is non-negotiable — dario's audit story depends on it. Dev-only deps (TypeScript, tsx, `@types/node`) are fine.

PRs that don't meet the bar get comments explaining why, not a silent block. If the bar seems arbitrary in a specific case, argue it in the PR — every bar item has been negotiated before.

### Provider presets

A named backend preset is not merged on a green PR alone: the list is kept to providers the maintainer can vouch for. Open an issue before writing one. [docs/routing.md](docs/routing.md#which-providers-get-a-preset) has the rule, and what a provider without a preset does instead.

### Linking an issue you didn't file

Write **`Addresses #N`**, not `Fixes #N`. A closing keyword ends the thread the moment the PR merges, and the reporter — who may still be mid-question — reads the close as the answer rather than as a keyword firing. That is what happened on #1244: it closed under the reporter while he was asking follow-ups, and had to be reopened and explained. The person who filed an issue is the one who closes it, once the fix reads right to them.

Two things enforce it. `scripts/check-issue-close-keywords.mjs` fails CI on a PR whose title, body, or any commit message on the branch would auto-close somebody else's issue — a squash merge carries the branch's commit messages as the commit body, and GitHub scans a commit message raw, backticks and all, so a keyword quoted in code is still a keyword (#1255 closed #1244 that way on its own first merge). Quoting one on purpose? Keep the word and the number apart — `Fixes` … #1244 — or drop the `#`. It and `.github/workflows/keyword-close-notice.yml` comments on one that got closed anyway, naming what closed it and inviting the reporter to reopen. The close stands — reopening every keyword-closed report would also reopen the ones that really are fixed. What was missing on #1244 was the explanation, not the open state. Your own issues and the drift watchers' bot-filed alerts are exempt — `Fixes #N` those freely.

## Release cadence

For the actual release mechanics — the inline auto-release chain in `cc-drift-auto-release.yml` (build → smoke → GHCR push → GitHub release with attested artifacts → tokenless npm publish via OIDC trusted publishing), the pre-merge checklist, and the **post-publish smoke against the installed npm bin** added after dario#143 (that's npm's bin stub, unrelated to the `dario shim` transport removed in v5.0) — see [RELEASING.md](RELEASING.md).

See [STABILITY.md](STABILITY.md) for the full policy. Summary:

- **Patch** (`5.0.x`) — bug fixes, review-feedback, drift patches. Often multiple per day during active cycles.
- **Minor** (`5.1.0`) — new flags, new exports, new endpoints. Ships when accumulated new surface justifies it.
- **Major** (`5.0.0`) — removes `@deprecated` APIs, changes `@stable` behavior. v5.0 made the account pool the one credential model (a plain `dario login` is a pool of one) and deleted the deprecated shim transport. Every major carries a migration guide — see [MIGRATION.md](MIGRATION.md).

New features default to `@experimental` for at least one minor before being promoted to `@stable`. The promotion is a CHANGELOG entry, not a code change — the JSDoc tag moves and the `CHANGELOG.md` notes the graduation.

### What becomes a GitHub release

Every version bump on `master` publishes to npm and GHCR and is cut as a regular GitHub release, so GitHub's Latest badge and `releases/latest` name the version npm serves:

- **A bot bump** (a `bot/*` branch: `maxTested` to a new Claude Code version, a template label refresh, a template rebake) ships on its own, usually within the hour. Entries waiting in `changelog.d/` and under `## [Unreleased]` are folded into it and listed in its notes. Earlier bot releases were marked pre-release, which left the badge on an older version than the one npm carried; they are not marked any more.
- **A feature or fix** lands with its entry in `changelog.d/<branch>.md` (`changelog.d/README.md`) and without a version bump; it leaves `CHANGELOG.md` alone, so no release puts it in conflict. A separate release PR (`release: vX.Y.Z`: `package.json`, `package-lock.json`, the CHANGELOG heading with the waiting entries folded under it, and their files deleted) ships what has accumulated. `.github/workflows/release-train.yml` opens it once a day, at 14:33 UTC, when a bullet is waiting, and a maintainer can run that workflow sooner for a fix people are waiting on, or with `level: minor` for a minor version ([RELEASING.md](RELEASING.md)). A feature that should ship in a minor version names its entry `changelog.d/<branch>.minor.md`, and the release that ships it is a minor one, except a drift bot's release PR that was already open when the entry merged: it folds the entry in and keeps its own version ([changelog.d/README.md](changelog.d/README.md)). One release carries several PRs, and its notes read as one story instead of one line per merge.

## Semver commitments

- `@stable` API: **never breaks** without a major bump + a minor-long deprecation cycle
- `@experimental` API: **can change in any minor**, but breaks are called out in CHANGELOG
- `@deprecated` API: **removed at the next major**, stays working with a one-shot warning until then
- Internal (unmarked) APIs: **free to change without notice** — don't depend on them

If your PR touches something at the `@stable` boundary in a way that requires a shape change, flag it in the PR title: `[STABILITY]` and propose whether it's a deprecation cycle or a new-minor addition that leaves the old surface intact.
