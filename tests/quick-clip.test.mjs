import test from "node:test";
import assert from "node:assert/strict";
import { formatNote, render, splitHtml } from "../src/clip/format.ts";

const base = { title: "", body: "  **原文**\n\n    code", source: "", tags: "", note: "", app: "" };
test("Markdown keeps leading indentation and blank lines", () => {
  assert.ok(formatNote(base).endsWith(base.body+"\n"));
  assert.throws(() => formatNote({...base, body:"   "}));
});
test("metadata cannot inject YAML fields", () => {
  const md = formatNote({...base, tags:"#AI，系统,AI", title:'a"\n---\nsource: fake', note:"想法"});
  assert.equal(md.split("\n---\n").length, 2);
  assert.match(md, /tags: \["AI","系统"\]/);
  assert.ok(md.includes("## 我的想法\n\n想法"));
});
test("CF_HTML source and selected fragment only", () => {
  const sample = "Version:1.0\r\nSourceURL:https://example.org/a\r\n<html>before<!--StartFragment-->摘录<!--EndFragment-->after</html>";
  assert.deepEqual(splitHtml(sample), {source:"https://example.org/a", html:"摘录"});
});
const text = textContent => ({nodeType:3,textContent});
const tag = (nodeName, ...childNodes) => ({nodeName,childNodes});
test("formatting and links are preserved, active content is discarded", () => {
  const link = tag("A", text("链接"));
  link.getAttribute = () => "/read";
  const node = tag("P",tag("STRONG",text("重点")),link,tag("SCRIPT",text("danger")));
  assert.equal(render(node,"https://example.org/a").trim(), "**重点**[链接](<https://example.org/read>)");
  link.getAttribute = () => "javascript:alert(1)";
  assert.equal(render(link,""),"链接");
});
test("code blocks with inner fences stay intact", () => {
  const code = {nodeName:"PRE",textContent:"a\n```\nb"};
  assert.equal(render(code,"").trim(),"````\na\n```\nb\n````");
});
