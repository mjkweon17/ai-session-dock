'use strict';

const path = require('node:path');
const { homedir } = require('node:os');
const { t } = require('./i18n');

const states = new Set(['connected', 'auth', 'failed', 'disabled', 'pending', 'unknown']);
const ttl = 5 * 60_000;
const printable = /^[\p{L}\p{N}_.:() -]{1,140}$/u;

// Keep configurations, endpoints, headers, tool schemas and provider errors out of the webview.
function snapshot(rows, checkedAt) {
  if (!Array.isArray(rows)) throw new Error('Invalid MCP server list');
  const names = new Set();
  const servers = [];
  for (const row of rows) {
    const name = row?.name;
    if (typeof name !== 'string' || !printable.test(name) || !name.trim()) continue;
    if (names.has(name)) throw new Error('Duplicate MCP server name');
    names.add(name);
    const state = states.has(row.state) ? row.state : 'unknown';
    const tools = state === 'connected' && Array.isArray(row.tools)
      ? [...new Set(row.tools.filter(tool => typeof tool === 'string' && printable.test(tool)))].sort() : null;
    servers.push({ name, state, tools });
  }
  if (!servers.length && rows.length) throw new Error('Invalid MCP server names');
  return servers.length === rows.length ? { checkedAt, servers } : { checkedAt, servers, partial:true };
}

function summary(value) {
  if (!value.servers) return value;
  const { checkedAt, servers, partial } = value;
  const connected = servers.filter(row => row.state === 'connected').length;
  const alert = servers.some(row => row.state !== 'connected' && row.state !== 'disabled');
  return { checkedAt, total:servers.length, connected, alert, ...(partial ? {partial} : {}) };
}

class McpPanel {
  constructor({ clients, workspaceRoots, send, confirm, now = Date.now, timeoutMs = 35_000 }) {
    this.clients = clients;
    this.providers = Object.keys(clients);
    this.send = send;
    this.workspaceRoots = workspaceRoots;
    this.confirm = confirm;
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.active = new Map();
    this.approved = new Set();
    this.cache = new Map();
    this.private = false;
    this.visible = false;
    this.expanded = false;
    this.workspaceChanged();
  }

  workspaceChanged() {
    this.approved.clear();
    this.roots = this.workspaceRoots();
    this.index = 0;
    this.reset();
  }

  setPrivate(enabled) {
    if (this.private === enabled) return;
    this.private = enabled;
    this.reset();
  }

  reset() {
    this.cancel();
    clearTimeout(this.expiry);
    this.cache.clear();
    this.expanded = false;
    this.publish(true);
  }

  get cwd() {
    return this.roots[this.index] || homedir();
  }

  get values() {
    return this.cache.get(this.cwd) || {};
  }

  expireDetails() {
    clearTimeout(this.expiry);
    const now = this.now();
    let next = Infinity;
    for (const values of this.cache.values()) {
      for (const [key, value] of Object.entries(values)) {
        if (!value.servers) continue;
        const remaining = value.checkedAt + ttl - now;
        if (remaining <= 0) values[key] = summary(value);
        else next = Math.min(next, remaining);
      }
    }
    if (next !== Infinity) {
      this.expiry = setTimeout(() => this.publish(), next);
      this.expiry.unref();
    }
  }

  publish(reset = false) {
    if (this.disposed) return;
    this.expireDetails();
    if (!this.visible) return;
    const expanded = this.expanded && !this.confirming && !this.private;
    const values = {};
    for (const key of this.providers) {
      const value = this.values[key];
      if (value && !this.private) values[key] = expanded ? value : summary(value);
    }
    const folders = !expanded ? [] : this.roots.length ? this.roots.map(dir=>path.basename(dir)||'/') : [t('hostHome')];
    this.send({ type:'mcp', expanded, reset, private:this.private, values, pending:[...this.active.keys()],
      folders, index:expanded ? this.index : 0, ttl });
  }

  show() {
    this.visible = true;
    this.publish(true); // Merely showing the view must not start MCP subprocesses.
  }

  hide() {
    this.visible = false;
    this.expanded = false;
    this.cancel();
  }

  cancel() {
    this.confirming = undefined;
    const prior = [...this.active.values()];
    this.active.clear();
    for (const request of prior) request.abort();
  }

  async read(key) {
    const cwd = this.cwd;
    if (!this.visible || !this.expanded || this.private || this.disposed || !this.approved.has(cwd)) return;
    const request = new AbortController();
    this.active.set(key, request);
    const timer = setTimeout(() => request.abort(), this.timeoutMs);
    timer.unref();
    let result;
    try {
      const cancelled = new Promise((_,reject) => request.signal.addEventListener('abort',()=>reject(request.signal.reason), {once:true}));
      const rows = await Promise.race([this.clients[key].read(cwd, request.signal), cancelled]);
      result = snapshot(rows, this.now());
    } catch {
      result = { checkedAt:this.now(), unavailable:true };
    } finally {
      clearTimeout(timer);
    }
    if (this.active.get(key) !== request || this.disposed) return;
    this.active.delete(key);
    this.cache.set(cwd, { ...this.values, [key]:result });
    this.publish();
  }

  async handle(message) {
    if (!this.visible || this.disposed || this.private || !this.providers.length) return;
    const { action, index, expanded } = message;
    if (action === 'mcpView' && typeof expanded === 'boolean') {
      this.expanded = expanded;
      if (!expanded) {
        this.cancel();
        this.publish();
        return;
      }
    } else if (action === 'mcpFolder') {
      if (!this.expanded || !Number.isInteger(index) || !this.roots[index] || this.index === index) return;
      this.cancel();
      this.index = index;
    } else if (action === 'mcpRefresh') {
      if (this.active.size) return;
      this.expanded = true;
    } else return;

    const cwd = this.cwd;
    if (!this.approved.has(cwd)) {
      if (this.confirming) return;
      const request = Symbol();
      this.confirming = request;
      let allow = false;
      try {
        allow = (await this.confirm?.(cwd)) === true;
      } catch {
        // A dismissed or unavailable confirmation must never start a server.
      }
      if (this.confirming !== request) return;
      this.confirming = undefined;
      if (!allow || cwd !== this.cwd) {
        this.expanded = false;
        this.publish(true);
        return;
      }
      this.approved.add(cwd);
    }
    const jobs = [];
    for (const key of this.providers) {
      const value = this.values[key];
      if (this.active.has(key)) continue;
      const incomplete = value?.servers?.some(row=>row.state==='pending');
      if (action === 'mcpRefresh' || !value?.servers || incomplete || this.now()-value.checkedAt >= ttl) {
        jobs.push(this.read(key));
      }
    }
    this.publish();
    await Promise.all(jobs);
  }

  dispose() {
    this.disposed = true;
    this.hide();
    clearTimeout(this.expiry);
    this.approved.clear();
    this.cache.clear();
    for (const client of Object.values(this.clients)) client.dispose();
  }
}

module.exports = { McpPanel, snapshot };
