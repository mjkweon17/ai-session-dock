'use strict';

const { constants } = require('node:fs');
const { open } = require('node:fs/promises');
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
  return { ...result, state: Date.now() - at > STALE_RUN_MS ? 'idle' : 'running' };
}

function latest(buffer, offset, id) {
  const lines = buffer.toString('utf8').split('\n');
  // The first record can be truncated when the tail starts mid-line.
  for (let i = lines.length - 1; i >= (offset ? 1 : 0); i--) {
    if (!lines[i].slice(0, 256).includes('"event_msg"')) continue;
    let record;
    try { record = JSON.parse(lines[i]); } catch { continue; }
    const result = eventActivity(record, id);
    if (result) return result;
  }
}

// Only paths from thread/list are accepted. Some rollouts have a second UUID after the thread ID.
async function readCodexActivity({ id, provider, activityPath: file }) {
  if (provider !== 'codex' || typeof id !== 'string' || !uuid.test(id) || typeof file !== 'string' || !path.isAbsolute(file)) return;
  const name = path.basename(file);
  if (!name.endsWith('.jsonl') || !name.slice(0, -6).split('_')[0].endsWith(id)) return;
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size) return;
    const length = Math.min(stat.size, FIRST_READ);
    const tail = Buffer.allocUnsafe(length);
    const start = stat.size - length;
    if ((await handle.read(tail, 0, length, start)).bytesRead !== length) return;
    const result = latest(tail, start, id);
    if (result || !start) return result;
    const extra = Math.min(start, MAX_READ - length);
    const prefix = Buffer.allocUnsafe(extra);
    if ((await handle.read(prefix, 0, extra, start - extra)).bytesRead !== extra) return;
    return latest(Buffer.concat([prefix, tail]), start - extra, id);
  } catch {
    // Missing, rotated or inaccessible rollouts must not clear the caller's recent state.
    return;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

module.exports = { readCodexActivity, STALE_RUN_MS };
