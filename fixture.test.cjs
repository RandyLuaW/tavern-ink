'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./fixture.cjs');
const {invoke}=require('./gateway.cjs');

test('模拟商源倒序返回合批译文，统计并发，兼容单条和校对',async t=>{
  const f=await fixture({delayMs:100});
  t.after(f.close);
  await (await fetch(f.endpoint+'/v1/models')).json();
  assert.equal(f.stats.requests,0);
  const call=(system,input,protocol='chat')=>invoke({
    protocol,model:'translator',endpoint:f.endpoint+'/v1/'+(protocol==='chat'?'chat/completions':'responses'),
    context:32000,output:2048,effort:'auto'
  },system,JSON.stringify(input));
  const items=[{id:5,text:'Mira ⟦T0⟧',terms:''},{id:7,text:'B Mira',terms:'Mira=米拉'}];
  const [batch,single]=await Promise.all([
    call('自定义翻译提示词，包含中文语义校对员',{items}),
    call('自定义单条提示词',{text:'Mira',terms:''},'responses')
  ]);
  assert.deepEqual(JSON.parse(batch).items,[{id:7,translation:'B 米拉'},{id:5,translation:'米拉 ⟦T0⟧'}]);
  assert.equal(single,'米拉');
  assert.deepEqual(f.stats,{requests:2,active:0,peak:2});
  const proof=await call('中文语义校对员',{items:[{index:6,source:'Mira',draft:'米拉'}]});
  assert.deepEqual(JSON.parse(proof),{items:[{index:6,message:''}]});
  assert.equal(f.stats.requests,3);
  assert.equal(f.calls.length,3);
});
