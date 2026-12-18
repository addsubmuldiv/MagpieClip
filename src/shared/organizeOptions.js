export const autoKey="clip.auto";
const key="clip.organizeOptions.v1";
export const organizeFields={title:"生成标题",tags:"提取标签",summary:"生成摘要",bold:"加粗关键词",highlight:"高亮关键句",layout:"自动排版"};

export function getOptions(){
  let stored;
  try{stored=JSON.parse(localStorage.getItem(key)||"{}");}catch{/* 配置不可用时使用默认值 */}
  return {
    ...Object.fromEntries(Object.keys(organizeFields).map(k=>[k,stored?.[k]!==false])),
    polish:false,
    position:stored?.position==="bottom"?"bottom":"top",
    density:["low","high"].includes(stored?.density)?stored.density:"medium"
  };
}

export function saveOptions(options){
  if(!Object.keys(organizeFields).some(k=>options[k]))throw Error("请至少选择一个整理项目。");
  const flags=Object.fromEntries(Object.keys(organizeFields).map(k=>[k,!!options[k]]));
  localStorage.setItem(key,JSON.stringify({...flags,position:options.position,density:options.density}));
}
