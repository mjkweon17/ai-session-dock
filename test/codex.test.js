'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createCodexProvider } = require('../src/codex');

function sandbox(t) {
  const cwd = fs.mkdtempSync(path.join(__dirname, '.codex-test-'));
  const env = { HOME: cwd, CODEX_HOME: path.join(cwd, '.codex'), TMPDIR: cwd, PATH: '/usr/bin:/bin' };
  fs.mkdirSync(env.CODEX_HOME);
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return { cwd, env };
}

function server() {
  const { createInterface } = require('node:readline');
  const cwd = process.cwd();
  const mode = process.env.MODE;
  const uuid = number => '01889000-0000-7000-8000-00000000000' + number;
  const row = { id: uuid(1), source: 'vscode', cwd, updatedAt: 42, name: '제목' };
  const lines = createInterface({ input: process.stdin });
  lines.on('line', line => {
    const { method, params, id } = JSON.parse(line);
    const reply = result => console.log(JSON.stringify({ id, result }));
    switch (method) {
      case 'initialize':
        console.log(JSON.stringify({ method: 'configWarning' }));
        return reply({});
      case 'initialized': return;
      case 'thread/list':
        if (mode === 'stall') {
          require('node:fs').writeFileSync('ready', String(process.pid));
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
  fs.writeFileSync(path.join(cwd, 'app-server'), '(' + server.toString() + ')();');
  const provider = createCodexProvider({ binary: process.execPath, cwd, env: { ...env, MODE: mode } });
  t.after(() => provider.dispose());
  return { provider, cwd, session: { provider: 'codex', id: '01889000-0000-7000-8000-000000000001',
    title: '제목', cwd, updatedAt: 42000 } };
}

test('lists all cursors, deduplicates and filters to selected roots and interactive sources', async t => {
  const { cwd, provider, session } = fixture(t);
  assert.deepEqual(await provider.list({ roots: [] }), []);
  const [first, second, ...other] = await provider.list({ roots: [cwd + '/'] });
  assert.deepEqual(first, session);
  assert.equal(second.title.length, 80);
  assert.match(second.title, /^하나 둘 a+…$/);
  assert.deepEqual(other, []);
  assert.equal((await provider.list({ all: true })).length, 3);
});

test('rejects stale, wrong-project, and unconfirmed renames', async t => {
  const { provider, session } = fixture(t, 'stale');
  await assert.rejects(provider.rename({ ...session, title: 'earlier' }, 'new'), /새로 고친/);
  await assert.rejects(provider.rename({ ...session, cwd: '/' }, 'new'), /새로 고친/);
  await assert.rejects(provider.rename(session, '  '), /한 줄/);
  const other = fixture(t, 'ignore');
  await assert.rejects(other.provider.rename(other.session, 'new'), /저장된 이름/);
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
