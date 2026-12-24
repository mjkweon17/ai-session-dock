'use strict';

const { Worker, workerData, parentPort } = require('node:worker_threads');
const { workerEnv, deferred } = require('./runtime');
const { loadSdk } = require('./claude');

function queryEnv(env, mcp) {
  const scoped = {
    ...workerEnv(env),
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1', CLAUDE_CODE_SKIP_REPO_UPLOAD: '1'
  };
  if (mcp) scoped.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS']) {
    if (env[key]) scoped[key] = env[key];
  }
  return scoped;
}

// Keep the SDK control channel alive without yielding any user or model turns.
async function runQuery(options, read) {
  const { binary, sdkPath, deadline } = workerData;
  const abortController = new AbortController();
  const done = deferred();
  parentPort.once('message', () => {
    abortController.abort();
    done.resolve(null);
  });
  const sdk = await loadSdk(sdkPath, ['query']);
  if (abortController.signal.aborted || Date.now() >= deadline) return null;
  async function* noTurns() { await done.promise; }
  const query = sdk.query({ prompt: noTurns(), options: {
    ...options(workerData), abortController, pathToClaudeCodeExecutable: binary,
    persistSession: false, tools: [], plugins: [], permissionMode: 'dontAsk'
  } });
  try {
    return await Promise.race([read(query, abortController.signal, deadline), done.promise]);
  } finally {
    done.resolve();
    query.close();
  }
}

function serveQuery(role, options, read) {
  if (workerData?.role !== role) return;
  runQuery(options, read).catch(() => null).then(result => {
    parentPort.postMessage(result);
    parentPort.close();
  });
}

function createQueryRunner(file, { role, binary, sdkPath, storagePath, env = process.env, timeoutMs, mcp = false }) {
  const scoped = queryEnv(env, mcp);
  const active = new Set();
  let disposed = false;

  function read(cwd, signal) {
    if (disposed || !binary || signal?.aborted) return Promise.resolve(null);
    return new Promise(resolve => {
      let worker;
      try {
        worker = new Worker(file, {
          env: scoped, execArgv: [],
          workerData: { role, cwd, binary, sdkPath, storagePath, deadline: Date.now() + timeoutMs }
        });
      } catch {
        resolve(null);
        return;
      }

      let result = null, grace;
      const timer = setTimeout(cancel, timeoutMs);
      active.add(cancel);
      signal?.addEventListener('abort', cancel, { once: true });

      function reap() {
        // Let the SDK finish shutting down the CLI, even when an SDK handle stays open.
        grace ??= setTimeout(() => worker.terminate(), mcp ? 4500 : 1500);
        grace.unref();
      }

      function finish(value) {
        if (!active.delete(cancel)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        resolve(value);
      }

      function cancel() {
        worker.postMessage('stop');
        reap();
        finish(null);
      }

      worker.once('message', value => {
        // The response met the deadline. Cleanup can outlive it when an SDK handle lingers.
        clearTimeout(timer);
        result = value;
        reap();
        if (!mcp) finish(value);
      });
      worker.once('error', () => finish(result));
      worker.once('exit', () => {
        clearTimeout(grace);
        finish(result);
      });
    });
  }

  function cancel() {
    for (const stop of active) stop();
  }

  return {
    read, cancel,
    dispose() { disposed = true; cancel(); }
  };
}

module.exports = { createQueryRunner, serveQuery };
