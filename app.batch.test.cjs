'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const {runBatch} = require('./batch.cjs');
const {PublicError} = require('./gateway.cjs');
const Ink = require('./core.js');
const source = fs.readFileSync(require.resolve('./app.js'),'utf8');
const noop = () => {};

// Exercise the real editor handlers and scheduler without a browser or a saved provider.
function editor() {
  const elements = new Map();
  function element() {
    return {
      value:'',dataset:{},classList:{toggle:noop},replaceChildren:noop,append:noop,
      getBoundingClientRect:()=>({top:0,bottom:1}),querySelector:()=>({getBoundingClientRect:()=>({top:0,bottom:1}),replaceWith:noop}),
      showModal(){this.open=true},close(){this.open=false}
    };
  }
  function get(id) {
    if (!elements.has(id)) elements.set(id,element());
    return elements.get(id);
  }
  const rows = ['group A one','group A two','group B three'].map((text,i)=>({
    title:text,source:text,path:[i],draft:'',error:'',keys:[]
  }));
  const calls = [], saved = [], logs = [];
  const mock = {
    ready:Promise.resolve(),call:text=>'译文 '+text,
    async stream(path,data,signal,emit) {
      calls.push(Array.from(data.items,r=>r.text));
      const result = await runBatch({...data,profile:{context:8192,output:1024},signal,emit,
        call:(_,input)=>mock.call(JSON.parse(input).text,signal)});
      signal.throwIfAborted();
      return result;
    }
  };
  let traceId=0;
  const context = vm.createContext({
    document:{getElementById:get,querySelector:()=>get('config').open?get('config'):null,
      querySelectorAll:()=>[],body:element(),createElement:element},
    window:{},location:{protocol:'http:',hostname:'127.0.0.1',port:'17642'},
    addEventListener:noop,confirm:()=>true,setTimeout:noop,clearTimeout:noop,AbortController,URL,Ink,
    Profiles:{refresh:async()=>{},route:()=>({id:'mock',model:'demo',endpoint:'http://127.0.0.1:12345/v1'})},
    InkTrace:{start:()=>++traceId,end:(id,outcome)=>logs.push(outcome),note:message=>logs.push(message)},
    Projects:{capture:()=>saved.push(rows.map(r=>r.draft))},Quality:{check:noop,changed:noop},
    Terms:{ready:()=>mock.ready,prepare:noop,forText:()=>''},
    InkTools:{confirmRun:noop,runOptions:()=>({batchSize:1,concurrency:1}),stream:(...args)=>mock.stream(...args)},
    rows
  });
  vm.runInContext(source,context,{filename:'app.js'});
  vm.runInContext('doc={rows,skipped:0};row=rows[0];clearFilters()',context);
  function filter(text) {
    get('query').value=text;
    get('query').oninput();
  }
  function manual(draft) {
    get('draft').value=draft;
    get('draft').oninput();
  }
  async function batch() {
    await get('batch').onclick();
    assert.ok(get('config').open,get('toast').textContent);
    await get('configure').onsubmit({preventDefault:noop});
  }
  return {mock,get,rows,calls,saved,logs,filter,manual,batch};
}

test('筛选内限流暂停后再次批译，不向商源发送筛选外的内容', async () => {
  const {filter,mock,batch,calls,get,rows}=editor();
  filter('group A');
  mock.call=()=>{throw new PublicError('模拟限流',429)};
  await batch();
  assert.match(rows[0].error,/模拟限流/);
  assert.equal(get('query').value,'group A');
  mock.call=text=>'译文 '+text;
  await batch();
  assert.deepEqual(calls,[['group A one','group A two'],['group A one','group A two']]);
  assert.equal(rows[0].error,'');
  assert.equal(rows[1].draft,'译文 group A two');
  assert.equal(rows[2].draft,'');
});

test('等待术语库期间手填的稿件不能进入批译，筛选放宽也不扩大原选择', async () => {
  const {mock,get,manual,filter,calls,rows}=editor();
  const wait=Promise.withResolvers();
  mock.ready=wait.promise;
  filter('group A');
  const loading=get('batch').onclick();
  manual('人工稿');
  filter('');
  wait.resolve();
  await loading;
  assert.equal(get('apply').textContent,'开始翻译 1 条');
  await get('configure').onsubmit({preventDefault:noop});
  assert.deepEqual(calls,[['group A two']]);
  assert.equal(rows[0].draft,'人工稿');
});

test('单条等待期间编辑草稿，放弃旧请求，不弹出过期的确认框', async () => {
  const {mock,get,manual}=editor();
  const wait=Promise.withResolvers();
  mock.ready=wait.promise;
  const loading=get('single').onclick();
  manual('新填稿');
  wait.resolve();
  await loading;
  assert.ok(!get('config').open);
  assert.match(get('toast').textContent,/已变化/);
});

test('中途停止会保留已完成稿，续译仅重新发送仍为空的条目', async () => {
  const {mock,get,batch,saved,rows,calls,logs}=editor();
  const started=Promise.withResolvers(), release=Promise.withResolvers();
  mock.call=text=>{
    if (text==='group A one') return '已完成';
    started.resolve();
    return release.promise;
  };
  const running=batch();
  await started.promise;
  assert.deepEqual(saved,[['已完成','','']]);
  get('batch').onclick();
  release.resolve('迟到结果');
  await running;
  assert.equal(rows[1].draft,'');
  assert.ok(logs.some(e=>e.status==='已停止'));
  mock.call=text=>'译文 '+text;
  await batch();
  assert.deepEqual(calls[1],['group A two','group B three']);
  assert.deepEqual(rows.map(r=>r.draft),['已完成','译文 group A two','译文 group B three']);
});

test('流内重复编号、跨批串号和伪造条数在当前批落稿前被拦截', async () => {
  for(const [ids,resultIds] of [[[0,1],[0,0]],[[0,1],[0,2]],[[0,1],[0]],[[0,4],[0,4]]]) {
    const {mock,batch,rows,saved,logs}=editor();
    mock.stream=async(_path,_data,_signal,emit)=>{
      emit({type:'plan',batches:1});
      emit({type:'start',batchId:1,ids});
      emit({type:'finish',batchId:1,results:resultIds.map(id=>({id,translation:'错误稿'}))});
      return {completed:resultIds.length,failed:0,skipped:0};
    };
    await batch();
    assert.deepEqual(rows.map(r=>r.draft),['','','']);
    assert.equal(saved.length,0);
    assert.match(logs.at(-1),/翻译中断/);
  }
});

test('合批中一条漏宏，仅标记该条失败，保留同批译文和原筛选', async () => {
  const {mock,get,rows,batch,saved,logs}=editor();
  rows[0].source='Hello {{user}}';
  get('filter').value='未译';
  get('filter').onchange();
  mock.stream=async(_path,_data,_signal,emit)=>{
    emit({type:'plan',batches:1});
    emit({type:'start',batchId:1,ids:[0,1,2]});
    emit({type:'finish',batchId:1,results:[
      {id:2,translation:'第三条'},{id:0,translation:'漏掉标记'},{id:1,translation:'第二条'}
    ]});
    return {completed:3,failed:0,skipped:0};
  };
  await batch();
  assert.deepEqual(saved,[['','第二条','第三条']]);
  assert.match(rows[0].error,/遗漏了占位符/);
  assert.match(logs.at(-1),/成功 2 条，失败 1 条.*待修复/);
  assert.equal(get('filter').value,'未译');
  assert.equal(get('clear').disabled,false);
});
