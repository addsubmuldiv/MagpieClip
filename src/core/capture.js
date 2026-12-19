import {formatNote} from "./clip-format.js";
import {jobKey} from "./job-queue.js";

// 保存事件可能早于宿主返回，先写入不含正文的任务意图。执行端仍须核对库、文档和版本。
export function createCapture({storage,policy,textDigest,save}){
  async function enqueue(id,scope,values,alreadyOrganized){
    const prefs=policy();
    if(!values.body.trim()||(!prefs.research&&(!prefs.organize||alreadyOrganized)))return null;
    const {identity}=await scope;
    if(!identity)throw Error("无法确定知识库");
    const title=values.title.trim()||values.body.trim().split(/\r?\n/)[0].slice(0,80);
    const [bodyHash,titleHash]=await Promise.all([textDigest(values.body),textDigest(title)]);
    const current=policy();
    const organize=prefs.organize&&current.organize&&!alreadyOrganized;
    const research=prefs.research&&current.research;
    if(!organize&&!research)return null;
    const key=jobKey+id;
    const job={id,identity,created:Date.now(),bodyHash,titleHash,
      title:!values.title.trim(),tags:!values.tags.trim(),summary:!values.summary?.trim(),
      organize,research,cross:research&&prefs.cross&&current.cross};
    storage().setItem(key,JSON.stringify(job));
    return {key,job};
  }

  async function prepareJob(id,scope,values,alreadyOrganized){
    return (await enqueue(id,scope,values,alreadyOrganized))?.key||"";
  }

  async function saveCapture({id,scope,values,original,skipAI,alreadyOrganized,research,destination}){
    const content=formatNote({...values,magpieId:id,
      magpieOriginal:original&&original!==values.body?original:undefined});
    let queued,queueFailed=false;
    if(!skipAI){
      try{queued=await enqueue(id,scope,values,alreadyOrganized);}
      catch{queueFailed=true;}
    }
    if(research){
      try{storage().setItem("research.focus",id);}catch{/* 无法记录跳转位置时仍允许保存 */}
    }
    try{
      const current=policy();
      // 若正文还要整理，等待最终版本再提交，避免一次保存产生两笔分析请求。
      const job=queued?.job;
      const allowResearch=!!job?.research&&current.research&&!job.organize;
      await save({content,destination,research,background:!!job,
        allowResearch,allowCross:allowResearch&&job.cross&&current.cross});
    }catch(error){
      // 只撤销自己的意图，其他窗口可能已提交新的跳转请求。
      try{if(queued)storage().removeItem(queued.key);}catch{/* 保留原始错误 */}
      try{if(research&&storage().getItem("research.focus")===id)storage().removeItem("research.focus");}catch{}
      throw error;
    }
    return {queueFailed};
  }
  return {prepareJob,saveCapture};
}
