import {preferencesKey} from "./captureAI";
import {invoke} from "@tauri-apps/api/core";
import {jobs,normalize,prefix,type Job,type Model} from "../../src/core/deep.js";
import {queueResearch} from "../../src/shared/DeepResearch";
import {librarySnapshot} from "./inbox";

const key="magpie.deep.computer";
export function computer():Model|null{
  try{return JSON.parse(localStorage.getItem(key)||"null");}catch{return null;}
}
const exchange=(scope:string,data:object)=>invoke<{model?:string;network?:boolean;recipient?:string;scope?:string;report?:Job["report"];failed?:boolean}>("report_mailbox",{scope,data});
export const relay={
  label:"交给电脑研究",
  description:"先在电脑「深度研究」中允许接收任务。新任务随个人库同步，电脑离线时等待。重新打开手机可收取报告。",
  enabled:()=>!!computer(),
  async toggle(on:boolean){
    if(!on){localStorage.removeItem(key);return;}
    const {model,recipient,scope,network}=await exchange("",{action:"info"});
    if(!model||!recipient||!scope)throw Error("请先在同一 NAS 个人库的电脑上开启接收。");
    localStorage.setItem(key,JSON.stringify({model,recipient,network,scope}));
  }
};
let checking=false;
export async function collect(notify:(id:string)=>Promise<void>){
  if(checking)return;
  checking=true;
  try{
    for(const job of jobs(localStorage,"iphone")){
      if(!job.scope||job.state!=="waiting")continue;
      const {id,hash,recipient,query,scope}=job;
      const valid=()=>JSON.parse(localStorage.getItem(prefix+id)||"null")?.created===job.created;
      try{
        if(!job.posted){
          if(JSON.parse(localStorage.getItem(preferencesKey)||"{}").online===false||computer()?.scope!==scope){
            queueResearch({...job,state:"failed",problem:"电脑研究已关闭或切换账号。"});continue;
          }
          const note=(await librarySnapshot()).find(n=>n.magpieId===id);
          if(!note||await invoke("research_digest",{text:normalize(note.body)})!==hash){
            if(valid())queueResearch({...job,state:"failed",problem:"记录已变化，研究已暂停。"});
            continue;
          }
          if(!valid())continue;
          await exchange(scope,{action:"submit",id,hash,recipient,query,budget:job.budget});
          if(!valid())continue;
          job.posted=true;
          queueResearch(job);
        }
        const {report,failed}=await exchange(scope,{action:"result",id,hash});
        if(!valid())continue;
        if(failed){queueResearch({...job,state:"failed",problem:"请到电脑查看研究任务。"});continue;}
        if(!report||!Number.isFinite(report.finished)||report.tokens!==undefined&&!Number.isFinite(report.tokens)||typeof report.text!=="string"||!Array.isArray(report.refs)||!Array.isArray(report.warnings))continue;
        if(!report.warnings.every(w=>typeof w==="string")||!report.refs.every(r=>
          typeof r?.title==="string"&&typeof r.text==="string"&&(!r.url||typeof r.url==="string"&&r.url.startsWith("https://"))&&
          [r.date,r.source,r.author,r.magpieId].every(v=>v===undefined||typeof v==="string")))continue;
        queueResearch({...job,state:"done",report});
        await notify(id);
      }catch(e){
        if(valid()&&/409|403|账号已变更|两端资料有变化|权限不足|未完成同步（400）/.test(String(e)))
          queueResearch({...job,state:"failed",problem:"请检查电脑接收开关、模型和个人库连接。"});
      }
    }
  }finally{checking=false;}
}
