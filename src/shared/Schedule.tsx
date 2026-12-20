import {useEffect,useState} from "react";
import type {Archive,Config,Overview,Plan,Scheduler} from "../core/schedule.js";
import {Modal} from "./Modal";

const days=[0,1,2,3,4,5,6];
const label=(role:string)=>role==="nas"?"NAS":role==="desktop"?"电脑":"iPhone";
const state:Record<string,string>={
  sending:"已请求模型，等待报告",running:"正在准备研究资料",uncertain:"请求结果待核对。核对后保存计划，从下一期恢复。",
  retry:"未能准备资料，稍后重试。请检查项目记录和公开检索词。",removed:"项目已移除"
};
function PlanEditor({plan,topic,save,busy,offline=false}:{offline?:boolean;plan?:Plan;topic:string;save:(p:object)=>void;busy:boolean}){
  const [time,setTime]=useState(plan?.time||"08:00");
  const [selected,setDays]=useState(plan?.days??days);
  const [paused,pause]=useState(plan?.paused??false);
  const zone=plan?.zone||Intl.DateTimeFormat().resolvedOptions().timeZone;
  const locked=plan?.status==="sending";
  return <div className="deep-item">
    <label>执行时间<input type="time" value={time} onChange={e=>setTime(e.target.value)}/></label>
    <div className="deep-chips">
      <button aria-pressed={selected.length===7} onClick={()=>setDays(days)}>每天</button>
      {days.map(d=><button key={d} aria-pressed={selected.includes(d)}
        onClick={()=>setDays(selected.includes(d)?selected.filter(x=>x!==d):[...selected,d])}>周{"日一二三四五六"[d]}</button>)}
    </div>
    <small>{zone} · 选择一周内需要执行的日期。</small>
    <label>启用计划<input type="checkbox" checked={!paused} onChange={e=>pause(!e.target.checked)}/></label>
    {plan&&<p>{plan.status?(plan.owner?label(plan.owner)+" · ":"")+state[plan.status]:plan.paused?"已暂停":
      "下次执行 · "+new Date(plan.next).toLocaleString("zh-CN",{timeZone:zone})}</p>}
    <button disabled={locked||busy||!time||!selected.length} className="deep-primary"
      onClick={()=>save({topic,revision:plan?.revision||0,time,days:selected,zone,paused})}>
      {offline?"保存到本机":plan?"保存计划":"创建计划"}</button>
  </div>;
}

export function Schedule({runner,config,close,back,open,initial,initialId,project,inline,active=true}:{
  inline?:boolean;active?:boolean;
  project:boolean;runner:Scheduler;config:Config;close:()=>void;back:()=>void;open:(a:Archive)=>void;initial:string;initialId:string;
}){
  const [info,set]=useState<Overview>(),[topic,select]=useState(initial),[scope,bind]=useState("");
  const [busy,loading]=useState(false),[error,warn]=useState(""),[status,say]=useState("");
  const [model,current]=useState(""),[offset,page]=useState(0);
  const [draft,edit]=useState<Plan>();
  const [dirty,conflict]=useState(false);
  const bound=runner.enabled(scope),local=scope==="iphone-local";
  const historyTopic=project?initial:undefined;
  async function refresh(id:string,at:number,reset=false){
    const result=await runner.request(id,"list",{offset:at,historyTopic}) as Overview;
    const selected=topic||result.plans.find(p=>!p.paused&&result.topics.some(t=>t.id===p.topic))?.topic||result.topics[0]?.id||"";
    const plan=result.plans.find(p=>p.topic===selected);
    set(result);bind(id);page(at);select(selected);
    if(reset){edit(plan);conflict(false);}
    else if(plan?.revision!==draft?.revision)conflict(true);
    current((await runner.ready(id))?.model||"");
  }
  async function run(fn:()=>Promise<void>){
    loading(true);warn("");say("");
    try{await fn();}
    catch(e){warn(String(e).includes("请先配置")?String(e).replace("Error: ",""):
      "未能更新计划。请刷新后重试，检查项目或执行权限是否有变化。");}
    finally{loading(false);}
  }
  async function read(id:string,report:string){
    const a=await runner.request(id,"read",{id:report}) as Archive;
    if(typeof a?.report?.text!=="string"||!Array.isArray(a.report.refs)||!Array.isArray(a.report.warnings))throw Error();
    open(a);
  }
  useEffect(()=>{void run(async()=>{
    const id=await runner.scope();
    await refresh(id,0,true);
    if(initialId)await read(id,initialId);
  });},[]);
  useEffect(()=>{
    if(!scope||busy||!active)return;
    let live=true;
    const timer=setInterval(async()=>{
      try{
        const result=await runner.request(scope,"list",{offset,historyTopic}) as Overview;
        if(!live)return;
        set(result);
        if(result.plans.find(p=>p.topic===topic)?.revision!==draft?.revision)conflict(true);
      }catch{if(live)warn("连接中断，恢复后请刷新。");}
    },30000);
    return ()=>{live=false;clearInterval(timer);};
  },[scope,busy,offset,topic,draft,historyTopic,active]);
  const pending=info?.drafts?.find(p=>p.topic===topic);
  const shared=info?.plans.find(p=>p.topic===topic);
  const nas=info?.online.find(d=>d.role==="nas"&&d.ready);
  const pc=info?.online.find(d=>d.role==="desktop"&&d.ready);
  const content=<>
    <div className="deep-nav">{inline?<h3>执行设备</h3>:<button onClick={back}>‹ {project?"返回项目":"深度研究"}</button>}
      <button disabled={busy} onClick={()=>void run(async()=>refresh(await runner.scope(),0,true))}>刷新</button></div>
    {error&&<p role="alert">{error}</p>}
    {info?<><div className="deep-card">
      {info.filesOnly&&info.nasManaged&&<small>暂时无法连接 NAS。修改将在重连后同步，期间 NAS 仍按原计划执行。</small>}
      {info.filesOnly&&!info.nasManaged&&<small>本机可独立执行已保存的计划，报告保存在本机。无法与其他设备联系时，请只在一台设备上启用同一项目。</small>}
      <b>{info.filesOnly?(info.nasManaged?"等待同步":"本机独立执行"):nas?"NAS 自动执行":local?"本机项目":pc?"电脑优先执行":info.online.some(d=>d.ready)?"手机可接管":"等待可执行的设备"}</b>
      {nas&&<small>手机和电脑共用这份计划。保存后即使两端都关闭，NAS 也会按时执行。</small>}
      {info.nasManaged&&!info.filesOnly&&!nas&&<small>NAS 暂时无法执行，已允许接管的设备可继续研究。</small>}
      {info.online.map((d,i)=><small key={i}>{d.label||label(d.role)} · {d.ready?d.model:"未启用或模型不可用"} · {new Date(d.at).toLocaleTimeString()}</small>)}
      <label>{info.nasManaged?"允许本机在 NAS 无法执行时接管":"允许本机自动执行"}<input type="checkbox" disabled={busy} checked={bound} onChange={e=>{
        const on=e.target.checked;
        void run(async()=>{
          await runner.setEnabled(scope,on);await config.permission?.(on);await refresh(scope,offset);
        });
      }}/></label>
      {bound&&!model&&<p>请检查模型和联网权限。更换模型后请关闭再开启。</p>}
      <small>自动从项目记录提词，检索近 30 天的公开资料。按相关性将项目原文和检索结果发送给执行设备配置的研究模型，可能产生费用。</small>
      <details><summary>执行与联网说明</summary>
        <small>{local?"本机项目只在这台手机运行。":info.nasManaged?"连接个人库时，按 NAS、电脑、手机的顺序执行。失联时本机等待同步。":"连接个人库时电脑优先，电脑 90 秒未响应后手机可接管。无法协调时只运行在本机保存过的计划。"}检索词会发给 Crossref、GitHub 和 Hacker News。手机由系统安排后台时间，可能延后。上划退出后请重新打开应用，检查到期计划。</small>
      </details>
    </div>
    {info.topics.length?<>{project?<h3>{info.topics.find(t=>t.id===topic)?.title||"项目已移除"}</h3>:<label>项目<select aria-label="项目" value={topic} disabled={busy} onChange={e=>{
      const id=e.target.value;select(id);edit(info.plans.find(p=>p.topic===id));conflict(false);say("");
    }}>{info.topics.map(t=><option key={t.id} value={t.id}>{t.title}{info.plans.some(p=>p.topic===t.id)?" · 已配置":""}</option>)}</select></label>}
      {dirty&&<p role="alert">另一台设备已修改计划，请刷新后再编辑。</p>}
      {pending&&<div className="deep-card">
        <b>{shared?"个人库已有计划，请核对后选择":"本机计划待同步"}</b>
        <small>本机 · {pending.days.length===7?"每天":pending.days.map(d=>"周"+"日一二三四五六"[d]).join("、")} {pending.time} · {pending.zone}{pending.paused?" · 已暂停":""}</small>
        {shared&&<small>个人库 · {shared.days.length===7?"每天":shared.days.map(d=>"周"+"日一二三四五六"[d]).join("、")} {shared.time} · {shared.zone}{shared.paused?" · 已暂停":""}</small>}
        <button disabled={busy||dirty||!!shared?.status&&["running","sending","uncertain"].includes(shared.status)} onClick={()=>void run(async()=>{
          await runner.request(scope,"save",{...pending,revision:shared?.revision??0});
          await refresh(scope,0,true);say("已同步本机计划");
        })}>{shared?"改用本机计划":"立即同步"}</button>
        <button disabled={busy} onClick={()=>void run(async()=>{
          await runner.request(scope,"dropDraft",{topic});await refresh(scope,0,true);
        })}>{shared?"保留个人库计划":"取消待同步计划"}</button>
      </div>}
      {!pending&&topic&&info.topics.some(t=>t.id===topic)&&<PlanEditor offline={info.filesOnly} key={topic+":"+draft?.revision+":"+!!info.filesOnly} topic={topic} plan={shared}
        busy={busy||dirty} save={p=>void run(async()=>{
          const result=await runner.request(scope,info.filesOnly?"saveDraft":"save",p) as {onDevice?:boolean};
          await refresh(scope,0,true);say(result?.onDevice&&info.nasManaged?"已保存到本机，等待同步到 NAS":result?.onDevice||local?"已保存到本机":"计划已同步");
        })}/>}
      {status&&<p role="status">{status}</p>}</>:<p>还没有项目，请先在知识库中创建项目。</p>}
    <h3>项目报告 · {info.total}</h3>
    {info.history.map(a=><button className="deep-row" key={a.id} disabled={busy} onClick={()=>void run(()=>read(scope,a.id))}>
      <span>{a.title} ›</span><small>{new Date(a.finished).toLocaleString()} · {label(a.role)} · {a.model}</small>
    </button>)}
    {offset>0&&<button onClick={()=>void run(()=>refresh(scope,offset-30))}>上一页</button>}
    {offset+30<info.total&&<button onClick={()=>void run(()=>refresh(scope,offset+30))}>下一页</button>}
    {!info.total&&<small>每期研究完成后，报告和引用会在这里归档。</small>}
    </>:busy&&<p>正在读取计划…</p>}
  </>;
  return inline?content:<Modal title="定时研究" className="deep-panel" onClose={close}>{content}</Modal>;
}
