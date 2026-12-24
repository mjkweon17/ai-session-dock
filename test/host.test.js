'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { pathToFileURL } = require('node:url');
const { pinKey, readPins, sessionMap, titleProblem, visibleRows } = require('../src/model');
const { SessionList } = require('../src/controller');
const { createLauncher } = require('../src/open');

const workspace = path.join(tmpdir(), 'session dock 예시');
const roots = ['project', 'second'].map(name => path.join(workspace, name));
const id = '01889000-0000-7000-8000-000000000001';
const otherId = '01889000-0000-7000-8000-000000000002';
const codex = { provider: 'codex', id, cwd: roots[0], title: '첫 대화', updatedAt: 30 };
const claude = { provider: 'claude', id, cwd: roots[1], title: '두 번째', updatedAt: 20 };
const codexKey = 'codex:' + id;
const claudeKey = 'claude:' + id;

function host(options = {}) {
  const data = new Map();
  const store = {
    get: (key, fallback) => data.get(key) ?? fallback,
    update: async (key, value) => data.set(key, value)
  };
  const opened = [], warnings = [], renamed = [], messages = [], prompts = [];
  function fakeProvider(row) {
    return {
      list: async () => [row],
      rename: async (item, title) => renamed.push([row.provider, { ...item }, title]),
      dispose() {}
    };
  }
  const list = new SessionList({
    providers: { codex: fakeProvider(codex), claude: fakeProvider(claude) },
    store, workspaceRoots: () => roots,
    launcher: { open: (...args) => opened.push(args), choose: () => opened.push('new') },
    send: message => messages.push(message),
    warn: message => warnings.push(message),
    askTitle: async prompt => { prompts.push(prompt); },
    ...options
  });
  return { list, opened, warnings, renamed, messages, prompts, latest: () => messages.at(-1) };
}

test('Claude transcript fallback keeps paths private and rejects rename before the prompt', async () => {
  const row = { ...claude, activityPath: path.join(workspace, 'private', 'session.jsonl'), readOnly: true };
  const { list, latest, warnings, prompts, opened } = host({ providers: { claude: { list: async () => [row] } } });
  await list.handle({ action: 'ready' });
  assert.equal(latest().items[0].readOnly, true);
  assert.equal(Object.hasOwn(latest().items[0], 'activityPath'), false);
  await list.handle({ action: 'rename', key: claudeKey, readOnly: false });
  assert.match(warnings[0], /Claude Agent SDK/);
  assert.deepEqual(prompts, []);
  await list.handle({ action: 'open', key: claudeKey });
  assert.equal(opened.length, 1);
});

test('a single editor opens directly, and a missing editor gives an installation hint', async () => {
  const calls = [], warnings = [];
  const code = {
    commands: { executeCommand: name => calls.push(name) },
    window: { showWarningMessage: text => warnings.push(text) }
  };
  const launcher = createLauncher(code, null, ['claude']);
  await launcher.choose();
  assert.deepEqual(calls, ['claude-vscode.editor.open']);
  assert.equal(await launcher.open(codex), false);
  await createLauncher(code, null, []).choose();
  assert.match(warnings[0], /Codex/);
  assert.equal(warnings.length, 2);
});

test('scopes to exact workspace roots and keeps only the latest valid row per provider and ID', () => {
  const rows = [
    { ...codex, title: 'old', updatedAt: 1 }, codex, { ...codex, title: 'older', updatedAt: 2 },
    { ...codex, id: '../path' }, { ...codex, id: [id], updatedAt: 50 }, { ...claude, id: otherId },
    { ...codex, id: otherId, cwd: path.join(roots[0], 'subdir'), title: '  A  B  ', updatedAt: NaN }
  ];
  const scoped = sessionMap('codex', rows, roots, false);
  assert.deepEqual([...scoped.values()], [{ ...codex, key: codexKey }]);
  const all = sessionMap('codex', rows, roots, true);
  assert.equal(all.size, 2);
  assert.equal(all.get('codex:' + otherId).title, 'A  B');
  assert.equal(all.get('codex:' + otherId).updatedAt, 0);
});

test('combines providers without ID collisions, sorts pinned groups by recency, and exposes only display metadata', () => {
  const maps = new Map([
    ['codex', sessionMap('codex', [codex, { ...codex, id: otherId, updatedAt: 40 }], roots, false)],
    ['claude', sessionMap('claude', [claude, { ...claude, id: otherId, updatedAt: 10 }], roots, false)]
  ]);
  const rows = visibleRows(maps, new Set([claudeKey, codexKey]));
  assert.deepEqual(rows.map(r => r.key), [codexKey, claudeKey, 'codex:' + otherId, 'claude:' + otherId]);
  assert.deepEqual(rows[1], {
    key: claudeKey, provider: 'claude', title: claude.title, updatedAt: 20, folder: 'second', pinned: true
  });
});

test('activity updates send only changed keys, retain the latest timestamp and explicitly clear read status', async () => {
  const { list, messages, latest } = host();
  await list.refresh();
  const events = new Map([[codexKey,{state:'running', at:12}],[claudeKey,{state:'unread',at:95}]]);
  list.activity = { get: key=>events.get(key), updatedAt:key=>events.get(key)?.at };
  list.publishActivity([codexKey, 'missing', codexKey, claudeKey]);
  assert.deepEqual(latest(),{type:'activity',changes:[
    {key:codexKey, activity:'running',updatedAt:30},
    {key:claudeKey,activity:'unread',updatedAt:95}
  ]});
  events.set(claudeKey,{at:95});
  list.publishActivity([claudeKey]);
  assert.deepEqual(latest(),{type:'activity',changes:[{key:claudeKey,activity:null,updatedAt:95}]});
  list.workspaceChanged();
  const count = messages.length;
  list.publishActivity([claudeKey]);
  assert.equal(messages.length,count);
});

test('rejects unknown keys, scopes and actions, and trusts only the host record when opening', async () => {
  const { list, opened, warnings, renamed, prompts } = host();
  await list.handle({ action: 'ready' });
  for (const action of ['open', 'beside', 'pin', 'rename']) {
    await list.handle({ action, key: 'codex:' + otherId, ...codex });
    await list.handle({ action, key: [codexKey] });
  }
  await list.handle({ action: 'scope', scope: 'invalid' });
  await list.handle({ action: 'executeCommand', key: codexKey });
  assert.equal(list.scope, 'workspace');
  assert.equal(warnings.length, 4);
  assert.deepEqual([opened, renamed, prompts, [...list.pins]], [[], [], [], []]);
  await list.handle({ action: 'open', key: codexKey, ...claude, id: otherId });
  await list.handle({ action: 'beside', key: claudeKey });
  await list.handle({ action: 'new' });
  assert.deepEqual(opened, [
    [{ ...codex, key: codexKey }, roots[0], false],
    [{ ...claude, key: claudeKey }, roots[0], true],
    'new'
  ]);
});

test('ignores superseded results and errors, including an earlier request completing last', async () => {
  const { list, messages, latest } = host();
  const oldRows = Promise.withResolvers(), oldError = Promise.withResolvers();
  list.providers.codex.list = ({ all }) => all ? [{ ...codex, cwd: path.join(workspace, 'outside') }] : oldRows.promise;
  list.providers.claude.list = ({ all }) => all ? [claude] : oldError.promise;
  const old = list.refresh();
  await list.handle({ action: 'scope', scope: 'all' });
  const count = messages.length;
  oldRows.resolve([codex]);
  oldError.reject(new Error('old failure'));
  await old;
  assert.equal(messages.length, count);
  assert.equal(latest().scope, 'all');
  assert.deepEqual(latest().problems, []);
  assert.deepEqual(latest().loading, []);
  assert.deepEqual(latest().items.map(i => i.folder), ['outside', 'second']);
});

test('does not query a missing workspace or leak a provider error to the webview', async () => {
  const { list, latest } = host({ workspaceRoots: () => [] });
  let calls = 0;
  list.providers.codex.list = () => { calls++; throw new Error('PRIVATE'); };
  await list.refresh();
  assert.equal(calls, 0);
  assert.equal(latest().noFolder, true);
  assert.deepEqual(latest().items, []);
  await list.handle({ action: 'scope', scope: 'all' });
  assert.equal(calls, 1);
  assert.equal(latest().noFolder, false);
  assert.deepEqual(latest().items.map(i => i.key), [claudeKey]);
  assert.equal(latest().problems.length, 1);
  assert.doesNotMatch(JSON.stringify(latest()), /PRIVATE/);
});

test('invalidating a workspace or disposing a view discards in-flight results', async () => {
  for (const invalidate of ['workspaceChanged', 'dispose']) {
    const { list, messages, opened } = host();
    const pending = Promise.withResolvers();
    list.providers.codex.list = () => pending.promise;
    const refresh = list.refresh();
    list[invalidate]();
    const count = messages.length;
    pending.resolve([codex]);
    await refresh;
    assert.equal(messages.length, count);
    await list.handle({ action: 'open', key: codexKey });
    assert.deepEqual(opened, []);
  }
});

test('cancelled, unchanged and invalid input never reach a provider', async () => {
  const { list, renamed, prompts } = host();
  await list.refresh();
  const rename = () => list.handle({ action: 'rename', key: claudeKey });
  await rename();
  assert.equal(prompts[0].value, claude.title);
  assert.equal(prompts[0].validateInput, titleProblem);
  assert.equal(titleProblem('가'.repeat(200)), undefined);
  for (const text of ['', '   ', 'a\nb', 'a\0b', '가'.repeat(201)]) {
    assert.ok(titleProblem(text));
    list.askTitle = () => text;
    await rename();
  }
  list.askTitle = () => '  ' + claude.title + ' ';
  await rename();
  assert.deepEqual(renamed, []);
});

test('commits a rename only after provider success and preserves interior spaces', async () => {
  const { list, renamed, latest } = host({ askTitle: () => ' 새  이름 ' });
  await list.refresh();
  const rename = () => list.handle({ action: 'rename', key: codexKey });
  const save = list.providers.codex.rename;
  list.providers.codex.rename = async () => { throw new Error('stale'); };
  await assert.rejects(rename(), /stale/);
  assert.equal(latest().items[0].title, codex.title);
  list.providers.codex.rename = save;
  await rename();
  assert.deepEqual(renamed, [['codex', { ...codex, key: codexKey }, '새  이름']]);
  assert.deepEqual(latest().items.map(i => i.title), ['새  이름', claude.title]);
});

test('prevents overlapping rename prompts and drops a result after a folder change', async () => {
  const prompt = Promise.withResolvers();
  let asked = 0;
  const { list, renamed } = host({ askTitle: () => { asked++; return prompt.promise; } });
  await list.refresh();
  const pending = list.handle({ action: 'rename', key: claudeKey });
  const second = list.handle({ action: 'rename', key: codexKey });
  list.workspaceChanged();
  prompt.resolve('stale');
  await Promise.all([pending, second]);
  assert.equal(asked, 1);
  assert.deepEqual(renamed, []);
});

test('serializes pin writes, survives recreation and recovers from a rejected save', async () => {
  const { list, latest } = host();
  await list.refresh();
  const pin = key => list.handle({ action: 'pin', key });
  const save = list.store.update;
  list.store.update = async () => { throw new Error('storage'); };
  await assert.rejects(pin(claudeKey), /storage/);
  assert.equal(latest().items.some(i => i.pinned), false);
  list.store.update = save;
  await Promise.all([pin(claudeKey), pin(codexKey), pin(codexKey)]);
  assert.deepEqual(list.store.get(pinKey), [claudeKey]);
  const reopened = host({ store: list.store });
  await reopened.list.refresh();
  assert.deepEqual(reopened.latest().items.map(i => [i.key, i.pinned]), [[claudeKey, true], [codexKey, false]]);
  await reopened.list.handle({ action: 'pin', key: claudeKey });
  assert.deepEqual(readPins(list.store), new Set());
});

function vscodeStub() {
  const calls = [];
  const window = { tabGroups: { all: [] } };
  const Uri = {
    from: ({ scheme, authority, path }) => new URL(scheme + '://' + authority + path),
    file: pathToFileURL
  };
  const commands = { executeCommand: async (...args) => calls.push(args) };
  const launcher = createLauncher({ window, commands, Uri, ViewColumn: { Active: -1, Beside: -2 } });
  return { launcher, calls, window };
}

test('the new-session picker supports cancellation and only launches the selected extension', async () => {
  const { launcher, calls, window } = vscodeStub();
  for (const choice of [undefined, 'codex', 'claude']) {
    window.showQuickPick = items => items.find(i => i.provider === choice);
    await launcher.choose();
  }
  await launcher.launch('constructor');
  assert.deepEqual(calls, [['chatgpt.newCodexPanel'], ['claude-vscode.editor.open']]);
});

test('opens a pinned Codex editor at its local URI and reuses a matching visible tab column', async () => {
  const { launcher, calls, window } = vscodeStub();
  const editor = 'chatgpt.conversationEditor';
  const uri = new URL('openai-codex://route/local/' + id);
  const expected = column => ['vscode.openWith', uri, editor, { viewColumn: column, preserveFocus: false, preview: false }];
  await assert.rejects(launcher.open({ ...codex, id: '../bad' }, roots[0]));
  await launcher.open(codex, roots[0]);
  await launcher.open(codex, roots[0], true);
  window.tabGroups.all = [
    { viewColumn: 1, tabs: [{}, { input: { viewType: 'different', uri } }] },
    { viewColumn: 3, tabs: [{ input: { viewType: editor, uri } }] }
  ];
  await launcher.open(codex, roots[0], true);
  assert.deepEqual(calls, [expected(-1), expected(-2), expected(3)]);
});

test('Claude resumes an existing session by ID and prompts before opening an unrelated root', async () => {
  const { launcher, calls, window } = vscodeStub();
  await launcher.open(claude, claude.cwd);
  await launcher.open(claude, claude.cwd, true);
  const expected = column => ['claude-vscode.editor.open', id, undefined, column, undefined, true, { programmatic: 'pin-to-panel' }];
  assert.deepEqual(calls, [expected(-1), expected(-2)]);
  await assert.rejects(launcher.open({ ...claude, cwd: '' }, roots[0]));
  window.showInformationMessage = () => undefined;
  await launcher.open(claude, roots[0]);
  assert.equal(calls.length, 2);
  window.showInformationMessage = (_, action) => action;
  await launcher.open(claude, roots[0]);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], ['vscode.openFolder', pathToFileURL(claude.cwd), { forceNewWindow: true }]);
});

test('refreshes a changed workspace after a title prompt closes', async () => {
  const prompt = Promise.withResolvers();
  const { list, renamed, latest } = host({ askTitle: () => prompt.promise });
  await list.refresh();
  const pending = list.handle({ action: 'rename', key: claudeKey });
  list.workspaceChanged();
  await list.refresh();
  prompt.resolve('변경 금지');
  await pending;
  assert.deepEqual(renamed, []);
  assert.equal(latest().items.length, 2);
});

test('focus during a pending load coalesces a hidden discovery into one fresh list', async () => {
  const { list, latest } = host();
  const first = Promise.withResolvers();
  let calls = 0;
  list.providers.codex.list = () => ++calls === 1 ? first.promise : [codex];
  const loading = list.refresh();
  list.needsRefresh = true;
  await list.handle({ action: 'focus' });
  await list.handle({ action: 'ready' });
  assert.equal(calls, 1);
  first.resolve([]);
  await loading;
  assert.equal(calls, 2);
  assert.equal(list.needsRefresh, false);
  assert.deepEqual(latest().items.map(row => row.key), [codexKey, claudeKey]);
});

test('a late pin save does not publish or retain sessions after disposal', async () => {
  const { list, messages } = host();
  await list.refresh();
  const saving = Promise.withResolvers(), release = Promise.withResolvers();
  list.store.update = () => { saving.resolve(); return release.promise; };
  const action = list.handle({ action: 'pin', key: codexKey });
  await saving.promise;
  const count = messages.length;
  list.dispose();
  release.resolve();
  await action;
  assert.equal(messages.length, count);
  assert.equal(list.maps.size, 0);
  assert.equal(list.pins.size, 0);
});

test('returning to a hidden sidebar reloads a workspace invalidated after a discovery', async () => {
  const {list,latest} = host();
  await list.refresh();
  list.needsRefresh = true;
  list.workspaceChanged();
  assert.equal(latest().items.length,0);
  await list.handle({action:'focus'});
  assert.deepEqual(latest().items.map(row=>row.key),[codexKey,claudeKey]);
});
