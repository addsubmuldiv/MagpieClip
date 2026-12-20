// 个人库由一个服务进程写入。领取和发出模型请求前的最后一次确认都在同一事件循环内同步落盘。
// 心跳只影响新任务的优先级，已领任务用独立凭证续期，已发送的请求永远不能自动重发。
const ttl=90000, clock=new WeakMap(), file="schedules.json";
const clean=(s,n)=>typeof s==="string"&&s.length<=n&&!/[\x00-\x1f]/.test(s);
const archive=id=>"schedule-"+id+".json";
// 用计划创建时的时区计算实际时间。夏令时跳过的分钟顺延，重复的时间只执行第一次。
export function nextTime({time,zone,days},now){
  const fmt=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"numeric",day:"numeric",
    hour:"numeric",minute:"numeric",hourCycle:"h23"});
  const wall=t=>{
    const v=Object.fromEntries(fmt.formatToParts(t).map(p=>[p.type,+p.value]));
    return Date.UTC(v.year,v.month-1,v.day,v.hour,v.minute);
  };
  const [h,m]=time.split(":").map(Number);
  const start=Math.floor(wall(now)/86400000)*86400000;
  for(let i=0;i<=7;i++){
    const goal=start+i*86400000+(h*60+m)*60000;
    if(!days.includes(new Date(goal).getUTCDay()))continue;
    const offsets=[...new Set([-1,0,1].map(d=>goal+d*86400000).map(t=>wall(t)-t))];
    const matches=offsets.map(o=>goal-o).filter(t=>wall(t)>=goal);
    const next=Math.min(...matches);
    if(Number.isFinite(next)&&next>now)return next;
  }
  throw Error("执行时间无效");
}

function validReport(r){
  return r&&typeof r.text==="string"&&r.text.trim()&&r.text.length<=64000&&
    Number.isSafeInteger(r.tokens)&&Array.isArray(r.warnings)&&r.warnings.every(s=>clean(s,500))&&
    Array.isArray(r.refs)&&r.refs.length>=1&&r.refs.every(ref=>
      ref&&typeof ref.title==="string"&&typeof ref.text==="string"&&
      ["date","author","source","name","version","magpieId"].every(k=>ref[k]===undefined||typeof ref[k]==="string")&&
      (ref.url===undefined||clean(ref.url,800)&&ref.url.startsWith("https://")));
}

// 只有用户明确确认删除的项目才清理归档。切换库、文件暂不可用或项目合并均不触发。
export function clearDeletedProjects(store,rules,remove){
  if(!rules.deletedProjects?.length)return new Set();
  const deleted=new Set(rules.deletedProjects);
  for(const t of rules.topics)deleted.delete(t.id);
  const state=store.read(file,{plans:[],history:[]});
  const plans=state.plans.filter(p=>!deleted.has(p.topic));
  const history=state.history.filter(h=>!deleted.has(h.topic));
  if(history.length!==state.history.length||plans.length!==state.plans.length){
    for(const h of state.history)if(deleted.has(h.topic)&&/^[a-f0-9]{32}$/.test(h.id))remove(archive(h.id));
    store.save(file,{...state,history,plans});
  }
  return deleted;
}

export function coordinate(store,device,data,now,ops){
  const {topics,materials,validate,digest,random,key,fail}=ops;
  const {op,role,topic,session}=data;
  if(!(role==="nas"?ops.nas:["phone","desktop"].includes(role))||!clean(session,64)||!session)fail(400);
  if(!clock.has(store))clock.set(store,new Map());
  const devices=clock.get(store);
  for(const [id,row] of devices)if(row.at+ttl<=now)devices.delete(id);
  const self=devices.get(device);
  const state=store.read(file,{plans:[],history:[]});
  const save=()=>store.save(file,state);
  const plan=state.plans.find(p=>p.topic===topic);
  const run=plan?.run;
  const eligible=p=>!p.paused&&p.next<=now&&(!p.run||p.run.until<=now)&&
    (!p.retry||p.retry<=now)&&!p.blocked;
  const defer=[...devices.values()].some(d=>d.ready&&(
    d.role==="nas"&&role!=="nas"||d.role==="desktop"&&role==="phone"));
  if(op==="leave"){
    if(self?.session===session)devices.delete(device);
    for(const p of state.plans)if(p.run?.device===device&&p.run.session===session)delete p.run;
    save();return {ok:true};
  }
  if(op==="beat"||op==="list"){
    if(op==="beat"){
      if(data.ready&&!clean(data.model,200))fail(400);
      devices.set(device,{session,role,label:data.label,ready:data.ready===true,at:now,model:data.ready?data.model:""});
      const p=state.plans.find(p=>p.run?.token===data.token&&p.run?.device===device&&p.run?.session===session&&p.run?.until>now);
      if(p){p.run.until=now+ttl;save();}
    }
    const online=[...devices.values()].map(({role,ready,model,at,label})=>({role,ready,model,at,label}));
    // 项目也能从电脑或旧版文件同步中移除。停止新任务，但保留已发送请求的回执和历史报告。
    const duePlans=state.plans.filter(eligible);
    const all=op==="list"||duePlans.length?topics(store):[];
    const ids=new Set(all.map(t=>t.id));
    const first=duePlans.filter(p=>ids.has(p.topic)).sort((a,b)=>a.next-b.next)[0];
    const due=first&&!defer?first.topic:null;
    const latest=state.history[0]?.id;
    if(op==="beat")return {due,online,latest};
    const history=data.historyTopic?state.history.filter(h=>h.topic===data.historyTopic):state.history;
    const offset=Number.isSafeInteger(data.offset)&&data.offset>0?data.offset:0;
    return {online,latest,topics:all.map(({id,title})=>({id,title})),
      plans:state.plans.filter(p=>ids.has(p.topic)).map(({run,blocked,...p})=>({...p,
        status:blocked?(blocked.at+300000>now?"sending":"uncertain"):run?.until>now?"running":p.error||"",
        owner:blocked?.role||run?.role})),
      history:history.slice(offset,offset+30).map(({seen,...item})=>item),total:history.length};
  }
  if(op==="project"){
    const t=topics(store).find(t=>t.id===topic);
    if(!t)fail(404);
    return materials(store,t,[],data.offset,data.snapshot,true);
  }
  if(op==="read"){
    if(!state.history.some(h=>h.id===data.id))fail(404);
    return store.read(archive(data.id),null);
  }
  if(op==="save"){
    const {time,days,zone,paused}=data;
    if((plan?.revision||0)!==data.revision||plan?.blocked&&plan.blocked.at+300000>now)fail(409);
    if(!topics(store).some(t=>t.id===topic)||!clean(zone,80)||!zone||!clean(time,5)||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||typeof paused!=="boolean"||
        !Array.isArray(days)||!days.length||days.length>7||days.some(d=>!Number.isInteger(d)||d<0||d>6))fail(400);
    const p={topic,time,days:[...new Set(days)].sort(),zone,paused,revision:data.revision+1};
    try{p.next=nextTime(p,now);}catch{fail(400);}
    if(plan)state.plans.splice(state.plans.indexOf(plan),1);
    state.plans.push(p);save();return {ok:true};
  }
  if(!plan)fail(409);
  const owns=r=>r&&r.device===device&&r.session===session&&r.token===data.token&&r.role===role;
  if(op==="complete"){
    if(!owns(plan.blocked)){
      if(state.history.some(h=>h.id===data.id))return {ok:true};
      fail(409);
    }
    const b=plan.blocked;
    if(b.id!==data.id||!validReport(data.report)||!clean(data.query,120))fail(400);
    const item={topic,id:b.id,title:b.title,model:b.model,role,finished:now,scheduled:b.scheduled};
    store.save(archive(b.id),{...item,query:data.query,report:{...data.report,finished:now}});
    state.history.unshift({...item,seen:data.report.refs.filter(r=>r.url).map(r=>digest(r.url+"\n"+(r.date||"")))});
    delete plan.blocked;save();return {ok:true};
  }
  if(!self?.ready||self.session!==session||self.role!==role)fail(409);
  if(op==="claim"){
    if(!eligible(plan)||defer)return {claimed:false};
    if(!topics(store).some(t=>t.id===topic)){
      plan.paused=true;plan.revision++;plan.error="removed";save();return {claimed:false};
    }
    plan.run={token:random(),device,role,session,model:self.model,until:now+ttl};
    delete plan.error;delete plan.retry;
    save();return {claimed:true,token:plan.run.token};
  }
  if(!owns(run)||run.until<=now||run.model!==self.model)fail(409);
  if(op==="release"){
    delete plan.run;plan.retry=now+60000;plan.error="retry";save();return {ok:true};
  }
  if(op==="materials"){
    const t=topics(store).find(t=>t.id===topic);
    if(!t)fail(409);
    return materials(store,t,state.history,data.offset,data.snapshot);
  }
  if(op==="dispatch"){
    if(!Array.isArray(data.sources)||!data.sources.length||!validate(data))fail(409);
    const title=topics(store).find(t=>t.id===topic)?.title;
    if(!title)fail(409);
    plan.blocked={...run,id:key(),title:title.slice(0,160),scheduled:plan.next,at:now};
    delete plan.run;
    plan.next=nextTime(plan,now);
    save();
    return {id:plan.blocked.id};
  }
  fail(400);
}
