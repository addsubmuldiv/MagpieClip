import {classify,wikiPages} from "./research-engine.js";

const safeId=/^[a-zA-Z0-9_-]{1,100}$/;
const cleanId=id=>typeof id==="string"&&safeId.test(id);
const file=(title,data)=>"# "+title+"\n\n~~~json\n"+JSON.stringify(data,null,2)+"\n~~~\n";
function decode(raw,initial){
  if(raw==null)return initial;
  const match=/\n~~~json\r?\n([\s\S]+)\r?\n~~~\s*$/.exec(raw);
  if(!match)throw Error("研究文件格式无效，未覆盖原文件。");
  const value=JSON.parse(match[1]);
  if(value.format!==1)throw Error("不支持此研究文件版本。");
  return value;
}
export function validateRules(rules){
  const validList=a=>Array.isArray(a)&&a.every(v=>typeof v==="string");
  if(!Array.isArray(rules.topics)||rules.topics.some(t=>!cleanId(t.id)||typeof t.title!=="string"||!t.title.trim()||
    typeof t.question!=="string"||!validList(t.terms)||!validList(t.exclude)||
    [t.auto,t.cross].some(v=>v!==undefined&&typeof v!=="boolean")||
    [t.skipIds,t.includeIds].some(v=>v!==undefined&&!validList(v)))||
    rules.ignored!==undefined&&!validList(rules.ignored)||
    new Set(rules.topics.map(t=>t.id)).size!==rules.topics.length||
    !rules.assign||typeof rules.assign!=="object"||Array.isArray(rules.assign)||
    Object.values(rules.assign).some(a=>!validList(a)))throw Error("课题规则格式错误，请检查 schema.md。");
  if(rules.claims!==undefined&&(!Array.isArray(rules.claims)||rules.claims.some(c=>
    !cleanId(c.id)||typeof c.text!=="string"||typeof c.kind!=="string"||!Array.isArray(c.sources)||!c.sources.length||
    c.sources.some(s=>!cleanId(s.id)||typeof s.quote!=="string"||typeof s.version!=="string"))))throw Error("观点记录格式错误，请检查 schema.md。");
  return rules;
}
export const uid=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
export function mapDocuments(notes,previous){
  const records=previous.map(d=>({...d}));
  const unique=(arr)=>arr.length===1?arr[0]:null;
  const paths=new Set(notes.map(n=>n.name));
  const docs=[];
  // 先匹配文内 ID，再按路径、唯一版本或创建时间找回移动过的旧文件。
  const byPath=new Map(),byId=new Map(),byVersion=new Map(),byDate=new Map();
  for(const r of records){
    if(!cleanId(r.id)||byId.has(r.id)||typeof r.name!=="string")throw Error("资料索引损坏，请检查 state.md。");
    byId.set(r.id,r);
    if(!byPath.has(r.name)||r.active)byPath.set(r.name,r);
    r.active=false;
    for(const [map,key] of [[byVersion,r.version],[byDate,r.created]]){
      if(key&&!paths.has(r.name))map.set(key,[...(map.get(key)||[]),r]);
    }
  }
  for(const note of [...notes].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
    let record=byId.get(note.magpieId);
    if(record&&record.name!==note.name&&paths.has(record.name))record=null;
    const same=byPath.get(note.name);
    if(!record&&same&&(!note.magpieId||same.sourceId===note.magpieId)&&(!same.created||!note.created||same.created===note.created))record=same;
    if(!record&&!note.magpieId)record=unique(byVersion.get(note.version)||[])||unique(byDate.get(note.created)||[]);
    if(!record||record.active){
      const candidate=note.magpieId||note.version;
      const id=cleanId(candidate)&&!byId.has(candidate)?candidate:uid();
      record={id};
      records.push(record);byId.set(id,record);
    }
    Object.assign(record,{name:note.name,created:note.created,version:note.version,sourceId:note.magpieId,active:true});
    docs.push({...note,id:record.id});
  }
  return {records,docs};
}
async function digest(text){
  if(!crypto.subtle)return (await import("@tauri-apps/api/core")).invoke("research_digest",{text});
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
}

export async function loadResearch(notes,io){
  const [oldState,oldRules]=await Promise.all([io.read("state.md"),io.read("schema.md")]);
  if(oldState&&!oldRules)throw Error("找不到已有课题规则，请检查 schema.md。");
  const state=decode(oldState,{format:1,records:[],pages:{}});
  const {records,docs}=mapDocuments(notes,state.records);
  const rules=validateRules(decode(oldRules,{format:1,topics:[],assign:{}}));
  const rulesRaw=file("课题规则",rules);
  const ruleHash=await digest(rulesRaw);
  const old=new Map(state.records.map(r=>[r.id,r]));
  const current=new Map(records.map(r=>[r.id,r]));
  const ids=new Set(rules.topics.map(t=>t.id));
  for(const n of docs){
    const manual=Object.hasOwn(rules.assign,n.id)?rules.assign[n.id]:null;
    const prev=old.get(n.id);
    const cached=state.ruleHash===ruleHash&&prev?.version===n.version&&prev.name===n.name&&Array.isArray(prev.topicIds);
    n.topicIds=manual?manual.filter(id=>ids.has(id)):cached?prev.topicIds:classify(n,rules.topics);
    current.get(n.id).topicIds=n.topicIds;
  }
  const pages=wikiPages(docs,rules.topics,rules.claims);
  async function saveRules(next){
    validateRules(next);
    await io.write("schema.md",oldRules??(docs.length?rulesRaw:null),file("课题规则",next));
  }
  async function publish(repair=false){
    if(!docs.length&&!oldState&&!oldRules)return;
    const changed=[];
    let snapshots=0;
    for(const r of records){
      const past=old.get(r.id);
      if(r.active&&(!past||repair)){
        await io.snapshot(r);
        snapshots++;
      }
      if(!past||r.name!==past.name||r.version!==past.version||r.active!==past.active)
        changed.push((!r.active?"移出":!past?"新增":"更新")+" "+r.name.slice(r.name.indexOf(":")+1));
    }
    if(oldRules===null)await io.write("schema.md",null,rulesRaw);
    if(state.ruleHash!==ruleHash)changed.push("更新课题规则");
    const hashes={};
    const writes=[];
    for(const [path,content] of Object.entries(pages)){
      hashes[path]=await digest(content);
      if(repair||state.pages[path]!==hashes[path])writes.push([path,content]);
    }
    // 退役页移除旧引文，保留跳回索引的入口。只处理应用曾生成的页。
    for(const path of Object.keys(state.pages)){
      if(!Object.hasOwn(pages,path)&&/^(topics|concepts)\/[\w-]+\.md$/.test(path))
        writes.push([path,"# 此页面已归档\n\n[返回索引](../index.md)\n"]);
    }
    const next=file("资料索引",{format:1,records,pages:hashes,ruleHash});
    if(next===oldState&&!writes.length)return;
    for(const [path,content] of writes){
      const current=await io.read(path);
      if(current===content)continue;
      if(current!==null&&await digest(current)!==state.pages[path]&&
        current!=="# 此页面已归档\n\n[返回索引](../index.md)\n")throw Error(path+" 已被外部修改，已保留。请备份后移开该文件并重试。");
      await io.write(path,current,content);
    }
    if(changed.length||next!==oldState){
      const log=await io.read("log.md");
      const revision=await digest(next);
      const section="\n## "+new Date().toISOString()+"\n\n"+changed.map(s=>"- "+s).join("\n")+
        "\n\n"+writes.map(([path])=>"- ["+path+"]("+path+")").join("\n")+"\n\n更新 "+writes.length+" 页 · 原始快照 "+snapshots+" 份\n\n<!-- "+revision+" -->\n";
      if(!log?.endsWith("<!-- "+revision+" -->\n"))await io.write("log.md",log,(log||"# 知识演化记录\n")+section);
      await io.write("state.md",oldState,next);
    }
  }
  return {docs,rules,pages,saveRules,publish,io};
}
