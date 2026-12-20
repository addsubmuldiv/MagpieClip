import {invoke} from "@tauri-apps/api/core";
import {phoneScope} from "../../src/core/phone-projects.js";
import {projectFiles,management} from "../../src/core/project-files.js";
import type {Overview} from "../../src/core/schedule.js";
import {sources,projectDocuments,rememberMembers} from "./projectSources";
import {reports,localProjects} from "./research";

export type ProjectInfo=Overview & {filesOnly?:boolean;localOnly?:boolean};
export type Project=Overview["topics"][number];
export type Doc={name:string;title:string;version:string;magpieId?:string;body:string;thought?:string;images?:string[];source?:string;summary?:string};
export type Page={offline?:boolean;docs:Doc[];snapshot?:string;next?:number;terms:string[];question:string};
export type QuestionProject=Project & {library:string};
export type AskProject=(project?:QuestionProject,page?:Page)=>Promise<void>;
const plans=reports.plans;
export const localId="phone-project-browser";
export function projectError(e:unknown){
  const message=e instanceof Error?e.message:String(e);
  if(message.includes("个人库已切换"))return "个人库已切换，请重新打开项目。";
  if(message.includes("同名")||message.includes("已存在"))return "已有同名项目，请换一个名称。";
  if(message.includes("项目已变化"))return "项目或记录已变化，请刷新后重新确认。";
  if(message.includes("未能读取本机记录"))return message;
  if(message.includes("删除未完成")||message.includes("尚未同步"))return message;
  if(message.includes("两端资料"))return "项目已在其他设备更新，请刷新后重试。";
  if(message.includes("权限")||message.includes("设备已失效"))return "请在同步设置中检查个人库的登录状态和读写权限。";
  if(message.includes("网络")||message.includes("连接"))return "暂时连不上个人库，可先使用本机项目。";
  return "暂时无法打开个人库的项目，可先使用本机项目。";
}
export const api={
  scope:plans.scope,
  async request(id:string,op:string,args:Record<string,unknown>={},filesOnly=false):Promise<unknown>{
    if(id===localId){
      if(!management(op)&&!["list","createProject","project"].includes(op))throw Error("请使用个人库管理定时计划。");
      const data=await localProjects({action:"schedule",session:"local-browser",op,...args});
      return op==="list"?{...data as Overview,localOnly:true}:data;
    }
    if(id===phoneScope)return plans.request(id,op,args);
    if(filesOnly&&op==="project")return projectDocuments(id,String(args.topic));
    // 删除沿用桌面的规则文件条件写入，新旧个人库都可使用。写入失败时不切换到本机。
    if(!filesOnly&&!management(op)){
      try{return await plans.request(id,op,args);}
      catch(error){
        // 创建请求可能已生效，不能在超时后再次提交。
        if(op!=="list"&&!(op==="createProject"&&/（(400|404|405)）/.test(String(error))))throw error;
      }
    }
    return projectFiles((data:{action:string})=>invoke(data.action==="deleteRecords"?"project_records":"report_mailbox",
      {scope:id,data}),()=>sources(id),op,args);
  }
};
export async function createProject(id:string,info:ProjectInfo,title:string,terms="",question=""){
  title=title.trim();
  if(!title||info.topics.some(t=>t.title.trim().toLowerCase()===title.toLowerCase()))throw Error("同名");
  const result=await api.request(id,"createProject",{title,terms,question},info.filesOnly) as {id:string};
  return {id:result.id,title};
}

// 项目详情和提问共用同一份成员快照，包括手动归类和排除的记录。
export async function loadProjectPage(scope:string,topic:string,info:ProjectInfo,active=()=>true){
  let page=await api.request(scope,"project",{topic},info.filesOnly) as Page;
  // 较早的定时研究服务只返回正文，改从个人库文件读取图片和图文位置。
  if(!info.filesOnly&&scope!==phoneScope&&scope!==localId&&page.docs.some(d=>!Array.isArray(d.images))){
    page=await api.request(scope,"project",{topic},true) as Page;
  }
  const first=page,docs=page.docs;
  while(active()&&page.next!=null){
    if(!page.next||page.next!==docs.length)throw Error();
    page=await api.request(scope,"project",{topic,offset:page.next,snapshot:first.snapshot}) as Page;
    if(!page.docs.length||page.snapshot!==first.snapshot)throw Error();
    for(const d of page.docs)docs.push(d);
  }
  if(active()&&!first.offline&&scope!==localId&&scope!==phoneScope)rememberMembers(scope,topic,docs);
  return first;
}
