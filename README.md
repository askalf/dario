<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/hero-dark.svg">
  <img alt="Any AI tool. Any model. One URL. On the left: Claude Code, Codex CLI, Cline, Aider, the SDKs and your scripts. They send their requests to dario at localhost:3456, which answers from your Claude plan, your ChatGPT plan, any API key (OpenAI, OpenRouter, Groq) or your own models (Ollama, vLLM, llama.cpp), and shows what the key named aider has used of its $5 today." src=".github/readme/hero-light.svg" width="100%">
</picture>

# `dario`

### One local URL for every AI tool you use, answered by whatever you have:<br/>a plan you pay for, an API key, or a model on your own machine.

<p>
  <a href="https://www.npmjs.com/package/@askalf/dario"><img src="https://img.shields.io/npm/v/@askalf/dario?color=6f42c1&label=npm&logo=npm" alt="npm version"></a>
  <a href="https://www.npmjs.com/package/@askalf/dario"><img src="https://img.shields.io/npm/dm/@askalf/dario?color=6f42c1" alt="Downloads"></a>
  <a href="https://github.com/askalf/dario/actions/workflows/ci.yml"><img src="https://github.com/askalf/dario/actions/workflows/ci.yml/badge.svg?branch=master" alt="CI"></a>
  <a href="https://pitlane.askalf.org/"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fpitlane.askalf.org%2Fbadge.json" alt="CI measured"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/askalf/dario"><img src="https://api.scorecard.dev/projects/github.com/askalf/dario/badge" alt="OpenSSF Scorecard"></a>
  <a href="https://github.com/askalf/dario/blob/master/LICENSE"><img src="https://img.shields.io/npm/l/@askalf/dario?color=6f42c1" alt="License"></a>
</p>

<sub><a href="#start">Start</a> · <a href="#point-a-tool-at-it">Tools</a> · <a href="#the-model-name-decides">Routing</a> · <a href="#give-each-tool-a-key-and-a-limit">Budgets</a> · <a href="#see-what-your-plans-saved-you">Savings</a> · <a href="#before-you-use-a-plan-with-it">Risk</a> · <a href="#reference">Docs</a></sub>

</div>

---

Claude Code wants Anthropic's API. Codex CLI wants OpenAI's. Aider, Cline and your own scripts each want a key of their own.

**dario is a small proxy that runs on your machine and speaks all three of their APIs**: Anthropic Messages, OpenAI Chat Completions and OpenAI Responses. Every tool gets the same URL, and the model name decides who answers. So Claude Code can run on a local Qwen, Codex CLI on your Claude plan, and Cline on OpenRouter. And one command tells you what your plans saved you.

## Start

```bash
npm install -g @askalf/dario        # or: brew install askalf/tap/dario
```

Add what you have. One is enough, and they all work side by side:

| You have | Run |
|---|---|
| a **Claude plan** (Pro, Max or Ultra) | `dario login --no-proxy` |
| a **ChatGPT plan** | `dario add altman` |
| an **API key** (OpenAI-compatible) | `dario backend add openrouter --key=sk-or-... --base-url=https://openrouter.ai/api/v1` |
| a **model on your machine** | `dario backend add desk --key=unused --base-url=http://127.0.0.1:11434/v1` |

`openrouter` and `desk` are names you pick. Then start it and leave it running:

```bash
dario proxy
```

One request shows that it works. Name a model you have:

```bash
curl http://localhost:3456/v1/chat/completions -H "content-type: application/json" \
  -d '{"model":"desk:qwen3-coder","messages":[{"role":"user","content":"Hello!"}]}'
```

Using a plan? Read [what that means for your account](#before-you-use-a-plan-with-it) first. Not using your Claude plan, but signed in to Claude Code on this machine? Start with `dario proxy --no-claude-auth`, or dario picks up that login and refreshes it. Something off? `dario doctor` prints one report you can paste. Prefer Docker? [`ghcr.io/askalf/dario`](docs/docker.md).

## Point a tool at it

`dario` as the key is a placeholder: on your own machine no key is asked for until you set a `DARIO_API_KEY`.

**Claude Code**, here on a local model:

```bash
export ANTHROPIC_BASE_URL=http://localhost:3456 ANTHROPIC_API_KEY=dario
claude --model desk:qwen3-coder
```

On Ollama, `ollama pull qwen3-coder` first, and start the server with `OLLAMA_CONTEXT_LENGTH=64000 ollama serve`. Its default on most machines is 4k tokens. Claude Code's own prompt is longer than that, and Ollama cuts it without telling the tool, so the answers make no sense.

Claude Code also asks for a Haiku model by itself, whatever `--model` says. `dario proxy --model=desk:qwen3-coder` answers those on your machine too. It also sends there every other request whose model has no prefix, the `claude-opus-5-6` below included.

**Codex CLI**, after `export DARIO_API_KEY=dario`, in `~/.codex/config.toml`, here on a Claude plan:

```toml
model = "claude-opus-5-6"       # or desk:qwen3-coder, or any other name from the table below
model_provider = "dario"

[model_providers.dario]
name = "dario"
base_url = "http://127.0.0.1:3456/v1"
env_key = "DARIO_API_KEY"
wire_api = "responses"
```

**Most other tools** take one of two pairs:

```bash
export ANTHROPIC_BASE_URL=http://localhost:3456     ANTHROPIC_API_KEY=dario    # Anthropic-shaped tools
export OPENAI_BASE_URL=http://localhost:3456/v1     OPENAI_API_KEY=dario       # OpenAI-shaped tools
```

Step by step for Cline, Roo Code, Kilo Code, Aider, Continue, Zed, OpenHands, OpenClaw, the Agent SDK, plain `curl`, and Grok Build, which needs an HTTPS tunnel: **[every tool](docs/tools.md)**.

## The model name decides

| Ask for | It is answered by |
|---|---|
| any `claude-` name, as in `claude-opus-5-6`, or short: `claude:opus`, `claude:sonnet`, `claude:haiku` | your Claude plan |
| any model your ChatGPT plan lists | your ChatGPT plan |
| `desk:qwen3-coder`, `openrouter:moonshotai/kimi-k2` | the backend you saved as `desk` or `openrouter`; if it lacks the model, its own error comes back |
| a `grok-` or `antigravity:` name, if you added such an account | that account, for Chat Completions tools only |
| any other name | nobody: it is refused and sent nowhere, with the two exceptions below |

- **On Chat Completions**, an OpenAI name that your ChatGPT plan does not list, such as `gpt-4`, goes to the API-key backend you saved and is billed there. With several saved, the one that is OpenAI gets it; with none, your Claude plan answers a few old names.
- **The bare word `opus`** goes to your Claude plan as it is and fails there. Write `claude:opus`.

Where the tool and the model speak different APIs, dario translates both ways: tools, images, streaming. When it translates for an API-key backend, content that cannot go along is refused by name, and a setting that stays behind is listed in a response header. [Routing in full](docs/routing.md)

## Give each tool a key and a limit

```bash
dario keys create aider --budget=5/day              # dollars a day, or --budget-tokens=2M/day
dario keys create nightly --models='desk:*'         # your own models and nothing else
```

A budget is for your Claude and ChatGPT plans: it counts what the key used there, at API prices, and once it is spent the key gets a `429` until midnight UTC. Everywhere else (an API-key backend, Grok, Antigravity) a key with a budget is refused, so give a tool that goes there a key without one. Any key can be held to certain models, prefer one account, and expire.

A request without one of these keys is still served, and no budget or model list holds it. To let only keys in, set `DARIO_API_KEY` to a long random value. [Keys and budgets](docs/keys.md)

## See what your plans saved you

```
$ dario usage

  API-equivalent spend (since 2026-12-27, 3 days, 583 requests):
    $22.96 would have been billed on the metered API — covered by subscriptions
      Claude      $21.42   420 reqs   (Opus 5.6 $21.42)
      ChatGPT      $1.54   154 reqs   (gpt-6.2-sol $1.54)
    Today $3.30 · Last 7d $22.96 · Last 30d $22.96
    Paid per token on top (API key / extra usage): $0.46
```

That is what your Claude and ChatGPT plans answered, at API prices and before what the plans themselves cost you, and what was billed per token beside them. What you send to an API-key backend or your own server is not in it. `--by-key` splits it by key. There is also a dashboard at `http://localhost:3456/analytics/ui`, a terminal UI (`dario` with no arguments), JSON and Prometheus. [Where the numbers come from](docs/api-equivalent-spend.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/readme/dashboard-dark.png">
  <img alt="The dario dashboard on sample data: what today's requests would have cost at API list prices and the share the plans absorbed, a row of figures (requests, headroom, error rate, latency, cached prompt, in flight), four accounts with their 5-hour and 7-day limits, who paid for the last hour, and the live request list." src=".github/readme/dashboard-light.png" width="100%">
</picture>

## When a plan runs out

You decide what happens, and nothing is swapped in silence: a response header says so, or a comment in a stream that was already under way.

- **By default, you are told.** A plan that hit its limit answers with its own `429`.
- **Name who steps in:** with `dario proxy --pool-fallback=gpt-6.2-sol,openrouter:moonshotai/kimi-k2`, a spent Claude plan hands over to your ChatGPT plan, then to OpenRouter. Your ChatGPT plan steps in for every tool, an API-key backend for Chat Completions tools. [Failover](docs/two-plans.md#failover-between-subscriptions)
- **Add more accounts** and dario sends each new conversation to the one with the most room. [The pool](docs/pool-keys-and-analytics.md)
- **A streamed answer from either plan that breaks off half way** is finished in the same stream, on the same model first. Not if it broke inside a tool call, and not for Codex CLI on your ChatGPT plan. [How](docs/midstream-continuation.md)
- **If Anthropic bills a request beyond your plan, dario stops sending** until you resume it or a cooldown passes. [Guardrails](docs/guardrails.md)

## Before you use a plan with it

API keys and your own models are straightforward. Plans are not, so plainly:

- **dario uses your own login, on your own machine.** It sends Claude requests in the shape Claude Code sends them, which is what keeps them on your plan, and lets tools other than Claude Code use it.
- **Whether that is allowed is the provider's call, and keeping to its rules is yours.** Read them before you decide. Anthropic's [usage policy](https://www.anthropic.com/legal/aup) lists among the things not to do: "Resell, proxy, or otherwise provide access to Claude through unauthorized means, including services that route requests through consumer subscriptions or misrepresent the product or client being used". Its [consumer terms](https://www.anthropic.com/legal/consumer-terms) apply too, and so do the terms of your ChatGPT plan. I can't promise you won't be actioned, and I'd be skeptical of anyone who does.
- **How it works and what is visible to a provider** is written down, so you can weigh it yourself: [Will my account get suspended?](docs/account-risk.md)

Claude Code changes often. Ten watchers run on a schedule, in public: six on what Claude Code sends and how it bills, four on ChatGPT's backend, prices, the running version and the watchers themselves. The fix usually ships the same day. [Tracking Claude Code](docs/tracking-claude-code.md)

## Trust & transparency

| | |
|---|---|
| **Small enough to read** | ~56k lines of TypeScript across 113 files, **0 runtime dependencies** |
| **Stays on your machine** | Listens on `127.0.0.1`, talks only to the backends you set up, reports nothing to anyone. Listening anywhere else needs a `DARIO_API_KEY`, or `--unsafe-no-auth` |
| **Your credentials** | Never logged, blanked in errors, mode `0600` on disk. A backend with an `http://` address gets its key unencrypted, so keep those on your own network |
| **Every release** | [Signed and traceable to its commit](https://www.npmjs.com/package/@askalf/dario): built in GitHub Actions, published without a stored npm token. Check with `npm audit signatures` |
| **Every change** | **391 test files** and [CodeQL](https://github.com/askalf/dario/actions/workflows/codeql.yml). Our own pull requests also send a live request to Anthropic through the built proxy, and code changes get a [measured overhead](./scripts/bench-overhead.mjs). Parsers are [fuzzed](./.github/workflows/fuzz.yml) weekly |

Found a hole? **security@askalf.org**, not a public issue: [SECURITY.md](SECURITY.md). What stays stable between versions: [STABILITY.md](STABILITY.md).

## Reference

**Use it:** [every tool](docs/tools.md) · [commands and endpoints](docs/cli-and-endpoints.md) · [every flag](docs/commands.md) · [settings](docs/configuration.md) · [SDK examples](docs/usage.md) · [Docker](docs/docker.md) · [FAQ](docs/faq.md)

**Models and backends:** [routing](docs/routing.md) · [Claude Code on any backend](docs/routing.md#claude-code-on-an-api-key-backend) · [Codex CLI on any backend](docs/routing.md#codex-cli-on-an-api-key-backend) · [two plans](docs/two-plans.md) · [a Grok plan](docs/grok.md) · [an Antigravity account](docs/antigravity.md) (against Google's terms: read the warning first)

**Keys, limits and costs:** [keys and budgets](docs/keys.md) · [accounts, keys and analytics](docs/pool-keys-and-analytics.md) · [the ledger](docs/api-equivalent-spend.md) · [metrics](docs/analytics.md)

**Decide:** [who it's for, and how it compares](docs/who-its-for.md) · [LiteLLM, OpenRouter or Kong instead?](https://github.com/askalf/dario/discussions/68) · [account risk](docs/account-risk.md) · [guardrails](docs/guardrails.md)

**Coming back?** [After a longer break](docs/returning.md) · [changelog](CHANGELOG.md)

## Contributing

```bash
git clone https://github.com/askalf/dario && cd dario
npm install && npm run build
npm test
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the map of the code and the review bar. Two easy ways to help: star the repo, and open an issue when a tool that worked yesterday breaks today. Everyone whose issue, pull request or audit shaped dario is in [CONTRIBUTORS.md](CONTRIBUTORS.md).

## Sponsors

<!-- sponsors:start -->
dario is funded by its users through [GitHub Sponsors](https://github.com/sponsors/askalf): the live-test seats it is checked against before every release are the biggest line item. Sponsors at $25/month and up are listed here.
<!-- sponsors:end -->

<sub>This block and the thank-you in each release's notes come from <a href="scripts/sponsors.mjs"><code>scripts/sponsors.mjs</code></a>, which reads the public sponsor list; <code>sponsors-readme.yml</code> opens a PR when it changes. Private sponsors are never named.</sub>

## License and disclaimer

[MIT](LICENSE). The picture at the top embeds Space Mono under the [SIL Open Font License](scripts/readme/fonts/OFL.txt). Built by Thomas Sprayberry at [Sprayberry Labs](https://sprayberrylabs.com), as part of [Own Your Stack](https://github.com/askalf): open tools for running your own AI infrastructure.

**dario is independent and unofficial.** It is not affiliated with, endorsed by or sponsored by Anthropic, OpenAI or any vendor named here. It comes as is, without a warranty, and keeping to your plan's terms is up to you. Full text: [DISCLAIMER.md](DISCLAIMER.md).
