export interface ClipData {
  title: string; body: string; source: string; tags: string; note: string; app: string; magpieId?:string; magpieOriginal?:string; summary?: string; summaryPosition?: "top"|"bottom"; recordings?: string[]; image?: string; images?: string[]; magpieDocument?: {name:string;title:string;created:string};
}
export interface ClipTemplate {
  name: string; domain: string; tags: string; pattern: string;
}

export function splitTags(raw:string):string[];
export function clipTitle(data:ClipData,hasAudio?:boolean):string;
export function formatNote(data:ClipData):string;
export function selectTemplate(templates:ClipTemplate[],source:string):ClipTemplate|undefined;
export function applyTemplate(t:ClipTemplate|undefined,data:ClipData):ClipData;
export function formatMobileNote(input:{
  capture: Pick<ClipData, "title"|"body"|"source"|"note"> & {id:string;created:string;count:number;audio?:string[];tags?:string;summary?:string;magpieOriginal?:string;magpieProjects?:string[]};
  files:string[];
}):string;
