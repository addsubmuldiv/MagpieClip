import {canResume,scopeDocuments} from "./research-query.js";
import {reportFromSnapshot,snapshotSources,parseReport,questionRequest} from "./research-report.js";

// 问答只保留本次送审的原句和版本。恢复时从当前知识库取正文，不依赖旧窗口或旧文档对象。
export function prepareQuestion({title,mode,selection,rows,prior,experiments,id}){
  const refs=snapshotSources(rows);
  const valid=root=>canResume(root,selection,refs,prior);
  const request=questionRequest(mode,title,rows,prior);
  function result(raw){
    const items=parseReport(raw,refs.length);
    const target=selection.mode==="current"?selection.topic:"";
    const claim=reportFromSnapshot({id:target},title,items,refs,experiments,id);
    return {items,claim};
  }
  function follow(claim,question){
    const turn={title,text:claim.text,sources:refs};
    return {selection,question,turns:[...prior,turn].slice(-2)};
  }
  return {title,selection,request,valid,result,follow,refs,prior};
}

export function locateCitation(root,selection,ref){
  if(!root?.data||root.busy||root.error)return null;
  // 已收录的跨课题报告可能引用另一课题，允许核对当前课题和仍允许跨课题使用的原文。
  const scopes=selection.mode==="history"?[{mode:"current",topic:selection.topic},{mode:"all"}]:[selection];
  let doc;
  for(const scope of scopes){
    doc=scopeDocuments(root.key,root.data,scope).find(n=>n.id===ref.id);
    if(doc)break;
  }
  if(!doc||doc.version!==ref.version||!ref.quote)return null;
  const start=doc.body.indexOf(ref.quote);
  return start<0?null:{title:doc.title,body:doc.body,start,end:start+ref.quote.length};
}
