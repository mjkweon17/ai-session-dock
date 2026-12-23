'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { readCodexActivity, STALE_RUN_MS } = require('../src/codex-activity');

function fixture(t, alternate = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-activity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const id = randomUUID();
  const file = path.join(dir, 'rollout-2026-09-28T12-20-05-' + id + (alternate ? '_' + randomUUID() : '') + '.jsonl');
  const session = { id, provider: 'codex', activityPath: file, updatedAt: Date.now() };
  const append = (type, ms, props = {}) => {
    fs.appendFileSync(file, JSON.stringify({
      timestamp: new Date(ms).toISOString(), type: 'event_msg', payload: { type, turn_id: 'test-1', ...props }
    }) + '\n');
  };
  return { file, session, append, read: () => readCodexActivity(session) };
}

test('running through intermediate item completions until the matching task completes', async t => {
  const { read, append, session } = fixture(t);
  const now = Date.now() - 5000;
  append('task_started', now);
  assert.deepEqual(await read(), { state: 'running', at: now, turnId: 'test-1' });
  append('item_completed', now + 1000, { thread_id: session.id, item: { type: 'CommandExecution' } });
  append('token_count', now + 1001);
  assert.deepEqual(await read(), { state: 'running', at: now + 1000, turnId: 'test-1' });
  append('task_complete', now + 2000, { last_agent_message: 'must never be returned' });
  append('thread_settings_applied', now + 3000);
  append('item_completed', now + 4000, { thread_id: randomUUID(), item: { type: 'Reasoning' } });
  assert.deepEqual(await read(), { state: 'completed', at: now + 2000, turnId: 'test-1' });
  append('task_started', now + 4500, { turn_id: 'test-2' });
  assert.deepEqual(await read(), { state: 'running', at: now + 4500, turnId: 'test-2' });
});

test('aborts, failures and stale runs do not create completion alerts', async t => {
  const { read, append } = fixture(t);
  const now = Date.now();
  append('task_started', now - STALE_RUN_MS - 1000);
  assert.equal((await read()).state, 'idle');
  append('item_completed', now - 100, { item: { type: 'Reasoning' } });
  assert.equal((await read()).state, 'running');
  for (const type of ['turn_aborted', 'turn_failed', 'error']) {
    append('task_started', now);
    append(type, now);
    assert.equal((await read()).state, 'idle');
  }
});

test('two-UUID rollouts report old completion event times, even after metadata writes', async t => {
  const { read, append, file } = fixture(t, true);
  const old = Date.parse('2020-01-01T00:00:00.000Z');
  append('task_complete', old, { turn_id: undefined, last_agent_message: 'x'.repeat(32000) });
  append('thread_name_updated', Date.now());
  fs.appendFileSync(file, '{"type":"event_msg","payload":');
  assert.deepEqual(await read(), { state: 'completed', at: old });
});

test('large transcripts read only the tail and accept recent progress within a long turn', async t => {
  const { read, append, session } = fixture(t);
  const now = Date.now();
  append('task_complete', now - 1000);
  append('raw_response_completed', now - 900, { ignored: 'x'.repeat(300000) });
  assert.equal(await read(), undefined);
  append('item_completed', now, { thread_id: session.id, item: { type: 'Reasoning' } });
  assert.deepEqual(await read(), { state: 'running', at: now, turnId: 'test-1' });
});

test('missing, invalid and unrelated files are ignored', async t => {
  const { read, session, append, file } = fixture(t);
  assert.equal(await read(), undefined);
  append('task_complete', Date.now());
  assert.equal(await readCodexActivity({ ...session, provider: 'claude' }), undefined);
  assert.equal(await readCodexActivity({ ...session, id: randomUUID() }), undefined);
  assert.equal(await readCodexActivity({ ...session, activityPath: path.basename(file) }), undefined);
  const link = path.join(path.dirname(file), 'symlink-' + session.id + '.jsonl');
  fs.symlinkSync(file, link);
  assert.equal(await readCodexActivity({ ...session, activityPath: link }), undefined);
});
