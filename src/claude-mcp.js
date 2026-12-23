'use strict';

const { homedir } = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { Worker, workerData, parentPort } = require('node:worker_threads');
const { loadSdk } = require('./claude');

const role = 'ai-session-dock-claude-mcp';
const unavailable = () => new Error('Claude Code MCP 상태를 확인할 수 없습니다.');
const states = new Map([
  ['connected', 'connected'], ['failed', 'failed'], ['needs-auth', 'auth'],
  ['pending', 'pending'], ['disabled', 'disabled']
]);
const validName = value => typeof value === 'string' && /^[\p{L}\p{N}_.:() -]{1,140}$/u.test(value) && value.trim();

// SDK responses can include server config, headers, errors and tool descriptions.
// Never pass these across the worker boundary.
function rowsFor(result) {
  if (!Array.isArray(result)) throw unavailable();
  const rows = result.map(row => {
    if (!validName(row?.name) || typeof row.status !== 'string') return null;
    const state = states.get(row.status) || 'unknown';
    const tools = state === 'connected' && Array.isArray(row.tools)
      ? [...new Set(row.tools.map(tool => tool?.name).filter(validName))].sort() : null;
    return { name:row.name, state, tools };
  });
  if (rows.length && !rows.some(Boolean)) throw unavailable();
  return rows;
}

async function inspect({ binary, cwd, sdkPath, deadline }) {
  const abortController = new AbortController();
  const { signal } = abortController;
  const done = Promise.withResolvers();
  parentPort.once('message', () => abortController.abort());
  let query;
  try {
    const sdk = await loadSdk(sdkPath, ['query']);
    signal.throwIfAborted();
    // Only the SDK control channel is used. Never enqueue a user or model turn.
    async function* noTurns() { await done.promise; }
    query = sdk.query({prompt:noTurns(), options:{
      cwd, abortController, pathToClaudeCodeExecutable:binary, persistSession:false,
      // 'local' covers registrations saved for this folder. Omit 'project' so the
      // checker doesn't run repository .mcp.json or load project settings.
      settingSources:['user','local'], tools:[], plugins:[], permissionMode:'dontAsk',
      settings:{
        disableAllHooks:true, disableRemoteControl:true, disableAgentView:true,
        autoMemoryEnabled:false, disableClaudeAiConnectors:true,
        syncClaudeAiSkills:false, syncClaudeAiPlugins:false
      }
    }});
    const end = Math.min(deadline - 500, Date.now() + 15_000);
    let delay = 200;
    for (;;) {
      const servers = rowsFor(await query.mcpServerStatus());
      // The first SDK reply can precede the MCP initialize/tools-list handshake.
      if (!servers.some(row => row?.state === 'pending') || Date.now() + delay >= end) return servers;
      await wait(delay, undefined, {signal});
      delay = Math.min(1000, delay * 2);
    }
  } finally {
    done.resolve();
    query?.close();
  }
}

if (workerData?.role === role) {
  inspect(workerData).catch(() => null).then(result => {
    parentPort.postMessage(result);
    parentPort.close();
  });
}

function createClaudeMcp({binary, env = process.env, sdkPath, timeoutMs = 25_000} = {}) {
  const home = env.HOME || homedir();
  const scopedEnv = {
    HOME:home, PATH:env.PATH || '/usr/bin:/bin',
    DISABLE_TELEMETRY:'1', DISABLE_ERROR_REPORTING:'1', DISABLE_AUTOUPDATER:'1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',
    CLAUDE_CODE_SKIP_PROMPT_HISTORY:'1', CLAUDE_CODE_SKIP_REPO_UPLOAD:'1'
  };
  for (const key of ['CLAUDE_CONFIG_DIR','HTTPS_PROXY','HTTP_PROXY','NO_PROXY','NODE_EXTRA_CA_CERTS','XDG_CONFIG_HOME','XDG_RUNTIME_DIR']) {
    if (env[key]) scopedEnv[key] = env[key];
  }
  const active = new Set();
  let disposed = false;
  return {
    read(cwd, signal) {
      if (disposed || signal?.aborted || typeof cwd !== 'string' || !path.isAbsolute(cwd)) return Promise.reject(unavailable());
      return new Promise((resolve, reject) => {
        let worker;
        try {
          worker = new Worker(__filename, {
            env:scopedEnv, execArgv:[],
            workerData:{ role, cwd, sdkPath, binary:binary || path.join(home,'.local/bin/claude'),
              deadline:Date.now()+timeoutMs }
          });
        } catch { reject(unavailable()); return; }
        const timer = setTimeout(cancel,timeoutMs);
        active.add(cancel);
        signal?.addEventListener('abort', cancel, {once:true});
        let result, grace;
        function reap() {
          // Leave time for the SDK to shut down its CLI before forcing worker exit.
          grace ??= setTimeout(() => worker.terminate(), 4500);
          grace.unref();
        }
        function finish(result) {
          if (!active.delete(cancel)) return;
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancel);
          if (Array.isArray(result)) resolve(result);
          else reject(unavailable());
        }
        function cancel() {
          worker.postMessage('stop');
          reap();
          finish(null);
        }
        worker.once('message', value => { result = value; reap(); });
        worker.once('error', () => finish(null));
        worker.once('exit', code => {
          clearTimeout(grace);
          finish(code === 0 ? result : null);
        });
      });
    },
    dispose() {
      disposed = true;
      for (const cancel of active) cancel();
    }
  };
}

module.exports = {createClaudeMcp};
