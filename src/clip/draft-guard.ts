import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./draft-guard.css";

type Fields = Record<string,string>;
type Options = { enabled:boolean; identity:string };
export type Entry = { id:string; identity:string; name:string; version:string; values:Fields };

export function draftId(){
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b=>b.toString(16).padStart(2,"0")).join("");
}

// 同一草稿只有一个写入队列。正式保存或放弃时等待已提交的写入，防止迟到的自动保存让草稿复活。
export function autoDraft(status:HTMLElement, data:()=>Fields, scope:()=>Promise<Options>,
                          name="", version="", previousId="") {
  const id=previousId||draftId();
  let generation=0, written=0, dirty=!!previousId, timer=0, closed=false;
  let pending=Promise.resolve(), stored=!!previousId;
  if (previousId) status.textContent="已恢复本机草稿";
  const write=async(serial:number)=>{
    const {identity,enabled}=await scope();
    if(closed||serial!==generation||!dirty)return;
    if(!enabled) throw Error("本机草稿已关闭，退出前请保存。");
    if(stored&&serial===written)return;
    await invoke("draft_store",{record:{id,identity,name,version,values:data(),updated:0}});
    written=serial;
    stored=true;
    if(serial===generation&&!closed)status.textContent="草稿已存本机";
  };
  function flush(){
    window.clearTimeout(timer);
    const serial=generation;
    const job=pending.then(()=>write(serial));
    pending=job.catch(err=>{
      if(serial===generation&&!closed)status.textContent=String(err).replace(/^Error: /,"");
    });
    return job;
  }
  function changed(){
    if(closed)return;
    dirty=true;
    generation++;
    window.clearTimeout(timer);
    status.textContent="尚未保存";
    timer=window.setTimeout(()=>{void flush().catch(()=>{});},800);
  }
  async function clear(){
    window.clearTimeout(timer);
    closed=true;
    await pending;
    if(stored) {
      try{await invoke("draft_delete",{id,identity:(await scope()).identity});}
      catch(e){closed=false;throw e;}
    }
    dirty=false;
    status.textContent="";
  }
  async function keep(){
    do { await flush(); } while(dirty&&!closed&&written!==generation);
    if(!stored)throw Error("请先填写内容。");
    closed=true;
    window.clearTimeout(timer);
  }
  return {changed,clear,keep,flush,get dirty(){return dirty;}};
}

export type AutoDraft = ReturnType<typeof autoDraft>;

export const queryDrafts = ()=>invoke<Options>("draft_options");

export async function watchClose(close:()=>Promise<void>) {
  // 仅接收本窗口关闭请求。全局监听会在关闭一个窗口时误关其他窗口。
  await getCurrentWindow().listen("draft-close",()=>{void close();});
  return queryDrafts();
}

export function closeWindow(cancel=false) {
  return invoke<void>("draft_close",{cancel});
}

// 系统关窗和退出都等当前窗口处理完毕。用户在禁用本机暂存时也能先导出、继续编辑或明确放弃。
export async function confirmClose(writer: AutoDraft, exportText:()=>string, save:()=>void) {
  const dialog=document.createElement("dialog");
  dialog.className="draftConfirm";
  dialog.innerHTML='<h2>保留未完成的内容？</h2><p role="status"></p><div><button class="giveUp">放弃修改…</button><button>导出副本</button><button autofocus>继续编辑</button><button class="keep">保留并关闭</button><button class="save">保存摘录</button></div>';
  const [discard,copy,back,keep,submit]=dialog.querySelectorAll("button");
  const note=dialog.querySelector("p")!;
  document.body.append(dialog);
  dialog.showModal();
  let busy=false;
  const setBusy=(value:boolean)=>{
    busy=value;
    for(const button of dialog.querySelectorAll("button"))button.disabled=value;
  };
  const error=(e:unknown)=>{note.textContent=String(e).replace(/^Error: /,"");};
  note.textContent="正在检查草稿…";
  setBusy(true);
  dialog.oncancel=e=>{e.preventDefault();if(!busy)back.click();};
  const finish=async(cancel:boolean)=>{
    await closeWindow(cancel);
    dialog.close();
    dialog.remove();
  };
  try {
    await writer.flush();
    note.textContent="草稿已保存在本机。关闭后可从知识库的「草稿」继续编辑。";
    submit.hidden=true;
  }catch(e){error(e);keep.hidden=true;}
  setBusy(false);
  function action(fn:()=>Promise<void>){
    return async()=>{
      if(busy)return;
      setBusy(true);
      try{await fn();}
      catch(e){error(e);}
      finally{setBusy(false);}
    };
  }
  back.onclick=action(()=>finish(true));
  submit.onclick=action(async()=>{await finish(true);save();});
  copy.onclick=action(async()=>{
    if(await invoke<boolean>("draft_export",{content:exportText()}))note.textContent="副本已导出，当前窗口仍保留原内容。";
  });
  keep.onclick=action(async()=>{await writer.keep();await finish(false);});
  discard.onclick=action(async()=>{
    if(discard.textContent!=="确认放弃"){
      discard.textContent="确认放弃";
      note.textContent="将删除这份本机草稿，尚未保存的修改无法恢复。";
      return;
    }
    await writer.clear();
    await finish(false);
  });
}
