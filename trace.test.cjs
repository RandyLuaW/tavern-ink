'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createLog, timing} = require('./trace.js');

test('日志按编号区分并发批次，乱序结束和重复回调不串写', () => {
  let t = 10;
  const log = createLog(undefined, () => t);
  const a = log.start({label:'翻译', model:'示例', count:3});
  const b = log.start({label:'查证', count:1});
  log.request(a, {body:{messages:['A']}});
  log.request(b, {body:{input:'B'}});
  t += 1200;
  log.end(b, {error:'商源限流',status:429});
  log.note('准备重试');
  log.end(b, {status:200});
  log.request(b, {body:{input:'不应记录'}});
  const [note, failed, active] = log.entries;
  assert.equal(note.message,'准备重试');
  assert.equal(failed.state,'error');
  assert.equal(failed.error,'商源限流');
  assert.equal(failed.status,'429');
  assert.equal(failed.calls.length,1);
  assert.equal(JSON.parse(failed.calls[0].json).input,'B');
  assert.equal(timing(failed,t + 5000),'用时 1.2 秒');
  assert.equal(active.state,'pending');
  assert.equal(active.count,3);
  log.end(a,{status:200});
  assert.equal(active.state,'done');
});

test('发送前、等待中、超过设定时间和同任务再次发送分别计时', () => {
  let t = 0;
  const log = createLog(undefined, () => t);
  const id = log.start({});
  const [e] = log.entries;
  assert.match(timing(e, 500),/已等待 0.5 秒/);
  t = 500;
  log.request(id, {timeoutMs:3000});
  assert.match(timing(e, 1500),/请求已等待 1.0 秒/);
  assert.match(timing(e, 3500),/已达超时/);
  assert.equal(e.state,'pending');
  t = 4000;
  log.request(id, {timeoutMs:2000});
  assert.match(timing(e, 4200),/请求已等待 0.2 秒/);
  log.end(id, {error:'主动停止'});
  assert.equal(e.state,'error');
  assert.equal(timing(e, 9000),'用时 4.0 秒');
});

test('按翻译和术语流程主动停止时，日志单列已停止，不误报成功', () => {
  const log = createLog();
  const id = log.start({label:'正文翻译'});
  log.end(id, {status:'已停止'});
  log.end(id, {status:200});
  assert.equal(log.entries[0].state,'stopped');
});

test('只记录脱敏后的端点和当时的请求 JSON，原文和提示词保持原样', () => {
  const log = createLog();
  const id = log.start();
  const content = '<img src=demo> 原文 {{char}}\n⟦T1⟧';
  const body = {messages:[{role:'user',content}],max_tokens:4096};
  log.request(id, {url:'https://example.test/v1/chat/completions?private=omit#omit',
    headers:{unused:'omit'}, method:'POST', body});
  body.messages[0].content = '提交后改动';
  const call = log.entries[0].calls[0];
  assert.equal(call.url, 'https://example.test/v1/chat/completions');
  assert.equal(call.method, 'POST');
  assert.ok(!JSON.stringify(call).includes('omit'));
  assert.deepEqual(JSON.parse(call.json),{messages:[{role:'user',content}],max_tokens:4096});
  log.request(id, {url:'/v1/responses?q=omit',body:{authorization:'omit',api_key:'omit'}});
  assert.ok(!JSON.stringify(log.entries).includes('omit'));
});

test('清空后旧任务迟到的请求和异常不会恢复正文或覆盖新任务', () => {
  const log = createLog();
  const old = log.start();
  log.request(old, {body:{input:'旧正文'}});
  log.clear();
  assert.equal(log.entries.length,0);
  const next = log.start();
  log.request(old, {body:{input:'旧正文'}});
  log.end(old, {error:'旧错误'});
  assert.notEqual(old,next);
  assert.equal(log.entries.length,1);
  assert.equal(log.entries[0].state,'pending');
  assert.equal(log.entries[0].calls.length,0);
});

test('日志条数、每任务请求数均受限，优先保留进行中的任务', () => {
  const log = createLog();
  const id = log.start();
  for (let i=0; i<140; i++) log.note('提示 '+i);
  assert.equal(log.entries.length,120);
  const task = log.entries.at(-1);
  assert.equal(task.id,id);
  for (let i=0; i<16; i++) log.request(id, {body:{input:i}});
  assert.equal(task.calls.length,12);
  assert.equal(task.calls[0].number,5);
  assert.equal(task.calls.at(-1).number,16);
});

test('正文容量按整页限制，同毫秒也保留最新完整 JSON，异常正文不影响后续记录', () => {
  const log = createLog(undefined, () => 1);
  const id = log.start(), other = log.start();
  const input = '字'.repeat(1024 * 1024 * 2);
  log.request(other,{body:{input}});
  log.request(id,{body:{input}});
  const [older, newer] = log.entries;
  assert.equal(older.calls[0].json,undefined);
  assert.match(older.calls[0].reason,/已释放/);
  assert.equal(JSON.parse(newer.calls[0].json).input.length,input.length);
  log.request(other,{body:{input:input+input}});
  assert.match(older.calls[1].reason,/过大/);
  const circular = {};
  circular.self = circular;
  log.request(other,{body:circular});
  assert.match(older.calls[2].reason,/无法读取/);
  log.end(other,{status:503});
  assert.equal(older.state,'error');
});

test('敏感字段名、请求字符串及错误文本中的 Bearer 与 URL 密钥参数均脱敏，且不误伤正文', () => {
  const log = createLog();
  const id = log.start({label:'脱敏测试'});
  log.request(id, {
    url: 'https://api.test/v1/chat/completions?api_key=url-secret-123',
    body: {
      key: 'sk-field-secret-111',
      token: 'tok-field-secret-222',
      client_secret: 'cs-field-secret-333', // scan-public: allow
      sealed: 'dpapi-ciphertext',
      headers: { Authorization: 'Bearer sk-header-secret-444' },
      messages: [
        { role: 'system', content: '正常提示词，讨论 monkey 与 "key": "触发词" 以及 Bearer bonds 不应被改动。' },
        { role: 'user', content: '参考 https://api.test/v1?api_key=query-secret-555 和 Authorization: Bearer sk-text-secret-666' },
      ],
    },
  });
  log.end(id, { status: 401, error: new Error('401 Unauthorized: Bearer sk-error-secret-777 或 https://x.test/?token=url-tok-888') });
  const entry = log.entries[0];
  const serialized = JSON.stringify(entry);
  for (const secret of ['url-secret-123','sk-field-secret-111','tok-field-secret-222','cs-field-secret-333',
    'dpapi-ciphertext','sk-header-secret-444','query-secret-555','sk-text-secret-666','sk-error-secret-777','url-tok-888']) {
    assert.ok(!serialized.includes(secret), '日志不得泄露敏感内容：' + secret);
  }
  const parsed = JSON.parse(entry.calls[0].json);
  assert.equal(parsed.key, '（已隐藏）');
  assert.equal(parsed.headers.Authorization, '（已隐藏）');
  assert.equal(parsed.messages[0].content, '正常提示词，讨论 monkey 与 "key": "触发词" 以及 Bearer bonds 不应被改动。');
  assert.ok(entry.error.includes('401 Unauthorized'));
});

test('错误分类覆盖超时与多种停止状态，主动停止优先于参数缺失但不误吞错误文本', () => {
  const log = createLog();
  const a = log.start(), b = log.start(), c = log.start(), d = log.start(), e = log.start();
  log.end(a, { status: 'timeout' });
  log.end(b, { status: 'failure' });
  log.end(c, { status: 'stopped' });
  log.end(d, { status: 'aborted' });
  log.end(e, { status: 200, error: '第 3 条宏变化' });
  assert.deepEqual(log.entries.map(x => x.state), ['error', 'stopped', 'stopped', 'error', 'error']);
});

test('日志接口对 null 或非标准 error 入参保持静默容错，绝不向业务主流程抛异常', () => {
  const log = createLog();
  let id;
  assert.doesNotThrow(() => { id = log.start(null); });
  assert.doesNotThrow(() => { log.request(id, null); log.end(id, null); log.note(null); });
  const second = log.start();
  assert.doesNotThrow(() => log.end(second, { status: 502, error: { message: '结构化上游错误' } }));
  assert.equal(log.entries[0].error, '结构化上游错误');
});

test('正文容量释放放不下的请求后归还预算，不连锁误删仍有空间容纳的旧正文', () => {
  const log = createLog();
  const a = log.start(), b = log.start(), c = log.start();
  log.request(a, { body: { input: 'a'.repeat(0.5 * 1024 * 1024) } });
  log.request(b, { body: { input: 'b'.repeat(2 * 1024 * 1024) } });
  log.request(c, { body: { input: 'c'.repeat(3 * 1024 * 1024) } });
  const byId = new Map(log.entries.map(e => [e.id, e]));
  assert.ok(byId.get(c).calls[0].json, '最新请求正文应保留');
  assert.equal(byId.get(b).calls[0].json, undefined, '放不下的中间大请求正文应释放');
  assert.ok(byId.get(a).calls[0].json, '释放大请求后剩余预算足够保留旧的小请求正文');
});

// 轻量 DOM 桩：仅实现 trace.js 实际用到的 DOM API，用于在 Node 内直接执行真实浏览器分支。
function createTraceUi({ clipboardImpl } = {}) {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');

  class Element {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parent = null;
      this.attributes = {};
      this.dataset = {};
      this.hidden = false;
      this.open = false;
      this.scrollTop = 0;
      this.value = '';
      this._text = '';
      this.onclick = null;
      this.onchange = null;
      this.onclose = null;
    }
    append(...nodes) {
      for (const n of nodes) { if (n.parent) n.remove(); n.parent = this; this.children.push(n); }
    }
    prepend(node) { if (node.parent) node.remove(); node.parent = this; this.children.unshift(node); }
    remove() {
      if (!this.parent) return;
      const i = this.parent.children.indexOf(this);
      if (i >= 0) this.parent.children.splice(i, 1);
      this.parent = null;
    }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parent = null;
      this.children = [];
      this._text = '';
      this.append(...nodes);
    }
    setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'id') this.id = String(value); if (name === 'data-state') this.dataset.state = String(value); }
    getAttribute(name) { return this.attributes[name]; }
    get firstChild() { return this.children[0] || null; }
    get lastChild() { return this.children[this.children.length - 1] || null; }
    get options() { return this.children; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    set textContent(v) { for (const c of this.children) c.parent = null; this.children = []; this._text = String(v ?? ''); }
    set innerHTML(html) {
      for (const c of this.children) c.parent = null;
      this.children = [];
      this._text = '';
      const stack = [this];
      const tagRe = /<\/?([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>/g;
      let m;
      while ((m = tagRe.exec(html))) {
        const full = m[0];
        if (full.startsWith('</')) { if (stack.length > 1) stack.pop(); continue; }
        const el = new Element(m[1]);
        const attrRe = /([\w-]+)(?:="([^"]*)")?/g;
        let a;
        while ((a = attrRe.exec(m[2]))) el.setAttribute(a[1], a[2] ?? '');
        stack.at(-1).append(el);
        if (!full.endsWith('/>')) stack.push(el);
      }
    }
    _all() { return [...this.children.flatMap(c => [c, ...c._all()])]; }
    querySelector(selector) {
      const key = selector.trim();
      return this._all().find(el => key.startsWith('.')
        ? el.attributes.class?.split(/\s+/).includes(key.slice(1))
        : el.tagName === key.toUpperCase()) || null;
    }
    showModal() { this.open = true; }
    close() { if (!this.open) return; this.open = false; this.onclose?.(); }
    focus() {}
  }
  class Option extends Element {
    constructor(text, value) { super('option'); this.textContent = text; this.value = String(value); }
  }

  const body = new Element('body');
  const document = { body, createElement: tag => new Element(tag) };
  let timers = new Map(), timerSeq = 0;
  let selectionTarget = null, copied = [];
  const sandbox = {
    document, Option,
    setInterval(fn) { const id = ++timerSeq; timers.set(id, fn); return id; },
    clearInterval(id) { timers.delete(id); },
    navigator: { clipboard: { writeText: clipboardImpl || (async text => { copied.push(text); }) } },
    getSelection: () => ({ selectAllChildren: node => { selectionTarget = node; } }),
    console,
  };
  sandbox.window = sandbox;
  const code = fs.readFileSync(path.join(__dirname, 'trace.js'), 'utf8');
  vm.runInNewContext(code, sandbox, { filename: 'trace.js' });
  const dialogOf = () => document.body.children.find(el => el.id === 'inkTrace');
  const dialogQuery = selector => {
    const dialog = dialogOf();
    return dialog._all().find(el => el.attributes.class?.split(/\s+/).includes(selector.replace(/^\./, ''))) || null;
  };
  return {
    InkTrace: sandbox.InkTrace,
    dialogOf, dialogQuery, timers, copied: () => copied, selectionTarget: () => selectionTarget,
  };
}

test('界面层：阅读旧请求时到达重试请求不抢占正文或重置滚动，可切换查看新请求', () => {
  const ui = createTraceUi();
  const id = ui.InkTrace.start({ label: '重试批次', model: 'demo', count: 2 });
  ui.InkTrace.request(id, { body: { messages: [{ role: 'user', content: '第一次请求标记 ' + '甲'.repeat(500) }] } });
  ui.InkTrace.open();
  const row = ui.dialogQuery('.trace-list').children[0];
  row.onclick();
  const bodyEl = ui.dialogQuery('.trace-body');
  assert.ok(bodyEl.textContent.includes('第一次请求标记'));
  bodyEl.scrollTop = 240;

  ui.InkTrace.request(id, { body: { messages: [{ role: 'user', content: '第二次重试标记 ' + '乙'.repeat(500) }] } });
  assert.ok(bodyEl.textContent.includes('第一次请求标记'), '详情应保持用户正在阅读的第 1 次请求');
  assert.ok(!bodyEl.textContent.includes('第二次重试标记'), '不得擅自替换为第 2 次请求正文');
  assert.equal(bodyEl.scrollTop, 240, '滚动位置不得被重置');
  const select = ui.dialogQuery('.trace-calls');
  assert.equal(select.options.length, 2, '下拉框应同步出现第 2 次请求供用户切换');
  assert.match(ui.dialogQuery('.trace-foot').textContent, /第 2 次请求/);

  select.value = '2';
  select.onchange({ target: { value: '2' } });
  assert.ok(bodyEl.textContent.includes('第二次重试标记'), '用户主动切换后应展示第 2 次请求');
});

test('界面层：HTTP 200 但部分条目失败显示部分异常与 HTTP 200，仍归入异常筛选；计时器随开关与结束启停', () => {
  const ui = createTraceUi();
  const okId = ui.InkTrace.start({ label: '正常批次' });
  const partId = ui.InkTrace.start({ label: '部分异常批次' });
  ui.InkTrace.request(partId, { body: { input: 'x' } });
  ui.InkTrace.end(okId, { status: 200 });
  ui.InkTrace.end(partId, { status: 200, error: '第 2 条宏变化' });
  ui.InkTrace.open();
  assert.equal(ui.timers.size, 0, '无进行中任务时不应保留计时器');

  const rows = ui.dialogQuery('.trace-list').children;
  const partRow = rows.find(r => r.querySelector('strong').textContent.includes('部分异常批次'));
  assert.equal(partRow.querySelector('b').textContent, '部分异常');
  partRow.onclick();
  const meta = ui.dialogQuery('.trace-meta').textContent;
  assert.ok(meta.includes('部分异常') && meta.includes('HTTP 200'), 'meta 应同时呈现部分异常与 HTTP 200：' + meta);

  const errorFilter = ui.dialogQuery('.trace-filters').children.find(b => b.dataset.state === 'error');
  errorFilter.onclick();
  assert.equal(errorFilter.getAttribute ? errorFilter.getAttribute('aria-pressed') : errorFilter.attributes['aria-pressed'], 'true');
  const okRow = rows.find(r => r.querySelector('strong').textContent.includes('正常批次'));
  assert.equal(okRow.hidden, true, '异常筛选下正常完成的行应隐藏');
  assert.equal(partRow.hidden, false, '异常筛选下部分异常的行应保留显示');

  const pendingId = ui.InkTrace.start({ label: '进行中批次' });
  assert.equal(ui.timers.size, 1, '有进行中任务时启动计时器');
  const dialog = ui.dialogOf();
  dialog.close();
  assert.equal(ui.timers.size, 0, '关闭弹窗必须清除计时器');
  ui.InkTrace.end(pendingId, { status: '已停止' });
  ui.InkTrace.open();
  assert.equal(ui.timers.size, 0, '全部结束后重新打开不应空转计时器');
});

test('界面层：原始请求复制成功与剪贴板拒绝降级选中正文均可用，提示不误报', async () => {
  const uiOk = createTraceUi();
  const idOk = uiOk.InkTrace.start({ label: '复制成功' });
  uiOk.InkTrace.request(idOk, { body: { model: 'demo', messages: [{ role: 'user', content: '原文' }] } });
  uiOk.InkTrace.open();
  await uiOk.dialogQuery('.trace-copy').onclick();
  assert.equal(uiOk.copied().length, 1);
  assert.deepEqual(JSON.parse(uiOk.copied()[0]), { model: 'demo', messages: [{ role: 'user', content: '原文' }] });
  assert.match(uiOk.dialogQuery('.trace-foot').textContent, /已复制/);

  const uiFail = createTraceUi({ clipboardImpl: async () => { throw new Error('denied'); } });
  const idFail = uiFail.InkTrace.start({ label: '复制降级' });
  uiFail.InkTrace.request(idFail, { body: { input: '降级正文' } });
  uiFail.InkTrace.open();
  await uiFail.dialogQuery('.trace-copy').onclick();
  assert.equal(uiFail.selectionTarget(), uiFail.dialogQuery('.trace-body'));
  assert.match(uiFail.dialogQuery('.trace-foot').textContent, /Ctrl\+C|长按复制/);
});

test('http 状态回调实时记录到当前请求与任务，结束后缺省 status 沿用最近 HTTP 状态且忽略迟到回调', () => {
  const log = createLog();
  assert.equal(typeof log.http, 'function', 'createLog 应提供 http 状态回调');
  const id = log.start({ label: '实时状态' });
  log.request(id, { body: { input: '第一次' } });
  log.http(id, 429);
  assert.equal(log.entries[0].state, 'pending');
  assert.equal(log.entries[0].status, '429');
  assert.equal(log.entries[0].calls[0].http, '429');

  log.request(id, { body: { input: '第二次' } });
  log.http(id, 200);
  assert.equal(log.entries[0].status, '200');
  assert.equal(log.entries[0].calls[0].http, '429');
  assert.equal(log.entries[0].calls[1].http, '200');

  // 任务在收到响应头后流中断，调用方只传 error 不传 status 时保留真实 HTTP 状态。
  log.end(id, { error: '响应流中断' });
  assert.equal(log.entries[0].state, 'error');
  assert.equal(log.entries[0].status, '200');
  log.http(id, 503);
  assert.equal(log.entries[0].status, '200', '已结束的任务忽略迟到的 HTTP 状态');

  // 主动停止显式传入“已停止”时覆盖旧状态。
  const stopId = log.start();
  log.request(stopId, { body: { input: 'x' } });
  log.http(stopId, 200);
  log.end(stopId, { status: '已停止' });
  assert.equal(log.entries.find(e => e.id === stopId).state, 'stopped');

  assert.doesNotThrow(() => { log.http(null, 200); log.http(99999, 200); log.http(id, null); });
});

test('运行提示 note 同样经过脱敏，不展示明文凭证样式字符串', () => {
  const log = createLog();
  log.note('上游提示 https://api.test/v1?api_key=note-secret-999 与 Bearer note-bearer-secret-888 失败');
  const msg = log.entries[0].message;
  assert.ok(!msg.includes('note-secret-999') && !msg.includes('note-bearer-secret-888'), 'note 中的敏感片段必须隐藏');
  assert.ok(msg.includes('（已隐藏）'));
});

test('界面层：未结束时实时展示 HTTP 状态，下拉框标注每次请求各自的状态码且不丢当前选择', () => {
  const ui = createTraceUi();
  const id = ui.InkTrace.start({ label: '多阶段请求', model: 'demo', count: 1 });
  ui.InkTrace.open();
  ui.InkTrace.request(id, { body: { input: '阶段一正文' } });

  const meta = ui.dialogQuery('.trace-meta');
  const urlLine = ui.dialogQuery('.trace-url');
  assert.ok(meta.textContent.includes('进行中'));
  assert.ok(!meta.textContent.includes('HTTP'), '尚未收到响应时不应显示 HTTP 状态');
  assert.ok(urlLine.textContent.includes('等待响应'), '请求发出后未收到响应头时提示等待响应：' + urlLine.textContent);

  ui.InkTrace.http(id, 429);
  assert.ok(meta.textContent.includes('进行中') && meta.textContent.includes('HTTP 429'), '进行中即可见 HTTP 429：' + meta.textContent);
  assert.ok(urlLine.textContent.includes('HTTP 429'));
  assert.equal(ui.timers.size, 1, '仍处进行中时计时器保持运行');

  ui.InkTrace.request(id, { body: { input: '阶段二正文' } });
  ui.InkTrace.http(id, 200);
  const select = ui.dialogQuery('.trace-calls');
  assert.equal(select.options.length, 2);
  assert.match(select.options[0].textContent, /第 1 次.*HTTP 429/);
  assert.match(select.options[1].textContent, /第 2 次.*HTTP 200/);

  // 用户主动切回第 1 次查看，第 1 次的状态显示不受当前最新 HTTP 200 影响。
  select.value = '1';
  select.onchange({ target: { value: '1' } });
  assert.ok(urlLine.textContent.includes('HTTP 429'), '选中第 1 次时展示第 1 次的 HTTP 429：' + urlLine.textContent);
  assert.ok(!urlLine.textContent.includes('HTTP 200'));

  ui.InkTrace.end(id, { status: 200 });
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.dialogQuery('.trace-list').children[0].querySelector('b').textContent, '完成');
  assert.ok(meta.textContent.includes('完成') && meta.textContent.includes('HTTP 200'));
});

test('界面层：流中途失败未传 status 时沿用已收到的 HTTP 状态，后续状态回调不覆盖终态', () => {
  const ui = createTraceUi();
  const id = ui.InkTrace.start({ label: '流中断批次' });
  ui.InkTrace.request(id, { body: { input: 'x' } });
  ui.InkTrace.http(id, 502);
  ui.InkTrace.end(id, { error: '响应中断' });
  ui.InkTrace.open();
  const row = ui.dialogQuery('.trace-list').children[0];
  assert.equal(row.querySelector('b').textContent, '异常');
  const meta = ui.dialogQuery('.trace-meta').textContent;
  assert.ok(meta.includes('异常') && meta.includes('HTTP 502') && !meta.includes('HTTP 200'), '终态保留 502：' + meta);

  ui.InkTrace.http(id, 200);
  assert.ok(ui.dialogQuery('.trace-meta').textContent.includes('HTTP 502'), '迟到回调不得覆盖已结束状态');
});
