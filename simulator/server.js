#!/usr/bin/env node
'use strict';
/**
 * TM-ONE — virtual cube.
 *
 * Exposes the same interface as the future cube (XIAO ESP32-S3):
 *   POST /hook?agent=claude      JSON body of a Claude Code HTTP hook
 *   GET  /state?s=thinking&agent=codex&session=xyz&cwd=/path   generic signal (curl)
 * and a web page that shows the cube: http://localhost:4747
 *
 * No dependencies. Node 18+.
 *   node simulator/server.js [--port 4747] [--lan]
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { TmOne } = require('../src/state');

const args = process.argv.slice(2);
const arg = (name, fallback) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const PORT = Number(arg('--port', process.env.TMONE_PORT || 4747));
const HOST = args.includes('--lan') ? '0.0.0.0' : '127.0.0.1';
// When started by the plugin, the cube keeps its settings in TMONE_DATA_DIR (~/.tm-one): the plugin folder changes on every update.
const DATA_DIR = process.env.TMONE_DATA_DIR || __dirname;
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.local.json');
const PUBLIC = path.join(__dirname, 'public');
const MAX_BODY = 8 * 1024 * 1024;  // PreToolUse may carry a large file (Write): read it, then discard it

// ---------------------------------------------------------------- state
let settings = {};
try { settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { /* first run */ }
const tmOne = new TmOne(settings);

function save() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(SETTINGS_FILE, JSON.stringify(tmOne.exportSettings(), null, 2)); } catch (e) { console.error('Settings not saved:', e.message); }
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
setInterval(() => tmOne.sweep(), 15e3).unref();
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25e3).unref();

// ---------------------------------------------------------------- log
const time = () => new Date().toLocaleTimeString('en-GB');
function log(agent, cwd, state, source) {
  const project = cwd ? path.basename(cwd) : '';
  console.log(`[${time()}] ${agent.padEnd(7)} ${project.padEnd(18).slice(0, 18)} → ${state}${source ? `  (${source})` : ''}`);
}

// ---------------------------------------------------------------- HTTP helpers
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
// A page from another site must not be able to drive the cube (hooks don't send an Origin header).
function originRejected(req) {
  const o = req.headers.origin;
  if (!o) return false;
  try { const u = new URL(o); return !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && u.host !== req.headers.host; } catch { return true; }
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

// ---------------------------------------------------------------- routes
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  if (req.method !== 'GET' && originRejected(req)) return json(res, 403, { error: 'origin rejected' });

  // Claude Code HTTP hook: reply right away (200, empty body = success) so the agent is never slowed down.
  if (p === '/hook' && req.method === 'POST') {
    const body = await readBody(req);
    res.writeHead(200); res.end();
    let ev; try { ev = JSON.parse(body); } catch { return; }
    const agent = url.searchParams.get('agent') || 'claude';
    const before = tmOne.sessions.get(`${agent}:${ev.session_id}`)?.state;
    tmOne.hook(ev, agent);
    const after = tmOne.sessions.get(`${agent}:${ev.session_id}`)?.state || (ev.hook_event_name === 'SessionEnd' ? 'end' : undefined);
    if (after && after !== before) log(agent, ev.cwd, after, ev.hook_event_name);
    return;
  }

  // Generic signal: /state?s=thinking&agent=codex&session=abc&cwd=/path
  if (p === '/state') {
    let q = Object.fromEntries(url.searchParams);
    if (req.method === 'POST') { try { q = { ...q, ...JSON.parse(await readBody(req) || '{}') }; } catch { /* empty body */ } }
    const state = q.s || q.state;
    if (!state) return json(res, 400, { error: 'missing parameter s (idle|thinking|waiting|done|end)' });
    const display = tmOne.signal({ agent: q.agent || 'other', session: q.session || 'default', state, cwd: q.cwd || '', source: 'signal' });
    if (!display) return json(res, 400, { error: `unknown state: ${state}` });
    log(q.agent || 'other', q.cwd, state, 'signal');
    return json(res, 200, display);
  }

  if (p === '/api/state') return json(res, 200, tmOne.display());

  if (p === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(`event: state\ndata: ${JSON.stringify(tmOne.display())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (req.method === 'POST' && ['/api/track', '/api/rule', '/api/mode'].includes(p)) {
    let b = {}; try { b = JSON.parse(await readBody(req) || '{}'); } catch { return json(res, 400, { error: 'invalid JSON' }); }
    let display = null;
    if (p === '/api/track') display = tmOne.setTracking(b.key, b.track);
    if (p === '/api/rule') display = tmOne.setProjectRule(b.cwd, b.ignore);
    if (p === '/api/mode') display = tmOne.setMode(b.mode);
    if (!display) return json(res, 400, { error: 'invalid request' });
    save();
    return json(res, 200, display);
  }

  // Page files
  if (req.method === 'GET') {
    const file = path.join(PUBLIC, p === '/' ? 'index.html' : p);
    if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
    return fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  }

  res.writeHead(405); res.end();
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. A simulator may already be running, or start with --port 4748.`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`\n  TM-ONE — virtual cube\n  ▸ Cube page: http://localhost:${PORT}\n  ▸ Claude Code hook: POST http://localhost:${PORT}/hook\n  ▸ Generic signal: http://localhost:${PORT}/state?s=thinking&agent=codex&session=test\n${HOST === '0.0.0.0' ? '  ▸ Reachable on the local network (--lan)\n' : ''}`);
});

module.exports = server;
