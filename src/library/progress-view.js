import {rankSignals,suggestionKey,topicProgress} from "./research-progress.js";
import {groupReplicas} from "./notes.js";
import "./progress.css";

const place=r=>r.key==="nas"?"NAS":"本地";
const date=at=>at?new Date(at).toLocaleDateString("zh-CN",{month:"short",day:"numeric"}):"";
function el(tag,text,cls){
  const node=document.createElement(tag);
  if(text)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
function button(text,run,cls="link"){
  const node=el("button",text,cls);
  node.type="button";node.onclick=run;return node;
}
function section(host,title){
  const block=el("section",null,"progressSection");
  block.append(el("h2",title));host.append(block);
  return block;
}
function line(host,hint,title,run){
  const row=button("",run,"progressLine");
  row.append(el("small",hint),el("span",title));host.append(row);
}
function signalCard(row,show){
  const {event:e,r}=row;
  const card=el("div",null,"progressCard");
  const source=e.h?.text||e.n.title;
  card.append(el("small",[place(r),e.signal?.stance||e.kind,date(e.time)].filter(Boolean).join(" · ")),
    button(source,()=>show(row),"progressTitle"),el("p",e.detail.replace(source+" · ","")));
  if(e.signal)card.append(el("small",e.n.title+" / "+e.signal.old.title));
  return card;
}

// 启动偏好属于设备。最近课题和排序反馈按库隔离，只保留标识与投票。
export function progressView({visit,openTopic,notify,refresh,storage}){
  let id,preferences,feed={events:[],hypotheses:[]},show;
  function read(key,fallback){
    try{return JSON.parse(storage.getItem(key))??fallback;}catch{return fallback;}
  }
  function write(key,value){
    try{storage.setItem(key,JSON.stringify(value));}
    catch{notify("无法记住设置，本次窗口内仍可使用。");}
  }
  const key=()=>"magpieclip.today."+id;
  function context(identity){
    if(identity===id&&preferences)return;
    id=identity;
    const data=read(key(),{});
    preferences={last:data?.last,feedback:Array.isArray(data?.feedback)?data.feedback.filter(x=>x&&typeof x.key==="string").slice(-80):[]};
    feed={events:[],hypotheses:[]};
  }
  function remember(root,topic){
    preferences.last={root:root.key,topic:topic.id};
    write(key(),preferences);
  }
  const start=()=>read("magpieclip.startToday",false)===true;
  function today(host,roots){
    const prefs=el("label",null,"progressPref"),check=el("input");
    check.type="checkbox";check.checked=start();
    check.onchange=()=>write("magpieclip.startToday",check.checked);
    prefs.append(check,"启动时打开今天");host.append(prefs);
    const data=roots.filter(r=>r.data&&!r.error&&!r.busy);
    if(roots.some(r=>r.busy))host.append(el("small","正在整理资料…"));
    for(const r of roots)if(r.error||r.feedError)host.append(el("p",place(r)+" · "+(r.error||r.feedError),"danger"));
    const docs=groupReplicas(data.flatMap(r=>r.data.docs)).sort((a,b)=>(+b.date||0)-(+a.date||0));
    if(!docs.length&&!roots.some(r=>r.busy||r.error)){
      const empty=section(host,"记下第一个想法");
      empty.append(el("p","收集文章或想法后，在这里回顾新线索和待验证的问题。"),
        button("新建摘录",()=>document.getElementById("new").click(),"primary"));return;
    }
    const last=preferences.last;
    const root=data.find(r=>r.key===last?.root);
    const topic=root?.data.rules.topics.find(t=>t.id===last.topic);
    if(topic){
      const block=section(host,"继续研究");
      line(block,place(root),topic.title,()=>openTopic(root,topic));
    }
    const feedback=preferences.feedback;
    const ranked=rankSignals(feed.events,feedback);
    const highlights=section(host,"值得关注");
    if(!ranked.length)highlights.append(el("p","暂时没有新建议。更多记录可在研究动态中查看。"));
    for(const row of ranked){
      const card=signalCard(row,show),tools=el("div",null,"researchBar");
      function vote(value){
        preferences.feedback=[...feedback,{key:suggestionKey(row),kind:row.event.kind,vote:value}].slice(-80);
        write(key(),preferences);refresh();
      }
      tools.append(button("核对线索",()=>show(row),"primary"),
        button("有用",()=>vote("useful")),button("减少此类",()=>vote("less")));
      card.append(tools);highlights.append(card);
    }
    if(feedback.length)highlights.append(button("撤销上次推荐反馈",()=>{
      feedback.pop();write(key(),preferences);refresh();
    }));
    const pending=feed.hypotheses.filter(({h})=>h.status==="待验证").sort((a,b)=>b.h.updated-a.h.updated).slice(0,3);
    if(pending.length){
      const block=section(host,"等待验证");
      for(const row of pending)line(block,place(row.r),row.h.text,()=>show(row));
    }
    // 同一文件在本地和 NAS 只展示一次。手机摘录仍可从普通列表和搜索进入。
    const phone=docs.filter(n=>n.app==="iPhone"&&!n.trash).slice(0,3);
    if(phone.length){
      const block=section(host,"来自 iPhone");
      for(const n of phone)line(block,date(+n.date)||"摘录",n.title,()=>visit(n));
    }
    const recent=docs.filter(n=>!phone.includes(n)).slice(0,5);
    if(recent.length){
      const block=section(host,"最近添加");
      for(const n of recent)line(block,date(+n.date)||"摘录",n.title,()=>visit(n));
    }
  }
  function overview(host,r,t){
    const {claims,hypotheses,recent}=topicProgress(r,t);
    if(t.question)host.append(el("p",t.question,"progressQuestion"));
    const byId=new Map(r.data.docs.map(n=>[n.id,n]));
    const current=section(host,"已收录的观点与报告");
    if(!claims.length)current.append(el("p","还没有收录结论。可以从问答与报告中核对证据后收录。"));
    for(const c of claims.slice(-3).reverse()){
      const card=el("details",null,"progressCard");
      card.append(el("summary",c.report?.title||c.text.slice(0,100)),el("p",c.text));
      for(const ref of c.sources){
        const n=byId.get(ref.id);
        if(n&&n.version===ref.version&&n.body.includes(ref.quote))card.append(button(n.title,()=>visit(n,ref.quote)));
        else card.append(el("small","引文已变化，需复核","danger"));
      }
      current.append(card);
    }
    const signals=feed.events.filter(x=>x.r===r&&x.event.topics.includes(t.id)&&x.state==="new");
    if(signals.length){
      const block=section(host,"待核对的进展");
      for(const row of rankSignals(signals,[]))block.append(signalCard(row,show));
    }
    const pending=hypotheses.filter(h=>h.status==="待验证");
    const open=h=>show({r,h});
    if(pending.length){
      const block=section(host,"待验证假设");
      for(const h of pending.slice(0,5)){
        const count=kind=>(h.evidence||[]).filter(e=>e.kind===kind).length;
        line(block,"支持 "+count("支持")+" · 反对 "+count("反对"),h.text,()=>open(h));
      }
    }
    if(recent.length){
      const block=section(host,"最近变化");
      for(const item of recent)line(block,date(item.at)+" · "+item.kind,item.title,()=>{
        if(item.n)visit(item.n);else if(item.h)open(item.h);else openTopic(r,t,"问答与报告");
      });
    }
  }
  function update(data,open){
    // 任务进度与窗口聚焦也会刷新动态。没有内容变化时保持展开的观点和键盘焦点。
    const changed=feed.events.length!==data.events.length||feed.hypotheses.length!==data.hypotheses.length||
      data.events.some(({event,state},i)=>feed.events[i].event!==event||feed.events[i].state!==state)||
      data.hypotheses.some(({h},i)=>feed.hypotheses[i].h!==h);
    feed=data;show=open;
    return changed;
  }
  return {today,overview,context,start,remember,update,showStudy:(r,h)=>show({r,h})};
}
