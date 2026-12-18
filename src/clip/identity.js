// 两个窗口只共享摘要。索引用于提示，不能用于删除或阻止保存。
const indexKey = "clip.identities.v2";
export function sourceKey(text) {
  const value = text.trim();
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return value;
    url.hash = "";
    for (const k of [...url.searchParams.keys()]) {
      if (/^utm_/i.test(k)) url.searchParams.delete(k);
    }
    return url.href.replace(/\/$/, "");
  } catch { return value; }
}
export const bodyKey = text => text.trim().replace(/\r\n?/g, "\n");

async function digest(value) {
  if (!value) return "";
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function imageHash(image) {
  if (/^[a-f0-9]{64}\.(png|jpg)$/.test(image)) return image.split(".")[0];
  if (!/^data:image\/(png|jpeg);base64,/.test(image)) return digest(image);
  const binary = atob(image.slice(image.indexOf(",")+1));
  const bytes = new Uint8Array(binary.length);
  for (let i=0;i<bytes.length;i++) bytes[i]=binary.charCodeAt(i);
  const hash = await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,"0")).join("");
}

async function hashes({source, body, image, images}, hashImage=imageHash) {
  const pictures = images || (image ? [image] : []);
  return Promise.all([digest(sourceKey(source)), digest(bodyKey(body)), Promise.all(pictures.map(hashImage))]);
}
let generation = 0;
export async function cacheIdentities(notes) {
  const token = ++generation;
  try {
    const rows = [];
    for (let i = 0; i < notes.length; i += 24) {
      rows.push(...await Promise.all(notes.slice(i, i + 24).map(note => hashes(note))));
      if (generation !== token) return;
    }
    localStorage.setItem(indexKey, JSON.stringify(rows));
  } catch { /* 空间不足时正常使用知识库 */ }
}

// 输入标题、正文时复用当前窗口的图片摘要，移除后不再保留原图引用。
const currentHashes = new Map();
export async function checkIdentity(note, remember = false) {
  try {
    const pictures = note.images || (note.image ? [note.image] : []);
    for (const image of currentHashes.keys()) if (!pictures.includes(image)) currentHashes.delete(image);
    const ids = await hashes(note, image => {
      if (!currentHashes.has(image)) currentHashes.set(image, imageHash(image));
      return currentHashes.get(image);
    });
    const rows = JSON.parse(localStorage.getItem(indexKey) || "[]");
    if (remember) {
      rows.push(ids);
      localStorage.setItem(indexKey, JSON.stringify(rows));
      return "";
    }
    const same = i => ids[i] && rows.some(row => row[i] === ids[i]);
    return ids[2].some(id => rows.some(row => row[2].includes(id))) ? "已收藏过相同图片" : same(1) ? "已收藏过相同正文" :
      same(0) ? "已有同一来源的摘录" : "";
  } catch { return ""; }
}
