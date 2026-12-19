import { selectTemplate, type ClipTemplate } from "./format";
import {templates as read,updateTemplate,restoredTemplate} from "../shared/organizeOptions.js";

const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const select = document.querySelector<HTMLSelectElement>("#templates")!;
const editing = document.querySelector<HTMLSelectElement>("#editing")!;
const dialog = document.querySelector<HTMLDialogElement>("#editor")!;
const problem = input("templateError");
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
  try { items=updateTemplate(items,editing.value,t); }
  catch(e){ problem.textContent=String(e).replace(/^Error: /,""); return; }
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
  persist({name,domain,pattern,tags:input("defaults").value.trim()});
};

// 草稿包含当时选用的模板快照。其他窗口若更改了规则，恢复时沿用原模板。
export function restoreTemplate(raw: string) {
  manual=true;
  select.value="";
  const saved=restoredTemplate(items,raw);
  if(!saved)return;
  if(!items.includes(saved)){
    items.push(saved);
    select.append(new Option(saved.name,saved.name));
  }
  select.value=saved.name;
}
