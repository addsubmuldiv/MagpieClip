import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import ts from "typescript";
import {createLibrary,searchNotes,createSync,createResearchStorage,createResearchSession,createSessionBook} from "../src/core/index.js";
import {desktopLibrary} from "../src/library/desktop-library.js";

const row={name:"local:a.md",version:"v1",date:"2026-12-01",
  raw:'---\ntitle: "协作成本"\ntags: ["实验"]\n---\n\n## 摘录\n\n等待慢节点会增加成本。'};
function result(identity="A",mode="local"){
  return {dir:"dir-"+identity,rows:[row],folders:["local:"],errors:[],status:{mode,identity,completeRoots:["local"]}};
}
test("无窗口和 NAS 的宿主可读写、按标签和正文检索，并生成研究快照",async()=>{
  const calls=[],files=new Map();
  const library=createLibrary({load:async()=>result(),tags:async args=>calls.push(args)});
  const {snapshot,result:data}=await library.load();
  assert.equal(snapshot.counts.get("实验").total,1);
  const {visible}=searchNotes(snapshot,"慢节点",{tags:["实验"]});
  assert.equal(visible[0].title,"协作成本");
  assert.equal(searchNotes(snapshot,"",{tags:["无"]}).visible.length,0);
  const edits=[{name:row.name,version:row.version,tags:["已读"]}];
  await library.manage("tags",edits);
  assert.deepEqual(calls,[{dir:"dir-A",identity:"A",changes:edits}]);
  const repo=createResearchStorage(({check,nas})=>{
    assert.equal(nas,false);
    return {read:async path=>files.get(path)??null,snapshot:async()=>{},
      write:async(path,before,content)=>{check();assert.equal(files.get(path)??null,before);files.set(path,content);}};
  });
  const root=repo.replace(data,snapshot.notes).get("local");
  await repo.ready();
  assert.equal(root.error,"");
  assert(files.has("index.md"));
  const old=files.size;
  data.status.completeRoots=[];
  const partial=repo.replace(data,snapshot.notes).get("local");
  await repo.ready();
  assert.match(partial.error,/未读完整/);
  await assert.rejects(repo.save(root,()=>{}));
  await assert.rejects(repo.save(partial,()=>{}));
  assert.equal(files.size,old);
});

test("旧读取、暂缓的后台刷新和跨库返回的编辑结果不能替换当前库",async()=>{
  let input=Promise.withResolvers(),write=Promise.withResolvers();
  const library=createLibrary({load:()=>input.promise,manage:()=>write.promise});
  const first=library.load(),old=input;
  input=Promise.withResolvers();input.resolve(result("B"));
  await library.load();old.resolve(result());assert.equal(await first,undefined);
  const edit=library.manage("edit",[row]);
  input=Promise.withResolvers();input.resolve(result("C"));
  assert.equal(await library.load(()=>false),undefined);
  assert.equal(library.current.identity,"B");
  await library.load();
  write.resolve([row.name]);assert.equal(await edit,undefined);
  assert.equal(library.current.identity,"C");
  input=Promise.withResolvers();input.reject(Error("离线"));
  await assert.rejects(library.load(()=>true));assert.equal(library.current.identity,"C");
  await assert.rejects(library.manage("edit",[row]));
  library.reset();assert.equal(library.current,null);
});

test("同步状态按库隔离，断开 NAS 时允许写本地库，禁止以缺失推断删除",async()=>{
  const pending=Promise.withResolvers(),seen=[];
  const sync=createSync({storage:{sync:()=>pending.promise},changed(){},refresh:()=>seen.push("load"),
    requestRefresh:()=>seen.push("refresh"),completed:()=>seen.push("done")});
  const data=result("A","localFirst"),report={Ok:{conflicts:["a.md"],skipped:[]}};
  Object.assign(data.status,{nas:"online",report});
  sync.update(data);
  const target=sync.context();
  assert(sync.canResolve(target,"a.md",row,null));
  const run=sync.sync(target);
  sync.onProgress({...target,done:1,total:2});
  assert(!sync.canResolve(target,"a.md",row,null));
  sync.update(result("B"));
  pending.resolve(report.Ok);await run;
  sync.onFinished({...target,automatic:true,refresh:true,result:report});
  assert.deepEqual(seen,[]);
  data.status.nas="offline";sync.update(data);
  assert(!sync.frozen());assert(!sync.canResolve(target,"a.md",row,null));
  sync.onFinished({...target,automatic:true,result:report});
  assert.deepEqual(seen,["refresh"]);
  data.status.mode="nas";sync.update(data);assert(sync.frozen());
});

test("桌面适配器保持批量写入参数，部分失败仅返回成功项目，离线副本拒绝写入",async()=>{
  const data=result(),actions=[];
  const storage=desktopLibrary(async(name,args)=>{
    if(name==="load_library")return data;
    actions.push([name,args]);return [{name:"a",result:{Ok:"a"}},{name:"b",result:{Err:"冲突"}}];
  });
  const library=createLibrary(storage);
  await library.load();
  const items=[{name:"a"},{name:"b"}];
  const outcome=await library.manage("move",items,"local:folder");
  assert.equal(outcome.done.length,1);
  assert.deepEqual(actions,[["library_batch",{dir:"dir-A",identity:"A",items,target:"local:folder",action:"move"}]]);
  data.status.readonly=true;await library.load();
  await assert.rejects(library.manage("trash",items));assert.equal(actions.length,1);
});

test("会话保留独立引用与两轮历史，清空时撤销请求并忽略迟到的回复",async()=>{
  const pending=Promise.withResolvers(),book=createSessionBook();
  const task=createResearchSession({question:"为什么",valid:()=>true}),signal=task.begin();
  const refs=[{id:"a",version:"v1",quote:"原文"}];
  book.remember(task,{refs,prior:[1,2,3]});
  refs[0].quote="修改";
  assert.deepEqual(book.context(task).prior,[2,3]);
  assert.equal(book.context(task).refs[0].quote,"原文");
  let delivered=false;
  const run=task.execute(signal,{input:[],instructions:"问题",plan:true},args=>{
    assert.equal(args.timeout,180000);return pending.promise;
  },null,()=>{delivered=true;});
  book.reset();pending.resolve("迟到的回答");await run;
  assert(signal.aborted);assert(!delivered);assert.equal(book.context(task),undefined);
  assert.deepEqual(book.list(),[]);assert.equal(task.state.phase,"removed");
});

test("核心入口及间接依赖不引入桌面接口、浏览器窗口或样式",()=>{
  const seen=new Set();
  function visit(url){
    if(seen.has(url.href))return;
    seen.add(url.href);
    const source=readFileSync(url,"utf8");
    const {importedFiles}=ts.preProcessFile(source,true,true);
    for(const {fileName} of importedFiles){
      assert.match(fileName,/^\.{1,2}\/.*\.js$/,url.pathname+" 引入了 "+fileName);
      visit(new URL(fileName,url));
    }
    assert.doesNotMatch(source,/\b(?:window|localStorage|navigator|document)\s*\./,url.pathname);
  }
  visit(new URL("../src/core/index.js",import.meta.url));
});
