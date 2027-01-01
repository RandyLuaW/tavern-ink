'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const {suggest, valid, eligible, risks} = require('./aliases.js');
const entry = (keys,id='0') => ({id,title:'',keys,disabled:false,constant:false});

test('标出短词、同名候选和其他条目已有的中文词，忽略停用项', () => {
  const entries=[entry(['音乐厅']),entry(['music'],'1'),{...entry(['演奏会'],'2'),disabled:true}];
  const words=['音乐','音乐厅','演奏会','管弦乐','管弦乐',''].map((target,i)=>({id:i===4?'0':'1',target}));
  assert.deepEqual(risks(entries,words),['短词','跨条目重复','','跨条目重复','跨条目重复','']);
});

test('项目译名按整词优先，跨同义词去重，不自行猜测未知词或冲突译名', () => {
  const terms = [
    {source:'The Lab',target:'实验室'}, {source:'Kitten',target:'猫崽'},
    {source:'Milo',target:'米洛'}, {source:'magic',target:'魔术'}, {source:'Magic',target:'魔法'}
  ];
  const keys = ['laboratory','THE   LAB','kitten','Milo','Milora','magic','dragon'];
  assert.deepEqual(suggest([entry(keys)],terms),[
    {id:'0',source:'THE   LAB',target:'实验室',reason:'项目术语'},
    {id:'0',source:'kitten',target:'猫崽',reason:'项目术语'},
    {id:'0',source:'Milo',target:'米洛',reason:'项目术语'},
    {id:'0',source:'dragon',target:'巨龙',reason:'内置词典'}
  ]);
});

test('逐条去重，忽略常驻和已禁用条目，保留不同条目的相同触发词，输入不变', () => {
  const entries = [
    entry(['television','TV','tv','litterbox','litter box',' 猫砂盆 ']),
    entry(['tv'],'1'),
    {...entry(['song'],'2'),disabled:true},
    {...entry(['mirror'],'3'),constant:true}
  ];
  const copy = structuredClone(entries);
  const aliases = suggest(entries);
  assert.deepEqual(aliases.map(a=>[a.id,a.target]),[['0','电视'],['1','电视']]);
  assert.deepEqual(entries,copy);
  for (const {id,target} of aliases) entries[Number(id)].keys.push(target);
  assert.deepEqual(suggest(entries),[]);
});

test('正则、宏、控制字符和宽泛短词不能作为候选，项目词库也需要通过校验', () => {
  for (const s of [null,{},42,'','x','123','中文','/cat/i','／cat／','^cat$','c.t','cat|dog','cat.*','(cat)','[cat]',
    '{{char}}','<script>','⟦T0⟧','cat\n','\tcat','cat\u200b','cat,dog','cat;dog','a'.repeat(121)]) {
    assert.equal(eligible(s),false,String(s));
  }
  for (const s of ['tv','The Lab',"King's Landing",'Alpha-2','グリフォン']) assert.equal(eligible(s),true,s);
  for (const s of [null,false,'',23,'猫','他们','这个','一个','那个','<标签>','{{用户}}','角色\n','用户,角色',
    '/实验室/',' ·安可','abc','姓··名','名字·','甲'.repeat(25)]) {
    assert.equal(valid(s),false,String(s));
  }
  assert.ok(valid('阿尔弗雷德·诺贝尔'));
  const terms = [{source:'{{char}}',target:'安可'}, {source:'Milo',target:'{{用户}}'}, {source:'Nina',target:'她'}];
  assert.deepEqual(suggest([entry(['{{char}}','Milo','Nina'])],terms),[]);
});

test('四类世界书触发词支持词干、短语和同源多译，编辑后重算不会重复追加', () => {
  const entries = [
    entry(['kitten','cat food','cuddl','nuzzl','knead']),
    entry(['cook','writ','danc','glowing screen'],'1'),
    entry(['no fur','hairless','scars','bare skin'],'2'),
    entry(['the lab','underground lab','street life','animal control'],'3')
  ];
  const result = suggest(entries);
  assert.deepEqual(result.map(r=>r.target),[
    '小猫','猫粮','依偎','蹭了蹭','踩奶','做饭','烹饪','写字','跳舞','发光的屏幕',
    '没有毛','伤疤','疤痕','裸露的皮肤','实验室','地下实验室','街头生活','街头求生','动物管理'
  ]);
  for (const {id,target} of result) entries[Number(id)].keys.push(target);
  assert.deepEqual(suggest(entries),[]);
});

test('浏览器与 Node 入口一致', () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('./aliases.js'),'utf8'),{window});
  assert.ok(window.InkAliases.valid('王国'));
  assert.ok(window.InkAliases.eligible('kingdom'));
  assert.equal(window.InkAliases.suggest([entry(['kingdom'])])[0].target,'王国');
});

test('强制模式让原本零候选的普通触发词进入翻译，默认筛选与词典保持保守', () => {
  const keys=['猫','東京駅','魔法使い','X','Mr. Blue','Port: 7','R&D','A/B','North (old)'];
  assert.deepEqual(keys.filter(eligible),[]);
  assert.deepEqual(suggest([entry(keys)]),[]);
  assert.deepEqual(keys.filter(s=>eligible(s,true)),keys);
  const targets=['猫','东京站','魔法师','艾克斯','蓝先生','7号港','研发部','甲乙','旧北城'];
  assert.ok(targets.every(t=>valid(t,true)));
  assert.deepEqual(['甲','乙','A区','7号港'].filter(valid),[]);
  assert.ok(valid('艾玛·李',true));
  assert.ok(valid('港区-2',true));
});

test('强制模式仍排除正则、宏、标记和非中文回复', () => {
  for (const s of [null, 5, '', ' ', '123', '/cat/gi',' ／猫／i','^cat$', 'cat.*', 'a|b',
    '(?:cat)', '\\bcat\\b', '[cat]', '{{char}}', '前缀{{user}}', '｛｛user｝｝',
    '<script>', '⟦T1⟧', 'cat\n', '猫\u200b', 'x'.repeat(121)]) {
    assert.equal(eligible(s,true),false,String(s));
  }
  for (const t of [null, 5, '', ' ', '123', 'abc', 'カタカナ', '猫ねこ', '/猫/', '{{猫}}',
    '猫\n', '猫,狗', '猫，狗', '猫··狗', '猫 ', '<猫>', '甲'.repeat(25)]) {
    assert.equal(valid(t,true),false,String(t));
  }
});
