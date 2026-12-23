'use strict';

// Usage: node --expose-gc test/bench-host.cjs [path to unpacked extension] [count]
const { resolve } = require('node:path');
const assert = require('node:assert/strict');
const src = resolve(process.argv[2] || resolve(__dirname, '..'), 'src');
const { SessionList } = require(resolve(src, 'controller'));
const { SessionTabs } = require(resolve(src, 'tabs'));
const { sessionMap } = require(resolve(src, 'model'));

function bench(count) {
  const roots = ['/demo'];
  const rows = Array.from({length: count}, (_,i)=>({
    provider: i%2 ? 'claude':'codex', cwd:roots[0],
    id:'00000000-0000-4000-8000-'+String(i).padStart(12,'0'),
    title:'세션 목록에서 표시할 테스트용 제목 '+i, updatedAt:1771000000000-i
  }));
  const tabs = new SessionTabs({all:[]},()=>{});
  const key = 'codex:' + rows[0].id;
  let sent, state, stamp = rows[0].updatedAt;
  const list = new SessionList({
    store:{get:()=>[]},workspaceRoots:()=>roots,
    send(msg) {
      if(msg.type==='sessions') msg.tabs=tabs.forItems(msg.items);
      sent = JSON.stringify(msg);
    },
    activity:{get:k=>k===key?{state}:undefined,updatedAt:k=>k===key?stamp:0}
  });
  for (const provider of ['codex','claude']) list.maps.set(provider,sessionMap(provider,rows,roots,false));
  list.publish();
  const change = () => {
    stamp += 60_000;
    state = state==='running'?'unread':'running';
    if (list.publishActivity) list.publishActivity([key]);
    else list.publish();
  };
  for (let i=0;i<20;i++) change();
  global.gc?.();
  const times = [];
  const start = process.cpuUsage();
  for (let i=0;i<100;i++){
    const t0=performance.now();
    change();
    times.push(performance.now()-t0);
  }
  const cpu = process.cpuUsage(start);
  times.sort((a,b)=>a-b);
  const msg = JSON.parse(sent);
  const batch = msg.changes || msg.items;
  assert.equal(batch.find(row=>row.key===key)?.activity,state);
  assert.equal(batch.find(row=>row.key===key)?.updatedAt,stamp);
  console.log(JSON.stringify({count, iterations:times.length, rowsPerUpdate:batch.length, bytesPerUpdate:Buffer.byteLength(sent),
    medianMs:+times[49].toFixed(4),p95Ms:+times[94].toFixed(4),
    cpuMsFor100:(cpu.user+cpu.system)/1000}));
}
for (const n of process.argv[3]?[Number(process.argv[3])]:[952,5000]) bench(n);
