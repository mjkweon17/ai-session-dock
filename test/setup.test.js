'use strict';

require('../src/i18n').setLanguage('ko');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { detect, checkSetup } = require('../src/setup');
const { folderKey, folderVariants } = require('../src/model');
const { contributes } = require('../package.json');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(tmpdir(), 'session dock '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const settings = {}, installed = {};
  const vscode = {
    workspace: { getConfiguration: () => ({ get: name => settings[name] }) },
    extensions: { getExtension: name => installed[name] },
    env: { remoteName: 'ssh-remote' }
  };
  const context = { extension: { id: 'test.dock' }, globalStorageUri: { fsPath: home } };
  const env = { HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'other') };
  return { home, env, settings, installed, vscode, get: (lookup = () => undefined) =>
    detect(vscode, context, [home], env, lookup) };
}

test('auto distinguishes no tools, extension, bare CLI, and a relocated Claude history', t => {
  const { home, installed, env, get } = fixture(t);
  assert.deepEqual(get().providers, []);
  installed['openai.chatgpt'] = { extensionPath: home };
  assert.deepEqual(get().editors, ['codex']);
  delete installed['openai.chatgpt'];
  const cli = get(key => key === 'codex' ? path.join(home, 'codex') : undefined);
  assert.deepEqual(cli.providers, ['codex']);
  assert.deepEqual(cli.editors, []);
  fs.mkdirSync(path.join(env.CLAUDE_CONFIG_DIR, 'projects'), { recursive: true });
  assert.deepEqual(get().providers, ['claude']);
});

test('machine settings override availability and pass trimmed paths to their own clients', t => {
  const { settings, installed, home, get } = fixture(t);
  for (const name of ['providers', 'codexPath', 'codexMcpEnv', 'claudePath', 'claudeSdkPath']) {
    assert.equal(contributes.configuration.properties['aiSessionDock.' + name].scope, 'machine');
  }
  installed['openai.chatgpt'] = installed['anthropic.claude-code'] = { extensionPath: home };
  settings['aiSessionDock.providers'] = 'claude';
  settings['aiSessionDock.claudePath'] = '  ' + home + ' ';
  settings['aiSessionDock.claudeSdkPath'] = path.join(home, 'sdk.mjs');
  const result = get((key, opts) => opts.configured);
  assert.deepEqual(result.providers, ['claude']);
  assert.deepEqual(result.editors, ['claude']);
  assert.deepEqual(result.options.claude, { binary: home, sdkPath: path.join(home, 'sdk.mjs'), storagePath: home });
  settings['aiSessionDock.providers'] = 'codex';
  assert.deepEqual(get().providers, ['codex']);
  settings['aiSessionDock.providers'] = 'both';
  assert.deepEqual(get().providers, ['codex', 'claude']);
});

test('Check Setup reports missing SDK and host without leaking paths or launching clients', async t => {
  const { vscode, settings, home, get } = fixture(t);
  settings['aiSessionDock.claudeSdkPath'] = path.join(home, 'not-installed.mjs');
  let invoked;
  vscode.window = { showInformationMessage: (name, { detail }, action) => {
    assert.match(detail, /ssh-remote/);
    assert.match(detail, /SDK 지정 경로 확인 필요/);
    assert.ok(!detail.includes(home));
    return action;
  } };
  vscode.commands = { executeCommand: (...args) => { invoked = args; } };
  await checkSetup(vscode, get());
  assert.deepEqual(invoked, ['workbench.action.openSettings', '@ext:test.dock']);
});

test('Windows workspace queries include only variants of that directory and preserve POSIX case', () => {
  const win = path.win32;
  const key = folderKey('c:/Demo/Project', win);
  assert.equal(key, folderKey('C:\\demo\\project\\', win));
  assert.notEqual(key, folderKey('C:/demo/project/sub', win));
  assert.notEqual(folderKey('/demo', path.posix), folderKey('/Demo', path.posix));
  assert.deepEqual(folderVariants('/Demo', path.posix), ['/Demo']);
  const variants = folderVariants('\\\\?\\C:\\Demo\\Project', win);
  assert.ok(variants.includes('c:\\Demo\\Project'));
  assert.ok(variants.includes('C:\\Demo\\Project'));
  assert.ok(variants.every(dir => folderKey(dir, win) === key));
  const unc = folderVariants('\\\\?\\UNC\\host\\share\\demo', win);
  assert.ok(unc.includes('\\\\host\\share\\demo'));
  assert.equal(new Set(unc.map(dir => folderKey(dir, win))).size, 1);
});

test('Codex MCP reads only currently configured extra environment names for each check', t => {
  const { settings, get } = fixture(t);
  settings['aiSessionDock.codexMcpEnv'] = ['SERVER_VAR'];
  const { codex, claude } = get().options;
  assert.deepEqual(codex.getMcpEnv(), ['SERVER_VAR']);
  assert.equal(claude.getMcpEnv, undefined);
  settings['aiSessionDock.codexMcpEnv'] = [];
  assert.deepEqual(codex.getMcpEnv(), []);
});

test('Windows drive and share roots stay absolute when the long-path prefix is present', () => {
  const win = path.win32;
  for (const root of ['C:\\', '\\\\host\\share\\']) {
    const encoded = win.toNamespacedPath(root);
    const key = folderKey(root, win);
    for (const input of [root, encoded, win.resolve(encoded)]) {
      assert.equal(folderKey(input, win), key);
      const variants = folderVariants(input, win);
      assert.ok(variants.includes(root));
      assert.ok(variants.includes(encoded));
      assert.ok(variants.every(dir => win.isAbsolute(dir) && folderKey(dir, win) === key));
      assert.ok(!variants.includes('C:'));
    }
  }
});
