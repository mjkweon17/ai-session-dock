'use strict';

const { LocalizedError } = require('./i18n');

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Worker, parentPort, workerData } = require('node:worker_threads');
const { sdkCandidates, workerEnv } = require('./runtime');
const { folderKey, uuid, previewTitle } = require('./model');
const { listTranscripts } = require('./claude-transcripts');

const workerRole = 'ai-session-dock-claude-metadata';
const stale = 'claudeStale';

class ClaudeError extends LocalizedError {}

async function loadSdk(sdkPath, required = ['listSessions', 'getSessionInfo', 'renameSession']) {
  for (const file of await sdkCandidates(sdkPath, { storagePath: workerData?.storagePath })) {
    const sdk = await import(pathToFileURL(file).href).catch(() => undefined);
    if (required.every(key => typeof sdk?.[key] === 'function')) {
      return sdk;
    }
  }
  throw new ClaudeError('claudeSdk');
}

function titleFor(info) {
  const title = typeof info.customTitle === 'string' && info.customTitle.trim();
  const summary = typeof info.summary === 'string' && info.summary.trim();
  return title || previewTitle(summary || info.firstPrompt, 'Claude Code');
}

async function list(sdk, { roots = [], all = false }) {
  const dirs = all ? [undefined] : new Set(roots.filter(dir => typeof dir === 'string' && path.isAbsolute(dir)));
  const sessions = new Map();
  for (const dir of dirs) {
    const rows = await sdk.listSessions({ dir, includeWorktrees: false, includeProgrammatic: false });
    for (const row of rows) {
      const id = row?.sessionId;
      if (typeof id !== 'string' || !uuid.test(id)) continue;
      const updatedAt = Number.isFinite(row.lastModified) ? row.lastModified : 0;
      if (sessions.get(id)?.updatedAt >= updatedAt) continue;
      const cwd = typeof row.cwd === 'string' && path.isAbsolute(row.cwd) ? path.resolve(row.cwd) : dir || '';
      if (dir && folderKey(cwd) !== folderKey(dir)) continue;
      sessions.set(id, { provider: 'claude', id, title: titleFor(row), cwd, updatedAt });
    }
  }
  return [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

async function rename(sdk, { session, title }) {
  const { provider, id, cwd } = session;
  if (provider !== 'claude' || !uuid.test(id) || !cwd || !path.isAbsolute(cwd)) {
    throw new ClaudeError('claudeInvalid');
  }
  const options = { dir: cwd };
  const current = await sdk.getSessionInfo(id, options);
  if (current?.sessionId !== id) throw new ClaudeError('claudeMissing');
  if (current.cwd && folderKey(current.cwd) !== folderKey(cwd)) throw new ClaudeError(stale);
  if (current.customTitle === title) return;
  if (typeof session.title === 'string' && titleFor(current) !== session.title) {
    throw new ClaudeError(stale);
  }
  await sdk.renameSession(id, title, options);
  const saved = await sdk.getSessionInfo(id, options);
  if (saved?.sessionId !== id || saved.customTitle !== title) {
    throw new ClaudeError('claudeVerify');
  }
}

if (workerData?.role === workerRole) {
  let sdk;
  let queue = Promise.resolve();
  async function respond({ key, action, args }) {
    try {
      if (!sdk) {
        try {
          sdk = await loadSdk(workerData.sdkPath);
        } catch (error) {
          if (action !== 'list' || workerData.sdkPath || !(error instanceof ClaudeError)) throw error;
          const rows = await listTranscripts(args);
          return parentPort.postMessage({ key, value: rows.map(row => ({ ...row, readOnly: true })) });
        }
      }
      const value = await (action === 'list' ? list : rename)(sdk, args);
      parentPort.postMessage({ key, value });
    } catch (error) {
      const fallback = action === 'list' ? 'claudeList' : 'claudeRename';
      parentPort.postMessage({ key, error: error instanceof ClaudeError ? error.key : fallback });
    }
  }
  parentPort.on('message', message => {
    queue = queue.then(() => respond(message));
  });
}

function createClaudeProvider({ sdkPath, storagePath, env = process.env, timeoutMs = 60_000 } = {}) {
  let worker, timer;
  let nextKey = 0;
  let disposed = false;
  const pending = new Map();

  function stop(instance) {
    if (worker !== instance) return;
    worker = undefined;
    clearTimeout(timer);
    for (const call of pending.values()) {
      call.reject(new LocalizedError('claudeWorker'));
    }
    pending.clear();
  }

  function armTimeout(instance) {
    // The worker processes requests serially. Only time the current request.
    clearTimeout(timer);
    if (!pending.size) return;
    timer = setTimeout(() => {
      stop(instance);
      void instance.terminate();
    }, timeoutMs);
  }

  function start() {
    const instance = new Worker(__filename, {
      env: workerEnv(env),
      execArgv: [],
      workerData: { role: workerRole, sdkPath, storagePath }
    });
    instance.on('message', ({ key, error, value }) => {
      if (worker !== instance) return;
      const call = pending.get(key);
      if (!call) return;
      pending.delete(key);
      armTimeout(instance);
      if (error) call.reject(new LocalizedError(error));
      else call.resolve(value);
    });
    instance.once('error', () => stop(instance));
    instance.once('exit', () => stop(instance));
    return instance;
  }

  async function request(action, args) {
    if (disposed) throw new LocalizedError('claudeDisposed');
    worker ??= start();
    const instance = worker;
    const key = nextKey++;
    instance.postMessage({ key, action, args });
    return new Promise((resolve, reject) => {
      pending.set(key, { resolve, reject });
      if (pending.size === 1) armTimeout(instance);
    });
  }

  return {
    async list({ roots = [], all = false }) {
      if (!all && !roots.some(dir => typeof dir === 'string' && path.isAbsolute(dir))) return [];
      return request('list', { roots, all });
    },
    async rename({ provider, id, cwd, title: previousTitle }, newTitle) {
      const title = newTitle.trim();
      if (!title) throw new LocalizedError('hostTitleRequired');
      if (/\p{Cc}/u.test(title)) throw new LocalizedError('hostTitleSingleLine');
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
