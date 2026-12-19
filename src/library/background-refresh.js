// 合并一轮同步中的多次通知。只在有更新待显示时等待，避免常驻空轮询。
// 网络读取期间也可能打开编辑器，所以提交结果前还要检查一次。
export function backgroundRefresh(blocked,load,schedule=setTimeout){
  let pending=false,running=false;
  function canApply(){
    if(!blocked())return true;
    pending=true;
    return false;
  }
  async function flush(){
    try{
      if(blocked())return;
      pending=false;
      await load(canApply);
    }finally{
      if(pending)schedule(flush,500);
      else running=false;
    }
  }
  return ()=>{
    pending=true;
    if(running)return;
    running=true;
    schedule(flush,200);
  };
}
