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

const STATES = ['idle', 'thinking', 'done', 'waiting'];
// An agent at work (or waiting for the user) always wins over one that has finished.
const PRIORITY = { idle: 0, done: 1, thinking: 2, waiting: 3 };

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
    case 'StopFailure':
      return isSubagent ? null : 'waiting'; // API error: the user has to step in
    case 'SessionEnd':
      return 'end';
    default:
      return null;                       // SubagentStop, PreCompact, etc.
  }
}

const DEFAULTS = {
  maxBands: 4,
  thinkingTimeout: 20 * 60e3,  // no news for 20 min while "thinking" → idle
  doneTimeout: 10 * 60e3,      // "done" turns itself off after 10 min
  waitingTimeout: 30 * 60e3,   // unhandled "waiting" after 30 min → idle
  forgetTimeout: 60 * 60e3,    // idle session with no event for 1 h → removed
};

/**
 * 'app' when the session runs in a desktop app (the Claude app, Cowork, the Codex app), from the
 * `entrypoint` the relay sends; '' otherwise (terminal, IDE, unknown). The Codex app has called
 * itself `Codex`, then `codex_work_desktop`: any name with both words counts.
 */
function originOf(entrypoint) {
  const e = typeof entrypoint === 'string' ? entrypoint : '';
  const codexApp = e === 'Codex' || (/codex/i.test(e) && /desktop/i.test(e));
  return /^claude-desktop/.test(e) || e === 'local-agent' || codexApp ? 'app' : '';
}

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
  constructor(options = {}) {
    this.opts = { ...DEFAULTS, ...options };
    this.sessions = new Map();      // key "agent:session" → session
    this.mode = options.mode || 'priority';       // 'priority' | 'bands'
    this.rules = { ignore: [], ...(options.rules || {}) }; // ignored folder prefixes
    this.choices = new Map(Object.entries(options.choices || {})); // key → true/false (checkbox)
    this.order = 0;
    this.listeners = new Set();
    this.places = options.places || appPlaces(); // folders that are no one's project
  }

  // ------------------------------------------------------------ inputs
  /**
   * Raw event from a Claude Code or Codex hook (its JSON). `entrypoint`, added by the relay,
   * tells where the session runs; the session keeps it for the events that come without it.
   */
  hook(ev, agent = 'claude', now = Date.now()) {
    if (!ev || typeof ev !== 'object' || !ev.session_id) return null;
    const state = stateFromHook(ev);
    const origin = originOf(ev.entrypoint);
    if (state === null) {
      this._touch(agent, ev.session_id, ev.cwd, now, origin);
      return null;
    }
    return this.signal({ agent, session: ev.session_id, state, cwd: ev.cwd, source: ev.hook_event_name, origin }, now);
  }

  /** Generic signal: { agent, session, state: idle|thinking|waiting|done|end, cwd, origin } */
  signal({ agent = 'other', session = 'default', state, cwd = '', source = '', origin = '' }, now = Date.now()) {
    if (state !== 'end' && !STATES.includes(state)) return null;
    const key = `${agent}:${session}`;
    const before = this.display(now);
    if (state === 'end') {
      this.sessions.delete(key);
    } else {
      const s = this._touch(agent, session, cwd, now, origin);
      if (s.state !== state) { s.state = state; s.since = now; }
      s.source = source;
    }
    return this._notify(before, now);
  }

  _touch(agent, session, cwd, now, origin = '') {
    const key = `${agent}:${session}`;
    let s = this.sessions.get(key);
    if (!s) {
      s = { key, agent, session, cwd: cwd || '', project: projectName(cwd, this.places), origin: '', state: 'idle', since: now, updated: now, rank: this.order++ };
      this.sessions.set(key, s);
    }
    if (cwd && cwd !== s.cwd) { s.cwd = cwd; s.project = projectName(cwd, this.places); }
    if (origin) s.origin = origin;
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
      else if (s.state === 'idle' && quiet > o.forgetTimeout) { this.sessions.delete(key); this.choices.delete(key); }
    }
    return this._notify(before, now);
  }

  // ------------------------------------------------------------ output
  display(now = Date.now()) {
    const list = [...this.sessions.values()].sort((a, b) => a.rank - b.rank);
    const tracked = list.filter((s) => this.isTracked(s));
    let global = 'idle';
    for (const s of tracked) if (PRIORITY[s.state] > PRIORITY[global]) global = s.state;
    // bands: active tracked sessions (≠ idle), in order of arrival, keeping the most urgent if there are too many
    let active = tracked.filter((s) => s.state !== 'idle');
    if (active.length > this.opts.maxBands) {
      active = [...active].sort((a, b) => PRIORITY[b.state] - PRIORITY[a.state] || a.rank - b.rank)
        .slice(0, this.opts.maxBands).sort((a, b) => a.rank - b.rank);
    }
    return {
      mode: this.mode,
      global,
      bands: this.mode === 'bands' ? (active.length ? active.map((s) => s.state) : ['idle']) : [global],
      sessions: list.map((s) => ({
        key: s.key, agent: s.agent, origin: s.origin, project: s.project, cwd: s.cwd, state: s.state,
        since: s.since, tracked: this.isTracked(s), source: s.source || '',
      })),
      timestamp: now,
    };
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  _notify(before, now) {
    const after = this.display(now);
    const signature = (d) => JSON.stringify([d.mode, d.global, d.bands, d.sessions.map((s) => [s.key, s.state, s.tracked, s.project, s.origin])]);
    if (signature(before) === signature(after)) return after;
    // chime: a tracked session just entered "waiting"; short ding: entered "done"
    const statesBefore = new Map(before.sessions.map((s) => [s.key, s.state]));
    const entered = (st) => after.sessions.some((s) => s.tracked && s.state === st && statesBefore.get(s.key) !== st);
    const sound = entered('waiting') ? 'chime' : entered('done') ? 'ding' : null;
    for (const fn of this.listeners) fn(after, sound);
    return after;
  }

  exportSettings() {
    return { mode: this.mode, rules: this.rules };
  }
}

module.exports = { TmOne, stateFromHook, originOf, projectName, appPlaces, appFolder, STATES, PRIORITY };
