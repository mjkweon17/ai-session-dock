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

test('Claude Ultra keeps the general and Fable quotas separate when no five-hour limit applies', async t => {
  const account = { email: 'demo@example.org', subscriptionType: 'Claude Ultra', organization: 'private' };
  const { client } = fixture(t, mock(account, `return {rate_limits:{
    five_hour:null,
    seven_day:{utilization:30,resets_at:'2030-01-01T00:00:00Z'},
    model_scoped:[{display_name:'Fable',utilization:60.5,resets_at:'2030-01-02T00:00:00Z',private:'omit'}]
  }}`));
  assert.deepEqual(await client.read(), { email: account.email, plan: 'Ultra', windows: [
    { minutes:10080, usedPercent:30, resetsAt:1893456000 },
    { minutes:10080, model:'Fable', usedPercent:60.5, resetsAt:1893542400 }
  ] });
});

test('Claude filters malformed and duplicate model windows without losing general limits', async t => {
  const { client } = fixture(t, mock({ subscriptionType:'Max 5x' }, `return {rate_limits:{
    five_hour:{utilization:0},seven_day:{utilization:20},
    model_scoped:[
      null, {utilization:5}, {display_name:'<bad>',utilization:5},
      {display_name:'Fable',utilization:-1}, {display_name:' Fable ',utilization:100},
      {display_name:'fable',utilization:90},
      {display_name:'Other',utilization:null,resets_at:'2030-01-01T00:00:00Z'}
    ]
  }}`));
  assert.deepEqual(await client.read(), { email:null, plan:'Max 5x', windows:[
    { minutes:300, usedPercent:0, resetsAt:null },
    { minutes:10080, usedPercent:20, resetsAt:null },
    { minutes:10080, model:'Fable', usedPercent:100, resetsAt:null },
    { minutes:10080, model:'Other', usedPercent:null, resetsAt:1893456000 }
  ] });
});

test('Claude omits unknown model limits and unsafe plan labels without inventing a Fable limit', async t => {
  const { client } = fixture(t, mock({ subscriptionType:'Claude <private>' },
    'return {rate_limits:{seven_day:{utilization:20},model_scoped:{display_name:"Fable",utilization:3}}}'));
  assert.deepEqual(await client.read(), { email:null, windows:[{minutes:10080,usedPercent:20,resetsAt:null}] });
  const empty = fixture(t, mock({ subscriptionType:'Claude Ultra' }, 'return {rate_limits:{model_scoped:[]}}'));
  assert.deepEqual(await empty.client.read(), { email:null, plan:'Ultra', windows:[], reason:'unavailable' });
});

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

test('a successful usage reply cannot leave a worker alive with a dangling SDK handle', { timeout: 5000 }, async t => {
  const { client } = fixture(t, `
    export function query() { return {
      accountInfo: async () => ({}),
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({rate_limits:{five_hour:{utilization:8}}}),
      close() { setInterval(()=>{}, 60_000); }
    }; }
  `);
  const exit = Promise.withResolvers();
  function observe(worker) {
    worker.once('message', reply => {
      if (reply?.windows?.[0]?.usedPercent !== 8) return;
      t.after(() => worker.terminate());
      worker.once('exit', exit.resolve);
    });
  }
  process.on('worker', observe);
  t.after(() => process.off('worker', observe));
  assert.equal((await client.read()).windows[0].usedPercent, 8);
  await exit.promise;
});

test('cancelling a stuck account lookup closes its query and a new check runs independently', async t => {
  const { client, home } = fixture(t, `
    import { existsSync, writeFileSync } from 'node:fs';
    export function query() {
      const marker = process.env.HOME + '/reading';
      const first = !existsSync(marker);
      return {
        async accountInfo() {
          if (!first) return {email:'next@example.org'};
          writeFileSync(marker,'');
          await new Promise(()=>{});
        },
        close() { if (first) writeFileSync(process.env.HOME+'/cancelled',''); }
      };
    }
  `);
  const started = path.join(home,'reading');
  const closed = path.join(home,'cancelled');
  const pending = client.read();
  for (let i=0; i<200 && !existsSync(started); i++) await wait(10);
  assert.ok(existsSync(started));
  client.cancel();
  const next = client.read();
  assert.deepEqual(await pending, {email:null,windows:[],reason:'unavailable'});
  assert.equal((await next).email,'next@example.org');
  for (let i=0; i<200 && !existsSync(closed); i++) await wait(10);
  assert.ok(existsSync(closed));
});
