import type {AiEvent,ChatMessage} from "./types";

export interface AiProgress {phase:string;characters:number;seconds:number}
export interface AiTransport {
  start(input:{request:string;task:string;messages:ChatMessage[];provider?:string;model?:string;destination?:string},receive:(event:AiEvent)=>void):Promise<unknown>;
  cancel(request:string):Promise<unknown>;
}
export function requestAI(options:{
  requestId?:string;task:string;messages:ChatMessage[];signal?:AbortSignal;timeout?:number;
  model?:{id:string;model:string;destination?:string};onProgress?:(p:AiProgress)=>void;
},transport:AiTransport):Promise<string>;
export function describeProgress(p:AiProgress):string;
