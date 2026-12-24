'use strict';

const assert = require('node:assert/strict');
const vscode = require('vscode');
const manifest = require('../package.json');

exports.run = async () => {
  const id = manifest.publisher + '.' + manifest.name;
  const extension = vscode.extensions.getExtension(id);
  assert.ok(extension, 'VSIX was not installed');
  assert.match(extension.extensionUri.path, /\/extensions\/mjkweon17\.ai-session-dock-/i);
  assert.equal(extension.packageJSON.version, manifest.version);
  assert.equal(vscode.workspace.isTrusted, true);
  assert.equal(vscode.workspace.workspaceFolders[0].name.normalize(), 'Sample 프로젝트');
  const setting = key => vscode.workspace.getConfiguration('aiSessionDock').get(key);
  assert.equal(setting('usageMode'), 'off');
  await vscode.commands.executeCommand('aiSessionDock.show');
  assert.ok(extension.isActive);
  const commands = await vscode.commands.getCommands(true);
  for (const { command } of manifest.contributes.commands) assert.ok(commands.includes(command), command);
  await vscode.commands.executeCommand('aiSessionDock.refresh');
  for (const enabled of [true, false]) {
    await vscode.commands.executeCommand('aiSessionDock.togglePrivacy');
    assert.equal(setting('privacyMode'), enabled);
  }
  console.log(`Installed VSIX OK: ${id}@${manifest.version}, VS Code ${vscode.version}, ${process.platform}/${process.arch}`);
};
