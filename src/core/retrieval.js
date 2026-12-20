// 两端共用的问答调度。宿主提供当前可读快照和离线搜索服务，模型没有读库或写记忆权限。
import {citationRows,defaultCitations} from "../library/research-query.js";
import {sourceGroups} from "../library/research-engine.js";
import {termsOf} from "../semantic/citations.js";
import {sentences} from "../semantic/relations.js";

const normalize=text=>text.normalize("NFKC").toLowerCase().trim();
const todo=/记得|提醒|待办|需要|下次|打算|别忘|计划|准备|周[一二三四五六日末]|明天|TODO|must |need to /i;
const follow=/^(那|它|这些|这条|这个|其中|上述|上面|还有|再说|继续|具体呢|为什么[？?]?$|有何|what about|why\b|how about)|(?:呢|还有吗)[？?]?$/i;
// 只沿用连续的相关上下文，换题时不把上一段谈话交给模型。
export function historyFor(question,refs,turns){
  const history=[];
  for(const turn of turns.slice(-2).reverse()){
    const previous=turn.refs||turn.sources||[];
    if(!previous.length||!refs.length)break;
    if(!follow.test(question)&&!refs.some(r=>previous.some(p=>{
      const note=p.note||p;
      return note.id===r.note.id&&note.version===r.note.version;
    })))break;
    history.unshift(turn);
    question=turn.title;
    refs=previous.map(p=>p.note?p:{note:p,quote:p.quote});
  }
  return history;
}

const overview=/^(?:请|帮我)?(?:总结|概括|梳理|提炼|汇总)(?:一下)?(?:全部|所有|这些|选中|当前|本次|本课题|本项目|我的|知识库|里|的|资料|摘录|记录|内容|要点|重点|文档|文章|[。？！\s])*$/;
const key=({note,quote})=>JSON.stringify([note.id,note.version,quote]);
export const sameEvidence=(a,b)=>a.note.id===b.note.id&&a.note.version===b.note.version&&a.quote===b.quote;

// 排序只统计当前范围内的候选，降低各篇都会出现的词的影响。记忆仅给已经命中的原句加权。
function rerank(rows,query,memories){
  const normalized=normalize(query),terms=termsOf(query),frequency=new Map(),saved=new Set(memories.map(key));
  const matches=rows.map(row=>{
    const text=normalize(row.quote);
    const found=terms.filter(t=>text.includes(t));
    for(const t of found)frequency.set(t,(frequency.get(t)||0)+1);
    return found;
  });
  const weight=t=>Math.log(1+(rows.length+1)/((frequency.get(t)||0)+1));
  const total=terms.reduce((sum,t)=>sum+weight(t),0)||1;
  rows.forEach((row,i)=>{
    const title=normalize(row.note.title||"");
    if(title.length>=2&&(row.score>0&&normalized.includes(title)||normalized.includes("「"+title+"」"))){
      if(!row.score)row.why="标题匹配";
      row.score+=0.4;row.weight+=0.4;
    }
    const remembered=row.score>0&&saved.has(key(row));
    row.weight+=0.65*matches[i].reduce((sum,t)=>sum+weight(t),0)/total+(remembered?0.22:0);
  });
  return rows.sort((a,b)=>b.weight-a.weight);
}

// 先从每份材料提取代表句，再均匀覆盖整组资料。剩下的名额补充同一资料的细节。
function overviewRows(docs,mode,limit){
  const primary=[],extras=[],seen=new Set();
  for(const note of docs){
    const best=mode==="todo"?null:citationRows([note],note.title.slice(0,80))[0];
    const choices=[];
    if(best)choices.push(best.quote);
    for(const quote of sentences(note.body)){
      if(mode==="todo"&&!todo.test(quote)||best?.quote.includes(quote))continue;
      choices.push(quote);
      if(choices.length>=4)break;
    }
    let first=true;
    for(const quote of choices){
      const text=normalize(quote);
      if(seen.has(text))continue;
      seen.add(text);
      (first?primary:extras).push({note,quote,why:mode==="todo"?"待办原句":"代表原文",score:1});
      first=false;
    }
  }
  const selected=primary.length>limit?
    Array.from({length:limit},(_,i)=>primary[Math.round(i*(primary.length-1)/(limit-1))]):
    primary.concat(extras.slice(0,limit-primary.length));
  return {rows:primary.concat(extras),selected:new Set(selected)};
}

// 多个候选完整命中一个短语时，共用开头两个字只能作为手选线索。
// 对比问题允许分别匹配两个主题，保留同义词和机制命中。
function focusRows(rows,text){
  const chunks=normalize(text).match(/[\p{Script=Han}]{4,}/gu)||[];
  const anchors=new Set();
  if(!/对比|比较|不同|区别|分别|以及|还是|[与、]/.test(text)){
    for(const chunk of chunks)for(let i=0;i<Math.min(chunk.length-3,64);i++){
      const term=chunk.slice(i,i+4);
      if(!/有哪些|有什么|为什么|怎么|什么时候|多少钱|能不能|可以吗|是什么|如何/.test(term))anchors.add(term);
    }
  }
  const candidates=rows.filter(r=>r.score>0);
  const terms=termsOf(text);
  const names=candidates.map(r=>normalize(r.note.title+" "+r.quote));
  const anchor=[...anchors].find(t=>names.some(name=>name.includes(t)));
  candidates.forEach((row,i)=>{
    if(!anchor||names[i].includes(anchor)||row.why==="相同机制")return;
    const hits=terms.filter(t=>names[i].includes(t));
    if(hits.length===1&&hits[0].length===2&&anchor.includes(hits[0])){
      row.score=0;
      row.why="只匹配部分词语";
    }
  });
}

export const asksPrice=q=>/多少钱|价格|售价|定价|价钱|收费|月费|年费|how much (?:does|is).*(?:cost|per month)|\bprice\b/i.test(q);
export const priceEvidence=q=>/免费|付费|价格|售价|定价|价钱|收费|月费|年费|费用|成本|人民币|美元|欧元|[¥￥$€£]|[\d一二三四五六七八九十百千万]+\s*(?:元|块钱|美金|刀|港币|日圆)|\b(?:price|cost|free|usd|eur)\b/i.test(q);

export async function retrieve(docs,question,client,options={}){
  const {mode="ask",previous=[],previousTitle="",memories=[],seeds=[],restored,active=()=>true}=options;
  const materials=sourceGroups(docs.filter(n=>!n.trash&&n.body.trim()&&n.body.trim()!==n.source?.trim()));
  const allowed=new Map(materials.map(note=>[note.id,note]));
  function resolve(ref){
    const {id,version}=ref.note||ref,note=allowed.get(id);
    if(note&&version===note.version&&ref.quote&&note.body.includes(ref.quote))return {note,quote:ref.quote};
  }
  const text=question.trim(),prior=previous.map(resolve).filter(Boolean);
  const continuation=mode==="ask"&&prior.length&&prior.length===previous.length&&follow.test(text);
  const linked=(restored??(seeds.length?seeds:continuation?prior:[])).map(resolve).filter(Boolean);
  const intent=mode==="ask"&&overview.test(text)?"overview":mode;
  let rows,selected;
  if(intent!=="ask"){
    ({rows,selected}=overviewRows(materials,intent,10));
  }else{
    const queries=[text],contextHits=new Set();
    let subject=[];
    if(continuation){
      const context=(previousTitle&&!follow.test(previousTitle)?previousTitle:prior[0].note.title||prior[0].quote).slice(0,160);
      if(context&&context!==text){
        queries.push(context+" "+text);
        const generic=new Set(termsOf(text));
        const evidence=prior.map(r=>normalize(r.quote)).join("\n");
        subject=termsOf(context).filter(t=>!generic.has(t)&&evidence.includes(t));
      }
    }
    const merged=new Map();
    for(const query of queries){
      let hits;
      if(!active())return {rows:[],selected:new Set()};
      if(query&&client?.status().phase==="ready"){
        try{hits=await client.citations(query,materials);}catch{/* 语义服务不可用时按原文检索 */}
        if(!active())return {rows:[],selected:new Set()};
        if(client.status().phase!=="ready")hits=undefined;
      }
      for(const row of citationRows(materials,query,hits?.length?hits:undefined)){
        const id=key(row),old=merged.get(id);
        if(query!==text&&(row.semantic>=0.55||row.why==="相同机制"))contextHits.add(id);
        if(!old||old.score<row.score)merged.set(id,row);
      }
    }
    rows=rerank([...merged.values()],queries.at(-1),memories);
    focusRows(rows,text);
    // “有什么限制”可能命中另一领域的限制。泛词匹配仍可手选，不直接带给模型。
    if(subject.length)for(const row of rows){
      const quote=normalize(row.quote);
      if(!row.score||prior.some(ref=>ref.note===row.note)||contextHits.has(key(row))||subject.some(t=>quote.includes(t)))continue;
      row.score=0;
      row.why="仅匹配追问";
    }
  }
  const byKey=new Map(rows.map(r=>[key(r),r]));
  for(const ref of linked){
    if(byKey.has(key(ref)))continue;
    const row={...ref,score:0,why:continuation?"上轮引用":"问题来源"};
    byKey.set(key(row),row);rows.push(row);
  }
  if(restored)selected=new Set(linked.map(ref=>byKey.get(key(ref))));
  else if(selected&&seeds.length){
    const explicit=linked.map(ref=>byKey.get(key(ref)));
    selected=new Set([...new Set([...explicit,...selected])].slice(0,10));
  }
  else if(!selected)selected=defaultCitations(rows,linked.map(({note,quote})=>({id:note.id,version:note.version,quote})));
  if(intent==="ask"&&!restored&&!seeds.length&&asksPrice(text)){
    for(const row of rows)if(!priceEvidence(row.quote)){
      row.score=0;
      row.why="原句未提到价格";
    }
    selected=defaultCitations(rows);
  }
  return {rows,selected,intent};
}
