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
  t.after(()=>{list?.dispose();fs.rmSync(cwd,{recursive:true,force:true,maxRetries:3});});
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

test('opening a question does not acknowledge it and the sidebar receives only state metadata', async t=>{
  const { create, append, file, latest, key, messages } = setup(t);
  const list = create();
  await list.refresh();
  append('task_started');
  const write = payload => fs.appendFileSync(file, JSON.stringify({
    timestamp:new Date().toISOString(),type:'response_item',payload
  })+'\n');
  write({type:'function_call',name:'request_user_input',call_id:'hidden-id',arguments:'private question'});
  await eventually(()=>latest().activity==='waiting');
  assert.equal(list.activity.running.has(file),true);
  await list.handle({ action:'open', key });
  list.publish();
  assert.equal(latest().activity,'waiting');
  write({type:'function_call_output',call_id:'hidden-id',output:'private answer'});
  await eventually(()=>latest().activity==='running');
  append('task_complete');
  await eventually(()=>latest().activity==='unread');
  assert.doesNotMatch(JSON.stringify(messages),/hidden-id|private question|private answer/);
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
  list.workspaceRoots=()=>[path.join(cwd, 'another')];
  await list.refresh();
  assert.equal(list.activity.watchers.size,0);
  assert.equal(messages.at(-1).items.length,0);
});

test('change-only Codex creation retries once, coalesces writes and releases candidates', async t=>{
  const { create, cwd } = setup(t);
  const list = create(), monitor = list.activity;
  let calls = 0;
  monitor.onNew = () => { calls++; };
  const file = path.join(cwd, 'rollout-demo-' + randomUUID() + '.jsonl');
  await list.refresh();
  const burst = () => { for (let i = 0; i < 100; i++) monitor.changed(file, 'change'); };
  burst();
  await eventually(() => calls === 1);
  burst();
  await eventually(() => calls === 2);
  burst();
  assert.equal(monitor.discovery, undefined);
  assert.equal(monitor.candidates.size, 1);
  await monitor.sync(new Map(), []);
  assert.equal(monitor.candidates.size, 0);
});

test('a new Claude file is discovered and watched through completion without modifying its content', async t=>{
  const config = fs.mkdtempSync(path.join(os.tmpdir(),'ai-claude-watch-'));
  const original = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR=config;
  const { claudeActivityPath } = require('../src/claude-activity');
  const item = {provider:'claude',cwd:path.join(config, 'example'),id:randomUUID(),title:'test'};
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
    fs.rmSync(config,{recursive:true,force:true,maxRetries:3});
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
  const checks=t.mock.method(monitor,'inspectChanged');
  monitor.check();
  assert.deepEqual([...monitor.pending.keys()],[file,path2]);
  append('task_complete');
  await monitor.inspect(file,list.find(key));
  await eventually(()=>changes.length>0);
  assert.deepEqual(changes,[[key,other]]);
  assert.deepEqual([...monitor.running],[path2]);
  await monitor.acknowledge(key,monitor.get(key));
  assert.deepEqual(changes[1],[key]);
  // The timers leave pending before stat() finishes. Wait for both full reads
  // so neither can restore the real timestamp after we simulate expiry.
  await eventually(()=>checks.mock.callCount()===2);
  await Promise.all(checks.mock.calls.map(call=>call.result));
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

test('changing hidden workspace folders revokes old reads, timers and watches until the next refresh', async t => {
  const { create, cwd, append, key, file } = setup(t);
  const list = create(), monitor = list.activity;
  await list.refresh();
  assert.equal(monitor.watchers.size, 1);
  const previous = list.find(key), completions = [];
  monitor.onCompleted = (...args) => completions.push(args);
  append('task_started');
  await monitor.inspect(file, previous);
  assert.equal(monitor.get(key).state, 'running');
  monitor.changed(file, 'change');
  monitor.discover(50);
  const blocked = Promise.withResolvers();
  const prior = list.providers.codex.list;
  list.providers.codex.list = () => blocked.promise;
  const staleRefresh = list.refresh();
  append('task_complete');
  const staleRead = monitor.inspect(file, previous);
  list.workspaceRoots = () => [path.join(cwd, 'other')];
  list.workspaceChanged();
  for (const part of ['files','watchers','pending','running','events','mtimes','changedKeys']) {
    assert.equal(monitor[part].size, 0, part);
  }
  assert.equal(monitor.discovery, undefined);
  assert.equal(monitor.tick, undefined);
  blocked.resolve([previous]);
  await staleRefresh;
  assert.equal(await staleRead, undefined);
  append('task_complete');
  await wait(360);
  assert.equal(list.find(key), undefined);
  assert.equal(monitor.events.size, 0);
  assert.deepEqual(completions, []);
  list.providers.codex.list = prior;
  await list.handle({ action:'focus' });
  assert.equal(monitor.files.size, 0);
  await list.refresh('all');
  assert.equal(monitor.watchers.size, 1);
  assert.ok(monitor.tick);
  const narrowed = list.refresh('workspace');
  assert.equal(monitor.watchers.size, 0);
  await narrowed;
  assert.equal(monitor.files.size, 0);
});

test('an activity reset detaches the monitor, forgets completions and keeps the caller in charge of storage', async t => {
  const { create, memory, key, cwd } = setup(t);
  const list = create(), monitor = list.activity;
  await list.refresh();
  assert.equal(monitor.lastCompletion.size, 1);
  const since = Date.now(), saved = [...memory];
  monitor.reset(since);
  assert.equal(monitor.watchers.size, 0);
  assert.equal(monitor.lastCompletion.size, 0);
  assert.equal(monitor.since, since);
  assert.deepEqual([...memory], saved);
  await monitor.sync(list.maps, [cwd]);
  assert.equal(monitor.get(key), undefined);
  assert.equal(monitor.watchers.size, 1);
});

test('running fallback skips unchanged transcript tails but catches an append with the same mtime', async t => {
  const { create, file, key, append } = setup(t);
  const list = create(), monitor = list.activity;
  monitor.watchDir = () => ({ on(){}, close(){} });
  const stamp = Math.floor(Date.now() / 1000);
  append('task_started');
  fs.utimesSync(file, stamp, stamp);
  await list.refresh();
  assert.equal(monitor.get(key).state, 'running');
  const inspect = t.mock.method(monitor, 'inspect');
  const inspectChanged = t.mock.method(monitor, 'inspectChanged');
  async function fallback() {
    const index = inspectChanged.mock.callCount();
    monitor.check();
    await eventually(() => inspectChanged.mock.callCount() > index);
    await inspectChanged.mock.calls[index].result;
  }
  await fallback();
  assert.equal(inspect.mock.callCount(), 0);
  append('task_complete');
  fs.utimesSync(file, stamp, stamp);
  await fallback();
  assert.equal(monitor.get(key).state, 'unread');
  await list.refresh();
  assert.equal(inspect.mock.callCount(), 1);
});

test('a moved session directory is watched again and stale watcher callbacks are ignored', async t => {
  const { create, cwd } = setup(t);
  const list = create(), monitor = list.activity;
  const callbacks = [];
  monitor.watchDir = (dir, options, callback) => {
    callbacks.push(callback);
    return { on(){}, close(){} };
  };
  await list.refresh();
  const moved = cwd + '-moved';
  fs.renameSync(cwd, moved);
  try {
    callbacks[0]('rename', path.basename(cwd));
    await eventually(() => monitor.watchers.size === 0);
  } finally {
    fs.renameSync(moved, cwd);
  }
  monitor.check();
  assert.equal(callbacks.length, 2);
  assert.ok(monitor.discovery);
  callbacks[0]('rename', path.basename(cwd));
  callbacks[0]('change', 'rollout-old.jsonl');
  assert.equal(monitor.watchers.size, 1);
  assert.equal(monitor.candidates.size, 0);
  callbacks[1]('change', 'rollout-new.jsonl');
  assert.equal(monitor.candidates.size, 1);
});
