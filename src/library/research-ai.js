import {aiFailure} from "../shared/aiResult.js";
import {instructions,collect,parseAnalysis} from "../shared/researchAnalysis.js";
import {desktopResearchAI,describeProgress} from "./ai-request.js";
import {outputPreview} from "./ai-batch-ui.js";
import {createResearchSession} from "./research-session.js";
import "./research-ai.css";

const analyses=new Set();
const sessions=new Map();
let entry,menu;
export function resetAnalyses(){
  menu?.close();
  for(const dispose of analyses)dispose();
}
function el(tag,text,cls){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
function button(label,click,cls){
  const b=el("button",label,cls);
  b.type="button";
  b.onclick=click;
  return b;
}

// 长任务完成后只占用侧栏一行，打开单条结果无需先选会话。
function refreshSessions(){
  if(!sessions.size){
    entry?.remove();entry=null;
    return;
  }
  const rows=[...sessions.keys()].reverse();
  if(!entry){
    entry=button("研究会话",()=>{
      if(sessions.size===1){sessions.values().next().value.open();return;}
      const list=menu=el("dialog",null,"studySessionList");
      list.append(el("h2","研究会话"),el("p","仅保留到关闭知识库窗口或切换知识库。"),
        el("div"),button("关闭",()=>list.close(),"link"));
      list.onclose=()=>{list.remove();if(menu===list)menu=null;};
      document.body.append(list);
      refreshSessions();
      list.showModal();
    },"studySessionEntry");
    document.getElementById("feed").after(entry);
  }
  const labels={running:"生成中",complete:"查看结果",failed:"未完成"};
  const running=rows.filter(s=>s.state.phase==="running").length;
  entry.textContent="研究会话 · "+(rows.length===1?labels[rows[0].state.phase]:
    running?running+" 条生成中":rows.length+" 条");
  entry.title=rows.length===1?rows[0].state.question:"打开研究会话";
  if(menu){
    const choices=menu.querySelector("div");
    choices.replaceChildren(...rows.map(s=>{
      const record=sessions.get(s);
      const open=button("",()=>{menu.close();record.open();});
      open.append(el("span",s.state.question),el("small",record.time+" · "+labels[s.state.phase]));
      return open;
    }));
  }
}
export function researchAI(note,relations,onOpen,onSave,onHypothesis,beforeSend){
  const launch=button("AI 深入分析",open,"link");
  launch.disabled=!note.body.trim();
  if(launch.disabled)launch.title="请先添加正文或识别图片文字";
  return launch;

  function open(){
    const rows=collect(note,relations);
    analysisDialog({
      title:"AI 深入分析",instructions,beforeSend,
      rows:rows.map(({source,title,text,cross})=>({source,title,text,cross})),
      progress:"正在分析证据和验证思路…",review:"以下为模型推断，请核对原文后再采用。",
      render:(raw,output,dialog)=>render(parseAnalysis(raw,rows.length),output,dialog)
    });
    function citation(row,dialog){
      return button("["+row.source+"] "+row.title,()=>{
        dialog.close();
        onOpen(row.note);
      },"link");
    }
    function render(items,output,dialog){
      output.replaceChildren();
      for(const item of items){
        const card=el("div",null,"analysisCard");
        card.append(el("b","AI 推断 · "+item.kind),el("p",item.reason));
        for(const [key,label] of [["limit","适用条件与局限"],["hypothesis","待验证假设"],["experiment","最小实验"]]){
          card.append(el("strong",label),el("p",item[key]));
        }
        card.append(el("strong","核对原文"));
        for(const i of item.sources)card.append(citation(rows[i-1],dialog));
        if(onSave){
          const keep=button("核对并收录到 Wiki",()=>{
            dialog.close();
            onSave(item,item.sources.map(i=>rows[i-1]));
          },"link");
          card.append(keep);
        }
        if(onHypothesis)card.append(button("加入假设",()=>{
          dialog.close();
          onHypothesis(note,item,item.sources.map(i=>rows[i-1]));
        },"link"));
        output.append(card);
      }
    }
  }
}

// 预览内容和实际请求共用同一份快照。后台只跨页面，不跨库或跨重启。
export function analysisDialog({title,instructions,rows,progress,review,render,plan,beforeSend,session},service=desktopResearchAI){
  const dialog=el("dialog",null,"researchAnalysis");
  dialog.setAttribute("aria-label",title);
  const info=el("p"),status=el("p"),sources=el("div"),output=el("div"),actions=el("footer");
  const input=rows.map(({source,title,text,cross})=>({source,title,text,cross}));
  status.setAttribute("role","status");
  const task=createResearchSession({question:session?.question||title,valid:session?.valid??beforeSend??(()=>true)});
  let model,version=0,background=false;
  function reopen(){
    background=false;
    resume.remove();
    checkSources();
    if(!dialog.isConnected)document.body.append(dialog);
    window.addEventListener("focus",inspect);
    dialog.showModal();
    inspect();
  }
  const resume=button("返回研究进度",reopen,"primary studyResume");
  const later=button("稍后查看",()=>{
    background=true;
    dialog.close();
    window.removeEventListener("focus",inspect);
    if(session)return;
    let tray=document.querySelector(".studyTasks");
    if(!tray){
      tray=el("div",null,"studyTasks");
      document.body.append(tray);
    }
    tray.append(resume);
  });
  later.hidden=true;
  for(const row of input){
    const details=el("details");
    const label=row.source?"["+row.source+"] "+(row.source===1?"本篇":row.cross?"跨课题":"候选证据")+" · ":"";
    details.append(el("summary",label+row.title),el("p",row.text));
    sources.append(details);
  }
  const cancel=button("关闭",()=>{
    dialog.close();
    if(task.state.phase==="running")dispose();
  });
  const discard=button("移除会话",()=>{
    discard.hidden=true;confirm.hidden=keep.hidden=false;
  },"link");
  const confirm=button("确认移除",()=>{dialog.close();dispose();},"danger");
  const keep=button("保留",()=>{discard.hidden=false;confirm.hidden=keep.hidden=true;});
  confirm.hidden=keep.hidden=discard.hidden=true;
  const stale=el("div",null,"studySessionWarning");
  stale.hidden=true;
  const reselect=button("重新选择资料",()=>{dialog.close();session.reselect();},"link");
  stale.append(el("p","原文或可用范围有变化，继续前请重新选择资料。"),reselect);
  function checkSources(){
    if(!session)return;
    stale.hidden=task.current();
    // 已生成的报告在追问、写入时单独给出重新选材和导出入口。
    reselect.hidden=task.state.phase==="complete";
  }
  const settings=button("模型设置",()=>service.settings().catch(()=>{status.textContent="无法打开模型设置。";}),"link");
  const run=button("确认发送并分析",generate,"primary");
  async function inspect(){
    if(!dialog.open||!["preview","failed"].includes(task.state.phase))return;
    const current=++version;
    run.disabled=true;
    try{
      const next=await service.model();
      if(current!==version||!dialog.open)return;
      model=next;
      info.textContent=model?.ready?
        "确认后将以下标题和片段发送至 "+model.name+" · "+model.model+"。展开核对本次发送的内容。":
        "请先在模型设置中配置研究模型。";
    }catch(e){
      if(current!==version)return;
      model=null;info.textContent=aiFailure(e).message;
    }
    run.textContent=model?.ready?"确认发送并分析":"重新检查";
    run.disabled=false;
  }
  async function generate(){
    if(!["preview","failed"].includes(task.state.phase))return;
    if(!model?.ready){inspect();return;}
    const signal=task.begin();
    if(!signal){
      if(session)checkSources();
      else status.textContent="问题、资料或范围已变化，请关闭后重新选择原文。";
      return;
    }
    dialog.classList.add("studyRunning");
    if(session){
      sessions.set(task,{open:reopen,time:new Date().toLocaleTimeString("zh-CN")});refreshSessions();
      discard.hidden=confirm.hidden=keep.hidden=stale.hidden=true;
    }
    version++;
    output.replaceChildren();
    run.disabled=settings.hidden=true;
    later.hidden=false;
    cancel.textContent="停止并关闭";
    status.textContent=progress;
    let raw="";
    try{
      raw=await service.request({model,messages:[
        {role:"system",content:instructions},{role:"user",content:JSON.stringify(input)}
      ],signal,timeout:plan?180000:60000,onProgress:p=>{
        status.textContent=describeProgress(p);
        resume.textContent=title+" · "+p.phase+" "+p.seconds+" 秒";
      }});
      if(signal.aborted||!dialog.open&&!background)return;
      try{render(raw,output,dialog);}
      catch{throw Error("模型结果格式或引用无效");}
      task.finish(signal,raw);
      info.textContent=model.name+" · "+model.model;
      sources.hidden=run.hidden=true;
      status.textContent=review;
    }catch(error){
      if(signal.aborted)return;
      output.replaceChildren();
      task.finish(signal,raw||error?.partial,aiFailure(error).message);
      if(task.state.partial)output.append(outputPreview(task.state.partial));
      status.textContent=task.state.error+" 重新发送可能再次计费。";
    }finally{
      dialog.classList.remove("studyRunning");
      if(!signal.aborted){
        const complete=task.state.phase==="complete";
        later.hidden=true;
        cancel.textContent="关闭";
        resume.textContent=title+(complete?" · 查看结果":" · 未完成");
        if(session){
          discard.hidden=false;
          refreshSessions();
          if(background)dialog.remove();
          else checkSources();
        }
        if(!complete){settings.hidden=false;inspect();}
      }
    }
  }
  if(session)actions.append(discard,confirm,keep);
  actions.append(later,settings,cancel,run);
  dialog.append(el("h2",title),info);
  if(session)dialog.append(el("strong",session.question),stale);
  if(plan)dialog.append(el("small",plan));
  dialog.append(sources,status,output);
  if(session)dialog.append(el("small","发送后可在左侧「研究会话」继续。切换知识库或重启后清除。"));
  dialog.append(actions);
  function dispose(){
    version++;
    analyses.delete(dispose);
    dialog.onclose=null;
    resume.remove();
    task.dispose();
    if(sessions.delete(task))refreshSessions();
    window.removeEventListener("focus",inspect);
    dialog.remove();
  }
  dialog.onclose=()=>{
    if(background||dialog.open)return;
    if(session&&["complete","failed"].includes(task.state.phase)){
      discard.hidden=false;confirm.hidden=keep.hidden=true;
      window.removeEventListener("focus",inspect);
      dialog.remove();
      return;
    }
    dispose();
  };
  analyses.add(dispose);
  document.body.append(dialog);
  dialog.showModal();
  window.addEventListener("focus",inspect);
  inspect();
  return dialog;
}
