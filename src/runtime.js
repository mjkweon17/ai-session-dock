'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function paths(platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function absolute(p, value) {
  if (typeof value !== 'string' || !value || value.includes('\0') || !p.isAbsolute(value)) return false;
  return p !== path.win32 || /^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(value);
}

function executable(file, platform) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return true;
  } catch { return false; }
}

function within(p, dir, root) {
  if (!absolute(p, root)) return false;
  const relative = p.relative(root, dir);
  return !p.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + p.sep);
}

function userHome(env, platform = process.platform) {
  if (platform === 'win32' && env.USERPROFILE && !absolute(path.win32, env.HOME)) return env.USERPROFILE;
  return env.HOME || env.USERPROFILE || os.homedir();
}

function findBinary(provider, {
  extensionPath, configured, workspaceRoots = [], platform = process.platform, arch = process.arch,
  env = process.env, home = userHome(env, platform), isExecutable = executable
} = {}) {
  if (provider !== 'codex' && provider !== 'claude') return;
  const p = paths(platform);
  const windows = platform === 'win32';
  const name = windows ? provider + '.exe' : provider;
  if (configured) {
    if (!absolute(p, configured) || (windows && !/\.exe$/i.test(configured))) return;
    return isExecutable(configured, platform) ? configured : undefined;
  }
  const candidates = new Set();
  function add(root, ...parts) {
    if (absolute(p, root)) candidates.add(p.join(root, ...parts, name));
  }
  if (provider === 'codex') {
    const cpu = { x64: 'x86_64', arm64: 'aarch64' }[arch] || arch;
    for (const system of windows ? ['win32', 'windows'] : [platform]) {
      for (const processor of [cpu, arch]) add(extensionPath, 'bin', system + '-' + processor);
    }
    add(extensionPath, 'bin');
  } else {
    add(extensionPath, 'resources', 'native-binary');
  }
  add(home, '.local', 'bin');
  if (windows) {
    add(home, 'scoop', 'shims');
    add(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links');
  } else {
    if (platform === 'darwin') add('/opt/homebrew/bin');
    add('/usr/local/bin');
    add('/usr/bin');
  }
  const installed = [...candidates].find(file => isExecutable(file, platform));
  if (installed) return installed;
  const cwd = process.cwd();
  const excluded = [...workspaceRoots];
  if (cwd !== p.parse(cwd).root && cwd !== home) excluded.push(cwd);
  for (const entry of (env.PATH || env.Path || '').split(p.delimiter)) {
    const dir = windows ? entry.replace(/^"(.*)"$/, '$1') : entry;
    if (!absolute(p, dir) || !p.relative(cwd, dir) || excluded.some(root => within(p, dir, root))) continue;
    if (p.basename(p.dirname(dir)).toLowerCase() === 'node_modules' && p.basename(dir).toLowerCase() === '.bin') continue;
    const file = p.join(dir, name);
    if (isExecutable(file, platform)) return file;
  }
}

function dataFromStorage(p, storagePath) {
  if (!absolute(p, storagePath)) return;
  let dir = p.normalize(storagePath);
  if (p.basename(dir) !== 'globalStorage') dir = p.dirname(dir);
  if (p.basename(dir) !== 'globalStorage') return;
  dir = p.dirname(dir);
  if (p.basename(p.dirname(dir)) === 'profiles') dir = p.dirname(p.dirname(dir));
  if (p.basename(dir) === 'User') return p.dirname(dir);
}

async function sdkCandidates(sdkPath, {
  platform = process.platform, arch = process.arch, env = process.env,
  home = userHome(env, platform), storagePath, io = fs.promises
} = {}) {
  const p = paths(platform);
  const stat = file => io.stat(file).catch(() => null);
  if (sdkPath) {
    if (!absolute(p, sdkPath)) return [];
    const info = await stat(sdkPath);
    if (info?.isFile()) return [sdkPath];
    if (!info?.isDirectory()) return [];
    const entry = p.join(sdkPath, 'sdk.mjs');
    return (await stat(entry))?.isFile() ? [entry] : [];
  }
  const data = new Set();
  function add(root, ...parts) {
    if (absolute(p, root)) data.add(p.join(root, ...parts));
  }
  add(dataFromStorage(p, storagePath));
  add(env.VSCODE_AGENT_FOLDER, 'data');
  add(env.VSCODE_PORTABLE, 'user-data');
  const appData = platform === 'win32' ? env.APPDATA || p.join(home, 'AppData', 'Roaming')
    : platform === 'darwin' ? p.join(home, 'Library', 'Application Support')
    : env.XDG_CONFIG_HOME || p.join(home, '.config');
  for (const product of ['Code', 'Code - Insiders']) add(appData, product);
  for (const server of ['.vscode-server', '.vscode-server-insiders']) add(home, server, 'data');

  const caches = await Promise.all([...data].map(async root => {
    const cache = p.join(root, 'agent-host', 'sdk-cache', 'claude');
    const entries = await io.readdir(cache, { withFileTypes: true }).catch(() => []);
    return entries.filter(entry => entry.isDirectory() && /^\d+\.\d+\.\d+$/.test(entry.name))
      .map(entry => ({ version: entry.name, root: p.join(cache, entry.name, platform + '-' + arch) }));
  }));
  const roots = caches.flat().sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))
    .map(entry => entry.root);
  if (platform === 'win32') roots.push(p.join(appData, 'npm'));
  else roots.push(p.join(home, '.local', 'lib'), p.join(home, '.npm-global', 'lib'));
  const files = roots.filter(root => absolute(p, root))
    .map(root => p.join(root, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs'));
  const result = await Promise.all(files.map(async file => (await stat(file))?.isFile() ? file : null));
  return result.filter(Boolean);
}

function clientEnv(env, platform, allowed) {
  const home = userHome(env, platform);
  const fallback = platform === 'win32' ? '' : '/usr/bin:/bin';
  const scoped = { HOME: home, PATH: env.PATH || env.Path || fallback };
  const keys = ['XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'TMPDIR', 'TEMP', 'TMP', ...allowed];
  if (platform === 'win32') {
    scoped.USERPROFILE = env.USERPROFILE || home;
    keys.push('SystemRoot', 'WINDIR', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'PATHEXT');
  }
  for (const key of keys) {
    const source = platform === 'win32' && !Object.hasOwn(env, key) ? key.toUpperCase() : key;
    if (Object.hasOwn(env, source) && typeof env[source] === 'string') scoped[key] = env[source];
  }
  return scoped;
}

function workerEnv(env = process.env, platform = process.platform) {
  return clientEnv(env, platform, ['CLAUDE_CONFIG_DIR', 'VSCODE_AGENT_FOLDER', 'VSCODE_PORTABLE']);
}

function codexEnv(env = process.env, extra = [], platform = process.platform) {
  const names = Array.isArray(extra)
    ? extra.filter(key => typeof key === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) : [];
  const proxies = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'];
  return clientEnv(env, platform, [
    'CODEX_HOME', 'CODEX_SQLITE_HOME', 'CODEX_CA_CERTIFICATE', 'CODEX_API_KEY',
    'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_ORGANIZATION', 'OPENAI_PROJECT',
    'DBUS_SESSION_BUS_ADDRESS', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
    'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
    ...proxies, ...proxies.map(key => key.toLowerCase()), ...names
  ]);
}

// Some VS Code hosts use a Node runtime without Promise.withResolvers.
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

module.exports = { findBinary, sdkCandidates, workerEnv, codexEnv, userHome, deferred };
