#!/usr/bin/env node
'use strict';
/**
 * TM-ONE — local hub: receives the agents' events and works out what the cube shows.
 *
 * The desktop app runs it (createHub) and drives the cube from it. It also runs on its own, to
 * develop or to try the interface with curl:
 *   node hub/server.js [--port 4747] [--lan]
 *
 *   POST     /hook?agent=claude         JSON body of a Claude Code or Codex hook
 *   GET|POST /state?s=thinking&agent=cursor&session=42&cwd=/path   generic signal
 *   GET      /api/state, /api/stream    the display, once or live
 *   POST     /api/mode, /api/track, /api/rule   settings
 * See PROTOCOL.md. No dependencies. Node 18+.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { TmOne } = require('../src/state');
const config = require('../src/config');

const MAX_BODY = 8 * 1024 * 1024;  // PreToolUse may carry a large file (Write): read it, then discard it
const MAX_ENTRYPOINT = 40;          // as the relay caps it

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size <= MAX_BODY) chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(''));
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

/**
 * A page from another site must not drive the cube or read the sessions' folders, not even
 * through DNS rebinding (its own name pointed at 127.0.0.1). Hooks and curl call the hub by a
 * loopback name; browsers tell where a request comes from (Sec-Fetch-Site, Origin).
 */
function foreign(req, lan) {
  const hostname = (host) => String(host || '').replace(/:\d+$/, '');
  if (!lan && !config.LOOPBACK.includes(hostname(req.headers.host))) return true;
  const site = req.headers['sec-fetch-site'];
  if (site === 'cross-site' || site === 'same-site') return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const u = new URL(origin);
    return !config.LOOPBACK.includes(u.hostname) && u.host !== req.headers.host;
  } catch { return true; }
}

/**
 * The hub: the state logic behind an HTTP server.
 *   dataDir   where settings.local.json is kept (default ~/.tm-one)
 *   log       called with one line per state change (undated), or null
 *   lan       accept any host name (with listen(port, '0.0.0.0'))
 * Returns { tmOne, server, listen(port, host), close(), apply(name, body), signal(query) }.
 */
function createHub({ dataDir = config.dataDir(), log = null, lan = false } = {}) {
  const settingsFile = path.join(dataDir, 'settings.local.json');
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {}; } catch { /* first run */ }
  const tmOne = new TmOne(settings);

  function save() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(settingsFile, JSON.stringify(tmOne.exportSettings(), null, 2));
    } catch (e) { console.error('Settings not saved:', e.message); }
  }

  function note(agent, cwd, state, source) {
    if (!log) return;
    const project = cwd ? path.basename(cwd) : '';
    log(`${agent.padEnd(7)} ${project.padEnd(18).slice(0, 18)} → ${state}${source ? `  (${source})` : ''}`);
  }

  // ---------------------------------------------------------------- live stream (SSE)
  const clients = new Set();
  function broadcast(type, data) {
    const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(msg);
  }
  tmOne.onChange((display, sound) => {
    broadcast('state', display);
    if (sound) broadcast('sound', sound);
  });
  const timers = [
    setInterval(() => tmOne.sweep(), 15e3),
    setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25e3),
  ];
  for (const t of timers) t.unref();

  // ---------------------------------------------------------------- actions (HTTP and the app)
  const SETTINGS = {
    mode: (b) => tmOne.setMode(b.mode),
    track: (b) => (typeof b.key === 'string' ? tmOne.setTracking(b.key, b.track) : null),
    rule: (b) => (typeof b.cwd === 'string' ? tmOne.setProjectRule(b.cwd, b.ignore) : null),
  };
  /** Changes a setting and saves it. Returns the new display, or null for an invalid request. */
  function apply(name, body) {
    const display = SETTINGS[name] ? SETTINGS[name](body || {}) : null;
    if (display) save();
    return display;
  }

  /** Generic signal: { s | state, agent, session, cwd }. Returns the display, or null for an unknown state. */
  function signal(q) {
    const state = q.s || q.state;
    const agent = q.agent || 'other';
    const display = tmOne.signal({ agent, session: q.session || 'default', state, cwd: q.cwd || '', source: 'signal' });
    if (display) note(agent, q.cwd, state, 'signal');
    return display;
  }

  // ---------------------------------------------------------------- routes
  const server = http.createServer(async (req, res) => {
    if (foreign(req, lan)) return json(res, 403, { error: 'request from another site rejected' });
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    // Hook: reply right away (200, empty body = success) so the agent is never slowed down.
    if (p === '/hook' && req.method === 'POST') {
      const body = await readBody(req);
      res.writeHead(200); res.end();
      let ev; try { ev = JSON.parse(body); } catch { return; }
      if (!ev || typeof ev !== 'object') return;
      // Claude Code's HTTP hooks send where the session runs in a header (the relay, in the body).
      const entry = req.headers['x-tm-one-entrypoint'];
      if (!ev.entrypoint && entry) ev.entrypoint = String(entry).slice(0, MAX_ENTRYPOINT);
      const agent = url.searchParams.get('agent') || 'claude';
      const key = `${agent}:${ev.session_id}`;
      const before = tmOne.sessions.get(key)?.state;
      tmOne.hook(ev, agent);
      const after = tmOne.sessions.get(key)?.state || (ev.hook_event_name === 'SessionEnd' ? 'end' : undefined);
      if (after && after !== before) note(agent, ev.cwd, after, ev.hook_event_name);
      return;
    }

    if (p === '/state') {
      let q = Object.fromEntries(url.searchParams);
      if (req.method === 'POST') { try { q = { ...q, ...JSON.parse(await readBody(req) || '{}') }; } catch { /* empty body */ } }
      if (!q.s && !q.state) return json(res, 400, { error: 'missing parameter s (idle|thinking|waiting|done|end)' });
      const display = signal(q);
      return display ? json(res, 200, display) : json(res, 400, { error: `unknown state: ${q.s || q.state}` });
    }

    if (p === '/api/state') return json(res, 200, tmOne.display());

    if (p === '/api/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`event: state\ndata: ${JSON.stringify(tmOne.display())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    const setting = /^\/api\/(mode|track|rule)$/.exec(p);
    if (setting && req.method === 'POST') {
      let b; try { b = JSON.parse(await readBody(req) || '{}'); } catch { return json(res, 400, { error: 'invalid JSON' }); }
      const display = apply(setting[1], b);
      return display ? json(res, 200, display) : json(res, 400, { error: 'invalid request' });
    }

    if (req.method === 'GET') return json(res, 404, { error: 'not found' });
    res.writeHead(405); res.end();
  });

  return {
    tmOne,
    server,
    apply,
    signal,
    /** Resolves with the port once listening; rejects on EADDRINUSE and the like. Can be called again after a failure. */
    listen(port = config.PORT, host = lan ? '0.0.0.0' : '127.0.0.1') {
      return new Promise((resolve, reject) => {
        const fail = (e) => reject(e);
        server.once('error', fail);
        server.listen(port, host, () => { server.off('error', fail); resolve(server.address().port); });
      });
    },
    close() {
      for (const t of timers) clearInterval(t);
      for (const res of clients) res.end();
      clients.clear();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--port');
  const port = Number((i >= 0 && args[i + 1]) || process.env.TMONE_PORT || config.PORT);
  const lan = args.includes('--lan');
  const time = () => new Date().toLocaleTimeString('en-GB');
  createHub({ lan, log: (line) => console.log(`[${time()}] ${line}`) }).listen(port).then(() => {
    console.log(`\n  TM-ONE — local hub, without the app (development)\n  ▸ Hook: POST http://localhost:${port}/hook?agent=claude\n  ▸ Generic signal: http://localhost:${port}/state?s=thinking&agent=cursor&session=test\n${lan ? '  ▸ Reachable on the local network (--lan)\n' : ''}`);
  }, (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use: the TM-ONE app may be running. Quit it, or start with --port 4748.` : e.message);
    process.exit(1);
  });
}

module.exports = { createHub };
