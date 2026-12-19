// 只保存用户选定的宽度。窗口临时变窄时由 CSS 限制实际宽度，放大后还原。
const body=document.body;
const nav=body.querySelector("nav"),list=body.querySelector("main");
const layout=()=>["cards","table"].includes(body.dataset.layout)?body.dataset.layout:"list";
let active=null;

function divider(pane,name,min,label){
  const bar=document.createElement("div");
  bar.className="pane-divider "+name+"-divider";
  bar.tabIndex=0;
  bar.setAttribute("role","separator");
  bar.setAttribute("aria-orientation","vertical");
  bar.setAttribute("aria-label",label);
  bar.setAttribute("aria-valuemin",min);
  bar.title="拖动调整"+label+"，双击恢复默认，方向键微调";
  body.appendChild(bar);

  const prop="--"+name+"-choice";
  const key=()=>"library.width."+(pane===nav?"nav":layout());
  const width=()=>pane.getBoundingClientRect().width;
  const maximum=()=>Math.max(min,Math.floor(innerWidth-300-(pane===nav?
    Math.max(255,list.getBoundingClientRect().width):nav.getBoundingClientRect().width)));
  function restore(){
    let px;
    try{px=Number(localStorage.getItem(key()));}catch{}
    if(Number.isFinite(px)&&px>=min)body.style.setProperty(prop,px+"px");
    else body.style.removeProperty(prop);
  }
  function save(){
    try{
      const value=body.style.getPropertyValue(prop);
      if(value)localStorage.setItem(key(),String(parseFloat(value)));
      else localStorage.removeItem(key());
    }catch{} // 禁用本机存储时仍可调整当前窗口。
  }
  function set(px,max){
    body.style.setProperty(prop,Math.max(min,Math.min(max,Math.round(px)))+"px");
  }
  function reset(){
    body.style.removeProperty(prop);
    save();
  }
  function end(cancel){
    if(active?.bar!==bar)return;
    active=null;
    bar.classList.remove("dragging");
    body.classList.remove("resizing-panes");
    if(cancel)restore();else save();
  }
  bar.onpointerdown=e=>{
    if(active||e.button!==0||!e.isPrimary)return;
    bar.setPointerCapture(e.pointerId);
    active={bar,id:e.pointerId,x:e.clientX,width:width(),max:maximum()};
    bar.classList.add("dragging");
    body.classList.add("resizing-panes");
  };
  bar.onpointermove=e=>{
    if(active?.bar!==bar||active.id!==e.pointerId)return;
    if(e.clientX===active.x)restore();
    else set(active.width+e.clientX-active.x,active.max);
  };
  bar.onpointerup=e=>{if(active?.id===e.pointerId)end(false);};
  bar.onpointercancel=bar.onlostpointercapture=e=>{if(active?.id===e.pointerId)end(true);};
  bar.ondblclick=reset;
  bar.onkeydown=e=>{
    if(active||!["ArrowLeft","ArrowRight","Home","End","Enter"].includes(e.key))return;
    e.preventDefault();
    e.stopPropagation();
    if(e.key==="Enter")return reset();
    const max=maximum(),step=e.shiftKey?32:8;
    set(e.key==="Home"?min:e.key==="End"?max:width()+(e.key==="ArrowLeft"?-step:step),max);
    save();
  };
  function describe(){
    bar.setAttribute("aria-valuenow",Math.round(width()));
    bar.setAttribute("aria-valuemax",maximum());
  }
  const observer=new ResizeObserver(describe);
  observer.observe(body);
  observer.observe(nav);
  observer.observe(list);
  restore();
  return restore;
}

divider(nav,"nav",170,"导航栏宽度");
const restoreList=divider(list,"list",255,"摘录列表宽度");
new MutationObserver(restoreList).observe(body,{attributes:true,attributeFilter:["data-layout"]});
