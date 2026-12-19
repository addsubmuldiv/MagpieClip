// 从现有原文关联和用户确认的记录计算，不在后台调用模型或改写假设。
import {trends} from "../semantic/relations.js";
import {independentSources} from "../semantic/evidence.js";

const day=86400000;
export function progressSignals(docs,hypotheses,insights){
  const signals=[],anchors=new Map(),seen=new Set(),proposed=new Set();
  const byId=new Map(docs.map(n=>[n.id,n]));
  for(const h of hypotheses){
    if(h.status!=="待验证"||h.silenced)continue;
    const used=new Set([...h.sources,...(h.evidence||[]).map(e=>e.source).filter(Boolean)].map(s=>s.id));
    for(const source of h.sources){
      const note=byId.get(source.id);
      if(!note||note.version!==source.version||!source.quote||!note.body.includes(source.quote))continue;
      if(!anchors.has(note.id))anchors.set(note.id,[]);
      anchors.get(note.id).push({h,used});
    }
  }
  for(const doc of docs){
    for(const link of insights?.get(doc.name)?.links||[]){
      const other=link.note;
      if(!(+doc.date>0&&+other?.date>0)||+doc.date===+other.date||!link.sourceQuote||!link.quote||
         byId.get(other.id)!==other||!independentSources(doc,other)||
         doc.name.split(":")[0]!==other.name.split(":")[0])continue;
      const newer=+doc.date>+other.date;
      const n=newer?doc:other,old=newer?other:doc;
      const quote=newer?link.sourceQuote:link.quote,original=newer?link.quote:link.sourceQuote;
      if(!n.body.includes(quote)||!old.body.includes(original))continue;
      const id=n.id+":"+old.id;
      if(seen.has(id))continue;
      seen.add(id);
      let matched=false;
      for(const {h,used} of anchors.get(old.id)||[]){
        if(used.has(n.id)){matched=true;continue;}
        if(!(+n.date>h.updated)||!h.topics.some(t=>n.topicIds.includes(t)))continue;
        const candidate=h.id+":"+n.id;
        if(proposed.has(candidate)){matched=true;continue;}
        const a=trends(h.text),b=trends(quote);
        const metric=[...a.keys()].find(k=>b.has(k));
        const stance=metric?(a.get(metric)===b.get(metric)?"可能支持":"可能反驳"):"补充线索";
        const detail=metric?"「"+metric+"」的变化方向与假设"+(stance==="可能支持"?"一致":"相反")+"，请核对实验条件。":link.reason;
        signals.push({kind:"假设新线索",n,h,old,quote,original,stance,detail,stamp:h.id+":"+old.version});
        matched=true;proposed.add(candidate);
      }
      if(!matched&&+n.date-Number(old.date)>=30*day&&(link.mechanism||link.kind==="可能冲突"||link.kind==="互补线索")){
        const row={...link,note:old,name:old.name,version:old.version,sourceQuote:quote,quote:original};
        signals.push({kind:"重新发现",n,old,quote,original,detail:link.reason,stamp:old.version,row});
      }
    }
  }
  return signals;
}

// 个性化只对同一知识库生效。只记录内容版本和类别，不复制正文、标题或原始文件名。
export function suggestionKey({r,event:e}){
  return JSON.stringify([r.key,e.kind,e.n.version,e.key]);
}
export function rankSignals(events,feedback,limit=3){
  const counts=new Map();
  for(const item of feedback){
    const weight=item.vote==="useful"?1:-1;
    counts.set(item.kind,(counts.get(item.kind)||0)+weight);
  }
  const done=new Set(feedback.map(i=>i.key));
  const weight=({event:e})=>{
    const priority=e.kind==="证据待复核"?8:e.signal?.stance==="可能反驳"||e.kind==="可能冲突"?4:e.h?2:0;
    return priority+Math.max(-3,Math.min(3,counts.get(e.kind)||0));
  };
  const list=events.filter(row=>row.state==="new"&&!done.has(suggestionKey(row)));
  return list.sort((a,b)=>weight(b)-weight(a)||b.event.time-a.event.time).slice(0,limit);
}

export function topicProgress(root,topic){
  const docs=root.data.docs.filter(n=>n.topicIds.includes(topic.id));
  const byId=new Map(docs.map(n=>[n.id,n]));
  const claims=(root.data.rules.claims||[]).filter(c=>c.report?c.report.topic===topic.id:c.sources.some(s=>byId.has(s.id)));
  const hypotheses=(root.activeHypotheses||[]).filter(h=>h.topics.includes(topic.id));
  const updates=docs.map(n=>({at:+n.date,title:n.title,kind:"新增资料",n}));
  for(const h of hypotheses){
    updates.push({at:h.updated,title:h.text,kind:h.status,h});
    for(const e of h.evidence||[])updates.push({at:e.updated,title:e.title,kind:e.kind+"证据",h});
    for(const x of h.experiments||[])updates.push({at:x.at,title:x.title,kind:"实验记录",h});
  }
  for(const claim of claims)if(claim.report)updates.push({at:Date.parse(claim.report.at),title:claim.report.title,kind:"研究报告",claim});
  const recent=updates.filter(row=>row.at>0).sort((a,b)=>b.at-a.at).slice(0,5);
  return {claims,hypotheses,recent};
}
