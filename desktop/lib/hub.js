'use strict';
/**
 * Runs the local hub inside the app: every hook talks to it on localhost:4747, and the app drives
 * the cube from it. Once the app has quit, nothing listens: the hooks give up quietly, and the
 * agents aren't followed until the app is opened again.
 *
 * When the port is taken (`npm start` from a clone, or a hub left by an older version), it tries
 * again every few seconds, and reports it through onStatus(false, message) meanwhile.
 */
const core = require('./core');

const { createHub } = core.load('hub/server');
const { PORT } = core.load('src/config');

/**
 * onState(display) · onSound('chime' | 'ding', { <cube id>: 'chime' | 'ding' }) · onStatus(up, message)
 * onSound's second argument: the sound for each cube, from the sessions put on it (src/state.js).
 * Returns { display(), apply(name, body), stop(), up }.
 */
function run({ port = PORT, dataDir, log = null, retry = 5000, onState, onSound, onStatus } = {}) {
  const hub = createHub({ ...(dataDir ? { dataDir } : {}), log });
  hub.tmOne.onChange((display, sound, sounds = {}) => {
    if (onState) onState(display);
    if ((sound || Object.keys(sounds).length) && onSound) onSound(sound, sounds);
  });
  let up = false;
  let stopped = false;
  let timer = null;

  async function attempt() {
    try {
      await hub.listen(port);
      up = true;
      if (onStatus) onStatus(true, null);
    } catch (e) {
      if (stopped) return;
      if (onStatus) {
        onStatus(false, e.code === 'EADDRINUSE'
          ? `Port ${port} is used by another program. TM-ONE tries again every ${Math.round(retry / 1000)} s.`
          : e.message);
      }
      timer = setTimeout(attempt, retry);
    }
  }
  attempt();

  return {
    display: () => hub.tmOne.display(),
    apply: hub.apply,
    stop() { stopped = true; clearTimeout(timer); up = false; return hub.close(); },
    get up() { return up; },
  };
}

module.exports = { run };
