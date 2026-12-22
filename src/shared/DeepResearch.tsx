import {useEffect, useLayoutEffect, useState, type ReactNode} from "react";
import {createRoot} from "react-dom/client";
import {BookOpen, ChevronRight, Globe, Search, Sparkles} from "lucide-react";
import {Modal} from "./Modal";
import {createRunner, normalContext, largeContext, jobs, normalize, preference, prefix, queryFor, searchTerms, type Model, type Host, type Job} from "../core/deep.js";
import "./deep.css";
import {scheduler,type Config,type Archive,type Scheduler} from "../core/schedule.js";
import {Schedule} from "./Schedule";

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
    <label>阅读范围<select aria-label="阅读范围" value={budget} onChange={e=>{
      const value=Number(e.target.value);
      setBudget(value);onChange?.(value);
      localStorage.setItem("magpie.deep.context",String(value));
    }}>
      <option value={normalContext}>标准范围（推荐）</option>
      <option value={largeContext}>更大范围</option>
    </select></label>
    <details className="deep-details">
      <summary>查看明细</summary>
      <small>单次上限约 {budget.toLocaleString("en-US")} tokens（预留 16,384 给回答），实际容量以所选模型为准。</small>
      {model?.startsWith("gpt-6.3-astra")&&<small>Astra 输入超过 272,000 tokens 时，整次请求按长上下文计费。</small>}
    </details>
  </>;
}

function Ask({model,body,finish,retry,afterSave,inline,title}:{inline?:boolean;title?:string;model:Model;body:string;finish:(choice?:Choice)=>void|Promise<void>;retry:boolean;afterSave?:boolean}){
  const [budget,setBudget]=useState(contextBudget);
  const [suggestions]=useState(()=>searchTerms(body));
  const [terms,setTerms]=useState(()=>suggestions.slice(0,3).join(" "));
  const [web,setWeb]=useState(model.network&&!!terms),[remember,setRemember]=useState(false);
  const [editing,edit]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState("");
  async function choose(deep:boolean){
    setBusy(true);
    try{await finish({deep,remember,budget,query:deep&&web?terms.trim():""});}
    catch{setError("未能保存研究任务，请检查本机存储空间后重试。");}
    finally{setBusy(false);}
  }
  const footer=<>
      <button disabled={busy} onClick={()=>retry?finish():choose(false)}>{retry?"取消":afterSave?"完成":"仅保存"}</button>
      <button className="deep-primary" disabled={busy||web&&!terms.trim()} onClick={()=>choose(true)}>
        <Sparkles size={16}/>{retry||afterSave?"开始研究":"保存并深度研究"}
      </button>
    </>;
  const bodyContent=<>
    {title&&<h3>{title}</h3>}
    <div className="deep-card">
      <b><BookOpen size={17}/> 关联已有记录</b>
      <p>在{model.scope?"电脑":"本机"}查找相关证据、跨项目启发与反例。完成后通知你查看报告。</p>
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
        <small>只向公开学术论文、代码仓库和社区讨论发送以上检索词。</small>
      </>}
    </div>
    <p>{model.scope?"电脑研究模型":"研究模型"} · <strong>{model.model}</strong></p>
    <ContextChoice model={model.model} onChange={setBudget}/>
    <small>将发送本篇正文及本库相关记录片段{web?"，并附带公开检索结果":""}，可能产生费用。</small>
    {!retry&&<label className="deep-remember"><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/>记住选择{web?"，以后研究时自动提词并联网":""}</label>}
  </>;
  if(inline)return <div className="deep-panel deep-page">{bodyContent}{error&&<p role="alert">{error}</p>}<footer>{footer}</footer></div>;
  return <Modal title={retry?"深度研究":afterSave?"已保存，要深入研究吗？":"保存后要深入研究吗？"} onClose={()=>finish()} className="deep-panel" size="sm" footer={footer}>
    {bodyContent}
  </Modal>;
}

export type ResearchPrompt =
  | { kind: "none"; skipped: boolean }
  | { kind: "auto"; job: Job }
  | { kind: "ask"; model: Model };

// 仅读取一次设置与模型，避免保存前后出现状态漂移（TOCTOU）。
export async function resolveResearchPrompt(host:Source,id:string,body:string,force=false):Promise<ResearchPrompt>{
  const prefs=setting(),identity=host.identity();
  if(!body.trim()||(!force&&prefs.mode==="never"))return {kind:"none",skipped:true};
  const model=await host.model().catch(()=>null);
  if(!model){
    if(force)throw Error("请先在设置中开启在线 AI 并配置研究模型。");
    return {kind:"none",skipped:false};
  }
  if(!force&&prefs.mode==="always"&&model.recipient===prefs.recipient&&prefs.identity===identity&&prefs.scope===model.scope){
    const job=await researchJob(host,id,body,identity,model,{
      deep:true,query:prefs.web&&model.network?queryFor(body,true):"",remember:false,budget:contextBudget(),
    });
    return {kind:"auto",job};
  }
  return {kind:"ask",model};
}

export async function promptDeepResearch(host:Source,id:string,body:string,model:Model,afterSave=false,retry=false):Promise<Job|false|null>{
  const identity=host.identity();
  const choice=await new Promise<Choice|undefined>(resolve=>overlay(close=>
    <Ask body={body} model={model} retry={retry} afterSave={afterSave} finish={answer=>{close();resolve(answer);}}/>));
  if(!choice)return null;
  if(choice.remember)localStorage.setItem(preference,JSON.stringify({mode:choice.deep?"always":"never",web:!!choice.query,recipient:model.recipient,identity,scope:model.scope}));
  if(!choice.deep)return false;
  return researchJob(host,id,body,identity,model,choice);
}

// 记住的授权只对相同的服务和模型生效。自动查询只从新正文提词，不复用上一条记录的词。
export async function chooseResearch(host:Source,id:string,body:string,force=false,afterSave=false):Promise<Job|false|null|undefined>{
  const prompt=await resolveResearchPrompt(host,id,body,force);
  if(prompt.kind==="none")return prompt.skipped?false:undefined;
  if(prompt.kind==="auto")return prompt.job;
  return promptDeepResearch(host,id,body,prompt.model,afterSave,force);
}

async function researchJob(host:Source,id:string,body:string,identity:string,model:Model,choice:Choice):Promise<Job>{
  return {id,budget:choice.budget,identity,scope:model.scope,state:model.scope?"waiting":"pending",created:Date.now(),model:model.model,recipient:model.recipient,
    query:choice.query,hash:await host.digest(normalize(body))};
}

export function queueResearch(job:Job){
  if(!job.identity)throw Error("未能确认知识库。");
  localStorage.setItem(prefix+job.id,JSON.stringify(job));
  changed();
}

type Page={target:HTMLElement;pane:HTMLElement;readonly open:boolean;show:(preserve?:boolean)=>void;close:()=>void};
type Workspace={page:Page;plans:Scheduler;config:Config;topic?:string;archiveId?:string;study:(id:string,body:string)=>Promise<void>};

export function reportCenter(adapter:Omit<Host,"changed"|"done"> & {notify:(id:string)=>Promise<unknown>;schedule:Config},page?:Page){
  let closePanel:(()=>void)|undefined;
  let banner:HTMLButtonElement|undefined;
  const host={...adapter,changed,async done(id:string){
    if(!page?.open&&!closePanel){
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
  const plans=scheduler({...host,...adapter.schedule});
  const localId=adapter.schedule.localScope;
  const localPlans=localId?scheduler({...host,...adapter.schedule,scope:async()=>localId}):undefined;
  // 桌面端沿用知识库的页面和滚动容器。切换侧栏保留本库的阅读位置和计划草稿，换库时清空。
  const root=page&&createRoot(page.target);
  let libraryId:string|undefined,revision=0;
  function resetLibrary(){
    if(libraryId===host.identity())return;
    libraryId=undefined;
    revision++;
    banner?.remove();
    root?.render(null);
  }
  function display(initial="",topic?:string,archiveId?:string){
    if(!page||!root)return;
    banner?.remove();
    libraryId=host.identity();
    page.show();
    root.render(<Reports key={++revision} initial={initial} host={host} run={run} active={runner.active}
      workspace={{page,plans,config:adapter.schedule,topic,archiveId,study:prepare}} schedule={schedule} close={page.close}/>);
  }
  function reopen(){
    if(!page||libraryId!==host.identity())return show();
    banner?.remove();
    page.show(true);
    changed();
  }
  async function prepare(id:string,body:string){
    if(!page||!root)return;
    const identity=host.identity();
    const ticket=++revision;
    const [model,notes]=await Promise.all([host.model().catch(()=>null),host.docs()]);
    if(ticket!==revision||identity!==host.identity())return;
    if(!model)throw Error("请先在设置中开启在线 AI 并配置研究模型。");
    libraryId=identity;
    const title=notes.find(n=>n.magpieId===id&&!n.trash)?.title;
    const finish=async(choice?:Choice)=>{
      if(ticket!==revision||identity!==host.identity())return;
      if(!choice){display();return;}
      const job=await researchJob(host,id,body,identity,model,choice);
      if(ticket!==revision||identity!==host.identity())return;
      queueResearch(job);
      if(!job.scope)void run();
      display(id);
    };
    page.show();
    root.render(<Ask key={ticket} inline title={title} model={model} body={body} retry finish={finish}/>);
  }
  function schedule(initial="",initialId="",returnToProject?:()=>void,local=false){
    if(page)return display("",initial,initialId);
    closePanel?.();banner?.remove();
    closePanel=overlay(()=><Schedule runner={local&&localPlans?localPlans:plans} config={adapter.schedule} project={!!returnToProject} back={()=>returnToProject?closePanel?.():show()}
      open={a=>show("",a)} initial={initial} initialId={initialId} close={()=>closePanel?.()}/>);
    const dismiss=closePanel;
    closePanel=()=>{closePanel=undefined;dismiss();returnToProject?.();};
  }
  function show(id="",archive?:Archive){
    if(id.startsWith("d-")){schedule("",id.slice(2),undefined,!!localPlans&&!!localStorage.getItem("magpie.phone.projects.schedule-"+id.slice(2)+".json"));return;}
    closePanel?.();banner?.remove();
    if(page)return display(id);
    closePanel=overlay(unmount=><Reports initial={id} archive={archive} schedule={schedule} host={host} run={run} active={runner.active}
      close={()=>{closePanel=undefined;unmount();}}/>);
  }
  async function study(id:string,body:string){
    const existing=jobs(localStorage,host.identity()).find(j=>j.id===id);
    if(existing){show(id);return;}
    if(page)return prepare(id,body);
    const next=await chooseResearch(host,id,body,true);
    if(next){
      queueResearch(next);
      if(!next.scope)void run();
      show(id);
    }
  }
  return {run,show,reopen,resetLibrary,changed,study,done:host.done,plans,localPlans,schedule};
}

function Reports({initial,host,close,run,active,archive:initialArchive,schedule,workspace}:{workspace?:Workspace;archive?:Archive;schedule:(id?:string)=>void;initial:string;host:Host;close:()=>void;run:()=>void;active:()=>string}){
  const [selected,select]=useState(initial),[error,setError]=useState(""),[remove,confirm]=useState("");
  const [tab,switchTab]=useState(workspace?.topic!==undefined?"定时研究":"研究报告");
  const [archive,openArchive]=useState(initialArchive);
  const [visited,visit]=useState(tab==="定时研究");
  const [version,refresh]=useState(0);
  useEffect(()=>{
    const update=()=>refresh(n=>n+1);
    window.addEventListener(event,update);
    return ()=>window.removeEventListener(event,update);
  },[]);
  const list=jobs(localStorage,host.identity()),current=list.find(j=>j.id===selected),report=archive?.report||current?.report;
  const [notes,setNotes]=useState<Awaited<ReturnType<Host["docs"]>>>([]);
  useEffect(()=>{
    let live=true;
    void host.docs().then(rows=>{if(live)setNotes(rows);}).catch(()=>{if(live)setError("暂时无法读取原文。");});
    return ()=>{live=false;};
  },[host,version]);
  useLayoutEffect(()=>{
    if(workspace?.page.open)workspace.page.pane.scrollTop=0;
  },[workspace,tab,report?.finished]);
  function changeTab(next:string){
    if(next==="定时研究")visit(true);
    switchTab(next);openArchive(undefined);select("");setError("");confirm("");
  }
  const noteFor=(j:Job)=>notes.find(n=>n.magpieId===j.id&&!n.trash);
  async function retry(j:Job){
    try{
      const note=noteFor(j);
      if(!note)throw Error("原文已移动或删除。");
      if(workspace)return await workspace.study(j.id,note.body);
      const next=await chooseResearch(host,j.id,note.body,true);
      if(next){queueResearch(next);setError("");run();}
    }catch(e){setError(String(e));}
  }
  const modes:Record<string,string>={always:"始终研究",never:"仅保存"};
  const content=<>
    {error&&<p role="alert">{error}</p>}
    {(archive||current)&&report?<div>
      <button onClick={()=>{if(workspace)changeTab(tab);else if(archive)schedule(archive.topic);else{select("");setError("");}}}>‹ {workspace&&archive?"项目报告":"全部报告"}</button>
      <h3>{archive?.title||(current&&noteFor(current)?.title)||"原记录已移动"}</h3>
      <small>{new Date(report.finished).toLocaleString()} · {(archive||current)?.model}</small>
      <p><small>{(archive||current)?.query?"近 30 天 · "+(archive||current)?.query:"本次未联网检索"}</small></p>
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
        onClick={async()=>{if(await host.open(ref).catch(()=>false)){if(!workspace||!ref.url)close();}else setError("原文已变更或链接暂时无法打开。");}}>
        <span>[{i+1}] {ref.title} <ChevronRight size={14}/></span>
        <small>{[ref.cited===false?"提供给模型，正文未引用":ref.cited?"已引用":"",i===0&&!archive?"新记录":ref.url?"公开资料":"本库",ref.source,ref.author,ref.date].filter(Boolean).join(" · ")}</small>
        {ref.url&&<small>{ref.url}</small>}
        {ref.text&&<small>{ref.text}</small>}
      </button>)}
    </div>:<>
      {!workspace&&<button className="deep-row" onClick={()=>schedule()}><span>定时研究与项目报告 ›</span><small>管理个人库的共享计划，查看设备状态和每期报告</small></button>}
      {(!workspace||tab==="研究设置")&&<>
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
      <small>配置模型后生效。始终研究会自动发送完整正文及本库相关标题和段落，可能产生费用。</small>
      {setting().mode==="always"&&<>
        <label>自动提取检索词并联网<input type="checkbox" checked={!!setting().web} onChange={e=>{
          localStorage.setItem(preference,JSON.stringify({...setting(),web:e.target.checked}));changed();
        }}/></label>
        <small>向 Crossref、GitHub 和 Hacker News 发送自动提取的关键词。涉及私人资料时建议选「每次询问」。</small>
      </>}
      <ContextChoice/>
      </>}
      {(!workspace||tab==="研究报告")&&<>
      {!list.length&&<div className="deep-empty"><Search size={26}/><b>还没有研究报告</b><p>{workspace?"打开一条摘录，从更多菜单中选择「深度研究」。":"保存文字记录时选择「保存并深度研究」。"}</p></div>}
      {list.map(j=><div key={j.id} className="deep-item deep-job">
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
    </>}
  </>;
  if(!workspace)return <Modal title={report?"研究报告":"深度研究"} className="deep-panel" onClose={close}>{content}</Modal>;
  const scheduling=tab==="定时研究"&&!archive;
  return <>
    <div className="topicTabs" role="group" aria-label="深度研究">
      {["研究报告","定时研究","研究设置"].map(name=>
        <button key={name} aria-pressed={tab===name} onClick={()=>changeTab(name)}>{name}</button>)}
    </div>
    <div className="deep-panel deep-page">
      {visited&&<div hidden={!scheduling}>
        <Schedule runner={workspace.plans} config={workspace.config} project={false} initial={workspace.topic||""}
          initialId={workspace.archiveId||""} open={a=>{switchTab("定时研究");openArchive(a);}} close={close} back={()=>changeTab("研究报告")}
          inline active={scheduling&&workspace.page.open}/>
      </div>}
      {!scheduling&&content}
    </div>
  </>;
}
