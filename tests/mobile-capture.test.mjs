import { test } from "node:test";
import assert from "node:assert/strict";
import { formatMobileNote, formatNote } from "../src/core/clip-format.js";
import { parse } from "../src/library/notes.js";

const capture = {
  id: "1".repeat(32),
  title: "",
  source: "https://example.org/a",
  body: "",
  note: "当时的想法",
  created: "2026-12-01T23:59:59+08:00",
  count: 0,
};
function roundtrip(fields, files = []) {
  const raw = formatMobileNote({ capture: { ...capture, ...fields }, files });
  return parse({ raw, name: "local:entry.md" });
}

test("仅分享链接，次日导入保留原始时间和独立想法", () => {
  const n = roundtrip({});
  assert.equal(n.magpieId, capture.id);
  assert.equal(n.source, capture.source);
  assert.equal(n.body.trim(), capture.source);
  assert.equal(n.thought, capture.note);
  assert.equal(n.date.getTime(), Date.parse(capture.created));
  assert.equal(n.raw, roundtrip({}).raw);
});

test("多图顺序、纯图片和选中内容可由桌面读取", () => {
  const files = ["a".repeat(64) + ".png", "1".repeat(64) + ".jpg"];
  const n = roundtrip({ count: 2, source: "" }, files);
  assert.deepEqual(n.images, files);
  assert.equal(n.title, "图片摘录");
  assert.equal(n.body.trim(), "");
  assert.equal(roundtrip({ body: "选中内容" }).body.trim(), "选中内容");
});

test("缺图、非法路径和空摘录不会生成正文，桌面保留原有校验", () => {
  assert.throws(() => roundtrip({ count: 1 }));
  assert.throws(() => roundtrip({ count: 1 }, ["../a.png"]));
  assert.throws(() => roundtrip({ source: "" }));
  assert.throws(() => formatNote(capture));
});

test("多段原音与图片分离，转写校对、移动文件和修改摘要均保留附件",async()=>{
  const {patchNote}=await import("../src/library/notes.js");
  const files=["7".repeat(64)+".png"],audio=["a".repeat(64)+".m4a","b".repeat(64)+".wav"];
  const n=roundtrip({count:1,audio,body:"九点集合。"},files);
  assert.deepEqual(n.audio,audio);
  assert.deepEqual(n.images,files);
  assert.doesNotMatch(n.search,/attachments|原始录音/);
  const moved=n.raw.replaceAll("](attachments/","](../attachments/").replaceAll("\n","\r\n");
  const edited=patchNote(parse({raw:moved,name:"local:行程/路线.md"}),{body:"九点半集合。",summary:"集合时间调整",tags:["旅行"]});
  const next=parse({raw:edited,name:n.name});
  assert.equal(next.body.trim(),"九点半集合。");
  assert.deepEqual(next.audio,audio);
  assert.deepEqual(next.images,files);
  assert.equal((edited.match(/\.\.\/attachments\//g)||[]).length,3);
  const voice=roundtrip({audio,source:""});
  assert.equal(voice.title,"语音记录");
  assert.equal(voice.body.trim(),"");
  assert.deepEqual(parse({name:voice.name,raw:patchNote(voice,{body:"补录文字"})}).audio,audio);
  for(const name of ["../x.mp3","file:///a","a".repeat(64)+".js","b".repeat(64)+".jpg"])
    assert.throws(()=>roundtrip({audio:[name]}));
  assert.throws(()=>roundtrip({audio:Array(9).fill(audio[0])}));
});
