'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');
const { createClaudeUsage } = require('../src/claude-usage');

function fixture(t, code, timeoutMs) {
  const home = mkdtempSync(path.join(tmpdir(), 'ai-claude-quota-'));
  const sdkPath = path.join(home, 'sdk.mjs');
  const env = { HOME: home, CLAUDE_CONFIG_DIR: home, UNRELATED_PRIVATE_DATA: 'not needed' };
  writeFileSync(sdkPath, code);
  const client = createClaudeUsage({ sdkPath, env, binary: '/fake/claude', timeoutMs });
  t.after(() => {
    client.dispose();
    rmSync(home, { recursive: true, force: true });
  });
  return { client, home };
}

test('Claude usage keeps an empty input stream, isolates the query and returns only quota metadata', async t => {
  const { client, home } = fixture(t, `
    import assert from 'node:assert/strict';
    import {writeFileSync} from 'node:fs';
    export function query({prompt,options}) {
      assert.equal(options.cwd,process.env.HOME);
      assert.equal(options.pathToClaudeCodeExecutable,'/fake/claude');
      assert.equal(options.persistSession,false);
      assert.equal(options.strictMcpConfig,true);
      assert.equal(options.settings.disableAllHooks,true);
      assert.equal(options.settings.disableRemoteControl,true);
      assert.deepEqual(options.extraArgs,{'safe-mode':null});
      assert.deepEqual(options.settingSources,[]);
      assert.deepEqual(options.plugins,[]);
      assert.deepEqual(options.tools,[]);
      assert.deepEqual(options.mcpServers,{});
      assert.equal(process.env.UNRELATED_PRIVATE_DATA,undefined);
      assert.equal(typeof prompt[Symbol.asyncIterator],'function');
      const firstInput = prompt.next();
      return {
        accountInfo: async () => ({email:'demo@example.org',organization:'private'}),
        async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(opts) {
          assert.deepEqual(opts,{skipBehaviors:true});
          return {rate_limits_available:true,behaviors:{private:'do not send'},rate_limits:{
            five_hour:{utilization:78.5,resets_at:'2030-01-01T09:00:00+09:00'},
            seven_day:{utilization:0,resets_at:null},
            seven_day_opus:{utilization:98,resets_at:null}
          }};
        },
        close() {
          firstInput.then(input => writeFileSync(process.env.HOME+'/closed',String(input.done)));
        }
      };
    }`);
  const read = client.read();
  assert.equal(read, client.read());
  assert.deepEqual(await read, {email:'demo@example.org',windows:[
    {minutes:300,usedPercent:78.5,resetsAt:1893456000},
    {minutes:10080,usedPercent:0,resetsAt:null}
  ]});
  const closed=path.join(home,'closed');
  for(let i=0;!existsSync(closed) && i<100;i++) await wait(10);
  assert.equal(readFileSync(closed,'utf8'),'true');
});

function mock(account, response) {
  return `export function query() {
    return {
      accountInfo: async () => (${JSON.stringify(account)}),
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => { ${response} },
      close(){}
    }
  }`;
}

test('Claude preserves weekly-only and partial windows without guessing missing values',async t=>{
  const {client}=fixture(t,mock({},`return {rate_limits:{five_hour:null,seven_day:{utilization:52,resets_at:'unknown'}}}`));
  assert.deepEqual(await client.read(),{email:null,windows:[{minutes:10080,usedPercent:52,resetsAt:null}]});
  const partial=fixture(t,mock({},`return {rate_limits:{five_hour:{utilization:null,resets_at:'2030-01-01T00:00:00Z'},seven_day:{utilization:-50,resets_at:null}}}`));
  assert.deepEqual(await partial.client.read(),{email:null,windows:[{minutes:300,usedPercent:null,resetsAt:1893456000}]});
});

test('Claude handles unsupported and inaccessible plans without leaking SDK failures',async t=>{
  const expected={email:'demo@example.org',windows:[]};
  const unsupported=fixture(t,mock({email:expected.email},'return {rate_limits_available:false}'));
  assert.deepEqual(await unsupported.client.read(),{...expected,reason:'unsupported'});
  const failed=fixture(t,mock({email:expected.email},'throw new Error("private details")'));
  assert.deepEqual(await failed.client.read(),{...expected,reason:'unavailable'});
  const login=fixture(t,mock({tokenSource:'none',apiKeySource:'none'},'throw new Error("unexpected call")'));
  assert.deepEqual(await login.client.read(),{email:null,windows:[],reason:'login'});
  const missing=fixture(t,'export function query(){return {accountInfo:async()=>({}),close(){}}}');
  assert.deepEqual(await missing.client.read(),{email:null,windows:[],reason:'unsupported'});
});

test('Claude timeouts and disposal cancel stuck queries', async t=>{
  const code=mock({},'await new Promise(()=>{})');
  const expected = {email:null,windows:[],reason:'unavailable'};
  const {client}=fixture(t,code,120);
  assert.deepEqual(await client.read(), expected);
  const pending=client.read();
  client.dispose();
  assert.deepEqual(await pending,expected);
  assert.deepEqual(await client.read(),expected);
});
