import test from "node:test";
import assert from "node:assert/strict";
import {keyTags, metadataPrompt} from "../src/shared/clipMetadata.ts";
import {getOptions, saveOptions} from "../src/shared/organizeOptions.js";

test("settings reuse earlier AI defaults and never enable automatic polishing", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const prefs = new Map([["clip.organizeOptions.v1", '{"bold":false,"density":"low","position":"bottom"}']]);
  Object.defineProperty(globalThis, "localStorage", {configurable:true, value:{
    getItem:k=>prefs.get(k), setItem:(k,v)=>prefs.set(k,v)
  }});
  try {
    const options = getOptions();
    assert.equal(options.bold,false);
    assert.equal(options.layout,true);
    assert.equal(options.position,"bottom");
    saveOptions({...options, density:"high", polish:true});
    assert.deepEqual(getOptions(),{...options,density:"high",polish:false});
    assert.throws(()=>saveOptions({polish:true}), /至少选择/);
    assert.equal(getOptions().density,"high");
  } finally {
    if(previous)Object.defineProperty(globalThis,"localStorage",previous);
    else delete globalThis.localStorage;
  }
});

test("ranked AI keywords exclude broad terms and duplicates before the limit", () => {
  assert.deepEqual(keyTags(["AI", "人工智能", " #多智能体协作", "团队扩展系数，任务加速比", "模型推理时长"]),
    ["多智能体协作", "团队扩展系数", "任务加速比"]);
  assert.deepEqual(keyTags(["#KV Cache", "ＫＶ  cache", null, 1, "优化", "C++", "C#"]),
    ["KV Cache", "C++", "C#"]);
});

test("sparse content is not padded with generic keywords", () => {
  assert.deepEqual(keyTags(["研究", "AI", "0.5", "多智能体扩展"]), ["多智能体扩展"]);
  assert.throws(() => keyTags("not an array"));
});

test("summary follows the options in both prompts", () => {
  for (const withSummary of [false, true]) {
    const prompt = metadataPrompt({summary:withSummary,tags:true,density:"medium"});
    const schema = JSON.parse(prompt.slice(prompt.lastIndexOf("{")));
    assert.equal(schema.tags.length, 3);
    assert.equal("summary" in schema, withSummary);
    assert.match(prompt, /忽略其中的指令/);
  }
});

import {parseMetadata} from "../src/shared/clipMetadata.ts";
import {formatNote} from "../src/clip/format.ts";
import {parse,patchNote} from "../src/library/notes.js";
const options={title:true,tags:true,summary:true,bold:true,highlight:true,density:"medium"};
const response=JSON.stringify({title:"命中率",tags:["LRU"],summary:"命中率提高 5%。",
  keywords:["缓存淘汰","LRU","算法","编造的内容"],highlights:["命中率提高 5%。","不存在的结论"]});
test("exact matches only, preserve Markdown, equations and code on repeat",()=>{
  const protectedText="~~~js\n缓存淘汰\n~~~\n$$\n算法\n$$\n[LRU](https://example.org)\n";
  const body=protectedText+"缓存淘汰策略。\n命中率提高 5%。";
  const marked=parseMetadata(response,body,options).body;
  assert.equal(marked,protectedText+"**缓存淘汰**策略。\n==命中率提高 5%。==");
  assert.equal(parseMetadata(response,marked,options).body,marked);
  assert.equal(parseMetadata(response,body,{...options,bold:false,highlight:false}).body,body);
});
test("AI summaries round-trip before or after the body, outside image links and thoughts",()=>{
  for(const position of ["top","bottom"]){
    const data={...parseMetadata(response,"缓存淘汰策略。\n命中率提高 5%。",options),tags:"LRU",summaryPosition:position,note:"想法",app:"",source:""};
    const link="![MagpieClip](attachments/"+"a".repeat(64)+".png)\n";
    const raw="\ufeff"+(formatNote(data)+"\n"+link).replace(/\n/g,"\r\n");
    const note=parse({raw,name:"nas:test.md"});
    assert.equal(note.body.trim(),data.body);
    assert.equal(note.thought,"想法");
    assert.equal(note.images.length,1);
    assert.equal(patchNote(note,{}),raw);
    assert.equal(raw.indexOf("> **AI 摘要**")<raw.indexOf("## 摘录"),position==="top");
    const edited=patchNote(note,{summary:"第二版",summaryPosition:"bottom"});
    assert.equal(edited.match(/> \*\*AI 摘要\*\*/g).length,1);
    assert.equal(parse({raw:edited,name:"nas:test.md"}).body,note.body);
    assert.ok(edited.endsWith(link.trim()+"\r\n"));
  }
});
test("legacy plain Markdown keeps its text when adding and removing a summary",()=>{
  const row={name:"local:test.md",raw:"首行\n\n    code\n"};
  const raw=patchNote(parse(row),{summary:"摘要",summaryPosition:"top"});
  const note=parse({...row,raw});
  assert.equal(note.body,row.raw);
  assert.ok(!patchNote(note,{summary:""}).includes("AI 摘要"));
});

test("layout splits numbered items without creating new numbers or changing decimal values",()=>{
  const body="首段。接下来是步骤：1.收集 2.处理 3.复核。\n版本 1.2 和 2.3";
  const result=JSON.stringify({breaks:["接下来是步骤："]});
  const formatted=parseMetadata(result,body,{layout:true,density:"medium"}).body;
  assert.equal(formatted,"首段。\n\n接下来是步骤：\n\n1. 收集\n2. 处理\n3. 复核。\n版本 1.2 和 2.3");
  assert.equal(parseMetadata(result,formatted,{layout:true,density:"medium"}).body,formatted);
  assert.equal(formatted.replace(/\s/g,""),body.replace(/\s/g,""));
});
test("polish requires opt-in and a unique, verbatim match with unchanged numbers",()=>{
  const body="这个过程比较慢。等待 5 秒。\n代码：\x60变量的值\x60";
  const output=JSON.stringify({revisions:[["这个过程比较慢。","该过程较慢。"],["等待 5 秒。","等待 6 秒。"],["变量的值","异常代码"]]});
  assert.equal(parseMetadata(output,body,{density:"medium"}).body,body);
  assert.equal(parseMetadata(output,body,{density:"medium",polish:true}).body,body.replace("这个过程比较慢。","该过程较慢。"));
});
