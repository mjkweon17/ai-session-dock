'use strict';

const path = require('node:path');
const { homedir } = require('node:os');
const { watch } = require('node:fs');
const { stat } = require('node:fs/promises');
const { readCodexActivity, STALE_RUN_MS } = require('./codex-activity');
const { readClaudeActivity, claudeActivityPath } = require('./claude-activity');

const firstUseKey = 'aiSessionDock.activitySince.v1';
const seenKey = key => 'aiSessionDock.seen.v1.' + key;
const inProgress = event => event?.state === 'running' || event?.state === 'waiting';

function newSessionDirs(roots, now = new Date(), providers = ['codex','claude']) {
  const base = process.env.CODEX_HOME || path.join(homedir(), '.codex');
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  const dirs = new Set();
  for (const date of providers.includes('codex') ? [now, local] : []) {
    dirs.add(path.join(base, 'sessions', ...date.toISOString().slice(0, 10).split('-')));
  }
  for (const cwd of providers.includes('claude') ? roots : []) {
    const file = claudeActivityPath({ id: '00000000-0000-4000-8000-000000000000', cwd });
    if (file) dirs.add(path.dirname(file));
  }
  return dirs;
}

// Read a bounded tail only for files that changed. Never use mtime as evidence of a completed turn.
class ActivityMonitor {
  constructor({ store, onChange, onNew, onCompleted, watchDir = watch, newDirs = newSessionDirs }) {
    this.store = store;
    this.onChange = onChange;
    this.onNew = onNew;
    this.onCompleted = onCompleted;
    this.watchDir = watchDir;
    this.newDirs = newDirs;
    this.since = store.get(firstUseKey) ?? Date.now();
    if (store.get(firstUseKey) === undefined) {
      Promise.resolve(store.update(firstUseKey, this.since)).catch(() => {});
    }
    this.files = new Map();
    this.fileDirs = new Set();
    this.running = new Set();
    this.changedKeys = new Set();
    this.lastCompletion = new Map();
    this.events = new Map();
    this.mtimes = new Map();
    this.watchers = new Map();
    this.pending = new Map();
    this.candidates = new Map();
    this.missing = new Set();
    this.roots = [];
  }

  get(key) {
    const event = this.events.get(key);
    if (inProgress(event)) return event;
    if (event?.state === 'completed' && event.at > this.since && event.at > (this.store.get(seenKey(key)) || 0)) {
      return { state: 'unread', at: event.at };
    }
  }

  updatedAt(key) {
    const event = this.events.get(key);
    return event && event.at > this.since ? event.at : 0;
  }

  async acknowledge(key, displayed) {
    if (displayed?.state !== 'unread' || this.disposed) return;
    // A second reply may arrive while the original editor is opening.
    if (this.get(key)?.at !== displayed.at) return;
    await this.store.update(seenKey(key), displayed.at);
    if (!this.disposed && this.events.get(key)?.at === displayed.at) {
      this.changedKeys.delete(key);
      this.onChange([key]);
    }
  }

  async sync(maps, roots) {
    if (this.disposed) return;
    if (!this.tick) {
      this.tick = setInterval(() => this.check(), 15_000);
      this.tick.unref();
    }
    this.roots = roots;
    const current = new Map();
    this.fileDirs.clear();
    for (const rows of maps.values()) {
      for (const item of rows.values()) {
        const file = item.activityPath || (item.provider === 'claude' && claudeActivityPath(item));
        if (file && path.isAbsolute(file)) {
          current.set(file, item);
          this.fileDirs.add(path.dirname(file));
        }
      }
    }
    // Drop data for files outside the new scope. Persisted acknowledgements stay intact.
    for (const [file, item] of this.files) {
      if (current.get(file)?.key === item.key) continue;
      const removedEvent = this.events.delete(item.key);
      this.mtimes.delete(file);
      this.running.delete(file);
      this.changedKeys.delete(item.key);
      // A retained session may have lost or changed its file since the snapshot.
      if (removedEvent && maps.get(item.provider)?.has(item.key)) this.notify(item.key);
      clearTimeout(this.pending.get(file));
      this.pending.delete(file);
    }
    this.files = current;
    this.ensureWatches();
    for (const file of this.candidates.keys()) {
      if (current.has(file) || !this.watchers.has(path.dirname(file))) this.candidates.delete(file);
    }
    const cutoff = Math.min(this.since, Date.now() - STALE_RUN_MS);
    const iterator = current.entries();
    // Bound the number of open descriptors even in a workspace with many years of sessions.
    const scan = async () => {
      for (const [file, item] of iterator) {
        if (this.disposed || this.files !== current) return;
        await this.inspectChanged(file, item, cutoff);
      }
    };
    await Promise.all(Array.from({ length: 4 }, scan));
  }

  async inspectChanged(file, item, cutoff = 0) {
    const files = this.files;
    const info = await stat(file).catch(() => null);
    if (!info || this.files !== files || info.mtimeMs < cutoff) return;
    const previous = this.mtimes.get(file);
    const { mtimeMs, ctimeMs, size } = info;
    if (previous?.mtimeMs === mtimeMs && previous.ctimeMs === ctimeMs && previous.size === size) return;
    if (await this.inspect(file, item) && this.files === files) {
      this.mtimes.set(file, { mtimeMs, ctimeMs, size });
    }
  }

  async inspect(file, item) {
    const files = this.files;
    if (this.disposed || files.get(file) !== item) return;
    const event = await (item.provider === 'codex'
      ? readCodexActivity(item, this.events.get(item.key)) : readClaudeActivity(item));
    if (!event || this.disposed || this.files !== files) return;
    const previous = this.events.get(item.key);
    if (previous && previous.at > event.at) return;
    const before = this.get(item.key);
    this.events.set(item.key, event);
    if (inProgress(event)) this.running.add(file);
    else this.running.delete(file);
    // Usage is per provider. Rediscovering older completions after a scope switch
    // still restores their unread state but shouldn't trigger another quota read.
    if (event.state === 'completed' && (previous?.state !== 'completed' || previous.at !== event.at)
        && event.at > (this.lastCompletion.get(item.provider) || 0)) {
      this.lastCompletion.set(item.provider, Math.min(event.at, Date.now()));
      this.onCompleted?.(item.provider, event.at);
    }
    const after = this.get(item.key);
    if (before?.state !== after?.state || (after?.state === 'unread' && before.at !== after.at)) this.notify(item.key);
    return true;
  }

  notify(key) {
    this.changedKeys.add(key);
    if (this.notice) return;
    this.notice = setTimeout(() => {
      this.notice = undefined;
      const keys = [...this.changedKeys];
      this.changedKeys.clear();
      if (keys.length) this.onChange(keys);
    }, 100);
  }

  discover(delay = 2000) {
    if (this.disposed || (this.discovery && this.discoverAt <= Date.now() + delay)) return;
    clearTimeout(this.discovery);
    this.discoverAt = Date.now() + delay;
    this.discovery = setTimeout(() => {
      this.discovery = undefined;
      this.onNew();
    }, delay);
  }

  changed(file, type) {
    if (this.disposed || !file.endsWith('.jsonl')) return;
    if (!this.files.has(file)) {
      if (path.basename(file).startsWith('rollout-')) {
        // Creation can precede the first user message, or arrive as a change
        // alone. Allow one later write to retry, then ignore unrelated streams.
        if (!this.candidates.has(file)) {
          if (this.candidates.size >= 256) this.candidates.delete(this.candidates.keys().next().value);
          this.candidates.set(file, false);
          this.discover(300);
        } else if (type === 'change' && !this.discovery && !this.candidates.get(file)) {
          this.candidates.set(file, true);
          this.discover(750);
        }
      } else if (type === 'rename') this.discover();
      return;
    }
    // Throttle instead of waiting for the writer to go quiet during long tool calls.
    if (type !== 'poll') this.mtimes.delete(file);
    if (this.pending.has(file)) return;
    this.pending.set(file, setTimeout(() => {
      this.pending.delete(file);
      const item = this.files.get(file);
      if (item) void this.inspectChanged(file, item);
    }, 300));
  }

  ensureWatches(recheck = false) {
    const dirs = this.newDirs(this.roots);
    for (const dir of this.fileDirs) dirs.add(dir);
    for (const dir of this.missing) if (!dirs.has(dir)) this.missing.delete(dir);
    for (const [dir, watcher] of this.watchers) {
      if (!dirs.has(dir)) {
        this.watchers.delete(dir);
        watcher.close();
      }
    }
    for (const dir of dirs) {
      if (this.watchers.has(dir)) continue;
      try {
        const drop = () => {
          if (this.watchers.get(dir) !== watcher) return;
          this.watchers.delete(dir);
          this.missing.add(dir);
          watcher.close();
        };
        const watcher = this.watchDir(dir, { persistent: false }, (type, name) => {
          if (!name || this.watchers.get(dir) !== watcher) return;
          if (type === 'rename' && String(name) === path.basename(dir)) {
            // macOS can replay the directory's creation just after watch() starts.
            // Linux reports the same event when removing the watched inode.
            if (process.platform !== 'darwin') return drop();
            void stat(dir).then(info => { if (!info.isDirectory()) drop(); }, drop);
            return;
          }
          this.changed(path.join(dir, String(name)), type);
        });
        this.watchers.set(dir, watcher);
        watcher.on('error', drop);
        watcher.on('close', drop);
        if (this.missing.delete(dir) || recheck) this.discover();
      } catch {
        this.missing.add(dir);
      }
    }
  }

  check() {
    if (this.disposed) return;
    this.ensureWatches(true);
    const now = Date.now();
    for (const file of this.running) {
      const { key } = this.files.get(file);
      const event = this.events.get(key);
      if (now - event.at >= STALE_RUN_MS) {
        this.running.delete(file);
        this.events.set(key, { state: 'idle', at: event.at });
        this.notify(key);
      } else this.changed(file, 'poll');
    }
  }

  detach() {
    clearInterval(this.tick);
    clearTimeout(this.notice);
    clearTimeout(this.discovery);
    this.tick = this.notice = this.discovery = undefined;
    this.roots = [];
    for (const timer of this.pending.values()) clearTimeout(timer);
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    this.pending.clear();
    this.candidates.clear();
    this.files = new Map();
    this.fileDirs.clear();
    this.events.clear();
    this.mtimes.clear();
    this.running.clear();
    this.missing.clear();
    this.changedKeys.clear();
  }

  reset(since) {
    this.detach();
    this.since = since;
    this.lastCompletion.clear();
  }

  dispose() {
    this.disposed = true;
    this.detach();
    this.lastCompletion.clear();
  }
}

module.exports = { ActivityMonitor, newSessionDirs };
