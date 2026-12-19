import {readOnly} from "./sync.js";
import {key,parse,groupReplicas} from "../library/notes.js";

// 来自同一批原文的索引、标签和副本列表一次性替换，搜索和列表使用相同的版本。
function snapshot(result){
  const notes=result.rows.map(parse);
  const grouped=groupReplicas(notes),tags=new Map();
  for(const n of grouped)if(!n.trash)for(const t of n.tags){
    const id=key(t);
    if(!tags.has(id))tags.set(id,{label:t,total:0});
    tags.get(id).total++;
  }
  const counts=new Map([...tags].sort((a,b)=>b[1].total-a[1].total||a[1].label.localeCompare(b[1].label,"zh-CN")));
  return {identity:result.status.identity,dir:result.dir,readOnly:readOnly(result.status),folders:result.folders||[],notes,grouped,counts};
}

export function createLibrary(storage,semantic){
  let revision=0,generation=0,reading=false,current=null,failed=false;
  function reset(){
    revision++;generation++;reading=false;current=null;failed=false;
    semantic?.replace("",[]);
  }
  async function load(canApply){
    const token=++revision;
    reading=!canApply;
    const valid=()=>token===revision&&(!canApply||canApply());
    try{
      const result=await storage.load();
      if(!valid())return;
      const next=snapshot(result);
      const changed=!current||current.identity!==next.identity;
      if(changed||current.dir!==next.dir)generation++;
      current=next;failed=false;
      semantic?.replace(next.identity,next.notes);
      return {result,changed,snapshot:next};
    }catch(error){
      if(!valid())return;
      // 后台重读失败时保留正在阅读的快照，直到成功重读前禁止继续写入。
      if(!canApply)reset();
      failed=true;
      throw error;
    }finally{
      if(token===revision)reading=false;
    }
  }
  async function manage(action,items,target=""){
    if(!current||failed||current.readOnly)throw Error("请先重新连接并读取知识库。");
    const token=generation,{identity,dir}=current;
    const args={identity,dir,action,items,target};
    let results;
    if(items.length>1)results=await storage.batch(args);
    else if(action==="tags"){
      await storage.tags({identity,dir,changes:items});
      results=items.map(({name})=>({name,result:{Ok:name}}));
    }else{
      const keys=await storage.manage(args);
      results=keys.map((value,i)=>({name:items[i]?.name,result:{Ok:value}}));
    }
    if(token!==generation||!results.length)return;
    return {results,done:results.filter(r=>r.result.Ok!=null),current:()=>token===generation};
  }
  return {load,manage,reset,get current(){return current;},get reading(){return reading;}};
}
