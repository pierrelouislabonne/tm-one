#!/usr/bin/env node
'use strict';
/**
 * Installs (or removes) the Claude Code hooks that drive the TM-ONE cube.
 *
 *   node hooks/installer.js                    → all projects (~/.claude/settings.json)
 *   node hooks/installer.js --project ~/Projects/feedae   → a single project (.claude/settings.json)
 *   node hooks/installer.js --url http://tm-one.local/hook   → to the real cube
 *   node hooks/installer.js --uninstall        → removes only the TM-ONE hooks
 *   node hooks/installer.js --dry-run          → prints the result without writing anything
 *   node hooks/installer.js --full             → also adds recent events (API errors, MCP)
 *
 * The existing file is backed up before any change, and other hooks are kept.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

// Core events, available in current Claude Code versions.
const EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse',
  'PermissionRequest', 'Notification', 'Stop', 'SessionEnd',
];
// More recent events (API errors, MCP dialogs): added with --full.
const FULL_EVENTS = ['PostToolUseFailure', 'StopFailure', 'Elicitation'];
const MARKER = 'X-TM-One';

function isTmOne(h) {
  return Boolean(h && h.type === 'http' && h.headers
    && Object.prototype.hasOwnProperty.call(h.headers, MARKER));
}

/** Removes the TM-ONE hooks from a configuration, leaving the others alone. */
function remove(config) {
  const c = JSON.parse(JSON.stringify(config || {}));
  if (!c.hooks) return c;
  for (const ev of Object.keys(c.hooks)) {
    const groups = (c.hooks[ev] || [])
      .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isTmOne(h)) }))
      .filter((g) => g.hooks.length > 0);
    if (groups.length) c.hooks[ev] = groups; else delete c.hooks[ev];
  }
  if (!Object.keys(c.hooks).length) delete c.hooks;
  return c;
}

/** Adds the TM-ONE hooks (replacing any previous installation). */
function add(config, url, full = false) {
  const c = remove(config);
  c.hooks = c.hooks || {};
  for (const ev of full ? [...EVENTS, ...FULL_EVENTS] : EVENTS) {
    c.hooks[ev] = c.hooks[ev] || [];
    c.hooks[ev].push({ hooks: [{ type: 'http', url, timeout: 2, headers: { [MARKER]: '1' } }] });
  }
  return c;
}

function main(argv) {
  const a = argv.slice(2);
  const val = (n) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
  const url = val('--url') || 'http://localhost:4747/hook?agent=claude';
  const project = val('--project');
  const uninstall = a.includes('--uninstall');
  const dryRun = a.includes('--dry-run');
  const full = a.includes('--full');
  const base = project ? path.resolve(project.replace(/^~/, os.homedir())) : os.homedir();
  const file = val('--file') || path.join(base, '.claude', 'settings.json');

  let config = {};
  let exists = false;
  try { config = JSON.parse(fs.readFileSync(file, 'utf8')); exists = true; }
  catch (e) {
    if (e.code !== 'ENOENT') { console.error(`Cannot read ${file}: ${e.message}\nFix this file, then run again.`); process.exit(1); }
  }

  const result = uninstall ? remove(config) : add(config, url, full);

  if (dryRun) { console.log(JSON.stringify(result, null, 2)); return; }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (exists) {
    const backup = `${file}.before-tm-one-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(file, backup);
    console.log(`Backup: ${backup}`);
  }
  fs.writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
  console.log(uninstall
    ? `TM-ONE hooks removed from ${file}`
    : `TM-ONE hooks installed in ${file}\n→ sent to ${url}\nRestart any open Claude Code sessions so they pick them up.`);
}

if (require.main === module) main(process.argv);
module.exports = { add, remove, isTmOne, EVENTS, FULL_EVENTS };
