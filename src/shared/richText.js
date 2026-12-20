import { Lexer, marked } from "../library/vendor/marked.js";
import { photoIndex } from "../core/inline-photos.js";
import "./richText.css";

const allowed = new Set("p h1 h2 h3 h4 h5 h6 br hr em i strong b code pre ul ol li del blockquote table thead tbody tr td th a s sup sub mark u kbd details summary figure figcaption".split(" "));
const ignored = new Set("script style iframe template svg math object audio video noscript".split(" "));
function web(raw) {
  try {
    const url = new URL(raw);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url;
  } catch {}
}

// 只复制允许的结构。原始 HTML 只进入惰性模板，不挂载样式、事件、任意 URL 或本机文件路径。
export function richText(parent, raw, { files = [], photo, open, follow, used = new Set() } = {}) {
  const tmp = document.createElement("template");
  parent.classList.add("rich-body");
  try {
    const lexer = new Lexer({breaks:true, gfm:true});
    files.forEach((_, i) => { lexer.tokens.links["图片" + (i + 1)] = { href:"magpie-photo:" + (i + 1) }; });
    tmp.innerHTML = marked.parser(lexer.lex(raw));
  }
  catch { const pre = document.createElement("pre"); pre.textContent = raw; parent.append(pre); return; }
  function copy(node, target) {
    if (node.nodeType === 3) {
      if (target.closest("code,pre,a")) { target.append(node.data); return; }
      let at = 0;
      for (const match of node.data.matchAll(/==([^=\n]+)==/g)) {
        const mark = document.createElement("mark");
        mark.className = "emphasis";
        mark.textContent = match[1];
        target.append(node.data.slice(at, match.index), mark);
        at = match.index + match[0].length;
      }
      target.append(node.data.slice(at)); return;
    }
    const name = node.localName;
    if (!name || ignored.has(name)) return;
    if (name === "img") {
      const src = node.getAttribute("src") || "", index = photoIndex(src, files);
      const alt = node.getAttribute("alt") || "图片";
      if (index >= 0 && photo) {
        used.add(index);
        target.append(photo(files[index], alt));
      } else if (photo && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/]+=*$/.test(src) && src.length <= 4000000) {
        target.append(photo(src, alt));
      } else {
        const url = web(src);
        const fallback = document.createElement(url && open ? "button" : "span");
        fallback.className = "picture-link";
        fallback.textContent = url ? alt + " · " + url.hostname : alt + "（图片不可用）";
        if (url && open) {
          fallback.type = "button";
          fallback.title = "在浏览器中打开原图";
          fallback.onclick = e => { e.stopPropagation(); e.preventDefault(); open(url.href); };
        }
        target.append(fallback);
      }
      return;
    }
    if (name === "input" && node.type === "checkbox") {
      const check = document.createElement("input");
      check.type = "checkbox"; check.checked = node.checked; check.disabled = true;
      target.append(check); return;
    }
    if (!allowed.has(name)) {
      for (const sub of node.childNodes) copy(sub, target);
      return;
    }
    const child = document.createElement(name);
    if (name === "ol" && node.hasAttribute("start")) child.start = node.start;
    if ((name === "th" || name === "td") && ["right","center","left"].includes(node.align)) child.style.textAlign = node.align;
    if (name === "a") {
      const href = node.getAttribute("href");
      const handler = follow?.(href);
      const url = !follow && web(href);
      if (handler || (url && open)) {
        child.href = handler ? "#" : url.href;
        child.onclick = e => { e.preventDefault(); if (handler) handler(); else open(url.href); };
      }
    }
    target.append(child);
    for (const sub of node.childNodes) copy(sub, child);
  }
  for (const node of tmp.content.childNodes) copy(node, parent);
  return used;
}
