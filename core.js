'use strict';

// Index string value spans after the native parser has validated the grammar.
// This lets us splice edited strings without serializing unrelated JSON values.
const Ink = (() => {
  const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const at = (root, path) => path.reduce((v, k) => v?.[k], root);
  const id = path => JSON.stringify(path);
  function index(raw, containers=false) {
    let root;
    try { root = JSON.parse(raw.replace(/^\uFEFF/, '')); }
    catch { throw Error('JSON 语法有误，请检查引号、逗号和文件完整性。'); }
    const spans = new Map();
    const re = /"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]|[^\s{}\[\],:"]+/g;
    const next = () => re.exec(raw);
    function walk(path, token) {
      if (path.length > 160) throw Error('JSON 嵌套过深。');
      const ch = token[0][0];
      if (ch === '"' && !containers) {
        spans.set(id(path), [token.index, re.lastIndex]);
      } else if (ch === '{' || ch === '[') {
        const keys = new Set();
        let t = next(), i = 0;
        while (t[0] !== '}' && t[0] !== ']') {
          let key = i++;
          if (ch === '{') {
            key = JSON.parse(t[0]);
            if (keys.has(key)) throw Error('文件含重复的 JSON 键，无法唯一定位译文。');
            keys.add(key);
            next(); // colon
            t = next();
          }
          walk([...path, key], t);
          t = next();
          if (t[0] === ',') t = next();
        }
        if(containers)spans.set(id(path),[token.index,re.lastIndex]);
      }
    }
    walk([], next());
    return {root, spans};
  }

  function mask(source) {
    if (/⟦T\d+⟧/.test(source)) throw Error('原文含工作台保留占位符。');
    const tokens = [];
    const pattern = /\{\{|\}\}|\{\d+\}|\$\d+|<%[\s\S]*?%>|```[\s\S]*?```|`[^`\n]+`|<!--[\s\S]*?-->|<\/?[\p{L}_][\p{L}\p{N}_:.-]*(?:\s(?:"[^"]*"|'[^']*'|[^'"<>])*)?\/?>|https?:\/\/[^\s<>"{}]+|\\[nrt]|\r\n?|\n/gu;
    let m, text = '', cursor = 0;
    while ((m = pattern.exec(source))) {
      if (m[0] === '}}') throw Error('发现未配对的宏结束符。');
      if (m[0] === '{{') {
        let depth = 1;
        const braces = /\{\{|\}\}/g;
        braces.lastIndex = pattern.lastIndex;
        while (depth) {
          const pair = braces.exec(source);
          if (!pair) throw Error('宏未闭合，请先核对原文。');
          depth += pair[0] === '{{' ? 1 : -1;
        }
        pattern.lastIndex = braces.lastIndex;
      }
      text += source.slice(cursor, m.index) + '⟦T' + tokens.length + '⟧';
      tokens.push(source.slice(m.index, pattern.lastIndex));
      cursor = pattern.lastIndex;
    }
    return {text: text + source.slice(cursor), tokens};
  }
  function restore(text, tokens) {
    let n = 0;
    const out = text.replace(/⟦T\d+⟧/g, token => {
      if (token !== '⟦T' + n + '⟧' || n >= tokens.length) throw Error('占位符重复或顺序改变。');
      return tokens[n++];
    });
    if (n !== tokens.length) throw Error('模型遗漏了占位符。');
    return out;
  }
  function check(source, draft) {
    if (!draft.trim()) return '译文只有空白。';
    try {
      // The editor may add line breaks. Machine output passes strict restore() first.
      const structural = s => mask(s).tokens.filter(t => !/^[\r\n]+$/.test(t));
      if (JSON.stringify(structural(source)) !== JSON.stringify(structural(draft))) return '宏、标签或占位符有变化，请按原顺序保留。';
      if (dangerous(draft)) return '译文含脚本或模板控制语法，请核对。';
    } catch (e) { return e.message; }
    return '';
  }
  function dangerous(s) {
    return /<%|<\s*(?:script|style|iframe|svg)\b|(?:^|\n)\s*\/(?:setvar|getvar|run|if|send|sys|let|trigger)\b|```|\{\{(?:#|\/|setvar::|setglobalvar::|addvar::|incvar::|decvar::)/i.test(s);
  }
  function lock(title, s) {
    if (/\[(?:initvar|mvu[^\]]*)\]|变量(?:列表|更新规则|输出格式)/i.test(title)) return '变量定义或更新规则';
    if (dangerous(s) || /^\s*(?!\{\{)[{[]\s*["[{]/.test(s)) return '脚本、结构数据或动态模板';
    try {
      if (!/[\p{L}\p{N}]/u.test(mask(s).text.replace(/⟦T\d+⟧/g, ''))) return '只有占位符或符号';
    } catch (e) { return e.message; }
    return '';
  }
  const fields = {
    impersonation_prompt:'代写用户回复', new_chat_prompt:'新对话', new_group_chat_prompt:'新群聊',
    new_example_chat_prompt:'新示例对话', continue_nudge_prompt:'续写提醒', group_nudge_prompt:'群聊提醒',
    wi_format:'世界信息格式', scenario_format:'情景格式', personality_format:'性格格式'
  };
  function nameFields(entry) {
    return ['comment','name'].filter(k=>typeof entry[k]==='string'&&entry[k].trim());
  }
  function editPaths(row) {
    return [row.path,row.mirror,...(row.titleCopies||[])].filter(Boolean);
  }
  // An array index is not an identity. Only use it across copies when the
  // complete entries arrays are identical, including their order.
  function linkBooks(doc,other){
    const left=doc.rows.filter(r=>r.bookId!=null),right=other.rows.filter(r=>r.bookId!=null);
    // A book may call the same label "comment" or "name". Keep independent
    // secondary names separate, even when the title and body have equal text.
    const key=r=>id([r.bookId,!r.bookField?'content':r.secondaryName?'secondary':'title']);
    const stable=new Map();
    for(const r of right)if(r.stableBookId)stable.set(key(r),r);
    const positional=doc.bookEntries&&left.some(r=>r.positionalBookId)&&JSON.stringify(doc.bookEntries)===JSON.stringify(other.bookEntries);
    return new Map(left.map((r,i)=>{
      const dest=positional&&r.positionalBookId?right[i]:r.stableBookId?stable.get(key(r)):null;
      return [r,dest?.source===r.source?dest:null];
    }));
  }
  function parse(raw,rootCopy=false) {
    const {root, spans} = index(raw);
    if (!record(root)) throw Error('需要以对象开头的酒馆 JSON。');
    const rows = [], titles = [];
    let skipped = 0;
    const preset = Array.isArray(root.prompts);
    const pack = Array.isArray(root.data?.prompts) && !preset;
    const embedded = !rootCopy&&root.data?.character_book ? ['data','character_book'] : root.character_book ? ['character_book'] : [];
    const base = record(root.data) ? ['data'] : [];
    const role = at(root,base);
    const card = !preset && !pack && (embedded.length>0 || /^chara_card_v[23]$/.test(root.spec) ||
      (typeof role.name==='string' && typeof role.description==='string' && typeof role.first_mes==='string'));
    const book = card && !embedded.length ? {entries:[]} : at(root, embedded);
    if ((preset || pack) && book?.entries) throw Error('同时检测到预设和世界书，请拆分文件。');
    const name = preset && typeof root.name === 'string' ? root.name : '';
    if (preset && root.name != null && !name.trim()) throw Error('请先检查预设名称，避免导入空名称或非文本名称。');
    const kind = preset ? '聊天补全预设' : pack ? '提示词包' : card ? (embedded.length ? '角色卡与内嵌世界书' : '角色卡') : '独立世界书';
    function add(path, title, meta, extra = {}) {
      const source = at(root, path);
      if (typeof source !== 'string' || !source.trim()) { skipped++; return; }
      rows.push({path, title: String(title), source, meta, draft:'', error:'', locked:lock(title,source), ...extra});
    }
    if (preset || pack) {
      const base = pack ? ['data'] : [];
      const group = at(root, base);
      if (!Array.isArray(group.prompt_order) && !(pack && record(group.prompt_order))) throw Error('未找到 prompt_order，无法确认这是酒馆聊天补全预设。');
      group.prompts.forEach((p,i) => {
        if (!record(p) || p.marker) { skipped++; return; }
        add([...base,'prompts',i,'content'], p.name || p.identifier || '提示词 ' + (i+1), p.role || '提示词');
      });
      if (preset) for (const [field,title] of Object.entries(fields)) {
        if (Object.hasOwn(root,field)) add([field],title,'全局提示');
      }
    } else {
      if (!(Array.isArray(book?.entries) || record(book?.entries))) throw Error('暂只支持酒馆世界书、角色卡或聊天补全预设 JSON。');
      const mirror = book.originalData?.entries;
      const byId = new Map(), seen = new Set();
      if (mirror) {
        if (!Array.isArray(mirror)) throw Error('无法确认 originalData 镜像结构。');
        mirror.forEach((entry, i) => {
          if (entry?.id == null) return;
          const k = String(entry.id);
          byId.set(k, byId.has(k) ? null : i);
        });
      }
      const duplicates=new Set(),ids=new Set();
      for(const [key,entry] of Object.entries(book.entries)){
        const uid=String(entry?.uid??entry?.id??key);
        if(ids.has(uid))duplicates.add(uid);
        ids.add(uid);
      }
      for (const [key,entry] of Object.entries(book.entries)) {
        if (!record(entry)) { skipped++; continue; }
        const n = Array.isArray(book.entries) ? Number(key) : key;
        const uid = String(entry.uid ?? entry.id ?? key);
        const stableBookId=(!Array.isArray(book.entries)||entry.uid!=null||entry.id!=null)&&
          /^\d+$/.test(uid)&&Number.isSafeInteger(+uid)&&!duplicates.has(uid)&&
          (entry.uid==null||entry.id==null||String(entry.id)===uid);
        const positionalBookId=Array.isArray(book.entries)&&entry.uid==null&&entry.id==null&&!duplicates.has(uid);
        const extra = {bookId:uid,stableBookId,positionalBookId,keys:[entry.key ?? entry.keys,entry.keysecondary ?? entry.secondary_keys].filter(Array.isArray).flat().filter(x=>typeof x==='string')};
        const path=[...embedded,'entries',n];
        let original;
        if (mirror) {
          const i = byId.get(uid);
          if (seen.has(uid) || i == null || mirror[i].content !== entry.content) throw Error('世界书与 originalData 镜像无法一一对应，请先核对条目 ' + uid + '。');
          seen.add(uid);
          original = [...embedded,'originalData','entries',i];
        }
        const state = entry.disable || entry.enabled === false ? '已停用' : entry.constant ? '常驻' : '关键词';
        const names=nameFields(entry);
        add([...path,'content'],names.length?entry[names[0]]:extra.keys[0] || '条目 ' + uid,state,
          original?{...extra,mirror:[...original,'content']}:extra);
        for (const [i,field] of names.entries()) {
          const source=entry[field];
          if(i && source===entry[names[0]])continue;
          // Translate identical labels once. Only synchronize existing fields
          // with the same source, never create a name from a trigger word.
          const titleCopies=[];
          if(!i && names.length===2 && entry.name===source)titleCopies.push([...path,'name']);
          if(original){
            const other=at(root,original);
            for(const k of nameFields(other))if(other[k]===source)titleCopies.push([...original,k]);
          }
          titles.push([[...path,field],source,'条目名',{...extra,bookField:field,secondaryName:i>0,titleCopies}]);
        }
      }
    }
    // Append card fields to keep old progress indices for the book stable.
    const segments=[];
    if(card) {
      const labels={description:'角色描述',personality:'性格',scenario:'情景',first_mes:'开场白',mes_example:'对话示例',
        creator_notes:'作者备注',system_prompt:'系统提示',post_history_instructions:'历史后指令'};
      for(const [k,title] of Object.entries(labels)){
        if(typeof role[k]!=='string')continue;
        const mirror=base.length && root[k]===role[k]?[k]:undefined;
        add([...base,k],title,'角色卡',{mirror});
      }
      for (const k of ['alternate_greetings','group_only_greetings']) {
        if(Array.isArray(role[k]))role[k].forEach((_,i)=>add([...base,k,i],(k==='alternate_greetings'?'备选开场':'群聊开场')+' '+(i+1),'角色卡'));
      }
      if(typeof role.extensions?.depth_prompt?.prompt==='string')add([...base,'extensions','depth_prompt','prompt'],'深度提示','角色卡');
      if(typeof role.name==='string'&&!lock('',role.name))segments.push(mask(role.name).text);
    }
    // Preserve old progress indices for both book content and character fields.
    for(const args of titles)add(...args);
    const includedTitles=new Set();
    for(const r of rows.filter(r=>!r.locked).sort((a,b)=>Number(b.meta==='角色卡')-Number(a.meta==='角色卡'))){
      if(r.bookField&&includedTitles.has(r.source))continue;
      const title=r.bookField||lock('',r.title)?'':mask(r.title).text;
      if(r.bookId!=null&&title)includedTitles.add(r.title);
      segments.push((title?title+'\n':'')+mask(r.source).text.replace(/⟦T\d+⟧/g,' '));
    }
    if (!rows.length) throw Error('未找到可显示的正文。已跳过空内容和系统标记。');
    const doc={raw, rows, spans, name, kind, skipped, preset, pack, segments, card};
    if(rows.some(r=>r.positionalBookId))doc.bookEntries=book.entries;
    if(!rootCopy&&root.character_book&&root.data?.character_book){
      const twin=parse(raw,true),links=linkBooks(doc,twin);
      for(const [r,t] of links){
        if(!t||t.locked)r.twinConflict=true;
        else r.twinPaths=editPaths(t);
      }
    }
    return doc;
  }
  function build(doc, newName) {
    const edits = [];
    function replace(path, value) {
      const span = doc.spans.get(id(path));
      if (!span) throw Error('找不到原文位置。');
      edits.push({path,value,start:span[0],end:span[1]});
    }
    if (newName && doc.name && newName !== doc.name) replace(['name'], newName);
    for (const r of doc.rows) {
      if (!r.draft || r.source === r.draft) continue;
      const issue = r.locked || check(r.source, r.draft);
      if (issue) throw Error(r.title + ' · ' + issue);
      if(r.twinConflict)throw Error('根级与 data 内的世界书条目无法一致匹配，请核对 '+r.title+'。');
      for(const path of editPaths(r))replace(path,r.draft);
      for(const path of r.twinPaths||[])replace(path,r.draft);
    }
    let out = '', prev = 0;
    for (const e of edits.sort((a,b)=>a.start-b.start)) {
      if (e.start < prev) throw Error('定位冲突，已停止导出。');
      out += doc.raw.slice(prev,e.start) + JSON.stringify(e.value);
      prev = e.end;
    }
    out += doc.raw.slice(prev);
    const readback = JSON.parse(out.replace(/^\uFEFF/,''));
    for (const e of edits) if (at(readback,e.path) !== e.value) throw Error('译文回读失败。');
    return out;
  }
  // Prevent short names (Ann) from being sent to search on unrelated
  // substring hits (annual). East Asian scripts don't require spaces.
  function termHit(lowerText,term) {
    const needle=term.trim().toLowerCase();
    if(!needle)return false;
    const word=/[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}_]/u;
    function matches(form){
      for(let i=lowerText.indexOf(form);i>=0;i=lowerText.indexOf(form,i+1)){
        if(word.test(form[0])&&word.test(lowerText[i-1]||''))continue;
        if(word.test(form.at(-1))&&word.test(lowerText[i+form.length]||''))continue;
        return true;
      }
      return false;
    }
    if(matches(needle))return true;
    // Only inflect the last complete English word, never an ID or substring.
    if(!/(?:^|[ -])[a-z]{3,}$/.test(needle))return false;
    if(/[^aeiou]y$/.test(needle))return matches(needle.slice(0,-1)+'ies');
    return matches(needle+(/(?:s|x|z|ch|sh)$/.test(needle)?'es':'s'));
  }
  return {parse, build, mask, restore, check, termHit, index, linkBooks, nameFields};
})();
if (typeof module !== 'undefined') module.exports = Ink;





