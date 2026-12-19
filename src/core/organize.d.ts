import type {metadataPrompt,parseMetadata} from "../shared/clipMetadata";
import type {requestAI,AiProgress} from "../shared/aiRequest.js";
import type {OrganizeOptions} from "../shared/organizeOptions.js";

type Model=Parameters<typeof requestAI>[0]["model"];
type Note={body:string;title:string;tags:string|string[];summary?:string;summaryPosition?:string};
export function createOrganizer(host:{
  send:(options:Parameters<typeof requestAI>[0])=>Promise<string>;
  metadataPrompt:typeof metadataPrompt;parseMetadata:typeof parseMetadata;
}):{
  suggest:(text:string,options:OrganizeOptions,signal:AbortSignal,onProgress:(p:AiProgress)=>void,
    model?:Model,onOutput?:(raw:string)=>void)=>Promise<ReturnType<typeof parseMetadata>>;
  generate:(note:Note,options:OrganizeOptions,model:Model,signal:AbortSignal,
    onProgress?:(p:AiProgress)=>void,onOutput?:(raw:string)=>void)=>Promise<Partial<Note>>;
};
