import {invoke} from "@tauri-apps/api/core";
import {getOptions} from "../shared/organizeOptions.js";
import {permissions,textDigest} from "../clip/permissions.js";
import {createJobs} from "../core/jobs.js";
import {requestAI} from "./ai-request.js";
import {generate} from "./organize.js";

// 桌面上队列只存入本机偏好区。模型、存储和可选 NAS 的调用不进入队列内核。
export function desktopJobs(manage){
  return callbacks=>createJobs({...callbacks,
    send:requestAI,generate,storage:localStorage,policy:permissions,textDigest,optionsFor:getOptions,
    modelFor:task=>invoke("library_model",{task}),
    submitResearch:args=>invoke("service_analyze",args),
    saveNote:manage
  });
}
