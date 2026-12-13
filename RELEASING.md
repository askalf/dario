# Releasing dario

How a release actually ships and what to verify post-publish. Process exists because **dario#143** — a regression that broke every npm-global install for four releases in a row — slipped through `npm test`, CI, and the dev loop, all of which exercise the dev tree (`node dist/cli.js …`) but never the installed bin shim.

## How releases ship

Dario uses **inline auto-release**: bumping `package.json.version` on master fires `.github/workflows/cc-drift-auto-release.yml` (display name "Auto release on version bump"), which tags `vX.Y.Z`, generates a GitHub Release from the matching `## [X.Y.Z]` CHANGELOG section, and runs `npm publish --access public --provenance` + the inline GHCR docker push in the same job.

No manual `git tag` / `npm publish` step. The version bump on master is the release.

Two kinds of PR bump the version without a person. A drift bot's PR (`bot/cc-drift-*`, `bot/template-label-*`, `bot/template-rebake-*`) is opened when Claude Code changes. Everything else merges without a bump and waits in `changelog.d/` for the release train: `.github/workflows/release-train.yml` runs at 14:33 UTC each day and, when a bullet is waiting, opens a `release: vX.Y.Z` PR cut by `scripts/release-train.mjs` (the waiting entries folded under the new heading, their files deleted, the patch version bumped, or the minor one when a waiting entry's name ends in `.minor.md`). The review gate merges the train's PR by the rules it applies to a drift bot's version bump: Redline's approval at its head, the required checks, and a version above master's. The train's rules:

- **Hold.** It opens nothing while an issue labelled `release-hold` is open, and the review gate merges no release PR of ours (the train's, a drift bot's, or one made by hand on a branch here) while it is open, including one opened before the hold. A person can still merge one. Close the issue to lift the hold: a held PR then merges on the gate's next full read of it.
- **One release at a time.** It opens nothing while a drift bot's release PR is open: that release folds the waiting notes, so a second one would carry nothing.
- **Sooner, or a minor version.** Run it by hand on master: `gh workflow run release-train.yml` for a patch, `gh workflow run release-train.yml -f level=minor` for `X.(Y+1).0`. A waiting entry named `*.minor.md` (`changelog.d/README.md`) makes any run, the daily one included, cut `X.(Y+1).0`.
- **A release PR it opened earlier** is kept while its files are exactly what that run's cut from master holds. Otherwise the run closes it, and opens a new one when a bullet is still waiting: every note the closed PR carried is in a release since, or in the PR that replaces it.

A release PR can still be made by hand, on a branch named `release-<version>` in this repository, as the checklist below describes.

Homebrew follows on its own. Once a run of the release workflow has published a release, `homebrew-tap-notify.yml` waits for npm to report the new version, then sends a `dario-release` event to [askalf/homebrew-tap](https://github.com/askalf/homebrew-tap). It is a workflow of its own so that its wait for npm does not hold the release run open: the deploy of the hosted instance starts when that run ends. The tap's bump workflow checks the npm release's integrity and provenance and opens a formula pull request. Without the `TAP_DISPATCH_TOKEN` secret, the tap still picks the release up on its six-hourly schedule.

The flow chosen because `GITHUB_TOKEN`-created releases don't fire `release:published`, so a separate workflow listening for that event would never trigger — the standalone `publish.yml`/`docker-publish.yml` that did were removed in #369 and folded inline. Cost: lost the v0.3.0-equivalent of [deepdive#3.0](https://github.com/askalf/deepdive) once via that mistake; not making it twice. A manual `gh release create` will NOT publish — only the version-bump path does.

## Pre-merge checklist (PR author / reviewer)

- [ ] `npm run build` — clean
- [ ] `npm test`: all green (339 test files via `test/all.test.mjs`)
- [ ] `package.json.version` bumped if and only if the PR is a release
- [ ] Only a release PR changes the version or adds a release heading to `CHANGELOG.md`: the release train's (`bot/release-train-*`), a drift bot's, or one made by hand on a `release-*` branch in this repository. CI fails any other PR, ours or a contributor's, that does (`scripts/check-release-authority.mjs`; dario#1450 from a fork, dario#2043 from a branch here). Such a PR puts its note in `changelog.d/` (`changelog.d/README.md`), and the daily release PR ships it.
- [ ] `CHANGELOG.md` promotes `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` with at least one bullet, and leaves `## [Unreleased]` and `changelog.d/` empty, including notes from PRs that merged while this one was open: `node scripts/fold-unreleased.mjs` moves the waiting `changelog.d/` entries and the Unreleased bullets into the release and deletes the entry files, then `git add CHANGELOG.md changelog.d`. CI fails a bump that strands a note; 6.8.7 and 6.10.3 shipped code whose notes sat in Unreleased. If one still slips through (a bot bump auto-merged on stale CI), the release job lists it under "Also in this build" and the next release does not repeat it.
- [ ] No `Co-Authored-By:` trailers in commits
- [ ] `package-lock.json` re-synced (`npm install --package-lock-only`)
- [ ] PR description names what's user-visible — copy the CHANGELOG heading body in if non-trivial

## Post-merge / post-publish smoke (NEW — was the dario#143 gap)

Most failures get caught by `npm test`. **Bin-shim invocation does not** — the dev tree, the test runner, and CI's `--help` smoke all run `node dist/cli.js` directly, never through the symlink an end user actually invokes.

Within ~10 minutes of `npm publish` completing (auto-release prints the publish line in the workflow output):

```bash
# 1. Install the just-published version globally.
npm install -g @askalf/dario@latest
# (or @<exact version> if you want to pin past a fast-follow.)

# 2. Confirm the bin-shim is reachable and the version matches.
which dario
dario --version

# 3. THE FAILURE THAT dario#143 SHIPPED — silent CLI on the installed binary.
#    These all should produce normal output. If any prints nothing and
#    exits 0, the main-entry guard is broken (or whatever new way the CLI
#    is gating itself out). Roll back immediately.
dario --help
dario doctor
dario doctor --usage          # also exercises the per-model probe path

# 4. Confirm the proxy starts and serves /health from the installed binary.
DARIO_NO_BUN=1 dario proxy &
sleep 2
curl -s http://127.0.0.1:3456/health
kill %1
```

If anything is silent, ships an `Unknown command:` error from `commands[command]` lookup, or fails to bind: stop, file an issue, ship a fix as the next patch release. **Do not assume the next user will report it** — dario has multi-day windows where a regression like this can sit on npm with hundreds of pulls before a single user types out a bug report (#143's silent-CLI was on npm for ~12 hours and exposed in dependency-free `dario doctor` runs across four releases before the report arrived).

## Hotfix releases

When a release ships broken (the dario#143 case): branch from master, fix with an entry in `changelog.d/`, and once the fix merges run the release train by hand (`gh workflow run release-train.yml`) for the next patch, then re-run the post-publish smoke above against the new version. Don't try to `npm unpublish` an already-released version: npm allows it for 72 hours but downstream caches and lockfiles are unpredictable; the fix-and-fast-follow pattern is more honest. Mention the broken version range in the new release's CHANGELOG with an explicit "anyone on vX.Y.Z to vA.B.C should upgrade" line.

## Out of scope (lessons we already absorbed)

- **CodeQL / actionlint required-status-check path filters.** Removed across dario and its sibling repos. A path-filtered required check sits as permanently-pending on PRs that don't touch the path, which blocks merges silently. Already fixed; mentioned here so a future contributor doesn't re-add a path filter.
- **Co-Authored-By trailers.** User's git log is single-author. Don't add the `Co-Authored-By: Claude …` block to commit messages.
- **Skipped pre-commit hooks.** `--no-verify` and `--no-gpg-sign` flags are not used. If a hook fails, fix the underlying issue.

## Required GitHub repo settings (verified once, set-and-forget)

| Setting | State | Why |
|---|---|---|
| `delete_branch_on_merge` | on | Auto-clean merged head branches; no stale-branch litter |
| Required status checks | `build (18/20/22)`, `validate-package-json`, `analyze`, `actionlint`, `live-test`, `test`, `docker-cap-drop-smoke` | All green before merge; `live-test` is the self-hosted check-run (#1131) |
| Auto-merge | on | PRs auto-merge once required checks clear |
| Branch protection on `master` | on | Prevent force-push, require PR review |
| npm trusted publishing (OIDC) | configured on npmjs.com for `@askalf/dario` | auto-release publishes with `npm publish --provenance` under the workflow's OIDC identity; the repo holds no `NPM_TOKEN` and must never grow one |
| `TAP_DISPATCH_TOKEN` secret | fine-grained token, `askalf/homebrew-tap` only, Contents read and write | Lets `homebrew-tap-notify.yml` send the tap its `dario-release` event (`GITHUB_TOKEN` cannot dispatch to another repository). Only that workflow's `notify` job reads it, never the release workflow. When it expires, that workflow goes red and the release itself is unaffected |
| Secret scanning + push protection | on | Catches token leaks pre-push |
| Dependabot security updates | on | Free on public repos |

## Reference

The dario#143 silent-CLI regression that motivated the post-publish smoke step:

- [Issue dario#143 — No console output since upgrading to v3.31.18](https://github.com/askalf/dario/issues/143)
- [PR dario#144 — v3.31.19 fix](https://github.com/askalf/dario/pull/144)
- [v3.31.19 CHANGELOG entry](./CHANGELOG.md)
