// 进展报告依据当前库的快照生成。外部检索片段和迁移建议不能充当用户确认的结论。
import {allowedUrl} from "./online-engine.js";
import {evidence,independentSources} from "./research-engine.js";
import {relationDraft} from "./feed-hypotheses.js";
import {experimentRecords,reportFromSnapshot} from "./research-report.js";

const day=86400000;
const single=s=>String(s??"").replace(/\s+/g," ").trim();
export function priorWork(online,topicIds){
  const works=new Map();
  for(const run of Array.isArray(online)?online:[]){
    if(!run||!topicIds.includes(run.topic)||!Array.isArray(run.rows))continue;
    for(const row of run.rows){
      const url=allowedUrl(row?.url);
      if(!url||typeof row.title!=="string"||!single(row.title))continue;
      const time=Number(run.time)||0;
      if(!works.has(url)||works.get(url).time<time)works.set(url,{...row,url,time,excerpt:single(row.excerpt).slice(0,800)});
    }
  }
  return [...works.values()].sort((a,b)=>b.time-a.time);
}

// 将来自不同课题的同类观察放在一起，保留冲突和可证伪条件。只用索引已找出的联系。
export function verificationPlans({docs,rules},topic,insights,inside=()=>true){
  if(!insights||topic.cross===false)return [];
  const topics=new Map(rules.topics.map(t=>[t.id,t]));
  const notes=new Map(docs.map(n=>[n.id,n]));
  const groups=new Map();
  for(const n of docs){
    if(!n.topicIds.includes(topic.id))continue;
    for(const row of insights.get(n.name)?.links||[]){
      const other=row.note;
      if(!row.cross||!other||notes.get(other.id)!==other||!independentSources(n,other)||
         (!inside(+n.date)&&!inside(+other.date))||n.name.split(":")[0]!==other.name.split(":")[0]||
         !other.topicIds.length||other.topicIds.some(id=>n.topicIds.includes(id))||
         [...n.topicIds,...other.topicIds].some(id=>!topics.has(id)||topics.get(id).cross===false)||
         rules.dismissed?.[n.id]?.includes(other.id)||rules.dismissed?.[other.id]?.includes(n.id)||
         !row.sourceQuote||!row.quote||!n.body.includes(row.sourceQuote)||!other.body.includes(row.quote))continue;
      const conflict=row.kind==="可能冲突";
      if(!row.mechanism&&!conflict&&row.kind!=="互补线索")continue;
      const key=JSON.stringify([n.id,conflict,row.mechanism||other.id]);
      if(!groups.has(key))groups.set(key,{n,conflict,links:[],destinations:new Set()});
      const plan=groups.get(key);
      if(plan.links.some(x=>!independentSources(x.note,other)))continue;
      for(const id of other.topicIds)plan.destinations.add(topics.get(id).title);
      plan.links.push(row);
    }
  }
  return [...groups.values()].sort((a,b)=>Number(b.conflict)-Number(a.conflict)||
    b.destinations.size-a.destinations.size||+b.n.date-+a.n.date).slice(0,3).map(plan=>{
    const first=plan.links[0],draft=relationDraft(plan.n,first,[]);
    const steps=[first.prompt||"先核对各组的输入、基线和评价指标。",
      ...[...plan.destinations].map(title=>"在「"+title+"」中单独复现，保留不符合预期的结果。"),
      "判断标准　"+draft.criteria];
    const citations=new Map();
    for(const link of plan.links){
      for(const [note,quote] of [[plan.n,link.sourceQuote],[link.note,link.quote]]){
        citations.set(JSON.stringify([note.id,quote]),{id:note.id,version:note.version,quote});
      }
    }
    return {...plan,question:draft.text,steps,citations:[...citations.values()]};
  });
}

export function digestModel({docs,rules},topic,hypotheses,online,insights,days,id,now=Date.now()){
  const inside=time=>!days||time>=now-days*day&&time<=now;
  const byId=new Map(docs.map(n=>[n.id,n]));
  const members=docs.filter(n=>n.topicIds.includes(topic.id)&&!n.sourceId&&inside(+n.date))
    .sort((a,b)=>(+b.date||0)-(+a.date||0));
  const work=priorWork(online,[topic.id]).filter(w=>inside(w.time));
  const plans=verificationPlans({docs,rules},topic,insights,inside);
  const entries=[],refs=[],numbers=new Map(),issues=[],runs=[];
  const allRuns=experimentRecords(hypotheses,topic.id);
  const runById=new Map(allRuns.map(x=>[JSON.stringify([x.hypothesis,x.id]),x]));
  const blocked=new Set(rules.topics.filter(t=>t.cross===false).map(t=>t.id));
  const allowed=n=>n&&(n.topicIds.includes(topic.id)||!blocked.has(topic.id)&&!n.topicIds.some(t=>blocked.has(t)));
  function valid(s){
    const n=byId.get(s.id);
    return allowed(n)&&s.version===n.version&&s.quote&&n.body.includes(s.quote);
  }
  function add(heading,text,sources){
    const indices=sources.map(({id,version,quote})=>{
      const key=JSON.stringify([id,version,quote]);
      if(!numbers.has(key))numbers.set(key,refs.push({id,version,quote,title:byId.get(id).title}));
      return numbers.get(key);
    });
    entries.push({heading,text:single(text),refs:[...new Set(indices)]});
  }
  const studies=hypotheses.filter(h=>h.topics.includes(topic.id)&&
    [h.updated,...(h.evidence||[]).map(e=>e.updated),...(h.experiments||[]).map(x=>x.at),
      ...(h.history||[]).map(x=>x.at)].some(inside));
  for(const h of studies){
    if(!h.sources.every(valid)){
      issues.push("有一条假设的来源已变化或不在可引用范围内，未写入报告。");continue;
    }
    const result=h.status==="已记录结果"?"结论":h.status==="已搁置"?"已搁置":"待验证";
    add(result,[h.text,h.scope&&"适用范围　"+h.scope,h.criteria&&"判断标准　"+h.criteria,
      h.status!=="待验证"&&h.result,h.status==="待验证"&&h.experiment&&"下一步　"+h.experiment].filter(Boolean).join(" · "),h.sources);
    for(const e of h.evidence||[]){
      if(e.source&&valid(e.source))add(e.kind+"证据",e.title,[e.source]);
      else if(!e.source&&allowedUrl(e.url))add("公开资料 · "+e.kind,e.title+" "+allowedUrl(e.url),[]);
      else issues.push("有一条证据需要重新核对，未写入报告。");
    }
    const experiments=(h.experiments||[]).filter(x=>inside(x.at));
    for(const x of experiments){
      const record=runById.get(JSON.stringify([h.id,x.id]));
      if(!record||typeof x.id!=="string"){issues.push("一条实验缺少标识，未写入报告。");continue;}
      runs.push(record);
      add(x.comparable?"实验":"实验 · 不可比较",[x.title,x.result||"尚无结果",x.reason].filter(Boolean).join(" · "),h.sources);
    }
  }
  for(const n of members){
    const quote=evidence(n,topic.terms);
    if(quote&&n.body.includes(quote))add("资料",n.title+" · "+quote,[{id:n.id,version:n.version,quote}]);
  }
  for(const item of work)add("已有工作 · 待核对",[item.title,item.author,item.date,item.url].filter(Boolean).join(" · "),[]);
  for(const plan of plans){
    add("跨课题建议 · 待验证",[plan.question,...plan.steps].join(" "),plan.citations);
  }
  const title=topic.title+" · "+(days?"近 "+days+" 天":"全部记录");
  const kind="研究进展 · "+title;
  const history=(rules.claims||[]).filter(c=>c.report?.topic===topic.id&&c.kind.startsWith("研究进展 · ")&&
    c.kind.endsWith(days?" · 近 "+days+" 天":" · 全部记录"));
  const last=history.at(-1);
  const claim=refs.length?reportFromSnapshot(topic,title,entries,refs,runs,id):null;
  if(claim){
    claim.kind=kind;
    claim.report.at=new Date(now).toISOString();
  }
  return {members,work,plans,studies,issues,claim,history,allRuns,last};
}

// 对照引文的内容和版本，而非易随段落顺序改变的编号。
export function digestDiff(before,after){
  const paragraphs=claim=>new Map((claim?.text.split("\n\n")||[]).map(line=>{
    const key=line.replace(/(?:\[\d+\])+$/,suffix=>suffix.replace(/\[(\d+)\]/g,(_,i)=>
      JSON.stringify(claim.sources[Number(i)-1]||i)));
    return [key,line];
  }));
  const left=paragraphs(before),right=paragraphs(after);
  const diff=(a,b)=>[...a].filter(([k])=>!b.has(k)).map(([,s])=>s);
  const added=diff(right,left),removed=diff(left,right);
  const runsChanged=JSON.stringify(before?.report.experiments||[])!==JSON.stringify(after?.report.experiments||[]);
  return {added,removed,runsChanged,changed:!!(added.length||removed.length||runsChanged)};
}
