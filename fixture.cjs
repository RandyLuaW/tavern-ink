'use strict';
// Offline fixture for CLI and browser tests. Temporary storage, no credentials.
const http=require('node:http'), fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createServer}=require('./server.cjs');
const {createProviders}=require('./providers.cjs');
async function fixture({delayMs=0}={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ink-e2e-'));
  const calls=[];
  const stats={requests:0,active:0,peak:0};
  const mock=http.createServer(async(req,res)=>{
    let raw='';
    req.setEncoding('utf8');
    for await(const chunk of req)raw+=chunk;
    if(req.url==='/v1/models')return res.end(JSON.stringify({data:['reader','translator','editor','search']}));
    const body=JSON.parse(raw);
    calls.push(body);
    stats.requests++;
    stats.active++;
    stats.peak=Math.max(stats.peak,stats.active);
    let timer;
    res.once('close',()=>{clearTimeout(timer);stats.active--});
    const send=x=>{
      const write=()=>res.end(JSON.stringify(x));
      if(delayMs>0)timer=setTimeout(write,delayMs);
      else write();
    };
    const [sys,user]=body.messages||body.input;
    const term={source:'Mira',target:'米拉',category:'人物',note:'音译'};
    let value;
    if(body.tools)return send({output:[{type:'web_search_call',status:'completed'},
      {type:'message',content:[{type:'output_text',text:'译名为米拉',annotations:[{type:'url_citation',url:'https://example.org/Mira',title:'模拟来源'}]}]}]});
    let input;
    try{input=JSON.parse(user.content)}catch{/* Glossary analysis accepts plain text. */}
    const translate=text=>text.replace('Mira','米拉');
    // Translation instructions are editable. Identify batches by shape, not by prompt.
    if(Array.isArray(input?.items)&&input.items.length&&input.items.every(x=>
      Number.isInteger(x?.id)&&typeof x.text==='string'&&typeof x.terms==='string')){
      value={items:input.items.map(({id,text})=>({id,translation:translate(text)})).reverse()};
    }
    else if(typeof input?.text==='string'&&typeof input.terms==='string')value=translate(input.text);
    else if(sys.content.includes('中文语义校对员'))value={items:input.items.map(({index,source,draft})=>({index,message:source===draft?'请检查是否漏译。':''}))};
    else if(sys.content.includes('世界书关键词编辑'))value={items:input.items.map(({index,source})=>({index,target:source==='Rivergate'?'河门镇':''}))};
    else if(sys.content.includes('本地化主编'))value={summary:'河门镇的旅店',terms:[term]};
    else if(sys.content.includes('本地化终审'))value={terms:[{...term,note:'结合语境采用米拉'}]};
    else if(sys.content.includes('检索摘要'))value={target:'米拉',note:'参考模拟来源',citations:[1]};
    else if(sys.content.includes('综合各片段'))value={summary:'全卡汇总'};
    else if(typeof input?.text==='string')value=translate(input.text);
    else {res.statusCode=400;return send({error:'Unsupported fixture input'})}
    const content=typeof value==='string'?value:JSON.stringify(value);
    send(body.input?{output_text:content}:{choices:[{message:{content}}]});
  });
  const app=createServer({store:createProviders({dir})});
  const serve=s=>new Promise(ok=>s.listen(0,'127.0.0.1',()=>ok('http://127.0.0.1:'+s.address().port)));
  const endpoint=await serve(mock),origin=await serve(app);
  return {endpoint,origin,calls,stats,async close(){
    for(const s of [mock,app]){s.close();s.closeAllConnections()}
    await fs.rm(dir,{recursive:true,force:true});
  }};
}
module.exports=fixture;
if(require.main===module)fixture().then(f=>{
  console.log(f.origin,f.endpoint);
  const stop=async()=>{await f.close();process.exit(0)};
  process.once('SIGINT',stop);
  process.stdin.once('data',stop);
  setTimeout(stop,1200000).unref();
});
