'use strict';
/**
 * TM-ONE — multi-agent state logic.
 *
 * Receives events (Claude Code and Codex hooks, or generic requests), keeps track
 * of the state of each agent session, and computes what the cubes should display.
 * No dependencies. The hub (hub/server.js) runs it, inside the desktop app.
 *
 * Several cubes: the app names them (setCubes), and each session goes on one of them by hand
 * (assign), or on none. A cube shows the sessions put on it, in its own mode. `global` and
 * `bands` stay what they always were: every followed session, cube or not.
 */

const os = require('os');
const path = require('path');
const { STATES, PRIORITY, SOUNDS, ERRORS, MAX_BANDS, byUrgency } = require('./states');

// Claude Code and Codex events → state. `null` = ignored, 'end' = session over.
const WAITING_NOTIFICATIONS = new Set(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input']);

function stateFromHook(ev) {
  const name = ev.hook_event_name;
  const isSubagent = Boolean(ev.agent_id);
  switch (name) {
    case 'SessionStart':
    case 'Interrupt':                    // Codex: the user interrupted the turn, so they are already there
      return 'idle';
    case 'UserPromptSubmit':
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'PostToolBatch':
      return 'thinking';
    case 'PermissionRequest':
    case 'Elicitation':
      return 'waiting';
    case 'Notification':
      if (WAITING_NOTIFICATIONS.has(ev.notification_type)) return 'waiting';
      return null;                       // idle_prompt, auth_success…: nothing to change
    case 'Stop':
      return isSubagent ? null : 'done';
    case 'StopFailure':                  // the turn died on an API error (src/states.js, ERRORS)
      if (isSubagent) return null;
      return ev.error === 'max_output_tokens' ? 'waiting' : 'error';  // a cut reply: "continue" is enough
    case 'SessionEnd':
      return 'end';
    default:
      return null;                       // SubagentStop, PreCompact, etc.
  }
}

const DEFAULTS = {
  maxBands: MAX_BANDS,
  thinkingTimeout: 20 * 60e3,  // no news for 20 min while "thinking" → idle
  doneTimeout: 10 * 60e3,      // "done" turns itself off after 10 min
  waitingTimeout: 30 * 60e3,   // unhandled "waiting" after 30 min → idle
  errorTimeout: 30 * 60e3,     // "error" after 30 min → idle
  forgetTimeout: 60 * 60e3,    // idle session with no event for 1 h → removed
};

/**
 * Folders where apps work without a project, so a session there is in no one's project:
 * - the system's folders for app data (macOS ~/Library, Windows %APPDATA% and %LOCALAPPDATA%):
 *   the Claude app's scratch sessions and Cowork's live there;
 * - the temporary folders;
 * - `codex`: the Codex app's folder for a conversation without a project,
 *   ~/Documents/Codex/<date>/<first words of the conversation>.
 * No app promises these places: if one moves its folders, its sessions show the folder's name again.
 */
function appPlaces({ home = os.homedir(), tmp = os.tmpdir(), env = process.env } = {}) {
  const temp = [tmp, '/tmp'].filter(Boolean);
  return {
    folders: [
      home && path.join(home, 'Library'), env.APPDATA, env.LOCALAPPDATA,
      ...temp, ...temp.filter((t) => /^\/(tmp|var)\//.test(`${t}/`)).map((t) => `/private${t}`),
    ].filter(Boolean),
    codex: home ? path.join(home, 'Documents', 'Codex') : '',
  };
}

// Where a session can be found again (the relay sends them at SessionStart): its terminal, and the
// bundle id of the app it runs in (macOS). See desktop/lib/focus.js.
const TTY = /^\/dev\/ttys\d{1,4}$/;
// A cube's id, given by the app: its chip's address in hex (firmware 0.6.0), or a name of its own.
const CUBE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const BUNDLE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,99}$/;

const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const within = (p, dir) => Boolean(dir) && (p === dir || p.startsWith(`${dir}/`));

/** True when the session's folder is one an app made for itself, not a project (see appPlaces). */
function appFolder(cwd, places = appPlaces()) {
  if (!cwd) return false;
  const p = norm(cwd);
  if (places.folders.some((d) => within(p, norm(d)))) return true;
  const codex = places.codex && norm(places.codex);
  return within(p, codex) && /^\d{4}-\d{2}-\d{2}(\/|$)/.test(p.slice(codex.length + 1));
}

/** The name of the session's project: its folder's, or '' when it has none (no folder, or an app's own). */
function projectName(cwd, places = appPlaces()) {
  if (!cwd || appFolder(cwd, places)) return '';
  const parts = String(cwd).replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || cwd;
}

class TmOne {
  /**
   * options: the saved settings (mode, rules), the timeouts (DEFAULTS), `places` (appPlaces), and
   * onTransition({ agent, cwd, from, to, source }), called when a session changes state.
   */
  constructor(options = {}) {
    this.opts = { ...DEFAULTS, ...options };
    this.sessions = new Map();      // key "agent:session" → session
    this.mode = options.mode || 'priority';       // 'priority' | 'bands'
    this.rules = { ignore: [], ...(options.rules || {}) }; // ignored folder prefixes
    this.choices = new Map();       // key → true/false (a session's switch, until it goes)
    this.assigned = new Map();      // key → cube id: the cube a session was put on, until it goes
    // The cubes the app knows, in its order, each with its own mode (saved in the settings).
    this.cubes = new Map(Object.entries(options.cubes || {})
      .filter(([id]) => CUBE_ID.test(id))
      .map(([id, c]) => [id, { mode: c && c.mode === 'bands' ? 'bands' : 'priority', magnet: Boolean(c && c.magnet) }]));
    this._oneMagnet();
    this.order = 0;
    this.listeners = new Set();
    this.places = options.places || appPlaces(); // folders that are no one's project
  }

  // ------------------------------------------------------------ inputs
  /**
   * Raw event from a Claude Code or Codex hook (its JSON). Of it, the session keeps the folder, the
   * error type of a StopFailure, and the tty and app the relay adds at SessionStart: no content.
   */
  hook(ev, agent = 'claude', now = Date.now()) {
    if (!ev || typeof ev !== 'object' || !ev.session_id) return null;
    let state = stateFromHook(ev);
    // StopFailure also comes for Claude Code's own side requests and background subagents, with the
    // session's id and no agent_id (claude-code#91419): only a turn under way can die of it.
    const current = this.sessions.get(`${agent}:${ev.session_id}`);
    if (ev.hook_event_name === 'StopFailure' && (!current || current.state !== 'thinking')) state = null;
    const about = {
      ...(typeof ev.tty === 'string' && TTY.test(ev.tty) ? { tty: ev.tty } : {}),
      ...(typeof ev.app === 'string' && BUNDLE.test(ev.app) ? { app: ev.app } : {}),
      ...(state === 'error' ? { error: Object.prototype.hasOwnProperty.call(ERRORS, ev.error) ? ev.error : 'unknown' } : {}),
    };
    if (state === null) {
      this._touch(agent, ev.session_id, ev.cwd, now, about);
      return null;
    }
    return this.signal({ agent, session: ev.session_id, state, cwd: ev.cwd, source: ev.hook_event_name, about }, now);
  }

  /**
   * Generic signal: { agent, session, state: idle|thinking|waiting|done|error|end, cwd }.
   * `about`, from hook(): what the session keeps of the event ({ tty, app, error }).
   */
  signal({ agent = 'other', session = 'default', state, cwd = '', source = '', about = {} }, now = Date.now()) {
    if (state !== 'end' && !STATES.includes(state)) return null;
    const key = `${agent}:${session}`;
    const before = this.display(now);
    const from = this.sessions.has(key) ? this.sessions.get(key).state : null;
    if (state === 'end') {
      this.sessions.delete(key);
      this.assigned.delete(key);
    } else {
      const s = this._touch(agent, session, cwd, now, about);
      if (s.state !== state) { s.state = state; s.since = now; }
      if (state !== 'error') s.error = '';  // why the last turn died: kept only while it shows
      s.source = source;
    }
    if (state !== from && (state !== 'end' || from) && this.opts.onTransition) {
      this.opts.onTransition({ agent, cwd, from, to: state, source });
    }
    return this._notify(before, now);
  }

  _touch(agent, session, cwd, now, about = {}) {
    const key = `${agent}:${session}`;
    let s = this.sessions.get(key);
    if (!s) {
      s = {
        key, agent, session, cwd: cwd || '', project: projectName(cwd, this.places), state: 'idle',
        since: now, updated: now, rank: this.order++, error: '', tty: '', app: '',
      };
      this.sessions.set(key, s);
      // A cube with its magnet on takes every new session (unless its folder is ignored).
      const magnet = [...this.cubes].find(([, c]) => c.magnet);
      if (magnet && this.isTracked(s)) this.assigned.set(key, magnet[0]);
    }
    if (cwd && cwd !== s.cwd) { s.cwd = cwd; s.project = projectName(cwd, this.places); }
    Object.assign(s, about);
    s.updated = now;
    return s;
  }

  // ------------------------------------------------------------ settings
  isTracked(s) {
    if (this.choices.has(s.key)) return this.choices.get(s.key);
    return !this.rules.ignore.some((p) => p && s.cwd && s.cwd.startsWith(p));
  }

  setTracking(key, track, now = Date.now()) {
    const before = this.display(now);
    this.choices.set(key, Boolean(track));
    return this._notify(before, now);
  }

  /** Always ignore (or track again) a project folder. Ignored, its sessions leave their cube. */
  setProjectRule(cwd, ignore, now = Date.now()) {
    if (!cwd) return null;
    const before = this.display(now);
    const list = this.rules.ignore.filter((p) => p !== cwd);
    if (ignore) list.push(cwd);
    this.rules.ignore = list;
    for (const s of this.sessions.values()) {
      if (!s.cwd || !s.cwd.startsWith(cwd)) continue;
      this.choices.delete(s.key);
      if (ignore) this.assigned.delete(s.key);
    }
    return this._notify(before, now);
  }

  // ------------------------------------------------------------ cubes
  /**
   * The cubes the app knows, by id, in the order it shows them. A cube no longer there takes its
   * sessions and its mode with it; a new one starts in priority mode.
   */
  setCubes(ids, now = Date.now()) {
    if (!Array.isArray(ids)) return null;
    const before = this.display(now);
    const next = new Map();
    for (const id of ids) if (CUBE_ID.test(id) && !next.has(id)) next.set(id, this.cubes.get(id) || { mode: 'priority', magnet: false });
    this.cubes = next;
    for (const [key, id] of this.assigned) if (!next.has(id)) this.assigned.delete(key);
    return this._notify(before, now);
  }

  /** Puts a session on a cube, or on none (cube '' or null). A session put on a cube is followed. */
  assign(key, cube, now = Date.now()) {
    if (!this.sessions.has(key) || (cube && !this.cubes.has(cube))) return null;
    const before = this.display(now);
    if (cube) {
      this.assigned.set(key, cube);
      this.choices.set(key, true);
    } else {
      this.assigned.delete(key);
    }
    return this._notify(before, now);
  }

  /** One cube's mode: 'priority' (the most urgent session) or 'bands' (one band each). */
  setCubeMode(id, mode, now = Date.now()) {
    if (!this.cubes.has(id) || (mode !== 'priority' && mode !== 'bands')) return null;
    const before = this.display(now);
    this.cubes.get(id).mode = mode;
    return this._notify(before, now);
  }

  /** A cube's magnet: while on, every new session goes on it. One cube at a time has it. */
  setCubeMagnet(id, on, now = Date.now()) {
    if (!this.cubes.has(id) || typeof on !== 'boolean') return null;
    const before = this.display(now);
    for (const [other, c] of this.cubes) c.magnet = on && other === id;
    return this._notify(before, now);
  }

  _oneMagnet() {
    let seen = false;
    for (const c of this.cubes.values()) { if (c.magnet && seen) c.magnet = false; seen = seen || c.magnet; }
  }

  setMode(mode, now = Date.now()) {
    if (mode !== 'priority' && mode !== 'bands') return null;
    const before = this.display(now);
    this.mode = mode;
    return this._notify(before, now);
  }

  // ------------------------------------------------------------ time
  /** Applies expiry timeouts. Call regularly. */
  sweep(now = Date.now()) {
    const before = this.display(now);
    const o = this.opts;
    for (const [key, s] of this.sessions) {
      const quiet = now - s.updated;
      if (s.state === 'thinking' && quiet > o.thinkingTimeout) { s.state = 'idle'; s.since = now; }
      else if (s.state === 'done' && now - s.since > o.doneTimeout) { s.state = 'idle'; s.since = now; }
      else if (s.state === 'waiting' && now - s.since > o.waitingTimeout) { s.state = 'idle'; s.since = now; }
      else if (s.state === 'error' && now - s.since > o.errorTimeout) { s.state = 'idle'; s.since = now; }
      else if (s.state === 'idle' && quiet > o.forgetTimeout) { this.sessions.delete(key); this.choices.delete(key); this.assigned.delete(key); }
    }
    return this._notify(before, now);
  }

  // ------------------------------------------------------------ output
  /**
   * What a set of followed sessions (in order of arrival) lights, in `mode`: the most urgent state,
   * and the bands, one per active session (≠ idle), keeping the most urgent if there are too many.
   */
  lights(tracked, mode) {
    let global = 'idle';
    for (const s of tracked) if (PRIORITY[s.state] > PRIORITY[global]) global = s.state;
    let active = tracked.filter((s) => s.state !== 'idle');
    if (active.length > this.opts.maxBands) {
      active = [...active].sort(byUrgency).slice(0, this.opts.maxBands).sort((a, b) => a.rank - b.rank);
    }
    return { global, bands: mode === 'bands' ? (active.length ? active.map((s) => s.state) : ['idle']) : [global] };
  }

  /**
   * What the cubes show, and the sessions, most urgent first (then in order of arrival).
   * global and bands: every followed session. cubes: each cube, with the followed sessions put on it.
   */
  display(now = Date.now()) {
    const list = [...this.sessions.values()].sort((a, b) => a.rank - b.rank);
    const tracked = list.filter((s) => this.isTracked(s));
    return {
      mode: this.mode,
      ...this.lights(tracked, this.mode),
      cubes: [...this.cubes].map(([id, { mode, magnet }]) => ({
        id, mode, magnet, ...this.lights(tracked.filter((s) => this.assigned.get(s.key) === id), mode),
      })),
      sessions: [...list].sort(byUrgency).map((s) => ({
        key: s.key, agent: s.agent, project: s.project, cwd: s.cwd, state: s.state,
        since: s.since, tracked: this.isTracked(s), cube: this.assigned.get(s.key) || '', source: s.source || '',
        error: s.state === 'error' ? s.error : '', tty: s.tty, app: s.app,
      })),
      timestamp: now,
    };
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  /**
   * Tells the listeners when what shows changed: fn(display, sound, sounds). sound: the sound of the
   * most urgent state a followed session just entered (SOUNDS), or null. sounds: the same for each
   * cube, from the sessions on it ({ <cube id>: 'chime' }): only the cubes that have one.
   */
  _notify(before, now) {
    const after = this.display(now);
    const signature = (d) => JSON.stringify([d.mode, d.global, d.bands, d.cubes, d.sessions.map((s) => [s.key, s.state, s.tracked, s.cube, s.project])]);
    if (signature(before) === signature(after)) return after;
    const statesBefore = new Map(before.sessions.map((s) => [s.key, s.state]));
    const soundOf = (sessions) => {
      const entered = (st) => sessions.some((s) => s.tracked && s.state === st && statesBefore.get(s.key) !== st);
      const st = [...STATES].reverse().filter((x) => SOUNDS[x]).find(entered);
      return st ? SOUNDS[st] : null;
    };
    const sound = soundOf(after.sessions);
    const sounds = {};
    for (const c of after.cubes) {
      const s = soundOf(after.sessions.filter((x) => x.cube === c.id));
      if (s) sounds[c.id] = s;
    }
    for (const fn of this.listeners) fn(after, sound, sounds);
    return after;
  }

  exportSettings() {
    return { mode: this.mode, rules: this.rules, cubes: Object.fromEntries(this.cubes) };
  }
}

module.exports = { TmOne, stateFromHook, projectName, appPlaces, appFolder };
