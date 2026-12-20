// 仅在同一账号的个人空间转交任务。普通笔记和共享目录都不能投递任务。
// 一个任务绑定接收电脑、模型指纹和原文摘要。重复投递或回传只返回已有状态。
import {fail} from "./store.mjs";
const hex=(s,n)=>typeof s==="string"&&s.length===n&&/^[0-9a-f]+$/.test(s);
const short=(s,n)=>typeof s==="string"&&s.length<=n&&!/[\u0000-\u001f]/.test(s);

export function mailbox(store,device,data){
  const {action,id,hash,query,model,recipient}=data;
  const file="reports.json",state=store.read(file,{jobs:[]});
  const now=Date.now();
  const save=()=>store.save(file,state);
  // 只保留近期的交付记录，报告权威副本留在电脑和手机。
  state.jobs=state.jobs.filter(j=>now-j.created<30*86400000);
  const target=state.target;
  if(action==="enable"){
    if(!short(model,256)||!model||!hex(recipient,64))fail(400);
    if(target&&target.device!==device)fail(409);
    state.target={device,recipient,model,network:data.network===true};
    save();return {ok:true};
  }
  if(action==="info"){
    return target?{model:target.model,recipient:target.recipient,network:target.network}:{};
  }
  if(action==="disable"){
    if(target?.device===device){
      delete state.target;
      state.jobs=state.jobs.filter(j=>j.report);
      save();
    }
    return {ok:true};
  }
  if(action==="poll"){
    if(device!==target?.device)fail(403);
    return {jobs:state.jobs.filter(j=>!j.report&&!j.failed&&j.recipient===target.recipient)
      .map(({id,hash,query,budget})=>({id,hash,query,budget}))};
  }
  if(!hex(id,32)||!hex(hash,64))fail(400);
  const job=state.jobs.find(j=>j.id===id);
  if(job&&job.hash!==hash)fail(409);
  if(action==="submit"){
    if(!target||recipient!==target.recipient||!short(query,120)||query&&!target.network)fail(409);
    if(job){
      if(job.origin!==device||job.recipient!==recipient||query!==job.query)fail(409);
      return {ok:true};
    }
    if(state.jobs.length>=250||state.jobs.filter(j=>now-j.created<86400000).length>=30)fail(429);
    state.jobs.push({origin:device,id,hash,query,recipient,budget:data.budget===1050000?1050000:524288,created:now});
    save();return {ok:true};
  }
  if(!job)fail(409);
  if(action==="result"){
    if(device!==job.origin)fail(403);
    return {report:job.report||null,failed:!!job.failed};
  }
  if(action==="finish"){
    if(device!==target?.device||target.recipient!==job.recipient)fail(403);
    if(!job.report){
      if(data.failed===true)job.failed=true;
      else{
        const r=data.report;
        if(!r||typeof r.text!=="string"||!r.text||r.text.length>64000||
           !Array.isArray(r.refs)||r.refs.length>12||!Array.isArray(r.warnings))fail(400);
        job.report=r;job.failed=false;
      }
      save();
    }
    return {ok:true};
  }
  fail(400);
}
