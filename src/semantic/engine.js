// 纯计算层。只接收文本和研究规则的快照，索引随会话销毁，不写回用户资料。
import {average,cosine} from "./vectors.js";
import {anchors,analyze,mechanismQuotes,segments} from "./relations.js";
import {adjacent,citationRanker,sortCitations} from "./citations.js";

function sample(parts,limit){
  if(parts.length<=limit)return parts;
  return Array.from({length:limit},(_,i)=>parts[Math.round(i*(parts.length-1)/(limit-1))]);
}
function indexNote(note,encode){
  // 搜索同时看单句和相邻上下文。关系图仍用单句，避免把相邻叙述误作关系证据。
  const parts=[],pairs=[];
  let previous;
  for(const part of segments(note.body)){
    parts.push(part.text);
    if(adjacent(note.body,previous,part))pairs.push(note.body.slice(previous.start,part.end));
    previous=part;
  }
  const vectors=texts=>[...new Set(texts)].map(text=>({text,vector:encode(text)})).filter(p=>p.vector);
  const body=vectors(sample(parts,64)),windows=vectors(sample(pairs,16));
  const fields=[note.title,note.tags.join(" "),note.summary,note.thought]
    .filter(Boolean).map(text=>({text:text.slice(0,280),vector:encode(text.slice(0,2048))})).filter(p=>p.vector);
  return {note,body,windows,fields,center:average(body.map(p=>p.vector)),mechanisms:mechanismQuotes(note.body)};
}
function closest(query,parts){
  let score=-Infinity,quote="";
  for(const {text,vector} of parts){
    const s=cosine(query,vector);
    if(s>score){score=s;quote=text;}
  }
  return {score,quote};
}
export function search(index,encode,query){
  const vector=encode(query.slice(0,1024)),hits=[];
  if(!vector)return hits;
  const labels=anchors({body:query});
  for(const {note,body,windows,fields,mechanisms} of index.values()){
    const single=closest(vector,body),pair=closest(vector,windows||[]),extra=closest(vector,fields);
    const primary=pair.score>single.score+0.04?pair:single;
    const match=primary.score>=extra.score-0.04?primary:extra;
    const label=labels.find(k=>mechanisms.has(k));
    if(label&&match.score<0.6)hits.push({name:note.name,version:note.version,score:0.6,quote:mechanisms.get(label)});
    else if(match.score>=0.44)hits.push({name:note.name,version:note.version,...match});
  }
  return hits.sort((a,b)=>b.score-a.score||a.name.localeCompare(b.name));
}

// 大库用多组向量符号位做局部敏感哈希。额外召回表达不同但描述相同机制的资料。
// 每个桶按当前位置取相邻候选，避免所有旧资料只跟最新的几条比较。
function candidates(rows){
  const buckets=new Map(),keys=new Map();
  for(const row of rows){
    const ids=[...row.mechanisms.keys()];
    if(rows.length>256)for(let i=0;i<12;i++){
      let hash=0;
      for(let j=0;j<7;j++)hash=(hash<<1)|Number(row.center[i*7+j]>0);
      ids.push(i+":"+hash);
    }
    keys.set(row,ids.map(id=>{
      if(!buckets.has(id))buckets.set(id,[]);
      const bucket=buckets.get(id);
      return {bucket,pos:bucket.push(row)-1,mechanism:!id.includes(":")};
    }));
  }
  return row=>{
    const options=new Set(rows.length<=256?rows:[]),special=new Set();
    for(const {bucket,pos,mechanism} of keys.get(row)){
      const radius=mechanism?4:12;
      for(let i=Math.max(0,pos-radius);i<=Math.min(bucket.length-1,pos+radius);i++){
        (mechanism?special:options).add(bucket[i]);
      }
    }
    options.delete(row);special.delete(row);
    const sorted=[...options].map(other=>({other,score:cosine(row.center,other.center)}))
      .sort((a,b)=>b.score-a.score);
    for(const {other} of sorted.slice(0,12))special.add(other);
    return special;
  };
}
function neighbor(row,other){
  // 引文和相似度必须来自同一对原文片段，小文档逐对比，大文档先选代表句。
  let score=-Infinity,quote="",sourceQuote="";
  const source=row.body.length*other.body.length<=48?row.body:
    [row.body.reduce((a,b)=>cosine(a.vector,other.center)>cosine(b.vector,other.center)?a:b)];
  for(const part of source){
    const hit=closest(part.vector,other.body);
    if(hit.score>score){score=hit.score;quote=hit.quote;sourceQuote=part.text;}
  }
  return {note:other.doc,score,quote,sourceQuote};
}

// 计算与传输分开。每个实例只服务一个库，修订号淘汰旧快照，序号淘汰旧课题规则。
export function createEngine(encode,emit){
  let index=new Map(),revision=0,sequence=0,latestQuestion=0;
  // 长文首次问答会读到抽样之外的句子。后续追问复用它们，限制额外向量约 4 MiB。
  const overflow=new Map();
  function cached(text){
    if(overflow.has(text))return overflow.get(text);
    const vector=encode(text);
    if(overflow.size>=4096)overflow.delete(overflow.keys().next().value);
    overflow.set(text,vector);
    return vector;
  }
  async function work(items,valid,step,progress){
    let last=Date.now(),done=0;
    for(const item of items){
      if(!valid())return false;
      step(item);done++;
      if(Date.now()-last>=16){
        progress?.(done);
        await new Promise(resolve=>setTimeout(resolve,0));
        last=Date.now();
      }
    }
    return valid();
  }
  return async function receive(msg){
    const {type,revision:rev}=msg;
    if(type==="replace"){
      revision=rev;overflow.clear();
      const next=new Map();
      const ok=await work(msg.documents,()=>rev===revision,n=>{
        const prev=index.get(n.name);
        next.set(n.name,prev&&n.version&&prev.note.version===n.version?prev:indexNote(n,encode));
      },done=>emit({type:"progress",revision,done}));
      if(ok){index=next;emit({type:"ready",revision});}
    }else if(rev!==revision)return;
    else if(type==="search"){
      emit({type:"hits",revision,id:msg.id,hits:search(index,encode,msg.query)});
    }else if(type==="citations"){
      latestQuestion=msg.id;
      const rank=citationRanker(msg.query,cached),hits=[];
      const valid=()=>rev===revision&&latestQuestion===msg.id;
      function* scan(){
        for(const {name,version} of msg.docs){
          const row=index.get(name);
          if(!row||row.note.version!==version)continue;
          const known=new Map(row.body.map(p=>[p.text,p.vector]));
          const ranked=yield* rank(row.note,known,row.mechanisms);
          hits.push(...ranked);
        }
      }
      const complete=await work(scan(),valid,()=>{});
      // 被下一轮提问替代时仍要结束上个请求，防止界面一直处于等待状态。
      emit({type:"hits",revision:rev,id:msg.id,hits:complete?sortCitations(hits):[]});
    }else if(type==="research"){
      sequence=msg.sequence;
      const valid=()=>rev===revision&&sequence===msg.sequence;
      const results=[];
      for(const {key,docs,topics} of msg.roots){
        const rows=[];
        for(const meta of docs){
          const row=index.get(meta.name);
          if(!row?.center||!meta.name.startsWith(key+":")||row.note.version!==meta.version||meta.sourceId||meta.magpieDocument)continue;
          rows.push({...row,doc:{...row.note,...meta}});
        }
        const lookup=candidates(rows);
        if(!await work(rows,valid,row=>{
          const neighbors=Array.from(lookup(row),other=>neighbor(row,other)).sort((a,b)=>b.score-a.score);
          const {links,hints}=analyze(row.doc,neighbors,topics);
          if(links.length||hints.length)results.push({name:row.doc.name,version:row.doc.version,links,hints});
        }))return;
      }
      if(valid())emit({type:"insights",revision,sequence,results});
    }
  };
}
