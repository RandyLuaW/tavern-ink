'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = __dirname;
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const js = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const OFFICIAL = 'https://github.com/RandyLuaW/tavern-ink';

function extractDialog() {
  const m = html.match(/<dialog id="licenseDialog"[\s\S]*?<\/dialog>/);
  assert.ok(m, '缺少首次启动声明弹窗');
  return m[0];
}

test('界面免费与禁止商业使用声明：关键保护条款与官方链接一次性断言（中英同屏）', () => {
  const dlg = extractDialog();
  const musts = {
    '自定义许可非 OSI 开源定位': '非 OSI 开源许可',
    '源码公开表述': '源码公开',
    '免费使用与修改': '免费使用、复制和修改',
    '允许免费分发修改版': '免费方式向他人分发原版或修改版',
    '禁止一切商业使用': '禁止一切形式的商业使用',
    '禁止打包进商业软件': '商业软件',
    '禁止商业项目复用代码': '商业项目或商用项目中复用本软件的代码',
    '禁止付费网络服务': '作为网络服务收费提供',
    '禁止付费渠道购买': '请勿从任何付费渠道购买本软件',
    '退款措辞': '退款',
    '官方仓库链接': OFFICIAL,
    '英文免费分发': 'free of charge',
    '英文禁止商业使用': 'ALL COMMERCIAL USE IS PROHIBITED',
    '英文禁止商业项目复用代码': 'reuse its code in commercial projects',
    '英文禁止付费渠道购买': 'Do not purchase this software from any paid channel',
    '英文退款措辞': 'refund',
    '英文源码公开定位': 'source-available',
  };
  const missing = Object.entries(musts).filter(([, anchor]) => !dlg.includes(anchor)).map(([name]) => name);
  assert.deepEqual(missing, [], '声明弹窗缺少以下必备内容：' + missing.join('、'));

  assert.ok(dlg.includes('lang="zh-CN"') && dlg.includes('lang="en"'), '弹窗必须包含中英文两个独立段落');
  const zhIdx = dlg.indexOf('lang="zh-CN"');
  const enIdx = dlg.indexOf('lang="en"');
  assert.ok(zhIdx >= 0 && enIdx > zhIdx, '中英文声明应在同一弹窗内同屏展示（非切换页签）');
});

test('常驻入口与持久化挂载点存在', () => {
  for (const id of ['licenseBtn', 'licenseFootBtn', 'licenseAck', 'licenseClose']) {
    assert.ok(html.includes('id="' + id + '"'), '缺少界面入口元素：' + id);
  }
  assert.ok(html.includes('禁止一切形式商用'), '常驻底部栏须直接显示禁止商用要点');
  assert.ok(css.includes('.license-dialog') && css.includes('.app-license-foot'), '缺少声明弹窗或常驻栏样式');
  assert.ok(js.includes('inkFreeNoticeAck'), '缺少首次启动知悉状态记忆逻辑');
});

function loadAppWithStorage(initialStore = {}, brokenStorage = false) {
  const elements = new Map();
  const noop = () => {};
  function element() {
    return {
      open: false, hidden: false, value: '', textContent: '', dataset: {},
      classList: { toggle: noop, add: noop, remove: noop },
      replaceChildren: noop, append: noop, addEventListener: noop,
      querySelector: () => ({ getBoundingClientRect: () => ({ top: 0, bottom: 1 }), replaceWith: noop }),
      closest: () => ({ close: noop }),
      getBoundingClientRect: () => ({ top: 0, bottom: 1 }),
      showModal() { this.open = true; },
      close() { if (this.open) { this.open = false; this.onclose?.(); } },
    };
  }
  const get = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  const map = new Map(Object.entries(initialStore));
  const storage = brokenStorage ? {
    getItem: () => { throw new Error('storage blocked'); },
    setItem: () => { throw new Error('storage blocked'); },
  } : {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
  };
  const context = vm.createContext({
    document: {
      getElementById: get, querySelector: () => null, querySelectorAll: () => [],
      body: element(), createElement: element, addEventListener: noop,
    },
    window: {}, location: { protocol: 'http:', hostname: '127.0.0.1', port: '17642' },
    addEventListener: noop, confirm: () => true, setTimeout, clearTimeout,
    AbortController, URL, TextEncoder, TextDecoder, Blob,
    Ink: { check: () => '', build: () => '' },
    localStorage: storage,
    Profiles: { refresh: async () => {}, route: () => ({ id: 'mock', model: 'demo', endpoint: 'http://127.0.0.1:12345/v1' }) },
    InkTrace: { start: () => 1, end: noop, note: noop },
    Projects: { capture: noop, flush: async () => true, refresh: async () => {} },
    Quality: { check: noop, changed: noop, mount: noop },
    Terms: { ready: () => Promise.resolve(), load: noop, prepare: noop, forText: () => '' },
    InkTools: { confirmRun: noop, runOptions: () => ({ batchSize: 1, concurrency: 1 }), stream: noop },
  });
  vm.runInContext(js, context, { filename: 'app.js' });
  return { get, storage: map };
}

test('首次启动自动弹出中英同屏声明，知悉后持久记忆，常驻入口可随时重开', async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // 首次打开（无任何浏览器记录）
  const first = loadAppWithStorage();
  assert.equal(first.get('licenseDialog').open, false, '脚本刚执行完时尚未触发定时器');
  await sleep(180);
  assert.equal(first.get('licenseDialog').open, true, '首次启动应自动弹出声明');

  // 点击“我已知悉” -> 关闭并写入持久标记
  first.get('licenseAck').onclick();
  assert.equal(first.get('licenseDialog').open, false);
  assert.equal(first.storage.get('inkFreeNoticeAck'), '1');

  // 模拟刷新/重开页面（复用同一存储）-> 不再自动弹出
  const second = loadAppWithStorage(Object.fromEntries(first.storage));
  await sleep(180);
  assert.equal(second.get('licenseDialog').open, false, '已确认后重开不应反复强弹');

  // 顶栏常驻入口与底部常驻按钮均可随时打开
  second.get('licenseBtn').onclick();
  assert.equal(second.get('licenseDialog').open, true, '顶栏常驻按钮应打开声明');
  second.get('licenseClose').onclick();
  assert.equal(second.get('licenseDialog').open, false);
  second.get('licenseFootBtn').onclick();
  assert.equal(second.get('licenseDialog').open, true, '底部常驻入口应打开声明');
});

test('使用指南引用的截图与示例文件全部存在且声明要点齐全', () => {
  const guidePath = path.join(ROOT, 'docs', 'guide.md');
  assert.ok(fs.existsSync(guidePath), '缺少 docs/guide.md');
  const guide = fs.readFileSync(guidePath, 'utf8');
  const images = [...guide.matchAll(/\]\(((?:images\/|workbench\.png)[^)\s]*)\)/g)].map(m => m[1]);
  assert.ok(images.length >= 5, '使用指南应包含流程演示截图');
  const missingImgs = images.filter(rel => !fs.existsSync(path.join(ROOT, 'docs', rel)));
  assert.deepEqual(missingImgs, [], '使用指南引用了不存在的截图：' + missingImgs.join('、'));
  assert.ok(fs.existsSync(path.join(ROOT, 'examples', 'demo-worldbook.json')), '缺少原创演示世界书 examples/demo-worldbook.json');
  const anchors = [OFFICIAL, '不属于', '禁止一切形式的商业使用', '免费分发', '退款', '商业软件', '复用本软件的'];
  const missing = anchors.filter(a => !guide.includes(a));
  assert.deepEqual(missing, [], '使用指南缺少许可要点：' + missing.join('、'));
});

test('本地存储不可用时仍显示声明且点击关闭不抛异常', async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const first = loadAppWithStorage({}, true);
  await sleep(180);
  assert.equal(first.get('licenseDialog').open, true, '存储被禁用时首次启动仍应弹出声明');
  first.get('licenseAck').onclick();
  assert.equal(first.get('licenseDialog').open, false);
});
