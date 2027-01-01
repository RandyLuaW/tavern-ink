'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const {runBatch} = require('./batch.cjs');
const Ink = require('./core.js');
const {createLog} = require('./trace.js');

const source = fs.readFileSync(require.resolve('./app.js'), 'utf8');
const noop = () => {};

function harness({raw, batchSize = 4, concurrency = 1, savedPrefs = null, useRealTrace = false} = {}) {
  const elements = new Map();
  function element() {
    return {
      value: '', textContent: '', dataset: {}, classList: {toggle: noop, add: noop, remove: noop},
      children: [], replaceChildren(...c) { this.children = c; }, append(...c) { this.children.push(...c); },
      getBoundingClientRect: () => ({top: 0, bottom: 1}),
      querySelector: () => ({getBoundingClientRect: () => ({top: 0, bottom: 1}), replaceWith: noop}), querySelectorAll: () => [],
      showModal() { this.open = true; }, close() { this.open = false; },
    };
  }
  function get(id) {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  }
  const batchesReceived = [], captured = [], notes = [];
  let confirmNext = true, replyFn = null, beforeEmit = null;
  const mockCall = async (_system, input) => {
    const payload = JSON.parse(input);
    if (Array.isArray(payload.items) && payload.items.length > 1) {
      return JSON.stringify({
        items: payload.items.map(it => {
          const res = replyFn ? replyFn(it) : {translation: it.text.replace('Harbor', '港口').replace('Gate', '城门').replace('Port', '门户')};
          return {id: it.id, ...res};
        }),
      });
    }
    const single = Array.isArray(payload.items) ? payload.items[0] : payload;
    const res = replyFn ? replyFn(single) : {translation: single.text.replace('Harbor', '港口').replace('Gate', '城门').replace('Port', '门户')};
    return res.translation;
  };
  const context = vm.createContext({
    document: {getElementById: get, querySelector: () => null, querySelectorAll: () => [], body: element(), createElement: element},
    window: {}, location: {protocol: 'http:', hostname: '127.0.0.1', port: '17642'},
    addEventListener: noop, confirm: () => confirmNext, setTimeout, clearTimeout, AbortController, URL, console,
    Ink, InkAliases: require('./aliases.js'),
    Profiles: {refresh: async () => {}, route: () => ({id: 'mock', model: 'demo', endpoint: 'http://127.0.0.1:12345/v1'})},
    InkTrace: useRealTrace ? createLog() : {start: () => 1, end: noop, note: noop},
    Projects: {capture: d => captured.push(d.rows.map(r => r.draft))},
    Quality: {check: noop, changed: noop, mount: noop, transform: () => x => x},
    Terms: {ready: () => Promise.resolve(), prepare: noop, forText: () => ''},
    InkTools: {
      confirmRun: noop, runOptions: () => ({batchSize, concurrency}), edits: task => ({task}), stream: noop,
      ...(savedPrefs ? {savedLimits: () => savedPrefs} : {}),
    },
    ReviewRow: null,
  });
  context.InkTools.stream = async (path, data, signal, emit) => {
    batchesReceived.push({path, data: JSON.parse(JSON.stringify(data))});
    const result = await runBatch({
      ...data, profile: {context: 8192, output: 1024}, signal, emit,
      call: async (sys, input, batchId) => {
        if (data.trace === true) {
          emit({type: 'request', batchId, request: {method: 'POST', url: 'http://127.0.0.1:12345/v1/chat/completions', body: input, timeoutMs: 180000}});
        }
        const out = await mockCall(sys, input);
        if (beforeEmit) await beforeEmit({batchId, signal, doc: vm.runInContext('doc', context)});
        if (data.trace === true) emit({type: 'http', batchId, status: 200});
        return out;
      },
    });
    signal.throwIfAborted();
    return result;
  };
  vm.runInContext(source, context, {filename: 'app.js'});
  vm.runInContext(`
    doc = Ink.parse(RAW_JSON);
    row = doc.rows[0];
    dirty = false;
  `, Object.assign(context, {RAW_JSON: raw || JSON.stringify({name: 'Book', entries: {
    1: {uid: 1, comment: 'Harbor', name: 'Port', key: ['Harbor'], content: 'Harbor town', order: 1},
    2: {uid: 2, comment: 'Gate', key: ['Gate'], content: 'Gate hall', order: 2},
  }})}));
  const getDoc = () => vm.runInContext('doc', context);
  return {
    ctx: context, get, getDoc, get doc() { return getDoc(); },
    retranslate: (tasks, opts) => context.window.InkReviewRetranslate(tasks, opts),
    batches: batchesReceived, captured, notes,
    setReply: fn => { replyFn = fn; },
    setBeforeEmit: fn => { beforeEmit = fn; },
    setConfirm: v => { confirmNext = v; },
  };
}

test('复检意见与旧译文按行传给翻译模型，仅通过结构检查的译文替换原稿', async () => {
  const h = harness();
  const r0 = h.getDoc().rows.find(r => r.meta !== '条目名' && r.source === 'Harbor town');
  const r1 = h.getDoc().rows.find(r => r.meta !== '条目名' && r.source === 'Gate hall');
  r0.draft = '旧港口';
  r1.draft = '旧城门';
  const seen = [];
  h.setReply(item => {
    seen.push(item);
    return {translation: item.id === 0 ? '新港口城' : '漏宏占位测试'};
  });
  const progress = [];
  const res = await h.retranslate([
    {index: h.getDoc().rows.indexOf(r0), reviewAdvice: '「港口」用词生硬，建议结合上下文'},
    {index: h.getDoc().rows.indexOf(r1), reviewAdvice: '漏译了修饰词'},
  ], {onProgress: p => progress.push(p)});
  assert.equal(res.completed, 2);
  assert.equal(res.failed, 0);
  assert.equal(r0.draft, '新港口城');
  assert.equal(r1.draft, '漏宏占位测试');
  assert.equal(h.batches.length, 1);
  const sent = h.batches[0].data.items;
  assert.equal(sent.length, 2);
  assert.match(sent[0].reviewAdvice, /用词生硬/);
  assert.equal(sent[0].previousTranslation, '旧港口');
  assert.match(sent[1].reviewAdvice, /漏译了修饰词/);
  assert.equal(sent[1].previousTranslation, '旧城门');
  assert.ok(progress.length >= 1 && progress.at(-1).completed === 2);
  assert.ok(h.captured.length >= 1, '每批完成后写入项目进度');
  assert.deepEqual(h.getDoc().rows.filter(r => r.meta !== '条目名').map(r => r.source), ['Harbor town', 'Gate hall']);
});

test('重译译文丢失宏或占位符时保留旧译并写明错误，不影响其他条目', async () => {
  const h = harness();
  const doc = h.getDoc();
  // Give one row a macro token so Ink.check guards it.
  const r0 = doc.rows.find(r => r.meta !== '条目名');
  r0.source = 'Hello {{user}} in Harbor';
  r0.path = [...r0.path.slice(0, -1), 'content'];
  r0.draft = '旧译 {{user}}';
  const r1 = doc.rows.find(r => r !== r0 && r.meta !== '条目名');
  r1.draft = '原城门译文';
  const i0 = doc.rows.indexOf(r0), i1 = doc.rows.indexOf(r1);
  h.setReply(item => ({translation: item.id === i0 ? '没有宏的新译文' : '城门新译文'}));
  const res = await h.retranslate([
    {index: i0, reviewAdvice: '语气不对'},
    {index: i1, reviewAdvice: '更准确一点'},
  ]);
  assert.equal(res.completed, 1);
  assert.equal(res.failed, 1);
  assert.equal(r0.draft, '旧译 {{user}}', '宏丢失时绝不覆盖旧译文');
  assert.match(r0.error, /占位符|宏/);
  assert.equal(r1.draft, '城门新译文');
});

test('多条问题意见合并去重到同一条目，锁定与越界索引自动忽略', async () => {
  const h = harness();
  const doc = h.getDoc();
  const r = doc.rows.find(x => x.meta !== '条目名');
  r.draft = '旧稿';
  const locked = doc.rows.find(x => x.locked) || doc.rows[0];
  const idx = doc.rows.indexOf(r);
  h.setReply(() => ({translation: '修正后的中文'}));
  const res = await h.retranslate([
    {index: idx, reviewAdvice: '第一条意见'},
    {index: idx, reviewAdvice: '第一条意见'},
    {index: idx, reviewAdvice: '第二条意见'},
    {index: 9999, reviewAdvice: '越界'},
  ]);
  assert.equal(res.completed, 1);
  const sent = h.batches[0].data.items[0];
  assert.equal(sent.reviewAdvice.split('；').length, 2);
  assert.equal(r.draft, '修正后的中文');
});

test('用户中途停止重译时保留已完成批次，未完成条目原译文不动', async () => {
  const h = harness({batchSize: 1, concurrency: 1});
  const doc = h.getDoc();
  const targets = doc.rows.filter(r => r.meta !== '条目名').slice(0, 2);
  targets.forEach((r, i) => { r.draft = '旧译' + i; });
  let callCount = 0;
  h.setReply(item => {
    callCount++;
    return {translation: '新译文' + callCount};
  });
  const ac = new AbortController();
  let firstDone = false;
  // Abort after first item's result was delivered and committed.
  const origStream = h.ctx.InkTools.stream;
  h.ctx.InkTools.stream = async (path, data, signal, emit) => {
    const wrapped = ev => {
      emit(ev);
      if (ev.type === 'finish') { firstDone = true; ac.abort(); }
    };
    return origStream(path, data, ac.signal, wrapped);
  };
  const tasks = targets.map(r => ({index: doc.rows.indexOf(r), reviewAdvice: '请重译'}));
  const res = await h.retranslate(tasks, {signal: ac.signal});
  assert.equal(firstDone, true);
  assert.equal(res.aborted, true);
  assert.equal(targets[0].draft, '新译文1');
  assert.equal(targets[1].draft, '旧译1', '未重译成功的条目保留原译文');
});

test('重译过程中条目原文被改动时不把旧回复写进新内容', async () => {
  const h = harness({batchSize: 1, concurrency: 1});
  const r = h.getDoc().rows.find(x => x.meta !== '条目名');
  r.draft = '原译';
  const idx = h.getDoc().rows.indexOf(r);
  h.setBeforeEmit(async ({batchId}) => {
    if (batchId === 1) r.source = 'Changed externally';
  });
  const res = await h.retranslate([{index: idx, reviewAdvice: '重译'}]);
  assert.equal(res.completed, 0);
  assert.equal(res.failed, 1);
  assert.equal(r.draft, '原译');
});

test('仅条目名筛选只让条目名进入批译，未填译文条目名导出时保留原名', async () => {
  const raw = JSON.stringify({name: 'Book', entries: {
    1: {uid: 1, comment: 'Harbor', name: 'Port', key: ['Harbor'], content: 'Harbor town', order: 1},
    2: {uid: 2, comment: 'Gate', key: ['Gate'], content: 'Gate hall', order: 2},
  }});
  const doc0 = Ink.parse(raw);
  for (const r of doc0.rows) if (r.meta === '条目名' && r.bookId === '1' && !r.secondaryName) r.draft = '译名·' + r.bookId;
  const built = JSON.parse(Ink.build(doc0));
  assert.equal(built.entries[1].comment, '译名·1');
  assert.equal(built.entries[1].name, 'Port', '独立附加 name 未选译文时保留原值');
  assert.equal(built.entries[1].content, 'Harbor town', '正文未译时保持原文');
  assert.equal(built.entries[2].comment, 'Gate');

  const h = harness({raw});
  h.get('filter').value = '条目名';
  h.get('filter').onchange?.();
  const batchTexts = [];
  const origStream = h.ctx.InkTools.stream;
  h.ctx.InkTools.stream = async (path, data, signal, emit) => {
    if (path === '/translate/batch' && data.items) batchTexts.push(...data.items.map(it => it.text));
    return origStream(path, data, signal, emit);
  };
  h.setReply(it => ({translation: it.text.replace('Harbor', '港口').replace('Port', '门户').replace('Gate', '城门')}));
  await h.get('batch').onclick();
  assert.equal(h.get('config').open, true, '批译设置弹窗正常打开：' + h.get('toast').textContent);
  await h.get('configure').onsubmit({preventDefault: noop});
  assert.ok(batchTexts.length >= 1, '触发了批译请求');
  assert.ok(!batchTexts.some(t => t.includes('Harbor town') || t.includes('Gate hall')), '未把正文行送进仅条目名批译：' + JSON.stringify(batchTexts));
  assert.ok(batchTexts.some(t => t === 'Harbor' || t === 'Port'), '条目名原文被送入批译：' + JSON.stringify(batchTexts));
});

test('旧译含未闭合宏、游离括号或保留占位符时安全降级且不抛错，健康旧译仍按遮罩传入', async () => {
  const h = harness({batchSize: 4, concurrency: 1});
  const doc = h.getDoc();
  const rows = doc.rows.filter(r => r.meta !== '条目名');
  const r0 = rows[0], r1 = rows[1];
  // Add two more content rows so we can cover unclosed macro, stray brace, token collision and healthy cases.
  r0.source = 'Hello {{user}} in Harbor';
  r0.draft = '旧译 {{user'; // unclosed macro -> Ink.check fails
  r1.source = 'Gate hall';
  r1.draft = '坏译残留 ⟦T0⟧'; // literal reserved placeholder -> Ink.mask throws
  const extraDoc = Ink.parse(JSON.stringify({entries: {
    91: {uid: 91, comment: 'C', key: ['C'], content: 'River Gate bridge', order: 1},
    92: {uid: 92, comment: 'D', key: ['D'], content: 'Stone Port street', order: 2},
  }}));
  const r2 = extraDoc.rows.find(r => r.meta !== '条目名' && r.source === 'River Gate bridge');
  const r3 = extraDoc.rows.find(r => r.meta !== '条目名' && r.source === 'Stone Port street');
  r2.draft = '}} 未配对结束符'; // stray closing braces -> omit previousTranslation
  r3.draft = '旧石港街'; // healthy draft -> masked previousTranslation sent
  const indices = [r0, r1, r2, r3].map(r => {
    doc.rows.push(r);
    return doc.rows.length - 1;
  });
  // Untranslated row with default untranslated finding text passed as reviewAdvice.
  const r4 = Object.create(r3);
  Object.assign(r4, {index: doc.rows.length, source: 'Untranslated Harbor', draft: '', locked: false});
  doc.rows.push(r4);
  indices.push(doc.rows.indexOf(r4));

  const sentSeen = [];
  h.setReply(item => {
    sentSeen.push(item);
    return {translation: item.text.includes('⟦T0⟧') ? '新译文 ⟦T0⟧ ' + item.id : '新译文' + item.id};
  });
  const res = await h.retranslate([
    {index: indices[0], reviewAdvice: '人称称谓错误'},
    {index: indices[1], reviewAdvice: '漏译修饰词'},
    {index: indices[2], reviewAdvice: '语序不通'},
    {index: indices[3], reviewAdvice: '用词生硬'},
    {index: indices[4], reviewAdvice: '尚未翻译，导出时保留原文。'},
  ]);
  assert.equal(res.completed, 5, '坏旧译不阻断重译整批：' + JSON.stringify(res));
  const sent = h.batches[0].data.items;
  assert.equal(sent.length, 5);
  assert.equal(sent[0].previousTranslation, undefined, '未闭合宏旧译不传 previousTranslation');
  assert.equal(sent[1].previousTranslation, undefined, '含 ⟦T0⟧ 旧译不传 previousTranslation');
  assert.equal(sent[2].previousTranslation, undefined, '未配对 }} 旧译不传 previousTranslation');
  assert.equal(sent[3].previousTranslation, '旧石港街', '健康旧译正常传入');
  for (const it of sent) assert.ok(!String(it.previousTranslation || '').includes('⟦'), 'previousTranslation 不含保留占位符');
  assert.equal(sent[0].reviewAdvice, '人称称谓错误', '旧译有问题时模型意见仍正常传给模型');
  assert.equal(sent[4].reviewAdvice, undefined, '未译提示语不作为模型修改意见发送');
});

test('重译合批与并发读取已保存偏好 savedLimits，不受上次单条任务锁死影响', async () => {
  const entries = {};
  for (let i = 1; i <= 10; i++) entries[i] = {uid: i, comment: 'E' + i, key: ['K' + i], content: 'Harbor item ' + i, order: i};
  const h = harness({raw: JSON.stringify({name: 'B', entries}), batchSize: 1, concurrency: 1, savedPrefs: {batchSize: 4, concurrency: 2}});
  const targets = h.getDoc().rows.filter(r => r.meta !== '条目名');
  h.setReply(it => ({translation: '译文' + it.id}));
  const res = await h.retranslate(targets.map(r => ({index: h.getDoc().rows.indexOf(r), reviewAdvice: '修'})));
  assert.equal(res.completed, 10);
  assert.equal(h.batches[0].data.batchSize, 4);
  assert.equal(h.batches[0].data.concurrency, 2);
});

test('重译运行日志接入 request/http 事件，并按结果正确归类完成、异常与已停止', async () => {
  // 1) Success -> state 'done' with request/http recorded.
  const h1 = harness({useRealTrace: true});
  const r1 = h1.getDoc().rows.find(r => r.meta !== '条目名');
  r1.draft = '旧译';
  h1.setReply(() => ({translation: '成功的新译文'}));
  await h1.retranslate([{index: h1.getDoc().rows.indexOf(r1), reviewAdvice: '优化'}]);
  const log1 = h1.ctx.InkTrace.entries.find(e => e.label === '复检意见重译');
  assert.ok(log1, '创建重译日志条目');
  assert.equal(log1.state, 'done', '全部成功归类为完成');
  assert.ok(log1.calls.length >= 1, 'request 事件写入日志请求记录');
  assert.ok(!log1.error);

  // 2) Item failure -> state 'error' with error text.
  const h2 = harness({useRealTrace: true});
  const r2 = h2.getDoc().rows.find(r => r.meta !== '条目名' && r.source.includes('{{') === false);
  r2.source = 'Hello {{user}} Gate';
  r2.draft = '旧 {{user}}';
  h2.setReply(() => ({translation: '丢失宏的译文'}));
  const res2 = await h2.retranslate([{index: h2.getDoc().rows.indexOf(r2), reviewAdvice: '修'}]);
  assert.equal(res2.failed, 1);
  const log2 = h2.ctx.InkTrace.entries.find(e => e.label === '复检意见重译');
  assert.equal(log2.state, 'error', '含失败项时不能被误归类为 done');
  assert.ok(log2.error.length > 0);

  // 3) Abort -> state 'stopped' (not error or done).
  const h3 = harness({batchSize: 1, concurrency: 1, useRealTrace: true});
  const rows3 = h3.getDoc().rows.filter(r => r.meta !== '条目名');
  rows3.forEach(r => { r.draft = '旧译'; });
  const ac = new AbortController();
  h3.setReply(() => ({translation: '新译文甲'}));
  const origStream = h3.ctx.InkTools.stream;
  h3.ctx.InkTools.stream = async (path, data, _signal, emit) => origStream(path, data, ac.signal, ev => {
    emit(ev);
    if (ev.type === 'finish') ac.abort();
  });
  await h3.retranslate(rows3.map(r => ({index: h3.getDoc().rows.indexOf(r), reviewAdvice: '修'})), {signal: ac.signal});
  const log3 = h3.ctx.InkTrace.entries.find(e => e.label === '复检意见重译');
  assert.equal(log3.state, 'stopped', '中止归类为已停止（stopped）');
});
