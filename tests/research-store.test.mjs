import test from "node:test";
import assert from "node:assert/strict";
import {loadResearch,mapDocuments} from "../src/library/research-store.js";
import {replicaPair,visibleFeed,visibleTopics} from "../src/library/research-replicas.js";
import {eventsFor} from "../src/library/feed-store.js";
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

test("linked images inherit within a root, survive moves, unlink cleanly and keep explicit decisions",async()=>{
  const io=storage(),empty=await loadResearch([],io);
  const topic={id:"agent",title:"多智能体",question:"",terms:["Agent"],exclude:[]};
  const article={...note(),magpieId:"a".repeat(32),created:"2026-01-01",version:"paper"};
  const image={...note("local:chart.md","fig",""),title:"图",tags:[],images:["attachment"],image:"attachment",
    magpieDocument:{name:article.name,title:article.title,created:article.created}};
  await empty.saveRules({format:1,topics:[topic],assign:{}});
  const first=await loadResearch([article,image],io);
  await first.publish();
  assert.deepEqual(first.docs.find(n=>n.image).topicIds,["agent"]);
  assert.match(first.pages["topics/agent.md"],/1 份资料 · 1 张图/);
  assert.match(first.pages["topics/agent.md"],/关联图片/);
  io.writes.length=0;
  await (await loadResearch([image,article],io)).publish();
  assert.deepEqual(io.writes,[]);
  const renamed={...article,name:"local:folder/renamed.md",version:"paper2"};
  const next=await loadResearch([renamed,image],io);
  assert.equal(next.docs.find(n=>n.image).sourceId,article.magpieId);
  assert.deepEqual((await loadResearch([image],io)).docs[0].topicIds,[]);
  const free={...image,magpieDocument:null,version:"fig2"};
  assert.deepEqual((await loadResearch([renamed,free],io)).docs.find(n=>n.image).topicIds,[]);
  await next.saveRules({...next.rules,assign:{fig:[]}});
  const denied=await loadResearch([renamed,image],io);
  assert.deepEqual(denied.docs.find(n=>n.image).topicIds,[]);
  assert.doesNotMatch(denied.pages["topics/agent.md"],/关联图片/);
  await denied.saveRules({...denied.rules,assign:{fig:["agent"]}});
  assert.deepEqual((await loadResearch([renamed,free],io)).docs.find(n=>n.image).topicIds,["agent"]);
});

test("replicated image links require exact path and creation time, then follow the saved document ID",async()=>{
  for(const [here,there] of [["nas","local"],["local","nas"]]){
    const io=storage(),created="2026-01-01";
    const article={...note(here+":A/p.md","paper"),magpieId:"stable",created};
    const wrongDirectory={...note(here+":B/p.md","other"),created};
    const image={...note(here+":chart.md","fig",""),image:"attachment",
      magpieDocument:{name:there+":A/p.md",title:article.title,created}};
    const linked=async rows=>(await loadResearch([...rows,image],io)).docs.find(n=>n.image).sourceId;
    assert.equal(await linked([wrongDirectory]),undefined);
    assert.equal(await linked([{...article,created:"2026-01-02"}]),undefined);
    io.acceptReplicaLinks=false;
    assert.equal(await linked([article]),undefined);
    io.acceptReplicaLinks=true;
    assert.equal(await linked([article,wrongDirectory]),"stable");
    await (await loadResearch([article,wrongDirectory,image],io)).publish();
    assert.equal(await linked([{...article,name:here+":renamed.md"}]),"stable");
    assert.equal(image.magpieDocument.name,there+":A/p.md");
  }
});

test("shared research deduplicates by path and version, keeps independent records, edits and conflicts visible",()=>{
  function location(key,id){
    const n={...note(key+":A/p.md","v1","文本"),id,topicIds:["agent"],hints:[{id:"agent",reason:"相关"}]};
    const t={id:"agent",title:"团队",question:"",terms:[],exclude:[],includeIds:[id]};
    const data={docs:[n],rules:{topics:[t],assign:{[id]:["agent"]},dismissed:{legacy:[id]}}};
    const sources=[{id,quote:"文本",version:"v1"}];
    const h={id:"h",doc:id,topics:["agent"],text:"研究",sources,evidence:[{id:"e",kind:"反对",source:sources[0]}],
      experiments:[{id:"x",title:"验证",at:1}]};
    const feed={hypotheses:[h],analyses:[]};
    return {key,shared:true,data,feed,activeHypotheses:[h],events:eventsFor(data,feed)};
  }
  const a=location("local","old"),b=location("nas","new"),roots=[a,b];
  const topics=()=>visibleTopics(roots,roots.map(r=>({r,t:r.data.rules.topics[0],rows:r.data.docs,names:[r.data.docs[0].name]})));
  assert.equal(replicaPair(roots).sameRules(),true);
  assert.equal(topics().length,1);
  assert.deepEqual(topics()[0].names,["local:A/p.md","nas:A/p.md"]);
  assert.equal(visibleFeed(roots).events.length,a.events.length);
  assert.equal(visibleFeed(roots).hypotheses.length,1);
  b.activeHypotheses[0].experiments.push({id:"y",title:"远端新实验",at:2});
  assert.equal(visibleFeed(roots).hypotheses.length,2);
  b.activeHypotheses[0].experiments.pop();
  b.data.docs[0].version="v2";
  assert.equal(topics().length,2);
  assert.equal(visibleFeed(roots).hypotheses.length,2);
  b.data.docs[0].version="v1";
  b.conflict=true;
  assert.equal(topics().length,2);
  assert.equal(visibleFeed(roots).events.length,a.events.length+b.events.length);
  b.conflict=false;b.shared=false;
  assert.equal(topics().length,2);
  assert.equal(visibleFeed(roots).hypotheses.length,2);
});

test("dismissals persist and reviewed versions only expire on changes to the document or topics",async()=>{
  const io=storage(),n={...note(),title:"资料",tags:[]};
  const empty=await loadResearch([],io);
  await empty.saveRules({format:1,topics:[{id:"a",title:"智能体团队",question:"",terms:[],exclude:[]}],assign:{}});
  const initial=await loadResearch([n],io);
  assert.equal(initial.docs[0].hints[0].id,"a");
  await initial.publish();
  await initial.saveRules({...initial.rules,rejected:{abc:["a"]},dismissed:{abc:["z"]},classified:{abc:initial.docs[0].classificationKey}});
  const reviewed=await loadResearch([n],io);
  await reviewed.publish();
  const cached=(await loadResearch([n],io)).docs[0];
  assert.equal(cached.reviewed,true);
  assert.deepEqual(cached.hints,[]);
  assert.deepEqual(cached.dismissed,["z"]);
  assert.equal((await loadResearch([{...n,version:"new"}],io)).docs[0].reviewed,false);
});

test("review markers survive translated document IDs and reordered JSON keys without ignoring changed rules",async()=>{
  const first=storage(),second=storage();
  const t={id:"t",title:"调度",question:"",terms:[],exclude:[],skipIds:["localId"]};
  const raw=topics=>({format:1,topics,assign:{}});
  await (await loadResearch([],first)).saveRules(raw([t]));
  const doc={...note(),magpieId:"localId"};
  const {docs:[original]}=await loadResearch([doc],first);
  const other={...doc,name:"nas:old.md",magpieId:"nasId"};
  const translated={skipIds:["nasId"],exclude:[],terms:[],question:"",title:t.title,id:t.id};
  await (await loadResearch([],second)).saveRules({...raw([translated]),classified:{nasId:original.classificationKey}});
  const data=await loadResearch([other],second);
  assert.equal(data.docs[0].reviewed,true);
  await data.saveRules({...data.rules,topics:[{...translated,skipIds:[]}]});
  assert.equal((await loadResearch([other],second)).docs[0].reviewed,false);
});

test("a generated Markdown export cannot become a second primary source on reimport",async()=>{
  const imported=parse({name:"local:report.md",version:"report",raw:"<!-- magpieclip:research-report -->\n# 报告\nAgent 调度"});
  const data=await loadResearch([note(),imported],storage());
  assert.equal(data.docs.length,1);
  assert.equal(data.docs[0].name,"local:old.md");
  assert.doesNotMatch(data.pages["index.md"],/report.md/);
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
