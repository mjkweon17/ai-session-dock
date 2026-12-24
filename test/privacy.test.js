'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PrivateSessions } = require('../src/privacy');
const { SessionTabs } = require('../src/tabs');
const manifest = require('../package.json');

test('privacy controls can only be set by the user or machine', () => {
  const settings = manifest.contributes.configuration.properties;
  for (const key of ['privacyMode', 'hideEmail']) {
    assert.equal(settings['aiSessionDock.' + key].scope, 'application');
  }
  for (const key of ['usageMode', 'codexMcpEnv']) {
    assert.equal(settings['aiSessionDock.' + key].scope, 'machine');
  }
  assert.deepEqual(settings['aiSessionDock.usageMode'].enum, ['auto','manual','off']);
  assert.deepEqual(settings['aiSessionDock.codexMcpEnv'].default, []);
});

test('private keys survive reorder and are invalidated by a scope or window change', () => {
  const mask = new PrivateSessions();
  const item = key=>({key,provider:'codex',title:'confidential',folder:'private folder',
    updatedAt:1,pinned:false,activity:'waiting'});
  const a = item('original-a'), b = item('original-b');
  const rows = items=>mask.message({type:'sessions',items,tabs:[[a.key,'active']]});
  const initial = rows([a,b]);
  const alias = initial.items[0].key;
  assert.equal(rows([b,a]).items[1].key,alias);
  const changes = mask.message({type:'activity',changes:[a,item('unlisted')]});
  assert.deepEqual(changes.changes,[{key:alias,updatedAt:1,activity:'waiting'}]);
  assert.deepEqual(initial.tabs,[[alias,'active']]);
  assert.doesNotMatch(JSON.stringify([initial,changes]),/original-|confidential|private folder/);
  rows([]);
  assert.equal(mask.originals.get(alias),undefined);
  assert.notEqual(rows([b]).items[0].key,alias);
  assert.notEqual(new PrivateSessions().rows([b])[0].key,alias);
});

test('reset clears tab title matching and invalidates pending editor opens', () => {
  const tab={label:'sensitive title',input:{viewType:'claudeVSCodePanel'}};
  const tabs = new SessionTabs({all:[{tabs:[tab]}]},()=>{});
  const rows = [{key:'opaque',provider:'claude',title:tab.label}];
  assert.deepEqual(tabs.forItems(rows),[['opaque','open']]);
  tabs.pending = {key:'opaque',labels:new Set([tab.label])};
  tabs.reset();
  assert.equal(tabs.pending,undefined);
  assert.equal(tabs.titles.size,0);
  assert.equal(tabs.keys.size,0);
  assert.deepEqual(tabs.snapshot(),[]);
});
