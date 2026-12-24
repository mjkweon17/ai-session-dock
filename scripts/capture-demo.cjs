'use strict';
// Run at the extension root with Chromium, Playwright and sharp >= 0.34.3.
// The samples use Lato and Malgun Gothic. Inspect the pixels before updating package hashes.
// node scripts/capture-demo.cjs <output-directory> [--stills]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { page } = require(path.resolve('src/page'));
const origin = 'https://demo.test/';
const mediaPath = path.resolve('media');
const out = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'out/demo');
const size = {width:380, height:626};
const theme = `
:root {
  --vscode-font-family: Lato, "Malgun Gothic", sans-serif;
  --vscode-font-size: 13px;
  --vscode-sideBar-background: #f7f8fc;
  --vscode-foreground: #24314b;
  --vscode-descriptionForeground: #53607a;
  --vscode-input-background: #fff;
  --vscode-input-placeholderForeground: #68748c;
  --vscode-dropdown-background: #fff;
  --vscode-button-background: #4338ca;
  --vscode-button-foreground: #fff;
  --vscode-textLink-foreground: #4338ca;
  --vscode-focusBorder: #5147cf;
}
`;

async function preview(browser, lang) {
  const p = await browser.newPage({
    viewport:size, deviceScaleFactor:2, locale:lang==='ko'?'ko-KR':'en-US',
    timezoneId:'Asia/Seoul', reducedMotion:'reduce', serviceWorkers:'block'
  });
  const errors = [];
  p.on('pageerror', err => errors.push(err.message));
  p.on('console', msg => { if (msg.type()==='error') errors.push(msg.text()); });
  await p.route('**/*', route => {
    const url = route.request().url();
    if (url===origin) {
      const html = page({mediaPath, language:lang, cspSource:origin.slice(0,-1), url:file=>origin+file});
      const body = html.replace('<body>', '<body class="vscode-light">').replace('</style>', theme+'</style>');
      return route.fulfill({contentType:'text/html',body});
    }
    const file = url.slice(origin.length);
    if (url.startsWith(origin) && ['ui.js','ui.css','usage.js','mcp.js','search-title.js','i18n.js'].includes(file))
      return route.fulfill({path:path.join(mediaPath,file)});
    return route.abort();
  });
  await p.addInitScript(() => {
    window.acquireVsCodeApi = () => ({
      getState() {}, setState() {},
      postMessage() {}
    });
  });
  await p.clock.setFixedTime(new Date('2026-04-14T06:12:00Z'));
  await p.goto(origin);
  await p.evaluate(lang => {
    const checkedAt = Date.now();
    const catalog = [
      ['codex', 'Release checklist', '릴리스 체크리스트', 95],
      ['claude', 'Add API pagination', 'API 페이지네이션 추가', 2, 'running'],
      ['codex', 'Review the checkout flow', '결제 단계 검토', 6, 'waiting'],
      ['claude', 'Fix API retry logic', 'API 재시도 로직 수정', 17, 'unread'],
      ['codex', 'Update API examples', 'API 예제 업데이트', 42],
      ['claude', 'Test the cart on mobile', '모바일 장바구니 테스트', 68],
      ['codex', 'Refine search shortcuts', '검색 단축키 개선', 113]
    ];
    const items = catalog.map(([provider,en,ko,ago,activity],i)=>({
      key:'s'+i,provider,folder:'storefront',title:lang==='ko'?ko:en,activity,pinned:i===0,
      updatedAt:checkedAt-ago*60000
    }));
    const send = data => window.dispatchEvent(new MessageEvent('message',{data:structuredClone(data)}));
    send({type:'sessions',scope:'workspace',items,loading:[],problems:[],noFolder:false,
      tabs:[['s1','active'],['s2','open'],['s3','open']]});
    window.filterExample = () => {
      items[0].pinned = false;
      items[0].activity = 'unread';
      items[4].activity = items[5].activity = 'unread';
      items.sort((a,b)=>b.updatedAt-a.updatedAt);
      send({type:'sessions',scope:'workspace',items,loading:[],problems:[],noFolder:false,
        tabs:[['s1','active'],['s3','open'],['s4','open'],['s5','open']]});
      window.panels('sessions');
    };
    const quota = (minutes,remaining,hours) => ({minutes,remaining,reset:checkedAt+hours*3600000});
    const server = name => ({name,state:'connected',tools:['list','search']});
    const common = ['docs','issues','browser','design'].map(server);
    window.panels = expand => {
      send({type:'usage',reset:true,view:{expanded:expand==='usage',relative:false},pending:[],values:{
        codex:{checkedAt,email:'alex@example.com',windows:[quota(300,76,3),quota(10080,52,73)]},
        claude:{checkedAt,email:'alex@example.com',plan:'Max',windows:[
          quota(300,63,2),quota(10080,41,96),{...quota(10080,85,96),model:'Fable'}]}
      }});
      send({type:'mcp',expanded:expand==='mcp',folders:['storefront'],index:0,ttl:300000,pending:[],values:{
        codex:{checkedAt,servers:[...common,server('metrics')]},
        claude:{checkedAt,servers:[...common,{name:'metrics',state:'auth',tools:null}]}
      }});
    };
    window.panels('sessions');
  },lang);
  await p.evaluate(()=>document.fonts.ready);
  const file = (name, ext='png') => path.join(out,name+(lang==='en'?'-en':'')+'.'+ext);
  for (const name of ['sidebar','usage','mcp']) {
    await p.evaluate(target=>window.panels(target),name);
    // Use the Open Tabs view for the quota shot so three full rows fit above it.
    if (name!=='sidebar') {
      await p.locator('[data-state=open]').click();
      await p.mouse.move(0,0);
    }
    assert.equal(await p.locator('#usage-details').isVisible(),name==='usage');
    assert.equal(await p.locator('#mcp-details').isVisible(),name==='mcp');
    const clipped = await p.evaluate(()=> {
      const bottom = document.querySelector('main').getBoundingClientRect().bottom;
      const rows = Array.from(document.querySelectorAll('.row .copy'),r=>r.getBoundingClientRect());
      return rows.some(row => row.top < bottom && row.bottom > bottom);
    });
    assert.equal(clipped,false,'A row is clipped. Check the installed fonts.');
    await p.screenshot({path:file(name)});
  }
  if (!process.argv.includes('--stills')) await animate(p,file('demo','gif'));
  assert.deepEqual(errors,[]);
  await p.close();
}

async function main() {
  fs.mkdirSync(out,{recursive:true});
  for (const lang of ['en','ko']) {
    const browser = await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROME});
    try { await preview(browser, lang); } finally { await browser.close(); }
  }
}

async function animate(p,destination){
  const sharp = require('sharp');
  await p.setViewportSize({width:size.width,height:448});
  await p.evaluate(()=>{
    window.filterExample();
    const cursor = document.createElement('div');
    cursor.id='cursor';
    cursor.style.position='fixed';
    cursor.style.pointerEvents='none';
    cursor.style.zIndex='10';
    cursor.innerHTML='<svg viewBox="-20 -20 40 40"><circle cx="0" cy="0" r="0" fill="#5147cf" fill-opacity=".18" stroke="#5147cf"/><path fill="#18233a" stroke="white" stroke-width="1.4" d="M0 0v17l4.6-4.2 3.2 6.6 3.3-1.6-3.3-6.6 6.2-.6Z"/></svg>';
    cursor.firstElementChild.style.width=cursor.firstElementChild.style.height='40px';
    document.body.append(cursor);
  });
  const frames=[],delay=[];
  const snapshot=async(x,y,ms,r=0)=>{
    await p.mouse.move(x,y);
    await p.evaluate(({x,y,r})=>{
      const cursor=document.getElementById('cursor');
      cursor.style.left=(x-20)+'px';
      cursor.style.top=(y-20)+'px';
      cursor.querySelector('circle').setAttribute('r',r);
    },{x,y,r});
    frames.push(await p.screenshot());
    delay.push(ms);
  };
  let position={x:182,y:91};
  const go=async(target)=>{
    const n=Math.ceil(Math.hypot(target.x-position.x,target.y-position.y)/21)+3;
    for(let i=1;i<=n;i++){
      const t=i/n, a=t*t*(3-2*t);
      const x=Math.round(position.x+(target.x-position.x)*a);
      const y=Math.round(position.y+(target.y-position.y)*a-10*Math.sin(t*Math.PI));
      await snapshot(x,y,50);
    }
    position=target;
  };
  const toggle=async(state,count,hold)=>{
    const rect=await p.locator('[data-state='+state+']').boundingBox();
    const x=Math.round(rect.x+rect.width*.7),y=Math.round(rect.y+rect.height*.74);
    await go({x,y});
    await p.mouse.down();
    await snapshot(x,y,100,7);
    await p.mouse.up();
    assert.equal(await p.locator('.row:visible').count(),count);
    await snapshot(x,y,70,11);
    await snapshot(x,y,70,15);
    await snapshot(x,y,hold);
  };
  await snapshot(position.x,position.y,820);
  await toggle('open',4,900);
  await toggle('unread',3,1580);
  assert.equal(await p.locator('.row[data-tab] .unread').count(),3);
  await toggle('unread',4,420);
  await toggle('open',7,450);
  await go({x:182,y:91});
  await sharp(frames,{join:{animated:true}})
    .gif({loop:0,delay,dither:0,effort:4,interFrameMaxError:2}).toFile(destination);
  const meta=await sharp(destination,{animated:true}).metadata();
  assert.equal(meta.loop,0);
  assert.equal(meta.delay.reduce((a,b)=>a+b),delay.reduce((a,b)=>a+b));
  console.log(path.basename(destination),meta.pages,'frames',fs.statSync(destination).size,'bytes');
}

main().catch(error=>{console.error(error);process.exitCode=1;});
