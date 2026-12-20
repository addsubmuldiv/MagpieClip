import {invoke} from "@tauri-apps/api/core";
import {parse} from "../../src/library/notes.js";
import {projectFiles} from "../../src/core/project-files.js";
import {librarySnapshot} from "./inbox";
type Source={name:string;version:string;raw:string};
export async function sources(scope:string,feed=false){
  const rows=[];
  let state:string|undefined,manifest:string|undefined,offset=0;
  for(;;){
    const page=await invoke<{rows:Source[];manifest:string;next:number|null}>("project_records",
      {scope,data:{action:"sources",offset,manifest,feed}});
    if(!page?.manifest||manifest&&page.manifest!==manifest)throw Error("项目已变化");
    manifest=page.manifest;
    for(const row of page.rows){
      if(row.name==="nas:.magpieclip-research/state.md")state=row.raw;
      else rows.push(parse(row));
    }
    if(page.next==null)return {rows,state,manifest};
    if(page.next<=offset)throw Error("项目已变化");
    offset=page.next;
  }
}

// 无法连接个人库时只使用当前项目已同步到手机的记录，不扩大到其他库。
const memberKey=(id:string,topic:string)=>"magpie.project.members."+id+"."+topic;
export function rememberMembers(id:string,topic:string,docs:{magpieId?:string}[]){
  const ids=docs.map(n=>n.magpieId).filter(Boolean);
  try{localStorage.setItem(memberKey(id,topic),JSON.stringify(ids));}catch{}
}
export async function projectDocuments(id:string,topic:string){
  try{
    const page=await projectFiles((data:object)=>invoke("report_mailbox",{scope:id,data}),()=>sources(id),"project",{topic}) as
      {docs:{magpieId?:string}[];terms:string[];question:string};
    rememberMembers(id,topic,page.docs);
    return page;
  }catch(e){
    if(/已切换|权限不足|设备已失效|项目列表/.test(String(e)))throw e;
    const members=new Set<string>(JSON.parse(localStorage.getItem(memberKey(id,topic))||"[]"));
    const docs=(await librarySnapshot()).filter(n=>members.has(n.magpieId)||n.magpieProjects?.includes(topic));
    return {docs,terms:[],question:"",offline:true};
  }
}
