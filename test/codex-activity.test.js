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
  const response = (ms, payload) => fs.appendFileSync(file, JSON.stringify({
    timestamp: new Date(ms).toISOString(), type: 'response_item', payload
  }) + '\n');
  return { file, session, append, response, read: previous => readCodexActivity(session, previous) };
}

const question = call_id => ({ type: 'function_call', name: 'request_user_input_async',
  call_id, status: 'completed', arguments: '{"questions":[{"title":"private question"}]}' });
const accepted = call_id => ({ type: 'function_call_output', call_id, output: '{"accepted":true}' });
function reply(call_id) {
  const questionItemId = JSON.stringify(['request_user_input_async',call_id,0]);
  const answers = JSON.stringify([{ questionItemId, answer: 'private answer' }]);
  return '<send_user_message_question_reply>\n' + answers + '\n</send_user_message_question_reply>';
}

test('Codex async questions wait through acceptance and parallel work, until the matching user reply', async t => {
  const { read, append, response } = fixture(t);
  const now = Date.now() - 1000;
  append('task_started', now);
  append('item_completed', now+1, { item: { type:'AgentMessage', id:'a', delivery:'async', questions:[{}] } });
  assert.equal((await read()).state, 'waiting');
  response(now+2, question('a'));
  response(now+3, accepted('a'));
  append('item_completed', now+4, { item: { type:'Reasoning' } });
  response(now+5, { type:'message', role:'assistant', content:[{ type:'output_text',text:reply('a') }] });
  append('user_message', now+6, { message: reply('other') });
  const pending = await read();
  assert.equal(pending.state, 'waiting');
  assert.deepEqual([...pending.pending.keys()], ['a']);
  assert.ok(!JSON.stringify(pending).includes('private'));
  response(now+7, question('b'));
  response(now+8, accepted('b'));
  response(now+9, { type:'message', role:'user', content:[{ type:'input_text',text:reply('a') }] });
  assert.deepEqual([...(await read()).pending.keys()], ['b']);
  append('user_message', now+10, { message: reply('b') });
  assert.deepEqual(await read(), { state:'running', at:now+10, turnId:'test-1' });
  append('task_complete', now+11);
  assert.equal((await read()).state, 'completed');
});

test('Codex keeps unresolved question IDs when progress exceeds the tail window', async t => {
  const { read, append, response } = fixture(t);
  const now = Date.now() - 500;
  append('task_started', now);
  response(now+1, question('a'));
  response(now+2, accepted('a'));
  append('raw_response_completed', now+3, { ignored:'x'.repeat(32000) });
  append('item_completed', now+4, { item:{ type:'CommandExecution' } });
  const first = await read();
  assert.equal(first.state, 'waiting');
  append('raw_response_completed', now+5, { ignored:'x'.repeat(300000) });
  append('item_completed', now+6, { item:{ type:'Reasoning' } });
  const next = await read(first);
  assert.equal(next.state, 'waiting');
  append('item_completed', now+6, { item:{ type:'Reasoning' }, turn_id:'a-new-turn' });
  assert.equal((await read(next)).state, 'running');
});

test('Codex resolves a cached question on an indirect UserMessage event after a long tool call', async t => {
  const { read, append, response } = fixture(t);
  const now = Date.now() - 500;
  append('task_started', now);
  response(now+1, question('a'));
  const next = await read();
  append('raw_response_completed', now+5, { ignored:'x'.repeat(300000) });
  append('item_completed', now+7, { item:{ type:'UserMessage', content:[{type:'text',text:reply('a')}] } });
  assert.equal((await read(next)).state, 'running');
  assert.ok(next.pending.has('a'));
});

test('Codex blocking requests resolve on their output and abandoned questions do not leak into later turns', async t => {
  const { read, append, response } = fixture(t);
  const now = Date.now() - 1000;
  response(now-STALE_RUN_MS, question('expired'));
  assert.equal((await read()).state,'idle');
  append('task_started', now);
  response(now+1, { ...question('blocking'), name:'request_user_input' });
  assert.equal((await read()).state,'waiting');
  response(now+2, accepted('other'));
  assert.equal((await read()).state,'waiting');
  response(now+3, { type:'function_call_output', call_id:'blocking', output:'{}' });
  assert.equal((await read()).state,'running');
  response(now+4, question('a'));
  response(now+5, { ...accepted('a'), output:'{"accepted":false}' });
  assert.equal((await read()).state,'running');
  response(now+6, question('b'));
  const pending = await read();
  append('turn_aborted', now+7);
  assert.equal((await read(pending)).state,'idle');
  append('task_started', now+8);
  assert.equal((await read(pending)).state,'running');
  response(now+9, question('c'));
  append('task_complete', now+10);
  assert.equal((await read()).state,'completed');
});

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
