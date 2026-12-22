# TM-ONE

A light cube that shows at a glance what your AI agents are doing.

| Light | State | What it means |
|---|---|---|
| Pulsing white dot | Idle | No active agent |
| Breathing blue | Thinking | An agent is working, nothing to do |
| Blinking amber + chime | Waiting | An agent needs you (permission, question) |
| Solid green | Done | An agent has finished, your turn |
| Double-blinking red + chime | Error | An agent's turn died on an API error (usage limit, login, billing, outage): answering won't fix it |
| Pulsing white dot | No app | The TM-ONE app isn't running (or isn't installed yet): same light as Idle |

This repository contains the **software V1**: the **desktop app**, which runs the local hub, shows the cubes on screen and drives the real ones over USB or Bluetooth, each with the sessions put on it; the **hooks** that connect Claude Code and Codex to it; and the cube's **firmware** (XIAO ESP32-S3).

```
Claude Code ──HTTP hooks──────────┐
                                  ├──▶ TM-ONE app (menu bar) ──USB────────▶ cube   (plugged in: pairs it)
Codex ───────hooks → relay.js ────┘    local hub on localhost:4747
                                                               └──Bluetooth──▶ cube   (unplugged, once paired)
```

The agents' events stay on the computer: the cube only receives what to display.

## Installation

### The app (macOS)

1. Open the `.dmg` (see [Packaging](#packaging-dmg)), drag **TM-ONE** to Applications, and open it.
2. The first run walks you through a setup: plug the cube in, **Connect** Claude Code and Codex, try it. Plugged in once, the cube is paired with this Mac: unplugged (on a USB charger, say), it carries on over Bluetooth. macOS asks once whether TM-ONE may use Bluetooth.
3. **Codex**: approve the hooks once: `/hooks` in the CLI, or **Settings › Hooks** in the app. Codex skips hooks until you approve them, and asks again if they change.
4. Open a **new** Claude Code or Codex session: a session opened before you connected it isn't followed.

Claude Code 2.1.78 or later (March 2026): before it, Claude Code doesn't know `StopFailure`, and up to 2.1.100 an event name it doesn't know makes it ignore the whole `~/.claude/settings.json`.

No Node.js needed: the hooks run with the app's own. The cube follows your agents while the app runs: it launches at login, and quitting it stops TM-ONE until you open it again (the hooks then give up quietly).

What **Connect** writes (each file is backed up first, your other hooks are kept):

```
~/.tm-one/app/            the relay the hooks run, refreshed at every launch of the app
~/.claude/settings.json   HTTP hooks to localhost:4747, plus SessionStart → relay
~/.codex/hooks.json       command hooks → relay (Codex has no HTTP hooks)
```

Claude Code reads `~/.claude/settings.json` in the terminal, in VS Code and in the Claude desktop app alike: one Connect covers them all.

### From a clone (development)

You need **Node.js 18 or later** ([nodejs.org](https://nodejs.org)).

```bash
npm --prefix desktop install
npm run firmware                              # optional: the cube's firmware, for the app to flash it (needs firmware/flash.sh's tools)
npm run desktop                               # the app, then Connect in its window
```

The same connection from a terminal:

```bash
npm run hooks:install                         # = node hooks/installer.js install
npx github:<your-account>/tm-one install      # without a clone
```

Hooks installed this way run the relay with your `node`. A packaged app on the same computer takes them over at its next launch.

## Uninstalling

From the app: the window's **General** section › **Uninstall TM-ONE…**. Or in a terminal:

```bash
node ~/.tm-one/app/hooks/installer.js uninstall    # or: npx github:<your-account>/tm-one uninstall
```

Either way, it removes everything TM-ONE added to this computer:

| What | How |
|---|---|
| Hooks in `~/.claude/settings.json` and `~/.codex/hooks.json` | the TM-ONE ones only, after a backup |
| `~/.tm-one` | deleted, except `backups/` if `firmware/flash.sh --backup` made any: what the board held before it was flashed |
| The desktop app's settings, its pairing with the cube, and its log | deleted (macOS: `~/Library/Application Support/TM-ONE` and `~/Library/Logs/TM-ONE`) |

Then restart any open Claude Code or Codex session (and, from a terminal, quit the app). `--dry-run` lists what would go, without removing anything. `--claude` or `--codex` only removes that tool's hooks.

Left in place: the ESP32 support for Arduino that `firmware/flash.sh` installs (about 7 GB, `~/Library/Arduino15` on macOS), since other Arduino projects may use it. Only someone who builds or flashes a cube needs it; a cube that comes flashed doesn't.

## What the hooks do

| Event | Cube state |
|---|---|
| `UserPromptSubmit`, `PreToolUse`, `PostToolUse` | Thinking |
| `PermissionRequest`, `Elicitation`, `Notification` (`permission_prompt`…) | Waiting |
| `Stop` (main agent) | Done |
| `StopFailure` (main agent, during a turn) | Error, with its type (usage limit, login…); Waiting for `max_output_tokens`, where "continue" is enough |
| `SessionStart` | Idle (the session appears in the list) |
| `Interrupt` (Codex) | Idle |
| `SessionEnd` | The session disappears |

- **Claude Code** sends its events over HTTP, straight to the hub. `SessionStart` only accepts commands: it goes through `hooks/relay.js`.
- **Codex** has no HTTP hooks: every event goes through `hooks/relay.js`, which forwards only what the hub reads (event, session, folder), never the prompt or the tools' output.
- Codex has no `Notification` event: amber lights up for permission requests, not for a question asked in the chat (the cube turns green instead). Pressing Escape during a turn (`Interrupt`) puts the cube back to idle. Hooks must run on your computer: Codex in the cloud isn't seen.
- **Not yet tried on a real Codex.** The hooks follow OpenAI's documentation, but the exact event payloads still need to be checked.
- The relay never writes anything to standard output (for `SessionStart`, the agent would read that text) and always exits with code 0: a missing cube never gets in the agent's way.
- With the app quit, nothing follows the agents: their hooks find no one and carry on, without a message.

## The installer (options)

```bash
node hooks/installer.js --claude                         # only Claude Code (or --codex)
node hooks/installer.js --project ~/Projects/feedae      # a single project: its .claude/settings.json and .codex/hooks.json
node hooks/installer.js --app /Applications/TM-ONE.app   # the hooks run with the app's Node.js (what Connect does)
node hooks/installer.js --dry-run                        # prints the result without writing anything
```

- **Backup**: each file is copied before every change (`settings.json.before-tm-one-…`, `hooks.json.before-tm-one-…`). A file that would not change is left alone.
- **Your existing hooks are kept.** TM-ONE hooks are recognized by the `X-TM-One` header (HTTP hooks) or by their call to `relay.js` (command hooks), and are removed on their own.
- Codex only runs a project's hooks once that project is trusted.

### Other tools (Cursor, scripts…)

Any tool can drive the cube with a simple request:

```bash
curl "http://localhost:4747/state?s=thinking&agent=cursor&session=42&cwd=$PWD"
curl "http://localhost:4747/state?s=waiting&agent=cursor&session=42"
curl "http://localhost:4747/state?s=done&agent=cursor&session=42"
curl "http://localhost:4747/state?s=end&agent=cursor&session=42"   # removes the session
```

A tool with command-type hooks (like Codex) can also call `node hooks/relay.js --agent <name>`, passing the event JSON on standard input.

The window's **Agents** section shows this request, ready to copy. To see a light without any agent, a cube's gear › **Try a light** shows it for 4 s, on screen, on that cube and in the menu bar. A session from another tool goes on a cube like any other.

## Desktop app

A menu bar app that runs the local hub and opens its window when the cube is plugged in. It is the only place where the cube is shown on the computer.

- **First run**: the window opens on a four-step setup. **Cube**: plug it in; once the firmware answers, the app lights it solid green and asks whether it is lit (if not, it points at the board's LED and the wiring). **Agents**: connect Claude Code and Codex. **Try it**: open a new session, put it on your cube (**Light It on …**), and watch the lights get ticked off as a real agent works and finishes; **Show** lights each color on demand. **Settings**: the cube's sound and mode, launch at login. Each step can be skipped. After a setup done without a cube, the cube step opens again on its own the first time a cube answers. The window's **General** section › **Run Setup Again** runs it again. Progress is kept in `setup.json`, in the app's data folder.
- **Local hub**: the app runs it on `localhost:4747`, and every hook talks to it. If another program holds the port (`npm start` from a clone, for instance), the app says so and tries again every 5 s. Its settings (display mode, ignored projects) are kept in `~/.tm-one/settings.local.json`.
- **Log**: one line per event worth knowing when the cube doesn't light up: the hub, the board and its USB or Bluetooth link, the pairing, the agents' state changes, Connect. macOS: `~/Library/Logs/TM-ONE/tm-one.log` (Console.app shows it too), started afresh past 1 MB, the previous one kept as `tm-one.old.log`.
- **Updates**: the packaged app checks the repository's latest GitHub release at launch, then every 6 h. A newer one shows a notification, a menu bar item and a card at the bottom of the window's sidebar, which download its `.dmg`: quit TM-ONE, drag the new one to Applications, open it. The window's **General** section › **Check for Updates** checks at once. Settings and connections are kept. See [Releasing](#releasing).
- **Menu bar**: the icon takes the color of the most urgent cube. Its menu shows each cube (its light, or what keeps it from answering) and the sessions on a cube (most urgent first), counts the others, opens the window, and **Settings…** opens it on its **General** section: launch at login, updates, setup, uninstall. Closing the window keeps the app running there.
- **Going to a session**: a click on a session in the menu brings it forward where it runs. In Terminal, its very tab, found by its terminal (tty): macOS asks once whether TM-ONE may control it. Anywhere else (VS Code, Cursor, iTerm2, the Claude app…), the app comes forward as a whole. The relay finds both at the session's start (`SessionStart`): the app from `__CFBundleIdentifier`, which macOS gives to what an app starts, else the app in front. A session started before TM-ONE ran doesn't know them: it is looked for among the running agents, by its folder, and its app comes forward. Each session in the window's Sessions has the same **Go to Session** button.
- **Uninstall**: the window's **General** section › **Uninstall TM-ONE…** removes TM-ONE from the computer ([Uninstalling](#uninstalling)), puts the cube back to its white dot and quits. A packaged app then goes to the Trash.
- **Cube detection**: polls the serial ports every 2 s for Espressif boards (USB vendor id `0x303A`, which the XIAO ESP32-S3 uses), all of them. When one is plugged in, the window opens and a notification appears. Any ESP32 board matches for now. Boards whose firmware names itself "TM-ONE" in its USB descriptors come first.
- **Sending to the real cubes**: once a board answers `hello` (TM-ONE firmware, see [firmware/README.md](firmware/README.md)), the app asks it which cube it is (`id`, firmware 0.6.0 or later), then sends it its own display over USB serial at every change: the sessions put on that cube. A board without the firmware, or whose firmware speaks another protocol, is left alone: the app says whether to update itself or to flash the cube again. See "USB serial" in `PROTOCOL.md`.
- **The cubes it knows**: every cube that answers joins `cubes.json`, in the app's data folder (readable by you only: it holds the Bluetooth secret): its id, its name, its finish, whether the computer chimes for it. A cube's settings (its gear) rename it, pick its finish, or forget it (not while it is plugged in: it would join again). A cube on a firmware before 0.6.0 can't say which one it is: the app drives one such cube, as before, and offers any other the update; once updated, the first keeps its name. Up to 0.10, the app knew one cube, in `cube.json`: its pairing carries over.
- **Bluetooth**: every time a cube answers over USB, the app pairs with it (`pair`, one secret for all its cubes). Once one is unplugged, the app looks for it over Bluetooth Low Energy, proves it holds the secret, and sends it the same lines: one connection per cube, and it keeps looking while a paired cube is missing. When the Mac's Bluetooth adapter drops and comes back, a cube it already had is taken back by its id, since macOS can keep it connected, silent, and a search then never sees it. Plugged in again, USB takes over. A cube paired with another computer refuses this app: the cube belongs to the last computer it was plugged into. macOS asks for Bluetooth access right after the first pairing; the app only loads Bluetooth once a cube is paired. Firmware 0.4.0 or later (older firmware doesn't answer `pair`: the window says so). See "Bluetooth" in `PROTOCOL.md`.
- **The cube's firmware**: the app carries one (`Contents/Resources/firmware`, built by `scripts/firmware.js`). A cube plugged in with an older firmware gets a notification once, an orange dot on its gear, with an **Update the Cube** button in its settings (unplugged, they say to plug it in), and an item in the menu bar; one firmware is written at a time, so the other cubes' update buttons and menu items are greyed until it ends; a cube too old to talk to gets it in place of the error, in the setup too; in the window, an update the cube can't do without, one being written or one that failed covers the cube's whole group. A board without TM-ONE gets **Install TM-ONE**, after a warning: it replaces what the board runs. The app lets go of the port, writes the firmware with [esptool-js](https://github.com/espressif/esptool-js) (bootloader, partition table and program; the Bluetooth pairing is kept), restarts the cube and talks to it again; quitting meanwhile waits for the end. The firmware it writes drives the matrix on D0: another pin takes `firmware/flash.sh --pin`. Run from a clone, the app carries the firmware built by `npm run firmware`, or none: it then points at `firmware/flash.sh`. **Not yet tried on a real cube**: tested against a simulated esptool-js and serial port, and esptool-js loads in the packaged app.
- **The window**: a sidebar with four sections, light or dark like the system. **Cubes**: one group per cube, live (same colors and rhythm as the real one, in its finish: Graphite, Chalk or Signal), how it is reached (USB or Bluetooth), and the sessions on it, as cards; drag a card by its handle or anywhere on it onto a connected cube to light it (while you drag, each cube that can take it lights up, with **Drop a session** under it; a cube out of reach refuses it; a white light circles on each of those cubes, on screen and on the real one (firmware 0.7.0 or later), faster on the one under the card), or into **Untracked Sessions** to take it off. Each cube's gear: its **Name** and its **Finish** (Graphite, Chalk or Signal), **Try a light** on it alone, **Several sessions at once** (Most urgent or Split), how it is reached (with its firmware update, or **Try Again** when it fails), and **Forget This Cube…**; its speaker: the chime on the computer for that cube, even while the window is hidden (off by default); its magnet, next to it: while on, every new session goes on that cube by itself (one cube at a time; off by default). **Add a cube**: plug it in, name it and pick its finish, go wireless; a new cube plugged in anywhere opens it on naming it. **Sessions**: every session, most urgent first, the ones on a cube then the others, each named after its folder (`tm-one/`), with a **Cube** menu to move it. **Agents**: Claude Code and Codex, whether they are installed, whether they are connected, and how many of their processes are running; **Connect** runs the same installer as `npx … install`, for that tool only. **General**: launch at login, updates, setup, uninstall.

**Launch at login** only works in the packaged app, where a first run turns it on (it can be switched off in the setup's Settings, or in the window's **General** section): the cube only lights up while the app runs. On its first run from Downloads or the disk image, the app offers to move itself to Applications. The app can't see AI chats that run in a browser.

Electron, `serialport`, `@stoprocent/noble` (Bluetooth), `esptool-js` (firmware updates) and `electron-builder` are only installed in `desktop/`. The rest of the repository has no dependencies.

### Packaging (`.dmg`)

```bash
npm run desktop:dist     # → desktop/dist/TM-ONE-0.1.0-arm64.dmg (for this Mac's processor)
```

The app carries a copy of `hooks/`, `hub/server.js` and `src/` in its resources (`Contents/Resources/core`): it runs the hub from there, and **Connect** copies the relay to `~/.tm-one/app`. The icon is drawn by `npm --prefix desktop run icon` (`desktop/build/icon.png`).

**Signing.** Without an Apple Developer ID, the app is signed "ad hoc" (`desktop/build/adhoc-sign.js`). It opens normally on the Mac that built it. Downloaded on another Mac, macOS first refuses it ("Apple could not verify…"): the user opens **System Settings › Privacy & Security** and clicks **Open Anyway**, once. Fine for testers, not for a product.

To ship without that warning, an Apple Developer Program membership (99 € a year) gives a "Developer ID Application" certificate: once it is in the keychain, `npm run desktop:dist` signs with it on its own. Notarization (Apple checking the app, so no warning at all) then needs `"notarize": true` under `build.mac` in `desktop/package.json`, and `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` in the environment. A signed app can also install its updates itself (`electron-updater`, from the same GitHub releases): macOS refuses that to an app signed ad hoc, which is why updates are downloaded and installed by hand for now.

**No Node.js needed on the user's computer.** Hooks connected from the packaged app run with the app's own Node.js (Electron's, with `ELECTRON_RUN_AS_NODE=1`), through a launcher at a fixed place, `~/.tm-one/app/hooks/tm-one-node`. The hooks never change, so Codex never asks to approve them again:

- The app writes its location to `~/.tm-one/app/app-path` at every launch, and refreshes the relay there and the hooks of the connected tools, so they match its version. Hooks that wouldn't change aren't rewritten.
- **Moved** since (and not opened again yet)? The launcher finds it with Spotlight, by its bundle id, and remembers the new place.
- **In the Trash, or nowhere** (a disk unplugged): it does nothing and says nothing, and the agents carry on. The hooks stay until TM-ONE is uninstalled ([Uninstalling](#uninstalling)): uninstall from the app before trashing it.

### Releasing

```bash
npm run release -- 0.2.0       # sets the version everywhere, runs the tests, commits and tags v0.2.0
git push origin main --tags    # GitHub builds the .dmg and publishes the release
```

`.github/workflows/release.yml` checks that the tag matches the version, runs the tests, gets the cube's firmware, builds the `.dmg` on a Mac (Apple Silicon, signed ad hoc) with the firmware inside, and attaches both to the GitHub release. The installed apps offer it within 6 hours. The repository must stay public: the apps read its releases without a token.

**The firmware** has its own version, `VERSION` in `firmware/tm-one/tm-one.ino`: the apps offer it to cubes that run an older one. It is only compiled when `firmware/tm-one` changed since the previous release (ESP32 support 4.0.0, about 3 minutes more); otherwise the release takes back the previous one's `tm-one-firmware-<version>.zip`. A change to `firmware/tm-one` without a new `VERSION` stops `npm run release`, and the workflow too: the apps would never offer it.

### The hub on its own (development)

```bash
npm start      # node hub/server.js: the hub without the app, to try its interface with curl
```

Quit the app first: both use port 4747. The settings are the same file, `~/.tm-one/settings.local.json`.

## Multiple agents, multiple cubes

Each session is tracked separately (key `agent:session`). Subagents are attached to their session and their end is ignored.

- **Which cube**: a session lights a cube only once you put it there, by hand: drag its card onto the cube in **Cubes** (only while that cube is connected), or pick the cube in its **Cube** menu in **Sessions** (or its right-click menu), where a cube out of reach is greyed. Until then it sits in **Untracked Sessions**, and lights none, even with a single cube. It stays on its cube until it ends, or until that cube is out of reach for 20 s (unplugged and not reached over Bluetooth): then it goes back to **Untracked Sessions**. Meanwhile, the cube's group counts down the time left (**Unlinks in 12 s**). Several sessions may share a cube.
- **Most urgent** (each cube's default): a single color, that of the most urgent state among the sessions on the cube. The order is Error › Waiting › Thinking › Done › Idle: as long as an agent is working or needs you, a finished one doesn't hide it.
- **Split**: one vertical band per active session on the cube, up to 4, left to right in order of arrival. Beyond 4, the most urgent ones are kept. Each cube has its own mode, in its settings.
- **Leaving a project out**: pick **Always Ignore** in a session's menu (its ⋯ button, or a right click) to leave out its whole project: its sessions leave their cube. Ignored projects are saved in the settings.
- **Timeouts**: "Thinking" with no news for 20 min goes idle. "Done" goes idle after 10 min. Unhandled "Waiting" and "Error" go idle after 30 min. A session silent for 1 h is removed.

## Layout

```
src/state.js             state logic (events → states, priorities, timeouts)
src/states.js            the states, their order, names and sounds: shared by the hub, the app and its window
src/config.js            the paths and the address shared by the hub, the hooks and the app
hub/server.js            local hub, dependency-free HTTP server: /hook, /state, /api/state, settings. Run by the app.
hooks/relay.js           stdin → hub relay (Codex, and Claude Code's SessionStart), keeping only what the hub reads
hooks/installer.js       connects Claude Code and Codex (the app's Connect, npx), and uninstalls
hooks/uninstall.js       the rest of an uninstall: TM-ONE's files
hooks/tm-one-node        hook launcher for the packaged app: its Node.js, wherever it is
desktop/                 menu bar app (Electron): the hub, the cubes on screen, display over USB or Bluetooth (lib/cubes.js), firmware updates, agent connection, settings
desktop/design/          the window's design (a .figcraft file), kept locally: not in git
desktop/firmware/        the cube's firmware the app carries: built by scripts/firmware.js, not in git
firmware/                XIAO ESP32-S3 + 8×8 matrix: USB and Bluetooth, and flash.sh
test/                    npm test
scripts/release.js       npm run release: the version everywhere, tests, commit, tag
scripts/firmware.js      the firmware's version, the release's check on it, and its build for the app (npm run firmware)
.github/workflows/       release.yml: builds the .dmg for a version tag and publishes the release
PROTOCOL.md              the hub's HTTP interface, and the lines the cube receives
CONTRIBUTING.md          commit conventions
```

## Tests

```bash
npm test
```

The tests cover event mapping, a full turn, priorities across multiple agents, bands mode, tracking and per-project rules, sessions put on cubes (each cube's light, mode and sound), timeouts, sounds, the hub (hook, generic signal, settings, its log, protection against other sites and DNS rebinding, no web page), the relay (forwarding, only the fields the hub reads, where a session runs at its start, silence with the app quit), the installer (both tools, merge, backup, removal, detection, the copied relay), the uninstall (files, firmware backups kept), the launcher (the app's Node.js, a moved or trashed app) and the desktop app's logic (the hub it runs, a busy port, the detection of several boards, USB serial link and the setup's test light, pairing, error only to a firmware that shows it, a cube's id, going to a session's tab, several cubes each with its own display and sound, a cube over USB then Bluetooth and back, a cube without an id next to another, a cube forgotten, the registry, the firmware update of one cube and install, what the menu and the window say about them, the Bluetooth link against simulated cubes (proof, pieces, a cube paired elsewhere, one connection per cube, searching again, a cube taken back by id after the adapter drops) and its UUIDs matching the firmware's, the firmware it carries (manifest, every byte checked, what to offer), the flasher (serialport as a Web Serial port, each part at its address, another chip left alone), setup progress, agent detection, connection and refresh at launch, the log, menu bar icons), update checks and the release (one version everywhere, the workflow, the firmware rebuilt only with a new version), without Electron.

## Contributing

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/). See [CONTRIBUTING.md](CONTRIBUTING.md).

## Roadmap

1. **Animations** on the matrix, and the chime.
2. **Chrome extension** for the claude.ai chat. The hub rejects requests from web pages: it will have to accept the extension's origin.
3. **Internet relay** (ntfy.sh, then an in-house service) for cloud sessions. A cube that should follow them with the computer closed would need Wi-Fi of its own: only then.
4. **Companion app** for the Claude Desktop chat.
5. **The other main AIs**, supported like Claude Code and Codex (**Connect**, their events mapped to the cube's states) rather than through the generic request: coding agents (Gemini CLI, Cursor, GitHub Copilot…) through their hooks, chats (ChatGPT, Gemini, Le Chat…) through the Chrome extension and companion apps.
6. **BLE link encryption** on top of the proof, so a radio sniffer nearby can't read the states the cube shows or inject lines into a proved connection. See "Security" under "Bluetooth" in `PROTOCOL.md`.
7. **Matter**, so the cube is also a colour lamp in Apple Home, Google Home, Alexa, SmartThings and Home Assistant (Matter over Wi-Fi, no Thread border router). One cube, two layers rather than two modes: the lamp shows whenever the agents have nothing to show, and `waiting` and `error` interrupt it (configurable, with a Do Not Disturb). Optional and added from the app (**Add to my home** shows the QR code to scan), or from the label without it; a long press on a button resets Matter. First, a prototype checking that Matter's commissioning and the app's Bluetooth link fit together on the ESP32-S3. Selling it as "Matter" needs CSA certification and a certificate per cube.
8. **Windows**, the app in the notification area instead of the menu bar. Electron, `serialport` and `@stoprocent/noble` already run there: what is left is what assumes macOS: **Go to Session** (no Terminal tab found by its tty: Windows Terminal and the app's window instead), the paths (settings and log under `%APPDATA%`, the hooks' launcher), `firmware/flash.sh` (a shell script), and an installer from `electron-builder` (NSIS) in place of the `.dmg`. Without a code signing certificate, SmartScreen warns at the first launch, as macOS does today.
