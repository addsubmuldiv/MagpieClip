// 只在展示时折叠副本。每个位置保留自己的文档 ID、原始版本和写入校验。
const relative=name=>name.slice(name.indexOf(":")+1);
const stable=value=>JSON.stringify(value,(_,item)=>item&&typeof item==="object"&&!Array.isArray(item)
  ?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);

export function replicaPair(roots){
  if(roots.length!==2||roots.some(r=>!r.shared||r.conflict||r.error||!r.data))return;
  const [first,second]=roots;
  const byPath=new Map(first.data.docs.map(n=>[relative(n.name),n]));
  const aliases=new Map();
  for(const n of second.data.docs){
    const peer=byPath.get(relative(n.name));
    if(peer&&peer.version&&peer.version===n.version)aliases.set(n.id,peer.id);
  }
  // 无法确认对应关系的文档不能仅凭相同 ID 折叠，尤其是两台设备都离线编辑后。
  const present=new Set(roots.flatMap(r=>r.data.docs.map(n=>n.id)));
  const doc=id=>aliases.get(id)??(present.has(id)?["unmatched",id]:id);
  const topic=t=>({...t,includeIds:t.includeIds?.map(doc),skipIds:t.skipIds?.map(doc)});
  const source=s=>({...s,id:doc(s.id)});
  const hypothesis=h=>({...h,doc:doc(h.doc),sources:h.sources.map(source),
    evidence:h.evidence?.map(e=>e.source?{...e,source:source(e.source)}:e)});
  const sameDocs=aliases.size===byPath.size&&aliases.size===second.data.docs.length;
  const sameRules=()=>{
    if(!sameDocs)return false;
    const rules=second.data.rules,next={...rules,topics:rules.topics.map(topic),
      claims:rules.claims?.map(c=>({...c,sources:c.sources.map(source)}))};
    for(const key of ["assign","classified","dismissed","rejected"])if(rules[key]){
      next[key]=Object.fromEntries(Object.entries(rules[key]).map(([id,v])=>
        [aliases.get(id)??id,key==="dismissed"?v.map(doc):v]));
    }
    return stable(first.data.rules)===stable(next);
  };
  return {first,second,doc,topic,source,hypothesis,sameRules};
}

export function visibleTopics(roots,items){
  const pair=replicaPair(roots);
  if(!pair)return items;
  const peers=new Map(items.filter(i=>i.r===pair.first).map(i=>[i.t.id,i]));
  return items.filter(item=>{
    if(item.r===pair.first)return true;
    const peer=peers.get(item.t.id);
    if(!peer||stable(peer.t)!==stable(pair.topic(item.t)))return true;
    const members=new Set(peer.rows.map(n=>n.id));
    if(members.size!==item.rows.length||item.rows.some(n=>!members.has(pair.doc(n.id))))return true;
    peer.title=peer.t.title;
    peer.names.push(...item.names);
    return false;
  });
}

export function visibleFeed(roots){
  const pair=replicaPair(roots),events=[],hypotheses=[];
  const knownEvents=new Set(),knownHypotheses=new Set();
  for(const r of roots){
    if(!r.feed)continue;
    const mirror=r===pair?.second;
    for(const event of r.events){
      if(pair){
        const {kind,n,detail,topics,h,row,items,key}=event;
        const id=n=>mirror?pair.doc(n.id):n.id;
        const payload=mirror&&items?items.map(i=>({...i,sources:i.sources.map(pair.source)})):items;
        // 同一假设可能有多条证据产生相同提示，保留证据 ID 以便分别处理。
        const stamp=h?key.split(":").slice(3):undefined;
        const sig=stable([kind,id(n),detail,topics,stamp,row&&id(row.note),payload]);
        if(mirror&&knownEvents.has(sig))continue;
        knownEvents.add(sig);
      }
      events.push({r,event});
    }
    for(const h of r.activeHypotheses){
      if(pair){
        const sig=stable(mirror?pair.hypothesis(h):h);
        if(mirror&&knownHypotheses.has(sig))continue;
        knownHypotheses.add(sig);
      }
      hypotheses.push({r,h});
    }
  }
  return {events,hypotheses};
}
