import {autoKey} from "../shared/organizeOptions.js";
import {createPermissions} from "../core/permissions.js";
import {createCapture} from "../core/capture.js";
export {permissionsKey} from "../core/permissions.js";

const storage=()=>localStorage;
export const {readPermissions,savePermissions,pauseDelivery,permissions}=createPermissions({storage,autoKey});

export async function textDigest(value){
  const text=value.replace(/\r\n/g,"\n").trim();
  if(!crypto.subtle)return (await import("@tauri-apps/api/core")).invoke("research_digest",{text});
  const bytes=new TextEncoder().encode(text);
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(digest), v=>v.toString(16).padStart(2,"0")).join("");
}

export const {prepareJob,saveCapture}=createCapture({
  storage,policy:permissions,textDigest,
  save:async args=>(await import("@tauri-apps/api/core")).invoke("save_clip",args)
});
