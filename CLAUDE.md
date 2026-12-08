# TM-ONE

A light cube that shows what AI agents are doing. Claude Code / Codex hooks → local hub
(`localhost:4747`, inside the Electron menu bar app) → cubes over USB serial or Bluetooth.
States: `error` › `waiting` › `thinking` › `done` › `idle` (priority order).

## Map

```
src/state.js        events → states, priorities, timeouts, sessions put on cubes
src/states.js       the states list, shared by hub, app, window; firmware keeps the same order
src/config.js       paths and address shared by hub, hooks, app
hub/server.js       dependency-free HTTP hub: /hook, /state, /api/state, settings
hooks/              relay.js (stdin → hub), installer.js (Connect / npx), uninstall.js
desktop/main.js     Electron glue only
desktop/lib/        app logic kept out of Electron so it tests without it:
                    cubes.js (USB, Bluetooth, pairing, which display to which cube),
                    link.js (serial lines), bluetooth.js, flasher.js, firmware.js,
                    menu.js / view.js (what menu and window say), agents.js, focus.js, debug.js
desktop/preload.js  the only bridge window ↔ app
desktop/ui/         app.js, index.html, style.css (the window)
firmware/tm-one/    XIAO ESP32-S3 sketch (tm-one.ino)
test/               node --test, no Electron
```

## Commands

- `npm test` — all tests; one file: `node --test test/state.test.js`.
  Run them through the `test-runner` subagent: it returns only the failures.
- `npm run desktop` — the app from a clone (after `npm --prefix desktop install`)
- `npm start` — hub alone (quit the app first: same port)
- `npm run firmware` — build firmware for the app (needs arduino-cli)
- `npm run release -- x.y.z` — never run unless asked

## Rules that bite

- No dependencies outside `desktop/`. Node ≥ 18, CommonJS.
- New desktop logic goes in `desktop/lib/*.js`, testable without Electron; `main.js` only wires it.
- Any change to `firmware/tm-one/` raises `VERSION` in `tm-one.ino`, same commit (release refuses otherwise).
- `src/states.js` and firmware `NAMES` stay in the same order (a test checks it).
- Privacy: relay forwards only event, session, folder (+ tty/app at start); hub never keeps prompts,
  tool output or error messages; the cube gets only the display. Relay never writes stdout, always exits 0.
- Hub listens on 127.0.0.1 only, rejects cross-site and foreign `Host` (see PROTOCOL.md, Security).
- Breaking change to PROTOCOL.md → `!` after type/scope + `BREAKING CHANGE:` footer.
- Behavior change → update its README.md / PROTOCOL.md section and tests in the same commit.
- Commits: Conventional Commits, English, imperative, lowercase, ≤ 72 chars, scopes
  `state|hub|hooks|desktop|protocol|firmware`. Details: CONTRIBUTING.md.

## Reading the code (token budget)

- README.md and PROTOCOL.md are reference: `grep -n '^#'` for headings, read only the section needed.
  Read a PROTOCOL.md section in full before touching the lines it describes.
- Big files — grep first, then read line ranges: `desktop/ui/app.js` (~1500 l), `desktop/ui/style.css`,
  `desktop/main.js`, `test/desktop.test.js`. Each file opens with a header comment saying what it does.
- Never read `desktop/package-lock.json`.
