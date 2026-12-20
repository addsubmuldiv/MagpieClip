import { clipTitle } from "../../src/core/clip-format.js";
import { parse, patchNote, split } from "../../src/library/notes.js";
import type { Entry } from "./inbox";

function autoTitle(body: string, audio: boolean) {
  return clipTitle({ body, title: "", source: "", tags: "", app: "", note: "" }, audio);
}

// 手机写入时把纯链接同时保存在来源和正文里，编辑时只在来源处显示一次。
// 只将手机采集时由首行生成的标题视为自动标题，电脑和手填标题不随正文改动。
export function editFields(note: Entry) {
  const automatic = note.app === "iPhone" && note.title === autoTitle(note.body, !!note.audio.length);
  const urlOnly = /^https?:\/\/\S+$/i.test(note.source) && note.body.trim() === note.source;
  return {
    title: automatic ? "" : note.title,
    body: urlOnly ? "" : note.body.replace(/\n$/, ""),
    tags: note.tags.join("，"),
    thought: note.thought,
    source: note.source,
    summary: note.summary,
    magpieOriginal: note.magpieOriginal || "",
  };
}
export type EditFields = ReturnType<typeof editFields>;

export function editChanges(note: Entry, fields: EditFields, imageCount = note.images.length) {
  const original = editFields(note);
  const source = fields.source.trim();
  const hasMedia = !!(imageCount || note.audio.length);
  const content = fields.body.trim() ? fields.body : source;
  if (!content && !hasMedia) throw Error("请填写正文或来源，避免保存空记录。");
  if (/^## 摘录\s*$/m.test(fields.thought) && fields.thought !== original.thought)
    throw Error("请去掉想法中单独成行的「## 摘录」后再保存。");

  // 只回写实际变化的部分，避免改标签时顺带改动原文换行、标题或附件。
  const bodyChanged = fields.body !== original.body || (!fields.body.trim() && source !== note.source);
  const body = bodyChanged ? content + (note.body.endsWith("\n") ? "\n" : "") : note.body;
  const title = fields.title.trim() || autoTitle(body, !!note.audio.length);
  return {
    ...(bodyChanged ? { body } : {}),
    ...(bodyChanged && fields.magpieOriginal && !note.magpieOriginal
      ? { magpieOriginal: fields.magpieOriginal } : {}),
    ...(fields.title !== original.title || (!fields.title && bodyChanged) ? { title } : {}),
    ...(source !== original.source ? { source } : {}),
    ...(fields.tags !== original.tags ? { tags: split(fields.tags) } : {}),
    ...(fields.thought !== original.thought ? { thought: fields.thought } : {}),
    ...(fields.summary !== original.summary ? { summary: fields.summary.trim() } : {}),
  };
}

// 编辑器只改正文里的图号。保留的附件按旧清单排列，新文件追加在后面，拖动图片不需要复制文件。
export function keptImages(note: Entry, photos: (string | File)[]) {
  const kept: number[] = [];
  let from = 0;
  for (const photo of photos) {
    if (typeof photo !== "string") break;
    const index = note.images.indexOf(photo, from);
    if (index < 0) throw Error("图片顺序不一致");
    kept.push(index);
    from = index + 1;
  }
  return kept;
}

export function patchImages(note: Entry, changes: object, photos: (string | File)[], added: string[]) {
  const kept = keptImages(note, photos);
  if (photos.length > 8 || kept.length + added.length !== photos.length ||
      added.some(name => !/^[0-9a-f]{64}\.(?:png|jpg)$/.test(name))) throw Error("图片清单不完整");
  let raw = patchNote(note, { ...changes, retainedImages: kept });
  if (added.length) {
    const nl = raw.includes("\r\n") ? "\r\n" : "\n";
    const suffix = kept.some(i => !note.images[i].startsWith("data:")) || note.audio.length;
    raw = raw.replace(/(?:\r?\n)+$/, "") + nl + (suffix ? "" : nl) +
      added.map(name => "![MagpieClip](attachments/" + name + ")").join(nl) + nl;
  }
  const expected = kept.map(i => note.images[i]).concat(added);
  const saved = parse({ name: note.name, raw });
  if (saved.images.length !== expected.length || expected.some((file,i) => saved.images[i] !== file))
    throw Error("图片清单不一致");
  return { raw, editedImages: expected.filter(name => !name.startsWith("data:")) };
}
