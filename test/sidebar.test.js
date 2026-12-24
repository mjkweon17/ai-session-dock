'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Sidebar } = require('../src/sidebar');

function event() {
  const listeners = new Set();
  return {
    listen(fn) {
      listeners.add(fn);
      return { dispose: () => listeners.delete(fn) };
    },
    emit(value) {
      for (const fn of listeners) fn(value);
    },
    count: () => listeners.size
  };
}

function view() {
  const messages = event(), visibility = event(), disposal = event();
  const outgoing = [];
  return {
    visible: true,
    onDidDispose: disposal.listen, onDidChangeVisibility: visibility.listen,
    webview: { onDidReceiveMessage: messages.listen, postMessage: m => outgoing.push(m) },
    hide() { this.visible = false; visibility.emit(); },
    show() { this.visible = true; visibility.emit(); },
    listenerCount: () => messages.count() + visibility.count() + disposal.count(),
    dispose: disposal.emit, post: messages.emit, outgoing
  };
}

function setup(t) {
  const activity = [];
  const panel = name => ({
    show: () => activity.push(name + '.show'),
    hide: () => activity.push(name + '.hide'),
    handle: async m => activity.push(m.action)
  });
  const sidebar = new Sidebar({
    media:'media', render:()=>'html', trusted:()=>true, handle:m=>activity.push(m.action),
    usage:panel('usage'), mcp:panel('mcp')
  });
  t.after(()=>sidebar.dispose());
  return { sidebar, activity };
}

test('replacing an open webview releases all listeners and stops the old panels', t=>{
  const {sidebar, activity} = setup(t);
  const first = view(), second = view();
  sidebar.resolveWebviewView(first);
  first.post({action:'usageReady'});
  sidebar.resolveWebviewView(second);
  assert.equal(first.listenerCount(),0);
  assert.equal(second.listenerCount(),3);
  first.post({action:'mcpRefresh'});
  first.dispose();
  second.post({action:'usageReady'});
  sidebar.send({type:'sessions'});
  assert.deepEqual(first.outgoing,[]);
  assert.deepEqual(second.outgoing,[{type:'sessions'}]);
  assert.deepEqual(activity, ['mcp.show','usage.show','mcp.hide','usage.hide','mcp.show','usage.show']);
  second.dispose();
  assert.equal(second.listenerCount(),0);
  assert.equal(sidebar.visible,false);
});

test('hidden views preserve the ready signal but cannot trigger user operations', t=>{
  const {sidebar,activity} = setup(t);
  const pane = view();
  pane.visible=false;
  sidebar.resolveWebviewView(pane);
  for (const action of ['usageReady','usageRefresh','open','pin','mcpRefresh']) pane.post({action});
  assert.deepEqual(activity,[]);
  pane.show();
  assert.deepEqual(activity,['focus','mcp.show','usage.show']);
  sidebar.dispose();
  assert.equal(pane.listenerCount(),0);
  pane.show();
  assert.deepEqual(activity.slice(3),['mcp.hide','usage.hide']);
});

test('a view disposed during reset cannot reopen either panel via a stale handshake', t=>{
  const {sidebar,activity} = setup(t);
  const pane = view();
  sidebar.resolveWebviewView(pane);
  sidebar.resetting = true;
  pane.post({action:'usageReady'});
  pane.dispose();
  sidebar.finishReset();
  assert.deepEqual(activity,['mcp.hide','usage.hide']);
});
