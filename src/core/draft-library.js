import {photoMark,photoParts} from "./inline-photos.js";
export function draftMarkdown(v, exporting=false) {
  const front=["title","source","summary","tags"].map(k=>k+": "+JSON.stringify(k==="tags"?v.tags.split(/[,，、]/).map(t=>t.trim()).filter(Boolean):v[k]||""));
  // 编辑草稿只持有新增附件，导出改动时不能把原图的编号指向另一张图。
  let body=v.body;
  if(exporting){
    const count=Number(v.originalCount||0);
    const added=JSON.parse(v.addedPhotos||"[]");
    if(!Array.isArray(added)||!Number.isInteger(count)||count<0||count+added.length>8)throw Error("草稿中的图片信息不完整。");
    if(added.length)front.push("images: "+JSON.stringify(added));
    if(v.magpieOriginal)front.push("magpieOriginal: "+JSON.stringify(v.magpieOriginal));
    if(count)body=photoParts(body,count+added.length).map(({image,text})=>
      image===undefined?text:image<count?"（原记录图片 "+(image+1)+"）":photoMark(image-count)).join("");
  }
  return "---\n"+front.join("\n")+"\n---\n\n"+(v.thought?"## 我的想法\n\n"+v.thought+"\n\n":"")+"## 摘录\n\n"+body;
}

export function resolveEdit(entry,{identity,notes,readOnly}){
  if(identity!==entry.identity||readOnly)throw Error("请先连接草稿所属的知识库。");
  const note=notes.find(x=>x.name===entry.name&&!x.trash);
  if(!note)throw Error("原文件不在当前位置，可查看草稿并导出。");
  return {note,conflict:note.version!==entry.version};
}

// 列表请求有先后顺序。切库或刷新后，旧列表的操作和异步返回都不能作用于新库。
export function createDraftLibrary(host){
  let sequence=0,identity="";
  function reset(){sequence++;identity="";}
  async function refresh(summary=false){
    const token=++sequence;
    try{
      const info=await host.list(summary);
      if(token!==sequence)return;
      identity=info.identity;
      const rows=[...(info.rows||[])].sort((a,b)=>b.updated-a.updated);
      return {...info,rows,count:info.count??rows.length};
    }catch(error){if(token===sequence)throw error;}
  }
  function verify(key){
    if(!identity||key.identity!==identity)throw Error("知识库已切换，请刷新草稿。");
  }
  async function resume(key){
    verify(key);
    const row=await host.resume(key);
    verify(key);
    if(row&&(row.id!==key.id||row.identity!==key.identity))throw Error("草稿已变更，请刷新后重试。");
    return row;
  }
  async function preview(key){
    const row=await resume(key);
    if(!row)return;
    const content=draftMarkdown(row.values);
    return {content,exportCopy:()=>{verify(key);return host.exportText(draftMarkdown(row.values,true));}};
  }
  async function remove(key){verify(key);await host.remove(key);}
  async function scope(expected){
    const opts=await host.options();
    if(expected&&expected!==opts.identity)throw Error("知识库已切换，请先导出修改内容。");
    return opts;
  }
  return {refresh,resume,remove,preview,scope,reset};
}
