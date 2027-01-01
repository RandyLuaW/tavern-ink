'use strict';
// SillyTavern PNG tEXt chunks. Leave all image and unrelated metadata bytes alone.
const Cards=(()=>{
  const encoder=new TextEncoder();
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  const table=Uint32Array.from({length:256},(_,n)=>{
    for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;
    return n;
  });
  function crc(bytes){
    let c=-1;
    for(const b of bytes)c=table[(c^b)&255]^(c>>>8);
    return (c^-1)>>>0;
  }
  function chunk(key,raw){
    let binary='';
    const bytes=encoder.encode(raw);
    for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
    const payload=encoder.encode('tEXt'+key+'\0'+btoa(binary));
    const out=new Uint8Array(payload.length+8),view=new DataView(out.buffer);
    out.set(payload,4);
    view.setUint32(0,payload.length-4);
    view.setUint32(payload.length+4,crc(payload));
    return out;
  }
  function parse(buffer,preferredRaw){
    const bytes=new Uint8Array(buffer), view=new DataView(buffer);
    if(bytes.slice(0,8).join()!=='137,80,78,71,13,10,26,10')throw Error('PNG 文件头无效。');
    const parts=[];
    let ended=false;
    for(let pos=8;pos+12<=bytes.length;){
      const end=pos+12+view.getUint32(pos);
      if(end>bytes.length)break;
      const type=String.fromCharCode(...bytes.subarray(pos+4,pos+8));
      if(type==='IEND'){ended=true;break}
      if(type==='tEXt'){
        const key=String.fromCharCode(...bytes.subarray(pos+8,pos+14)).split('\0')[0];
        if(['chara','ccv3'].includes(key.toLowerCase())&&bytes[pos+8+key.length]===0){
          if(crc(bytes.subarray(pos+4,end-4))!==view.getUint32(end-4))throw Error('角色卡数据校验失败。');
          const binary=atob(decoder.decode(bytes.subarray(pos+9+key.length,end-4)));
          const raw=decoder.decode(Uint8Array.from(binary,c=>c.charCodeAt(0)));
          parts.push({key,raw,pos,end});
        }
      }
      pos=end;
    }
    if(!ended||!parts.length)throw Error('未找到完整的 chara 或 ccv3 角色卡。');
    const standard=parts.find(p=>p.key.toLowerCase()==='ccv3')||parts[0];
    const primary=preferredRaw===undefined?standard:parts.find(p=>p.raw===preferredRaw);
    if(!primary)throw Error('未找到历史项目使用的角色数据。');
    function build(doc,output,ink,transform){
      const spans=[];let prev=0;
      for(const p of parts){
        let raw=output;
        if(p!==primary&&p.raw!==primary.raw){
          const alt=ink.parse(p.raw);
          const links=ink.linkBooks(doc,alt);
          const paths=new Map(alt.rows.map(t=>[JSON.stringify(t.path),t]));
          for(const r of doc.rows.filter(r=>r.draft&&r.draft!==r.source)){
            const dest=r.bookId!=null?links.get(r):paths.get(JSON.stringify(r.path));
            if(!dest&&r.path.includes('group_only_greetings'))continue;
            if(!dest||dest.source!==r.source)throw Error('PNG 中两份角色数据不一致。请将副本后缀改为 .json 导出主版本。');
            dest.draft=r.draft;
          }
          raw=ink.build(alt);
        }
        if(transform)raw=transform(raw,p.key);
        spans.push(bytes.subarray(prev,p.pos),raw===p.raw?bytes.subarray(p.pos,p.end):chunk(p.key,raw));
        prev=p.end;
      }
      return new Blob([...spans,bytes.subarray(prev)],{type:'image/png'});
    }
    return {raw:primary.raw,build,historical:primary!==standard,alternates:parts.filter(p=>p!==primary).map(({key,raw})=>({key,raw}))};
  }
  return {parse,chunk};
})();
if(typeof module!=='undefined')module.exports=Cards;
