# Limits and pace

`GET /usage` lists every seat the proxy routes to, Claude and ChatGPT alike, in one shape: each window's used share and reset, how old the reading is, and a weekly pace where the reading supports one. `dario usage --statusline` prints the same thing as one line for a status bar (dario#2000).

It reads what the proxy already holds: the rate-limit headers on the last response each seat served, and for a ChatGPT seat its last usage reading. Nothing goes upstream and no token is refreshed or shown. A seat that has not served a request since the proxy started has no reading yet.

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
        { "name": "5h", "windowMinutes": 300, "usedPercent": 42, "resetAt": 1797170400000, "resetInMs": 7200000 },
        { "name": "7d", "windowMinutes": 10080, "usedPercent": 40, "resetAt": 1797465600000, "resetInMs": 302400000 }
      ],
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
        { "name": "5h", "windowMinutes": 300, "usedPercent": 3, "resetAt": 1797177600000, "resetInMs": 14400000 },
        { "name": "7d", "windowMinutes": 10080, "usedPercent": 10, "resetAt": 1797465600000, "resetInMs": 302400000 }
      ],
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
| `windows[]` | One entry per window the seat reports. `name` is `5h`, `7d`, or the length in minutes for any other. `usedPercent` is 0 to 100 and can pass 100 on a window over its limit. `resetAt` is epoch ms, null when no response stated it; `resetInMs` is floored at 0. |
| `observedAt` · `readingAgeMs` | When the windows were read, epoch ms, and how long ago. Null when the seat has no reading yet. A seat nothing has used for a while keeps its last reading, which is why the age is here. |
| `pace7d` · `pace7dReason` | The weekly pace, -100 to +100, or null with the reason (below). |
| `summary.<provider>.lead` | The seat a new conversation would go to: the pool's own pick for Claude (`/accounts`' `bestAccount`), the ChatGPT seat with the most room. |
| `paceMaxReadingAgeMs` | The oldest reading a pace is computed from. |

A Claude seat's five-hour reset is stated only when the five-hour window is the one its last response named (`claim: five_hour`); otherwise `resetAt` is null on the `5h` window, and dario does not guess it. A seat whose responses carry no five-hour reading (a verified Ultra account, dario#1893) lists the `7d` window alone.

## Pace

Pace says how many days of even spending a seat is ahead of or behind its week, shrunk early in the week. It is the formula from dario#2000, on the seat's 7-day window:

```
elapsed%    = (now - (resetAt - 7 days)) / 7 days * 100, held to 0..100
raw         = (elapsed% - usedPercent) * 7
attenuation = 1 - 0.5 * (100 - elapsed%) / 100
pace7d      = raw * attenuation, held to -100..+100, one decimal
```

+100 is a full day ahead, 0 is on the even line, and a negative pace is over it. Half the week gone with 40% used is (50 - 40) * 7 = 70, times 0.75, so +52.5, printed `+53%`. It is not a forecast and knows nothing of burn rate. A pool has one pace per seat: there is no single week to measure a pool against.

The used share and the reset come from response headers, and the reset can be kept from an earlier response than the used share. Use outside dario (claude.ai, another machine on the same subscription) moves the week without dario seeing it, so an old reading under-counts and reads as ahead. So pace is computed only from a reading that fits, and is otherwise null with one of these reasons:

| `pace7dReason` | What it means |
|---|---|
| `no-reading` | The seat has served nothing since the proxy started. |
| `no-weekly-reset` | No response stated when the week resets, or the seat has no 7-day window. |
| `window-rolled` | The stated reset has passed: the next response starts the new week. |
| `reading-before-window` | The reading predates the week the reset closes. |
| `stale-reading` | The reading is older than `paceMaxReadingAgeMs` (an hour). The seat serving you is re-read on every response, so this is a seat nothing has used for a while. |

The windows stay on the seat in every case, so a client that wants a different tolerance can apply the formula itself.

## A status line

`dario usage --statusline` reads `GET /usage` from the proxy on port 3456 (`--port=N` or `DARIO_USAGE_PORT` for another, presenting `DARIO_API_KEY` when the environment has it) and prints one line: the lead seat of each provider, its windows and its pace, with the seat count when there is more than one.

```
claude:work (3 seats) 5h 42% 7d 31% pace +12%  codex:me 5h 3% 7d 10%
```

It always prints one line and exits 0, since a status bar shows whatever the command printed: `dario: proxy not running on :3456`, `dario: proxy wants a key (set DARIO_API_KEY)`, `dario: no seats`.

For Claude Code, in `~/.claude/settings.json`:

```json
{
  "statusLine": { "type": "command", "command": "dario usage --statusline" }
}
```

Claude Code passes its own session JSON on stdin; dario ignores it.
