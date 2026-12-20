import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { find, initial, gather, promptFor, snippet, normalizeFilters, normalizeSavedSearches, searchLabel } from "../mobile/src/discovery.js";
import { parse, patchNote } from "../src/library/notes.js";
import { buildIndex } from "../src/core/search.js";
import { formatMobileNote } from "../src/core/clip-format.js";
import { createClient } from "../src/semantic/client.js";
import { createEngine } from "../src/semantic/engine.js";
import { loadEncoder } from "../src/semantic/vectors.js";

function entry(letter, body, extra = {}, files = []) {
  const id = letter.repeat(32);
  const raw = formatMobileNote({
    capture: {
      id,
      body,
      source: "",
      created: new Date().toISOString(),
      title: "",
      note: "",
      count: files.length,
      ...extra,
    },
    files,
  });
  return parse({ name: "local:" + id + ".md", id, raw, version: "rev-" + letter });
}
const coast = entry(
  "a",
  "沿着公路到海边。记得带相机。",
  { source: "https://example.com/photo", note: "这是个人批注", title: "旅行计划" },
  ["d".repeat(64) + ".jpg"],
);
const garden = entry("b", "晚上的植物园拍摄。", { title: "夜间照片" });
const local = { status: () => ({ phase: "idle" }) };
test("桌面兼容的标记、标签和组合筛选，不丢失图片", () => {
  const edited = parse({
    ...coast,
    raw: patchNote(coast, { favorite: true, later: true, tags: ["旅行"], read: true }),
  });
  assert.deepEqual(edited.images, coast.images);
  const idx = buildIndex([garden, edited]);
  for (const kind of ["favorite", "later", "image", "link", "thought"]) {
    assert.deepEqual(
      find(idx, { ...initial, kind, days: 1, site: "example.com", tag: "旅行", text: "海边 -夜间" }).visible,
      [edited],
    );
  }
  assert.deepEqual(find(idx, { ...initial, kind: "unread" }).visible, find(idx, initial).visible);
  assert.deepEqual(find(idx, { ...initial, text: "批注" }).visible, [edited]);
  assert.match(snippet(edited, ["海边"]), /海边/);
});
test("旧常用搜索移除阅读条件，保留关键词和稍后读，去掉空项和重复项", () => {
  assert.deepEqual(normalizeSavedSearches([
    { kind: "unread" }, { reading: "read" }, { text: null },
    { reading: "read", later: true }, { kind: "later" },
    { reading: "unread", text: "旅行" }, { text: "旅行" },
  ]), [{ ...initial, later: true }, { ...initial, text: "旅行" }]);
});
test("常用搜索兼容旧标记，资料类型与标记组合时只保留同时命中的条目", () => {
  const recording = { ...coast, favorite: true, audio: ["clip.m4a"] };
  const other = { ...garden, audio: ["other.m4a"] };
  const photo = { ...entry("c", "海边"), favorite: true };
  const index = buildIndex([other, recording, photo]);
  const saved = normalizeFilters({ kind: "favorite", smart: false });
  assert.equal(saved.kind, "");
  assert.equal(saved.favorite, true);
  assert.deepEqual(normalizeFilters({ kind: "unread" }), initial);
  assert.deepEqual(normalizeFilters({ reading: "read", later: true }), { ...initial, later: true });
  assert.equal(normalizeFilters({ kind: "related" }).relation, "related");
  assert.equal(saved.smart, false);
  assert.equal(find(index, saved).visible.length, 2);
  const combined = { ...saved, kind: "audio" };
  assert.equal(searchLabel(combined), "录音 · 收藏");
  assert.deepEqual(find(index, combined).visible, [recording]);
  assert.deepEqual(find(index, { ...combined, reading: "unread", thought: true }).visible, [recording]);
  assert.deepEqual(find(index, { ...combined, reading: "read" }).visible, [recording]);
  assert.deepEqual(find(index, { ...combined, later: true }).visible, []);
  assert.deepEqual(find(index, { ...combined, text: "植物园" }).visible, []);
});
test("相近结果排在精确命中之后，不能突破范围或使用过期快照", () => {
  const idx = buildIndex([coast, garden]);
  const hits = [{ name: garden.name, version: garden.version, score: 0.8 }];
  const filters = { ...initial, text: "相机" };
  assert.deepEqual(find(idx, filters, hits).visible, [coast, garden]);
  assert.deepEqual(find(idx, { ...filters, kind: "image" }, hits).visible, [coast]);
  assert.deepEqual(find(idx, { ...filters, smart: false }, hits).visible, [coast]);
  assert.deepEqual(find(idx, filters, [{ ...hits[0], version: "stale" }]).visible, [coast]);
});
test("引用仅从范围内正文挑选，预览排除批注、图片和未选资料", async () => {
  const link = entry("c", "", { source: "https://example.org" });
  const refs = await gather([link, coast], "去海边要带什么相机", local);
  assert.ok(refs.length);
  for (const r of refs) assert.ok(r.note === coast && coast.body.includes(r.quote));
  const preview = promptFor("出行", refs, []);
  assert.doesNotMatch(preview, /批注|attachments|植物园|example\./);
  assert.equal((await gather([link], "概括", local, "overview")).length, 0);
  assert.equal((await gather([coast, garden], "找待办", local, "todo"))[0].quote, "记得带相机。");
  assert.deepEqual(await gather([garden], "为什么", local, "ask", refs), []);
  assert.deepEqual(await gather([coast], "火星地质", local), []);
});
test("应用内的中英文语义索引能够从同义问题定位逐字引文", async () => {
  const bytes = readFileSync(new URL("../src/semantic/potion-zh-en.bin", import.meta.url));
  const client = createClient((deliver, fail) => {
    const engine = createEngine(loadEncoder(bytes), deliver);
    return { postMessage: (m) => engine(m).catch(fail), terminate() {} };
  });
  const sleep = entry("d", "长期睡眠不足会增加心血管疾病的风险。");
  const ready = new Promise((resolve) =>
    client.subscribe((s) => {
      if (s.phase === "ready") resolve();
    }),
  );
  client.replace("iphone", [sleep, garden]);
  await ready;
  const query = "health risks of insomnia";
  const hits = await client.search(query);
  assert.equal(find(buildIndex([sleep, garden]), { ...initial, text: query }, hits).visible[0], sleep);
  const refs = await gather([sleep], query, client);
  assert.equal(refs[0].quote, sleep.body.trim());
  assert.deepEqual(await gather([garden], query, client), []);
});
