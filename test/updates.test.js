'use strict';
// Update checks (desktop/lib/updates.js) and the release they rely on.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const updates = require('../desktop/lib/updates');

const ROOT = path.join(__dirname, '..');
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A GitHub API that answers `status` with `body`, and records the requests. */
function github(status, body) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (status === 'offline') throw new TypeError('fetch failed');
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };
  return { fetch, calls };
}

const RELEASE = {
  tag_name: 'v0.2.0',
  html_url: 'https://github.com/o/r/releases/tag/v0.2.0',
  assets: [
    { name: 'TM-ONE-0.2.0-arm64.dmg', browser_download_url: 'https://github.com/o/r/releases/download/v0.2.0/TM-ONE-0.2.0-arm64.dmg' },
    { name: 'TM-ONE-0.2.0-arm64.dmg.blockmap', browser_download_url: 'https://x/blockmap' },
  ],
};

test('updates: versions compared as numbers', () => {
  assert.deepEqual(updates.parse('v0.10.2'), [0, 10, 2]);
  assert.equal(updates.parse('latest'), null);
  assert.equal(updates.newer('v0.10.0', '0.9.9'), true, '10 > 9, not "1" < "9"');
  assert.equal(updates.newer('0.2.0', '0.2.0'), false);
  assert.equal(updates.newer('0.1.9', '0.2.0'), false);
  assert.equal(updates.newer('nonsense', '0.1.0'), false);
});

test('updates: the repository, from package.json', () => {
  assert.equal(updates.repoOf('github:pierrelouislabonne/tm-one'), 'pierrelouislabonne/tm-one');
  assert.equal(updates.repoOf({ url: 'https://github.com/o/r.git' }), 'o/r');
  assert.equal(updates.repoOf('git@github.com:o/r.git'), 'o/r');
  assert.equal(updates.repoOf(undefined), null);
  assert.equal(updates.repoOf(read('desktop/package.json').repository), 'pierrelouislabonne/tm-one', 'the app knows where to look');
});

test('updates: a newer release points at the .dmg for this Mac', async () => {
  const gh = github(200, RELEASE);
  const u = await updates.check({ repo: 'o/r', current: '0.1.1', arch: 'arm64', fetch: gh.fetch });
  assert.deepEqual(u, { version: '0.2.0', page: RELEASE.html_url, download: RELEASE.assets[0].browser_download_url });
  assert.equal(gh.calls[0].url, 'https://api.github.com/repos/o/r/releases/latest');
  assert.equal(gh.calls[0].init.headers['User-Agent'], 'TM-ONE', 'GitHub requires one; nothing personal in it');
  const intel = await updates.check({ repo: 'o/r', current: '0.1.1', arch: 'x64', fetch: gh.fetch });
  assert.equal(intel.download, RELEASE.html_url, 'no .dmg for this processor: the release page');
});

test('updates: nothing to offer, and a failed check stays quiet unless asked', async () => {
  const check = (status, body, opts = {}) => updates.check({ repo: 'o/r', current: '0.2.0', fetch: github(status, body).fetch, ...opts });
  assert.equal(await check(200, RELEASE), null, 'already up to date');
  assert.equal(await check(200, { ...RELEASE, tag_name: 'v0.3.0', prerelease: true }), null, 'a prerelease is not offered');
  assert.equal(await check(404, { message: 'Not Found' }), null, 'no release yet');
  assert.equal(await check(403, {}), null, 'rate-limited: quiet in the background');
  assert.equal(await check('offline'), null);
  await assert.rejects(check(403, {}, { strict: true }), /GitHub answered 403/, 'Check for updates… says why');
  await assert.rejects(check('offline', null, { strict: true }), /fetch failed/);
  assert.equal(await check(404, {}, { strict: true }), null, 'no release yet is not an error');
  assert.equal(await updates.check({ repo: null, current: '0.1.0' }), null);
});

test('updates: checked at once, then again, until stopped', async () => {
  const seen = [];
  let calls = 0;
  const stop = updates.watch({ repo: 'o/r', current: '0.1.0', every: 10, checker: async () => { calls += 1; return calls === 2 ? { version: '0.2.0' } : null; }, onUpdate: (u) => seen.push(u && u.version) });
  await wait(45);
  stop();
  const after = calls;
  await wait(30);
  assert.deepEqual(seen.slice(0, 2), [null, '0.2.0']);
  assert.equal(calls, after, 'stopped');
});

test('release: one version for the whole project', () => {
  const v = read('package.json').version;
  assert.equal(read('desktop/package.json').version, v, 'the app reports this one: update checks compare it');
  assert.equal(read('desktop/package-lock.json').version, v);
  assert.equal(read('desktop/package-lock.json').packages[''].version, v);
  assert.match(read('desktop/package.json').scripts.dist, /--publish never/, 'the workflow publishes, not electron-builder');
  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(workflow, /tags: \['v\*'\]/);
  assert.match(workflow, /gh release create "\$GITHUB_REF_NAME" desktop\/dist\/\*\.dmg/);
});

test('release: refuses a version that is missing or not after the current one, before touching anything', () => {
  const script = path.join(ROOT, 'scripts', 'release.js');
  const runIt = (arg) => {
    try { execFileSync(process.execPath, [script, ...(arg ? [arg] : [])], { cwd: ROOT, stdio: 'pipe', encoding: 'utf8' }); return ''; } catch (e) { return e.stderr; }
  };
  assert.match(runIt(), /Usage: npm run release -- <x\.y\.z>/);
  assert.match(runIt('v1.0'), /Usage/);
  assert.match(runIt(read('package.json').version), /doesn't come after the current version/);
});
