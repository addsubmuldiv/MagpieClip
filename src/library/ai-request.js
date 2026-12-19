import {desktop as host} from "../desktop/library.js";
import {createOrganizer} from "../core/organize.js";
import {metadataPrompt,parseMetadata} from "../shared/clipMetadata";
import {libraryTransport} from "../desktop/ai";
import {requestAI as run} from "../shared/aiRequest.js";
export {describeProgress} from "../shared/aiRequest.js";

export function requestAI(options,transport=libraryTransport){
  return run(options,transport);
}

// 桌面设置和模型调用留在适配器。问答弹窗也可使用宿主注入的同形服务。
export const desktopResearchAI={
  model:()=>host.model("research"),
  settings:()=>host.settings("model"),
  request:options=>requestAI({...options,task:"research"})
};

export const {generate}=createOrganizer({send:requestAI,metadataPrompt,parseMetadata});
