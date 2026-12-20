import type {Host,Model,Job} from "./deep.js";
export type Device={label?:string;role:"desktop"|"phone"|"nas";ready:boolean;model:string;at:number};
export type Config={
  localScope?:string;scope:()=>Promise<string>;model:()=>Promise<Model|null>;
  exchange:(id:string,data:object)=>Promise<unknown>;status?:(devices:Device[])=>void;
  beginRun?:(id:string)=>Promise<unknown>;endRun?:(id:string)=>Promise<unknown>;
  expired?:()=>boolean; permission?:(enabled:boolean)=>Promise<unknown>;
};
export type Plan={topic:string;revision:number;time:string;days:number[];zone:string;paused:boolean;next:number;status:string;owner?:string};
export type Archive={id:string;title:string;topic:string;model:string;finished:number;role:string;query:string;report:NonNullable<Job["report"]>};
export type Overview={nasManaged?:boolean;filesOnly?:boolean;drafts?:Plan[];online:Device[];plans:Plan[];topics:{id:string;title:string}[];history:Archive[];total:number};
export function scheduler(host:Pick<Host,"digest"|"send"|"fetch"|"done">&Config):{
 tick:()=>Promise<void>;scope:()=>Promise<string>;enabled:(scope:string)=>boolean;ready:(scope:string)=>Promise<Model|null>;
 setEnabled:(scope:string,on:boolean)=>Promise<void>;leave:()=>Promise<unknown>;
 request:(scope:string,op:string,data?:object)=>Promise<unknown>;
};
export type Scheduler=ReturnType<typeof scheduler>;
