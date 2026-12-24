'use strict';

const { LocalizedError } = require('./i18n');

const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { createQueryRunner, serveQuery } = require('./claude-worker');

const role = 'ai-session-dock-claude-mcp';
const unavailable = () => new LocalizedError('claudeMcp');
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

function options({ cwd }) {
  return {
    cwd,
    // Exclude repository .mcp.json and project settings.
    settingSources: ['user', 'local'],
    settings: {
      disableAllHooks: true, disableRemoteControl: true, disableAgentView: true,
      autoMemoryEnabled: false, disableClaudeAiConnectors: true,
      syncClaudeAiSkills: false, syncClaudeAiPlugins: false
    }
  };
}

async function inspect(query, signal, deadline) {
  const end = Math.min(deadline - 500, Date.now() + 15_000);
  let delay = 200;
  for (;;) {
    const servers = rowsFor(await query.mcpServerStatus());
    // The first SDK reply can precede the MCP initialize/tools-list handshake.
    if (!servers.some(row => row?.state === 'pending') || Date.now() + delay >= end) return servers;
    await wait(delay, undefined, { signal });
    delay = Math.min(1000, delay * 2);
  }
}

serveQuery(role, options, inspect);

function createClaudeMcp({ timeoutMs = 25_000, ...config } = {}) {
  const runner = createQueryRunner(__filename, { ...config, role, timeoutMs, mcp: true });
  return {
    async read(cwd, signal) {
      if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw unavailable();
      const rows = await runner.read(cwd, signal);
      if (!Array.isArray(rows)) throw unavailable();
      return rows;
    },
    dispose: runner.dispose
  };
}

module.exports = { createClaudeMcp };
