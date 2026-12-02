'use strict';
/**
 * The menu bar menu, as plain data: what each item says, its icon, and the action it runs.
 * main.js turns it into an Electron menu; kept apart so that it can be tested without Electron.
 *
 *   TM-ONE
 *   ● Cube connected              the cube, over USB or Bluetooth, and how to get it back when it doesn't answer
 *     Bluetooth · Firmware 0.4.0
 *   ↓ Update the Cube to 0.5.0…   a newer firmware in this app, or the update being written
 *   ───────
 *   Sessions
 *   ■ tm-one                      the sessions the cube follows, most urgent first
 *     Waiting · Claude Code
 *   ───────
 *   Open TM-ONE
 *   Settings…                     the window, on its General section: the settings live there
 *   ───────
 *   Quit TM-ONE
 *
 * Icons are names: `state:<idle|thinking|waiting|done>` (the menu bar cube), `dot:<ok|warn|off>`,
 * or `symbol:<SF Symbol>` (macOS only). Actions: open, settings, retry, update, flash.
 */

const STATES = { idle: 'Idle', thinking: 'Thinking', waiting: 'Waiting', done: 'Done' };
const PRIORITY = { idle: 0, done: 1, thinking: 2, waiting: 3 };
const AGENTS = { claude: 'Claude Code', codex: 'Codex', test: 'Test' };
const MAX_SESSIONS = 6;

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

/** The cube: plugged in, in reach over Bluetooth or not, answering or not, and a way to try again when it doesn't. */
function cube(status, item) {
  const bluetooth = status.via === 'bluetooth';
  if (!status.cube && !bluetooth) {
    return status.paired ? searching(status.bluetooth || {}, item)
      : [item('No cube plugged in', 'Plug it in over USB', { icon: 'dot:off', action: 'open' })];
  }
  const { state, version, update } = status.link || {};
  const over = bluetooth ? 'Bluetooth' : 'USB';
  const name = bluetooth ? over : `${over} · ${status.cube.name}`;
  const retry = item('Connect to the cube again', null, { icon: 'symbol:arrow.clockwise', action: 'retry' });
  const open = { action: 'open' };
  if (state === 'ready') return [item('Cube connected', `${over} · Firmware ${version}`, { icon: 'dot:ok', ...open })];
  if (state === 'no-firmware') return [item('Board without TM-ONE firmware', name, { icon: 'dot:warn', ...open }), retry];
  if (state === 'incompatible') {
    return [update === 'app'
      ? item('Cube needs a newer TM-ONE', `Firmware ${version}`, { icon: 'dot:warn', ...open })
      : item('Cube firmware too old', `Firmware ${version} · flash it again`, { icon: 'dot:warn', ...open }), retry];
  }
  if (state === 'error') return [item('Cube port unavailable', name, { icon: 'dot:warn', ...open }), retry];
  return [item('Connecting to the cube…', name, { icon: 'dot:off', ...open })];
}

/** Writing the firmware, or what there is to write: a newer one, or TM-ONE on a bare board. */
function cubeFirmware(status, item) {
  const icon = 'symbol:arrow.down.circle';
  const f = status.flash;
  if (f && f.state === 'flashing') {
    return [item(`Updating the cube to ${f.to}…`, `${Math.round((f.progress || 0) * 100)} % · keep it plugged in`, { icon, enabled: false })];
  }
  const o = status.offer;
  if (!o) return [];
  if (!o.usb) return [item(`Firmware ${o.to} available`, 'Plug the cube in to update it', { icon, action: 'open' })];
  if (o.action === 'install') return [item('Install TM-ONE on the Board…', `Firmware ${o.to}`, { icon, action: 'flash' })];
  return [item(`Update the Cube to ${o.to}…`, `Firmware ${o.from} now`, { icon, action: 'flash' })];
}

const OUT_OF_REACH = { unauthorized: 'Allow Bluetooth for TM-ONE', 'powered-off': 'Bluetooth is off', unavailable: 'Bluetooth unavailable' };

/** A paired cube, unplugged: looking for it over Bluetooth, or why it can't. */
function searching(bluetooth, item) {
  const why = OUT_OF_REACH[bluetooth.state];
  if (why) return [item('Cube out of reach', why, { icon: 'dot:warn', action: 'open' })];
  return [item('Looking for the cube…', 'Over Bluetooth, or plug it in', { icon: 'dot:off', action: 'open' })];
}

/** The sessions the cube follows, most urgent first, or why there are none. */
function sessions(status, item) {
  if (!status.hub) {
    return [status.hubError
      ? item('Not receiving events', status.hubError, { icon: 'dot:warn', action: 'open' })
      : item('Starting…', null, { enabled: false })];
  }
  const list = ((status.display && status.display.sessions) || [])
    .filter((s) => s.tracked)
    .sort((a, b) => (PRIORITY[b.state] || 0) - (PRIORITY[a.state] || 0));  // stable: arrival order within a state
  if (!list.length) {
    const connected = (status.tools || []).some((t) => t.hooks);
    return [connected
      ? item('No sessions yet', 'They show up here as soon as an agent works', { enabled: false })
      : item('Connect Claude Code or Codex…', null, { action: 'open' })];
  }
  const rows = list.slice(0, MAX_SESSIONS).map((s) => {
    const agent = AGENTS[s.agent] || s.agent;
    const where = [STATES[s.state] || s.state, agent, s.origin === 'app' ? 'Desktop app' : null].filter(Boolean).join(' · ');
    return item(s.project || agent, where, { icon: `state:${s.state}`, action: 'open', toolTip: (s.project && s.cwd) || undefined });
  });
  if (list.length > MAX_SESSIONS) rows.push(item(`${list.length - MAX_SESSIONS} more in TM-ONE…`, null, { action: 'open' }));
  return rows;
}

module.exports = { template, STATES, MAX_SESSIONS };
