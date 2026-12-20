import { useEffect, useMemo, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { usePushPage } from "./navigation";
import { tap } from "./haptics";
import { RichArticle } from "./RichBody";
import { SourceActions, webSource } from "./SourceActions";
import type { Entry } from "./inbox";
import { sources } from "./projectSources";
import { combineNotes, readableLine } from "./personalFeed.js";

type Article=Pick<Entry,"body"|"title"> & Partial<Pick<Entry,"thought"|"images"|"source"|"summary">>;
export function PersonalReader({note,scope,back,project=false,quote=""}:{
  note:Article;scope?:string;back:()=>void;project?:boolean;quote?:string;
}){
  const nav=usePushPage(back);
  const source=note.source||"";
  const only=!!webSource(source)&&source===note.body.trim();
  const title=readableLine(note.title);
  const first=note.body.trimStart().split("\n",1)[0];
  const heading=/^#{1,6}\s/.test(first)&&readableLine(first)===title;
  return <main className="detail overlay personal-reader" aria-label="阅读记录" ref={nav.page}>
    <header><button onClick={tap(nav.dismiss)} aria-label={project?"返回项目":"返回知识库"}><ArrowLeft size={22}/></button>
      <strong>{scope?"个人库":"记录"}</strong><span/></header>
    {title&&!heading&&note.title!==source&&<h1>{title}</h1>}
    {note.thought&&<section className="reader-thought"><small>我的想法</small>
      <RichArticle note={{body:note.thought}}/></section>}
    {note.summary&&<details className="reader-summary"><summary>摘要</summary>
      <RichArticle note={{body:note.summary}}/></details>}
    <RichArticle note={note} scope={scope} onlyLink={only} quote={quote}/>
    {source&&<SourceActions source={source} only={only}/>}
  </main>;
}

// 不改变用户的离线下载设置。账号切换后立即隐藏旧库，过时请求不能覆盖当前结果。
export function usePersonalFeed(local:Entry[],scope?:string,revision?:string|null){
  const [batch,set]=useState<{scope:string;notes:Entry[]}>();
  const [problem,warn]=useState("");
  const [refresh,bump]=useState(0);
  useEffect(()=>{
    if(!scope){set(undefined);warn("");return;}
    if(!revision)return;
    let active=true;
    warn("");
    void sources(scope,true).then(({rows})=>{
      if(!active)return;
      const notes=rows.map(n=>({...n,id:n.name,memoryVersion:n.version,remoteScope:scope}));
      set({scope,notes});
    }).catch(()=>{if(active)warn(scope);});
    return ()=>{active=false;};
  },[scope,revision,refresh]);
  const notes:Entry[]=useMemo(()=>batch&&batch.scope===scope?combineNotes(local,batch.notes):local,[local,batch,scope]);
  return {notes,error:!!scope&&problem===scope,retry:()=>bump(n=>n+1)};
}
