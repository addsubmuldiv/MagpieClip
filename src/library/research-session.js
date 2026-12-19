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
