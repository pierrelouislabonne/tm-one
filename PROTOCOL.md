# TM-ONE Protocol v1

The simulator and the future cube expose the same HTTP interface. Only the address changes: `localhost:4747` for the simulator, `tm-one.local` (port 80) for the cube.

## States

| State | Light | Meaning |
|---|---|---|
| `idle` | off | no active agent |
| `thinking` | breathing blue | an agent is working |
| `waiting` | blinking amber + chime | an agent needs the user |
| `done` | solid green + ding | an agent has finished |

Priority, highest first: `waiting` › `done` › `thinking` › `idle`. The pseudo-state `end` removes a session.

## Inputs

### `POST /hook?agent=claude`
Body: the JSON of a Claude Code or Codex hook, unchanged. Claude Code sends it directly (HTTP hook), Codex through `hooks/relay.js` (`?agent=codex`). Fields used: `hook_event_name`, `session_id`, `cwd`, `notification_type` (for `Notification`) and `agent_id` (present inside a subagent).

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
    { "key": "claude:9f3a21c0", "agent": "claude", "project": "feedae", "cwd": "/Users/…/feedae",
      "state": "thinking", "since": 1764443625000, "tracked": true, "source": "PreToolUse" }
  ],
  "timestamp": 1764443630000
}
```
- `global`: the highest-priority state among tracked sessions.
- `bands`: in `priority` mode, `[global]`. In `bands` mode, one state per active tracked session, at most 4, in order of arrival. Equals `["idle"]` when no session is active.

### `GET /api/stream` (Server-Sent Events)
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
- The simulator listens on `127.0.0.1` only, unless started with `--lan`.
- A modifying request carrying an `Origin` header from another site is rejected (`403`). Claude Code hooks don't send one.
- Only event names, session identifiers and folder paths are transmitted. No conversation text is used.
