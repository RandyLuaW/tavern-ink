'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, 'profiles.js'), 'utf8');

function makeUi({ store, apiHandlers } = {}) {
  const backend = store || { profiles: [], routes: {} };
  const savedPayloads = [];
  const apiCalls = [];

  class NodeEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parent = null;
      this.attributes = {};
      this._ownText = '';
      this._value = '';
      this.hidden = false;
      this.disabled = false;
      this.open = false;
      this.inert = false;
      this.className = '';
      this.onclick = null;
      this.oninput = null;
      this.onchange = null;
      this.onsubmit = null;
      this.onclose = null;
      this.oncancel = null;
      const cls = this;
      const setOf = () => new Set(String(cls.className || '').split(/\s+/).filter(Boolean));
      this.classList = {
        toggle: (name, force) => {
          const s = setOf();
          const on = force === undefined ? !s.has(name) : !!force;
          if (on) s.add(name); else s.delete(name);
          cls.className = [...s].join(' ');
        },
        add: (...names) => { const s = setOf(); names.forEach(n => s.add(n)); cls.className = [...s].join(' '); },
        remove: (...names) => { const s = setOf(); names.forEach(n => s.delete(n)); cls.className = [...s].join(' '); },
      };
    }
    get textContent() { return this._ownText + this.children.map(c => c.textContent).join(''); }
    set textContent(v) { for (const c of this.children) c.parent = null; this.children = []; this._ownText = String(v ?? ''); }
    get value() { return this._value; }
    set value(v) { this._value = String(v); }
    get valueAsNumber() { return this.value === '' || this.value == null ? NaN : Number(this.value); }
    get options() { return this.children.filter(c => c.tagName === 'OPTION'); }
    get selectedOptions() { const v = this.value; return this.options.filter(o => String(o.value) === String(v)); }
    append(...nodes) { for (const n of nodes) { if (n.parent) n.remove(); n.parent = this; this.children.push(n); } }
    add(opt) { this.append(opt); if (this.options.length === 1 && !this.value) this.value = String(opt.value); }
    replaceChildren(...nodes) { for (const c of this.children) c.parent = null; this.children = []; this._ownText = ''; this.append(...nodes); }
    remove() { if (!this.parent) return; const i = this.parent.children.indexOf(this); if (i >= 0) this.parent.children.splice(i, 1); this.parent = null; }
    setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'id') this.id = String(v); }
    getAttribute(k) { return this.attributes[k]; }
    focus() {}
    select() {}
    showModal() { this.open = true; }
    close() { if (!this.open) return; this.open = false; this.onclose?.(); }
    _all() { return this.children.flatMap(c => [c, ...c._all()]); }
  }
  class Opt extends NodeEl {
    constructor(text, value) { super('option'); this.textContent = text; this.value = String(value); }
  }
  const body = new NodeEl('body');
  const document = {
    body,
    createElement: tag => new NodeEl(tag),
    dispatchEvent: () => true,
  };
  const sandbox = {
    document, Option: Opt, Event, URL, crypto, confirm: () => true,
    setTimeout, clearTimeout, setInterval, clearInterval, console, Date, Number, Object, Symbol,
    async api(route, payload) {
      const copy = JSON.parse(JSON.stringify(payload));
      apiCalls.push([route, copy]);
      if (apiHandlers?.[route]) return apiHandlers[route](copy, apiCalls.length);
      if (route === '/profiles/models') return { models: [] };
      if (route === '/profiles/read') return JSON.parse(JSON.stringify(backend));
      if (route === '/profiles/save') {
        savedPayloads.push(copy);
        const stored = payload.profiles.map(p => ({ ...p, hasKey: Boolean(p.key), key: undefined }));
        for (const s of stored) delete s.key;
        backend.profiles = JSON.parse(JSON.stringify(stored));
        backend.routes = { ...payload.routes };
        return JSON.parse(JSON.stringify(backend));
      }
      throw new Error('unexpected api route in test: ' + route);
    },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'profiles.js' });

  const dlg = () => document.body._all().find(n => n.id === 'profilesDialog');
  function fieldInput(caption) {
    const label = dlg()._all().find(n => n.tagName === 'LABEL' && n._ownText === caption);
    assert.ok(label, '找不到字段标签：' + caption);
    return label.children.find(n => n.tagName === 'INPUT' || n.tagName === 'SELECT');
  }
  function btn(text) {
    return dlg()._all().find(n => n.tagName === 'BUTTON' && n.textContent === text);
  }
  function btnById(id) {
    return dlg()._all().find(n => n.tagName === 'BUTTON' && (n.id === id || n.attributes.id === id));
  }
  async function fill(caption, value) {
    const el = fieldInput(caption);
    el.value = value;
    el.oninput({ inputType: 'insertText' });
  }
  async function submit() {
    await dlg().onsubmit?.({ preventDefault() {} });
    const form = dlg().children.find(n => n.tagName === 'FORM');
    await form.onsubmit({ preventDefault() {} });
    return dlg();
  }
  function testStatusText() {
    return dlg()._all().find(n => String(n.className || '').split(/\s+/).includes('pi-test-status'))?.textContent || '';
  }
  function footerStatusText() {
    const form = dlg().children.find(n => n.tagName === 'FORM');
    const footer = form.children.find(n => n.className === 'pi-footer');
    return footer?._all().find(n => n.tagName === 'P')?.textContent || '';
  }
  return {
    Profiles: sandbox.Profiles, backend, savedPayloads, apiCalls, fieldInput, btn, btnById, fill, submit,
    testStatusText, footerStatusText, closeDialog: () => dlg()?.close(), dlgOpen: () => dlg()?.open,
    dlgNode: () => dlg(),
    listButtons: () => dlg()._all().filter(n => n.className.includes('pi-item')),
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('超时输入框默认 180 秒、范围 5–3600，保存为 timeoutMs 并在重开后保留', async () => {
  const ui = makeUi();
  await ui.Profiles.open();
  const t = ui.fieldInput('API 超时（秒）');
  assert.equal(t.value, '180');
  assert.equal(t.min, '5');
  assert.equal(t.max, '3600');

  await ui.fill('配置名称', '超时测试');
  await ui.fill('接口地址', 'http://127.0.0.1:25101/v1');
  await ui.fill('模型 ID', 'm1');
  await ui.fill('API 超时（秒）', '600');
  await ui.submit();
  assert.equal(ui.savedPayloads.length, 1);
  assert.equal(ui.savedPayloads[0].profiles[0].timeoutMs, 600000);

  await ui.Profiles.open();
  assert.equal(ui.fieldInput('API 超时（秒）').value, '600');
  // 同源加模型继承超时
  ui.btn('同源加模型').onclick();
  assert.equal(ui.fieldInput('API 超时（秒）').value, '600');
});

test('旧商源缺少 timeoutMs 时默认按 180 秒处理；非法超时值全部拦截且不发保存请求', async () => {
  const legacyStore = {
    profiles: [{ id: 'old1', name: '旧配置', endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-chat', protocol: 'chat', effort: 'auto', context: '', output: '' }],
    routes: { translate: 'old1', analysis: 'old1', refine: 'old1', research: 'old1' },
  };
  const ui = makeUi({ store: legacyStore });
  await ui.Profiles.open();
  assert.equal(ui.fieldInput('API 超时（秒）').value, '180');
  assert.equal(ui.fieldInput('接口协议').value, 'chat');

  for (const bad of ['', '0', '4', '3601', '-5', '12.5']) {
    await ui.fill('API 超时（秒）', bad);
    await ui.submit();
    assert.equal(ui.dlgOpen(), true, '非法超时 ' + bad + ' 不应通过保存');
    assert.equal(ui.savedPayloads.length, 0, '非法超时不应发送保存');
    assert.ok(ui.footerStatusText().includes('5 至 3600'), '应提示 5 至 3600 秒范围');
  }
  await ui.fill('API 超时（秒）', '3600');
  await ui.submit();
  assert.equal(ui.dlgOpen(), false);
  assert.equal(ui.savedPayloads[0].profiles[0].timeoutMs, 3600000);
});

test('接口协议含全部四种协议；九种商源预设填入默认地址与提示且允许手改地址与模型 ID', async () => {
  const ui = makeUi();
  await ui.Profiles.open();
  const protocolSelect = ui.fieldInput('接口协议');
  const optionValues = protocolSelect.options.map(o => o.value);
  for (const p of ['chat', 'responses', 'anthropic', 'gemini']) assert.ok(optionValues.includes(p), '缺少协议 ' + p);

  const cases = [
    ['openai-chat', 'chat', 'https://api.openai.com/v1'],
    ['openai-responses', 'responses', 'https://api.openai.com/v1'],
    ['anthropic', 'anthropic', 'https://api.anthropic.com/v1'],
    ['gemini', 'gemini', 'https://generativelanguage.googleapis.com/v1beta'],
    ['grok', 'chat', 'https://api.x.ai/v1'],
    ['deepseek', 'chat', 'https://api.deepseek.com/v1'],
    ['glm', 'chat', 'https://open.bigmodel.cn/api/paas/v4'],
    ['kimi', 'chat', 'https://api.moonshot.cn/v1'],
  ];
  for (const [key, proto, endpoint] of cases) {
    await ui.fill('商源预设', key);
    assert.equal(ui.fieldInput('接口协议').value, proto, key + ' 协议不符');
    assert.equal(ui.fieldInput('接口地址').value, endpoint, key + ' 默认地址不符');
  }

  // Google 兼容：从官方 Gemini 切换时清为可填自定义地址，填入第三方地址后切走再回来保留已填第三方地址
  await ui.fill('商源预设', 'gemini');
  await ui.fill('商源预设', 'gemini-compat');
  assert.equal(ui.fieldInput('接口协议').value, 'gemini');
  assert.equal(ui.fieldInput('接口地址').value, '');
  await ui.fill('接口地址', 'https://gemini-relay.example.invalid/v1beta');
  assert.equal(ui.fieldInput('接口协议').value, 'gemini');
  await ui.fill('模型 ID', 'custom-gemini-model');
  await ui.submit();
  const saved = ui.savedPayloads.at(-1).profiles[0];
  assert.equal(saved.protocol, 'gemini');
  assert.equal(saved.endpoint, 'https://gemini-relay.example.invalid/v1beta');
  assert.equal(saved.model, 'custom-gemini-model');
});

test('粘贴完整接口地址可自动识别协议并规范地址；四种协议保存后均可重开还原', async () => {
  const ui = makeUi();
  await ui.Profiles.open();
  const cases = [
    ['https://api.anthropic.com/v1/messages', 'anthropic'],
    ['https://api.openai.com/v1/responses', 'responses'],
    ['https://api.openai.com/v1/chat/completions', 'chat'],
    ['https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent', 'gemini'],
  ];
  for (const [url, proto] of cases) {
    await ui.fill('接口地址', url);
    assert.equal(ui.fieldInput('接口协议').value, proto, url + ' 应识别为 ' + proto);
  }

  // 四种协议各建一份配置并保存
  ui.closeDialog();
  await ui.Profiles.open();
  const protos = [['chat', 'https://api.deepseek.com/v1', 'deepseek-chat'],
    ['anthropic', 'https://api.anthropic.com/v1', 'claude-test'],
    ['gemini', 'https://generativelanguage.googleapis.com/v1beta', 'gemini-test'],
    ['responses', 'https://api.openai.com/v1', 'gpt-test']];
  for (let i = 0; i < protos.length; i++) {
    if (i > 0) ui.btn('＋ 新增').onclick();
    const [proto, url, m] = protos[i];
    await ui.fill('接口协议', proto);
    await ui.fill('接口地址', url);
    await ui.fill('模型 ID', m);
    await ui.fill('API 超时（秒）', String(200 + i * 10));
  }
  await ui.submit();
  assert.equal(ui.dlgOpen(), false);
  await ui.Profiles.open();
  for (let i = 0; i < protos.length; i++) {
    const items = ui.listButtons();
    items[i].onclick();
    assert.equal(ui.fieldInput('接口协议').value, protos[i][0]);
    assert.equal(ui.fieldInput('API 超时（秒）').value, String(200 + i * 10));
  }
});

test('测试连接：加载态与防重复点击生效，成功显示耗时且不保存配置', async () => {
  const gate = deferred();
  const ui = makeUi({
    apiHandlers: {
      '/profiles/test': async payload => { gate.resolveCalled?.(payload); return gate.promise; },
    },
  });
  let calledPayload;
  gate.resolveCalled = p => { calledPayload = p; };
  await ui.Profiles.open();
  await ui.fill('配置名称', '待测商源');
  await ui.fill('接口地址', 'https://api.deepseek.com/v1');
  await ui.fill('模型 ID', 'deepseek-chat');
  await ui.fill('API 超时（秒）', '300');
  await ui.fill('API 密钥', 'sk-synthetic-test-value');

  const b = ui.btn('测试连接');
  assert.ok(b, '应有「测试连接」按钮');
  const p1 = b.onclick();
  assert.equal(b.disabled, true, '测试中按钮应禁用');
  assert.equal(b.textContent, '测试中…');
  assert.ok(ui.testStatusText().includes('正在'));
  // 重复点击不得再发请求
  const p2 = b.onclick();
  await p2;
  const testCallsBefore = ui.apiCalls.filter(c => c[0] === '/profiles/test').length;
  assert.equal(testCallsBefore, 1, '重复点击只发送一次测试请求');

  gate.resolve({ ok: true, latencyMs: 1234 });
  await p1;
  assert.equal(calledPayload.timeoutMs, 300000);
  assert.equal(calledPayload.protocol, 'chat');
  assert.equal(calledPayload.model, 'deepseek-chat');
  assert.equal(calledPayload.key, 'sk-synthetic-test-value');
  assert.equal(b.disabled, false);
  assert.equal(b.textContent, '测试连接');
  assert.ok(ui.testStatusText().includes('连接成功') && ui.testStatusText().includes('耗时'), '成功提示含耗时');
  assert.equal(ui.savedPayloads.length, 0, '测试连接不应保存配置');
});

test('测试连接：服务端 HTTP 错误与 200 ok:false 均给出可读失败原因与耗时，按钮恢复可用', async () => {
  let mode = 'httpError';
  const ui = makeUi({
    apiHandlers: {
      '/profiles/test': async () => {
        if (mode === 'httpError') throw new Error('商源返回 HTTP 401，请检查密钥与模型权限。');
        if (mode === 'okFalse') return { ok: false, error: '模型响应超时，请稍后重试。', latencyMs: 5010 };
        return { ok: true, latencyMs: 50 };
      },
    },
  });
  await ui.Profiles.open();
  await ui.fill('接口地址', 'http://127.0.0.1:25202/v1');
  await ui.fill('模型 ID', 'demo');
  const b = ui.btn('测试连接');

  await b.onclick();
  assert.ok(ui.testStatusText().includes('测试失败') && ui.testStatusText().includes('401'), '应展示服务端可读错误原因');
  assert.ok(ui.testStatusText().includes('耗时'), '失败也展示耗时');
  assert.equal(b.disabled, false);

  mode = 'okFalse';
  await b.onclick();
  assert.ok(ui.testStatusText().includes('超时') && ui.testStatusText().includes('测试失败'));

  mode = 'ok';
  await b.onclick();
  assert.ok(ui.testStatusText().includes('连接成功'));
});

test('测试连接：本地预校验不合法不发起请求；测试中关闭弹窗后迟到结果不污染界面', async () => {
  const gate = deferred();
  let calls = 0;
  const ui = makeUi({
    apiHandlers: {
      '/profiles/test': async () => { calls++; return gate.promise; },
    },
  });
  await ui.Profiles.open();
  await ui.fill('接口地址', 'http://127.0.0.1:25303/v1');
  // 模型为空 -> 本地拦截
  await ui.btn('测试连接').onclick();
  assert.equal(calls, 0);
  assert.ok(ui.testStatusText().includes('模型 ID'));

  await ui.fill('模型 ID', 'demo');
  await ui.fill('API 超时（秒）', '2');
  await ui.btn('测试连接').onclick();
  assert.equal(calls, 0, '超时超出范围时不发起测试');

  await ui.fill('API 超时（秒）', '180');
  const pending = ui.btn('测试连接').onclick();
  assert.equal(calls, 1);
  ui.closeDialog();
  gate.resolve({ ok: true, latencyMs: 12 });
  await pending;
  assert.equal(ui.dlgOpen(), false);

  // 重开弹窗后按钮与状态已复位
  await ui.Profiles.open();
  assert.equal(ui.btn('测试连接').disabled, false);
  assert.equal(ui.btn('测试连接').textContent, '测试连接');
});

test('重开弹窗后收到上一次关闭迟到的 close 事件不会清空新加载的草稿', async () => {
  const store = {
    profiles: [{ id: 'keep1', name: '旧商源甲', endpoint: 'https://api.deepseek.com/v1', model: 'deepseek-chat', protocol: 'chat', effort: 'auto', context: '', output: '', timeoutMs: 180000 }],
    routes: { translate: 'keep1', analysis: 'keep1', refine: 'keep1', research: 'keep1' },
  };
  const ui = makeUi({ store });
  await ui.Profiles.open();
  ui.closeDialog();
  await ui.Profiles.open();
  assert.equal(ui.listButtons().length, 1);
  assert.equal(ui.dlgOpen(), true);
  // 模拟迟到的 close 事件：此时弹窗已重新处于 open 状态，应被安全忽略
  ui.dlgNode().onclose();
  assert.equal(ui.listButtons().length, 1, '迟到 close 事件不得清空草稿列表');
  await ui.submit();
  assert.equal(ui.savedPayloads.length, 1);
  assert.equal(ui.savedPayloads[0].profiles.length, 1);
  assert.equal(ui.savedPayloads[0].profiles[0].id, 'keep1');

  // 真正关闭时（open === false）仍正常清理状态
  ui.closeDialog();
  assert.equal(ui.dlgOpen(), false);
  await ui.Profiles.open();
  assert.equal(ui.listButtons().length, 1);
});
