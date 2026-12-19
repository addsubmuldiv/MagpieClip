// 宿主只需提供一个按请求编号收发事件、取消请求的接口。状态计时和结果回收不依赖窗口。
const uid=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
export function requestAI({model,task,messages,signal,timeout=60000,onProgress,requestId},transport){
  return new Promise((resolve,reject)=>{
    const request=requestId??uid(),start=Date.now();
    let finished=false,output="",phase="等待模型响应",timer,tick,started;
    const progress=()=>onProgress?.({phase,characters:output.length,seconds:Math.floor((Date.now()-start)/1000)});
    function finish(error,cancel=false){
      if(finished)return;
      finished=true;
      clearTimeout(timer);clearInterval(tick);
      signal?.removeEventListener("abort",stop);
      // IPC 返回时宿主才注册好取消句柄。UI 立即结束，取消在注册后发出，避免竞态。
      if(cancel)queueMicrotask(()=>started?.then(()=>transport.cancel(request)).catch(()=>{}));
      if(error){
        const e=error instanceof Error?error:Error(String(error));
        e.partial=output;
        reject(e);
      }else resolve(output);
    }
    function stop(){finish(Error("已停止"),true);}
    function receive(event){
      if(finished)return;
      const previous=phase;
      if(event.type==="thinking"&&!output)phase="正在推理";
      if(event.type==="delta"){
        phase="正在接收结果";
        output+=event.content;
        if(output.length>64000){
          output=output.slice(0,64000);
          finish(Error("生成内容太长"),true);
          return;
        }
      }
      if(phase!==previous)progress();
      if(event.type==="error")finish(Error(event.message||"生成失败"));
      if(event.type==="done")finish(output.trim()?null:Error("模型未返回内容"));
    }
    if(signal?.aborted){finish(Error("已停止"));return;}
    signal?.addEventListener("abort",stop,{once:true});
    timer=setTimeout(()=>finish(Error("请求超时"),true),timeout);
    tick=setInterval(progress,1000);
    progress();
    if(finished)return;
    try{
      started=Promise.resolve(transport.start({request,task,provider:model?.id,model:model?.model,destination:model?.destination,messages},receive));
      started.catch(err=>finish(err||Error("生成失败")));
    }catch(err){finish(err);}
  });
}

export function describeProgress({phase,characters,seconds}){
  return phase+" · "+seconds+" 秒"+(characters?" · 已收到 "+characters+" 字":"");
}
