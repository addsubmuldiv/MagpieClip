import test from "node:test";
import assert from "node:assert/strict";
import {combineNotes,readableLine} from "../mobile/src/personalFeed.js";
import {phoneProjects} from "../src/core/phone-projects.js";
import {parse} from "../src/library/notes.js";

test("首页合并个人库时按日期排序，保留本机修改并去掉已下载的原文",()=>{
  const uuid="a1234567-7654-1234-4567-1234567890ab";
  const local=[{id:uuid.replaceAll("-",""),title:"本地修改",date:new Date(10)}];
  const duplicate={magpieId:uuid,title:"旧版",date:new Date(12)};
  const recent={id:"nas:photo.md",date:new Date(20)},old={id:"nas:article.md",date:new Date(5)};
  assert.deepEqual(combineNotes(local,[old,duplicate,recent]),[recent,local[0],old]);
  assert.equal(combineNotes(local,[duplicate]),local);
  assert.equal(local.length,1);
});

test("项目阅读保留纯图片附件、文章来源和 Markdown，列表标题清理标记",async()=>{
  const data=new Map(),db={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  const rows=[],run=phoneProjects(db,async()=>rows,async v=>v);
  const {id}=await run({op:"createProject",title:"协作",terms:"",question:""});
  const file="a".repeat(64)+".png";
  function add(name,body){
    const raw='---\nmagpieProjects: ["'+id+'"]\nsource: "https://example.org"\n---\n'+body;
    rows.push({...parse({name,raw,version:"1"}),id:name});
  }
  add("local:article.md","# **协作**\n\n- [资料](https://example.org)");
  add("local:photo.md","![MagpieClip](attachments/"+file+")");
  const {docs}=await run({op:"project",topic:id,session:"test"});
  assert.equal(docs.length,2);
  assert.equal(readableLine(docs[0].title),"协作");
  assert.equal(readableLine(docs[0].body),"协作 - 资料");
  assert.match(docs[0].body,/^# \*\*协作\*\*/);
  assert.equal(docs[0].source,"https://example.org");
  assert.equal(docs[1].body,"");
  assert.deepEqual(docs[1].images,[file]);
});
