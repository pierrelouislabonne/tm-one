'use strict';
/**
 * Where the rest of TM-ONE lives: hooks/ (installer, relay), hub/ and src/.
 *
 * In the repository, it sits next to desktop/. The packaged app carries a copy in its resources
 * (Contents/Resources/core, see "extraResources" in package.json), as plain files: the app runs
 * the hub from there, and the installer copies what the hooks run to ~/.tm-one/app.
 */
const fs = require('fs');
const path = require('path');

const REPO = path.join(__dirname, '..', '..');

/** `resources`: Electron's process.resourcesPath, undefined outside Electron. */
function coreRoot(resources = process.resourcesPath) {
  const packaged = resources ? path.join(resources, 'core') : null;
  return packaged && fs.existsSync(path.join(packaged, 'hooks', 'installer.js')) ? packaged : REPO;
}

const ROOT = coreRoot();

module.exports = {
  ROOT,
  coreRoot,
  /** require('hooks/installer'), from wherever TM-ONE lives. */
  load: (name) => require(path.join(ROOT, name)),
};
