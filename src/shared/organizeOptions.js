const key="clip.organizeOptions.v1";
const flags={title:"生成标题",tags:"提取标签",summary:"生成摘要",bold:"加粗关键词",highlight:"高亮关键句",layout:"自动排版"};

export function getOptions(){
  let stored;
  try{stored=JSON.parse(localStorage.getItem(key)||"{}");}catch{/* 配置不可用时使用默认值 */}
  return {
    ...Object.fromEntries(Object.keys(flags).map(k=>[k,stored?.[k]!==false])),
    polish:false,
    position:stored?.position==="bottom"?"bottom":"top",
    density:["low","high"].includes(stored?.density)?stored.density:"medium"
  };
}

export function showOptions(){
  const dialog=document.createElement("dialog");
  dialog.setAttribute("aria-label","AI 整理选项");
  dialog.style.cssText="width:min(350px,94vw);padding:20px";
  dialog.innerHTML='<strong>AI 整理选项</strong><div style="display:grid;gap:12px;margin:16px 0"></div><p role="alert" hidden></p><footer><button type="button">取消</button><button type="button">保存选项</button></footer>';
  const list=dialog.querySelector("div"), options=getOptions();
  function add(name,input){
    const label=document.createElement("label");
    label.style.cssText="display:flex;align-items:center;gap:9px;cursor:pointer";
    label.append(input,name);
    list.append(label);
  }
  for(const [field,name] of Object.entries(flags)){
    const input=document.createElement("input");
    input.type="checkbox";
    input.style.cssText="width:15px;height:15px;margin:0;padding:0;accent-color:var(--accent)";
    input.checked=options[field];
    input.onchange=()=>{options[field]=input.checked;};
    add(name,input);
  }
  for(const [field,name,entries] of [
    ["position","摘要位置",{top:"顶部",bottom:"底部"}],
    ["density","标注密度",{low:"精简",medium:"适中",high:"详细"}]
  ]){
    const select=document.createElement("select");
    for(const [value,label] of Object.entries(entries))select.add(new Option(label,value));
    select.value=options[field];
    select.onchange=()=>{options[field]=select.value;};
    add(name,select);
  }
  const [cancel,save]=dialog.querySelectorAll("button");
  cancel.onclick=()=>dialog.close();
  save.onclick=()=>{
    const notice=dialog.querySelector("p");
    notice.hidden=false;
    if(!Object.keys(flags).some(k=>options[k])){notice.textContent="请至少选择一个整理项目。";return;}
    try{const {polish,...persistent}=options;localStorage.setItem(key,JSON.stringify(persistent));}
    catch{notice.textContent="未能保存选项，请检查本机存储。";return;}
    dialog.close();
  };
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
