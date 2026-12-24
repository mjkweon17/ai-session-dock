'use strict';
// node test/bench-webview.cjs [extension-root] [full|delta]
// Each sample covers synchronous message/input handling through forced layout.
// Excludes message construction, IPC, painting and test assertions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const mediaPath = path.join(root, 'media');
const { page } = require(path.join(root, 'src/page'));
const origin = 'https://sessions.test';
const source = fs.readFileSync(path.join(mediaPath, 'ui.js'), 'utf8');
const mode = process.argv[3] || (/['"]activity['"]/.test(source) ? 'delta' : 'full');
assert.ok(['delta','full'].includes(mode));

async function benchmark(browser) {
  const p = await browser.newPage({viewport:{width:340,height:710}, locale:'ko-KR', timezoneId:'Asia/Seoul'});
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.route('**/*', route => {
    const url = route.request().url();
    if (url === origin + '/') {
      const body = page({mediaPath, language:'ko', cspSource:origin, url:file=>origin+'/'+file});
      return route.fulfill({ contentType:'text/html', body });
    }
    const file = url.slice(origin.length + 1);
    if (['ui.js','ui.css','i18n.js','search-title.js','usage.js','mcp.js'].includes(file)) return route.fulfill({path:path.join(mediaPath,file)});
    return route.abort();
  });
  await p.addInitScript(() => {
    window.acquireVsCodeApi = () => ({getState(){}, setState(){}, postMessage(){}});
  });
  await p.goto(origin);
  assert.deepEqual(errors,[]);
  const stats = await p.evaluate(async mode => {
    const base = new Date().setHours(12,0,0,0);
    const items = Array.from({length:952}, (_,i) => ({
      key:'key'+i, provider:i%2?'claude':'codex', title:'검색 '+i+' 작업 기록 검토',
      updatedAt:base-86400000*([9,0,0,0,1,1,4,10][i] ?? 31+i)-i*1000,
      pinned:i===0, folder:'demo'
    }));
    const byKey = new Map(items.map(it=>[it.key,it]));
    const full = () => structuredClone({ type:'sessions', scope:'workspace', items, loading:[], problems:[],
      noFolder:false, tabs:[['key1','active'],['key2','open']] });
    const send = data => window.dispatchEvent(new MessageEvent('message',{data}));
    const groups = document.querySelector('#groups');
    const search = document.querySelector('#search');
    const rows = () => [...groups.querySelectorAll('.row')];
    const check = (test, reason) => { if (!test) throw new Error(reason); };
    const layout = () => groups.getBoundingClientRect().height;
    send(full());
    layout();
    await document.fonts.ready;
    check(rows().length === 68, 'Expected 68 paged rows');
    const observer = new MutationObserver(()=>{});
    observer.observe(groups,{childList:true,subtree:true});
    const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
    function measure(prepare, count, warmup) {
      const times=[], inserted=[], created=[];
      for (let i=0; i<warmup+count; i++) {
        const previous = new Set(rows());
        const {act, verify} = prepare(i);
        layout();
        observer.takeRecords();
        const start = performance.now();
        act();
        layout();
        const elapsed = performance.now()-start;
        const mutations = observer.takeRecords();
        const after = rows();
        verify(after);
        if (i<warmup) continue;
        let additions = 0;
        for (const record of mutations) for (const node of record.addedNodes) {
          if (node.nodeType!==1) continue;
          additions += Number(node.matches('.row')) + node.querySelectorAll('.row').length;
        }
        inserted.push(additions);
        created.push(after.filter(node=>!previous.has(node)).length);
        times.push(elapsed);
      }
      return { samples:count, medianMs:+median(times).toFixed(2), p95Ms:+times[Math.ceil(count*0.95)-1].toFixed(2),
        medianRowInsertions:median(inserted), medianNewRows:median(created) };
    }
    function update(move) {
      return i => {
        const item = byKey.get(!move || i%2 ? 'key1' : 'key2');
        const activity = item.activity==='running' ? 'unread' : 'running';
        const change = {key:item.key, activity, updatedAt:move ? base+(i+1)*60000 : item.updatedAt};
        Object.assign(item,change);
        if (move) items.sort((a,b)=>Number(b.pinned)-Number(a.pinned) || b.updatedAt-a.updatedAt);
        const message = mode==='delta' ? {type:'activity',changes:[change]} : full();
        return {
          act:()=>send(message),
          verify:after=>{
            check(after[1]?.dataset.key === change.key, 'Top row did not move as expected');
            check(after[1].querySelector('.status')?.classList.contains(activity),'Wrong activity state');
            check(after.length===68,'Unexpected page size');
          }
        };
      };
    }
    const measureRefresh = (rowCount, count) => measure(() => {
      const message = full();
      return {
        act:()=>send(message),
        verify:after=>{
          check(after.length===rowCount && after[1].dataset.key===items[1].key,'Unexpected snapshot rows');
          check(groups.querySelector('[data-key=key1]').dataset.tab==='active' && groups.querySelector('[data-key=key2]').dataset.tab==='open','Stale tab status');
        }
      };
    },count,5);
    const refresh = measureRefresh(68,41);
    const status = measure(update(false),41,10);
    const reorder = measure(update(true),41,10);
    const queries=['검','검색','검색 2','검색 25','검색 251',''];
    const input = measure(i=>{
      search.value=queries[i%queries.length];
      return {
        act:()=>search.dispatchEvent(new Event('input',{bubbles:true})),
        verify:after=>{
          const expected=items.filter(item=>item.title.includes(search.value));
          check(after.length>0 && after[0].dataset.key===expected[0].key,'Invalid search result');
          check(after.every(row=>row.querySelector('.title').textContent.includes(search.value)),'Stale match');
          check(after.length===[68,68,61,11,1,68][i%queries.length],'Wrong search count');
        }
      };
    },60,12);
    while (rows().length < items.length) {
      const before = rows().length;
      groups.querySelector('.load-more').click();
      check(rows().length > before,'More failed to show additional sessions');
    }
    search.focus();
    const expanded = measureRefresh(items.length,21);
    observer.disconnect();
    return {mode, sessions:items.length, refresh, status, reorder, input, expanded};
  },mode);
  assert.deepEqual(errors,[]);
  // After DOM churn, measure the surviving browser JS heap independently of timings.
  const cdp = await p.context().newCDPSession(p);
  const heapKiB = async () => {
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await cdp.send('HeapProfiler.collectGarbage');
    return Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize / 1024);
  };
  stats.expandedJsKiB = await heapKiB();
  await p.evaluate(() => {
    const search = document.querySelector('#search');
    search.value = '검색 251';
    search.dispatchEvent(new Event('input', {bubbles:true}));
    search.value = '';
    search.dispatchEvent(new Event('input', {bubbles:true}));
  });
  assert.equal(await p.locator('.row').count(),68);
  stats.postGcJsKiB = await heapKiB();
  await cdp.detach();
  console.log(JSON.stringify(stats,null,2));
}

(async()=>{
  const browser = await chromium.launch({headless:true, executablePath:process.env.PLAYWRIGHT_CHROME});
  try { await benchmark(browser); } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
