'use strict';
// HTTP contract tests for the local provider-configuration endpoints. They use
// synthetic values only, temporary storage, and a loopback mock upstream.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { createServer } = require('./server.cjs');
const { createProviders } = require('./providers.cjs');

const fake = 'mock-secret-local-only-12345';
const windows = { skip: process.platform !== 'win32' };

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

async function setup(t, respond = (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '米拉' } }] }));
}) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'tavern-ink-profiles-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const calls = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    calls.push({ url: req.url, auth: req.headers.authorization, body });
    respond(req, res, body);
  });
  const endpoint = await listen(t, upstream);
  const store = createProviders({ dir, timeoutMs: 5000 });
  const local = await listen(t, createServer({ store, timeoutMs: 5000 }));
  const post = (route, data, headers = {}) => fetch(local + route, {
    method: 'POST',
    headers: { Origin: local, 'Content-Type': 'application/json; charset=utf-8', ...headers },
    body: typeof data === 'string' ? data : JSON.stringify(data),
  });
  return { dir, path: join(dir, 'providers.json'), store, calls, endpoint, local, post };
}

const entry = (endpoint, extra = {}) => ({
  id: 'one', name: '商源一', endpoint, model: 'demo', key: fake, ...extra,
});

test('商源配置接口只接受本机同源 POST JSON，未知子路径与非法配置不回显输入', async t => {
  const api = await setup(t);
  assert.equal((await fetch(api.local + '/profiles/read')).status, 405);
  assert.equal((await api.post('/profiles/read', {}, { Origin: 'http://evil.invalid' })).status, 403);
  assert.equal((await api.post('/profiles/read', {}, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await api.post('/profiles/read', '{')).status, 400);
  for (const route of ['/profiles/resolve', '/profiles/__proto__', '/profiles/constructor']) {
    assert.equal((await api.post(route, {})).status, 404);
  }
  const request = http.get(api.local + '/profiles/read', { headers: { Host: 'localhost' } });
  const [response] = await once(request, 'response');
  response.resume();
  assert.equal(response.statusCode, 403);
  const bad = await api.post('/profiles/save', {
    profiles: [{ ...entry('http://example.invalid/v1/chat/completions') }],
  });
  assert.equal(bad.status, 400);
  assert.ok(!(await bad.text()).includes(fake));
  assert.deepEqual(await (await api.post('/profiles/read', {})).json(), {
    profiles: [], routes: { translate: '', analysis: '', refine: '', research: '' },
  });
});

test('保存与读取商源配置：不回传私密内容、明文不落盘、客户端原样附加项无效', windows, async t => {
  const api = await setup(t);
  const endpoint = api.endpoint + '/v1/chat/completions';
  const saved = await api.post('/profiles/save', {
    profiles: [entry(endpoint, { sealed: 'injected-ciphertext-should-be-ignored' })],
    routes: { analysis: 'one' },
  });
  assert.equal(saved.status, 200);
  const text = await saved.text();
  assert.ok(!text.includes(fake));
  assert.ok(!text.includes('injected-ciphertext-should-be-ignored'));
  assert.ok(!text.includes('sealed'));
  const body = JSON.parse(text);
  assert.equal(body.profiles[0].hasKey, true);
  assert.equal(body.profiles[0].endpoint, api.endpoint + '/v1');
  assert.deepEqual(Object.keys(body.profiles[0]).sort(),
    ['context', 'effort', 'endpoint', 'hasKey', 'id', 'model', 'name', 'output', 'protocol', 'timeoutMs']);
  const readText = await (await api.post('/profiles/read', {})).text();
  assert.ok(!readText.includes(fake));
  assert.deepEqual(JSON.parse(readText), body);
  const file = await fs.readFile(api.path, 'utf8');
  assert.ok(!file.includes(fake));
  assert.ok(!file.includes('injected-ciphertext-should-be-ignored'));
  const stored = JSON.parse(file);
  assert.equal(typeof stored.profiles[0].sealed, 'string');
  assert.ok(stored.profiles[0].sealed.length > 20 && stored.profiles[0].sealed !== fake);
  assert.ok(!('key' in stored.profiles[0]));
  assert.deepEqual(await fs.readdir(api.dir), ['providers.json']);
  const injected = await api.post('/profiles/save', {
    profiles: [{ id: 'two', name: '商源二', endpoint, model: 'demo', key: '', sealed: 'injected-ciphertext-two' }],
  });
  assert.equal(injected.status, 200);
  assert.equal((await injected.json()).profiles[0].hasKey, false);
  assert.ok(!(await fs.readFile(api.path, 'utf8')).includes('injected-ciphertext-two'));
});

test('模型发现沿用本机保存的私密内容、过滤上游回显，且不会向其他地址发送', windows, async t => {
  const api = await setup(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') {
      // The authorized answer echoes the synthetic secret in several shapes;
      // the anonymous answer is ordinary and must pass through unchanged.
      const data = req.headers.authorization
        ? ['a', 'z', 'a', { id: 'z' }, null, {}, fake, 'prefix-' + fake]
        : ['a', 'z'];
      return res.end(JSON.stringify({ data }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  const endpoint = api.endpoint + '/v1/chat/completions';
  assert.equal((await api.post('/profiles/save', { profiles: [entry(endpoint)] })).status, 200);
  const first = await api.post('/profiles/models', { id: 'one', endpoint });
  assert.equal(first.status, 200);
  const firstText = await first.text();
  assert.deepEqual(JSON.parse(firstText), { models: ['a', 'z'] });
  assert.ok(!firstText.includes(fake));
  assert.deepEqual(api.calls.map(c => [c.url, c.auth]), [['/v1/models', 'Bearer ' + fake]]);
  const cleared = await api.post('/profiles/models', {
    id: 'one', endpoint: endpoint.replace('/chat/completions', '/responses'), clearKey: true,
  });
  assert.equal(cleared.status, 200);
  assert.deepEqual(await cleared.json(), { models: ['a', 'z'] });
  assert.equal(api.calls[1].url, '/v1/models');
  assert.equal(api.calls[1].auth, undefined);
  let otherCalls = 0;
  const other = await listen(t, http.createServer((req, res) => { otherCalls++; res.end('{}'); }));
  const moved = await api.post('/profiles/models', { id: 'one', endpoint: other + '/v1/chat/completions' });
  assert.equal(moved.status, 400);
  const movedText = await moved.text();
  assert.match(movedText, /地址已变化/);
  assert.ok(!movedText.includes(fake));
  assert.equal(otherCalls, 0);
  const still = await (await api.post('/profiles/read', {})).json();
  assert.equal(still.profiles[0].hasKey, true);
  assert.ok(api.calls.every(c => !JSON.stringify(c.body ?? '').includes(fake)));
});

test('商源参数留空时不向上游传长度限制，手动填写与清空后按保存值生效', windows, async t => {
  const api = await setup(t);
  const endpoint = api.endpoint + '/v1/chat/completions';
  const saved = await api.post('/profiles/save', { profiles: [entry(endpoint)] });
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  assert.equal(savedBody.profiles[0].context, '');
  assert.equal(savedBody.profiles[0].output, '');
  const read = await (await api.post('/profiles/read', {})).json();
  assert.equal(read.profiles[0].context, '');
  assert.equal(read.profiles[0].output, '');
  const job = p => ({
    routeId: p.id, routeModel: p.model, routeEndpoint: new URL(p.endpoint).origin,
    items: [{ id: 0, text: 'Mira', terms: 'Mira=米拉' }], batchSize: 1, concurrency: 1,
  });
  const automatic = await api.post('/translate/batch', job(read.profiles[0]));
  assert.equal(automatic.status, 200);
  await automatic.text();
  let wire = api.calls.at(-1).body;
  assert.ok(!('max_tokens' in wire) && !('max_completion_tokens' in wire) && !('max_output_tokens' in wire));

  const changed = await api.post('/profiles/save', {
    profiles: [entry(endpoint, { context: 32768, output: 4096 })], routes: read.routes,
  });
  assert.equal(changed.status, 200);
  const explicit = await changed.json();
  assert.equal(explicit.profiles[0].context, 32768);
  assert.equal(explicit.profiles[0].output, 4096);
  const reloaded = await (await api.post('/profiles/read', {})).json();
  assert.equal(reloaded.profiles[0].context, 32768);
  assert.equal(reloaded.profiles[0].output, 4096);
  const manual = await api.post('/translate/batch', job(reloaded.profiles[0]));
  assert.equal(manual.status, 200);
  await manual.text();
  wire = api.calls.at(-1).body;
  assert.equal(wire.max_tokens, 4096);

  const cleared = await api.post('/profiles/save', {
    profiles: [{ ...entry(endpoint), context: '', output: '' }], routes: read.routes,
  });
  assert.equal(cleared.status, 200);
  const clearedBody = await cleared.json();
  assert.equal(clearedBody.profiles[0].context, '');
  assert.equal(clearedBody.profiles[0].output, '');
  const again = await api.post('/translate/batch', job(clearedBody.profiles[0]));
  assert.equal(again.status, 200);
  await again.text();
  wire = api.calls.at(-1).body;
  assert.ok(!('max_tokens' in wire) && !('max_completion_tokens' in wire) && !('max_output_tokens' in wire));

  const bad = await api.post('/profiles/save', {
    profiles: [entry(endpoint, { context: 4096, output: 4096 })], routes: read.routes,
  });
  assert.equal(bad.status, 400);
  const still = await (await api.post('/profiles/read', {})).json();
  assert.equal(still.profiles[0].context, '');
  assert.equal(still.profiles[0].output, '');
});

test('批量翻译流：配置私密项只用于上游请求，事件流与上游错误均不回显', windows, async t => {
  let denied = false;
  const api = await setup(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (denied) {
      res.statusCode = 401;
      return res.end(JSON.stringify({ error: 'rejected ' + fake }));
    }
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '米拉' } }] }));
  });
  assert.equal((await api.post('/profiles/save', { profiles: [entry(api.endpoint + '/v1/chat/completions')] })).status, 200);
  const saved = await (await api.post('/profiles/read', {})).json();
  const p = saved.profiles[0];
  const job = {
    routeId: p.id, routeModel: p.model, routeEndpoint: new URL(p.endpoint).origin,
    items: [{ id: 0, text: 'Mira', terms: 'Mira=米拉' }], batchSize: 1, concurrency: 1, trace: true,
  };
  const ok = await api.post('/translate/batch', job);
  assert.equal(ok.status, 200);
  const raw = await ok.text();
  assert.ok(!raw.includes(fake));
  assert.doesNotMatch(raw, /authorization|bearer|sealed/i);
  const events = raw.trim().split('\n').map(JSON.parse);
  const request = events.find(e => e.type === 'request').request;
  assert.deepEqual(Object.keys(request).sort(), ['body', 'method', 'timeoutMs', 'url']);
  assert.equal(request.url, api.endpoint + '/v1/chat/completions');
  assert.ok(!JSON.stringify(request.body).includes(fake));
  assert.deepEqual(events.at(-1).result, { completed: 1, failed: 0, skipped: 0 });
  assert.deepEqual(api.calls.map(c => [c.url, c.auth]), [['/v1/chat/completions', 'Bearer ' + fake]]);
  denied = true;
  const rejected = await api.post('/translate/batch', job);
  assert.equal(rejected.status, 200);
  const deniedRaw = await rejected.text();
  assert.ok(!deniedRaw.includes(fake));
  assert.doesNotMatch(deniedRaw, /authorization|bearer|sealed/i);
  const deniedEvents = deniedRaw.trim().split('\n').map(JSON.parse);
  const finish = deniedEvents.find(e => e.type === 'finish');
  assert.match(finish.error, /密钥|权限/);
  assert.equal(finish.status, 502);
  assert.deepEqual(deniedEvents.at(-1).result, { completed: 0, failed: 1, skipped: 0 });
});
