import {sources,results,reserve,applyResults} from "../library/online-engine.js";

export function createOnline({storage,context,online,uid,fetchResults,cancel,now=Date.now}){
  const cancelled="检索已取消。";
  let running=false;
  const requests=new Set();
  function stop(token){
    token.cancel=true;
    for(const request of token.ids)Promise.resolve().then(()=>cancel(request)).catch(()=>{});
  }
  async function search(query,channels,token={ids:new Set()}){
    if(!online())throw Error("请先开启联网检索。");
    const run={id:uid(),time:now(),query,sources:channels,errors:[],rows:[]};
    requests.add(token);
    try{
      const fetched=await Promise.all(channels.map(async source=>{
        const request=uid();
        token.ids.add(request);
        try{return results(source,await fetchResults({query,source,request}));}
        catch(e){run.errors.push(sources[source]+" · "+String(e));return [];}
        finally{token.ids.delete(request);}
      }));
      if(token.cancel||!online())throw Error(cancelled);
      run.rows=Array.from(new Map(fetched.flat().map(r=>[r.url,r])).values());
      return run;
    }finally{requests.delete(token);}
  }

  // 授权只留在确认订阅的本机。绝不从共享 Markdown 恢复联网任务或执行外部返回的命令。
  const prefix=r=>"magpieclip.sub."+r.feedIdentity+"."+r.key+".";
  const intervals=[24,72,168];
  const validSources=list=>Array.isArray(list)&&list.length>0&&list.every(s=>Object.hasOwn(sources,s));
  function subscriptions(r){
    if(!r.feedIdentity)return [];
    const rows=[];
    try{
      const db=storage();
      for(let i=0;i<db.length;i++){
        const key=db.key(i);
        if(!key?.startsWith(prefix(r)))continue;
        try{
          const sub=JSON.parse(db.getItem(key));
          if(sub.id!==key||!validSources(sub.sources)||!intervals.includes(sub.hours)||
            !Number.isInteger(sub.left)||sub.left<0||sub.left>500||!Array.isArray(sub.seen)||
            !Array.isArray(sub.highlights)||typeof sub.query!=="string")continue;
          rows.push(sub);
        }catch{ /* 一条损坏的配置不得影响其他订阅 */ }
      }
    }catch{ /* 暂不可用的存储不执行任务 */ }
    return rows;
  }
  function store(sub){storage().setItem(sub.id,JSON.stringify(sub));}

  function subscribe(r,run,{topic,hours,left,alert}){
    const app=context();
    if(!online()||!app?.identity||app.identity!==r.feedIdentity||!app.roots().includes(r))
      throw Error("请确认联网权限并重新打开项目。");
    if(!topic||!r.data?.rules.topics.some(t=>t.id===topic))throw Error("请先在上方选择项目。");
    if(!validSources(run.sources)||!intervals.includes(hours))throw Error("请检查检索来源和间隔。");
    if(!Number.isInteger(left)||left<run.sources.length||left>500)
      throw Error("请输入 "+run.sources.length+" 至 500 的整数。");
    const same=s=>s.topic===topic&&s.query===run.query&&s.sources.join()===run.sources.join();
    if(subscriptions(r).some(same))throw Error("已订阅，请到「研究动态 → 联网」中管理。");
    const id=prefix(r)+uid();
    try{
      store({id,query:run.query,sources:run.sources,topic,hours,left,next:now()+hours*3600000,
        seen:run.rows.map(row=>row.url),highlights:[],alert});
    }catch{throw Error("本机未能保存订阅，请检查可用空间。");}
    return id;
  }

  function stopAll(id){
    for(const token of requests)if(!id||token.sub===id)stop(token);
  }
  function update(r,id,patch){
    const current=subscriptions(r).find(s=>s.id===id);
    if(!current||context()?.identity!==r.feedIdentity)return;
    if(patch)store({...current,...patch});
    else storage().removeItem(id);
    stopAll(id);
  }

  // 每轮最多执行一条订阅。发出请求前扣预算，切换账号、删除或暂停后丢弃在途结果。
  async function tick(){
    const identity=context()?.identity;
    if(running||!identity||!online())return;
    running=true;
    try{
      for(const r of context().roots()){
        if(r.feedIdentity!==identity||r.error||r.busy)continue;
        for(const sub of subscriptions(r)){
          const hasTopic=()=>r.data?.rules.topics.some(t=>t.id===sub.topic);
          if(!hasTopic())continue;
          const next=reserve(sub,now());
          if(!next)continue;
          store(next);
          if(next.paused)return {updated:true};
          const token={ids:new Set(),sub:sub.id};
          const run=await search(sub.query,sub.sources,token);
          if(token.cancel||!online()||context()?.identity!==identity||!context().roots().includes(r)||
            r.feedIdentity!==identity||!hasTopic()||storage().getItem(next.id)!==JSON.stringify(next))return;
          const after=applyResults(next,run);
          store(after);
          return {updated:true,alert:after.unread&&!sub.unread};
        }
      }
    }catch(e){
      if(e?.message!==cancelled&&context()?.identity===identity)throw e;
    }finally{running=false;}
  }
  return {stop,stopAll,search,subscribe,subscriptions,update,tick};
}
