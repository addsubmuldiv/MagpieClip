import {clipHost,draftHost} from "../desktop/clip";
import {createDraftLibrary,draftMarkdown} from "../core/draft-library.js";
import {autoDraft,watchClose,closeWindow,confirmClose} from "../clip/draft-guard";
import "./drafts.css";

const $=id=>document.getElementById(id);
function node(tag,text,cls) {
  const el=document.createElement(tag);
  if(text!=null)el.textContent=text;
  if(cls)el.className=cls;
  return el;
}
export function mountDrafts({notify,resume,page}){
  const link=$("drafts"),d=page(link,"本机草稿");
  const settings=node("button","摘录与草稿设置","link"),box=node("div"),error=node("section");
  settings.id="draftSettings";error.setAttribute("role","alert");
  d.content.id="draftBox";
  d.content.append(settings,error,box);
  const drafts=createDraftLibrary(draftHost);
  let editing,readValues,closing=false;
  const state=$("draftState");
  const editor=$("write");
  const report=e=>{error.textContent=String(e).replace(/^Error: /,"");};
  const action=(label,fn,cls)=>{
    const b=node("button",label,cls);
    b.type="button";
    b.onclick=async()=>{
      b.disabled=true;
      error.textContent="";
      try{await fn(b);}
      catch(e){if(d.open)report(e);else notify(String(e));}
      finally{b.disabled=false;}
    };
    return b;
  };
  function draw(rows,identity){
    box.replaceChildren();
    if(!rows.length)box.append(node("p","还没有未完成的草稿。"));
    for(const item of rows){
      const args={identity,id:item.id};
      const line=node("div",null,"draftLine");
      const heading=node("div");
      heading.append(node("b",item.title||"未命名草稿"),node("small",(item.editing?"编辑摘录":"新摘录")+" · "+new Date(item.updated).toLocaleString()));
      line.append(heading);
      const body=node("div",null,"draftBody");
      if(item.active)line.append(node("small","正在编辑"));
      else {
        if(item.editing)line.append(action("查看",async b=>{
          if(body.hasChildNodes()){body.replaceChildren();b.textContent="查看";return;}
          const preview=await drafts.preview(args);
          if(!preview||!d.open)return;
          body.append(node("pre",preview.content),action("导出修改内容",async()=>{
            if(await preview.exportCopy())error.textContent="已导出修改内容。";
          }));
          b.textContent="收起";
        }));
        line.append(action("继续编辑",async()=>{
          const row=await drafts.resume(args);
          if(row&&d.open)await resume(row);
          await refresh();
        },"link"),action("删除",async b=>{
          if(b.textContent==="删除"){b.textContent="确认删除";error.textContent="仅删除这份本机草稿，无法撤销。";return;}
          await drafts.remove(args);
          await refresh();
        },"danger"));
      }
      box.append(line,body);
    }
  }
  async function refresh(){
    try{
      const info=await drafts.refresh(!d.open);
      if(!info)return;
      link.querySelector("small").textContent=info.count||"";
      if(d.open){
        error.textContent=info.skipped?"有 "+info.skipped+" 份草稿无法读取。":"";
        draw(info.rows,info.identity);
      }
    }catch(e){if(d.open)report(e);}
  }
  link.onclick=()=>{
    error.textContent="";
    box.replaceChildren();
    d.show();
    refresh();
  };
  $("draftSettings").onclick=()=>clipHost.settings("clips").catch(report);

  async function close(){
    if(closing||$("writeSave").disabled||document.querySelector(".draftConfirm[open]")){
      await closeWindow(true);
      if($("writeSave").disabled)notify("正在保存，请稍后退出。");
      return;
    }
    if(!editor.open||!editing?.dirty){await closeWindow();return;}
    closing=true;
    try{await confirmClose(editing,()=>draftMarkdown(readValues(),true),()=>editor.querySelector("form").requestSubmit());}
    finally{closing=false;}
  }
  void watchClose(close).catch(e=>notify(String(e)));
  void draftHost.onChanged(refresh);
  refresh();
  editor.querySelector("form").addEventListener("input",()=>editing?.changed());
  editor.addEventListener("close",()=>{editing=undefined;readValues=undefined;});
  return {
    edit(n,values,previousId){
      readValues=values;
      state.textContent="";
      const scope=()=>drafts.scope(n.identity);
      editing=autoDraft(state,values,scope,n.name,n.version,previousId);
    },
    changed(){ editing?.changed(); },
    async clear(){ await editing?.clear(); },
    async keep(){ await editing?.keep(); await refresh(); },
    refresh,reset(){drafts.reset();box.replaceChildren();link.querySelector("small").textContent="";}
  };
}
