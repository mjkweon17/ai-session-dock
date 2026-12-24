'use strict';

const { openRegularFile } = require('./local-file');
const { userHome } = require('./runtime');
const path = require('node:path');
const { uuid } = require('./model');

const maxTail = 128 * 1024;
const staleAfter = 30 * 60_000;

// Match the Claude SDK's project directory, including its long-path suffix.
function claudeActivityPath({ id, cwd }, env = process.env) {
  if (typeof id !== 'string' || !uuid.test(id) || typeof cwd !== 'string' || !path.isAbsolute(cwd)) return;
  const project = path.resolve(cwd);
  let key = project.replace(/[^a-zA-Z0-9]/g, '-');
  if (key.length > 200) {
    let hash = 0;
    for (let i = 0; i < project.length; i++) hash = (31 * hash + project.charCodeAt(i)) | 0;
    key = key.slice(0, 200) + '-' + Math.abs(hash).toString(36);
  }
  const root = env.CLAUDE_CONFIG_DIR || path.join(userHome(env), '.claude');
  if (!path.isAbsolute(root)) return;
  return path.join(root, 'projects', key, id + '.jsonl');
}

function stateOf(row) {
  const msg = row.message;
  if (row.isApiErrorMessage || row.isInterrupted) return 'idle';
  if (row.type === 'system') {
    if (['interrupt', 'interrupted', 'abort', 'cancelled', 'api_error'].includes(row.subtype)) return 'idle';
    return;
  }
  if (row.type === 'api-request') {
    // Auxiliary calls (e.g. title generation) can run after a completed answer.
    if (['sdk', 'main_thread'].includes(row.querySource)) return 'running';
    return;
  }
  if (!msg) return;
  const blocks = Array.isArray(msg.content) ? msg.content : [];
  if (row.type === 'user') {
    const text = typeof msg.content === 'string' ? msg.content : blocks.find(b => b?.type === 'text')?.text;
    if (typeof text === 'string' && /^\[Request interrupted by user[^\]]*\]/.test(text)) return 'idle';
    if (row.isMeta || row.isCompactSummary || row.promptSource === 'system') return;
    if (typeof text === 'string' && /^<(?:local-command-|command-name>)/.test(text)) return;
    return 'running';
  }
  if (row.type !== 'assistant') return;
  if (row.error || msg.model === '<synthetic>' || ['error', 'cancelled', 'aborted'].includes(msg.stop_reason)) {
    return 'idle';
  }
  // The IDE can stamp end_turn on a thinking block before it writes the actual reply.
  if (blocks.length && blocks.every(b => ['thinking', 'redacted_thinking'].includes(b?.type))) return 'running';
  if (['end_turn', 'stop_sequence', 'refusal'].includes(msg.stop_reason)) return 'completed';
  if (msg.stop_reason === 'max_tokens') return 'idle';
  return 'running';
}

function activity(state, at) {
  if ((state === 'running' || state === 'waiting') && Date.now() - at >= staleAfter) state = 'idle';
  return { state, at };
}

async function readClaudeActivity(item) {
  if (!item || (item.provider && item.provider !== 'claude') || typeof item.id !== 'string' || !uuid.test(item.id)) return;
  const file = item.activityPath || claudeActivityPath(item);
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.basename(file) !== item.id + '.jsonl') return;
  let handle;
  try {
    const opened = await openRegularFile(file);
    if (!opened) return;
    handle = opened.handle;
    const stats = opened.stats;
    const size = Math.min(stats.size, maxTail);
    const buffer = Buffer.allocUnsafe(size);
    const { bytesRead } = await handle.read(buffer, 0, size, stats.size - size);
    if (bytesRead !== size) return;
    const lines = buffer.toString('utf8').split('\n');
    // Walk only the latest tool batch backwards. Results for parallel tools
    // can arrive while Claude is still waiting for an answer.
    const results = new Map();
    let toolAt;
    // Never parse a clipped record. A following write may finish an in-flight line.
    for (let i = lines.length - 1; i >= (stats.size > size ? 1 : 0); i--) {
      if (!lines[i]) continue;
      let row;
      try { row = JSON.parse(lines[i]); } catch { break; }
      if (!row || row.sessionId !== item.id || row.isSidechain || !row.timestamp) continue;
      const at = Date.parse(row.timestamp);
      if (!Number.isFinite(at) || at <= 0) continue;
      const state = stateOf(row);
      if (!state) continue;
      const blocks = row.message?.content;
      if (state === 'running' && Array.isArray(blocks)) {
        if (row.type === 'user' && blocks.some(b => b?.type === 'tool_result')) {
          toolAt ??= at;
          for (const b of blocks) {
            if (b?.type === 'tool_result' && b.tool_use_id && !results.has(b.tool_use_id)) {
              results.set(b.tool_use_id, b.is_error === true);
            }
          }
          continue;
        }
        if (row.type === 'assistant' && blocks.some(b => b?.type === 'tool_use')) {
          toolAt ??= at;
          const questions = blocks.filter(b => b?.type === 'tool_use' && b.name === 'AskUserQuestion'
            && typeof b.id === 'string' && b.id.trim());
          if (questions.some(q => !results.has(q.id))) return activity('waiting', toolAt);
          if (questions.some(q => results.get(q.id))) return activity('idle', toolAt);
          if (questions.length) return activity('running', toolAt);
          continue;
        }
      }
      if (toolAt) break;
      return activity(state, at);
    }
    if (toolAt) return activity('running', toolAt);
  } catch {
    // The transcript can disappear or rotate between a filesystem event and this read.
    return;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

module.exports = { claudeActivityPath, readClaudeActivity };
