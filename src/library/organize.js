import {Channel,invoke} from "@tauri-apps/api/core";
import {draftId} from "../clip/draft-guard";
import {metadataPrompt,parseMetadata} from "../shared/clipMetadata";
import {getOptions} from "../shared/organizeOptions";
import {key,split} from "./notes";
import "./organize.css";

const $=id=>document.getElementById(id);
const fields={summary:"摘要",layout:"调整排版",polish:"润色正文（仅本次）",bold:"加粗关键词",highlight:"高亮关键句",tags:"补充标签",title:"更新标题"};
const reason=e=>String(e).replace(/^Error: /,"");
function el(tag,text){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  return node;
}
function checkbox(label,checked,onChange){
  const wrap=el("label"),box=el("input");
  box.type="checkbox";box.checked=checked;
  box.onchange=()=>onChange(box.checked);
  wrap.append(box,label);
  return wrap;
}

// 每次请求只发送这一条正文。模型产生的标注只能由本地匹配原文后应用。
export function generate(note,options,model,signal){
  const request=draftId(),channel=new Channel();
  return new Promise((resolve,reject)=>{
    let output="",done=false;
    function finish(error){
      if(done)return;
      done=true;
      clearTimeout(timer);
      signal.removeEventListener("abort",abort);
      if(error){reject(error);return;}
      try{
        const data=parseMetadata(output,note.body,options);
        const changes={};
        if(options.title&&data.title&&data.title!==note.title)changes.title=data.title;
        if(options.summary&&data.summary&&(data.summary!==note.summary||options.position!==(note.summaryPosition||"top"))){
          changes.summary=data.summary;
          changes.summaryPosition=options.position;
        }
        if((options.layout||options.polish||options.bold||options.highlight)&&data.body&&data.body!==note.body)changes.body=data.body;
        if(options.tags&&data.tags?.length){
          const tags=Array.isArray(note.tags)?note.tags:split(note.tags||"");
          const known=new Set(tags.map(key)),more=data.tags.filter(tag=>!known.has(key(tag)));
          if(more.length)changes.tags=[...tags,...more];
        }
        resolve(changes);
      }catch(e){reject(Error("无法读取模型结果，请重试。"+reason(e)));}
    }
    function abort(){
      invoke("library_cancel",{request}).catch(()=>{});
      finish(Error(signal.aborted?"已停止":"生成超时，请检查模型设置。"));
    }
    const timer=setTimeout(abort,60000);
    signal.addEventListener("abort",abort,{once:true});
    channel.onmessage=msg=>{
      if(done)return;
      if(msg.type==="delta")output+=msg.content;
      if(msg.type==="error")finish(Error(msg.message||"生成失败"));
      if(msg.type==="done")finish();
    };
    invoke("library_generate",{request,provider:model.id,model:model.model,channel,messages:[
      {role:"system",content:metadataPrompt(options)},
      {role:"user",content:Array.from(note.body.slice(0,32000)).slice(0,16000).join("")}
    ]}).catch(e=>finish(Error(reason(e))));
  });
}

function describe(note,changes){
  const panel=el("div");
  for(const [field,label] of [["title","标题"],["summary","摘要"],["tags","标签"]]){
    if(!(field in changes))continue;
    panel.append(el("b",label),el("p",field==="tags"?changes.tags.join("，"):changes[field]));
  }
  if(changes.body){
    const diff=el("div");
    diff.className="aiCompare";
    for(const [label,body] of [["原文",note.body],["整理后",changes.body]]){
      const column=el("div");
      column.append(el("b",label),el("p",body));
      diff.append(column);
    }
    panel.append(diff);
  }
  return panel;
}

function open(rows,apply,editing){
  const dialog=$("suggestion"),preview=$("aiResult"),confirm=$("runAI"),settings=$("openModel");
  const notice=$("aiNotice"),cancel=$("cancelAI"),choices=el("div");
  const options={layout:true,...getOptions(),polish:false};
  if(!editing)options.title=false;
  const targets=rows.filter(n=>n.body.trim());
  let model,controller,phase="setup",token=0;
  const selected=new Set();
  const warning=el("p","润色会改写原句。请对照原文核实数据、术语和结论。");
  warning.className="aiWarning";
  function update(){
    warning.hidden=!options.polish;
    if(phase==="review"){
      confirm.textContent=editing?"应用到编辑器":"应用所选 · "+selected.size;
      confirm.disabled=!selected.size;
    }else if(phase==="setup"){
      confirm.textContent=model?.ready?"生成预览":"重新检查";
      confirm.disabled=!targets.length||!Object.keys(fields).some(k=>options[k]);
    }
  }
  async function inspect(){
    if(phase!=="setup")return;
    const id=++token;
    confirm.disabled=true;
    try{
      const next=await invoke("library_model");
      if(id!==token||phase!=="setup")return;
      model=next;
      notice.textContent=!targets.length?"所选摘录没有正文。可先识别图片文字。":model?.ready?
        "将 "+targets.length+" 条正文分别发送至 "+model.name+" · "+model.model+"，每条最多 16,000 字。仅应用勾选的结果。"+
        (targets.length<rows.length?"跳过 "+(rows.length-targets.length)+" 条无正文摘录。":""):
        "请在模型设置中配置默认模型，返回后可以继续。";
    }catch(e){
      if(id!==token||phase!=="setup")return;
      model=null;notice.textContent=reason(e);
    }
    update();
  }
  function close(){
    if(phase==="saving")return;
    phase="closed";controller?.abort();
    window.removeEventListener("focus",inspect);
    dialog.close();
  }
  function stop(){
    if(phase==="running"){controller.abort();return;}
    close();
  }
  dialog.querySelector("h2").textContent=rows.length>1?"批量 AI 整理 · "+rows.length+" 条":"AI 智能整理";
  choices.className="aiChoices";
  for(const [field,label] of Object.entries(fields)){
    choices.append(checkbox(label,options[field],on=>{options[field]=on;update();}));
  }
  const position=el("select");
  position.setAttribute("aria-label","摘要位置");
  position.append(new Option("摘要置顶","top"),new Option("摘要置底","bottom"));
  position.value=options.position;
  position.onchange=()=>{options.position=position.value;};
  const density=el("select");
  density.setAttribute("aria-label","标注密度");
  density.append(new Option("精简标注","low"),new Option("适中标注","medium"),new Option("详细标注","high"));
  density.value=options.density;
  density.onchange=()=>{options.density=density.value;};
  const defaults=el("button","设置默认选项");
  defaults.className="link";
  defaults.title="设置以后每次整理的默认选项，不改变本次选择";
  defaults.onclick=()=>invoke("open_settings",{page:"organize"}).catch(e=>{notice.textContent=reason(e);});
  choices.append(position,density,defaults,warning);
  warning.hidden=true;
  preview.replaceChildren(choices);
  settings.hidden=false;cancel.disabled=false;cancel.textContent="取消";
  settings.onclick=()=>invoke("open_settings",{page:"model"}).catch(e=>{notice.textContent=reason(e);});
  cancel.onclick=stop;
  dialog.oncancel=e=>{e.preventDefault();stop();};
  dialog.onclose=()=>{phase="closed";controller?.abort();window.removeEventListener("focus",inspect);};
  window.addEventListener("focus",inspect);
  dialog.showModal();
  notice.textContent="正在检查模型设置…";
  inspect();
  confirm.onclick=async()=>{
    if(phase==="review"){
      phase="saving";confirm.disabled=cancel.disabled=true;
      try{await apply([...selected]);phase="saved";close();}
      catch(e){notice.textContent=reason(e);phase="review";cancel.disabled=false;update();}
      return;
    }
    if(phase!=="setup")return;
    if(!model?.ready){inspect();return;}
    controller=new AbortController();
    phase="running";confirm.disabled=settings.hidden=true;
    cancel.textContent="停止生成";
    preview.replaceChildren();
    let failed=0,unchanged=0;
    for(const [index,note] of targets.entries()){
      if(controller.signal.aborted)break;
      notice.textContent="正在整理 "+(index+1)+" / "+targets.length+" · "+note.title;
      try{
        const changes=await generate(note,options,model,controller.signal);
        if(controller.signal.aborted)break;
        if(!Object.keys(changes).length){unchanged++;continue;}
        const result={note,changes};
        selected.add(result);
        const panel=describe(note,changes);
        if(targets.length===1)preview.append(panel);
        else{
          const row=el("div"),detail=el("details");
          row.className="aiReview";
          detail.append(el("summary","预览修改"),panel);
          row.append(checkbox(note.title,true,on=>{if(on)selected.add(result);else selected.delete(result);update();}),detail);
          preview.append(row);
        }
      }catch(e){
        if(controller.signal.aborted)break;
        failed++;
        preview.append(el("p",note.title+" · "+reason(e)));
      }
    }
    if(phase==="closed")return;
    cancel.textContent="取消";
    notice.textContent=(controller.signal.aborted?"已停止。":"")+"可应用 "+selected.size+" 条，未变化 "+unchanged+" 条，失败 "+failed+" 条。尚未修改原文。"+(options.polish&&selected.size?warning.textContent:"");
    if(!selected.size){
      phase="setup";preview.prepend(choices);settings.hidden=false;
      confirm.textContent="重新生成";confirm.disabled=false;
    }else{phase="review";update();}
  };
}

export function organizeBatch(rows,apply){
  open(rows,apply,false);
}
export function organize(values,applied){
  open([values],([{changes}])=>{
    for(const field of ["title","summary","tags","body"]){
      if(field in changes)$(field+"Input").value=field==="tags"?changes.tags.join("，"):changes[field];
    }
    if(!$("preview").hidden)$("previewToggle").click();
    applied(changes.summaryPosition);
    $("writeError").textContent="已填入建议，请检查后保存。";
  },true);
}
