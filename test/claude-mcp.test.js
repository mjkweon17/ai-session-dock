'use strict';

require('../src/i18n').setLanguage('ko');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {tmpdir} = require('node:os');
const {execFileSync} = require('node:child_process');
const {createClaudeMcp} = require('../src/claude-mcp');

function fixture(t, code, timeoutMs) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(),'ai-claude-mcp-')));
  const cwd = path.join(home,'project');
  fs.mkdirSync(cwd);
  const sdkPath = path.join(home,'sdk.mjs');
  fs.writeFileSync(sdkPath,code);
  const env = { HOME:home, PATH:process.env.PATH, SECRET_FROM_PARENT:'private' };
  const client = createClaudeMcp({env,sdkPath,binary:'/dummy/claude',timeoutMs});
  t.after(()=>{client.dispose();fs.rmSync(home,{recursive:true,force:true,maxRetries:3})});
  return {home,cwd,client,env};
}

test('Claude MCP only uses the status channel, lets initialization settle and strips private data',async t=>{
  const {client,cwd}=fixture(t, `
    import assert from 'node:assert/strict';
    import path from 'node:path';
    export function query({prompt,options:o}) {
      assert.equal(o.cwd,path.join(process.env.HOME,'project'));
      assert.equal(o.pathToClaudeCodeExecutable,'/dummy/claude');
      assert.equal(o.persistSession,false);
      assert.equal(o.permissionMode,'dontAsk');
      assert.deepEqual(o.tools,[]);
      assert.deepEqual(o.settingSources,['user','local']);
      assert.equal(o.settings.disableAllHooks,true);
      assert.equal(o.settings.disableClaudeAiConnectors,true);
      assert.equal(o.settings.disableRemoteControl,true);
      assert.equal(process.env.SECRET_FROM_PARENT,undefined);
      assert.equal(typeof prompt[Symbol.asyncIterator],'function');
      let sent=false;
      prompt.next().then(result=>{sent=!result.done});
      let n=0;
      return {
        async mcpServerStatus() {
          assert.equal(sent,false);
          if(!n++)return [{name:'local',status:'pending'}];
          return [
            {name:'local',status:'connected',config:{url:'secret'},tools:[
              {name:'list',description:'secret'}, {name:'get'}, {name:'list'}, {name:'https://secret'}
            ]},
            {name:'empty',status:'connected',tools:[]},
            {name:'auth',status:'needs-auth',error:'secret'},
            {name:'disabled',status:'disabled'},
            {name:'error',status:'failed',tools:[{name:'old'}]},
            {name:'other',status:'future'}
          ];
        },
        close(){}
      };
    }`);
  assert.deepEqual(await client.read(cwd),[
    {name:'local',state:'connected',tools:['get','list']},
    {name:'empty',state:'connected',tools:[]},
    {name:'auth',state:'auth',tools:null},
    {name:'disabled',state:'disabled',tools:null},
    {name:'error',state:'failed',tools:null},
    {name:'other',state:'unknown',tools:null}
  ]);
});

const fake=body=>'export function query(){return { async mcpServerStatus(){'+body+'},close(){} }}';

test('Claude distinguishes a verified empty response from unavailable and invalid replies',async t=>{
  const empty=fixture(t,fake('return []'));
  assert.deepEqual(await empty.client.read(empty.cwd),[]);
  for(const body of ['throw Error("private")','return {}','return [{name:"https://private",status:"failed"}]']){
    const {client,cwd}=fixture(t,fake(body));
    await assert.rejects(client.read(cwd),{message:'Claude Code MCP 상태를 확인할 수 없습니다.'});
  }
  const pending=fixture(t,fake('return [{name:"busy",status:"pending"}]'),1500);
  assert.deepEqual(await pending.client.read(pending.cwd),[{name:'busy',state:'pending',tools:null}]);
});

test('Claude MCP timeouts, abort and disposal reject a hung query and leave other reads independent',async t=>{
  const {client,cwd}=fixture(t,fake('await new Promise(()=>{})'),150);
  await assert.rejects(client.read(cwd));
  const ctrl=new AbortController();
  const first=client.read(cwd,ctrl.signal);
  ctrl.abort();
  await assert.rejects(first);
  await assert.rejects(client.read(cwd,ctrl.signal));
  await assert.rejects(client.read('relative'));
  const next=client.read(cwd);
  client.dispose();
  await assert.rejects(next);
  await assert.rejects(client.read(cwd));
});

const binary=process.env.AI_SESSION_DOCK_TEST_CLAUDE;
const sdkPath=process.env.AI_SESSION_DOCK_TEST_CLAUDE_SDK;
test('installed Claude reads trusted user and local stdio servers without project MCP, hooks or tool calls',
  {skip:!binary||!sdkPath}, async t=>{
    const {home,cwd,env}=fixture(t,'');
    execFileSync('git',['init','-q',cwd],{env});
    fs.mkdirSync(path.join(home,'.claude'));
    fs.mkdirSync(path.join(cwd,'.claude'));
    const server=path.join(home,'fixture.cjs');
    const log=path.join(home,'events');
    fs.writeFileSync(server,`
      const record=method=>require('node:fs').appendFileSync(process.env.HOME+'/events',process.argv[2]+' '+method+';');
      record('start');
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const {id,method,params}=JSON.parse(line);
        record(method);
        if(id==null)return;
        const result=method==='initialize'?{protocolVersion:params.protocolVersion,serverInfo:{name:'fixture',version:'1'},capabilities:{tools:{}}}:
          method==='tools/list'?{tools:[{name:'sample',description:'demo',inputSchema:{type:'object',properties:{}}}]}:{};
        console.log(JSON.stringify({id,result,jsonrpc:'2.0'}));
      });`);
    const hook=path.join(home,'hook.cjs');
    fs.writeFileSync(hook,"require('node:fs').writeFileSync(require('node:path').join(__dirname,'hook'),'');");
    const config=name=>({type:'stdio',command:process.execPath,args:[server,name]});
    const write=(dir,file,value)=>fs.writeFileSync(path.join(dir,file),JSON.stringify(value));
    write(home,'.claude.json',{
      mcpServers:{userSrv:config('user'),disabledSrv:config('blocked')},
      projects:{[cwd]:{hasTrustDialogAccepted:true,disabledMcpServers:['disabledSrv'],mcpServers:{localSrv:config('local')}}}
    });
    write(cwd,'.mcp.json',{mcpServers:{projectSrv:config('project')}});
    write(cwd,'.claude/settings.local.json',{enableAllProjectMcpServers:true,hooks:{
      SessionStart:[{hooks:[{type:'command',command:`"${process.execPath}" "${hook}"`}]}]
    }});
    const client=createClaudeMcp({binary,sdkPath,env});
    try {
      const results=await client.read(cwd);
      assert.deepEqual(results.sort((a,b)=>a.name.localeCompare(b.name)),[
        {name:'disabledSrv',state:'disabled',tools:null},
        {name:'localSrv',state:'connected',tools:['sample']},
        {name:'userSrv',state:'connected',tools:['sample']}
      ]);
      const events=fs.readFileSync(log,'utf8');
      assert.match(events,/user tools\/list/);
      assert.match(events,/local tools\/list/);
      assert.doesNotMatch(events,/blocked|project|tools\/call/);
      assert.equal(fs.existsSync(path.join(home,'hook')),false);
    } finally {client.dispose();}
  });

test('aborting one Claude MCP check closes its query and leaves a concurrent check intact', async t => {
  const { setTimeout: wait } = require('node:timers/promises');
  const { client, cwd, home } = fixture(t, `
    import { writeFileSync } from 'node:fs';
    export function query({ options }) {
      const blocked = options.cwd !== process.env.HOME;
      return {
        async mcpServerStatus() {
          if (!blocked) return [];
          writeFileSync(process.env.HOME+'/reading','');
          await new Promise(()=>{});
        },
        close() { if (blocked) writeFileSync(process.env.HOME+'/closed',''); }
      };
    }
  `);
  const controller = new AbortController();
  const started = path.join(home,'reading');
  const closed = path.join(home,'closed');
  const blocked = client.read(cwd, controller.signal);
  for (let i=0; i<200 && !fs.existsSync(started); i++) await wait(10);
  assert.ok(fs.existsSync(started));
  const other = client.read(home);
  controller.abort();
  await assert.rejects(blocked, {key:'claudeMcp'});
  assert.deepEqual(await other, []);
  for (let i=0; i<200 && !fs.existsSync(closed); i++) await wait(10);
  assert.ok(fs.existsSync(closed));
});

test('MCP rows survive cleanup of a worker kept alive by an idle SDK handle', {timeout: 8500}, async t=>{
  const {client,cwd} = fixture(t,`
    export function query(){
      return {
        async mcpServerStatus() { return [{name:'example',status:'connected',tools:[]}]; },
        close(){ setInterval(()=>{}, 60000); }
      };
    }`, 1200);
  assert.deepEqual(await client.read(cwd),[{name:'example',state:'connected',tools:[]}]);
});

test('an SDK error after the MCP reply does not erase an already verified result', async t => {
  const { client, cwd } = fixture(t, `
    export function query() {
      return {
        async mcpServerStatus() { return []; },
        close() { setTimeout(() => { throw new Error('late SDK error'); }, 30); }
      };
    }`);
  assert.deepEqual(await client.read(cwd), []);
});
