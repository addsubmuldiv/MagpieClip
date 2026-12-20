// 长期记忆只保存用户明确选择的原文坐标。存储由宿主传入，不能用坐标扩大检索范围。
// 宿主可提供排除阅读标记的版本。范围、原文位置和其余元数据仍须逐项复核。
import { segments } from "../semantic/relations.js";
import { adjacent } from "../semantic/citations.js";

function locate(note, start, length) {
  if (!Number.isInteger(start) || start < 0 || !Number.isInteger(length) || length < 3 || length > 420)
    return;
  let previous;
  for (const part of segments(note.body)) {
    if (part.start > start && previous?.start !== start) break;
    if (
      part.end === start + length &&
      (part.start === start || (previous?.start === start && adjacent(note.body, previous, part)))
    )
      return note.body.slice(start, part.end);
    previous = part;
  }
}
// 同一段文字可能也出现在围栏或标题中，选择首个允许引用的位置。
export function evidencePointer({ note, quote }) {
  if (!note?.id || !note.version || note.trash || !quote || quote.length < 3 || quote.length > 420)
    return null;
  let prev;
  for (const part of segments(note.body)) {
    const start = part.end - quote.length;
    if (
      (start === part.start || (start === prev?.start && adjacent(note.body, prev, part))) &&
      note.body.slice(start, part.end) === quote
    )
      return { id: note.id, version: note.memoryVersion || note.version, start, length: quote.length };
    prev = part;
  }
  return null;
}
export function resolvePointer(allowed, p) {
  const note = allowed.get(p?.id);
  if (
    !note ||
    note.trash ||
    !note.version ||
    (note.version !== p.version && (!note.memoryVersion || note.memoryVersion !== p.version))
  )
    return null;
  const quote = locate(note, p.start, p.length);
  return quote ? { note, quote } : null;
}
// 升级之前已带星标的记录，旧指针存的是完整版本。只在仍可验证时换成稳定版本。
export function upgradePointers(storage, identity, note) {
  if (!identity || !note.memoryVersion || note.version === note.memoryVersion) return;
  const allowed = new Map([[note.id, note]]);
  for (const [prefix, grouped] of [
    ["magpie.evidence.v1.", false],
    ["magpie.research-memory.v1.", true],
  ]) {
    const key = prefix + identity;
    const raw = storage.getItem(key);
    if (!raw?.includes(note.version)) continue;
    const entries = JSON.parse(raw);
    let changed = false;
    for (const p of grouped ? entries.flatMap((t) => t.sources || []) : entries) {
      if (p?.version === note.version && resolvePointer(allowed, p)) {
        p.version = note.memoryVersion;
        changed = true;
      }
    }
    if (changed) storage.setItem(key, JSON.stringify(entries));
  }
}

export function createEvidenceMemory(storage, identity) {
  const key = "magpie.evidence.v1." + identity;
  function load() {
    try {
      const list = JSON.parse(storage.getItem(key) || "[]");
      return Array.isArray(list)
        ? list.filter((p) => p && typeof p.id === "string" && typeof p.version === "string")
        : [];
    } catch {
      return [];
    }
  }
  function save(list) {
    if (!identity) return false;
    try {
      if (list.length) storage.setItem(key, JSON.stringify(list));
      else storage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }
  function list(docs) {
    if (!identity) return [];
    const allowed = new Map(docs.filter((n) => !n.trash && n.version).map((n) => [n.id, n]));
    return load()
      .map((p) => resolvePointer(allowed, p))
      .filter(Boolean);
  }
  function set(ref, remember) {
    const pointer = evidencePointer(ref);
    if (!pointer) return false;
    const { id, version, start, length } = pointer;
    const items = load().filter(
      (p) =>
        p.id !== id ||
        (p.version !== version && p.version !== ref.note.version) ||
        p.start !== start ||
        p.length !== length,
    );
    if (remember) items.unshift({ id, version, start, length });
    return save(items);
  }
  return { list, set, clear: () => save([]) };
}
