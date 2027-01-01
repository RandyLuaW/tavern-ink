'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const Ink = require('./core.js');
const Reuse = require('./reuse.js');

function doc(root, drafts = []) {
  const parsed = Ink.parse('\uFEFF' + JSON.stringify(root));
  drafts.forEach((draft, i) => { parsed.rows[i].draft = draft; });
  return parsed;
}
const book = entries => ({entries});
const preset = prompts => ({prompts, prompt_order:[]});
const card = fields => ({spec:'chara_card_v3', data:{name:'Nine', ...fields}});
const pair = (oldIndex, index) => ({oldIndex, index});

test('稳定 uid/id 可跨对象、数组和顺序变化，空格改动也只作参考', () => {
  const old = doc(book({
    a:{uid:1, comment:'Sea', key:['ocean'], content:'Water'},
    b:{uid:2, content:'Cloud'},
    c:{uid:3, content:'Snow'}
  }), ['水','云','雪']);
  const next = doc(book([
    {id:'2', content:'Cloud '},
    {id:4, content:'Snow'},
    {id:1, name:'Sea', keys:['ocean'], content:'Water'}
  ]));
  const snapshot = structuredClone([old, next]);
  assert.deepEqual(Reuse.plan(old,next,Ink), {
    matches:[pair(0,2)], changed:[pair(1,0)], added:[1], removed:[2], ambiguous:[]
  });
  assert.deepEqual([old,next], snapshot);
});

test('重复、无编号、改标题、改触发词均不自动迁移，空条目也参与判重', () => {
  const rows = [{uid:1}, {uid:2, comment:'A'}, {uid:3, key:['sun']}, {}, {uid:4}, {uid:5}]
    .map(row => ({...row, content:'Same'}));
  const old = doc(book([...rows, {uid:'1', content:''}]), rows.map(() => '同'));
  const next = doc(book([rows[0], {...rows[1],comment:'B'}, {...rows[2],key:['moon']},
    rows[3], rows[4], rows[4], rows[5]]));
  assert.deepEqual(Reuse.plan(old,next,Ink), {
    matches:[pair(5,6)], changed:[pair(6,7)], added:[], removed:[], ambiguous:[0,1,2,3,4,5]
  });
});

test('同条正文和条目名分开复用，调序或 comment 改成 name 不串稿', () => {
  const old = doc(book([
    {uid:1,comment:'Bridge',content:'Bridge'},
    {uid:2,comment:'Port',name:'Harbor',content:'Sea'}
  ]));
  const next = doc(book([
    {id:2,comment:'Port',name:'Harbor',content:'Sea'},
    {id:1,name:'Bridge',content:'Bridge'}
  ]));
  const translated = new Map([['1.content','桥的正文'], ['1.comment','桥名'],
    ['2.content','海洋'], ['2.comment','港口'], ['2.name','海港']]);
  const key = r=>r.bookId+'.'+r.path.at(-1);
  for (const r of old.rows) r.draft=translated.get(key(r));
  const plan=Reuse.plan(old,next,Ink);
  assert.equal(plan.matches.length,5);
  assert.deepEqual(plan.ambiguous,[]);
  const inherited=Object.fromEntries(plan.matches.map(({index,oldIndex})=>
    [key(next.rows[index]),old.rows[oldIndex].draft]));
  assert.deepEqual(inherited,{'1.content':'桥的正文','1.name':'桥名','2.content':'海洋','2.comment':'港口','2.name':'海港'});
});

test('对象键可充当条目标识，锁定、原文、空稿、宏错和已有新稿不复用', () => {
  const root = book({
    a:{content:'Hi {{user}}'}, b:{content:'Hi'}, c:{content:'OK'},
    d:{comment:'[InitVar]', content:'Set'}, e:{content:'Fill'}, f:{content:'Copy'}
  });
  const old = doc(root, ['你好','Hi','  ','设置','填充','复制']);
  const next = doc(root);
  next.rows[4].draft = '填写';
  assert.deepEqual(Reuse.plan(old,next,Ink).matches, [pair(5,5)]);
});

test('预设和提示包按 identifier，跳过 marker 重复编号，保留独立顶层字段', () => {
  const prompts = ['a','b','c','d'].map(identifier => ({identifier, role:'user', name:'same', content:identifier}));
  for (const wrap of [p => ({...preset(p), new_chat_prompt:'Start'}), p => ({data:preset(p)})]) {
    const old = doc(wrap(prompts), ['一','二','三','四', ...(wrap([]).prompts ? ['开始'] : [])]);
    const next = doc(wrap([prompts[1], {...prompts[0], content:'b'}, {...prompts[2], role:'system'},
      prompts[3], {identifier:'d', marker:true}]));
    assert.deepEqual(Reuse.plan(old,next,Ink), {
      matches:old.pack ? [pair(1,0)] : [pair(1,0),pair(4,4)], changed:[pair(0,1)],
      added:[], removed:[], ambiguous:[2,3]
    });
  }
});

test('角色字段独立匹配，备选开场唯一原文可重排，不与群聊混用', () => {
  const old = doc(card({description:'Hi', scenario:'Hi', alternate_greetings:['A','B','C','C'],
    group_only_greetings:['A'], extensions:{depth_prompt:{prompt:'Hi'}}}),
    ['描述','场景','甲','乙','丙','丁','群聊','深度']);
  const next = doc(card({description:'Hi', scenario:'New', alternate_greetings:['B','C','A','D'],
    group_only_greetings:['A'], extensions:{depth_prompt:{prompt:'Hi'}}}));
  assert.deepEqual(Reuse.plan(old,next,Ink), {
    matches:[pair(0,0),pair(3,2),pair(2,4),pair(6,6),pair(7,7)], changed:[pair(1,1)],
    added:[5], removed:[], ambiguous:[3]
  });
});

test('浏览器普通脚本可用，跨角色拒绝套用同一原文', () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('./reuse.js'),'utf8'), {window});
  const old = doc(card({description:'Hi'}), ['你好']);
  const next = doc(card({name:'Other',description:'Hi'}));
  const result = window.Reuse.plan(old,next,Ink);
  assert.equal(result.matches.length, 0);
  assert.deepEqual([...result.ambiguous], [0]);
});

test('新增世界书后仍选同一项目最高版本，忽略示例与另一个格式的同名文件',()=>{
  const versions=[
    {family:'demo',file:'Nine.json',kind:'角色卡',version:1,demo:true},
    {family:'preset',file:'Nine.json',kind:'聊天补全预设',version:3},
    {family:'nine',file:'Nine.json',kind:'角色卡',version:1},
    {family:'nine',file:'Nine-new.json',kind:'角色卡与内嵌世界书',version:2}
  ];
  assert.equal(Reuse.candidate(versions,'NINE.json','角色卡与内嵌世界书'),versions[3]);
  assert.equal(Reuse.candidate(versions,'Nine-new.json','角色卡'),versions[3]);
  assert.equal(Reuse.candidate(versions,'Nine.json','独立世界书'),undefined);
  const old=doc(card({description:'Hi'}),['你好']);
  const next=doc(card({description:'Hi',character_book:{entries:[{id:5,content:'Extra'}]}}));
  assert.deepEqual(Reuse.plan(old,next,Ink).matches,[pair(0,1)]);
});

test('作者更改或移除时标明身份冲突并保留人工确认',()=>{
  const old=doc(card({description:'Hi',creator:'A'}),['你好']);
  for(const creator of ['B',undefined]){
    const result=Reuse.plan(old,doc(card({description:'Hi',creator})),Ink);
    assert.equal(result.ownerConflict,true);
    assert.deepEqual(result.matches,[]);
    assert.deepEqual(result.ambiguous,[0]);
  }
});

test('译名命中和译前搜索按词界判断，兼容中英混排',()=>{
  assert.equal(Ink.termHit('annual banner','Ann'),false);
  assert.equal(Ink.termHit('annual banner, ann’s','Ann'),true);
  assert.equal(Ink.termHit('来到河门镇','河门镇'),true);
  assert.equal(Ink.termHit('和ann一起','Ann'),true);
  assert.equal(Ink.termHit('a2 a10','A1'),false);
  assert.equal(Ink.termHit('some text',' '),false);
});

test('重译失败的旧稿及已改触发词只作参考，不能自动沿用',()=>{
  const entries=[{id:1,content:'Hello'},{id:2,content:'Start'}];
  const old=doc(book(entries),['你好','开始']);
  old.rows[0].error='重译失败';
  const refs=new Map();
  const result=Reuse.plan(old,doc(book([entries[0],{...entries[1],keys:['new']} ])),Ink,refs);
  assert.deepEqual(result.matches,[]);
  assert.deepEqual(result.ambiguous,[0,1]);
  assert.deepEqual([...refs],[[0,0],[1,1]]);
});
