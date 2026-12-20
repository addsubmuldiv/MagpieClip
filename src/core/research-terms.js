// 检索词只在本机提炼。区分公开术语和自由文本，自动模式遇到敏感线索时跳过联网。
import {suggestQuery} from "../library/online-engine.js";
const dictionary=[
  ["长期记忆","long term memory"],["短期记忆","short term memory"],["记忆机制","memory"],
  ["检索增强生成","RAG"],["向量检索","vector search"],["语义检索","semantic search"],
  ["知识图谱","knowledge graph"],["深度学习","deep learning"],["机器学习","machine learning"],
  ["模型蒸馏","model distillation"],["强化学习","reinforcement learning"],["上下文窗口","context window"],
  ["多模态","multimodal"],["注意力机制","attention"],["机器人","robotics"],["固态电池","solid state battery"],
  ["锂电池","lithium battery"],["电解质","electrolyte"],["钙钛矿","perovskite"],["光伏","photovoltaic"]
];
const stop=new Set("这个 那个 这种 那种 于是 这些 需要 可以 就是 他们 我们 如何 能否 应该 以及 进行 相关 一个 一些 研究 分析 发现 提出 问题 关于 实现 现在 还有 希望 为什么 请问 方法 可能 近期 最新 论文 是否 工作 通过 对于 其中 因为 所以 方面 新的 文献 这里 记录 哪些 the and how what with from were this these using about there their does not has for why which our are can that was into where is of in on it as by to".split(" "));
const sensitive=/(?:机密|保密|内部|代号|未公开|密钥|密码|私密|客户|身份证|confidential|api[_ -]?key|password|bearer\s|sk-\w|gh[pousr]_|\S+@\S+|\d{7,})/i;
export function searchTerms(body,automatic=false){
  if(automatic&&sensitive.test(body))return [];
  const plain=body.replace(/https?:\/\/\S+|\S+@\S+|(?:sk-|gh[pousr]_|Bearer\s+)\S+|[A-Za-z0-9_-]{28,}|\d{7,}/gi," ");
  const sample=plain.length<=5000?plain:plain.slice(0,3500)+" "+plain.slice(-1500);
  const named=dictionary.filter(([zh])=>sample.includes(zh)).map(([,en])=>en);
  // 已有检索词表中中英文成对的术语优先。对未知领域按出现频次、位置和专名加权。
  const matched=suggestQuery(sample.replace(/[a-zA-Z0-9_-]+/g," "));
  const known=[...named,...matched.en.split(" ").filter(Boolean)];
  const scores=new Map();
  function add(word,index,weight){
    const key=word.toLowerCase();
    if(stop.has(key)||sensitive.test(word))return;
    const prev=scores.get(key);
    scores.set(key,{word,score:prev?prev.score+1:weight+(index<120?2:0),index:prev?.index??index});
  }
  for(const m of sample.matchAll(/\b[a-zA-Z][a-zA-Z0-9-]{1,23}\b/g))add(m[0],m.index,/[A-Z]/.test(m[0])?4:2);
  if(!known.length&&typeof Intl.Segmenter==="function"){
    for(const {segment,index} of new Intl.Segmenter("zh",{granularity:"word"}).segment(sample))
      if(/^\p{Script=Han}{2,8}$/u.test(segment))add(segment,index,segment.length);
  }
  const ranked=[...scores.values()].sort((a,b)=>b.score-a.score||a.index-b.index);
  const terms=[];
  for(const word of [...known,...ranked.map(r=>r.word)]){
    if(terms.some(x=>x.toLowerCase()===word.toLowerCase()))continue;
    if([...terms,word].join(" ").length>110)break;
    terms.push(word);
    if(terms.length>=5)break;
  }
  return terms;
}
export function queryFor(body,automatic=false){
  return searchTerms(body,automatic).slice(0,3).join(" ");
}
