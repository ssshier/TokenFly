'use strict';

const { execFileSync } = require('node:child_process');
const { join } = require('node:path');

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (process.env.CSC_LINK || process.env.CSC_NAME) return;

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = join(context.appOutDir, appName);

  // Remove any Finder/quarantine xattrs that would cause codesign to fail.
  try {
    execFileSync('/usr/bin/xattr', ['-cr', appPath], { stdio: 'inherit' });
  } catch {
    // Ignore if no extended attributes are present.
  }

  console.log(`  • ad-hoc signing macOS bundle  app=${appPath}`);
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
};
