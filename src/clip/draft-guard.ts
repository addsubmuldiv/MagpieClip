import {createDraftWriter,type Options,type Entry} from "../core/drafts.js";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./draft-guard.css";

type Fields = Record<string,string>;
export type {Entry};

export function draftId(){
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b=>b.toString(16).padStart(2,"0")).join("");
}

export function autoDraft(status:HTMLElement, data:()=>Fields, scope:()=>Promise<Options>,
                          name="", version="", previousId="") {
  const id=previousId||draftId();
  return createDraftWriter({
    id,name,version,data,scope,recovered:!!previousId,
    store:record=>invoke<void>("draft_store",{record}),
    remove:args=>invoke<void>("draft_delete",args),
    notify:message=>{status.textContent=message;},
  });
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
