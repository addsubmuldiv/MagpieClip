export function richText(parent:HTMLElement,raw:string,options?:{
  files?:string[]; photo?:(src:string,alt:string)=>HTMLElement;
  open?:(url:string)=>void; used?:Set<number>;
}): Set<number>|undefined;
