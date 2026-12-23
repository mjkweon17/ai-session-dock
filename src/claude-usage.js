'use strict';

const { homedir } = require('node:os');
const path = require('node:path');
const { Worker, parentPort, workerData } = require('node:worker_threads');
const { loadSdk } = require('./claude');

const workerRole = 'ai-session-dock-claude-usage';
const unavailable = (email = null, reason = 'unavailable') => ({ email, windows: [], reason });

function snapshot(email, response) {
  if (response?.rate_limits_available === false) return unavailable(email, 'unsupported');
  const windows = [];
  for (const [key, minutes] of [['five_hour', 300], ['seven_day', 10080]]) {
    const row = response?.rate_limits?.[key];
    if (!row) continue;
    const used = row.utilization;
    const usedPercent = Number.isFinite(used) && used >= 0 && used <= 100 ? used : null;
    const at = typeof row.resets_at === 'string' ? Date.parse(row.resets_at) : NaN;
    const resetsAt = at > 0 ? Math.floor(at / 1000) : null;
    if (usedPercent !== null || resetsAt !== null) windows.push({ minutes, usedPercent, resetsAt });
  }
  return windows.length ? { email, windows } : unavailable(email);
}

async function readUsage({ binary, sdkPath }) {
  const abortController = new AbortController();
  const done = Promise.withResolvers();
  let query;
  let email = null;
  parentPort.once('message', () => abortController.abort());
  try {
    const sdk = await loadSdk(sdkPath, ['query']);
    if (abortController.signal.aborted) return unavailable();
    // Keep the SDK control channel alive without yielding a single user turn.
    async function* noTurns() { await done.promise; }
    query = sdk.query({ prompt: noTurns(), options: {
      abortController, cwd: process.env.HOME || homedir(), pathToClaudeCodeExecutable: binary,
      extraArgs: { 'safe-mode': null }, settings: { disableAllHooks: true, disableRemoteControl: true, autoMemoryEnabled: false },
      settingSources: [], persistSession: false, tools: [], mcpServers: {}, strictMcpConfig: true,
      plugins: [], permissionMode: 'dontAsk'
    } });
    const account = await query.accountInfo();
    if (typeof account?.email === 'string' && /^[^\s@]+@[^\s@]+$/.test(account.email)) email = account.email;
    if (account?.apiProvider && account.apiProvider !== 'firstParty') return unavailable(email, 'unsupported');
    if (account?.tokenSource === 'none' && account.apiKeySource === 'none' && !email) return unavailable(null, 'login');
    const getUsage = query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (typeof getUsage !== 'function') return unavailable(email, 'unsupported');
    return snapshot(email, await getUsage.call(query, { skipBehaviors: true }));
  } catch {
    return unavailable(email);
  } finally {
    done.resolve();
    query?.close();
  }
}

if (workerData?.role === workerRole) {
  readUsage(workerData).catch(() => unavailable()).then(result => {
    parentPort.postMessage(result);
    parentPort.close();
  });
}

function createClaudeUsage({ binary, env = process.env, sdkPath, timeoutMs = 15000 } = {}) {
  const home = env.HOME || homedir();
  const scopedEnv = {
    HOME: home, PATH: env.PATH || '/usr/bin:/bin',
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1', CLAUDE_CODE_SKIP_REPO_UPLOAD: '1'
  };
  for (const key of ['CLAUDE_CONFIG_DIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS']) {
    if (env[key]) scopedEnv[key] = env[key];
  }
  let active;
  let disposed = false;

  function read() {
    if (disposed) return Promise.resolve(unavailable());
    if (active) return active.promise;
    const worker = new Worker(__filename, {
      env: scopedEnv, execArgv: [],
      workerData: { role: workerRole, binary: binary || path.join(home, '.local/bin/claude'), sdkPath }
    });
    const { promise, resolve } = Promise.withResolvers();
    const stop = () => {
      if (active?.promise !== promise) return;
      worker.postMessage('stop');
      finish(unavailable());
      setTimeout(() => worker.terminate(), 1500).unref();
    };
    const timer = setTimeout(stop, timeoutMs);
    function finish(value) {
      clearTimeout(timer);
      if (active?.promise === promise) active = undefined;
      resolve(value);
    }
    active = { promise, stop };
    worker.once('message', finish);
    worker.once('error', () => finish(unavailable()));
    worker.once('exit', () => finish(unavailable()));
    return promise;
  }

  return {
    read,
    dispose() {
      disposed = true;
      active?.stop();
    }
  };
}

module.exports = { createClaudeUsage };
