'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Ink = require('./core.js');
const {scan} = require('./review.js');

test('英文规则复数只扩展末词，保留短名和词边界', () => {
  for(const [source,term] of [['grey wardens','Grey Warden'],['watchers','watcher'],['cities','City'],['boys','boy'],['boxes','box'],['witches','witch']]){
    assert.ok(Ink.termHit(source,term),source);
  }
  for(const [source,term] of [['annual report','Ann'],['citys','City'],['guardianship','guardian'],['boxess','box'],['newwardens','warden'],['id_wardens','warden'],['r2s','R2']]){
    assert.equal(Ink.termHit(source,term),false,source);
  }
});

test('英文残句提醒排除英文人名、短缩写、首尾空行，保留正文内空行提醒', () => {
  const rows=[
    {source:'Her name is Jane Mary Doe.',draft:'她叫 Jane Mary Doe。'},
    {source:'Check the MAX HP.',draft:'检查 MAX HP。'},
    {source:'  \n  She said hello.\n    ',draft:'她打了招呼。'},
    {source:'First line.\n\nLast line.',draft:'首行。\n末行。'},
    {source:'Friday evening.',draft:'周五晚上，她说：“See you soon!”'},
    {source:'안녕하세요',draft:'안녕하세요'}
  ];
  assert.deepEqual(scan({rows}).map(f=>f.index),[3,4,5]);
});

test('复检跳过保护项，空稿只提示，失败后保留的旧译不阻止导出', () => {
  const rows = [
    {source:'{{user}}', draft:'x', locked:'受保护'},
    {source:'Hello', draft:''},
    {source:'Hi', draft:'', error:'timeout'},
    {source:'Welcome', draft:'欢迎', error:'timeout'},
  ];
  const before = structuredClone(rows);
  assert.deepEqual(scan({rows}).map(f => [f.index, f.level]), [[1,'info'], [2,'info'], [3,'warning']]);
  assert.deepEqual(rows, before);
});

test('宏、标签、网址、伪造的占位符和空白稿按实际导出规则阻止', () => {
  const doc = Ink.parse(JSON.stringify({entries:{0:{uid:0,content:'<b>Hello {{user}}</b> https://example.org'}}}));
  const r = doc.rows[0];
  for (const draft of ['<b>好</b> https://example.org','你好 {{user}} https://example.org',
      '<b>你好 {{user}}</b> https://other.org','⟦T0⟧','   ']) {
    r.draft = draft;
    assert.throws(() => Ink.build(doc));
    assert.deepEqual(scan(doc), [{index:0,level:'error',message:Ink.check(r.source,draft)}]);
  }
});

test('原文照抄与长段英文有提醒，跳过英文人名、已有中文和受保护内容', () => {
  const rows = ['Milo','John Smith','请保持原样','{{getvar::a very long variable name containing many words}}',
    'https://example.org/Milo','Hello world!','おはようございます。'].map(source=>({source,draft:source}));
  rows.push({source:'A long sentence',draft:'她说道：“Why did you come all this way to find me?”'});
  const findings = scan({rows});
  assert.deepEqual(findings.map(f=>f.index), [5,6,7]);
  assert.match(findings[0].message, /相同/);
  assert.match(findings[2].message, /英文/);
  assert.ok(findings.every(f=>f.level==='warning'));
});

test('术语匹配忽略宏和网址，按词边界匹配，允许多条独立提醒', () => {
  const terms = [{source:'Ada',target:'艾达'},{source:'Adan',target:'安丹'},{source:'Nina',target:''}];
  const rows = [
    {source:'Adapt {{Ada}} https://host/Adan',draft:'适应 {{Ada}} https://host/Adan'},
    {source:'ADAN and Nina',draft:'安丹与妮娜'},
    {source:'Ada and Adan',draft:'Ada and Adan'},
  ];
  const findings = scan({rows},terms);
  assert.deepEqual(findings.map(f=>f.index),[2,2]);
  assert.match(findings[1].message, /Ada → 艾达.*Adan → 安丹/);
});

test('换行数量、正文缺失、译文长度异常仅为警告，CRLF 转 LF 不误判', () => {
  const rows = [
    {source:'Hi\r\nthere',draft:'你\n好'},
    {source:'Hi\nthere',draft:'你好'},
    {source:'Hello there\n{{user}}',draft:'\n{{user}}'},
    {source:'Missing paragraph\nHello',draft:'\n好'},
    {source:'One long sentence. '.repeat(10),draft:'短句'},
    {source:'A short line',draft:'多余内容'.repeat(30)},
  ];
  const findings = scan({rows});
  assert.deepEqual(findings.map(f=>f.index), [1,2,3,4,5]);
  assert.ok(findings.every(f=>f.level==='warning'));
  [/换行/,/漏译/,/漏译/,/过短/,/过长/].forEach((pattern,i)=>assert.match(findings[i].message,pattern));
});

test('浏览器按顺序加载 core.js 和 review.js 即可复检', () => {
  const context = vm.createContext({window:{}});
  for (const file of ['core.js','review.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('./'+file),'utf8'), context);
  }
  assert.equal(context.window.InkReview.scan({rows:[{source:'Hi',draft:''}]})[0].level,'info');
});
