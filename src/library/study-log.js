import {key} from "./notes.js";
import {mergeTopics} from "./research-engine.js";
import {experimentRecords,reportStatus} from "./research-report.js";

export function linkedHypotheses(r){
  if(!r.feed)return [];
  const ids=new Set(r.data.rules.topics.map(t=>t.id));
  const docs=new Map(r.data.docs.map(n=>[n.id,n]));
  return r.feed.data.hypotheses.map(h=>{
    const former=h.topics.filter(id=>ids.has(id));
    if(h.topics.length&&former.length===h.topics.length)return h;
    const inherited=docs.get(h.doc)?.topicIds||[];
    return {...h,topics:[...new Set([...former,...inherited])]};
  });
}

export function recordDecision(original,next,at=Date.now()){
  const fields=["text","status","scope","criteria","reason","experiment","result","restart","silenced"];
  const previous=Object.fromEntries(fields.map(k=>[k,original?.[k]]).filter(([,v])=>v!==undefined));
  const changed=fields.some(k=>next[k]!==original?.[k]);
  const decision={status:next.status,comment:next.result||next.reason,at,previous};
  return {...next,updated:at,history:changed?[...(original?.history||[]),decision]:original?.history||[]};
}

// 仅当出现新材料且包含用户指定的重启条件时才提醒。不根据“可能支持”来修改假设结论。
export function rediscover(h,docs){
  if(h.status!=="已搁置"||h.silenced||!h.restart)return;
  const keywords=key(h.restart).split(/[，,、\n]/).map(s=>s.trim()).filter(Boolean);
  if(!keywords.length)return;
  const sourceIds=new Set(h.sources.map(s=>s.id));
  let latest;
  for(const n of docs){
    if(sourceIds.has(n.id)||!n.topicIds.some(id=>h.topics.includes(id)))continue;
    const time=+n.date;
    if(!(time>h.updated)||latest&&time<=+latest.date)continue;
    const text=key(n.title+"\n"+n.body);
    if(keywords.some(k=>text.includes(k)))latest=n;
  }
  return latest;
}

export function inspectLibrary({docs,rules},data){
  const result=[];
  const byId=new Map(docs.map(n=>[n.id,n]));
  const topics=new Map(rules.topics.map(t=>[t.id,t]));
  const conflicts=new Map();
  const issue=(title,text,doc,repair)=>result.push({title,text,doc,repair});
  for(const c of rules.claims||[]){
    if(c.report){
      const stale=reportStatus(c,docs,experimentRecords(data.hypotheses,c.report.topic));
      if(stale.length)issue("研究报告待复核",c.report.title+" · "+stale.join("；"),byId.get(c.sources[0]?.id));
      continue;
    }
    for(const s of c.sources){
      const n=byId.get(s.id);
      if(!n||s.version!==n.version){
        const safe=!c.report&&n&&s.quote.trim()&&n.body.includes(s.quote);
        issue(n?"观点引用版本过旧":"观点来源已移出",c.text,n,safe?{type:"quote",id:c.id,doc:n.id,quote:s.quote}:null);
      }
      const stance=c.kind.split(" · ").at(-1);
      if(stance==="支持"||stance==="反驳"){
        const kinds=conflicts.get(s.id)||new Set();
        kinds.add(stance);conflicts.set(s.id,kinds);
      }
    }
  }
  for(const [id,kinds] of conflicts)if(kinds.size>1){
    const n=byId.get(id);
    issue("同一来源存在相反判断","同时收录了支持和反驳观点，请比较具体条件。",n);
  }
  for(const h of data.hypotheses){
    const reasons=h.evidence||[],doc=byId.get(h.doc);
    if(reasons.some(e=>e.kind==="支持")&&reasons.some(e=>e.kind==="反对"))
      issue("假设有正反两方面证据",h.text,doc);
    for(const s of [...h.sources,...reasons.map(e=>e.source).filter(Boolean)])
      if(s.version!==byId.get(s.id)?.version)issue("假设引用需要复核",h.text,byId.get(s.id)||doc);
  }
  for(const a of data.analyses){
    if(a.version!==byId.get(a.id)?.version||a.items.some(i=>i.sources.some(s=>byId.get(s.id)?.version!==s.version)))
      issue("AI 分析引用过旧","请打开原文重新分析，核对发生变化的引用。",byId.get(a.id));
  }
  const titles=new Map();
  for(const t of topics.values()){
    const normalized=key(t.title).replace(/[\s\p{P}]/gu,"");
    if(!normalized)continue;
    const other=titles.get(normalized);
    if(other)issue("课题名称相近",other.title+" / "+t.title,null,{type:"merge",ids:[other.id,t.id]});
    else titles.set(normalized,t);
  }
  for(const n of docs){
    if(n.magpieDocument&&!n.sourceId)issue("配图关联需核对","同一位置中没有找到对应文档。",n);
    if(!n.topicIds.length&&!n.sourceId)issue("未归入课题",n.title,n,topics.size?{type:"assign",doc:n.id}:null);
  }
  return result;
}

// 预览与确认共用一次计算。输入已变化时由 saveRules 版本校验阻止覆盖。
export function repairRules({docs,rules},repair){
  const next=structuredClone(rules);
  if(repair.type==="merge"){
    const first=rules.topics.find(t=>t.id===repair.ids[0]);
    mergeTopics(next,repair.ids,{title:first.title},docs);
  }else if(repair.type==="assign"){
    if(!rules.topics.some(t=>t.id===repair.topic))throw Error("请选择课题。");
    next.assign[repair.doc]=[repair.topic];
  }else{
    const claim=next.claims.find(c=>c.id===repair.id),doc=docs.find(n=>n.id===repair.doc);
    if(!claim||claim.report||!doc?.body.includes(repair.quote))throw Error("引文已变化，请重新核对。");
    for(const s of claim.sources)if(s.id===doc.id&&s.quote===repair.quote)s.version=doc.version;
  }
  return next;
}
