'use strict';

const { homedir } = require('node:os');
const { createQueryRunner, serveQuery } = require('./claude-worker');

const workerRole = 'ai-session-dock-claude-usage';
const unavailable = (identity = { email: null }, reason = 'unavailable') => ({ ...identity, windows: [], reason });

function displayLabel(text) {
  if (typeof text !== 'string') return;
  const label = text.trim().replace(/ +/g, ' ');
  if (/^[\p{L}\p{N}][\p{L}\p{N} .()+/-]{0,31}$/u.test(label)) return label;
}

function quotaWindow(row, minutes) {
  if (!row) return;
  const used = row.utilization;
  const usedPercent = Number.isFinite(used) && used >= 0 && used <= 100 ? used : null;
  const at = typeof row.resets_at === 'string' ? Date.parse(row.resets_at) : NaN;
  const resetsAt = at > 0 ? Math.floor(at / 1000) : null;
  if (usedPercent !== null || resetsAt !== null) return { minutes, usedPercent, resetsAt };
}

function snapshot(identity, response) {
  if (response?.rate_limits_available === false) return unavailable(identity, 'unsupported');
  const limits = response?.rate_limits;
  const windows = [];
  for (const [key, minutes] of [['five_hour', 300], ['seven_day', 10080]]) {
    const window = quotaWindow(limits?.[key], minutes);
    if (window) windows.push(window);
  }
  const models = new Set();
  for (const row of Array.isArray(limits?.model_scoped) ? limits.model_scoped : []) {
    const model = displayLabel(row?.display_name);
    if (!model || models.has(model.toLowerCase())) continue;
    const window = quotaWindow(row, 10080);
    if (!window) continue;
    models.add(model.toLowerCase());
    windows.push({ ...window, model });
  }
  return windows.length ? { ...identity, windows } : unavailable(identity);
}

function options() {
  return {
    cwd: process.env.HOME || homedir(),
    extraArgs: { 'safe-mode': null },
    settings: { disableAllHooks: true, disableRemoteControl: true, autoMemoryEnabled: false },
    settingSources: [], mcpServers: {}, strictMcpConfig: true
  };
}

async function readUsage(query, signal) {
  const identity = { email: null };
  try {
    const account = await query.accountInfo();
    signal.throwIfAborted();
    if (typeof account?.email === 'string' && /^[^\s@]+@[^\s@]+$/.test(account.email)) identity.email = account.email;
    if (account?.apiProvider && account.apiProvider !== 'firstParty') return unavailable(identity, 'unsupported');
    if (account?.tokenSource === 'none' && account.apiKeySource === 'none' && !identity.email) return unavailable(identity, 'login');
    const plan = typeof account?.subscriptionType === 'string'
      ? displayLabel(account.subscriptionType.trim().replace(/^Claude(?: |$)/i, '')) : undefined;
    if (plan) identity.plan = plan;
    const getUsage = query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (typeof getUsage !== 'function') return unavailable(identity, 'unsupported');
    return snapshot(identity, await getUsage.call(query, { skipBehaviors: true }));
  } catch {
    return unavailable(identity);
  }
}

serveQuery(workerRole, options, readUsage);

function createClaudeUsage({ timeoutMs = 15_000, ...config } = {}) {
  const runner = createQueryRunner(__filename, { ...config, role: workerRole, timeoutMs });
  let active;

  function read() {
    if (!active) {
      const promise = runner.read().then(value => {
        if (active !== promise) return unavailable();
        active = undefined;
        return value ?? unavailable();
      });
      active = promise;
    }
    return active;
  }

  return {
    read,
    cancel() {
      active = undefined;
      runner.cancel();
    },
    dispose() {
      active = undefined;
      runner.dispose();
    }
  };
}

module.exports = { createClaudeUsage };
