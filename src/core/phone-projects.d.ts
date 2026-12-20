import type {Note} from "./deep.js";
export const phoneScope:string;
export function phoneProjects(storage:Storage,read:()=>Promise<Note[]>,hash:(s:string)=>Promise<string>,removeRecords:(rows:{name:string;version:string}[])=>Promise<unknown>):(data:object)=>Promise<unknown>;
