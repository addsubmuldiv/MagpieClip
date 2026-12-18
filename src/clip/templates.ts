import { selectTemplate, type ClipTemplate } from "./format";

const storage = "clip.templates";
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const select = document.querySelector<HTMLSelectElement>("#templates")!;
const editing = document.querySelector<HTMLSelectElement>("#editing")!;
const dialog = document.querySelector<HTMLDialogElement>("#editor")!;
const problem = input("templateError");
const read = (): ClipTemplate[] => {
  try {
    const values = JSON.parse(localStorage.getItem(storage) || "[]");
    if (Array.isArray(values)) return values.filter(v => v &&
      [v.name,v.domain,v.pattern,v.tags].every(s => typeof s === "string"));
  } catch { /* 无模板时仍可摘录 */ }
  return [];
};
let items = read();
let manual = false;

function refresh() {
  select.replaceChildren(new Option("普通摘录",""), ...items.map(t => new Option(t.name,t.name)));
  editing.replaceChildren(new Option("新建模板",""), ...items.map(t => new Option(t.name,t.name)));
}
refresh();
select.onchange = () => { manual = true; };
export function inferTemplate() {
  if (!manual) select.value = selectTemplate(items,input("source").value)?.name || "";
}
export const currentTemplate = () => items.find(t => t.name === select.value);

function loadEditor() {
  const t = items.find(t => t.name === editing.value);
  input("templateName").value = t?.name || "";
  input("domain").value = t?.domain || "";
  input("defaults").value = t?.tags || "";
  input("pattern").value = t?.pattern || "{{正文}}";
  input("deleteTemplate").hidden = !t;
  input("deleteTemplate").textContent = "删除";
  problem.textContent = "";
}
editing.onchange = loadEditor;
input("customize").onclick = () => {
  const last = select.value;
  items = read();
  refresh();
  select.value = editing.value = items.some(t => t.name === last) ? last : "";
  loadEditor();
  dialog.showModal();
};

function persist(t?: ClipTemplate) {
  const latest = read();
  const previous = (entries: ClipTemplate[]) => entries.find(item => item.name === editing.value);
  if (JSON.stringify(previous(latest)) !== JSON.stringify(previous(items))) {
    problem.textContent = "模板已在其他窗口更改，请关闭后重试。";
    return;
  }
  const others = latest.filter(entry => entry.name !== editing.value);
  if (t && others.some(entry => entry.name === t.name || (t.domain && t.domain === entry.domain))) {
    problem.textContent = "模板名称或网站已使用。";
    return;
  }
  if (t) others.push(t);
  try { localStorage.setItem(storage, JSON.stringify(others)); }
  catch { problem.textContent = "本机存储空间不足。"; return; }
  items = others;
  refresh();
  select.value = t?.name || "";
  select.dispatchEvent(new Event("input",{bubbles:true}));
  manual = true;
  dialog.close();
}
input("deleteTemplate").onclick = () => {
  const button = input("deleteTemplate");
  if (button.textContent === "确认删除") persist();
  else button.textContent = "确认删除";
};
dialog.querySelector("form")!.onsubmit = event => {
  if ((event.submitter as HTMLButtonElement)?.value === "cancel") return;
  event.preventDefault();
  const name = input("templateName").value.trim();
  const domain = input("domain").value.trim().toLowerCase();
  const pattern = input("pattern").value;
  if (!name || !pattern.includes("{{正文}}") || (domain && !/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(domain))) {
    problem.textContent = "请填写名称、保留 {{正文}}，网站只需填写域名。";
    return;
  }
  persist({name,domain,pattern,tags:input("defaults").value.trim()});
};

// 草稿包含当时选用的模板快照。其他窗口若更改了规则，恢复时沿用原模板。
export function restoreTemplate(raw: string) {
  manual=true;
  select.value="";
  let t:ClipTemplate;
  try{t=JSON.parse(raw);}catch{return;}
  if(!t||![t.name,t.pattern,t.tags,t.domain].every(s=>typeof s==="string"))return;
  const saved=items.find(entry=>entry.name===t.name);
  if(JSON.stringify(saved)===JSON.stringify(t)){select.value=t.name;return;}
  let name=t.name+"（草稿）";
  while(items.some(item=>item.name===name))name+=" ·";
  items.push({...t,name});
  select.append(new Option(name,name));
  select.value=name;
}
