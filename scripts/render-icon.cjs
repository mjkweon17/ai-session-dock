'use strict';

// Run only when media/icon.svg changes. Reuse the optional browser test setup.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function render() {
  const media = path.join(__dirname, '..', 'media');
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(path.join(media, 'icon.svg')).href);
    await page.screenshot({ path: path.join(media, 'icon.png'), omitBackground: true });
  } finally {
    await browser.close();
  }
}

render().catch(error => { console.error(error); process.exitCode = 1; });
