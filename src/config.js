'use strict';
/**
 * Where TM-ONE lives on this computer, and where its parts reach each other.
 * Shared by hooks/ (relay, installer), hub/ and desktop/. No dependencies.
 */
const os = require('os');
const path = require('path');

const PORT = 4747;
const BASE = `http://localhost:${PORT}`;
// The names a request to the hub may use for it: anything else is another site (DNS rebinding).
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** ~/.tm-one (or TMONE_DATA_DIR): the hub's settings, the copy the hooks run, firmware backups. */
function dataDir({ env = process.env, home = os.homedir() } = {}) {
  return env.TMONE_DATA_DIR || path.join(home, '.tm-one');
}

/** The configuration folders of Claude Code and Codex. */
function toolDirs({ env = process.env, home = os.homedir() } = {}) {
  return {
    claude: env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
    codex: env.CODEX_HOME || path.join(home, '.codex'),
  };
}

module.exports = { PORT, BASE, LOOPBACK, dataDir, toolDirs };
