// 书签仅记录段落序号和相对偏移，不记录正文。章节变化时可退回百分比。
const storageKey=(identity,name)=>"reading:"+JSON.stringify([identity,name]);
export function moveBookmark(identity,from,to){
  if(from===to)return;
  try{
    const key=storageKey(identity,from),saved=localStorage.getItem(key);
    if(saved)localStorage.setItem(storageKey(identity,to),saved);
    localStorage.removeItem(key);
  }catch{}
}
export function trackReading(identity,n,view,root,raw,controls){
  const key=storageKey(identity,n.name);
  let point={},timer,frame,dirty=false;
  try{
    point=JSON.parse(localStorage.getItem(key))||{};
  }catch{}
  const status=document.createElement("small");
  controls.append(status);
  const top=()=>view.getBoundingClientRect().top;
  const blocks=()=>root.querySelector(".read").children;
  const height=()=>view.scrollHeight-view.clientHeight;
  const rendered=()=>raw.textContent==="查看原文";
  function display(){
    status.hidden=height()<=2||!rendered();
    status.textContent="阅读进度 "+Math.round(100*(point.ratio||0))+"%";
  }
  function save(){
    if(!dirty)return;
    try{localStorage.setItem(key,JSON.stringify(point));dirty=false;}catch{}
  }
  function capture(){
    if(!root.isConnected||!rendered()||height()<=2)return;
    const items=blocks(),y=top();
    let index=-1;
    for(let i=0;i<items.length;i++){
      if(items[i].getBoundingClientRect().top>y+8)break;
      index=i;
    }
    point={ratio:Math.max(0,Math.min(1,view.scrollTop/height())),index,
      offset:index<0?0:y-items[index].getBoundingClientRect().top,version:n.version};
    display();dirty=true;
    clearTimeout(timer);timer=setTimeout(save,160);
  }
  function restore(){
    if(!root.isConnected)return;
    display();
    if(!rendered()||height()<=2)return;
    const anchor=blocks()[point.index];
    const target=anchor&&point.version===n.version&&point.ratio<0.999
      ?view.scrollTop+anchor.getBoundingClientRect().top-top()+point.offset
      :(point.ratio||0)*height();
    if(Math.abs(view.scrollTop-target)>1)view.scrollTop=target;
  }
  function resize(){cancelAnimationFrame(frame);frame=requestAnimationFrame(restore);}
  const observer=new ResizeObserver(resize);
  observer.observe(view);observer.observe(root);
  view.addEventListener("scroll",capture);
  raw.addEventListener("click",restore);
  restore();
  return ()=>{
    clearTimeout(timer);cancelAnimationFrame(frame);save();observer.disconnect();
    view.removeEventListener("scroll",capture);raw.removeEventListener("click",restore);
  };
}
