import { invoke } from "@tauri-apps/api/core";
import "./media.css";

const mac=/Mac/i.test(navigator.platform);
const maxSamples=16000*360;
const el=<K extends keyof HTMLElementTagNameMap>(tag:K,text="")=>{
  const e=document.createElement(tag); e.textContent=text; return e;
};
function action(name:string,run:()=>void){
  const b=el("button",name); b.type="button"; b.onclick=run; return b;
}
const stopTracks=(s?:MediaStream)=>s?.getTracks().forEach(t=>t.stop());
function panel(label:string){
  const dialog=el("dialog"),heading=el("header"),content=el("div"),status=el("p"),footer=el("footer");
  dialog.className="capture-media";
  dialog.setAttribute("aria-label",label); status.setAttribute("role","status");
  heading.append(el("strong",label),action("取消",()=>dialog.close()));
  dialog.append(heading,content,status,footer);
  document.body.append(dialog);dialog.showModal();
  dialog.addEventListener("close",()=>dialog.remove());
  return {dialog,content,status,footer};
}

export async function photograph(add:(file:File)=>void){
  const {dialog,content,status,footer}=panel("拍照");
  const video=el("video");
  video.muted=true;video.playsInline=true;
  content.append(video);
  let stream:MediaStream|undefined;
  dialog.onclose=()=>{stopTracks(stream);video.srcObject=null;};
  status.textContent="正在打开摄像头…";
  try{
    stream=await navigator.mediaDevices.getUserMedia({video:{width:{ideal:1920}},audio:false});
    if(!dialog.open)return stopTracks(stream);
    video.srcObject=stream;await video.play();
    status.textContent="";
    const take=action("拍照",()=>{
      const canvas=el("canvas");
      canvas.width=video.videoWidth;canvas.height=video.videoHeight;
      if(!canvas.width||!canvas.height){status.textContent="还没有画面，请稍后再试。";return;}
      canvas.getContext("2d")!.drawImage(video,0,0);
      video.pause();
      footer.replaceChildren(action("重拍",()=>{void video.play();footer.replaceChildren(take);}),
        action("使用照片",()=>{
          footer.replaceChildren();
          canvas.toBlob(blob=>{
            if(!dialog.open)return;
            if(!blob){status.textContent="未能读取照片，请重拍。";footer.append(take);return;}
            dialog.close();add(new File([blob],"photo.jpg",{type:"image/jpeg"}));
          },"image/jpeg",0.91);
        }));
    });
    footer.append(take);
  }catch{stopTracks(stream);status.textContent="无法打开摄像头，请检查权限或从文件添加图片。";}
}

// 统一为可离线回听的单声道 PCM，避免 Windows 生成 iPhone 不能直接播放的 WebM。
function wave(samples:Int16Array){
  const header=new ArrayBuffer(44),view=new DataView(header);
  const text=(at:number,s:string)=>[...s].forEach((c,i)=>view.setUint8(at+i,c.charCodeAt(0)));
  text(0,"RIFF");text(8,"WAVEfmt ");text(36,"data");
  for(const [at,v] of [[4,36+samples.byteLength],[16,16],[24,16000],[28,32000],[40,samples.byteLength]])view.setUint32(at,v,true);
  for(const [at,v] of [[20,1],[22,1],[32,2],[34,16]])view.setUint16(at,v,true);
  return new Blob([header,samples.slice().buffer],{type:"audio/wav"});
}
function asURL(blob:Blob){
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));reader.onerror=reject;reader.readAsDataURL(blob);
  });
}
export function voiceClips(root:HTMLElement,changed:()=>void,append:(text:string)=>void,report:(msg:string)=>void){
  const tracks:{url:string;row:HTMLElement}[]=[];
  const redraw=()=>{root.hidden=!tracks.length;changed();};
  function add(url:string,transcribe:boolean){
    const row=el("div"),player=el("audio"),status=el("small");
    const item={url,row};
    const bytes=Uint8Array.from(atob(url.split(",")[1]),c=>c.charCodeAt(0));
    player.src=URL.createObjectURL(new Blob([bytes],{type:"audio/wav"}));
    player.controls=true;player.preload="metadata";
    const retry=action("转写",async()=>{
      retry.disabled=true;status.textContent="正在本机转写，可先保存原音。";
      try{
        const text=await invoke<string>("clip_transcribe",{recording:url});
        if(!row.isConnected)return;
        append(text);status.textContent="已加入正文，可回听校对。";retry.hidden=true;
      }catch(e){status.textContent=String(e);retry.textContent="重新转写";}
      finally{retry.disabled=false;}
    });
    retry.hidden=!mac;
    const remove=action("移除",()=>{
      if(remove.textContent!=="确认移除"){remove.textContent="确认移除";remove.onblur=()=>{remove.textContent="移除";};return;}
      player.pause();URL.revokeObjectURL(player.src);
      tracks.splice(tracks.indexOf(item),1);row.remove();redraw();
    });
    row.append(player,retry,remove,status);root.append(row);root.hidden=false;tracks.push(item);
    if(mac&&transcribe)retry.click();
  }
  async function start(){
    const remaining=maxSamples-tracks.reduce((sum,t)=>sum+Math.ceil(t.url.length*3/8),0);
    if(tracks.length>=8||remaining<16000)return report("本条录音已达上限，请保存后新建。");
    const {dialog,content,status,footer}=panel("语音记录");
    const timer=el("strong","00:00"),meter=el("meter");
    meter.max=1;meter.setAttribute("aria-label","录音音量");content.append(timer,meter);
    let stream:MediaStream|undefined,context:AudioContext|undefined,node:ScriptProcessorNode|undefined;
    let count=0,signal=false,stopped=false;
    const samples=new Int16Array(remaining);
    function release(){
      if(node){node.onaudioprocess=null;node.disconnect();node=undefined;}
      stopTracks(stream);void context?.close();context=undefined;
    }
    dialog.onclose=release;
    status.textContent="正在打开麦克风…";
    const finish=action("停止录音",async()=>{
      if(stopped)return;
      stopped=true;release();finish.disabled=true;
      if(!signal||count<1600){
        status.textContent="没有录到声音，请检查麦克风后重试。";
        footer.replaceChildren(action("重新录音",()=>{dialog.close();void start();}));return;
      }
      try{
        const url=await asURL(wave(samples.subarray(0,count)));
        if(!dialog.open)return;
        dialog.close();add(url,true);redraw();
      }catch{status.textContent="未能保存原音，请重试。";finish.disabled=false;stopped=false;}
    });
    try{
      context=new AudioContext({sampleRate:16000});void context.resume();
      stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false});
      if(!dialog.open||!context)return stopTracks(stream);
      const source=context.createMediaStreamSource(stream);
      node=context.createScriptProcessor(4096,1,1);
      node.onaudioprocess=e=>{
        const data=e.inputBuffer.getChannelData(0);
        let peak=0;
        for(const value of data){
          if(count===remaining)break;
          const n=Math.max(-32768,Math.min(32767,Math.round(value*32768)));
          samples[count++]=n;peak=Math.max(peak,Math.abs(n));
        }
        signal ||= peak>0;
        meter.value=Math.min(1,peak/12000);
        const sec=Math.floor(count/16000);
        timer.textContent=[Math.floor(sec/60),sec%60].map(n=>String(n).padStart(2,"0")).join(":");
        status.textContent=sec>=2&&!signal?"暂时没有收到声音，请检查麦克风。":mac?"停止后保留原音，并在本机尝试转写。":"停止后可回听原音并补充文字。";
        if(count===remaining)finish.click();
      };
      source.connect(node);node.connect(context.destination);
      stream.getAudioTracks()[0].onended=()=>finish.click();
      footer.append(finish);status.textContent="正在录音…";
    }catch{release();status.textContent="无法录音，请检查麦克风和系统权限。";}
  }
  return {start,values:()=>tracks.map(t=>t.url),restore(raw:string){
    const urls=JSON.parse(raw);
    if(!Array.isArray(urls)||urls.length>8||urls.some(t=>!/^data:audio\/wav;base64,[A-Za-z0-9+/]+=*$/.test(t)))throw Error("草稿录音损坏，请保留原草稿。");
    for(const url of urls)add(url,false);
  }};
}
