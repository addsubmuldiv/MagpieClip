export const permissionsKey:string;
export function pauseDelivery(tasks:("organize"|"research")[]):boolean;
export type ClipPermissions={localOnly:boolean;organize:boolean;research:boolean;cross:boolean;network:boolean};
export function readPermissions():ClipPermissions;
export function savePermissions(value:ClipPermissions):void;
export function permissions():Omit<ClipPermissions,"localOnly">&{selection:boolean;network:boolean};
export function textDigest(value:string):Promise<string>;
export function prepareJob(id:string,scope:Promise<{identity:string}>,
  values:{title:string;tags:string;summary?:string;body:string},alreadyOrganized:boolean):Promise<string>;
export function saveCapture(input:{
  id:string;scope:Promise<{identity:string}>;values:import("../core/clip-format.js").ClipData;
  deep?:import("../core/deep.js").Job|false;suppressResearch?:boolean;
  original:string;destination:string;research:boolean;skipAI:boolean;alreadyOrganized:boolean;
}):Promise<{queueFailed:boolean}>;
