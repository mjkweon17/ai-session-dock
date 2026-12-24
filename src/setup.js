'use strict';

const path = require('node:path');
const { existsSync } = require('node:fs');
const { findBinary, sdkCandidates, userHome } = require('./runtime');
const { names } = require('./model');
const { t } = require('./i18n');

const section = 'aiSessionDock.';
const ids = { codex: 'openai.chatgpt', claude: 'anthropic.claude-code' };

function detect(vscode, context, roots, env = process.env, lookup = findBinary) {
  const settings = vscode.workspace.getConfiguration();
  const read = key => {
    const value = settings.get(section + key);
    return typeof value === 'string' ? value.trim() : '';
  };
  const getMcpEnv = () => vscode.workspace.getConfiguration().get(section + 'codexMcpEnv');
  const preference = read('providers') || 'auto';
  const home = userHome(env);
  const projects = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
  const sdkPath = read('claudeSdkPath');
  const storagePath = context.globalStorageUri?.fsPath;
  const extensions = {}, options = {}, providers = [];
  for (const key of Object.keys(ids)) {
    const extensionPath = vscode.extensions.getExtension(ids[key])?.extensionPath;
    extensions[key] = extensionPath;
    const configured = read(key + 'Path');
    const binary = lookup(key, { extensionPath, configured, workspaceRoots: roots, env });
    options[key] = key === 'claude' ? { binary, sdkPath, storagePath } : { binary, cwd: home, getMcpEnv };
    const detected = extensionPath || configured || binary || (key === 'claude' && (sdkPath || existsSync(projects)));
    if (preference === key || preference === 'both' || (preference === 'auto' && detected)) providers.push(key);
  }
  return { options, extensions, providers, editors: providers.filter(key => extensions[key]), id: context.extension.id };
}

async function checkSetup(vscode, setup) {
  const { extensions, providers, options } = setup;
  const { sdkPath, storagePath } = options.claude;
  const details = [process.platform + ' / ' + process.arch + ' · ' + (vscode.env.remoteName || t('hostLocal'))];
  for (const key of Object.keys(ids)) {
    details.push([
      names[key], providers.includes(key) ? t('hostEnabled') : t('hostDisabled'),
      extensions[key] ? t('hostExtensionFound') : t('hostExtensionMissing'),
      options[key].binary ? t('hostCliFound') : t('hostCheckCli')
    ].join(' · '));
  }
  if (providers.includes('claude')) {
    const candidates = await sdkCandidates(sdkPath, { storagePath });
    details.push(candidates.length ? t('hostSdkFound') : sdkPath ? t('hostCheckSdk') : t('hostSdkMissing'));
  }
  details.push(t('hostSetupNote'));
  const settings = t('hostOpenSettings');
  const choice = await vscode.window.showInformationMessage(t('hostSetupTitle'),
    { modal: true, detail: details.join('\n\n') }, settings);
  if (choice === settings) await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:' + setup.id);
}

module.exports = { detect, checkSetup };
