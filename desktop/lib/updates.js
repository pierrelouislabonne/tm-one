'use strict';
/**
 * Tells when a newer TM-ONE is out: the repository's latest GitHub release, compared to this
 * app's version. A release is a tag vX.Y.Z with the .dmg attached (.github/workflows/release.yml).
 *
 * It only says so and points at the .dmg: installing stays by hand until the app is signed with
 * an Apple Developer ID, since macOS won't let an app signed ad hoc update itself (README, Packaging).
 */
const LATEST = (repo) => `https://api.github.com/repos/${repo}/releases/latest`;
const EVERY = 6 * 60 * 60e3;  // GitHub allows 60 unauthenticated requests an hour per address

/** "owner/name" from package.json's "repository" ("github:owner/name", a URL, or { url }). */
function repoOf(repository) {
  const s = String((repository && repository.url) || repository || '');
  const m = /^(?:github:)?([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(s) || /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(s);
  return m ? m[1] : null;
}

/** [major, minor, patch] from "v0.2.0" or "0.2.0", or null. */
function parse(version) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version || '').trim());
  return m ? m.slice(1).map(Number) : null;
}

/** True when `candidate` is a later version than `current`. */
function newer(candidate, current) {
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** The .dmg for this processor (TM-ONE-0.2.0-arm64.dmg), or null. */
function dmgFor(assets, arch) {
  const dmgs = (assets || []).filter((a) => /\.dmg$/i.test(a.name || ''));
  const mine = dmgs.find((a) => a.name.toLowerCase().endsWith(`-${arch}.dmg`));
  if (mine) return mine;
  // A .dmg that names no processor (a universal build) fits any Mac.
  return dmgs.find((a) => !/-(arm64|x64)\.dmg$/i.test(a.name)) || null;
}

/**
 * The newer release, or null (none yet, the same or older).
 * Returns { version, page, download }: download is the .dmg, or the release page when none fits.
 * Offline or rate-limited: null too, or an error with `strict` (someone asked to check).
 */
async function check({ repo, current, arch = process.arch, fetch = globalThis.fetch, strict = false } = {}) {
  if (!repo) return null;
  try {
    const r = await fetch(LATEST(repo), {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TM-ONE' },
      signal: AbortSignal.timeout(10e3),
    });
    if (r.status === 404) return null;  // no release yet
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const release = await r.json();
    if (!release || release.draft || release.prerelease || !newer(release.tag_name, current)) return null;
    const dmg = dmgFor(release.assets, arch);
    const version = parse(release.tag_name).join('.');
    return { version, page: release.html_url, download: dmg ? dmg.browser_download_url : release.html_url };
  } catch (e) {
    if (strict) throw e;
    return null;
  }
}

/** Checks now, then every `every` ms. onUpdate(update | null) after each check. Returns stop(). */
function watch({ repo, current, onUpdate, every = EVERY, checker = check } = {}) {
  let timer = null;
  let stopped = false;
  async function tick() {
    const update = await checker({ repo, current });
    if (stopped) return;
    if (onUpdate) onUpdate(update);
    timer = setTimeout(tick, every);
    if (timer.unref) timer.unref();
  }
  tick();
  return () => { stopped = true; clearTimeout(timer); };
}

module.exports = { check, watch, newer, parse, dmgFor, repoOf, LATEST };
