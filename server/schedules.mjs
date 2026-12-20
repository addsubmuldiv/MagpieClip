// 个人库由一个服务进程写入。领取和发出模型请求前的最后一次确认都在同一事件循环内同步落盘。
// 心跳只影响新任务的优先级，已领任务用独立凭证续期，已发送的请求永远不能自动重发。
import {randomBytes} from "node:crypto";
import {fail,digest,decode,note,research,random} from "./store.mjs";
import {termsOf} from "../src/semantic/citations.js";
import {parse} from "../src/library/notes.js";
import {loadResearch,validateRules} from "../src/library/research-store.js";

import {coordinate,clearDeletedProjects} from "../src/core/plan-state.js";
import {updateTopic} from "../src/core/topics.js";
import {md,atomic} from "./store.mjs";
import fs from "node:fs";
export {nextTime} from "../src/core/plan-state.js";

const schema=research+"schema.md";
const key=()=>randomBytes(16).toString("hex");
function readRules(store){
  try{return validateRules(decode(store.bytes(schema).toString("utf8")));}
  catch(e){if(e.code==="ENOENT")return {topics:[]};fail(422);}
}

async function materials(store,topic,history,offset=0,stamp,browse=false){
  const before=digest(store.bytes(schema));
  const rows=store.files().filter(note).map(path=>{
    const bytes=store.bytes(path);
    return parse({name:"nas:"+path,version:digest(bytes),raw:bytes.toString("utf8")});
  });
  // 复用课题的手动归属、排除和附件规则。只读，不生成索引页或修改同步版本。
  const data=await loadResearch(rows,store.io);
  if(digest(store.bytes(schema))!==before)fail(409);
  const terms=termsOf([topic.title,topic.question,...topic.terms].join(" "));
  const selected=data.docs.filter(n=>n.topicIds.includes(topic.id)&&(browse||!n.sourceId&&!n.magpieDocument&&n.body.trim()))
    .map(n=>{
      const title=n.title.normalize("NFKC").toLowerCase();
      return {n,score:terms.reduce((sum,t)=>sum+(title.includes(t)?2:n.search.includes(t)?1:0),0)};
    }).sort((a,b)=>b.score-a.score||(+b.n.date||0)-(+a.n.date||0)||a.n.name.localeCompare(b.n.name));
  const snapshot=digest(JSON.stringify([before,...selected.map(({n})=>[n.name,n.version])]));
  if(!Number.isSafeInteger(offset)||offset<0||offset&&stamp!==snapshot)fail(409);
  const docs=[];
  let size=0;
  for(let i=offset;i<selected.length;i++){
    const {name,version,title,body,magpieId,thought,created,images,source}=selected[i].n;
    const row={name,version,title,body,magpieId,...(browse?{thought,created,images,source}:{})};
    const bytes=Buffer.byteLength(JSON.stringify(row));
    if(size&&size+bytes>8*1024*1024)break;
    docs.push(row);size+=bytes;
  }
  const seen=offset?[]:[...new Set(history.filter(h=>h.topic===topic.id).flatMap(h=>h.seen))];
  return {docs,seen,snapshot,next:offset+docs.length<selected.length?offset+docs.length:null,version:before,title:topic.title,question:topic.question,terms:topic.terms};
}


// 新建只追加项目定义。同步读取、校验和替换，避免覆盖同时从电脑修改的规则。
function createProject(store,data){
  const {title,question,terms}=data;
  if(typeof title!=="string"||!title.trim()||typeof question!=="string"||typeof terms!=="string")fail(400);
  const target=store.target(schema);
  const rules=fs.existsSync(target)?validateRules(decode(store.bytes(schema).toString("utf8"))):{format:1,topics:[],assign:{}};
  const id=key();
  try{updateTopic(rules,[],{id,title,question,terms});}catch{fail(409);}
  const text=md("课题规则",validateRules(rules));
  if(Buffer.byteLength(text)>4194304)fail(413);
  fs.mkdirSync(store.target(research.slice(0,-1)),{recursive:true,mode:0o700});
  atomic(target,text);store.changed(schema);
  return {id};
}

// 只允许进程内部注册执行器。远程客户端不能通过自报设备类型抢占任务。
const managed=new WeakSet();
export function nasExchange(store){
  managed.add(store);
  return async (_,data)=>dispatch(store,"internal-nas",{...data,role:"nas",label:"NAS"},Date.now(),true);
}
export function schedules(store,device,data,now=Date.now()){
  const result=dispatch(store,device,data,now,false);
  if(managed.has(store)&&["list","save","beat"].includes(data.op))result.nasManaged=true;
  return result;
}
function dispatch(store,device,data,now,nas){
  if(data.op==="createProject")return createProject(store,data);
  const rules=readRules(store);
  const deleted=clearDeletedProjects(store,rules,name=>fs.rmSync(store.file(name),{force:true}));
  if(data.op==="complete"&&deleted.has(data.topic))return {ok:true};
  return coordinate(store,device,data,now,{nas,topics:()=>rules.topics,materials,digest,random,key,fail,
    validate:({version,sources})=>digest(store.bytes(schema))===version&&
      sources.every(n=>typeof n?.name==="string"&&n.name.startsWith("nas:")&&
        note(n.name.slice(4))&&digest(store.bytes(n.name.slice(4)))===n.version)
  });
}
