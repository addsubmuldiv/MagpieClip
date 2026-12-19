// 唯一依赖 WebView 的适配器。模型取自应用包，Worker 不访问存储、NAS 或外部服务。
export function openTransport(deliver,fail){
  const controller=new AbortController();
  let worker,startingWorker,closed=false,lastSnapshot;
  function spawn(){
    return new Promise((resolve,reject)=>{
      const w=startingWorker=new Worker(new URL("./worker.js",import.meta.url),{type:"module",name:"magpie-semantic"});
      const timeout=setTimeout(reject,5000);
      w.onerror=()=>{clearTimeout(timeout);reject();};
      w.onmessage=()=>{clearTimeout(timeout);resolve(w);};
      controller.signal.addEventListener("abort",()=>{clearTimeout(timeout);reject();},{once:true});
    });
  }
  async function start(){
    const res=await fetch(new URL("./potion-zh-en.bin",import.meta.url),{signal:controller.signal});
    if(!res.ok)throw Error();
    const bytes=await res.arrayBuffer();
    if(closed)return;
    try{
      worker=await spawn();
      if(closed)return;
      worker.onmessage=({data})=>{if(!closed)deliver(data);};
      worker.onerror=()=>{if(!closed)fail();};
      worker.postMessage({type:"init",model:bytes},[bytes]);
    }catch{
      startingWorker?.terminate();
      if(closed)return;
      // 某些 WebView 不允许从应用自定义协议启动 Worker，复用同一分时计算内核。
      const [{createEngine},{loadEncoder}]=await Promise.all([import("./engine.js"),import("./vectors.js")]);
      if(closed)return;
      const receive=createEngine(loadEncoder(new Uint8Array(bytes)),data=>{if(!closed)deliver(data);});
      worker={postMessage:data=>receive(data).catch(fail),terminate:()=>receive({type:"replace",revision:-1,documents:[]})};
    }
    worker.postMessage(lastSnapshot);
    lastSnapshot=undefined;
  }
  let starting=false;
  return {
    postMessage(data){
      if(worker)worker.postMessage(data);
      else{
        lastSnapshot=data;
        if(!starting){starting=true;start().catch(()=>{if(!closed)fail();});}
      }
    },
    terminate(){closed=true;controller.abort();(worker??startingWorker)?.terminate();}
  };
}
