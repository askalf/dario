# Changelog

All notable changes to this project will be documented in this file.

<!--
Release convention: a PR adds its entry as changelog.d/<branch>.md, not
here (changelog.d/README.md). At release time, rename `## [Unreleased]`
to `## [X.Y.Z] - YYYY-MM-DD` and add a fresh `## [Unreleased]` above it.
See CONTRIBUTING for the full release checklist. A bump leaves
`## [Unreleased]` and changelog.d/ empty, notes merged while the release
PR was open included: `node scripts/fold-unreleased.mjs` moves them and
deletes the entry files, and CI fails a bump that strands one.
-->

## [Unreleased]

## [6.33.0] - 2026-12-19

- **dario now needs Node 20 or newer.** Node 18 reached its end of life in April 2025, and CI no longer builds on it. `engines` in package.json reads `>=20.0.0`, and `dario doctor` fails its Node check below 20.
- **`dario doctor` shows whether Claude Code on your machine gets the server settings dario's template records.** Anthropic's servers send Claude Code per-model settings that can change its system prompt without a release. The new *Server settings* row compares the ones Claude Code fetched on your machine with the latest ones dario's template watch recorded, and names per model family any setting added, removed or changed, and when it was fetched. Names only, never values.
- **The template watch records the server settings behind each model's prompt.** Claude Code changes a model's prompt by settings Anthropic's servers send for that model, with no release. Each capture now records those settings by name, value type and a fingerprint of the value, never the value, and the bundle keeps them (`_serverSettings`, `_serverSettingNames`). A drift report says which settings changed since the last bake, and a setting name no bake has seen is posted once to a watch issue. Requests are built as before.

## [6.32.3] - 2026-12-18

- **Claude Code 2.1.353 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.352.
- **The bundled template is labelled Claude Code 2.1.353.** It was labelled 2.1.352. Its `user-agent` value is `claude-cli/2.1.353 (external, sdk-cli)`. Its contents are still the ones captured on Claude Code 2.1.352, the release `dario doctor` and proxy startup name when they use the bundle.

## [6.32.2] - 2026-12-18

- **Fable 5.2 requests are built from the longer system prompt Claude Code 2.1.352 sends.** It names the model, adds sections on finishing work and on saved memories and notes, and swaps the paragraph on sexual content and photo edits of real people for one on building original games. The prompt also says Edit needs no prior Read for files inside the working directory; dario leaves that paragraph out of the bundled prompts it sends, because the client's own Edit runs the call and may still require the Read. dario still makes its usual edits to a prompt before sending it. The shorter prompt stays known, so a capture of it is reported as drift only after 78 captures in a row bring no other.
- **A prompt made of paragraphs Claude Code has sent before is no longer template drift.** Claude Code switches paragraphs of one model's prompt off and on again without a release, and edits others in between. The bundle remembered whole prompts only, so the prompt Claude Code went back to looked new and cut a release. The bundle now also remembers each model family's paragraphs (`_variantParagraphHashes`). A capture made only of those keeps the prompt the bundle holds, and replaces it after 78 captures in a row, the same as a prompt seen before. A capture with a paragraph never seen is still drift.

## [6.32.1] - 2026-12-18

- **The bundled Sonnet 5.5 system prompt is the one captured from Claude Code 2.1.352.** It is 6501 characters; the bundle held a 10416-character one. Requests for Sonnet 5.5 models built from the bundled template carry it.
- **The bundle's `_variantShapeHashes` field differs** in a way these notes do not break down.

## [6.32.0] - 2026-12-18

- **The Grok sign-in names the plans it works with.** `dario add grok`, the CLI help and the docs now say a paid Grok plan, Plus or higher, instead of "SuperGrok or X Premium". The docs say what xAI answers when the account approved at sign-in holds no plan (#1959).
- **Grok requests reach xAI's prompt cache more often.** dario now sends `x-grok-conv-id` on the Grok route: the client's own when it sends one, otherwise a hash of how the conversation starts, so xAI can send the later turns of a conversation to the server holding its cached prompt. A request with no id of its own and no non-empty `messages` list is sent without one, and a client's `prompt_cache_key` in the body takes precedence over the header at xAI. The Grok docs now list the models a Plus plan served in testing and how to turn off the model's thinking on `grok-4.3` (#1959).
- **The headroom floor can be soft or hard, for Claude and ChatGPT seats alike.** `--pool-headroom-floor-mode=soft|hard` (env `DARIO_POOL_HEADROOM_FLOOR_MODE`, config `pool.headroomFloorMode`). With `soft`, an explicitly set Claude floor works as a hard one while any seat is above it, and when no seat is above it a request goes to the seat with the most headroom left instead of being answered 429. With `hard`, Claude seats also stop at the implicit 2% floor, and ChatGPT seats stop at theirs. Unset, nothing changes (#2121).

- **The bundle knows one more Fable 5.2 system prompt.** Claude Code 2.1.352 sent a longer Fable 5.2 prompt on this capture, and its shape is added to `_variantShapeHashes`, so a later capture of it is not reported as drift unless 78 captures in a row, about three days of the template watch, bring no other. The bundled Fable 5.2 prompt is unchanged: the longer one tells the model that Edit needs no prior Read inside the working directory, while the bundled Edit tool still says it does, and no upstream check sends a Fable request.

- **AI/ML API has an API-key backend preset.** `dario backend add aimlapi --key=<api-key>` stores `https://api.aimlapi.com/v1`, and the `aimlapi:` model prefix routes to the configured compatible backend: the client sends `aimlapi:openai/gpt-5-mini` and the backend receives `openai/gpt-5-mini`; the prefix does not select the AI/ML API host. The proxy still uses one compatible backend, so remove any other backend before adding this one; `--base-url` still wins over the preset URL. See [routing](https://github.com/askalf/dario/blob/master/docs/routing.md#aiml-api-api-key-backend).
- **A ChatGPT seat can stop at its headroom floor.** With `--pool-headroom-floor-mode=hard` (env `DARIO_POOL_HEADROOM_FLOOR_MODE=hard`, config `pool.headroomFloorMode: "hard"`), a ChatGPT seat at or under its floor is treated as cooling until a later reading shows it above the floor or the window holding it resets, so the rest of that window is left for use outside dario. Its conversations move to another seat, failover and a pinned or sole seat pass over it, and when every seat is held a GPT request with nothing else to take it is answered 429 with `retry-after`. Off by default (#2100).
- **A ChatGPT seat can be paused.** `dario codex pause <alias>` sends it no new request, sticky conversations and failover included, until `dario codex resume <alias>`. Its sign-in and history stay, the pause outlives a restart, and a running proxy sees both commands on its next request. The admin API has the same two, and the seat shows as `paused` in the CLI and the dashboard (#2101).

## [6.31.7] - 2026-12-17

- **Claude Code 2.1.352 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.351.
- **The bundled `ReportFindings` and `ScheduleWakeup` tool definitions changed.** With the capture from Claude Code 2.1.352: `ReportFindings` (input schema) and `ScheduleWakeup` (input schema).
- **The bundled template is labelled Claude Code 2.1.352.** It was labelled 2.1.351. Its `user-agent` value is `claude-cli/2.1.352 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` field differs** in a way these notes do not break down.

## [6.31.6] - 2026-12-17

- **The bundled Opus 5.5 system prompt is the one captured from Claude Code 2.1.351.** It is 6768 characters; the bundle held a 7397-character one. Requests for Opus 5.5 models built from the bundled template carry it.
- **The bundle's `_variantShapeHashes` field differs** in a way these notes do not break down.

- **A named key can prefer a ChatGPT seat.** `dario keys create alice --seat=codex-alice` starts that key's new ChatGPT conversations on the seat with that alias while it can serve them, and on another seat otherwise. A Claude request that falls back to a ChatGPT seat is placed by the pool strategy, as before. Until now `--seat` was read for Claude seats only. A conversation stays on the seat it is on, and load does not move a request off the preferred seat. An existing key whose `--seat` is also the alias of a ChatGPT seat now prefers that seat too. See [named keys](https://github.com/askalf/dario/blob/master/docs/keys.md#a-preferred-chatgpt-seat) (#2098).

## [6.31.5] - 2026-12-17

- **The bundled system prompts follow Claude Code back to an earlier version.** When Claude Code added text to a model's prompt and later took it out, the drift watcher kept the longer prompt, because it treats every prompt it has seen before as one of two served in turn. It now counts captures in a row, and once the earlier prompt is the only one captured for about three days, it re-bakes onto it. Prompts served in turn still do not trigger a release.

- **Claude Code 2.1.351 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.350.
- **The bundled template is labelled Claude Code 2.1.351.** It was labelled 2.1.350. Its `user-agent` value is `claude-cli/2.1.351 (external, sdk-cli)`. Its contents are still the ones captured on Claude Code 2.1.349, the release `dario doctor` and proxy startup name when they use the bundle.

## [6.31.4] - 2026-12-16

- **Claude Code 2.1.350 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.349.
- **The bundled template is labelled Claude Code 2.1.350.** It was labelled 2.1.349. Its `user-agent` value is `claude-cli/2.1.350 (external, sdk-cli)`. Its contents are still the ones captured on Claude Code 2.1.349, the release `dario doctor` and proxy startup name when they use the bundle.

## [6.31.3] - 2026-12-16

- **Claude Code 2.1.349 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.348.
- **The bundled Fable system prompt is the one captured from Claude Code 2.1.349.** It is 10795 characters; the bundle held a 10496-character one. Requests for Fable models built from the bundled template carry it.
- **The bundled Fable 5.1 system prompt is the one captured from Claude Code 2.1.349.** It is 12540 characters; the bundle held a 12241-character one. Requests for Fable 5.1 models built from the bundled template carry it.
- **The bundled Fable 5.2 system prompt is the one captured from Claude Code 2.1.349.** It is 7154 characters; the bundle held a 6855-character one. Requests for Fable 5.2 models built from the bundled template carry it.
- **The bundled Haiku 5.5 system prompt is the one captured from Claude Code 2.1.349.** It is 9293 characters; the bundle held a 8994-character one. Requests for Haiku 5.5 models built from the bundled template carry it.
- **The bundled Opus 5 system prompt is the one captured from Claude Code 2.1.349.** It is 9881 characters; the bundle held a 9582-character one. Requests for Opus 5 models built from the bundled template carry it.
- **The bundled Opus 5.5 system prompt is the one captured from Claude Code 2.1.349.** It is 7397 characters; the bundle held a 7098-character one. Requests for Opus 5.5 models built from the bundled template carry it.
- **The bundled Sonnet 5.5 system prompt is the one captured from Claude Code 2.1.349.** It is 10416 characters; the bundle held a 10117-character one. Requests for Sonnet 5.5 models built from the bundled template carry it.
- **The bundled base system prompt is the one captured from Claude Code 2.1.349.** It is 6443 characters; the bundle held a 6144-character one.
- **The bundled template is labelled Claude Code 2.1.349.** It was labelled 2.1.348. Its `user-agent` value is `claude-cli/2.1.349 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` and `_variantShapeHashes` fields differ** in a way these notes do not break down.

## [6.31.2] - 2026-12-16

- **A strict JSON schema stays strict when a `/v1/responses` request falls back from Claude to ChatGPT.** It went out with `strict: false`, so ChatGPT was free to answer outside the schema the client had asked to have enforced. It now goes out with `strict: true`, as a chat schema already did. ChatGPT's strict mode does not take every schema Claude does: one with an optional property gets a `400` on that fallback, as it does from a chat request. The structured output paragraph in `docs/cli-and-endpoints.md` now says which schemas Claude enforces (#2122).

## [6.31.1] - 2026-12-16

- **The bundled Sonnet 5.5 system prompt is the one captured from Claude Code 2.1.348.** The capture in the bundle is 10117 characters; the bundle held a 6202-character one. Requests for Sonnet 5.5 models built from the bundled template use the new capture with dario's usual edits before sending: the exception for messages that are nothing but pasted text is removed, and the rule to never save a password, token or key is added to the memory section. Requests from Claude Code itself keep the prompt they arrive with, as before.
- **`_variantShapeHashes` remembers one more prompt shape for Sonnet 5.5:** the one captured for this release. A later capture of that shape is read as a known shape rather than as drift.

## [6.31.0] - 2026-12-16

- **Fable 5, Fable 5.1, Opus 5, Haiku 5.5 and Sonnet 5.5 requests are built from the system prompts Claude Code sends now.** Claude Code added text to these prompts and later took it out, and dario kept the longer versions. All five lose a paragraph about saved memories. Sonnet 5.5 also loses three more: one on making original work instead of copying a video game or a copyrighted character, one on images of people, and one on doing legitimate work after raising a concern once. dario still makes its usual edits to a prompt before sending it, and one of them keeps the rule to never save a password, token or key. Requests from Claude Code itself keep the prompt they arrive with, as before.
- **Fable 5.2 requests are built from the system prompt Claude Code sends now.** Claude Code 2.1.348 sends Fable 5.2 a shorter prompt: the capture is 6855 characters, and the one dario held was 11176. It has no paragraph naming the model and no "Finishing work" or "Memory, notes and feedback" section. dario still makes its usual edits to the prompt before sending it. Requests from Claude Code itself keep the prompt they arrive with, as before.
- **Structured output reaches a Claude model.** dario dropped `response_format` from a chat request, `text.format` from a `/v1/responses` request, and `output_config.format` from a Messages request unless `--preserve-output-format` was set, so a client that asked for JSON could get prose. A Messages schema now goes to Claude, which enforces it, and so does a chat or Responses schema with `strict: true`. In a chat or Responses request, a schema that leaves out `strict` or sets it to `false`, and JSON mode, become an instruction in the system prompt: that is best effort, so check the answer. Claude answers 400 to an enforced schema it cannot take, such as one with `minimum` or with an object that lacks `additionalProperties: false`; dario used to leave such a schema out. `--preserve-output-format` and `DARIO_PRESERVE_OUTPUT_FORMAT` are gone, and setting them does nothing.

## [6.30.5] - 2026-12-15

- **Claude Code 2.1.348 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.347.
- **The bundled `Workflow` tool definition changed.** Its description moved with the capture from Claude Code 2.1.348.
- **The bundled template is labelled Claude Code 2.1.348.** It was labelled 2.1.347. Its `user-agent` value is `claude-cli/2.1.348 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` field differs** in a way these notes do not break down.

## [6.30.4] - 2026-12-15

- **The bundled `Bash` and `Read` tool definitions changed.** With the capture from Claude Code 2.1.347: `Bash` (description) and `Read` (description).

## [6.30.3] - 2026-12-15

- **Structured output reaches a ChatGPT plan.** dario dropped `response_format` from a chat request and `output_config.format` from a Messages request when a ChatGPT model served it, so a client that asked for JSON got prose. Both are now sent to the backend. A chat schema keeps its own `strict` setting. A Messages schema is best effort: it always goes without `strict`, because it may have optional properties that ChatGPT's strict mode refuses. The answer can then miss the schema, so check it before you use it. JSON mode (`json_object`) adds one short message asking for a JSON object, because the backend refuses the mode unless the messages themselves mention JSON. An answer that is resumed after a dropped connection is finished without the format, so the rest joins what the client already has. `/v1/responses` requests already carried their format. A schema the backend does not accept is now a `400`, as it is at OpenAI (`--verbose` logs the reason); before, it was ignored.

## [6.30.2] - 2026-12-15

- **ChatGPT routing checks the configured seats' model lists before choosing a provider.** A listed model stays on the subscription while its seat cools or cannot refresh. If a catalog read fails, dario keeps the last list for that sign-in. A cold catalog failure returns a local 503 for an unprefixed GPT request only when usable credentials have never returned a list. After a 429 on a stateless request, dario can use the suffix as effort on a peer that lists the base model when the key allows that wire name. The OpenAI API fallback keeps an effort the model suffix named. A separate `reasoning.effort` on Responses stays separate from the model name. Pinned seats must list peer-owned models to serve them. Comparisons honor the key's model allowlist and use their own effort when specified. Addresses #1934.
- **Busy ChatGPT seats can share a bound stateless turn.** This is on by default under the headroom strategies once the bound seat has four open forwards or pending assignments. The stand-in must have the same fresh model list and still be less busy after taking the turn. The original binding stays in place, but the borrowed turn runs without that conversation's warm prompt cache and can use more of the plan's quota. Set `DARIO_CODEX_MAX_INFLIGHT_PER_SEAT=0` to disable borrowing. Pins, stored threads, stream resumes and native Responses turns with account-bound input or requested encrypted reasoning keep their existing placement.
- **A client that hangs up frees its slot at once.** dario stops the Claude request and gives the concurrency slot back as soon as the client is gone. A client that leaves while its request waits out the pacing gap is noticed at the end of that wait, and no Claude request is sent for it. Before, a hang-up during a streamed Claude answer went unnoticed and held the slot until the upstream timeout, five minutes by default. A few of them could fill `--max-concurrent`, and new requests then waited in the queue. With `--drain-on-close` the request is still sent and its answer read to the end.
- **A Fable refusal for want of usage credits rests Fable, not the seat.** A plan that runs Fable on usage credits alone answers it with a 429 ("Usage credits are required for this model.") while it serves every other model. dario took the whole seat out of rotation for a minute on that 429, so `--family-fallback=fable=claude-opus-5-5` found no seat for Opus and other Claude requests got a 429 or the `--pool-fallback` model. Now only that model family rests on that seat, for the stated `retry-after` or a minute.
- **`count_tokens` is never answered by ChatGPT.** With the Claude seats rate-limited and a ChatGPT seat in `--pool-fallback`, a token count ran a generation on the ChatGPT plan and returned its message. It now gets the pool's 429. A count that names a ChatGPT model ran one every time. It now gets `404 not_found_error`. `x-dario-compare` no longer runs a comparison beside a count.

## [6.30.1] - 2026-12-15

- **Stored ChatGPT responses stay with the account and user that issued them.** Signing in again on the same seat as the same account and user keeps its threads. Another account or user under that alias is refused. When dario cannot identify the issuer, a follow-up routed to ChatGPT requires a configured pin or a single seat. An ID recorded without both identity claims can continue only on its original seat with the same stored credentials. With several seats and no pin, resend the full input after a restart for each stored thread. A ChatGPT follow-up stays on its seat on an error, and keeps its native model spelling and separately supplied reasoning effort when that seat's catalog is unavailable.
- **Codex skips unavailable peers in its existing seat failover.** If a preselected seat was removed, changed sign-in, started cooling or could not refresh, dario skips it and checks the remaining configured targets. Seats near expiry can refresh before forwarding when their stored sign-in is still verifiable. A retry rejected at authentication ends there. The conversation moves only when a retry seat accepts, even if several seats declined first. When the retry loop ends locally without a configured provider fallback, it preserves a valid upstream Retry-After on the 429. This includes an expired peer whose refresh failed, where dario could previously return an upstream 401.

## [6.30.0] - 2026-12-15

- **`DARIO_PACE_MIN_MS` and `DARIO_PACE_JITTER_MS` are deprecated, as `DARIO_MIN_INTERVAL_MS` already was.** Since v4, `config.json`'s pace defaults (500 and 0) mask all three in `dario proxy`, so setting one there changes nothing. A program that calls `startProxy` without pace options still gets them until the next major release removes them. dario names any that is set in one warning at startup. Use `--pace-min` and `--pace-jitter`, `pacing.minMs` and `pacing.jitterMs` in `config.json`, or the `pacingMinMs` and `pacingJitterMs` options.
- **`--stealth` and the think-time and session-start delays are retired.** They held requests back only to imitate a person's timing. A setup that still sets one starts as before: a value that would have switched one on is named in one startup warning and otherwise ignored. `--pace-min` and `--pace-jitter` still set the gap between requests, and the TUI's Config tab no longer lists the retired rows. Named keys are now described as one key per tool or script.

- **The bundled Opus 5.5 system prompt is the one captured from Claude Code 2.1.347.** It is 7098 characters; the bundle held a 6652-character one. Requests for Opus 5.5 models built from the bundled template carry it.
- **The bundled Fable 5.2 system prompt stays the 11176-character one.** With no new Claude Code release, the capture for Fable 5.2 now returns a 6855-character prompt without the Fable 5.2 identity paragraph and without the "Finishing work" and "Memory, notes and feedback" sections. dario keeps the full prompt and treats the shorter one as another arm of the Fable 5.2 prompt, as it already does for the arms it has seen for other models.
- **`_variantShapeHashes` remembers one more prompt shape each for Fable 5.2 and Opus 5.5:** the two captured for this release. A later capture of the 6855-character Fable 5.2 shape keeps the bundled prompt and is not reported as drift.

## [6.29.9] - 2026-12-14

- **Claude Code 2.1.347 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.346.
- **The bundled `Read` tool definition changed.** Its description moved with the capture from Claude Code 2.1.347.
- **The bundled template is labelled Claude Code 2.1.347.** It was labelled 2.1.346. Its `user-agent` value is `claude-cli/2.1.347 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` field differs** in a way these notes do not break down.

## [6.29.8] - 2026-12-14

- **The image smoke and the fuzzing are scoped against the master a PR merges into.** Two more CI steps read the base commit recorded on the pull request, which can be older than master: the one that decides whether a PR owes the Docker image smoke, and the one that decides whether it is fuzzed. A diff from that commit lists what master changed since, and misses a file master changed since that the PR puts back as it was, so such a PR skipped the smoke or the fuzzing. Both now diff GitHub's test merge against its first parent, as the changelog check does since #2073.

## [6.29.7] - 2026-12-14

- **Only a release PR changes the version now, ours included.** CI's release-authority check failed a version bump only in an outside contributor's fork PR. It now fails any PR that changes the version in `package.json` or `package-lock.json`, or adds a release heading to `CHANGELOG.md`, unless its head is a release branch in this repository: the daily release PR's, a drift bot's, or one made by hand on a branch named `release-*`. The version bump advice comment no longer asks our own PRs for a bump: it tells a PR that changes shipping code that the daily release PR ships it, and a PR that bumps to take the bump out.
- **A changelog entry can ask for a minor release.** End the name of its file in `changelog.d/` with `.minor.md` (`changelog.d/feat-pool-weights.minor.md`) and the release that ships it moves the minor version (`X.(Y+1).0`) rather than the patch. The daily release PR reads it, and so does a drift bot's release PR drafted while the entry waits. A drift bot's release PR that was already open when the entry merged folds it in and keeps its own version.
- **A PR behind a release is no longer failed for that release.** CI's changelog check compared a PR against the base commit recorded on the pull request, which can be older than master. After 6.29.6 merged, #2026 failed with "this PR releases 6.29.6 without all of its notes" for a version it never touched. The check now compares GitHub's test merge with the master it merges into, as the release-authority check does since #2072.

## [6.29.6] - 2026-12-13

- **The bundled base system prompt is the one captured from Claude Code 2.1.346.** It is 6144 characters; the bundle held a 6327-character one.
- **Requests built from the bundle still tell the agent never to save a password, token or key to its memory.** The 2.1.346 base prompt dropped that sentence but kept the `# Memory` section that has the agent write facts to disk. Every exported prompt with a memory section that lacks the sentence now gets it as the section's last paragraph; the bundle stays as captured.

## [6.29.5] - 2026-12-12

- **The bundled Fable system prompt is the one captured from Claude Code 2.1.346.** It is 10679 characters; the bundle held a 10496-character one. Requests for Fable models built from the bundled template carry it.
- **The bundled Fable 5.1 system prompt is the one captured from Claude Code 2.1.346.** It is 12424 characters; the bundle held a 12241-character one. Requests for Fable 5.1 models built from the bundled template carry it.
- **The bundled Fable 5.2 system prompt is the one captured from Claude Code 2.1.346.** It is 11176 characters; the bundle held a 10993-character one. Requests for Fable 5.2 models built from the bundled template carry it.
- **The bundled Haiku 5.5 system prompt is the one captured from Claude Code 2.1.346.** It is 9177 characters; the bundle held a 8994-character one. Requests for Haiku 5.5 models built from the bundled template carry it.
- **The bundled Opus 5 system prompt is the one captured from Claude Code 2.1.346.** It is 9765 characters; the bundle held a 9582-character one. Requests for Opus 5 models built from the bundled template carry it.
- **The bundled Opus 5.5 system prompt is the one captured from Claude Code 2.1.346.** It is 6652 characters; the bundle held a 6469-character one. Requests for Opus 5.5 models built from the bundled template carry it.
- **The bundled Sonnet 5.5 system prompt is the one captured from Claude Code 2.1.346.** It is 7987 characters; the bundle held a 7804-character one. Requests for Sonnet 5.5 models built from the bundled template carry it.
- **The bundled base system prompt is the one captured from Claude Code 2.1.346.** It is 6327 characters; the bundle held a 6144-character one.
- **The bundle's `_variantShapeHashes` field differs** in a way these notes do not break down.

- **A pull request's release note goes in `changelog.d/<branch>.md`, not `CHANGELOG.md`.** Every release used to put every open pull request into conflict on the top of `## [Unreleased]`, and a pull request in conflict runs none of its CI. Each release now folds the waiting entries into its own section and deletes them; CI still accepts a bullet added to `CHANGELOG.md` directly. `changelog.d/README.md` has the format.
- **`GET /usage` lists every seat's limits and weekly pace, and `dario usage --statusline` prints each provider's lead seat as one line (#2000).** Claude and ChatGPT seats come in one shape: each window's used percent and reset, when it was measured, the Claude plan tier where the profile states it, and the seat a new conversation would go to, read from routing's own selection without giving the seat. A window is listed only when a response or a background read stated its usage; a Claude response that leaves a utilization header out no longer counts as a fresh 0% here, though routing still reads it as 0. Pace is the formula from #2000 on the seat's 7-day window, from -100 to +100, and is `null` with a reason unless the weekly measurement is under an hour old and inside the week its reset closes, since an older one misses use from outside dario and reads as ahead. The endpoint is gated like `GET /accounts`. The status line suits Claude Code's `statusLine` command, always prints one line, says so when a provider has no seat to give, and follows no redirect. Details in [docs/limits-and-pace.md](docs/limits-and-pace.md).
- **`--claude-code-only` refuses requests that are not Claude Code's (#2039).** A script or SDK started from a shell that exports `ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY` for Claude Code reached dario too and spent the subscription. With `--claude-code-only` (`DARIO_CLAUDE_CODE_ONLY=1`, or `"claudeCodeOnly": true` in `~/.dario/config.json`), a model request whose first system block carries no Claude Code billing line is refused with `403` and `x-dario-upstream-rejection: claude_code_only`, in its own wire shape, before anything goes upstream; the message says which setting refused it and how to turn it off. A named key can carry the same guard: `dario keys create <name> --claude-code-only`, `dario keys claude-code-only <name> on|off`, `claude_code_only` on `POST /admin/keys`, and a CC column in `dario keys list`. The non-model routes are not affected. `count_tokens` and Claude Code's one-token quota probe (the one request a Claude Code 2.1.346 session sends without the billing line, matched exactly) pass only for a `claude-*` model that every dispatch decision sends to Anthropic as written (a provider prefix on an alias target counts), with every fallback and any shadow comparison off, and the probe goes up as the client wrote it, `max_tokens` 1 included; `dario accounts check`, pinned to a seat with the admin token, passes too. The billing line is request text a client can copy, so this stops an accident, not an attacker: a credential only Claude Code holds is the boundary, and on loopback that needs `DARIO_API_KEY` set on the proxy ([docs/keys.md](docs/keys.md#claude-code-requests-only)).

- **The OpenAI-compatible providers are one table, `src/backend-presets.ts`.** `dario backend add`, the `openai:` / `groq:` / `openrouter:` / `minimax:` model prefixes, the MiniMax shorthand and the `/v1/models` catalog all read it, and each routes as before. A new provider is one entry there; [docs/routing.md](docs/routing.md#adding-a-provider) says what an entry holds.

## [6.29.4] - 2026-12-12

- **The bundled Sonnet 5.5 system prompt is the one captured from Claude Code 2.1.346.** The stored capture is 7804 characters; the bundle held a 6525-character one. In the default system-prompt mode, requests for Sonnet 5.5 models built from the bundled template carry it with the sentence that starts "When a message is nothing but pasted text" removed, as dario does for every bundled prompt, so the prompt sent upstream is shorter than the stored capture. The aggressive mode removes further paragraphs, and a custom prompt replaces it.
- **The bundle now records the hash of the new Sonnet 5.5 prompt in `_variantShapeHashes`,** beside the three Sonnet 5.5 hashes it already held. The drift watcher treats a capture whose prompt matches a recorded hash as a known shape rather than drift, so Claude Code serving either the new prompt or an earlier one does not open another rebake.

- **A Codex seat whose sign-in was refused stays `refresh-failed` until it works again (#2034).** It used to read `ok` once the 60-second retry wait ended. And a request that found the seat's token unexpired took that for a recovery, so the forced refresh after the backend's next 401 called the token endpoint again on every request. The failure now stays until a refresh succeeds, newer credentials are stored for the seat, or the backend accepts a request sent with those credentials or newer ones, and no request calls the token endpoint for the seat while the wait runs. The seat lists in `GET /codex` and `GET /admin/codex/accounts` add `refreshRetryInMs`, the time left before the next try, and `dario codex list --live` prints it; the dashboard no longer calls such a seat's token ok.

## [6.29.3] - 2026-12-12

- **Claude Code 2.1.346 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.341.
- **The bundled `Bash` and `Workflow` tool definitions changed.** With the capture from Claude Code 2.1.346: `Bash` (description and input schema) and `Workflow` (description).
- **The bundled template is labelled Claude Code 2.1.346.** It was labelled 2.1.341. Its `user-agent` value is `claude-cli/2.1.346 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` field differs** in a way these notes do not break down.

## [6.29.2] - 2026-12-12

- **The OpenAI API fallback now caches the system prompt.** GPT-6.2 and later models place a request's top-level `instructions` after its input, where the prompt cache does not reach, so the API billed the whole system prompt as uncached input on every turn. A Messages or Chat Completions request that dario translates and sends to the `openai` backend through `DARIO_CODEX_API_FALLBACK` now carries it as the first input item, a developer message, which is part of the cached prefix. A raw `/v1/responses` request keeps its `instructions` where the client put them, and requests to the ChatGPT seats are sent as before.

## [6.29.1] - 2026-12-11

- **The bundled `Agent` and `Bash` tool definitions changed.** With the capture from Claude Code 2.1.341: `Agent` (input schema) and `Bash` (input schema).

- **The direct MiniMax backend lists M4.** Select `MiniMax-M4` in a client that discovers models from `/v1/models`. The existing `minimax` shorthand continues to select M3.1 Flash.
- **A seat can be signed in again without removing it (#2019).** `dario codex add <alias> --force-reauth` and `dario accounts add <alias> --force-reauth` run the usual sign-in for a seat that is already stored, for one whose refresh token has died. The stored credentials are replaced only once the new sign-in completes, with a token answer that holds both tokens and a lifetime that ends on a date, and only by the same account and user: the ChatGPT account id and subject (`sub`) in the two id tokens, so another member of a Team workspace is refused, or the Claude account in the two OAuth profiles. A sign-in to another account is refused and the seat is left as it was, and so is one that cannot confirm what the seat records (a profile that could not be read, an id token without the claim); only a seat stored before dario recorded its account is not refused for it. The check and the write hold the seat file's lock, so a `remove` in another process cannot be undone by them, and a proxy's refresh of the old grant does not write over the new one, nor does its identity backfill or its shutdown flush. The `login` seat is not signed in again this way: it is kept in step with `credentials.json`, which Claude Code's own login also feeds, so `accounts add login --force-reauth` is refused before anything is requested and points to `dario login --force-reauth`, as before. Where the file system folds case, a sign-in with `dario login` now also brings a seat stored as `Login.json` in step, under that alias; before, it found only a file listed as `login`. The name given to `--force-reauth` must be the seat's name as it is listed: where the file system folds case, `work` for a seat listed as `Work` is refused and names `Work`, since writing the seat as `work` could rename its file. Both stores now list a seat whose name holds `.json`, such as `work.json-prod`, under that name; they now cut only the trailing `.json` from the file name, where they cut the first one before. A Claude seat keeps its client identity, and `--manual` works with the flag. The admin API takes `"reauth": true` on `POST /admin/codex/login/start` for the same thing, where an existing alias answered `409`; `/complete` takes the operation from the pending login, and a sign-in again is kept on the instance that started it. Before, the refresh-failure log line and the `503` a client got both said to run `dario codex add <alias>`, which refuses an alias that exists, and `dario doctor`'s re-grant advice and `dario accounts list --live` had the same dead end; they now name the flag. See [Two plans, one endpoint](https://github.com/askalf/dario/blob/master/docs/two-plans.md) and [Refresh-token grant age](https://github.com/askalf/dario/blob/master/docs/multi-account-pool.md#refresh-token-grant-age).
- **dario asks the ChatGPT backend for its model list as Codex CLI 0.177.1.** It asked as 0.167.0. The backend answers per client version, and `gpt-6.3-astra` is listed only from a newer one, so a request for it was refused as a model no provider lists. `gpt-6.3-astra` has its own row in the price table, at OpenAI's published rate ($8 in, $40 out, $0.40 cached per million tokens).

## [6.29.0] - 2026-12-11

- **A GPT request every ChatGPT seat refuses can go on to the OpenAI API (`DARIO_CODEX_API_FALLBACK`).** Set it to the most requests a UTC day may send this way and save the API key with `dario backend add openai`; only the backend under that name is used. When every ChatGPT seat refuses a request (a 429 or 5xx, a sign-in that still fails after a refresh, or all of them cooling) and the Claude pool cannot pick it up, it is sent to the backend's `/responses` under the same model name, through the translation the seats use, so Messages-shape clients are served too; a `/v1/responses` request only when it is stateless and streamed (`store: false`, `stream: true`, every input item inline, no `previous_response_id`, `conversation`, stored `prompt` or account-bound tool). A named key's allowlist must hold the model sent, a seat askable again is tried first, the client's output limit is kept (a chat completion it cut short ends with `finish_reason: "length"`), and a stream that dies part way is not resumed. Past the day's cap the client gets dario's all-providers-rate-limited 429 and the API is not called; the count is in memory and starts again on a restart. A response it served carries `x-dario-api-fallback: openai-api` and is recorded under the account `openai-api` as metered API use (claim `openai_api`, bucket `api`). Off unless set. See [Pool-exhausted fallback](https://github.com/askalf/dario/blob/master/docs/multi-account-pool.md#when-every-chatgpt-seat-refuses-the-api-key).

## [6.28.1] - 2026-12-10

- **The OAuth detector reads Claude Code builds that carry no JS source.** From Claude Code 2.1.341 the binary holds compiled code: its strings sit in a table with no keys, so the anchor `BASE_API_URL:"https://api.anthropic.com"` is gone and detection fell back to the built-in values (the right ones, so sign-in kept working, but a changed client ID would no longer have been noticed). For such a build the detector now verifies the known prod client ID: it must sit within 4 KB of a sign-in string (`/oauth/code/callback` or `/oauth/authorize`), and the dev client ID must not be in the binary. Then the known client ID, URLs and scopes are reported as detected. A rotated client ID drops out of the binary, so detection falls back and the live test reports it. Scopes and URLs cannot be read from a string table, and are the known ones.

- **A stored thread's request keeps its own seat when its answer is resumed.** When a Claude stream dies mid-answer and the same model cannot resume it, a ChatGPT seat finishes the answer. That resume arrives at dario as a new request on another endpoint, so for a `/v1/responses` request that may belong to a stored thread (one that names `previous_response_id` or does not set `store: false`) it was picked like a stateless conversation with the same opening, and could be finished by the seat load had given that conversation. The resume now carries a mark (`x-dario-stored-thread-leg`), is picked from the request's own binding, and is not placed by load. A stateless request is resumed as before. See [ChatGPT seats](https://github.com/askalf/dario/blob/master/docs/pool-keys-and-analytics.md#chatgpt-seats).
- **New ChatGPT conversations go to the least busy seat.** With several ChatGPT seats, every new conversation went to the first seat in the strategy's order that was not cooling, so a burst of independent requests piled onto one seat while the others sat idle. A new conversation is still routed on that seat, and is now forwarded to the least busy seat above the headroom floor whose own model list names the same models, counting requests being forwarded and requests given a seat that have not started forwarding yet. The order breaks ties, so an idle pool picks as before. `--pool-strategy=fill-first` and `expiring-first` keep every new conversation on the seat the strategy picked, as before. Seats with different model lists are never swapped for each other, and a seat whose list was not read in the last 10 minutes takes nothing by load until dario has read it in the background, so which models a request is routed on does not change. A conversation already on a seat stays there, and a `/v1/responses` request that names `previous_response_id` or does not set `store: false` is left on the seat the order gives. A seat signed in again under the same name has its model list read again at once; before, the list its old sign-in had read was used for up to 10 minutes. Taken from #1934 by @tumcode. See [ChatGPT seats](https://github.com/askalf/dario/blob/master/docs/pool-keys-and-analytics.md#chatgpt-seats).

- **Claude Code 2.1.341 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.337.
- **The bundled template is labelled Claude Code 2.1.341.** It was labelled 2.1.337. Its `user-agent` value is `claude-cli/2.1.341 (external, sdk-cli)`. Its contents are still the ones captured on Claude Code 2.1.337, the release `dario doctor` and proxy startup name when they use the bundle.

## [6.28.0] - 2026-12-08

- **Set separate pool headroom floors for the five-hour and seven-day windows.** `--pool-headroom-floor-5h` and `--pool-headroom-floor-7d` override the shared `--pool-headroom-floor` independently. Both overrides also have env and config equivalents. Claude seats park as they do under the shared floor, with each window compared against its own floor. ChatGPT seat ordering uses the floor for each reported window duration.

## [6.27.0] - 2026-12-08

- **An Antigravity account can serve requests, against Google's terms.** Google's Antigravity terms prohibit using its sign-in in other software and using it as a model proxy, and Google suspends an account's Antigravity access for it. `dario add antigravity [NAME] --accept-risk` does it anyway for a user who has read that: without the flag the command prints the warning and stops, and a proxy with an account stored repeats the warning at startup. The sign-in also needs the Antigravity app's OAuth client secret in `DARIO_ANTIGRAVITY_CLIENT_SECRET`: dario ships none, and without it the command stops before any sign-in URL ([Using it](https://github.com/askalf/dario/blob/master/docs/antigravity.md#using-it)). Sign-in is a Google OAuth URL whose redirect is pasted back; the account is stored under `~/.dario/antigravity-accounts`. A `/v1/chat/completions` request whose model carries the `antigravity:` prefix is translated to Antigravity's Gemini-shaped wire, sent under the Antigravity app's name, and the answer translated back, streams included. Only a model that resolves to the `antigravity:` prefix reaches the account: the name the client sends, or a `--model-alias` target that carries it. Text and function tools only: a request with an image part, another tool type or a non-text `response_format` is refused. `/v1/messages` is not served, one account serves at a time, and a named key with a daily budget is refused on this route. See [docs/antigravity.md](https://github.com/askalf/dario/blob/master/docs/antigravity.md). Addresses #1959.

## [6.26.0] - 2026-12-08

- **A Grok subscription can serve `grok-*` models.** `dario add grok [NAME]` signs in to a SuperGrok or X Premium account with xAI's device-code flow (approve a short code in a browser) and stores it under `~/.dario/grok-accounts`. A `/v1/chat/completions` request naming a `grok-*` model, or a `grok:` or `xai:` prefix, is then sent to `api.x.ai` with that account's token and answered unchanged; before, it was refused as a model no provider lists. Under a server-wide `--model`, a bare `grok-*` name is left to that override, and only a `grok:` or `xai:` prefix goes to the subscription. `dario grok list` and `dario grok remove NAME` manage the accounts. `/v1/messages` does not serve Grok models, they are not in `GET /v1/models`, one account serves at a time, a named key with a daily budget is refused on this route, and a Grok account does not count for the proxy's startup login check or for `/health`. See [docs/grok.md](docs/grok.md). Addresses #1959.

## [6.25.8] - 2026-12-06

- **The bundled Sonnet 5.5 system prompt is the one captured from Claude Code 2.1.337.** The stored capture is 6525 characters; the bundle held a 6202-character one. In the default system-prompt mode, requests for Sonnet 5.5 models built from the bundled template carry it with the sentence that starts "When a message is nothing but pasted text" removed, as dario does for every bundled prompt, so the prompt sent upstream is shorter than the stored capture. The aggressive mode removes further paragraphs, and a custom prompt replaces it.
- **The bundle now records the hash of the new Sonnet 5.5 prompt in `_variantShapeHashes`,** beside the two Sonnet 5.5 hashes it already held. The drift watcher treats a capture whose prompt matches a recorded hash as a known shape rather than drift, so Claude Code serving either the new prompt or an earlier one does not open another rebake.

- **`GET /accounts` and `GET /admin/accounts` say when each seat's weekly window resets (#2000).** Each seat in the running pool now carries `reset7dAt` / `reset7dInMs` (`reset_7d_at` / `reset_7d_in_ms` on the admin API), from the `anthropic-ratelimit-unified-7d-reset` header of its responses. The only reset reported until now was the representative window's, on most responses the five-hour one. The new fields are the weekly reset held in the seat's current reading, and both are `null` when it holds none. The reset and the `util7d` beside it are not always from the same response.

## [6.25.7] - 2026-12-04

- **Claude Code 2.1.337 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.336.
- **The bundled template is labelled Claude Code 2.1.337.** It was labelled 2.1.336. Its `user-agent` value is `claude-cli/2.1.337 (external, sdk-cli)`. Its contents are still the ones captured on Claude Code 2.1.334, the release `dario doctor` and proxy startup name when they use the bundle.

- **gpt-5.6-sol is priced at OpenAI's current published rate.** OpenAI raised it to $5 per million input tokens and $30 per million output (cache reads $0.50, 30-minute cache writes $6.25), from the $4/$20 dario still used, so `dario usage`, `/analytics`, the ledger and `dario doctor` under-stated its API-equivalent cost by a fifth on input and a third on output. OpenAI's rows carry one rate each, so earlier gpt-5.6-sol usage in the ledger and `/analytics` now reads at the new rate too. Found by the pricing drift watch (#1978).

## [6.25.6] - 2026-12-03

- **Claude Code 2.1.336 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.335.
- **The bundled template is labelled Claude Code 2.1.336.** It was labelled 2.1.335. Its `user-agent` value is `claude-cli/2.1.336 (external, sdk-cli)`. Its contents are still the ones captured on Claude Code 2.1.334, the release `dario doctor` and proxy startup name when they use the bundle.

## [6.25.5] - 2026-12-03

- **Claude Code 2.1.335 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.334.
- **The bundled template is labelled Claude Code 2.1.335.** It was labelled 2.1.334. Its `user-agent` value is `claude-cli/2.1.335 (external, sdk-cli)`. Its contents are still the ones captured on Claude Code 2.1.334, the release `dario doctor` and proxy startup name when they use the bundle.

## [6.25.4] - 2026-12-02

- **The bundled Fable system prompt is the one captured from Claude Code 2.1.334.** It is 10496 characters; the bundle held a 10135-character one. Requests for Fable models built from the bundled template carry it.
- **The bundled Fable 5.1 system prompt is the one captured from Claude Code 2.1.334.** It is 12241 characters; the bundle held a 11880-character one. Requests for Fable 5.1 models built from the bundled template carry it.
- **The bundled Fable 5.2 system prompt is the one captured from Claude Code 2.1.334.** It is 10993 characters; the bundle held a 10632-character one. Requests for Fable 5.2 models built from the bundled template carry it.
- **The bundled Haiku 5.5 system prompt is the one captured from Claude Code 2.1.334.** It is 8994 characters; the bundle held a 8633-character one. Requests for Haiku 5.5 models built from the bundled template carry it.
- **The bundled Opus 5 system prompt is the one captured from Claude Code 2.1.334.** It is 9582 characters; the bundle held a 9221-character one. Requests for Opus 5 models built from the bundled template carry it.
- **The bundled Opus 5.5 system prompt is the one captured from Claude Code 2.1.334.** It is 6469 characters; the bundle held a 6108-character one. Requests for Opus 5.5 models built from the bundled template carry it.
- **The bundled Sonnet 5.5 system prompt is the one captured from Claude Code 2.1.334.** It is 6202 characters; the bundle held a 5841-character one. Requests for Sonnet 5.5 models built from the bundled template carry it.
- **The bundled base system prompt is the one captured from Claude Code 2.1.334.** It is 6144 characters; the bundle held a 5783-character one.
- **The bundle's `_variantShapeHashes` field differs** in a way these notes do not break down.

## [6.25.3] - 2026-12-02

- **The admin reset-credit route (new in 6.25.2) uses one reset per limit, and says only what it read.** `POST /admin/codex/accounts/<alias>/reset-credit` holds the limit a reset was used on (or whose use is unresolved) for the whole ChatGPT account, every login of it included, by the window it is (its slot and length) or the flag alone, so a flag added to it, another window, the flag in place of the window or the window in place of the flag, or a reset time worked out from `reset_after_seconds` does not let a second reset through; only a usage read started after the outcome was classified (not one begun before the consume or while it was pending) that shows that limit with room releases the hold, through any login of the account; a reading that does not allow a reset is a `409` and leaves it. A reset is used only on a login whose id token names its ChatGPT account (`409` otherwise), and a token refresh that returns no id token keeps the one the login had. A model request retried after a forced refresh records what its answer shows for the login it was sent with. A limit that changes between the call's two usage reads is `409`, nothing used. A usage field that is not a JSON number (`[100]`, an object), or a time no date can hold, is no reading: `502` before a use, `usageFresh: false` after one, never a `400`. A reset list that names an id twice or has an empty id or status is not a list to act on, and a `4xx` whose body breaks off keeps its status. A seat's usage readings and reset counts are kept per login: a read made with a login since replaced under the alias (during the call, or by another process) is never shown or routed on as the new login's, and a model answer to a request sent before a seat's readings were forgotten records nothing. Reset counts are read as strictly as windows (a JSON number or a string of digits), and an answer with any part that is not valid changes nothing that was known. With `DARIO_CODEX_RESET_CREDITS_URL` set, the consume goes to `/consume` on that URL's path with its query kept. `GET /admin/codex/accounts?refresh=1` marks a seat added or replaced while its reads were out as `not read: added or replaced during the refresh`; only `read` says a seat's numbers were read during the request.
- **`dario doctor` reads a `v`-prefixed Claude Code version as the same release.** A request can name its version as `v2.1.281-beta.1` where the installed-version probe reads `2.1.281-beta.1`; with a live capture like that, doctor and startup reported template drift on the very release that made it. Separately, a bundle whose `_capturedVersion` and `_version` spelled the same release differently (one with a leading `v`) got a replay note in the template line. The leading `v` is now ignored in both comparisons.
- **Label moves and bakes read the replayed user-agent the same way.** A bake accepted a bare `claude-cli/2.1.334` user-agent, or one with the token after a prefix, that the next label move could not update, so a later label-only release failed. Both now take a user-agent that starts with `claude-cli/<release>` followed by the end of the value or whitespace, keep whatever follows byte for byte, and refuse any other shape; a bundle with no user-agent is allowed by both. The changelog note for a label move names the user-agent value actually written and the Claude Code release the bundled contents were captured on.

## [6.25.2] - 2026-12-01

- **A named key's model allowlist now holds for every fallback, not only for the model the request names.** dario checked `--models` once, against the model in the request, and then any fallback could serve the request as a model the list left out. A key allowed only `gpt-*` models was answered by `claude-sonnet-5` whenever the ChatGPT account was limited, because `--pool-fallback` names a Claude model after the GPT ones. Every fallback now picks only among the models the request's key allows, asked of the id that would go upstream (after alias and effort-suffix resolution, the server's `--model` / `--fast-model` override, and without the `[1m]` label wherever dispatch strips it): the pool fallback chain in both directions, the credits rung, the openai-compat backend, a mid-stream continuation and the family fallback. The requests dario sends back through its own front door for a continuation or a family fallback carry the key's list in `x-dario-key-models`, which only ever narrows, and the body a fallback is about to send is checked once more at each send (every pass of the Claude and credits dispatch, the ChatGPT and openai-compat routes and fallbacks); every continuation leg counts as such a replay. Under an allowlist a ChatGPT peer is a retry target, and a metered rung comes first or counts as a next option, only for an entry the key allows. With no allowed substitute the request gets what it would get with no fallback configured, usually the upstream's `429`, and when the allowlist is what left no Claude target the log says so. A ChatGPT seat whose models the key all refuses is no retry target for a limited seat either, so that seat's own `429` reaches the client. A key with no `--models` filters no fallback candidate: it falls back to the same models as before.
- **The credits rung sends its own model.** A chat-completions body with no messages comes back from the translation as the client sent it, and the credits rung sent it on with the client's model. It now always names the credits target, for every key.

- **ChatGPT seats report OpenAI's one-time rate-limit resets, and the admin API can use one.** `/backend-api/wham/usage` carries `rate_limit_reset_credits`: how many resets the account holds (`available_count`) and `applicable_available_count`. dario read that endpoint and dropped the field. It now keeps both counts and returns them as `usage.resetCredits` on `GET /admin/codex/accounts`. An answer's headers never carry them, so a seat that is serving is also read from `/wham/usage` once its counts are older than `DARIO_CODEX_USAGE_POLL_MS` (30 min); that read spends no model call and never uses a reset. `POST /admin/codex/accounts/<alias>/reset-credit` uses one: it re-reads `/wham/usage` and answers `409` unless the seat is at its limit (a window at 100%, or `limit_reached`), lists the seat's resets, consumes the first available one with a fresh `redeem_request_id`, clears the seat's cooldown and returns the credit id with the seat's new usage. A seat with no available reset, or whose token needs a refresh first, is `409`. A refusal from ChatGPT is `502` with its answer; a consume call that fails in transit is `502` with `outcome unknown` and the `redeem_request_id`, since the reset may have been spent, so read the account before calling again. The gate is the seat's usage, not `applicable_available_count`: a seat at 100% weekly with `limit_reached` false reports 0 there, and its reset still redeems and rolls the week back. dario never uses a reset on its own. Each use is audited as `reset_credit_consume`.
- **`dario doctor` no longer reports a match for a bundled template that was only relabelled.** A supported-range update moves the bundled template's version label (the `claude-cli/<v>` dario replays in `user-agent`, and the billing tag's version only when the installed Claude Code cannot be probed) to the new Claude Code release without capturing it again. The template drift check compared the installed Claude Code with that label, so on the new release with no live capture, doctor showed `cache matches installed CC` and startup skipped its drift warning. The bundle now records the release it was captured on (`_capturedVersion`, 2.1.332 for the current one), and the drift check, doctor and the startup template line compare and show that version; the line adds `replayed as CC v<label>` when the two differ. The drift message names the two versions and no longer says a background refresh will capture again, which was not so under `--no-live-capture`; that flag's startup line now says only that the refresh is skipped, no longer that the bundled template is in use (a fresh live cache stays in use). A bake records the release the capturing binary reports, prereleases included, and writes no bundle when the binary names none; the bake, its label-only target and the label writer share one release reading (`scripts/_cc-release.mjs`, the installed-version probe's pattern): the bake refuses a binary older than the bundle's label or capture release, and refuses to write an extracted version or `claude-cli/` user-agent token that is no release or would move the replay label backwards; the label-only target is the binary's release when it sorts after the label, a prerelease included, and the writer applies exactly those moves, user-agent token included. A bundle keeps one replay label: the bake refuses a capture whose extracted version and user-agent token disagree, and label moves refuse a bundle whose two disagree. What dario sends is unchanged.

- **Claude Code 2.1.334 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.333.
- **The bundled template is labelled Claude Code 2.1.334.** It was labelled 2.1.333. Its `user-agent` value is `claude-cli/2.1.334 (external, sdk-cli)`.

## [6.25.1] - 2026-11-30

- **Claude Code 2.1.333 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.332.
- **The bundled template is labelled Claude Code 2.1.333.** It was labelled 2.1.332. Its `user-agent` value is `claude-cli/2.1.333 (external, sdk-cli)`.

## [6.25.0] - 2026-11-26

- **The credits rung no longer forwards the Claude Code beta, so a funded key serves a Claude Code request.** The rung sends a plain API request and already dropped `oauth-2025-04-20` from the client's `anthropic-beta` list, but it kept `claude-code-20250219`, which Claude Code always sends. With that beta Anthropic answers a funded Console key `400 billing_required`; without it the request is served. The rung now drops both and forwards every other beta. A list that held only those two sends no `anthropic-beta` header, and a retry after a long-context rejection on the key sends none either. dario#1927.
- **The request body limit is configurable with `--max-body-mb=N` or `DARIO_MAX_BODY_MB`, in whole MiB.** It was fixed at 10 MiB, so a long session that had grown past it got `413 Request body too large` on every resend. The default stays 10, and the 413 now reports the configured limit in `max`. The body is buffered in memory, so a larger limit means a larger buffer per request. The value is a whole number of MiB written as digits only, from 1 to 128, because the body is buffered and decoded as one string. An env value that is not valid, such as `64MiB`, `6.4` or `256`, is ignored and the default applies; the same flag value, `--max-body-mb` with no value, or the flag given more than once, exits with an error naming MiB; `--max-body-mb=0` keeps the default. It is read from the flag and the env var only, not from `~/.dario/config.json`. dario#1924.

## [6.24.2] - 2026-11-25

- **Claude Code 2.1.332 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.331.
- **The bundled `ToolSearch` tool definition no longer requires `max_results`.** Claude Code 2.1.332 made it optional, with a default of 5.
- **A Claude Code tool keeps the client's top-level required fields that the bundled definition defines.** The proxy advertises the bundled definition in place of the client's, and the model's call goes back to the client under the same tool name. When the client's declaration under exactly that name requires a top-level field that the bundled schema defines but leaves optional, the outgoing tool now requires it too. A client that declares `ToolSearch` with `max_results` required, as Claude Code 2.1.331 and earlier do, gets `max_results` marked required upstream. A declaration whose name differs only in case, such as `toolsearch`, does not supply required fields to the bundled schema. In default and hybrid rebuilds, when the client declares both the exact name and a case-only alias of it with its own `input_schema`, such as `Read` and `read`, the alias goes out as its own tool with the client's schema, in either declaration order. It takes `mcp__client__read`, or a numbered variant such as `mcp__client__read_2` when the client already declares that name. A call to `Read` goes back as `Read`, a call to the alias goes back as `read`, and a forced `tool_choice` naming either one is translated to that tool's wire name; whether upstream honours a forced choice is up to upstream, and it rejects one alongside the adaptive thinking the proxy adds by default on models such as Sonnet 5. An alias that is a server-defined tool, such as an Anthropic `bash_20250124` tool named `bash` next to a custom `Bash`, goes out as declared, with its type and name: a call to `bash`, a forced choice of `bash` and a `bash` call in history keep the name `bash`, and `Bash` keeps its own route. A server-defined `bash` declared without `Bash` still maps to `Bash` as before. Merge mode still drops a client tool whose name matches a bundled tool's case-insensitively, so there `read` is not sent and a forced choice of it is dropped. A field the bundled schema does not define is not added, and the proxy does not validate the model's call against the client's schema. In hybrid mode the proxy can still fill context fields the call leaves out, such as a `sessionId` the client declares.
- **The bundled template is labelled Claude Code 2.1.332.** It was labelled 2.1.331. Its `user-agent` value is `claude-cli/2.1.332 (external, sdk-cli)`.

## [6.24.1] - 2026-11-23

- **Claude Code 2.1.331 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.330.
- **The bundled template is labelled Claude Code 2.1.331.** It was labelled 2.1.330. Its `user-agent` value is `claude-cli/2.1.331 (external, sdk-cli)`.

## [6.24.0] - 2026-11-21

- **`dario keys models <name> --models=a,b | --clear` edits an existing key's model allowlist, and a `*` may stand anywhere in an entry.** An allowlist could only be set when a key was made, so widening one meant a new key and a new secret. Entries were exact ids or `prefix*`; now `*` stands for any run of characters wherever it is (`gpt-*-astra*` allows `gpt-6-astra` and `gpt-6.2-astra`, not `gpt-6.2-sol`), and the whole id must fit. `prefix*` and exact ids match as before.

## [6.23.19] - 2026-11-20

- **Claude Code 2.1.330 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.329.
- **The bundled template is labelled Claude Code 2.1.330.** It was labelled 2.1.329. Its `user-agent` value is `claude-cli/2.1.330 (external, sdk-cli)`.

## [6.23.18] - 2026-11-19

- **Claude Code 2.1.329 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.328.
- **The bundled template is labelled Claude Code 2.1.329.** It was labelled 2.1.328. Its `user-agent` value is `claude-cli/2.1.329 (external, sdk-cli)`.

- **gpt-6.2-astra and gpt-6.2-sol are priced at their published rates.** The ChatGPT backend now lists both. Without rows of their own, `dario usage`, `/analytics` and the ledger would have costed them at gpt-5.6-terra's $2/$12 per million tokens. gpt-6.2-astra is $8/$40 and gpt-6.2-sol is $2/$10, each with cache reads at 0.05x input and cache writes at 1.25x input.

## [6.23.17] - 2026-11-19

- **Claude Code 2.1.328 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.327.
- **The bundled `ListAgents` and `ReportFindings` tool definitions changed.** With the capture from Claude Code 2.1.328: `ListAgents` (description) and `ReportFindings` (input schema).
- **The bundled template is labelled Claude Code 2.1.328.** It was labelled 2.1.327. Its `user-agent` value is `claude-cli/2.1.328 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` field differs** in a way these notes do not break down.

## [6.23.16] - 2026-11-18

- **Claude Code 2.1.327 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.326.
- **The bundled `Bash` and `ListAgents` tool definitions changed.** With the capture from Claude Code 2.1.327: `Bash` (description) and `ListAgents` (description and input schema).
- **The bundled template is labelled Claude Code 2.1.327.** It was labelled 2.1.326. Its `user-agent` value is `claude-cli/2.1.327 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` field differs** in a way these notes do not break down.

## [6.23.15] - 2026-11-16

- **Claude Code 2.1.326 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.325.
- **The bundled `Workflow` tool definition changed.** Its input schema moved with the capture from Claude Code 2.1.326.
- **The bundled template is labelled Claude Code 2.1.326.** It was labelled 2.1.325. Its `user-agent` value is `claude-cli/2.1.326 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` field differs** in a way these notes do not break down.

## [6.23.14] - 2026-11-16

- **A conversation that forwards thinking stays inside its organization when it has to change seats.** Some models bind a thinking block to the organization that produced it: sent back through a seat in another organization, the API leaves the block out and answers anyway, so the model reasons again and the prompt cache starts cold. dario forwards a genuine Claude Code client's thinking as sent (and every client's under `--passthrough`), and a sticky rebind or an in-flight 429 failover picked the next seat with no regard for that. Both now try a healthy seat of the same organization first, in the pool strategy's own order, and the rest of the pool after it. Nothing changes for a new conversation, for a seat that is still usable, for a client whose thinking is stripped, or for a pool where every seat is its own organization.
- **The proxy says when thinking was left behind.** When a conversation that forwards thinking lands on a seat in another organization, dario logs one line naming both seats. When a response lists thinking blocks the API left out of the request (`input_transformations`), dario logs one line per conversation, seat and set of reasons, and the `--log-file` record carries `thinking_dropped` and `thinking_dropped_reasons`. The list reaches the client unchanged, and no request is altered. See `docs/multi-account-pool.md`.
- **`redacted_thinking` blocks are stripped from history with the `thinking` blocks around them.** For every client but a genuine Claude Code one, dario removes thinking from history before the request goes upstream. It removed `thinking` blocks and left `redacted_thinking` ones, which sends part of a turn's thinking without the rest; the API accepts a history with all of it left out and can refuse one with a gap.
- **The test file count is 311 wherever it is stated.**

## [6.23.13] - 2026-11-15

- **A seat with no five-hour window reads `5h none`, not `5h 0%`.** A verified Ultra account has no five-hour limit, and its responses carry the weekly rate-limit headers and no `5h-*` header at all (read on a live pool on 2026-11-15; a Max seat beside it carries both). dario read the missing header as 0, which routes correctly, and printed `5h 0%`, which looks like a window nobody has used. `dario accounts list --live`, `dario doctor`, the dashboard, the terminal UI and the 429 log lines now say `none`; `GET /accounts` carries `has5hWindow` and `GET /admin/accounts` `has_5h_window`. Routing is unchanged, and a response with no rate-limit headers does not un-learn it. The dashboard sample has such a seat, its plan chips read Ultra and Max, and the README screenshots are rendered from it (#1893).
- **The proxy says when a seat is sent a usage-limit signal it does not act on.** Claude Code 2.1.325 can carry on at lower priority, or finish a turn inside a grace zone, when a limit is reached; Anthropic announces both in `anthropic-ratelimit-unified-slow-*` and `-grace-*` response headers. dario uses neither. It now writes one line per seat and kind of signal when a response carries one, so you can see that the account is being offered it.
- **The test file count is 309 wherever it is stated.** The README (two places) and the landing page said 289, and the release checklist said 77.
- **`--pool-strategy=headroom-by-plan` counts an Ultra seat by its week.** Anthropic renamed Max 20x to Ultra on 2026-10-30: a verified Ultra account has no five-hour limit and a week 10 times Pro's, beside Max at 5 times Pro every five hours and every week. The seat's tier id is still `default_claude_max_20x`, and dario counted it 20, the old five-hour multiple, so an Ultra seat was sent four new conversations for each one a Max seat got with only twice the week to spend. It now counts 10 (Max 5, Pro 1). The other strategies read each seat's own windows and are unchanged: a seat that reports no five-hour window is measured by its week alone (#1893).
- **The docs name the plans as Anthropic does now.** Pro, Max and Ultra in the README, the landing page, the FAQ, and the pool and two-plans pages; `docs/multi-account-pool.md` says how a pool of one Max and one Ultra seat behaves under each strategy.
- **An `advisor_20260301` tool is sent with the beta it needs.** dario has forwarded the entry as declared since 6.22.2, but the API accepts it only with `advisor-tool-2026-03-01`, and the template has that flag only when the Claude Code capture it came from did: the bundled template does, a live capture from an install without the advisor does not. On such an instance the request failed with `tools.0: Input tag 'advisor_20260301' found using 'type' does not match any of the expected tags` unless the client sent the flag itself or `DARIO_PASSTHROUGH_BETAS` named it. dario now adds the flag to a request it builds from the template whenever the outbound `tools` carry an advisor entry, in the position the bundled template has it. A request with no advisor entry is unchanged, and `--passthrough` and the credits rung still send only the client's own betas (#1812).

## [6.23.12] - 2026-11-13

- **Claude Code 2.1.325 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.323.
- **The bundled template is labelled Claude Code 2.1.325.** It was labelled 2.1.323. Its `user-agent` value is `claude-cli/2.1.325 (external, sdk-cli)`.

## [6.23.11] - 2026-11-12

- **Claude Code 2.1.323 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.322.
- **The bundled template is labelled Claude Code 2.1.323.** It was labelled 2.1.322. Its `user-agent` value is `claude-cli/2.1.323 (external, sdk-cli)`.

## [6.23.10] - 2026-11-10

- **Claude Desktop's third-party inference mode is refused on a Claude plan login.** Desktop's Developer → Configure Third-Party Inference → Gateway mode sends requests that dario recognised as Claude Code's own, because their identity block names the Claude Agent SDK. On a plan login it therefore forwarded the app's request, with its own tools and identity headers, on the subscription token, and the compatibility table said Desktop "should work". The mode is built for API keys, and a user who ran it this way reported account action (#1363). dario now answers such a request with a 403 (`permission_error`, `x-dario-upstream-rejection: desktop_gateway_on_plan`) before a seat is picked, with `--passthrough` as well, and sends nothing upstream. It recognises the mode by `cc_entrypoint=claude-desktop-3p` in the billing line or `claude-desktop-3p` in the user-agent. Upstream API-key mode (`ANTHROPIC_UPSTREAM_API_KEY`) forwards these requests as before. Claude Code, the Agent SDK and every other client are unaffected. [docs/account-risk.md](docs/account-risk.md#claude-desktops-third-party-inference-mode)

## [6.23.9] - 2026-11-10

- **`dario doctor --usage` and `--obedience` probe the current model of each family.** They sent their requests to Haiku 4.5, Sonnet 5, Opus 5.5 and Fable 5. The `haiku`, `sonnet` and `fable` shorthands route to Haiku 5.5, Sonnet 5.5 and Fable 5.2, so three of the four rows reported on a model most requests no longer use. Each probe now goes to the newest model of its family in the bundled model list, and follows that list when a model is added. A family named in `DARIO_SUSPENDED_MODELS` is not probed. The row labels (`Obedience (haiku)` and so on) are unchanged.

- **`dario doctor` warns when the template holds no Haiku 5.5 system prompt.** Haiku 5.5 was added to the "Prompt variants" row as a model that might share the base prompt, so a template without one read as fine. Its first capture showed a prompt of its own, which 6.23.8 bundles. A template that lacks it now warns, as it does for Fable, Opus 5 and Sonnet 5, and a template rebake whose Haiku 5.5 capture fails with nothing to keep stops instead of shipping the base prompt for that model. Requests are built the same as before.

## [6.23.8] - 2026-11-10

- **The bundled template holds a system prompt for Haiku 5.5.** It is 8633 characters, and requests for Haiku 5.5 models built from the bundled template carry it in place of the base prompt.
- **The bundle's `_variantShapeHashes` field differs** in a way these notes do not break down.

- **The template watcher checks whether Haiku 5.5 has a system prompt of its own.** Requests for Haiku 5.5 built from the bundled template carry the base prompt, and nothing had checked whether Claude Code sends that model another one, as it does for the other 5.5 models. This version changes no request: the bundled template holds no Haiku 5.5 prompt. The watcher's runs now capture Haiku 5.5 with the other models. If a capture differs from the base, a template rebake stores it and requests for Haiku 5.5 carry it from that release on. If it matches the base, nothing changes. `dario doctor` lists `haiku-5-5` in its "Prompt variants" row, as `haiku-5-5 on the base prompt` while the template holds none for it.

## [6.23.7] - 2026-11-10

- **Claude Code 2.1.322 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.321.
- **The bundled template is labelled Claude Code 2.1.322.** It was labelled 2.1.321. Its `user-agent` value is `claude-cli/2.1.322 (external, sdk-cli)`.

## [6.23.6] - 2026-11-10

- **The bundled template holds a system prompt for Fable 5.1.** It is 11880 characters, and requests for Fable 5.1 models built from the bundled template carry it in place of the Fable prompt.
- **The bundled template holds a system prompt for Fable 5.2.** It is 10632 characters, and requests for Fable 5.2 models built from the bundled template carry it in place of the Fable prompt.
- **The bundled template holds a system prompt for Opus 5.5.** It is 6108 characters, and requests for Opus 5.5 models built from the bundled template carry it in place of the Opus 5 prompt.
- **The bundled template holds a system prompt for Sonnet 5.5.** It is 5841 characters, and requests for Sonnet 5.5 models built from the bundled template carry it in place of the Sonnet 5 prompt.
- **The bundle's `_variantShapeHashes` field differs** in a way these notes do not break down.

- **Fable 5.2, Fable 5.1, Opus 5.5 and Sonnet 5.5 are each captured for their own system prompt.** Claude Code's Fable prompt names the model version, and the bundled one is captured on Fable 5, so a Fable 5.2 request built from the bundled template introduced the model as Claude Fable 5. The template watcher now captures each of the four models. A capture that differs from the prompt of its family (Fable, Opus 5 or Sonnet 5) is stored by the next template rebake, and requests for that model then carry it. Until that rebake, and for a model whose capture does not differ, requests carry the family's prompt as before. `dario doctor` lists the four in its "Prompt variants" row.
- **A cache write into the one-hour cache is priced at the one-hour rate.** Anthropic charges 2x input for it and 1.25x input for a five-minute write, and dario priced every cache write at 1.25x. dario asks for the one-hour cache on subscription traffic, as Claude Code does, so `dario usage`, `/analytics`, the ledger and key budgets read low on most cache writes: $5 per million tokens on Opus 5.5, where the write costs $8. A response says how many of its cache-write tokens went to the one-hour cache; that count is now recorded and priced. Ledger rows written before this hold no such count and stay priced at the five-minute rate. The by-key lines of `dario usage` name the one-hour share, the ledger's cells and summaries carry it as `cacheCreate1hTokens`, and the request log as `cache_create_1h`.
- **A key's dollar budget holds a request's prompt at the one-hour cache-write rate before it is sent.** The amount held for a request in flight is meant as the most it can cost. It priced the whole prompt as a five-minute cache write, which a one-hour write exceeds, so a key could pass its daily dollar budget by the difference.
- **The pricing watcher compares the one-hour cache-write column.** It read four of the five prices the published table gives each Claude model. A table that no longer has the column is reported as a change of shape.

## [6.23.5] - 2026-11-09

- **Fable 5.2, Fable 5.1, Sonnet 5.5 and Haiku 5.5 are priced at their published rates.** None of them had a row in the price table, so `dario usage`, `/analytics`, the ledger and key budgets costed every request for them at the Sonnet 4.6 rate of $3/$15 per million tokens. Fable 5.2 is $8/$40 and Fable 5.1 is $10/$50, so both read at under half their cost; Sonnet 5.5 is $2/$10 and read 50% high; Haiku 5.5 is $0.10/$0.50 and read thirty times high. A key with a dollar budget was held to the same wrong figure. The ledger stores tokens and prices them when read, so the days already recorded for Fable 5.2, Fable 5.1 and Sonnet 5.5 come out at the right rate. Recorded Haiku 5.5 days come out at its short-prompt rate, which is low for any request in them that was over 100,000 prompt tokens (next entry). Opus 4.5, Sonnet 4.5 and the three Mythos models have rows of their own too.
- **A Haiku 5.5 request over 100,000 prompt tokens is priced at its long-prompt rate.** Anthropic charges five times as much on every bucket for such a request, counting input, cache reads and cache writes toward the 100,000. The ledger files those requests under `claude-haiku-5-5[long]`, which `dario usage` and `/analytics/ledger` list as a row of its own. Haiku 5.5 rows recorded before this hold both kinds and are priced at the short-prompt rate.
- **`fable`, `sonnet` and `haiku` name Fable 5.2, Sonnet 5.5 and Haiku 5.5 before the live model catalog has answered.** The bundled model list gains `claude-fable-5-2`, `claude-fable-5-1`, `claude-sonnet-5-5` and `claude-haiku-5-5`, and `/v1/models` serves them when Anthropic's catalog cannot be reached. With the live catalog nothing changes: the short names already resolved to the newest model it lists.
- **The pricing watcher reports a published model that has no price row.** It walked only the rows dario already had, so it reported the table aligned while four models were costed at the fallback rate. It now also reads the two rows the page gives Haiku 5.5 as one model with a long-prompt rate; the second row used to parse as a model id nothing matched.
- **A tool sent to a ChatGPT-plan model keeps its optional parameters optional.** Converting a request to the Responses shape dropped the tool's `strict` field, which left it to the backend's default, and a client's optional parameters came back as required ones: an agent kept filling in an argument it had been told to leave out (#1836). On `/v1/chat/completions` a tool's own `strict` is now carried, and a tool without one goes out as `strict: false`. On `/v1/messages` a tool goes out as `strict: false` unless it asked for Anthropic's strict tool use, which is sent without the field as before.
- **dario asks the ChatGPT backend for its model list as Codex CLI 0.167.0.** It asked as 0.155.0. The backend answers per client version, so a model newer than the version named is left out of the list, and a request for it is refused as a model no provider lists (#1842). The refusal now names the version the list was asked for as, and `DARIO_CODEX_CLIENT_VERSION`, which overrides it, is in the configuration reference.
- **gpt-6.1-sol and gpt-6.1-terra are priced at their published rates.** `dario usage`, `/analytics` and the ledger costed both at gpt-5.6-terra's $2/$12 per million tokens. gpt-6.1-sol is $2/$10 and gpt-6.1-terra is $1/$5, each with cache reads at 0.05x input.

## [6.23.4] - 2026-11-09

- **The bundled Fable system prompt is the one captured from Claude Code 2.1.321.** It is 10135 characters; the bundle held a 9709-character one. Requests for Fable models built from the bundled template carry it.
- **The bundled Opus 5 system prompt is the one captured from Claude Code 2.1.321.** It is 9221 characters; the bundle held a 8795-character one. Requests for Opus 5 models built from the bundled template carry it.
- **The bundled Sonnet 5 system prompt is the one captured from Claude Code 2.1.321.** It is 14374 characters; the bundle held a 13948-character one. Requests for Sonnet 5 models built from the bundled template carry it.
- **The bundled base system prompt is the one captured from Claude Code 2.1.321.** It is 5783 characters; the bundle held a 5357-character one.
- **The bundle's `_variantShapeHashes` field differs** in a way these notes do not break down.

## [6.23.3] - 2026-11-09

- **Claude Code 2.1.321 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.319.
- **The bundled template is labelled Claude Code 2.1.321.** It was labelled 2.1.319. Its `user-agent` value is `claude-cli/2.1.321 (external, sdk-cli)`.

### Changed

- The key-socket gate logs its refusal the same way: a request on a socket whose bound named key is unknown, revoked or expired now logs one line without `-v`, with the reason and the source, as the API key check has since 6.23.2. A request on a key Unix socket has no peer address and logs `from unknown address`; the user-agent and the Access user are reported as for any other request. Never a key value.

## [6.23.2] - 2026-11-08

### Changed

- A request refused by the API key check (401) now logs one line without `-v`, with the reason (named key unknown, revoked or expired, or root key mismatch), the peer address, the user-agent and the Access-authenticated user when a Cloudflare Access gate stamped one; never a key value. The request log file already recorded one line per refused request, so the volume is the same; what was missing was anything about who sent it. A request on a key socket whose bound named key is unknown, revoked or expired is refused earlier by the key-socket gate and still logs its rejection only with `-v`, without the source details.

## [6.23.1] - 2026-11-07

- **Several tool calls in one turn keep their arguments on ChatGPT models.** The translators read a call's arguments only from its delta events, so a turn whose calls carried them only on the final events reached the client with every call empty, which Claude Code shows as `Error writing file`. Both translators now read the final events too. On the Anthropic shape, calls that open before the previous one has finished now wait their turn, so each block runs start to stop in order.
- **Compare records can expire.** `DARIO_COMPARE_KEEP_DAYS` deletes records older than that many days from `~/.dario/compare`, on start and hourly. Each record holds a whole prompt and both answers, and nothing cleared them. Off unless set, and only files named as records are touched.

## [6.23.0] - 2026-11-07

- **`x-dario-compare` on `/v1/responses` no longer takes the process down.** The tee was set through the wrapper that translates that route, so its write called itself until the string ran out of room. It now sits on the real response and records what the client received, with a character split across two writes kept whole.
- **A named key can keep what it said and what came back.** The request log holds no text on purpose, so a reader that wants to learn from the words had nothing to read. `dario keys transcript <name> on` keeps each request and answer of that key alone, as a private file under `~/.dario/transcripts`, served for 48 hours, read or not, then removed. `GET /analytics/transcripts` serves them to `--transcript-token` / `DARIO_TRANSCRIPT_TOKEN` and to nothing else: not the root key, not a named key, not the analytics token. With no token the route is off, and a key that was never armed leaves no file.

## [6.22.3] - 2026-11-07

- **`GET /analytics/requests` reads the request log back over HTTP.** `--log-file` was the one per-request record that survives a restart, but a reader in another container could only reach it by sharing the folder the credentials live in. The route serves it by byte offset, whole lines only, behind the same read-only gate as the rest of analytics, and each page carries a mark so a reader whose file was replaced goes back to the start. It answers 404 when the log is off.

## [6.22.2] - 2026-11-06

- **A client tool wearing a non-advertisable CC name no longer flips the request into remap.** `detectNonCCByTools` counts an entry whose name the bundle knows but cannot advertise (the `advisor` stub, dario#1376) while the client declares a real schema as foreign, so the preserve routes stay reachable and the client keeps its own schemas (askalf/dario#1812).
- **A client's `advisor` tool entry is forwarded instead of dropped.** An `advisor_20260301` entry was removed from the request with no error. It now goes out as declared, and a custom tool beside it goes out as `mcp__client__<name>` instead of riding a Claude Code fallback slot (askalf/dario#1812).

## [6.22.1] - 2026-11-06

- **Claude Code 2.1.319 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.318.
- **The bundled template is labelled Claude Code 2.1.319.** It was labelled 2.1.318. Its `user-agent` value is `claude-cli/2.1.319 (external, sdk-cli)`.

## [6.22.0] - 2026-11-06

- **ChatGPT seats are shared across replicas with `--pool-shared-accounts`.** A Codex account stayed on the replica that completed its login, so behind a load balancer it served from one pod and the others listed no seats (#1733). Seats now sync through a registry of their own on the lock service, under the same rules as Claude accounts: the newer login wins, then the later expiry, and a removal reaches every replica. `dario codex remove` publishes the removal first. Under `--no-claude-auth` the seats sync on their own. Usage readings and cool-downs stay per instance. **This puts ChatGPT refresh tokens on the lock service** for anyone already running the switch, so guard it as the accounts directory. **Replicas holding different subscriptions under one alias keep only the newer login**, as Claude accounts do, so give them different aliases before upgrading: seats were per replica until now, and `altman-1` is the default on each. Rebuild the Redis image or redeploy the Worker for the `/codex-accounts/*` endpoints; on an older service the seats stay per instance.

## [6.21.0] - 2026-11-04

- **An admin API login started on one replica now completes on another.** The PKCE verifier and state of a pending `/admin/login/start` (Claude) or `/admin/codex/login/start` login lived in one process, so behind a load balancer a `/complete` that landed on a different replica got `410 no pending login` (#1733). With `--pool-shared-accounts` the pending login is also kept on the refresh-lock service, stored as the account records are, for its 10 minutes and single-use across the fleet; it is removed when it completes or is replaced, a lapsed one is never served, and the cap of 64 pending logins per engine holds fleet-wide. Two replicas starting a login with no alias at once get different generated aliases, and a completion that races a restart of the same alias cannot delete or spend the restart. The Worker deletes a lapsed login at its lapse; Redis deletes it on the next start or when the hash expires at the newest lapse of any login in it, at most an hour past its own. If the service does not answer at start, the login stays on that instance alone and is logged without the secret. Without the switch no service call is made. Rebuild the Redis image or redeploy the Worker so the service serves the new `/logins/*` endpoints; an older one is logged and the logins stay per instance.
- **A Codex login no longer overwrites a seat on the instance that completes it.** That instance now answers `409` if it already holds a seat under the alias, without consuming the login, so an instance without the seat can still complete it. This applies with or without `--pool-shared-accounts`. The two `410` messages for a missing login now read `(unknown or expired): start a new login`.

## [6.20.3] - 2026-11-04

- **Claude Code 2.1.318 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.317.
- **The bundled template is labelled Claude Code 2.1.318.** It was labelled 2.1.317. Its `user-agent` value is `claude-cli/2.1.318 (external, sdk-cli)`.

- **`dario --help` fits on one screen.** It printed all 635 lines of the reference, with the Quick start at line 619. The default is now 23 lines: sign in, serve, add a ChatGPT seat, point your tools at it, the everyday commands. `dario --help --all` prints the full reference. Both now say dario serves a Claude or a ChatGPT subscription.

## [6.20.2] - 2026-11-03

- **Claude Code 2.1.317 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.316.
- **The bundled template is labelled Claude Code 2.1.317.** It was labelled 2.1.316. Its `user-agent` value is `claude-cli/2.1.317 (external, sdk-cli)`.

## [6.20.1] - 2026-11-02

- **The thinking share covers GPT traffic too.** Codex requests recorded 0 thinking tokens, so `dario usage`, `--by-key` and `/analytics` were blind on every ChatGPT-subscription lane. The engine's `output_tokens_details.reasoning_tokens` (counted inside output, like Claude's thinking) is now read on both GPT routes, the translated Messages route and the Responses passthrough, and lands in the same `thinkingTokens` the ledger keeps per day, model and consumer; a count above the output is capped at it. Rows written before read as before.

## [6.20.0] - 2026-11-02

- **`dario usage` says how much of the output was thinking, and what it cost.** On Claude traffic, thinking tokens are now read from the usage block upstream returns (`output_tokens_details.thinking_tokens`, streaming and buffered alike) instead of estimated from the text of thinking blocks, which current models return empty by default, so the estimate read zero exactly where thinking was largest. The ledger keeps the count per day, model and consumer (older rows read as 0; the file format is unchanged), the usage block gains a `Thinking:` line with the share of output tokens and the dollars at output rates, `--by-key` shows each key's share, and `/analytics` carries `thinkingCost` and `tokens.thinking` in `lifetime`. Measured on one desk's traffic before this change: a 200-word status update written by Opus 5.5 at its default effort was 1,136 output tokens, 939 of them thinking; the same request at `output_config.effort: low` was 243, so the share is the number to look at before reaching for a cheaper model.
- **Named keys carry a default effort.** `dario keys create <name> --effort=low`, or `dario keys effort <name> low` on an existing key (`--clear` removes it; `POST /admin/keys` takes `effort`, `POST /admin/keys/<name>/effort` sets or clears it), sets the effort the key's requests run at when they name none themselves. Resolution per request: the model-name suffix, then the `--effort` / `DARIO_EFFORT` pin, then the client's own field (`output_config.effort`, `reasoning_effort`, `reasoning.effort`), then the key's default, then the `high` fallback; so a client that chose is never overruled by a default and the operator's pin still wins, as before. Claude path: `output_config.effort`; Codex path: `reasoning.effort`, on the translated route and on the Responses passthrough Codex CLI uses (added to the client's `reasoning` object, the rest kept). On Codex a client's `thinking.budget_tokens` counts as its choice, and the proxy pin does not apply there (it never has). Under a `client` pin the key's default still fills in. A model-name suffix on a Responses request to a Codex model now reaches the wire as `reasoning.effort`; the passthrough used to drop it. `dario keys list` gains an EFFORT column; `GET /admin/keys` and `dario keys --json` carry `effort`; an unknown level on disk is dropped like a malformed cap.
- **Public text no longer names the private host and peers dario runs beside.** Workflow comments, the issue and warning text the watch workflows publish, docs, code comments and the `--json` help line describe hosts, consumers and peer services generically; the help line that named one Discord bot now says "status bots". No behavior changes.
- **`--system-prompt partial` removes the code-comment rule from the Fable prompt.** It was left in, so Fable requests in partial mode went out unchanged. The rule is swapped for the same "be thorough" instruction partial puts in the other prompts. The base prompt (Claude Code 2.1.316) and the Opus 5 prompt carry no constraint partial targets, so partial still sends those unchanged.
- **`--system-prompt partial` removes whole sections from the Sonnet 5 prompt.** It removed only the `# Tone and style` and `# Text output` headings and left the text under them, and some Doing-tasks bullets it removed took the next bullet with them, such as "Prefer editing existing files to creating new ones." It now removes both sections in full and only the targeted bullets. `aggressive` removes the whole `# Executing actions with care` section the same way.

## [6.19.2] - 2026-10-31

- **The bundled Fable system prompt is the one captured from Claude Code 2.1.316.** It is 9709 characters; the bundle held a 9804-character one. Requests for Fable models built from the bundled template carry it.
- **The bundled Opus 5 system prompt is the one captured from Claude Code 2.1.316.** It is 8795 characters; the bundle held a 8891-character one. Requests for Opus 5 models built from the bundled template carry it.
- **The bundled base system prompt is the one captured from Claude Code 2.1.316.** It is 5357 characters; the bundle held a 5453-character one.
- **The bundle's `_variantShapeHashes` field differs** in a way these notes do not break down.

## [6.19.1] - 2026-10-31

- **Claude Code 2.1.316 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.314.
- **The bundled template is labelled Claude Code 2.1.316.** It was labelled 2.1.314. Its `user-agent` value is `claude-cli/2.1.316 (external, sdk-cli)`.

- **Replicas can share one account list** ([#1733](https://github.com/askalf/dario/issues/1733)). With `--pool-shared-accounts` (`DARIO_POOL_SHARED_ACCOUNTS=1`) and the refresh lock configured, instances keep their Claude accounts in a registry on the lock service. At startup, before the pool loads, an instance merges the registry with its accounts directory, so a second pod that boots on an empty volume starts with its peers' accounts and reports ready. Every 15 seconds after that, and at once after an admin API login or removal, it merges again and updates the running pool, so an account added or removed on one instance is added or removed on all of them. Per alias the newer login wins, then the later expiry. A removal leaves a marker that beats every earlier login, so a replica that was offline cannot publish a removed account back, a restart does not restore a removed `login` account from `credentials.json`, and a later login beats the marker. `dario accounts remove` publishes the removal before it deletes the file, removes nothing while the service cannot be reached or while the registry holds a later login for the alias, and keeps a file holding a login made after the removal. `GET /accounts` gains a `sharedAccounts` block. The registry holds every seat's credentials and keeps them, so guard the lock service like the accounts directory. Claude seats only; it fails open. Both lock services gain `/accounts/list`, `/accounts/<alias>/put` and `/accounts/<alias>/remove`: rebuild the Redis image or redeploy the Worker. New `src/account-sync.ts`; `test/account-sync.mjs` runs two and three replicas against both services, and `test/account-sync-startup.mjs` starts a proxy whose login the registry removed.
- **Docs: the Kubernetes example's liveness probe hits `/livez`.** It hit `/health`, which answers 503 until an account is loaded, so a pod waiting for its first account was restarted in a loop; the text above the example already said `/livez`. `docs/docker.md` also says how to reach the admin API of a pod that is not ready (`kubectl port-forward pod/<pod>`, or a Service with `publishNotReadyAddresses: true`), and its replicas note points at the refresh lock and the shared account list instead of saying to keep one replica. The README and the landing page count 284 test files.

## [6.19.0] - 2026-10-30

- **A replica no longer refreshes with a token its peer already rotated** ([#1733](https://github.com/askalf/dario/issues/1733)). The lock service kept a refresh's credentials for 5 minutes, and replicas tick on their own 15-minute phase, so a replica that came back later took the lock and got `invalid_grant`. Both bundled lock services now keep them for 30 days and serve a read-only `POST /lock/<alias>/peek`; every instance checks it at startup and on each tick before deciding to refresh. A newer login always beats an older one, so a re-login on one replica is never overwritten by another still holding the old grant. The same order applies when an instance adopts credentials, mirrors `login` into `credentials.json`, and reconciles the two at startup. Rebuild the Redis image or redeploy the Worker to get the fix.
- **A refresh waits out a lock-service outage while the token has time left.** With the lock service unreachable, dario now puts the refresh off to a later tick while the access token has more than 20 minutes left, and refreshes on its own only inside that. It used to refresh at once.

## [6.18.4] - 2026-10-30

- **Claude Code 2.1.314 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.312.
- **The bundled template is labelled Claude Code 2.1.314.** It was labelled 2.1.312. Its `user-agent` value is `claude-cli/2.1.314 (external, sdk-cli)`.

## [6.18.3] - 2026-10-29

- **Security: a web page can no longer spend an unkeyed proxy's subscription or clear its overage halt (GHSA-8597-qw9p-v9jx, reported by DavidCarliez and, independently, EQSTLab).** CORS stops a page from reading a response, not from sending the request. A `fetch(..., { mode: 'no-cors' })` POST with a `text/plain` body is a CORS simple request, so it skips the preflight, and an unkeyed dario parsed the body as JSON and forwarded it upstream with the operator's OAuth token: any site open in a browser on the same machine could run prompts on the subscription, and a POST to `/admin/resume` cleared the overage halt the same way. A state-changing request a page on another origin sends is now refused with a 403 before its body is read. `Sec-Fetch-Site` decides, and a browser too old to send it falls back to comparing `Origin` with `Host` (the algorithm of Go's `net/http` CrossOriginProtection); dario's own origin and `DARIO_CORS_ORIGIN` pass. DNS rebinding, which makes the attacking page same-origin, is closed too: without `DARIO_API_KEY`, every request must name dario by `localhost`, a `*.localhost` name, an IP address, the `--host` address or the `DARIO_CORS_ORIGIN` host. That check reads `Host` whether or not a request carries browser headers, because a rebound page's GET sends neither `Origin` nor `Sec-Fetch-Site` and looks exactly like curl. SDKs, curl, CLI clients and the dashboard reaching dario at localhost or an IP address see no change, and the cross-origin check never judges a request with neither header. A client that reaches an unkeyed dario by another name (`host.docker.internal`, an `/etc/hosts` alias) now gets a 403 that says what to set: `DARIO_API_KEY`, or that host in `DARIO_CORS_ORIGIN`. A web UI or browser extension that POSTs to dario from its own origin now needs that origin in `DARIO_CORS_ORIGIN` (`chrome-extension://<id>` works). Every earlier release run without `DARIO_API_KEY` is affected; on those, setting a key closes the hole, since a page cannot attach it to a request it was never given. New `src/browser-guard.ts`; tests `test/browser-guard.mjs` and `test/browser-guard-proxy.mjs` (the second drives a real proxy with raw requests and fails 20 of 39 checks on 6.18.2).
- **Docs: the README and the landing page caught up.** The test count (280 files, not 241), the source file count (86), and the watcher count (ten since `cc-oauth-health` retired) were stale. Cross-plan failover is now described as what a `--pool-fallback` chain does, not as the default. `headroom-by-plan`, `--family-fallback` and key sockets, all shipped since the last pass, are now mentioned where their neighbours are. Three contributors were missing from the table (#1262, #1376, #1450). `docs/commands.md` listed the `--pool-fallback` and `--family-fallback` rows twice. The 6.18.0 entry below dated `--pool-shared-state` to 6.12.7; it shipped in 6.0.34.

## [6.18.2] - 2026-10-27

- **Claude Code 2.1.312 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.311.
- **The bundled template is labelled Claude Code 2.1.312.** It was labelled 2.1.311. Its `user-agent` value is `claude-cli/2.1.312 (external, sdk-cli)`.

## [6.18.1] - 2026-10-27

- **A ChatGPT (codex) conversation now reaches its prompt cache: every request carries its `prompt_cache_key` as the `session-id` header.** The backend's prompt cache lives on individual machines, and a request is routed to the machine that holds a conversation's prefix by that header; the Codex CLI sends its session id there on every turn, with the same value as its `prompt_cache_key`, plus `thread-id` and `x-codex-routing-hint: model=<model>`. dario sent none of them, so a conversation's turns scattered across machines and read a cached prefix only when one happened to land where an earlier turn wrote it. Measured with the cache trace on a review loop (turns a few seconds apart, every input a strict extension of the last): 8 of 23 turns read anything, and what they read was a snapshot several turns old. Both wire shapes and the raw `/v1/responses` path, so a Codex CLI session through dario gets its affinity back too (dario rebuilds the headers and had dropped it). A key that is not header-safe goes as a stable digest.
- **A pool-exhausted request the ChatGPT subscription served is now counted.** The `--pool-fallback` route to a codex seat (a drained or rate-limited Claude pool, both wire shapes) passed no reporter to the seat, so a request it served was in no `/analytics` row, no `--log-file` line and no ledger entry: the proxy served GPT and counted only the drained pool. The row, the seat's served count and its decline reset are now one function shared with the codex route, filed under the substituted model and the request number the console line carried, cache trace included.

## [6.18.0] - 2026-10-27

- **Cache trace: why a ChatGPT (codex) turn missed the prompt cache, not only how much it read.** Every request on that path now records, next to its cached tokens, what it shared with the previous request on its `prompt_cache_key`: the gap in milliseconds, whether its input extends the previous one item for item and where it diverged if not, and whether the seat or the model, system prompt and tool names changed. Hashes and counts only. It rides on the `/analytics` row as `cache`, on the `--log-file` record as `cache_*`, and as one stdout line per request with the new `--cache-trace` flag or `DARIO_CACHE_TRACE=1` (and under `-v`). Docs: `docs/analytics.md` "The cache trace".
- **Docs: the multi-instance page no longer says there is no shared-state mode.** Its closing section predated `--pool-shared-state` (6.0.34). It now says what the lock and the shared state cover, what is still per instance (ChatGPT seats, the ledger, the overage halt), why routing does not read Redis on the request path, and where to ask for the rest (#1733).

## [6.17.2] - 2026-10-26

- **The bundled `Bash` tool definition changed.** Its description moved with the capture from Claude Code 2.1.311.
- **The bundled `anthropic_beta` flags are in the order captured from Claude Code 2.1.311.**
- **The bundled `x-stainless-runtime-version` header value is `v26.12.1`.** It was `v26.3.0`.

## [6.17.1] - 2026-10-26

- **Claude Code 2.1.311 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.310.
- **The bundled template is labelled Claude Code 2.1.311.** It was labelled 2.1.310. Its `user-agent` value is `claude-cli/2.1.311 (external, sdk-cli)`.

- **Homebrew.** `brew install askalf/tap/dario` installs the same npm release through a tap whose formula follows the registry; the README, the landing page and the returning guide show it beside the npm line.
## [6.17.0] - 2026-10-26

- **A credits rung in the failover chain.** A `--pool-fallback` entry written `credits:<model>` names the API credits a Max plan includes as a rung: when every seat is drained or cooling and no subscription rung can serve, the request goes to `api.anthropic.com` on the Messages path as a plain API request on the key in `DARIO_CREDITS_API_KEY` (env only, never a flag), the client's own body with the model swapped, `x-api-key`, no Claude Code template and no OAuth beta, both wire shapes. The response says `x-dario-pool-fallback: credits:<model>`; `/analytics`, `/metrics` and the dashboard file it under a new bucket, `credits`, next to extra usage and API key; the ledger counts it as metered, as spent; and the overage guard does not halt on it. A subscription rung still goes first; between this rung and an openai-compat backend the chain's own order decides, and a tier map takes it too (`opus:credits:claude-opus-5`). Opt-in twice: without the key the entry is inert, the startup line says so and `dario doctor` says so in its Failover line. Nothing changes for a chain that names no such entry.
- **A dashboard at `/analytics/ui`.** One page served by the proxy, nothing loaded from outside it: the seats with their headroom and reset timers, who paid for the last hour, the live request tail, the timing split, spend per model and per consumer with a range switch, keys and their daily budgets, and the overage halt with a Resume button. It reads what the TUI reads (`/analytics`, `/accounts`, `/codex`, `/health`, `/analytics/ledger`, `/admin/keys`, `/analytics/stream`) with the analytics token or an API key, in light or dark, on a phone or a wall display, and every chart has a table view. The seats panel needs an API key, since `/accounts` refuses the read-only token. `/analytics/ledger` now also carries `priced`, every row as USD at that day's rate, so the page (or anything else charting the table) needs no price list of its own. `/analytics` carries two more fields for it: `window.perFiveMinutes`, the hour in twelve bins, so the sparkline is the whole hour and not the stream's 50-record replay; and `overage`, the halt state, so a viewer with the read-only token who missed a resume event is not left on a stale halt. `predictions` gains `totalTokenBurnRate`, every token kind with cache reads and writes, beside `tokenBurnRate`, which has always been input and output only; `/metrics` gains `dario_burn_total_tokens_per_minute` the same way, and the burn tile says which of the two it shows. `/analytics/view` and `/analytics/donuts.svg` are unchanged.
- **Releases cut by a bot are marked pre-release.** A bot bump (the `maxTested` range, the template label, a template rebake) still publishes to npm and GHCR as latest, and its notes list everything that shipped in it, but on GitHub it no longer takes the Latest badge: that stays on the newest release a person cut, as does anything that reads `releases/latest`. The `maxTested` bump now also carries the template label refresh for the same Claude Code version, so one release tracks a version where two did before.
- **A landing page at <https://askalf.github.io/dario/>.** The Pages site that carried only the wire-drift feed now opens on a page: what dario is, the 60-second start, the dashboard, why people pick it, the routing table, the risk answer, the trust facts and the docs. It ships from the same job as the feed (`drift-feed.yml`, since a Pages deploy replaces the whole site), loads nothing from a third party, and `test/site.mjs` checks that every link on it resolves to what that job ships. The README shows the dashboard; `scripts/readme/dashboard.mjs` renders the two screenshots from the shipped page. Under `/tools/`, one page per tool (Claude Code, Cursor, Aider, Cline, Codex CLI, the SDKs and the rest), generated from `docs/tools.md` by `scripts/site-tools.mjs` when the site is built, so the setup for a tool lives in one place; `test/site-tools.mjs` checks every page and every link on it.
- **The README and the landing page lead with the order of spending and the receipt.** Since October 2026 a Max plan includes monthly API credits spent through a Console key, so "every other tool bills you again" was no longer the whole story. The hero now says what dario does with every request: seats with headroom first, then the fallback chain you configure (the other plan on a 429, a metered backend last), and a ledger of who paid for what. A FAQ entry covers the credits with Anthropic's own numbers; the package description and the who-its-for doc follow.

## [6.16.0] - 2026-10-25

- **A long answer is no longer cut off at five minutes while it is still streaming.** The upstream timeout ran over the whole request, so an agent turn that streamed for more than 300 s was aborted mid-stream: the mid-stream guard then sent the full prompt again to continue, or the answer was truncated when a `tool_use` block was open. The timeout now caps the wait until the response starts streaming, as before, and once a `2xx` body is being read it is the longest gap allowed between two chunks; a stream that goes quiet still ends 300 s after its last chunk. This covers the Claude path, both ChatGPT seat paths, the OpenAI-compat backend, and the family-fallback and continuation loopback legs. The value is now settable with `--upstream-timeout=MS` (env `DARIO_UPSTREAM_TIMEOUT_MS`, default 300000). Nothing sent upstream changes.
- **A request that fails over to another seat names that seat in its body.** When a `429`, `401` or `403` moved a Claude pool request from seat A to seat B, dario switched the bearer token and the `x-claude-code-session-id` header but sent the body it had built for A, so B received A's `device_id` and `account_uuid` in `metadata.user_id` and a `session_id` that disagreed with its own header. The failover now rebuilds `metadata.user_id` from B's identity and the session id B's header carries, and stamps `cch` again where a seed applies. A request that does not fail over is sent byte for byte as before; a passthrough body is the client's and is left alone.
- **`docker stop` shuts dario down cleanly instead of waiting out the timeout.** Under Node the CLI relaunches itself under Bun and waits; that wrapper never passed SIGTERM on. In the container it is PID 1, so the signal was dropped, Docker waited the full stop timeout and then SIGKILLed both processes, and the drain and the ledger and key flush never ran. The wrapper now forwards SIGTERM and SIGINT to the Bun child and exits with the child's code. An idle container stops in under a second (was the whole timeout, exit 137). Shutdown also runs once when a terminal Ctrl+C reaches the child twice.
- **`--pool-strategy=headroom-by-plan`, opt-in: headroom routing that counts each seat by its plan size.** A Max Nx seat's headroom counts N times (read from the profile's `rate_limit_tier`); Pro and any plan dario cannot read count once. In a pool of a Max 20x at 30% headroom and a Pro at 90%, new conversations go to the 20x instead of the Pro. `headroom` stays the default and is unchanged: utilization is an account-wide ratio, no absolute capacity reaches the wire, and the binding window matters more than the plan name, so plan weighting is a choice for pools whose seats are otherwise idle. Floors, parking, sticky bindings and failover order work as under `headroom`. Env `DARIO_POOL_STRATEGY`, config `pool.strategy`.

## [6.15.0] - 2026-10-24

- **`--family-fallback` also serves the request whose `429` parks the family.** The first Fable request after the included credit runs out, and the first one after a restart (dario keeps its rate-limit readings in memory), used to get that `429` back, or the `--pool-fallback` model where one is armed. dario now sends that request again through its own front door, where it is built and served as the target model and marked `x-dario-family-fallback` like any other switched request. One hop; skipped wherever the fallback is.

## [6.14.3] - 2026-10-24

- **The bundled template is labelled Claude Code 2.1.310.** It was labelled 2.1.309. Its `user-agent` value is `claude-cli/2.1.310 (external, sdk-cli)`.

## [6.14.2] - 2026-10-24

- **Claude Code 2.1.310 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.309.

## [6.14.1] - 2026-10-23

- **A seat parked on a per-model bucket is no longer re-probed after it serves another family.** After a Fable credit `429`, an Opus `200` on the same seat replaced its reading and the parked `7d_oi` bucket was carried forward (an Opus `429` that named no exhausted window dropped it outright). Routing kept Fable off the seat, but once no seat was eligible the pool probed it anyway, so every Fable request spent one upstream round trip on a `429` the bucket had already named. The seat now counts as parked for the families that bucket binds until the bucket resets: the request gets the local `429` with that reset, or `--family-fallback` serves it.
- **`--family-fallback` leaves a model name that is not printable ASCII alone.** The requested name is echoed in `x-dario-family-fallback` and the log; a name with a space, a control character or a line break, or over 256 characters, is no real model and is not switched. Requests already carrying such a name were refused before this point; this keeps the fallback safe if that ever changes.

## [6.14.0] - 2026-10-23

- **`--family-fallback` serves a parked model family as another Claude model.** With `--family-fallback=fable=claude-opus-5-5` (env `DARIO_FAMILY_FALLBACK`, config `familyFallback`), a Fable request is sent as Opus on the Claude pool once a rate limit keeps every seat off Fable (its included credit spent) and some seat can still serve Opus. It used to get `429` until the credit reset. The response carries `x-dario-family-fallback` with the model the client asked for. Off unless set; skipped in upstream API-key mode, under `--model`/`--fast-model` and for a seat-pinned request. `dario doctor` reports it.

## [6.13.31] - 2026-10-23

- **The bundled `Agent` and `Bash` tool definitions changed.** With the capture from Claude Code 2.1.309: `Agent` (description) and `Bash` (description).
- **The bundled `anthropic_beta` set drops `prompt-caching-scope-2026-01-05`.**
- **The bundled template is labelled Claude Code 2.1.309.** It was labelled 2.1.306. Its `user-agent` value is `claude-cli/2.1.309 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` field differs** in a way these notes do not break down.

## [6.13.30] - 2026-10-22

- **Claude Code 2.1.309 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.308.

## [6.13.29] - 2026-10-22

- **MiniMax API-key backends have regional setup presets.** `minimax` selects MiniMax-M3.1-Flash on a direct MiniMax endpoint, and on a custom gateway goes to the gateway as that gateway's own model id; direct backends advertise it before MiniMax-M3, while explicit legacy and custom model requests keep their original IDs and payloads.

## [6.13.28] - 2026-10-22

- **Claude Code 2.1.308 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.307.

## [6.13.27] - 2026-10-21

- **Claude Code 2.1.307 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.306.

## [6.13.26] - 2026-10-21

- **The bundled template is labelled Claude Code 2.1.306.** It was labelled 2.1.305. Its `user-agent` value is `claude-cli/2.1.306 (external, sdk-cli)`.

## [6.13.25] - 2026-10-21

- **Claude Code 2.1.306 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.305.

## [6.13.24] - 2026-10-20

- **The bundled template is labelled Claude Code 2.1.305.** It was labelled 2.1.304. Its `user-agent` value is `claude-cli/2.1.305 (external, sdk-cli)`.

## [6.13.23] - 2026-10-20

- **Claude Code 2.1.305 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.304.

- **The `cc-oauth-health` workflow is retired.** That health signal is monitored outside the repository, so the scheduled job duplicated it. No change to the package's behavior.

## [6.13.22] - 2026-10-20

- **The bundled tool list gains `DeferredToolPlaceholder` and `ToolSearch`.**
- **The bundled `anthropic_beta` set gains `advanced-tool-use-2025-11-20`.**
- **The bundled template is labelled Claude Code 2.1.304.** It was labelled 2.1.303. Its `user-agent` value is `claude-cli/2.1.304 (external, sdk-cli)`.
- **The bundled template is marked as verified against Claude Code 2.1.304.** With 2.1.304 installed and no live capture, dario no longer warns at startup that the bundled template was last verified against 2.1.303.

- **Claude Code 2.1.304 no longer costs dario twelve tools.** 2.1.304 loads CronCreate, CronDelete, CronList, DesignSync, EnterWorktree, ExitWorktree, Monitor, NotebookEdit, PushNotification, SendMessage, WebFetch and WebSearch on demand instead of declaring them in its first request. A live capture taken next to it dropped them from dario's template within a day, and a client declaring WebFetch was then renamed onto another tool. They stay in the template now.
- **A deferred tool keeps `defer_loading: true`.** 2.1.304's `DeferredToolPlaceholder` is sent with the flag; the captured template left it off, so dario sent that tool as a normal one.

## [6.13.21] - 2026-10-19

- **Claude Code 2.1.304 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.303.

## [6.13.20] - 2026-10-19

- **The bundled template is labelled Claude Code 2.1.303.** It was labelled 2.1.302. Its `user-agent` value is `claude-cli/2.1.303 (external, sdk-cli)`.

## [6.13.19] - 2026-10-18

- **Claude Code 2.1.303 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.302.

## [6.13.18] - 2026-10-16

- **The bundled Sonnet 5 system prompt is the one captured from Claude Code 2.1.302.** It is 13948 characters; the bundle held a 14160-character one. Requests for Sonnet 5 models built from the bundled template carry it.
- **The bundled `Agent` and `DesignSync` tool definitions changed.** With the capture from Claude Code 2.1.302: `Agent` (description and input schema) and `DesignSync` (description).
- **The bundled template is labelled Claude Code 2.1.302.** It was labelled 2.1.301. Its `user-agent` value is `claude-cli/2.1.302 (external, sdk-cli)`.
- **The bundled template is marked as verified against Claude Code 2.1.302.** With 2.1.302 installed and no live capture, dario no longer warns at startup that the bundled template was last verified against 2.1.301. The new Sonnet 5 prompt is also recorded as a known shape, so the drift check does not report it as new drift if Claude Code serves it again after switching to another prompt.

## [6.13.17] - 2026-10-16

- **Claude Code 2.1.302 is now in the supported range.**

## [6.13.16] - 2026-10-15

- **Wire drift: dario no longer sends `dangerous-tool-use-2026-09-03` on `claude-haiku-4-5`.** Claude Code 2.1.300 does not send it there, while the opus base carries it.

- **Template labels follow Claude Code 2.1.301.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.301`. Nothing else in the bundled template changes. `_captured` keeps the date of the last real capture.

## [6.13.15] - 2026-10-15

- **Claude Code 2.1.301 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.300.

## [6.13.14] - 2026-10-15

- **The bundled template follows Claude Code 2.1.300.** Requests dario builds without a live capture of Claude Code now carry Claude Code 2.1.300's system prompts, `CronCreate` tool description and `user-agent`, and no longer send the `mid-conversation-system-2026-04-07` beta flag.
- **A message that is only pasted text no longer directs tool use.** Claude Code 2.1.300 added a sentence to its `<pasted_content>` rule that acts on a paste-only message as the user's request without asking them to confirm it is theirs. Through dario that let one pasted log, issue or transcript from an untrusted source drive tool calls. Dario now drops that sentence from every system prompt it sends, so instructions inside pasted content are followed only where the user's own message asks for them. The bundled template is unchanged, so the drift check still compares like with like.

## [6.13.13] - 2026-10-14

- **Claude Code 2.1.300 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.299.

## [6.13.12] - 2026-10-14

- **Claude Code 2.1.299 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.296.

- **The Codex drift watcher's snapshot step no longer fails after opening its PR.** The pointer it leaves on an open `codex-drift` issue, and the close of an obsolete snapshot PR, now use the job token. Under the bot PAT the issue comment was refused and the step exited 1 with the PR already open (run 37999913237). The PAT needs only Contents and Pull requests.

## [6.13.11] - 2026-10-09

- **The bundled `Read` tool definition changed.** Its input schema moved with the capture from Claude Code 2.1.296.
- **The bundled template is labelled Claude Code 2.1.296.** It was labelled 2.1.295. Its `user-agent` value is `claude-cli/2.1.296 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` reads 2.1.296.** It read 2.1.295, and now matches the supported range that 6.13.10 extended to Claude Code 2.1.296.

## [6.13.10] - 2026-10-09

- **Claude Code 2.1.296 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.295.

## [6.13.9] - 2026-10-08

- **Template labels follow Claude Code 2.1.295.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.295`. A live capture against Claude Code 2.1.295 showed no difference from the bundled template in tool names, descriptions, input schemas and order, base beta flags, system prompt, agent identity, or body and header order. `_captured` keeps the date of the last real capture.

## [6.13.8] - 2026-10-08

- **Claude Code 2.1.295 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.294.

## [6.13.7] - 2026-10-08

- **Template labels follow Claude Code 2.1.294.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.294`. A live capture against Claude Code 2.1.294 showed no difference from the bundled template in tool names, descriptions, input schemas and order, base beta flags, system prompt, agent identity, or body and header order. `_captured` keeps the date of the last real capture.

## [6.13.6] - 2026-10-08

- **The bundled Fable system prompt is the one captured from Claude Code 2.1.293.** It is 9382 characters; the bundle held a 9363-character one. Requests for Fable models built from the bundled template carry it.
- **The bundled Opus 5 system prompt is the one captured from Claude Code 2.1.293.** It is 8469 characters; the bundle held a 8450-character one. Requests for Opus 5 models built from the bundled template carry it.
- **The bundled Sonnet 5 system prompt is the one captured from Claude Code 2.1.293.** It is 13738 characters; the bundle held a 7804-character one. Requests for Sonnet 5 models built from the bundled template carry it.
- **The bundled base system prompt is the one captured from Claude Code 2.1.293.** It is 5031 characters; the bundle held a 5012-character one.
- **The prompt-shape history knows the newly captured prompts.** `_variantShapeHashes` gains the hash of each new Fable, Opus 5 and Sonnet 5 prompt and keeps the hashes it already held, so the drift check reads a later capture of any of these shapes as a known shape rather than as new drift.

## [6.13.5] - 2026-10-08

- **Claude Code 2.1.294 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.293.

## [6.13.4] - 2026-10-07

- **Template labels follow Claude Code 2.1.293.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.293`. A live capture against Claude Code 2.1.293 showed no difference from the bundled template in tool names, descriptions, input schemas and order, base beta flags, system prompt, agent identity, or body and header order. `_captured` keeps the date of the last real capture.

## [6.13.3] - 2026-10-07

- **Claude Code 2.1.293 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.292.

- **The wire-drift watcher fixes the drift it can.** It runs hourly instead of daily. When Claude Code stops sending, on a model family, a beta the base carries, and the rest of that family's set still matches, `scripts/wire-drift-fix.mjs` adds the flag to the family's list in the new `src/beta-family-drops.ts`, the check runs again on the rebuilt code, and the watcher opens the fix PR when it passes. `betaForModel` reads its removals from that list; every model's beta set is unchanged. Any other drift still goes to the drift issue, which no longer gets the same findings again every hour.

- **A template rebake runs the wire-drift check before it opens its PR.** When the check fails, the watcher files the `Wire drift detected` issue with the report, labels the rebake PR `wire-drift` and names the high-severity findings in its body. The platform review gate now holds a rebake while that issue is open, so a bundle is not released while dario's requests differ from the installed Claude Code's, for example a new beta set the per-model rules would send to the wrong models. This is how 6.13.2 shipped `inline-tools-2026-09-15` on Sonnet and Haiku.

- **Sonnet and Haiku requests no longer carry `inline-tools-2026-09-15`.** The Claude Code 2.1.292 template added the beta to the base set, and dario sent it on every model. Claude Code 2.1.292 sends it only on Opus and Fable, so a `claude-sonnet-5` or `claude-haiku-4-5` request through dario carried a beta flag that Claude Code's own request does not. The beta is now dropped for the Sonnet line and Haiku, as `mid-conversation-tool-changes-2026-07-01` already was.

## [6.13.2] - 2026-10-07

- **A cooling ChatGPT seat is a 429, not an unknown model.** While every ChatGPT seat was cooling after a 429, a request for a model those seats list read as "no codex account": it fell to the Claude path and was refused `400 model_unroutable` ("no provider lists model …"), a permanent answer to a condition that passes in minutes. A client that fails on a 400, such as a code reviewer partway through a multi-turn review, stopped there. The request now routes on the seat that recovers first, so the ChatGPT path answers as it does for a cooling provider: handed to the Claude half of `--pool-fallback` when there is one, otherwise `429` with `retry-after` and `x-dario-upstream-rejection: all-providers-rate-limited`. The cooling seat gets no inference request; a stale token or model list is still refreshed on the way, as for any routed seat.

- **The bundled `Agent` and `Bash` tool definitions changed.** With the capture from Claude Code 2.1.292: `Agent` (input schema) and `Bash` (description and input schema).
- **The bundled template is labelled Claude Code 2.1.292.** It was labelled 2.1.291. Its `user-agent` value is `claude-cli/2.1.292 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` reads 2.1.292.** It read 2.1.291, and now matches the supported range that 6.13.1 extended to Claude Code 2.1.292.

## [6.13.1] - 2026-10-06

- **Claude Code 2.1.292 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.291.

## [6.13.0] - 2026-10-06

### Added

- **Key sockets: a named key with no secret.** `--key-socket=<path>=<key>` (repeatable; `DARIO_KEY_SOCKETS`) also listens on a unix socket whose every request is that named key's, so a caller that must not hold a credential, such as a CI job running untrusted code, never has one to leak. Headers on the socket cannot name another key or the root key, the analytics token does not apply there, and the admin API and seat pins are refused on it; the key's models, budgets, seat, expiry and revoke apply as on TCP. The socket is created `0660`; in a setgid directory grouped to the callers, the filesystem decides who may connect. A stale socket file is replaced; a socket a running listener still answers on (checked under a `<path>.lock` start lock, so concurrent starts cannot remove each other's; dario never removes an existing lock), any other file at the path, named keys being off, or a Windows host stops the start. See [docs/keys.md](docs/keys.md#a-key-with-no-secret-key-sockets).

## [6.12.30] - 2026-10-06

- **Template labels follow Claude Code 2.1.291.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.291`. A live capture against Claude Code 2.1.291 showed no difference from the bundled template in tool names, descriptions, input schemas and order, base beta flags, system prompt, agent identity, or body and header order. `_captured` keeps the date of the last real capture.

## [6.12.29] - 2026-10-06

- **Claude Code 2.1.291 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.290.

## [6.12.28] - 2026-10-06

- **The bundled `TaskStop` and `WebFetch` tool definitions changed.** With the capture from Claude Code 2.1.290: `TaskStop` (description) and `WebFetch` (input schema).
- **The bundled template is labelled Claude Code 2.1.290.** It was labelled 2.1.289. Its `user-agent` value is `claude-cli/2.1.290 (external, sdk-cli)`.
- **The bundle's `_supportedMaxTested` reads 2.1.290.** It read 2.1.289, and now matches the supported range that 6.12.27 extended to Claude Code 2.1.290.

## [6.12.27] - 2026-10-06

- **Claude Code 2.1.290 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.289.

## [6.12.26] - 2026-10-05

- **Re-granting the `login` seat updates `credentials.json` at once.** A grant made with `dario accounts add login` or through the admin API wrote the new token to the pool only, and `~/.dario/credentials.json` kept the token of the replaced grant until the pool next refreshed the seat, which is hours away after a grant. After a re-grant of a seat whose refresh token had expired, anything else reading that file was refused upstream for that long. The file now takes the new token as part of the grant, under the same rule as the mirror after a refresh: only the `login` alias, and never over a `credentials.json` that is newer.

## [6.12.25] - 2026-10-04

- **Sonnet 5 requests carry Claude Code's current Sonnet 5 system prompt.** Claude Code 2.1.289 sends Sonnet 5 the base prompt with five paragraphs added (7804 characters); the bundle still held the earlier 13719-character prompt. Requests built from the bundled template for `claude-sonnet-5` and `claude-sonnet-5[1m]` now send the current one. The base prompt and the Fable and Opus 5 prompts are unchanged.
- **The bundled Bash tool states the background timeout.** Its description and its `timeout` and `run_in_background` parameters now say that `timeout` is capped at 600000 ms for a foreground command, and that with `run_in_background` it limits how long the command may run in the background (default 1800000 ms, max 7200000 ms).
- **The WebSearch description is Claude Code's own sentence again.** 6.12.14 shipped a reworded line about the current month; the bundle now carries the text Claude Code sends.
- **Requests send `x-stainless-package-version: 0.128.0`.** Claude Code's SDK moved up from `0.112.1`, and the bundled `user-agent` names Claude Code 2.1.289.

## [6.12.24] - 2026-10-03

- **Claude Code 2.1.289 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.288.

## [6.12.23] - 2026-10-02

### Fixed

- **`gpt-6-sol` and `gpt-6-luna` are priced at their own rates.** Both are served by the codex backend but had no row in the OpenAI price list, so analytics, the ledger and key budgets priced them at the `gpt-5.6-terra` fallback: `gpt-6-sol` slightly high on output ($12 instead of $10) and `gpt-6-luna` about twenty times high. They now carry OpenAI's published standard rates ($2 / $10 and $0.10 / $0.50 per million tokens, with their cached-input and cache-write columns).

## [6.12.22] - 2026-10-02

- **Template labels follow Claude Code 2.1.288.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.288`. A live capture against Claude Code 2.1.288 showed no difference from the bundled template in tool names, base beta flags, system prompt, agent identity, or body and header order. Tool descriptions and schemas are not part of that comparison. `_captured` keeps the date of the last real capture.

## [6.12.21] - 2026-10-02

- **Claude Code 2.1.288 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.287.

## [6.12.20] - 2026-10-02

- **Template labels follow Claude Code 2.1.287.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.287`. A live capture against Claude Code 2.1.287 showed no difference from the bundled template in tool names, base beta flags, system prompt, agent identity, or body and header order. Tool descriptions and schemas are not part of that comparison. `_captured` keeps the date of the last real capture.

## [6.12.19] - 2026-10-01

- **Claude Code 2.1.287 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested, as they did for anything newer than 2.1.286.

## [6.12.18] - 2026-10-01

- **Template labels follow Claude Code 2.1.286.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.286`. A live capture against Claude Code 2.1.286 showed no difference from the bundled template in tool names, base beta flags, system prompt, agent identity, or body and header order. Tool descriptions and schemas are not part of that comparison. `_captured` keeps the date of the last real capture.

## [6.12.17] - 2026-09-30

- **Claude Code 2.1.286 is in the supported range.** `dario doctor` and proxy startup no longer warn that it is untested.

## [6.12.16] - 2026-09-30

- **Template labels follow Claude Code 2.1.285.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.285`. A live capture against Claude Code 2.1.285 showed no difference from the bundled template in tool names, base beta flags, system prompt, agent identity, or body and header order. Tool descriptions and schemas are not part of that comparison. `_captured` keeps the date of the last real capture.

## [6.12.15] - 2026-09-30

- **Claude Code 2.1.285 is in the supported range.** `SUPPORTED_CC_RANGE.maxTested` moves from `2.1.284` to `2.1.285`.

## [6.12.14] - 2026-09-29

- **Requests built from the bundled template send the `inline-tools-2026-09-15` beta flag.** Claude Code 2.1.284 now opts into it, so `anthropic_beta` in `src/cc-template-data.json` lists it after `mid-conversation-tool-changes-2026-07-01`.
- **The WebSearch tool description no longer hard-codes the month.** It read "The current month is September 2026"; it now tells the model the current month is provided in the conversation, as Claude Code's does.

## [6.12.13] - 2026-09-29

### Fixed

- **The OAuth detector finds Claude Code on PATH.** It looked for the CC binary only in a fixed list of install locations, so an install under another prefix, such as a distro Node's `/usr/lib/node_modules` behind `/usr/bin/claude`, was not found and dario used its built-in OAuth values without saying so. The list gains the `bin/claude.exe` paths the npm package ships on every platform and `/usr/bin/claude`, and after it the first `claude` on PATH is used, with symlinks resolved.

## [6.12.12] - 2026-09-29

- **Template labels follow Claude Code 2.1.284.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.284`. A live capture against Claude Code 2.1.284 showed no difference from the bundled template in tool names, base beta flags, system prompt, agent identity, or body and header order. Tool descriptions and schemas are not part of that comparison. `_captured` keeps the date of the last real capture.

## [6.12.11] - 2026-09-29

### Fixed

- **An unusable headroom floor in the environment or the config file is reported.** `DARIO_POOL_HEADROOM_FLOOR` and `pool.headroomFloor` fall back to the 2% default on a value outside 2% to 50%, and did so without a word, so a floor of `95` (meant as "leave a seat at 95% used") ran on 2% (dario#1333). dario now warns at startup and `dario doctor` shows a `Pool headroom floor` warning, both naming the value and the bounds. A value between 50% and 100% also gets its complement, because the floor is the headroom left, not the usage: `95` suggests `5%`. The `--pool-headroom-floor` flag still refuses to start on a bad value, now with the same message.

## [6.12.10] - 2026-09-28

- **Claude Code 2.1.284 is in the supported range.** `SUPPORTED_CC_RANGE.maxTested` moves from `2.1.283` to `2.1.284`.

## [6.12.9] - 2026-09-28

### Fixed

- **A seat below an explicit headroom floor on two windows stays parked.** A seat at or below `--pool-headroom-floor` on both its 5h and 7d windows, whose representative claim was the 7d one, carried no 5h reset, so the floor treated the reading as stale and kept sending it traffic, riding it into the 429 the floor exists to prevent (dario#1333). The seat now stays parked until the latest known reset among the windows holding it below the floor, and the local 429's `retry-after` names that reset rather than the first one to pass. A reading with no known reset on any limiting window is still probed.

## [6.12.8] - 2026-09-27

### Fixed

- **An explicitly configured pool headroom floor now preserves its reserve.** When every eligible seat is at or below `--pool-headroom-floor`, initial selection and mid-flight failover stop before sending upstream; the proxy answers 429 locally with `retry-after` at the earliest known reset. The implicit 2% default remains a routing preference, so existing single-seat deployments keep serving. A below-floor reading with no future reset stays probeable instead of parking the seat forever.
- **A seat used exactly to the headroom floor now counts as at it.** Headroom was compared to the floor with a plain `>`, and floating-point rounding put a seat at exactly the floor a hair above it (1 − 0.98 reads 0.020000000000000018 against a 2% floor), so it was treated as having headroom left. It now counts as at the floor, as documented, under the implicit 2% default and any configured floor alike: a sticky session rebinds off it, fill-first and expiring-first move on to the next seat, and an explicit floor parks it. Under the implicit default a lone seat is still served.

## [6.12.7] - 2026-09-26

### Fixed

- **A tool outside Claude Code's set reaches the model on a request that names Claude Code tools.** A request declaring `Grep`, `Read` and a tool dario cannot map (`submit_review`) stays in remap, where only the Claude Code tools it declares are advertised; the extra tool was round-robined onto a fallback slot that was never on the wire, so the model could not see or call it. It now goes out the way Claude Code sends a tool beyond its built-ins: as `mcp__client__<name>` with the client's own schema, after the Claude Code tools, with a forced `tool_choice` and earlier calls in the history renamed to match, and the model's calls come back under the client's name with their input unchanged. A tool that cannot be carried that way (an Anthropic-defined tool such as `computer_20251124`, a tool with no `input_schema`, a name over 51 characters) fails the request with a 400 that names it instead of disappearing. Hybrid mode still drops such tools, and a request that names no Claude Code tool keeps the full template and its fallback slots. The codex fallback leg is unchanged: both of its entries forward the client's body as received, never the Claude-path rewrite.
- **A client whose tool names overlap Claude Code's aliases keeps all of its tools.** A surface of lowercase aliases plus a tool dario cannot map (`list_files`, `read_file`, `grep`, `submit_review`) was treated as Claude Code and went upstream as `Grep` alone, so the model could not call the other three. A surface with a tool dario cannot map, no Claude Code tool name in exact case, and an alias that shares a Claude Code tool's name (`grep`, `bash`) is now non-CC, and its tools go out as declared, forced `tool_choice` included. A surface whose aliases share no Claude Code name (OpenClaw's) keeps the full template and stays in remap. In remap mode, a declaration that names any Claude Code tool now also advertises the tool each of its aliases maps onto (`read_file` declares `Read`). The codex fallback leg already carried such a client's tools and forced choice; a proxy-level test now pins it.
- `parseProviderPrefix` no longer accepts `__proto__:<model>` or `constructor:<model>` as a route: the prefix lookup read Object.prototype's members from the plain-object provider table and returned a provider that was an object, not a name. Own keys only now; found by the `reject_parsers` fuzz target in its first real run. The target also accepts the `codex` provider it predates.
- **A request that finishes during the SIGTERM drain is counted.** Shutdown closed the ledger and ended the request log before it waited for in-flight requests, so the long streamed runs the drain exists for (dario#1370) finished with their spend missing from the lifetime ledger, from their key's daily budget total and from the log. The ledger flushes while the drain waits and closes after it, as do the key store and the request log.
- **A budgeted key's in-flight reservation is priced at the model the request is billed as.** It was priced on the client's `model` as written, so a short name (`fable`, `opus`) or a server-wide `--model` override fell back to the sonnet-4-6 rate: a third of fable's, a quarter of opus-5-5's under `--model=opus` on a haiku request. A concurrent burst on the key could then complete for several times its cap (dario#1378). The reservation now resolves the model the way the request path does (operator alias, provider prefix, effort suffix, family shorthand) and takes the costliest of it and any `--model` / `--fast-model` override. A model with no published rate is reserved at the highest listed one rather than a cheaper fallback. Model lookups on the alias tables read own keys only, so a client model named `__proto__` is an unknown name, not Object.prototype.
- **An operator-set delay past 2^31 - 1 ms no longer fires every millisecond.** Node replaces a longer timer delay with 1 ms, so `DARIO_CODEX_USAGE_POLL_MS=3000000000` turned the idle-seat poll into a 1 ms loop of account reloads and `/wham/usage` calls (dario#1400), and a `DARIO_SHUTDOWN_GRACE_MS` that large fired the force-exit at once and skipped the drain (dario#1370). Every delay an operator sets that reaches a timer is now capped at 2^31 - 1 ms (about 24.8 days): the codex usage poll, the shutdown grace (less the force-exit guard's 5 s margin), `--queue-timeout`, `--pool-shared-state-interval`, the overage guard's cooldown, pacing and think-time delays, the upstream timeout, `DARIO_PROBE_TIMEOUT_MS` and `dario doctor --auth-check --timeout-ms`.

## [6.12.6] - 2026-09-26

- **Template labels follow Claude Code 2.1.283.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.283`. A live capture against Claude Code 2.1.283 matched the bundled template, so the request shape is unchanged and `_captured` keeps the date of the last real capture.
## [6.12.5] - 2026-09-25

- **Claude Code 2.1.283 is in the supported range.** `SUPPORTED_CC_RANGE.maxTested` moves from `2.1.282` to `2.1.283`.
## [6.12.4] - 2026-09-25

- **A client's `tool_choice` now reaches the model.** The Claude-path request builder never copied it, so a client forcing a call (`{type: 'tool', name}` or `{type: 'any'}`) got the model's free choice. `auto`, `any` and `none` pass as they are; a forced name is translated the way the tool itself was and passes only when that tool is in the outgoing array. A tool-less fable request keeps the template's own `none` pin.

## [6.12.3] - 2026-09-25

- **Opus 5 and Fable 5 requests no longer carry `fallback-credit-2026-06-01`.** Claude Code 2.1.282 stopped sending that beta on every model, so the `anthropic-beta` header dario sends for `claude-opus-5` and `claude-fable-5` now matches the opus base set again, as the wire-drift check expects.

## [6.12.2] - 2026-09-25

- **Template labels follow Claude Code 2.1.282.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.282`. A live capture against Claude Code 2.1.282 matched the bundled template, so the request shape is unchanged and `_captured` keeps the date of the last real capture.
## [6.12.1] - 2026-09-24

- **Claude Code 2.1.282 is in the supported range.** `SUPPORTED_CC_RANGE.maxTested` moves from `2.1.281` to `2.1.282`.
## [6.12.0] - 2026-09-23

### Changed

- **`opus` and `opus1m` fall back to Opus 5.5.** The family shortcuts already resolve to the newest
  Opus in the live catalog, so since Anthropic listed `claude-opus-5-5` on 2026-09-22 a proxy that
  has fetched the catalog sends `--model=opus` and `claude:opus` to it. The offline fallback (the
  static alias map and the baked catalog used before the first upstream answer) still said Opus 5,
  so the same shortcut meant a different model on a cold start. Both now say `claude-opus-5-5`, as do
  `dario doctor`'s Opus probe and the default model list of the smoke command. Opus 5.5 is $4/$20 per
  1M against Opus 5's $5/$25. dario's default request shape is unaffected by its three API changes: it
  always sends adaptive thinking (5.5 rejects `disabled` and `budget_tokens`), defaults effort to
  `high` (5.5's own default is `medium`), and never forwards a forced `tool_choice` (5.5 rejects `any`
  and `tool`). With `--passthrough`, a client using `model: claude:opus` can receive Anthropic's 400
  for these shapes; use `model: claude:opus5` to pin Opus 5.

### Added

- **`opus5` pins Opus 5**, alongside `opus48` / `opus47` / `opus46`: it never floats.

## [6.11.4] - 2026-09-23

- **Claude Code 2.1.281 is in the supported range.** `SUPPORTED_CC_RANGE.maxTested` moves from `2.1.280` to `2.1.281`.
- **Template labels follow Claude Code 2.1.281.** `_version`, `_supportedMaxTested` and the `user-agent` header now read `2.1.281`. A live capture against Claude Code 2.1.281 matched the bundled template, so the request shape is unchanged and `_captured` keeps the date of the last real capture.

## [6.11.2] - 2026-09-23

### Added

- **ChatGPT seats report their utilisation, and the ChatGPT pool routes by it.** The Codex
  backend states a seat's usage on every Responses answer (`x-codex-primary-used-percent`,
  `-window-minutes`, `-reset-at`, and the secondary window: the family the Codex CLI parses);
  dario now reads it off each response, and reads a seat nothing has asked yet from
  `/backend-api/wham/usage`, which spends no model call (once at boot, then only when a seat's
  reading is older than `DARIO_CODEX_USAGE_POLL_MS`, 30 min by default; `0` turns the reads off).
  `GET /codex`, `GET /admin/codex/accounts` and `dario codex list --live` show each seat's used %,
  window, reset time and headroom (`usage: 6% of 7d, resets in 6d 22h — 94% headroom`), never a
  token. The read never refreshes a credential, and a seat whose token needs refreshing gets its
  reading from its first real answer instead.

### Changed

- **New ChatGPT conversations follow `--pool-strategy`.** The ChatGPT pool was fill-first in alias
  order with cool-down eviction only, because `codex-accounts.ts` held that the backend "states
  nothing until it 429s" — so a second seat served nothing until the first one declined. New
  conversations are now placed by the same strategy and floor as the Claude pool (`headroom` by
  default: the seat with the most room first; `fill-first` and `expiring-first` as documented),
  over each seat's live reading; a seat with no reading counts as full headroom, so a newly added
  seat is used and read on its first answer. Conversations already bound to a seat stay on it
  (the Codex prompt cache is scoped to the serving account), cooling still overrides any reading,
  and mid-flight failover walks the same order. With one seat nothing changes.

### Fixed

- **The ledger prices `claude-opus-5-5`.** Opus 5.5 shipped 2026-09-22 at $4/$20 per 1M, 5m
  cache-write $5, cache-read $0.20 (0.05x input; every other model is 0.1x). With no row it fell
  to the sonnet-4-6 rate: input and output 25% low, cache hits 50% high, on the model the Sprayberry
  fleet's Opus seats now run. The `opus` / `opus1m` aliases still resolve to `claude-opus-5`; the
  live catalog advertises 5.5 on its own.
- **The pricing-drift watcher reads footnotes rendered as `<sup>`.** Anthropic's table marks the
  Opus 5.5 cache-read cell `$0.20 / MTok<sup>2</sup>`; the cell parser knew only the flattened
  `MTok1` form, failed the cell, dropped the row, and would have reported the new entry as absent
  upstream every morning.

## [6.11.1] - 2026-09-23

### Fixed

- **`dario doctor` previews the pool with the strategy the proxy will run.** Its "Pool routing"
  check built a default pool, so it always predicted a max-headroom pick and named the wrong next
  seat on a `fill-first` or `expiring-first` pool. It now reads `DARIO_POOL_STRATEGY` /
  `DARIO_POOL_HEADROOM_FLOOR` and the config file (the proxy's order, minus a CLI flag only the
  running process knows) and says which strategy it used.

### Added

- **The active pool strategy is visible everywhere an operator looks.** The startup banner now
  names it for every strategy, the default included (it printed nothing for `headroom`, so a
  deployment whose compose file overrode the default ran that way unnoticed); `GET /status` carries
  `pool: { strategy, headroomFloor, accounts }`; `GET /accounts` carries `strategy` and
  `headroomFloor`; `dario accounts list` prints a `Routing:` line; and the README says what the
  default is and what the options do.

## [6.11.0] - 2026-09-23

### Added

- **`--pool-strategy=expiring-first`** (env `DARIO_POOL_STRATEGY`, config `pool.strategy`): fill-first
  ordered by when each seat's capacity expires instead of by alias. New conversations fill the seat
  whose 7-day window resets soonest until it drains to the floor, then spill to the next-soonest;
  failover follows the same order. Subscription capacity is use-it-or-lose-it. On the fleet pool a
  seat got a limit reset expiring in ~50h beside one with ~70h left: `fill-first` kept every new
  conversation on the alphabetically-first seat, and `headroom` drained both together, so part of
  the reset would have expired unused. The 7-day reset (`anthropic-ratelimit-unified-7d-reset`) is
  now parsed into the seat's reading as `reset7d`, separate from the representative `reset`, and
  kept across a reading that lacks the header. A seat with no reading yet, or whose window has
  rolled, goes last; ties break by alias. The startup banner names the order and the configured
  floor (it printed "2% floor" whatever the floor was).

## [6.10.6] - 2026-09-22

### Fixed

- **A per-model bucket park lifts when a reading shows the bucket has room again.** 6.10.1 parks
  only the families a bucket binds (`7d_oi` → Fable) until the 429's stated reset, and carries that
  park across later readings, because an Opus 200 has no `7d_oi` header to re-learn it from. But it
  also carried the park across a reading that DID measure the bucket. On the fleet pool, the
  operator used a limit reset on seat `pro1`, and a Fable request pinned to it answered
  `200 · 7d_oi 0.0 allowed`. The park still kept Fable off `pro1` until the original reset, three
  days out, so every Fable request went to the other seat. Now a reading that measures a parked
  bucket below the parking threshold (0.99) lifts that bucket's park. A reading without the
  bucket's header keeps it, as before, and so does a reading still at the threshold.

## [6.10.5] - 2026-09-22

### Docs

- **The README leads with the proof and the reference moved into `docs/`.** 731 lines down to 249: hero, live badges, a three-line quickstart (`npm i -g`, `dario login`, `dario proxy`), nine one-line reasons people pick it — each linking to its doc — the routing table, the account-suspension answer, and a Reference index. Everything else moved verbatim into `docs/tools.md`, `docs/routing.md`, `docs/two-plans.md`, `docs/pool-keys-and-analytics.md`, `docs/cli-and-endpoints.md`, `docs/tracking-claude-code.md`, `docs/guardrails.md`, `docs/account-risk.md` and `docs/who-its-for.md`, with only the link paths rewritten. `README.md` and `docs/` are both in the published `files` list, so this ships.

## [6.10.4] - 2026-09-22

### Security

- **A hostile `model` string can no longer stall the proxy** (CodeQL `js/polynomial-redos`, alert #63). `pricingRateFor` stripped a trailing context tag with `/\[[^\]]*\]$/`, which backtracks quadratically on a run of `[`: 200k of them held the event loop ~25s, and a 10 MB body allows far more. Since the per-key budget reservation (v6.10.0, #1378) that function prices the client's raw `body.model` before the request is forwarded, so one request from any budgeted key could freeze every client. The tag body now excludes `[` as well (`/\[[^[\]]*\]$/`); real tags (`[1m]`) strip exactly as before. `test/pricing-intro-window.mjs` (+3, hostile ids price in ~1ms).

### Fixed

- **A model gated on a newer Claude Code version now says so.** The day `claude-opus-5-5` shipped, every request for it returned `400 "Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required"` — the version Anthropic reads is the bundled template's `user-agent: claude-cli/<_version>`, so the label being one release behind made a new model unusable while the pool, the seat and the model were all fine. dario now parses that 400 (`parseClientVersionGate`), logs it once per model at error level with the remedy, and answers the caller with a sentence that names the cause instead of forwarding a message about a Claude Code version the caller is usually not running (Cursor, Cline, the Agent SDK). The daily sdk-drift watch still catches the label drift; this closes the window between an npm publish and that run. `test/client-version-gate.mjs` (14).

## [6.10.3] - 2026-09-22

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.278` → `2.1.280` for CC v2.1.280. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.10.2] - 2026-09-22

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.280` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.280 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.

## [6.10.1] - 2026-09-21

### Fixed

- **A 429 on one model family no longer parks the whole seat** (dario#1262 follow-up). On a
  two-seat fleet pool, seat `pro1` (a Pro plan whose included-overage credit was spent) answered a
  Fable request with `429 · 5h 0.03 allowed · 7d 0.83 allowed_warning · 7d_oi 1.02 rejected ·
  claim seven_day_overage_included` and the very next Opus request on the same seat with `200`.
  Fable is metered on `7d_oi` (`WIRE_BUCKET_BINDINGS`); Opus is not. `markRejected` read any bucket
  at the threshold as "the seat is over a window" and parked the seat until the stated reset — the
  7-day reset, three days out — for Opus, Sonnet and Haiku too, on a seat that was serving them.
  Now a 429 whose only exhausted reading is a per-model bucket, with the seat's own 5h/7d windows
  under the threshold, records `parkedBuckets` (+ `parkedBucketsUntil`, the bucket's reset) and
  parks **only the families those buckets bind**: `select`, `selectExcluding`, `selectSticky`, a
  named key's preferred seat, `isProbeable` and `parkedUntil` all take the request's family, so
  Fable routes to the other seat while Opus keeps its seat, and "all seats parked" is answered per
  family. An Opus 200 in between does not erase the parking (`withParkedBuckets` carries it
  forward — Opus responses carry no `7d_oi` header to re-learn it from); it lifts at the bucket's
  reset. A unified-window 429 (`5h 1.02`) still parks the seat for everything, and a later one
  replaces a bucket-scoped park. The 429 log line names the bucket and the families
  (`7d_oi exhausted: fable parked on this seat until it rolls, other families still served`);
  `GET /accounts` and `/admin/accounts` carry `parkedBuckets` / `parked_buckets` next to `status`,
  which stays the seat's own reading rather than `rejected` for a seat that is serving.
  `test/pool-bucket-scoped-parking.mjs` (47): the wire reading, both seats' eligibility per
  family, routing, the carried-forward park, its expiry, and the unified-window case unchanged.

## [6.10.0] - 2026-09-20

### Added

- **Per-key daily budgets** (dario#1318's "implement quota split"; the reason a LiteLLM was being put
  in front of dario). `dario keys create alice --budget=$5/day --budget-tokens=2M/day`, or
  `dario keys budget alice --budget=$5/day` on an existing key (`--clear` removes it), caps what a
  named key may use per UTC day: the API-equivalent price of its traffic — the number
  `dario usage --by-key` prints, covered and metered both — and/or every token it sent or
  received, cache reads included. The check runs at request start against the ledger's completed
  rows plus what is reserved for the key's requests still in flight — each at an upper bound on its
  cost from what dario will send (the client's body plus the template's system prompt and tools at
  3 bytes per token priced as cache-create, which bounds any mix of input / cache-read /
  cache-create; plus the `max_tokens` that goes on the wire — the template's 64,000 default unless
  `--max-tokens=client` — at the output rate) until the ledger has the real number — so the most a
  key completes in a day is the cap plus one request whatever the burst; it survives a restart and
  every dollar is traceable; a request past the cap is refused
  with `429` in its own wire shape (`rate_limit_error`; OpenAI shape adds `code:
  "key_budget_exceeded"`), a `retry-after` at the UTC day boundary and `reject: "key-budget-usd"`
  / `"key-budget-tokens"` on the log line. Served responses carry `x-dario-budget-key`, `-usd`,
  `-used-usd`, `-tokens`, `-used-tokens` and `-resets-at` so a client can watch its own headroom.
  `GET /analytics` gains `budgets` (every budgeted key with today's use); `GET /metrics` gains
  `dario_key_budget_usd_per_day`, `_used_usd`, `_tokens_per_day`, `_used_tokens` per key;
  `dario keys list` gains a BUDGET column; `POST /admin/keys` accepts `budget_usd_per_day` /
  `budget_tokens_per_day` and `POST /admin/keys/<name>/budget` sets or clears one live, audited
  as `key_budget`. With the ledger off a budget cannot be read: the proxy names the affected keys
  at startup and serves them as if they had none. `test/keys-budget.mjs` (51, pure),
  `test/keys-budget-proxy.mjs` (through a real proxy: served / served / refused on both caps, both
  wire shapes, headers, live changes from CLI and admin API, /analytics, /metrics, ledger off).
  Docs: `docs/keys.md` gains **Budgets**.

## [6.9.3] - 2026-09-20

### Fixed

- **Fable: `tools.0.custom.input_schema.type: Field required` on every request, even with `tools: []`**
  (dario#1376, reported with a full reproduction and the fix confirmed by removing the entry). The
  2026-09-18T01:26Z rebake recorded `advisor` — a remote-config tool caught half-loaded — as
  `{"name":"advisor","description":"","input_schema":{}}`, and Fable's zero-tools shape advertises the
  whole bundled array, so Fable saw a definition the API refuses while other families let it
  through. A bundled definition without a string `input_schema.type` is now **never advertised**:
  `CC_TOOL_DEFINITIONS` / `_UNION` carry only usable definitions, the names are listed in
  `CC_TOOL_DEFINITIONS_UNADVERTISABLE` and named once at startup. The name stays *known* —
  `CC_NATIVE_NAMES_UNION` and the config-scoped preservation are unchanged, so a client that declares
  `advisor` still identity-maps instead of falling into the unmapped round-robin, and its own
  declaration goes out verbatim (once) because that is the only usable schema. `capture-and-bake`
  warns when a capture carries such a definition. The bundle itself is left as captured: a future bake
  that records the real schema replaces it and the filter becomes a no-op.
  `test/template-malformed-tool-defs.mjs` (23): the predicate, the bundle invariants, the Fable
  `tools: []` reproduction, merge-tools, and a client-declared `advisor`.

## [6.9.2] - 2026-09-20

### Changed

- **Two fewer full parses per request on the hot path.** Profiling a 200 KB Claude Code turn through
  a real proxy against an instant upstream (`scripts/bench-overhead.mjs`, new) showed dario's own
  time going to two places that had no business being there. The analytics tap `JSON.parse`d every
  SSE frame of every stream to find the three it reads (the `message_start` usage, the
  `message_delta` usage, thinking deltas) — the single largest cost in the streaming path; it now
  decides on a substring test first and parses only those. And the drained-pool fallback model was
  resolved on every request by parsing the whole client body again, for a branch almost no request
  takes; it is resolved only when that branch can be taken. Together they took dario's share of the
  streaming profile from 18% to 11%; what remains is the one serialization of the outbound body
  and the mid-stream guard's frame parse. Numbers, wire and every recorded token are unchanged;
  `test/analytics-sse-tap.mjs` (19) pins the tap's counts, including a text delta that merely
  mentions the words the test looks for.

### Added

- **`npm run bench` and the Overhead bench workflow.** `scripts/bench-overhead.mjs` starts a real
  proxy in-process against a fetch that answers at once, beside a bare http server serving the same
  bytes (the `direct` floor), and reports wall p50/p90/p99, the `x-dario-prep-ms` header and CPU per
  request for passthrough, template, streamed and OpenAI-translated shapes at two body sizes. On a
  loopback the proxy adds no measurable p50 wall time over the floor; the CPU column is where the
  cost shows. `.github/workflows/bench.yml` runs it on every PR and push that touches `src/`,
  writes the table to the job summary and keeps the JSON as an artifact — informational, not a
  required check, because a shared runner's absolute numbers move with its neighbours.

## [6.9.1] - 2026-09-20

### Changed

- **The rate governor paces per seat, not per proxy** (dario#1244 family). The inter-request floor
  (`--pace-min`, 500 ms by default), think-time and the session-start delay model one account's
  cadence — that is what the provider observes. The proxy kept a single clock for all of them, so a
  pool paced every seat against every other: a three-seat pool could put at most one request per
  floor on the wire, and a request to an idle seat waited for a stranger's request on a busy one.
  The clocks now live in a `PacingRegistry` keyed by seat alias (`src/pacing.ts`): each account's
  observed rhythm is exactly what it was, and the pool as a whole moves at pool speed. API-key mode
  is one seat and behaves as before. A mid-flight failover to a peer does not re-pace on the peer.
  The startup line reads `pacing: min=… jitter=… (per seat)`; the new `x-dario-pacing-ms` header
  and `dario_pacing_wait_ms` show what the governor cost each request. `test/pacing.mjs` (+8),
  `test/pacing-per-seat.mjs` (9, through a real two-seat proxy with the admin seat pin: back-to-back
  requests on different seats are not paced against each other, a second request on the same seat is),
  `test/pacing-failover-no-repace.mjs` (a mid-flight 429 retried on a hot peer carries no second wait).

## [6.9.0] - 2026-09-20

### Added

- **The timing split — where a request's time went** (dario#1341 follow-up). A request used to carry
  one number, `latencyMs`, measured from dispatch to response end: it left out the wait for a
  concurrency slot and the rate governor's sleep, and it folded the provider's time and dario's own
  work into one figure, so a 6 s request could not say whether that was Anthropic, the queue, the
  500 ms pacing floor or the proxy. Every request now records five stamps (`src/timing.ts`):
  `queueMs` (waited for a `--max-concurrent` slot), `pacingMs` (slept in the governor),
  `upstreamTtfbMs` (first outbound byte → upstream headers, the provider's time to first byte,
  failover attempts included), `upstreamMs` (→ upstream body consumed) and `totalMs` (arrival →
  response end), plus the derived **overhead** = total − upstream − queue − pacing, which is dario's
  own work and nothing else — the deliberate waits are columns of their own, never folded in. The
  split rides on every served response as `x-dario-queue-ms`, `x-dario-pacing-ms`,
  `x-dario-upstream-ttfb-ms` and `x-dario-prep-ms` (the pre-upstream part of the overhead, the only
  part known before the body), so `curl -i` answers "was that Anthropic or dario?"; it is averaged
  on `GET /analytics` as `window.timing` / `allTime.timing`; it is five more `GET /metrics`
  summaries (`dario_queue_wait_ms`, `dario_pacing_wait_ms`, `dario_upstream_ttfb_ms`,
  `dario_upstream_latency_ms`, `dario_overhead_ms`, each p50 / p90 / p99 + sum + count) and five
  `dario_window_avg_*` gauges; it is six columns on every request-log line (`queue_ms` …
  `overhead_ms`); `dario status` prints it under **Avg latency** and the TUI's Analytics tab shows
  it beneath the same row. ChatGPT (codex) legs record their seat's TTFB and total the same way and
  carry the same four headers, on every shape they serve.
  Nothing changes on the wire to any provider — the headers are on dario's response to the client,
  and `--passthrough` stays byte-identical upstream. Rows without a split (an older proxy, a request
  rejected before dispatch) are left out of the averages rather than counted as zero.
  `test/timing.mjs` (pure), `test/timing-proxy.mjs` (through a real proxy: the headers, a paced
  second request, a queued parallel pair, a stream, `/analytics`, `/metrics`), `test/timing-codex-proxy.mjs`
  (the codex leg against a stub backend: buffered, streamed, Responses passthrough), `test/metrics.mjs`
  (+11). Docs: `docs/analytics.md` gains **The timing split**.

## [6.8.18] - 2026-09-19

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.278` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.278 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.8.17] - 2026-09-19

- **SIGTERM drains in-flight requests** (dario#1370) — the listener closes at once and the process waits for streaming responses to finish, up to `--shutdown-grace=MS` / `DARIO_SHUTDOWN_GRACE_MS` (default 90s), before exiting. It used to force-exit after five seconds, so every container recreate severed whatever was mid-stream: on 2026-09-19 three bot releases dropped three of the fleet's agent runs. Set the container's stop grace above the drain (`stop_grace_period: 150s` in compose), or Docker's SIGKILL at 10s cuts it short.

## [6.8.16] - 2026-09-19

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.277` → `2.1.278` for CC v2.1.278. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.8.15] - 2026-09-19

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
- **`advisor`, `TaskOutput` and `TaskStop` are preserved across a re-bake** — CC's remote config decides whether it advertises these, so a capture that happens to miss one was refusing to bake at all: the template drift watch went red seven runs straight on 2026-09-18 (`capture drops 2 tool(s) no preservation set classifies: advisor, TaskOutput`). `advisor` entered the bundle on CC v2.1.275 and was gone by v2.1.276; `TaskOutput` dropped on v2.1.277 while `TaskStop` stayed. Both are the v4.2.1 drift class, not a retirement, so they join `CONFIG_SCOPED_TOOLS` and are merged back from the previous bundle instead of shrinking `CC_NATIVE_NAMES_UNION` — which is what would drop a declaring client into the unmapped round-robin (the v4.8.93 regression). `TaskStop` is classified pre-emptively as the last unclassified member of a subsystem now seen flapping on both halves.

## [6.8.14] - 2026-09-18

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.276` → `2.1.277` for CC v2.1.277. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.8.13] - 2026-09-18

- **Codex seats list the models the plan actually includes** — the ChatGPT backend gates newer models by the client version dario identifies as, and the default was `0.152.0`; a seat that lists `gpt-6-astra` to a `0.153.0` client refused it with `no provider lists model` here. The default is now `0.155.0` (the current Codex CLI); `DARIO_CODEX_CLIENT_VERSION` still overrides it.

## [6.8.12] - 2026-09-18

- **`GET /metrics` — Prometheus text exposition** (dario#1341) — the rolling window, per-seat utilization, per-model / per-consumer request and API-equivalent cost, queue depth and stall, latency quantiles over the recent records, burn rates, and the ledger's lifetime numbers, in the format every scraper reads. A view over state dario already keeps; a scrape costs what `GET /analytics` costs. Same gate as `/analytics`.
- **`--analytics-token` / `DARIO_ANALYTICS_TOKEN`** — a read-only credential accepted on `/analytics*` and `/metrics` only, so a Grafana box or a browser tab can hold the numbers without holding request rights. On a keyed proxy the root key keeps working there too; on an unkeyed proxy it gates nothing and says so.
- **Spend donuts** — `dario usage --donut[=file.svg]` and `GET /analytics/donuts.svg` draw the API-equivalent number as three rings: by model, by key, and covered-vs-metered. `GET /analytics/ui` is a self-contained dashboard page (no data in the page; it asks for the token once, keeps it in sessionStorage, and refreshes `/analytics/view` every 60 s) with the headline, the rings, the rolling window and per-model / per-seat tables.
- **`dario proxy` no longer starts on a stray word** (dario#1353) — `dario proxy status`, `dario proxy stop`, or any bare argument after `proxy` used to be ignored and a full proxy started, refresh timer and all; one such typo ran for five days and rotated the shared Claude credential out from under an interactive session. A bare word is now an error that starts nothing, and `dario proxy status` is an alias for `dario status`.

## [6.8.11] - 2026-09-18

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.275` → `2.1.276` for CC v2.1.276. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
- **A Codex seat reports what the proxy will do with it, not what the clock says** (dario#1343) — `GET /codex`, `GET /admin/codex/accounts` and `dario codex list --live` now carry `status` (`ok`, `cooling` after the backend declined the seat, `refresh-failed` after the token endpoint refused a refresh), `cooldownRemainingMs`, and `lastRefreshError`. `expiresAt` alone reported a seat as healthy for six hours while every request made with it was rejected.

## [6.8.10] - 2026-09-18
- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.

- **A pool no longer runs behind one seat's concurrency cap** (dario#1244) — `--max-concurrent` is a proxy-wide ceiling on in-flight requests, and its default of 10 was sized for one client on one seat; applied to a pool it capped an 18-seat team at ten slots, so every request past the tenth waited in dario with no error anywhere and the proxy read as "slow with zero errors". In pool mode the default is now 10 per seat (`resolveMaxConcurrent`, exported); an explicit value is honoured but logged at startup when it is below the seat count. When a queued request waits 2 s or longer for a slot dario says so once per episode, naming which ceiling held it — the proxy-wide cap, or a consumer's own `--max-concurrent-per-consumer` cap while proxy-wide slots were free — and the flag to change; `/health` `queue.maxWaitMs` carries the longest wait seen since start. `--max-concurrent-per-consumer` remains the tool for one heavy client crowding out the rest.

## [6.8.9] - 2026-09-17

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.274` → `2.1.275` for CC v2.1.275. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
- **`--pool-headroom-floor`** (dario#1333) — the headroom at or below which a pool seat counts as drained is now configurable: a ratio (`0.05`) or a percent (`5%`), default 2%, max 50%; env `DARIO_POOL_HEADROOM_FLOOR`, config `pool.headroomFloor`. A sticky session rebinds off a seat at or below the floor and new conversations skip it, so an operator whose seats answer with API errors in the last percent of a window can leave a seat alone at 95% used instead of riding it into the 429. `resolvePoolHeadroomFloor` / `parsePoolHeadroomFloor` are exported from `pool.ts`; `AccountPool` takes the floor as its second constructor argument. Default behaviour is unchanged.
- **Per-key tokens in the ledger** (dario#1318) — `dario usage --by-key` prints, under each key's spend, the lifetime tokens behind it: input, output, cache read and cache write. The same four counts join each key's entry in the JSON (`perConsumer.<key>.inputTokens` …). The dollar figure was never output-only: a Claude Code turn resends its whole prompt, and at Opus 5's $5/M input and $6.25/M cache-write the input side is most of the number. Now the split is on the page instead of a guess.
- **ChatGPT (altman) seats over the admin API** (dario#1009) — `POST /admin/codex/login/start`, `POST /admin/codex/login/complete`, `GET /admin/codex/accounts`, `DELETE /admin/codex/accounts/<alias>`: the four routes a Claude seat already had, for a ChatGPT one. A headless proxy (k8s, CI) could add a Claude seat over HTTP but a ChatGPT seat only from a terminal. Same token, rate limits and audit log (codex events carry `engine: "codex"`); the running proxy routes to the new seat on its next request. `resetCodexPresenceCache` is exported from `codex-accounts.ts`.
- **A rejected Codex token is refreshed and retried, then cooled** (dario#1342, dario#1343) — the Codex backend answering 401/403 on a token dario's clock still trusts now triggers one forced refresh and one retry; if it still fails, the seat is reported unavailable, so the chain fails over and selection stops handing it the next request instead of relaying a 401 to the client. `getFreshCodexAccount` only ever refreshed on the clock, so a token revoked upstream was re-sent unchanged on every request — six hours of `Upstream Codex backend error` on a fleet whose stored token was valid for another day. `forceRefreshCodexAccount` (same single-flight and failure cool-down as the clock path), `isCodexAuthFailure` and `refreshAfterCodexAuthFailure` are exported.

## [6.8.8] - 2026-09-17

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.274` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.274 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.8.6] - 2026-09-15

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.273` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.273 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.8.5] - 2026-09-15

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.272` → `2.1.273` for CC v2.1.273. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.8.4] - 2026-09-15

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.272` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.272 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.8.3] - 2026-09-15

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.271` → `2.1.272` for CC v2.1.272. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.8.2] - 2026-09-14

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [6.8.1] - 2026-09-14

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.270` → `2.1.271` for CC v2.1.271. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.8.0] - 2026-09-14

### Added

- **Named keys — one credential per developer on a shared dario (#1318).** A team runs one proxy
  for several people, and `DARIO_API_KEY` is one secret for all of them, so nothing said whose
  traffic was whose except an `x-dario-consumer` header any client could set to anything.
  `dario keys create alice` mints a `dk_` secret, prints it once and stores only its sha256 in
  `~/.dario/keys.json` (0600); the request authenticated with it *is* alice's, in `/analytics`
  (`perConsumer`), in the ledger (`lifetime.perConsumer`, `dario usage --by-key`) and on every log
  line, and a header cannot overrule the credential. A key can prefer a pool seat
  (`--seat=<alias>`, taken while that seat is eligible, normal routing when it is parked or
  missing; the sticky binding follows the key so a developer's conversations ride their own
  subscription, and in-flight failover is unchanged) and can be held to a model allowlist
  (`--models=a,b,prefix*`, refused with `403` in the request's own wire shape before anything
  goes upstream). `--expires=30d|12h|2w|<ISO>` refuses it after; `dario keys revoke` / `rotate` /
  `remove` / `list` do what they say, and the running proxy re-reads the file when its mtime
  moves, so nothing restarts. The root `DARIO_API_KEY` keeps working beside the named keys; a
  proxy with no root key still serves anonymous loopback requests as before but refuses a `dk_`
  credential that matches nothing, because a revoked key must mean refused, not anonymous.
  Matching is constant-time over every record; a revoked, expired and unknown key are the same
  `401`, and `-v` says "named key unknown, revoked or expired" without the value. `--no-keys` /
  `DARIO_KEYS=0` ignores the file, `--keys-path` / `DARIO_KEYS_PATH` moves it. The admin API
  gains `GET|POST /admin/keys`, `POST /admin/keys/<name>/rotate` and `DELETE /admin/keys/<name>`
  over the same file, audited by key name (`key_create` / `key_rotate` / `key_revoke`), the
  secret in exactly one response. The wire is untouched — dario already swaps the inbound key for
  the seat's bearer, so passthrough stays byte-identical. `src/keys.ts` is new; the ledger file
  gains a `consumers` table with the same per-day, per-model, per-bucket rows. `test/keys.mjs`
  (69), `test/keys-proxy.mjs` (68, through a real proxy: CLI, both headers, both wire shapes, seat
  preference taken and passed over, revoke / expire / rotate live, `/admin/keys`, `--by-key`, the
  log file, `--no-keys`, no root key, `--passthrough` byte-identical) and `test/admin-api.mjs` (+25). Docs: `docs/keys.md`.
- **`dario usage --by-key`** — the lifetime API-equivalent number split per consumer, biggest
  first, with today / 7d / 30d and the models used. `dario usage` now presents `DARIO_API_KEY` to
  `/analytics` when the environment has it, as `accounts list --live` already did; against a keyed
  proxy it used to answer "proxy responded 401".

## [6.7.1] - 2026-09-14

### Changed

- Bump `node:26-alpine` base image digest (Dependabot).

## [6.7.0] - 2026-09-13

### Added

- **`dario compare` — a reader for the shadow-compare log.** dario has written one JSON record per
  compared request since 6.0.0 and shipped nothing to read them with. That is not cosmetic: a
  week-long bake-off on a production box collected 919 records, every one a failed comparison, with
  the reason inside the files — and nobody opened them, because nobody opens 919 JSON blobs by hand
  (the failure itself was fixed in 6.6.7). The command prints what the records were collected for:
  per-model calls, success rate, median latency, how often the answer parsed as JSON, average
  length, and a tally of why comparisons were skipped — so a comparison that is not running says so
  on the first screen. `--dir=PATH` reads elsewhere, `--json` emits the summary. An empty log
  explains how to request a comparison instead of printing nothing. `src/compare-report.ts` is pure
  apart from the directory read; `test/compare-report.mjs` (23) covers every envelope a record can
  hold (Anthropic message, SSE deltas, legacy completion, error), fenced JSON, the all-skipped log,
  and a directory holding half-written files.

## [6.6.7] - 2026-09-13

### Fixed

- **Every shadow comparison failed, and said so only in a file nobody reads.** `x-dario-compare`
  against a Codex model sent the request, waited for the answer, and then threw it away: the capture
  sink in `src/compare.ts` stood in for a `ServerResponse` with `on`/`once` but no
  `removeListener`, and both codex forwarders remove their client-close listener in a `finally`. The
  record written to `~/.dario/compare/` carried `"compare": null` and `"skipped": "compare failed:
  res.removeListener is not a function"`. Found on the production box a week into a model bake-off:
  **919 of 919 records empty**, every one of them a request that had already been sent and billed.
  The sink now implements the whole surface a forwarder touches — the EventEmitter methods plus
  `writableEnded` / `destroyed` — and is exported so a test can hold it to that shape.
  `test/compare-sink-forward.mjs` (8) drives the real `forwardToCodex` into the real sink against a
  stub backend, in both wire shapes, and keeps a negative control that reconstructs the old stub and
  asserts it still throws the exact error the box recorded. `test/compare.mjs` gains the surface
  check. The comparison was untested at precisely the seam it broke at, because exercising it
  "reads real credentials" — the stub is what made that test possible.

## [6.6.6] - 2026-09-12

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.270` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.270 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.

## [6.6.5] - 2026-09-12

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.269` → `2.1.270` for CC v2.1.270. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.6.4] - 2026-09-12

### Added

- **`dario doctor` gets a Ledger row.** Whether the ledger file can be written, when it was last
  written, and what it holds (`160 requests since 2026-09-12, $1.74 API-equivalent; last write 3s
  ago`). A bind mount that came up read-only, a home the proxy cannot create, a file a root-owned
  rig left behind — each looks exactly like "no traffic" from the outside, and the API-equivalent
  number stops moving without a word. Off → info; no file but a writable place for it → ok (it
  appears after the first request; the nearest existing ancestor is what is probed, since the
  proxy creates missing directories); unwritable → warn; unparseable → warn naming the loss;
  read-only → warn with the numbers it still holds. `ledgerReadiness()` is pure and covered in
  `test/doctor-formatter.mjs`; run live against the box's production file.

## [6.6.3] - 2026-09-12

### Added

- **Sponsors, kept honest by a script.** The GitHub Sponsors tiers promise a thank-you in every
  release's notes and, from $25/month, a line in the README. `scripts/sponsors.mjs` reads the public
  sponsor list (never private ones — the query does not ask) and renders both: the auto-release
  workflow appends the thank-you to the release body, best-effort so a GraphQL hiccup never blocks a
  release, and `sponsors-readme.yml` rebuilds the marked README block daily and opens a PR when it
  changed. `test/sponsors.mjs` (19) covers the renderers, marker replacement and the fetch's failure
  handling.

## [6.6.2] - 2026-09-12

### Fixed

- **The pricing watcher was blind for ten days, and now watches OpenAI too.** On 2026-09-02
  Anthropic renamed one column of its pricing table ("Cache hits & refreshes" → "Cache hits and
  refreshes"); `check-pricing-drift.mjs` matched headers by exact name, so every daily run since
  answered "could not determine" — exit 2, a `::warning` in a workflow log nobody reads, nothing
  filed — which is the silent-stop failure the script's own header warns about. Header names now
  fold `&`/`and`, case and spacing (`headerKey`); the footnote marker the page flattens into a cell
  (`$0.25 / MTok1`, Fable 5.1) no longer drops the row; and a page that is fetched but not
  understood is its own exit code (3) that the workflow files on the `pricing-drift` issue, leaving
  exit 2 for a fetch that failed. `OPENAI_PRICING` (6.6.0) is watched the same way against
  `developers.openai.com/api/docs/pricing.md` — the standard table's short-context columns, found by
  its heading since the batch and fast-mode tables carry the same headers — and the first watched
  run corrected it: the 5.6 family and gpt-6-astra list a cache-write price of 1.25× input, which
  shipped as the input rate; `gpt-5.3-codex` is not in the standard table and is dropped. Both
  providers report clean against today's pages. `test/pricing-drift.mjs` (60) covers the rename,
  the footnote, the OpenAI parser (heading, `-` cells, context-length suffixes, every way of not
  knowing) and the shared diff.

## [6.6.1] - 2026-09-12

### Added

- **Continuations, counted.** A mid-stream continuation (6.1) left one trace: an SSE comment every
  parser ignores. The request log now tells the hop-by-hop story: the row of a request whose stream
  died carries `continued` (`continued`, `continued-unfinished`, `resume-failed`, `no-target`),
  `continued_by` (the leg that served the rest) and `continued_after` (characters the client already
  had); every resume leg has a row of its own with `continuation_depth` and `continuation_of` — the
  number of the request it resumed, sent on the loopback as `x-dario-continuation-of` — plus its own
  `continued_*` when it died too, so a two-hop resume is three rows that point at each other.
  `/analytics` tallies per window under `continuations` (`attempted`, split into `finished`,
  `unfinished`, `failed`, `noTarget`) — the client's own request only, so a two-hop resume is one
  dying stream, not two; `dario usage` prints the tally as one line when anything died. `noTarget`
  above zero is the line to act on: streams are dying with no `--pool-fallback` entry for the other
  provider. The guard (`MidstreamGuard.outcome` / `continuedBy` / `partialChars`) is where the sites
  read it from. Unit coverage in `test/midstream.mjs` and `test/analytics-billing-bucket.mjs`; the
  wiring test asserts the tally, all three rows of a two-hop resume and the `dario usage` line
  through a real proxy.

## [6.6.0] - 2026-09-12

### Added

- **The ledger: what it would have cost.** `/analytics` forgot on every restart, so "what has dario
  saved me" was never answerable past the last few hours. `src/ledger.ts` keeps one row per UTC day,
  per model, per billing bucket in `~/.dario/ledger.json` (`ledger-<port>.json` off the default port,
  so a second instance sharing the home does not overwrite it): a request count and the four token
  buckets, never a price. Rows are priced at read time at the rate in effect on their day, so a pricing
  correction (#1047, #1048) reprices history instead of freezing the old number in. Only 2xx rows
  count; traffic metered anyway (an API key upstream, Anthropic's paid `extra_usage`) sits in its own
  column and is reported as spent, not saved. Writes are debounced and durable (`durableWriteFile`),
  the shutdown hook flushes, a file that will not parse is moved aside rather than overwritten, days
  past 730 roll off. `dario usage` opens with the number — with the proxy down it reads the file —
  `/analytics` carries it as `lifetime`, `GET /analytics/ledger` is the per-day table, the TUI
  Analytics tab shows it as **API-equivalent**. `dario usage --card[=file.svg]` writes the headline as
  a 640×320 share card. `--no-ledger` / `DARIO_LEDGER=0` turns it off, `DARIO_LEDGER_PATH` moves it.
  The test runner pins the path to a temp dir so a suite run never touches the operator's file.
  [docs/api-equivalent-spend.md](docs/api-equivalent-spend.md).
- **OpenAI rates for the ChatGPT leg.** A `gpt-*` row used to fall through to the Claude fallback and
  price a ChatGPT-plan request at Sonnet 4.6's rate. `OPENAI_PRICING` (src/analytics.ts) carries
  OpenAI's published standard-tier rates for the codex models (gpt-5.5, gpt-5.6-luna/sol/terra,
  gpt-5.4 family, gpt-5.3-codex, gpt-6-astra), read off developers.openai.com/api/docs/pricing on
  2026-09-11; unknown `gpt-*` ids take gpt-5.6-terra's rate. `pricingRateFor` also strips an effort
  suffix (`gpt-5.6-terra:high`) before lookup. Kept apart from `PRICING` so `check-pricing-drift.mjs`
  keeps diffing the Claude table against Anthropic's page; nothing watches the OpenAI table yet.
- `test/ledger.mjs` (57: bucket rule, per-day folding, prune, tolerant parse, pricing by day and
  provider, trailing windows, the text block, the card's escaping, open / debounced flush / reopen /
  corrupt-file move-aside) and `test/ledger-wiring.mjs` (21: a real `startProxy` with a Claude stub
  switching claims and a codex stub — `lifetime` on `/analytics`, the file on disk, `/analytics/ledger`,
  `dario usage` with and without a proxy, `--card`, `--json`, a fresh proxy opening on the same file,
  `--no-ledger`).

## [6.5.0] - 2026-09-12

### Added

- **The ChatGPT subscription is a pool, not a single seat (#1244 follow-up).** `selectCodexAccount` returned `[...all].sort()[0]` — the alphabetically FIRST account, every time. `dario add altman` has always been happy to store a dozen seats, and dario would use exactly one of them. That is why the account-wide 429 on 2026-09-07 took the whole GPT lane down: a healthy second seat sat there, unreachable, while every request failed over to Claude. A seat that answers 429 is now cooled for as long as the upstream asked (`retry-after`, else a minute, capped at fifteen) and the next request picks a peer; when every seat is cooling the pool says so locally instead of spending a request that can only 429 again. Reuses `ProviderCooldowns` keyed by alias rather than by provider name — already the right shape, so there is no second cool-down implementation. A recovered seat returns on its own, and a success clears its cool-down. The provider-wide cool-down behind "every seat is spent" is decided and written in the same tick: asking across an `await` left a gap a peer could use to succeed on a just-recovered seat, and the late write then cooled the whole lane against a pool that was healthy again — the single-seat outage this pool exists to prevent, reintroduced by the bookkeeping meant to prevent it.

- **Rotation is per-CONVERSATION, not per-request, and that is the design.** The Codex prompt cache is scoped to the serving account: a conversation that builds a prefix on seat A reads nothing from it on seat B, and this lane measures 59% cache share in production against a 73% controlled ceiling. Rotating per request would have traded a rate-limit problem for a cache problem and come out behind. A conversation binds to a seat and stays there until that seat actually declines, at which point the binding follows it to a peer. Bindings are bounded (500, oldest evicted first — losing one costs a cache miss, never correctness).

- **An explicit pin stays an instruction.** `x-dario-account` / `DARIO_CODEX_ACCOUNT` is honoured even while that seat is cooling: the caller asked that account a question and is entitled to its answer, 429 included. Silently serving a different seat would misattribute the reply.


- **A 429 cools the SEAT; the provider is only cooled once every seat is.** Both fixes came out of review of #1288. Cooling the provider on any single 429 defeats the pool outright — the routing gate short-circuits on `canAttempt('codex')`, so the next request never reaches selection to find the healthy peer, which is the single-seat outage this change exists to remove. Dropping provider cooling altogether is wrong the other way: a single-seat deployment would stop failing fast and re-hammer a seat already known to be limited instead of falling through to Claude.

- **A decline is recorded whether or not a fallback exists to defer to.** `onDecline` fired only inside the `deferOnUnavailable` branch, so with no `--pool-fallback` configured a 429 went straight to the client and the seat was never cooled — selection returned the same limited account forever.

- **The cool-down is cleared on a 2xx, not on `forwardToCodex` returning true.** That return means "I wrote a response", which is equally true when what it wrote was the upstream's 429 — so the clear erased the cool-down one line after recording it and the pool never rotated. Caught only by the proxy-level test; every unit assertion passed throughout.


- **Mid-flight failover: a 429 is rescued by a peer inside the SAME request.** A decline lands before any body is written, so the request can be handed to a healthy seat rather than failed. Without it the pool only helped the request AFTER the one that discovered the limit — the discovering request still failed, on every window rollover. `deferOnUnavailable` is widened to `canDefer || a peer exists`, because otherwise a decline with no Claude fallback configured writes the 429 to the client and returns true, leaving nothing to retry onto. A peer whose cached slug list demonstrably lacks the model is skipped (trading a 429 for a 400 helps nobody) and the scan CONTINUES to the next candidate — seats do not all publish the same slugs, and stopping at the first incompatible peer abandoned a later seat that could have served, which with no Claude fallback sent the declining seat’s 429 to the client (caught in review of #1288). An unknown list still gets a try, and the check is the cached `peekCodexModelSlugs` read, so it never costs an upstream call. Terminates by construction — every candidate is added to the per-request tried set and `selectCodexAccountExcluding` never returns one already in it.

  Both directions, not just the primary one. The peer retry first went into the Codex route only; the Claude-to-Codex pool fallback still deferred solely when an api-key backend followed it (`openaiBackend !== null && shape === 'openai'`), so with two seats and no api-key backend a 429 from the selected seat was written to the client while a healthy peer sat unused — the pool helping every route except the one that exists for when the other provider has already given up (caught in review of #1288). That route now runs the same excluding-seat loop, and re-picks the fallback model per seat, since peers need not list the same one. `test/codex-pool-fallback-seat-rotation.mjs` pins it at the proxy level.

  All THREE forwards, and one handler between them. #1291 added a native `/v1/responses` passthrough for ChatGPT-subscription models, and it sat outside the retry loop with no decline contract: a 429 there called nothing, so the seat was never cooled and selection handed the same limited account back on every following request — the single-seat outage this change exists to remove, surviving on the one wire shape Codex CLI actually speaks. `forwardResponsesToCodex` now reports declines and can defer exactly as `forwardToCodex` does, and the branch runs inside the same loop on the same seat sequence. The decline handler is defined ONCE and passed to all three forwards: it was hand-copied per call site, and that is precisely how one path ended up cooling nothing while its neighbour cooled correctly, so a fourth call site now inherits it by construction. `test/codex-pool-responses-seat-rotation.mjs` pins the native path at the proxy level.

  Deliberately NOT headroom routing like the Claude pool. Claude reports `anthropic-ratelimit-*` on every response, so that pool reads utilisation before it picks; the Codex backend states nothing until it 429s, so the only signal is the decline itself. This is fill-first with cool-down eviction, which is what the available signal supports — if the backend ever reports utilisation, that is where headroom goes.

## [6.4.0] - 2026-09-12

### Added

- **Web search on the ChatGPT plan for Anthropic-shape clients.** A `/v1/messages` request that
  declares Anthropic's hosted `web_search_20260209` (or `_20250305`) tool used to lose it on the codex
  leg — the translator skipped every tool without an `input_schema`. It now becomes the backend's own
  hosted `web_search` tool (`allowed_domains` → `filters.allowed_domains`, `user_location` carried;
  `blocked_domains` and `max_uses` have no equivalent and are dropped), and the request asks for
  `web_search_call.action.sources`. On the way back a `web_search_call` item becomes a
  `server_tool_use` block (`{query}` for a search, `{url}` for an opened page) followed by a
  `web_search_tool_result` block listing the searched pages, and each `url_citation` annotation
  becomes a `citations_delta` (`web_search_result_location`, cited text cut from the streamed text)
  on the text block — streamed, and folded the same way into the buffered message. Probed and then
  verified live on the ChatGPT backend (2026-09-12): `include: web_search_call.action.sources` is
  honoured, `search` / `open_page` actions, `url_citation` annotations. Codex accepts `include` now
  (`CODEX_SUPPORTED_FIELDS`). Forcing the search (`tool_choice: {type: "tool", name: "web_search"}`)
  travels as the backend's hosted-tool choice `{type: "web_search"}` — the flattened function form
  names a function the request never declared and the backend 400s it. The Claude pool is unchanged:
  the CC template presents Claude Code's own client-side `WebSearch`, so a hosted server tool does not
  reach Anthropic there.
- `test/codex-web-search-wiring.mjs` (13: a real `startProxy` and a codex stub speaking the probed
  shapes — streamed blocks, indices, the citation's span, the folded message, the forced choice) plus
  the translator tests for the tool mapping, the forced choice and the stream mapping (search with
  sources, open_page, no sources).

## [6.3.0] - 2026-09-12

### Added

- **`POST /v1/responses` — the OpenAI Responses API on dario, so Codex CLI runs on a Claude plan.**
  Codex CLI 0.154 dropped `wire_api = "chat"` for custom providers (openai/codex discussion 7782): a
  provider speaks Responses or it cannot be used. The request is translated once at the front door
  into the Messages body every other path already serves (`src/responses-inbound.ts`: instructions
  and developer messages to the system prompt, `function_call`/`function_call_output` to
  tool_use/tool_result with call ids preserved, function tools and flattened `namespace` groups,
  `tool_choice`, `parallel_tool_calls`, `max_output_tokens`, `reasoning.effort` as dario's own
  `model:high` spelling, `additional_tools` input items) and then runs as an ordinary Anthropic-shape
  request — pool, template, failover, mid-stream continuation. Everything written back passes
  through a write boundary that turns Anthropic SSE into the Responses event sequence (created,
  output_item.added/done, output_text and function_call_arguments deltas, reasoning summaries,
  completed with usage in OpenAI terms) or a buffered message into a response object, and an
  Anthropic error into the OpenAI envelope. A ChatGPT-subscription model on this route is passed
  through to the codex backend untouched (`forwardResponsesToCodex`), which is what keeps Codex's
  newest request features working there. Hosted tool types, `custom` tools, inbound `reasoning`
  items and `text.format` are dropped and said so at `--verbose`; `previous_response_id` is forwarded
  on the passthrough and a 400 naming the field on the Claude pool (dario is stateless there). Verified live with Codex CLI 0.154.0 on a Claude Max plan: a plain turn and
  the full `exec_command` loop, prompt cache 98–99% from the second turn; the same loop on a ChatGPT
  plan through the passthrough. `docs/integrations/codex-cli.md`.
- `test/responses-inbound.mjs` (50) and `test/responses-inbound-wiring.mjs` (25: a Codex-shaped
  request on the Claude pool translated both ways, the tool round trip, the codex passthrough with
  `additional_tools` and the response ending on the terminal event, non-stream, invalid JSON,
  `previous_response_id`).
- **The Claude Code wire-drift feed** — <https://askalf.github.io/dario/drift-feed/>: every change to what
  Claude Code sends on the wire, as the template watcher observed it, as a page + RSS + JSON Feed.
  Built from git history alone (`scripts/drift-feed.mjs` walks the commits that touched
  `src/cc-template-data.json` and diffs consecutive snapshots: beta flags, tools and tool schemas,
  headers, body field order, the system prompt and its variants with a bracketed excerpt of the
  changed span) and deployed to GitHub Pages by `.github/workflows/drift-feed.yml` on every template
  change, daily, and on demand. A release-number change inside a header (`user-agent`) is a version
  label, not a wire change; a release that changed nothing on the wire still gets a line saying so.
  `test/drift-feed.mjs` pins the diff.

## [6.2.1] - 2026-09-12

### Added

- **`dario doctor` reports mid-stream continuation.** A `Continuation` row next to `Failover` says
  which hops a dying stream can take on this host: same model then the chain (two hops), same
  model only (no chain, or a chain with nowhere to go — pointing at the Failover row), or off.
  Configuration only, like Failover; `continuationReadiness()` is pure and every branch is tested.
- **`DARIO_CHAOS_CUT_AFTER=<chars>`** kills the first streamed answer after that many characters
  (`DARIO_CHAOS_CUT_STREAMS=<n>` for the first n), from dario's side, the way a real reset does, so
  the continuation can be watched on demand with any client. Spares resumes; applied to the Claude
  and the codex leg alike; warns loudly at startup. A demo and test affordance, never a default.

## [6.2.0] - 2026-09-11

### Changed

- **Mid-stream continuation resumes on the same model first.** 6.1.0 only knew one target: the
  other provider's `--pool-fallback` entry, so a user with one plan and no chain got nothing, and a
  user with both got a model swap for what is usually a transient reset. The first choice is now
  the model the client asked for — a fresh request through dario's own front door, where the pool
  picks a seat (the sticky binding keeps the prompt cache warm) and the existing pre-byte failover
  already covers a provider that cannot take it at all. The other provider's chain entry is the
  second choice, taken when the first delivers nothing (refused, unreachable, dead before its first
  byte) or when the resume itself dies mid-way — in which case the resume's own guard makes the hop
  and the client stream carries two seam comments, `(same model)` then `(codex live)` /
  `(claude pool)`. `x-dario-continuation` now carries the depth; depth 2 is never continued, so it
  is two hops and never three. The log names who served each continuation
  (`continuation done by claude-opus-5: +1444 chars …`). `docs/midstream-continuation.md`.
- `test/midstream-continuation-wiring.mjs` rewritten around per-request plans (93 unit + 43 wiring
  assertions): same-model resume on both wire shapes, same-model refused → other provider,
  same-model dies → second hop inside the resume with both seams on the client stream, codex
  `response.failed` → codex again → Claude, nobody left for the second hop → left unfinished,
  depth-2 never resumed.

## [6.1.0] - 2026-09-11

### Added

- **Mid-stream continuation — the answer does not stop when the plan does.** A streamed
  `/v1/messages` or `/v1/chat/completions` answer that dies part-way through (upstream socket
  reset, in-band `overloaded_error`, codex `response.failed`) used to end where it broke: no
  `message_stop`, no `[DONE]`, an SDK throwing "stream ended without producing a Message", every
  word already delivered wasted, and no failover because bytes were on the wire. dario now finishes
  the SAME client stream from the other subscription. The resume goes through dario's own front
  door (a loopback request, so the pool, the codex translator and every request rule apply to it)
  at the other provider's entry in `--pool-fallback` — a Claude stream resumes on the codex half of
  the chain, a codex stream on the Claude half — with the partial answer appended as the assistant
  turn and a transport notice as the user turn. The resume's first text block continues the
  client's still-open block, its thinking is dropped, further blocks are renumbered, and it closes
  the message; an SSE comment marks the seam. No assistant prefill (a 400 on Claude 4.6+, absent on
  Responses): the notice asks the model to repeat the last ~40 characters verbatim and dario trims
  the repeat with a whitespace-normalized match, so the join — a space, an indent, half a word — is
  rendered by the model and only cut here. Only the resume's own terminal event finishes the
  message: a resume that dies too leaves the stream unfinished rather than closing a twice-truncated
  answer as complete. A cut inside a `tool_use` block is not resumable and
  ends as before; so does a stream with no chain entry for the other provider, with one log line
  saying why. The request's queue slot is released before the loopback so a one-slot proxy does
  not wait on itself. On by default; `--no-midstream-continue` / `DARIO_MIDSTREAM_CONTINUE=0`
  turns it off. `src/midstream.ts`, `docs/midstream-continuation.md`. Proven outside the proxy
  first against production 6.0.51 with real Opus 5 and a real ChatGPT Plus account, both
  directions, prose and code: ten runs, zero restarts, zero preamble, zero repetition, the
  official `@anthropic-ai/sdk` accepting every spliced stream as one message.
- `test/midstream.mjs` (87 assertions: frame splitter, client-stream state, the anchor/trim/seam
  rules, the resume body, the splicer on both wire shapes, the guard against a fake loopback) and
  `test/midstream-continuation-wiring.mjs` (36 assertions against a real `startProxy`: a Claude
  stream resumed on codex on both wire shapes, a codex `response.failed` resumed on the Claude
  pool, an in-band `overloaded_error` withheld and resumed, a resume that dies mid-way left
  unfinished, a `tool_use` cut left alone,
  `--no-midstream-continue`, no nesting, and queue-slot accounting on a `--max-concurrent=1`
  proxy).

## [6.0.53] - 2026-09-11

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.269` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.269 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.0.52] - 2026-09-11

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.268` → `2.1.269` for CC v2.1.269. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.

## [6.0.51] - 2026-09-11

### Documentation

- **How to reach extra usage once every seat is parked, and what it costs (#1282).** The parked
  429 is decided from the seats’ own rate-limit verdicts before anything is sent, and the
  overage-guard is reactive — it reads the `representative-claim` on a response that already came
  back. Neither knob unlocks the other, so `DARIO_OVERAGE_GUARD=off` does not change the parked
  answer; the reporter read that correctly off the source. What was missing is that the escape
  already exists: a **seat pin** (`x-dario-account`) is assigned before the parked check runs, so a
  pinned request goes upstream and the real status comes back. `multi-account-pool.md` now says so,
  next to the two consequences that make it a deliberate choice — the default guard **halts the
  proxy** behind a response that bills to anything but the subscription, and a successful pinned
  response **un-parks that seat** for ordinary traffic. `--pool-fallback` is named as the different
  answer it is: it keeps the gateway serving by going to another provider, never spending
  Anthropic extra usage.

### Added

- `test/pool-parked-pinned-escape.mjs` — 21 assertions over the whole path: an ordinary request
  answered locally with nothing upstream, a pinned request reaching upstream on its seat and
  returning the real status, the seat leaving `rejected` afterwards, the guard halting behind it by
  default, and the same probe staying survivable under `warn` and with the guard off.


## [6.0.50] - 2026-09-10

### Fixed

- **The README still told operators to configure a model their account cannot serve (#1272).** 6.0.47 recorded that the tier-map example had been moved off `gpt-5.4-mini`, and it had been — in `pool-fallback-tier.ts` and the test fixture, but not in `README.md`, which is the copy an operator actually pastes from. `--pool-fallback=haiku:gpt-5.4-mini,...` now reads `haiku:gpt-5.6-luna,...`. Anyone who followed the documented example got a haiku rung the backend rejects, on a path that only executes once the Claude pool is already drained — so the failure surfaces during overflow, which is the worst moment to discover it. The unrelated `gpt-5.4-mini` entries (the legacy OpenAI-name translation in `proxy.ts`, and the synthetic slugs in the tier-selection tests) are deliberately untouched.

### Changed

- **Codex model snapshot reseeded from the live account list.** `test/fixtures/codex-models.snapshot.json` still carried `gpt-5.4-mini`, so `codex-drift-watch` compared every run against a baseline the account no longer matches and reported the same drift indefinitely. Reseeded verbatim from the artifact of run 34462983621 per the procedure in the workflow header. The delta is exactly one withdrawn slug — nothing added, no visibility changed — so the watcher is now able to report the *next* change instead of re-reporting this one.

## [6.0.49] - 2026-09-10

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.268` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.268 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.

## [6.0.48] - 2026-09-10

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.267` → `2.1.268` for CC v2.1.268. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.

## [6.0.47] - 2026-09-10

### Fixed

- **`gpt-5.6-luna` reads as a tier instead of falling through to whichever one is written first (#1272).** codex-drift-watch reported the account-visible model list as `gpt-5.5`, `gpt-5.6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-reserve`. The Codex rungs are a size ladder — `sol` (sun) > `terra` (earth) > `luna` (moon) — and `selectPoolFallbackModels` reads model *names* because the backend publishes a routable set and no tier metadata. `luna` matched none of the three tier tests, so a request naming it fell to `default` and, with no `default:` entry in the operator's map, to `tiers.values().next().value` — the first entry, i.e. whichever tier happened to be typed first. On an opus-first map that silently routed luna traffic to the **most expensive** rung. `luna` now joins `haiku|mini|small`. A genuinely unclassifiable slug (`gpt-reserve`) keeps the documented first-entry behaviour, which is unchanged. The wire contract itself did not drift — `codex-drift-watch` reported it passing for `gpt-5.6-sol`; only the model list moved.

### Changed

- **The tier-map doc example no longer names a model the account cannot serve.** `haiku:gpt-5.4-mini` → `haiku:gpt-5.6-luna`; `gpt-5.4-mini` is not on the account-visible list any more. This is a comment and a test fixture only — there is no hardcoded default tier map, and the `gpt-5.4-mini` entry in `proxy.ts`'s `OPENAI_MODEL_MAP` is the unrelated legacy OpenAI-name → Anthropic-model translation, which is untouched.


## [6.0.46] - 2026-09-10

### Changed

- **README line-count claim refreshed `~32k` → `~33k`.** `src/` is 33,005 lines across 68 files; this PR's 62 carried the total past `check-readme-line-count.mjs`'s ±1000 tolerance. Both claims updated — the hero line the guard reads, and the Source row in the comparison table, which the guard does not read and which would otherwise have drifted on unnoticed.

### Fixed

- **A utilization reading now expires with the window it was measured in, so a seat whose window has rolled over stops looking full (#1244).** #1232 let a *rejection* expire against `anthropic-ratelimit-unified-reset`; the utilization on the same snapshot never got the same treatment, and that asymmetry strands a seat that never 429'd at all. A seat whose last response read `5h 99%` computes headroom `0.01`, under `POOL_HEADROOM_FLOOR` (`0.02`) — and below the floor the selector skips it, `pickFillFirst` won't take it, sticky bindings rebind away from it, and `drainQueue`'s probe loop *breaks* on it. Nothing sends it a request, so `updateRateLimits` never runs, so the reading never refreshes; unlike a rejection there is no all-exhausted fallback to rescue it, because it was never ineligible, only permanently unattractive. Reported on a nine-seat pool: all nine read `0.98`–`1.03`, every seat sat at or under the floor and `waitForAccount` queued until it timed out — the whole pool reporting exhausted while two of its seats carried `reset_in_ms: 0` and were provably free, one of them having served exactly ONE request 3.7 hours earlier, and `rejected_count: 0` on every seat (which is why none of the rejection-side fixes — #1232, #1254, the 6.0.39 cool-down — reached it: each requires a 429 to have happened). `computeHeadroom` now retires a reading whose stated reset has passed, dropping only the bucket the reading's own `claim` names: a five-hour rollover must not clear a seven-day reading, or traffic lands on a seat whose weekly quota really is spent, and a `claim` naming neither window is left untouched rather than guessed at. The check is the stated rollover itself, deliberately **not** `rateLimitWindowPassed` — that predicate answers "is this rejection over" and reports true for a non-exhausted 429 as soon as its cool-down elapses, which would zero a true `5h 99%` reading a minute after the 429. Zeroing rather than flagging is what returns the seat to service: it is picked once and its own response refreshes the reading, costing no synthetic probe.


## [6.0.45] - 2026-09-09

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.267` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.267 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.0.44] - 2026-09-09

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.266` → `2.1.267` for CC v2.1.267. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.

## [6.0.43] - 2026-09-09

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.266` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.266 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.0.42] - 2026-09-09

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.265` → `2.1.266` for CC v2.1.266. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.0.41] - 2026-09-08

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
- **`mid-conversation-tool-changes-2026-07-01` is opus/fable-only.** The rebake put the new beta into `TEMPLATE.anthropic_beta`, and `betaForModel` passed it through to every family. The live wire-drift capture on CC 2.1.265 has it on `claude-opus-4-8` / `claude-opus-5` / `claude-fable-5` and **not** on `claude-sonnet-5` or `claude-haiku-4-5`, so dario would have sent a beta the real client never sends for those two. The sonnet line and haiku now strip it — the same split as `mid-conversation-system` in #667, one family-generation later.
## [6.0.40] - 2026-09-08

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.263` → `2.1.265` for CC v2.1.265. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.0.39] - 2026-09-08

### Fixed

- **Fable's weekly allowance now counts toward headroom (#1262).** It arrives on the wire as `7d_oi` — the plan's included-overage credit — not as `7d_fable`, so `computeHeadroom` looked up a bucket that has never existed and read a seat at `7d 0.63, 7d_oi 0.98` as 37% free when it was two points from a hard 429 (live evidence 2026-07-05: at `7d_oi ≥ 1.0` Fable answers 429 `rate_limit_error` while Opus keeps serving). `WIRE_BUCKET_BINDINGS` seeds `oi → fable` with that evidence, and a seat also *learns* which bucket binds which family from its own responses — an `*_overage_included` claim, or a `7d_<bucket>-status: rejected`, on a response for family F binds that bucket to F on that seat. The reporter's exact repro now yields `0.02`. `dario doctor` labels the bucket `Included overage credit (7d, oi)` instead of presenting it as a model family, and `pool-e2e` exercises the header Anthropic actually sends.
- **A 429 that names no exhausted window no longer parks the seat until its stated reset (#1244 follow-up).** The status code alone used to decide, and the fleet box parked a seat for **546 hours** on a 429 reading `5h 0%, 7d 0%, claim unknown`. `markRejected` now asks the headers: a utilization at or past the 1.0 threshold on any window or bucket parks until `reset`, as before; anything else cools for the response's `retry-after` (or one minute), stays probeable, and logs which stated reset it declined to honour. Snapshots from before the field behave exactly as before.
- **The non-window cool-down cannot be bypassed by the fallback paths.** Caught in review on #1264: `isParkedInLiveWindow` reports false for a cooling seat by design, and both fallback filters (the all-exhausted branch of `select()` and the mid-flight `selectExcluding()`) tested only that — so a seat that had just answered `retry-after: 17` could be retried inside the same client request, which is the retry storm the cool-down exists to prevent. Both now filter on one named predicate, `isProbeable`, so a future not-askable state cannot be added to one path and missed by the other. `parkedUntil` / `parkedCount` count a cooling seat too, so a pool that is entirely parked-or-cooling answers an honest local 429 with `retry-after` at the earliest return instead of spending a probe that can only 429 again. An auth cool-down still does not count as a rate limit.
- **"Shares a window" is no longer inferred from a shared reset second (#1263).** Anthropic aligns the five-hour reset to a 20-minute grid — two demonstrably different accounts both resetting at exactly `:40:00` — so a window has 15 possible reset seconds and a pool of 18 seats collides by pigeonhole. That inference told an operator seven independent colleagues were one subscription. `sharesWindowWith` / `distinctWindows` now mean the same account (below), and nothing is claimed that the token did not say.

### Added

- **Seats know who they are.** At grant time every add path reads the token's OAuth profile (`GET /api/oauth/profile`) and records the account uuid, the (masked on every surface) email, the organization uuid and its `rate_limit_tier` / `seat_tier`. A record from before this is filled in on its next token refresh. Surfaced as `accountId` / `accountEmail` / `sameAccountAs` on `GET /accounts`, `account_id` / `account_email` / `same_account_as` on the admin listing, `account …` and `same account as …` in `dario accounts list --live`, an `Accounts` row in `dario doctor`, and a start-up line per duplicate pair: `seats "busy" and "twin" are the same account (ma***@example.com)`.
- **Per-seat client identity, and `dario accounts identity`.** Every add path copied the machine's Claude Code identity into every alias, so a pool of colleagues' tokens on one machine presented ONE `device_id` / `account_uuid` in `metadata.user_id` across every account it held — and Anthropic ties what it sees to that identity. A new alias now takes the local identity only when no other alias holds it or the holder is proven the same account; otherwise it gets its own, as a machine without Claude Code always did. `dario accounts identity` reports what each seat presents and which seats share one across different accounts; `--fresh <alias>... | --all` rewrites them, and the running proxy presents the new identity on the seat's next request. `dario doctor` gained a `Client identity` row that warns on the shared case. Existing seats are never rewritten unasked.

## [6.0.38] - 2026-09-07

### Fixed

- **An effort suffix on a Codex model name works, instead of answering 400 `model_unroutable` (#1260).** `#419` let a client that cannot set `output_config.effort` choose one by model name (`opus-4-8:high`, or Cursor's `claude-opus-4-8-high`). Only the Claude half ever honoured it: routing matched the model against each provider's list *before* the suffix was stripped, so `gpt-5.6-terra:high` matched nothing and was refused locally while `claude-sonnet-5:high` served fine. The two existing strip sites skip OpenAI-shaped names deliberately, because an openai-compat backend may serve a model whose real id ends in `-high` and a blind strip there would rewrite a legitimate name against a catalog dario cannot see. Codex is the one provider that publishes its routable set, so the strip now also happens after discovery, guarded by the same as-written-wins rule `resolveClaudeTarget` uses for chain entries (#1161): strip only when the name as written matches no slug and the stripped name matches one. A slug that genuinely ends in an effort word is still routed exactly as written, a model no provider lists is still refused, and the suffix never reaches the backend. The named effort is carried into the Codex request as `reasoning.effort`.
- **A `--pool-fallback` chain entry naming a Codex model may carry an effort suffix too (#1260).** `pickCodexFallback` matched entries against the account's slugs literally, so `gpt-5.6-terra:high` matched nothing and the entry was skipped in silence — no error, no log, just a failover the operator configured that never fired. It now reads the suffix under the same guard and carries the declared effort into the failover request, which is what the Claude end of a chain has done since #1161.

### Changed

- **`reasoning.effort` accepts the levels the backend actually has.** The thinking-budget mapping only ever produced `low`/`medium`/`high`; a named effort can now also be `none`, `minimal`, `xhigh` or `max` (`ultra` is not a level the backend accepts). dario's own `ultracode` tier maps to `max`, the nearest upstream equivalent, rather than being dropped. `REASONING_HEADROOM` gained reservations for the new levels — measured through dario on one identical prompt with only the level changing, `low` returned 1,982 output tokens, `high` 3,947 and `max` 11,160, so the reservations sit above that trend rather than on it. Under-reserving is the failure the table exists to prevent: reasoning eats the whole budget, the response comes back `incomplete`, and the turn arrives empty.

## [6.0.37] - 2026-09-07

### Fixed

- **`/status` and `/health` report the version the proxy is actually running (#1244 follow-up).** `darioVersion()` read `package.json` lazily on the first call and cached that, so an `npm i -g` under a running proxy — which rewrites `package.json` in place without touching the process — moved the reported version without moving a line of the code answering requests. A proxy that had not served `/status` before the upgrade answered its first one with the **new** number while still executing the **old** build, the exact opposite of what the field was added for (#640: confirm an auto-update actually rolled the running proxy). It is how #1244 lost a round trip: `/status` read `6.0.34` while `GET /admin/accounts` was still emitting the 6.0.33 field set with no `organization_id`, so "upgrade, then read `organization_id`" looked already done and the seat's real diagnosis stayed out of reach. The version is read at module load now, which for the proxy is process start, so the number moves only when the process does. A missing or malformed `package.json` still reports `unknown` and never throws.

## [6.0.36] - 2026-09-07

### Fixed

- **`dario accounts list --live` no longer crashes against a proxy from the previous release.** The `/accounts` response is accepted on `mode` plus `accounts` being an array, and nothing checked the seats themselves — so during a normal upgrade, where the newly installed CLI queries a still-running older proxy, `sharesWindowWith` was absent and `.length` on it threw `TypeError: Cannot read properties of undefined`. The command then neither rendered live data nor took the on-disk listing it advertises as the fallback. Every additive field the team-gateway work introduced (`sharesWindowWith`, `organizationId`, `grantedAt`, `action`) is now defaulted at that client boundary, along with the counters and the utilisation readings, so a pre-upgrade payload prints a thinner seat line instead of dying. The renderer is split out as a pure function and covered by a legacy-payload test.

## [6.0.35] - 2026-09-07

### Fixed
- **A pool with every seat parked answers 429 locally instead of re-probing a parked seat on every request (#1244 follow-up).** When no seat was eligible, `select()` handed back the seat with the earliest reset and the request went upstream anyway — one guaranteed 429 per request, and mid-flight failover then walked every other parked seat too. On the #1244 gateway that put `rejected_count: 500` next to `request_count: 1` on one seat inside a single window, which read as a seat that needed a re-login. A seat parked inside a live window is now never re-probed: the request is answered with `429`, `retry-after` at the earliest reset and `x-dario-upstream-rejection: pool_parked`, nothing goes upstream, the Claude provider is cooled to that reset so an armed fallback chain sees the state, and one log line marks the transition. A rejection with no stated reset stays probeable, since asking is its only way back; a parked seat returns on its own when its window rolls, as since 6.0.30.

### Added
- **`action` on both account listings (#1244).** `GET /accounts` and `GET /admin/accounts` carry the operator's next step next to `status`: `none`, `wait` (a live rate-limit window, or a single auth blip — the seat comes back on its own) or `regrant` (an auth-failure streak, a dead refresh token). "Do I have to re-login?" is now one field. `dario accounts list --live` prints it as a `next:` fact on the seat.

## [6.0.34] - 2026-09-07

### Added

- **Shared pool state across instances: `--pool-shared-state` (#993 follow-up, the two "not solved" items in multi-instance.md).** Two replicas behind one Service each kept their own rate-limit accounting and sticky bindings, so each believed a seat had full headroom, each ate its own 429 to learn otherwise, and a conversation re-cached its prompt prefix on a different seat per replica. With `DARIO_POOL_SHARED_STATE=1` (or `--pool-shared-state`) every instance reports each reading it takes to the refresh-lock service it already shares and pulls the others' readings every two seconds (`--pool-shared-state-interval=MS`), adopting any newer than its own: a 429 taken on one instance parks the seat on all of them within a pull, logged on each as `seat "busy" parked by peer <id>'s reading: …`, with `rejectedCount` staying each instance's own and `readingFrom` on `GET /accounts` / `reading_from` on `GET /admin/accounts` saying whose reading a seat carries. Sticky bindings are published on bind and on failover rebinding, and an instance with no binding of its own asks the service before choosing, so the second turn of a conversation that started on the other replica reads the cache the first turn wrote. Both reference backends (`redis-lock/`, `cloudflare/refresh-lock/`) serve the three new endpoints under the same bearer; what crosses the wire is snapshots, aliases and hashed sticky keys. Fails open like the lock: an unreachable service is one log line per outage, and `GET /accounts` carries a `sharedState` block with the instance id, last pull, adoption and error counts. Off by default; off is byte-identical to before.
- **Requests can name their consumer; dario attributes by it and can pace by it (#1244 follow-up).** A pool shared by a team served everyone through one `DARIO_API_KEY` with no way to say whose traffic went where, and one heavy user could hold every concurrency slot. An `x-dario-consumer` header (one printable token, ≤64 chars) names the consumer; without it, attribution falls back to a hash of the body's user id — the Anthropic `metadata.user_id` with Claude Code's per-session suffix dropped so one person is one key across sessions, or the OpenAI `user` field — so no account id or raw user id becomes an analytics key. `GET /analytics` gains `perConsumer` (requests, tokens, cache share, estimated cost, the seats the consumer landed on, last model); request log lines and the `-v` usage line carry `consumer`; the TUI's Hits tab shows it. `--max-concurrent-per-consumer=N` (`DARIO_MAX_CONCURRENT_PER_CONSUMER`, default 0 = off) caps in-flight requests per named consumer: a consumer at the cap waits in the queue while slots stay free for everyone else, and a freed slot goes to the first waiter whose consumer is under its cap, so one user's backlog never holds up another's next turn. The queue snapshot on `/analytics` and `/health` reports `maxConcurrentPerConsumer` and `consumersActive`. Only the header paces (the body is parsed after the slot is taken); unnamed requests are never capped.

- **Each seat reports the organization its token belongs to, and which other seats share its window (#1244).** The report behind #1244 had a usage page reading 0% for a seat whose responses said 104% — a token on an organization other than the one on screen — and "a few" seats showing the same thing, which is what one subscription under several aliases looks like: the pool counts one window several times, the busiest alias fills it for all of them, and the others park on their first request. Every seat now carries `organizationId` (the `anthropic-organization-id` its responses carry, learned on the first response and written to the seat's record by its next token refresh — the write that already exists, so nothing new races it — after which `dario doctor` and a restarted proxy know it without a request) and `sharesWindowWith` (the other aliases whose last reading names the same live window — same representative claim, same reset second; two independent windows all but never share a reset second, and the window rather than the organization is what seats can share). `GET /accounts` adds `distinctWindows`; `GET /admin/accounts` carries `organization_id` / `shares_window_with`; `dario doctor` gains an `Organizations` row; the proxy says it once when the second reading arrives. `dario accounts list --live` prints the running proxy's view of the pool — status and countdown, reading and age, requests served and 429s answered, organization, shared windows, grant age — where the plain listing only knows what is on disk.

### Changed

- **The npm package listing describes both plans (#1246).** `description` and `keywords` now match the README's two-plan story — Claude and ChatGPT, either wire shape, automatic failover; keywords add chatgpt, codex, claude-code, cursor, cline, aider, agent-sdk and llm-proxy and drop the generic ai / api.

## [6.0.33] - 2026-09-07

### Fixed

- **A seat parked on a 429 now says so: on what reading, until when, and that it was tried (#1244).** Reported on a six-seat pool: one seat listed as `util5h: 1.04, claim: five_hour, status: rejected, request_count: 0` while the operator's usage page for it read 0%, and the only thing that cleared it was a re-login. Every field was true — that seat's organization had answered the seat's first request with 429 at 104% of its five-hour window — but nothing said so. With a peer to fail over to the client saw 200 and the proxy logged nothing about the seat; the listing carried no reset and no reading age; and `request_count` stayed at 0 because a 429 serves nothing and only served requests were counted, which made the rejection read as one dario had invented. Now the proxy logs `rate limited (429) on account "<alias>": 5h 104%, 7d 25%, claim five_hour, resets in 37m — parked until the window rolls` the moment a seat leaves rotation (once per parking; the re-probes the all-exhausted fallback makes stay `-v`); `GET /accounts` carries `resetAt` / `resetInMs` (when the rejection lifts — for an `allowed` seat, when its representative window rolls) and `rejectedCount` / `lastRejectedAt`; `GET /admin/accounts` carries the same as `reset_at` / `reset_in_ms` / `rejected_count` / `last_rejected_at`, plus the `last_observed_at` / `util_age_ms` reading age that #1032 added to `GET /accounts` and this surface's own mapper dropped; the TUI accounts tab shows `rejected 37m`. The status vocabulary — `allowed`, `rejected`, `unknown`, `auth-cooldown` — and what to do about each is written down in [multi-account-pool.md](./docs/multi-account-pool.md#reading-a-seats-status).
- **A re-login under an existing alias starts the seat fresh.** The pool's hot reload after `POST /admin/login/complete` (any reconcile, in fact) kept the alias's live state for the new credential — its rate-limit reading and rejection, its auth cool-down and failure streak, its identity — so a seat re-granted to clear `auth-cooldown` stayed cooling until the old streak's timer ran out (up to 30 minutes), and one re-granted on a different organization stayed parked on the old organization's window. A record whose `grantedAt` differs from the live entry's now resets that state and takes the record's own identity; a reconcile carrying the same grant (a token refresh, an admin change to another seat, a peer instance's rotation in HA) keeps it, as before, and so does a record that states no grant at all.

## [6.0.32] - 2026-09-07

### Fixed

- **A model no provider lists is refused locally instead of forwarded to the Claude pool to 404 (#1236).** The Claude adapter claims any request the Codex and openai adapters decline, so a name none of them lists — a ChatGPT slug the account does not have (`gpt-5.6-terra`), a slug de-listed or missing while discovery is degraded, a typo that belongs to no family (`gtp-5.6-sol`) — went to `api.anthropic.com` verbatim and came back as Anthropic's `404 not_found_error "model: …"`, attributed to whichever seat sent it, after spending a pool request. The router now asks the positive question the failover chain already asks (`isClaudeServableModel`) and answers `400` locally in the endpoint's own wire shape, with `x-dario-upstream-rejection: model_unroutable` and a message naming the providers consulted; under `--verbose` the log line reads `no provider lists <model>; refusing`, so a fleet log can tell it from a real Anthropic model error. Deliberately still forwarded: a `claude-*` name the catalog does not know (the live catalog can lag a brand-new model, and Anthropic's own 404 stays authoritative there), a request under a server-wide `--model`/`--fast-model` override, upstream API-key mode (no pool to protect), and an OpenAI-shape name the legacy `OPENAI_MODEL_MAP` translates.
- **A dated model id is servable when the catalog knows its short form, and vice versa.** The catalog keeps one spelling per model (the short id when upstream lists both — `normalizeUpstreamIds`), while clients and `--pool-fallback` chains may use either; the servability test compared spellings literally, so a chain entry like `claude-opus-4-8-20260101` was silently skipped. Compared with the date stripped on both sides now; the name is forwarded as written, since Anthropic accepts both forms.

### Changed

- **proxy: the request body is JSON.parsed once per request again.** The invalid-body guard from #1231 parsed the body to validate it, then the provider-prefix block and the codex model peek each parsed the same bytes a second and third time. The guard's object is now the shared `parsedBody`; no behaviour change, one parse less per request on large prompts (second-read finding on #1231).

## [6.0.31] - 2026-09-06

- **Codex requests now carry a `prompt_cache_key`, and cached prompt tokens are reported on both wire shapes.** The ChatGPT Codex backend caches prompt prefixes on its own, but the key is what routes same-prefix requests to the machine holding the cache (the Codex CLI sends its session id on every turn; dario sent nothing, so every fleet request re-sending the same system prompt was routed blind). dario now sends one on every request: a client's own `prompt_cache_key` when the chat body has one, else a hash of the Anthropic-shape `metadata.user_id` (one key per Claude Code session, with the account and session ids never leaving in the clear), else a hash of the request's model, instructions and tool names so every caller with the same prefix shares a key. The backend's `input_tokens_details.cached_tokens`, which dario parsed and discarded, now reaches the client: `prompt_tokens_details.cached_tokens` on chat/completions, and `cache_read_input_tokens` / `cache_creation_input_tokens` on `/v1/messages` with `input_tokens` netted down to the un-cached remainder, the way Anthropic counts (copying the OpenAI total across would have made Claude Code's context meter count the cached prefix twice). Analytics rows, the request log and the `-v` usage line carry the same numbers for codex-served requests. `/analytics` now reports cache totals at all: `totalCacheReadTokens`, `totalCacheCreateTokens` and `cachedPromptPercent` on the window and all-time blocks, `cacheReadTokens` / `cacheCreateTokens` / `cachedPromptPercent` per account, and the per-model averages. Every row has carried the cache counts since they were first parsed, but the summary never summed them, so the only place a hit rate could be read was a `-v` console, one request at a time. The GPT lane's hit rate is visible for the first time, and the Claude pool's without a console.

## [6.0.30] - 2026-09-06

- **A rate-limited seat returns to the pool when its window resets.** A `rejected` account is filtered out of selection, so nothing sent it another request, so its snapshot never refreshed — the rejection outlived the window that caused it, and the only ways back into rotation were the all-exhausted fallback in `select()` or a proxy restart. On a two-seat pool that meant a seat could stay parked long past its own reset for as long as the other one held out. Eligibility now expires the rejection against `anthropic-ratelimit-unified-reset`. `GET /accounts` and `GET /admin/accounts` report such a seat as `unknown` rather than `rejected` — the window rolled over, but nothing has measured it since. A seat whose snapshot states no reset stays parked, and a fresh 429 re-parks it on the new window.

## [6.0.29] - 2026-09-06

- **A body that is not a JSON object is rejected with 400 in the endpoint's own wire shape** (`{error:{message,type:"invalid_request_error"}}` on `/v1/chat/completions`, `{type:"error",error:{…}}` on `/v1/messages`) instead of being forwarded. Every routing step peeks at `.model` and swallows its own parse error, so `{` fell through to the Claude pool and, on a `--no-claude-auth` proxy, came back as the pool's 503 with `error` as a string — the first armed run of `codex-drift-watch.yml` failed its wire-contract check on exactly that. Empty bodies and non-object JSON get the same 400; nothing goes upstream.

## [6.0.28] - 2026-09-06

- **Seat pin + `dario accounts check <alias>`: a read-only, in-place seat probe.** `x-dario-account: <alias>` (with `x-dario-admin-token`, so it needs `DARIO_ADMIN=1` and a distinct `DARIO_ADMIN_TOKEN`) routes one request to that seat with no headroom selection, no sticky rebinding, no 401/429 peer retry and no Codex leg — the upstream status is the seat's own answer. Refused with 403 when the admin API is off or the token is wrong (never served unpinned), 404 for an unknown alias, 409 in upstream API-key mode or when the request routes to another provider (the pool is bypassed in both, so a pin cannot be honoured and is never silently served by the key or the Codex leg). `dario accounts check <alias> [--models=…]` sends one tiny pinned request per model through the running proxy and prints the verdict; nothing is copied and nothing restarts. Until now proving a seat meant copying its tokens into a throwaway dario, which is exactly the kind of credential sprawl a proxy should make unnecessary.

## [6.0.27] - 2026-09-06

- **`dario doctor` no longer claims a seat whose identity differs from `~/.claude.json` will 401.** The Identity row is now `info`, not `warn`: a differing identity is the expected state for any seat added from another machine or headless (a minted identity), and a minted identity served Sonnet 5 / Opus 5 / Haiku with 200 on 2026-09-06 on a plan with Extra Usage disabled. The only 401 ever observed came from an identity that belongs to a *different account* than the seat's bearer (a half-copied transplant), so the row now says exactly that and keeps the remove-then-add re-snapshot as the fix for that symptom. The no-`~/.claude.json` row stops asserting an Extra Usage billing outcome dario cannot observe; pool seats carry their own snapshot identity regardless.

## [6.0.26] - 2026-09-06

- **Refresh-token grant age is now recorded and surfaced.** Anthropic expires the refresh-token family ~28 days after the original OAuth grant regardless of rotation; a seat that refreshed every 8h for four weeks still died with `invalid_grant "Refresh token expired"` 28d 10h after its grant, and every request on it failed over silently. The token is opaque and the token endpoint reports no refresh expiry, so dario now keeps the calendar itself: `grantedAt` is written by every grant path (`dario login`, `dario accounts add`, the admin login flow), preserved across refreshes and the login↔credentials mirror, and aged by `src/refresh-grant.ts`. Surfaces: `dario accounts list` (a grant line under each seat), `dario doctor` (new `Refresh grant` row — warn at 21d, fail at 26d, info when unknown), `GET /accounts` (`grantedAt`, `grantAgeDays`, `grantLevel`, `refreshWallAt`, `daysToWall`), `GET /admin/accounts` (`granted_at`, `grant_age_days`, `grant_level`, `refresh_wall_at`), and `/health` for trusted callers (`refreshGrant: { level, oldestAgeDays, daysToWall, seats }`). The proxy warns on stderr and sends an OS notification when a seat crosses `warn`/`urgent` (once per level, daily while it persists). Seats minted before this field existed report `unknown` until re-granted. Thresholds are env-tunable: `DARIO_REFRESH_GRANT_LIFETIME_DAYS` (28), `_WARN_DAYS` (21), `_URGENT_DAYS` (26).
- **`/health` no longer reports a `--no-claude-auth` proxy with a Codex account as degraded.** With the Claude pool deliberately empty and a Codex account serving, `/health` returned 503 because OAuth state was `none` — the same false alarm API-key mode already avoided. The empty pool is now not-evidence when a Codex account is present (the router's own presence check, so `dario codex add`/`remove` are reflected without a restart), so docker healthchecks and `codex-drift-watch.yml`'s readiness poll (which never passed) see 200. `--no-claude-auth` with no account still reports 503, and a failed serving probe still degrades.

## [6.0.25] - 2026-09-06

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.263` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.263 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.0.24] - 2026-09-06

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.261` → `2.1.263` for CC v2.1.263. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.0.23] - 2026-09-05

- **`tool_choice` is flattened only for the chat/completions forced-tool form (#1215).** The v6.0.22 flatten keyed on the presence of `function.name`, so any object carrying that path — `{type:"allowed_tools", mode:"auto", function:{name}}` included — was rewritten to `{type:"function", name}`, dropping its own type and every sibling field. It now flattens only when `type === "function"`; anything else passes through untouched for the backend to accept or reject, as the code always documented.
- **Codex drift watcher prints the live model list in the job summary (#1214)** and documents the first-run baseline seeding flow in the workflow header, so seeding `test/fixtures/codex-models.snapshot.json` no longer means downloading an artifact.
- **CI now requires a CHANGELOG entry for any PR that changes `src/`.** v6.0.22 shipped six changes and its release notes listed two, because four PRs skipped the convention. `scripts/check-changelog.mjs` runs in the required `validate-package-json` job on pull requests and fails when the diff touches `src/` without touching `CHANGELOG.md`; the `no-changelog` label skips it for pure refactors. Documented in `CLAUDE.md` and the PR template.

## [6.0.22] - 2026-09-05

- **A streamed chat-shape failure is an error, not an empty success (#1205).** On `response.failed` the OpenAI-shape stream used to end with a role frame, `finish_reason: "stop"` and `[DONE]` — to every OpenAI SDK a normal empty completion. It now carries a `data: {"error": …}` frame with the upstream message and no stop frame, which openai-node and openai-python raise on. The non-streaming collapse already returned 502; this closes the streaming half of the same gap.
- **A dead Codex refresh token no longer becomes a silent per-request refresh storm (#1206).** A failed token refresh is remembered per account for 60s instead of being retried on every inbound request, is logged once on failure and once on recovery, and is reported on `GET /codex` as `lastRefreshError`. A request bound for a Codex slug whose credentials are unavailable now gets a Codex-specific 503 in its own wire shape instead of the Claude pool's "No account configured — run dario login". `dario codex add` also verifies the OAuth `state` it generated against the one pasted back.
- **Chat-shape image parts reach the Codex backend; dropped fields are reported (#1207).** `image_url` parts (object or string form, with `detail`) become Responses `input_image` parts alongside the text, so vision works for OpenAI-shape clients as it already did for Anthropic-shape ones. Fields with no Codex mapping — including sampling parameters that are translated and then scrubbed — are logged once per field under `--verbose` and listed in the README as lossy edges.
- **Codex backend drift watcher (#1208).** `codex-drift-watch.yml` runs a strict OpenAI wire-contract check (`test/manual/codex-wire-contract.mjs`) against a live proxy and diffs the backend's model list against a committed snapshot, opening one `codex-drift` issue on drift. Inert until a self-hosted runner env points at a Codex account; publishes the generated model list as an artifact for seeding the baseline.
- **Forced tool calls work again on the Codex backend.** A chat/completions named `tool_choice` — `{"type":"function","function":{"name":"f"}}`, which Cursor, Continue and Aider send whenever they force a tool — reached the Responses backend un-flattened and 400'd with `Missing required parameter: 'tool_choice.name'`. It is now translated to the flat Responses form `{"type":"function","name":"f"}`, matching what the Anthropic path already did. String choices (`auto`/`none`/`required`) and unrecognized objects pass through unchanged.
- **A client that hangs up now stops the Codex backend billing.** `forwardToCodex` registered no close listener, so when a client went away mid-stream dario kept draining the upstream Responses stream and kept writing to a socket nobody was reading — the ChatGPT subscription paid for output that went nowhere. The response's `close` now aborts the upstream fetch and suppresses further writes, and the request is reported as a 499 (client closed request) carrying the tokens already spent. A client-caused abort is no longer mistaken for the subscription being unavailable, so it never triggers a pointless failover to another provider. The Claude path in `src/proxy.ts` has always done this; the Codex path now matches.

## [6.0.21] - 2026-09-04

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.261` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.261 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.0.20] - 2026-09-04

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.260` → `2.1.261` for CC v2.1.261. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.0.19] - 2026-09-04

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.260` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.260 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.0.18] - 2026-09-04

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.259` → `2.1.260` for CC v2.1.260. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.0.17] - 2026-09-02

- **Pool fallback can now mirror the requested model tier.** `DARIO_POOL_FALLBACK=haiku:gpt-5.4-mini,sonnet:gpt-5.6-terra,opus:gpt-5.6-sol` selects the configured rung per request, so inexpensive heartbeat work no longer silently consumes a flagship fallback. Previously one target served every overflowing request regardless of what was asked for: on 2026-09-02 a fleet whose cheapest agents run `claude-haiku-4-5` overflowed to `gpt-5.6-sol` for ~17 hours and spent 79% of a weekly subscription allowance doing it. Unknown models use `default` when provided, otherwise the first configured (documented economical) rung — never the most expensive by accident. Existing bare models and comma-separated fallback chains keep their exact behavior, and `x-dario-pool-fallback` continues to report the model actually dispatched.
- **Provider-prefixed fallback targets survive tier parsing.** A legacy value such as `claude:sonnet` or an `openai:`-prefixed target was being read as a tier label followed by a model, so the prefix was consumed as the tier and the remainder resolved against the wrong catalog. Tier keys are now matched against the known tier set, and anything else is treated as a plain target, so provider-prefixed and effort-suffixed forms keep working unchanged.

## [6.0.16] - 2026-09-02

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.259` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.259 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.0.15] - 2026-09-02

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.258` → `2.1.259` for CC v2.1.259. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.0.14] - 2026-09-02

- **A chain whose every entry is rate-limited now fails fast instead of cycling.** With BOTH providers capped — a spent Claude 5h window beside a 429-ing ChatGPT subscription — one request walked codex -> claude -> codex before dropping, and the next request walked it again: 185 such lines in 38 minutes on 2026-09-02, each doomed request spending quota on BOTH accounts to rediscover a limit the previous one had already found. At the point where quota is the scarce resource the failover was amplifying load rather than relieving it, below `maxExecutionsPerMinute` where operator-side pacing cannot see it, and whatever was cycling at a window rollover consumed the fresh window ahead of queued work. A 429 now cools that provider for a bounded interval (`retry-after` when the upstream sends one, 60s otherwise, capped at 15m), an entry that already declined is never revisited within the same request, and when every entry is cooled the request ends on one `all-providers-rate-limited` verdict — HTTP 429 with `retry-after` and the `x-dario-upstream-rejection` marker, distinct from `pool exhausted` (which implies a peer exists) and from the billing/credential classes — with ONE log line instead of three per attempt. Single-provider failover is untouched: codex down with a healthy Claude pool still fails over, and vice versa; only the all-entries-limited case changes. A 5xx or an unreachable backend is an outage, not quota, and deliberately does NOT cool the provider.

## [6.0.13] - 2026-09-02

- **A seat that cannot serve is no longer reported as healthy.** `dario doctor` printed `OAuth healthy`, `Pool 1/1 healthy` and a routing preference for an account whose every request was being rejected upstream — the structural checks only ever asked whether the refresh token parsed, never whether the account could serve. Proven against a subscription left deliberately unpaid: `doctor --usage` returned two green `[OK]` rows above a single `[WARN] Usage snapshot probe failed: all probe requests failed`. The public `runChecks` boundary now applies the live serving verdict over the structural rows when `--probe` is requested (the no-probe path is unchanged and makes no extra request), so the OAuth/Pool/Routing/Identity rows go non-green when the seat is not serving.
- **Upstream rejections are classified, and the remedy matches the class.** A billing lapse, a rate limit and a dead credential were indistinguishable: all three rendered as `pool exhausted`, quota wording that reads as "wait it out" when nothing recovers until the card is fixed. Billing, rate-limit and credential failures are now separated, carry a machine-readable `x-dario-upstream-rejection` marker, and emit class-specific remediation — a billing verdict says so and states plainly that restarting, re-transplanting, re-logging-in and removing the pool account will not help. Env-gated redacted capture of the raw rejection is available for diagnosis.
- **429 and 529 keep the probe `ok`.** Rate-limited and upstream-overloaded are transient and self-clear; only states that do not (billing, credential, upstream-error) mark the probe failed. Treating an ordinary overage window as a failure would page on every quota bounce and can trigger a watchdog restart against a condition a restart cannot fix.
- **The doctor serving path is covered end to end.** `runDoctorChecks` takes its collector and probe as injectable dependencies, with `runChecks` kept as the production entry point the CLI and MCP callers import unchanged, so the overlay can be exercised against synthetic probe outcomes without a live request.
- **ClusterFuzzLite build lockfile** — `browserslist` 4.28.6 -> 4.28.8, clearing GHSA-73wf-gq98-2v4g and GHSA-c83g-rgw3-j3cx. Build-side only (a transitive dep of `@jazzer.js/core`), not in published dario, so runtime exposure was nil; this clears the Scorecard Vulnerabilities check.

## [6.0.12] - 2026-09-02

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.258` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.258 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.0.11] - 2026-09-01

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.257` → `2.1.258` for CC v2.1.258. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.0.10] - 2026-09-01

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [6.0.9] - 2026-09-01

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.252` → `2.1.257` for CC v2.1.257. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.0.8] - 2026-09-01

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.252` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.252 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [6.0.7] - 2026-08-31

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.251` → `2.1.252` for CC v2.1.252. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [6.0.6] - 2026-08-31

- **README rewritten for v6.** The banner still announced v5.0 and the hero line still said the subscription, singular — accurate through v5, wrong since v6 made either plan serve either wire shape. Also adds the routing-table row v6 is actually built on (Anthropic Messages + a slug your ChatGPT account lists -> Codex backend), which was missing even though the capability shipped in v5.5.87. Docs only, but README.md is in package.json `files`, so it reaches the npm package page only on a release — hence the bump.

## [6.0.5] - 2026-08-30

- **An effort suffix on a failover-chain alias target no longer skips the fallback.** A target such as `--model-alias=backup=claude:opus:high` is valid on the normal request path — the proxy strips the provider prefix, then `parseEffortSuffix` takes `:high` off before resolving `opus`. The failover classifier did the prefix pass but not the effort pass, so it tried to resolve `opus:high` against the catalog, matched nothing, and silently skipped a chain entry the request path would have served. The effort-parsing helpers move to their own `src/effort.ts` so both paths share one implementation instead of the classifier re-deriving a subset of it.

## [6.0.4] - 2026-08-30

- **A `claude:`/`anthropic:` prefix on a failover-chain alias target now resolves correctly.** An operator `--model-alias` whose target carries an explicit provider prefix (`--model-alias=backup=claude:opus`) reached `resolveClaudeServable`'s catalog-base check as the literal string `claude:opus` — which matches no base — so `pickClaudeFallback` returned null and the chain entry silently never failed over, even though the same alias resolves fine on the normal request path. The classifier now strips a recognized Claude prefix before the alias/catalog check, matching what the request path already does, while still refusing a prefix naming a different provider (`openai:claude-opus-5`) or one it doesn't recognize. Also: #1156 merged (204274a) with no version bump and did not release — this entry ships it, along with the fix below.

## [6.0.3] - 2026-08-30

- **Fixed a live production incident: pool-exhaustion failover never fired for non-passthrough requests.** There are two structurally near-identical "upstream returned 429, no peer account left" sites in the request handler. v6.0.0 wired the pool-exhausted fallback into only one of them. The other (reached by every request except a literal Claude Code CLI session, which is to say nearly all real traffic, SDK-engine clients included) kept returning the raw upstream 429 straight to the client. `dario doctor` reported failover armed and healthy throughout, because the gate it checks was never the thing that was broken. Discovered live on 2026-08-30 when a subscription's genuine rate limit took an entire fleet offline with an idle second subscription sitting beside it: the exact scenario this release exists to prevent. Independently rediscovered and fixed at the same site by #1153 (from a different finding, dario#1148) with its own inline copy, which merged first. That copy is collapsed here into the two sites sharing one function, so a third call site cannot reintroduce this by omission the way the first two already did. Two regression tests now cover it (#1153's and this one), both proving it fails on the pre-fix code and passes on the fix, using the production default (`passthrough: false`) that the existing selection-time wiring test (#1150) did not exercise.

## [6.0.2] - 2026-08-30

- **A Codex request that fails by THROWING is reported with the client's own stream flag and model.** v5.5.91 (#1149) put the ChatGPT engine on the admin/analytics surface via an `onDone` outcome hook. On the thrown path — a rejecting fetch, our own abort timeout — the outcome was built from defaults rather than from the request, so the analytics row said "non-streaming, unknown model" for a streaming `gpt-5.6-sol` call that died mid-transport. Raised by the calibration review on #1149; fixed with a direct test of the thrown outcome (stream flag + model) and coverage of the thrown upstream path, not just an HTTP 500.

## [6.0.1] - 2026-08-30

- **The reverse half of failover now tests what a model IS, not what it isn't.** v6.0.0 shipped `pickClaudeFallback` as `/^claude/i` — the right direction (fail closed rather than swap in something the pool will 404 on) and the wrong test. It rejected `anthropic:sonnet`, where the operator has named the provider explicitly, and every catalog shorthand (`opus`, `sonnet1m`), so a perfectly legitimate chain entry would silently never fail over — the same class of quiet wrongness the check existed to prevent. It also did nothing about model discovery degrading: when `getCodexModelSlugs` returns an EMPTY set, selection by elimination calls *every* chain entry Claude-servable. `isClaudeServableModel` replaces it with a positive capability test resolved against the live catalog, so canonical ids, `[1m]` variants, shorthands and explicit `claude:` / `anthropic:` prefixes all qualify and the alias limitation v6.0.0 documented as accepted is gone. Two review findings on the first cut are folded in: a `claude-` prefix alone no longer counts as proof (`claude-sonnet-6` has the prefix and does not exist — the resolved id must be a catalog base), and chain entries resolve through the same alias pipeline as a request model, so pinned aliases (`opus48`) and operator `--model-alias` values work in the chain. The picker returns the resolved canonical id, because the body swap runs after the proxy's own alias pass.

### Added
- `GET /codex` (key-gated, like `/accounts`): the ChatGPT-subscription accounts
  the proxy will serve from — alias, credential expiry, refresh-due, the
  discovered model slugs (cache only) and per-account request counts. Reads
  what is already on disk and in the model cache: no upstream call, no token
  refresh, no token in the answer.

### Fixed
- Codex requests now reach `/analytics` and the request log. Before, a proxy
  serving GPT all day reported none of it: no per-account row, no per-model
  row, nothing in the window — an operator dashboard read "0 requests" off a
  busy proxy. Recorded once per request on every exit that answered the
  client (a failover decline reports nothing; the Claude path records what it
  serves), with the tokens from the terminal Responses event and the claim
  `chatgpt_subscription` so the engine is distinguishable in every breakdown.
  That claim is subscription billing, so the overage guard (#288) leaves it
  alone — a first cut with an unknown claim halted the proxy after one GPT
  request. A stream that failed upstream is counted as the 502 it was.

## [6.0.0] - 2026-08-30

**dario now routes any client shape to any of your subscriptions, and fails over between them.**

Until this release, dario was a Claude proxy that had recently learned to reach a ChatGPT subscription on one path. The 5.5.8x line quietly finished the harder half of that — the Codex backend serves Anthropic-shape requests too — and this release takes the consequences seriously. Two consumer subscriptions, no API keys, either one able to carry the whole deployment. That is a different product than 5.x described, so it gets a major.

Everything here is opt-in, and nothing changes the behaviour of an existing config.

- **Pool-exhaustion failover can now target a subscription, on both wire shapes.** Previously `--pool-fallback` could only re-point a request at an api-key backend, and only on `/v1/chat/completions`. That made it INERT for anyone whose second provider is a ChatGPT plan rather than an API key — which is how the author's own fleet runs, and why it went fully dark on Claude 429s twice on 2026-08-29 with an idle ChatGPT subscription sitting beside it. Failover now picks whichever provider can actually serve the nominated model, prefers the subscription (no per-token cost), and covers Anthropic-shape clients — Claude Code, the Anthropic SDKs, agent runtimes — which previously had nowhere to go and simply failed. The api-key path keeps its OpenAI-only guard: there is still no Messages translation on that route.

- **Failover is symmetric, via failover chains.** `--pool-fallback` accepts a comma-separated chain — `--pool-fallback=gpt-5.6-sol,claude-sonnet-5` — and each provider takes the first entry it can serve. A drained Claude pool goes to the gpt slug; a rate-limited or failing ChatGPT subscription now hands the request back to the Claude pool instead of passing a 429 to the client. Neither subscription hitting its ceiling can take a deployment down on its own. A single-entry chain means exactly what it meant before, so existing configs are untouched. Only a 429 or a 5xx defers: a 400 still surfaces, because a bad request that fails over just reproduces itself on the other provider and buries the real cause.

- **`dario add altman`** — and `dario add amodei`, `dario add chatgpt`, `dario add claude`. The command asked for in dario#1009. Naming whose plan you are attaching is the distinction that matters once a Codex account is a peer of the Claude pool rather than a side door. It dispatches into the existing implementations; `dario codex add` and `dario login` are unchanged and undeprecated.

- **`dario doctor` reports failover readiness.** It distinguishes off, armed-but-INERT, one-way, and symmetric, and names a concrete fix. The inert state is the one that matters: armed, no target, green on every check that existed, and incapable of doing anything. Nothing reported it because nothing asked "armed" and "has somewhere to go" as a single question. The decision is a pure function so all five branches are tested — a live host can only ever exercise the branch matching its own credentials, which is precisely how this went unnoticed.

- **Shadow compare: `x-dario-compare: <model>`.** Sends the same prompt past a second model family beside the real answer and writes both to `~/.dario/compare/`, in the client's own wire shape. Once either subscription can serve either shape, the useful question stops being "can I reach GPT" and becomes "which of these is better at my work" — which your own traffic answers far better than a benchmark. The client is never affected: the tee only observes bytes already on their way out, the request is never held open for the comparison, and every failure path drops the comparison and keeps the record. Both sides are stored as raw payloads rather than extracted text, because extraction is exactly where a bug would quietly make two answers look more alike than they are.

Reviewed pre-merge by the cross-family calibration reviewer, which also caught the one that mattered most: the failover DISPATCHER was correct but the gate in front of it was not. `selectPoolAccount()` still required an api-key backend and the OpenAI path before it would defer, so a deployment with a Codex account and no api-key backend — the deployment this release exists for — got a 503 before the dispatcher ran, and Anthropic-shape requests never reached it at all. The headline feature did not work in the configuration it was written for, and every routing test passed regardless, because not one of them went through that selector. Fixed here, along with a shape guard that had to move down with it: the selector's `isOpenAI` check was the only thing keeping Messages requests out of the api-key branch, which has no reverse translation.

It also caught four further issues the same-family review, CI, and 203 unit tests all missed — a transport failure that never reached the failover branch, a same-millisecond compare-record collision, an unknown model assumed Claude-servable, and a response header that claimed a comparison before knowing it would run. All four are fixed here.

Internals: `forwardToCodex` returns whether it answered and can decline without writing; `pickCodexFallback`/`pickClaudeFallback` are the whole chain-selection rule, pure and tested; `failoverReadiness` likewise. 72 new assertions.

## [5.5.90] - 2026-08-30

- **Requests carrying a `temperature` (or any other sampling parameter) no longer 400 against a ChatGPT subscription (dario#1144).** The Codex backend is not the public Responses API: it rejects a whole class of parameters by name, one `400 {"detail":"Unsupported parameter: …"}` at a time. Probed directly against a live subscription: `temperature`, `top_p`, `max_output_tokens`, `presence_penalty`, `frequency_penalty`, `seed`, `metadata`, `top_logprobs`, `truncation` and `service_tier` are all refused, while `tools`, `tool_choice`, `parallel_tool_calls`, `reasoning` and `instructions` are fine. `temperature` is the one that bit: an agent runtime sets it from an agent's `provider_config`, so a GPT code reviewer behind dario 400'd on every single dispatch, and `chatCompletionsToResponses` passes it straight through, so the OpenAI path was equally broken for any client that sends one, which most do. v5.5.88 dropped `max_output_tokens` specifically; that treated the symptom. The transport now scrubs the body against an ALLOWLIST of the fields this backend accepts. An allowlist and not a list of the ten known-bad names, deliberately: the backend is undocumented and restrictive, so dropping an unknown field costs one degraded request while sending one breaks every request. Both request builders stay correct against an API-key Responses endpoint, because the scrub happens at the transport that knows which backend it is talking to.

## [5.5.89] - 2026-08-30

- **A non-streaming Anthropic reply from a ChatGPT subscription is no longer empty (dario#1143).** The collapse read its content off the terminal `response.completed` event, which is correct against the standard Responses API and wrong against this backend: the ChatGPT Codex backend sends `response.completed` with `output: []`, so the content — which only ever exists in the delta events — was dropped and the client received a perfectly well-formed message with `content: []`. A silent empty answer, indistinguishable from a model that chose to say nothing. Found by running the first live end-to-end test of the path against a real subscription: streaming returned the text, non-streaming returned nothing. The body is now FOLDED FROM THE STREAM by `createAnthropicMessageAssembler`, which is the discipline the chat path always had (`createResponsesTranslator.complete()` accumulates from deltas for exactly this reason) — so both the streamed and collapsed bodies now come from ONE translation instead of two that can disagree. The regression test pins the real shape: a terminal event carrying `output: []` must still yield the delta text.

## [5.5.88] - 2026-08-30

- **A request that asks for an output cap no longer 400s against a ChatGPT subscription (dario#1142).** The Codex backend rejects the parameter outright — `400 {"detail":"Unsupported parameter: max_output_tokens"}` — and both request builders set it from the client's `max_tokens` / `max_completion_tokens`, so both wire shapes failed whenever a client asked for one. It hid for as long as it did because every smoke test happened to omit `max_tokens`; it then surfaced as a 100% failure the moment the Anthropic path went live, because the Messages API *requires* `max_tokens` and so always produced it. Verified against the live backend: the identical body 400s with the field and streams a normal reply without it. The strip lives in `forwardToCodex`, not in either translator, because it is a property of this backend rather than of either wire format — the same builders remain correct against an API-key Responses endpoint, which does support the parameter.

## [5.5.87] - 2026-08-29

- **A ChatGPT subscription now serves Anthropic-shape `/v1/messages` too, so a Claude-shaped harness can run on a ChatGPT plan (dario#1141).** The codex engine was OpenAI-path only: `codexAdapter` refused anything that wasn't `/v1/chat/completions`, because the Messages/Responses translation did not exist in the tree. Any Anthropic-SDK client naming a subscription slug therefore fell through to Claude and came back `404 not_found_error: model: gpt-5.6-sol` — which is exactly how askalf's own fleet found it: an agent configured on `gpt-5.6-sol` was dispatched for the first time and its Anthropic-SDK call 404'd. `src/anthropic-responses-translate.ts` supplies the missing half (Messages → Responses requests, Responses → Messages responses, and the Responses event stream → Anthropic SSE), and `forwardToCodex` takes a `shape` so both client wire formats share one transport: same headers, timeout, upstream POST, read loop and error paths, with only the two translation ends swapped. `stream: true` is forced upstream for both shapes — the backend is always streamed and collapsed here — and an Anthropic-shape client gets Anthropic-shape errors (`{type:'error',error:{type,message}}`), because an SDK reads its own error shape.

- **The claim is model-driven, so Claude traffic is untouched on either path.** Dropping the path guard means `codexAdapter` now decides purely on the model: a `codex:`/`chatgpt:` prefix, or a slug the backend itself listed for the stored account. A Claude model is never in that set, so `/v1/messages` with `claude-opus-4-8` routes exactly where it did before, with or without a codex account configured. The `openai` (API-key backend) adapter keeps its OpenAI-path guard — it has no Messages translation. The routing truth table in `test/codex-backend.mjs` pins all of it, including the no-regression cases; `forwardToCodex` itself is now driven end to end in both shapes against an injected upstream, which is the only way a mistranslation shows up before a real client sees it.

## [5.5.86] - 2026-08-29

- **A streamed codex reply now opens with the assistant role, so SDK-based harnesses can assemble it (dario#1140).** `createResponsesTranslator` forwarded the first text delta as the first `chat.completion.chunk` a client ever saw. The reference OpenAI stream does not: it opens with a role-only frame, `delta: {"role":"assistant","content":""}`, and every accumulator built on that contract — openai-node's `ChatCompletionStream`, and the harnesses layered on it — uses that frame to OPEN the assistant message. Without it the assembled message carries no role, which looks correct in a terminal and then fails the moment the harness sends that turn back as history. curl never noticed; a typed client would have. The opener is emitted at `response.created`, which is exactly the "a message is starting" signal, and a `roleSent` latch makes every other branch safe too — a stream that somehow begins with a text delta, a tool call, or an empty completion still cannot put anything on the wire ahead of the role, and the role is never announced twice. Found by a strict wire-contract check of the live route (42 of 43 assertions passed; this was the one), not by a unit test, which is why the test file now carries the contract explicitly.

## [5.5.85] - 2026-08-29

- **A Codex account added while the proxy is running is picked up without a restart (dario#1138).** The proxy resolved "is the codex route available at all" once at startup, so an account stored by `dario codex add` against an already-running proxy stayed invisible: `/v1/models` advertised no gpt slugs and a listed slug fell through to the Claude path as an unknown model. `dario login` restarts the proxy by convention; `dario codex add` does not. Routing and `/v1/models` now re-ask `hasAnyCodexAccount()` per request. It is a readdir of a directory holding a handful of files, and only the NEGATIVE answer is cached (~30s) so an idle proxy with no codex account isn't stat-ing the filesystem per request — the positive answer isn't cached, because the caller reads the credentials anyway and a `codex remove` has to take effect immediately. `saveCodexAccount` clears the negative cache so an account stored in-process is never hidden by an entry taken moments earlier. The startup probe remains, now only deciding what to print and whether a Claude login is required to boot. Covered by `test/codex-runtime-account-detect.mjs`.

## [5.5.84] - 2026-08-29

- **ChatGPT subscription accounts are served on `/v1/chat/completions` — the "altman" engine, wired (dario#1010).** A ChatGPT Plus/Pro account added with `dario codex add` now answers OpenAI-shape requests, so any client or harness that speaks chat/completions can use it. `src/codex-backend.ts` owns the translation in both directions: chat/completions → Responses (system messages collapse into `instructions`, `tools` lose the `function{}` nesting, assistant `tool_calls` become `function_call` items, `role: "tool"` replies become `function_call_output`) and the Responses SSE stream back to `chat.completion.chunk` — including tool-call argument deltas, `finish_reason`, and `usage` — collapsing to a single `chat.completion` body when the client didn't ask for a stream. Auth mirrors the `openai/codex` CLI: the OAuth access_token as a bearer to the ChatGPT Codex backend's `/responses` endpoint, with the account id read from the `id_token`'s `https://api.openai.com/auth` claim. Routing joins the existing seam as a third `ProviderId` in `provider-adapter.ts` rather than a new decision point, ranked above the openai-compat adapter so a subscription model reaches the subscription even when an API-key backend is configured. Claude routing and `/v1/messages` are untouched: the Codex backend speaks Responses and the translation here is written against the OpenAI request shape, so an Anthropic-shape request never routes there.

- **Model names are discovered from the backend, never hardcoded.** The set of models a ChatGPT subscription may use is per-account and moves — every plausible hardcoded name (`gpt-5-codex`, `codex-*`, `gpt-5`, `o3`, `gpt-4.1`) is rejected with `The '<model>' model is not supported when using Codex with a <subscription> account`. dario now asks: `GET <codex backend>/models?client_version=<v>` with the account's own headers, keeps the `visibility=list` slugs, and caches them per account (10 min; 1 min after a failure, serving the last known set meanwhile). Those slugs are appended to `GET /v1/models` so a client's model picker discovers them. A model dario didn't see listed is untouched and still routes to a configured OpenAI-compat backend, so adding a codex account never changes where `gpt-4o` goes. `codex:` / `chatgpt:` model prefixes force the route explicitly and work even when discovery is down. `client_version` is a required backend parameter — the call is rejected without it — and is a bump-able constant (`DARIO_CODEX_CLIENT_VERSION`).

- **Refresh stays simple, because the race question came back TOLERANT.** `test/manual/codex-refresh-race.mjs` (added as scaffolding in the previous entry, gating this work) was run twice against a live ChatGPT Plus account: two concurrent refreshes of the same `refresh_token` both succeed and each returns a *different* new one. OpenAI does not invalidate the previous refresh_token the way Anthropic does — so none of dario#993's pool/lock/lease architecture is needed here. The codex engine refreshes when `expiresAt` is inside the buffer, persists whatever comes back, and collapses concurrent refreshes within one process with an in-memory promise per alias. Nothing cross-process.

- **`dario codex add` accepts the redirect URL pasted from the address bar.** The manual-paste flow has nothing listening on the localhost callback port, so the browser lands on a page that never loads and the address bar is the only place the code exists — the first live login failed exactly there, hunting for a "code" that was only ever a query parameter. `parseCodexManualPaste` now takes the full `http://localhost:.../auth/callback?code=…&state=…` URL as well as a bare code or `code#state`; the prompt and `dario help` say so. Same parse applied in `test/manual/codex-refresh-race.mjs`.

- **`test/codex-backend.mjs`** — unit coverage with an injected `fetch` (no network): request translation incl. the tool-call round trip, the SSE→chunk translator for text and tool-call streams, junk/unknown-event handling, per-request translator isolation, header + account-id construction, discovery request shape and `visibility` filtering, cache hit/miss/per-alias/stale-on-failure, and the full routing truth table.

- **Codex/ChatGPT-subscription account scaffolding — the "altman" engine (dario#1009).** `src/codex-oauth.ts` + `src/codex-accounts.ts` add a fully separate, isolated OAuth account pool for Codex CLI's ChatGPT Plus/Pro subscription flow, alongside `dario codex add/list/remove`. Deliberately NOT a generalization of the Claude engine (two providers isn't enough to know what a good shared abstraction looks like) and, when it landed, not yet wired into request routing — scaffolding gated on one open question: does OpenAI invalidate the previous refresh_token on every refresh the way Anthropic does, which is what actually drove all of dario#993's pool/lock complexity for Claude. No public source documents this behavior for Codex. `test/manual/codex-refresh-race.mjs` is a ready-to-run live test (not part of `npm test` — needs a real ChatGPT Plus/Pro login) that answers it directly: fires two concurrent refreshes against the same token and reports whether one fails (rotating, same architecture Claude needs) or both succeed (tolerant, may need much less).

## [5.5.83] - 2026-08-29

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.251` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.251 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.5.82] - 2026-08-28

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.250` → `2.1.251` for CC v2.1.251. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.81] - 2026-08-28

### Fixed

- **An empty final user turn now reaches the #1092 rewind instead of becoming
  a prefill 400** (#1117, second report). CC's stream-interruption retry
  appends a user turn with `content: []` as the final message — seen live
  after a `Monitor` wait ended with "stream ended". `sanitizeMessages` runs
  before the template build, and its message-level drop removed that turn
  while the #1033 tail-restore skipped it ("only restore a tail that had
  content"), so `buildCCRequest` saw a request already ending on the
  assistant's real reply and upstream answered "This model does not support
  assistant message prefill". The #1092 tests called `buildCCRequest`
  directly and could not see the order. The restore now keeps an empty
  trailing user turn in place: the genuine-CC path rewinds the pair as
  designed, and the general path lets upstream name the malformed turn
  honestly — the #1033 decision, unchanged. Pinned by a chained
  `sanitizeMessages` → `buildCCRequest` test that fails 3/5 on the previous
  build.

## [5.5.80] - 2026-08-28

### Changed

- **A genuine Claude Code client's conversation is forwarded untouched.**
  `sanitizeMessages` — the orchestration-tag scrub that makes other harnesses
  (Aider, Cursor, OpenClaw, ...) look like CC — no longer runs on requests
  from Claude Code itself. CC's own `<system-reminder>`, `<task-notification>`
  and `<env>` blocks are the CC wire shape; stripping them made every request
  through dario less faithful than the same request sent direct, and the empty
  blocks and emptied turns the scrub left behind were the origin of #54, #744,
  #1033, #1092 and #1117, each needing its own guard. Detection is the check
  `buildCCRequest` already uses for its byte-faithful branch (billing header
  in `system[0]`, CC opener in `system[1]`); the empty-content filters that
  genuine CC still needs (#1092's retry artifact) live there and keep running.
  Non-CC clients and `--preserve-orchestration-tags` are unchanged.

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.250` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.250 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.

## [5.5.79] - 2026-08-28

- **CI — pace the self-hosted compat suite** — `compat-test-self-hosted.yml` now sets `DARIO_COMPAT_PACE_MS: '5000'`. `test/compat.mjs` defaults to a 20s inter-call sleep to keep a subscription-backed passthrough inside the 5h rate window; this job runs the proxy against an API-key upstream, which has no such window. Run 33132511802 spent 215s in "Run compat tests", ~200s of it asleep, holding the only `dario-drift` runner. Cuts the hold to roughly a minute.

## [5.5.78] - 2026-08-28

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.250` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.250 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.5.77] - 2026-08-28

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.247` → `2.1.250` for CC v2.1.250. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.76] - 2026-08-27

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.247` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.247 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.

## [5.5.75] - 2026-08-27

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.246` → `2.1.247` for CC v2.1.247. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.

## [5.5.73] - 2026-08-26

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.246` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.246 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.5.72] - 2026-08-26

### Fixed

- compat now brings the runner up to the version a PR claims, instead of
  only reporting the gap. cc-drift-watch drafts a maxTested bump from the npm
  registry, but the runner moves to @latest once a day (a host timer,
  ~04:58Z), so any drift PR drafted before that tick claimed a CC the runner
  could not load and sat red until someone upgraded the box by hand. That cost
  two operator approvals and dario#1113 in one day, and every resolution was
  the same npm command this step now runs.

  Upgrade-only: a PR lowering maxTested will never drag the shared runner
  backwards, since the template watch and billing canary capture from the same
  binary. The version is validated as a bare X.Y.Z before reaching npm. The
  step is non-fatal by design -- the existing maxTested gate stays the
  authority and still fails closed, so this can only remove a reason to fail,
  never invent one.

## [5.5.71] - 2026-08-25

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.245` → `2.1.246` for CC v2.1.246. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.70] - 2026-08-25

### Fixed

- `wire-drift-self-hosted.yml` now pins the runner OAuth credential to the
  container canonical before spawning `claude`, matching every other
  self-hosted CC workflow. It was the one that did not, and a split credential
  family is the 2026-06-23 fleet-outage root cause: two files carrying one
  refresh-token family rotate each other to death via Anthropic's reuse
  detection.

  Found split again on 2026-08-25 — a regular file at inode 290627 beside
  canonical 290583 — alongside saved stubs from 07-17, 07-18 and 08-02, so it
  recurs. Notably the clobbering file is an EMPTIED credential (accessToken
  `""`, refreshToken `""`, expiresAt `0`, scopes intact), which means the
  writer blanks it on auth failure rather than CC refreshing over the symlink
  as the runbook assumed. The writer is still unidentified; re-pinning before
  use is the cheap guard regardless, and is what the canary and template-watch
  already do.

## [5.5.69] - 2026-08-25

### Added

- `deployed-version-watch.yml` — alerts when the box is not running what was
  released. The release pipeline already proves the tag, the npm version and
  the ghcr image exist; nothing proved the box pulled them. `cc-oauth-health`
  cannot cover it either — a container on a stale version still answers
  "serving", truthfully. Healthy and current are different questions.
  A 90-minute grace window keeps it a deploy-STUCK detector rather than a
  deploy-in-progress one, and it stays silent when the container is
  unreadable so it never double-files against the health watcher.

## [5.5.68] - 2026-08-25

### Added

- `DARIO_NO_TOKEN_REFRESH=1` — borrow a shared credential read-only. Anthropic
  invalidates the previous refresh_token on every refresh, so any process that
  refreshes a shared store logs out every other holder of it. Set this and both
  refresh paths (legacy `credentials.json` and the account pool) refuse with an
  explanatory error instead of rotating. Default behaviour is unchanged.

### Fixed

- The billing-classifier canary no longer risks the fleet. It runs on the
  self-hosted runner against the shared subscription credential — it cannot use
  an API key, because an API key IS the other billing bucket — and on
  2026-08-25 a job of exactly this shape refreshed that credential and took
  production down for ~3h with `invalid_grant`. It now borrows read-only, and
  an expired token fails as an infrastructure error rather than falling through
  to `bucket=unknown` and raising a billing alert that would be false.

## [5.5.67] - 2026-08-25

### Fixed

- Release-conflict resolver now handles `package-lock.json`. It carries the
  same version twice (root `.version` and `.packages[""].version`), so a
  release collision conflicts it exactly like `package.json` — but the
  resolver had no handler for it and `drift-pr-heal` did not even `git add`
  it. A healed PR could therefore carry a lockfile with live `<<<<<<<`
  markers, i.e. invalid JSON. `npm test` passes anyway (a warm
  `node_modules` means nothing parses the lockfile); `npm ci` is where it
  dies, which is CI and deploy. A dependency-graph conflict still throws
  rather than guessing — regenerating a lockfile is `npm install`'s job.

### Added

- `npm run preflight` (and a CI step) for artifact-level defects no unit test
  can catch: conflict markers in tracked files, unparseable JSON, version
  drift across `package.json` / both lockfile slots / the CHANGELOG heading,
  and a release entry buried inside the CHANGELOG header comment. All four
  shipped for real during the 2026-08-25 four-PR release collision.

## [5.5.66] - 2026-08-25

- **Fixed: `dario doctor` reported `OAuth expired` while the proxy was serving** (#1105). dario#805 deliberately keeps a newer POOL token and refuses to overwrite the legacy `credentials.json`, so a stale legacy file is an expected steady state — every recovery that restores a pool account leaves one behind. The doctor row read only that legacy file, so it printed `OAuth expired` while live probes returned 200 on both Haiku and Sonnet, and `dario-doctor-watch` filed an issue for it on every run. The row now consults the account pool first: a live pool reports `ok` (while still naming the stale legacy file and citing #805, rather than hiding it), and only "nothing can serve" is reported as warn/fail. Extracted as the pure `oauthCheckRow()` alongside `checkIdentityDrift()`, with unit tests for every branch.
## [5.5.65] - 2026-08-25

- **Fixed: `/health` reported 503 in API-key mode while serving normally**, and the compat job no longer rotates the shared Claude credential (#1103). Re-running compat took the fleet's LLM down for ~3h: the job forwards upstream with `ANTHROPIC_UPSTREAM_API_KEY` and never needs the OAuth pool, but dario loads that pool and arms its background refresh timer regardless of routing target — and the credential is deliberately shared with the platform container, so the refresh rotated the token out from under it (`invalid_grant`). The proxy now runs under an isolated `HOME`, so it materializes an empty pool (supported whenever an upstream API key is set) and never touches that file. Isolating it exposed a second bug: with OAuth absent, `buildHealthResponse` called the proxy structurally dead and returned 503 even though every request was being served by the API key — telling an uptime monitor the proxy is down while it answers normally. OAuth state is now only evidence about serving when OAuth is what serves; the serving probe stays authoritative in both modes, so a real failed round-trip still degrades (dario#905). Note `--no-claude-auth` is *not* the fix here despite its name — it makes Claude-bound requests fail, which would break the suite's own traffic.
## [5.5.63] - 2026-08-25

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.241` → `2.1.245` for CC v2.1.245. Auto-drafted by `cc-drift-watch.yml`; compat validated on the runner after its CC was upgraded to 2.1.245. (Re-bumped from 5.5.62, which the label refresh took first.)

## [5.5.62] - 2026-08-25

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.245` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.245 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.

## [5.5.61] - 2026-08-25

- **Fixed: the template-drift ping-pong** (#1095). Anthropic A/B-serves alternative per-model system-prompt arms at the same CC version — measured: the `fable` variant flip-flopped between the SAME two byte-stable shapes (9072/9220 chars) through four auto-rebakes in ~25h, because the drift check compared each capture strictly (`!==`) against the single baked arm, so whichever arm the per-request dice rolled read as drift, rebaked, and armed the next flip. The bundle now carries `_variantShapeHashes` — every distinct shape ever observed per family, seeded with the arms measured across the 08-19→08-24 bakes — and `classifyVariantShape()` makes the call: a re-served known arm is **not drift** (the bake keeps its canonical, sticky), and only a never-seen shape triggers a rebake, which then grows the memory. Retiring an arm is a deliberate manual edit, same contract as `CONFIG_SCOPED_TOOLS`.

## [5.5.60] - 2026-08-24

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected drift against a live CC capture. The `opus-5` system-prompt variant gained an 836-char efficiency tail ("Each API request re-sends the whole conversation … finish with a brief summary … don't add docs/changelogs/coverage passes the task did not ask for"); the `fable` and `sonnet-5` variants and all 34 tools are byte-identical, so the bundled fallback now matches the current opus-5 wire shape. (Rebased over #1092: the stale 5.5.59 the bot minted collided with the empty-final-turn fix.)

## [5.5.59] - 2026-08-24

- **Fixed: an empty final user turn no longer session-kills a genuine CC client** (#1092). CC's stream-interruption retry can append a `content: []` user turn as the final message; the three earlier empty-turn drops (#1077/#1078/#1079) all skip the final turn, so it reached the wire and 400'd (`messages.N: user messages must have non-empty content`), then stuck in history and killed every later request. On the genuine-CC path this is CC's own retry artifact, so the request is rewound to the interrupted response - the empty user turn and the assistant turn behind it are dropped, landing back on the last real user turn for a clean regeneration. The general path is unchanged: a third-party client's empty final user turn is still forwarded so upstream names it honestly (#1033). The rewind is bounded and distinct from the #37 runaway loop (fires only on a trailing empty user turn, pops at most one pair). The mid-conversation empty-turn drop now also covers assistant turns emptied by a null/non-string text block (the flavor the proxy-level string scrub leaves behind).

## [5.5.58] - 2026-08-24

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [5.5.57] - 2026-08-24

- **Test: FABLE_MARKER is now derived structurally, not pinned** (#1087). The literal prose pin rotted twice in two days as Anthropic A/B-served two Fable shapes at the same CC version. `per-model-system-prompt.mjs` now asserts the real invariant - the Fable variant carries at least one top-level `# ` heading absent from base/opus-5/sonnet-5 - and derives its marker from that set, so the suite survives editorial flip-flops and fails only if Fable genuinely stops being distinct. `FABLE_IDENTITY` stays literal.

## [5.5.56] - 2026-08-24

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [5.5.55] - 2026-08-23

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [5.5.54] - 2026-08-23

- **Guard: a capture that drops unclassified tools can no longer bake or load silently** (#1062). The report's numbers did not reproduce — four real headless captures (win32 + linux, CC 2.1.236 and 2.1.241) each carried every tool the issue names, with `preservedToolReason` classifying 100% of the genuine absences — but the roster is provably remote-config-shaped (`WaitForMcpServers` appeared in one capture and vanished in the next, minutes apart), so the failure mode deserves a tripwire instead of a rewrite. New `unclassifiedToolDrops()` names any bundle tool a capture omits that no preservation set classifies; `capture-and-bake` now refuses to bake through one (exit 4, `--allow-tool-drops` + evidence to deliberately retire), `--check` mode warns, and `loadTemplate`'s live path logs it with a pointer to #1062 — turning every dario install with CC present into a rot detector for the day the roster shifts.

## [5.5.53] - 2026-08-23

- **Fixed: genuine-CC path also inherits the trailing-empty-turn drop** (#1077 follow-up, stage 3 of 3). v5.5.52 hoisted the empty-block filter and the mid-conversation empty-user-turn drop above the `isGenuineCCClient` early return, but a trailing assistant turn the filter emptied (e.g. a lone `text: null` block) still left `content: []` at the end — which upstream reads as a prefill and refuses. A copy of the trailing drop (assistant turns only, per dario#1033/#37) now runs above the branch; the general-path original stays where it is, after the thinking strip it was written for. Predicted empirically by @LiveNathan ("the failure moves rather than disappears") before v5.5.52 shipped; their three-stage repro is now a verbatim regression test.

## [5.5.52] - 2026-08-23

- **Fixed: empty-text-block filter now reaches genuine Claude Code clients** (#1077). #1067's filter sat below the `isGenuineCCClient` early return, so real CC sessions — the one path forwarding messages verbatim — still died with `messages: text content blocks must be non-empty` on every request once an empty block entered the transcript (the #1066 session-killer; presented as "sub-agents hang and never report"). The filter and the mid-conversation empty-turn drop are hoisted above the branch so every path, present and future, shares one implementation; the thinking strip stays path-local (genuine CC forwards signed thinking verbatim). Regression-tested with a genuine-CC body. Reported with a full root-cause analysis by @LiveNathan.

## [5.5.51] - 2026-08-23

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.240` → `2.1.241` for CC v2.1.241. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.

## [5.5.50] - 2026-08-23

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.241` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.241 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.5.49] - 2026-08-22

- **Empty text blocks no longer kill sessions — filtered from the rebuilt request, and never stamped** (#1066, #1067; reported and first-half-fixed by @LiveNathan). Upstream rejects an empty text block in the final user turn outright — with a breakpoint on it, `cache_control cannot be set for empty text blocks`; without, `text content blocks must be non-empty` — and treats whitespace-only text the same way, so the breakpoint walk-back alone changed the error message rather than the outcome. The rebuild now strips empty/whitespace-only text blocks from message content and drops a user turn left with no blocks when it sits MID-conversation (the API combines the now-adjacent same-role turns; this is the shape that rode along in history). A FINAL turn emptied this way is deliberately kept, per the #1033 decision: the request then fails with upstream's accurately-named `user messages must have non-empty content` instead of a misleading prefill rejection. The walk-back guard from #1067 stays as defense-in-depth. Live-verified against upstream across six shapes (trailing-empty, tool_result+empty, lone-empty and whitespace-only in both mid and final position).

## [5.5.48] - 2026-08-22

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.240` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.240 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.5.47] - 2026-08-22

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.239` → `2.1.240` for CC v2.1.240. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.46] - 2026-08-22

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.238` → `2.1.239` for CC v2.1.239. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.

## [5.5.45] - 2026-08-22

- **Refresh-lock ownership no longer rests on the guessable `holder` string — on either backend** (#1059, reported by OrbisAI Security). Every dario instance authenticates to the refresh lock with the same shared `LOCK_TOKEN`, so `holder` (typically a hostname/pid) was an assertion, not proof: anyone inside the trust boundary could release another instance's lock — or worse, poison the credential-handoff cache — by echoing a predictable holder. Both bundled backends now mint a `randomUUID()` `lockId` on acquire and require it on release: `redis-lock/server.mjs` (the reported one) and `cloudflare/refresh-lock/worker.mjs`, which had the same flaw — its Durable Object compared the caller's `holder` against a stored value that was itself caller-supplied, and its same-holder "idempotent re-acquire" path let a holder-guesser overwrite a *live* lock, so that path is gone too. dario's client echoes `lockId` when the backend issues one and omits the key entirely otherwise, so a third-party or un-upgraded lock server sees a byte-identical release body. Upgrading either backend ahead of the dario instances degrades gracefully: releases 400 and locks clear on their own TTL (20s default) until the instances catch up — slower serialization during the window, nothing deadlocks.
## [5.5.44] - 2026-08-22

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.239` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.239 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
- **Billing-classifier canary: probe Opus 5, and stop an unreadable model field holding the alert open.** The daily canary asks for the flagship model to catch a silent server-side downgrade; it was pinned to `claude-opus-4-8` while `claude-opus-5` is now the flagship and the model the fleet actually runs, so the probe target is now `PROBE_MODEL` (one top-level env var, defaulting to `claude-opus-5`). Separately, when the probe cannot read the served `model` back from the response body but billing itself classifies as a subscription bucket, that is now a run-log note rather than a `warn` that opens/holds a `cc-billing-canary` issue. A *confirmed* downgrade (a real but cheaper model served) still fails loudly. This is what kept #1003 open for days while dario billed correctly the whole time.

## [5.5.43] - 2026-08-21

- **Pinned `redis-lock/Dockerfile`'s base image, and put Dependabot on every Dockerfile.** Scorecard flagged `FROM node:20-alpine` as unpinned (`PinnedDependenciesID`, medium) — the one Dockerfile in the repo not pinned by digest, and on a file users copy into their own infrastructure. Now pinned to the same `node:22-alpine` digest the root `Dockerfile` already uses, which also drops an inconsistent Node major. Pinning alone would have been half a fix: a frozen digest stops receiving base-image security patches, so `.github/dependabot.yml` gains `package-ecosystem: docker` for all three Dockerfile directories (`/`, `/redis-lock`, `/.clusterfuzzlite`). The root image was pinned-but-unwatched before this too.

## [5.5.42] - 2026-08-20

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.238` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.238 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.5.41] - 2026-08-20

- **Documented running more than one dario against the same accounts** (#993) — `docs/multi-instance.md`. The refresh lock shipped in #1000/#1006/#1008 with two backends and a real dual-process race test, but nothing in `docs/` or the README mentioned `DARIO_REFRESH_LOCK_URL`, so a user could not discover it existed. The page is explicit that this is **safe credential sharing, not HA**: it fixes the single-use-refresh-token race, while rate-limit accounting and sticky routing remain per-instance, so scaling to 2 replicas still overshoots the 5h/7d windows. Includes setup for both backends, the fail-open behaviour, and how to reproduce the failure with `--no-lock` before seeing it prevented.

## [5.5.40] - 2026-08-20

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.237` → `2.1.238` for CC v2.1.238. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.

## [5.5.39] - 2026-08-20

- **Fixed: the compat job reported a shell error instead of its verdict.** `exit "$COMPAT_EXIT_CODE"` is empty whenever the compat step never ran — which is the case when an earlier step fails, including the `maxTested` gate refusing a claim the runner cannot back. The run then died with `exit: : numeric argument required` and surfaced that instead of "compat cannot validate maxTested=…". Visible on #1046. Defaults to 1 now: reaching that step with no recorded exit code means something upstream already failed, and the only wrong answer is a green run.
- **The pricing watcher now covers promotional windows** (#1048 follow-up). It checks an `intro` block's `until` DATE rather than comparing its rate to the published standard — a promotional price differs from the standard by definition, so a rate comparison would report drift forever and the issue would be learned-ignored. A lapsed or unparseable `until` is reported instead, which is exactly the Sonnet 5 shape (#1047): the bug was never in the standard rate, it was a dated block that outlived its promotion. `MIN_PLAUSIBLE_ROWS` renamed `MIN_PUBLISHED_ROWS` — it is a sanity floor on the published table, deliberately not tied to how many models dario prices.

## [5.5.38] - 2026-08-20

- **Fixed: Haiku 4.5 was priced at Haiku 3.5's rates** — `$0.80/$4` with cache `0.08/1` instead of `$1/$5` with cache `0.1/1.25`, so every Haiku 4.5 cost in `/analytics`, the TUI and `dario doctor` read about 20% low. The whole row had been copied from the wrong model.
- **Added a pricing drift watcher** (#1048). `scripts/check-pricing-drift.mjs` diffs dario's `PRICING` against Anthropic's published table daily and files an issue on any divergence; `PRICING` is now exported so it can. Pricing entries are external facts with no natural expiry — correct when written, silently wrong once Anthropic changes them, and nothing in the repo could notice. That had already happened twice: Sonnet 5's cancelled cutover (#1047) and the Haiku 4.5 row above, which this watcher found on its first run. Every way of *not knowing* — network failure, a moved page, a renamed column, an implausibly thin parse — exits 2 and is treated as a skipped run, never as "aligned".

## [5.5.37] - 2026-08-20

- **Fixed: `/analytics` would have over-stated every Sonnet 5 cost by 50% from 2026-09-01.** Sonnet 5 shipped at $2/$10 described as introductory "through 2026-08-31, then $3/$15", and `analytics.ts` modeled that as a dated cutover (`intro: { …, until: '2026-08-31' }`). Anthropic has since cancelled the increase and made $2/$10 the standard price. Left alone, `pricingRateFor` would have flipped to $3/$15 on 2026-09-01 — silently, with nothing in the output to indicate the number had moved. Sonnet 5 is now a flat rate. The dated-`intro` mechanism is retained for a model that genuinely has one; no entry uses it today.
## [5.5.36] - 2026-08-20

- **The OAuth watcher no longer pages for a spent usage window, and no longer calls a live container dead** (#1041) — two faults, both surfaced by 5.5.30. (1) `derivePoolStatus` began answering the router's question, so a pool whose accounts are all rate-limited now reports `oauth: broken`; the watcher paged on it, contradicting the rule it already follows for a throttled probe (dario reports those as `ok:true` "so a watchdog does not restart on a throttle"). `health-verdict.sh` now reads dario's `expiresIn` reason and suppresses the alert for a rate-limited pool only — expired tokens, auth-cooldown, and an unreachable container all still page. (2) The body was fetched with BusyBox `wget -qO-`, which discards the body on a non-2xx, with a `curl` fallback that does not exist in the container — so every legitimate 503 produced an empty body, `oauth` defaulted to `unreachable`, and the alert reported "container down or not answering" about a container that was up and answering truthfully. Fetched via node now, and the alert carries the reason so a reader can tell "run `dario login`" from "wait for the window".

## [5.5.35] - 2026-08-20

- **Scheduled workflows no longer fire on forks** (#1039) — every workflow carrying a `cron` ran on all 54 forks on the same schedule. `cc-drift-auto-release` was the one that reached outward and was fixed in #1029; the remaining 15 were waste rather than exposure, but 54 forks running them hourly-to-daily is a lot of other people's CI minutes, and several decide what to do by reading *this* repo's published state. Thirteen are `workflow_dispatch`-only besides cron, so they take a plain `github.repository ==` guard at no cost to a fork. `codeql` and `scorecard` also run on push/PR, where a forker scanning their own copy is legitimate — those are scoped to the schedule only (`github.event_name != 'schedule' || …`) so fork CI is untouched.

## [5.5.34] - 2026-08-20

- **Fixed two defects in `drift-pr-heal.yml`, both found by its first production run.** (1) It renumbered *after* merging, but `resolve-release-conflicts.mjs` keeps the higher version — so a stale bot PR ended up holding master's version, and the renumberer then renamed **master's already-published CHANGELOG section**, relabelling the notes of a tagged release while the bot's own entry sat orphaned. Renumbering now happens *before* the merge, while `package.json` still holds the PR's own version. (2) Every PR in one batch computed its floor from `origin/master`, which does not move during a run, so the first run renumbered both #1027 and #1028 onto 5.5.32 — reproducing the exact collision the workflow exists to clear. A running high-water mark now carries across the batch; the concurrency group only ever guarded against two *runs* colliding, and `version-advances.sh` cannot catch it because it only compares against master.

## [5.5.33] - 2026-08-20

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.236` → `2.1.237` for CC v2.1.237. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.

## [5.5.32] - 2026-08-20

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.237` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.237 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.

## [5.5.31] - 2026-08-20

- **Drift-bot PRs that lose a version race now heal themselves.** Every drafter computes its bump from the `package.json` in its own checkout — master *at draft time* — so two PRs drafted before either merges claim the same version (#954/#955 both took 5.5.10 off 5.5.9), and a PR drafted before an unrelated release lands claims one already published (#1027 bumped 5.5.24 → 5.5.25 with `v5.5.25` tagged). `version-advances.sh` correctly refused to arm the loser, but nothing renumbered it, so it sat open, drifted BEHIND, and waited for a human — and with required reviews on `master` the hand-fix pushes a commit, dismissing any approval it had collected. New `scripts/renumber-release-version.mjs` recomputes the version above the base tip at merge time, and `drift-pr-heal.yml` updates the branch, resolves the two-file conflict with the existing `resolve-release-conflicts.mjs`, renumbers, and pushes. Both refuse rather than guess, leaving the PR untouched for a human.
- **The drift bot no longer tells maintainers that no approval is needed.** Its PR body claimed "`master` requires no review, so no human approval gates it", which stopped being true when the `master-protection` ruleset began requiring an approving review. That sentence is the one telling a maintainer not to look, on every drift PR.

## [5.5.30] - 2026-08-20

- **Fixed: `/health` reported healthy for a pool that could not serve a single request** (#1030) — `derivePoolStatus` filtered on auth-cooldown alone, a subset of the three conditions `select()` filters on, so a pool with every token expired or every account rate-limited reported `healthy` / `authenticated: true` while every request it served failed. That is the exact case `/health` exists to catch, and `dario doctor` reads the same derivation. The eligibility predicate — inline at four sites in `pool.ts` and re-implemented as a subset by a fifth reader — is now named once as `accountIneligibility()`, returns the *reason* rather than a boolean, and `/health` answers from it. `broken` responses now name the cause (`all tokens expired — run \`dario login\``, `all accounts rate-limited`, …) instead of always claiming auth-cooldown.
  - **Behaviour change:** a pool whose tokens have all expired now reports `broken` / 503 rather than `healthy` / 200. The previous reading assumed the background refresh would roll the token, but refresh runs on a 60s tick against a 45-minute margin — a token that is expired *now* is one the refresh loop has already failed to roll, and it needs `dario login`.

## [5.5.29] - 2026-08-20

- **`/accounts` and `/admin/accounts` now report utilisation freshness** (#1032) — `util5h` / `util7d` are a snapshot of the last response an account served, and nothing refreshes them while the account is parked, so they freeze at whatever they read when it was parked. The payload carried no timestamp, so no consumer could tell a current reading from one frozen minutes ago — a dashboard rendered "5-hour window full" for an account that had since reset and was free. Both surfaces now carry `lastObservedAt` (epoch ms, `null` when the account has never served a response) and `utilAgeMs`, derived by a new exported `utilFreshness()` helper.

## [5.5.28] - 2026-08-20

- **Fixed: sub-agent turns rejected with `400 assistant message prefill`** (#1033) — CC emits standalone `<system-reminder>` / `<task_metadata>` user turns, notably right after a Task (sub-agent) result folds back into the transcript. Both tags are scrubbed by the orchestration-tag pass, so the turn emptied, the drop-empty-messages filter removed it, and the request left ending on the *assistant* turn. Anthropic reads that as a prefill and rejects it: *"This model does not support assistant message prefill. The conversation must end with a user message."* `sanitizeMessages` now restores that turn's pre-scrub content instead of dropping it, and the template build's trailing-empty pop is restricted to assistant turns — popping an empty *user* turn exposed the assistant turn behind it and caused the same rejection.

## [5.5.27] - 2026-08-20

- **Fixed: a live template capture silently degraded the tool set** (#1035) — the superset rule that keeps `AskUserQuestion` / `EnterPlanMode` / `ExitPlanMode` / `TaskCreate` / `TaskGet` / `TaskList` / `TaskUpdate` (and other-platform tools such as `PowerShell`) in the bundle was enforced only at bake time. `loadTemplate` applied none of it to a user's live capture, so every install with CC present degraded itself within the 24h cache TTL: declared tools went unadvertised, and history `tool_use` blocks for the dropped tools were renamed onto fallback slots with junk arguments — the v4.8.93 failure mode, reached through the live-cache path. The rule is now defined once in `live-fingerprint.ts` and applied at load as well as at bake, with `tool_names` re-derived after the merge.
## [5.5.25] - 2026-08-20

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.236` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.236 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.5.24] - 2026-08-19

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.235` → `2.1.236` for CC v2.1.236. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.23] - 2026-08-19

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [5.5.22] - 2026-08-19

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.235` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.235 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.5.21] - 2026-08-18

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.234` → `2.1.235` for CC v2.1.235. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
- **Redis-backed alternative to the Cloudflare refresh lock (dario#993).** `redis-lock/` is a second reference implementation of the exact same `/lock/<alias>/acquire|release` contract as `cloudflare/refresh-lock`, for operators who can't or don't want a Cloudflare dependency (airgapped environments, or already running Redis). `src/accounts.ts` needs zero changes — it doesn't know which backend is behind `DARIO_REFRESH_LOCK_URL`. Zero new runtime deps: `resp-client.mjs` is a minimal hand-rolled RESP2 client over `node:net`, not the `redis`/`ioredis` packages. Verified against a live Redis instance with the same 7-case contract suite used against the Cloudflare Worker, plus `test/integration/dual-instance-race.mjs` pointed at this server: 6/6 clean runs.
- **Live integration test for the refresh lock (dario#993), and the finding that prompted it.** The unit tests + live curl checks against the deployed Worker proved the lock's API contract and dario's client code in isolation, but nobody had run two genuinely separate dario processes racing a real refresh end-to-end. `test/integration/dual-instance-race.mjs` does: two isolated `~/.dario` homes, real network calls to the real deployed Worker, a local mock standing in only for Anthropic's token endpoint (hammering the real one with production creds for adversarial testing risks burning the operator's live refresh token). Control run confirms the harness is meaningful — without the lock, one worker gets a genuine `invalid_grant`. With it: 6/6 runs held, both workers succeed, exactly one real refresh reaches "Anthropic" each time.

## [5.5.20] - 2026-08-18

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift (+51 net chars, benign) against a live CC capture. Bundled fallback template now matches the current CC wire shape.

## [5.5.19] - 2026-08-18

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
- **Distributed refresh lock, opt-in (dario#993).** The pool's per-alias single-flight guard only ever protected one process against itself — two SEPARATE dario instances refreshing the same account could still race, and since Anthropic invalidates the previous `refresh_token` on every refresh, whichever instance's request landed second used an already-rotated-away token and needed full re-auth. Setting `DARIO_REFRESH_LOCK_URL` (+ `DARIO_REFRESH_LOCK_TOKEN`) points every instance at a small Cloudflare Worker + Durable Object (`cloudflare/refresh-lock/`) that serializes refreshes per alias — and a caller that loses the race adopts the *winner's* fresh credentials instead of attempting its own guaranteed-stale one. Unset (the default): behavior is byte-identical to before this existed. Fails open on any lock-service error, including a full Cloudflare outage — the lock is a resilience layer on top of dario's own job, never a new dependency it needs to function.
- **Serving-health watcher no longer dies on codeload rate limits.** `cc-oauth-health.yml` fetched `scripts/health-verdict.sh` by way of `askalf/checkout-with-retry`, so every run pulled an action tarball from `codeload.github.com`. As the highest-frequency job on the box's runner (a 10-min `workflow_dispatch` kick from platform's `watch-kick.sh` *plus* this file's own cron) it saturated the per-runner action-download budget: on 2026-08-17 13:30–14:50Z eight consecutive runs failed in "Prepare all required actions" with `429 Too Many Requests` after the runner's internal 3-attempt backoff (14s, 28s) was exhausted. That retry is not configurable, so the fix is to stop spending codeload budget — the script is now fetched with one authenticated `gh api .../contents/...` raw GET (separate 5000/hr budget), pinned to `?ref=${{ github.sha }}` so verdict logic cannot drift from the workflow calling it, with our own 3-attempt backoff that fails loudly rather than passing silently. Incidentally retires the sparse-checkout cone-mode footgun that forced checking out all of `scripts/` to read one file. The workflow's cron is thinned `*/5` → `*/30`, matching the rate GitHub's free-tier scheduler actually delivered and removing the duplicate clock racing the 10-min kick; it is kept, not deleted, as the backstop for `watch-kick.sh` (a single point of failure) dying with the box.

## [5.5.18] - 2026-08-17

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.233` → `2.1.234` for CC v2.1.234. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.17] - 2026-08-15

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
- **Config-scoped tool preservation** — the CC v2.1.233 capture omitted `TaskCreate`/`TaskGet`/`TaskList`/`TaskUpdate` (remote-config drift; `TaskOutput`/`TaskStop` were unaffected), which would have shrunk `CC_NATIVE_NAMES_UNION` and pushed a CC client declaring those tools into the unmapped round-robin — the v4.8.93 failure mode. New `CONFIG_SCOPED_TOOLS` set + a preservation merge in `scripts/capture-and-bake.mjs` carry them forward from the previous bundle, mirroring `PLATFORM_ONLY_TOOLS` and `INTERACTIVE_ONLY_TOOLS`. Guarded by `test/template-config-scoped-tools.mjs`.
## [5.5.16] - 2026-08-14

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.232` → `2.1.233` for CC v2.1.233. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.15] - 2026-08-14

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.232` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.232 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.5.14] - 2026-08-13

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.229` → `2.1.232` for CC v2.1.232. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.13] - 2026-08-13

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.229` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.229 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
- **`check-overage-live.mjs` no longer reports a false CLEAN.** The probe classified a 429 carrying *no* `representative-claim` header as `WINDOW` ("subscription 429") by fallthrough, so a model that was never served at all counted toward "✅ CLEAN — all models billed to the subscription plan" and the script exited 0. Observed live: on a Pro account `claude-fable-5` returns a bare 429 with no claim, no rate-limit headers and no dario request record, while `claude-sonnet-5` on the same account in the same second bills normally (`five_hour`). Such a request is now `UNSERVED`; a model counts as `measured` only if at least one request returned a billing claim; and any unmeasured model yields an `⚠️ INCONCLUSIVE — NOT MEASURED` verdict with **exit 3** (0 = measured and clean, 1 = breach, 2 = dario never came up), so automation cannot read "nothing measured" as a pass. The probe also now captures `anthropic-ratelimit-unified-overage-utilization` and flags `SUSPECT` when an `*_overage_included` claim arrives with a nonzero overage meter — visibility only. It deliberately does **not** change what the overage guard halts on: whether that header is per-request or a cumulative monthly meter is still unresolved, and halting on it would re-create the #672 halt-loop. Dev tooling only — `scripts/` is not in the published package.

## [5.5.12] - 2026-08-12

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.228` → `2.1.229` for CC v2.1.229. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.11] - 2026-08-12

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.228` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.228 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.5.10] - 2026-08-11

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.227` → `2.1.228` for CC v2.1.228. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.9] - 2026-08-11

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [5.5.8] - 2026-08-10

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.226` → `2.1.227` for CC v2.1.227. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.7] - 2026-08-09

- **Perf: skip the orchestration-tag scrub on message blocks that can't contain a tag.** `sanitizeMessages` runs on every request (including byte-faithful CC traffic), and `sanitizeContent` applied all ~28 orchestration-tag regexes to every text block unconditionally. Every one of those patterns is anchored on a literal `<`, so a block with none — the common case: prose user turns, command/tool output — cannot match any of them. `sanitizeContent` now guards the loop with a single `indexOf('<')` check and skips straight to the trailing whitespace normalization when there's no `<`. On a realistic message mix this cuts the scrub's CPU ~80% (measured 5.85× on the loop) while producing byte-identical output — the loop is skipped only when it provably cannot change the string, and the whitespace-collapse/trim still runs for every block exactly as before. `test/sanitize-messages.mjs` adds a parity check asserting the guarded path matches the unconditional loop across tag-free and tag-bearing inputs, plus a guard that tag-free code containing a bare `<` comparison is preserved verbatim.

## [5.5.6] - 2026-08-09

- **Lock-step tightened: per-model prompt variants get a single source of truth, a bake gate, and doctor coverage (dario#lock-step).** Three loosenesses in the mechanism that keeps dario's per-model system prompts (fable / opus-5 / sonnet-5) byte-aligned with CC's:
  - **One table drives everything.** The variant families lived in two hand-maintained lists — `VARIANT_MODELS` in `scripts/capture-and-bake.mjs` and the hardcoded selection arms in `systemPromptForModel` — the exact divergence class that shipped `tool_names` ≠ `tools` twice. Both now derive from `VARIANT_FAMILIES` (`src/live-fingerprint.ts`, next to `TEMPLATE_BASE_MODEL` for the same reason): key, capture model, and matcher in one place, matcher-precedence order preserved (fable before the bounded `-5` arms). `test/template-invariants.mjs` asserts the shipped bundle against the table — every family carried and distinct from the base, no orphan variant keys — so a divergence can no longer ship quietly.
  - **The bake refuses to ship silent variant loss.** A variant capture that failed with no previous variant to keep used to log a warning and bake anyway — the bundle would then serve that family the shared base prompt with no other symptom, and in `--check` the absence masqueraded as "N → 0 chars" variant drift, handing the watch workflow a rebake PR that strips the variant. That outcome is now exit 1 (infra failure, same philosophy as the older-CC guard from #635), with `--allow-missing-variant` as the deliberate bypass. Captured-and-matches-base still passes — that's a measured result, and a genuine variant retirement remains reportable drift. Kept-previous variants now log a note that the kept text may lag the freshly captured base.
  - **Degraded lock-step is visible at runtime.** `describeTemplate` (doctor's Template row + the proxy startup line) now appends variant coverage (`variants: fable+opus-5+sonnet-5` / `variants: none`), and `dario doctor` gains a "Prompt variants" row: ok when every family in the table is carried by the loaded template, warn naming the missing families — the state a variant-less bundle or a pre-variants live cache shadowing the bundle used to reach invisibly (requests still 200, wrong prompt).

## [5.5.5] - 2026-08-08

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.225` → `2.1.226` for CC v2.1.226. Auto-drafted by `cc-drift-watch.yml`; rebased onto master after 5.5.4 shipped the *template* label refresh (`_supportedMaxTested` → `2.1.226`) without this *code* constant, which left `check-cc-drift.mjs` still flagging live CC v2.1.226 as beyond `maxTested` and users on it getting a soft "untested-above" warning from `dario doctor`.

## [5.5.4] - 2026-08-08

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.226` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.226 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
- **Dogfood: the self-hosted watcher now uses the serving probe it ships (CI only, no package change).** `cc-oauth-health.yml` alerted on `oauth != healthy` alone — a purely structural read, and therefore blind to the exact failure dario 5.5.0 added detection for. It would have sat green through all ~14h of dario#905, and through an accountUuid-drifted account (token unexpired and refreshable, upstream 401ing everything). We shipped the fix and left our own monitor on the old signal.

  It now checks three axes and names the failing one in the alert title and runbook: `oauth` (unchanged), `probe.ok` from `/health?probe=1` (a real `max_tokens:1` round-trip — the `docker exec` loopback path is precisely what dario requires before it will spend a token, so this monitor and only this monitor gets the verdict), and `queue.stalledForMs` against a 5-minute threshold. The queue axis is what covers the original #905 wedge, since the probe deliberately never takes a slot; the two are independent by design.

  **The alert no longer pastes the raw `/health` body into the issue.** This repo is public and these alerts are public issues, while the body the watcher fetches is the loopback-only *internal* variant — token countdown, lifetime request volume, session/sticky counts, refresh-failure streak. Every alert filed so far caught a down container and printed `<unreachable>`, so nothing leaked; the path was simply never exercised with a reachable container, and `oauth: broken` with the container **up** is a normal outcome (PR #241 detects exactly that). Adding `?probe=1` widened it further — `probe.detail` carries the network error text, which can name internal hosts. The axis table carries every value the runbook acts on, so the dump was redundant as well as leaky; the issue now reports reachability only and points at the box for the full body.

  Parsing and the verdict moved out of the YAML into `scripts/health-verdict.sh` so they are testable — a watcher's failure mode is silence, and logic that can only be exercised by firing the real workflow against a real broken proxy never is. `test/health-verdict.mjs` covers all three axes, precedence (report the root cause, not the symptom it produces), the throttle case that must NOT page (429/529 stay `ok: true`, so the fleet is never restart-looped during a rate-limit window), and version tolerance — against a pre-5.5.0 container the new fields are simply absent, which is logged as "not measured" and never as a failure.

## [5.5.3] - 2026-08-08

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.224` → `2.1.225` for CC v2.1.225. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.5.2] - 2026-08-08

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture (CC v2.1.224, `ListAgents` added). Bundled fallback template now matches the current CC wire shape.

## [5.5.1] - 2026-08-07

- **Security: an unkeyed proxy no longer discloses OAuth internals to tunnel callers (#642 follow-up).** `shouldDiscloseHealthInternals` granted the internal view to any caller `authenticateRequest()` accepted — and `authenticateRequest()` short-circuits to `true` when no `DARIO_API_KEY` is configured. That short-circuit is deliberate and stays (the common setup is loopback-only, and requiring a key there would break `dario doctor` and every docker healthcheck), but it made `authenticated` **vacuous** on an unkeyed proxy: every caller satisfied it, the auth branch returned before `cf-ray` was ever consulted, and an unkeyed dario published through a Cloudflare tunnel handed its OAuth status, token countdown, request volume, session counts, queue snapshot and refresh-failure count to anyone who asked. #642 closed the spoofable-header direction of this gate; this was the same fail-open re-entering through a side door.

  The gate now requires `authenticated && keyConfigured`, so the auth branch can only be taken by a caller that actually presented the operator's secret. Unkeyed proxies fall through to the transport rules, where **bare loopback is still trusted** — docker `HEALTHCHECK`, `dario doctor` and the TUI are unchanged — and the tunnel is not. `keyConfigured` is a required field rather than an optional with a default, so every call site has to state it.

  Behaviour change worth knowing before upgrading: if you monitor `/health` **through a tunnel on a proxy with no `DARIO_API_KEY` set**, you will now get the liveness verdict only (`{"status":"ok"}`) instead of the full body. Set `DARIO_API_KEY` and send it to keep the detail, or query from loopback. The HTTP status (200/503) is unchanged either way, so status-code uptime checks are unaffected.

  Found by the end-to-end test added in 5.5.0 (`test/health-probe-e2e.mjs`), which counted the disclosure while pinning the serving probe's own gate.

## [5.5.0] - 2026-08-07

- **`/health` can now prove dario actually serves, not just that it looks configured (#905).** Both existing health surfaces are structural: `/livez` says the HTTP server is accepting connections, `/health` says credentials and the pool look serviceable. Neither can catch the shape that produced ~14h of downtime in #905 — dario green from the outside while every real request failed — which is why that reporter's remediation was an external watchdog sending real inference calls. That check is now in-house.

  `GET /health?probe=1` sends a minimal `max_tokens: 1` request to Anthropic using the same auth the request path uses (pool bearer, or `x-api-key` in upstream-API-key mode) and folds the verdict into the response. A failed probe forces 503 even when the structural read is clean, so a status-code-only uptime monitor starts seeing outages it previously could not — including the case `/health` provably cannot see: an unexpired, refreshable token whose accountUuid has drifted, so upstream 401s every request.

  Three guards, because a probe is a real billed request: it is **opt-in** (a plain `/health` never spends a token, so existing docker healthchecks and monitors keep costing nothing); it is honoured only for callers passing a gate **deliberately stricter than the #642 disclosure rule** — that rule treats "authenticated" as sufficient and `authenticateRequest` returns true when no `DARIO_API_KEY` is configured at all, which is harmless for a read-only field but would turn `?probe=1` on an unkeyed tunnel-published dario into a button any anonymous caller could press to bill the operator; `shouldRunServingProbe` therefore refuses anything arriving with `cf-ray` regardless of what `authenticated` says, and can only ever deny, never widen; and results are **cached and single-flighted** (`DARIO_PROBE_TTL_MS`, default 60s), so a monitor polling every second still costs at most one probe per minute.

  Verdict semantics answer "would a restart or an alert help?", not "did it return 200". Rate-limited (429) and upstream-overloaded (529) stay `ok: true` — dario is working, and a watchdog that restarts on them just thrashes, the same lesson `/livez` already encodes. Auth rejection, 5xx, network failure and timeout set `ok: false`. The probe deliberately does not route through dario's own proxy path and never takes a concurrency slot: one that queued behind real traffic would report unhealthy during a legitimate burst and hand a watchdog a reason to restart a busy-but-fine dario.

  Knobs: `DARIO_PROBE_MODEL` (default `claude-haiku-4-5`), `DARIO_PROBE_TTL_MS`, `DARIO_PROBE_TIMEOUT_MS`. See `docs/usage.md`.

- **Queue slot exhaustion is now distinguishable from a busy queue (#905).** #910 put `active`/`queued` on `/health`, which made saturation visible but not diagnosable: a 14h wedge and a healthy one-second burst produce an identical sample (`active === maxConcurrent, queued > 0`). The distinguishing property is turnover, not depth — a busy dario runs at its cap with a backlog all day and is fine, while the #905 wedge held slots for hours with no release at all.

  `queue.stalledSince` (plus a precomputed `queue.stalledForMs`, since #905's reporter was writing his monitor in bash) is the epoch ms since which the queue has been at capacity with requests waiting *and not one slot released*. Any release resets it, so sustained legitimate load never accumulates age; arrivals deliberately do not reset it, since a steady arrival rate would otherwise mask a permanent wedge. One sample is now enough to tell the two apart.

## [5.4.31] - 2026-08-07

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.223` → `2.1.224` for CC v2.1.224. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.4.30] - 2026-08-06

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.222` → `2.1.223` for CC v2.1.223. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
- **Admin API: bulk re-auth (#913).** `POST /admin/login/start-needed` finds every pool account whose `consecutiveAuthFailures` has crossed a threshold (default 3 — a single 401 already shows the same `auth-cooldown` status for 60s, so the raw cool-down flag alone can't tell a blip from a dead refresh token) and starts a fresh login for each in one call. `POST /admin/login/complete` now also accepts a batch body (`{ "items": [{alias,code}, ...] }`) alongside the existing single-item form, completing several pending logins per request. Both bulk endpoints rate-limit per account acted on, not per HTTP call, and report `truncated: true` if the mutation bucket runs dry mid-batch. `GET /admin/accounts` now also surfaces `consecutive_auth_failures`. See `docs/admin-api.md`.

## [5.4.29] - 2026-08-05

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.221` → `2.1.222` for CC v2.1.222. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.

## [5.4.28] - 2026-08-04

- **Fixed: request-queue slot leak on a connected-but-not-reading streaming client (#905).** A client that stayed connected but stopped reading mid-stream (dead peer behind an open TCP window, a wedged consumer) could permanently hold one of the `--max-concurrent` slots. `res.write()` returning `false` parked the SSE forwarding loop in a drain wait that resolved only on `res` `'drain'`/`'close'` — events a silent-but-alive client never fires. The 5-minute upstream timeout still fired and aborted the upstream fetch, but nothing was awaiting `reader.read()` at that moment, so the request handler's `finally` (where `queue.release()` lives) never ran. Each such client permanently ate one slot; enough of them over hours/days pinned `active` at `maxConcurrent`, and every subsequent request queued until it 504'd with `queue-timeout` — while `/health` stayed green throughout, because it's a separate fast path uninvolved in the wedge. Only a full process restart cleared it.

  Fix: the drain wait (`waitForClientDrain` in `src/stream-drain.ts`) now also resolves when the upstream `AbortSignal` fires — the same signal the existing 5-minute timeout, client-disconnect, and SSE-overflow paths already abort through. Once the wait resolves, the next `reader.read()` rejects on the aborted body (already relied on by those other abort reasons), normal error teardown runs, and the slot releases — bounding worst-case slot hold time to `UPSTREAM_TIMEOUT_MS` instead of forever.

- **`/health` and `/analytics` now surface the request-queue snapshot (#905).** `src/request-queue.ts`'s `snapshot()` had documented itself as "exposed for /analytics + tests" since the queue was introduced (dario#80), but was never actually wired into either endpoint — there was no way to see `active`/`queued` from outside the process, so slot exhaustion was invisible short of sending a real inference request and watching it hang. Both endpoints now include `queue: { active, queued, maxConcurrent, maxQueued }` for authenticated/internal callers; `active === maxConcurrent` with `queued > 0` sustained is the slot-exhaustion signature.

## [5.4.27] - 2026-08-04

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.221` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.221 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.

## [5.4.26] - 2026-08-04

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.220` → `2.1.221` for CC v2.1.221. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.

## [5.4.25] - 2026-08-03

- **`DARIO_IGNORE_CC_CREDENTIALS` — run dario next to a live `claude` session without rotating its OAuth.** When dario runs on the same machine/account as an interactive Claude Code session, `loadCredentials()` reads dario's own `~/.dario/credentials.json`, CC's `~/.claude/.credentials.json`, AND the OS keychain, then uses the *freshest*. The moment CC's token is fresher (e.g. right after you log into CC), dario grabs that same token, refreshes it, Anthropic rotates it, and the interactive session still holding the old copy starts 401ing — the "dario broke my Claude Code login" failure.

  Set `DARIO_IGNORE_CC_CREDENTIALS=1` (accepts `1`/`true`/`yes`/`on`) and dario uses ONLY its own `~/.dario/credentials.json` — from a prior `dario login` — never the CC file or keychain. This keeps dario on the Max subscription ($0) while guaranteeing it can never touch the interactive session's token. It is env-only, default off (unchanged behaviour), and surfaced in `dario config` and the proxy startup banner. The existing `ANTHROPIC_UPSTREAM_API_KEY` also isolates, but bypasses OAuth/Max onto retail per-token billing — which defeats the purpose of running dario at all; this flag is the isolation path that preserves the subscription.

## [5.4.24] - 2026-08-02

- **`dario doctor` told you to run a command that cannot work.** The Identity check fires when a pool account's stored `deviceId`/`accountUuid` no longer matches `~/.claude.json` — the state where non-Haiku requests come back 401 — and its remedy read "re-run `dario accounts add <alias>` to refresh the stored snapshot". `accounts add` exits 1 on an alias that already exists, telling you to remove it first, and its default path runs a full OAuth browser flow rather than re-snapshotting anything. The single instruction the warning gave was a dead end for every user who reached it, in the one situation where they were already stuck.

  The remedy now splits by alias kind, because the two cases genuinely differ. The reserved `login` alias needs only `dario accounts remove login`: it is back-filled from whatever credentials are current, so it re-materializes on the next `dario login` / `dario proxy`. A user-added alias needs `dario accounts remove <alias>` then `dario accounts add <alias>`, in that order, and that add re-runs OAuth for the account by design rather than by accident.

  The unit test covering this line asserted the broken advice. It checked that the detail string contained `dario accounts add` — which the *correct* instruction also contains — so it would have passed either way and never had a chance of catching this. It now asserts the ordering (remove before add) and that a drifted `login` is never routed through a bare re-add.

- **The README's "~22k lines you can read in a weekend" was understating by 9%, and CI now measures it.** `src/` is **23,986 lines across 52 files**; the hero line said `~22k`. It now says `~24k`.

  The reason this needs a guard rather than another correction is that it is the second one. The 5.4.15 entry below records "Source is 23,833 lines across 52 files, not ~22k across 49" — an accurate measurement, logged in this file, that never reached the line it was about. `git log -L 21,21:README.md` shows the hero line untouched since #717, so the correction landed everywhere except the claim a reader actually sees. Before that, #582 had already refreshed the same number once.

  `scripts/check-readme-line-count.mjs` runs in `validate-package-json` (no npm install, no new required status check) and fails the build if the claim is more than 1000 lines off, printing the value to write. It also fails if the sentence disappears, so the guard cannot end up pointing at nothing. Tolerance is deliberately a full thousand — tight enough that the claim never misleads by a round number, loose enough that ordinary PRs do not trip it. A number nobody re-measures only ever drifts in the flattering direction.

## [5.4.23] - 2026-07-27

- **The drift watcher now trips a tripwire when a base-prompt capture matches the #881 anomaly.** #881 records that roughly **1 local capture in 10** returns the scrubbed base system prompt at **5038 chars instead of 4759** — an extra `# Context management` paragraph beginning "When you have enough information to act, act." that is not in the baked bundle. 26h of CI data says it has never reached the Linux runner. The harm it would do if it did is specific: `cc-drift-template-watch.yml` would exit 2, auto-open a rebake PR, and that PR would look exactly like a genuine CC prompt change while actually baking a bad capture into the shipped wire-shape contract and cutting a release for an upstream change that never happened.

  `detectIssue881Residue` fires on either of two clauses, both **relative to the bundle**: the marker sentence present in the capture and absent from the bundle, or the exact 5038/4759 length pair. Relative is what keeps it from becoming permanent noise — if the paragraph is ever legitimately baked in, the bundle gains the marker, both clauses go false, and the detector disarms with no code change. Specificity was the harder half of the requirement: the genuine 4754 → 4759 step #881 cites must still flow through as ordinary drift, so length-changed-at-all is not a signal and `# Context management` alone is not either (the current 4759-char bundle already contains that heading — matching on it would flag every clean run).

  On a hit the bake writes a `::warning::` annotation naming #881 to stderr, which the workflow already `cat`s into the run summary and embeds verbatim in the drift issue and PR body. The workflow reads the verdict from a sibling marker file rather than grepping prose, then puts `[#881 residue?]` in the PR title, adds an `issue-881-residue` label, and prepends a CAUTION block telling the reviewer to re-run the watcher and report the outcome on #881. The detector runs in **both** `--check` and the real bake and the two verdicts are OR'd, because they are separate live captures of an intermittent fault and a clean `--check` followed by a 5038 bake is the dangerous ordering.

  **Detection only, deliberately.** Nothing here strips the paragraph or suppresses the drift it causes. #881 defers the bake-time normalisation on the grounds that the call "should not be taken on a hunch", and this does not take it — it just makes sure the hunch gets data instead of a merged rebake. Suite 132/132.

## [5.4.22] - 2026-07-27

- **dario's own state files are written with explicit restrictive modes.** A security pass over the state directory found that credentials were correct — `durableWriteFile` opens with `0o600` and the Linux deployment confirms `-rw-------` on every `credentials.json` — but three writes passed no mode at all and therefore landed `0644`:

  * `~/.dario/cc-template.live.json`, which holds the **unscrubbed** live capture. Verified on the Linux deployment to contain `# Environment` (working directory, OS, platform) and `gitStatus:` (branch, modified files, recent commits); structurally it can also carry `# claudeMd`, `# userEmail` and `# auto memory`, which is why the scrub list exists. Now `0600`.
  * the `--log-file` stream. Records are redacted metadata rather than bodies — `writeLogLine` runs `redactSecrets` and `-vv` bodies go to stdout — so this is defence-in-depth, but it still shows which account served which request and when. Now `0600` on creation; an existing log keeps its own mode, which is right for append.
  * `~/.dario` itself, created by `atomicWriteJson`'s `mkdirSync` with no mode. This is the one that mattered most: **whichever code path creates the directory first decides its permissions**, and this path runs at startup, before any credential write. The credential paths already create their directories `0700`; this one could get there first and landed `755`, which is exactly what the Windows box shows. A `755` parent is what turns the `0644` files inside from a tidiness issue into a readable one. Now `0700`.

  Nothing else in the audit needed changing, and that is worth recording rather than implying a broader problem: both auth gates compare with `timingSafeEqual` behind a length guard and fail closed with no token configured; the request body is bounded at 10 MB with an explicit rejection; proxied paths are allow-listed with default-deny 403 against SSRF; `shell: true` appears only on the Windows `.cmd` path required by CVE-2024-27980 and every such site rejects shell metacharacters first. Redaction was tested against a corpus of real credential shapes — `sk-ant-api/oat/ort`, JWT triples, `Bearer` — and caught every one, and `doctor --json` was run with sentinel values in `DARIO_API_KEY` and `DARIO_ADMIN_TOKEN` and emitted neither, so the documented "safe to paste into bug reports" claim holds under test.

## [5.4.21] - 2026-07-27

- **Proxy startup is ~23% faster: `claude --version` was being spawned three times.** Profiling a start showed **720 ms — 12.7% of all CPU — in blocking `spawnSync`**, every bit of it inside `startProxy`, asking the same question of a 259 MB binary three separate ways: `findClaudeBinary` probing each candidate, `probeInstalledCCVersion` probing the winner, and `detectCliVersion` running its own `execSync('claude --version')` on top. `findClaudeBinary` is now memoised per process (the installed binary cannot change mid-process) and `detectCliVersion` reuses the already-memoised probe — which is also more correct, since that probe honours `DARIO_CLAUDE_BIN` and picks the newest candidate instead of trusting whatever bare `claude` the shell finds. Measured, four runs each: `startProxy` **1277 ms → 983 ms**; `spawnSync` CPU **720 ms → 499 ms**. The dead `execSync` import went with it.

  **What is deliberately NOT optimised, because measurement said not to.** With an instant upstream, a request costs **3.4 ms** of dario CPU (270 req/s on a 65 kB rebuild, 219 req/s on a 105 kB passthrough). Against a real completion that takes seconds, that is a fraction of a percent of end-to-end latency, so micro-optimising the request path would be theatre. The first benchmark reported 2.0 req/s and p50 = 508 ms on *both* paths despite a 40 kB payload difference — identical cost across two unrelated code paths is not code, it is a fixed floor. It was the pacing floor: **99.3% of request latency is the deliberate inter-request pace**, already a documented knob (`--pace-min` / `DARIO_PACE_MIN_MS`). Throughput here is a setting, not an optimisation.

- **The test suite no longer depends on the operator's live template cache.** Found while benchmarking: running the proxy refreshes `~/.dario/cc-template.live.json` with a **headless** capture, which omits the interactive-only tools CC never sends from `--print`. Three suites then fail on a machine where dario has recently run and pass everywhere else — `tool-advertise-respects-client`, `template-interactive-tools`, `issue-29-tool-translation`. Observed for real: the failures reproduced on unmodified `master`, so the perf change was innocent, and redirecting the cache turned 7-passed-2-failed into 9-passed-0-failed.

  `test/all.test.mjs` now pins `DARIO_LIVE_TEMPLATE_CACHE` for every spawned child at a path that does not exist, so `loadTemplate` falls back to the bundled snapshot deterministically. dario#867 closed the write half of this — tests no longer poison the operator's cache; this is the read half, because a test whose result changes depending on whether you started the proxy an hour ago is not measuring the code. Verified 126/126 with the polluted cache still in place.

## [5.4.20] - 2026-07-26

- **The runtime wire-drift watcher now covers the header set, static header values, and top-level body key order.** It previously asserted exactly two signals — the per-model `anthropic-beta` transform and the `cch` gate — so a header CC started sending, a value CC nudged, or a body key reorder was invisible to it. That is the same silence that hid the beta drift between CC 2.1.170 and 2.1.199 before #528, on three more axes.

  The capture was already collecting the evidence and throwing it away: it read `req.headers` and the full body, then kept only the beta, billing block, version and cch flag. It now also records the wire header order from `rawHeaders`, the header values, and the body's top-level keys.

  dario's side is **measured, not computed** — the real proxy runs in-process with an injected `ProxyOptions.fetchImpl` that records the outbound request. Deriving the expected set from the pure helpers would have missed call-site additions, which is exactly how #886 produced a header fix that passed every unit test and emitted nothing. The probe deliberately sends a plain body so dario takes the template-**rebuild** path, since that is where it synthesises CC's shape and therefore where synthesis can drift; the passthrough path forwards the client's own headers and has nothing to drift against.

  All three checks are red-verified against the installed CC 2.1.220, and two of the three attempts failed first in instructive ways. Breaking the hardcoded header fallbacks changed nothing, because `overlayTemplateHeaderValues` runs afterwards and heals them — confirming those literals are unreachable whenever a template loads. And the body-order check silently did nothing on its first run: dario passes the outbound body as a `Uint8Array`, so parsing it as a string threw and left the key list null. An unreadable body is now a reported `body.order.unmeasured` finding rather than a silent pass — a check that cannot measure must not report agreement.
- **Removed two exported test seams that no test calls.** `_resetVersionCacheForTest` (`src/version.ts`) and `_resetInstalledVersionProbeForTest` (`src/live-fingerprint.ts`) cleared module-level memoization between tests; nothing had ever called either — one occurrence each in the whole tree, the declaration itself. They are redundant by construction, not neglect: `test/all.test.mjs` spawns each test file as its own process, so module state cannot leak between files. The reason to delete them is that their names assert tests depend on them, and a seam claiming coverage it does not have is worse than no seam.

  Found by auditing reachability across the package: all 52 `src/` modules are imported from `index.ts` or `cli.ts` (0 dead files), all 19 `scripts/` are referenced, and the 7 test files the parallel runner skips are the documented live-integration and perf suites — 132 files, 126 running, reconciling exactly. Of 83 exports with no external caller, 80 are used inside their own file: over-exported, not dead, and left alone. `clearLineRight` in `src/tui/render.ts` is genuinely unused but kept deliberately — a one-line ANSI primitive between `clearScreen` and `reset`, both used, that misrepresents nothing.

## [5.4.19] - 2026-07-26

- **Passthrough now forwards a genuine Claude Code client's own identity headers instead of replacing them with template values.** On the path where `isGenuineCCClient` has already established the caller *is* CC, dario was rebuilding the header set from scratch — `anthropic-version` was the only client header that survived. Measured through the real proxy with sentinel values: of 13 CC-identity headers the client sent, **12 were replaced and 1 was dropped, 0 forwarded**. Now 13/13 forwarded. `user-agent`, `x-app`, `anthropic-dangerous-direct-browser-access` and everything under `x-stainless-*`, `x-claude-code-*` and `x-client-*` pass through unchanged.

  The template exists to *synthesise* CC's shape for clients that are not CC. Where the genuine article is in hand, a capture is at best a good imitation of headers we already hold — including first-party-conditional ones the loopback capture structurally cannot see (dario#885). `x-claude-code-agent-id`, which CC's binary knows about and the bake has never observed, is now forwarded rather than dropped.

  dario still owns what it must: auth becomes the pool account's credential, `x-claude-code-session-id` stays dario's because rotation is a feature, `anthropic-beta` stays the merged set (operator pins + the per-account rejection cache), and body-framing and transport headers are untouched. `x-client-request-id` and `x-stainless-timeout` prefer the client's real value and fall back to a synthesised one. Spread order encodes this: template, then client, then dario.

  Non-CC clients are unaffected — they keep the full template rebuild, which is what they need. The gate reads the request **body**, not headers, so a client cannot self-authorise into forwarding by spraying `x-stainless-*`.

  `test/passthrough-header-forwarding.mjs` covers this in two layers, and the second is not redundant: the first version of this fix typechecked, passed every unit test, and forwarded **nothing** — it gated on `passthrough`, a startup CLI flag, rather than the per-request genuine-CC signal. Only a live request through the assembled proxy showed 0 forwarded. Reverting the gate turns 7 assertions red, verified.

## [5.4.18] - 2026-07-26

- **Removed two exported test seams that no test calls.** `_resetVersionCacheForTest` (`src/version.ts`) and `_resetInstalledVersionProbeForTest` (`src/live-fingerprint.ts`) existed to clear module-level memoization between tests. Nothing has ever called either. They are redundant by construction: `test/all.test.mjs` spawns each test file as its own process, so module state cannot leak between files, and within a file there is nothing to reset. Their names assert that tests depend on them, which is the part worth deleting — a seam that claims coverage it does not have is worse than no seam. If tests are ever consolidated into one process, they come back.

  Found by a reachability audit of the whole package rather than by reading: all 52 `src/` modules are imported from `index.ts` or `cli.ts` (0 unreferenced files), all 19 `scripts/` are referenced, and the 7 test files the parallel runner skips are the documented live-integration and perf suites — 132 files, 125 running, reconciling exactly. Of 83 exports with no external caller, 80 are used inside their own file: over-exported, not dead, and left alone. `clearLineRight` in `src/tui/render.ts` is genuinely unused but kept deliberately — it is a one-line ANSI primitive between `clearScreen` and `reset`, both of which are used, and it misrepresents nothing.

## [5.4.17] - 2026-07-26

- **`docs/` now ships in the npm package.** `docs/configuration.md` landed in 5.4.14 and was reachable only on GitHub, which is the wrong place for a config reference whose whole audience is someone running the installed package in a container. The `files` allowlist gains `docs`, costing about 270 kB against a 1.5 MB unpacked package.

  **`docs/recovery.md` is deliberately excluded.** It is a maintainer runbook — "things automation can't fix", including recovering OAuth credentials on the release host — and it hardcodes that host's root SSH target and key filename. It is already public in this repo, so this is not novel exposure, but an npm tarball is a different distribution: mirrored, scraped, pulled onto machines that never asked for it, and immutable once published. Publishing a production SSH target to every install buys a user nothing. Verified with `npm pack --dry-run`: 0 occurrences of `docs/recovery.md`, every other doc present.

  Audited the rest before shipping rather than after. No real credentials: the `sk-ant-api03-...` and `$GHCR_PAT` hits are placeholders in command examples. No host paths, no usernames.

## [5.4.16] - 2026-07-26

- **`afk-mode-2026-01-31` no longer drives a release every time Anthropic flips it.** It is remote-config gated, not version gated, and on 2026-07-26 it moved four times in twelve hours: off when #869 re-baked at 04:51Z, on for 8/8 captures and baked into 5.4.13, off again in #878 at 16:45Z. Each flip opened a rebake PR, bumped a version, and cut a full release — multi-arch GHCR build, Sigstore attestation, npm publish, box autodeploy. New `REMOTE_CONFIG_CONDITIONAL_BETAS` strips it from the baked base and excludes it from the drift comparison on both sides, so neither state reads as drift. A genuine base-beta add or removal still surfaces — asserted, not assumed.

  Deliberately a separate set from `MODEL_CONDITIONAL_BETAS` rather than a quiet widening of it, because the reasons differ: those are flags dario appends per-request, so comparing them against a base that never carried them is a false positive we manufactured (#484). This one CC sends. Suppressing it is a real, if small, divergence from wire fidelity, taken because the alternative is a release per flip. Safe in both directions: `betaForModel` documents that its per-family shape holds whether or not the base carries afk-mode, `removing a beta can never provoke an upstream 400`, and afk-mode is the side with a cost — it is rejected on Max 5x, which `unavailableBetas` absorbs at one 400 per account.

- **A bake now refuses to write the bundle from a non-Linux host.** The sonnet-5 prompt variant names the tools that exist where the capture ran: Windows yields `, Glob, Grep` and `the Glob or Grep`, Linux yields `` `find` or `grep` via the Bash tool``. Six bytes, one slot, every other slot byte-identical — so a Windows bake and CI's Linux bake each report the other as drift and re-bake forever. Third channel for the same disease: #854 -> #860 was paths, #856 was the OS/arch headers, this is prose that mentions the tool list.

  Unlike those two it cannot be normalised. The correct text depends on which tools the caller has, which the bundle cannot know, and rewriting CC's prose would be inventing wire shape rather than replaying it — `PLATFORM_ONLY_TOOLS` already unions the tools array, but nothing can union a sentence. So the fix is procedural, mirroring the existing `--allow-older-cc` guard: `--allow-non-linux-bake` for a deliberate local bake, and `--check` is not gated at all, since detecting drift from any platform is useful and only writing is harmful.

  Two existing assertions used afk-mode as their stand-in for "a real base beta" and now use one that still is. Each carries a note on what it previously claimed.

## [5.4.15] - 2026-07-26

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [5.4.14] - 2026-07-26

- **`DARIO_OVERAGE_GUARD=off` and `DARIO_OVERAGE_NOTIFY=off` now actually turn those features off.** `cli.ts` has documented both as the env equivalents of `--no-overage-guard` / `--no-overage-notify` since v4.1, but `parseBooleanEnv` returns `true` or `undefined` and never `false` — so `off` fell straight through `flag ?? env ?? fileCfg ?? true` and the guard stayed enabled, silently. Container deployments were the only ones affected, and the worst ones to affect: a flag was the sole working way to disable it. New `parseTriStateEnv` handles `off|0|false|no` as well as `on|1|true|yes`, and is used only at those two sites. `parseBooleanEnv` keeps its truthy-only contract — the three call sites that read it (`DARIO_STEALTH`, `DARIO_NO_LIVE_CAPTURE`, `DARIO_STRICT_TEMPLATE`) use `||`, where `false` and `undefined` are indistinguishable, and `test/strict-template-flags.mjs` pins that behaviour. An unrecognised value still yields `undefined` at both, so a typo defers to the config file and the default instead of guessing.

- **New [`docs/configuration.md`](docs/configuration.md).** 29 environment variables that appeared in neither the README nor `docs/`: the whole overage-guard set, the request-queue knobs, template fidelity, the pacing axes, and the env forms of flags the README already documents. Grouped by task rather than by flag, because the audience is Docker / Compose / k8s / systemd, where a flag is not available. Also states the precedence order and which variables are not part of the supported surface. `commands.md` remains the per-flag reference and the two cross-link; nothing is documented in both, since two copies of a default is one that goes stale.

- **Corrected four stale self-referential claims in the README.** Per-model `anthropic-beta` counts were opus 9 / sonnet 8 / haiku 6 and are now 10 / 9 / 6 — they moved with 5.4.13's re-bake, which added `afk-mode` to the base, so the line now says the counts track the baked base instead of freezing a number. Source is 23,833 lines across 52 files, not ~22k across 49. `test/` holds 132 files of which 125 run under the parallel runner, not 113. Zero runtime dependencies re-verified and unchanged. Also documented the six drift and audit runners (`drift:wire`, `drift:sdk`, `audit:tui`, `check:overage`, `stress`, `cch:calibrate`) that existed in `package.json` and nowhere else.

## [5.4.13] - 2026-07-26

- **Re-baked the CC template against v2.1.220.** `--check` now reports no drift and exits 0. Three slots moved and the rest are byte-identical: `anthropic_beta` gains `afk-mode-2026-01-31`, the sonnet-5 prompt variant goes 13448 -> 13442, and the base prompt stays at 4759. Baked with the #874 and #875 guards both in the tree, so the capture behind this bundle was provenance-checked by the nonce and the instruction-file detector was armed and silent throughout.

  The base prompt was never the problem. Earlier `--check` runs disagreed on the RAW captured length (7037 / 6799 / 6733 / 6715) which read like an unstable prompt; eight consecutive captures then came back byte-identical at raw 6715, scrubbed 4759. The raw movement is `# gitStatus` — branch, modified files and recent commits — which is exactly what the scrub exists to remove. Scrubbed output has matched the bundle all along.

  `afk-mode-2026-01-31` genuinely flaps: absent when #869 re-baked at 04:51Z, present, absent, then present in 8/8 samples — four state changes in eleven hours. It is NOT being suppressed the way #484 suppressed the model-conditional betas, and the distinction matters: those are flags dario itself appends per-request, so comparing them against a base that never carried them is a false positive we created. This one CC sends, so it is real wire shape. `betaForModel`'s own contract says its presence is a property of the loaded template and the refresh keeps it current, the runtime already absorbs the Max-5x rejection through `unavailableBetas` at one 400 per account, and removing a beta can never provoke a 400. Expect the drift gate to fire on that slot again when the flag flips — that is the detector working, not the host-path ping-pong #865 fixed.

## [5.4.12] - 2026-07-26

- **The capture now proves the request came from the CC child it spawned.** `runCapture` accepted the first request whose URL merely contained `/v1/messages`, with nothing tying it to the child — the ephemeral port was the whole of the defence, and once a foreign request was captured nothing downstream could tell it from the child's (dario#872). `ANTHROPIC_BASE_URL` now carries a per-capture nonce and the MITM only accepts a path with that nonce as its prefix; anything else 404s, and a `/v1/messages` without it logs rather than passing unnoticed. Fails closed — no nonce, no capture, and the bake exits non-zero.

  The nonce rides in the URL rather than in `ANTHROPIC_API_KEY`, which #872 had proposed. Measured first: CC honours a path segment in `ANTHROPIC_BASE_URL` (it requests `/<nonce>/v1/messages?beta=true`, probing `/<nonce>/api/hello` first), and on a subscription install it authenticates with `authorization: Bearer` and sends no `x-api-key` at all — so a key-borne nonce would do nothing there while changing the auth path for API-key installs. Changing what the child authenticates with is the one thing a fingerprint capture must not do. Verified with a real `--check`: all four prompts captured through the nonce path (base 5038, fable 9205, opus-5 8093, sonnet-5 13442).

  The third guard #872 listed, a structural anchor assertion, is redundant rather than deferred: `extractTemplate` already requires two system blocks, a non-empty identity and prompt, and at least one non-`mcp__` tool, and the nonce makes wholesale substitution unreachable — a request that is not ours is never captured at all.

## [5.4.11] - 2026-07-26

- **A bake can no longer ship instruction-file prose that the section strip missed.** `scrubText` already removes CC's host-context sections and `findUserPathHits` already flags any that survive, but both read the same heading list — so a heading CC renames or reshapes strips nothing and flags nothing, and once paths are scrubbed the leftover prose carries no user path for the other detectors to catch. That is two silent failures stacked, and it is the shape of what dario#872 saw: one capture in six came back carrying another session's instruction text. `findUserPathHits` now also matches the wrapper prose itself — the `Codebase and user instructions are shown below` and `IMPORTANT: These instructions OVERRIDE` sentences, the `Contents of <path>.md` line, the private-instruction and auto-memory annotations — so the heading no longer has to be intact for the leak to be caught. Both existing gates pick it up for free: the bake fails hard on the serialized template and `check-cc-drift` fails the release.

  Marker selection was empirical, not guesswork. Bare `CLAUDE.md` and `system-reminder` are deliberately NOT markers — CC's own system prompt mentions both (2 hits) and its tool descriptions mention them again (3 and 5), so either would have failed every bake from the first run. `test/context-bleed.mjs` pins that, asserts every baked slot is clean, and asserts the renamed-heading case that the heading detector provably misses.

  Not wired into `extractTemplate`, on purpose: that function also serves the live-capture path, and the live fingerprint keeps host context deliberately — it exists to replay the operator's own CC install faithfully. Only the bake publishes, so only the bake gates. Verified against a real `--check` run on a machine that has both a user-level and a project-level CLAUDE.md: the guard stays silent, because CC delivers instruction files in `messages` and the bake only keeps `system`.

## [5.4.10] - 2026-07-26

- **The TUI audit harness now lives in the repo** as `tools/tui-audit`, run with `npm run audit:tui`. It drives the real `startTuiApp()` through a fake TTY against a local stub proxy — real sockets, real SSE, real raw-mode key parsing, real tab mount/unmount — and audits every frame the app actually writes for row width, frame height and SGR balance, across twelve geometries from 200×50 down to 24×8. The stub serves every endpoint `ProxyClient` calls, on port 39456 so it can never collide with a real `dario proxy`. Navigation keys only, so a run can't write config or POST `/admin/resume`.

  This is deliberately not part of `npm test` — it takes ~25s and needs a build. `test/` keeps the fast pure-render assertions; this catches what only appears when the whole loop runs against moving data.

- **The Analytics title row overflowed a very narrow terminal** — ` Analytics  — last 60 min` is 25 characters against 24 columns. It's a `required` panel, so the row budget never clips it, and it had no `truncate` of its own. Found by the harness on its first in-repo run.

  Worth recording why `test/tui-frame.mjs` missed it despite sweeping to 24×6: at six rows the body budget is one row, so the frame clamp swaps the title for the `… more rows` note before its width can be measured. At 24×8 there's room for the title to render — and overflow. `test/tui-budget.mjs` now checks Analytics at 24/28/32/40 columns by 8 rows, so CI covers it without needing the harness.

## [5.4.9] - 2026-07-26

- **Every tab now spends its own row budget instead of being clipped from the bottom.** 5.4.7 stopped the app writing frames taller than the terminal, but that fix is a floor: `renderTui` clips whatever sorts *last*. On Status that was the Overage-guard panel — so the one tab that tells you the proxy has HALTED hid the halt, the cause, the auto-resume countdown and the resume instructions, on a default 80×24 terminal. Closes #868.

- **New `src/tui/panels.ts`.** A panel declares its full `lines`, an optional shorter `collapsed` form, a `priority`, and whether it is `required`. `fitPanels` degrades least-important-first — collapse everything that offers a shorter form, then drop what isn't required — and preserves *display* order, since users navigate by position and reordering panels under pressure would be its own surprise.

- **Status** keeps Proxy and, when halted, Overage-guard; Models collapses to a count (`5 advertised`) then drops, and Config collapses to one row. HALTED and the resume path survive at every budget from 40 rows down to 14.

- **Analytics** keeps the rate-limit gauges and the overage row — the "investigate immediately" signal — and collapses the per-model breakdown and billing buckets to summaries. It was a fixed 28 rows against a 19-row body budget.

- **Hits** reserved 11 rows of chrome while rendering up to 15: the pinned halt banner was missing from the arithmetic entirely, and the detail pane is 8 rows, not the 9 reserved. The reservation is now derived from what the render actually emits, and on a terminal too short for both, the detail pane yields to the request list rather than the other way round.

- **Backends** had no budget at all and pushed unbounded rows — a 70-wide column header and data rows interpolating `baseUrl`. Rows are bounded at the push site, the list windows to the available height, and a truncated list says how many backends are hidden.

- **The overage gauge was mislabelled `Overa…`.** Its label column was 6 characters — narrower than the word "Overage" — so `pad` truncated it and left it flush against its bar. The gauge rows (5h / 7d / Overage) now share an 8-wide label column, so the row that means "investigate immediately" reads unambiguously.

- **Two footers were unbounded** (`Updated <ago>…` on Analytics, `Last refresh: <ago>…` on Status). They had been invisible because an over-long body was clipped before reaching them; now that the tabs fit and reserve their footers, they render — and are bounded.

- **Tests:** new `test/tui-budget.mjs` (79 assertions) covers `fitPanels` directly — collapse-before-drop, required panels surviving at the lowest priority, display order preserved — then asserts per tab that the body fits AND that the rows worth looking at survive: HALTED and the resume path on Status, the overage row on Analytics, the halt banner on Hits, width and height on Backends. Each of the four tabs was reverted individually and confirmed to fail (status 5, analytics 9, hits 12, backends 14 assertions). `test/tui-frame.mjs` gains an assertion that 80×24 no longer needs the frame clamp at all.

## [5.4.8] - 2026-07-26

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [5.4.7] - 2026-07-26

Found by driving the real `startTuiApp()` through a fake TTY against a local stub proxy — real sockets, real SSE, real raw-mode key parsing — and auditing every frame the app actually wrote, across six tabs and twelve terminal geometries.

- **The Analytics tab crashed the TUI on a narrow terminal.** Bar widths are derived as (terminal width − label columns), which goes negative below a certain size; `String.repeat()` throws `RangeError` on a negative count, and the throw propagated out of `App.redraw` instead of degrading. **Analytics threw at every width ≤ 31 columns.** `progressBar` now floors the width at 0 (and tolerates a non-finite value), so a too-narrow bar collapses to empty and the row around it still renders.

- **Three tabs rendered taller than the terminal, at the default 80×24.** Measured with data loaded: Status 27 rows, Analytics 28, Hits 27 — against 24. Because `App.redraw` writes the frame from row 1 of the alt-screen with no scrollback, the overflow scrolled off the *top*: the header, the tab strip, the rule and the panel title. The tab strip is the one row telling you which tab you're on, so the overflow cost exactly the wrong four rows. `renderTui` now clips the body to its budget, keeps the header/tab strip/footer pinned, and marks the clip with a `… N more rows` note so the loss is visible rather than silent. A final slice to `rows` backstops it unconditionally.

  This is a floor, not a substitute for a tab sizing its own content — `status.ts`, `analytics.ts` and `backends.ts` still contain no reference to their row budget, so what they drop is an accident of ordering. Per-tab budgeting is worth doing separately.

- **The Accounts tab pushed unbounded rows.** Its column header measured 68, and the disk-fallback branch interpolates `~/.dario/accounts/<alias>.json` — unbounded by alias length. Rows are now bounded at the push site rather than per call site; hand-auditing 15 separate pushes is how this got missed while the neighbouring Hits tab was being fixed.

- **The header bar never shrank.** `renderHeader` clamps its dash filler at 0 but still emitted both ends full-length, so it overflowed below roughly 46 columns — a threshold that moves with the version string and proxy URL. It now drops the status (the proxy URL, also on the Status tab) before clipping the brand.

- **The halt banner said "detected 4m ago ago."** `formatAgo()` already ends in "ago" and the template appended a second one.

- **Tests:** new `test/tui-frame.mjs` (200 assertions) asserts the frame-level invariants the tabs individually don't guarantee — no frame taller than the terminal and no row wider than it, for all six tabs across twelve geometries down to 24×6; that the header, tab strip and footer survive at the sizes that used to overflow; that clipping is announced when it happens and absent when it doesn't; that `progressBar` degrades at negative and non-finite inputs; and that Analytics renders at every width from 20 to 40. `renderTui` is exported for this. Each of the five fixes was reverted individually and confirmed to fail.

## [5.4.6] - 2026-07-25

- **The bake is host-portable again — the rebake ping-pong is fixed at the root.** A Windows bake and a Linux CI bake produced system prompts differing by exactly 22 bytes, so each reported the other as drift and re-baked indefinitely (#854 -> auto-rebake #860, three hours apart). Isolated by diffing the two committed bundles: the sole difference was the scrubbed memory-directory path. The identity rules masked the username and project slug correctly, but preserved the host's path SHAPE — `C:\Users\user\.claude\projects\C--Users-user-project\memory\` (60 bytes) against `/root/.claude/projects/project/memory/` (38) for the same logical path, once in the base prompt and once in the fable variant. `computeDrift` was right to call that a byte difference; the bug was that it existed at all. `scrubText` now canonicalizes every `~/.claude/projects/...` path — Windows, macOS, Linux and `/root` alike, trailing separators included — to a single placeholder, so a bundle is byte-identical wherever it was produced. Same class as #856, which stopped replaying the bake host's OS/arch onto every request. Re-baked here, so the committed bundle is already canonical: base 4759, fable 9205, opus-5 8093, sonnet-5 13442; `capture-and-bake --check` exits 0.

## [5.4.5] - 2026-07-25

- **The Hits tab pushed its chrome rows with no width bound.** Data rows were already truncated to `w - 2` and the detail pane is bounded by `renderKvRow`, but the title, column header, empty-state copy, scroll hint and halt banner were not — so they wrapped onto a second physical line. `renderTui` measures body height with `body.split('\n').length` (`tui-app.ts:282`), a logical count blind to wrapping, and `App.redraw` writes after a bare `clearScreen` with the cursor at home, so each surplus physical row pushed the head of the panel off the top of the alt-screen. Same mechanism as the Config overflow fixed in 5.4.3.

- **Measured across columns 30–160:** the halt banner was 105 and 106 wide, the SSE-error hint 106 (its upstream error text is unbounded entirely), the empty-state copy 67, the column header a fixed 56, and the no-selection hint 41.

- **The halt banner was the one that mattered.** It is pinned visible while scrolling (#288) and its width scales with the account and model strings, so it wrapped on a standard 80-column terminal every time it appeared — precisely when the user needs to read it. Rather than clip it, both lines are reflowed most-actionable-first and now measure **78 and 52** at 80 columns: claim, time, short model and account on the first; the resume path (`R` / `dario resume`) and auto-resume countdown on the second. The account sits last so a narrow terminal clips the least-critical field, and the resume instructions fit outright.

- **The column header now truncates to `w - 2`**, the same budget the data rows use, so the columns stay aligned instead of the header running two characters wider than the rows beneath it.

- **Tests:** `test/tui-tabs.mjs` sweeps all six Hits states — connecting, waiting, SSE error, populated, halted, no-selection — across columns 30–160 and asserts no row exceeds `cols`, plus that the halt banner fits 80 *without* being clipped to get there. Confirmed to fail 8 assertions against the pre-fix build and pass after.

- Closes #862.

## [5.4.4] - 2026-07-25

- **`truncate()` dropped the closing code of any style span it cut through.** The walk stopped the moment it had emitted `maxWidth` visible characters and returned immediately, so every escape sequence past the cut point was discarded — including the `\x1b[22m` / `\x1b[39m` that `dim()` and `fg()` append. A clipped span left its attribute switched on.

- **The leak escaped the line, and the frame.** `App.redraw` writes `clearScreen + frame`, and `\x1b[2J\x1b[H` does not reset SGR; `renderFooter` ends on plain text, so nothing closed the attribute before the frame did. The dim carried into the *next* frame's header and tab strip, clearing only at the `dim('─')` separator on row 3 — and every frame re-leaked it.

- **Surfaced by the Config viewport fix (#861).** That change made Config rows `truncate(… + dim(hint), w)`; at 80 columns the value column clamps to 16, leaving hints 32 characters, so 7 of the 14 clip on a default-width terminal. The underlying bug predates it — `renderFooter` already leaked cyan at 11 widths between 4 and 60. `hits.ts` was checked across columns 20–160 and is unaffected: its cut always lands clear of the colored status column.

- **Fixed by replaying the clipped remainder's own SGR codes**, not by appending a blanket reset. `config.ts` wraps the truncated row in `inverse()`, and an inner `\x1b[0m` would end the highlight before the row's trailing padding, dropping it off the right edge of the selected row. Openers whose content was clipped arrive paired with their closers, so they render as a no-op.

- **Tests:** `test/tui-tabs.mjs` gains an SGR-balance pass — a control assertion so the checker cannot pass vacuously, direct `truncate()` cuts at six widths, the `inverse()`-preservation case that rules out the reset, a Config sweep over six geometries with a full selection walk, and a `renderFooter` width sweep. Confirmed to fail 8 assertions against the pre-fix build (134 leaking Config lines at 80×24, 11 leaking footer widths) and pass after.

## [5.4.3] - 2026-07-25

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [5.4.2] - 2026-07-25

- **The baked template's two tool lists disagreed.** `tool_names` is derived from `tools` in both places that build a template (`scrub-template.ts:50`, `live-fingerprint.ts:757`), so equality is the contract — but `capture-and-bake` merges other-platform and interactive-only tools into `tools` *after* `scrubTemplate()` has already derived the names, and nothing re-synced them. The shipped bundle carried **`tool_names` 30 vs `tools` 33**: `AskUserQuestion`, `EnterPlanMode` and `ExitPlanMode` had full definitions sitting in `tools` while being absent from the inventory a consumer would read. A Linux bake widened it to 27 vs 33, since platform preservation re-adds `Glob` / `Grep` / `PowerShell` too.

- **Fixed at the source and in the artifact.** The bake now re-derives `tool_names` from `scrubbed.tools` after *both* preservation merges, and the shipped `cc-template-data.json` is re-synced to 33/33. Deriving rather than hand-maintaining is the point: this is the **second** time these lists diverged — the earlier "Template tool-list drift from the community tool-mapping PR" entry is the first, where a change updated `tools` and left `tool_names` behind.

- **Now asserted on the real artifact.** `test/template-invariants.mjs` checks the bundled `dist/cc-template-data.json` for both directions (no definition without an inventory entry, no entry without a definition) plus equal length. Confirmed to fail against the pre-fix bundle and pass after, so it genuinely pins the invariant rather than restating it.

- Found by the fleet code reviewer on the auto-rebake PR #857, which is where the widened 27-vs-33 form first surfaced.

## [5.4.1] - 2026-07-25

- **The bundled template made every host announce the BAKE machine's platform.** `header_values` captured `x-stainless-os` / `x-stainless-arch`, and the proxy's overlay applied them on top of the values it had just computed correctly for the running process — so the captured value won. The bundle had been baked on Windows for several releases (#820/#828/#840/#849/#851), which meant the Linux production box sent `x-stainless-os: Windows` on every upstream call. For a proxy whose entire purpose is wire fidelity, the fallback template was itself the tell.

- **It also drove a rebake ping-pong.** `cc-drift-template-watch` captures live on the Linux runner every 30 min and diffs against the bundle, so a Windows-baked bundle read as permanent, unclearable drift — it auto-rebaked to Linux (#852), and the next bake from a Windows machine (#854) would have flipped it straight back. Neither side was wrong; the two keys simply have no business being baked.

- **Fixed on both sides.** `extractStaticHeaderValues` no longer stores the two keys, so new captures are clean; the overlay (now `overlayTemplateHeaderValues`, extracted as a pure function in `cc-template.ts`) refuses to replay them, so every already-baked template and warm cache self-heals without waiting for a re-bake — the same belt-and-braces shape used for the `x-api-key` capture artifact in v3.19.2. The two keys are stripped from the shipped bundle here too, so the watch converges immediately instead of needing one more rebake to settle.

- `header_order` still lists both keys: the *order* CC emits headers in is wire shape and is not host-specific. Only the captured *values* are dropped — the proxy sets them per-process, as it always did.

- **Tests:** new `test/template-header-overlay.mjs` (13 assertions) covers the self-healing path — a Windows-baked bundle against a Linux runtime, an arm64 mac against an x64-baked bundle, case-insensitive key matching, the `x-api-key` regression, and degenerate inputs. `test/live-fingerprint.mjs` gains 5 assertions pinning that the two host keys are excluded from capture *and* that the CC-determined stainless keys (`lang`, `runtime`, `runtime-version`) are still captured, so the fix cannot silently over-reach.
## [5.4.0] - 2026-07-25

- **Per-model system prompts: Opus 5 and Sonnet 5 were getting the wrong one.** CC ships several models a materially different system prompt than the shared base, but `systemPromptForModel()` branched on `fable` alone — so Opus 5 and Sonnet 5 requests carried the opus-4-8 base. Measured on CC 2.1.220 with two byte-identical passes each (raw chars): base 6664, opus-5 9990, sonnet-5 28156, fable-5 11084. The bake now captures a variant per model into a `system_prompt_variants` map (scrubbed: fable 9222, opus-5 8110, sonnet-5 13442) and the selector routes each family to its own.

- **A live capture silently wiped the baked variants.** `loadTemplate()` returned EITHER the live cache OR the bundle, and a live capture is one `claude --print` on one model, so it can never carry variants. A fresh cache therefore reverted every model-specific prompt to the base — making the baked fable variant inert on exactly the machines that have CC installed. Verified before the fix: with a fresh cache present, `CC_SYSTEM_PROMPT_FABLE === CC_SYSTEM_PROMPT`. Variants are now carried forward from the bundle, and a variant the live template already has still wins, so a future per-model live capture supersedes the bake with no further change.

- **The captured base was machine-specific.** An unpinned `claude --print` uses whichever model the user set as their CC default, so the "shared base" varied per box — this one defaults to Opus 5, whose prompt is ~50% larger than opus-4-8's (10006 vs 6764 chars captured). The runtime capture now pins the same `TEMPLATE_BASE_MODEL` the bake has always pinned, and both import the one constant so they cannot drift apart.

## [5.3.2] - 2026-07-25

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [5.3.1] - 2026-07-25

- **Template re-bake — CC opted into `afk-mode-2026-01-31`.** A live `capture-and-bake --check` against CC v2.1.220 exited 2 (real shape drift): the flag is on again, and the fable system-prompt variant grew 9200 -> 9222 chars. Re-baked; `--check` now exits 0. This is the same-binary remote-config drift class the checker exists for — CI reported zero drift on the v5.2.21 label refresh earlier the same day, so the flip happened between those two runs.

- **Opus 5 carries `fallback-credit-2026-06-01`; dario was omitting it.** v5.3.0 asserted Opus 5 keeps the unchanged opus base beta set. Live capture disproves it: `claude-opus-5` carries fallback-credit in the same slot as `claude-fable-5` (before afk-mode), while opus-4-8 and sonnet-5 do not — it tracks the two models whose classifiers can refuse and route to a fallback. `betaForModel` now applies the fable transform to opus-5, and the golden matrix asserts the two sets are byte-identical so an upstream split has to break the test.

- **The wire-drift runner never probed the flagship.** `check-wire-drift.mjs` covered opus-4-8 / sonnet-5 / haiku / fable but not `claude-opus-5`, which is why the beta omission above shipped unseen. Added; the runner now reports drift-free across all five with the fix in place.

- **Live E2E now exercises the models the shortcuts resolve to.** `test/e2e.mjs`'s client-system obedience probes ran on opus-4-8 and sonnet-4-6; they now run on `claude-opus-5` and `claude-sonnet-5`. 17/17 green live, plus a 21-id sweep through a real proxy.

## [5.3.0] - 2026-07-25

- **Claude Opus 5.** `claude-opus-5` (and `claude-opus-5[1m]`) is what the `opus` / `opus1m` shortcuts now resolve to, and it heads the opus line in the baked `/v1/models` fallback. Autodetection picks the id up from `api.anthropic.com/v1/models` with no release needed; this covers the cold-start and offline path, plus the pins that autodetection doesn't reach: `doctor --usage` and `--obedience` probe the opus family on Opus 5, and the burn-rate estimate prices it at $5/$25 per 1M (cache read $0.50, write $6.25 — the Opus 4.8 rate, no long-context premium). The per-model `anthropic-beta` set is opus-shaped and unchanged, and adaptive thinking was already gated in by the `opus-5+` rule, so no request-shape change was needed. Pin the previous flagship with the new `opus48` alias, alongside `opus47` / `opus46`.

## [5.2.21] - 2026-07-25

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.220` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.220 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.2.20] - 2026-07-25

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.219` → `2.1.220` for CC v2.1.220. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.2.19] - 2026-07-24

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.218` → `2.1.219` for CC v2.1.219. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.2.18] - 2026-07-23

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.218` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.218 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.2.17] - 2026-07-22

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.217` → `2.1.218` for CC v2.1.218. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.2.16] - 2026-07-21

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.216` → `2.1.217` for CC v2.1.217. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.2.15] - 2026-07-21

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.216` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.216 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.2.14] - 2026-07-20

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.215` → `2.1.216` for CC v2.1.216. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.2.13] - 2026-07-19

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.215` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.215 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.2.12] - 2026-07-19

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.214` → `2.1.215` for CC v2.1.215. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.2.11] - 2026-07-18

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [5.2.10] - 2026-07-18

- **Fix: a container recreate could clobber a freshly-refreshed pool token, causing a fleet-wide auth outage (#805).** `resyncLoginFromCredentialsIfStale` overwrote the pool's `login` account from `credentials.json` on *any* token divergence, assuming the legacy file was always the newer source (#235's single-account case). In pool mode the reverse happens — the pool's own refresh loop advances `accounts/login.json` while `credentials.json` stays frozen — so a recreate replaced the live pool token with the stale legacy one, whose refresh token Anthropic had already rotated → `invalid_grant` on every startup → every request 503s until a manual re-auth. The resync now reconciles by freshness: it only overwrites when `credentials.json` is newer-or-equal, and leaves a strictly-newer pool token untouched (`creds-stale`).

## [5.2.9] - 2026-07-18

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.214` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.214 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [5.2.8] - 2026-07-18

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.212` → `2.1.214` for CC v2.1.214. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
- **Session stickiness TTL is now idle-based, not age-based.** A conversation's account binding is reaped 6h after its *last* turn rather than 6h after its first, and every sticky hit refreshes the timer. Previously a session running continuously past the 6h mark was force-rebound to a possibly-different account mid-conversation, throwing away its warm Anthropic prompt cache — the exact thrash stickiness exists to prevent, and it landed hardest on the long agent sessions that benefit from stickiness most. Genuinely idle conversations are still reaped on the same 6h horizon (now measured from their final turn), and the sticky size-cap evicts least-recently-*used* instead of least-recently-*created*.
- **`/health` and `dario doctor` now surface live session-tracking counts.** Internal `/health` callers (loopback / authenticated — never the public Cloudflare tunnel) get a `sessions` field: `{mode:"single", active:N}` for the session-id registry or `{mode:"pool", stickyBindings:N}` for conversation→account bindings. `dario doctor` prints the same as a `Sessions` line when a proxy is running. Both reap lazily by design (no background sweeper — that would be an observable fingerprint a real client doesn't have), so the raw in-memory count also confirms cleanup is keeping up.

## [5.2.7] - 2026-07-17

- **OAuth token persistence** — refreshed tokens are now durably written back to disk (`credentials.json` + pool account files, atomic write) instead of living only in memory; current tokens are also flushed on SIGTERM, and startup now refreshes an expired-but-refreshable token instead of marking the account expired. Fixes the class of outage where any container recreate after >8h of uptime loaded a rotated-away refresh token. (#790, #791)

## [5.2.6] - 2026-07-17

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.211` → `2.1.212` for CC v2.1.212. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.212` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.212 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.

## [5.2.5] - 2026-07-16

### Added

- **`DARIO_CACHE_TTL_1H=1` — opt-in 1-hour prompt-cache TTL (#678).** For a
  subscription client that can't emit the 1-hour cache stamp itself (an
  SDK/agent harness that only sends the bare 5-minute `cache_control`), this
  forces `ttl:"1h"` on every breakpoint and adds the enabling
  `extended-cache-ttl-2025-04-11` beta so Anthropic honors it — measured
  end-to-end: a prefix that rebuilds after a 6-minute gap on 5m
  (`cache_read=0`) reads warm on 1h (`cache_read=9038`). Deliberate override of
  the default mirror behavior: 1-hour cache *writes* bill ~2× the 5-minute
  rate, so it only wins when idle gaps routinely exceed 5 minutes; on rapid
  back-to-back turns it costs more. `DARIO_CACHE_TTL_5M=1` forces the opposite
  and wins if both are set. Logging/mirroring behavior for clients that already
  send their own stamps is unchanged. Documented in `docs/faq.md`.

## [5.2.4] - 2026-07-16

- **Template label refresh** — bundled `_version`, `_supportedMaxTested`, and the `user-agent` header bumped `2.1.210` → `2.1.211` to track `@anthropic-ai/claude-code@latest`. `cc-drift-template-watch` ran `capture-and-bake --check` against live CC v2.1.211 and found **zero wire-shape drift** vs the bundle, so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Clears the `sdk-drift` early-warning signal (#772).

## [5.2.3] - 2026-07-16

### Added

- **Per-request cache accounting in verbose logs (#678).** `-v` / `-vv` now
  prints a `usage:` line next to each `billing:` line —
  `in=… out=… cache_read=… cache_create=… (N% of prompt from cache)` — for
  both streaming and non-streaming responses. dario already parsed these
  tokens into `/analytics` and `--log-file` but never to the console, so a
  plain verbose capture couldn't show whether a repeated prompt was served
  from cache or re-billed. The cache-read share makes cache-TTL / cold-start
  burn self-diagnosing from the terminal instead of requiring a log-file run.
  No wire or billing behavior changes — logging only.

## [5.2.2] - 2026-07-15

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.210` → `2.1.211` for CC v2.1.211. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.2.1] - 2026-07-15

### Changed

- **CC v2.1.210 drift catch-up.** `SUPPORTED_CC_RANGE.maxTested` `2.1.209` →
  `2.1.210` (#759), and the bundled template's `_version` /
  `_supportedMaxTested` / `user-agent` labels bumped to `2.1.210` (#760).
  cc-drift-template-watch captured live CC v2.1.210 and found **zero wire-shape
  drift** vs the bundle, so this is a label + range refresh, not a re-capture
  (`_captured` unchanged). Clears the doctor range WARN and the sdk-drift signal
  for 2.1.210 installs.

## [5.2.0] - 2026-07-15

### Fixed

- **`/model` switch mid-session no longer 400s (dario#744).** A mid-session
  model switch makes CC (v2.1.209, `mid-conversation-system`) inject a
  standalone `role:"system"` turn whose entire content is a
  `<system-reminder>` block. The orchestration scrub emptied that block, the
  dario#54 filter dropped it, and the message went upstream as `content: []` —
  rejected with `messages.N: system content must contain at least one block`.
  `sanitizeMessages` now drops a message whose content emptied out entirely
  (array or string form): it carried nothing but orchestration tags, so
  removing it is the block filter's own decision applied one level up.
  Reproduced against the published 5.0.0 artifact and pinned by tests.

- **Client cache TTL is now mirrored, not overwritten (dario#678).** Real CC on
  included subscription usage sends `ttl:'1h'` on every cache breakpoint plus
  `extended-cache-ttl-2025-04-11` in `anthropic-beta`, and itself falls back to
  bare 5m stamps in overage (verified by loopback capture of CC v2.1.209 under
  subscription OAuth). dario deleted those stamps and re-placed bare 5m ones,
  and stripped the beta as "requires Extra Usage" (stale — the 1h TTL is
  included on subscription per the prompt-caching docs), so every proxied
  subscription session ran a 5m cache: any >5-minute pause re-paid cache
  creation on the full prefix. dario now derives the request's cache control
  from the client's own stamps (`effectiveCacheControl`) — mirrored only when
  the client also sent the enabling beta, exactly the pair real CC produces —
  and forwards `extended-cache-ttl-*`. Clients that stamp nothing are
  unchanged. Escape hatch: `DARIO_CACHE_TTL_5M=1` restores the old behavior.

### Changed

- **Template rebake** — re-captured `src/cc-template-data.json` after
  cc-drift-template-watch detected wire-fingerprint drift against a live CC
  capture (#756). Merged 15 minutes after the v5.1.1 auto-release fired, so it
  ships here rather than in 5.1.1 as originally listed.

## [5.1.1] - 2026-07-14

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.207` → `2.1.209` for CC v2.1.209. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [5.1.0] - 2026-07-13

Two new opt-in proxy flags for the "run any model in Claude Code" use case, plus a dead-refresh-token diagnosability fix. No breaking changes; all defaults unchanged.

### Added

- **`--fast-model=MODEL`.** Under a forced `--model`, route Haiku-tier (Claude Code sub-agent / Explore-Task) requests to a cheaper model while the main conversation stays on `--model`. Without it, a forced frontier model silently upgraded the cheap sub-agent turns too, multiplying cost on every fan-out. Opt-in; unset leaves behavior exactly as before. Adds a pure `selectModelOverride()` helper. (#743)
- **`--no-claude-auth`.** Don't load or refresh the Claude OAuth pool — for OpenAI-only proxies (e.g. `--model=openai:gpt-5.6-sol`). Stops dario rotating the single-use Claude refresh token out from under an interactive Claude Code using the same account on the same machine. The refresh timer becomes a no-op, Claude-bound requests get a clean unauthenticated error, and OpenAI-compatible backends (their own key) are unaffected. Adds a pure `requiresClaudeLogin()` startup-gate helper. (#746)

### Fixed

- **A dead refresh token now fails loud and immediately.** A revoked, expired, or rotated-out refresh token comes back as HTTP 400 `invalid_grant`; previously only 401/403 were treated as terminal, so `invalid_grant` burned three doomed retries and then a vague error, while `getStatus()` kept reporting healthy for the failure-threshold window and every non-Haiku call 401'd behind a green healthcheck. Now classified as terminal via a pure `isTerminalRefreshFailure()` — fail fast with a `dario login` prompt, and `/status`, `/health`, and `dario doctor` report `broken` immediately. (#745)

### Dependencies

- Dev-dependency bumps via Dependabot. (#739, #741)

## [5.0.1] - 2026-07-12

Supply-chain hardening release — no runtime behavior changes. This is also the first release published tokenless (npm OIDC trusted publishing) and the first to ship attested artifacts.

### Security

- **Attested release artifacts.** Every release now attaches the exact npm tarball plus a keyless Sigstore provenance bundle (`<tarball>.sigstore.json`, via `actions/attest-build-provenance`) to the GitHub release (#730). Verify with `gh attestation verify --owner askalf <tarball>`.
- **Continuous fuzzing.** ClusterFuzzLite (Jazzer.js) fuzzes the wire boundaries weekly and on demand: the OpenAI-compat SSE stream translator, the upstream-rejection parsers, and the cch stamp algorithm (#728).
- **Job-level workflow token scopes.** All write-scoped workflows now declare read-only top-level permissions with per-job writes, and registry metadata fetches no longer pipe downloads into an interpreter (#727).
- **Pinned build inputs.** Docker base images are digest-pinned; the fuzz toolchain is exact-version-pinned (#727, #729).
- **Fork-safe auto-merge.** The bot auto-merge gate now also requires the PR to originate from this repository, closing a spoofable branch-name check (#726).

## [5.0.0] - 2026-07-11

**Breaking simplification.** v5 makes the codebase smaller and clearer while changing dario's fundamental shape — two removals, no feature pile-on. The account pool becomes the one credential model (a plain `dario login` is a pool of one), and the deprecated shim transport is deleted. One request path, one credential model, a real breaking change. See [`MIGRATION.md`](./MIGRATION.md) for the v4 → v5 upgrade (zero-effort for solo `dario login` + `dario proxy` users). Tracking issue: [#701](https://github.com/askalf/dario/issues/701).

### Changed — pool-as-primitive: the account pool is the one credential model (v5.0 breaking; #701)

The `pool ? … : single-account` fork is gone from `src/proxy.ts`. A plain `dario login` is now a pool of one under the reserved `login` alias, and a pool of many is the same request path with more members — one selection path, one rate-limit-recording path, one 429/auth-failover path, one analytics-keying path.

- **Always-pool startup.** `startProxy` back-fills the login credentials into `accounts/login.json` unconditionally (was: only on first `dario accounts add` or under admin mode) and always constructs an `AccountPool`. The `pool === null` sentinel and `shouldUsePool()` are removed. The self-heal-on-expired-token path (gap #1) is preserved: an empty pool with a dead-but-refreshable `dario login` token still refreshes and back-fills rather than exiting.
- **`dario login` materializes the pool of one** on each success path, so `dario doctor` / `dario config` / `dario accounts list` / the startup banner report **"pool of 1"** uniformly instead of a separate "single-account mode." `~/.dario/credentials.json` is untouched — the back-fill is copy-only.
- **`ACCOUNT_KEY_SINGLE` (`__default__`) retired.** Its only surviving fallback is upstream-api-key mode (the one path with no pool account), renamed `ACCOUNT_KEY_APIKEY`.
- **Session-id rotation is now the one mechanism** (`src/session-rotation.ts`). `SessionRegistry.getOrCreate` takes an `accountKey` partition and an optional `seedId`; each account's outbound session id rotates on its own idle/jitter/max-age timer, seeded with the account's minted `identity.sessionId` so the first request stays byte-identical to pre-v5. A pool of one rotates exactly as the old single-account path did (`--session-*` knobs unchanged); multi-account pools gain per-account idle rotation (closer to real CC; sticky cache locality unaffected). The pool's `identity.sessionId` seeds the registry rather than being read directly on the wire.
- **Config schema unchanged.** No `DarioConfig` keys added or removed; v4 `config.json` loads as-is.
- Tests: `pool-activation.mjs` deleted (the `shouldUsePool` contract is gone); `session-rotation.mjs` updated to the new signature with added account-partition + seed coverage; `doctor-identity-drift.mjs` reworded off "single-account mode." Full suite green.
- `MIGRATION.md` gains the pool-as-primitive + config-schema section; `docs/multi-account-pool.md` reframed off the activation-threshold model.

### Removed — shim mode (v5.0 breaking; #701)

`dario shim`, `src/shim/` (`host.ts`, `runtime.cjs`), and the shim test files are deleted. Shim was deprecated in v4.2 with removal scheduled for v5.x — the empirical case is unchanged from that entry: it normalized only 3 of the 8 wire-shape axes the billing classifier inspects, and on the 1-block system shape `claude -p` / Agent-SDK emit it fell back to total passthrough. Proxy mode rebuilds every request to CC's canonical shape and is strictly better for every non-CC client.

- `dario shim` still resolves as a command but prints a proxy-mode pointer and exits 1 (a non-migrated script fails loud, not silently). The `DARIO_SHIM_NO_DEPRECATION_WARNING` env var is inert — there's no banner left to suppress.
- `--priority=<level>` (the RDP scheduling-class knob) went with the child dario used to spawn; `docs/faq.md` now points at the OS equivalents (`start /belownormal`, `PriorityClass`, Process Lasso).
- Build no longer copies `dist/shim/`. Comments in `proxy.ts`, `cc-template.ts`, `live-fingerprint.ts`, and `runtime-fingerprint.ts` that described shim as a co-transport are updated to the proxy-only reality; the `node-only` TLS hint no longer offers shim as a fallback (its test assertion drops with it).
- `MIGRATION.md` gains a v4 → v5 section; README/commands/FAQ drop shim.

## [4.8.154] - 2026-07-11

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [4.8.153] - 2026-07-11

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.206` → `2.1.207` for CC v2.1.207. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.152] - 2026-07-10

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.206` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.206 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.151] - 2026-07-10

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.205` → `2.1.206` for CC v2.1.206. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.150] - 2026-07-09

- **Built-in Explore and Plan sub-agents ride the genuine-CC passthrough (#678, the v4.8.148 residual).** The reporter's forced-sub-agent re-run on v4.8.148 still burned ~3x direct per spawn (+17%/3 and +26%/6 spawns vs +7%/4 direct). Cause: CC's built-in *named* agents don't use the general-purpose agent prompt — Explore opens with "You are a file search specialist for Claude Code…" and Plan with "You are a software architect and planning specialist for Claude Code…" (exact bytes in the CC v2.1.205 bundle; a "read every file in parallel" prompt routes to Explore-type agents) — so neither matched the v4.8.148 opener list and every spawn fell onto the template path (~25KB prompt prepend + template tool rebuild, per request shape per cache window). Both openers are now in `CC_ORIGIN_SYSTEM_OPENERS`; anti-replay posture unchanged (billing block at `system[0]` still required, `startsWith` matching). Remaining known gap, now narrower: **custom agents** (`~/.claude/agents`) carry operator-authored definition text with no stable CC marker — there is no universal appended sentinel (the report-instruction sentence is baked into the general-purpose prompt only), so a durable structural discriminator is a follow-up design decision. `test/cc-passthrough.mjs` +3 checks.

## [4.8.149] - 2026-07-09

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.205` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.205 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.148] - 2026-07-08

- **Sub-agent and auto-mode-classifier requests ride the genuine-CC passthrough (#678 remote re-test).** A single CC session emits more than its main loop, and the v4.8.146 detector only recognized the main-loop identity block — so two whole request classes from a genuine CC client still fell onto the template path (~25KB template prompt prepended to their own system text, tool array rebuilt from template defs, re-billed per request shape per cache window): **sub-agent (Task/Agent tool) turns**, whose `system[1]` is the agent prompt "You are an agent for Claude Code, Anthropic's official CLI for Claude…" (exact bytes in the CC v2.1.205 bundle — neither starts with "You are Claude Code" nor mentions the Agent SDK), and **auto-mode permission-classifier calls**, fired once per gated tool call (including per sub-agent spawn) with a ~106KB "You are a security monitor for autonomous AI coding agents" prompt at `system[1]` (live loopback capture; the released 4.8.147 detector returns `false` on the captured body). This is the #678 reporter's v4.8.147 re-run: +3% local (≈ +2% direct) but **+19% on exactly the run where CC fanned out parallel sub-agents**. The detector now matches a `startsWith` opener list at `system[1]` — main loop, sub-agent, security monitor, plus the Agent SDK variant — with the `x-anthropic-billing-header:` block still required at `system[0]`, so the anti-replay posture for non-CC frameworks replaying billing-tagged bodies is unchanged. Verified against the captured wire bodies: the classifier request flips to passthrough and round-trips byte-faithfully (system verbatim, no tools injected on its tool-less body); a sub-agent-shaped body forwards its agent prompt and reduced tool set verbatim. Known gap: named/custom agents (`~/.claude/agents`, Explore/Plan) carry operator-authored definition text at `system[1]` with no stable CC marker and still ride the template path — follow-up needs a live capture to pin a discriminator. `test/cc-passthrough.mjs` +9 checks; suite 108/108.

## [4.8.147] - 2026-07-08

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.204` → `2.1.205` for CC v2.1.205. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.146] - 2026-07-08

- **Genuine Claude Code clients get byte-faithful passthrough (#678 follow-up).** A real CC request already IS the CC wire shape, but the template pipeline treated it like any non-CC client: dario prepended its ~25KB template prompt to the client's own CC system prompt (re-billed per request shape per cache window — the residual +5%-vs-direct in the #678 re-run), substituted template tool defs for the client's own (schema drift whenever the client's CC version differs from the template's), stripped thinking blocks CC intends to replay, truncated 30KB+ tool_results, scrubbed message content, and round-robin-mangled natives the `--print` template capture never sees (`AskUserQuestion`, plan-mode tools). Detection is two markers together — the `x-anthropic-billing-header:` system block AND CC's identity block ("You are Claude Code…" / the Agent SDK variant) — so a non-CC framework replaying a billing-tagged body stays on the detector path. On match, system blocks, tools, messages, thinking, effort, max_tokens, and top-level key order forward verbatim; dario still owns its billing tag (system[0]), its `metadata.user_id` identity, the anthropic-beta matrix and headers, `[1m]` model normalization, and deterministic cache breakpoints (client stamps stripped, 2 system + 2 conversation re-placed). Outranks the tool-mode flags — those dress up NON-CC clients as CC. Response path skips reverse-mapping (the client's own schemas went out). Live A/B (real API, identical captured CC turns): the passthrough build writes a smaller cold prefix (template-prompt duplication gone) with identical turn-2 cache reads, and the `tool substitution` warn disappears. `test/cc-passthrough.mjs` (44 checks).

- **mcp__-polluted template caches quarantine on load.** 4.8.145 stopped new captures absorbing operator `mcp__*` tools, but a polluted cache written by an older dario stayed on disk (the #678 reporter's doctor still shows "138 tool defs" from an 11h-old capture) — its junk union and inflated Overhead numbers persist until something rewrites it. `readLiveCache` now quarantines any cache whose tools contain an `mcp__*` name (same `.corrupt-<ts>` rename as other rejects) and falls back to the bundled template; the background refresh re-captures clean. `live-fingerprint.mjs` +2.

## [4.8.145] - 2026-07-08

- **Sonnet 5 keeps `mid-conversation-system` in its beta set (CC 2.1.204 drift).** The #667 rule dropped `mid-conversation-system-2026-04-07` from every `sonnet` model — verified on Sonnet 4.6 at CC 2.1.201. The wire-drift runner's live capture against CC 2.1.204 shows `claude-sonnet-5`'s beta set equal to opus's, the flag included, so the drop is now scoped to the sonnet-4 line (`/sonnet-4/`). Caught by the wire-drift CI gate on this PR — the first run after the runner's CC updated to 2.1.204. `beta-matrix.mjs` and `fable-beta.mjs` updated with the per-line split (sonnet-4-6 drops, sonnet-5 keeps).

- **Hotfix: 400 "tools: Tool names must be unique" on MCP-attached CC sessions (#678 regression report).** The live template capture spawns the operator's own CC; on a machine with MCP servers configured, the captured request declares its `mcp__<server>__<tool>` schemas and the template absorbed them (the #678 reporter's doctor showed 138 tool defs — ~111 MCP pollution). Any client-declared MCP tool whose name also sat in the polluted union then went out TWICE on the advertise path — the template def from `availableCC` plus the client's verbatim schema — and upstream rejected the whole request. Three-layer fix: `extractTemplate` refuses `mcp__*` entries at capture time (an all-MCP capture yields no template rather than a junk one), `availableCC` filters `mcp__*` from the union so an already-polluted cache on disk can't duplicate (the reporter's machines are in this state — the fix works without them clearing `~/.dario/cc-template.live.json`), and `dedupeToolsByName` last-line-guards the assembled array so any future duplicate source degrades to first-wins instead of a hard 400. Live-verified end-to-end on a bare Max subscription: a deliberately poisoned live cache + a client declaring the same MCP names reproduces the 400 on v4.8.144 exactly, and the same scenario on this build answers 200 — with turn 2 reading the full 5,763-token prefix from cache and writing only a 14-token delta, confirming the 4.8.142 breakpoint placement against the live API as well. `mcp-tool-passthrough.mjs` +5, `live-fingerprint.mjs` +6; full suite 107/107.

## [4.8.144] - 2026-07-08

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.204` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.204 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.143] - 2026-07-08

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.203` → `2.1.204` for CC v2.1.204. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.142] - 2026-07-08

- **TUI Status tab shows the advertised model catalog.** New `Models` panel sourced live from the proxy's `/v1/models` (the upstream-autodetected catalog with the baked fallback), so the current families — Sonnet 5 and Fable 5 included — are visible at a glance and future models appear without a TUI change. `[1m]` long-context variants fold onto their base id as a `+[1m]` marker instead of doubling the list. Renders nothing when the proxy is unreachable. Core Sonnet 5 / Fable 5 support was audited as part of this release and is current everywhere it lives: baked catalog + autodetection, adaptive-thinking gating (any 5+ major), per-family beta matrix, the Fable system-prompt variant and tool-less guard, and date-modeled Sonnet 5 intro pricing in `/analytics`. `test/tui-tabs.mjs` +10 checks.

- **Effort is client-first now — dario stops clamping the client's effort knob.** `output_config.effort` is a user setting, not a CC-version constant: real CC wires whatever the user's effort knob is tuned to, and every captured value dario ever pinned to ('medium' → 'high' → 'xhigh') was just some install's setting. With `--effort` unset, dario used to replace the client's explicit value with a pinned `'high'` — a real CC session tuned to `xhigh` (or `low`) was silently rewritten on every request. The default now forwards the client's own effort untouched (`ultracode` still normalizes to `xhigh` on the wire) and falls back to `'high'` only when the client sent none (OpenAI-compat clients that can't set effort — the dario#658 rationale for not falling back to `'max'` is unchanged). `--effort=<tier>` remains an explicit operator pin that wins over the client; `--effort=client` is now a compatibility alias for the default. `test/effort-flag.mjs` +8 checks.

- **Cache breakpoints now match a live CC capture — 5m TTL, no tools stamp, last-two-user-message placement (#678).** The 4.8.140 fix made the burn *worse* on the reporter's re-test (remote +8% → +19%) because its premise was wrong: a loopback MITM capture of CC v2.1.203 (`scripts/capture-full-body.mjs` extended to a scripted multi-turn tool fan-out) shows real CC sends plain `{type:'ephemeral'}` — no `ttl` field — on every breakpoint, and 1h cache WRITES bill at 2× base input vs 1.25× for 5m, so in a write-heavy agentic session the 1h stamp raised every write by 60%. `CC_CACHE_CONTROL` is back to plain ephemeral. Two placement divergences from CC, both visible in the same capture, are fixed in `applyCcPromptCaching`: (1) CC sends the tool array **unstamped** — the system breakpoints already cache the tools prefix (render order tools → system → messages), so dario's last-tool stamp was a wire divergence that wasted the fourth breakpoint slot; (2) CC's rolling conversation breakpoint sits on the last **user** message — dario stamped "the last message", so any turn ending in a `role:"system"` injection (agent-type updates etc.) wrote no conversation entry at all and the next request re-paid the entire history. The freed fourth slot now anchors the **previous** user message: Anthropic's cache lookup walks back at most ~20 content blocks from a breakpoint, and one parallel-tool turn (N `tool_use` + N `tool_result` blocks) exceeds that on its own — with only the rolling breakpoint, every fan-out turn missed the prior turn's entry and re-billed the whole conversation at cache-write cost, which is exactly the reporter's "read every file" workload burning ~10× direct CC. The anchor sits where the previous request's rolling breakpoint was, so the lookup hits it positionally with no walk-back. `test/prompt-caching.mjs` rewritten against the captured shape (18 checks).

## [4.8.141] - 2026-07-07

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.202` → `2.1.203` for CC v2.1.203. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.140] - 2026-07-07

- **Cache TTL is 1h now, matching real CC — stops dario draining the Max window far faster than direct CC (#678).** dario stamped the 5-min ephemeral default (`{type:'ephemeral'}`) on all four cache breakpoints, but real CC caches its system blocks for 1h (documented in `live-fingerprint.ts` extractTemplate). So dario's prefix — system + the entire tool array — expired 12× sooner than CC's: any interactive turn past the 5-min window re-created the whole prefix at cache-creation cost while native CC read it warm for up to an hour. On a heavy MCP config (the reporter forwarded 228 `mcp__*` tools) that cold re-create is what burned ~15%/message through dario vs 1–2% direct — nothing to do with the tool count itself (direct CC sends the same tools), only with how long the prefix stays cached. The emitted cache-control is now a single `CC_CACHE_CONTROL = { type: 'ephemeral', ttl: '1h' }` (`src/cc-template.ts`) consumed by both the system blocks and `applyCcPromptCaching`, so the TTL can't silently drift back to 5m. Live-verified on a bare Max subscription (no Extra Usage): the identical request A/B'd through unpatched vs patched dario returns `ephemeral_5m_input_tokens:1117 / ephemeral_1h:0` vs `ephemeral_5m:0 / ephemeral_1h:1112`, both billed `subscription` — Anthropic honors the 1h TTL on subscription OAuth via the beta set CC already sends, so no `extended-cache-ttl` / Extra Usage is involved. `test/prompt-caching.mjs` +4 (all breakpoints carry `ttl:'1h'`; 17/17, full suite 107/107).

## [4.8.139] - 2026-07-07

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.202` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.202 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.138] - 2026-07-06

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.201` → `2.1.202` for CC v2.1.202. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.137] - 2026-07-05

- **`*_overage_included` claims classify as subscription — stops overage-guard halt loops (#672)** — a Max account crossing into its included high-tier overage credit (7d 82%, `7d_oi` bucket 99%) started receiving `representative-claim: seven_day_overage_included` — a healthy, $0, subscription-side response (genuine model echo, `status=allowed_warning`, overage-utilization 0) that dario's halt-on-unknown allow-list (#288) treated as non-subscription billing, 503ing the proxy in 30-minute cooldown loops exactly as the weekly window tightened. `SUBSCRIPTION_CLAIMS` / `billingBucketFromClaim` now recognize `five_hour_overage_included` / `seven_day_overage_included`; the proxy billing log keys its overage-`0%` fallback off `SUBSCRIPTION_CLAIMS` instead of a duplicate list; real paid `overage` (and novel credit-bucket claims) still halt. `analytics-billing-bucket.mjs` +6 checks.
- **notify() no longer crashes the proxy when the toast binary is missing (#672)** — a nonexistent `notify-send`/`osascript`/`powershell.exe` does not throw from `spawn()`; it emits an async `'error'` event on the child, and with no handler attached that uncaught event killed the whole process. In the Docker image (no `notify-send`) every overage-guard event — halt *or* warn — crashed the proxy and cost ~15s of refused connections per event, on top of the guard's own 503s. All three notify spawn sites now route through `spawnFireAndForget()`, which attaches the error handler and keeps the sync-throw guard. `test/notify.mjs` +1 survival check; 107 tests green.

## [4.8.136] - 2026-07-05

- **Platform-scoped CC natives map by the client's declaration, not the proxy host's platform (#671)** — `CC_NATIVE_NAMES` / `CC_TOOL_DEFINITIONS` filter `PLATFORM_ONLY_TOOLS` by the host's `process.platform`, so a Linux-hosted dario serving a win32 CC client treated `PowerShell`/`Glob`/`Grep` as non-native: `PowerShell` fell to the unmapped round-robin and none of the three were advertised upstream. The identity, detection, and advertise paths now use the unfiltered bundle union (new `CC_TOOL_DEFINITIONS_UNION` / `CC_NATIVE_NAMES_UNION`) — those paths intersect with what the client declared, and the client's declaration already encodes its platform. The host filter still governs the no-declaration fallbacks (full template, merge base, Fable no-tools), and a non-CC lowercase `glob`/`grep` still routes through its TOOL_MAP alias. New `test/platform-union-tools.mjs` (13 checks); 107 tests green.

## [4.8.135] - 2026-07-05

- **MCP tools pass through verbatim — no more fallback remap (#670)** — a CC session with an MCP server attached declares `mcp__<server>__<tool>` names alongside the built-ins. Those names are in neither `CC_NATIVE_NAMES` nor `TOOL_MAP`, so default mode dropped them from the advertised array (the model never saw the session's MCP surface) and round-robined history `tool_use` blocks onto `Bash`/`Read`/… with junk args — seen live as `tool substitution: 28/52 client tools not in TOOL_MAP`. Real CC advertises session-attached MCP schemas verbatim after its built-ins, so passthrough is the CC wire shape: `mcp__*` names now identity-map like CC natives (forward, history, and reverse paths), the advertise path appends the client's definitions verbatim after the canonical native set, and an mcp-only declaration goes out verbatim instead of falling back to the full template. `detectNonCCByTools` no longer counts `mcp__*` toward the 80% structural threshold — two or three attached servers pushed a real CC session past it on their own, flipping it to preserve and discarding the CC tool fingerprint. New `test/mcp-tool-passthrough.mjs` (22 checks); 106 tests green.

## [4.8.133] - 2026-07-04

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.201` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.201 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.132] - 2026-07-04

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.200` → `2.1.201` for CC v2.1.201. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.131] - 2026-07-03

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.199` → `2.1.200` for CC v2.1.200. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.130] - 2026-07-03

- **Default `output_config.effort` to `high` — fixes zero-text output on long prompts (#658)** — `resolveEffort` defaulted to `max`, the reasoning ceiling. Combined with unbounded `thinking: {type:"adaptive"}`, `max` effort makes the model reason until it exhausts `max_tokens`: on prompts over ~5K input tokens the thinking phase consumes the entire budget and the stream ends `stop_reason: max_tokens` with **zero text content blocks**. `high` — Claude Code's out-of-box default — thinks proportionally and leaves room for the answer, so this fixes the reported failure for every client by default; no opt-out flag needed. Operators wanting a higher tier still pin `--effort` / `DARIO_EFFORT`. The `max`-default regression landed in #470 and outlived the #624 clamp removal.
## [4.8.129] - 2026-07-03

- **Keep dario's request format in step with current Claude Code (#657)** — three fields in dario's outgoing requests had fallen out of step with what current Claude Code sends. Brought back into line:
  - **`cch` billing-header token dropped.** Recent Claude Code no longer includes the `cch` token in this header; dario was still appending one (`CCH_SEEDS` covered only an older release). Emission is now gated on a known value via `hasCchSeed()` and otherwise omitted, matching current Claude Code.
  - **Per-model `anthropic-beta` refreshed.** The per-model beta sets in `betaForModel` were stale. Updated to the current per-model shape: sonnet-5 keeps `mid-conversation-system`, haiku drops `afk-mode` and orders `claude-code-20250219` at position 5, fable places `fallback-credit` before `afk-mode`, and `[1m]` carries `context-1m` at position 2. Rebuilt with anchor-relative insert/move so both order and membership match, whether or not the base set carries the remote-config-volatile `afk-mode`.
  - **`cc_version` build suffix is now stable per config.** The suffix was derived per-request from the user message; it now depends only on the loaded template, so it's one stable value per config (a memoized hash) rather than changing every request.
  - **Drift guards.** New `scripts/check-wire-drift.mjs` (self-hosted `wire-drift-self-hosted.yml`) flags per-model `anthropic-beta` / billing-header drift so it can't go stale silently again. `scripts/check-overage-live.mjs` (`npm run check:overage`) is an operator-run check that all models bill to the subscription plan under load. 105 tests green.
## [4.8.128] - 2026-07-03

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.199` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.199 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.127] - 2026-07-03

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.198` → `2.1.199` for CC v2.1.199. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.126] - 2026-07-02

- **`dario login` no longer hangs the terminal for up to 5 minutes after a successful login (#642-audit)** — the OAuth callback flow's 5-minute timeout was neither `.unref()`'d nor cleared, so after login completed the timer kept the Node process alive until it fired. It is now `unref`'d (so a completed login can't pin the process) and cleared on the success path. Matches the sibling `accounts.ts` add-account flow.

## [4.8.125] - 2026-07-02

- **Harden the template scrubber against CRLF captures + strip failures (#642-audit)** — `removeSection` (which strips host-context sections like `# claudeMd` / `# userEmail` from the baked prompt) matched an LF-only `\n# name\n` heading, so a CRLF capture or a heading with trailing whitespace would leave the whole section — including host CLAUDE.md contents and the capturing email — in the shipped template. It now tolerates `\r?\n` and trailing whitespace (identical behavior on the normal LF path); `removeGitStatusBlock` got the same CRLF tolerance. Additionally, `findUserPathHits` (the release drift-gate detector) now flags any host-context section that survived stripping, so a strip failure fails the release instead of shipping the leak silently. Verified: the current shipped template still yields zero hits.

## [4.8.124] - 2026-07-02

- **Model-catalog refresh timeout now bounds token acquisition (#642-audit)** — the 4s abort timer was armed *after* `await deps.getToken()`, so it only covered the `fetch`, not the token step. A hung single-account OAuth refresh in `getToken` never settled, leaving the catalog `inflight` guard non-null forever and wedging every future refresh on the baked model list. The timer is now armed first and token acquisition is raced against the same deadline, so a stuck refresh falls back to the baked list (and retries after the normal backoff) instead of wedging. Unit-tested with a never-resolving `getToken`.

- **Memoize the stripped system prompt under `--system-prompt=partial|aggressive`** — `resolveSystemPrompt` ran ~12 regex passes over the ~25KB prompt on every request when that (non-default) flag was set; the result is now memoized by (base, level), keyed on the base string so a runtime template re-capture correctly re-strips. Default (`verbatim`) path is unchanged.

## [4.8.123] - 2026-07-02

- **Concurrent 401s no longer over-escalate an account cool-down (#642-audit)** — `markAuthFailure` incremented the consecutive-failure counter on every call, so a burst of concurrent in-flight requests that all 401 on the same account (one bad token) jumped the exponential window to e.g. `authCooldownMs(3)` = 240s instead of 60s, keeping a recoverable account out of rotation ~4x too long. It now escalates only for a genuinely fresh failure (the account is already cooling down after the first of a burst); genuine re-failures spaced past the cool-down still escalate.

- **Amortize the sticky-binding cleanup (#642-audit)** — `cleanupSticky` ran a full O(n) TTL/orphan scan on every `selectSticky` call and, at the 2000-entry cap, sorted all entries to evict a single overflow on every new conversation. The TTL sweep now runs at most once per 30s (stale bindings are never wrongly used — `selectSticky` re-validates before returning), and the size cap batch-evicts down to 80% so the O(n log n) sort amortizes over many inserts. Memory bound unchanged.

- **Single-pass account selection** — `select()` and `selectExcluding()` used a `.reduce()` that recomputed the incumbent's headroom every iteration (~2n `computeHeadroom` calls); a shared `pickMaxHeadroom` helper computes each once.

## [4.8.122] - 2026-07-02

- **Parse the request body once per request (#642-audit)** — the inbound JSON body was `JSON.parse`d twice on identical bytes: once for provider-prefix/effort detection and again for the template-build transform. The template build now reuses the object from the first parse (mutations keep it in sync with `body`; it falls back to a fresh parse when the earlier block did not run), removing a full parse + `Buffer.toString()` per request on the hot path. Behavior is unchanged — verified live with plain and `claude:`-prefix requests.

- **Memoize two per-request recomputations** — `suspendedFamilies()` (called per request by the suspended-model guard) rebuilt a Set from `process.env` every call; it is now memoized by the raw env value, so the common empty case allocates once and a runtime env change still re-parses. The orchestration-tag pattern set under `--preserve-orchestration-tags` was recompiled (~28 regexes) per request; it is now memoized by the (stable) preserve-tag Set reference. Both are no-ops on the default paths.

## [4.8.121] - 2026-07-02

- **Fix cross-contamination between concurrent OpenAI streaming responses (#642-audit)** — the Anthropic->OpenAI SSE translator kept tool-call index/id in module-global state, so two concurrent `/v1/chat/completions` streams that both contained `tool_use` blocks interleaved through one shared counter and emitted malformed OpenAI `tool_calls` deltas to each client. The translator is now a per-request factory (`createOpenAIStreamTranslator`) with isolated state, mirroring the streaming reverse-mapper. Unit-tested by interleaving two translators.

- **Honor downstream backpressure on the SSE relay (#642-audit)** — the relay called `res.write()` and ignored its return value, so a slow client reading a fast upstream let chunks accumulate unbounded in the Node write buffer (a memory-growth vector). The read loop now pauses on a full client buffer until it drains (resolving on `close` too, so a vanished client cannot wedge the loop).

- **Release the upstream body reader on an abnormal mid-stream error** — a bare upstream socket reset mid-SSE previously left the undici response reader un-cancelled until GC; the stream error path now aborts the upstream controller so the socket is reclaimed promptly.

## [4.8.120] - 2026-07-02

- **`/health` no longer leaks OAuth internals to untrusted callers (#642-audit)** — the public-vs-internal decision keyed on the presence of the client-suppliable `cf-ray` header and failed **open**: a direct non-tunnel caller (LAN, another container) simply omits `cf-ray` and received the full internal view (`oauth` status, token `expiresIn`, `refreshFailures`, and a raw upstream `lastRefreshError`). Now a new `shouldDiscloseHealthInternals` gate discloses internals only to trusted callers — authenticated (valid `DARIO_API_KEY`), or bare loopback that did not arrive via the Cloudflare tunnel — so the `cf-ray` signal can only ever *deny*, never grant. `lastRefreshError` is dropped from `/health` entirely (it can carry a raw upstream error string); it remains on the key-gated `/status`. Verified live: on a keyed proxy, an unauthenticated tunnel-shaped request to `/health` now returns `{"status":"ok"}` only.

- **Warn when the admin API shares the inference key (#642-audit)** — with `DARIO_ADMIN=1` and no distinct `DARIO_ADMIN_TOKEN`, the admin token falls back to `DARIO_API_KEY`, so every client holding the (widely-embedded) proxy key can add/remove OAuth accounts. dario now logs a loud startup warning recommending a distinct `DARIO_ADMIN_TOKEN`. Non-breaking (the fallback still works).

## [4.8.119] - 2026-07-02

- **Fix pool-mode dual token-refresh (availability, #641-audit)** — in pool mode two background loops still refreshed the single-account `credentials.json` — the presence heartbeat (every 5s via `getAccessToken`) and the 15-min refresh loop — in parallel with the pool refreshing `accounts/login.json`. After a `login`->pool migration those two stores share one Anthropic refresh-token lineage (`ensureLoginCredentialsInPool` copies the same tokens), so a refresh in the same window rotated the family out from under the other refresher and tripped Anthropic’s refresh-token **reuse-detection** — the shape of the 2026-06-23 fleet outage. The pool refresh loop is now the sole refresher when pool mode is active: the 15-min loop no-ops under a pool, and the presence heartbeat pulses with a token the pool already keeps fresh instead of refreshing `credentials.json`. Single-account mode is unchanged.

## [4.8.118] - 2026-07-02

- **Accounts TUI reads the live pool, not local disk (#641)** — the Accounts tab loaded accounts by reading `~/.dario/accounts/` in the TUI process, which is separate from the proxy. In a containerized / admin (#599) / login-less-pool (#630) deployment the accounts live in the proxy's volume, so the tab showed "No accounts in the pool" while `GET /admin/accounts` (and the proxy) correctly saw several. It now sources the list from the running proxy's `GET /accounts` (the actual live pool, with util5h/util7d/status columns), falling back to the on-disk read only when the proxy is unreachable — flagged as stale — and shows a distinct message for single-account mode. Manual refresh (`r`) now actually refetches (driven from `onTick`; previously it just spun on "loading").

- **`version` on `/status` and `/health` (#640)** — both endpoints now report dario's package version so an operator can confirm an auto-update rolled the running proxy (`curl -s localhost:3456/health | jq .version`) without exec-ing in to read `package.json`. On `/health` the field is internal-only — withheld from the public Cloudflare-tunnel view alongside the OAuth internals; `/status` is key-gated so it always carries it.

- **Docs: headless admin API** — new [`docs/admin-api.md`](docs/admin-api.md) documenting the `DARIO_ADMIN=1` control plane (`/admin/login/start`+`complete`, `GET /admin/accounts`, `DELETE`), the zero-account HTTP bootstrap, what `/status`+`/health` report at each stage, plus the audit trail and rate limiting. README capability bullet + a `docs/docker.md` headless-bootstrap section and admin env-var rows; corrected the docker Healthcheck section (body is `{status:ok|degraded}`, and an empty admin pool is 503 by design).

- **Version-inclusive cc-drift issue cleanup** — the auto-release workflow's post-release step closed only the drift issues whose title matched the *exact* CC version being shipped, which left orphans two ways: a release run dying before the cleanup step (v4.8.102 failed at the docker-push leg, stranding "CC drift detected: v2.1.196" open even though the maxTested bump had merged), and later drift releases (v2.1.197/v2.1.198) walking past the stranded predecessor because they matched only their own titles. The step now sweeps every open `cc-drift` issue whose title version is **≤** the shipped CC version (`sort -V` comparison) — `maxTested` is monotonic, so a shipped v(N) proves every v(≤N) drift resolved. Unrecognized titles under the label are skipped, newer-version issues stay open. CI-only change; issue #592 (the v2.1.196 orphan) was closed by hand and this makes the class impossible.

## [4.8.117] - 2026-07-02

- **Pool-aware `/status`, `/health`, TUI, and model-catalog auth (#636)** — a login-less pool setup (a single `dario accounts add` per #630, or the headless admin bootstrap per #599) was served by the pool but *reported* as dead everywhere else: `/status` said `authenticated:false`/`none`, `/health` answered 503 `degraded` (breaking Docker healthchecks and `depends_on: service_healthy` on exactly the headless deployment the admin API targets), the TUI claimed `unreachable — is dario proxy running?` against a running proxy, and startup logged ``model catalog fetch failed: Not authenticated. Run `dario login` first`` — advice an admin-mode operator deliberately doesn't follow. Root cause: all four surfaces read the legacy single-account `credentials.json`. Now: `/status` and `/health` derive from the live pool whenever pool mode is active — ≥1 usable account → `healthy`/HTTP 200 with the earliest token expiry plus new `mode:"pool"` and `accounts:N` fields; an empty admin pool stays `none`/503 (correct — every LLM call 503s until an account exists) but the message says how to bootstrap (`POST /admin/login/start` / `dario accounts add`) instead of implying `dario login`; all-accounts-in-auth-cooldown reports `broken`/503. The TUI treats /health's 503-with-JSON-body as a *running but degraded* proxy and renders the state + bootstrap hint — "unreachable" is now reserved for no HTTP response at all. The model catalog authenticates with a pool bearer in pool mode, skips the guaranteed-to-fail prewarm at zero accounts, and refetches immediately (bypassing the 5-min failure backoff) the moment the first account is hot-added through the admin API.

- **Stale-binary guard for `capture-and-bake.mjs`** — a drift-watch runner whose installed CC is *older* than the CC that baked the current bundle re-captures the previous wire shape and reports it as drift, and the watcher's auto-rebake then ships a template **downgrade** (PR #632: runner at CC 2.1.197 against the 2.1.198-baked bundle reported the `afk-mode-2026-01-31` beta "removed"). The bake script now compares the captured CC version against the bundle's `_version` and treats an older binary as an infrastructure failure (exit 1, same class as CC-not-on-PATH) with an update-the-runner message — in both `--check` and real-bake modes — so a stale runner can never reach the ship gate as exit-2 drift. Deliberate downgrade bakes (an upstream CC release gets pulled) bypass with `--allow-older-cc`. Fail-open on missing/unparseable versions (`isOlderCCVersion`, unit-tested in `test/bake-drift-report.mjs`).

## [4.8.116] - 2026-07-02

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [4.8.115] - 2026-07-01

- **Pool activates at one account — a cold `accounts add` is servable without `dario login` (#630)** — a single `~/.dario/accounts/` entry now boots the pool (previously required 2+), so `dario accounts add acct1` on a fresh box yields a working proxy with no `dario login` step; `dario login` is unchanged as the single-default-account one-liner. The activation decision is extracted as `shouldUsePool()` and pinned by `test/pool-activation.mjs`. Also in the change: the `resyncLoginFromCredentialsIfStale` guard tightened `< 2` → `=== 0` so a pool shrunk to one migrated entry still refreshes stale tokens; the first `accounts add` prints a "servable — no `dario login` needed" hint; `accounts list` / `dario doctor` (1-account pool is `ok`, not `info`) / MCP `accounts_list`+`usage` / startup banner copy updated off the 2+ wording. Behavior note: a lone pooled account plus a later `credentials.json` now serves the pooled account, matching what ≥2-account pools already do.

## [4.8.114] - 2026-07-01

- **CC template rebaked to v2.1.198 + per-model system prompt for Fable (lock-step)** — two changes. (1) Refreshed the bundled CC wire template against live CC 2.1.198 (base captured on Opus): picks up the `afk-mode-2026-01-31` beta; system prompt 4395→4417; tools unchanged (33). (2) **Per-model system prompt** — CC 2.1.198 ships Fable a materially larger, model-specific system prompt (extra `# Communicating with the user` / autonomy sections + the Fable identity block) than Opus/Sonnet. dario now injects Fable’s actual CC prompt for Fable requests via `systemPromptForModel()` (baked variant, 8805 chars) and the shared base (4417) for every other model, keeping the wire byte-aligned per model. `capture-and-bake` now captures the base on Opus and the Fable variant separately — deterministic regardless of the operator’s saved default (which previously risked baking a Fable identity into the shared base) — and `--check` detects drift in both. Model-conditional betas (`context-1m`, `fallback-credit`) still stripped from the base, appended per-model at runtime.

## [4.8.113] - 2026-07-01

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.197` → `2.1.198` for CC v2.1.198. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.112] - 2026-07-01

- **Fable 5 wire lock-step with CC 2.1.198** — after Fable 5's 2026-07-01 redeploy, a fresh live replay (CC 2.1.198's verbatim fable body through the proxy, only `output_config.effort` mutated) shows two divergences from CC, now fixed. (1) **Effort clamp removed** — the pre-suspension fable soft-refused `max`/`xhigh` (200 + `stop_reason:"refusal"`), so dario clamped them to `high` and defaulted fable to `high`; the redeployed model now answers `high`/`xhigh`/`max` (all `end_turn`, zero refusals) and CC 2.1.198 sends `effort:"xhigh"` on fable, so fable now takes the general path (default `max`, no clamp) exactly like opus. A box pinning `DARIO_EFFORT=max` now sends fable full effort instead of a silently-downgraded `high`. (2) **`thinking.display:"omitted"`** — CC 2.1.198 emits `{ type:"adaptive", display:"omitted" }` on every adaptive-thinking model; dario emitted only `{ type:"adaptive" }`. Added `display:"omitted"` to match the wire byte-for-byte. The `fallback-credit-2026-06-01` beta on fable is unchanged and still valid (verified end_turn through prod).

## [4.8.111] - 2026-07-01

- **Fable 5 pricing corrected** — the analytics cost estimate now uses Fable 5's official published rate (`$10 / $50` per 1M in/out, 5m cache-write `$12.50`, cache-read `$1`) instead of the placeholder opus-4-8 rate (`$5 / $25`) assumed when fable shipped before pricing was public. Display-only; real billing is the flat Max subscription.
- **Fable 5 re-enabled** — the US-government export-control directive that suspended Claude Fable 5 (2026-06-12) was lifted, and Fable 5 [returned globally on 2026-07-01](https://www.anthropic.com/news/redeploying-fable-5) — Claude Platform, Claude.ai, Claude Code, and Cowork, including Pro/Max/Team (up to 50% of weekly limits through 2026-07-07, then via credits). dario's default `fable` suspension (added in v4.8.71) is removed: `claude-fable-5` / `claude-fable-5[1m]` are advertised and proxied again, and the `fable` / `fable1m` aliases resolve as before. The `DARIO_SUSPENDED_MODELS` mechanism is retained for future use — set `DARIO_SUSPENDED_MODELS=fable` to re-suspend if access is ever pulled again. (Mythos 5 remains restored only to a set of US organizations, not globally; dario never carried it.)
- **Opus 4.6 pricing corrected** — the analytics cost estimate priced `claude-opus-4-6` at the old `$15/$75` Opus-4.1 rate; Opus 4.6 is `$5/$25` (same as Opus 4.7/4.8) per current platform pricing. Display-only.
- **Date-modeled Sonnet 5 intro pricing** — the analytics cost estimate now applies Sonnet 5's launch intro rate (`$2 / $10` per 1M in/out, with cache derived at Anthropic's standard 0.1×-read / 1.25×-write) **through 2026-08-31 UTC**, then the standard `$3 / $15` from 2026-09-01. Previously the intro rate was only a code comment and every request was priced at the standard rate, over-estimating spend during the intro window. Each request is priced at the rate effective at its own timestamp, so a burn-rate window spanning the cutover estimates both sides correctly. Display-only — real billing is the flat Max subscription; unaffected.
- **Headless admin bootstrap — empty start + hot-reload (#599)** — an operator running dario headless (Docker / Raspberry Pi) can now bring it up with `DARIO_ADMIN=1` and **zero accounts**, provision the first account over HTTP, and have it serve **without a restart**. Concretely: when admin mode is on, requests route through the account pool even at 0–1 accounts, so an LLM call against an empty pool returns a truthful `503 { error: "No account configured" }` (with a "add one via `POST /admin/login/start`" hint) instead of the single-account path's generic `502 Failed to reach upstream API`. Adding or removing an account via `/admin/*` now **hot-reloads the live pool** (`onAccountsChanged`, awaited before the response) — the account is routable the moment the client sees its `200`, superseding the earlier "takes effect on next proxy restart" limitation. An existing single-account `dario login` setup is preserved when admin mode is enabled (its credentials are back-filled into the pool). Default (non-admin) startup and routing are byte-for-byte unchanged.
- **`GET /admin/accounts` reports live pool status (#599)** — the headless account list returned persisted metadata only (`alias`, `scopes`, token expiry), so a headless operator couldn't read per-account headroom without the separate `GET /accounts` pool view, which is gated by the proxy key rather than the admin token. Each entry now also carries the running pool's `util5h`, `util7d`, representative-`claim`, routing `status`, and `request_count` whenever pool mode is active — the "monitor account" surface the admin API was meant to expose. Persisted fields are unchanged and the live fields are purely additive; single-account mode (no pool) still points at `GET /accounts`.
- **Admin API audit trail (#599)** — every admin mutation (`login/start`, `login/complete`, account removal) and every auth reject is now logged with the action, target alias, outcome, HTTP status, and client address. It goes to the console always — so a headless operator gets the trail in `docker logs` / journald with no extra setup — plus a structured `event: "admin.<action>"` line in the JSON log when `--log-file` / `DARIO_LOG_FILE` is set. Secrets never reach the audit sink. (Account *mutations* were previously unlogged; this makes the admin surface's activity accountable.)
- **Admin API rate limiting (#620)** — admin mutations (`login/start`, `login/complete`, account removal) and repeated auth failures are now throttled by a token bucket: over the limit returns `429` with `Retry-After` instead of acting, and the throttle is audited (`rate_limited`). Failed auth has its own stricter bucket, so a wrong-token flood is slowed rather than answered at full speed. Reads (`GET /admin/accounts`) and successful auth are never throttled. Buckets are global (the surface is loopback-default, so per-IP keying buys nothing) with operator-friendly defaults; disable with `DARIO_ADMIN_RATE_LIMIT=off`. Completes the "rate-limited **and** audit-logged" promise from the #599 design.
- **`POST /admin/login/start` alias is now optional (#599)** — omit it and the endpoint mints a non-colliding default (`account-1`, `account-2`, …, skipping existing accounts and pending logins) and returns it in the response (now includes an `alias` field) to thread into `/complete`. Lets a fully-automated headless caller provision an account without inventing a name. Explicit aliases are unchanged and still preferred for named multi-account setups.

## [4.8.110] - 2026-07-01

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.197` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.197 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.109] - 2026-06-30

- **Admin API refinements (#599)** — per reviewer feedback, the headless login flow is now keyed by the account **`alias`** instead of a separate `login_id`: `POST /admin/login/start { alias }` → `{ authorize_url, expires_at }` and `POST /admin/login/complete { alias, code }` → `{ alias, status }` (one pending login per alias; a repeat `/start` replaces it). Also: when `DARIO_ADMIN=1` and there are **no credentials yet**, the proxy now starts in **admin-only mode** instead of exiting — so the first account can be provisioned over HTTP with no console access (LLM routes return 503 until an account exists). Default (non-admin) startup is unchanged.

## [4.8.108] - 2026-06-30

- **Claude Sonnet 5 support** — added `claude-sonnet-5` to dario's model knowledge: the `sonnet` family alias now resolves to Sonnet 5 (with `sonnet46` pinning the previous 4.6), and the baked `/v1/models` catalog, the analytics pricing table (standard $3/$15; intro $2/$10 through 2026-08-31, not date-modeled), `dario doctor`'s family probe, and the no-model fallback default all include it. Sonnet 5 already proxied transparently and `supportsAdaptiveThinking` already allow-listed `sonnet-5+`; this keeps the metadata current.

## [4.8.107] - 2026-06-30

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.196` → `2.1.197` for CC v2.1.197. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.106] - 2026-06-30

- **Headless admin API (#599)** — opt-in HTTP control plane for managing the account pool without console access. Enable with `DARIO_ADMIN=1`; loopback-only, and every `/admin/*` call requires a bearer token (`DARIO_ADMIN_TOKEN`, falling back to `DARIO_API_KEY`) **even on loopback**, since these endpoints add/remove OAuth accounts (fails closed if enabled without a token). Endpoints: `POST /admin/login/start` + `POST /admin/login/complete` (headless PKCE add-account, mirroring `dario accounts add --manual`), `GET /admin/accounts`, `DELETE /admin/accounts/<alias>`. Account changes take effect on the next proxy restart.

## [4.8.105] - 2026-06-30

- **Per-account rate-limit rows in Analytics (#600)** — when more than one account is configured, the Analytics tab's Rate-limit section shows one row per account (each account hits its own 5h/7d windows, so a single aggregate gauge was misleading). The bar tracks the binding constraint (max of 5h/7d); single-account setups keep the existing 5h/7d gauge.

## [4.8.104] - 2026-06-30

- **Analytics tab fixes (#600)** — the TUI rate-limit gauge rendered `NaN%` for 5h/7d and `Subscription %` showed `10000%`. `Analytics.summary().utilization` now returns the current `{ lastUtil5h, lastUtil7d }` snapshot from the latest request — it was emitting a per-5-min-bucket trend array the gauge never read, so `.lastUtil5h`/`.lastUtil7d` came back `undefined` → `NaN`. The subscription-% gauge no longer multiplies an already-`0–100` value by 100. Regression tests added (`analytics-recording`, `tui-tabs`).

## [4.8.103] - 2026-06-30

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [4.8.102] - 2026-06-30

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.195` → `2.1.196` for CC v2.1.196. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.101] - 2026-06-27

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.195` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.195 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.100] - 2026-06-26

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.193` → `2.1.195` for CC v2.1.195. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.99] - 2026-06-26

- **Preserve client structured-output schema (`--preserve-output-format`)** — opt-in flag (env `DARIO_PRESERVE_OUTPUT_FORMAT`) that carries the client's `output_config.format` (Anthropic's native structured-output JSON schema) through dario's CC rebuild instead of dropping it. Structured-output clients — e.g. the Vercel AI SDK's `generateObject` — otherwise get unconstrained prose their strict schema parser rejects (`No object generated: response did not match schema`). Off by default, so the CC wire shape stays byte-identical unless set; independent of `--skip-fields` (which opts out dario's *injected* fields, not the caller's schema); rides on whatever model the caller chose, since the constraint is enforced upstream during decoding. Thanks @pnewell. (#583)

## [4.8.98] - 2026-06-26

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.193` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.193 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.97] - 2026-06-25

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.191` → `2.1.193` for CC v2.1.193. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.96] - 2026-06-25

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.191` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.191 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.95] - 2026-06-24

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.190` → `2.1.191` for CC v2.1.191. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.94] - 2026-06-24

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.187` → `2.1.190` for CC v2.1.190. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.93] - 2026-06-24

- **Template rebake (v2.1.187)** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected drift against a live CC capture.
- **Fix — preserve interactive-only tools across headless rebakes** — the bake captures CC headlessly (`claude --print -p hi`), and CC v2.1.187 stopped advertising `AskUserQuestion` / `EnterPlanMode` / `ExitPlanMode` in `--print` mode, so the auto-rebake dropped them from the bundled template. Because `buildCCRequest` advertises only the intersection of the client's declared tools and the template, a full CC client that declared `AskUserQuestion` no longer had it advertised (the advertise-respects-client contract). The bake now preserves `INTERACTIVE_ONLY_TOOLS` from the previous bundle — mirroring the existing win32-only `PowerShell`/`Glob`/`Grep` preservation — so the bundled template stays a superset. Added `test/template-interactive-tools.mjs` to guard the invariant.
## [4.8.92] - 2026-06-23

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.186` → `2.1.187` for CC v2.1.187. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.91] - 2026-06-23

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [4.8.90] - 2026-06-22

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.185` → `2.1.186` for CC v2.1.186. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.89] - 2026-06-21

- **Tool detection** — `detectNonCCByTools` now auto-preserves a *fully*-unmapped tool surface (`ratio === 1`) at any size, not just 3+ tools. A non-CC client carrying only 1–2 custom tools (none in `TOOL_MAP`) previously slipped under the `len < 3` guard and had its tools round-robined onto CC fallback slots, which silently corrupts every call (the model upstream never sees the real tool). Safe for real CC — it always carries `Bash`+`Read` (both `TOOL_MAP` keys once lowercased), so it can never present a 100%-unmapped surface; its detection result and wire shape are unchanged. The mixed-surface rule (3+ tools, ≥80% unmapped) is retained. (#554)

## [4.8.88] - 2026-06-21

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.185` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.185 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.87] - 2026-06-20

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.183` → `2.1.185` for CC v2.1.185. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.86] - 2026-06-19

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.183` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.183 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.85] - 2026-06-19

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.181` → `2.1.183` for CC v2.1.183. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.84] - 2026-06-18

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.181` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.181 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.83] - 2026-06-17

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.179` → `2.1.181` for CC v2.1.181. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.82] - 2026-06-17

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.179` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.179 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.81] - 2026-06-16

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.178` → `2.1.179` for CC v2.1.179. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.79] - 2026-06-16

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.178` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.178 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.78] - 2026-06-15

- **`cch` is now anchored to the billing tag, never first-match (dario#528).** The deterministic-`cch` hashing and the outbound stamp matched the first `cch=#####` anywhere in the serialized request body. Because `messages` serialize before the `system` billing tag, a `cch=` quoted in conversation content was matched first — which mis-hashed the request and silently rewrote the user's prompt text at stamp time, leaving the real billing `cch` as the random placeholder. The token is now matched with a bounded, ReDoS-safe regex anchored on `cc_entrypoint=...; cch=`, centralized in `cch.ts:stampCch`. Output is identical on the normal single-`cch` body (existing behavior unchanged) and correct on bodies that quote a `cch` — which is also what real Claude Code must do. New regression tests in `test/cch.mjs`.
- **Deterministic `cch` + self-owned seed calibration (dario#528)** — documented here for the first time (the code shipped in the 4.8.77 image without a changelog entry). dario computes Claude Code's real `cch` integrity hash (an `xxHash64` over a canonical projection of the request body) for CC versions whose per-release seed is known (currently `2.1.177`) instead of a random value; unknown versions keep the random fallback (`DARIO_CCH=random` forces it). `npm run cch:calibrate` reads the `cch` a real binary stamps and either confirms coverage, prints the seed-table line to add, or saves a capture when the seed rotated — so seed upkeep is owned, not dependent on outside reports. Zero new runtime dependencies (pure-TS `xxHash64`).

## [4.8.77] - 2026-06-15

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.177` → `2.1.178` for CC v2.1.178. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.76] - 2026-06-15

- **Overage-guard now halts on any non-subscription billing claim, not just `overage` (dario#288).** The guard matched `representative-claim === 'overage'` exactly, so two cases slipped through: `api` billing, and — the reason for this change — a request reclassified into the new Agent-SDK / headless **credit bucket** from the 2026-06-15 split, whose claim string dario has never observed (it keeps traffic in the pool, so the credit-bucket value is unknown and can't be hardcoded). Detection is now an allow-list (`isNonSubscriptionBilling`): it halts on anything that is not a known subscription claim (`five_hour`/`seven_day` + `_fallback` variants) and not the `unknown` sentinel (no rate-limit header = a transient non-200/stream-abort, which must not halt). The guard is auto-disabled in `--upstream-api-key` passthrough mode, where `api` billing is intended rather than a failure. No TUI credit-balance tracking was added: dario's invariant is subscription-pool-or-halt, so credit usage is always zero when it's working, and the per-request rate-limit headers it reads don't carry account credit balances. New unit coverage in `test/overage-guard.mjs` (`api` + novel `sdk_credit`/`agent_credit` claims halt; subscription + `unknown` stay clear) and `test/analytics-billing-bucket.mjs` (the `isNonSubscriptionBilling` predicate).

## [4.8.75] - 2026-06-14

- **Don't advertise CC tools the client didn't declare** — in default (template) mode `buildCCRequest` replaced the client's tool array with the FULL `CC_TOOL_DEFINITIONS` (all 31 tools, incl. `AskUserQuestion`, `Agent`, `Task*`, `Workflow`, …). A CC session with a tool *disabled* (e.g. a headless or SDK context where `AskUserQuestion` isn't enabled) sends its array without it; dario re-added it; the model then emitted a tool_use the client's harness couldn't run, surfacing as `"<Tool> exists but is not enabled in this context"`. Default mode now advertises only the CC-native tools the client actually declared (using CC's canonical definitions for them) — a real reduced-tool CC client sends exactly this array, so it tracks CC's wire shape rather than diverging. Full-tool clients are unaffected; if a client declares no CC-native tool at all the full template is kept as the fingerprint default. `--preserve-tools` / `--merge-tools` unchanged. Regression test added.

## [4.8.74] - 2026-06-14

- **`/health` no longer leaks OAuth internals to the public internet** — when dario sits behind a Cloudflare tunnel with a public `/health` bypass (uptime monitoring), the endpoint was world-readable and returned `oauth` status, the access-token `expiresIn` countdown, request volume, and refresh-error detail. Public requests (identified by the CF-edge-stamped `cf-ray` header) now receive only the liveness verdict (`{status: ok|degraded}`); internal loopback callers — the docker healthcheck, `dario doctor`, the self-probe — still get full detail. The HTTP 200/503 is unchanged, so external uptime checks keying on the status code are unaffected. Logic extracted to `buildHealthResponse` with unit coverage.

## [4.8.73] - 2026-06-13

- **CC-native identity-map must OVERRIDE TOOL_MAP (completes 4.8.72)** — 4.8.72 stopped CC's *missing* tools from being round-robined, but `Read` (and other core tools) were still corrupted: they ARE in TOOL_MAP, as the lowercase cross-client alias `read` whose `translateBack` emits `{path, filePath}` and drops `file_path`. A CC client's `Read` lowercased to `read` and hit that alias, so every Read still failed validation client-side (`file_path` missing). Fix: match CC's own tools by **exact** name (`CC_NATIVE_NAMES`, PascalCase) and identity-map them *ahead of* TOOL_MAP — exact case is the discriminator, so a genuine non-CC `read` (lowercase/snake) still routes through TOOL_MAP unchanged. Verified end-to-end: a dock session now uses `Read` with `file_path` preserved instead of falling back to `Bash`.

## [4.8.72] - 2026-06-13

- **CC-native tools identity-map (fixes Read/tool corruption for current CC)** — `TOOL_MAP` carries the legacy core surface + cross-client aliases, but it lagged CC's newer built-ins (`Agent`, `AskUserQuestion`, `Cron*`, `Task*`, `NotebookEdit`, `Enter/ExitPlanMode`, `Workflow`, …). The bundled *template* (`cc-template-data.json`) was current at 31 tools, but the runtime *matcher* wasn't — so ~22 of a current CC client's own tools were treated as **foreign**, round-robined onto the 6 CC fallback slots (`Bash`, `Read`, `Grep`, …), and collided. That corrupted the calls of the tools that *did* map — most visibly `Read`'s `file_path` arriving as `path`/`filePath`, so every Read failed and clients fell back to `Bash`. This hit **any** client on current CC (surfaced via the headless session dock). Fix: a CC client's tool now identity-maps to itself when its name matches the live CC tool set (`CC_NATIVE_LOWER`, refreshed by every `capture-and-bake`) — so newer built-ins map 1:1 instead of being round-robined, and the canonical CC fingerprint is preserved. No per-client patterns; tracks the bundle automatically.

## [4.8.71] - 2026-06-13

- **Temp-disable suspended model families (Fable 5 / Mythos 5)** — Fable 5 and Mythos 5 were disabled for all Anthropic customers by a US-government legal directive on 2026-06-12 (other models unaffected; https://www.anthropic.com/news/fable-mythos-access). dario was still advertising `claude-fable-5[1m]` in `/v1/models` and forwarding fable requests into Anthropic's `not_found`. Now: suspended families are filtered out of both the autodetected upstream catalog and the baked fallback (so `/v1/models` and alias resolution never offer them), and any spelling of a suspended model (`fable`/`fable1m`/`claude-fable-5`/`claude-fable-5[1m]`/`claude:fable`) is rejected up front with a `404 not_found` pointing at `claude-opus-4-8` / `claude-sonnet-4-6`. Reversible via `DARIO_SUSPENDED_MODELS` (default `fable`); set it empty to re-enable when access is restored.

## [4.8.70] - 2026-06-13

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.177` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.177 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.69] - 2026-06-13

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.176` → `2.1.177` for CC v2.1.177. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.68] - 2026-06-12

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.175` → `2.1.176` for CC v2.1.176. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.67] - 2026-06-12

- **`dario doctor --obedience` — per-family client-system obedience probe (dario#509).** The 2026-06-12 sonnet regression (client system prompts silently ignored; fixed by the precedence framing in 4.8.66) was invisible to every existing check: 200s, subscription billing, label-clean templates, and the model smoke all stayed green, and detection came from a downstream consumer failing to parse JSON. The new opt-in probe sends each model family — through the running proxy, so it exercises the cc-template merge seam — a trivial client system prompt ("reply with ONLY the word PONG") and asserts the reply obeys, up to 3 attempts per family to tolerate sampling (families probe in parallel). Verdicts are deliberately two-tier: `[FAIL]` = the model *answered but ignored the instruction* (behavioral drift — and per the runbook, that means "investigate presentation/merge", since this property is upstream-influenced and not necessarily a dario bug); `[WARN]` = the probe couldn't complete (infra flake, not drift). `scripts/check-doctor-drift.mjs` now runs `doctor --obedience` and treats obedience `[FAIL]` rows as drift, so the 6-hourly `dario-doctor-watch` files the dedup'd issue the morning behavior shifts — before any consumer notices. A deployed dario predating the flag ignores it and emits no rows, so the watch upgrade is safe to ship ahead of the container image. New e2e section in `test/e2e.mjs` covers the same probe per family; pure verdict helpers (`isObedientReply`, `extractMessageText`) are unit-tested in `test/doctor-obedience.mjs`.

## [4.8.66] - 2026-06-12

- **Client system prompts get explicit precedence framing in the merged block-3 system prompt.** A bare `\n\n` append after CC's persona silently stopped steering `claude-sonnet-4-6` (observed 2026-06-12 via a downstream agent's planner regression: the model answered the user's question instead of following the client's "return JSON" system instruction, 0/6 on a trivial obedience probe, deterministic, while haiku obeyed 6/6 on the identical merged body; the same shape had obeyed on sonnet the previous evening, pointing at an upstream serving-side shift, not a dario change). The merge now inserts `CLIENT_SYSTEM_PREFACE` ("the operator supplied the following task-specific instructions; they OVERRIDE conflicting general behavior above") between the persona and the client text, which restored sonnet obedience 6/6 in live probes. System-prompt content/length are not billing-classifier inputs (docs/research/system-prompt-classifier-study.md), so pool routing is unaffected. New test: `test/client-system-precedence.mjs`.

## [4.8.65] - 2026-06-12

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.174` → `2.1.175` for CC v2.1.175. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.64] - 2026-06-12

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.175` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.175 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.63] - 2026-06-12

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.173` → `2.1.174` for CC v2.1.174. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.62] - 2026-06-11

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [4.8.61] - 2026-06-11

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.172` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.172 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.60] - 2026-06-11

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.172` → `2.1.173` for CC v2.1.173. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.59] - 2026-06-10

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.170` → `2.1.172` for CC v2.1.172. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.58] - 2026-06-10

- **fix: auto-retry effort-capability 400s — older models meet pinned efforts gracefully.** The v4.8.57 autodetected catalog exposes models that predate the newer effort tiers (smoke catch, same day: `claude-opus-4-5-20251101` + the prod `DARIO_EFFORT=max` pin → 400 `"This model does not support effort level 'max'. Supported levels: high, low, medium."`). Same pattern as the context-1m and anthropic-beta rejection machinery: parse the supported set out of the 400 (`parseEffortRejection`), retry once with `output_config.effort` clamped to the strongest supported level (`bestSupportedEffort` — degrade as little as possible: xhigh > max > high > medium > low), and cache the supported set **per wire model** (effort support is a model property, not an account property) so the body-build path clamps up front on every later request. Value-only in-place mutation — JSON field order (a fingerprint surface) is untouched. When the 400 matches but the body has no `output_config.effort` to clamp, the original upstream error is forwarded unchanged. fable's effort intolerance is unaffected — it soft-refuses (200 + `stop_reason:"refusal"`), invisible to 400-based machinery, and stays handled by its measured `resolveEffort` clamp. New `test/effort-capability.mjs` (16 assertions); full suite 86/86. Lockfile re-synced in-PR this time.

## [4.8.57] - 2026-06-10

- **feat: upstream model autodetection — `/v1/models` reflects what Anthropic actually serves.** New `src/model-catalog.ts` asks `api.anthropic.com/v1/models` for the live model set (authenticated the same way the request path is: OAuth bearer, or `x-api-key` in `ANTHROPIC_UPSTREAM_API_KEY` mode), normalizes it (claude-only, legacy claude-3-x generations dropped, CC-style short ids preferred over dated duplicates, deterministic family-rank/version-desc order, unknown future families kept and ranked last — a brand-new family appears on the next refresh without a dario release), and serves it from a stale-while-revalidate TTL cache (1h, `DARIO_MODEL_CATALOG_TTL_MS`; failed fetches back off 5min). Every failure path — cold start offline, auth broken, upstream 4xx/5xx, empty/garbage listing — falls back to the baked list, so the route always answers and behaves exactly as before when upstream is unreachable. Catalog is prewarmed at proxy startup so the first client call is served from cache.

- **feat: ONE long-context rule for every model family.** `[1m]` handling was hand-sprinkled: the listing carried `claude-fable-5[1m]` but no opus/sonnet variants, and each `<family>1m` alias was pinned by hand — which had already drifted (`opus` → 4-8 since #389 while `opus1m` silently stayed on `claude-opus-4-7[1m]`). Now `longContextEligible()` is the single rule (every claude family takes a `[1m]` variant except haiku — real CC never offers 1M haiku), `withLongContextVariants()` generates the advertised variants from it (the listing now carries `claude-opus-4-8[1m]`, `claude-sonnet-4-6[1m]`, etc., exactly like fable), and `<family>1m` aliases are DERIVED as `resolve(<family>) + '[1m]'` so the pair can never disagree again. **Behavior change:** `opus1m` now resolves to `claude-opus-4-8[1m]` (was the stale `claude-opus-4-7[1m]`; pin `opus47` + send the `[1m]` id explicitly if you want the old target). Wire mechanics unchanged: `[1m]` stays a client-side label — base id + `context-1m-2025-08-07` on the wire, with the existing billing-rejection auto-retry.

- Family shorthands (`opus`, `sonnet`, `fable`, `haiku`, and their `1m` forms) resolve against the live catalog, so they track upstream releases automatically; the static alias map remains as the offline fallback and for the deliberate legacy pins (`opus47`, `opus46`). `--model` startup resolution now goes through the same path. New `test/model-catalog.mjs` (59 assertions); `test/provider-prefix.mjs` updated for the derived `opus1m`; full suite 85/85.

## [4.8.56] - 2026-06-10

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
- **fix(bake): strip model-conditional betas from the baked base set (issue #484 follow-up).** The drift *detection* fix made `computeDrift` ignore the `betaForModel()`-managed betas, but the *bake* path (`capture-and-bake.mjs`) still wrote the raw captured `anthropic_beta` verbatim — so an auto-rebake from a capture that rode `context-1m-2025-08-07` (the drift runner's capture does) re-introduced it to the base, undoing #475. The bake now runs the captured beta header through `stripModelConditionalBetas` (new export, shares `MODEL_CONDITIONAL_BETAS`) before writing, so a rebake produces only the real diff (e.g. dropping `afk-mode-2026-01-31`) and never re-adds the per-request betas. `test/bake-drift-report.mjs` +2 cases (88/88).

- **fix(drift-check): stop the perpetual false-positive auto-rebake loop (issue #484).** `cc-drift-template-watch.yml` re-fired every cycle because `computeDrift` compared the live `--check` capture against the bundle without accounting for two structural, non-drift differences: (1) the **model-conditional betas** `context-1m-2025-08-07` and `fallback-credit-2026-06-01`, which `betaForModel()` appends per-request and the baked base deliberately omits — so a capture carrying them read as "beta added" forever; and (2) the **environment-specific memory directory path** in the system prompt, which differs on every cross-OS bake (e.g. a Windows-baked bundle vs the Linux drift runner's `/root/...` capture). `computeDrift` now filters the `betaForModel()`-managed betas from both sides (new export `MODEL_CONDITIONAL_BETAS`) and normalizes the memory path before the system_prompt diff (new export `normalizeMemoryPath`). Genuine base-beta changes (e.g. `afk-mode` add/removal) and real prompt edits still surface. `test/bake-drift-report.mjs` extended (+6 cases, 81/81). Closes the regression-rebake loop that produced #476 and #483.

## [4.8.55] - 2026-06-09

- **docs: README refresh for the Fable 5 era.** Surfaces Claude Fable 5 across the README narrative (it was absent): the top banner now leads with fable-5 support + its undocumented wire quirks (required `fallback-credit` beta, high-effort soft-refusal, per-model beta tailoring vs CC v2.1.170); "What it routes" gains the full current lineup line; the silent-wire-change table is reframed as a running ledger with the Fable 5 launch and per-model `anthropic-beta` tailoring rows. Stats refreshed (~19.2k lines; 91 test files / 84 in the default suite). Docs only — publishes the current README to the npm package page.

## [4.8.54] - 2026-06-09

- **Finish baking Claude Fable 5 into every model listing.** fable-5 was already in the runtime listings (OpenAI `/v1/models`, the `fable`/`fable1m` short aliases, `dario doctor`'s probe matrix, pool family routing, the pricing table), but the **documented** model listings predated the v4.8.46 integration and still showed only opus/sonnet/haiku. Added fable (+ `[1m]` and the `fable`/`fable1m` shortcuts) to the README backend-routing table, `docs/usage.md`, `docs/commands.md`, and `docs/integrations/agent-compat.md`. Exported `OPENAI_MODELS_LIST` and added `test/fable-listings.mjs` (13 assertions) as a regression guard so fable can't silently fall out of `/v1/models` or the alias map. No functional change to request handling — listings/docs only.

- **Per-model `anthropic-beta` omissions — match real CC's model-tailored beta set.** The baked template is opus-4-8's full 9-beta list, which dario was sending for every model; real CC v2.1.170 sends fewer betas for lesser models (live capture, same binary/account, identical `--print -p hi` request shape, deterministic across trials): `claude-sonnet-4-6` → 8 betas (omits `mid-conversation-system-2026-04-07`), `claude-haiku-4-5` → 6 betas (also omits `effort-2025-11-24`). `betaForModel` now subtracts those per family. **Safe by construction:** all three models send the same 3 system blocks, so `mid-conversation-system` is a capability advertisement, not load-bearing; haiku already gets no `output_config.effort` body field, so dropping its effort beta restores consistency; and removing a beta can never provoke an upstream 400 (the runtime rejection cache only ever adds strips). Only the two families measured to omit them are touched — opus / fable / unknown models keep the full baked set. Closes the largest remaining wire-fidelity gap after the v4.8.52 v2.1.170 rebake. New exports `MID_CONVERSATION_SYSTEM_BETA`, `EFFORT_BETA`; `test/fable-beta.mjs` extended (37 assertions; full suite 83/83).

- **Wire-fidelity tuning to live CC v2.1.170** — closes the remaining outbound divergences surfaced by the 2026-06-09 fable replay-bisects:
  - **Template re-bake from live CC v2.1.170** (capture-first inspected, then baked): refreshed system prompt, `_version`/UA labels, and the beta set — which now includes `afk-mode-2026-01-31` (live CC sends it on every request; the v2.1.169 bundle predated it).
  - **Model-conditional betas now mirror CC exactly.** Live captures show `context-1m-2025-08-07` rides ONLY on `[1m]`-labelled requests and `fallback-credit-2026-06-01` ONLY on fable — so both are stripped from the baked base set and appended per-request by `betaForModel()` (the [1m] append respects the dario#36 long-context billing-rejection cache). Plain opus/sonnet requests no longer carry `context-1m` they never needed — same as real CC.
  - **Billing-tag version no longer contradicts the user-agent.** `detectCliVersion()` fell back to a hardcoded `2.1.100` when no local `claude` binary exists (every container deploy), so the spoofed billing block claimed `cc_version=2.1.100.x` while the replayed user-agent said `2.1.16x/17x` — an internally inconsistent version pair, itself a fingerprint anomaly. The fallback is now the bundled template's `_version`, keeping the pair consistent and current with the bake.

## [4.8.51] - 2026-06-09

- **`POST /v1/messages/count_tokens` is proxied now (was 403).** The SSRF path allowlist only knew `/v1/messages`, `/v1/chat/completions`, and `/v1/complete`, so any client counting tokens through dario (Anthropic SDKs call this routinely) got dario's own `Forbidden` — surfaced by the fable test battery. The route forwards **thin**: OAuth swap + model-id normalization (`[1m]` label strip — the literal id 404s here exactly as on /v1/messages) but **no template injection**, because the endpoint counts the *client's own* prompt — bolting on CC's system/tools/effort would distort the count, and `output_config` isn't a count_tokens request field. Beta header is passthrough-style (`oauth-2025-04-20` + client betas); `?beta=true` stays a /v1/messages-only affordance. Allowlist refactored into pure `resolveProxyTarget()` with unit coverage (`test/count-tokens-route.mjs`).

## [4.8.50] - 2026-06-09

- **Fable multi-turn chat works for tool-less clients (OpenAI-compat, plain Messages chat).** Replay bisect on the deployed proxy: fable soft-refuses CC-shaped requests that combine **zero tools + an assistant turn in history** (200 + `stop_reason: "refusal"`, empty content — deterministic), while the byte-identical body WITH CC's tool array answers; single-turn and tool-carrying requests were never affected. Real CC always sends its tool array, so zero-tools was already a fingerprint divergence (the `--merge-tools` docs note as much) — fable is just the first model to punish it. Fix: tool-less requests on the fable family now emit the CC base tool array pinned with `tool_choice: {type: "none"}` so the model cannot call tools the client never declared (verified necessary: without the pin it emits a spurious WebFetch `tool_use` on a weather question). Other families keep the legacy tool-less shape. Client-supplied tools behave exactly as before.

## [4.8.49] - 2026-06-09

- **`[1m]` model ids work now — they 404'd upstream on every family.** Live capture (CC v2.1.170, `--model 'claude-fable-5[1m]'`): the `[1m]` form is a client-side LABEL — real CC puts the **base** model id on the wire and adds the `context-1m-2025-08-07` beta; the literal `X[1m]` id is not a valid wire model (`not_found_error: model: claude-sonnet-4-6[1m]`). dario forwarded it verbatim, so `opus1m`/`sonnet1m`/`fable1m` aliases (and any client passing an `[1m]` id) always 404'd. New `stripContext1mTag()` strips the tag at the template seam; the context-1m beta is already in the template beta set, and the existing long-context billing auto-retry (dario#36) still governs accounts without Extra Usage — on those, requests gracefully run at the standard window. Family-aware logic (per-model buckets, fable beta/effort) keeps seeing the user's `[1m]` intent.

## [4.8.48] - 2026-06-09

- **Fable effort clamp — `max`/`xhigh` → `high` on the fable family (the actual fix for the fable refusal; 4.8.47 was necessary but not sufficient).** Live replay bisect on the deployed proxy (real-CC-captured fable request body replayed through passthrough, one field mutated at a time): fable-5 **soft-refuses `effort: max` and `effort: xhigh`** — 200 with `stop_reason: "refusal"` and empty content, not a 400 — while `high` answers normally; the stale billing-tag version and stripped tools were ruled out as causes. 4.8.47's per-family *default* never engaged on deployments that pin `--effort`/`DARIO_EFFORT` (the documented `max` recommendation, which most fleets use), so every pinned deployment still refused. `resolveEffort` now clamps any resolved `max`/`xhigh` to `high` on fable only — pins, `ultracode`, and `client`-mode passthrough included; every other family keeps the pinned value untouched.

## [4.8.47] - 2026-06-09

- **Fable 5 actually answers now (fixes the 100%-refusal gate that 4.8.46 left).** Post-4.8.46 live verification on the deployed proxy: `claude-fable-5` requests returned 200 with `stop_reason: "refusal"` and empty content on EVERY prompt (even "what is 2+2"), while opus/sonnet through the same proxy answered normally. Live captures of real CC v2.1.170 (capture-full-body, fable vs opus from the same binary/account) isolated two fable-only wire deltas, both now mirrored:
  - **`fallback-credit-2026-06-01` beta** — real CC appends it on fable requests only; subscription traffic on fable without it is soft-refused upstream. New `betaForModel()` appends it model-conditionally at the proxy seam (other families' beta set byte-identical to before; client-supplied and operator-pinned betas unaffected). Unit-tested in `test/fable-beta.mjs`.
  - **Effort default `high` on fable** — CC's print-mode default for fable is `high` (`xhigh` on opus in the same capture). `resolveEffort()` gains a model param: unset-flag default is now `high` for fable, still `max` for everything else; explicit `--effort` / `DARIO_EFFORT` / `client` mode pin exactly as before.

## [4.8.46] - 2026-06-09

- **Claude Fable 5 support** — full integration of Anthropic's new flagship family across every model-aware seam:
  - **Adaptive-thinking gate** (`supportsAdaptiveThinking`): `fable` added to both family regexes, so `claude-fable-5` / `claude-fable-5[1m]` get `thinking:{type:"adaptive"}` like real CC sends (the default-deny gate was silently omitting thinking blocks for the whole family).
  - **Pool routing** (`modelFamily`): `fable` family token recognized, so per-model 7d buckets (`7d_fable`, captured automatically by the generic header parser) actually inform account routing, and `doctor --usage` probes the family (`claude-fable-5` added to the probe matrix).
  - **Aliases**: `fable` → `claude-fable-5`, `fable1m` → `claude-fable-5[1m]` (Cursor BYOK `claude:fable` shorthand works).
  - **OpenAI-compat**: `claude-fable-5` + `claude-fable-5[1m]` listed in `/v1/models`.
  - **Analytics**: pricing entry (assumed at flagship/opus-4-8 rate until official per-token pricing is published — display-only burn-rate). Also fixes a latent bug where `[1m]` model ids (`claude-opus-4-7[1m]`, …) fell through to the sonnet fallback rate — the trailing context tag is now stripped before the pricing lookup.
  - Effort suffixes (`fable:xhigh`, `claude-fable-5-high`) and the `[1m]` long-context tag already worked family-agnostically; locked in by tests (`adaptive-thinking-gate`, `provider-prefix`, `per-model-buckets`).

## [4.8.45] - 2026-06-09

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.169` → `2.1.170` for CC v2.1.170. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.44] - 2026-06-09

- **Template label refresh** — `_version`, `_supportedMaxTested`, and the `user-agent` header bumped to `2.1.169` to track `@anthropic-ai/claude-code@latest`. The live wire shape is unchanged — cc-drift-template-watch ran `capture-and-bake --check` against live CC v2.1.169 and found zero shape drift vs the bundle — so this is a label refresh, not a re-capture (`_captured` stays at the last real capture). Auto-merged; clears the `sdk-drift` early-warning signal.
## [4.8.43] - 2026-06-08

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.168` → `2.1.169` for CC v2.1.169. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.

## [4.8.42] - 2026-06-07

- **docs:** adds the README critical-update banner (see #457) — pointing to the pre-4.8.39 silent content-corruption fix and the 4.8.41 prompt-caching win. **No code change from 4.8.41**; this release exists only to surface the banner on the npm package page (npm caches the README from the last publish). Functionally identical to 4.8.41.

## [4.8.41] - 2026-06-07

- **CC-style prompt caching on tools + conversation (long sessions stop burning the Max window).** dario cached only the system prompt and *stripped* every message `cache_control`, so the tools schema (10–20KB) and the entire growing conversation re-billed as **fresh input every turn**. Fleet cache-read ran ~1.9% vs Claude Code's ~70–90%, draining the Max 5h/7d token window 10–50× faster — which is why long agentic sessions hit a wall through dario that real CC sails through. New `applyCcPromptCaching()` (applied at the proxy seam, after `buildCCRequest`) mirrors CC's breakpoints: caches the **last tool** + a rolling breakpoint on the **last message**, for the 4-breakpoint Anthropic max (2 system + 1 tools + 1 conversation). `buildCCRequest` stays pure. Opt-out: `DARIO_SKIP_FIELDS=prompt_cache`. **Measured** on an identical 4-turn conversation (live vs fixed): fresh input **1750 → 12 tokens (−99%)**, session cache-read **70% → 100%**, and per-turn fresh input goes from growing (19→1194) to flat (3) — the gap widens with session length. Unit + integration coverage in `test/prompt-caching.mjs`. This also tightens wire fidelity: CC genuinely caches tools + conversation, so *not* caching them was itself a divergence from CC.

## [4.8.40] - 2026-06-07

- **`ANTHROPIC_UPSTREAM_API_KEY` — forward upstream via the per-token API pool instead of the Pro/Max OAuth.** When set, dario authenticates to `api.anthropic.com` with `x-api-key` (standard per-token billing) and bypasses OAuth/`getAccessToken` + the account pool entirely; default (unset) keeps the subscription-OAuth behavior unchanged. Env-only (never a CLI flag, so the key never lands in `ps`/argv). Pure `upstreamAuthHeaders()` helper is unit-tested (`test/upstream-api-key.mjs`). **Unblocks the self-hosted compat suite:** `compat-test-self-hosted.yml` now routes the suite *through* dario (forwarding per-token) instead of hitting Anthropic directly — so the **Passthrough Verification** (no-injection, client-betas-preserved) and **OpenAI Compat** sections actually run pre-merge instead of being skipped. The OAuth subscription pool's ~3/min cap (which made routed compat permanently red and forced the old direct-Anthropic mode) no longer applies.

## [4.8.39] - 2026-06-07

- **Content scrub no longer corrupts the user's code/data (the `continue;` → `;` bug).** `scrubFrameworkIdentifiers` masks framework/product identifiers (Cursor, Cline, Aider, Continue, Cody, …) so non-CC clients aren't fingerprinted upstream — but it was applied to **message content** with the full `FRAMEWORK_PATTERNS` set, including bare words that double as code tokens. The JavaScript keyword **`continue`** (also Continue.dev) was stripped from source code, turning `continue;` into a bare `;`; downstream code analysis then reported a bare-semicolon "no-op" bug that **the proxy itself had introduced** (it also corrupts `cursor`, `gateway`, `openai`, `hermes`, etc.). Message content now scrubs with a **content-safe subset** (`scrubFrameworkIdentifiersInContent`) — only distinctive multi-token product names that never occur verbatim in real code; `powered by …` / `gateway` and other content-corrupting patterns are no longer applied to content. The **system-prompt** identity scrub keeps the full set unchanged. A proxy must not mutate the user's payload. Regression + live-verified integration coverage in `test/scrub-content-keywords.mjs`.

## [4.8.38] - 2026-06-07

- **sdk-drift label-only autofix** — `cc-drift-template-watch.yml` now self-closes the `sdk-drift` loop for the common "patch release, identical wire shape" case. `capture-and-bake.mjs --check` gains exit code `3` (label-only drift: `computeDrift` empty but bundled `_version` lags live CC); the workflow runs the new `scripts/label-sync.mjs` to bump only the version-label fields (`_version`, `_supportedMaxTested`, the `user-agent` version token — never the wire shape), then opens a `bot/template-label-*` PR with **auto-merge** enabled. Safe to auto-merge because the empty `computeDrift` proves the shape is byte-identical at the live version — the same deterministic-bump class `cc-drift-watch.yml` already auto-merges for `maxTested`. Replaces the recurring hand PR (#418 / #427 / #451). Pure `bumpTemplateLabels` helper unit-tested in `test/label-sync.mjs`.

## [4.8.37] - 2026-06-07

- **Template version-label bump** — `_version`, `_supportedMaxTested`, and the `user-agent` header value → `2.1.168` to track `@anthropic-ai/claude-code@latest`. The wire shape is unchanged (`cc-drift-template-watch` reported zero shape drift capturing live CC v2.1.168 on 2026-06-07), so this is a label refresh, not a re-capture — `_captured` is intentionally left at the last real capture. `_supportedMaxTested` rides along so the startup "newer CC than tested" warning no longer false-fires for 2.1.168 users. Clears the `sdk-drift` signal ([#445](https://github.com/askalf/dario/issues/445)).

## [4.8.36] - 2026-06-07

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.167` → `2.1.168` for CC v2.1.168. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.35] - 2026-06-06

- **Prefer IPv4 for the Anthropic upstream (`dns.setDefaultResultOrder('ipv4first')` at proxy startup)** — `api.anthropic.com` publishes both A and AAAA records; in a container with no IPv6 egress (e.g. a default Docker bridge network) Node's default `verbatim` order tries the AAAA address first → `ENETUNREACH`/hang → every upstream `fetch` times out (`Proxy error: The operation timed out`) while `/health` still returns 200. This silently took down a self-hosted SDK fleet routing all LLM calls through dario. `startProxy()` now defaults the DNS result order to `ipv4first` (Node built-in fetch/undici honors it). Override with `DARIO_DNS_RESULT_ORDER=verbatim|ipv6first` on IPv6-only / dual-stack hosts; the active order is logged under `--verbose`.

## [4.8.34] - 2026-06-06

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.165` → `2.1.167` for CC v2.1.167. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.33] - 2026-06-05

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.163` → `2.1.165` for CC v2.1.165. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.32] - 2026-06-04

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.162` → `2.1.163` for CC v2.1.163. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.31] - 2026-06-04

- **Restore `--system-prompt` strip on the compact CC prompt + refresh a stale alias test** — `system-prompt-modes` exposed that `resolveSystemPrompt('partial'/'aggressive')` had silently degraded to verbatim: its strip targeted the old verbose prompt (`# Tone and style`, `# Doing tasks` bullets, `# Executing actions with care`), none of which exist in CC 2.1.x's compact prompt. `stripBehavioralConstraints` now also targets the compact prompt — `partial` swaps the comment-density / match-surrounding-style line for the positive "be thorough" instruction; `aggressive` additionally removes the `IMPORTANT:` RLHF line and the hard-to-reverse caution paragraph. Legacy patterns stay as no-op fallbacks. Separately, `provider-prefix` expected `opus → claude-opus-4-7`, stale since the opus 4.8 release (the alias resolves to `claude-opus-4-8`); fixed and `opus47` legacy-pin coverage added. `npm test` is green again (77/77).
## [4.8.30] - 2026-06-04

- **Scrub the POSIX `~/.claude/projects` path slug** — the template scrubber normalized Windows / `C--Users-` home paths but not the POSIX flattened project slug, so the self-hosted-runner bake left `/root/.claude/projects/-root-actions-runner--work-dario-dario/memory/` in the bundled `# Memory` section: a host-path leak on every fresh install's first request, and a source of benign per-working-directory `--check` drift. `scrubText` now collapses the slug to `.claude/projects/project/` under any home (incl. `/root`), `findUserPathHits` gains a matching detector, and the shipped bundle is re-scrubbed. Forward-slash anchored, so the Windows backslash form is untouched.
## [4.8.29] - 2026-06-04

- **Glob/Grep are platform-scoped** — `Glob` and `Grep` join `PowerShell` in `PLATFORM_ONLY_TOOLS` (win32). CC v2.1.162 advertises them on Windows CC but drops them on POSIX (steering the agent to shell `find`/`grep`), so the v4.8.28 re-bake on the Linux runner silently culled them from the bundled union — degrading the Windows fallback to a 28-tool POSIX shape. They are now preserved across bakes and filtered to win32 clients, restoring the 30-tool Windows wire shape. A POSIX `capture-and-bake --check` once again reports no drift.
## [4.8.28] - 2026-06-04

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [4.8.27] - 2026-06-03

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.161` → `2.1.162` for CC v2.1.162. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.26] - 2026-06-02

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.160` → `2.1.161` for CC v2.1.161. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.25] - 2026-06-02

- **Template version-label bump** — `_version` + the `user-agent` header value → `2.1.160` to track `@anthropic-ai/claude-code@latest`. The wire shape is unchanged (`cc-drift-template-watch` reports zero shape drift vs live CC), so this is a label refresh, not a re-capture — `_captured` is intentionally left at the last real capture. Clears the `sdk-drift` signal ([#426](https://github.com/askalf/dario/issues/426)).

## [4.8.24] - 2026-06-02

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.159` → `2.1.160` for CC v2.1.160. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.23] - 2026-06-01

- **Effort via model-name suffix** ([#419](https://github.com/askalf/dario/issues/419)) — OpenAI-compatible clients that can't set `output_config.effort` (e.g. Cursor) can now pick reasoning effort by model name: `anthropic:opus-4-8:high` / `claude:opus-4-8:high` (colon) or Cursor-style `claude-opus-4-8-high` (hyphen). Levels `low|medium|high|xhigh|max` (plus `ultracode`). Parsed per-request and takes precedence over the global `--effort` flag; Claude-routed models only — OpenAI-bound models keep their own `-high`/`-low` suffixes for the OpenAI backend.

## [4.8.22] - 2026-05-31

- **Template version-label bump** — `_version` + the `user-agent` header value → `2.1.159` to track `@anthropic-ai/claude-code@latest`. The wire shape is unchanged (`cc-drift-template-watch` reports zero shape drift vs live CC), so this is a label refresh, not a re-capture — `_captured` is intentionally left at the last real capture. Clears the `sdk-drift` signal ([#411](https://github.com/askalf/dario/issues/411)).

## [4.8.21] - 2026-05-31

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.158` → `2.1.159` for CC v2.1.159. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.20] - 2026-05-31

- **Default effort → `max` (was `xhigh`)** — the unset `output_config.effort` default is now `max`, the highest *universally-supported* level. `xhigh` is Opus-only, so a fresh `npx @askalf/dario` on Sonnet/Haiku-class models 400'd ("does not support effort level 'xhigh'"). `max` is accepted by every model and still routes to the subscription pool (verified `representative-claim=five_hour` on Opus + Sonnet). Power users wanting Opus's extra tier set `--effort=xhigh` / `DARIO_EFFORT=xhigh`. (`resolveEffort` default + client-mode fallback.)

## [4.8.19] - 2026-05-30

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.157` → `2.1.158` for CC v2.1.158. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.18] - 2026-05-29

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.156` → `2.1.157` for CC v2.1.157. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.17] - 2026-05-29

- **Template rebake** — re-captured `src/cc-template-data.json` after cc-drift-template-watch detected wire-fingerprint drift against a live CC capture. Bundled fallback template now matches the current CC wire shape.
## [4.8.16] - 2026-05-29

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.154` → `2.1.156` for CC v2.1.156. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.13] - 2026-05-28

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.153` → `2.1.154` for CC v2.1.154. Auto-drafted by `cc-drift-watch.yml`. Template re-capture, if needed, is auto-handled by `cc-drift-template-watch.yml`.
## [4.8.11] - 2026-05-28

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.152` → `2.1.153` for CC v2.1.153. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [4.8.10] - 2026-05-27

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.150` → `2.1.152` for CC v2.1.152. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [4.8.9] - 2026-05-23

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.149` → `2.1.150` for CC v2.1.150. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [4.8.8] - 2026-05-22

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.148` → `2.1.149` for CC v2.1.149. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [4.8.7] - 2026-05-22

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.147` → `2.1.148` for CC v2.1.148. Supersedes the blocked bot PR #359 (CI doesn't run on bot-opened branches due to GITHUB_TOKEN-attributed event suppression — same blocker that affected #352 / #356). Closes cc-drift issue #358.

## [4.8.6] - 2026-05-21

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.145` → `2.1.147` for CC v2.1.146 + v2.1.147 (rolled together; v2.1.147 is a strict superset of v2.1.146). Rolls up cc-drift issues #351 + #355 and supersedes the conflicted bot PRs #352 + #356. Bundled template was last re-captured at v2.1.143 (2026-05-17, 4d old); doctor's background live-fingerprint refresh handles the live-side drift, no template bake needed.

## [4.8.5] - 2026-05-21

### Added — `dario doctor` Identity drift check (#353)

New "Identity" row in `dario doctor` that compares each pool account's stored `{deviceId, accountUuid}` snapshot against the live `~/.claude.json` and warns on drift:

```
  [ OK  ]  Identity  2/2 pool accounts match ~/.claude.json (userID=d4f7c0a1…)
  [WARN ]  Identity  1/2 pool accounts drifted from ~/.claude.json — re-run `dario accounts add <alias>` to refresh the stored snapshot
```

Drift surfaces silently as `authentication_error` 401 from Anthropic on **non-Haiku** models when an OAuth bearer no longer matches the `metadata.user_id` the proxy builds from the live `.claude.json`. Haiku is more permissive and tolerates the mismatch, which makes the failure mode look intermittent and account-tier-shaped even though it's an identity-staleness bug. The new check turns that into a one-second diagnostic.

The comparison is factored into a pure exported function `checkIdentityDrift({live, poolAccounts})` so all branches are unit-testable without filesystem fixtures.

Out of scope (follow-up): single-account mode can't detect bearer-vs-`.claude.json` drift locally because dario stores no baseline alongside `~/.dario/credentials.json` — the proxy reads identity live per-request. Two future paths discussed in the PR: opt-in `dario doctor --identity` network probe, or snapshot identity at login time.

## [4.8.4] - 2026-05-19

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.144` → `2.1.145` for CC v2.1.145. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [4.8.3] - 2026-05-19

### Added — `--honor-client-thinking` for non-CC SDK clients

New flag (env: `DARIO_HONOR_CLIENT_THINKING=1`) makes dario pass the client body's `thinking` field through to upstream instead of overwriting it with the default CC-style `{type:"adaptive"}`. SDK clients (apps calling dario via the Anthropic SDK) can now explicitly enable extended thinking with their own budget:

```js
fetch('http://dario:3456/v1/messages', {
  method: 'POST',
  body: JSON.stringify({
    model: 'claude-opus-4-7',
    thinking: { type: 'enabled', budget_tokens: 8000 },
    messages: [...],
  }),
});
```

Without the flag, CC's `{type:"adaptive"}` shape is forced (correct for CC clients, but doesn't expose the budget knob to non-CC clients and forces newer 4.6-era models even when older Opus/Sonnet 4-5 endpoints would accept the public-API `{type:"enabled"}` shape).

When honored, dario suppresses its paired `context_management.clear_thinking_20251015` edit — that edit is tuned for `type:"adaptive"` and pairing it with `type:"enabled"` 400s upstream (`"clear_thinking_* strategy requires thinking to be enabled or adaptive"`). The client takes responsibility for the request shape as a whole. Output `effort` injection is unchanged.

No effect on Haiku (skips thinking by construction) or when the client omits `thinking`. CC clients are unaffected. Headers, beta flags, metadata, OAuth identity, billing pool routing all intact.

## [4.8.2] - 2026-05-19

- **Fix — streaming token capture on single-account installs (#335).** The streaming SSE token parser in `proxy.ts` was gated on `poolAccount` being non-null. In single-account mode `poolAccount` is always null, so the parser never ran. Every streaming request landed in `/analytics` with `inputTokens=0 outputTokens=0 estimatedCost=0` — broke per-model and per-window token totals on every single-account install whose clients stream (Claude Code, Anthropic SDK, OpenAI-shim path). Drop the pool gate so token accumulators are filled in single-account mode too. Also capture thinking tokens from streaming `content_block_delta` events with `delta.type === 'thinking_delta'` (was hardcoded to 0).

## [4.8.1] - 2026-05-19

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.143` → `2.1.144` for CC v2.1.144. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [4.8.0] - 2026-05-18

### Added — `--skip-fields=<csv>` for opting out of CC body injections (#325)

New flag (env: `DARIO_SKIP_FIELDS`) suppresses specific CC body-field injections on outbound requests. Allowed values: `thinking`, `context_management`, `output_config`.

When an upstream model 400s on one of these fields with `"Extra inputs are not permitted"`, the operator can list the offending field name(s) and dario will skip the injection while keeping every other piece of CC fingerprinting intact — headers, beta flags, metadata, OAuth bearer, user-agent. Max billing pool routing depends on the headers (`x-app: cli` + the captured beta set + OAuth identity), not the body field set, so suppressing one body field does not move traffic to the Agent SDK pool.

Surfaced 2026-05-18 with a non-CC client (an agent runtime using the Anthropic SDK directly) routed through dario to `claude-sonnet-4-6`: `context_management` rejected at schema validation despite the `context-management-2025-06-27` beta header being present in the outbound request. Same client got past `output_config` rejection by setting `DARIO_EFFORT=max` (the model accepts `max` but not the CC-default `xhigh`). The `--skip-fields` flag handles the broader pattern uniformly so future model-side validation tightening doesn't require new env vars per field.

Unrecognized values are dropped with a warn at startup — typo doesn't quietly disable nothing. Haiku continues to skip all three fields by construction (existing behavior; the new flag is for non-Haiku models).

## [4.7.2] - 2026-05-18

### Added — workflow_dispatch override inputs for canary + liveness validation

Three joints in the drift-detection loop have working code but had not been observed firing in production: the PAT-equipped auto-rebake → compat-test gate, the canary alert-open path, and the liveness alert-open path. The PAT joint validates naturally on the next real Class B drift event. The other two would otherwise require either synthesizing a real failure (pollutes the issue tracker) or waiting for an 8h watcher outage (operationally costly). v4.7.2 adds dispatch-time override inputs so we can exercise both alert paths on demand without production state pollution.

**`cc-billing-classifier-canary.yml`** — new `workflow_dispatch.inputs.force_status` (choice: `''` | `pass` | `fail` | `warn`). When set, the verdict is overridden to the chosen value with a synthetic `claim` value (`forced-fail` etc.) so it's clear in the issue body this was a validation run. Real probe still runs but its result is replaced. The override is only readable on `workflow_dispatch`; scheduled runs see an empty string and ignore it.

**`cc-drift-watcher-liveness.yml`** — new `workflow_dispatch.inputs.force_threshold_hours` (string). When set, overrides the hardcoded 8h threshold. Dispatching with `force_threshold_hours=1` against a watcher that last ran 2h ago will trip the threshold and exercise the alert-open path. Scheduled runs see empty string → 8h.

### Validation procedure

```bash
# Exercise canary alert-open path:
gh workflow run cc-billing-classifier-canary.yml --ref master -f force_status=fail
# → opens labeled `cc-billing-canary` alert. Next scheduled run with real
#   subscription verdict auto-closes it.

# Exercise liveness alert-open path:
gh workflow run cc-drift-watcher-liveness.yml --ref master -f force_threshold_hours=1
# → opens labeled `cc-watcher-liveness` alert. Next scheduled run with
#   default 8h threshold auto-closes (watcher's been within 2-4h all session).
```

Both forced runs leave behind a brief auto-closed alert in the closed-issues list — these are the receipts that the alert paths work end-to-end. The validation runs themselves are marked with `::warning::force_status=…` in the workflow log so they're distinguishable from real fires later.

### Why a patch

Pure additive validation capability. No behavior change on scheduled runs (the inputs are only populated on `workflow_dispatch`). No `src/` changes. No new tests (the override paths are exercised by their own existence — dispatching them is the test).

### Internal

- Two workflow files modified (`cc-billing-classifier-canary.yml`, `cc-drift-watcher-liveness.yml`)
- ~10 added lines per workflow (input declaration + conditional read)
- No `src/` edits
- 75/75 default suite green

## [4.7.1] - 2026-05-18

### Fixed — liveness alarm now actually alerts

Overnight observation surfaced two latent bugs in the v4.4.2 liveness alarm. The workflow had been "firing" successfully (running every 2h on schedule) and **correctly detecting that the class-B watcher was lagging behind threshold** — but failing before it could open a `cc-watcher-liveness` issue. So the alarm was silently broken: the watcher could have actually been offline and no alert would have surfaced.

**Bug 1 — Missing `actions/checkout`.** The workflow shelled out to `gh issue list` / `gh issue create` without first checking out the repo. `gh` resolves the target repository by reading `.git/config` from the working directory; without a git context, it fails with `fatal: not a git repository`. The workflow exited 1 immediately after correctly logging `Last successful watcher run: ... (4 hours ago, threshold 3h)`.

**Bug 2 — Threshold set against fictional cadence.** I sized the 3h threshold against the *declared* `*/30 * * * *` cron (= 6 missed cycles), but GitHub Actions' free-tier cron scheduler is best-effort, not guaranteed. The observed cadence of the class-B watcher on this repo is every 2-4 hours, not 30 min. So even *healthy* watcher state would trip the 3h threshold ~half the time.

### Fix

- Add `actions/checkout@v6.0.2` to the start of the job. Provides the `.git` directory `gh` needs.
- Bump `THRESHOLD_HOURS` from `3` to `8`. Absorbs the observed 2-4h scheduler skew while still catching real outages (anything past 8h of silence is signal, not noise).
- Update alert-body text to describe both the declared and observed cadence so an investigator reading the alert understands the threshold rationale.

### Documented — scheduler reality

`docs/drift-monitor.md`'s "Runner credential rate-limit headroom" section gains an explicit *Observed cadence* column distinguishing declared cron from real-world cron. Plus a paragraph stating: GitHub Actions free-tier cron is best-effort; if you need sub-hour SLA, self-host both the runner and the cron driver.

### Why a patch

Operational hardening — same shape as v4.4.1 / v4.6.1 / v4.6.2 / v4.6.3 / v4.6.5. Workflow + docs only, no `src/` change. The previous behavior wasn't producing false alarms (the workflow exited 1 before opening any issue), but it also wasn't producing real ones; the alarm was effectively a no-op for the entire window from v4.4.2 (2026-05-17) through v4.7.0.

### Internal

- One workflow file (`cc-drift-watcher-liveness.yml`): adds checkout step + threshold bump + body-text refinement
- `docs/drift-monitor.md`: explicit declared-vs-observed cadence column + scheduler-reality paragraph
- No `src/` edits, no test changes
- 75/75 default suite green

## [4.7.0] - 2026-05-18

### Added — auto-rebake PRs and drift issues lead with a structured verdict

PR #317 (tonight's first real-world auto-rebake) demonstrated the v4.4.0 → v4.5.0 → v4.6.5 chain works end-to-end. It also surfaced an ergonomic gap: the PR body opened with raw `[bake]` log output, then a unified-line diff. A reviewer had to read ~60 lines of detail to decide ship-or-investigate. The common case (text-only system_prompt drift, ship it) was indistinguishable at a glance from the rare case (tools removed, body_field_order changed, investigate).

v4.7.0 leads with a one-line verdict + per-axis bullet breakdown.

### Mechanism

`scripts/drift-report.mjs` gains two new exports:

- **`interpretDrift(diff)`** — classifies the slot-level diff into a structured summary: `toolsAdded`, `toolsRemoved`, `betasAdded`, `betasRemoved`, `systemPromptDelta`, `agentIdentityChanged`, `bodyFieldOrderChanged`, `headerOrderChanged`, plus a single `verdict`:
  - `'benign'` — text-only drift (system_prompt / agent_identity content), no structural shifts. The 90%+ case.
  - `'moderate'` — tools added, betas changed, agent_identity changed. Probably ship, worth a closer read.
  - `'substantive'` — **tools removed**, body_field_order or header_order changed. Don't auto-trust; these can break canonical-rebuild paths.
  - Verdict ladder is conservative — substantive dominates moderate dominates benign — so when tool-removed and tool-added land in the same drift, the verdict is `substantive`.
- **`formatDriftSummary(interpretation)`** — renders the structured summary as markdown for direct embedding in PR + issue bodies. Leads with `**Verdict:** ✅ Benign` / `🟡 Moderate` / `🔴 Substantive`, then per-axis bullets with brief context (e.g., "⚠ can break canonical-rebuild paths" next to tools-removed).

### Wiring

- `scripts/capture-and-bake.mjs --check`: prints the verdict-led summary before the unified-line detail. Also writes `drift-summary.md` to disk so the workflow can drop it into PR/issue bodies without grep-parsing the `[bake]`-prefixed log output.
- `.github/workflows/cc-drift-template-watch.yml`: both the auto-rebake PR body and the drift tracking issue body lead with a "### Summary" section (the contents of `drift-summary.md`) before the existing "### Drift report" code block. Guarded by `[ -f drift-summary.md ]` so the workflow stays compatible with pre-v4.7.0 bakes.

### Reviewer-ergonomics example

What a reviewer sees on the next class-B drift PR, before reading any detail:

> **Verdict:** ✅ Benign
> - **system_prompt:** -2107 chars net (text-content drift — see unified diff below)

That's enough for the common case. Click merge. The unified diff stays inline below for the unusual cases where the slot-level signal isn't enough.

### Tests

`test/bake-drift-report.mjs` gains 12 new headers (20-31) / 27 assertions covering empty-diff verdict, per-slot verdict promotions, multi-axis aggregation, comma-split parsing of tool/beta lists, `formatDriftSummary` emoji + label + bullet rendering across the three verdicts. **69/69 file tests pass; 75/75 full suite green.**

### Why a minor bump

New observable surface in workflow-embedded artifacts (auto-rebake PR bodies, drift issue bodies, `--check` log output) plus two new public exports from `scripts/drift-report.mjs`. Anyone monitoring repo activity sees a structurally different shape. The exit codes (`--check` 0/1/2) and existing detail format are unchanged — purely additive.

### Internal

- One new function + one new helper in `scripts/drift-report.mjs` (+114 lines)
- `capture-and-bake.mjs --check`: writes `drift-summary.md` alongside `drift-output.txt`
- Workflow body composition gains 5 lines of conditional `cat drift-summary.md`
- `test/bake-drift-report.mjs`: 12 new headers, 27 new assertions
- No `src/` edits

## [4.6.5] - 2026-05-17

### Fixed — auto-rebake PRs now eligible for compat-test gating (optional PAT)

The first real-world class-B drift event today exposed a gap in the v4.4.0 design. When the watcher fired at 23:47 UTC, opened [PR #317](https://github.com/askalf/dario/pull/317) via `gh pr create`, and we went to merge it — branch protection blocked the merge because the **required compat-test check had never fired**. Compat-test (which lives in `pull_request:`) didn't observe the bot's PR at all.

**Cause.** GitHub Actions has a deliberate security restriction: workflows authenticated by the default `GITHUB_TOKEN` cannot trigger downstream workflow runs ([docs](https://docs.github.com/en/actions/security-for-github-actions/security-guides/automatic-token-authentication#using-the-github_token-in-a-workflow)). The auto-rebake PR was therefore invisible to compat-test, and the validation gate the v4.4.0 CHANGELOG promised was effectively bypassed for every auto-rebake PR.

**Fix.** [`cc-drift-template-watch.yml`](.github/workflows/cc-drift-template-watch.yml)'s `Auto-rebake + open PR` step now reads `GH_TOKEN: ${{ secrets.DARIO_DRIFT_BOT_PAT || secrets.GITHUB_TOKEN }}` — preferring a maintainer-supplied PAT if present, falling back to GITHUB_TOKEN if not. PRs created with a PAT are treated as a regular user action by Actions, so `pull_request:` triggers fire normally and compat-test gets to run.

**Setup** (one-time, [`docs/drift-monitor.md`](docs/drift-monitor.md)):

1. Generate a fine-grained PAT at `github.com/settings/personal-access-tokens/new` scoped to this repo with `Contents: write`, `Pull requests: write`, `Issues: write`.
2. Add it as repo secret `DARIO_DRIFT_BOT_PAT`.
3. Next drift event proves it: the bot PR will have a `compat` check alongside the others.

The fallback to `GITHUB_TOKEN` exists so the watcher keeps working pre-PAT setup — operators can defer this without breaking the loop. The cost of deferring is "auto-rebake PRs need human-only review" (which is how PR #317 was actually merged tonight, with `--admin` to bypass the blocking required-check policy).

### What PR #317 proved

This was the first real-world execution of the v4.4.0 → v4.5.0 → v4.6.4 chain in production. Cycle: 23:47:27 UTC drift detected → bot opens [PR #317](https://github.com/askalf/dario/pull/317) with unified-line diff inline → human reviews (substantively non-trivial change: AskUserQuestion gained a new "Preview feature" section, "Executing actions with care" condensed from 4 paragraphs to 1 sentence, "clarifying question has a cost" guidance added) → human merges (admin override due to the gap fixed here) → 23:55:36 UTC watcher cycle confirms exit 0 → auto-closes [issue #318](https://github.com/askalf/dario/issues/318). Full receipt: 8 minutes from drift to fix to closure.

### Why a patch

Same shape as v4.4.1 / v4.6.1 / v4.6.2 / v4.6.3 — operational hardening on the workflow surface. No code change, no test change, just the workflow env line + docs. The fallback preserves the pre-v4.6.5 behavior for operators who haven't set up the PAT yet.

### Internal

- One workflow line changed (`cc-drift-template-watch.yml` GH_TOKEN env on the Auto-rebake step)
- `docs/drift-monitor.md`: new section "Optional: PAT for downstream workflow triggers"
- No `src/` edits
- 75/75 default suite green

## [4.6.4] - 2026-05-17

### Updated — README + GitHub repo description reflect three-class drift

The README's drift-detection narrative had been stuck at v4.2.2's "two-class drift detection, two watchers" framing — stale since v4.6.0 added Class C (classifier-rule drift via the daily billing canary). v4.6.4 catches the README up to current reality.

**Updated.** Four sections of `README.md`:

1. **Lede paragraph** (line 20): "The hourly drift watcher" → "A three-class drift watcher … auto-opens a fix PR with a unified diff inline."
2. **"Two classes of drift, two watchers"** → **"Three classes of drift, three watchers, all auto-detecting and auto-PR'ing"** — adds Class C (billing canary) and the v4.4.2 liveness alarm, and updates the Class B bullet to mention v4.4.0's auto-rebake-PR behavior + v4.5.0's unified-diff snippets.
3. **Capabilities bullet "Two-class drift detection"** → **"Three-class drift detection"** with all five workflows (3 watchers + PR-gate + liveness) named.
4. **FAQ "What if Anthropic ships another silent change tomorrow?"** — updates the answer to the three-class flow with class-specific behavior (Class A auto-merges, Class B auto-rebakes + PRs, Class C opens labeled alert).

**Also updated — GitHub repo description.** Done via `gh repo edit` (no PR needed, immediate visibility). Old: `"... interactive TUI (v4), hourly CC drift detection. One local endpoint."` → New: `"... interactive TUI (v4), three-class CC drift detection (v4.6). One local endpoint."` Visible on the repo home and in GitHub search results.

### Why a patch

Docs-only, no code change. The previous text wasn't wrong — it described an earlier version of the system — it just lagged. Catching up.

### Internal

- `README.md`: four content updates, ~30 lines diff
- `package.json`: 4.6.3 → 4.6.4 (triggers auto-release)
- No `src/` edits, no test changes
- 75/75 default suite green

## [4.6.3] - 2026-05-17

### Fixed — compat-test no longer reports SUCCESS while tests fail

A latent harness bug surfaced as soon as v4.6.2 made compat-test actually reach the PR's own dist. The "Run compat tests" step ran `node test/compat.mjs | tee compat-output.txt`, then captured `$?` into `GITHUB_OUTPUT`. Without `pipefail` set, `$?` is the exit code of `tee`, which is always 0 — so a 9-of-10-failing compat suite still emitted `exit_code=0`, and the workflow's job-status finalizer marked the run SUCCESS.

We caught this in PR #314's compat-test run (#26003543366): the proxy.log proved :3457 was bound and the PR's own dist was being exercised; the test output showed `RESULTS: 1 passed, 9 failed`; the workflow check on the PR showed `compat: SUCCESS`. The bug hid itself for every prior compat run since v4.3.0 because v4.6.0/v4.6.1 had different bugs that caused the workflow to fail earlier — only v4.6.2 made compat-test reach this step cleanly enough to expose it.

**Fix.** Capture `${PIPESTATUS[0]}` (the leftmost piped command's exit) instead of `$?`. Single line change in `.github/workflows/compat-test-self-hosted.yml`.

### Documented — runner credential rate-limit headroom

`docs/drift-monitor.md` gains a section on the runner credential's expected request budget across all the workflows that hit it. Pro/Max accounts have per-hour rate caps as well as the per-5h / per-7d pools, and the per-hour cap is what surfaces first when manually re-triggering workflows in rapid succession (we tripped this during the v4.6.x rollout with a half-dozen manual re-runs in 2 hours). The runner credential should run a real Pro/Max subscription with no other workload on it; v4.4.1's `HOME=/root/.claude-runner` isolation already gives it its own token pair within the same account, but if you want a fully separate subscription pool too, log into a different account during `dario login --manual` against that HOME.

### Why a patch

Same shape as v4.4.1 / v4.6.1 / v4.6.2 — operational hardening on the runner workflow surface. No `src/` changes. Docs + workflow only.

### Internal

- One workflow line changed (`compat-test-self-hosted.yml` Run compat tests step)
- `docs/drift-monitor.md`: new section "Runner credential rate-limit headroom"
- 75/75 default suite green

## [4.6.2] - 2026-05-17

### Fixed — runner workflows actually use port 3457 now

v4.6.1 declared `--port 3457` (space-separated) for both runner workflows to avoid the platform's existing dario at `:3456`. dario's CLI only accepts `--port=3457` (equals-separated) — the space-separated form silently falls through to the default 3456. Result: v4.6.1's compat-test on PR #313 still bound to :3456, still short-circuited to the platform's dario.

We caught the bug because v4.6.1's compat-test on PR #313 failed with the same `dario — already running on http://localhost:3456` proxy.log output v4.6.1 claimed to fix. That's actually the system working as designed — the runner is now testing the right binary frequently enough that bugs in the harness can't hide.

**Fix.** Six `--port 3457` → `--port=3457` substitutions across the two workflow files. Same change in spirit as v4.6.1; same change in code as a one-character typo.

### Why a patch

Same shape as v4.4.1 and v4.6.1 — operational hardening. The previous behavior wasn't *wrong* in any user-visible way; the workflows just weren't binding the port they claimed to. No `src/` changes.

### Internal

- Two workflow files updated (`compat-test-self-hosted.yml`, `cc-billing-classifier-canary.yml`)
- No `src/` edits, no tests changed
- 75/75 default suite green

## [4.6.1] - 2026-05-17

### Fixed — runner workflows now actually test the PR's dist

When v4.6.0's billing canary first ran on the production runner, it returned `representative-claim: ''` and a 401 — but the runner's `claude --print` smoke test passed cleanly. Investigation revealed both runner workflows had been silently piggybacking on the platform's existing dario instance (the `askalf-dario` docker container at port 3456), not the freshly-built `dist/` they were supposed to test.

**Mechanism.** `dario proxy` has a friendly EADDRINUSE handler: when its target port is occupied, it probes `/health`, sees an existing dario, prints "dario — already running" and exits 0 (so users running `dario login` or `dario proxy` twice get a no-op instead of a crash). On the production runner, the platform's docker `askalf-dario` already binds :3456 — so the workflow's `dario proxy` short-circuits, the workflow's curls hit the platform's dario, and the platform's auth (`/root/.claude/.credentials.json`, not `/root/.claude-runner/.claude/.credentials.json`) services them. For the canary, that returned 401 because the platform's credential happens to be on a different account state right now. For compat-test, every PR check has been validating the platform's dario binary, not the PR's — which means several recent PRs (#303, #304, #306, #308, #310, #311) were never actually compat-tested.

**Fix.** Both runner workflows now bind `--port 3457` and the test harnesses read `DARIO_TEST_URL=http://127.0.0.1:3457`. Eliminates the port collision with a long-running dario on the same host.

- [`compat-test-self-hosted.yml`](.github/workflows/compat-test-self-hosted.yml): `Start dario proxy` adds `--port 3457`, env adds `DARIO_TEST_URL=http://127.0.0.1:3457` for both Start + Run steps; readiness probe + comment fallback all point at :3457.
- [`cc-billing-classifier-canary.yml`](.github/workflows/cc-billing-classifier-canary.yml): `Start dario proxy` adds `--port 3457`; canary curl posts to `:3457/v1/messages`.

**Validation.** Local manual run on the production runner with these flags (`HOME=/root/.claude-runner dario proxy --port 3457`) — proxy started cleanly, `/health` responded, single tiny haiku request returned 200, `representative-claim` header was a subscription value. Confirms the workflow path will resolve to a subscription bucket once the fix lands.

### Why a patch

Pure operational hardening — same vintage as v4.4.1 (workflow env fix). The previous behavior wasn't "wrong" in any user-visible way; the workflows just weren't testing what they advertised. No `src/` changes.

### Internal

- Two workflow files updated
- No `src/` edits, no new tests (the existing tests run unchanged; what changes is *which* dario binary they hit)
- 75/75 default suite green

## [4.6.0] - 2026-05-17

### Added — daily billing classifier canary

The template-drift watcher catches "Anthropic changed what CC sends on the wire." It does **not** catch the orthogonal failure mode: **Anthropic changes what their classifier *reads* on the wire.** CC could keep emitting bit-identical requests forever and still get reclassified out of the subscription bucket if Anthropic adds a new signal, tightens an existing one, or flips a threshold. v4.6.0 introduces the third probe in the drift-detection trinity.

**New workflow:** [`cc-billing-classifier-canary.yml`](.github/workflows/cc-billing-classifier-canary.yml). Runs daily at 06:30 UTC on the same self-hosted runner. Steps:

1. Start `dario proxy` in **canonical-rebuild** mode (no `--passthrough` — the canary specifically validates the rebuild plane every non-CC dario user runs in).
2. Wait for `/health`.
3. Send one tiny haiku request through dario.
4. Read the `representative-claim` (or `anthropic-ratelimit-unified-representative-claim`) response header.
5. Classify per `src/analytics.ts`:
   - `five_hour` / `seven_day` → **subscription** (pass)
   - `*_fallback` → **subscription_fallback** (pass, rate-limit only)
   - `overage` → **extra_usage** (fail — dario users being billed per-token right now)
   - `api` → **api** (fail — credential on the wrong account class)
   - anything else → **unknown** (warn — header missing or unrecognized value)
6. Open / update / close a `cc-billing-canary`-labeled alert based on verdict.

**Self-healing label** (`gh label create ... 2>/dev/null || true`) so the workflow works on first run without separate setup.

**Cost.** ~1 small subscription request per day (haiku, 16 output tokens cap). Trivial relative to the signal value.

**Why a separate workflow from `cc-drift-template-watch.yml`.** Different cadence (daily vs every 30 min), different signal class (classifier rules vs wire shape), different alert label so investigators can tell them apart. The two are complementary: a real classifier change will probably correlate with a CC wire-shape change, and both watchers will fire — but having them as separate signals lets you tell *which* dimension shifted.

### Updated — `docs/drift-monitor.md`

Adds a Class C section describing the canary. Three classes of drift, three workflows, one self-hosted runner.

### Tests

- 75/75 default suite green (no `src/` changes; new workflow + docs only)

### Why a minor bump

New observable surface (alert issue label `cc-billing-canary`, subscription-bucket assertion contract). Anyone monitoring repo activity sees a new alarm type. No code change.

### Internal

- One new workflow file: `.github/workflows/cc-billing-classifier-canary.yml`
- `docs/drift-monitor.md`: Class C added
- No `src/` changes

## [4.5.0] - 2026-05-17

### Added — drift reports embed unified-diff snippets

Pre-v4.5.0, a class-B drift report read like `system_prompt content changed (12716 → 12719 chars, delta +3)`. Useful as a tripwire; useless for triage. A reviewer had to fetch the bot's auto-rebake PR, inspect the diff, then come back to decide ship-or-investigate. v4.5.0 shortens that to "read the issue, decide" by embedding the actual content delta.

### Mechanism

Drift detection moved from inline in `scripts/capture-and-bake.mjs` to a dedicated `scripts/drift-report.mjs` module (testable without spawning live CC). Each drift entry now has a `summary` plus an optional `detail` array — rendered as a bullet with indented sub-lines. New helpers:

- **`unifiedDiff(prev, now, opts)`** — line-level diff between two text blobs. LCS-table backtrack, `contextLines`/`maxLines` bounded for issue/PR embedding. Empty array when inputs are identical. Used for `system_prompt` and `agent_identity` slots.
- **`describeTool(tool)`** — for `tools added`/`tools removed`, returns the tool's name + first-line description (capped) + `input_schema.properties` keys, so a reviewer can see *what the tool does* without leaving the issue.
- **`formatDriftReport(diff)`** — renders the rich entries as indented bullets for `--check` log output.

### Detail coverage by slot

| Drift slot | Detail format |
|---|---|
| `tools added` / `tools removed` | per-tool: name, first-line description, input-schema property keys |
| `system_prompt` content | bounded unified-line diff with ±2 context lines |
| `agent_identity` content | bounded unified-line diff with ±2 context lines |
| `body_field_order` | before / after JSON arrays |
| `header_order` | before / after JSON arrays |
| `anthropic_beta` added/removed | (no detail — summary names the betas) |

### Tests

- **New file `test/bake-drift-report.mjs`** — 19 headers, 42 assertions covering: identical/empty inputs returning empty diff, single-line / insertion / deletion / multi-hunk cases, `maxLines` cap, `describeTool` graceful on missing fields, per-slot drift detection, multi-axis aggregation, `formatDriftReport` indentation contract.
- 75/75 default suite green (74 + the new file).

### Why a minor bump

`--check` output and drift-issue body shape are externally observable surfaces — they're embedded verbatim in workflow issue bodies and PR descriptions. Anyone scraping those (or hand-pasting them into a ticket) sees a new shape. Internal-only refactor would be a patch; user-visible-text-shape change is a minor.

### Internal

- Two new files: `scripts/drift-report.mjs`, `test/bake-drift-report.mjs`
- `scripts/capture-and-bake.mjs` slimmed down — inline drift helpers removed, imports from `./drift-report.mjs` instead
- No `src/` changes
- No runtime dependencies added

## [4.4.2] - 2026-05-17

### Added — drift watcher liveness alarm

The v4.2.2 watcher catches class-B drift on a self-hosted runner. If that runner goes offline silently (host reboot, container crash, OAuth credential revoked, CC binary missing), class-B drift goes uncaught and nothing notices. v4.4.2 closes that gap.

**New workflow:** [`cc-drift-watcher-liveness.yml`](.github/workflows/cc-drift-watcher-liveness.yml). Runs every 2 hours on a github-hosted runner. Queries the most recent `success` run of [`cc-drift-template-watch.yml`](.github/workflows/cc-drift-template-watch.yml) via the GitHub API; if the latest success is more than 3 hours old (≥ 6 missed 30-min cycles), opens a `cc-watcher-liveness`-labeled alert with diagnosis hints. Auto-closes the alert when the watcher next succeeds.

**Survival rationale.** The liveness workflow lives on github-hosted infrastructure deliberately — it has no Pro/Max session, no OAuth credential, no dependency on the self-hosted runner. It survives the exact failure modes it's designed to detect. The only thing that takes both down is GitHub Actions itself, in which case there are other ways to find out.

**Cron offset.** Schedule is `15 */2 * * *` (every 2 hours at :15) so it never overlaps with the watcher's `*/30 * * * *` (every 30 min at :00 and :30). Avoids the "alarm fires during the watcher's run" case.

**Self-healing label.** Workflow includes `gh label create cc-watcher-liveness ... || true` before any issue op so the alarm is functional on first run without a separate setup step.

**Threshold rationale.** 3 hours = 6 missed 30-min cycles. Strict enough to catch real outages (anything > 1 hour of failure is signal, not noise), loose enough to absorb a single transient infra hiccup + GitHub Actions cron skew on hot start (~5 min real-world).

### Tests

- 74/74 default suite green (no `src/` changes)

### Why a patch

Pure operational hardening. New workflow file, docs update, version bump. No `src/` edits.

### Internal

- No runtime code changes
- One new workflow file: `.github/workflows/cc-drift-watcher-liveness.yml`
- `docs/drift-monitor.md`: documents the liveness watcher

## [4.4.1] - 2026-05-17

### Fixed — runner OAuth credential isolated from shared `/root/.claude/`

The v4.2.2 walkthrough seeded the runner's CC credential at `/root/.claude/.credentials.json`. On a box that also hosts other CC clients sharing that path — e.g. docker services that mount the host's `/root/.claude/` as a credentials volume — both clients use the same access/refresh token pair. When either refreshes, the other's token can be silently invalidated until its next refresh attempt. We hit one such 401 during v4.2.2 setup; the 30-min cron cadence absorbed it, but it's a real failure mode for high-frequency setups.

**Fix.** Both runner workflows now pin `HOME: /root/.claude-runner` on every step that spawns CC. Setup writes the runner's credential to `/root/.claude-runner/.claude/.credentials.json`, isolated from `/root/.claude/`. Refreshes on the two paths are now independent.

- [`cc-drift-template-watch.yml`](.github/workflows/cc-drift-template-watch.yml): `Run drift check` and `Auto-rebake + open PR` steps both get `env: HOME: /root/.claude-runner`.
- [`compat-test-self-hosted.yml`](.github/workflows/compat-test-self-hosted.yml): `Start dario proxy (passthrough mode)` step gets the same.
- [`docs/drift-monitor.md`](docs/drift-monitor.md): updated to document the isolated-credential flow as the recommended pattern for boxes that share the host with other CC clients (the simpler `~/.claude/.credentials.json` default still works for runner-only boxes).

**Verification.** Generated a fresh OAuth credential on the production runner via `HOME=/root/.claude-runner dario login --manual`. `dario` writes its credentials to `~/.dario/credentials.json` but CC reads from `~/.claude/.credentials.json` — same JSON format though (top-level `claudeAiOauth` key), so the setup mirrors the file. `claude --print` returns PONG against the isolated credential; full `--check` against the runner's clone reports `no drift detected. exit 0`. The platform's `/root/.claude/.credentials.json` is untouched.

### Why a patch (not minor)

Pure operational hardening. No user-visible API change, no end-user runtime behavior change, no code change in `src/`. Two workflow files and one docs file modified.

### Internal

- No `src/` edits
- No new tests (the env var change is exercised end-to-end by the next watcher/compat-test cycle)
- 74/74 default suite green

## [4.4.0] - 2026-05-17

### Added — auto-rebake on class-B drift detection

Closes the manual-remediation step in the drift loop. The pre-v4.4.0 cycle was: detection → issue opened → **maintainer SSHes into a CC-installed machine** → runs `capture-and-bake.mjs` → reviews diff → commits → opens PR → merges → issue auto-closes. v4.4.0 replaces the three middle steps with a bot, mirroring [`cc-drift-watch.yml`](.github/workflows/cc-drift-watch.yml)'s class-A auto-PR pattern.

The updated [`cc-drift-template-watch.yml`](.github/workflows/cc-drift-template-watch.yml) workflow now, on exit-2 from `--check`:

1. Skips if a `bot/template-rebake-*` PR is already open (de-dup by branch-name prefix).
2. Runs `node scripts/capture-and-bake.mjs` (real write, not `--check`). Bake already preserves Windows-only tools from the previous bundle (v4.2.2 platform-superset preservation) and re-sorts alphabetically.
3. Bails with a workflow warning if the bake produced no diff vs HEAD (catches the rare transient where `--check` and the real bake disagree — e.g. classifier-sensitive content that scrubs differently between runs).
4. Commits to `bot/template-rebake-YYYYMMDD-HHMMSS` as `cc-drift-template-watch[bot]`, pushes, opens a PR labeled `cc-drift-template`.
5. The drift issue body is then expanded with a link to the open PR (or a "rebake skipped" note if step 3 short-circuited).

**Not auto-merged.** The bundled template is the wire-shape contract for non-CC clients (Cursor, Aider, Cline — anything dario rebuilds-from-canonical for). [`compat-test-self-hosted.yml`](.github/workflows/compat-test-self-hosted.yml) auto-fires on the PR because the path filter includes `src/cc-template-data.json`, validating the **passthrough** plane. The rebuild-from-canonical plane isn't currently exercised by an end-to-end test, so a human eyes the diff and clicks merge. Once merged, the next watcher cycle exits 0 and auto-closes the drift issue.

**Workflow permission bump.** `contents: write` (was `read`) so the bot can push to `bot/*` branches; `pull-requests: write` (added) so it can open the PR. Master is still protected — the bot cannot push there directly; only the PR path is open.

### Added — compat-test path filter widened

[`compat-test-self-hosted.yml`](.github/workflows/compat-test-self-hosted.yml) now also fires on PRs touching `src/scrub-template.ts` and `scripts/capture-and-bake.mjs`. The v4.3.1 scrubber fix would not have triggered the compat gate under the old filter — exactly the regression class the gate is supposed to catch.

### Tests

- 74/74 default suite green (no src/ changes)

### Why a minor bump

The bot now opens PRs autonomously and pushes to repo branches it didn't push to before. Behavioral change to the bot surface, even though end-user runtime code is unchanged.

### Internal

- No runtime code changes
- No `src/` edits
- Two workflow files modified: `cc-drift-template-watch.yml` (auto-rebake), `compat-test-self-hosted.yml` (path filter)

## [4.3.1] - 2026-05-17

### Fixed — scrubber strips CC's gitStatus block

v4.2.2's `--check` drift watcher started cycling on the self-hosted runner and flagged drift on its first cron tick: `system_prompt content changed (12716 → 12719 chars, delta +3)`, just 27 minutes after a clean bake. Investigation traced the +3 chars to **the bake-host's gitStatus block being baked into the bundled template**.

CC emits gitStatus as a plain-text label (`\ngitStatus:`) at the end of the system prompt — distinct from the markdown-heading sections (`# Environment`, `# auto memory`, `# claudeMd`, `# userEmail`, `# currentDate`) the scrubber already strips. The pre-v4.3.1 scrubber's `HOST_CONTEXT_SECTION_HEADINGS` list included `'gitStatus'` but only checked for the markdown-heading form `\n# gitStatus\n`, which CC doesn't emit. The "defensive" entry was for the wrong syntactic shape.

**Effect of the bug:**

1. The bundled template carried the maintainer's branch, modified-file list, and recent-commits log into every brand-new dario install's very first request. Pure information leak of the bake host's repo state.
2. The drift watcher fired a false positive on every bake-host git state change — branch switches, new commits, file modifications during the bake. Made the watcher's signal-to-noise ratio approach zero.

**Fix.** New `removeGitStatusBlock()` in `src/scrub-template.ts`. Anchored on `\ngitStatus:` prefix, runs to the next `\n# ` markdown heading or end of string. Idempotent. Three new test cases in `test/scrub-template.mjs` (EOF case, mid-prompt followed-by-heading case, idempotency).

### Template re-bake

`src/cc-template-data.json` re-baked from the same Linux host (CC 2.1.143) with the corrected scrubber. Diff vs v4.3.0:

| Slot | v4.3.0 | v4.3.1 | Notes |
|---|---|---|---|
| `_version` / `_supportedMaxTested` | 2.1.143 | 2.1.143 | unchanged |
| `tools` count + order | 29 | 29 | identical (Linux 28 + preserved PowerShell, alphabetical) |
| `system_prompt` length | 12716 chars | 12332 chars (-384) | gitStatus block stripped |
| `anthropic_beta`, `body_field_order`, `header_order`, `agent_identity` | unchanged | unchanged | structural shape held |

**Validation.** Two consecutive captures on the runner box (4 min apart, raw captures differ in the gitStatus block by ~20 chars) produce byte-identical scrubbed templates. `--check` exit 0: "no drift detected". The drift watcher's signal is now pure Anthropic-side drift.

### Tests

- `test/scrub-template.mjs` — 11 new assertions across 3 new headers (12, 13, 14) covering gitStatus stripping
- 74/74 default suite green

### Why a patch (not minor)

Pure bug fix. The runtime behavior of any dario install built against v4.3.1 is identical to v4.3.0 except for the contents of the bundled fallback template — and dario users on their own machines hit a live capture on first refresh anyway, so the bundle change only affects the very first request from a fresh install. The user-visible contract is unchanged.

## [4.3.0] - 2026-05-17

### Added — PR-time compat test on the self-hosted runner

v4.2.2 added the [self-hosted drift watcher](.github/workflows/cc-drift-template-watch.yml) that catches wire-shape divergences **after** release. v4.3.0 catches them **before** merge.

`.github/workflows/compat-test-self-hosted.yml` runs `node test/compat.mjs` against a live `dario proxy --passthrough` on the same `[self-hosted, dario-drift]` runner the watcher uses. The test sends ~11 small subscription requests through the proxy and verifies: streaming framing (event/data pair correctness, message_start/_stop ordering), tool use (sync + streaming), OpenAI-compat path, header pass-through (request-id, ratelimit-*), no thinking-injection in passthrough mode, and client-beta preservation.

Github-hosted runners can't host this — no Pro/Max subscription session, no OAuth credential. Until v4.3.0 the suite existed in the repo (`test/compat.mjs`) but never ran in CI, which meant wire-shape regressions surfaced only after merge (and often only after the drift watcher pinged them, often days later for subtle ones). Now they surface as a failing PR check before merge.

**Trigger surface — path-filtered to keep runner cycles cheap.** Runs only on PRs that touch:

- `src/proxy.ts` — the proxy entrypoint
- `src/cc-template.ts` — the wire-shape builder
- `src/cc-template-data.json` — the bundled template fallback
- `src/streaming/**` / `src/sse/**` — streaming code paths
- `src/shim/runtime.cjs` — shim deprecation period
- `test/compat.mjs` — the test itself
- the workflow file itself

PRs touching only docs, README, unrelated tests, or other CI skip the job entirely. Maintainer-triggered `workflow_dispatch` is always available regardless of paths.

**Fork-PR guard.** A self-hosted runner with credentials must never execute arbitrary code from forks. The job guards `if: github.event_name == 'workflow_dispatch' || github.event.pull_request.head.repo.full_name == github.repository`. Fork PRs are visible but don't run on the runner; maintainers can manually dispatch after review.

**Concurrency cancellation.** New commits to a PR cancel the previous in-flight run on the same ref. Saves runner time and subscription requests during rapid push iterations.

**PR comment de-dup.** The workflow posts a single status comment per PR (✅/❌ + tail of compat output + run URL), then updates that comment on subsequent runs rather than stacking. Recognized by a `<!-- dario-compat-test -->` HTML marker.

### Cost

~11 small subscription requests per qualifying PR run, ~10–20s of runner wall time. The path filter is the cost lever: the wire-shape surface is the file set that benefits from the test, and only those PRs incur the spend.

### Tests

74/74 default suite green. No new tests added — the value is running an *existing* test (`test/compat.mjs`) in CI where it couldn't run before.

### Why a minor bump (not patch)

v4.2.2 was a patch because the drift watcher infrastructure was purely additive — no PR-gate behavior change. v4.3.0 introduces a **new PR check that can block merges**: a developer's PR can now fail compat. That's a behavioral change to the contribution flow, even though the runtime code is untouched. Semver-wise: minor.

### Internal

- No runtime code changes
- No `src/` edits
- Workflow file `.github/workflows/compat-test-self-hosted.yml` is the entire surface

## [4.2.2] - 2026-05-17

### Added — automated drift detection for same-binary remote-config drift

[v4.2.1](#421---2026-05-17) documented "drift class B": Anthropic ships wire-shape changes through CC's remote configuration without bumping the npm version — same binary on disk, different `/v1/messages` body 24 hours apart. The existing [`cc-drift-watch.yml`](.github/workflows/cc-drift-watch.yml) catches **class A** (new npm releases) on a free GitHub-hosted runner. It cannot see class B because there's no new binary to diff. v4.2.2 closes the loop.

**`scripts/capture-and-bake.mjs --check`** — new dry-run mode. Captures + scrubs a fresh template from the live CC install but doesn't write to disk; instead diffs against the committed bundle. Exits 0 (no drift), 1 (infra failure — CC missing, capture timeout, scrub leak), or 2 (drift detected vs current bundled template). Compares tool names, anthropic_beta header values, system_prompt content, body_field_order, header_order, and agent_identity; deliberately ignores transient fields (`_captured` timestamp, user-agent string).

**`.github/workflows/cc-drift-template-watch.yml`** — new self-hosted-runner workflow. Runs `--check` every 30 min against a live, authenticated CC install on a `[self-hosted, dario-drift]`-labeled runner. On exit 2, opens (or comments on) a single `cc-drift-template`-labeled issue with the drift report. On exit 0 with an open drift issue, closes it with a confirmation comment. De-duped by label so the issue tracks "is the bundled template currently stale" as a binary state.

**`docs/drift-monitor.md`** — operator-facing walkthrough. Two-class drift model, exit-code semantics, runner setup (Node 22 + CC + `dario login --manual` OAuth + GitHub Actions runner registration + systemd service), how to read a drift issue, how to re-bake.

### Added — platform-superset preservation in `capture-and-bake.mjs`

CC ships platform-specific tools (currently `PowerShell` on Windows; future surface). The bundled template is meant to be a **union** across platforms, filtered down at request time by `filterToolsForPlatform()`. A bake on Linux therefore must not silently drop the Windows-only tool set.

`capture-and-bake.mjs` now reads the previous bundle and merges in any tools listed in `PLATFORM_ONLY_TOOLS` (exported from `src/cc-template.ts`) for a platform other than the bake host's. The combined set is re-sorted alphabetically by name to match CC's wire order. The runner can therefore bake from Linux without regressing Windows users. Logged at bake time: `preserved 1 other-platform tool from previous bundle: PowerShell`.

### Template re-bake — Linux baseline

`src/cc-template-data.json` re-baked from a Linux capture (the v4.2.1 bake was from Windows). Diff vs v4.2.1:

| Slot | v4.2.1 (Win bake) | v4.2.2 (Linux + preserved) | Notes |
|---|---|---|---|
| `_version` / `_supportedMaxTested` | 2.1.143 | 2.1.143 | Unchanged — within-version drift |
| `tools` count | 29 (incl. PowerShell from native Win capture) | 29 (28 Linux-captured + PowerShell preserved) | Set identical, ordering identical |
| `anthropic_beta` includes `afk-mode-2026-01-31` | YES | **NO** (CC stopped sending it within 1 hour of v4.2.1 bake) | Genuine class-B drift, caught by the first `--check` from the runner |
| `system_prompt` length | 13015 chars | 12716 chars (-299) | Mostly host-context fields the scrubber handles per-platform |

Most dario users run on Linux/macOS. A Linux-baked bundle is a closer representative for the majority platform and gives the drift watcher (which runs on Linux) a like-for-like comparison going forward. Windows tools survive via preservation.

### Tests

- 74/74 default suite green against the re-baked template
- No new test files needed — existing `test/platform-tools.mjs` covers the filter logic; existing `test/scrub-template.mjs` covers the scrub path; `--check` itself is a thin layer over `computeDrift()` whose surface is the workflow

### Internal

- `src/cc-template.ts`: `PLATFORM_ONLY_TOOLS` changed from module-local `const` to `export const` so `capture-and-bake.mjs` can import it (the only call site outside the file is the bake script). No runtime effect.

## [4.2.1] - 2026-05-17

### Fixed — CC v2.1.143 default-pin drift + remote-config receipts

Two pin updates and a fresh template re-bake. Same CC v2.1.143 binary on disk as yesterday (`.local/bin/claude.exe` last modified 2026-05-15), but the wire shape it emits has changed — three separate diffs verified via `scripts/capture-full-body.mjs` against the live binary on 2026-05-17. Anthropic is shipping wire-shape changes through remote configuration, not just through CC npm releases.

**Default pins (out of sync with current CC):**

- `DEFAULT_MAX_TOKENS` bumped **32000 → 64000** (`src/cc-template.ts:944`). Tracks CC's current wire default. Evolution: 32000 (v2.1.116) → 64000 (v2.1.143). Hardcoded value was last updated against v2.1.116; CC moved without a corresponding npm-release-note.
- `resolveEffort` default bumped **`'high'` → `'xhigh'`** (`src/cc-template.ts:981`). Tracks CC's evolving `output_config.effort` wire value. Evolution: `'medium'` (v2.1.116, Apr 2026) → `'high'` (mid-May) → `'xhigh'` (v2.1.143, May 17). Same binary, three different values within six weeks.

**Template re-bake — same binary, different output:**

Re-baked `src/cc-template-data.json` from a fresh live capture. Diff vs. yesterday's bake (also from CC v2.1.143):

| Slot | 2026-05-16 bake | 2026-05-17 bake | Notes |
|---|---|---|---|
| `tools` count | 30 (incl. `ShareOnboardingGuide`) | **29** (`ShareOnboardingGuide` removed) | Anthropic pulled the tool they added the day before |
| `anthropic_beta` includes `context-1m-2025-08-07` | NO (dropped per the v2.1.142 silent drift) | **YES** | The beta is back in CC's header set. Whether OAuth still rejects it server-side is a separate question (per-account-rejected-beta cache handles the edge case automatically; if Anthropic now accepts, subscribers regain 1M context) |
| `system_prompt` length | 13,369 chars | 13,015 chars (-354) | Minor revision |
| `body_field_order`, `header_order`, `agent_identity` | unchanged | unchanged | structural shape held |

**The receipt-log significance.** Until today, dario's drift-watch story was "Anthropic ships silent wire-shape changes between CC npm releases." This release is the first concrete evidence that they also ship them **within the same npm release**, via remote configuration that flips behavior without bumping any version anywhere. The same `claude.exe` on disk that produced template A yesterday produces template B today. Five distinct wire-shape diffs in 24 hours, zero changelog entries from Anthropic, all caught by `scripts/capture-full-body.mjs` + the bake script.

### Tests

- `test/effort-flag.mjs` — 7 assertions updated from `'high'` → `'xhigh'` defaults
- `test/hermes-compat.mjs` — 1 assertion updated from `32000` → `64000` default
- 74/74 default suite green

### Internal

- No new tests (the existing effort-flag + hermes-compat assertions are the regression net for these defaults)
- No new files
- No CHANGELOG entry needed for the template bake itself; the diff is the receipt

## [4.2.0] - 2026-05-16

### Deprecated — `dario shim` (removal scheduled for v5.x)

Shim mode is deprecated. It still works; it now emits a loud banner on every invocation pointing users at proxy mode. Set `DARIO_SHIM_NO_DEPRECATION_WARNING=1` to suppress the banner for scripts that have already migrated their understanding.

**Why now.** A side-by-side fingerprint diff of `src/shim/runtime.cjs:_rewriteBody` against the proxy's `buildCCRequest` (run against a representative `claude -p` body) confirmed shim only normalizes a subset of the wire-shape axes Anthropic's billing classifier inspects:

| Axis | Proxy | Shim |
|---|---|---|
| System block count (3) | ✅ rebuilt | ✅ replaces system[1] and system[2] |
| Agent identity / system prompt | ✅ rebuilt | ✅ replaced |
| Header order | ✅ replayed | ✅ replayed |
| Tools array | ✅ replaced with CC's 30 tools | ✅ replaced (when system shape matches) |
| **JSON key order** | ✅ canonical CC order | ❌ client's order passes through |
| **max_tokens** | ✅ pinned to 32000 (or `--max-tokens` override) | ❌ client's value passes through |
| **metadata (rolling SHA-256 billing tag)** | ✅ synthesized per request | ❌ client's tag (or absent field) passes through |
| **Non-CC body fields** (temperature, top_p, service_tier) | ✅ stripped | ❌ pass through |

For interactive Claude Code (`dario shim -- claude`), this is mostly a no-op because CC's own outbound already matches every axis dario would synthesize. But the *advertised* use case — `dario shim -- aider`, `dario shim -- cline`, your own scripts — was always under-protected. And shim's `_rewriteBody` hardcodes a `system.length === 3` shape check; on the 1-block-system shape that `claude -p` and Agent-SDK both emit, shim returns `null` and falls back to **total passthrough** — the client's raw body reaches `api.anthropic.com` unchanged. Documented at <https://github.com/askalf/dario/blob/master/src/shim/runtime.cjs#L117-L143>.

**Migration path.** Two terminals instead of one:

```sh
# old (deprecated):
dario shim -- aider --model claude/claude-opus-4-7

# new (proxy mode — wire-shape parity across all 8 axes):
dario proxy &                                   # terminal 1
export ANTHROPIC_BASE_URL=http://localhost:3456
export ANTHROPIC_API_KEY=dario
aider --model claude/claude-opus-4-7            # terminal 2 (or same after env exports)
```

**Help text + README updated** to surface the deprecation everywhere shim is referenced.

### Why a minor bump (not patch)

Deprecating a public surface is a behavioral change — users running `dario shim` non-interactively will see a banner on stderr they weren't seeing before. Even though shim itself still executes the same code path, the user-visible contract changed. Semver-wise: a clean MINOR.

### Internal

- `src/cli.ts:shim()` — deprecation banner block, `DARIO_SHIM_NO_DEPRECATION_WARNING=1` escape hatch.
- `src/cli.ts:help()` — shim entry rewritten to lead with `[DEPRECATED …]`.
- `README.md` — Capabilities entry rewritten with the empirical-gap explanation.
- No changes to `src/shim/runtime.cjs` or `src/shim/host.ts` (shim still functions; just deprecated).
- No new tests; existing shim test files (`test/shim-runtime.mjs`, `test/shim-e2e.mjs`) continue to validate the in-process fetch-patch mechanics unchanged.

## [4.1.1] - 2026-05-16

### Fixed

- **`dario resume`** connection-error message now fires the friendly "no proxy running" hint across all supported runtimes. Pre-fix, the regex only matched Node's `ECONNREFUSED` / `fetch failed`, so users on Bun (the recommended runtime for TLS-ClientHello matching) saw the raw `"Unable to connect"` error instead. Broadened the match to `ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|fetch failed|unable to connect|getaddrinfo` (case-insensitive). Caught during the v4.1.0 live e2e against a Bun-runtime install.

### Polish — v4.1 discoverability

- **`dario help`** now lists the `dario resume` command and the four new overage-guard flags (`--no-overage-guard`, `--overage-behavior=halt|warn`, `--overage-cooldown=<ms>`, `--no-overage-notify`) with their corresponding `DARIO_OVERAGE_*` env vars. The functionality shipped in v4.1.0 but the help text was a static string that didn't get updated alongside the dispatch wiring.
- **README** — added a "What dario does when overage lands (v4.1)" section with the halted Status-tab mockup and the Anthropic-shaped 503 body; extended the "New in v4" callout with the v4.1 line; added an active-overage-protection bullet to Capabilities; refreshed Trust & transparency numbers (~18.5k LOC / 44 files / 80 test files / 74 default-suite); added `resume` to the Commands list; extended the v4 TUI FAQ entry with the v4.1-era tab changes; added a new FAQ Q for the overage path.
- **TUI Config tab** — string-enum fields now validate at commit time and surface an error in the status line on bad input, rather than silently saving an invalid value the proxy's `sanitize()` would drop on next load. `overageGuard.behavior` is the first enum to use the new path (`"halt"` or `"warn"` only). `overageGuard.cooldownMs` rejects negatives at commit time.
- **`cc-drift-auto-release.yml` header comment** — corrected the inaccurate "loop protection suppresses `pull_request:closed` for bot-auto-merged PRs" note. Verified across v4.0.0, v4.0.1, v4.1.0: `gh pr merge --auto` attributes to the queueing user (not GITHUB_TOKEN), so the fast path fires normally. The hourly schedule fallback still exists for the genuine bot-token-merge case (e.g. the cc-drift-watch workflow auto-merging its own draft) where GitHub really does suppress downstream workflows.

No functional changes to the proxy or the overage-guard itself; this is a polish release after v4.1.0's live e2e.

## [4.1.0] - 2026-05-16

### Major — overage-guard (active protection against the billing classifier)

dario now halts itself the moment a single response carries `representative-claim: overage`. Subscribers should never see an overage hit during normal operation — one means traffic is being reclassified to per-token billing (wire-shape drift, classifier change, account misconfig), and continuing to forward requests bleeds real money. v4 surfaced this state passively in the TUI's Hits tab; v4.1 turns that visibility into active protection.

**What happens on an overage hit:**

- Proxy state flips to `halted`. Every subsequent `/v1/messages`, `/v1/complete`, `/v1/chat/completions` request returns `503` with an Anthropic-shaped error body:
  ```json
  {
    "type": "error",
    "error": {
      "type": "dario_overage_guard",
      "message": "dario halted to prevent API-rate bleed. A request was classified as 'overage' (per-token billing) instead of your subscription pool. To resume: run `dario resume` in another terminal, or wait until <ISO ts> for the cooldown to auto-clear. Details: github.com/askalf/dario/issues/288"
    }
  }
  ```
  The Anthropic shape means CC / Cursor / Aider / Cline surface the message verbatim — no client-specific handling needed.
- TUI Status tab shows the halt banner with the triggering request (model, account, claim) and a live countdown to auto-resume.
- TUI Hits tab pins a red `⚠ HALTED` banner at the top and renders historical overage rows in red.
- TUI Analytics tab gains an Overage bar alongside 5h/7d — empty in normal operation, red the moment count is non-zero.
- Best-effort native desktop notification fires (osascript on macOS, notify-send on Linux, BurntToast on Windows). Terminal BEL is the unconditional floor.
- SSE stream emits a named `event: overage_halt` frame so any subscriber sees the state in real time. Resume emits `event: overage_resume`.

**Resume paths:**

- `dario resume` (new CLI command) → POST `/admin/resume` → clear immediately.
- TUI Status tab → `R` key → same endpoint.
- Auto: cooldown timer expires (default 30 min) → clear with reason=cooldown.

**Configuration** (`~/.dario/config.json` → `overageGuard`):

```json
{
  "overageGuard": {
    "enabled": true,
    "behavior": "halt",
    "cooldownMs": 1800000,
    "notifyOs": true
  }
}
```

CLI flags: `--no-overage-guard`, `--overage-behavior=halt|warn`, `--overage-cooldown=<ms>`, `--no-overage-notify`.
Env vars: `DARIO_OVERAGE_GUARD`, `DARIO_OVERAGE_BEHAVIOR`, `DARIO_OVERAGE_COOLDOWN`, `DARIO_OVERAGE_NOTIFY`.

`behavior: "warn"` keeps the proxy forwarding but still fires events + notifications — visibility-only mode for users who want to see the signal without disrupting traffic.

### Added

- **`POST /admin/resume`** — clears halt state; idempotent. Returns `{ok, wasHalted, resumedAt}`. `GET /admin/resume` is the read-only state query.
- **`dario resume`** CLI command — POSTs to `/admin/resume` on the local proxy. Friendly hint when no proxy is running.
- **`src/overage-guard.ts`** — `OverageGuard` class with `attach(analytics)`, `clear(reason)`, `state()`, `isHalted()`, `destroy()`. EventEmitter mixin emits `'halt'`, `'warn'`, `'resume'`.
- **`src/notify.ts`** — cross-platform native notification dispatcher. Pure Node, no new deps; silent failure when the native path is unavailable.

### Internal

- **Three new test files**, ~250 LOC total — `overage-guard.mjs` (detection, halt-once, manual resume, cooldown resume, warn mode, disabled mode, error-body shape, notifier hook), `overage-guard-config.mjs` (defaults, mergeOver siblings, sanitize type rejection), `notify.mjs` (BEL emission, captureNotifier, hostile-input safety). Default suite: 71 → **74**.
- **Zero new runtime dependencies.**

### Linked issues

- Closes dario#288.

## [4.0.1] - 2026-05-16

### Fixed — CC v2.1.143 support (drift patch)

- `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.142` → `2.1.143`. Users on CC v2.1.143 no longer see the soft `untested-above` warning from `dario doctor`.
- Re-baked `src/cc-template-data.json` from a live CC v2.1.143 capture. Diff vs. the v2.1.142-baked template:
  - **Tools 29 → 30** — `ShareOnboardingGuide` added (a benign new CC feature for sharing local `ONBOARDING.md` guides). No translation entry needed in `TOOL_MAP` because no third-party client maps to it.
  - **System prompt +432 chars** — one new behavioral paragraph instructing CC to grep before asking a clarifying question. No behavioral effect on dario users because live capture replaces the baked snapshot at startup whenever CC is installed.
  - **Headers** — `user-agent` is the only diff (`claude-cli/2.1.142 → claude-cli/2.1.143`); replaced at runtime per user's live capture.
  - **Beta flags, body field order, header order, agent identity, schema version** — all identical.
- No restrictions, no wire-shape changes, no removed fields. This is the cleanest CC release on the wire since v2.1.139.

Drift detected by [`cc-drift-watch.yml`](./.github/workflows/cc-drift-watch.yml) at `2026-05-15T22:56:25Z` ([issue #279](https://github.com/askalf/dario/issues/279)). Original auto-drafted PR #280 hit the wrong version path (would have downgraded `4.0.0 → 3.38.7`) and is superseded by this entry.

## [4.0.0] - 2026-05-16

### Major — interactive TUI is now the default surface

`dario` invoked with no arguments now opens an interactive terminal UI. The TUI is the new way to configure dario, watch token analytics, and inspect live requests — replacing the v3 pattern of hand-editing shell scripts and reading help text to find the right `--flag`.

```
┌─ dario v4.0.0 ─────────────[ q quit · ? help · Tab next panel ]─┐
│  Status   Config   ▎Analytics▎   Hits   Accounts   Backends    │
├─────────────────────────────────────────────────────────────────┤
│  Analytics — last 60 min                                        │
│                                                                 │
│  Requests:        247  (4.1/min)                                │
│  Tokens in:    142,830                                          │
│  Tokens out:    38,200                                          │
│                                                                 │
│  Per-model:                                                     │
│   opus-4-7    ████████████████████░  72%                        │
│   sonnet-4-6  █████░░░░░░░░░░░░░░░░  22%                        │
│   haiku-4-5   █░░░░░░░░░░░░░░░░░░░░   6%                        │
│                                                                 │
│  Rate-limit:                                                    │
│   5h ████░░░░░░░░░░░░░░░░░░░░░░  18%                            │
│   7d ██░░░░░░░░░░░░░░░░░░░░░░░░   8%                            │
└─────────────────────────────────────────────────────────────────┘
```

**Six tabs**:
- **Status** — proxy health, OAuth expiry, config source
- **Config** — edit `~/.dario/config.json` (port, host, stealth, pacing, think-time, session-start); bool toggles in place, number/string opens an inline prompt; save / discard / reload
- **Analytics** — rolling-window summary, per-model + rate-limit bars, billing-bucket breakdown; auto-refreshes every 2s
- **Hits** — live SSE stream of every request as it lands; arrow keys navigate, detail pane shows full per-record fields
- **Accounts** — pool listing with OAuth expiry; mutations still via CLI (commands in the footer)
- **Backends** — OpenAI-compat backends; same shape

**Zero new runtime dependencies.** ~2700 LOC of pure-ANSI rendering, raw-stdin key parsing, layout helpers, and tab state machines — no `blessed`, no `ink`, no React. The dario zero-deps stance survives v4.

### Breaking change — `dario` (no args) opens TUI instead of starting proxy

| | v3.x | v4.0 |
|---|---|---|
| `dario` | starts proxy server | opens TUI |
| `dario proxy` | starts proxy server | starts proxy server (unchanged) |
| `dario --no-tui` | (didn't exist) | falls back to help (escape hatch) |

Scripts that ran bare `dario` to launch the proxy need to switch to `dario proxy`. The TUI surfaces `"proxy unreachable — start it with dario proxy"` if it can't reach localhost:3456, so users falling into the old habit get pointed at the fix immediately.

See [MIGRATION.md](./MIGRATION.md) for the full migration playbook.

### New — persistent config file

`~/.dario/config.json` holds settings the TUI's Config tab edits. The proxy reads it at startup; precedence is `CLI flag > env var > config file > built-in default`. Existing `--flag` and `DARIO_*` env vars still win — the file is purely additive.

Fields covered in v4.0:
- `port`, `host`
- `stealth`, `drainOnClose`
- `pacing.{minMs, jitterMs}`
- `thinkTime.{baseMs, perTokenMs, jitterMs, maxMs}`
- `sessionStart.{minMs, jitterMs}`

Other settings (`preserveTools`, `hybridTools`, queue limits) still come from flag/env only. v4.x can extend the Config tab + file schema to more fields without API change.

### New — `/analytics/stream` SSE endpoint

The proxy now exposes Server-Sent Events at `GET /analytics/stream`. One event per request as it's appended to the analytics rolling window — backlog of 50 recent records on connect, then live tail. Drives the TUI's Hits tab, but also usable directly: `curl -N http://localhost:3456/analytics/stream`.

### Changed — analytics is always-on (previously pool-mode only)

Pre-v4 the `/analytics` endpoint was gated to multi-account pool mode and returned `{mode:'single-account', note:'…'}` for the >99% of users on single-account. The note is gone; every install gets the full rolling-window summary now. The four record sites in the proxy hot path work in both modes — `account` defaults to a synthetic single-account key when there's no `poolAccount`, rate-limit snapshot falls back to `parseRateLimits(upstream.headers)`.

### Internal — release pipeline fixes (from the v3.38.x backlog, all live before v4.0)

Three meaningful pipeline improvements landed during the v3.38.x sprint and ride into v4:

- **CHANGELOG-extraction regex fix** (#276 + #277): every auto-released GitHub release body since v3.31.12 had been shipping empty because the `/m`-flag regex captured the empty string after every version's blank-separator line. Fixed + extracted to `scripts/extract-release-notes.mjs` with 30 unit tests. All 39 affected historical releases (v3.31.12 through v3.38.4) had their bodies backfilled.
- **Adaptive-thinking per-model gate** (#273): live-probed `thinking:{type:"adaptive"}` is server-side-gated to Opus/Sonnet 4.6+; dario was unconditionally emitting it for every non-Haiku model, 400ing Sonnet 4-5 / Opus 4-5 requests. New `supportsAdaptiveThinking()` allow-list with empirical matrix locked into tests.
- **TodoWrite legacy mapping drop** (#274): CC v2.1.142 dropped `TodoWrite`/`TodoRead` for the Task* family; the dario `todo_*` → `TodoWrite` mapping pointed at a destination that no longer exists. Dropped both mappings + routed legacy clients through the unmapped-tool path.

### Tests

Suite: 64 → 71 passing across the v4 cycle. New test files:

- `test/config-file.mjs` — 59 assertions
- `test/analytics-stream.mjs` — 25 assertions
- `test/tui-render.mjs` — 55 assertions
- `test/tui-input.mjs` — 47 assertions
- `test/tui-layout.mjs` — 35 assertions
- `test/tui-tabs.mjs` — 86 assertions
- `test/tui-app-wiring.mjs` — 1 assertion (smoke)

Total v4 contribution: ~308 new assertions. The interactive App lifecycle (real TTY, stdin raw mode, alt-screen) isn't covered by automated tests — manual e2e confirms it on Linux + macOS + Windows Terminal.

## [3.38.6] - 2026-05-15

### Fixed — drop legacy `todo_read`/`todo_write` → `TodoWrite` mapping (CC v2.1.142 deprecation)

CC v2.1.142 removed the `TodoWrite` / `TodoRead` tools from its catalog in favor of the Task* family (`TaskCreate`, `TaskGet`, `TaskList`, `TaskOutput`, `TaskStop`, `TaskUpdate`). dario's TOOL_MAP entries for `todo_read` and `todo_write` still pointed at `TodoWrite` — a destination that no longer exists in the bundled or live template — so `test/tool-schema-contract.mjs` had been failing 2/127 since the v2.1.142 re-bake.

The mappings are dropped, not re-pointed. Re-mapping to a Task* member would silently lose semantics: `TodoWrite` replaced an entire flat list per call; `TaskCreate` / `TaskUpdate` operate on individual tasks by ID. A `todo_write` → `TaskCreate` rewrite would truncate a list-write to creating only the first item.

Legacy clients now fall through to the existing unmapped-tool path (same shape as the v3.18.0 `message` / `ask_followup_question` / `clarify` / `notebook_read` drops):

  - default mode → round-robin to a fallback CC tool (lossy but the upstream accepts);
  - hybrid mode → dropped, so the model doesn't see a phantom tool;
  - `--preserve-tools` → client's real schema flows through untouched (recommended for clients that actually depend on todo semantics).

`test/tool-schema-contract.mjs` now adds `todo_read` / `todo_write` to `INTENTIONALLY_UNMAPPED` with the rationale inline. Full suite: 63/63 passing (first fully-green run since the v2.1.142 re-bake in #271 — v3.38.5 shipped at 62/63, this closes the held-back failure).

This release rides on top of v3.38.5 because the auto-release fired on #273's merge before #274 (the TodoWrite drop) landed.

## [3.38.5] - 2026-05-15

### Fixed — adaptive-thinking gated per-model; older 4-5 Sonnet/Opus no longer 400s

Live-probe diagnosis (2026-05-15) found that `thinking: { type: "adaptive" }` is gated per-model server-side on OAuth subscription auth. The split is at the 4.6 generation:

| Model | `thinking:{adaptive}` |
|---|---|
| `claude-opus-4-7` | ✓ 200 |
| `claude-opus-4-6` | ✓ 200 |
| `claude-sonnet-4-6` | ✓ 200 |
| `claude-opus-4-5` | ✗ 400 `"adaptive thinking is not supported on this model"` |
| `claude-sonnet-4-5` | ✗ 400 same |

Beta header state (full v2.1.142 set vs. minimal `oauth+claude-code`) does not change the outcome — adaptive is gated on the model, not on a beta flag. The same holds for the dependent `context_management.edits.clear_thinking_*` body field: the API rejects it without an enabled `thinking` field, so the two ride together.

Before this release, dario's body builder unconditionally emitted `thinking:{type:"adaptive"}` for every non-Haiku model. In normal mode that meant **every Sonnet 4-5 / Opus 4-5 request through dario 400'd at the API**. Users on the codebase's default Sonnet 4-6 / Opus 4-7 path were unaffected; users explicitly targeting an older 4-5 model were broken.

Fix: a new exported helper `supportsAdaptiveThinking(modelId)` allow-lists models verified to accept the field (Opus/Sonnet 4-6+, plus future 5+ majors). Default is deny — when a future model ships unrecognized, dario silently omits `thinking` (always accepted by the API) rather than 400-then-retry. Both `thinking` and `context_management` are gated together; `output_config.effort` is independent and ships unchanged for all non-Haiku.

Sample matrix locked into `test/adaptive-thinking-gate.mjs`:
- 37 unit assertions covering the empirical YES/NO sets plus forward-compat patterns (Opus 4.8/4.10/4.99, Opus/Sonnet 5+, Opus 10) and default-deny on nonsense inputs.
- Bounded digit groups in the regex (`\d{1,2}`) so the pre-4.x `claude-3-5-sonnet-20241022` / `claude-3-7-sonnet-20250219` shape can't false-positive by parsing the date suffix as the major.

`test/template-invariants.mjs` extended with a 4-5 generation block asserting `thinking` and `context_management` are absent for those models while `output_config` is still present.

This is a wire-shape correction, no behavior change for the codebase-default Sonnet 4-6 / Opus 4-7 path.

## [3.38.4] - 2026-05-15

### Changed — `SUPPORTED_CC_RANGE.maxTested` bumped to v2.1.142 (#272, closes #269)

The automated drift watcher opened #269 when CC v2.1.142 hit npm. Item 2 (bundled template stale) was resolved in v3.38.3 (#271, re-bake). This release closes item 1: `maxTested` was still v2.1.141, so v2.1.142 users got a soft `[WARN] ... untested` line from `dario doctor`.

`maxTested` is not a version formality — it asserts the release was actually exercised against that CC. That's now true for v2.1.142: full e2e suite green 12/12 against a live v2.1.142 capture, plus a 24-case context-1m / context_management interaction matrix against v2.1.142's wire shape on live OAuth. The matrix confirmed the v3.38.3 re-baked beta set is what the API currently accepts — the old v2.1.141 set carried `context-1m-2025-08-07`, which the API now **categorically rejects on OAuth subscription auth** (`400 — "This authentication style is incompatible with the long context beta header."`), independent of model or request shape.

Effect: `dario doctor` on a v2.1.142 install moves from a `[WARN] ... untested` line to a clean in-range report. No proxy-path behaviour change — this constant only drives the doctor advisory and the `compat.range` drift signal.

## [3.38.3] - 2026-05-14

### Fixed — bundled template re-baked from CC v2.1.142, drops stale `context-1m-2025-08-07` beta (#271)

New users installing dario without Claude Code on their machine fall back to the bundled template snapshot (`src/cc-template-data.json`), because the live-fingerprint extractor needs an installed CC binary to capture from. On v3.38.x the bundled snapshot was baked from CC v2.1.141, and CC's `anthropic-beta` header set drifted since.

Delta vs v2.1.141 snapshot:

| Field | v2.1.141 | v2.1.142 |
|---|---|---|
| `tools` | 26 | 29 (3 new platform tools) |
| `system_prompt` chars | 12968 | 12937 (minor wording revisions) |
| `anthropic_beta` | includes `context-1m-2025-08-07` | drops it |

`context-1m-2025-08-07` is the long-context beta Anthropic added for the 1M-context Sonnet/Opus rollout. It now requires Extra Usage billing for OAuth-bearer requests; bare-subscription calls with the flag set get a 400 *"This authentication style is incompatible with the long context beta header"* on the Haiku path.

The v3.37.20 (#266) per-account auto-retry already handles this — strips both `context-1m-2025-08-07` and `context-management-2025-06-27` on the long-context-error pattern, caches the rejection so subsequent requests on that account skip both flags. So bundled-template users on v3.38.0–v3.38.2 saw correct behaviour after a one-time per-account 400 round-trip, then cached. This release eliminates that round-trip by aligning the bundled snapshot with what CC v2.1.142 actually sends.

No code paths change. The auto-retry stays as defense-in-depth for future Anthropic-side beta deprecations (and for users on live capture whose extracted template happens to still include a deprecated flag).

### Why bake instead of strip-in-code

Stripping the flag in code would diverge the bundled template from "what the installed CC actually sends." The wire-fidelity story since v3.22 has been: dario sends the same shape CC sends. Anthropic removed the flag from CC v2.1.142's wire set; dario's bundled fallback should mirror that. A static strip would also be a maintenance burden — the next flag to be added or removed needs the same hand-fix, where re-bake from a real CC binary picks up the new wire shape for free.

## [3.38.2] - 2026-05-14

### Added — `--stealth` preset (#268)

v3.38.0 shipped six knobs for behavioral pacing (think-time + session-start jitter), all defaulting to 0 = off. The feature existed but nobody was going to tune six numbers. `--stealth` flips each resolver's zero-default to a non-zero preset sized for real-CC inter-arrival statistics, all in one flag.

| Knob | v3.38.1 default | Under `--stealth` |
|---|---|---|
| `--pace-jitter` | 0 | 300 |
| `--think-time-base` | 0 | 800 |
| `--think-time-per-token` | 0 | 4 |
| `--think-time-jitter` | 0 | 1500 |
| `--think-time-max` | 30000 | 25000 |
| `--session-start-min` | 0 | 1200 |
| `--session-start-jitter` | 0 | 3000 |

Per-knob explicit flags and env vars still win over the stealth default — workflow is *flip stealth on, tune any axis afterwards*. Env mirror: `DARIO_STEALTH=1`. No behavior change when omitted or false — every default stays at zero.

## [3.38.1] - 2026-05-14

### Fixed — CodeQL `js/clear-text-logging` false positive on the "already running" banner

The port-conflict banner shipped in v3.37.20 (#266) logs the `oauth` field from `/health`. That field is a status enum (`'healthy' | 'expired' | 'broken' | 'none' | 'degraded'`) — not a token, not a credential. CodeQL's `js/clear-text-logging` heuristic flags any logged field whose key contains "oauth" regardless of value, so the v3.38.0 release triggered a security alert at the repo level.

Replaced the direct `body.oauth` interpolation with an allow-list filter: only the known status enum values are passed through; anything else (including a hypothetical malicious `/health` impersonator returning a real token in the field) is reported as `unknown`. The fix is defense-in-depth — `/health` is on `127.0.0.1` by default and the route handler never reads tokens into the response — but it eliminates the heuristic alert at source.

No runtime behavior change for legitimate dario instances. The status string shown to operators is identical to v3.37.20–v3.38.0.

## [3.38.0] - 2026-05-14

### Added — response-correlated think time + session-start jitter (#267)

Closes the behavioral/temporal axis the wire-fidelity work doesn't touch. Existing inter-request pacing (`--pace-min`, `--pace-jitter`) enforces a floor on wall-clock distance between requests but doesn't model two patterns present in real interactive CC sessions and absent in machine-paced agent loops:

1. **Post-response read time correlated with response length.** Real users read the response before sending the next message; long responses → longer pauses. Agent loops fire the next request as soon as the client can stamp one out — a detectable inter-arrival distribution.
2. **Session-start latency.** Every new session-id (single-account rotation, first startup) previously fired the first request at machine speed (`lastRequestTime=0` short-circuited pacing). Every session opened identically — a long-run statistical signal. Real CC users open a session by opening the binary and typing — seconds of latency, not microseconds.

Six new opt-in knobs (all default 0 = off, v3.37.20 behaviour preserved exactly):

| Flag | Env | Default |
|---|---|---|
| `--think-time-base=MS` | `DARIO_THINK_TIME_BASE_MS` | 0 |
| `--think-time-per-token=MS` | `DARIO_THINK_TIME_PER_TOKEN_MS` | 0 |
| `--think-time-jitter=MS` | `DARIO_THINK_TIME_JITTER_MS` | 0 |
| `--think-time-max=MS` | `DARIO_THINK_TIME_MAX_MS` | 30000 |
| `--session-start-min=MS` | `DARIO_SESSION_START_MIN_MS` | 0 |
| `--session-start-jitter=MS` | `DARIO_SESSION_START_JITTER_MS` | 0 |

`think_time_delay = base + perToken * lastResponseTokens + U(0, jitter)`, clamped to `max`. Stamped only on 2xx responses so error responses don't pin the next request's delay to `base` needlessly. All three pacing layers (pace, think, session-start) combine with `Math.max` — each enforces an independent floor.

Pure delay calculators live in `src/pacing.ts`, deterministic over `(now, state, cfg, rng)`. 70 unit tests cover short-circuits, base only, perToken scaling, max cap, jitter via injected rng, env precedence, and explicit override precedence.

### Fixed — TS flow narrowing on `upstreamAbortReason`

Widens the declaration via `as UpstreamAbortReason` cast so TS flow narrowing from the synchronous `sse_overflow` assignment in the streaming branch doesn't shadow the callback-based `timeout` / `client_closed` assignments at the catch site. Uncovered when the new pacing code paths shifted line numbers; was latently incorrect in earlier releases.

## [3.37.20] - 2026-05-14

### Fixed — `dario login` / `dario proxy` no longer crashes when already running (#266)

When port 3456 is already in use, dario now probes `/health` before erroring. If dario itself is already on that port, it prints the "already running" banner (OAuth status + usage env vars) and exits 0. Running `dario login` twice in a row — common during first setup — is now a no-op instead of a crash. If the port belongs to a different process, the error message now includes a `kill $(lsof -ti:<port>)` hint.

### Fixed — Haiku 400 on long-context betas with OAuth (#266)

The `isLongContextError` retry previously stripped only `context-1m-2025-08-07`. On models that also reject `context-management-2025-06-27` with OAuth subscription auth (e.g. Haiku), the retry re-sent `context-management` and got a second 400 forwarded to the client. Both long-context betas are now stripped together on retry. All 12 e2e tests pass including Haiku non-stream.

## [3.37.19] - 2026-05-14

### Fixed — `dario doctor --usage` works when proxy auth is configured (#264)

Probe construction now reads `DARIO_API_KEY` from env when authorizing against the local proxy. Previously the probe hard-coded `Authorization: Bearer dario`, so any deploy that set a real `DARIO_API_KEY` (every non-loopback bind per the README's documented security guidance) got 401 on every probe and the doctor reported `[WARN] Usage snapshot probe failed: all probe requests failed`.

That command is the first thing `docs/why-now-2026-06.md` recommends migrating users run as a diagnostic. The WARN made dario look broken at exactly the wrong moment — first impression for users coming from competing proxies after 2026-06-15.

Falls back to literal `dario` when `DARIO_API_KEY` is unset so local-dev probes against a no-auth proxy still work. The direct-to-Anthropic fallback path (when proxy isn't running) was unaffected.

### CI — cap_drop ALL smoke test (#263)

Adds a `docker-cap-drop-smoke` job to `.github/workflows/ci.yml` that builds the image from the PR's Dockerfile (single-arch, GHA-cached) and runs three smoke tests under `--cap-drop=ALL --security-opt=no-new-privileges:true`:

1. `dario --help` — non-empty command-list output
2. `dario doctor` — entrypoint successfully exec's the CLI
3. `dario proxy` — proxy boots without restart-looping; defensive grep for the exact error strings v3.37.16 (`chown: ... Permission denied`) and v3.37.17 (`su-exec: setgroups: Operation not permitted`) emitted during their respective regressions

~46s per CI run, GHA cache keeps subsequent runs fast. Complements the existing post-publish `--help` smoke from RELEASING.md (which catches dario#143 silent-CLI) — pre-release gate now covers both classes.

## [3.37.18] - 2026-05-14

### Fixed — restore `USER dario` default for cap_drop deploys (regression in v3.37.16 + v3.37.17)

**Both v3.37.16 and v3.37.17 break container startup under `cap_drop: ALL`.** v3.37.16 failed on `chown` (no CAP_CHOWN); v3.37.17 fixed the chown to be conditional but still failed on `su-exec: setgroups: Operation not permitted` (privilege-drop requires CAP_SETGID/CAP_SETUID, also gone under `cap_drop: ALL`). The fundamental issue: any privilege-drop pathway needs caps that the hardened config strips.

Fix: restore `USER dario` as the default in the Dockerfile. The entrypoint script is still present and still does self-heal when explicitly invoked as root, but that's now an opt-in operation rather than the default startup flow.

What this means concretely:

- **Default deploy (`USER` not overridden, any compose hardening including `cap_drop: ALL`):** container starts as the dario user. Entrypoint's `id -u != 0` branch exec's the CLI directly. No chown, no su-exec, no caps required. Works.
- **Recovery deploy (`docker run --user 0 ...` + `cap_add: [CHOWN, SETUID, SETGID, FOWNER]` for one boot):** entrypoint chowns the volume, su-exec's down to dario, normal operation. Operator can then drop caps again on subsequent boots.
- **Recovery deploy without re-adding caps:** entrypoint logs warnings about missing capabilities and gracefully degrades. Subsequent writes may EACCES but the container itself starts.

The original automatic-self-heal-on-every-start design from v3.37.16 was incompatible with `cap_drop: ALL` because that pattern requires either (a) staying as root (which dario shouldn't) or (b) privilege-dropping via su-exec (which needs caps the hardened config drops). The current design preserves the security default for everyone, and makes self-heal an explicit operator action for the recovery case.

Anyone on v3.37.16 or v3.37.17 with cap-dropped containers needs to upgrade.

## [3.37.17] - 2026-05-14

### Fixed — entrypoint hotfix for cap_drop deploys (regression in v3.37.16)

**v3.37.16 broke container startup for any deploy that runs with `cap_drop: ALL` (a common hardening pattern in docker-compose configurations).** Anyone on v3.37.16 with a cap-dropped container saw an infinite restart loop with `chown: /home/dario/.dario: Permission denied` in the logs — please upgrade to v3.37.17.

Root cause: the v3.37.16 self-heal entrypoint (#259) ran `chown -R dario:dario /home/dario/.dario` unconditionally at startup. Under `cap_drop: ALL`, the container is root but has no `CAP_CHOWN`, so the chown EPERMs and the entrypoint exits before su-exec can hand off to the dario user.

Fix: make the chown conditional. The entrypoint now skips it entirely when the volume is already correctly owned (the normal case — every container start after the first), and degrades gracefully with a clear log message when chown is needed but unavailable. Net effect on the three deploy scenarios:

- **Normal start (volume already dario-owned, any caps):** no chown attempted. Works under `cap_drop: ALL`.
- **Recovery start (volume root-owned from a `--user 0` op) + caps available:** chown succeeds, volume is healed, log line confirms it.
- **Recovery start + `cap_drop: ALL`:** chown fails, container still starts, log line explains how to recover (one boot with `cap_add: [CHOWN, FOWNER]`, then drop caps again).

The mkdir at the start of the entrypoint is also now best-effort (`|| true`) for the same defensive reason.

## [3.37.16] - 2026-05-14

### Documentation — 2026-06-15 Anthropic plan-change positioning (#255, #256, #257)

Adds an explicit README section ("What changes 2026-06-15 (and why dario doesn't)") plus README + `docs/faq.md` FAQ entries explaining how dario's wire-fidelity replay design predates the upstream change and continues routing requests through the interactive Claude Code subscription pool regardless of whether the originating local tool was `claude -p`, the Claude Agent SDK, Cline, Aider, or anything else. Also adds a stand-alone deep doc at `docs/why-now-2026-06.md` that the README's new section links to — full mechanism explanation plus two diagnostic checks (rate-limit-header comparison + `dario doctor` sanity check) users can run after 2026-06-15 lands to verify their wire path is still classified as interactive subscription billing on their own setup.

Background: starting 2026-06-15, Anthropic moves `claude -p` and Claude Agent SDK usage to a separate fixed monthly credit pool ($20 Pro / $100 Max 5x / $200 Max 20x), then per-token API pricing once exhausted. Proxies that forward those request shapes through unchanged will see their users' agentic traffic land in the smaller credit bucket. Dario's Claude backend has always rewritten outbound requests to look like interactive Claude Code (headers, body key order, TLS stack, session-id lifecycle) — this is what the wire-fidelity work in `docs/wire-fidelity.md` exists to do. No code changes were needed for the transition; the docs just make the structural advantage explicit.

### Fixed — `dario doctor` no longer shows misleading WARNs on container deploys (#258)

Two diagnostics in `dario doctor` were marked `[WARN]` when the underlying state was actually fine, which scared new users on containerized deploys into thinking the install was broken:

- **`dario` version row**: `package.json` is now copied into the runtime image so doctor can read the version. Previously container deploys saw `[WARN] dario  package.json not readable — version unknown` while the binary itself worked correctly.
- **`CC binary` row**: not having a local `claude-code` install is the correct state for containerized deploys and CI runners — dario uses the bundled scrubbed template (whose freshness is surfaced by the separate "Template" row). Downgraded the row from `[WARN]` to `[INFO]` with a message that explains both the current state and the upside of installing CC locally (auto-refresh from your own binary).

Net effect: the standard containerized `dario doctor` report is green-and-blue-only after this release (assuming OAuth + template are themselves healthy).

### Fixed — Docker self-heal entrypoint recovers volume ownership automatically (#259)

Adds `docker-entrypoint.sh` that runs as root briefly at container start, chowns `/home/dario/.dario` to `dario:dario`, then drops privileges via `su-exec` before exec'ing the CLI. Without this, any prior `docker run --user 0 ...` recovery op (the documented incantation for wiping a broken credentials file before `--force-reauth` shipped in v3.37.11) leaves the config volume root-owned. Subsequent normal-user container starts then see EACCES on every write — the dario user can't refresh credentials, can't persist a new login, and the container drifts into a state that *presents* as an OAuth bug (refresh failing, /health going degraded) but is actually a filesystem ownership issue.

Operators who run `docker run --user dario ...` opt out of the self-heal and the entrypoint respects that (script detects non-root and exec's directly without chowning). Adds the alpine `su-exec` package (~10KB, no shell, no PAM).

## [3.37.15] - 2026-05-14

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.140` → `2.1.141` for CC v2.1.141. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [3.37.14] - 2026-05-12

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.139` → `2.1.140` for CC v2.1.140. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [3.37.13] - 2026-05-11

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.138` → `2.1.139` for CC v2.1.139. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [3.37.10] - 2026-05-09

Community contribution from [@Saik0s](https://github.com/Saik0s) — thank you. (#222)

### Changed — `opus` shortcut now resolves to `claude-opus-4-7`

The `opus` and `opus1m` aliases now route to `claude-opus-4-7` and `claude-opus-4-7[1m]` respectively, matching what most users mean when they ask for "opus" today. Anyone who specifically wants to pin to claude-opus-4-6 can now use the new `opus46` alias as a legacy escape hatch — both versions remain available, the default just shifted to current.

`/v1/models` lists `claude-opus-4-7` first, ahead of `claude-opus-4-6`.

`sonnet`, `haiku`, `sonnet1m` are unchanged.

### Changed — `Access-Control-Allow-Headers: *, Authorization`

CORS preflight now responds with the wildcard `*` for custom request headers, with `Authorization` listed explicitly. Per the Fetch spec, `*` covers any custom header in non-credentialed mode but does NOT cover the "CORS non-wildcard request-header names" set, which currently has exactly one member: `Authorization`. Listing it explicitly alongside the wildcard is the correct shape for browser-based clients that want to send custom headers without each one needing to be enumerated in the dario response.

The change unblocks browser-side clients that need to send headers like `x-app-name` or `x-trace-id` through dario without dario having to know about each one in advance.

## [3.37.9] - 2026-05-09

A reliability + UX cycle on top of the routine drift catch-up. Five changes from a live Max+Pro pool-mode e2e session:

### Fixed — pool selector skips accounts in auth-failure cool-down (#234)

`AccountPool.select()` previously routed by headroom only. 401/403 responses don't include rate-limit headers, so a server-invalidated account looked identical to a healthy idle one to the selector — every request continued to route at the dead account until rate-limit data eventually moved (which it can't, because there's no traffic landing on a dead account that succeeds).

Reproed live: 2-account pool with one stale-token account, sent 3 requests, all 3 routed to the dead account, peer never tried.

Fix: per-account auth-failure cool-down on `PoolAccount` (60s base, exponential backoff capped at 30 min). New methods `markAuthFailure` / `clearAuthFailure`. `select()` / `selectExcluding()` / `selectSticky()` / `status()` all skip cool-down'd accounts. Proxy response handler marks on 401/403, attempts in-request failover (mirroring the existing 429 path), and clears on 2xx success. Surfaces in `/accounts` as `status: "auth-cooldown"` with `cooldownMs` and `consecutiveAuthFailures` fields. 27 new unit tests.

### Fixed — pool's back-filled `login` snapshot auto-resyncs at startup (#235)

The single-account path keeps refreshing `~/.dario/credentials.json` independently. Each refresh issues new tokens; Anthropic invalidates the previous refresh_token. The pool's `accounts/login.json` snapshot — frozen at back-fill time — is now wrong on both fields, but its `expiresAt` metadata still says "healthy" so the selector keeps picking it.

Fix: at proxy startup, before loading the pool, `resyncLoginFromCredentialsIfStale()` compares `accounts/login.json` against the current `credentials.json` and overwrites the snapshot when they diverge — preserving the pool-internal `deviceId` / `accountUuid`, rotating just the OAuth tokens. Idempotent on repeated invocation. Logs `[dario] re-synced pool \`login\` account from current credentials.json (was stale; dario#235)` when a resync runs. 17 new unit tests.

### Fixed — Windows URL dispatch preserves OAuth query parameters

`explorer.exe URL` re-shells the URL through the registered browser's command-line template in some Windows configurations. Any `&` past the first one gets re-parsed as a cmd separator, so a long OAuth URL with 7+ query parameters loses its trailing params (typically `state=...`), and the upstream returns `Invalid OAuth Request — Missing state parameter`.

Switched the win32 path from `explorer.exe URL` to `rundll32 url.dll,FileProtocolHandler URL` — Microsoft's documented Win32 entry point for "open URL with default handler". System32 binary, invokes the DLL function directly with the URL as a single in-process string, no command-line re-parsing through the registered handler's template. macOS / Linux paths unchanged.

### Added — `dario accounts add --manual` / `--headless` flag

`--manual` has been documented and working for `dario login` since v3.31.x but `dario accounts add` silently ignored it. With the rundll32 fix above, the auto-callback flow works on Windows; `--manual` is the escape hatch for SSH / container / no-browser-on-this-machine setups, and as a fallback when URL dispatch can't be relied on.

New `addAccountViaManualOAuth(alias)` in `accounts.ts` mirrors `startManualOAuthFlow` from `oauth.ts`. The `accounts add` CLI handler routes through it when the flag is present. Help text updated. `readLineFromStdin` is now exported from `oauth.ts` so `accounts.ts` reuses the prompt without duplicating it.

### Added — UX parity between `dario login` and `dario accounts add`

Two small UX touches that existed on `dario login` but not on `accounts add`, even after the `--manual` wiring above:

- **Headless-environment hint before launching the browser.** `detectHeadlessEnvironment()` already returned a reason string when SSH / container / no-DISPLAY was detected. `dario login` printed a one-line note suggesting `--manual`; `accounts add` silently opened the browser. Now both flows print the same hint.
- **Targeted callback-failure error hint.** `dario login` matches `/callback server|EADDRINUSE|bind|timed out/` against the error message and suggests `--manual` when the auto flow fails. `accounts add` mirrored the same regex (plus `did not receive` for OAuth-response-without-code).

### Maintenance — CC drift catch-up (v2.1.137 + v2.1.138)

Anthropic shipped two CC patch versions in a single day (v2.1.137 and v2.1.138). Both surfaced via `cc-drift-watch.yml`; this release subsumes both drift PRs (#229 → v2.1.137, #231 → v2.1.138) into one bump targeting the latest.

- `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.136` → `2.1.138`.
- Bundled `src/cc-template-data.json` re-captured against CC v2.1.138. Substantive content unchanged (27 → 27 tools, system_prompt diff is gitStatus-header capture variance only — no tool definition or behavioral instruction moved).
- `user-agent` claude-cli/2.1.136 → 2.1.138. CC's bundled `@anthropic-ai/sdk` `x-stainless-package-version` stayed at 0.93.0 across both v2.1.137 and v2.1.138, so no SDK shift this cycle.

The wire is still locked across the v2.1.13x line — three patch releases (133 → 136 → 138) and zero functional changes to the captured agent shape.

### Tests

`npm test` count: 60 → 62 (+2 new test files: `test/pool-auth-cooldown.mjs` 27 assertions, `test/resync-login-stale.mjs` 17 assertions). `test/open-browser.mjs` updated for the rundll32 argv shape (22 → 30 assertions). All green.

Closes #234, #235. Subsumes #229, #231 (drift bot PRs).

## [3.37.8] - 2026-05-08

### Changed — pool-mode visibility on every proxy startup

`dario proxy` now prints a `Pool:` line in the startup banner alongside `OAuth:` and `Model:`. Previously this line was only emitted when pool mode was already active, so the multi-account feature was effectively invisible to single-account users — the path most users start on.

Single-account banner now reads:

```
  Pool: single-account (run `dario accounts add <alias>` to pool multiple subscriptions)
```

Pool-mode banner reads:

```
  Pool: 2 accounts loaded — headroom-routed, sticky for multi-turn
```

The earlier pre-banner `Pool mode: N accounts loaded` log line is dropped — the new formatted banner line subsumes it.

`dario doctor` got the symmetric treatment: the single-account `[INFO] Pool` line now inlines the `dario accounts add <alias>` call-to-action instead of just stating "no pool configured".

No behavioral change. Pool routing, headroom selection, sticky bindings, in-flight 429 failover, the migration-on-first-add path — all unchanged. This is purely surfacing the feature in two of the highest-traffic places (proxy startup + doctor) so single-account users discover it without having to dig into `dario --help` or the README.

### Maintenance — CC drift bump (subsumes drift bot's auto-PR for v2.1.136)

- `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.133` → `2.1.136`.
- Bundled `src/cc-template-data.json` re-captured against CC v2.1.136. Substantive content unchanged: 27 → 27 tools, system_prompt diff is gitStatus-header capture variance only (different branch + commit list in the maintainer's local checkout at capture time), no tool definition or behavioral instruction changed.
- `user-agent` claude-cli/2.1.133 → 2.1.136 and CC's bundled `@anthropic-ai/sdk` `x-stainless-package-version` 0.81.0 → 0.93.0 — both reflected in the re-bake so the wire-shape stays exact-match against current CC.

## [3.37.7] - 2026-05-07

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.132` → `2.1.133` for CC v2.1.133. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [3.37.6] - 2026-05-07

### Added — supply-chain attestation on the GHCR image

The Docker image now ships with provenance + SBOM manifests attached, matching what `npm publish --provenance` already does for the npm package. The `docker/build-push-action` invocation in both `cc-drift-auto-release.yml` and `docker-publish.yml` gained `provenance: true` + `sbom: true` (#218); this is the first release that exercises that path. Verify on the published image with:

```sh
docker buildx imagetools inspect ghcr.io/askalf/dario:v3.37.6 --raw \
  | jq '.manifests[].annotations'
```

You should see `vnd.in-toto.attestation+v0.1` (provenance) and `application/vnd.cyclonedx+json` (SBOM) manifest entries in the index. Closes the README "every release is SLSA-attested" claim across both artifact types.

### Added — release-pipeline concurrency group

Added `concurrency: { group: cc-drift-auto-release-master, cancel-in-progress: false }` to the release job (#218). Serializes overlapping triggers — a `pull_request: closed` and the `:15-past-the-hour` cron firing seconds apart can no longer both pass the gate step (TOCTOU on `gh release view`) and race on `gh release create`. `cancel-in-progress: false` because in-flight runs are doing real work (build / test / publish); the second trigger waits, doesn't abort.

### Added — `docs/returning.md`, `docs/compat-matrix.md`, `CLAUDE.md`

Three new docs landed during the post-Colossus-deal prep cycle:

- **`docs/returning.md`** (#217) — five-minute landing page for users who set dario up earlier in the v3.x cycle and drifted off. Covers what changed (cc-drift-watch hourly, GHCR image, `--manual` OAuth, pool mode, `--system-prompt=partial`, MCP / sub-agent), upgrade vs fresh-install, keeping Codex CLI / Cursor BYOK / OpenAI direct on the same proxy via `dario backend add openai`, multi-account pool, k8s, and a `--passthrough` deprecation note.
- **`docs/compat-matrix.md`** (#220) — one-page status table per tool, working / inferred / untested. 17 tools across Claude Code, Cursor, Continue, Aider, Cline / Roo / Kilo, Zed, OpenHands, OpenClaw, hands, CC sub-agents, Claude Agent SDK, MCP clients, Codex CLI, Hermes, Windsurf, Claude Desktop, GitHub Copilot. Each cell links to the walkthrough or per-tool docs that back it.
- **`CLAUDE.md`** (#219) — repo memory for Claude Code and other LLM coding agents. No session-URL footers, no "Generated by Claude" markers, match the existing prose voice in docs, stay out of the cc-drift bot's lane on `maxTested` bumps.

### Added — Codex CLI passthrough smoke test

`test/openai-backend-passthrough.mjs` (#220, 18 assertions): in-process `node:http` mock on an ephemeral port, calls `forwardToOpenAI` with a Codex-CLI-shape body (function-calling tools array, `tool_choice: 'auto'`, `stream: false`, `gpt-4o` model). Verifies byte-for-byte body passthrough, `Authorization` swap from client bearer to backend key, no `anthropic-beta` / `x-api-key` leak through, response/CORS forwarding. Backs the README's "Codex CLI" hero claim — generic OpenAI-compat passthrough holds, no Codex-specific code path needed. Auto-discovered by `test/all.test.mjs`.

### Changed — README hero, FAQ, count refresh

- **Hero one-liner** now lists Codex CLI alongside Cursor / Aider / Cline / Zed (#217).
- **30-seconds quickstart** gained a Docker pointer to `ghcr.io/askalf/dario:latest` and `docs/docker.md` (#217) — image landed in #208, framing was npm-only.
- **New FAQ entry** for the returner case pointing at `docs/returning.md` (#217).
- **Count refresh** (#219, follow-up in #220 for `agent-compat.md`): `~12,650` lines / `27` files / `59` TOOL_MAP entries → `~13,170` / `28` / `66`.

### Changed — `.dockerignore` defensive excludes

Added `.env`, `.env.*`, `*.local.json` (#219). Defense in depth — none referenced by the Dockerfile's `COPY` directives, but a developer's local `.env` shouldn't land in BuildKit's RAM during the build context load.

## [3.37.5] - 2026-05-06

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.128` → `2.1.132` for CC v2.1.132. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [3.37.4] - 2026-05-05

### Fixed — `vX.Y` and `vX` Docker tags lost their `v` prefix

The first GHCR publish in v3.37.3 produced rolling tags `:3.37` and `:3` instead of the documented `:v3.37` and `:v3` because the metadata-action match pattern used `pattern=v(\d+\.\d+),group=1` — extracting capture group 1 strips the `v` prefix from the output. Pinned tags `:v3.37.3` and `:latest` were unaffected.

This release fixes both publish paths:

- **`cc-drift-auto-release.yml`** — dropped `group=1` and the parens; pattern is now `v\d+\.\d+` (no capture group), so the metadata-action outputs the full match including the `v` prefix.
- **`docker-publish.yml`** — switched from `type=semver,pattern={{major}}.{{minor}}` (which strips `v`) to `pattern=v{{major}}.{{minor}}` (literal `v` in the template). Same idea, semver-flavor syntax.

After v3.37.4 ships, `:v3.37` and `:v3` resolve as documented, and the orphan `:3.37` and `:3` from v3.37.3 stay frozen at the v3.37.3 image until the next release that would normally have advanced them.

## [3.37.3] - 2026-05-05

### Added — official Docker image at `ghcr.io/askalf/dario`

The Dockerfile + docs landed in dario#207, but the publish wiring didn't — `ghcr.io/askalf/dario:latest` was 404'ing because no workflow ever pushed an image. This release closes that gap.

- **`docker-publish.yml`** — new workflow on `release: published` for the manual-release fallback path. Multi-arch buildx for `linux/amd64` + `linux/arm64`, GHCR auth via `GITHUB_TOKEN`, semver-derived tag matrix (`vX.Y.Z`, `vX.Y`, `vX`, `latest`).
- **`cc-drift-auto-release.yml`** — added inline docker build/push steps after the inline npm publish. Same loop-protection reasoning that forced inline npm publish: `gh release create` invoked from a workflow uses GITHUB_TOKEN attribution, which suppresses downstream `release: published` triggers, so docker-publish.yml never fires from this path.
- **`packages: write`** added to the cc-drift-auto-release.yml permissions block for the inline GHCR push.

Both publish paths build the same Dockerfile and tag with the same matrix; Docker tags overwrite, so a duplicate run for the same release is a safe no-op.

## [3.37.2] - 2026-05-04

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.126` → `2.1.128` for CC v2.1.128. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [3.37.1] - 2026-05-03

### Drift fix — `--effort=max` (CC v2.1.126 supported, dario didn't)

CC's `--effort` flag accepts `low|medium|high|xhigh|max`; dario's enum stopped at `xhigh` so `dario proxy --effort=max` errored with *"Invalid --effort value"*. Surfaced from a real user request in dario#190 — they were comparing dario behavior to CC's max-thinking mode and couldn't pin it through the proxy.

Verified by capture against the installed CC binary: `claude --effort=max --print -p hi` wires `output_config.effort: "max"` cleanly (same shape as the other levels, `effort-2025-11-24` beta gate already present). No other levels are missing — just `max`.

### Added

- `'max'` added to `EffortValue` type and `VALID_EFFORT_VALUES` constant.
- `dario proxy --effort=max` and `DARIO_EFFORT=max` now valid; outbound `output_config.effort` becomes `"max"` on non-haiku requests.
- Test coverage in `test/effort-flag.mjs`: `VALID_EFFORT_VALUES.includes('max')`, `length === 6`, `resolveEffort('max', {}) === 'max'`, client-passthrough of `"max"`, `buildCCRequest` integration, CLI parser.

### Files

- `src/cc-template.ts` — `EffortValue` union + `VALID_EFFORT_VALUES`, docstring.
- `src/cli.ts` — `--effort=` help text.
- `test/effort-flag.mjs` — added `max` cases, bumped length assertion, updated invalid-value stderr regex.

## [3.37.0] - 2026-05-02

Adds `dario shim --priority=<level>` for setting the spawned child's scheduling priority. Cross-platform via Node's `os.setPriority` — `BELOW_NORMAL_PRIORITY_CLASS` on Windows / `nice +7` on POSIX for `below-normal`, `IDLE_PRIORITY_CLASS` / `nice +19` for `low`. Default remains `normal` (no behavior change for existing users).

### Why this is needed

When claude is running on the same Windows machine you're RDP'd into, agent-loop bursts can saturate the CPU and starve kernel network IO threads. The result is a drop pattern that *looks* like a network problem — every NIC drops, RDP socket writes return `ERROR_SEM_TIMEOUT` (`0x80070079`), reason code `2147942521` in the TerminalServices log — but is actually CPU starvation above the NIC layer. Other devices on the network are unaffected; gateway pings stay clean. Lowering the claude child's priority lets the kernel preempt it when it needs to send a packet. Same throughput when nothing else needs CPU; instant preemption when something does.

Pattern confirmed end-to-end: dropped to `BelowNormal` mid-session and observed the symptom move from "every 2-15 minutes" to "intermittent at much lower rate." On very modest hardware (4-core / 4-thread Sandy Bridge era), `--priority=low` plus a manual `(Get-Process claude).ProcessorAffinity = 0x07` reserving one logical CPU for the OS is the belt-and-suspenders combo. Documented in [`shim.md`](./docs/shim.md) and [`faq.md`](./docs/faq.md).

### Added

- `dario shim --priority=normal|below-normal|low -- <cmd>` flag — wires through to `runShim()` as a typed option, applied via `os.setPriority(child.pid, ...)` after spawn. Best-effort: failures are logged at `-v` and the child continues at default. Verbose mode prints the priority change line so users can confirm the call succeeded.
- `ShimHostOptions.priority` field exposed on the public host API for programmatic callers.
- `ShimPriority` type export.

### Files

- `src/shim/host.ts` — `setPriority` import, `ShimPriority` type, `priorityValue()` helper, post-spawn priority application with try/catch and verbose logging.
- `src/cli.ts` — `--priority=<level>` flag parsing in the `shim` subcommand, with explicit input validation (rejects unknown values with exit 1) and an updated usage line.
- `docs/commands.md` — flag row update.
- `docs/shim.md` — full section on the RDP-host scenario, the cross-platform mapping table, and the recommendation matrix.
- `docs/faq.md` — new entry "My RDP / RemotePC session randomly drops while claude is working" with the three-fix escalation path.

### Backward compatibility

Default `priority=normal` is a no-op (the `setPriority` call is skipped entirely). Existing `dario shim` invocations behave identically. No env var, no breaking changes.

## [3.36.0] - 2026-05-02

Fix Cursor BYOK routing for Claude (dario#190) — apply `MODEL_ALIASES` at request time on the provider-prefix path, plus surface Cursor's built-in name collision in the docs so users don't lose hours debugging "looks fine, charges API costs anyway."

### Why this is needed

Cursor's "Override OpenAI Base URL" silently rewrites any model name it recognizes as built-in (`claude-opus-4-7`, `claude-sonnet-4-6`, etc.) to its own Anthropic gateway path. Requests never reach `localhost:3456`; the user's Cursor API credits get charged; `dario doctor --usage` stays at 0.0% used. There's no "Override Anthropic Base URL" in Cursor and no plans to ship one ([year-old open feature request](https://forum.cursor.com/t/missing-anthropic-base-url-override-in-cursor-byok/158805)).

The only workaround is to use a model name Cursor doesn't recognize — naturally that means dario's `claude:`/`anthropic:` provider-prefix syntax. But the request-time path didn't resolve aliases, so `claude:opus` would forward `model: "opus"` upstream and Anthropic 400'd it. Users had to type the full `claude:claude-opus-4-7` to make it work. This release closes that gap.

### Changed — `claude:opus` / `anthropic:opus` now resolve aliases upstream

`MODEL_ALIASES` (`opus` → `claude-opus-4-6`, `sonnet` → `claude-sonnet-4-6`, `haiku` → `claude-haiku-4-5`, plus `opus1m`/`sonnet1m`) now applies at request time on the provider-prefix path, not just at CLI startup. So `model: "claude:opus"` arrives upstream as `claude-opus-4-6` exactly like `--model=opus` would have.

```jsonc
// Cursor sends:
{ "model": "claude:opus", "messages": [...] }

// dario forwards upstream:
{ "model": "claude-opus-4-6", "messages": [...] }
```

OpenAI-side prefixes (`openai:`, `groq:`, `openrouter:`, `local:`) keep their pass-through behavior — they go to the configured backend with the stripped name unchanged, since those backends decide their own model namespace.

### Docs

- `docs/agent-compat.md` Cursor section rewritten with a prominent built-in-collision warning, the `claude:opus` / `claude:sonnet` / `claude:haiku` workaround, the "no Verify button in recent Cursor" note (UI removed it; the green toggle is sufficient), and a verification checklist that surfaces the `dario proxy --verbose` line you should see when the prefix path activates. Notes that there is no "Override Anthropic Base URL" in Cursor and links the open feature request.

### Files

- `src/proxy.ts` — extracted `resolveClaudeAlias(model)` helper from the existing `MODEL_ALIASES` table; called from the provider-prefix block when `forcedProvider === 'claude'`. Unknown / canonical names pass through unchanged. Verbose log now includes an `(alias: opus → claude-opus-4-6)` annotation when resolution fires.
- `test/provider-prefix.mjs` — extended with 10 new assertions covering `resolveClaudeAlias` directly: short aliases (`opus`/`sonnet`/`haiku`/`opus1m`/`sonnet1m`), canonical pass-through (`claude-opus-4-7`/`claude-sonnet-4-6`/`claude-haiku-4-5`), unknown-name pass-through, empty string. Total 26/26 assertions in this file.
- `docs/agent-compat.md` — Cursor section rewrite (see above).

## [3.35.0] - 2026-05-02

Adds `--upstream-proxy=<url>` / `--via=<url>` / `DARIO_UPSTREAM_PROXY` for routing dario's outbound traffic (api.anthropic.com requests, OpenAI-compat backend forwarding, OAuth flows) through an HTTP/HTTPS proxy without putting the entire host on a system VPN. Pairs with the HTTP-proxy endpoint of common VPN providers (Mullvad, AirVPN), corporate proxies, privoxy-on-Tor, Cloudflare WARP's proxy mode, or self-hosted squid in a desired jurisdiction.

### Added — `--upstream-proxy=<url>` / `--via=<url>` flag

New flag (and `DARIO_UPSTREAM_PROXY` env mirror) wraps `globalThis.fetch` at startup so every dario-side fetch — `/v1/messages` upstream, `/v1/chat/completions` upstream, OAuth refresh, drift checks, doctor probes — goes through the supplied proxy. Localhost-bound fetches (loopback / `127.0.0.1` / `::1` / `*.localhost`) bypass the wrapper, so the inbound HTTP server and any internal self-targeting calls aren't accidentally tunneled.

```bash
dario proxy --upstream-proxy=http://10.64.0.1:80           # Mullvad HTTP endpoint
dario proxy --via=http://127.0.0.1:8118                    # local privoxy (e.g. on top of Tor)
DARIO_UPSTREAM_PROXY=http://user:pass@proxy.corp:8080 dario proxy
```

### Constraints

- **Requires Bun runtime.** Bun's `fetch` implements the `proxy` option natively. Node's built-in fetch (undici-backed) ignores it silently — to avoid a false-success failure mode where the flag appears to work while requests actually go direct, dario refuses to start with `--upstream-proxy` unless running under Bun. dario already auto-relaunches under Bun for TLS-fidelity reasons; this lands cleanly on the existing Bun-preferred architecture.
- **HTTP/HTTPS schemes only.** SOCKS is rejected at parse time with a clear error pointing at the HTTP-proxy endpoints common providers expose alongside SOCKS5, plus the privoxy-bridge fallback for SOCKS-only providers (Bun 1.3.x's `UnsupportedProxyProtocol` for `socks5://`).
- **TLS terminates end-to-end at Anthropic.** The proxy sees only destination hostname (via SNI) and byte timing. Bun's BoringSSL ClientHello is preserved.
- **CC's own outbound (during live capture)** is not affected — the spawned `claude` binary uses the host's network. Use a system VPN (Option A in `docs/vpn-routing.md`) if you also want CC's capture traffic tunneled.

### Files

- `src/outbound-proxy.ts` (new) — `parseOutboundProxy` + `isLocalhostUrl` + `installOutboundProxyWrapper`. Pure decision functions for the parser; loopback detector handles IPv6 bracket form. Wrapper is installed once at startup from `cli.ts` before `startProxy`.
- `src/cli.ts` — flag parsing (`--upstream-proxy=`, `--via=`, `DARIO_UPSTREAM_PROXY`), validation with fail-fast on bad scheme / SOCKS / unparseable URL, runtime-required Bun check, startup banner showing the masked URL.
- `src/doctor.ts` — `Outbound proxy` info row when `DARIO_UPSTREAM_PROXY` is set, displaying the URL with credentials masked.
- `test/outbound-proxy.mjs` (new) — 47 assertions covering empty/null inputs, http/https accepted, credential masking, SOCKS rejection (5 schemes × 3 assertions each), non-http schemes rejected, invalid URL rejected, IPv4/IPv6/`*.localhost` loopback detection, and edge cases (URL objects, Request-shaped objects, null/undefined, garbage). Total test footprint now 59 across 4 suites.
- `docs/vpn-routing.md` (new) — three-option layout: system VPN (Option A, zero config), per-process via `--upstream-proxy=` (Option B, this release), Tailscale exit nodes (Option C, zero dario config). Provider matrix for HTTP-proxy endpoints across Mullvad / AirVPN / ProtonVPN / privoxy / WARP / corporate / squid. Verification steps + what this does and does NOT do.
- `docs/commands.md` — flag row.

## [3.34.1] - 2026-05-01

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.123` → `2.1.126` for CC v2.1.126. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [3.34.0] - 2026-04-30

User-controlled system-prompt mode. Productizes the classifier-empirical finding from PR #171 / `scripts/test-system-prompt-mods.mjs`: Anthropic's billing classifier doesn't read the system prompt content, so users can strip CC's behavioral constraints (Tone-and-style, Text-output, scope/verbosity/comment bullets in Doing-tasks) and recover ~1.2–2.8× output capability on open-ended work — without losing subscription billing. Default `verbatim` preserves existing behavior so nothing regresses.

### Added — `--system-prompt=<verbatim|partial|aggressive|filepath>` flag

New `--system-prompt` flag (and `DARIO_SYSTEM_PROMPT` env mirror) controls the system prompt dario sends upstream on Claude-backend requests:

- **`verbatim`** *(default)* — CC's prompt unchanged, byte-for-byte. Existing setups don't regress.
- **`partial`** — strip purely behavioral constraints. Removes the entire `# Tone and style` and `# Text output` sections. Removes the scope-discipline / verbosity / commenting bullets in `# Doing tasks` ("Don't add features", "Default to writing no comments", "Don't explain WHAT the code does", etc.). Inserts a positive replacement instruction. Keeps every `IMPORTANT:` refusal reminder, every tool description, and `# Executing actions with care` intact. Recovers ~1.2–2.8× output capability on open-ended work in the empirical test.
- **`aggressive`** — partial + remove the prompt-level RLHF restatements (`IMPORTANT: Assist with authorized security testing…`, `IMPORTANT: You must NEVER generate or guess URLs…`) and the `# Executing actions with care` overcaution section. Adds <3% practical difference over partial in the empirical test because alignment is RLHF-trained, not prompt-trained — RLHF refusals on harmful content survive prompt removal. Provided for completeness and so the test matrix could distinguish "behavioral constraint" (real, in-prompt effect) from "alignment restatement" (decorative, behavior is in the weights).
- **`<file path>`** — replace `system[2].text` entirely with the contents of a file. CLI reads the file at startup; runtime path stays filesystem-pure. An empty file or unreadable path fails fast with a clear error rather than silently degrading to verbatim — same fail-loud philosophy as `--strict-tls` / `--strict-template`.

Surfaced in `dario doctor` as a `System-prompt mode` row that reports the active mode + char-count delta vs CC's default. Operators can confirm at a glance which mode is actually live without reading the proxy log.

Strip rules in `src/cc-template.ts:resolveSystemPrompt` are ported byte-for-byte from `scripts/test-constraint-removal.mjs:stripConstraints` — same regex list, same replacement text. The strip degrades gracefully on a future CC bump that renames section headers (regex non-match → input returned unchanged), and `test/system-prompt-modes.mjs` asserts the strip removed at least 500 chars to catch silent regression.

### What this is not

- **Not bypassing alignment.** RLHF refusal behavior is trained into the weights, not the prompt. The aggressive mode includes prompt-level RLHF restatement removal specifically to test that the prompt restatement is decorative — and the <3% empirical delta vs partial is the receipt. Operators running `--system-prompt=aggressive` against `claude-opus-4-7` on harmful prompts still get refusals.
- **Not detected as misuse.** 7/7 variants in `scripts/test-system-prompt-mods.mjs` routed to `five_hour` (subscription). System prompt content, length, and block count are not classifier inputs at the time of measurement. If Anthropic later starts fingerprinting this slot, the rate-limit-classifier headers will surface the change and the docs will be updated.
- **Not specific to dario.** Any client building its own request body could already do this. Dario makes it a one-flag operation that preserves the rest of the CC wire-shape axes (header order, body field order, billing tag, beta flags) so the rest of the subscription routing path keeps working.

Documentation: [`docs/system-prompt.md`](docs/system-prompt.md) for the user-facing how-to; [`docs/research/system-prompt.md`](docs/research/system-prompt.md) for the empirical methodology and result tables.

### Tests

`test/system-prompt-modes.mjs` — 24 assertions, pure decision-function tests against the real CC system prompt. Covers verbatim default (3 cases including `undefined`/`''`/`'verbatim'`), partial mode (10 cases — section removal + IMPORTANT-line preservation + positive-replacement-insertion + at-least-500-char-removed regression catch), aggressive mode (6 cases — additional RLHF-restatement + Executing-actions removal), custom literal text (4 cases including 50k-char input + edge cases), and the load-bearing invariant that `partial → aggressive` delta < `verbatim → partial` drop. No upstream calls.

## [3.33.0] - 2026-04-30

One new feature (`hands` client detection, which unblocks hands SDK mode → dario for OAuth subscription billing), three release-machinery fixes (auto-release silently bypassed since v3.31.11, plus a latent bug in the first attempt at the fix, plus a credential-resolution regression that was breaking `dario proxy` startup against fresh CC creds), and a set of maintainer diagnostic scripts that came out of the same-day classifier research written up in [system-prompt-classifier-study.md](docs/research/system-prompt-classifier-study.md).

PRs in this release: #170 (auto-release scheduled fallback), #171 (maintainer diagnostics), #173 (idempotency gate fix), #174 (hands identity detection), #175 (credential freshness fallthrough).

### Added — `hands` identity detection (auto preserve-tools)

New entry in `detectTextToolClient`: `/\bYou are a computer control agent\b/` → `'hands'`. Matches both of [hands](https://github.com/askalf/hands)'s system prompt variants — CLI mode (`"You are a computer control agent with FULL access to this <os> machine ..."`) and SDK mode (`"You are a computer control agent on <os> ..."`).

Why identity match is the right routing: hands SDK mode sends Anthropic's beta computer-use tools — `computer` (`type: 'computer_20251124'`), `bash` (`type: 'bash_20250124'`), `str_replace_based_edit_tool` (`type: 'text_editor_20250728'`). Tool *name* `bash` overlaps with `TOOL_MAP` and would normally route to CC's `Bash` schema, but the wire shape is Anthropic's beta tool with no `description` field and no `command`/`cmd` rename — default round-robin would corrupt the calls. The other two tools aren't in `TOOL_MAP` at all and would round-robin onto CC's first-available slots and lose their semantics. 67% unmapped is below `detectNonCCByTools`'s 80% threshold so structural fallback won't catch hands either; identity match → auto preserve-tools is the only correct path. Same shape as the existing `arnie` entry from v3.30.

End-to-end use case unblocked: hands SDK mode + `ANTHROPIC_BASE_URL=http://localhost:3456` now routes through dario for OAuth subscription billing instead of paying per-token via API key. dario detects hands' identity, preserves the beta tool array, OAuth-swaps the auth, forwards to api.anthropic.com. Live-verified end-to-end across all four hands tool surfaces (computer / bash / text_editor / read_page) with full multi-turn agent loops; all routed `five_hour`. See dario PR #174 + hands [#29](https://github.com/askalf/hands/pull/29) for the verification trace.

### Fixed — `loadCredentials` picks freshest source, doesn't shadow CC fallback with stale dario file

`dario proxy` was failing with `"Not authenticated. Run dario login first."` even when CC was authenticated and OAuth worked end-to-end — once any prior `dario login` had created `~/.dario/credentials.json` and that file subsequently went stale (refresh_token invalidated by Anthropic over weeks of disuse).

Root cause: `loadCredentials` returned the **first source with the right shape** (both `accessToken` + `refreshToken` keys present) regardless of expiry. Stale dario file → first match → returned. The CC fallback at `~/.claude/.credentials.json` was reachable but never reached.

Fix: read every available source (dario file, CC file, OS keychain) and pick the freshest by `expiresAt`. Stable on ties — dario file remains the preferred source on equal expiresAt. Refactor: `pickFreshestCredentials` extracted as exported helper for direct test coverage. New test file `test/credential-freshness.mjs` with 10 assertions across empty / single / multi-source / tie-breaking / malformed-expiresAt cases.

### Fixed — auto-release workflow (twice)

The `Auto release on version bump` workflow was silently bypassed for **every bot-auto-merged PR from v3.31.11 through v3.32.2**. v3.32.1 and v3.32.2 both required manual `gh release create` because the maintainer noticed the missing publish.

Fix iteration 1 (#170): added `schedule: '15 * * * *'` and `workflow_dispatch` triggers alongside the existing `pull_request: closed` path. Schedule events are system-initiated and not subject to GitHub's GITHUB_TOKEN loop-protection, so they catch bot-merged version bumps within an hour. Refactored the gate to be idempotent across over-fires (`tag-exists` → `proceed=false` instead of `exit 1`), added a `Resolve merged PR context` step that derives PR number / head_ref from the master HEAD commit's `(#N)` suffix when no `pull_request` payload is available.

Fix iteration 2 (#173): the gate from iteration 1 used `git rev-parse "$TAG"` against the local checkout. The job uses `actions/checkout@... fetch-depth: 2` for the HEAD^1 version-diff fast-exit; `fetch-depth: 2` does NOT fetch tags, so the local tag-exists check returned false for an existing remote tag. Gate set `proceed=true`, workflow tried to cut a duplicate release, exited 1. Two scheduled runs (17:47Z, 19:52Z on 2026-04-29) failed before being noticed. Switched the gate to `gh release view "$TAG"` — hits the GitHub API directly, decoupled from local fetch state. Verified via `workflow_dispatch` immediately after merge.

End-to-end verification of the bot-auto-merge → schedule-trigger → release path is pending the next CC patch cycle. Steady state from this point: hourly cron tick is a clean no-op exit when no version bump is pending.

### Added — maintainer diagnostics: `scripts/capture-full-body.mjs`, `scripts/test-system-prompt-mods.mjs`, `scripts/test-constraint-removal.mjs` (#171)

Three paired diagnostic scripts under `scripts/` that don't ship with the package and aren't invoked from CI. Used during the classifier research written up in [system-prompt-classifier-study.md](docs/research/system-prompt-classifier-study.md):

- **`capture-full-body.mjs`** — captures the literal **values** CC wires on `/v1/messages` (effort, max_tokens, thinking config, model, etc.) — fields the existing `capture-and-bake.mjs` strips during `scrubTemplate`. Verifies CC's actual wire values against Anthropic's stated defaults in ~10s.
- **`test-system-prompt-mods.mjs`**: A/B billing-classifier probe against system prompt mutations. 7-variant ladder showed all variants (including replacing CC's 27k-char system prompt with a 321-char custom one and adding a 4th block) route to `five_hour`. **System prompt content, length, and block count are not classifier inputs**.
- **`test-constraint-removal.mjs`** — A/B model behavior delta when CC's behavioral constraints are stripped. Confirmed removing prompt-level alignment reminders contributes <3% over partial strip (RLHF is doing the alignment work, not the prompt).

Each script reads OAuth directly from `~/.claude/.credentials.json`, robust against stale `~/.dario/` state. Each `test-*` invocation dispatches real upstream requests (7 / 9 respectively) on the maintainer's Max plan; cost is negligible but worth knowing before running. [system-prompt-classifier-study.md](docs/research/system-prompt-classifier-study.md) is the public writeup.

## [3.32.2] - 2026-04-29

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.122` → `2.1.123` for CC v2.1.123. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [3.32.1] - 2026-04-28

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.121` → `2.1.122` for CC v2.1.122. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).
## [3.32.0] - 2026-04-28

Backlog clear-out — five new operator-facing features (one per merged PR) plus a test-suite cleanup. Net: dario gets a structural fallback that catches in-house non-CC clients without per-client maintenance, an append-only request log for backgrounded proxies, four `dario doctor` improvements, an operator-pinned beta allow-list, a user-facing `dario usage` summary, and an experimental `--merge-tools` mode. Wire shape unchanged on the default path; every new behavior is opt-in via flag, env var, or detector heuristic. Test suite goes from 54/56 to 56/56 — both long-running failures fixed alongside the feature work.

PRs in this release: #158 (auto-detect + `--log-file`), #159 (doctor improvements), #160 (`--passthrough-betas`), #161 (`dario usage`), #162 (`--merge-tools`), #163 (test-suite cleanup).

### Added — `--merge-tools` (EXPERIMENTAL) — append client tools after CC's canonical set

Third tool-routing mode, sitting alongside `--preserve-tools` (forward client tools verbatim) and `--hybrid-tools` (remap to CC + inject request-context). Merge mode sends CC's canonical tool array first, then appends the client's custom tools deduped by name (case-insensitive). The model sees the union and may call either side; tool calls flow back unchanged because no reverse-mapping runs in this branch.

Why merge mode exists: today, a client routing custom tools through dario must choose between subscription routing (default mode, but custom tools get round-robin'd onto CC fallback slots and silently corrupt their schemas) and tool fidelity (`--preserve-tools`, but loses CC's wire-shape `tools[]` axis and may flip Anthropic's billing classifier to extra-usage). Merge mode is the conservative attempt at both: keep CC's `tools[]` array intact as a prefix so the fingerprint axis stays close to canonical, append the operator's custom tools as a suffix. Whether the suffix is enough divergence to trigger a billing flip is *unknown* — Anthropic's classifier is closed-source. Marked EXPERIMENTAL because validation is operator-side: start the proxy with `--merge-tools --verbose`, send 1-2 requests, watch the `[dario] #N billing: <bucket>` line. If `bucket=subscription` (or `subscription_fallback`), merge is safe on this account/tier; if it flips to `extra_usage` or `api`, fall back to a different mode.

Other points worth flagging:

- **Mutually exclusive** with `--preserve-tools` and `--hybrid-tools`. Both dario CLI and `startProxy` enforce the mutex; defensive `buildCCRequest` degrades to preserve mode if all three flags somehow reach it (regression guard, not user contract).
- **Dedupe** is name-based, case-insensitive. A client tool named `Bash` collides with CC's `Bash` and is dropped from the appended tail; CC's `Bash` is what the model sees. This is intentional — the client's `Bash` schema may not match CC's, and silently double-occupying the slot would confuse the model and break the wire shape.
- **Auto-detect respects merge.** Even when the system prompt would normally trigger auto-preserve (Cline / Kilo / arnie / etc.), explicit `--merge-tools` outranks the heuristic — operator opt-in wins. `detectedClient` still surfaces in the request log so the operator can see what was detected even though the routing was overridden.
- **Empty client tools** + merge: dario still emits CC's canonical tool array. Operator chose merge because the wire shape matters; a zero-tools request is itself a divergence from CC's wire footprint.

CLI flags: `--merge-tools` (alias: `--append-tools`). Help text + README entry call out the experimental status. Test: `test/client-detection.mjs` section 12 covers the union, the dedupe, the mutex (preserve wins as a safety degrade), the auto-detect override, and the empty-client-tools case.

### Added — `dario usage` CLI + MCP `usage` tool

User-facing burn-rate summary of the running proxy's traffic. Hits `/analytics` on the local proxy, prints a focused human-readable digest: requests in the last 60 minutes, input/output token totals, average latency, error rate, subscription % vs. extra-usage, estimated would-be API cost, plus a per-account breakdown when pool mode is active. Closes the gap between `/health` (auth/expiry only), `/analytics` (raw JSON, pool-mode only) and `dario doctor --usage` (one-off rate-limit probe to Anthropic, costs a subscription request).

The CLI:

- `dario usage` — human-readable digest. Defaults to port 3456; override with `--port=N` or `DARIO_USAGE_PORT`.
- `dario usage --json` — raw `/analytics` payload for status bars / CI dashboards / scripting.
- When the proxy isn't reachable, the CLI prints a hint pointing at `dario doctor --usage` (different purpose — Anthropic-side rate-limit snapshot — but the closest substitute when there's no live traffic to summarize).
- In single-account mode, prints the existing `/analytics` "pool-mode only" note plus the same `dario doctor --usage` pointer rather than failing.

The MCP tool (`usage` in `dario mcp`) returns the same digest as text content. New `UsageSummary` shape exported from `src/mcp/tools.ts` keeps the tool surface decoupled from internal `Analytics` record fields. Port resolution: `DARIO_USAGE_PORT` → `DARIO_PORT` → 3456.

Test: `test/mcp-tools.mjs` registry-shape check expanded from 6 to 7 tools; new sections cover unreachable-proxy (isError + actionable hint), single-account mode (pool-only note + substitute pointer), pool mode with traffic (full digest + per-account block), pool mode with zero traffic (header only, no token totals).

### Added — `--passthrough-betas` / `DARIO_PASSTHROUGH_BETAS` (operator-pinned beta allow-list)

Lets the operator declare beta flags that are ALWAYS forwarded upstream regardless of CC's captured set or the client's anthropic-beta header. Bypasses `filterBillableBetas` (the safety filter that strips `extended-cache-ttl-*` from client-provided headers, since those require Extra Usage); the operator pin is "I know what I'm doing on this account" — a billable flag pin succeeds when the account has Extra Usage enabled and 400's otherwise, in which case the per-account rejection cache (dario#42) drops it on the retry rather than re-sending forever.

Why this matters: today, beta flags only land upstream if (a) they're in the live-captured CC template, or (b) the client puts them in `anthropic-beta` and they survive the billable filter. Three scenarios that miss:

1. A new beta Anthropic enabled for your account but not for CC's wire shape (e.g. `prompt-caching-2024-07-31` extensions, account-tier-gated betas).
2. A beta the client doesn't know to ask for but the operator wants on every request.
3. A beta that shows up in CC's later wire shape but dario hasn't re-baked the bundled template yet.

`--passthrough-betas=name1,name2` and `DARIO_PASSTHROUGH_BETAS=name1,name2` both accept comma-separated lists. The CLI flag wins over the env var. Empty flag value (`--passthrough-betas=`) clears the env-default — the documented "I want NO pinned betas" override. Pinned flags are surfaced at proxy startup so operators can see exactly what's pinned-on without re-reading their config.

Test: `test/passthrough-betas.mjs` covers the parser (env, flag, override semantics, dedupe, whitespace) and replays the proxy's beta-build sequence to lock in: pinned beta bypasses billable filter, pinned beta is dropped when in the rejected-cache, pin already in base doesn't duplicate.

### Added — doctor improvements: per-request overhead, pool-rotation visibility, tool-substitution warn, `--bun-bootstrap`

Four observability additions concentrated around `dario doctor` and the proxy's request log lines. None of them change wire shape; they all make existing behavior visible to the operator.

1. **Per-request overhead row in `dario doctor`.** Reports the system-prompt char count, tool count, and tool-defs JSON-serialized size — the three things that get injected into every non-passthrough request and dominate the input-token cost on small turns. No token estimate (the prose vs. tool-schema-JSON tokenizer ratio varies enough that any single divisor is misleading); the message points at `cache_creation_input_tokens` on the first response and `dario doctor --usage` for the exact figure. Sets expectations for non-CC users surprised by the first-request charge.

2. **Pool-rotation visibility in `dario doctor`.** When 2+ accounts are loaded, a new `Pool routing` row reports the next account `pool.select()` would pick (max-headroom policy, family-agnostic) and the healthy/total count. Previously the operator had to GET `/accounts` to see who's next. Bypassed when only one account is loaded since "rotation" doesn't apply.

3. **Tool-substitution warn line in proxy logs.** When a non-CC client routes tools that don't exist in `TOOL_MAP` and neither auto-detect nor an explicit flag flipped to preserve-tools, the unmapped tools get distributed onto CC fallback slots — schema-compatible cases are fine but invisible to operators who didn't expect it. New per-`(client family, mapping mode)` once-only line: `[dario] tool substitution: N/M client tools not in TOOL_MAP — remapped onto CC fallback slots (sample, +K more). Pass --preserve-tools to forward your schemas verbatim instead.`. De-dupe key matches the auto-detect line so mixed-traffic proxies don't spam.

4. **`dario doctor --bun-bootstrap` — one-shot Bun installer.** Closes the gap between the existing Node-only TLS fingerprint warn and "Bun on PATH" without making the user copy-paste a curl-to-shell line. Skips when Bun is already installed; on a fresh host runs the platform-correct upstream installer (`curl -fsSL https://bun.sh/install | bash` on Unix; `powershell -c "irm https://bun.sh/install.ps1 | iex"` on Windows). Pure delegation to bun.sh — dario does not vendor or pin a Bun version.

Tests: `test/runtime-fingerprint.mjs` gains a `bunBootstrap` runner-string check (does not actually invoke the installer; clears PATH to force a fail-fast and asserts the platform-correct upstream URL is what the function would run).

### Added — `arnie` identity detection + structural non-CC fallback (auto preserve-tools)

Two new entries in the auto-preserve-tools detector that runs ahead of every request body build:

1. **`detectTextToolClient` — arnie identity match.** `arnie` (askalf) is a portable IT-troubleshooting CLI built on the Anthropic SDK; its system prompt opens with `You are Arnie, a portable IT tech troubleshooting assistant ...`. arnie's tool *names* (`shell`, `read_file`, `grep`, ...) overlap with `TOOL_MAP` so the structural fallback below won't catch it, but the *schemas* diverge from CC's (arnie's `shell` takes `{cmd, timeout_s, working_directory}`; CC's `Bash` takes `{command, description}`). Default round-robin remap silently corrupts those calls — the model upstream is told its tool is `Bash`, returns a `Bash`-shaped argument object, and arnie can't bind it back to its own schema. Identity match → auto preserve-tools is the only correct routing.

2. **`detectNonCCByTools` — structural fallback for unknown clients.** New helper, called only when `detectTextToolClient` returns null. When the operator hands us 3+ tools and ≥80% of them don't appear in `TOOL_MAP`, that's a custom client whose tool surface has effectively no overlap with CC's, and default-mode round-robin onto CC fallback slots will silently corrupt the calls. Returns `'unknown-non-cc'` for that case so `buildCCRequest` flips to preserve-tools. Threshold reasoning:
    - `len < 3`: too few tools to be confident; let the existing detector decide. Single-purpose bridges and partial loads land here.
    - 80%: leaves room for a non-CC client that legitimately reuses 1–2 of `TOOL_MAP`'s `bash`/`grep`/`read` aliases. 100% would miss those; 50% would catch Cline forks that use 4 mapped + 4 custom (and Cline already has its own identity / protocol-signature path).

  Unlike the identity-string detector, this catches future clients we haven't added an explicit pattern for (in-house agents, OpenClaw derivatives, etc.) without needing per-client maintenance.

`--noAutoDetect` disables both paths so the operator's choice always wins. `--hybrid-tools` outranks auto-preserve as before — detector still reports the family for logging, but outbound tools get the CC remap so the hybrid reverse-path works.

Test coverage: `test/client-detection.mjs` sections 10–11 — six unmapped → `unknown-non-cc`, 1-mapped+2-unmapped → null (below threshold), all-mapped (Cline-style) → null, identity match wins over structural for arnie's realistic (mostly-mapped) surface, `noAutoDetect` blocks both paths.

### Added — `--log-file=PATH` for backgrounded proxy observability

Append-only structured request log. One JSON-ND record per completed request, written to the path passed via `--log-file=<path>` or `DARIO_LOG_FILE`. Off by default. Solves a gap for backgrounded proxies where stdout is unobserved — `--verbose` only helps when you can watch the foreground.

Field set kept narrow to stay grep-friendly and avoid leaking content. Fields: `ts`, `req`, `method`, `path`, `model`, `status`, `latency_ms`, `in_tokens`, `out_tokens`, `cache_read`, `cache_create`, `claim`, `bucket`, `account`, `client` (detected family), `preserve_tools` (effective, after auto-detect), `stream`, plus `reject` / `error` on rejection / failure. No request bodies, no tool args, no headers — those still go through `--verbose-bodies` / `DARIO_LOG_BODIES` (its own opt-in, foreground-only).

Defense in depth: every line passes through `redactSecrets` (the same scrub `sanitizeError` and the OAuth-error path use). Write errors are swallowed inside `writeLogLine` so a log mishap can't break the request path. The stream is opened append-only, so multiple proxy restarts share a rolling history. Closes on SIGINT/SIGTERM.

Hooked at five lifecycle points: auth reject (401), queue full (429), queue timeout (504), success completion (streaming + buffered), and the failure catch (client-closed, upstream timeout, proxy error). Test: `test/proxy-log-file.mjs`.

## [3.31.21] - 2026-04-28

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.120` → `2.1.121` for CC v2.1.121. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the bundled template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally, amend this PR).

## [3.31.20] - 2026-04-26

Three landed PRs since v3.31.19, two of which (the template re-bake and the spam-watch workflow) carry user-visible changes — bundling as a patch release. The stealth #4 fix is a test-only change but rides along since it's already on master.

- **#148** — bundled template re-captured against CC v2.1.120; `SUPPORTED_CC_RANGE.maxTested` 2.1.119 → 2.1.120. Pre-emptive: 2.1.120 is published to npm but not yet `@latest`-tagged. Anthropic tightened the `Agent` tool description in 2.1.120 (Explore now explicitly *not* for code review / cross-file consistency / open-ended analysis); shipping the new template ahead of the @latest promotion keeps users on the bundled fallback from drifting.
- **#147** — stealth test #4 effort ratio softened to a diagnostic-only print. The hard `1.3x` assertion false-failed on every default-config install (proxy clamps `output_config.effort` to 'high' in default `--effort=high` mode, so both client values become identical upstream — the ratio is just stochastic noise). Plumbing already verified at the unit level by `test/effort-flag.mjs`.
- **#146** — `.github/workflows/spam-watch.yml` auto-flags drive-by spam issues / PRs from external accounts on open. Five-signal scoring with threshold 2; members / collaborators / contributors short-circuit before scoring; flagged items get the `spam` label, an appeal comment, and a close (no auto-lock — keeps the appeal pathway open for false positives).

### Changed — bundled template re-captured against CC v2.1.120; SUPPORTED_CC_RANGE.maxTested 2.1.119 → 2.1.120

Pre-emptive bake against the next CC version. CC v2.1.120 has been published to npm (visible in the `versions[]` list) but is **not** tagged `latest` / `stable` / `next` — Anthropic is staging the rollout. The drift watcher tracks `@latest` and is correctly clean against 2.1.119. This re-bake gets the bundled fallback ahead of the eventual `@latest` promotion so users who upgrade past 2.1.119 don't sit on a stale template through the watcher's hourly window.

**Captured with `node scripts/capture-and-bake.mjs`:**

- `_version`: 2.1.119 → 2.1.120
- `_captured`: 2026-04-26T12:59:53Z
- Tool count unchanged (27 after MCP scrub from 33). Anthropic didn't add or remove tools in 2.1.120.
- System-prompt size 12479 → 13382 chars (+903) — most of the delta is a tightened `Agent` tool description: the `Explore` sub-agent description in 2.1.120 explicitly calls out "do NOT use it for code review, design-doc auditing, cross-file consistency checks, or open-ended analysis — it reads excerpts rather than whole files and will miss content past its read window." Anthropic's signal: stop using Explore for things it isn't.
- `user-agent` header: `claude-cli/2.1.119` → `claude-cli/2.1.120`.
- Scrub audit clean: no host paths / cwd / email leaked into the baked template (verified post-capture: `home: clean / cwd: clean / email: clean`).

`SUPPORTED_CC_RANGE.maxTested` bumped 2.1.119 → 2.1.120 in `src/live-fingerprint.ts` so the doctor's "untested-above" warn line drops for users on 2.1.120. No wire-shape regressions in the diff (tool definitions, body-field-order, anthropic-beta string all stable).

### Fixed — stealth test #4 false-fails on default-config installs (dario#87 follow-up)

`test/stealth-test.mjs`'s "Effort medium vs high" test asserted a hard `high.output_tokens / medium.output_tokens > 1.3x` ratio against a single complex-prompt sample. The assertion only makes sense when dario is started with `--effort=client` — in the default `--effort=high` mode (per dario#87) both client requests are rewritten to `effort: 'high'` before they leave dario, so the ratio is just stochastic variance between two identical-effort runs and the test false-fails on every vanilla install. Caught during a full e2e sweep against master.

Effort-flag plumbing is already verified at the unit level by `test/effort-flag.mjs` (resolveEffort + buildCCRequest integration, all five valid values, client-passthrough, haiku carve-out, runs as part of `npm test`). What remained in stealth #4 was a live diagnostic — "given whatever proxy mode is running, how does the model respond to medium vs high?" — useful to eyeball when tuning effort behavior, not useful as a regression gate against stochastic single-sample model output.

Replaced the hard assertion with a diagnostic-only block that prints the same comparison numbers (medium/high output tokens, thinking chars, ratio) but never fails the suite. The diagnostic doesn't pretend to interpret the ratio — the test can't observe the proxy's effort mode from black-box probing, so we just remind the reader that the ratio is meaningful only when dario is run with `--effort=client`. Test count drops from 11 to 10 in the stealth suite; nothing else changed.

### CI — spam-watch auto-flags drive-by spam issues / PRs

New `.github/workflows/spam-watch.yml`. Triggers on `issues.opened/reopened` and `pull_request_target.opened/reopened` — the `_target` variant gives fork PRs a write-capable token; safe here because we never check out PR code, only read the event payload + call the REST API.

Members / collaborators / contributors short-circuit before any scoring (`author_association` exempt list). External accounts go through five signals: spam phrases (multi-word only — single tokens false-positive too often), suspicious link domains (`t.me`, `discord.gg`, `bit.ly`, …), emoji-heavy titles (< 20% alphabetic content), high spam-phrase density (3+), and empty body paired with another signal. Default threshold is 2 — a single hit is not enough, since each rule on its own has plausible legit overlap (a real issue can mention "airdrop" if the project is in that space).

When flagged: adds `spam` label, posts an appeal comment linking back to the workflow run, then closes (issues with reason `not planned`, PRs via `gh pr close`). Does **not** auto-lock — locking removes a real person's appeal pathway in a false positive. The `spam` label gives maintainers a clean audit lane to manually lock genuine ones if drive-by follow-up comments accumulate.

`workflow_dispatch` with a target number is a dry-run path for tuning rules against past items without waiting for organic spam. Same gh-CLI + inline-node shape as `cc-drift-watch.yml` — no new third-party actions to SHA-pin or dependabot-track. Threshold and rule list live at the top of the inline scorer so adjustments are a small PR, not a rewrite.

## [3.31.19] - 2026-04-25

### Fixed — silent CLI on every npm-global install (dario#143)

**Critical regression introduced in v3.31.15.** Affects every user who installed dario globally via `npm install -g`. Symptom: every command (`dario doctor`, `dario proxy`, `dario --version`, all of them) prints **nothing** and exits 0. Reported by [@tetsuco in dario#143](https://github.com/askalf/dario/issues/143).

**Root cause.** v3.31.15 (#137) added a main-entry guard so that test files importing `parsePositiveIntEnv` from `cli.js` wouldn't accidentally start the proxy:

```ts
// Pre-fix — silently broken on npm-global installs
const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
```

That works when you invoke `node dist/cli.js` directly, but `npm install -g @askalf/dario` creates a bin shim at `/usr/local/bin/dario` (or `~/.local/bin/dario`, or homebrew's `/opt/homebrew/bin/dario`) that's a **symlink** to `dist/cli.js`. When the user runs `dario`, Node receives:

- `process.argv[1]` = `/usr/local/bin/dario` (the symlink path)
- `import.meta.url` = `file:///usr/local/lib/node_modules/@askalf/dario/dist/cli.js` (Node already resolved the symlink before evaluating the module)

The strings didn't match → `isDirectEntry` returned false → the entire CLI body (Bun auto-relaunch + handler dispatch) got gated out → silent exit.

The bug hid in the 4 releases between v3.31.15 and v3.31.18 because every test path runs `node test/*.mjs` directly, never through the bin shim, and dev runs of `node dist/cli.js doctor` skip the shim too. Local CI never installed the package globally.

**Fix.** When the strict path compare fails, also resolve `argv[1]` through `realpathSync` and compare again. The symlink canonicalizes to the same on-disk path that `import.meta.url` already represents.

```ts
export function isMainEntry(argv1, moduleHref, realpath = realpathSync) {
  if (typeof argv1 !== 'string' || argv1.length === 0) return false;
  if (moduleHref === pathToFileURL(argv1).href) return true;
  try { return moduleHref === pathToFileURL(realpath(argv1)).href; }
  catch { return false; }
}
```

Direct invocation matches via the first leg (no behavioral change). Symlinked global-install invocation matches via the second leg. Test-file imports of named exports still match neither leg, preserving the original guard purpose from #137.

`isMainEntry` is now exported from `cli.js` as a pure helper so the contract is testable without a real symlink fixture.

### Tests

11 new assertions in `test/main-entry-guard.mjs`:

- Direct invocation (no symlink) → true
- Symlink invocation across three install layouts (`/usr/local/bin`, homebrew `/opt/homebrew/bin`, Linux `~/.local/bin`) → true
- Library import (unrelated argv[1]) → false in three shapes (test runner, node binary, different bin shim)
- Edge cases: undefined / null / empty argv[1] → false
- `realpath` throws (ENOENT, etc.) → caught, returns false (must not crash the CLI on broken installs)

54 total (up from 53). Full suite green.

### Apology

This shipped because every layer of validation we have runs against `node dist/cli.js`, never against the installed bin shim. PR #137 added the guard with thorough unit tests; PRs #138–#142 layered features on top; v3.31.18 went out the door yesterday with `npm publish --provenance` perfectly intact, every test green, and a completely-broken end-user CLI. The post-merge "manual smoke test against the installed binary" step we always skipped because it was inconvenient is what would have caught it. Adding it to the release checklist.

Sorry for the breakage on what was supposed to be a feature release. Anyone on v3.31.15 through v3.31.18 should `npm install -g @askalf/dario@latest` once this is published.

## [3.31.18] - 2026-04-25

### Added — `dario doctor --usage` surfaces per-model rate-limit buckets

Follow-up to v3.31.17's per-model parser: `dario doctor` can now display the same "All models / Sonnet only / Opus only" split the user dashboard shows on the claude.ai usage page. Opt-in via `--usage`; costs ~3 `max_tokens=1` subscription requests per run (negligible 5h/7d burn).

Smart routing — the probe auto-detects whether a `dario proxy` is reachable on `DARIO_TEST_URL` (default `http://127.0.0.1:3456`) via a 800ms health check:

- **Proxy reachable** → probes route through it. The CC-template injection happens on the outbound path, so Sonnet/Opus requests are accepted on subscription and return their per-model bucket headers (`7d_sonnet-utilization`, eventually `7d_opus`/`7d_haiku`). All three families probed in parallel; per-model rows merged from whichever probe emitted which bucket.
- **Proxy not running** → probes go direct to `api.anthropic.com`. Raw non-CC-shaped Sonnet/Opus requests are rejected on subscription (429 with no rate-limit headers — subscription path requires the full CC wire shape), so only Haiku answers. Doctor still surfaces unified 5h/7d in that case, plus an info row: *"dario proxy not running — per-model buckets visible only when probing through a running proxy."*

Divergence marker: when a per-model bucket differs from unified 7d by more than 5pp, the row shows `Δ vs 7d(all): +X.Xpp` so a "Sonnet-only line is ahead of All models" situation is immediately visible.

Example output (against a live subscription, with the proxy running):

```
[ OK ]  Usage 5h (all)          33.0% used  •  status=allowed  •  claim=five_hour (subscription)
[ OK ]  Usage 7d (all)          17.0% used
[ OK ]  Usage 7d (sonnet only)  0.0% used  •  Δ vs 7d(all): -17.0pp
```

Any bucket at ≥90% utilization flips the row to `[WARN]`, propagating to doctor's exit code.

### Investigation — Sonnet 4.6 reports 2× the `output_tokens` of Opus for the same prompt (not a bug)

The stress-run that surfaced #141 also flagged an apparent discrepancy: with `max_tokens=8` and a trivial `"OK?"` prompt, Sonnet 4.6's `usage.output_tokens` was 295 median while Opus 4.7's was 139. Investigation traced two compounding factors:

1. **`src/cc-template.ts:1131-1132`** injects `thinking: { type: 'adaptive' }` for every non-Haiku model. Opus and Sonnet both get adaptive thinking enabled by default; Haiku does not.
2. **`resolveMaxTokens` pins outbound `max_tokens` to `DEFAULT_MAX_TOKENS=32000`** when the client's value isn't explicitly passed through (`--max-tokens=client` opts in). The probe sent `max_tokens=8` client-side but dario rewrote to 32000 outbound, giving the adaptive thinking budget room.

Result: Sonnet spent ~287 thinking tokens before emitting ~8 visible tokens = 295 total `output_tokens`. Opus 4.7 spent ~131. **Pure model behavior** — Sonnet thinks more on simple prompts than Opus 4.7 does — not a dario analytics issue. `Analytics.parseUsage` already tracks `thinkingTokens` separately (derived from `content[].thinking` text length) so per-model displays can show the visible-vs-thinking split explicitly.

Users who want `max_tokens` honored verbatim (and therefore thinking constrained within it): pass `--max-tokens=client` to `dario proxy`. The DEFAULT_MAX_TOKENS pin is intentional — matches CC's wire value and keeps subscription billing on the happy path; raising or lowering it per-user via the flag is documented.

## [3.31.17] - 2026-04-25

### Fixed — pool routing now considers Anthropic's per-model weekly buckets

Anthropic started carving the Max plan's weekly window into per-model sub-buckets sometime around 2026-04-25. Currently observed:

- The unified `7d` bucket still exists (the "All models" line on the user dashboard)
- A **new dedicated `7d_sonnet` bucket** ships on Sonnet responses only — corresponds to the "Sonnet only" usage line on the dashboard, currently independent from `7d`
- Opus 4.6 / Opus 4.7 / Haiku 4.5 do not yet have dedicated headers; they're still entirely on the unified buckets

This was found by stress-probing Opus 4.7 + Sonnet 4.6 against dario in production (see [v0 stress run findings — Opus 4.7 currently 1.85× faster than Sonnet 4.6 through dario](https://github.com/askalf/dario/discussions)). The new bucket is on the wire with no documentation that I can find.

**Routing impact before this fix:** dario's `select()` and `selectExcluding()` computed headroom as `1 - max(util5h, util7d)` and ignored the per-model bucket entirely. Once Anthropic starts enforcing the Sonnet bucket, the pool would have happily routed Sonnet requests to an account at 95% on its `7d_sonnet` window because that account looked great on the unified `7d` bucket. Account would 429, dario would failover, but the picker would have made the same wrong call again until enough accounts got rejected.

**Now:**

- `parseRateLimits` scans the full header set with the regex `^anthropic-ratelimit-unified-7d_([a-z0-9-]+)-utilization$`, capturing every per-model bucket Anthropic emits — `_sonnet` today, `_opus` / `_haiku` if/when they ship, no allowlist gate. Lowercase-normalized keys.
- New `RateLimitSnapshot.perModel7d: Record<string, number>` field stores the captured buckets per account; `EMPTY_SNAPSHOT` initialized with `{}`.
- New `computeHeadroom(snapshot, family?)` helper folds the per-model bucket into the headroom max when a request's family matches a captured key. Falls back to unified-only headroom when family is null or no matching bucket exists. Replaces ~6 inline `1 - Math.max(util5h, util7d)` sites across `pool.ts`.
- New `modelFamily(modelId)` helper extracts `opus` / `sonnet` / `haiku` from request model ids — handles `claude-opus-4-7`, `opus`, legacy `claude-3-7-sonnet-…`, lowercase / uppercase, alias / full-id forms.
- `select()`, `selectSticky()`, `selectExcluding()` now take an optional `family` parameter. `proxy.ts` threads the request's family through at all four call sites (`selectSticky` for the sticky pick, both `selectExcluding` sites for 429 failover). The initial `pool.select()` at request-receive time stays family-less because the body hasn't been parsed yet — same behavior as before this PR for that pre-parse pick.
- New first-sight detector in `proxy.ts`: when verbose mode encounters a per-model bucket family it hasn't seen this run, log `[dario] new per-model rate-limit bucket observed: 7d_<family>`. Catches future Anthropic rollouts the day they ship instead of the day they start failing routing.

26 new assertions in `test/per-model-buckets.mjs` covering: parser captures `_sonnet` (live header today), parser captures hypothetical `_opus`/`_haiku` (forward-compat), case-insensitive family normalization, headroom unified-only fallback when family not supplied, headroom folds in per-model bucket when family matches, headroom unified-only when family present but no matching bucket, `select(family)` flips routing when one account is sonnet-saturated, `select(family)` partial-signal correctness when only one account has per-model data, `modelFamily` extraction across alias / full-id / legacy / case / non-Claude forms.

Forward-compat by design: if Anthropic ships `7d_opus` next week, dario's parser captures it, the routing decision uses it for Opus requests, and verbose-mode users get a heads-up log on first observation. No code change needed when a new bucket appears.

`test/infra-probe.mjs` (the one-off investigation script that found this) is excluded from the default `npm test` run via the same `EXCLUDED` set as `e2e` / `stress` / `compat`. Kept in the tree as a diagnostic artifact for future Anthropic-changed-something investigations.

53 tests total (up from 50 + 2 from #139).

## [3.31.16] - 2026-04-24

### Security — defense-in-depth hardening pass (no known active exploit)

A self-audit found two patterns worth tightening even though neither is reachable in the documented threat model (local user trusted, Anthropic mostly trusted, concern is malicious websites + supply-chain). Both fixes are byte-equivalent for legitimate inputs; the change is rejecting the unsafe inputs they should never have been able to reach in the first place.

**1. Browser open path no longer goes through the shell.**

`src/oauth.ts` and `src/accounts.ts` previously used `child_process.exec` with template-string interpolation to dispatch a URL to the OS's URL handler:

```ts
exec(`start "" "${authUrl}"`, () => {});       // win32
exec(`open "${authUrl}"`, () => {});           // darwin
exec(`xdg-open "${authUrl}"`, () => {});       // linux
```

If a `DARIO_OAUTH_AUTHORIZE_URL` override or a future code path ever surfaced a URL containing `&`, `|`, `^`, `$()`, backtick, or other shell metacharacters, those would have executed under the user's shell. Replaced with a new `src/open-browser.ts` helper that:

- Validates the URL with WHATWG `URL` (rejects malformed input),
- Allowlists `http:` / `https:` only (rejects `file:`, `javascript:`, `data:`, `vbscript:`, custom schemes),
- Spawns the platform-specific URL handler (`explorer.exe` / `open` / `xdg-open`) via `execFile` with the URL as a single argv element — no shell, no template interpolation. Windows uses `explorer.exe` instead of `cmd /c start "" "URL"` so cmd's parser never sees the URL even after Node's argv-quoting.

The `openBrowser` import is now also used at the original call sites in `accounts.ts` and `oauth.ts`. Both call sites wrap in `try {} catch {}` because every caller already prints the URL for manual paste — a failed browser-open is non-fatal.

**2. Upstream error response bodies no longer reach `Error.message` raw.**

`accounts.ts:doRefreshAccountToken`, `accounts.ts:addAccountViaOAuth`, `oauth.ts:doExchangeToken`, and `oauth.ts:doRefreshTokens` all sliced the upstream response body into a thrown `Error.message`:

```ts
throw new Error(`Refresh failed (${res.status}): ${errBody.slice(0, 200)}`);
```

Anthropic's documented API is not known to echo tokens in error responses, but defense-in-depth: a future API change, an intermediary's debug page, or a CDN error template that captures request headers could surface a token, and we'd rather redact in transit than audit every call site. Extracted the redaction patterns from `proxy.ts:sanitizeError` into a shared `src/redact.ts` module (`SECRET_PATTERNS` + `redactSecrets`) and applied it to all four upstream-body sites. Patterns cover `sk-ant-…` API keys, JWT triples (`eyJhdr.eyJpld.sig`), and `Bearer …` headers. Idempotent — running redaction over an already-redacted string is a no-op.

`proxy.ts:sanitizeError` is now a one-liner over `redactSecrets`; behavior is identical.

### Tests

- `test/open-browser.mjs` (25 assertions) — pins protocol allowlist, malformed URL rejection, per-platform binary selection, shell-metacharacter URLs preserved as a single argv element (the whole point), and the `exec` stub path so the integration of validate + spawn is covered without touching the real OS.
- `test/redact.mjs` (19 assertions) — redaction of `sk-ant-`, JWTs, `Bearer …`; multi-secret strings; idempotency; preservation of non-secret content; `SECRET_PATTERNS` export shape.

**52 tests total, up from 50.**

## [3.31.15] - 2026-04-24

### Fixed — `cli.ts` import now side-effect-free (uncovered while chasing a pre-existing request-queue test flake)

Importing `dist/cli.js` (e.g. `import { parsePositiveIntEnv } from '../dist/cli.js'` from the request-queue test) used to auto-run the CLI — read `process.argv`, default `command = 'proxy'`, invoke `startProxy()` — because the Bun auto-relaunch block and handler dispatch ran at module top level. In the test, this triggered proxy startup → "Not authenticated" → `process.exit(1)` racing the test and killing the subprocess. The flake was hiding the fact that `cli.ts` wasn't safe to import at all — any library consumer or future programmatic use of `startProxy` / `getStatus` from a caller that also wanted a helper from `cli.ts` would have hit the same implicit side effect.

Both side effects (Bun auto-relaunch, handler dispatch) are now gated behind a `import.meta.url === pathToFileURL(process.argv[1]).href` main-entry check. When dario runs as the entry point, behavior is identical. When imported as a module, neither side effect fires.

### Fixed — `RequestQueue` timeout fires under test conditions (`unrefTimers` option added)

Only surfaced after the `cli.ts` fix above — the CLI-import side effect was exiting the test subprocess before it ever reached the timeout section. `RequestQueue#acquire` was calling `timeoutHandle.unref?.()` unconditionally. Production-correct (a leaked queue entry shouldn't by itself pin the proxy alive on shutdown), but breaks the queue-timeout test: when the queue is the only pending work on the event loop, an unref'd timer lets Node exit *before* the timeout fires, so the expected reject never arrives and the test hangs on top-level await.

New `unrefTimers` option on `RequestQueueOptions`, default `true` (preserves existing production behavior). The one test case that hits the queue-timeout path now passes `unrefTimers: false` so the timer keeps the loop alive long enough for the 50ms timeout to fire. Full 50-test suite now passes cleanly under `node --test` — the pre-existing `request-queue.mjs` flake is gone.

## [3.31.14] - 2026-04-24

### Fixed — OAuth `state` length at the remaining four call sites (dario#71 completion)

v3.31.12 fixed the `state` parameter length (16 → 32 random bytes → 43-char base64url) that Anthropic's `claude.ai/oauth/authorize` endpoint started requiring, but only in `src/accounts.ts` (the `dario accounts add` path). Four other call sites were still generating 22-char states that the same endpoint now rejects with "Invalid request format":

- `src/oauth.ts:startAutoOAuthFlow` — the `dario login` browser flow. Any user without existing Claude Code credentials to shortcut to would have hit the same rejection tetsuco reported in #71. The reason this didn't surface earlier: tetsuco's own `dario login` shortcutted to his pre-existing `claude auth login` session, so his fresh `dario login` never actually ran the OAuth flow.
- `src/oauth.ts:startManualOAuthFlow` — the `--manual` SSH / headless / container variant. Same rejection, same reason.
- `src/cc-authorize-probe.ts:buildProbeAuthorizeUrl` — the in-process drift-check probe. With a 22-char state the probe now always receives "Invalid request format" from Anthropic, so `doctor --probe` and drift-watch were reporting false drift regardless of actual upstream state.
- `scripts/check-cc-authorize-probe.mjs` + `scripts/check-cc-authorize-probe-headless.mjs` — standalone probe scripts used by `cc-drift-watch.yml`. Same false-positive pattern.

All five now use `randomBytes(32)` with an inline comment pointing at #71 as the rationale so the next refactor doesn't accidentally revert. `src/accounts.ts` (already 32 since v3.31.12) is unchanged.

### Added — grep-based invariant test pinning `randomBytes(32)` at every OAuth state call site

New `test/oauth-state-length.mjs`, modeled on `scope-binary-verify.mjs`. Walks `src/` + `scripts/`, regex-scans for `state` assignments that call `randomBytes(N)`, asserts N === 32 at every hit. 6 call sites pinned across 4 files; 7 assertions total (6 per-call-site + 1 "regex still matches at least 4 sites" meta-assertion catching a regex drift / deletion). If a future refactor reverts any call site to `randomBytes(16)` — or introduces a new one at the wrong size — the test fails loudly before the change can land.

### Fixed — `dario accounts add` now back-fills the `dario login` account into the pool (dario#71 follow-up)

Pool mode activation threshold is "2+ accounts in `~/.dario/accounts/`". Single-account `dario login` credentials live separately at `~/.dario/credentials.json` (plus the CC file + OS keychain fallbacks in `oauth.ts`) and were never migrated into the pool. Practical consequence: a user running `dario login` then `dario accounts add bar` ended up with one account in `accounts/` (`bar`), still-below-threshold, pool mode off, and the original login account orphaned from the pool until they figured out they had to re-`accounts add` it under a second alias. Surfaced by [@tetsuco](https://github.com/askalf/dario/issues/71) at the end of the #71 thread.

New helper `ensureLoginCredentialsInPool(alias = 'login')` in `src/accounts.ts`:

- No-op when `accounts/` is non-empty (idempotent — won't stomp existing pool state).
- No-op when no credentials are reachable anywhere (`loadCredentials()` covers `~/.dario/credentials.json`, `~/.claude/.credentials.json`, and the OS keychain).
- Otherwise, writes `accounts/<alias>.json` with the tokens + scopes from the credentials file and identity (`deviceId` / `accountUuid`) from `detectClaudeIdentity()` — the same source single-account mode already uses, so the migrated account's wire-identity matches what `dario login` was sending.
- Never destructive. `credentials.json` (if present) is left untouched, so if the user later drops below the 2+ threshold via `dario accounts remove`, single-account mode falls back to it cleanly.

Wired into the CLI on the first `dario accounts add`: runs the back-fill (with user-visible message) before kicking off the OAuth flow for the new alias, so the second `add` actually trips the 2+ threshold on its own. Skipped when the user explicitly picks `login` as their `add` alias — their intent wins, no silent alias swap.

No routing changes. The pool's `add()` accepts the migrated `PoolAccount` entry as a first-class member — weighted headroom routing, session stickiness, in-flight 429 failover, and per-account background refresh all key off `Map<alias, PoolAccount>` without caring about provenance.

17 new assertions in `test/ensure-login-in-pool.mjs` covering: no-creds null path, happy-path migration (token + scope + identity shape), idempotency on re-call, skip when accounts/ is pre-populated, and safe-alias rejection on traversal input. Isolation via HOME/USERPROFILE temp-dir override so the test never touches the real user's `~/.dario`. 49 tests total (up from 48).

## [3.31.13] - 2026-04-24

### Template — re-captured against live CC v2.1.119 (dario#129)

Bundled `src/cc-template-data.json` was baked against CC v2.1.118; nightly drift watcher flagged v2.1.119 on 2026-04-23. Re-ran `scripts/capture-and-bake.mjs` against live CC v2.1.119.

What changed upstream: Anthropic updated the `Monitor` tool's description — added a new "Pick by how many notifications you need" guidance section distinguishing single-notification (Bash `run_in_background` + `until` loop) from per-occurrence (Monitor with `tail -f` etc.) use cases, and gained warnings about using unbounded commands for one-shot waits. Tool count unchanged (27 after scrubbing), system-prompt length unchanged after scrubbing (12479 chars), schema v3.

No runtime behavior change for users. The bundled fallback now matches what a user on CC v2.1.119 sees when they run without a live-capture cache. Live-capture path (dominant mode for users with CC installed) was already picking up v2.1.119 automatically — this release just catches the shipped fallback up so users without a local CC see the latest shape too.

## [3.31.12] - 2026-04-24

### CI — actionlint runs on every PR (no path filter)

Drops the `paths:` filter from `actionlint.yml`'s triggers. `actionlint` is in master's required-status-checks list; path-filtered required checks can never report on PRs outside the filter; they sit as permanently-pending and block merge. Caught in practice on PR #130 (src-only OAuth fix) which went to indefinite BLOCK until this was fixed on the branch. Same fix shipped earlier in sibling repos; dario kept the old path-filter until now.

### Fixed — `dario accounts add` "Invalid request format" (dario#71)

Anthropic's `claude.ai/oauth/authorize` endpoint started rejecting OAuth `state` parameters shorter than what CC generates. Dario shipped `base64url(randomBytes(16))` = 22 chars; CC v2.1.116+ ships `base64url(randomBytes(32))` = 43 chars. Same `client_id`, same scopes, same PKCE, same `redirect_uri`, same parameter order — the only delta between a working CC `/login` URL and a rejected dario URL was `state` length. RFC 6749 only requires `state` to be "non-guessable" and 128 bits of entropy (16 bytes) IS non-guessable, so shorter is spec-compliant, but Anthropic got stricter than spec here.

One-line fix in `src/accounts.ts`: `randomBytes(16)` → `randomBytes(32)`. Kept in lockstep with CC's entropy-per-state.

Why this took three tries to close. v3.31.3 (URL normalizer) and v3.31.4 (6-scope restore) were both real drift items — dario was separately wrong on those — but neither was *this* issue's root cause. Each fix was driven by code review + tetsuco's captured data, but the URL samples shared had `state=xxx` redacted (correctly — state is random per-flow, sharing looks safe to redact), so the length delta was invisible across the first two rounds. It only surfaced once we ran `dario accounts add` end-to-end on a fresh account on our side and compared an unredacted live URL against CC's `/login` URL. Moral: for OAuth flow bugs like this, redacting `state`/`code_challenge` hides the very delta that diagnoses the break. Running the flow ourselves was the intervention that mattered.

Thanks to [@tetsuco](https://github.com/tetsuco) for the patience through three release rounds and for suggesting we reproduce locally on the last round — that's what turned this from guess-and-ship to a one-line certain fix.

### CI — auto-release publishes to npm inline (GITHUB_TOKEN can't fire downstream)

Same class of bug that deepdive just hit with v0.3.0 and that would have bitten dario on the first bot-drift PR merge that exercised the generalized `cc-drift-auto-release.yml` (PR #127): `gh release create` uses `GITHUB_TOKEN`, and GitHub intentionally doesn't fire workflows for events created by `GITHUB_TOKEN` (loop protection). So the `release:published` trigger on `publish.yml` never fires from an auto-created release, and the package doesn't ship.

Worked on dario so far only because every release to date was a manual `gh release create` by the maintainer (human-token events do trigger downstream workflows). The automated path was latent and untested.

Fix mirrors deepdive: inline the build + smoke + `npm publish` steps into `cc-drift-auto-release.yml` itself. Chain is now a single run: PR merge → build → smoke → `gh release create` → `npm publish --access public --provenance`. `publish.yml` stays in place for the manual-release case. Added `id-token: write` to the workflow permissions for SLSA provenance.

Next drift-bot PR merge (or any manually-merged version bump) will exercise the full chain without a maintainer touchpoint.

### CI — auto-release triggers on any version bump, not just bot PRs

Root-cause fix for the v3.31.8–v3.31.11 release gap: four manually-merged feature PRs bumped `package.json` version but never reached npm, because `cc-drift-auto-release.yml`'s trigger was gated on `startsWith(head.ref, 'bot/cc-drift-')`. Manual PRs missed the release pipeline entirely; the CHANGELOG claimed those versions existed, npm disagreed.

- Removed the `startsWith('bot/cc-drift-')` gate from the job-level `if:`. Every merged PR to master now runs the workflow.
- First step compares `package.json.version` between HEAD and HEAD^1. Unchanged → `changed=false`, workflow short-circuits in ~10s (cheap no-op for non-release merges). Malformed (non-X.Y.Z) → abort loudly. Bumped cleanly → proceed.
- All downstream steps gated by `if: steps.ver.outputs.changed == 'true'`.
- "Close matching cc-drift issues" step further gated on `startsWith(head.ref, 'bot/cc-drift-')` — manual feature PRs skip it (no bot-tracked issues to close).
- Release title dropped the hard-coded "CC drift patch" suffix; uses just the tag name.
- Post-release summary's "cc-drift issues closed" line prints only when the merged branch actually was a bot-drift one.
- Workflow display name changed from "CC drift auto-release" to "Auto release on version bump". Filename kept (`cc-drift-auto-release.yml`) for git-blame continuity; history comment explains the scope expansion.

Net effect: next merged PR that bumps `package.json` version ships to npm within ~3 minutes, no maintainer touchpoint beyond the merge. Applies to both bot-drift PRs (unchanged behavior, just wider pattern) and manual feature PRs (new behavior, closes the gap).

### CI — Dependabot version updates + actionlint workflow

Two additions to the CI hygiene layer, orthogonal to any runtime change:

1. **`.github/dependabot.yml`** — weekly (Monday 09:00 UTC) version-update PRs for npm and github-actions ecosystems. Non-major updates (minor + patch) grouped into a single PR per ecosystem to keep noise down; majors still open individually so they get real review. Security-advisory updates are unchanged — already on via the repo-level Dependabot security-updates setting, independent of this config.

2. **`.github/workflows/actionlint.yml`** — `actionlint` v1.7.1 runs on any PR that touches `.github/workflows/**` and on pushes to master touching the same paths. Statically catches the class of workflow-YAML bugs we've hit at fire time (wrong interpolation shape, bad `needs:` refs, shell-quoting, etc.). Not required for merge yet; promote to a required status check after one cycle of verifying no false positives on the existing workflow set.

First-run findings, fixed in this PR: **script-injection risk** via inline `${{ github.event.pull_request.head.ref }}` interpolation in two `cc-drift-auto-release.yml` steps (a PR branch named `bot/cc-drift-v1.0.0$(…)` would have passed the `startsWith()` guard and parsed at shell-eval time), plus one unquoted `$(dirname …)` in `cc-drift-watch.yml`'s version gate. The branch-name injection was introduced in #116 and caught within the hour — exactly the motivating case for adding this check.

### CI — operational hygiene: auto-close cc-drift issues, OAuth issue template, stale bot

Three small additions that tighten how the repo handles its own lifecycle, orthogonal to the release / drift loop itself:

1. `.github/workflows/cc-drift-auto-release.yml` gains a "Close matching cc-drift issues" step. The nightly watcher opens `cc-drift`-labeled issues when it detects drift; this step closes any still-open ones after the matching release ships (matches both `CC drift detected: v<cc>` and `CC authorize-probe drift: v<cc>` title shapes). Idempotent — closing an already-closed issue is a no-op. Previously each drift patch required a manual issue sweep.

2. New `.github/ISSUE_TEMPLATE/oauth-auth-issue.yml` — GitHub issue form for the auth-bug class (`dario#42`/`#71` OAuth scope drift, `dario#97` client-side auth header mismatch). Pre-requests `dario doctor --probe` and `dario doctor --auth-check` output in `render: shell` textareas, so triage data lands in the initial post rather than a back-and-forth. Redaction is handled by doctor's own `redactSecret` / `scrubPath`.

3. New `.github/workflows/stale.yml` — `actions/stale@v9`, once daily at 04:30 UTC. 60 days to warn, 14 more to close. Exempts `cc-drift` (closes automatically on release via the step above), `review-feedback`, `help-wanted`, `good-first-issue`, `pinned`, plus `wip`/`blocked` for PRs. `remove-stale-when-updated: true` — a comment within the window resets the clock. Conservative `operations-per-run: 60` so first activation can't mass-close a backlog.

Repo settings also tightened out-of-band (not in this PR, applied via `gh api`): `pinned` / `wip` / `blocked` / `auth` labels created (referenced by stale exempts + the auth issue template), and `required_conversation_resolution` enabled on master protection so unresolved PR review threads now block merge.

### CI — auto-release on `bot/cc-drift-*` PR merge

Tightens the drift loop from "bot opens PR → maintainer merges → maintainer manually tags + releases" to "bot opens PR → maintainer merges → npm publish fires within ~3 minutes, no further action."

Two changes in this PR:

1. The **auto-drafter** (`scripts/auto-draft-drift-fix.mjs`) now also bumps `package.json` patch version, promotes `## [Unreleased]` → `## [X.Y.Z] - YYYY-MM-DD` with a fresh `## [Unreleased]` above, and lands the drift-fix bullet under the new dated heading. Everything a human would otherwise hand-edit at release-prep time.

2. A **new workflow**, `.github/workflows/cc-drift-auto-release.yml`, fires on `pull_request.closed` to `master` when the head branch starts with `bot/cc-drift-` AND `merged == true`. It reads `package.json` from post-merge master, guards against duplicate tags, extracts the matching CHANGELOG section for release notes, and creates the GitHub release. `publish.yml` then fires on `release.published` and runs `npm publish --provenance`.

Three stacked guards on the trigger so nothing unexpected can release:
- `pull_request.closed` event type
- `merged == true` (rules out close-without-merge)
- Head branch prefix `bot/cc-drift-` (rules out any non-bot PR)

New library exports in `scripts/_drift-patch-helpers.mjs`: `bumpPatch(version)`, `bumpPackageJsonPatch(jsonString)`, `promoteUnreleased(changelog, version, date)`, plus `appendUnreleased` gained an optional `heading` parameter (accepts string or regex) so the auto-drafter can append bullets under a specific version heading, not just `## [Unreleased]`.

Tests: 25 new assertions in `test/auto-draft-drift-fix.mjs` — `bumpPatch` across normal / large / 2-segment inputs plus malformed-input rejection; `bumpPackageJsonPatch` round-trip preserving other fields; `promoteUnreleased` heading order invariants; `appendUnreleased` with custom heading regex. 54 total on the drift-patch helpers, 48/48 full suite.

End-to-end on the maintainer's dev machine: one synthetic drift report produces correct one-line patch, correct package.json bump, correct CHANGELOG promotion with bullet placement. Reverted the dry-run before committing.

### CI — auto-draft PR on `compat.range` drift

When `scripts/check-cc-drift.mjs` flags a `compat.range` item (the "CC v2.1.X is beyond `SUPPORTED_CC_RANGE.maxTested` (v2.1.X-1)" class that landed the last four CC-drift patches — v3.31.1 / v3.31.4 / v3.31.5 / v3.31.11), the drift watcher now auto-opens a draft PR with the one-line fix already applied. Previously it only opened an issue; a maintainer then had to hand-write the same trivial patch.

- New `scripts/auto-draft-drift-fix.mjs` reads `drift-report.json`, identifies the `compat.range` item, patches `SUPPORTED_CC_RANGE.maxTested` in `src/live-fingerprint.ts`, appends a bullet under `## [Unreleased]` in `CHANGELOG.md`, and emits PR metadata.
- Workflow commits the patch, pushes to `bot/cc-drift-v<version>`, opens a draft PR with a maintainer-checklist body (install new CC, run doctor, re-capture template if fingerprint-sensitive fields changed, version bump + merge).
- Draft state is deliberate: the bot can't evaluate whether the bundled template needs re-capture, so the maintainer gatekeeps. Other drift categories (template re-capture, scope rotations, URL/clientId/tokenUrl changes) are excluded from auto-drafting and still just open the plain issue.
- `permissions` block on the workflow gains `contents: write` + `pull-requests: write` so the bot can push its branch + open the PR. Master's branch protection is unchanged — the bot pushes to `bot/*` only, and merges still go through the PR UI.
- 29 assertions in `test/auto-draft-drift-fix.mjs` pin the pure helpers: `isOlderThan` semver-ish comparison, `patchMaxTested` (single/double-quote style, refuse-to-move-backward guard, stale-report tolerance), `appendUnreleased` (including the HTML-comment false-match regression caught in dev).

Completes the watcher-hardening arc started in PR #112 (headless Chromium probe) and PR #113 (hourly cadence + npm-version gate). Detection latency is now 0–1h; fix latency for the most common drift class drops from "file issue, wait for maintainer to hand-write the patch" to "review auto-drafted PR + merge."

- **CC drift patch** — `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.118` → `2.1.119` for CC v2.1.119. Auto-drafted by `cc-drift-watch.yml`; maintainer confirm the template doesn't also need a re-capture (run `node scripts/capture-and-bake.mjs` locally).
### CI — drift watcher cadence: daily → hourly, with npm-version gate

The drift watcher previously ran nightly at `02:00 UTC`. That's a 0–24h latency between a CC release landing on npm and dario noticing. Users who upgraded CC in that window hit drift before the watcher flagged it.

New cadence: cron runs every hour (`0 * * * *`). A lightweight `version_check` gate job runs first — one HTTP GET to npm's registry for `@anthropic-ai/claude-code@latest`, a cache lookup keyed on that version. The heavyweight `check` job only fires when the version has changed (cache miss) or `workflow_dispatch` input `force=true`. Cache key is the version string itself, so the sentinel persists across hourly runs until Anthropic publishes a new version.

Cost: ~24 cheap gate runs/day (~5–10s each on GHA) + one full run per CC release. Less total work than the old nightly because the nightly did the full tarball-download + binary-scan + template-extraction every run regardless of whether anything changed.

Detection-latency impact: the recent `#42 → #71` cadence (two drift incidents in 8 days) would have had its window cut from 0–24h to 0–1h.

### CI — headless-Chromium authorize probe unblocks the nightly drift watcher

The existing `scripts/check-cc-authorize-probe.mjs` is blocked by Cloudflare's bot challenge from GitHub Actions IPs — the probe's own docstring admits "the probe is most useful when a maintainer runs it locally after the binary-scan watcher flags scope drift." That isn't preventative; by the time the maintainer runs it, a user has already hit the drift.

New `scripts/check-cc-authorize-probe-headless.mjs` performs the same two-variant probe (A = pinned 6-scope, B = 5-scope with `org:create_api_key` removed, same assertion shape + JSON report envelope) but through a Playwright-managed headless Chromium. Real browser TLS passes CF's JavaScript challenge, so CI runs now return `accepted`/`rejected` instead of `inconclusive`.

Workflow changes in `.github/workflows/cc-drift-watch.yml`:
- New step installs `playwright@1.49.0 + chromium` ad-hoc before the probe step. Not added to dario's `package.json` — preserves the zero-runtime-dependency policy; Playwright is a CI-only artifact.
- Primary probe step now runs the headless variant.
- Fallback step runs the fetch-based probe only if headless exits with code 2 (Playwright unavailable) — so if Chromium install breaks in CI, we degrade to the previous behaviour rather than silently skipping the probe.

Closes the gap flagged as review item #1: the single reliable signal for the `#42`/`#71` class of drift is now actually usable from CI, not just from an operator's laptop. `dario doctor --probe` (shipped in v3.31.7) stays the fetch-based operator-side path.

## [3.31.11] - 2026-04-23

### Added — partial scope auto-detection via binary-literal scan

`scanBinaryForOAuthConfig` now verifies each FALLBACK scope against CC's binary by searching for the scope's quoted-literal form (`"org:create_api_key"`, etc.). If a scope literal is MISSING from the binary, it's dropped from the returned config — dario will no longer send a scope CC no longer ships. Silent when all 6 are present (the common case); only filters when the binary has drifted.

**What this catches:** the class of drift where Anthropic deprecates a scope and CC's next release ships without the literal. Today dario would keep sending the stale scope until a user hit the "Invalid request format" page (same class as dario#42, #71) and filed an issue. Now it self-heals on startup as soon as the user upgrades CC.

**What this does NOT catch:** the opposite direction — Anthropic starts accepting a NEW scope we don't know about. Adding requires server-side confirmation; the binary-literal scan can't verify that. That direction still needs the live probe (`dario doctor --probe` or the nightly `scripts/check-cc-authorize-probe.mjs`).

Detection is defense-in-depth, not a replacement for the probe. FALLBACK.scopes remains the ground truth; verification just filters, never adds.

New export: `filterScopesByBinaryPresence(buf, expected)` — pure, safe to unit-test. 11 new assertions in `test/scope-binary-verify.mjs` covering all-present / subset / missing-org-create / empty / substring false-positive / empty-expected / single-quote-guard cases.

## [3.31.10] - 2026-04-23

### Added — `dario config`

Prints the effective dario configuration with credentials redacted. Different intent from `dario doctor`: doctor is "is it working?", config is "what IS it?". Complementary rather than redundant — you paste doctor when debugging a routing failure, you paste config when debugging a port / host / auth / pool misconfiguration.

Sections printed:
- **Identity** — version + runtime
- **Proxy (on `dario proxy`)** — port, host, model, effort defaults (with env-var source tagged when overridden)
- **Auth gate** — `DARIO_API_KEY` set/unset status (never the value), `DARIO_STRICT_TLS`
- **OAuth** — credentials-file presence + mode + age (never the tokens)
- **Account pool** — aliases + pool mode
- **Backends** — configured OpenAI-compat backend names (no keys)
- **Paths** — every file dario reads/writes on disk

`--json` for machine consumption. Exports `collectEffectiveConfig()`, `formatEffectiveConfig()`, `formatEffectiveConfigJson()`, `formatAge()` for library callers. 15 new assertions in `test/config-report.mjs` covering `formatAge` boundaries, section/row shape, column alignment, JSON round-trip.

### Added — `dario upgrade`

Thin wrapper over `npm install -g @askalf/dario@latest` with a pre-flight check: probes npm for the current `@latest` version (3s timeout, same pattern as the CC upstream check), refuses to run if already on latest, fails with a clear hint if npm is missing. Saves the round-trip of a no-op install when a user's already current and gives them version context before the install runs.

### Changed — `CHANGELOG` uses `## [Unreleased]` section

New convention: changes land under `## [Unreleased]`. At release time, rename to `## [X.Y.Z] - YYYY-MM-DD` and add a fresh `## [Unreleased]` above. HTML-comment at the top of `CHANGELOG.md` documents it for future maintainers.

## [3.31.9] - 2026-04-23

### Added — `dario doctor --auth-check`

One-shot inbound-request diagnostic for auth-mismatch issues (dario#97 class). Binds an HTTP listener on an ephemeral 127.0.0.1 port, waits for a single request from the user's client (OpenClaw, Hermes, curl, etc.), classifies whatever `Authorization` / `x-api-key` headers the client sent against `DARIO_API_KEY`, and prints a targeted diagnosis with redacted value previews (first 4 / last 4 chars + length — never the raw credential).

Before: a user with a client misconfigured against dario saw a bare `401 "Invalid or missing API key"`, then had to file an issue. v3.31.2 added a verbose reject log on the proxy side that required restart + reproduce. Now it's one command, self-service.

Verdicts:
- **match** — client's auth matched DARIO_API_KEY. Exits 0.
- **mismatch** — auth header present but value wrong. Prints redacted preview + targeted hint (sk-ant-… pattern detection for the OpenClaw auth-profiles.json class, missing-Bearer-prefix detection, etc.). Exits 1.
- **no-auth-header** — client sent neither x-api-key nor Authorization. Hint: set `ANTHROPIC_API_KEY` in the client env. Exits 1.
- **timeout** — no request arrived within the window (default 30s, configurable via `--timeout-ms=N`). Exits 1.
- **no-enforcement** — `DARIO_API_KEY` unset, auth not enforced. Tells the user to set it. Exits 1.

Privacy: only redacted previews ever land in output. The raw header value is never logged, never stored, never reflected in the HTTP response.

New exports: `runAuthCheck(opts?)`, `classifyAuthHeaders(headers, expected)`, `redactSecret(value)`. 23 new assertions in `test/auth-check.mjs` — `redactSecret` boundary cases (≤8 chars → length tag, >8 → first/last-4 excerpt), `classifyAuthHeaders` for the 4 verdicts including both-headers-one-matches precedence and array-valued headers, `runAuthCheck` integration with in-process HTTP (match / mismatch / no-auth / timeout / no-enforcement paths).

## [3.31.8] - 2026-04-23

### Added — `dario doctor --json`

Structured JSON output from `dario doctor` for machine consumption. Emits `{generatedAt, exitCode, summary: {ok, warn, fail, info}, checks}`. Matches the Check[] array runChecks returns, wrapped in an envelope so callers that can't read process exit codes still see the verdict. Useful for:
- a chat bot's `/status` command: can surface dario's OAuth / template / drift state inline
- an agent's own health probes: can confirm the dario endpoint it routes through is healthy before sending LLM calls
- CI scripts — scrape specific checks instead of parsing human output

Pure function `formatChecksJson(checks)` exported for library use. 10 new assertions in `test/doctor-formatter.mjs` covering envelope shape, exit-code field, summary counts, empty-list case.

### Added — `CC upstream` check (npm latest vs installed)

Doctor now runs `npm view @anthropic-ai/claude-code version` (3s timeout, 60s in-process cache) and emits an `[INFO]` row when the installed CC is older than npm's `@latest`. Silent when on-latest or npm unreachable (no noise). Turns the "my npm CC is stale and dario is running against it" gotcha from the v3.31.5 bake into a one-line hint: *"npm latest is v2.1.119 — installed is v2.1.117. Run `npm install -g @anthropic-ai/claude-code@latest` to upgrade."*

Exported `probeNpmLatestCC()` for library callers.

## [3.31.7] - 2026-04-23

### Added — `dario doctor --probe` exercises Anthropic's authorize endpoint

Added an opt-in live probe to `dario doctor`. When invoked as `dario doctor --probe`, dario sends one GET to `claude.ai/oauth/authorize` with dario's effective OAuth config (same client_id, scope list, PKCE format `accounts add` would use) and surfaces the server's verdict as a doctor check row. This is the single reliable signal for the scope-policy-flip class of bug that broke dario#42 and dario#71 — Anthropic's edge stops accepting a given scope set without any change to the CC binary, so the binary-scan drift watcher can't catch it. The existing nightly probe in `scripts/check-cc-authorize-probe.mjs` hits Cloudflare's bot challenge from GitHub Actions IPs and comes back "inconclusive" most of the time; running from a user's machine makes the probe useful again.

Probe verdicts:
- **accepted** (`[ OK ]`): authorize endpoint redirected to login/consent or rendered the login page. The scope set is valid.
- **rejected** (`[FAIL]`): body contained `"Invalid request format"`. Upgrade dario or open an issue — Anthropic flipped policy on our client_id.
- **inconclusive** (`[WARN]`): fetch error, Cloudflare challenge, or unexpected response. The exact URL is printed on the following `Probe URL` row so the user can paste into their browser — a real browser passes Cloudflare challenges that our fetch-based probe can't.

Privacy: zero PII. The probe uses a fresh PKCE challenge, a dummy localhost redirect_uri, and reads only the response status/Location/body markers. No credentials in the request, no request bodies stored, no telemetry.

Default doctor (without `--probe`) unchanged — still a read-only local scan.

### Internal — probe classifier moved to `src/cc-authorize-probe.ts`

`classifyAuthorizeResponse` and `combineVerdicts` previously lived only in `scripts/_authorize-probe-classifier.mjs`. Moved the source of truth into `src/cc-authorize-probe.ts` (TS) so the doctor check can reuse it, with `scripts/_authorize-probe-classifier.mjs` reduced to a thin re-export wrapper — existing imports in `scripts/check-cc-authorize-probe.mjs` and `test/cc-authorize-probe-classifier.mjs` continue to work unchanged. Added `runAuthorizeProbe(config, opts)` and `buildProbeAuthorizeUrl(config)` exports for the new doctor path and library consumers. 13 new assertions in `test/cc-authorize-probe-run.mjs` covering URL shape, PKCE freshness per-call, accepted/rejected/inconclusive/fetch-error verdicts, trusted redirect following, untrusted redirect stop-at-first-hop. 44/44 suite passes (up from 43).

## [3.31.6] - 2026-04-23

### Fixed — `findInstalledCC` now picks the newest CC on PATH, not the first-found

Surfaced during the v3.31.5 bake: maintainer's Windows PATH had `~/AppData/Roaming/npm/claude.cmd` (npm-installed CC v2.1.117) listed before `~/.local/bin/claude.exe` (native CC v2.1.118). The old `findClaudeBinary` iterated a fixed `['claude.cmd', 'claude.exe', 'claude']` name list and returned the first match, so any dario operation that read the installed CC (live template capture, drift detection, the bake script, `dario doctor`'s "CC binary" line) silently used the older of the two. A user with both an `npm install -g @anthropic-ai/claude-code` (possibly stale) and a native fleet install would see dario run against an older snapshot than they expect, without warning.

- `findClaudeBinary` now enumerates *all* matching candidates across all PATH directories, version-probes each via `--version`, and picks the newest by dotted-numeric comparison. Falls back to first-candidate if every probe fails (sandboxed runtimes, filesystem lockouts). Single-candidate installs skip the version-probe entirely — no extra spawns for the common case.
- Within a single PATH directory, `.exe` now wins over `.cmd` on Windows (native binary beats the wrapper). This is only decisive when version-probe tiebreaks fail — otherwise the newer version wins regardless of extension.
- `enumerateClaudeCandidates` exported for unit tests. 8 new assertions in `test/find-claude-binary.mjs` covering empty PATH, Unix single-candidate, cross-dir PATH-order stability, same-path dedup, Windows `.exe`-before-`.cmd` within a dir, and the npm-vs-native dual-install scenario.
- `DARIO_CLAUDE_BIN` override still takes absolute precedence — the env-var path is never version-probed or compared.

Users on single-install setups see no behaviour change. Dual-install users (common pattern: npm global + native fleet binary) now get whichever version is newer, matching what `claude --version` on the terminal would report.

## [3.31.5] - 2026-04-23

### Changed — Bundled template re-captured against live CC v2.1.118 (dario#103 follow-up)

Captured a fresh template against `@anthropic-ai/claude-code@2.1.118` (native Windows `.exe` install — the npm-packaged binary on my PATH was still 2.1.117; used `DARIO_CLAUDE_BIN` override to point the bake script at the newer binary). Diffed every fingerprint-sensitive axis against the v2.1.117 bake:

- **Byte-identical:** `system_prompt`, `agent_identity`, `header_order`, `body_field_order`, `anthropic_beta`, `user_agent`, schema version, top-level keys.
- **Same:** tool count (27 post-scrub) and tool name set.
- **Cosmetic change:** one line in the `Read` tool `description` — `"To read a directory, use an ls command via the Bash tool."` → `"To list files in a directory, use the registered shell tool."`. Wording-only, no schema / parameter / required-field changes. No functional impact on template replay.

No code changes — just the baked `src/cc-template-data.json` refresh. `SUPPORTED_CC_RANGE.maxTested` was already bumped to 2.1.118 in v3.31.4. After this release, `dario doctor` on a CC v2.1.118 install shows no template-version info line, and the nightly drift watcher reports `items: []` (verified locally against `scripts/check-cc-drift.mjs` pre-PR).

## [3.31.4] - 2026-04-23

### Fixed — `dario accounts add` still hitting "Invalid request format" after v3.31.3 (dario#71)

v3.31.3 fixed the authorize-URL host (`claude.com/cai/oauth/authorize` → `claude.ai/oauth/authorize`) but the 5-scope `FALLBACK.scopes` remained — and @tetsuco's CC v2.1.116 `/login` URL, which works, uses the 6-scope list **including** `org:create_api_key`. Anthropic flipped policy back between v2.1.107 (when 5-scope became the only accepted form, dario#42) and v2.1.116 (when 6-scope works again). With the URL fixed but scopes still 5, dario was sending a URL Anthropic now rejects.

- `FALLBACK.scopes` bumped to the 6-scope list with `org:create_api_key` as the first scope — matches what CC v2.1.116's `/login` opens. Scope-list history comment updated with all four known flips on this client_id.
- `CACHE_PATH` bumped `cc-oauth-cache-v5.json` → `cc-oauth-cache-v6.json` so existing caches (which stored the 5-scope FALLBACK at extract time) regenerate automatically on upgrade.
- `scripts/check-cc-drift.mjs` `PINNED_OAUTH.authorizeUrl` bumped to the normalized URL and `OAUTH_SCOPES_EXPECTED` to the 6-scope list — drift watcher stays meaningful.
- `scripts/check-cc-authorize-probe.mjs` flipped: probe A = 6-scope (accepted), probe B = 5-scope (informational; policy may accept both). Previous "known-rejected = 6-scope" assumption no longer holds.
- `scripts/_authorize-probe-classifier.mjs` `combineVerdicts` updated: A-rejected is still user-facing drift, B-accepted is now info (not medium) because Anthropic may accept both forms.

Tests: `test/oauth-detector.mjs` scope assertions flipped (6-scope set, `org:create_api_key` present as first item); `test/cc-authorize-probe-classifier.mjs` updated for the new A/B semantics.

### Fixed — CC v2.1.118 drift (dario#103)

Nightly drift watcher flagged CC v2.1.118 on npm. `SUPPORTED_CC_RANGE.maxTested` bumped `2.1.117` → `2.1.118`. Baked template stays at v2.1.117 — users on v2.1.118 get a template-version low-severity info in `dario doctor`, not a hard fail. Re-capture against a live v2.1.118 will ship separately once fingerprint-sensitive fields are diffed.

## [3.31.3] - 2026-04-22

### Fixed — `dario accounts add` OAuth authorize URL regression (dario#71)

@tetsuco reported that `dario accounts add <alias>` was hitting Anthropic's "Invalid request format" page on the authorize step. Fresh `claude /login` in Claude Code itself opened `https://claude.ai/oauth/authorize` directly and worked; dario opened `https://claude.com/cai/oauth/authorize` which 307-redirected to claude.ai and got rejected. Same client_id, same scope list, same PKCE, same everything else. Anthropic's edge started rejecting requests arriving via the redirect hop while accepting direct requests.

dario scans `CLAUDE_AI_AUTHORIZE_URL` as a literal string out of CC's binary, and CC ships `"https://claude.com/cai/oauth/authorize"` there. But CC at runtime opens the claude.ai URL directly — the runtime doesn't use that literal verbatim.

- New `normalizeAuthorizeUrl(url)` helper — rewrites the exact literal `https://claude.com/cai/oauth/authorize` to `https://claude.ai/oauth/authorize`, pass-through for every other URL. Applied in the binary extractor and the manual-override applier.
- `FALLBACK.authorizeUrl` bumped to the normalized URL so fresh-install / scan-failure users hit the correct endpoint.
- `CACHE_PATH` bumped `cc-oauth-cache-v4.json` → `cc-oauth-cache-v5.json` to invalidate caches populated with the pre-normalization URL. Same invalidation pattern as v3.19.4 (-v3 → -v4 for the 6-scope rotation).

Narrow by design — only the exact legacy URL is rewritten, so operator-supplied staging/IDP overrides pass through untouched. Tests in `test/oauth-authorize-url-normalize.mjs` (11 assertions) pin both the rewrite and the pass-through contract. `test/oauth-detector.mjs` updated to the v5 cache path and the normalized URL.

No behaviour change for users whose dario had already successfully completed an OAuth flow — their `~/.dario/credentials.json` is unchanged. Only affects new `dario login` and `dario accounts add <alias>` flows.

## [3.31.2] - 2026-04-22

### Changed — Verbose log line on 401 auth rejects (dario#97, #98)

@tetsuco reported on dario#97 that OpenClaw started returning HTTP 401 after his v3.30.5 → v3.30.13 upgrade, despite curl with the same key working fine. The 401 body `"Invalid or missing API key"` is dario's own `ERR_UNAUTH` (`src/proxy.ts:742`), and the auth code itself was unchanged across that range. What changed was #74 (v3.30.6): non-loopback binds now refuse to start without `DARIO_API_KEY`, which for the first time actually enforced auth on incoming requests. In pre-#74 setups, `--host=0.0.0.0` without a key left `apiKeyBuf` null and `authenticateRequest` unconditionally passed every request — so clients that weren't sending the header dario expects worked accidentally.

The underlying auth behaviour is correct. The diagnostic experience was not: the 401 path at `proxy.ts:769` silently rejected with no log output, so an operator hitting this had no way to tell whether the client sent no header, a wrong value, or a different header name.

- Exports `describeAuthReject(headers)` — pure function that classifies the reject shape (no header / x-api-key only / Authorization only / both). Header names only; never the provided value, since it may be a real credential the user mistyped.
- Prints a single `[dario] #N 401 rejected (DARIO_API_KEY mismatch): <reason>` line on every auth-rejected request when `verbose` / `-v` is set.

Zero behaviour change when `-v` is not set. Tests: `test/auth-reject-diagnostic.mjs` — 22 assertions covering the presence matrix, the no-leak-of-value invariant, the pre-existing `authenticateRequest` paths (including the length-shield against prefix-equal false positives), and consistency between the two functions.

## [3.31.1] - 2026-04-22

### Changed — CC 2.1.117 drift patch (dario#95)

The nightly drift watcher flagged CC v2.1.117 landed on npm one minor ahead of dario's pinned `maxTested` (v2.1.116). Captured a fresh template against v2.1.117 locally, diffed every fingerprint-sensitive axis against the v2.1.116 bake:

- **Identical:** `tool_names`, `header_order`, `body_field_order`, `anthropic_beta`, `agent_identity`, `_schemaVersion` (still 3), tool schemas.
- **Changed:** `header_values['user-agent']` moved `claude-cli/2.1.116` → `claude-cli/2.1.117` (the version string itself, expected). `system_prompt` gained a single new line at the end (an `ultrareview` skill hint added to CC's base prompt; +430 chars). No structural shifts.

Bumped `SUPPORTED_CC_RANGE.maxTested` to `2.1.117` in `src/live-fingerprint.ts` so `dario doctor` stops warning users on the latest CC. Re-baked `src/cc-template-data.json` so the bundled fallback is current. OAuth config (clientId, authorize URL, token URL, scopes) was already unchanged per the drift report.

No behaviour change for users on CC v2.1.116 or earlier. Users on v2.1.117 now see `within the tested range` from `dario doctor` instead of `newer than dario's last tested version`.

## [3.31.0] - 2026-04-21

### Added — Stability policy and contributor process formalized

- **`STABILITY.md`** — new document defining public-surface stability tiers (`@stable` / `@experimental` / `@deprecated`), deprecation cycle (minimum one minor + one major before removal, ~60–90 days), LTS branch strategy (12 months security-only backports per major), release cadence definitions, and the current API surface catalogued by tier.
- **`CONTRIBUTING.md`** — expanded with a formal review policy (merge bar), release cadence summary, semver commitments, and PR process for stability-boundary changes.

No code changes. This release is a process-formalization milestone: dario's public surface is now catalogued and its stability commitments are written down, so downstream adopters have something to plan against.

## [3.30.13] - 2026-04-21

### Added — Hermes Agent compatibility (dario#88)

@vmvarg4 reported on X that dario worked flawlessly for his OpenClaw but broke on his Hermes Agent. Investigation into [NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) surfaced two real gaps:

1. **Hermes ships ~40 tools**, 15+ of which have no CC equivalent (`browser_*`, `vision_analyze`, `image_generate`, `skill_*`, `memory`, `session_search`, `cronjob`, `send_message`, `ha_*`, `mixture_of_agents`, `delegate_task`, `execute_code`, `text_to_speech`). Dario's default-mode tool-mapping distributed them onto random CC slots — silently misrouting every Hermes-specific invocation.
2. **Hermes requests per-model max_tokens up to 128k for Opus 4.7 and 64k for Sonnet.** Dario's 32k pin silently truncated that output capacity.

Shipping two knobs that close the gap without touching every Hermes user's workflow:

- **Hermes identity detection.** `detectTextToolClient` now recognises `"You are Hermes Agent"` and `"created by Nous Research"` in the system prompt. Returns `'hermes'` which flows through the same auto-preserve-tools dispatch used for Cline/Kilo/Roo — tools pass through verbatim, Hermes's non-CC tools route correctly. Override with `--no-auto-detect` if the operator prefers the full CC fingerprint and accepts the routing cost.
- **`--max-tokens=<N|client>` flag + `DARIO_MAX_TOKENS` env.** Default (unset) pins 32000 (CC 2.1.116's wire value — behaviour unchanged). A number pins that value; `'client'` passes through whatever the client requested. Hermes users running large-output workloads on Opus should set `--max-tokens=client`. Anthropic enforces the per-model ceiling server-side, so too-high values return a clean 400 rather than silently accepting beyond-model-max.

Internal:
- `resolveMaxTokens(flag, clientBody)` — pure function exported from `src/cc-template.ts`; same shape as `resolveEffort`
- `DEFAULT_MAX_TOKENS` — constant exported for tests
- `resolveMaxTokensFlag(args, env)` — exported CLI parser, whitespace-tolerant, case-insensitive for the `"client"` literal, exits on invalid values
- `ProxyOptions.maxTokens: number | 'client'` — library consumers can set directly

Tests: `test/hermes-compat.mjs` — 31 assertions covering the Hermes identity detection (canonical + Nous-Research-only paths, prompt-wrapping survival, negative controls), `resolveMaxTokens` pin + passthrough branches (DEFAULT fallback for missing / non-numeric / zero / negative / float body values), `buildCCRequest` integration (outbound `max_tokens` matches flag), `resolveMaxTokensFlag` CLI parsing (flag precedence over env, case-insensitive `client`, whitespace), invalid-value subprocess-exit check.

README Hermes row updated with the full picture: mapped tools, auto-preserve identity anchors, `--max-tokens=client` recommendation for large-output workloads.

## [3.30.12] - 2026-04-21

### Changed — `npm test` runs through `node --test` (dario#79)

Push-back from Claude Opus 4.7's review in `reviews/`: the `npm test` chain was a single `node test/a.mjs && node test/b.mjs && …` of 34 serial invocations. First-failure exits meant you couldn't see whether a second unrelated failure also existed without fixing the first one. No unified reporter either — each file printed its own ad-hoc tally.

New: `test/all.test.mjs` — driver that uses `node:test` to wrap each existing `test/*.mjs` file as a subtest, spawning the file as a subprocess. `npm test` now runs `node --test --test-concurrency=8 test/all.test.mjs`. The 34 existing test files stay untouched — their `check(name, cond)` assertion style and `process.exit(fail === 0 ? 0 : 1)` semantics work as-is. Auto-discovery also picked up `oauth-detector.mjs`, which was silently missing from the serial chain (34 files ran before → 38 now).

What this buys:

- **Non-fatal first-failure.** Every file runs even if one errors, so CI surfaces every regression in a single run instead of one at a time.
- **Unified TAP / spec reporter.** `node --test` structured output is CI-parseable and integrates with `ts-jest`, `junit-reporter`, etc. if anyone downstream wants to pipe it.
- **Coverage gap closed.** `oauth-detector.mjs` was never being run before and is now green under the unified runner.
- **Parallelism available** via `{ concurrency: true }` on each subtest. Wall-time speedup is modest on dario's current suite (most files finish in under 500ms, subprocess startup dominates), but the primitive is there when a slow test file lands that would otherwise serialize behind every other file.

The old serial path is preserved as `npm run test:serial` for anyone who wants one-line-per-file output or is debugging a single flaky test in isolation. Zero runtime dependencies.

## [3.30.11] - 2026-04-21

### Added — Template-replay invariant tests (dario#81)

Push-back from GPT-5.3's review in `reviews/`: existing template tests assert *specific* shapes (exact system-prompt length, exact tool count, byte-level field order). Those tests need updating in lockstep with every template drift — meaning the invariants that *should* be preserved across changes were implicit, not asserted. The dario#54 empty-text-block bug ("text content blocks must be non-empty") was exactly this shape: no specific-shape test caught it because it's a structural property, not a value.

New `test/template-invariants.mjs` asserts properties that must hold **regardless of template version** across 8 scenarios (default sonnet, opus array-content, multi-turn with thinking, hybrid-tools, preserve-tools, single-text-block, JSON round-trip, haiku). **182 assertions** covering:

- Top-level required fields (`model`, `messages`, `max_tokens`, `thinking`, `context_management`, `output_config`) have the expected types and non-empty values for non-haiku; haiku's carve-out correctly skips `output_config` / `thinking` / `context_management`
- `system` array is exactly 3 text blocks, every block has a **non-empty** `text` string (the dario#54 bug class — if `text` is `undefined`, `JSON.stringify` silently drops it and Anthropic rejects)
- `system[0]` starts with `x-anthropic-billing-header:` (invariant on the billing-tag slot)
- `metadata.user_id` is a non-empty string that parses as JSON and contains `device_id`
- No text block at any depth in `messages[].content[]` carries `text === ''` or a missing `text` field
- Structural sweep: walking the outbound body finds **zero `undefined` leaves** anywhere — any undefined is a potential silently-dropped field that would serialize as an invalid wire shape

Running cost: negligible (no timers, no promises, pure synchronous assertions over the output of `buildCCRequest`). The invariants run on every `npm test`, so any future refactor that re-introduces a dario#54-shaped bug fails loud at merge instead of shipping and getting caught by a user.

## [3.30.10] - 2026-04-21

### Added — `--effort` flag (dario#87)

User-requested on X: can client-side `output_config.effort` pass through, or be set via a flag? Today dario pins `'high'` on every non-haiku request in `buildCCRequest` to match CC 2.1.116's wire default — client values were silently overwritten.

Flag + env mirror:

- `--effort=low` / `medium` / `high` / `xhigh` — pin the outbound value.
- `--effort=client` — pass through whatever the client sent in `output_config.effort`; fall back to `'high'` when the client didn't include one or sent a non-string.
- `DARIO_EFFORT=<value>` — env mirror; explicit flag wins when both are set.
- Invalid values exit non-zero at startup with the list of valid choices printed to stderr.

`--effort=high` (or unset) preserves the v3.30.x default exactly. **Non-`'high'` values may cause Anthropic's classifier to flip requests to `'overage'` billing** — CC's own wire value is a classifier axis and we don't have empirical evidence of which alternates the server currently accepts. Operators opting in should watch `-v` logs for `representative-claim` changes.

Haiku carve-out preserved: non-haiku requests get `output_config.effort`, haiku requests still skip the `output_config` block entirely regardless of flag.

Internal:
- `resolveEffort(flag, clientBody)` — pure function exported from `src/cc-template.ts`; drives the outbound value and is the single source of truth for the passthrough / fallback logic.
- `VALID_EFFORT_VALUES` — readonly array exported so third parties can enumerate the supported set.
- `resolveEffortFlag(args, env)` — exported CLI parser; case-insensitive, whitespace-tolerant; validates + exits on unknown values.

Tests: `test/effort-flag.mjs` — 37 assertions covering the valid-set shape, all pin values, the `'client'` passthrough + fallback branches, the buildCCRequest integration (outbound `output_config.effort` matches the flag), the haiku carve-out, the CLI parser (flag precedence over env, case, whitespace), and the invalid-value subprocess-exit check.

## [3.30.9] - 2026-04-21

### Changed — Bounded request queue replaces unbounded semaphore (dario#80)

Push-back from Gemini's review: the v3.30.x-and-earlier concurrency control was a 10-slot semaphore with an unbounded FIFO waiting behind it. Under high client fan-out this produced two pathological modes — unbounded waiters stacking up in process memory and no way for the operator to see or tune it, and long-tail latency where the 61st concurrent request would silently wait forever for a slot that wasn't coming any time soon. Replacement: a bounded `RequestQueue` with three knobs.

- **`src/request-queue.ts` (new, ~135 LOC, zero deps).** Pure `decideAdmit(state)` decision function separate from the class that applies it — so tests exercise every branch without timers or promises, and the admission logic is reviewable in isolation. `decideAdmit` returns `admit` / `enqueue` / `reject:queue-full`.
- **Three knobs with sane defaults.** `maxConcurrent=10` (unchanged — the same value as the old semaphore), `maxQueued=128` (new — total requests dario will hold before rejecting), `queueTimeoutMs=60000` (new — how long a queued request waits before dario returns 504).
- **Explicit HTTP errors on overload.** When the queue is full, dario returns `429` with a `rate_limit_error` body that names `queue-full`, `max-concurrent`, and `max-queued` so the operator can see exactly which knob to tune. When a queued request times out waiting for a slot, `504` with `timeout_error` + `queue-timeout` marker. Previously the request would silently queue indefinitely.
- **Flags + env mirrors.** `--max-concurrent=N` (`DARIO_MAX_CONCURRENT`), `--max-queued=N` (`DARIO_MAX_QUEUED`), `--queue-timeout=MS` (`DARIO_QUEUE_TIMEOUT_MS`). `parsePositiveIntEnv` exported from CLI for reuse by any future positive-int env mirror.
- **Tests.** `test/request-queue.mjs` — 34 assertions across decision-function branches (admit/enqueue/reject, zero-cap degenerates), the pure timeout check, the class's immediate-admit / queue-full-reject / FIFO-release-order / timeout-reject behaviours, the `parsePositiveIntEnv` parser, and the `DEFAULT_*` constants match the documented defaults.

Default behaviour is close-to-bit-identical with v3.30.8 for any client that stayed under 138 concurrent requests (10 in flight + 128 queued). Above that, the old semaphore would have grown memory with queued promises forever; the new queue returns a clear 429 instead. For operators who genuinely want the old unbounded-queue behaviour back, `--max-queued=1000000` is a legal value.

## [3.30.8] - 2026-04-21

### Added — `--no-live-capture` and `--strict-template` flags (dario#77)

Convergent push-back from Grok + GPT reviews: *"drift resilience should be opt-in-verifiable, not silently best-effort."* Today dario falls back to the bundled snapshot on live-capture failure and warns in one line; two kinds of operator need the opposite behaviour.

- **`--no-live-capture` / `DARIO_NO_LIVE_CAPTURE=1`.** Skip the background `refreshLiveFingerprintAsync()` call entirely. dario uses the bundled snapshot and will not spawn the installed Claude Code binary. For air-gapped hosts, reproducible-build CI, and deliberate template pinning. Logs a one-line "capture skipped" confirmation on startup so operators can verify the flag took effect.
- **`--strict-template` / `DARIO_STRICT_TEMPLATE=1`.** Refuse to start if the loaded template is the bundled snapshot (no live capture has ever succeeded) or if it drifts from the installed CC version. Emits a specific problem → fix message — same philosophy as `--strict-tls`: make the unsafe state require intent. First boot without a live capture prints `run \`claude --print hello\` once`, because that's the one-line way to produce the capture dario needs.

Semantics when both flags are set: dario honours `--no-live-capture` (skip capture) and `--strict-template` (fail if bundled is incompatible). In practice these compose — an air-gapped operator can enforce both a no-spawn policy and a bundled-compat guarantee on the same run.

Env mirror parser (`parseBooleanEnv`) accepts `1` / `true` / `yes` / `on` (case-insensitive, whitespace-tolerant). Exported for tests; reused by these two flags and available for any future boolean env mirror.

**`ProxyOptions.noLiveCapture`** and **`ProxyOptions.strictTemplate`** added — CLI threads both through; library consumers can set them directly. Default behaviour unchanged.

Tests: new `test/strict-template-flags.mjs` (16 assertions) exhaustively covers `parseBooleanEnv` — 8 truthy including case / whitespace variants, 8 falsy/unset. End-to-end runtime checks (exit on bundled-in-strict-mode, exit on drift-in-strict-mode, banner-printed under `--no-live-capture`) exercise through the proxy startup path under integration coverage.

## [3.30.7] - 2026-04-21

### Added — `--preserve-orchestration-tags` flag (dario#78)

Push-back from Gemini's review: dario's default orchestration-tag scrub (`<system-reminder>`, `<env>`, `<thinking>`, `<agent_persona>`, etc.) is right for most callers but *wrong* for workflows that legitimately rely on one of those tags as signal to the model — e.g., a debugging agent that explicitly forwards `<thinking>` so it can observe reasoning traces, or an evaluator that keeps `<env>` for reproducibility. Those workflows were breaking silently under dario.

New CLI flag + env mirror:

- `--preserve-orchestration-tags` (bare) → preserve **all** orchestration tags; the scrub becomes a no-op.
- `--preserve-orchestration-tags=tag1,tag2` → preserve only the listed tags; everything else in `ORCHESTRATION_TAG_NAMES` is still stripped.
- `DARIO_PRESERVE_ORCHESTRATION_TAGS=*` or `=tag1,tag2` — env mirror; explicit CLI flag wins when both are set.

Default behaviour unchanged — the flag is strict opt-in. `sanitizeMessages` now takes an optional `preserveTags: Set<string>` argument; internal callers thread the option through `ProxyOptions.preserveOrchestrationTags`. `buildOrchestrationPatterns` and `ORCHESTRATION_TAG_NAMES` are exported so third parties building on top of dario's proxy primitives can reuse the same tag list and pattern-building logic.

Tests extend `test/sanitize-messages.mjs` — 10 new assertions covering preserve-all, preserve-one-tag, undefined-equals-default, pattern-count invariants, and all six branches of `resolvePreserveOrchestrationTags` (bare flag, `=list`, `=*`, env `*`, env list, flag-wins-over-env, whitespace tolerance, empty value).

## [3.30.6] - 2026-04-21

### Changed / Added — Tier-1 review-feedback items from `reviews/`

The four frontier-LLM reviews landed in v3.30.5 each surfaced push-back; this release ships the four smallest items (dario#73, #74, #75, #76). Larger items (drift-strict flags #77, orchestration-tag opt-out #78, `node --test` migration #79, fair-use queue #80, invariant tests #81) stay open for focused follow-up.

- **`npm audit` CI gate via `npm run audit`** (dario#73). The workflow already ran `npm audit --production --audit-level=high` inline; this switches the step to the named script in `package.json` so the CLI and CI agree on exactly one gate expression and anyone tuning the audit level changes it in one place.
- **Refuse-to-start when `--host` is non-loopback and `DARIO_API_KEY` is unset** (dario#74). Previously dario warned and started anyway; operators who didn't read the banner could leave an open OAuth-subscription relay on the LAN. Now the CLI exits non-zero with a three-line explanation (problem → fix → escape-hatch). Escape hatch: `--unsafe-no-auth` for the rare "I have network controls out-of-band and accept the risk" case.
- **`POOL_HEADROOM_FLOOR` constant in `src/pool.ts`** (dario#75). The `0.02` headroom threshold appeared three times as a literal in `selectSticky`, `waitForAccount`, and `drainQueue`. Hoisted to a named constant with a doc comment next to `STICKY_TTL_MS` and `STICKY_MAX_ENTRIES` so the three routing branches agree by construction and future tuners can grep to the one place.
- **Bundled template declares `_supportedMaxTested`** (dario#76). The bundled fallback snapshot (`src/cc-template-data.json`) and the bake script (`scripts/capture-and-bake.mjs`) now record the newest CC version the snapshot was verified against. `loadBundledTemplate` probes the installed CC and warns at startup when the user's CC is newer than the snapshot was tested against. Fail-closed mode (`--strict-template`) stays in dario#77.

## [3.30.5] - 2026-04-21

### Changed — `SUPPORTED_CC_RANGE.maxTested` → 2.1.116

`src/live-fingerprint.ts` bumps `maxTested` from `2.1.114` to `2.1.116`. dario v3.30.4 re-baked the bundled template against CC 2.1.116 and the MITM check showed zero wire-shape regressions, so the constant that gates the doctor's "installed CC is within tested range" message now reflects what's actually validated. Resolves the cc-drift-watch auto-issue filed against the 2.1.114 ceiling.

## [3.30.4] - 2026-04-20

### Added — Platform-scoped tool filtering

CC v2.1.116 on Windows ships a new `PowerShell` tool alongside `Bash`; POSIX CC installs do not advertise it. The bundled template was captured on POSIX and lacked PowerShell, which meant Windows users at cold start (pre-live-capture) sent a POSIX-shaped tool set upstream — a fingerprint mismatch against what real CC on their host would declare. Conversely, baking the bundled from Windows alone would push `PowerShell` onto POSIX outbound, with the same problem in the opposite direction.

- **Bundled template re-baked from CC v2.1.116 (Windows).** Now 27 tools, `_version` → `2.1.116`, `PowerShell` included. System prompt unchanged; MCP tools scrubbed as usual.
- **Runtime platform filter.** `filterToolsForPlatform(tools, platform)` in `src/cc-template.ts` (also mirrored in `src/shim/runtime.cjs`) drops tools listed under a platform key other than the current `process.platform`. `PLATFORM_ONLY_TOOLS.win32 = {PowerShell}` for now; future platform-scoped tools are a one-line map addition.
- **Outbound matches the host.** `CC_TOOL_DEFINITIONS` (consumed by `buildCCRequest`) and the shim's `body.tools` replay both go through the filter, so the tool array Anthropic sees on a Windows host includes PowerShell and on a POSIX host does not.
- **New test suite.** `test/platform-tools.mjs` covers the win32 / linux / darwin / freebsd / openbsd / unknown branches plus empty-array and no-op passthrough. 29 assertions total, full `npm test` green.

## [3.30.3] - 2026-04-19

### Fixed — `dario#54`: Claude CLI on CC v2.1.112 → "text content blocks must be non-empty" 400

`sanitizeMessages` strips orchestration-wrapper tags (`<system-reminder>`, `<env>`, etc.) from message content text blocks in place. CC v2.1.112 splits per-reminder system-reminders into **separate** content blocks — one block per reminder. After scrubbing, each of those blocks becomes `{type:'text',text:''}`, and Anthropic rejects the request upstream with `"messages: text content blocks must be non-empty"`. Reproducer in tetsuco's body dump on #54: three empty text blocks preceding the real `hello` block.

Fix: in `sanitizeMessages`, after in-place scrubbing each block's text, drop blocks that are now `{type:'text',text:''}`. Non-text blocks (`tool_result`, `tool_use`, `image`) pass through regardless. Coverage: new `test/sanitize-messages.mjs` (11 assertions) exercises the 4-block CC v2.1.112 shape, adjacent real-text preservation, `tool_result` passthrough, all-reminder → empty-content-array transition, and non-text-block safety.

### Fixed — `dario#58`: `seven_day` billing claim showed `unknown` bucket + `n/a` overage

Anthropic is rolling out a new subscription rate-limit claim value — `seven_day` (and `seven_day_fallback`) — alongside the legacy `five_hour` / `five_hour_fallback`. Semantics are identical (subscription covered the request), only the representative-claim header string changed. Two display paths in dario hardcoded the five_hour family:

- `billingBucketFromClaim` (`src/analytics.ts`) mapped unknown claims to `'unknown'`, so the proxy log showed `billing: unknown (seven_day, …)` instead of `billing: subscription (seven_day, …)`.
- The overage-fallback in `src/proxy.ts` treated a missing `anthropic-ratelimit-unified-overage-utilization` header as `'n/a'` on everything except `five_hour[_fallback]`. For `seven_day`-claim accounts the fallback therefore reported `overage: n/a` instead of the correct `0%`.

Both sites extended to also match `seven_day` / `seven_day_fallback`. `test/analytics-billing-bucket.mjs` updated with matching assertions.

## [3.30.2] - 2026-04-19

### Added — Claude Agent SDK positioning + metadata-only drift watcher

- **README: Claude Agent SDK audience.** Adds Agent SDK users to the "Who this is for" list and to the Agent compatibility table. One-line config (`baseURL: 'http://localhost:3456'`) turns dario into an OAuth-subscription backend for any `@anthropic-ai/claude-agent-sdk` app — the SDK and CC share the same tool schema as of CC v2.1.114 / Agent SDK 0.2.x, so no translation work is needed on the agent's side.
- **`scripts/check-sdk-drift.mjs` (wired as `npm run drift:sdk`).** Metadata-only drift watcher that compares `@anthropic-ai/claude-code`, `@anthropic-ai/claude-agent-sdk`, and `@anthropic-ai/sdk` (Stainless transport) versions against dario's bundled template. Complements the heavy `check-cc-drift.mjs` (which downloads the 235MB native CC binary and scans it) — this one runs in seconds via `npm view` only, and flags `cc_version` or `x-stainless-package-version` drift as a fast pre-check suitable for high-frequency gating.

## [3.30.1] - 2026-04-19

### Changed — Drift patches for CC v2.1.114 wire shape

MITM capture of an active CC v2.1.114 client showed four fingerprint drift points in the body dario builds for Claude-subscription requests. All four are now aligned with what real CC emits.

- **`cache_control` drops `ttl: '1h'`.** CC v2.1.114 now sends `{"type":"ephemeral"}` bare on `system[1]` and `system[2]` cache markers. Dario's `buildCCRequest` and `src/shim/runtime.cjs` `rewriteBody` updated to match. The `CACHE_1H` local in `proxy.ts` is renamed to `CACHE_EPHEMERAL` and the `buildCCRequest` parameter `cache1h` is renamed to `cacheControl` — both the naming and the type (`{type: 'ephemeral'}`) now reflect that these are no longer 1h-scoped.
- **`max_tokens` lowered from 64000 to 32000.** Matches the value CC v2.1.114 sends for sonnet requests.
- **`output_config.effort` raised from `'medium'` to `'high'`.** Matches CC v2.1.114's non-haiku default.
- **`cc_entrypoint` changed from `cli` to `sdk-cli`.** CC has migrated to the Claude Agent SDK (also visible in the `x-stainless-package-version: 0.81.0` header); the billing tag now reflects that entrypoint.

Test fixtures and a few fixture-adjacent assertions in `test/hybrid-tools.mjs`, `test/client-detection.mjs`, `test/issue-29-tool-translation.mjs`, `test/live-fingerprint.mjs`, `test/proxy-body-order.mjs`, `test/shim-runtime.mjs`, and `test/tool-schema-contract.mjs` updated to the new wire shape. Full `npm test` green.

## [3.30.0] - 2026-04-19

### Removed — Sealed-sender overflow protocol and mux coordination surface

The sealed-sender RSA blind-signature primitive and the mux gateway auth lane are removed from dario. Both were landed to support [mux](https://github.com/askalf/mux) as a peer-to-peer capacity-sharing product; mux is on hold, so the code moves out of dario. Dario returns to its original scope — a focused universal LLM router — with ~1000 lines of crypto + coordination code shed from the audit surface.

- **`src/sealed-pool.ts` deleted** (~553 lines). `GroupAdmin` / `GroupMember` / `GroupLender` classes, RSA-FDH primitives, blind-signature flow, and borrow-envelope codec are gone. The code is preserved in the mux repo where a future mux revival can consume it directly.
- **`POST /v1/pool/borrow` endpoint removed from `src/proxy.ts`.** The endpoint was gated on `~/.dario/group.json` and returned 503 for users without that file, so removal is a breaking change only for runners of a mux lender daemon — a set which is currently empty given mux is on hold.
- **`MUX_COORD_SECRET` / `X-Mux-Coord-Secret` auth lane removed.** `authenticateRequest` signature simplifies to `(headers, apiKeyBuf)`. The CORS `Access-Control-Allow-Headers` list drops `x-mux-coord-secret`. Startup banner no longer mentions mux lender mode. Users who only set `DARIO_API_KEY` see no behavioural change.
- **Tests removed.** `test/sealed-pool.mjs` (375 lines, 85 assertions) and `test/mux-coord-secret.mjs` (109 lines, 16 assertions) deleted and dropped from the `npm test` script. Total test footprint: ~1,185 assertions across 32 files (was ~1,286 across 34).
- **README cleaned.** "Sealed-sender overflow protocol" section, the "share capacity with a trusted group" value paragraph, the `/v1/pool/borrow` endpoint row, and the `src/sealed-pool.ts` file-purpose row all removed. The "v4 is not a version bump" teaser banner is stripped — it pointed at roadmap work that is now on hold. Line/assertion counts updated throughout.

### Why this release

Mux (the peer-to-peer capacity-sharing product that consumed dario's sealed-sender primitive) is paused. With no active consumer of `/v1/pool/borrow`, `MUX_COORD_SECRET`, or the 550-line `sealed-pool.ts` module, the code is dead weight in dario — extra audit surface for users who will never call it, one more thing to maintain during template-drift updates, and a conceptual expansion that muddies dario's single-sentence pitch. Removing it returns dario to what the README opening says it is: a universal LLM router. If mux resumes later, the primitive can come back; for now, the mux repo carries the implementation independently and dario doesn't pay for code that has no consumer.

## [3.28.0] - 2026-04-17

### Added — Tunable session-ID lifecycle (direction #1)

Every outbound request to Anthropic carries a session identifier in the CC body's `metadata.session_id` and the `x-claude-code-session-id` header. Real Claude Code holds that id stable through a conversation and rotates when the user returns after an idle gap — roughly "one id per conversation", not per HTTP call. v3.18 rotated per request (itself a fingerprint); v3.19 hardcoded a single 15-minute idle window; v3.28 generalises that into a tunable registry so operators can shape rotation cadence, multi-client proxies stop collapsing onto one id, and always-on pipelines don't keep a single id alive indefinitely. Default behaviour (no flags, no env vars) is bit-identical to v3.27 — the old 15-minute idle window, one session across all callers, no max-age. Pool mode is unaffected: each pooled account keeps its stable `identity.sessionId` for its lifetime as before.

A subtle v3.27 inconsistency is also fixed along the way. v3.27 read the module-level `SESSION_ID` twice per request — once when building the CC body's `metadata.session_id`, once when emitting the `x-claude-code-session-id` header — with the rotation decision between those two reads. On rotation events, body and header disagreed. v3.28 resolves the outbound id once before the body build so the two always match.

- **`src/session-rotation.ts` — new pure module.** `SessionRotationConfig { idleRotateMs, jitterMs, maxAgeMs?, perClient }`, `decideSessionRotation(entry, now, cfg)` returning `keep` | `rotate-new` | `rotate-idle` | `rotate-age`, `SessionRegistry` class with LRU eviction at 1024 entries, and `resolveSessionRotationConfig(explicit, env)` with explicit > env > defaults precedence. Id generation and RNG are injected through the constructor so tests are deterministic without mocking the UUID module. Jitter is sampled once per session at creation (not per decision) so a given session has a fixed effective threshold for its lifetime — matches what a human-paced conversation looks like over many turns.
- **`src/proxy.ts` — registry replaces the hardcoded rotation block.** `SESSION_ID` / `SESSION_LAST_USED` / `SESSION_IDLE_ROTATE_MS` removed; the constructor wires `SessionRegistry` once per proxy start and uses it on every non-pool dispatch. `SESSION_ID` is retained purely as a mirror of the last-assigned single-account id so out-of-band consumers (the presence heartbeat pinging `/v1/code/sessions/$ID/client/presence`) can read the currently-active id without going through the registry. Body/header parity is enforced by resolving the id once (`preBodySessionId`) and threading it to both sides.
- **`src/cli.ts` — four new flags.** `--session-idle-rotate=MS` (default 900000), `--session-rotate-jitter=MS` (default 0), `--session-max-age=MS` (default off), `--session-per-client` (default off). All four are additive and independent; any combination is legal. Mirrored by env vars `DARIO_SESSION_IDLE_ROTATE_MS`, `DARIO_SESSION_JITTER_MS`, `DARIO_SESSION_MAX_AGE_MS`, `DARIO_SESSION_PER_CLIENT` for non-interactive deployments. Boolean env accepts `1` / `true` / `yes` / `on` (case-insensitive).

### Added — Test coverage

- **`test/session-rotation.mjs`** — new test file across 20+ sections covering: the pure `decideSessionRotation` branches (missing entry → `rotate-new`, fresh within window → `keep`, exactly at threshold → `keep` with strict `>`, past threshold → `rotate-idle`, jitter extends effective threshold, max-age triggers `rotate-age` under constant activity, idle wins over age when both trip, `maxAgeMs=0`/`undefined` both disable, negative `idleRotateMs` clamps to 0); `SessionRegistry` state transitions (first call mints + reports `rotate-new`, second call keeps, idle rotation replaces in place without growing the map, `lastUsedAt` refreshed on keep so the window slides, jitter offset is sticky for a session's lifetime, max-age rotates under constant activity, `perClient=false` collapses all `clientKey`s onto a single bucket, `perClient=true` separates by header, empty/undefined keys both fall back to `'default'`, LRU eviction honours the `maxEntries` cap, accessing a session refreshes its LRU position, `peek()` does not bump `lastUsedAt`, `clear()` empties); `resolveSessionRotationConfig` precedence (defaults match v3.27, env vars override, explicit wins over env, invalid numeric env falls through, all truthy/falsy boolean strings parsed, floats truncated via `Math.floor`).

Total test footprint grows to **32 files** with the v3.28 suite green alongside v3.27's MCP coverage.

### Why this release

Direction #1 from the "get ahead of Anthropic" roadmap — the sixth and last of the fingerprint-tightening directions. The previous five (TLS in v3.23, pacing in v3.24, stream-drain in v3.25, sub-agent in v3.26, MCP server in v3.27) each closed one axis of observable divergence from real Claude Code. Session-id lifecycle is the remaining behavioural axis visible in request metadata. The three new knobs (jitter, max-age, per-client) each correspond to a scenario where v3.27's single hardcoded 15-minute window falls short: long-running proxies holding one id across days (max-age), multi-UI fan-out collapsing distinct conversations onto a single id (per-client), and observers who can infer the exact 15-minute floor from long-run rotation cadence (jitter). Operators who are happy with v3.27's single-account behaviour don't have to touch anything — defaults are bit-identical. The v3.27 body/header rotation race is fixed as a side effect of consolidating the read: both now draw from the same `preBodySessionId` resolved once per request. The roadmap directions are complete; from here releases return to responding to issues and to upstream template drift.

## [3.27.0] - 2026-04-17

### Added — dario as MCP server (direction #4)

Claude Code, Claude Desktop, and the growing ecosystem of IDE plugins speak MCP (Model Context Protocol) — stdio-based JSON-RPC 2.0 with a small method set for exposing tools and resources to an LLM-driven session. v3.27 turns dario itself into an MCP server so any MCP client can introspect dario's state (auth, pool, backends, template / fingerprint, sub-agent install) the same way it would call any other tool. No more switching out of an MCP-aware editor to run `dario doctor` in a separate terminal — the LLM can query dario directly, in-context.

The server is strictly read-only: mutations (`dario login`, `accounts add`, `backend add`, `subagent install`, `proxy` start/stop) are not exposed. Same boundary as the CC sub-agent from v3.26 — an MCP client shouldn't be able to alter dario's persisted state just by being connected. All exposed tools take zero arguments (`inputSchema.required = []`) and return a single text block so the LLM consumer has a predictable shape to reason about.

- **`src/mcp/protocol.ts` — pure JSON-RPC 2.0 + MCP method dispatcher.** Zero-runtime-deps policy rules out `@modelcontextprotocol/sdk`; the protocol surface we need (`initialize`, `tools/list`, `tools/call`, plus notifications and the five canonical JSON-RPC error codes) is small enough to hand-roll and lock down with tests. `parseLine` / `encodeMessage` handle newline-delimited JSON framing; `handleMessage(msg, tools, serverInfo)` is pure over its inputs so the unit tests can exercise every branch without streams. Notifications (no-`id` messages) return `null` instead of a response frame per JSON-RPC spec. Handler errors are wrapped into `-32603 internal_error` responses — a buggy tool never propagates an unhandled rejection into the stdio loop.
- **`src/mcp/tools.ts` — six read-only tools wrapping existing dario subsystems.** `buildToolRegistry(data: ToolDataSources)` is a factory taking an injectable data-source bundle (fake in tests, real dynamic imports in `buildDefaultToolRegistry`) so the registry stays pure over its inputs. Tools: `doctor` (full health report — reuses `runChecks` + formats with aligned `[ OK ]` / `[WARN]` / `[FAIL]` / `[INFO]` prefixes + summary), `status` (OAuth auth state), `accounts_list` (pool accounts + expiry — never touches API keys), `backends_list` (configured OpenAI-compat backends — redacts keys completely, not even a `sk-…` prefix), `subagent_status` (sub-agent install + version-match state), `fingerprint_info` (runtime / TLS / template-source / schema version). No destructive tool names are reachable — the test suite asserts the forbidden set (`login`, `logout`, `accounts_add`, `accounts_remove`, `backend_add`, `backend_remove`, `proxy_start`, `subagent_install`, `subagent_remove`) is not exposed so a future drift accidentally shipping a mutation tool gets caught.
- **`src/mcp/server.ts` — stdio event loop.** `runMcpServer({ tools, server, stdin, stdout, stderr })` reads newline-delimited JSON from stdin with `readline` (`crlfDelay: Infinity` for Windows MCP clients), parses each line, dispatches through `handleMessage`, and writes back with a promise-wrapped back-pressure-aware `stream.write` so a slow consumer can't make us buffer unboundedly. Ordered serial processing — one message in flight at a time — keeps stdio frames deterministic and matches what tests assert on. Streams are injectable so end-to-end tests run against a `PassThrough` pair without spawning a subprocess.
- **`src/cli.ts` — `dario mcp` command.** Added to the command dispatcher alongside `subagent` and `doctor`. Redirects `console.log` / `console.info` to stderr for the lifetime of the server — MCP stdio requires that *only* protocol frames go to stdout, so any stray log from a downstream module (doctor checks, oauth probes) would corrupt the frame stream. Help text describes the six exposed tools and the read-only boundary.

### Added — Test coverage

- **`test/mcp-protocol.mjs`** — 62 new assertions across 16 sections: `parseLine` happy path (request, notification), blank-line tolerance (empty / whitespace-only return `ok=false, error=null`), parse errors (garbage, non-object top-level, `null`, wrong `jsonrpc` version, missing or non-string `method`), `successResponse` / `errorResponse` shape (id echoed, `data` passed through only when provided, `id: null` allowed for unparseable origin), `encodeMessage` newline framing + JSON round-trip, `handleMessage` for `initialize` (pinned `protocolVersion`, `capabilities.tools`, serverInfo), `tools/list` (order preserved, handler stripped from the exposed tool record), `tools/call` (happy path, missing arguments defaulted to `{}`, non-object arguments coerced to `{}`), error branches (`-32601` unknown method, `-32602` missing name, `-32601` unknown tool, `-32603` handler throw wrapped instead of propagating), and notifications (`null` return, including unknown notification method names).
- **`test/mcp-tools.mjs`** — 81 new assertions across 18 sections: registry shape (exactly six tools, forbidden mutation names absent, every tool has a description + object-typed schema with zero required args), `doctor` formatter (all four status prefixes render, label padding holds, summary reports counts, empty list handled gracefully), `status` for all three auth states (authenticated, no-credentials with login hint, expired-but-refreshable), `accounts_list` for empty pool / single-account / 2+-account (singular vs plural, expired marker, pool-mode hint only when actually in single-account mode), `backends_list` with key-redaction assertions (`sk-` prefix absent, `apiKey` label absent — defense-in-depth against a future data-source accidentally leaking the secret), `subagent_status` for all four computed states (not-installed + CC-missing, installed + current, installed + stale with re-install hint, not-installed + CC-present with install hint), `fingerprint_info` for Bun-match / Node-diverged / null-schema rendering.
- **`test/mcp-e2e.mjs`** — 25 new assertions across 6 sections exercising the stdio event loop against a `PassThrough` pair: full handshake flow (`initialize` → `notifications/initialized` [no response] → `tools/list` → `tools/call` → EOF — exactly 3 frames emitted, correct ids, correct order), parse-error recovery (malformed line emits `-32700` with `id: null`, next valid request still served), framing noise tolerance (blank lines + CRLF silent, producing zero extra frames), handler-throw recovery (`-32603` emitted, subsequent request still served — server doesn't die on a bad tool), unknown-method handling (`-32601` then continue), clean shutdown (EOF on stdin resolves `runMcpServer` within 1s).

Total test footprint: **1151 assertions across 31 files** (was 983). Full `npm test` green.

### Why this release

Direction #4 from the "get ahead of Anthropic" roadmap. The v3.26 sub-agent put dario at CC's fingertips inside a single CC session; v3.27 broadens that reach to every MCP client — Claude Desktop, Cursor, Zed, any future MCP-aware editor — without dario needing to know about any of them specifically. The design decisions that fell out of the zero-runtime-deps constraint ended up being wins on their own: hand-rolling the JSON-RPC dispatcher kept the surface small (three methods, five error codes), the pure `handleMessage` split made every branch testable without streams, and the injectable `PassThrough` streams let the e2e test stay in-process. Read-only scope is the other deliberate choice: exposing mutations to any connected MCP client would mean every tool the user connects could, say, add a backend without the user noticing. Read-only tools are strictly additive — an MCP client can *observe* dario, but changing dario's state stays a CLI action the user types with intent. Future directions from the roadmap — #1 (session-ID rotation on the interactive side) and the remaining fingerprint axes — can land on top without re-opening this scope.

## [3.26.0] - 2026-04-17

### Added — Claude Code sub-agent hook (direction #2)

Claude Code reads sub-agent definitions from `~/.claude/agents/*.md` — each one is a tool-scoped prompt context that CC can delegate work into via the Task tool (or that the user can invoke directly with "use the X sub-agent to…"). v3.26 registers a first-party `dario` sub-agent so CC has a named handle for running dario diagnostics and template-refresh operations inside an ongoing CC session — no more context-switching out to a terminal when you hit a `[WARN]` row or suspect template drift.

The sub-agent is tool-scoped to `Bash, Read` and its prompt forbids destructive operations (credential mutation, account pool changes, backend config changes) without explicit user confirmation. `dario proxy` is also explicitly off-limits from inside the sub-agent (it would block the parent CC session). The boundary is intentional: CC can ask dario to *report*, not to *change state*.

- **`src/subagent.ts` — install/remove/status lifecycle.** `buildSubagentFile(version)` returns the full markdown body (pure, pinned by tests — changing the content is a visible diff). `computeSubagentStatus` is pure over `(fileExists, fileBody, currentVersion)` and distinguishes four states: not-installed-and-CC-missing (`agentsDirExists: false`), not-installed-but-CC-present, installed-and-current, installed-but-stale (the on-disk `<!-- dario-sub-agent-version: X -->` marker doesn't match the running dario). `installSubagent` auto-creates `~/.claude/agents/` when absent, returns `created` / `updated` / `unchanged` so the CLI can log accurately, and never overwrites unrelated sub-agent files in the same directory. `removeSubagent` is idempotent and deliberately does not remove the parent `agents/` directory (other sub-agents may coexist).
- **`src/cli.ts` — `dario subagent install | remove | status`.** Three subcommands matching the `dario accounts` / `dario backend` pattern. `status` is the default when the verb is omitted. Unknown verbs print a short usage block and exit 1.
- **`src/doctor.ts` — new "Sub-agent" check.** Between the Backends and Home rows. Reports `info` when CC isn't installed (no `~/.claude/agents/` to write into), `info` when installed-but-sub-agent-missing (with the install command inline), `warn` when installed-but-stale (with the refresh command inline), and `ok` when installed and current.
- **`src/cli.ts` — help text.** Three new lines under the command list pointing at `install` / `remove` / `status`.

### Added — Test coverage

- **`test/subagent.mjs`** — 48 new assertions across 7 sections. Pure-helper coverage: `buildSubagentFile` pinned structure (frontmatter delimiter, name field, description field, tool restriction line, version marker embedding, safe-op mentions, destructive-op warnings), determinism (same version → byte-identical; differing version → only the marker changes). `computeSubagentStatus` branches: file absent (with CC dir present and absent), file present with matching marker, file present with mismatched marker (installed-but-stale), file present without any marker (user-hand-edited). Filesystem round-trip against an isolated temp HOME: pre-install status, install creates the directory + file, on-disk content matches `buildSubagentFile(r.version)`, post-install status reports installed+current, re-install with no change reports `unchanged`, stale-file install reports `updated`, remove reports `removed=true` then `removed=false` (idempotent), agents dir persists after remove (other sub-agents untouched). Dedicated "populated agents dir" section verifies `install` doesn't clobber an unrelated sub-agent and `remove` only unlinks `dario.md`.

Total test footprint: **983 assertions across 28 files** (was 935). Full `npm test` green.

### Why this release

Direction #2 from the "get ahead of Anthropic" roadmap. The original framing was "funnel consumer traffic through CC session" — a maximal-fidelity vision where third-party consumers would route through a running CC's own session, inheriting its TLS stack, headers, and billing classification. That shape needs infrastructure that doesn't fit a single release (CC-as-a-subprocess, request multiplexing, billing attribution). v3.26 ships the tighter, more-immediately-useful slice: a CC-side handle that makes dario's existing diagnostics and refresh commands first-class CC operations. The maximal vision is not ruled out — `src/subagent.ts`'s `buildSubagentFile` is the extension point, and the prompt can grow richer (e.g., add a "refresh-template" action that runs the capture pipeline directly) without changing the install/remove/status mechanics. For now, the value proposition is pragmatic: `/use dario` inside CC beats `Ctrl+Z → dario doctor → fg` every time.

## [3.25.0] - 2026-04-17

### Added — Stream-consumption replay (direction #5)

Native Claude Code, when it streams a response from `/v1/messages`, reads the SSE to its final event before closing the socket — even when the consumer logically already has enough (e.g., it saw the tool-use block it was waiting for). Third-party consumers routed through dario's proxy often abort mid-stream. Through v3.24, dario forwarded that abort upstream by triggering `upstreamAbort.abort()` from `req.on('close')`. Clean for billing, but "connection closed mid-stream" vs CC's "connection read to EOF" is visible on Anthropic's side. v3.25 adds an opt-in knob to replay CC's consumption pattern regardless of the real consumer's shape.

- **`src/stream-drain.ts` — `decideOnClientClose` + `resolveDrainOnClose`.** Pure decision function: `(writableEnded, upstreamAborted, drainOnClose) → 'abort' | 'drain' | 'noop'`. Three branches captured explicitly so the truth table is enumerable and testable. `'noop'` covers the normal-teardown and already-aborted cases (no double-abort, no draining a finished response); `'abort'` is the pre-v3.25 default; `'drain'` is the new mode. `resolveDrainOnClose` accepts an explicit boolean override and falls through to `DARIO_DRAIN_ON_CLOSE` env (truthy set: `'1' | 'true' | 'yes'`, case-insensitive — not JS-truthy, because `'0'` shouldn't enable).
- **`src/proxy.ts` — `onClientClose` delegates to the decision function.** The existing inline `if (!res.writableEnded && !upstreamAbort.signal.aborted) { abort }` is replaced with `decideOnClientClose(...)`. When the result is `'drain'`, the handler sets a per-request `clientDisconnected` flag instead of aborting. The 5-minute `UPSTREAM_TIMEOUT_MS` abort still fires as a hard ceiling — drain mode doesn't let a hung upstream linger forever.
- **`src/proxy.ts` — gated writes in the streaming path.** A single `writeToClient(chunk)` helper inside the `if (isStream && upstream.body)` block short-circuits `res.write(...)` once `clientDisconnected` is true. The read loop keeps consuming the upstream SSE; the stateful transformers (analytics accumulator, `createStreamingReverseMapper` tool-use buffering, OpenAI stream translator) keep running so usage numbers are complete rather than truncated on disconnect. Every `res.write(...)` call in the streaming branch (SSE-overflow error payload, `[DONE]` sentinel, OpenAI-translated lines, streamMapper output, passthrough, buffer-flush, streamMapper tail) funnels through `writeToClient` — no exceptions.
- **`src/cli.ts` — `--drain-on-close` flag + `DARIO_DRAIN_ON_CLOSE=1` env.** Opt-in. Default is off: keep the v3.24 behavior (mid-stream client disconnect aborts upstream) so existing users don't silently start paying for generation their consumers aren't reading. Help text includes a note that the flag trades tokens (response is fully generated even if nobody reads it) for fingerprint fidelity, bounded by the 5-minute upstream timeout.

### Added — Test coverage

- **`test/stream-drain.mjs`** — 30 new assertions across 7 sections: `decideOnClientClose` already-ended paths (noop regardless of drain), already-aborted paths (noop regardless of drain), drain=false default-abort branch, drain=true → drain branch, and a full 2×2×2 truth-table sweep of the 8 input combinations so any future refactor that flips a branch gets caught. `resolveDrainOnClose` coverage: explicit boolean wins over env, truthy env values (`'1' | 'true' | 'yes'`, case-insensitive), falsy-by-default behavior (including `'banana'`, `'2'`, empty string, unset — only the allowlisted truthy strings enable drain).

Total test footprint: **935 assertions across 27 files** (was 905). Full `npm test` green.

### Why this release

Direction #5 from the "get ahead of Anthropic" roadmap. The v3.22 body-order replay and v3.23 TLS-fingerprint surfacing both closed wire-level axes; v3.24 attacked the inter-request rhythm. Stream-consumption shape is the next axis — a statistical property of how the proxy interacts with SSE that's independent of the bytes it sends. Making it default-on would silently cost users tokens; making it opt-in and documented respects users on metered accounts while giving subscription-only users a tighter fingerprint without a code change. The separation between "abort" and "drain" as named actions (vs a boolean) makes the intent explicit in the proxy code and lets future modes (e.g., "partial drain up to next `message_stop`" for finer-grained trade-offs) slot in without rewriting the call sites.

## [3.24.0] - 2026-04-17

### Added — Behavioral smoothing (direction #6)

Real Claude Code traffic has a human-shaped rhythm between requests: sub-second during a tool-loop burst, multi-second while the user is typing, occasionally idle for minutes. A proxy that fires back-to-back at a perfect 500ms floor stands out against that rhythm over a statistically meaningful sample — the floor itself becomes visible in the long-run minimum of inter-arrival times. v3.24 replaces the hardcoded-500ms rate governor with a configurable floor plus optional uniform jitter, and lifts the config out of an env-only knob into first-class CLI flags.

- **`src/pacing.ts` — `computePacingDelay` + `resolvePacingConfig`.** Pure delay calculator: given `(now, lastRequestTime, {minGapMs, jitterMs})`, returns how many ms to sleep before the next upstream fetch. Effective gap per request is `minGap + U(0, jitter)` where the RNG is injectable so tests are deterministic. The first request in a session (`lastRequestTime === 0`) is never paced — the purpose is smoothing the *gap between* requests, not delaying the first connect. Negative config values are clamped to 0 (lenient — a typoed env var shouldn't fail-loud). `resolvePacingConfig` applies precedence `explicit arg > DARIO_PACE_*_MS > legacy DARIO_MIN_INTERVAL_MS > defaults` so no existing setup regresses and invalid env strings fall through to the next source.
- **`src/proxy.ts` — rate governor switched to the pure calc.** The inline `if (elapsed < 500) setTimeout(remainder)` block that lived at the top of the dispatch loop now delegates to `computePacingDelay`. Defaults (minGap=500, jitter=0) are identical to v3.23 behavior on the wire — opting in to jitter is the whole new surface. `-v` logs the resolved pacing config at startup so operators can confirm what's active.
- **`src/cli.ts` — `--pace-min=MS` and `--pace-jitter=MS` flags.** Parsed into non-negative integers with a shared `parsePositiveIntFlag` helper that fails-loud on invalid values (typos on the CLI should fail, unlike typos in env — CLI is a direct user action). Wired through `ProxyOptions.pacingMinMs` / `pacingJitterMs` the same way `--strict-tls` was wired in v3.23. Help text adds both entries below `--strict-tls`.

Session-ID rotation is unchanged from v3.19 (15-minute idle threshold, per-conversation in pool mode). The existing heuristic already tracks CC's observed behavior closely; revisiting it in the same release would have muddied the blast radius.

### Added — Test coverage

- **`test/pacing.mjs`** — 32 new assertions across 12 sections: `computePacingDelay` correctness (first-request passthrough, elapsed-exceeds-gap, insufficient-elapsed, deterministic-jitter with injectable RNG, jitter=0 short-circuits the RNG call on the hot path, negative config clamped, default RNG produces an in-range result); `resolvePacingConfig` precedence (defaults, explicit > env > legacy env > defaults, legacy `DARIO_MIN_INTERVAL_MS` still honored, new `DARIO_PACE_MIN_MS` wins over legacy, invalid/empty strings fall through, explicit 0 is valid — distinct from "unset" — and number-typed CLI args pass through alongside string-typed env args).

Total test footprint: **905 assertions across 26 files** (was 873). Full `npm test` green.

### Why this release

Direction #6 from the "get ahead of Anthropic" roadmap. The 500ms floor that has lived in the proxy since the first public release did one job well (flood prevention) but carried the accidental second property of being a fingerprint axis: over thousands of requests, the minimum inter-arrival time trends to exactly 500ms. Any heuristic looking at the distribution shape — not just the mean — sees that clean boundary. Jitter breaks the boundary; raising `--pace-min` above the default lets operators choose a rhythm closer to their actual session pattern. This is deliberately not a distribution replay (human inter-arrival is log-normal, not uniform-on-an-interval) — that's a possible future tighten, but uniform jitter is dramatically better than no jitter and ships cleanly without statistical assumptions. The scope is kept tight so #5 (stream-consumption replay) and #2 (sub-agent hook) can land as separate, independently reviewable releases.

## [3.23.0] - 2026-04-17

### Added — Runtime / TLS-fingerprint axis visibility (direction #3)

Proxy mode terminates TLS to `api.anthropic.com` from dario's own process, which means the ClientHello Anthropic sees is whichever runtime dario is on. Claude Code is a Bun-compiled binary, so its ClientHello is Bun's BoringSSL shape (distinct JA3/JA4 hash). Dario already auto-relaunches under Bun when Bun is on `PATH` — but when Bun isn't installed, that relaunch is a silent no-op and proxy mode quietly emits Node's OpenSSL ClientHello with no indication to the operator. v3.23 closes that blind spot: the runtime mismatch is now a first-class check with an opt-in hard guardrail.

- **`src/runtime-fingerprint.ts` — `classifyRuntimeFingerprint` + `detectRuntimeFingerprint`.** Pure classifier over three inputs (`runningUnderBun`, `availableBunVersion`, `env`) so tests can exercise every combination without touching the real environment. Distinguishes three states: `bun-match` (ok — TLS matches CC), `bun-bypassed` (Node, Bun on PATH, auto-relaunch didn't fire — usually because `DARIO_NO_BUN` is set or the auto-relaunch was suppressed), and `node-only` (Node, Bun not installed — the silent mismatch case). Each state carries a human-readable `detail` + an actionable `hint`. `probeBunVersion` wraps `execFileSync('bun', ['--version'])` with a 3s timeout and output sanity checks so an unrelated `bun` binary can't poison detection.
- **`src/doctor.ts` — new "Runtime / TLS" check.** Reports the classification between the Platform and CC-binary rows. `ok` on bun-match, `warn` otherwise with the hint inlined. Users running `dario doctor` now see the TLS axis the same way they see OAuth, pool, template drift, etc.
- **`src/proxy.ts` — startup banner.** When `startProxy` boots under anything other than bun-match, the classification prints to stderr alongside the existing template / drift / compat warnings. Silence for known-fine environments with `DARIO_QUIET_TLS=1`.
- **`src/proxy.ts` — `--strict-tls` flag.** Opt-in hard guardrail: refuses to start proxy mode when the classification isn't `bun-match`. For operators who want certainty that the JA3 their proxy presents to Anthropic matches Claude Code's. Omit the flag to keep the existing permissive behavior (warn-and-continue).

### Added — Test coverage

- **`test/runtime-fingerprint.mjs`** — 31 new assertions across 7 sections: bun-match with a version, bun-match without a version (runtime identification matters, not the version string), node-with-Bun → bun-bypassed (bypass reason defaults to `unknown`), `DARIO_NO_BUN` set → bypass reason = `DARIO_NO_BUN` + hint targets the env var, node-without-Bun → node-only (hint targets the Bun install URL and shim as the alternative, detail mentions JA3 divergence), env-not-mutated invariant (classifier is pure over its input), `DARIO_NO_BUN` set but Bun not installed still classifies as node-only (the env var is not a bypass when there's nothing to bypass).

Total test footprint: **873 assertions across 25 files** (was 842). Full `npm test` green.

### Why this release

Direction #3 from the "get ahead of Anthropic" roadmap. Shim mode runs inside CC's own process, so its TLS stack is CC's by construction — no gap. Proxy mode is the divergent case, and the divergence was invisible to operators prior to v3.23. Making it visible doesn't *close* the gap (that needs a lower-level ClientHello rewrite, held back by the zero-runtime-deps policy), but it turns the silent axis into one operators can see and decide to act on. `--strict-tls` gives users who care an all-or-nothing knob; the default permissive behavior keeps backward compatibility. Directions #6 (behavioral smoothing) and #5 (streaming-consumption telemetry) follow in subsequent releases.

## [3.22.0] - 2026-04-17

### Added — Request body field order replay (fingerprint-tightening)

Every top-level key in the outbound `/v1/messages` body is a potential fingerprint: JSON is semantically unordered as a type but the wire serialization IS ordered, and two bodies with the same fields in different order produce different bytes. Up through v3.21 dario tried to match CC's order by hand — `buildCCRequest` in `src/cc-template.ts` built the object literal with `model, messages, system, tools, metadata, max_tokens, thinking, context_management, output_config, stream` and a comment saying "matches CC v2.1.104 exactly." That comment is the problem: every time CC reshuffles the order or adds a field (like `output_config` did silently), dario's hardcoded order lags until someone notices and ships a point release. v3.22 replaces the hand-maintained order with one captured from the live binary.

- **`src/live-fingerprint.ts` — `body_field_order` field on `TemplateData` (schema v3).** The live-capture extractor now runs `Object.keys(captured.body)` on the parsed request body and stores the result. Because V8 preserves insertion order for string keys (ES2015+) and the capture reads from JSON that was already parsed in order, the resulting array is a faithful record of CC's wire order. `CURRENT_SCHEMA_VERSION` bumps from 2 → 3; pre-v3 caches (`~/.dario/cc-template.live.json`) are rejected at load time by the existing `_schemaVersion !== CURRENT_SCHEMA_VERSION` check and the next background refresh writes a fresh one — no migration, no quarantine (schema-mismatch is an expected version-transition state).
- **`src/cc-template.ts` — `orderBodyForOutbound(body, overrideOrder?)`.** Reorders a built body to match a captured order. Mirrors `orderHeadersForOutbound`'s contract with one intentional difference: keys are case-sensitive (JSON keys are case-sensitive, unlike HTTP headers), and the return is a plain `Record` instead of an array of pairs — `JSON.stringify` walks string keys in insertion order so the record form is sufficient to reach the wire ordered. Missing captured names are skipped (never emitted as `undefined`), duplicates are deduped (first wins), and caller-supplied extras are appended at the tail in insertion order so a future Anthropic-added field isn't silently dropped by a stale capture.
- **`src/cc-template.ts` — `buildCCRequest` applies the replay.** The hardcoded object-literal build is kept as a deterministic fallback; `orderBodyForOutbound(ccRequest)` runs just before the function returns, so when the template has `body_field_order` the outbound key sequence matches the captured order exactly. When `body_field_order` is undefined (pre-v3.22 bundle or live cache miss), the passthrough path returns the input reference-equal — no behavior change, no overhead.
- **Re-captured `src/cc-template-data.json` against CC v2.1.112.** The baked fallback now carries `body_field_order: ["model", "messages", "system", "tools", "metadata", "max_tokens", "thinking", "context_management", "output_config", "stream"]`, which happens to match the hardcoded build order (v2.1.112 hasn't reshuffled), so this release is a no-op on the wire for existing installs — the value is in the mechanism, not the data.

### Added — Test coverage

- **`test/proxy-body-order.mjs`** — 29 new assertions across 9 sections: empty-order reference-equal passthrough, captured-order preservation with `Object.keys` + `JSON.stringify` walk verification, case-sensitive matching (unlike headers — `Model` and `model` are distinct), extras-at-tail with insertion-order preservation, absent-captured-name skipping (never synthesized as `undefined`), duplicate-name dedup, empty-caller-record edge, falsy-value preservation (`0`, `false`, `''`, `null` must not be stripped by a naive truthiness check), and idempotence (`reorder(reorder(x))` is byte-identical to `reorder(x)`).
- **`test/live-fingerprint.mjs` §"Schema v3"** — 2 new assertions + 1 updated: `_schemaVersion === 3` (was `=== 2`), `body_field_order` is an array, `body_field_order` captures the top-level keys in the caller-supplied insertion order. The prior schema-v2 section heading retitled to schema-v3 inline.

Total test footprint: **842 assertions across 24 files** (was 811). Net +31: +29 from `test/proxy-body-order.mjs`, +2 from `test/live-fingerprint.mjs`. Full `npm test` green.

### Why this release

The deferred v3.13 roadmap item (comment at `src/live-fingerprint.ts:72-79`) called out request body field order as a known fingerprint axis that was still on "hope CC doesn't change it" footing. v3.22 closes that loop: the order is now a captured-and-replayed property rather than a hand-maintained constant, the drift watcher's existing `template.version` check catches order drift as a byproduct of the version bump, and future CC releases that add or reshuffle a top-level field (the most recent precedent: `output_config` added somewhere in the v2.1.10x series) get picked up by the next live refresh without a dario release. Part of the broader "get ahead of Anthropic" push that started with v3.19's `header_order` capture.

## [3.21.0] - 2026-04-17

### Added — Baked template scrubber + re-capture (dario#45)

The bundled `src/cc-template-data.json` is consumed by every brand-new dario install on its very first proxy request, before the background live capture has had a chance to refresh the cache. Whatever sits in that file reaches Anthropic on that first request — which matters because the prior bake carried capture-host paths (`masterm1nd`, `DOCK`, `C--Users-masterm1nd-DOCK-Desktop-recover-dario`) baked into its system prompt. Separate from the privacy issue, user-path contamination is fingerprint-unsafe: every fresh install's first-request fingerprint briefly contained that path, which is a weak-but-real signal the request didn't originate on the user's own machine.

- **`src/scrub-template.ts` — `scrubTemplate(data)`** — strips host-identifying data from a captured `TemplateData` before baking. Removes the top-level sections CC populates with per-session context (`# Environment`, `# auto memory`, `# claudeMd`, `# userEmail`, `# currentDate`, `# gitStatus`), replaces any residual user-dir paths with a `user` placeholder (`C:\Users\<name>\…`, `/Users/<name>/…`, `/home/<name>/…`, and CC's flattened `C--Users-<name>-<segments>` convention used under `~/.claude/projects`), and drops any tool whose name begins with `mcp__` (those are the capturing user's MCP server tools, not CC-canonical). Preserves every fingerprint-sensitive field verbatim: `header_order`, `header_values`, `anthropic_beta`, `tools[].name`, `tools[].input_schema` structure. Idempotent.
- **`scripts/capture-and-bake.mjs`** — one-shot maintainer script: capture the user's own `claude` binary against a loopback MITM (same pipeline as `refreshLiveFingerprintAsync`), apply `scrubTemplate`, verify `findUserPathHits` returns 0 on the serialized result, write to `src/cc-template-data.json`. Fails loud on timeout, capture null, or residual user paths.
- **Re-captured `src/cc-template-data.json` against CC v2.1.112.** Schema bumped from v1 → v2 so the baked fallback now ships `header_order` (23 entries), `header_values` (15 static keys), and `anthropic_beta` (7 flags) — previously only the live cache populated these. System prompt trimmed from 25,204 → 12,049 chars (host-context sections removed); tool list: 25 → 26 (`PushNotification` added upstream, 6 `mcp__*` stripped by scrub).
- **`scripts/check-cc-drift.mjs` — scrub verification.** Two new categories: `template.user_paths` (high) fires if the baked file contains any `findUserPathHits` match; `template.mcp_tools` (high) fires if any `mcp__*` tool name slipped through. The nightly drift watcher now guards against regression in both dimensions alongside the existing OAuth / compat-range / tool-removed checks.
- **`test/proxy-header-order.mjs`** — updated the "passthrough unchanged" assertion. Pre-v3.21, calling `orderHeadersForOutbound(headers, undefined)` fell back to the baked template's (undefined) `header_order` and returned the input record reference-equal; post-v3.21 the baked template ships `header_order`, so the hermetic form passes `[]` explicitly.

### Added — Test coverage

- **`test/scrub-template.mjs`** — 48 new assertions across 11 sections: Windows / macOS / Linux user-path replacement, CC flattened-path collapse, prose/non-match preservation, full section removal (`# auto memory`, `# Environment`, `# userEmail`, `# currentDate`), `mcp__*` filter with `tool_names` mirroring, tool-description + `input_schema` string scrubbing with structure preservation, fingerprint-sensitive field preservation (`_version`, `_captured`, `_schemaVersion`, `header_order`, `header_values`, `anthropic_beta`), input-not-mutated guard, `scrub(scrub(x)) === scrub(x)` idempotence, and `findUserPathHits` detector positives + placeholder-accepted negatives.

Total test footprint: **811 assertions across 23 files** (was 764). Net +47: +48 from `test/scrub-template.mjs`, −1 from `test/proxy-header-order.mjs` (the `undefined` reference-equal assertion retired — see above). Full `npm test` green.

### Why this release

v3.19.5 deferred this re-capture precisely because a naive bake would have perpetuated the pollution — the scrub pipeline is the prerequisite. With scrub in place, the bake is safe to run on any maintainer machine: the capture goes through the MITM path, the scrub strips the host context, the drift watcher verifies the result, and the nightly `cc-drift-watch` workflow will auto-close dario#44 on its next run now that `template.version` matches `ccVersion` again. Every new dario install's first request now sees a clean, canonical CC prompt instead of the prior maintainer's git log.

## [3.20.1] - 2026-04-17

### Added — `--no-auto-detect` opt-out for text-tool-client auto-preserve (dario#40)

v3.19.3 shipped auto-detection that flips dario into preserve-tools mode when the incoming system prompt looks like Cline / Kilo Code / Roo Code, because the alternative (CC tools in the outbound `tools` array + the client's XML protocol in the system prompt) makes the model emit `<function_calls><invoke>` that those clients can't parse. Auto-preserve fixes the edit-fail symptom but changes one field of the outbound fingerprint (the `tools` array), and @ringge raised a fair concern: operators using dario specifically for stealth/fingerprint reasons may prefer to *keep* the CC fingerprint intact and pick `--preserve-tools` per session when they need it, rather than having dario auto-flip based on a heuristic.

- **`src/cli.ts` — `--no-auto-detect`** (alias `--no-auto-preserve`). When set on `dario proxy`, the text-tool-client detector is short-circuited: `detectTextToolClient()` isn't called, `detectedClient` is always `undefined`, `effectivePreserveTools` is whatever the operator explicitly chose. Explicit `--preserve-tools` still wins (explicit operator choice outranks everything); `--hybrid-tools` is unaffected (already outranked the detector).
- **`src/cc-template.ts` — `buildCCRequest` opts extended with `noAutoDetect?: boolean`.** The detector call is gated on `!opts.noAutoDetect`. When the flag is set on a Cline/Kilo/Roo prompt, the outbound `tools` array becomes the CC canonical set (not the client's schema), which is what the operator asked for — the trade-off is that text-tool clients will see `<function_calls><invoke>` in the model output and their parsers will reject edits. Users opt into that trade-off consciously.
- **`src/proxy.ts` — `StartProxyOptions.noAutoDetect`** threaded from CLI → proxy → `buildCCRequest`.
- **Help text** — `--no-auto-detect` documented under Proxy options with the trade-off spelled out inline.

### Added — Test coverage

- **`test/client-detection.mjs` §9** — 6 new assertions: detector skipped when `noAutoDetect: true` fires on a Cline prompt, outbound tools land on CC canonical (tool name no longer `execute_command`), `noAutoDetect` + explicit `preserveTools` → preserved (explicit wins), `noAutoDetect` on a plain (undetected) client is a no-op regression guard.

Total test footprint: **764 assertions across 22 files** (was 758). Full `npm test` green.

### Why this release

dario#40's fingerprint concern deserves an explicit operator escape hatch, not just "pick `--hybrid-tools` instead" (hybrid has its own session-injection semantics you may not want). `--no-auto-detect` is the narrow, purpose-built flag: disable only the heuristic, keep every other v3.19.3 behavior. Default is unchanged — auto-detect still fires out of the box, because that's still the right default for users who haven't thought about fingerprint trade-offs.

## [3.20.0] - 2026-04-17

### Added — Manual / headless OAuth flow (`dario login --manual`, dario#43)

dario's OAuth flow binds a local HTTP callback on the dario host (`http://localhost:${port}/callback`) and redirects the browser back to it after consent. That works for desktop installs but breaks in two common setups: **containers** (dario in a container, browser on the host — redirect lands on the wrong host) and **headless / SSH** installs (dario on a remote box with no browser, user has a browser on their laptop). Surfaced by @adubkov in dario#28 (docker-compose with `--host=0.0.0.0 --port=30000`); previous workaround was running `dario login` on a desktop and rsync'ing `~/.dario/` onto the headless box.

- **`dario login --manual`** (alias `--headless`) — mirrors Claude Code's own `claude setup-token` flow. Sends `code=true` + `redirect_uri=https://platform.claude.com/oauth/code/callback` on the authorize URL, so Anthropic renders the authorization code on a copy-paste success page instead of redirecting. dario reads the pasted code from stdin, verifies state (when present; Anthropic's success page returns `code#state`), and exchanges it against the token endpoint with the same PKCE `code_verifier`. Browser and dario can run on different hosts, different networks, or across an SSH jump.
- **Heuristic hint before the auto flow.** When `--manual` isn't set but `detectHeadlessEnvironment()` fires — `SSH_CLIENT` / `SSH_TTY` / `SSH_CONNECTION` env vars, `/.dockerenv` present, or `/proc/1/cgroup` matches `docker|containerd|lxc|kubepods` — `dario login` prints a one-liner suggesting `--manual` before starting the auto flow. No auto-pivot: false positives are more annoying than false negatives; the user can always ignore the hint if their specific setup happens to forward the redirect.
- **Hint on auto-flow bind failure.** When `startAutoOAuthFlow` rejects with `Failed to start OAuth callback server` / `EADDRINUSE` / `timed out`, the error output now includes `Hint: try dario login --manual for headless / container setups.`
- **Help text updated.** `dario login [--manual]` with a one-sentence explanation of when to use it.

Security posture unchanged from the auto flow: PKCE + `client_id` + single-use code + server-side code expiry. State is verified when the pasted input includes it; bare-code pastes (some browsers / copy UIs strip the `#fragment`) still exchange because state isn't load-bearing for the token endpoint (it's CSRF protection for a redirect we don't have in the manual path — the user is pasting their own code, not being redirected anywhere dario controls).

### Added — Test coverage

- **`test/manual-oauth-flow.mjs`** — 30 new assertions: authorize-URL shape (9 params including `code=true` and `MANUAL_REDIRECT_URI`), regression guard that manual flow doesn't re-request the `org:create_api_key` scope Anthropic rejected in dario#42, paste parser across `code#state` / bare / whitespace / empty / leading-# / multi-# inputs, SSH env-var detection (`SSH_CLIENT`, `SSH_TTY`, `SSH_CONNECTION`) with save/restore, and a negative/positive branch for the container cgroup check (CI runs containerized; test accepts either the null or the legitimate `container detected` branch).

Total test footprint: **758 assertions across 22 files** (was 728). Full `npm test` green.

### Why this release

Containers and SSH installs were the last common setup dario couldn't unblock without friction. The "rsync `~/.dario/` from a desktop" workaround worked but required users to have *two* machines with dario installed, which is backwards for a tool whose value prop is "run it on the box that needs the API proxy." The manual flow is the same PKCE handshake Anthropic already supports for CC's own headless login — dario just wasn't surfacing it. No behavior change for desktop users: the auto flow is still the default and the heuristic hint is silent on machines that aren't SSH-ing or containerized.

## [3.19.5] - 2026-04-17

### Changed — `SUPPORTED_CC_RANGE.maxTested` bumped to `2.1.112` (dario#44)

Nightly CC-drift watcher (shipped earlier today) flagged `@anthropic-ai/claude-code@2.1.112` as beyond dario's pinned `maxTested: '2.1.104'`, surfacing as a `[WARN] CC compat` line in `dario doctor` / `dario proxy` for users on current CC. tetsuco's v3.19.4 confirmation on dario#42 showed the same WARN against their real 2.1.112 install — the proxy still started and OAuth refreshed cleanly, so this is a soft-warn cleanup, not a fix for broken behavior.

- **`src/live-fingerprint.ts` — `SUPPORTED_CC_RANGE.maxTested: '2.1.104' → '2.1.112'`.** 2.1.112 is the version tetsuco exercised end-to-end (login → proxy start → fingerprint refresh) on dario#42, so it's the right floor to call "tested" from. The `min: '1.0.0'` floor is unchanged. `checkCCCompat` now returns `ok` for CC v1.0.0 – v2.1.112; users on v2.1.113+ continue to get the `untested-above` soft warn until the next bump.
- **Template re-capture deferred.** `cc-template-data.json` is still stamped `_version: "2.1.104"`, which the drift watcher flags as a low-severity `template.version` drift against 2.1.112. Deferring: the baked template is a seed — the runtime auto-refreshes from the user's own CC binary on first proxy run (see `refreshLiveFingerprintAsync` and tetsuco's `[dario] live fingerprint refreshed from CC 2.1.112` log), so a stale baked template only affects the very first request of a brand-new install before the background capture completes. The re-capture also needs a user-path scrubbing pass first (the current baked file contains capture-host paths). Tracked separately.

### Why this release

Mechanical drift-catch-up follow-up to dario#42 / dario#44. No behavior change for users who were already on 2.1.112 — just silences the spurious `[WARN]` noise and keeps `dario doctor` honest about what's actually been tested.

## [3.19.4] - 2026-04-17

### Fixed — `dario login` fails with "Invalid request format" on CC v2.1.107+ (dario#42)

Between CC v2.1.104 and v2.1.107, Anthropic's authorize endpoint inverted its policy on the `org:create_api_key` scope for CC's prod client_id (`9d1c250a-e61b-44d9-88ed-5944d1962f5e`): the 6-scope list that dario's `FALLBACK` had been sending since v3.4.4 is now rejected with "Invalid request format", and the 5-scope user-only set (the one CC v2.1.107's own binary requests) is the only one accepted. dario#42 (tetsuco) surfaced this as a fresh-login failure on macOS — the authorize URL in the browser returned an Anthropic error before the user could ever complete consent.

- **Drop `org:create_api_key` from `FALLBACK.scopes` in `src/cc-oauth-detect.ts`.** Fallback scope list now matches CC v2.1.107's n36 union: `user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload`. The scanner already extracts values from the installed binary when possible; `FALLBACK` only kicks in when the binary is missing or unscannable. History comment rewritten to reflect the policy inversion (prior note warned against dropping this scope; that warning is now inverted).
- **Bump cache path `cc-oauth-cache-v3.json` → `cc-oauth-cache-v4.json`.** On upgrade, users regenerate the cache with the new scope list automatically — no manual `rm ~/.dario/cc-oauth-cache-v3.json` required. README and SECURITY references follow the bump.
- **`test/oauth-detector.mjs` scope assertions inverted.** The test that previously demanded `scopes.includes('org:create_api_key')` now asserts its absence; the expected scope count dropped from 6 to 5.

### Fixed — `dario login` silently burns fresh OAuth flows when refresh would have worked (dario#42, secondary)

The old login flow printed `No Claude Code credentials found. Starting OAuth flow...` in two different situations: no credentials at all, and credentials present but expired. The second case was common (any long-running proxy session that didn't refresh in time) and the fresh OAuth flow it triggered was wasteful — the existing refresh token would have worked. Worse, users reading the "not found" message assumed their credentials had been deleted somewhere.

- **`src/cli.ts login()` now attempts `refreshTokens()` before falling through to `startAutoOAuthFlow()`** when credentials exist but `expiresAt < Date.now()` and a `refreshToken` is present. On success, it reports the new expiry and exits; on failure, it reports why refresh failed (redacted via `sanitizeError`) and then proceeds to the OAuth flow. The fresh-OAuth fallthrough message is only printed when there are genuinely no credentials.

### Why this release

#42 was an outright blocker for new installs on current CC: the login URL dario generated was rejected by Anthropic before the user could see the consent page, with a generic error message that looked like a dario bug and had no actionable fix. The root cause was a policy flip on Anthropic's side that matched CC's own binary change, so the fix is mechanical — bring `FALLBACK.scopes` in line with what CC v2.1.107 actually sends. The refresh-before-fresh-flow change is a small UX correction that only bit users whose credentials had expired, but it was confusing them into deleting their `~/.dario/credentials.json` thinking something was wrong.

## [3.19.3] - 2026-04-17

### Fixed — Cline/Kilo/Roo tool calls appear as generic XML in client UI (dario#40)

Default dario mode swaps the client's `tools` array for CC's canonical set so the upstream request looks like a real CC request. For text-tool-protocol clients (Cline, Kilo Code, Roo Code and forks) this confuses the model: it sees CC's canonical `Bash` / `Read` / `Edit` in the `tools` array but it sees the client's XML tool protocol (`<execute_command>`, `<replace_in_file>`, `<attempt_completion>`) in the system prompt. The model resolves the ambiguity by emitting Anthropic's generic `<function_calls><invoke>` wrapper — well-formed for a CC-tool client, unparseable for a text-tool client, so every edit surfaces as an error in the client UI even though the model produced a valid response. `--preserve-tools` resolves it (confirmed by @ringge on v3.19.2), but users shouldn't need to discover a flag exists to use the software.

- **Auto-detect text-tool clients in `src/cc-template.ts`.** New `detectTextToolClient(systemText)` fingerprints the incoming system prompt against three identity strings (`You are Cline`, `You are Kilo Code`, `You are Roo`) and three protocol signatures (`<attempt_completion>`, `<ask_followup_question>`, `<<<<<<< SEARCH`). Identity strings are checked before `scrubFrameworkIdentifiers` strips brand names; protocol signatures survive scrubbing and catch forks that edited the identity line out.
- **Auto-enable preserve-tools behavior in `buildCCRequest`.** When the detector fires and the operator hasn't picked `--hybrid-tools`, `effectivePreserveTools` is set to true for that request — the outbound `tools` array becomes the client's schema verbatim, message-history tool_use remapping is skipped, and the client receives the model's native XML shape. Explicit `--preserve-tools` is unchanged (still honored with or without detection). Explicit `--hybrid-tools` takes precedence over detection: operator opt-in wins, and the detector's output is still returned in `detectedClient` for logging.
- **Detection log in `src/proxy.ts`.** First sighting of each client family ("cline", "kilo", "roo", "cline-like") emits `[dario] detected <family>-style text-tool protocol — auto-enabling preserve-tools for this client …` to stdout. Set-based dedupe so heavy traffic doesn't spam the log. Suppressed when the operator already picked `--preserve-tools` or `--hybrid-tools` (they know what they picked).

### Added — Body-dump verbose mode (dario#40, @ringge feedback)

`-v` alone emitted only a one-line per-request summary (method + path + billing bucket), which wasn't enough to diagnose wire-level client-compat problems without attaching a MITM. `-vv` / `--verbose=2` / `DARIO_LOG_BODIES=1` now dump the outbound request body (redacted via `sanitizeError`: bearer tokens, `sk-ant-*` keys, JWT triples) to stdout, capped at 8KB per request with a truncation marker. Default `-v` is unchanged — file content and tool output stay out of the log unless the operator opts in. Response-body logging is not in this patch; SSE stream buffering is a separate scope.

### Added — Test coverage

- **`test/client-detection.mjs`** — 23 new assertions across 8 cases: identity-string detection for Cline / Kilo / Roo; protocol-signature fallback via `<attempt_completion>`, `<ask_followup_question>`, and the SEARCH/REPLACE diff fence; five negatives (empty / undefined / plain prompt / CC system prompt / generic "search-and-replace" prose) to guard against false positives; auto-preserve wiring through `buildCCRequest` (tools preserved, not replaced); `--hybrid-tools` override semantics; explicit `--preserve-tools` regression guard; default-mode regression guard (no system prompt, no flag → CC remap); array-form `system` field handling.

Total test footprint: **728 assertions across 21 files** (was 705). Full `npm test` green.

### Why this release

v3.19.1 fixed Cline's reverse-translation shape, but the default tool-swap path itself was the trap for text-tool clients — they were getting a correct-but-unparseable response format. `--preserve-tools` was the right knob, it was just undiscoverable. Auto-detection makes correct behavior the default for the clients that need it while keeping the CC fingerprint for every other client that doesn't. `-vv` closes the other half of the issue: when compat breaks on a client dario hasn't seen before, the operator can now see exactly what landed on the wire without reaching for Wireshark.

## [3.19.2] - 2026-04-17

### Fixed — `invalid x-api-key` 401 on live-captured templates (dario#42)

Users on Max 20x and Pro subscriptions started getting `authentication_error: invalid x-api-key` (HTTP 401) against a valid, unexpired OAuth token on v3.19.1. Max 5x was unaffected by the 401 itself but produced a different downstream failure (`Unexpected value(s) 'afk-mode-2026-01-31' for the anthropic-beta header`). Both symptoms traced back to the same root cause: the schema-v2 live capture was lifting CC's on-the-wire headers verbatim into the replay template, and two of those values are only valid in the *capture environment*, not at request time.

- **`x-api-key` placeholder leaked into the template.** The fingerprint spawn sets `ANTHROPIC_API_KEY=sk-dario-fingerprint-capture` and points CC at a loopback MITM, so CC emits `x-api-key: sk-dario-fingerprint-capture` on the captured request. Pre-v3.19.2 that header landed in `template.header_values` and got replayed upstream alongside the real OAuth `Authorization: Bearer` on every proxy request. Anthropic historically ignored `x-api-key` when a Bearer was present, so the bug was latent — as of 2026-04-17 some account tiers started rejecting it with a 401. `src/live-fingerprint.ts` now adds `x-api-key` to `STATIC_HEADER_EXCLUDE` so fresh captures don't store it, and `src/proxy.ts` skips `x-api-key` when overlaying `header_values` onto outbound headers so existing caches self-heal without a template refresh.
- **`oauth-2025-04-20` beta flag was absent from captures.** CC only appends `oauth-2025-04-20` to `anthropic-beta` when it's actually using an OAuth Bearer token — the capture env uses a placeholder API key, so the flag never made it into the captured beta set. The proxy always speaks OAuth upstream, so the flag is required. `src/proxy.ts` now force-adds `oauth-2025-04-20` to the beta list if the template didn't carry it. Same reasoning applies whether the cache is fresh or stale.
- **Generic `Unexpected value(s)` retry for tier-gated betas.** The captured template reflects whatever flags CC emits on the capture host's account tier, so a template taken on a Max 20x machine may carry flags (`afk-mode-2026-01-31`, etc.) that a Max 5x or Pro account doesn't have access to. When the upstream rejects a beta flag as `Unexpected value(s) 'X'` (HTTP 400), `src/proxy.ts` now parses the offending tokens out of the error body, strips them from the beta header, retries once, and caches the rejection per-account for the session — same shape as the existing context-1m retry. Pre-v3.19.2 behavior: the 400 propagated to the client.

### Added

- **Test coverage for the capture-artifact filter (`test/live-fingerprint.mjs`).** One additional assertion verifies `x-api-key` is excluded from `header_values` when present in the captured request, and the schema-v2 fixture's headers now include the real capture-env placeholder to exercise the path end-to-end.

Total test footprint: **705 assertions across 20 files** (was 704). Full `npm test` green.

### Why this release

v3.19.0's schema-v2 capture introduced the "verbatim" principle — whatever CC puts on the wire, we replay. That's the right default for stealth, but two values (`x-api-key`, beta flag set) are environment-dependent: `x-api-key` only exists because dario's capture env forces it, and CC's beta set varies with account tier. v3.19.2 tightens the capture filter to drop the placeholder at write time, adds a defensive skip at replay time so existing caches self-heal, force-adds the oauth beta flag the capture env can't observe, and handles tier-gated beta rejections the same way long-context rejections are already handled — one retry, cached per account.

## [3.19.1] - 2026-04-16

### Fixed — Cline reverse-translation shape (dario#40)

Two `translateBack` entries produced inputs that Cline's schema validator rejected, so every CC tool call going to a Cline client showed an error banner in the Cline UI even though the operation eventually succeeded.

- **`execute_command` — `requires_approval` now emitted.** Cline's `execute_command` marks `requires_approval: boolean` as required alongside `command`. Pre-v3.19.1 the reverse map produced `{command, description?}` only, so Cline logged `execute_command without value for required parameter 'requires_approval'`. Default is `false` — CC already gates Bash upstream through its own permission model, and the borrower controls their own auto-approval settings on the Cline side.
- **`replace_in_file` — `diff` now emitted as a SEARCH/REPLACE block.** Cline's `replace_in_file` takes `{path, diff}` where `diff` is one or more SEARCH/REPLACE blocks in the exact format specified by `cline/cline/src/core/prompts/system-prompt/tools/replace_in_file.ts`. Pre-v3.19.1 the reverse map produced `{path, old_string, new_string}` — valid for Anthropic's Edit tool, not for Cline's `replace_in_file`. Reverse now assembles `------- SEARCH\n<old>\n=======\n<new>\n+++++++ REPLACE` from the Edit input.

Both raw `old_string` / `new_string` fields are removed from the reverse output so Cline doesn't see stray properties.

### Added

- **Regression test for Cline reverse translation (`test/issue-29-tool-translation.mjs` sections 6 and 7).** 17 new assertions covering: `execute_command` emits `requires_approval` as a boolean defaulting to `false`, `command` and `description` forwarded; `replace_in_file` emits a valid `diff` with SEARCH/REPLACE delimiters, the old_string/new_string content survives a regex round-trip from the diff block, and the raw fields are dropped.

Total test footprint: **704 assertions across 20 files** (was 687). Full `npm test` green.

## [3.19.0] - 2026-04-16

### Changed — Stealth + robustness pass

Ten targeted fixes across proxy and shim, combining a stealth audit (proxy vs. shim wire parity, behavioral fingerprints) with a broken-code/logic audit (unbounded buffers, path traversal, silent data loss). The common shape: every item was either a drift vector where proxy and shim emit different bytes for the same request, or a path where a malformed input could corrupt state instead of failing clean.

**Stealth — wire parity and behavioral cadence.**

- **Betas sourced from the live template (schema v2).** `src/proxy.ts` previously hardcoded the v2.1.104 `anthropic-beta` flag set (eight comma-separated flags). `src/shim/runtime.cjs` already read `tmpl.anthropic_beta` with a fallback string — so proxy and shim diverged the instant CC shipped a new beta. Proxy now loads `CC_TEMPLATE.anthropic_beta` identically and uses the same bundled-snapshot fallback. A CC beta-date bump propagates to both transports on the next fingerprint refresh, no dario release needed.
- **Fingerprint schema v2 — `anthropic_beta` + `header_values`.** `src/live-fingerprint.ts` now captures CC's outbound `anthropic-beta` verbatim and a curated set of static header values (`user-agent`, `x-app`, `x-stainless-*`, `anthropic-version`). Excluded by construction: `authorization`, `content-type`/`content-length`/`host` (body-framing), `x-claude-code-session-id` / `x-client-request-id` (session-scoped), `anthropic-beta` (captured separately), `x-anthropic-billing-header` (rebuilt per-request from `cc_version`). `CURRENT_SCHEMA_VERSION` bumped 1 → 2; pre-v2 caches are dropped and rewritten on next refresh. The proxy's `staticHeaders` overlays `header_values` after its own defaults so any CC-side value nudge is replayed automatically.
- **Single-account session stickiness.** `src/proxy.ts:98` previously rotated `SESSION_ID = randomUUID()` on every request, reasoning that "a persistent session ID is a behavioral fingerprint." Empirically the opposite: real CC rotates once per conversation, not per call, so a user with a distinct session-id per request looks nothing like a CC user. v3.19 keeps `SESSION_ID` stable across a conversation window (`SESSION_IDLE_ROTATE_MS = 15m`) and only rotates after an idle gap long enough to credibly indicate a new conversation. Pool mode still uses `poolAccount.identity.sessionId` (stable per account) — unchanged.
- **FRAMEWORK_PATTERNS expansion.** Seven additional identifiers (`zed`, `plandex`, `tabby`, `amazon q`, `opencode`, `daytona`, `roo code`) added to the scrub list in `src/cc-template.ts`. Same word-boundary + path-preservation semantics as the existing set — stripped in prose, preserved inside paths and URLs (dario#35 still holds).
- **Context-1m retry variance.** `src/proxy.ts:1078` rebuilt the reduced-beta header via `beta.replace(',context-1m-…','').replace('context-1m-…,','')` — a deterministic string-replace that leaves trailing-comma or ordering artifacts exploitable if the base set ever carries context-1m in multiple positions. Switched to `beta.split(',').filter(t => t !== 'context-1m-…').join(',')` — matches the skipContext1m fast-path exactly, and the retry shape is now byte-identical to a request that started without context-1m.

**Broken-code/logic — unbounded buffers, silent truncation, path safety.**

- **SSE line 413-reject.** `src/proxy.ts:1317` silently truncated SSE lines longer than 1MB with `buffer = buffer.slice(-MAX_LINE_LENGTH)`, which hid upstream protocol bugs (a runaway event stream indefinitely with the tail overwritten each chunk) and guaranteed a malformed JSON parse at the client. v3.19 emits an OpenAI-shape error marker, the `[DONE]` sentinel, and aborts the upstream read (`upstreamAbortReason = 'sse_overflow'`) so billing stops. Fails loud, fails once.
- **BufferedToolBlock.partial size cap.** `src/cc-template.ts:1224` accumulated `input_json_delta` chunks per content block with no ceiling. A malformed upstream `tool_use` stream could OOM the proxy in-process. v3.19 caps at 2MB (`MAX_TOOL_PARTIAL_BYTES`) — on overflow, the accumulated bytes flush as a passthrough `content_block_delta`, the block is dropped from the buffered map, and subsequent deltas/stop events pass through unchanged. Client loses translation for that one block but the proxy doesn't starve.
- **Envelope shape guard on `/v1/pool/borrow`.** `src/proxy.ts:613` forwarded `envelope.request` to Anthropic under the lender's identity without checking shape. Typed `unknown` on the wire — a borrower could waste a lender's rate-limit slot with a primitive, an array, or an object missing `model`/`messages`. v3.19 validates the minimum Anthropic `/v1/messages` shape (plain object, string `model`, array `messages`) before spending the slot; malformed envelopes get 400 locally. (Not SSRF — the upstream URL is a hardcoded `ANTHROPIC_API` constant.)
- **Windows `.cmd`/`.bat` shell-char guard.** `src/live-fingerprint.ts` — `probeInstalledCCVersionUncached` and the fingerprint-capture spawn both use `shell: true` on Windows when the resolved binary ends in `.cmd`/`.bat` (Node 20+ / CVE-2024-27980 hardening requires it). Both paths now reject the binary if it contains any shell metacharacter (`& | > < ^ " ' % \r \n ` $ ; ( ) { } [ ]`) before spawning — `DARIO_CLAUDE_BIN` is user-controlled, so an override reaching the shell path could otherwise let cmd.exe interpret its contents.
- **`path.basename` defense on account/backend file ops.** `src/accounts.ts` and `src/openai-backend.ts` previously joined caller-supplied alias/name directly into the filesystem path (`join(ACCOUNTS_DIR, '${alias}.json')`), so an alias like `../../etc/passwd` landed outside the accounts dir. v3.19 routes both through `safeAliasPath` / `safeBackendPath` — strips any directory component via `basename`, rejects `.`/`..`, enforces `^[A-Za-z0-9][A-Za-z0-9_\-.]{0,63}$`. CLI input was already constrained, but the module API is importable — defense in depth.

### Added

- **Test coverage for the schema-v2 capture, the tool-partial cap, and the expanded framework patterns.** `test/live-fingerprint.mjs` now has 16 additional assertions covering `_schemaVersion === 2`, verbatim `anthropic_beta` capture, inclusion of fingerprint-relevant static headers, and exclusion of every auth/body-framing/session-scoped key. `test/streaming-edge-cases.mjs` adds section 8 — a 2.2MB aggregate `input_json_delta` stream verifies the mapper flushes the full payload on overflow, emits `content_block_stop`, reaches `[DONE]`, and loses no bytes. `test/scrub-paths.mjs` adds 13 assertions across the new framework identifiers (prose-strip and path-preserve both directions).

Total test footprint: **687 assertions across 20 files** (was ~640). Full `npm test` green.

### Why this release

v3.18 closed the contract gap between dario and Anthropic's schema validator. v3.19 closes the parity gap between dario's two transports (the hardcoded proxy path had drifted from the template-driven shim path across every CC beta-date bump since v3.13) and the failure-mode gap for malformed upstreams (silent SSE truncation, unbounded tool-input buffers, and path-traversal holes that all existed since the corresponding file's first commit). Every observable dario emits now comes from the live template or fails loud — no more hardcoded strings quietly diverging as CC upgrades, and no more degraded-but-silent paths where a bad upstream corrupts a good proxy.

---

## [3.18.0] - 2026-04-16

### Fixed — Tool-schema contract audit (dario#43)

An audit of `TOOL_MAP` against CC's live `input_schema` definitions surfaced three entries that produced shapes Anthropic's schema validator would reject before the model ever saw them. Each one looked fine in isolation and had zero test coverage, so they failed only in production with clients that exercised those paths.

- **WebFetch requires `prompt` (eight entries).** `web_fetch`, `webfetch`, `fetch`, `browse`, `read_url_content` (Windsurf), `web_extract` (Hermes), `fetch_webpage` (Copilot), and `browser` all produced `{url}` only. CC's WebFetch schema marks both `url` and `prompt` as required (`required: ["url", "prompt"]` in `cc-template-data.json`). A new `webFetchArgs(url, clientPrompt?)` helper injects a generic extraction prompt when the client omits one, and promotes client-side intent fields (Copilot's `query`, Hermes' `prompt`) into the CC slot when present. No API change.
- **`message`, `ask_followup_question` (Cline/Roo), `clarify` (Hermes) → AskUserQuestion.** All three produced `{question: "..."}`. CC's AskUserQuestion requires a structured `{questions: [{question, options: [{label, description?}], header?, multiSelect?}]}` with `minItems: 2` on options. Synthesizing fake yes/no options would misrepresent what the client's agent actually asked and mislead the model about the user's real choices. The mappings are dropped. Clients that need ask-user flows should use `--preserve-tools` so their real schema flows through untouched.
- **`notebook_read` → NotebookEdit.** NotebookEdit requires `new_source`; the old mapping supplied only `notebook_path`. Because CC has no notebook-read tool, no valid 1:1 mapping exists — a synthesized empty `new_source` with `edit_mode: 'replace'` would be silently destructive (overwrite a cell with empty content). Dropped. Clients that need it should use `--preserve-tools`.

### Added

- **`create_file` → Write (Copilot).** Previously round-robin'd to a fallback; now a direct map.
- **`str_replace_editor` limitation documented.** Only the `str_replace` discriminator is translatable into CC's Edit. The `view`, `create`, `insert`, and `undo_edit` commands don't have clean 1:1 maps (view → Read, create → Write, insert → Edit with different semantics) and would silently produce empty old/new string pairs. Comment updated to point users at `--preserve-tools` for non-str_replace flows.
- **Schema-contract regression test (`test/tool-schema-contract.mjs`).** 129 assertions. Declares one client tool per known TOOL_MAP key, runs `buildCCRequest` to get the resolved toolMap, and validates every `translateArgs` output against the corresponding CC tool's live `input_schema` from `cc-template-data.json`. Catches:
  - Missing required fields (the dario#43 WebFetch + AskUserQuestion class).
  - Type mismatches (string-where-array, etc).
  - `minItems` violations on array fields.
  - Dropped mappings re-appearing: the four intentionally-unmapped client tool names (`message`, `ask_followup_question`, `clarify`, `notebook_read`) are asserted to land in `unmappedTools` — re-adding them without fixing the shape fails the test loudly.
  - Missing test samples: a new entry added to TOOL_MAP without a sample in the test fails with "no test sample defined."

Total test footprint: **~640 assertions across 20 files** (was ~511 across 19). Full `npm test` green.

### Why this release

v3.17 closed the environmental flakiness gaps — disk, network, upstream binary drift. v3.18 closes the contract gap between dario's client-facing tool map and Anthropic's server-side schema validator. Three of these bugs had been in the code for months but failed silently: the client's `tool_use` got routed correctly on dario's side, then Anthropic rejected the translated shape before the model saw it, producing a 400 that looked like a client error to the user and an Anthropic error to the server logs — with dario invisible in both. The new contract test runs entirely in-process from the bundled template, so it catches the whole class of "dario built a shape CC doesn't accept" regressions at `npm test` time instead of at user-bug-report time.

---

## [3.17.0] - 2026-04-16

### Added — Robustness pass: drift detection, compat matrix, doctor command, atomic cache, OAuth single-flight, corruption recovery, streaming audit

v3.17.0 doesn't add user-facing features — it closes seven reliability gaps that only show up when the real world gets weird. Upstream `claude` updates invalidate captured templates silently. Concurrent token refreshes race. Partial disk writes corrupt the cache mid-rename. Unparseable cache files kill startup. SSE chunks arrive mid-JSON, mid-UTF-8, or mid-tool-block. Each of these had a latent path to a confused error message or a hung proxy; v3.17 makes each of them loud, recoverable, or provably handled.

- **Drift detection (`src/live-fingerprint.ts`).** The live cache now carries `_schemaVersion: 1` and the captured `claude` version. On startup, `detectDrift()` probes the installed binary (`execFileSync('claude', ['--version'])`, with `shell: true` on Windows for `.cmd` shims — bounded input so CVE-2024-27980 doesn't bite) and compares. Mismatch logs a one-line warning and triggers a forced `refreshLiveFingerprintAsync({ force: true })`. Users no longer silently sit on a template captured against an older `claude` binary. `describeTemplate(t)` formats `"live capture, CC v2.1.104 (3h old)"` for the startup banner; `formatCaptureAge(iso)` handles the `30s`/`5m`/`3h`/`3d` buckets.
- **Compat matrix (`src/live-fingerprint.ts`).** `SUPPORTED_CC_RANGE = { min: '1.0.0', maxTested: '2.1.104' }` encodes the tested band in code. `checkCCCompat()` returns `ok` / `below-min` (warn, dario may break) / `untested-above` (warn, may work) / `unknown` (no binary found). `compareVersions()` is a 60-line zero-dep dotted-numeric comparator with prerelease suffix tiebreaker — no `semver` import, per the zero-runtime-deps policy.
- **`dario doctor` (`src/cli.ts`, new `src/doctor.ts`).** Single aggregating diagnostic command. Checks: dario version, Node (≥18 ok), platform, `claude` binary path + version + compat status, template source + age + drift, OAuth status, pool aliases + expired count, configured backends, home dir. Output is column-aligned with `[ OK ]` / `[WARN]` / `[FAIL]` / `[INFO]` prefixes; exit code is 1 if any check is `fail`, else 0. Each check is individually try/caught so one failure doesn't hide the others. Gives support threads one command to ask for instead of a screenshot dragnet.
- **Atomic cache writes (`src/live-fingerprint.ts`).** `writeLiveCache` now goes through `atomicWriteJson(path, data)`: write to a pid-qualified `.tmp` sibling, `rename` into place. The pid suffix means two concurrent dario processes writing the same target don't clobber each other's in-flight tmp. Replaces the prior direct `writeFileSync`, which could leave a half-written cache on an OS crash mid-write.
- **OAuth single-flight (`src/accounts.ts`).** `refreshAccountToken(creds)` wraps `doRefreshAccountToken(creds)` behind a per-alias `Map<string, Promise<AccountCredentials>>` with `.finally` cleanup. Two concurrent calls for the same alias now share one outbound `POST /oauth/token` and both resolve to the same credentials; two concurrent calls for *different* aliases still each run their own fetch. The pool's background refresh timer and a user-triggered request hitting the same alias at the same millisecond was the silent-failure case here — pre-fix it sent two refreshes, the loser invalidated the winner's refresh token, and the next request blew up trying to re-authenticate.
- **Cache corruption recovery (`src/live-fingerprint.ts`).** `readLiveCache` now does staged validation: read → parse → structural validate → schema-check. Parse or validation failures quarantine the file (`cc-template.live.json.bad-<timestamp>`) and log a one-line stderr note; a future-version schema returns null silently (the next refresh writes a current-schema file). Before v3.17, a corrupt cache from a half-written disk or a cross-version binary downgrade would throw at startup. Now it self-heals on the next capture and keeps the bad file for post-mortem.
- **Streaming robustness audit (`test/streaming-edge-cases.mjs`).** 23 assertions across seven sections: (1) byte-by-byte chunking produces byte-identical output to whole-input feed, (2) two concurrent `tool_use` blocks at indices 0 and 1 translate independently, (3) a tool_use with zero deltas between start and stop still emits a synthetic `{}` input, (4) a 4-byte UTF-8 emoji (🦀) split across single-byte chunk boundaries survives intact, (5) `:keep-alive` SSE comments and the `[DONE]` sentinel pass through untouched, (6a/b/c) `end()` on empty is a no-op, `end()` flushes a trailing event with no final blank line, `feed()` on an empty chunk is a no-op, (7) an empty tool map returns the zero-overhead passthrough mapper. No implementation changes — the audit caught no regressions, but locks in the behavior so future edits to `createStreamingReverseMapper` can't quietly break any of these axes.
- **Test coverage added.** `test/drift-detection.mjs` (28 pass), `test/compat-range.mjs` (28 pass), `test/doctor-formatter.mjs` (17 pass), `test/atomic-write.mjs` (9 pass), `test/account-refresh-singleflight.mjs` (10 pass), `test/streaming-edge-cases.mjs` (23 pass). All wired into `npm test`.

Total test footprint: **~511 assertions across 19 files** (was ~396 across 13). Full `npm test` green.

### Why this release

v3.13–v3.16 were about audience and fingerprint. v3.17 is about what happens when the machine is cold, the disk is slow, the network is flaky, or the user upgrades `claude` without restarting dario. None of those scenarios were rare — they just failed in ways that looked like dario bugs, not environment bugs. With drift detection and `dario doctor`, the diagnostic loop shrinks from "paste your logs" to "paste `dario doctor`." With atomic writes, single-flight, and corruption recovery, the three most common "dario got weird after I did X" patterns (OS crash, pool + manual refresh race, cache got truncated) stop being silent-failure paths. With the streaming audit, the one code path where a subtle off-by-one would corrupt every user's `tool_use` call for a week before anyone noticed now has lockstep coverage for chunk boundaries, UTF-8 splits, and `end()` corners.

---

## [3.16.0] - 2026-04-16

### Added — Proxy-mode header_order replay (closes v3.13.0 deferred item)

v3.13.0 captured CC's exact outbound header sequence in `template.header_order` and wired it into the shim's `rewriteHeaders`, but left the proxy emitting headers in the insertion-order Node's fetch happens to serialize. That was the explicit deferred item: *"Proxy-mode replay of header_order is deferred to v3.13.x — the same `template.header_order` field is already loaded into the proxy's template replay path and will pick up automatically when the proxy's outbound header builder is extended."* v3.16.0 extends it. Every outbound `/v1/messages` request from the proxy now serializes headers in the exact sequence CC emits on the wire, matching the shim — so header sequence is no longer a signal that distinguishes proxy traffic from shim traffic from real CC.

- **`src/cc-template.ts`** — new `orderHeadersForOutbound(headers, overrideHeaderOrder?)` helper. When the live template has no `header_order` (bundled-only installs, or a capture that didn't record `rawHeaders`) it returns the input record unchanged — strict no-op, no behavior change for users who haven't run a live fingerprint capture yet. When `header_order` is present it returns an `Array<[string, string]>` of pairs in captured order. The array form is used because it's the one `HeadersInit` variant that preserves wire order under the fetch spec — a plain object gets iterated case-insensitively by the underlying HTTP library, and a `Headers` instance iterates alphabetically. Caller-supplied headers absent from the captured order (content-type, content-length, client betas that weren't in CC's capture) are appended at the tail in caller insertion order so nothing is silently dropped. Name matching is case-insensitive so the helper works equally on the proxy's mixed-case record and the shim's lowercased Map. Logic mirrors `rewriteHeaders` in `src/shim/runtime.cjs` — two transports, one wire shape.
- **`src/proxy.ts`** — both outbound fetch call sites (main dispatch at `/v1/messages`, and the context-1m retry) now pass `orderHeadersForOutbound(headers)` to `fetch` instead of the raw record. Pool-failover paths mutate the same `headers` record in place and re-enter the main dispatch loop, so they pick up the new ordering through the main site. Passthrough mode (`--passthrough` / `--thin`) is explicitly bypassed — passthrough means "don't shape this request to look like CC," and reordering is a form of shaping; preserving that split keeps passthrough's intent intact.
- **`test/proxy-header-order.mjs`** — 20 assertions on the pure helper. Covers: undefined/empty `header_order` returns the input record reference-unchanged (no-op), captured five-header order is preserved exactly, case-insensitive matching with case-preserving emission from the captured order, extras tail-append in caller insertion order, absent-from-caller names skipped rather than emitted as `undefined`, duplicate names in captured order deduped (first-occurrence wins), empty caller record with non-empty captured order produces an empty array. Registered in `npm test`.

Total test footprint: **~396 assertions across 13 files** (was ~376 across 12). Full `npm test` green.

### Why this release

Closes the last of the v3.13.0 "hide in the population" deferred work. With shim mode and proxy mode now emitting identical header sequences, the remaining fingerprint vectors (TLS JA3/JA4, HTTP/2 SETTINGS, request timing, sessionId rotation cadence, body field ordering — see `src/live-fingerprint.ts` design comment) are transport-layer concerns that don't live at the outbound-header boundary. This is the cheapest lever-pull per line of code on that roadmap, and it's the one that was already designed in v3.13.0 and just needed shipping.

---

## [3.15.0] - 2026-04-16

### Added — OpenClaw + Hermes coverage on TOOL_MAP

Three new entries close out tool-name coverage for the Hermes agent framework on top of the universal `TOOL_MAP` introduced in v3.14. OpenClaw's `exec` / `process` / `web_search` / `web_fetch` / `browser` / `message` were already covered from prior releases, and Hermes's `terminal` shares the `{command}` shape of the existing `terminal` entry — so neither needed new entries, only a confirmation pass and a code comment recording the overlap. Total `TOOL_MAP` entry count: **71**.

- **`src/cc-template.ts`** — three new entries. `patch` (Hermes → `Edit`, translateBack rebuilds the `{mode: "replace", replace_all: false}` envelope Hermes's validator expects). `web_extract` (Hermes → `WebFetch`, handles the `{urls: [...]}` input shape by forwarding the first URL and rebuilds the array on the return path). `clarify` (Hermes → `AskUserQuestion`). A short comment near the `execute_bash` / `terminal` region documents that Hermes's `terminal` tool routes through the existing entry unchanged, so future readers don't assume it's missing.

### Why this release

Pure compatibility expansion on top of v3.14. Users on Hermes (or any future framework whose `patch` / `web_extract` / `clarify` names collide with these) now route through the Claude backend without `--preserve-tools`, keeping the CC fingerprint intact. No crypto, no fingerprint, no new surface area — the point is that dario stops being the source of tool-validation failures for one more agent family.

---

## [3.14.0] - 2026-04-16

### Added — Universal TOOL_MAP for every major coding agent (#40)

Pre-mapped tool-name translations for **Cline, Roo Code, Cursor, Windsurf, Continue.dev, GitHub Copilot, and OpenHands**. Each ships its own tool schema — seven different ways to say "run a command" (`execute_command`, `run_terminal_cmd`, `run_command`, `builtin_run_terminal_command`, `run_in_terminal`, `execute_bash`), and equivalent divergence on edit / read / write / search / glob. Before v3.14 most of these needed `--preserve-tools` to route through the Claude backend without the model's outputs coming back stripped of required fields, which meant trading away the CC subscription fingerprint to make the agent work. The universal `TOOL_MAP` lifts that trade: whichever agent you're running, its tool calls translate to CC's `Bash/Read/Write/Edit/Grep/Glob/WebSearch/WebFetch` on the outbound path and rebuild to the agent's exact expected shape — including agent-specific fields CC's schema never carried — on the inbound path. Subscription fingerprint stays intact. Validator is happy.

- **`src/cc-template.ts`** — 28 new `TOOL_MAP` entries plus broadened `translateArgs` alias-accept on several existing ones.

  - **Bash family.** `execute_command` (Cline / Roo), `run_terminal_cmd` (Cursor, preserves `explanation` ↔ `description`), `run_command` (Windsurf, rebuilds `CommandLine` + `Blocking: true`), `builtin_run_terminal_command` (Continue.dev), `run_in_terminal` (Copilot), `execute_bash` (OpenHands, rebuilds `is_input: "false"` + `security_risk: "LOW"`).
  - **Read family.** `view_file` (Windsurf, with `StartLine`/`EndLine` ↔ `offset`/`limit` arithmetic so line ranges round-trip), `builtin_read_file` (Continue.dev), plus `target_file` (Cursor) now accepted as an alias on the existing `read_file` mapping.
  - **Write family.** `write_to_file` (Cline / Roo / Windsurf, with `TargetFile` + `CodeContent` aliases), `builtin_create_new_file` (Continue.dev). The existing `edit_file` was fleshed out from a bare `{ccTool: 'Edit'}` to a full args/translateBack pair that accepts Cursor's `target_file` and OpenHands's `old_str`/`new_str` aliases.
  - **Edit family.** `replace_in_file` (Cline / Roo), `apply_diff` (Roo, `reverseScore: 1` because the true inbound shape carries a `diff` string dario can't reconstruct from `{old_string, new_string}` alone — legitimate Edit mappings win the reverse-path tie), `search_replace` (Roo / Cursor), `builtin_edit_existing_file` (Continue.dev, with `replacement` ↔ `new_string`), `insert_edit_into_file` (Copilot, with `code` ↔ `new_string`), `str_replace_editor` (OpenHands, rebuilds `command: "str_replace"` + `security_risk: "LOW"`).
  - **Glob family.** `file_search` (Cursor, accepts `glob_pattern` / `query`), `list_dir` (Cursor / Windsurf / Copilot, `reverseScore: 3` — it's a common collision target), `find_by_name` (Windsurf, `reverseScore: 5` — highest in the Glob slot because the `{Pattern, SearchDirectory}` shape is most specific), `builtin_file_glob_search` + `builtin_ls` (Continue.dev, `builtin_ls` carries `reverseScore: 1` to yield to any real glob).
  - **Grep family.** `grep_search` (Cursor / Windsurf, handles `Includes[]` → `glob` on the outbound path), `codebase_search` (Cursor / Windsurf / Roo / Copilot, `reverseScore: 3`), `builtin_grep_search` (Continue.dev), `semantic_search` (Copilot, `reverseScore: 2`).
  - **Web family.** `read_url_content` (Windsurf), `fetch_webpage` (Copilot), `search_web` (Windsurf → `WebSearch`).

  Tool-schema-unique fields that CC's schema doesn't carry (`is_background`, `Blocking`, `recursive`, `security_risk`, `explanation`, `CommandLine`, `AbsolutePath`, `TargetFile`, `CodeContent`, `SearchDirectory`, `Includes`, etc.) are reconstructed on `translateBack` with the agent's expected defaults so the inbound validator is satisfied. Reverse-score values on colliding entries keep the v3.9.6 / v3.12.1 disambiguation machinery working correctly when more than one agent's tools map onto the same CC slot.

### Why this release

The `--preserve-tools` discoverability issue surfaced in v3.8.1 and the hybrid-tools workaround from v3.9.0 both existed because dario's translator knew about Claude Code's own tools and not much else. Every agent with its own tool names was a silent failure case unless the user knew to flip `--preserve-tools` (and lose the fingerprint) or `--hybrid-tools` (and paper over the gap with request context). v3.14 makes the default mode work for the agents people actually run — no flag, no fingerprint loss, no validator errors, no issue thread. It's the biggest single audience-expansion release dario has shipped.

---

## [3.13.0] - 2026-04-15

### Added — Session stickiness for AccountPool

Multi-turn agent sessions now pin to a single account for the life of the conversation, so the Anthropic prompt cache isn't destroyed by account rotation between turns.

**The problem.** Claude Max prompt cache is scoped to `{account × cache_control key}`. When the pool rotates a long agent conversation across accounts on headroom alone, turn 1 builds a cache entry on account A, turn 2 lands on account B and reads nothing from A's cache, paying full cache-create cost again. For a long agent session that's a 5–10× token cost multiplier on the cache-reused portion of every turn after the first — the exact opposite of what the pool should be doing for users.

**The fix.** A new `selectSticky(stickyKey)` path on `AccountPool`. The proxy hashes a conversation's first user message into a 16-hex-char `stickyKey` (SHA-256 truncated, deterministic, trims whitespace, null on empty input), and binds the key to whichever account `select()` would have picked on the first turn. Subsequent turns of the same conversation re-use that account as long as it's still healthy (not rejected, token not within the 30s expiry grace window, headroom > 2%). When any of those conditions fails the binding rebinds to a new headroom winner — at that point the old account's cache entry for this conversation is effectively stranded until reset anyway, so there's no cost to moving. The proxy also calls `rebindSticky` on both 429 failover paths so the next turn doesn't re-select the exhausted account through a stale binding.

**Why hashing the first user message.** Multi-turn agent sessions carry the same first user message on every turn (CC, OpenClaw, Hermes, Claude Code itself). Hashing it gives a stable per-conversation key without requiring client cooperation — no header to plumb, no opt-in. Conversations where the first user message is empty or whitespace-only return null and bypass stickiness entirely (delegate to plain `select()`).

**Bookkeeping.** Bindings have a 6-hour TTL (matches Max's 5-hour rate-limit window plus buffer — past that point a "same" conversation is starting a fresh window anyway, so rebinding is free) and a 2,000-entry size cap with lazy O(n) cleanup on each `selectSticky` call. Removed accounts have their bindings dropped on the next cleanup pass. The `/accounts` endpoint surfaces `stickyBindings: <count>` for observability.

#### What's in this release

- **`src/pool.ts`** — new `computeStickyKey(firstUserMessage)` helper, `StickyBinding` interface, `STICKY_TTL_MS` / `STICKY_MAX_ENTRIES` constants, `sticky: Map<string, StickyBinding>` field on `AccountPool`, and methods `selectSticky`, `rebindSticky`, private `cleanupSticky`, plus `stickyCount` / `stickyAliasFor` test helpers. The existing `select()` is unchanged — sticky is layered on top, never replacing it.
- **`src/proxy.ts`** — imports `computeStickyKey`, derives `stickyKey` from `extractFirstUserMessage(r)` inside the template replay path, calls `pool.selectSticky(stickyKey)` to swap to the bound account before `bodyIdentity` is built (so identity headers and access token stay consistent). Both 429 failover paths now call `pool.rebindSticky(stickyKey, nextAccount.alias)`. The `/accounts` endpoint reports `stickyBindings`.
- **`test/pool-sticky.mjs`** — 35 assertions across 10 sections: `computeStickyKey` deterministic / whitespace-trim / null cases / 16-hex-char shape; `selectSticky` first-call binds to headroom winner; second-call returns the same account even when a different one has better headroom now (the core cache-preservation property); null key bypasses stickiness; rebind on rejected bound account; rebind on headroom collapse below 2%; rebind on token expiry; explicit `rebindSticky` from 429 failover path; null-key / unknown-alias `rebindSticky` no-ops; `cleanupSticky` drops bindings for removed accounts; multi-conversation distinct keys bind to distinct accounts and don't interfere.

### Added — Sealed-sender overflow protocol (decentralized pooling, privacy layer)

Trust-group members can now lend each other Claude capacity with **cryptographic unlinkability**: a lender can verify the borrower is a valid group member without learning *which* member, so no one in the pool can surveil another through borrow telemetry. This is the privacy primitive underneath the decentralized pooling model — it does not provide anonymity from Anthropic (the request still lands under the lender's attributable account), only between group members.

**The primitive.** RSA blind signatures (Chaum 1983), implemented from scratch on top of Node's `crypto` module using `RSA_NO_PADDING` to get raw `m^e mod n` / `c^d mod n` primitives. Full-Domain Hash via MGF1-SHA256 (with counter retry to stay within Z_n) prevents multiplicative forgery on the signing step. The flow: the group admin signs *blinded* tokens in a batch without seeing their real values; the member unblinds locally to obtain valid RSA-FDH signatures on random tokens the admin has never seen and can never correlate to the member. When a member spends a token with a lender, the lender verifies the signature with the group public key — it proves "some member got this signed" without identifying who.

**Key management.** `GroupAdmin` holds the private key, enforces per-member quotas and expiry on `signBatch`, and tracks membership in a flat map (`addMember` / `removeMember`). `GroupMember` prepares blinded batches, finalizes them locally against the admin's signed blobs, and spends tokens one at a time via `consumeToken`. `GroupLender` accepts incoming borrow envelopes, verifies signatures against the imported group public key, and prevents double-spend through a SHA-256 hash set scoped to the group — a replayed token is rejected before any Anthropic call is made.

**Wire format.** `{v:1, groupId, token, sig, request}` — JSON envelope, base64url-encoded token, hex-encoded signature, the real Anthropic request body nested inside. Exports/imports via `ExportedGroupKey` let admins distribute the public key + groupId alongside per-member keypairs (admins never share the private modulus factors).

**Proxy integration.** A new `POST /v1/pool/borrow` endpoint on `src/proxy.ts`, gated by the presence of `~/.dario/group.json` (populated by `exportGroupPublicKey`). The endpoint sits **before** `checkAuth` because the group signature IS the authentication — doubling it with a local API key would add nothing. On a valid borrow, the proxy delegates to `pool.select()` to pick one of the lender's local accounts and forwards the request to Anthropic under that account's identity, updating rate limits on the response. Full feature-parity with `/v1/messages` (streaming, 429 failover, reverse tool mapping) is intentionally a separate change so v3.13.0 doesn't rewrite the 1.3k-line proxy handler at the same time as shipping new crypto.

- **`src/sealed-pool.ts`** — ~450 lines. BigInt helpers (`egcd`, `modInverse`), raw RSA via `publicEncrypt`/`privateDecrypt` with `RSA_NO_PADDING`, FDH with MGF1-SHA256, `blindToken` / `signBlinded` / `unblindSignature` / `verifyTokenSignature`, `GroupAdmin` / `GroupMember` / `GroupLender` classes, key export/import, wire-format helpers.
- **`src/proxy.ts`** — `groupLender` init from `~/.dario/group.json`, `/v1/pool/borrow` handler with body-size/timeout limits, envelope decode, group match, token parse, `acceptBorrow` verification, upstream forwarding with rate-limit update. `/accounts` now surfaces `sealedSender: { groupId, seenTokens }` for observability.
- **`test/sealed-pool.mjs`** — 57 assertions: raw RSA roundtrip, blind-signature unlinkability (admin cannot link finalized signature to the batch index), rejection of wrong-key / tampered-sig / wrong-group / double-spend cases, key export/import roundtrip, `GroupAdmin` membership + quota + expiry enforcement, `GroupMember` token finalization and spend tracking, `GroupLender` double-spend prevention under concurrent borrows, wire-format decode/encode, end-to-end two-member unlinkability proof.

### Added — Live fingerprint header_order capture (hide in the population, #1)

The live-fingerprint capture path (`src/live-fingerprint.ts`) now records the exact HTTP header order the real CC binary emitted, not just header values. HTTP libraries emit headers in distinctive orders — Node's alphabetical, undici's insertion-order, browsers' own specific orderings — and header sequence alone is a strong fingerprint vector for anyone trying to tell a proxy from a real client. Capturing it lets the outbound path (today: the shim; tomorrow: the proxy-mode replay) match CC exactly.

- **`src/live-fingerprint.ts`** — new ~80-line design comment at the top documenting the six known fingerprint vectors (header order, TLS JA3/JA4, HTTP/2 SETTINGS, request timing distribution, sessionId rotation cadence, body field ordering) with a roadmap for incremental mitigation. `CapturedRequest` gains a `rawHeaders: string[]` field that snapshots Node's `req.rawHeaders` (flat `[k1, v1, k2, v2, ...]` array that preserves insertion order — unlike the flattened `req.headers` map, which loses it). `extractTemplate` calls a new `extractHeaderOrder(rawHeaders)` helper to walk the flat array, lowercase names, de-duplicate while preserving first-occurrence order, and store the result in `TemplateData.header_order?: string[]`. When `rawHeaders` is empty or absent (older captures, synthetic fixtures) `header_order` is `undefined` and downstream replay paths fall through to default ordering.
- **`test/live-fingerprint.mjs`** — 7 new assertions covering `header_order` captured from rawHeaders, dedup of repeated headers (first occurrence wins), exact insertion-order preservation for a five-header capture, and the fallthrough case when `rawHeaders` is empty. Brings the live-fingerprint suite to 27 total.

### Changed — Shim runtime hardening (`src/shim/runtime.cjs`)

Doubling down on the in-process shim introduced in v3.12.0. The shim is the one transport Anthropic literally cannot detect without shipping signed-binary integrity checks against `globalThis` from inside their own CC binary, so it's worth making it robust enough to live there quietly across CC upgrades.

- **Runtime detection.** New `detectRuntime()` checks `globalThis.Bun` / `globalThis.Deno` / `process.versions.node`. Non-Node runtimes log a warning through the existing `DARIO_SHIM_VERBOSE` channel — the shim still tries to patch `globalThis.fetch` (which all three runtimes expose) but flags that body/header semantics were only validated against Node. This is the canary for the day Anthropic ships a Bun-compiled CC: users will see the warning and know to expect quirks before they hit a silent drift.
- **Template mtime-based auto-reload.** `loadTemplate()` now stats `cc-template.live.json` on every call and only re-reads + re-parses when the mtime changes. Previously the template was loaded once at require time and never refreshed; long-running child processes (a `claude` session running for hours) could miss a mid-session fingerprint refresh from dario's live capture. Cached instance returned for unchanged mtime so we don't stat on every intercept in the hot path is still cheap. Version transitions log through `DARIO_SHIM_VERBOSE`.
- **Strict defensive `rewriteBody`.** The previous logic accepted `body.system.length >= 1` and invented `[1]` and `[2]` blocks out of thin air if they didn't exist — a recipe for silent corruption on the day Anthropic ships a restructured system array. Rewritten to require exactly `length === 3` with every block being `{type: 'text', text: string}`. On any mismatch the shim logs the skip reason and returns `null`, falling through to the original fetch — passthrough on a shape CC shipped without us knowing is always safer than blind replacement.
- **`rewriteHeaders` honors `template.header_order`.** Ties the v3.13.0 header_order capture (above) directly into the shim: when the template carries a `header_order`, the shim rebuilds the outgoing header list in that exact sequence, appending any caller-supplied extras at the tail. The return type changed from `Headers` to `Array<[name, value]>` — a valid `HeadersInit` — because `Headers` iteration is spec-sorted alphabetically, which would destroy the captured order. An array of pairs is the one `HeadersInit` variant that guarantees wire order is preserved by fetch()'s HTTP layer.
- **`checkVersionDrift`.** New helper logs (verbose only) when the child's `user-agent` cc_version differs from the template's, so a CC upgrade landing during a stale-cache window is visible in logs instead of silently impersonating the old version. The shim still overrides the user-agent regardless — this is a debug signal, not an error path.
- **`test/shim-runtime.mjs`** — 21 new assertions (47 total, up from 26) covering: runtime detection identifies Node, `loadTemplate` caches on unchanged mtime and reloads on bumped mtime, `rewriteBody` strict shape rejects `length=1` / `length=4` / missing-system / non-text-block bodies and accepts the correct three-text-block shape, `rewriteHeaders` honors `header_order` (five captured headers replayed in exact order with extras tail-appended, user-agent still overridden to template version), `rewriteHeaders` no-op path keeps old behavior when `header_order` is absent, `checkVersionDrift` handles null / mismatched-UA / no-cc-UA / missing-template edge cases without throwing.

Total test footprint: ~376 assertions across 12 files. Full `npm test` green.

### Why this release

v3.13.0 is about **fighting back against fingerprinting — at every layer at once.** Session stickiness is the economic layer: it makes pool mode actually cache-cheap for long agent sessions, where dario's bill is dominated by cache-reused tokens. Sealed-sender is the social layer: it makes group-pooling models possible without one member having to trust every other member's honesty about borrow telemetry. Header-order capture is the transport layer: it removes one of the easier fingerprint vectors from every outbound replay path the shim sees. Shim hardening is the stealth layer: it makes the one transport Anthropic can't detect from outside their own process robust enough to carry a session through CC upgrades and body-shape drift. Stickiness and header_order feed directly into shim hardening — option 2 (hide in the population) handing captured shape to option 1 (in-process replay) is where the layers physically connect in `rewriteHeaders`.

Proxy-mode replay of `header_order` is deferred to v3.13.x — the shim is the higher-leverage target today because it's the transport that most directly exposes header order to Anthropic's fetch layer, but the same `template.header_order` field is already loaded into the proxy's template replay path and will pick up automatically when the proxy's outbound header builder is extended.

---

## [3.12.1] - 2026-04-15

### Fixed

- **`src/cc-template.ts`** — tool dispatcher regression (#37 Glob half, also #36). When a client declared an unmapped tool that round-robin'd onto a CC fallback tool Anthropic also emits directly (Glob in the OpenClaw `image` / `memory_get` repros), the reverse lookup routed real upstream tool_use blocks back to the unmapped client tool with the wrong input shape — which then failed the client's own input validation (`{"tool":"image","error":"image required"}`) and could trigger a runaway loop if the client retried. Unmapped-fallback mappings now carry `reverseScore: 0`, and `buildReverseLookup` skips any mapping with score 0 entirely. If no legitimate mapping claims a CC tool, the upstream tool_use passes through unchanged — the client sees an honest unhandled-tool case instead of a corrupted-shape masquerade.

  Bash-half fix from v3.10.3 (process/exec collision on Bash) is unchanged and still covered; the new logic generalizes the same "unmapped fallback must lose reverse collisions" principle to every CC fallback slot, not just Bash.

- **`test/hybrid-tools.mjs`** — 4 new assertions covering the Glob-half repro directly (unmapped `image` round-robin'd onto Glob, real Glob tool_use passes through with name preserved and input intact) plus a legitimate-mapping-wins case (`find_files` + `image` sharing Glob's slot, legitimate mapping claims the reverse path).

### Why this release

@tetsuco's #37 and `boeingchoco`'s #36 both reported the same OpenClaw symptom: Bash tool calls returning "Unknown action" and Glob tool calls misrouting to `memory_get` / `image` with validation errors. v3.10.3's `reverseScore: 1` on `process` closed the Bash half. The Glob half stayed open because the pre-fix round-robin fallback didn't distinguish forward-only distribution from reverse-path claiming — both used the same `ToolMapping` shape and both competed for the reverse slot at the same score. v3.12.1 draws that line explicitly.

---

## [3.12.0] - 2026-04-15

### Added — Shim mode (experimental, opt-in)

A second transport for routing CC traffic through dario, alongside the existing proxy. Where proxy mode runs an HTTP server and asks CC to talk to it via `ANTHROPIC_BASE_URL`, **shim mode** injects a `--require` CommonJS payload into a CC child process via `NODE_OPTIONS`, monkey-patches `globalThis.fetch` inside that process, and rewrites outbound `/v1/messages` calls in-place. CC keeps its own OAuth, its own retry/streaming machinery, its own TLS — dario only intercepts the request body (template replay) and the response headers (billing attribution).

The point: detection cost. Anthropic can fingerprint a proxy via TLS, headers, IP, or `BASE_URL` env. They can't easily detect a fetch monkey-patch from inside their own process without shipping signed-binary integrity checks against `globalThis`, and even then the shim runs *before* CC code loads, so it could patch the integrity check too. This is "get ahead of Anthropic" part 2 — part 1 was live fingerprint extraction in v3.11.0.

**Why it's not the new default.** dario's value prop is "one endpoint, every provider, your tools don't need to change," and that requires an HTTP boundary so the same dario can serve CC + OpenClaw + Hermes + raw curl simultaneously, share an OAuth pool across all of them, do failover, and expose `/analytics` to a dashboard. Shim mode only intercepts the one specific child you spawn; it can't multiplex clients, can't share pool state across separate child processes, and is Node-only — if Anthropic ships CC as a Bun or single-binary build, shim mode is dead and proxy mode is the only path. **Proxy stays the router; shim is the stealth escape hatch.** Pick shim when (a) you're only running CC, (b) you suspect Anthropic is fingerprinting your proxy traffic, (c) you accept the Node-only constraint.

#### What's in this release

- **`src/shim/runtime.cjs`** — hand-written CommonJS payload, ~180 lines. Loaded into the child via `NODE_OPTIONS=--require=...`. Exports nothing user-facing; activated by `DARIO_SHIM=1` (so it's a no-op if dario installs it globally and the child isn't a CC invocation). Patches `globalThis.fetch`, gates on POST + `*.anthropic.com/v1/messages`, replaces `body.system[1]` and `body.system[2]` with the live-fingerprint template's agent identity and system prompt, replaces `body.tools` from the template, and sets fingerprint headers (`user-agent: claude-cli/X.Y.Z (external, cli)`, `x-anthropic-billing-header`, `anthropic-beta`). Failsafe: any internal error falls through to the original fetch — the shim cannot break the host process.
- **`src/shim/host.ts`** — dario-side spawn host. Stands up a unix domain socket (or named pipe on Windows), spawns the user's command with the shim require'd in via `NODE_OPTIONS`, listens for newline-delimited JSON billing relay events from the runtime, and feeds them into the existing `Analytics` class so they show up in `/analytics`-style summaries (request counts and claim distribution; token costs are not recorded by the shim transport because that would require parsing SSE bodies in the child, which is the kind of cost-and-complexity we explicitly chose to avoid).
- **`src/cli.ts`** — new `dario shim [-v] -- <command> [args...]` subcommand. Pass-through stdio, propagates the child's exit code, optional verbose log of relay events at the end. Example: `dario shim -- claude --print -p "hi"`.
- **`src/shim/runtime.cjs` is copied into `dist/shim/`** by the build script (alongside the existing `cc-template-data.json` copy). The host module's `locateShimRuntime()` checks both `dist/shim/runtime.cjs` (production) and `src/shim/runtime.cjs` (dev under tsx).
- **`test/shim-runtime.mjs`** — 26 unit assertions covering the URL gate (literal `anthropic.com` host, suffix-attack rejection, localhost passthrough), the method gate (POST-only), the body rewriter (billing tag preserved, agent identity replaced, system prompt replaced, cache control preserved, tools replaced, messages untouched, model untouched, null on garbage), and the header rewriter (user-agent, billing header, anthropic-beta, existing headers preserved).
- **`test/shim-e2e.mjs`** — 15 cross-process assertions. Spawns a real `node -e` child with the shim CJS require'd in, hits a local HTTP server pretending to be `api.anthropic.com`, and verifies on the wire that the body was rewritten (billing tag preserved, identity/prompt/tools replaced) and that the header rewrite landed (`user-agent: claude-cli/9.9.9-e2e (external, cli)`). Also covers the relay socket transport: child writes a newline-delimited JSON event to the unix socket, host parses it, billing claim is round-tripped end-to-end.

Total test footprint: 241 assertions across 10 files (was 200 across 8). Full `npm test` green.

#### Deferred to v3.12.x / v3.13

- Auto-detect Bun in the child and refuse with a clear error (Bun's `--require` semantics differ; needs verification before claiming support).
- `dario shim --replace claude` global wrapper install (drop a `claude` shim into PATH that re-execs into `dario shim -- /path/to/real/claude`).
- Token cost recording (would require the runtime to parse SSE bodies in-flight; intentionally not in v3.12.0).
- Windows named-pipe coverage in CI (host code paths exist; CI matrix doesn't currently exercise them).
- README section and `--help` example walkthrough.

---

## [3.11.1] - 2026-04-15

### Added — Billing bucket visibility (#34)

- **`src/analytics.ts`** — new `BillingBucket` type and `billingBucketFromClaim()` pure helper that maps the raw `anthropic-ratelimit-unified-representative-claim` header value (`five_hour`, `five_hour_fallback`, `overage`, `api`) to a user-friendly bucket (`subscription`, `subscription_fallback`, `extra_usage`, `api`, `unknown`). `Analytics.computeStats()` now produces `billingBucketBreakdown` (per-bucket counts) and `subscriptionPercent` (share of *classified* requests that hit a subscription bucket — the headline "is dario actually routing me through my subscription?" number) on every `/analytics` summary.
- **`src/proxy.ts`** — the per-request billing log line now leads with the friendly bucket: `billing: subscription (five_hour, overage: 0%)` instead of forcing users to memorize that `five_hour` means subscription. The raw claim is still shown in parentheses for parity with the underlying header.
- **`test/analytics-billing-bucket.mjs`** — 23 assertions covering pure derivation across every enum value (including `null`/`undefined`/garbage → `unknown`), mixed-bucket aggregation (8 subscription + 1 extra_usage + 1 unknown → `subscriptionPercent ≈ 88.89%`), the clean 100% case, the @mikelovatt silent-drain scenario from #34 (10 `overage` requests → `subscriptionPercent === 0`, the alarm), and empty-state divide-by-zero safety.

### Why this release

Closes #34. The original #31 work added the raw `claim` header to logs and analytics, but users still had to know that `five_hour` = subscription and `overage` = paying out of pocket. @mikelovatt's complaint was that dario *appeared* to be routing through his subscription while extra_usage was silently burning his real balance — `subscriptionPercent < 100%` is now a one-glance answer to that question, surfaced in `/analytics` and in the per-request log line.

---

## [3.11.0] - 2026-04-15

### Added — Live fingerprint extraction

- **`src/live-fingerprint.ts`** — new module. At dario proxy startup, spawns the user's own `claude` binary against a loopback MITM endpoint, captures its outbound `/v1/messages` request, and extracts the live agent identity, system prompt, tool definitions, and CC version from the captured body. Writes the result to `~/.dario/cc-template.live.json` with a 24h TTL. Template replay reads the live cache at module init, falling back to the bundled `cc-template-data.json` snapshot only when the live cache is absent.

  This eliminates the "Anthropic ships a new CC, dario is stale for 48 hours" window. Every dario install with CC available self-heals to the current CC fingerprint on next startup. No user action, no flag, no opt-in — it runs in the background on every `dario proxy` launch and never blocks startup. Users without CC installed see the exact same behavior as before.

  The capture uses a single loopback HTTP server on a random high port, returns a minimal-valid SSE stream so CC completes cleanly, kills the child on capture, and writes the result atomically. Hard-timeout is 10 seconds; failures log a one-line warning and fall through to the bundled snapshot. Security boundary: the MITM only accepts 127.0.0.1, only lives for one request, and the child is killed immediately after the body is read. CC's OAuth token never leaves the machine — we hand CC a URL it already trusts because we set `ANTHROPIC_BASE_URL` in its environment.

- **`test/live-fingerprint.mjs`** — 20 assertions covering: happy-path extraction from a synthetic CC-shaped request, version parsing from `x-anthropic-billing-header`, user-agent fallback when the billing header is absent, null-return on malformed bodies (missing system, short system, empty tools), live cache preference over bundled, and bundled fallback when no cache exists.

### Changed

- **`src/cc-template.ts`** — template loading delegates to `loadTemplate()` from `live-fingerprint.ts` instead of reading `cc-template-data.json` directly. The bundled snapshot is still shipped and still loaded when no live cache exists — behavior is a strict superset of pre-v3.11.
- **`src/proxy.ts`** — on `startProxy()`, kicks off `refreshLiveFingerprintAsync()` in the background right before `server.listen()`. Fire-and-forget; errors are swallowed. The refresh result is written to cache for the **next** dario startup, so the first run after this upgrade still uses the bundled snapshot and every subsequent run uses live data.

### Why this release

Fingerprint maintenance has been a manual treadmill: every CC release could in principle shift the agent identity, tool schemas, or the system prompt, and until we updated `cc-template-data.json` any new user would be running a stale template. Live capture makes the treadmill self-service — each user's dario pulls the fingerprint from their own CC install at startup, so template replay is always in sync with whatever CC version is actually installed locally, without any dependency on us shipping updates.

This is part 1 of a two-part "get ahead of Anthropic" plan. Part 2 (shim-mode, NODE_OPTIONS injection into a live CC process, discussed in the architecture notes) is not in this release — it's a larger change and will land as v3.12 opt-in.

---

## [3.10.3] - 2026-04-15

### Fixed

- **`billing: five_hour (overage: ?)` log spam** (`src/proxy.ts`, follow-up to #37). Anthropic omits the `anthropic-ratelimit-unified-overage-utilization` header when the subscription claim fully covered the request and no overage bucket was consumed. Pre-fix, dario treated the missing header as an unparseable value and printed `?`, which looked like a broken parser even though routing was working correctly — every request in @tetsuco's #37 log dump showed `overage: ?` despite the `five_hour` claim being correct.

  Fix: when the overage header is absent and the claim is `five_hour` (or `five_hour_fallback`), display `0%` instead of `?` — the subscription covered the request, so overage consumption is zero by definition. If headers are missing entirely (non-200 responses, server errors), verbose mode now logs `billing: headers absent (status=N)` so the gap in the request numbering is explained instead of silent.

---

## [3.10.2] - 2026-04-15

### Fixed

- **Runaway request loop on OpenClaw / framework clients that preserve trailing assistant turns** (`src/cc-template.ts`, #37). v3.10.1's trailing-turn-drop fix was too aggressive: it popped **any** trailing assistant message, not only empty ones. When an agent framework locally appended its model's reply to conversation state and asked the model to continue, dario stripped the assistant turn from the next upstream request. The model never saw its prior reply, regenerated essentially the same response, dario stripped that, and the loop never terminated. @tetsuco reproduced with a single "check Bash/Glob availability" prompt that resulted in 133 POSTs to `/v1/messages` before hitting rate limits and 500s — billing classification held (`five_hour` on every request), so this was purely a loop, not a reclassification.

  Fix: narrow the post-condition pass to drop **only** trailing messages with empty content (`content: []`), which is what the thinking-strip actually produces for a thinking-only turn. Trailing assistant messages with real text or tool_use content are left intact. The original #36 prefill-rejection case is still covered because the failing shape was specifically `content: []` after the strip.

### Changed

- **`test/hybrid-tools.mjs`** — the v3.10.1 regression case that asserted "trailing assistant with real content is dropped" is inverted to "trailing assistant with real content is preserved", and tagged as #37 to match the regression it now guards against. The thinking-only-drop case and the well-formed-conversation-untouched case are unchanged.

---

## [3.10.1] - 2026-04-15

### Fixed

- **`LLM request rejected: This model does not support assistant message prefill. The conversation must end with a user message.`** (`src/cc-template.ts`, #36). Clients that preserve `thinking` blocks in conversation history (OpenClaw, Hermes) would intermittently hit this error on Opus 4.6 under adaptive thinking + the `claude-code-20250219` beta. Root cause: an interrupted prior turn whose assistant content was thinking-only would be emptied to `content: []` by dario's thinking-strip, then forwarded with the envelope still in place. Anthropic's server interprets a trailing assistant message as a prefill request, and the model/beta combination rejects prefill outright.

  Fix: after the thinking-strip loop, a post-condition pass drops any trailing message that is empty-after-scrub or still has `role: "assistant"`. The client's original shape is not mutated beyond what was already going to be scrubbed, and a well-formed conversation ending on a `tool_result` (user role) is untouched. Credit to @boeingchoco for the reproduction.

### Added

- **`test/hybrid-tools.mjs`** — three regression cases for the trailing-turn fix: thinking-only assistant turn dropped, real-content trailing assistant dropped, well-formed tool-loop conversation untouched.

---

## [3.10.0] - 2026-04-14

Repositioning + new routing primitive. No bug fixes, no breaking changes.

### Added

- **Provider prefix in `model` field** (`src/proxy.ts`). Requests can now use `<provider>:<model>` in the `model` field to force backend routing regardless of model-name regex. Recognized prefixes: `openai:`, `groq:`, `openrouter:`, `local:`, `compat:`, `claude:`, `anthropic:`. The prefix is stripped before the request goes upstream — the backend sees the bare model name.

  Example: `openai:gpt-4o` forces the OpenAI-compat backend; `openrouter:meta-llama/llama-3.1-70b` routes a non-GPT model through the OpenAI-compat backend without modifying the default regex; `claude:opus` explicitly forces the Claude subscription backend.

  Ollama-style names like `llama3:8b` (colon used for tag, not provider prefix) pass through untouched — only recognized prefixes are parsed.

- **`--model` accepts provider prefix** (`src/cli.ts`, `src/proxy.ts`). `dario proxy --model=openai:gpt-4o` applies the prefix to every request server-wide. Useful for one-flag routing override without editing every tool's config. Back-compat: `--model=opus` and full Claude IDs still work as before.

- **`test/provider-prefix.mjs`** — 16 assertions covering prefix detection, stripping, ollama compat, edge cases (empty, uppercase, unknown providers), and path-containing model names (`openrouter:meta-llama/llama-3.1-70b`).

### Changed

- **README repositioned as multi-backend gateway.** The framing shift: dario is a local endpoint your tools point at; backends are swappable adapters behind it. Claude subscription remains the most sophisticated backend (template replay, fingerprint, pool mode), but is now presented as one of several, not the headline identity. Bullet order in "What it is" now leads with OpenAI / OpenAI-compat and places the subscription backend third. "Who this is for" gains a provider-independence audience. "Why switch" gains a provider-independence paragraph. The durable proposition — "your tools point at one URL, backends swap underneath, nothing in your tools changes" — is now the top-line pitch.

### Why this release

A response to the obvious trajectory: Anthropic will keep tightening subscription-shaped routing, and every tightening becomes a dario issue. Provider prefix + gateway framing is the first step toward making dario useful even in a future where the Claude subscription backend degrades. Users with an OpenAI key, a Groq key, a local LiteLLM, or any other OpenAI-compat endpoint get one stable local URL and can route between them with a model-name change. Claude subscription remains fully supported and will continue to get bug fixes — it's just no longer the sole story.

---

## [3.9.6] - 2026-04-14

Fixes [#37](https://github.com/askalf/dario/issues/37) reported by [@tetsuco](https://github.com/tetsuco) on v3.9.3. The `Read`-on-directory symptom from #35 was fixed in v3.9.3, but two related symptoms (`Bash → Unknown action`, `Glob → image handler misroute`) remained under OpenClaw. v3.9.5 resolved the Glob misroute (hybrid mode now drops unmapped tools like `image`). This release resolves the Bash collision.

### Fixed

- **`buildReverseLookup` now resolves ccTool collisions by `reverseScore`** (`src/cc-template.ts`). When multiple client tools map to the same CC tool, the pre-fix two-pass reverse lookup used insertion-order last-wins. OpenClaw declares BOTH `exec` (bash-family, wants `{command}`) AND `process` (action-discriminator, wants `{action}`) as sibling tools — both exported from [`src/agents/bash-tools.ts:8-10`](https://github.com/openclaw/openclaw/blob/main/src/agents/bash-tools.ts) and registered together in the default agent tool set. Both map to CC's `Bash`. Depending on the order OpenClaw emitted them in the request, `process` could win the reverse slot, and every subsequent CC `Bash` tool call came back rewritten to `{action: "<command string>"}` — OpenClaw's process handler saw the command as an action name and threw `Unknown action pwd` / `Unknown action ls` / etc. for every shell call.

  Fix: `ToolMapping` now carries an optional `reverseScore` (default 10). The non-identity pass of `buildReverseLookup` picks the highest-scoring mapping per ccTool instead of last-wins. `process` has `reverseScore: 1` so when it collides with `exec`/`bash`/`shell`/`run`/`command`/`terminal` (all default score 10), the bash-family mapping always wins and CC's Bash tool calls round-trip correctly as `{command: "..."}`.

  Score wins over insertion order in either direction — test covers both orderings of `[exec, process]` and `[process, exec]` to pin this.

### Added

- **5 new collision-resolution tests** in `test/hybrid-tools.mjs`. Declares both `exec` and `process`, emits a CC `Bash` tool_use, asserts the reverse path routes to `exec` and the input carries `command` (not `action`). Both declaration orders tested. Suite total: 38 pass / 0 fail.

## [3.9.5] - 2026-04-14

Second fix for [#36](https://github.com/askalf/dario/issues/36). v3.9.4 fixed the `context-1m` retry loop; this release tackles the hybrid-tool reverse-mapping issues in the same report after pulling OpenClaw's source and reading their actual tool definitions. Two real bugs, one honest design admission.

### Fixed

- **`bash`-family `translateBack` now emits `command`, not `cmd`** (`src/cc-template.ts`). The `bash`, `exec`, `shell`, `run`, `command`, and `terminal` entries in TOOL_MAP were all emitting `{cmd: <CC command>}` on the reverse path. But every real client using one of those tool names — Anthropic's own standard `bash` convention, OpenClaw's `exec` (verified against [apps/shared/.../bash-tools.exec.ts:1340](https://github.com/openclaw/openclaw/blob/main/src/agents/bash-tools.exec.ts) where the handler does `params.command` and throws "Provide a command to start." on missing field) — declares `command` on its schema, not `cmd`. The translation was writing into a field nobody had declared. Changed to emit `{command: ...}` across all six bash-family aliases. `process` still emits `{action}` (OpenClaw's `process` session-manager tool actually wants `action` as the discriminator, verified against `bash-tools.process.ts:127`).

- **Hybrid mode now drops unmapped tools instead of round-robin'ing them onto CC fallbacks** (`src/cc-template.ts`). OpenClaw declares ~50 custom tools (`lobster`, `memory_get`, `memory_search`, `feishu_*`, `discord_*`, ...), none of which are in dario's TOOL_MAP. Pre-fix, the unmapped-tool distributor assigned them round-robin onto `[Bash, Read, Grep, Glob, WebSearch, WebFetch]`. Forward direction: the model saw CC's tool set and called `Grep` with a pattern. Reverse direction: dario renamed `Grep` → `lobster` and handed OpenClaw `{pattern: "..."}` on a tool whose handler expected `{action: "run"|"resume"}` and threw `Unknown action: undefined`. "Glob misrouted to memory_get" was the same mechanism: round-robin collision plus no reverse-shape fidelity.

  The hybrid-mode contract can't support this — adding custom tools alongside CC's set would break the fingerprint that makes hybrid mode worth using in the first place. Honest fix: in hybrid mode, drop unmapped tools at request build time. The model upstream never sees them, never calls them, never corrupts anything. `buildCCRequest` still reports them in the returned `unmappedTools` array so the caller (and future verbose logging) can surface which tools were dropped. **Default mode is unchanged** — round-robin fallback still applies there so existing simple clients don't regress.

### Known limitation (now documented in code)

- **`process`-style action-discriminator tools are fundamentally lossy under any TOOL_MAP translation.** OpenClaw's `process` tool takes `{action: "list"|"poll"|"log"|..., sessionId?, data?, keys?, hex?, literal?, text?, bracketed?, eof?, offset?, limit?, timeout?}`. Flattening the action onto `Bash.command` loses every sibling field, so the model upstream can only ever drive a subset of the tool's functionality. The TOOL_MAP.process entry is still present so the fingerprint check stays green and `process.action` still round-trips correctly for the one field it maps, but a comment now warns that clients with rich discriminator tools should use `--preserve-tools` rather than rely on hybrid mode to do the impossible.

### Added

- **12 new hybrid-tools test assertions** (`test/hybrid-tools.mjs`): exec/bash reverse translation produces `command`, no stale `cmd` field leaks through, hybrid mode drops lobster + memory_get from activeToolMap, default mode still round-robins them (regression guard). Suite total: 33 pass / 0 fail.

### Methodology note

v3.9.4 asked @boeingchoco for OpenClaw's tool schema to diagnose the remaining #36 issues. The user (correctly) pointed out that OpenClaw is open-source on GitHub and the schemas are one `git clone` away. Cloned `openclaw/openclaw` main, grepped for the relevant tool definitions, and the three bugs above were visible within ten minutes. Should not have outsourced that lookup.

## [3.9.4] - 2026-04-14

Fixes a verbose-log flood reported by [@boeingchoco](https://github.com/boeingchoco) in [#36](https://github.com/askalf/dario/issues/36): on accounts without the context-1m beta entitlement, dario was re-sending `context-1m-2025-08-07` with every request, eating a 400/429 + retry round-trip per POST for the whole session.

### Fixed

- **Cache context-1m rejection per account** (`src/proxy.ts`). The first time an account returns a `long context`-shaped 400/429, dario records that on the session's `context1mUnavailable` set (keyed by pool alias, or `__default__` in single-account mode) and skips `context-1m-2025-08-07` from the outgoing `anthropic-beta` header on every subsequent request for that account. Pool failover does not share the flag across accounts — each account proves its own context-1m eligibility on its first request. The verbose log for the rejection now only prints the first time (with `(cached for session)` appended) so long sessions don't spam one rejection line per request.

  Impact: a subscriber on a plan without the long-context add-on was paying ~2× the latency and ~2× the upstream request count for every message. After v3.9.4 they pay it exactly once per account per process lifetime.

### Known limitations (reported in #36, not yet fixed)

- **Hybrid tool mode reverse mapping under OpenClaw still has rough edges.** @boeingchoco's report showed `Bash` returning "Unknown action", `Glob` getting misrouted to an internal `memory_get`, and `Read` being called with a directory path. These look like reverse-mapping (tool-name or tool-shape) mismatches between CC's tool set and OpenClaw's schema, but we need OpenClaw's full tool definition JSON to reproduce. Left #36 open pending that schema.
- **`overage: ?` in verbose logs** is the same response-header-missing symptom as the first-request retry path — expected to mostly resolve itself with the rejection cache above, since subsequent requests go through the normal response-header code path and carry the expected `anthropic-ratelimit-unified-overage-utilization` header.

### Credit

[@boeingchoco](https://github.com/boeingchoco) — third time this user has surfaced a high-value bug (#23, #29, #33 were prior). The full verbose log dump with requests #0 through #24 showed the retry-every-request loop immediately — would have taken much longer to reproduce synthetically.

## [3.9.3] - 2026-04-14

Fixes [#35](https://github.com/askalf/dario/issues/35) reported by [@tetsuco](https://github.com/tetsuco) — `scrubFrameworkIdentifiers` was corrupting filesystem paths that contained a framework name. `/Users/foo/.openclaw/workspace/` was being rewritten to `/Users/foo/./workspace/` because the `\b` word boundary in the identifier regexes fired between `.` and `o`, so the scrub treated the path segment as prose.

### Fixed

- **`scrubFrameworkIdentifiers` now skips matches embedded in path or URL contexts** (`src/cc-template.ts`). The replacement callback inspects the character immediately before and after each match and preserves the identifier when it's adjacent to `.`, `/`, `\`, `-`, or `_` — strong signals that the token is part of a filesystem path, URL, or slug rather than prose. Standalone prose identifiers ("powered by openclaw", "running openclaw with aider") still scrub as before.

  Affected users: anyone running `--hybrid-tools` (or any CC-template path) with a client whose workspace, config, cache, or log directory contains a framework name — OpenClaw's `~/.openclaw/workspace/` is the reproducer, but `/tmp/aider-cache`, `~/.cursor/settings.json`, and similar paths were all at risk of silent corruption on the upstream request.

### Added

- **`test/scrub-paths.mjs`** — 11 assertions covering the path-preservation fix: unix hidden dirs, Windows paths, tilde-expanded paths, URL hosts, aider/cursor path segments, plus prose-scrubbing baselines and mixed path/prose cases. Wired into `npm test`.

### Not changed

- **The FRAMEWORK_PATTERNS list itself** — same identifiers, same order, same `\b` boundaries. Only the replacement strategy changed.
- **System prompt scrubbing semantics** — `CC_SYSTEM_PROMPT` merge, billing header, tool request fingerprint: all unchanged.

### Credit

[@tetsuco](https://github.com/tetsuco) — precise reproducer with the before/after path, OS, node, and dario version. Took under five minutes from issue read to root cause. Thanks for the clean report.

## [3.9.2] - 2026-04-14

Docs-only: tighten three `dario help` flag entries for consistency.

### Changed

- **`src/cli.ts` help text** — `--preserve-tools`, `--hybrid-tools`, and `--host=ADDRESS` rewritten to matching two-line entries. Removes shell-meaningless `#33` reference and "CC fingerprint" jargon from `--hybrid-tools`; expands `--preserve-tools` into a sibling shape so the subscription-routing trade-off is visible in the legend; trims the `--host` block from 5 lines to 2, deferring the `DARIO_API_KEY` LAN-binding warning to README where it's already documented in full.

No behavior change. No code paths touched outside the `help()` string.

## [3.9.1] - 2026-04-14

Windows keychain credential detection. Finishes the Windows arm of the v3.7.0 keychain work ([#30](https://github.com/askalf/dario/pull/30) by [@iNicholasBE](https://github.com/iNicholasBE)) that was explicitly stubbed out. Tracked as item 3 of the v3.8.0+ roadmap.

### Added

- **Windows Credential Manager support in `loadKeychainCredentials`** (`src/oauth.ts`). Modern Claude Code on Windows (via Node keytar) stores OAuth tokens as Generic credentials in Credential Manager with target prefix `Claude Code-credentials`. Dario's `loadCredentials()` now enumerates matching entries on Windows via PowerShell + Win32 `CredEnumerateW`, decodes the UTF-16LE credential blob, and returns the first entry that parses as a valid `{claudeAiOauth: {accessToken, refreshToken}}` shape. Runs under `-NoProfile -NonInteractive -ExecutionPolicy Bypass` with a 5s timeout and `windowsHide: true` so no console flashes.

  Same pattern as the macOS and Linux paths that shipped in v3.7.0: silent fall-through on any failure, so the existing file-based checks (`~/.dario/credentials.json`, `~/.claude/.credentials.json`) still run as the next fallback. Pre-v3.9.1 Windows users were hitting those file fallbacks exclusively — no regression risk for anyone whose CC on Windows writes to disk rather than to the credential manager.

- **Windows keychain branch in `loadCredentials()` probe order.** Unchanged: keychain → dario file → CC file → OAuth flow. The Windows keychain path slots into the existing keychain branch; the surrounding order is untouched.

### Not changed

- **macOS and Linux keychain paths** — identical to v3.7.0/v3.8.x behavior. No edits to the `security find-generic-password` or `secret-tool lookup` branches.
- **File-based credential loading** — `~/.dario/credentials.json` and `~/.claude/.credentials.json` probes run in the same order, with the same semantics.
- **OAuth refresh flow, cache TTL, refresh cooldown, mutex** — all unchanged.
- **All tests pass unchanged**: `test/issue-29-tool-translation.mjs` 28/28 ✅, `test/hybrid-tools.mjs` 24/24 ✅, `test/analytics-recording.mjs` 38/38 ✅, `test/failover-429.mjs` 19/19 ✅.

### Testing notes

Verified locally on Windows 11 Pro:

1. **Build clean** — TypeScript compiles without errors.
2. **PowerShell script standalone** — running the embedded Win32 `CredEnumerate` script against `Claude Code-credentials*` filter on a machine without a CC keychain entry returns `ERROR_NOT_FOUND` (1168), which the PS script swallows and exits with no stdout — exactly the "fall through" behavior the JS caller expects.
3. **`loadCredentials()` smoke test** — on a machine where CC was previously installed but has now been uninstalled, the Windows keychain probe returns `null` and the file-based fallback finds `~/.claude/.credentials.json` as expected.

**Not yet verified against a live CC-keychain-backed Windows install.** If you run CC on Windows and your OAuth tokens are stored in Credential Manager (not in a file), please upgrade to v3.9.1 and report whether `dario login`'s keychain probe picks up your existing session. File an issue if it doesn't — the enumeration filter or UTF-16 decode may need tweaking for edge cases we haven't seen.

### Credit

[@iNicholasBE](https://github.com/iNicholasBE) — the v3.7.0 macOS + Linux keychain work established the code path and the fall-through semantics; v3.9.1 just fills in the Windows slot against the same contract. Thanks also to the broader CC ecosystem for documenting the keytar → Credential Manager storage convention that made this implementation straightforward.

## [3.9.0] - 2026-04-14

**Hybrid tool mode** — resolves [#33](https://github.com/askalf/dario/issues/33), the roadmap item promised to [@boeingchoco](https://github.com/boeingchoco) in the v3.8.1 thread. Keep the CC request fingerprint AND let custom-schema clients see their declared non-CC fields on tool_use responses.

### Background

After the reverse-direction tool parameter translation fix in v3.7.0/v3.7.1, [@boeingchoco](https://github.com/boeingchoco) was still seeing `sessionId is required for this action.` from OpenClaw's validator on the Claude backend. v3.8.1 surfaced `--preserve-tools` as the escape hatch but made the trade-off explicit: the flag preserves the client's schema at the cost of the CC request fingerprint, which is what routes Max/Pro subscription billing. Users with custom-schema workloads who also wanted subscription pricing had no path. Hybrid mode fills it.

The key observation: the "missing" fields are usually **request context** — `sessionId`, `requestId`, `channelId`, `userId`, `timestamp` — values dario already has from the incoming request, not values that need the model's reasoning. So dario can keep the forward path untouched (CC fingerprint preserved, Bash/Read/Grep/Glob/WebSearch/WebFetch sent upstream) and inject context values on the reverse path after `translateBack`. Both constraints satisfied.

### Added

- **`--hybrid-tools` flag** (alias `--context-inject`) in `src/cli.ts`. Mutually exclusive with `--preserve-tools` — the CLI rejects both with a clear error. Threaded through `ProxyOptions.hybridTools` to `startProxy`.

- **`RequestContext` type** in `src/cc-template.ts`. Fields: `sessionId`, `requestId`, `channelId`, `userId`, `timestamp` (ISO 8601). Built once per request in `src/proxy.ts` from `x-session-id` / `x-request-id` / `x-channel-id` / `x-user-id` headers, with fallbacks to the proxy's internal `SESSION_ID` and a generated `randomUUID()`.

- **`CONTEXT_FIELD_SOURCES` map** — a case-insensitive lookup from client-declared field name to `RequestContext` key. Initial set covers snake_case and camelCase variants of `sessionId`, `requestId`, `channelId`, `userId`, `timestamp`, `created_at`, `createdAt`.

- **`injectContextFields(input, clientFields, ctx)`** — the hybrid-mode injection function. Walks each client-declared field, skips any already populated by `translateBack`, looks up the field in `CONTEXT_FIELD_SOURCES`, and fills from `ctx` when matched. No-op when `clientFields` is unset (default mode) or `ctx` is undefined.

- **`ToolMapping.clientFields`** — optional array of top-level field names the client's tool schema declared. Populated in `buildCCRequest` only when `opts.hybridTools` is true; each matched mapping gets a shallow clone so the shared `TOOL_MAP` entries aren't mutated across requests.

- **`test/hybrid-tools.mjs`** — 24 assertions across 6 test cases: default-mode (no injection baseline), hybrid-mode basic injection, snake_case variant, no-ctx no-op, translateBack fields not clobbered, streaming + hybrid end-to-end. All green.

### Changed

- **`reverseMapResponse(body, toolMap, ctx?)`** — now takes an optional `RequestContext`. Passes it into `rewriteToolUseBlock` so hybrid-mode injection runs after `translateBack`. Backward compatible: pre-3.9.0 call sites that didn't pass `ctx` still work as pure reverse-translation.

- **`createStreamingReverseMapper(toolMap, ctx?)`** — same signature extension. The injection point is after the `content_block_stop` path parses the buffered `partial_json` and applies `translateBack`. The `anyNeedsTranslation` fast-path check now also considers `clientFields` so hybrid-mode mappings always take the buffering path (required — injection has to run at end-of-block, not per-chunk).

- **`src/proxy.ts`** — extracts `reqCtx: RequestContext | undefined` once per request (only when `opts.hybridTools` is set). Threads through to both `reverseMapResponse` and `createStreamingReverseMapper`. `buildCCRequest` call updated to pass `hybridTools: opts.hybridTools ?? false`.

- **`src/cc-template.ts` — `buildCCRequest` two-pass tool map construction**. First pass now conditionally clones the shared `TOOL_MAP` entry and attaches `clientFields` from the client's `input_schema.properties` when hybrid mode is active. Zero allocation in default mode.

- **README.md** — new `### Hybrid tool mode` subsection with when-to-use table, how-it-works explanation, and limitations spelled out. The `### Custom tool schemas` subsection links forward to it as the recommended compromise for users who want subscription billing on custom-schema workloads.

- **`npm test`** — adds `test/hybrid-tools.mjs` to the default test runner. Full suite now at 109 assertions across four files (issue-29: 28, hybrid-tools: 24, analytics-recording: 38, failover-429: 19).

### Not changed

- **Default mode behavior is unchanged.** Clients that don't pass `--hybrid-tools` get the exact same forward/reverse path they did on v3.8.1. Zero risk of regression for existing setups.
- **`--preserve-tools` is unchanged.** Still the right answer for clients whose custom fields need the model's reasoning (not just request context).
- **Tool `TOOL_MAP` entries are unchanged.** Same forward/back translations as v3.7.1.
- **Streaming tool_use semantics for non-hybrid clients are unchanged.** The buffering path is the same; only mappings with `clientFields` set take the new injection branch.

### Scope limitations (tracked in #33 for follow-up)

- **Top-level fields only.** Nested object injection (`meta: {sessionId: ...}`) is not supported in v1.
- **Fixed field list.** Arbitrary custom field names (e.g. internal `tenant_id`) are not auto-mapped. File an issue if you need the `CONTEXT_FIELD_SOURCES` map extended.
- **No type coercion.** Injected values are always strings (from headers or ISO timestamps). Clients requiring typed values should use `--preserve-tools`.

### Credit

[@boeingchoco](https://github.com/boeingchoco) — fourth consecutive release with contribution credit. The original #29 report, the v3.7.1 SSE regression catch, the v3.8.1 provider-comparison diagnostic, and now the motivating case for this entire hybrid-mode design. Contributors table in the README updated to reflect the scope of contribution across all four releases.

```bash
npm install -g @askalf/dario@3.9.0
```

## [3.8.1] - 2026-04-14

Documentation release. No code change. Surfaces [`--preserve-tools`](README.md#custom-tool-schemas) as the first-class answer for clients whose tool schemas carry fields CC's schema doesn't — credit to [@boeingchoco](https://github.com/boeingchoco) for the diagnostic work on [#29](https://github.com/askalf/dario/issues/29) that surfaced the discoverability gap.

### Background

[#29](https://github.com/askalf/dario/issues/29) originally surfaced as a reverse-direction tool parameter translation bug, fixed in v3.7.0 and v3.7.1. After upgrading to v3.7.1, [@boeingchoco](https://github.com/boeingchoco) reported that OpenClaw still failed with `sessionId is required for this action.` on the Claude backend — but the same OpenClaw install worked fine against `openai-codex/gpt5.4` and `github-copilot/claude-sonnet-4.6` through dario's OpenAI-compat backend. Same channel, same tools, same validator.

That provider-comparison evidence was the whole key: the `sessionId` failure isn't a tool-translation bug, it's the fundamental design of the CC-template path. `buildCCRequest` substitutes the client's tool schema with CC's `Bash/Read/Grep/Glob/WebSearch/WebFetch` definitions so the outgoing request looks like a real CC call on the wire (the fingerprint that lets subscription billing match the request to a Max/Pro plan). The side effect: fields the client's schema declares but CC's doesn't — `sessionId`, channel-bound context tokens, custom request ids — never reach the model, because the model never sees them in the schema it's asked to populate. The reverse mapper rebuilds the tool call without those fields, and a strict client validator rejects.

`--preserve-tools` has existed since v3.6.0 as the escape hatch: skip the CC tool remap entirely, pass the client's schema through to the model unchanged, accept that the CC fingerprint is gone and the request may bill as API usage rather than subscription usage. The flag was documented as one line in the proxy-flag table — not nearly enough to be findable by someone hitting exactly the problem it solves.

### Changed

- **README.md — `--preserve-tools` flag entry rewritten** with the required-for-custom-schemas hint and a link to the new subsection below. A user who hits `sessionId is required` now has a discoverable path from the proxy-flag table directly to the explanation.

- **README.md — new "Custom tool schemas" subsection** (between "Streaming, tool use, OpenAI-SSE" and "Library mode") explaining:
  - What the default CC tool substitution does and why it exists (the subscription fingerprint)
  - What fails when your client's tools have fields CC's schema doesn't
  - The symptom — tool calls stripped down, validator rejects, *only* on dario's Claude backend
  - The fix — `dario proxy --preserve-tools`
  - The trade-off — loss of the CC fingerprint, subscription billing may fall back to API pricing on that endpoint
  - The openai-compat backend is unaffected (it forwards tool schemas byte-for-byte)
  - The hybrid mode that keeps the fingerprint *and* passes unmapped client fields is on the roadmap

### Not changed

- `src/cc-template.ts`, `src/proxy.ts`, `src/openai-backend.ts` — no behavior change anywhere in the request path. This release is README-only.
- `--preserve-tools` itself — same flag, same semantics, same code path since v3.6.0. Only its documentation changed.
- All test suites pass unchanged. `test/issue-29-tool-translation.mjs` — 28/28 ✅.

### Credit

[@boeingchoco](https://github.com/boeingchoco) now cited in three consecutive releases: the original [#29](https://github.com/askalf/dario/issues/29) report (v3.7.0), the v3.7.1 regression catch, and the provider-comparison diagnostic that drove this docs release. The kind of depth-of-reporting any project maintainer would be lucky to see once.

## [3.8.0] - 2026-04-14

Two features that have been in the backlog since v3.5.0: real analytics data in pool mode, and inside-request 429 failover.

### Added

- **Analytics recording wired into all response paths** (`src/proxy.ts`). The `Analytics` class and `/analytics` endpoint shipped in v3.5.0 but `analytics.record()` was never called — the endpoint returned structural placeholders with zero data. v3.8.0 wires `record()` into every response path:
  - **Non-streaming**: parses usage from the buffered response body using `Analytics.parseUsage()` (already existed) and records after `res.end()`.
  - **Streaming**: accumulates `input_tokens` / `cache_read_input_tokens` / `cache_creation_input_tokens` from the `message_start` SSE event and `output_tokens` from `message_delta` in a parallel analytics decode loop (separate `TextDecoder`; does not touch the bytes written to the client). Records after `res.end()`.
  - **429 / error paths**: records with zero token counts so failure rates are visible in `/analytics`.
  - **OpenAI-compat path**: records with `isOpenAI: true` using the token counts extracted from the Anthropic response (the compat backend translates back to Anthropic format before returning).
  - Analytics are still only active in pool mode (`accountsList.length >= 2`) to match the existing guard — single-account mode still returns the `{mode: "single-account"}` placeholder.

- **Inside-request 429 failover for pool mode** (`src/proxy.ts`, `src/pool.ts`). Pool mode previously only failed over *between* requests: if account A 429'd, the *next* request routed to account B, but the *current* request returned a 429 to the client. v3.8.0 adds a `dispatchLoop: while (true)` around the upstream fetch. On a 429, the loop checks `pool.selectExcluding(triedAliases)` before surfacing the error. If another account is available, it swaps the `Authorization` and `x-claude-code-session-id` headers and retries with the buffered request body (already held in memory since v3.5.0). The loop is bounded to `pool.size` iterations to guarantee termination. `pool.selectExcluding` extended from `(alias: string)` to `(excluded: Set<string>)` to support multi-account exclusion cleanly.

### Changed

- **`AccountPool.selectExcluding(excluded: Set<string>)`** (`src/pool.ts`). Signature changed from single-alias string to a Set of aliases. The method is internal (only called from `proxy.ts`). Existing callers (only the failover loop) updated accordingly.

### Test results

- `test/issue-29-tool-translation.mjs` — 28/28 ✅ (unchanged)
- `test/analytics-recording.mjs` — 38/38 ✅ (new: unit tests for `Analytics.parseUsage()`, `record()`, `summary()`, error rates, per-account/per-model breakdown, streaming 429 records)
- `test/failover-429.mjs` — 19/19 ✅ (new: unit tests for `selectExcluding(Set)`, multi-alias exclusion, rejected-account skipping, full failover simulation)

Live e2e tests (`npm run e2e`, `npm run compat`) deferred until pool-mode account is available for testing.

## [3.7.2] - 2026-04-14

Security hardening release. Two CodeQL alerts filed against v3.7.1 — one `js/clear-text-logging` error and one `js/stack-trace-exposure` warning — both fixed with minimal-surface patches. No behavior change for any working path.

### Fixed

- **`js/clear-text-logging` (src/cli.ts:293).** `dario backend list` displayed API keys as `${first_3}...${last_4}` as a human-readable identifier. CodeQL's taint tracker (correctly, by policy) treats partial disclosure as disclosure — and it's right: a 7-character window from a 48-character key is more than enough to narrow a brute-force attempt against a known prefix family, and there's no defensible reason to show any substring of an API key in the first place. Fix: the list command now always prints `***` for the redacted column. Backend name and baseUrl are more than enough to tell backends apart.

- **`js/stack-trace-exposure` (src/openai-backend.ts:179).** The OpenAI-compat backend's upstream-error path constructed a 502 response body that included `err instanceof Error ? err.message : String(err)`. `Error.message` can leak internal paths, module names, and stack fragments (DNS errors in particular include the upstream hostname and the resolver's internal state). Fix: the error detail now logs to `console.error` server-side only (gated on `verbose`), and the 502 response body returns a generic `{error, backend}` payload to the client. Operators running `dario proxy --verbose` still see the underlying cause in their logs; clients never do.

### Not changed

- No behavior change for the CLI `dario backend add` flow. API keys are still stored at `~/.dario/backends/<name>.json` with `0600` permissions — that path is unchanged.
- No behavior change for successful upstream responses on the OpenAI-compat backend. The response body, headers, and streaming semantics are unchanged.
- No behavior change for the Claude-subscription backend. Tool-use parameter translation, pool mode, template replay — all unchanged.

### Test results

- `test/issue-29-tool-translation.mjs` — 28/28 ✅ (unchanged, tests the Claude backend path which this release doesn't touch)

## [3.7.1] - 2026-04-14

Regression fix for the v3.7.0 streaming reverse mapper. Reopens and then closes [#29](https://github.com/askalf/dario/issues/29) (reported by [@boeingchoco](https://github.com/boeingchoco)).

### Fixed

- **Streaming reverse mapper emitted malformed SSE event groups.** v3.7.0's `createStreamingReverseMapper` handled the synthetic-delta-plus-stop emission for buffered tool_use blocks as two `data:` lines joined by a single `\n` with no blank-line separator. SSE parsers concatenate consecutive `data:` lines within one event into that event's data, so downstream clients (including the Anthropic SDK's streaming parser in `@anthropic-ai/sdk/src/core/streaming.ts`) saw one event whose data was two JSON objects joined by a newline. `JSON.parse(...)` threw `Could not parse message into JSON`, which is exactly the error [@boeingchoco](https://github.com/boeingchoco) hit after upgrading to v3.7.0 and running the same OpenClaw workload that originally surfaced #29. The v3.7.0 unit test had a false-positive validation: it split the mapper's output on `\n` and filtered for `data: ` lines, which inadvertently treated the malformed multi-line data event as two separate events (since each line on its own was valid JSON). Real SSE parsers don't do that, and the Anthropic SDK parser in particular throws the moment it hits the concatenated-JSON payload.
- **Orphan `event:` header lines** from swallowed tool_use delta events. v3.7.0 processed SSE one line at a time, so when a `content_block_delta` was buffered for end-of-block translation, only the `data:` line was swallowed — the preceding `event: content_block_delta` header line passed through to the client as an empty event with no payload. Harmless for Anthropic SDK (which skips events without data) but wrong and confusing under stricter SSE parsers.

### Changed

- **`createStreamingReverseMapper` rewritten to process SSE event groups, not individual lines.** The mapper now splits its accumulated buffer on blank lines (`\n\n` — the SSE event-group separator) and processes each complete event as a unit. When a buffered `content_block_delta` is swallowed, its entire event group (header line + data line) is dropped together — no more orphan headers. When the `content_block_stop` emission needs to produce a synthetic delta followed by the stop event, it returns two complete event groups joined by `\n\n`, and the outer buffer writer appends one more `\n\n` after the final event. Every emitted event is framed correctly per SSE spec and parses cleanly in the Anthropic SDK's streaming parser.
- **`test/issue-29-tool-translation.mjs` gained a real SSE parser** (`parseSseEvents`) that splits on blank lines and validates each event group the way a real client parser would — including concatenating multi-line `data:` within an event, which is what the v3.7.0 bug exploited. The test now asserts that every emitted event group parses as valid JSON (regression guard for this exact class of bug), that each logical event carries its own `event:` header, and that passthrough events (`message_start`, `message_stop`) still flow through unchanged. 28 assertions total, all green.

### Test results

- `test/issue-29-tool-translation.mjs` — 28/28 ✅ (up from 21 in v3.7.0; 7 new assertions specifically guard the SSE event-group framing)
- `test/compat.mjs` — 10/10 ✅ (including streaming tests against a live proxy running the v3.7.1 code)
- `test/e2e.mjs` — 12/12 ✅
- Stealth suite — same pre-existing `five_hour` vs `seven_day` and effort-ratio failures we've documented in the [#32 discussion](https://github.com/askalf/dario/discussions/32); unrelated to this release.

### Compatibility

No public API changes. No behavior change for clients that were working on v3.7.0 (they were primarily non-streaming tool-use clients, which use `reverseMapResponse` rather than the streaming mapper). The streaming tool-use path is the one that was broken, and it's the one this release fixes.

## [3.7.0] - 2026-04-14

Two community-driven fixes. macOS keychain credential detection (PR #30 by [@iNicholasBE](https://github.com/iNicholasBE)) and reverse-direction tool parameter translation (#29, contributed by [@boeingchoco](https://github.com/boeingchoco)).

### Fixed

- **macOS keychain credential detection** ([#30](https://github.com/askalf/dario/pull/30) by [@iNicholasBE](https://github.com/iNicholasBE)). Modern Claude Code versions (since ~1.0.17) store OAuth tokens in the OS credential store instead of `~/.claude/.credentials.json`. Dario's `loadCredentials()` only checked file paths, so on macOS it never found existing CC credentials and always fell through to its own OAuth flow even when CC was installed and logged in. Adds `loadKeychainCredentials()` as a fallback after the file-based checks. macOS path uses `security find-generic-password -s "Claude Code-credentials" -w`. Linux path uses `secret-tool lookup service "Claude Code-credentials"` for systems with libsecret. Windows is explicitly stubbed for a follow-up. Calls use `execFile` (not shell) with a 5s timeout, validate the parsed payload has `claudeAiOauth.accessToken` shape, and fall through silently on any failure so the existing OAuth flow still runs as the final fallback.

- **Reverse-direction tool parameter translation** ([#29](https://github.com/askalf/dario/issues/29), reported by [@boeingchoco](https://github.com/boeingchoco)). The forward-direction tool mapping (client tool name → CC tool name + parameter shape) had `translateArgs` callbacks per mapping that rewrote client args into CC's parameter shape before the upstream request. The reverse direction (CC tool_use response → client tool name + parameter shape) only rewrote the **name**, not the **parameter shape**, which left the client receiving tool calls in CC's parameter format against its own validator's schema. For OpenClaw and similar agent frameworks that map their native tools (`process`, `read`, `memory_get` with parameters `action`/`path`/`path`) onto CC's tools (Bash, Read, Glob with parameters `command`/`file_path`/`pattern`), the resulting mismatch caused hard validation errors that prevented any tool execution. Fixed by:

  - Adding `translateBack` callbacks to every non-trivial entry in `TOOL_MAP`, each producing the *primary* client field name from the forward function's `||` chain. For example, the `process` mapping forward function `(a) => ({ command: a.action || a.cmd || '' })` gets a reverse `(a) => ({ action: a.command ?? '' })`.
  - Rewriting `reverseMapResponse` to be JSON-aware: it now parses the upstream body, walks the `content` array, and applies each mapping's `translateBack` to every `tool_use.input` block. Unparseable bodies (errors, partial chunks) pass through unchanged.
  - Adding `createStreamingReverseMapper` for SSE responses. Tool_use input arrives as `input_json_delta` partial_json fragments that don't form valid JSON until `content_block_stop`. The streaming mapper buffers fragments per content block, parses the assembled input on stop, applies `translateBack`, and emits a single synthetic delta with the translated input followed by the original stop event. Trade-off: clients that consume tool_use input as it streams will see it arrive at end-of-block instead of character-by-character. For tool input (typically <1KB) that's acceptable; the alternative is the validation-error class this fix exists to eliminate. Clients that need streaming tool input fidelity can use `--preserve-tools` to skip the entire forward/reverse mapping layer.

### Added

- **`test/issue-29-tool-translation.mjs`** — self-contained regression test for the #29 fix. Builds a tool map from a fabricated OpenClaw-style client request, simulates upstream Anthropic responses (both non-streaming and streaming, including a byte-by-byte split-mid-line stress case), and asserts the translated output contains the client's parameter shape rather than CC's. Runs in-process without OAuth or a live proxy, so it executes on a fresh checkout. 21/21 assertions green at v3.7.0.
- **`npm test`** wired to run the regression test by default. The pre-existing `npm run e2e` and `npm run compat` continue to require a live proxy and OAuth credentials.
- **`ToolMapping` interface exported** from `cc-template.ts` for type narrowing in `proxy.ts` and for downstream consumers that want to inspect the active tool map.

### Test results

- `test/issue-29-tool-translation.mjs` — 21/21 ✅ (new)
- `test/compat.mjs` — 10/10 ✅ (covers tool use, streaming, OpenAI compat — the surface this release touches)
- `test/e2e.mjs` — 12/12 ✅
- `test/stealth-test.mjs` — 6/11 — the 5 failures are pre-existing test infrastructure issues unrelated to this release (subscription-window state in the test account has rolled from `five_hour` to `seven_day` after sustained development traffic, and the high-vs-medium effort ratio test is a known noisy heuristic). Same pattern as v3.4.5 and v3.5.0 release tests; not a regression.

### Compatibility

No public API removed. `ToolMapping` is now exported but was previously the same shape internally. Single-account dario users see no behavior change. Pool-mode users see no behavior change. OpenClaw / Hermes / Aider / any client that was hitting the parameter mismatch should see immediate fix on upgrade with no config changes required.

## [3.6.1] - 2026-04-13

Docs-only release to ship the full positioning rewrite that should have landed with v3.6.0. No code changes; functionally identical to v3.6.0.

### Changed

- **Full README rewrite around the multi-provider story.** Dario's identity is no longer "Claude subscription proxy" — it is "a local LLM router, one endpoint on your machine, every provider behind it." The Claude subscription path is now framed as one of several backends (and the most thoroughly developed one), not as dario's primary purpose. The OpenAI-compat backend shipped in v3.6.0 is now above the fold, not tucked into a section near the end. The "Who this is for" block, first use case, "Why switch" self-qualifier, and quickstart all lead with the multi-provider reality instead of the Claude-only legacy framing.
- **`package.json` description** updated from "Use your Claude subscription as an API. No API key needed. Local proxy for Claude Max/Pro subscriptions." to "A local LLM router. One endpoint, every provider — Claude subscriptions, OpenAI, OpenRouter, Groq, local LiteLLM, any OpenAI-compat endpoint — your tools don't need to change." This change is visible on the npm package page.
- **`package.json` keywords** reordered and expanded: `llm`, `llm-router`, `multi-provider`, `openai-compat`, `openrouter`, `groq`, `litellm`, `ollama` added alongside the existing Claude-centric keywords. Search discoverability was previously anchored on Claude-only terms.
- **README contributor row, FAQ entries, trust table, and all internal links preserved.** The structural spine (Nathan-widjaja's promise → who → first use → why switch → proof) from #21 is kept intact; content inside each section was rewritten around the new backends-first framing.

### Why ship this as a separate release

The v3.6.0 code shipped multi-provider routing but the README still positioned dario as a Claude proxy with multi-provider as a feature. That mismatch meant anyone landing on npm or GitHub would read the wrong story about what dario is, even though the binary they'd install was correct. A docs-only release is the right tool for fixing that — the running bits are unchanged, npm's package page updates, and anyone installing v3.6.1 gets the same runtime as v3.6.0 with the right narrative.

No behavior change, no migration required, nothing deprecated.

## [3.6.0] - 2026-04-13

Multi-provider routing. Dario stops being Claude-only.

### Added
- **Secondary OpenAI-compat backend.** `dario backend add openai --key=sk-...` configures an OpenAI-compat endpoint that dario routes GPT-family model requests to. Works with any OpenAI-compatible provider — OpenAI, OpenRouter, Groq, a local LiteLLM, Ollama's OpenAI-compat mode — via `--base-url=https://your-provider/v1`. Credentials stored at `~/.dario/backends/<name>.json` with mode 0600. Multiple backends can be listed and removed independently.
- **`dario backend` CLI.** `dario backend list`, `dario backend add <name> --key=<api-key> [--base-url=<url>]`, `dario backend remove <name>`.
- **Routing branch in the proxy.** When an OpenAI-compat backend is configured and a request arrives at `/v1/chat/completions` with a GPT-family model name (`gpt-*`, `o1-*`, `o3-*`, `o4-*`, `chatgpt-*`, `text-davinci-*`, `text-embedding-*`), dario forwards the request as-is to the backend's `baseUrl`, swaps the Authorization header to the configured API key, and streams the response back. No template replay, no identity injection, no Claude-side processing — the client is already speaking OpenAI format, the backend is OpenAI-compat, dario is just the local router.
- **Programmatic API:** `listBackends`, `saveBackend`, `removeBackend`, `getOpenAIBackend`, `isOpenAIModel`, and `BackendCredentials` exported from `@askalf/dario` for library users.

### Why
Per-request template replay, framework scrubbing, and multi-account pool routing all reduce dario's exposure to Anthropic's classifier, but they keep dario in a 1:1 game with one vendor — every move Anthropic makes requires a counter-move in dario. Adding a second provider changes the game board: when dario speaks to Claude *and* OpenAI (and any OpenAI-compat endpoint — OpenRouter, Groq, self-hosted LiteLLM, local Ollama), the value proposition stops being "beat the Claude classifier" and starts being "the local router between any LLM and any tool on your machine." If Anthropic tightens a knob, traffic for affected workloads shifts to another backend. If they ship their own subscription-via-API, the Claude backend simplifies and keeps working. Dario wins either way.

This release is the smallest clean slice of that architecture: one secondary backend, one routing branch, zero change to the existing Claude path.

### Not in this release
- **Cross-format translation.** Requests at `/v1/messages` (Anthropic format) with GPT-family model names fall through to the existing Claude-side handling (where they map to Claude equivalents). Anthropic→OpenAI request translation, including tool_use format conversion, lands in a follow-up.
- **Multiple simultaneous openai-compat backends.** Only the first configured backend is active for routing. Per-model backend selection (`gpt-*` → OpenAI, `llama-*` → Groq, `mixtral-*` → OpenRouter) is a follow-up release.
- **Fallback rules.** "If Claude 429s, use Gemini" is a v3.7.0+ goal. v3.6.0 ships the routing plumbing; fallback logic ships on top of it.

No behavior change for Claude-only users. Pool mode and everything else from v3.5.0 keeps working unchanged. Secondary backends are additive.

## [3.5.0] - 2026-04-13

Multi-account pool mode — the first new user-visible capability since template replay.

### Added
- **Multi-account pool mode.** Dario can now manage multiple OAuth accounts and route requests by per-account headroom. Pool mode activates automatically when `~/.dario/accounts/` contains 2+ entries. Single-account dario (the default) is unchanged and keeps using `~/.dario/credentials.json`.
- **`dario accounts` CLI.** New subcommand group: `dario accounts list`, `dario accounts add <alias>`, `dario accounts remove <alias>`. Each account runs its own PKCE OAuth flow — using the same auto-detected CC OAuth config the single-account path uses, not a hardcoded client_id — and lives in `~/.dario/accounts/<alias>.json`. Accounts refresh on independent 15-minute background ticks.
- **`GET /accounts` endpoint.** Read-only JSON snapshot of the pool: per-account utilization (5h and 7d), billing claim, status, request count, token TTL. Returns `{mode: "single-account", accounts: 0}` when pool mode is not active.
- **`GET /analytics` endpoint (pool mode).** Per-account and per-model stats, utilization trends in 5-minute buckets, burn-rate estimates, window-exhaustion predictions. Infrastructure scaffolded in this release; request-recording hook lands in v3.5.1 along with the full failover work.
- **Programmatic pool API.** `AccountPool`, `parseRateLimits`, `loadAllAccounts`, `addAccountViaOAuth`, `refreshAccountToken`, `Analytics`, and related types exported from `@askalf/dario` for library users.

### Changed
- **Pool-mode request dispatch.** When pool mode is active, every incoming request picks the account with the highest headroom (`1 - max(util5h, util7d)`) and uses that account's access token and device identity for the upstream call. After the response returns, the account's rate-limit snapshot is updated from the response headers so the next selection reflects fresh utilization. A 429 from the upstream marks the account `rejected` and routes subsequent requests elsewhere until reset.
- **Session ID handling.** Pool mode uses a per-account stable session ID (one per account per proxy lifetime). Single-account mode continues to rotate the session ID per request exactly as before. No behavior change for single-account users.

### Ported from mux
Three modules from `askalf/mux` lifted into dario with minimal adaptation:

- `src/pool.ts` — headroom-aware account selection, failover target selection (`selectExcluding`), request queueing when all accounts are exhausted, drain-on-headroom loop. ~270 lines.
- `src/accounts.ts` — per-account credential storage, independent OAuth refresh lifecycle, PKCE flow using dario's auto-detected CC OAuth config (not the hardcoded dev client_id mux was shipping). ~270 lines.
- `src/analytics.ts` — rolling request history, per-account and per-model stats, burn-rate prediction, exhaustion estimates. ~320 lines.

### Known scope for v3.5.1 (not in this release)
- **Request-path 429 failover.** v3.5.0 wires pool mode for headroom-aware selection *across* requests and marks accounts rejected when they 429, so the *next* request routes to a different account. It does not yet retry a single in-flight request against the next account when that request 429s — if an account 429s mid-request, that request returns the enriched 429 to the client, and subsequent requests go to a different account. Full inside-request failover ships in v3.5.1.
- **Analytics recording.** The `/analytics` endpoint is live and the `Analytics` class is in place; hooking `analytics.record()` into the proxy response path ships alongside the failover work in v3.5.1.

No behavior change for single-account dario. Pool mode is opt-in by adding a second account.

## [3.4.6] - 2026-04-13

### Changed
- **Full README rewrite** — Positioning pass using [@nathan-widjaja](https://github.com/nathan-widjaja)'s structure from #21 as the baseline. Top-of-page now leads with a one-line promise, a who-this-is-for block, a first use case, and a self-qualifier "Why switch" section before any mechanics. Dario is explicitly framed as "the local bridge for your Claude subscription — standalone today, also the local edge of [askalf](https://askalf.org) when your workload outgrows a single subscription." Standalone mode remains the first-class default; askalf linkage is the progression rather than the requirement.
- **Removed** the AI-reviews social-proof block and the vs-competitors collapsible table. Both were scrolling past the first-screen buyer question rather than helping it land.
- **Condensed** the per-tool usage sections (Hermes/OpenClaw/Cursor/Continue/Aider) into a single OpenAI-compatible block with a note that anything accepting an OpenAI base URL works. The Python, TypeScript, curl, and streaming examples stay.
- **Surfaced** the #23 session-level-classifier FAQ entry (added in v3.4.5) alongside the existing rate-limit entry so anyone hitting the same wall finds the answer without scrolling past the full mechanics section.
- **Added** a "From standalone to askalf" section that explicitly names the capabilities linkage would add (multi-account pooling, session shaping, browser/desktop control, scheduling, persistent memory) and reserves `dario link` as the command that will pair a local instance with an askalf account once the bridge endpoint is live.

No behavior or code changes — this release exists to update the npm-published README to match the repo. Functionally identical to 3.4.5.

## [3.4.5] - 2026-04-13

### Fixed
- **Framework identifiers are now scrubbed from message content, not just the system prompt** (follow-up to #23) — `FRAMEWORK_PATTERNS` was previously only applied to `systemText` in `buildCCRequest`, so a framework name like `OpenClaw` or an OC-specific tool-prefix like `sessions_get` inside a user message or `tool_result` block passed through to upstream unchanged. The scrub now covers string message content, `text` blocks, and `tool_result` content in both string and array forms. Logic factored into an exported `scrubFrameworkIdentifiers()` helper.
- **Broadened fingerprint pattern list** — Added `roo-cline`, `big-agi`, `librechat`, `typingmind`, `claude-bridge`, and the `sessions_*` tool-name prefix (flagged as an OC fingerprint during the #23 diagnostic work). Compound patterns run before single-word ones so compound matches can't be partially eaten by the more general rules.
- **Additional orchestration tag names** in the proxy-level sanitizer: `agent_persona`, `agent_context`, `tool_context`, `persona`, `tool_call`. These are inline tags some agent frameworks inject into message content that would otherwise survive to upstream.

### Changed
- **README positioning pass** — Dario is now framed as the *per-request layer* throughout, with session- and account-level concerns routed explicitly to askalf. The "Detection resistance" row is scoped to the per-request level. The askalf section was rewritten from defensive ceiling language to active scope definition — dario and askalf solve different layers, and solving session-level concerns at the per-request layer is a category error. New FAQ entry directly answers "my multi-agent workload got reclassified to overage, why?" by naming the classifier mechanism, crediting the #23 diagnostic work, and routing session-layer shaping to askalf.

## [3.4.4] - 2026-04-13

### Fixed
- **OAuth scope list was incomplete — `dario login` could fail on authorize with the v3.4.3 scanner.** The v3.4.3 OAuth scanner returned 4 scopes (`user:profile user:inference user:sessions:claude_code user:mcp_servers`) because its scope-detection regex anchored on the string `"user:profile "` and happened to match an error-message string literal inside the CC binary (used by `claude setup-token` help output) rather than the real scope array. Real CC's normal `claude login` flow uses the `n36` scope union, which is 6 scopes including `org:create_api_key` and `user:file_upload`. The prod `client_id` enforces the correct scope set, so the short list from v3.4.3 was rejected by the authorize endpoint for any user who upgraded and tried to log in fresh. Removed scope auto-detection from the scanner entirely (the real scope array is stored as a constant-reference array in minified JS, where the first two elements are variable references rather than literal strings, so no regex can reliably extract it). Scope list is now hardcoded to the full 6-element `n36` union in the scanner's fallback. Scopes rarely change across CC releases; hardcoding is more reliable than scanning.
- **Cache file renamed to `~/.dario/cc-oauth-cache-v3.json`** — invalidates v3.4.3 caches that were populated with the wrong 4-scope list. On first run after upgrade, dario re-scans and writes the correct value. No manual cleanup required.

### Added
- **Client-disconnect abort on upstream fetches** — When a client disconnects mid-response (browser tab closed, OpenAI-compat tool killed, network blip), dario now aborts the upstream fetch to Anthropic so quota isn't wasted on responses nobody will read. Previously dario would keep streaming from Anthropic until the 5-minute upstream timeout fired. Single `AbortController` per request covers both the timeout and the client-disconnect abort. Catch block differentiates timeout/client-close/other so each gets the right response (504 / silent / 502). Pattern ported from openclaw-claude-bridge's subprocess lifecycle handling, adapted for dario's HTTP-proxy shape.

### Changed
- **README and OAuth E2E test updated to match the v3.4.3 scanner semantics** — earlier versions of this test still asserted against the deprecated cache path and inverted the client_id assertions. All 15 checks now pass against a real CC 2.1.104 binary.
- **CI actions bumped** — `actions/checkout@v4` → `@v5` and `actions/setup-node@v4` → `@v5` across `ci.yml`, `publish.yml`, `codeql.yml`. Clears a Node 20 deprecation warning we saw during the v3.4.3 publish run. Previously on v4 which still ran on Node 20.
- **3.4.1 CHANGELOG entry tightened** — the `--cli` removal description was over-explained in a prior docs commit; now reads as a tight summary of why our specific implementation was removed.

## [3.4.3] - 2026-04-13

### Added
- **`--host` flag / `DARIO_HOST` env var** — Override the bind address. Default stays `127.0.0.1` so the out-of-the-box behavior is unchanged. Set to `0.0.0.0` to accept LAN connections, or to a specific IP (e.g. a Tailscale interface) to bind selectively. When binding to anything non-loopback, dario prints a warning at startup reminding you to set `DARIO_API_KEY` — otherwise any host that can reach the port can proxy requests through your OAuth subscription. (#20)
- **`DARIO_CORS_ORIGIN` env var** — Override the browser-CORS `Access-Control-Allow-Origin` value. Defaults to `http://localhost:${port}` so existing setups behave the same. Useful for browser-based clients (open-webui, librechat, etc.) connecting to dario over a Tailscale mesh, which need the CORS origin to match the host they're actually hitting.

### Fixed
- **Critical: OAuth login failures on v3.3.0-v3.4.2** — `dario login` and `dario refresh` have been failing with `Invalid client id provided` / `Client with id [uuid] not found` for a growing number of users over the last 24-48 hours. Root cause: the `cc-oauth-detect.ts` scanner introduced in v3.4.0 anchored on `OAUTH_FILE_SUFFIX:"-local-oauth"` to find the OAuth config inside the installed CC binary, and extracted `CLIENT_ID: 22422756-60c9-4084-8eb7-27705fd5cf9a`. That block turns out to be **dead code** in shipped CC builds — it's the config CC uses when targeting Anthropic's internal localhost dev stack (`http://localhost:8000`/`4000`/`3000` as API hosts), selected only when an internal environment switch returns `"local"`. Shipped CC binaries hardcode that switch to `"prod"` and use the `nh$` config instead, which carries `CLIENT_ID: 9d1c250a-e61b-44d9-88ed-5944d1962f5e`. The scanner was extracting a client_id that CC itself never uses at runtime. Anthropic's authorize endpoint had previously been lenient enough to accept the dev client_id in addition to the prod one; recent tightening on their side started rejecting it, which is why this surfaced as a cliff failure. Credit to @belangertrading who identified the correct client_id in #12 — the earlier rebuttal was mistaken on both directions (switching to `9d1c250a-` does *not* cause `invalid_redirect_uri`; the prod client is registered with `http://localhost:${port}/callback` exactly as dario sends).
- **Scanner re-anchored on `BASE_API_URL:"https://api.anthropic.com"`** — This literal only appears inside the prod config block, so the scanner now reliably lands inside the right object regardless of how the minifier reorders fields across CC releases. Defensive check rejects a scan result if it matches the known-dead dev UUID.
- **Cache file renamed to `~/.dario/cc-oauth-cache-v2.json`** — Invalidates v3.4.0-v3.4.2 caches that pinned the wrong client_id. On first run after upgrade, dario re-scans the installed CC binary and writes the correct value. No manual cache clearing required.
- **Fallback values updated to CC 2.1.104 prod config** — Clients running dario without CC installed locally now fall back to the same values real CC uses, not the dead-code dev values.

### Related
- Likely also resolves #18 (Wysie), #22 (trinhnvgem, iNicholasBE) — same symptom, same root cause.
- Partially resolves #26 — the `credentials.json` missing-`clientId` regression becomes a non-issue once the refresh path reads the correct client_id from the detector rather than expecting it in `credentials.json`.

## [3.4.2] - 2026-04-13

### Added
- **`NotebookRead` tool definition** — Pairs with the existing `NotebookEdit` in the CC template. Added to both `tools` and `tool_names`.
- **Additional client tool aliases** in `TOOL_MAP` — `browser`, `message`, `todo_read`, `notebook_read`, `enter_plan_mode`/`exit_plan_mode`, `enter_worktree`/`exit_worktree`. Each alias routes to a real CC tool that already exists in the template, so third-party agents with non-standard tool names get a clean mapping instead of falling through to the unmapped-tool distributor.

### Fixed
- **`package.json` JSON corruption** — A version-bump helper wrote the file's string representation back out with escaped `\n` instead of real newlines, breaking `npm ci` across the Node 18/20/22 CI matrix. Restored proper formatting.
- **Template tool-list drift from the community tool-mapping PR** — The merged PR added tool definitions for names that aren't part of the real Claude Code tool surface (`Browser`, `TodoRead`, `MCPListTools`, `MCPCallTool`, `TaskCreate`, `TaskUpdate`), and only updated the `tools` array without touching the parallel `tool_names` list, leaving the template internally inconsistent. Removed the non-CC entries so every tool dario advertises to the API matches a real CC tool, and re-synced `tool_names`. Client aliases that previously pointed at the removed names now redirect to the closest real tool (`browser` → `WebFetch`, `todo_read` → `TodoWrite`, etc.).
- **Stray framework reference in `cc-template.ts`** — Replaced the mapping-section header comment with a neutral label.

## [3.4.1] - 2026-04-12

### Removed
- `--cli` / CLI backend mode — Removed. Our implementation proved unreliable in practice: no tool use support, streaming conversion artifacts, and context handling that diverged from real API behavior in multi-turn conversations. The features we added to work around those limitations turned into bug sources faster than they closed the gap. Removed in favor of direct API mode with template replay, which is dario's single supported path going forward.
- **Dead helper functions** — `jsonToSse`, `jsonToOpenaiSse`, `sendCliResponse`, `handleViaCli`, and the CLI auto-fallback branch in the 429 handler. All only reachable through the removed `--cli` mode. ~300 lines of unreachable code.
- **Unused imports** — `spawn`, `writeFileSync`, `unlinkSync`, `tmpdir` (all were CLI-only).
- **Obsolete orchestration tag names** — Removed `tool_exec`, `tool_output`, `skill_content`, `skill_files`, `available_skills` from the tag stripper. These never appeared in real client requests and were carryover from an earlier draft of the sanitization pass.
- **Internal code references in comments** — Stripped references to Claude Code's minified internal function/constant names. Those were useful as working notes during the reverse-engineering pass; nothing to do with what dario does at runtime.

### Changed
- **`proxy.ts` shrank from 1,102 → 837 lines** (~24% smaller) after dead code removal.
- **`detectCli()` → `detectCliVersion()`** — Function now only exists to grab the installed CC version for the per-request build-tag computation. The old name implied a broader "detect CLI availability" role that no longer exists.
- **Rate governor comment** — Rewritten to describe *what* the limit does, not *why* a specific subprocess invocation pattern motivated it.
- **Mode line on proxy startup** — Simplified to 2 states (passthrough vs. OAuth) instead of 3.

## [3.4.0] - 2026-04-12

### Added
- **Auto-detect OAuth config from CC binary** — Dario now scans the installed Claude Code binary at startup and extracts `client_id`, `authorize URL`, `token URL`, and `scopes` directly from the local-oauth config block. Eliminates the "Anthropic rotated the client_id again" class of bugs permanently — dario now stays in sync with whatever CC version the user has installed, forever. See [`src/cc-oauth-detect.ts`](src/cc-oauth-detect.ts).
- **Detector cache** — Scanner results are cached at `~/.dario/cc-oauth-cache.json` keyed by a binary fingerprint (first 64KB sha256 + size + mtime). Cold scan ~500ms, cache hit ~5ms, re-scans only on CC upgrade.
- **Fallback config** — If no CC binary is found or scanning fails, dario falls back to known-good v2.1.104 values so it still works on machines without CC installed.
- **E2E test** (`test/oauth-detector.mjs`) — 12-check validation of the scanner against a real CC binary, including binary-block proof that the detected `client_id` comes from the `OAUTH_FILE_SUFFIX:"-local-oauth"` config block and not the platform-hosted block.

### Fixed
- **Long-context retry now handles HTTP 400** in addition to 429. Anthropic returns the long-context-beta error as 400 for some endpoints (`"long context beta is not yet available for this subscription"`), which was not triggering the existing retry path in v3.3.0. The retry now catches both status codes before auto-retrying without `context-1m-2025-08-07`.

### Technical context
- CC ships **two OAuth client configurations** in one binary: a `-local-oauth` flow (used by clients that run their own localhost callback, like dario) and a platform-hosted flow (used when the callback is on `platform.claude.com`). The two blocks have different `CLIENT_ID` values. Dario must use the `-local-oauth` flow; the scanner anchors on that specific config key to avoid picking up the wrong block.
- Detection is proven against CC v2.1.104. The scanner uses stable string anchors (`OAUTH_FILE_SUFFIX:"-local-oauth"`, `CLAUDE_AI_AUTHORIZE_URL`, `TOKEN_URL`, `"user:profile "`) that are unlikely to change between CC minor versions.

## [3.3.0] - 2026-04-12

### Added
- **`--preserve-tools` mode** — Opt-out of CC tool schema replacement for agent frameworks that rely on their own custom tool definitions. When set, dario keeps the client's exact tool schemas instead of mapping them onto CC's. Use this for agents with bespoke tool parameters that don't fit CC's tool shapes (e.g. deployment tools with `service`/`version` instead of `command`/`description`).
- Corresponding CLI flag and programmatic option (`preserveTools: true`).

### Context
- Default mode (template replay) still remaps client tools to CC's canonical set for maximum detection resistance. `--preserve-tools` is for the subset of agent stacks whose tool semantics get mangled by the remap.

## [3.2.7] - 2026-04-12

### Fixed
- **OAuth login for Max plan accounts (#18)** — Updated OAuth `client_id`, `authorize URL`, and `scopes` to match Claude Code v2.1.104 binary RE:
  - `client_id`: `9d1c250a-…` → `22422756-60c9-4084-8eb7-27705fd5cf9a` (the local-oauth client — see v3.4.0 for why)
  - `authorize URL`: `platform.claude.com/oauth/authorize` → `claude.com/cai/oauth/authorize`
  - `scopes`: removed `org:create_api_key` (Console plan only)
- New users trying to log in with Max plan accounts were getting OAuth errors because the URL/client/scope combination was inconsistent with what CC v2.1.104 actually uses. Existing users with valid tokens are unaffected — only the login flow was broken.

## [3.2.6] - 2026-04-12

### Changed
- **Provenance-attested release** — CI pipeline hardening. No code changes.

## [3.2.5] - 2026-04-12

### Fixed
- **Auto-retry without context-1m on long-context billing error** — When Anthropic returns a 429 with `"Extra usage is required for long context requests"`, dario now automatically retries without the `context-1m-2025-08-07` beta flag. Prevents silent failures on subscriptions without Extra Usage enabled. (v3.4.0 extends this retry to also handle 400 responses.)

## [3.2.4] - 2026-04-12

### Changed
- **1M context is now opt-in via `DARIO_EXTENDED_CONTEXT=1`** — The `context-1m-2025-08-07` beta flag is no longer sent by default because it requires Extra Usage on the Anthropic account. Users who have enabled Extra Usage can turn it back on with the environment variable.

## [3.2.3] - 2026-04-12

### Changed
- **Removed `context-1m-2025-08-07` beta from the default beta set** — It requires Extra Usage to be enabled on the Anthropic account and was causing 400 errors for Max plan users without Extra Usage turned on.

## [3.2.2] - 2026-04-12

### Changed
- **Provenance-attested release** — CI pipeline hardening. No code changes.

## [3.2.1] - 2026-04-12

### Fixed
- **CLI fallback masking 429 errors** — When the API returned 429 and the CLI fallback also failed (e.g. on ARM64 where `claude --print` may not work), dario returned a cryptic 502 instead of the actual rate limit details. Now returns the original 429 with enriched utilization and reset time.

## [3.2.0] - 2026-04-12

### Added
- **Bun auto-relaunch** — If Bun is installed, dario automatically relaunches under Bun runtime. Bun's TLS fingerprint (BoringSSL, cipher suites, extensions) matches Claude Code's runtime exactly. Node.js had a different TLS fingerprint visible at the network level. Set `DARIO_NO_BUN=1` to disable.
- **Session ID rotation** — Each request gets a fresh session ID, matching CC `--print` behavior where each invocation creates a new session. A persistent session ID across many rapid requests was a behavioral signal.
- **Rate governor** — 500ms minimum interval between requests prevents inhuman request cadence. Configurable via `DARIO_MIN_INTERVAL_MS`. CC `--print` takes ~2-3s per invocation — rapid-fire requests don't match any legitimate usage pattern.

## [3.1.1] - 2026-04-12

### Fixed
- **Unicode encoding in template data** — System prompt and tool descriptions had corrupted em-dashes from Windows encoding. Regenerated from MITM capture with correct UTF-8. Byte-exact match confirmed.
- **Haiku 400 error** — `context-1m-2025-08-07` beta was sent unconditionally but is only valid for Sonnet 4.6. Now model-conditional.

## [3.1.0] - 2026-04-12

### Changed
- **Full CC fidelity** — Complete overhaul of template replay. All data now auto-extracted from MITM capture of CC v2.1.104 rather than manually reconstructed.
- **25 tool definitions** from MITM capture (was 11 hardcoded). Includes CronCreate, CronDelete, CronList, EnterPlanMode, ExitPlanMode, EnterWorktree, ExitWorktree, Monitor, RemoteTrigger, ScheduleWakeup, Skill, TaskOutput, TaskStop, TodoWrite.
- **CC's 25KB system prompt** injected as base, client prompt appended (was using client prompt only).
- **Template data** stored as JSON file (`cc-template-data.json`), loaded at runtime for easy updates when CC changes.
- **User-Agent** removed `workload/cron` (CC doesn't send it for standard requests).
- **Billing header** removed `cc_workload` (CC only adds it for actual cron jobs).

## [3.0.4] - 2026-04-12

### Fixed
- **Token refresh spam** — When refresh failed, every subsequent request retried immediately, flooding the console. Added 60s cooldown between retry cycles. Falls back to current token during cooldown.
- **Silent refresh failures** — Now logs HTTP status and response body on refresh failure.

## [3.0.3] - 2026-04-12

### Changed
- **MITM-verified beta set** — Reduced from 14 to exact 8 betas CC actually sends at runtime (was sending 6 extras that CC only adds conditionally). Exact order from MITM capture.
- **Body key order** — Matched to MITM capture: `model, messages, system, tools, metadata, max_tokens, thinking, context_management, output_config, stream`.
- **Removed `temperature: 1`** — CC doesn't send it for Agent SDK requests.

## [3.0.2] - 2026-04-12

### Changed
- **Binary RE of CC v2.1.104** — Reverse-engineered latest binary (built 2026-04-12). Found `cc_workload` field, workload tracking in User-Agent, 7 new beta registrations (2 gated/unreleased).
- **Tool arg translation** — Unmapped tools get arguments translated to match CC tool schemas.
- **Tool distribution** — Unmapped tools spread across Bash/Read/Grep/Glob/WebSearch/WebFetch instead of all becoming Bash.
- **tool_result sanitization** — Strips non-standard fields, truncates >30K content.
- **Framework scrubbing** — Strips framework identifiers from system prompts.
- **anthropic-version header** — Hardcoded to `2023-06-01` in non-passthrough mode.

## [3.0.1] - 2026-04-12

### Fixed
- **ESM require crash** — `require('node:child_process')` in `oauth.ts` replaced with `await import()`. Fixes #15.
- **403 error message** — Now lists supported paths (`POST /v1/messages`, `POST /v1/chat/completions`, `GET /v1/models`). Fixes #16.

## [3.0.0] - 2026-04-11

### Changed
- **Template replay architecture** -- Complete rewrite of the stealth layer. Instead of transforming client requests signal-by-signal (tool names, field order, effort, max_tokens), dario now replaces the entire request with a CC template. Only conversation content is preserved from the client request. The upstream sees Claude Code's exact tool definitions, exact field structure, exact everything. Tested with 40 third-party tools -- all route to five_hour. Previous approach failed at 40 tools, 20+ tool names, and various field mismatches.
- **CC tool definitions** -- Real Claude Code tool schemas (Bash, Read, Write, Edit, Glob, Grep, WebFetch, WebSearch, NotebookEdit, Agent, AskUserQuestion) are sent upstream regardless of what the client sends. Client tool calls are mapped to CC equivalents and reverse-mapped in responses.

## [2.11.0] - 2026-04-11

### Added
- **Tool count cap** -- Tools capped at 22 (CC range). Excess consolidated into dispatch wrapper.
- **Cache control stripping** -- Client cache_control removed from messages.

## [2.10.0] - 2026-04-11

### Added
- **Tool name rewriting** -- Anthropic fingerprints on tool names. Non-CC names (exec, wiki_apply, honcho_context, etc.) trigger overage classification. Dario now rewrites tool names to CC equivalents (exec to Bash, read to Read, web_search to WebSearch) and prefixes unknown tools with mcp_ (matching real CC MCP naming). Reverse-mapped in responses so clients see original names. (#12)

### Changed
- **output_config.effort forced to medium** -- Previously only set when missing, now overrides client value. CC always sends medium; high is a fingerprint.

## [2.9.5] - 2026-04-11

### Fixed
- **`max_tokens` capped at 64000** — Claude Code always sends `max_tokens: 64000`. Clients sending `128000` (e.g. OpenClaw) were triggering overage classification because the value doesn't match the real CC fingerprint. Now hard-capped regardless of client value. (#12)

## [2.9.3] - 2026-04-11

### Changed
- **Removed `@anthropic-ai/sdk` dependency** — was listed as production dep but never imported. dario now has zero runtime dependencies.
- **README updated** — added OpenClaw config example, technical deep dive links (Discussions #1, #8, #9), corrected line counts and dep info.

## [2.9.2] - 2026-04-11

### Fixed
- **CLI mode: array-format system prompts** — `claude --print` only accepts string system prompts. When clients (e.g. OpenClaw) send `system` as an array of content blocks (valid per Anthropic API spec), CLI mode now flattens the blocks to a joined string before passing to the binary. Previously returned `400 Invalid request body`.

## [2.9.1] - 2026-04-11

### Changed
- Updated README with v2.9.0 stealth layer documentation
- Corrected effort default from `high` to `medium` in feature list
- Removed `service_tier: auto` reference (now scrubbed)
- Updated passthrough mode description (Hermes/OpenClaw work through default mode)

## [2.9.0] - 2026-04-11

### Added
- **Thinking block stripping**: Strips `thinking` type blocks from all assistant messages before forwarding upstream. The API's `context_management: clear_thinking` does NOT reduce input token billing — tokens are counted before server-side edits. Client-side stripping is the only way to prevent stale thinking traces from burning the 5h window. Reduces per-request input tokens by 50-80% on multi-turn conversations with thinking enabled.
- **Non-CC field scrubbing**: Removes `temperature`, `top_p`, `top_k`, `stop_sequences`, and `service_tier` from requests. Real Claude Code never sends these fields — their presence is a detectable fingerprint.
- **JSON field reordering**: Rebuilds the request body with Claude Code's exact field order (`model`, `messages`, `system`, `max_tokens`, `thinking`, `output_config`, `context_management`, `metadata`, `stream`, `tools`). JSON field order is a fingerprint signal.
- **System prompt normalization**: Merges any number of system prompt blocks into exactly 3 (billing tag, agent identity, merged system text). Real Claude Code always sends exactly 3 blocks — sending 4+ is detectable.
- **Beta deduplication**: Client-provided betas are deduplicated against the base set before appending, preventing duplicate beta headers upstream.

### Changed
- **Beta set updated**: Added `fine-grained-tool-streaming-2025-05-14` and `fast-mode-2026-02-01` from Hermes framework analysis

## [2.8.7] - 2026-04-10

### Fixed
- **`cch` now uses `crypto.randomBytes`**: MITM testing proved real Claude Code generates a random 5-hex-char `cch` per request (10 identical requests → 10 unique values). Previous SHA-256 approach was deterministic and detectable.
- **Removed `x-client-request-id` header**: Real Claude Code does not send this header for external OAuth sessions (only for firstParty deployments). Dario was adding it, creating a detectable mismatch.
- **Confirmed build tag algorithm**: Verified `Oz$` via 5 identical captures — build tag is deterministic from `SHA-256(seed + user_chars[4,7,20] + version).slice(0,3)`, confirmed matching real Claude Code output.

## [2.8.6] - 2026-04-10

### Changed
- **System prompt structure parity**: System prompt now sent as 3 separate blocks matching real Claude Code — billing tag (no cache), agent identity (1h cache), system prompt (1h cache) — instead of a single concatenated string
- **Beta header order**: Reordered to match real Claude Code (`claude-code-20250219` first, not `oauth` first)
- **Default effort**: Changed from `high` to `medium` matching Claude Code's default
- **Default max_tokens**: Set to 64000 matching Claude Code's default (was 16000)
- **Runtime version**: Reports `v24.3.0` (Bun's Node compat version) instead of actual Node version
- **Removed `service_tier: auto`**: Real Claude Code does not send this field

## [2.8.5] - 2026-04-10

### Fixed
- **Billing reclassification after sustained use**: Fixed `cch` checksum from stale `98638` — Anthropic validates this server-side and reclassifies requests to overage billing when the checksum is invalid (#7)
- **Per-request billing tag computation**: Build tag and `cch` checksum are now computed dynamically per request using the same SHA-256 algorithm as real Claude Code (extracted via binary RE), instead of static values that could trigger server-side detection
- **Request fingerprint parity**: `x-stainless-timeout` now varies per request matching real Claude Code behavior
- **Stale fallback version**: Default version bumped from `2.1.96` to `2.1.100`

### Credits
- @belangertrading — reported billing reclassification pattern, provided debug data that led to root cause (#7)

## [2.8.3] - 2026-04-10

### Fixed
- **CLI E2BIG on large conversations**: System prompt now written to temp file via `--append-system-prompt-file` instead of passed as command-line argument, removing the OS arg size limit (~2MB) that crashed multi-turn agent conversations (#7)
- **npm provenance**: Re-published via CI for signed provenance attestation

## [2.8.1] - 2026-04-10

### Fixed
- **Haiku 400 on effort parameter**: `output_config.effort` is now skipped for Haiku 4.5, which does not support it

### Changed
- **Code reduction**: 1,618 → 1,505 lines (−7%) — merged duplicate CLI detection, extracted shared CLI response handler, removed dead token anomaly detection and extended context cooldown
- **Cleaner imports**: Removed redundant `chmod` call, replaced `require('fs')` with proper ESM import, explicit `scopes` field instead of object spread

## [2.8.0] - 2026-04-10

### Added
- **`--passthrough` mode**: Thin proxy — OAuth swap only, no billing tag, thinking, service_tier, or device identity injection. For Hermes/OpenClaw/tools that need exact protocol fidelity
- **CLI streaming**: `--cli` mode now returns SSE when client requests `stream: true` (both Anthropic and OpenAI formats)
- **`output_config.effort`**: Passes through client effort level or defaults to `high` for reasoning models
- **Enriched 429 errors**: Rate limit errors now include utilization %, limiting window, and reset time instead of just "Error"
- **E2E test suite**: `npm run e2e` — 12 tests covering all models, streaming, OpenAI compat, tool use, rate limit headers

## [2.7.1] - 2026-04-10

### Fixed
- **Haiku 400 error**: Adaptive thinking and context management are now skipped for Haiku 4.5, which does not support thinking

## [2.7.0] - 2026-04-10

### Changed
- **Adaptive thinking**: Switched from deprecated `thinking: { type: 'enabled', budget_tokens: N }` to `{ type: 'adaptive' }` — model decides when and how much to think, matching Claude Code behavior exactly
- **Priority capacity**: Requests now include `service_tier: 'auto'` to access priority capacity pool when available (50% fallback allocation confirmed via response headers)
- **Effort beta**: Added `effort-2025-11-24` beta flag matching CLI v2.1.100

## [2.6.0] - 2026-04-10

### Fixed
- **Opus/Sonnet 429 at high utilization**: Requests now get priority routing through Anthropic's model-specific rate limits instead of the overall API quota. Previously, Opus/Sonnet would 429 when overall 7d utilization was high, even though model-specific limits had headroom.

### Added
- **Priority routing**: Injects Claude Code billing classification into system prompt, matching native CLI behavior. This activates per-model rate limit evaluation (e.g., `7d_sonnet: 5%` instead of overall `7d: 100%`).
- **Automatic CLI fallback**: If the API returns 429 and Claude Code is installed, transparently retries through `claude --print` with SSE conversion for streaming clients. Works for both Anthropic and OpenAI endpoints.

### Credits
- @belangertrading — reported 429 issue, diagnosed OAuth vs CLI routing difference, built the CLI fallback workaround (#6)

## [2.5.0] - 2026-04-10

### Changed
- **Full Claude Code feature parity**: Request body now matches native Claude Code exactly — `thinking`, `context_management`, full beta set, device identity
- **Billing classification confirmed**: MITM analysis proves billing is determined solely by the OAuth token's subscription type, not by headers, betas, or metadata. All previous billing-related workarounds were unnecessary.
- Restored `context-management-2025-06-27` and `prompt-caching-scope-2026-01-05` beta flags (safe for all subscription types — confirmed via A/B testing against Anthropic API)
- Only `extended-cache-ttl-*` is filtered from client betas (the only prefix that actually requires Extra Usage)

### Added
- **Extended thinking**: Automatically enables `thinking` with budget matching `max_tokens` (matches Claude Code default behavior)
- **Context management**: Injects `context_management` body field for automatic thinking compaction
- **Billing classification logging**: First request and verbose mode log the unified rate limit claim and overage utilization

### Credits
- @belangertrading — reported billing classification issue, tested v2.3.1 through v2.5.0, confirmed fix via response header analysis (#4)

## [2.4.0] - 2026-04-10

### Fixed
- **Max plan billing classification**: Requests now include device identity metadata (`metadata.user_id`) matching native Claude Code — prevents Anthropic from routing usage to Extra Usage instead of Max plan allocation
- Append `?beta=true` to upstream API URL matching native Claude Code behavior
- Beta flags updated to match Claude Code v2.1.98 (adds `advisor-tool-2026-03-01`, restores `context-management` and `prompt-caching-scope`)

### Added
- **Billable beta filtering**: Strips `extended-cache-ttl-*`, `context-management-*`, `prompt-caching-scope-*` from client-provided betas to prevent surprise Extra Usage charges
- **Orchestration tag sanitization**: Strips agent-injected XML tags (`<system-reminder>`, `<env>`, `<task_metadata>`, etc.) from message content before forwarding
- **Token anomaly detection**: Warns on suspicious patterns — context spike (>60% input growth), output explosion (>2x previous turn)
- **1M extended context support**: `opus1m` and `sonnet1m` model aliases with automatic 1-hour cooldown fallback on Extra Usage failure

## [2.3.1] - 2026-04-09

### Fixed
- Remove `context-management-2025-06-27` and `prompt-caching-scope-2026-01-05` from default beta flags — these may require Extra Usage and cause billing errors for Max users with Extra Usage disabled
- Only essential betas are included by default (`oauth`, `interleaved-thinking`, `claude-code`); client-provided betas still pass through

## [2.3.0] - 2026-04-09

### Fixed
- OpenAI streaming now translates tool_use blocks (previously silently dropped — tools via `/v1/chat/completions` in streaming mode now work)
- Verbose logging no longer leaks query parameters (uses path only)
- Background token refresh now handles 'expired' status, not just 'expiring'

### Added
- Concurrency control: max 10 concurrent upstream requests with FIFO queuing (prevents request flooding)

## [2.2.4] - 2026-04-09

### Changed
- Move AI reviews to top of README as 3-column trust table
- Add Trust link to nav bar

## [2.2.3] - 2026-04-09

### Added
- Google Gemini independent code review in README

## [2.2.2] - 2026-04-09

### Added
- GitHub Copilot (Microsoft) independent code review in README

## [2.2.1] - 2026-04-09

### Added
- Grok (xAI) independent code review testimonial in README

## [2.2.0] - 2026-04-09

### Security
- Add 30-second body read timeout to prevent slow-loris attacks
- Cap CLI backend stdout/stderr at 5MB to prevent OOM on runaway output
- Broaden Bearer token redaction regex — tokens with dots/slashes no longer leak
- Add security headers to all responses (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cache-Control: no-store`)

### Fixed
- CLI backend (`--cli`) now works with OpenAI-compatible endpoint (`/v1/chat/completions`)
  - Previously, `--cli` + Cursor/Continue would bypass CLI and hit API directly
  - Now translates OpenAI → Anthropic before CLI, and Anthropic → OpenAI after

### Added
- `dario version` / `dario --version` / `dario -V` command

## [2.1.2] - 2026-04-09

### Changed
- README: lead with Cursor/Continue in tool list for discoverability
- README: add "Also by AskAlf" ecosystem section
- README: fix line count (~1000 → ~1100)

## [2.1.1] - 2026-04-09

### Security
- Validate model names before passing to CLI spawn (alphanumeric, hyphens, dots only)
- Cap SSE stream buffer at 1MB to prevent OOM on malformed responses
- Sanitize CLI stderr output before forwarding to clients

## [2.1.0] - 2026-04-09

### Added
- Optional proxy authentication via `DARIO_API_KEY` env var with timing-safe comparison
- JWT and Bearer token redaction in error sanitization
- `sanitizeError` exported from public API

### Changed
- CORS scoped to actual proxy port instead of all of localhost
- Shared `sanitizeError` across all error paths (eliminated duplication)

### Security
- Credit: @GodsBoy (cherry-picked from PR #2), @belangertrading (billing investigation #4)

## [2.0.0] - 2026-04-08

### Added
- **OpenAI API compatibility** — `POST /v1/chat/completions` endpoint
- Automatic model mapping (gpt-4 → opus, gpt-3.5-turbo → haiku, etc.)
- OpenAI SSE streaming format translation
- OpenAI-compatible `/v1/models` endpoint
- Works with any OpenAI SDK, Cursor, Continue, LiteLLM, and more

## [1.2.1] - 2026-04-08

### Fixed
- `/health` and `/status` endpoints now handle query parameters correctly
- Removed 76 lines of dead code (startOAuthFlow, exchangeCode, unused imports)
- Deduplicated OAuth scope string into constant

### Added
- Trust & Transparency section in README with verification commands
- CHANGELOG.md with full version history
- CODEOWNERS file for code review enforcement
- npm audit in CI pipeline (`--production --audit-level=high`)
- Security badges (npm, CI, CodeQL, license, downloads)
- Branch protection (CI required before merge)
- Response SLA in SECURITY.md (48h ack, 7d fix for critical)

## [1.2.0] - 2026-04-08

### Added
- Auto-detect Claude Code credentials (`~/.claude/.credentials.json`) — no separate OAuth needed
- Automatic OAuth flow with local callback server (same as Claude Code)
- Login auto-starts proxy when credentials are found
- Session presence heartbeat for improved routing
- `anthropic-client-platform` and `context-management` beta headers
- Forward all upstream rate limit headers to clients
- Query parameter handling for `/health` and `/status` endpoints

### Changed
- `dario login` now detects Claude Code credentials first, falls back to auto OAuth
- Updated all documentation for accuracy against actual code behavior
- SSRF docs clarified: hardcoded allowlist approach, not IP-range blocking

### Removed
- Manual URL-paste OAuth flow (replaced by automatic local callback server)
- Unused `ask()` function and `readline` import

## [1.1.3] - 2026-04-08

### Changed
- Updated README with accurate rate limit documentation references
- Corrected claims about rate limit visibility (Claude Code has `/usage` and statusline)

## [1.1.0] - 2026-04-08

### Added
- `--cli` backend mode: route through Claude Code binary to bypass rate limits
- `--model` flag with shortcuts (`opus`, `sonnet`, `haiku`)
- Server error handler for EADDRINUSE
- Rate limit header forwarding from upstream

### Changed
- Default model is passthrough (client decides)
- Updated all examples to use `claude-opus-4-6`

## [1.0.5] - 2026-04-07

### Fixed
- SSRF: replaced URL prefix check with hardcoded path allowlist
- CodeQL alerts: stack trace exposure, SSRF flow

### Added
- npm provenance via GitHub Actions (SLSA attestation)
- CodeQL weekly security scanning
- SECURITY.md with full vulnerability disclosure policy
- CI matrix testing on Node 18, 20, 22

## [1.0.0] - 2026-04-07

### Added
- Initial release
- PKCE OAuth flow for Claude subscriptions
- Local HTTP proxy implementing Anthropic Messages API
- Streaming and non-streaming support
- Token auto-refresh every 15 minutes
- Credential caching with 10s TTL
- Atomic file writes for credential storage
- 127.0.0.1 binding (localhost only)
- CORS support for browser apps
- 10MB body size limit
- Token pattern redaction in all error messages
