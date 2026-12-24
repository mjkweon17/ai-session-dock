'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');
const { createCodexMcp } = require('../src/codex-mcp');

function fixture(t, { binary = process.execPath, mode, timeoutMs } = {}) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-session-dock-codex-mcp-')));
  const env = { HOME: cwd, CODEX_HOME: path.join(cwd, '.codex'), TMPDIR: cwd, PATH: process.platform === 'win32' ? path.dirname(process.execPath) : '/usr/bin:/bin' };
  fs.mkdirSync(env.CODEX_HOME);
  fs.writeFileSync(path.join(cwd, 'app-server'), '(' + fakeAppServer.toString() + ')(' + JSON.stringify(mode) + ');');
  const reader = createCodexMcp({ binary, env, timeoutMs });
  t.after(()=>{ reader.dispose(); fs.rmSync(cwd,{ recursive:true,force:true,maxRetries:3 }); });
  return { cwd, reader, env };
}

function fakeAppServer(mode) {
  const fs = require('node:fs');
  const rows = {
    offline: { toolsError:'raw SENSITIVE' },
    cached: { tools:{ cached_tool:{} }, authStatus:'bearerToken' },
    oauth: { authStatus:'notLoggedIn', toolsError:'SENSITIVE' },
    auth: { runtimeStatus:'authenticationRequired' },
    startup: { runtimeStatus:'starting' },
    ready: { serverCapabilities:{}, tools:{'z_tool':{},a:{description:'SENSITIVE'},'https://SENSITIVE/':{}},httpUrl:'SENSITIVE' },
    active: { runtimeStatus:'connected',tools:{} },
    stopped: { runtimeStatus:'notStarted' },
    rpcError: {},
    disabled: {}
  };
  let first;
  require('node:readline').createInterface({input:process.stdin}).on('line', line=>{
    const {id,method,params}=JSON.parse(line);
    const reply=result=>console.log(JSON.stringify({id,result}));
    const fail=()=>console.log(JSON.stringify({id,error:{message:'SENSITIVE'}}));
    if (method==='initialize') return reply({});
    if (method==='initialized') return;
    if (method==='config/read') {
      if(params.cwd!==process.cwd() || params.includeLayers || !params.excludeOrigins) return fail();
      if (mode==='broken') return reply({config:{}});
      if (mode==='empty') return reply({config:{mcp_servers:{}}});
      return reply({config:{mcp_servers:Object.fromEntries(Object.keys(rows).map(k=>[k,{secret:'SENSITIVE',enabled:k!=='disabled'}]))}});
    }
    if (method!=='mcpServerStatus/list') process.exit(2);
    const name = params.serverName;
    fs.appendFileSync('requests',JSON.stringify(params)+'\n');
    if (!Object.hasOwn(rows,name) || params.detail!=='toolsAndAuthOnly' || name==='disabled') process.exit(3);
    if (mode==='stall' || (mode==='partial' && name==='offline')) {
      if (!fs.existsSync('pid')) {
        fs.writeFileSync('pid.tmp', String(process.pid));
        fs.renameSync('pid.tmp', 'pid');
      }
      return;
    }
    if (mode==='errors' || name==='rpcError') return fail();
    const complete=()=>reply({data:[{name,...rows[name]}],nextCursor:null});
    if (name==='offline') first=complete;
    else {
      complete();
      if (first) { first(); first=null; }
    }
  });
}

test('Codex uses named MCP requests, recognizes initialized vs cached state, and retains only public names',async t=>{
  const {reader,cwd}=fixture(t);
  const result=await reader.read(cwd);
  assert.deepEqual(result,[
    {name:'offline',state:'failed',tools:null}, {name:'cached',state:'unknown',tools:null},
    {name:'oauth',state:'auth',tools:null}, {name:'auth',state:'auth',tools:null},
    {name:'startup',state:'pending',tools:null}, {name:'ready',state:'connected',tools:['a','z_tool']},
    {name:'active',state:'connected',tools:[]}, {name:'stopped',state:'unknown',tools:null},
    {name:'rpcError',state:'unknown',tools:null}, {name:'disabled',state:'disabled',tools:null}
  ]);
  const calls=fs.readFileSync(path.join(cwd,'requests'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(calls.length,9);
  assert.ok(calls.every(c=>c.serverName && c.detail==='toolsAndAuthOnly' && c.serverName!=='disabled'));
});

test('Codex MCP distinguishes verified no configuration from inspect failures without raw diagnostics',async t=>{
  const empty=fixture(t,{mode:'empty'});
  assert.deepEqual(await empty.reader.read(empty.cwd),[]);
  for(const mode of ['broken','errors']){
    const {reader,cwd}=fixture(t,{mode});
    await assert.rejects(reader.read(cwd),e=>e.message.includes('Codex MCP') && !e.message.includes('SENSITIVE'));
  }
  const broken=fixture(t,{binary:'/not/a/binary'});
  await assert.rejects(broken.reader.read(broken.cwd),/Codex MCP/);
});

test('Codex partial deadline keeps successful responses and closes the app server',async t=>{
  const {reader,cwd}=fixture(t,{mode:'partial',timeoutMs:2000});
  const results=await reader.read(cwd);
  assert.equal(results.find(row=>row.name==='offline').state,'unknown');
  assert.equal(results.find(row=>row.name==='ready').state,'connected');
  const pid=Number(fs.readFileSync(path.join(cwd,'pid'),'utf8'));
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
});

test('Codex MCP abort and disposal cancel in-flight reads', {timeout:8500},async t=>{
  for(const action of ['abort','dispose']){
    const {reader,cwd}=fixture(t,{mode:'stall'});
    const controller=new AbortController();
    const result=assert.rejects(reader.read(cwd,controller.signal),/Codex MCP/);
    const marker=path.join(cwd,'pid');
    const deadline=Date.now()+3000;
    while(!fs.existsSync(marker) && Date.now()<deadline) await wait(15);
    const pid=Number(fs.readFileSync(marker,'utf8'));
    if(action==='abort') controller.abort(); else reader.dispose();
    await result;
    assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    await assert.rejects(reader.read(cwd,controller.signal),/Codex MCP/);
  }
});

function fakeMcp() {
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {id,params,method}=JSON.parse(line);
    require('node:fs').appendFileSync(process.argv[2],method+'\n');
    if(id===undefined) return;
    const send=payload=>console.log(JSON.stringify({jsonrpc:'2.0',id,...payload}));
    if(method==='initialize')return send({result:{
      protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'sample',version:'1'}
    }});
    if(method==='tools/list')return send({result:{
      tools:[{name:'demo_tool',description:'SENSITIVE',inputSchema:{type:'object',properties:{}}}]
    }});
    send({error:{code:-32601,message:'Method not found'}});
  });
}

const binary=process.env.AI_SESSION_DOCK_TEST_CODEX;
test('real Codex app-server check only initializes the synthetic enabled MCP and lists its tools', {skip:!binary},async t=>{
  assert.ok(path.isAbsolute(binary));
  const {reader,cwd,env}=fixture(t,{binary});
  const script=path.join(cwd,'mock.cjs');
  const calls=path.join(cwd,'calls');
  const blocked=path.join(cwd,'disabled');
  fs.writeFileSync(script,'('+fakeMcp.toString()+')();');
  const toml=[
    '[mcp_servers.demo]',
    'command = '+JSON.stringify(process.execPath),
    'args = '+JSON.stringify([script,calls]),
    '[mcp_servers.missing]',
    'command = '+JSON.stringify(path.join(cwd,'missing')),
    '[mcp_servers.disabled]',
    'enabled = false',
    'command = '+JSON.stringify(process.execPath),
    'args = '+JSON.stringify([script,blocked])
  ].join('\n');
  fs.writeFileSync(path.join(env.CODEX_HOME,'config.toml'),toml);
  const results=await reader.read(cwd);
  assert.deepEqual(results.sort((a,b)=>a.name.localeCompare(b.name)),[
    {name:'demo',state:'connected',tools:['demo_tool']},
    {name:'disabled',state:'disabled',tools:null},
    {name:'missing',state:'failed',tools:null}
  ]);
  assert.equal(fs.existsSync(blocked),false);
  const methods=fs.readFileSync(calls,'utf8').trim().split('\n');
  assert.ok(methods.includes('initialize') && methods.includes('tools/list'));
  assert.ok(methods.every(m=>['server/discover','initialize','notifications/initialized','tools/list'].includes(m)));
  assert.equal(fs.existsSync(path.join(env.CODEX_HOME,'sessions')),false);
});
