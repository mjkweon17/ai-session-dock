'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { UsagePanel, viewData } = require('../src/usage');

const sample = { email: 'demo@example.com', windows: [{ minutes: 300, usedPercent: 23, resetsAt: null }] };
const flush = () => new Promise(resolve => setImmediate(resolve));

function setup(t, values = {}) {
  const store = { get: () => store.saved, update: async (k, v) => { store.saved = v; } };
  const calls = [], messages = [], closed = [];
  const clients = {};
  for (const key of ['codex','claude']) clients[key] = {
    read: async () => { calls.push(key); return values[key] ? values[key]() : sample; },
    dispose: () => closed.push(key)
  };
  const panel = new UsagePanel({clients, store, send: data=>messages.push(data)});
  t.after(()=>panel.dispose());
  return {panel,store,calls,messages,closed,latest:()=>messages.at(-1)};
}

test('normalizes only approved fields, timestamps and actual window lengths; null is not 100%',()=>{
  const data = viewData({ email:'demo@example.com', secret:'ignore',
    windows:[{minutes:10080,usedPercent:0,resetsAt:1_900_000_000,secret:'ignore'},
      {minutes:300,usedPercent:100,resetsAt:'invalid'},
      {minutes:60,usedPercent:null,resetsAt:1_900_000_001},
      {minutes:0,usedPercent:12},{minutes:300,usedPercent:102}]},45);
  assert.deepEqual(data,{email:'demo@example.com',checkedAt:45,reason:null,windows:[
    {minutes:60,remaining:null,reset:1_900_000_001_000},
    {minutes:300,remaining:0,reset:null},
    {minutes:10080,remaining:100,reset:1_900_000_000_000}
  ]});
  assert.deepEqual(viewData({email:'<img src=x>',reason:'secret'},12),
    {email:null,checkedAt:12,reason:'unavailable',windows:[]});
});

test('slow and failing providers are independent and never expose diagnostics',async t=>{
  const block=Promise.withResolvers();
  const {panel,latest,calls,messages}=setup(t,{claude:()=>block.promise});
  panel.show();
  panel.show();
  await flush();
  assert.deepEqual(calls,['codex','claude']);
  assert.deepEqual(latest().pending,['claude']);
  assert.equal(latest().values.codex.windows[0].remaining,77);
  block.reject(new Error('private system output'));
  await flush();
  assert.deepEqual(latest().pending,[]);
  assert.equal(latest().values.claude.reason,'unavailable');
  assert.doesNotMatch(JSON.stringify(messages), /private system output/);
  await panel.handle({action:'usageRefresh'});
  assert.equal(calls.length,4);
});

test('only display settings persist, and stale windows refresh on expansion',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1_800_000_000_000});
  const {panel,store,calls}=setup(t);
  panel.show();
  await flush();
  await panel.handle({action:'usageView',expanded:'yes',relative:false});
  assert.equal(store.saved,undefined);
  await panel.handle({action:'usageView',expanded:false,relative:true,email:'ignore'});
  assert.deepEqual(store.saved,{expanded:false,relative:true});
  const another=new UsagePanel({store,clients:{},send:()=>{}});
  assert.deepEqual(another.view,store.saved);
  another.dispose();
  t.mock.timers.tick(32_000);
  await panel.handle({action:'usageView',expanded:true,relative:true});
  assert.equal(calls.length,4);
});

test('completion refreshes the affected account only, coalescing events while visible and deferring when hidden',async t=>{
  const now=1_800_000_000_000;
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  const {panel,calls}=setup(t);
  panel.show();
  await flush();
  panel.completed('claude',now-200);
  t.mock.timers.tick(1000);
  panel.completed('codex',Date.now());
  panel.completed('codex',Date.now()+1);
  t.mock.timers.tick(29_000);
  await flush();
  assert.deepEqual(calls,['codex','claude','codex']);
  panel.hide();
  panel.completed('codex',Date.now()+1);
  t.mock.timers.tick(2000);
  assert.equal(calls.length,3);
  panel.show();
  await flush();
  assert.deepEqual(calls,['codex','claude','codex','codex','claude']);
});

test('reset triggers a new read and a single retry for a stale response',async t=>{
  const now=1_800_000_000_000;
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  const {panel,calls}=setup(t,{codex:()=>({windows:[{minutes:300,usedPercent:62,resetsAt:now/1000+4}]})});
  panel.show();
  await flush();
  t.mock.timers.tick(6000);
  await flush();
  t.mock.timers.tick(30_000);
  await flush();
  t.mock.timers.tick(300_000);
  assert.deepEqual(calls,['codex','claude','codex','codex']);
});

test('closing cancels sources and ignores late results',async t=>{
  const promise=Promise.withResolvers();
  const {panel,closed,messages}=setup(t,{claude:()=>promise.promise});
  panel.show();
  await flush();
  const count=messages.length;
  panel.dispose();
  promise.resolve(sample);
  await flush();
  assert.deepEqual(closed,['codex','claude']);
  assert.equal(messages.length,count);
  assert.deepEqual(panel.values,{});
});
