// 两个窗口只共享摘要。索引用于提示，不能用于删除或阻止保存。
const indexKey = "clip.identities.v1";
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

async function hashes({source, body, image}) {
  return Promise.all([digest(sourceKey(source)), digest(bodyKey(body)), digest(image)]);
}
let generation = 0;
export async function cacheIdentities(notes) {
  const token = ++generation;
  try {
    const rows = [];
    for (let i = 0; i < notes.length; i += 24) {
      rows.push(...await Promise.all(notes.slice(i, i + 24).map(hashes)));
      if (generation !== token) return;
    }
    localStorage.setItem(indexKey, JSON.stringify(rows));
  } catch { /* 空间不足时正常使用知识库 */ }
}

export async function checkIdentity(note, remember = false) {
  try {
    const ids = await hashes(note);
    const rows = JSON.parse(localStorage.getItem(indexKey) || "[]");
    if (remember) {
      rows.push(ids);
      localStorage.setItem(indexKey, JSON.stringify(rows));
      return "";
    }
    const same = i => ids[i] && rows.some(row => row[i] === ids[i]);
    return same(2) ? "已收藏过相同图片" : same(1) ? "已收藏过相同正文" :
      same(0) ? "已有同一来源的摘录" : "";
  } catch { return ""; }
}
