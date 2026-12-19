// 串行执行经过用户确认的批次。暂停只作用于下一条，取消时丢弃最后一条迟到的响应。
export async function* runBatch(items,{signal,wait,run}){
  let index=0;
  for(const item of items){
    if(signal.aborted)return;
    if(wait)await wait();
    if(signal.aborted)return;
    let result;
    try{result={item,value:await run(item,++index)};}
    catch(error){result={item,error};}
    if(signal.aborted)return;
    yield result;
  }
}
