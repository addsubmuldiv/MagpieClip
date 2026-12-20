import {key,split} from "../library/notes.js";
import {classify} from "../library/research-engine.js";
export {mergeTopics} from "../library/research-engine.js";

// 这些操作只修改调用方提供的规则副本。持久化和版本检查由研究仓库统一执行。
export function updateTopic(rules,docs,{id,title,question="",terms="",exclude="",auto=true,cross=true,history=true,suggestion}){
  const previous=rules.topics.find(t=>t.id===id);
  title=title.trim();
  if(!title)throw Error("请填写项目名称。");
  if(rules.topics.some(t=>t.id!==id&&key(t.title)===key(title)))throw Error("该项目已存在。");
  const topic={...previous,id,title,question:question.trim(),terms:split(terms),exclude:split(exclude),auto,cross};
  if(!previous&&!history)topic.skipIds=docs.map(n=>n.id);
  // 关闭自动归类时保留已归入的资料。手动指定由 assign 独立管理。
  if(!auto)topic.includeIds=docs.filter(n=>previous?n.directIds.includes(id):
    history&&classify(n,[{...topic,auto:true}]).length).map(n=>n.id);
  if(suggestion)(rules.ignored??=[]).push(suggestion);
  if(previous)rules.topics=rules.topics.map(t=>t.id===id?topic:t);
  else rules.topics.push(topic);
}

export function removeTopic(rules,topicId,expectedTitle){
  if(expectedTitle!==undefined){
    const current=rules.topics.find(t=>t.id===topicId);
    if(!current||current.title!==expectedTitle)throw Error("项目已变化，请刷新后重试。");
  }
  rules.topics=rules.topics.filter(t=>t.id!==topicId);
  for(const [id,ids] of Object.entries(rules.assign)){
    if(!ids.includes(topicId))continue;
    rules.assign[id]=ids.filter(t=>t!==topicId);
    if(!rules.assign[id].length)delete rules.assign[id];
  }
}

export function assignTopics(rules,id,chosen,fromCapture=false){
  if(chosen==null&&fromCapture)rules.autoIds=[...new Set([...(rules.autoIds||[]),id])];
  else if(rules.autoIds)rules.autoIds=rules.autoIds.filter(other=>other!==id);
  // 空数组是人工指定「不归类」，只有移除指定才恢复自动匹配。
  if(chosen==null)delete rules.assign[id];else rules.assign[id]=[...chosen];
  if(rules.rejected)delete rules.rejected[id];
  if(rules.classified)delete rules.classified[id];
}

export function addClaim(rules,{id,text,kind,refs}){
  text=text.trim();
  if(!text)throw Error("请填写观点。");
  if(!refs.length)throw Error("请逐字引用对应正文中的证据。");
  const sources=refs.map(({note,quote})=>{
    quote=quote.trim();
    if(!quote||!note.body.includes(quote))throw Error("请逐字引用对应正文中的证据。");
    return {id:note.id,version:note.version,quote};
  });
  (rules.claims??=[]).push({id,kind:kind?"AI 推断 · "+kind:"个人观点",text,sources});
}
