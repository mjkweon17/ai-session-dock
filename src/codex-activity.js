'use strict';

const { openRegularFile } = require('./local-file');
const path = require('node:path');
const { uuid } = require('./model');

const STALE_RUN_MS = 30 * 60 * 1000;
const FIRST_READ = 16 * 1024;
const MAX_READ = 256 * 1024;

function eventActivity(record, id) {
  const event = record?.payload;
  if (record?.type !== 'event_msg' || !event || (event.thread_id && event.thread_id !== id)) return;
  const at = Date.parse(record.timestamp);
  if (!Number.isFinite(at) || at <= 0) return;
  const turnId = event.turn_id;
  const result = { at };
  if (typeof turnId === 'string' && /^[a-z0-9._-]{1,128}$/i.test(turnId)) result.turnId = turnId;
  switch (event.type) {
    case 'task_complete':
      return { ...result, state: 'completed' };
    case 'turn_aborted':
    case 'turn_failed':
    case 'task_aborted':
    case 'error':
      return { ...result, state: 'idle' };
    case 'item_completed':
      // A turn can exceed our tail window. A completed item is progress, not the end of a turn.
      if (!result.turnId || !event.item?.type) return;
      break;
    case 'task_started':
      break;
    default:
      return;
  }
  return { ...result, state: 'running' };
}

function parseJson(value) {
  try { return JSON.parse(value); } catch { return; }
}

function answerQuestions(text, pending) {
  if (typeof text !== 'string') return false;
  const match = /^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/.exec(text.trim());
  const answers = match && parseJson(match[1]);
  if (!Array.isArray(answers)) return false;
  let changed = false;
  for (const answer of answers) {
    const key = parseJson(answer?.questionItemId);
    if (Array.isArray(key) && key[0] === 'request_user_input_async' && pending.get(key[1]) === 'async') {
      pending.delete(key[1]);
      changed = true;
    }
  }
  return changed;
}

// The async tool finishes when Codex accepts the question. The user's
// response arrives later as a separate message, possibly after other work.
function updateQuestions(record, pending) {
  const p = record.payload;
  const item = p.type === 'item_completed' ? p.item : undefined;
  if (item?.type === 'AgentMessage' && item.delivery === 'async' && Array.isArray(item.questions)
      && item.questions.length && typeof item.id === 'string' && item.id) {
    pending.set(item.id, 'async');
    return true;
  }
  if (record.type === 'response_item' && typeof p.call_id === 'string' && p.call_id) {
    if (p.type === 'function_call' && ['request_user_input', 'request_user_input_async'].includes(p.name)) {
      pending.set(p.call_id, p.name === 'request_user_input' ? 'sync' : 'async');
      return true;
    }
    if (p.type === 'function_call_output' && pending.has(p.call_id)) {
      if (pending.get(p.call_id) === 'async' && parseJson(p.output)?.accepted === true) return false;
      return pending.delete(p.call_id);
    }
  }
  if (!pending.size) return false;
  if (p.type === 'user_message') return answerQuestions(p.message, pending);
  const blocks = item?.type === 'UserMessage' ? item.content
    : p.type === 'message' && p.role === 'user' ? p.content : undefined;
  const count = pending.size;
  if (Array.isArray(blocks)) for (const block of blocks) answerQuestions(block?.text, pending);
  return count !== pending.size;
}

function latest(buffer, offset, id, previous, canExpand) {
  const lines = buffer.toString('utf8').split('\n');
  const records = [];
  let boundary = false;
  // The first record can be truncated when the tail starts mid-line.
  for (let i = lines.length - 1; i >= (offset ? 1 : 0); i--) {
    const line = lines[i], head = line.slice(0, 256);
    if (!head.includes('"event_msg"') && !head.includes('"function_call"')
        && !head.includes('"function_call_output"') && !line.includes('<send_user_message_question_reply>')) continue;
    const record = parseJson(line);
    const p = record?.payload;
    if (!p || (p.thread_id && p.thread_id !== id)) continue;
    const event = eventActivity(record, id);
    if (!['response_item', 'event_msg'].includes(record.type)) continue;
    if (event || p.type === 'function_call' || p.type === 'function_call_output'
        || line.includes('<send_user_message_question_reply>')) records.push({ record, event });
    if (event && (event.state !== 'running' || p.type === 'task_started')) {
      boundary = true;
      break;
    }
  }
  // Ordinary completed turns need only the small tail. For longer active
  // turns, look back for questions and carry only unresolved IDs across reads.
  if (!boundary && canExpand && !records.some(({ event }) => event?.at <= previous?.at)) return;
  const pending = new Map(!boundary && offset ? previous?.pending : undefined);
  let turnId = boundary ? undefined : previous?.turnId;
  let result;
  for (const { record, event } of records.reverse()) {
    if (event?.turnId) {
      if (turnId && turnId !== event.turnId) pending.clear();
      turnId = event.turnId;
    }
    if (event) result = event;
    const at = Date.parse(record.timestamp);
    if (!Number.isFinite(at) || at <= 0) continue;
    if (updateQuestions(record, pending)) result = { ...result, at, state: 'running' };
  }
  if (result?.state === 'running') {
    if (Date.now() - result.at >= STALE_RUN_MS) return { ...result, state: 'idle' };
    if (pending.size) return { ...result, turnId, state: 'waiting', pending };
  }
  return result;
}

// Only paths from thread/list are accepted. Some rollouts have a second UUID after the thread ID.
async function readCodexActivity({ id, provider, activityPath: file }, previous) {
  if (provider !== 'codex' || typeof id !== 'string' || !uuid.test(id) || typeof file !== 'string' || !path.isAbsolute(file)) return;
  const name = path.basename(file);
  if (!name.endsWith('.jsonl') || !name.slice(0, -6).split('_')[0].endsWith(id)) return;
  let handle;
  try {
    const opened = await openRegularFile(file);
    if (!opened) return;
    handle = opened.handle;
    const stat = opened.stats;
    const length = Math.min(stat.size, FIRST_READ);
    const tail = Buffer.allocUnsafe(length);
    const start = stat.size - length;
    if ((await handle.read(tail, 0, length, start)).bytesRead !== length) return;
    const result = latest(tail, start, id, previous, start > 0);
    if (result || !start) return result;
    const extra = Math.min(start, MAX_READ - length);
    const prefix = Buffer.allocUnsafe(extra);
    if ((await handle.read(prefix, 0, extra, start - extra)).bytesRead !== extra) return;
    return latest(Buffer.concat([prefix, tail]), start - extra, id, previous, false);
  } catch {
    // Missing, rotated or inaccessible rollouts must not clear the caller's recent state.
    return;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

module.exports = { readCodexActivity, STALE_RUN_MS };
