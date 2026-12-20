import {invoke} from "@tauri-apps/api/core";
import {readPermissions,textDigest} from "../clip/permissions.js";
import type {Model} from "../core/deep.js";

export async function researchModel():Promise<Model|null>{
  const policy=readPermissions();
  if(policy.localOnly)return null;
  const info=await invoke<{ready:boolean;model:string;id:string;destination:string}|null>("library_model",{task:"deepResearch"});
  if(!info?.ready)return null;
  return {...info,network:policy.network,recipient:await textDigest(JSON.stringify([info.id,info.destination,info.model]))};
}
