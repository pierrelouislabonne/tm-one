# TM-ONE

A light cube that shows at a glance what your AI agents are doing.

| Light | State | What it means |
|---|---|---|
| Off | Idle | No active agent |
| Breathing blue | Thinking | An agent is working, nothing to do |
| Blinking amber + chime | Waiting | An agent needs you (permission, question) |
| Solid green | Done | An agent has finished, your turn |

This repository contains the **software V1**. Hooks talk to a **local hub** that exposes exactly the same interface as the future cube (XIAO ESP32-S3). The **desktop app** shows the cube on screen and drives the real one over USB. There is no web page: the cube is only shown in the app.

```
Claude Code ──HTTP hook───────────▶ local hub (localhost:4747) ──▶ desktop app ──USB──▶ cube   ← today
Codex ───────hook → relay.js ─────▶ local hub (localhost:4747)
Claude Code / Codex ──────────────▶ real cube (tm-one.local)                                   ← once Wi-Fi mode exists
```

## Installation

For the command line and the plugins below, you need **Node.js 18 or later** ([nodejs.org](https://nodejs.org)). Claude Code and Codex don't necessarily install it: their native installers don't need it. No other dependency. The packaged [desktop app](#packaging-dmg) needs none: it connects the agents with its own.

### Quickest: one command for Claude Code and Codex

No plugin, no marketplace, no clone. In a terminal:

```bash
npx github:<your-account>/tm-one install
```

1. It sets up every tool it finds on your computer (`~/.claude`, `~/.codex`), for all projects.
2. **Claude Code**: open a new session. The local hub starts on its own. Open the [desktop app](#desktop-app-prototype) to see the cube.
3. **Codex**: approve the hooks once: `/hooks` in the CLI, or **Settings › Hooks** in the app. Codex skips hooks until you approve them, and asks again if they change.

What it writes (each file is backed up first, your other hooks are kept):

```
~/.tm-one/app/            a copy of the relay and the local hub (the npx cache is temporary)
~/.claude/settings.json   HTTP hooks, plus SessionStart → relay, which starts the local hub
~/.codex/hooks.json       command hooks → relay (Codex has no HTTP hooks)
```

To update, run the same command again. To remove TM-ONE, see [Uninstalling](#uninstalling).

> Use either this command or the plugins below, not both: otherwise every event arrives twice.

### Or as a plugin: Claude Code (terminal, VS Code, desktop app)

Nothing to type in a terminal, and updates come through the plugin system.

1. **In Claude Code**, type:
   ```
   /plugin install tm-one --marketplace <your-account>/tm-one
   ```
   Or, in VS Code: `/plugins` › **Marketplaces** tab › add `<your-account>/tm-one` › **Plugins** tab › **TM-ONE** › **Install**.
2. **Open a new session.** The local hub starts on its own.
3. Open the [desktop app](#desktop-app-prototype) to see the cube. Turn on **Sound** there to hear the chime on the computer.

To remove the plugin: `/plugins` › **TM-ONE** › **Uninstall** (or **Disable**). All hooks go with it. To remove the local hub and its files as well, see [Uninstalling](#uninstalling).

> Don't combine the plugin with the one-command install, otherwise every event arrives twice. Remove the one-command install's hooks, and keep the plugin, with `node ~/.tm-one/app/hooks/installer.js uninstall --claude --codex`.

### Or as a plugin: Codex (desktop app)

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

### Where the local hub lives

- When started by a session or by the desktop app, it runs in the background and outlives them. Later sessions find it again.
- It has no web page: `localhost:4747` only answers the hooks, the generic signal and the app.
- Settings: `~/.tm-one/settings.local.json`. Log: `~/.tm-one/hub.log`. With the one-command install, its code lives in `~/.tm-one/app/`.
- To stop it: restart the computer, or `kill $(cat ~/.tm-one/hub.pid)`. [Uninstalling](#uninstalling) stops it too.

## Uninstalling

From the [desktop app](#desktop-app-prototype): menu bar › **Uninstall TM-ONE…**. Or in a terminal:

```bash
npx github:<your-account>/tm-one uninstall
```

Either way, it removes everything TM-ONE added to this computer, however it was installed:

| What | How |
|---|---|
| Hooks in `~/.claude/settings.json` and `~/.codex/hooks.json` | the TM-ONE ones only, after a backup |
| The Claude Code and Codex plugins, and the `tm-one` marketplace | with each tool's own command (`claude plugin uninstall`, `codex plugin remove`). When it can't find one, it says what to do by hand. |
| The local hub | stopped |
| `~/.tm-one` | deleted, except `backups/`: what the board held before it was flashed |
| The desktop app's settings | deleted (macOS: `~/Library/Application Support/tm-one-desktop`) |

Then restart any open Claude Code or Codex session. `--dry-run` lists what would go, without removing anything. `--claude` or `--codex` only removes that tool's hooks.

Left in place: the ESP32 support for Arduino that `firmware/flash.sh` installs (about 7 GB, `~/Library/Arduino15` on macOS), since other Arduino projects may use it. Only someone who builds or flashes a cube needs it; a cube that comes flashed doesn't.

## What the plugin does

| Event | Cube state |
|---|---|
| `UserPromptSubmit`, `PreToolUse`, `PostToolUse` | Thinking |
| `PermissionRequest`, `Notification` (`permission_prompt`…) | Waiting |
| `Stop` (main agent) | Done |
| `SessionStart` | Idle (the session appears in the list). Also starts the local hub if it isn't running. |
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

## The installer (development, options)

From a clone, the installer is the same as the `npx` command:

```bash
# 1. Start the local hub (optional: the first Claude Code or Codex session, or the desktop app, starts it)
npm start
# → listens on http://localhost:4747 (no page: open the desktop app to see the cube)

# 2. Connect Claude Code and Codex to the cube
npm run hooks:install          # = node hooks/installer.js install
npm run hooks:uninstall        # = node hooks/installer.js uninstall (removes everything: see Uninstalling)
```

- **Backup**: each file is copied before every change (`settings.json.before-tm-one-…`, `hooks.json.before-tm-one-…`). A file that would not change is left alone.
- **Your existing hooks are kept.** TM-ONE hooks are recognized by the `X-TM-One` header (HTTP hooks) or by their call to `relay.js` (command hooks), and are removed on their own.
- **Hooks of the earlier installer** (HTTP only, no automatic start) are replaced on the next install.
- **Options**:

```bash
node hooks/installer.js --claude                       # only Claude Code (or --codex)
node hooks/installer.js --project ~/Projects/feedae    # a single project: its .claude/settings.json and .codex/hooks.json
node hooks/installer.js --url http://tm-one.local      # to the real cube
node hooks/installer.js --full                         # Claude Code: adds recent events (API errors, MCP dialogs)
node hooks/installer.js --dry-run                      # prints the result without writing anything
```

Codex only runs a project's hooks once that project is trusted.

### Other tools (Cursor, scripts…)

Any tool can drive the cube with a simple request:

```bash
curl "http://localhost:4747/state?s=thinking&agent=cursor&session=42&cwd=$PWD"
curl "http://localhost:4747/state?s=waiting&agent=cursor&session=42"
curl "http://localhost:4747/state?s=done&agent=cursor&session=42"
curl "http://localhost:4747/state?s=end&agent=cursor&session=42"   # removes the session
```

A tool with command-type hooks (like Codex) can also call `node hooks/relay.js --agent <name>`, passing the event JSON on standard input.

The **"Test without an agent"** panel in the desktop app does the same in one click.

## Desktop app (prototype)

A menu bar app that opens its window when the cube is plugged in. It is the only place where the cube is shown on the computer.

```bash
cd desktop
npm install
npm start          # or, from the root: npm run desktop
```

- **First run**: the window opens on a four-step setup. **Cube**: plug it in; once the firmware answers, the app lights it solid green and asks whether it is lit (if not, it points at the board's LED and the wiring). **Agents**: connect Claude Code and Codex. **Try it**: open a new session and watch the lights get ticked off as a real agent works and finishes; **Show** lights each color on demand. **Settings**: sound, display mode, open at login. Each step can be skipped. After a setup done without a cube, the cube step opens again on its own the first time a cube answers. Menu bar › **Set up TM-ONE…** runs it again. Progress is kept in `setup.json`, in the app's data folder.
- **Menu bar**: the icon takes the color of the cube's state. Closing the window keeps the app running there.
- **Uninstall**: menu bar › **Uninstall TM-ONE…** removes TM-ONE from the computer ([Uninstalling](#uninstalling)), turns the cube off and quits. A packaged app then goes to the Trash.
- **Cube detection**: polls the serial ports every 2 s for an Espressif board (USB vendor id `0x303A`, which the XIAO ESP32-S3 uses). When one is plugged in, the window opens and a notification appears. Any ESP32 board matches for now. Once the firmware names itself "TM-ONE" in its USB descriptors, that board wins over the others.
- **Sending to the real cube**: once the board answers `hello` (TM-ONE firmware, see [firmware/README.md](firmware/README.md)), the app sends it the display over USB serial at every change. A board without the firmware is left alone. See "USB serial" in `PROTOCOL.md`.
- **Agents on this computer**: Claude Code and Codex, whether they are installed, how they reach the cube (plugin, hooks, or both, which would make every event arrive twice), and how many of their processes are running. **Connect** runs the same installer as `npx … install`, for that tool only (in the packaged app, the hooks then run with the app's own Node.js: see [Packaging](#packaging-dmg)).
- **The cube on screen**: the window shows the cube live (same colors and rhythm as the real one), with the display mode, the finish, the sessions to track or ignore, and test buttons. **Sound** plays the chime on the computer, even while the window is hidden (off by default).
- **Local hub**: the app starts it if nothing answers on `localhost:4747`.

**Open at login** only works in the packaged app, where a first run turns it on (it can be unticked in the setup's Settings): the cube only lights up while the app runs. On its first run from Downloads or the disk image, the app offers to move itself to Applications. The app can't see AI chats that run in a browser.

Electron, `serialport` and `electron-builder` are only installed in `desktop/`. The rest of the repository still has no dependencies.

### Packaging (`.dmg`)

```bash
npm run desktop:dist     # → desktop/dist/TM-ONE-0.1.0-arm64.dmg (for this Mac's processor)
```

The app carries a copy of `hooks/`, `hub/server.js` and `src/state.js` in its resources (`Contents/Resources/core`): it starts the local hub from there, with its own binary as Node, and the installer copies them to `~/.tm-one/app`. The icon is drawn by `npm --prefix desktop run icon` (`desktop/build/icon.png`).

**Signing.** Without an Apple Developer ID, the app is signed "ad hoc" (`desktop/build/adhoc-sign.js`). It opens normally on the Mac that built it. Downloaded on another Mac, macOS first refuses it ("Apple could not verify…"): the user opens **System Settings › Privacy & Security** and clicks **Open Anyway**, once. Fine for testers, not for a product.

To ship without that warning, an Apple Developer Program membership (99 € a year) gives a "Developer ID Application" certificate: once it is in the keychain, `npm run desktop:dist` signs with it on its own. Notarization (Apple checking the app, so no warning at all) then needs `"notarize": true` under `build.mac` in `desktop/package.json`, and `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` in the environment.

**No Node.js needed on the user's computer.** Agents connected from the packaged app run their hooks with the app's own Node.js (Electron's, with `ELECTRON_RUN_AS_NODE=1`), through a launcher at a fixed place, `~/.tm-one/app/hooks/tm-one-node`. The hooks never change, so Codex never asks to approve them again:

- The app writes its location to `~/.tm-one/app/app-path` at every launch.
- **Moved** since (and not opened again yet)? The launcher finds it with Spotlight, by its bundle id, and remembers the new place.
- **In the Trash?** At the next agent event, the launcher removes TM-ONE with the Node.js of the trashed app, in the background (the hook returns at once): hooks, Claude Code and Codex plugins, local hub, files. The firmware backups are moved to the Trash too (`TM-ONE firmware backups`), so they go when it is emptied, and can be put back until then. More events meanwhile don't start a second cleanup.
- **Nowhere** (a disk unplugged, the Trash already emptied): it does nothing and says nothing, and the agents carry on.

The one-command install (`npx … install`) keeps calling `node`: whoever runs it has Node.js.

## Multiple agents

Each session is tracked separately (key `agent:session`). Subagents are attached to their session and their end is ignored.

- **Priority mode** (default): a single color, that of the most urgent state. The order is Waiting › Done › Thinking › Idle.
- **Bands mode**: one vertical band per active agent, up to 4, left to right in order of arrival. Beyond 4, the most urgent ones are kept.
- **Choosing which agents are tracked**: in the desktop app, check or uncheck a session, or click "Always ignore this project". Ignored projects are saved in the settings.
- **Timeouts**: "Thinking" with no news for 20 min goes idle. "Done" turns off after 10 min. Unhandled "Waiting" turns off after 30 min. A session silent for 1 h is removed.

## Layout

```
src/state.js             state logic (events → states, priorities, timeouts). Reference for the firmware.
hub/server.js            local hub, dependency-free HTTP server: /hook, /state, live stream, settings (no web page)
hooks/claude.json        Claude Code plugin hooks
hooks/codex.json         Codex plugin hooks
hooks/relay.js           stdin → cube relay, and automatic start of the local hub
hooks/installer.js       one-command install for Claude Code and Codex (without the plugins), also run by npx
hooks/uninstall.js       the rest of an uninstall: plugins, local hub, files
hooks/tm-one-node        hook launcher for the packaged app: its Node.js, wherever it is, and cleanup once trashed
desktop/                 menu bar app (Electron): the cube on screen, display over USB, agent connection, settings
firmware/                XIAO ESP32-S3 + 8×8 matrix: USB mode, and flash.sh
test/                    npm test
PROTOCOL.md              the interface shared by the local hub and the cube
CONTRIBUTING.md          commit conventions
```

## Tests

```bash
npm test
```

The tests cover event mapping, a full turn, priorities across multiple agents, bands mode, tracking and per-project rules, timeouts, sounds, the server (hook, generic signal, live stream, protection against other sites, no web page), the installer (both tools, merge, backup, removal, detection, the copied relay starting the copied hub), the full uninstall (plugins through each tool's command line, the local hub, files, firmware backups kept), both plugins (consistent manifests and hooks), the relay (forwarding, silence, automatic hub start) and the desktop app's logic (cube detection, USB serial link and the setup's test light, setup progress, agent detection and connection, live stream and settings, menu bar icons), without Electron.

To validate the Claude Code plugin: `claude plugin validate .`

## Contributing

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/). See [CONTRIBUTING.md](CONTRIBUTING.md).

## Roadmap

1. **XIAO ESP32-S3 firmware, Wi-Fi mode** (the USB mode is done): Wi-Fi, mDNS `tm-one.local`, the same interface as `PROTOCOL.md`, animations on the matrix and chime. The one-command install already sends to it with `--url http://tm-one.local`; the plugins' hooks still point to `localhost:4747` and need adapting.
2. **Chrome extension** for the claude.ai chat.
3. **Internet relay** (ntfy.sh, then an in-house service) for cloud sessions.
4. **Companion app** for the Claude Desktop chat.
