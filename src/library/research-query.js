// 研究问答的范围、选材、追问和发送预览。只接收单一存储位置的快照，不访问窗口和磁盘。
import {sourceGroups,evidence} from "./research-engine.js";
import {citationRanker,sortCitations} from "../semantic/citations.js";

export function scopeDocuments(key,{docs,rules},scope){
  const known=new Map(rules.topics.map(t=>[t.id,t]));
  const open=id=>known.has(id)&&known.get(id).cross!==false;
  const matches=scope.mode==="results"?new Map(scope.results.map(n=>[n.name,n.version])):null;
  return sourceGroups(docs.filter(n=>{
    if(!n.name.startsWith(key+":")||n.trash||n.sourceId||n.magpieDocument||!n.body.trim()||
      n.raw?.trimStart().startsWith("<!-- magpieclip:research-report -->"))return false;
    if(scope.mode==="current")return known.has(scope.topic)&&n.topicIds.includes(scope.topic);
    if(!n.topicIds.every(open))return false;
    if(matches)return matches.has(n.name)&&matches.get(n.name)===n.version;
    return scope.mode==="all"||scope.mode==="selected"&&n.topicIds.some(id=>scope.ids.includes(id));
  }));
}

// 冻结当时看到的结果，不带正文。重载后只取仍在原位置、版本未变并且允许跨课题的资料。
export function resultScopes(notes){
  const groups=new Map();
  for(const {name,version,trash} of notes){
    const key=name.split(":")[0];
    if(trash||!version||!["local","nas"].includes(key))continue;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push({name,version});
  }
  return groups;
}

export function canResume(root,selection,refs,turns=[]){
  if(!root?.data||root.busy||root.error)return false;
  const docs=scopeDocuments(root.key,root.data,selection);
  // 上下文也可能包含不再允许发送的资料，即使最新一轮没有直接引用它。
  return validReferences(docs,refs)&&turns.every(turn=>validReferences(docs,turn.sources));
}

export function citationRows(docs,question,hits){
  const allowed=new Map(sourceGroups(docs).map(n=>[n.name,n]));
  if(!hits){
    const rank=citationRanker(question);
    hits=[];
    for(const note of allowed.values()){
      const iterator=rank(note);
      let result=iterator.next();
      while(!result.done)result=iterator.next();
      hits.push(...result.value);
    }
    sortCitations(hits);
  }
  return hits.flatMap(hit=>{
    const note=allowed.get(hit.name);
    return note&&note.version===hit.version&&hit.quote&&note.body.includes(hit.quote)?
      [{...hit,note}]:[];
  });
}
export function defaultCitations(rows,previous=[]){
  const result=new Set(),used=new Set(),seen=new Set();
  const matches=rows.filter(row=>row.score>0);
  const limit=Math.min(10,4+Math.ceil(Math.sqrt(matches.length)));
  let remaining=3000;
  function add(row){
    if(!row||result.size>=limit||row.quote.length>remaining)return;
    const text=row.quote.normalize("NFKC").toLowerCase().trim();
    if(seen.has(text))return;
    seen.add(text);used.add(row.note.id);result.add(row);remaining-=row.quote.length;
  }
  // 追问先保留最近一次引用，留出名额让新资料和不同方向的原文进入候选。
  for(const ref of previous.slice(0,3)){
    add(rows.find(r=>r.note.id===ref.id&&r.note.version===ref.version&&r.quote===ref.quote));
  }
  add(matches[0]);
  for(const kind of ["反例或限制","观察结果"])add(matches.find(r=>r.kind===kind));
  for(const row of matches)if(!used.has(row.note.id))add(row);
  for(const row of matches)add(row);
  return result;
}
export function questionSuggestions(topic,docs,insights){
  const byName=new Map(docs.map(n=>[n.name,n]));
  const linked=[];
  for(const n of docs){
    for(const link of insights?.get(n.name)?.links||[]){
      const other=byName.get(link.name);
      if(other&&other.version===link.version&&link.quote&&link.sourceQuote&&
          n.body.includes(link.sourceQuote)&&other.body.includes(link.quote))linked.push({n,other,link});
    }
  }
  const match=linked.find(row=>row.link.kind==="可能冲突")||linked[0];
  const first=match?.n||docs.find(n=>evidence(n));
  if(!first)return [];
  const name=(topic?.title||first.title||evidence(first)||"现有资料").slice(0,26);
  const refs=[{id:first.id,version:first.version,quote:match?.link.sourceQuote||evidence(first)}];
  if(match)refs.push({id:match.other.id,version:match.other.version,quote:match.link.quote});
  return [
    "关于"+name+"，最有力的证据是什么？",
    match?"「"+first.title.slice(0,24)+"」和「"+match.other.title.slice(0,24)+"」的结论是否矛盾？":"关于"+name+"，有哪些反例和适用限制？",
    "关于"+name+"，还缺少哪些验证？"
  ].map(text=>({text,refs}));
}

export function questionRows(question,refs,turns){
  const rows=[{title:"用户问题",text:question}];
  for(const {title,text} of turns.slice(-2)){
    rows.push({title:"此前提问",text:title},{title:"此前回答，仅供理解追问，不作为证据",text:text.replace(/\[\d+\]/g,"").slice(0,1200)});
  }
  // 想法只在这次回答里作为未核实的背景，不参与检索、编号、记忆或工具规划。
  const included=new Set();
  for(const {note,quote,includeThought} of refs){
    if(includeThought!==true||!note.thought?.trim()||included.has(note.id)||!note.body.includes(quote))continue;
    included.add(note.id);
    rows.push({title:"我的想法，仅作背景，不作为证据 · "+note.title.slice(0,80),text:note.thought.slice(0,400)});
  }
  return rows.concat(refs.map(({note,quote},i)=>({title:"["+(i+1)+"] "+note.title.slice(0,160),text:quote})));
}

export function validReferences(docs,refs){
  return refs.length>0&&refs.every(ref=>docs.some(n=>n.id===ref.id&&n.version===ref.version&&ref.quote&&n.body.includes(ref.quote)));
}
