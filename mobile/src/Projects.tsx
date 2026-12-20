import {useEffect,useRef,useState} from "react";
import {ArrowLeft,CalendarClock,ChevronRight,FileText,Folder,FolderPlus,Plus,RefreshCw,Search,Ellipsis,FolderInput,Trash2} from "lucide-react";
import type {Overview,Plan,Archive} from "../../src/core/schedule.js";
import {phoneScope} from "../../src/core/phone-projects.js";
import {librarySnapshot,type Entry} from "./inbox";
import {reports} from "./research";
import {usePushPage} from "./navigation";
import {api,createProject,localId,projectError,type Project,type ProjectInfo} from "./projectApi";
import {Modal} from "../../src/shared/Modal";
import {feedback,tap} from "./haptics";
import {Photo} from "./Photo";
import {rememberMembers} from "./projectSources";
import {PersonalReader} from "./PersonalReader";
import {readableLine} from "./personalFeed.js";
import "./projects.css";

type Doc={name:string;title:string;version:string;magpieId?:string;body:string;thought?:string;images?:string[];source?:string;summary?:string};
type Page={offline?:boolean;docs:Doc[];snapshot?:string;next?:number;terms:string[];question:string};
const when=(p?:Plan)=>!p?"设置时间和周期":p.paused?"已暂停":p.status==="running"||p.status==="sending"?"研究中":
  p.status==="uncertain"?"上次结果待核对":(p.days.length===7?"每天":p.days.map(d=>"周"+"日一二三四五六"[d]).join("、"))+" "+p.time;
type Props={removed:(id:string)=>void;covered:boolean;back:()=>void;sync:()=>void;read:(note:Entry)=>void};

export function Projects({covered,back,sync,read,removed}:Props){
  const [scope,bind]=useState(""),[info,set]=useState<ProjectInfo>(),[current,select]=useState<Project>();
  const [error,warn]=useState(""),[busy,loading]=useState(false),[keyword,find]=useState("");
  const [creating,create]=useState(false),[title,name]=useState(""),[terms,match]=useState(""),[question,describe]=useState("");
  const nav=usePushPage(back);
  const sequence=useRef(0);
  async function load(add=false,local=scope===localId){
    const step=++sequence.current;
    loading(true);warn("");
    try{
      const id=local?localId:await api.scope();
      if(add&&(id!==scope||!info))throw Error();
      const result=add?await createProject(id,info!,title,terms,question):null;
      const data=result?{...info!,topics:[...info!.topics,result]}:await api.request(id,"list") as ProjectInfo;
      if(sequence.current!==step||!local&&await api.scope()!==id)return;
      set(data);bind(id);
      if(result){
        void feedback("success");
        create(false);name("");match("");describe("");find("");
        select(result);
      }
    }catch(e){
      if(sequence.current===step){
        if(add)void feedback();
        if(!add){set(undefined);bind("");create(false);}
        warn(projectError(e));
      }
    }finally{if(sequence.current===step)loading(false);}
  }
  useEffect(()=>{void load();return ()=>{sequence.current++;};},[]);
  const visible=info?.topics.filter(t=>t.title.toLowerCase().includes(keyword.trim().toLowerCase()))||[];
  const hidden=!!(covered||current);
  return <>
    <main className="overlay projects" ref={nav.page} aria-hidden={hidden} aria-label="项目列表">
      <header><button onClick={tap(nav.dismiss)} aria-label="返回知识库"><ArrowLeft size={22}/></button>
        <strong>项目</strong>
        <button aria-label="刷新项目" disabled={busy||creating} onClick={tap(()=>void load())}><RefreshCw size={19}/></button>
      </header>
      {info&&<><div className="project-title"><div><h1>{scope===phoneScope||scope===localId?"本机项目":"我的项目"}</h1>
        <small>{info.topics.length} 个项目 · {info.plans.filter(p=>!p.paused).length} 个定时计划</small></div>
        <button className="soft" disabled={busy} onClick={tap(()=>create(!creating))}>{creating?"取消":<><Plus size={17}/>新建项目</>}</button></div>
        {!creating&&scope!==phoneScope&&<button className="project-switch" disabled={busy}
          onClick={tap(()=>{find("");void load(false,scope!==localId);})}>{scope===localId?"查看个人库项目":"查看本机项目"}</button>}
        {info.filesOnly&&<p>当前使用本机计划，连接个人库后会自动协调执行。</p>}
        {info.localOnly&&<p>本机项目只保存在这台手机上。个人库的计划保持不变。</p>}
        {creating?<form className="project-box" onSubmit={e=>{e.preventDefault();void load(true);}}>
          <label>项目名称<input autoFocus value={title} required placeholder="例如，产品设计" onChange={e=>name(e.target.value)}/></label>
          <label>匹配关键词<input value={terms} placeholder="多个关键词用逗号分开" onChange={e=>match(e.target.value)}/></label>
          <label>关注的问题<textarea value={question} rows={2} placeholder="想要持续了解什么？" onChange={e=>describe(e.target.value)}/></label>
          <small>保存记录时可以选择这个项目。选择自动归类时，按名称和关键词匹配。</small>
          <button className="done" disabled={busy||!title.trim()}>创建项目</button>
        </form>:<>
          {!!info.topics.length&&<label className="project-search"><Search size={17}/><input type="search" placeholder="搜索项目" value={keyword} onChange={e=>find(e.target.value)}/></label>}
          <div className="project-list">{visible.map(t=>{
            const plan=info.plans.find(p=>p.topic===t.id);
            return <button key={t.id} onClick={tap(()=>select(t))}>
              <i><Folder size={21}/></i><span><b>{t.title}</b><small>{plan?<><CalendarClock size={13}/>{when(plan)}{info.filesOnly?" · 本机":""}</>:"查看记录 · 设置定时研究"}</small></span>
              <ChevronRight size={17}/></button>;
          })}</div>
          {!visible.length&&<div className="project-empty"><FolderPlus size={36}/><h2>{keyword?"没有匹配的项目":"创建第一个项目"}</h2>
            <p>{keyword?"试试其他关键词。":"把相关记录放在一起，按自己的节奏跟进新进展。"}</p></div>}
        </>}
        {scope===phoneScope&&<div className="project-help">本机项目只保存在这台手机。连接后显示个人库的项目与计划，本机项目会保留在手机上。
          <button onClick={tap(sync)}>连接个人库 <ChevronRight size={15}/></button></div>}</>}
      {error&&<p role="alert">{error}</p>}
      {!info&&busy&&<p>正在读取项目…</p>}
      {!info&&<button className="soft" onClick={tap(()=>void load(false,true))}>使用本机项目</button>}
      {!info&&error&&<button className="soft" onClick={tap(sync)}>同步设置</button>}
    </main>
    {current&&<ProjectPage key={current.id} scope={scope} project={current} covered={covered} read={read}
      removed={id=>{removed(id);find("");select(undefined);void load();}}
      back={()=>{select(undefined);void load();}}/>}
  </>;
}

function ProjectPage({scope,project,covered,read,back,removed}:Omit<Props,"sync">&{scope:string;project:Project}){
  const [menu,choose]=useState<Doc>(),[moving,move]=useState(false);
  const [newTitle,edit]=useState<string>();
  const [review,confirm]=useState<{records:{title:string;shared:boolean}[];snapshot:string}>();
  const [working,busy]=useState(false),[failure,failed]=useState(""),[status,say]=useState("");
  const nav=usePushPage(back,()=>!working&&!menu&&!review);
  const [info,set]=useState<ProjectInfo>(),[data,show]=useState<Page>(),[preview,view]=useState<Doc>();
  const [archive,tab]=useState(false),[error,warn]=useState("");
  const [revision,refresh]=useState(0);
  const reload=()=>refresh(n=>n+1);
  useEffect(()=>{
    if(covered)return;
    let active=true;
    const topic=project.id;
    warn("");
    void (async()=>{
      const info=await api.request(scope,"list",{historyTopic:topic}) as ProjectInfo;
      if(!active)return;
      set(info);

      let page=await api.request(scope,"project",{topic},info.filesOnly) as Page;
      // 较早的定时研究服务只返回正文，改从个人库文件读取图片和图文位置。
      if(!info.filesOnly&&scope!==phoneScope&&scope!==localId&&page.docs.some(d=>!Array.isArray(d.images))){
        page=await api.request(scope,"project",{topic},true) as Page;
      }
      const first=page,docs=page.docs;
      while(active&&page.next!=null){
        if(!page.next||page.next!==docs.length)throw Error();
        page=await api.request(scope,"project",{topic,offset:page.next,snapshot:first.snapshot}) as Page;
        if(!page.docs.length||page.snapshot!==first.snapshot)throw Error();
        for(const d of page.docs)docs.push(d);
      }
      if(active){
        if(!first.offline&&scope!==localId&&scope!==phoneScope)rememberMembers(scope,topic,docs);
        show(first);
      }
    })().catch(e=>{if(active)warn(projectError(e));});
    return ()=>{active=false;};
  },[covered,revision,scope,project.id]);
  async function open(doc:Doc){
    try{
      const notes=await librarySnapshot();
      const n=notes.find(x=>scope===phoneScope||scope===localId?x.name===doc.name:!!doc.magpieId&&x.magpieId===doc.magpieId&&x.body===doc.body);
      if(n){read(n);return;}
    }catch{ /* 没有本机副本时可直接查看服务器原文。 */ }
    view(doc);
  }
  async function more(){
    if(!info)return;
    try{
      const result=await api.request(scope,"list",{historyTopic:project.id,offset:info.history.length}) as Overview;
      set({...result,history:[...info.history,...result.history]});
    }catch{warn("未能读取更多报告。");}
  }
  function close(){
    if(working)return;
    void feedback();
    choose(undefined);move(false);edit(undefined);confirm(undefined);failed("");
  }
  async function change(op:"moveRecord"|"reviewProject"|"deleteProject",to?:string,createTitle?:string){
    if(working)return;
    busy(true);failed("");warn("");say("");
    try{
      let destination=info?.topics.find(t=>t.id===to);
      if(createTitle&&info){
        destination=await createProject(scope,info,createTitle);
        to=destination.id;
        set({...info,topics:[...info.topics,destination]});
        edit(undefined);
      }
      const result=await api.request(scope,op,{topic:project.id,title:project.title,
        name:menu?.name,version:menu?.version,to,snapshot:review?.snapshot});
      if(op==="reviewProject"){confirm(result as NonNullable<typeof review>);return;}
      void feedback("success");
      if(op==="deleteProject"){removed(project.id);return;}
      choose(undefined);move(false);
      show(undefined);reload();
      say(to?"已移动到「"+destination?.title+"」":"已移至未归类");
    }catch(e){
      const message=projectError(e);
      if(menu||review)failed(message);else warn(message);
      if(op==="deleteProject"){
        window.dispatchEvent(new Event("magpie-records-changed"));
        reload();
      }
    }finally{busy(false);}
  }
  const plan=info?.plans.find(p=>p.topic===project.id);
  const online=scope===phoneScope||scope===localId?undefined:scope;
  return <><main ref={nav.page} className="overlay projects" aria-hidden={covered||!!preview} aria-label="项目详情">
    <header><button aria-label="返回项目列表" onClick={tap(nav.dismiss)}><ArrowLeft size={22}/></button><strong>项目</strong>
      <button aria-label="刷新项目详情" onClick={tap(reload)}><RefreshCw size={19}/></button></header>
    <div className="project-heading"><h1>{project.title}</h1>
      <button className="project-delete" aria-label="删除项目" disabled={working||!info}
        onClick={tap(()=>void change("reviewProject"))}><Trash2 size={17}/>删除</button></div>
    {working&&!menu&&!review&&<p role="status">正在核对项目记录…</p>}
    {status&&<p role="status">{status}</p>}
    {data?.question&&<p>{data.question}</p>}
    {!!data?.terms.length&&<small>{data.terms.join(" · ")}</small>}
    <button className="project-plan" onClick={tap(()=>reports.schedule(project.id,"",reload,scope===localId))}>
      <CalendarClock size={23}/><span><b>定时研究</b><small>{when(plan)}{info?.filesOnly?(plan?" · 本机执行":" · 本机计划"):info?.drafts?.some(p=>p.topic===project.id)?" · 待核对":""}</small></span><ChevronRight size={17}/>
    </button>
    <div className="project-tabs" role="group" aria-label="项目内容">
      <button aria-pressed={!archive} onClick={()=>{void feedback("selection");tab(false);}}>相关记录 {data?.docs.length}</button>
      {info&&<button aria-pressed={archive} onClick={()=>{void feedback("selection");tab(true);}}>研究报告 {info.total}</button>}
    </div>
    {error&&<p role="alert">{error}</p>}
    {archive?<><div className="project-list">{info?.history.map((a:Archive)=><button key={a.id} onClick={tap(()=>reports.schedule(project.id,a.id,reload,scope===localId))}>
      <FileText size={19}/><span><b>{new Date(a.finished).toLocaleDateString()} 研究报告</b><small>{a.model}</small></span><ChevronRight size={16}/>
    </button>)}</div>
      {info&&info.total>info.history.length&&<button onClick={tap(()=>void more())}>查看更早报告</button>}
      {info&&!info.total&&<p>研究完成后，每期报告和引用会出现在这里。</p>}</>:
    <><div className="project-list">{data?.docs.map(d=><div className="project-row" key={d.name}>
      <button disabled={working} onClick={tap(()=>void open(d))}>
        {!!d.images?.length&&<span className="thumb"><Photo file={d.images[0]} scope={online}/></span>}
        <span><b>{readableLine(d.title)||"图片摘录"}</b>
          <small>{readableLine((d.thought||d.body).slice(0,320))||(d.images?.length?d.images.length+" 张图片":"")}</small></span>
      </button>
      <button aria-label={"更多操作 · "+d.title} disabled={working} onClick={tap(()=>choose(d))}><Ellipsis size={21}/></button>
    </div>)}</div>
    {data?.offline&&<p>当前仅显示本机已有的项目记录。连接个人库后可读取其他资料。</p>}
    {data&&!data.offline&&!data.docs.length&&<p>还没有记录。新建记录时选择这个项目，就能把内容放在这里。</p>}
    {!data&&!error&&<p>正在查找相关记录…</p>}</>}
    {menu&&<Modal className="deep-panel project-picker project-actions" title={newTitle!==undefined?"新建项目":moving?"移动到":"记录操作"} onClose={close}>
      <p>{menu.title}</p>
      {newTitle!==undefined?<form onSubmit={e=>{e.preventDefault();if(newTitle.trim())void change("moveRecord",undefined,newTitle.trim());}}>
        <input value={newTitle} placeholder="输入项目名称" aria-label="项目名称" disabled={working} onChange={e=>edit(e.target.value)}/>
        <div><button type="button" disabled={working} onClick={tap(()=>{edit(undefined);failed("");})}>返回</button>
        <button className="done" disabled={working||!newTitle.trim()}>创建并移动</button></div>
      </form>:moving?<><button disabled={working} onClick={tap(()=>edit(""))}><FolderPlus size={18}/>新建项目</button>
        {info?.topics.filter(t=>t.id!==project.id).map(t=><button disabled={working} key={t.id}
        onClick={()=>void change("moveRecord",t.id)}><Folder size={18}/>{t.title}</button>)}
        <button disabled={working} onClick={()=>void change("moveRecord","")}>未归类</button>
        <p>移动后会保留其他项目的归属。选择「未归类」会移出所有项目。</p>
      </>:<button onClick={tap(()=>move(true))}><FolderInput size={18}/>移动到…</button>}
      {working&&<p role="status">正在移动…</p>}
      {failure&&<p role="alert">{failure}</p>}
      <button disabled={working} onClick={close}>取消</button>
    </Modal>}
    {review&&<Modal className="deep-panel project-actions" title="删除项目？" onClose={close} footer={<>
      <button disabled={working} onClick={close}>取消</button>
      <button className="project-delete" disabled={working||!!failure} onClick={()=>void change("deleteProject")}>
        {working?"正在删除…":review.records.length?"删除项目和 "+review.records.length+" 条记录":"确认删除项目"}</button></>}>
      <p>将删除「{project.title}」{info?.filesOnly?"。当前无法核对服务器上的计划和报告。":"及其定时计划和项目报告。"}
        {!!review.records.length&&"下列记录的原文也会删除，包括个人库中的同步副本。"}此操作无法撤销。</p>
      {review.records.some(r=>r.shared)&&<p role="alert">属于多个项目的记录也会从其他项目中消失。</p>}
      {!!review.records.length&&<ol>{review.records.map((r,i)=><li key={i}>{r.title}{r.shared&&"（多个项目）"}</li>)}</ol>}
      {failure&&<p role="alert">{failure}</p>}
    </Modal>}
  </main>
    {preview&&<PersonalReader note={preview} project scope={online} back={()=>view(undefined)}/>}
  </>;
}
