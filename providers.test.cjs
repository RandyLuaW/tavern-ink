'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { createProviders } = require('./providers.cjs');

const a = { id:'one', name:'商源一', endpoint:'https://test.invalid/v1/chat/completions', model:'mock-one' };
const b = { id:'two', name:'商源二', endpoint:'https://example.invalid/gateway/v2/responses', model:'mock-two',
  effort:'high', output:2000, context:50000, protocol:'responses' };
const fake = 'mock-key-local-only';
const windows = { skip: process.platform !== 'win32' };

async function setup(t, timeoutMs = 2500) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'tavern-ink-providers-'));
  t.after(() => fs.rm(dir, { recursive:true, force:true }));
  return { svc:createProviders({dir,timeoutMs}), dir, path:join(dir,'providers.json') };
}
async function httpMock(t, fn) {
  const server = http.createServer(fn);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

test('独立商源和四种路由可持久化，协议与上下文分别生效，空列表可清除', async t => {
  const {svc,dir} = await setup(t);
  const empty = await svc.get();
  assert.deepEqual(empty,{ profiles:[], routes:{translate:'',analysis:'',refine:'',research:''} });
  await assert.rejects(svc.resolve('translate'), /请先配置/);
  const saved = await svc.save({ profiles:[a,b],routes:{analysis:b.id,research:b.id} });
  assert.deepEqual(saved.routes, {translate:'one',analysis:'two',refine:'one',research:'two'});
  assert.equal(saved.profiles[1].endpoint, 'https://example.invalid/gateway/v2');
  assert.equal(saved.profiles[0].hasKey, false);
  const reopened = createProviders({dir});
  assert.deepEqual(await reopened.get(), saved);
  assert.deepEqual(await reopened.resolve('analysis'), {...b,key:'',timeoutMs:180000});
  assert.equal((await reopened.resolve('translate')).endpoint, a.endpoint);
  assert.equal((await reopened.resolve('research')).model, b.model);
  assert.equal((await reopened.resolve('refine')).model, a.model);
  await assert.rejects(reopened.resolve('wrong'), /任务/);
  assert.deepEqual(await reopened.save({profiles:[]}),empty);
});

test('无效配置、重复 ID、无效路由与损坏文件均不覆盖原文件', async t=>{
  const {svc,path} = await setup(t);
  const saved = await svc.save({profiles:[a]});
  for (const patch of [
    {effort:'max'}, {protocol:'unrelated'}, {timeoutMs:4999}, {timeoutMs:3600001}, {timeoutMs:180.5}, {timeoutSeconds:4}, {timeoutSeconds:3601},
    {context:50000,output:50000}, {context:8192,output:8192},
    {context:0}, {output:0}, {output:1.5}, {context:'32768'}, {id:' '}, {model:''},
    {endpoint:'http://test.invalid/v1'}, {endpoint:'https://test.invalid/?key=mock'}, {endpoint:'https://user@test.invalid'},
    {endpoint:'https://test.invalid/#wrong'}, {key:'invalid\nkey'},
  ]) await assert.rejects(svc.save({profiles:[{...a,...patch}]}));
  await assert.rejects(svc.save({profiles:[a,a]}), /重复/);
  await assert.rejects(svc.save({profiles:[a],routes:{translate:'other'}}), /商源/);
  assert.deepEqual(await svc.get(),saved);
  await fs.writeFile(path,'invalid-json');
  await assert.rejects(svc.save({profiles:[b]}),/无法读取/);
  assert.equal(await fs.readFile(path,'utf8'),'invalid-json');
});

test('DPAPI 保护密钥，保存空输入沿用，显式复制仅限同端点，端点变化须清除或重填', windows, async t=>{
  const {svc,path,dir} = await setup(t);
  const saved = await svc.save({profiles:[{...a,key:fake}]});
  assert.equal(saved.profiles[0].hasKey,true);
  assert.ok(!JSON.stringify(saved).includes(fake));
  assert.ok(!JSON.stringify(await svc.get()).includes(fake));
  assert.ok(!(await fs.readFile(path,'utf8')).includes(fake));
  assert.deepEqual(await fs.readdir(dir),['providers.json']);
  await svc.save({profiles:[{...a,key:''},{...b,endpoint:'https://test.invalid/v1/responses',copyKeyFrom:'one'}],routes:{analysis:'two'}});
  const reopened = createProviders({dir});
  assert.equal((await reopened.resolve('analysis')).key,fake);
  assert.equal((await reopened.resolve('translate')).key,fake);
  const move = {...a,endpoint:'https://test.invalid/another'};
  await assert.rejects(svc.save({profiles:[move]}), /地址已变化/);
  await assert.rejects(svc.save({profiles:[{...move,id:'three',copyKeyFrom:'one'}]}), /地址已变化/);
  await svc.save({profiles:[{...move,clearKey:true}]});
  assert.equal((await svc.resolve('translate')).key,'');
  assert.equal((await svc.get()).profiles[0].hasKey,false);
});

test('模型自动探测会规范地址、使用授权、去重，并过滤返回的密钥', windows, async t=>{
  const {svc} = await setup(t);
  const calls = [];
  const host = await httpMock(t, (req,res)=>{
    calls.push([req.url,req.headers.authorization===('Bearer '+fake)]);
    res.end(JSON.stringify({data:[{id:'z'},'a','a',{id:'z'},null,{},req.headers.authorization?.slice(7)]}));
  });
  const endpoint = host + '/v1/chat/completions';
  await svc.save({profiles:[{...a,endpoint,key:fake}]});
  assert.deepEqual(await svc.models({id:'one',endpoint:host}), {models:['a','z']});
  assert.deepEqual(await svc.models({id:'one',endpoint:host+'/v1/responses',clearKey:true}), {models:['a','z']});
  await assert.rejects(svc.models({id:'one',endpoint:host+'/v2'}),/地址已变化/);
  assert.deepEqual(calls,[['/v1/models',true],['/v1/models',false]]);
});

test('上下文窗口与最大输出默认留空，填写、单项留空、清空均按原样保存', async t => {
  const {svc,dir} = await setup(t);
  const blank = await svc.save({profiles:[a]});
  assert.equal(blank.profiles[0].context,'');
  assert.equal(blank.profiles[0].output,'');
  const resolved = await svc.resolve('translate');
  assert.equal(resolved.context,'');
  assert.equal(resolved.output,'');
  const explicit = await svc.save({profiles:[{...a,context:32768,output:4096}]});
  assert.equal(explicit.profiles[0].context,32768);
  assert.equal(explicit.profiles[0].output,4096);
  const reopened = createProviders({dir});
  assert.equal((await reopened.get()).profiles[0].context,32768);
  assert.equal((await reopened.get()).profiles[0].output,4096);
  const onlyOutput = await svc.save({profiles:[{...a,context:'',output:2048}]});
  assert.equal(onlyOutput.profiles[0].context,'');
  assert.equal(onlyOutput.profiles[0].output,2048);
  const onlyContext = await svc.save({profiles:[{...a,context:8192,output:null}]});
  assert.equal(onlyContext.profiles[0].context,8192);
  assert.equal(onlyContext.profiles[0].output,'');
  const cleared = await svc.save({profiles:[{...a,context:'',output:''}]});
  assert.equal(cleared.profiles[0].context,'');
  assert.equal(cleared.profiles[0].output,'');
});

test('旧版配置中的旧默认数值不凭数值自动清空，成对与单项旧值均保留', async t => {
  const {svc,path} = await setup(t);
  const legacy = (id,context,output) => ({...a,id,context,output,sealed:''});
  await fs.writeFile(path, JSON.stringify({version:1,profiles:[
    legacy('auto',32768,4096), legacy('half',32768,8192), legacy('changed',16384,4096),
  ],routes:{translate:'auto',analysis:'half',refine:'changed'}}));
  const got = await svc.get();
  assert.deepEqual(got.profiles.map(p=>[p.id,p.context,p.output]),[
    ['auto',32768,4096], ['half',32768,8192], ['changed',16384,4096],
  ]);
  assert.equal((await svc.resolve('translate')).context,32768);
  assert.equal((await svc.resolve('translate')).output,4096);
  assert.equal((await svc.resolve('analysis')).context,32768);
  const saved = await svc.save({profiles:got.profiles.map(({id,name,endpoint,model,protocol,effort,context,output})=>({
    id,name,endpoint,model,protocol,effort,context,output,
  })),routes:got.routes});
  assert.deepEqual(saved.profiles.map(p=>[p.id,p.context,p.output]),[
    ['auto',32768,4096], ['half',32768,8192], ['changed',16384,4096],
  ]);
  const stored = JSON.parse(await fs.readFile(path,'utf8'));
  assert.equal(stored.version,1);
  assert.equal(stored.profiles[0].context,32768);
  assert.equal(stored.profiles[0].output,4096);
});

test('用户主动填写与旧默认值完全相同的两项数值，保存、重启与重新加载后仍保留', async t => {
  const {svc,dir,path} = await setup(t);
  const saved = await svc.save({profiles:[{...a,context:32768,output:4096}]});
  assert.equal(saved.profiles[0].context,32768);
  assert.equal(saved.profiles[0].output,4096);
  const stored = JSON.parse(await fs.readFile(path,'utf8'));
  assert.equal(stored.profiles[0].context,32768);
  assert.equal(stored.profiles[0].output,4096);
  const restarted = createProviders({dir});
  const loaded = await restarted.get();
  assert.equal(loaded.profiles[0].context,32768);
  assert.equal(loaded.profiles[0].output,4096);
  const resolved = await restarted.resolve('translate');
  assert.equal(resolved.context,32768);
  assert.equal(resolved.output,4096);
  const resaved = await restarted.save({profiles:[{...a,context:32768,output:4096}],routes:loaded.routes});
  assert.equal(resaved.profiles[0].context,32768);
  assert.equal(resaved.profiles[0].output,4096);
  const reloaded = await createProviders({dir}).get();
  assert.equal(reloaded.profiles[0].context,32768);
  assert.equal(reloaded.profiles[0].output,4096);
});

test('探测禁止重定向，限时，失败时不暴露返回内容', async t=>{
  const {svc} = await setup(t,300);
  const calls = [];
  const host = await httpMock(t,(req,res)=>{
    calls.push(req.url);
    if (req.url==='/slow/models') return;
    if (req.url==='/redirect/models') return res.writeHead(302,{location:'/new/models'}).end();
    if (req.url==='/denied/models') return res.writeHead(401).end(fake);
    res.end('bad JSON '+fake);
  });
  for (const [path, pattern] of [['redirect',/跳转/],['denied',/拒绝/],['bad',/无法读取/],['slow',/超时/]]) {
    await assert.rejects(svc.models({endpoint:host+'/'+path,key:fake}),e=>pattern.test(e.message)&&!e.message.includes(fake));
  }
  assert.ok(!calls.includes('/new/models'));
});
