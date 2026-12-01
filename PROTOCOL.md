# TM-ONE Protocol v1

The local hub (`hub/server.js`) runs inside the desktop app, on `localhost:4747`. The agents send it their events over HTTP (first part); the app drives the cube from it, with the text lines of the last part, over USB serial today and over Wi-Fi later. The agents' events never reach the cube itself.

## States

| State | Light | Meaning |
|---|---|---|
| `idle` | off | no active agent |
| `thinking` | breathing blue | an agent is working |
| `waiting` | blinking amber + chime | an agent needs the user |
| `done` | solid green + ding | an agent has finished |

Priority, highest first: `waiting` › `thinking` › `done` › `idle`. The pseudo-state `end` removes a session.

## Inputs

### `POST /hook?agent=claude`
Body: the JSON of a Claude Code or Codex hook. Claude Code sends it whole (HTTP hook), Codex through `hooks/relay.js` (`?agent=codex`), which keeps only the fields used: `hook_event_name`, `session_id`, `cwd`, `notification_type` (for `Notification`) and `agent_id` (present inside a subagent).

The relay also adds `entrypoint`, where the session runs. The session keeps it for the events that come without it, and shows it as `origin`.
- Claude Code (its `SessionStart` goes through the relay): the `CLAUDE_CODE_ENTRYPOINT` the session runs with: `cli` in a terminal, `claude-vscode`, `claude-desktop` in the Claude app, `local-agent` for Cowork, `sdk-ts`…
- Codex (every event): its originator, `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`: `Codex` in the Codex app, `codex_vscode` in the extension. The CLI doesn't set it: at `SessionStart`, the relay then goes by the path of the Codex executable it runs under (`Codex`, `codex_vscode`, or `codex_cli_rs` for the CLI).

Each tool only reads its own variable: a Codex started from a Claude Code session inherits Claude Code's, and the other way round.

Response: **always `200` with an empty body**, sent immediately. Claude Code treats an empty body as success and never blocks. Invalid JSON is ignored.

| `hook_event_name` | State |
|---|---|
| `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch` | `thinking` |
| `PermissionRequest`, `Elicitation` | `waiting` |
| `Notification` with `notification_type` ∈ {`permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog`, `agent_needs_input`} | `waiting` |
| `Stop` (without `agent_id`) | `done` |
| `StopFailure` (without `agent_id`) | `waiting` |
| `SessionStart`, `Interrupt` (Codex) | `idle` |
| `SessionEnd` | session removed |
| others (`SubagentStop`, `Notification` `idle_prompt`, …) | no change, the session is only "touched" |

### `GET|POST /state`
Generic signal for other tools. Parameters (in the URL or as JSON in the body):

| Parameter | Values | Default |
|---|---|---|
| `s` (or `state`) | `idle`, `thinking`, `waiting`, `done`, `end` | (required) |
| `agent` | tool name | `other` |
| `session` | free-form identifier | `default` |
| `cwd` | project folder | empty |

Response: `200` with the current display as JSON, or `400` if the state is unknown.

## Outputs

### `GET /api/state`
```json
{
  "mode": "priority",
  "global": "waiting",
  "bands": ["waiting"],
  "sessions": [
    { "key": "claude:9f3a21c0", "agent": "claude", "origin": "claude-desktop", "project": "feedae", "cwd": "/Users/…/feedae",
      "state": "thinking", "since": 1764443625000, "tracked": true, "source": "PreToolUse" }
  ],
  "timestamp": 1764443630000
}
```
- `global`: the highest-priority state among tracked sessions.
- `origin`: where the session runs, from `entrypoint` (empty when unknown: a generic signal, a session the hub didn't see start, or a Codex CLI on Windows).
- `bands`: in `priority` mode, `[global]`. In `bands` mode, one state per active tracked session, at most 4, in order of arrival. Equals `["idle"]` when no session is active.

### `GET /api/stream` (Server-Sent Events)
For tools that follow the display. The app itself reads the hub directly.
- `event: state`: the full display, on every change.
- `event: sound`: `"chime"` when a tracked session enters `waiting`, `"ding"` when it enters `done`.

## Settings
- `POST /api/mode` `{ "mode": "priority" | "bands" }`
- `POST /api/track` `{ "key": "claude:9f3a…", "track": false }`: for the current session only.
- `POST /api/rule` `{ "cwd": "/Users/…/personal", "ignore": true }`: permanent rule, by folder prefix.

Errors are returned as `{ "error": "<message>" }`.

## Timeouts (defaults)
| Situation | Timeout | Effect |
|---|---|---|
| `thinking` with no event at all | 20 min | → `idle` |
| `done` | 10 min | → `idle` |
| `waiting` | 30 min | → `idle` |
| `idle` with no event | 1 h | session removed |

## Security
- The local hub listens on `127.0.0.1` only (the standalone `node hub/server.js` can take `--lan`). It serves no web page (`GET` on anything else → `404`).
- A request from a web page of another site is rejected (`403`), whatever its method: `Sec-Fetch-Site` `cross-site` or `same-site`, or an `Origin` that isn't the hub. So is a request whose `Host` isn't `localhost`, `127.0.0.1` or `[::1]` (DNS rebinding). Hooks and curl send none of these.
- Claude Code sends the whole hook JSON to the hub, prompt and tool output included, over the loopback interface. The relay sends only the fields listed under `/hook`. The hub keeps only event names, session identifiers and folder paths, and the cube receives nothing but the display.

## USB serial (desktop app → cube)

When the cube is plugged into the computer, the desktop app (`desktop/`) sends it the display over USB serial: hooks post to the hub in the app, and the app forwards `bands` to the cube. The Wi-Fi mode (to do) will carry the same lines over the network.

- **Port**: the XIAO ESP32-S3's built-in USB serial (Espressif vendor id `0x303A`). The baud rate is ignored over USB.
- **Format**: one ASCII text line per message, ending with `\n` (a `\r` before it is ignored). At most 95 characters. Unknown lines are ignored.

| Direction | Line | Meaning |
|---|---|---|
| app → cube | `hello` | Are you a TM-ONE? |
| cube → app | `tm-one <protocol> <version>` | Answer to `hello`, e.g. `tm-one 1 0.1.0`. This document is protocol `1`. |
| app → cube | `show <state> [<state>…]` | The display: 1 to 4 bands, each `idle`, `thinking`, `waiting` or `done`. In priority mode, a single band. A line with an unknown state is ignored entirely. |
| app → cube | `sound chime` / `sound ding` | Same as the `sound` event of `/api/stream`. |
| any → cube | `test` | Wiring test: lights 1 LED through D0, 2 through D1 … 11 through D10, 3 s each, until the next `show` line. For diagnosis only. |

- **Handshake**: the app sends `hello` on opening the port, and again 1.25 s later. Without an answer after 2.5 s, it closes the port so other tools (Arduino, esptool) can use the board.
- **Keepalive**: the app sends the current `show` line again every 5 s. Without any valid line for 30 s (app closed, computer asleep), the cube goes back to `idle`.
- **Quitting**: the app sends `show idle` before closing the port.
