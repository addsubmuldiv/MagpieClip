import {jobKey} from "./job-queue.js";

// 旧的 clip.auto 只授权打开窗口时处理选区。保存后处理、关联其他资料都必须重新授权。
export const permissionsKey="clip.permissions.v1";
const flags=["localOnly","organize","research","cross","network"];

// 部分宿主在首次访问存储时就可能抛错，读取授权失败时只允许本地操作。
export function createPermissions({storage,autoKey}){
  function readPermissions(){
    let raw;
    try {raw=JSON.parse(storage().getItem(permissionsKey)||"{}");}
    catch {return {localOnly:true,organize:false,research:false,cross:false,network:false};}
    return Object.fromEntries(flags.map(k=>[k,raw?.[k]===true]));
  }

  function savePermissions(value){
    storage().setItem(permissionsKey,JSON.stringify(Object.fromEntries(flags.map(k=>[k,value[k]===true]))));
  }

  // 保存服务变更前暂停自动发送。旧任务即使日后重开开关也需要单独确认，不能隐式换接收方。
  function pauseDelivery(tasks){
    if(!tasks.length)return false;
    const db=storage(),prefs=readPermissions();
    let changed=false;
    if(tasks.includes("organize")&&db.getItem(autoKey)==="yes"){
      db.setItem(autoKey,"no");
      changed=true;
    }
    for(const task of tasks){
      if(!prefs[task])continue;
      prefs[task]=false;
      if(task==="research")prefs.cross=false;
      changed=true;
    }
    if(changed)savePermissions(prefs);
    for(let i=0;i<db.length;i++){
      const key=db.key(i);
      if(!key?.startsWith(jobKey))continue;
      let job;
      try{job=JSON.parse(db.getItem(key));}catch{continue;}
      if(!job?.id||key!==jobKey+job.id||!tasks.some(t=>job[t]))continue;
      job.requiresApproval=true;
      job.problem="使用的服务已变更。请重新确认权限和模型后再发送。";
      job.action="settings";
      db.setItem(key,JSON.stringify(job));
      changed=true;
    }
    return changed;
  }

  function permissions(){
    const {localOnly,organize,research,cross,network}=readPermissions();
    let selection=false;
    try { selection=!localOnly && !organize && storage().getItem(autoKey)==="yes"; }
    catch { /* 无授权时仅使用本地规则 */ }
    return {selection,organize:!localOnly&&organize,research:!localOnly&&research,
      cross:!localOnly&&research&&cross,network:!localOnly&&network};
  }

  return {readPermissions,savePermissions,pauseDelivery,permissions};
}
