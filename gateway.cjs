'use strict';
class PublicError extends Error {
  constructor(message,status=400) {super(message);this.status=status}
}
const fail = (msg,status)=>{throw new PublicError(msg,status)};
async function decode(stream,max=4*1024*1024) {
  const chunks=[]; let size=0;
  for await (const b of stream) {
    size+=b.length;
    if (size>max) throw new RangeError();
    chunks.push(b);
  }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
}
function headers(profile) {
  const h={'Content-Type':'application/json'};
  if(profile.key) h.Authorization='Bearer '+profile.key;
  return h;
}
// 留空表示由渠道自动决定（不向上游传限制，也不套用任何固定默认值）。
const limit = value => Number.isInteger(value) && value > 0 ? value : 0;
const maxOutput = p => limit(p?.output) || Infinity;
const budget = p => {
  const context = limit(p?.context);
  return context ? context - limit(p?.output) - 128 : Infinity;
};
function request(p,system,input,web=false) {
  if(Buffer.byteLength(system)+Buffer.byteLength(input)>budget(p)) fail('超出上下文预算。请提高窗口、减小输出预留或缩短正文、术语或自定义提示词。');
  const output=limit(p.output);
  const messages=[{role:'system',content:system},{role:'user',content:input}];
  const body={model:p.model,stream:false};
  if(p.protocol==='responses') {
    body.input=messages;
    body.store=false;
    if(output) body.max_output_tokens=output;
    if(p.effort!=='auto') body.reasoning={effort:p.effort};
    if(web) Object.assign(body,{tools:[{type:'web_search'}],tool_choice:'required'});
  } else {
    body.messages=messages;
    if(p.effort!=='auto') body.reasoning_effort=p.effort;
    if(output) {
      if(p.effort!=='auto'||/^(?:gpt-5|o[134])/.test(p.model)) body.max_completion_tokens=output;
      else body.max_tokens=output;
    }
  }
  return body;
}

// HTTP success can still carry a cancelled job or a partial assistant message.
// Some compatible providers omit completion metadata, so check it when present.
function readOutput(json) {
  const malformed=()=>fail('模型响应格式不正确，请核对接口协议。',502);
  const incomplete=()=>fail('模型未完成请求，已忽略不完整的内容。请检查商源或输入。',502);
  if(!json||typeof json!=='object'||Array.isArray(json))malformed();
  const choice=json.choices?.[0];
  const reason=json.incomplete_details?.reason;
  if(reason==='content_filter'||choice?.finish_reason==='content_filter')
    fail('模型的内容过滤器阻止了输出，请检查输入。',502);
  if(choice?.finish_reason==='length'||(json.status==='incomplete'&&(!reason||reason==='max_output_tokens')))
    fail('输出被截断，请提高输出上限或减小单次输入。',502);
  if(json.error||(json.status!=null&&json.status!=='completed')||
     (choice?.finish_reason!=null&&choice.finish_reason!=='stop')||
     choice?.message?.tool_calls?.length||choice?.message?.function_call||choice?.message?.refusal)incomplete();

  const parts=[];
  if(json.output!=null&&!Array.isArray(json.output))malformed();
  for(const item of json.output||[]){
    if(!item||typeof item!=='object')malformed();
    if(item.type&&item.type!=='message')continue;
    if(item.status!=null&&item.status!=='completed')incomplete();
    if(!Array.isArray(item.content))malformed();
    for(const part of item.content){
      if(!part||typeof part!=='object')malformed();
      if(part.type==='refusal')incomplete();
      if(part.type&&part.type!=='output_text')continue;
      if(typeof part.text!=='string')malformed();
      parts.push(part);
    }
  }
  const text=choice?.message?.content??(parts.length?parts.map(x=>x.text).join(''):json.output_text);
  if(typeof text!=='string'||!text.trim())fail('未获得有效译文或模型文本，请核对接口协议。',502);
  return {text,parts};
}

async function invoke(p,system,input,{signal,timeoutMs=180000,web=false,onRequest,onStatus}={}) {
  const body=request(p,system,input,web);
  const timer=AbortSignal.timeout(timeoutMs);
  try {
    signal?.throwIfAborted();
    if(onRequest){
      const url=new URL(p.endpoint);
      // Never pass the profile or HTTP headers to the UI.
      onRequest({method:'POST',url:url.origin+url.pathname,body,timeoutMs});
    }
    const res=await fetch(p.endpoint,{method:'POST',body:JSON.stringify(body),headers:headers(p),redirect:'manual',
      signal:signal?AbortSignal.any([timer,signal]):timer});
    onStatus?.(res.status);
    if(!res.ok) {
      await res.body?.cancel();
      const s=res.status;
      if(s>=300&&s<400) fail('已拒绝接口重定向，请使用最终地址。',502);
      if([401,403].includes(s)) fail('请检查商源密钥与模型权限。',502);
      if(s===429) fail('商源限流或额度不足，请稍后重试。',429);
      fail('商源返回 HTTP '+s+'。请检查协议、模型、输出上限及思考深度。'+(web?'联网模式需要 Responses web_search 支持，可改用公开百科。':''),502);
    }
    if(!res.body)fail('商源返回空响应，请核对接口协议与模型。',502);
    const json=await decode(res.body,12*1024*1024);
    const {text,parts}=readOutput(json);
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

