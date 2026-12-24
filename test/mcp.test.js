'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {McpPanel, snapshot} = require('../src/mcp');
const open = {action:'mcpView', expanded:true}, fold = {...open,expanded:false};
const refresh = {action:'mcpRefresh'};
const server = {name:'sample',state:'connected',tools:['read','list']};
const tick = () => new Promise(resolve=>setImmediate(resolve));

function fixture(t, readers={}, options={}) {
  const calls=[], messages=[], closed=[];
  const clients = {};
  let now = 1800000000000;
  for (const name of ['codex','claude']) clients[name] = {
    async read(cwd,signal) {
      calls.push({name,cwd,signal});
      return readers[name] ? readers[name](cwd, signal) : [server];
    },
    dispose() {closed.push(name);}
  };
  const panel = new McpPanel({clients, workspaceRoots:()=>['/fake/one','/fake/two'], confirm:async()=>true,
    send:msg=>messages.push(msg), now:()=>now, ...options});
  t.after(()=>{if(!panel.disposed)panel.dispose();});
  panel.show();
  return {panel,messages,calls,closed,latest:()=>messages.at(-1),advance:n=>{now+=n;}};
}

test('snapshots exclude settings, URLs, diagnostics and tool schemas, preserving only names',()=>{
  const result=snapshot([{ ...server,token:'SENSITIVE',error:'SENSITIVE',url:'https://invalid',tools:['list','list','check',{},'https://invalid','<html>']},
    {name:'__proto__',state:'auth',tools:['SENSITIVE']},{name:'other',state:'unexpected'}],99);
  assert.deepEqual(result,{checkedAt:99,servers:[
    {...server,tools:['check','list']},{name:'__proto__',state:'auth',tools:null},{name:'other',state:'unknown',tools:null}
  ]});
  for(const rows of [null,[server,server],[{name:'bad\nname'}],[{name:'https://secret'}]])assert.throws(()=>snapshot(rows,99));
  assert.deepEqual(snapshot([null,server,{name:'https://secret'}],99),
    {checkedAt:99,partial:true,servers:[{...server,tools:['list','read']}]});
});

test('reopening retries a delayed initialization without rechecking the other client', async t=>{
  let seen=false;
  const {panel,calls,latest}=fixture(t,{claude:()=>{
    if (seen) return [server];
    seen=true;
    return [{...server,state:'pending'}];
  }});
  await panel.handle(open);
  assert.deepEqual(latest().pending,[]);
  assert.equal(latest().values.claude.servers[0].state,'pending');
  await panel.handle(fold);
  await panel.handle(open);
  assert.deepEqual(calls.map(c=>c.name),['codex','claude','claude']);
  assert.equal(latest().values.claude.servers[0].state,'connected');
});

test('opening is lazy, cache expires after five minutes, manual refresh bypasses it, and hidden views do no checks',async t=>{
  const {panel,calls,latest,advance}=fixture(t);
  assert.equal(latest().expanded,false);
  await panel.handle({action:'mcpView',expanded:'true'});
  await panel.handle({action:'mcpFolder',index:1});
  assert.equal(calls.length,0);
  await panel.handle({...open,cwd:'/untrusted'});
  assert.equal(calls.length,2);
  assert.ok(calls.every(call=>call.cwd==='/fake/one'));
  assert.deepEqual(latest().folders,['one','two']);
  assert.equal(latest().values.codex.servers[0].tools.length,2);
  await panel.handle(fold);
  assert.ok(!JSON.stringify(latest()).includes('tools'));
  advance(299999);
  await panel.handle(open);
  assert.equal(calls.length,2);
  advance(1);
  await panel.handle(fold);
  await panel.handle(open);
  assert.equal(calls.length,4);
  await panel.handle(refresh);
  assert.equal(calls.length,6);
  panel.hide(); advance(400000);
  await panel.handle(refresh);
  panel.show();
  assert.equal(latest().expanded,false);
  assert.equal(calls.length,6);
});

test('only the failed client retries on reopen; a failed query never means zero registrations',async t=>{
  const delayed=Promise.withResolvers();
  const {panel,calls,messages,latest}=fixture(t,{codex:()=>[],claude:()=>delayed.promise});
  const pending=panel.handle(open);
  await tick();
  assert.deepEqual(latest().pending,['claude']);
  assert.deepEqual(latest().values.codex.servers,[]);
  await panel.handle(refresh);
  await panel.handle(open);
  assert.equal(calls.length,2);
  delayed.reject(new Error('sensitive output'));
  await pending;
  assert.ok(latest().values.claude.unavailable);
  assert.equal(latest().values.claude.servers,undefined);
  assert.ok(!JSON.stringify(messages).includes('sensitive'));
  await panel.handle(fold);
  await panel.handle(open);
  assert.deepEqual(calls.map(r=>r.name),['codex','claude','claude']);
});

test('folder indices are validated, isolated, and old responses never overwrite a newer folder',async t=>{
  const block=Promise.withResolvers();
  const {panel,latest,calls}=fixture(t,{codex:cwd=>cwd.endsWith('one')?block.promise:[]});
  const old=panel.handle(open);
  await tick();
  for(const index of [-1,8,'1',undefined])await panel.handle({action:'mcpFolder',index});
  assert.equal(calls.length,2);
  await panel.handle({action:'mcpFolder',index:1});
  assert.equal(calls[0].signal.aborted,true);
  block.resolve([server]);
  await old;
  assert.equal(latest().index,1);
  assert.deepEqual(latest().values.codex.servers,[]);
  await panel.handle({action:'mcpFolder',index:0});
  assert.equal(calls.length,5);
  assert.equal(latest().values.codex.servers.length,1);
  panel.workspaceChanged();
  assert.deepEqual(latest().values,{});
  assert.equal(latest().expanded,false);
});

test('closing, hiding or disposing cancels both in-flight readers and ignores late answers',async t=>{
  for(const cancel of ['fold','hide','dispose']){
    const block=Promise.withResolvers();
    const {panel,messages,calls,closed}=fixture(t,{codex:()=>block.promise,claude:()=>block.promise});
    const reading=panel.handle(open);
    await tick();
    assert.equal(calls.length,2);
    if(cancel==='fold')await panel.handle(fold);
    else panel[cancel]();
    const count=messages.length;
    assert.ok(calls.every(call=>call.signal.aborted));
    await reading;
    block.resolve([server]);
    await tick();
    assert.equal(messages.length,count);
    if(cancel==='dispose')assert.equal(closed.length,2);
  }
});

test('approval is scoped to this folder and window and is forgotten on workspace changes',async t=>{
  const prompts=[];
  const {panel,calls,latest}=fixture(t,{}, {confirm:async cwd=>{ prompts.push(cwd); return true; }});
  await panel.handle({...refresh,cwd:'/ignored'});
  await panel.handle(refresh);
  panel.hide();
  panel.show();
  await panel.handle(open);
  await panel.handle({action:'mcpFolder',index:1});
  await panel.handle({action:'mcpFolder',index:0});
  assert.deepEqual(prompts,['/fake/one','/fake/two']);
  assert.equal(calls.length,6);
  panel.workspaceChanged();
  assert.equal(latest().expanded,false);
  await panel.handle(open);
  assert.equal(calls.length,8);
  const next=fixture(t,{}, {confirm:async cwd=>{ prompts.push(cwd); return true; }});
  await next.panel.handle(open);
  assert.deepEqual(prompts,['/fake/one','/fake/two','/fake/one','/fake/one']);
});

test('only explicit approval can run a check and cancellation restores the collapsed panel',async t=>{
  for (const confirm of [undefined,async()=>false,async()=>undefined,async()=>'yes',async()=>{throw Error('hidden');}]) {
    const {panel,calls,latest}=fixture(t,{}, {confirm});
    await panel.handle(open);
    await panel.handle(refresh);
    assert.equal(calls.length,0);
    assert.equal(latest().expanded,false);
    assert.equal(latest().reset,true);
    assert.deepEqual(latest().folders,[]);
    assert.deepEqual(latest().values,{});
  }
});

test('a single pending prompt cannot authorize checks after context changes',async t=>{
  for (const action of ['fold','hide','workspaceChanged','private','dispose']) {
    const approval=Promise.withResolvers();
    let prompts=0;
    const {panel,calls}=fixture(t,{}, {confirm:()=>{ prompts++; return approval.promise; }});
    const checking=panel.handle(open);
    await panel.handle(refresh);
    await panel.handle(open);
    assert.equal(prompts,1);
    assert.equal(calls.length,0);
    if (action==='fold') await panel.handle(fold);
    else if (action==='private') { panel.setPrivate(true); panel.setPrivate(false); }
    else panel[action]();
    approval.resolve(true);
    await checking;
    assert.equal(calls.length,0);
    if (action!=='dispose') {
      panel.show();
      await panel.handle(open);
      assert.equal(prompts,2);
      assert.equal(calls.length,2);
    }
  }
});

test('a late approval cannot cover a different selected folder',async t=>{
  const approval=Promise.withResolvers();
  const {panel,calls,latest}=fixture(t,{}, {confirm:cwd=>cwd.endsWith('one') ? approval.promise : false});
  const first=panel.handle(open);
  await panel.handle({action:'mcpFolder',index:1});
  approval.resolve(true);
  await first;
  assert.equal(calls.length,0);
  assert.equal(latest().expanded,false);
});

test('folding sends only counts and detail caches expire across all folders even while hidden',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {panel,calls,latest,advance}=fixture(t,{claude:()=>[server,{name:'another',state:'auth'},null]});
  await panel.handle(open);
  await panel.handle({action:'mcpFolder',index:1});
  await panel.handle(fold);
  assert.equal(calls.length,4);
  assert.deepEqual(latest().folders,[]);
  assert.deepEqual(latest().values.codex,{checkedAt:1800000000000,connected:1,total:1,alert:false});
  assert.deepEqual(latest().values.claude,{checkedAt:1800000000000,connected:1,total:2,alert:true,partial:true});
  assert.doesNotMatch(JSON.stringify(latest()),/sample|another|tools|servers/);
  panel.hide();
  advance(299999);
  t.mock.timers.tick(299999);
  assert.equal(panel.values.codex.servers[0].name,'sample');
  advance(1);
  t.mock.timers.tick(1);
  assert.doesNotMatch(JSON.stringify([...panel.cache.values()]),/sample|another|tools|servers/);
  panel.show();
  assert.equal(latest().values.claude.total,2);
  assert.equal(calls.length,4);
  await panel.handle(open);
  assert.equal(calls.length,6);
  assert.equal(latest().values.codex.servers[0].name,'sample');
  advance(300000);
  t.mock.timers.tick(300000);
  assert.equal(latest().expanded,true);
  assert.equal(latest().values.codex.total,1);
  assert.doesNotMatch(JSON.stringify(latest()),/sample|another|tools|servers/);
  assert.equal(calls.length,6);
});

test('screen sharing clears cached details and blocks in-flight and new MCP checks',async t=>{
  const block=Promise.withResolvers();
  const {panel,calls,latest}=fixture(t,{claude:()=>block.promise});
  const pending=panel.handle(open);
  await tick();
  assert.equal(latest().values.codex.servers[0].name,'sample');
  panel.setPrivate(true);
  assert.equal(calls[1].signal.aborted,true);
  block.resolve([server]);
  await pending;
  panel.hide();
  panel.show();
  await panel.handle(open);
  await panel.handle(refresh);
  await panel.handle({action:'mcpFolder',index:1});
  assert.equal(calls.length,2);
  assert.equal(panel.cache.size,0);
  assert.equal(latest().private,true);
  assert.equal(latest().expanded,false);
  assert.deepEqual(latest().folders,[]);
  assert.deepEqual(latest().values,{});
  panel.setPrivate(false);
  assert.equal(latest().private,false);
  assert.equal(calls.length,2);
  await panel.handle(open);
  assert.equal(calls.length,4);
});

test('a stalled SDK cannot block the healthy side past the deadline',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {panel,calls,latest}=fixture(t,{claude:()=>new Promise(()=>{})},{timeoutMs:1000});
  const job=panel.handle(open);
  await tick();
  t.mock.timers.tick(1000);
  await job;
  assert.equal(calls[1].signal.aborted,true);
  assert.equal(latest().values.claude.unavailable,true);
  assert.equal(latest().values.codex.servers.length,1);
});
