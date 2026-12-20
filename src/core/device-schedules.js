// 计划和本机报告按知识库隔离。已连接时由个人库协调，当服务不可用时，只有在这台设备上
// 保存过的计划才会自动运行。另一个设备同步来的计划不在断线时接管，避免双方反复重试。
import {coordinate,nextTime} from "./plan-state.js";

const settings=({topic,time,days,zone,paused})=>({topic,time,days,zone,paused});
const same=(a,b)=>a.time===b.time&&a.zone===b.zone&&a.paused===b.paused&&
  a.days.slice().sort().join()===b.days.slice().sort().join();
const key=()=>crypto.randomUUID().replaceAll("-","");
const denied=e=>/个人库已切换|账号已变更|权限不足|设备已失效|[（(](401|403|409|422)[)）]/.test(String(e));
const fail=()=>{throw Error("计划已变化，请刷新后重试。");};
export function deviceSchedules(db,{role,send,projects,documents,hash,now=Date.now}){
  const spaces=new Map();
  function create(id){
    const prefix="magpie.device.schedule."+id+".";
    const store={
      read:(k,initial)=>JSON.parse(db.getItem(prefix+k)||"null")??initial,
      save:(k,v)=>db.setItem(prefix+k,JSON.stringify(v))
    };
    const state=()=>store.read("schedules.json",{plans:[],history:[]});
    const topics=()=>store.read("topics",[]);
    const remote=async data=>{
      const answer=await send(id,{action:"schedule",...data});
      if(["list","beat","save"].includes(data.op)&&answer){
        const managed=!!answer.nasManaged;
        if(store.read("nasManaged",false)!==managed)store.save("nasManaged",managed);
      }
      return answer;
    };
    const find=(rows,t)=>rows.find(p=>p.topic===t);
    const owned=(s,token)=>!!token&&s.plans.some(p=>p.run?.token===token||p.blocked?.token===token);
    let fallback=false,syncing;
    function remember(rows){
      const brief=rows.map(({id,title})=>({id,title}));
      if(JSON.stringify(brief)!==JSON.stringify(topics()))store.save("topics",brief);
    }
    async function materials(_,topic,history){
      const result=await documents(id,topic.id);
      const docs=result.docs.filter(n=>n.body?.trim()&&!n.magpieDocument&&!n.sourceId)
        .map(({name,version,body,title,magpieId})=>({name,version,body,title,magpieId}));
      const seen=await Promise.all([...new Set(history.filter(h=>h.topic===topic.id).flatMap(h=>h.seen))].map(hash));
      return {docs,seen,version:topic.id,title:topic.title,terms:result.terms||[],question:result.question||""};
    }
    async function local(data){
      const docs=data.op==="dispatch"?(await documents(id,data.topic)).docs:[];
      return coordinate(store,role,{...data,role},now(),{topics,materials,key,random:key,fail,digest:v=>v,
        validate:({version,sources})=>version===data.topic&&sources.every(r=>
          docs.some(n=>n.name===r.name&&n.version===r.version))
      });
    }
    // 只镜像本机创建或明确编辑的计划。不复制服务端领取凭证，不把服务器异常当成一次新的领取。
    function mirror(plan){
      const s=state(),old=find(s.plans,plan.topic);
      if(old?.run?.until>now()||old?.blocked)return;
      const p={...settings(plan),revision:plan.revision,next:plan.next,held:!!plan.status&&plan.status!=="retry"};
      if(old?.consumed&&old.consumed>=plan.next){p.next=old.next;p.consumed=old.consumed;}
      if(JSON.stringify(old)===JSON.stringify(p))return;
      s.plans=s.plans.filter(r=>r.topic!==p.topic);s.plans.push(p);store.save("schedules.json",s);
    }
    function forgetCopy(p){
      const s=state(),current=find(s.plans,p.topic);
      if(!current||current.revision!==p.revision||current.blocked||current.run?.until>now()||current.pending)return;
      s.plans=s.plans.filter(r=>r!==current);
      store.save("schedules.json",s);
    }
    async function sync(session){
      const info=await remote({op:"list",session});
      remember(info.topics);
      let changed=false;
      for(const p of state().plans){
        if(p.blocked||p.run?.until>now())continue;
        const other=find(info.plans,p.topic);
        if(!info.topics.some(t=>t.id===p.topic)){forgetCopy(p);continue;}
        // 其他设备修改过时间或暂停计划后，本机不再使用旧版本独立执行。
        if(!p.pending&&(!other||other.revision!==p.revision)){forgetCopy(p);continue;}
        if(p.pending&&other&&!same(p,other)&&other.revision!==p.base)continue;
        const advance=other&&same(p,other)&&p.consumed>=other.next&&!other.status;
        if((p.pending&&(!other||!same(p,other)))||advance){
          if(other?.status||(!other&&p.base>0))continue;
          try{
            const result=await remote({...settings(p),op:"save",session,revision:other?.revision??0});
            if(!result?.ok)continue;
            changed=true;
          }catch{continue;}
        }else if(other)mirror(other);
      }
      if(changed){
        const result=await remote({op:"list",session});
        for(const p of state().plans){
          const other=find(result.plans,p.topic);
          if(other&&same(p,other))mirror(other);
        }
      }
    }
    function saveLocal(data){
      const s=state(),old=find(s.plans,data.topic);
      if(old?.blocked?.at+300000>now()||old?.run?.until>now()||!topics().some(t=>t.id===data.topic))fail();
      if(old&&old.revision!==data.revision)fail();
      const plan={...settings(data),next:nextTime(data,now()),revision:data.revision+1,
        base:old?.base??data.revision,pending:true};
      s.plans=s.plans.filter(p=>p.topic!==data.topic);s.plans.push(plan);
      store.save("schedules.json",s);
      return {ok:true,onDevice:true};
    }
    async function exchange(data){
      const {op,topic,session}=data;
      const s=state(),p=find(s.plans,topic);
      if(op==="read"&&s.history.some(h=>h.id===data.id))return local(data);
      if(op==="dropDraft"){
        if(p?.pending&&!p.run&&!p.blocked){s.plans=s.plans.filter(r=>r!==p);store.save("schedules.json",s);}
        return {ok:true};
      }
      if(op==="saveDraft")return saveLocal(data);
      if(op==="save"){
        let result;
        try{result=await remote(data);}
        catch(e){if(denied(e))throw e;return saveLocal(data);}
        if(result?.ok)mirror({...settings(data),revision:data.revision+1,next:nextTime(data,now())});
        return result;
      }
      if(op==="list"){
        let info;
        try{
          info=await remote(data);
          if(!Array.isArray(info?.plans)||!Array.isArray(info?.topics))throw Error();
        }catch(e){
          if(denied(e))throw e;
          try{remember(await projects(id));}catch{if(!topics().length)throw e;}
          return {...await local(data),filesOnly:true,nasManaged:store.read("nasManaged",false)};
        }
        remember(info.topics);
        const localHistory=s.history.filter(h=>!data.historyTopic||h.topic===data.historyTopic);
        const offset=Math.max(0,(data.offset||0)-info.total);
        const extra=localHistory.slice(offset,offset+30-info.history.length).map(({seen,...item})=>item);
        return {...info,history:[...info.history,...extra],total:info.total+localHistory.length,
          drafts:s.plans.filter(r=>r.pending&&info.topics.some(t=>t.id===r.topic)).map(settings)};
      }
      if(op==="beat"){
        if(owned(s,data.token))return local(data);
        let result;
        try{result=await remote(data);}
        catch(e){
          if(denied(e))throw e;
          fallback=true;
          const answer=await local(data);
          // 有独立执行器的库失联时，不能根据旧镜像再发一次付费请求。
          if(store.read("nasManaged",false)||find(s.plans,answer.due)?.held)answer.due=null;
          return answer;
        }
        fallback=false;
        if(s.plans.length){
          if(!syncing)syncing=sync(session).finally(()=>{syncing=undefined;});
          await syncing;
          const active=find(state().plans,result.due);
          if(active?.pending||active?.blocked||active?.run||active?.next>now()&&active.consumed)result.due=null;
        }
        return result;
      }
      if(op==="claim"&&fallback)return local(data);
      if(owned(s,data.token)){
        const answer=await local(data);
        if(op==="dispatch"){
          const after=state(),current=find(after.plans,topic);
          current.consumed=current.blocked.scheduled;
          store.save("schedules.json",after);
        }
        return answer;
      }
      if(op==="dispatch"&&p){
        // 请求发出后可能收不到回执。重新取得服务端状态之前不在本地重试。
        p.held=true;store.save("schedules.json",s);
      }
      return remote(data);
    }
    return exchange;
  }
  return (id,data)=>{
    if(!spaces.has(id))spaces.set(id,create(id));
    return spaces.get(id)(data);
  };
}
