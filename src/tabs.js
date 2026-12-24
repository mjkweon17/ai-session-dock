'use strict';

const { uuid } = require('./model');

function isClaude(tab) {
  const type = tab?.input?.viewType;
  return type === 'claudeVSCodePanel' || type === 'mainThreadWebview-claudeVSCodePanel';
}

function codexUri(tab) {
  const input = tab?.input;
  const uri = input?.uri;
  if (uri?.scheme !== 'openai-codex' || uri.authority !== 'route') return;
  if (input.viewType && input.viewType !== 'chatgpt.conversationEditor') return;
  return uri;
}

function normalize(text) {
  return (text || '').replace(/\s+/g, ' ').trim();
}

function activeTab(groups) {
  // The activeTabGroup getter can throw while VS Code is restoring the first group.
  return groups.find(group => group.isActive)?.activeTab;
}

// Mirror the editor extensions' truncation, including their use of UTF-16 offsets.
function labelsFor({ provider, title }) {
  const limit = provider === 'claude' ? 24 : 30;
  const labels = new Set([normalize(title)]);
  if (title.length > limit + (provider === 'claude' ? 1 : 0)) {
    labels.add(normalize(title.slice(0, limit) + '…'));
  }
  labels.delete('');
  labels.delete(provider === 'claude' ? 'Claude Code' : 'Codex');
  return labels;
}

class SessionTabs {
  constructor(groups, send) {
    this.groups = groups;
    this.send = send;
    this.reset();
  }

  reset() {
    this.pending = undefined;
    this.keys = new Set();
    this.titles = new Map();
    this.revealed = new WeakMap();
    this.codexHints = new WeakMap();
    this.last = [];
  }

  // Index the whole scope before filtering or paging. A duplicate has no safe fallback.
  forItems(items) {
    this.keys.clear();
    this.titles.clear();
    for (const item of items) {
      this.keys.add(item.key);
      for (const label of labelsFor(item)) {
        const id = item.provider + ':' + label;
        this.titles.set(id, this.titles.has(id) ? null : item.key);
      }
    }
    this.last = this.snapshot();
    return this.last;
  }

  // The Claude webview exposes no URI. Only associate a requested ID with a
  // newly focused, matching tab. Reveal can finish before the tab event arrives.
  async revealClaude(item, command) {
    const request = { before: activeTab(this.groups.all), key: item.key, labels: labelsFor(item) };
    this.pending = request;
    try {
      await command();
    } catch (error) {
      if (this.pending === request) this.pending = undefined;
      throw error;
    }
    if (this.pending !== request) return;
    request.until = Date.now() + 3000;
    this.changed();
  }

  match(tab) {
    const label = normalize(tab.label);
    if (isClaude(tab)) {
      const known = this.revealed.get(tab);
      if (known?.label === label) return known.key;
      this.revealed.delete(tab);
      return this.titles.get('claude:' + label);
    }

    const uri = codexUri(tab);
    if (!uri) return;
    const [, route, id] = uri.path.split('/');
    if (route === 'local' && uuid.test(id)) return 'codex:' + id;
    if (uri.path === '/extension/panel/new') return this.titles.get('codex:' + label);
  }

  // A new day directory might not be watched yet. A tab can gain a session
  // ID or title first. Use the change to request discovery, never as a row.
  hasNewCodexTab(event) {
    let found = false;
    for (const tab of [...(event?.opened || []), ...(event?.changed || [])]) {
      const uri = codexUri(tab);
      if (!uri) continue;
      const key = this.match(tab);
      const label = normalize(tab.label);
      const hint = uri.path + '\n' + label;
      const draft = uri.path === '/extension/panel/new' && label && label !== 'Codex';
      if ((key || draft) && !this.keys.has(key) && this.codexHints.get(tab) !== hint) found = true;
      this.codexHints.set(tab, hint);
    }
    return found;
  }

  snapshot() {
    const groups = this.groups.all;
    const active = activeTab(groups);
    const request = this.pending;
    if (request?.until) {
      if (Date.now() > request.until) this.pending = undefined;
      else if (active && active !== request.before) {
        const label = normalize(active.label);
        if (isClaude(active) && request.labels.has(label)) {
          this.revealed.set(active, { key: request.key, label });
        }
        if (!isClaude(active) || (label && label !== 'Claude Code')) this.pending = undefined;
      }
    }
    const states = new Map();
    for (const group of groups) {
      for (const tab of group.tabs) {
        const key = this.match(tab);
        if (!this.keys.has(key)) continue;
        if (tab === active) states.set(key, 'active');
        else if (!states.has(key)) states.set(key, 'open');
      }
    }
    return [...states];
  }

  changed() {
    const tabs = this.snapshot();
    if (JSON.stringify(tabs) === JSON.stringify(this.last)) return;
    this.last = tabs;
    this.send({ type: 'tabs', tabs });
  }
}

module.exports = { SessionTabs };
