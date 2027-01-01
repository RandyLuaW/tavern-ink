'use strict';

const http = require('node:http');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { spawn } = require('node:child_process');

const HOST = '127.0.0.1';
const PORT = 17642;
const { createProviders } = require('./providers.cjs');
const { invoke, decode, wiki, fail, PublicError } = require('./gateway.cjs');
const { browserSearch } = require('./search.cjs');
const { runGlossary } = require('./glossary.cjs');
const { runBatch } = require('./batch.cjs');
const prompts = require('./prompts.js');
const assets = new Map([
  ...['profiles.js','terms.js','cards.js','projects.js','history.js','reuse.js','book.js','aliases.js','review.js','quality.js','prompts.js','tools.js','trace.js'].map(x=>['/'+x,[x,'text/javascript']]),
  ...['profiles.css','terms.css','history.css','projects.css','quality.css','tools.css','trace.css'].map(x=>['/'+x,[x,'text/css']]),
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/core.js', ['core.js', 'text/javascript']],
  ['/app.js', ['app.js', 'text/javascript']],
]);

function reply(res, status, error) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(typeof error === 'string' ? { error } : error));
}

function modelEndpoint(raw) {
  if (typeof raw !== 'string' || !URL.canParse(raw)) return;
  const url = new URL(raw);
  const local = ['localhost', HOST, '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return;
  if (url.username || url.password || url.hash || !/\/chat\/completions\/?$/.test(url.pathname)) return;
  return url;
}

async function processApi(route,req,res,store,timeoutMs) {
  const controller=new AbortController();
  const signal=controller.signal;
  res.once('close',()=>controller.abort());
  const event=data=>{ if(!signal.aborted)res.write(JSON.stringify(data)+'\n'); };
  const cap=['/glossary','/translate/batch'].includes(route)?32:1;
  try {
    let data;
    try {data=await decode(req.iterator({destroyOnReturn:false}),cap*1024*1024)}
    catch(e){req.resume();fail(e instanceof RangeError?'请求超过 '+cap+' MiB。':'请提供有效 JSON。',e instanceof RangeError?413:400)}
    if(!data||typeof data!=='object')fail('请求参数缺失。');
    async function config(method,arg){
      try{return await store[method](arg)}
      catch(e){fail(e.code||!(e.message||'').match(/[\u4e00-\u9fa5]/)?'无法处理商源设置，请检查输入。':e.message)}
    }
    if(route.startsWith('/profiles/'))return reply(res,200,await config(route==='/profiles/read'?'get':route.slice(10),data));
    if(data.prompts!==undefined && (!data.prompts||typeof data.prompts!=='object'||Array.isArray(data.prompts)||
      Object.entries(data.prompts).some(([k,v])=>!Object.hasOwn(prompts.defaults,k)||!prompts.valid(v))))
      fail('工具提示词无效，请检查名称和长度。每项需填写 1 至 '+prompts.limit+' 字符。');
    const trace=batchId=>data.trace===true?{
      onRequest:request=>event({type:'request',batchId,request}),
      onStatus:status=>event({type:'http',batchId,status})
    }:{};
    async function resolve(task){
      const p=await config('resolve',task);
      if(data.routeId!==p.id||data.routeModel!==p.model||data.routeEndpoint!==new URL(p.endpoint).origin)fail('商源发生变化，请刷新配置后重新确认。',409);
      return p;
    }
    if(route==='/translate/batch'){
      const profile=await resolve('translate');
      const {items,batchSize,concurrency}=data;
      // Each task opens one response stream, even when several upstream
      // requests run in parallel. Preflight errors retain their HTTP status.
      const emit=message=>{
        if(signal.aborted)return;
        if(!res.headersSent)res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8'});
        event(message);
      };
      const result=await runBatch({items,profile,batchSize,concurrency,prompt:data.prompts?.translate,signal,emit,
        call:(system,input,id)=>invoke(profile,system,input,{signal,timeoutMs,...trace(id)})});
      emit({result});
      return res.end();
    }
    if(route==='/glossary'){
      if(!['analysis','research','refine','proofread','aliases'].includes(data.task))fail('未知术语任务。');
      const profile=await resolve(['proofread','aliases'].includes(data.task)?'refine':data.task);
      res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8'});
      const browser=browserSearch(signal);
      try{
      const result=await runGlossary(data,{profile,signal,
        call:(system,input,web=false)=>invoke(profile,system,input,{signal,timeoutMs,web,...trace(0)}),
        search:data.mode==='wiki'?q=>wiki(q,signal):browser.search,progress:progress=>event({progress})});
      event({result});
      }finally{browser.close()}
      return res.end();
    }
    const {text,terms='',key='',model,endpoint}=data;
    if(typeof text!=='string'||!text.trim()||typeof terms!=='string')fail('请检查正文与术语表。');
    let p;
    if (data.routeId) p=await resolve('translate');
    else {
      if(!modelEndpoint(endpoint)||typeof model!=='string'||!model.trim()||typeof key!=='string'||/[^\x20-\x7e]/.test(key))fail('请检查模型与完整接口地址。');
      p={endpoint,key,model,protocol:'chat',effort:'auto'};
    }
    const translation=await invoke(p,prompts.build('translate',data.prompts),JSON.stringify({terms,text}),{signal,timeoutMs});
    return reply(res,200,{translation});
  }catch(e){
    if(signal.aborted)return;
    const error=e instanceof PublicError?e.message:'任务处理失败，原稿未改变。';
    if(res.headersSent){event({error});res.end()}
    else reply(res,e.status||500,error);
  }
}

function createServer({ timeoutMs, store = createProviders() } = {}) {
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const host = HOST + ':' + req.socket.localPort;
    if (req.headers.host !== host) return reply(res, 403, '请使用本机启动窗口内的地址。');
    const route = req.url.split('?')[0];
    if (['/translate','/translate/batch','/glossary','/profiles/read','/profiles/save','/profiles/models','/profiles/test'].includes(route)) {
      if (req.method !== 'POST') return reply(res, 405, '翻译接口仅接受 POST。');
      if (req.headers.origin !== 'http://' + host) return reply(res, 403, '请从本机工作台发起翻译。');
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return reply(res, 415, '翻译接口仅接受 application/json。');
      }
      return processApi(route, req, res, store, timeoutMs);
    }
    if (req.method !== 'GET' || !assets.has(route)) return reply(res, 404, '找不到资源。');
    const [file, mime] = assets.get(route);
    try {
      const contents = await readFile(join(__dirname, file));
      res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
      res.end(contents);
    } catch {
      reply(res, 500, '界面文件读取失败，请检查安装目录。');
    }
  });
}

module.exports = { createServer };
if (require.main === module) {
  const server = createServer();
  const home = 'http://' + HOST + ':' + PORT + '/';
  server.on('error', err => {
    console.error(err.code === 'EADDRINUSE' ? '端口 17642 已占用，请检查工作台是否已启动。' : '本机工作台启动失败。');
    process.exitCode = 1;
  });
  server.listen(PORT, HOST, () => {
    console.log('工作台已启动 ' + home + '\n关闭此窗口或按 Ctrl+C 可停止服务。');
    if (process.argv.includes('--open')) {
      const opener = spawn('explorer.exe', [home], { stdio: 'ignore', windowsHide: true });
      opener.on('error', () => console.error('请手动打开上方网址。'));
      opener.unref();
    }
  });
}




