import {audioType} from "../core/recordings.js";
import {withSummary,withoutSummary} from "../shared/summary.js";
export const key = s => s.normalize("NFKC").toLowerCase();
export const split = s => [...new Map(s.split(/[,，、\n]/).map(x => x.trim().replace(/^#+/, "")).filter(Boolean).map(x => [key(x), x])).values()];

// 只改动本次编辑涉及的行和段落，保留原有换行、未识别属性、代码缩进和正文空白。
function parts(raw) {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = raw.slice(bom.length);
  const nl = text.match(/\r?\n/)?.[0] || "\n";
  const head = /^---\r?\n([\s\S]*?)^---(?:\r?\n|$)/m.exec(text);
  const header = head?.index === 0 ? head[0] : "";
  const original = text.slice(header.length);
  const position = /^summaryPosition: "bottom"\r?$/m.test(header)?"bottom":"top";
  let summary="";
  try { const value=JSON.parse(/^summary: (.+)$/m.exec(header)?.[1]||'""');if(typeof value==="string")summary=value; } catch {}
  const rest = withoutSummary(original,summary,"top",nl);
  const sections = /^((?:\r?\n)*)(?:## 我的想法\r?\n(?:\r?\n)?([\s\S]*?)\r?\n(?:\r?\n)?)?## 摘录(?:\r?\n(?:\r?\n)?|$)/.exec(rest);
  const textBody = rest.slice(sections?.[0].length || 0);
  // 只识别末尾连续的托管附件。路径永远不传给后端，编辑时逐字保留整个后缀。
  const lines = textBody.split("\n");
  let end = lines.length;
  while (end && !lines[end-1].trim()) end--;
  const files = [], audio = [];
  while (end) {
    const match = /^!\[MagpieClip\]\((?:\.\.\/)*attachments\/([0-9a-f]{64}\.(?:png|jpg))\)\r?$/.exec(lines[end-1]);
    const recording = /^\[原始录音\]\((?:\.\.\/)*attachments\/([a-f0-9]{64}\.[a-z0-9]+)\)\r?$/.exec(lines[end-1]);
    if (match) files.push(match[1]);
    else if (recording && audioType(recording[1])) audio.push(recording[1]);
    else break;
    end--;
  }
  let body = textBody;
  if (files.length || audio.length) body = lines.slice(0,end).join("\n").replace(/\r$/, "");
  const suffix=textBody.slice(body.length);
  const clean=position==="bottom"?withoutSummary(body,summary,position,nl):body;
  return {bom,nl,header,rest,sections,body:clean,files:files.reverse(),audio:audio.reverse(),suffix,position,managed:rest!==original||body!==clean};
}
const normalize = text => text.replace(/\r\n/g, "\n");
export function parse(row) {
  const {header, body, sections, files,audio,position} = parts(row.raw);
  const meta = {};
  for (const line of header.split(/\r?\n/)) {
    const m = /^(title|tags|created|app|source|summary|folder|favorite|pinned|later|read|image|magpieId|magpieProjects|magpieOriginal|magpieDocument):\s*(.*)$/.exec(line);
    if (m) try { meta[m[1]] = JSON.parse(m[2]); } catch { meta[m[1]] = m[2]; }
  }
  const title = String(meta.title || body.trim().split(/\r?\n/)[0].replace(/^#+\s*/, "").slice(0, 90) || row.name.slice(row.name.indexOf(":") + 1));
  const tags = split(String(meta.tags || ""));
  const date = new Date(Date.parse(meta.created) || Date.parse(row.date));
  const source = String(meta.source || ""), app = String(meta.app || "");
  const summary = String(meta.summary || ""), thought = normalize(sections?.[2] || "");
  const path = row.trash?.original || row.name;
  const folder = path.slice(0, Math.max(path.indexOf(":") + 1, path.lastIndexOf("/")));
  const search = key([title, body, thought, source, app, summary, folder, ...tags].join("\n"));
  const images = files;
  if(typeof meta.image==="string" && /^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(meta.image)) images.unshift(meta.image);
  return {...row, magpieId:typeof meta.magpieId==="string"&&/^(?:[0-9a-f]{32}|[0-9a-f-]{36})$/.test(meta.magpieId)?meta.magpieId:"",
    magpieProjects:Array.isArray(meta.magpieProjects)&&meta.magpieProjects.every(id=>typeof id==="string"&&/^[a-zA-Z0-9_-]{1,100}$/.test(id))
      ?[...new Set(meta.magpieProjects)]:undefined,
    magpieOriginal:typeof meta.magpieOriginal==="string"?meta.magpieOriginal:"", created:String(meta.created || ""), magpieDocument:meta.magpieDocument, title, body:normalize(body), thought, source, app, tags, date, search, summary, folder,
    summaryPosition:position, audio, images, image:images[0] || "",
    later:meta.later === true, read:meta.read === true,
    favorite:meta.favorite === true, pinned:meta.pinned === true};
}

export function patchNote(note, changes) {
  const {bom, nl, header, rest, sections, body, suffix,managed} = parts(note.raw);
  let head = header;
  for (const field of ["title", "source", "summary", "summaryPosition", "tags", "folder", "favorite", "pinned", "later", "read", "magpieDocument", "magpieOriginal", "images"]) {
    if (!(field in changes) || JSON.stringify(changes[field]) === JSON.stringify(note[field])) continue;
    if (!head && /^---\r?\n/.test(rest)) throw Error("属性区未闭合，请先检查原文。");
    if (!head) head = "---" + nl + "---" + nl;
    const line = field + ": " + JSON.stringify(changes[field]);
    const matches = [...head.matchAll(new RegExp("^" + field + ":[^\\r\\n]*", "gm"))];
    if (matches.length > 1) throw Error("属性重复，请先检查原文。");
    if (matches.length) {
      const m = matches[0], tail = head.slice(m.index + m[0].length);
      if (/^\r?\n(?:[ \t]|- )/.test(tail)) throw Error("为保护原文，暂不修改多行属性。");
      head = head.slice(0, m.index) + line + tail;
    } else {
      const end = head.lastIndexOf("\n---") + 1;
      head = head.slice(0, end) + line + nl + head.slice(end);
    }
  }
  const format = value => normalize(value).replace(/\n/g, nl);
  const next = changes.body != null && changes.body !== note.body ? format(changes.body) : body;
  let prefix = sections?.[0] || "";
  if (changes.thought != null && changes.thought !== note.thought) {
    if (/^## 摘录\s*$/m.test(changes.thought)) throw Error("想法中不能单独使用“## 摘录”作为标题。");
    prefix = (sections?.[1] || "") + (changes.thought ? "## 我的想法" + nl + nl + format(changes.thought) + nl + nl : "") + "## 摘录" + nl + nl;
  }
  // 只移除当前记录里不再使用的图片链接，保留录音、历史文件和其他记录共用的图片。
  let tail=suffix;
  if(changes.retainedImages){
    const keep=new Set(changes.retainedImages);
    let index=0;
    if(note.images[0]?.startsWith("data:")){
      if(!keep.has(index++))head=head.replace(/^image: "data:image\/[^\r\n]*\r?\n/m,"");
    }
    tail=tail.replace(/^!\[MagpieClip\]\((?:\.\.\/)*attachments\/[0-9a-f]{64}\.(?:png|jpg)\)(?:\r?\n|$)/gm,
      line=>keep.has(index++)?line:"");
  }
  const content=bom+head+prefix+next;
  const marked=managed||"summary" in changes||"summaryPosition" in changes
    ?withSummary(content,changes.summary??note.summary,changes.summaryPosition??note.summaryPosition):content;
  return marked+(next && (tail.startsWith("!") || tail.startsWith("[原始录音](")) ? nl + nl : "")+tail;
}

// 仅折叠两个位置中路径和版本均一致的副本。文件夹视图仍可访问每一份文件。
export function groupReplicas(notes) {
  const seen=new Map(), result=[];
  for(const n of notes){
    if(n.trash||!n.version){result.push(n);continue;}
    const id=n.name.slice(n.name.indexOf(":")+1);
    const first=seen.get(id);
    if(first&&first.version===n.version){
      first.replica=n.name;
      continue;
    }
    const row={...n};
    seen.set(id,row);result.push(row);
  }
  return result;
}
