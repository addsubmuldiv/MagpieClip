// 问答只用可逐字核对的正文。通用搜索为节省内存会抽样，这里按允许的文档逐段读到末尾。
// 不依赖页面。索引不可用时仍使用相同分句和关键词排序。
import {anchors,sentences} from "./relations.js";
import {cosine} from "./vectors.js";

const lower=s=>s.normalize("NFKC").toLowerCase();
const bland=new Set("the what does is for of in to how and or 哪些 有哪些 什么 如何 是否 说明 观点 证据 相反 其中 原文 结论 可以 支持 研究 问题 存在 什么 多少 这个 这些 一个 以及".split(" "));
function termsOf(text){
  const terms=new Set(text.match(/[a-z0-9]{2,}|[\p{Script=Han}]{2,}/gu)||[]);
  for(const term of terms){
    if(term.length<=2||!/\p{Script=Han}/u.test(term))continue;
    for(let i=0;i<term.length-1;i++)terms.add(term.slice(i,i+2));
  }
  return [...terms].filter(t=>!bland.has(t));
}
const signal=quote=>/反例|然而|相反|局限|未能|无法|不一定|不显著|假设|限制|但|however|contrary|limitation|failed to|no evidence/i.test(quote)?"反例或限制":
  /结果|表明|证实|观察到|发现|导致|相比|提高|下降|因为|\d+%|evidence|results?|observed|improv|reduc/i.test(quote)?"观察结果":"";

export function citationRanker(question,encode){
  const text=lower(question.trim().slice(0,1024)),terms=termsOf(text);
  const query=text&&encode?.(text),labels=anchors({body:text});
  const contrast=signal(text)==="反例或限制";
  return function* rank(note,known=new Map(),mechanisms=new Map()){
    const linked=new Set(labels.map(label=>mechanisms.get(label)).filter(Boolean));
    let best,other;
    for(const quote of sentences(note.body)){
      const normalized=lower(quote);
      let count=0;
      for(const term of terms)if(normalized.includes(term))count++;
      const lexical=text&&normalized.includes(text)?2:count?0.38+0.52*count/terms.length:0;
      const vector=query&&(known.get(quote)||encode(quote));
      const semantic=vector?cosine(query,vector):0;
      const related=linked.has(quote);
      const score=lexical+(semantic>=0.44?semantic:0)+(related?0.65:0);
      const kind=signal(quote);
      // 区分可供人工选择的原文与真正命中的原文。无关资料不能因为排在前面被默认勾选。
      const weight=score+(kind?0.02:0)+(contrast&&kind==="反例或限制"&&score?0.2:0);
      const row={name:note.name,version:note.version,quote,score,kind,weight,
        why:related?"相同机制":lexical?"关键词":score?"语义相近":""};
      if(!text)return [row];
      if(!best||row.weight>best.weight){
        if(best?.kind&&best.kind!==kind&&(!other||best.weight>other.weight||other.kind===kind))other=best;
        best=row;
      }else if(kind&&kind!==best.kind&&(!other||other.weight<weight))other=row;
      yield;
    }
    // 同篇对照材料单独编号，避免文章前半段的正面结论掩盖后文限制。
    if(!best)return [];
    return other?.score&&best.kind&&other.kind!==best.kind?[best,other]:[best];
  };
}

export function sortCitations(rows){
  return rows.sort((a,b)=>b.weight-a.weight||a.name.localeCompare(b.name));
}
