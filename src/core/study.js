// 证据、实验和判断历史在同一次研究动态写入内更新。编号由宿主提供。
export function safeUrl(link){
  try{
    const url=new URL(link);
    if(["https:","http:"].includes(url.protocol)&&!url.username&&!url.password)return url.href;
  }catch{}
}

function current(data,id){
  const item=data.hypotheses.find(h=>h.id===id);
  if(!item)throw Error("找不到这条假设。");
  return item;
}
function record(item,comment,at){
  (item.history??=[]).push({at,status:item.status,comment});
}
export function recordExperiment(data,hypothesis,{id,fields,comparable,at=Date.now()}){
  const item=current(data,hypothesis);
  if(!fields.title?.trim())throw Error("请填写实验名称。");
  if(!comparable&&!fields.reason?.trim())throw Error("请注明不可比较的原因。");
  (item.experiments??=[]).push({...fields,comparable,id,at});
  record(item,"记录实验「"+fields.title+"」",at);
}

const kinds=["支持","反对","待判断"];
export function addEvidence(data,hypothesis,{id,kind,note,quote,work,online=false,at=Date.now()}){
  const item=current(data,hypothesis);
  if(!kinds.includes(kind))throw Error("请选择证据立场。");
  const title=work?work.title:note.title;
  const row={id,title,kind,updated:at};
  if(work){
    if(!safeUrl(work.url))throw Error("来源网址无效。");
    if(item.evidence?.some(e=>e.url===work.url)){
      if(online)return;
      throw Error("这份资料已收录。");
    }
    row.url=work.url;
    row.excerpt=work.excerpt;
  }else{
    if(!quote?.trim()||!note.body.includes(quote))throw Error("请引用所选资料中的原文。");
    row.source={id:note.id,version:note.version,quote};
  }
  (item.evidence??=[]).push(row);
  record(item,(online?"收录联网证据":"添加"+kind+"证据")+"「"+title+"」",at);
}

export function reviseEvidence(data,hypothesis,id,kind,at=Date.now()){
  const item=current(data,hypothesis),row=item.evidence?.find(e=>e.id===id);
  if(!row||!kinds.includes(kind))throw Error("证据已变更，请重新查看。");
  record(item,"「"+row.title+"」从"+row.kind+"改为"+kind,at);
  Object.assign(row,{kind,updated:at});
}

export function acceptSignal(data,{hypothesis,note,quote,kind,id,key,docs}){
  const target=current(data,hypothesis.id);
  if(target.status!=="待验证"||target.text!==hypothesis.text||
    target.evidence?.some(e=>e.source?.id===note.id))throw Error("假设或证据已变化。");
  addEvidence(data,hypothesis.id,{id,kind,note,quote});
  data.actions[key]={state:"read"};
  // 手动判断的反证保留在历史中，不再要求立即处理同一条记录。
  const doc=docs.find(v=>v.id===target.doc);
  if(kind==="反对"&&doc)data.actions[["假设出现反证",doc.id,doc.version,target.id,id].join(":")]={state:"read"};
}
