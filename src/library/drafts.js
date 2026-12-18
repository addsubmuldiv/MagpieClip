import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {autoDraft,queryDrafts,watchClose,closeWindow,confirmClose} from "../clip/draft-guard";
import "./drafts.css";

const $=id=>document.getElementById(id);
function node(tag,text,cls) {
  const el=document.createElement(tag);
  if(text!=null)el.textContent=text;
  if(cls)el.className=cls;
  return el;
}
function markdown(v) {
  const front=["title","source","summary","tags"].map(k=>k+": "+JSON.stringify(k==="tags"?v.tags.split(/[,，、]/).map(t=>t.trim()).filter(Boolean):v[k]||""));
  return "---\n"+front.join("\n")+"\n---\n\n"+(v.thought?"## 我的想法\n\n"+v.thought+"\n\n":"")+"## 摘录\n\n"+v.body;
}

export function mountDrafts({notify,resume}){
  const link=$("drafts"), d=node("dialog");
  d.id="draftBox";
  d.innerHTML='<header><h2>本机草稿</h2><button type="button">关闭</button></header><label><input type="checkbox"> 在这台设备自动暂存当前知识库的草稿</label><small>修改后会将正文和附图存到本机，供重启后继续编辑。关闭暂存不会删除已有草稿。</small><section role="alert"></section><div></div>';
  document.body.append(d);
  const box=d.querySelector("div"),error=d.querySelector("section"),policy=d.querySelector("input");
  d.querySelector("button").onclick=()=>d.close();
  let identity="", editing, readValues, request=0, closing=false;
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
      catch(e){report(e);if(!d.open&&!document.querySelector("dialog[open]"))d.showModal();}
      finally{b.disabled=false;}
    };
    return b;
  };
  function draw(rows){
    box.replaceChildren();
    if(!rows.length)box.append(node("p","还没有未完成的草稿。"));
    for(const item of rows.sort((a,b)=>b.updated-a.updated)){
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
          const row=await invoke("draft_resume",args);
          const raw=markdown(row.values);
          body.append(node("pre",raw),action("导出修改内容",async()=>{
            if(await invoke("draft_export",{content:raw}))error.textContent="已导出修改内容。";
          }));
          b.textContent="收起";
        }));
        line.append(action("继续编辑",async()=>{
          const row=await invoke("draft_resume",args);
          d.close();
          if(row)await resume(row);
          await refresh();
        },"link"),action("删除",async b=>{
          if(b.textContent==="删除"){b.textContent="确认删除";error.textContent="仅删除这份本机草稿，无法撤销。";return;}
          await invoke("draft_delete",args);
          await refresh();
        },"danger"));
      }
      box.append(line,body);
    }
  }
  async function refresh(){
    const seq=++request;
    try{
      const info=await invoke("draft_list",{summary:!d.open});
      if(seq!==request)return;
      identity=info.identity;
      policy.checked=info.enabled;
      link.querySelector("small").textContent=(info.count??info.rows.length)||"";
      if(d.open){
        error.textContent=info.skipped?"有 "+info.skipped+" 份草稿无法读取。":"";
        draw(info.rows);
      }
    }catch(e){if(d.open)report(e);}
  }
  link.onclick=()=>{
    error.textContent="";
    box.replaceChildren();
    d.showModal();
    refresh();
  };
  policy.onchange=async()=>{
    policy.disabled=true;
    try{await invoke("draft_options",{enabled:policy.checked,identity});}
    catch(e){policy.checked=!policy.checked;report(e);}
    finally{policy.disabled=false;}
  };

  async function close(){
    if(closing||$("writeSave").disabled||document.querySelector(".draftConfirm[open]")){
      await closeWindow(true);
      if($("writeSave").disabled)notify("正在保存，请稍后退出。");
      return;
    }
    if(!editor.open||!editing?.dirty){await closeWindow();return;}
    closing=true;
    try{await confirmClose(editing,()=>markdown(readValues()),()=>editor.querySelector("form").requestSubmit());}
    finally{closing=false;}
  }
  void watchClose(close).catch(e=>notify(String(e)));
  void listen("drafts-changed",refresh);
  refresh();
  editor.querySelector("form").addEventListener("input",()=>editing?.changed());
  editor.addEventListener("close",()=>{editing=undefined;readValues=undefined;});
  return {
    edit(n,values,previousId){
      readValues=values;
      state.textContent="";
      const scope=async()=>{
        const opts=await queryDrafts();
        if(n.identity&&n.identity!==opts.identity)throw Error("知识库已切换，请先导出修改内容。");
        return opts;
      };
      editing=autoDraft(state,values,scope,n.name,n.version,previousId);
    },
    changed(){ editing?.changed(); },
    async clear(){ await editing?.clear(); },
    async keep(){ await editing?.keep(); await refresh(); },
    refresh
  };
}
