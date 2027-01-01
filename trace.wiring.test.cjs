'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const http = require('node:http');
const {runBatch} = require('./batch.cjs');
const {PublicError} = require('./gateway.cjs');
const {createLog} = require('./trace.js');
const Ink = require('./core.js');

const source = fs.readFileSync(require.resolve('./app.js'), 'utf8');
const noop = () => {};
// Synthetic non-secret marker strings used only in this test to prove nothing leaks into logs.
const SYNTHETIC_MARKER = 'synthetic-marker-for-redaction-948172';

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

// Load the real app.js batch UI flow with the real trace.js createLog as its InkTrace backend.
// Only transport events are simulated (or produced from real runBatch + loopback HTTP), mirroring server.cjs NDJSON.
function makeEditor(rowsText, {streamImpl, batchSize = 2, concurrency = 2} = {}) {
  const elements = new Map();
  function element() {
    return {
      value:'', dataset:{}, classList:{toggle:noop}, replaceChildren:noop, append:noop,
      getBoundingClientRect:() => ({top:0, bottom:1}),
      querySelector:() => ({getBoundingClientRect:() => ({top:0, bottom:1}), replaceWith:noop}),
      showModal(){this.open = true;}, close(){this.open = false;},
    };
  }
  function get(id) {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  }
  const rows = rowsText.map((text, i) => ({title:text, source:text, path:[i], draft:'', error:'', keys:[]}));
  const log = createLog();
  const context = vm.createContext({
    document:{getElementById:get, querySelector:() => get('config').open ? get('config') : null,
      querySelectorAll:() => [], body:element(), createElement:element},
    window:{}, location:{protocol:'http:', hostname:'127.0.0.1', port:'17642'},
    addEventListener:noop, confirm:() => true, setTimeout, clearTimeout, AbortController, URL, Ink,
    Profiles:{refresh:async() => {}, route:() => ({id:'mock', model:'demo-model', endpoint:'http://127.0.0.1:1/v1'})},
    InkTrace:{...log, open:noop},
    Projects:{capture:noop}, Quality:{check:noop, changed:noop},
    Terms:{ready:() => Promise.resolve(), prepare:noop, forText:() => ''},
    InkTools:{confirmRun:noop, runOptions:() => ({batchSize, concurrency}), stream:streamImpl},
    rows,
  });
  vm.runInContext(source, context, {filename:'app.js'});
  vm.runInContext('doc={rows,skipped:0};row=rows[0];clearFilters()', context);
  return {get, rows, log};
}

async function runUiBatch(editor) {
  await editor.get('batch').onclick();
  assert.ok(editor.get('config').open, 'toast=' + editor.get('toast').textContent + ' batchText=' + editor.get('batch').textContent);
  await editor.get('configure').onsubmit({preventDefault:noop});
}

test('前端接线：HTTP 状态在 finish 之前实时进入日志，且请求正文与提示中的合成标记不落盘展示', async () => {
  const seen = [];
  const editor = makeEditor(['Alpha one', 'Beta two', 'Gamma three', 'Delta four'], {
    batchSize: 2, concurrency: 2,
    async streamImpl(path, data, signal, emit) {
      emit({type:'plan', batches:2});
      for (const batchId of [1, 2]) {
        const ids = batchId === 1 ? [0, 1] : [2, 3];
        emit({type:'start', batchId, ids});
        emit({type:'request', batchId, request:{
          method:'POST', url:'https://mock.local/v1/chat/completions?private=' + SYNTHETIC_MARKER,
          body:{model:'demo-model', items:[{id:ids[0], text:'原文'}]},
          extra:{note:SYNTHETIC_MARKER},
        }});
        emit({type:'http', batchId, status:200});
        const entry = editor.log.entries.find(e => e.label === '正文翻译 · 第 ' + batchId + ' 批');
        seen.push({state:entry?.state, status:entry?.status, callHttp:entry?.calls[0]?.http});
        emit({type:'finish', batchId, results:ids.map(id => ({id, translation:'译文 ' + id}))});
      }
      return {completed:4, failed:0, skipped:0};
    },
  });
  await runUiBatch(editor);
  assert.deepEqual(seen, [
    {state:'pending', status:'200', callHttp:'200'},
    {state:'pending', status:'200', callHttp:'200'},
  ], 'http 事件后、finish 前，日志条目必须实时带 HTTP 200 且仍为进行中');

  const batchEntries = editor.log.entries.filter(e => e.label.startsWith('正文翻译'));
  assert.equal(batchEntries.length, 2);
  for (const e of batchEntries) assert.equal(e.state, 'done');
  assert.equal(editor.log.entries.some(e => e.label.includes('准备翻译') && e.state !== 'done'), false);
  const serialized = JSON.stringify(editor.log.entries);
  assert.equal(serialized.includes(SYNTHETIC_MARKER), false, '日志中不得出现合成敏感标记');
  assert.ok(batchEntries.every(e => !e.calls[0].url.includes('?')), '日志 URL 不含查询串');
});

test('前端接线：未发出 HTTP 的本地失败使用 finish 事件携带的状态码，不误判成功也不缺状态码', async () => {
  const editor = makeEditor(['Only one item'], {
    batchSize: 1, concurrency: 1,
    async streamImpl(path, data, signal, emit) {
      emit({type:'plan', batches:1});
      emit({type:'start', batchId:1, ids:[0]});
      emit({type:'finish', batchId:1, status:400, error:'超出本地预算，未发送请求',
        results:[{id:0, error:'超出本地预算，未发送请求'}]});
      return {completed:0, failed:1, skipped:0};
    },
  });
  await runUiBatch(editor);
  const batchEntry = editor.log.entries.find(e => e.label.startsWith('正文翻译'));
  assert.equal(batchEntry.state, 'error');
  assert.equal(batchEntry.status, '400', '无 http 事件时应回退使用 finish.status');
  assert.match(batchEntry.error, /超出本地预算/);
});

test('前端接线：HTTP 200 但部分条目失败保留 HTTP 200 并标记异常文本', async () => {
  const editor = makeEditor(['Alpha one', 'Beta two'], {
    batchSize: 2, concurrency: 1,
    async streamImpl(path, data, signal, emit) {
      emit({type:'plan', batches:1});
      emit({type:'start', batchId:1, ids:[0, 1]});
      emit({type:'http', batchId:1, status:200});
      emit({type:'finish', batchId:1, results:[
        {id:0, translation:'译文 0'}, {id:1, error:'占位标记缺失'},
      ]});
      return {completed:1, failed:1, skipped:0};
    },
  });
  await runUiBatch(editor);
  const batchEntry = editor.log.entries.find(e => e.label.startsWith('正文翻译'));
  assert.equal(batchEntry.state, 'error');
  assert.equal(batchEntry.status, '200');
  assert.match(batchEntry.error, /占位标记缺失/);
});

test('真实回环联调：并发请求在途时点停止，上游连接真实中断且日志全部落为已停止无残留', async () => {
  let activeUpstream = 0;
  const mock = http.createServer((req, res) => {
    activeUpstream++;
    req.resume();
    req.on('data', () => {});
    req.on('end', () => {
      // Hang until client cancels (aborts socket).
    });
    res.on('close', () => { activeUpstream--; });
  });
  const port = await listen(mock);
  try {
    // Real runBatch + real fetch to loopback, emitting the same NDJSON event shapes as server.cjs.
    async function streamImpl(pathname, data, signal, emit) {
      const call = async (prompt, input, batchId) => {
        const url = 'http://127.0.0.1:' + port + '/v1/chat/completions';
        emit({type:'request', batchId, request:{method:'POST', url, body:JSON.parse(input), timeoutMs:10000}});
        try {
          const res = await fetch(url, {
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({model:'demo-model', prompt, items:JSON.parse(input).items}),
            signal,
          });
          emit({type:'http', batchId, status:res.status});
          return await res.text();
        } catch (err) {
          if (signal.aborted) throw err;
          throw new PublicError('模拟连接失败', 502);
        }
      };
      return runBatch({
        items:data.items, profile:{context:32768, output:4096},
        batchSize:data.batchSize, concurrency:data.concurrency, prompt:data.prompt,
        signal, call, emit,
      });
    }
    const editor = makeEditor(['Alpha one', 'Beta two', 'Gamma three', 'Delta four'], {
      batchSize: 2, concurrency: 2, streamImpl,
    });
    await editor.get('batch').onclick();
    assert.ok(editor.get('config').open);
    const running = editor.get('configure').onsubmit({preventDefault:noop});
    // Wait until upstream has in-flight sockets and log has request entries.
    for (let i = 0; i < 50 && activeUpstream < 2; i++) await new Promise(r => setTimeout(r, 20));
    assert.ok(activeUpstream >= 1, '上游应已收到在途请求');
    const pendingBefore = editor.log.entries.filter(e => e.label.startsWith('正文翻译') && e.state === 'pending');
    assert.ok(pendingBefore.length >= 1, '停止前日志应有进行中的正文翻译批次');

    // Click the real stop button (#batch while busy).
    await editor.get('batch').onclick();
    await running;
    await new Promise(r => setTimeout(r, 100));

    assert.equal(activeUpstream, 0, '停止后上游在途连接必须全部关闭');
    const batchEntries = editor.log.entries.filter(e => e.label.startsWith('正文翻译'));
    assert.ok(batchEntries.length >= 1);
    assert.ok(batchEntries.every(e => e.state === 'stopped' || e.state === 'done'),
      '所有批次日志均应已结束（已停止/完成），无进行中残留');
    assert.equal(batchEntries.some(e => e.state === 'error'), false, '用户主动停止不得误标为异常');
  } finally {
    mock.closeAllConnections();
    await new Promise(r => mock.close(r));
  }
});

