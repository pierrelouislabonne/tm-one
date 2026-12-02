#!/usr/bin/env node
'use strict';
/**
 * Prepares a release: sets the version everywhere, runs the tests, commits and tags it. It stops
 * first when the cube's firmware changed since the last release but kept its version (scripts/firmware.js).
 * Pushing the tag publishes it (.github/workflows/release.yml), and the installed apps offer it.
 *
 *   npm run release -- 0.2.0
 *   git push origin main --tags
 */
const { execFileSync } = require('child_process');
const path = require('path');
const { newer } = require('../desktop/lib/updates');
const firmware = require('./firmware');

const ROOT = path.join(__dirname, '..');

function fail(message) {
  console.error(message);
  process.exit(1);
}

function run(cmd, args, { cwd = ROOT, show = false } = {}) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', show ? 'inherit' : 'pipe', 'inherit'] });
}

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version || '')) fail('Usage: npm run release -- <x.y.z>');
const current = require('../package.json').version;
if (!newer(version, current)) fail(`${version} doesn't come after the current version, ${current}.`);
if (run('git', ['branch', '--show-current']).trim() !== 'main') fail('Release from main.');
if (run('git', ['status', '--porcelain']).trim()) fail('Commit or stash your changes first: the release commit holds the version only.');
let previous = '';
try { previous = run('git', ['describe', '--tags', '--abbrev=0']).trim(); } catch { /* the first release */ }
try {
  const plan = firmware.check(previous);
  console.log(plan === 'reuse' ? `Firmware unchanged since ${previous}: the release reuses it.` : 'Firmware changed: the release compiles it.');
} catch (e) {
  fail(e.message);
}

run('npm', ['version', version, '--no-git-tag-version']);
run('npm', ['version', version, '--no-git-tag-version'], { cwd: path.join(ROOT, 'desktop') });
try {
  run('npm', ['test'], { show: true });
} catch {
  fail(`Tests failed: the version is set to ${version} in package.json and desktop/, nothing is committed.`);
}
run('git', ['add', 'package.json', 'desktop/package.json', 'desktop/package-lock.json']);
run('git', ['commit', '-m', `build: release ${version}`]);
run('git', ['tag', '-a', `v${version}`, '-m', `TM-ONE ${version}`]);
console.log(`\nTagged v${version}. To publish it: git push origin main --tags`);
