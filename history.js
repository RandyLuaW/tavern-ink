'use strict';
window.HistoryView=(()=>{
  function add(parent,tag,caption='',cls=''){
    const el=document.createElement(tag);
    el.textContent=caption;el.className=cls;parent.append(el);return el;
  }
  function render(container,versions,actions){
    const prior=container.querySelector('input')?.value||'';
    container.replaceChildren();
    const groups=new Map();
    for(const v of versions){
      if(!groups.has(v.family))groups.set(v.family,[]);
      groups.get(v.family).push(v);
    }
    const top=add(container,'div','','recentHead');
    add(top,'h2','历史项目');
    const count=add(top,'small',String(groups.size));
    add(top,'div','','grow');
    const search=add(top,'input');
    search.type='search';search.value=prior;search.placeholder='搜索项目或版本';search.setAttribute('aria-label',search.placeholder);
    const list=add(container,'div','','recentList');
    function line(parent,v,latest){
      const content=add(parent,'div','','recentLine');
      const meta=add(content,'div','','grow');
      const b=add(meta,'button',v.file,'recentName');b.onclick=()=>actions.open(v.id);
      add(meta,'p',(v.demo?'示例 · ':'')+'v'+v.version+(v.from?'（基于 v'+v.from+'）':'')+' · '+v.kind+' · '+new Date(v.updated).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}));
      const stats=add(content,'div','','recentStats');
      add(stats,'span',v.done+' / '+v.total+' 已译　'+v.termCount+' 术语');
      const bar=add(stats,'progress');bar.max=v.total||1;bar.value=v.done;
      const controls=add(content,'div','','recentActions');
      const open=add(controls,'button',latest?'继续翻译':'打开旧版',latest?'primary':'');
      open.onclick=b.onclick;
      add(controls,'button','导入新版').onclick=()=>actions.upgrade(v.id);
      const del=add(controls,'button','删除','bare');del.title='只删除此版本';
      del.onclick=()=>actions.remove(v.id);
    }
    function filter(){
      list.replaceChildren();
      const q=search.value.trim().toLowerCase();
      for(const family of groups.values()){
        if(!family.some(v=>(v.file+' '+v.kind+' v'+v.version).toLowerCase().includes(q)))continue;
        family.sort((a,b)=>b.version-a.version);
        const item=add(list,'div','','recentItem');
        line(item,family[0],true);
        if(family.length>1){
          const detail=add(item,'details');
          add(detail,'summary','查看 '+(family.length-1)+' 个旧版本');
          for(const v of family.slice(1))line(detail,v,false);
          if(q)detail.open=true;
        }
      }
      count.textContent=q?list.childElementCount+' / '+groups.size:String(groups.size);
      if(!list.childElementCount)add(list,'p',q?'没有匹配的项目。':'打开文件后，原稿和译文会自动保存在这里。下次用「导入新版」沿用已完成的翻译。','recentEmpty');
    }
    search.oninput=filter;filter();
  }
  return {render};
})();
