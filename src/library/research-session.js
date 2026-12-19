import {aiFailure} from "../shared/aiResult.js";

// 每次确认发送对应一个会话。仅在当前知识库打开期间保留，切库或主动移除即销毁。
// 不保存模型凭据，也不持有页面元素。重试仍须重新确认接收方和检查最新的资料范围。
export function createResearchSession({question,valid}){
  let state={question,phase:"preview"},request;
  const current=()=>state.phase!=="removed"&&valid();
  return {
    get state(){return state;},
    current,
    begin(){
      if(!["preview","failed"].includes(state.phase)||!current())return null;
      request=new AbortController();
      state={question,phase:"running"};
      return request.signal;
    },
    async execute(signal,{model,instructions,input,plan},requestAI,onProgress,accept){
      if(!request||request.signal!==signal)return;
      let raw="";
      try{
        raw=await requestAI({model,messages:[
          {role:"system",content:instructions},{role:"user",content:JSON.stringify(input)}
        ],signal,timeout:plan?180000:60000,onProgress:value=>{
          if(request?.signal===signal)onProgress?.(value);
        }});
        if(request?.signal!==signal)return;
        try{accept?.(raw);}
        catch{throw Error("模型结果格式或引用无效");}
        this.finish(signal,raw);
      }catch(error){
        this.finish(signal,raw||error?.partial,aiFailure(error).message);
      }
      return state;
    },
    finish(signal,answer,error){
      if(!request||request.signal!==signal)return;
      request=null;
      state=error?{question,phase:"failed",partial:answer,error}:{question,phase:"complete",answer};
    },
    dispose(){
      state={phase:"removed"};
      request?.abort();
      request=null;
    }
  };
}

// 会话历史只记录经确认的资料和问题。宿主另行维护打开页面的方法，重试不会新增一条记录。
export function createSessionBook(){
  const records=new Map();
  function remember(task,{selection,refs=[],prior=[]},at=Date.now()){
    if(task.state.phase!=="running")return;
    const context=structuredClone({selection,refs,prior:prior.slice(-2)});
    records.set(task,{at,context});
  }
  function list(){
    return [...records].reverse().map(([task,{at}])=>({task,at,state:task.state}));
  }
  function remove(task){
    task.dispose();
    return records.delete(task);
  }
  function reset(){
    for(const task of records.keys())remove(task);
  }
  return {remember,list,remove,reset,context:task=>structuredClone(records.get(task)?.context)};
}
