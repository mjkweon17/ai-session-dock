'use strict';

const vscode = require('vscode');
const path = require('node:path');
const os = require('node:os');
const { existsSync } = require('node:fs');
const { createCodexProvider, createCodexUsage } = require('./codex');
const { createClaudeUsage } = require('./claude-usage');
const { UsagePanel } = require('./usage');
const { McpPanel } = require('./mcp');
const { createCodexMcp } = require('./codex-mcp');
const { createClaudeMcp } = require('./claude-mcp');
const { createClaudeProvider } = require('./claude');
const { createLauncher } = require('./open');
const { SessionTabs } = require('./tabs');
const { SessionList } = require('./controller');
const { page } = require('./page');
const { ActivityMonitor } = require('./activity');

const viewId = 'aiSessionDock.list';

function workspaceRoots() {
  return [...new Set((vscode.workspace.workspaceFolders || []).map(folder => path.resolve(folder.uri.fsPath)))];
}

function codexBinary(folder) {
  const arch = process.arch === 'x64' ? 'x86_64' : process.arch === 'arm64' ? 'aarch64' : process.arch;
  const candidates = [
    folder && path.join(folder, 'bin', process.platform + '-' + arch, 'codex'),
    folder && path.join(folder, 'bin', process.platform + '-' + process.arch, 'codex'),
    path.join(os.homedir(), '.local', 'bin', 'codex')
  ];
  return candidates.find(file => file && existsSync(file)) || 'codex';
}

function activate(context) {
  const subscriptions = context.subscriptions;
  const codex = vscode.extensions.getExtension('openai.chatgpt')?.extensionPath;
  const claude = vscode.extensions.getExtension('anthropic.claude-code')?.extensionPath;
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  const warn = text => vscode.window.showWarningMessage(text);
  let currentView;
  const codexOptions = { binary: codexBinary(codex), cwd: os.homedir() };
  const claudeBinary = claude && path.join(claude, 'resources', 'native-binary', 'claude');
  const send = message => {
    if (currentView?.visible) currentView.webview.postMessage(message);
  };
  const groups = vscode.window.tabGroups;
  const tabs = new SessionTabs(groups, send);
  const launcher = createLauncher(vscode, tabs);
  const claudeOptions = { binary: claudeBinary && existsSync(claudeBinary) ? claudeBinary : undefined };
  const mcp = new McpPanel({
    send, workspaceRoots,
    clients: { codex:createCodexMcp(codexOptions), claude:createClaudeMcp(claudeOptions) }
  });
  const usage = new UsagePanel({
    store: context.globalState,
    send,
    clients: {
      codex: createCodexUsage(codexOptions),
      claude: createClaudeUsage(claudeOptions)
    }
  });
  const list = new SessionList({
    providers: {
      codex: createCodexProvider(codexOptions),
      claude: createClaudeProvider()
    },
    store: context.globalState,
    activity: new ActivityMonitor({
      store: context.globalState,
      onChange: keys => { if (currentView?.visible) list.publishActivity(keys); },
      onCompleted: (provider, at) => usage.completed(provider, at),
      onNew: () => {
        if (!currentView?.visible) list.needsRefresh = true;
        else if (list.pending.size) list.activity.discover();
        else handle({ action: 'refresh' });
      }
    }),
    workspaceRoots,
    launcher,
    send: message => {
      if (currentView?.visible) send(message.type === 'sessions'
        ? { ...message, tabs: tabs.forItems(message.items) } : message);
    },
    askTitle: options => vscode.window.showInputBox(options),
    warn
  });

  async function handle(message) {
    try {
      await list.handle(message);
    } catch (error) {
      if (message.action === 'rename') {
        const detail = String(error?.message || '');
        const safe = /^[가-힣A-Za-z0-9 ,.]{1,145}$/.test(detail);
        warn(safe ? detail : '제목을 저장하지 못했습니다. 목록을 새로 고쳐 확인하세요.');
      } else if (message.action === 'pin') {
        warn('즐겨찾기를 저장하지 못했습니다. 다시 시도하세요.');
      } else {
        warn('세션을 열 수 없습니다. 해당 확장이 이 창에서 활성화되어 있는지 확인하세요.');
      }
    }
  }

  const viewProvider = {
    resolveWebviewView(view) {
      currentView = view;
      const webview = view.webview;
      webview.options = { enableScripts: true, localResourceRoots: [media] };
      let ready = false;
      const receive = webview.onDidReceiveMessage(message => {
        if (currentView !== view || !message) return;
        if (message.action === 'usageReady') {
          ready = true;
          if (view.visible) { mcp.show(); usage.show(); }
          return;
        }
        if (message.action === 'mcpView' || message.action === 'mcpRefresh' || message.action === 'mcpFolder') {
          if (view.visible && vscode.workspace.isTrusted) return mcp.handle(message);
          return;
        }
        if (message.action === 'usageRefresh' || message.action === 'usageView') {
          return usage.handle(message).catch(() => warn('사용량 표시 설정을 저장하지 못했습니다.'));
        }
        return handle(message);
      });
      const visibility = view.onDidChangeVisibility(() => {
        if (currentView !== view) return;
        if (view.visible) {
          handle({ action: 'focus' });
          if (ready) { mcp.show(); usage.show(); }
        } else { mcp.hide(); usage.hide(); }
      });
      view.onDidDispose(() => {
        if (currentView === view) {
          currentView = undefined;
          mcp.hide();
          usage.hide();
        }
        receive.dispose();
        visibility.dispose();
      });
      webview.html = page({
        mediaPath: media.fsPath,
        url: file => webview.asWebviewUri(vscode.Uri.joinPath(media, file)).toString(),
        cspSource: webview.cspSource,
        codex, claude
      });
    }
  };
  const register = vscode.commands.registerCommand;
  const focus = () => vscode.commands.executeCommand(viewId + '.focus');
  subscriptions.push(list, usage, mcp, vscode.window.registerWebviewViewProvider(viewId, viewProvider),
    groups.onDidChangeTabs(() => tabs.changed()),
    groups.onDidChangeTabGroups(() => tabs.changed()),
    register('aiSessionDock.show', focus),
    register('aiSessionDock.new', () => handle({ action: 'new' })),
    register('aiSessionDock.refresh', () => currentView?.visible ? list.refresh() : focus()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      mcp.workspaceChanged();
      list.workspaceChanged();
      if (currentView?.visible) list.refresh();
    }));
}

module.exports = { activate };
