'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { findBinary, sdkCandidates, workerEnv, codexEnv } = require('../src/runtime');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(tmpdir(), 'runtime home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const write = (...parts) => {
    const file = path.join(home, ...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '', { mode: 0o700 });
    return file;
  };
  return { home, write };
}

test('finds extension tools first, honors valid overrides and never silently replaces invalid ones', t => {
  const { home, write } = fixture(t);
  const exe = name => name + (process.platform === 'win32' ? '.exe' : '');
  const extensionPath = path.join(home, 'tools');
  const local = write('.local', 'bin', exe('codex'));
  const configured = write('custom path', exe('codex'));
  const options = { home, env: {}, extensionPath };
  assert.equal(findBinary('codex', options), local);
  const ext = write('tools', 'bin', process.platform + '-' + process.arch, exe('codex'));
  assert.equal(findBinary('codex', options), ext);
  assert.equal(findBinary('codex', { ...options, configured }), configured);
  for (const invalid of ['codex', './codex', extensionPath, configured + '.missing']) {
    assert.equal(findBinary('codex', { ...options, configured: invalid }), undefined);
  }
  if (process.platform !== 'win32') {
    fs.chmodSync(configured, 0o600);
    assert.equal(findBinary('codex', { ...options, configured }), undefined);
  }
  const claude = write('tools', 'resources', 'native-binary', exe('claude'));
  assert.equal(findBinary('claude', options), claude);
  assert.equal(findBinary('other', options), undefined);
});

test('Windows selects native exe paths and ignores relative entries, project tools and shell shims', () => {
  const ext = 'C:\\tools\\extensions\\provider';
  const files = new Set([
    ext + '\\resources\\native-binary\\claude.exe',
    ext + '\\bin\\win32-x86_64\\codex.exe',
    'C:\\repo\\scripts\\claude.exe', 'C:\\other\\node_modules\\.bin\\claude.exe',
    'C:\\with spaces\\claude.exe', 'C:\\tools\\claude.cmd'
  ]);
  const options = {
    platform: 'win32', arch: 'x64', home: 'C:\\Users\\테스트',
    env: { Path: ';.;bin;\\tools;C:\\repo\\scripts;C:\\other\\node_modules\\.bin;"C:\\with spaces"' },
    workspaceRoots: ['c:\\REPO'], isExecutable: file => files.has(file)
  };
  assert.equal(findBinary('codex', { ...options, extensionPath: ext }), ext + '\\bin\\win32-x86_64\\codex.exe');
  assert.equal(findBinary('claude', { ...options, extensionPath: ext }), ext + '\\resources\\native-binary\\claude.exe');
  assert.equal(findBinary('claude', options), 'C:\\with spaces\\claude.exe');
  assert.equal(findBinary('claude', { ...options, configured: 'C:\\tools\\claude.cmd' }), undefined);
  assert.equal(findBinary('claude', { ...options, configured: '\\with spaces\\claude.exe' }), undefined);
});

test('PATH lookup excludes the working directory and workspace subfolders', () => {
  const root = process.cwd();
  const workspace = path.join(root, '..', 'other project');
  const bin = path.join(workspace, 'bin');
  const env = { PATH: [root, bin].join(path.delimiter) };
  const isExecutable = file => [root, bin].includes(path.dirname(file));
  assert.equal(findBinary('codex', { env, workspaceRoots:[workspace], isExecutable }), undefined);
});

test('macOS and Linux ARM64 prefer bundled aarch64 tools and fall back to absolute executable paths', () => {
  for (const platform of ['darwin', 'linux']) {
    const bundled = '/ext/bin/' + platform + '-aarch64/codex';
    const accepted = new Set([bundled, '/opt/homebrew/bin/codex', '/extra/tools/codex']);
    const options = {
      platform, arch: 'arm64', home: '/user', env: { PATH: ':.:relative:/extra/tools' },
      isExecutable: file => accepted.has(file)
    };
    assert.equal(findBinary('codex', { ...options, extensionPath: '/ext' }), bundled);
    assert.equal(findBinary('codex', options), platform === 'darwin' ? '/opt/homebrew/bin/codex' : '/extra/tools/codex');
  }
});

test('uses the newest installed host SDK across VS Code, remote and custom profile data', async t => {
  const { home, write } = fixture(t);
  const engine = process.platform + '-' + process.arch;
  const sdk = ['node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs'];
  const cached = (dir, version, target = engine) =>
    write(dir, 'agent-host', 'sdk-cache', 'claude', version, target, ...sdk);
  const a = cached('.vscode-server/data', '0.3.9');
  const b = cached('.vscode-server-insiders/data', '0.3.30');
  const c = cached('Custom Profile', '0.3.101');
  cached('.vscode-server/data', 'other');
  cached('Custom Profile', '1.0.0', 'wrong-platform');
  const global = process.platform === 'win32'
    ? write('AppData','Roaming','npm',...sdk) : write('.local','lib',...sdk);
  const storagePath = path.join(home, 'Custom Profile', 'User', 'profiles', 'profile1', 'globalStorage', 'example.ext');
  const opts = { env: { HOME: home }, storagePath };
  assert.deepEqual(await sdkCandidates(undefined, opts), [c,b,a,global]);
  assert.deepEqual(await sdkCandidates(path.dirname(b), opts), [b]);
  assert.deepEqual(await sdkCandidates(a, opts), [a]);
  for (const invalid of ['sdk.mjs', 'node_modules', home, a + '.missing']) {
    assert.deepEqual(await sdkCandidates(invalid, opts), []);
  }
});

test('desktop SDK caches respect user-data location, OS and architecture', async () => {
  for (const [platform, arch, home, env, data] of [
    ['win32', 'x64', 'D:\\Users\\Me', { APPDATA: 'D:\\Roaming' }, 'D:\\Roaming\\Code'],
    ['darwin', 'arm64', '/Users/me', {}, '/Users/me/Library/Application Support/Code - Insiders'],
    ['linux', 'arm64', '/home/me', { XDG_CONFIG_HOME:'/config' }, '/config/Code'],
    ['linux', 'x64', '/home/me', { VSCODE_AGENT_FOLDER:'/custom/server' }, '/custom/server/data']
  ]) {
    const p = platform === 'win32' ? path.win32 : path.posix;
    const cache = p.join(data, 'agent-host', 'sdk-cache', 'claude');
    const expected = p.join(cache, '0.3.1', platform + '-' + arch, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs');
    const io = {
      async readdir(dir) { return dir === cache ? [{name:'0.3.1',isDirectory:()=>true}] : []; },
      async stat(file) { return { isFile: () => file === expected }; }
    };
    assert.deepEqual(await sdkCandidates(undefined, { platform, arch, env, home, io }), [expected]);
  }
});

test('Claude workers keep essential Windows paths without importing unrelated credentials', () => {
  const env = { USERPROFILE:'C:\\Users\\Me', HOME:'/c/Users/Me', Path:'C:\\bin', SYSTEMROOT:'C:\\Windows',
    APPDATA:'C:\\Roaming', CLAUDE_CONFIG_DIR:'C:\\data\\Claude', TEMP:'C:\\temp',
    SECRET:'private', ANTHROPIC_API_KEY:'private', NODE_OPTIONS:'untrusted' };
  assert.deepEqual(workerEnv(env, 'win32'), {
    HOME:env.USERPROFILE, USERPROFILE:env.USERPROFILE, PATH:env.Path, SystemRoot:env.SYSTEMROOT,
    APPDATA:env.APPDATA, CLAUDE_CONFIG_DIR:env.CLAUDE_CONFIG_DIR, TEMP:env.TEMP
  });
  assert.deepEqual(workerEnv({ HOME: '/home/demo', SECRET: 'private' }, 'linux'),
    { HOME:'/home/demo', PATH:'/usr/bin:/bin' });
});

test('Codex keeps provider, proxy and OS settings while limiting extras to explicit variable names', () => {
  const paths = { HOME:'/home/demo', PATH:'/bin', CODEX_HOME:'/data', CODEX_SQLITE_HOME:'/db',
    HTTPS_PROXY:'proxy', http_proxy:'proxy', NO_PROXY:'localhost', SSL_CERT_FILE:'/ca',
    CODEX_CA_CERTIFICATE:'/ca', OPENAI_API_KEY:'mock', CODEX_API_KEY:'mock', DBUS_SESSION_BUS_ADDRESS:'local' };
  const env = { ...paths, SECRET:'private', ANTHROPIC_API_KEY:'private', CLAUDE_CONFIG_DIR:'/other',
    NODE_OPTIONS:'private', VSCODE_AGENT_FOLDER:'/vscode', FOR_MCP:'example', 'INVALID=NAME':'private' };
  assert.deepEqual(codexEnv(env, undefined, 'linux'), paths);
  assert.deepEqual(codexEnv(env, 'SECRET', 'linux'), paths);
  assert.deepEqual(codexEnv(env, ['FOR_MCP','*','secret','INVALID=NAME',42,null], 'linux'),
    { ...paths, FOR_MCP:'example' });
  const windows = { USERPROFILE:'C:/Users/Me', HOME:'/c/Users/Me', Path:'C:/bin', SYSTEMROOT:'C:/Windows',
    APPDATA:'C:/Roaming', TEMP:'C:/temp', SECRET:'private' };
  assert.deepEqual(codexEnv(windows, [], 'win32'), {
    HOME:windows.USERPROFILE, USERPROFILE:windows.USERPROFILE, PATH:windows.Path, SystemRoot:windows.SYSTEMROOT,
    APPDATA:windows.APPDATA, TEMP:windows.TEMP
  });
});
