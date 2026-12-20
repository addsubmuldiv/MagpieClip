// 本机项目与个人库分别授权、调度和归档。连接个人库不会自动合并两套项目。
// 记录始终从知识库读取，项目只保存分类规则和定时研究状态。
import {coordinate,clearDeletedProjects} from "./plan-state.js";
import {manageProject,management} from "./project-files.js";
import {updateTopic} from "./topics.js";
import {topicMatcher} from "../library/research-engine.js";

export const phoneScope="iphone-local";
export function phoneProjects(storage,readNotes,hash,removeRecords){
  const prefix="magpie.phone.projects.";
  const store={
    read:(key,fallback)=>JSON.parse(storage.getItem(prefix+key)||"null")??fallback,
    save:(key,value)=>storage.setItem(prefix+key,JSON.stringify(value))
  };
  const rules=()=>store.read("rules",{format:1,topics:[],assign:{}});
  const topics=()=>rules().topics;
  const cleanup=r=>clearDeletedProjects(store,r,name=>storage.removeItem(prefix+name));
  const key=()=>crypto.randomUUID().replaceAll("-","");
  const fail=()=>{throw Error("项目已变化，请刷新。");};
  async function classified(r){
    const match=topicMatcher(r.topics);
    return (await readNotes()).filter(n=>!n.raw?.trimStart().startsWith("<!-- magpieclip:research-report -->"))
      .map(n=>({...n,topicIds:r.assign[n.id]??n.magpieProjects??match(n).topicIds}));
  }
  async function materials(_,topic,history,offset,stamp,browse){
    const docs=(await classified(rules())).filter(n=>(browse||n.body.trim())&&n.topicIds.includes(topic.id))
      .map(({name,version,title,magpieId,body,thought,date,images,source})=>({name,version,title,magpieId,body,thought,created:date,...(browse?{images,source}:{})}));
    const seen=await Promise.all([...new Set(history.filter(h=>h.topic===topic.id).flatMap(h=>h.seen))].map(hash));
    return {docs,seen,title:topic.title,question:topic.question,terms:topic.terms,version:JSON.stringify(rules())};
  }
  return async function exchange(data,now=Date.now()){
    if(management(data.op)){
      const r=rules(),before=JSON.stringify(r);
      return manageProject(r,await classified(r),data,before,async records=>{
        if(JSON.stringify(rules())!==before)fail();
        if(records)await removeRecords(records);
        if(JSON.stringify(rules())!==before)fail();
        store.save("rules",r);
        if(records)cleanup(r);
      });
    }
    if(data.op==="createProject"){
      const r=rules(),id=key();
      updateTopic(r,[],{id,title:data.title,question:data.question,terms:data.terms});
      store.save("rules",r);
      return {id};
    }
    if(data.op==="list"||data.op==="beat"||data.op==="complete"){
      const deleted=cleanup(rules());
      if(data.op==="complete"&&deleted.has(data.topic))return {ok:true};
    }
    const notes=data.op==="dispatch"?await readNotes():[];
    return coordinate(store,"iphone",{...data,role:"phone"},now,{topics,materials,key,random:key,fail,digest:v=>v,
      validate:({version,sources})=>JSON.stringify(rules())===version&&
        sources.every(s=>notes.some(n=>n.name===s.name&&n.version===s.version))
    });
  };
}
