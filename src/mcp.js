'use strict';

const path = require('node:path');
const { homedir } = require('node:os');

const providers = ['codex', 'claude'];
const states = new Set(['connected', 'auth', 'failed', 'disabled', 'pending', 'unknown']);
const ttl = 5 * 60_000;
const printable = /^[\p{L}\p{N}_.:() -]{1,140}$/u;

// Keep configurations, endpoints, headers, tool schemas and provider errors out of the webview.
function snapshot(rows, checkedAt) {
  if (!Array.isArray(rows)) throw new Error('MCP 목록 확인 불가');
  const names = new Set();
  const servers = [];
  for (const row of rows) {
    const name = row?.name;
    if (typeof name !== 'string' || !printable.test(name) || !name.trim()) continue;
    if (names.has(name)) throw new Error('MCP 이름 중복');
    names.add(name);
    const state = states.has(row.state) ? row.state : 'unknown';
    const tools = state === 'connected' && Array.isArray(row.tools)
      ? [...new Set(row.tools.filter(tool => typeof tool === 'string' && printable.test(tool)))].sort() : null;
    servers.push({ name, state, tools });
  }
  if (!servers.length && rows.length) throw new Error('MCP 이름 확인 불가');
  return servers.length === rows.length ? { checkedAt, servers } : { checkedAt, servers, partial:true };
}

class McpPanel {
  constructor({ clients, workspaceRoots, send, now = Date.now, timeoutMs = 35_000 }) {
    this.clients = clients;
    this.send = send;
    this.workspaceRoots = workspaceRoots;
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.active = new Map();
    this.visible = false;
    this.expanded = false;
    this.workspaceChanged();
  }

  workspaceChanged() {
    this.cancel();
    this.expanded = false;
    this.cache = new Map();
    this.roots = this.workspaceRoots();
    this.index = 0;
    this.publish(true);
  }

  get cwd() {
    return this.roots[this.index] || homedir();
  }

  get values() {
    return this.cache.get(this.cwd) || {};
  }

  publish(reset = false) {
    if (!this.visible || this.disposed) return;
    const values = {};
    for (const key of providers) {
      const value = this.values[key];
      if (!value) continue;
      if (!value.servers || this.expanded) values[key] = value;
      else values[key] = { ...value, servers: value.servers.map(({name,state})=>({name,state})) };
    }
    this.send({ type:'mcp', expanded:this.expanded, reset, values, pending:[...this.active.keys()],
      folders:this.roots.length ? this.roots.map(dir=>path.basename(dir)||'/') : ['사용자 홈'],
      index:this.index, ttl });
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
    const prior = [...this.active.values()];
    this.active.clear();
    for (const request of prior) request.abort();
  }

  async read(key) {
    const request = new AbortController();
    this.active.set(key, request);
    const cwd = this.cwd;
    const timer = setTimeout(() => request.abort(), this.timeoutMs);
    timer.unref();
    let result;
    try {
      const cancelled = new Promise((_,reject) => request.signal.addEventListener('abort',()=>reject(new Error('중단')), {once:true}));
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
    if (!this.visible || this.disposed) return;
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

    const jobs = [];
    for (const key of providers) {
      const value = this.values[key];
      if (this.active.has(key)) continue;
      const incomplete = value?.servers?.some(row=>row.state==='pending');
      if (action === 'mcpRefresh' || !value || value.unavailable || incomplete || this.now()-value.checkedAt >= ttl) {
        jobs.push(this.read(key));
      }
    }
    this.publish();
    await Promise.all(jobs);
  }

  dispose() {
    this.disposed = true;
    this.hide();
    this.cache.clear();
    for (const client of Object.values(this.clients)) client.dispose();
  }
}

module.exports = { McpPanel, snapshot };
