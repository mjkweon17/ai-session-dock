'use strict';

const preferenceKey = 'aiSessionDock.usageView.v1';
const autoCooldown = 30_000;
const keys = ['codex', 'claude'];

function viewData(value, checkedAt) {
  const windows = [];
  for (const row of value?.windows ?? []) {
    if (!Number.isSafeInteger(row.minutes) || row.minutes < 1) continue;
    const { usedPercent, resetsAt } = row;
    const remaining = Number.isFinite(usedPercent) && usedPercent >= 0 && usedPercent <= 100
      ? 100 - usedPercent : null;
    const reset = Number.isSafeInteger(resetsAt) && resetsAt > 0 && resetsAt < 253402300800
      ? resetsAt * 1000 : null;
    if (remaining !== null || reset) windows.push({ minutes: row.minutes, remaining, reset });
  }
  windows.sort((a, b) => a.minutes - b.minutes);
  const email = typeof value?.email === 'string' && /^[^@\s<>]+@[^@\s<>]+$/.test(value.email) ? value.email : null;
  const reason = ['login', 'unsupported'].includes(value?.reason) ? value.reason : 'unavailable';
  return { email, windows, checkedAt, reason: windows.length ? null : reason };
}

class UsagePanel {
  constructor({ clients, store, send }) {
    this.clients = clients;
    this.store = store;
    this.send = send;
    const saved = store.get(preferenceKey);
    this.view = { expanded: saved?.expanded !== false, relative: saved?.relative === true };
    this.values = {};
    this.pending = new Set();
    this.timers = new Map();
    this.retriedReset = {};
    this.lastRead = {};
    this.startedAt = Date.now();
    this.dirty = new Set();
  }

  publish() {
    if (this.visible) this.send({ type: 'usage', view: this.view, values: { ...this.values }, pending: [...this.pending] });
  }

  show() {
    if (this.disposed) return;
    this.visible = true;
    this.publish();
    for (const key of keys) {
      const value = this.values[key];
      const expired = value?.windows.some(w => w.reset && w.reset <= Date.now());
      if (!value || expired || this.dirty.has(key) || Date.now() - value.checkedAt >= autoCooldown) {
        void this.load(key);
      } else this.scheduleReset(key);
    }
  }

  hide() {
    this.visible = false;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  schedule(key, delay, retryAt) {
    clearTimeout(this.timers.get(key));
    if (!this.visible) return;
    const timer = setTimeout(() => {
      if (retryAt) this.retriedReset[key] = retryAt;
      void this.load(key);
    }, delay);
    timer.unref();
    this.timers.set(key, timer);
  }

  scheduleReset(key) {
    if (!this.visible || this.pending.has(key)) return;
    const now = Date.now();
    const resets = this.values[key].windows.map(w => w.reset).filter(Boolean);
    const expired = Math.max(...resets.filter(at => at <= now));
    const next = Math.min(...resets.filter(at => at > now));
    if (expired > (this.retriedReset[key] || 0) && next - now > autoCooldown) {
      this.schedule(key, autoCooldown, expired);
    } else if (next - now < 2_147_480_000) this.schedule(key, next - now + 2000);
  }

  completed(key, at) {
    if (this.disposed || !keys.includes(key) || at <= Math.max(this.startedAt, this.lastRead[key] || 0)) return;
    this.dirty.add(key);
    if (this.visible && !this.pending.has(key)) this.afterCompletion(key);
  }

  afterCompletion(key) {
    const delay = Math.max(1500, (this.lastRead[key] || 0) + autoCooldown - Date.now());
    this.schedule(key, delay);
  }

  async load(key) {
    if (!this.visible || this.pending.has(key)) return;
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    this.dirty.delete(key);
    this.lastRead[key] = Date.now();
    this.pending.add(key);
    this.publish();
    try {
      const result = await this.clients[key].read();
      if (!this.disposed) this.values[key] = viewData(result, Date.now());
    } catch {
      if (!this.disposed) this.values[key] = viewData(null, Date.now());
    } finally {
      this.pending.delete(key);
      if (this.visible) {
        this.publish();
        if (this.dirty.has(key)) this.afterCompletion(key);
        else this.scheduleReset(key);
      }
    }
  }

  async handle(message) {
    if (!this.visible || this.disposed) return;
    if (message.action === 'usageRefresh') {
      return Promise.all(keys.map(key => this.load(key)));
    }
    if (message.action !== 'usageView') return;
    const { expanded, relative } = message;
    if (typeof expanded !== 'boolean' || typeof relative !== 'boolean') return;
    const opening = expanded && !this.view.expanded;
    this.view = { expanded, relative };
    if (opening) this.show();
    await this.store.update(preferenceKey, this.view);
  }

  dispose() {
    this.disposed = true;
    this.hide();
    for (const client of Object.values(this.clients)) client.dispose();
    this.values = {};
  }
}

module.exports = { UsagePanel, viewData };
