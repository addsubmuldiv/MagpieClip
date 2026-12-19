import type {ClipTemplate} from "../core/clip-format.js";
export interface OrganizeOptions {
  title:boolean; tags:boolean; summary:boolean; bold:boolean; highlight:boolean; layout:boolean; polish:boolean;
  position:"top"|"bottom"; density:"low"|"medium"|"high";
}
export function getOptions():OrganizeOptions;
export const autoKey:string;
export function saveOptions(options:OrganizeOptions):void;
export const organizeFields:Record<Exclude<keyof OrganizeOptions,"polish"|"position"|"density">,string>;
export function automatic():boolean;
export function setAutomatic(enabled:boolean):void;
export function templates():ClipTemplate[];
export function updateTemplate(items:ClipTemplate[],editing:string,value?:ClipTemplate):ClipTemplate[];
export function restoredTemplate(items:ClipTemplate[],raw:string):ClipTemplate|undefined;
