import { patchImages } from "./edits";
import { scheduleIndex } from "./organize";
import { invoke } from "@tauri-apps/api/core";
import { formatMobileNote } from "../../src/core/clip-format.js";
import { upgradePointers } from "../../src/core/evidence-memory.js";
import { parse, patchNote } from "../../src/library/notes.js";

export type Capture = {
  id: string;
  created: string;
  body: string;
  source: string;
  note: string;
  title: string;
  tags?: string;
  summary?: string;
  magpieOriginal?: string;
  magpieProjects?: string[];
  count: number;
  audio?: string[];
};
export type Entry = {
  remoteScope?: string;
  magpieId: string;
  name: string;
  version: string;
  memoryVersion: string;
  magpieOriginal: string;
  magpieProjects?: string[];
  raw: string;
  search: string;
  summary: string;
  tags: string[];
  favorite: boolean;
  later: boolean;
  read: boolean;
  id: string;
  body: string;
  title: string;
  thought: string;
  source: string;
  app: string;
  date: Date;
  images: string[];
  audio: string[];
};

export const identifier = () => crypto.randomUUID().replaceAll("-", "");

// 只刷新整理前的同一版本，避免分享导入多条记录时每次整理都重新读取整个知识库。
export function onIndexed(apply: (note: Entry, previous: string) => void) {
  function receive(event: Event) {
    const { note, previous } = (event as CustomEvent<{ note: Entry; previous: string }>).detail;
    apply(note, previous);
  }
  window.addEventListener("magpie-indexed", receive);
  return () => window.removeEventListener("magpie-indexed", receive);
}

async function finish(id: string) {
  const prepared = await invoke<{ capture: Capture; files: string[] }>("prepare", { id });
  const markdown = formatMobileNote(prepared);
  const version = await invoke<string>("commit", { id, markdown });
  scheduleIndex(prepared.capture, async (changes) => {
    const entry = decode([id, markdown, version, ""]);
    const note = await update(entry, changes);
    window.dispatchEvent(new CustomEvent("magpie-indexed", { detail: { note, previous: version } }));
  });
}

// 收件、恢复和刷新共用串行入口。前后台切换和保存同时发生时不能重复消费清单。
let tail = Promise.resolve();
function serial<T>(work: () => Promise<T>) {
  const result = tail.then(work);
  tail = result.then(
    () => {},
    () => {},
  );
  return result;
}

type Row = [string, string, string, string];
function decode([id, raw, version, memoryVersion]: Row): Entry {
  return { ...parse({ name: "local:" + id + ".md", raw }), id, version, memoryVersion };
}

export function update(
  note: Entry,
  changes: Partial<
    Pick<Entry, "favorite" | "later" | "magpieOriginal" | "tags" | "thought" | "summary" | "title" | "body" | "source">
  >,
  photos?: (string | File)[],
) {
  return serial(async () => {
    let raw: string;
    let editedImages: string[] | undefined;
    if (photos) {
      const added: string[] = [];
      for (const file of photos) {
        if (typeof file !== "string") added.push(await invoke<string>("edit_image", await file.arrayBuffer()));
      }
      ({ raw, editedImages } = patchImages(note, changes, photos, added));
    } else {
      raw = patchNote(note, changes);
    }
    // 旧记忆不可读时仍允许把用户的补记写进本机库。
    try {
      upgradePointers(localStorage, "iphone", note);
    } catch {}
    const [version, memoryVersion] = await invoke<[string, string]>("update_note", {
      id: note.id,
      version: note.version,
      raw, editedImages,
    });
    return decode([note.id, raw, version, memoryVersion]);
  });
}

export type FailedCapture = { id: string; capture?: Capture };
// 研究只读已入库的记录。不要在核对引用时顺带消费分享收件箱。
async function pages(full: boolean) {
  const entries: Entry[] = [];
  do {
    const page = await invoke<Row[]>("library_page", { offset: entries.length });
    entries.push(...page.map(decode));
    if (page.length < 50) break;
  } while (full);
  return entries;
}
export const librarySnapshot = () => serial(() => pages(true));

export function refresh(full = false) {
  return serial(async () => {
    const [ids, errors] = await invoke<[string[], string[]]>("recover");
    const failures = new Set(errors);
    for (const id of ids) {
      try {
        await finish(id);
      } catch {
        failures.add(id);
      }
    }
    const failed: FailedCapture[] = [];
    for (const id of failures) {
      try {
        failed.push({ id, capture: await invoke<Capture>("receipt", { id }) });
      } catch {
        failed.push({ id });
      }
    }
    return { entries: await pages(full), failed };
  });
}

async function stage(id: string, images: File[]) {
  for (const [index, file] of images.entries()) {
    await invoke("stage_image", await file.arrayBuffer(), {
      headers: {
        "x-capture-id": id,
        "x-image-index": String(index),
      },
    });
  }
}

export function repair(id: string, files: File[]) {
  return serial(async () => {
    const replacement = files.length ? identifier() : null;
    if (replacement) await stage(replacement, files);
    const args = { id, replacement, count: files.length };
    const prepared = await invoke<{ capture: Capture; files: string[] }>("repair", {
      ...args,
      markdown: null,
    });
    await invoke("repair", { ...args, markdown: formatMobileNote(prepared) });
  });
}

export function save(capture: Capture, images: File[]) {
  return serial(async () => {
    await stage(capture.id, images);
    await invoke("accept", { capture });
    try {
      await finish(capture.id);
      return true;
    } catch {
      return false;
    } // 清单已发布，后续重试复用原编号。
  });
}

export function quickEntry() {
  return invoke<number>("quick_entry");
}
export async function picture(name: string, scope?:string) {
  // 桌面旧摘录可能直接嵌入图片，独立附件仍通过本机按文件名和摘要复核。
  if (/^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(name)) return name;
  const bytes = await invoke<ArrayBuffer>("attachment", { name, scope });
  return URL.createObjectURL(new Blob([bytes], { type: name.endsWith(".png") ? "image/png" : "image/jpeg" }));
}

// 快速记录和已有记录走同一套系统取图流程，取消或读取失败也要清理临时目录。
export type PhotoSource = "camera" | "album" | "files";
export async function choosePhotos(source: PhotoSource, limit: number) {
  try {
    const types = await invoke<string[]>("pick_images", { source, limit });
    const photos: File[] = [];
    for (const type of types) {
      const data = await invoke<ArrayBuffer>("picked_image", { index: photos.length });
      photos.push(new File([data], "image-" + photos.length, { type }));
    }
    return photos;
  } finally {
    await invoke("clear_picked").catch(() => {});
  }
}
