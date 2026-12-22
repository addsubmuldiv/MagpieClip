import {invoke} from "@tauri-apps/api/core";

export async function textDigest(value){
  const text=value.replace(/\r\n/g,"\n").trim();
  if(!crypto.subtle)return invoke("research_digest",{text});
  const bytes=new TextEncoder().encode(text);
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(digest), v=>v.toString(16).padStart(2,"0")).join("");
}

export const modelFor=task=>invoke("library_model",{task});
export const save=args=>invoke("save_clip",args);
