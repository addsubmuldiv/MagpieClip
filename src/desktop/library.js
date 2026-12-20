import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {desktopLibrary} from "../library/desktop-library.js";
import {researchGateway} from "../library/research-gateway.js";

// 桌面专属的命令、事件名只在这里与知识库的读写接口组装，不向页面暴露任意命令执行。
export const desktop={
  storage:desktopLibrary(invoke,listen),
  research:researchGateway(invoke),
  newClip:target=>invoke("new_clip",{target}),
  openUrl:url=>invoke("open_url",{url}),
  settings:page=>invoke("open_settings",{page}),
  model:task=>invoke("library_model",{task}),
  readAudio:(name,file)=>invoke("library_audio",{name,file}),
  readAttachment:(name,file)=>invoke("library_attachment",{name,file}),
  fetchResults:args=>invoke("search_work",args),
  cancelSearch:request=>invoke("cancel_search",{request}),
  submitResearch:args=>invoke("service_analyze",args),
  onStorageChanged:fn=>listen("storage-changed",fn),
  onClipsChanged:fn=>listen("clips-changed",fn),
};
