'use strict';
const $ = id => document.getElementById(id);
const show = (id, yes) => { $(id).hidden = !yes; };
const set = (id, text) => { $(id).textContent = text; };
const local = location.protocol === 'http:' && location.hostname === '127.0.0.1' && location.port !== '17641';
const book = {entries:{
  3:{uid:3,comment:'河门镇 · 渡口',key:['Rivergate'],keysecondary:['ferry'],content:'At dusk, {{user}} can take the last ferry to Rivergate.',order:100,constant:false},
  7:{uid:7,comment:'旅店老板',key:['Mira'],content:'Mira keeps a spare lantern for {{char}} behind the counter.',order:110},
  9:{uid:9,comment:'冬季宵禁',constant:true,key:[],content:'No one may cross the bridge after the second bell.',order:90},
  12:{uid:12,comment:'[InitVar] 初始变量',disable:true,key:[],content:'reputation: 0',order:80}
}};
const preset = {name:'河门镇 · 叙事',prompts:[
  {identifier:'main',role:'system',name:'主提示词',content:'Describe the town through the eyes of {{char}}. Never speak for {{user}}.'},
  {identifier:'style',role:'system',name:'文风',content:'Use short sentences. Leave the ending open.'},
  {identifier:'chatHistory',marker:true,name:'聊天记录'}
],prompt_order:[{character_id:100001,order:['main','style','chatHistory'].map(identifier=>({identifier,enabled:true}))}],temperature:0.8,wi_format:'World background: {0}',new_chat_prompt:'[Start a new chat]'};
let doc, row, visible = [], dirty = false, timer, busy, queue, selectedProfile, verifyTerms;
const issue = r => r.error || (r.draft ? Ink.check(r.source,r.draft) : '');
const state = r => r.locked ? '已保护' : issue(r) ? '待修复' : r.draft ? '已译' : '未译';
const stem = () => doc.file.replace(/\.(json|png)$/i,'');
function tell(message) {
  clearTimeout(timer);
  const el = $('toast');
  (document.querySelector('dialog[open]') || document.body).append(el);
  el.hidden = false;
  el.textContent = message;
  timer = setTimeout(()=>el.hidden=true,5000);
}
function safe(action) {
  return async (...args) => {
    try { await action(...args); }
    catch (err) { tell(err.message); }
  };
}
function leave() {
  return !busy && (!dirty || confirm('有尚未保存的译文。确定放弃本页进度吗？'));
}
addEventListener('beforeunload', e=>{ if (dirty || busy) { e.preventDefault(); e.returnValue = true; } });
function mount(current) {
  doc=current;
  const {file,demo,project}=doc;
  $('terms').value='';
  Terms.load(doc);
  show('newVersion',!!project);
  show('changeFilters',!!project?.from);
  set('savedState',project?'已自动保存':'本机存储不可用，请手动备份');
  dirty = false;
  row = doc.rows[doc.cursor] || doc.rows.find(r=>!r.locked && !r.draft) || doc.rows[0];
  for (const id of ['desk','home','save','export','library']) show(id,true);
  show('intro',false);
  set('filename',file);
  set('kind',doc.kind + (project?'  /  v'+project.version:'') + (project?.from?'（基于 v'+project.from+'）':'') + (demo ? '  /  示例 · 含一条参考译文' : ''));
  clearFilters();
  Quality.mount();
}
$('home').onclick = safe(async()=>{
  if (!await Projects.flush()) return;
  doc = row = undefined;
  visible = [];
  dirty = false;
  for (const id of ['desk','home','save','export','library']) show(id,false);
  show('intro',true);
  $('list').replaceChildren();
  for (const id of ['source','path','title','meta','filename','note']) set(id,'');
  $('draft').value = '';
  await Projects.refresh();
});
$('demoBook').onclick = safe(()=>Projects.intake(JSON.stringify(book,null,2),'河门镇.json','黄昏时，{{user}} 可以乘最后一班渡船前往河门镇。'));
$('demoPreset').onclick = safe(()=>Projects.intake(JSON.stringify(preset,null,2),'叙事预设.json','从 {{char}} 的视角描写这座小镇。绝不替 {{user}} 发言。'));
$('open').onclick = ()=>$('file').click();
async function openFile(file,baseId) {
  if (!/\.png$/i.test(file.name)) return Projects.intake(await read(file),file.name,null,null,baseId);
  if(file.size>48*1024*1024)throw Error('PNG 上限为 48 MiB。');
  return Projects.intake(null,file.name,null,await file.arrayBuffer(),baseId);
}
async function read(file) {
  if (!file || !/\.json$/i.test(file.name)) throw Error('请选择 JSON 文件。');
  if (file.size > 24*1024*1024) throw Error('当前版本仅支持 24 MiB 以内的 JSON。');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
}
$('file').onchange = safe(async e=>{
  const file = e.target.files[0];
  e.target.value = '';
  if (file) await openFile(file);
});
addEventListener('dragover',e=>{ e.preventDefault(); document.body.classList.add('drag'); });
addEventListener('dragleave',()=>document.body.classList.remove('drag'));
addEventListener('drop',safe(async e=>{
  e.preventDefault();
  document.body.classList.remove('drag');
  if (document.querySelector('dialog[open]') || busy) return;
  if (e.dataTransfer.files.length !== 1) throw Error('请一次拖入一个文件。');
  const f = e.dataTransfer.files[0];
  await openFile(f);
}));
function clearFilters() {
  $('query').value = '';
  $('filter').value = 'all';
  render();
}
function matches(r) {
  const q = $('query').value.trim().toLowerCase(), f = $('filter').value;
  return (f === 'all' || state(r) === f || r.change===f || (f === '条目名' && r.meta === '条目名')) &&
    (!q || [r.title,r.source,r.draft,...(r.keys || [])].some(x=>x.toLowerCase().includes(q)));
}
function stats() {
  const counts = {'未译':0,'已译':0,'已保护':0,'待修复':0};
  for (const r of doc.rows) counts[state(r)]++;
  const total = doc.rows.length - counts.已保护;
  set('summary', '已译 ' + counts.已译 + ' / ' + total + '　待修复 ' + counts.待修复 + '　已保护 ' + counts.已保护 + '　空值或标记跳过 ' + doc.skipped);
  $('meter').max = total || 1;
  $('meter').value = counts.已译;
  if (!busy) {
    const count = visible.filter(r=>!r.locked && !r.draft && matches(r)).length;
    set('batch',count ? '翻译筛选内未译项 · ' + count : '没有待翻译项');
    $('batch').disabled = !count;
  }
  return counts;
}
function item(r) {
  const b = document.createElement('button');
  b.className = 'row' + (r===row ? ' active' : '');
  const tag = document.createElement('em'), h = document.createElement('strong'), s = document.createElement('span');
  tag.dataset.state = tag.textContent = state(r);
  h.textContent = (r.change?'['+r.change+'] ':'')+r.title;
  s.textContent = r.locked || r.draft || r.source;
  b.append(tag,h,s);
  b.onclick = ()=>{row=r;render();};
  return b;
}
function render() {
  visible = doc.rows.filter(matches);
  if (!visible.includes(row)) row = visible[0];
  $('list').replaceChildren(...visible.map(item));
  stats();
  show('empty',!row);
  show('editor',!!row);
  if (!row) return;
  const current = $('list').querySelector('.active');
  const y = current.getBoundingClientRect(), box = $('list').getBoundingClientRect();
  if (y.top < box.top || y.bottom > box.bottom) $('list').scrollTop += y.top-box.top;
  set('title',row.title);
  set('path',row.path.join(' / '));
  set('meta',row.meta + (row.keys?.length && row.meta !== '条目名' ? '　触发词（保持原样） ' + row.keys.join(' · ') : '') + (row.meta === '条目名' ? '　条目名称字段（未填译文导出时保留原名）' : '') + (row.mirror ? '　同步原始镜像' : '') + (row.error ? '　·　' + row.error : ''));
  show('oldDraft',!!row.previous);
  $('oldDraft').open=false;
  set('oldText',row.previous?(row.previous.failed?'旧稿上次翻译失败，仅供参考。\n':'')+'旧原文　'+row.previous.source+'\n旧译文　'+(row.previous.draft||'未翻译'):'');
  set('source',row.source);
  if (!row.locked) {
    const {text,tokens} = Ink.mask(row.source);
    const parts = text.split(/⟦T\d+⟧/g);
    $('source').replaceChildren();
    parts.forEach((part,i)=>{
      $('source').append(part);
      if (i<tokens.length) {
        const tag = document.createElement('mark');
        tag.textContent=tokens[i];
        $('source').append(tag);
      }
    });
  }
  $('draft').value = row.draft;
  $('draft').placeholder = row.locked ? '本条保持原样' : '在此输入译文，留空则保留原文';
  for (const k of ['single','copy','draft','lookup']) $(k).disabled = !!(row.locked || busy);
  $('prev').disabled = row===visible[0];
  $('next').disabled = row===visible.at(-1);
  note();
}
function note() {
  const msg = issue(row);
  set('note',row.locked ? '已保护 · ' + row.locked : msg || (row.draft ? '结构检查通过，请自行核对译意。' : '保留原文中标出的片段。留空时导出原文。'));
  $('note').classList.toggle('issue',!!msg);
  set('counter', (visible.indexOf(row)+1) + ' / ' + visible.length + '　' + row.source.length + ' 字符');
  set('single',row.error?'重试本条':'翻译本条');
}
$('filter').onchange = $('query').oninput = render;
$('clear').onclick = clearFilters;
for (const [id,d] of [['prev',-1],['next',1]]) $(id).onclick = ()=>{
  row = visible[visible.indexOf(row)+d]; render();
};
$('skip').onclick = ()=>{
  const i = visible.indexOf(row);
  const target = [...visible.slice(i+1),...visible.slice(0,i)].find(r=>!r.draft && !r.locked);
  if (target) { row=target; render(); $('draft').focus(); }
  else tell('当前列表没有其他未译条目。');
};
$('draft').oninput = ()=>{
  row.draft = $('draft').value;
  if (row.source.includes('\r\n')) row.draft = row.draft.replace(/\n/g,'\r\n');
  row.error = '';
  Quality.changed();
  dirty = true; Projects.capture(doc);
  note();
  $('list').querySelector('.active').replaceWith(item(row));
  stats();
};
$('draft').onkeydown = e=>{ if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); $('skip').click(); } };
$('copy').onclick = ()=>{
  if (row.draft && !confirm('用原文替换当前译文？')) return;
  $('draft').value = row.source;
  $('draft').oninput();
  $('draft').focus();
};
for (const b of document.querySelectorAll('[data-close]')) b.onclick=()=>b.closest('dialog').close();
window.api = async (path,data) => {
  if(!local)throw Error('请使用新版 start.cmd 启动工作台。');
  const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const value=await res.json();
  if(!res.ok)throw Error(value.error||'请求失败。');
  return value;
};
function routeMeta(p){
  return {routeId:p.id,routeModel:p.model,routeEndpoint:new URL(p.endpoint).origin};
}
function describe(p){
  return p ? p.name+' · '+p.model+' · '+p.effort : '未分配，请先设置商源';
}
const setup=safe(async target=>{
  const original=doc;
  const draft=target?.draft;
  const pending=r=>!r.locked && !r.draft && matches(r);
  const selection=target ? [target] : visible.filter(pending);
  await Terms.ready();
  if(original!==doc||busy||document.querySelector('dialog[open]'))return;
  // Loading the glossary can yield to edits or a changed filter. Never widen
  // the original selection or overwrite a draft edited during that wait.
  if(target && (row!==target || target.locked || target.draft!==draft))
    return tell('当前条目已变化，请重新选择要翻译的内容。');
  const items=target ? selection : selection.filter(pending);
  if(!items.length)return tell('原选择中没有仍符合筛选条件的未译条目。');
  if(target?.draft && !confirm('成功后将替换这一条译文，继续吗？'))return;
  verifyTerms=Terms.prepare(items);
  selectedProfile=Profiles.route('translate');
  if(!selectedProfile)return $('settings').click();
  queue = items;
  set('chosenRoute',describe(selectedProfile)+' ｜ '+selectedProfile.endpoint);
  set('apply','开始翻译 ' + items.length + ' 条');
  InkTools.confirmRun(items.length);
  $('config').showModal();
});
$('settings').onclick = safe(()=>Profiles.open());
if(local)Profiles.refresh().catch(e=>tell(e.message));
$('single').onclick = ()=>row && setup(row);
$('batch').onclick = ()=>{
  if (busy) { busy.abort(); return; }
  return setup();
};
$('configure').onsubmit = safe(async e=>{
  e.preventDefault();
  if (!local || busy) return;
  const config={...routeMeta(selectedProfile),...InkTools.runOptions()};
  $('config').close();
  const items = queue;
  busy = new AbortController();
  $('batch').disabled = false;
  const controls = ['settings','toolSettings','library','home','resume','export','query','filter','clear','newVersion','bookCheck','reviewCheck'];
  for (const id of controls) $(id).disabled=true;
  let complete=0,failed=0,firstFailure,refresh,preparing,scheduled=0;
  const live=new Map(),signal=busy.signal;
  const progress=()=>set('batch','停止翻译 · '+(complete+failed)+'/'+items.length+' · '+live.size+' 批进行中');
  const model=config.routeModel;
  const closePending=outcome=>{
    if(preparing)InkTrace.end(preparing,outcome);
    for(const job of live.values())InkTrace.end(job.log,outcome);
    live.clear();
  };
  render();
  try {
    if(verifyTerms&&$('verifyFirst').checked){
      try{
        await verifyTerms(busy.signal,s=>set('batch','停止 · '+s));
      }catch(e){
        tell(busy.signal.aborted?'任务已停止。':'译前核实失败，未开始翻译。'+e.message);
        return;
      }
    }
    signal.throwIfAborted();
    set('batch','停止翻译 · 正在分批');
    preparing=InkTrace.start({label:'准备翻译 · 每批最多 '+config.batchSize+' 条，并发 '+config.concurrency,model,count:items.length});
    const masks=items.map(r=>Ink.mask(r.source));
    const extra=$('terms').value;
    const payload=masks.map(({text},id)=>({id,text,terms:Terms.forText(text,extra)}));
    const result=await InkTools.stream('/translate/batch',{...config,items:payload},signal,event=>{
      const {type,batchId,ids}=event;
      if(type==='plan'){
        InkTrace.end(preparing,{status:'分为 '+event.batches+' 批'});
        preparing=null;
      }else if(type==='start'){
        if(live.has(batchId) || !Array.isArray(ids) || !ids.length || scheduled+ids.length>items.length ||
           ids.some((id,i)=>id!==scheduled+i))
          throw Error('批次编号或条目顺序异常，已中断本次翻译。');
        scheduled+=ids.length;
        const log=InkTrace.start({label:'正文翻译 · 第 '+batchId+' 批',model,count:ids.length});
        live.set(batchId,{log,ids});
        progress();
      }else if(type==='request'){
        InkTrace.request(live.get(batchId).log,event.request);
      }else if(type==='http'){
        const job=live.get(batchId);
        if(job){job.status=event.status;InkTrace.http?.(job.log,event.status);}
      }else if(type==='finish'){
        const job=live.get(batchId),errors=[];
        // Validate the whole envelope before committing any of this batch.
        const remaining=new Set(job?.ids);
        if(!job || !Array.isArray(event.results) || event.results.length!==job.ids.length ||
           event.results.some(r=>!remaining.delete(r?.id)))
          throw Error('批次返回的条目编号不匹配，已保留本批原稿。');
        for(const {id,translation,error} of event.results){
          const r=items[id];
          try{
            if(error)throw Error(error);
            const out=Ink.restore(translation,masks[id].tokens);
            const issue=Ink.check(r.source,out);
            if(issue)throw Error(issue);
            r.draft=out;
            r.error='';
            complete++;
          }catch(err){
            firstFailure??=r;
            r.error=err.message+' 已保留之前的内容，可重试或手动修改。';
            errors.push('第 '+(id+1)+' 条 · '+err.message);
            failed++;
          }
        }
        InkTrace.end(job.log,{status:job.status??event.status,error:event.error||errors.join('\n')});
        live.delete(batchId);
        dirty=true;
        Projects.capture(doc);
        progress();
        // Save every batch, but coalesce expensive list redraws on fast models.
        refresh??=setTimeout(()=>{refresh=undefined;render()},300);
      }
    });
    if(result.completed+result.failed!==complete+failed||complete+failed+result.skipped!==items.length||live.size||preparing)
      throw Error('收到的条目数量与任务结果不符，请核对日志。');
    const summary=(result.skipped?'已暂停':'翻译完成')+' · 成功 '+complete+' 条，失败 '+failed+' 条'+(result.skipped?'，未发送 '+result.skipped+' 条':'')+'。'+
      (firstFailure && !matches(firstFailure)?'失败条目已移出当前筛选，可切换到“待修复”查看。':'');
    InkTrace.note(summary);tell(summary+(failed?'可在运行日志查看原因。':''));
  } catch(err){
    const stopped=signal.aborted;
    closePending(stopped?{status:'已停止'}:{error:err.message});
    const summary=(stopped?'已停止翻译。':'翻译中断 · '+err.message)+' 已保留 '+complete+' 条结果。';
    InkTrace.note(summary);tell(summary);
  } finally {
    clearTimeout(refresh);
    busy = null;
    for (const id of controls) $(id).disabled=false;
    if(firstFailure && matches(firstFailure))row=firstFailure;
    render();
    Quality.check();
  }
});
// Re-translate specific entries with per-row review advice and previous draft.
// Only validated outputs replace existing drafts; failures keep prior content.
async function runReviewRetranslate(tasks, { signal, onProgress } = {}) {
  if (!local) throw Error('请使用新版 start.cmd 启动工作台。');
  if (busy) throw Error('已有翻译或重译任务正在进行，请先等待完成或点击停止。');
  const currentDoc = doc;
  if (!currentDoc) throw Error('请先打开要处理的内容。');
  const byRow = new Map();
  for (const t of tasks || []) {
    const idx = t?.index;
    if (!Number.isInteger(idx) || idx < 0 || !currentDoc.rows[idx] || currentDoc.rows[idx].locked) continue;
    if (!byRow.has(idx)) byRow.set(idx, []);
    const adv = typeof t.reviewAdvice === 'string' ? t.reviewAdvice.trim() : '';
    const isUntranslatedNote = !currentDoc.rows[idx].draft && /^上次翻译失败，尚无译文，导出时保留原文。$|^尚未翻译，导出时保留原文。$/.test(adv);
    if (adv && !isUntranslatedNote && !byRow.get(idx).includes(adv)) byRow.get(idx).push(adv);
  }
  const jobs = [...byRow.entries()].map(([index, advices]) => ({
    index, row: currentDoc.rows[index], source: currentDoc.rows[index].source, draft: currentDoc.rows[index].draft || '',
    reviewAdvice: advices.join('；').slice(0, 600),
  }));
  if (!jobs.length) return { completed: 0, failed: 0, skipped: 0, aborted: false, total: 0 };
  const profile = Profiles.route('translate');
  if (!profile) throw Error('请先在商源与路由中设置正文翻译模型。');
  await Terms.ready();
  if (doc !== currentDoc) throw Error('工作台内容已切换，未开始重译。');
  const controller = new AbortController(), active = controller.signal;
  if (signal && typeof signal.addEventListener === 'function') {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  busy = controller;
  const pref = typeof InkTools.savedLimits === 'function' ? InkTools.savedLimits() : InkTools.runOptions();
  const batchSize = Math.max(1, Math.min(itemsBatchCap(pref.batchSize), jobs.length));
  const concurrency = Math.max(1, Math.min(itemsConcurrencyCap(pref.concurrency), jobs.length));
  const config = { ...routeMeta(profile), batchSize, concurrency };
  const masks = jobs.map(j => Ink.mask(j.source));
  const extra = $('terms').value;
  const items = jobs.map((j, id) => {
    const item = { id, text: masks[id].text, terms: Terms.forText(masks[id].text, extra) };
    if (j.reviewAdvice) item.reviewAdvice = j.reviewAdvice;
    if (j.draft.trim()) {
      // Broken drafts (unclosed macros, stray braces, missing placeholders) cannot be masked safely;
      // omit previousTranslation rather than risk throwing or colliding with ⟦T...⟧ tokens.
      let prev = '';
      try { if (!Ink.check(j.source, j.draft)) prev = Ink.mask(j.draft).text; } catch { prev = ''; }
      if (prev) item.previousTranslation = prev;
    }
    return item;
  });
  const model = profile.model, live = new Map();
  let complete = 0, failed = 0, scheduled = 0, refresh, logClosed = false, lastStatus;
  const failureNotes = [];
  const hasTrace = typeof InkTrace !== 'undefined' && typeof InkTrace.start === 'function';
  const log = hasTrace ? InkTrace.start({ label: '复检意见重译', model, count: items.length }) : null;
  const progress = () => {
    if (typeof onProgress === 'function') onProgress({ completed: complete, failed, skipped: items.length - complete - failed, done: complete + failed, total: items.length });
  };
  const finishLog = outcome => {
    if (logClosed || !log || typeof InkTrace === 'undefined' || typeof InkTrace.end !== 'function') return;
    logClosed = true;
    InkTrace.end(log, outcome);
  };
  render();
  progress();
  try {
    const result = await InkTools.stream('/translate/batch', { ...config, trace: true, items, prompts: InkTools.edits('translate') }, active, event => {
      const { type, batchId, ids } = event;
      if (type === 'start') {
        if (live.has(batchId) || !Array.isArray(ids) || !ids.length || scheduled + ids.length > items.length ||
            ids.some((id, i) => id !== scheduled + i)) {
          throw Error('重译批次编号异常，已中断本次重译。');
        }
        scheduled += ids.length;
        live.set(batchId, { ids, status: undefined });
      } else if (type === 'request') {
        if (log && typeof InkTrace.request === 'function') InkTrace.request(log, event.request);
      } else if (type === 'http') {
        const job = live.get(batchId);
        if (job) job.status = event.status;
        lastStatus = event.status;
        if (log && typeof InkTrace.http === 'function') InkTrace.http(log, event.status);
      } else if (type === 'finish') {
        const job = live.get(batchId), remaining = new Set(job?.ids || []);
        if (!job || !Array.isArray(event.results) || event.results.length !== job.ids.length ||
            event.results.some(r => !remaining.delete(r?.id))) {
          throw Error('重译返回的条目编号不匹配，已保留本批原译文。');
        }
        if (event.status != null) lastStatus = event.status;
        let batchChanged = 0;
        for (const { id, translation, error } of event.results) {
          const j = jobs[id];
          try {
            if (error) throw Error(error);
            const out = Ink.restore(translation, masks[id].tokens);
            const issue = Ink.check(j.source, out);
            if (issue) throw Error(issue);
            if (doc !== currentDoc || j.row.source !== j.source) throw Error('原文已变化，未覆盖');
            j.row.draft = out;
            j.row.error = '';
            complete++;
            batchChanged++;
          } catch (err) {
            if (err.message !== '原文已变化，未覆盖') j.row.error = err.message + ' 已保留之前的译文，可重试或手动修改。';
            failureNotes.push('第 ' + (id + 1) + ' 项：' + err.message);
            failed++;
          }
        }
        live.delete(batchId);
        if (batchChanged > 0) {
          dirty = true;
          Projects.capture(currentDoc);
        }
        progress();
        clearTimeout(refresh);
        refresh = setTimeout(() => { refresh = undefined; if (doc === currentDoc) render(); }, 200);
      }
    });
    if (active.aborted) {
      finishLog({ status: '已停止' });
      return { completed: complete, failed, skipped: items.length - complete - failed, aborted: true, total: items.length };
    }
    if (result.completed + result.failed !== complete + failed || complete + failed + result.skipped !== items.length || live.size) {
      throw Error('收到的重译结果数量与任务不符，请核对日志。');
    }
    finishLog(failed
      ? { ...(lastStatus != null ? { status: lastStatus } : {}), error: failureNotes.join('\n') || ('失败 ' + failed + ' 条') }
      : { status: lastStatus ?? '完成' });
  } catch (err) {
    finishLog(active.aborted ? { status: '已停止' } : { status: '异常', error: err.message });
    if (active.aborted) return { completed: complete, failed, skipped: items.length - complete - failed, aborted: true, total: items.length };
    if (complete || failed) err.message += '（已完成 ' + complete + ' 条已保留）';
    throw err;
  } finally {
    clearTimeout(refresh);
    busy = null;
    if (doc === currentDoc) render();
    Quality.changed();
  }
  return { completed: complete, failed, skipped: items.length - complete - failed, aborted: active.aborted, total: items.length };
}
function itemsBatchCap(value) { return Number.isInteger(value) && value >= 1 && value <= 32 ? value : 4; }
function itemsConcurrencyCap(value) { return Number.isInteger(value) && value >= 1 && value <= 8 ? value : 3; }
if (typeof window !== 'undefined') window.InkReviewRetranslate = runReviewRetranslate;

function save(text,name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(text instanceof Blob?text:new Blob([text],{type:'application/json'}));
  a.download = name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
async function fingerprint(text) {
  const hash = await crypto.subtle.digest('SHA-256',typeof text==='string'?new TextEncoder().encode(text):text);
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
$('save').onclick = safe(async ()=>{
  const current = doc;
  const hash = await fingerprint(current.raw);
  if (doc !== current) return;
  const drafts = doc.rows.flatMap((r,i)=>r.draft ? [[i,r.draft]] : []);
  await Terms.ready();
  if(current!==doc)return;
  save(JSON.stringify({ink:1,hash,drafts,glossary:current.glossary,bookOptions:current.bookOptions,failed:current.rows.flatMap((r,i)=>r.error?[i]:[])}),stem()+'.ink.json');
  dirty = false;
  tell('已请求下载进度文件。下次先打开原件，再点“恢复进度”。');
});
$('resume').onclick = ()=>$('progressFile').click();
$('progressFile').onchange = safe(async e=>{
  const current = doc, f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const data = JSON.parse(await read(f));
  if (data?.ink!==1 || !Array.isArray(data.drafts) || data.hash!==await fingerprint(current.raw)) throw Error('进度文件与原件不匹配，未改动当前译文。');
  const drafts = new Map();
  for (const entry of data.drafts) {
    if (!Array.isArray(entry) || !Number.isInteger(entry[0]) || typeof entry[1]!=='string' || !current.rows[entry[0]] || current.rows[entry[0]].locked || drafts.has(entry[0])) throw Error('进度内容异常。');
    drafts.set(...entry);
  }
  if (current!==doc || !await Projects.flush() || doc!==current) return;
  if(!confirm('用备份恢复本版本的译文'+(data.glossary?'及词库':'')+'？当前进度将被替换。'))return;
  if(data.glossary)Terms.restore(data.glossary);
  const failed=new Set(Array.isArray(data.failed)?data.failed:[]);
  doc.rows.forEach((r,i)=>{ r.draft=drafts.get(i)||''; r.error=failed.has(i)?'备份中的翻译任务失败，请复核。':''; });
  doc.bookOptions=data.bookOptions;
  Quality.mount();
  dirty=true; Projects.capture(doc);
  clearFilters();
  tell('已恢复 ' + drafts.size + ' 条。');
});
$('export').onclick = safe(()=>{
  Quality.exportSummary();
  const counts=stats();
  const bad=doc.rows.find(r=>r.draft && Ink.check(r.source,r.draft));
  if (bad) {
    row=bad; clearFilters();
    return tell('请先修复标记有误的译文，或清空此条以保留原文。');
  }
  const changed=doc.rows.filter(r=>r.draft && r.draft!==r.source).length;
  set('result','将替换 ' + changed + ' 条正文，其余 ' + (doc.rows.length-changed) + ' 条保留原文。' + (counts.待修复?'存在失败项，将保留之前的内容。':''));
  $('newFile').value=Quality.filename();
  $('newName').value=doc.name ? doc.name+' · 中文' : '';
  show('presetLabel',!!doc.name);
  set('warning',doc.preset?'酒馆可能覆盖同名预设，请使用新名称。副本会保留原文件中的接口配置等私密字段，请勿直接公开分享。':doc.pack?'提示词包按标识符合并，导入酒馆前请备份原提示词。':doc.png?'保留原图和其他数据块。将后缀改为 .json 可单独导出主版本数据。':'原有触发词、启用状态及其他字段均保留。导入前请检查是否有同名文件。');
  $('output').showModal();
});
$('download').onsubmit = safe(e=>{
  e.preventDefault();
  const filename=$('newFile').value.trim(), name=$('newName').value.trim();
  const asPng=doc.png&&/\.png$/i.test(filename);
  if (!/^[^<>:"/\\|?*]+\.(png|json)$/i.test(filename) || (!asPng&&!/\.json$/i.test(filename)) || filename.toLowerCase()===doc.file.toLowerCase()) throw Error('请使用不同的副本文件名和正确后缀。');
  if (doc.name && (!name || name.toLowerCase()===doc.name.trim().toLowerCase())) throw Error('请填写新的预设名称。');
  const out=Ink.build(doc,name);
  const transform=Quality.transform();
  save(asPng?doc.png.build(doc,out,Ink,transform):transform(out),filename);
  $('output').close();
  dirty=false;
  tell('副本已通过回读检查，已请求下载。');
});

// Free & non-commercial license notice: first-start bilingual dialog plus persistent entries.
(() => {
  const dlg = $('licenseDialog');
  if (!dlg) return;
  const remember = () => {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem('inkFreeNoticeAck', '1'); } catch {}
  };
  const open = () => {
    if (dlg.open || typeof dlg.showModal !== 'function') return;
    dlg.showModal();
  };
  const closeAndRemember = () => {
    remember();
    if (typeof dlg.close === 'function') dlg.close();
  };
  for (const id of ['licenseBtn', 'licenseFootBtn']) {
    const btn = $(id);
    if (btn) btn.onclick = open;
  }
  const ack = $('licenseAck');
  if (ack) ack.onclick = closeAndRemember;
  const close = $('licenseClose');
  if (close) close.onclick = closeAndRemember;
  dlg.onclose = remember;

  let acknowledged = false;
  try { acknowledged = typeof localStorage !== 'undefined' && localStorage.getItem('inkFreeNoticeAck') === '1'; } catch {}
  if (!acknowledged) setTimeout(open, 120);
})();







