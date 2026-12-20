import {invoke} from "@tauri-apps/api/core";
import {jobs,normalize} from "../core/deep.js";
import {textDigest} from "../clip/permissions.js";
import {queueResearch} from "../shared/DeepResearch";
import {researchModel} from "../desktop/deep";

// 只认电脑上主动登记过的个人库和模型。任务必须匹配已经同步到本库的 iPhone 原文。
// 收到重复投递时只补传已生成的报告，不二次调用模型。
export function computerRelay(library,reload){
  const key="magpie.deep.receiver";
  const identity=()=>library.current?.identity;
  const current=()=>{
    try{
      const value=JSON.parse(localStorage.getItem(key)||"null");
      return value?.identity===identity()?value:null;
    }catch{return null;}
  };
  const exchange=(identity,data)=>invoke("report_mailbox",{identity,data});
  let busy=false,admit;
  const relay={
    label:"接收 iPhone 研究任务",
    description:"限同一 NAS 个人库。允许账号内设备发起付费研究，并把报告和引用片段经 NAS 发回手机。每日最多 30 条。",
    enabled:()=>!!current(),
    async toggle(on){
      const id=identity();
      if(!on){
        localStorage.removeItem(key);
        await exchange(id,{action:"disable"}).catch(()=>{});
        return;
      }
      const model=await researchModel();
      if(!model)throw Error("请先配置研究模型并允许在线处理。");
      await exchange(id,{action:"enable",model:model.model,recipient:model.recipient,network:model.network});
      if(id!==identity())throw Error("资料库已切换。");
      localStorage.setItem(key,JSON.stringify({identity:id,recipient:model.recipient,network:model.network}));
    }
  };
  async function poll(){
    const grant=current();
    if(!grant||busy||library.reading)return;
    busy=true;
    try{
      const id=grant.identity,model=await researchModel();
      if(model?.recipient!==grant.recipient)return;
      const reply=await exchange(id,{action:"poll"});
      if(!current()||id!==identity()||!Array.isArray(reply.jobs))return;
      const local=jobs(localStorage,id);
      let missing=false,added=false;
      for(const item of reply.jobs.slice(0,30)){
        if(id!==identity()||!current())return;
        if(!/^[a-f0-9]{32}$/.test(item.id)||!/^[a-f0-9]{64}$/.test(item.hash)||
           typeof item.query!=="string"||item.query.length>120)continue;
        const job=local.find(j=>j.id===item.id);
        if(job){
          if(!job.incoming||job.hash!==item.hash){
            await exchange(id,{action:"finish",id:item.id,hash:item.hash,failed:true});continue;
          }
          if(job.report||job.problem){
            const report=job.report&&{...job.report,refs:job.report.refs.map(({name,...r})=>({
              ...r,magpieId:name?library.current.notes.find(n=>n.name===name)?.magpieId:undefined
            }))};
            await exchange(id,{action:"finish",id:item.id,hash:item.hash,failed:!!job.problem,report});
          }
          continue;
        }
        const n=library.current.notes.find(n=>!n.trash&&n.magpieId===item.id);
        if(!n){missing=true;continue;}
        if(!current()||id!==identity())return;
        if(await textDigest(normalize(n.body))!==item.hash||item.query&&(!model.network||!grant.network)){
          await exchange(id,{action:"finish",id:item.id,hash:item.hash,failed:true});continue;
        }
        queueResearch({id:item.id,hash:item.hash,query:item.query,identity:id,recipient:model.recipient,
          model:model.model,budget:item.budget,state:"pending",created:Date.now(),incoming:true});
        added=true;
      }
      if(added)admit();
      if(missing)reload();
    }catch{ /* 等待个人库恢复，禁止切换到其他账户 */ }
    finally{busy=false;}
  }
  return {relay,allowed:job=>!job.incoming||current()?.recipient===job.recipient,
    start(run){admit=run;setInterval(poll,20000);},poll};
}
