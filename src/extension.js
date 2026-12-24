'use strict';

const vscode = require('vscode');
const path = require('node:path');
const { setLanguage, t, LocalizedError } = require('./i18n');
const { detect, checkSetup } = require('./setup');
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
const { Sidebar } = require('./sidebar');
const { ActivityMonitor, newSessionDirs } = require('./activity');
const { PrivateSessions, resetLocalData, revisionKey } = require('./privacy');

const privacySetting = 'aiSessionDock.privacyMode';
const usageSetting = 'aiSessionDock.usageMode';
const emailSetting = 'aiSessionDock.hideEmail';
const viewId = 'aiSessionDock.list';
const languageSetting = 'aiSessionDock.language';

function workspaceRoots() {
  return [...new Set((vscode.workspace.workspaceFolders || []).map(folder => path.resolve(folder.uri.fsPath)))];
}

function activate(context) {
  const subscriptions = context.subscriptions;
  const updateLanguage = () => setLanguage(vscode.workspace.getConfiguration().get(languageSetting), vscode.env.language);
  updateLanguage();
  const setup = detect(vscode, context, workspaceRoots());
  const { codex, claude } = setup.extensions;
  const { providers, editors, options } = setup;
  const clients = factories => Object.fromEntries(providers.map(key => [key, factories[key](options[key])]));
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  const warn = text => vscode.window.showWarningMessage(text);
  const read = key => vscode.workspace.getConfiguration().get(key);
  let privacy = read(privacySetting) === true ? new PrivateSessions() : undefined;
  const send = message => {
    if (!sidebar.visible) return;
    if (providers.length < 2 && ['sessions', 'usage', 'mcp'].includes(message.type)) {
      message = { ...message, providers };
    }
    if (message.type === 'sessions') {
      const revision = context.globalState.get(revisionKey);
      if (revision) message = { ...message, revision };
    }
    sidebar.send(privacy ? privacy.message(message) : message);
  };
  const groups = vscode.window.tabGroups;
  const tabs = new SessionTabs(groups, send);
  const launcher = createLauncher(vscode, tabs, editors);
  const mcp = new McpPanel({
    send, workspaceRoots,
    async confirm(cwd) {
      if (!sidebar.visible || !vscode.workspace.isTrusted || privacy) return false;
      const allow = t('hostMcpCheck');
      const result = await vscode.window.showWarningMessage(t('hostMcpAllow'), {
        modal: true, detail: t('hostMcpDetail', { folder: cwd })
      }, allow);
      return result === allow && sidebar.visible && vscode.workspace.isTrusted && !privacy;
    },
    clients: clients({ codex: createCodexMcp, claude: createClaudeMcp })
  });
  const usage = new UsagePanel({
    store: context.globalState,
    send,
    clients: clients({ codex: createCodexUsage, claude: createClaudeUsage })
  });

  const sidebar = new Sidebar({
    media, usage, mcp, handle,
    trusted: () => vscode.workspace.isTrusted,
    usageError: () => warn(t('errorUsageView')),
    render: webview => page({
      mediaPath: media.fsPath,
      url: file => webview.asWebviewUri(vscode.Uri.joinPath(media, file)).toString(),
      cspSource: webview.cspSource,
      codex, claude
    })
  });

  function configurePrivacy() {
    const enabled = read(privacySetting) === true;
    const changed = enabled !== !!privacy;
    if (changed) {
      privacy = enabled ? new PrivateSessions() : undefined;
      sidebar.hidePanels();
    }
    mcp.setPrivate(enabled);
    usage.configure({ mode: read(usageSetting) || 'auto', hideEmail: enabled || read(emailSetting) === true });
    if (changed) sidebar.reload();
  }
  configurePrivacy();

  const list = new SessionList({
    providers: clients({ codex: createCodexProvider, claude: createClaudeProvider }),
    store: context.globalState,
    activity: new ActivityMonitor({
      store: context.globalState,
      newDirs: roots => newSessionDirs(roots, new Date(), providers),
      onChange: keys => { if (sidebar.visible) list.publishActivity(keys); },
      onCompleted: (provider, at) => usage.completed(provider, at),
      onNew: () => {
        if (!sidebar.visible) list.needsRefresh = true;
        else if (list.pending.size) list.activity.discover(300);
        else handle({ action: 'refresh' });
      }
    }),
    workspaceRoots,
    launcher,
    send: message => {
      if (sidebar.visible) send(message.type === 'sessions'
        ? { ...message, tabs: tabs.forItems(message.items) } : message);
    },
    askTitle: options => vscode.window.showInputBox(options),
    warn
  });

  async function handle(message) {
    try {
      if (sidebar.resetting) return;
      if (message.action === 'setup') return await checkSetup(vscode, setup);
      if (privacy && ['pin', 'open', 'beside', 'rename'].includes(message.action)) {
        const active = privacy;
        const alias = message.key;
        const key = active.originals.get(alias);
        if (!key || message.action === 'rename') return;
        if (message.action !== 'pin') {
          const open = t('hostPrivateOpenAction');
          const result = await vscode.window.showWarningMessage(t('hostPrivateOpen'), {
            modal: true, detail: t('hostPrivateOpenDetail')
          }, open);
          if (result !== open || privacy !== active || active.originals.get(alias) !== key || sidebar.resetting) return;
        }
        message = { action: message.action, key };
      }
      await list.handle(message);
    } catch (error) {
      if (message.action === 'rename') {
        warn(error instanceof LocalizedError ? t(error.key) : t('errorRename'));
      } else if (message.action === 'pin') {
        warn(t('errorPin'));
      } else {
        warn(t('errorOpen'));
      }
    }
  }

  async function togglePrivacy() {
    try {
      await vscode.workspace.getConfiguration().update(privacySetting, !privacy, vscode.ConfigurationTarget.Global);
    } catch {
      warn(t('hostPrivacyFailed'));
    }
  }

  function clearIndexes() {
    if (privacy) privacy = new PrivateSessions();
    tabs.reset();
  }

  async function resetData() {
    if (sidebar.resetting) return;
    const reset = t('hostResetAction');
    const result = await vscode.window.showWarningMessage(t('hostReset'), {
      modal: true, detail: t('hostResetDetail')
    }, reset);
    if (result !== reset || sidebar.resetting) return;
    sidebar.resetting = true;
    try {
      clearIndexes();
      await resetLocalData(context.globalState, list, usage, mcp);
      void vscode.window.showInformationMessage(t('hostResetDone'));
    } catch {
      warn(t('hostResetFailed'));
    } finally {
      sidebar.finishReset();
      if (sidebar.visible) await list.refresh();
    }
  }

  const register = vscode.commands.registerCommand;
  const focus = () => vscode.commands.executeCommand(viewId + '.focus');
  subscriptions.push(sidebar, list, usage, mcp, vscode.window.registerWebviewViewProvider(viewId, sidebar),
    groups.onDidChangeTabs(event => {
      tabs.changed();
      if (providers.includes('codex') && tabs.hasNewCodexTab(event)) list.activity.discover(300);
    }),
    groups.onDidChangeTabGroups(() => tabs.changed()),
    register('aiSessionDock.checkSetup', () => checkSetup(vscode, setup)),
    register('aiSessionDock.show', focus),
    register('aiSessionDock.togglePrivacy', togglePrivacy),
    register('aiSessionDock.resetData', resetData),
    register('aiSessionDock.new', () => handle({ action: 'new' })),
    register('aiSessionDock.refresh', () => sidebar.visible ? list.refresh() : focus()),
    vscode.workspace.onDidChangeConfiguration(event => {
      if ([privacySetting, usageSetting, emailSetting].some(key => event.affectsConfiguration(key))) configurePrivacy();
      if (event.affectsConfiguration('aiSessionDock.codexMcpEnv')) mcp.workspaceChanged();
      if (event.affectsConfiguration(languageSetting) && updateLanguage()) sidebar.reload();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      mcp.workspaceChanged();
      clearIndexes();
      list.workspaceChanged();
      if (sidebar.visible) list.refresh();
    }));
}

module.exports = { activate };
