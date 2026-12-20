import {phoneProjects,phoneScope} from "../../src/core/phone-projects.js";
import {deviceSchedules} from "../../src/core/device-schedules.js";
import {projectDocuments} from "./projectSources";
import {projectFiles} from "../../src/core/project-files.js";
import {relay,computer,collect} from "./reportRelay";
import {invoke} from "@tauri-apps/api/core";
import {createClient} from "../../src/semantic/client.js";
import {openTransport} from "../../src/semantic/transport.js";
import {reportCenter,chooseResearch} from "../../src/shared/DeepResearch";
import {type Model, type Row, type Note, jobs} from "../../src/core/deep.js";
import {preferencesKey} from "./captureAI";
import {librarySnapshot, type Entry} from "./inbox";

const event=(action:string,id="")=>invoke<string|null>("research_event",{action,id}).catch(()=>null);
async function localModel(){
  if(JSON.parse(localStorage.getItem(preferencesKey)||"{}").online===false)return null;
  const info=await invoke<{research:string;recipient:string}|null>("online_policy");
  if(!info?.research)return null;
  return {model:info.research,recipient:info.recipient,network:true};
}
let expired=false;
const source={
  identity:()=>"iphone",
  digest:(text:string)=>invoke<string>("research_digest",{text}),
  async model(){
    const pref=JSON.parse(localStorage.getItem(preferencesKey)||"{}");
    if(pref.online===false)return null;
    const remote=computer();
    if(remote)return remote;
    return localModel();
  },
};
export const askResearch=(id:string,body:string)=>chooseResearch(source,id,body);
let engine:ReturnType<typeof createClient>|undefined;
let read:((note:Entry,quote:string)=>void)|undefined;
export function onReportLink(open:(note:Entry,quote:string)=>void){
  read=open;
  return ()=>{if(read===open)read=undefined;};
}
export const localProjects=phoneProjects(localStorage,librarySnapshot,source.digest,
  records=>invoke("project_records",{scope:phoneScope,data:{action:"deleteRecords",records}}));
const send=(scope:string,data:object)=>invoke("report_mailbox",{scope,data});
const sharedPlans=deviceSchedules(localStorage,{
  role:"phone",send,hash:source.digest,documents:projectDocuments,
  projects:async(id:string)=>(await projectFiles((data:object)=>send(id,data),async()=>[],"list") as
    {topics:{id:string;title:string}[]}).topics,
});
export const reports=reportCenter({
  ...source,relay,docs:librarySnapshot,
  schedule:{
    localScope:phoneScope,
    beginRun:id=>event("scheduleBegin",id),endRun:id=>event("scheduleEnd",id),
    scope:async()=>(await invoke<{scope:string}>("report_mailbox",{scope:"",data:{action:"scope"}})).scope,
    exchange:(scope,data)=>scope===phoneScope?localProjects(data):sharedPlans(scope,data),model:localModel,
    permission:async(on):Promise<unknown>=>{
      const enabled=on||reports.plans.enabled(phoneScope)||reports.plans.enabled(await reports.plans.scope());
      return event(enabled?"enableSchedule":"disableSchedule");
    },expired:()=>expired,
  },
  start:()=>event("begin"),
  async stop(){engine?.replace("",[]);engine=undefined;await event("end");},
  engine(docs:Note[]){
    engine=createClient(openTransport);
    engine.replace("iphone",docs);
    return engine;
  },
  fetch:(source,query,page)=>invoke("recent_work",{source,query,page}),
  async send(input:Row[],_model:Model){
    const text=await invoke<string>("online_generate",{prompt:JSON.stringify(input)});
    if(text==="context_length_exceeded")throw Error(text);
    return text;
  },
  notify:id=>event("done",id),
  async open(ref){
    if(ref.url?.startsWith("https://")){
      await invoke("source_action",{url:ref.url,action:"open"});
      return true;
    }
    const note=(await librarySnapshot()).find(n=>n.name===ref.name||!!ref.magpieId&&n.magpieId===ref.magpieId);
    if(!read||!note||(!note.body.includes(ref.text)&&note.version!==ref.version))return false;
    read(note,ref.text);return true;
  }
});
export const collectReports=()=>collect(reports.done);
async function tickPlans(){
  const active=await reports.plans.scope().catch(()=>"");
  const local=reports.localPlans;
  await Promise.all([reports.plans.tick(),active!==phoneScope&&local?.enabled(phoneScope)?local.tick():undefined]);
}
async function wake(){
  const generation=await event("scheduleWake");
  if(!generation)return;
  expired=false;
  await tickPlans();
  await event("scheduleFinished",generation);
}
window.addEventListener("magpie-schedule",()=>void wake());
window.addEventListener("magpie-expired",()=>{expired=true;});
setInterval(()=>{if(!document.hidden)void tickPlans();},30000);
export async function resumeResearch(){
  if(document.hidden){void wake();return;}
  expired=false;
  void event("checkSchedule");
  void tickPlans();
  const id=await event("open");
  if(id)reports.show(id);
  void collectReports();
  if(jobs(localStorage,"iphone").some(j=>j.state==="pending"||j.state==="sending"))void reports.run();
}
