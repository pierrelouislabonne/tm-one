# TM-ONE Protocol v1

The local hub (`hub/server.js`) runs inside the desktop app, on `localhost:4747`. The agents send it their events over HTTP (first part); the app drives the cubes from it, with the text lines of the last parts, over USB serial or, once paired, over Bluetooth. The agents' events never reach a cube itself.

## States

| State | Light | Meaning |
|---|---|---|
| `idle` | pulsing white dot (off before firmware 0.4.1) | no active agent |
| `thinking` | breathing blue | an agent is working |
| `waiting` | blinking amber + chime | an agent needs the user |
| `done` | solid green + ding | an agent has finished |
| `error` | double-blinking red + chime | an agent's turn died on an API error: answering won't fix it |

Priority, highest first: `error` › `waiting` › `thinking` › `done` › `idle`. The pseudo-state `end` removes a session.

## Inputs

### `POST /hook?agent=claude`
Body: the JSON of a Claude Code or Codex hook. Claude Code sends it whole (HTTP hook), Codex through `hooks/relay.js` (`?agent=codex`), which keeps only the fields used: `hook_event_name`, `session_id`, `cwd`, `notification_type` (for `Notification`), `agent_id` (present inside a subagent) and `error` (for `StopFailure`).

At `SessionStart` (Claude Code's goes through the relay too), the relay adds where the session can be found again, on macOS: `tty`, its terminal (`/dev/ttys003`), and `app`, the bundle id of the app it runs in (`com.apple.Terminal`), from `__CFBundleIdentifier` or else the app in front. The session keeps them for its later events. The menu bar uses them to bring the session forward.

Response: **always `200` with an empty body**, sent immediately. Claude Code treats an empty body as success and never blocks. Invalid JSON is ignored.

| `hook_event_name` | State |
|---|---|
| `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch` | `thinking` |
| `PermissionRequest`, `Elicitation` | `waiting` |
| `Notification` with `notification_type` ∈ {`permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog`, `agent_needs_input`} | `waiting` |
| `Stop` (without `agent_id`) | `done` |
| `StopFailure` (without `agent_id`), while the session is `thinking` | `error`; `waiting` when `error` is `max_output_tokens` (the user only has to say "continue") |
| `SessionStart`, `Interrupt` (Codex) | `idle` |
| `SessionEnd` | session removed |
| others (`SubagentStop`, `Notification` `idle_prompt`, …) | no change, the session is only "touched" |

### `GET|POST /state`
Generic signal for other tools. Parameters (in the URL or as JSON in the body):

| Parameter | Values | Default |
|---|---|---|
| `s` (or `state`) | `idle`, `thinking`, `waiting`, `done`, `error`, `end` | (required) |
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
  "cubes": [
    { "id": "f412fa1c2b3d", "mode": "bands", "global": "thinking", "bands": ["thinking"] }
  ],
  "sessions": [
    { "key": "claude:9f3a21c0", "agent": "claude", "project": "feedae", "cwd": "/Users/…/feedae",
      "state": "thinking", "since": 1764443625000, "tracked": true, "cube": "f412fa1c2b3d", "source": "PreToolUse",
      "error": "", "tty": "/dev/ttys003", "app": "com.apple.Terminal" }
  ],
  "timestamp": 1764443630000
}
```
- `global`: the highest-priority state among tracked sessions, on a cube or not.
- `sessions`: most urgent first, then in order of arrival.
- `error`: while the session is in `error`, why: `StopFailure`'s type (`rate_limit`, `authentication_failed`, `billing_error`, `server_error`…), `unknown` for a type TM-ONE doesn't know, empty after a generic signal.
- `tty`, `app`: where the session runs, from its `SessionStart` (see `/hook`), or empty.
- `project`: the name of the session's folder. Empty when there is none, or when the folder is one an app made for itself rather than a project: inside the system's app data (`~/Library` on macOS, `%APPDATA%` and `%LOCALAPPDATA%` on Windows, where the Claude app keeps its scratch sessions and Cowork's) or temporary folders, or the Codex app's folder for a conversation without a project (`~/Documents/Codex/<date>/…`). `cwd` keeps the folder either way.
- `bands`: in `priority` mode, `[global]`. In `bands` mode, one state per active tracked session, at most 4, in order of arrival. Equals `["idle"]` when no session is active.
- `cubes`: what each cube shows, in the app's order: `global` and `bands` as above, worked out from the tracked sessions put on that cube only, in the cube's own `mode`. Empty for the hub run without the app. A cube's `id` is its chip's address (`id`, under "USB serial"), or `legacy` for one whose firmware doesn't tell it.
- `cube`: the cube a session was put on, by hand in the app, or empty. A session goes on no cube by itself: until it is put on one, it lights none. It stays there until it ends (`SessionEnd`, or an hour of silence), or until the app takes it off a cube out of reach for 20 s; putting it on a cube follows it even inside an ignored project.

### Sounds
`chime` when a tracked session enters `error` or `waiting`, `ding` when it enters `done`. Each cube plays the sound of the sessions on it (`sound`, below); the app chimes on the computer for the cubes whose sound is on.

## Settings
The display mode (`priority` or `bands`), a session switched off, the ignored project folders (by folder prefix), the cubes the app knows, each one's mode and its magnet (while on, every new session goes on that cube; one cube at a time): set in the app's window, which runs the hub. They are kept in `~/.tm-one/settings.local.json`, read by `node hub/server.js` too. Which cube a session is on isn't kept: a session lasts no longer than the hub.

Errors are returned as `{ "error": "<message>" }`.

## Timeouts (defaults)
| Situation | Timeout | Effect |
|---|---|---|
| `thinking` with no event at all | 20 min | → `idle` |
| `done` | 10 min | → `idle` |
| `waiting` | 30 min | → `idle` |
| `error` | 30 min | → `idle` |
| `idle` with no event | 1 h | session removed |

## Security
- The local hub listens on `127.0.0.1` only. It serves no web page (`GET` on anything else → `404`).
- A request from a web page of another site is rejected (`403`), whatever its method: `Sec-Fetch-Site` `cross-site` or `same-site`, or an `Origin` that isn't the hub. So is a request whose `Host` isn't `localhost`, `127.0.0.1` or `[::1]` (DNS rebinding). Hooks and curl send none of these.
- Claude Code sends the whole hook JSON to the hub, prompt and tool output included, over the loopback interface. The relay sends only the fields listed under `/hook`. The hub keeps only event names, session identifiers, folder paths, a `StopFailure`'s error type (never its message) and where a session runs (`tty`, `app`), and the cube receives nothing but the display.

## USB serial (desktop app → cube)

When the cube is plugged into the computer, the desktop app (`desktop/`) sends it the display over USB serial: hooks post to the hub in the app, and the app forwards `bands` and `global` to the cube. The hub makes every choice: the cube applies no priority order of its own. Unplugged, the same lines go over Bluetooth (next part).

- **Port**: the XIAO ESP32-S3's built-in USB serial (Espressif vendor id `0x303A`). The baud rate is ignored over USB.
- **White dot**: whenever there is nothing to show, the cube pulses a dim white dot (growing and shrinking as it does, from firmware 0.7.1), so that it always looks alive. While every band is `idle` (no active agent; from firmware 0.4.1), and without the app: from power-up until the app's first line, at once after `bye`, and after 30 s without any line.
- **Format**: one ASCII text line per message, ending with `\n` (a `\r` before it is ignored). At most 95 characters. Unknown lines are ignored.

| Direction | Line | Meaning |
|---|---|---|
| app → cube | `hello` | Are you a TM-ONE? |
| cube → app | `tm-one <protocol> <version>` | Answer to `hello`, e.g. `tm-one 1 0.1.0`. This document is protocol `1`. |
| app → cube | `id` | Which cube are you? Sent right after the answer to `hello`, to firmware 0.6.0 or later only; the app waits 1.5 s for the answer before it sends the display. |
| cube → app | `id <address>` | Answer to `id`: the chip's factory MAC address, 12 lowercase hex digits (`id f412fa1c2b3d`). The same over USB and Bluetooth: macOS never tells the app a Bluetooth address, so this is how the app tells several cubes apart, and knows the cube it reaches over Bluetooth is the one it just saw over USB. |
| app → cube | `show <state> [<state>…]` | The display: 1 to 4 bands, each `idle`, `thinking`, `waiting`, `done` or `error`. In priority mode, a single band. A line with an unknown state is ignored entirely: `error` only goes to firmware 0.5.0 or later (its version, from the answer to `hello`), older firmware gets `waiting` in its place, in `led` lines too. |
| app → cube | `led <state>` | The board's own LED, which shows a single state: `global` from `GET /api/state`. Sent right after every `show` line. A `show` line also puts its first band on this LED, so an app that never sends `led` still lights it right in priority mode. Firmware before 0.2.0 ignores this line and picks the state itself. |
| app → cube | `spin slow` / `spin fast` | A session is being dragged in the window: a white light circles the matrix, one turn in 3 s (`slow`; 1.5 s in firmware 0.7.0) or 0.5 s (`fast`, the cube under the pointer), until the next `show` line. Sent to firmware 0.7.0 or later only; during the drag it replaces the `show` and `led` lines, keepalive included. Older firmware ignores it. |
| app → cube | `sound chime` / `sound ding` | See "Sounds". |
| app → cube | `bye` | The app is leaving (quit, uninstall): the cube shows its white dot at once instead of after 30 s. Sent after `show idle` and `led idle`, which firmware before 0.3.0 (which ignores `bye`) needs to go dark. |
| any → cube | `test` | Wiring test: lights 1 LED through D0, 2 through D1 … 11 through D10, 3 s each, until the next `show` line. For diagnosis only. |
| app → cube | `pair <secret>` | USB only. The secret that lets this app drive the cube over Bluetooth: 16 bytes in 32 hex digits. The cube keeps it in its flash (written only when it changes) and drops a Bluetooth connection proved with the previous one. Firmware before 0.4.0 ignores this line. |
| cube → app | `paired` | Answer to `pair`. Without an answer within 2 s, the app takes it that the firmware has no Bluetooth. |
| any → cube | `ble` | USB only. The cube's Bluetooth state, for diagnosis. Firmware before 0.4.3 ignores this line. |
| cube → app | `ble <state> <address>` | Answer to `ble`: `advertising` (waiting for the app), `connected` (a connection that hasn't proved itself yet), `authed` (the app is driving it) or `idle` (started, neither advertising nor connected), and the cube's Bluetooth address. `ble failed <step> [<reason>]` instead when Bluetooth didn't start: the step that failed (`begin`, `server`, `service`, `characteristics`, `start`, `advertise`…) and the stack's reason when it gives one. |

- **Handshake**: the app sends `hello` on opening the port, and again 1.25 s later. Without an answer after 2.5 s, it closes the port so other tools (Arduino, esptool) can use the board. It does the same when the answer gives another protocol than its own, and says which side to update: the app for a newer protocol, the firmware for an older one.
- **Keepalive**: the app sends the current `show` and `led` lines again every 5 s. Without any valid line for 30 s (app closed, computer asleep), the cube goes back to `idle` and shows the white dot again.
- **Quitting**: the app sends `show idle`, `led idle` and `bye`, in one write, before closing the port.
- **Pairing**: once the cube has answered `hello`, the app sends `pair` with its secret, every time: plugging the cube into a computer gives it to that computer's app. The app has one secret for all its cubes.
- **Several cubes**: the app opens every Espressif board plugged in, each with its own lines. A cube on firmware before 0.6.0 has no `id`: the app drives one such cube, and offers the others the update.

## Bluetooth (desktop app → cube)

A paired cube that isn't plugged in is reached over Bluetooth Low Energy: the lines of "USB serial", over a GATT connection, once the app has proved it holds the secret. Plugged in again, USB takes over and the app lets go of the Bluetooth connection.

- **Advertising**: the cube advertises the service UUID below (and its name, `TM-ONE`, in the scan response). The app scans for that service.
- **Service** `cbc98235-219d-4ac6-bb2e-d0f030589ea2`:

| Characteristic | UUID | Properties | Carries |
|---|---|---|---|
| RX | `cbc98236-219d-4ac6-bb2e-d0f030589ea2` | write, write without response | app → cube lines |
| TX | `cbc98237-219d-4ac6-bb2e-d0f030589ea2` | notify | cube → app lines |

- **Pieces**: a line may arrive in several pieces. The app writes at most 20 bytes at a time, each write acknowledged, in order; the cube notifies at most MTU − 3 bytes at a time. Both sides put the lines back together at `\n`, as over USB. Same 95-character limit.
- **Proof**: on every connection, before anything else. Until then the cube only answers `hello`, `nonce` and `auth`, and ignores every other line; a connection that hasn't proved itself within 10 s is dropped.

| Direction | Line | Meaning |
|---|---|---|
| app → cube | `nonce` | Asks for a challenge. |
| cube → app | `nonce <challenge>` | 16 random bytes in 32 hex digits, new each time. `unpaired` instead when the cube has no secret yet. |
| app → cube | `auth <proof>` | HMAC-SHA256, keyed with the secret's 16 bytes, of the challenge as written (its 32 hex characters), in 64 hex digits. |
| cube → app | `auth ok` \| `auth failed` | After `auth failed`, the cube disconnects. A challenge is good for one try. |

- **Then**: `hello`, `id`, the display, the keepalive and `bye`, exactly as over USB. `pair` isn't accepted over Bluetooth; `id` only once the app has proved itself.
- **One connection**: the cube listens to a single connection. Another one, while the app is connected and has proved itself, is dropped at once.
- **Several cubes**: the app holds one connection per cube, and keeps looking while one of its paired cubes isn't reached. A cube it reaches over USB is left alone over Bluetooth: its connection there is closed without `bye`, since USB drives the cube now.
- **Losing the connection** (out of reach, the computer asleep): as with USB without `bye`, the cube keeps the last display for 30 s, then shows its white dot. The app looks for it again.
- **Several cubes nearby**: the app tries each cube advertising the service. One that turns it away (`unpaired`, `auth failed`) is left alone for a minute.
- **Security**: the secret never goes over the air, and an old proof is worth nothing against a new challenge: without the secret, someone nearby can't drive the cube. The link itself isn't encrypted: a radio sniffer nearby could read the states the cube shows, nothing more (no session, project or prompt ever reaches the cube), and a determined attacker could in theory inject lines into a connection the app has already proved. BLE link encryption would close that; it isn't there yet.
