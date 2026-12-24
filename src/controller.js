'use strict';

const { names, pinKey, readPins, sessionMap, titleProblem, visibleRows, activityFields } = require('./model');
const { t } = require('./i18n');

class SessionList {
  constructor({ providers, store, workspaceRoots, send, askTitle, launcher, warn, activity }) {
    this.providers = providers;
    this.store = store;
    this.workspaceRoots = workspaceRoots;
    this.send = send;
    this.askTitle = askTitle;
    this.launcher = launcher;
    this.activity = activity;
    this.warn = warn;
    this.scope = 'workspace';
    this.maps = new Map();
    this.errors = new Set();
    this.pending = new Set();
    this.pins = readPins(store);
    this.generation = 0;
    this.updated = 0;
    this.editing = false;
    this.writingPins = Promise.resolve();
  }

  publish() {
    this.send({
      type: 'sessions',
      scope: this.scope,
      items: visibleRows(this.maps, this.pins, this.activity),
      loading: [...this.pending],
      problems: [...this.errors].map(source => t('hostListFailed', { provider: names[source] })),
      noFolder: this.scope === 'workspace' && !this.workspaceRoots().length
    });
  }

  publishActivity(keys) {
    if (this.disposed) return;
    const changes = [];
    for (const key of new Set(keys)) {
      const item = this.find(key);
      if (item) changes.push(activityFields(item, this.activity));
    }
    if (changes.length) this.send({ type: 'activity', changes });
  }

  async refresh(scope = this.scope) {
    if (this.disposed) return;
    if (this.editing) {
      this.deferredScope = scope;
      return;
    }
    if (this.scope === scope && this.pending.size) return;
    if (this.scope !== scope) {
      this.activity?.detach?.();
      this.maps.clear();
    }
    this.scope = scope;
    this.needsRefresh = false;
    this.refreshQueued = false;
    const generation = ++this.generation;
    const roots = this.workspaceRoots();
    const all = scope === 'all';
    this.pins = readPins(this.store);
    this.errors.clear();
    this.pending = new Set(Object.keys(this.providers));
    this.publish();
    await Promise.all([...this.pending].map(async source => {
      try {
        const rows = !all && !roots.length ? [] : await this.providers[source].list({ roots, all });
        if (generation === this.generation) this.maps.set(source, sessionMap(source, rows, roots, all));
      } catch (error) {
        if (generation !== this.generation) return;
        this.maps.delete(source);
        this.errors.add(source);
      } finally {
        if (generation === this.generation) {
          this.pending.delete(source);
          this.updated = Date.now();
          this.publish();
        }
      }
    }));
    if (generation !== this.generation) return;
    if (this.refreshQueued) return this.refresh();
    await this.activity?.sync(this.maps, roots);
  }

  async reset() {
    await this.writingPins.catch(() => {});
    const since = Date.now();
    this.scope = 'workspace';
    this.deferredScope = undefined;
    this.pins.clear();
    this.activity?.reset(since);
    this.invalidate();
    return since;
  }

  workspaceChanged() {
    this.activity?.detach?.();
    this.invalidate();
  }

  invalidate() {
    ++this.generation;
    this.maps.clear();
    this.pending.clear();
    this.errors.clear();
    this.refreshQueued = false;
    this.needsRefresh = false;
    this.updated = 0;
    if (!this.disposed) this.publish();
  }

  find(key) {
    for (const rows of this.maps.values()) {
      if (rows.has(key)) return rows.get(key);
    }
  }

  async pin(key) {
    this.writingPins = this.writingPins.catch(() => {}).then(async () => {
      if (!this.find(key) || this.disposed) return;
      const pins = readPins(this.store);
      if (pins.has(key)) pins.delete(key);
      else pins.add(key);
      await this.store.update(pinKey, [...pins]);
      if (this.disposed) return;
      this.pins = pins;
      this.publish();
    });
    return this.writingPins;
  }

  async rename(item) {
    if (item.readOnly) return this.warn(t('hostRenameNeedsSdk'));
    if (this.editing) return;
    if (this.pending.has(item.provider)) {
      return this.warn(t('hostListBusy'));
    }
    this.editing = true;
    try {
      const input = await this.askTitle({
        title: t('hostRenameTitle', { provider: names[item.provider] }),
        prompt: t('hostRenamePrompt'),
        value: item.title,
        validateInput: titleProblem
      });
      if (input === undefined || titleProblem(input) || input.trim() === item.title) return;
      if (this.disposed || this.find(item.key) !== item) return;
      const title = input.trim();
      await this.providers[item.provider].rename(item, title);
      item.title = title;
    } finally {
      this.editing = false;
      if (this.deferredScope) {
        const scope = this.deferredScope;
        this.deferredScope = undefined;
        await this.refresh(scope);
      } else if (!this.disposed) this.publish();
    }
  }

  async handle(message) {
    if (!message || this.disposed) return;
    const { action, key } = message;
    if ((action === 'ready' || action === 'focus') && this.needsRefresh) {
      if (!this.pending.size) return this.refresh();
      this.refreshQueued = true;
      return this.publish();
    }
    if (action === 'ready') {
      if (this.pending.size || this.editing || Date.now() - this.updated < 15_000) return this.publish();
      return this.refresh();
    }
    if (action === 'scope' && ['all', 'workspace'].includes(message.scope)) return this.refresh(message.scope);
    if (action === 'focus') {
      if (!this.pending.size && Date.now() - this.updated > 60_000) return this.refresh();
      return this.publish();
    }
    if (action === 'refresh') return this.refresh();
    if (action === 'new') return this.launcher.choose();
    if (typeof key !== 'string' || !['pin', 'rename', 'open', 'beside'].includes(action)) return;
    const item = this.find(key);
    if (!item) return this.warn(t('hostStaleSession'));
    if (action === 'pin') return this.pin(key);
    if (action === 'rename') return this.rename(item);
    const displayed = this.activity?.get(key);
    const opened = await this.launcher.open(item, this.workspaceRoots()[0], action === 'beside');
    if (opened !== false && displayed?.state === 'unread') {
      try {
        await this.activity.acknowledge(key, displayed);
      } catch {
        this.warn(t('hostReadFailed'));
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.invalidate();
    this.pins.clear();
    this.activity?.dispose();
    for (const provider of Object.values(this.providers)) provider.dispose();
  }
}

module.exports = { SessionList };
