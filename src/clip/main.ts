import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { convert, formatNote } from "./format";

interface Draft { text: string; html: string; app: string; folder: string; source?: string; ai?: boolean; automatic?: boolean }
const form = document.querySelector("form")!;
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const body = document.querySelector<HTMLTextAreaElement>("#body")!;
const toggle = field("toggle");
const submit = document.querySelector<HTMLButtonElement>("button[type=submit]")!;
const cancel = field("cancel");
const error = field("error");
let draft: Draft;
let busy = false;
let saved = false;
let inferredSource = "";
const suggest = document.querySelector<HTMLButtonElement>("#suggest")!;
const feedback = field("feedback");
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
    feedback.textContent = "点击生成可整理本条摘录。自动设置从下次摘录生效。";
  } catch (e) { feedback.textContent = String(e); }
};
async function generate() {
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
    const result = await invoke<{title:string; tags:string[]}>("suggest", {content});
    if (saved || busy) return;
    if (body.value !== content) { feedback.textContent = "正文已修改，请重新生成。"; return; }
    if (canTitle && title.value === beforeTitle) title.value = generatedTitle = result.title;
    if (canTags && tags.value === beforeTags) tags.value = generatedTags = result.tags.join("，");
    suggest.textContent = "✦ 重新生成";
    feedback.textContent = content.length > 16000 ? "仅使用前 16,000 个字符生成。" : "已生成，保留手填内容。";
  } catch (e) { feedback.textContent = String(e); }
  finally { suggest.disabled = false; }
}
suggest.onclick = generate;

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
    const original = body.value === rich.markdown;
    body.value = original ? text : rich.markdown;
    toggle.textContent = original ? "使用富文本转换结果" : "使用原文";
  };
}

body.oninput = () => { toggle.hidden = true; };
body.onpaste = event => {
  const data = event.clipboardData;
  if (!data || !draft || body.selectionEnd - body.selectionStart !== body.value.length) return;
  if (field("source").value === inferredSource) field("source").value = "";
  draft.app = "";
  field("origin").textContent = "手动粘贴";
  const html = data.getData("text/html");
  if (!html) return;
  event.preventDefault();
  fill(data.getData("text/plain"), html);
};

async function close() {
  if (!busy) await getCurrentWindow().close();
}
cancel.onclick = close;
document.onkeydown = event => {
  if (event.isComposing) return;
  if (event.key === "Escape") void close();
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    if (!submit.disabled) form.requestSubmit();
  }
};

form.onsubmit = async event => {
  event.preventDefault();
  if (busy || saved || !draft) return;
  busy = submit.disabled = cancel.disabled = true;
  error.textContent = "";
  try {
    const content = formatNote({
      title: field("title").value, source: field("source").value, tags: field("tags").value,
      body: body.value, note: field("note").value, app: draft.app,
    });
    await invoke("save_clip", { content, destination: draft.folder });
    saved = true;
    submit.textContent = "已保存";
    await getCurrentWindow().close();
  } catch (e) {
    error.textContent = String(e);
  } finally {
    busy = cancel.disabled = false;
    submit.disabled = saved;
  }
};

form.inert = true;
invoke<Draft>("clip_draft").then(value => {
  draft = value;
  field("folder").textContent = field("folder").title = value.folder;
  field("origin").textContent = value.app;
  if (value.source) {
    field("source").value = inferredSource = value.source;
  }
  fill(value.text, value.html);
  // 编辑器复制时往往同时给出着色 HTML 和 Markdown 源码，优先保留缩进与标记。
  if (/^(code|cursor|notepad\+\+|typora|obsidian|windsurf)\.exe$/i.test(value.app) && !toggle.hidden) {
    body.value = value.text;
    toggle.textContent = "使用富文本转换结果";
  }
  form.inert = submit.disabled = false;
  (body.value ? field("title") : body).focus();
  if (value.ai) {
    field("ai").hidden = false;
    if (value.automatic && body.value.trim()) void generate();
  }
}).catch(e => {
  form.inert = false;
  error.textContent = String(e);
});
