'use strict';
/**
 * The cube's states, in one place: the hub, the app, its menu and its window all read them here.
 * The firmware keeps the same list, in the same order (firmware/tm-one/tm-one.ino, NAMES): checked
 * by test/firmware.test.js.
 */

// Least to most urgent: an agent at work (or waiting for the user) always wins over one that has
// finished, and a turn that died on an error wins over everything.
const STATES = ['idle', 'done', 'thinking', 'waiting', 'error'];
const PRIORITY = Object.fromEntries(STATES.map((s, i) => [s, i]));
const LABELS = { idle: 'Idle', done: 'Done', thinking: 'Thinking', waiting: 'Waiting', error: 'Error' };
// The sound when a followed session enters the state. An error has the waiting chime: every cube plays it.
const SOUNDS = { error: 'chime', waiting: 'chime', done: 'ding' };
// Why a turn died, from the `error` of Claude Code's StopFailure, in a few words. Anything else: 'unknown'.
// max_output_tokens isn't here: the user only has to say "continue", so it is `waiting` (src/state.js).
const ERRORS = {
  rate_limit: 'Usage limit reached',
  authentication_failed: 'Log in again',
  oauth_org_not_allowed: 'Organization not allowed',
  account_on_hold: 'Account on hold',
  billing_error: 'Billing problem',
  invalid_request: 'Invalid request',
  model_not_found: 'Model not found',
  server_error: 'Service unavailable',
  cloud_credential_error: 'Cloud credentials',
  unknown: 'API error',
};
// The bands mode's limit: the matrix's 8 columns, 2 per band.
const MAX_BANDS = 4;
// The agents the hooks connect, by the name a session carries.
const AGENTS = { claude: 'Claude Code', codex: 'Codex' };

/** Most urgent first, for Array.prototype.sort; stable, so arrival order is kept within a state. */
const byUrgency = (a, b) => PRIORITY[b.state] - PRIORITY[a.state];

module.exports = { STATES, PRIORITY, LABELS, SOUNDS, ERRORS, MAX_BANDS, AGENTS, byUrgency };
