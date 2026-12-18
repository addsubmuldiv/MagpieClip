import test from "node:test";
import assert from "node:assert/strict";
import {buildIndex,queryIndex,savedQuery,splitQuery} from "../src/library/search.js";
import {parse} from "../src/library/notes.js";

function row(name,body,fields={}){
  const header=Object.entries({title:name,...fields}).map(([k,v])=>k+": "+JSON.stringify(v)).join("\n");
  return parse({name:"local:My Folder/"+name+".md",raw:"---\n"+header+"\n---\n\n## 摘录\n\n"+body});
}
const first=row("Transformer","并行 编译 torch_npu --sequence-parallel",{source:"https://github.com/project/#section",tags:["AI Infra","论文"],later:true,created:"2025-01-03T10:00:00"});
const second=row("训练","transformer CUDA 识别文字",{source:"https://github.com/project?utm_source=feed",image:"data:image/png;base64,AAAA",read:true});
const third=row("复制","并行 编译 torch_npu --sequence-parallel");
const fourth=row("分享","different",{app:"Code Editor"});
const trash={...row("回收","different"),trash:{}};
const index=buildIndex([second,first,third,fourth,trash]);
function search(q,base=index){
  const result=queryIndex(base,q);
  return base.notes.filter(result.matches).sort(result.compare).map(n=>n.title);
}
test("title outranks OCR, fuzzy typos rank below literal matches and quotes disable them",()=>{
  assert.deepEqual(search("transformer"),["Transformer","训练"]);
  assert.deepEqual(search("transfromer"),["训练","Transformer"]);
  assert.deepEqual(search('"transfromer"'),[]);
  assert.deepEqual(search("transformer",buildIndex([row("typo","transfomer"),second])),["训练","typo"]);
  assert.deepEqual(search("type:image is:read 识别 -安装"),["训练"]);
  assert.deepEqual(search("type:image AAAA"),[]);
});
test("scope, dates, negation, technical identifiers and multiword labels",()=>{
  const q=savedQuery('"并行 编译" torch_npu --sequence-parallel',{scope:"later",folder:first.folder,tags:first.tags});
  assert.deepEqual(search(q),["Transformer"]);
  assert.deepEqual(search("tag:论文 site:github.com after:2025-01-03 before:2025-01-04 is:unread"),["Transformer"]);
  assert.deepEqual(search('site:"Code Editor"'),["分享"]);
  assert.deepEqual(search("site:github.com -tag:论文"),["训练"]);
  assert.deepEqual(search("site:hub.com"),[]);
});
test("duplicates and canonical source groups are distinct and exclude trash",()=>{
  assert.deepEqual(search("is:duplicate"),["Transformer","复制"]);
  assert.deepEqual(search("is:related"),["训练","Transformer"]);
  assert.deepEqual(search('source:"https://github.com/project"'),["训练","Transformer"]);
  assert.deepEqual(search("is:related",buildIndex([first,third])),[]);
});
test("saved searches keep quoted keywords, negative conditions and the current folder when reopened",()=>{
  const q=savedQuery('"并行 编译" --sequence-parallel -安装 -site:example.com',{scope:"later",folder:first.folder,tags:first.tags});
  const {keywords,filters}=splitQuery(q);
  assert.equal(keywords,'"并行 编译" --sequence-parallel -安装');
  assert.deepEqual(filters.map(f=>f.value),["example.com","local:My Folder","later","AI Infra","论文"]);
  assert.equal(filters[0].neg,true);
  assert.deepEqual(search([keywords,...filters.map(f=>f.raw)].join(" ")),["Transformer"]);
  assert.deepEqual(splitQuery('"tag:论文" https://example.com').filters,[]);
});
test("topic and location filters distinguish replicas and fail closed for unavailable topics",()=>{
  const nas={...first,name:"nas:My Folder/a.md",folder:"nas:My Folder"};
  const index=buildIndex([first,nas,second]);
  const topics=[{id:"nas:project 1",title:"AI",names:[nas.name]}];
  const q='topic:"nas:project 1" type:text tag:论文';
  assert.deepEqual(index.notes.filter(queryIndex(index,q+" location:nas",topics).matches),[nas]);
  assert.deepEqual(index.notes.filter(queryIndex(index,q+" location:local",topics).matches),[]);
  assert.deepEqual(index.notes.filter(queryIndex(index,q).matches),[]);
});
