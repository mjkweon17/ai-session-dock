'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { ActivityMonitor } = require('../src/activity');
const { SessionList } = require('../src/controller');

async function eventually(fn) {
  const end = Date.now() + 4000;
  while (Date.now() < end) {
    if (fn()) return;
    await wait(30);
  }
  assert.ok(fn(), 'timed out waiting for a filesystem event');
}

function setup(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'ai-monitor-'));
  const id = randomUUID();
  const key = 'codex:' + id;
  const file = path.join(cwd,'rollout-demo-' + id + '.jsonl');
  let last = Date.now() - 5000;
  function append(type, timestamp = Date.now()) {
    last = Math.max(last + 1, timestamp);
    fs.appendFileSync(file,JSON.stringify({type:'event_msg',timestamp:new Date(last).toISOString(),
      payload:{type, turn_id:'test',last_agent_message:'not-for-webview'}})+'\n');
  }
  append('task_complete', Date.now() - 4500);
  const memory = new Map();
  const store = {get:(key, fallback)=>memory.get(key) ?? fallback,update:async (key,value)=>memory.set(key,value)};
  let catalog = [{id,provider:'codex',cwd,activityPath:file,title:'sample',updatedAt:Date.now()-5000}];
  const messages = [];
  const latest = () => {
    const msg = messages.at(-1);
    const row = (msg.items || msg.changes).find(item=>item.key===key);
    return row && { ...row, activity:row.activity || undefined };
  };
  let list;
  function create() {
    list?.dispose();
    const activity = new ActivityMonitor({
      store, newDirs:()=>new Set(), onChange:keys=>list.publishActivity(keys), onNew:()=>list.refresh()
    });
    list = new SessionList({
      activity, store, workspaceRoots:()=>[cwd],
      providers:{codex:{list:async()=>catalog,dispose(){}}},
      launcher:{open:async()=>true}, send:message=>messages.push(message)
    });
    return list;
  }
  t.after(()=>{list?.dispose();fs.rmSync(cwd,{recursive:true,force:true});});
  return {create, key, file, append, latest, store, messages, memory, cwd};
}

test('watches a real fixture for running → unread → cleared with no historical or repeated alerts',async t=>{
  const {create,key,file,append,latest,messages,memory}=setup(t);
  let list = create();
  await list.refresh();
  assert.equal(latest().activity,undefined);
  assert.equal(list.activity.watchers.size,1);
  await wait(10);
  append('task_started');
  await eventually(()=>latest().activity==='running');
  assert.equal(messages.at(-1).type,'activity');
  await list.handle({action:'open',key});
  append('task_complete');
  await eventually(()=>latest().activity==='unread');
  assert.ok(!JSON.stringify(messages).includes(file));
  assert.ok(!JSON.stringify(messages).includes('not-for-webview'));
  await list.handle({action:'pin',key});
  assert.equal(latest().activity,'unread');
  list = create();
  await list.refresh();
  await eventually(()=>latest().activity==='unread');
  list.launcher.open=async()=>false;
  await list.handle({action:'open',key});
  assert.equal(latest().activity,'unread');
  list.launcher.open=async()=>{throw new Error('open failed');};
  await assert.rejects(list.handle({action:'open',key}),/open failed/);
  assert.equal(latest().activity,'unread');
  list.launcher.open=async()=>true;
  await list.handle({action:'beside',key});
  assert.equal(latest().activity,undefined);
  assert.ok(!JSON.stringify([...memory]).includes('sample'));
  list = create();
  await list.refresh();
  list.publish();
  assert.equal(latest().activity,undefined);
  append('task_started');
  append('task_complete');
  await eventually(()=>latest().activity==='unread');
  list.dispose();
  assert.equal(list.activity.watchers.size,0);
});

test('a click only clears the completion that was visible when opening began', async t=>{
  const {create,key,append,latest}=setup(t);
  const list=create();
  await list.refresh();
  await wait(10);
  append('task_complete');
  await eventually(()=>latest().activity==='unread');
  const first=latest().updatedAt;
  const opened=Promise.withResolvers();
  list.launcher.open=()=>opened.promise;
  const following=list.handle({action:'open',key});
  append('task_complete');
  await eventually(()=>latest().updatedAt>first);
  opened.resolve(true);
  await following;
  assert.equal(latest().activity,'unread');
  assert.ok(list.activity.get(key).at>first);
  append('task_started');
  await eventually(()=>latest().activity==='running');
  append('turn_aborted');
  await eventually(()=>latest().activity===undefined);
});

test('status timestamps can resurface older conversations, and activity is private to current rows',async t=>{
  const {create,key,append,latest,messages,cwd}=setup(t);
  const list = create();
  await list.refresh();
  const original=list.find(key);
  const recent={...original,id:randomUUID(),title:'newer',activityPath:undefined,updatedAt:Date.now()};
  list.providers.codex.list=async()=>[original,recent];
  await list.refresh();
  assert.notEqual(messages.at(-1).items[0].key,key);
  await wait(10);
  append('task_started');
  await eventually(()=>latest().activity==='running');
  assert.equal(messages.at(-1).changes.length,1);
  assert.ok(latest().updatedAt > recent.updatedAt);
  list.publish();
  assert.equal(messages.at(-1).items[0].key,key);
  list.workspaceRoots=()=>[cwd+'/another'];
  await list.refresh();
  assert.equal(list.activity.watchers.size,0);
  assert.equal(messages.at(-1).items.length,0);
});

test('a new Claude file is discovered and watched through completion without modifying its content', async t=>{
  const config = fs.mkdtempSync(path.join(os.tmpdir(),'ai-claude-watch-'));
  const original = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR=config;
  const { claudeActivityPath } = require('../src/claude-activity');
  const item = {provider:'claude',cwd:'/tmp/example',id:randomUUID(),title:'test'};
  const key = 'claude:'+item.id;
  const file = claudeActivityPath(item);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const maps = new Map([['claude',new Map()]]);
  const monitor = new ActivityMonitor({
    store: {get:()=>undefined,update:async()=>{}}, newDirs:()=>new Set([path.dirname(file)]),
    onChange:()=>{},onNew:()=> {maps.get('claude').set(key,{...item,key});void monitor.sync(maps,[]);}
  });
  t.after(()=>{
    monitor.dispose();
    if (original === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR=original;
    fs.rmSync(config,{recursive:true,force:true});
  });
  await monitor.sync(maps,[]);
  const line = (type,message)=>JSON.stringify({type,message,sessionId:item.id,timestamp:new Date().toISOString()})+'\n';
  const start=line('user',{content:'example'});
  fs.writeFileSync(file,start);
  await eventually(()=>monitor.get(key)?.state==='running');
  const done=line('assistant',{stop_reason:'end_turn',content:[{type:'text',text:'finished'}]});
  fs.appendFileSync(file,done);
  await eventually(()=>monitor.get(key)?.state==='unread');
  assert.equal(fs.readFileSync(file,'utf8'),start+done);
});

test('activity updates batch unique keys, including the running fallback and expiry',async t=>{
  const {create,key,file,append,cwd}=setup(t);
  const list=create();
  const monitor=list.activity;
  monitor.watchDir=()=>({on(){},close(){}});
  const changes=[];
  monitor.onChange=keys=>changes.push(keys);
  const id=randomUUID();
  const other='codex:'+id, path2=path.join(cwd,'rollout-demo-'+id+'.jsonl');
  const original=await list.providers.codex.list();
  list.providers.codex.list=async()=>[...original,{...original[0],id,activityPath:path2}];
  await list.refresh();
  await wait(10);
  append('task_started');
  fs.copyFileSync(file,path2);
  await monitor.inspect(file,list.find(key));
  await monitor.inspect(path2,list.find(other));
  const checks=[];
  const inspect=monitor.inspect.bind(monitor);
  monitor.inspect=(...args)=>{
    const result=inspect(...args);
    checks.push(result);
    return result;
  };
  monitor.check();
  assert.deepEqual([...monitor.pending.keys()],[file,path2]);
  append('task_complete');
  await monitor.inspect(file,list.find(key));
  await eventually(()=>changes.length>0);
  assert.deepEqual(changes,[[key,other]]);
  assert.deepEqual([...monitor.running],[path2]);
  await monitor.acknowledge(key,monitor.get(key));
  assert.deepEqual(changes[1],[key]);
  // Let the throttled running fallback consume its pending checks before simulating expiry.
  await eventually(()=>monitor.pending.size===0);
  await Promise.all(checks);
  monitor.events.get(other).at = Date.now() - 31*60_000;
  monitor.check();
  await eventually(()=>changes.length===3);
  assert.deepEqual(changes[2],[other]);
  assert.equal(monitor.get(other),undefined);
  assert.equal(monitor.running.size,0);
  assert.equal(monitor.pending.size,0);
});

test('scope unload cancels pending work and restores unread state without replaying quota events',async t=>{
  const {create,key,file,append}=setup(t);
  const list=create();
  const monitor=list.activity;
  monitor.watchDir=()=>({on(){},close(){}});
  const changes=[],completed=[];
  monitor.onChange=keys=>changes.push(keys);
  monitor.onCompleted=(provider,at)=>completed.push([provider,at]);
  await list.refresh();
  completed.length=0;
  await wait(10);
  append('task_complete');
  await monitor.inspect(file,list.find(key));
  const unread=monitor.get(key);
  assert.equal(unread.state,'unread');
  assert.deepEqual(completed,[['codex',unread.at]]);
  monitor.changed(file,'change');
  const inFlight=monitor.inspect(file,list.find(key));
  await monitor.sync(new Map(),[]);
  assert.equal(await inFlight,undefined);
  for(const cache of ['files','events','mtimes','fileDirs','running','pending','changedKeys','watchers']) {
    assert.equal(monitor[cache].size,0,cache);
  }
  await monitor.sync(list.maps,[]);
  assert.deepEqual(monitor.get(key),unread);
  await monitor.acknowledge(key,unread);
  await monitor.sync(new Map(),[]);
  await monitor.sync(list.maps,[]);
  assert.equal(monitor.get(key),undefined);
  await wait(130);
  assert.deepEqual(completed,[['codex',unread.at]]);
  assert.deepEqual(changes,[[key]]);
});

test('keeping the same session without its old file clears a previously published status',async t=>{
  const {create,key,file,append,messages}=setup(t);
  const list=create();
  list.activity.watchDir=()=>({on(){},close(){}});
  await list.refresh();
  await wait(10);
  append('task_started');
  await list.activity.inspect(file,list.find(key));
  const item = { ...list.find(key), activityPath:undefined };
  list.providers.codex.list=async()=>[item];
  await list.refresh();
  assert.equal(messages.at(-1).items[0].activity,'running');
  await eventually(()=>messages.at(-1).type==='activity');
  assert.deepEqual(messages.at(-1).changes,[{key,activity:null,updatedAt:item.updatedAt}]);
});

test('a superseded initial scan cannot repopulate the old mtime cache',async t=>{
  const {create}=setup(t);
  const list=create();
  const monitor=list.activity;
  monitor.watchDir=()=>({on(){},close(){}});
  const inspect=monitor.inspect.bind(monitor);
  const inspected=Promise.withResolvers(), resume=Promise.withResolvers();
  monitor.inspect=async (...args)=>{
    const result=await inspect(...args);
    inspected.resolve();
    await resume.promise;
    return result;
  };
  const initial=list.refresh();
  await inspected.promise;
  await monitor.sync(new Map(),[]);
  resume.resolve();
  await initial;
  assert.equal(monitor.mtimes.size,0);
  assert.equal(monitor.events.size,0);
});
