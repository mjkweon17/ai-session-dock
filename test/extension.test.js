'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const manifest = require('../package.json');

test('AI Session Dock registers its sidebar and three commands', async t => {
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
  let sidebar, receive, tabsChanged, groupsChanged;
  const checks = [];
  const fakeMcp = () => ({read:async cwd=>{checks.push(cwd);return [];},dispose(){}});
  const vscode = {
    workspace: { isTrusted:true,workspaceFolders: [], onDidChangeWorkspaceFolders:()=>sub },
    extensions: { getExtension:()=>undefined },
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
    list: async()=>[{id,provider,cwd:'/demo',title:'제목'}], dispose(){}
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
  const context = {subscriptions:[], globalState:{get:()=>undefined,update:async()=>{}}, extensionUri:{fsPath:root}};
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
  await receive({action:'mcpView',expanded:true,cwd:'/untrusted'});
  assert.equal(checks.length,2);
  assert.ok(!checks.includes('/untrusted'));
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
});
