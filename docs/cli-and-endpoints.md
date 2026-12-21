# Commands

| Command | What it does |
|---|---|
| `dario` | The TUI: status, config editor, analytics, hits, accounts, backends |
| `dario login [--manual]` | Log in to your Claude plan. Picks up Claude Code's credentials or runs its own OAuth flow; `--manual` for SSH / containers |
| `dario proxy` | Start the local endpoint on `:3456` |
| `dario doctor [--usage] [--probe] [--obedience] [--auth-check] [--bun-bootstrap] [--json]` | One aggregated health report: runtime/TLS, template and drift, OAuth, pool, refresh-grant age, failover readiness, backends |
| `dario add altman` / `dario add amodei` | Attach a ChatGPT plan / a Claude account, by whose it is |
| `dario accounts list` / `add` / `remove` / `check <alias>` | Pool management; `add <alias> --force-reauth` signs a seat in again in place; `check` sends one pinned request per model through the running proxy (admin API on) |
| `dario keys create <name>` / `list` / `revoke` / `rotate` | One credential per tool or script: attributed by key, optional preferred seat and model allowlist, hashes on disk ([keys.md](keys.md)) |
| `dario backend list` / `add` / `remove` | OpenAI-compatible API-key backends |
| `dario codex list` / `add` / `remove` / `pause` / `resume` | ChatGPT accounts (the long form of `dario add altman`); `add <alias> --force-reauth` signs a seat in again in place; `pause <alias>` sends a seat no request until `resume <alias>` ([pausing a ChatGPT seat](pool-keys-and-analytics.md#pausing-a-chatgpt-seat)) |
| `dario add grok [NAME]` · `dario grok list` / `remove` | A Grok subscription, served on `/v1/chat/completions` ([grok.md](grok.md)) |
| `dario add antigravity [NAME] --accept-risk` · `dario antigravity list` / `remove` | An Antigravity account, against Google's terms; without `--accept-risk` the command prints the warning and stops ([antigravity.md](antigravity.md)) |
| `dario usage` · `dario compare` · `dario config` · `dario status` | Lifetime API-equivalent spend + burn rate for the last hour (`--card` writes the share card, `--by-key` splits it per key, `--statusline` prints each provider's lead seat, with its windows and pace, as one line) · read the shadow-compare log · effective config, redacted · token health |
| `dario resume` · `dario refresh` · `dario logout` · `dario upgrade` | Clear an overage halt · force a token refresh · delete credentials · safe self-update |
| `dario mcp` · `dario subagent install` / `remove` / `status` | Reach dario from inside any MCP client, or from inside a Claude Code session, read-only |

| Endpoint | Description |
|---|---|
| `POST /v1/messages` · `POST /v1/chat/completions` | The two wire shapes, any plan behind either |
| `GET /v1/models` | Live model list: the Claude catalog plus whatever your ChatGPT plan lists |
| `GET /health` · `GET /livez` | Serviceability (503 when not) · liveness. `/health?probe=1` sends one real request |
| `GET /status` · `GET /accounts` · `GET /analytics` | OAuth detail · per-seat utilization and grant age · per-account / per-model stats and burn rate |
| `GET /usage` | Every seat, Claude and ChatGPT, in one shape: each measured window's used % and reset, when it was measured, and a weekly pace. `dario usage --statusline` prints each provider's lead seat from it as one line. [limits-and-pace.md](limits-and-pace.md) |
| `POST /v1/messages/count_tokens` · `POST /v1/complete` | Token counting (Claude models only; a ChatGPT model gets `404`) and the legacy Text Completions shape |
| `GET /analytics/stream` · `GET /analytics/requests` · `GET /analytics/ledger` · `GET /codex` | Live analytics over SSE · the `--log-file` request log by byte offset · the ledger's per-day table · ChatGPT-seat status and utilisation (used %, window, reset, headroom), read without spending or exposing a token |
| `GET /analytics/transcripts` | What armed keys said and got back, by `?after=<next>`. Its own token only (`--transcript-token`), off without one. [keys.md](keys.md#transcripts) |
| `/admin/*` | Provisioning, `GET /admin/accounts`, `/admin/keys`; only with `DARIO_ADMIN=1` ([admin API](admin-api.md)) |
| `/admin/resume` | `GET` the overage halt, `POST` to lift it; always served. A named key may read it, not lift it |

Flags: [commands.md](commands.md), plus `dario --help --all` for the ones it doesn't list yet (`--effort`, `--max-tokens`, `--model-alias`, `--fast-model`, session rotation, concurrency caps, the pacing knobs) · env vars grouped by task, for Docker / k8s / systemd: [configuration.md](configuration.md) · SDK examples: [usage.md](usage.md).

<details>
<summary><strong>More knobs</strong>: system-prompt modes, client-shape overrides, structured output, VPN egress, MCP</summary>

- **Recover output (`--system-prompt=partial`).** Strips Claude Code's tone and verbosity constraints for 1.2-2.8× more output on open-ended work, without changing which pool you bill to. [system-prompt.md](system-prompt.md)
- **Client-shape overrides.** `--honor-client-thinking` passes a client's own `thinking` block through. Off by default.
- **Structured output on Claude models.** Claude enforces the JSON schema in a Messages request's `output_config.format`, and one with `strict: true` in a chat request's `response_format` or a `/v1/responses` request's `text.format`. Claude answers `400` to a schema it cannot take and names the reason, such as an object without `additionalProperties: false` or a limit like `minimum`. A chat or Responses schema that leaves `strict` out or sets it to `false`, and JSON mode (`json_object`), become an instruction in the system prompt instead: that is best effort, so check the answer. For ChatGPT models see [two-plans.md](two-plans.md).
- **Runs any agent.** A 64-entry schema-verified `TOOL_MAP` pre-maps Cline, Roo, Kilo, Grok Build (formerly Cursor), Windsurf, Continue, Copilot, OpenHands, OpenClaw and Hermes tool names to Claude Code's native set; MCP tools (`mcp__server__tool`) forward verbatim. Custom schemas: `--preserve-tools` or `--hybrid-tools`. [agent-compat.md](integrations/agent-compat.md)
- **Model aliases and caps.** `--model-alias=<name=target>` (repeatable) advertises a name of your choosing on `/v1/models` and routes it; `--effort=<low|medium|high|xhigh|ultracode|max|client>` and `--max-tokens=<N|client>` set, or pass through, per-request effort and output caps.
- **VPN / egress routing.** Route dario's upstream traffic through a VPN without putting the whole host on one. [vpn-routing.md](vpn-routing.md)
- **More than one instance, same accounts.** Refresh tokens are single-use, so two replicas refreshing the same seat leave one holding a dead token; the optional refresh lock (Redis or Cloudflare) makes the loser adopt the winner's credentials. [multi-instance.md](multi-instance.md)
- **PII redaction in front of dario.** Pair it with [cordon](https://github.com/askalf/cordon): [integrations/cordon.md](integrations/cordon.md)
- **Reachable from inside Claude Code or any MCP client.** `dario subagent install` registers a sub-agent for in-session diagnostics; `dario mcp` exposes dario as a read-only MCP server. [sub-agent.md](sub-agent.md) · [mcp-server.md](mcp-server.md)
</details>

---

[← README](../README.md) · [all reference docs](../README.md#reference)
