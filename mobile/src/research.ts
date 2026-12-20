import {relay,computer,collect} from "./reportRelay";
import {invoke} from "@tauri-apps/api/core";
import {createClient} from "../../src/semantic/client.js";
import {openTransport} from "../../src/semantic/transport.js";
import {reportCenter,chooseResearch} from "../../src/shared/DeepResearch";
import {type Model, type Row, type Note, jobs} from "../../src/core/deep.js";
import {preferencesKey} from "./captureAI";
import {librarySnapshot, type Entry} from "./inbox";

const event=(action:string,id="")=>invoke<string|null>("research_event",{action,id}).catch(()=>null);
const source={
  identity:()=>"iphone",
  digest:(text:string)=>invoke<string>("research_digest",{text}),
  async model(){
    const pref=JSON.parse(localStorage.getItem(preferencesKey)||"{}");
    if(pref.online===false)return null;
    const remote=computer();
    if(remote)return remote;
    const info=await invoke<{research:string;recipient:string}|null>("online_policy");
    if(!info?.research)return null;
    return {model:info.research,recipient:info.recipient,network:true};
  },
};
export const askResearch=(id:string,body:string)=>chooseResearch(source,id,body);
let engine:ReturnType<typeof createClient>|undefined;
let read:((note:Entry,quote:string)=>void)|undefined;
export function onReportLink(open:(note:Entry,quote:string)=>void){
  read=open;
  return ()=>{if(read===open)read=undefined;};
}
export const reports=reportCenter({
  ...source,relay,docs:librarySnapshot,
  start:()=>event("begin"),
  async stop(){engine?.replace("",[]);engine=undefined;await event("end");},
  engine(docs:Note[]){
    engine=createClient(openTransport);
    engine.replace("iphone",docs);
    return engine;
  },
  fetch:(source,query)=>invoke("recent_work",{source,query}),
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
export async function resumeResearch(){
  if(document.hidden)return;
  const id=await event("open");
  if(id)reports.show(id);
  void collectReports();
  if(jobs(localStorage,"iphone").some(j=>j.state==="pending"||j.state==="sending"))void reports.run();
}
