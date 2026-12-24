'use strict';

const { LocalizedError } = require('./i18n');

const { spawn } = require('node:child_process');
const { codexEnv } = require('./runtime');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { uuid, folderKey, folderVariants, previewTitle } = require('./model');

const { version } = require('../package.json');
const SOURCES = ['cli', 'vscode'];
const START_FAILED = 'codexStart';
const CLOSED = 'codexClosed';
const BAD_RESPONSE = 'codexResponse';
const TIMEOUT = 'codexTimeout';
const STALE = 'codexStale';

function openServer(binary, cwd, env, extraNames) {
  if (!binary) throw new LocalizedError(START_FAILED);
  const child = spawn(binary, [
    'app-server', '--listen', 'stdio://',
    '-c', 'analytics.enabled=false',
    '-c', 'feedback.enabled=false',
    '-c', 'check_for_update_on_startup=false',
  ], { cwd, env: codexEnv(env, extraNames), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let nextId = 0;
  const pending = new Map();
  let failure;
  const deadline = Date.now() + 60_000;

  function fail(message) {
    failure ??= new LocalizedError(message);
    for (const call of pending.values()) call.reject(failure);
  }

  const closed = new Promise(resolve => child.once('close', () => {
    fail(CLOSED);
    resolve();
  }));
  child.on('error', () => fail(START_FAILED));
  child.stdin.on('error', () => fail(CLOSED));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('error', () => fail(CLOSED));
  lines.on('line', line => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return fail(BAD_RESPONSE);
    }
    if (!message || message.id == null) return;
    if (message.method) return fail('codexApproval');
    const call = pending.get(message.id);
    if (!call) return;
    if (message.error) return call.reject(new LocalizedError(call.error));
    if (!Object.hasOwn(message, 'result')) return fail(BAD_RESPONSE);
    call.resolve(message.result);
  });

  function send(message) {
    child.stdin.write(JSON.stringify(message) + '\n');
  }

  async function request(method, params, error = BAD_RESPONSE, timeoutMs = 15_000) {
    if (failure) throw failure;
    const timeout = Math.min(timeoutMs, deadline - Date.now());
    if (timeout <= 0) throw new LocalizedError(TIMEOUT);
    const id = ++nextId;
    const timer = setTimeout(() => pending.get(id)?.reject(new LocalizedError(TIMEOUT)), timeout);
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject, error });
        send({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }

  return {
    async run(operation) {
      try {
        await request('initialize', { clientInfo: { name: 'ai_session_dock', version } });
        send({ method: 'initialized' });
        return await operation(request);
      } finally {
        child.stdin.end();
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          child.stdout.destroy();
        }, 1_000);
        await closed;
        clearTimeout(timer);
        lines.close();
      }
    },
    stop() {
      fail(CLOSED);
      child.kill();
    },
  };
}

function displayTitle(thread) {
  const name = thread.name?.trim();
  if (name) return name;
  return previewTitle(thread.preview, 'Codex');
}

function isLocalThread(thread) {
  return thread && SOURCES.includes(thread.source) && !thread.ephemeral && !thread.archived
    && typeof thread.id === 'string' && uuid.test(thread.id)
    && typeof thread.cwd === 'string' && path.isAbsolute(thread.cwd)
    && typeof (thread.name ?? '') === 'string' && typeof (thread.preview ?? '') === 'string';
}

async function listThreads(request, folders) {
  const results = new Map();
  const allowed = folders && new Set([...folders].map(dir => folderKey(dir)));
  const filter = {
    sortKey: 'updated_at', archived: false, sourceKinds: SOURCES,
    modelProviders: [], cwd: folders && [...folders].flatMap(dir => folderVariants(dir)),
  };
  function add(thread, recent = false) {
    if (!isLocalThread(thread)) return;
    if (recent && (results.has(thread.id) || thread.parentThreadId || thread.attachedToThreadId
        || (!thread.name?.trim() && !thread.preview?.trim()))) return;
    const cwd = path.resolve(thread.cwd);
    if (allowed && !allowed.has(folderKey(cwd))) return;
    const seconds = thread.updatedAt ?? thread.createdAt;
    const updatedAt = Number.isFinite(seconds) && seconds > 0 && seconds <= 8.64e12 ? seconds * 1000 : 0;
    if (results.get(thread.id)?.updatedAt >= updatedAt) return;
    const row = { provider: 'codex', id: thread.id, title: displayTitle(thread), cwd, updatedAt };
    if (typeof thread.path === 'string' && path.isAbsolute(thread.path)) row.activityPath = path.normalize(thread.path);
    results.set(thread.id, row);
  }
  const cursors = new Set();
  let cursor = null;
  do {
    const page = await request('thread/list', {
      ...filter, cursor, limit: 100, useStateDbOnly: true,
    }, 'codexList');
    if (!Array.isArray(page?.data)) throw new LocalizedError(BAD_RESPONSE);
    for (const thread of page.data) add(thread);
    cursor = page.nextCursor;
    if (cursor != null && (typeof cursor !== 'string' || !cursor || cursors.has(cursor))) {
      throw new LocalizedError(BAD_RESPONSE);
    }
    cursors.add(cursor);
  } while (cursor != null);
  // A first turn can exist in a rollout before Codex indexes it. Keep history
  // on the fast path and let Codex check just the newest page for missing IDs.
  const recent = await request('thread/list', {
    ...filter, cursor: null, limit: 20, useStateDbOnly: false,
  }, BAD_RESPONSE, 1500).catch(() => null);
  if (Array.isArray(recent?.data)) {
    for (const thread of recent.data) add(thread, true);
  }
  return [...results.values()];
}

async function renameThread(request, session, name) {
  const threadId = session.id;
  async function read() {
    const result = await request('thread/read', { threadId, includeTurns: false }, STALE);
    const thread = result?.thread;
    if (!isLocalThread(thread) || thread.id !== threadId || folderKey(thread.cwd) !== folderKey(session.cwd)) {
      throw new LocalizedError(STALE);
    }
    return thread;
  }
  const current = await read();
  if (current.name === name) return;
  if (displayTitle(current) !== session.title) throw new LocalizedError(STALE);
  await request('thread/name/set', { threadId, name }, 'codexRename');
  if ((await read()).name !== name) throw new LocalizedError('codexVerify');
}

function createCodexProvider({ binary, cwd, env = process.env }) {
  let disposed = false;
  let active;
  let queue = Promise.resolve();

  function run(operation) {
    const result = queue.then(async () => {
      if (disposed) throw new LocalizedError(CLOSED);
      try {
        active = openServer(binary, cwd, env);
      } catch {
        throw new LocalizedError(START_FAILED);
      }
      try {
        return await active.run(operation);
      } finally {
        active = undefined;
      }
    });
    queue = result.catch(() => {});
    return result;
  }

  return {
    async list({ roots = [], all = false }) {
      const folders = all ? undefined : new Set(roots.filter(p => path.isAbsolute(p)).map(p => path.resolve(p)));
      if (folders?.size === 0) return [];
      return run(request => listThreads(request, folders));
    },
    async rename(session, newTitle) {
      if (session?.provider !== 'codex' || !uuid.test(session.id) || typeof session.title !== 'string') {
        throw new LocalizedError(STALE);
      }
      const name = newTitle.trim();
      if (!name || /\p{Cc}/u.test(name)) throw new LocalizedError('codexTitle');
      return run(request => renameThread(request, session, name));
    },
    dispose() {
      disposed = true;
      active?.stop();
    },
  };
}

function quotaWindows(result) {
  const quota = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  if (!quota || (quota.limitId && quota.limitId !== 'codex')) return [];
  const windows = [];
  for (const window of [quota.primary, quota.secondary]) {
    const minutes = window?.windowDurationMins;
    if (!Number.isSafeInteger(minutes) || minutes <= 0) continue;
    const { usedPercent, resetsAt } = window;
    windows.push({
      minutes,
      usedPercent: Number.isFinite(usedPercent) && usedPercent >= 0 && usedPercent <= 100 ? usedPercent : null,
      resetsAt: Number.isSafeInteger(resetsAt) && resetsAt > 0 && resetsAt < 253402300800 ? resetsAt : null,
    });
  }
  return windows;
}

async function readQuota(request) {
  const result = await request('account/read', { refreshToken: false });
  const account = result?.account;
  if (account === null) return { email: null, windows: [], reason: 'login' };
  if (!account?.type) return { email: null, windows: [], reason: 'unavailable' };
  if (account.type !== 'chatgpt') return { email: null, windows: [], reason: 'unsupported' };
  const email = typeof account.email === 'string' ? account.email.trim() || null : null;
  const limits = await request('account/rateLimits/read').catch(() => null);
  const windows = quotaWindows(limits);
  if (!windows.some(window => window.usedPercent !== null)) return { email, windows, reason: 'unavailable' };
  return { email, windows };
}

function createCodexUsage({ binary, cwd, env = process.env }) {
  let disposed = false;
  let active;

  function cancel() {
    active?.server.stop();
    active = undefined;
  }

  const unavailable = () => ({ email: null, windows: [], reason: 'unavailable' });
  return {
    read() {
      if (disposed) return Promise.resolve(unavailable());
      if (active) return active.promise;
      let server;
      try { server = openServer(binary, cwd, env); }
      catch { return Promise.resolve(unavailable()); }
      const promise = server.run(readQuota).then(result => active?.server === server ? result : unavailable(), unavailable)
        .finally(() => { if (active?.server === server) active = undefined; });
      active = { server, promise };
      return promise;
    },
    cancel,
    dispose() {
      disposed = true;
      cancel();
    },
  };
}

module.exports = { createCodexProvider, createCodexUsage, openServer };
