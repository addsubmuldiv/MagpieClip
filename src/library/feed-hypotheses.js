// 关系是线索，不是结论。草稿只提出可反驳的问题，保留两边的引文，由用户确认。
// 此处只接收当前库的资料和处理记录，不依赖浏览器、模型、网络或文件服务。
const checks=new Map([
  ["拖尾效应",["工作量相同时，改用异步协作能否减少等待并缩短总耗时？","与同步方式相比，等待时间和总耗时均缩短，且结果质量没有下降。"]],
  ["调度与等待",["任务依赖不变时，调整调度顺序能否缩短完成时间？","相同工作量下，空闲时间和端到端延迟均低于原调度方式。"]],
  ["任务分配与负载均衡",["按负载重新分配任务能否缩短完成时间？","总资源不变时，负载差异和总耗时均下降，且质量没有下降。"]],
  ["流水线阻塞",["调整缓冲区能否减少流水线阻塞？","同一输入速率下，总等待时间下降，且下游没有持续积压。"]],
  ["缓存复用",["调整缓存策略能否降低重复请求的耗时？","在容量和请求顺序相同的情况下，命中率提高、耗时降低且结果正确。"]],
  ["边际收益递减",["持续增加投入时，单位新增投入带来的产出是否递减？","固定其他条件，逐档比较新增产出与新增投入之比，检查是否持续下降。"]],
  ["选择偏差",["补入被排除的样本后，原有差异是否仍存在？","统一样本选择标准后，差异方向保持一致且超过测量误差。"]],
  ["反馈滞后",["延长观察窗口是否会改变对干预效果的判断？","比较同一批对象的短期与长期结果，检查变化是否超出自然波动。"]],
  ["资源竞争",["分配独立配额能否减少资源竞争造成的等待？","总资源和并发量相同时，等待时间缩短，且吞吐没有下降。"]],
  ["显存容量限制",["缩小单批样本量能否缓解显存不足？","固定模型和精度，峰值显存降到可用容量内且任务正常完成。"]],
  ["冗余与容错",["增加冗余能否缩短故障恢复时间？","在相同故障下，恢复时间缩短且数据完整，记录额外资源成本。"]],
  ["推测与验证",["推测命中带来的收益能否抵消失败后的额外成本？","在相同输入和输出质量下，计入失败重试后总耗时仍下降。"]],
  ["并发与一致性",["冲突后重试能否恢复一致状态？","多次重放相同请求后，最终状态与串行执行一致，且没有重复写入。"]],
  ["传输瓶颈",["提高带宽能否降低总体耗时？","传输量相同时，传输耗时和端到端用时均下降。"]]
]);
checks.set("缓存与复用",checks.get("缓存复用"));

export function relationDraft(n,row,sources){
  const conflict=row.kind==="可能冲突";
  const [text,criteria]=conflict
    ? ["统一两份资料的实验条件后，指标变化方向是否仍然相反？","用相同基线和指标重复比较，检查两组变化方向是否相反且超出测量误差。"]
    : checks.get(row.mechanism)||["「"+n.title+"」中的观察能否在「"+row.note.title+"」的条件下复现？",
      "统一比较对象和衡量方式，重复对照后检查结果方向是否一致，并记录不能复现的条件。"];
  return {doc:n.id,topics:[...new Set([...n.topicIds,...row.note.topicIds])],text,criteria,
    scope:"「"+n.title+"」与「"+row.note.title+"」涉及的场景",kind:"资料联系",
    reason:row.reason,experiment:row.prompt,sources};
}

// 双向线索按原文对及版本识别。设备同步会映射引文 ID，因此不另存一套本机 ID。
// AI 可从相同资料提出不同问题，不能仅凭相同来源合并。
function sourceKey(sources){
  return sources.map(s=>s.id+":"+s.version).sort().join(",");
}
export function hypothesisIndex(hypotheses,docs){
  const index=new Map();
  for(const h of hypotheses){
    const original=h.history?.find(entry=>entry.previous?.text)?.previous.text||h.text;
    // 旧版用主资料标题作为预填问题，只识别有两条引文的旧草稿，不重写历史记录。
    const legacy=h.kind==="待验证"&&h.sources.length===2&&original===docs.get(h.doc)?.title;
    const key=sourceKey(h.sources);
    if(legacy||h.kind==="资料联系")index.set(key,h);
    else index.set(JSON.stringify([key,h.kind,original]),h);
  }
  return {
    relation:(a,b)=>index.get(sourceKey([a,b])),
    analysis:item=>index.get(JSON.stringify([sourceKey(item.sources),item.kind,item.hypothesis]))
  };
}

export function attachDecisions(event,index){
  if(event.row){
    event.saved=index.relation(event.n,event.row.note);
    event.processed=!!event.saved;
  }
  if(event.items){
    event.savedItems=event.items.map(index.analysis);
    event.processed=event.savedItems.every(Boolean);
  }
}

// 由 feedStore.change 在一次串行写入中提交。保存失败时不提前改变提醒。
export function saveDecision(data,existing,next,origin){
  const old=data.hypotheses.find(item=>item.id===next.id);
  if(JSON.stringify(old)!==JSON.stringify(existing))throw Error("假设已更新。");
  if(old){Object.assign(old,next);return;}
  if(origin){
    const {docs,event,item}=origin;
    const index=hypothesisIndex(data.hypotheses,docs);
    if(item?index.analysis(item):index.relation(...next.sources))throw Error("这条线索已建立假设，请打开已有假设。");
    if(event&&(!item||event.items.every(v=>v===item||index.analysis(v))))data.actions[event.key]={state:"read"};
  }
  data.hypotheses.push(next);
}
