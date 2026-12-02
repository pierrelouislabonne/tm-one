'use strict';
const $ = (id) => document.getElementById(id);
const tm = window.tmOne;
const HERE = tm.platform === 'darwin' ? 'this Mac' : 'this computer';
document.documentElement.dataset.platform = tm.platform || '';

let busy = null;     // the tool being connected or disconnected
let current = null;  // the last status from the app

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

/** A 16 × 16 stroke icon. */
function icon(d) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}
const ICONS = {
  more: 'M3.5 8h0 M8 8h0 M12.5 8h0',
  terminal: 'M3.5 2.75h9a1.75 1.75 0 0 1 1.75 1.75v7a1.75 1.75 0 0 1-1.75 1.75h-9a1.75 1.75 0 0 1-1.75-1.75v-7A1.75 1.75 0 0 1 3.5 2.75Z M5 6.25 6.75 8 5 9.75 M8.75 10h2.5',
  usb: 'M6.25 2v3 M9.75 2v3 M4.75 5h6.5v2.5a3.25 3.25 0 0 1-6.5 0V5Z M8 10.75v3.25',
  bluetooth: 'M4.75 5.25 11 10.5 7.75 13.25V2.75L11 5.5 4.75 10.75',
};

/** Rebuilds `node` only when `key` changed: otherwise a button would lose focus at every status. */
function changed(node, key) {
  const json = JSON.stringify(key);
  if (node.dataset.key === json) return false;
  node.dataset.key = json;
  return true;
}

// ---------------------------------------------------------------- words
const LABELS = { idle: 'Idle', thinking: 'Thinking', waiting: 'Waiting', done: 'Done' };
const LOOKS = { idle: 'Pulsing white dot', thinking: 'Breathing blue', waiting: 'Blinking amber', done: 'Solid green' };
const MEANINGS = {
  idle: 'No active agent.',
  thinking: 'An agent is working.',
  waiting: 'An agent needs you.',
  done: 'An agent has finished: your turn.',
};
const AGENTS = { claude: 'Claude Code', codex: 'Codex', test: 'Test' };
const PRIORITY = { idle: 0, done: 1, thinking: 2, waiting: 3 };
const agentName = (id) => AGENTS[id] || id;
const byUrgency = (a, b) => PRIORITY[b.state] - PRIORITY[a.state];  // stable: arrival order within a state
const connected = (t) => t.hooks;

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.round(m / 60)} h`;
}

/** A text that counts the time since `ms`, every second: {t} in `format` is where it goes. */
function since(node, ms, format = '{t}') {
  node.dataset.since = String(ms);
  node.dataset.format = format;
  node.textContent = format.replace('{t}', ago(ms));
}
setInterval(() => {
  for (const n of document.querySelectorAll('[data-since]')) n.textContent = (n.dataset.format || '{t}').replace('{t}', ago(Number(n.dataset.since)));
}, 1000);

// ---------------------------------------------------------------- sidebar
function show(pane, focus) {
  for (const b of document.querySelectorAll('[data-pane-link]')) {
    if (b.dataset.paneLink === pane) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  for (const p of document.querySelectorAll('.pane')) p.hidden = p.dataset.pane !== pane;
  if (focus) $(`title-${pane}`).focus();
}

$('nav').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pane-link]');
  if (b) show(b.dataset.paneLink);
});
// Up and down arrows move through the sidebar, as in a Mac sidebar.
$('nav').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const items = [...$('nav').querySelectorAll('[data-pane-link]')];
  const i = items.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const next = items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length];
  next.focus();
  show(next.dataset.paneLink);
});
// The selection greys out while the window is in the background.
window.addEventListener('blur', () => document.body.classList.add('inactive'));
window.addEventListener('focus', () => document.body.classList.remove('inactive'));

// ---------------------------------------------------------------- the cube's link
const overBluetooth = (s) => Boolean(s && s.via === 'bluetooth');
const cubeReady = (s) => Boolean(s && (s.cube || overBluetooth(s)) && s.link && s.link.state === 'ready');
const FLASH_IT = 'Flash it again: sh firmware/flash.sh, from the repository.';

/** Plugged in: whether the cube can carry on without the cable. */
function wirelessNote(s) {
  if (s.wireless === 'paired') return 'Paired: unplug it, it carries on over Bluetooth.';
  if (s.wireless === 'unsupported') return 'Its firmware has no Bluetooth: flash it again to use it without the cable.';
  return '';
}

/** A paired cube, unplugged: looking for it over Bluetooth, or why it can't. */
function bluetoothView(b) {
  if (b.state === 'unauthorized') {
    return { tone: 'warn', short: 'Bluetooth not allowed', title: 'TM-ONE may not use Bluetooth', detail: 'Allow it in System Settings › Privacy & Security › Bluetooth, then try again.', retry: true };
  }
  if (b.state === 'powered-off') return { tone: 'warn', short: 'Bluetooth is off', title: 'Bluetooth is off', detail: 'Turn it on to reach the cube without the cable, or plug it in.' };
  if (b.state === 'unavailable') return { tone: 'warn', short: 'Bluetooth unavailable', title: 'Bluetooth unavailable', detail: b.message || 'Plug the cube in over USB.' };
  if (b.state === 'connecting') return { tone: 'pulse', short: 'Connecting…', title: 'Connecting over Bluetooth…' };
  return {
    tone: 'pulse', short: 'Looking for the cube', title: 'Looking for the cube over Bluetooth…',
    detail: b.refused === 'denied' ? 'A cube nearby is paired with another computer. Plug yours in once to pair it with this one.'
      : b.refused === 'unpaired' ? 'A cube nearby isn\'t paired yet: plug it in once.'
        : 'Put it within reach of this computer, or plug it in.',
    retry: Boolean(b.refused),
  };
}

const percent = (p) => `${Math.round((p || 0) * 100)} %`;

/**
 * The link to the cube, with what the app can write on it: the update being written, the one that
 * failed, or the one to offer. A dot, a few words for the sidebar, a row for Cube › Connection.
 */
function linkView(s) {
  const f = s.flash;
  if (f && f.state === 'flashing') {
    return { tone: 'pulse', short: 'Updating the cube…', title: `Updating the cube to ${f.to}…`, detail: 'Keep it plugged in: it restarts on its own.', aside: percent(f.progress) };
  }
  if (f && f.state === 'failed') {
    return { tone: 'warn', short: 'Update failed', title: `The update to ${f.to} failed`, detail: `${f.message} Try again, or flash it by hand: sh firmware/flash.sh.`, update: 'Try Again' };
  }
  const v = baseLinkView(s);
  const o = s.offer;
  if (!o) return v;
  if (o.action === 'install') return { ...v, detail: 'If this board is your cube\'s, TM-ONE can install its firmware: it replaces what the board runs now.', retry: false, update: 'Install TM-ONE' };
  if (!o.usb) return { ...v, detail: `Firmware ${o.to} is available: plug the cube in to update it.` };
  if (o.required) return { ...v, detail: `TM-ONE can update it to ${o.to}.`, retry: false, update: 'Update the Cube' };
  return { ...v, detail: `Firmware ${o.to} is available.`, update: 'Update the Cube' };
}

function baseLinkView(s) {
  const link = s.link || { state: 'off' };
  if (overBluetooth(s)) {
    if (link.state === 'ready') return { tone: 'ok', short: 'Cube connected', title: 'Connected over Bluetooth', aside: `Firmware ${link.version}` };
    if (link.state === 'incompatible') {
      return link.update === 'app'
        ? { tone: 'warn', short: 'Needs a newer TM-ONE', title: `The cube's firmware ${link.version} needs a newer TM-ONE`, detail: 'Update TM-ONE in General, then try again.', retry: true }
        : { tone: 'warn', short: 'Firmware too old', title: `The cube's firmware ${link.version} is too old`, detail: `Plug it in, then: ${FLASH_IT}`, retry: true };
    }
    return { tone: 'pulse', short: 'Connecting…', title: 'Connecting over Bluetooth…' };
  }
  if (s.cube) {
    if (link.state === 'ready') return { tone: 'ok', short: 'Cube connected', title: 'Connected over USB', detail: wirelessNote(s), aside: `Firmware ${link.version}`, tip: s.cube.path };
    if (link.state === 'no-firmware') return { tone: 'warn', short: 'No TM-ONE firmware', title: 'This board has no TM-ONE firmware', detail: 'Flash it: sh firmware/flash.sh, from the repository.', retry: true };
    if (link.state === 'incompatible') {
      return link.update === 'app'
        ? { tone: 'warn', short: 'Needs a newer TM-ONE', title: `The cube's firmware ${link.version} needs a newer TM-ONE`, detail: 'Update TM-ONE in General, then try again.', retry: true }
        : { tone: 'warn', short: 'Firmware too old', title: `The cube's firmware ${link.version} is too old`, detail: FLASH_IT, retry: true };
    }
    if (link.state === 'error') {
      return { tone: 'warn', short: 'Port unavailable', title: 'The cube\'s port is unavailable', detail: link.message || 'Another program holds it. Close it, then try again.', retry: true };
    }
    return { tone: 'pulse', short: 'Connecting…', title: 'Connecting to the cube…', aside: s.cube.name };
  }
  if (s.paired) return bluetoothView(s.bluetooth || { state: 'off' });
  if (s.usbError) return { tone: 'warn', short: 'USB detection unavailable', title: 'USB detection unavailable', detail: s.usbError };
  return { tone: '', short: 'No cube plugged in', title: 'No cube plugged in', detail: 'Plug it in with a USB-C cable that carries data: some only charge.' };
}

function renderConnection(s) {
  const v = linkView(s);
  $('deviceDot').className = `dot ${v.tone}`;
  $('deviceText').textContent = v.short;
  const box = $('connection');
  if (!changed(box, v)) return;
  box.replaceChildren(el('div', { className: 'row connection', title: v.tip || '' },
    el('span', { className: `dot ${v.tone}` }),
    el('span', { className: 'text' },
      el('span', { className: 'label', textContent: v.title }),
      v.detail ? el('span', { className: 'detail', textContent: v.detail }) : null),
    v.aside ? el('span', { className: 'aside', textContent: v.aside }) : null,
    v.update ? el('button', { type: 'button', className: 'button primary', textContent: v.update, dataset: { updateCube: '' } }) : null,
    v.retry ? el('button', { type: 'button', className: 'button', textContent: 'Try Again', dataset: { retry: '' } }) : null));
}

// ---------------------------------------------------------------- the cube on screen
const flash = { state: null, timer: null };  // a light tried for a few seconds: Try a light, the setup's Show
const SHOW_FOR = 4000;
const SOUND_OF = { waiting: 'chime', done: 'ding' };

/** Paints one cube on screen; only when its light changes, so that the blinking keeps its rhythm. */
function paintCube(ids, bands, global) {
  const box = $(ids.bands);
  if (!changed(box, [bands, global])) return;
  box.replaceChildren(...bands.map((st) => el('div', { className: `band s-${st}` })));
  if (ids.halo) $(ids.halo).className = `halo s-${global}`;
  if (ids.cube) $(ids.cube).setAttribute('aria-label', `Cube: ${LOOKS[global].toLowerCase()}`);
}

/** A tag on the cube on screen: how the real one is reached, once it answers. */
function renderVia(s) {
  const badge = $('heroVia');
  const via = cubeReady(s) ? (overBluetooth(s) ? 'bluetooth' : 'usb') : null;
  if (!changed(badge, via)) return;
  badge.hidden = !via;
  if (!via) return;
  const name = via === 'bluetooth' ? 'Bluetooth' : 'USB';
  badge.title = `Connected over ${name}`;
  badge.replaceChildren(icon(ICONS[via]), name);
}

/** Shows the link to another section, or nothing. */
function linkTo(button, target) {
  button.hidden = !target;
  if (!target) return;
  button.dataset.open = target[0];
  button.textContent = target[1];
}

/** Cube: what the cube shows, and why. */
function renderHero(s, display) {
  const sub = $('stateSub');
  delete sub.dataset.since;
  linkTo($('heroLink'), null);
  if (flash.state) {
    $('stateText').textContent = LOOKS[flash.state];
    $('stateDetail').textContent = `A test light, for ${SHOW_FOR / 1000} seconds.`;
    sub.textContent = cubeReady(s) ? 'The cube shows it too.' : '';
    return;
  }
  if (!display) {
    $('stateText').textContent = s.hubError ? 'Not receiving events' : 'Starting…';
    $('stateDetail').textContent = s.hubError || '';
    sub.textContent = '';
    return;
  }
  const tracked = display.sessions.filter((x) => x.tracked);
  const top = [...tracked].sort(byUrgency)[0];
  $('stateText').textContent = LABELS[display.global];
  if (!top || top.state === 'idle') {
    const any = (s.tools || []).some(connected);
    $('stateDetail').textContent = 'No agent is working right now.';
    sub.textContent = tracked.length > 1 ? `${tracked.length} sessions on the cube, all idle.`
      : tracked.length ? 'One session on the cube, idle.'
        : any ? 'Sessions show up here as soon as an agent works.' : 'Connect Claude Code or Codex to follow them.';
    linkTo($('heroLink'), tracked.length ? ['sessions', 'Show all sessions'] : any ? null : ['agents', 'Connect an agent']);
    return;
  }
  const who = agentName(top.agent);
  const where = top.project ? ` in ${top.project}` : '';
  $('stateDetail').textContent = {
    thinking: `${who} is working${where}.`,
    waiting: `${who} needs you${where}.`,
    done: `${who} has finished${where}: your turn.`,
  }[top.state];
  const active = tracked.filter((x) => x.state !== 'idle').length;
  const others = tracked.length - 1;
  const rest = display.mode === 'bands' && active > 1 ? ` ${active} agents on the cube, one band each, in order of arrival.`
    : others > 1 ? ` ${others} other sessions on the cube.`
      : others ? ' One other session on the cube.' : '';
  since(sub, top.since, { thinking: 'Working for {t}.', waiting: 'Waiting for {t}.', done: 'Finished {t} ago.' }[top.state] + rest);
  linkTo($('heroLink'), ['sessions', 'Show all sessions']);
}

// ---------------------------------------------------------------- Sessions
/** The agent and project shared by more than one session: their rows also show the session's id. */
function twins(sessions) {
  const count = new Map();
  for (const x of sessions) count.set(`${x.agent}|${x.project}`, (count.get(`${x.agent}|${x.project}`) || 0) + 1);
  return new Set([...count].filter(([, n]) => n > 1).map(([k]) => k));
}

function sessionRow(x, same) {
  const name = x.project || agentName(x.agent);
  const where = [agentName(x.agent), x.origin === 'app' ? 'desktop app' : null].filter(Boolean).join(', ');
  const id = x.key.split(':').slice(1).join(':').slice(0, 6);
  const time = el('span', { className: 'sub' });
  since(time, x.since);
  // A project is the session's folder: its name ends with a slash, as a folder does in a terminal.
  // A session without one (an app's scratch folder, for instance) shows its agent's name, without a slash.
  const label = x.project
    ? el('span', { className: 'label name', title: x.cwd }, x.project, el('span', { className: 'slash', textContent: '/' }))
    : el('span', { className: 'label name', textContent: name });
  return el('div', { className: `row session${x.tracked ? '' : ' off'}`, dataset: { key: x.key } },
    el('span', { className: `mark m-${x.state}`, 'aria-hidden': 'true' }),
    el('span', { className: 'text' },
      label,
      el('span', { className: 'sub', textContent: same.has(`${x.agent}|${x.project}`) ? `${where} · ${id}` : where })),
    el('span', { className: 'when' }, el('span', { className: 'label', textContent: LABELS[x.state] }), time),
    // Its menu ignores the whole project: a session without one has none.
    x.project
      ? el('button', { type: 'button', className: 'icon-button', title: 'More', 'aria-label': `More for ${name}`, dataset: { menu: x.key } }, icon(ICONS.more))
      : el('span', { className: 'icon-spacer' }),
    el('button', {
      type: 'button', className: 'switch', role: 'switch',
      'aria-checked': String(x.tracked), 'aria-label': `Follow ${name} on the cube`, dataset: { track: x.key },
    }, el('span', { className: 'knob' })));
}

function group(title, rows) {
  const id = `h-${title.toLowerCase().replace(/\W+/g, '-')}`;
  return el('section', { className: 'group-section', 'aria-labelledby': id },
    el('h3', { id, textContent: title }),
    el('div', { className: 'group' }, ...rows));
}

function emptyBox(title, text, target) {
  return el('div', { className: 'group empty' },
    el('span', { className: 'label strong', textContent: title }),
    text ? el('span', { className: 'sub', textContent: text }) : null,
    target ? el('button', { type: 'button', className: 'link', textContent: target[1], dataset: { open: target[0] } }) : null);
}

function renderSessions(s, display) {
  const body = $('sessionsBody');
  const any = (s.tools || []).some(connected);
  if (!changed(body, [display && display.sessions, s.hubError, any])) return;
  // The switch or menu that had the focus keeps it, once its row is drawn again.
  const a = document.activeElement;
  const keep = a && body.contains(a) && (a.dataset.track ? `[data-track="${CSS.escape(a.dataset.track)}"]`
    : a.dataset.menu ? `[data-menu="${CSS.escape(a.dataset.menu)}"]` : null);
  if (!display) {
    body.replaceChildren(emptyBox(s.hubError ? 'Not receiving events' : 'Starting…', s.hubError || ''));
  } else if (!display.sessions.length) {
    body.replaceChildren(emptyBox('No sessions yet',
      any ? 'They show up here as soon as an agent works.' : 'Connect Claude Code or Codex, then ask it something.',
      any ? null : ['agents', 'Connect an agent']));
  } else {
    const same = twins(display.sessions);
    const followed = display.sessions.filter((x) => x.tracked).sort(byUrgency);
    const others = display.sessions.filter((x) => !x.tracked);
    body.replaceChildren(...[
      followed.length
        ? group('On the cube', followed.map((x) => sessionRow(x, same)))
        : group('On the cube', [el('div', { className: 'row' }, el('span', { className: 'sub', textContent: 'None: every session is switched off.' }))]),
      others.length ? group('Not followed', others.map((x) => sessionRow(x, same))) : null,
      el('p', { className: 'footnote', textContent: 'A session shows up as soon as its agent works, and leaves after an hour of silence. Switch one off to keep it off the cube; its menu ignores its whole project.' }),
    ].filter(Boolean));
  }
  if (keep) { const n = body.querySelector(keep); if (n) n.focus(); }
}

/** Cube, Sessions and the sidebar: everything the display drives. */
function renderHome(s) {
  const display = s.hub ? s.display : null;
  const light = flash.state ? { bands: [flash.state], global: flash.state }
    : display ? { bands: display.bands, global: display.global } : { bands: ['idle'], global: 'idle' };
  paintCube({ bands: 'bands', halo: 'halo', cube: 'cube' }, light.bands, light.global);
  paintCube({ bands: 'miniBands' }, light.bands, light.global);
  $('hero').classList.toggle('offline', !s.hub);
  renderVia(s);
  renderHero(s, display);
  for (const b of document.querySelectorAll('[data-mode]')) {
    b.setAttribute('aria-pressed', String(Boolean(display) && b.dataset.mode === display.mode));
    b.disabled = !display;
  }
  renderSessions(s, display);
  const tracked = display ? display.sessions.filter((x) => x.tracked).length : 0;
  $('sessionsBadge').textContent = tracked ? String(tracked) : '';
  const none = !(s.tools || []).some(connected);
  $('agentsDot').hidden = !none;
  $('agentsLink').setAttribute('aria-label', none ? 'Agents, none connected' : 'Agents');
}

// ---------------------------------------------------------------- Agents
/** What to say about one tool, and which button to offer. */
function describeTool(t, n) {
  const running = n ? `, ${n} running` : '';
  if (!t.installed) return { text: `Not found on ${HERE}`, dot: '' };
  const claude = 'Covers the terminal, VS Code and the Claude desktop app.';
  if (t.hooks) {
    return {
      text: `Connected${running}`, dot: 'ok', action: ['disconnect', 'Disconnect'],
      hint: t.id === 'codex' ? 'Codex runs the hooks once you approve them: /hooks in the CLI, or Settings › Hooks in the app.'
        : t.id === 'claude' ? `${claude} A new session picks up the change.` : '',
    };
  }
  return {
    text: `Not connected${running}`, dot: '', action: ['connect', 'Connect'],
    hint: t.id === 'codex' ? 'Once connected, approve its hooks one time: /hooks in the CLI, or Settings › Hooks in the app.'
      : t.id === 'claude' ? claude : '',
  };
}

function renderTools(container, tools, running) {
  if (!changed(container, [tools, running, busy])) return;
  container.replaceChildren(...tools.map((t) => {
    const d = describeTool(t, running[t.id] || 0);
    const button = d.action && el('button', {
      type: 'button',
      className: d.action[0] === 'connect' ? 'button primary' : 'button',
      textContent: busy === t.id ? '…' : d.action[1],
      disabled: busy !== null,
      dataset: { action: d.action[0], tool: t.id },
      'aria-label': `${d.action[1]} ${t.name}`,
    });
    return el('div', { className: `row tool${t.installed ? '' : ' absent'}` },
      el('span', { className: `tile t-${t.id}` }, icon(ICONS.terminal)),
      el('span', { className: 'text' },
        el('span', { className: 'label name', textContent: t.name }),
        el('span', { className: 'status' }, el('span', { className: `dot ${d.dot}` }), d.text),
        d.hint ? el('span', { className: 'hint', textContent: d.hint }) : null),
      button || null);
  }));
}

// ---------------------------------------------------------------- General
/** Launch at login, in General and in the setup's last step. */
function renderLogin(s) {
  const login = s.login || { packaged: false, on: false };
  const hint = !login.packaged
    ? 'Only in the packaged app, not with npm start.'
    : login.approval
      ? 'Allow TM-ONE in System Settings › General › Login Items.'
      : 'The cube only lights up while TM-ONE runs.';
  for (const b of document.querySelectorAll('[data-login]')) {
    b.setAttribute('aria-checked', String(login.on));
    b.disabled = !login.packaged;
  }
  for (const h of document.querySelectorAll('[data-login-hint]')) h.textContent = hint;
}

let updateCheck = null;  // the last Check for Updates: { busy } | { latest } | { error }

function renderUpdates(s) {
  const packaged = Boolean(s.login && s.login.packaged);
  const checking = Boolean(updateCheck && updateCheck.busy);
  let text = `TM-ONE ${s.version}. Checked at launch, then every 6 hours.`;
  let tone = '';
  if (!packaged) text = `TM-ONE ${s.version}, run from a clone: update it with git pull.`;
  else if (s.update) text = `TM-ONE ${s.update.version} is available. You have ${s.version}.`;
  else if (updateCheck && updateCheck.error) { text = `Could not check for updates: ${updateCheck.error}`; tone = 'error'; }
  else if (updateCheck && updateCheck.latest) text = `TM-ONE ${s.version} is the latest version.`;
  $('updateHint').textContent = text;
  $('updateHint').className = `hint ${tone}`;
  const b = $('checkUpdates');
  b.textContent = checking ? 'Checking…' : s.update ? `Download ${s.update.version}` : 'Check for Updates';
  b.className = s.update ? 'button primary' : 'button';
  b.disabled = !packaged || checking;
  $('updateCard').hidden = !s.update;
  $('updateText').textContent = s.update ? `TM-ONE ${s.update.version}: download it, quit TM-ONE, then drag the new one to Applications.` : '';
}

async function checkUpdates() {
  if (!current) return;
  if (current.update) { tm.openUpdate(); return; }
  updateCheck = { busy: true };
  renderUpdates(current);
  const r = await tm.checkUpdates();
  updateCheck = r.error ? { error: r.error } : r.update ? null : { latest: true };
  render(await tm.status());
}

function renderHub(s) {
  $('hubDot').className = `dot ${s.hub ? 'ok' : s.hubError ? 'warn' : ''}`;
  $('hubText').textContent = s.hub
    ? `Receiving the agents' events on localhost:4747. Version ${s.version}.`
    : s.hubError ? `Not receiving events: ${s.hubError}` : 'Starting…';
}

// ---------------------------------------------------------------- setup
// The first run: plug the cube in, connect the agents, try it, settings. The app also opens it,
// on the cube step alone, the first time a cube answers after a setup done without one.
const STEPS = ['plug', 'agents', 'try', 'finish'];
const BACK = { agents: 'plug', try: 'agents', finish: 'try' };
const setup = {
  open: false,
  only: false,        // the cube step alone
  step: 'plug',
  answer: null,       // 'no' once the user says the cube isn't lit
  seen: new Set(),    // states seen from real agents during "Try it"
  sent: null,         // the last light asked of the cube
};

function openSetup(kind) {
  setup.open = true;
  setup.only = kind === 'cube';
  $('home').hidden = true;
  $('setup').hidden = false;
  go('plug');
}

function closeSetup() {
  setup.open = false;
  clearFlash();
  syncPreview();
  $('setup').hidden = true;
  $('home').hidden = false;
  if (current) renderHome(current);
}

function go(step) {
  setup.step = step;
  if (step === 'plug') setup.answer = null;
  if (step === 'try') setup.seen = new Set();
  clearFlash();
  renderSetup();
  const title = document.querySelector(`.step[data-step="${step}"] .step-title`);
  if (title) title.focus();
}

/** Saves the setup's progress, then leaves it or moves on. */
async function save(patch, next) {
  await tm.saveSetup(patch);
  if (next) go(next); else closeSetup();
}

/** The light the window puts on the cube, over the agents. null gives it back to them. */
function wantedPreview() {
  if (flash.state) return flash.state;
  if (setup.open && setup.step === 'plug' && cubeReady(current)) return 'done';
  return null;
}

function syncPreview(sound) {
  const want = wantedPreview();
  if (want === setup.sent && !sound) return;
  setup.sent = want;
  tm.preview(want, Boolean(sound));
}

/** Shows a light for a few seconds, on screen, on the cube and in the menu bar, with its sound. */
function flashLight(state) {
  clearTimeout(flash.timer);
  flash.state = state;
  syncPreview(true);
  play(SOUND_OF[state]);
  showProgress(state);
  flash.timer = setTimeout(() => { flash.state = null; showProgress(null); syncPreview(); repaint(); }, SHOW_FOR);
  repaint();
}

function clearFlash() {
  clearTimeout(flash.timer);
  flash.state = null;
  showProgress(null);
}

/** The bars that fill while a light is tried, and the button that asked for it. null stops them. */
let progress = [];
function showProgress(state) {
  for (const a of progress) a.cancel();
  progress = [];
  for (const b of document.querySelectorAll('[data-show], [data-act="show"]')) {
    b.classList.toggle('testing', Boolean(state) && (b.dataset.show || b.dataset.state) === state);
  }
  for (const bar of document.querySelectorAll('.light-progress')) {
    bar.classList.toggle('running', Boolean(state));
    if (!state) continue;
    const fill = bar.firstElementChild;
    fill.style.background = `var(--${state})`;
    progress.push(fill.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: SHOW_FOR, easing: 'linear', fill: 'forwards' }));
  }
}

function repaint() {
  if (!current) return;
  renderHome(current);
  if (setup.open) renderSetup();
}

/** The plug step, from the cube's status. */
function plugView(s) {
  const link = s.link || { state: 'off' };
  const name = s.cube && s.cube.name;
  const without = setup.only ? [] : [['skip-cube', 'Continue without the cube']];
  const flashIt = () => el('span', {}, 'Quit TM-ONE from the menu bar, run ', el('code', { textContent: 'sh firmware/flash.sh' }), ' from the repository, then open TM-ONE again: the setup picks up here.');
  const f = s.flash;
  const o = s.offer;
  if (f && f.state === 'flashing') {
    return { dot: 'pulse', text: `Updating the cube to ${f.to}… ${percent(f.progress)}`, note: 'Keep it plugged in: it restarts on its own, then this step goes on.', actions: [] };
  }
  if (f && f.state === 'failed') {
    return { dot: 'warn', text: `The update to ${f.to} failed`, help: [f.message, flashIt()], actions: [['update-cube', 'Try Again', true], ...without] };
  }
  if (cubeReady(s)) {
    const text = `Cube connected${overBluetooth(s) ? ' over Bluetooth' : ''}, firmware ${link.version}`;
    if (setup.answer === 'no') {
      return {
        dot: 'ok', text,
        help: [
          'Look at the small orange LED on the board.',
          'Lit: the board works but the matrix doesn\'t. Check its wiring and signal level, in firmware/README.md ("Wiring").',
          'Off as well: unplug the cube, plug it back in, then check again.',
        ],
        actions: [['check', 'Check Again', true], ['cube-anyway', 'Continue anyway']],
      };
    }
    return {
      dot: 'ok', text,
      question: 'Is your cube glowing solid green?',
      note: 'TM-ONE lights it to check the whole chain: cable, firmware and LEDs.',
      actions: [['yes', 'Yes, It\'s Green', true], ['no', 'No']],
    };
  }
  if (s.cube && link.state === 'no-firmware') {
    if (o && o.action === 'install') {
      return {
        dot: 'warn', text: `${name}: no TM-ONE firmware`,
        help: ['This board didn\'t answer like a TM-ONE.', 'If it is your cube\'s board, TM-ONE can install its firmware. It replaces what the board runs now.'],
        actions: [['update-cube', 'Install TM-ONE', true], ['retry', 'Try Again'], ...without],
      };
    }
    return {
      dot: 'warn', text: `${name}: no TM-ONE firmware`,
      help: ['This board didn\'t answer like a TM-ONE.', flashIt()],
      actions: [['retry', 'Try Again', true], ...without],
    };
  }
  if (s.cube && link.state === 'incompatible' && o && o.usb) {
    return {
      dot: 'warn', text: `${name}: firmware ${link.version} too old`,
      help: ['The cube speaks an older protocol than this app.', `TM-ONE can update it to ${o.to}.`],
      actions: [['update-cube', 'Update the Cube', true], ...without],
    };
  }
  if (s.cube && link.state === 'incompatible') {
    const newer = link.update === 'app';
    return {
      dot: 'warn', text: `${name}: firmware ${link.version} ${newer ? 'needs a newer TM-ONE' : 'too old'}`,
      help: newer
        ? ['The cube speaks a newer protocol than this app.', 'Update TM-ONE (Not Now, then General › Check for Updates), then try again.']
        : ['The cube speaks an older protocol than this app.', flashIt()],
      actions: [['retry', 'Try Again', true], ...without],
    };
  }
  if (s.cube && link.state === 'error') {
    return {
      dot: 'warn', text: `${name}: port unavailable`,
      help: ['Another program holds the cube (a serial monitor, the Arduino IDE, esptool). Close it, then try again.', link.message],
      actions: [['retry', 'Try Again', true], ...without],
    };
  }
  if (s.cube) return { dot: 'pulse', text: `Cube found on ${name}. Saying hello…`, actions: without };
  if (s.usbError) return { dot: 'warn', text: 'USB detection unavailable', help: [s.usbError], actions: without };
  if (s.paired) {
    return {
      dot: 'pulse', text: 'Looking for the cube…',
      note: 'Plug it in, or put it within reach: it is paired with this computer over Bluetooth.',
      actions: without,
    };
  }
  return {
    dot: 'pulse', text: 'Looking for the cube…',
    note: 'Use a USB-C cable that carries data: some only charge. No cube yet? Carry on: this step comes back when you plug it in.',
    actions: without,
  };
}

function renderPlug(s) {
  const body = $('plugBody');
  if (!changed(body, [cubeReady(s), s.link, s.cube && s.cube.name, s.via, s.paired, s.usbError, s.offer, s.flash, setup.answer, setup.only])) return null;
  const v = plugView(s);
  $('plugTitle').textContent = cubeReady(s) ? 'Your cube is connected' : 'Plug in your cube';
  body.replaceChildren(...[
    el('div', { className: 'status-card' }, el('span', { className: `dot ${v.dot}` }), el('span', { textContent: v.text })),
    v.question ? el('p', { className: 'question', textContent: v.question }) : null,
    v.note ? el('p', { className: 'note', textContent: v.note }) : null,
    v.help ? el('div', { className: 'help' }, ...v.help.filter(Boolean).map((h) => el('p', {}, h))) : null,
    el('div', { className: 'actions' }, ...v.actions.map(([act, label, primary]) => el('button', {
      type: 'button',
      className: primary ? 'button primary large' : act === 'no' ? 'button large' : 'link',
      textContent: label,
      dataset: { act },
    }))),
  ].filter(Boolean));
  return null;
}

function renderAgentsStep(s) {
  const tools = s.tools || [];
  renderTools($('setupTools'), tools, s.running || {});
  $('agentsNote').hidden = tools.some((t) => t.installed);
  return tools.some(connected) ? { label: 'Next', primary: true, go: 'try' } : { label: 'Skip for Now', go: 'try' };
}

function renderTry(s) {
  for (const li of $('tryList').children) {
    const seen = setup.seen.has(li.dataset.state);
    li.classList.toggle('seen', seen);
    li.querySelector('.check').setAttribute('aria-label', seen ? 'Seen' : 'Not seen yet');
  }
  const works = setup.seen.has('thinking') && setup.seen.has('done');
  const any = (s.tools || []).some(connected);
  $('tryResult').textContent = works
    ? 'It works: your cube follows your agents.'
    : any ? 'Waiting for an agent… Show lights each colour on its own.' : 'No agent is connected: go back a step, or press Show to see each light.';
  $('tryResult').classList.toggle('ok', works);
  return works ? { label: 'Next', primary: true, go: 'finish' } : { label: 'Skip', go: 'finish' };
}

function renderFinish(s) {
  renderLogin(s);
  return { label: 'Done', primary: true, act: 'done' };
}

/** The setup's cube: the light the setup asks for, otherwise the agents, like the home one. */
function renderSetupCube(s) {
  const preview = wantedPreview();
  const d = s.hub ? s.display : null;
  const global = preview || (d ? d.global : 'idle');
  paintCube({ bands: 'setupBands', halo: 'setupHalo', cube: 'setupCube' }, preview ? [preview] : d ? d.bands : ['idle'], global);
  $('setupState').textContent = LOOKS[global];
  $('setupDetail').textContent = preview && !flash.state ? 'A test light, to check your cube.' : MEANINGS[global];
}

const RENDER_STEP = { plug: renderPlug, agents: renderAgentsStep, try: renderTry, finish: renderFinish };

function renderSetup() {
  const s = current;
  if (!setup.open || !s) return;
  const at = STEPS.indexOf(setup.step);
  $('setupProgress').hidden = setup.only;
  for (const li of $('setupProgress').children) {
    const i = STEPS.indexOf(li.dataset.step);
    li.classList.toggle('past', i < at);
    if (i === at) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  }
  $('setupSkip').textContent = setup.only ? 'Not Now' : 'Skip Setup';
  for (const d of document.querySelectorAll('.step[data-step]')) d.hidden = d.dataset.step !== setup.step;
  const next = RENDER_STEP[setup.step](s);
  $('setupFooter').hidden = !next || setup.only;
  if (next) {
    const b = $('setupNext');
    b.textContent = next.label;
    b.className = `button large${next.primary ? ' primary' : ''}`;
    if (next.go) { b.dataset.go = next.go; delete b.dataset.act; } else { b.dataset.act = next.act; delete b.dataset.go; }
    $('setupBack').dataset.go = BACK[setup.step];
  }
  syncPreview();
  renderSetupCube(s);
}

/** "Try it" ticks a light once a real agent (not a test signal) has shown it. */
function trackSeen(s) {
  if (setup.step !== 'try' || !s.display) return;
  for (const x of s.display.sessions) if (x.tracked && x.agent !== 'test') setup.seen.add(x.state);
}

// ---------------------------------------------------------------- render
function render(s) {
  if (!s) return;
  current = s;
  renderConnection(s);
  renderHome(s);
  renderTools($('tools'), s.tools || [], s.running || {});
  $('toolsNote').hidden = (s.tools || []).some((t) => t.installed);
  renderLogin(s);
  renderUpdates(s);
  renderHub(s);
  const pending = s.setup && s.setup.pending;
  if (!setup.open && pending) openSetup(pending);
  else if (setup.open && setup.only && pending !== 'cube') closeSetup();  // unplugged, or confirmed
  if (setup.open) {
    trackSeen(s);
    renderSetup();
  }
  syncPreview();
}

// ---------------------------------------------------------------- sound (Web Audio, off by default)
let audio = null;
let soundOn = false;
function note(freq, start, duration, volume) {
  const o = audio.createOscillator();
  const g = audio.createGain();
  o.type = 'sine';
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, audio.currentTime + start);
  g.gain.linearRampToValueAtTime(volume, audio.currentTime + start + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + start + duration);
  o.connect(g).connect(audio.destination);
  o.start(audio.currentTime + start);
  o.stop(audio.currentTime + start + duration + 0.05);
}
function play(type) {
  if (!soundOn || !type) return;
  if (!audio) audio = new AudioContext();
  if (audio.state === 'suspended') audio.resume();
  if (type === 'chime') { note(1046.5, 0, 0.6, 0.25); note(784, 0.18, 0.9, 0.22); } else { note(1318.5, 0, 0.35, 0.12); }
}
function setSound(on, preview) {
  soundOn = on;
  for (const b of document.querySelectorAll('[data-sound]')) b.setAttribute('aria-checked', String(on));
  try { localStorage.setItem('tm-one-sound', on ? 'on' : 'off'); } catch { /* not saved */ }
  if (on && preview) play('ding');
}
try {
  setSound(localStorage.getItem('tm-one-sound') === 'on', false);
} catch { /* defaults */ }

// ---------------------------------------------------------------- actions
function showMessage(box, text, error) {
  box.querySelector('pre').textContent = text;
  box.className = `message${error ? ' error' : ''}`;
  box.hidden = false;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-dismiss]');
  if (b) b.closest('.message').hidden = true;
});

/** Connect and Disconnect, in Agents and in the setup. */
async function toolClick(e, box) {
  const b = e.target.closest('button[data-action]');
  if (!b || busy) return;
  busy = b.dataset.tool;
  render(await tm.status());
  try {
    const r = await tm[b.dataset.action](b.dataset.tool);
    showMessage(box, r.message, !r.ok);
  } catch (err) {
    showMessage(box, String((err && err.message) || err), true);
  } finally {
    busy = null;
    render(await tm.status());
  }
}
$('tools').addEventListener('click', (e) => toolClick(e, $('message')));
$('setupTools').addEventListener('click', (e) => toolClick(e, $('setupMessage')));

// Every setting returns the new display: show it right away, the live stream follows.
async function act(promise) {
  const display = await promise;
  if (display && current) render({ ...current, display });
}

/** A switch answers on the click, before the app confirms. */
function flip(b) {
  const on = b.getAttribute('aria-checked') !== 'true';
  b.setAttribute('aria-checked', String(on));
  return on;
}

$('home').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.mode) act(tm.setMode(b.dataset.mode));
  if ('sound' in b.dataset) setSound(!soundOn, true);
  if ('login' in b.dataset) tm.setLogin(flip(b));
  if (b.dataset.show) flashLight(b.dataset.show);
  if (b.dataset.open) show(b.dataset.open, true);
  if ('retry' in b.dataset) tm.retryLink();
  if ('updateCube' in b.dataset) tm.updateCube();
  if (b.dataset.track) act(tm.track(b.dataset.track, flip(b)));
  if (b.dataset.menu) tm.sessionMenu(b.dataset.menu);
});
// A right click on a session opens its menu too.
$('sessionsBody').addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.session');
  if (!row) return;
  e.preventDefault();
  tm.sessionMenu(row.dataset.key);
});

$('copyCurl').addEventListener('click', async () => {
  const b = $('copyCurl');
  let copied = false;
  try {
    await navigator.clipboard.writeText($('curl').textContent);
    copied = true;
  } catch {
    const range = document.createRange();
    range.selectNodeContents($('curl'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    copied = document.execCommand('copy');
    if (copied) getSelection().removeAllRanges();
  }
  b.textContent = copied ? 'Copied' : 'Press ⌘C';
  setTimeout(() => { b.textContent = 'Copy'; }, 1500);
});

$('setup').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.go) go(b.dataset.go);
  if (b.dataset.mode) act(tm.setMode(b.dataset.mode));
  if ('sound' in b.dataset) setSound(!soundOn, true);
  if ('login' in b.dataset) tm.setLogin(flip(b));
  switch (b.dataset.act) {
    case 'yes':
    case 'cube-anyway': save({ cube: true }, setup.only ? null : 'agents'); break;
    case 'no': setup.answer = 'no'; renderSetup(); break;
    case 'check': setup.answer = null; renderSetup(); break;
    case 'skip-cube': go('agents'); break;
    case 'retry': tm.retryLink(); break;
    case 'update-cube': tm.updateCube(); break;
    case 'show': flashLight(b.dataset.state); break;
    case 'done': save({ done: true }); break;
    // Skipped with a cube plugged in: don't ask about that cube again.
    case 'skip': save(setup.only || cubeReady(current) ? { done: true, cube: true } : { done: true }); break;
    default: break;
  }
});
$('checkUpdates').addEventListener('click', checkUpdates);
$('updateDownload').addEventListener('click', () => tm.openUpdate());
$('runSetup').addEventListener('click', () => openSetup('all'));
$('uninstall').addEventListener('click', () => tm.uninstall());
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === ',' && !setup.open) { e.preventDefault(); show('general', true); }
});

$('h-here').textContent = `On ${HERE}`;
tm.onSound(play);
// Menu bar › Settings…: General, unless a setup still has to be done (its last step has the settings).
tm.onOpenSettings(() => {
  if (setup.open && !(current && current.setup && current.setup.pending)) closeSetup();
  if (setup.open) return;
  show('general', true);
});

tm.onStatus(render);
tm.status().then(render);
