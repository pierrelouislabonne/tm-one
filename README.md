# TM-ONE

A light cube that shows at a glance what your AI agents are doing.

| Light | State | What it means |
|---|---|---|
| Off | Idle | No active agent |
| Breathing blue | Thinking | An agent is working, nothing to do |
| Blinking amber + chime | Waiting | An agent needs you (permission, question) |
| Solid green | Done | An agent has finished, your turn |

This repository contains the **software V1**. It can be tested without the hardware thanks to a **virtual cube** that runs in your browser and exposes exactly the same interface as the future cube (XIAO ESP32-S3).

```
Claude Code ──HTTP hook───────────▶ virtual cube (localhost:4747)   ← today
Codex ───────hook → relay.js ─────▶ virtual cube (localhost:4747)
Claude Code / Codex ──────────────▶ real cube (tm-one.local)        ← once the hardware arrives
```

## Installation

You need **Node.js 18 or later** ([nodejs.org](https://nodejs.org)). Claude Code and Codex don't necessarily install it: their native installers don't need it. No other dependency.

### Claude Code (terminal, VS Code, desktop app)

TM-ONE is a plugin. Nothing to type in a terminal.

1. **In Claude Code**, type:
   ```
   /plugin install tm-one --marketplace <your-account>/tm-one
   ```
   Or, in VS Code: `/plugins` › **Marketplaces** tab › add `<your-account>/tm-one` › **Plugins** tab › **TM-ONE** › **Install**.
2. **Open a new session.** The virtual cube starts on its own and its page opens in your browser.

That's it. Click **"Enable sound"** on the page to hear the chime: browsers block sound until the page has been clicked.

To remove TM-ONE: `/plugins` › **TM-ONE** › **Uninstall** (or **Disable**). All hooks go with it.

> Don't combine the plugin with the manual hooks (`npm run hooks:install`), otherwise every event arrives twice. Remove them with `npm run hooks:uninstall`.

### Codex (desktop app)

1. **Add the TM-ONE marketplace.** Open the TM-ONE folder as a project in Codex, then restart the app: the `.agents/plugins/marketplace.json` marketplace shows up under **Plugins**. Alternatively, once, in a terminal: `codex plugin marketplace add <your-account>/tm-one`.
2. **Plugins** › **TM-ONE** › **Install**.
3. **Approve the hooks**: **Settings › Hooks** (or **Review hooks** in the input area). In the Codex CLI: `/hooks`. Codex ignores a plugin's hooks until you approve them, and asks again after every update that changes them.

> If you installed version 0.1.0 before this release, restart Codex after updating to 0.1.1. That version used an obsolete manifest location, so Codex installed the plugin but did not discover its hooks.

Differences from Claude Code:
- Codex has no HTTP hooks. Each event goes through `hooks/relay.js`, which forwards it to the cube.
- Codex has no `Notification` event: amber lights up for permission requests, not for a question asked in the chat (the cube turns green instead).
- Pressing Escape during a turn (`Interrupt`) puts the cube back to idle.
- Does not work with Codex in the cloud: hooks must run on your computer.
- **Not yet tried on a real Codex.** The files follow OpenAI's documentation, but the exact event payloads still need to be checked.

### Where the virtual cube lives

- When started by the plugin, it runs in the background and outlives the session. Later sessions find it again.
- Settings: `~/.tm-one/settings.local.json`. Log: `~/.tm-one/simulator.log`.
- To stop it: restart the computer, or `kill $(cat ~/.tm-one/simulator.pid)`.
- To avoid opening the page on every start: environment variable `TMONE_OPEN=0`.

## What the plugin does

| Event | Cube state |
|---|---|
| `UserPromptSubmit`, `PreToolUse`, `PostToolUse` | Thinking |
| `PermissionRequest`, `Notification` (`permission_prompt`…) | Waiting |
| `Stop` (main agent) | Done |
| `SessionStart` | Idle (the session appears in the list). Also starts the virtual cube if it isn't running. |
| `Interrupt` (Codex) | Idle |
| `SessionEnd` | The session disappears |

Files:

```
.claude-plugin/plugin.json        Claude Code manifest        → hooks/claude.json (HTTP hooks)
.claude-plugin/marketplace.json   Claude Code marketplace
.codex-plugin/plugin.json         Codex manifest              → hooks/codex.json (commands → relay.js)
.agents/plugins/marketplace.json  Codex marketplace
```

There is deliberately no `hooks/hooks.json`: Claude Code and Codex both load that file by default, and each would pick up the other's hooks.

The relay never writes anything to standard output (for `SessionStart`, the agent would read that text) and always exits with code 0: a missing cube never gets in the agent's way.

## Without the plugin (development, other tools)

```bash
# 1. Start the virtual cube (keep this terminal open)
npm start
# → opens http://localhost:4747

# 2. In another terminal: connect Claude Code to the cube
npm run hooks:install
```

> While these hooks are installed, keep the simulator running. Otherwise Claude Code shows a small, harmless error on every event. To remove everything: `npm run hooks:uninstall`.

`hooks/installer.js` adds **HTTP hooks** to `~/.claude/settings.json`:

- **Backup**: the file is copied before every change (`settings.json.before-tm-one-…`).
- **Your existing hooks are kept.** TM-ONE hooks are recognized by the `X-TM-One` header and can be removed on their own.
- **Options**:

```bash
node hooks/installer.js --project ~/Projects/feedae   # a single project (the project's .claude/settings.json)
node hooks/installer.js --url http://tm-one.local/hook?agent=claude   # to the real cube
node hooks/installer.js --full          # adds recent events (API errors, MCP dialogs)
node hooks/installer.js --dry-run       # prints the result without writing anything
node hooks/installer.js --uninstall     # removes only the TM-ONE hooks
```

### Other tools (Cursor, scripts…)

Any tool can drive the cube with a simple request:

```bash
curl "http://localhost:4747/state?s=thinking&agent=cursor&session=42&cwd=$PWD"
curl "http://localhost:4747/state?s=waiting&agent=cursor&session=42"
curl "http://localhost:4747/state?s=done&agent=cursor&session=42"
curl "http://localhost:4747/state?s=end&agent=cursor&session=42"   # removes the session
```

A tool with command-type hooks (like Codex) can also call `node hooks/relay.js --agent <name>`, passing the event JSON on standard input.

The **"Test without Claude"** panel on the page does the same in one click.

## Multiple agents

Each session is tracked separately (key `agent:session`). Subagents are attached to their session and their end is ignored.

- **Priority mode** (default): a single color, that of the most urgent state. The order is Waiting › Done › Thinking › Idle.
- **Bands mode**: one vertical band per active agent, up to 4, left to right in order of arrival. Beyond 4, the most urgent ones are kept.
- **Choosing which agents are tracked**: on the page, check or uncheck an agent, or click "Always ignore this project". Ignored projects are saved in the settings.
- **Timeouts**: "Thinking" with no news for 20 min goes idle. "Done" turns off after 10 min. Unhandled "Waiting" turns off after 30 min. A session silent for 1 h is removed.

## Layout

```
src/state.js             state logic (events → states, priorities, timeouts). Reference for the firmware.
simulator/server.js      dependency-free HTTP server: /hook, /state, live stream, settings
simulator/public/        virtual cube page
hooks/claude.json        Claude Code plugin hooks
hooks/codex.json         Codex plugin hooks
hooks/relay.js           stdin → cube relay, and automatic start of the virtual cube
hooks/installer.js       manual hook installation (without the plugin)
firmware/                coming soon: XIAO ESP32-S3 + 8×8 matrix
test/                    npm test
PROTOCOL.md              the interface shared by the simulator and the cube
CONTRIBUTING.md          commit conventions
```

## Tests

```bash
npm test
```

The tests cover event mapping, a full turn, priorities across multiple agents, bands mode, tracking and per-project rules, timeouts, sounds, the server (hook, generic signal, live stream, protection against other sites), the installer (merge, backup, removal), both plugins (consistent manifests and hooks) and the relay (forwarding, silence, automatic cube start).

To validate the Claude Code plugin: `claude plugin validate .`

## Contributing

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/). See [CONTRIBUTING.md](CONTRIBUTING.md).

## Roadmap

1. **XIAO ESP32-S3 firmware**: Wi-Fi, mDNS `tm-one.local`, the same interface as `PROTOCOL.md`, animations on the matrix and chime. The plugin will then send to the real cube: `TMONE_URL` already allows this for the relay; Claude Code's HTTP hooks still need adapting.
2. **Chrome extension** for the claude.ai chat.
3. **Internet relay** (ntfy.sh, then an in-house service) for cloud sessions.
4. **Companion app** for the Claude Desktop chat.
