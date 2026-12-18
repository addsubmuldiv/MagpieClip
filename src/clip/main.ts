import {chooseDocument, validLink, type DocumentLink} from "../shared/documentLinks";
import "../shared/documentLinks.css";
import { keyTags, metadataPrompt } from "../shared/clipMetadata";
import { aiChat } from "../shared/ai";
import { invoke } from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {autoDraft,closeWindow,confirmClose,watchClose,queryDrafts,type AutoDraft,type Entry} from "./draft-guard";
import { applyTemplate, convert, formatNote, webSource } from "./format";
import { currentTemplate, inferTemplate, restoreTemplate } from "./templates";
import { checkIdentity } from "./identity";

interface Draft { text: string; html: string; app: string; folder: string; source?: string; recovery?:Entry }
const form = document.querySelector("form")!;
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const body = document.querySelector<HTMLTextAreaElement>("#body")!;
const toggle = field("toggle");
const submit = document.querySelector<HTMLButtonElement>("button[type=submit]")!;
const cancel = field("cancel");
if (/Mac/.test(navigator.platform)) submit.textContent="保存　⌘ + Enter";
const error = field("error");
let draft: Draft;
let writer:AutoDraft|undefined;
let closing=false;
let options=watchClose(close);
void listen("draft-options-changed",()=>{
  options=queryDrafts();
  if(writer?.dirty) writer.changed();
});
let busy = false;
let saved = false;
let inferredSource = "";
const suggest = document.querySelector<HTMLButtonElement>("#suggest")!;
const feedback = field("feedback");
const autoSwitch = field("automatic");
const autoKey = "clip.auto";
const title = field("title");
const tags = field("tags");
// 内容被编辑后，迟到的响应不能覆盖手写字段。再次生成仅刷新上次自动填写的值。
let generatedTitle = "";
let generatedTags = "";
title.oninput = () => { generatedTitle = ""; };
tags.oninput = () => { generatedTags = ""; };
field("settings").onclick = async () => {
  try {
    await invoke("ai_settings");
    feedback.textContent = "请在模型设置中配置默认服务。";
  } catch (e) { feedback.textContent = String(e); }
};
async function generate(automatic=false) {
  const content = body.value;
  if (suggest.disabled || busy || saved) return;
  if (!content.trim()) { feedback.textContent = "请先填写摘录内容。"; return; }
  const canTitle = !title.value.trim() || title.value === generatedTitle;
  const canTags = !tags.value.trim() || tags.value === generatedTags;
  if (!canTitle && !canTags) { feedback.textContent = "已保留手填内容。清空想重新生成的字段即可。"; return; }
  const beforeTitle = title.value, beforeTags = tags.value;
  suggest.disabled = true;
  feedback.textContent = "正在生成，可继续编辑或直接保存。";
  try {
    const result = await suggestMetadata(content);
    if (saved || busy || closing) return;
    if (body.value !== content) { feedback.textContent = "正文已修改，请重新生成。"; return; }
    if (canTitle && title.value === beforeTitle) title.value = generatedTitle = result.title;
    if (result.tags.length && canTags && tags.value === beforeTags) tags.value = generatedTags = result.tags.join("，");
    if(!automatic||writer?.dirty)writer?.changed();
    suggest.textContent = "✦ 重新生成";
    feedback.textContent = !result.tags.length && canTags ? "未提取到具体标签，可以手填或重试。" : content.length > 16000 ? "仅使用前 16,000 个字符生成。" : "已生成，保留手填内容。";
  } catch (e) { feedback.textContent = String(e); }
  finally { suggest.disabled = false; }
}
suggest.onclick = ()=>generate();

function fill(text: string, html: string) {
  const rich = html ? convert(html) : { markdown: "", source: "" };
  const useRich = rich.markdown && rich.markdown !== text;
  body.value = rich.markdown || text;
  if (!field("source").value) {
    inferredSource = rich.source;
    field("source").value = inferredSource;
  }
  toggle.hidden = !useRich || !text;
  toggle.textContent = "使用原文";
  toggle.onclick = () => {
    // 只允许切换尚未手改的两个版本，避免程序回填或延迟点击覆盖手写正文。
    if(body.value!==rich.markdown && body.value!==text){
      toggle.hidden=true;
      return;
    }
    const original = body.value === rich.markdown;
    body.value = original ? text : rich.markdown;
    writer?.changed();
    compare();
    toggle.textContent = original ? "使用富文本转换结果" : "使用原文";
  };
}

let image = "";
let related: DocumentLink | undefined;
function setDocument(doc?: DocumentLink) {
  related = doc;
  field("linked").hidden = !doc;
  field("linkedTitle").textContent = doc ? "关联文档 · " + doc.title : "";
  field("linkedTitle").title = doc?.name || "";
}
field("associate").onclick = () => {
  const current = sequence;
  chooseDocument(() => invoke("clip_documents"), doc => {
    if (!image || current !== sequence || busy || saved) return;
    setDocument(doc);
    writer?.changed();
  });
};
field("unlink").onclick = () => { setDocument(); writer?.changed(); };
let loading = false;
let recognizing = false;
let sequence = 0;
let comparison = 0;
let timer = 0;
function draftFields() {
  return {
    title: title.value, source: field("source").value, tags: tags.value,
    body: body.value, note: field("note").value, app: draft.app, image,
  };
}

function draftContent() {
  return applyTemplate(currentTemplate(),{...draftFields(),magpieDocument:related});
}

function autosaveFields() {
  return {...draftFields(),magpieDocument:JSON.stringify(related || null),template:JSON.stringify(currentTemplate()||null)};
}

function compare() {
  const request = ++comparison;
  field("duplicate").textContent = "";
  window.clearTimeout(timer);
  timer = window.setTimeout(async () => {
    if (!draft || (!body.value.trim() && !image)) return;
    const match = await checkIdentity(draftContent());
    if (comparison === request && match) field("duplicate").textContent = match + "，保存会新增一条。";
  }, 300);
}
form.addEventListener("input", event=>{
  const id=(event.target as HTMLElement).id;
  if(["title","body","tags","note","source","templates"].includes(id)){
    writer?.changed();
    compare();
  }
});
field("source").oninput = inferTemplate;
body.oninput = () => { toggle.hidden = true; };

const preview = document.querySelector<HTMLImageElement>("#preview")!;
const status = field("recognition");
function clearImage() {
  sequence++;
  image = "";
  setDocument();
  recognizing = false;
  field("recognize").disabled = false;
  loading = false;
  field("attachment").hidden = true;
  preview.removeAttribute("src");
  field("choose").hidden = false;
  writer?.changed();
  compare();
}
field("removeImage").onclick = clearImage;
field("choose").onclick = () => field("image").click();
field("image").onchange = () => {
  const file = field("image").files?.[0];
  if (file) attach(file);
  field("image").value = "";
};

function attach(file: File) {
  if (busy || saved || closing) return;
  if (image || loading) { error.textContent = "请先移除已有图片。"; return; }
  if (!/^image\/(jpeg|png)$/.test(file.type) || file.size > 2_940_000) {
    error.textContent = "请选择不超过 2.8 MiB 的 PNG 或 JPEG 图片。";
    return;
  }
  const request = ++sequence;
  error.textContent = "";
  loading = true;
  const reader = new FileReader();
  reader.onerror = () => {
    if (request !== sequence) return;
    loading = false;
    error.textContent = "图片读取失败。";
  };
  reader.onload = () => {
    if (request !== sequence) return;
    image = String(reader.result);
    preview.src = image;
    loading = false;
    field("attachment").hidden = false;
    field("choose").hidden = true;
    status.textContent = "可直接保存原图";
    writer?.changed();
    compare();
  };
  reader.readAsDataURL(file);
}

field("recognize").onclick = async () => {
  if (!image || loading || busy || saved) return;
  const request = sequence;
  recognizing = field("recognize").disabled = true;
  status.textContent = "本机识别中…";
  let added = false;
  try {
    const text = await invoke<string>("clip_image_ocr", {image});
    if (request !== sequence || closing || busy || saved) return;
    if (!text.trim()) throw Error();
    body.value += (body.value ? "\n\n" : "") + text;
    added = true;
    writer?.changed();
    toggle.hidden = true;
    status.textContent = "已添加识别文字";
    compare();
  } catch {
    if (request === sequence) status.textContent = "识别失败，可保存原图";
  } finally {
    if (request === sequence) {
      recognizing = false;
      field("recognize").disabled = added;
      if (error.textContent === "正在识别文字，请稍后保存。") error.textContent = "";
    }
  }
};

// 图片可从任意输入框粘贴。普通文字仍由当前输入框处理。
form.addEventListener("paste", event => {
  if (event.defaultPrevented || !draft || busy || saved) return;
  const data = event.clipboardData;
  const picture = Array.from(data?.files || []).find(file => file.type.startsWith("image/"));
  if (picture && !data?.getData("text/plain")) {
    event.preventDefault();
    attach(picture);
    return;
  }
  if (event.target !== body || !data || body.selectionEnd - body.selectionStart !== body.value.length) return;
  if (field("source").value === inferredSource) field("source").value = "";
  draft.app = "";
  field("origin").textContent = "手动粘贴";
  const html = data.getData("text/html");
  if (!html) return;
  event.preventDefault();
  fill(data.getData("text/plain"), html);
  writer?.changed();
  inferTemplate();
  compare();
});

async function close() {
  if(closing || busy || document.querySelector("dialog[open]")){
    if (busy) error.textContent="正在保存，请等保存完成。";
    await closeWindow(true);
    return;
  }
  if(loading && !image){
    error.textContent="正在读取图片，请稍后再关。";
    await closeWindow(true);
    return;
  }
  if(saved || !writer?.dirty){await closeWindow();return;}
  closing=true;
  try{
    await confirmClose(writer,()=>{
      const fields=draftFields();
      return formatNote({...fields,magpieDocument:related,body:fields.body||fields.title||fields.note||"未完成的摘录"});
    },()=>form.requestSubmit());
  }finally{closing=false;}
}
cancel.onclick = close;
document.onkeydown = event => {
  if (event.isComposing || document.querySelector("dialog[open]")) return;
  if (event.key === "Escape") { event.preventDefault(); void close(); }
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    if (!submit.disabled) form.requestSubmit();
  }
};

form.onsubmit = async event => {
  event.preventDefault();
  if (busy || saved || !draft) return;
  if (loading) { error.textContent = "图片处理中，请稍后保存。"; return; }
  if (image && recognizing) { error.textContent = "正在识别文字，请稍后保存。"; return; }
  busy = submit.disabled = cancel.disabled = true;
  error.textContent = "";
  form.inert = true;
  try {
    const values = draftContent();
    const content = formatNote(values);
    await invoke("save_clip", { content, destination: draft.folder });
    saved = true;
    try { await writer?.clear(); }
    catch(e){error.textContent="摘录已保存。"+String(e);return;}
    await checkIdentity(values, true);
    submit.textContent = "已保存";
    await closeWindow();
  } catch (e) {
    error.textContent = String(e);
  } finally {
    busy = cancel.disabled = false;
    submit.disabled = form.inert = saved;
  }
};

form.inert = true;
invoke<Draft>("clip_draft").then(value => {
  draft = value;
  const recovered=value.recovery;
  writer=autoDraft(field("draftState"),autosaveFields,()=>options,"","",recovered?.id);
  field("folder").textContent = field("folder").title = value.folder;
  field("origin").textContent = value.app;
  field("source").value = inferredSource = webSource(value.source);
  fill(value.text, value.html);
  // 编辑器复制时往往同时给出着色 HTML 和 Markdown 源码，优先保留缩进与标记。
  if (/^(code|cursor|notepad\+\+|typora|obsidian|windsurf)\.exe$/i.test(value.app) && !toggle.hidden) {
    body.value = value.text;
    toggle.textContent = "使用富文本转换结果";
  }
  if(recovered){
    const entry=recovered.values;
    for(const key of ["title","body","tags","source","note"])field(key).value=entry[key]||"";
    draft.app=field("origin").textContent=entry.app||"";
    if(entry.image && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+=*$/.test(entry.image)){
      image=preview.src=entry.image;
      field("attachment").hidden=false;
      field("choose").hidden=true;
      status.textContent="已恢复原图";
      try {
        const link = JSON.parse(entry.magpieDocument || "null");
        if (validLink(link)) setDocument(link);
      } catch { /* 旧草稿没有关联字段 */ }
    }
    restoreTemplate(entry.template);
  } else inferTemplate();
  compare();
  form.inert = submit.disabled = false;
  (body.value ? field("title") : body).focus();
  // 仅对新摘录的初始选区自动发送。恢复草稿、编辑和切换窗口都不会触发。
  autoSwitch.checked = localStorage.getItem(autoKey) === "yes";
  autoSwitch.onchange = () => {
    localStorage.setItem(autoKey, autoSwitch.checked ? "yes" : "no");
    if (autoSwitch.checked && !recovered && body.value.trim()) void generate(true);
  };
  window.addEventListener("storage", event => {
    if (event.key === autoKey) autoSwitch.checked = event.newValue === "yes";
  });
  if (!recovered && autoSwitch.checked && body.value.trim()) void generate(true);
}).catch(e => {
  form.inert = false;
  error.textContent = String(e);
});

function suggestMetadata(text:string):Promise<{title:string;tags:string[]}> {
  return new Promise((resolve,reject)=>{
    let output="";
    aiChat([
      {role:"system",content:metadataPrompt()},
      {role:"user",content:Array.from(text).slice(0,16000).join("")}
    ],null,{
      onDelta:s=>{output+=s;},
      onError:reject,
      onDone(){
        try{
          const obj=JSON.parse(output.trim().replace(/^`{3}(?:json)?|`{3}$/gi,""));
          if(typeof obj.title !== "string" || !obj.title.trim()) throw Error();
          resolve({title:obj.title.trim().slice(0,200),tags:keyTags(obj.tags)});
        }catch{reject("未能识别模型返回的标题和标签，请重试。");}
      }
    });
  });
}
