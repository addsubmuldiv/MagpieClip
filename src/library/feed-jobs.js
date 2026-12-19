import {deviceStore} from "../desktop/storage.js";
import {desktop} from "../desktop/library.js";
import {getOptions} from "../shared/organizeOptions.js";
import {permissions,textDigest} from "../clip/permissions.js";
import {createJobs} from "../core/jobs.js";
import {requestAI,generate} from "./ai-request.js";

// 桌面上队列只存入本机偏好区。模型、存储和可选 NAS 的调用不进入队列内核。
export function desktopJobs(manage){
  return callbacks=>createJobs({...callbacks,
    send:requestAI,generate,storage:deviceStore,policy:permissions,textDigest,optionsFor:getOptions,
    modelFor:desktop.model,
    submitResearch:desktop.submitResearch,
    saveNote:manage
  });
}
