import {autoKey} from "../shared/organizeOptions.js";

// 旧的 clip.auto 只授权打开窗口时处理选区。保存后处理、关联其他资料都必须重新授权。
export const permissionsKey="clip.permissions.v1";
const flags=["localOnly","organize","research","cross","network"];
export function readPermissions(){
  let raw;
  try {raw=JSON.parse(localStorage.getItem(permissionsKey)||"{}");}
  catch {return {localOnly:true,organize:false,research:false,cross:false,network:false};}
  return Object.fromEntries(flags.map(k=>[k,raw?.[k]===true]));
}

export function savePermissions(value){
  localStorage.setItem(permissionsKey,JSON.stringify(Object.fromEntries(flags.map(k=>[k,value[k]===true]))));
}

// 保存服务变更前暂停自动发送。旧任务即使日后重开开关也需要单独确认，不能隐式换接收方。
export function pauseDelivery(tasks){
  if(!tasks.length)return false;
  const prefs=readPermissions();
  let changed=false;
  if(tasks.includes("organize")&&localStorage.getItem(autoKey)==="yes"){
    localStorage.setItem(autoKey,"no");
    changed=true;
  }
  for(const task of tasks){
    if(!prefs[task])continue;
    prefs[task]=false;
    if(task==="research")prefs.cross=false;
    changed=true;
  }
  if(changed)savePermissions(prefs);
  for(let i=0;i<localStorage.length;i++){
    const key=localStorage.key(i);
    if(!key?.startsWith("magpieclip.job."))continue;
    let job;
    try{job=JSON.parse(localStorage.getItem(key));}catch{continue;}
    if(!job?.id||key!=="magpieclip.job."+job.id||!tasks.some(t=>job[t]))continue;
    job.requiresApproval=true;
    job.problem="使用的服务已变更。请重新确认权限和模型后再发送。";
    job.action="settings";
    localStorage.setItem(key,JSON.stringify(job));
    changed=true;
  }
  return changed;
}

export function permissions(){
  const {localOnly,organize,research,cross,network}=readPermissions();
  let selection=false;
  try { selection=!localOnly && !organize && localStorage.getItem(autoKey)==="yes"; }
  catch { /* 无授权时仅使用本地规则 */ }
  return {selection,organize:!localOnly&&organize,research:!localOnly&&research,
    cross:!localOnly&&research&&cross,network:!localOnly&&network};
}

export async function textDigest(value){
  const text=value.replace(/\r\n/g,"\n").trim();
  if(!crypto.subtle)return (await import("@tauri-apps/api/core")).invoke("research_digest",{text});
  const bytes=new TextEncoder().encode(text);
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(digest), v=>v.toString(16).padStart(2,"0")).join("");
}

// clips-changed 会先于 save_clip 返回。提交前写无正文的任务意图，库中必须找到对应 ID 和版本才可执行。
export async function prepareJob(id,scope,values,alreadyOrganized){
  const prefs=permissions();
  if(!values.body.trim() || (!prefs.research && (!prefs.organize || alreadyOrganized)))return "";
  const {identity}=await scope;
  if(!identity)throw Error("无法确定知识库");
  const title=values.title.trim()||values.body.trim().split(/\r?\n/)[0].slice(0,80);
  const [bodyHash,titleHash]=await Promise.all([textDigest(values.body),textDigest(title)]);
  const key="magpieclip.job."+id;
  localStorage.setItem(key,JSON.stringify({id,identity,created:Date.now(),bodyHash,titleHash,
    title:!values.title.trim(),tags:!values.tags.trim(),summary:!values.summary?.trim(),
    organize:prefs.organize&&!alreadyOrganized,research:prefs.research,cross:prefs.cross}));
  return key;
}
