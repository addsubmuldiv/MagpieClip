import {independentSources} from "./evidence.js";
// 输入是一批不可变的资料快照和向量近邻。这里不接触界面、文件或网络。
// 相似度只决定候选顺序。跨课题推断必须落到双方原文，不能把标题或摘要当证据。
const normalize=text=>(text||"").normalize("NFKC").toLowerCase().trim();
const byName=(a,b)=>a.name<b.name?-1:a.name>b.name?1:0;
const mechanisms=[
  ["拖尾效应",/拖尾效应|长尾延迟|尾部延迟|慢节点|慢任务|等(?:待)?(?:那个|其他|所有|速度)?最慢|最慢.{0,12}(?:决定|拖慢|限制|瓶颈|完成)|\b(?:stragglers?|slowest (?:worker|agent|node|task)s?|tail latency)\b/i,
    "先核对两边是否都要等所有参与者完成。固定总工作量，分别记录最慢一项的用时和其他参与者的等待时间，再对比异步处理后的结果与质量。"],
  ["任务分配与负载均衡",/专家路由|路由专家|moe\s*(?:的)?路由|负载(?:均衡|不均|倾斜)|任务(?:分配|分派|路由)|分配任务|工作窃取|按(?:能力|负载|专长)分配|\b(?:expert routing|load balanc(?:e|ing)|work stealing|task (?:assignment|allocation|routing))\b/i,
    "先核对任务能否拆分、不同执行者能否互换。保持输入与总资源不变，对比分配前后的负载差异、完成时间和质量。"],
  ["流水线阻塞",/流水线气泡|流水并行|上游阻塞|下游积压|背压机制|\b(?:pipeline bubbles?|backpressure|pipeline stalls?)\b/i,
    "标出各阶段依赖，固定输入速率，逐段记录等待时间与队列长度，检查调整缓冲区后瓶颈是否转移。"],
  ["缓存复用",/缓存命中|缓存淘汰|缓存复用|复用缓存|记忆化搜索|\b(?:cache (?:hits?|miss(?:es)?|eviction)|memoization|kv cache)\b/i,
    "先确认重复请求的结果能否复用。固定容量和访问序列，对比命中率、耗时与失效后产生的错误。"],
  ["边际收益递减",/收益递减|边际(?:收益|效益|产出).{0,6}(?:下降|降低|减小)|投入翻倍.{0,12}(?:不到|不足|没有)|\bdiminishing (?:marginal )?returns\b/i,
    "固定其他投入，分档增加资源，逐档比较新增产出与新增成本，检查拐点是否一致。"],
  ["选择偏差",/选择偏差|抽样偏差|幸存者偏差|样本偏差|样本不具有代表性|只统计成功|\b(?:selection|survivorship|sampling) bias\b/i,
    "核对两组材料的样本来源和排除标准。补入原先遗漏的样本后，重新估计差异。"],
  ["反馈滞后",/反馈(?:滞后|延迟)|延迟反馈|滞后效应|响应滞后|\b(?:delayed feedback|feedback delay|lagged effects?)\b/i,
    "分别标出干预和观察的时间点，用相同观察窗口比较即时效果与延迟效果。"],
  ["资源竞争",/资源争用|资源竞争|锁竞争|带宽争用|争抢资源|竞争有限资源|\b(?:resource|lock|bandwidth) contention\b/i,
    "检查两边争用的资源是否可以隔离。控制并发量，比较共享和分配独立配额时的等待时间。"],
  ["显存容量限制",/(?:显存|(?:显卡|计算卡)内存|\b(?:gpu memory|vram)\b).{0,12}(?:不够|不足|溢出|放不下|耗尽|爆了|\boom\b|out of memory)/i,
    "核对两边的显存峰值发生在哪个阶段。固定模型和精度，逐步减少单批样本量，对比峰值与吞吐变化。"],
  ["冗余与容错",/容错机制|冗余备份|单点故障|故障转移|冗余设计|\b(?:single point of failure|failover|fault tolerance)\b/i,
    "先比较各个故障是否相互独立。用相同的故障场景对照有无冗余时的恢复时间和额外成本。"]
];
const profiles=new WeakMap();
const topicIndexes=new WeakMap();
const generic=new Set(("ai 技术 总结 分享 资料 课题 研究 任务 团队 团队效率 提高 提升 增加 降低 减少 效率 数据 方法 工作 方案 学习 使用 问题 解决 成本 时间 影响 分析 模型 结果 效果 质量 速度 主要 不同 之间 是否 如何 通过 方式 条件 相关 哪些 需要 变化 进行 什么 关系 一个 可以 能否 关于 数量 协作 增长 下降 优化 改善 采用 样本 表明 能够 发现 实验 智能 "+
  "the this with and for does how what why when are is to in of system data model problem study performance research results method increase improve can by under more team efficiency").split(" "));
const specific=s=>s.length>=2&&s.length<=64&&!generic.has(s)&&/\p{L}/u.test(s);
const segmenter=typeof Intl.Segmenter==="function"?new Intl.Segmenter("zh",{granularity:"word"}):null;
function words(text){
  const parts=segmenter?[...segmenter.segment(text)].filter(s=>s.isWordLike).map(s=>s.segment):text.split(/[^\p{L}\p{N}]+/u);
  // 部分系统会把「智能体」切为「智能」「体」，前者单独命中的范围太宽。
  if(text.includes("智能体"))parts.unshift("智能体");
  return parts.filter(specific);
}
function topicIndex(topics){
  if(!topicIndexes.has(topics)){
    const index=new Map();
    for(const topic of topics){
      const text=normalize([topic.title,topic.question].join(" ")).slice(0,512);
      const terms=[...new Set([topic.title,...(topic.terms||[]),...words(text)].map(normalize).filter(specific))];
      const exclude=(topic.exclude||[]).map(term=>normalize(term).replace(/\s+/g," ")).filter(Boolean);
      index.set(topic.id,{topic,terms,exclude});
    }
    topicIndexes.set(topics,index);
  }
  return topicIndexes.get(topics);
}
function mentions(text,term){
  let i=text.indexOf(term);
  while(i!==-1){
    const left=/^[a-z0-9]/.test(term)&&/[a-z0-9]/.test(text[i-1]||"");
    const right=/[a-z0-9]$/.test(term)&&/[a-z0-9]/.test(text[i+term.length]||"");
    if(!left&&!right)return true;
    i=text.indexOf(term,i+1);
  }
  return false;
}

// 只索引原始叙述。代码示例、Markdown 图片、含凭据的链接不参与引用。
export function* sentences(body){
  for(const {text} of segments(body))yield text;
}
// 保留原文坐标。跨句命中只能合并同一行相邻的两段，不能跨过围栏或跳过的内容。
export function* segments(body){
  let fence="";
  for(const row of body.matchAll(/[^\n]+/g)){
    const line=row[0];
    const mark=/^\s*(\x60{3,}|~{3,})/.exec(line)?.[1];
    if(fence){if(mark?.startsWith(fence))fence="";continue;}
    if(mark){fence=mark;continue;}
    if(/^(?: {4}|\t|\s*(?:#|!\[|<|https?:\/\/))/.test(line)||/data:image\/|:\/\/[^\s/]+@/i.test(line))continue;
    for(const part of line.matchAll(/[^\r\n。！？!?]{1,280}(?:[。！？!?]+|$)?/gu)){
      const text=part[0].trim();
      if(text.length>=3&&/\p{L}/u.test(text)){
        const start=row.index+part.index+part[0].indexOf(text);
        yield {text,start,end:start+text.length};
      }
    }
  }
}
function profile(doc){
  const prev=profiles.get(doc);
  if(prev&&prev.body===doc.body)return prev;
  const hits=new Map(),lines=[];
  for(const line of sentences(doc.body||"")){
    lines.push(line);
    for(const [label,re,prompt] of mechanisms){
      if(hits.has(label))continue;
      const match=re.exec(line);
      if(match)hits.set(label,{line,term:match[0],prompt});
    }
  }
  const text=normalize(lines.join("\n"));
  const all=normalize([doc.title,doc.summary,...(doc.tags||[]),doc.body].join("\n")).replace(/[ \t]+/g," ");
  const value={body:doc.body,lines:new Set(lines),hits,text,all,terms:new Map()};
  profiles.set(doc,value);
  return value;
}
function valid(doc){
  return doc&&!doc.trash&&!doc.sourceId&&!doc.magpieDocument&&doc.body&&
    !doc.raw?.trimStart().startsWith("<!-- magpieclip:research-report -->");
}
export function anchors(doc){
  return valid(doc)?[...profile(doc).hits.keys()]:[];
}
export function mechanismQuotes(body){
  return new Map([...profile({body}).hits].map(([key,hit])=>[key,hit.line]));
}

const metrics=/吞吐量?|准确率|精度|错误率|延迟|时延|耗时|成本|收入|销量|转化率|产量|满意度|能耗|throughput|accuracy|latency|revenue|costs?/gi;
const up=/提高|提升|增大|增加|上升|上涨|增长|improv|increas|rose|higher/i;
const down=/下降|降低|减少|减小|下跌|下滑|decreas|reduc|fell|lower/i;
export function trends(line){
  const result=new Map();
  for(const clause of line.split(/[，,；;]/)){
    if(/没有|未|不|无明显|能否|是否|可能|[？?]|\b(?:no|not|might|could)\b/i.test(clause))continue;
    const names=clause.match(metrics);
    if(names?.length!==1||up.test(clause)===down.test(clause))continue;
    result.set(normalize(names[0]).replace("吞吐量","吞吐"),up.test(clause)?1:-1);
  }
  return result;
}
function condition(line){
  return line.match(/(?:当|在|针对)[^，。；,;？?！!\n]{2,24}?(?:条件下|环境下|时|下|中|，)|\b(?:under|when|if)\s+[^,.;!?]{3,48}(?=[,.;!?])/i)?.[0].replace(/，$/,"");
}
const issue=/瓶颈|不足|受限|拖累|阻塞|导致|无法|困难|开销|耗尽|[?？]|\b(?:bottleneck|limited by|blocked)\b/i;
const method=/通过|改用|采用|引入|尝试|缓解|避免|改善|解决|相比|\b(?:using|instead|mitigate|solution)\b/i;
function interpret(a,b,mechanism,common){
  const ta=trends(a),tb=trends(b);
  for(const [metric,d] of ta)if(tb.get(metric)===-d)
    return ["可能冲突","两条摘录中的「"+metric+"」变化方向相反，需核对实验条件。"];
  const x=condition(a),y=condition(b);
  if(x&&y&&normalize(x)!==normalize(y))return ["条件对照","两边分别提到「"+x+"」和「"+y+"」，需要核对适用范围。"];
  if(issue.test(a)&&method.test(b)||issue.test(b)&&method.test(a))
    return ["互补线索","可以对照一边提出的问题和另一边尝试的方法，适用性待验证。"];
  if(mechanism)return ["相似机制","两边可能存在相似约束。"];
  return ["相关线索",common?"可核对这处共同表述的含义。":"两段原文语义相近，仍需核对上下文。"];
}



function selectLine(p,excerpt){
  if(!excerpt)return p.lines.values().next().value;
  return p.lines.has(excerpt)?excerpt:null;
}

// 相似句式也会获得高分（例如会议数量和智能体数量都影响团队效率）。
// 未归类和跨课题的资料还要在原文中找到共同的具体词，单个通用指标不算。
function sharedTerm(p,a,b,terms){
  const explicit=terms.map(normalize).find(t=>specific(t)&&mentions(a,t)&&mentions(b,t));
  if(explicit)return explicit;
  if(!p.terms.has(a))p.terms.set(a,words(a).filter(t=>!t.match(metrics)));
  return p.terms.get(a).find(t=>mentions(b,t));
}

export function analyze(doc,neighbors,topics){
  const links=[],hints=[];
  if(!valid(doc))return {links,hints};
  const p=profile(doc),index=topicIndex(topics),groups=[[],[]],suggestions=new Map();
  if(!p.text)return {links,hints};
  const ids=doc.topicIds||[],seen=new Set((doc.hints||[]).map(t=>t.id));
  const disabled=id=>!index.has(id)||index.get(id).topic.cross===false;
  const suggest=!ids.length&&!doc.manual&&!doc.reviewed;
  for(const {note,score,quote,sourceQuote} of neighbors){
    if(!note||doc.name?.split(":")[0]!==note.name?.split(":")[0])continue;
    if(!Number.isFinite(score)||!valid(note)||!independentSources(doc,note))continue;
    const other=note.topicIds||[],same=ids.find(id=>index.has(id)&&other.includes(id));
    if(!same&&(ids.some(disabled)||other.some(disabled)))continue;
    const q=profile(note);
    if(!q.text||p.text===q.text)continue;
    const cross=!same&&!!ids.length&&!!other.length;
    const mech=[...p.hits.keys()].find(key=>q.hits.has(key));
    if(!mech&&score<(same?0.46:0.58))continue;
    const left=p.hits.get(mech),right=q.hits.get(mech);
    const a=left?.line||selectLine(p,sourceQuote),b=right?.line||selectLine(q,quote);
    if(!a||!b||a.length<4||b.length<4||normalize(a)===normalize(b))continue;
    const terms=[...(doc.tags||[]),...(note.tags||[]),...[...ids,...other].flatMap(id=>index.get(id)?.terms||[])];
    const common=!mech&&sharedTerm(p,normalize(a),normalize(b),terms);
    if(!same&&!mech&&!common)continue;
    if(suggest&&score>=0.58)for(const id of other){
      if(seen.has(id)||doc.rejected?.includes(id))continue;
      const entry=index.get(id);
      if(!entry||entry.topic.auto===false||entry.topic.skipIds?.includes(doc.id)||
        entry.exclude.some(term=>mentions(p.all,term)))continue;
      const term=entry.terms.find(t=>mentions(p.text,t));
      if(!term&&score<0.72)continue;
      const reason=(term?"原文提到「"+term+"」，":"")+"与项目资料「"+(note.title||note.name).slice(0,60)+"」语义相近";
      if(!suggestions.has(id)||suggestions.get(id).score<score)suggestions.set(id,{id,score,reason});
    }
    if(!mech&&score<(cross?0.62:same?0.46:0.66))continue;
    const [kind,detail]=interpret(a,b,mech,common);
    const reason=(mech?"「"+left.term+"」和「"+right.term+"」都涉及"+mech+"。":
      common?"两段原文都提到「"+common+"」。":"")+detail;
    const prompt=left?.prompt||"核对两边的研究对象、对照组和衡量指标，固定其他条件后检查结果是否仍然一致。";
    const priority=(mech?0.28:0)+(common?0.08:0)+(kind==="可能冲突"?0.18:kind==="互补线索"?0.12:0);
    groups[Number(cross)].push({name:note.name,version:note.version,reason,prompt,quote:b,sourceQuote:a,cross,kind,mechanism:mech,rank:score+priority});
  }
  for(const group of groups){
    const first=group.sort((a,b)=>b.rank-a.rank||byName(a,b)).find(r=>!links.some(link=>link.quote===r.quote||link.version&&link.version===r.version));
    if(first){const {rank,...link}=first;links.push(link);}
  }
  const limit=Math.max(0,Math.min(2,3-seen.size));
  for(const {id,reason} of [...suggestions.values()].sort((a,b)=>b.score-a.score).slice(0,limit))hints.push({id,reason});
  return {links,hints};
}
