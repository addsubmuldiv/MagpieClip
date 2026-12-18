import {invoke,Channel} from "@tauri-apps/api/core";
import {getOptions,organizeFields} from "../shared/organizeOptions.js";
import {permissions,textDigest} from "../clip/permissions.js";
import {generate} from "./organize.js";
import {patchNote,parse} from "./notes.js";
import {uid} from "./research-store.js";
import {instructions,collect,parseAnalysis} from "./research-ai.js";
import {candidateRows,jobKey,loadJobs,nextJob} from "./feed-store.js";

export function cite({note,text}){
  return {id:note.id,version:note.version,quote:text.slice(0,800)};
}

function analyze(rows,model,signal){
  const request=uid(),channel=new Channel();
  return new Promise((resolve,reject)=>{
    let output="",done=false;
    const stop=()=>finish(Error("分析中断"));
    const timeout=setTimeout(stop,60000);
    function finish(error){
      if(done)return;
      done=true;clearTimeout(timeout);
      signal.removeEventListener("abort",stop);
      if(error){
        invoke("library_cancel",{request}).catch(()=>{});
        reject(error);return;
      }
      try{
        resolve(parseAnalysis(output,rows.length).map(item=>({
          ...item,sources:item.sources.map(i=>cite(rows[i-1]))
        })));
      }catch{reject(Error("结果格式错误"));}
    }
    signal.addEventListener("abort",stop,{once:true});
    channel.onmessage=part=>{
      if(done)return;
      if(part.type==="delta")output+=part.content;
      if(output.length>64000||part.type==="error")finish(Error("分析未完成"));
      if(part.type==="done")finish();
    };
    const input=rows.map(({source,title,text,cross})=>({source,title,text,cross}));
    invoke("library_generate",{request,provider:model.id,model:model.model,channel,messages:[
      {role:"system",content:instructions},
      {role:"user",content:JSON.stringify(input)}
    ]}).catch(finish);
  });
}

export function createJobs({roots,context,directory,reload,render}){
  let active=null;
  const key=job=>jobKey+job.id;
  const save=job=>localStorage.setItem(key(job),JSON.stringify(job));
  const drop=job=>localStorage.removeItem(key(job));
  function locate(job){
    for(const r of roots()){
      const n=r.data?.docs.find(n=>n.magpieId===job.id);
      if(n)return {r,n};
    }
    return {};
  }
  function list(){
    return loadJobs(localStorage,context().identity).map(job=>({...job,...locate(job)}));
  }
  function discard(job){
    if(active?.id===job.id)active.abort.abort();
    drop(job);render();
  }
  function retry(job){
    const data=JSON.parse(localStorage.getItem(key(job))||"null");
    if(!data||active?.id===job.id)return;
    delete data.problem;delete data.running;
    save(data);render();void run();
  }
  async function process(job,r,n,step){
    const abort=new AbortController();
    active={id:job.id,abort,step};
    const current=()=>locate(job);
    function check(){
      const prefs=permissions();
      const live=current();
      if(abort.signal.aborted||!localStorage.getItem(key(job))||context().identity!==job.identity||
         !prefs[step]||live.n?.version!==n.version||live.n.name!==n.name||live.r.error)
        throw Error("资料或权限已更新");
      return live.r;
    }
    try{
      if(job.version&&job.version!==n.version||await textDigest(n.body)!==job.bodyHash||
        await textDigest(n.title)!==job.titleHash){drop(job);return;}
      if(step==="research"&&r.key==="nas"&&context().service){
        check();
        const submitted=await invoke("service_analyze",{identity:job.identity,name:n.name,
          version:n.version,cross:!!job.cross&&permissions().cross});
        if(!submitted){job.problem="NAS 未启用研究模型。可在 NAS 配置后重试，或打开原文手动分析。";save(job);return;}
        drop(job);return;
      }
      const model=await invoke("library_model");
      if(!model?.ready){
        job.problem="请先设置可用的默认模型。";save(job);return;
      }
      const opts=getOptions();
      opts.title=opts.title&&job.title;
      opts.summary=opts.summary&&job.summary&&!n.summary;
      opts.tags=opts.tags&&job.tags&&!n.tags.length;
      if(step==="organize"&&!Object.keys(organizeFields).some(k=>opts[k])){
        job.organize=false;save(job);return;
      }
      check();
      job.running=step;job.version=n.version;save(job);render();
      if(step==="organize"){
        const changes=await generate(n,opts,model,abort.signal);
        if(changes.tags)changes.tags=changes.tags.slice(0,3);
        const raw=patchNote(n,changes);
        if(raw!==n.raw){
          const after=parse({...n,raw});
          const [bodyHash,titleHash]=await Promise.all([textDigest(after.body),textDigest(after.title)]);
          check();
          await invoke("manage_library",{identity:job.identity,dir:directory(),action:"edit",target:"",
            items:[{name:n.name,version:n.version,raw}]});
          job.bodyHash=bodyHash;job.titleHash=titleHash;
          delete job.version;
        }
        job.organize=false;delete job.running;
        if(!abort.signal.aborted&&job.research)save(job);else drop(job);
        if(raw!==n.raw)await reload();
      }else{
        const rows=collect(n,candidateRows(n,r.data,job.cross&&permissions().cross));
        const items=await analyze(rows,model,abort.signal);
        const live=check();
        if(rows.some(row=>row.cross)&&!permissions().cross||
          !rows.every(row=>live.data.docs.some(doc=>doc.id===row.note.id&&doc.version===row.note.version)))
          throw Error("引用或授权有变化");
        await live.feed.change(data=>{
          data.analyses=data.analyses.filter(a=>a.id!==n.id);
          data.analyses.push({id:n.id,version:n.version,created:Date.now(),items});
        });
        drop(job);
      }
    }catch{
      if(!abort.signal.aborted&&localStorage.getItem(key(job))){
        job.problem=job.running?"请求中断或未能写回。请检查原文和模型记录，重新发送可能再次计费。":"未能开始处理，请检查权限和默认模型。";
        save(job);
      }
    }finally{active=null;render();}
  }
  async function run(){
    if(active||!context().identity)return;
    for(const job of loadJobs(localStorage,context().identity)){
      if(job.problem)continue;
      const {r,n}=locate(job);
      if(!r||r.busy||r.error||!r.feed)continue;
      const service=context().service&&r.key==="nas";
      if(job.running==="research"&&r.feed.data.analyses.some(a=>a.id===n.id&&a.version===n.version)){drop(job);continue;}
      if(job.running){
        job.problem="上次请求未确认。请先核对模型使用记录，重新发送可能再次计费。";
        save(job);continue;
      }
      const step=nextJob(job,permissions(),service)||
        (service&&job.research&&permissions().research?"research":"");
      if(!step){drop(job);continue;}
      await process(job,r,n,step);
      return run();
    }
    render();
  }
  return {list,discard,retry,run,active:()=>active};
}
