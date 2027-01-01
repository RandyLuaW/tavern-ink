'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, build, mask, restore, check } = require('./core.js');

function rowAt(doc, ...path) {
  const hits = doc.rows.filter(row => JSON.stringify(row.path) === JSON.stringify(path));
  assert.equal(hits.length, 1, `Expected exactly one row at ${JSON.stringify(path)}`);
  return hits[0];
}

test('独立世界书按路径回填，保留重复原文、空白、转义、超大整数与未知扩展', () => {
  const raw = [
    '{',
    '  "entries" : {',
    '    "42": {"uid":42,"key":["Harbor"],"keysecondary":["/port/i"],"content":"The harbor."},',
    '    "7": {"uid":7,"content":"The harbor.","disable":false,"order":5}',
    '  },',
    '  "extensions": {"content":"The harbor.","big":900719925474099312345,"n":1.00,"s":"\\u0041"}',
    '}',
    '',
  ].join('\r\n');
  const doc = parse(raw);
  assert.equal(build(doc), raw);
  const row = rowAt(doc, 'entries', '42', 'content');
  assert.equal(row.source, 'The harbor.');
  assert.equal(row.locked, '');
  assert.equal(doc.rows.some(r => r.path.includes('extensions')), false);
  row.draft = '港口的"灯"。\n第二行\\尾';
  assert.equal(build(doc), raw.replace('"The harbor."', JSON.stringify(row.draft)));
  assert.equal(row.source, 'The harbor.');
});

for (const embedded of [false, true]) {
  test(embedded ? '角色卡精确回写内嵌世界书' : '数组世界书按索引回填，不把 id 当索引', () => {
    const book = { entries: [
      { id: 19, keys: ['River'], secondary_keys: ['Moon'], content: 'River', enabled: true, insertion_order: 8 },
      { id: 2, keys: [], content: 'Stone', enabled: false, extensions: { opaque: [1, 2] } },
    ] };
    const root = embedded ? {
      spec: 'chara_card_v2', spec_version: '2.0',
      data: { name: 'River', description: 'Stone', character_book: book, extensions: { content: 'River' } },
    } : book;
    const prefix = embedded ? ['data', 'character_book'] : [];
    const doc = parse(JSON.stringify(root));
    const row = rowAt(doc, ...prefix, 'entries', 0, 'content');
    assert.equal(row.locked, '');
    row.draft = '河流';
    book.entries[0].content = row.draft;
    assert.deepEqual(JSON.parse(build(doc)), root);
  });
}

test('[InitVar] 保留可见锁定行，普通条目仍可译', () => {
  const root = { entries: {
    '0': { uid: 0, comment: '[InitVar] Initial values', content: 'health: 100' },
    '1': { uid: 1, comment: 'History', content: 'History of the town.' },
  } };
  const doc = parse(JSON.stringify(root));
  assert.ok(rowAt(doc, 'entries', '0', 'content').locked);
  assert.ok(rowAt(doc, 'entries', '0', 'comment').locked);
  assert.equal(rowAt(doc, 'entries', '1', 'content').locked, '');
  assert.deepEqual(JSON.parse(build(doc)), root);
});

test('独立书条目名可单独翻译，正文编号、触发词、书名和未选择的字段保持原样', () => {
  const book = {name:'World', entries:{
    3:{uid:3,comment:'Harbor',name:'Port',key:['Harbor'],content:'Harbor',order:4},
    9:{uid:9,comment:'  ',name:'{{user}} home',disable:true,content:'Home'},
    12:{uid:12,key:['Only key'],content:'Missing title'},
  }};
  const raw = JSON.stringify(book,null,2);
  const d = parse(raw);
  assert.deepEqual(d.rows.map(r=>r.path.at(-1)),['content','content','content','comment','name','name']);
  assert.equal(build(d),raw);
  const first = rowAt(d,'entries','3','comment');
  assert.equal(first.meta,'条目名');
  assert.equal(first.bookField,'comment');
  assert.equal(first.bookId,'3');
  assert.equal(rowAt(d,'entries','3','name').secondaryName,true);
  first.draft='港口';
  const second = rowAt(d,'entries','9','name');
  assert.ok(!second.secondaryName);
  second.draft='家';
  assert.throws(()=>build(d),/宏/);
  second.draft='{{user}}的家';
  book.entries[3].comment=first.draft;
  book.entries[9].name=second.draft;
  assert.equal(build(d),JSON.stringify(book,null,2));
});

test('无正文也能编辑条目名，省略无效名称和临时显示用标题', () => {
  const d=parse(JSON.stringify({entries:[
    {id:5,comment:'Gate',content:''},{id:8,name:'Vale'},{id:9,comment:3,name:'  '},
  ]}));
  assert.deepEqual(d.rows.map(r=>r.source),['Gate','Vale']);
  d.rows[1].draft='山谷';
  assert.deepEqual(JSON.parse(build(d)).entries[1],{id:8,name:'山谷'});
});

test('同文的 comment 和 name 合并为一行，同步已有的 originalData 标题字段', () => {
  const book = {entries:{4:{uid:4,comment:'Rain',name:'Rain',content:'Rain'}},
    originalData:{entries:[{id:4,comment:'Rain',name:'Rain',content:'Rain'}]}};
  const d=parse(JSON.stringify(book));
  assert.equal(d.rows.length,2);
  d.rows[1].draft='雨天';
  for(const e of [book.entries[4],book.originalData.entries[0]])e.comment=e.name='雨天';
  assert.deepEqual(JSON.parse(build(d)),book);
});

test('完整预设跳过 marker 和空内容，保留控制字段，支持另存名称', () => {
  const root = {
    name: 'Adventure',
    prompts: [
      { identifier: 'main', role: 'system', content: 'Welcome {{user}}.' },
      { identifier: 'chatHistory', marker: true, content: 'Marker only' },
      { identifier: 'blank', content: '' },
    ],
    prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
    new_chat_prompt: 'New chat', wi_format: 'World: {0}', temperature: 0.65,
    custom_include_headers: 'private-example', proxy_password: 'private-example',
    extensions: { prompts: [{ content: 'private-example' }] },
  };
  const doc = parse(JSON.stringify(root));
  assert.equal(doc.rows.some(r => r.source === 'private-example' || r.source === 'Marker only' || !r.source), false);
  const row = rowAt(doc, 'prompts', 0, 'content');
  row.draft = '欢迎。';
  assert.throws(() => build(doc));
  row.draft = '欢迎 {{user}}。';
  rowAt(doc, 'new_chat_prompt').draft = '新对话';
  rowAt(doc, 'wi_format').draft = '世界：{0}';
  root.prompts[0].content = row.draft;
  root.new_chat_prompt = '新对话';
  root.wi_format = '世界：{0}';
  assert.deepEqual(JSON.parse(build(doc, 'Adventure 中文')), { ...root, name: 'Adventure 中文' });
  assert.deepEqual(JSON.parse(build(doc)), root);
});

test('嵌套宏和格式占位符可完整恢复，缺失、重复或被篡改时拒收', () => {
  const macro = '{{getvar::{{char}}_mood}}';
  const source = `Mood ${macro} / {0} / {{user}}`;
  const masked = mask(source);
  assert.doesNotMatch(masked.text, /getvar|char|mood|\{0\}|user/);
  const draft = source.replace('Mood', '心情');
  assert.equal(restore(masked.text.replace('Mood', '心情'), masked.tokens), draft);
  assert.equal(check(source, draft), '');
  assert.throws(() => restore('心情', masked.tokens));
  assert.throws(() => restore(masked.text + masked.text, masked.tokens));
  for (const bad of [draft.replace('{0}', ''), draft.replace('char', 'user'), draft + '{{user}}']) {
    assert.match(check(source, bad), /[\u4e00-\u9fff]/);
  }
});

test('拒绝重复键、转义后重复键、无关 JSON 和残缺文件', () => {
  for (const raw of [
    '{"entries":{"0":{"uid":0,"content":"A","content":"B"}}}',
    '{"entries":{"0":{"uid":0,"content":"A","\\u0063ontent":"B"}}}',
    '{"content":"unrelated","extensions":{"entries":[]}}',
    '{"entries":{"1":{"content":"A"}}',
  ]) assert.throws(() => parse(raw), raw);
});

test('中文标签和引用编号保持原样', () => {
  const s = '<行动选项>Ask $1</行动选项>';
  const {text,tokens} = mask(s);
  assert.deepEqual(tokens, ['<行动选项>', '$1', '</行动选项>']);
  assert.equal(restore(text.replace('Ask','询问'),tokens),s.replace('Ask','询问'));
  assert.ok(check(s,s.replace('$1','$2')));
});

test('原始镜像只在唯一编号、原文相符时同步', () => {
  const root = {entries:{4:{uid:4,content:'rain'}},originalData:{entries:[{id:4,content:'rain'}]}};
  const doc = parse(JSON.stringify(root));
  doc.rows[0].draft = '雨';
  const out=JSON.parse(build(doc));
  assert.equal(out.entries[4].content, '雨');
  assert.equal(out.originalData.entries[0].content, '雨');
  root.originalData.entries[0].content='snow';
  assert.throws(()=>parse(JSON.stringify(root)));
});

test('独立提示词包保留标识符、顺序、版本与类型', () => {
  const root={version:1,type:'full',data:{prompts:[{identifier:'story',content:'Rain.'}],prompt_order:[{identifier:'story',enabled:true}]}};
  const doc=parse(JSON.stringify(root));
  rowAt(doc,'data','prompts',0,'content').draft='下雨了。';
  root.data.prompts[0].content='下雨了。';
  assert.deepEqual(JSON.parse(build(doc)),root);
});
test('聊天补全预设的提示词与顺序可在原文不变时无改动往返', () => {
  const raw = JSON.stringify({
    name: 'Harbor preset',
    temperature: 0.7,
    prompts: [
      { identifier: 'main', name: '主提示', content: '你是{{char}}。', role: 'system' },
      { identifier: 'style', name: '文风', content: '简洁。', role: 'user' },
    ],
    prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'style', enabled: false }] }],
    extensions: { custom: 'keep' },
  }, null, 2);
  const doc = parse(raw);
  assert.ok(doc.rows.some(row => row.path[0] === 'prompts' && row.path.at(-1) === 'content'));
  assert.equal(build(doc), raw);
});


test('以普通宏起始的改动正文可译，控制宏和结构数据仍被保护',()=>{
  const doc=parse(JSON.stringify({entries:['{{user}} visits town.','{{setvar::x::1}} Hi','{"key":"value"}'].map(content=>({content}))}));
  assert.equal(doc.rows[0].locked,'');assert.ok(doc.rows[1].locked);assert.ok(doc.rows[2].locked);
});
