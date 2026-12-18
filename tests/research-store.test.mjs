import test from "node:test";
import assert from "node:assert/strict";
import {loadResearch,mapDocuments} from "../src/library/research-store.js";
import {parse} from "../src/library/notes.js";
import {formatNote} from "../src/clip/format.ts";

const note=(name="local:old.md",version="abc",body="Agent 调度降低等待时间。")=>
  parse({name,version,raw:'---\ntitle: "并行调度"\ntags: ["调度"]\n---\n\n## 摘录\n\n'+body});

function storage(){
  const files=new Map(),writes=[];
  return {files,writes,
    read:async path=>files.get(path)??null,
    write:async(path,before,raw)=>{
      if((files.get(path)??null)!==before)throw Error("stale");
      files.set(path,raw);writes.push(path);
    },
    snapshot:async r=>{
      const path="originals/"+r.id+".md";
      if(!files.has(path)){files.set(path,r.version);writes.push(path);}
    }
  };
}
test("automatic import is idempotent and refreshes only affected pages",async()=>{
  const io=storage(),n=note(),other=note("local:empty.md","test","独立内容");
  other.tags=["模型量化"];other.title="量化";
  const first=await loadResearch([n,other],io);
  await first.publish();
  assert.equal(first.docs.length,2);
  const nId=first.docs.find(doc=>doc.name===n.name).id;
  assert.deepEqual(first.rules.topics,[]);
  assert.deepEqual(first.docs.map(n=>n.topicIds),[[],[]]);
  assert.match(first.pages["index.md"],/模型量化/);
  const topic={id:"quant",title:"低精度训练",question:"",terms:["模型量化"],exclude:[]};
  await first.saveRules({...first.rules,topics:[topic]});
  const configured=await loadResearch([n,other],io);
  await configured.publish();
  assert.match(configured.pages["topics/quant.md"],/量化/);
  io.writes.length=0;
  await (await loadResearch([other,n],io)).publish();
  assert.deepEqual(io.writes,[]);
  const next=await loadResearch([note(n.name,"changed","调度存在额外开销。"),other],io);
  await next.publish();
  assert.equal(next.docs.find(doc=>doc.name===n.name).id,nId);
  assert.ok(!io.writes.includes("topics/"+topic.id+".md"));
  assert.equal(io.files.get("originals/"+nId+".md"),"abc");
  assert.match(io.files.get("log.md"),/更新 old.md/);
});
test("empty library supports new rules and manual assignment survives move, trash and restore",async()=>{
  const io=storage(),empty=await loadResearch([],io);
  await empty.publish();
  const t={id:"a",title:"课题甲",question:"",terms:["代理"],exclude:[]};
  await empty.saveRules({format:1,topics:[t],assign:{}});
  const n=note(),first=await loadResearch([n],io);
  await first.publish();
  const id=first.docs[0].id;
  await first.saveRules({...first.rules,assign:{[id]:["a"]}});
  await assert.rejects(()=>first.saveRules(first.rules),/stale/);
  const moved=await loadResearch([{...n,name:"local:sub/doc.md"}],io);
  await moved.publish();
  assert.equal(moved.docs[0].id,id);
  assert.deepEqual(moved.docs[0].topicIds,["a"]);
  const trashed=await loadResearch([],io);await trashed.publish();
  assert.doesNotMatch(trashed.pages["topics/a.md"],/并行调度/);
  assert.equal((await loadResearch([n],io)).docs[0].id,id);
});
test("failed snapshots and modified generated pages never replace sources or advance the manifest",async()=>{
  const io=storage();
  const failed=await loadResearch([note()],{...io,snapshot:async()=>{throw Error("offline")}});
  await assert.rejects(()=>failed.publish(),/offline/);
  assert.equal(io.files.size,0);
  const first=await loadResearch([note()],io);
  await first.publish();
  const state=io.files.get("state.md");
  io.files.set("index.md","user edits");
  await assert.rejects(async()=> (await loadResearch([],io)).publish(),/外部修改/);
  assert.equal(io.files.get("index.md"),"user edits");
  assert.equal(io.files.get("state.md"),state);
});
test("captured original, copied identifiers, evidence version and new paths",async()=>{
  const id="a".repeat(32);
  const raw=formatNote({app:"test",title:"论文",source:"",tags:"调度",note:"",body:"调度提高效率。",magpieId:id,magpieOriginal:"原始文段"});
  const n=parse({name:"nas:a.md",raw,version:"old"});
  assert.equal(n.magpieOriginal,"原始文段");
  const rows=mapDocuments([n,{...n,name:"nas:b.md"}],[]);
  assert.equal(rows.docs[0].id,id);
  assert.notEqual(rows.docs[0].id,rows.docs[1].id);
  const io=storage(),first=await loadResearch([n],io);
  await first.publish();
  await first.saveRules({...first.rules,claims:[{id:"c",text:"值得验证",kind:"假设",sources:[{id,version:"old",quote:"调度"}]}]});
  const next=await loadResearch([{...n,name:"nas:foo/b.md",version:"new"}],io);
  assert.match(next.pages["index.md"],/版本已变化/);
  assert.match(next.pages["index.md"],/foo\/b.md/);
});


test("legacy untagged notes stay unassigned, repair replaces only missing pages",async()=>{
  const io=storage();
  const n=parse({name:"nas:old.md",raw:"任务依赖导致等待。",version:"abc"});
  const first=await loadResearch([n],io);
  await first.publish();
  assert.deepEqual(first.docs[0].topicIds,[]);
  assert.deepEqual(first.rules.topics,[]);
  io.files.delete("index.md");
  io.writes.length=0;
  await (await loadResearch([n],io)).publish(true);
  assert.deepEqual(io.writes,["index.md"]);
  io.files.delete("schema.md");
  await assert.rejects(()=>loadResearch([n],io),/schema.md/);
});

test("never adopt an unknown index and do not treat wiki pages as personal sources",async()=>{
  const io=storage();
  io.files.set("index.md","existing text");
  const first=await loadResearch([note()],io);
  await assert.rejects(()=>first.publish(),/外部修改/);
  assert.equal(io.files.get("index.md"),"existing text");
  assert.equal(io.files.has("state.md"),false);
});
