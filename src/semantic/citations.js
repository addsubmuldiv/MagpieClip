// 只引用可逐字定位的正文。普通搜索的抽样向量不覆盖长文时，继续逐句读到末尾。
import {anchors,segments} from "./relations.js";
import {cosine} from "./vectors.js";

const lower=s=>s.normalize("NFKC").toLowerCase();
const bland=new Set("the what does is for of in to how and or 哪些 有哪些 什么 如何 是否 说明 观点 证据 相反 其中 原文 结论 可以 支持 研究 问题 存在 多少 这个 这些 一个 以及 为什么 还有 资料 提到 关于 总结 分析 记录".split(" "));
export function termsOf(text){
  const terms=new Set(lower(text).match(/[a-z0-9]{2,}|[\p{Script=Han}]{2,}/gu)||[]);
  for(const term of terms){
    if(term.length<=2||!/\p{Script=Han}/u.test(term))continue;
    for(let i=0;i<term.length-1;i++)terms.add(term.slice(i,i+2));
  }
  return [...terms].filter(t=>!bland.has(t));
}
const signal=quote=>/反例|然而|相反|局限|未能|无法|不一定|不显著|假设|限制|但|however|contrary|limitation|failed to|no evidence/i.test(quote)?"反例或限制":
  /结果|表明|证实|观察到|发现|导致|相比|提高|下降|因为|\d+%|evidence|results?|observed|improv|reduc/i.test(quote)?"观察结果":"";

export function adjacent(body,a,b){
  return a&&b.end-a.start<=420&&/^[ \t]*$/.test(body.slice(a.end,b.start));
}
export function citationRanker(question,encode){
  const text=lower(question.trim().slice(0,1024)),terms=termsOf(text);
  const query=text&&encode?.(text),labels=anchors({body:text});
  const contrast=signal(text)==="反例或限制";
  return function* rank(note,known=new Map(),mechanisms=new Map()){
    const linked=new Set(labels.map(label=>mechanisms.get(label)).filter(Boolean));
    let best,other,prev;
    function consider(quote,matched,semantic,related,joined=false){
      const lexical=text&&lower(quote).includes(text)?2:matched.size?0.38+0.52*matched.size/terms.length:0;
      const score=lexical+(semantic>=0.44?semantic:0)+(related?0.65:0);
      const kind=signal(quote);
      const weight=score+(kind?0.02:0)+(contrast&&kind==="反例或限制"&&score?0.2:0);
      const row={name:note.name,version:note.version,quote,score,kind,weight,semantic,
        why:joined?"相邻原句":related?"相同机制":lexical?"关键词":score?"语义相近":""};
      if(!best||row.weight>best.weight){
        if(best?.kind&&best.kind!==kind&&(!other||best.weight>other.weight||other.kind===kind))other=best;
        best=row;
      }else if(kind&&kind!==best.kind&&(!other||other.weight<weight))other=row;
    }
    for(const segment of segments(note.body)){
      const quote=segment.text,normalized=lower(quote);
      const matched=new Set(terms.filter(t=>normalized.includes(t)));
      const vector=query&&(known.get(quote)||encode(quote));
      const semantic=vector?cosine(query,vector):0;
      const related=linked.has(quote);
      consider(quote,matched,semantic,related);
      if(!text)return [best];
      if(matched.size&&prev?.matched.size&&adjacent(note.body,prev,segment)){
        const both=new Set([...prev.matched,...matched]);
        // 只有两边各自提供新线索才扩展上下文，不为同一句命中顺带发送无关内容。
        if(both.size>Math.max(prev.matched.size,matched.size)){
          consider(note.body.slice(prev.start,segment.end),both,Math.max(semantic,prev.semantic),related||prev.related,true);
        }
      }
      prev={...segment,matched,semantic,related};
      yield;
    }
    if(!best)return [];
    return other?.score&&best.kind&&other.kind!==best.kind?[best,other]:[best];
  };
}
export function sortCitations(rows){
  return rows.sort((a,b)=>b.weight-a.weight||a.name.localeCompare(b.name));
}
