// 同步只依赖存储状态、宿主提供的操作和通知。只使用本地库时无需同步服务。
export const disconnected=status=>status.nas==="offline"||status.nas==="login";
export const readOnly=status=>!!status.readonly||status.mode==="nas"&&disconnected(status);

export function createSync({storage,refresh,requestRefresh,changed,completed}){
  let state={},dir="",issues=[],count=0,failed=false,progress=null,manual=null,epoch=0;
  const context=()=>({dir,identity:state.identity});
  const current=target=>!!state.identity&&target.dir===dir&&target.identity===state.identity;
  const dual=()=>!!state.mode?.endsWith("First");
  const offline=()=>disconnected(state);
  const incomplete=()=>failed||offline()||state.nas==="partial"||!!issues.length;
  const frozen=()=>failed||readOnly(state);
  function reset(){
    epoch++;state={};dir="";issues=[];count=0;failed=false;manual=null;progress=null;
  }
  function update(result){
    const moved=result.status.identity!==state.identity||result.dir!==dir;
    if(moved)reset();
    state={...result.status};dir=result.dir;failed=false;
    count=result.rows.filter(n=>!n.trash&&n.name.startsWith("local:")).length;
    issues=[...(result.errors||[])];
    if(result.skipped)issues.push("有 "+result.skipped+" 项未能读取，请检查文件大小和访问权限。");
    changed();
    return moved;
  }
  function failure(error){
    failed=true;issues=[String(error)];changed();
  }
  async function finish(target,result){
    if(!current(target))return;
    progress=null;state.report=result;
    changed();completed(result);
    await refresh();
  }
  function sync(target){
    if(!current(target)||!dual()||progress||manual||failed||offline())throw Error("状态已变化，请重新查看。");
    return runSync(target,epoch);
  }
  async function runSync(target,token){
    manual=target;progress={};changed();
    try{
      let result;
      try{result={Ok:await storage.sync(target)};}
      catch(error){result={Err:String(error)};}
      if(token===epoch)await finish(target,result);
    }finally{if(token===epoch)manual=null;}
  }
  function onProgress(payload){
    if(payload.automatic||!current(payload))return;
    progress={done:payload.done,total:payload.total};
    changed(true);
  }
  function onFinished(payload){
    if(!payload.automatic){
      if(!manual)return finish(payload,payload.result);
      return;
    }
    if(!state.identity){requestRefresh();return;}
    if(!current(payload))return;
    state.report=payload.result;
    if(payload.lastSync!=null)state.lastSync=payload.lastSync;
    changed();
    if(payload.refresh||payload.result.Ok&&(offline()||failed||state.nas==="partial"))requestRefresh();
  }
  // 只有两个位置都读取完整，且仍处于同一次冲突，才可将缺失解释为删除。
  function canResolve(target,path,local,nas){
    return current(target)&&dual()&&!incomplete()&&!frozen()&&!progress&&
      !!state.report?.Ok?.conflicts.includes(path)&&!!(local||nas)&&(!local||!nas||local.version!==nas.version);
  }
  return {reset,update,failure,context,current,dual,offline,incomplete,frozen,sync,onProgress,onFinished,canResolve,
    get view(){return {state,issues,count,failed,progress};}};
}
