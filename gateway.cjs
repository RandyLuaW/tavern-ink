'use strict';
const {
  PublicError, decode, fail, headers, request, parseResponse, resolveTimeoutMs,
  budget, maxOutput,
} = require('./protocols.cjs');
const { sendJson } = require('./transport.cjs');

async function invoke(p,system,input,{signal,timeoutMs,web=false,onRequest,onStatus}={}) {
  const limitMs=resolveTimeoutMs(p,timeoutMs);
  const body=request(p,system,input,web);
  const timer=AbortSignal.timeout(limitMs);
  try {
    signal?.throwIfAborted();
    if(onRequest){
      const url=new URL(p.endpoint);
      // Never pass the profile or HTTP headers to the UI.
      onRequest({method:'POST',url:url.origin+url.pathname,body,timeoutMs:limitMs});
    }
    const res=await sendJson(p.endpoint,{body:JSON.stringify(body),headers:headers(p),
      signal:signal?AbortSignal.any([timer,signal]):timer});
    onStatus?.(res.status);
    if(!res.ok) {
      res.dispose();
      const s=res.status;
      if(s>=300&&s<400) fail('已拒绝接口重定向，请使用最终地址。',502);
      if([401,403].includes(s)) fail('请检查商源密钥与模型权限。',502);
      if(s===429) fail('商源限流或额度不足，请稍后重试。',429);
      fail('商源返回 HTTP '+s+'。请检查协议、模型、输出上限及思考深度。'+(web?'联网模式需要 Responses web_search 支持，可改用公开百科。':''),502);
    }
    if(!res.stream)fail('商源返回空响应，请核对接口协议与模型。',502);
    const json=await decode(res.stream,12*1024*1024);
    const {text,parts}=parseResponse(p.protocol,json);
    if(!web)return text;
    const refs=parts.flatMap(x=>x.annotations||[]).filter(x=>x?.type==='url_citation'&&validLink(x.url));
    if(!refs.length||!json.output?.some(x=>x.type==='web_search_call'&&x.status==='completed')) fail('该模型没有返回有效的网络检索记录和引用。请切换联网模型或使用公开百科。',502);
    return {text,refs:refs.slice(0,8).map(x=>({url:x.url,title:String(x.title||x.url).slice(0,200)}))};
  } catch(e) {
    if(e instanceof PublicError)throw e;
    if(timer.aborted)fail('模型响应超时，请调低思考深度或换用其他模型。',504);
    if(signal?.aborted)fail('已停止。');
    if(e instanceof RangeError||e instanceof SyntaxError||e.code==='ERR_ENCODING_INVALID_ENCODED_DATA')fail('模型返回数据过大或格式不正确。',502);
    fail('无法连接商源，请检查接口地址和网络。',502);
  }
}
function validLink(s){
  if(typeof s!=='string'||!URL.canParse(s))return false;
  const u=new URL(s);
  return u.protocol==='https:'&&!u.username&&!u.password;
}
async function wiki(query,signal) {
  const requests=['zh.wikipedia.org','en.wikipedia.org','zh.moegirl.org.cn'].map(async host=>{
    const url=new URL('https://'+host+(host.includes('moegirl')?'/api.php':'/w/api.php'));
    url.search=new URLSearchParams({action:'query',format:'json',list:'search',srsearch:query,srlimit:'4',srprop:'snippet',utf8:'1'});
    const res=await fetch(url,{headers:{'User-Agent':'TavernInk/0.2 (local translation reference lookup)'},redirect:'error',
      signal:AbortSignal.any([signal,AbortSignal.timeout(14000)])});
    if(!res.ok)throw Error();
    const body=await decode(res.body);
    if(!Array.isArray(body.query?.search))throw Error();
    return body.query.search.map(r=>({
      title:r.title,url:'https://'+host+'/?curid='+Number(r.pageid),
      snippet:String(r.snippet||'').replace(/<[^>]+>/g,'').slice(0,550)
    }));
  });
  const results=await Promise.allSettled(requests);
  if(results.every(x=>x.status==='rejected'))fail('公开百科无法访问。请检查网络或切换到联网模型。');
  return results.flatMap(x=>x.value||[]);
}
module.exports={decode,invoke,wiki,budget,maxOutput,request,fail,PublicError,validLink};
