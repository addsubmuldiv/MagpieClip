import test from "node:test";
import assert from "node:assert/strict";
import { applyTemplate, selectTemplate, formatNote, render, splitHtml, splitTags, webSource } from "../src/clip/format.ts";

const base = { title: "", body: "  **原文**\n\n    code", source: "", tags: "", note: "", app: "" };
test("tag chips and old drafts use the same separators, preserve compound tags and remove duplicates", () => {
  const tags = " #大模型、 #Agent team ，大模型,\n## 训练效率，";
  const chips = splitTags(tags);
  assert.deepEqual(chips, ["大模型", "Agent team", "训练效率"]);
  assert.ok(formatNote({...base,tags}).includes("tags: "+JSON.stringify(chips)));
});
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
test("source keeps article query and anchor but rejects non-web and credential URLs", () => {
  const url = "https://example.org/article?id=42#section";
  assert.equal(webSource(url), url);
  assert.ok(formatNote({...base,source:webSource(url)}).includes(url));
  for (const invalid of ["file:///private", "javascript:alert(1)", "https://user:pass@example.org", "https://example.org\nfake"]) {
    assert.equal(webSource(invalid), "");
  }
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

test("image-only note includes the original and remains editable without OCR", () => {
  const image = "data:image/png;base64,AA==";
  const md = formatNote({...base, image, body:""});
  assert.ok(md.includes('image: "' + image + '"'));
  assert.ok(md.includes('title: "图片摘录"'));
  assert.ok(!formatNote(base).includes("image:"));
});
test("multiple pictures preserve order and share a document link without a duplicate image field", () => {
  const images = ["data:image/png;base64,AA==", "data:image/jpeg;base64,AQ=="];
  const magpieDocument = {name:"local:a.md", title:"A", created:""};
  const note = formatNote({...base, body:"", images, magpieDocument});
  assert.ok(note.includes("images: "+JSON.stringify(images)));
  assert.ok(note.includes("magpieDocument: "+JSON.stringify(magpieDocument)));
  assert.doesNotMatch(note, /^image: /m);
  assert.throws(() => formatNote({...base, body:"", images:[]}));
});

test("specific host templates keep body and manual tags without expanding nested tokens", () => {
  const template = {domain:"docs.example.org", pattern:"{{标题}}\n{{正文}}\n{{来源}}", tags:"文档"};
  const entries = [{...template,domain:"example.org"}, template];
  assert.equal(selectTemplate(entries, "https://docs.example.org/a"), template);
  assert.equal(selectTemplate(entries, "https://notexample.org"), undefined);
  const data = applyTemplate(template,{...base, title:"API", tags:"Web", body:"{{标题}}", source:"doc"});
  assert.equal(data.body,"API\n{{标题}}\ndoc");
  assert.ok(formatNote(data).includes('tags: ["Web","文档"]'));
  assert.throws(() => applyTemplate({...template,pattern:"{{来源}}"},base));
});

test("capture compares digests only, with URL tracking and newline normalization", async () => {
  const {cacheIdentities, checkIdentity} = await import("../src/clip/identity.js");
  const cache = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {configurable:true, value:{
    setItem:(k,v)=>cache.set(k,v), getItem:k=>cache.get(k),
  }});
  try {
    await cacheIdentities([{source:"https://example.com/a?utm_source=test", body:"secret\r\ntext", image:"pic"}]);
    assert.match(await checkIdentity({...base, source:"https://example.com/a#section"}), /同一来源/);
    assert.match(await checkIdentity({...base, body:"secret\ntext"}), /相同正文/);
    assert.match(await checkIdentity({...base, image:"pic"}), /相同图片/);
    assert.equal(await checkIdentity(base), "");
    await cacheIdentities([{source:"",body:"",images:["6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d.png"]}]);
    assert.match(await checkIdentity({...base,images:["data:image/jpeg;base64,AQ==","data:image/png;base64,AA=="]}), /相同图片/);
    assert.doesNotMatch([...cache.values()].join(""), /example\.com|secret/);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  }
});
