export {formatNote,splitTags,selectTemplate,applyTemplate,type ClipTemplate} from "../core/clip-format.js";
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

export function render(node: Node, source: string, image?: (src:string)=>string): string {
  if (node.nodeType === 3) return (node.textContent ?? "").replace(/\s+/g, " ").replace(/([\\`*_\[\]<>])/g, "\\$1");
  const tag = node.nodeName.toLowerCase();
  if (["script","style","iframe","object","svg","template","noscript","head"].includes(tag)) return "";
  if (tag === "pre" || tag === "code") {
    const text = node.textContent ?? "";
    const fence = "`".repeat((text.match(/`+/g) ?? []).reduce<number>((n, s) => Math.max(n, s.length + 1), tag === "pre" ? 3 : 1));
    return tag === "pre" ? "\n\n"+fence+"\n"+text+"\n"+fence+"\n\n" : fence+text+fence;
  }
  if (tag === "img") {
    const el=node as Element, src=el.getAttribute("src") || el.getAttribute("data-src") || "";
    const alt=(el.getAttribute("alt") || "图片").replace(/[\[\]\n]/g," ");
    if (/^data:image\/(?:png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(src) && image && src.length <= 3920030) {
      return image(src) || alt;
    }
    try {
      const url=src && webSource(new URL(src,source||undefined).href);
      if (url) return "!["+alt+"](<"+url+">)";
    } catch {}
    return "["+alt+"]";
  }
  if (tag==="table") {
    const rows=Array.from((node as HTMLTableElement).rows, row=>Array.from(row.cells, cell =>
      render(cell,source,image).trim().replace(/\|/g,"\\|").replace(/\n+/g,"<br>")));
    const width=rows.reduce((max,row)=>Math.max(max,row.length),0);
    if (!width) return "";
    rows.splice(1,0,Array(width).fill("---"));
    return "\n\n"+rows.map(row=>"| "+row.concat(Array(width-row.length).fill("")).join(" | ")+" |").join("\n")+"\n\n";
  }
  const inner = Array.from(node.childNodes, child => render(child, source, image)).join("");
  switch (tag) {
    case "br": return "\n";
    case "b": case "strong": return "**"+inner+"**";
    case "em": case "i": return "*"+inner+"*";
    case "s": case "strike": case "del": return "~~"+inner+"~~";
    case "mark": return "=="+inner+"==";
    case "hr": return "\n\n---\n\n";
    case "li": {
      const parent=node.parentElement;
      const prefix=parent?.tagName==="OL" ? ((parent as HTMLOListElement).start + Array.from(parent.children).indexOf(node as Element))+". " : "- ";
      return prefix+inner.trim().replace(/\n+/g,"\n"+" ".repeat(prefix.length))+"\n";
    }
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

export function convert(raw: string, image?: (src:string)=>string) {
  const { source, html } = splitHtml(raw);
  const template = document.createElement("template");
  template.innerHTML = html;
  return { source, markdown: render(template.content, source, image).trim() };
}
