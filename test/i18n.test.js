'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const manifest = require('../package.json');
const { resolveLanguage, setLanguage, getLanguage, t, LocalizedError } = require('../src/i18n');
const { page } = require('../src/page');
const { titleProblem } = require('../src/model');
const { SessionList } = require('../src/controller');
const { createClaudeProvider } = require('../src/claude');
const { createCodexProvider } = require('../src/codex');

test('auto follows VS Code, regional Korean tags and explicit language overrides', () => {
  const setting = manifest.contributes.configuration.properties['aiSessionDock.language'];
  assert.equal(setting.default, 'auto');
  assert.deepEqual(setting.enum, ['auto', 'ko', 'en']);
  for (const tag of ['ko', 'ko-KR', 'KO-kr', 'ko_KR']) assert.equal(resolveLanguage('auto', tag), 'ko');
  for (const tag of [undefined, 'en-US', 'ja', 'kok', 'zh-hans']) assert.equal(resolveLanguage('auto', tag), 'en');
  assert.equal(resolveLanguage('ko', 'fr'), 'ko');
  assert.equal(resolveLanguage('en', 'ko'), 'en');
  assert.equal(resolveLanguage('invalid', 'ko'), 'ko');
});

test('runtime and VS Code catalogs have complete pairs and matching placeholders', () => {
  const slots = text => text.match(/\{\w+\}/g)?.sort() || [];
  const nls = require('../package.nls.json');
  const runtime = require('../src/locales/en.json');
  for (const [en, ko] of [[runtime, require('../src/locales/ko.json')], [nls, require('../package.nls.ko.json')]]) {
    assert.deepEqual(Object.keys(ko).sort(), Object.keys(en).sort());
    for (const [key, text] of Object.entries(en)) {
      assert.ok(text.trim() && ko[key].trim(), key);
      assert.deepEqual(slots(ko[key]), slots(text), key);
      assert.doesNotMatch(text, /[가-힣]/, key);
    }
  }
  const keys = [...JSON.stringify(manifest).matchAll(/%([\w.]+)%/g)].map(m => m[1]);
  assert.deepEqual([...new Set(keys)].sort(), Object.keys(nls).sort());
  for (const file of ['media/ui.js','media/mcp.js','media/usage.js','src/controller.js','src/setup.js',
    'src/extension.js','src/model.js','src/open.js','src/mcp.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    for (const [, key] of source.matchAll(/\bt\('(\w+)'/g)) {
      assert.ok(runtime[key], file + ' references ' + key);
      if (file.startsWith('media/')) assert.match(key, /^(list|usage|mcp)[A-Z]/);
    }
  }
});

test('webview embeds only the requested UI catalog, with no unexpanded markup or host details', () => {
  for (const language of ['en','ko']) {
    const html = page({ language, mediaPath:path.join(__dirname, '../media'), cspSource:'https://test.invalid', url:f=>f });
    assert.ok(html.includes('<html lang="' + language + '">'));
    assert.doesNotMatch(html, /\{\{|unsafe-inline|unsafe-eval|hostCheckCli|codexStart/);
    const [, json] = html.match(/id="translations" type="application\/json">([^<]+)<\/script>/);
    const catalog = JSON.parse(json);
    assert.equal(catalog.listRunning, language === 'en' ? 'Running' : '작업 중');
    if (language === 'en') assert.doesNotMatch(html, /[가-힣]/);
  }
});

test('changing languages refreshes cached labels and errors without rewriting titles or reloading sessions', async ctx => {
  const original = getLanguage();
  ctx.after(() => setLanguage(original));
  const id = '01900000-0000-4000-8000-000000000001';
  const title = '내 작업 {provider} $&';
  let loads = 0, view;
  const list = new SessionList({
    providers: {
      codex:{ list:async()=>{ loads++; throw Error('private'); } },
      claude:{ list:async()=>[{provider:'claude',id,title}, {provider:'claude',id:id.slice(0,-1)+'2'}] }
    },
    store:{get:(key, fallback)=>fallback}, workspaceRoots:()=>[], send:message=>{ view=message; }
  });
  setLanguage('en');
  await list.refresh('all');
  assert.equal(view.items[0].title, title);
  assert.equal(view.items[1].title, 'Untitled conversation');
  assert.match(view.problems[0], /Could not load Codex/);
  assert.match(titleProblem(''), /Enter a title/);
  assert.ok(t('hostResumeClaude', {folder:title}).endsWith(title));
  setLanguage('ko');
  list.publish();
  assert.equal(view.items[0].title, title);
  assert.equal(view.items[1].title, '제목 없는 대화');
  assert.equal(view.items[1].folder, '위치 미상');
  assert.match(view.problems[0], /Codex 목록/);
  assert.doesNotMatch(view.problems[0], /private/);
  assert.match(titleProblem(''), /제목/);
  assert.equal(loads, 1);
});

test('provider errors follow the active language even when the Claude worker is reused', async ctx => {
  const original = getLanguage();
  const claude = createClaudeProvider({ sdkPath: 'invalid-relative-path' });
  const codex = createCodexProvider({});
  ctx.after(async () => { setLanguage(original); codex.dispose(); await claude.dispose(); });
  for (const language of ['en','ko','en']) {
    setLanguage(language);
    await assert.rejects(claude.list({all:true}), err => err instanceof LocalizedError &&
      (language==='en' ? /Could not load/ : /불러오지/).test(err.message));
    await assert.rejects(codex.list({all:true}), language==='en' ? /Could not start/ : /실행/);
  }
});
