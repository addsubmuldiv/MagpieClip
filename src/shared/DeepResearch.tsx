import {useEffect, useState, type ReactNode} from "react";
import {createRoot} from "react-dom/client";
import {BookOpen, ChevronRight, Globe, Search, Sparkles} from "lucide-react";
import {Modal} from "./Modal";
import {createRunner, normalContext, largeContext, jobs, normalize, preference, prefix, queryFor, searchTerms, type Model, type Host, type Job} from "../core/deep.js";
import "./deep.css";

type Source=Pick<Host,"model"|"digest"|"identity">;
type Choice={budget:number;query:string;remember:boolean;deep:boolean};
const event="magpie-reports";
const changed=()=>window.dispatchEvent(new Event(event));
function setting(){
  try{return JSON.parse(localStorage.getItem(preference)||"{}");}catch{return {};}
}
function overlay(content:(close:()=>void)=>ReactNode){
  const root=createRoot(document.createElement("div"));
  const close=()=>root.unmount();
  root.render(content(close));
  return close;
}

function contextBudget(){
  return localStorage.getItem("magpie.deep.context")===String(largeContext)?largeContext:normalContext;
}
function ContextChoice({model,onChange}:{model?:string;onChange?:(n:number)=>void}){
  const [budget,setBudget]=useState(contextBudget);
  return <>
    <label>上下文<select aria-label="上下文" value={budget} onChange={e=>{
      const value=Number(e.target.value);
      setBudget(value);onChange?.(value);
      localStorage.setItem("magpie.deep.context",String(value));
    }}>
      <option value={normalContext}>512K tokens</option>
      <option value={largeContext}>1M tokens</option>
    </select></label>
    <small>共 {budget.toLocaleString("en-US")} tokens，预留 16,384 给回答。实际容量以模型为准。</small>
    {model?.startsWith("gpt-6.3-astra")&&<small>Astra 输入超过 272,000 tokens 时，整次请求按长上下文计费。</small>}
  </>;
}

function Ask({model,body,finish,retry}:{model:Model;body:string;finish:(choice?:Choice)=>void;retry:boolean}){
  const [budget,setBudget]=useState(contextBudget);
  const [suggestions]=useState(()=>searchTerms(body));
  const [terms,setTerms]=useState(()=>suggestions.slice(0,3).join(" "));
  const [web,setWeb]=useState(model.network&&!!terms),[remember,setRemember]=useState(false);
  const [editing,edit]=useState(false);
  const choose=(deep:boolean)=>finish({deep,remember,budget,query:deep&&web?terms.trim():""});
  return <Modal title={retry?"深度研究":"保存后要深入研究吗？"} onClose={()=>finish()} className="deep-panel" size="sm"
    footer={<>
      <button onClick={()=>retry?finish():choose(false)}>{retry?"取消":"仅保存"}</button>
      <button className="deep-primary" disabled={web&&!terms.trim()} onClick={()=>choose(true)}>
        <Sparkles size={16}/>{retry?"开始研究":"保存并深度研究"}
      </button>
    </>}>
    <div className="deep-card">
      <b><BookOpen size={17}/> 关联已有记录</b>
      <p>在{model.scope?"电脑":"本机"}查找相关证据、跨课题启发与反例。完成后通知你查看报告。</p>
      <label><Globe size={17}/> 检索近 30 天的公开资料
        <input type="checkbox" checked={web} disabled={!model.network} onChange={e=>setWeb(e.target.checked)}/>
      </label>
      {!model.network&&<small>在「摘录与草稿」开启「允许联网检索」后可用。</small>}
      {web&&<>
        {editing||!suggestions.length?<>
          <input aria-label="公开检索词" className="deep-query" value={terms} maxLength={120} onChange={e=>setTerms(e.target.value)}/>
          <div className="deep-chips">{suggestions.map(word=>{
            const has=(" "+terms+" ").includes(" "+word+" ");
            return <button key={word} aria-pressed={has} onClick={()=>setTerms(has?(" "+terms+" ").replace(" "+word+" "," ").trim():(terms+" "+word).trim().slice(0,120))}>{word}</button>;
          })}</div>
        </>:<button className="deep-terms" onClick={()=>edit(true)}><span>{terms}</span> 修改</button>}
        <small>只向 Crossref、GitHub 和 Hacker News 发送以上检索词。</small>
      </>}
    </div>
    <p>{model.scope?"电脑研究模型":"研究模型"} · <strong>{model.model}</strong></p>
    <ContextChoice model={model.model} onChange={setBudget}/>
    <small>将发送本篇完整正文、本库最多 6 条相关记录的标题和命中段落{web?"，以及最多 5 条公开资料":""}。可能产生费用。</small>
    {!retry&&<label className="deep-remember"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/>记住选择{web?"，以后研究时自动提词并联网":""}</label>}
  </Modal>;
}

// 记住的授权只对相同的服务和模型生效。自动查询只从新正文提词，不复用上一条记录的词。
export async function chooseResearch(host:Source,id:string,body:string,force=false):Promise<Job|false|null|undefined>{
  const prefs=setting(),identity=host.identity();
  if(!body.trim()||(!force&&prefs.mode==="never"))return false;
  const model=await host.model().catch(()=>null);
  if(!model){
    if(force)throw Error("请先在设置中开启在线 AI 并配置研究模型。");
    return undefined;
  }
  const choice=!force&&prefs.mode==="always"&&model.recipient===prefs.recipient&&prefs.identity===identity&&prefs.scope===model.scope?
    {deep:true,query:prefs.web&&model.network?queryFor(body,true):"",remember:false,budget:contextBudget()}:
    await new Promise<Choice|undefined>(resolve=>overlay(close=>
      <Ask body={body} model={model} retry={force} finish={answer=>{close();resolve(answer);}}/>));
  if(!choice)return null;
  if(choice.remember)localStorage.setItem(preference,JSON.stringify({mode:choice.deep?"always":"never",web:!!choice.query,recipient:model.recipient,identity,scope:model.scope}));
  if(!choice.deep)return false;
  return {id,budget:choice.budget,identity,scope:model.scope,state:model.scope?"waiting":"pending",created:Date.now(),model:model.model,recipient:model.recipient,
    query:choice.query,hash:await host.digest(normalize(body))};
}

export function queueResearch(job:Job){
  if(!job.identity)throw Error("未能确认知识库。");
  localStorage.setItem(prefix+job.id,JSON.stringify(job));
  changed();
}

export function reportCenter(adapter:Omit<Host,"changed"|"done"> & {notify:(id:string)=>Promise<unknown>}){
  let closePanel:(()=>void)|undefined;
  let banner:HTMLButtonElement|undefined;
  const host={...adapter,changed,async done(id:string){
    if(!closePanel){
      banner?.remove();
      const button=document.createElement("button");
      banner=button;
      button.className="deep-banner";
      button.textContent="深度研究已完成　查看报告 ›";
      button.onclick=()=>show(id);
      document.body.append(button);
      setTimeout(()=>button.remove(),8000);
    }
    await adapter.notify(id);
  }};
  const runner=createRunner(host);
  const run=()=>runner.run().catch(()=>{ /* 已保存的任务在下次打开时继续 */ });
  function show(id=""){
    closePanel?.();banner?.remove();
    closePanel=overlay(unmount=><Reports initial={id} host={host} run={run} active={runner.active}
      close={()=>{closePanel=undefined;unmount();}}/>);
  }
  async function study(id:string,body:string){
    const existing=jobs(localStorage,host.identity()).find(j=>j.id===id);
    if(existing){show(id);return;}
    const next=await chooseResearch(host,id,body,true);
    if(next){
      queueResearch(next);
      if(!next.scope)void run();
      show(id);
    }
  }
  return {run,show,changed,study,done:host.done};
}

function Reports({initial,host,close,run,active}:{initial:string;host:Host;close:()=>void;run:()=>void;active:()=>string}){
  const [selected,select]=useState(initial),[error,setError]=useState(""),[remove,confirm]=useState("");
  const [,refresh]=useState(0);
  useEffect(()=>{
    const update=()=>refresh(n=>n+1);
    window.addEventListener(event,update);
    return ()=>window.removeEventListener(event,update);
  },[]);
  const list=jobs(localStorage,host.identity()),current=list.find(j=>j.id===selected),report=current?.report;
  const [notes,setNotes]=useState<Awaited<ReturnType<Host["docs"]>>>([]);
  useEffect(()=>{void host.docs().then(setNotes).catch(()=>setError("暂时无法读取原文。"));},[host]);
  const noteFor=(j:Job)=>notes.find(n=>n.magpieId===j.id&&!n.trash);
  async function retry(j:Job){
    try{
      const note=noteFor(j);
      if(!note)throw Error("原文已移动或删除。");
      const next=await chooseResearch(host,j.id,note.body,true);
      if(next){queueResearch(next);setError("");run();}
    }catch(e){setError(String(e));}
  }
  const modes:Record<string,string>={always:"始终研究",never:"仅保存"};
  return <Modal title={report?"研究报告":"深度研究"} className="deep-panel" onClose={close}>
    {error&&<p role="alert">{error}</p>}
    {current&&report?<div>
      <button onClick={()=>{select("");setError("");}}>‹ 全部报告</button>
      <h3>{noteFor(current)?.title||"原记录已移动"}</h3>
      <small>{new Date(report.finished).toLocaleString()} · {current.model}</small>
      <p><small>{current.query?"近 30 天 · "+current.query:"本次未联网检索"}</small></p>
      {report.tokens&&<small>输入约 {report.tokens.toLocaleString()} tokens · 参考资料仅显示预览</small>}
      {report.warnings.map(w=><p key={w} role="status">{w}</p>)}
      <div className="deep-text">{report.text.split(/(\[\d+\])/g).map((part,i)=>{
        const id=Number(part.slice(1,-1)),ref=report.refs[id-1];
        if(!ref||!/^\[\d+\]$/.test(part))return part;
        return <button key={i} className="deep-cite" title={ref.title} aria-label={"引用 "+id+" "+ref.title}
          onClick={()=>{
            const target=document.getElementById("deep-ref-"+id);
            target?.focus({preventScroll:true});target?.scrollIntoView({block:"center",behavior:"smooth"});
          }}>{part}</button>;
      })}</div>
      <h3>参考资料 · {report.refs.length}</h3>
      {report.refs.map((ref,i)=><button id={"deep-ref-"+(i+1)} className="deep-row deep-ref" key={i}
        onClick={async()=>{if(await host.open(ref).catch(()=>false))close();else setError("原文已变更或链接暂时无法打开。");}}>
        <span>[{i+1}] {ref.title} <ChevronRight size={14}/></span>
        <small>{[ref.cited===false?"提供给模型，正文未引用":ref.cited?"已引用":"",i===0?"新记录":ref.url?"公开资料":"本库",ref.source,ref.author,ref.date].filter(Boolean).join(" · ")}</small>
        {ref.url&&<small>{ref.url}</small>}
        {ref.text&&<small>{ref.text}</small>}
      </button>)}
    </div>:<>
      {host.relay&&<div className="deep-card">
        <label>{host.relay.label}<input type="checkbox" checked={host.relay.enabled()} onChange={async e=>{
          try{await host.relay!.toggle(e.target.checked);setError("");changed();}
          catch{setError("请确认两端已连接同一 NAS 个人库，服务已更新，且电脑已设置研究模型并允许接收。");}
        }}/></label>
        <small>{host.relay.description}</small>
      </div>}
      <label>保存时<select aria-label="保存时" value={modes[setting().mode]?setting().mode:"ask"}
        onChange={async e=>{
          const mode=e.target.value,model=await host.model().catch(()=>null);
          if(mode==="always"&&!model){setError("请先配置研究模型并允许在线 AI。");return;}
          localStorage.setItem(preference,JSON.stringify({mode,identity:host.identity(),scope:model?.scope,recipient:model?.recipient}));setError("");changed();
        }}>
        <option value="ask">每次询问</option><option value="always">始终研究</option><option value="never">仅保存</option>
      </select></label>
      <small>配置模型后生效。始终研究会自动发送完整正文及最多 6 条本库标题和相关段落，可能产生费用。</small>
      {setting().mode==="always"&&<>
        <label>自动提取检索词并联网<input type="checkbox" checked={!!setting().web} onChange={e=>{
          localStorage.setItem(preference,JSON.stringify({...setting(),web:e.target.checked}));changed();
        }}/></label>
        <small>向 Crossref、GitHub 和 Hacker News 发送自动提取的关键词。涉及私人资料时建议选「每次询问」。</small>
      </>}
      <ContextChoice/>
      {!list.length&&<div className="deep-empty"><Search size={26}/><b>还没有研究报告</b><p>保存文字记录时选择「保存并深度研究」。</p></div>}
      {list.map(j=><div key={j.id} className="deep-item">
        <button className="deep-row" disabled={!j.report} onClick={()=>select(j.id)}>
          <span>{noteFor(j)?.title||"研究记录"} {j.report&&<ChevronRight size={15}/>}</span>
          <small>{new Date(j.created).toLocaleString()} · {j.report?"查看报告":j.problem|| (j.state==="waiting"?(j.posted?"等待电脑完成":"等待投递到电脑"):active()===j.id?"研究中…":"等待处理")}</small>
        </button>
        {j.problem&&!j.scope&&!j.incoming&&<button onClick={()=>void retry(j)}>核对后重试</button>}
        {j.state!=="sending"&&!(j.incoming&&j.state==="pending")&&(remove===j.id?<>
          <button onClick={()=>confirm("")}>取消</button>
          <button onClick={()=>{localStorage.removeItem(prefix+j.id);confirm("");changed();}}>确认移除</button>
        </>:<button onClick={()=>confirm(j.id)}>{j.state==="pending"?"取消任务":j.state==="waiting"?"仅移除本机任务":"移除"}</button>)}
      </div>)}
    </>}
  </Modal>;
}
