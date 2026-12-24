'use strict';

// Render with the same Playwright and Chromium installation as test/browser.cjs.
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const icon = fs.readFileSync(path.join(root, 'media/icon.png')).toString('base64');

function banner(locale) {
  const t = require('../src/locales/' + locale + '.json');
  const caption = locale === 'ko' ? 'Codex와 Claude Code 세션을 한눈에' : 'Codex and Claude Code in one sidebar';
  return `<!DOCTYPE html>
  <html lang="${locale}"><meta charset="utf-8"><style>
  body {
    margin:0; color:white; font: 16px Lato, 'Malgun Gothic', sans-serif;
    background:radial-gradient(ellipse 65% 170% at 82% -24%,#4538a7,transparent 78%),
      radial-gradient(ellipse 56% 136% at 6% 122%,#27256a,transparent 85%),#11102e;
  }
  body::before {
    content:''; position:absolute; inset:0; background:radial-gradient(#c0c3ff55 .85px, transparent 1px) 0 0/16px 16px;
    mask-image:linear-gradient(100deg,transparent 45%,black 90%);
  }
  main {position:absolute; left:40px; top:44px;}
  header {display:flex; align-items:center; gap:16px;}
  img {width:57px; border-radius:13px; box-shadow: 0 0 0 1px #ffffff24,0 6px 18px #0003}
  h1 {margin:0; font-weight:900; font-size:42px; letter-spacing:-1.45px;}
  p {margin:18px 0 0; font-size:21px; letter-spacing:-.35px; color:#e3e6ff;}
  p:lang(ko) {font-size:20px; letter-spacing:-.7px;}
  .line {position:absolute; top:0; left:0;}
  aside {position:absolute; display:flex; align-items:center; gap:10px;
    background:linear-gradient(110deg,#454282,#282456); font-size:16px; font-weight:700;
    border-radius:11px; box-shadow:inset 0 0 0 1px #c0c3ff35,0 5px 13px #0b082f36;
    height:38px; padding:0 18px;}
  aside:lang(ko) {font-size:15px;}
  i {display:grid; place-items:center; width:15px; height:15px; border-radius:50%; box-sizing:border-box;}
  .run {left:532px; top:26px;}
  .input {left:584px; top:81px;}
  .done {left:510px; top:136px;}
  .run i {border:2.5px solid #aaaaff; border-right-color:transparent; transform:rotate(-20deg);}
  .input i {color:#ffcb75; font:900 12px/12px Lato, sans-serif; border:1.5px solid;}
  .done i {background:#5eead4; border:3px solid #383670;}
  </style><body>
  <main><header><img src="data:image/png;base64,${icon}"><h1>AI Session Dock</h1></header>
  <p>${caption}</p></main>
  <svg class="line" width="800" height="200" fill="none" stroke-width="1.6">
    <defs><linearGradient id="fade"><stop stop-color="#8585ff" stop-opacity="0"/><stop offset=".38" stop-color="#a89eff"/><stop offset="1" stop-color="#a89eff" stop-opacity=".2"/></linearGradient></defs>
    <path d="M382 100H430C475 100 469 45 516 45H814M410 100H810M421 100H430C474 100 469 155 506 155H805" stroke="url(#fade)"/>
    <g fill="#a5a5ff"><circle cx="489" cy="54" r="3"/><circle cx="755" cy="45" r="2.5"/></g>
    <circle cx="543" cy="100" r="3" fill="#ffcb75"/>
    <circle cx="705" cy="155" r="3" fill="#5eead4"/>
  </svg>
  <aside class="run"><i></i>${t.listRunning}</aside>
  <aside class="input"><i>?</i>${t.listWaiting}</aside>
  <aside class="done"><i></i>${t.listUnread}</aside>
  </body></html>`;
}

async function render() {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 200 }, deviceScaleFactor: 2 });
    for (const locale of ['en', 'ko']) {
      await page.setContent(banner(locale));
      await page.evaluate(async () => {
        await document.fonts.ready;
        await document.querySelector('img').decode();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await page.screenshot({ path: path.join(root, 'docs', locale === 'en' ? 'banner-en.png' : 'banner.png') });
    }
  } finally {
    await browser.close();
  }
}

render().catch(error => { console.error(error); process.exitCode = 1; });
