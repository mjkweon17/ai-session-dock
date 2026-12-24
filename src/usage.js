'use strict';

const preferenceKey = 'aiSessionDock.usageView.v1';
const autoCooldown = 30_000;
const resetLag = 2_000;
const completionLag = 1_500;

function displayName(value) {
  return typeof value === 'string' && value.length <= 64 && !/[<>\p{Cc}\p{Cf}]/u.test(value)
    ? value.trim() : '';
}

function viewData(value, checkedAt) {
  const windows = [];
  for (const row of value?.windows ?? []) {
    if (!Number.isSafeInteger(row?.minutes) || row.minutes < 1) continue;
    const model = displayName(row.model);
    if (row.model != null && !model) continue;
    const { usedPercent, resetsAt } = row;
    const remaining = Number.isFinite(usedPercent) && usedPercent >= 0 && usedPercent <= 100
      ? 100 - usedPercent : null;
    const reset = Number.isSafeInteger(resetsAt) && resetsAt > 0 && resetsAt < 253402300800
      ? resetsAt * 1000 : null;
    if (remaining !== null || reset) {
      const window = { minutes: row.minutes, remaining, reset };
      if (model) window.model = model;
      windows.push(window);
    }
  }
  windows.sort((a, b) => a.minutes - b.minutes || Number(!!a.model) - Number(!!b.model));
  const email = typeof value?.email === 'string' && /^[^@\s<>]+@[^@\s<>]+$/.test(value.email) ? value.email : null;
  const reason = ['login', 'unsupported'].includes(value?.reason) ? value.reason : 'unavailable';
  const result = { email, windows, checkedAt, reason: windows.length ? null : reason };
  const plan = displayName(value?.plan);
  if (plan) result.plan = plan;
  return result;
}

class UsagePanel {
  constructor({ clients, store, send }) {
    this.clients = clients;
    this.keys = Object.keys(clients);
    this.store = store;
    this.send = send;
    const saved = store.get(preferenceKey);
    this.view = { expanded: saved?.expanded !== false, relative: saved?.relative === true };
    this.values = {};
    this.mode = 'auto';
    this.hideEmail = false;
    this.identityVersion = 0;
    this.pending = new Map();
    this.timers = new Map();
    this.retriedReset = {};
    this.lastRead = {};
    this.startedAt = Date.now();
    this.dirty = new Set();
  }

  get showEmail() {
    return this.visible && this.view.expanded && !this.hideEmail;
  }

  forgetEmail() {
    this.identityVersion++;
    for (const key of Object.keys(this.values)) {
      const { email, ...value } = this.values[key];
      this.values[key] = value;
    }
    for (const request of this.pending.values()) request.showEmail = false;
  }

  cancel() {
    for (const { timer } of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const key of this.pending.keys()) this.clients[key].cancel?.();
    this.pending.clear();
  }

  clear() {
    this.cancel();
    this.dirty.clear();
    this.values = {};
    this.identityVersion++;
    this.lastRead = {};
    this.retriedReset = {};
    this.startedAt = Date.now();
  }

  reset() {
    this.clear();
    this.view = { expanded: true, relative: false };
    this.resetView = true;
    this.publish();
  }

  configure({ mode = 'auto', hideEmail = false }) {
    if (this.disposed) return;
    if (!['auto', 'manual', 'off'].includes(mode)) mode = 'off';
    const changed = this.mode !== mode;
    if (!changed && this.hideEmail === hideEmail) return;
    this.mode = mode;
    this.hideEmail = hideEmail;
    if (changed) this.clear();
    else this.forgetEmail();
    if (this.visible && mode === 'auto' && (changed || this.showEmail)) this.show(true);
    else this.publish();
  }

  publish() {
    if (!this.visible) return;
    const values = {};
    for (const [key, value] of Object.entries(this.values)) {
      values[key] = this.view.expanded ? value : { windows: value.windows, checkedAt: value.checkedAt };
    }
    this.send({ type: 'usage', mode: this.mode, reset: !!this.resetView, identityVersion: this.identityVersion,
      view: this.view, values, pending: [...this.pending.keys()] });
    this.resetView = false;
  }

  show(opening = !this.visible) {
    if (this.disposed) return;
    this.visible = true;
    const verify = opening && this.showEmail && this.mode === 'auto';
    if (verify) {
      this.cancel();
      this.forgetEmail();
    }
    this.publish();
    if (this.mode !== 'auto') return;
    for (const key of this.keys) {
      const value = this.values[key];
      const expired = value?.windows.some(w => w.reset && w.reset <= Date.now());
      if (verify || !value || expired || this.dirty.has(key) || Date.now() - value.checkedAt >= autoCooldown) {
        void this.load(key);
      } else this.scheduleReset(key);
    }
  }

  hide() {
    this.visible = false;
    this.cancel();
    this.forgetEmail();
  }

  schedule(key, delay, retryAt) {
    if (!this.visible || this.mode !== 'auto') return;
    const due = Date.now() + delay;
    const pending = this.timers.get(key);
    // A single read covers both completions and a stale quota retry.
    const latestReset = Math.max(retryAt || 0, pending?.retryAt || 0);
    if (pending && pending.due <= due) {
      pending.retryAt = latestReset;
      return;
    }
    clearTimeout(pending?.timer);
    const scheduled = { due, retryAt: latestReset };
    scheduled.timer = setTimeout(() => {
      this.timers.delete(key);
      if (scheduled.retryAt) this.retriedReset[key] = scheduled.retryAt;
      void this.load(key);
    }, delay);
    scheduled.timer.unref();
    this.timers.set(key, scheduled);
  }

  scheduleReset(key) {
    if (!this.visible || this.mode !== 'auto' || this.pending.has(key)) return;
    const now = Date.now();
    const resets = this.values[key].windows.map(w => w.reset).filter(Boolean);
    const expired = Math.max(...resets.filter(at => at <= now));
    const next = Math.min(...resets.filter(at => at > now));
    if (expired > (this.retriedReset[key] || 0) && next - now > autoCooldown) {
      this.schedule(key, autoCooldown, expired);
    } else if (next - now < 2_147_480_000) this.schedule(key, next - now + resetLag);
  }

  completed(key, at) {
    if (this.disposed || this.mode !== 'auto' || !this.keys.includes(key) || at <= Math.max(this.startedAt, this.lastRead[key] || 0)) return;
    this.dirty.add(key);
    if (this.visible && !this.pending.has(key)) this.afterCompletion(key);
  }

  afterCompletion(key) {
    const delay = Math.max(completionLag, (this.lastRead[key] || 0) + autoCooldown - Date.now());
    this.schedule(key, delay);
  }

  async load(key, manual = false) {
    if (!this.visible || this.mode === 'off' || (!manual && this.mode !== 'auto') || this.pending.has(key)) return;
    clearTimeout(this.timers.get(key)?.timer);
    this.timers.delete(key);
    this.dirty.delete(key);
    this.lastRead[key] = Date.now();
    const request = { showEmail: this.showEmail };
    this.pending.set(key, request);
    this.publish();
    let value;
    try {
      value = viewData(await this.clients[key].read(), Date.now());
    } catch {
      value = viewData(null, Date.now());
    }
    if (this.pending.get(key) !== request) return;
    this.pending.delete(key);
    if (!request.showEmail || !this.showEmail) delete value.email;
    this.values[key] = value;
    this.publish();
    this.scheduleReset(key);
    if (this.dirty.has(key)) this.afterCompletion(key);
  }

  async handle(message) {
    if (!this.visible || this.disposed) return;
    if (message.action === 'usageRefresh' && this.mode !== 'off' && !this.pending.size) {
      this.forgetEmail();
      return Promise.all(this.keys.map(key => this.load(key, true)));
    }
    if (message.action !== 'usageView') return;
    const { expanded, relative } = message;
    if (typeof expanded !== 'boolean' || typeof relative !== 'boolean') return;
    const opening = expanded && !this.view.expanded;
    this.view = { expanded, relative };
    if (!expanded) this.forgetEmail();
    if (opening) this.show(true);
    else this.publish();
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
