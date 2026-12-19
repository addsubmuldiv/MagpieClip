export const autoKey="clip.auto";
const key="clip.organizeOptions.v1";
export const organizeFields={title:"生成标题",tags:"提取标签",summary:"生成摘要",bold:"加粗关键词",highlight:"高亮关键句",layout:"自动排版"};

const templateKey="clip.templates";
const valid=t=>t&&[t.name,t.pattern,t.domain,t.tags].every(s=>typeof s==="string");

// 草稿沿用保存时的模板。临时名称只在当前编辑器使用，不写入设备配置。
export function restoredTemplate(items,raw){
  let t;
  try{t=JSON.parse(raw);}catch{return;}
  if(!valid(t))return;
  const saved=items.find(entry=>entry.name===t.name);
  if(JSON.stringify(saved)===JSON.stringify(t))return saved;
  let name=t.name+"（草稿）";
  while(items.some(item=>item.name===name))name+=" ·";
  return {...t,name};
}

export function createPreferences(storage){
  function automatic(){
    try{return storage().getItem(autoKey)==="yes";}catch{return false;}
  }
  function setAutomatic(enabled){
    storage().setItem(autoKey,enabled?"yes":"no");
  }
  function getOptions(){
    let stored;
    try{stored=JSON.parse(storage().getItem(key)||"{}");}catch{/* 配置不可用时使用默认值 */}
    return {
      ...Object.fromEntries(Object.keys(organizeFields).map(k=>[k,stored?.[k]!==false])),
      polish:false,
      position:stored?.position==="bottom"?"bottom":"top",
      density:["low","high"].includes(stored?.density)?stored.density:"medium"
    };
  }

  function saveOptions(options){
    if(!Object.keys(organizeFields).some(k=>options[k]))throw Error("请至少选择一个整理项目。");
    const flags=Object.fromEntries(Object.keys(organizeFields).map(k=>[k,!!options[k]]));
    storage().setItem(key,JSON.stringify({...flags,position:options.position,density:options.density}));
  }

  function templates(){
    try{
      const items=JSON.parse(storage().getItem(templateKey)||"[]");
      if(Array.isArray(items))return items.filter(valid);
    }catch{/* 存储不可用时仍可摘录 */}
    return [];
  }

  // 其他窗口新增的模板要保留。只有正在编辑的那一项发生变化时才拒绝写入。
  function updateTemplate(snapshot,editing,value){
    const latest=templates();
    const previous=entries=>entries.find(item=>item.name===editing);
    if(JSON.stringify(previous(latest))!==JSON.stringify(previous(snapshot)))
      throw Error("模板已在其他窗口更改，请关闭后重试。");
    const others=latest.filter(entry=>entry.name!==editing);
    if(value){
      const name=value.name.trim(),domain=value.domain.trim().toLowerCase();
      if(!name||!value.pattern.includes("{{正文}}")||(domain&&!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(domain)))
        throw Error("请填写名称、保留 {{正文}}，网站只需填写域名。");
      if(others.some(entry=>entry.name===name||(domain&&domain===entry.domain)))throw Error("模板名称或网站已使用。");
      others.push({name,domain,pattern:value.pattern,tags:value.tags.trim()});
    }
    try{storage().setItem(templateKey,JSON.stringify(others));}
    catch{throw Error("本机存储空间不足。");}
    return others;
  }
  return {getOptions,saveOptions,automatic,setAutomatic,templates,updateTemplate};
}
