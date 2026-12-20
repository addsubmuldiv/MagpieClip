import {preferences} from "../desktop/storage.js";
// 导航采用同一套线宽和当前文字颜色，按钮文字保留给辅助功能。
const paths={
  feed:"M3 12h4l3-8 4 16 3-8h4",
  today:"M4 5h16v16H4Z M8 3v4 M16 3v4 M4 10h16 M8 15l3 3 5-5",
  all:"M3 4h6l3 2 3-2h6v15h-6l-3 2-3-2H3Z M12 6v15",
  drafts:"M13 4H4v16h16v-8 M11 11l8-8 2 2-8 8-3 1z",
  pin:"M15 3l6 6-3 1-4 5v4l-9-9h4l5-4z M9 15l-6 6",
  pictures:"M3 4h18v16H3Z M3 17l5-5 4 4 4-6 5 7 M10 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
  favorites:"M12 3l2.9 5.9 6.6 1-4.8 4.7 1.1 6.4-5.8-3.1-5.8 3.1 1.1-6.4-4.8-4.7 6.6-1Z",
  later:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l4 2",
  trash:"M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7",
  nasAccount:"M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2",
  settings:"M3 6h6m4 0h8M3 18h10m4 0h4M3 12h2m4 0h12 M13 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M9 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M17 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  deepReports:"M3 3h12v6M3 3v18h10M6 7h6M6 11h3M6 15h3 M20 15a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M19 18l4 4",
  new:"M12 5v14M5 12h14",
  edit:"M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1Z M14 6l4 4",
  more:"M4 12h.5M12 12h.5M20 12h.5",
  search:"M18 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M16 15l5 6",
  offline:"M3 3l18 18 M6 8a6 6 0 0 0 1 12h9 M9 5a7 7 0 0 1 10 6 5 5 0 0 1 2 7",
  reload:"M20 10a8 8 0 1 0-.6 6M20 4v6h-6"
};
export function icon(name,size=16){
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  const path=document.createElementNS(svg.namespaceURI,"path");
  for(const [key,value] of Object.entries({viewBox:"0 0 24 24",width:size,height:size,fill:"none",stroke:"currentColor","stroke-width":name==="more"?3:1.7,"stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true"}))svg.setAttribute(key,value);
  path.setAttribute("d",paths[name]);svg.append(path);return svg;
}
export function decorate(){
  for(const id of ["today","all","deepReports","feed","pictures","drafts","favorites","later","trash","nasAccount","settings","new","reload"]){
    const b=document.getElementById(id);
    if(id==="reload")b.replaceChildren();
    b.prepend(icon(id));
  }
  document.querySelector(".search").prepend(icon("search"));
  for(const toggle of document.querySelectorAll("nav [aria-controls]")){
    const id=toggle.getAttribute("aria-controls"),target=document.getElementById(id);
    function set(open){
      toggle.setAttribute("aria-expanded",String(open));
      target.hidden=!open;
    }
    const initial=toggle.getAttribute("aria-expanded");
    set(preferences.expanded(id,initial));
    toggle.onclick=()=>{
      set(target.hidden);
      if(!target.hidden){
        const scroller=document.getElementById("navScroll");
        const overflow=target.getBoundingClientRect().bottom-scroller.getBoundingClientRect().bottom;
        const space=toggle.getBoundingClientRect().top-scroller.getBoundingClientRect().top;
        scroller.scrollTop+=Math.max(0,Math.min(overflow,space));
      }
      preferences.setExpanded(id,toggle.getAttribute("aria-expanded"));
    };
  }
}
