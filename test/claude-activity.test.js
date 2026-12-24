'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { claudeActivityPath, readClaudeActivity } = require('../src/claude-activity');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(__dirname, '.claude-activity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const item = { id: randomUUID(), cwd: path.join(dir, 'project'), provider: 'claude' };
  item.activityPath = claudeActivityPath(item, { CLAUDE_CONFIG_DIR: dir });
  fs.mkdirSync(path.dirname(item.activityPath), { recursive: true });
  const append = (type, fields = {}, at = Date.now()) => {
    const row = { type, sessionId: item.id, timestamp: new Date(at).toISOString(), ...fields };
    fs.appendFileSync(item.activityPath, JSON.stringify(row) + '\n');
    return at;
  };
  const read = () => readClaudeActivity(item);
  return { item, append, read };
}

test('Claude activity paths match native SDK encoding and validate the session ID', () => {
  const id = randomUUID();
  const windows = process.platform === 'win32';
  const root = windows ? 'C:/' : '/';
  const env = { HOME: path.join(root, 'home', 'tester') };
  const project = path.join(root, 'demo');
  const prefix = windows ? 'C--demo-' : '-demo-';
  const cwd = path.join(project, 'a.b', 'space dir') + path.sep;
  assert.equal(claudeActivityPath({ id, cwd }, env),
    path.join(env.HOME, '.claude', 'projects', prefix + 'a-b-space-dir', id + '.jsonl'));
  const folder = claudeActivityPath({ id, cwd: path.join(project, 'x'.repeat(210)) }, env);
  const name = path.basename(path.dirname(folder));
  assert.equal(name.slice(0, 200), prefix.padEnd(200, 'x'));
  assert.match(name.slice(200), /^-[a-z0-9]+$/);
  assert.equal(claudeActivityPath({ id: '../' + id, cwd: project }, env), undefined);
  assert.equal(claudeActivityPath({ id, cwd: './relative' }, env), undefined);
});

test('Claude tracks requests, tool execution and thinking before the final answer', async t => {
  const { append, read } = fixture(t);
  const user = append('user', { message: { content: 'demo' } });
  assert.deepEqual(await read(), { state: 'running', at: user });
  const tool = append('assistant', { message: { stop_reason: 'tool_use', content: [{ type: 'tool_use' }] } });
  assert.deepEqual(await read(), { state: 'running', at: tool });
  const result = append('user', { message: { content: [{ type: 'tool_result' }] } });
  assert.deepEqual(await read(), { state: 'running', at: result });
  const request = append('api-request', { querySource: 'sdk' });
  assert.deepEqual(await read(), { state: 'running', at: request });
  const thinking = append('assistant', { message: { stop_reason: 'end_turn', content: [{ type: 'thinking' }] } });
  assert.deepEqual(await read(), { state: 'running', at: thinking });
  const done = append('assistant', { message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'example' }] } });
  append('cost-state');
  append('custom-title');
  append('api-request', { querySource: 'title' });
  append('user', { message: { content: 'demo' }, isMeta: true });
  append('user', { message: { content: 'demo' }, isSidechain: true });
  append('user', { message: { content: 'demo' }, sessionId: randomUUID() });
  assert.deepEqual(await read(), { state: 'completed', at: done });
});

test('Claude waits only for an unresolved AskUserQuestion in the current main tool batch', async t => {
  const { append, read } = fixture(t);
  const ask = { type: 'tool_use', name: 'AskUserQuestion', id: 'ask1', input: { questions: [] } };
  const result = { type: 'tool_result', tool_use_id: ask.id };
  const question = { message: { stop_reason: 'tool_use', content: [ask] } };
  const asked = append('assistant', question);
  append('api-request', { querySource: 'title' });
  append('ai-title');
  append('user', { message: { content: [result] }, isSidechain: true });
  append('user', { message: { content: [result] }, sessionId: randomUUID() });
  assert.deepEqual(await read(), { state: 'waiting', at: asked });
  const parallel = append('user', { message: { content: [{ ...result, tool_use_id: 'read1' }] } });
  assert.deepEqual(await read(), { state: 'waiting', at: parallel });
  const answered = append('user', { message: { content: [result] } });
  assert.deepEqual(await read(), { state: 'running', at: answered });
  const done = append('assistant', { message: { stop_reason: 'end_turn', content: [{ type: 'text' }] } });
  assert.deepEqual(await read(), { state: 'completed', at: done });

  append('assistant', question);
  const cancelled = append('user', { message: { content: [{ ...result, is_error: true }] } });
  assert.deepEqual(await read(), { state: 'idle', at: cancelled });
  append('assistant', question);
  const stopped = append('system', { subtype: 'interrupt' });
  assert.deepEqual(await read(), { state: 'idle', at: stopped });
  const stale = append('assistant', question, Date.now() - 31 * 60_000);
  assert.deepEqual(await read(), { state: 'idle', at: stale });
});

test('Claude ignores tool names in text, sidechains and unidentifiable tool calls', async t => {
  const { append, read } = fixture(t);
  const fake = { type: 'tool_use', name: 'AskUserQuestion', id: 'ask1' };
  const user = append('user', { message: { content: [fake] } });
  append('assistant', { isSidechain: true, message: { content: [fake] } });
  assert.deepEqual(await read(), { state: 'running', at: user });
  for (const block of [{ ...fake, id: '' }, { ...fake, name: 'Other' },
    { type: 'text', text: JSON.stringify(fake) }]) {
    const at = append('assistant', { message: { content: [block] } });
    assert.deepEqual(await read(), { state: 'running', at });
  }
  append('assistant', { message: { content: [fake] } });
  const next = append('api-request', { querySource: 'main_thread' });
  assert.deepEqual(await read(), { state: 'running', at: next });
});

test('Claude interruptions, API failures and stale activity do not mark a successful answer', async t => {
  const { append, read } = fixture(t);
  for (const content of ['[Request interrupted by user]', [{ type: 'text', text: '[Request interrupted by user for tool use]' }]]) {
    append('user', { message: { content: 'demo' } });
    const at = append('user', { message: { content } });
    assert.deepEqual(await read(), { state: 'idle', at });
  }
  const failure = append('assistant', { isApiErrorMessage: true, message: { stop_reason: 'stop_sequence' } });
  assert.deepEqual(await read(), { state: 'idle', at: failure });
  const stale = append('user', { message: { content: 'demo' } }, Date.now() - 31 * 60_000);
  assert.deepEqual(await read(), { state: 'idle', at: stale });
});

test('Claude handles missing, oversized, incomplete, and symlinked transcripts safely', async t => {
  const { item, append, read } = fixture(t);
  assert.equal(await read(), undefined);
  append('assistant', { message: { stop_reason: 'end_turn' } });
  append('api-request-shape', { shape: 'x'.repeat(256 * 1024) });
  assert.equal(await read(), undefined);
  const running = append('user', { message: { content: 'demo' } });
  assert.deepEqual(await read(), { state: 'running', at: running });
  assert.equal(await readClaudeActivity({ ...item, provider: 'codex' }), undefined);
  assert.equal(await readClaudeActivity({ ...item, id: randomUUID() }), undefined);
  assert.equal(await readClaudeActivity({ ...item, activityPath: 123 }), undefined);
  fs.appendFileSync(item.activityPath, '{"type":"assi');
  assert.equal(await read(), undefined);
  const other = item.activityPath + '.original';
  fs.renameSync(item.activityPath, other);
  fs.writeFileSync(other, JSON.stringify({ type: 'user', sessionId: item.id, message: { content: 'demo' },
    timestamp: new Date().toISOString() }));
  fs.symlinkSync(other, item.activityPath);
  assert.equal(await read(), undefined);
});
