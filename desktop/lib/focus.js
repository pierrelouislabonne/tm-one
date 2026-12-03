'use strict';
/**
 * Brings forward the session clicked in the menu bar, where it runs (macOS): its very tab in
 * Terminal or iTerm2, found by its tty; any other app (VS Code, Cursor, the Claude app…) as a whole.
 * Terminal and iTerm2 are driven with AppleScript: macOS asks once to let TM-ONE control them.
 *
 * A session knows where it runs from its SessionStart, through the relay (hooks/relay.js): `tty`
 * and `app`, a bundle id, checked by the hub (src/state.js) and here again. A session started
 * before TM-ONE knows neither.
 */
const { execFile } = require('child_process');

// The tty comes in as the script's argument, never inside its text.
const TERMINAL = `on run argv
  set wanted to item 1 of argv
  if application "Terminal" is not running then return "missing"
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is wanted then
          set miniaturized of w to false
          set selected of t to true
          set index of w to 1
          activate
          return "found"
        end if
      end repeat
    end repeat
  end tell
  return "missing"
end run`;

const ITERM = `on run argv
  set wanted to item 1 of argv
  if application "iTerm2" is not running then return "missing"
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if tty of s is wanted then
            tell w to select
            tell t to select
            tell s to select
            activate
            return "found"
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "missing"
end run`;

const SCRIPTS = { 'com.apple.Terminal': TERMINAL, 'com.googlecode.iterm2': ITERM };
const TTY = /^\/dev\/ttys\d{1,4}$/;
const BUNDLE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,99}$/;

/** What brings the session forward: [command, args], or null when it can't be found. */
function plan({ tty, app } = {}) {
  if (typeof app !== 'string' || !BUNDLE.test(app)) return null;
  if (SCRIPTS[app] && typeof tty === 'string' && TTY.test(tty)) return ['osascript', ['-e', SCRIPTS[app], tty]];
  return ['open', ['-b', app]];
}

/**
 * Resolves true once something came forward, false when there is nowhere to go (main.js then
 * opens its window). A tab that is gone, or a terminal TM-ONE may not drive: the app all the same.
 */
function focus(session, { run = execFile, platform = process.platform } = {}) {
  const p = platform === 'darwin' ? plan(session) : null;
  if (!p) return Promise.resolve(false);
  const exec = ([cmd, args]) => new Promise((resolve) => {
    run(cmd, args, { timeout: 5000 }, (err, stdout) => resolve(err ? null : String(stdout || '').trim()));
  });
  return exec(p).then((out) => {
    if (out !== null && out !== 'missing') return true;
    if (p[0] !== 'osascript') return false;
    return exec(['open', ['-b', session.app]]).then((again) => again !== null);
  });
}

module.exports = { focus, plan };
