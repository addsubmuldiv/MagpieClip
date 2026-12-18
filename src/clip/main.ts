import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { convert, formatNote } from "./format";

interface Draft { text: string; html: string; app: string; folder: string; source?: string }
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
}).catch(e => {
  form.inert = false;
  error.textContent = String(e);
});
