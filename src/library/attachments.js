import {invoke} from "@tauri-apps/api/core";
import {createAttachmentCache} from "../core/attachments.js";

const cache=createAttachmentCache({
  read:(name,file)=>invoke("library_attachment",{name,file}),thumbnail,
});
export const clearAttachments=cache.clear;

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
  if(!waiting.size||!records.some(r=>r.removedNodes.length))return;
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
