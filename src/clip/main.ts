import {chooseDocument, validLink, type DocumentLink} from "../shared/documentLinks";
import "../shared/documentLinks.css";
import {getOptions,showOptions,type OrganizeOptions} from "../shared/organizeOptions.js";
import {parseMetadata,metadataPrompt} from "../shared/clipMetadata";
import { aiChat } from "../shared/ai";
import { invoke } from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {draftId,autoDraft,closeWindow,confirmClose,watchClose,queryDrafts,type AutoDraft,type Entry} from "./draft-guard";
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
const summary=field("summary");
let summaryPosition:OrganizeOptions["position"]="top";
let generatedSummary="";
let unmarked="",beforeAI="";
let polished=false;
const polishButton=field("polish");
const polishDialog=document.querySelector<HTMLDialogElement>("#polishPreview")!;
function previewPolish(before:string,after:string):Promise<boolean>{
  field("polishBefore").value=before;
  field("polishAfter").value=after;
  polishDialog.returnValue="";
  polishDialog.showModal();
  return new Promise(resolve=>{
    polishDialog.onclose=()=>{
      field("polishBefore").value=field("polishAfter").value="";
      resolve(polishDialog.returnValue==="apply");
    };
  });
}
const revert=field("revertMarks");
field("organizeOptions").onclick=showOptions;
summary.oninput=()=>{generatedSummary="";};
function resetMarks(){
  polished=false;
  unmarked="";
  revert.hidden=true;
}
revert.onclick=()=>{
  if(!unmarked)return;
  body.value=unmarked;
  resetMarks();
  writer?.changed();
  compare();
};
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
async function generate(automatic=false,polish=false) {
  const beforeBody=body.value,content=polished?beforeBody:unmarked||beforeBody;
  const prefs={...getOptions(),polish:!automatic&&polish};
  if (suggest.disabled || busy || saved) return;
  if (!content.trim()) { feedback.textContent = "请先填写摘录内容。"; return; }
  const canTitle = prefs.title && (!title.value.trim() || title.value === generatedTitle);
  const canTags = prefs.tags && (!tags.value.trim() || tags.value === generatedTags);
  const canSummary=prefs.summary && (!summary.value.trim() || summary.value===generatedSummary);
  const beforeSummary=summary.value;
  if (!canTitle && !canTags && !canSummary && !prefs.bold && !prefs.highlight && !prefs.layout && !prefs.polish) { feedback.textContent = "已保留手填内容。清空想重新生成的字段即可。"; return; }
  const beforeTitle = title.value, beforeTags = tags.value;
  suggest.disabled = polishButton.disabled = true;
  feedback.textContent = "正在生成，可继续编辑或直接保存。";
  try {
    const result = await suggestMetadata(content,prefs);
    if (saved || busy || closing) return;
    if (body.value !== beforeBody) { feedback.textContent = "正文已修改，请重新生成。"; return; }
    if(prefs.polish){
      if(result.body===beforeBody){feedback.textContent="未生成新的润色建议。";return;}
      if(!await previewPolish(beforeBody,result.body)){feedback.textContent="已保留原文。";return;}
      if(busy||saved||closing||body.value!==beforeBody){feedback.textContent="内容已变化，请重新润色。";return;}
    }
    if (canTitle && title.value === beforeTitle) title.value = generatedTitle = result.title;
    if (result.tags.length && canTags && tags.value === beforeTags) tags.value = generatedTags = result.tags.join("，");
    if(canSummary && result.summary && summary.value===beforeSummary){
      summary.value=generatedSummary=result.summary;
      summaryPosition=prefs.position;
      field("summaryRow").hidden=false;
    }
    if(prefs.bold || prefs.highlight || prefs.layout || prefs.polish){
      if(!beforeAI&&result.body!==beforeBody)beforeAI=beforeBody;
      body.value=result.body;
      const original=prefs.polish?beforeBody:unmarked||content;
      unmarked=result.body!==original?original:"";
      polished=!!unmarked&&(prefs.polish||polished);
      if(polished)toggle.hidden=true;
      revert.hidden=!unmarked;
    }
    compare();
    if(!automatic||writer?.dirty)writer?.changed();
    suggest.textContent = "✦ 重新生成";
    feedback.textContent = !result.tags.length && canTags ? "未提取到具体标签，可以手填或重试。" : content.length > 16000 ? "仅使用前 16,000 个字符生成。" : "已生成，保留手填内容。";
  } catch (e) { feedback.textContent = String(e); }
  finally { suggest.disabled = polishButton.disabled = false; }
}
suggest.onclick = ()=>generate();
polishButton.onclick=()=>generate(false,true);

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
    if(polished){toggle.hidden=true;return;}
    if(unmarked){body.value=unmarked;resetMarks();}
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

const images: string[] = [];
let activeImage = 0;
const recognized = new Set<string>();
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
    if (!images.length || current !== sequence || busy || saved) return;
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
    summary:summary.value,summaryPosition,title: title.value, source: field("source").value, tags: tags.value,
    body: body.value, note: field("note").value, app: draft.app,
    image: images.length === 1 ? images[0] : "", images: images.length > 1 ? images : undefined,
  };
}

function draftContent() {
  return applyTemplate(currentTemplate(),{...draftFields(),magpieDocument:related});
}

function autosaveFields() {
  const fields=draftFields();
  return {...fields,unmarked,beforeAI,polished:String(polished),generatedSummary,images:fields.images ? JSON.stringify(fields.images) : "",magpieDocument:JSON.stringify(related || null),template:JSON.stringify(currentTemplate()||null)};
}

function compare() {
  const request = ++comparison;
  field("duplicate").textContent = "";
  window.clearTimeout(timer);
  timer = window.setTimeout(async () => {
    if (!draft || (!body.value.trim() && !images.length)) return;
    const match = await checkIdentity(draftContent());
    if (comparison === request && match) field("duplicate").textContent = match + "，保存会新增一条。";
  }, 300);
}
form.addEventListener("input", event=>{
  const id=(event.target as HTMLElement).id;
  if(["title","body","summary","tags","note","source","templates"].includes(id)){
    writer?.changed();
    compare();
  }
});
field("source").oninput = inferTemplate;
body.oninput = () => { beforeAI=""; resetMarks(); toggle.hidden = true; };

const preview = document.querySelector<HTMLImageElement>("#preview")!;
const status = field("recognition");
function showImage(message = "") {
  const image = images[activeImage];
  field("attachment").hidden = !image;
  field("choose").disabled = loading || recognizing || images.length >= 8;
  field("prevImage").hidden = field("nextImage").hidden = images.length < 2;
  field("prevImage").disabled = field("nextImage").disabled = recognizing || loading;
  field("removeImage").disabled = loading;
  field("recognize").disabled = recognizing || loading || recognized.has(image);
  if (!image) { preview.removeAttribute("src"); return; }
  preview.src = image;
  const prefix = images.length > 1 ? (activeImage+1)+" / "+images.length+" · " : "";
  status.textContent = prefix + (message || (recognized.has(image) ? "已添加识别文字" : "可直接保存原图"));
}
field("prevImage").onclick = () => {
  activeImage = (activeImage+images.length-1)%images.length;
  showImage();
};
field("nextImage").onclick = () => {
  activeImage = (activeImage+1)%images.length;
  showImage();
};
field("removeImage").onclick = () => {
  sequence++;
  recognized.delete(images[activeImage]);
  images.splice(activeImage,1);
  activeImage = Math.max(0,Math.min(activeImage,images.length-1));
  if (!images.length) setDocument();
  recognizing = false;
  showImage();
  writer?.changed();
  compare();
};
field("choose").onclick = () => field("image").click();
field("image").onchange = () => {
  void attach(Array.from(field("image").files || []));
  field("image").value = "";
};

async function attach(files: File[]) {
  if (!files.length || busy || saved || closing) return;
  if (loading || recognizing) { error.textContent = "图片处理中，请稍后添加。"; return; }
  if (images.length + files.length > 8) { error.textContent = "每条摘录最多添加 8 张图片。"; return; }
  if (files.some(file => !/^image\/(jpeg|png)$/.test(file.type) || !file.size || file.size > 2_940_000)) {
    error.textContent = "请选择每张不超过 2.8 MiB 的 PNG 或 JPEG 图片。";
    return;
  }
  sequence++;
  error.textContent = "";
  loading = true;
  showImage();
  try {
    const batch = await Promise.all(files.map(file => new Promise<string>((resolve,reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => resolve(String(reader.result));
      reader.readAsDataURL(file);
    })));
    const fresh = [...new Set(batch)].filter(image => !images.includes(image));
    if (fresh.length < batch.length) error.textContent = "已跳过重复图片。";
    if (!fresh.length) return;
    activeImage = images.length;
    images.push(...fresh);
    writer?.changed();
    compare();
  } catch {
    error.textContent = "图片读取失败。";
  } finally {
    loading = false;
    showImage();
  }
}

field("recognize").onclick = async () => {
  const image = images[activeImage];
  if (!image || loading || busy || saved) return;
  const request = sequence;
  recognizing = true;
  showImage("本机识别中…");
  let message = "";
  try {
    const text = await invoke<string>("clip_image_ocr", {image});
    if (request !== sequence || closing || busy || saved) return;
    if (!text.trim()) throw Error();
    resetMarks();
    body.value += (body.value ? "\n\n" : "") + text;
    recognized.add(image);
    writer?.changed();
    toggle.hidden = true;
    compare();
  } catch {
    message = "识别失败，可保存原图";
  } finally {
    if (request === sequence) {
      recognizing = false;
      showImage(message);
      if (error.textContent === "正在识别文字，请稍后保存。") error.textContent = "";
    }
  }
};

// 图片可从任意输入框粘贴。普通文字仍由当前输入框处理。
form.addEventListener("paste", event => {
  if (event.defaultPrevented || !draft || busy || saved) return;
  const data = event.clipboardData;
  const pictures = Array.from(data?.files || []).filter(file => file.type.startsWith("image/"));
  if (pictures.length && !data?.getData("text/plain")) {
    event.preventDefault();
    void attach(pictures);
    return;
  }
  if (event.target !== body || !data || body.selectionEnd - body.selectionStart !== body.value.length) return;
  if (!data.getData("text/plain") && !data.getData("text/html")) return;
  if (field("source").value === inferredSource) field("source").value = "";
  draft.app = "";
  field("origin").textContent = "手动粘贴";
  const html = data.getData("text/html");
  resetMarks();
  if(generatedSummary && summary.value===generatedSummary){
    summary.value=generatedSummary="";
    field("summaryRow").hidden=true;
  }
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
  if(loading){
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
  if (busy || saved || !draft || !writer) return;
  if (loading) { error.textContent = "图片处理中，请稍后保存。"; return; }
  if (recognizing) { error.textContent = "正在识别文字，请稍后保存。"; return; }
  busy = submit.disabled = cancel.disabled = true;
  error.textContent = "";
  form.inert = true;
  try {
    const values = draftContent();
    const magpieId=draftId();
    const content=formatNote({...values,magpieId,magpieOriginal:beforeAI&&beforeAI!==values.body?beforeAI:undefined});
    const research=event.submitter?.id==="saveResearch";
    if(research){try{localStorage.setItem("research.focus",magpieId);}catch{/* 存储受限时仍允许保存 */}}
    await invoke("save_clip", { content, destination: draft.folder, research });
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
    summary.value=entry.summary||"";
    summaryPosition=entry.summaryPosition==="bottom"?"bottom":"top";
    generatedSummary=entry.generatedSummary||"";
    field("summaryRow").hidden=!summary.value;
    unmarked=entry.unmarked||"";
    beforeAI=entry.beforeAI||unmarked;
    polished=entry.polished==="true";
    revert.hidden=!unmarked;
    draft.app=field("origin").textContent=entry.app||"";
    const restored = entry.images ? JSON.parse(entry.images) : entry.image ? [entry.image] : [];
    if (!Array.isArray(restored) || restored.length > 8 ||
      !restored.every(v => typeof v === "string" && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+=*$/.test(v))) {
      throw Error("草稿图片损坏，请保留原草稿。");
    }
    if (restored.length) {
      images.push(...restored);
      showImage("已恢复原图");
      try {
        const link = JSON.parse(entry.magpieDocument || "null");
        if (validLink(link)) setDocument(link);
      } catch { /* 旧草稿没有关联字段 */ }
    }
    restoreTemplate(entry.template);
  } else inferTemplate();
  writer=autoDraft(field("draftState"),autosaveFields,()=>options,"","",recovered?.id);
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

function suggestMetadata(text:string,prefs:OrganizeOptions):Promise<ReturnType<typeof parseMetadata>> {
  return new Promise((resolve,reject)=>{
    let output="";
    aiChat([
      {role:"system",content:metadataPrompt(prefs)},
      {role:"user",content:Array.from(text).slice(0,16000).join("")}
    ],null,{
      onDelta:s=>{output+=s;},
      onError:reject,
      onDone(){
        try{resolve(parseMetadata(output,text,prefs));}
        catch{reject("未能识别模型返回的整理结果，请重试。");}
      }
    });
  });
}
