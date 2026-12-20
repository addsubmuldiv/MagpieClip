import { test } from "node:test";
import assert from "node:assert/strict";
import { formatMobileNote, formatNote } from "../src/core/clip-format.js";
import { parse, patchNote } from "../src/library/notes.js";
import { editFields, editChanges, patchImages } from "../mobile/src/edits.ts";

const name = "local:sample.md";
const id = "a".repeat(32);
function mobile(fields = {}, files = []) {
  const capture = {
    id,
    created: "2026-12-02T12:00:00Z",
    title: "",
    body: "午后\n去走走",
    note: "",
    source: "",
    count: files.length,
    ...fields,
  };
  return parse({ name, raw: formatMobileNote({ capture, files }) });
}
function save(note, values) {
  const changes = editChanges(note, { ...editFields(note), ...values });
  return parse({ name, raw: patchNote(note, changes) });
}

test("编辑普通记录会更新自动标题、正文和搜索内容，不改变时间和编号", () => {
  const original = mobile();
  assert.equal(editFields(original).body, "午后\n去走走");
  const next = save(original, {
    body: "周六早上\n  看海\n\n第二段",
    tags: "旅行，旅行,周末",
    thought: "带伞",
    source: "日历",
  });
  assert.equal(next.title, "周六早上");
  assert.equal(editFields(next).body, "周六早上\n  看海\n\n第二段");
  assert.equal(next.source, "日历");
  assert.equal(next.thought, "带伞");
  assert.deepEqual(next.tags, ["旅行", "周末"]);
  assert.doesNotMatch(next.search, /午后|去走走/);
  assert.match(next.search, /看海/);
  assert.equal(next.magpieId, id);
  assert.equal(next.created, original.created);
  assert.equal(save(next, {}).raw, next.raw);
  assert.equal(save(save(next, { title: "出行" }), { body: "改道" }).title, "出行");
});

test("链接只在来源出现一次，修改网址、补正文和清空均不会留下旧网址", () => {
  const source = "https://example.org/a";
  const note = mobile({ source, body: "" });
  assert.equal(editFields(note).body, "");
  const next = save(note, { source: source + "bc" });
  assert.equal(next.body.trim(), source + "bc");
  assert.equal(next.title, source + "bc");
  const expanded = save(next, { body: "行程" });
  assert.equal(expanded.source, next.source);
  assert.equal(expanded.body.trim(), "行程");
  assert.equal(save(expanded, { source: "" }).body, expanded.body);
  assert.throws(() => save(next, { source: "" }), /空记录/);
  assert.throws(() => save(mobile(), { body: "  \n" }), /空记录/);
  assert.throws(() => save(mobile(), { thought: "内容\n## 摘录\n正文" }), /想法/);
});

test("图片、录音和图文混合记录可反复编辑正文并保留原始附件及阅读标记", () => {
  const files = ["1".repeat(64) + ".jpg", "2".repeat(64) + ".png"];
  const recording = "3".repeat(64) + ".m4a";
  for (const audio of [[], [recording]])
    for (const pictures of [[], files]) {
      if (!audio.length && !pictures.length) continue;
      const n = mobile({ audio, body: "" }, pictures);
      const flagged = parse({ name, raw: patchNote(n, { favorite: true, read: true, later: true }) });
      const text = save(flagged, { body: "集合时间\n九点" });
      assert.equal(editFields(text).body, "集合时间\n九点");
      assert.equal(text.title, "集合时间");
      const blank = save(text, { body: "" });
      const retyped = save(blank, { body: "重新校对" });
      for (const n of [text, blank, retyped]) {
        assert.deepEqual(n.images, pictures);
        assert.deepEqual(n.audio, audio);
        assert.ok(n.favorite && n.later && n.read);
        assert.equal(n.magpieId, id);
      }
      assert.equal(retyped.body.trim(), "重新校对");
    }
});

test("电脑来源记录保留其标题、摘要、标记、未识别属性和换行", () => {
  for (const summaryPosition of ["top", "bottom"]) {
    const raw = formatNote({
      magpieId: id,
      app: "Mac",
      title: "原文",
      body: "原文",
      note: "想法",
      source: "网页",
      summary: "摘要",
      summaryPosition,
      tags: "杭州",
    })
      .replace("title:", "custom: 1\nfavorite: true\ntitle:")
      .replaceAll("\n", "\r\n");
    const n = parse({ name, raw });
    assert.equal(save(n, {}).raw, raw);
    const next = save(n, { body: "新内容\n  缩进" });
    assert.equal(next.title, "原文");
    assert.equal(editFields(next).body, "新内容\n  缩进");
    assert.equal(next.body, "新内容\n  缩进\n");
    assert.equal(next.thought, "想法");
    assert.equal(next.summary, "摘要");
    assert.equal(next.favorite, true);
    assert.match(next.raw, /custom: 1\r\n/);
    assert.doesNotMatch(next.raw, /(?<!\r)\n/);
    assert.equal(save(next, { summary: "修改摘要" }).summary, "修改摘要");
  }
});

test("手机图文编辑保留录音、图号、缩进和原始换行，移除最后一张图后允许只存录音", () => {
  const a = "a".repeat(64) + ".jpg", b = "b".repeat(64) + ".png";
  const c = "c".repeat(64) + ".png", audio = ["d".repeat(64) + ".m4a"];
  const old = mobile({audio, body:"## 山路\n\n![图片2]\n\n![图片1]"}, [a,b]);
  const note = parse({name, raw:old.raw.replace(/\n/g,"\r\n")});
  const body = "## 山路\n\n![图片2]\n\n    路线\n\n![图片1]\n";
  const edited = patchImages(note, {body}, [b, new File(["test"],"photo.png")], [c]);
  assert.deepEqual(edited.editedImages, [b,c]);
  assert.doesNotMatch(edited.raw, /(?<!\r)\n/);
  const result = parse({name,raw:edited.raw});
  assert.deepEqual(result.audio, audio);
  assert.deepEqual(result.images,[b,c]);
  assert.equal(result.body.trim(), body.trim());
  const final = parse({name,raw:patchImages(result,{body:""},[],[]).raw});
  assert.deepEqual(final.images,[]);
  assert.deepEqual(final.audio,audio);
  assert.throws(() => patchImages(note,{body},[b,a],[]));
  assert.throws(() => editChanges(mobile({body:""},[a]),editFields(mobile({body:""},[a])),0));
});
