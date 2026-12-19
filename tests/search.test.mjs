import test from "node:test";
import assert from "node:assert/strict";
import {buildIndex,queryIndex,savedQuery,splitQuery,semanticSearch} from "../src/library/search.js";
import {parse,groupReplicas} from "../src/library/notes.js";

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
test("keyword results come first, then semantic quotes by score, constrained to the same version and scope",()=>{
  const exact=row("视觉","图片识别"),a={...first,version:"a"},b={...second,version:"b"};
  const all=buildIndex([a,b,trash,exact,third]);
  const hit=(note,score)=>({name:note.name,version:note.version,score,quote:note.body});
  const lookup=()=>[hit(a,.6),hit(exact,.4),hit(b,.9),hit(trash,.99),{...hit(third,.8),version:"old"}];
  const results=q=>queryIndex(all,q,[{id:"t",names:[a.name]}],lookup);
  const match=results("图片识别");
  assert.deepEqual(all.notes.filter(match.matches).sort(match.compare),[exact,b,a]);
  assert.equal(match.similar.get(b).quote,b.body);
  assert.equal(match.similar.has(exact),false);
  for(const filter of ["tag:论文","topic:t","-识别文字 is:later","-type:image site:github.com"]){
    assert.deepEqual(all.notes.filter(results("图片识别 "+filter).matches),[a]);
  }
  for(const q of ['"图片识别"',"torch_npu","--sequence-parallel","tag:论文","is:duplicate 图片识别","is:related 图片识别"]){
    assert.deepEqual(all.notes.filter(results(q).matches),all.notes.filter(queryIndex(all,q).matches));
  }
});
test("semantic hits on a NAS replica are shown once and never bypass the selected location",()=>{
  const local={...first,version:"a"},nas={...local,name:local.name.replace("local:","nas:"),folder:"nas:My Folder"};
  const hits=()=>[{name:nas.name,version:"a",score:.7,quote:"并行 编译"}];
  const grouped=groupReplicas([local,nas]);
  assert.equal(grouped.filter(queryIndex(buildIndex(grouped),"分布式训练",[],hits).matches).length,1);
  const all=buildIndex([local,nas]);
  assert.deepEqual(all.notes.filter(queryIndex(all,"分布式训练 location:local",[],hits).matches),[]);
  assert.deepEqual(all.notes.filter(queryIndex(all,"分布式训练 location:nas",[],hits).matches),[nas]);
});
test("index readiness retries the active text only, late searches and replaced libraries cannot refresh",async()=>{
  let status={phase:"indexing"},update,refreshes=0;
  const jobs=[];
  const client={status:()=>status,subscribe:cb=>update=cb,
    search:text=>new Promise((resolve,reject)=>jobs.push({text,resolve,reject}))};
  const {lookup,clear}=semanticSearch(client,()=>refreshes++,()=>{});
  lookup("旧查询");
  assert.deepEqual(lookup("新查询"),[]);
  assert.equal(jobs.length,0);
  status={phase:"ready"};update();update();
  lookup("当前查询");clear();lookup("当前查询");
  assert.deepEqual(jobs.map(j=>j.text),["新查询","当前查询","当前查询"]);
  jobs[2].resolve(["当前库"]);jobs[1].resolve(["旧库"]);jobs[0].resolve(["旧查询"]);
  await Promise.resolve();
  assert.equal(refreshes,1);
  assert.deepEqual(lookup("当前查询"),["当前库"]);
  lookup("全文模式");lookup("");jobs[3].resolve(["迟到的结果"]);
  await Promise.resolve();
  assert.equal(refreshes,1);
  lookup("失败");jobs[4].reject(new Error("offline"));
  await Promise.resolve();
  assert.deepEqual(lookup("失败"),[]);
  assert.equal(jobs.length,5);
});
test("index failure ends the waiting state while retaining ordinary search results",()=>{
  let phase="indexing",update,refreshes=0;
  const smart=semanticSearch({status:()=>({phase}),subscribe:cb=>update=cb},()=>refreshes++,()=>{});
  const results=()=>index.notes.filter(queryIndex(index,"并行",[],smart.lookup).matches);
  assert.deepEqual(results(),[first,third]);
  assert.ok(smart.pending);
  phase="error";update();
  assert.equal(refreshes,1);
  assert.equal(smart.pending,false);
  assert.deepEqual(results(),[first,third]);
});
