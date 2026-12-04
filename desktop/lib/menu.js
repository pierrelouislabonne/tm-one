'use strict';
/**
 * The menu bar menu, as plain data: what each item says, its icon, and the action it runs.
 * main.js turns it into an Electron menu; kept apart so that it can be tested without Electron.
 *
 *   TM-ONE
 *   ● Cube connected              the cube, over USB or Bluetooth, and how to get it back when it doesn't answer
 *     Bluetooth · Firmware 0.4.0
 *   ↓ Update the Cube to 0.5.0…   a newer firmware in this app, or the update being written,
 *                                 with its progress bar (▰▰▰▱▱▱ 42 %)
 *   ───────
 *   Sessions
 *   ■ tm-one                      the sessions the cube follows, most urgent first: a click brings
 *     Waiting · Claude Code       the session's tab (or app) forward, see lib/focus.js
 *   ───────
 *   Open TM-ONE
 *   Settings…                     the window, on its General section: the settings live there
 *   ───────
 *   Quit TM-ONE
 *
 * Icons are names: `state:<idle|thinking|waiting|done|error>` (a session's square), `dot:<ok|warn|off|search>`,
 * or `symbol:<SF Symbol>` (macOS only). Actions: open, settings, retry, update, flash, and jump with
 * `session`, the session's key.
 */

const { LABELS, AGENTS, ERRORS } = require('./core').load('src/states');
const view = require('./view');

const MAX_SESSIONS = 6;
const BAR_WIDTH = 16;

/**
 * @param status   the app's status (main.js)
 * @param options  { headers, sublabels }: what this macOS menu can show (14 and 14.4 onwards),
 *                 { symbols }: SF Symbols as icons (macOS)
 */
function template(status, options = {}) {
  const { headers = false, sublabels = false, symbols = false } = options;

  /** A label with a second, smaller line; on one line where the menu can't show two. */
  const item = (label, sublabel, rest = {}) => {
    const icon = rest.icon && (symbols || !rest.icon.startsWith('symbol:')) ? rest.icon : undefined;
    const base = sublabels || !sublabel ? { label, ...(sublabel ? { sublabel } : {}) } : { label: `${label} · ${sublabel}` };
    return { ...base, ...rest, icon };
  };
  const header = (label) => (headers ? { type: 'header', label } : { label, enabled: false });
  const separator = { type: 'separator' };

  return [
    header('TM-ONE'),
    ...cube(status, item),
    ...cubeFirmware(status, item),
    separator,
    header('Sessions'),
    ...sessions(status, item),
    separator,
    ...(status.update ? [item(`Download TM-ONE ${status.update.version}…`, null, { icon: 'symbol:arrow.down.circle', action: 'update' })] : []),
    item('Open TM-ONE', null, { icon: 'symbol:macwindow', action: 'open' }),
    item('Settings…', null, { icon: 'symbol:gearshape', action: 'settings', accelerator: 'CommandOrControl+,' }),
    separator,
    { label: 'Quit TM-ONE', role: 'quit' },
  ];
}

/** The cube, as lib/view.js says it, and a way to try again when that may help. */
function cube(status, item) {
  const v = view.link(status);
  const dot = ['ok', 'warn', 'search'].includes(v.tone) ? `dot:${v.tone}` : 'dot:off';
  return [
    item(v.short, v.sub, { icon: dot, action: 'open' }),
    ...(v.retry ? [item('Connect to the cube again', null, { icon: 'symbol:arrow.clockwise', action: 'retry' })] : []),
  ];
}

/** Writing the firmware, or what there is to write: a newer one, or TM-ONE on a bare board. */
function cubeFirmware(status, item) {
  const icon = 'symbol:arrow.down.circle';
  const f = status.flash;
  if (f && f.state === 'flashing') {
    return [item(`Updating the cube to ${f.to}…`, `${bar(f.progress)}  ${view.percent(f.progress)} · keep it plugged in`, { icon, enabled: false })];
  }
  const o = status.offer;
  if (!o) return [];
  if (!o.usb) return [item(`Firmware ${o.to} available`, 'Plug the cube in to update it', { icon, action: 'open' })];
  if (o.action === 'install') return [item('Install TM-ONE on the Board…', `Firmware ${o.to}`, { icon, action: 'flash' })];
  return [item(`Update the Cube to ${o.to}…`, `Firmware ${o.from} now`, { icon, action: 'flash' })];
}

/** A progress bar in text, `▰▰▰▱▱▱…`: a native menu item holds no other kind. */
function bar(progress, width = BAR_WIDTH) {
  const done = Math.round(Math.min(1, Math.max(0, progress || 0)) * width);
  return '▰'.repeat(done) + '▱'.repeat(width - done);
}

/** The sessions the cube follows, most urgent first (the hub's order), or why there are none. */
function sessions(status, item) {
  if (!status.hub) {
    return [status.hubError
      ? item('Not receiving events', status.hubError, { icon: 'dot:warn', action: 'open' })
      : item('Starting…', null, { enabled: false })];
  }
  const list = ((status.display && status.display.sessions) || []).filter((s) => s.tracked);
  if (!list.length) {
    const connected = (status.tools || []).some((t) => t.hooks);
    return [connected
      ? item('No sessions yet', 'They show up here as soon as an agent works', { enabled: false })
      : item('Connect Claude Code or Codex…', null, { action: 'open' })];
  }
  const rows = list.slice(0, MAX_SESSIONS).map((s) => {
    const agent = AGENTS[s.agent] || s.agent;
    const where = [LABELS[s.state] || s.state, agent, s.state === 'error' && ERRORS[s.error]].filter(Boolean).join(' · ');
    return item(s.project || agent, where, { icon: `state:${s.state}`, action: 'jump', session: s.key, toolTip: (s.project && s.cwd) || undefined });
  });
  if (list.length > MAX_SESSIONS) rows.push(item(`${list.length - MAX_SESSIONS} more in TM-ONE…`, null, { action: 'open' }));
  return rows;
}

module.exports = { template, bar, MAX_SESSIONS };
