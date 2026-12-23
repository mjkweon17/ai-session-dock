'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCodexUsage } = require('../src/codex');

function server() {
  const fs = require('node:fs');
  const lines = require('node:readline').createInterface({ input: process.stdin });
  const replies = JSON.parse(process.env.REPLIES);
  lines.on('line', line => {
    const { id, method, params } = JSON.parse(line);
    fs.appendFileSync('requests', JSON.stringify({ method, params }) + '\n');
    if (method === 'initialized') return;
    const result = method === 'initialize' ? {} : replies[method];
    if (result === 'wait') return;
    if (result === 'error') {
      console.log(JSON.stringify({ id, error: { message: 'SECRET' } }));
    } else {
      console.log(JSON.stringify({ id, result }));
    }
  });
}

const account = { type: 'chatgpt', email: 'example@example.org', planType: 'ignored' };
const primary = { windowDurationMins: 300, usedPercent: 0, resetsAt: 1900000000 };
const secondary = { windowDurationMins: 10080, usedPercent: 65.25, resetsAt: 1900600000 };
const weekly = { minutes: 10080, usedPercent: 65.25, resetsAt: 1900600000 };

function fixture(t, auth, limits) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-usage-'));
  fs.writeFileSync(path.join(cwd, 'app-server'), '(' + server.toString() + ')();');
  const replies = { 'account/read': auth, 'account/rateLimits/read': limits };
  const reader = createCodexUsage({ binary: process.execPath, cwd, env: { HOME: cwd, REPLIES: JSON.stringify(replies) } });
  t.after(() => {
    reader.dispose();
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  function requests() {
    const file = path.join(cwd, 'requests');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  }
  return { reader, requests };
}

test('reads only account and quota, coalesces calls and prefers the Codex bucket over another model', async t => {
  const { reader, requests } = fixture(t, { account }, {
    rateLimits: { limitId: 'another', primary: { ...primary, usedPercent: 99 } },
    rateLimitsByLimitId: { codex: { limitId: 'codex', primary, secondary, credits: { balance: 'SECRET' } } },
  });
  const result = reader.read();
  assert.equal(result, reader.read());
  assert.deepEqual(await result, {
    email: account.email, windows: [{ minutes: 300, usedPercent: 0, resetsAt: 1900000000 }, weekly]
  });
  assert.deepEqual(requests().map(request => request.method), ['initialize', 'initialized', 'account/read', 'account/rateLimits/read']);
  assert.deepEqual(requests()[2].params, { refreshToken: false });
  await reader.read();
  assert.equal(requests().length, 8);
});

test('retains a weekly-only limit when email and short-term quota are absent', async t => {
  const { reader } = fixture(t, { account: { type: 'chatgpt', email: null } }, { rateLimits: { primary: secondary } });
  assert.deepEqual(await reader.read(), { email: null, windows: [weekly] });
});

test('uses actual window lengths and never converts missing or invalid values to full remaining quota', async t => {
  const { reader } = fixture(t, { account }, { rateLimits: {
    primary: { windowDurationMins: 60, usedPercent: 100, resetsAt: null },
    secondary: { windowDurationMins: 300, usedPercent: null, resetsAt: 1900000000 },
  } });
  assert.deepEqual(await reader.read(), { email: account.email, windows: [
    { minutes: 60, usedPercent: 100, resetsAt: null },
    { minutes: 300, usedPercent: null, resetsAt: 1900000000 },
  ] });
  const invalid = fixture(t, { account }, { rateLimits: {
    primary: { ...primary, usedPercent: 101, resetsAt: 1900000000000 }, secondary: { ...secondary, windowDurationMins: null },
  } });
  assert.deepEqual(await invalid.reader.read(), { email: account.email, windows: [
    { minutes: 300, usedPercent: null, resetsAt: null },
  ], reason: 'unavailable' });
});

test('does not query quota for signed-out, unsupported or invalid accounts', async t => {
  for (const [auth, reason] of [[{ account: null }, 'login'], [{ account: {type:'apiKey'} }, 'unsupported'], ['error', 'unavailable']]) {
    const { reader, requests } = fixture(t, auth);
    assert.deepEqual(await reader.read(), { email: null, windows: [], reason });
    assert.equal(requests().length, 3);
  }
});

test('offline failure or unrelated buckets preserve only the account email', async t => {
  for (const limits of ['error', { rateLimits: { limitId: 'other', primary }, rateLimitsByLimitId: {} }]) {
    const { reader } = fixture(t, { account }, limits);
    assert.deepEqual(await reader.read(), { email: account.email, windows: [], reason: 'unavailable' });
  }
});

test('dispose stops the in-flight process and prevents reactivation', { timeout: 6000 }, async t => {
  const { reader, requests } = fixture(t, { account }, 'wait');
  const result = reader.read();
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && requests().length < 4) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(requests().length, 4);
  reader.dispose();
  assert.equal((await result).reason, 'unavailable');
  assert.equal((await reader.read()).reason, 'unavailable');
  assert.equal(requests().length, 4);
});
