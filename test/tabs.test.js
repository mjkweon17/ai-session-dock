'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SessionTabs } = require('../src/tabs');
const { createLauncher } = require('../src/open');

const id = '019ababc-8ba2-764b-bd99-000000000001';
const second = id.slice(0,-1) + '2';
const item = (provider, title, key = id) => ({ provider, title, id: key, key: provider + ':' + key, cwd: '/demo' });
const codex = item('codex', '같은 제목');
const claude = item('claude', '같은 제목');
const input = (path, label = codex.title) => ({
  input: { viewType: 'chatgpt.conversationEditor', uri: { scheme: 'openai-codex', authority: 'route', path } }, label
});
const panel = label => ({ label, input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } });
const file = { label: claude.title, input: { uri: {scheme: 'file', path: '/demo/file.txt'} } };
function setup(tabs = []) {
  const left = { tabs, activeTab: tabs[0], isActive: true }, right = { tabs: [], isActive: false };
  const groups = { all: [left, right] };
  const messages = [];
  const tracker = new SessionTabs(groups, msg => messages.push(msg));
  function activate(tab, group = left) {
    for (const candidate of groups.all) candidate.isActive = candidate === group;
    if (!group.tabs.includes(tab)) group.tabs.push(tab);
    group.activeTab = tab;
    tracker.changed();
  }
  return { left, right, tracker, activate, groups, messages };
}

test('all editor groups count, active group wins, and selecting a file keeps open marks', () => {
  const a = input('/local/' + id, 'old title');
  const b = panel('같은   제목  ');
  const { right, tracker, activate, messages, left } = setup([a, file]);
  right.tabs.push(b);
  right.activeTab = b;
  assert.deepEqual(tracker.forItems([codex,claude]), [[codex.key,'active'],[claude.key,'open']]);
  activate(b, right);
  assert.deepEqual(messages.pop(), { type: 'tabs', tabs: [[codex.key,'open'],[claude.key,'active']] });
  activate(file);
  assert.deepEqual(messages.pop().tabs, [[codex.key,'open'],[claude.key,'open']]);
  tracker.changed();
  assert.equal(messages.length,0);
  activate(input('/local/' + id), right);
  assert.deepEqual(messages.pop().tabs, [[codex.key,'active'],[claude.key,'open']]);
  right.tabs = [];
  right.activeTab = undefined;
  activate(file);
  assert.deepEqual(messages.pop().tabs, [[codex.key,'open']]);
  left.tabs = [file];
  tracker.changed();
  assert.deepEqual(messages.pop().tabs, []);
});

test('Codex uses the route ID even when two titles match, checking the scheme and scope', () => {
  const other = item('codex',codex.title,second);
  const a = input('/local/' + second);
  const { tracker } = setup([a, file, input('/local/invalid'), input('/other/' + id),
    { ...input('/local/' + id), input: {viewType:'another',uri:a.input.uri} },
    { label:claude.title,input:{viewType:'unrelatedPanel'} }]);
  assert.deepEqual(tracker.forItems([codex,other,claude]),[[other.key,'active']]);
  assert.deepEqual(tracker.forItems([codex,claude]),[]);
  delete a.input.viewType; // Restored text input before Codex activates
  assert.deepEqual(tracker.forItems([other]),[[other.key,'active']]);
  a.input.uri.authority = 'other';
  assert.deepEqual(tracker.forItems([other]),[]);
});

test('draft and restored tabs use unique titles, ignoring defaults, collisions and unrelated tabs', () => {
  const prefix = '테스트'.repeat(8);
  const c = item('claude', prefix + ' 긴 제목 하나');
  const d = item('claude', prefix + ' 긴 제목 둘',second);
  const e = item('codex', 'a'.repeat(31));
  const tab = panel(prefix + '… ');
  const draft = input('/extension/panel/new','a'.repeat(30)+'…');
  const { tracker, messages } = setup([tab, draft, file]);
  assert.deepEqual(tracker.forItems([c,e]),[[c.key,'active'],[e.key,'open']]);
  assert.deepEqual(tracker.forItems([c,d,e]),[[e.key,'open']]);
  tab.input.viewType = 'claudeVSCodePanel';
  tab.label = d.title;
  tracker.changed();
  assert.deepEqual(messages.pop().tabs,[[d.key,'active'],[e.key,'open']]);
  tab.label = 'Claude Code';
  draft.label = 'Codex';
  assert.deepEqual(tracker.forItems([item('claude',tab.label),item('codex',draft.label)]),[]);
});

test('only a new Codex ID or draft title prompts discovery, without adding a placeholder tab', () => {
  const draft = input('/extension/panel/new', 'Codex');
  const { tracker } = setup([draft]);
  tracker.forItems([codex]);
  assert.equal(tracker.hasNewCodexTab({ opened: [draft, file, input('/local/' + id)] }), false);
  draft.label = '첫 질문';
  assert.equal(tracker.hasNewCodexTab({ changed: [draft] }), true);
  assert.deepEqual(tracker.snapshot(), []);
  assert.equal(tracker.hasNewCodexTab({ changed: [draft] }), false);
  draft.input.uri.path = '/local/' + second;
  assert.equal(tracker.hasNewCodexTab({ changed: [draft] }), true);
  const fresh = item('codex',draft.label,second);
  assert.deepEqual(tracker.forItems([codex,fresh]), [[fresh.key,'active']]);
  assert.equal(tracker.hasNewCodexTab({ changed: [draft] }), false);
});

test('opening a duplicate from the list correlates the revealed Claude tab, including late events', async () => {
  const other = item('claude', claude.title, second);
  const { groups, tracker, messages, activate } = setup([file]);
  const tab = panel('Claude Code');
  const launcher = createLauncher({
    window: { tabGroups: groups }, ViewColumn:{ Active:-1 },
    commands: { executeCommand: async (name, requested) => {
      assert.equal(name,'claude-vscode.editor.open');
      assert.equal(requested,other.id);
    } }
  }, tracker);
  assert.deepEqual(tracker.forItems([claude,other]),[]);
  await launcher.open(other,other.cwd);
  activate(tab);
  assert.equal(messages.length,0);
  tab.label = other.title + '  ';
  tracker.changed();
  assert.deepEqual(messages.pop().tabs,[[other.key,'active']]);
  activate(file);
  assert.deepEqual(messages.pop().tabs,[[other.key,'open']]);
  assert.deepEqual(tracker.forItems([claude,other]),[[other.key,'open']]);
  tab.label = '다른 대화';
  tracker.changed();
  assert.deepEqual(messages.pop().tabs,[]);
  tab.label = claude.title;
  await tracker.revealClaude(claude,async()=>activate(tab));
  assert.deepEqual(messages.pop().tabs,[[claude.key,'active']]);
});

test('failed or unrelated opens never pin an ambiguous title to the current tab', async () => {
  const other = item('claude',claude.title,second);
  const tab = panel(claude.title);
  const { tracker, messages, activate } = setup([tab]);
  assert.deepEqual(tracker.forItems([claude,other]),[]);
  await tracker.revealClaude(claude,async()=>{});
  activate(file);
  await assert.rejects(tracker.revealClaude(other,async()=>{throw Error('failed');}));
  activate(tab);
  assert.deepEqual(messages,[]);
});
