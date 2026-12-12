# Limits and pace

`GET /usage` lists every seat the proxy routes to, Claude and ChatGPT alike, in one shape: each window's measured used share and reset, when it was measured, and a weekly pace where the measurement supports one. `dario usage --statusline` prints each provider's lead seat, the one a new conversation would go to, as one line for a status bar (dario#2000).

It reads what the proxy already holds, from two sources: the rate-limit headers on each response a seat serves, and for a ChatGPT seat the background usage reads the proxy makes of idle seats (at startup and every 30 minutes by default, `DARIO_CODEX_USAGE_POLL_MS`). Nothing goes upstream for this endpoint and no token is refreshed or shown. A seat has no reading until one of those sources has observed it: a Claude seat until it serves a response, a ChatGPT seat until it serves one or a background read lands.

## The endpoint

`GET /usage` is gated like `GET /accounts`: open on an unkeyed loopback proxy, and with `DARIO_API_KEY` set it wants that key or a named key (`x-api-key` or `Authorization: Bearer`). The read-only analytics token does not open it, for the same reason it does not open `/accounts`.

```json
{
  "generatedAt": 1797163200000,
  "paceMaxReadingAgeMs": 3600000,
  "seats": [
    {
      "provider": "claude",
      "alias": "work",
      "status": "allowed",
      "rateLimitTier": "default_claude_max_5x",
      "seatTier": null,
      "windows": [
        { "name": "5h", "windowMinutes": 300, "usedPercent": 42, "observedAt": 1797163140000, "resetAt": 1797170400000, "resetInMs": 7200000 },
        { "name": "7d", "windowMinutes": 10080, "usedPercent": 40, "observedAt": 1797163140000, "resetAt": 1797465600000, "resetInMs": 302400000 }
      ],
      "limitReached": null,
      "observedAt": 1797163140000,
      "readingAgeMs": 60000,
      "pace7d": 52.5,
      "pace7dReason": null
    },
    {
      "provider": "codex",
      "alias": "me",
      "status": "ok",
      "rateLimitTier": null,
      "seatTier": null,
      "windows": [
        { "name": "5h", "windowMinutes": 300, "usedPercent": 3, "observedAt": 1797162900000, "resetAt": 1797177600000, "resetInMs": 14400000 },
        { "name": "7d", "windowMinutes": 10080, "usedPercent": 10, "observedAt": 1797162900000, "resetAt": 1797465600000, "resetInMs": 302400000 }
      ],
      "limitReached": null,
      "observedAt": 1797162900000,
      "readingAgeMs": 300000,
      "pace7d": 100,
      "pace7dReason": null
    }
  ],
  "summary": {
    "claude": { "seats": 1, "withPace": 1, "lead": "work" },
    "codex": { "seats": 1, "withPace": 1, "lead": "me" }
  }
}
```

| Field | Meaning |
|---|---|
| `provider` | `claude` for a pool seat, `codex` for a ChatGPT seat. |
| `status` | The verdict the provider's own listing reports: `/accounts`' `status` for a Claude seat, `/codex`' for a ChatGPT one. |
| `rateLimitTier` · `seatTier` | The Claude plan as the seat's profile states it (`default_claude_max_5x` is Max, `default_claude_max_20x` Ultra); null when not stated and for ChatGPT seats. |
| `windows[]` | One entry per window whose usage was measured. `name` is `5h`, `7d`, or the length in minutes for any other. `usedPercent` is 0 to 100 as the response or read stated it, and can pass 100 on a window over its limit. `observedAt` is when that window was measured. `resetAt` is epoch ms, null when nothing stated it; `resetInMs` is floored at 0. |
| `limitReached` | A ChatGPT seat's own at-the-limit flag, as the backend raised it; null when not raised and for Claude seats. A read can carry the flag and no window. |
| `observedAt` · `readingAgeMs` | When the seat's last reading arrived, epoch ms, and how long ago. Null when nothing has observed the seat yet. A seat nothing has used for a while keeps its last reading, which is why the age is here. |
| `pace7d` · `pace7dReason` | The weekly pace, -100 to +100, or null with the reason (below). |
| `summary.<provider>.lead` | The seat a new conversation would be given now, as routing would pick it: the pool's own selection for Claude, and for ChatGPT the seat selection gives a new conversation (the `DARIO_CODEX_ACCOUNT` pin, else the strategy's order with cooling seats passed over). Read without giving the seat: no binding, no hold. A named key's pin and the load sharing a request may apply belong to a request, so they are not in it. Null when routing would give none, every seat parked or cooling. |
| `paceMaxReadingAgeMs` | The oldest measurement a pace is computed from. |

A window is listed only when its usage was measured. A Claude response that leaves out a window's `-utilization` header reads 0 for it in routing, as it always has, but nothing here treats that 0 as a measurement: the window keeps the last figure a response did state, with that response's time, or is left out. That holds for a response with only the weekly headers too: the five-hour figure an earlier response stated stays listed. A seat that has never reported five-hour usage (a verified Ultra account, dario#1893) lists the `7d` window alone.

A Claude window's `resetAt` is the reset of the window its figure was measured in, kept with the figure. It comes from the response that stated the figure: its `anthropic-ratelimit-unified-5h-reset` or `-7d-reset`, or, without that header, the representative reset when the claim is that window (`five_hour` or `seven_day`). A response that stated the figure without either takes a reset stated by another response only when the figure was measured inside the window that reset closes, so a later window's reset is never shown beside an earlier window's figure. Otherwise `resetAt` is null, and dario does not guess it.

## Pace

Pace says how many days of even spending a seat is ahead of or behind its week, shrunk early in the week. It is the formula from dario#2000, on the seat's 7-day window:

```
elapsed%    = (now - (resetAt - 7 days)) / 7 days * 100, held to 0..100
raw         = (elapsed% - usedPercent) * 7
attenuation = 1 - 0.5 * (100 - elapsed%) / 100
pace7d      = raw * attenuation, held to -100..+100, one decimal
```

+100 is a full day ahead, 0 is on the even line, and a negative pace is over it. Half the week gone with 40% used is (50 - 40) * 7 = 70, times 0.75, so +52.5, printed `+53%`. It is not a forecast and knows nothing of burn rate. A pool has one pace per seat: there is no single week to measure a pool against.

The used share comes from a measurement and the reset from response headers, and the reset can be kept from an earlier response than the measurement. Use outside dario (claude.ai, another machine on the same subscription) moves the week without dario seeing it, so an old measurement under-counts and reads as ahead. So pace is computed only from a weekly measurement that fits, and is otherwise null with one of these reasons:

| `pace7dReason` | What it means |
|---|---|
| `no-reading` | Nothing has observed the seat yet: no response served, and for a ChatGPT seat no background read either. |
| `no-weekly-window` | The seat has a reading, but no 7-day usage was measured: the responses left the weekly utilization out, the read carried only the limit flag, or the seat has no 7-day window. |
| `no-weekly-reset` | The week was measured, but nothing stated when it resets. |
| `window-rolled` | The stated reset has passed: the next reading starts the new week. |
| `reading-before-window` | The measurement predates the week the reset closes. |
| `stale-reading` | The measurement is older than `paceMaxReadingAgeMs` (an hour). |

The measured windows stay on the seat in every case, so a client that wants a different tolerance can apply the formula itself.

## A status line

`dario usage --statusline` reads `GET /usage` from the proxy on port 3456 (`--port=N` or `DARIO_USAGE_PORT` for another, presenting `DARIO_API_KEY` when the environment has it) and prints one line: for each provider with seats, its lead seat with that seat's measured windows and pace, and the seat count when there is more than one. Only the endpoint lists every seat.

```
claude:work (3 seats) 5h 42% 7d 31% pace +12%  codex:me 5h 3% 7d 10%
```

When routing would give a new conversation no seat of a provider, every seat parked or cooling, that provider reads `claude: no seat available (3 seats)` instead of naming one. A seat with no reading reads `no reading yet`, a ChatGPT seat at its limit adds `limit reached`, and a reading that measured no window reads `no usage reported`.

It always prints one line and exits 0, since a status bar shows whatever the command printed: `dario: proxy not running on :3456`, `dario: proxy wants a key (set DARIO_API_KEY)`, `dario: proxy too old for /usage` (a proxy from before this endpoint refuses the path with a 403 or a 404), `dario: no seats`. It follows no redirect, so the key never leaves for another host: a redirect on the port reads `dario: :3456 answered with a redirect, not dario`.

For Claude Code, in `~/.claude/settings.json`:

```json
{
  "statusLine": { "type": "command", "command": "dario usage --statusline" }
}
```

Claude Code passes its own session JSON on stdin; dario ignores it.
