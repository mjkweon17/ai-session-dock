'use strict';

const { names, pinKey, readPins, sessionMap, titleProblem, visibleRows, activityFields } = require('./model');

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
    this.errors = new Map();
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
      problems: [...this.errors.values()],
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
    if (this.scope !== scope) this.maps.clear();
    this.scope = scope;
    this.needsRefresh = false;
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
        const summary = source === 'claude' ? 'Claude Agent SDK' : 'Codex CLI';
        this.errors.set(source, names[source] + ' 목록을 가져오지 못했습니다. ' + summary + ' 설치 상태를 확인하세요.');
      } finally {
        if (generation === this.generation) {
          this.pending.delete(source);
          this.updated = Date.now();
          this.publish();
        }
      }
    }));
    if (generation === this.generation) await this.activity?.sync(this.maps, roots);
  }

  workspaceChanged() {
    ++this.generation;
    this.maps.clear();
    this.pending.clear();
    this.updated = 0;
    this.publish();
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
      this.pins = pins;
      this.publish();
    });
    return this.writingPins;
  }

  async rename(item) {
    if (this.editing) return;
    if (this.pending.has(item.provider)) {
      return this.warn('이 목록을 새로 고치는 중입니다. 잠시 후 제목을 변경해 주세요.');
    }
    this.editing = true;
    try {
      const input = await this.askTitle({
        title: names[item.provider] + ' 세션 제목 변경',
        prompt: '원래 대화에 저장할 제목을 입력하세요.',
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
    if ((action === 'ready' || action === 'focus') && this.needsRefresh) return this.refresh();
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
    if (!item) return this.warn('세션 목록을 새로 고친 후 다시 선택하세요.');
    if (action === 'pin') return this.pin(key);
    if (action === 'rename') return this.rename(item);
    const displayed = this.activity?.get(key);
    const opened = await this.launcher.open(item, this.workspaceRoots()[0], action === 'beside');
    if (opened !== false && displayed?.state === 'unread') {
      try {
        await this.activity.acknowledge(key, displayed);
      } catch {
        this.warn('세션을 열었지만 확인 상태를 저장하지 못했습니다.');
      }
    }
  }

  dispose() {
    ++this.generation;
    this.disposed = true;
    this.activity?.dispose();
    for (const provider of Object.values(this.providers)) provider.dispose();
  }
}

module.exports = { SessionList };
