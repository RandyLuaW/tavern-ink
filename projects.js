'use strict';
// Keep originals in the browser. Drafts and glossary share a version revision so
// a second tab never silently overwrites a newer translation.
const Projects=(()=>{
  let dbPromise,queue=Promise.resolve(),nextVersion,upgradeId,seq=0;
  const names=['versions','files','memory'];
  function database(){
    if(!dbPromise)dbPromise=new Promise((ok,bad)=>{
      const r=indexedDB.open('tavern-ink-projects',1);
      r.onupgradeneeded=()=>{
        for(const k of names)r.result.createObjectStore(k);
        r.transaction.objectStore('versions').createIndex('digest','digest',{unique:true});
      };
      r.onsuccess=()=>ok(r.result);
      r.onerror=()=>bad(r.error);
    });
    return dbPromise;
  }
  async function transaction(stores,mode,start){
    const db=await database();
    return new Promise((ok,bad)=>{
      const tx=db.transaction(stores,mode);
      const objects=Object.fromEntries(stores.map(k=>[k,tx.objectStore(k)]));
      let result,reason;
      tx.oncomplete=()=>ok(result);
      tx.onabort=()=>bad(Error(reason||'本机项目未能保存，请检查浏览器存储空间。'));
      start(objects,value=>{result=value},why=>{reason=why;tx.abort()});
    });
  }
  const list=()=>transaction(['versions'],'readonly',({versions},done)=>{
    const r=versions.getAll();r.onsuccess=()=>done(r.result.sort((a,b)=>b.updated-a.updated));
  });
  function readVersion(id){
    return transaction(names,'readonly',(tables,done)=>{
      const record={};done(record);
      for(const k of names){const r=tables[k].get(id);r.onsuccess=()=>record[k]=r.result}
    });
  }
  const type=d=>d.card?'card':d.preset?'preset':d.pack?'pack':'book';
  function bindChanges(current,changes){
    for(const [i,value] of changes||[])if(current.rows[i])Object.assign(current.rows[i],value);
  }
  async function restore({versions:v,files:f,memory:m}){
    if(!v||!f||!m)throw Error('该版本已移除，请返回首页。');
    let png=f.buffer?Cards.parse(f.buffer):undefined;
    // Older builds may have saved row indices against chara when CCV3 was uppercase.
    if(png&&v.hash&&await fingerprint(png.raw)!==v.hash){
      let previous;
      for(const alt of png.alternates)if(await fingerprint(alt.raw)===v.hash){previous=alt.raw;break}
      if(previous===undefined)throw Error('未找到与旧进度匹配的 PNG 角色数据，已停止恢复。');
      png=Cards.parse(f.buffer,previous);
    }
    const d={...Ink.parse(png?.raw??f.raw),file:v.file,demo:v.demo,png,project:v,hash:v.hash,glossary:m.glossary,cursor:m.cursor,unbound:[]};
    d.bookOptions=m.bookOptions;
    for(const [index,draft] of m.drafts){
      if(d.rows[index]&&!d.rows[index].locked)d.rows[index].draft=draft;
      else d.unbound.push([index,draft]);
    }
    for(const index of m.failed||[])if(d.rows[index]&&!d.rows[index].locked)
      d.rows[index].error='上次翻译失败，已有内容保留，请重试或手动确认。';
    bindChanges(d,f.changes);
    return d;
  }
  function contents(d){
    return {cursor:doc===d?d.rows.indexOf(row):d.cursor,
      failed:d.rows.flatMap((r,i)=>r.error?[i]:[]),bookOptions:d.bookOptions,
      glossary:d.glossary,drafts:[...(d.unbound||[]),...d.rows.flatMap((r,i)=>r.draft?[[i,r.draft]]:[])]};
  }
  function metadata(d,v){
    const usable=d.rows.filter(r=>!r.locked);
    return {...v,updated:Date.now(),total:usable.length,done:usable.filter(r=>r.draft&&!issue(r)).length,
      termCount:d.glossary?.terms.length||0,revision:v.revision+1};
  }
  function capture(current){
    if(!current?.project)return Promise.resolve(false);
    const ticket=current.ticket=(current.ticket||0)+1;
    if(doc===current){dirty=true;set('savedState','正在保存…')}
    queue=queue.then(async()=>{
      if(current.ticket!==ticket)return;
      try{
        const meta=metadata(current,current.project),memory=contents(current);
        await transaction(['versions','memory'],'readwrite',({versions,memory:records},done,abort)=>{
          const r=versions.get(meta.id);
          r.onsuccess=()=>{
            if(r.result?.revision!==meta.revision-1)return abort('项目已在其他窗口更改，请备份进度后重新打开。');
            versions.put(meta,meta.id);records.put(memory,meta.id);
          };
        });
        current.project=meta;
        if(current===doc&&current.ticket===ticket){dirty=false;set('savedState','已自动保存')}
        return true;
      }catch(e){
        if(current===doc)set('savedState',e.message);
        return false;
      }
    });
    return queue;
  }
  async function flush(){
    await Terms.ready();await queue;
    return leave();
  }
  async function load(id){
    if(!await flush())return;
    const d=await restore(await readVersion(id));
    if(!busy)mount(d);
  }
  async function create(d,files,base,expectedVersion){
    const id=crypto.randomUUID();
    const v=await transaction(names,'readwrite',(tables,done,abort)=>{
      const all=tables.versions.getAll();
      all.onsuccess=()=>{
        const versions=all.result;
        const version=base?latest(versions,base)+1:1;
        if(base&&(versions.find(x=>x.id===base.id)?.revision!==base.revision||version!==expectedVersion))
          return abort('旧版或项目历史已发生变化，请重新导入并比较。');
        if(versions.some(x=>x.digest===d.digest))return abort('该原件已保存，请从历史项目打开。');
        const record=metadata(d,{id,version,family:base?.family||id,from:base?.version,file:d.file,kind:d.kind,
          digest:d.digest,hash:d.hash,revision:0,demo:d.demo});
        tables.versions.add(record,id);tables.files.add(files,id);tables.memory.add(contents(d),id);
        done(record);
      };
    });
    d.project=v;mount(d);
  }
  function latest(versions,base){
    return versions.reduce((n,v)=>v.family===base.family?Math.max(n,v.version):n,base.version);
  }
  function setting(row){
    if(!row||row.locked)return false;
    if(!row.bookId)return ['description','scenario','personality'].includes(row.path.at(-1));
    return [row.title,...row.keys].some(label=>/(?:\b(?:setting|worldbuilding|world lore|worldview|world setting|background lore)\b|世界观|世界觀|背景设定|背景設定|舞台設定|世界设定|世界設定)/iu.test(label));
  }
  function settingsChanged(old,d,plan,references){
    if(!d.card)return false;
    return plan.changed.some(({index,oldIndex})=>setting(d.rows[index])||setting(old.rows[oldIndex]))||
      plan.added.some(i=>setting(d.rows[i]))||plan.removed.some(i=>setting(old.rows[i]))||
      plan.ambiguous.some(i=>{
        const previous=old.rows[references.get(i)];
        return (setting(d.rows[i])||setting(previous))&&d.rows[i].source!==previous?.source;
      });
  }
  function compare(old,d,files,versions){
    if(type(old)!==type(d))throw Error('请选择同类原稿。不同类型请单独新建项目。');
    const references=new Map();
    const plan=Reuse.plan(old,d,Ink,references),changes=[];
    for(const {oldIndex,index} of plan.matches){
      const draft=old.rows[oldIndex].draft;
      d.rows[index].draft=draft;
      changes.push([index,{change:'已复用',inherited:draft}]);
    }
    for(const {oldIndex,index} of plan.changed){
      const r=old.rows[oldIndex];
      changes.push([index,{change:'已改动',previous:{source:r.source,draft:r.draft}}]);
    }
    for(const i of plan.added)changes.push([i,{change:'新增'}]);
    for(const i of plan.ambiguous){
      const r=old.rows[references.get(i)];
      changes.push([i,{change:'需确认',previous:r?{source:r.source,draft:r.draft,failed:!!r.error}:null}]);
    }
    bindChanges(d,changes);
    files.changes=changes;
    const v=old.project;
    const last=latest(versions,v),version=last+1;
    set('compareTitle',v.file+' · v'+v.version+' → '+d.file+' · v'+version);
    const group=$('compareCounts');group.replaceChildren();
    for(const [label,n] of [['沿用译文',plan.matches.length],['原文修改',plan.changed.length],['新增',plan.added.length],['移除',plan.removed.length],['需确认',plan.ambiguous.length]]){
      const box=document.createElement('div'),strong=document.createElement('strong');
      strong.textContent=n;box.append(strong,label);group.append(box);
    }
    const remaining=d.rows.filter(r=>!r.locked&&!r.draft).length;
    const branch=last>v.version?'当前最新为 v'+last+'。本次基于 v'+v.version+' 创建，后续版本的修改不会带入。':'';
    const settingChanged=settingsChanged(old,d,plan,references);
    const preserveFormat=old.bookOptions?.compat===false&&BookCompat.inspect(old.raw,old.png?.alternates).needsFix&&BookCompat.inspect(d.raw,d.png?.alternates).needsFix;
    const warning=plan.ownerConflict?'角色名或作者信息有变化，请确认是同一张卡。已暂停自动沿用译文和词库。':
      settingChanged?'角色或世界观设定有改动，默认不继承旧规范和词库。请复核沿用译文的称呼。':
      !d.card?'请核对是否为同一项目。编号和正文相同的条目可能来自不同作品。':'';
    const formatNote=preserveFormat?'沿用保留原格式的设置，中文别名暂不写入副本。':'';
    set('compareNote',branch+warning+formatNote+'还有 '+remaining+' 条可翻译。旧版独立保留，改动项可对照旧稿。');
    $('keepTerms').checked=!plan.ownerConflict&&!settingChanged&&(d.card||plan.matches.length>0);
    set('carryCount','继承 v'+v.version+' 的翻译规范、检索背景和 '+v.termCount+' 个术语');
    // A reusable title alone does not imply unchanged entry content.
    const accepted=new Set(plan.matches.map(({index})=>d.rows[index])
      .filter(r=>r.bookId!=null&&r.path.at(-1)==='content').map(r=>r.bookId));
    const selected=Quality.inherited(d,old.bookOptions,accepted);
    show('carryAliasLine',!!selected.length);
    $('keepAliases').checked=!!selected.length;
    set('carryAliases','继承未改动条目的 '+selected.length+' 个中文触发词');
    nextVersion={old,d,files,version,selected,preserveFormat};
    $('upgradeDialog').showModal();
  }
  $('confirmUpgrade').onclick=safe(async()=>{
    const {old,d,files,version,selected,preserveFormat}=nextVersion;
    d.bookOptions={selected:$('keepAliases').checked?selected:[],compat:preserveFormat?false:undefined};
    d.glossary=$('keepTerms').checked&&old.glossary?structuredClone(old.glossary):{summary:'',world:'',terms:[]};
    $('confirmUpgrade').disabled=true;
    try{
      await create(d,files,old.project,version);
      $('upgradeDialog').close();
    }finally{$('confirmUpgrade').disabled=false}
  });
  $('upgradeDialog').onclose=()=>{nextVersion=null};
  async function intake(raw,file,demo,buffer,baseId){
    const png=buffer?Cards.parse(buffer):undefined;
    raw=png?.raw??raw;
    const d={...Ink.parse(raw),png,file,demo:!!demo};
    if(!await flush())return;
    if(demo)d.rows[0].draft=demo;
    let versions;
    try{
      d.hash=await fingerprint(raw);
      d.digest=buffer?'png:'+await fingerprint(buffer):'json:'+d.hash;
      versions=await list();
    }catch{
      if(baseId)throw Error('无法读取项目历史，请检查浏览器存储权限。');
      mount(d);return;
    }
    const existing=versions.find(v=>v.digest===d.digest);
    if(existing){
      if(baseId&&existing.id!==baseId)throw Error('该文件已在历史项目中，请直接打开对应版本。');
      await load(existing.id);tell('已恢复相同原件的项目进度。');return;
    }
    const files=buffer?{buffer}:{raw};
    if(!baseId&&!demo){
      const same=Reuse.candidate(versions,file,d.kind);
      if(same&&confirm('发现同名项目。是否与该项目最新版「'+same.file+'」v'+same.version+' 比较？选择取消将独立新建。'))baseId=same.id;
    }
    if(baseId)return compare(await restore(await readVersion(baseId)),d,files,versions);
    try{await create(d,files)}
    catch(e){if(!d.project)mount(d);throw e}
  }
  function upgrade(id){upgradeId=id;$('upgradeFile').click()}
  $('upgradeFile').onchange=safe(async e=>{
    const file=e.target.files[0];e.target.value='';
    if(file)await openFile(file,upgradeId);
  });
  async function remove(id){
    const v=(await list()).find(x=>x.id===id);
    if(!v||!confirm('从本浏览器删除「'+v.file+'」v'+v.version+' 的原件、草稿和项目词库？其他版本和磁盘文件保留。'))return;
    await transaction(names,'readwrite',tables=>{for(const k of names)tables[k].delete(id)});
    await refresh();
  }
  async function refresh(){
    const current=++seq;
    try{
      const versions=await list();
      if(current===seq)HistoryView.render($('recent'),versions,{open:safe(load),upgrade,remove:safe(remove)});
    }catch(e){set('recent','历史项目暂不可用，请检查浏览器本地存储。')}
  }
  addEventListener('focus',()=>{if(!doc)refresh()});
  refresh();
  $('newVersion').onclick=()=>upgrade(doc.project.id);
  return {capture,flush,intake,refresh};
})();


