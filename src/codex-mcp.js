'use strict';

const { LocalizedError } = require('./i18n');

const path = require('node:path');
const { openServer } = require('./codex');

const unavailable = () => new LocalizedError('codexMcp');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const namePattern = /^[\p{L}\p{N}_.-]{1,128}$/u;

// Reduce config/read immediately. Its full result can contain credentials.
async function registrations(request, cwd) {
  const result = await request('config/read', { cwd, includeLayers: false, excludeOrigins: true });
  const servers = result?.config?.mcp_servers;
  if (!record(servers)) throw unavailable();
  return Object.entries(servers).map(([name, config]) => {
    if (!record(config) || !namePattern.test(name)) return null;
    return { name, state: config.enabled === false ? 'disabled' : 'unknown', tools: null };
  });
}

function status(row) {
  if (row.runtimeStatus === 'disabled') return 'disabled';
  if (row.runtimeStatus === 'authenticationRequired' || row.authStatus === 'notLoggedIn') return 'auth';
  if (row.runtimeStatus === 'failed' || row.toolsError) return 'failed';
  if (row.runtimeStatus === 'starting') return 'pending';
  if (row.runtimeStatus === 'cancelled' || row.runtimeStatus === 'notStarted') return 'unknown';
  // A standalone check usually lacks a thread runtime. Capabilities or server
  // identity confirm initialization. Cached tools or a token alone cannot.
  if (row.runtimeStatus === 'connected' || record(row.serverCapabilities) || record(row.serverInfo)) return 'connected';
  return 'unknown';
}

async function discover(request, entry) {
  // Restrict discovery to explicit registrations, without enumerating apps.
  const page = await request('mcpServerStatus/list', { serverName: entry.name, detail: 'toolsAndAuthOnly' });
  if (!Array.isArray(page?.data)) throw unavailable();
  const matches = page.data.filter(row => row?.name === entry.name);
  if (matches.length !== 1 || page.nextCursor != null) return;
  const row = matches[0];
  entry.state = status(row);
  if (entry.state === 'connected' && record(row.tools)) {
    entry.tools = Object.keys(row.tools).filter(name => namePattern.test(name)).sort();
  }
}

async function inspect(request, cwd, stopped) {
  const entries = await registrations(request, cwd);
  const enabled = entries.filter(entry => entry && entry.state !== 'disabled');
  const remaining = enabled.values();
  let replies = 0;
  async function worker() {
    for (const entry of remaining) {
      if (stopped()) return;
      try {
        await discover(request, entry);
        replies++;
      } catch {
        // Keep this entry unknown. Other servers can still respond.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(enabled.length, 3) }, worker));
  if (enabled.length && !replies) throw unavailable();
  return entries;
}

function createCodexMcp({ binary, env = process.env, getMcpEnv, timeoutMs = 25_000 } = {}) {
  const active = new Set();
  let disposed = false;
  return {
    async read(cwd, signal) {
      if (disposed || signal?.aborted || typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw unavailable();
      let server;
      try { server = openServer(binary, cwd, env, getMcpEnv?.()); }
      catch { throw unavailable(); }
      active.add(server);
      let expired = false;
      const cancel = () => server.stop();
      const timer = setTimeout(() => { expired = true; cancel(); }, timeoutMs);
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        const entries = await server.run(request => inspect(request, cwd, () => disposed || signal?.aborted || expired));
        if (disposed || signal?.aborted) throw unavailable();
        return entries;
      } catch {
        throw unavailable();
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        active.delete(server);
      }
    },
    dispose() {
      disposed = true;
      for (const server of active) server.stop();
    }
  };
}

module.exports = { createCodexMcp };
