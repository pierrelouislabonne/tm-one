'use strict';
const $ = (id) => document.getElementById(id);
let busy = null;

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

/** What to say about one tool, and which button to offer. */
function describeTool(t) {
  if (!t.installed) return { text: 'Not found on this computer', dot: '' };
  if (t.plugin && t.hooks) {
    return { text: 'Connected twice: plugin and hooks', dot: 'warn', hint: 'Every event reaches the cube twice. Remove the hooks to keep the plugin.', action: ['disconnect', 'Remove the hooks'] };
  }
  if (t.plugin) return { text: 'Connected through the TM-ONE plugin', dot: 'ok', hint: t.id === 'claude' ? 'Managed in Claude Code: /plugins.' : 'Managed in Codex: Plugins.' };
  if (t.hooks) {
    return {
      text: 'Connected through hooks', dot: 'ok', action: ['disconnect', 'Disconnect'],
      hint: t.id === 'codex' ? 'Codex runs the hooks once you approve them: /hooks in the CLI, Settings › Hooks in the app.' : 'Open a new session for the change to apply.',
    };
  }
  return { text: 'Not connected', dot: '', action: ['connect', 'Connect'] };
}

function renderTools(tools, running) {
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
  $('tools').replaceChildren(...rows);
}

/** The cube pill: [dot class, text, tooltip]. */
function cubeStatus(s) {
  const link = s.link || { state: 'off' };
  if (s.cube) {
    if (link.state === 'ready') return ['ok', `CUBE CONNECTED · FIRMWARE ${link.version}`, s.cube.path];
    if (link.state === 'no-firmware') return ['warn', 'BOARD PLUGGED IN · NO TM-ONE FIRMWARE', 'The board did not answer. Flash it: sh firmware/flash.sh'];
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
  $('retryLink').hidden = !(s.cube && s.link && ['no-firmware', 'error'].includes(s.link.state));
}

// ---------------------------------------------------------------- the cube
const LABELS = { idle: 'Idle', thinking: 'Thinking', waiting: 'Waiting', done: 'Done' };
const DETAILS = {
  idle: 'No active agent.',
  thinking: 'An agent is working. Nothing to do.',
  waiting: 'An agent needs you.',
  done: 'An agent has finished: your turn.',
};
let lastDisplay = '';

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.round(m / 60)} h`;
}

function sessionRow(s) {
  const id = s.key.split(':').slice(1).join(':').slice(0, 6);
  const rule = s.cwd && el('button', {
    type: 'button', className: 'link',
    textContent: s.tracked ? 'Always ignore this project' : 'Track this project',
    dataset: { cwd: s.cwd, ignore: String(s.tracked) },
  });
  return el('tr', { className: s.tracked ? '' : 'ignored' },
    el('td', {}, el('input', { type: 'checkbox', checked: s.tracked, dataset: { key: s.key }, 'aria-label': `Track ${s.project || s.key}` })),
    el('td', { title: s.cwd || '', textContent: s.project || '—' }),
    el('td', { className: 'mono small' }, s.agent, el('span', { className: 'muted', textContent: ` · ${id}` })),
    el('td', {}, el('span', { className: `badge b-${s.state}`, textContent: LABELS[s.state] })),
    el('td', { className: 'mono small', textContent: ago(s.since), dataset: { since: String(s.since) } }),
    el('td', {}, rule || null));
}

function renderDisplay(display, up) {
  $('cubeView').classList.toggle('offline', !up);
  if (!up) {
    $('stateText').textContent = 'Hub not running';
    $('stateDetail').textContent = 'Starting the local hub…';
    lastDisplay = '';
    return;
  }
  if (!display) return;
  const json = JSON.stringify(display);
  if (json === lastDisplay) return;  // don't rebuild the table (and lose focus) for nothing
  lastDisplay = json;

  $('bands').replaceChildren(...display.bands.map((st) => el('div', { className: `band s-${st}` })));
  $('halo').className = `halo s-${display.global}`;
  $('cube').setAttribute('aria-label', `Cube: ${LABELS[display.global]}`);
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

function render(s) {
  renderCube(s);
  renderTools(s.tools || [], s.running || {});
  renderDisplay(s.display, s.hub);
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
  if (!soundOn) return;
  if (!audio) audio = new AudioContext();
  if (audio.state === 'suspended') audio.resume();
  if (type === 'chime') { note(1046.5, 0, 0.6, 0.25); note(784, 0.18, 0.9, 0.22); } else { note(1318.5, 0, 0.35, 0.12); }
}
function setSound(on, preview) {
  soundOn = on;
  $('sound').textContent = on ? 'Sound on' : 'Sound off';
  $('sound').setAttribute('aria-pressed', String(on));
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

function showMessage(text, error) {
  $('messageText').textContent = text;
  $('message').className = `message${error ? ' error' : ''}`;
  $('message').hidden = false;
}

$('tools').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-action]');
  if (!b || busy) return;
  busy = b.dataset.tool;
  render(await window.tmOne.status());
  try {
    const r = await window.tmOne[b.dataset.action](b.dataset.tool);
    showMessage(r.message, !r.ok);
  } catch (err) {
    showMessage(String(err && err.message || err), true);
  } finally {
    busy = null;
    render(await window.tmOne.status());
  }
});
$('messageClose').addEventListener('click', () => { $('message').hidden = true; });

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
  if (t.id === 'sound') setSound(!soundOn, true);
});
$('cubeView').addEventListener('change', (e) => {
  if (e.target.dataset.key) act(window.tmOne.track(e.target.dataset.key, e.target.checked));
  if (e.target.id === 'finish') setFinish(e.target.value);
});
window.tmOne.onSound(play);
$('retryLink').addEventListener('click', () => window.tmOne.retryLink());

window.tmOne.onStatus(render);
window.tmOne.status().then(render);
