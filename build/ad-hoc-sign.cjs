// Runs after electron-builder packs the app. An Apple-silicon Mac will not open
// an app with no signature at all, so on a Mac this gives it an "ad hoc" one:
// not an identity, just enough to run on the Mac that built it and, after the
// steps in the README, on others. It does nothing on other systems.

const { execFileSync } = require('node:child_process');
const { join } = require('node:path');

exports.default = async function adHocSign(context) {
  if (context.electronPlatformName !== 'darwin' || process.platform !== 'darwin') return;
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
