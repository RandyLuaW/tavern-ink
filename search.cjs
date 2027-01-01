'use strict';
const {spawn}=require('node:child_process');
const {join}=require('node:path');
const {fail,validLink}=require('./gateway.cjs');

function browserQuery(raw,index){
  const query=raw.replace(/\s+/g,' ').trim();
  if(!query||query.length>240)fail((index==null?'':'第 '+(index+1)+' 项：')+'请将检索词和背景合计控制在 240 个字符内。');
  return query;
}

// One isolated browser worker per confirmed research job. It sees only public queries.
function browserSearch(signal,{start=()=>spawn('python',['-X','utf8','-u',join(__dirname,'browser_search.py')],{
  windowsHide:true,stdio:['pipe','pipe','ignore']
}),timeoutMs=35000}={}){
  let proc,waiting,buf='',ended=false;
  function finish(error,result){
    if(!waiting)return;
    const {timer,resolve,reject}=waiting;
    waiting=null;
    clearTimeout(timer);
    if(error)reject(Error(error));else resolve(result);
  }
  function close(){
    if(ended)return;
    ended=true;
    signal.removeEventListener('abort',close);
    finish('任务已停止。');
    if(proc){
      proc.stdin.end();
      const timer=setTimeout(()=>proc.kill(),4000);
      timer.unref();
      proc.once('exit',()=>clearTimeout(timer));
    }
  }
  function boot(){
    proc=start();
    const broken=()=>{
      finish('浏览器搜索未能启动或意外退出，请检查本机 Python、Playwright 和 Edge。');
      close();
    };
    proc.on('error',broken);
    proc.stdin.on('error',broken);
    proc.once('close',broken);
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data',chunk=>{
      buf+=chunk;
      if(buf.length>1024*1024)return broken();
      const n=buf.indexOf('\n');
      if(n<0)return;
      let response;
      try{response=JSON.parse(buf.slice(0,n))}catch{return broken()}
      buf=buf.slice(n+1);
      if(!Array.isArray(response?.results)){
        return finish(typeof response?.error==='string'?response.error.slice(0,160):'浏览器搜索没有返回有效结果。');
      }
      const urls=new Set(),out=[];
      for(const item of response.results){
        if(!validLink(item?.url)||urls.has(item.url)||item.url.length>1500)continue;
        urls.add(item.url);
        out.push({url:item.url,title:String(item.title||item.url).slice(0,160),snippet:String(item.snippet||'').slice(0,450)});
        if(out.length>=9)break;
      }
      finish(null,out);
    });
  }
  signal.addEventListener('abort',close,{once:true});
  async function search(raw,source){
    signal.throwIfAborted();
    if(ended||waiting)fail('请重新开始查证。');
    const query=browserQuery(raw);
    try{
      if(!proc)boot();
      return await new Promise((resolve,reject)=>{
        waiting={resolve,reject,timer:setTimeout(()=>{finish('浏览器搜索超时，请稍后重试。');close()},timeoutMs)};
        proc.stdin.write(JSON.stringify({query,source})+'\n');
      });
    }catch(e){fail(e.code?'本机搜索服务暂不可用。':e.message)}
  }
  return {search,close};
}
module.exports={browserSearch,browserQuery};
