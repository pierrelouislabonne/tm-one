'use strict';
/**
 * What to say about a cube, written once for the menu bar and the window (its sidebar, a cube's
 * settings and the setup's first step). main.js sends connection(cube) with each cube and board of
 * the status (lib/cubes.js), and summary(status) for all of them: the window never works it out.
 *
 * link(cube), a cube (or a board) and how it is reached:
 *   tone     the dot: 'ok' | 'warn' | 'pulse' | 'search' (three dots: looking for the cube) | ''
 *   short    a few words: the menu bar item, the sidebar
 *   sub      the menu bar item's second line
 *   title    a sentence: Cube › Connection, the setup
 *   detail   what to do about it, or nothing
 *   aside    the end of the row (the firmware, the port), tip its tooltip
 *   retry    Try Again may help
 *   byHand   the way out is firmware/flash.sh, from the repository
 * connection(status) adds the firmware the app can write: the update being written, the one that
 * failed, or the one to offer, with `update`, the label of the button that writes it.
 */

const FLASH_IT = 'Flash it again: sh firmware/flash.sh, from the repository.';
const percent = (p) => `${Math.round((p || 0) * 100)} %`;

/** Plugged in: whether the cube can carry on without the cable. */
function wireless(s) {
  if (s.wireless === 'paired') return 'Paired: unplug it, it carries on over Bluetooth.';
  if (s.wireless === 'unsupported') return 'Its firmware has no Bluetooth: flash it again to use it without the cable.';
  return '';
}

/** A paired cube, unplugged: looking for it over Bluetooth, or why it can't. */
function searching(b) {
  if (b.state === 'unauthorized') {
    return { tone: 'warn', short: 'Bluetooth not allowed', sub: 'Allow it for TM-ONE in System Settings', title: 'TM-ONE may not use Bluetooth', detail: 'Allow it in System Settings › Privacy & Security › Bluetooth, then try again.', retry: true };
  }
  if (b.state === 'powered-off') return { tone: 'warn', short: 'Bluetooth is off', sub: 'Turn it on, or plug the cube in', title: 'Bluetooth is off', detail: 'Turn it on to reach the cube without the cable, or plug it in.' };
  if (b.state === 'unavailable') return { tone: 'warn', short: 'Bluetooth unavailable', sub: 'Plug the cube in', title: 'Bluetooth unavailable', detail: b.message || 'Plug the cube in over USB.' };
  if (b.state === 'connecting') return { tone: 'pulse', short: 'Connecting…', sub: 'Bluetooth', title: 'Connecting over Bluetooth…' };
  return {
    tone: 'search', short: 'Looking for the cube…', sub: 'Over Bluetooth, or plug it in', title: 'Looking for the cube over Bluetooth…',
    detail: b.refused === 'denied' ? 'A cube nearby is paired with another computer. Plug yours in once to pair it with this one.'
      : b.refused === 'unpaired' ? 'A cube nearby isn\'t paired yet: plug it in once.'
        : 'Put it within reach of this computer, or plug it in.',
    retry: Boolean(b.refused),
  };
}

function link(s) {
  const bluetooth = s.via === 'bluetooth';
  if (!s.board && !bluetooth) {
    if (s.paired) return searching(s.bluetooth || { state: 'off' });
    if (s.usbError) return { tone: 'warn', short: 'USB detection unavailable', title: 'USB detection unavailable', detail: s.usbError };
    return { tone: '', short: 'Not plugged in', sub: 'Plug it in over USB', title: 'Not plugged in', detail: 'Plug it in with a USB-C cable that carries data: some only charge.' };
  }
  const l = s.link || { state: 'off' };
  const over = bluetooth ? 'Bluetooth' : 'USB';
  const where = bluetooth ? over : `${over} · ${s.board.name}`;
  if (l.state === 'ready') {
    return {
      tone: 'ok', short: 'Cube connected', sub: `${over} · Firmware ${l.version}`, title: `Connected over ${over}`,
      detail: bluetooth ? '' : wireless(s), aside: `Firmware ${l.version}`, tip: bluetooth ? '' : s.board.path,
    };
  }
  if (l.state === 'incompatible' && l.update === 'app') {
    return { tone: 'warn', short: 'Needs a newer TM-ONE', sub: `Firmware ${l.version}`, title: `The cube's firmware ${l.version} needs a newer TM-ONE`, detail: 'Update TM-ONE in General, then try again.', retry: true };
  }
  if (l.state === 'incompatible') {
    return { tone: 'warn', short: 'Firmware too old', sub: `Firmware ${l.version} · flash it again`, title: `The cube's firmware ${l.version} is too old`, detail: bluetooth ? `Plug it in, then: ${FLASH_IT}` : FLASH_IT, retry: true, byHand: true };
  }
  if (l.state === 'no-firmware' && bluetooth) {
    return { tone: 'warn', short: 'Cube not answering', sub: over, title: 'The cube didn\'t answer over Bluetooth', detail: 'Plug it in, then try again.', retry: true };
  }
  if (l.state === 'no-firmware') {
    return { tone: 'warn', short: 'No TM-ONE firmware', sub: where, title: 'This board has no TM-ONE firmware', detail: 'Flash it: sh firmware/flash.sh, from the repository.', retry: true, byHand: true };
  }
  if (l.state === 'error') {
    return { tone: 'warn', short: 'Port unavailable', sub: where, title: 'The cube\'s port is unavailable', detail: l.message || 'Another program holds it. Close it, then try again.', retry: true };
  }
  return { tone: 'pulse', short: 'Connecting…', sub: where, title: `Connecting over ${over}…`, aside: bluetooth ? '' : s.board.name };
}

/** The cube or board whose firmware is being written, if one is: only one at a time (lib/cubes.js). */
function writing(status) {
  return [...(status.cubes || []), ...(status.boards || [])].find((c) => c.flash && c.flash.state === 'flashing');
}

/** `busy`: another one is being written, so the button that would write this one has to `wait`. */
function connection(s, { busy = false } = {}) {
  const v = describe(s);
  return busy && v.update && !(s.flash && s.flash.state === 'flashing') ? { ...v, wait: true } : v;
}

function describe(s) {
  const f = s.flash;
  if (f && f.state === 'flashing') {
    return { tone: 'pulse', short: 'Updating the cube…', title: `Updating the cube to ${f.to}…`, detail: 'Keep it plugged in: it restarts on its own.', aside: percent(f.progress) };
  }
  if (f && f.state === 'failed') {
    return { tone: 'warn', short: 'Update failed', title: `The update to ${f.to} failed`, detail: `${f.message} Try again, or flash it by hand: sh firmware/flash.sh.`, update: 'Try Again', byHand: true };
  }
  const v = link(s);
  const o = s.offer;
  if (s.needsId) {
    const version = s.link && s.link.version;
    const title = version ? `Firmware ${version} can't run next to another cube` : 'This cube can\'t run next to another one';
    const detail = o && o.usb ? `TM-ONE can update it to ${o.to}: then it joins your other cubes.` : 'Update its firmware to use it next to your other cubes.';
    return { ...v, tone: 'warn', short: 'Needs an update', title, detail, retry: false, byHand: !o, ...(o && o.usb ? { update: 'Update the Cube' } : {}) };
  }
  if (!o) return v;
  if (o.action === 'install') return { ...v, detail: 'If this board is your cube\'s, TM-ONE can install its firmware: it replaces what the board runs now.', retry: false, byHand: false, update: 'Install TM-ONE' };
  if (!o.usb) return { ...v, detail: `Firmware ${o.to} is available: plug the cube in to update it.` };
  if (o.required) return { ...v, detail: `TM-ONE can update it to ${o.to}.`, retry: false, byHand: false, update: 'Update the Cube' };
  return { ...v, detail: `Firmware ${o.to} is available.`, update: 'Update the Cube' };
}

/**
 * All the cubes in a few words: the sidebar, the menu bar's tooltip. One cube: what link() says
 * about it. Several: how many answer. A firmware being written comes first.
 */
function summary(status) {
  const cubes = status.cubes || [];
  const boards = status.boards || [];
  const written = writing(status);
  if (written) return { tone: 'pulse', short: 'Updating a cube…', sub: percent(written.flash.progress) };
  if (!cubes.length) {
    if (boards.length) return link(boards[0]);
    if (status.usbError) return { tone: 'warn', short: 'USB detection unavailable' };
    return { tone: '', short: 'No cube yet', sub: 'Plug one in over USB' };
  }
  if (cubes.length === 1) {
    const v = link(cubes[0]);
    return v.tone === 'ok' ? { ...v, short: 'Cube connected' } : v;
  }
  const reached = cubes.filter((c) => (c.board || c.via === 'bluetooth') && c.link && c.link.state === 'ready').length;
  if (reached === cubes.length) return { tone: 'ok', short: `${cubes.length} cubes connected` };
  if (reached) return { tone: 'ok', short: `${reached} of ${cubes.length} cubes connected` };
  const b = status.bluetooth || { state: 'off' };
  if (['unauthorized', 'powered-off', 'unavailable'].includes(b.state)) return searching(b);
  return { tone: 'search', short: 'Looking for the cubes…' };
}

/** How a cube is reached, in one word for its badge: 'USB', 'Bluetooth', or '' when it isn't. */
function via(c) {
  if (!c || !c.link || c.link.state !== 'ready') return '';
  return c.via === 'bluetooth' ? 'Bluetooth' : c.board ? 'USB' : '';
}

module.exports = { link, connection, writing, summary, via, percent };
