// 跨会话的研究线索由用户命名。只记名称和经校验的引文位置，不保存对话或模型推断。
// 整组来源都可见才能显示名称，避免单条授权泄露其他课题的研究方向。
import { evidencePointer, resolvePointer } from "./evidence-memory.js";
import { termsOf } from "../semantic/citations.js";

const normal = (s) => s.normalize("NFKC").toLowerCase().trim();
const generic =
  /^(限制|适用|条件|反例|影响|差异|对比|不同|研究|问题|情况|结果|原因|方案|要点|区别|比较|分析|整理|总结|有何|好处|优点|缺点|计划|风险|方面|什么|相关|怎么|可以|以及|哪些|为什么|资料|建议|如何|需要|方法)$/;
export function recallThreads(query, threads) {
  const text = normal(query);
  if (!text) return [];
  const terms = termsOf(text).filter((t) => !generic.test(t));
  return threads
    .map((thread) => {
      const label = normal(thread.label);
      const exact = label.length >= 2 && text.includes(label);
      const common = terms.filter((t) => label.includes(t));
      const score = exact ? 100 : common.reduce((n, t) => n + Math.min(6, t.length), 0);
      return { thread, score: score >= 4 || common.includes(text) ? score : 0 };
    })
    .filter((r) => r.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((r) => r.thread);
}

export function createResearchMemory(storage, identity) {
  const key = "magpie.research-memory.v1." + identity;
  function load() {
    const data = JSON.parse(storage.getItem(key) || "[]");
    if (!Array.isArray(data)) throw Error();
    return data.filter(
      (t) =>
        t &&
        typeof t.id === "string" &&
        typeof t.label === "string" &&
        t.label.length <= 160 &&
        Array.isArray(t.sources) &&
        t.sources.length &&
        t.sources.length <= 12,
    );
  }
  function list(docs) {
    if (!identity) return [];
    const allowed = new Map(docs.map((n) => [n.id, n]));
    try {
      return load().flatMap(({ id, label, sources }) => {
        const refs = sources.map((p) => resolvePointer(allowed, p));
        return refs.every(Boolean) ? [{ id, label, refs }] : [];
      });
    } catch {
      return [];
    }
  }
  function change(update) {
    if (!identity) return false;
    try {
      const rows = update(load());
      if (!rows) return false;
      if (rows.length) storage.setItem(key, JSON.stringify(rows));
      else storage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }
  function save(label, refs) {
    const text = label.trim();
    if (!text || text.length > 160 || !refs.length || refs.length > 12) return false;
    const sources = refs.map(evidencePointer);
    if (!sources.every(Boolean)) return false;
    return change((rows) => {
      const old = rows.find((t) => t.label === text && JSON.stringify(t.sources) === JSON.stringify(sources));
      return old
        ? rows
        : [{ id: crypto.getRandomValues(new Uint32Array(4)).join("-"), label: text, sources }, ...rows];
    });
  }
  function rename(id, label) {
    const text = label.trim();
    if (!text || text.length > 160) return false;
    return change(
      (rows) => rows.some((t) => t.id === id) && rows.map((t) => (t.id === id ? { ...t, label: text } : t)),
    );
  }
  return {
    list,
    save,
    rename,
    forget: (id) => change((rows) => rows.filter((t) => t.id !== id)),
    clear: () => {
      try {
        if (!identity) return false;
        storage.removeItem(key);
        return true;
      } catch {
        return false;
      }
    },
  };
}
