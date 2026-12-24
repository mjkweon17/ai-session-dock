'use strict';

require('../src/i18n').setLanguage('ko');

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');
const { createClaudeProvider } = require('../src/claude');

const cache = '.vscode-server/data/agent-host/sdk-cache/claude';
const relativeSdk = process.platform + '-' + process.arch + '/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';

function fixture(t, sdkPath, timeoutMs) {
  const home = fs.mkdtempSync(path.join(__dirname, 'claude-fixture-'));
  const config = path.join(home, 'custom-config');
  const project = path.join(home, 'demo project');
  fs.mkdirSync(project);
  fs.mkdirSync(config);
  fs.writeFileSync(path.join(config, 'settings.json'), '{}');
  const env = { HOME: home, CLAUDE_CONFIG_DIR: config };
  const client = createClaudeProvider({ env, sdkPath, timeoutMs });
  t.after(async () => {
    await client.dispose();
    fs.rmSync(home, { recursive: true, force: true });
  });
  return { client, home, project, config };
}

function writeModule(home, version, code) {
  const file = path.join(home, cache, version, relativeSdk);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, code);
}

test('discovers the newest compatible SDK and only returns scoped, deduplicated metadata', async t => {
  const { home, project, client } = fixture(t);
  const id = randomUUID();
  const old = randomUUID();
  const custom = '기존 이름'.repeat(22);
  writeModule(home, '0.3.9', 'export function listSessions(){return []} export function getSessionInfo(){} export function renameSession(){}');
  writeModule(home, '0.3.111', 'export function listSessions(){}');
  writeModule(home, '0.3.10', `
    export function listSessions({dir, includeWorktrees, includeProgrammatic}) {
      if (includeWorktrees !== false || includeProgrammatic !== false) throw new Error("scope");
      return [
        {sessionId: '${id}', customTitle: '${custom}', summary:'ignored', lastModified: 4},
        {sessionId: '${id}', summary: 'stale', lastModified: 1},
        {sessionId: '${old}', firstPrompt: '  hello  \\n'+'🌐'.repeat(100), lastModified: 3},
        {sessionId: '../bad-id', summary:'ignore invalid', lastModified: 8}
      ];
    }
    export function getSessionInfo(){}
    export function renameSession(){}
  `);
  assert.deepEqual(await client.list({ roots: ['relative'] }), []);
  const items = await client.list({ roots: [project, project] });
  assert.deepEqual(items, [
    { provider: 'claude', id, cwd: project, title: custom, updatedAt: 4 },
    { provider: 'claude', id: old, cwd: project, title: 'hello ' + '🌐'.repeat(73) + '…', updatedAt: 3 }
  ]);
  const [unknown] = await client.list({ all: true });
  assert.equal(unknown.cwd, '');
  await assert.rejects(client.rename(unknown, 'avoid guessing'), /프로젝트/);
});

test('rename verifies the title saved by the SDK and fails on missing sessions', async t => {
  const { home, project, client } = fixture(t);
  const id = randomUUID();
  writeModule(home, '0.3.304', `
    export function listSessions() {}
    export function getSessionInfo(id, options) {
      if (options.dir === ${JSON.stringify(project)} && id === '${id}') return {sessionId:id,customTitle:'previous'};
    }
    export function renameSession() {}
  `);
  const row = {provider: 'claude', id, cwd: project};
  await assert.rejects(client.rename(row, 'new'), /저장/);
  await assert.rejects(client.rename({ ...row, title: 'stale' }, 'new'), /새로 고친/);
  await assert.rejects(client.rename({ ...row, id: randomUUID() }, 'new'), /찾을 수/);
  await assert.rejects(client.rename({ ...row, provider: 'codex' }, 'new'), /프로젝트/);
  await assert.rejects(client.rename(row, '    '), /제목/);
});

test('a host with no SDK can list local Claude sessions without modifying transcripts', async t => {
  const { client, project, config } = fixture(t);
  assert.deepEqual(await client.list({all:true}), []);
  const id = transcript(config, project, 'claude-vscode');
  transcript(config, project, 'sdk-cli');
  const [row, ...other] = await client.list({ roots:[project] });
  assert.equal(row.id,id);
  assert.equal(row.title,'test metadata');
  assert.equal(row.readOnly,true);
  assert.deepEqual(other,[]);
  const original=fs.readFileSync(row.activityPath);
  await assert.rejects(client.rename(row,'edit'), /Claude Agent SDK/);
  assert.deepEqual(fs.readFileSync(row.activityPath),original);
  await client.dispose();
  await assert.rejects(client.list({ all: true }), /종료/);
});

test('invalid explicit SDK paths do not silently select another SDK or transcript source',async t=>{
  const { client, project, config } = fixture(t, 'relative/sdk.mjs');
  transcript(config,project,'claude-vscode');
  await assert.rejects(client.list({all:true}),/Claude Agent SDK/);
});

function cachedSdk() {
  const dir = path.join(homedir(), cache);
  if (!fs.existsSync(dir)) return;
  return fs.readdirSync(dir).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map(version => path.join(dir, version, relativeSdk)).find(file => fs.existsSync(file));
}

function transcript(config, cwd, entrypoint) {
  const sessionId = randomUUID();
  const dir = path.join(config, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  const file = path.join(dir, sessionId + '.jsonl');
  const row = {
    type: 'user', sessionId, entrypoint, cwd, uuid: randomUUID(), parentUuid: null,
    message: { role: 'user', content: 'test metadata' }
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(row) + '\n');
  const ancient = new Date('2020-01-01T12:34:56Z');
  fs.utimesSync(file, ancient, ancient);
  return sessionId;
}

const installed = cachedSdk();
test('real cached Claude SDK lists and renames isolated synthetic transcripts without starting an agent',
  { skip: !installed }, async t => {
    const { home, config, project, client } = fixture(t, installed);
    const id = transcript(config, project, 'claude-vscode');
    const other = transcript(config, home, 'cli');
    transcript(config, project, 'sdk-cli');
    transcript(config, project, 'sdk-ts');
    transcript(config, project, 'sdk-py');
    const initial = process.env.NoDefaultCurrentDirectoryInExePath;
    const items = await client.list({ roots: [project] });
    assert.deepEqual(items, [{
      provider: 'claude', id, title: 'test metadata', cwd: project, updatedAt: Date.parse('2020-01-01T12:34:56Z')
    }]);
    const all = await client.list({ all: true });
    assert.deepEqual(all.map(row => row.id).sort(), [id, other].sort());
    await client.rename(items[0], ' 한글 제목 ');
    await assert.rejects(client.rename(items[0], '다른 작업에서 바꾼 제목을 덮어쓰지 않기'), /새로 고친/);
    const [renamed] = await client.list({ roots: [project] });
    assert.equal(renamed.title, '한글 제목');
    assert.equal(renamed.id, id);
    assert.equal(process.env.NoDefaultCurrentDirectoryInExePath, initial);
  });

test('a hung SDK releases queued metadata requests and the next list starts a fresh worker', { timeout: 5000 }, async t => {
  const { home, client } = fixture(t, undefined, 1500);
  const injected = '0.3.111';
  writeModule(home, injected, `
    export function listSessions(){ return new Promise(() => {}); }
    export function getSessionInfo(){}
    export function renameSession(){}
  `);
  const hung = client.list({ all:true });
  const queued = client.list({ all:true });
  await Promise.all([hung, queued].map(request => assert.rejects(request, { key:'claudeWorker' })));
  writeModule(home, injected, `
    export function listSessions(){ return []; }
    export function getSessionInfo(){}
    export function renameSession(){}
  `);
  assert.deepEqual(await client.list({ all:true }), []);
});

test('one malformed SDK row does not hide valid sessions and a preview can fall back safely', async t => {
  const { home, client } = fixture(t);
  const id = randomUUID(), empty = randomUUID();
  writeModule(home, '0.3.111', `
    export function listSessions() { return [
      null, {sessionId:['${id}'],customTitle:'invalid'},
      {sessionId:'${id}',customTitle:42, summary:{},firstPrompt:'  valid  title  ',lastModified:2},
      {sessionId:'${empty}',firstPrompt:{},lastModified:1}
    ]; }
    export function getSessionInfo(){}
    export function renameSession(){}
  `);
  const rows = await client.list({ all:true });
  assert.deepEqual(rows.map(item=>item.title), ['valid title', 'Claude Code']);
});

test('queued lists each receive a full SDK timeout after the previous response', {timeout:7500}, async t=>{
  const {home, client} = fixture(t, undefined, 2400);
  writeModule(home, '0.3.111', `
    export async function listSessions(){
      await new Promise(resolve=>setTimeout(resolve,1350));
      return [];
    }
    export function getSessionInfo(){}
    export function renameSession(){}
  `);
  const results = await Promise.all([client.list({all:true}),client.list({all:true})]);
  assert.deepEqual(results,[[],[]]);
});
