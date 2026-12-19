import {feedStore,actionState,eventsFor,stages,jobKey} from "./feed-store.js";
import {relationDraft,hypothesisIndex,saveDecision} from "./feed-hypotheses.js";
import {cite} from "./ai-batch.js";
import {outputPreview} from "./ai-batch-ui.js";
import {uid} from "./research-store.js";
import {replicaPair,visibleFeed} from "./research-replicas.js";
import {evidence} from "./research-engine.js";
import {dismissLink} from "./research-insights.js";
import {permissionsKey} from "../clip/permissions.js";
import {recordDecision,linkedHypotheses} from "./study-log.js";
import {studyTools} from "./study-ui.js";
import {openStudy,startSubscriptions,resetSubscriptions,renderUpdates,unreadCount} from "./online.js";
import "./feed.css";

function el(tag,text,cls){
  const node=document.createElement(tag);
  if(text!=null)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
function button(label,click,cls="link"){
  const b=el("button",label,cls);
  b.type="button";b.onclick=click;
  return b;
}
const locationOf=r=>r.key==="nas"?"NAS":"本地";
function dialog(title){
  const d=el("dialog",null,"feedDialog"),header=el("header");
  header.append(el("h2",title),button("关闭",()=>d.close()));d.append(header);
  document.body.append(d);d.onclose=()=>d.remove();d.showModal();
  return d;
}
function drawSources(parent,r,sources,visit){
  for(const source of sources){
    const doc=r.data.docs.find(n=>n.id===source.id);
    const row=el("div",null,"feedQuote");
    if(doc)row.append(button(doc.title,()=>visit(doc)));
    if(!doc||doc.version!==source.version)row.append(el("span",doc?"来源已变化，需复核":"原始资料已移出","danger"));
    row.append(el("p",source.quote));
    parent.append(row);
  }
}

export function mountFeed({research,notify,directory,reload,openSettings,createJobs}){
  const nav=document.getElementById("feed"),roots=research.list;
  const d=research.page(nav,"研究动态");
  const tabs=el("div",null,"topicTabs"),body=el("div",null,"feedBody"),error=el("p",null,"danger");
  d.content.classList.add("feedDialog");
  d.content.append(tabs,error,body);
  let current={},selected="动态",pageSize=30;
  let currentStatus,priority;
  const first=row=>Number(row.r===priority?.r&&
    (row.h?row.h.id===priority.h?.id:row.event.key===priority.event?.key));
  const jobs=createJobs({roots,context:()=>current,directory,reload,render,
    progress:task=>{if(currentStatus?.isConnected)currentStatus.textContent=task.status;}
  });
  const study=studyTools({el,button,dialog,visit,change,reload,notify,openStudy,drawSources});
  function visit(n){
    d?.close();
    if(n.magpieId)research.focus(n.magpieId);
    research.activate(n.name);
  }
  async function change(r,edit){
    try{
      if(!roots().includes(r)||r.error||!r.feed)throw Error("请先刷新知识库。");
      await r.feed.change(edit);
      render();return true;
    }catch(e){
      const text="未能保存，请刷新后重试。"+String(e);
      if(d?.open)error.textContent=text;else notify(text);
      return false;
    }
  }
  async function editHypothesis(r,h,origin,finish=false){
    const existing=r.feed.data.hypotheses.find(i=>i.id===h.id);
    const box=dialog(finish?"记录结论":existing?"编辑已有假设":"研究假设"),message=el("p",null,"danger");
    const form=el("form");
    box.append(form);
    function field(label,value,required=false){
      const node=el("textarea");
      node.rows=2;node.value=value||"";node.required=required;
      node.maxLength=4000;
      const wrap=el("label",label);
      wrap.append(node);form.append(wrap);return node;
    }
    const text=field("待验证的问题",h.text,true);
    const scope=field("适用范围",h.scope);
    const criteria=field("判断标准",h.criteria);
    const reason=field("支持或反对的理由",h.reason);
    const experiment=field("下一步",h.experiment);
    const status=el("select");
    status.setAttribute("aria-label","假设状态");
    for(const key of stages)status.append(new Option(key,key));
    status.value=finish?"已记录结果":h.status;form.append(status);
    if(finish){
      for(const run of h.experiments||[])form.append(el("p",run.title+" · "+(run.result||"尚无结果")+
        (run.comparable?"":" · 不可比较，"+(run.reason||"请核对条件"))));
      for(const e of h.evidence||[])form.append(el("small",e.kind+" · "+e.title));
    }
    const result=field("结果或搁置原因",h.result);
    const restart=field("搁置后，同课题出现这些词时提醒我（逗号分隔）",h.restart);
    const mute=el("label","不再提醒重启这项研究"),silenced=el("input");
    silenced.type="checkbox";silenced.checked=!!h.silenced;mute.prepend(silenced);form.append(mute);
    status.onchange=()=>{
      mute.hidden=restart.parentNode.hidden=status.value!=="已搁置";
      result.parentNode.hidden=status.value==="待验证"&&!result.value;
    };
    status.onchange();
    drawSources(form,r,h.sources,n=>{box.close();visit(n);});
    const save=el("button","保存假设","primary");
    save.type="submit";
    const footer=el("footer");
    footer.append(message,save);form.append(footer);
    if(finish)result.focus();else text.focus();
    form.onsubmit=async event=>{
      event.preventDefault();
      if(!text.value.trim()){text.focus();return;}
      if(status.value==="已记录结果"&&!result.value.trim()){message.textContent="请填写结果。";result.focus();return;}
      save.disabled=true;
      // 首次采纳时可能已改写模型问题，保留最初的提议以识别同一条动态。
      const previous=existing??(origin?.item?{text:origin.item.hypothesis}:undefined);
      const next=recordDecision(previous,{...h,text:text.value.trim(),reason:reason.value.trim(),experiment:experiment.value.trim(),
        status:status.value,result:result.value.trim(),criteria:criteria.value.trim(),scope:scope.value.trim(),
        restart:restart.value.trim(),silenced:silenced.checked});
      // 用户编辑期间其他任务可能刷新知识库。只有同一个库、同一条假设没有变化时才能继续保存。
      const live=roots().find(row=>row===r);
      const ok=live&&await change(live,data=>saveDecision(data,existing,next,origin));
      save.disabled=false;
      if(!ok){message.textContent="知识库或假设已变化，请刷新后再试。";return;}
      box.close();
      if(d.open){selected="假设";render();d.pane.scrollTop=0;}
      else notify("已加入研究动态的假设列表");
    };
  }
  function hypothesis(n,item={},sources=[],event){
    const r=roots().find(r=>r.data?.docs.some(doc=>doc.name===n.name&&doc.version===n.version));
    if(!r?.feed||r.error)return notify("请先刷新并等待研究动态加载完成。");
    const refs=event?.items?item.sources:sources.length?sources.map(cite):[{id:n.id,version:n.version,quote:evidence(n)}];
    const docs=new Map(r.data.docs.map(doc=>[doc.id,doc]));
    const row=item.relation;
    let origin;
    if(row||item.kind&&item.hypothesis){
      const index=hypothesisIndex(r.feed.data.hypotheses,docs);
      const proposal=row?null:event?.items?item:{...item,sources:refs};
      const existing=row?index.relation(n,row.note):index.analysis(proposal);
      if(existing)return editHypothesis(r,existing);
      // 阅读页和动态入口共用同一份资料联系。任选一边进入，都处理对应的提醒。
      if(row&&!event)event=r.events?.find(e=>e.row&&
        [e.n,e.row.note].every(note=>refs.some(s=>s.id===note.id&&s.version===note.version)));
      origin={docs,event,item:proposal};
    }
    const draft=row?relationDraft(n,row,refs):{
      doc:n.id,topics:[...new Set(refs.flatMap(s=>docs.get(s.id)?.topicIds||[]))],text:item.hypothesis||n.title,
      reason:item.reason,kind:item.kind||"待验证",experiment:item.experiment,scope:item.limit,sources:refs};
    void editHypothesis(r,{id:uid(),status:stages[0],...draft},origin);
  }
  function drawEvent({r,event,state}){
    const card=el("div",null,"feedCard"),{n,key,kind,topics,row,items}=event;
    const modify=(state,until)=>change(r,data=>{data.actions[key]={state,until};});
    const apply=edit=>research.save(r,edit).catch(e=>{error.textContent=String(e);});
    const names=r.data.rules.topics.filter(t=>topics.includes(t.id));
    const heading=[locationOf(r),kind,...names.map(t=>t.title)];
    if(row?.kind&&row.kind!==kind)heading.splice(2,0,row.kind);
    if(state==="snoozed")heading.push("已推迟至明天");
    if(state==="ignored")heading.push("已忽略");
    if(state==="muted")heading.push("已静音");
    if(event.processed)heading.push("已建立假设");
    card.append(el("small",heading.join(" · ")),el("b",n.title));
    const actions=el("div",null,"feedActions"),more=el("details");
    more.append(el("summary","更多"));
    if(kind==="待确认课题"){
      for(const hint of event.hints){
        const t=names.find(topic=>topic.id===hint.id);
        if(!t)continue;
        card.append(el("p",hint.reason),
          button("归入「"+t.title+"」",()=>apply(next=>next.assign[n.id]=[...new Set([...n.topicIds,t.id])])),
          button("不相关",()=>apply(next=>((next.rejected??={})[n.id]??=[]).push(t.id))));
      }
    }else card.append(el("p",event.detail));
    if(event.signal&&event.h){
      const {h,signal:{old,original,quote,stance}}=event;
      card.append(el("strong",stance+" · "+h.text));
      const source=cite({note:n,text:quote});
      drawSources(card,r,[cite({note:old,text:original}),source],visit);
      const kinds=el("details");
      kinds.append(el("summary","收录为证据"),el("small","请核对条件，再把新资料记入假设。"));
      const choices=el("div",null,"feedActions");
      kinds.append(choices);card.append(kinds);
      for(const kind of ["支持","反对","待判断"]){
        const accept=button("记为"+kind,async()=>{
          accept.disabled=true;
          const ok=await change(r,data=>{
            const target=data.hypotheses.find(item=>item.id===h.id);
            if(!target||target.status!=="待验证"||target.text!==h.text||
              target.evidence?.some(e=>e.source?.id===n.id))throw Error("假设或证据已变化。");
            const id=uid();
            (target.evidence??=[]).push({id,title:n.title,kind,updated:Date.now(),source});
            (target.history??=[]).push({at:Date.now(),status:target.status,comment:"添加"+kind+"证据「"+n.title+"」"});
            data.actions[key]={state:"read"};
            // 手动判断的反证保留在历史中，不再要求用户立刻处理同一条记录。
            const doc=r.data.docs.find(v=>v.id===target.doc);
            if(kind==="反对"&&doc)data.actions[["假设出现反证",doc.id,doc.version,h.id,id].join(":")]={state:"read"};
          });
          if(ok)notify("证据已加入假设");else accept.disabled=false;
        });
        choices.append(accept);
      }
    }
    if(event.h)card.append(button("复核假设",()=>editHypothesis(r,event.h)));
    if(row){
      const sources=[{note:n,text:row.sourceQuote||evidence(n)},{note:row.note,text:row.quote}];
      drawSources(card,r,sources.filter(s=>s.text).map(cite),visit);
      card.append(el("p","待验证 · "+row.prompt));
      actions.append(event.saved?button("查看假设",()=>editHypothesis(r,event.saved),"primary"):
        button("加入假设",()=>hypothesis(n,{relation:row},sources,event),"primary"));
      more.append(button("忽略这两条资料的联系",()=>apply(next=>dismissLink(next,n,row.note))));
    }
    if(items)for(const [i,item] of items.entries()){
      const block=el("details");
      const saved=event.savedItems[i];
      block.append(el("summary",(saved?"已建立假设 · ":"")+item.kind+" · "+item.hypothesis),
        el("p",item.reason),el("p","适用条件与局限　"+item.limit),el("p","下一步　"+item.experiment));
      drawSources(block,r,item.sources,visit);
      block.append(saved?button("查看假设",()=>editHypothesis(r,saved)):
        button("加入假设",()=>hypothesis(n,item,[],event)));
      card.append(block);
    }
    actions.append(button("查看原文",async()=>{if(state!=="new"||await modify("read"))visit(n);}));
    if(state==="new"){
      actions.append(button("明天再看",()=>modify("snoozed",Date.now()+86400000)));
      more.append(button("标为已读",()=>modify("read")),button("忽略本次提醒",()=>modify("ignored")));
    }else if(state!=="muted"&&!event.processed)actions.append(button("恢复提醒",()=>change(r,data=>{delete data.actions[key];})));
    for(const t of names)if(!r.feed.data.muted.includes(t.id))
      more.append(button("静音「"+t.title+"」",()=>change(r,data=>data.muted.push(t.id))));
    if(more.childElementCount>1)actions.append(more);
    card.append(actions);
    body.append(card);
  }
  function drawTasks(pending){
    body.append(el("p","已保存的原文可随时查看。中断的请求需手动确认后才会重试。"));
    for(const job of pending){
      const card=el("div",null,"feedCard");
      const active=jobs.active()?.id===job.id?jobs.active():null;
      const step=active?.step||job.running||(job.organize?"organize":"research");
      const status=active?.status||job.problem||(job.r?.error?"等待重新连接":!job.n?"等待同步或资料已移出":
        job.r.insightsPending&&step==="research"?"正在查找相关资料":"等待处理");
      const line=el("p",status);
      if(active)currentStatus=line;
      card.append(el("b",job.n?.title||"新摘录"),el("small",step==="research"?"研究分析":"整理摘录"),line);
      if(job.n)card.append(button("查看原文",()=>visit(job.n)));
      if(job.problem&&!active){
        if(job.result?.output)card.append(outputPreview(job.result.output));
        if(job.result?.prepared&&!job.requiresApproval){
          const save=button("重试保存 · 不再调用模型",()=>jobs.retry(job,true));
          save.disabled=!!jobs.active()||job.r?.busy;
          card.append(save);
        }else if(job.n&&!job.r?.error){
          card.append(button(job.running||job.requiresApproval?"确认重新发送（可能计费）":"重试这条",()=>jobs.retry(job)));
        }
        if(job.action==="settings")card.append(button("模型设置",()=>openSettings("model")));
        if(job.action==="permission"||job.requiresApproval)card.append(button("检查自动处理权限",()=>openSettings("clips")));
        if(job.action==="storage"||job.result?.prepared)card.append(button("存储与同步",()=>openSettings("storage")));
      }
      if(!job.n||job.r?.error||job.action==="refresh")card.append(button("刷新",reload));
      if(!active?.saving)card.append(button(active?"停止":"取消任务",()=>jobs.discard(job)));
      body.append(card);
    }
    if(!pending.length)body.append(el("p","没有待处理任务。"));
  }
  function render(){
    const locations=roots(),pending=jobs.list();
    for(const r of locations){
      if(!r.feed)continue;
      if(r.cache!==r.feed.data||r.cachedInsights!==r.insights){
        r.cachedInsights=r.insights;
        r.cache=r.feed.data;r.activeHypotheses=linkedHypotheses(r);
        r.events=eventsFor(r.data,{...r.cache,hypotheses:r.activeHypotheses},r.insights);
      }
    }
    const {events:all,hypotheses}=visibleFeed(locations);
    for(const row of all)row.state=actionState(row.event,row.r.cache);
    const online=roots().filter(r=>r.feed).reduce((sum,r)=>sum+unreadCount(r),0);
    const count=all.filter(e=>e.state==="new").length+pending.filter(j=>j.problem).length+online;
    nav.querySelector("small").textContent=count||"";
    research.progress({events:all,hypotheses},open);
    if(!d?.open)return;
    body.replaceChildren();tabs.replaceChildren();error.textContent="";
    if(locations.some(r=>r.shared&&r.conflict))error.textContent="研究记录有冲突，已分开显示。";
    for(const r of locations)if(r.error||r.feedError)error.textContent+=locationOf(r)+" · "+(r.error||r.feedError)+" ";
    for(const [tab,num] of [["动态",all.filter(e=>e.state==="new").length],["假设",hypotheses.length],["任务",pending.length],["联网",online],["体检"],["已处理"]]){
      const b=button(tab+(num?" · "+num:""),()=>{selected=tab;pageSize=30;render();d.pane.scrollTop=0;},"");
      b.setAttribute("aria-pressed",String(selected===tab));tabs.append(b);
    }
    if(selected==="任务"){drawTasks(pending);return;}
    if(selected==="体检"||selected==="联网"){
      for(const r of roots().filter(r=>r.feed)){
        const block=el("div");
        if(selected==="联网"){
          block.append(button(locationOf(r)+" · 查找已有工作",()=>openStudy({query:"",topics:[],root:r})));
          renderUpdates(r,block);
        }else study.health(r,block);
        body.append(block);
      }
      return;
    }
    let total=hypotheses.length;
    if(selected==="假设"){
      for(const {r,h} of hypotheses.sort((a,b)=>first(b)-first(a)||b.h.updated-a.h.updated).slice(0,pageSize)){
        const card=el("div",null,"feedCard");
        const names=r.data.rules.topics.filter(t=>h.topics.includes(t.id)).map(t=>t.title);
        card.append(el("small",[locationOf(r),h.status,...names].join(" · ")),el("b",h.text));
        if(h.reason)card.append(el("p",h.reason));
        if(h.criteria)card.append(el("p","判断标准　"+h.criteria));
        if(h.experiment)card.append(el("p","下一步　"+h.experiment));
        if(h.result)card.append(el("p",h.result));
        drawSources(card,r,h.sources,visit);
        study.drawStudy(card,r,h);
        if(h.status==="待验证")card.append(button("记录结论",()=>editHypothesis(r,h,null,true),"primary"));
        if(h.status==="已记录结果")card.append(button("重新验证",()=>editHypothesis(r,{...h,status:"待验证",result:""})));
        card.append(button("编辑假设",()=>editHypothesis(r,h)));body.append(card);
      }
    }else{
      if(selected==="已处理"){
        const pair=replicaPair(locations);
        for(const r of locations)if(r.feed)for(const id of r.feed.data.muted){
          if(r===pair?.second&&pair.first.feed?.data.muted.includes(id))continue;
          const t=r.data.rules.topics.find(t=>t.id===id);
          body.append(button("取消静音 · "+(t?.title||"已移出的课题"),()=>change(r,data=>data.muted=data.muted.filter(k=>k!==id))));
        }
      }
      const rows=all.filter(e=>(e.state==="new")===(selected==="动态")).sort((a,b)=>first(b)-first(a)||b.event.time-a.event.time);
      total=rows.length;
      rows.slice(0,pageSize).forEach(drawEvent);
    }
    if(!body.childElementCount)body.append(el("p",selected==="假设"?"在摘录的研究线索中点「加入假设」，记录想验证的问题。":
      selected==="动态"?"暂无新动态。发现跨课题启发、需要确认的归类和证据变化时，会显示在这里。":"暂无已处理的动态。"));
    if(total>pageSize)body.append(button("查看更多",()=>{pageSize+=30;render();}));
  }
  function update(){
    if(!roots().length)jobs.reset();
    for(const r of roots()){
      if(r.busy||r.error||r.feedLoading||!r.data)continue;
      r.feedLoading=true;
      feedStore(r.data.io).then(store=>{
        if(!roots().includes(r))return;
        r.feed=store;r.feedIdentity=current.identity;
        research.updateFeed(r);
        startSubscriptions({roots,notify,render,identity:current.identity});
        render();void jobs.run();
      },e=>{r.feedError=String(e);research.updateFeed(r);render();});
    }
    render();void jobs.run();
  }
  window.addEventListener("research-updated",update);
  window.addEventListener("focus",render);
  window.addEventListener("storage",e=>{if(!e.key||e.key===permissionsKey||e.key.startsWith(jobKey))jobs.checkPermissions();});
  function open(row){
    priority=row;
    d.show();
    if(row)selected=row.h?"假设":row.state==="new"?"动态":"已处理";
    else if(jobs.list().some(j=>j.problem))selected="任务";
    render();
  }
  nav.onclick=()=>open();
  return {
    hypothesis,
    busy:()=>!!jobs.active(),
    context(identity,service){
      if(identity!==current.identity){jobs.reset();resetSubscriptions();d?.close();}
      current={identity,service};
    }
  };
}
