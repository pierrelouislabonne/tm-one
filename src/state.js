'use strict';
/**
 * TM-ONE — multi-agent state logic.
 *
 * Receives events (Claude Code and Codex hooks, or generic requests), keeps track
 * of the state of each agent session, and computes what the cube should display.
 * No dependencies. The hub (hub/server.js) runs it, inside the desktop app.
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

  /** Always ignore (or track again) a project folder. */
  setProjectRule(cwd, ignore, now = Date.now()) {
    if (!cwd) return null;
    const before = this.display(now);
    const list = this.rules.ignore.filter((p) => p !== cwd);
    if (ignore) list.push(cwd);
    this.rules.ignore = list;
    for (const s of this.sessions.values()) if (s.cwd && s.cwd.startsWith(cwd)) this.choices.delete(s.key);
    return this._notify(before, now);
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
      else if (s.state === 'idle' && quiet > o.forgetTimeout) { this.sessions.delete(key); this.choices.delete(key); }
    }
    return this._notify(before, now);
  }

  // ------------------------------------------------------------ output
  /** What the cube shows, and the sessions, most urgent first (then in order of arrival). */
  display(now = Date.now()) {
    const list = [...this.sessions.values()].sort((a, b) => a.rank - b.rank);
    const tracked = list.filter((s) => this.isTracked(s));
    let global = 'idle';
    for (const s of tracked) if (PRIORITY[s.state] > PRIORITY[global]) global = s.state;
    // bands: active tracked sessions (≠ idle), in order of arrival, keeping the most urgent if there are too many
    let active = tracked.filter((s) => s.state !== 'idle');
    if (active.length > this.opts.maxBands) {
      active = [...active].sort(byUrgency).slice(0, this.opts.maxBands).sort((a, b) => a.rank - b.rank);
    }
    return {
      mode: this.mode,
      global,
      bands: this.mode === 'bands' ? (active.length ? active.map((s) => s.state) : ['idle']) : [global],
      sessions: [...list].sort(byUrgency).map((s) => ({
        key: s.key, agent: s.agent, project: s.project, cwd: s.cwd, state: s.state,
        since: s.since, tracked: this.isTracked(s), source: s.source || '',
        error: s.state === 'error' ? s.error : '', tty: s.tty, app: s.app,
      })),
      timestamp: now,
    };
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  _notify(before, now) {
    const after = this.display(now);
    const signature = (d) => JSON.stringify([d.mode, d.global, d.bands, d.sessions.map((s) => [s.key, s.state, s.tracked, s.project])]);
    if (signature(before) === signature(after)) return after;
    // The sound of the most urgent state a followed session just entered (SOUNDS), if any.
    const statesBefore = new Map(before.sessions.map((s) => [s.key, s.state]));
    const entered = (st) => after.sessions.some((s) => s.tracked && s.state === st && statesBefore.get(s.key) !== st);
    const sound = [...STATES].reverse().filter((st) => SOUNDS[st]).find(entered);
    for (const fn of this.listeners) fn(after, sound ? SOUNDS[sound] : null);
    return after;
  }

  exportSettings() {
    return { mode: this.mode, rules: this.rules };
  }
}

module.exports = { TmOne, stateFromHook, projectName, appPlaces, appFolder };
