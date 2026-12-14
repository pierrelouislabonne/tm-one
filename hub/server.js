#!/usr/bin/env node
'use strict';
/**
 * TM-ONE — local hub: receives the agents' events and works out what the cube shows.
 *
 * The desktop app runs it (createHub), drives the cube from it and changes its settings (apply).
 * It also runs on its own, to develop or to try the interface with curl:
 *   node hub/server.js [--port 4747]
 *
 *   POST     /hook?agent=claude         JSON body of a Claude Code or Codex hook
 *   GET|POST /state?s=thinking&agent=cursor&session=42&cwd=/path   generic signal
 *   GET      /api/state                 the display
 * See PROTOCOL.md. No dependencies. Node 18+.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { TmOne } = require('../src/state');
const { STATES } = require('../src/states');
const config = require('../src/config');

const MAX_BODY = 8 * 1024 * 1024;  // PreToolUse may carry a large file (Write): read it, then discard it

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
function foreign(req) {
  const hostname = (host) => String(host || '').replace(/:\d+$/, '');
  if (!config.LOOPBACK.includes(hostname(req.headers.host))) return true;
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
 * The hub: the state logic behind an HTTP server, on 127.0.0.1 only.
 *   dataDir   where settings.local.json is kept (default ~/.tm-one)
 *   log       called with one line per state change (undated), or null
 * Returns { tmOne, server, listen(port), close(), apply(name, body) }.
 */
function createHub({ dataDir = config.dataDir(), log = null } = {}) {
  const settingsFile = path.join(dataDir, 'settings.local.json');
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {}; } catch { /* first run */ }
  const tmOne = new TmOne({ ...settings, onTransition: log && note });

  function save() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(settingsFile, JSON.stringify(tmOne.exportSettings(), null, 2));
    } catch (e) { console.error('Settings not saved:', e.message); }
  }

  function note({ agent, cwd, to, source }) {
    const project = cwd ? path.basename(cwd) : '';
    log(`${agent.padEnd(7)} ${project.padEnd(18).slice(0, 18)} → ${to}${source ? `  (${source})` : ''}`);
  }

  const sweeper = setInterval(() => tmOne.sweep(), 15e3);
  sweeper.unref();

  // ---------------------------------------------------------------- the app's settings
  const SETTINGS = {
    mode: (b) => tmOne.setMode(b.mode),
    track: (b) => (typeof b.key === 'string' ? tmOne.setTracking(b.key, b.track) : null),
    rule: (b) => (typeof b.cwd === 'string' ? tmOne.setProjectRule(b.cwd, b.ignore) : null),
    // Several cubes: the ones the app knows, a session put on one of them (or on none), a cube's mode.
    cubes: (b) => tmOne.setCubes(b.ids),
    assign: (b) => (typeof b.key === 'string' ? tmOne.assign(b.key, typeof b.cube === 'string' ? b.cube : null) : null),
    'cube-magnet': (b) => (typeof b.id === 'string' ? tmOne.setCubeMagnet(b.id, b.on) : null),
    'cube-mode': (b) => (typeof b.id === 'string' ? tmOne.setCubeMode(b.id, b.mode) : null),
  };
  /** Changes a setting and saves it. Returns the new display, or null for an invalid request. */
  function apply(name, body) {
    const display = SETTINGS[name] ? SETTINGS[name](body || {}) : null;
    if (display) save();
    return display;
  }

  // ---------------------------------------------------------------- routes
  const server = http.createServer(async (req, res) => {
    if (foreign(req)) return json(res, 403, { error: 'request from another site rejected' });
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    // Hook: reply right away (200, empty body = success) so the agent is never slowed down.
    if (p === '/hook' && req.method === 'POST') {
      const body = await readBody(req);
      res.writeHead(200); res.end();
      let ev; try { ev = JSON.parse(body); } catch { return; }
      if (ev && typeof ev === 'object') tmOne.hook(ev, url.searchParams.get('agent') || 'claude');
      return;
    }

    if (p === '/state') {
      let q = Object.fromEntries(url.searchParams);
      if (req.method === 'POST') { try { q = { ...q, ...JSON.parse(await readBody(req) || '{}') }; } catch { /* empty body */ } }
      const state = q.s || q.state;
      if (!state) return json(res, 400, { error: `missing parameter s (${[...STATES, 'end'].join('|')})` });
      const display = tmOne.signal({ agent: q.agent || 'other', session: q.session || 'default', state, cwd: q.cwd || '', source: 'signal' });
      return display ? json(res, 200, display) : json(res, 400, { error: `unknown state: ${state}` });
    }

    if (p === '/api/state') return json(res, 200, tmOne.display());

    if (req.method === 'GET') return json(res, 404, { error: 'not found' });
    res.writeHead(405); res.end();
  });

  return {
    tmOne,
    server,
    apply,
    /** Resolves with the port once listening; rejects on EADDRINUSE and the like. Can be called again after a failure. */
    listen(port = config.PORT) {
      return new Promise((resolve, reject) => {
        const fail = (e) => reject(e);
        server.once('error', fail);
        server.listen(port, '127.0.0.1', () => { server.off('error', fail); resolve(server.address().port); });
      });
    },
    close() {
      clearInterval(sweeper);
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--port');
  const port = Number((i >= 0 && args[i + 1]) || process.env.TMONE_PORT || config.PORT);
  const time = () => new Date().toLocaleTimeString('en-GB');
  createHub({ log: (line) => console.log(`[${time()}] ${line}`) }).listen(port).then(() => {
    console.log(`\n  TM-ONE — local hub, without the app (development)\n  ▸ Hook: POST http://localhost:${port}/hook?agent=claude\n  ▸ Generic signal: http://localhost:${port}/state?s=thinking&agent=cursor&session=test\n`);
  }, (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use: the TM-ONE app may be running. Quit it, or start with --port 4748.` : e.message);
    process.exit(1);
  });
}

module.exports = { createHub };
