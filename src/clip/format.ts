import {withSummary} from "../shared/summary.js";
// 不挂载外部 HTML。只读惰性模板里的文本、结构和 HTTP(S) 链接。
export function webSource(raw?: string | null): string {
  const value = raw?.trim();
  if (!value || !/^https?:\/\//i.test(value) || /[\r\n]/.test(value)) return "";
  try {
    const url = new URL(value);
    return url.username || url.password ? "" : value;
  } catch { return ""; }
}

export function splitHtml(raw: string) {
  const start = "<!--StartFragment-->";
  const i = raw.indexOf(start);
  const j = raw.lastIndexOf("<!--EndFragment-->");
  const header = raw.slice(0, Math.max(0, raw.indexOf("<")));
  const source = webSource(/^SourceURL:[ \t]*(https?:\/\/[^\r\n]+)/im.exec(header)?.[1]);
  const html = i >= 0 && j > i ? raw.slice(i + start.length, j) : raw.slice(header.length);
  return { source, html };
}

export function render(node: Node, source: string): string {
  if (node.nodeType === 3) return (node.textContent ?? "").replace(/\s+/g, " ").replace(/([\\`*_\[\]<>])/g, "\\$1");
  const tag = node.nodeName.toLowerCase();
  if (["script","style","iframe","object","svg","template","noscript","head"].includes(tag)) return "";
  if (tag === "pre" || tag === "code") {
    const text = node.textContent ?? "";
    const fence = "`".repeat((text.match(/`+/g) ?? []).reduce<number>((n, s) => Math.max(n, s.length + 1), tag === "pre" ? 3 : 1));
    return tag === "pre" ? "\n\n"+fence+"\n"+text+"\n"+fence+"\n\n" : fence+text+fence;
  }
  const inner = Array.from(node.childNodes, child => render(child, source)).join("");
  switch (tag) {
    case "br": return "\n";
    case "b": case "strong": return "**"+inner+"**";
    case "em": case "i": return "*"+inner+"*";
    case "li": return "- "+inner.trim()+"\n";
    case "ol": case "ul": case "p": case "div": case "tr": return "\n\n"+inner.trim()+"\n\n";
    case "td": case "th": return inner+"\t";
    case "blockquote": return "\n\n> "+inner.trim().replace(/\n/g,"\n> ")+"\n\n";
    case "a": {
      const href = (node as Element).getAttribute("href");
      if (!href) return inner;
      try {
        const u = new URL(href, source || undefined);
        if (/^https?:$/.test(u.protocol)) return "["+inner+"](<"+u.href+">)";
      } catch { /* 无法解析的地址保留可见文本 */ }
      return inner;
    }
    default: return /^h[1-6]$/.test(tag) ? "\n\n"+"#".repeat(Number(tag[1]))+" "+inner.trim()+"\n\n" : inner;
  }
}

export function convert(raw: string) {
  const { source, html } = splitHtml(raw);
  const template = document.createElement("template");
  template.innerHTML = html;
  return { source, markdown: render(template.content, source).trim() };
}

// 输入框、旧草稿和模板共用同一套标签规则，带空格的名称作为一个标签保留。
export function splitTags(raw: string) {
  return [...new Set(raw.split(/[,，、\n]/).map(x => x.trim().replace(/^#+/, "").trim()).filter(Boolean))];
}

export function formatNote(data: {
  title: string; body: string; source: string; tags: string; note: string; app: string; magpieId?:string; magpieOriginal?:string; summary?: string; summaryPosition?: "top"|"bottom"; image?: string; images?: string[]; magpieDocument?: {name:string;title:string;created:string};
}) {
  if (!data.body.trim() && !data.image && !data.images?.length) throw new Error("请填写摘录内容");
  const meta = {
    magpieId:data.magpieId,
    magpieOriginal:data.magpieOriginal,
    title: data.title.trim() || data.body.trim().split(/\r?\n/)[0].slice(0, 80) || "图片摘录",
    summary: data.summary?.trim() || undefined,
    summaryPosition: data.summary?.trim() ? data.summaryPosition || "top" : undefined,
    image: data.images?.length ? undefined : data.image || undefined,
    images: data.images?.length ? data.images : undefined,
    magpieDocument: data.image || data.images?.length ? data.magpieDocument : undefined,
    source: data.source.trim(),
    app: data.app,
    created: new Date().toISOString(),
    tags: splitTags(data.tags),
  };
  const yaml = Object.entries(meta).filter(([,v]) => v !== undefined).map(([k,v]) => k+": "+JSON.stringify(v)).join("\n");
  const note = data.note.trim();
  // HTML 选区和旧模板可能带 CRLF。保持整篇换行一致，避免读取时把摘要块解析为正文。
  const raw=("---\n"+yaml+"\n---\n\n"+(note ? "## 我的想法\n\n"+note+"\n\n" : "")+"## 摘录\n\n"+data.body+"\n").replace(/\r\n/g,"\n");
  return meta.summary ? withSummary(raw,meta.summary,data.summaryPosition || "top") : raw;
}

export interface ClipTemplate {
  name: string; domain: string; tags: string; pattern: string;
}

export function selectTemplate(templates: ClipTemplate[], source: string) {
  try {
    const host = new URL(source).hostname.toLowerCase();
    return templates.filter(t => t.domain && (host === t.domain || host.endsWith("." + t.domain)))
      .sort((a,b) => b.domain.length - a.domain.length)[0];
  } catch { return undefined; }
}

export function applyTemplate(t: ClipTemplate | undefined, data: Parameters<typeof formatNote>[0]) {
  if (!t) return data;
  if (!t.pattern.includes("{{正文}}")) throw Error("模板中需要保留 {{正文}}");
  if (!data.body.trim() && !data.image && !data.images?.length) throw Error("请填写摘录内容");
  const title = data.title.trim() || data.body.trim().split(/\r?\n/)[0].slice(0,80) || "图片摘录";
  const fields: Record<string, string> = {
    正文: data.body, 标题: title, 来源: data.source.trim(), 日期: new Date().toLocaleDateString("zh-CN"),
  };
  return {...data, title, tags: data.tags + "," + t.tags,
    body: t.pattern.replace(/\{\{(正文|标题|来源|日期)\}\}/g, (_, field) => fields[field])};
}
