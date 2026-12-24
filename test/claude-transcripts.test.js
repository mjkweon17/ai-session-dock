'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { claudeActivityPath } = require('../src/claude-activity');
const { listTranscripts } = require('../src/claude-transcripts');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(__dirname, '.claude-history-'));
  t.after(() => fs.rmSync(home, { recursive:true, force:true }));
  const config = path.join(home, 'config folder');
  const env = { HOME:home, CLAUDE_CONFIG_DIR:config };
  const cwd = path.join(home, 'my project', '테스트');
  function session(project = cwd, id = randomUUID(), settings = env) {
    const file = claudeActivityPath({ cwd:project, id }, settings);
    fs.mkdirSync(path.dirname(file), { recursive:true });
    const add = data => fs.appendFileSync(file, JSON.stringify({ sessionId:id, cwd:project, ...data })+'\n');
    const ask = (content, extra) => add({ type:'user', entrypoint:'claude-vscode', message:{ role:'user',content }, ...extra });
    return { id, file, add, ask };
  }
  const list = (roots = [cwd]) => listTranscripts({ roots }, env);
  const all = () => listTranscripts({ all:true }, env);
  return { home, config, env, cwd, session, list, all };
}

test('read-only history requires verified cwd even when project folder names collide', async t=>{
  const { cwd, session, list, all } = fixture(t);
  const other = cwd.replace('my project', 'my-project');
  const a = session(), b = session(other);
  assert.equal(path.dirname(a.file),path.dirname(b.file));
  a.ask('  First\n   question  ', {entrypoint:'cli'});
  a.ask('later text');
  b.ask('different project');
  const age = new Date('2018-01-01T12:00:00Z');
  fs.utimesSync(a.file,age,age);
  assert.deepEqual(await list(), [{
    provider:'claude',id:a.id,cwd,title:'First question',updatedAt:Number(age),activityPath:a.file
  }]);
  assert.deepEqual((await list([cwd,other,cwd])).map(s=>s.id),[b.id,a.id]);
  assert.equal((await all()).length,2);
  assert.deepEqual(await list(['relative']),[]);
});

test('the fallback ignores injected, command and tool messages and bounds the title by code point', async t=>{
  const { session, list } = fixture(t);
  const s = session();
  s.ask('private prompt',{isMeta:true});
  s.ask('private context',{isCompactSummary:true});
  s.ask('private system',{promptSource:'system'});
  s.ask('<command-name>/login</command-name>');
  s.ask('<local-command-stdout>private</local-command-stdout>');
  s.ask([{type:'text',text:'<command-name>/login</command-name>'},{type:'text',text:'private output'}]);
  s.ask('[Request interrupted by user for tool use]');
  s.ask([{type:'tool_result',content:'secret'},{type:'text',text:'tool text'}]);
  s.ask([{type:'text',text:'<ide_opened_file>context</ide_opened_file>'},{type:'text',text:'🌐'.repeat(81)}]);
  const [row] = await list();
  assert.equal(row.title,'🌐'.repeat(79)+'…');
});

test('a bounded head and tail recover the latest matching custom title without writing the transcript', async t=>{
  const { session, list } = fixture(t);
  const s = session();
  s.ask('first');
  s.add({type:'custom-title',customTitle:'older'});
  s.add({type:'assistant',message:{content:'x'.repeat(2*1024*1024)}});
  s.add({type:'custom-title',customTitle:'New title'});
  s.add({type:'custom-title',customTitle:'unrelated',sessionId:randomUUID()});
  fs.appendFileSync(s.file,'{"type":"custom-title","customTitle":');
  const before = fs.readFileSync(s.file);
  assert.equal((await list())[0].title,'New title');
  assert.deepEqual(fs.readFileSync(s.file),before);
});

test('invalid, programmatic, sidechain and nested records stay out of local history', async t=>{
  const { session, all } = fixture(t);
  for (const entrypoint of ['sdk-cli','sdk-ts','sdk-py']) session().ask('hidden',{entrypoint});
  session().ask('wrong session',{sessionId:randomUUID()});
  session().ask('relative',{cwd:'relative'});
  session().ask('private',{isSidechain:true});
  session().ask('private',{agentId:'a1'});
  session().add({type:'custom-title',customTitle:'no user'});
  const s = session();
  fs.writeFileSync(s.file,'bad JSON\n');
  const dir = path.dirname(s.file);
  const nested = path.join(dir,'subagents');
  fs.mkdirSync(nested);
  for (const file of [path.join(dir,'invalid.jsonl'),path.join(nested,path.basename(s.file))]) {
    fs.writeFileSync(file,JSON.stringify({sessionId:s.id,cwd:dir,type:'user',message:{content:'hidden'}}));
  }
  assert.deepEqual(await all(),[]);
});

test('duplicate ids keep the newest matching file and ignore a copied record in an unrelated folder',async t=>{
  const { home, cwd, session, list, all } = fixture(t);
  const first = session();
  first.ask('original');
  const age = new Date('2019-01-01T00:00:00Z');
  fs.utimesSync(first.file, age, age);
  const other = session(path.join(home,'another folder'),first.id);
  other.ask('newer');
  const copied = session(path.join(home,'unrelated folder'));
  copied.ask('copy',{cwd});
  assert.deepEqual((await list()).map(s=>s.title),['original']);
  assert.deepEqual((await all()).filter(s=>s.id===first.id).map(s=>s.title),['newer']);
});

test('a late prompt beyond the head limit cannot become the first user title', async t=>{
  const { session, list } = fixture(t);
  const s = session();
  s.ask('very long first message'.repeat(4000));
  s.ask('private follow up');
  assert.deepEqual(await list(),[]);
});

test('files and project directories cannot redirect the fallback with symlinks',async t=>{
  const { home, session, list, all } = fixture(t);
  const s = session();
  s.ask('hidden');
  const project = path.dirname(s.file);
  const outside = path.join(home,'outside');
  fs.renameSync(project,outside);
  fs.symlinkSync(outside,project,'junction');
  assert.deepEqual(await list(),[]);
  assert.deepEqual(await all(),[]);
  if (process.platform === 'win32') return;
  fs.unlinkSync(project);
  fs.mkdirSync(project);
  fs.symlinkSync(path.join(outside,path.basename(s.file)),s.file,'file');
  assert.deepEqual(await all(),[]);
});

test('HOME and USERPROFILE work without an SDK or custom directory, including long roots',async t=>{
  const { home, session, all } = fixture(t);
  assert.deepEqual(await all(),[]);
  const cwd = path.join(home,'long-root-'.repeat(28));
  const s = session(cwd,randomUUID(),{HOME:home});
  s.ask('interactive',{entrypoint:undefined});
  for (const env of [{HOME:home},{USERPROFILE:home}]) {
    assert.equal((await listTranscripts({roots:[cwd]},env))[0].id,s.id);
  }
  assert.deepEqual(await listTranscripts({all:true},{CLAUDE_CONFIG_DIR:'relative'}),[]);
});
