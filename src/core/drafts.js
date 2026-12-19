// 同一草稿只有一个写入队列。正式保存或放弃时等待已提交的写入，防止迟到的自动保存让草稿复活。
export function createDraftWriter({id,name="",version="",recovered=false,data,scope,store,remove,notify,
  schedule=setTimeout,cancel=clearTimeout}){
  let generation=0, written=0, dirty=recovered, timer=0, closed=false;
  let pending=Promise.resolve(), stored=recovered;
  if (recovered) notify("已恢复本机草稿");
  const write=async(serial)=>{
    const {identity,enabled}=await scope();
    if(closed||serial!==generation||!dirty)return;
    if(!enabled) throw Error("本机草稿已关闭，退出前请保存。");
    if(stored&&serial===written)return;
    await store({id,identity,name,version,values:data(),updated:0});
    written=serial;
    stored=true;
    if(serial===generation&&!closed)notify("草稿已存本机");
  };
  function flush(){
    cancel(timer);
    const serial=generation;
    const job=pending.then(()=>write(serial));
    pending=job.catch(err=>{
      if(serial===generation&&!closed)notify(String(err).replace(/^Error: /,""));
    });
    return job;
  }
  function changed(){
    if(closed)return;
    dirty=true;
    generation++;
    cancel(timer);
    notify("尚未保存");
    timer=schedule(()=>{void flush().catch(()=>{});},800);
  }
  async function clear(){
    cancel(timer);
    closed=true;
    await pending;
    if(stored) {
      try{await remove({id,identity:(await scope()).identity});}
      catch(e){closed=false;throw e;}
    }
    dirty=false;
    notify("");
  }
  async function keep(){
    do { await flush(); } while(dirty&&!closed&&written!==generation);
    if(!stored)throw Error("请先填写内容。");
    closed=true;
    cancel(timer);
  }
  return {changed,clear,keep,flush,get dirty(){return dirty;}};
}
