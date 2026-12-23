'use strict';

const { readdir, stat } = require('node:fs/promises');
const { homedir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Worker, parentPort, workerData } = require('node:worker_threads');

const workerRole = 'ai-session-dock-claude-metadata';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const stale = 'Claude 세션 정보가 변경되었습니다. 목록을 새로 고친 뒤 다시 시도하세요.';

class ClaudeError extends Error {}

async function sdkCandidates(sdkPath) {
  if (sdkPath) {
    if (!path.isAbsolute(sdkPath)) throw new ClaudeError('Claude Agent SDK의 절대 경로를 지정하세요.');
    const info = await stat(sdkPath).catch(() => undefined);
    return [info?.isDirectory() ? path.join(sdkPath, 'sdk.mjs') : sdkPath];
  }
  const cache = path.join(process.env.HOME || homedir(), '.vscode-server/data/agent-host/sdk-cache/claude');
  const entries = await readdir(cache, { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isDirectory() && /^\d+\.\d+\.\d+$/.test(entry.name))
    .map(entry => entry.name)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map(version => path.join(cache, version, 'linux-x64/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs'));
}

async function loadSdk(sdkPath, required = ['listSessions', 'getSessionInfo', 'renameSession']) {
  for (const file of await sdkCandidates(sdkPath)) {
    const sdk = await import(pathToFileURL(file).href).catch(() => undefined);
    if (required.every(key => typeof sdk?.[key] === 'function')) {
      return sdk;
    }
  }
  throw new ClaudeError('Claude Agent SDK를 불러오지 못했습니다. sdk.mjs 경로를 확인하세요.');
}

function titleFor(info) {
  if (info.customTitle?.trim()) return info.customTitle.trim();
  const preview = info.summary?.trim() || info.firstPrompt?.trim() || 'Claude Code';
  const text = preview.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  const chars = Array.from(text);
  return chars.length > 80 ? chars.slice(0, 79).join('').trimEnd() + '…' : text;
}

async function list(sdk, { roots = [], all = false }) {
  const dirs = all ? [undefined] : new Set(roots.filter(dir => typeof dir === 'string' && path.isAbsolute(dir)));
  const sessions = new Map();
  for (const dir of dirs) {
    const rows = await sdk.listSessions({ dir, includeWorktrees: false, includeProgrammatic: false });
    for (const row of rows) {
      const id = row.sessionId;
      if (!uuid.test(id)) continue;
      const updatedAt = Number.isFinite(row.lastModified) ? row.lastModified : 0;
      if (sessions.get(id)?.updatedAt >= updatedAt) continue;
      const cwd = typeof row.cwd === 'string' && path.isAbsolute(row.cwd) ? path.resolve(row.cwd) : dir || '';
      if (dir && cwd !== path.resolve(dir)) continue;
      sessions.set(id, { provider: 'claude', id, title: titleFor(row), cwd, updatedAt });
    }
  }
  return [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

async function rename(sdk, { session, title }) {
  const { provider, id, cwd } = session;
  if (provider !== 'claude' || !uuid.test(id) || !cwd || !path.isAbsolute(cwd)) {
    throw new ClaudeError('Claude 세션의 프로젝트 경로나 ID를 확인할 수 없습니다.');
  }
  const options = { dir: cwd };
  const current = await sdk.getSessionInfo(id, options);
  if (current?.sessionId !== id) throw new ClaudeError('이 프로젝트에서 Claude 세션을 찾을 수 없습니다.');
  if (current.cwd && path.resolve(current.cwd) !== path.resolve(cwd)) throw new ClaudeError(stale);
  if (current.customTitle === title) return;
  if (typeof session.title === 'string' && titleFor(current) !== session.title) {
    throw new ClaudeError(stale);
  }
  await sdk.renameSession(id, title, options);
  const saved = await sdk.getSessionInfo(id, options);
  if (saved?.sessionId !== id || saved.customTitle !== title) {
    throw new ClaudeError('Claude 세션에 변경한 제목이 저장됐는지 확인하지 못했습니다.');
  }
}

if (workerData?.role === workerRole) {
  let sdk;
  let queue = Promise.resolve();
  async function respond({ key, action, args }) {
    try {
      sdk ??= await loadSdk(workerData.sdkPath);
      const value = await (action === 'list' ? list : rename)(sdk, args);
      parentPort.postMessage({ key, value });
    } catch (error) {
      const fallback = action === 'list' ? 'Claude 세션을 불러오지 못했습니다.' : 'Claude 세션 이름을 저장하지 못했습니다.';
      parentPort.postMessage({ key, error: error instanceof ClaudeError ? error.message : fallback });
    }
  }
  parentPort.on('message', message => {
    queue = queue.then(() => respond(message));
  });
}

function createClaudeProvider({ sdkPath, env = process.env } = {}) {
  let worker;
  let nextKey = 0;
  let disposed = false;
  const pending = new Map();

  function stop(instance) {
    if (worker !== instance) return;
    worker = undefined;
    for (const call of pending.values()) call.reject(new Error('Claude 세션 조회 프로세스가 종료됐습니다.'));
    pending.clear();
  }

  function start() {
    const scopedEnv = { HOME: env.HOME || homedir() };
    if (env.CLAUDE_CONFIG_DIR) scopedEnv.CLAUDE_CONFIG_DIR = env.CLAUDE_CONFIG_DIR;
    const instance = new Worker(__filename, {
      env: scopedEnv,
      execArgv: [],
      workerData: { role: workerRole, sdkPath }
    });
    instance.on('message', ({ key, error, value }) => {
      const call = pending.get(key);
      if (!call) return;
      pending.delete(key);
      if (error) call.reject(new Error(error));
      else call.resolve(value);
    });
    instance.once('error', () => stop(instance));
    instance.once('exit', () => stop(instance));
    return instance;
  }

  async function request(action, args) {
    if (disposed) throw new Error('Claude 세션 조회가 종료됐습니다.');
    worker ??= start();
    const key = nextKey++;
    worker.postMessage({ key, action, args });
    return new Promise((resolve, reject) => pending.set(key, { resolve, reject }));
  }

  return {
    async list({ roots = [], all = false }) {
      if (!all && !roots.some(dir => typeof dir === 'string' && path.isAbsolute(dir))) return [];
      return request('list', { roots, all });
    },
    async rename({ provider, id, cwd, title: previousTitle }, newTitle) {
      const title = newTitle.trim();
      if (!title) throw new Error('제목을 입력하세요.');
      if (/\p{Cc}/u.test(title)) throw new Error('제목은 한 줄로 입력하세요.');
      await request('rename', { session: { provider, id, cwd, title: previousTitle }, title });
    },
    dispose() {
      disposed = true;
      if (worker) {
        const instance = worker;
        stop(instance);
        return instance.terminate();
      }
    }
  };
}

module.exports = { createClaudeProvider, loadSdk };
