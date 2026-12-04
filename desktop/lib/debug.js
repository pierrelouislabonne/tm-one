'use strict';
/**
 * Debug: the window's Debug panel (its bottom left corner), in the app run from a clone
 * (npm run desktop) or with TM_ONE_DEBUG=1. It makes the window and the menu bar show what they
 * would in a state hard to reach by hand: a new TM-ONE, a cube firmware to update or being written,
 * a cube that doesn't answer, Bluetooth refused, the hub down, sessions in every state, agents
 * missing…
 *
 * Nothing real changes: apply() only rewrites the status main.js sends to the window and the menu,
 * and main.js keeps the buttons of what is simulated from acting (connect an agent, write a firmware).
 * Each choice is 'real' (the status as it is) until a box is ticked; unticking it goes back to 'real'.
 *
 *   GROUPS    what the panel lists, one box per option. A group with `key` sets that choice:
 *             the cube's three groups are one choice, so they can't contradict each other.
 *   choices   { app, general, cube, hub, sessions, agents }: the option chosen for each key
 *   apply(status, choices, { progress })   the status as the window and the menu should see it
 *   choose(choices, "group:option" | "group:real" | "reset")
 */

const { ERRORS, PRIORITY } = require('./core').load('src/states');

const GROUPS = {
  app: {
    label: 'TM-ONE update',
    // General › Updates: what Check for Updates answers (the window's updateCheck), or a newer release.
    options: { checking: 'Checking…', latest: 'Up to date', failed: 'Check failed', available: 'Update available' },
  },
  general: {
    label: 'General',
    options: { packaged: 'Packaged app (not a clone)', approval: 'Launch at login awaiting approval' },
  },
  cubeUsb: {
    key: 'cube',
    label: 'Cube · USB',
    options: {
      none: 'No cube plugged in',
      'usb-detection': 'USB detection unavailable',
      connecting: 'Connecting (or restarting after an update)',
      usb: 'Connected, paired for Bluetooth',
      'usb-unpaired': 'Connected, not paired yet',
      'usb-no-bluetooth': 'Connected, firmware without Bluetooth',
      error: 'Port unavailable',
    },
  },
  cubeBluetooth: {
    key: 'cube',
    label: 'Cube · Bluetooth',
    options: {
      searching: 'Looking for it',
      'bt-connecting': 'Connecting',
      bluetooth: 'Connected',
      'bt-silent': 'Not answering',
      'bt-denied': 'A cube nearby paired with another Mac',
      'bt-unpaired': 'A cube nearby not paired yet',
      'bt-unauthorized': 'Bluetooth not allowed',
      'bt-off': 'Bluetooth off',
      'bt-unavailable': 'Bluetooth unavailable',
    },
  },
  cubeFirmware: {
    key: 'cube',
    label: 'Cube · Firmware',
    options: {
      'no-firmware': 'Bare board (install offered)',
      update: 'Update available',
      'update-bluetooth': 'Update available, unplugged',
      required: 'Too old (update required)',
      'by-hand': 'Too old, to flash by hand',
      'needs-app': 'Needs a newer TM-ONE',
      flashing: 'Being written (plays it, then restarts)',
      failed: 'Update failed',
    },
  },
  hub: {
    label: 'Hub',
    options: { starting: 'Starting', down: 'Not receiving events' },
  },
  sessions: {
    label: 'Sessions',
    options: {
      none: 'None',
      all: 'One in each state',
      many: 'More than the menu holds',
      ignored: 'Some ignored',
      errors: 'Every kind of error',
      bands: 'Bands mode, several agents at work',
    },
  },
  agents: {
    label: 'Agents',
    options: {
      missing: 'None found',
      installed: 'Found, not connected',
      mixed: 'Claude Code connected, Codex not found',
      connected: 'Both connected, sessions running',
    },
  },
};

/** The choice a group sets: its key, or its own name. */
const keyOf = (group) => (GROUPS[group] && GROUPS[group].key) || group;

const CHOICES = Object.freeze(Object.fromEntries(Object.keys(GROUPS).map((g) => [keyOf(g), 'real'])));

/** The answer of Check for Updates the window shows for each TM-ONE update option. */
const CHECKS = { checking: { busy: true }, latest: { latest: true }, failed: { error: 'GitHub answered 403' } };

/** On in the app run from a clone, or with TM_ONE_DEBUG=1 (0 turns it off). */
function enabled(packaged, env = process.env) {
  if (env.TM_ONE_DEBUG === '0') return false;
  return !packaged || env.TM_ONE_DEBUG === '1';
}

/** "0.9.0" → "0.10.0": a version later than `version`. */
function later(version) {
  const [a = 0, b = 0] = String(version || '0.0.0').split('.').map(Number);
  return `${a}.${b + 1}.0`;
}

/** "0.5.1" → "0.4.0": a version earlier than `version`. */
function earlier(version) {
  const [a = 0, b = 0] = String(version || '0.5.1').split('.').map(Number);
  return b > 0 ? `${a}.${b - 1}.0` : a > 0 ? `${a - 1}.9.0` : '0.0.1';
}

const BOARD = { path: '/dev/cu.usbmodem-debug', name: 'cu.usbmodem-debug', named: false, vendorId: '303a', productId: '1001' };

/** The cube's part of the status for a Cube option, from the firmware this app carries. */
function cubeStatus(option, s, progress) {
  const to = (s.firmware && s.firmware.version) || '0.5.1';
  const from = earlier(to);
  const clear = { usbError: null, flash: null, offer: null, wireless: null };
  const usb = { ...clear, cube: BOARD, via: 'usb', paired: true };
  const blue = { ...clear, cube: null, via: 'bluetooth', paired: true };
  const away = (bluetooth) => ({ ...clear, cube: null, via: null, paired: true, link: { state: 'off' }, bluetooth });
  switch (option) {
    case 'none': return { ...clear, cube: null, via: null, paired: false, link: { state: 'off' } };
    case 'usb-detection': return { ...clear, cube: null, via: null, paired: false, usbError: 'IOServiceOpen failed (0xe00002c7).', link: { state: 'off' } };
    case 'connecting': return { ...usb, link: { state: 'connecting' } };
    case 'usb': return { ...usb, link: { state: 'ready', version: to }, wireless: 'paired' };
    case 'usb-unpaired': return { ...usb, paired: false, link: { state: 'ready', version: to } };
    case 'usb-no-bluetooth': return { ...usb, paired: false, link: { state: 'ready', version: from }, wireless: 'unsupported' };
    case 'error': return { ...usb, link: { state: 'error', message: 'Another program holds it. Close it, then try again.' } };

    case 'searching': return away({ state: 'searching' });
    case 'bt-connecting': return away({ state: 'connecting' });
    case 'bluetooth': return { ...blue, link: { state: 'ready', version: to } };
    case 'bt-silent': return { ...blue, link: { state: 'no-firmware' } };
    case 'bt-denied': return away({ state: 'searching', refused: 'denied' });
    case 'bt-unpaired': return away({ state: 'searching', refused: 'unpaired' });
    case 'bt-unauthorized': return away({ state: 'unauthorized' });
    case 'bt-off': return away({ state: 'powered-off' });
    case 'bt-unavailable': return away({ state: 'unavailable', message: 'This Mac has no Bluetooth Low Energy.' });

    case 'no-firmware': return { ...usb, paired: false, link: { state: 'no-firmware' }, offer: { action: 'install', to, usb: true } };
    case 'update': return { ...usb, link: { state: 'ready', version: from }, wireless: 'paired', offer: { action: 'update', from, to, usb: true, required: false } };
    case 'update-bluetooth': return { ...blue, link: { state: 'ready', version: from }, offer: { action: 'update', from, to, usb: false, required: false } };
    case 'required': return { ...usb, link: { state: 'incompatible', update: 'firmware', version: from }, offer: { action: 'update', from, to, usb: true, required: true } };
    case 'by-hand': return { ...usb, link: { state: 'incompatible', update: 'firmware', version: from } };
    case 'needs-app': return { ...usb, link: { state: 'incompatible', update: 'app', version: later(to) } };
    case 'flashing': return { ...usb, link: { state: 'off' }, flash: { state: 'flashing', to, progress: progress == null ? 0.42 : progress } };
    case 'failed': return { ...usb, link: { state: 'off' }, flash: { state: 'failed', to, message: 'The board stopped answering.' } };
    default: return {};
  }
}

/** Sessions for a Sessions option, as the hub sends them (src/state.js, display). */
function display(option, real) {
  const base = real || { mode: 'single', timestamp: Date.now() };
  const now = Date.now();
  const session = (i, state, more = {}) => ({
    key: `claude:debug-${i}`, agent: i % 2 ? 'codex' : 'claude', project: `debug-${state}-${i}`,
    cwd: `/tmp/debug-${i}`, state, since: now - i * 60e3, tracked: true, source: 'debug',
    error: state === 'error' ? 'rate_limit' : '', tty: '', app: '', ...more,
  });
  const states = ['error', 'waiting', 'thinking', 'done', 'idle'];
  let mode = base.mode;
  let list = [];
  if (option === 'all') list = states.map((st, i) => session(i, st));
  if (option === 'many') list = Array.from({ length: 9 }, (_, i) => session(i, states[i % states.length]));
  if (option === 'ignored') list = [session(0, 'thinking'), session(1, 'waiting', { tracked: false }), session(2, 'done', { tracked: false })];
  if (option === 'errors') list = Object.keys(ERRORS).map((error, i) => session(i, 'error', { error, project: `debug-${error}` }));
  if (option === 'bands') { mode = 'bands'; list = [session(0, 'thinking'), session(1, 'waiting'), session(2, 'done'), session(3, 'thinking'), session(4, 'idle')]; }
  // Like the hub: the most urgent followed session lights the cube; bands, one per agent at work, in order of arrival.
  const tracked = list.filter((x) => x.tracked);
  const global = tracked.reduce((g, x) => (PRIORITY[x.state] > PRIORITY[g] ? x.state : g), 'idle');
  const active = tracked.filter((x) => x.state !== 'idle').slice(0, 4).map((x) => x.state);
  const sessions = [...list].sort((a, b) => PRIORITY[b.state] - PRIORITY[a.state]);
  return { ...base, mode, global, bands: mode === 'bands' ? (active.length ? active : ['idle']) : [global], sessions };
}

/** Claude Code and Codex for an Agents option (lib/agents.js, detect), and their sessions running. */
function agentsStatus(option) {
  const tool = (id, installed, hooks) => ({ id, name: id === 'claude' ? 'Claude Code' : 'Codex', installed, hooks });
  if (option === 'missing') return { tools: [tool('claude', false, false), tool('codex', false, false)], running: {} };
  if (option === 'installed') return { tools: [tool('claude', true, false), tool('codex', true, false)], running: { claude: 1 } };
  if (option === 'mixed') return { tools: [tool('claude', true, true), tool('codex', false, false)], running: { claude: 1 } };
  if (option === 'connected') return { tools: [tool('claude', true, true), tool('codex', true, true)], running: { claude: 2, codex: 1 } };
  return {};
}

/**
 * The status as the window and the menu should see it. `s` is the real one (cube's and app's,
 * main.js current()), before view.connection().
 */
function apply(s, choices = CHOICES, { progress } = {}) {
  const c = { ...CHOICES, ...choices };
  let out = { ...s };
  if (c.app === 'available') out.update = { version: later(s.version), page: null, download: null, debug: true };
  else if (c.app !== 'real') out = { ...out, update: null, updateCheck: CHECKS[c.app] };
  if (c.general === 'packaged') out.login = { ...s.login, packaged: true, approval: false };
  if (c.general === 'approval') out.login = { ...s.login, packaged: true, on: true, approval: true };
  if (c.cube !== 'real') out = { ...out, ...cubeStatus(c.cube, s, progress) };
  if (c.hub === 'starting') out = { ...out, hub: false, hubError: null };
  if (c.hub === 'down') out = { ...out, hub: false, hubError: 'Port 4747 is in use by another program.' };
  if (c.sessions !== 'real') out.display = display(c.sessions, s.display);
  if (c.agents !== 'real') out = { ...out, ...agentsStatus(c.agents) };
  out.debug = Object.values(c).some((v) => v !== 'real');
  return out;
}

/** True when the Cube option shows a firmware the window and the menu offer to write. */
function offersFirmware(choices) {
  return ['update', 'required', 'no-firmware', 'failed'].includes(choices && choices.cube);
}

/** choices with `pick` ("group:option", "group:real", or "reset") applied; unchanged for anything unknown. */
function choose(choices, pick) {
  if (pick === 'reset') return { ...CHOICES };
  const [group, option] = String(pick).split(':');
  const key = keyOf(group);
  if (!(key in CHOICES)) return choices;
  const known = option === 'real' || Object.keys(GROUPS).some((g) => keyOf(g) === key && option in GROUPS[g].options);
  return known ? { ...choices, [key]: option } : choices;
}

module.exports = { GROUPS, CHOICES, keyOf, enabled, apply, choose, offersFirmware, later, earlier };
