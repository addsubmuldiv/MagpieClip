import {invoke} from "@tauri-apps/api/core";
import {promptDeepResearch,queueResearch,resolveResearchPrompt} from "../shared/DeepResearch";
import {initClipI18n} from "./i18n";
import {t} from "../shared/i18n";
import {researchModel} from "../desktop/deep";
import {textDigest} from "./permissions.js";
import {usableText} from "../shared/captureAI";
import {addLocalFields,autoTitles,mediaTools} from "../desktop/mediaTools";
import {readPhoto} from "../shared/photo";
import {photograph,voiceClips} from "./media";
import {photoMark,dropPhoto} from "../core/inline-photos.js";
import {richEditor} from "../shared/richEditor";
import {chooseDocument, validLink, type DocumentLink} from "../shared/documentLinks";
import "../shared/documentLinks.css";
import {getOptions,autoKey,type OrganizeOptions} from "../shared/organizeOptions.js";
import {suggestMetadata} from "./ai";
import {aiFailure} from "../shared/aiResult.js";
import {describeProgress} from "../shared/aiRequest.js";
import {clipHost,draftHost,type Draft} from "../desktop/clip";
import {draftId,autoDraft,closeWindow,confirmClose,watchClose,queryDrafts,type AutoDraft} from "./draft-guard";
import { applyTemplate, convert, formatNote, webSource } from "./format";
import { currentTemplate, inferTemplate, restoreTemplate } from "./templates";
import { checkIdentity } from "./identity";
import {permissions, permissionsKey, saveCapture} from "./permissions.js";
import { bindActions, tagEditor } from "./controls";

const form = document.querySelector("form")!;
initClipI18n();
bindActions(form);
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const body = document.querySelector<HTMLTextAreaElement>("#body")!;
let editor:ReturnType<typeof richEditor>;
const submit = document.querySelector<HTMLButtonElement>("#saveClip")!;
const cancel = field("cancel");
const error = field("error");
let draft: Draft;
let writer:AutoDraft|undefined;
let closing=false;
let options=watchClose(close);
void draftHost.onOptions(()=>{
  options=queryDrafts();
  if(writer?.dirty) writer.changed();
});
let busy = false;
let saved = false;
let inferredSource = "";
const suggest = document.querySelector<HTMLButtonElement>("#suggest")!;
const feedback = field("feedback");
const stopAI=field("stopAI");
const failedAI=document.querySelector<HTMLDetailsElement>("#failedAI")!;
const returned=failedAI.querySelector("textarea")!;
const copyReturn=failedAI.querySelector("button")!;
copyReturn.onclick=async()=>{
  try{await navigator.clipboard.writeText(returned.value);copyReturn.textContent="已复制";}
  catch{returned.select();copyReturn.textContent="已选中，请手动复制";}
};
let generation:AbortController|undefined;
function stopGeneration(){generation?.abort();}
stopAI.onclick=stopGeneration;
window.addEventListener("pagehide",stopGeneration);
const autoSwitch = field("automatic");
const title = field("title");
const tags = tagEditor(field("tags"), field("tagList"));
const note = field("note");
const thought = document.querySelector<HTMLDetailsElement>("#thought")!;
function describeThought(){
  thought.querySelector("summary")!.textContent=t(note.value.trim()?"clip.thoughtFilled":"clip.thought");
}
note.oninput=describeThought;
const more=field("more");
const skipAI=field("skipAI");
const scope=field("sendScope");
const policy=field("reviewPolicy");
let organizedBody="";

// 只切换可见字段，避免重建表单时丢失模板、附件或用户正在编辑的草稿。
function compactMode(compact:boolean){
  form.classList.toggle("compact",compact);
  more.textContent=t(compact?"clip.more":"clip.less");
  more.setAttribute("aria-expanded",String(!compact));
  field("heading").textContent=t(compact?"clip.headingNew":"clip.headingClip");
  showOrigin();
}
function showOrigin(){
  const compact=form.classList.contains("compact");
  const source=field("source").value;
  field("source").title=source;
  const description=[currentTemplate()?.name,source].filter(Boolean).join(" · ");
  field("origin").textContent=compact?description:draft?.app||"";
  field("origin").title=description;
}
more.onclick=()=>{
  compactMode(!form.classList.contains("compact"));
  editor.focus();
};
field("templates").addEventListener("input",showOrigin);
function displayAutomation(){
  const {organize,research,cross,selection}=permissions();
  field("selectionStatus").hidden=!selection;
  const actions=[organize?"整理":"",research?"研究":""].filter(Boolean);
  field("afterSave").hidden=!actions.length;
  policy.textContent="保存后自动"+actions.join("、")+(scope.hidden?" · 详情 ▾":" · 收起 ▴");
  scope.textContent=[
    organize?"整理会发送正文前 16,000 字。":"",
    research?"研究会发送本篇标题和正文前 6,000 字，以及同库"+(cross?"允许联想的":"同项目的")+"最多两篇摘录标题和原文片段，每段不超过 800 字。":"",
    research?"共享服务开启研究时由 NAS 分析，同库最多 5 段正文，每段最多 1,500 字。":"",
    "纯图片不发送。「本次跳过」仅影响保存后的处理。"
  ].join("");
}
policy.onclick=()=>{
  scope.hidden=!scope.hidden;
  policy.setAttribute("aria-expanded",String(!scope.hidden));
  displayAutomation();
};
// 内容被编辑后，迟到的响应不能覆盖手写字段。再次生成仅刷新上次自动填写的值。
const summary=field("summary");
let summaryPosition:OrganizeOptions["position"]="top";
let generatedSummary="";
let unmarked="",beforeAI="",originalTranscript="";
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

summary.oninput=()=>{generatedSummary="";};
function resetMarks(){
  polished=false;
  unmarked="";
  revert.hidden=true;
}
revert.onclick=()=>{
  if(!unmarked)return;
  body.value=unmarked;
  editor.sync();
  resetMarks();
  writer?.changed();
  compare();
};
let generatedTitle = "";
let generatedTags = "";
title.oninput = () => { generatedTitle = ""; };
field("tags").oninput = () => { generatedTags = ""; };
function settings(page:string){
  return clipHost.settings(page).catch(e=>{feedback.textContent=String(e);});
}
field("settings").onclick=()=>settings("model");
field("organizeOptions").onclick=()=>settings("organize");
autoSwitch.onclick=()=>settings("clips");
async function generate(automatic=false,polish=false) {
  const beforeBody=body.value,content=polished?beforeBody:unmarked||beforeBody;
  const prefs={...getOptions(),polish:!automatic&&polish};
  if (suggest.disabled || busy || saved) return;
  if (!content.trim()) { feedback.textContent = "请先填写摘录内容。"; return; }
  const canTitle = prefs.title && (!title.value.trim() || title.value === generatedTitle);
  const canTags = prefs.tags && (!tags.value() || tags.value() === generatedTags);
  const canSummary=prefs.summary && (!summary.value.trim() || summary.value===generatedSummary);
  const beforeSummary=summary.value;
  if (!canTitle && !canTags && !canSummary && !prefs.bold && !prefs.highlight && !prefs.layout && !prefs.polish) { feedback.textContent = "已保留手填内容。清空想重新生成的字段即可。"; return; }
  const beforeTitle = title.value, beforeTags = tags.value();
  const current=generation=new AbortController();
  suggest.disabled = polishButton.disabled = true;
  suggest.hidden=true;stopAI.hidden=false;
  failedAI.hidden=true;failedAI.open=false;returned.value="";copyReturn.textContent="复制内容";
  feedback.textContent = "正在生成，可继续编辑或直接保存。";
  try {
    const result = await suggestMetadata(content,prefs,current.signal,p=>{
      feedback.textContent=describeProgress(p)+"，可继续编辑或直接保存。";
    });
    stopAI.hidden=true;
    if (saved || busy || closing || current.signal.aborted) return;
    if (body.value !== beforeBody) { feedback.textContent = "正文已修改，请重新生成。"; return; }
    if(prefs.polish){
      if(result.body===beforeBody){feedback.textContent="未生成新的润色建议。";return;}
      if(!await previewPolish(beforeBody,result.body)){feedback.textContent="已保留原文。";return;}
      if(busy||saved||closing||body.value!==beforeBody){feedback.textContent="内容已变化，请重新润色。";return;}
    }
    if (canTitle && title.value === beforeTitle) title.value = generatedTitle = result.title;
    if (result.tags.length && canTags && tags.value() === beforeTags) {
      tags.set(result.tags.join("，"));
      generatedTags=tags.value();
    }
    if(canSummary && result.summary && summary.value===beforeSummary){
      summary.value=generatedSummary=result.summary;
      summaryPosition=prefs.position;
      field("summaryRow").hidden=false;
    }
    if(prefs.bold || prefs.highlight || prefs.layout || prefs.polish){
      if(!beforeAI&&result.body!==beforeBody)beforeAI=beforeBody;
      body.value=result.body;
      editor.sync();
      const original=prefs.polish?beforeBody:unmarked||content;
      unmarked=result.body!==original?original:"";
      polished=!!unmarked&&(prefs.polish||polished);
      revert.hidden=!unmarked;
    }
    organizedBody=body.value;
    compare();
    if(!automatic||writer?.dirty)writer?.changed();
    suggest.textContent = "✦ 重新生成";
    feedback.textContent = !result.tags.length && canTags ? "未提取到具体标签，可以手填或重试。" : content.length > 16000 ? "仅使用前 16,000 个字符生成。" : "已生成，保留手填内容。";
  } catch (e) {
    const failure=aiFailure(e);
    feedback.textContent=failure.message;
    if(e instanceof Error&&"partial" in e&&typeof e.partial==="string"&&e.partial&&!current.signal.aborted){
      returned.value=e.partial;failedAI.hidden=false;
    }
  } finally {
    generation=undefined;
    stopAI.hidden=true;suggest.hidden=false;
    if(!saved)suggest.disabled=polishButton.disabled=false;
  }
}
suggest.onclick = ()=>generate();
polishButton.onclick=()=>generate(false,true);

function fill(text: string, html: string) {
  const rich = html ? convert(html, capturePhoto) : { markdown: "", source: "" };
  body.value = rich.markdown || text;
  if (!field("source").value) {
    inferredSource = rich.source;
    field("source").value = inferredSource;
  }
}

const images: string[] = [];
let activeImage = 0;
function capturePhoto(src:string) {
  if (!images.includes(src)) {
    if (images.length>=8) { error.textContent="最多保留 8 张图片，请检查正文。";return ""; }
    images.push(src);
  }
  activeImage=images.indexOf(src);
  showImage();
  return photoMark(activeImage);
}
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
  chooseDocument(clipHost.documents, doc => {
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
function localSetting() {
  const on=localStorage.getItem(autoTitles)==="yes";
  field("localTitles").setAttribute("aria-pressed",String(on));
  field("localTitles").textContent=(on?"关闭":"开启")+"本机自动补标题和标签";
}
localSetting();
field("localTitles").onclick=()=>{
  localStorage.setItem(autoTitles,localStorage.getItem(autoTitles)==="yes"?"no":"yes");
  localSetting();
};
const recordings=voiceClips(field("recordings"),()=>writer?.changed(),text=>{
  if (busy||saved||closing)return;
  body.value+=(body.value.trim()?"\n\n":"")+text;
  editor.sync();
  body.dispatchEvent(new Event("input",{bubbles:true}));
},message=>{error.textContent=message;});
field("record").onclick=()=>void recordings.start();
field("camera").onclick=()=>void photograph(file=>void attach([file]));
function draftFields() {
  return {
    summary:summary.value,summaryPosition,title: title.value, source: field("source").value, tags: tags.value(),
    body: body.value, note: note.value, app: draft.app, recordings:recordings.values(),
    image: images.length === 1 ? images[0] : "", images: images.length > 1 ? images : undefined,
  };
}

function tools(mode:"image"|"index"|"voice") {
  if(loading||recognizing||busy||closing)return;
  stopGeneration();
  const fields={...draftFields(),magpieOriginal:originalTranscript||beforeAI};
  mediaTools(fields,images.length,async i=>images[i],next=>{
    if(fields.body!==body.value||fields.title!==title.value||fields.tags!==tags.value()||fields.summary!==summary.value){
      error.textContent="内容已变化，请重新整理。";return;
    }
    if(next.body!==body.value){
      originalTranscript=next.magpieOriginal||fields.body;
      unmarked=body.value;body.value=next.body;revert.hidden=false;editor.sync();
    }
    compactMode(false);title.value=next.title;tags.set(next.tags);
    summary.value=next.summary;field("summaryRow").hidden=!next.summary;
    writer?.changed();compare();
  },mode,activeImage);
}
field("mediaTools").onclick=()=>tools(recordings.values().length?"voice":"index");
field("describePhoto").onclick=()=>tools("image");
function draftContent() {
  return applyTemplate(currentTemplate(),{...draftFields(),magpieDocument:related});
}

function autosaveFields() {
  const fields=draftFields();
  return {...fields,recordings:JSON.stringify(fields.recordings),originalTranscript,unmarked,beforeAI,polished:String(polished),generatedSummary,images:fields.images ? JSON.stringify(fields.images) : "",magpieDocument:JSON.stringify(related || null),template:JSON.stringify(currentTemplate()||null)};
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
field("source").oninput = ()=>{inferTemplate();showOrigin();};
body.oninput = () => {
  beforeAI="";resetMarks();
  activeImage=Math.max(0,Math.min(activeImage,images.length-1));
  if(!images.length)setDocument();
  showImage();
};

const preview = document.querySelector<HTMLImageElement>("#preview")!;
const status = field("recognition");
function showImage(message = "") {
  const image = images[activeImage];
  field("attachment").hidden = !image;
  field("camera").disabled = field("choose").disabled = loading || recognizing || images.length >= 8;
  field("prevImage").hidden = field("nextImage").hidden = images.length < 2;
  field("prevImage").disabled = field("nextImage").disabled = recognizing || loading;
  field("removeImage").disabled = loading;
  field("recognize").disabled = recognizing || loading || recognized.has(image);
  if (!image) { preview.removeAttribute("src"); return; }
  if(preview.getAttribute("src")!==image)preview.src = image;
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
  originalTranscript=dropPhoto(originalTranscript,activeImage);
  recognizing=false;
  editor.remove(images[activeImage]);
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
  sequence++;
  error.textContent = "";
  loading = true;
  showImage();
  try {
    const batch:string[]=[];
    for (const file of files)batch.push(await readPhoto(file));
    if(busy||closing||saved)return;
    editor.insert(batch);
    activeImage=Math.max(0,images.indexOf(batch[batch.length-1]));
  } catch(e) {
    error.textContent = e instanceof Error ? e.message : "图片读取失败。";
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
    const text = await clipHost.recognize(image);
    if (request !== sequence || closing || busy || saved) return;
    if (!text.trim()) throw Error();
    resetMarks();
    body.value += (body.value ? "\n\n" : "") + text;
    recognized.add(image);
    writer?.changed();
    editor.sync();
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
  }
});

function pasted(source:string){
  if (field("source").value === inferredSource) field("source").value = "";
  if(!field("source").value)field("source").value=inferredSource=source;
  draft.app = "";
  if(generatedSummary && summary.value===generatedSummary){
    summary.value=generatedSummary="";
    field("summaryRow").hidden=true;
  }
  inferTemplate();showOrigin();compare();
}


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
  stopGeneration();
  if(saved || !writer?.dirty){await closeWindow();return;}
  closing=true;
  try{
    await confirmClose(writer,()=>{
      const fields=draftFields();
      return formatNote({...fields,magpieOriginal:originalTranscript||beforeAI||undefined,magpieDocument:related,body:fields.body||fields.title||fields.note||"未完成的摘录"});
    },()=>form.requestSubmit());
  }finally{closing=false;}
}
cancel.onclick = close;
document.onkeydown = event => {
  if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open],.deep-panel")) return;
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
  stopGeneration();
  busy = submit.disabled = cancel.disabled = true;
  error.textContent = "";
  form.inert = true;
  try {
    const values = addLocalFields(draftContent());
    const id=draftId(),skip=skipAI.checked||!usableText(body.value);
    const {identity}=await options.catch(()=>({identity:""}));
    const showTopic=event.submitter?.id==="saveResearch";
    const researchHost={identity:()=>identity,model:researchModel,digest:textDigest};
    const prompt=!skip&&!showTopic&&!!identity
      ? await resolveResearchPrompt(researchHost,id,values.body)
      : {kind:"none" as const,skipped:false};
    const deep=prompt.kind==="auto"?prompt.job:undefined;
    const {queueFailed}=await saveCapture({
      id,deep,suppressResearch:prompt.kind!=="none"||prompt.skipped,scope:options,values,original:originalTranscript||beforeAI,destination:draft.folder,
      research:showTopic,
      skipAI:skip,alreadyOrganized:organizedBody===body.value,
    });
    saved = true;
    submit.dataset.saved = "1";
    submit.textContent = t("clip.saved");
    const postSaveErrors: string[] = [];
    try { await writer?.clear(); }
    catch(e){postSaveErrors.push("清理草稿失败：" + (e instanceof Error?e.message:String(e)));}
    try { await checkIdentity(values, true); }
    catch(e){postSaveErrors.push(e instanceof Error?e.message:String(e));}
    if(prompt.kind==="ask"){
      busy = false;
      const picked=await promptDeepResearch(researchHost,id,values.body,prompt.model,true);
      if(picked){
        try{
          queueResearch(picked);
          await invoke("resume_research");
        }catch{
          postSaveErrors.push("未能安排深入研究，可在知识库中手动启动。");
        }
      }
    }
    if(queueFailed){
      postSaveErrors.push("无法安排自动处理，可在知识库中手动整理或研究。");
    }
    if(postSaveErrors.length){
      error.textContent = "摘录已保存，但" + postSaveErrors.join("；");
      return;
    }
    await closeWindow();
  } catch (e) {
    error.textContent = (saved ? "摘录已保存，但后续处理失败（" : "保存失败，请重试（") + (e instanceof Error ? e.message : String(e)) + "）";
  } finally {
    busy = cancel.disabled = false;
    // 成功后若清理草稿或安排自动处理失败，仍然允许用户关闭窗口。
    form.inert=false;
    submit.disabled=saved;
    if(saved){
      field("clipEditor").inert=true;
      for(const el of form.querySelectorAll<HTMLInputElement>("input,button,textarea,select"))el.disabled=el!==cancel;
    }
  }
};

form.inert = true;
clipHost.initial().then(value => {
  draft = value;
  const recovered=value.recovery;
  field("folder").textContent = field("folder").title = value.folder;
  field("origin").textContent = value.app;
  field("source").value = inferredSource = webSource(value.source);
  if(!recovered)fill(value.text, value.html);
  // 编辑器复制时往往同时给出着色 HTML 和 Markdown 源码，优先保留缩进与标记。
  if (/^(code|cursor|notepad\+\+|typora|obsidian|windsurf)\.exe$/i.test(value.app) && value.text) {
    body.value = value.text;
  }
  if(recovered){
    skipAI.checked=true;
    const entry=recovered.values;
    if(entry.recordings)recordings.restore(entry.recordings);
    for(const key of ["title","body","source","note"])field(key).value=entry[key]||"";
    tags.set(entry.tags||"");
    thought.open=!!note.value;
    describeThought();
    summary.value=entry.summary||"";
    summaryPosition=entry.summaryPosition==="bottom"?"bottom":"top";
    generatedSummary=entry.generatedSummary||"";
    field("summaryRow").hidden=!summary.value;
    unmarked=entry.unmarked||"";
    beforeAI=entry.beforeAI||unmarked;
    originalTranscript=entry.originalTranscript||"";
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
  editor=richEditor(field("clipEditor"),body,{
    files:images,
    image:src=>{const img=new Image();img.src=src;return img;},
    attach:files=>void attach(files),error:message=>{error.textContent=message;},
    onPaste:pasted,selectPhoto:i=>{activeImage=i;showImage();}
  });
  compactMode(!recovered&&!body.value.trim());
  writer=autoDraft(field("draftState"),autosaveFields,()=>options,"","",recovered?.id);
  compare();
  form.inert = submit.disabled = false;
  editor.focus();
  // 仅对新摘录的初始选区自动发送。恢复草稿、编辑和切换窗口都不会触发。
  displayAutomation();
  window.addEventListener("storage",event=>{if(!event.key||event.key===autoKey||event.key===permissionsKey)displayAutomation();});
  if (!recovered && permissions().selection && usableText(body.value)) void generate(true);
}).catch(e => {
  form.inert = false;
  error.textContent = String(e);
});
