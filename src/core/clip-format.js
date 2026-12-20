import {audioType} from "./recordings.js";
import {withSummary} from "../shared/summary.js";

// 输入框、旧草稿和模板共用同一套标签规则，带空格的名称作为一个标签保留。
export function splitTags(raw) {
  return [...new Set(raw.split(/[,，、\n]/).map(x => x.trim().replace(/^#+/, "").trim()).filter(Boolean))];
}

export function formatNote(data) {
  return renderNote(data, new Date().toISOString(), []);
}

// 手机可能隔天才导入，附件已在本机按摘要落盘。只允许同一库根目录下的托管附件。
export function formatMobileNote({capture, files}) {
  if (files.length !== capture.count || files.some(name => !/^[a-f0-9]{64}\.(png|jpg)$/.test(name))) {
    throw new Error("图片尚未保存完整");
  }
  const audio = capture.audio ?? [];
  if(!Array.isArray(audio)||audio.length>8||audio.some(name=>!audioType(name)))throw Error("录音尚未保存完整");
  const body = capture.body.trim() ? capture.body : capture.source.trim();
  return renderNote({...capture, body, app:"iPhone", tags:"", magpieId:capture.id},
    new Date(capture.created).toISOString(), files, audio);
}

function renderNote(data, created, files, audio=[]) {
  if (!data.body.trim() && !data.image && !data.images?.length && !files.length && !audio.length) throw new Error("请填写摘录内容");
  const meta = {
    magpieId:data.magpieId,
    magpieOriginal:data.magpieOriginal,
    title: data.title.trim() || data.body.trim().split(/\r?\n/)[0].slice(0, 80) || (audio.length?"语音记录":"图片摘录"),
    summary: data.summary?.trim() || undefined,
    summaryPosition: data.summary?.trim() ? data.summaryPosition || "top" : undefined,
    image: data.images?.length ? undefined : data.image || undefined,
    images: data.images?.length ? data.images : undefined,
    magpieDocument: data.image || data.images?.length ? data.magpieDocument : undefined,
    source: data.source.trim(),
    app: data.app,
    created,
    tags: splitTags(data.tags),
  };
  const yaml = Object.entries(meta).filter(([,v]) => v !== undefined).map(([k,v]) => k+": "+JSON.stringify(v)).join("\n");
  const note = data.note.trim();
  // HTML 选区和旧模板可能带 CRLF。保持整篇换行一致，避免读取时把摘要块解析为正文。
  const raw=("---\n"+yaml+"\n---\n\n"+(note ? "## 我的想法\n\n"+note+"\n\n" : "")+"## 摘录\n\n"+data.body+"\n").replace(/\r\n/g,"\n");
  const content = meta.summary ? withSummary(raw,meta.summary,data.summaryPosition || "top") : raw;
  const links=[...audio.map(file=>"[原始录音](attachments/"+file+")"),
    ...files.map(file=>"![MagpieClip](attachments/"+file+")")];
  return links.length ? content+"\n"+links.join("\n")+"\n" : content;
}

export function selectTemplate(templates, source) {
  try {
    const host = new URL(source).hostname.toLowerCase();
    return templates.filter(t => t.domain && (host === t.domain || host.endsWith("." + t.domain)))
      .sort((a,b) => b.domain.length - a.domain.length)[0];
  } catch { return undefined; }
}

export function applyTemplate(t, data) {
  if (!t) return data;
  if (!t.pattern.includes("{{正文}}")) throw Error("模板中需要保留 {{正文}}");
  if (!data.body.trim() && !data.image && !data.images?.length) throw Error("请填写摘录内容");
  const title = data.title.trim() || data.body.trim().split(/\r?\n/)[0].slice(0,80) || "图片摘录";
  const fields = {
    正文: data.body, 标题: title, 来源: data.source.trim(), 日期: new Date().toLocaleDateString("zh-CN"),
  };
  return {...data, title, tags: data.tags + "," + t.tags,
    body: t.pattern.replace(/\{\{(正文|标题|来源|日期)\}\}/g, (_, field) => fields[field])};
}
