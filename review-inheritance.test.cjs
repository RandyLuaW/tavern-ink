'use strict';

// Synthetic-only QA tests for post-translation review (review.js / quality.js)
// and version inheritance (reuse.js / projects.js / quality.js).
// No real user files, no network, no paid model calls.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const Ink = require('./core.js');
const Review = require('./review.js');
const Reuse = require('./reuse.js');
const BookCompat = require('./book.js');
const Aliases = require('./aliases.js');
const Cards = require('./cards.js');

function fakeElement(tag = 'div') {
  const el = {
    tagName: String(tag).toUpperCase(),
    children: [], textContent: '', value: '', checked: false,
    hidden: false, disabled: false, open: false, className: '',
    style: {}, dataset: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    append(...items) { el.children.push(...items); },
    appendChild(item) { el.children.push(item); return item; },
    replaceChildren(...items) { el.children = [...items]; },
    setAttribute() {}, removeAttribute() {},
    querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    focus() {},
    showModal() { el.open = true; },
    close() { el.open = false; el.onclose?.(); },
  };
  return el;
}

function createFakeIndexedDB() {
  const databases = new Map();
  function schedule(fn) { queueMicrotask(fn); }
  function makeRequest(run) {
    const req = { result: undefined, onsuccess: null, onerror: null };
    schedule(() => {
      run(req);
      req.onsuccess?.();
    });
    return req;
  }
  function open(name) {
    const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null, error: null };
    schedule(() => {
      let stores = databases.get(name);
      const fresh = !stores;
      if (fresh) { stores = new Map(); databases.set(name, stores); }
      const getStore = sname => {
        if (!stores.has(sname)) stores.set(sname, new Map());
        return stores.get(sname);
      };
      const makeObjectStore = (sname, tx) => {
        const map = getStore(sname);
        return {
          createIndex() {},
          get(key) {
            const r = makeRequest(x => { x.result = structuredClone(map.get(key)); });
            if (tx) tx.track(r);
            return r;
          },
          getAll() {
            const r = makeRequest(x => { x.result = [...map.values()].map(v => structuredClone(v)); });
            if (tx) tx.track(r);
            return r;
          },
          add(value, key) {
            const r = makeRequest(x => {
              if (map.has(key)) { tx?.fail(); return; }
              map.set(key, structuredClone(value));
              x.result = key;
            });
            if (tx) tx.track(r);
            return r;
          },
          put(value, key) {
            const r = makeRequest(x => { map.set(key, structuredClone(value)); x.result = key; });
            if (tx) tx.track(r);
            return r;
          },
          delete(key) {
            const r = makeRequest(() => { map.delete(key); });
            if (tx) tx.track(r);
            return r;
          },
        };
      };
      const db = {
        createObjectStore(sname) {
          getStore(sname);
          return { createIndex() {} };
        },
        transaction(storeNames) {
          const tx = {
            pending: 0, finished: false, aborted: false,
            oncomplete: null, onabort: null, onerror: null,
            track(r) {
              tx.pending++;
              queueMicrotask(() => { queueMicrotask(() => { tx.pending--; }); });
            },
            abort() { tx.aborted = true; },
            fail() { tx.aborted = true; },
            objectStore: sname => makeObjectStore(sname, tx),
          };
          // Fire completion on a later task after all queued request microtasks settle.
          const check = () => {
            if (tx.finished) return;
            if (tx.pending === 0) {
              tx.finished = true;
              if (tx.aborted) tx.onabort?.(); else tx.oncomplete?.();
            } else setTimeout(check, 0);
          };
          setTimeout(check, 0);
          return tx;
        },
      };
      req.result = db;
      if (fresh) {
        req.transaction = { objectStore: sname => ({ createIndex() {} }) };
        req.onupgradeneeded?.();
      }
      queueMicrotask(() => req.onsuccess?.());
    });
    return req;
  }
  return {
    api: { open },
    dump(dbName, storeName) {
      return [...(databases.get(dbName)?.get(storeName)?.values() || [])].map(v => structuredClone(v));
    },
  };
}

function createWorkbench() {
  const elements = new Map();
  const getEl = id => {
    if (!elements.has(id)) elements.set(id, fakeElement(id));
    return elements.get(id);
  };
  const store = createFakeIndexedDB();
  const notes = [];
  const ctx = {
    console, setTimeout, clearTimeout, queueMicrotask, structuredClone,
    crypto: globalThis.crypto, TextEncoder, TextDecoder, Blob,
    Ink, InkReview: Review, Reuse, BookCompat, InkAliases: Aliases, Cards,
    indexedDB: store.api,
    $: getEl,
    document: {
      getElementById: getEl,
      createElement: tag => fakeElement(tag),
      querySelector: () => null,
      body: fakeElement('body'),
    },
    show: (id, yes) => { getEl(id).hidden = !yes; },
    set: (id, text) => { getEl(id).textContent = text; },
    confirm: () => true,
    safe: fn => (...args) => fn(...args),
    tell: msg => notes.push(String(msg)),
    addEventListener() {},
    clearFilters() {},
    leave: () => true,
    Terms: { ready: async () => {}, load: () => {}, restore: () => {} },
    HistoryView: { render() {} },
    fingerprint: async text => require('node:crypto').createHash('sha256').update(typeof text==='string'?text:new Uint8Array(text)).digest('hex'),
    Profiles: { route: () => null },
    routeMeta: () => ({}),
    describe: () => 'mock-route',
    stem: () => (ctx.doc?.file || 'book').replace(/\.(json|png)$/i, ''),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext('var doc = null, row = null, dirty = false, busy = null; const issue = r => r.error || (r.draft ? Ink.check(r.source, r.draft) : "");', ctx);
  for (const file of ['quality.js', 'projects.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), ctx, { filename: file });
  }
  vm.runInContext('var mount = d => { doc = d; dirty = false; row = d.rows[0]; Quality.mount(); };', ctx);
  return {
    ctx, getEl, store, notes,
    Projects: vm.runInContext('Projects', ctx),
    Quality: vm.runInContext('Quality', ctx),
    doc: () => vm.runInContext('doc', ctx),
    clickConfirm: () => getEl('confirmUpgrade').onclick(),
  };
}

const plain = value => JSON.parse(JSON.stringify(value));

const cardRaw = (entries, extra = {}) => JSON.stringify({
  spec: 'chara_card_v3',
  data: { name: 'Mimi', creator: 'tester', description: 'A cat girl.', character_book: { entries }, ...extra },
});

test('旧版按 chara 行序建档后，识别大写 CCV3 仍按原指纹恢复并同步正确编号',async()=>{
  const wb=createWorkbench(),one={id:1,keys:['cat'],enabled:true,content:'Hello'},two={...one,id:2};
  const v2=cardRaw([two,one]).replace('v3','v2'),v3=cardRaw([one,two]);
  const buffer=await new Blob([Uint8Array.from([137,80,78,71,13,10,26,10]),Cards.chunk('chara',v2),Cards.chunk('CCV3',v3),
    Uint8Array.from([0,0,0,0,73,69,78,68,174,66,96,130])]).arrayBuffer();
  wb.ctx.Cards={parse:b=>Cards.parse(b,v2)};
  await wb.Projects.intake(null,'old.png',false,buffer);
  wb.doc().rows[0].draft='第二条';
  assert.equal(await wb.Projects.capture(wb.doc()),true);
  wb.ctx.Cards=Cards;
  await wb.Projects.intake(null,'old.png',false,buffer);
  const doc=wb.doc();
  assert.equal(doc.png.historical,true);
  assert.equal(doc.rows[0].bookId,'2');
  assert.equal(doc.rows[0].draft,'第二条');
  const png=Cards.parse(await doc.png.build(doc,Ink.build(doc),Ink).arrayBuffer());
  assert.deepEqual(Ink.parse(png.raw).rows.slice(0,2).map(r=>r.source),['Hello','第二条']);
});

test('标准内嵌书升级到需要修复的格式时，不把旧版无需转换误认为用户取消修复', async () => {
  const wb=createWorkbench();
  const original=cardRaw([{id:1,keys:['cat'],enabled:true,content:'The kitten sleeps.'}]);
  await wb.Projects.intake(original,'Format.json',false,null,null);
  const old=wb.doc();
  assert.equal(BookCompat.inspect(old.raw).needsFix,false);
  await wb.Projects.capture(old);
  const next=cardRaw([{uid:1,key:['cat'],disable:false,content:'The kitten sleeps.'}]);
  await wb.Projects.intake(next,'Format.json',false,null,old.project.id);
  assert.equal(wb.getEl('keepTerms').checked,true);
  await wb.clickConfirm();
  assert.equal(wb.doc().bookOptions.compat,true);
});

// ---------- 一、正向回归测试（当前行为正确，锁定防退化） ----------

test('复检：结构完整译文不报，宏损坏为错误、空译为未译，术语缺失给出对照', () => {
  const doc = Ink.parse(JSON.stringify({ entries: [
    { uid: 1, key: ['Rivergate'], content: 'Rivergate welcomes {{user}}.' },
    { uid: 2, key: ['b'], content: 'Keep {{char}} safe.' },
    { uid: 3, key: ['c'], content: 'Untranslated line here.' },
  ] }));
  doc.rows[0].draft = '河门镇欢迎 {{user}}。';
  doc.rows[1].draft = '请保护他。'; // 丢了 {{char}}
  doc.rows[2].draft = '';
  const findings = Review.scan(doc, [{ source: 'Rivergate', target: '河门镇' }]);
  assert.deepEqual(findings, [
    { index: 1, level: 'error', message: findings[0].message },
    { index: 2, level: 'info', message: '尚未翻译，导出时保留原文。' },
  ]);
  assert.match(findings[0].message, /宏、标签或占位符/);

  doc.rows[1].draft = '请保护 {{char}} 安全。';
  doc.rows[2].draft = '这是一段完整的中文译文。';
  assert.deepEqual(Review.scan(doc, [{ source: 'Rivergate', target: '河门镇' }]), []);

  doc.rows[0].draft = '小镇欢迎 {{user}}。'; // 漏了词库译名“河门镇”
  const termWarn = Review.scan(doc, [{ source: 'Rivergate', target: '河门镇' }]);
  assert.ok(termWarn.some(f => f.level === 'warning' && f.message.includes('Rivergate → 河门镇')));
});

test('版本继承端到端：Projects+IndexedDB 真实建档升级、译文沿用与两版本隔离', async () => {
  const wb = createWorkbench();
  const v1Raw = cardRaw([{ uid: 1, key: ['cat'], content: 'Cats like fish.' }]);
  await wb.Projects.intake(v1Raw, 'Cats.json', false, null, null);
  const d1 = wb.doc();
  d1.rows[0].draft = '猫咪爱吃鱼。（人工修订）';
  d1.glossary = { summary: '轻松日常', world: '小镇', terms: [{ source: 'fish', target: '鱼' }] };
  assert.equal(await wb.Projects.capture(d1), true);
  const v1Meta = wb.store.dump('tavern-ink-projects', 'versions')[0];

  const v2Raw = cardRaw([
    { uid: 1, key: ['cat'], content: 'Cats like fish.' },
    { uid: 2, key: ['dog'], content: 'Dogs like bones.' },
  ]);
  await wb.Projects.intake(v2Raw, 'Cats.json', false, null, v1Meta.id);
  assert.equal(wb.getEl('upgradeDialog').open, true);
  wb.getEl('keepTerms').checked = true;
  await wb.clickConfirm();

  const d2 = wb.doc();
  assert.equal(d2.project.version, 2);
  assert.equal(d2.project.from, 1);
  assert.equal(d2.rows[0].draft, '猫咪爱吃鱼。（人工修订）');
  assert.equal(d2.rows[0].change, '已复用');
  assert.equal(d2.rows[1].draft, '');
  assert.equal(d2.rows[1].change, '新增');
  assert.equal(d2.glossary.summary, '轻松日常');

  d2.rows[0].draft = '猫猫喜欢小鱼干。';
  await wb.Projects.capture(d2);

  // 重新通过同一原件走 digest 去重恢复 v1，确认 v2 修改未污染旧版
  await wb.Projects.intake(v1Raw, 'Cats.json', false, null, null);
  assert.equal(wb.doc().project.version, 1);
  assert.equal(wb.doc().rows[0].draft, '猫咪爱吃鱼。（人工修订）');
});

test('版本继承端到端：触发词变化的条目既不沿用译文也不继承中文别名，未变条目正常继承', async () => {
  const wb = createWorkbench();
  const v1Raw = cardRaw([
    { uid: 1, key: ['cat'], content: 'Cats purr softly.' },
    { uid: 2, key: ['dog'], content: 'Dogs bark loudly.' },
  ]);
  await wb.Projects.intake(v1Raw, 'Pets.json', false, null, null);
  const d1 = wb.doc();
  d1.rows[0].draft = '猫咪轻声打呼噜。';
  d1.rows[1].draft = '狗狗大声吠叫。';
  d1.bookOptions = { selected: [
    { id: '1', source: 'cat', target: '猫咪' },
    { id: '2', source: 'dog', target: '小狗' },
  ] };
  wb.Quality.mount();
  assert.equal(d1.bookOptions.selected.length, 2);
  await wb.Projects.capture(d1);

  const v2Raw = cardRaw([
    { uid: 1, key: ['kitten'], content: 'Cats purr softly.' },
    { uid: 2, key: ['dog'], content: 'Dogs bark loudly.' },
  ]);
  await wb.Projects.intake(v2Raw, 'Pets.json', false, null, d1.project.id);
  assert.deepEqual([wb.getEl('keepAliases').checked, wb.getEl('carryAliases').textContent], [true, '继承未改动条目的 1 个中文触发词']);
  await wb.clickConfirm();

  const d2 = wb.doc();
  assert.equal(d2.rows[0].change, '需确认');
  assert.equal(d2.rows[0].draft, ''); // 不沿用
  assert.equal(d2.rows[0].previous.draft, '猫咪轻声打呼噜。'); // 可对照
  assert.equal(d2.rows[1].draft, '狗狗大声吠叫。'); // 未变条目沿用
  assert.deepEqual(plain(d2.bookOptions.selected), [{ id: '2', source: 'dog', target: '小狗' }]);
});

test('条目名独立保存和复用，正文变更时不凭同名沿用触发词', async () => {
  const wb = createWorkbench();
  const entry = {uid: 1, comment:'Harbor', key:['port'], content:'Boats arrive.'};
  await wb.Projects.intake(cardRaw([entry]), 'Harbor.json', false, null, null);
  const d = wb.doc();
  d.rows[0].draft = '船只到港。';
  d.rows[1].draft = '一只猫娘。';
  d.bookOptions = {selected:[{id:'1', source:'port', target:'港口'}]};
  wb.Quality.mount();
  await wb.Projects.capture(d);
  await wb.Projects.intake(cardRaw([entry]), 'Harbor.json', false, null, null);
  const reopened = wb.doc();
  assert.deepEqual(reopened.rows.map(r=>r.draft), ['船只到港。','一只猫娘。','']);
  assert.equal(reopened.rows[2].path.at(-1), 'comment');
  reopened.rows[2].draft = '海港';
  await wb.Projects.capture(reopened);
  await wb.Projects.intake(cardRaw([{...entry,content:'Trains arrive.'}]), 'Harbor.json', false, null, d.project.id);
  assert.equal(wb.getEl('keepAliases').checked,false);
  await wb.clickConfirm();
  const next=wb.doc();
  assert.equal(next.rows[0].change,'已改动');
  assert.equal(next.rows[0].draft,'');
  assert.equal(next.rows[2].draft,'海港');
  assert.equal(next.bookOptions.selected.length,0);
});

test('版本继承端到端：条目在旧版启用，新版改为停用或常驻后，不继承旧中文触发别名', async () => {
  for (const changedFlag of [{ disable: true }, { constant: true }]) {
    const wb = createWorkbench();
    const v1Raw = cardRaw([
      { uid: 1, key: ['cat'], content: 'Cats purr softly.', disable: false },
      { uid: 2, key: ['dog'], content: 'Dogs bark loudly.', disable: false },
    ]);
    await wb.Projects.intake(v1Raw, 'Flags.json', false, null, null);
    const d1 = wb.doc();
    d1.rows[0].draft = '猫咪打呼噜。';
    d1.rows[1].draft = '狗狗叫。';
    d1.bookOptions = { selected: [
      { id: '1', source: 'cat', target: '猫咪' },
      { id: '2', source: 'dog', target: '小狗' },
    ] };
    wb.Quality.mount();
    await wb.Projects.capture(d1);

    const v2Raw = cardRaw([
      { uid: 1, key: ['cat'], content: 'Cats purr softly.', disable: false, ...changedFlag },
      { uid: 2, key: ['dog'], content: 'Dogs bark loudly.', disable: false },
    ]);
    await wb.Projects.intake(v2Raw, 'Flags.json', false, null, d1.project.id);
    await wb.clickConfirm();

    const d2 = wb.doc();
    // 正文与键未变，仍沿用译文；但触发别名必须过滤掉停用/常驻项
    assert.equal(d2.rows[0].draft, '猫咪打呼噜。');
    assert.deepEqual(plain(d2.bookOptions.selected), [{ id: '2', source: 'dog', target: '小狗' }]);
  }
});

test('版本继承端到端：取消勾选词库与中文触发词时，只复用译文不带入旧词库和旧别名', async () => {
  const wb = createWorkbench();
  const v1Raw = cardRaw([{ uid: 1, key: ['cat'], content: 'Cats purr softly.' }]);
  await wb.Projects.intake(v1Raw, 'Opt.json', false, null, null);
  const d1 = wb.doc();
  d1.rows[0].draft = '猫咪打呼噜。';
  d1.glossary = { summary: '旧规范', world: '旧世界', terms: [{ source: 'cat', target: '猫咪' }] };
  d1.bookOptions = { selected: [{ id: '1', source: 'cat', target: '猫咪' }] };
  wb.Quality.mount();
  await wb.Projects.capture(d1);

  const v2Raw = cardRaw([
    { uid: 1, key: ['cat'], content: 'Cats purr softly.' },
    { uid: 2, key: ['bird'], content: 'Birds sing.' },
  ]);
  await wb.Projects.intake(v2Raw, 'Opt.json', false, null, d1.project.id);
  wb.getEl('keepTerms').checked = false;
  wb.getEl('keepAliases').checked = false;
  await wb.clickConfirm();

  const d2 = wb.doc();
  assert.equal(d2.rows[0].draft, '猫咪打呼噜。');
  assert.equal(d2.glossary.terms.length, 0);
  assert.equal(d2.glossary.summary, '');
  assert.equal(d2.bookOptions.selected.length, 0);
});

test('仅译条目名并追加中文触发词，重开项目后保留单字、原词、次关键词及正文', async () => {
  const wb = createWorkbench();
  const keys = ['東京駅', 'X', 'R&D', '/cat/i', '{{user}}'];
  const entry = {uid: 7, comment:'Station', key:keys, keysecondary:['train'], disable:false, content:'Welcome {{user}}.'};
  const raw = JSON.stringify({entries:{7:entry}});
  await wb.Projects.intake(raw, 'Station.json', false, null, null);
  const d=wb.doc();
  d.rows.find(r=>r.bookField==='comment').draft='车站';
  const choice = (source,target)=>({id:'7',source,target,model:true});
  d.bookOptions = {selected:[
    choice('東京駅','东京站'),choice('X','叉'),choice('X','叉'),
    choice('/cat/i','猫'),choice('{{user}}','用户'),choice('東京駅','東京駅')
  ],pending:[choice('R&D','研发')]};
  wb.Quality.mount();
  await wb.Projects.capture(d);
  await wb.Projects.intake(raw, 'Station.json', false, null, null);
  const restored=wb.doc();
  assert.equal(restored.bookOptions.selected.length,2);
  assert.equal(restored.bookOptions.pending.length,1);
  const out=wb.Quality.transform()(Ink.build(restored));
  assert.deepEqual(JSON.parse(out).entries[7],{...entry,comment:'车站',key:[...keys,'东京站','叉']});
  assert.equal(restored.raw,raw);
});

test('中文别名导出：未勾选候选（pending）只留存项目，不被写入导出副本', () => {
  const raw = cardRaw([{ uid: 1, key: ['cat'], content: 'Cats purr softly.', disable: false }]);
  const wb = createWorkbench();
  const tdoc = { raw, file: 'a.json', rows: [], glossary: { terms: [] }, bookOptions: {
    compat: true,
    selected: [],
    pending: [{ id: '1', source: 'cat', target: '猫咪' }],
  } };
  vm.runInContext('doc = __tdoc', Object.assign(wb.ctx, { __tdoc: tdoc }));
  wb.Quality.mount();
  const out = wb.Quality.transform()(raw);
  const entry = Object.values(JSON.parse(out).data.character_book.entries)[0];
  assert.ok(!entry.keys.includes('猫咪'));
  assert.deepEqual(plain(wb.Quality.inherited({ raw }, tdoc.bookOptions, new Set(['1']))), []);
});

// ---------- 二、误报、漏报和错误继承回归测试 ----------

test('[误报] 原文仅末尾多一个换行符且译文准确完整时，不应误报换行变化', () => {
  for (const source of ['The cat sleeps on the warm mat.\n', 'The cat sleeps on the warm mat.\r\n']) {
    const doc = Ink.parse(JSON.stringify({ entries: [{ uid: 1, key: ['cat'], content: source }] }));
    doc.rows[0].draft = '猫睡在温暖的垫子上。';
    const warnings = Review.scan(doc).filter(f => f.level === 'warning');
    assert.deepEqual(warnings, [], '末尾空行差异不应产生换行警告');
  }
});

test('[漏报] 中文译文中残留 7 词英文短句应提示英文残留漏译', () => {
  const source = 'She stared at him in silence for a long moment, then whispered her answer and turned away from the window.';
  const draft = '她沉默地盯了他很久，低声说道：“I will never forgive you for this.”随后转身离开了窗边。';
  const d = Ink.parse(JSON.stringify({ entries: [{ uid: 1, content: source }] }));
  d.rows[0].draft = draft;
  const findings = Review.scan(d);
  assert.ok(findings.some(f => f.level === 'warning' && /英文/.test(f.message)));
});

test('[漏报] 常见短日语问候照抄原文（少于 8 假名）应提示译文与原文相同', () => {
  for (const text of ['おはよう', 'こんにちは！', 'おかえり']) {
    const doc = Ink.parse(JSON.stringify({ entries: [{ uid: 1, content: text }] }));
    doc.rows[0].draft = text;
    const findings = Review.scan(doc);
    assert.ok(findings.some(f => f.level === 'warning' && f.message.includes('原文相同')), `应检出照抄：${text}`);
  }
});

test('[漏报] 英文段落漏译大半（汉字数仅为原文字母数的 18%，高于 15% 阈值）应提示过短或漏译', () => {
  const sentence = 'The ancient castle stood upon the northern cliff and watched over the dark sea. ';
  const source = sentence.repeat(8).trim(); // 约 520 个字母，单行无换行
  const doc = Ink.parse(JSON.stringify({ entries: [{ uid: 1, content: source }] }));
  const a = source.match(/[\p{L}\p{N}]/gu).length;
  // 构造 b ≈ 0.18 * a 的汉字串（漏掉约七成信息但高于 15% 旧阈值）
  const han = '古堡立于北崖俯瞰黑海见证历史兴衰与风雨变迁岁月流转不停歇';
  const targetLen = Math.ceil(a * 0.18);
  const fit = han.repeat(Math.ceil(targetLen / han.length)).slice(0, targetLen);
  doc.rows[0].draft = fit;
  assert.ok(fit.length >= a * 0.15, '构造样本须高于旧版 15% 阈值，排除旧阈值命中');
  const findings = Review.scan(doc);
  assert.ok(findings.some(f => f.level === 'warning' && /短|漏译|截断/.test(f.message)));
});

test('[漏报] 译文中的全大写英文句子（如 DO NOT OPEN THE DOOR）不应因无小写词而漏检', () => {
  const doc = Ink.parse(JSON.stringify({ entries: [{ uid: 1, content: 'She warned him never to enter that room alone.' }] }));
  doc.rows[0].draft = '她警告过他：“DO NOT OPEN THE DOOR” 千万别独自进去。';
  const findings = Review.scan(doc);
  assert.ok(findings.some(f => f.level === 'warning' && /英文/.test(f.message)));
});

test('[漏报联动] 术语复数形态（Wardens）应被 termHit 识别，避免漏注入词库与漏检译名', () => {
  assert.equal(Ink.termHit('the grey wardens march', 'Warden'), true);
  assert.equal(Ink.termHit('annual report', 'Ann'), false, 'Ann/annual 词边界防误报必须保持');
  const doc = Ink.parse(JSON.stringify({ entries: [{ uid: 1, content: 'The Grey Wardens guard the northern Wall.' }] }));
  doc.rows[0].draft = '灰衣卫兵守卫着北境长城。';
  const findings = Review.scan(doc, [{ source: 'Warden', target: '守望者' }]);
  assert.ok(findings.some(f => f.level === 'warning' && f.message.includes('Warden → 守望者')));
});

test('[旧译错误继承联动] 自动沿用的半截旧稿在升级后不能被标记为“本地复检通过”', async () => {
  const wb = createWorkbench();
  const unit = 'The ancient castle stood upon the northern cliff and watched over the dark sea. ';
  const source = unit.repeat(8).trim();
  const a = source.match(/[\p{L}\p{N}]/gu).length;
  const han = '古堡立于北崖俯瞰黑海见证历史兴衰与风雨变迁岁月流转不停歇';
  const partialDraft = han.repeat(20).slice(0, Math.ceil(a * 0.18));

  const v1Raw = cardRaw([{ uid: 1, key: ['castle'], content: source }]);
  await wb.Projects.intake(v1Raw, 'Castle.json', false, null, null);
  const d1 = wb.doc();
  d1.rows[0].draft = partialDraft; // 无宏错误、无 error，但实际漏译大半
  for (const r of d1.rows) if (r.meta === '角色卡') r.draft = '一只猫娘。';
  await wb.Projects.capture(d1);

  const v2Raw = cardRaw([
    { uid: 1, key: ['castle'], content: source },
    { uid: 2, key: [], content: '{"init":1}', comment: '[InitVar] init' },
  ]);
  await wb.Projects.intake(v2Raw, 'Castle.json', false, null, d1.project.id);
  await wb.clickConfirm();

  const d2 = wb.doc();
  assert.equal(d2.rows[0].draft, partialDraft, '确认当前确实自动沿用了半截旧稿');
  wb.Quality.check();
  // 期望：复检应提示漏译/过短风险（或标明未复核沿用项），不应给出“本地复检通过”
  assert.notEqual(wb.getEl('checkNote').textContent, '本地复检通过');
});

test('[错误继承] 内嵌世界书设定大幅改写时，应提示复核设定且默认不继承旧世界观翻译规范', async () => {
  const wb = createWorkbench();
  const v1Raw = cardRaw([{ uid: 1, key: ['setting'], content: 'Story takes place in a modern Tokyo high school campus.' }]);
  await wb.Projects.intake(v1Raw, 'Setting.json', false, null, null);
  const d1 = wb.doc();
  d1.rows[0].draft = '故事发生在东京的一所现代高中校园。';
  d1.glossary = { summary: '现代校园日常背景，对话轻松日常。', world: '现代东京校园', terms: [] };
  await wb.Projects.capture(d1);

  const v2Raw = cardRaw([{ uid: 1, key: ['setting'], content: 'Story takes place in a post-nuclear wasteland in year 2049.' }]);
  await wb.Projects.intake(v2Raw, 'Setting.json', false, null, d1.project.id);

  assert.match(wb.getEl('compareNote').textContent, /设定|规范/);
  assert.equal(wb.getEl('keepTerms').checked, false, '世界观设定改写时不应默认勾选继承旧翻译规范');
});

test('[错误继承] 升级继承中文触发词时不得把旧版 compat:false（保留原格式）静默改为 true', async () => {
  const wb = createWorkbench();
  // key/disable 旧字段触发 needsFix: true
  const v1Raw = cardRaw([{ uid: 1, key: ['cat'], disable: false, content: 'Cats purr softly.' }]);
  await wb.Projects.intake(v1Raw, 'Compat.json', false, null, null);
  const d1 = wb.doc();
  d1.rows[0].draft = '猫咪轻声呼噜。';
  d1.bookOptions = { compat: false, selected: [{ id: '1', source: 'cat', target: '猫咪' }] };
  wb.Quality.mount();
  assert.equal(d1.bookOptions.compat, false, '前置：旧版明确选择保留原格式');
  assert.equal(d1.bookOptions.selected.length, 1, '前置：暂停追加时仍保存已选别名');
  await wb.Projects.capture(d1);

  const v2Raw = cardRaw([
    { uid: 1, key: ['cat'], disable: false, content: 'Cats purr softly.' },
    { uid: 2, key: ['dog'], disable: false, content: 'Dogs bark.' },
  ]);
  await wb.Projects.intake(v2Raw, 'Compat.json', false, null, d1.project.id);
  assert.equal(wb.getEl('keepAliases').checked, true);
  await wb.clickConfirm();

  const d2 = wb.doc();
  assert.equal(d2.bookOptions.selected.length, 1, '中文别名已继承');
  assert.equal(d2.bookOptions.compat, false, '应继承旧版 compat:false，而不是默认重置为转换世界书结构');
});
