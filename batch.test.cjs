'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {setImmediate:tick} = require('node:timers/promises');
const {runBatch} = require('./batch.cjs');
const {PublicError, budget} = require('./gateway.cjs');
const {system} = require('./prompts.js');

const prompt = '简体中文，古风。';
const rows = n => Array.from({length:n},(_,id) => ({id,text:'hello ⟦T0⟧ '+id,terms:'word='+id}));
const reply = input => {
  const {items,text} = JSON.parse(input);
  return items ? JSON.stringify({items:items.map(({id}) => ({id,translation:'译'+id})).reverse()}) : '译'+text.slice(-1)+'\n';
};
function job(overrides={}) {
  const events = [], requests = [];
  const options = {
    items:rows(5),profile:{context:8192,output:1024},batchSize:2,concurrency:2,prompt,
    emit:event => events.push(event),
    ...overrides,
    call:(system,input,id) => {
      requests.push({system,input,id});
      return overrides.call ? overrides.call(system,input,id) : reply(input);
    }
  };
  const result = runBatch(options);
  return {events,requests,result};
}

test('按并发上限派发并立即补位；倒序响应按编号归位，尾项沿用单条协议', async () => {
  const pending = new Map();
  const {events,requests,result} = job({
    call:(_,input,id) => new Promise(resolve => pending.set(id,() => resolve({text:reply(input)})))
  });
  assert.deepEqual(events,[
    {type:'plan',batches:3},
    {type:'start',batchId:1,ids:[0,1]},
    {type:'start',batchId:2,ids:[2,3]}
  ]);
  assert.equal(requests.length,2);
  pending.get(2)();
  await tick();
  assert.deepEqual(events[3],{type:'finish',batchId:2,results:[{id:2,translation:'译2'},{id:3,translation:'译3'}]});
  assert.deepEqual(events[4],{type:'start',batchId:3,ids:[4]});
  assert.deepEqual(JSON.parse(requests[0].input),{items:rows(2)});
  assert.equal(requests[0].system,system(prompt,true));
  assert.deepEqual(JSON.parse(requests[2].input),{terms:'word=4',text:'hello ⟦T0⟧ 4'});
  assert.equal(requests[2].system,system(prompt,false));
  pending.get(3)();
  pending.get(1)();
  assert.deepEqual(await result,{completed:5,failed:0,skipped:0});
  assert.deepEqual(events[5].results,[{id:4,translation:'译4\n'}]);
  assert.equal(requests.length,3);
});

test('输入窗口精确计入 UTF-8、引号转义及 JSON 包装，输出预留不足时自动缩批', async () => {
  const items = rows(4).map(r => ({...r,text:'这是一句话\n"测试"'}));
  const output = 4096;
  const cap = Buffer.byteLength(system(prompt,true))+Buffer.byteLength(JSON.stringify({items:items.slice(0,2)}));
  const profile = {context:cap+output+128,output};
  const a = job({items,profile,batchSize:4});
  assert.equal((await a.result).completed,4);
  assert.equal(a.requests.length,2);
  for (const {system,input} of a.requests) {
    assert.equal(Buffer.byteLength(system)+Buffer.byteLength(input),budget(profile));
  }
  const b = job({items,batchSize:4,profile:{context:8192,output:64}});
  assert.equal((await b.result).completed,4);
  assert.equal(b.requests.length,4);
  assert.ok(b.requests.every(r => JSON.parse(r.input).text === items[0].text));
});

test('参数或末项不合法，首批也不会外发', async () => {
  for (const invalid of [
    {batchSize:0},{batchSize:33},{batchSize:1.5},{concurrency:9},{concurrency:'2'},{concurrency:0},
    {items:[]},{items:[...rows(3),rows(1)[0]]},{items:[...rows(3),{id:3,text:'  '}]},
    {items:[...rows(3),{id:3,text:'ok',terms:[]}]},{items:[...rows(3),{id:3,text:'大'.repeat(4096)}]}
  ]) {
    const {events,requests,result} = job(invalid);
    await assert.rejects(result,PublicError);
    assert.equal(events.length,0);
    assert.equal(requests.length,0);
  }
});

test('缺失、重复、外来编号及无效 JSON 拦截整批，不自动重发或派新批', async () => {
  for (const raw of [
    'plain','{}',...[[],[0],[0,0],[0,2],[0,1,2],[0,'1']].map(ids =>
      JSON.stringify({items:ids.map(id => ({id,translation:'译文'}))}))
  ]) {
    const {events,requests,result} = job({concurrency:1,call:() => raw});
    assert.deepEqual(await result,{completed:0,failed:2,skipped:3});
    assert.equal(events.at(-1).status,502);
    assert.ok(events.at(-1).results.every(r => r.error && !r.translation));
    assert.equal(requests.length,1);
  }
});

test('有效编号下单条译文为空只标对应条目，保留同批其他译文', async () => {
  const raw = '```json\n{"items":[{"id":1,"translation":"保留"},{"id":0,"translation":" "}]}\n```';
  const {events,result} = job({items:rows(2),call:() => raw});
  assert.deepEqual(await result,{completed:1,failed:1,skipped:0});
  assert.ok(events.at(-1).results[0].error);
  assert.deepEqual(events.at(-1).results[1],{id:1,translation:'保留'});
});

test('限流后收齐在途结果，未发条目计为跳过，未知异常不泄露原文', async () => {
  const {events,result,requests} = job({call:async (_,input,id) => {
    if (id===1) throw new PublicError('限流',429);
    await tick();
    return reply(input);
  }});
  assert.deepEqual(await result,{completed:2,failed:2,skipped:1});
  assert.equal(requests.length,2);
  assert.equal(events[3].status,429);
  assert.equal(events[3].error,'限流');
  assert.equal(events[4].results[0].translation,'译2');
  const b = job({concurrency:1,call:() => { throw Error('private-data'); }});
  assert.equal((await b.result).failed,2);
  assert.doesNotMatch(JSON.stringify(b.events),/private-data/);
});

test('取消后不补位、不接纳迟到结果，已完成条目保留', async () => {
  const controller = new AbortController();
  const {signal} = controller;
  const a = job({signal,call:async (_,input,id) => {
    if (id===2) { await tick(); controller.abort(); }
    if (id===3) await tick();
    return reply(input);
  }});
  assert.deepEqual(await a.result,{completed:2,failed:0,skipped:3});
  assert.deepEqual(a.events.filter(e => e.type==='finish').map(e => e.batchId),[1]);
  const b = job({signal});
  assert.deepEqual(await b.result,{completed:0,failed:0,skipped:5});
  assert.equal(b.requests.length,0);
  assert.equal(b.events.length,0);
});

test('长段单条精确卡在上下文边界，超一个字节时整队零调用', async () => {
  const text = 'Long "line" 译文\n'.repeat(600), terms = '词表\\注释'.repeat(140);
  const longPrompt = '译文保留用语。'.repeat(300);
  const output = 4096;
  const cap = Buffer.byteLength(system(longPrompt,false)) + Buffer.byteLength(JSON.stringify({terms,text}));
  const options = {items:[...rows(2),{id:2,text,terms}],prompt:longPrompt,batchSize:8};
  const a = job({...options,profile:{context:cap+output+128,output}});
  assert.deepEqual(await a.result,{completed:3,failed:0,skipped:0});
  assert.equal(a.requests.length,2);
  assert.deepEqual(JSON.parse(a.requests[1].input),{terms,text});
  const b = job({...options,profile:{context:cap+output+127,output}});
  await assert.rejects(b.result,/第 3 条.*超出上下文预算/);
  assert.equal(b.requests.length,0);
});

test('高转义开销的正文按输出预算缩批，普通同长度英文仍可合并', async () => {
  for (const character of ['a','"','\\','\u0002']) {
    const a=job({items:rows(2).map(r=>({...r,text:character.repeat(64)+'Y'})),
      profile:{context:8192,output:205}});
    assert.equal((await a.result).completed,2);
    assert.equal(a.requests.length,character==='a'?1:2);
  }
});

test('单条或末批误返合批包装不得当作译文，正常方括号台词保留', async () => {
  for (const raw of ['{"items":[{"id":0,"translation":"译"}]}','["译"]','{"text":"译"}']) {
    const a = job({items:rows(3),batchSize:2,concurrency:1,call:(_,input,id)=>id===1?reply(input):raw});
    assert.deepEqual(await a.result,{completed:2,failed:1,skipped:0});
    assert.match(a.events.at(-1).error,/JSON 包装/);
  }
  for (const text of ["[沉默] 他走了。\n","[2026]"]) {
    const prose = job({items:rows(1),call:()=>text});
    assert.equal((await prose.result).completed,1);
    assert.equal(prose.events.at(-1).results[0].translation,text);
  }
});

test('同批只有一条译文再次被 JSON 包装时，保留另一条的有效译文', async () => {
  const a = job({items:rows(2),call:()=>JSON.stringify({items:[
    {id:0,translation:'有效正文'},{id:1,translation:'{"translation":"错误包装"}'}
  ]})});
  assert.deepEqual(await a.result,{completed:1,failed:1,skipped:0});
  assert.equal(a.events.at(-1).results[0].translation,'有效正文');
  assert.match(a.events.at(-1).results[1].error,/JSON 包装/);
});

test('复检意见与旧译按行进入单条和合批请求，空字段不改变旧请求形状', async () => {
  const items = [
    {id:0,text:'Mira ⟦T0⟧',terms:'Mira=米拉',reviewAdvice:'第二处人称应改为女性。',previousTranslation:'米拉他⟦T0⟧'},
    {id:1,text:'Gate ⟦T0⟧',terms:''},
    {id:2,text:'Lamp',terms:'',reviewAdvice:'漏译了光。',previousTranslation:'灯'},
  ];
  const {requests,result} = job({items,batchSize:2,concurrency:1});
  assert.deepEqual(await result,{completed:3,failed:0,skipped:0});
  assert.equal(requests.length,2);
  assert.equal(requests[0].system,system(prompt,true));
  assert.deepEqual(JSON.parse(requests[0].input),{items:[
    {id:0,text:'Mira ⟦T0⟧',terms:'Mira=米拉',reviewAdvice:'第二处人称应改为女性。',previousTranslation:'米拉他⟦T0⟧'},
    {id:1,text:'Gate ⟦T0⟧',terms:''},
  ]});
  assert.equal(requests[1].system,system(prompt,false));
  assert.deepEqual(JSON.parse(requests[1].input),{
    terms:'',text:'Lamp',reviewAdvice:'漏译了光。',previousTranslation:'灯',
  });

  // Normal rows keep the legacy wire shape untouched; explicit null/blank
  // optional fields are ignored rather than serialized.
  const old = job({items:[{id:0,text:'Hello ⟦T0⟧',terms:'',reviewAdvice:'  ',previousTranslation:null}],batchSize:1});
  assert.equal(old.requests[0].system,system(prompt,false));
  assert.deepEqual(JSON.parse(old.requests[0].input),{terms:'',text:'Hello ⟦T0⟧'});
  await old.result;
  const mixed = job({items:[
    {id:0,text:'A ⟦T0⟧',terms:'',previousTranslation:'甲⟦T0⟧'},
    {id:1,text:'B ⟦T0⟧',terms:'',reviewAdvice:'请改称谓。'},
  ],batchSize:2,concurrency:1});
  await mixed.result;
  assert.deepEqual(JSON.parse(mixed.requests[0].input).items,[
    {id:0,text:'A ⟦T0⟧',terms:'',previousTranslation:'甲⟦T0⟧'},
    {id:1,text:'B ⟦T0⟧',terms:'',reviewAdvice:'请改称谓。'},
  ]);
});

test('复检意见与旧译计入输入预算：可触发缩批，单条超窗在首批前拒绝，非法类型不发请求', async () => {
  for (const bad of [{reviewAdvice:123},{reviewAdvice:{}},{previousTranslation:[]},{previousTranslation:42}]) {
    const invalid = job({items:[{id:0,text:'Hello ⟦T0⟧',terms:'',...bad}],batchSize:1});
    await assert.rejects(invalid.result,/复检意见与旧译/);
    assert.equal(invalid.requests.length,0);
    assert.equal(invalid.events.length,0);
  }

  const items = [
    {id:0,text:'Mira ⟦T0⟧',terms:'Mira=米拉',reviewAdvice:'请改为女性称谓。',previousTranslation:'米拉他⟦T0⟧'},
    {id:1,text:'Gate',terms:'',reviewAdvice:'请译得更自然。',previousTranslation:'大门'},
  ];
  const output = 1024;
  const exactMulti = JSON.stringify({items});
  const exactCap = Buffer.byteLength(system(prompt,true)) + Buffer.byteLength(exactMulti);
  const fit = job({items,batchSize:2,profile:{context:exactCap+output+128,output}});
  assert.deepEqual(await fit.result,{completed:2,failed:0,skipped:0});
  assert.equal(fit.requests.length,1);
  assert.equal(fit.requests[0].system,system(prompt,true));
  assert.equal(fit.requests[0].input,exactMulti);
  assert.equal(Buffer.byteLength(fit.requests[0].system)+Buffer.byteLength(fit.requests[0].input),exactCap);

  // One byte less cannot fit both rows with their review fields in one batch;
  // the planner shrinks to two single-row requests (both still carry fields).
  const shrink = job({items,batchSize:2,profile:{context:exactCap+output+127,output}});
  assert.deepEqual(await shrink.result,{completed:2,failed:0,skipped:0});
  assert.equal(shrink.requests.length,2);
  assert.ok(shrink.requests.every(r => r.system === system(prompt,false)));
  assert.deepEqual(JSON.parse(shrink.requests[0].input),{
    terms:'Mira=米拉',text:'Mira ⟦T0⟧',reviewAdvice:'请改为女性称谓。',previousTranslation:'米拉他⟦T0⟧',
  });
  assert.deepEqual(JSON.parse(shrink.requests[1].input),{
    terms:'',text:'Gate',reviewAdvice:'请译得更自然。',previousTranslation:'大门',
  });

  // Single-row path includes both fields in the exact budget and rejects one
  // byte short before any request is sent.
  const single = {
    id:0,text:'Hello ⟦T0⟧',terms:'',reviewAdvice:'请改成更正式的称呼。'.repeat(4),
    previousTranslation:'旧译内容。'.repeat(6),
  };
  const singleInput = JSON.stringify({
    terms:single.terms,text:single.text,reviewAdvice:single.reviewAdvice,previousTranslation:single.previousTranslation,
  });
  const singleCap = Buffer.byteLength(system(prompt,false)) + Buffer.byteLength(singleInput);
  const okSingle = job({items:[single],batchSize:1,profile:{context:singleCap+1000+128,output:1000}});
  assert.deepEqual(await okSingle.result,{completed:1,failed:0,skipped:0});
  assert.equal(okSingle.requests[0].input,singleInput);
  const tooSmall = job({items:[single],batchSize:1,profile:{context:singleCap+1000+127,output:1000}});
  await assert.rejects(tooSmall.result,/第 1 条单独发送仍超出上下文预算/);
  assert.equal(tooSmall.requests.length,0);
  assert.equal(tooSmall.events.length,0);
});
