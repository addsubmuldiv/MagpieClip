import {aiFailure} from "../shared/aiResult.js";

// 失败输出只在用户主动展开时作为纯文本展示。不渲染模型中的链接、图片或 HTML。
export function outputPreview(text){
  const details=document.createElement("details"),summary=document.createElement("summary");
  const copy=document.createElement("button"),content=document.createElement("textarea");
  summary.textContent="查看模型原始返回";
  copy.type="button";copy.className="link";copy.textContent="复制内容";
  content.value=text;content.readOnly=true;content.rows=6;content.style.width="100%";
  content.setAttribute("aria-label","模型原始返回");
  copy.onclick=async()=>{
    try{await navigator.clipboard.writeText(text);copy.textContent="已复制";}
    catch{content.select();copy.textContent="已选中，请手动复制";}
  };
  details.append(summary,content,copy);
  return details;
}
export function failedRow(title,error){
  const row=document.createElement("div"),label=document.createElement("p");
  row.className="failed";
  label.textContent=title+" · "+aiFailure(error).message;
  row.append(label);
  if(error.partial)row.append(outputPreview(error.partial));
  return row;
}
