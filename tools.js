'use strict';

const InkTools=(()=>{
  const {labels,defaults,limit,valid,build}=InkPrompts;
  const storageKey='tavern-ink.tools.v1';
  const bounds=(x,max)=>Number.isInteger(x)&&x>=1&&x<=max;
  let settings={batchSize:8,concurrency:3,prompts:{}},draft,task,amount;
  const dialog=$('toolDialog'),tabs=[$('speedTab'),$('promptsTab')];
  try{
    const data=JSON.parse(localStorage.getItem(storageKey));
    if(bounds(data?.batchSize,32))settings.batchSize=data.batchSize;
    if(bounds(data?.concurrency,8))settings.concurrency=data.concurrency;
    for(const key in defaults){
      const value=data?.prompts?.[key];
      // Stored edits use the same canonical form as Save: trimmed, non-empty,
      // within limit and actually different from the built-in default.
      if(valid(value)&&value.trim()!==defaults[key])settings.prompts[key]=value.trim();
    }
  }catch{ /* Storage can be unavailable in private windows. */ }

  function selectTab(index){
    tabs.forEach((el,i)=>{
      el.tabIndex=i===index?0:-1;
      el.setAttribute('aria-selected',String(i===index));
      show(el.getAttribute('aria-controls'),i===index);
    });
  }
  tabs.forEach((el,i)=>{
    el.onclick=()=>selectTab(i);
    el.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
      e.preventDefault();
      const n=e.key==='Home'?0:e.key==='End'?1:1-i;
      selectTab(n);tabs[n].focus();
    };
  });
  function limits(prefix){
    return {batchSize:$(prefix+'Size').valueAsNumber,concurrency:$(prefix+'Jobs').valueAsNumber};
  }
  function fill(prefix){
    $(prefix+'Size').value=settings.batchSize;
    $(prefix+'Jobs').value=settings.concurrency;
  }
  function estimate(prefix,count){
    const {batchSize,concurrency}=limits(prefix);
    if(!bounds(batchSize,32)||!bounds(concurrency,8))return '每批 1–32 条，同时发送 1–8 个请求，请填写整数。';
    const min=Math.ceil(count/batchSize);
    return count+' 条正文至少发送 '+min+' 次请求，最多 '+Math.min(concurrency,count)+' 个同时进行。';
  }
  function displayRun(){
    set('promptState',settings.prompts.translate?'使用自定义正文提示词':'使用默认正文提示词');
    set('sendInfo',(amount===1?'发送 1 次正文请求。':estimate('run',amount)+'长文本会自动缩批。本次数值仅用于当前任务。')+
      '发送遮蔽标记后的正文、提示词、翻译规范和术语，可能计费。');
  }
  function confirmRun(count){
    amount=count;
    fill('run');
    show('runLimits',count>1);
    displayRun();
  }
  function runOptions(){
    return {...(amount===1?{batchSize:1,concurrency:1}:limits('run')),prompts:edits('translate')};
  }
  function savedLimits(){
    return {batchSize:settings.batchSize,concurrency:settings.concurrency};
  }
  function edits(name){
    const tasks={analysis:['extract','synth'],research:['web','verify']}[name]||[name];
    return Object.fromEntries(tasks.filter(k=>settings.prompts[k]).map(k=>[k,settings.prompts[k]]));
  }
  function example(){set('speedExample','例如，'+estimate('pref',48))}
  for(const suffix of ['Size','Jobs']){
    $('pref'+suffix).oninput=example;
    $('run'+suffix).oninput=displayRun;
  }
  for(const [key,label] of Object.entries(labels))$('promptTask').add(new Option(label,key));
  $('promptText').maxLength=limit;
  function preview(){
    const value=$('promptText').value;
    draft[task]=value;
    const custom=value.trim()!==defaults[task];
    set('promptCount',value.length+' / '+limit);
    $('promptDefault').disabled=!custom;
    $('promptTask').selectedOptions[0].textContent=labels[task]+(custom?' · 自定义':'');
    set('promptPreview',build(task,{[task]:value.trim()},task==='translate'&&$('previewMode').value==='batch'));
  }
  function pick(key){
    task=key;
    $('promptTask').value=key;
    $('promptText').value=draft[key];
    set('promptLabel',labels[key]+'要求');
    show('previewMode',key==='translate');
    preview();
  }
  function open(at){
    draft={...defaults,...settings.prompts};
    for(const option of $('promptTask').options)
      option.textContent=labels[option.value]+(settings.prompts[option.value]?' · 自定义':'');
    // Opening from a single-entry confirmation previews the plain-text protocol
    // that run will actually use; batch runs and the header entry default to batch.
    $('previewMode').value=at===1&&amount===1?'single':'batch';
    fill('pref');example();pick('translate');selectTab(at);
    $('promptDetails').open=false;
    set('toolsNote','保存在本浏览器，对所有项目生效。');
    dialog.showModal();tabs[at].focus();
  }
  $('promptText').oninput=preview;
  $('previewMode').onchange=preview;
  $('promptTask').onchange=e=>pick(e.target.value);
  $('promptDefault').onclick=()=>{$('promptText').value=defaults[task];preview()};
  $('toolSettings').onclick=()=>open(0);
  $('editPrompt').onclick=()=>open(1);
  $('toolForm').noValidate=true;
  $('toolForm').onsubmit=e=>{
    e.preventDefault();
    const {batchSize,concurrency}=limits('pref'),prompts={};
    if(!bounds(batchSize,32)||!bounds(concurrency,8)){
      selectTab(0);$('toolForm').reportValidity();return;
    }
    for(const [k,raw] of Object.entries(draft)){
      if(!valid(raw)){
        selectTab(1);pick(k);$('promptText').focus();
        const empty=typeof raw!=='string'||!raw.trim();
        return set('toolsNote',empty?labels[k]+'要求不能为空。':labels[k]+'要求不能超过 '+limit+' 字符。');
      }
      if(raw.trim()!==defaults[k])prompts[k]=raw.trim();
    }
    settings={batchSize,concurrency,prompts};
    let saved=true;
    try{localStorage.setItem(storageKey,JSON.stringify(settings))}catch{saved=false}
    dialog.close();
    if($('config').open)displayRun();
    tell(saved?'翻译设置已保存。':'浏览器存储不可用，设置仅本页有效。');
  };
  for(const button of document.querySelectorAll('[data-log]'))button.onclick=InkTrace.open;

  // Read newline-delimited events as they arrive. A broken stream never
  // represents success, even when several valid results preceded it.
  async function stream(path,data,signal,receive){
    const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...data,trace:true}),signal});
    if(!res.ok)throw Error((await res.json()).error||'本机请求失败，HTTP '+res.status);
    let buf='';
    for await(const chunk of res.body.pipeThrough(new TextDecoderStream())){
      buf+=chunk;
      const lines=buf.split('\n');buf=lines.pop();
      for(const line of lines){
        signal.throwIfAborted();
        const event=JSON.parse(line);
        if(event.result)return event.result;
        if(!event.type&&event.error)throw Error(event.error);
        receive(event);
      }
    }
    throw Error('连接意外中断，请检查本机服务和运行日志。');
  }
  return {confirmRun,runOptions,savedLimits,edits,stream};
})();
