'use strict';
/**
 * electron-builder afterPack hook: signs the app "ad hoc", without an Apple Developer ID.
 *
 * Packaging changes files inside Electron's signed bundle, which breaks its signature: a
 * downloaded copy would then be reported as "damaged" by macOS, with no way to open it.
 * Signed ad hoc, it opens on the Mac that built it, and elsewhere after
 * System Settings › Privacy & Security › Open Anyway (once).
 *
 * With a Developer ID in the keychain (or CSC_LINK / CSC_NAME), electron-builder signs the app
 * again after this hook, properly, and this signature is replaced.
 */
const path = require('path');
const { execFileSync } = require('child_process');

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
