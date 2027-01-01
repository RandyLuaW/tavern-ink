'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { createServer } = require('./server.cjs');

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return 'http://127.0.0.1:' + server.address().port;
}

async function setup(t, handle, options) {
  const local = await listen(t, createServer(options));
  const mock = await listen(t, http.createServer(handle));
  const endpoint = mock + '/v1/chat/completions';
  const sample = { endpoint, model: 'test', text: 'Meet ⟦T0⟧', terms: 'Meet=结识', key: 'mock-key' };
  function post(data = sample, headers = {}) {
    return fetch(local + '/translate', {
      method: 'POST',
      headers: { Origin: local, 'Content-Type': 'application/json; charset=utf-8', ...headers },
      body: typeof data === 'string' ? data : JSON.stringify(data),
    });
  }
  return { local, sample, post };
}

test('按 Chat Completions 协议转发，术语与原文作为数据，密钥仅在请求头', async t => {
  const captured = [];
  const { post, sample } = await setup(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    captured.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) });
    res.end(JSON.stringify({ choices: [{ message: { content: '结识 ⟦T0⟧\n' }, finish_reason: 'stop' }] }));
  });
  const result = await post();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), { translation: '结识 ⟦T0⟧\n' });
  const { url, auth, body } = captured[0];
  assert.equal(url, '/v1/chat/completions');
  assert.equal(auth, 'Bearer ' + sample.key);
  assert.equal(body.model, sample.model);
  assert.equal(body.stream, false);
  assert.ok(!('max_tokens' in body) && !('max_completion_tokens' in body));
  assert.deepEqual(body.messages.map(m => m.role), ['system', 'user']);
  assert.match(body.messages[0].content, /简体中文/);
  assert.deepEqual(JSON.parse(body.messages[1].content), { text: sample.text, terms: sample.terms });
  assert.ok(!JSON.stringify(body).includes(sample.key));
  await post({ ...sample, key: undefined, terms: undefined });
  assert.equal(captured[1].auth, undefined);
});

test('仅提供固定静态资源与同源 JSON 接口，拒绝无效地址、字段和过大请求', async t => {
  let calls = 0;
  const { local, sample, post } = await setup(t, (_, res) => { calls++; res.end(); });
  for (const path of ['/server.cjs', '/start.cmd', '/server.test.cjs', '/server.profiles.test.cjs', '/limits.test.cjs', '/providers.cjs']) {
    assert.equal((await fetch(local + path)).status, 404);
  }
  const request = http.get(local, { headers: { Host: 'localhost' } });
  const [response] = await once(request, 'response');
  response.resume();
  assert.equal(response.statusCode, 403);
  assert.equal((await fetch(local + '/translate')).status, 405);
  assert.equal((await post(sample, { Origin: 'null' })).status, 403);
  assert.equal((await post(sample, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('{')).status, 400);
  assert.equal((await post({ ...sample, text: 'a'.repeat(1024 * 1024) })).status, 413);
  for (const invalid of [
    { endpoint: 'http://example.invalid/chat/completions' }, { endpoint: 'file:///chat/completions' },
    { endpoint: local + '/other' }, { endpoint: 'https://user@example.invalid/chat/completions' },
    { text: '' }, { model: ' ' }, { key: 'invalid\n' }, { terms: [] },
  ]) assert.equal((await post({ ...sample, ...invalid })).status, 400);
  assert.equal(calls, 0);
});

test('拒绝重定向、错误响应和截断译文，错误信息不回显模型内容', async t => {
  const failures = [
    [302, 'ignored', /重定向/], [401, 'mock-key', /密钥/], [429, 'ignored', /额度/],
    [500, 'ignored', /HTTP 500/], [200, 'malformed', /格式/], [200, '{}', /有效译文/],
    [200, '{"choices":[{"finish_reason":"length","message":{"content":"部分内容"}}]}', /截断/],
  ];
  let count = 0;
  const { post } = await setup(t, (req, res) => {
    const [status, body] = failures[count++];
    res.writeHead(status, { Location: '/never' });
    res.end(body);
  });
  for (const [status, , expected] of failures) {
    const result = await post();
    assert.equal(result.status, status === 429 ? 429 : 502);
    const { error } = await result.json();
    assert.match(error, expected);
    assert.doesNotMatch(error, /mock-key|部分内容/);
  }
  assert.equal(count, failures.length);
});

test('超时后可继续操作', async t => {
  const { post } = await setup(t, () => {}, { timeoutMs: 50 });
  const response = await post();
  assert.equal(response.status, 504);
  assert.match((await response.json()).error, /超时/);
  assert.equal((await post({})).status, 400);
});
