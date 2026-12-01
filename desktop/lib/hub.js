'use strict';
/**
 * Keeps the local hub running (every hook talks to it), follows its live stream and changes its settings.
 *
 * The app does not host the server itself: hooks may already have started one, and it must
 * outlive the app. When it is missing, the app starts it the same way the relay does.
 */
const relay = require('./core').load('hooks/relay');

const { isUp, localPort } = relay;

const BASE = 'http://localhost:4747';
const RESTART_EVERY = 30e3;  // a port held by another program must not make us spawn a server every 2 s

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Splits a Server-Sent Events buffer into complete events. Returns [events, rest]. */
function parseSSE(buffer) {
  const blocks = buffer.split(/\r?\n\r?\n/);
  const rest = blocks.pop();
  const events = [];
  for (const block of blocks) {
    let event = 'message';
    const data = [];
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;
      const i = line.indexOf(':');
      const field = i < 0 ? line : line.slice(0, i);
      const value = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (data.length) events.push({ event, data: data.join('\n') });
  }
  return [events, rest];
}

/** Starts the local hub with the app's own binary: in Electron, ELECTRON_RUN_AS_NODE turns it into Node. */
function startHub(base) {
  const port = localPort(base);
  if (port === null) return Promise.resolve(false);
  return relay.startHub(base, port, { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, process.execPath);
}

/**
 * Follows /api/stream: onState(display), onSound('chime' | 'ding'), onStatus(up).
 * Starts the local hub when nothing answers, and reconnects after `retry` ms. Returns stop().
 */
function follow({ base = BASE, onState, onSound, onStatus, start = startHub, retry = 2000 } = {}) {
  let stopped = false;
  let ctrl = null;
  let lastStart = 0;

  (async () => {
    while (!stopped) {
      try {
        if (!(await isUp(base)) && Date.now() - lastStart > RESTART_EVERY) {
          lastStart = Date.now();
          await start(base);
        }
        ctrl = new AbortController();
        const r = await fetch(`${base}/api/stream`, { signal: ctrl.signal });
        if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
        if (onStatus) onStatus(true);
        const reader = r.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const [events, rest] = parseSSE(buffer);
          buffer = rest;
          for (const e of events) {
            let data;
            try { data = JSON.parse(e.data); } catch { continue; }
            if (e.event === 'state' && onState) onState(data);
            if (e.event === 'sound' && onSound) onSound(data);
          }
        }
      } catch { /* not running, stopped, or aborted */ }
      if (stopped) break;
      if (onStatus) onStatus(false);
      await sleep(retry);
    }
  })();

  return () => { stopped = true; if (ctrl) ctrl.abort(); };
}

/**
 * Sends a request to the hub (no Origin header, so it is accepted) and returns the new display, or null.
 *   post('/api/mode', { mode })  ·  post('/api/track', { key, track })  ·  post('/api/rule', { cwd, ignore })
 *   post('/state', { s, agent, session, cwd })  (test signal)
 */
async function post(path, body, base = BASE) {
  try {
    const r = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(2000),
    });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

module.exports = { follow, parseSSE, startHub, post, BASE };
