'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const manifest = require('../package.json');

test('extension uses a 256px color PNG and a separate themeable Activity Bar icon', () => {
  const root = path.resolve(__dirname, '..');
  const icon = fs.readFileSync(path.join(root, manifest.icon));
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(icon.readUInt32BE(16), 256);
  assert.equal(icon.readUInt32BE(20), 256);
  const activity = manifest.contributes.viewsContainers.activitybar[0].icon;
  const svg = fs.readFileSync(path.join(root, activity), 'utf8');
  assert.match(svg, /viewBox="0 0 24 24"/);
  assert.match(svg, /stroke="currentColor"/);
  assert.doesNotMatch(svg, /#[a-f\d]{3,8}|<image|<script/i);
  for (const readme of ['README.md', 'README.ko.md']) {
    assert.ok(fs.readFileSync(path.join(root, readme), 'utf8').includes('src="' + manifest.icon + '"'));
  }
});

test('AI Session Dock registers its sidebar, setup check and session commands', async t => {
  assert.equal(manifest.name, 'ai-session-dock');
  assert.equal(manifest.displayName, 'AI Session Dock');
  assert.ok(manifest.contributes.commands.every(cmd => cmd.category === manifest.displayName));
  assert.equal(manifest.contributes.menus['editor/title'], undefined);
  const container = manifest.contributes.viewsContainers.activitybar[0];
  const [view] = manifest.contributes.views[container.id];
  assert.equal(container.title, manifest.displayName);
  assert.equal(view.name, manifest.displayName);
  assert.equal(view.type, 'webview');
  const root = path.resolve(__dirname,'..');
  assert.ok(fs.existsSync(path.join(root, container.icon)));
  const handlers = new Map(), calls = [], messages = [];
  const sub = {dispose(){}};
  let sidebar, receive, tabsChanged, groupsChanged, settingsChanged, language = 'auto';
  const checks = [], prompts = [], settings = new Map(), stored = new Map();
  let allow = false;
  const set = async (key, value) => {
    settings.set(key, value);
    settingsChanged({affectsConfiguration: name => name === key});
  };
  const fakeMcp = () => ({read:async cwd=>{checks.push(cwd);return [];},dispose(){}});
  const vscode = {
    ConfigurationTarget: { Global: 1 },
    env: { language:'ko-KR' },
    workspace: { isTrusted:true,workspaceFolders: [], onDidChangeWorkspaceFolders:()=>sub,
      onDidChangeConfiguration(fn) {settingsChanged=fn; return sub;},
      getConfiguration:()=>({ get:key=>key==='aiSessionDock.language'?language:settings.get(key), update:set }) },
    extensions: { getExtension:()=>({extensionPath:root}) },
    Uri: { joinPath:(uri,part)=>({fsPath:path.join(uri.fsPath,part)}) },
    window: {
      tabGroups: {
        all: [],
        onDidChangeTabs(fn) {tabsChanged=fn;return sub;},
        onDidChangeTabGroups(fn) {groupsChanged=fn;return sub;}
      },
      registerWebviewViewProvider(id, provider) {
        assert.equal(id,view.id);
        sidebar = provider;
        return sub;
      },
      showWarningMessage: async (title, options, action) => {
        prompts.push({title, options});
        return allow ? action : undefined;
      },
      showInformationMessage: async () => {},
      showQuickPick: async options => options[0]
    },
    commands: {
      executeCommand: async name => calls.push(name),
      registerCommand(id, fn) {handlers.set(id,fn);return sub;}
    }
  };
  const load = Module._load;
  const id = '01000000-0000-0000-0000-000000000012';
  const fakeProvider = provider => () => ({
    list: async()=>[{id,provider,cwd:path.join(root, 'demo'),title:'제목'}], dispose(){}
  });
  const fakeUsage = () => ({
    read: async()=>({email:'demo@example.net',windows:[{minutes:10080,usedPercent:30,resetsAt:null}]}),
    dispose(){}
  });
  let activate;
  try {
    Module._load = function(name,...args) {
      if(name==='./codex')return {createCodexProvider:fakeProvider('codex'),createCodexUsage:fakeUsage};
      if(name==='./claude')return {createClaudeProvider:fakeProvider('claude')};
      if(name==='./claude-usage')return {createClaudeUsage:fakeUsage};
      if(name==='./claude-mcp')return {createClaudeMcp:fakeMcp};
      if(name==='./codex-mcp')return {createCodexMcp:fakeMcp};
      return name==='vscode' ? vscode : load.call(this,name,...args);
    };
    activate = require(path.join(root,manifest.main)).activate;
  } finally {
    Module._load = load;
  }
  const context = {subscriptions:[], globalState:{
    get:(key,fallback)=>stored.get(key) ?? fallback,
    keys:()=>[...stored.keys()],
    update:async(key,value)=>{if(value===undefined)stored.delete(key);else stored.set(key,value);}
  }, extensionUri:{fsPath:root},
    extension:{id:manifest.publisher+'.'+manifest.name}};
  t.after(()=>context.subscriptions.forEach(sub=>sub.dispose()));
  activate(context);
  assert.deepEqual(new Set(handlers.keys()),new Set(manifest.contributes.commands.map(c=>c.command)));
  await handlers.get('aiSessionDock.show')();
  await handlers.get('aiSessionDock.new')();
  assert.deepEqual(calls,[view.id+'.focus','chatgpt.newCodexPanel']);
  const pane = {
    visible:true, onDidDispose:()=>sub, onDidChangeVisibility:()=>sub,
    webview:{
      cspSource:'https://test.invalid',
      asWebviewUri(uri) {assert.ok(fs.existsSync(uri.fsPath)); return 'https://test.invalid/'+path.basename(uri.fsPath);},
      onDidReceiveMessage(fn) {receive=fn;return sub;},
      postMessage: msg=>messages.push(msg)
    }
  };
  sidebar.resolveWebviewView(pane);
  assert.deepEqual(pane.webview.options.localResourceRoots.map(r=>r.fsPath),[path.join(root,'media')]);
  const html = pane.webview.html;
  assert.doesNotMatch(html, /\{\{|unsafe-inline|unsafe-eval/);
  assert.match(html, /script-src 'nonce-([a-f0-9]+)'[\s\S]*<script nonce="\1"/);
  assert.match(html,/usage\.js/);
  assert.match(html,/mcp\.js/);
  assert.match(html,/search-title\.js[\s\S]*ui\.js/);
  assert.match(html, /<html lang="ko">/);
  assert.match(html, /현재 작업 영역/);
  language='en';
  settingsChanged({affectsConfiguration:key=>key==='aiSessionDock.language'});
  assert.match(pane.webview.html, /<html lang="en">/);
  assert.match(pane.webview.html, /Current Workspace/);
  assert.doesNotMatch(pane.webview.html, /현재 작업 영역/);
  language='auto';
  settingsChanged({affectsConfiguration:()=>true});
  assert.match(pane.webview.html, /<html lang="ko">/);
  assert.equal(checks.length,0);
  await receive({action:'usageReady'});
  await new Promise(resolve=>setImmediate(resolve));
  const quota=messages.at(-1);
  assert.equal(quota.type,'usage');
  assert.deepEqual(quota.pending,[]);
  assert.equal(quota.values.claude.windows[0].remaining,70);
  assert.equal(quota.values.codex.windows[0].remaining,70);
  assert.equal(checks.length,0);
  vscode.workspace.isTrusted=false;
  await receive({action:'mcpRefresh'});
  assert.equal(checks.length,0);
  vscode.workspace.isTrusted=true;
  const untrusted = path.join(root, 'untrusted');
  await receive({action:'mcpView',expanded:true,cwd:untrusted});
  assert.equal(checks.length,0);
  assert.equal(prompts.at(-1).options.modal,true);
  assert.ok(!prompts.at(-1).options.detail.includes(untrusted));
  assert.equal(messages.at(-1).expanded,false);
  allow = true;
  await receive({action:'mcpView',expanded:true,cwd:untrusted});
  assert.equal(checks.length,2);
  assert.ok(!checks.includes(untrusted));
  assert.deepEqual(messages.at(-1).values.codex.servers,[]);
  await receive({action:'mcpView',expanded:false});
  await receive({action:'ready'});
  await handlers.get('aiSessionDock.refresh')();
  assert.deepEqual(messages.at(-1),{type:'sessions',scope:'workspace',items:[],tabs:[],loading:[],problems:[],noFolder:true});
  const count = messages.length;
  tabsChanged();
  groupsChanged();
  assert.equal(messages.length,count);
  await receive({action:'scope',scope:'all'});
  assert.equal(messages.at(-1).items.length,2);
  const tab = {label:'제목',input:{viewType:'mainThreadWebview-claudeVSCodePanel'}};
  const group = {tabs:[tab],isActive:true,activeTab:tab};
  vscode.window.tabGroups.all.push(group);
  groupsChanged();
  assert.deepEqual(messages.at(-1),{type:'tabs',tabs:[['claude:'+id,'active']]});
  group.activeTab = undefined;
  tabsChanged();
  assert.deepEqual(messages.at(-1),{type:'tabs',tabs:[['claude:'+id,'open']]});
  pane.visible = false;
  group.tabs = [];
  tabsChanged();
  assert.equal(messages.at(-1).tabs.length,1);
  pane.visible = true;
  await receive({action:'focus'});
  assert.equal(messages.at(-1).type,'sessions');
  assert.deepEqual(messages.at(-1).tabs,[]);
  await set('aiSessionDock.hideEmail', true);
  assert.equal(JSON.stringify(messages.at(-1)).includes('@'),false);
  await set('aiSessionDock.usageMode','off');
  assert.equal(messages.at(-1).mode,'off');
  await set('aiSessionDock.usageMode','manual');
  assert.equal(messages.at(-1).mode,'manual');
  await set('aiSessionDock.hideEmail', false);
  await set('aiSessionDock.usageMode','auto');
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(JSON.stringify(messages.at(-1)).includes('demo@example.net'));
  messages.length = 0;
  await handlers.get('aiSessionDock.togglePrivacy')();
  assert.equal(settings.get('aiSessionDock.privacyMode'),true);
  await receive({action:'usageReady'});
  await receive({action:'ready'});
  await new Promise(resolve=>setImmediate(resolve));
  const masked = messages.findLast(m=>m.type==='sessions');
  assert.equal(masked.private,true);
  assert.equal(masked.items.length,2);
  assert.ok(masked.items.every(row=>row.readOnly && row.title.startsWith('세션 ')));
  assert.ok(messages.some(m=>m.type==='mcp' && m.private && !m.folders.length));
  const maskedKey=masked.items.find(row=>row.provider==='claude').key;
  group.tabs=[tab]; tabsChanged();
  assert.deepEqual(messages.at(-1).tabs,[[maskedKey,'open']]);
  assert.doesNotMatch(JSON.stringify(messages),/제목|demo|@|01000000/);
  await receive({action:'mcpRefresh'});
  assert.equal(checks.length,2);
  allow=false;
  const previousCalls=calls.length;
  await receive({action:'open',key:maskedKey});
  assert.match(prompts.at(-1).title,/원래 대화/);
  assert.equal(calls.length,previousCalls);
  await receive({action:'pin',key:maskedKey});
  assert.deepEqual(stored.get('aiSessionDock.pinned.v1'),['claude:'+id]);
  await receive({action:'usageView',expanded:false,relative:true});
  stored.set('aiSessionDock.seen.v1.claude:'+id,42);
  stored.set('other',123);
  await handlers.get('aiSessionDock.resetData')();
  assert.ok(stored.has('aiSessionDock.pinned.v1'));
  allow=true;
  await handlers.get('aiSessionDock.resetData')();
  assert.equal(stored.get('other'),123);
  assert.ok(stored.get('aiSessionDock.activitySince.v1')>42);
  assert.equal(stored.has('aiSessionDock.pinned.v1'),false);
  assert.equal(stored.has('aiSessionDock.usageView.v1'),false);
  assert.equal(stored.has('aiSessionDock.seen.v1.claude:'+id),false);
  assert.equal(messages.at(-1).scope,'workspace');
  assert.equal(messages.at(-1).revision,1);
  assert.equal(messages.at(-1).private,true);
  await handlers.get('aiSessionDock.togglePrivacy')();
  await receive({action:'usageReady'});
  await receive({action:'scope',scope:'all'});
  assert.ok(messages.at(-1).items.every(item=>item.title==='제목' && !item.pinned));
  allow=false;
  await receive({action:'mcpRefresh'});
  assert.equal(checks.length,2);
  assert.equal(messages.at(-1).expanded,false);
  allow=true;
  const previousUpdate = context.globalState.update;
  let release, saving;
  const started = new Promise(resolve => {saving=resolve;});
  context.globalState.update = async (key,value) => {
    if (key==='aiSessionDock.resetRevision.v1') {
      saving();
      await new Promise(resolve=>{release=resolve;});
    }
    return previousUpdate(key,value);
  };
  const resetting = handlers.get('aiSessionDock.resetData')();
  await started;
  await handlers.get('aiSessionDock.togglePrivacy')();
  messages.length=0;
  await receive({action:'usageReady'});
  release();
  await resetting;
  assert.ok(messages.some(m=>m.type==='mcp' && m.private));
  assert.ok(messages.some(m=>m.type==='usage'));
  await receive({action:'scope',scope:'all'});
  assert.ok(!messages.at(-1).items.some(item=>item.key===maskedKey));
  await receive({action:'pin',key:maskedKey});
  assert.equal(stored.has('aiSessionDock.pinned.v1'),false);
  context.globalState.update=previousUpdate;
  // Simulate reloading with both extensions installed and only Claude enabled.
  context.subscriptions.splice(0).forEach(sub=>sub.dispose());
  vscode.workspace.getConfiguration=()=>({get:name=>name==='aiSessionDock.providers'?'claude':undefined});
  activate(context);
  sidebar.resolveWebviewView(pane);
  messages.length=checks.length=0;
  await receive({action:'usageReady'});
  await receive({action:'scope',scope:'all'});
  await receive({action:'mcpView',expanded:true});
  assert.equal(checks.length,1);
  for (const type of ['usage','mcp','sessions']) {
    const message=messages.findLast(msg=>msg.type===type);
    assert.deepEqual(message.providers,['claude']);
    if (type==='sessions') assert.deepEqual(message.items.map(row=>row.provider),['claude']);
    else assert.deepEqual(Object.keys(message.values),['claude']);
  }
  await handlers.get('aiSessionDock.new')();
  assert.equal(calls.at(-1),'claude-vscode.editor.open');
});
