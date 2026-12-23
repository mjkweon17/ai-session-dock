'use strict';
// Run with `node test/bench-activity.cjs [extension-root]`. Only synthetic Codex rollouts are read.
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { ActivityMonitor } = require(path.resolve(process.argv[2] || path.join(__dirname, '..'), 'src/activity'));
const count = 952, dirs = 40;
const root = fs.mkdtempSync(path.join(process.cwd(), '.monitor-bench-'));
const rows = new Map();
const monitor = new ActivityMonitor({
  store: { get(){}, async update(){} }, onChange(){}, onNew(){},
  newDirs: () => new Set(), watchDir: () => ({ on(){}, close(){} })
});
function median(values) {
  return Number(values.sort((a,b) => a-b)[Math.floor(values.length / 2)].toFixed(3));
}
async function run() {
  const timestamp = new Date(Date.now() - 10000).toISOString();
  const line = JSON.stringify({ type:'event_msg',timestamp,payload:{ type:'task_complete',turn_id:'fixture' }}) + '\n';
  for (let n=0; n<dirs; n++) fs.mkdirSync(path.join(root, String(n)));
  for (let n=0; n<count; n++) {
    const id = '01900000-0000-4000-8000-' + String(n).padStart(12, '0');
    const key = 'codex:' + id;
    const activityPath = path.join(root, String(n % dirs), 'rollout-demo-' + id + '.jsonl');
    fs.writeFileSync(activityPath,line);
    rows.set(key,{ key,id,provider:'codex',activityPath,updatedAt:Date.parse(timestamp) });
  }
  const maps = new Map([['codex', rows]]);
  await monitor.sync(maps, []);
  if (monitor.events.size !== count) throw Error('fixture was not fully inspected');
  const warm = [], idle = [];
  for (let i=0;i<9;i++) {
    const before = performance.now();
    await monitor.sync(maps, []);
    warm.push(performance.now() - before);
  }
  for (let i=0;i<100;i++) monitor.check();
  for (let i=0;i<9;i++) {
    const before = performance.now();
    for (let j=0;j<400;j++) monitor.check();
    idle.push((performance.now()-before)*1000/400);
  }
  const retained = () => {
    if (!global.gc) return;
    global.gc();
    return Math.round(process.memoryUsage().heapUsed/1024);
  };
  const activeKiB = retained();
  await monitor.sync(new Map(), []);
  const releasedKiB = retained();
  console.log(JSON.stringify({sessions:count,dirs,warmSyncMs:median(warm),idleCheckUs:median(idle),
    heapBeforeUnloadKiB:activeKiB,heapAfterUnloadKiB:releasedKiB,
    eventsAfterUnload:monitor.events.size,mtimesAfterUnload:monitor.mtimes.size}));
}
run().finally(()=>{ monitor.dispose(); fs.rmSync(root,{recursive:true,force:true}); });
