'use strict';
/**
 * The menu bar menu, as plain data: what each item says, its icon, and the action it runs.
 * main.js turns it into an Electron menu; kept apart so that it can be tested without Electron.
 *
 *   TM-ONE
 *   ■ Desk                        each cube: its light (pills in its state's colour) and how it is
 *     Waiting · USB               reached, or what keeps it from answering, with a way to try again
 *   ● Studio
 *     Looking for the cube…
 *   ↓ Update Desk to 0.6.0…       a newer firmware in this app, or the update being written,
 *                                 with its progress bar (▰▰▰▱▱▱ 42 %); the others wait, greyed
 *   ───────
 *   Sessions
 *   ■ tm-one                      the sessions on a cube, most urgent first: a click brings the
 *     Waiting · Claude Code · Desk  session's tab (or app) forward, see lib/focus.js
 *     3 with no cube…             the others, in the window
 *   ───────
 *   Open TM-ONE
 *   Settings…                     the window, on its General section: the settings live there
 *   ───────
 *   Quit TM-ONE
 *
 * Icons are names: `state:<idle|thinking|waiting|done|error>` (pills), `dot:<ok|warn|off|search>`,
 * or `symbol:<SF Symbol>` (macOS only). Actions: open, sessions, settings, update, and with
 * `target`: retry and flash (a cube's id or a board's key), jump (a session's key).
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
    ...cubes(status, item),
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

/** The light a cube shows now (the hub's display.cubes), or null when it isn't reached. */
function lightOf(status, c) {
  if (!view.via(c)) return null;
  const shown = ((status.display && status.display.cubes) || []).find((x) => x.id === c.id);
  return (shown && shown.global) || 'idle';
}

const dotOf = (v) => (['ok', 'warn', 'search'].includes(v.tone) ? `dot:${v.tone}` : 'dot:off');

/** Each cube, then each board that isn't one yet; or how to get a first one. */
function cubes(status, item) {
  const list = status.cubes || [];
  const boards = status.boards || [];
  if (!list.length && !boards.length) {
    return [item(status.usbError ? 'USB detection unavailable' : 'No cube yet', status.usbError || 'Plug one in over USB to add it', { icon: status.usbError ? 'dot:warn' : 'dot:off', action: 'open' })];
  }
  const rows = [];
  const busy = Boolean(view.writing(status));
  for (const c of list) {
    const light = lightOf(status, c);
    const v = view.link(c);
    rows.push(light
      ? item(c.name, `${LABELS[light]} · ${view.via(c)}`, { icon: `state:${light}`, action: 'open' })
      : item(c.name, v.short, { icon: dotOf(v), action: 'open' }));
    if (v.retry && !light) rows.push(item(`Connect to ${c.name} again`, null, { icon: 'symbol:arrow.clockwise', action: 'retry', target: c.id }));
    rows.push(...firmwareItems(c, c.name, c.id, item, busy));
  }
  for (const b of boards) {
    const v = view.connection(b);
    rows.push(item(v.short, b.board ? b.board.name : v.sub, { icon: dotOf(v), action: 'open' }));
    rows.push(...firmwareItems(b, 'the Board', b.key, item, busy));
  }
  return rows;
}

/**
 * Writing the firmware, or what there is to write: a newer one, or TM-ONE on a bare board. `busy`:
 * another one is being written, and these wait for it.
 */
function firmwareItems(c, name, target, item, busy) {
  const icon = 'symbol:arrow.down.circle';
  const f = c.flash;
  if (f && f.state === 'flashing') {
    return [item(`Updating ${name} to ${f.to}…`, `${bar(f.progress)}  ${view.percent(f.progress)} · keep it plugged in`, { icon, enabled: false })];
  }
  const o = c.offer;
  if (!o) return [];
  if (!o.usb) return [item(`Firmware ${o.to} available for ${name}`, 'Plug it in to update it', { icon, action: 'open' })];
  const write = (label, sublabel) => [item(label, busy ? 'After the update in progress' : sublabel, { icon, action: 'flash', target, ...(busy ? { enabled: false } : {}) })];
  if (o.action === 'install') return write('Install TM-ONE on the Board…', `Firmware ${o.to}`);
  return write(`Update ${name} to ${o.to}…`, `Firmware ${o.from} now`);
}

/** A progress bar in text, `▰▰▰▱▱▱…`: a native menu item holds no other kind. */
function bar(progress, width = BAR_WIDTH) {
  const done = Math.round(Math.min(1, Math.max(0, progress || 0)) * width);
  return '▰'.repeat(done) + '▱'.repeat(width - done);
}

/** The sessions on a cube, most urgent first (the hub's order), or why there are none; then the others. */
function sessions(status, item) {
  if (!status.hub) {
    return [status.hubError
      ? item('Not receiving events', status.hubError, { icon: 'dot:warn', action: 'open' })
      : item('Starting…', null, { enabled: false })];
  }
  const all = (status.display && status.display.sessions) || [];
  const names = new Map((status.cubes || []).map((c) => [c.id, c.name]));
  const list = all.filter((s) => s.tracked && names.has(s.cube));
  const loose = all.filter((s) => !names.has(s.cube)).length;
  const rows = list.slice(0, MAX_SESSIONS).map((s) => {
    const agent = AGENTS[s.agent] || s.agent;
    const where = [LABELS[s.state] || s.state, agent, s.state === 'error' && ERRORS[s.error], names.get(s.cube)].filter(Boolean).join(' · ');
    return item(s.project || agent, where, { icon: `state:${s.state}`, action: 'jump', target: s.key, toolTip: (s.project && s.cwd) || undefined });
  });
  if (list.length > MAX_SESSIONS) rows.push(item(`${list.length - MAX_SESSIONS} more on the cubes…`, null, { action: 'sessions' }));
  if (!list.length && !loose) {
    const connected = (status.tools || []).some((t) => t.hooks);
    return [connected
      ? item('No sessions yet', 'They show up here as soon as an agent works', { enabled: false })
      : item('Connect Claude Code or Codex…', null, { action: 'open' })];
  }
  if (!list.length) rows.push(item('None on a cube', 'Drag one onto a cube in TM-ONE', { enabled: false }));
  if (loose) rows.push(item(`${loose} with no cube…`, null, { action: 'sessions' }));
  return rows;
}

module.exports = { template, bar, MAX_SESSIONS };
