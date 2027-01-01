'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {browserSearch}=require('./search.cjs');
const setup=(js,options={})=>{
  const c=new AbortController();
  const start=()=>spawn(process.execPath,['-e',js],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  const browser=browserSearch(c.signal,{start,timeoutMs:3000,...options});
  return {...browser,abort:()=>c.abort()};
};
test('浏览器查询复用临时进程，去重、过滤非 HTTPS、保留摘要并限制输入长度',async t=>{
  const client=setup(`
    let count=0;
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {query}=JSON.parse(line);
      const row={title:query,url:'https://example.org/'+(++count),snippet:'检索片段'};
      console.log(JSON.stringify({results:[row,row,{url:'http://localhost/'},{url:'file:///tmp/test'}]}));
    });
  `);
  t.after(client.close);
  assert.deepEqual(await client.search(' 作品 A   角色 '),[{title:'作品 A 角色',url:'https://example.org/1',snippet:'检索片段'}]);
  assert.equal((await client.search('第二词'))[0].url,'https://example.org/2');
  await assert.rejects(client.search('x'.repeat(241)),/240/);
});
test('原词单独传给浏览器作相关性筛选，空结果后能继续查下一条',async t=>{
  const client=setup(`
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {query,source}=JSON.parse(line);
      const results=source==='Mira'?[]:[{title:source,url:'https://example.org/a',snippet:query}];
      console.log(JSON.stringify({results}));
    });
  `);
  t.after(client.close);
  assert.deepEqual(await client.search('Mira Fantasy','Mira'),[]);
  assert.deepEqual(await client.search('Hogwarts Harry Potter','Hogwarts'),
    [{title:'Hogwarts',url:'https://example.org/a',snippet:'Hogwarts Harry Potter'}]);
});
test('浏览器不可用、超时与取消时中止等待',async t=>{
  const x=setup('process.exit(1)');
  const y=setup('process.stdin.resume()',{timeoutMs:120});
  const z=setup('process.stdin.resume()');
  t.after(()=>{x.close();y.close();z.close()});
  await assert.rejects(x.search('词条'),/启动|退出/);
  await assert.rejects(y.search('词条'),/超时/);
  const inflight=z.search('词条');z.abort();
  await assert.rejects(inflight,/停止/);
});
