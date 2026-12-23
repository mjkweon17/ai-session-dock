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
  const item = { id: randomUUID(), cwd: '/demo/project', provider: 'claude' };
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

test('Claude activity paths match Linux SDK encoding and validate the session ID', () => {
  const id = randomUUID();
  const env = { HOME: '/home/tester' };
  assert.equal(claudeActivityPath({ id, cwd: '/demo/a.b/space dir/' }, env),
    '/home/tester/.claude/projects/-demo-a-b-space-dir/' + id + '.jsonl');
  const folder = claudeActivityPath({ id, cwd: '/demo/' + 'x'.repeat(210) }, env);
  assert.match(path.basename(path.dirname(folder)), /^-demo-x{194}-[a-z0-9]+$/);
  assert.equal(claudeActivityPath({ id: '../' + id, cwd: '/demo' }, env), undefined);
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
