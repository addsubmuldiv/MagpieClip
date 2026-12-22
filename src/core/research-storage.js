import {loadResearch} from "../library/research-store.js";

// 每个知识库独立排队读写。更换资料集后旧任务不能继续发布或通知新页面。
export function createResearchStorage(storage,refresh=()=>{}){
  let epoch=0,queue=Promise.resolve(),roots=new Map();
  function replace(result,notes,repair=false){
    const token=++epoch;
    roots=new Map();
    const {identity,nas:connection,readonly,sharedResearch,mode,report}=result.status||{};
    if(!identity)return roots;
    const shared=sharedResearch===true,conflict=!!report?.Ok?.research_conflicts?.length;
    const order=shared&&mode==="nasFirst"?["nas","local"]:["local","nas"];
    for(const k of order){
      if(!result.folders?.includes(k+":"))continue;
      const nas=k==="nas", rows=notes.filter(n=>!n.trash&&n.name.startsWith(k+":"));
      const r={key:k,shared,conflict,busy:true,status:"正在读取项目…",error:"",data:null};
      roots.set(k,r);
      const check=()=>{if(token!==epoch)throw Error("已重新加载");};
      const io=storage({
        identity,nas,check,saving:delta=>{r.saving=(r.saving||0)+delta;},
        acceptReplicaLinks:shared||!mode?.endsWith("First"),
      });
      const run=async()=>{
        try{
          check();
          if(readonly||nas&&connection!=="online")throw Error("NAS 未完整连接，暂不写入。");
          r.data=await loadResearch(rows,io);
          check();
          if(result.status.completeRoots?!result.status.completeRoots.includes(k):result.skipped||result.errors?.length)throw Error("有资料未读完整，暂停更新 Wiki。");
          if(!(nas&&result.status.service===true)){
            r.status="已归类，正在保存快照和 Wiki…";refresh(r);
            await r.data.publish(repair);
          }
          r.status="已整理 "+rows.length+" 条资料";
        }catch(e){r.error=String(e).replace(/^Error: /,"");}
        finally{r.busy=false;if(token===epoch)refresh(r);}
      };
      queue=queue.then(run,run);
    }
    return roots;
  }
  async function save(r,edit){
    if(r.busy||r.error||r!==roots.get(r.key))throw Error("请等待整理完成或刷新后再试。");
    const next=structuredClone(r.data.rules);
    edit(next);
    await r.data.saveRules(next);
  }
  return {replace,save,ready:()=>queue};
}
