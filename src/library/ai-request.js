import {Channel,invoke} from "@tauri-apps/api/core";
import {requestAI as run} from "../shared/aiRequest.js";
export {describeProgress} from "../shared/aiRequest.js";

const desktop={
  start(args,receive){
    const channel=new Channel();
    channel.onmessage=receive;
    return invoke("library_generate",{...args,channel});
  },
  cancel:request=>invoke("library_cancel",{request})
};

export function requestAI(options,transport=desktop){
  return run(options,transport);
}

// 桌面设置和模型调用留在适配器。问答弹窗也可使用宿主注入的同形服务。
export const desktopResearchAI={
  model:()=>invoke("library_model",{task:"research"}),
  settings:()=>invoke("open_settings",{page:"model"}),
  request:options=>requestAI({...options,task:"research"})
};
