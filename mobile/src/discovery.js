// 复用桌面检索语法、排序和引文验证。界面条件另存，切换筛选时保留手写的搜索词。
import { queryIndex } from "../../src/core/search.js";
import { questionRows } from "../../src/library/research-query.js";
import { historyFor } from "../../src/core/retrieval.js";
import { runHarness } from "../../src/core/knowledge-harness.js";

export const initial = {
  text: "",
  kind: "",
  favorite: false,
  later: false,
  thought: false,
  relation: "",
  days: 0,
  tag: "",
  site: "",
  sort: "rank",
  smart: true,
};
export const kinds = {
  plain: "随手记",
  image: "图片",
  audio: "录音",
  link: "网页",
};
export const marks = {
  favorite: "收藏",
  later: "稍后读",
  thought: "有想法",
};
export const relations = {
  duplicate: "重复内容",
  related: "同一来源",
};
// 旧版常用搜索把资料类型和标记都放在 kind。
export function normalizeFilters(value) {
  const f = { ...initial, ...value };
  if (Object.hasOwn(marks, f.kind)) f[f.kind] = true;
  // 旧版阅读状态不再作为隐形条件缩小手机的查找范围。
  delete f.reading;
  if (Object.hasOwn(relations, f.kind)) f.relation = f.kind;
  if (!Object.hasOwn(kinds, f.kind)) f.kind = "";
  return f;
}

// 去掉阅读条件后，原先不同的常用搜索可能相同或变成全库搜索。
export function normalizeSavedSearches(saved) {
  if (!Array.isArray(saved)) return [];
  const unique = new Map();
  for (const value of saved) {
    const f = normalizeFilters(value);
    if (!Object.keys(initial).every((key) => typeof f[key] === typeof initial[key])) continue;
    if (searchLabel(f)) unique.set(JSON.stringify(f), f);
  }
  return [...unique.values()];
}

export function find(index, filters, hits = []) {
  const f = normalizeFilters(filters);
  const { text, kind, days, tag, site, sort, smart } = f;
  const parts = [];
  if (kind === "image") parts.push("type:image");
  for (const key of Object.keys(marks)) if (f[key]) parts.push("is:" + key);
  if (f.relation) parts.push("is:" + f.relation);
  if (days) parts.push("days:" + days);
  if (tag) parts.push("tag:" + JSON.stringify(tag));
  if (site) parts.push("site:" + JSON.stringify(site));
  // 保持结构化过滤独立于手写查询，避免未闭合的引号吞掉筛选项。
  const limit = queryIndex(index, parts.join(" "));
  const result = queryIndex(index, text, [], () => (smart ? hits : []));
  const visible = index.notes.filter(
    (n) =>
      limit.matches(n) &&
      result.matches(n) &&
      (kind !== "link" || /^https?:\/\//i.test(n.source)) &&
      (kind !== "audio" || !!n.audio?.length) &&
      (kind !== "plain" || (!n.images.length && !n.audio?.length && !n.source)),
  );
  visible.sort(
    (a, b) =>
      (sort === "rank"
        ? result.compare(a, b)
        : sort === "title"
          ? a.title.localeCompare(b.title, "zh-CN")
          : 0) || (sort === "oldest" ? a.date - b.date : b.date - a.date),
  );
  return { visible, words: result.words, similar: result.similar };
}

export function searchLabel(f) {
  return [
    f.text.trim(),
    f.kind && kinds[f.kind],
    ...Object.entries(marks).map(([key, label]) => f[key] && label),
    relations[f.relation],
    f.days === 1 ? "今天" : f.days ? "近 " + f.days + " 天" : "",
    f.tag && "#" + f.tag,
    f.site,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function snippet(n, words, similar) {
  if (similar?.quote) return similar.quote;
  if (!words.length) return n.thought || n.summary;
  for (const field of [n.body, n.thought, n.summary, n.source, n.tags.join(" ")]) {
    const normalized = field.normalize("NFKC");
    const at = words
      .map((w) => normalized.toLowerCase().indexOf(w))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b)[0];
    if (at !== undefined) return (at > 12 ? "…" : "") + normalized.slice(Math.max(at - 12, 0), at + 90).trim();
  }
  return n.thought || n.summary;
}

// 问答复用相同选材规则。手机只展示已选原句，不把整个候选列表交给模型。
export async function gather(docs, question, client, mode = "ask", previous = [], options = {}) {
  return (await research(docs, question, client, mode, previous, options)).refs;
}
export async function research(docs, question, client, mode = "ask", previous = [], options = {}) {
  const { selected, steps, round, stopped } = await runHarness(docs, question, client, {
    ...options,
    mode,
    previous,
  });
  return { refs: [...selected], steps, round, stopped };
}
export function promptFor(question, refs, turns) {
  const rows = questionRows(question, refs, historyFor(question, refs, turns)).map((row) => ({
    title: row.title,
    text: row.text.slice(0, 450),
  }));
  // 原生接口限制为 24,000 字节。优先缩短历史和标题，保留每一段的完整证据及编号。
  const bytes = new TextEncoder();
  if (bytes.encode(JSON.stringify(rows)).byteLength > 24000) {
    rows.splice(1, rows.length - refs.length - 1);
    for (const row of rows) row.title = row.title.slice(0, 32);
  }
  return JSON.stringify(rows);
}
