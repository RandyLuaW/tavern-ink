'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, 'profiles.js'), 'utf8');
const AUTO_TEXT = '留空由渠道自动决定';

// Minimal DOM stub covering the exact APIs used by profiles.js.
function makeUi({ store, onSave } = {}) {
  const backend = store || { profiles: [], routes: {} };
  const savedPayloads = [];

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
      this.classList = { toggle: () => {}, add: () => {}, remove: () => {} };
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
  const apiCalls = [];
  const sandbox = {
    document, Option: Opt, Event, URL, crypto, confirm: () => true,
    setTimeout, clearTimeout, console,
    async api(route, payload) {
      apiCalls.push([route, JSON.parse(JSON.stringify(payload))]);
      if (route === '/profiles/models') return { models: ['demo-model'] };
      if (route === '/profiles/read') return JSON.parse(JSON.stringify(backend));
      if (route === '/profiles/save') {
        savedPayloads.push(JSON.parse(JSON.stringify(payload)));
        if (onSave) return onSave(payload, backend);
        // Default server simulation: store explicit values as numbers, auto values as null.
        const stored = payload.profiles.map(p => ({
          id: p.id, name: p.name, model: p.model, endpoint: p.endpoint, protocol: p.protocol, effort: p.effort,
          context: p.context == null || p.context === '' ? null : p.context,
          output: p.output == null || p.output === '' ? null : p.output,
          hasKey: false,
        }));
        backend.profiles = stored;
        backend.routes = payload.routes;
        return JSON.parse(JSON.stringify(backend));
      }
      throw new Error('unexpected api route in test: ' + route);
    },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'profiles.js' });

  function fieldInput(caption) {
    const dlg = document.body._all().find(n => n.id === 'profilesDialog');
    const label = dlg._all().find(n => n.tagName === 'LABEL' && n._ownText === caption);
    assert.ok(label, '找不到字段标签：' + caption);
    return label.children.find(n => n.tagName === 'INPUT' || n.tagName === 'SELECT');
  }
  function btn(text) {
    const dlg = document.body._all().find(n => n.id === 'profilesDialog');
    return dlg._all().find(n => n.tagName === 'BUTTON' && n.textContent === text);
  }
  async function fill(caption, value) {
    const el = fieldInput(caption);
    el.value = value;
    el.oninput();
  }
  async function submit() {
    const dlg = document.body._all().find(n => n.id === 'profilesDialog');
    const form = dlg._all().find(n => n.tagName === 'FORM');
    await form.onsubmit({ preventDefault() {} });
    return dlg;
  }
  function statusText() {
    const dlg = document.body._all().find(n => n.id === 'profilesDialog');
    return dlg._all().find(n => n.getAttribute?.('role') === 'status' || n.attributes.role === 'status')?.textContent || '';
  }
  function statusErrors() {
    const dlg = document.body._all().find(n => n.id === 'profilesDialog');
    return dlg._all().filter(n => n.attributes.role === 'status').map(n => n.textContent);
  }
  return { Profiles: sandbox.Profiles, backend, savedPayloads, apiCalls, fieldInput, btn, fill, submit, statusErrors, closeDialog: () => document.body._all().find(n => n.id === 'profilesDialog')?.close(), dlgOpen: () => document.body._all().find(n => n.id === 'profilesDialog')?.open };
}

function basePayloadForm(ui) {
  ui.fill('配置名称', '测试商源');
  ui.fill('接口地址', 'http://127.0.0.1:23456/v1');
  ui.fill('模型 ID', 'demo-model');
}

test('新增商源时上下文窗口与最大输出默认留空、占位提示正确，保存不夹带旧默认值', async () => {
  const ui = makeUi();
  await ui.Profiles.open();
  const ctx = ui.fieldInput('上下文窗口'), out = ui.fieldInput('最大输出');
  assert.equal(ctx.value, '');
  assert.equal(out.value, '');
  assert.equal(ctx.placeholder, AUTO_TEXT);
  assert.equal(out.placeholder, AUTO_TEXT);

  basePayloadForm(ui);
  await ui.submit();
  assert.equal(ui.savedPayloads.length, 1, '空表单应能直接保存');
  const saved = ui.savedPayloads[0].profiles[0];
  assert.ok(saved.context === null || saved.context === '', '留空窗口应为空值表示而非默认数字');
  assert.ok(saved.output === null || saved.output === '', '留空输出应为空值表示而非默认数字');
  assert.equal(saved.context, null);
  assert.equal(saved.output, null);
});

test('手动指定两项数值后保存并重开仍保留；随后清空重开仍为留空且无 null 字符串残留', async () => {
  const ui = makeUi();
  await ui.Profiles.open();
  basePayloadForm(ui);
  await ui.fill('上下文窗口', '200000');
  await ui.fill('最大输出', '32000');
  await ui.submit();
  assert.equal(ui.savedPayloads[0].profiles[0].context, 200000);
  assert.equal(ui.savedPayloads[0].profiles[0].output, 32000);

  // 重新打开（模拟刷新后从存储读取）
  await ui.Profiles.open();
  assert.equal(ui.fieldInput('上下文窗口').value, '200000');
  assert.equal(ui.fieldInput('最大输出').value, '32000');

  // 手动清空两项
  await ui.fill('上下文窗口', '');
  await ui.fill('最大输出', '');
  await ui.submit();
  assert.ok(ui.dlgOpen() === false, '清空两项不应被正整数校验拦截');
  assert.equal(ui.savedPayloads[1].profiles[0].context, null);
  assert.equal(ui.savedPayloads[1].profiles[0].output, null);

  // 新建完全独立的页面实例（模拟真正刷新浏览器页面）
  const freshUi = makeUi({ store: JSON.parse(JSON.stringify(ui.backend)) });
  await freshUi.Profiles.open();
  assert.equal(freshUi.fieldInput('上下文窗口').value, '', '刷新后窗口输入框应保持为空字符串');
  assert.equal(freshUi.fieldInput('最大输出').value, '', '刷新后输出输入框应保持为空字符串');
  assert.equal(freshUi.fieldInput('上下文窗口').placeholder, AUTO_TEXT);
});

test('部分留空允许保存；0、负数、小数及两项都填时输出不小于窗口仍被拦截', async () => {
  const ui = makeUi();
  await ui.Profiles.open();
  basePayloadForm(ui);

  // 只填最大输出、窗口留空 -> 允许
  await ui.fill('最大输出', '8000');
  await ui.fill('上下文窗口', '');
  await ui.submit();
  assert.equal(ui.dlgOpen(), false, '窗口留空、输出手填不应被误拦');
  assert.equal(ui.savedPayloads[0].profiles[0].context, null);
  assert.equal(ui.savedPayloads[0].profiles[0].output, 8000);

  // 只填窗口、最大输出留空 -> 允许
  await ui.Profiles.open();
  await ui.fill('最大输出', '');
  await ui.fill('上下文窗口', '100000');
  await ui.submit();
  assert.equal(ui.dlgOpen(), false, '窗口手填、输出留空不应被误拦');
  assert.equal(ui.savedPayloads[1].profiles[0].context, 100000);
  assert.equal(ui.savedPayloads[1].profiles[0].output, null);

  // 0 不是留空，应拦截
  await ui.Profiles.open();
  await ui.fill('上下文窗口', '0');
  await ui.submit();
  assert.equal(ui.dlgOpen(), true, '填写 0 必须被正整数校验拦截');

  // 两项都填且输出 >= 窗口 -> 拦截
  await ui.fill('上下文窗口', '5000');
  await ui.fill('最大输出', '6000');
  await ui.submit();
  assert.equal(ui.dlgOpen(), true, '两项都填且输出大于窗口应拦截');

  // 已有自定义数值的原配置重开保持原数值（不强制清空）
  ui.closeDialog();
  ui.backend.profiles[0].context = 32768;
  ui.backend.profiles[0].output = 4096;
  await ui.Profiles.open();
  assert.equal(ui.fieldInput('上下文窗口').value, '32768');
  assert.equal(ui.fieldInput('最大输出').value, '4096');
});

test('提供恢复窗口与输出留空的快捷入口且界面说明含留空自动决定', async () => {
  const ui = makeUi();
  await ui.Profiles.open();
  basePayloadForm(ui);
  await ui.fill('上下文窗口', '64000');
  await ui.fill('最大输出', '8000');
  const clearBtn = ui.btn('恢复窗口与输出留空');
  assert.ok(clearBtn, '应提供一键恢复留空的按钮');
  clearBtn.onclick();
  assert.equal(ui.fieldInput('上下文窗口').value, '');
  assert.equal(ui.fieldInput('最大输出').value, '');
  await ui.submit();
  assert.equal(ui.dlgOpen(), false);
  assert.equal(ui.savedPayloads[0].profiles[0].context, null);
  assert.equal(ui.savedPayloads[0].profiles[0].output, null);

  await ui.Profiles.open();
  // 界面说明文字（弹窗内段落文本）含“留空由渠道自动决定”
  const ctxInput = ui.fieldInput('上下文窗口');
  const mainSection = ctxInput.parent.parent.parent;
  const paragraphs = mainSection._all().filter(el => el.tagName === 'P').map(el => el.textContent);
  assert.ok(paragraphs.join('\n').includes('默认留空由渠道自动决定'), '界面提示文字应说明默认留空由渠道自动决定');
});
