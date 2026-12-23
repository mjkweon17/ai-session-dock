'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { uuid } = require('./model');

const { version } = require('../package.json');
const SOURCES = ['cli', 'vscode'];
const START_FAILED = 'Codex를 실행할 수 없습니다. WSL의 Codex CLI 경로를 확인하세요.';
const CLOSED = 'Codex 연결이 종료되었습니다.';
const BAD_RESPONSE = 'Codex 응답을 해석하지 못했습니다. CLI 버전을 확인하세요.';
const TIMEOUT = 'Codex 응답 시간이 지나 작업을 중단했습니다. 목록을 새로 고쳐 주세요.';
const STALE = 'Codex 세션 정보가 변경되었습니다. 목록을 새로 고친 뒤 다시 시도하세요.';

function openServer(binary, cwd, env) {
  const child = spawn(binary, [
    'app-server', '--listen', 'stdio://',
    '-c', 'analytics.enabled=false',
    '-c', 'feedback.enabled=false',
    '-c', 'check_for_update_on_startup=false',
  ], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let nextId = 0;
  const pending = new Map();
  let failure;
  const deadline = Date.now() + 60_000;

  function fail(message) {
    failure ??= new Error(message);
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
    if (message.method) return fail('Codex가 별도 확인을 요청하여 작업을 중단했습니다.');
    const call = pending.get(message.id);
    if (!call) return;
    if (message.error) return call.reject(new Error(call.error));
    if (!Object.hasOwn(message, 'result')) return fail(BAD_RESPONSE);
    call.resolve(message.result);
  });

  function send(message) {
    child.stdin.write(JSON.stringify(message) + '\n');
  }

  async function request(method, params, error = BAD_RESPONSE) {
    if (failure) throw failure;
    const timeout = Math.min(15_000, deadline - Date.now());
    if (timeout <= 0) throw new Error(TIMEOUT);
    const id = ++nextId;
    const timer = setTimeout(() => pending.get(id)?.reject(new Error(TIMEOUT)), timeout);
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
  const text = (thread.preview ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  const chars = Array.from(text);
  return chars.length > 80 ? chars.slice(0, 79).join('').trimEnd() + '…' : text || 'Codex';
}

function isLocalThread(thread) {
  return thread && SOURCES.includes(thread.source) && !thread.ephemeral && !thread.archived
    && typeof thread.id === 'string' && uuid.test(thread.id)
    && typeof thread.cwd === 'string' && path.isAbsolute(thread.cwd);
}

async function listThreads(request, folders) {
  const results = new Map();
  const cursors = new Set();
  let cursor = null;
  do {
    const page = await request('thread/list', {
      cursor, limit: 100, sortKey: 'updated_at', archived: false,
      sourceKinds: SOURCES, modelProviders: [], useStateDbOnly: true,
      cwd: folders && [...folders],
    }, 'Codex 세션 목록을 불러오지 못했습니다.');
    if (!Array.isArray(page?.data)) throw new Error(BAD_RESPONSE);
    for (const thread of page.data) {
      if (!isLocalThread(thread)) continue;
      const cwd = path.resolve(thread.cwd);
      if (folders && !folders.has(cwd)) continue;
      const updatedAt = 1000 * (thread.updatedAt ?? thread.createdAt ?? 0);
      if (results.get(thread.id)?.updatedAt >= updatedAt) continue;
      const row = { provider: 'codex', id: thread.id, title: displayTitle(thread), cwd, updatedAt };
      if (typeof thread.path === 'string' && path.isAbsolute(thread.path)) row.activityPath = thread.path;
      results.set(thread.id, row);
    }
    cursor = page.nextCursor;
    if (cursor != null && (typeof cursor !== 'string' || !cursor || cursors.has(cursor))) {
      throw new Error(BAD_RESPONSE);
    }
    cursors.add(cursor);
  } while (cursor != null);
  return [...results.values()];
}

async function renameThread(request, session, name) {
  const threadId = session.id;
  async function read() {
    const result = await request('thread/read', { threadId, includeTurns: false }, STALE);
    const thread = result?.thread;
    if (!isLocalThread(thread) || thread.id !== threadId || path.resolve(thread.cwd) !== session.cwd) {
      throw new Error(STALE);
    }
    return thread;
  }
  const current = await read();
  if (current.name === name) return;
  if (displayTitle(current) !== session.title) throw new Error(STALE);
  await request('thread/name/set', { threadId, name }, 'Codex 채팅 이름을 저장하지 못했습니다.');
  if ((await read()).name !== name) throw new Error('Codex에 저장된 이름이 다릅니다. 목록을 새로 고쳐 주세요.');
}

function createCodexProvider({ binary, cwd, env = process.env }) {
  let disposed = false;
  let active;
  let queue = Promise.resolve();

  function run(operation) {
    const result = queue.then(async () => {
      if (disposed) throw new Error(CLOSED);
      try {
        active = openServer(binary, cwd, env);
      } catch {
        throw new Error(START_FAILED);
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
        throw new Error(STALE);
      }
      const name = newTitle.trim();
      if (!name || /\p{Cc}/u.test(name)) throw new Error('새 채팅 이름을 한 줄로 입력하세요.');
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
  let reading;

  async function readOnce() {
    try {
      if (disposed) throw new Error(CLOSED);
      active = openServer(binary, cwd, env);
      return await active.run(readQuota);
    } catch {
      return { email: null, windows: [], reason: 'unavailable' };
    } finally {
      active = undefined;
    }
  }

  return {
    read() {
      reading ??= readOnce().finally(() => { reading = undefined; });
      return reading;
    },
    dispose() {
      disposed = true;
      active?.stop();
    },
  };
}

module.exports = { createCodexProvider, createCodexUsage, openServer };
