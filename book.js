'use strict';
// Conversion only touches the book's entries. Keep unknown properties and both
// sets of legacy keys so other readers can still interpret the same card.
const BookCompat = ((ink)=>{
  const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const fields={
    excludeRecursion:'exclude_recursion',preventRecursion:'prevent_recursion',
    delayUntilRecursion:'delay_until_recursion',displayIndex:'display_index',
    probability:'probability',useProbability:'useProbability',depth:'depth',
    selectiveLogic:'selectiveLogic',outletName:'outlet_name',group:'group',
    groupOverride:'group_override',groupWeight:'group_weight',scanDepth:'scan_depth',
    matchWholeWords:'match_whole_words',caseSensitive:'case_sensitive',
    useGroupScoring:'use_group_scoring',automationId:'automation_id',role:'role',
    vectorized:'vectorized',sticky:'sticky',cooldown:'cooldown',delay:'delay',
    triggers:'triggers',ignoreBudget:'ignore_budget',matchPersonaDescription:'match_persona_description',
    matchCharacterDescription:'match_character_description',matchCharacterPersonality:'match_character_personality',
    matchCharacterDepthPrompt:'match_character_depth_prompt',matchScenario:'match_scenario',matchCreatorNotes:'match_creator_notes'
  };
  function plan(raw,rootCopy=false){
    const {root,spans}=ink.index(raw,true);
    const path=!rootCopy&&root.data?.character_book?['data','character_book']:root.character_book?['character_book']:[];
    const embedded=!!path.length;
    const book=path.reduce((o,k)=>o[k],root);
    const entries=[],issues=[],blocked=[],seen=new Set(),rows=[];
    const result={embedded,entries,issues,blocked,needsFix:false};
    const internal={result,book,path,spans,rows,twin:!!(!rootCopy&&root.data?.character_book&&root.character_book)};
    if(!book.entries||root.prompts||root.data?.prompts)return internal;
    const array=Array.isArray(book.entries);
    if(array!==embedded)issues.push(embedded?'内嵌条目应使用数组。':'独立世界书应使用按编号索引的条目对象。');
    const mirror=book.originalData?.entries;
    const mirrors=new Map();
    if(mirror){
      if(!Array.isArray(mirror))blocked.push('无法识别原始世界书镜像。');
      else mirror.forEach((e,i)=>{
        const id=String(e?.id);
        if(mirrors.has(id))blocked.push('镜像编号重复。');
        mirrors.set(id,i);
      });
    }
    let conversion=0;
    for(const [key,e] of Object.entries(book.entries)){
      if(!object(e)){blocked.push('条目 '+key+' 不是对象。');continue}
      const id=String(e.id??e.uid??key);
      const problem=msg=>blocked.push('条目 '+id+' · '+msg);
      if(!/^(0|[1-9]\d*)$/.test(id)||!Number.isSafeInteger(+id)||seen.has(id))problem('编号无效或重复。');
      seen.add(id);
      if(e.id!=null&&e.uid!=null&&String(e.id)!==String(e.uid))problem('id 和 uid 不一致。');
      if(e.extensions!=null&&!object(e.extensions))problem('扩展字段不是对象。');
      for(const k of ['key','keys','keysecondary','secondary_keys']){
        if(k in e&&(!Array.isArray(e[k])||e[k].some(v=>typeof v!=='string')))problem(k+' 应为字符串数组。');
      }
      for(const k of ['disable','enabled'])if(k in e&&typeof e[k]!=='boolean')problem(k+' 应为布尔值。');
      for(const [a,b] of [['key','keys'],['keysecondary','secondary_keys'],['order','insertion_order']]){
        if(a in e&&b in e&&!same(e[a],e[b]))problem(a+' 和 '+b+' 不一致。');
      }
      if('disable' in e&&'enabled' in e&&e.disable===e.enabled)problem('启用状态冲突。');
      const keys=e.keys??e.key??[],secondary=e.secondary_keys??e.keysecondary??[];
      const disabled=e.disable??(e.enabled===false);
      const idx=mirrors.get(id);
      if(mirror){
        const original=mirror[idx];
        if(!original||original.content!==e.content||!same(original.keys??original.key??[],keys))problem('镜像原文或关键词不一致。');
        if(object(original)){
          for(const [a,b] of [['key','keys'],['keysecondary','secondary_keys']]){
            if(a in original&&b in original&&!same(original[a],original[b]))problem('镜像 '+a+' 和 '+b+' 不一致。');
          }
        }
      }
      const extras=e.extensions||{};
      let fix=embedded?(!('keys' in e)||!('enabled' in e)||e.id==null||typeof e.position==='number'||
        ('order' in e&&!('insertion_order' in e))||('keysecondary' in e&&!('secondary_keys' in e))):
        (!('key' in e)||e.uid==null||('enabled' in e&&!('disable' in e))||typeof e.position==='string'||
        ('insertion_order' in e&&!('order' in e))||('secondary_keys' in e&&!('keysecondary' in e))||key!==id);
      if(typeof e.position==='number'&&extras.position!=null&&e.position!==extras.position)problem('插入位置冲突。');
      for(const [k,x] of Object.entries(fields)){
        if(e[k]!=null&&extras[x]!=null&&!same(e[k],extras[x]))problem(k+' 与扩展值冲突。');
        if(embedded?e[k]!=null&&extras[x]==null:extras[x]!=null&&e[k]==null)fix=true;
      }
      if(fix)conversion++;
      const [field]=ink.nameFields(e);
      const info={id,title:field?e[field]:'条目 '+id,keys:Array.isArray(keys)?keys:[],disabled,constant:!!e.constant};
      entries.push(info);
      rows.push({...info,e,secondary,idx,fix});
    }
    if(conversion)issues.push(conversion+' 条需要转换'+(embedded?'为内嵌书字段（keys、enabled、位置等），否则酒馆可能停用条目或丢失触发词。':'为独立世界书字段（key、disable、位置等）。'));
    result.needsFix=!!issues.length;
    return internal;
  }
  function convert(e,row,embedded){
    const {id,keys,secondary,disabled}=row;
    if(embedded){
      e.id=Number(id);e.keys=keys;e.secondary_keys=secondary;e.enabled=!disabled;
      e.insertion_order??=e.order??100;
      e.extensions??={};
      if(typeof e.position==='number')e.extensions.position=e.position;
      e.position??=e.extensions.position??1;
      if(typeof e.position==='number')e.position=e.position===0?'before_char':'after_char';
      for(const [k,x] of Object.entries(fields))if(e[k]!=null)e.extensions[x]??=e[k];
      if(e.extensions.useProbability==null&&'probability' in e)e.extensions.useProbability=false;
    }else{
      e.uid=Number(id);e.key=keys;e.keysecondary=secondary;e.disable=disabled;
      e.order??=e.insertion_order??100;
      e.position=e.extensions?.position??(typeof e.position==='number'?e.position:e.position==='after_char'?1:0);
      for(const [k,x] of Object.entries(fields))if(e.extensions?.[x]!=null)e[k]??=e.extensions[x];
    }
  }
  function merge(report,other,label){
    report.needsFix ||= other.needsFix;
    for(const k of ['issues','blocked'])for(const msg of other[k])report[k].push(label+' · '+msg);
  }
  function inspect(raw,alternates=[]){
    const primary=plan(raw),report=primary.result;
    if(primary.twin){
      const twin=plan(raw,true);
      merge(report,twin.result,'根级世界书');
      const byId=new Map(twin.rows.map(r=>[r.id,r]));
      if(primary.rows.length!==twin.rows.length||primary.rows.some(r=>{
        const t=byId.get(r.id);
        return !t||t.e.content!==r.e.content||!same(t.keys,r.keys)||t.disabled!==r.disabled||t.constant!==r.constant;
      }))report.blocked.push('根级与 data 内的世界书编号、正文、主关键词或启用状态不一致。');
    }
    for(const alt of alternates){
      if(alt.raw===raw)continue;
      const label='PNG 备用数据 '+alt.key;
      try{
        const other=inspect(alt.raw);
        merge(report,other,label);
        if(other.entries.length!==report.entries.length)report.issues.push(label+' 有 '+other.entries.length+' 条世界书，主版本有 '+report.entries.length+' 条。仅主版本正文可编辑。');
      }catch(e){report.blocked.push(label+' 无法检查：'+e.message)}
    }
    return report;
  }
  function apply(raw,settings={}){
    const {compat=false,aliases={}}=settings;
    if(!compat&&!Object.keys(aliases).length)return raw;
    const primary=plan(raw);
    if(primary.twin){
      const report=inspect(raw);
      if(report.blocked.length)throw Error(report.blocked[0]);
      raw=applyOne(raw,settings,plan(raw,true),true);
      return applyOne(raw,settings,plan(raw),false);
    }
    return applyOne(raw,settings,primary,false);
  }
  function applyOne(raw,{compat=false,aliases={}},parsed,rootCopy){
    const {result,book,path,spans,rows}=parsed;
    if(result.blocked.length)throw Error(result.blocked[0]);
    const pending=new Set(Object.keys(aliases));
    if(!pending.size&&(!compat||!result.needsFix))return raw;
    if(!book.entries)throw Error('找不到需要追加触发词的世界书。');
    // JSON.rawJSON prevents precision loss in extensions inside the converted subtree.
    const edits=[];
    function load(p){
      const [a,b]=spans.get(JSON.stringify(p));
      if(!JSON.rawJSON)throw Error('请使用新版 Edge 或 Chrome 进行格式转换。');
      const value=JSON.parse(raw.slice(a,b),(key,v,ctx)=>typeof v==='number'&&ctx.source!==JSON.stringify(v)?JSON.rawJSON(ctx.source):v);
      edits.push({a,b,value});
      return value;
    }
    const source=load([...path,'entries']),items=Object.values(source);
    const mirrors=book.originalData?.entries&&pending.size?load([...path,'originalData','entries']):null;
    for(const [i,row] of rows.entries()){
      const e=items[i];
      if(compat&&row.fix)convert(e,row,result.embedded);
      if(!pending.delete(row.id))continue;
      const add=aliases[row.id];
      if(!Array.isArray(add)||add.some(s=>typeof s!=='string'||!s.trim()))throw Error('中文触发词无效。');
      function append(target){
        const keys=[...new Set([...row.keys,...add])];
        if('key' in target)target.key=keys;
        if('keys' in target)target.keys=keys;
      }
      append(e);
      if(mirrors)append(mirrors[row.idx]);
    }
    if(pending.size)throw Error('多份角色数据中的世界书编号不一致，请只导出主版本 JSON。');
    if(compat)edits[0].value=result.embedded?items:Object.fromEntries(items.map((e,i)=>[rows[i].id,e]));
    for(const {a,b,value} of edits.sort((x,y)=>y.a-x.a))raw=raw.slice(0,a)+JSON.stringify(value)+raw.slice(b);
    const after=plan(raw,rootCopy).result;
    if(after.blocked.length||compat&&after.needsFix)throw Error('导出结构回读失败，请检查原件中的冲突字段。');
    return raw;
  }
  return {inspect,apply};
})(typeof module!=='undefined'&&module.exports?require('./core.js'):Ink);
if(typeof module!=='undefined'&&module.exports)module.exports=BookCompat;
