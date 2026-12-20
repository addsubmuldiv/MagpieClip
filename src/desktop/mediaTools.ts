import {isInsight,insightLabels,insightRows,readInsight,appendInsight,type CaptureTask,type Insight} from "../shared/insights";
import {invoke} from "@tauri-apps/api/core";
import {applySuggestion,extractLocal,requestRows,readSuggestion,usableText,mergeTags,type Work,type DraftText,type Suggestion} from "../shared/captureAI";
import {compactPhoto} from "../shared/photo";
import {libraryTransport} from "./ai";
import {requestAI} from "../shared/aiRequest.js";
import {readPermissions} from "../clip/permissions.js";
import "./mediaTools.css";

export const autoTitles="magpie.desktop.localTitles.v1";
export function addLocalFields<T extends Pick<DraftText,"title"|"body"|"tags">>(fields:T):T{
  if(!usableText(fields.body)||fields.title.trim()&&fields.tags.trim())return fields;
  let enabled=false;
  try{enabled=localStorage.getItem(autoTitles)==="yes";}catch{}
  if(!enabled)return fields;
  const result=extractLocal(fields.body);
  return {...fields,title:fields.title.trim()?fields.title:result.title,
    tags:fields.tags.trim()?fields.tags:mergeTags("",result.tags)};
}
type Model={id:string;model:string;name:string;destination:string;ready:boolean};
const button=(text:string,click:()=>void)=>{
  const b=document.createElement("button");b.type="button";b.textContent=text;b.onclick=click;return b;
};

// 对话框打开期间原编辑器不可操作。只把当前一张缩略图或当前一段文字送往刚核对过的服务。
export function mediaTools(fields:DraftText,count:number,getImage:(i:number)=>Promise<string>,apply:(v:DraftText)=>void,initial:Work="index",index=0){
  const dialog=document.createElement("dialog");
  dialog.className="media-tools";
  dialog.setAttribute("aria-label","整理资料");
  dialog.innerHTML='<header><strong>整理资料</strong></header><div class="media-modes"></div><div class="photo-select"></div><p role="status"></p><div class="tools-review"></div><footer></footer>';
  const modes=dialog.querySelector<HTMLElement>(".media-modes")!,images=dialog.querySelector<HTMLElement>(".photo-select")!,
    review=dialog.querySelector<HTMLElement>(".tools-review")!,status=dialog.querySelector("p")!,actions=dialog.querySelector("footer")!;
  let mode:CaptureTask=initial,selected=index,ticket=0,controller:AbortController|undefined;
  const close=()=>dialog.close();
  dialog.querySelector("header")!.append(button("关闭",close));
  const names={index:"标题和标签",voice:"整理转写",image:"图片说明",...insightLabels};
  const available=(Object.keys(names) as CaptureTask[]).filter(k=>k==="image"?count:usableText(fields.body));
  if(!available.includes(mode))mode=available[0];
  function field(title:string,value:string,rows=1){
    const label=document.createElement("label"),input=document.createElement("textarea");
    input.rows=rows;input.value=value;label.append(title,input);review.append(label);return input;
  }
  function result(data:Suggestion,method:string){
    review.replaceChildren();status.textContent=method+"，请核对后应用。";
    const title=field("标题",fields.title.trim()||data.title);
    if(fields.title.trim()&&data.title&&data.title!==fields.title){
      review.append(button("改用建议标题 · "+data.title,()=>{title.value=data.title;}));
    }
    const tags=field("新增标签（用逗号分隔）",data.tags.join("，"));
    const body=data.body!==undefined?field("整理后的文字",data.body,6):undefined;
    const description=data.summary!==undefined?field("图片说明",data.summary,4):undefined;
    const accept=button("应用",()=>{
      const next=applySuggestion(fields,{title:title.value,tags:tags.value.split(/[,，、\n]/).map(t=>t.trim()).filter(Boolean),
        body:body?.value,summary:description?.value});
      apply(next);close();
    });
    accept.className="primary";
    actions.replaceChildren(button("返回",setup),accept);
  }
  function showInsight(work:Insight,output:string){
    const data=readInsight(output,fields.body,work);
    review.replaceChildren();
    if(data.noTasks){
      status.textContent="未找到明确的待办。";
      actions.replaceChildren(button("返回",setup));return;
    }
    status.textContent="请核对后再追加，原文会保留。";
    const annotation=field(names[work],data.annotation||"",5);
    if(work==="brief")field("原文依据",data.evidence!.join("\n\n"),4).readOnly=true;
    const accept=button("追加到摘要",()=>{
      apply(appendInsight(fields,work,annotation.value));close();
    });
    accept.className="primary";
    actions.replaceChildren(button("返回",setup),accept);
  }
  async function setup(){
    controller?.abort();
    const current=++ticket;
    review.replaceChildren();images.replaceChildren();actions.replaceChildren();
    for(const b of modes.querySelectorAll("button"))b.setAttribute("aria-pressed",String(b.textContent===names[mode]));
    if(!mode){status.textContent="请先填写正文或添加图片。";return;}
    const image=mode==="image",voice=mode==="voice";
    const task=voice?"polish":"organize";
    const offline=button(voice?"本机清理口头禅":"本机提取",()=>{
      ++ticket; result(extractLocal(fields.body,voice),"本机处理完成");
    });
    if(!image&&!isInsight(mode))actions.append(offline);
    let jpeg:string|undefined;
    if(image){
      for(let i=0;i<count;i++){
        const choose=button("图 "+(i+1),()=>{selected=i;void setup();});
        choose.setAttribute("aria-pressed",String(i===selected));images.append(choose);
      }
      status.textContent="正在准备所选图片…";
      try{
        jpeg=await compactPhoto(await getImage(selected));
        if(ticket!==current)return;
        const thumb=new Image();thumb.src=jpeg;thumb.alt="将发送的图片";images.append(thumb);
      }catch{if(current===ticket)status.textContent="暂时无法读取图片，请重新选择。";return;}
    }
    if(!image){const original=field(voice?"原始转写":"原文",fields.body,5);original.readOnly=true;}
    if(readPermissions().localOnly){status.textContent=image||isInsight(mode)?"已开启仅本机处理，此功能需要在线 AI。":"仅在本机处理。";return;}
    let model:Model|null=null;
    try{model=await invoke<Model|null>("library_model",{task});}catch{}
    if(ticket!==current)return;
    if(!model?.ready){
      status.textContent=image?"请先在 AI 设置里配置支持看图的整理模型。":isInsight(mode)?"请先在 AI 设置中配置整理模型。":"无需联网即可使用本机处理。";
      return;
    }
    const destination=model;
    status.textContent="将"+(image?"上面的缩略图":"正文（最多 4500 字）")+"发送给 "+model.name+" · "+model.model+"。不发送录音。";
    actions.append(button(image?"发送并生成说明":"使用在线 AI",async()=>{
      const request=controller=new AbortController();
      actions.replaceChildren(button("停止",setup));status.textContent="正在整理…";
      try{
        if(readPermissions().localOnly)throw Error();
        const [system,user]=isInsight(mode)?insightRows(fields.body,mode):requestRows(fields.body,mode,jpeg);
        const output=await requestAI({task,model:destination,signal:request.signal,messages:[
          {role:"system",content:system.text},{role:"user",content:jpeg?[
            {type:"text",text:user.text},{type:"image_url",image_url:{url:jpeg}}
          ]:user.text}
        ]},libraryTransport);
        if(current!==ticket)return;
        if(isInsight(mode))showInsight(mode,output);
        else result(readSuggestion(output,fields.body,mode),"已生成建议");
      }catch{
        if(current!==ticket)return;
        status.textContent="未能生成可用建议，原文已保留。请检查模型后重试。";
        actions.replaceChildren(button("返回",setup));
      }
    }));
  }
  for(const k of available)modes.append(button(names[k],()=>{mode=k;void setup();}));
  dialog.onclose=()=>{++ticket;controller?.abort();dialog.remove();};
  document.body.append(dialog);dialog.showModal();void setup();
}
