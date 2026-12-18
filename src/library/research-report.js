import {evidence,related,sourceGroups} from "./research-engine.js";

// 数字引文由本机展开为不可变的原文片段与版本，模型不能自行生成来源。
export const sections=["研究问题","方法与条件","已有工作","证据与判断","相反证据","实验","局限与未知","下一步"];
export function citationRows(docs,question){
  const terms=new Set(question.toLowerCase().match(/[a-z0-9]{2,}|[\p{Script=Han}]{2,}/gu)||[]);
  for(const term of [...terms])if(/\p{Script=Han}/u.test(term)){
    for(let i=0;i<term.length-1;i++)terms.add(term.slice(i,i+2));
  }
  const scored=sourceGroups(docs).map(note=>{
    const quote=evidence(note,[...terms]),s=quote.toLowerCase();
    return {note,quote,score:[...terms].filter(term=>s.includes(term)).length};
  }).filter(row=>row.quote);
  return scored.sort((a,b)=>b.score-a.score);
}
export function parseReport(raw,count){
  const rows=JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?|\x60{3}$/gi,""));
  if(!Array.isArray(rows)||!rows.length||rows.length>sections.length)throw Error("报告格式无效");
  const used=new Set();
  return rows.map(({heading,text,refs})=>{
    if(!sections.includes(heading)||used.has(heading)||typeof text!=="string"||!text.trim()||
       text.length>1500||!Array.isArray(refs)||!refs.length||new Set(refs).size!==refs.length||
       refs.some(i=>!Number.isInteger(i)||i<1||i>count))throw Error("请核对报告中的引文");
    used.add(heading);
    return {heading,text:text.trim(),refs};
  });
}

export function makeReport(topic,title,items,refs,experiments,id){
  const sources=[],numbers=new Map();
  const lines=items.map(({heading,text,refs:indices})=>{
    const ids=indices.map(i=>{
      if(!numbers.has(i)){
        const {note,quote}=refs[i-1];
        if(!quote||!note.body.includes(quote))throw Error("引用内容与原文不符");
        numbers.set(i,sources.push({id:note.id,version:note.version,quote,title:note.title}));
      }
      return "["+numbers.get(i)+"]";
    });
    return heading+"　"+text+" "+ids.join("");
  });
  const at=new Date().toISOString();
  return {id,kind:"研究报告 · "+title,text:lines.join("\n\n"),sources,
    report:{topic:topic.id,title,at,experiments}};
}
export function experimentRecords(hypotheses,topicId){
  return hypotheses.filter(h=>h.topics.includes(topicId)).flatMap(h=>(h.experiments||[]).map(e=>({
    id:e.id,hypothesis:h.id,title:e.title,text:[h.text,e.title,"基线 "+e.baseline,"环境 "+e.env,
      "输入 "+e.input,"控制变量 "+e.variables,"指标 "+e.metrics,"结果 "+e.result,
      e.comparable?"可比较":"不可直接比较",e.reason,e.link].filter(Boolean).join("\n")
  })));
}
export function reportStatus(claim,docs,experiments){
  const stale=[];
  claim.sources.forEach(({id,version,quote},i)=>{
    const note=docs.find(n=>n.id===id);
    if(note?.version!==version||!note.body.includes(quote))stale.push("引用 ["+(i+1)+"] 已变化或移出");
  });
  for(const old of claim.report.experiments){
    if(!experiments.some(e=>e.id===old.id&&e.hypothesis===old.hypothesis&&e.text===old.text))stale.push("实验「"+old.title+"」已变化或移出");
  }
  return stale;
}
// 用户内容统一缩进为 Markdown 代码块，避免来源或模型生成的嵌入内容触发远程加载。
export function reportMarkdown(claim,stale=[]){
  const code=s=>s.split(/\r?\n/).map(line=>"    "+line).join("\n");
  return ["<!-- magpieclip:research-report -->","# MagpieClip 研究报告",code(claim.report.title),claim.report.at,
    ...stale.map(s=>code("待复核 · "+s)),"## 分析与判断",code(claim.text),
    ...claim.report.experiments.flatMap((e,i)=>["## 实验 "+(i+1),code(e.text)]),"## 原文与版本",
    ...claim.sources.map((s,i)=>code("["+(i+1)+"] "+s.title+"\n"+s.id+" · "+s.version+"\n"+s.quote))].join("\n\n")+"\n";
}

export function graphRows(topic,docs,claims,hypotheses,topics=[]){
  const rows=[];
  for(const n of docs){
    if(n.topicIds.includes(topic.id)){
      rows.push({kind:n.sourceId?"配图":"原文",title:n.title,refs:[{id:n.id,version:n.version,quote:evidence(n)}]});
      for(const t of n.topicIds)if(t!==topic.id)rows.push({kind:"共同引用",topic:t,title:n.title,
        refs:[{id:n.id,version:n.version,quote:evidence(n)}]});
    }else if(n.hints?.some(h=>h.id===topic.id)){
      rows.push({kind:"待确认",title:n.title,refs:[{id:n.id,version:n.version,quote:evidence(n)}]});
    }
  }
  const ids=new Set(docs.filter(n=>n.topicIds.includes(topic.id)).map(n=>n.id));
  // 只为近期的少量资料补充可核对的跨课题线索。候选与已收录的人工关系分别展示。
  if(topic.cross!==false&&topics.length>1){
    const recent=docs.filter(n=>!n.sourceId&&n.topicIds.length).sort((a,b)=>(+b.date||0)-(+a.date||0)).slice(0,160);
    const seen=new Set();
    for(const note of recent.filter(n=>ids.has(n.id)).slice(0,12)){
      const candidate=related(note,recent,topics).find(row=>row.cross);
      if(!candidate||seen.has(candidate.note.id))continue;
      const other=topics.find(t=>candidate.note.topicIds.includes(t.id));
      if(!other)continue;
      seen.add(candidate.note.id);
      rows.push({kind:"待确认",topic:other.id,title:"借鉴「"+other.title+"」中的思路？",
        text:candidate.reason+"。"+candidate.prompt,refs:[{id:note.id,version:note.version,quote:evidence(note)},
          {id:candidate.note.id,version:candidate.note.version,quote:candidate.quote}]});
    }
  }
  for(const claim of claims){
    if(claim.report?claim.report.topic===topic.id:claim.sources.some(s=>ids.has(s.id))){
      const relation=claim.kind.split(" · ").at(-1);
      rows.push({kind:claim.report?"报告":["支持","反驳","借鉴"].includes(relation)?relation:"引用",title:claim.kind,
        text:claim.text,refs:claim.sources});
    }
  }
  for(const h of hypotheses.filter(h=>h.topics.includes(topic.id))){
    rows.push({kind:"假设",title:h.text,text:[h.status,h.reason,h.result].filter(Boolean).join("\n"),refs:h.sources});
    for(const e of h.evidence||[])rows.push({kind:e.kind,title:e.title,text:[h.text,e.excerpt,e.url].filter(Boolean).join("\n"),
      refs:e.source?[e.source]:[]});
    for(const e of h.experiments||[])rows.push({kind:"实验",title:e.title,text:[h.text,e.env,e.metrics,e.result,e.reason].filter(Boolean).join("\n"),refs:h.sources});
  }
  return rows;
}
