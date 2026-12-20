import {desktop} from "../desktop/library.js";
import {createAttachmentCache} from "../core/attachments.js";

import {audioURL} from "../core/recordings.js";

const players=new Map();
const cache=createAttachmentCache({
  read:desktop.readAttachment,thumbnail,
});
export function clearAttachments(){cache.clear();for(const player of players.keys())release(player);}

async function thumbnail(url){
  const img=new Image();
  img.src=url;
  await img.decode();
  const scale=Math.min(1,320/img.naturalWidth,200/img.naturalHeight);
  const canvas=document.createElement("canvas");
  canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
  canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
  canvas.getContext("2d").drawImage(img,0,0,canvas.width,canvas.height);
  return canvas.toDataURL("image/png");
}
const waiting=new Map();
const observer=new IntersectionObserver(entries=>{
  for(const {target,isIntersecting} of entries){
    if(!isIntersecting)continue;
    observer.unobserve(target);
    waiting.get(target)?.();
    waiting.delete(target);
  }
},{rootMargin:"120px"});
// 列表和历史预览会整体重建，释放还未进入视口的旧节点。
new MutationObserver(records=>{
  if(!(waiting.size||players.size)||!records.some(r=>r.removedNodes.length))return;
  for(const player of players.keys())if(!player.isConnected)release(player);
  for(const img of waiting.keys())if(!img.isConnected){
    observer.unobserve(img);
    waiting.delete(img);
  }
}).observe(document,{childList:true,subtree:true});

export function attachmentImage(note,file,small=false){
  const img=document.createElement("img"),epoch=cache.generation;
  img.alt="正在加载图片…";
  if(!small)img.className="original";
  const fail=()=>{img.alt="图片不可用，请检查附件或连接后刷新";};
  img.onerror=fail;
  waiting.set(img,async()=>{
    try{
      if(!img.isConnected||epoch!==cache.generation)return;
      const url=await cache.get(note.name,file,small);
      if(!url||!img.isConnected||epoch!==cache.generation)return;
      img.alt=small?"缩略图":"摘录原图";
      img.src=url;
    }catch{if(epoch===cache.generation)fail();}
  });
  observer.observe(img);
  return img;
}

// 长录音只在用户选择回听后加载。换库或移除播放器会停止播放并释放内存。
function release(player){
  player.onerror=player.onplay=null;
  player.pause();
  player.removeAttribute("src");
  player.load();
  URL.revokeObjectURL(players.get(player));
  players.delete(player);
}

export function recordingPlayers(note){
  return (note.audio||[]).map((file,i)=>{
    const box=document.createElement("div"),load=document.createElement("button");
    const label="原始录音"+(note.audio.length>1?" "+(i+1):"");
    box.className="recording";
    load.type="button";
    load.className="link";
    load.textContent="▶ 回听"+label;
    box.append(load);
    load.onclick=async()=>{
      const epoch=cache.generation;
      load.disabled=true;
      load.textContent="正在读取录音…";
      const player=document.createElement("audio");
      const retry=()=>{
        if(players.has(player))release(player);
        load.textContent="录音暂时无法播放，点此重试";
        load.disabled=false;
        box.replaceChildren(load);
      };
      try{
        const data=await desktop.readAudio(note.name,file);
        if(!box.isConnected||epoch!==cache.generation)return;
        const url=audioURL(file,data);
        players.set(player,url);
        player.controls=true;
        player.setAttribute("aria-label",label);
        player.onerror=retry;
        player.onplay=()=>{for(const other of players.keys())if(other!==player)other.pause();};
        player.src=url;
        box.replaceChildren(label,player);
        player.play().catch(()=>{ /* 系统可能要求再次点击原生播放键 */ });
      }catch{retry();}
    };
    return box;
  });
}
