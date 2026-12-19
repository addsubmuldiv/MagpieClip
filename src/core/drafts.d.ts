type Fields=Record<string,string>;
type DraftKey={id:string;identity:string};
export type Entry=DraftKey & {name:string;version:string;values:Fields};
export type Options={enabled:boolean;identity:string};

export function createDraftWriter(input:{
  id:string;name?:string;version?:string;recovered?:boolean;
  data:()=>Fields;scope:()=>Promise<Options>;
  store:(record:Entry & {updated:number})=>Promise<void>;
  remove:(key:DraftKey)=>Promise<void>;notify:(message:string)=>void;
  schedule?:(callback:()=>void,ms:number)=>number;cancel?:(timer:number)=>void;
}):{changed():void;clear():Promise<void>;keep():Promise<void>;flush():Promise<void>;readonly dirty:boolean};
