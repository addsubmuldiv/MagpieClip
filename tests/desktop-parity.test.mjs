import test from "node:test";
import assert from "node:assert/strict";
import {dropPhoto,photoIndex,photoParts} from "../src/core/inline-photos.js";
import {formatMobileNote,formatNote,applyTemplate} from "../src/core/clip-format.js";
import {parse,patchNote} from "../src/library/notes.js";
import {draftMarkdown} from "../src/core/draft-library.js";
import {buildIndex,queryIndex} from "../src/core/search.js";

const files=["a".repeat(64)+".png","b".repeat(64)+".jpg"];
const audio=["c".repeat(64)+".m4a"];
const blank={title:"",source:"",app:"",body:"",tags:"",note:""};
const parseText=(raw,name="local:a.md")=>parse({name,raw});

test("插入和移除文内图片保留位置、引用偏移和代码示例",()=>{
  const value="前文\n\n![图片2]\n\n后文";
  const examples="\n`![图片2]`\n~~~\n![图片1]\n~~~\n![图片1](url)\\![图片2]";
  assert.equal(dropPhoto(value+examples,0),value.replace("图片2","图片1")+examples);
  assert.equal(dropPhoto(value,1),"前文\n\n\n\n后文");
  const parts=photoParts(value+examples,2);
  assert.deepEqual(parts.filter(p=>p.image!==undefined).map(p=>p.image),[1]);
  assert.equal(parts.map(p=>p.text).join(""),value+examples);
  for(const p of parts)assert.equal((value+examples).slice(p.at,p.at+p.text.length),p.text);
});

test("只在本条托管图片中解析相对路径和有效图号",()=>{
  assert.equal(photoIndex("../attachments/"+files[1],files),1);
  assert.equal(photoIndex("magpie-photo:1",files),0);
  for(const url of ["magpie-photo:3","file:///tmp/"+files[0],"https://example.org/attachments/"+files[0],"attachments/"+audio[0]])
    assert.equal(photoIndex(url,files),-1);
});

test("手机图文经电脑补记后保留图号、原图顺序和原音",()=>{
  const raw=formatMobileNote({files,capture:{...blank,count:2,audio,created:new Date().toISOString(),id:"d".repeat(32),
    body:"![图片2]\n\n## 渡轮\n\n![图片1]"}});
  const n=parseText(raw);
  assert.equal(n.title,"渡轮");
  const next=parseText(patchNote(n,{body:n.body+"\n补充",later:true}));
  assert.deepEqual(next.images,files);
  assert.deepEqual(next.audio,audio);
  assert.deepEqual(photoParts(next.body,2).filter(p=>p.image!==undefined).map(p=>p.image),[1,0]);
  assert.equal(next.later,true);
  assert.ok(!next.raw.includes("read:"));
});

test("导出编辑草稿只携带新增图片，不会把新增图错配到原记录的位置",()=>{
  const draft={...blank,originalCount:"1",addedPhotos:'["data:image/png;base64,iVBORw0KGgo="]',body:"![图片1]\n\n![图片2]"};
  assert.doesNotMatch(draftMarkdown(draft),/base64/);
  assert.match(draftMarkdown(draft,true),/images: \["data:image\/png;.*\n[^]*原记录图片 1）\n\n!\[图片1\]$/);
});

test("空正文允许保留原音或网址，三种资料类型可分别筛选",()=>{
  const recording=formatNote({...blank,recordings:["data:audio/wav;base64,AAAA"]});
  assert.match(recording,/magpieAudio: \[/);
  assert.equal(parseText(recording).title,"语音记录");
  const article={...blank,source:"https://example.org/test"};
  assert.equal(applyTemplate({pattern:"{{正文}}",tags:""},article).body,article.source);
  const notes=[parseText(formatMobileNote({files:[],capture:{...blank,count:0,audio,created:new Date().toISOString()}})),
    parseText(formatNote(article),"local:b.md"),parseText(formatNote({...blank,body:"随手记"}),"local:c.md")];
  const index=buildIndex(notes);
  for(const [i,type] of ["audio","link","plain"].entries())
    assert.deepEqual(notes.filter(queryIndex(index,"type:"+type).matches),[notes[i]]);
});
