'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const Ink = require('./core.js');
const InkReview = require('./review.js');
const BookCompat = require('./book.js');
const InkAliases = require('./aliases.js');

const source = fs.readFileSync(require.resolve('./quality.js'), 'utf8');
const noop = () => {};

function fakeElement(tag = 'div', id = '') {
  const classes = new Set();
  const el = {
    tagName: String(tag).toUpperCase(), tag: tag, id,
    children: [], parentNode: null, textContent: '', value: '', checked: false,
    hidden: false, disabled: false, open: false, className: '', type: '', onclick: null, onchange: null, oninput: null,
    style: {setProperty: noop}, dataset: {},
    classList: {
      add(...c) { c.forEach(x => classes.add(x)); },
      remove(...c) { c.forEach(x => classes.delete(x)); },
      toggle(c, on) { if (on === undefined) { classes.has(c) ? classes.delete(c) : classes.add(c); } else on ? classes.add(c) : classes.delete(c); return classes.has(c); },
      contains: c => classes.has(c),
    },
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === 'object') { n.parentNode = el; el.children.push(n); }
      }
    },
    appendChild(n) { el.append(n); return n; },
    replaceChildren(...nodes) { el.children = []; el.append(...nodes); },
    setAttribute(k, v) { if (k === 'class') el.className = String(v); },
    removeAttribute() {},
    addEventListener() {}, removeEventListener() {},
    querySelector: () => null,
    querySelectorAll(selector) {
      const out = [];
      const wantButton = selector.includes('button');
      const wantInput = selector.includes('input');
      const walk = node => {
        for (const c of node.children || []) {
          const t = (c.tag || '').toLowerCase();
          if ((wantButton && t === 'button') || (wantInput && t === 'input')) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    closest: () => null,
    getBoundingClientRect: () => ({top: 0, bottom: 0, left: 0, right: 0}),
    focus: noop, click: noop,
    showModal() { this.open = true; }, close() { this.open = false; },
  };
  return el;
}

function createQuality({routeMap = {}, confirmReply = true} = {}) {
  const elements = new Map();
  const getEl = id => {
    if (!elements.has(id)) elements.set(id, fakeElement('div', id));
    return elements.get(id);
  };
  const confirms = [], notices = [], streamCalls = [];
  let streamImpl = async () => ({items: []});
  let reviewRunner = null;
  const ctx = {
    console, setTimeout, clearTimeout, queueMicrotask, structuredClone, AbortController, URL,
    crypto: globalThis.crypto, TextEncoder, TextDecoder, Blob,
    Ink, InkReview, BookCompat, InkAliases,
    $: getEl,
    document: {
      getElementById: getEl, createElement: tag => fakeElement(tag),
      querySelector: () => null, querySelectorAll: () => [], body: fakeElement('body'),
    },
    window: {},
    safe: fn => (...args) => {
      try { return Promise.resolve(fn(...args)); }
      catch (e) { notices.push('ERR:' + e.message); throw e; }
    },
    confirm: msg => { confirms.push(String(msg)); return confirmReply; },
    tell: msg => notices.push(String(msg)),
    set: (id, text) => { getEl(id).textContent = String(text); },
    show: (id, on) => { getEl(id).hidden = !on; },
    stem: () => 'world',
    describe: p => p.model + '（' + p.id + '）',
    routeMeta: () => ({}),
    clearFilters: noop,
    Profiles: {route: r => routeMap[r] || null},
    Terms: {
      ready: () => Promise.resolve(), load: async () => [], restore: v => v,
      forText: () => '', prepare: noop,
      stream: (data, signal, onProgress) => {
        streamCalls.push(data);
        return streamImpl(data, signal, onProgress);
      },
    },
    Projects: {capture: noop},
    dirty: false,
    row: null,
  };
  ctx.window = ctx;
  ctx.InkReviewRetranslate = (tasks, opts) => reviewRunner ? reviewRunner(tasks, opts) : Promise.resolve({completed: 0, failed: 0, skipped: 0});
  vm.createContext(ctx);
  vm.runInContext(source, ctx, {filename: 'quality.js'});
  vm.runInContext('var doc = null, row = null, dirty = false;', ctx);
  const Quality = vm.runInContext('Quality', ctx);
  return {
    ctx, getEl, confirms, notices, streamCalls, Quality,
    setStream: fn => { streamImpl = fn; },
    setReviewRunner: fn => { reviewRunner = fn; },
    openBook(raw, {glossaryTerms = [], card = false} = {}) {
      const doc = Ink.parse(raw);
      doc.file = 'world.json';
      doc.glossary = {terms: glossaryTerms};
      doc.card = card;
      vm.runInContext('doc = DOC; row = doc.rows[0] || null; dirty = false;', Object.assign(ctx, {DOC: doc}));
      Quality.mount();
      return doc;
    },
  };
}

function legacyBookRaw() {
  // Legacy entries use 'key' but omit keys on some entries to trigger needsFix or standard object/array forms.
  return JSON.stringify({
    name: 'World',
    entries: {
      0: {uid: 0, key: ['cat', 'Mr. D', '/regex.*/', '{{user}}', 'Mr. D'], content: 'A cat in harbor.', order: 1, comment: 'Cat'},
      1: {uid: 1, key: ['ghost'], disable: true, content: 'Ghost.', order: 2, comment: 'Ghost'},
      2: {uid: 2, key: ['always'], constant: true, content: 'Always.', order: 3, comment: 'Always'},
      3: {uid: 3, key: ['neko'], content: 'Neko runs.', order: 4, comment: 'Neko'},
    },
  });
}

test('一键强制翻译：跳过正则/宏/停用/常驻，普通特殊标点触发词全部送模型并自动勾选可保存导出', async () => {
  const h = createQuality({routeMap: {refine: {id: 'r', model: 'm', endpoint: 'http://127.0.0.1:1/v1'}}});
  const raw = legacyBookRaw();
  const doc = h.openBook(raw);
  const originalRaw = raw;
  h.getEl('bookCheck').onclick(); // builds initial choices and opens dialog
  const sentSources = [];
  h.setStream(async data => {
    assert.equal(data.task, 'aliases');
    assert.equal(data.force, true);
    assert.ok(data.items.every(i => typeof i.index === 'number' && typeof i.source === 'string'));
    for (const it of data.items) sentSources.push(it.source);
    return {
      items: data.items.map((it, i) => ({
        index: it.index,
        target: it.source === 'Mr. D' ? 'D 先生' : it.source === 'cat' ? '猫' : '街霸' + i,
      })),
    };
  });
  await h.getEl('aliasForce').onclick();
  assert.ok(sentSources.includes('Mr. D'), '带句点的普通触发词在强制模式下也会送给模型翻译');
  assert.ok(!sentSources.includes('/regex.*/'), '正则触发词跳过');
  assert.ok(!sentSources.includes('{{user}}'), '宏触发词跳过');
  assert.ok(!sentSources.includes('ghost'), '停用条目跳过');
  assert.ok(!sentSources.includes('always'), '常驻条目跳过');
  assert.match(h.getEl('aliasStatus').textContent, /保存导出设置/);

  assert.equal(h.getEl('bookApply').disabled, false, '强制译名（含单字猫、含空格 D 先生）不应被判为非法');
  h.getEl('bookApply').onclick();
  assert.equal(doc.bookOptions.selected.length > 0, true);
  assert.ok(doc.bookOptions.selected.some(x => x.source === 'Mr. D' && x.target === 'D 先生'), 'D 先生 成功写入 selected');
  assert.ok(doc.bookOptions.selected.some(x => x.source === 'cat'), '词库已有候选的 cat 直接自动勾选加入');
  assert.equal(doc.bookOptions.selected.filter(x => x.source === 'Mr. D').length, 1, '重复触发词只保留一个候选');

  // Verify real export path (Ink.build + Quality.transform) appends aliases while preserving original keys.
  doc.rows.forEach(r => { if (!r.locked && r.meta !== '条目名') r.draft = r.source === 'A cat in harbor.' ? '港口里有一只猫。' : r.draft; });
  const mid = Ink.build(doc);
  const outRaw = h.Quality.transform()(mid);
  const out = JSON.parse(outRaw);
  const list = Array.isArray(out.entries) ? out.entries : Object.values(out.entries);
  const e0 = list.find(e => (e.uid ?? e.id) === 0);
  const keys0 = e0.key || e0.keys;
  assert.ok(keys0.includes('cat') && keys0.includes('Mr. D'), '原触发词全部保留');
  assert.ok(keys0.includes('D 先生') && new Set(keys0).size > 4, '中文触发词已追加到导出副本：' + JSON.stringify(keys0));
  assert.equal(e0.content, '港口里有一只猫。', '正文译文正常导出');
  assert.equal(raw, originalRaw, '原文件字符串未被修改');
});

test('已有译名的触发词一键追加时不重复调用模型，全部直接自动勾选', async () => {
  const h = createQuality({routeMap: {refine: {id: 'r', model: 'm', endpoint: 'http://127.0.0.1:1/v1'}}});
  const raw = JSON.stringify({entries: {0: {uid: 0, key: ['cat'], content: 'Cat', comment: 'Cat'}}});
  const doc = h.openBook(raw);
  doc.bookOptions = {compat: true, selected: [], pending: [{id: '0', source: 'cat', target: '猫咪', model: true}]};
  // Re-mount to load pending into doc.bookOptions via clean (keeps force/non-force valid target).
  h.Quality.mount();
  doc.bookOptions = {compat: true, selected: [], pending: [{id: '0', source: 'cat', target: '猫咪', model: true}]};
  h.Quality.mount();
  h.getEl('bookCheck').onclick();
  let called = 0;
  h.setStream(async () => { called++; return {items: []}; });
  await h.getEl('aliasForce').onclick();
  assert.equal(called, 0, '全部已有有效译名时不重复花模型费用');
  h.getEl('bookApply').onclick();
  assert.equal(doc.bookOptions.selected.length, 1);
  assert.equal(doc.bookOptions.selected[0].target, '猫咪');
});

test('未设置术语精翻路由时一键强制翻译给出明确提示且不调用模型', async () => {
  const h = createQuality({routeMap: {}});
  h.openBook(legacyBookRaw());
  h.getEl('bookCheck').onclick();
  await h.getEl('aliasForce').onclick();
  assert.equal(h.streamCalls.length, 0);
  assert.match(h.getEl('aliasStatus').textContent, /术语精翻/);
});

test('强制模式译名在世界书设置重开与继承时不会被 clean 过滤掉', async () => {
  const h = createQuality();
  const raw = legacyBookRaw();
  const doc = h.openBook(raw);
  doc.bookOptions = {compat: true, selected: [
    {id: '0', source: 'Mr. D', target: 'D 先生'},
    {id: '0', source: 'cat', target: '猫'},
    {id: '0', source: 'bad', target: '不在原词中'},
    {id: '0', source: 'cat', target: 'cat'}, // target equals existing key -> filtered by clean
  ], pending: []};
  h.Quality.mount();
  assert.equal(doc.bookOptions.selected.length, 2);
  assert.deepEqual(Array.from(doc.bookOptions.selected, x => x.target).sort(), ['D 先生', '猫'].sort());
  const inherited = h.Quality.inherited(doc, doc.bookOptions, new Set(['0']));
  assert.equal(inherited.length, 2);
});

test('复检卡片使用非嵌套按钮的 div 结构，按条与批量按意见重译通过 runner 执行', async () => {
  const h = createQuality({routeMap: {translate: {id: 't', model: 'm', endpoint: 'http://127.0.0.1:1/v1'}}});
  const raw = JSON.stringify({entries: {
    0: {uid: 0, comment: 'Alpha', key: ['A'], content: 'Alpha line', order: 1},
    1: {uid: 1, comment: 'Beta', key: ['B'], content: 'Beta line', order: 2},
    2: {uid: 2, comment: 'Gamma', key: ['C'], content: 'Gamma line', order: 3},
  }});
  const doc = h.openBook(raw);
  const rowAlpha = doc.rows.find(r => r.source === 'Alpha line');
  const rowBeta = doc.rows.find(r => r.source === 'Beta line');
  const rowGamma = doc.rows.find(r => r.source === 'Gamma line');
  rowAlpha.draft = 'Alpha line'; // same as source -> warning
  rowBeta.draft = '中文乙'; rowBeta.error = '上次失败'; // -> warning
  // rowGamma stays untranslated -> info finding only
  const runnerCalls = [];
  let finishGate = null;
  h.setReviewRunner((tasks, opts) => new Promise(resolve => {
    runnerCalls.push(tasks.map(t => ({...t})));
    opts.onProgress?.({completed: 0, failed: 0, done: 0, total: tasks.length});
    finishGate = () => {
      for (const t of tasks) doc.rows[t.index].draft = '重译后' + t.index;
      resolve({completed: tasks.length, failed: 0, skipped: 0, aborted: false, total: tasks.length});
    };
  }));

  h.getEl('reviewCheck').onclick(); // opens review dialog and draws findings
  const cards = h.getEl('reviewRows').children.filter(c => (c.className || '').includes('finding'));
  assert.ok(cards.length >= 3, '两条警告 + 一条未译共至少 3 张卡，实际 ' + cards.length);
  for (const card of cards) {
    assert.equal(card.tagName, 'DIV', '卡片不是 button，避免嵌套按钮与默认居中样式');
    const actions = card.children.find(c => (c.className || '').includes('findingActions'));
    assert.ok(actions, '每张卡有独立操作行');
    const labels = actions.children.map(b => b.textContent);
    assert.ok(labels.includes('定位原文'));
    const retry = actions.children.find(b => b.textContent === '按意见重译' || b.textContent === '翻译本条');
    assert.ok(retry && retry.tagName === 'BUTTON', '每张非锁定卡有重译/翻译本条按钮');
  }
  // Click per-card retry on Alpha row card.
  const card0 = cards.find(c => c.children.some(ch => (ch.textContent || '').includes('Alpha')));
  assert.ok(card0, '找到 Alpha 卡片');
  const btn0 = card0.children.flatMap(c => c.children || []).find(b => b.textContent === '按意见重译');
  const pending1 = btn0.onclick({stopPropagation: noop});
  await new Promise(r => setTimeout(r, 10));
  assert.equal(runnerCalls.length, 1);
  assert.equal(runnerCalls[0].length, 1);
  assert.ok(runnerCalls[0][0].reviewAdvice.length > 0);
  assert.match(h.getEl('proofStatus').textContent, /正在按意见重译/);
  assert.equal(h.getEl('semantic').disabled, true, '重译期间模型校对按钮禁用，防并发');
  finishGate();
  await pending1;
  assert.equal(rowAlpha.draft, '重译后0');
  assert.equal(rowAlpha.error, '', '重译后清除原 error');
  assert.equal(h.getEl('semantic').disabled, false, '结束后恢复按钮');

  // Batch retranslate includes error/warning/model items (not pure info untranslated).
  const allBtn = h.getEl('reviewRetranslateAll');
  assert.equal(allBtn.disabled, false);
  allBtn.onclick();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(runnerCalls.length, 2);
  assert.ok(runnerCalls[1].every(t => t.index !== doc.rows.indexOf(rowGamma)), '纯未译 info 条目不混入批量按意见重译');
  assert.ok(runnerCalls[1].every(t => t.reviewAdvice.length > 0));
  finishGate();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(rowBeta.draft, '重译后' + doc.rows.indexOf(rowBeta));
});

test('重译失败保留模型校对建议且不置脏，未译项不带未译提示语，重译期间锁定弹窗关闭与导出', async () => {
  const h = createQuality({routeMap: {translate: {id: 't', model: 'm', endpoint: 'http://127.0.0.1:1/v1'}, refine: {id: 'r', model: 'm', endpoint: 'http://127.0.0.1:1/v1'}}});
  const raw = JSON.stringify({entries: {
    0: {uid: 0, comment: 'Alpha', key: ['A'], content: 'Alpha line here', order: 1},
    1: {uid: 1, comment: 'Beta', key: ['B'], content: 'Beta line here', order: 2},
  }});
  const doc = h.openBook(raw);
  const rowAlpha = doc.rows.find(r => r.source === 'Alpha line here');
  const rowBeta = doc.rows.find(r => r.source === 'Beta line here'); // untranslated
  rowAlpha.draft = '一段通顺的中文译稿内容';

  h.getEl('reviewCheck').onclick();
  h.setStream(async data => ({items: data.items.map(it => ({index: it.index, message: '模型校对建议：润色句式'}))}));
  await h.getEl('semantic').onclick();
  assert.ok(h.getEl('reviewRows').children.some(c => (c.className || '').includes('finding') && c.children[0]?.textContent.startsWith('模型建议')), '模型建议卡已生成');

  let captureCalls = 0;
  h.ctx.Projects = {capture: () => { captureCalls++; }};
  vm.runInContext('dirty = false', h.ctx);

  const runnerCalls = [];
  let finishGate = null;
  let simulateFail = true;
  h.setReviewRunner((tasks) => new Promise(resolve => {
    runnerCalls.push(tasks.map(t => ({...t})));
    finishGate = () => {
      if (simulateFail) resolve({completed: 0, failed: tasks.length, skipped: 0, aborted: false, total: tasks.length});
      else {
        for (const t of tasks) { doc.rows[t.index].draft = '重译后的新译文'; doc.rows[t.index].error = ''; }
        resolve({completed: tasks.length, failed: 0, skipped: 0, aborted: false, total: tasks.length});
      }
    };
  }));

  // 1) Model suggestion retranslate fails -> suggestion card must remain, dirty stays false, capture not called.
  let cards = h.getEl('reviewRows').children.filter(c => (c.className || '').includes('finding'));
  const modelCard = cards.find(c => c.children[0]?.textContent.startsWith('模型建议'));
  const modelRetry = modelCard.children.flatMap(c => c.children || []).find(b => (b.className || '').includes('findingRetry'));
  const p1 = modelRetry.onclick({stopPropagation: noop});
  await new Promise(r => setTimeout(r, 10));
  assert.equal(h.getEl('reviewExport').disabled, true, '重译期间导出按钮禁用');
  const closeBtn = {id: '', disabled: false, dataset: {}};
  // Dialog oncancel must prevent closing while running.
  assert.equal(typeof h.getEl('reviewDialog').oncancel, 'function');
  let prevented = false;
  h.getEl('reviewDialog').oncancel({preventDefault() { prevented = true; }});
  assert.equal(prevented, true, '重译期间 Esc 取消被拦截');
  // Clicking export while busy must not close dialog or navigate away.
  h.getEl('reviewExport').onclick();
  assert.equal(h.getEl('reviewDialog').open, true, '运行中点导出不会关闭复检弹窗');
  finishGate();
  await p1;
  assert.equal(vm.runInContext('dirty', h.ctx), false, '0 成功时不强置 dirty');
  assert.equal(captureCalls, 0, '0 成功时不重复捕获项目进度');
  assert.equal(h.getEl('reviewExport').disabled, false, '结束后导出按钮恢复');
  assert.equal(h.getEl('reviewDialog').oncancel, null, '结束后 Esc 恢复正常');
  cards = h.getEl('reviewRows').children.filter(c => (c.className || '').includes('finding'));
  assert.ok(cards.some(c => c.children[0]?.textContent.startsWith('模型建议')), '重译失败后模型校对建议仍保留');

  // 2) Untranslated card "翻译本条" must not send "尚未翻译，导出时保留原文。" as reviewAdvice.
  simulateFail = false;
  cards = h.getEl('reviewRows').children.filter(c => (c.className || '').includes('finding'));
  const betaCard = cards.find(c => c.children.some(ch => (ch.textContent || '').includes('Beta')) && c.className.includes('info'));
  assert.ok(betaCard, '未译 info 卡片存在');
  const betaBtn = betaCard.children.flatMap(c => c.children || []).find(b => b.textContent === '翻译本条');
  const p2 = betaBtn.onclick({stopPropagation: noop});
  await new Promise(r => setTimeout(r, 10));
  assert.equal(runnerCalls.at(-1)[0].index, doc.rows.indexOf(rowBeta));
  assert.equal(runnerCalls.at(-1)[0].reviewAdvice, '', '未译条目点翻译本条时 reviewAdvice 为空串');
  finishGate();
  await p2;

  // 3) mount() resets stale proofNote so new document doesn't show old run summary.
  h.Quality.mount();
  h.getEl('reviewCheck').onclick();
  assert.doesNotMatch(h.getEl('proofStatus').textContent, /重译完成/, '切换文档 mount 后重置旧重译结论文案');
});

test('样式收口：强制触发词条不参与 sticky 吸顶避免遮挡，复检卡片声明块已合并', () => {
  const css = fs.readFileSync(require.resolve('./quality.css'), 'utf8');
  const forceRuleIdx = css.indexOf('#aliasPanel .aliasForceBar');
  const stickyRuleIdx = css.indexOf('#aliasPanel .qualityBar');
  assert.ok(forceRuleIdx > stickyRuleIdx, 'aliasForceBar 覆盖规则位于通用 sticky 规则之后');
  assert.match(css.slice(forceRuleIdx, forceRuleIdx + 120), /position:\s*static/);
  const blocks = css.match(/^#reviewRows \.finding\s*\{/gm) || [];
  assert.equal(blocks.length, 1, '#reviewRows .finding 顶层选择器合并为一个声明块');
});

test('存在阻断性 error 时导出按钮保持禁用，仅在重译修复错误后才重新启用', async () => {
  const h = createQuality({routeMap: {translate: {id: 't', model: 'm', endpoint: 'http://127.0.0.1:1/v1'}}});
  const raw = JSON.stringify({entries: {
    0: {uid: 0, comment: 'MacroRow', key: ['M'], content: 'Hello {{user}} world', order: 1},
  }});
  const doc = h.openBook(raw);
  const targetRow = doc.rows.find(r => r.source === 'Hello {{user}} world');
  targetRow.draft = '你好，缺少宏的译文'; // error: missing {{user}}

  h.getEl('reviewCheck').onclick();
  assert.equal(h.getEl('reviewExport').disabled, true, '存在 error 打开复检弹窗时导出按钮必须保持禁用');

  let mode = 'fail';
  h.setReviewRunner(async tasks => {
    if (mode === 'fail') return {completed: 0, failed: tasks.length, skipped: 0, aborted: false, total: tasks.length};
    for (const t of tasks) { doc.rows[t.index].draft = '你好 {{user}} 世界'; doc.rows[t.index].error = ''; }
    return {completed: tasks.length, failed: 0, skipped: 0, aborted: false, total: tasks.length};
  });

  // Failed retranslate leaves error in place -> export must stay disabled.
  let errCard = h.getEl('reviewRows').children.find(c => (c.className || '').includes('error'));
  assert.ok(errCard, '存在 error 复检卡片');
  let retryBtn = errCard.children.flatMap(c => c.children || []).find(b => b.textContent === '按意见重译');
  await retryBtn.onclick({stopPropagation: noop});
  assert.equal(h.getEl('reviewExport').disabled, true, '重译失败未修复 error 时导出按钮仍须禁用');

  // Successful retranslate fixes macro error -> export becomes enabled.
  mode = 'pass';
  errCard = h.getEl('reviewRows').children.find(c => (c.className || '').includes('error'));
  retryBtn = errCard.children.flatMap(c => c.children || []).find(b => b.textContent === '按意见重译');
  await retryBtn.onclick({stopPropagation: noop});
  assert.equal(h.getEl('reviewExport').disabled, false, 'error 修复后导出按钮恢复可用');
});
