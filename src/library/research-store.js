import {topicMatcher,wikiPages} from "./research-engine.js";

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
  for(const [key,valid] of [["dismissed",validList],["rejected",validList],["classified",v=>typeof v==="string"]]){
    const map=rules[key];
    if(map!==undefined&&(!map||typeof map!=="object"||Array.isArray(map)||
      Object.entries(map).some(([id,value])=>!cleanId(id)||!valid(value))))throw Error("研究反馈格式错误，请检查 schema.md。");
  }
  if(!Array.isArray(rules.topics)||rules.topics.some(t=>!cleanId(t.id)||typeof t.title!=="string"||!t.title.trim()||
    typeof t.question!=="string"||!validList(t.terms)||!validList(t.exclude)||
    [t.auto,t.cross].some(v=>v!==undefined&&typeof v!=="boolean")||
    [t.skipIds,t.includeIds].some(v=>v!==undefined&&!validList(v)))||
    rules.deletedProjects!==undefined&&(!Array.isArray(rules.deletedProjects)||!rules.deletedProjects.every(cleanId))||
    rules.autoIds!==undefined&&!validList(rules.autoIds)||
    rules.ignored!==undefined&&!validList(rules.ignored)||
    new Set(rules.topics.map(t=>t.id)).size!==rules.topics.length||
    !rules.assign||typeof rules.assign!=="object"||Array.isArray(rules.assign)||
    Object.values(rules.assign).some(a=>!validList(a)))throw Error("课题规则格式错误，请检查 schema.md。");
  if(rules.claims!==undefined&&(!Array.isArray(rules.claims)||rules.claims.some(c=>
    !cleanId(c.id)||typeof c.text!=="string"||typeof c.kind!=="string"||!Array.isArray(c.sources)||!c.sources.length||
    c.sources.some(s=>!cleanId(s.id)||typeof s.quote!=="string"||typeof s.version!=="string"))))throw Error("观点记录格式错误，请检查 schema.md。");
  for(const {report} of rules.claims||[]){
    if(report!==undefined&&(!report||!cleanId(report.topic)||typeof report.title!=="string"||
      typeof report.at!=="string"||!Array.isArray(report.experiments)||
      report.experiments.some(e=>!e||!["id","hypothesis","title","text"].every(k=>typeof e[k]==="string"))))
      throw Error("研究报告格式错误，请检查 schema.md。");
  }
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
async function webDigest(text){
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
}

export async function loadResearch(notes,io){
  const digest=io.digest??webDigest;
  const [oldState,oldRules]=await Promise.all([io.read("state.md"),io.read("schema.md")]);
  if(oldState&&!oldRules)throw Error("找不到已有课题规则，请检查 schema.md。");
  const state=decode(oldState,{format:1,records:[],pages:{}});
  // 导出的报告即使被粘回资料库，也只能阅读，不能反向作为独立资料。
  const {records,docs}=mapDocuments(notes.filter(n=>!n.raw.trimStart().startsWith("<!-- magpieclip:research-report -->")),state.records);
  const rules=validateRules(decode(oldRules,{format:1,topics:[],assign:{}}));
  // 手机随正文保存首次选择，后续在电脑重新指定、合并项目或恢复自动分类时以规则为准。
  // 仅认领当前库的项目。未同步到这里的本机项目不能阻止其他库的正常分类。
  const automatic=new Set(rules.autoIds);
  const projects=new Set(rules.topics.map(t=>t.id));
  for(const n of docs){
    if(!n.magpieProjects||automatic.has(n.id)||Object.hasOwn(rules.assign,n.id))continue;
    const selected=n.magpieProjects.filter(id=>projects.has(id));
    if(selected.length||!n.magpieProjects.length)rules.assign[n.id]=selected;
  }
  const rulesRaw=file("课题规则",rules);
  // 合并后的键顺序、文档编号可能不同。只把当前文档的例外计入它的归类标记。
  const exceptions=new Map();
  const definitions=rules.topics.map(({id,title,question,terms,exclude,auto,cross,skipIds,includeIds})=>{
    for(const [kind,ids] of [["skip",skipIds],["include",includeIds]])for(const doc of ids||[]){
      if(!exceptions.has(doc))exceptions.set(doc,[]);
      exceptions.get(doc).push([id,kind]);
    }
    return {id,title,question,terms,exclude,auto,cross};
  });
  const topicHash=await digest(JSON.stringify(definitions));
  const legacyHash=rules.classified?await digest(JSON.stringify(rules.topics)):null;
  const old=new Map(state.records.map(r=>[r.id,r]));
  const current=new Map(records.map(r=>[r.id,r]));
  const ids=projects;
  const examples=new Map();
  for(const n of docs){
    if(!Object.hasOwn(rules.assign,n.id))continue;
    for(const id of rules.assign[n.id]){
      const tags=examples.get(id)||new Set();
      for(const tag of n.tags)if(tag.length>=2&&tags.size<30)tags.add(tag.normalize("NFKC").toLowerCase());
      examples.set(id,tags);
    }
  }
  // 代表资料的标签变化也需要刷新其他资料的候选，不能只看当前笔记的版本。
  const examplesList=[...examples].map(([id,tags])=>[id,[...tags]]);
  const ruleHash=await digest(JSON.stringify(["research-v2",rulesRaw,examplesList]));
  const match=topicMatcher(rules.topics,new Map(examplesList));
  for(const n of docs){
    const manual=Object.hasOwn(rules.assign,n.id)?rules.assign[n.id]:null;
    const prev=old.get(n.id);
    const cached=state.ruleHash===ruleHash&&prev?.version===n.version&&prev.name===n.name&&Array.isArray(prev.directIds);
    const result=manual?{topicIds:manual.filter(id=>ids.has(id)),hints:[],reasons:[]}:
      cached?{topicIds:prev.directIds,hints:prev.hints||[],reasons:prev.reasons||[]}:match(n);
    n.rejected=Object.hasOwn(rules.rejected||{},n.id)?rules.rejected[n.id]:[];
    n.directIds=n.topicIds=result.topicIds.filter(id=>manual||!n.rejected.includes(id));
    n.hints=result.hints.filter(h=>!n.rejected.includes(h.id));
    n.reasons=result.reasons.filter(h=>n.topicIds.includes(h.id));
    n.dismissed=Object.hasOwn(rules.dismissed||{},n.id)?rules.dismissed[n.id]:[];
    const flags=exceptions.get(n.id);
    n.classificationKey=topicHash+(flags?":"+JSON.stringify(flags):"")+":"+n.version;
    const classified=rules.classified?.[n.id];
    n.reviewed=classified===n.classificationKey||!!legacyHash&&classified===legacyHash+":"+n.version;
    n.attachments=[];
    Object.assign(current.get(n.id),{directIds:n.directIds,hints:n.hints,topicIds:n.topicIds,reasons:n.reasons});
  }
  // 链接只在同一个存储根内解析。每次从直接归属重新计算，避免解绑后保留继承的课题。
  const byId=new Map(docs.map(n=>[n.id,n])),paths=new Map(docs.map(n=>[n.name,n])),moved=new Map();
  const identity=n=>JSON.stringify([n.name.slice(Math.max(n.name.lastIndexOf("/"),n.name.indexOf(":"))+1),n.created]);
  for(const doc of docs){
    const k=identity(doc);
    moved.set(k,moved.has(k)?null:doc);
  }
  for(const n of docs){
    const rec=current.get(n.id),link=n.magpieDocument;
    delete rec.targetId;delete rec.linkKey;
    if(n.image&&typeof link?.name==="string"&&typeof link.created==="string"){
      const root=n.name.split(":")[0],same=link.name.startsWith(root+":");
      // 同步保留原文里的位置前缀。首次在另一端认领时必须同时匹配相对路径和创建时间。
      if(!same&&(io.acceptReplicaLinks===false||!link.created||!/^(local|nas):.+\.md$/i.test(link.name)))continue;
      const prev=old.get(n.id);
      rec.linkKey=JSON.stringify([link.name,link.created]);
      const direct=paths.get(same?link.name:root+link.name.slice(link.name.indexOf(":")));
      // 一旦锁定身份，原路径出现同名文件也不能接管已建立的关系。
      const previous=prev?.linkKey===rec.linkKey&&prev.targetId;
      const target=previous?byId.get(previous):direct?.created===link.created?direct:same&&link.created&&moved.get(identity(link));
      if(previous)rec.targetId=previous;
      if(target&&target!==n&&!target.magpieDocument){
        n.sourceId=rec.targetId=target.id;
        target.attachments.push(n);
        if(!Object.hasOwn(rules.assign,n.id)){
          const inherited=target.directIds.filter(id=>!n.rejected.includes(id)&&!rules.topics.find(t=>t.id===id)?.skipIds?.includes(n.id));
          n.topicIds=[...new Set([...n.directIds,...inherited])];
          n.hints=n.hints.filter(h=>!n.topicIds.includes(h.id));
        }
      }
    }
    rec.topicIds=n.topicIds;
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
