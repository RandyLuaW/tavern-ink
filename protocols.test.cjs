'use strict';
// Multi-protocol gateway, provider storage and test-connection coverage. All
// network peers are loopback mocks with synthetic keys; no real provider is
// contacted and temporary provider files are removed after each test.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { once } = require('node:events');
const { invoke, PublicError } = require('./gateway.cjs');
const protocols = require('./protocols.cjs');
const { createProviders } = require('./providers.cjs');
const { createServer } = require('./server.cjs');

const secret = 'synthetic-probe-key-12345';

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

async function mock(t, respond) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : null;
    const call = { method: req.method, url: req.url, headers: req.headers, body };
    calls.push(call);
    await respond(req, res, call, calls.length - 1);
  });
  const origin = await listen(t, server);
  return { origin, calls };
}

async function tempDir(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'tavern-ink-protocols-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('协议别名归一与 Gemini 官方/兼容请求头区分，未知协议被拒绝', () => {
  for (const alias of ['gemini', 'google', 'google-compat', 'gemini-compat', 'GOOGLE-COMPATIBLE']) {
    assert.equal(protocols.canonicalProtocol(alias), 'gemini');
  }
  for (const alias of ['chat', 'openai-chat', 'grok', 'deepseek', 'glm', 'kimi']) {
    assert.equal(protocols.canonicalProtocol(alias), 'chat');
  }
  assert.equal(protocols.canonicalProtocol('responses'), 'responses');
  assert.equal(protocols.canonicalProtocol('anthropic'), 'anthropic');
  assert.throws(() => protocols.canonicalProtocol('unrelated'), /接口协议/);

  const official = protocols.headers({
    protocol: 'gemini', key: secret, endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/x:generateContent',
  });
  assert.equal(official['x-goog-api-key'], secret);
  assert.equal(official.Authorization, undefined);
  assert.equal(official['Content-Type'], 'application/json');

  const compat = protocols.headers({
    protocol: 'gemini', key: secret, endpoint: 'https://relay.example.invalid/v1beta/models/x:generateContent',
  });
  assert.equal(compat['x-goog-api-key'], secret);
  assert.equal(compat.Authorization, 'Bearer ' + secret);

  const anthropic = protocols.headers({ protocol: 'anthropic', key: secret, endpoint: 'https://api.anthropic.com/v1/messages' });
  assert.equal(anthropic['x-api-key'], secret);
  assert.equal(anthropic['anthropic-version'], '2023-06-01');
  assert.equal(anthropic.authorization, undefined);

  assert.equal(protocols.request({ model: 'm', protocol: 'anthropic', effort: 'high', output: 1234 }, 's', 'u').max_tokens, 1234);
  assert.equal(protocols.request({ model: 'm', protocol: 'anthropic' }, 's', 'u').max_tokens, 4096);
  const gemini = protocols.request({ model: 'm', protocol: 'gemini', output: 777 }, '系统', '输入');
  assert.deepEqual(gemini.systemInstruction, { parts: [{ text: '系统' }] });
  assert.deepEqual(gemini.contents, [{ role: 'user', parts: [{ text: '输入' }] }]);
  assert.deepEqual(gemini.generationConfig, { maxOutputTokens: 777 });
  assert.equal(protocols.request({ model: 'm', protocol: 'gemini' }, 's', 'u').generationConfig, undefined);
});

test('网关按协议构造请求、使用正确鉴权与模型路径并解析 Anthropic / Gemini 响应', async t => {
  const upstream = await mock(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/v1/messages')) {
      return res.end(JSON.stringify({
        type: 'message', stop_reason: 'end_turn',
        content: [{ type: 'thinking', thinking: '内部推理' }, { type: 'text', text: '米拉' }],
      }));
    }
    if (req.url.includes(':generateContent')) {
      return res.end(JSON.stringify({
        candidates: [{
          finishReason: 'STOP',
          content: { parts: [{ text: '内部思考', thought: true }, { text: '米拉' }] },
        }],
      }));
    }
    if (req.url.endsWith('/responses')) {
      return res.end(JSON.stringify({
        status: 'completed',
        output: [{ type: 'message', status: 'completed', content: [{ type: 'output_text', text: '米拉' }] }],
      }));
    }
    if (req.url.endsWith('/chat/completions')) {
      return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '米拉' } }] }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  const base = { model: 'demo-model', key: secret, effort: 'auto', context: '', output: '' };

  const cases = [
    {
      profile: { ...base, protocol: 'chat', endpoint: upstream.origin + '/v1/chat/completions' },
      path: '/v1/chat/completions',
    },
    {
      profile: { ...base, protocol: 'responses', endpoint: upstream.origin + '/v1/responses' },
      path: '/v1/responses',
    },
    {
      profile: { ...base, protocol: 'anthropic', endpoint: upstream.origin + '/v1/messages' },
      path: '/v1/messages',
    },
    {
      profile: { ...base, protocol: 'gemini', endpoint: upstream.origin + '/v1beta/models/gemini-test:generateContent', model: 'gemini-test' },
      path: '/v1beta/models/gemini-test:generateContent',
    },
    {
      profile: { ...base, protocol: 'gemini', endpoint: upstream.origin + '/compat/v1beta/models/gemini-compat:generateContent', model: 'models/gemini-compat', output: 2000 },
      path: '/compat/v1beta/models/gemini-compat:generateContent',
    },
    ...['grok', 'deepseek', 'glm', 'kimi'].map((preset, i) => ({
      profile: { ...base, protocol: preset, endpoint: upstream.origin + '/' + preset + '/v' + (i + 1) + '/chat/completions', model: preset + '-model' },
      path: '/' + preset + '/v' + (i + 1) + '/chat/completions',
    })),
  ];

  for (const item of cases) {
    upstream.calls.length = 0;
    const text = await invoke(item.profile, '系统提示', '用户输入');
    assert.equal(text, '米拉', item.profile.protocol + ' ' + item.path);
    assert.equal(upstream.calls.length, 1);
    const { url, headers, body } = upstream.calls[0];
    assert.equal(url, item.path);
    assert.ok(!JSON.stringify(body).includes(secret), '请求正文不得携带密钥');
    const family = protocols.protocolFamily(item.profile.protocol);
    if (family === 'openai-chat' || family === 'openai-responses') {
      assert.equal(headers.authorization, 'Bearer ' + secret);
      assert.equal(headers['x-api-key'], undefined);
    } else if (family === 'anthropic') {
      assert.equal(headers['x-api-key'], secret);
      assert.equal(headers['anthropic-version'], '2023-06-01');
      assert.equal(headers.authorization, undefined);
      assert.equal(body.model, 'demo-model');
      assert.equal(body.max_tokens, 4096);
      assert.equal(body.system, '系统提示');
      assert.deepEqual(body.messages, [{ role: 'user', content: '用户输入' }]);
    } else {
      assert.equal(headers['x-goog-api-key'], secret);
      assert.equal(body.contents[0].parts[0].text, '用户输入');
      assert.equal(body.systemInstruction.parts[0].text, '系统提示');
    }
    if (item.profile.protocol === 'gemini' && item.profile.output) {
      assert.deepEqual(body.generationConfig, { maxOutputTokens: 2000 });
    }
    if (family === 'openai-chat') {
      assert.equal(body.model, item.profile.model);
      assert.equal(body.stream, false);
      assert.deepEqual(body.messages.map(x => x.role), ['system', 'user']);
    }
    if (family === 'openai-responses') {
      assert.equal(body.model, 'demo-model');
      assert.equal(body.store, false);
      assert.deepEqual(body.input.map(x => x.role), ['system', 'user']);
    }
  }
});

test('Anthropic 与 Gemini 的截断、拦截、未完成和空文本响应均转为可读错误且不回显正文', () => {
  const anthropicBad = [
    [{ stop_reason: 'max_tokens', content: [{ type: 'text', text: '部分正文' }] }, /截断/],
    [{ stop_reason: 'refusal', content: [{ type: 'refusal', refusal: '部分正文' }] }, /过滤器/],
    [{ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'x', name: 'y' }] }, /未完成/],
    [{ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '只有思考' }] }, /有效译文/],
    [[], /格式/],
  ];
  for (const [payload, expected] of anthropicBad) {
    assert.throws(() => protocols.parseResponse('anthropic', payload), error => {
      assert.ok(error instanceof PublicError);
      assert.equal(error.status, 502);
      assert.match(error.message, expected);
      assert.ok(!error.message.includes('部分正文'));
      return true;
    });
  }
  const geminiBad = [
    [{ promptFeedback: { blockReason: 'SAFETY' }, candidates: [] }, /过滤器/],
    [{ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '部分正文' }] } }] }, /截断/],
    [{ candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: '部分正文' }] } }] }, /过滤器/],
    [{ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '部分正文', thought: true }] } }] }, /有效译文/],
    [{ candidates: [] }, /有效译文/],
  ];
  for (const [payload, expected] of geminiBad) {
    assert.throws(() => protocols.parseResponse('gemini', payload), error => {
      assert.ok(error instanceof PublicError);
      assert.equal(error.status, 502);
      assert.match(error.message, expected);
      assert.ok(!error.message.includes('部分正文'));
      return true;
    });
  }
});

test('商源存储支持新协议、超时毫秒字段与旧配置兼容，超时不会退回固定 180 秒', async t => {
  const dir = await tempDir(t);
  const svc = createProviders({ dir });
  const saved = await svc.save({
    profiles: [
      {
        id: 'claude', name: 'Claude', protocol: 'anthropic',
        endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-test',
        timeoutMs: 600000, key: '',
      },
      {
        id: 'gem', name: 'Gemini', protocol: 'google',
        endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent',
        model: 'models/gemini-test', timeoutSeconds: 420, key: '',
      },
      {
        id: 'ds', name: 'DeepSeek', protocol: 'deepseek',
        endpoint: 'https://api.deepseek.com/v1/chat/completions', model: 'deepseek-test', key: '',
      },
      {
        id: 'custom-gem', name: '第三方 Gemini', protocol: 'google-compat',
        endpoint: 'https://relay.example.invalid/proxy/v1beta', model: 'custom-model', timeoutMs: 5000, key: '',
      },
    ],
    routes: { translate: 'ds', analysis: 'claude', refine: 'gem', research: 'custom-gem' },
  });
  assert.equal(saved.profiles[0].endpoint, 'https://api.anthropic.com/v1');
  assert.equal(saved.profiles[0].timeoutMs, 600000);
  assert.equal(saved.profiles[1].protocol, 'gemini');
  assert.equal(saved.profiles[1].endpoint, 'https://generativelanguage.googleapis.com/v1beta');
  assert.equal(saved.profiles[1].timeoutMs, 420000);
  assert.equal(saved.profiles[2].protocol, 'chat');
  assert.equal(saved.profiles[2].endpoint, 'https://api.deepseek.com/v1');
  assert.equal(saved.profiles[2].timeoutMs, 180000);
  assert.equal(saved.profiles[3].protocol, 'gemini');
  assert.equal(saved.profiles[3].endpoint, 'https://relay.example.invalid/proxy/v1beta');
  assert.equal(saved.profiles[3].timeoutMs, 5000);

  const analysis = await svc.resolve('analysis');
  assert.equal(analysis.endpoint, 'https://api.anthropic.com/v1/messages');
  assert.equal(analysis.timeoutMs, 600000);
  const refine = await svc.resolve('refine');
  assert.equal(refine.endpoint, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
  assert.equal(refine.timeoutMs, 420000);
  const research = await svc.resolve('research');
  assert.equal(research.endpoint, 'https://relay.example.invalid/proxy/v1beta/models/custom-model:generateContent');

  // Old frontends that omit timeoutMs must not reset an existing configured timeout.
  await svc.save({
    profiles: [{
      id: 'claude', name: 'Claude', protocol: 'anthropic',
      endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-test',
    }],
    routes: { analysis: 'claude' },
  });
  assert.equal((await svc.resolve('analysis')).timeoutMs, 600000);

  // Legacy version 1 file without timeoutMs or new protocols still loads as chat + 180s.
  const legacyDir = await tempDir(t);
  await fs.writeFile(join(legacyDir, 'providers.json'), JSON.stringify({
    version: 1,
    profiles: [{
      id: 'old', name: '旧商源', endpoint: 'https://api.openai.com/v1/chat/completions',
      model: 'gpt-test', protocol: 'chat', effort: 'auto', context: '', output: '', sealed: '',
    }],
    routes: { translate: 'old' },
  }));
  const legacy = createProviders({ dir: legacyDir });
  const legacyProfile = (await legacy.get()).profiles[0];
  assert.equal(legacyProfile.timeoutMs, 180000);
  assert.equal(legacyProfile.endpoint, 'https://api.openai.com/v1');
  const legacyResolved = await legacy.resolve('translate');
  assert.equal(legacyResolved.endpoint, 'https://api.openai.com/v1/chat/completions');
  assert.equal(legacyResolved.timeoutMs, 180000);

  for (const bad of [
    { timeoutMs: 4999 }, { timeoutMs: 3600001 }, { timeoutMs: 180.5 },
    { timeoutMs: undefined, timeoutSeconds: 4 }, { timeoutMs: undefined, timeoutSeconds: 3601 },
    { timeoutMs: undefined, timeoutSeconds: 12.5 },
  ]) {
    await assert.rejects(svc.save({ profiles: [{ ...saved.profiles[0], ...bad }] }), /5 至 3600 秒/);
  }
  for (const value of [5000, 3600000]) {
    const ok = await svc.save({ profiles: [{ ...saved.profiles[0], timeoutMs: value }] });
    assert.equal(ok.profiles[0].timeoutMs, value);
  }
});

test('模型发现按协议发送鉴权并归一 Gemini models/ 名称', async t => {
  const upstream = await mock(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') {
      return res.end(JSON.stringify({ data: [{ id: 'claude-b' }, { id: 'claude-a' }, { id: secret }] }));
    }
    if (req.url === '/v1beta/models') {
      return res.end(JSON.stringify({ models: [{ name: 'models/gemini-b' }, { name: 'models/gemini-a' }, { name: 'models/echo-' + secret }] }));
    }
    if (req.url === '/custom/v1beta/models') {
      return res.end(JSON.stringify({ models: [{ name: 'models/custom-one' }] }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  const dir = await tempDir(t);
  const svc = createProviders({ dir });

  assert.deepEqual(
    await svc.models({ id: 'probe-a', endpoint: upstream.origin + '/v1/messages', protocol: 'anthropic', key: secret }),
    { models: ['claude-a', 'claude-b'] },
  );
  assert.deepEqual(
    await svc.models({ id: 'probe-g', endpoint: upstream.origin + '/v1beta/models/gemini-test:generateContent', protocol: 'gemini', key: secret }),
    { models: ['gemini-a', 'gemini-b'] },
  );
  assert.deepEqual(
    await svc.models({ id: 'probe-c', endpoint: upstream.origin + '/custom/v1beta', protocol: 'google-compat', key: secret }),
    { models: ['custom-one'] },
  );
  const [anthropicCall, geminiCall, customCall] = upstream.calls;
  assert.equal(anthropicCall.url, '/v1/models');
  assert.equal(anthropicCall.headers['x-api-key'], secret);
  assert.equal(anthropicCall.headers['anthropic-version'], '2023-06-01');
  assert.equal(anthropicCall.headers.authorization, undefined);
  assert.equal(geminiCall.url, '/v1beta/models');
  assert.equal(geminiCall.headers['x-goog-api-key'], secret);
  assert.equal(customCall.url, '/custom/v1beta/models');
  assert.equal(customCall.headers['x-goog-api-key'], secret);
  assert.equal(customCall.headers.authorization, 'Bearer ' + secret);
});

test('测试连接：四种协议与 Gemini 兼容走短请求，支持草稿密钥并返回耗时，不保存配置', async t => {
  const upstream = await mock(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/messages') {
      return res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'OK' }] }));
    }
    if (req.url.endsWith(':generateContent')) {
      return res.end(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'OK' }] } }] }));
    }
    if (req.url === '/v1/responses') return res.end(JSON.stringify({ output_text: 'OK' }));
    if (req.url === '/v1/chat/completions') {
      return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  const dir = await tempDir(t);
  const store = createProviders({ dir });
  const local = await listen(t, createServer({ store }));
  const post = (route, data) => fetch(local + route, {
    method: 'POST', headers: { Origin: local, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });

  const cases = [
    {
      id: 'p-chat', protocol: 'chat', endpoint: upstream.origin + '/v1/chat/completions', model: 'demo',
      path: '/v1/chat/completions',
    },
    {
      id: 'p-resp', protocol: 'responses', endpoint: upstream.origin + '/v1/responses', model: 'demo',
      path: '/v1/responses',
    },
    {
      id: 'p-anth', protocol: 'anthropic', endpoint: upstream.origin + '/v1/messages', model: 'claude-demo',
      path: '/v1/messages',
    },
    {
      id: 'p-gem', protocol: 'gemini', endpoint: upstream.origin + '/v1beta/models/gemini-demo:generateContent', model: 'gemini-demo',
      path: '/v1beta/models/gemini-demo:generateContent',
    },
    {
      id: 'p-gem-c', protocol: 'gemini', endpoint: upstream.origin + '/compat/v1beta', model: 'custom-demo',
      path: '/compat/v1beta/models/custom-demo:generateContent',
    },
  ];
  for (const item of cases) {
    upstream.calls.length = 0;
    const response = await post('/profiles/test', {
      id: item.id, name: '测试草稿', endpoint: item.endpoint, protocol: item.protocol, model: item.model,
      effort: 'high', context: null, output: null, timeoutMs: 300000, key: secret,
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true, item.protocol + ' 测试连接应成功');
    assert.equal(body.message, '连接成功。');
    assert.ok(Number.isFinite(body.latencyMs) && body.latencyMs >= 0);
    assert.ok(Number.isFinite(body.elapsedMs) && body.elapsedMs >= 0);
    assert.equal(upstream.calls.length, 1, '探活只发一次请求');
    const call = upstream.calls[0];
    assert.equal(call.url, item.path);
    assert.equal(call.headers.authorization?.includes(secret) || call.headers['x-api-key'] === secret || call.headers['x-goog-api-key'] === secret, true);
    const raw = JSON.stringify(call.body);
    assert.ok(!raw.includes(secret));
    if (item.protocol !== 'gemini') assert.equal(call.body.model, item.model);
    if (item.protocol === 'anthropic') assert.equal(call.body.max_tokens, 512);
    if (item.protocol === 'gemini') {
      assert.equal(call.body.generationConfig.maxOutputTokens, 512);
      assert.ok(call.body.contents[0].parts[0].text);
    }
    if (item.protocol === 'chat' || item.protocol === 'responses') {
      const messages = call.body.messages || call.body.input;
      assert.equal(messages.length, 2);
      assert.ok(messages[1].content.length <= 16);
    }
  }
  assert.deepEqual(await store.get(), { profiles: [], routes: { translate: '', analysis: '', refine: '', research: '' } });

  // A saved profile supplies missing fields and its configured timeout; no key is needed for this mock.
  const saved = await post('/profiles/save', {
    profiles: [{
      id: 'saved-gem', name: '已保存 Gemini', protocol: 'gemini',
      endpoint: upstream.origin + '/v1beta/models/gemini-saved:generateContent',
      model: 'models/gemini-saved', timeoutMs: 240000,
    }],
  });
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  assert.equal(savedBody.profiles[0].endpoint, upstream.origin + '/v1beta');
  assert.equal(savedBody.profiles[0].timeoutMs, 240000);
  upstream.calls.length = 0;
  const fallback = await post('/profiles/test', { id: 'saved-gem', endpoint: upstream.origin + '/v1beta' });
  assert.equal(fallback.status, 200);
  assert.equal((await fallback.json()).ok, true);
  assert.equal(upstream.calls[0].url, '/v1beta/models/gemini-saved:generateContent');
});

test('测试连接：上游拒绝返回 HTTP 200 ok:false 与可读原因，配置错误返回 4xx 且不回显密钥', async t => {
  let status = 401;
  const upstream = await mock(t, (req, res) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'upstream body must not leak ' + secret }));
  });
  const dir = await tempDir(t);
  const store = createProviders({ dir });
  const local = await listen(t, createServer({ store }));
  const post = (data) => fetch(local + '/profiles/test', {
    method: 'POST', headers: { Origin: local, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const draft = {
    id: 'fail-draft', name: '失败测试', protocol: 'chat',
    endpoint: upstream.origin + '/v1/chat/completions', model: 'demo', timeoutMs: 30000, key: secret,
  };

  for (const [code, pattern] of [[401, /密钥/], [403, /密钥/], [429, /限流|额度/]]) {
    status = code;
    upstream.calls.length = 0;
    const response = await post(draft);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, false);
    assert.match(body.error, pattern);
    assert.ok(Number.isFinite(body.latencyMs) && body.latencyMs >= 0);
    assert.ok(!JSON.stringify(body).includes(secret));
    assert.equal(upstream.calls.length, 1);
  }

  upstream.calls.length = 0;
  for (const invalid of [
    { ...draft, model: '' },
    { ...draft, endpoint: 'http://example.invalid/v1' },
    { ...draft, protocol: 'unrelated' },
    { ...draft, timeoutMs: 4999 },
  ]) {
    const response = await post(invalid);
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.ok(body.error);
    assert.ok(!JSON.stringify(body).includes(secret));
  }
  assert.equal(upstream.calls.length, 0, '参数校验失败不得发起上游请求');
  assert.deepEqual(await store.get(), { profiles: [], routes: { translate: '', analysis: '', refine: '', research: '' } });
});

test('批量翻译与整卡分析沿用各商源超时（含超过 180 秒的值），本地模拟上游成功返回', async t => {
  const upstream = await mock(t, (req, res, call) => {
    const user = call.body.messages?.at(-1)?.content ?? call.body.input?.at(-1)?.content
      ?? call.body.contents?.[0]?.parts?.[0]?.text ?? '';
    const reply = String(user).includes('Mira')
      ? '米拉'
      : JSON.stringify({ summary: '河门镇', terms: [] });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/v1/messages')) {
      return res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: reply }] }));
    }
    if (req.url.includes(':generateContent')) {
      return res.end(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: reply }] } }] }));
    }
    if (req.url === '/v1/responses') return res.end(JSON.stringify({ output_text: reply }));
    return res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: reply } }] }));
  });
  let current = null;
  const store = { resolve: async () => current };
  const local = await listen(t, createServer({ store })); // no server timeout override: profile value must rule
  const post = (route, data) => fetch(local + route, {
    method: 'POST', headers: { Origin: local, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const endpoints = [
    { protocol: 'chat', path: '/v1/chat/completions' },
    { protocol: 'responses', path: '/v1/responses' },
    { protocol: 'anthropic', path: '/v1/messages' },
    { protocol: 'gemini', path: '/v1beta/models/demo:generateContent' },
  ];
  for (const item of endpoints) {
    const timeoutMs = item.protocol === 'gemini' ? 3600000 : 420000;
    const endpoint = upstream.origin + item.path;
    current = {
      id: 'local', name: '本地模拟', model: 'demo', protocol: item.protocol, effort: 'auto',
      context: '', output: '', key: secret, timeoutMs, endpoint,
    };
    upstream.calls.length = 0;
    const response = await post('/translate/batch', {
      routeId: 'local', routeModel: 'demo', routeEndpoint: upstream.origin, trace: true,
      items: [{ id: 0, text: 'Mira', terms: 'Mira=米拉' }], batchSize: 1, concurrency: 1,
    });
    assert.equal(response.status, 200);
    const lines = (await response.text()).trim().split('\n').map(JSON.parse);
    assert.deepEqual(lines.at(-1).result, { completed: 1, failed: 0, skipped: 0 });
    assert.equal(lines.find(e => e.type === 'request').request.timeoutMs, timeoutMs);
    assert.equal(upstream.calls.length, 1);

    if (item.protocol === 'chat') {
      current = { ...current, timeoutMs: 600000 };
      upstream.calls.length = 0;
      const glossary = await post('/glossary', {
        task: 'analysis', segments: ['河门镇有一座灯塔。'], routeId: 'local',
        routeModel: 'demo', routeEndpoint: upstream.origin, trace: true,
      });
      assert.equal(glossary.status, 200);
      const rows = (await glossary.text()).trim().split('\n').map(JSON.parse);
      assert.equal(rows.find(e => e.type === 'request').request.timeoutMs, 600000);
      assert.equal(rows.at(-1).result.summary, '河门镇');
      assert.equal(upstream.calls.length, 1);
    }
  }
});

test('测试连接沿用已保存密钥（Windows DPAPI），不保存测试草稿也不回显明文', { skip: process.platform !== 'win32' }, async t => {
  const upstream = await mock(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/messages') {
      return res.end(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'OK' }] }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  const dir = await tempDir(t);
  const store = createProviders({ dir });
  const local = await listen(t, createServer({ store }));
  const post = (route, data) => fetch(local + route, {
    method: 'POST', headers: { Origin: local, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const savedResponse = await post('/profiles/save', {
    profiles: [{
      id: 'saved-key', name: '已保存密钥', protocol: 'anthropic',
      endpoint: upstream.origin + '/v1/messages', model: 'claude-saved', timeoutMs: 240000, key: secret,
    }],
  });
  assert.equal(savedResponse.status, 200);
  const savedText = await savedResponse.text();
  assert.ok(!savedText.includes(secret));
  const saved = JSON.parse(savedText);
  assert.equal(saved.profiles[0].hasKey, true);

  const response = await post('/profiles/test', { id: 'saved-key', endpoint: upstream.origin + '/v1/messages' });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.ok, true);
  assert.equal(upstream.calls.length, 1);
  assert.equal(upstream.calls[0].headers['x-api-key'], secret);
  assert.equal(upstream.calls[0].body.max_tokens, 512);
  assert.ok(!JSON.stringify(result).includes(secret));
  const after = await store.get();
  assert.equal(after.profiles.length, 1);
  assert.equal(after.profiles[0].timeoutMs, 240000);
  assert.ok(!JSON.stringify(after).includes(secret));
});

test('单次网关调用按配置超时中止并返回 504，不重试', async t => {
  let hits = 0;
  const upstream = await mock(t, () => { hits++; /* hold forever */ });
  const profile = {
    model: 'demo', protocol: 'gemini', key: secret, effort: 'auto', endpoint: upstream.origin + '/v1beta/models/demo:generateContent',
  };
  await assert.rejects(invoke(profile, 's', 'u', { timeoutMs: 80 }), error => {
    assert.ok(error instanceof PublicError);
    assert.equal(error.status, 504);
    assert.match(error.message, /超时/);
    return true;
  });
  assert.equal(hits, 1);
});
