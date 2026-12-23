'use strict';

const { realpath } = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { names, uuid } = require('./model');
const git = promisify(execFile);

const newCommands = {
  codex: 'chatgpt.newCodexPanel',
  claude: 'claude-vscode.editor.open'
};

async function canResumeClaude(root, folder) {
  if (!root || !folder) return false;
  if (root === folder) return true;
  try {
    const [project, target] = await Promise.all([realpath(root), realpath(folder)]);
    if (project === target) return true;
    const { stdout } = await git('git', ['-C', project, 'worktree', 'list', '--porcelain', '-z'],
      { timeout: 3000, windowsHide: true });
    return stdout.split('\0').includes('worktree ' + target);
  } catch {
    return false;
  }
}

function createLauncher(vscode, tabs) {
  const { commands, window, ViewColumn, Uri } = vscode;
  async function launch(provider) {
    if (!Object.hasOwn(newCommands, provider)) return;
    await commands.executeCommand(newCommands[provider]);
  }
  async function choose() {
    const picked = await window.showQuickPick(
      Object.entries(names).map(([provider, label]) => ({ label, provider })),
      { title: '새 세션', placeHolder: '대화를 시작할 확장을 선택하세요.' }
    );
    if (picked) await launch(picked.provider);
  }

  async function open(session, primaryRoot, beside = false) {
    if (!session || !uuid.test(session.id)) throw new Error('세션 ID를 확인할 수 없습니다.');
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
    if (!session.cwd) throw new Error('Claude Code에서 대화가 저장된 폴더를 확인하세요.');
    if (!await canResumeClaude(primaryRoot, session.cwd)) {
      const action = '폴더를 새 창에서 열기';
      const answer = await window.showInformationMessage(
        'Claude Code에서 이 대화를 이어가려면 원래 폴더를 연 뒤 AI Session Dock에서 다시 선택하세요. ' + session.cwd, action
      );
      if (answer === action) await commands.executeCommand('vscode.openFolder', Uri.file(session.cwd), { forceNewWindow: true });
      return false;
    }
    const reveal = () => commands.executeCommand('claude-vscode.editor.open', session.id, undefined, column,
      undefined, true, { programmatic: 'pin-to-panel' });
    await (tabs ? tabs.revealClaude(session, reveal) : reveal());
  }
  return { choose, launch, open };
}

module.exports = { createLauncher, canResumeClaude };
