'use strict';

const { realpath } = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { names, uuid, folderKey } = require('./model');
const { t } = require('./i18n');
const git = promisify(execFile);

const newCommands = {
  codex: 'chatgpt.newCodexPanel',
  claude: 'claude-vscode.editor.open'
};

async function canResumeClaude(root, folder) {
  if (!root || !folder) return false;
  if (folderKey(root) === folderKey(folder)) return true;
  try {
    const [project, target] = await Promise.all([realpath(root), realpath(folder)]);
    if (folderKey(project) === folderKey(target)) return true;
    const { stdout } = await git('git', ['-C', project, 'worktree', 'list', '--porcelain', '-z'],
      { timeout: 3000, windowsHide: true });
    return stdout.split('\0').some(line => line.startsWith('worktree ') && folderKey(line.slice(9)) === folderKey(target));
  } catch {
    return false;
  }
}

function createLauncher(vscode, tabs, editors = Object.keys(names)) {
  const { commands, window, ViewColumn, Uri } = vscode;
  async function launch(provider) {
    if (!Object.hasOwn(newCommands, provider) || !editors.includes(provider)) return;
    await commands.executeCommand(newCommands[provider]);
  }
  async function choose() {
    if (!editors.length) return window.showWarningMessage(t('hostInstallEditor'));
    if (editors.length === 1) return launch(editors[0]);
    const picked = await window.showQuickPick(
      editors.map(provider => ({ label: names[provider], provider })),
      { title: t('hostNewSession'), placeHolder: t('hostPickEditor') }
    );
    if (picked) await launch(picked.provider);
  }

  async function open(session, primaryRoot, beside = false) {
    if (!session || !uuid.test(session.id)) throw new Error(t('hostInvalidSession'));
    if (!editors.includes(session.provider)) {
      await window.showWarningMessage(t('hostInstallProvider', { provider: names[session.provider] }));
      return false;
    }
    const column = beside ? ViewColumn.Beside : ViewColumn.Active;
    if (session.provider === 'codex') {
      const uri = Uri.from({ scheme: 'openai-codex', authority: 'route', path: '/local/' + session.id });
      const editor = 'chatgpt.conversationEditor';
      const existing = window.tabGroups.all.find(group => group.tabs.some(tab =>
        tab.input?.viewType === editor && tab.input.uri?.toString() === uri.toString()));
      await commands.executeCommand('vscode.openWith', uri, editor,
        { viewColumn: existing?.viewColumn ?? column, preserveFocus: false, preview: false });
      return;
    }
    if (session.provider !== 'claude') return;
    if (!session.cwd) throw new Error(t('hostCheckFolder'));
    if (!await canResumeClaude(primaryRoot, session.cwd)) {
      const action = t('hostOpenFolder');
      const answer = await window.showInformationMessage(
        t('hostResumeClaude', { folder: session.cwd }), action
      );
      if (answer === action) {
        const current = vscode.workspace?.workspaceFolders?.[0]?.uri;
        const file = Uri.file(session.cwd);
        const folder = current?.scheme === 'vscode-remote' ? current.with({ path: file.path, query: '', fragment: '' }) : file;
        await commands.executeCommand('vscode.openFolder', folder, { forceNewWindow: true });
      }
      return false;
    }
    const reveal = () => commands.executeCommand('claude-vscode.editor.open', session.id, undefined, column,
      undefined, true, { programmatic: 'pin-to-panel' });
    await (tabs ? tabs.revealClaude(session, reveal) : reveal());
  }
  return { choose, launch, open };
}

module.exports = { createLauncher, canResumeClaude };
