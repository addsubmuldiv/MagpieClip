import {related} from "./research-engine.js";
import {rediscover} from "./study-log.js";

// 只持久化人工选择和经授权产生的结果。课题建议、失效引文等随当前库重算。
const strings=a=>Array.isArray(a)&&a.every(s=>typeof s==="string");
const sources=a=>Array.isArray(a)&&a.length>0&&a.every(s=>s&&strings([s.id,s.version,s.quote]));
export const stages=["待验证","已搁置","已记录结果"];
function validHistory(h){
  const valid=(key,check)=>h[key]===undefined||Array.isArray(h[key])&&h[key].every(row=>row&&check(row));
  return (h.restart===undefined||typeof h.restart==="string")&&
    valid("history",x=>Number.isFinite(x.at)&&typeof x.status==="string")&&
    valid("experiments",x=>typeof x.title==="string"&&Number.isFinite(x.at))&&
    valid("evidence",x=>strings([x.id,x.title,x.kind])&&["支持","反对","待判断"].includes(x.kind)&&(!x.source||sources([x.source])));
}
export function decodeFeed(raw){
  if(raw==null)return {format:1,actions:{},muted:[],hypotheses:[],analyses:[]};
  const data=JSON.parse(/\n~~~json\r?\n([\s\S]+)\r?\n~~~\s*$/.exec(raw)?.[1]||"null");
  if(data?.format!==1||!strings(data.muted)||!data.actions||typeof data.actions!=="object"||Array.isArray(data.actions)||
     !Array.isArray(data.hypotheses)||!data.hypotheses.every(h=>h&&strings([h.id,h.doc,h.text])&&
       strings(h.topics)&&stages.includes(h.status)&&sources(h.sources)&&validHistory(h))||
     !Array.isArray(data.analyses)||!data.analyses.every(a=>a&&strings([a.id,a.version])&&Array.isArray(a.items)&&
       a.items.every(i=>i&&strings([i.kind,i.reason,i.limit,i.hypothesis,i.experiment])&&sources(i.sources))))
    throw Error("研究动态文件格式异常，已保留原文件。");
  return data;
}
export const encodeFeed=data=>"# 研究动态\n\n~~~json\n"+JSON.stringify(data,null,2)+"\n~~~\n";

// 同一窗口连续点多次时按顺序写入。每次以读到的内容为写入前提，其他设备的修改由后端拦截。
export async function feedStore(io){
  let raw=await io.read("feed.md"),data=decodeFeed(raw),last=Promise.resolve();
  return {
    get data(){return data;},
    change(edit){
      const run=async()=>{
        const next=structuredClone(data);
        edit(next);
        const text=encodeFeed(next);
        if(text===raw)return;
        decodeFeed(text);
        await io.write("feed.md",raw,text);
        data=next;raw=text;
      };
      last=last.then(run,run);
      return last;
    }
  };
}
export function actionState(event,data,now=Date.now()){
  const action=data.actions[event.key];
  if(action?.state==="ignored")return "ignored";
  if(action?.state==="snoozed"&&action.until>now)return "snoozed";
  if(action?.state==="read")return "read";
  if(event.topics.some(id=>data.muted.includes(id)))return "muted";
  return "new";
}

export function eventsFor({docs,rules},data){
  const events=[],byId=new Map(docs.map(n=>[n.id,n]));
  const seen=new Set();
  function add(kind,n,detail,extra={},stamp=""){
    const key=[kind,n.id,n.version,stamp].join(":");
    if(seen.has(key))return;
    seen.add(key);
    events.push({kind,key,n,topics:n.topicIds,detail,time:+n.date||0,...extra});
  }
  for(const a of data.analyses){
    const n=byId.get(a.id);
    if(!n)continue;
    const items=a.items.filter(i=>i.sources.every(s=>s.quote.trim()&&byId.get(s.id)?.version===s.version&&byId.get(s.id).body.includes(s.quote)));
    if(a.version===n.version&&items.length){
      add("AI 推断",n,"请先核对原文，再决定是否加入假设。",{items,time:a.created});
    }
    if(n.version!==a.version||items.length!==a.items.length)
      add("证据待复核",n,"分析引用的原文已更改或移出。请重新核对。");
  }
  for(const c of [...(rules.claims||[]),...data.hypotheses]){
    const stale=[...c.sources,...(c.evidence||[]).map(i=>i.source).filter(Boolean)].filter(s=>s.version!==byId.get(s.id)?.version);
    if(!stale.length)continue;
    const first=c.sources.map(s=>byId.get(s.id)).find(Boolean);
    if(first)add("证据待复核",first,"引用已变化，请核对「"+c.text+"」。",{},stale.map(s=>s.id+":"+byId.get(s.id)?.version).join(","));
  }
  for(const h of data.hypotheses){
    const match=rediscover(h,docs);
    if(match)add("重访旧想法",match,"「"+h.text+"」因「"+(h.result||"暂未验证")+"」搁置。新资料提到重启条件「"+h.restart+"」，请检查能否继续。",{h},h.id);
    const doc=byId.get(h.doc);
    if(!doc)continue;
    for(const e of h.evidence||[])if(e.url&&e.kind==="待判断"||e.kind==="反对")
      add(e.kind==="反对"?"假设出现反证":"联网资料待核对",doc,h.text+" · "+e.title,{h,time:e.updated},h.id+":"+e.id);
  }
  for(const n of docs){
    if(!n.hints?.length)continue;
    const names=rules.topics.filter(t=>n.hints.some(h=>h.id===t.id)).map(t=>t.title);
    add("待确认课题",n,names.join("、")+" · "+n.hints[0].reason,{topics:n.hints.map(h=>h.id)},n.hints.map(h=>h.id).join(","));
  }
  // 列表每次刷新都更新角标，只在近期材料内做有限的两两比较。全部证据仍可从单篇研究线索打开。
  const recent=docs.filter(n=>n.topicIds.length).sort((a,b)=>(+b.date||0)-(+a.date||0)).slice(0,160);
  for(const n of recent.slice(0,12)){
    for(const row of related(n,recent,rules.topics)){
      if(!row.cross||!row.quote)continue;
      const other=row.note;
      const stamp=[n.id+":"+n.version,other.id+":"+other.version].sort().join(",");
      if(seen.has(stamp))continue;
      seen.add(stamp);
      add("跨课题启发",n,row.reason,{row,topics:[...n.topicIds,...other.topicIds]},stamp);
    }
  }
  return events.sort((a,b)=>b.time-a.time);
}

export function candidateRows(n,{docs,rules},cross){
  const other=docs.filter(doc=>doc.topicIds.some(id=>n.topicIds.includes(id))||
    (cross&&n.topicIds.length&&doc.topicIds.length&&![...doc.topicIds,...n.topicIds].some(id=>rules.topics.some(t=>t.id===id&&t.cross===false))));
  return related(n,other,rules.topics).filter(r=>r.quote).slice(0,2);
}

// 本机队列只记录标识、授权和版本摘要，不保存原文、模型响应或密钥。中断中不自动重发可能计费的请求。
export const jobKey="magpieclip.job.";
export function loadJobs(storage,identity){
  const jobs=[];
  for(let index=0;index<storage.length;index++){
    const key=storage.key(index);
    if(!key?.startsWith(jobKey))continue;
    try{
      const item=JSON.parse(storage.getItem(key));
      if(item.identity===identity&&jobKey+item.id===key&&item.id)jobs.push(item);
    }catch{/* 不因一条无法读取的记录停掉其他任务 */}
  }
  return jobs.sort((a,b)=>a.created-b.created);
}

export function nextJob(job,permissions,service){
  if(job.organize&&permissions.organize)return "organize";
  if(job.research&&permissions.research&&!service)return "research";
  return "";
}
