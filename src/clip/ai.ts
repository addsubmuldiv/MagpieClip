import {Channel,invoke} from "@tauri-apps/api/core";
import {requestAI,type AiProgress,type AiTransport} from "../shared/aiRequest.js";
import {metadataPrompt,parseMetadata} from "../shared/clipMetadata";
import type {OrganizeOptions} from "../shared/organizeOptions.js";
import type {AiEvent} from "../shared/types";

// 快捷摘录按任务选择服务，和研究页使用同一套请求生命周期和错误处理。
const transport:AiTransport={
  start({request,task,messages},receive){
    const channel=new Channel<AiEvent>();
    channel.onmessage=receive;
    return invoke("ai_chat",{request,task,messages,providerId:null,channel});
  },
  cancel:request=>invoke("ai_cancel",{request})
};

export async function suggestMetadata(text:string,prefs:OrganizeOptions,signal:AbortSignal,onProgress:(p:AiProgress)=>void){
  const output=await requestAI({
    task:prefs.polish?"polish":"organize",signal,onProgress,
    messages:[
      {role:"system",content:metadataPrompt(prefs)},
      {role:"user",content:Array.from(text.slice(0,32000)).slice(0,16000).join("")}
    ]
  },transport);
  try{return parseMetadata(output,text,prefs);}
  catch{throw Object.assign(Error("整理结果格式无效"),{partial:output});}
}
