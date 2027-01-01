'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Ink=require('./core.js'),Cards=require('./cards.js');
const {inspect,apply}=require('./book.js');
const book=entries=>JSON.stringify({spec:'chara_card_v2',data:{name:'Rose',character_book:{entries}}});
const get=s=>JSON.parse(s).data.character_book.entries;
async function dual(v2,v3,key='ccv3'){
 const bytes=await new Blob([Uint8Array.from([137,80,78,71,13,10,26,10]),Cards.chunk('chara',v2),Cards.chunk(key,v3),
  Uint8Array.from([0,0,0,0,73,69,78,68,174,66,96,130])]).arrayBuffer();
 return Cards.parse(bytes);
}
const normal=id=>({id,keys:['cat'],enabled:true,content:'Hello'});
test('内嵌书标题行排在原有角色字段之后，根级和原始镜像按条目同步而不改正文',()=>{
 const obj=JSON.parse(book([{...normal(1),name:'Hello'},{...normal(2),name:'Other'}]));
 obj.data.description='An old card';
 obj.character_book={entries:[{...normal(2),comment:'Other'},{...normal(1),comment:'Hello'}],
   originalData:{entries:[{...normal(1),name:'Hello'},{...normal(2),name:'Other'}]}};
 const d=Ink.parse(JSON.stringify(obj));
 assert.deepEqual(d.rows.map(r=>r.path.at(-1)),['content','content','description','name','name']);
 d.rows[3].draft='问候';
 obj.data.character_book.entries[0].name='问候';
 obj.character_book.entries[1].comment='问候';
 obj.character_book.originalData.entries[0].name='问候';
 assert.deepEqual(JSON.parse(Ink.build(d)),obj);
});
test('双载荷 PNG 同步独立的名称和正文，顺序不同、三字段同条都按身份写回',async()=>{
 const entry=id=>({...normal(id),comment:'Hello',name:'Label'});
 const png=await dual(book([entry(2),entry(1)]),book([entry(1),entry(2)]));
 const d=Ink.parse(png.raw);
 for(const row of d.rows)if(row.bookId==='1')row.draft={content:'你好',comment:'问候',name:'标签'}[row.path.at(-1)];
 const result=Cards.parse(await png.build(d,Ink.build(d),Ink).arrayBuffer());
 for(const raw of [result.raw,result.alternates[0].raw]){
   const entries=get(raw);
   assert.deepEqual(entries.find(e=>e.id===1),{...entry(1),content:'你好',comment:'问候',name:'标签'});
   assert.deepEqual(entries.find(e=>e.id===2),entry(2));
 }
});
test('根级标题原文冲突只阻止写入该名称，正文仍按编号同步',()=>{
 const obj=JSON.parse(book([{...normal(1),name:'Hello'}]));
 obj.character_book={entries:[{...normal(1),name:'Other'}]};
 const d=Ink.parse(JSON.stringify(obj));
 d.rows[0].draft='你好';
 assert.equal(JSON.parse(Ink.build(d)).character_book.entries[0].content,'你好');
 d.rows[1].draft='问候';
 assert.throws(()=>Ink.build(d),/根级/);
});
test('相同原文、编号不同、顺序相反时，按编号同步两份 PNG 载荷',async()=>{
 const png=await dual(book([normal(2),normal(1)]),book([normal(1),normal(2)]));
 const d=Ink.parse(png.raw);d.rows[0].draft='甲';d.rows[1].draft='乙';
 const out=await png.build(d,Ink.build(d),Ink).arrayBuffer();
 const result=Cards.parse(out);
 assert.deepEqual(get(result.raw).map(e=>[e.id,e.content]),[[1,'甲'],[2,'乙']]);
 assert.deepEqual(get(result.alternates[0].raw).map(e=>[e.id,e.content]),[[2,'乙'],[1,'甲']]);
});
test('按酒馆优先级读取混合大小写的 CCV3 并更新所有载荷',async()=>{
 const raw=book([normal(1)]),v3=raw.replace('v2','v3');
 const png=await dual(raw,v3,'CCV3');
 assert.equal(png.raw,v3);
 const d=Ink.parse(png.raw);d.rows[0].draft='译文';
 const parsed=Cards.parse(await png.build(d,Ink.build(d),Ink).arrayBuffer());
 assert.equal(get(parsed.raw)[0].content,'译文');
 assert.equal(get(parsed.alternates[0].raw)[0].content,'译文');
});
test('追加别名前拦截镜像中互相冲突的两套关键词',()=>{
 const raw=JSON.stringify({entries:{1:{uid:1,key:['cat'],content:'Hello'}},originalData:{entries:[{...normal(1),key:['old']}]}});
 assert.ok(inspect(raw).blocked.length);
 assert.throws(()=>apply(raw,{aliases:{1:['小猫']}}),/镜像/);
});
test('缺省位置沿用酒馆 after_char 语义，显式扩展位置仍然优先',()=>{
 const raw=book([{...normal(1),keysecondary:['home']},{...normal(2),extensions:{position:0},keysecondary:['home']}]);
 assert.deepEqual(get(apply(raw,{compat:true})).map(e=>e.position),['after_char','before_char']);
});
test('两份 PNG 数据不能唯一匹配编号或原文时，拒绝串译',async()=>{
 for(const alt of [[normal(2)],[normal(1),normal(1)],[{...normal(1),content:'Other'}],[{content:'Hello'}]]){
   const png=await dual(book(alt),book([normal(1)]));
   const d=Ink.parse(png.raw);d.rows[0].draft='第一条';
   assert.throws(()=>png.build(d,Ink.build(d),Ink),/不一致/);
 }
});
test('根级书与 data 书按 ID 同步译文、别名，独立保留扩展和条目顺序',()=>{
 const obj=JSON.parse(book([normal(1),normal(2)]));
 obj.character_book={entries:[{uid:2,key:['cat'],content:'Hello',extensions:{private:17}},normal(1)]};
 const raw=JSON.stringify(obj),d=Ink.parse(raw);
 assert.ok(inspect(raw).needsFix);
 d.rows[0].draft='甲';d.rows[1].draft='乙';
 const out=JSON.parse(apply(Ink.build(d),{compat:true,aliases:{2:['小猫']}}));
 assert.deepEqual(out.character_book.entries.map(e=>[e.id,e.content,e.keys]),[[2,'乙',['cat','小猫']],[1,'甲',['cat']]]);
 assert.equal(out.character_book.entries[0].extensions.private,17);
 assert.equal(out.data.character_book.entries[1].content,'乙');
 assert.deepEqual(out.data.character_book.entries[1].keys,['cat','小猫']);
 obj.character_book.entries[1].content='Other';
 const bad=JSON.stringify(obj),mismatch=Ink.parse(bad);
 assert.ok(inspect(bad).blocked.length);
 mismatch.rows[0].draft='不应覆盖';
 assert.throws(()=>Ink.build(mismatch),/根级/);
 assert.throws(()=>apply(bad,{compat:true}),/根级/);
});
test('主版本无书或已合规时，备用数据中的旧字段仍会提示修复',async()=>{
 for(const main of [book([normal(1)]),JSON.stringify({spec:'chara_card_v3',data:{description:'Hello'}})]){
   const png=await dual(book([{uid:1,key:['cat'],content:'Hello'}]),main);
   const report=inspect(png.raw,png.alternates);
   assert.ok(report.needsFix);
   assert.ok(report.issues.some(x=>x.includes('备用数据 chara')));
   const d=Ink.parse(png.raw);
   const aliases=report.entries.length?{1:['小猫']}:{};
   const output=png.build(d,Ink.build(d),Ink,s=>apply(s,{compat:report.needsFix,aliases}));
   const parsed=Cards.parse(await output.arrayBuffer());
   assert.equal(inspect(parsed.raw,parsed.alternates).needsFix,false);
   const [e]=get(parsed.alternates[0].raw);
   assert.equal(e.enabled,true);
   assert.deepEqual(e.keys,report.entries.length?['cat','小猫']:['cat']);
 }
});
const legacy={uid:9,key:['cat','/cat\\s+food/i'],keysecondary:['home'],disable:false,order:20,position:4,
  vectorized:true,preventRecursion:true,depth:3,extensions:{opaque:42},content:'Hello'};
test('内嵌书修复字段、启用状态、插入位置和递归设置，二次转换幂等',()=>{
 const raw=book([legacy,{...legacy,uid:10,disable:true}]);
 assert.equal(inspect(raw).needsFix,true);
 assert.equal(apply(raw),raw);
 const out=apply(raw,{compat:true,aliases:{9:['猫咪','猫咪']}});
 const [e,f]=get(out);
 assert.equal(e.id,9);assert.equal(e.enabled,true);assert.equal(f.enabled,false);
 assert.deepEqual(e.keys,[...legacy.key,'猫咪']);assert.deepEqual(e.keys,e.key);
 assert.deepEqual(e.secondary_keys,['home']);assert.equal(e.insertion_order,20);
 assert.equal(e.extensions.position,4);assert.equal(e.extensions.depth,3);
 assert.equal(e.extensions.vectorized,true);assert.equal(e.extensions.prevent_recursion,true);
 assert.equal(e.extensions.opaque,42);
 assert.equal(inspect(out).needsFix,false);
 assert.equal(apply(out,{compat:true}),out);
});
test('混合书与独立书双向兼容，独立书导出按原编号索引',()=>{
 const e={id:3,keys:['dawn'],enabled:true,insertion_order:7,position:'after_char',content:'Dawn.',extensions:{prevent_recursion:true}};
 const mixed=book({9:legacy,3:e});
 const [a,b]=get(apply(mixed,{compat:true}));
 assert.deepEqual(a,e);assert.equal(b.id,9);
 const raw=JSON.stringify({entries:[e]});
 const fixed=JSON.parse(apply(raw,{compat:true}));
 assert.equal(fixed.entries[3].position,1);assert.equal(fixed.entries[3].order,7);
 assert.equal(fixed.entries[3].preventRecursion,true);
 assert.equal(fixed.entries[3].disable,false);
});
test('冲突、重复编号与镜像不一致不允许自动改写，保留原版导出',()=>{
 for(const raw of [book([legacy,legacy]),book([{...legacy,id:12}]),book([{...legacy,enabled:false}]),
  book([{...legacy,keys:['dog']}]),JSON.stringify({entries:{9:legacy},originalData:{entries:[{id:9,keys:['dog'],content:'Hello'}]}})]){
  assert.ok(inspect(raw).blocked.length);
  assert.equal(apply(raw),raw);
  assert.throws(()=>apply(raw,{compat:true}));
 }
});
test('大整数、外层空白和独立书镜像触发词保留',()=>{
 const raw='{\n "entries" : {"9":'+JSON.stringify(legacy).replace('42','900719925474099312345')+
  '},"originalData":{"entries":[{"id":9,"keys":["cat","/cat\\\\s+food/i"],"content":"Hello"}]},"n":1.00\n}';
 const out=apply(raw,{aliases:{9:['猫咪']}});
 assert.ok(out.includes('900719925474099312345'));assert.ok(out.endsWith(',"n":1.00\n}'));
 const o=JSON.parse(out);assert.deepEqual(o.entries[9].key,o.originalData.entries[0].keys);
 assert.equal(o.entries[9].key.at(-1),'猫咪');
});
test('无世界书不改写。双载荷 PNG 同时翻译并修复',async()=>{
 assert.equal(inspect('{"prompts":[]}').entries.length,0);
 const raw=book([legacy]),other=raw.replace('v2','v3');
 const png=Cards.parse(await new Blob([Uint8Array.from([137,80,78,71,13,10,26,10]),Cards.chunk('chara',raw),Cards.chunk('ccv3',other),
  Uint8Array.from([0,0,0,0,73,69,78,68,174,66,96,130])]).arrayBuffer());
 const d=Ink.parse(png.raw);d.rows[0].draft='你好';
 const result=png.build(d,Ink.build(d),Ink,s=>apply(s,{compat:true,aliases:{9:['猫咪']}}));
 const bytes=Buffer.from(await result.arrayBuffer());
 let found=0;
 for(let pos=8;pos+12<=bytes.length;){
  const n=bytes.readUInt32BE(pos);
  if(bytes.toString('ascii',pos+4,pos+8)==='tEXt'){
    const payload=bytes.subarray(pos+8,pos+8+n);
    const body=Buffer.from(payload.subarray(payload.indexOf(0)+1).toString(),'base64').toString();
    const [e]=get(body);
    assert.equal(e.content,'你好');assert.equal(e.enabled,true);assert.equal(e.keys.at(-1),'猫咪');
    found++;
  }
  pos+=12+n;
 }
 assert.equal(found,2);
});
