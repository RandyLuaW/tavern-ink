'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {createServer}=require('./server.cjs');
const prompts=require('./prompts.js');

async function listen(t,server){
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections()});
  return 'http://127.0.0.1:'+server.address().port;
}

// Inject an in-memory profile so tests never touch saved providers. Capture the
// wire request independently from gateway.cjs, including whether auth arrived.
async function setup(t,handle,{protocol='chat',timeoutMs=3000}={}){
  const calls=[];
  let active=0,peak=0;
  const base=await listen(t,http.createServer(async(req,res)=>{
    let raw='';
    req.setEncoding('utf8');
    for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);
    calls.push({body,url:req.url,authenticated:req.headers.authorization==='Bearer synthetic-only'});
    peak=Math.max(peak,++active);
    res.once('close',()=>active--);
    const send=text=>res.end(JSON.stringify(protocol==='responses'?{output_text:text}:{choices:[{message:{content:text}}]}));
    handle({body,res,send,index:calls.length-1});
  }));
  const url=base+(protocol==='chat'?'/v1/chat/completions':'/v1/responses');
  const profile={id:'local',model:'demo',protocol,endpoint:url+'?private=omit-this',key:'synthetic-only',
    effort:'high',context:32768,output:4096};
  const store={resolve:async()=>profile};
  const origin=await listen(t,createServer({store,timeoutMs}));
  function post(data,signal){
    const route=data.task?'/glossary':'/translate/batch';
    return fetch(origin+route,{
      method:'POST',signal,headers:{origin,'Content-Type':'application/json'},
      body:JSON.stringify({routeId:'local',routeModel:'demo',routeEndpoint:base,trace:true,...data})
    });
  }
  async function stream(data){
    const response=await post(data);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/^application\/x-ndjson/);
    const raw=await response.text();
    assert.doesNotMatch(raw,/authorization|bearer|synthetic-only|private=|omit-this/i);
    return raw.trim().split('\n').map(JSON.parse);
  }
  return {calls,stream,post,get peak(){return peak},request:body=>({method:'POST',url,body,timeoutMs})};
}

const items=Array.from({length:6},(_,id)=>({id,text:'Mira '+id+' ⟦T0⟧',terms:'Mira=米拉'}));
const job={items,batchSize:2,concurrency:2,prompts:{translate:'用明快的叙述语气。'}};
for(const protocol of ['chat','responses']){
  test(protocol+' 合批并发，流式日志与真实商源请求一致且不含鉴权或查询参数',async t=>{
    let release;
    const api=await setup(t,({body,send,index})=>{
      const rows=JSON.parse((body.messages||body.input)[1].content).items;
      const reply=()=>send(JSON.stringify({items:rows.reverse().map(({id,text})=>({id,translation:text.replace('Mira','米拉')}))}));
      // Hold the first request until a second arrives, independent of machine speed.
      if(index===0){release=reply;return}
      reply();
      if(index===1)release();
    },{protocol});
    const events=await api.stream(job);
    assert.equal(api.calls.length,3);
    assert.equal(api.peak,2);
    assert.deepEqual(events.at(-1).result,{completed:6,failed:0,skipped:0});
    const requests=events.filter(e=>e.type==='request');
    assert.equal(requests.length,3);
    for(const {batchId,request} of requests){
      const group=events.filter(e=>e.batchId===batchId);
      assert.deepEqual(group.map(e=>e.type),['start','request','http','finish']);
      const {ids}=group[0];
      const messages=body=>protocol==='chat'?body.messages:body.input;
      const rows=body=>JSON.parse(messages(body)[1].content).items;
      const wire=api.calls.find(c=>rows(c.body)[0].id===ids[0]);
      assert.ok(wire.authenticated);
      assert.match(wire.url,/\?private=omit-this$/);
      assert.deepEqual(request,api.request(wire.body));
      assert.equal(messages(wire.body)[0].content,prompts.build('translate',job.prompts,true));
      assert.deepEqual(rows(wire.body),ids.map(id=>items[id]));
      assert.equal(group[2].status,200);
      assert.deepEqual(group[3].results,ids.map(id=>({id,translation:'米拉 '+id+' ⟦T0⟧'})));
    }
  });
}

test('查证和术语精翻分别应用自定义提示词，流中区分每一次模型请求',async t=>{
  const api=await setup(t,({body,send,res,index})=>{
    if(body.tools)return res.end(JSON.stringify({output:[
      {type:'web_search_call',status:'completed'},
      {type:'message',content:[{text:'检索到米拉',annotations:[{type:'url_citation',url:'https://example.org/mira',title:'Mira'}]}]}
    ]}));
    send(JSON.stringify(index===1?{target:'米拉',citations:[1]}:{terms:[{source:'Mira',target:'米拉',note:'精翻'}]}));
  },{protocol:'responses'});
  const edits={web:'查找名称。',verify:'核对来源。',refine:'依据文风精翻。'};
  const research=await api.stream({task:'research',mode:'web',world:'河门镇',terms:[{source:'Mira'}],prompts:edits});
  const {terms}=research.at(-1).result;
  assert.equal(terms[0].refs[0].url,'https://example.org/mira');
  const refine=await api.stream({task:'refine',terms,segments:['Mira'],prompts:edits});
  assert.equal(refine.at(-1).result.terms[0].note,'精翻');
  const events=[...research,...refine];
  assert.deepEqual(events.filter(e=>e.type==='http').map(e=>e.status),[200,200,200]);
  assert.deepEqual(events.filter(e=>e.type==='request').map(e=>e.request),api.calls.map(c=>api.request(c.body)));
  assert.deepEqual(api.calls.map(c=>c.body.input[0].content),['web','verify','refine'].map(key=>prompts.build(key,edits)));
});

test('限流保留 HTTP 状态，停派后续批次，不回传错误正文',async t=>{
  const api=await setup(t,({res})=>{res.writeHead(429);res.end('Bearer synthetic-only')});
  const events=await api.stream({...job,concurrency:1});
  assert.equal(events.find(e=>e.type==='http').status,429);
  const finish=events.find(e=>e.type==='finish');
  assert.equal(finish.status,429);
  assert.match(finish.error,/限流/);
  assert.equal(api.calls.length,1);
  assert.deepEqual(events.at(-1).result,{completed:0,failed:2,skipped:4});
});

const singles={items:items.slice(0,2),batchSize:1,concurrency:1};
const message=(text,status='completed')=>({type:'message',status,content:[{type:'output_text',text}]});
for(const [protocol,cases] of Object.entries({
  responses:[
    [{status:'cancelled',output:[message('半截')]},/未完成/],
    [{status:'in_progress',output_text:'半截'},/未完成/],
    [{status:'completed',output:[message('半截','incomplete')],output_text:'半截'},/未完成/],
    [{status:'incomplete',incomplete_details:{reason:'content_filter'},output_text:'半截'},/过滤/],
    [{status:'incomplete',incomplete_details:{reason:'max_output_tokens'}},/截断/],
    [{output:[message({bad:true})]},/格式/],
    [{output:[null]},/格式/],
  ],
  chat:[
    ...['tool_calls','function_call'].map(finish_reason=>[
      {choices:[{finish_reason,message:{content:'半截'}}]},/未完成/
    ]),
    [null,/格式/],
    [Buffer.from([0xff]),/格式/],
    [undefined,/空响应/],
  ]
})){
  test(protocol+' 未完成和畸形响应不落译文，保留上游状态且停派后续请求',async t=>{
    const api=await setup(t,({res,index})=>{
      const [body]=cases[index%cases.length];
      if(body===undefined)res.writeHead(204);
      res.end(Buffer.isBuffer(body)?body:JSON.stringify(body));
    },{protocol});
    for(const [body,reason] of cases){
      const events=await api.stream(singles);
      assert.equal(events.find(e=>e.type==='http').status,body===undefined?204:200);
      const finish=events.find(e=>e.type==='finish');
      assert.match(finish.error,reason);
      assert.equal(finish.status,502);
      assert.deepEqual(finish.results,[{id:0,error:finish.error}]);
      assert.deepEqual(events.at(-1).result,{completed:0,failed:1,skipped:1});
    }
    assert.equal(api.calls.length,cases.length);
  });
}

test('Responses 只取最终消息正文，不混入推理和工具输出',async t=>{
  const api=await setup(t,({res})=>res.end(JSON.stringify({status:'completed',output:[
    {type:'reasoning',content:[{type:'reasoning_text',text:'过程'}]},
    {type:'function_call',content:[{text:'工具输出'}]},
    message('米拉'),message('在这里')
  ]})),{protocol:'responses'});
  const events=await api.stream({...singles,items:items.slice(0,1)});
  assert.deepEqual(events.find(e=>e.type==='finish').results,[{id:0,translation:'米拉在这里'}]);
});

test('商源未回响应时超时，日志区分网关超时与上游 HTTP 状态',async t=>{
  const api=await setup(t,()=>{},{timeoutMs:250});
  const events=await api.stream({...job,concurrency:1});
  assert.equal(events.find(e=>e.type==='request').request.timeoutMs,250);
  assert.equal(events.some(e=>e.type==='http'),false);
  const finish=events.find(e=>e.type==='finish');
  assert.equal(finish.status,504);
  assert.match(finish.error,/超时/);
  assert.deepEqual(events.at(-1).result,{completed:0,failed:2,skipped:4});
});

test('首个请求等待期间即可读取日志，关闭流中止商源且不派发后续批次',{timeout:6000},async t=>{
  const started=Promise.withResolvers(),closed=Promise.withResolvers();
  const api=await setup(t,({res})=>{
    res.once('close',()=>closed.resolve());
    started.resolve();
  },{timeoutMs:12000});
  const abort=new AbortController();
  const response=await api.post({...job,concurrency:1},abort.signal);
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let raw='';
  while(!raw.includes('"type":"request"')){
    const {value,done}=await reader.read();
    assert.equal(done,false);
    raw+=decoder.decode(value,{stream:true});
  }
  await started.promise;
  assert.doesNotMatch(raw,/"type":"finish"/);
  abort.abort();
  await closed.promise;
  assert.equal(api.calls.length,1);
});

test('无效提示词在打开流之前被拒绝，默认可省略提示词和日志',async t=>{
  const api=await setup(t,({send})=>send('米拉'));
  const rejected=await api.post({...job,prompts:{translate:' '}});
  assert.equal(rejected.status,400);
  assert.match((await rejected.json()).error,/提示词/);
  assert.equal(api.calls.length,0);
  const events=await api.stream({items:items.slice(0,1),batchSize:1,concurrency:1,trace:undefined});
  assert.equal(events.some(e=>['request','http'].includes(e.type)),false);
  assert.equal(api.calls[0].body.messages[0].content,prompts.system());
  assert.deepEqual(events.at(-1).result,{completed:1,failed:0,skipped:0});
});
