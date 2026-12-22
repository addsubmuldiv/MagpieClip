import {patchNote,parse} from "../library/notes.js";
import {instructions,parseAnalysis} from "../shared/researchAnalysis.js";
import {aiFailure} from "../shared/aiResult.js";
import {jobKey,loadJobs,nextJob,jobRecipient} from "./job-queue.js";
import {bindCitations,researchRows,validResearchRows} from "../library/ai-batch.js";
import {describeProgress} from "../shared/aiRequest.js";


// 队列仍只保存任务意图和固定的错误文案。失败响应、可重试的修改及引用快照只在本次会话保留。
export function createJobs({roots,context,directory,reload,render,generate,progress,
  send,storage,policy,textDigest,modelFor,submitResearch,saveNote,optionsFor}){
  let active=null;
  const recovery=new Map(),waiting=new WeakMap();
  const key=job=>jobKey+job.id;
  const save=job=>storage.setItem(key(job),JSON.stringify(job));
  const drop=job=>{recovery.delete(job.id);storage.removeItem(key(job));};
  const read=job=>JSON.parse(storage.getItem(key(job))||"null");
  function locate(job){
    for(const r of roots()){
      const n=r.data?.docs.find(n=>n.magpieId===job.id);
      if(n)return {r,n};
    }
    return {};
  }
  function list(){
    return loadJobs(storage,context().identity).map(job=>{
      const {r,n}=locate(job),result=recovery.get(job.id);
      return {...job,r,n,result:!r?.error&&n&&result?.name===n.name&&result.version===n.version?result:null};
    });
  }
  function discard(job){
    if(active?.id===job.id)active.abort.abort();
    drop(job);render();
  }
  function reset(){
    recovery.clear();
    active?.abort.abort();
  }
  function checkPermissions(){
    if(active){
      const preferences=policy();
      const saved=read(active);
      if(!saved||!preferences[active.step]||active.cross&&!preferences.cross||saved.requiresApproval)active.abort.abort();
    }
    void run();
  }
  async function retry(job,writeOnly=false){
    const data=read(job);
    if(!data||active?.id===job.id||data.identity!==context().identity)return;
    const step=data.running||(data.organize?"organize":"research");
    if(!policy()[step]){
      data.problem="请先在设置中允许保存后"+(step==="organize"?"自动整理。":"自动研究。");
      data.action="permission";save(data);render();return;
    }
    if(writeOnly){
      const result=recovery.get(data.id),{r,n}=locate(data);
      if(active||!result?.prepared||!n||!r.feed||r.busy||r.error||data.requiresApproval)return;
      return process(data,r,n,step,result).then(run);
    }
    // 用户明确确认重新发送，仅允许本步骤重新选择接收方。
    if(data.requiresApproval&&!(step==="research"&&context().service&&locate(data).r?.key==="nas")){
      let recipient;
      try{
        recipient=await jobRecipient(await modelFor(step),textDigest);
      }catch{return;}
      if(data.identity!==context().identity||JSON.stringify(read(job))!==JSON.stringify(data))return;
      data.recipients={...data.recipients,[step]:recipient};
    }
    recovery.delete(job.id);
    delete data.problem;delete data.action;delete data.running;delete data.requiresApproval;
    save(data);render();return run();
  }
  function reportFor(abort,state){
    if(abort.signal.aborted||active?.abort!==abort)return;
    active.status=typeof state==="string"?state:describeProgress(state);
    progress?.(active);
  }
  async function process(job,r,n,step,retryResult){
    const abort=new AbortController();
    active={id:job.id,abort,step,status:"正在核对资料"};
    const report=state=>reportFor(abort,state);
    const result=retryResult||{name:n.name,version:n.version};
    function check(){
      const live=locate(job),saved=read(job);
      if(abort.signal.aborted||!saved||saved.requiresApproval||saved.identity!==job.identity||context().identity!==job.identity||
         !policy()[step]||live.n?.version!==n.version||live.n.name!==n.name||live.r.error||live.r.busy)
        throw Error("资料或授权已更新");
      return live.r;
    }
    const allowCross=()=>job.cross===true&&policy().cross;
    function verify(rows){
      const live=check();
      if(rows&&!validResearchRows(rows,live.data,allowCross()))throw Error("引用或授权已更新");
      return live;
    }
    try{
      if(job.version&&job.version!==n.version||result.name!==n.name||result.version!==n.version||
        await textDigest(n.body)!==job.bodyHash||await textDigest(n.title)!==job.titleHash){
        if(retryResult)throw Error("资料已变化");
        drop(job);return;
      }
      check();
      if(!retryResult&&step==="research"&&r.key==="nas"&&context().service){
        active.saving=true;report("正在提交 NAS 任务");render();
        const submitted=await submitResearch({identity:job.identity,name:n.name,
          version:n.version,cross:allowCross()});
        if(read(job)?.requiresApproval)return;
        if(!submitted){job.problem="NAS 未启用研究模型。可在 NAS 配置后重试，或打开原文手动分析。";job.action="storage";save(job);return;}
        drop(job);return;
      }
      if(!retryResult){
        const model=await modelFor(step);
        const expected=job.recipients?.[step];
        const actual=expected?await jobRecipient(model,textDigest):undefined;
        const live=check();
        if(expected&&expected!==actual){
          job.requiresApproval=true;
          job.problem="使用的服务已变更。请重新确认权限和模型后再发送。";
          job.action="settings";
          save(job);
          return;
        }
        if(!model?.ready)throw Error("未配置模型");
        const opts=step==="organize"?{...optionsFor(),polish:false}:{};
        opts.title=opts.title&&job.title;
        opts.summary=opts.summary&&job.summary&&!n.summary;
        opts.tags=opts.tags&&job.tags&&!n.tags.length;
        if(step==="organize"&&!["title","summary","tags","layout","bold","highlight"].some(k=>opts[k])){
          job.organize=false;save(job);return;
        }
        job.running=step;job.version=n.version;save(job);render();
        if(step==="organize"){
          const changes=await generate(n,opts,model,abort.signal,report,text=>{result.output=text;});
          if(changes.tags)changes.tags=changes.tags.slice(0,3);
          result.prepared={changes};
        }else{
          const rows=researchRows(n,live.data,live.insights,allowCross());
          verify(rows);
          active.cross=rows.some(row=>row.cross);
          const input=rows.map(({source,title,text,cross})=>({source,title,text,cross}));
          result.output=await send({model,task:step,signal:abort.signal,onProgress:report,messages:[
            {role:"system",content:instructions},{role:"user",content:JSON.stringify(input)}
          ]});
          let items;
          try{items=bindCitations(parseAnalysis(result.output,rows.length),rows);}
          catch{throw Error("模型结果格式无效");}
          // 只保留版本和必要引文，避免失败任务长期占用附件内存。
          result.prepared={items,rows:rows.map(({note:{id,name,version},text,cross})=>({note:{id,name,version},text,cross}))};
        }
      }
      const {changes,rows,items}=result.prepared;
      verify(rows);
      active.saving=true;report("正在保存结果");render();
      if(step==="organize"){
        const raw=patchNote(n,changes);
        if(raw!==n.raw){
          const after=parse({...n,raw});
          const [bodyHash,titleHash]=await Promise.all([textDigest(after.body),textDigest(after.title)]);
          check();
          await saveNote({identity:job.identity,dir:directory(),action:"edit",target:"",
            items:[{name:n.name,version:n.version,raw}]});
          job.bodyHash=bodyHash;job.titleHash=titleHash;
          delete job.version;
        }
        recovery.delete(job.id);
        job.organize=false;delete job.running;delete job.problem;delete job.action;
        const saved=read(job);
        if(saved?.requiresApproval&&job.research){
          // 设置变化可能和写入并发。整理已完成，不覆盖后续研究的重新授权标记。
          save({...job,requiresApproval:true,problem:saved.problem,action:saved.action});
        }else if(!abort.signal.aborted&&job.research&&saved)save(job);
        else drop(job);
        if(raw!==n.raw)await reload();
      }else{
        const live=verify(rows);
        await live.feed.change(data=>{
          verify(rows);
          data.analyses=data.analyses.filter(a=>a.id!==n.id);
          data.analyses.push({id:n.id,version:n.version,created:Date.now(),items});
        });
        drop(job);
      }
    }catch(error){
      const saved=read(job);
      if(saved&&!saved.requiresApproval){
        const failed=aiFailure(error);
        if(!abort.signal.aborted&&context().identity===job.identity&&(error?.partial||result.output||result.prepared)){
          result.output??=error.partial;
          recovery.set(job.id,result);
        }
        if(result.prepared&&failed.code!=="stale"&&!abort.signal.aborted){
          job.problem="已生成，写入失败。请核对存储位置和写入权限，可重试保存。";job.action="refresh";
        }else{
          job.problem=failed.message;job.action=failed.action;
        }
        save(job);
      }
    }finally{active=null;render();}
  }
  async function run(){
    if(active||!context().identity)return;
    for(const job of loadJobs(storage,context().identity)){
      if(job.problem||job.requiresApproval)continue;
      const {r,n}=locate(job);
      if(!r||r.busy||r.error||!r.feed)continue;
      const service=context().service&&r.key==="nas";
      if(job.running==="research"&&r.feed.data.analyses.some(a=>a.id===n.id&&a.version===n.version)){drop(job);continue;}
      if(job.running){
        job.problem="上次请求未确认。请先核对模型使用记录，重新发送可能再次计费。";
        save(job);continue;
      }
      const step=nextJob(job,policy(),service)||(service&&job.research&&policy().research?"research":"");
      if(!step){drop(job);continue;}
      if(!r.insightsPending&&waiting.has(r)){
        clearTimeout(waiting.get(r));waiting.delete(r);
      }
      if(step==="research"&&!service&&r.insightsPending&&waiting.get(r)!==null){
        // 研究索引慢或不可用时仍用本地旧规则，不能阻塞队列。
        if(!waiting.has(r)){
          waiting.set(r,setTimeout(()=>{
            waiting.set(r,null);
            if(roots().includes(r)&&r.insightsPending)void run();
          },5000));
        }
        continue;
      }
      await process(job,r,n,step);
      return run();
    }
    render();
  }
  return {list,discard,retry,run,reset,checkPermissions,active:()=>active};
}
