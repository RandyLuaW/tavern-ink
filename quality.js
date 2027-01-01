'use strict';
const Quality=(()=>{
  const add=(parent,tag,text='',cls='')=>{
    const el=document.createElement(tag);
    el.textContent=text;el.className=cls;parent.append(el);return el;
  };
  let book,options,choices=[],proof=[],controller,debounce,findings=[];
  const terms=()=>doc.glossary?.terms||[];
  const active=e=>!e.disabled&&!e.constant;
  const key=x=>JSON.stringify([x.id,x.target]);
  function clean(input,bookInfo=book){
    const book=bookInfo;
    const compat=book.needsFix&&!book.blocked.length&&input?.compat!==false;
    const seen=new Set();
    const byId=new Map(book.entries.filter(active).map(e=>[e.id,e.keys]));
    function sanitize(items){
      const saved=[];
      if(book.blocked.length||!Array.isArray(items))return saved;
      for(const x of items){
        const keys=byId.get(x?.id);
        if(!keys||!keys.includes(x.source)||!InkAliases.eligible(x.source)||!InkAliases.valid(x.target)||
           keys.includes(x.target)||seen.has(key(x)))continue;
        seen.add(key(x));
        saved.push({id:x.id,source:x.source,target:x.target,...(x.model?{model:true}:{})});
      }
      return saved;
    }
    return {compat,selected:sanitize(input?.selected),pending:sanitize(input?.pending)};
  }
  const paused=()=>book.needsFix&&!options.compat;
  const exporting=()=>paused()?[]:options.selected;
  function inherited(d,old,accepted){
    if(!accepted.size||!old?.selected?.length)return [];
    return clean({selected:old.selected},BookCompat.inspect(d.raw,d.png?.alternates)).selected.filter(x=>accepted.has(x.id));
  }
  function mount(){
    clearTimeout(debounce);proof=[];
    book=BookCompat.inspect(doc.raw,doc.png?.alternates);
    options=clean(doc.bookOptions);
    doc.bookOptions=options;
    show('bookCheck',!!(book.entries.length||book.blocked.length||book.issues.length));
    show('exportBook',!$('bookCheck').hidden);
    badge();
    check();
  }
  function badge(){
    const status=book.blocked.length?'格式冲突':book.needsFix?(options.compat?'导出时修复':'保留原格式'):'格式正常';
    const label='世界书 · '+status+' · '+options.selected.length+' 个中文别名'+
      (paused()&&options.selected.length?'（暂停追加）':'')+(options.pending.length?' · '+options.pending.length+' 个候选待选':'');
    set('bookCheck',label);set('exportBook',label);
    $('bookCheck').classList.toggle('attention',!!(book.blocked.length||book.needsFix));
    const alert=book.blocked.length?'世界书字段有冲突，只能保留原格式。'+book.blocked[0]:
      book.needsFix&&!options.compat?'当前保留原格式，部分世界书条目在酒馆中可能无法触发。':
      options.compat?'将转换世界书结构，保留原关键词。点击上方世界书设置可改回原格式。':'';
    const historyNote=doc.png?.historical?'按旧进度对应的角色数据恢复。导出 PNG 会同步酒馆优先读取的版本。':'';
    set('exportAlert',historyNote+alert+(book.embedded?'内嵌世界书保留原名，导入酒馆前请核对同名世界书。':''));
  }
  function check(){
    clearTimeout(debounce);
    if(!doc)return;
    proof=proof.filter(p=>doc.rows[p.index]?.draft===p.draft&&doc.glossary?.summary===p.summary);
    findings=InkReview.scan(doc,terms()).concat(proof.filter(p=>p.message));
    const count=level=>new Set(findings.filter(f=>f.level===level).map(f=>f.index)).size;
    const errors=count('error'),warnings=count('warning'),missing=count('info');
    const label=errors+' 条错误 · '+warnings+' 条提醒 · '+missing+' 条未译';
    set('reviewStats',label);set('exportReview','译后复检　'+label);
    set('checkNote',errors||warnings?label:missing?'尚有 '+missing+' 条未译':'本地复检通过');
    $('reviewCheck').classList.toggle('attention',!!(errors||warnings));
    $('reviewExport').disabled=errors>0;
  }
  function changed(){
    clearTimeout(debounce);
    set('checkNote','正在复检…');
    debounce=setTimeout(check,350);
  }
  function drawReview(){
    check();
    const list=$('reviewRows');list.replaceChildren();
    const levels=['error','warning','info'];
    for(const f of [...findings].sort((a,b)=>levels.indexOf(a.level)-levels.indexOf(b.level))){
      const b=add(list,'button','','finding '+f.level);
      add(b,'strong',(f.draft?'模型建议':({error:'错误',warning:'提醒',info:'未译'})[f.level])+' · '+doc.rows[f.index].title);
      add(b,'span',f.message);
      b.onclick=()=>{
        $('reviewDialog').close();
        row=doc.rows[f.index];clearFilters();
        $('draft').focus();
      };
    }
    if(!findings.length)add(list,'p','未发现需要处理的项目。');
    set('proofStatus',proof.length?'已校对 '+proof.length+' 条，建议 '+proof.filter(p=>p.message).length+' 条':'可选 · 仅确认后发送');
  }
  $('reviewCheck').onclick=()=>{drawReview();$('reviewDialog').showModal()};
  $('reviewExport').onclick=()=>{$('reviewDialog').close();$('export').click()};
  $('exportReview').onclick=()=>{$('output').close();$('reviewCheck').click()};
  $('exportBook').onclick=()=>$('bookCheck').click();
  function filename(){return stem()+'.zh-CN.'+(options.compat||exporting().length?'ST.':'')+(doc.png?'png':'json')}
  function requestOptions(){
    const aliases=Object.create(null);
    for(const x of exporting())(aliases[x.id]??=[]).push(x.target);
    return {compat:options.compat,aliases};
  }
  function transform(){
    const settings=requestOptions();
    if(!settings.compat&&!exporting().length)return raw=>raw;
    return raw=>{
      const dest=BookCompat.inspect(raw);
      const targets=new Map(dest.entries.map(e=>[e.id,e]));
      for(const x of exporting()){
        const e=targets.get(x.id);
        if(!e||!active(e)||!e.keys.includes(x.source))throw Error('PNG 中世界书触发词或启用状态不一致，请单独导出主版本 JSON。');
      }
      return BookCompat.apply(raw,settings);
    };
  }
  function updateCount(){
    const risks=InkAliases.risks(book.entries,choices);
    choices.forEach((x,i)=>{
      if(x.risk===risks[i])return;
      x.risk=risks[i];
      x.note.textContent=x.reason+(x.risk?' · '+x.risk:'');
      x.note.classList.toggle('attention',!!x.risk);
    });
    const selected=choices.filter(x=>x.checked);
    const unique=new Set(selected.map(key));
    const bad=selected.some(x=>!InkAliases.valid(x.target)||x.entry.keys.includes(x.target));
    const off=book.needsFix&&!$('compat').checked;
    const pending=choices.filter(x=>!x.checked&&(x.model||x.edited)&&InkAliases.valid(x.target)).length;
    const caution=new Set(selected.filter(x=>x.risk).map(key)).size;
    show('aliasPanel',!off&&!book.blocked.length);
    if(!book.blocked.length&&book.needsFix)set('compatHint',off?'保留原格式，已选别名留在项目里。重新勾选即可恢复追加。':'仅转换导出副本，可以取消勾选以保留原格式。');
    const message=book.blocked.length?'保留原始世界书结构':bad?'请输入 2–24 字的中文别名，避开已有词和宽泛词。':
      off?'不追加别名 · 保留 '+unique.size+' 个已选别名':
      '将追加 '+unique.size+' 个别名 · '+new Set(selected.map(x=>x.id)).size+' 条世界书'+(caution?' · '+caution+' 个短词或跨条目重复词':'');
    set('aliasCount',message+(pending?' · '+pending+' 个未选候选仅保存，不导出':''));
    $('bookApply').disabled=bad;
    if(off&&bad)set('compatHint','有无效候选，请重新勾选兼容格式并修正或取消选择。');
  }
  function drawChoices(preserve=false){
    const opened=new Set(preserve?choices.filter(x=>x.section?.open).map(x=>x.id):[]);
    const list=$('aliasRows');list.replaceChildren();
    const groups=new Map();
    for(const x of choices){
      if(!groups.has(x.id)){
        const section=add(list,'details');section.open=preserve?opened.has(x.id):groups.size===0;
        add(section,'summary',x.entry.title+' · '+x.entry.keys.length+' 个原词');
        groups.set(x.id,section);
      }
      const line=add(groups.get(x.id),'div','','aliasLine');
      const box=add(line,'input');box.type='checkbox';box.checked=x.checked;box.setAttribute('aria-label','选择 '+x.source);
      add(line,'span',x.source);
      const field=add(line,'input');field.value=x.target;field.placeholder='填写中文别名';
      field.setAttribute('aria-label',x.source+' 的中文别名');
      x.section=groups.get(x.id);x.note=add(line,'small',x.reason);x.risk=null;
      box.onchange=()=>{x.checked=box.checked;updateCount()};
      field.oninput=()=>{x.target=field.value.trim();x.edited=true;x.model=false;x.reason='手工编辑';x.risk=null;box.checked=x.checked=!!x.target;updateCount()};
      x.box=box;
    }
    if(!choices.length)add(list,'p','当前没有符合条件的外文主关键词。');
    updateCount();
  }
  $('bookCheck').onclick=safe(()=>{
    const box=$('bookFindings');box.replaceChildren();
    add(box,'strong',doc.card&&!book.embedded?'当前主版本没有内嵌世界书':(book.embedded?'内嵌':'独立')+'世界书 · '+book.entries.length+' 条 · '+book.entries.reduce((n,e)=>n+e.keys.length,0)+' 个主关键词');
    for(const message of [...book.issues,...book.blocked])add(box,'p',message,'attention');
    $('compat').checked=options.compat;
    show('compatLine',book.needsFix&&!book.blocked.length);
    set('compatHint',book.blocked.length?'存在冲突，已暂停自动转换与追加，请核对原件。':book.needsFix?'仅转换导出副本，可以取消勾选以保留原格式。':'已符合酒馆字段格式。');
    set('aliasStatus','');
    const candidates=InkAliases.suggest(book.entries,terms());
    const mapped=new Map(),saved=new Set(options.selected.map(key));
    const pairs=new Set(),shown=new Set();
    choices=[];
    function push(entry,x,reason){
      const id=entry.id;
      const checked=saved.has(key(x));
      const choice={id,entry,source:x.source,target:x.target,reason,checked,model:!!x.model,edited:reason==='已保存'};
      choices.push(choice);pairs.add(JSON.stringify([id,x.source]));
      if(x.target)shown.add(key(x));
    }
    for(const entry of book.entries.filter(active))mapped.set(entry.id,entry);
    for(const c of candidates)push(mapped.get(c.id),c,c.reason);
    for(const c of [...options.selected,...options.pending])if(!shown.has(key(c)))push(mapped.get(c.id),c,c.model?'模型建议':'已保存');
    for(const [id,e] of mapped)for(const source of e.keys.filter(InkAliases.eligible)){
      if(!pairs.has(JSON.stringify([id,source])))push(e,{id,source,target:''},'待补全');
    }
    drawChoices();$('bookDialog').showModal();
  });
  $('compat').onchange=updateCount;
  for(const id of ['aliasAll','aliasCareful','aliasNone'])$(id).onclick=()=>{
    const eligible=choices.filter(x=>InkAliases.valid(x.target)&&!x.entry.keys.includes(x.target));
    const selected=new Set(eligible.filter(x=>id==='aliasAll'||(id==='aliasCareful'&&!x.risk)));
    if(id!=='aliasNone'&&selected.size){
      const list=[...selected],risky=list.filter(x=>x.risk);
      const count=new Set(list.map(key)).size,groups=new Set(list.map(x=>x.id)).size;
      const examples=[...new Set(risky.map(x=>x.target))].slice(0,6).join('、');
      const msg='将替换当前选择，包含折叠分组在内共 '+groups+' 条世界书、'+count+' 个别名。'+
        (examples?'\n其中 '+new Set(risky.map(key)).size+' 个短词或跨条目重复词可能误触发，例如 '+examples+'。':'');
      if(!confirm(msg+'\n确认选择？'))return;
    }else if(id==='aliasCareful'){
      set('aliasStatus','没有符合条件的候选，已保留原选择。');return;
    }
    for(const x of choices)x.box.checked=x.checked=selected.has(x);
    updateCount();
  };
  $('bookApply').onclick=safe(()=>{
    const previous=filename();
    const next=clean({compat:$('compat').checked,selected:choices.filter(x=>x.checked),
      pending:choices.filter(x=>!x.checked&&(x.model||x.edited))});
    options=doc.bookOptions=next;
    dirty=true;Projects.capture(doc);
    if($('output').open&&$('newFile').value===previous)$('newFile').value=filename();
    badge();$('bookDialog').close();
  });
  async function run(task,items,accept){
    if(controller)return controller.abort();
    const reviewing=task==='proofread';
    const dialog=$(reviewing?'reviewDialog':'bookDialog');
    const button=$(reviewing?'semantic':'aliasModel'),label=button.textContent;
    const status=reviewing?'proofStatus':'aliasStatus';
    if(!items.length)return set(status,reviewing?'暂无可校对的译文。':'没有需要补全的词。');
    const profile=Profiles.route('refine');
    if(!profile)return set(status,'请在商源与路由中设置术语精翻模型。');
    const summary=reviewing?doc.glossary?.summary||'':'';
    const detail=reviewing?'发送 '+items.length+' 条遮罩后的原译文和翻译规范。':'仅发送 '+items.length+' 个尚无候选的原关键词。';
    if(!confirm(describe(profile)+'\n'+profile.endpoint+'\n'+detail+'可能产生多次计费请求，继续吗？'))return;
    controller=new AbortController();
    const controls=Array.from(dialog.querySelectorAll('button:not([data-log]),input')).filter(el=>el!==button&&!el.disabled);
    controls.forEach(el=>el.disabled=true);
    dialog.oncancel=e=>e.preventDefault();
    button.textContent='停止';set(status,'连接中…');
    try{
      const result=await Terms.stream({task,items,summary,...routeMeta(profile)},controller.signal,msg=>set(status,msg));
      controller.signal.throwIfAborted();
      accept(result.items);
    }catch(e){set(status,controller.signal.aborted?'已停止。':e.message)}
    finally{
      controls.forEach(el=>el.disabled=false);
      dialog.oncancel=null;button.textContent=label;controller=null;
      if(!reviewing)updateCount();
    }
  }
  $('semantic').onclick=safe(()=>{
    const items=doc.rows.flatMap((r,index)=>!r.locked&&r.draft&&!Ink.check(r.source,r.draft)?
      [{index,source:Ink.mask(r.source).text,draft:Ink.mask(r.draft).text}]:[]);
    return run('proofread',items,answers=>{
      proof=answers.map(a=>({...a,draft:doc.rows[a.index].draft,summary:doc.glossary?.summary,level:'warning'}));
      drawReview();
    });
  });
  $('aliasModel').onclick=safe(()=>{
    const items=choices.flatMap((x,index)=>x.target?[]:[{index,source:x.source}]);
    return run('aliases',items,answers=>{
      let count=0;
      for(const {index,target} of answers){
        const x=choices[index];
        if(!InkAliases.valid(target)||x.entry.keys.includes(target)||choices.some(t=>t.id===x.id&&t.target===target))continue;
        x.target=target;x.reason='模型建议';x.model=true;count++;
      }
      drawChoices(true);set('aliasStatus','补全 '+count+' 个候选。勾选才会导出，未选项可随设置保存。');
    });
  });
  return {mount,check,changed,filename,transform,inherited,exportSummary(){check();badge()}};
})();
