import {feedStore,actionState,eventsFor,stages} from "./feed-store.js";
import {createJobs,cite} from "./feed-jobs.js";
import {uid} from "./research-store.js";
import {replicaPair,visibleFeed} from "./research-replicas.js";
import {evidence} from "./research-engine.js";
import {permissionsKey} from "../clip/permissions.js";
import {recordDecision,linkedHypotheses} from "./study-log.js";
import {studyTools} from "./study-ui.js";
import {openStudy,startSubscriptions,renderUpdates,unreadCount} from "./online.js";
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

export function mountFeed({research,notify,directory,reload,openSettings}){
  const nav=document.getElementById("feed"),roots=research.list;
  let current={},d,body,tabs,error,selected="动态",pageSize=30;
  const jobs=createJobs({roots,context:()=>current,directory,reload,render});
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
  async function editHypothesis(r,h){
    const box=dialog("研究假设"),message=el("p",null,"danger");
    const form=el("form");
    box.append(form);
    const existing=r.feed.data.hypotheses.find(i=>i.id===h.id);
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
    status.value=h.status;form.append(status);
    const result=field("结果或搁置原因",h.result);
    const restart=field("搁置后，同课题出现这些词时提醒我（逗号分隔）",h.restart);
    const mute=el("label","不再提醒重启这项研究"),silenced=el("input");
    silenced.type="checkbox";silenced.checked=!!h.silenced;mute.prepend(silenced);form.append(mute);
    status.onchange=()=>{mute.hidden=restart.parentNode.hidden=status.value!=="已搁置";};
    status.onchange();
    drawSources(form,r,h.sources,n=>{box.close();visit(n);});
    const save=el("button","保存假设","primary");
    save.type="submit";
    form.append(message,save);text.focus();
    form.onsubmit=async event=>{
      event.preventDefault();
      if(!text.value.trim()){text.focus();return;}
      if(status.value==="已记录结果"&&!result.value.trim()){message.textContent="请填写结果。";result.focus();return;}
      save.disabled=true;
      const next=recordDecision(existing,{...h,text:text.value.trim(),reason:reason.value.trim(),experiment:experiment.value.trim(),
        status:status.value,result:result.value.trim(),criteria:criteria.value.trim(),scope:scope.value.trim(),
        restart:restart.value.trim(),silenced:silenced.checked});
      // 用户编辑期间其他任务可能刷新知识库。只有同一个库、同一条假设没有变化时才能继续保存。
      const live=roots().find(row=>row===r);
      const ok=live&&await change(live,data=>{
        const old=data.hypotheses.find(item=>item.id===h.id);
        if(JSON.stringify(old)!==JSON.stringify(existing))throw Error("假设已更新。");
        if(old)Object.assign(old,next);else data.hypotheses.push(next);
      });
      save.disabled=false;
      if(!ok){message.textContent="知识库或假设已变化，请刷新后再试。";return;}
      box.close();
      if(d?.open){selected="假设";render();}
      else notify("已加入研究动态的假设列表");
    };
  }
  function hypothesis(n,item={},sources=[]){
    const r=roots().find(r=>r.data?.docs.some(doc=>doc.name===n.name&&doc.version===n.version));
    if(!r?.feed||r.error)return notify("请先刷新并等待研究动态加载完成。");
    const refs=sources.length?sources.map(cite):[{id:n.id,version:n.version,quote:evidence(n)}];
    void editHypothesis(r,{id:uid(),doc:n.id,topics:n.topicIds,text:item.hypothesis||n.title,
      reason:item.reason,kind:item.kind||"待验证",experiment:item.experiment,status:stages[0],sources:refs});
  }
  function drawEvent({r,event,state}){
    const card=el("div",null,"feedCard"),{n,key,kind,topics,row,items}=event;
    const modify=(state,until)=>change(r,data=>{data.actions[key]={state,until};});
    const names=r.data.rules.topics.filter(t=>topics.includes(t.id));
    const heading=[locationOf(r),kind,...names.map(t=>t.title)];
    if(state==="snoozed")heading.push("已推迟至明天");
    if(state==="ignored")heading.push("已忽略");
    if(state==="muted")heading.push("已静音");
    card.append(el("small",heading.join(" · ")),el("b",n.title),el("p",event.detail));
    if(kind==="待确认课题")for(const t of names){
      card.append(button("归入「"+t.title+"」",async()=>{
        try{
          const next=structuredClone(r.data.rules);
          next.assign[n.id]=[...new Set([...n.topicIds,t.id])];
          await r.data.saveRules(next);
          await reload();
        }catch(e){error.textContent=String(e);}
      }));
    }
    if(event.h)card.append(button("复核假设",()=>editHypothesis(r,event.h)));
    if(row){
      drawSources(card,r,[cite({note:row.note,text:row.quote})],visit);
      card.append(el("p",row.prompt),button("加入假设",()=>hypothesis(n,{reason:row.reason,experiment:row.prompt},
        [{note:n,text:evidence(n)},{note:row.note,text:row.quote}])));
    }
    if(items)for(const item of items){
      const block=el("details");
      block.append(el("summary",item.kind+" · "+item.hypothesis),
        el("p",item.reason),el("p","适用条件与局限　"+item.limit),el("p","下一步　"+item.experiment));
      drawSources(block,r,item.sources,visit);
      block.append(button("加入假设",()=>editHypothesis(r,{id:uid(),doc:n.id,topics,text:item.hypothesis,
        kind:item.kind,reason:item.reason,experiment:item.experiment,status:stages[0],sources:item.sources})));
      card.append(block);
    }
    card.append(button("查看原文",async()=>{if(state!=="new"||await modify("read"))visit(n);}));
    if(state==="new"){
      card.append(button("已读",()=>modify("read")),button("明天再看",()=>modify("snoozed",Date.now()+86400000)),
        button("忽略",()=>modify("ignored")));
    }else if(state!=="muted")card.append(button("恢复提醒",()=>change(r,data=>{delete data.actions[key];})));
    for(const t of names)if(!r.feed.data.muted.includes(t.id))
      card.append(button("静音「"+t.title+"」",()=>change(r,data=>data.muted.push(t.id))));
    body.append(card);
  }
  function drawTasks(pending){
    body.append(el("p","已保存的原文可随时查看。中断的请求需手动确认后才会重试。"));
    for(const job of pending){
      const card=el("div",null,"feedCard");
      const isActive=jobs.active()?.id===job.id;
      const status=isActive?(jobs.active().step==="research"?"正在分析":"正在整理"):
        job.problem||(job.r?.error?"等待重新连接":!job.n?"等待同步或资料已移出":"等待处理");
      card.append(el("b",job.n?.title||"新摘录"),el("p",status));
      if(job.n)card.append(button("查看原文",()=>visit(job.n)));
      if(job.problem&&!isActive)card.append(button("重试这条",()=>jobs.retry(job)),button(job.r?.key==="nas"&&current.service?"存储与同步":"模型设置",
        ()=>openSettings(job.r?.key==="nas"&&current.service?"storage":"model")));
      if(!job.n||job.r?.error)card.append(button("刷新",reload));
      card.append(button(isActive?"停止":"取消任务",()=>jobs.discard(job)));
      body.append(card);
    }
    if(!pending.length)body.append(el("p","没有待处理任务。"));
  }
  function render(){
    const locations=roots(),pending=jobs.list();
    for(const r of locations){
      if(!r.feed)continue;
      if(r.cache!==r.feed.data){
        r.cache=r.feed.data;r.activeHypotheses=linkedHypotheses(r);
        r.events=eventsFor(r.data,{...r.cache,hypotheses:r.activeHypotheses});
      }
    }
    const {events:all,hypotheses}=visibleFeed(locations);
    for(const row of all)row.state=actionState(row.event,row.r.cache);
    const online=roots().filter(r=>r.feed).reduce((sum,r)=>sum+unreadCount(r),0);
    const count=all.filter(e=>e.state==="new").length+pending.filter(j=>j.problem).length+online;
    nav.querySelector("small").textContent=count||"";
    if(!d?.open)return;
    body.replaceChildren();tabs.replaceChildren();error.textContent="";
    if(locations.some(r=>r.shared&&r.conflict))error.textContent="研究记录有冲突，已分开显示。";
    for(const r of locations)if(r.error||r.feedError)error.textContent+=locationOf(r)+" · "+(r.error||r.feedError)+" ";
    for(const [tab,num] of [["动态",all.filter(e=>e.state==="new").length],["假设",hypotheses.length],["任务",pending.length],["联网",online],["体检"],["已处理"]]){
      const b=button(tab+(num?" · "+num:""),()=>{selected=tab;pageSize=30;render();body.scrollTop=0;},"");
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
      for(const {r,h} of hypotheses.sort((a,b)=>b.h.updated-a.h.updated).slice(0,pageSize)){
        const card=el("div",null,"feedCard");
        const names=r.data.rules.topics.filter(t=>h.topics.includes(t.id)).map(t=>t.title);
        card.append(el("small",[locationOf(r),h.status,...names].join(" · ")),el("b",h.text));
        if(h.reason)card.append(el("p",h.reason));
        if(h.experiment)card.append(el("p","下一步　"+h.experiment));
        if(h.result)card.append(el("p",h.result));
        drawSources(card,r,h.sources,visit);
        study.drawStudy(card,r,h);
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
      const rows=all.filter(e=>(e.state==="new")===(selected==="动态")).sort((a,b)=>b.event.time-a.event.time);
      total=rows.length;
      rows.slice(0,pageSize).forEach(drawEvent);
    }
    if(!body.childElementCount)body.append(el("p",selected==="假设"?"在摘录的研究线索中点「加入假设」，记录想验证的问题。":
      selected==="动态"?"暂无新动态。发现跨课题启发、需要确认的归类和证据变化时，会显示在这里。":"暂无已处理的动态。"));
    if(total>pageSize)body.append(button("查看更多",()=>{pageSize+=30;render();}));
  }
  function update(){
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
    render();
  }
  window.addEventListener("research-updated",update);
  window.addEventListener("focus",render);
  window.addEventListener("storage",e=>{if(e.key===permissionsKey)void jobs.run();});
  nav.onclick=()=>{
    d=dialog("研究动态");tabs=el("div",null,"topicTabs");body=el("div",null,"feedBody");error=el("p",null,"danger");
    d.append(tabs,error,body);
    if(jobs.list().some(j=>j.problem))selected="任务";
    render();
  };
  return {
    hypothesis,
    busy:()=>!!jobs.active(),
    context(identity,service){
      if(identity!==current.identity)d?.close();
      current={identity,service};
    }
  };
}
