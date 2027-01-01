'use strict';
const {budget,maxOutput,fail}=require('./gateway.cjs');
const {browserQuery}=require('./search.cjs');
const aliases=require('./aliases.js');
const prompts=require('./prompts.js');
const bytes=Buffer.byteLength;
const safeText=x=>typeof x==='string'?x.trim():'';
function unfence(raw) {
  let text=String(raw).trim();
  if(text.startsWith('```')){
    text=text.slice(3);
    if(text.slice(0,4).toLowerCase()==='json')text=text.slice(4);
    text=text.trimStart();
  }
  if(text.endsWith('```'))text=text.slice(0,-3).trimEnd();
  return text;
}
function unpack(raw) {
  try {
    const obj=JSON.parse(unfence(raw));
    if(obj&&typeof obj==='object')return obj;
  }catch{}
  fail('模型没有返回有效 JSON，请提高输出上限或换用结构化输出能力更好的模型。');
}
function chunk(lines,cap){
  if(cap<256)fail('可用上下文不足，请提高上下文窗口、减小输出预留或缩短自定义提示词。');
  const list=[];
  let buf='',size=0;
  for (const line of lines) {
    if(size+bytes(line)+1>cap && buf){list.push(buf);buf='';size=0}
    if(bytes(line)>cap){
      for(const c of line){
        if(size+bytes(c)>cap){list.push(buf);buf='';size=0}
        buf+=c;size+=bytes(c);
      }
    }else{buf+=(buf?'\n':'')+line;size=bytes(buf)}
  }
  if(buf)list.push(buf);
  return list;
}
function validatedTerm(t) {
  if(!safeText(t?.source)||safeText(t.source).length>300)fail('术语原词为空或超过 300 个字符。');
  return {source:t.source.trim(),target:safeText(t.target),note:safeText(t.note),category:safeText(t.category)||'专名'};
}
// A row is indivisible: splitting a source/draft pair would lose alignment.
// Validate the entire plan before sending the first potentially paid request.
async function indexedSuggestions(data,summary,{profile,call,info,cap,outCap}) {
  const review=data.task==='proofread';
  const force=!review&&data.force===true;
  const system=prompts.build(data.task,data.prompts,force), field=review?'message':'target';
  const label=review?'语义复检':'关键词别名';
  if(!Array.isArray(data.items)||!data.items.length)fail('没有可处理的条目。');
  const make=items=>JSON.stringify({summary,items});
  const available=cap-bytes(system)-bytes(make([]));
  const limit=Math.max(1,Math.min(32,Math.floor(outCap/(review?260:100))));
  const ids=new Set(),batches=[];
  let batch=[],used=0;
  for(const row of data.items){
    const index=row?.index;
    if(!Number.isSafeInteger(index)||index<0||index>=0xffffffff||ids.has(index))fail('条目编号重复或超出有效范围。');
    ids.add(index);
    if(review ? !safeText(row.source)||!safeText(row.draft) : !aliases.eligible(row.source,force))fail(label+'输入不正确，请检查第 '+(index+1)+' 条。');
    const item=review?{index,source:row.source,draft:row.draft}:{index,source:row.source};
    const size=bytes(JSON.stringify(item));
    if(size>available)fail(label+'第 '+(index+1)+' 条与摘要超出模型窗口，请精简摘要、缩短自定义提示词或提高窗口。');
    if(batch.length>=limit||used+size+(batch.length?1:0)>available){
      batches.push(batch);batch=[];used=0;
    }
    used+=size+(batch.length?1:0);
    batch.push(item);
  }
  batches.push(batch);
  const items=[];
  for(const part of batches){
    info(label+' '+(items.length+1)+'–'+(items.length+part.length)+' / '+ids.size);
    const result=unpack(await call(system,make(part))).items;
    if(!Array.isArray(result)||result.length!==part.length)fail(label+'返回条数不符，存在遗漏或多余的条目。');
    const expected=new Set(part.map(item=>item.index)),byId=new Map();
    for(const answer of result){
      if(!expected.delete(answer?.index))fail(label+'返回编号重复或不属于当前批次。');
      if(typeof answer[field]!=='string')fail(label+'返回格式错误，缺少字符串 '+field+'。');
      const value=answer[field].trim();
      byId.set(answer.index,review||aliases.valid(value,force)?value:'');
    }
    for(const {index} of part)items.push({index,[field]:byId.get(index)});
  }
  return {items};
}
async function runGlossary(data,{profile,call,search,signal,progress}) {
  const {task,segments=[],terms=[]}=data;
  const [extract,synth,refine,verify,web]=['extract','synth','refine','verify','web'].map(key=>prompts.build(key,data.prompts));
  const summary=safeText(data.summary);
  const info=msg=>{signal.throwIfAborted();progress(msg)};
  const cap=budget(profile), outCap=maxOutput(profile);
  if(!Array.isArray(segments)||!segments.every(s=>typeof s==='string')||!Array.isArray(terms))fail('输入格式不正确。');
  if(data.force!==undefined&&typeof data.force!=='boolean')fail('强制模式参数无效。');
  if(task==='proofread'||task==='aliases')return indexedSuggestions(data,summary,{profile,call,info,cap,outCap});
  if(task==='analysis'){
    if(!segments.length)fail('没有可分析的文本。');
    const chunks=chunk(segments,Math.min(cap-bytes(extract),Math.max(1500,outCap*3)));
    const all=new Map(); let summaries=[];
    for(const [i,part] of chunks.entries()){
      info('整卡阅读 '+(i+1)+' / '+chunks.length);
      const response=unpack(await call(extract,part));
      if(!safeText(response.summary)||!Array.isArray(response.terms))fail('整卡分析缺少摘要或术语列表。');
      summaries.push(response.summary.trim());
      for(const value of response.terms){
        const t=validatedTerm(value);
        if(!part.toLowerCase().includes(t.source.toLowerCase()))continue;
        const k=t.source.toLowerCase(), old=all.get(k);
        if(!old)all.set(k,t);
        else if(old.target!==t.target)old.note+='　另有候选「'+t.target+'」，需结合全卡复核。';
      }
    }
    for(let round=1;summaries.length>1;round++){
      const batches=chunk(summaries,cap-bytes(synth));
      if(batches.length>=summaries.length||round>8)fail('片段摘要过长，无法汇总，请提高分析模型窗口或缩短自定义提示词。');
      summaries=[];
      for (const [i,b] of batches.entries()){
        info('汇总全卡设定 '+(i+1)+' / '+batches.length);
        const result=unpack(await call(synth,b));
        if(!safeText(result.summary))fail('汇总结果缺少摘要。');
        summaries.push(result.summary.trim());
      }
    }
    return {summary:summaries[0],terms:[...all.values()]};
  }
  if(!terms.length)fail('请先选择术语。');
  const list=terms.map(validatedTerm);
  if(task==='refine'){
    const batch=[],out=[];
    const make=items=>JSON.stringify({summary,items});
    async function flush(){
      if(!batch.length)return;
      info('术语精翻 '+(out.length+1)+'–'+(out.length+batch.length)+' / '+list.length);
      const response=unpack(await call(refine,make(batch)));
      if(!Array.isArray(response.terms)||response.terms.length!==batch.length)fail('模型漏译或增加了术语，请减少勾选数量。');
      for(const {term} of batch){
        const r=response.terms.find(x=>x?.source===term.source);
        if(!safeText(r?.target))fail('术语原词被改动或译名为空，已保留旧稿。');
        out.push({...term,target:r.target.trim(),note:safeText(r.note)||term.note});
      }
      batch.length=0;
    }
    for(const term of list){
      const examples=[];
      for(const s of segments){
        const i=s.toLowerCase().indexOf(term.source.toLowerCase());
        if(i>=0)examples.push(s.slice(Math.max(0,i-120),i+term.source.length+120));
        if(examples.length===2)break;
      }
      const item={term,examples};
      if(batch.length>=Math.max(1,Math.min(16,Math.floor(outCap/220)))||bytes(make([...batch,item]))+bytes(refine)>cap)await flush();
      if(bytes(make([item]))+bytes(refine)>cap)fail('摘要和单条用例超出精翻窗口，请精简摘要、缩短自定义提示词或提高窗口。');
      batch.push(item);
    }
    await flush();
    return {summary,terms:out};
  }
  if(task!=='research')fail('未知术语任务。');
  const world=safeText(data.world);
  if(world.length>240)fail('公开检索背景过长。');
  const browser=data.mode!=='web'&&data.mode!=='wiki';
  const queries=list.map(({source},i)=>{
    const parts=data.mode==='browser'?[source,world]:[world,source];
    const q=parts.filter(Boolean).join(' ');
    return browser?browserQuery(q,i):q;
  });
  const results=[];
  for(const [i,t] of list.entries()){
    info('查证 '+(i+1)+' / '+list.length);
    const query=queries[i];
    let refs=[];
    if(data.mode==='web'){
      if(profile.protocol!=='responses')fail('全网检索需要支持 web_search 的 Responses 商源，或改用公开百科。');
      const webResult=await call(web,JSON.stringify({query}),true);
      refs=webResult.refs.map(r=>({...r,snippet:webResult.text}));
      refs=refs.map((r,i)=>({...r,snippet:i===0?r.snippet:'见首条综合检索结果，按链接核实'}));
    }else refs=await search(query,t.source);
    signal.throwIfAborted();
    if(!refs.length){
      results.push({...t,note:'未找到充分证据，保留原译。',refs:[]});
      continue;
    }
    const input=()=>JSON.stringify({world,source:t.source,results:refs});
    while(browser&&refs.length>1&&bytes(input())+bytes(verify)>cap)refs=refs.slice(0,-1);
    if(bytes(input())+bytes(verify)>cap)fail('检索证据超过核实模型窗口，请增加窗口、降低输出预留或缩短自定义提示词。');
    const checked=unpack(await call(verify,input()));
    const target=safeText(checked.target);
    const citations=target&&Array.isArray(checked.citations)?[...new Set(checked.citations)].filter(n=>Number.isInteger(n)&&n>=1&&n<=refs.length):[];
    const sources=citations.map(n=>({url:refs[n-1].url,title:refs[n-1].title}));
    results.push({...t,target:sources.length?target:t.target,
      note:sources.length?safeText(checked.note)||'请打开来源复核。':'未找到充分证据，保留原译。'+safeText(checked.note),refs:sources});
  }
  return {terms:results};
}
module.exports={runGlossary,chunk};




