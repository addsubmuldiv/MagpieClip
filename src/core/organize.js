import {key,split} from "../library/notes.js";

// 快捷摘录、批量预览和后台任务使用相同的发送上限，解析仍由原文校验器负责。
export function createOrganizer({send,metadataPrompt,parseMetadata}){
  async function suggest(text,options,signal,onProgress,model,onOutput){
    const output=await send({model,task:options.polish?"polish":"organize",signal,onProgress,messages:[
      {role:"system",content:metadataPrompt(options)},
      {role:"user",content:Array.from(text.slice(0,32000)).slice(0,16000).join("")}
    ]});
    onOutput?.(output);
    try{return parseMetadata(output,text,options);}
    catch{throw Object.assign(Error("整理结果格式无效"),{partial:output});}
  }
  async function generate(note,options,model,signal,onProgress,onOutput){
    const data=await suggest(note.body,options,signal,onProgress,model,onOutput);
    return changesFor(note,options,data);
  }
  return {suggest,generate};
}

function changesFor(note,options,data){
  const changes={};
  if(options.title&&data.title&&data.title!==note.title)changes.title=data.title;
  if(options.summary&&data.summary&&(data.summary!==note.summary||options.position!==(note.summaryPosition||"top"))){
    changes.summary=data.summary;
    changes.summaryPosition=options.position;
  }
  if((options.layout||options.polish||options.bold||options.highlight)&&data.body&&data.body!==note.body)changes.body=data.body;
  if(options.tags&&data.tags?.length){
    const tags=Array.isArray(note.tags)?note.tags:split(note.tags||"");
    const known=new Set(tags.map(key)),more=data.tags.filter(tag=>!known.has(key(tag)));
    if(more.length)changes.tags=[...tags,...more];
  }
  return changes;
}
