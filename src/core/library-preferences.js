// 设备设置独立于共享 Markdown。保留旧键名，书签按知识库身份隔离。
export function createLibraryPreferences(device){
  const collections="magpieclip.collections.v1";
  function searches(){
    try{
      const data=JSON.parse(device().getItem(collections));
      if(Array.isArray(data))return data.filter(x=>typeof x?.name==="string"&&typeof x.query==="string")
        .map(x=>({...x,id:x.id||"legacy:"+x.name}));
    }catch{/* 本机设置不可用时仍可搜索 */}
    return [];
  }
  function readValue(key,fallback){
    try{return device().getItem(key)??fallback;}catch{return fallback;}
  }
  function writeValue(key,value){
    try{
      if(value==null)device().removeItem(key);
      else device().setItem(key,value);
    }catch{/* 视觉偏好保存失败时仍允许使用当前窗口 */}
  }
  function consumeFocus(notes){
    const id=readValue("research.focus");
    const target=id&&notes.find(n=>n.magpieId===id&&!n.trash);
    if(target)writeValue("research.focus",null);
    return target;
  }
  const storage=key=>"library.order."+key;
  function read(key){
    try{
      const {pins,order}=JSON.parse(device().getItem(storage(key))||"{}");
      if(Array.isArray(pins)&&Array.isArray(order))return {pins,order};
    }catch{}
    return {pins:[],order:[]};
  }
  function save(key,state){
    try{device().setItem(storage(key),JSON.stringify(state));}
    catch{return;}
    return true;
  }
  function orderNav(items,key){
    const {pins,order}=read(key),top=new Set(pins);
    const rank=new Map(order.map((id,i)=>[id,i]));
    const index=item=>rank.get(item.id)??order.length;
    return [...items].sort((a,b)=>Number(top.has(b.id))-Number(top.has(a.id))||index(a)-index(b));
  }

  // 书签仅记录段落序号和相对偏移，不记录正文。章节变化时可退回百分比。
  const storageKey=(identity,name)=>"reading:"+JSON.stringify([identity,name]);
  function moveBookmark(identity,from,to){
    if(from===to)return;
    try{
      const key=storageKey(identity,from),saved=device().getItem(key);
      if(saved)device().setItem(storageKey(identity,to),saved);
      device().removeItem(key);
    }catch{}
  }
  function bookmark(identity,name){
    try{return JSON.parse(device().getItem(storageKey(identity,name)))||{};}catch{return {};}
  }
  return {consumeFocus,searches,saveSearches:rows=>device().setItem(collections,JSON.stringify(rows)),
    readOrder:read,saveOrder:save,orderNav,moveBookmark,bookmark,
    saveBookmark:(identity,name,point)=>device().setItem(storageKey(identity,name),JSON.stringify(point)),
    layout:()=>readValue("library.layout")||"list",setLayout:value=>writeValue("library.layout",value),
    expanded:(id,initial)=>readValue("expanded:"+id,initial)!=="false",
    setExpanded:(id,value)=>writeValue("expanded:"+id,value),
    width:key=>Number(readValue("library.width."+key)),
    setWidth:(key,value)=>writeValue("library.width."+key,value?String(parseFloat(value)):null)
  };
}
