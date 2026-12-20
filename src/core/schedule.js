// 执行授权绑定当前设备、知识库和模型。单次执行回执由当前使用的协调器签发，严禁在请求发出后切换执行路径重发。
import {recent,queryFor,material,bindReport,largeContext,normalContext} from "./deep.js";
export const grantKey="magpie.schedule.grant";
export function scheduler(host,db=localStorage){
  const session=crypto.randomUUID();
  let working=null,checking=null,token="",current="";
  const read=k=>JSON.parse(db.getItem(k)||"null");
  const call=(scope,op,args={})=>host.exchange(scope,{action:"schedule",session,op,...args});
  const scope=async()=>{
    const id=await host.scope();
    if(!id)throw Error("请连接个人知识库。");
    return id;
  };
  const grantFor=id=>id==="iphone-local"?grantKey+".local":grantKey;
  if(read(grantKey)?.scope==="iphone-local"){
    db.setItem(grantFor("iphone-local"),db.getItem(grantKey));db.removeItem(grantKey);
  }
  const enabled=id=>!!id&&read(grantFor(id))?.scope===id;
  async function ready(id){
    if(!enabled(id)||await scope()!==id)return null;
    const model=await host.model().catch(()=>null);
    const grant=read(grantFor(id));
    return model?.network&&!model.scope&&grant?.scope===id&&model.recipient===grant.recipient&&
      model.model===grant.model?model:null;
  }
  async function setEnabled(id,on){
    if(await scope()!==id)throw Error("个人库已切换。");
    if(!on){
      db.removeItem(grantFor(id));
      await call(id,"leave").catch(()=>{});
      return;
    }
    const model=await host.model();
    if(!model?.network||model.scope)throw Error("请先配置本机深度研究模型并允许联网检索。");
    await call(id,"list");
    if(await scope()!==id)throw Error("个人库已切换。");
    db.setItem(grantFor(id),JSON.stringify({scope:id,recipient:model.recipient,model:model.model}));
    void tick();
  }
  async function flush(id){
    const pending="magpie.schedule.pending."+id;
    const row=read(pending);
    if(!row)return;
    await call(id,"complete",row);
    db.removeItem(pending);
    db.setItem("magpie.schedule.latest."+id,row.id);
    await host.done("d-"+row.id).catch(()=>{});
  }
  async function execute(id,topic,model){
    const lease=await call(id,"claim",{topic});
    if(!lease?.claimed||!lease.token)return;
    token=lease.token;
    const fields={topic,token};
    let dispatched=false;
    const runId=crypto.randomUUID();
    try{
      await host.beginRun?.(runId);
      let page=await call(id,"materials",fields);
      const {docs,title,question,terms,seen,version,snapshot}=page;
      if(!docs?.length||!await ready(id))throw Error("缺少项目资料");
      const budget=Number(db.getItem("magpie.deep.context"))===largeContext?largeContext:normalContext;
      while(page.next!=null){
        if(page.next!==docs.length||host.expired?.()||!await ready(id))throw Error("资料已变化");
        page=await call(id,"materials",{...fields,offset:page.next,snapshot});
        if(!page.docs?.length||page.snapshot!==snapshot)throw Error("资料已变化");
        for(const doc of page.docs)docs.push(doc);
      }
      const keywords=[title,question,...terms].join(" ");
      const query=queryFor(keywords,true)||queryFor(docs.map(d=>d.title).join(" "),true);
      const {rows,warnings}=query?await recent(query,async(...args)=>{
        if(host.expired?.()||!await ready(id))throw Error("已暂停");
        return host.fetch(...args);
      },Date.now(),budget):{rows:[],warnings:["未提炼出可公开的检索词，本次仅分析项目资料。"]};
      const history=new Set(seen);
      for(const r of rows){
        const known=history.size&&history.has(await host.digest(r.url+"\n"+r.date));
        r.fresh=!known;
        r.title=(known?"往期已检索 · ":"本期首次检索 · ")+r.title;
      }
      rows.sort((a,b)=>Number(b.fresh)-Number(a.fresh));
      const refs=docs.slice(1).map(({body,...info})=>({...info,text:body}));
      const result=await material(docs[0],refs,rows,model.recipient,budget,{title,question});
      if(result.omitted)warnings.push("上下文不足，未纳入 "+result.omitted+" 条资料。");
      const active=await ready(id);
      if(!active||active.recipient!==model.recipient||host.expired?.())throw Error("执行权限已变化");
      const sources=result.refs.filter(r=>r.name).map(({name,version})=>({name,version}));
      const receipt=await call(id,"dispatch",{...fields,sources,version});
      if(!/^[a-f0-9]{32}$/.test(receipt?.id))throw Error("未获执行权");
      dispatched=true;
      if(!await ready(id)||host.expired?.())return;
      const text=(await host.send(result.input,model)).trim();
      if(!text||text.length>64000)throw Error("报告不完整");
      const report=bindReport(text,result.refs);
      report.refs[0].text=docs[0].body.slice(0,400);
      report.warnings.push(...warnings);
      report.tokens=result.tokens;
      const payload={...fields,id:receipt.id,session,query,report};
      // 保存回执与成品。网络恢复后仅重传报告，绝不重发模型请求。
      try{db.setItem("magpie.schedule.pending."+id,JSON.stringify(payload));}
      catch{
        // 大量引用可能超过 WebView 的本机缓存配额，仍可直接归档。
        await call(id,"complete",payload);
        db.setItem("magpie.schedule.latest."+id,receipt.id);
        await host.done("d-"+receipt.id);
        return;
      }
      await flush(id);
    }catch(error){
      host.failed?.(error,dispatched);
      if(!dispatched)await call(id,"release",fields).catch(()=>{});
    }finally{ token="";await host.endRun?.(runId); }
  }
  async function check(){
    const id=await scope();
    current=id;
    const model=await ready(id);
    const result=await call(id,"beat",{token,ready:!!model,model:model?.model});
    host.status?.(result.online);
    // NAS 生成的报告也要通知只负责管理计划的客户端，无需开启本机模型。
    if(working||!enabled(id)&&!result.nasManaged)return;
    if(enabled(id))await flush(id);
    const last="magpie.schedule.latest."+id;
    if(result.latest&&db.getItem(last)!==result.latest){
      const notify=db.getItem(last)!==null;
      db.setItem(last,result.latest);
      if(notify)await host.done("d-"+result.latest).catch(()=>{});
    }else if(!result.latest&&db.getItem(last)===null)db.setItem(last,"");
    if(result.due&&model&&!host.expired?.()){
      working=execute(id,result.due,model).catch(()=>{}).finally(()=>{working=null;});
    }
  }
  async function tick(){
    if(!checking)checking=check().catch(error=>host.failed?.(error,false)).finally(()=>{checking=null;});
    await checking;
    await working;
  }
  return {tick,scope,enabled,setEnabled,ready,
    leave:()=>current?call(current,"leave").catch(()=>{}):Promise.resolve(),
    async request(id,op,args){
      if(await scope()!==id)throw Error("个人库已切换。");
      return call(id,op,args);
    }};
}
