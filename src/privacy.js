'use strict';

const { t } = require('./i18n');
const { pinKey } = require('./model');

const revisionKey = 'aiSessionDock.resetRevision.v1';
const sinceKey = 'aiSessionDock.activitySince.v1';
const usageKey = 'aiSessionDock.usageView.v1';
const seenPrefix = 'aiSessionDock.seen.v1.';

let generation = 0;

class PrivateSessions {
  constructor() {
    this.generation = ++generation;
    this.counter = 0;
    this.aliases = new Map();
    this.originals = new Map();
  }

  rows(items) {
    const current = new Set(items.map(item => item.key));
    for (const [key, { alias }] of this.aliases) {
      if (!current.has(key)) {
        this.originals.delete(alias);
        this.aliases.delete(key);
      }
    }
    return items.map(({ key, provider, updatedAt, pinned, activity }) => {
      if (!this.aliases.has(key)) {
        const n = ++this.counter;
        const alias = 'private-' + this.generation + '-' + n;
        this.aliases.set(key, { alias, n });
        this.originals.set(alias, key);
      }
      const { alias, n } = this.aliases.get(key);
      return {
        key: alias, provider, updatedAt, pinned, activity, readOnly: true,
        title: t('hostPrivateTitle', { n }), folder: t('hostPrivateFolder')
      };
    });
  }

  tabs(tabs) {
    return tabs.filter(([key]) => this.aliases.has(key)).map(([key, state]) => [this.aliases.get(key).alias, state]);
  }

  message(message) {
    if (message.type === 'sessions') {
      const items = this.rows(message.items);
      return { ...message, private: true, items, tabs: this.tabs(message.tabs) };
    }
    if (message.type === 'tabs') return { type: 'tabs', tabs: this.tabs(message.tabs) };
    if (message.type === 'activity') {
      const changes = message.changes.filter(row => this.aliases.has(row.key))
        .map(({key, updatedAt, activity}) => ({ key: this.aliases.get(key).alias, updatedAt, activity }));
      return { type: 'activity', changes };
    }
    return message;
  }
}

async function resetLocalData(store, list, usage, mcp) {
  const since = await list.reset();
  mcp.workspaceChanged();
  usage.reset();
  const remove = store.keys().filter(key => key === pinKey || key === usageKey || key.startsWith(seenPrefix));
  const revision = (store.get(revisionKey) || 0) + 1;
  await Promise.all([
    ...remove.map(key => store.update(key, undefined)),
    store.update(sinceKey, since),
    store.update(revisionKey, revision)
  ]);
}

module.exports = { PrivateSessions, resetLocalData, revisionKey };
