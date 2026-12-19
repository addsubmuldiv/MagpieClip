import {eligibleTopics,independentSources} from "./research-engine.js";

// 后台索引仅提供线索。按当前库、版本和研究规则复核，不把建议写入 Wiki、
// 自动归类缓存或 AI 请求。旧资料与新资料经过同一条路径。
export function prepareInsights({docs,rules},lookup){
  const notes=new Map(docs.map(n=>[n.name,n]));
  const topics=new Map(rules.topics.map(t=>[t.id,t]));
  const result=new Map();
  for(const n of docs){
    if(n.trash||n.sourceId||n.magpieDocument||!n.body.trim())continue;
    const data=lookup(n.name,n.version);
    if(!data?.links?.length&&!data?.hints?.length)continue;
    const links=[];
    for(const link of data.links||[]){
      const note=notes.get(link.name);
      if(!note||note.version!==link.version||!independentSources(n,note)||
        !link.sourceQuote?.trim()||!n.body.includes(link.sourceQuote)||
        !link.quote?.trim()||!note.body.includes(link.quote)||
        links.some(row=>row.note.version===note.version||row.quote===link.quote))continue;
      const same=note.topicIds.some(id=>n.topicIds.includes(id));
      if(!same&&[...n.topicIds,...note.topicIds].some(id=>topics.get(id)?.cross===false))continue;
      const cross=!same&&!!n.topicIds.length&&!!note.topicIds.length;
      if(cross!==link.cross)continue;
      links.push({...link,note});
    }
    const hints=[...(n.hints||[])];
    if(data.hints?.length&&!n.topicIds.length&&!n.reviewed&&!Object.hasOwn(rules.assign||{},n.id)){
      const candidates=data.hints.map(h=>topics.get(h.id)).filter(t=>t&&t.cross!==false);
      const allowed=new Set(eligibleTopics(n,candidates).map(t=>t.id));
      for(const hint of data.hints){
        if(!allowed.has(hint.id)||n.topicIds.includes(hint.id)||hints.some(h=>h.id===hint.id))continue;
        hints.push(hint);
      }
    }
    if(links.length||hints.length>(n.hints?.length||0))result.set(n.name,{links,hints});
  }
  return result;
}

export function combineRelations(links=[],fallback){
  const rows=[...links];
  for(const row of fallback){
    if(!rows.some(r=>r.cross===row.cross||r.note.id===row.note.id||
      r.note.version===row.note.version||r.quote===row.quote))rows.push(row);
  }
  return rows;
}

export function dismissLink(rules,n,other){
  const ignored=rules.dismissed??={};
  for(const [a,b] of [[n,other],[other,n]]){
    const ids=ignored[a.id]??=[];
    if(!ids.includes(b.id))ids.push(b.id);
  }
}
