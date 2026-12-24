'use strict';

const { lstat, readdir } = require('node:fs/promises');
const { userHome } = require('./runtime');
const path = require('node:path');
const { claudeActivityPath } = require('./claude-activity');
const { openRegularFile } = require('./local-file');
const { uuid, folderKey, cleanTitle, previewTitle } = require('./model');

const chunkSize = 32 * 1024;
const sampleId = '00000000-0000-4000-8000-000000000000';

async function sample(file, size) {
  async function lines(start, length) {
    const bytes = Buffer.allocUnsafe(length);
    if ((await file.read(bytes, 0, length, start)).bytesRead !== length) return [];
    const result = bytes.toString('utf8').split('\n');
    if (start) result.shift();
    if (start + length < size) result.pop();
    return result;
  }
  if (size <= chunkSize * 2) return lines(0, size);
  const head = await lines(0, chunkSize);
  const tail = await lines(size - chunkSize, chunkSize);
  return head.concat(tail.filter(line => line.includes('"custom-title"')));
}

function prompt(row) {
  const msg = row.message;
  if (row.isMeta || row.isCompactSummary || row.promptSource === 'system' || row.isInterrupted
      || !msg || (msg.role && msg.role !== 'user')) return;
  const content = msg.content;
  const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }];
  if (blocks.some(b => b?.type === 'tool_result' || (b?.type === 'text'
      && /<(?:local-command-|command-(?:name|args|message)>|bash-(?:input|stdout|stderr)>)/i.test(b.text)))) return;
  for (const block of blocks) {
    if (block?.type !== 'text') continue;
    const text = cleanTitle(block.text);
    if (!text || /^(?:<|\[Request interrupted by user)/i.test(text)
        || /<(?:system-reminder|ide_opened_file|ide_selection)>/i.test(text)) continue;
    return previewTitle(text);
  }
}

async function readSession(activityPath, id, roots) {
  let file;
  try {
    const opened = await openRegularFile(activityPath);
    if (!opened) return;
    file = opened.handle;
    const info = opened.stats;
    let cwd, first, custom;
    for (const line of await sample(file, info.size)) {
      if (!line.includes('"user"') && !line.includes('"custom-title"') && !line.includes('"entrypoint"')) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (row?.sessionId !== id || row.isSidechain || row.agentId) continue;
      if (row.entrypoint && /^(?:sdk|agent-sdk)(?:[-_]|$)/i.test(row.entrypoint)) return;
      if (row.type === 'custom-title' && typeof row.customTitle === 'string') {
        custom = Array.from(cleanTitle(row.customTitle)).slice(0, 200).join('');
      }
      if (first || row.type !== 'user' || typeof row.cwd !== 'string'
          || !path.isAbsolute(row.cwd) || row.cwd.includes('\0')) continue;
      first = prompt(row);
      if (!first) continue;
      cwd = path.resolve(row.cwd);
      if (roots && !roots.has(folderKey(cwd))) return;
    }
    if (first) return { provider:'claude', id, cwd, title:custom || first, updatedAt:info.mtimeMs, activityPath };
  } catch {
    // A transcript may be removed or rotated while the directory is being read.
    return;
  } finally {
    if (file) await file.close().catch(() => {});
  }
}

function projectFolders(cwd, config) {
  const drive = process.platform === 'win32' && /^[a-z]:/i.test(cwd);
  const paths = drive ? [cwd[0].toLowerCase() + cwd.slice(1), cwd[0].toUpperCase() + cwd.slice(1)] : [cwd];
  const folders = new Set();
  for (const folder of paths) {
    const file = claudeActivityPath({ id: sampleId, cwd: folder }, { CLAUDE_CONFIG_DIR: config });
    const dir = path.dirname(file);
    folders.add(folderKey(dir));
    if (drive) {
      const legacy = path.basename(dir).replace(/^([a-z])--/i, '$1-');
      folders.add(folderKey(path.join(path.dirname(dir), legacy)));
    }
  }
  return folders;
}

async function listTranscripts({ roots = [], all = false } = {}, env = process.env) {
  const config = env.CLAUDE_CONFIG_DIR || path.join(userHome(env), '.claude');
  if (!path.isAbsolute(config)) return [];
  const projects = path.join(config, 'projects');
  const scope = all ? undefined : new Set();
  const folders = new Set();
  if (scope) {
    for (const cwd of roots) {
      if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) continue;
      scope.add(folderKey(cwd));
      for (const folder of projectFolders(cwd, config)) folders.add(folder);
    }
    if (!scope.size) return [];
  }
  for (const dir of [config, projects]) {
    if (!(await lstat(dir).catch(() => null))?.isDirectory()) return [];
  }
  const sessions = new Map();
  for (const dir of await readdir(projects, { withFileTypes:true })) {
    const project = path.join(projects, dir.name);
    if (!dir.isDirectory() || (scope && !folders.has(folderKey(project)))) continue;
    if (!(await lstat(project).catch(() => null))?.isDirectory()) continue;
    const files = (await readdir(project, { withFileTypes:true }).catch(() => [])).values();
    async function scan() {
      for (const entry of files) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
        const id = entry.name.slice(0, -6);
        if (!uuid.test(id)) continue;
        const row = await readSession(path.join(project, entry.name), id, scope);
        if (row && (!sessions.has(id) || sessions.get(id).updatedAt < row.updatedAt)) sessions.set(id, row);
      }
    }
    await Promise.all(Array.from({ length:4 }, scan));
  }
  return [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

module.exports = { listTranscripts };
