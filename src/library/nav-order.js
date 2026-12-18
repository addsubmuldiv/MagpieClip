import {icon} from "./icons.js";

const storage=key=>"library.order."+key;
function read(key){
  try{
    const {pins,order}=JSON.parse(localStorage.getItem(storage(key))||"{}");
    if(Array.isArray(pins)&&Array.isArray(order))return {pins,order};
  }catch{}
  return {pins:[],order:[]};
}
function save(key,state,redraw){
  try{localStorage.setItem(storage(key),JSON.stringify(state));}
  catch{return;}
  redraw();
}
export function orderNav(items,key){
  const {pins,order}=read(key),top=new Set(pins);
  const rank=new Map(order.map((id,i)=>[id,i]));
  const index=item=>rank.get(item.id)??order.length;
  return [...items].sort((a,b)=>Number(top.has(b.id))-Number(top.has(a.id))||index(a)-index(b));
}

// 原生文件拖放由 Tauri 接管。使用指针事件在同一分组内排序，普通单击仍打开条目。
export function arrangeNav(row,{id,key,redraw,label}){
  const pin=document.createElement("button");
  const pinned=read(key).pins.includes(id);
  pin.className="navPin";
  pin.type="button";
  pin.title=(pinned?"取消置顶":"置顶")+"「"+label+"」";
  pin.setAttribute("aria-label",pin.title);
  pin.setAttribute("aria-pressed",String(pinned));
  pin.append(icon("pin",13));
  pin.onclick=e=>{
    e.stopPropagation();
    const state=read(key);
    state.pins=pinned?state.pins.filter(x=>x!==id):[...state.pins,id];
    save(key,state,redraw);
  };
  row.dataset.sortId=id;
  row.dataset.sortGroup=key;
  row.addEventListener("pointerdown",start=>{
    if(start.button!==0||!start.isPrimary||pin.contains(start.target))return;
    const parent=row.parentElement;
    let active=false,target;
    const clear=()=>target?.classList.remove("insertBefore","insertAfter");
    function move(e){
      if(e.pointerId!==start.pointerId)return;
      if(!active&&Math.abs(e.clientY-start.clientY)<5)return;
      active=true;
      row.classList.add("sorting");
      clear();
      target=document.elementFromPoint(e.clientX,e.clientY)?.closest("[data-sort-id]");
      if(target===row||target?.parentElement!==parent||target.dataset.sortGroup!==key){
        target=null;return;
      }
      const rect=target.getBoundingClientRect();
      target.classList.add(e.clientY<rect.top+rect.height/2?"insertBefore":"insertAfter");
    }
    function finish(e){
      if(e.pointerId!==start.pointerId)return;
      window.removeEventListener("pointermove",move);
      window.removeEventListener("pointerup",finish);
      window.removeEventListener("pointercancel",finish);
      row.classList.remove("sorting");
      if(!active)return;
      const after=target?.classList.contains("insertAfter");
      clear();
      if(e.type!=="pointerup")return;
      const cancel=click=>{click.preventDefault();click.stopImmediatePropagation();};
      window.addEventListener("click",cancel,true);
      setTimeout(()=>window.removeEventListener("click",cancel,true),0);
      if(!target||!row.isConnected)return;
      const state=read(key),to=target.dataset.sortId;
      const visible=Array.from(parent.children).filter(x=>x!==row&&x.dataset.sortGroup===key).map(x=>x.dataset.sortId);
      visible.splice(visible.indexOf(to)+Number(after),0,String(id));
      const shown=new Set(visible);
      state.order=[...visible,...state.order.filter(x=>!shown.has(x))];
      // 拖入置顶区时一并置顶，拖出时解除。
      state.pins=state.pins.filter(x=>x!==id);
      if(state.pins.includes(to))state.pins.push(id);
      save(key,state,redraw);
    }
    window.addEventListener("pointermove",move);
    window.addEventListener("pointerup",finish);
    window.addEventListener("pointercancel",finish);
  });
  return pin;
}
