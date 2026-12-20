// 仅在本机存放尚未提交的输入。用记录编号区分详情草稿，失效版本不覆盖新内容。
export const quickKey = "magpie.mobile.draft.v1";
export function readDraft<T>(key: string): T | undefined {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") ?? undefined;
  } catch {
    return;
  }
}

export function storeDraft(key: string, value?: object) {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export type QuickDraft = {
  id: string;
  created: string;
  body: string;
  source: string;
  title?: string;
  tags?: string;
  summary?: string;
  magpieOriginal?: string;
  magpieProjects?: string[];
  projectTitle?: string;
  audio?: string[];
  count: number;
};
// 图片放在独立事务里。输入文字不会重复序列化大文件，旧事务也不会覆盖新选择。
let database: Promise<IDBDatabase> | undefined;
async function photos(files?: File[], id?: string, key = "current") {
  if (!database)
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("magpie.mobile.drafts", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("photos");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const db = await database;
  return new Promise<File[]>((resolve, reject) => {
    const tx = db.transaction("photos", files ? "readwrite" : "readonly");
    const store = tx.objectStore("photos");
    let result: File[] = [];
    if (files) {
      if (files.length) store.put({ files, id }, key);
      else store.delete(key);
    } else {
      const req = store.get(key);
      req.onsuccess = () => {
        if (req.result?.id === id) result = req.result.files;
      };
    }
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error);
  });
}
export function writePhotos(id: string, files: File[], key?: string) {
  return photos(files, id, key);
}
export function readPhotos(id: string, key?: string) {
  return photos(undefined, id, key);
}
