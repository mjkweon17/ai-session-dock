'use strict';

require('../src/i18n').setLanguage('ko');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { createCodexProvider, createCodexUsage } = require('../src/codex');
const { createCodexMcp } = require('../src/codex-mcp');
const { ActivityMonitor } = require('../src/activity');
const { SessionList } = require('../src/controller');

function sandbox(t) {
  const cwd = fs.mkdtempSync(path.join(__dirname, '.codex-test-'));
  const env = { HOME: cwd, CODEX_HOME: path.join(cwd, '.codex'), TMPDIR: cwd, PATH: process.platform === 'win32' ? path.dirname(process.execPath) : '/usr/bin:/bin' };
  fs.mkdirSync(env.CODEX_HOME);
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  return { cwd, env };
}

function server(mode) {
  const { createInterface } = require('node:readline');
  const cwd = process.cwd();
  const uuid = number => '01889000-0000-7000-8000-00000000000' + number;
  const row = { id: uuid(1), source: 'vscode', cwd, updatedAt: 42, name: '제목' };
  const lines = createInterface({ input: process.stdin });
  lines.on('line', line => {
    const { method, params, id } = JSON.parse(line);
    const reply = result => console.log(JSON.stringify({ id, result }));
    if (mode === 'environment') {
      require('node:fs').appendFileSync('received', JSON.stringify({
        method, other: 'PRIVATE_MARKER' in process.env, extra: process.env.MCP_EXTRA === 'allowed'
      }) + '\n');
      if (method === 'account/read') return reply({ account:null });
      if (method === 'config/read') return reply({ config:{ mcp_servers:{} } });
    }
    switch (method) {
      case 'initialize':
        console.log(JSON.stringify({ method: 'configWarning' }));
        return reply({});
      case 'initialized': return;
      case 'thread/list':
        if (mode === 'malformed') return reply({data:[
          { ...row, id:uuid(2), name:{} }, { ...row, id:uuid(3), name:null, preview:42 },
          { ...row, id:uuid(4), name:null, preview:'💬'.repeat(80) },
          { ...row, id:uuid(5), name:null, preview:'💬'.repeat(8000), updatedAt:1e15 },
          row
        ]});
        if (mode === 'first' && !params.useStateDbOnly) {
          if (params.cursor || params.limit !== 20 || params.archived !== false
              || params.cwd?.[0] !== cwd || params.sortKey !== 'updated_at') process.exit(4);
          const fresh = { ...row, id: uuid(6), name: null, preview: '첫 질문', path: cwd.replaceAll('\\', '/') + '/./file' };
          return reply({ data: [fresh, { ...row, name: null, preview: '오래된 제목', updatedAt: 45 },
            { ...fresh, id: uuid(7), preview: '' }, { ...fresh, id: uuid(8), cwd: cwd + '-other' },
            { ...fresh, id: uuid(9), parentThreadId: uuid(1) }], nextCursor: 'ignore' });
        }
        if (mode === 'no-repair' && !params.useStateDbOnly) {
          return console.log(JSON.stringify({ id, error: { message: 'unsupported' } }));
        }
        if (mode === 'stall') {
          require('node:fs').writeFileSync('ready.tmp', String(process.pid));
          require('node:fs').renameSync('ready.tmp', 'ready');
          return;
        }
        if (mode === 'error') {
          console.error('SENSITIVE');
          return console.log(JSON.stringify({ id, error: { message: 'SENSITIVE' } }));
        }
        if (mode === 'cycle') return reply({ data: [], nextCursor: 'again' });
        if (params.cursor === 'next') {
          return reply({ data: [row, { ...row, id: uuid(2), name: null, source: 'cli',
            preview: '  하나\n\t둘\u0000' + 'a'.repeat(80) }], nextCursor: null });
        }
        return reply({ data: [row, { ...row, id: uuid(3), cwd: cwd + '-other' },
          { ...row, id: uuid(4), source: 'subAgent' }, { ...row, id: uuid(5), ephemeral: true }],
        nextCursor: 'next' });
      case 'thread/read': return reply({ thread: row });
      case 'thread/name/set':
        if (mode === 'stale') process.exit(3);
        if (mode !== 'ignore') row.name = params.name;
        return reply({});
      default: process.exit(2);
    }
  });
}

function fixture(t, mode = 'normal') {
  const { cwd, env } = sandbox(t);
  fs.writeFileSync(path.join(cwd, 'app-server'), '(' + server.toString() + ')(' + JSON.stringify(mode) + ');');
  const provider = createCodexProvider({ binary: process.execPath, cwd, env });
  t.after(() => provider.dispose());
  return { provider, cwd, session: { provider: 'codex', id: '01889000-0000-7000-8000-000000000001',
    title: '제목', cwd, updatedAt: 42000 } };
}

test('lists all cursors, deduplicates and filters to selected roots and interactive sources', async t => {
  const { cwd, provider, session } = fixture(t);
  assert.deepEqual(await provider.list({ roots: [] }), []);
  const [first, second, ...other] = await provider.list({ roots: [cwd + path.sep] });
  assert.deepEqual(first, session);
  assert.equal(second.title.length, 80);
  assert.match(second.title, /^하나 둘 a+…$/);
  assert.deepEqual(other, []);
  assert.equal((await provider.list({ all: true })).length, 3);
});

test('one invalid entry cannot hide valid Codex sessions or split an emoji in a preview', async t => {
  const {provider, cwd, session} = fixture(t, 'malformed');
  const rows = await provider.list({roots:[cwd]});
  assert.equal(rows.length,3);
  assert.deepEqual(rows.at(-1),session);
  assert.equal(rows[0].title, '💬'.repeat(80));
  assert.equal(rows[1].title, '💬'.repeat(79) + '…');
  assert.equal(rows[1].updatedAt, 0);
});

test('rejects stale, wrong-project, and unconfirmed renames', async t => {
  const { provider, session } = fixture(t, 'stale');
  await assert.rejects(provider.rename({ ...session, title: 'earlier' }, 'new'), /새로 고친/);
  await assert.rejects(provider.rename({ ...session, cwd: path.parse(session.cwd).root }, 'new'), /새로 고친/);
  await assert.rejects(provider.rename(session, '  '), /한 줄/);
  const other = fixture(t, 'ignore');
  await assert.rejects(other.provider.rename(other.session, 'new'), /저장된 이름/);
});

test('recent rollouts only supplement missing interactive sessions and never replace indexed titles', async t => {
  const { provider, cwd, session } = fixture(t, 'first');
  const rows = await provider.list({ roots: [cwd] });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], session);
  assert.equal(rows[2].title, '첫 질문');
  assert.equal(rows[2].activityPath, path.join(cwd, 'file'));
  const fallback = fixture(t, 'no-repair');
  assert.equal((await fallback.provider.list({ roots: [fallback.cwd] })).length, 2);
});

test('bounds repeated cursors and hides server diagnostics', async t => {
  await assert.rejects(fixture(t, 'cycle').provider.list({ all: true }), /응답/);
  await assert.rejects(fixture(t, 'error').provider.list({ all: true }), error =>
    !error.message.includes('SENSITIVE') && error.message.includes('목록'));
  const { cwd, env } = sandbox(t);
  const missing = createCodexProvider({ binary: path.join(cwd, 'missing'), cwd, env });
  await assert.rejects(missing.list({ all: true }), /실행/);
});

test('dispose stops the active child and cancels queued requests', { timeout: 6000 }, async t => {
  const { cwd, provider } = fixture(t, 'stall');
  const first = assert.rejects(provider.list({ all: true }), /종료/);
  const queued = assert.rejects(provider.list({ all: true }), /종료/);
  const file = path.join(cwd, 'ready');
  const deadline = Date.now() + 3000;
  while (!fs.existsSync(file) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
  assert.ok(fs.existsSync(file), 'mock app-server did not start');
  const pid = Number(fs.readFileSync(file, 'utf8'));
  provider.dispose();
  await Promise.all([first, queued]);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

const cli = process.env.AI_SESSION_DOCK_TEST_CODEX;
test('a watched first prompt appears before any assistant output on an already indexed CLI', { skip: !cli }, async t => {
  const { cwd, env } = sandbox(t);
  const id = randomUUID(), key = 'codex:' + id;
  const timestamp = new Date().toISOString();
  const folder = path.join(env.CODEX_HOME, 'sessions', ...timestamp.slice(0, 10).split('-'));
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'rollout-' + timestamp.slice(0, 19).replaceAll(':', '-') + '-' + id + '.jsonl');
  const append = (type, payload) => fs.appendFileSync(file, JSON.stringify({ timestamp, type, payload }) + '\n');
  const store = { get: () => undefined, update: async () => {} };
  const messages = [];
  let refreshes = 0;
  const activity = new ActivityMonitor({
    store, newDirs: () => new Set([folder]), onChange: keys => list.publishActivity(keys),
    onNew: async () => { await list.refresh(); refreshes++; },
  });
  const list = new SessionList({
    store, activity, send: message => messages.push(message), workspaceRoots: () => [cwd],
    providers: { codex: createCodexProvider({ binary: cli, cwd, env }) },
  });
  t.after(() => list.dispose());
  async function until(fn) {
    const end = Date.now() + 6000;
    while (!fn() && Date.now() < end) await wait(25);
    assert.ok(fn(), 'expected a filesystem-triggered session update');
    assert.equal(list.errors.size, 0);
  }
  await list.refresh();
  append('session_meta', { id, timestamp, cwd, originator: 'codex_vscode', cli_version: '0.175.0',
    source: 'vscode', model_provider: 'openai' });
  append('event_msg', { type: 'task_started', turn_id: id });
  await until(() => refreshes > 0);
  assert.equal(list.find(key), undefined);
  append('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'First question' }] });
  append('event_msg', { type: 'user_message', message: 'First question', images: [] });
  await until(() => messages.some(m => m.changes?.some(row => row.key === key && row.activity === 'running')));
  assert.ok(messages.some(m => m.items?.some(row => row.key === key && row.title === 'First question')));
  assert.equal(list.find(key).title, 'First question');
  await list.refresh();
  assert.equal(list.maps.get('codex').size, 1);
  assert.equal(activity.get(key).state, 'running');
  fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg',
    payload: { type: 'task_complete', turn_id: id, last_agent_message: 'Done' } }) + '\n');
  await until(() => messages.some(m => m.changes?.some(row => row.key === key && row.activity === 'unread')));
});

test('isolated CLI persists a rename without starting or resuming turns', { skip: !cli }, async t => {
  assert.ok(path.isAbsolute(cli));
  const { cwd, env } = sandbox(t);
  const folder = path.join(env.CODEX_HOME, 'sessions', '2026', '09', '28');
  fs.mkdirSync(folder, { recursive: true });
  const id = randomUUID();
  const timestamp = '2026-09-28T12:20:05.000Z';
  const records = [
    { type: 'session_meta', payload: { id, timestamp, cwd, originator: 'codex_vscode',
      cli_version: '0.175.0', source: 'vscode', model_provider: 'openai' } },
    { type: 'response_item', payload: { type: 'message', role: 'user',
      content: [{ type: 'input_text', text: 'Synthetic' }] } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Synthetic', images: [] } },
  ];
  const file = path.join(folder, 'rollout-2026-09-28T12-20-05-' + id + '.jsonl');
  fs.writeFileSync(file, records.map(r => JSON.stringify({ timestamp, ...r }) + '\n').join(''));
  const provider = createCodexProvider({ binary: cli, cwd, env });
  t.after(() => provider.dispose());
  const rows = await provider.list({ roots: [cwd, path.join(cwd, 'other')] });
  assert.deepEqual(rows.map(r => r.id), [id]);
  assert.equal(rows[0].title, 'Synthetic');
  await provider.rename(rows[0], '세션 확인');
  const [saved] = await provider.list({ all: true });
  assert.equal(saved.title, '세션 확인');
  await provider.rename(saved, '공백   확인');
  await assert.rejects(provider.rename({ ...saved, title: '공백 확인' }, '다른 제목'), /새로 고친/);
  await provider.rename({ ...saved, title: '공백   확인' }, '최종 확인');
  assert.equal((await provider.list({ all: true }))[0].title, '최종 확인');
  assert.deepEqual(await provider.list({ roots: [path.join(cwd, 'other')] }), []);
});

test('Codex subprocesses never see unrelated variables and only MCP receives opted-in extras', async t => {
  const { cwd, env } = sandbox(t);
  fs.writeFileSync(path.join(cwd, 'app-server'), '(' + server.toString() + ')("environment");');
  let allowed = ['MCP_EXTRA'];
  const options = { binary:process.execPath, cwd, getMcpEnv:()=>allowed,
    env:{ ...env, PRIVATE_MARKER:'private', MCP_EXTRA:'allowed' } };
  const provider = createCodexProvider(options), usage = createCodexUsage(options), mcp = createCodexMcp(options);
  t.after(() => { provider.dispose(); usage.dispose(); mcp.dispose(); });
  const [row] = await provider.list({ roots:[cwd] });
  await provider.rename(row, 'Updated');
  assert.equal((await usage.read()).reason, 'login');
  assert.deepEqual(await mcp.read(cwd), []);
  allowed = [];
  assert.deepEqual(await mcp.read(cwd), []);
  const requests = fs.readFileSync(path.join(cwd, 'received'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.ok(requests.every(request => !request.other));
  for (const method of ['thread/list','thread/name/set','account/read']) {
    assert.ok(requests.some(request => request.method === method && !request.extra));
  }
  assert.deepEqual(requests.filter(r => r.method === 'config/read').map(r => r.extra), [true, false]);
  assert.deepEqual(requests.filter(r => r.method === 'initialize').map(r => r.extra), [false,false,false,true,false]);
});
