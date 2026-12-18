import {key} from "./notes.js";

// 本地推断仅给出可复核的候选。摘要可用于找资料，但引用必须来自正文。
const generic=new Set("ai 人工智能 技术 研究 学习 总结 分享 优化 分析 科技 方法 如何 针对 内容 是否 问题 解决 影响 什么 为什么 可以 之间 进行 使用 其他 想法 资料 记录 摘录 未分类 课题 笔记 知识 方案 工作 关于 一个 数据 通过 the a are how does into can will what why with of for from that about this and not to in on is research notes study".split(" "));
const clean=s=>key(s.trim()).replace(/\s+/g," ");
const specific=s=>s.length>=2&&s.length<=64&&!generic.has(clean(s))&&/\p{L}/u.test(s)&&!s.includes("://");
const compare=(a,b)=>a===b?0:a<b?-1:1;
const rank=(a,b)=>b.count-a.count||compare(a.term,b.term);
function termsOf(tags){
  const terms=new Map();
  for(const tag of tags)if(specific(tag))terms.set(clean(tag),tag.trim());
  return terms;
}
function content(n){
  return key([n.title,...n.tags,n.summary,n.body].join("\n")).replace(/[ \t]+/g," ");
}
// 中文按子串匹配。对英文、缩写限制词边界，避免把 RAM 命中在 program 中。
function mentions(text,term){
  if(!term)return false;
  let offset=0;
  while((offset=text.indexOf(term,offset))!==-1){
    const left=/^[a-z0-9]/.test(term)&&/[a-z0-9]/.test(text[offset-1]||"");
    const right=/[a-z0-9]$/.test(term)&&/[a-z0-9]/.test(text[offset+term.length]||"");
    if(!left&&!right)return true;
    offset++;
  }
  return false;
}

// 只在用户查看研究课题时计算候选。按实际出现的术语分组，避免两两比较整库；
// 同一批证据只出现一次，忽略后也不换一个关键词立刻再推荐。
export function suggestTopics(notes,rules={},now=Date.now()){
  const groups=new Map(),seen=new Set(),ignored=new Set(rules.ignored);
  const active=notes.filter(n=>!n.trash).sort((a,b)=>(+b.date||0)-(+a.date||0)||compare(a.name,b.name));
  for(const n of active){
    const text=clean(n.summary+" "+n.body.slice(0,4000));
    if(!text||seen.has(text))continue;
    seen.add(text);
    const cues=termsOf(n.tags);
    for(const word of keywords(n.title))if(!cues.has(word))cues.set(word,word);
    for(const [term,label] of cues){
      if(!mentions(text,term))continue;
      if(!groups.has(term))groups.set(term,{term,label,notes:[],recent:0});
      const g=groups.get(term);
      g.notes.push(n);
      if(now-n.date>=0&&now-n.date<30*86400000)g.recent++;
    }
  }
  const candidates=[...groups.values()].filter(g=>g.notes.length>=2)
    .sort((a,b)=>b.recent-a.recent||b.notes.length-a.notes.length||b.term.length-a.term.length||compare(a.term,b.term));
  const results=[],covered=new Set(),cooccurring=new Map();
  for(const g of candidates){
    const first=g.notes[0];
    if(!cooccurring.has(first))cooccurring.set(first,[]);
    cooccurring.get(first).push(g);
  }
  for(const group of candidates){
    const {term,label,notes,recent}=group;
    const id=conceptId(term);
    if(notes.every(n=>covered.has(n)))continue;
    for(const n of notes)covered.add(n);
    // 优先围绕两项共同出现的概念提问，避免把同义词或包含关系伪装成两个方向。
    const pair=cooccurring.get(notes[0]).find(g=>g.notes.length===notes.length&&!g.term.includes(term)&&!term.includes(g.term)&&
      g.label.length+label.length<=72&&g.notes.every((n,i)=>n===notes[i]));
    const title=pair?label+"与"+pair.label+"的关系":label+"的应用与局限";
    const question=pair?"在相同条件下，"+label+"的变化是否会影响"+pair.label+"？哪些资料可以验证这种关系？":
      "在什么条件下，"+label+"能取得预期效果？有哪些限制和反例？";
    if(ignored.has(id)||rules.topics?.some(t=>clean(t.title)===clean(title)||notes.every(n=>n.topicIds.includes(t.id))))continue;
    results.push({key:id,title,question,terms:pair?[label,pair.label]:[label],exclude:[],notes,recent});
    if(results.length>=4)break;
  }
  return results;
}

// 沿用第一个课题的 ID，保留已保存的搜索和页面链接。手动归类优先，即使明确选了空集合。
export function mergeTopics(rules,ids,{title,question},docs=[]){
  const chosen=new Set(ids),topics=rules.topics.filter(t=>chosen.has(t.id));
  if(chosen.size<2||topics.length!==chosen.size)throw Error("请选择至少两个现有课题。");
  title=title.trim();
  if(!title||rules.topics.some(t=>!chosen.has(t.id)&&clean(t.title)===clean(title)))throw Error("请填写未使用的课题名称。");
  const unique=list=>[...new Map(list.map(s=>[clean(s),s])).values()];
  const merged={id:topics[0].id,title,question:question?.trim()||unique(topics.map(t=>t.question).filter(Boolean)).join("\n"),
    terms:unique(topics.flatMap(t=>[t.title,...t.terms])).filter(s=>clean(s)!==clean(title)),
    exclude:unique(topics.flatMap(t=>t.exclude))};
  if(topics.every(t=>t.auto===false))merged.auto=false;
  if(topics.some(t=>t.cross===false))merged.cross=false;
  for(const [id,items] of Object.entries(rules.assign)){
    if(items.some(t=>chosen.has(t)))rules.assign[id]=[...new Set(items.map(t=>chosen.has(t)?merged.id:t))];
  }
  const keep=new Set(topics.flatMap(t=>t.includeIds||[])),skipped=new Set(topics.flatMap(t=>t.skipIds||[]));
  for(const n of docs){
    if(!n.topicIds.some(id=>chosen.has(id))||Object.hasOwn(rules.assign,n.id))continue;
    skipped.delete(n.id);
    if(!classify(n,[merged]).length)keep.add(n.id);
  }
  if(keep.size)merged.includeIds=[...keep];
  for(const id of keep)skipped.delete(id);
  if(skipped.size)merged.skipIds=[...skipped];
  rules.topics=rules.topics.filter(t=>!chosen.has(t.id)||t.id===merged.id).map(t=>t.id===merged.id?merged:t);
  return merged;
}

const segmenter=typeof Intl.Segmenter==="function"?new Intl.Segmenter("zh",{granularity:"word"}):null;
function keywords(question){
  const words=segmenter?[...segmenter.segment(question.slice(0,1024))].filter(s=>s.isWordLike).map(s=>s.segment):question.split(/[^\p{L}\p{N}]+/u);
  return [...new Set(words.filter(specific).map(clean))].slice(0,32);
}
function matchesTopic(topic,text,tags){
  if(topic.exclude.some(s=>mentions(text,clean(s))))return false;
  if([topic.title,...topic.terms].some(s=>mentions(text,clean(s))))return true;
  if(!topic.question)return false;
  const words=keywords(topic.question);
  const matched=words.filter(w=>mentions(text,w));
  return matched.length>=2||matched.some(w=>tags.has(w)||words.length===1);
}
export function classify(note,topics){
  if(note.trash)return [];
  const text=content(note),tags=new Set(note.tags.map(clean));
  return topics.filter(t=>t.includeIds?.includes(note.id)||
    (t.auto!==false&&!t.skipIds?.includes(note.id)&&matchesTopic(t,text,tags))).map(t=>t.id);
}

function bestSentence(n,focus=[]){
  let best="",score=-1,fence="";
  const hints=[...termsOf(n.tags).keys()].slice(0,12);
  for(const line of n.body.slice(0,32000).split("\n")){
    const marker=/^\s*(\x60{3,}|~{3,})/.exec(line)?.[1];
    if(fence){if(marker?.startsWith(fence))fence="";continue;}
    if(marker){fence=marker;continue;}
    if(/^(?: {4}|\t|\s*(?:#|!\[|<|https?:\/\/))/.test(line))continue;
    for(const match of line.matchAll(/.+?(?:[。！？!?]|\.(?=\s)|$)/g)){
      const quote=match[0].trim().slice(0,300);
      if(!/[\p{L}\p{N}]/u.test(quote)||/data:image\/|:\/\/[^\s/]+@/i.test(quote))continue;
      const text=key(quote);
      const value=(focus.some(term=>mentions(text,term))?10:0)
        +(hints.some(term=>mentions(text,term))?3:0)
        +(/结果|表明|发现|相比|因此|降低|提高|导致|由于|取决于|because|result|improv|reduc|\d+%/.test(text)?2:0)
        +(quote.length>=12?1:0);
      if(value>score){score=value;best=quote;}
    }
  }
  return best;
}
export function evidence(note){return bestSentence(note);}

// 两条记录可使用不同名称描述相似约束。只陈述双方实际命中的词，迁移可行性留给用户判断。
const mechanisms=[
  ["调度与等待",["任务依赖","等待","调度","流水线","流水并行","空闲","负载均衡","pipeline","idle","scheduling","load balancing"],"固定任务依赖和总工作量，对比两种调度的空闲时间与端到端延迟。"],
  ["缓存与复用",["缓存","复用","命中率","淘汰","置换","cache","reuse","eviction"],"固定内存预算与请求顺序，比较命中率和尾部延迟。"],
  ["推测与验证",["分支预测","推测执行","推测解码","草稿模型","speculative","branch prediction"],"在输出要求一致时，比较命中收益和推测失败时的额外成本。"],
  ["并发与一致性",["并发冲突","一致性","事务","回滚","锁竞争","rollback","transaction","consistency"],"重放相同的并发请求，检查冲突后能否恢复到相同状态。"],
  ["传输瓶颈",["带宽","通信开销","通信重叠","传输延迟","网络拥塞","bandwidth","communication overhead","congestion"],"限制可用带宽，比较传输耗时及额外资源消耗。"]
];
export function related(note,notes,topics){
  const text=content(note),tags=termsOf(note.tags);
  const known=new Map(topics.map(t=>[t.id,t.title]));
  const privateTopics=new Set(topics.filter(t=>t.cross===false).map(t=>t.id));
  const matches=mechanisms.map(([,terms])=>terms.find(w=>mentions(text,w)));
  const terms=termsOf(topics.flatMap(t=>t.terms));
  const cues=[...terms].filter(([k])=>mentions(text,k)).slice(0,20);
  const groups=[[],[]];
  for(const other of notes){
    if(other.trash||other.name===note.name||(note.id&&other.id===note.id)||other.replica===note.name||note.replica===other.name)continue;
    const same=other.topicIds.find(id=>known.has(id)&&note.topicIds.includes(id));
    const cross=!same&&!!note.topicIds.length&&!!other.topicIds.length;
    if(cross&&[...note.topicIds,...other.topicIds].some(id=>privateTopics.has(id)))continue;
    const haystack=content(other);
    const common=new Map(cues.filter(([term])=>mentions(haystack,term)));
    for(const [term,label] of tags)if(mentions(haystack,term))common.set(term,label);
    for(const [term,label] of termsOf(other.tags))if(mentions(text,term))common.set(term,label);
    const reasons=[];
    if(same)reasons.push("同属「"+known.get(same)+"」");
    if(common.size)reasons.push("共同提及 "+[...common.values()].slice(0,3).join("、"));
    let method="",matched="";
    for(const [i,[name,words,experiment]] of mechanisms.entries()){
      if(!matches[i])continue;
      matched=words.find(w=>mentions(haystack,w));
      if(!matched)continue;
      reasons.push("「"+matches[i]+"」与「"+matched+"」都涉及"+name);
      method=experiment;break;
    }
    if(!reasons.length)continue;
    const prompt=method?"两处的约束是否相同？"+method:
      "两份资料的适用条件有什么区别？固定相同条件后，哪些观察仍能复现？";
    groups[Number(cross)].push({note:other,reason:reasons.join("。"),cross,prompt,
      score:(same?2:0)+common.size*3+(method?4:0),focus:[...common.keys(),matched].filter(Boolean)});
  }
  return groups.flatMap(group=>group.sort((a,b)=>b.score-a.score||compare(a.note.id,b.note.id))
    .slice(0,4).map(({score,focus,...item})=>({...item,quote:bestSentence(item.note,focus)})));
}

// 用稳定的 ASCII 文件名规避大小写折叠、保留名及跨端编码差异。仅用作页名，不用来校验内容。
function conceptId(term){
  let a=0x811c9dc5,b=0x9e3779b9;
  for(let i=0;i<term.length;i++){
    a=Math.imul(a^term.charCodeAt(i),0x01000193);
    b=Math.imul(b^term.charCodeAt(i),0x85ebca6b);
  }
  return (a>>>0).toString(16).padStart(8,"0")+(b>>>0).toString(16).padStart(8,"0");
}
const escape=text=>text.replace(/\s+/g," ").trim().replace(/[\\\x60*_{}[\]<>()#!|~=]/g,"\\$&");
const link=(label,url)=>"["+escape(label)+"]("+url+")";
function sourceLink(note,base){
  const path=note.name.slice(note.name.indexOf(":")+1);
  if(path.split("/").some(s=>!s||s==="."||s===".."))return escape(note.title);
  const url=path.split("/").map(s=>encodeURIComponent(s).replace(/\(/g,"%28").replace(/\)/g,"%29")).join("/");
  return link(note.title,base+"../"+url);
}
const join=lines=>lines.join("\n")+"\n";
const indexLink="[返回研究索引](../index.md)";
function references(rows){
  return rows.flatMap(({note,quote})=>[
    "- "+sourceLink(note,"../")+(quote?"  \n  原文节选　"+escape(quote):"　无可摘录的正文")
  ]);
}

// 每份资料只提取一次证据。先按课题、术语分组，避免为每页单独扫描全部文档。
export function wikiPages(notes,topics,claims=[]){
  const pages={},concepts=new Map(),buckets=new Map(),unassigned=[];
  for(const t of topics){
    if(!/^[a-zA-Z0-9_-]{1,100}$/.test(t.id))continue;
    buckets.set(t.id,{...t,rows:[]});
  }
  const sorted=[...buckets.values()].sort((a,b)=>compare(a.id,b.id));
  const topicLink=(t,base="")=>link(t.title,base+"topics/"+t.id+".md");
  const conceptLink=(c,base="")=>link(c.title,base+"concepts/"+c.id+".md");
  const active=notes.filter(n=>!n.trash).sort((a,b)=>compare(a.id,b.id)||compare(a.name,b.name));
  const lookup=new Map(active.map(note=>[note.id,note]));
  function appendClaims(page,items,base){
    if(!items.length)return;
    page.push("","## 观点与证据","");
    for(const claim of items){
      page.push("### "+escape(claim.kind),"",escape(claim.text),"");
      for(const source of claim.sources){
        const n=lookup.get(source.id);
        if(!n){page.push("- 来源已移出，请重新核对。");continue;}
        const stale=source.version!==n.version||!n.body.includes(source.quote);
        page.push("- "+sourceLink(n,base)+(stale?" · 版本已变化，待复核":"")+"　"+escape(source.quote));
      }
      page.push("");
    }
  }
  for(const note of active){
    const row={note,quote:evidence(note),topics:note.topicIds.map(id=>buckets.get(id)).filter(Boolean),concepts:[]};
    if(!row.topics.length)unassigned.push(row);
    const text=content(note),terms=termsOf(note.tags);
    for(const t of row.topics){
      t.rows.push(row);
      for(const [k,label] of termsOf(t.terms))if(mentions(text,k)&&!terms.has(k))terms.set(k,label);
    }
    for(const [term,title] of terms){
      if(!concepts.has(term))concepts.set(term,{term,title,id:conceptId(term),rows:[],count:0});
      const c=concepts.get(term);
      c.rows.push(row);c.count++;row.concepts.push(c);
    }
  }
  const main=[...concepts.values()].sort(rank).slice(0,64);
  const chosen=new Set(main);
  const index=["# 研究索引","",active.length+" 条资料，"+sorted.length+" 个课题，"+main.length+" 个概念。","","## 研究课题",""];
  for(const t of sorted){
    index.push("- "+topicLink(t)+" · "+t.rows.length+" 条"+(t.question?"　"+escape(t.question):""));
    const counts=new Map(),links=new Set();
    for(const row of t.rows){
      for(const c of row.concepts)if(chosen.has(c))counts.set(c,(counts.get(c)||0)+1);
      for(const other of row.topics)if(other!==t)links.add(other);
    }
    const hot=[...counts].sort(([a,x],[b,y])=>y-x||compare(a.term,b.term)).slice(0,10);
    const page=["# "+escape(t.title),"",indexLink,"","## 研究问题","",escape(t.question)||"尚未填写研究问题。","","## 资料综述","",
      "共 "+t.rows.length+" 条资料。"+(hot.length?"出现较多的概念有 "+hot.map(([c,n])=>conceptLink(c,"../")+"（"+n+" 条）").join("、")+"。":"")];
    if(links.size)page.push("","共享资料的课题　"+[...links].map(other=>topicLink(other,"../")).join(" · "));
    const extracts=t.rows.filter(r=>r.quote).slice(0,3);
    if(extracts.length){
      page.push("","### 关键观察","",...extracts.map(r=>"- "+escape(r.quote)+"　"+sourceLink(r.note,"../")));
      page.push("","### 待核实","",extracts.length>1?"这些材料的前提和衡量方式是否一致？哪些结论仍需要独立验证？":"还需哪些独立材料来检验这条观察？");
    }
    page.push("","## 原始资料","",...t.rows.map(r=>"- "+sourceLink(r.note,"../")+
      (r.note.summary?"　摘要　"+escape(r.note.summary.slice(0,320)):"")));
    appendClaims(page,claims.filter(c=>c.sources.some(s=>lookup.get(s.id)?.topicIds.includes(t.id))),"../");
    pages["topics/"+t.id+".md"]=join(page);
  }
  index.push("","## 概念","",...main.map(c=>"- "+conceptLink(c)+" · "+c.count+" 条"));
  for(const c of main){
    const connected=[...new Set(c.rows.flatMap(r=>r.topics))];
    const also=[...new Set(c.rows.flatMap(r=>r.concepts.filter(x=>x!==c&&chosen.has(x))))].slice(0,8);
    const page=["# "+escape(c.title),"",indexLink,"",c.count+" 条资料与这一概念相关。"];
    if(connected.length)page.push("","相关课题　"+connected.map(t=>topicLink(t,"../")).join(" · "));
    if(also.length)page.push("","共同出现　"+also.map(x=>conceptLink(x,"../")).join(" · "));
    page.push("","## 原文与出处","",...references(c.rows));
    pages["concepts/"+c.id+".md"]=join(page);
  }
  index.push("","## 待归类","",...unassigned.map(r=>"- "+sourceLink(r.note,"")));
  appendClaims(index,claims,"");
  pages["index.md"]=join(index);
  return pages;
}
