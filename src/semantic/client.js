// 与桌面窗口、目录和账号无关的快照接口。严禁传完整 note（含附件、原文头部和来源地址）。
const clean=value=>(value||"").replace(/data:[^,\s]*;base64,[a-z0-9+/=]+/gi,"");
function document({name,version,body,title,tags,thought,summary}){
  return {name,version,body:clean(body),title:clean(title),tags:(tags||[]).map(clean),thought:clean(thought),summary:clean(summary)};
}
function rootSnapshot({key,data:{rules,docs}}){
  const sources=new Map();
  function sourceGroup(url){
    if(!/^https?:\/\//i.test(url))return;
    if(!sources.has(url))sources.set(url,sources.size+1);
    return sources.get(url);
  }
  return {key,topics:rules.topics.map(({id,title,question,terms,exclude,auto,cross,skipIds})=>
    ({id,title,question,terms,exclude,auto,cross,skipIds})),
    docs:docs.filter(n=>!n.trash&&!n.raw?.trimStart().startsWith("<!-- magpieclip:research-report -->"))
      .map(({name,version,id,topicIds,rejected,dismissed,reviewed,sourceId,magpieDocument,magpieId,hints,source})=>
        ({name,version,id,topicIds,rejected,dismissed,reviewed,sourceId,magpieId,sourceGroup:sourceGroup(source),magpieDocument:!!magpieDocument,
          hints:hints?.map(({id})=>({id})),manual:Object.hasOwn(rules.assign||{},id)}))};
}
export function createClient(open){
  let identity="",revision=0,sequence=0,requestId=0,transport,queued;
  let state={phase:"idle",done:0,total:0},insights=new Map();
  const pending=new Map(),listeners=new Set(),updates=new Set();
  function status(phase,done=0,total=state.total){
    state={phase,done,total};
    for(const fn of listeners)fn(state);
  }
  function clear(){
    for(const resolve of pending.values())resolve([]);
    pending.clear();insights.clear();queued=undefined;
  }
  function fail(){
    transport?.terminate();transport=undefined;
    clear();status("error");
  }
  function send(message){
    try{transport.postMessage({revision,...message});}catch{fail();}
  }
  function receive(msg){
    if(msg.type==="error"&&msg.revision===undefined){fail();return;}
    if(msg.revision!==revision)return;
    switch(msg.type){
      case "ready":
        status("ready",state.total);
        if(queued){send(queued);queued=undefined;}
        break;
      case "progress":status("indexing",msg.done);break;
      case "hits":pending.get(msg.id)?.(msg.hits);pending.delete(msg.id);break;
      case "insights":
        if(msg.sequence!==sequence)return;
        insights=new Map(msg.results.map(result=>[result.name,result]));
        for(const fn of updates)fn();
        break;
      case "error":fail();break;
    }
  }
  return {
    status:()=>state,
    subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
    onInsights(fn){updates.add(fn);return ()=>updates.delete(fn);},
    replace(next,notes){
      revision++;clear();
      const documents=next?notes.filter(n=>!n.trash).map(document):[];
      if(next!==identity||!documents.length){transport?.terminate();transport=undefined;}
      identity=next;
      if(!documents.length){status("idle",0,0);return;}
      status("indexing",0,documents.length);
      try{
        transport??=open(receive,fail);
        send({type:"replace",documents});
      }catch{fail();}
    },
    search(query){
      if(!query||state.phase!=="ready")return Promise.resolve([]);
      return new Promise(resolve=>{
        const id=++requestId;
        pending.set(id,resolve);send({type:"search",id,query});
      });
    },
    // 只交给内核限定后的名称和版本。普通搜索命中的标题、标签和摘要不能作为引文。
    citations(query,docs){
      if(!docs.length||state.phase!=="ready")return Promise.resolve([]);
      return new Promise(resolve=>{
        const id=++requestId;
        pending.set(id,resolve);
        send({type:"citations",id,query,docs:docs.map(({name,version})=>({name,version}))});
      });
    },
    research(key,roots){
      if(key!==identity||!transport)return;
      insights.clear();sequence++;
      const message={type:"research",sequence,roots:roots.filter(r=>r.data&&!r.error&&!r.busy).map(rootSnapshot)};
      if(state.phase==="ready")send(message);
      else queued=message;
    },
    insights(name,version){
      const entry=insights.get(name);
      return entry&&entry.version===version?entry:{links:[],hints:[]};
    }
  };
}
