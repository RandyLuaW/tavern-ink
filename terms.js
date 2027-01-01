'use strict';
const Terms=(()=>{
  const dlg=$('termDialog');
  const names={analysis:'整卡分析',research:'联网核实',refine:'术语精翻'};
  let model,previous,controller,pending=Promise.resolve(),dbPromise;
  const message=s=>set('tMessage',s);
  const norm=s=>s.trim().toLowerCase();
  function database(){
    if(!dbPromise)dbPromise=new Promise((ok,bad)=>{
      const req=indexedDB.open('tavern-ink',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('glossaries');
      req.onsuccess=()=>ok(req.result);
      req.onerror=()=>bad(req.error);
    });
    return dbPromise;
  }
  async function storage(key,data){
    const db=await database();
    return new Promise((ok,bad)=>{
      const tx=db.transaction('glossaries',data?'readwrite':'readonly');
      const store=tx.objectStore('glossaries');
      const req=data?store.put(data,key):store.get(key);
      tx.oncomplete=()=>ok(req.result);
      tx.onabort=()=>bad(tx.error);
    });
  }
  function clean(input){
    if(!Array.isArray(input?.terms)||typeof input.summary!=='string')throw Error('无法识别术语库。');
    const str=x=>typeof x==='string'?x:'';
    return {summary:input.summary,world:str(input.world),terms:input.terms.map(t=>{
      if(typeof t?.source!=='string')throw Error('原词格式不正确。');
      const refs=(Array.isArray(t.refs)?t.refs:[]).filter(r=>{
        if(typeof r?.url!=='string'||!URL.canParse(r.url))return false;
        const u=new URL(r.url);
        return u.protocol==='https:'&&!u.username&&!u.password;
      }).map(r=>({url:r.url,title:str(r.title)}));
      return {source:t.source,target:str(t.target),note:str(t.note),category:str(t.category),selected:t.selected===true,refs};
    })};
  }
  function badge(){
    set('library','专属术语库'+(model.terms.length?' · '+model.terms.length:''));
    const n=model.terms.filter(t=>t.selected).length;
    set('tCount','已选 '+n+' / '+model.terms.length);
    set('tAll',n&&n===model.terms.length?'取消全选':'全选');
    $('tUndo').disabled=!previous;
  }
  function load(current){
    model={summary:'',world:'',terms:[]};previous=null;
    $('library').disabled=true;
    badge();message('');
    $('tRows').replaceChildren();set('tSource','');
    $('tPreview').open=false;
    pending=(async()=>{
      try{
        const key=current.hash||=await fingerprint(current.raw);
        const data=current.glossary??await storage(key);
        if(current!==doc)return;
        if(data){
          model=clean(data);
          if(!current.glossary&&current.project){current.glossary=structuredClone(model);Projects.capture(current)}
        }
        set('tSave',data?'已恢复本机词库':'按原件独立保存');
      }catch{
        if(current===doc)set('tSave','本机存储不可用，请导出备份');
      }finally{
        if(current===doc){badge();$('library').disabled=!!busy}
      }
    })();
  }
  function persist(){
    badge();
    Quality.changed();
    const current=doc;
    const snapshot=structuredClone(model);
    current.glossary=snapshot;
    set('tSave','保存中…');
    pending=pending.then(async()=>{
      try{
        if(!current.hash)throw Error();
        if(current.project){
          if(!await Projects.capture(current))throw Error();
        }else await storage(current.hash,snapshot);
        if(current===doc)set('tSave','已保存在本机');
      }catch{
        if(current===doc)set('tSave','保存失败，请导出备份');
      }
    });
  }
  function draw(){
    badge();
    $('world').value=model.world;
    $('tSummary').value=model.summary;
    const list=$('tRows');list.replaceChildren();
    if(!model.terms.length)list.textContent='还没有术语。可先分析原稿，或手工添加一组译名。';
    for(const t of model.terms){
      const line=document.createElement('div');line.className='tEntry';
      const add=tag=>line.appendChild(document.createElement(tag));
      const box=add('input');box.type='checkbox';box.checked=!!t.selected;
      box.setAttribute('aria-label','选择 '+t.source);
      box.onchange=()=>{t.selected=box.checked;persist()};
      for(const [k,label] of Object.entries({source:'原词',target:'简体译名',category:'分类',note:'依据与歧义'})){
        const input=add(k==='note'?'textarea':'input');
        input.placeholder=label;input.setAttribute('aria-label',label);
        input.value=t[k]||'';
        input.oninput=()=>{
          if(k==='source'){t.refs=[];line.querySelector('.tLinks')?.remove()}
          t[k]=input.value;
          persist();
        };
      }
      const del=add('button');del.textContent='移除';del.className='bare';
      del.onclick=()=>{previous=structuredClone(model);model.terms.splice(model.terms.indexOf(t),1);draw();persist()};
      if(t.refs?.length){
        const links=add('div');links.className='tLinks';
        for(const r of t.refs){
          const a=document.createElement('a');
          a.target='_blank';a.rel='noopener noreferrer';a.href=r.url;
          a.textContent=(r.title||'查看来源')+' · '+new URL(r.url).hostname;
          links.append(a);
        }
      }
      list.append(line);
    }
  }
  $('library').onclick=safe(async()=>{
    const current=doc;
    await pending;
    if(!doc||current!==doc||busy||dlg.open)return;
    if(local)await Profiles.refresh();
    if(current!==doc||busy||dlg.open)return;
    set('tFileName',doc.file+'　·　'+doc.kind);
    set('tRange','查看分析原文 · '+doc.segments.length+' 个片段，跳过 '+doc.rows.filter(r=>r.locked).length+' 条保护项');
    set('tSource',doc.segments.join('\n\n'));
    for(const task in names)set(task+'Route',describe(Profiles.route(task)));
    draw();dlg.showModal();
  });
  $('tDone').onclick=()=>dlg.close();
  $('tSummary').oninput=e=>{model.summary=e.target.value;persist()};
  $('world').oninput=e=>{model.world=e.target.value;persist()};
  $('tAdd').onclick=()=>{
    model.terms.unshift({source:'',target:'',category:'',note:'',selected:true});
    draw();persist();$('tRows').querySelector('[placeholder="原词"]').focus();
  };
  $('tAll').onclick=()=>{
    const select=model.terms.some(t=>!t.selected);
    for(const t of model.terms)t.selected=select;
    draw();persist();
  };
  $('tUndo').onclick=()=>{
    if(!previous||!confirm('恢复到上次任务、删除或导入前的词库？后续手动修改也将撤销。'))return;
    model=previous;previous=null;draw();persist();message('已撤销');
  };
  $('tExport').onclick=()=>save(JSON.stringify({inkTerms:1,hash:doc.hash,...model},null,2),stem()+'.terms.json');
  $('tImport').onclick=()=>$('tFile').click();
  $('tFile').onchange=safe(async e=>{
    const f=e.target.files[0],current=doc;e.target.value='';
    if(!f)return;
    const data=JSON.parse(await read(f));
    if(doc!==current||controller||!dlg.open)return;
    if(data.inkTerms!==1)throw Error('请选择导出的 .terms.json 词库。');
    const next=clean(data);
    if(!confirm((data.hash!==doc.hash?'此词库来自其他原件。':'')+'用导入的 '+next.terms.length+' 个术语替换当前词库？'))return;
    previous=model;model=next;draw();persist();message('词库已导入。');
  });
  async function stream(data,signal=controller.signal,progress=message){
    const label=names[data.task]||InkPrompts.labels[data.task];
    let id,status;
    function start(stage){
      if(id)InkTrace.end(id,{status});
      id=InkTrace.start({label:stage,model:data.routeModel});
      status=undefined;
    }
    start(label+' · 准备');
    try{
      const result=await InkTools.stream('/glossary',{...data,prompts:InkTools.edits(data.task)},signal,event=>{
        if(event.progress){start(event.progress);progress(event.progress)}
        if(event.type==='request'){
          if(status)start(label+' · 核实');
          InkTrace.request(id,event.request);
        }
        if(event.type==='http'){status=event.status;InkTrace.http?.(id,event.status);}
      });
      InkTrace.end(id,{status});
      return result;
    }catch(err){
      InkTrace.end(id,signal.aborted?{status:'已停止'}:{status,error:err.message});
      throw err;
    }
  }
  function lock(value){
    for(const el of dlg.querySelectorAll('button:not([data-log]),input,textarea,select'))if(el.id!=='tStop')el.disabled=value;
    show('tStop',value);
    if(!value)badge();
  }
  dlg.oncancel=e=>{if(controller)e.preventDefault()};
  $('tStop').onclick=()=>controller?.abort();
  async function run(task){
    const profile=Profiles.route(task);
    if(!profile)return message('请先点完成，再打开「商源与路由」分配模型。');
    const selected=model.terms.filter(t=>t.selected);
    const data={task,...routeMeta(profile)};
    const research=task==='research',analysis=task==='analysis';
    if(!analysis){
      if(!selected.length)return message('请先勾选术语。');
      const keys=selected.map(t=>norm(t.source));
      if(keys.includes('')||new Set(keys).size!==keys.length)return message('所选原词有空值或重复，请先修改。');
      data.terms=selected.map(({source,target,category,note})=>({source,target,category,note}));
    }
    if(!research)data.segments=doc.segments;
    if(task==='refine')data.summary=model.summary;
    if(research){
      data.world=model.world.trim();data.mode='browser';
    }
    const explain=analysis?'发送上方可预览的全部文本，长卡分段后汇总。仅补充新词，保留已有译名和非空规范。':
      research?'用浏览器搜索公开背景和 '+selected.length+' 个原词，再由模型核实。仅有引文时更新译名。':
      '发送翻译规范、'+selected.length+' 个选中词和各自的原文用例。精翻会替换所选译名和说明。';
    if(!confirm(names[task]+' ｜ '+describe(profile)+'\n'+profile.endpoint+'\n\n'+explain+'\n可能产生多次计费请求。继续吗？'))return;
    controller=new AbortController();lock(true);message('正在连接…');
    try{
      const result=await stream(data);
      controller.signal.throwIfAborted();
      const next=structuredClone(model);
      let added=0;
      if(analysis){
        const seen=new Set(next.terms.map(t=>norm(t.source)));
        for(const t of result.terms)if(!seen.has(norm(t.source))){next.terms.push({...t,selected:true});added++}
        if(!next.summary.trim())next.summary=result.summary;
      }else{
        let i=0;
        for(const t of next.terms)if(t.selected){
          const updated=result.terms[i++];
          if(research&&!updated.refs?.length&&t.refs?.length)updated.refs=t.refs;
          Object.assign(t,updated);
        }
      }
      previous=model;model=clean(next);draw();persist();
      message(analysis?'新增 '+added+' 个术语，已有内容保留。':research?'本次有引用 '+result.terms.filter(t=>t.refs.length).length+' / '+selected.length+'，请核对来源。':'已精翻 '+selected.length+' 个术语。');
    }catch(e){message(controller.signal.aborted?'任务已停止，原词库未修改。':e.message)}
    finally{controller=null;lock(false)}
  }
  for(const task in names)$(task).onclick=safe(()=>run(task));
  function forText(text,extra){
    const s=norm(text);
    const matches=model.terms.filter(t=>t.target.trim()&&Ink.termHit(s,t.source));
    return [model.summary.trim(),...matches.map(t=>t.source.trim()+' = '+t.target.trim()),extra.trim()].filter(Boolean).join('\n');
  }
  // The batch confirmation lists exactly which strings may leave the app for search.
  function prepare(items){
    const profile=Profiles.route('research');
    const text=items.map(r=>Ink.mask(r.source).text).join('\n').toLowerCase();
    const hits=model.terms.filter(t=>!t.refs?.length&&Ink.termHit(text,t.source));
    $('verifyFirst').checked=false;
    show('preflight',!!profile&&hits.length>0);
    if(!profile||!hits.length)return;
    const world=model.world.trim(),mode='browser';
    const service='浏览器搜索';
    set('researchInfo',service+' ｜ '+describe(profile)+' ｜ '+profile.endpoint+'。逐词查询，可能额外计费。有引用时更新译名并直接用于翻译。');
    set('researchCount','将公开 '+hits.length+' 个尚无引用的词及背景「'+(world||'未填')+'」 · 展开核对');
    set('researchList',hits.map(t=>t.source).join('、'));
    return async(signal,progress)=>{
      const result=await stream({task:'research',...routeMeta(profile),mode,world,terms:hits.map(({source,target,category,note})=>({source,target,category,note}))},signal,progress);
      signal.throwIfAborted();
      previous=structuredClone(model);
      hits.forEach((t,i)=>Object.assign(t,result.terms[i]));
      model=clean(model);persist();
      message('译前核实完成，有引用 '+result.terms.filter(t=>t.refs.length).length+' / '+hits.length+'。');
    };
  }
  let lookupProfile;
  let selection='';
  $('lookup').onpointerdown=()=>{
    const s=getSelection();
    selection=$('source').contains(s?.anchorNode)&&$('source').contains(s?.focusNode)?s.toString().trim():'';
  };
  $('lookup').onclick=safe(async()=>{
    const current=doc;
    await pending;
    if(current!==doc||busy)return;
    lookupProfile=Profiles.route('research');
    if(!lookupProfile)return $('settings').click();
    $('lookupText').value=selection.length<=200?selection:'';
    selection='';
    $('lookupWorld').value=model.world;
    set('lookupNote','用本机浏览器搜索以上公开信息。由 '+describe(lookupProfile)+' 核对网页摘要，有来源时写入词库。');
    $('lookupDialog').showModal();
    $('lookupText').focus();
  });
  $('lookupForm').onsubmit=safe(async e=>{
    e.preventDefault();
    if(controller){controller.abort();return}
    const source=$('lookupText').value.trim(),world=$('lookupWorld').value.trim();
    if(!source||source.length+world.length>239)return set('lookupNote','请填写原词，原词与背景合计不超过 239 字。');
    const t=model.terms.find(x=>norm(x.source)===norm(source));
    controller=new AbortController();
    set('lookupGo','停止');set('lookupNote','浏览器正在搜索…');
    $('lookupWorld').disabled=$('lookupText').disabled=true;
    try{
      const r=await stream({task:'research',mode:'browser',world,terms:[{source,target:t?.target||''}],...routeMeta(lookupProfile)},controller.signal,s=>set('lookupNote','浏览器搜索与查证中 · '+s));
      controller.signal.throwIfAborted();
      const updated=r.terms[0];
      if(!updated.refs.length)return set('lookupNote',updated.note);
      previous=structuredClone(model);
      const next=clean({...model,world,terms:[{...updated,category:t?.category||'专名',selected:true},...model.terms.filter(x=>x!==t)]});
      model=next;persist();
      $('lookupDialog').close();
      message('已查证「'+source+'」，请核对译名和来源。');
      $('library').click();
    }catch(err){set('lookupNote',controller.signal.aborted?'已停止。':err.message)}
    finally{
      controller=null;set('lookupGo','浏览器搜索');
      $('lookupWorld').disabled=$('lookupText').disabled=false;
    }
  });
  $('lookupDialog').onclose=()=>controller?.abort();
  function restore(data){model=clean(data);previous=null;persist()}
  return {load,forText,prepare,restore,stream,ready:()=>pending};
})();




