import {formatNote,clipTitle} from "./clip-format.js";
import {jobKey,jobRecipient} from "./job-queue.js";

// 保存事件可能早于宿主返回，先写入不含正文的任务意图。执行端仍须核对库、文档和版本。
export function createCapture({storage,policy,textDigest,save,modelFor}){
  async function enqueue(id,scope,values,alreadyOrganized,suppressResearch=false){
    const prefs=policy();
    if(!values.body.trim()||(!prefs.research&&(!prefs.organize||alreadyOrganized)))return null;
    const {identity}=await scope;
    if(!identity)throw Error("无法确定知识库");
    const title=clipTitle(values);
    const [bodyHash,titleHash]=await Promise.all([textDigest(values.body),textDigest(title)]);
    const recipients={};
    if(modelFor){
      const steps=["organize","research"].filter(step=>prefs[step]&&
        (step==="organize"?!alreadyOrganized:!suppressResearch));
      await Promise.all(steps.map(async step=>{
        recipients[step]=await jobRecipient(await modelFor(step),textDigest);
      }));
    }
    // 等待模型信息期间可能切换了服务，入队前再核对一次权限。
    const current=policy();
    const organize=prefs.organize&&current.organize&&!alreadyOrganized;
    const research=!suppressResearch&&prefs.research&&current.research;
    if(!organize&&!research)return null;
    const key=jobKey+id;
    const job={id,identity,created:Date.now(),bodyHash,titleHash,
      title:!values.title.trim(),tags:!values.tags.trim(),summary:!values.summary?.trim(),
      organize,research,cross:research&&prefs.cross&&current.cross};
    if(modelFor)job.recipients=recipients;
    storage().setItem(key,JSON.stringify(job));
    return {key,job};
  }

  async function prepareJob(id,scope,values,alreadyOrganized){
    return (await enqueue(id,scope,values,alreadyOrganized))?.key||"";
  }

  async function saveCapture({id,scope,values,original,skipAI,alreadyOrganized,research,destination,deep,suppressResearch}){
    const content=formatNote({...values,magpieId:id,
      magpieOriginal:original&&original!==values.body?original:undefined});
    let queued,queueFailed=false;
    if(!skipAI){
      try{queued=await enqueue(id,scope,values,alreadyOrganized,suppressResearch||!!deep);}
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
      await save({content,destination,research,background:!!job||!!deep,
        allowResearch,allowCross:allowResearch&&job.cross&&current.cross});
    }catch(error){
      // 只撤销自己的意图，其他窗口可能已提交新的跳转请求。
      try{if(queued)storage().removeItem(queued.key);}catch{/* 保留原始错误 */}
      try{if(research&&storage().getItem("research.focus")===id)storage().removeItem("research.focus");}catch{}
      throw error;
    }
    // 深度研究监听跨窗口 storage 事件，只能在保存成功后发布可执行任务。
    if(deep){
      try{storage().setItem("magpie.deep.job."+id,JSON.stringify(deep));}
      catch{queueFailed=true;}
    }
    return {queueFailed};
  }
  return {prepareJob,saveCapture};
}
