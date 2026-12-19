import {Channel,invoke} from "@tauri-apps/api/core";
import type {AiTransport} from "../shared/aiRequest.js";
import type {AiEvent} from "../shared/types";

// 摘录按任务读取本机设置，知识库传递用户确认过的模型与目标地址。两种命令不能互换。
export const clipTransport:AiTransport={
  start({request,task,messages},receive){
    const channel=new Channel<AiEvent>();
    channel.onmessage=receive;
    return invoke("ai_chat",{request,task,messages,providerId:null,channel});
  },
  cancel:request=>invoke("ai_cancel",{request})
};

export const libraryTransport:AiTransport={
  start(args,receive){
    const channel=new Channel<AiEvent>();
    channel.onmessage=receive;
    return invoke("library_generate",{...args,channel});
  },
  cancel:request=>invoke("library_cancel",{request})
};
