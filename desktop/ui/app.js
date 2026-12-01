'use strict';
const $ = (id) => document.getElementById(id);
let busy = null;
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

/** Rebuilds `node` only when `key` changed: otherwise a button would lose focus at every status. */
function changed(node, key) {
  const json = JSON.stringify(key);
  if (node.dataset.key === json) return false;
  node.dataset.key = json;
  return true;
}

/** What to say about one tool, and which button to offer. */
function describeTool(t) {
  if (!t.installed) return { text: 'Not found on this computer', dot: '' };
  if (t.hooks) {
    return {
      text: 'Connected', dot: 'ok', action: ['disconnect', 'Disconnect'],
      hint: t.id === 'codex' ? 'Codex runs the hooks once you approve them: /hooks in the CLI, Settings › Hooks in the app.' : 'Open a new session for the change to apply.',
    };
  }
  return { text: 'Not connected', dot: '', action: ['connect', 'Connect'] };
}

const connected = (t) => t.hooks;

function renderTools(container, tools, running) {
  if (!changed(container, [tools, running, busy])) return;
  const rows = tools.map((t) => {
    const d = describeTool(t);
    const n = running[t.id] || 0;
    const button = d.action && el('button', {
      type: 'button',
      className: d.action[0] === 'connect' ? 'button' : 'button secondary',
      textContent: busy === t.id ? '…' : d.action[1],
      disabled: busy !== null,
      dataset: { action: d.action[0], tool: t.id },
      'aria-label': `${d.action[1]} ${t.name}`,
    });
    return el('div', { className: `tool${t.installed ? '' : ' absent'}` },
      el('div', { className: 'name', textContent: t.name }),
      el('div', { className: 'state' }, el('span', { className: `dot ${d.dot}` }), d.text),
      el('div', { className: 'running', textContent: t.installed ? (n ? `${n} running` : 'Not running') : '' }),
      button || el('span'),
      d.hint ? el('div', { className: 'hint', textContent: d.hint }) : null);
  });
  container.replaceChildren(...rows);
}

/** The cube pill: [dot class, text, tooltip]. */
function cubeStatus(s) {
  const link = s.link || { state: 'off' };
  if (s.cube) {
    if (link.state === 'ready') return ['ok', `CUBE CONNECTED · FIRMWARE ${link.version}`, s.cube.path];
    if (link.state === 'no-firmware') return ['warn', 'BOARD PLUGGED IN · NO TM-ONE FIRMWARE', 'The board did not answer. Flash it: sh firmware/flash.sh'];
    if (link.state === 'incompatible') {
      return link.update === 'app'
        ? ['warn', `CUBE FIRMWARE ${link.version} · NEEDS A NEWER TM-ONE`, 'The cube speaks a newer protocol than this app. Update TM-ONE: Check for updates, at the bottom of this window.']
        : ['warn', `CUBE FIRMWARE ${link.version} TOO OLD`, 'The cube speaks an older protocol than this app. Flash it again: sh firmware/flash.sh'];
    }
    if (link.state === 'error') return ['warn', 'CUBE PLUGGED IN · PORT UNAVAILABLE', link.message || ''];
    return ['', `CUBE PLUGGED IN · ${s.cube.name} · CONNECTING…`, s.cube.path];
  }
  if (s.usbError) return ['warn', 'USB DETECTION UNAVAILABLE', s.usbError];
  return ['', 'NO CUBE PLUGGED IN', ''];
}

function renderCube(s) {
  const [dot, text, title] = cubeStatus(s);
  $('cubeDot').className = `dot ${dot}`;
  $('cubeText').textContent = text;
  $('cubeText').title = title;
  $('retryLink').hidden = !(s.cube && s.link && ['no-firmware', 'incompatible', 'error'].includes(s.link.state));
  $('update').hidden = !s.update;
  $('update').textContent = s.update ? `Download TM-ONE ${s.update.version}` : '';
}

const cubeReady = (s) => Boolean(s && s.cube && s.link && s.link.state === 'ready');

// ---------------------------------------------------------------- the cube
const LABELS = { idle: 'Idle', thinking: 'Thinking', waiting: 'Waiting', done: 'Done' };
const LOOKS = { idle: 'Off', thinking: 'Breathing blue', waiting: 'Blinking amber', done: 'Solid green' };
const DETAILS = {
  idle: 'No active agent.',
  thinking: 'An agent is working. Nothing to do.',
  waiting: 'An agent needs you.',
  done: 'An agent has finished: your turn.',
};
const HOME_CUBE = { bands: 'bands', halo: 'halo', cube: 'cube' };
const SETUP_CUBE = { bands: 'setupBands', halo: 'setupHalo', cube: 'setupCube' };
let lastDisplay = '';

/** Paints one of the two cubes on screen. */
function paintCube(ids, bands, global) {
  $(ids.bands).replaceChildren(...bands.map((st) => el('div', { className: `band s-${st}` })));
  $(ids.halo).className = `halo s-${global}`;
  $(ids.cube).setAttribute('aria-label', `Cube: ${LABELS[global]}`);
}

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.round(m / 60)} h`;
}

function sessionRow(s) {
  const id = s.key.split(':').slice(1).join(':').slice(0, 6);
  const origin = s.origin === 'app' && el('div', { className: 'origin', textContent: 'Desktop app' });
  const rule = s.cwd && el('button', {
    type: 'button', className: 'link',
    textContent: s.tracked ? 'Always ignore this project' : 'Track this project',
    dataset: { cwd: s.cwd, ignore: String(s.tracked) },
  });
  return el('tr', { className: s.tracked ? '' : 'ignored' },
    el('td', {}, el('input', { type: 'checkbox', checked: s.tracked, dataset: { key: s.key }, 'aria-label': `Track ${s.project || s.key}` })),
    el('td', { title: s.cwd || '', textContent: s.project || '—' }),
    el('td', { className: 'small' },
      el('div', { className: 'mono' }, s.agent, el('span', { className: 'muted', textContent: ` · ${id}` })),
      origin || null),
    el('td', {}, el('span', { className: `badge b-${s.state}`, textContent: LABELS[s.state] })),
    el('td', { className: 'mono small', textContent: ago(s.since), dataset: { since: String(s.since) } }),
    el('td', {}, rule || null));
}

function renderDisplay(display, up, error) {
  $('cubeView').classList.toggle('offline', !up);
  if (!up) {
    $('stateText').textContent = error ? 'Not receiving events' : 'Starting…';
    $('stateDetail').textContent = error || '';
    lastDisplay = '';
    return;
  }
  if (!display) return;
  const json = JSON.stringify(display);
  if (json === lastDisplay) return;  // don't rebuild the table (and lose focus) for nothing
  lastDisplay = json;

  paintCube(HOME_CUBE, display.bands, display.global);
  $('stateText').textContent = LABELS[display.global];
  const active = display.sessions.filter((s) => s.tracked && s.state !== 'idle').length;
  $('stateDetail').textContent = display.mode === 'bands' && active > 1
    ? `${active} active agents, one band each (left → right, in order of arrival).`
    : DETAILS[display.global];
  for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === display.mode));

  $('sessions').replaceChildren(...(display.sessions.length
    ? display.sessions.map(sessionRow)
    : [el('tr', {}, el('td', { colSpan: 6, className: 'empty', textContent: 'No sessions yet. Connect Claude Code or Codex above, then write to it.' }))]));
}
setInterval(() => { for (const td of document.querySelectorAll('[data-since]')) td.textContent = ago(Number(td.dataset.since)); }, 1000);

// ---------------------------------------------------------------- setup
// The first run: plug the cube in, connect the agents, try it, settings. The app also opens it,
// on the cube step alone, the first time a cube answers after a setup done without one.
const STEPS = ['plug', 'agents', 'try', 'finish'];
const SHOW_FOR = 4000;
const SOUND_OF = { waiting: 'chime', done: 'ding' };
const setup = {
  open: false,
  only: false,        // the cube step alone
  step: 'plug',
  answer: null,       // 'no' once the user says the cube isn't lit
  seen: new Set(),    // states seen from real agents during "Try it"
  flash: null,        // a state shown for a few seconds by a Show button
  flashTimer: null,
  sent: null,         // the last light asked of the cube
  cubeKey: '',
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
  await window.tmOne.saveSetup(patch);
  if (next) go(next); else closeSetup();
}

/** The light the setup puts on the cube, over the agents. null gives it back to them. */
function wantedPreview() {
  if (!setup.open) return null;
  if (setup.flash) return setup.flash;
  if (setup.step === 'plug' && cubeReady(current)) return 'done';
  return null;
}

function syncPreview(sound) {
  const want = wantedPreview();
  if (want === setup.sent && !sound) return;
  setup.sent = want;
  window.tmOne.preview(want, Boolean(sound));
}

function flash(state) {
  clearTimeout(setup.flashTimer);
  setup.flash = state;
  syncPreview(true);
  play(SOUND_OF[state]);
  setup.flashTimer = setTimeout(() => { setup.flash = null; renderSetup(); }, SHOW_FOR);
  renderSetup();
}

function clearFlash() {
  clearTimeout(setup.flashTimer);
  setup.flash = null;
}

/** The plug step, from the cube's status. */
function plugView(s) {
  const link = s.link || { state: 'off' };
  const name = s.cube && s.cube.name;
  const without = setup.only ? [] : [['skip-cube', 'Continue without the cube']];
  if (cubeReady(s)) {
    const text = `Cube connected · firmware ${link.version}`;
    if (setup.answer === 'no') {
      return {
        dot: 'ok', text,
        help: [
          'Look at the small orange LED on the board.',
          'Lit: the board works but the matrix doesn\'t. Check its wiring and signal level, in firmware/README.md ("Wiring").',
          'Off as well: unplug the cube, plug it back in, then check again.',
        ],
        actions: [['check', 'Check again', true], ['cube-anyway', 'Continue anyway']],
      };
    }
    return {
      dot: 'ok', text,
      question: 'Is your cube glowing solid green?',
      note: 'The app lights it to check the whole chain: cable, firmware and LEDs.',
      actions: [['yes', 'Yes, it\'s green', true], ['no', 'No']],
    };
  }
  if (s.cube && link.state === 'no-firmware') {
    return {
      dot: 'warn', text: `${name} · no TM-ONE firmware`,
      help: [
        'This board didn\'t answer like a TM-ONE.',
        el('span', {}, 'Quit TM-ONE from the menu bar, run ', el('code', { textContent: 'sh firmware/flash.sh' }), ' from the repository, then open TM-ONE again: the setup picks up here.'),
      ],
      actions: [['retry', 'Try again', true], ...without],
    };
  }
  if (s.cube && link.state === 'incompatible') {
    const newer = link.update === 'app';
    return {
      dot: 'warn', text: `${name} · firmware ${link.version} ${newer ? 'needs a newer TM-ONE' : 'too old'}`,
      help: newer
        ? ['The cube speaks a newer protocol than this app.', 'Update TM-ONE (Not now, then Check for updates at the bottom of the window), then try again.']
        : [
          'The cube speaks an older protocol than this app.',
          el('span', {}, 'Quit TM-ONE from the menu bar, run ', el('code', { textContent: 'sh firmware/flash.sh' }), ' from the repository, then open TM-ONE again: the setup picks up here.'),
        ],
      actions: [['retry', 'Try again', true], ...without],
    };
  }
  if (s.cube && link.state === 'error') {
    return {
      dot: 'warn', text: `${name} · port unavailable`,
      help: ['Another program holds the cube (a serial monitor, the Arduino IDE, esptool). Close it, then try again.', link.message],
      actions: [['retry', 'Try again', true], ...without],
    };
  }
  if (s.cube) return { dot: 'pulse', text: `Cube found on ${name}. Saying hello…`, actions: without };
  if (s.usbError) return { dot: 'warn', text: 'USB detection unavailable', help: [s.usbError], actions: without };
  return {
    dot: 'pulse', text: 'Looking for the cube…',
    note: 'Use a USB-C cable that carries data: some only charge. No cube yet? Carry on: this step comes back when you plug it in.',
    actions: without,
  };
}

function renderPlug(s) {
  const body = $('plugBody');
  if (!changed(body, [cubeReady(s), s.link, s.cube && s.cube.name, s.usbError, setup.answer, setup.only])) return;
  const v = plugView(s);
  $('plugTitle').textContent = cubeReady(s) ? 'Your cube is connected' : 'Plug in your cube';
  body.replaceChildren(...[
    el('div', { className: 'status-line' }, el('span', { className: `dot ${v.dot}` }), el('span', { textContent: v.text })),
    v.question ? el('p', { className: 'question', textContent: v.question }) : null,
    v.note ? el('p', { className: 'note', textContent: v.note }) : null,
    v.help ? el('div', { className: 'help' }, ...v.help.filter(Boolean).map((h) => el('p', {}, h))) : null,
    el('div', { className: 'actions' }, ...v.actions.map(([act, label, primary]) => el('button', {
      type: 'button',
      className: primary ? 'button' : act === 'no' || act === 'check' ? 'button secondary' : 'link',
      textContent: label,
      dataset: { act },
    }))),
  ].filter(Boolean));
}

function renderAgentsStep(s) {
  const tools = s.tools || [];
  renderTools($('setupTools'), tools, s.running || {});
  const any = tools.some(connected);
  $('agentsNote').hidden = tools.some((t) => t.installed);
  $('agentsNext').textContent = any ? 'Next' : 'Skip for now';
  $('agentsNext').className = any ? 'button' : 'button secondary';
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
  $('tryNext').textContent = works ? 'Next' : 'Skip';
  $('tryNext').className = works ? 'button' : 'button secondary';
}

/** Launch at login, in the setup's last step and in the App section. */
function renderLogin(s) {
  const login = s.login || { packaged: false, on: false };
  const hint = !login.packaged
    ? 'Only in the packaged app (not with npm start).'
    : login.approval
      ? 'Allow TM-ONE in System Settings › General › Login Items.'
      : 'The cube only lights up while TM-ONE runs: this starts it when you sign in.';
  for (const box of document.querySelectorAll('[data-login]')) {
    box.checked = login.on;
    box.disabled = !login.packaged;
  }
  for (const h of document.querySelectorAll('[data-login-hint]')) h.textContent = hint;
}

/** The setup's cube: the light the setup asks for, otherwise the agents, like the home one. */
function renderSetupCube(s) {
  const preview = wantedPreview();
  const d = s.hub ? s.display : null;
  const bands = preview ? [preview] : d ? d.bands : ['idle'];
  const global = preview || (d ? d.global : 'idle');
  const key = `${bands.join(' ')}|${global}|${setup.step}`;
  if (key === setup.cubeKey) return;
  setup.cubeKey = key;
  paintCube(SETUP_CUBE, bands, global);
  $('setupState').textContent = LOOKS[global];
  $('setupDetail').textContent = preview && setup.step === 'plug' ? 'A test light, to check your cube.' : DETAILS[global];
}

const RENDER_STEP = { plug: renderPlug, agents: renderAgentsStep, try: renderTry, finish: renderLogin };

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
  $('setupSkip').textContent = setup.only ? 'Not now' : 'Skip setup';
  for (const d of document.querySelectorAll('.step[data-step]')) d.hidden = d.dataset.step !== setup.step;
  RENDER_STEP[setup.step](s);
  syncPreview();
  renderSetupCube(s);
}

/** "Try it" ticks a light once a real agent (not a test signal) has shown it. */
function trackSeen(s) {
  if (setup.step !== 'try' || !s.display) return;
  for (const x of s.display.sessions) if (x.tracked && x.agent !== 'test') setup.seen.add(x.state);
}

// ---------------------------------------------------------------- the app: login, updates, setup, uninstall
let updateCheck = null;  // the last Check for updates: { busy } | { latest } | { error }

function renderUpdates(s) {
  const packaged = Boolean(s.login && s.login.packaged);
  const busy = Boolean(updateCheck && updateCheck.busy);
  const hint = $('updateHint');
  let text = `TM-ONE ${s.version}`;
  let tone = '';
  if (!packaged) text += ' · run from a clone: update it with git pull.';
  else if (s.update) { text = `TM-ONE ${s.update.version} is available. You have ${s.version}.`; tone = 'ok'; }
  else if (updateCheck && updateCheck.error) { text = `Could not check for updates: ${updateCheck.error}`; tone = 'error'; }
  else if (updateCheck && updateCheck.latest) { text = `TM-ONE ${s.version} is the latest version.`; tone = 'ok'; }
  hint.textContent = text;
  hint.className = `hint ${tone}`;
  const b = $('checkUpdates');
  b.textContent = busy ? 'Checking…' : s.update ? `Download ${s.update.version}` : 'Check for updates';
  b.className = s.update ? 'button' : 'button secondary';
  b.disabled = !packaged || busy;
}

async function checkUpdates() {
  if (!current) return;
  if (current.update) { window.tmOne.openUpdate(); return; }
  updateCheck = { busy: true };
  renderUpdates(current);
  const r = await window.tmOne.checkUpdates();
  updateCheck = r.error ? { error: r.error } : r.update ? null : { latest: true };
  render(await window.tmOne.status());
}

// ---------------------------------------------------------------- render
function render(s) {
  if (!s) return;
  current = s;
  renderCube(s);
  renderTools($('tools'), s.tools || [], s.running || {});
  renderDisplay(s.display, s.hub, s.hubError);
  renderLogin(s);
  renderUpdates(s);
  const pending = s.setup && s.setup.pending;
  if (!setup.open && pending) openSetup(pending);
  else if (setup.open && setup.only && pending !== 'cube') closeSetup();  // unplugged, or confirmed
  if (setup.open) {
    trackSeen(s);
    renderSetup();
  }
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
  for (const b of document.querySelectorAll('[data-sound]')) {
    b.textContent = on ? 'Sound on' : 'Sound off';
    b.setAttribute('aria-pressed', String(on));
  }
  try { localStorage.setItem('tm-one-sound', on ? 'on' : 'off'); } catch { /* not saved */ }
  if (on && preview) play('ding');
}
function setFinish(finish) {
  document.body.dataset.finish = finish;
  $('finish').value = finish;
  try { localStorage.setItem('tm-one-finish', finish); } catch { /* not saved */ }
}
try {
  setSound(localStorage.getItem('tm-one-sound') === 'on', false);
  const f = localStorage.getItem('tm-one-finish');
  if (f) setFinish(f);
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

/** Connect and Disconnect, in the home list and in the setup's. */
async function toolClick(e, box) {
  const b = e.target.closest('button[data-action]');
  if (!b || busy) return;
  busy = b.dataset.tool;
  render(await window.tmOne.status());
  try {
    const r = await window.tmOne[b.dataset.action](b.dataset.tool);
    showMessage(box, r.message, !r.ok);
  } catch (err) {
    showMessage(box, String(err && err.message || err), true);
  } finally {
    busy = null;
    render(await window.tmOne.status());
  }
}
$('tools').addEventListener('click', (e) => toolClick(e, $('message')));
$('setupTools').addEventListener('click', (e) => toolClick(e, $('setupMessage')));

// Every action returns the new display: show it right away, the live stream follows.
async function act(promise) {
  const display = await promise;
  if (display) renderDisplay(display, true);
}
$('cubeView').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.mode) act(window.tmOne.setMode(t.dataset.mode));
  if (t.dataset.cwd) act(window.tmOne.rule(t.dataset.cwd, t.dataset.ignore === 'true'));
  if (t.dataset.test) act(window.tmOne.test(t.dataset.test, $('testSession').value));
  if ('sound' in t.dataset) setSound(!soundOn, true);
});
$('cubeView').addEventListener('change', (e) => {
  if (e.target.dataset.key) act(window.tmOne.track(e.target.dataset.key, e.target.checked));
  if (e.target.id === 'finish') setFinish(e.target.value);
});

$('setup').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.go) go(b.dataset.go);
  if (b.dataset.mode) act(window.tmOne.setMode(b.dataset.mode));
  if ('sound' in b.dataset) setSound(!soundOn, true);
  switch (b.dataset.act) {
    case 'yes':
    case 'cube-anyway': save({ cube: true }, setup.only ? null : 'agents'); break;
    case 'no': setup.answer = 'no'; renderSetup(); break;
    case 'check': setup.answer = null; renderSetup(); break;
    case 'skip-cube': go('agents'); break;
    case 'retry': window.tmOne.retryLink(); break;
    case 'show': flash(b.dataset.state); break;
    case 'done': save({ done: true }); break;
    // Skipped with a cube plugged in: don't ask about that cube again.
    case 'skip': save(setup.only || cubeReady(current) ? { done: true, cube: true } : { done: true }); break;
    default: break;
  }
});
document.addEventListener('change', (e) => {
  if ('login' in e.target.dataset) window.tmOne.setLogin(e.target.checked);
});
$('checkUpdates').addEventListener('click', checkUpdates);
$('runSetup').addEventListener('click', () => openSetup('all'));
$('uninstall').addEventListener('click', () => window.tmOne.uninstall());

window.tmOne.onSound(play);
// Menu bar › Settings…: the App section, unless a setup still has to be done (its last step has the settings).
window.tmOne.onOpenSettings(() => {
  if (setup.open && !(current && current.setup && current.setup.pending)) closeSetup();
  if (setup.open) return;
  $('appTitle').scrollIntoView({ block: 'start', behavior: 'smooth' });
  $('appTitle').focus({ preventScroll: true });
});
$('retryLink').addEventListener('click', () => window.tmOne.retryLink());
$('update').addEventListener('click', () => window.tmOne.openUpdate());

window.tmOne.onStatus(render);
window.tmOne.status().then(render);
