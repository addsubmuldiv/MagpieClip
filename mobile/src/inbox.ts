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
  count: number;
  audio?: string[];
};
export type Entry = {
  name: string;
  version: string;
  memoryVersion: string;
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
  date: Date;
  images: string[];
  audio: string[];
};

export const identifier = () => crypto.randomUUID().replaceAll("-", "");

async function finish(id: string) {
  const prepared = await invoke<{ capture: Capture; files: string[] }>("prepare", { id });
  await invoke("commit", { id, markdown: formatMobileNote(prepared) });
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
    Pick<Entry, "favorite" | "later" | "read" | "tags" | "thought" | "summary" | "title" | "body">
  >,
) {
  return serial(async () => {
    const raw = patchNote(note, changes);
    // 旧记忆不可读时仍允许把用户的补记写进本机库。
    try {
      upgradePointers(localStorage, "iphone", note);
    } catch {}
    const [version, memoryVersion] = await invoke<[string, string]>("update_note", {
      id: note.id,
      version: note.version,
      raw,
    });
    return decode([note.id, raw, version, memoryVersion]);
  });
}

export type FailedCapture = { id: string; capture?: Capture };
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
    const entries: Entry[] = [];
    do {
      const page = await invoke<Row[]>("library_page", { offset: entries.length });
      entries.push(...page.map(decode));
      if (page.length < 50) break;
    } while (full);
    return { entries, failed };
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
export async function picture(name: string) {
  // 桌面旧摘录可能直接嵌入图片，独立附件仍通过本机按文件名和摘要复核。
  if (/^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(name)) return name;
  const bytes = await invoke<ArrayBuffer>("attachment", { name });
  return URL.createObjectURL(new Blob([bytes], { type: name.endsWith(".png") ? "image/png" : "image/jpeg" }));
}
