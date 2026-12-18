export interface OrganizeOptions {
  title:boolean; tags:boolean; summary:boolean; bold:boolean; highlight:boolean; layout:boolean; polish:boolean;
  position:"top"|"bottom"; density:"low"|"medium"|"high";
}
export function getOptions():OrganizeOptions;
export const autoKey:string;
export function saveOptions(options:OrganizeOptions):void;
export const organizeFields:Record<Exclude<keyof OrganizeOptions,"polish"|"position"|"density">,string>;
