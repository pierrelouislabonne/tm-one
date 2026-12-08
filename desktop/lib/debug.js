'use strict';
/**
 * Debug: the window's Debug panel (its bottom left corner), in the app run from a clone
 * (npm run desktop) or with TM_ONE_DEBUG=1. It makes the window and the menu bar show what they
 * would in a state hard to reach by hand: a new TM-ONE, several cubes (one out of reach, one on an
 * old firmware, a bare board), each step of Add a cube, a cube firmware to update or being written,
 * a cube that doesn't answer, Bluetooth refused, the hub down, sessions in every state and spread
 * over the cubes, agents missing…
 *
 * Nothing real changes: apply() only rewrites the status main.js sends to the window and the menu,
 * and main.js keeps the buttons of what is simulated from acting (connect an agent, write a firmware,
 * rename a cube, put a session on one). Simulated cubes have ids starting with `debug-`.
 * Each choice is 'real' (the status as it is) until a box is ticked; unticking it goes back to 'real'.
 *
 *   GROUPS    what the panel lists, one box per option. A group with `key` sets that choice:
 *             the cube's three groups are one choice, so they can't contradict each other.
 *   choices   { app, general, cubes, cube, adding, hub, sessions, agents }: the option chosen for each key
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
  cubes: {
    label: 'Cubes',
    options: {
      none: 'No cube yet',
      one: 'One cube, over USB',
      two: 'Two cubes, USB and Bluetooth',
      three: 'Three cubes, USB and Bluetooth',
      away: 'Three, one out of reach',
      legacy: 'A second cube on an old firmware',
      board: 'A bare board next to a cube',
      many: 'Six cubes',
      outdated: 'Three cubes, all to update',
    },
  },
  adding: {
    label: 'Add a cube',
    options: {
      waiting: '1 · Waiting for it',
      bare: '1 · A board without TM-ONE',
      naming: '2 · Name it, pick its finish',
      wireless: '3 · Paired, still on USB',
      'wireless-done': '3 · Over Bluetooth',
    },
  },
  cubeUsb: {
    key: 'cube',
    label: 'First cube · USB',
    options: {
      none: 'Not plugged in, not paired',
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
    label: 'First cube · Bluetooth',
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
    label: 'First cube · Firmware',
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
      bands: 'Split, several agents on one cube',
      spread: 'Spread over the cubes, some on none',
      untracked: 'All on no cube',
      mockup: 'As in the mockups (with three cubes)',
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

const BOARD = { path: '/dev/cu.usbmodem-debug', name: 'cu.usbmodem-debug', named: false, vendorId: '303a', productId: '1001', serial: '' };
const NAMES = ['Desk', 'Studio', 'Kitchen', 'Office', 'Lab', 'Den'];
const FINISHES = ['graphite', 'chalk', 'signal'];

const boardAt = (i) => ({ ...BOARD, path: `${BOARD.path}${i}`, name: `${BOARD.name}${i}` });

/** A simulated cube, as lib/cubes.js describes one: out of reach until `how` says otherwise. */
function simCube(i, s, how = {}) {
  const name = NAMES[i % NAMES.length];
  return {
    id: `debug-${name.toLowerCase()}`, name, finish: FINISHES[i % FINISHES.length], sound: i === 0, named: true, paired: true,
    board: null, via: null, link: { state: 'off' }, wireless: null, flash: null, offer: null,
    bluetooth: { state: 'searching' }, usbError: null, ...how,
  };
}

/** A simulated cube reached over USB (`i` its board) or Bluetooth, on the firmware this app carries. */
const overUsb = (i, version) => ({ board: boardAt(i), via: 'usb', wireless: 'paired', link: { state: 'ready', version, id: `d0bu${String(i).padStart(8, '0')}` } });
const overAir = (version) => ({ via: 'bluetooth', link: { state: 'ready', version } });

/** The cubes, and the boards that aren't one yet, for a Cubes option. */
function fleet(option, s) {
  const to = (s.firmware && s.firmware.version) || '0.6.0';
  const desk = simCube(0, s, overUsb(0, to));
  switch (option) {
    case 'none': return { cubes: [], boards: [] };
    case 'one': return { cubes: [desk], boards: [] };
    case 'two': return { cubes: [desk, simCube(1, s, overAir(to))], boards: [] };
    case 'three': return { cubes: [desk, simCube(1, s, overAir(to)), simCube(2, s, overAir(to))], boards: [] };
    case 'away': return { cubes: [desk, simCube(1, s, overAir(to)), simCube(2, s)], boards: [] };
    case 'legacy': return {
      cubes: [desk],
      boards: [{ key: 'usb:debug-legacy', board: boardAt(9), via: 'usb', link: { state: 'ready', version: earlier(to) }, flash: null, needsId: true,
        offer: { action: 'update', from: earlier(to), to, usb: true, required: true }, wireless: null, paired: false, bluetooth: { state: 'off' }, usbError: null }],
    };
    case 'board': return {
      cubes: [desk],
      boards: [{ key: 'usb:debug-board', board: boardAt(9), via: 'usb', link: { state: 'no-firmware' }, flash: null, needsId: false,
        offer: { action: 'install', to, usb: true }, wireless: null, paired: false, bluetooth: { state: 'off' }, usbError: null }],
    };
    case 'many': return {
      cubes: NAMES.map((_, i) => simCube(i, s, i === 0 ? overUsb(0, to) : i === 1 ? overUsb(1, to) : i < 5 ? overAir(to) : {})),
      boards: [],
    };
    case 'outdated': {
      // Two plugged in, one over the air: each its own offer, on the firmware before this app's.
      const from = earlier(to);
      const old = (i, how, usb) => simCube(i, s, { ...how, offer: { action: 'update', from, to, usb, required: false } });
      return { cubes: [old(0, overUsb(0, from), true), old(1, overUsb(1, from), true), old(2, overAir(from), false)], boards: [] };
    }
    default: return null;
  }
}

/** The first cube's part of the status for a Cube option, from the firmware this app carries. */
function cubeStatus(option, s, progress) {
  const to = (s.firmware && s.firmware.version) || '0.6.0';
  const from = earlier(to);
  const clear = { usbError: null, flash: null, offer: null, wireless: null };
  const usb = { ...clear, board: BOARD, via: 'usb', paired: true };
  const blue = { ...clear, board: null, via: 'bluetooth', paired: true };
  const away = (bluetooth) => ({ ...clear, board: null, via: null, paired: true, link: { state: 'off' }, bluetooth });
  switch (option) {
    case 'none': return { ...clear, board: null, via: null, paired: false, link: { state: 'off' } };
    case 'usb-detection': return { ...clear, board: null, via: null, paired: false, usbError: 'IOServiceOpen failed (0xe00002c7).', link: { state: 'off' } };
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

/**
 * Add a cube at one of its steps: the window opens it (status.adding), on a new cube that joined
 * (Cube 2, over USB) from step 2, or on a bare board at step 1.
 */
function addingStatus(option, out) {
  const to = (out.firmware && out.firmware.version) || '0.6.0';
  const n = out.cubes.length;
  const fresh = (how) => ({ ...simCube(n, out, how), id: 'debug-new', name: n ? `Cube ${n + 1}` : 'Cube', named: false, sound: false, finish: 'graphite' });
  switch (option) {
    case 'waiting': return { adding: { step: 1, id: null } };
    case 'bare': return {
      adding: { step: 1, id: null },
      boards: [{ key: 'usb:debug-board', board: boardAt(9), via: 'usb', link: { state: 'no-firmware' }, flash: null, needsId: false,
        offer: { action: 'install', to, usb: true }, wireless: null, paired: false, bluetooth: { state: 'off' }, usbError: null }],
    };
    case 'naming': return { adding: { step: 2, id: 'debug-new' }, cubes: [...out.cubes, fresh(overUsb(8, to))] };
    case 'wireless': return { adding: { step: 3, id: 'debug-new' }, cubes: [...out.cubes, { ...fresh(overUsb(8, to)), named: true }] };
    case 'wireless-done': return { adding: { step: 3, id: 'debug-new' }, cubes: [...out.cubes, { ...fresh(overAir(to)), named: true, wireless: 'paired' }] };
    default: return {};
  }
}

/** What a set of sessions lights in `mode`, as the hub works it out (src/state.js, lights). */
function lights(list, mode) {
  const tracked = list.filter((x) => x.tracked);
  const global = tracked.reduce((g, x) => (PRIORITY[x.state] > PRIORITY[g] ? x.state : g), 'idle');
  const active = tracked.filter((x) => x.state !== 'idle').slice(0, 4).map((x) => x.state);
  return { global, bands: mode === 'bands' ? (active.length ? active : ['idle']) : [global] };
}

/** Each cube's light, from the sessions on it: display.cubes, for the cubes shown. */
function cubeLights(cubes, sessions, before = []) {
  return cubes.map((c) => {
    const was = before.find((x) => x.id === c.id);
    const mode = (was && was.mode) || 'priority';
    return { id: c.id, mode, ...lights(sessions.filter((x) => x.cube === c.id), mode) };
  });
}

/**
 * Sessions for a Sessions option, as the hub sends them (src/state.js, display), put on `cubes`:
 * one after the other, every third on none ('spread' and the others), or all on none ('untracked').
 */
function display(option, real, cubes) {
  const base = real || { mode: 'priority', timestamp: Date.now() };
  const now = Date.now();
  const ids = cubes.map((c) => c.id);
  const onCube = (i) => (option === 'untracked' || !ids.length || i % 3 === 2 ? '' : ids[(i - Math.floor(i / 3)) % ids.length]);
  const session = (i, state, more = {}) => ({
    key: `claude:debug-${i}`, agent: i % 2 ? 'codex' : 'claude', project: `debug-${state}-${i}`,
    cwd: `/tmp/debug-${i}`, state, since: now - i * 60e3, tracked: true, cube: onCube(i), source: 'debug',
    error: state === 'error' ? 'rate_limit' : '', tty: '', app: '', ...more,
  });
  const states = ['error', 'waiting', 'thinking', 'done', 'idle'];
  let list = [];
  let modes = [];
  if (option === 'all') list = states.map((st, i) => session(i, st));
  if (option === 'many') list = Array.from({ length: 9 }, (_, i) => session(i, states[i % states.length]));
  if (option === 'ignored') list = [session(0, 'thinking'), session(1, 'waiting', { tracked: false, cube: '' }), session(2, 'done', { tracked: false, cube: '' })];
  if (option === 'errors') list = Object.keys(ERRORS).map((error, i) => session(i, 'error', { error, project: `debug-${error}` }));
  if (option === 'bands') {
    // Four at work on the first cube, in Split; one idle on none.
    const first = ids[0] || '';
    list = [session(0, 'thinking', { cube: first }), session(1, 'waiting', { cube: first }), session(2, 'done', { cube: first }), session(3, 'thinking', { cube: first }), session(4, 'idle', { cube: '' })];
    modes = first ? [{ id: first, mode: 'bands' }] : [];
  }
  if (option === 'spread') list = ['waiting', 'thinking', 'idle', 'done', 'thinking', 'done', 'error', 'waiting'].map((st, i) => session(i, st));
  if (option === 'untracked') list = states.map((st, i) => session(i, st));
  if (option === 'mockup') {
    // The sessions the design draws (desktop/design): two on the first cube, one on each of the next two, four on none.
    const [a = '', b = '', c = ''] = ids;
    list = [
      ['tm-one', 'claude', 'waiting', a, 0.8], ['tracery', 'claude', 'thinking', a, 2], ['feedae', 'codex', 'thinking', b, 3],
      ['website', 'claude', 'done', c, 9], ['pocket-island', 'claude', 'thinking', '', 1], ['api-server', 'codex', 'thinking', '', 4],
      ['blog-draft', 'gemini', 'done', '', 12], ['infra', 'mistral', 'waiting', '', 5],
    ].map(([project, agent, state, cube, min], i) => session(i, state, { project, agent, cube, key: `${agent}:debug-${project}`, cwd: `/Users/me/Projects/${project}`, since: now - min * 60e3 }));
  }
  const sessions = [...list].sort((a, b) => PRIORITY[b.state] - PRIORITY[a.state]);
  // Like the hub: bands in order of arrival, the list most urgent first.
  return { ...base, ...lights(list, base.mode), sessions, cubes: cubeLights(cubes, list, modes) };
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
 * The status as the window and the menu should see it. `s` is the real one (the cubes' and the
 * app's, main.js current()), before lib/view.js describes it.
 */
function apply(s, choices = CHOICES, { progress } = {}) {
  const c = { ...CHOICES, ...choices };
  let out = { ...s, cubes: s.cubes || [], boards: s.boards || [] };
  if (c.app === 'available') out.update = { version: later(s.version), page: null, download: null, debug: true };
  else if (c.app !== 'real') out = { ...out, update: null, updateCheck: CHECKS[c.app] };
  if (c.general === 'packaged') out.login = { ...s.login, packaged: true, approval: false };
  if (c.general === 'approval') out.login = { ...s.login, packaged: true, on: true, approval: true };
  const simulated = c.cubes !== 'real' || c.cube !== 'real' || c.adding !== 'real';
  if (c.cubes !== 'real') out = { ...out, ...fleet(c.cubes, out), newcomer: null };
  // The first cube's own options: on a simulated Desk when there is no cube to show them on.
  if (c.cube !== 'real') {
    const first = out.cubes[0] || simCube(0, out);
    const patch = cubeStatus(c.cube, out, progress);
    out.cubes = [{ ...first, ...patch }, ...out.cubes.slice(1)];
    if ('usbError' in patch) out.usbError = patch.usbError;
    if (patch.bluetooth) out.bluetooth = patch.bluetooth;
  }
  if (c.adding !== 'real') out = { ...out, ...addingStatus(c.adding, out), newcomer: null };
  if (c.hub === 'starting') out = { ...out, hub: false, hubError: null };
  if (c.hub === 'down') out = { ...out, hub: false, hubError: 'Port 4747 is in use by another program.' };
  if (c.sessions !== 'real') {
    // Sessions to show need a hub that hears them, unless the Hub option says otherwise.
    if (c.hub === 'real') out = { ...out, hub: true, hubError: null };
    out.display = display(c.sessions, s.display, out.cubes);
  } else if (simulated && s.display) {
    // The real sessions, next to simulated cubes: on none of them.
    const ids = new Set(out.cubes.map((x) => x.id));
    const sessions = s.display.sessions.map((x) => (ids.has(x.cube) ? x : { ...x, cube: '' }));
    out.display = { ...s.display, sessions, cubes: cubeLights(out.cubes, sessions, s.display.cubes) };
  }
  if (c.agents !== 'real') out = { ...out, ...agentsStatus(c.agents) };
  out.debug = Object.values(c).some((v) => v !== 'real');
  return out;
}

/**
 * True when writing `target` can be played, on the first cube: its own option shows a firmware to
 * write, or it is the first of the cubes all to update.
 */
function offersFirmware(choices, target) {
  const { cubes, cube } = choices || {};
  if (cubes === 'outdated' && cube === 'real') return target === 'debug-desk';
  return ['update', 'required', 'no-firmware', 'failed'].includes(cube);
}

/** A cube or a board Debug made up (lib/cubes.js never names one so): its buttons only log. */
function simulatedTarget(target) {
  return /^(debug-|usb:debug-)/.test(String(target || ''));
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

module.exports = { GROUPS, CHOICES, keyOf, enabled, apply, choose, offersFirmware, simulatedTarget, later, earlier };
