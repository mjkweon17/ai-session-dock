'use strict';

// Install the packaged extension in a disposable VS Code profile.
const fs = require('node:fs');
const path = require('node:path');
const { runTests, runVSCodeCommand } = require('@vscode/test-electron');
const { publisher, name, version } = require('../package.json');

async function main() {
  const vsix = `${publisher}.${name}-${version}.vsix`;
  if (!fs.existsSync(vsix)) throw new Error('Build the VSIX before running this test.');
  const cache = path.resolve('.vscode-test');
  fs.mkdirSync(cache, { recursive: true });
  const root = fs.mkdtempSync(path.join(cache, 'smoke-'));
  const profile = path.join(root, 'profile');
  const probe = path.join(root, 'probe');
  const workspace = path.join(root, 'Sample 프로젝트');
  const dirs = [`--extensions-dir=${path.join(root, 'extensions')}`, `--user-data-dir=${profile}`];
  const options = { version: process.env.VSCODE_TEST_VERSION || 'stable' };
  fs.mkdirSync(probe);
  fs.mkdirSync(workspace);
  fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
  fs.writeFileSync(path.join(profile, 'User/settings.json'), JSON.stringify({
    'aiSessionDock.usageMode': 'off',
    'aiSessionDock.providers': 'claude',
    'aiSessionDock.claudePath': path.join(root, 'absent'),
    'aiSessionDock.claudeSdkPath': path.join(root, 'absent-sdk'),
    'extensions.autoCheckUpdates': false,
    'extensions.autoUpdate': false,
    'telemetry.telemetryLevel': 'off'
  }));
  // Keep the development host distinct so that the dock must load from the VSIX.
  fs.writeFileSync(path.join(probe, 'package.json'), JSON.stringify({
    name: 'dock-smoke-test', publisher: 'test', version: '0.0.1', engines: { vscode: '^1.100.0' }
  }));
  const install = await runVSCodeCommand([...dirs, '--install-extension', vsix], options);
  console.log(install.stdout);
  await runTests({
    ...options,
    extensionDevelopmentPath: probe,
    extensionTestsPath: path.resolve(__dirname, 'installed.cjs'),
    launchArgs: [...dirs, '--disable-gpu', '--disable-telemetry', workspace],
    extensionTestsEnv: {
      CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
      CODEX_HOME: path.join(root, 'codex')
    }
  });
}

main().catch(error => { console.error(error); process.exitCode = 1; });
