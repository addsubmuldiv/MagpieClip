import {invoke} from "@tauri-apps/api/core";

// 只在当前知识库保留有限的缩略图。读取中的同一文件共享一次请求。
const thumbs=new Map(),recent=new Map(),pending=new Map();
let generation=0;
export function clearAttachments(){
  generation++;
  thumbs.clear();
  recent.clear();
  pending.clear();
}
const imageKey=(note,file)=>note.name.split(":")[0]+":"+file;
function source(note,file){
  if(file.startsWith("data:"))return Promise.resolve(file);
  const key=imageKey(note,file);
  if(recent.has(key))return Promise.resolve(recent.get(key));
  if(!pending.has(key)){
    const request=invoke("library_attachment",{name:note.name,file}).then(url=>{
      // 仅保留最近两张原图，避免同一笔记切换布局或筛选时反复下载。
      if(pending.get(key)===request){
        recent.set(key,url);
        if(recent.size>2)recent.delete(recent.keys().next().value);
      }
      return url;
    }).finally(()=>{
      if(pending.get(key)===request)pending.delete(key);
    });
    pending.set(key,request);
  }
  return pending.get(key);
}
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
  const img=document.createElement("img"),epoch=generation;
  img.alt="正在加载图片…";
  if(!small)img.className="original";
  const fail=()=>{img.alt="图片不可用，请检查附件或连接后刷新";};
  img.onerror=fail;
  waiting.set(img,async()=>{
    try{
      if(!img.isConnected||epoch!==generation)return;
      const cache=small&&!file.startsWith("data:")&&imageKey(note,file);
      let url=cache&&thumbs.get(cache);
      if(!url){
        url=await source(note,file);
        if(small)url=await thumbnail(url);
        if(epoch!==generation)return;
        if(cache){
          thumbs.set(cache,url);
          if(thumbs.size>96)thumbs.delete(thumbs.keys().next().value);
        }
      }
      img.alt=small?"缩略图":"摘录原图";
      img.src=url;
    }catch{fail();}
  });
  observer.observe(img);
  return img;
}
