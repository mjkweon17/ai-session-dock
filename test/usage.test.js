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

test('weekly model quotas retain their labels, separate reset times and a plan without leaking other fields',()=>{
  const data = viewData({plan:'Ultra', organization:'secret',windows:[
    {minutes:10080,model:'Fable',usedPercent:60,resetsAt:1_900_000_002,secret:'ignore'},
    {minutes:10080,usedPercent:30,resetsAt:1_900_000_001},
    {minutes:300,usedPercent:15},
    {minutes:10080,model:'<bad>',usedPercent:55}
  ]},45);
  assert.deepEqual(data,{email:null,plan:'Ultra',checkedAt:45,reason:null,windows:[
    {minutes:300,remaining:85,reset:null},
    {minutes:10080,remaining:70,reset:1_900_000_001_000},
    {minutes:10080,model:'Fable',remaining:40,reset:1_900_000_002_000}
  ]});
  assert.equal(viewData({plan:'<bad>',windows:[]},45).plan,undefined);
});

test('a model-specific reset refreshes only Claude and clears old account data on a plan switch',async t=>{
  const now=1_800_000_000_000;
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  let value = {plan:'Ultra', windows:[
    {minutes:10080,usedPercent:10,resetsAt:now/1000+60},
    {minutes:10080,model:'Fable',usedPercent:90,resetsAt:now/1000+5}
  ]};
  const {panel,calls,latest}=setup(t,{claude:()=>value});
  panel.show();
  await flush();
  assert.equal(latest().values.claude.windows[1].model,'Fable');
  value=sample;
  t.mock.timers.tick(7000);
  await flush();
  assert.deepEqual(calls,['codex','claude','claude']);
  assert.equal(latest().values.claude.plan,undefined);
  assert.deepEqual(latest().values.claude.windows,[{minutes:300,remaining:77,reset:null}]);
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

const view = expanded => ({ action:'usageView', expanded, relative:false });
const refresh = { action:'usageRefresh' };

test('folded quota updates contain only summary fields and reopening verifies the account before showing email', async t => {
  const next = Promise.withResolvers();
  let account = { ...sample, plan:'Ultra' };
  const {panel, latest, messages, calls, store} = setup(t, { codex:()=>account });
  panel.show();
  await flush();
  assert.equal(latest().values.codex.email, sample.email);
  messages.length = 0;
  await panel.handle(view(false));
  await panel.handle(refresh);
  assert.deepEqual(Object.keys(latest().values.codex).sort(), ['checkedAt','windows']);
  assert.equal(latest().values.codex.windows[0].remaining, 77);
  assert.doesNotMatch(JSON.stringify([panel.values,store.saved]), /@/);
  assert.doesNotMatch(JSON.stringify(messages), /@|Ultra/);
  account = next.promise;
  await panel.handle(view(true));
  assert.equal(calls.length, 6);
  assert.equal(latest().values.codex.email, undefined);
  assert.deepEqual(latest().pending, ['codex']);
  next.resolve({ ...sample, email:'current@example.com' });
  await flush();
  assert.equal(latest().values.codex.email, 'current@example.com');
  panel.hide();
  assert.doesNotMatch(JSON.stringify(panel.values), /@/);
  messages.length = 0;
  account = { ...sample, email:'another@example.com' };
  panel.show();
  await flush();
  assert.doesNotMatch(JSON.stringify(messages), /current@example/);
  assert.equal(latest().values.codex.email, 'another@example.com');
});

test('email hiding takes effect immediately and applies to late responses, new reads and saved preferences', async t => {
  const result = Promise.withResolvers();
  const {panel, messages, latest, store, calls} = setup(t, { claude:()=>result.promise });
  panel.show();
  await flush();
  assert.equal(latest().values.codex.email, sample.email);
  messages.length=0;
  panel.configure({ mode:'auto', hideEmail:true });
  result.resolve(sample);
  await flush();
  assert.equal(calls.length, 2);
  await panel.handle(refresh);
  await panel.handle(view(false));
  await panel.handle(view(true));
  assert.doesNotMatch(JSON.stringify([messages, panel.values, store.saved]), /@/);
  assert.equal(latest().values.claude.windows[0].remaining, 77);
  panel.configure({ mode:'auto', hideEmail:false });
  await flush();
  assert.equal(latest().values.claude.email, sample.email);
});

test('manual usage only reads on demand and folded or hidden accounts stay anonymous until refreshed', async t => {
  const now = 1_800_000_000_000;
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  const {panel, calls, latest} = setup(t,{ codex:()=>({ ...sample, windows:[{minutes:300,usedPercent:12,resetsAt:now/1000+5}] }) });
  panel.configure({mode:'manual'});
  panel.show();
  assert.equal(latest().mode,'manual');
  assert.deepEqual(calls,[]);
  await panel.handle(refresh);
  assert.equal(latest().values.claude.email, sample.email);
  panel.completed('codex', now+1);
  t.mock.timers.tick(120_000);
  await panel.handle(view(false));
  await panel.handle(view(true));
  panel.hide();
  panel.show();
  assert.equal(latest().values.claude.windows[0].remaining, 77);
  assert.equal(latest().values.claude.email, undefined);
  assert.deepEqual(calls,['codex','claude']);
  await panel.handle(refresh);
  assert.equal(latest().values.claude.email, sample.email);
  assert.equal(calls.length, 4);
});

test('off never reads, cancels active clients and stops completion and reset timers', async t => {
  const now = 1_800_000_000_000;
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  const old = Promise.withResolvers();
  const {panel, calls, latest, messages} = setup(t, {
    codex:()=>({ ...sample, windows:[{ minutes:300, usedPercent:12, resetsAt:now/1000+5 }] }),
    claude:()=>old.promise
  });
  let cancelled = 0;
  panel.clients.claude.cancel=()=>cancelled++;
  panel.configure({mode:'off'});
  panel.show();
  await panel.handle(refresh);
  assert.deepEqual(calls,[]);
  panel.configure({mode:'auto'});
  await flush();
  panel.completed('codex', now+1);
  panel.configure({mode:'off'});
  assert.equal(cancelled,1);
  assert.equal(latest().mode,'off');
  assert.deepEqual(latest().pending, []);
  assert.deepEqual(latest().values, {});
  messages.length=0;
  old.resolve(sample);
  await flush();
  panel.completed('claude', now+1);
  await panel.handle(refresh);
  panel.hide();
  panel.show();
  t.mock.timers.tick(600_000);
  assert.deepEqual(calls,['codex','claude']);
  assert.doesNotMatch(JSON.stringify(messages), /@/);
});

test('reset restores the view without starting new reads and ignores a previous response even after restart', async t => {
  const old = Promise.withResolvers(), current = Promise.withResolvers();
  let read = old.promise;
  const {panel, calls, latest, messages} = setup(t, { codex:()=>read });
  panel.show();
  await panel.handle({action:'usageView',expanded:false,relative:true});
  panel.reset();
  assert.equal(latest().reset, true);
  assert.deepEqual(latest().view,{expanded:true,relative:false});
  assert.deepEqual(latest().values,{});
  assert.deepEqual(latest().pending,[]);
  assert.equal(calls.length,2);
  messages.length=0;
  read = current.promise;
  const refreshNow = panel.handle(refresh);
  old.resolve({ ...sample, email:'obsolete@example.com' });
  await flush();
  assert.deepEqual(latest().pending,['codex']);
  assert.doesNotMatch(JSON.stringify(messages), /obsolete/);
  current.resolve(sample);
  await refreshNow;
  assert.equal(latest().values.codex.email, sample.email);
});

test('an old response arriving during quick collapse and expansion cannot restore the previous email', async t => {
  const old = Promise.withResolvers(), next = Promise.withResolvers();
  let account = old.promise;
  const {panel, messages, latest} = setup(t, {codex:()=>account});
  panel.show();
  const before = latest().identityVersion;
  await panel.handle(view(false));
  const folded = latest().identityVersion;
  account = next.promise;
  await panel.handle(view(true));
  assert.ok(before < folded && folded < latest().identityVersion);
  old.resolve({ ...sample, email:'previous@example.com' });
  await flush();
  assert.deepEqual(latest().pending,['codex']);
  next.resolve(sample);
  await flush();
  assert.equal(latest().values.codex.email, sample.email);
  assert.doesNotMatch(JSON.stringify(messages), /previous@example/);
});

test('a completion cannot postpone an earlier quota reset, and overlapping checks are combined',async t=>{
  const now = 1_800_000_000_000;
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  const {panel,calls} = setup(t,{codex:()=>({windows:[{minutes:300,usedPercent:50,
    resetsAt:now/1000 + (Date.now() < now+5000 ? 5 : 100)}]})});
  panel.show();
  await flush();
  t.mock.timers.tick(1000);
  panel.completed('codex',Date.now());
  t.mock.timers.tick(6000);
  await flush();
  assert.deepEqual(calls,['codex','claude','codex']);
  t.mock.timers.tick(24000);
  await flush();
  assert.equal(calls.length,3);
  panel.hide();
  assert.equal(panel.timers.size,0);
});

test('frequent completion notifications cannot postpone refresh indefinitely',async t=>{
  const now = 1_800_000_000_000;
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  const {panel,calls} = setup(t);
  panel.show();
  await flush();
  for(let i=0;i<40;i++){
    t.mock.timers.tick(1000);
    panel.completed('claude',Date.now());
    await flush();
  }
  assert.deepEqual(calls,['codex','claude','claude']);
});

test('a completion coalesced with a stale quota retry consumes the same retry budget',async t=>{
  const now=1_800_000_000_000;
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  const first=Promise.withResolvers();
  const expired={windows:[{minutes:300,usedPercent:20,resetsAt:now/1000-30}]};
  let count=0;
  const {panel} = setup(t,{codex:()=>++count===1 ? first.promise : expired});
  panel.show();
  t.mock.timers.tick(10000);
  panel.completed('codex',Date.now());
  first.resolve(expired);
  await flush();
  t.mock.timers.tick(20000);
  await flush();
  assert.equal(count,2);
  t.mock.timers.tick(60000);
  await flush();
  assert.equal(count,2);
});
