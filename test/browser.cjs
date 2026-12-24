'use strict';
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const { page: make } = require('../src/page');
const origin = 'https://sessions.test', mediaPath = path.join(__dirname, '..', 'media');
const css = '--vscode-font-family:"Malgun Gothic", sans-serif;--vscode-font-size:13px;--vscode-button-background:#2677aa;--vscode-button-foreground:#fff;--vscode-focusBorder:#268bd2;--vscode-button-hoverBackground:#2470a2;--vscode-input-placeholderForeground:#77868b;--vscode-list-activeSelectionBackground:#2677aa;--vscode-list-activeSelectionForeground:white;';
const light = '--vscode-sideBar-background:#eee8d5;--vscode-foreground:#485a62;--vscode-input-background:#fdf6e3;--vscode-descriptionForeground:#63747b;--vscode-dropdown-background:#fdf6e3;--vscode-menu-background:#fdf6e3;--vscode-textLink-foreground:#27739d;';
const dark = '--vscode-sideBar-background:#181818;--vscode-foreground:#e0e0e0;--vscode-input-background:#333;--vscode-descriptionForeground:#aaa;--vscode-dropdown-background:#333;--vscode-menu-background:#282828;';
const directory = process.env.AI_SESSION_DOCK_IMAGES;
const snapshot = (p, file) => directory && p.screenshot({path:path.join(directory, file + '.png')});

async function testPage(browser, timezoneId, language = 'ko') {
  const p = await browser.newPage({ deviceScaleFactor:1.5, viewport: { width: 340, height: 710 }, locale: 'ko-KR', timezoneId });
  const errors = [];
  p.setDefaultTimeout(15000);
  p.on('pageerror', e=>errors.push(e.message));
  p.on('console', message=>{if(message.type()==='error')errors.push(message.text());});
  await p.route('**/*', route=>{
    const url = route.request().url();
    if (url === origin + '/') {
      const html = make({ mediaPath, language, cspSource:origin, url:file=>origin+'/'+file, codex:process.env.CODEX_EXT, claude:process.env.CLAUDE_EXT });
      return route.fulfill({contentType:'text/html', body: html.replace('<body>', '<body class="vscode-light">')
        .replace('</style>', 'body{'+css+'}body.vscode-light{'+light+'}body.vscode-dark{'+dark+'}</style>')});
    }
    const filename = url.slice(origin.length+1);
    if (['ui.js','ui.css','usage.js','mcp.js','search-title.js','i18n.js'].includes(filename)) return route.fulfill({path:path.join(mediaPath,filename)});
    return route.abort();
  });
  await p.addInitScript(()=>{
    window.messages=[];
    window.acquireVsCodeApi=()=>({
      postMessage: msg => window.messages.push(msg),
      getState:()=>JSON.parse(sessionStorage.getItem('prefs') || 'null'),
      setState:state=>{window.prefs=state;sessionStorage.setItem('prefs',JSON.stringify(state));}
    });
  });
  return {p, errors};
}

async function run(browser) {
  const {p, errors} = await testPage(browser,'Asia/Seoul');
  await p.goto(origin);
  assert.deepEqual(errors,[]);
  const last = () => p.evaluate(()=>window.messages.at(-1));
  assert.equal((await last()).action,'ready');
  await p.evaluate(()=>{
    const names=['검색 필터와 키보드 동작 정리','배포 전 확인할 항목','PROJ-245 검색 결과 정렬 기준','웹 접근성 테스트 보완','세션 탭에서 제목 바꾸기','다크 테마의 아이콘 색상 조정','월간 보고서 템플릿 개선','이전 대화 불러오기','테스트 결과 정리','<img src=x onerror=alert(1)>'];
    const now = new Date();
    now.setHours(16,22);
    const items=Array.from({length:952},(_,i)=>({
      key:'key'+i, provider:i%2===1?'claude':'codex',
      title:names[i] || (i===951?'LAST-952 마지막 항목':'샘플 제목을 아주 길게 입력해서 잘리는 영역을 확인하는 테스트입니다. '+i),
      updatedAt: Number(now) - [9,0,0,0,1,1,4,10][i]*86400000 - 900000*i || Number(now)-86400000*(i+31),
      activity:i===1?'running':i===2?'unread':undefined, pinned:i===0, folder: i===2?'frontend-app':'demo'
    }));
    window.sessions={type:'sessions',scope:'workspace',items,loading:[],problems:[],noFolder:false,
      tabs:[['key1','active'],['key2','open']]};
    window.updateTabs=tabs=>{
      window.sessions.tabs=tabs;
      window.dispatchEvent(new MessageEvent('message',{data:{type:'tabs',tabs}}));
    };
    window.updateActivity=changes=>{
      window.dispatchEvent(new MessageEvent('message',{data:{type:'activity',changes}}));
    };
    window.send=()=>window.dispatchEvent(new MessageEvent('message',{data:window.sessions}));
    window.send();
    window.connections={type:'mcp',folders:['demo'],index:0,expanded:false,pending:[],values:{},ttl:300000};
    window.showMcp=()=>window.dispatchEvent(new MessageEvent('message',{data:structuredClone(window.connections)}));
    window.showMcp();
  });
  assert.equal(await p.locator('#mcp-details').isVisible(),false);
  assert.equal(await p.evaluate(()=>messages.some(m=>m.action.startsWith('mcp'))),false);
  const counts = p.locator('nav button span');
  assert.deepEqual(await counts.allTextContents(),['952','476','476']);
  assert.equal(await p.locator('.row').count(),68);
  await checkSnapshotRefresh(p);
  assert.equal(await p.locator('img').count(),0);
  assert.equal(await p.locator('.group').count(),6);
  assert.equal(await p.locator('.running').textContent(),'작업 중');
  assert.equal(await p.locator('.unread').textContent(),'완료');
  assert.match(await p.locator('.open').nth(2).getAttribute('aria-label'), /미확인/);
  const barWidths=()=>p.locator('.row').evaluateAll(rows=>rows.slice(1,4).map(row=>{
    const bar=getComputedStyle(row,'::before');
    return bar.content==='none' ? null : bar.width;
  }));
  assert.deepEqual(await barWidths(),['3px','2px',null]);
  assert.equal(await p.locator('.open').nth(1).getAttribute('aria-description'),'현재 탭');
  assert.match(await p.locator('.open').nth(2).getAttribute('title'), /열린 탭$/);
  const state = value => p.locator('#states [data-state="'+value+'"]');
  const stateCounts = () => p.locator('#states button span').allTextContents();
  const visibleKeys = () => p.locator('.row:visible').evaluateAll(rows=>rows.map(row=>row.dataset.key));
  assert.deepEqual(await stateCounts(),['2','1','1']);
  // A pending question is still in progress, even when only open tabs are shown.
  await p.evaluate(()=>updateActivity([{key:'key2',updatedAt:sessions.items[2].updatedAt,activity:'waiting'}]));
  const waiting = p.locator('[data-key=key2] .waiting');
  assert.equal(await waiting.textContent(),'답변 필요');
  assert.match(await p.locator('[data-key=key2] .open').getAttribute('aria-label'),/답변 필요/);
  assert.deepEqual(await stateCounts(),['2','2','0']);
  await state('running').click();
  await state('open').click();
  assert.deepEqual(await visibleKeys(),['key1','key2']);
  await p.mouse.move(0,0);
  if (directory) {
    const end=await p.locator('.row').last().boundingBox();
    await p.screenshot({path:path.join(directory,'waiting.png'),clip:{x:0,y:0,width:340,height:end.y+end.height+9}});
  }
  await p.evaluate(()=>updateActivity([
    {key:'key1',updatedAt:sessions.items[1].updatedAt,activity:'waiting'},
    {key:'key2',updatedAt:sessions.items[2].updatedAt,activity:'running'}
  ]));
  assert.equal(await p.locator('[data-key=key1] .waiting').textContent(),'답변 필요');
  assert.equal(await p.locator('[data-key=key2] .running').textContent(),'작업 중');
  assert.deepEqual(await stateCounts(),['2','2','0']);
  await p.evaluate(()=>send());
  assert.deepEqual(await visibleKeys(),['key1']);
  await state('open').click();
  await state('running').click();
  await p.locator('.group').nth(1).click();
  await state('open').click();
  assert.deepEqual(await visibleKeys(),['key1','key2']);
  assert.deepEqual(await counts.allTextContents(),['2','1','1']);
  assert.equal(await state('open').getAttribute('aria-pressed'),'true');
  await p.mouse.move(0,0);
  if(directory) {
    const r=await p.locator('.row').last().boundingBox();
    await p.screenshot({path:path.join(directory,'status-filters.png'),clip:{x:0,y:0,width:340,height:r.y+r.height+9}});
  }
  await p.locator('[data-key=key1] .open').focus();
  await p.evaluate(()=>updateTabs([['key2','active'],['key951','open']]));
  assert.deepEqual(await visibleKeys(),['key2','key951']);
  assert.equal(await p.locator('[data-key=key2] .open:focus').count(),1);
  await p.keyboard.press('ArrowDown');
  assert.equal(await p.locator('[data-key=key951] .open:focus').count(),1);
  await p.evaluate(()=>updateTabs([]));
  assert.equal(await p.locator('#states [data-state=open]:focus').count(),1);
  assert.equal(await p.locator('#empty p').textContent(),'열린 탭이 없습니다.');
  assert.deepEqual(await stateCounts(),['0','0','0']);
  await p.evaluate(()=>updateTabs([['key1','active'],['key2','open']]));
  await state('open').click();
  assert.equal(await p.locator('.row').nth(1).isVisible(),false);
  await p.locator('.group').nth(1).click();
  await state('running').click();
  assert.deepEqual(await visibleKeys(),['key1']);
  assert.equal(await p.locator('#states [aria-pressed=true]').count(),1);
  await p.evaluate(()=>updateActivity([
    {key:'key1',updatedAt:sessions.items[1].updatedAt,activity:'unread'},
    {key:'key951',updatedAt:sessions.items[1].updatedAt+5000,activity:'running'},
    {key:'missing',updatedAt:1,activity:'running'}
  ]));
  assert.deepEqual(await visibleKeys(),['key951']);
  assert.deepEqual(await stateCounts(),['2','1','2']);
  await state('unread').click();
  assert.deepEqual(await visibleKeys(),['key1','key2']);
  assert.equal((await last()).action,'ready');
  await p.locator('nav [data-provider=codex]').click();
  assert.deepEqual(await visibleKeys(),['key2']);
  assert.deepEqual(await stateCounts(),['1','0','1']);
  await p.locator('#search').fill('PrOj-245');
  await p.evaluate(()=>updateActivity([{key:'key2',activity:null,updatedAt:sessions.items[2].updatedAt}]));
  assert.equal(await p.locator('#empty button').textContent(),'상태 필터 해제');
  assert.deepEqual(await stateCounts(),['1','0','0']);
  await p.locator('#empty button').click();
  assert.equal(await p.locator('#search').inputValue(),'PrOj-245');
  assert.equal(await p.locator('nav [data-provider=codex]').getAttribute('aria-pressed'),'true');
  assert.deepEqual(await visibleKeys(),['key2']);
  await p.locator('#clear').click();
  await p.locator('nav [data-provider=all]').click();
  await p.evaluate(()=>window.send());
  assert.deepEqual(await stateCounts(),['2','1','1']);
  await state('unread').focus();
  await p.keyboard.press('Enter');
  assert.deepEqual(await visibleKeys(),['key2']);
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('.row').count(),68);
  assert.equal(await p.locator('#states [aria-pressed=true]').count(),0);
  await p.mouse.move(0,0);
  if(directory){
    const top=await p.locator('.group').nth(1).boundingBox();
    const bottom=await p.locator('.row').nth(3).boundingBox();
    await p.screenshot({path:path.join(directory,'open-tabs.png'), clip:{
      x:0,y:top.y,width:340,height:bottom.y+bottom.height-top.y+5
    }});
  }
  const rect=await p.locator('.title').nth(1).boundingBox();
  await p.evaluate(()=>updateTabs([['key2','active']]));
  assert.deepEqual(await barWidths(),[null,'3px',null]);
  assert.deepEqual(await p.locator('.title').nth(1).boundingBox(),rect);
  assert.equal(await p.locator('.open').nth(1).getAttribute('aria-description'),null);
  assert.equal(await p.locator('.unread').textContent(),'완료');
  assert.equal(await p.locator('.running').textContent(),'작업 중');
  assert.equal((await last()).action,'ready');
  await snapshot(p,'light');
  await checkSessionUX(p,{state,stateCounts,counts,visibleKeys,last});
  await p.locator('#new').click();
  assert.equal((await last()).action,'new');
  await p.locator('nav button[data-provider="claude"]').click();
  assert.equal(await p.locator('.row.codex').count(),0);
  await p.locator('nav button[data-provider="all"]').click();
  await p.keyboard.press('ControlOrMeta+f');
  await p.keyboard.type('proj-245');
  assert.equal(await p.locator('.row').count(),1);
  assert.equal(await p.locator('.row').getAttribute('data-tab'),'active');
  await p.evaluate(()=>updateTabs([['key1','active'],['key2','open']]));
  assert.equal(await p.locator('.row').getAttribute('data-tab'),'open');
  assert.equal(await p.locator('#search').inputValue(),'proj-245');
  await p.keyboard.press('ArrowDown');
  await p.keyboard.press('F2');
  assert.deepEqual(await last(), {action:'rename',key:'key2'});
  await p.locator('.open').click();
  assert.deepEqual(await last(), {action:'open',key:'key2'});
  await p.locator('.open').click({modifiers:['ControlOrMeta']});
  assert.deepEqual(await last(), {action:'beside',key:'key2'});
  await p.locator('#search').fill('last-952');
  assert.equal(await p.locator('.row').count(),1);
  await p.locator('#search').fill('nothing matches');
  await p.locator('#empty button').click();
  await p.locator('.group').first().click();
  assert.equal(await p.locator('.row').first().isVisible(),false);
  await p.locator('.group').first().click();
  await p.locator('.row').nth(1).hover();
  await p.locator('.edit').nth(1).click();
  assert.deepEqual(await last(), {action:'rename',key:'key1'});
  await p.locator('.row').nth(1).click({button:'right'});
  assert.equal(await p.locator('#menu').isVisible(),true);
  await p.evaluate(()=>{
    const first = document.querySelector('[data-key=key1]');
    updateActivity([{key:'key2',activity:'running',updatedAt:sessions.items[1].updatedAt+3000}]);
    if(document.querySelector('[data-key=key1]')!==first) throw Error('Recreated unrelated row');
  });
  assert.deepEqual((await visibleKeys()).slice(0,3),['key0','key1','key2']);
  assert.deepEqual(await stateCounts(),['2','2','0']);
  assert.equal(await p.locator('#menu').isVisible(),true);
  await p.evaluate(()=>window.send());
  await p.evaluate(()=>updateTabs([]));
  assert.equal(await p.locator('.row[data-tab]').count(),0);
  assert.equal(await p.locator('#menu').isVisible(),true);
  assert.equal(await p.locator('[data-command=pin]').textContent(),'즐겨찾기 추가');
  await p.locator('[data-command=pin]').click();
  assert.deepEqual(await last(), {action:'pin',key:'key1'});
  await p.locator('#scope').selectOption('all');
  assert.deepEqual(await last(), {action:'scope',scope:'all'});
  await p.evaluate(()=>{window.sessions.scope='all';window.send();document.body.className='vscode-dark';});
  await p.evaluate(()=>updateTabs([['key2','open'],['key1','active']]));
  assert.deepEqual(await barWidths(),['3px','2px',null]);
  await p.locator('.open').nth(3).hover();
  await p.locator('.row-tools .more').nth(3).click();
  const pencil = await p.locator('.edit').nth(3).boundingBox();
  const title = await p.locator('.title').nth(3).boundingBox();
  assert.ok(title.x + title.width <= pencil.x);
  await snapshot(p,'dark');
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('#menu').isVisible(),false);
  await p.evaluate(()=>updateActivity([{key:'key6',updatedAt:sessions.items[6].updatedAt,activity:'waiting'}]));
  for (const width of [275,225,180]) {
    await p.setViewportSize({width,height:660});
    assert.ok(await p.locator('#states').evaluate(el=>el.scrollWidth<=el.clientWidth));
    const target = p.locator('[data-key=key6]');
    // The context menu intentionally closes on resize and scroll. Wait for
    // the new viewport and target position to settle before opening it.
    await target.scrollIntoViewIfNeeded();
    await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    const badge = await target.locator('.waiting').boundingBox();
    assert.ok(badge && badge.x >= 0 && badge.x + badge.width <= width);
    await target.click({button:'right'});
    const bounds = await p.locator('#menu').boundingBox();
    assert.ok(bounds && bounds.x>=0 && bounds.y>=0 && bounds.x+bounds.width<=width && bounds.y+bounds.height<=660);
    assert.equal(await p.evaluate(()=>document.body.scrollWidth<=innerWidth && document.querySelector('main').scrollWidth<=innerWidth),true);
    await p.keyboard.press('Escape');
    if(width===225) await snapshot(p,'narrow');
  }
  await p.evaluate(()=>{delete window.sessions.items[2].activity;window.send();});
  assert.equal(await p.locator('.unread').count(),0);
  assert.equal(await p.locator('.running').count(),1);
  const more = p.locator('button.load-more');
  await more.click();
  assert.equal(await p.locator('.row').count(),128);
  const scroll=await p.locator('main').evaluate(el=>el.scrollTop);
  assert.ok(scroll>0);
  await p.evaluate(()=>updateTabs([['key1','open'],['key2','active']]));
  assert.equal(await p.locator('main').evaluate(el=>el.scrollTop),scroll);
  await p.locator('.row .open').last().focus();
  await p.keyboard.press('ArrowDown');
  assert.equal(await p.locator('[data-key=key128] .open:focus').count(),1);
  await p.keyboard.press('ArrowUp');
  assert.equal(await p.locator('[data-key=key127] .open:focus').count(),1);
  await p.setViewportSize({width:358,height:660});
  await p.mouse.move(0,0);
  await p.evaluate(()=>{
    document.body.className='vscode-light';
    document.querySelector('main').scrollTop=0;
    const now=Date.parse('2026-12-24T14:20:00+09:00');
    Date.now=()=>now;
    const windowRow=(minutes,remaining,hours)=>({minutes,remaining,reset:now+hours*3600000});
    window.usage={ type:'usage',view:{expanded:true,relative:false},pending:[],values:{
      codex:{ email:'dev@example.com',checkedAt:now,windows:[windowRow(300,72,10/3),windowRow(10080,54,272/3)] },
      claude:{ email:'team@example.com',checkedAt:now,windows:[windowRow(300,38,5/6),windowRow(10080,81,155/3)] }
    }};
    window.quota=()=>window.dispatchEvent(new MessageEvent('message',{data:window.usage}));
    window.quota();
  });
  assert.ok(await p.locator('#usage-details').isVisible());
  assert.deepEqual(await p.locator('.percent').allTextContents(),['72%','54%','38%','81%']);
  assert.deepEqual(await p.locator('.email').allTextContents(),['dev@example.com','team@example.com']);
  assert.equal(await p.locator('.usage-window time').first().textContent(),'오늘 17:40');
  assert.equal(await p.locator('#usage-clock span').textContent(),'초기화 (KST)');
  assert.equal(await p.locator('.usage-window time').nth(1).textContent(),'12/28 (월) 09:00');
  await checkModelUsage(p);
  const usageY=await p.locator('#usage').boundingBox();
  await snapshot(p,'usage-expanded');
  await p.evaluate(()=>document.querySelector('main').scrollTop=250);
  assert.deepEqual(await p.locator('#usage').boundingBox(),usageY);
  await p.locator('#usage-clock').click();
  assert.deepEqual(await last(),{action:'usageView',expanded:true,relative:true});
  assert.equal(await p.locator('.usage-window time').first().textContent(),'3시간 20분');
  await p.locator('#usage-clock').click();
  await p.locator('#usage-refresh').click();
  assert.equal((await last()).action,'usageRefresh');
  await p.evaluate(()=>document.querySelector('main').scrollTop=0);
  await p.locator('#usage-toggle').click();
  assert.deepEqual(await last(),{action:'usageView',expanded:false,relative:false});
  assert.equal(await p.locator('#usage-toggle strong').textContent(),'5시간 잔여');
  assert.equal(await p.locator('.email').count(),0);
  assert.deepEqual(await p.locator('.brief b').allTextContents(),['72%','38%']);
  await p.mouse.move(0,0);
  await snapshot(p,'usage-collapsed');
  await p.locator('#mcp-toggle').click();
  assert.deepEqual(await last(),{action:'mcpView',expanded:true});
  await p.evaluate(()=>{
    connections.expanded=true;
    connections.pending=['claude','codex'];
    showMcp();
  });
  assert.ok(await p.locator('#mcp-refresh').isDisabled());
  assert.equal(await p.locator('#mcp-time').textContent(),'확인 중…');
  await p.evaluate(()=>{
    window.example=name=>({name,state:'connected',tools:['get_item','list_items']});
    const common=['demo-issues','demo-chat','demo-docs'].map(example);
    connections.values.codex={servers:[...common,example('demo-ui')],checkedAt:Date.now()};
    connections.pending=['claude'];
    showMcp();
  });
  assert.equal(await p.locator('.mcp-checking').count(),4);
  assert.equal(await p.locator('.mcp-absent').count(),0);
  await p.evaluate(()=>{
    connections.values.claude={checkedAt:Date.now(),servers:[example('demo-issues'),example('demo-chat'),{name:'demo-docs',state:'auth',tools:null}]};
    connections.pending=[];
    showMcp();
  });
  assert.deepEqual(await p.locator('.mcp-brief b').allTextContents(),['4/4','2/3']);
  assert.equal(await p.locator('.mcp-absent').count(),1);
  assert.equal(await p.locator('.mcp-server').first().getAttribute('data-server'),'demo-docs');
  await p.locator('[data-server=demo-docs]').click();
  assert.ok(await p.locator('.mcp-advice').isVisible());
  await p.mouse.move(0,0);
  await snapshot(p,'mcp-panel');
  await p.locator('.mcp-tools summary').first().click();
  await p.locator('.mcp-tools li').first().waitFor({state:'attached',timeout:1500});
  assert.deepEqual(await p.locator('.mcp-tools li').allTextContents(),['get_item','list_items']);
  await p.locator('[data-server=demo-issues]').click();
  assert.equal(await p.locator('.mcp-detail').count(),1);
  assert.equal(await p.locator('.mcp-tools').count(),2);
  assert.equal(await p.locator('.mcp-tools li').count(),0);
  await p.locator('#usage-toggle').click();
  assert.equal(await p.locator('#mcp-details').isVisible(),false);
  assert.equal(await p.locator('#usage-details').isVisible(),true);
  await p.evaluate(()=>{showMcp();connections.expanded=false;showMcp();});
  assert.equal(await p.locator('#usage-details').isVisible(),true);
  assert.equal(await p.locator('#mcp-details').isVisible(),false);
  assert.deepEqual(await p.locator('.mcp-brief b').allTextContents(),['4/4','2/3']);
  await p.mouse.move(0,0);
  await snapshot(p,'mcp-summary');
  if (directory) {
    await p.locator('#usage-toggle').click();
    await p.evaluate(()=>updateActivity([{key:'key2',activity:'unread',updatedAt:sessions.items[2].updatedAt}]));
    await p.mouse.move(0,0);
    await snapshot(p,'sidebar');
    await p.evaluate(()=>send());
    await p.locator('#usage-toggle').click();
  }
  await p.locator('#mcp-refresh').click();
  assert.deepEqual(await last(),{action:'mcpRefresh'});
  assert.equal(await p.locator('#usage-details').isVisible(),false);
  await p.evaluate(()=>{
    connections.expanded=true;
    connections.values.claude={checkedAt:Date.now(),unavailable:true};
    connections.folders=['demo','frontend'];
    showMcp();
  });
  assert.equal(await p.locator('.mcp-absent').count(),0);
  assert.equal(await p.locator('.mcp-offline').count(),4);
  assert.match(await p.locator('#mcp-notice').textContent(), /Claude Code/);
  await p.locator('#mcp-folders').selectOption('1');
  assert.deepEqual(await last(),{action:'mcpFolder',index:1});
  await p.evaluate(()=>{
    connections.index=1;
    connections.values.claude={checkedAt:Date.now(),servers:[]};
    connections.values.codex={checkedAt:Date.now()-301000,servers:[
      {name:'very-long-project-name-'.repeat(4),state:'failed'}, {name:'disabled',state:'disabled'},
      {name:'unknown',state:'unknown'}, {name:'pending',state:'pending'}, {name:'auth',state:'auth'}
    ]};
    document.body.className='vscode-dark';
    showMcp();
  });
  assert.match(await p.locator('#mcp-time').textContent(),/갱신 필요/);
  assert.deepEqual(await p.locator('.mcp-brief b').allTextContents(),['0/5','없음']);
  await p.locator('.mcp-failed').click();
  await p.mouse.move(0,0);
  await snapshot(p,'mcp-dark');
  for (const [width,height] of [[340,610],[275,420],[260,340],[225,610],[180,400]]) {
    await p.setViewportSize({width,height});
    for (const sel of ['#mcp','#mcp-details','#mcp-list']) {
      assert.ok(await p.locator(sel).evaluate(el=>el.scrollWidth<=el.clientWidth+1),sel+' overflow '+width);
    }
    assert.ok(await p.locator('main').evaluate(el=>el.clientHeight>=60),'mcp covers list '+width);
    if(width===225)await snapshot(p,'mcp-narrow');
  }
  await p.setViewportSize({width:358,height:660});
  await p.evaluate(()=>{
    connections.values.codex={checkedAt:Date.now(),servers:[]};
    document.body.className='vscode-light';
    showMcp();
  });
  assert.match(await p.locator('#mcp-notice').textContent(),/없습니다/);
  await p.locator('#mcp-toggle').click();
  assert.deepEqual(await last(),{action:'mcpView',expanded:false});
  assert.equal(await p.locator('.mcp-server').count(),0);
  assert.ok(!JSON.stringify(await p.evaluate(()=>window.prefs)).includes('demo-docs'));
  await p.evaluate(()=>{usage.values.codex.windows.shift();quota();});
  assert.equal(await p.locator('#usage-toggle strong').textContent(),'잔여');
  assert.match(await p.locator('.brief.codex').textContent(),/주간54%/);
  assert.match(await p.locator('.brief.claude').textContent(),/5시간38%/);
  for(const width of [360,290,245,225,180]){
    await p.setViewportSize({width,height:520});
    assert.ok(await p.locator('#usage').evaluate(el=>el.scrollWidth<=el.clientWidth),'summary overflow '+width);
  }
  await p.evaluate(()=>{usage.values.claude.windows.shift();quota();});
  assert.equal(await p.locator('#usage-toggle strong').textContent(),'주간 잔여');
  await p.locator('#usage-toggle').click();
  await p.evaluate(()=>{document.body.className='vscode-dark';document.querySelector('main').scrollTop=0;});
  await p.setViewportSize({width:336,height:610});
  await snapshot(p,'usage-weekly');
  await p.evaluate(()=>{
    usage.values.codex.email='a-very-long-organization-name-for-a-responsive-test@example.com';
    usage.values.claude={email:null,reason:'unavailable',checkedAt:Date.now(),windows:[]};
    quota();
  });
  assert.equal(await p.locator('.usage-problem').textContent(),'한도 조회 불가');
  assert.equal(await p.locator('.percent').textContent(),'54%');
  for(const [width,height] of [[300,495],[260,340],[225,610],[180,400]]){
    await p.setViewportSize({width,height});
    assert.ok(await p.locator('#usage-details').evaluate(el=>el.scrollWidth<=el.clientWidth),'details overflow '+width);
    assert.ok(await p.locator('main').evaluate(el=>el.clientHeight>=60),'list hidden '+height);
  }
  await p.evaluate(()=>{
    const row=usage.values.codex.windows[0];
    row.reset=Date.now()-2000;
    quota();
  });
  assert.equal(await p.locator('.percent').textContent(),'—');
  assert.equal(await p.locator('.usage-window time').textContent(),'갱신 필요');
  assert.ok(!JSON.stringify(await p.evaluate(()=>window.prefs)).includes('@'));

  // Carry legacy filters and group state over when the webview is restored.
  await p.evaluate(()=>sessionStorage.setItem('prefs',JSON.stringify({stateFilter:'open',collapsed:['고정됨']})));
  await p.reload();
  assert.equal(await state('open').getAttribute('aria-pressed'),'true');
  await state('unread').click();
  await p.reload();
  assert.equal(await p.locator('#states [aria-pressed=true]').count(),2);
  await p.keyboard.press('Escape');
  assert.deepEqual(await p.evaluate(()=>prefs.collapsed),['favorites']);

  assert.deepEqual(errors,[]);
  console.log('Webview OK: MCP accordion, folder, stale and failure states, responsive layout, 952 mock sessions, tab markers, status, scroll, search context, keyboard, menus, favorites, deferred ordering, combined filters, quota and CSP.');
}

async function checkSnapshotRefresh(p) {
  const result = await p.evaluate(() => {
    const row = document.querySelector('[data-key=key2]');
    const observer = new MutationObserver(() => {});
    observer.observe(row,{attributes:true,childList:true,subtree:true,characterData:true});
    const refresh = changes => {
      const data = structuredClone(sessions);
      Object.assign(data.items[2], changes);
      window.dispatchEvent(new MessageEvent('message',{data}));
    };
    refresh({});
    const writes = observer.takeRecords().length;
    observer.disconnect();
    refresh({readOnly:true});
    const locked = row.querySelector('.edit').hidden;
    refresh({folder:'new-folder'});
    const folder = row.querySelector('.folder').textContent;
    refresh({title:'New title'});
    const title = row.querySelector('.title').textContent;
    refresh({activity:'waiting'});
    const waiting = row.querySelector('.waiting') !== null;
    refresh({updatedAt:0});
    const timestamp = row.querySelector('time').textContent;
    refresh({});
    const restored = row.isConnected && !row.querySelector('.edit').hidden &&
      row.querySelector('.title').textContent===sessions.items[2].title;
    return {writes,locked,folder,title,waiting,timestamp,restored};
  });
  assert.deepEqual(result,{writes:0,locked:true,folder:'new-folder',title:'New title',waiting:true,timestamp:'',restored:true});
}

async function checkModelUsage(p) {
  const rows = p.locator('.usage-account.claude .usage-window');
  const labels = () => rows.locator('span:first-child').allTextContents();
  const brief = p.locator('.brief.claude');
  const toggle = p.locator('#usage-toggle');
  await p.evaluate(()=>{
    window.originalQuota=structuredClone(usage.values.claude);
    usage.values.claude={email:'user@example.com',plan:'Ultra',checkedAt:Date.now(),windows:[
      {minutes:10080,remaining:70,reset:Date.now()+48*3600000},
      {minutes:10080,model:'Fable',remaining:40,reset:Date.now()+72*3600000}
    ]};
    quota();
  });
  assert.equal(await p.locator('.account .plan').textContent(),'Ultra');
  assert.deepEqual(await labels(),['주간 전체','주간 Fable']);
  assert.deepEqual(await rows.locator('.percent').allTextContents(),['70%','40%']);
  assert.deepEqual(await rows.locator('time').allTextContents(),['12/26 (토) 14:20','12/27 (일) 14:20']);
  assert.deepEqual(await rows.locator('.usage-track i').evaluateAll(els=>els.map(el=>el.style.width)),['70%','40%']);
  await p.mouse.move(0,0);
  await snapshot(p,'usage-models');
  if (directory) await p.locator('#usage').screenshot({path:path.join(directory,'fable-panel.png')});
  await p.locator('#usage-clock').click();
  assert.deepEqual(await rows.locator('time').allTextContents(),['2일 0시간','3일 0시간']);
  await p.locator('#usage-clock').click();
  await toggle.click();
  assert.equal(await brief.locator('b').textContent(),'70%');
  assert.match(await brief.getAttribute('title'),/주간 Fable 잔여 40%/);
  await p.evaluate(()=>{usage.values.claude.windows[0].remaining=null;quota();});
  assert.equal(await brief.locator('b').textContent(),'—');
  await toggle.click();
  await p.evaluate(()=>{
    usage.values.claude.windows[0].remaining=70;
    usage.values.claude.windows.unshift(originalQuota.windows[0]);
    usage.values.claude.email='a-very-long-account-for-a-narrow-sidebar@example.com';
    document.body.className='vscode-dark';
    quota();
  });
  assert.deepEqual(await labels(),['5시간','주간 전체','주간 Fable']);
  for(const width of [340,310,270,245,225,180]) {
    await p.setViewportSize({width,height:680});
    assert.ok(await p.locator('#usage-details').evaluate(el=>el.scrollWidth<=el.clientWidth),'usage overflow '+width);
    assert.ok(await rows.evaluateAll(els=>els.every(el=>el.scrollWidth<=el.clientWidth+1)),'row overflow '+width);
    assert.ok(await rows.locator('.percent').evaluateAll(els=>
      new Set(els.map(el=>el.getBoundingClientRect().right)).size===1),'unaligned percentages '+width);
    if (width===340 || width===245) await snapshot(p,'usage-models-'+width);
  }
  await p.setViewportSize({width:358,height:660});
  await p.evaluate(()=>{usage.values.claude=originalQuota;document.body.className='vscode-light';quota();});
  assert.equal(await p.locator('.account .plan').count(),0);
  assert.deepEqual(await labels(),['5시간','주간']);
}

async function checkSessionUX(p,{state,stateCounts,counts,visibleKeys,last}) {
  const search=p.locator('#search');
  const row=i=>p.locator('[data-key=key'+i+']');
  const statuses=p.locator('#states [aria-pressed=true]');
  const leaveList=async first=>{
    await p.mouse.move(0,0);
    await p.waitForFunction(key=>document.querySelectorAll('.row')[1]?.dataset.key===key,first,{timeout:1500});
  };
  // Use a separate snapshot, preserving the original tab and session fixture.
  const previousTabs=await p.evaluate(()=>sessions.tabs);
  const title=await p.evaluate(()=>{
    const data=structuredClone(sessions);
    data.tabs=[['key1','active'],['key2','open']];
    ['원인 분석','수정안 검토','회귀 테스트'].forEach((ending,i)=>{
      data.items[i+1].title='상품 목록 화면에서 상세 내역을 닫은 뒤 검색 조건 초기화 '+ending;
    });
    data.items[3].activity='unread';
    window.dispatchEvent(new MessageEvent('message',{data}));
    return data.items[2].title;
  });
  await search.fill('초기화');
  assert.deepEqual(await visibleKeys(),['key1','key2','key3']);
  assert.deepEqual(await p.locator('.title mark').allTextContents(),['초기화','초기화','초기화']);
  assert.match(await row(2).locator('.title').textContent(),/초기화 수정안/);
  assert.ok(await p.locator('.title mark').evaluateAll(marks=>marks.every(m=>{
    const a=m.getBoundingClientRect(), b=m.parentElement.getBoundingClientRect();
    return a.left>=b.left-1 && a.right<=b.right+1;
  })));
  await snapshot(p,'search-context');
  await p.setViewportSize({width:225,height:640});
  await row(2).hover();
  await p.waitForFunction(()=>{
    const mark=document.querySelector('[data-key=key2] mark');
    const r=mark.getBoundingClientRect(), b=mark.parentElement.getBoundingClientRect();
    return r.left>=b.left-1 && r.right<=b.right+1;
  });
  await p.mouse.move(0,0);
  await p.setViewportSize({width:340,height:710});
  await search.fill('수정안');
  assert.deepEqual(await p.locator('.title mark').allTextContents(),['수정안']);
  await search.fill('<img');
  assert.equal(await p.locator('img').count(),0);
  assert.equal(await p.locator('.title mark').textContent(),'<img');
  await search.fill('');
  assert.equal(await row(2).locator('.title').textContent(),title);
  assert.equal(await p.locator('.title mark').count(),0);

  await search.fill('초기화');
  assert.deepEqual(await stateCounts(),['2','1','2']);
  await state('open').click();
  assert.deepEqual(await stateCounts(),['2','1','1']);
  await state('running').click();
  assert.deepEqual(await visibleKeys(),['key1']);
  await state('unread').click();
  assert.equal(await statuses.count(),2);
  assert.deepEqual(await visibleKeys(),['key2']);
  assert.deepEqual(await counts.allTextContents(),['1','1','0']);
  await p.mouse.move(0,0);
  await snapshot(p,'combined-filters');
  await state('open').click();
  assert.deepEqual(await visibleKeys(),['key2','key3']);
  await state('open').click();
  await p.evaluate(()=>updateTabs([['key1','active'],['key3','open']]));
  assert.deepEqual(await visibleKeys(),['key3']);
  await p.evaluate(()=>updateActivity([{key:'key3',updatedAt:sessions.items[3].updatedAt,activity:'running'}]));
  assert.deepEqual(await visibleKeys(),[]);
  assert.deepEqual(await stateCounts(),['2','2','0']);
  await p.locator('#empty button').click();
  assert.equal(await statuses.count(),0);
  assert.equal(await search.inputValue(),'초기화');
  assert.equal((await last()).action,'ready');

  // Composition commits are text input, not session launches.
  await search.focus();
  const start=await p.evaluate(()=>{
    const n=messages.length;
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));
    return n;
  });
  await p.keyboard.press('Enter');
  await search.focus();
  await p.keyboard.press('ArrowDown');
  assert.equal(await row(1).locator('.open:focus').count(),1);
  await p.keyboard.press('ArrowUp');
  assert.equal(await p.locator('#search:focus').count(),1);
  await p.keyboard.press('ArrowDown');
  await p.keyboard.press('ArrowDown');
  await p.keyboard.press('Enter');
  await p.keyboard.press('ControlOrMeta+Enter');
  assert.deepEqual(await p.evaluate(n=>messages.slice(n),start),[
    {action:'open',key:'key1'},{action:'open',key:'key2'},{action:'beside',key:'key2'}
  ]);
  await p.locator('#clear').click();
  await state('open').click();
  await state('running').click();
  await p.keyboard.press('Escape');
  assert.equal(await statuses.count(),0);
  await p.evaluate(()=>send());

  // Existing pins and the one-click star share the same host command.
  assert.match(await p.locator('.group').first().textContent(),/즐겨찾기/);
  const star=row(1).locator('.row-tools .pin');
  await row(1).hover();
  assert.equal(await star.getAttribute('title'),'즐겨찾기 추가');
  await snapshot(p,'favorites');
  await star.click();
  assert.deepEqual(await last(),{action:'pin',key:'key1'});
  await p.evaluate(()=>{sessions.items[1].pinned=true;send();});
  assert.equal(await p.locator('.entries').first().locator('[data-key=key1]').count(),1);
  assert.equal(await row(1).count(),1);
  await row(1).hover();
  assert.equal(await star.getAttribute('title'),'즐겨찾기 해제');
  await star.click();
  assert.deepEqual(await last(),{action:'pin',key:'key1'});
  await p.evaluate(()=>{sessions.items[1].pinned=false;send();});
  assert.equal(await p.locator('.entries').first().locator('[data-key=key1]').count(),0);

  // Keep the click target still, but show changed badges immediately.
  await row(1).hover();
  const bounds=await row(1).boundingBox();
  await p.evaluate(()=>updateActivity([{key:'key2',activity:'running',updatedAt:sessions.items[1].updatedAt+3000}]));
  assert.equal(await row(2).locator('.status').textContent(),'작업 중');
  assert.deepEqual(await row(1).boundingBox(),bounds);
  await leaveList('key2');
  await p.evaluate(()=>send());
  await row(1).hover();
  await p.evaluate(()=>{
    const data=structuredClone(sessions);
    data.items.splice(1,0,{...data.items[1],key:'arrival',updatedAt:data.items[1].updatedAt+5000});
    window.dispatchEvent(new MessageEvent('message',{data}));
  });
  assert.deepEqual(await row(1).boundingBox(),bounds);
  await leaveList('arrival');
  await p.evaluate(tabs=>{sessions.tabs=tabs;send();},previousTabs);

  // Filter membership can also shift a target when the row above it finishes.
  await p.evaluate(()=>updateActivity([{key:'key2',activity:'running',updatedAt:sessions.items[2].updatedAt}]));
  await state('running').click();
  await row(2).hover();
  const target=await row(2).boundingBox();
  await p.evaluate(()=>updateActivity([{key:'key1',activity:'unread',updatedAt:sessions.items[1].updatedAt}]));
  assert.deepEqual(await row(2).boundingBox(),target);
  assert.equal(await row(1).locator('.status').textContent(),'완료');
  assert.deepEqual(await stateCounts(),['1','1','1']);
  await p.mouse.move(0,0);
  assert.deepEqual(await visibleKeys(),['key2']);
  await state('running').click();
  await p.evaluate(()=>send());
  await search.focus();
  await p.keyboard.press('ArrowDown');
  const offset=await p.evaluate(()=>{
    const main=document.querySelector('main');
    main.scrollTop=650;
    updateActivity([{key:'key3',activity:'running',updatedAt:sessions.items[3].updatedAt}]);
    return main.scrollTop;
  });
  assert.equal(offset,650);
  await p.evaluate(()=>{document.querySelector('main').scrollTop=0;send();});
}

async function checkLocalClockAndMac(browser) {
  const {p, errors} = await testPage(browser,'America/Los_Angeles');
  await p.addInitScript(()=>{
    Object.defineProperty(navigator,'userAgentData',{value:{platform:'macOS'}});
  });
  await p.goto(origin);
  await p.evaluate(()=>{
    const checkedAt=Date.parse('2026-03-08T09:30:00Z');
    Date.now=()=>checkedAt;
    const post=data=>window.dispatchEvent(new MessageEvent('message',{data}));
    post({type:'usage',view:{expanded:true,relative:false},pending:[],values:{
      codex:{checkedAt,windows:[
        {minutes:300,remaining:35,reset:checkedAt+3600000},
        {minutes:10080,remaining:50,reset:Date.parse('2026-03-09T07:05:00Z')}
      ]}
    }});
    post({type:'mcp',values:{codex:{checkedAt,servers:[]}},pending:[],expanded:false,ttl:300000});
    post({type:'sessions',scope:'workspace',items:[
      {key:'sample',provider:'codex',title:'demo',folder:'test',updatedAt:checkedAt}
    ],tabs:[],problems:[],loading:[]});
  });
  assert.equal(await p.locator('#usage-clock span').textContent(),'초기화 (현지)');
  assert.equal(await p.locator('#usage-updated').textContent(),'최근 조회 01:30');
  assert.equal(await p.locator('#mcp-time').textContent(),'최근 조회 01:30');
  assert.match(await p.locator('.mcp-brief.codex').getAttribute('title'),/01:30 America\/Los_Angeles/);
  assert.deepEqual(await p.locator('.usage-window time').allTextContents(),['오늘 03:30','3/9 (월) 00:05']);
  assert.match(await p.locator('.usage-window time').first().getAttribute('title'),/America\/Los_Angeles/);
  await p.locator('#usage-clock').click();
  assert.equal(await p.locator('.usage-window time').first().textContent(),'1시간 0분');
  assert.equal(await p.locator('[data-command=beside] span').textContent(),'⌘Enter');
  await p.keyboard.press('Meta+f');
  assert.equal(await p.locator('#search:focus').count(),1);
  await p.keyboard.press('Meta+Enter');
  assert.deepEqual(await p.evaluate(()=>messages.at(-1)),{action:'beside',key:'sample'});
  await p.evaluate(()=>{
    const checkedAt=Date.now();
    const post=data=>window.dispatchEvent(new MessageEvent('message',{data}));
    window.renderProviders=providers=>{
      post({type:'sessions',providers,scope:'workspace',tabs:[],problems:[],loading:[],
        items:providers.map(provider=>({key:provider,provider,title:'local',folder:'demo',readOnly:true,updatedAt:checkedAt}))});
      post({type:'usage',providers,view:{expanded:true,relative:false},pending:[],values:{
        claude:{checkedAt,windows:[{minutes:10080,remaining:88,reset:checkedAt+3600000}]}
      }});
      post({type:'mcp',providers,folders:['demo'],index:0,pending:[],expanded:true,reset:true,ttl:300000,
        values:{claude:{checkedAt,servers:[{name:'demo',state:'connected',tools:[]}]}}});
    };
    renderProviders(['claude']);
  });
  assert.equal(await p.locator('#usage.single-provider .usage-account').count(),1);
  assert.equal(await p.locator('.usage-account .account strong').textContent(),'Claude Code');
  assert.equal(await p.locator('.usage-problem').count(),0);
  assert.deepEqual(await p.locator('#mcp.single-provider .mcp-labels span:visible').allTextContents(),['서버','Claude Code']);
  assert.deepEqual(await p.locator('.mcp-cell').allTextContents(),['연결']);
  assert.ok(await p.locator('nav [data-provider=codex]').isHidden());
  assert.ok(await p.locator('nav [data-provider=claude]').isVisible());
  assert.ok(await p.locator('.row.claude .edit').evaluate(button=>button.hidden));
  await p.locator('.row.claude .open').click({button:'right'});
  assert.ok(await p.locator('[data-command=rename]').isHidden());
  await p.keyboard.press('Escape');
  await p.evaluate(()=>renderProviders([]));
  assert.equal(await p.locator('#usage').isVisible(),false);
  assert.equal(await p.locator('#mcp').isVisible(),false);
  assert.ok(await p.locator('#new').isDisabled());
  assert.equal(await p.locator('#empty button').textContent(),'설치 환경 확인');
  await p.locator('#empty button').click();
  assert.equal(await p.evaluate(()=>messages.at(-1).action),'setup');
  assert.deepEqual(errors,[]);
}

async function checkEnglish(browser) {
  // Deliberately keep Chromium in Korean to test the extension's English override.
  const {p, errors} = await testPage(browser,'America/Los_Angeles','en');
  await p.addInitScript(()=>sessionStorage.setItem('prefs',JSON.stringify({collapsed:['즐겨찾기']})));
  await p.goto(origin);
  await p.evaluate(()=>{
    const checkedAt=Date.parse('2026-03-08T09:30:00Z');
    const RealDate=Date;
    window.Date=class extends RealDate {
      constructor(...args) { super(...(args.length?args:[checkedAt])); }
      static now() { return checkedAt; }
    };
    const post=data=>window.dispatchEvent(new MessageEvent('message',{data}));
    const sessions={type:'sessions',scope:'workspace',tabs:[['1','active'],['2','open']],loading:[],problems:[],
      items:['Release notes','API pagination','Review sign-in flow','검색 개선 {name}'].map((title,i)=>({
        key:String(i), title, folder:'demo', provider:i%2?'claude':'codex', pinned:i===0,
        activity:[undefined,'running','waiting','unread'][i], updatedAt:Date.now()-i*60000
      }))};
    post(structuredClone(sessions));
    window.showExample=()=>{
      sessions.items[3].title='Improve search results';
      post(sessions);
    };
    const hourly={minutes:300,remaining:64,reset:checkedAt+3600000};
    const weekly={minutes:10080,remaining:47,reset:Date.parse('2026-03-09T07:05:00Z')};
    post({type:'usage',pending:[],view:{expanded:true,relative:false},values:{
      codex:{checkedAt,email:'alex@example.com',windows:[hourly,weekly]},
      claude:{checkedAt,email:'alex@example.com',plan:'Max',windows:[hourly,weekly,{...weekly,model:'Fable',remaining:88}]}
    }});
    window.checkMcp=expanded=>post({type:'mcp',expanded,folders:['demo'],index:0,ttl:300000,pending:[],values:{
      codex:{checkedAt,servers:[{name:'example',state:'connected',tools:['find']}]},
      claude:{checkedAt,servers:[{name:'example',state:'connected',tools:['find','list']}]}
    }});
    checkMcp(false);
  });
  assert.deepEqual(errors,[]);
  assert.equal(await p.locator('html').getAttribute('lang'),'en');
  assert.equal(await p.locator('#scope option:checked').textContent(),'Current Workspace');
  assert.equal(await p.locator('.group').first().getAttribute('aria-expanded'),'false');
  await p.locator('.group').first().click();
  assert.deepEqual(await p.evaluate(()=>prefs.collapsed),[]);
  assert.deepEqual(await p.locator('.status').allTextContents(),['Running','Needs Input','Unread']);
  assert.match(await p.locator('[data-key="1"] .open').getAttribute('title'),/Active tab/);
  assert.equal(await p.locator('[data-key="3"] .title').textContent(),'검색 개선 {name}');
  assert.equal(await p.locator('#usage-clock span').textContent(),'Resets (local)');
  assert.equal(await p.locator('#usage-updated').textContent(),'Checked 01:30');
  assert.equal(await p.locator('.model-window span').first().textContent(),'Weekly Fable');
  assert.deepEqual(await p.locator('.codex .usage-window time').allTextContents(),['Today 03:30','Mon 3/9 00:05']);
  await p.evaluate(()=>showExample());
  assert.equal(await p.locator('[data-key="3"] .title').textContent(),'Improve search results');
  await p.mouse.move(0,0);
  await snapshot(p,'english');
  await p.locator('#usage-clock').click();
  assert.equal(await p.locator('.usage-window time').first().textContent(),'1h 0m');
  assert.equal(await p.locator('.usage-window time').first().getAttribute('aria-label'),'1 hour 0 minutes');
  const checkWidth=async width=>{
    await p.setViewportSize({width,height:710});
    const overflow=await p.evaluate(()=>[...document.querySelectorAll(
      'header,#states,#usage-toggle,.usage-window,#mcp-toggle,.mcp-columns,.mcp-meta,main,.open,.meta'
    )].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.id||el.className));
    assert.deepEqual(overflow,[],'Overflow at '+width+'px: '+overflow.join(', '));
  };
  for(const width of [340,280,240,195]) await checkWidth(width);
  await checkWidth(340);
  await p.locator('#mcp-toggle').click();
  await p.evaluate(()=>checkMcp(true));
  assert.deepEqual(await p.locator('.mcp-cell').allTextContents(),['Connected','Connected']);
  assert.equal(await p.locator('#mcp-folder').textContent(),'Folder · demo');
  await p.locator('.mcp-server').click();
  assert.match(await p.locator('.mcp-detail').innerText(),/1 tool\b[\s\S]*2 tools/);
  await snapshot(p,'english-mcp');
  for(const width of [340,280,240,195]) await checkWidth(width);
  await checkWidth(340);
  await p.locator('#search').fill('not a matching title');
  assert.equal(await p.locator('#empty p').textContent(),'No sessions match your search or filters.');
  assert.doesNotMatch(await p.locator('body').innerText(),/[가-힣]/);
  assert.deepEqual(errors,[]);
}

async function checkPrivacy(browser) {
  const {p, errors} = await testPage(browser,'Asia/Seoul');
  const {PrivateSessions} = require('../src/privacy');
  const {setLanguage} = require('../src/i18n');
  setLanguage('ko');
  await p.goto(origin);
  const now = Date.now();
  const send = msg => p.evaluate(data => window.dispatchEvent(new MessageEvent('message',{data})),msg);
  const sessions = {type:'sessions',scope:'workspace',loading:[],problems:[],tabs:[['sensitive-key','open']],
    items:[{key:'sensitive-key',title:'sensitive-title',folder:'sensitive-folder',provider:'codex',
      pinned:true,updatedAt:now,activity:'running'}]};
  const quota = {type:'usage',mode:'auto',view:{expanded:true,relative:false},pending:[],
    values:{codex:{checkedAt:now,email:'sensitive@example.com',windows:[{remaining:85,minutes:300}]}}};
  const connections = {type:'mcp',folders:['sensitive-root'],index:0,expanded:true,pending:[],ttl:300000,
    values:{codex:{checkedAt:now,servers:[{name:'sensitive-mcp',state:'connected',tools:['sensitive-tool']}]}}};
  await send(sessions);
  await send(quota);
  await send(connections);
  await p.locator('#search').fill('sensitive');
  assert.equal(await p.locator('.email').textContent(),'sensitive@example.com');
  assert.match(await p.locator('#mcp-list').textContent(),/sensitive-mcp/);
  await send({...connections,expanded:false,folders:[],values:{codex:{total:1,connected:1,checkedAt:now}}});
  assert.equal(await p.locator('.mcp-brief.codex b').textContent(),'1/1');
  assert.doesNotMatch(await p.locator('#mcp').innerHTML(),/sensitive/);
  await send({...connections,expanded:false,folders:[],values:{},private:true,reset:true});
  await send({...quota,mode:'manual',values:{}});
  const masked = new PrivateSessions().message(sessions);
  await send(masked);
  assert.equal(await p.locator('#privacy').isVisible(),true);
  assert.equal(await p.locator('#mcp').isVisible(),false);
  assert.equal(await p.locator('#search').inputValue(),'');
  assert.match(await p.locator('#usage-accounts').innerText(),/새로 고침/);
  assert.equal(await p.locator('.row .title').textContent(),'세션 1');
  assert.equal(await p.locator('.row .folder').textContent(),'폴더 숨김');
  assert.equal(await p.locator('.row .edit').isVisible(),false);
  assert.equal(await p.locator('.row').getAttribute('data-tab'),'open');
  assert.doesNotMatch(await p.locator('body').innerHTML(),/sensitive/);
  await p.locator('.row .open').focus();
  await p.keyboard.press('F2');
  assert.ok(!await p.evaluate(()=>messages.some(msg=>msg.action==='rename')));
  await send({...quota,mode:'off',values:{}});
  assert.equal(await p.locator('#usage').isVisible(),false);
  await p.locator('[data-state=running]').click();
  await p.locator('nav [data-provider=codex]').click();
  await p.locator('#search').fill('세션');
  await send({...masked,revision:1});
  assert.deepEqual(await p.evaluate(()=>prefs),{filter:'all',openOnly:false,stateFilter:'',collapsed:[],revision:1});
  assert.equal(await p.locator('#search').inputValue(),'');
  await send({...sessions,revision:1});
  assert.equal(await p.locator('#privacy').isVisible(),false);
  assert.equal(await p.locator('.row .title').textContent(),'sensitive-title');
  assert.deepEqual(errors,[]);
  console.log('Privacy mode, MCP summary, manual/off usage and reset OK.');
}

(async()=>{
  for (const check of [checkPrivacy,run,checkLocalClockAndMac,checkEnglish]) {
    const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROME});
    try{await check(browser);}finally{await browser.close();}
  }
  console.log('Korean and English UI, local timezone, DST, and Mac shortcut emulation OK.');
})().catch(e=>{console.error(e);process.exitCode=1;});
